/* QuizArena 學生作答畫面 */
(function () {
  const app = document.getElementById('app');
  const esc = QA.esc;
  const params = new URLSearchParams(location.search);
  let pin = (params.get('pin') || '').replace(/\D/g, '');
  let me = JSON.parse(sessionStorage.getItem('qa.player') || 'null');
  let V = null, sig = '', stream = null, sending = false;
  let typed = '', typedKey = '', autoSubmitted = '';

  function save() { if (me) sessionStorage.setItem('qa.player', JSON.stringify(me)); else sessionStorage.removeItem('qa.player'); }

  // ------------------------------------------------------------ 加入
  function joinForm(err, name) {
    if (stream) stream.close();
    stream = null; V = null; sig = '';
    app.innerHTML = `<div class="center-wrap" style="min-height:auto;flex:1">
      <div class="logo">Quiz<span style="color:#fde047">Arena</span></div>
      <div class="tagline">輸入 PIN 和暱稱加入遊戲</div>
      <form class="join-card" id="joinForm" autocomplete="off">
        <input id="jPin" type="text" inputmode="numeric" maxlength="6" placeholder="遊戲 PIN" value="${esc(pin)}" required>
        <input id="jName" type="text" maxlength="20" placeholder="你的暱稱" value="${esc(name || '')}" required>
        <div class="join-err" id="jErr">${esc(err || '')}</div>
        <button class="btn btn-primary btn-lg" type="submit" id="jBtn">加入 ➜</button>
      </form></div>`;
    const f = document.getElementById('joinForm');
    (pin ? document.getElementById('jName') : document.getElementById('jPin')).focus();
    document.getElementById('jPin').addEventListener('input', e => { e.target.value = e.target.value.replace(/\D/g, ''); });
    f.addEventListener('submit', async e => {
      e.preventDefault();
      const p = document.getElementById('jPin').value.trim(), n = document.getElementById('jName').value.trim();
      if (!p || !n) return;
      const btn = document.getElementById('jBtn'); btn.disabled = true; btn.textContent = '加入中……';
      const r = await doJoin(p, n, null);
      if (!r.ok) { document.getElementById('jErr').textContent = r.error; btn.disabled = false; btn.textContent = '加入 ➜'; }
    });
  }

  async function doJoin(p, name, playerId) {
    const r = await QA.api('/api/player/join', { pin: p, name, playerId });
    if (!r.ok) return r;
    pin = p;
    me = { pin: p, playerId: r.playerId, name: r.name };
    save();
    history.replaceState(null, '', '/play?pin=' + p);
    connect();
    return r;
  }

  async function rejoin() {
    app.innerHTML = '<div class="play-center"><div class="spinner"></div><p>重新連線中……</p></div>';
    const r = await doJoin(me.pin, me.name, me.playerId);
    if (!r.ok) {
      if (/連線失敗/.test(r.error)) { setTimeout(rejoin, 3000); return; }
      const n = me.name; me = null; save();
      joinForm(r.error, n);
    }
  }

  function connect() {
    if (stream) stream.close();
    stream = QA.stream(`/api/player/stream?pin=${me.pin}&pid=${encodeURIComponent(me.playerId)}`, {
      state(v) { QA.syncClock(v.serverNow); V = v; render(); },
      toast(m) { QA.toast(m, 'bad'); QA.beep(200, 0.3, 'sawtooth'); },
      kicked() {
        stream.close(); me = null; save();
        showMsg('👋', '你已被老師移出遊戲', '如果是誤會，可以重新加入。');
      },
      onConnect() { banner(false); },
      onError() { banner(true); },
      async onGone() {
        const r = await QA.api('/api/player/join', { pin: me.pin, playerId: me.playerId, name: me.name });
        if (r.ok) {
          if (r.playerId !== me.playerId) { me.playerId = r.playerId; save(); connect(); return true; }
          return false;
        }
        if (/連線失敗/.test(r.error)) return false;
        stream.close(); banner(false); me = null; save();
        showMsg('🏁', '遊戲已經結束', r.error);
        return true;
      },
    });
  }

  function banner(on) {
    let el = document.getElementById('connLost');
    if (on && !el) { el = document.createElement('div'); el.id = 'connLost'; el.className = 'conn-lost'; el.textContent = '連線中斷，重新連線中……'; document.body.appendChild(el); }
    if (!on && el) el.remove();
  }

  function showMsg(icon, title, text) {
    sig = '';
    app.innerHTML = `<div class="play-center"><div class="big">${icon}</div><h2>${esc(title)}</h2><p>${esc(text || '')}</p>
      <p style="margin-top:14px"><button class="btn btn-white btn-lg" data-act="rejoin">重新加入</button></p></div>`;
  }

  // ------------------------------------------------------------ 畫面
  function render() {
    const v = V;
    const s = JSON.stringify(Object.assign({}, v, { serverNow: 0 }));
    if (s === sig) return;
    const prevKey = sig ? screenKey(JSON.parse(sig)) : '';
    sig = s; sending = false;
    app.innerHTML = topBar(v) + `<div class="play-main">${body(v)}</div>`;
    QA.tick();
    const k = screenKey(v);
    if (k !== prevKey) onEnter(v);
    const inp = document.getElementById('textAns');
    if (inp && window.matchMedia('(pointer:fine)').matches) inp.focus();
  }
  function screenKey(v) { return [v.state, v.qIndex, v.phase, v.qKey, v.answered, !!v.result].join('|'); }
  function onEnter(v) {
    const r = v.result || v.feedback;
    if ((v.state === 'reveal' || v.phase === 'feedback' || v.phase === 'chest') && r && !r.poll) {
      r.correct ? (QA.beep(784, 0.12), setTimeout(() => QA.beep(1047, 0.2), 120)) : QA.beep(220, 0.35, 'square');
    }
    if (v.state === 'ended' && v.rank && v.rank <= 3) QA.confetti(90);
  }

  function topBar(v) {
    const score = v.mode === 'gold' ? '💰 ' + v.gold : v.score + ' 分';
    return `<div class="play-top">
      ${v.team ? `<span class="team-dot" style="background:${v.team.color}"></span>` : ''}
      <span class="nm">${esc(v.name)}${v.team ? ' · ' + esc(v.team.name) : ''}</span>
      ${v.mode === 'gold' && v.state === 'running' ? `<span class="pill">⏱ <span data-ends="${v.endsAt}" data-kind="mmss"></span></span>` : ''}
      ${v.state !== 'lobby' ? `<span class="sc">${score}</span>` : ''}
    </div>`;
  }
  const center = (icon, title, text, extra) =>
    `<div class="play-center"><div class="big">${icon}</div><h2>${title}</h2>${text ? `<p>${text}</p>` : ''}${extra || ''}</div>`;

  function body(v) {
    if (v.state === 'lobby') {
      const hint = { classic: '題目會出現在大螢幕，答越快分數越高！', team: '和隊友一起拚分數！', self: '老師開始後，你可以照自己的速度作答。', gold: '答對就能開寶箱，搶最多金幣！' }[v.mode];
      return center('✅', '你已經加入了！', `<b>${esc(v.name)}</b>${v.team ? `<br>你是 <b style="color:${v.team.color};background:#fff;padding:0 8px;border-radius:6px">${esc(v.team.name)}</b>` : ''}`,
        `<p style="opacity:.8;margin-top:10px">${hint}</p><p style="opacity:.6;margin-top:16px">等待老師開始……</p>`);
    }
    if (v.state === 'ended') return finalView(v);
    if (v.state === 'question') {
      if (v.answered) return center('⏳', '已送出答案！', '等待其他同學作答……');
      return questionUI(v, v.question, 'L' + v.qIndex, v.qEnd);
    }
    if (v.state === 'reveal' || v.state === 'leaderboard') return liveResult(v);
    if (v.state === 'running') {
      switch (v.phase) {
        case 'question': return questionUI(v, v.question, v.qKey, v.qEnd);
        case 'feedback': return feedbackCard(v, v.feedback, true);
        case 'chest': return chestPick();
        case 'chestResult': return chestResult(v);
        case 'finished': return center('🏁', '全部完成了！', `答對 <b>${v.correct}</b> / ${v.attempted} 題 · ${v.score} 分`, '<p style="opacity:.7;margin-top:10px">等待老師公布結果……</p>');
      }
    }
    return center('⏳', '請稍候', '');
  }

  function questionUI(v, q, key, qEnd) {
    const hasText = q.options.some(o => o);
    const total = v.mode === 'gold' ? '' : ' / ' + q.total;
    let ans;
    if (q.type === 'text') {
      ans = `<form class="text-answer" id="textForm">
          <input id="textAns" type="text" maxlength="100" placeholder="輸入你的答案" autocomplete="off" enterkeyhint="send" data-key="${esc(key)}" value="${esc(typedKey === key ? typed : '')}">
          <button class="btn btn-white btn-lg" type="submit">送出答案</button></form>`;
    } else {
      ans = `<div class="pq-opts ${hasText ? 'has-text' : ''}">${q.options.map((o, i) => `
          <button class="pq-opt" data-ans="${i}" style="background:${QA.COLORS[i]}"><span class="sh">${QA.SHAPES[i]}</span>${hasText ? `<span>${esc(o)}</span>` : ''}</button>`).join('')}</div>`;
    }
    return `<div class="pq-head"><span class="pill">第 ${q.num}${total} 題</span><span class="grow"></span>
        ${qEnd ? `<span class="pq-timer" data-ends="${qEnd}">${q.time}</span>` : ''}</div>
      ${q.text ? `<div class="pq-text">${esc(q.text)}</div>` : (!hasText && q.type !== 'text' ? '<p style="text-align:center;opacity:.85;margin:0">👀 看大螢幕的題目，選擇對應的顏色</p>' : '')}
      ${QA.imgTag(q.image, 'pq-img')}
      ${ans}`;
  }

  function liveResult(v) {
    const r = v.result;
    if (!r) return center('⏳', '等待下一題', '請看大螢幕');
    return feedbackCard(v, r, false);
  }

  function feedbackCard(v, r, withNext) {
    let cls, icon, title, extra = '';
    if (r.poll) { cls = 'neutral'; icon = '🗳️'; title = '謝謝你的回答！'; extra = `<div class="ans">你選了：${esc(r.yourText)}</div>`; }
    else if (r.correct) {
      cls = 'ok'; icon = '🎉'; title = '答對了！';
      if (v.mode !== 'gold') extra = `<div class="gain">+${r.gained}</div>`;
      if (v.streak >= 2) extra += `<div style="font-weight:800;color:#f76b15">🔥 連續答對 ${v.streak} 題</div>`;
    } else {
      cls = 'bad';
      const none = r.yourText === '（未作答）';
      icon = none ? '⏰' : '😢'; title = none ? '時間到了！' : '答錯了';
      extra = `${none ? '' : `<div class="ans">你的答案：${esc(r.yourText)}</div>`}<div class="ans">✔ 正確答案：<b>${esc(r.correctText)}</b></div>`;
    }
    let rank = '';
    if (v.mode !== 'gold' && v.mode !== 'self' && !r.poll) rank = `<div class="rank">目前第 ${v.rank} 名（共 ${v.players} 人）</div>`;
    if (v.mode === 'self') rank = `<div class="rank">進度 ${v.done} / ${v.total} · 答對 ${v.correct} 題</div>`;
    const next = withNext ? `<button class="btn btn-primary btn-lg" style="width:100%;margin-top:16px" data-act="next">下一題 ➜</button>` : '<div class="hint" style="margin-top:12px">請看大螢幕</div>';
    return `<div class="play-center"><div class="fb-card ${cls}"><div class="big">${icon}</div><h2>${title}</h2>${extra}${rank}${next}</div></div>`;
  }

  function chestPick() {
    return center('🎉', '答對了！選一個寶箱', '', `<div class="chests" style="margin-top:14px">${[0, 1, 2].map(i => `<button class="chest" data-chest="${i}">🎁</button>`).join('')}</div>`);
  }
  function chestResult(v) {
    const c = v.chest;
    const color = c.delta > 0 ? '#86efac' : c.delta < 0 ? '#fca5a5' : '#fff';
    return center(c.chests[c.choice].icon, esc(c.msg), `<b style="color:${color};font-size:1.4rem">${c.delta > 0 ? '+' : ''}${c.delta} 金幣</b>`,
      `<div class="chests" style="margin-top:14px">${c.chests.map((x, i) => `<div class="chest ${i === c.choice ? 'pick' : 'other'}">${x.icon}<small>${esc(x.label)}</small></div>`).join('')}</div>
       <button class="btn btn-white btn-lg" style="margin-top:20px;min-width:220px" data-act="next">下一題 ➜</button>`);
  }

  function finalView(v) {
    const score = v.mode === 'gold' ? `💰 ${v.gold} 金幣` : `${v.score} 分`;
    const acc = v.attempted ? Math.round(v.correct / v.attempted * 100) : 0;
    const emoji = v.rank === 1 ? '🏆' : v.rank === 2 ? '🥈' : v.rank === 3 ? '🥉' : '🎉';
    return `<div class="play-center">
      <div class="big">${emoji}</div>
      <p>你的名次</p>
      <div class="final-rank">第 ${v.rank || '-'} 名</div>
      <p>共 ${v.players} 人 · ${score}</p>
      <p>答對 ${v.correct} / ${v.attempted} 題（${acc}%）</p>
      ${v.mode === 'team' && v.teamRank ? `<div class="fb-card neutral" style="margin-top:10px"><b>${esc(v.team.name)}</b> 獲得第 ${v.teamRank} 名（平均 ${v.teamScore} 分）</div>` : ''}
      <p style="opacity:.7;margin-top:14px">謝謝參與！</p>
    </div>`;
  }

  // ------------------------------------------------------------ 作答
  function act(type, extra) {
    if (!me) return;
    return QA.api('/api/player/act', { pin: me.pin, playerId: me.playerId, type, ...(extra || {}) }).then(r => {
      if (!r.ok) { sending = false; app.querySelectorAll('button').forEach(b => { b.disabled = false; }); QA.toast(r.error || '送出失敗', 'bad'); }
      return r;
    });
  }
  function answer(a) {
    if (sending || !V) return;
    sending = true;
    app.querySelectorAll('[data-ans], #textForm button').forEach(b => { b.disabled = true; });
    act('answer', { answer: a, qIndex: V.qIndex });
  }

  app.addEventListener('click', e => {
    const a = e.target.closest('[data-ans]');
    if (a) { a.style.outline = '4px solid #fff'; return answer(+a.dataset.ans); }
    const c = e.target.closest('[data-chest]');
    if (c) {
      if (sending) return; sending = true;
      c.classList.add('pick'); app.querySelectorAll('[data-chest]').forEach(x => { x.disabled = true; });
      QA.beep(660, 0.1);
      return act('chest', { choice: +c.dataset.chest });
    }
    const b = e.target.closest('[data-act]');
    if (!b) return;
    if (b.dataset.act === 'next') { if (sending) return; sending = true; b.disabled = true; act('next'); }
    if (b.dataset.act === 'rejoin') joinForm('', me ? me.name : '');
  });
  app.addEventListener('submit', e => {
    if (e.target.id !== 'textForm') return;
    e.preventDefault();
    const val = document.getElementById('textAns').value.trim();
    if (!val) return QA.toast('請先輸入答案');
    answer(val);
  });
  app.addEventListener('input', e => {
    if (e.target.id === 'textAns') { typed = e.target.value; typedKey = e.target.dataset.key; }
  });

  // 自主作答的限時：時間到自動送出
  setInterval(() => {
    if (!V || V.state !== 'running' || V.phase !== 'question' || !V.qEnd) return;
    if (QA.now() > V.qEnd + 300 && autoSubmitted !== V.qKey) {
      autoSubmitted = V.qKey;
      sending = false;
      const val = typedKey === V.qKey && typed.trim() ? typed.trim() : null;
      act('answer', { answer: val });
    }
  }, 300);

  // ------------------------------------------------------------ 開始
  if (me && (!pin || me.pin === pin)) { pin = me.pin; rejoin(); }
  else { me = null; save(); joinForm(); }
})();
