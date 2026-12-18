#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
QuizArena 課堂互動問答平台 — 伺服器

只需要 Python 3.8 以上，不需要安裝任何套件。
啟動：python3 server.py      （預設網址 http://localhost:8000）
環境變數：PORT（連接埠，雲端平台會自動設定）、HOST（預設 0.0.0.0）
"""
import base64
import json
import os
import random
import re
import secrets
import socket
import threading
import time
import unicodedata
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, unquote, urlparse

PORT = int(os.environ.get('PORT', '8000'))
HOST = os.environ.get('HOST', '0.0.0.0')
BASE_DIR = os.path.dirname(os.path.abspath(__file__))
PUBLIC = os.path.join(BASE_DIR, 'public')

LOCK = threading.RLock()   # 所有遊戲狀態都用這把鎖保護
GAMES = {}                 # pin -> Game

MODES = ('classic', 'team', 'self', 'gold')
TEAM_DEFS = [
    {'name': '紅隊', 'color': '#e5484d'},
    {'name': '藍隊', 'color': '#3e63dd'},
    {'name': '綠隊', 'color': '#30a46c'},
    {'name': '黃隊', 'color': '#f5a524'},
    {'name': '紫隊', 'color': '#8e4ec6'},
    {'name': '橘隊', 'color': '#f76b15'},
]


# ---------------------------------------------------------------- 小工具
def now_ms():
    return int(time.time() * 1000)


def s(v, n):
    return ('' if v is None else str(v))[:n]


def lst(v):
    return v if isinstance(v, list) else []


def clamp_int(v, lo, hi, default):
    try:
        n = int(v)
    except (TypeError, ValueError):
        return default
    return max(lo, min(hi, n))


def norm(x):
    """比對簡答題用：全形轉半形、去頭尾空白、不分大小寫。"""
    t = unicodedata.normalize('NFKC', '' if x is None else str(x)).strip().lower()
    return re.sub(r'\s+', ' ', t)


def shuffled(seq):
    a = list(seq)
    random.shuffle(a)
    return a


def gen_pin():
    while True:
        pin = str(random.randint(100000, 999999))
        if pin not in GAMES:
            return pin


# ---------------------------------------------------------------- 題目處理
def sanitize_quiz(raw):
    if not isinstance(raw, dict):
        raise ValueError('題組格式錯誤')
    questions = []
    for q in lst(raw.get('questions'))[:300]:
        if not isinstance(q, dict):
            continue
        t = q.get('type') if q.get('type') in ('mc', 'tf', 'text', 'poll') else 'mc'
        out = {
            'type': t,
            'text': s(q.get('text'), 1000),
            'image': '',
            'time': clamp_int(q.get('time'), 5, 600, 20),
            'points': clamp_int(q.get('points'), 0, 5000, 1000),
            'options': [], 'correct': [], 'answers': [],
        }
        img = s(q.get('image'), 4000000)
        if re.match(r'^(https?://|data:image/(png|jpe?g|gif|webp);base64,)', img, re.I):
            out['image'] = img
        if t == 'text':
            ans = [s(a, 200) for a in lst(q.get('answers'))
                   if isinstance(a, (str, int, float)) and str(a).strip()][:20]
            if not ans:
                continue
            out['answers'] = ans
        else:
            opts = ['對', '錯'] if t == 'tf' else [s(o, 300) for o in lst(q.get('options'))][:6]
            marked = set()
            for c in lst(q.get('correct')):
                try:
                    marked.add(int(c))
                except (TypeError, ValueError):
                    pass
            kept, correct = [], []
            for i, o in enumerate(opts):
                if t != 'tf' and not o.strip():
                    continue
                if i in marked:
                    correct.append(len(kept))
                kept.append(o)
            if len(kept) < 2:
                continue
            if t == 'poll':
                correct = []
                out['points'] = 0
            elif not correct:
                continue
            out['options'], out['correct'] = kept, correct
        if not out['text'].strip() and not out['image']:
            continue
        questions.append(out)
    if not questions:
        raise ValueError('題組沒有有效的題目（請確認每題都有題目文字與正確答案）')
    return {'title': s(raw.get('title'), 200).strip() or '未命名題組', 'questions': questions}


def shuffle_options(q):
    if q['type'] in ('text', 'tf'):
        return q
    idx = shuffled(range(len(q['options'])))
    nq = dict(q)
    nq['options'] = [q['options'][i] for i in idx]
    nq['correct'] = [idx.index(c) for c in q['correct']]
    return nq


def correct_text(q):
    if q['type'] == 'text':
        return ' / '.join(q['answers'])
    if q['type'] == 'poll':
        return ''
    return ' / '.join(q['options'][i] for i in q['correct'])


def answer_text(q, a):
    if a is None:
        return '（未作答）'
    if q['type'] == 'text':
        return str(a)
    return q['options'][a] if 0 <= a < len(q['options']) else '（未作答）'


def clean_answer(q, a):
    if a is None or isinstance(a, bool):
        return None
    if q['type'] == 'text':
        t = s(a, 100).strip()
        return t or None
    try:
        n = int(a)
    except (TypeError, ValueError):
        return None
    return n if 0 <= n < len(q['options']) else None


def is_correct(q, a):
    if q['type'] == 'poll':
        return None
    if a is None:
        return False
    if q['type'] == 'text':
        na = norm(a)
        return any(norm(x) == na for x in q['answers'])
    return a in q['correct']


def speed_points(q, ms):
    """越快答對分數越高：最快拿滿分，時間到時剩一半。"""
    ratio = min(1.0, max(0.0, ms / (q['time'] * 1000.0)))
    return int(round(q['points'] * (1 - ratio / 2)))


# ---------------------------------------------------------------- 資料結構
class Sub:
    """一條 SSE 連線（一個瀏覽器分頁）。"""

    def __init__(self):
        self.ev = threading.Event()
        self.msgs = []
        self.closed = False

    def poke(self):
        self.ev.set()

    def send(self, event, data):
        self.msgs.append((event, data))
        self.ev.set()


class Player:
    def __init__(self, pid, name, team):
        self.id = pid
        self.name = name
        self.team = team
        self.joined = now_ms()
        self.score = 0
        self.gold = 0
        self.streak = 0
        self.correct = 0
        self.attempted = 0
        self.log = []          # 每次作答紀錄
        self.cur = None        # 即時模式：本題作答
        # 自主作答 / 金幣模式
        self.order = []
        self.pos = 0
        self.phase = 'waiting'
        self.sent_at = 0
        self.feedback = None
        self.chest = None
        self.subs = set()


class Game:
    def __init__(self, quiz, mode, settings, questions):
        self.pin = gen_pin()
        self.token = secrets.token_urlsafe(16)
        self.title = quiz['title']
        self.mode = mode
        self.settings = settings
        self.questions = questions
        self.state = 'lobby'   # lobby / question / reveal / leaderboard / running / ended
        self.current = -1
        self.players = {}
        self.q_start = 0
        self.q_end = 0
        self.reveal = None
        self.ends_at = 0
        self.feed = []
        self.timer = None
        self.tgen = 0
        self.host_subs = set()
        self.created = now_ms()
        self.last_active = now_ms()
        self.ended_at = 0

    def touch(self):
        self.last_active = now_ms()


def is_live(g):
    return g.mode in ('classic', 'team')


# ---------------------------------------------------------------- 計時器
def set_timer(g, secs, fn):
    cancel_timer(g)
    gen = g.tgen

    def cb():
        with LOCK:
            if g.tgen == gen and GAMES.get(g.pin) is g:
                fn(g)
    t = threading.Timer(secs, cb)
    t.daemon = True
    t.start()
    g.timer = t


def cancel_timer(g):
    if g.timer:
        g.timer.cancel()
        g.timer = None
    g.tgen += 1


# ---------------------------------------------------------------- 推播
def poke_host(g):
    for sub in list(g.host_subs):
        sub.poke()


def poke_player(p):
    for sub in list(p.subs):
        sub.poke()


def poke_all(g):
    poke_host(g)
    for p in g.players.values():
        poke_player(p)


def toast(p, msg):
    for sub in list(p.subs):
        sub.send('toast', msg)


def add_feed(g, text):
    g.feed.insert(0, {'t': now_ms(), 'text': text})
    del g.feed[10:]


# ---------------------------------------------------------------- 遊戲流程
def create_game(body):
    if len(GAMES) >= 3000:
        raise ValueError('伺服器目前遊戲太多，請稍後再試')
    quiz = sanitize_quiz(body.get('quiz'))
    mode = body.get('mode') if body.get('mode') in MODES else 'classic'
    st = body.get('settings') if isinstance(body.get('settings'), dict) else {}
    settings = {
        'shuffleQuestions': bool(st.get('shuffleQuestions')),
        'shuffleOptions': bool(st.get('shuffleOptions')),
        'teamCount': clamp_int(st.get('teamCount'), 2, 6, 2),
        'useTimer': st.get('useTimer') is not False,
        'duration': clamp_int(st.get('duration'), 1, 60, 5),
        'showOnDevice': st.get('showOnDevice') is not False,
        'allowLateJoin': st.get('allowLateJoin') is not False,
    }
    qs = quiz['questions']
    if settings['shuffleOptions']:
        qs = [shuffle_options(q) for q in qs]
    if settings['shuffleQuestions'] and mode in ('classic', 'team'):
        qs = shuffled(qs)
    g = Game(quiz, mode, settings, qs)
    GAMES[g.pin] = g
    return g


def ranked(g):
    key = 'gold' if g.mode == 'gold' else 'score'
    return sorted(g.players.values(), key=lambda p: (-getattr(p, key), p.joined))


def team_stats(g):
    if g.mode != 'team':
        return None
    teams = [dict(TEAM_DEFS[i], index=i, members=0, total=0, score=0)
             for i in range(g.settings['teamCount'])]
    for p in g.players.values():
        t = teams[p.team]
        t['members'] += 1
        t['total'] += p.score
    for t in teams:
        t['score'] = int(round(t['total'] / t['members'])) if t['members'] else 0
    return teams


def start_question(g, i):
    cancel_timer(g)
    g.current = i
    g.state = 'question'
    g.reveal = None
    q = g.questions[i]
    for p in g.players.values():
        p.cur = None
    g.q_start = now_ms()
    g.q_end = g.q_start + q['time'] * 1000
    set_timer(g, q['time'] + 0.3, end_question)
    poke_all(g)


def live_answer(g, p, raw):
    if g.state != 'question' or p.cur is not None:
        return
    q = g.questions[g.current]
    t = now_ms()
    if t > g.q_end + 800:
        return
    a = clean_answer(q, raw)
    if a is None:
        return
    ms = t - g.q_start
    ok = is_correct(q, a)
    gained = 0
    if ok is True:
        p.streak += 1
        if q['points'] > 0:
            gained = speed_points(q, ms) + min(p.streak - 1, 5) * 100
    elif ok is False:
        p.streak = 0
    if ok is not None:
        p.attempted += 1
        if ok:
            p.correct += 1
    p.score += gained
    p.cur = {'answer': a, 'correct': ok, 'gained': gained, 'ms': ms}
    p.log.append({'q': g.current, 'answer': a, 'correct': ok, 'gained': gained, 'ms': ms})
    poke_player(p)
    poke_host(g)
    check_all_answered(g)


def check_all_answered(g):
    if g.state != 'question':
        return
    active = [p for p in g.players.values() if p.subs]
    if active and all(p.cur is not None for p in active):
        end_question(g)


def end_question(g):
    if g.state != 'question':
        return
    cancel_timer(g)
    q = g.questions[g.current]
    scorable = q['type'] != 'poll'
    for p in g.players.values():
        if p.cur is None:
            p.cur = {'answer': None, 'correct': False if scorable else None, 'gained': 0, 'ms': None}
            if scorable:
                p.streak = 0
                p.attempted += 1
            p.log.append(dict(p.cur, q=g.current))
    answers = [p.cur['answer'] for p in g.players.values() if p.cur['answer'] is not None]
    if q['type'] == 'text':
        counts = {}
        for a in answers:
            k = norm(a)
            counts[k] = counts.get(k, 0) + 1
        dist = [{'text': k, 'count': c, 'correct': any(norm(x) == k for x in q['answers'])}
                for k, c in sorted(counts.items(), key=lambda kv: -kv[1])[:8]]
    else:
        dist = [{'text': o, 'count': 0, 'correct': i in q['correct']} for i, o in enumerate(q['options'])]
        for a in answers:
            dist[a]['count'] += 1
    g.reveal = {
        'dist': dist,
        'answered': len(answers),
        'correct': sum(1 for p in g.players.values() if p.cur['correct']),
        'total': len(g.players),
        'correctText': correct_text(q),
    }
    g.state = 'reveal'
    poke_all(g)


def self_init(g, p):
    idx = list(range(len(g.questions)))
    p.order = shuffled(idx) if (g.settings['shuffleQuestions'] or g.mode == 'gold') else idx
    p.pos = 0
    p.phase = 'question'
    p.sent_at = now_ms()
    p.feedback = None
    p.chest = None


def start_self(g):
    g.state = 'running'
    if g.mode == 'gold':
        dur = g.settings['duration'] * 60
        g.ends_at = now_ms() + dur * 1000
        set_timer(g, dur, end_game)
    for p in g.players.values():
        self_init(g, p)
    poke_all(g)


def self_answer(g, p, raw):
    if g.state != 'running' or p.phase != 'question':
        return
    qi = p.order[p.pos]
    q = g.questions[qi]
    a = clean_answer(q, raw)
    ms = now_ms() - p.sent_at
    ok = is_correct(q, a)
    timed = g.mode == 'self' and g.settings['useTimer']
    if timed and ok and ms > q['time'] * 1000 + 2500:
        ok = False
    gained = 0
    if ok is True:
        p.streak += 1
        if g.mode == 'self' and q['points'] > 0:
            gained = speed_points(q, ms) if timed else q['points']
    elif ok is False:
        p.streak = 0
    if ok is not None:
        p.attempted += 1
        if ok:
            p.correct += 1
    p.score += gained
    p.log.append({'q': qi, 'answer': a, 'correct': ok, 'gained': gained, 'ms': ms})
    p.feedback = {
        'correct': ok, 'gained': gained,
        'correctText': correct_text(q), 'yourText': answer_text(q, a),
        'poll': q['type'] == 'poll',
    }
    p.phase = 'chest' if (g.mode == 'gold' and ok is True) else 'feedback'
    poke_player(p)
    poke_host(g)


def self_next(g, p):
    if g.state != 'running' or p.phase not in ('feedback', 'chestResult'):
        return
    p.pos += 1
    if p.pos >= len(p.order):
        if g.mode == 'gold':
            p.order = shuffled(range(len(g.questions)))
            p.pos = 0
        else:
            p.phase = 'finished'
            poke_player(p)
            poke_host(g)
            return
    p.phase = 'question'
    p.sent_at = now_ms()
    p.feedback = None
    p.chest = None
    poke_player(p)
    poke_host(g)


# ---- 金幣寶箱
CHEST_TABLE = [('gain', 34), ('bonus', 14), ('double', 5), ('steal', 14),
               ('lose', 9), ('nothing', 8), ('swap', 3)]


def roll_chest():
    r = random.uniform(0, sum(w for _, w in CHEST_TABLE))
    kind = CHEST_TABLE[-1][0]
    for k, w in CHEST_TABLE:
        r -= w
        if r < 0:
            kind = k
            break
    if kind == 'gain':
        n = random.choice([10, 20, 30, 40, 50, 75, 100])
        return {'kind': kind, 'n': n, 'label': '+%d 金幣' % n, 'icon': '💰'}
    if kind == 'bonus':
        n = random.choice([10, 25, 50])
        return {'kind': kind, 'n': n, 'label': '+%d%%' % n, 'icon': '📈'}
    if kind == 'double':
        return {'kind': kind, 'label': '金幣 ×2', 'icon': '✨'}
    if kind == 'steal':
        n = random.choice([10, 25])
        return {'kind': kind, 'n': n, 'label': '偷取 %d%%' % n, 'icon': '🦝'}
    if kind == 'lose':
        n = random.choice([10, 25])
        return {'kind': kind, 'n': n, 'label': '失去 %d%%' % n, 'icon': '💸'}
    if kind == 'swap':
        return {'kind': kind, 'label': '交換金幣', 'icon': '🔄'}
    return {'kind': 'nothing', 'label': '空寶箱', 'icon': '📦'}


def apply_chest(g, p, c):
    before = p.gold
    others = [x for x in g.players.values() if x is not p]
    k = c['kind']
    msg = ''
    if k == 'gain':
        p.gold += c['n']
        msg = '獲得 %d 金幣！' % c['n']
    elif k == 'bonus':
        add = max(10, int(round(p.gold * c['n'] / 100.0)))
        p.gold += add
        msg = '金幣增加 %d%%（+%d）！' % (c['n'], add)
    elif k == 'double':
        add = max(25, p.gold)
        p.gold += add
        msg = '金幣翻倍！（+%d）' % add
        if add >= 100:
            add_feed(g, '✨ %s 的金幣翻倍了！' % p.name)
    elif k == 'steal':
        rich = [x for x in others if x.gold > 0]
        if not rich:
            p.gold += 20
            msg = '沒有人可以偷，改得到 20 金幣'
        else:
            t = random.choice(rich)
            take = max(1, int(round(t.gold * c['n'] / 100.0)))
            t.gold -= take
            p.gold += take
            msg = '你從 %s 偷走了 %d 金幣！' % (t.name, take)
            add_feed(g, '🦝 %s 從 %s 偷走 %d 金幣' % (p.name, t.name, take))
            toast(t, '😱 %s 偷走了你 %d 金幣！' % (p.name, take))
            poke_player(t)
    elif k == 'lose':
        lose = int(round(p.gold * c['n'] / 100.0))
        p.gold -= lose
        msg = ('糟糕！失去 %d 金幣' % lose) if lose else '糟糕！還好你本來就沒有金幣 😅'
    elif k == 'swap':
        cands = [x for x in others if x.gold != p.gold]
        if not cands:
            p.gold += 20
            msg = '沒有人可以交換，改得到 20 金幣'
        else:
            t = random.choice(cands)
            p.gold, t.gold = t.gold, p.gold
            msg = '你和 %s 交換了金幣！' % t.name
            add_feed(g, '🔄 %s 和 %s 交換了金幣' % (p.name, t.name))
            toast(t, '🔄 %s 和你交換了金幣！' % p.name)
            poke_player(t)
    else:
        msg = '什麼都沒有……'
    return msg, p.gold - before


def open_chest(g, p, choice):
    if g.state != 'running' or p.phase != 'chest':
        return
    choice = clamp_int(choice, 0, 2, 0)
    chests = [roll_chest() for _ in range(3)]
    msg, delta = apply_chest(g, p, chests[choice])
    p.chest = {'choice': choice, 'chests': [{'label': c['label'], 'icon': c['icon']} for c in chests],
               'msg': msg, 'delta': delta}
    p.phase = 'chestResult'
    poke_player(p)
    poke_host(g)


def end_game(g):
    cancel_timer(g)
    g.state = 'ended'
    g.ended_at = now_ms()
    poke_all(g)


def host_action(g, body):
    t = body.get('type')
    if t == 'start' and g.state == 'lobby':
        if is_live(g):
            start_question(g, 0)
        else:
            start_self(g)
    elif t == 'skip' and g.state == 'question':
        end_question(g)
    elif t == 'leaderboard' and g.state == 'reveal':
        g.state = 'leaderboard'
        poke_all(g)
    elif t == 'next' and g.state in ('reveal', 'leaderboard'):
        if g.current + 1 < len(g.questions):
            start_question(g, g.current + 1)
        else:
            end_game(g)
    elif t == 'end' and g.state != 'ended':
        end_game(g)
    elif t == 'kick':
        p = g.players.pop(s(body.get('playerId'), 64), None)
        if p:
            for sub in list(p.subs):
                sub.send('kicked', {})
                sub.closed = True
            check_all_answered(g)
            poke_host(g)
    elif t == 'shuffleTeams' and g.mode == 'team' and g.state == 'lobby':
        tc = g.settings['teamCount']
        for i, p in enumerate(shuffled(g.players.values())):
            p.team = i % tc
        poke_all(g)


# ---------------------------------------------------------------- 畫面資料
def img_url(g, qi):
    im = g.questions[qi]['image']
    if im.startswith('data:'):
        return '/api/img?pin=%s&q=%d' % (g.pin, qi)
    return im


def public_q(g, qi, num, total, hide=False):
    q = g.questions[qi]
    return {
        'type': q['type'],
        'text': '' if hide else q['text'],
        'image': '' if hide else img_url(g, qi),
        'options': [('' if hide else o) for o in q['options']],
        'time': q['time'], 'points': q['points'], 'num': num, 'total': total,
    }


def build_report(g):
    qs = g.questions
    stats = [{'attempts': 0, 'correct': 0} for _ in qs]
    players = []
    teams = {t['index']: t['name'] for t in (team_stats(g) or [])}
    for rank, p in enumerate(ranked(g), 1):
        answers = {}
        for l in p.log:
            if l['correct'] is not None:
                stats[l['q']]['attempts'] += 1
                if l['correct']:
                    stats[l['q']]['correct'] += 1
            answers[str(l['q'])] = {'text': answer_text(qs[l['q']], l['answer']), 'correct': l['correct']}
        players.append({
            'rank': rank, 'name': p.name, 'team': teams.get(p.team, ''),
            'score': p.score, 'gold': p.gold, 'correct': p.correct, 'attempted': p.attempted,
            'answers': None if g.mode == 'gold' else answers,
        })
    questions = [{'text': q['text'] or '（圖片題）', 'type': q['type'], 'correctText': correct_text(q),
                  'attempts': st['attempts'], 'correct': st['correct']} for q, st in zip(qs, stats)]
    return {'players': players, 'questions': questions}


def host_view(g):
    total = len(g.questions)
    v = {
        'pin': g.pin, 'mode': g.mode, 'title': g.title, 'state': g.state, 'settings': g.settings,
        'total': total, 'current': g.current, 'teams': team_stats(g),
        'players': [{
            'id': p.id, 'name': p.name, 'team': p.team, 'score': p.score, 'gold': p.gold,
            'connected': bool(p.subs), 'rank': i + 1, 'answered': p.cur is not None,
            'correct': p.correct, 'attempted': p.attempted, 'done': len(p.log),
            'phase': p.phase, 'streak': p.streak,
        } for i, p in enumerate(ranked(g))],
    }
    if is_live(g) and g.current >= 0:
        q = g.questions[g.current]
        v['question'] = dict(q, image=img_url(g, g.current))
        v['qEnd'] = g.q_end
    if g.state in ('reveal', 'leaderboard'):
        v['reveal'] = g.reveal
    if g.mode == 'gold':
        v['endsAt'] = g.ends_at
        v['feed'] = g.feed
    if g.state == 'ended':
        v['report'] = build_report(g)
    return v


def player_view(g, p):
    rk = ranked(g)
    rank = rk.index(p) + 1 if p in rk else 0
    v = {
        'state': g.state, 'mode': g.mode, 'title': g.title, 'name': p.name,
        'team': dict(TEAM_DEFS[p.team]) if p.team is not None else None,
        'score': p.score, 'gold': p.gold, 'rank': rank, 'players': len(rk), 'streak': p.streak,
        'correct': p.correct, 'attempted': p.attempted,
    }
    total = len(g.questions)
    if is_live(g):
        if g.state == 'question':
            v['qIndex'] = g.current
            v['question'] = public_q(g, g.current, g.current + 1, total, hide=not g.settings['showOnDevice'])
            v['qEnd'] = g.q_end
            v['answered'] = p.cur is not None
        elif g.state in ('reveal', 'leaderboard') and p.cur is not None:
            q = g.questions[g.current]
            v['result'] = dict(p.cur, poll=q['type'] == 'poll', correctText=correct_text(q),
                               yourText=answer_text(q, p.cur['answer']))
            v.pop('answer', None)
            v['result'].pop('answer', None)
    elif g.state == 'running':
        v['phase'] = p.phase
        v['done'] = len(p.log)
        v['total'] = total
        if g.mode == 'gold':
            v['endsAt'] = g.ends_at
        if p.phase == 'question':
            qi = p.order[p.pos]
            num = (len(p.log) + 1) if g.mode == 'gold' else (p.pos + 1)
            v['question'] = public_q(g, qi, num, total)
            v['qKey'] = '%d-%d' % (len(p.log), qi)
            if g.mode == 'self' and g.settings['useTimer']:
                v['qEnd'] = p.sent_at + g.questions[qi]['time'] * 1000
        elif p.phase in ('feedback', 'chest'):
            v['feedback'] = p.feedback
        elif p.phase == 'chestResult':
            v['chest'] = p.chest
    if g.state == 'ended' and g.mode == 'team':
        ts = sorted(team_stats(g), key=lambda t: -t['score'])
        v['teamRank'] = next((i + 1 for i, t in enumerate(ts) if t['index'] == p.team), 0)
        v['teamScore'] = next((t['score'] for t in ts if t['index'] == p.team), 0)
    return v


# ---------------------------------------------------------------- API
def api_host_create(body):
    g = create_game(body)
    return {'ok': True, 'pin': g.pin, 'token': g.token}


def get_host_game(body):
    g = GAMES.get(s(body.get('pin'), 12))
    if not g or not secrets.compare_digest(g.token, s(body.get('token'), 64)):
        raise ValueError('找不到這場遊戲，可能已經結束')
    return g


def api_host_action(body):
    g = get_host_game(body)
    g.touch()
    host_action(g, body)
    return {'ok': True}


def api_player_join(body):
    pin = s(body.get('pin'), 12).strip()
    g = GAMES.get(pin)
    if not g:
        raise ValueError('找不到這個遊戲 PIN，請確認數字是否正確')
    pid = s(body.get('playerId'), 64)
    if pid and pid in g.players:
        p = g.players[pid]
        return {'ok': True, 'playerId': p.id, 'name': p.name}
    if g.state == 'ended':
        raise ValueError('這場遊戲已經結束了')
    if g.state != 'lobby' and not g.settings['allowLateJoin']:
        raise ValueError('遊戲已經開始，老師沒有開放中途加入')
    name = re.sub(r'[\x00-\x1f\x7f]', '', s(body.get('name'), 60))
    name = re.sub(r'\s+', ' ', name).strip()[:20]
    if not name:
        raise ValueError('請輸入暱稱')
    if len(g.players) >= 500:
        raise ValueError('這場遊戲人數已滿')
    if any(x.name.lower() == name.lower() for x in g.players.values()):
        raise ValueError('「%s」已經有人使用，請換一個暱稱' % name)
    team = None
    if g.mode == 'team':
        counts = [0] * g.settings['teamCount']
        for x in g.players.values():
            counts[x.team] += 1
        team = min(range(len(counts)), key=lambda i: (counts[i], i))
    p = Player(secrets.token_urlsafe(12), name, team)
    g.players[p.id] = p
    if g.state == 'running':
        self_init(g, p)
    g.touch()
    poke_host(g)
    return {'ok': True, 'playerId': p.id, 'name': p.name}


def api_player_act(body):
    g = GAMES.get(s(body.get('pin'), 12))
    p = g.players.get(s(body.get('playerId'), 64)) if g else None
    if not p:
        raise ValueError('你已經不在這場遊戲中')
    g.touch()
    t = body.get('type')
    if t == 'answer':
        if is_live(g):
            if body.get('qIndex') != g.current:
                return {'ok': False, 'error': '題目已經換了'}
            live_answer(g, p, body.get('answer'))
        else:
            self_answer(g, p, body.get('answer'))
    elif t == 'next':
        self_next(g, p)
    elif t == 'chest':
        open_chest(g, p, body.get('choice'))
    return {'ok': True}


POST_ROUTES = {
    '/api/host/create': api_host_create,
    '/api/host/action': api_host_action,
    '/api/player/join': api_player_join,
    '/api/player/act': api_player_act,
}

MIME = {
    '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8',
    '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
    '.gif': 'image/gif', '.webp': 'image/webp', '.ico': 'image/x-icon', '.txt': 'text/plain; charset=utf-8',
}


def lan_urls():
    ips = []
    try:
        so = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        so.connect(('10.255.255.255', 1))
        ips.append(so.getsockname()[0])
        so.close()
    except OSError:
        pass
    try:
        for ip in socket.gethostbyname_ex(socket.gethostname())[2]:
            if ip not in ips:
                ips.append(ip)
    except OSError:
        pass
    return ['http://%s:%d' % (ip, PORT) for ip in ips if not ip.startswith('127.')]


class Handler(BaseHTTPRequestHandler):
    server_version = 'QuizArena/1.0'

    def log_message(self, fmt, *args):
        pass

    # ---- 回應
    def send_json(self, obj, code=200):
        data = json.dumps(obj, ensure_ascii=False).encode('utf-8')
        self.send_response(code)
        self.send_header('Content-Type', 'application/json; charset=utf-8')
        self.send_header('Content-Length', str(len(data)))
        self.send_header('Cache-Control', 'no-store')
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):
        u = urlparse(self.path)
        qs = parse_qs(u.query)

        def q(k):
            return (qs.get(k) or [''])[0]
        if u.path == '/api/info':
            return self.send_json({'lanUrls': lan_urls()})
        if u.path == '/healthz':
            return self.send_json({'ok': True, 'games': len(GAMES)})
        if u.path == '/api/host/stream':
            return self.host_stream(q('pin'), q('token'))
        if u.path == '/api/player/stream':
            return self.player_stream(q('pin'), q('pid'))
        if u.path == '/api/img':
            return self.serve_img(q('pin'), q('q'))
        return self.serve_static(u.path)

    def do_POST(self):
        path = urlparse(self.path).path
        fn = POST_ROUTES.get(path)
        if not fn:
            return self.send_json({'ok': False, 'error': 'not found'}, 404)
        try:
            length = int(self.headers.get('Content-Length') or 0)
        except ValueError:
            length = 0
        if length > 30000000:
            return self.send_json({'ok': False, 'error': '資料太大（圖片可能太多）'}, 413)
        try:
            body = json.loads(self.rfile.read(length).decode('utf-8') or '{}')
            if not isinstance(body, dict):
                raise ValueError
        except (ValueError, UnicodeDecodeError):
            return self.send_json({'ok': False, 'error': '資料格式錯誤'}, 400)
        try:
            with LOCK:
                res = fn(body)
        except ValueError as e:
            res = {'ok': False, 'error': str(e)}
        except Exception as e:  # noqa
            import traceback
            traceback.print_exc()
            res = {'ok': False, 'error': '伺服器發生錯誤'}
        self.send_json(res)

    # ---- 靜態檔案
    def serve_static(self, path):
        rel = os.path.normpath(unquote(path).lstrip('/')) if path not in ('', '/') else 'index.html'
        if rel.startswith('..') or os.path.isabs(rel):
            return self.send_error(404)
        full = os.path.join(PUBLIC, rel)
        if os.path.isdir(full):
            full = os.path.join(full, 'index.html')
        if not os.path.isfile(full) and os.path.isfile(full + '.html'):
            full += '.html'
        if not os.path.isfile(full):
            return self.send_error(404)
        with open(full, 'rb') as f:
            data = f.read()
        self.send_response(200)
        self.send_header('Content-Type', MIME.get(os.path.splitext(full)[1].lower(), 'application/octet-stream'))
        self.send_header('Content-Length', str(len(data)))
        self.send_header('Cache-Control', 'no-cache')
        self.end_headers()
        self.wfile.write(data)

    def serve_img(self, pin, qi):
        with LOCK:
            g = GAMES.get(pin)
            try:
                im = g.questions[int(qi)]['image'] if g else ''
            except (ValueError, IndexError):
                im = ''
        m = re.match(r'^data:(image/[a-z+]+);base64,(.*)$', im, re.S)
        if not m:
            return self.send_error(404)
        data = base64.b64decode(m.group(2))
        self.send_response(200)
        self.send_header('Content-Type', m.group(1))
        self.send_header('Content-Length', str(len(data)))
        self.send_header('Cache-Control', 'public, max-age=86400')
        self.end_headers()
        self.wfile.write(data)

    # ---- 即時推播（Server-Sent Events）
    def host_stream(self, pin, token):
        sub = Sub()
        with LOCK:
            g = GAMES.get(pin)
            if not g or not secrets.compare_digest(g.token, token):
                return self.send_json({'ok': False}, 404)
            g.host_subs.add(sub)

        def view():
            return host_view(g) if GAMES.get(pin) is g else None

        def leave():
            g.host_subs.discard(sub)
        self.run_stream(sub, view, leave, throttle=0.15)

    def player_stream(self, pin, pid):
        sub = Sub()
        with LOCK:
            g = GAMES.get(pin)
            p = g.players.get(pid) if g else None
            if not p:
                return self.send_json({'ok': False}, 404)
            p.subs.add(sub)
            g.touch()
            poke_host(g)

        def view():
            return player_view(g, p) if (GAMES.get(pin) is g and g.players.get(pid) is p) else None

        def leave():
            p.subs.discard(sub)
            if g.players.get(pid) is p:
                poke_host(g)
                if not p.subs and is_live(g):
                    check_all_answered(g)
        self.run_stream(sub, view, leave, throttle=0.05)

    def run_stream(self, sub, view_fn, leave_fn, throttle):
        try:
            self.send_response(200)
            self.send_header('Content-Type', 'text/event-stream; charset=utf-8')
            self.send_header('Cache-Control', 'no-cache, no-transform')
            self.send_header('X-Accel-Buffering', 'no')
            self.send_header('Connection', 'keep-alive')
            self.end_headers()
            self.wfile.write(b'retry: 2000\n\n')
            self.wfile.flush()
            last = None
            sub.ev.set()
            while True:
                fired = sub.ev.wait(15)
                if not fired:
                    self.wfile.write(b': ping\n\n')
                    self.wfile.flush()
                    continue
                sub.ev.clear()
                with LOCK:
                    msgs, sub.msgs = sub.msgs, []
                    data = None if sub.closed else view_fn()
                out = []
                if data is not None:
                    js = json.dumps(data, ensure_ascii=False, separators=(',', ':'))
                    if js != last:
                        last = js
                        out.append('event: state\ndata: {"serverNow":%d,%s\n\n' % (now_ms(), js[1:]))
                for ev, d in msgs:
                    out.append('event: %s\ndata: %s\n\n' % (ev, json.dumps(d, ensure_ascii=False)))
                if out:
                    self.wfile.write(''.join(out).encode('utf-8'))
                    self.wfile.flush()
                if sub.closed or (data is None and not msgs):
                    break
                time.sleep(throttle)
        except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError, OSError):
            pass
        finally:
            sub.closed = True
            with LOCK:
                leave_fn()


# ---------------------------------------------------------------- 清理過期遊戲
def cleanup_loop():
    while True:
        time.sleep(300)
        t = now_ms()
        with LOCK:
            for pin, g in list(GAMES.items()):
                idle = t - g.last_active > 4 * 3600 * 1000
                old_end = g.state == 'ended' and t - g.ended_at > 3 * 3600 * 1000
                if idle or old_end:
                    cancel_timer(g)
                    del GAMES[pin]
                    for sub in list(g.host_subs):
                        sub.closed = True
                        sub.poke()
                    for p in g.players.values():
                        for sub in list(p.subs):
                            sub.closed = True
                            sub.poke()


class Server(ThreadingHTTPServer):
    daemon_threads = True
    allow_reuse_address = True
    request_queue_size = 128

    def handle_error(self, request, client_address):
        # 手機切換網路、關閉分頁時常見的斷線，不需要顯示錯誤訊息
        import sys
        if isinstance(sys.exc_info()[1], (ConnectionError, TimeoutError)):
            return
        super().handle_error(request, client_address)


def main():
    threading.Thread(target=cleanup_loop, daemon=True).start()
    httpd = Server((HOST, PORT), Handler)
    print('=' * 56)
    print(' QuizArena 課堂互動問答平台已啟動')
    print(' 老師在這台電腦開啟： http://localhost:%d/teacher' % PORT)
    for u in lan_urls():
        print(' 學生（同一個 Wi-Fi）： %s' % u)
    print(' 按 Ctrl + C 可以關閉伺服器')
    print('=' * 56, flush=True)
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        print('\n伺服器已關閉')


if __name__ == '__main__':
    main()
