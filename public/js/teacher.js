/* QuizArena 老師題庫與編輯器 */
(function () {
  const KEY = 'quizarena.quizzes.v1';
  const SET_KEY = 'quizarena.lastSettings.v1';
  const $ = s => document.querySelector(s);
  const esc = QA.esc;
  const uid = () => Math.random().toString(36).slice(2, 9) + Date.now().toString(36).slice(-4);

  let quizzes = load();
  let cur = null;           // 正在編輯的題組
  let launchQuiz = null;
  let launchMode = 'classic';
  let imgTarget = null;     // 正在上傳圖片的題目

  // ------------------------------------------------------------ 儲存
  function load() {
    try { const v = JSON.parse(localStorage.getItem(KEY)); return Array.isArray(v) ? v : []; } catch (e) { return []; }
  }
  function persist() {
    try { localStorage.setItem(KEY, JSON.stringify(quizzes)); flash(); return true; } catch (e) {
      alert('瀏覽器的儲存空間滿了（通常是圖片太多或太大）。\n請刪除部分圖片，或先「匯出」備份題組後再刪除舊題組。');
      return false;
    }
  }
  let flashT, saveT;
  function flash() { const f = $('#savedFlag'); f.classList.add('on'); clearTimeout(flashT); flashT = setTimeout(() => f.classList.remove('on'), 1300); }
  function saveSoon() { if (cur) cur.updatedAt = Date.now(); clearTimeout(saveT); saveT = setTimeout(persist, 350); }
  function fmtDate(t) { if (!t) return ''; const d = new Date(t); return `${d.getFullYear()}/${d.getMonth() + 1}/${d.getDate()}`; }

  // ------------------------------------------------------------ 題目資料
  function setType(q, type) {
    const old = q.type;
    const keep = (old === 'mc' || old === 'poll') && q.options.length >= 2;
    q.type = type;
    if (type === 'mc') { if (!keep) q.options = ['', '', '', '']; if (old !== 'mc') q.correct = []; if (!q.points) q.points = 1000; }
    if (type === 'poll') { if (!keep) q.options = ['', '', '', '']; q.correct = []; q.points = 0; }
    if (type === 'tf') { q.options = ['對', '錯']; q.correct = [0]; if (!q.points) q.points = 1000; }
    if (type === 'text') { q.options = []; q.correct = []; if (!q.answers || !q.answers.length) q.answers = ['']; if (!q.points) q.points = 1000; }
    if (!Array.isArray(q.answers)) q.answers = [];
    return q;
  }
  function newQ(type, base) {
    const q = { id: uid(), type: null, text: '', image: '', options: [], correct: [], answers: [], time: base ? base.time : 20, points: 1000 };
    if (base && base.points) q.points = base.points;
    return setType(q, type || 'mc');
  }
  function issues(q) {
    const out = [];
    if (!q.text.trim() && !q.image) out.push('請輸入題目');
    if ((q.type === 'mc' || q.type === 'poll') && q.options.filter(o => o.trim()).length < 2) out.push('至少要有 2 個選項');
    if (q.type === 'mc' && !q.correct.some(i => (q.options[i] || '').trim())) out.push('請勾選正確答案');
    if (q.type === 'text' && !q.answers.some(a => a.trim())) out.push('請輸入至少一個正確答案');
    return out;
  }
  function fixQuiz(raw) {
    // 匯入時整理格式
    const qz = { id: uid(), title: String(raw.title || '匯入的題組').slice(0, 200), description: String(raw.description || '').slice(0, 300), updatedAt: Date.now(), questions: [] };
    for (const r of (Array.isArray(raw.questions) ? raw.questions : [])) {
      const type = ['mc', 'tf', 'text', 'poll'].includes(r.type) ? r.type : 'mc';
      const q = {
        id: uid(), type, text: String(r.text || ''), image: String(r.image || ''),
        options: Array.isArray(r.options) ? r.options.map(String).slice(0, 6) : [],
        correct: Array.isArray(r.correct) ? r.correct.map(Number).filter(Number.isInteger) : [],
        answers: Array.isArray(r.answers) ? r.answers.map(String) : [],
        time: Number(r.time) || 20, points: Number.isFinite(+r.points) ? +r.points : 1000,
      };
      if (type === 'tf') q.options = ['對', '錯'];
      if (type === 'text' && !q.answers.length) q.answers = [''];
      if ((type === 'mc' || type === 'poll') && q.options.length < 2) q.options = q.options.concat(['', '']).slice(0, Math.max(2, q.options.length));
      qz.questions.push(q);
    }
    return qz;
  }

  // ------------------------------------------------------------ 題庫列表
  function showLibrary() {
    cur = null;
    $('#editor').classList.add('hidden');
    $('#library').classList.remove('hidden');
    history.replaceState(null, '', '/teacher');
    renderLibrary();
  }
  function renderLibrary() {
    const list = [...quizzes].sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
    $('#quizGrid').innerHTML = list.length ? list.map(q => `
      <div class="quiz-card">
        <div class="cover">${esc(q.title || '未命名題組')}</div>
        <div class="meta">${q.questions.length} 題 · 更新於 ${fmtDate(q.updatedAt)}${q.description ? '<br>' + esc(q.description) : ''}</div>
        <div class="acts">
          <button class="btn btn-primary btn-sm" data-act="play" data-id="${q.id}">▶ 開始遊戲</button>
          <button class="btn btn-sm" data-act="edit" data-id="${q.id}">✏️ 編輯</button>
          <button class="btn btn-sm" data-act="copy" data-id="${q.id}">複製</button>
          <button class="btn btn-sm" data-act="export" data-id="${q.id}">匯出</button>
          <button class="btn btn-sm btn-danger" data-act="del" data-id="${q.id}">刪除</button>
        </div>
      </div>`).join('') : `
      <div class="empty" style="grid-column:1/-1">
        <div class="big">📚</div>
        <h2>還沒有題組</h2>
        <p class="hint">建立你的第一個題組，或先載入範例看看怎麼玩。</p>
        <p><button class="btn btn-primary" data-act="new">＋ 建立題組</button>
           <button class="btn" data-act="sample">✨ 載入範例題組</button></p>
      </div>`;
  }

  $('#library').addEventListener('click', e => {
    const b = e.target.closest('[data-act]'); if (!b) return;
    const id = b.dataset.id, q = quizzes.find(x => x.id === id);
    switch (b.dataset.act) {
      case 'new': {
        const nq = { id: uid(), title: '', description: '', updatedAt: Date.now(), questions: [newQ('mc')] };
        quizzes.push(nq); persist(); openEditor(nq.id);
        setTimeout(() => $('#qTitle').focus(), 50);
        break;
      }
      case 'sample': quizzes.push(sampleQuiz()); persist(); renderLibrary(); QA.toast('已加入範例題組', 'ok'); break;
      case 'edit': openEditor(id); break;
      case 'play': openLaunch(q); break;
      case 'copy': {
        const c = JSON.parse(JSON.stringify(q)); c.id = uid(); c.title = q.title + '（副本）'; c.updatedAt = Date.now();
        c.questions.forEach(x => x.id = uid()); quizzes.push(c); persist(); renderLibrary(); break;
      }
      case 'export': download(`${q.title || '題組'}.json`, { format: 'quizarena', version: 1, quizzes: [q] }); break;
      case 'del':
        if (confirm(`確定要刪除「${q.title || '未命名題組'}」嗎？刪除後無法復原。`)) { quizzes = quizzes.filter(x => x.id !== id); persist(); renderLibrary(); }
        break;
      case 'exportAll':
        if (!quizzes.length) return QA.toast('目前沒有題組');
        download(`QuizArena備份_${fmtDate(Date.now()).replace(/\//g, '-')}.json`, { format: 'quizarena', version: 1, quizzes });
        break;
      case 'importJson': $('#fileJson').click(); break;
    }
  });

  function download(name, obj) {
    const blob = new Blob([JSON.stringify(obj, null, 1)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob); a.download = name.replace(/[\\/:*?"<>|]/g, '_');
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  }

  $('#fileJson').addEventListener('change', async e => {
    const f = e.target.files[0]; e.target.value = ''; if (!f) return;
    try {
      const data = JSON.parse(await f.text());
      const list = Array.isArray(data) ? data : Array.isArray(data.quizzes) ? data.quizzes : data.questions ? [data] : data.quiz ? [data.quiz] : [];
      if (!list.length) throw new Error();
      list.forEach(r => quizzes.push(fixQuiz(r)));
      persist(); renderLibrary(); QA.toast(`已匯入 ${list.length} 個題組`, 'ok');
    } catch (err) { alert('無法讀取這個檔案，請確認是 QuizArena 匯出的 .json 檔。'); }
  });

  // ------------------------------------------------------------ 編輯器
  function openEditor(id) {
    cur = quizzes.find(q => q.id === id);
    if (!cur) return showLibrary();
    $('#library').classList.add('hidden');
    $('#editor').classList.remove('hidden');
    $('#qTitle').value = cur.title || '';
    $('#qDesc').value = cur.description || '';
    history.replaceState(null, '', '/teacher#edit=' + id);
    renderQuestions();
    window.scrollTo(0, 0);
  }
  function renderQuestions() {
    $('#qCount').textContent = cur.questions.length;
    $('#qList').innerHTML = cur.questions.map((q, i) => qCard(q, i)).join('') ||
      '<div class="empty" style="margin-bottom:14px"><p class="hint">還沒有題目，從下方新增第一題吧！</p></div>';
  }
  function qCard(q, i) {
    const iss = issues(q);
    const times = [5, 10, 15, 20, 30, 45, 60, 90, 120, 180, 240, 300];
    if (!times.includes(q.time)) times.push(q.time), times.sort((a, b) => a - b);
    const timeSel = `<select data-f="time" title="作答時間">${times.map(t => `<option value="${t}" ${q.time === t ? 'selected' : ''}>⏱ ${t} 秒</option>`).join('')}</select>`;
    const pts = [[0, '不計分'], [1000, '標準 1000 分'], [2000, '加倍 2000 分']];
    if (!pts.some(p => p[0] === q.points)) pts.push([q.points, q.points + ' 分']);
    const pointSel = q.type === 'poll' ? '' : `<select data-f="points" title="分數">${pts.map(([v, l]) => `<option value="${v}" ${q.points === v ? 'selected' : ''}>${l}</option>`).join('')}</select>`;
    let body = '';
    if (q.type === 'mc' || q.type === 'poll') {
      body = `<div class="opts-edit">${q.options.map((o, j) => `
          <div class="opt-edit ${q.type === 'mc' && q.correct.includes(j) ? 'is-correct' : ''}">
            <span class="shape" style="background:${QA.COLORS[j]}">${QA.SHAPES[j]}</span>
            <input type="text" data-f="opt" data-j="${j}" value="${esc(o)}" placeholder="選項 ${j + 1}" maxlength="300">
            ${q.type === 'mc' ? `<label class="corr"><input type="checkbox" data-f="corr" data-j="${j}" ${q.correct.includes(j) ? 'checked' : ''}> 正解</label>` : ''}
            ${q.options.length > 2 ? `<button class="btn btn-ghost btn-sm" data-act="delopt" data-j="${j}" title="刪除選項">✕</button>` : ''}
          </div>`).join('')}</div>
        ${q.options.length < 6 ? '<button class="btn btn-sm" style="margin-top:8px" data-act="addopt">＋ 新增選項</button>' : ''}
        <div class="hint" style="margin-top:6px">${q.type === 'poll' ? '投票題沒有對錯、不計分，適合收集意見、課前調查或課後回饋。' : '可以勾選多個正解（學生選到其中任何一個都算對）。'}</div>`;
    } else if (q.type === 'tf') {
      body = `<div class="tf-pick">
          <button data-act="tf" data-v="0" class="${q.correct[0] === 0 ? 'on' : ''}">⭕ 對</button>
          <button data-act="tf" data-v="1" class="${q.correct[0] === 1 ? 'on' : ''}">❌ 錯</button>
        </div><div class="hint" style="margin-top:6px">點選正確答案</div>`;
    } else {
      body = `<div class="ans-list">${q.answers.map((a, k) => `
          <div class="ans-row"><input type="text" data-f="ans" data-k="${k}" value="${esc(a)}" placeholder="可接受的答案 ${k + 1}" maxlength="200">
          ${q.answers.length > 1 ? `<button class="btn btn-ghost btn-sm" data-act="delans" data-k="${k}">✕</button>` : ''}</div>`).join('')}</div>
        <button class="btn btn-sm" style="margin-top:8px" data-act="addans">＋ 新增可接受的寫法</button>
        <div class="hint" style="margin-top:6px">比對時不分大小寫、不分全形半形，前後空白會自動忽略。可以多加幾種寫法（例如「臺北」和「台北」）。</div>`;
    }
    return `<div class="qcard ${iss.length ? 'warn' : ''}" data-i="${i}">
      <div class="qhead">
        <span class="qnum">第 ${i + 1} 題</span>
        <select data-f="type" title="題型">${Object.entries(QA.TYPE_NAMES).map(([k, v]) => `<option value="${k}" ${q.type === k ? 'selected' : ''}>${v}</option>`).join('')}</select>
        ${timeSel}${pointSel}
        <div class="qtools">
          <button class="btn btn-ghost btn-sm" data-act="up" title="上移" ${i === 0 ? 'disabled' : ''}>↑</button>
          <button class="btn btn-ghost btn-sm" data-act="down" title="下移" ${i === cur.questions.length - 1 ? 'disabled' : ''}>↓</button>
          <button class="btn btn-ghost btn-sm" data-act="dup" title="複製這題">⧉</button>
          <button class="btn btn-ghost btn-sm btn-danger" data-act="delq" title="刪除這題">🗑</button>
        </div>
      </div>
      <textarea data-f="text" placeholder="輸入題目……" maxlength="1000">${esc(q.text)}</textarea>
      <div class="qimg">${q.image
        ? `<img src="${esc(q.image)}" alt=""><button class="btn btn-sm" data-act="imgdel">移除圖片</button>`
        : '<button class="btn btn-sm" data-act="imgup">🖼 上傳圖片</button><button class="btn btn-sm" data-act="imgurl">🔗 使用圖片網址</button>'}</div>
      ${body}
      <div class="qwarn">${iss.length ? '⚠️ ' + iss.join('、') : ''}</div>
    </div>`;
  }
  function cardOf(el) { const c = el.closest('.qcard'); return c ? { card: c, i: +c.dataset.i, q: cur.questions[+c.dataset.i] } : null; }
  function rerender(i) { const c = document.querySelector(`.qcard[data-i="${i}"]`); if (c) c.outerHTML = qCard(cur.questions[i], i); }
  function updateWarn(card, q) {
    const iss = issues(q);
    card.classList.toggle('warn', iss.length > 0);
    card.querySelector('.qwarn').textContent = iss.length ? '⚠️ ' + iss.join('、') : '';
  }

  $('#qTitle').addEventListener('input', e => { cur.title = e.target.value; saveSoon(); });
  $('#qDesc').addEventListener('input', e => { cur.description = e.target.value; saveSoon(); });

  $('#qList').addEventListener('input', e => {
    const c = cardOf(e.target); if (!c) return;
    const el = e.target, f = el.dataset.f, q = c.q;
    if (f === 'text') q.text = el.value;
    else if (f === 'opt') q.options[+el.dataset.j] = el.value;
    else if (f === 'ans') q.answers[+el.dataset.k] = el.value;
    else return;
    updateWarn(c.card, q); saveSoon();
  });
  $('#qList').addEventListener('change', e => {
    const c = cardOf(e.target); if (!c) return;
    const el = e.target, f = el.dataset.f, q = c.q;
    if (f === 'type') { setType(q, el.value); rerender(c.i); }
    else if (f === 'time') q.time = +el.value;
    else if (f === 'points') q.points = +el.value;
    else if (f === 'corr') {
      const j = +el.dataset.j;
      q.correct = el.checked ? [...new Set([...q.correct, j])] : q.correct.filter(x => x !== j);
      el.closest('.opt-edit').classList.toggle('is-correct', el.checked);
      updateWarn(c.card, q);
    } else return;
    saveSoon();
  });

  $('#editor').addEventListener('click', e => {
    const b = e.target.closest('[data-act]'); if (!b || b.disabled) return;
    const act = b.dataset.act;
    if (act === 'back') { persist(); return showLibrary(); }
    if (act === 'playCur') { persist(); return openLaunch(cur); }
    if (act === 'batch') { $('#batchText').value = ''; $('#batchMsg').textContent = ''; return show('#batchModal'); }
    if (act === 'addq') {
      cur.questions.push(newQ(b.dataset.type, cur.questions[cur.questions.length - 1]));
      renderQuestions(); saveSoon();
      const last = document.querySelector(`.qcard[data-i="${cur.questions.length - 1}"]`);
      last.scrollIntoView({ behavior: 'smooth', block: 'center' });
      last.querySelector('textarea').focus({ preventScroll: true });
      return;
    }
    const c = cardOf(b); if (!c) return;
    const { i, q } = c, qs = cur.questions;
    switch (act) {
      case 'up': [qs[i - 1], qs[i]] = [qs[i], qs[i - 1]]; renderQuestions(); break;
      case 'down': [qs[i + 1], qs[i]] = [qs[i], qs[i + 1]]; renderQuestions(); break;
      case 'dup': { const d = JSON.parse(JSON.stringify(q)); d.id = uid(); qs.splice(i + 1, 0, d); renderQuestions(); break; }
      case 'delq':
        if ((q.text || q.options.some(Boolean)) && !confirm(`確定刪除第 ${i + 1} 題？`)) return;
        qs.splice(i, 1); renderQuestions(); break;
      case 'addopt': if (q.options.length < 6) q.options.push(''); rerender(i); break;
      case 'delopt': {
        const j = +b.dataset.j;
        q.options.splice(j, 1);
        q.correct = q.correct.filter(x => x !== j).map(x => x > j ? x - 1 : x);
        rerender(i); break;
      }
      case 'tf': q.correct = [+b.dataset.v]; rerender(i); break;
      case 'addans': q.answers.push(''); rerender(i); break;
      case 'delans': q.answers.splice(+b.dataset.k, 1); rerender(i); break;
      case 'imgup': imgTarget = q; $('#fileImg').click(); return;
      case 'imgurl': {
        const u = prompt('貼上圖片網址（https:// 開頭）：');
        if (!u) return;
        if (!/^https?:\/\//i.test(u.trim())) return alert('網址需要以 http:// 或 https:// 開頭');
        q.image = u.trim(); rerender(i); break;
      }
      case 'imgdel': q.image = ''; rerender(i); break;
      default: return;
    }
    saveSoon();
  });

  // 圖片：自動縮小，避免塞爆儲存空間
  $('#fileImg').addEventListener('change', async e => {
    const f = e.target.files[0]; e.target.value = '';
    if (!f || !imgTarget) return;
    try {
      imgTarget.image = await resizeImage(f, 900, 0.8);
      const i = cur.questions.indexOf(imgTarget);
      if (i >= 0) rerender(i);
      saveSoon();
    } catch (err) { alert('無法讀取這張圖片'); }
  });
  function resizeImage(file, max, quality) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => {
        const r = Math.min(1, max / Math.max(img.width, img.height));
        const cv = document.createElement('canvas');
        cv.width = Math.round(img.width * r); cv.height = Math.round(img.height * r);
        const cx = cv.getContext('2d');
        cx.fillStyle = '#fff'; cx.fillRect(0, 0, cv.width, cv.height);
        cx.drawImage(img, 0, 0, cv.width, cv.height);
        URL.revokeObjectURL(img.src);
        resolve(cv.toDataURL('image/jpeg', quality));
      };
      img.onerror = reject;
      img.src = URL.createObjectURL(file);
    });
  }

  // ------------------------------------------------------------ 批次貼上
  function parseBatch(text) {
    const out = [], errors = [];
    text.split(/\r?\n/).forEach((line, n) => {
      if (!line.trim()) return;
      const parts = (line.includes('\t') ? line.split('\t') : line.split('|')).map(s => s.trim());
      while (parts.length && parts[parts.length - 1] === '') parts.pop();
      const [qt, ...rest] = parts;
      if (!qt || !rest.length) { errors.push(`第 ${n + 1} 行缺少答案`); return; }
      const q = newQ('mc'); q.text = qt;
      if (rest.length === 1) {
        const a = rest[0];
        if (/^(o|○|⭕|對|是|t|true|v|✓|✔)$/i.test(a)) { setType(q, 'tf'); q.correct = [0]; }
        else if (/^(x|×|✕|❌|錯|否|f|false)$/i.test(a)) { setType(q, 'tf'); q.correct = [1]; }
        else { setType(q, 'text'); q.answers = a.replace(/^[=＝]/, '').split(/[;；]/).map(s => s.trim()).filter(Boolean); }
      } else {
        const last = rest[rest.length - 1];
        const opts = rest.slice(0, -1).slice(0, 6);
        if (/^[?？]$/.test(last)) {
          if (opts.length < 2) { errors.push(`第 ${n + 1} 行投票題至少要 2 個選項`); return; }
          setType(q, 'poll'); q.options = opts;
        } else {
          let idx = [];
          if (/^[\d\s,，、]+$/.test(last)) idx = last.split(/[\s,，、]+/).filter(Boolean).map(x => parseInt(x, 10) - 1);
          else if (/^[a-f]([\s,，、]*[a-f])*$/i.test(last)) idx = last.toLowerCase().replace(/[^a-f]/g, '').split('').map(c => c.charCodeAt(0) - 97);
          idx = idx.filter(x => x >= 0 && x < opts.length);
          if (opts.length < 2 || !idx.length) { errors.push(`第 ${n + 1} 行：最後一欄要填正確選項的編號（例如 2）`); return; }
          q.options = opts; q.correct = [...new Set(idx)];
        }
      }
      out.push(q);
    });
    return { out, errors };
  }
  $('#batchGo').addEventListener('click', () => {
    const { out, errors } = parseBatch($('#batchText').value);
    if (errors.length && !out.length) { $('#batchMsg').innerHTML = '<span style="color:var(--bad)">' + errors.map(esc).join('<br>') + '</span>'; return; }
    // 如果目前只有一題空白題，直接取代
    if (cur.questions.length === 1 && !cur.questions[0].text && !cur.questions[0].options.some(Boolean)) cur.questions = [];
    cur.questions.push(...out);
    renderQuestions(); saveSoon(); hide('#batchModal');
    QA.toast(`已加入 ${out.length} 題` + (errors.length ? `，${errors.length} 行格式有誤已略過` : ''), errors.length ? '' : 'ok');
  });

  // ------------------------------------------------------------ 開始遊戲
  const MODES = [
    { id: 'classic', desc: '全班同時看大螢幕作答，越快答對分數越高，每題後公布排行榜。' },
    { id: 'team', desc: '自動平均分隊，以隊伍平均分數比賽，適合促進合作。' },
    { id: 'self', desc: '每人依自己的速度作答，立即看到對錯。適合複習、回家作業。' },
    { id: 'gold', desc: '限時內答越多越好，答對可以開寶箱：加倍、偷金幣、交換……' },
  ];
  function loadSettings() { try { return JSON.parse(localStorage.getItem(SET_KEY)) || {}; } catch (e) { return {}; } }

  function openLaunch(q) {
    if (!q) return;
    const valid = q.questions.filter(x => !issues(x).length);
    if (!valid.length) return alert('這個題組還沒有完整的題目，請先編輯題目並設定正確答案。');
    launchQuiz = q;
    const saved = loadSettings();
    launchMode = saved.mode || 'classic';
    $('#launchTitle').textContent = q.title || '未命名題組';
    renderLaunch(saved);
    show('#launchModal');
  }
  function renderLaunch(saved) {
    saved = saved || loadSettings();
    $('#modeGrid').innerHTML = MODES.map(m => `
      <button class="mode-card ${launchMode === m.id ? 'on' : ''}" data-mode="${m.id}">
        <div class="ic">${QA.MODE_ICONS[m.id]}</div><b>${QA.MODE_NAMES[m.id]}</b><small>${m.desc}</small>
      </button>`).join('');
    const ck = (k, label, def, hint) => `<label class="row"><input type="checkbox" data-s="${k}" ${(saved[k] ?? def) ? 'checked' : ''}> ${label}${hint ? ` <span class="hint">${hint}</span>` : ''}</label>`;
    const m = launchMode;
    let h = '';
    if (m === 'team') {
      const tc = saved.teamCount || 2;
      h += `<label class="row">隊伍數量 <select data-s="teamCount">${[2, 3, 4, 5, 6].map(n => `<option value="${n}" ${tc === n ? 'selected' : ''}>${n} 隊</option>`).join('')}</select></label>`;
    }
    if (m === 'gold') {
      const d = saved.duration || 5;
      h += `<label class="row">遊戲時間 <select data-s="duration">${[2, 3, 5, 7, 10, 15, 20, 30].map(n => `<option value="${n}" ${d === n ? 'selected' : ''}>${n} 分鐘</option>`).join('')}</select></label>`;
    }
    if (m === 'classic' || m === 'team') h += ck('showOnDevice', '在學生手機上也顯示題目與選項', true, '（關閉時學生只看到色塊，需看大螢幕）');
    if (m === 'self') h += ck('useTimer', '每題限時（答越快分數越高）', true, '（關閉時不限時，答對即得滿分）');
    if (m !== 'gold') h += ck('shuffleQuestions', '題目順序隨機', false, m === 'self' ? '（每位學生順序不同）' : '');
    h += ck('shuffleOptions', '選項順序隨機', false);
    h += ck('allowLateJoin', '允許遊戲開始後才加入', true);
    const nIssues = launchQuiz.questions.filter(x => issues(x).length).length;
    if (nIssues) h += `<div class="qwarn">⚠️ 有 ${nIssues} 題不完整，開始時會自動略過。</div>`;
    $('#settingsBox').innerHTML = h;
  }
  function readSettings() {
    const st = { mode: launchMode };
    document.querySelectorAll('#settingsBox [data-s]').forEach(el => {
      st[el.dataset.s] = el.type === 'checkbox' ? el.checked : +el.value;
    });
    return st;
  }
  $('#modeGrid').addEventListener('click', e => {
    const b = e.target.closest('[data-mode]'); if (!b) return;
    const keep = { ...loadSettings(), ...readSettings() };
    launchMode = b.dataset.mode;
    renderLaunch(keep);
  });
  $('#launchGo').addEventListener('click', () => {
    const st = readSettings();
    localStorage.setItem(SET_KEY, JSON.stringify({ ...loadSettings(), ...st }));
    const quiz = { title: launchQuiz.title || '未命名題組', questions: launchQuiz.questions.filter(x => !issues(x).length) };
    try {
      sessionStorage.setItem('qa.pending', JSON.stringify({ quiz, mode: launchMode, settings: st }));
    } catch (e) { return alert('題組太大（圖片太多），無法開始。請減少圖片數量或大小。'); }
    location.href = '/host';
  });

  // ------------------------------------------------------------ 對話框
  function show(sel) { $(sel).classList.remove('hidden'); }
  function hide(sel) { $(sel).classList.add('hidden'); }
  document.querySelectorAll('.modal-back').forEach(m => {
    m.addEventListener('click', e => { if (e.target === m || e.target.closest('[data-close]')) m.classList.add('hidden'); });
  });
  document.addEventListener('keydown', e => { if (e.key === 'Escape') document.querySelectorAll('.modal-back').forEach(m => m.classList.add('hidden')); });

  // ------------------------------------------------------------ 範例題組
  function sampleQuiz() {
    const mk = (type, text, extra) => Object.assign(newQ(type), { text }, extra);
    return {
      id: uid(), title: '範例：課堂暖身小測驗', description: '示範四種題型，可以直接拿來試玩', updatedAt: Date.now(),
      questions: [
        mk('mc', '台灣最高的山是哪一座？', { options: ['玉山', '雪山', '合歡山', '阿里山'], correct: [0] }),
        mk('tf', '在一大氣壓下，水加熱到攝氏 100 度會沸騰。', { correct: [0], time: 15 }),
        mk('mc', '下列哪一種動物是哺乳類？', { options: ['鯊魚', '鯨魚', '企鵝', '鱷魚'], correct: [1] }),
        mk('text', '「三人行，必有我師焉」出自哪一本書？', { answers: ['論語', '《論語》'], time: 30 }),
        mk('mc', '下列哪些是質數？（選一個就好）', { options: ['2', '9', '7', '15'], correct: [0, 2] }),
        mk('tf', '地球繞太陽一圈大約需要 30 天。', { correct: [1], time: 15 }),
        mk('poll', '今天的課程，你最喜歡哪個部分？', { options: ['遊戲問答', '分組討論', '老師講解', '動手實作'] }),
      ],
    };
  }

  // ------------------------------------------------------------ 啟動
  const m = location.hash.match(/edit=([\w-]+)/);
  if (m && quizzes.some(q => q.id === m[1])) openEditor(m[1]); else showLibrary();
  window.addEventListener('beforeunload', () => { clearTimeout(saveT); if (cur) persist(); });
})();
