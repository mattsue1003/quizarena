/* QuizArena 共用工具 */
(function () {
  const QA = {
    COLORS: ['#e21b3c', '#1368ce', '#d89e00', '#26890c', '#864cbf', '#e0731a'],
    SHAPES: ['▲', '◆', '●', '■', '★', '⬢'],
    MODE_NAMES: { classic: '經典即時賽', team: '團隊對抗賽', self: '自主作答', gold: '金幣寶箱賽' },
    MODE_ICONS: { classic: '⚡', team: '🤝', self: '📝', gold: '💰' },
    TYPE_NAMES: { mc: '選擇題', tf: '是非題', text: '簡答題', poll: '投票題' },
    offset: 0,

    esc(s) {
      return String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    },
    syncClock(serverNow) { if (serverNow) this.offset = serverNow - Date.now(); },
    now() { return Date.now() + this.offset; },
    mmss(sec) { sec = Math.max(0, Math.ceil(sec)); return Math.floor(sec / 60) + ':' + String(sec % 60).padStart(2, '0'); },

    async api(path, body) {
      try {
        const r = await fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) });
        return await r.json();
      } catch (e) {
        return { ok: false, error: '連線失敗，請檢查網路' };
      }
    },

    toast(msg, type) {
      let box = document.getElementById('toasts');
      if (!box) { box = document.createElement('div'); box.id = 'toasts'; document.body.appendChild(box); }
      const el = document.createElement('div');
      el.className = 'toast ' + (type || '');
      el.textContent = msg;
      box.appendChild(el);
      setTimeout(() => el.remove(), 3200);
    },

    /** 只有內容改變時才更新 innerHTML，避免畫面閃爍 */
    patch(id, html) {
      const el = typeof id === 'string' ? document.getElementById(id) : id;
      if (el && el._h !== html) { el._h = html; el.innerHTML = html; }
    },

    imgTag(src, cls) {
      if (!src) return '';
      return `<div class="${cls || ''}"><img src="${QA.esc(src)}" alt="題目圖片" loading="eager"></div>`;
    },

    confetti(n) {
      const colors = ['#fde047', '#f472b6', '#60a5fa', '#34d399', '#f97316', '#a78bfa'];
      for (let i = 0; i < (n || 120); i++) {
        const c = document.createElement('div');
        c.className = 'confetti';
        c.style.left = Math.random() * 100 + 'vw';
        c.style.background = colors[i % colors.length];
        c.style.animationDuration = 2.5 + Math.random() * 2.5 + 's';
        c.style.animationDelay = Math.random() * 1.5 + 's';
        document.body.appendChild(c);
        setTimeout(() => c.remove(), 7000);
      }
    },

    /** 簡單音效（不需要音檔） */
    beep(freq, dur, type) {
      try {
        QA._ac = QA._ac || new (window.AudioContext || window.webkitAudioContext)();
        const ac = QA._ac, o = ac.createOscillator(), g = ac.createGain();
        o.type = type || 'sine'; o.frequency.value = freq || 660;
        g.gain.setValueAtTime(0.12, ac.currentTime);
        g.gain.exponentialRampToValueAtTime(0.0001, ac.currentTime + (dur || 0.15));
        o.connect(g); g.connect(ac.destination); o.start(); o.stop(ac.currentTime + (dur || 0.15));
      } catch (e) { /* 忽略 */ }
    },

    /** SSE 連線，斷線自動重連 */
    stream(url, handlers) {
      let es = null, closed = false, retry = null;
      const open = () => {
        es = new EventSource(url);
        es.addEventListener('state', e => { handlers.onConnect && handlers.onConnect(); handlers.state(JSON.parse(e.data)); });
        for (const k of Object.keys(handlers)) {
          if (['state', 'onConnect', 'onError', 'onGone'].includes(k)) continue;
          es.addEventListener(k, e => handlers[k](JSON.parse(e.data || 'null')));
        }
        es.onerror = () => {
          handlers.onError && handlers.onError();
          if (es.readyState === EventSource.CLOSED && !closed) {
            // 伺服器拒絕（例如遊戲已不存在）或連線失敗：稍後重試
            es.close();
            clearTimeout(retry);
            retry = setTimeout(async () => {
              if (closed) return;
              if (handlers.onGone && await handlers.onGone()) return;
              open();
            }, 2500);
          }
        };
      };
      open();
      return { close() { closed = true; clearTimeout(retry); es && es.close(); } };
    },
  };

  // 所有倒數計時元素：data-ends="伺服器時間(ms)" data-total="總秒數"
  QA.tick = () => {
    const t = QA.now();
    document.querySelectorAll('[data-ends]').forEach(el => {
      const left = Math.max(0, (+el.dataset.ends - t) / 1000);
      if (el.dataset.kind === 'bar') {
        el.style.width = Math.min(100, (left / (+el.dataset.total || 1)) * 100) + '%';
      } else {
        el.textContent = el.dataset.kind === 'mmss' ? QA.mmss(left) : Math.ceil(left);
        el.classList.toggle('low', left <= 5);
      }
    });
  };
  setInterval(QA.tick, 200);

  window.QA = QA;
})();
