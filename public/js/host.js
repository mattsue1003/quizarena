/* QuizArena 大螢幕主持畫面 */
(function () {
  const app = document.getElementById('app');
  const esc = QA.esc;
  const params = new URLSearchParams(location.search);
  let V = null, key = '', base = location.origin, auth = null, stream = null;

  // ------------------------------------------------------------ 啟動
  async function init() {
    if (['localhost', '127.0.0.1', '[::1]'].includes(location.hostname)) {
      // 老師用 localhost 開啟時，改顯示區域網路位址，學生才連得到
      try { const j = await (await fetch('/api/info')).json(); if (j.lanUrls && j.lanUrls.length) base = j.lanUrls[0]; } catch (e) { /* 忽略 */ }
    }
    const pin = params.get('pin');
    const saved = JSON.parse(sessionStorage.getItem('qa.host') || 'null');
    if (pin && saved && saved.pin === pin) { auth = saved; return connect(); }
    if (pin) return message('🔒', '沒有主持權限', '這場遊戲是在其他分頁建立的。請回題庫重新開始一場遊戲。');
    const pending = JSON.parse(sessionStorage.getItem('qa.pending') || 'null');
    if (!pending) return message('📚', '還沒選擇題組', '請先到題庫選擇題組，再按「開始遊戲」。');
    const res = await QA.api('/api/host/create', pending);
    if (!res.ok) return message('⚠️', '無法開始遊戲', res.error);
    auth = { pin: res.pin, token: res.token };
    sessionStorage.setItem('qa.host', JSON.stringify(auth));
    history.replaceState(null, '', '/host?pin=' + res.pin);
    connect();
  }

  function connect() {
    stream = QA.stream(`/api/host/stream?pin=${auth.pin}&token=${encodeURIComponent(auth.token)}`, {
      state(v) { QA.syncClock(v.serverNow); V = v; render(); },
      onConnect() { connBanner(false); },
      onError() { connBanner(true); },
      async onGone() {
        const r = await QA.api('/api/host/action', { ...auth, type: 'ping' });
        if (!r.ok && r.error && !/連線失敗/.test(r.error)) {
          stream.close(); connBanner(false);
          message('🏁', '這場遊戲已經不存在', '可能是伺服器重新啟動，或遊戲已超過保存時間。');
          return true;
        }
        return false;
      },
    });
  }

  function connBanner(on) {
    let el = document.getElementById('connLost');
    if (on && !el) { el = document.createElement('div'); el.id = 'connLost'; el.className = 'conn-lost'; el.textContent = '連線中斷，正在重新連線……'; document.body.appendChild(el); }
    if (!on && el) el.remove();
  }

  function message(icon, title, text) {
    key = '';
    app.innerHTML = `<div class="play-center" style="min-height:80vh"><div class="big">${icon}</div><h2>${esc(title)}</h2><p>${esc(text || '')}</p>
      <p style="margin-top:16px"><a class="btn btn-white btn-lg" href="/teacher">回題庫</a></p></div>`;
  }

  function act(type, extra) {
    return QA.api('/api/host/action', { ...auth, type, ...(extra || {}) }).then(r => { if (!r.ok) QA.toast(r.error || '操作失敗', 'bad'); return r; });
  }

  // ------------------------------------------------------------ 畫面切換
  function render() {
    const v = V;
    const k = v.state + ':' + v.current;
    if (k !== key) {
      key = k;
      app.innerHTML = skeleton(v);
      QA.tick();
      onEnter(v);
    }
    update(v);
  }

  function skeleton(v) {
    switch (v.state) {
      case 'lobby': return lobbySk(v);
      case 'question': return questionSk(v);
      case 'reveal': return revealSk(v);
      case 'leaderboard': return boardSk(v);
      case 'running': return v.mode === 'gold' ? goldSk(v) : selfSk(v);
      case 'ended': return endSk(v);
    }
    return '';
  }

  function onEnter(v) {
    if (v.state === 'lobby') drawQR();
    if (v.state === 'question') QA.beep(880, 0.2);
    if (v.state === 'reveal') QA.beep(520, 0.25, 'triangle');
    if (v.state === 'ended') { QA.confetti(150); QA.beep(660, 0.15); setTimeout(() => QA.beep(990, 0.3), 160); }
    window.scrollTo(0, 0);
  }

  function update(v) {
    if (v.state === 'lobby') updateLobby(v);
    else if (v.state === 'question') QA.patch('acount', `${v.players.filter(p => p.answered).length} / ${v.players.length}`);
    else if (v.state === 'running') v.mode === 'gold' ? updateGold(v) : updateSelf(v);
  }

  // ------------------------------------------------------------ 共用片段
  function top(v) {
    const live = v.state !== 'lobby' && v.state !== 'ended';
    return `<div class="host-top">
      <span class="pill">${QA.MODE_ICONS[v.mode]} ${QA.MODE_NAMES[v.mode]}</span>
      <b class="grow">${esc(v.title)}</b>
      ${live && v.settings.allowLateJoin ? `<span class="pill">加入 PIN：${v.pin}</span>` : ''}
      ${v.state !== 'ended' ? '<button class="btn btn-sm" data-act="end" data-confirm="確定要結束這場遊戲嗎？">結束遊戲</button>' : ''}
    </div>`;
  }
  const medal = i => ['🥇', '🥈', '🥉'][i] || (i + 1);
  const teamDot = (v, p) => v.mode === 'team' && v.teams ? `<span class="tm" style="background:${v.teams[p.team].color}"></span>` : '';
  function optBox(text, i, cls, ok) {
    return `<div class="hq-opt ${cls || ''}" style="background:${QA.COLORS[i]}"><span class="sh">${QA.SHAPES[i]}</span><span>${esc(text)}</span>${ok ? '<span class="ok">✔</span>' : ''}</div>`;
  }
  function teamBars(teams) {
    const ts = [...teams].sort((a, b) => b.score - a.score);
    const max = Math.max(1, ...ts.map(t => t.score));
    return `<div class="team-bars">${ts.map((t, i) => `
      <div class="team-bar"><span class="tb-name">${medal(i)} ${esc(t.name)}</span>
        <div class="tb-track"><div class="tb-fill" style="width:${Math.max(8, t.score / max * 100)}%;background:${t.color}">${t.score}</div></div>
        <small style="width:4.5em;opacity:.8">${t.members} 人</small></div>`).join('')}</div>`;
  }

  // ------------------------------------------------------------ 大廳
  function lobbySk(v) {
    const shown = base.replace(/^https?:\/\//, '') + '/play';
    return `${top(v)}
      <div class="join-banner">
        <div style="text-align:center">
          <div class="jt">用手機開啟網址，或掃描 QR Code</div>
          <div class="jurl">${esc(shown)}</div>
          <div class="jt" style="margin-top:8px">輸入遊戲 PIN</div>
          <div class="pin">${v.pin}</div>
        </div>
        <div class="qr" id="qr"></div>
      </div>
      <div class="lobby-bar">
        <span class="count" id="pcount">0</span><span>位玩家已加入</span>
        <span style="flex:1"></span>
        ${v.mode === 'team' ? '<button class="btn" data-act="shuffleTeams">🔀 重新分隊</button>' : ''}
        <button class="btn btn-white btn-lg" data-act="start" id="btnStart" disabled>開始遊戲 ▶</button>
      </div>
      <div id="plist"></div>
      <p style="text-align:center;opacity:.6;font-size:.9rem">點玩家的名字可以將他移出遊戲 · ${esc(modeHint(v))}</p>`;
  }
  function modeHint(v) {
    if (v.mode === 'self') return '開始後每位學生依自己的速度作答';
    if (v.mode === 'gold') return `開始後限時 ${v.settings.duration} 分鐘，答對就能開寶箱`;
    if (v.mode === 'team') return `共 ${v.settings.teamCount} 隊，以隊伍平均分數計算`;
    return '按空白鍵或簡報筆也可以進行下一步';
  }
  function drawQR() {
    const el = document.getElementById('qr'); if (!el || !V) return;
    const url = base + '/play?pin=' + V.pin;
    if (window.qrcode) {
      try { const qr = window.qrcode(0, 'M'); qr.addData(url); qr.make(); el.innerHTML = qr.createImgTag(6, 6, 'QR Code'); return; } catch (e) { /* 忽略 */ }
    }
    el.innerHTML = '<small class="hint">QR Code 載入中…</small>';
    const lib = document.getElementById('qrlib');
    if (lib && !lib._hooked) { lib._hooked = true; lib.addEventListener('load', drawQR); lib.addEventListener('error', () => { const q = document.getElementById('qr'); if (q) q.innerHTML = '<small class="hint">（離線中，請用網址加入）</small>'; }); }
  }
  function chip(p) { return `<button class="chip ${p.connected ? '' : 'off'}" data-kick="${p.id}" data-name="${esc(p.name)}">${esc(p.name)}</button>`; }
  function updateLobby(v) {
    QA.patch('pcount', String(v.players.length));
    const btn = document.getElementById('btnStart'); if (btn) btn.disabled = !v.players.length;
    const ps = [...v.players].sort((a, b) => 0);
    let html;
    if (v.mode === 'team') {
      html = `<div class="team-cols">${v.teams.map(t => `
        <div class="team-col" style="--tc:${t.color}"><h3><span>${esc(t.name)}</span><span>${t.members}</span></h3>
          <div class="plist">${ps.filter(p => p.team === t.index).map(chip).join('')}</div></div>`).join('')}</div>`;
    } else {
      html = ps.length ? `<div class="plist">${ps.map(chip).join('')}</div>` : '<div class="wait-hint">等待學生加入中……</div>';
    }
    QA.patch('plist', html);
  }

  // ------------------------------------------------------------ 即時題目
  function qBar(v, label) {
    return `<span class="pill">第 ${v.current + 1} / ${v.total} 題</span><span class="pill">${QA.TYPE_NAMES[v.question.type]}</span>${label ? `<span class="pill">${label}</span>` : ''}`;
  }
  function questionSk(v) {
    const q = v.question;
    return `<div class="hq">
      <div class="hq-bar">${qBar(v)}
        <span style="flex:1"></span>
        <div class="answered-box"><b id="acount">0</b>已作答</div>
        <div class="timer-ring" data-ends="${v.qEnd}">${q.time}</div>
        <button class="btn" data-act="skip">⏭ 結束本題</button>
      </div>
      <div class="timebar"><div data-ends="${v.qEnd}" data-total="${q.time}" data-kind="bar"></div></div>
      ${q.text ? `<div class="hq-text">${esc(q.text)}</div>` : ''}
      ${QA.imgTag(q.image, 'hq-img')}
      ${q.type === 'text' ? '<div class="typehint">✍️ 請在手機上輸入答案</div>'
        : `<div class="hq-opts">${q.options.map((o, i) => optBox(o, i)).join('')}</div>`}
    </div>`;
  }

  function revealSk(v) {
    const q = v.question, r = v.reveal, last = v.current + 1 >= v.total;
    let chart;
    if (q.type === 'text') {
      chart = `<div class="text-dist">${r.dist.length
        ? r.dist.map(d => `<div class="row ${d.correct ? 'ok' : ''}">${d.correct ? '✔ ' : ''}${esc(d.text)}<span class="n">${d.count} 人</span></div>`).join('')
        : '<div class="row">沒有人作答</div>'}</div>
        <div class="reveal-sum" style="margin-top:14px">正確答案：<b>${esc(r.correctText)}</b></div>`;
    } else {
      const max = Math.max(1, ...r.dist.map(d => d.count));
      const poll = q.type === 'poll';
      chart = `<div class="chart">${r.dist.map((d, i) => `
          <div class="bar-col"><div class="num">${d.count}</div>
            <div class="bar" style="height:${d.count / max * 75 + 2}%;background:${QA.COLORS[i]};${!poll && !d.correct ? 'opacity:.35' : ''}"></div>
            <div class="lbl">${QA.SHAPES[i]}${!poll && d.correct ? ' ✔' : ''}</div></div>`).join('')}</div>
        <div class="hq-opts">${q.options.map((o, i) => optBox(o, i, poll || q.correct.includes(i) ? '' : 'dim', !poll && q.correct.includes(i))).join('')}</div>`;
    }
    const pct = r.total ? Math.round(r.correct / r.total * 100) : 0;
    const sum = q.type === 'poll' ? `共 <b>${r.answered}</b> 人投票` : `<b>${r.correct}</b> / ${r.total} 人答對（${pct}%）`;
    return `<div class="hq">
      <div class="hq-bar">${qBar(v, '公布答案')}<span style="flex:1"></span>
        <button class="btn btn-sm" data-act="end" data-confirm="確定要結束這場遊戲嗎？">結束遊戲</button></div>
      ${q.text ? `<div class="hq-text" style="font-size:clamp(1.2rem,2.4vw,1.9rem);margin-top:14px">${esc(q.text)}</div>` : ''}
      <div class="reveal-sum">${sum}</div>
      ${chart}
      <div class="host-actions">
        ${q.type !== 'poll' ? '<button class="btn btn-lg" data-act="leaderboard">🏆 排行榜</button>' : ''}
        <button class="btn btn-white btn-lg" data-act="next">${last ? '🏁 看最終結果' : '下一題 ➜'}</button>
      </div></div>`;
  }

  function boardSk(v) {
    const last = v.current + 1 >= v.total;
    return `${top(v)}
      <div class="h-title">🏆 排行榜</div>
      ${v.mode === 'team' ? teamBars(v.teams) : ''}
      <div class="board">${v.players.slice(0, 5).map((p, i) => `
        <div class="board-row" style="animation-delay:${i * 0.08}s">
          <span class="rk">${medal(i)}</span>${teamDot(v, p)}<span class="nm">${esc(p.name)}</span>
          ${p.streak >= 3 ? `<span title="連續答對">🔥${p.streak}</span>` : ''}<span class="sc">${p.score}</span>
        </div>`).join('') || '<div class="wait-hint">還沒有玩家</div>'}</div>
      <div class="host-actions"><button class="btn btn-white btn-lg" data-act="next">${last ? '🏁 看最終結果' : '下一題 ➜'}</button></div>`;
  }

  // ------------------------------------------------------------ 自主作答
  function selfSk(v) {
    return `${top(v)}
      <div class="stat-row">
        <div class="stat"><b id="sPlayers">0</b>參與人數</div>
        <div class="stat"><b id="sDone">0</b>已完成</div>
        <div class="stat"><b id="sAcc">-</b>平均正確率</div>
        <div class="stat"><b>${v.total}</b>題目數</div>
      </div>
      <div class="ptable-wrap"><table class="ptable">
        <thead><tr><th>#</th><th>姓名</th><th>進度</th><th>答對</th><th>分數</th><th>狀態</th><th></th></tr></thead>
        <tbody id="ptbody"></tbody></table></div>
      <div class="host-actions"><button class="btn btn-white btn-lg" data-act="end" data-confirm="確定要結束作答並公布結果嗎？還沒做完的學生會停止作答。">🏁 結束作答、公布結果</button></div>`;
  }
  function updateSelf(v) {
    const ps = v.players;
    const done = ps.filter(p => p.phase === 'finished').length;
    const att = ps.reduce((a, p) => a + p.attempted, 0), cor = ps.reduce((a, p) => a + p.correct, 0);
    QA.patch('sPlayers', String(ps.length));
    QA.patch('sDone', `${done}`);
    QA.patch('sAcc', att ? Math.round(cor / att * 100) + '%' : '-');
    QA.patch('ptbody', ps.map((p, i) => `<tr>
        <td>${i + 1}</td><td><b>${esc(p.name)}</b></td>
        <td><span class="prog"><div style="width:${Math.min(100, p.done / v.total * 100)}%"></div></span> ${p.done}/${v.total}</td>
        <td>${p.correct}/${p.attempted}</td><td>${p.score}</td>
        <td>${p.phase === 'finished' ? '<span class="tag ok">✅ 完成</span>' : p.connected ? '<span class="tag">作答中</span>' : '<span class="tag off">離線</span>'}</td>
        <td><button class="btn btn-ghost btn-sm" data-kick="${p.id}" data-name="${esc(p.name)}" title="移出">✕</button></td>
      </tr>`).join('') || '<tr><td colspan="7" style="text-align:center;color:var(--muted)">等待學生加入（PIN：' + v.pin + '）</td></tr>');
  }

  // ------------------------------------------------------------ 金幣寶箱
  function goldSk(v) {
    return `${top(v)}
      <div class="gold-layout">
        <div>
          <div style="display:flex;align-items:center;gap:16px;margin-bottom:12px">
            <div class="big-clock" data-ends="${v.endsAt}" data-kind="mmss"></div><div style="flex:1;opacity:.8">剩餘時間</div>
          </div>
          <div class="board" id="gboard"></div>
        </div>
        <div class="feed"><h3>📣 即時動態</h3><div id="gfeed"></div></div>
      </div>
      <div class="host-actions"><button class="btn btn-lg" data-act="end" data-confirm="確定要提前結束遊戲嗎？">🏁 提前結束</button></div>`;
  }
  function updateGold(v) {
    QA.patch('gboard', v.players.slice(0, 10).map((p, i) => `
      <div class="board-row" style="animation:none"><span class="rk">${medal(i)}</span><span class="nm">${esc(p.name)}</span><span class="sc">💰 ${p.gold}</span></div>`).join('')
      || '<div class="wait-hint">等待學生加入（PIN：' + v.pin + '）</div>');
    QA.patch('gfeed', (v.feed || []).map(f => `<div class="feed-item">${esc(f.text)}</div>`).join('') || '<div style="opacity:.6">開寶箱的精彩事件會顯示在這裡</div>');
  }

  // ------------------------------------------------------------ 結果
  function endSk(v) {
    const r = v.report, gold = v.mode === 'gold', team = v.mode === 'team';
    const sc = p => gold ? '💰 ' + p.gold : p.score + ' 分';
    let pod;
    if (team) {
      const ts = [...v.teams].sort((a, b) => b.score - a.score);
      pod = podium(ts.slice(0, 3).map(t => ({ name: t.name, sub: t.score + ' 分（' + t.members + ' 人）' })));
    } else {
      pod = podium(r.players.slice(0, 3).map(p => ({ name: p.name, sub: sc(p) })));
    }
    const acc = p => p.attempted ? Math.round(p.correct / p.attempted * 100) + '%' : '-';
    const rows = r.players.map(p => `<tr><td>${medal(p.rank - 1)}</td><td><b>${esc(p.name)}</b></td>${team ? `<td>${esc(p.team)}</td>` : ''}
      <td>${sc(p)}</td><td>${p.correct} / ${p.attempted}</td><td>${acc(p)}</td></tr>`).join('');
    const qrows = r.questions.map((q, i) => {
      const rate = q.attempts ? Math.round(q.correct / q.attempts * 100) : 0;
      const color = rate >= 70 ? 'var(--ok)' : rate >= 40 ? 'var(--warn)' : 'var(--bad)';
      return `<tr><td>${i + 1}</td><td style="white-space:normal;min-width:240px">${esc(q.text)}</td><td>${QA.TYPE_NAMES[q.type]}</td>
        <td style="white-space:normal">${esc(q.correctText || '—')}</td>
        <td>${q.type === 'poll' ? '<span class="hint">投票題</span>' : q.attempts ? `<span class="rate-bar"><div style="width:${rate}%;background:${color}"></div></span>${rate}%（${q.correct}/${q.attempts}）` : '-'}</td></tr>`;
    }).join('');
    return `${top(v)}
      <div class="h-title">🎉 最終結果</div>
      ${pod}
      ${team ? teamBars(v.teams) : ''}
      <div class="host-actions no-print" style="margin-bottom:10px">
        <button class="btn btn-white" data-act="csv">📊 下載成績（Excel 可開）</button>
        <button class="btn" data-act="replay">🔁 再玩一次</button>
        <a class="btn" href="/teacher">📚 回題庫</a>
      </div>
      <div class="section-title">完整排名</div>
      <div class="ptable-wrap"><table class="ptable"><thead><tr><th>名次</th><th>姓名</th>${team ? '<th>隊伍</th>' : ''}<th>${gold ? '金幣' : '分數'}</th><th>答對 / 作答</th><th>正確率</th></tr></thead>
        <tbody>${rows || '<tr><td colspan="6">沒有玩家</td></tr>'}</tbody></table></div>
      <div class="section-title">各題答對率（找出需要加強的觀念）</div>
      <div class="ptable-wrap"><table class="ptable"><thead><tr><th>#</th><th>題目</th><th>題型</th><th>正確答案</th><th>答對率</th></tr></thead>
        <tbody>${qrows}</tbody></table></div>`;
  }
  function podium(list) {
    if (!list.length) return '<div class="wait-hint">沒有玩家參加</div>';
    const order = [[1, 'p2'], [0, 'p1'], [2, 'p3']];
    return `<div class="podium">${order.filter(([i]) => list[i]).map(([i, c]) => `
      <div class="pod ${c}"><div class="pname">${esc(list[i].name)}</div><div class="pscore">${esc(list[i].sub)}</div><div class="block">${i + 1}</div></div>`).join('')}</div>`;
  }

  function downloadCSV(v) {
    const r = v.report, gold = v.mode === 'gold', team = v.mode === 'team';
    const rows = [];
    const head = ['名次', '姓名'];
    if (team) head.push('隊伍');
    head.push(gold ? '金幣' : '分數', '答對題數', '作答題數', '正確率');
    if (!gold) r.questions.forEach((q, i) => head.push(`第${i + 1}題`));
    rows.push(head);
    r.players.forEach(p => {
      const row = [p.rank, p.name];
      if (team) row.push(p.team);
      row.push(gold ? p.gold : p.score, p.correct, p.attempted, p.attempted ? Math.round(p.correct / p.attempted * 100) + '%' : '-');
      if (!gold) r.questions.forEach((q, i) => {
        const a = p.answers[String(i)];
        row.push(a ? (a.correct === true ? '✔ ' : a.correct === false ? '✘ ' : '') + a.text : '');
      });
      rows.push(row);
    });
    if (team) {
      rows.push([], ['隊伍排名'], ['名次', '隊伍', '平均分數', '人數']);
      [...v.teams].sort((a, b) => b.score - a.score).forEach((t, i) => rows.push([i + 1, t.name, t.score, t.members]));
    }
    rows.push([], ['各題統計'], ['題號', '題目', '題型', '正確答案', '作答人次', '答對人次', '答對率']);
    r.questions.forEach((q, i) => rows.push([i + 1, q.text, QA.TYPE_NAMES[q.type], q.correctText,
      q.type === 'poll' ? '-' : q.attempts, q.type === 'poll' ? '-' : q.correct,
      q.type === 'poll' || !q.attempts ? '-' : Math.round(q.correct / q.attempts * 100) + '%']));
    const text = '\ufeff' + rows.map(row => row.map(c => '"' + String(c ?? '').replace(/"/g, '""') + '"').join(',')).join('\r\n');
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([text], { type: 'text/csv;charset=utf-8' }));
    const d = new Date();
    a.download = `${v.title}_成績_${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}.csv`.replace(/[\\/:*?"<>|]/g, '_');
    document.body.appendChild(a); a.click(); a.remove();
  }

  // ------------------------------------------------------------ 操作
  app.addEventListener('click', e => {
    const kick = e.target.closest('[data-kick]');
    if (kick) {
      if (confirm(`要將「${kick.dataset.name}」移出遊戲嗎？`)) act('kick', { playerId: kick.dataset.kick });
      return;
    }
    const b = e.target.closest('[data-act]'); if (!b || b.disabled) return;
    if (b.dataset.confirm && !confirm(b.dataset.confirm)) return;
    const a = b.dataset.act;
    if (a === 'csv') return downloadCSV(V);
    if (a === 'replay') { sessionStorage.removeItem('qa.host'); stream && stream.close(); location.href = '/host'; return; }
    b.disabled = true; setTimeout(() => { b.disabled = false; }, 800);
    act(a);
  });

  // 空白鍵 / 右方向鍵 / 簡報筆：進行下一步
  document.addEventListener('keydown', e => {
    if (!V || e.target.closest('input,textarea,select')) return;
    if (![' ', 'Enter', 'ArrowRight', 'PageDown'].includes(e.key)) return;
    e.preventDefault();
    if (V.state === 'lobby' && V.players.length) act('start');
    else if (V.state === 'reveal') act(V.question.type === 'poll' ? 'next' : 'leaderboard');
    else if (V.state === 'leaderboard') act('next');
  });

  init();
})();
