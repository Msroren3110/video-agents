const $ = (s, el = document) => el.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

let config, project, view = 'script', pollTimer;
const imgSettings = { engine: 'openai', aspect: '9:16', quality: 'medium', resolution: '720p' };
const selected = new Set();

async function api(method, url, body) {
  const res = await fetch(url, { method, headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || res.statusText);
  return data;
}

function toast(msg, isErr) {
  const t = $('#toast');
  t.textContent = msg; t.className = isErr ? 'err' : ''; t.style.display = 'block';
  clearTimeout(t._h); t._h = setTimeout(() => (t.style.display = 'none'), isErr ? 7000 : 3000);
}

async function busy(btn, fn) {
  const old = btn?.innerHTML;
  if (btn) { btn.disabled = true; btn.innerHTML = '<span class="spin">⏳</span> ' + old; }
  try { return await fn(); } catch (e) { toast(e.message, true); } finally { if (btn) { btn.disabled = false; btn.innerHTML = old; } }
}

// ---------- init ----------
async function init() {
  config = await api('GET', '/api/config');
  const k = config.keys;
  $('#keys').innerHTML = `<span class="${k.openai ? 'on' : 'off'}">GPT ${k.openai ? '●' : '○'}</span>
    <span class="${k.higgsfield ? 'on' : 'off'}">Higgsfield ${k.higgsfield ? '●' : '○'}</span>`;
  $('#newProject').onclick = async () => {
    const title = prompt('שם הפרויקט:', 'קליפ חדש');
    if (title === null) return;
    project = await api('POST', '/api/projects', { title });
    view = 'script'; await loadList(); render();
  };
  await loadList();
}

async function loadList() {
  const list = await api('GET', '/api/projects');
  $('#projects').innerHTML = list.map((p) => `<li data-id="${p.id}" class="${project?.id === p.id ? 'active' : ''}">${esc(p.title)}
    <small>${{ script: 'תסריט', storyboard: 'סטוריבורד', render: 'רינדור' }[p.stage] || ''} · ${new Date(p.updatedAt).toLocaleDateString('he-IL')}</small></li>`).join('');
  $('#projects').querySelectorAll('li').forEach((li) => (li.onclick = async () => {
    project = await api('GET', `/api/projects/${li.dataset.id}`);
    view = project.stage; selected.clear(); await loadList(); render();
  }));
}

async function save(patch) {
  project = await api('PUT', `/api/projects/${project.id}`, patch);
}

// ---------- main render ----------
function render() {
  clearInterval(pollTimer);
  const main = $('#main');
  const p = project;
  const anyImgApproved = p.frames.some((f) => f.imageApproved);
  main.innerHTML = `
    <input class="title-input" id="title" value="${esc(p.title)}">
    <div class="steps">
      <button data-v="script" class="${view === 'script' ? 'cur' : ''} ${p.script.approved ? 'done' : ''}">1. תסריט</button>
      <button data-v="storyboard" class="${view === 'storyboard' ? 'cur' : ''} ${p.frames.length && p.frames.every((f) => f.imageApproved) ? 'done' : ''}" ${p.script.approved ? '' : 'disabled'}>2. סטוריבורד + הנפשה</button>
      <button data-v="render" class="${view === 'render' ? 'cur' : ''}" ${anyImgApproved ? '' : 'disabled'}>3. רינדור</button>
    </div>
    <div id="stage"></div>`;
  $('#title').onchange = async (e) => { await save({ title: e.target.value }); loadList(); };
  main.querySelectorAll('.steps button').forEach((b) => (b.onclick = () => { view = b.dataset.v; render(); }));
  ({ script: renderScript, storyboard: renderStoryboard, render: renderRender })[view]($('#stage'));
}

// ---------- stage 1: script ----------
function renderScript(el) {
  const p = project, b = p.brief;
  el.innerHTML = `
    <div class="panel">
      <h3>פרטי הפרויקט</h3>
      <div class="brief">
        <div><label>פורמט</label><select id="b_format">${['Reels 9:16', 'TikTok 9:16', 'YouTube 16:9', 'קליפ מוזיקה 16:9', 'פרסומת 1:1'].map((o) => `<option ${o === b.format ? 'selected' : ''}>${o}</option>`).join('')}</select></div>
        <div><label>אורך</label><input id="b_length" value="${esc(b.length)}"></div>
        <div><label>שפה</label><input id="b_language" value="${esc(b.language)}"></div>
        <div><label>סגנון / וייב</label><input id="b_style" value="${esc(b.style)}" placeholder="למשל: סינמטי, ניאון, אנימה..."></div>
      </div>
    </div>
    <div class="split">
      <div class="panel">
        <h3>כתיבה עם GPT</h3>
        <div class="chat" id="chat">${p.chat.map((m, i) => `<div class="msg ${m.role}">${esc(m.content)}${m.role === 'assistant' ? `<button class="small use" data-i="${i}">⬅ העבר לתסריט</button>` : ''}</div>`).join('') || '<div class="empty">ספר ל-GPT מה אתה רוצה ליצור: רעיון, שיר, מוצר, מסר...</div>'}</div>
        <div class="row" style="margin-top:10px">
          <textarea id="msg" rows="3" placeholder="למשל: קליפ לשיר שלי על נסיעה בלילה בתל אביב, אווירה נוסטלגית..."></textarea>
          <button id="send" class="primary">שלח</button>
        </div>
      </div>
      <div class="panel">
        <div class="row" style="justify-content:space-between">
          <h3 style="margin:0">התסריט</h3>
          ${p.script.approved ? '<span class="badge ok">✓ מאושר</span>' : '<span class="badge warn">טיוטה</span>'}
        </div>
        <textarea id="script" rows="20" style="margin-top:10px">${esc(p.script.text)}</textarea>
        <div class="row" style="margin-top:10px">
          ${p.script.approved
            ? `<button id="unapprove">בטל אישור ועריכה</button><button class="primary" id="toSb">המשך לסטוריבורד ⬅</button>`
            : `<button id="saveScript">שמור</button><button class="ok" id="approve">✓ אשר תסריט</button>`}
        </div>
      </div>
    </div>`;

  const chatEl = $('#chat'); chatEl.scrollTop = chatEl.scrollHeight;
  for (const k of ['format', 'length', 'language', 'style']) $(`#b_${k}`).onchange = (e) => save({ brief: { [k]: e.target.value } });
  $('#script').readOnly = p.script.approved;

  const send = () => busy($('#send'), async () => {
    const message = $('#msg').value.trim(); if (!message) return;
    if (!p.script.approved) await save({ script: { text: $('#script').value } });
    project = await api('POST', `/api/projects/${p.id}/chat`, { message });
    render();
  });
  $('#send').onclick = send;
  $('#msg').onkeydown = (e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) send(); };
  el.querySelectorAll('.use').forEach((b) => (b.onclick = () => {
    if (p.script.approved) return toast('בטל אישור כדי לערוך את התסריט', true);
    $('#script').value = p.chat[b.dataset.i].content; toast('הועבר לתסריט — ערוך ושמור');
  }));
  if (p.script.approved) {
    $('#unapprove').onclick = async () => { project = await api('POST', `/api/projects/${p.id}/script/unapprove`); render(); };
    $('#toSb').onclick = () => { view = 'storyboard'; render(); };
  } else {
    $('#saveScript').onclick = () => busy($('#saveScript'), async () => { await save({ script: { text: $('#script').value } }); toast('נשמר'); });
    $('#approve').onclick = () => busy($('#approve'), async () => {
      if (!confirm('לאשר את התסריט ולעבור לסטוריבורד?')) return;
      project = await api('POST', `/api/projects/${p.id}/script/approve`, { text: $('#script').value });
      view = 'storyboard'; render(); loadList();
    });
  }
}

// ---------- stage 2: storyboard ----------
const CAMERAS = ['static', 'push in', 'pull out', 'pan left', 'pan right', 'tilt up', 'tilt down', 'orbit', 'handheld', 'crane up', 'dolly zoom'];

function renderStoryboard(el) {
  const p = project;
  const ie = config.engines.image;
  const eng = ie[imgSettings.engine];
  el.innerHTML = `
    <div class="panel">
      <div class="toolbar">
        <button id="genSb" class="${p.frames.length ? '' : 'primary'}">${p.frames.length ? '↻ פרק מחדש לפריימים' : '✨ צור סטוריבורד מהתסריט'}</button>
        <span style="flex:1"></span>
        <label>מנוע תמונה</label>
        <select id="i_engine">${Object.entries(ie).map(([k, v]) => `<option value="${k}" ${k === imgSettings.engine ? 'selected' : ''}>${esc(v.label)}</option>`).join('')}</select>
        <label>יחס</label>
        <select id="i_aspect">${Object.keys(eng.aspect_ratios).map((a) => `<option ${a === imgSettings.aspect ? 'selected' : ''}>${a}</option>`).join('')}</select>
        ${eng.qualities ? `<label>איכות</label><select id="i_quality">${eng.qualities.map((q) => `<option ${q === imgSettings.quality ? 'selected' : ''}>${q}</option>`).join('')}</select>` : ''}
        ${eng.resolutions ? `<label>רזולוציה</label><select id="i_res">${eng.resolutions.map((r) => `<option ${r === imgSettings.resolution ? 'selected' : ''}>${r}</option>`).join('')}</select>` : ''}
        <button id="genAll" ${p.frames.length ? '' : 'disabled'}>🖼 צור תמונות לכל הפריימים החסרים</button>
        <button id="approveAll" ${p.frames.some((f) => f.image && !f.imageApproved) ? '' : 'disabled'}>✓ אשר את כל התמונות</button>
      </div>
      <small style="color:var(--muted)">ערוך את הפרומפטים לפני יצירת תמונה. כל פריים צריך אישור לפני שאפשר לשלוח אותו לרינדור.</small>
    </div>
    <div class="frames">${p.frames.map(frameCard).join('')}</div>
    ${p.frames.some((f) => f.imageApproved) ? '<div style="margin-top:16px"><button class="primary" id="toRender">המשך לרינדור ⬅</button></div>' : ''}`;

  $('#i_engine').onchange = (e) => { imgSettings.engine = e.target.value; render(); };
  $('#i_aspect').onchange = (e) => (imgSettings.aspect = e.target.value);
  $('#i_quality') && ($('#i_quality').onchange = (e) => (imgSettings.quality = e.target.value));
  $('#i_res') && ($('#i_res').onchange = (e) => (imgSettings.resolution = e.target.value));
  $('#toRender') && ($('#toRender').onclick = () => { view = 'render'; render(); });

  $('#genSb').onclick = () => busy($('#genSb'), async () => {
    if (p.frames.length && !confirm('זה יחליף את כל הפריימים הקיימים (כולל תמונות). להמשיך?')) return;
    project = await api('POST', `/api/projects/${p.id}/storyboard`); render();
  });
  $('#genAll').onclick = () => busy($('#genAll'), async () => {
    const todo = project.frames.filter((f) => !f.image);
    for (const f of todo) {
      toast(`יוצר תמונה לפריים ${f.index + 1}...`);
      project = await api('POST', `/api/projects/${p.id}/frames/${f.id}/image`, imgSettings);
    }
    render();
  });
  $('#approveAll').onclick = () => busy($('#approveAll'), async () => {
    for (const f of project.frames.filter((x) => x.image && !x.imageApproved))
      project = await api('POST', `/api/projects/${p.id}/frames/${f.id}/approve`, { approved: true });
    render(); loadList();
  });

  el.querySelectorAll('.frame').forEach((card) => {
    const fid = card.dataset.id;
    card.querySelectorAll('[data-k]').forEach((inp) => (inp.onchange = () => {
      const v = inp.dataset.k === 'duration' ? Number(inp.value) : inp.value;
      save({ frames: [{ id: fid, [inp.dataset.k]: v }] }).catch((e) => toast(e.message, true));
    }));
    const act = (name, fn) => { const b = card.querySelector(`[data-a="${name}"]`); if (b) b.onclick = () => busy(b, fn); };
    act('img', async () => {
      await flushCard(card, fid);
      project = await api('POST', `/api/projects/${p.id}/frames/${fid}/image`, imgSettings); render();
    });
    act('ok', async () => { project = await api('POST', `/api/projects/${p.id}/frames/${fid}/approve`, { approved: true }); render(); loadList(); });
    act('unok', async () => { project = await api('POST', `/api/projects/${p.id}/frames/${fid}/approve`, { approved: false }); render(); });
    act('del', async () => { if (confirm('למחוק את הפריים?')) { project = await api('DELETE', `/api/projects/${p.id}/frames/${fid}`); render(); } });
  });
}

async function flushCard(card, id) {
  const patch = { id };
  card.querySelectorAll('[data-k]').forEach((i) => (patch[i.dataset.k] = i.dataset.k === 'duration' ? Number(i.value) : i.value));
  await save({ frames: [patch] });
}

function imgSrc(f) { return f.image?.localPath || f.image?.remoteUrl; }

function frameCard(f) {
  const locked = f.imageApproved;
  return `<div class="frame ${locked ? 'approved' : ''}" data-id="${f.id}">
    <div class="img">${f.image ? `<img src="${esc(imgSrc(f))}" alt="">` : 'אין תמונה עדיין'}</div>
    <div class="body">
      <div class="head"><strong>פריים ${f.index + 1} · ${esc(f.scene || '')}</strong>
        ${locked ? '<span class="badge ok">✓ מאושר</span>' : f.image ? '<span class="badge warn">ממתין לאישור</span>' : ''}</div>
      <div class="field"><label>תיאור</label><textarea data-k="description" rows="2" ${locked ? 'readonly' : ''}>${esc(f.description)}</textarea></div>
      <div class="field"><label>פרומפט תמונה</label><textarea class="ltr" data-k="image_prompt" rows="4" ${locked ? 'readonly' : ''}>${esc(f.image_prompt)}</textarea></div>
      <div class="field"><label>🎞 הנפשה (תנועה בפריים)</label><textarea class="ltr" data-k="motion_prompt" rows="3">${esc(f.motion_prompt)}</textarea></div>
      <div class="row">
        <div class="field"><label>מצלמה</label><select data-k="camera">${CAMERAS.map((c) => `<option ${c === f.camera ? 'selected' : ''}>${c}</option>`).join('')}</select></div>
        <div class="field"><label>שוט</label><input data-k="shot" value="${esc(f.shot)}" size="10"></div>
        <div class="field"><label>שניות</label><input data-k="duration" type="number" min="1" max="15" value="${f.duration}" style="width:60px"></div>
      </div>
      ${f.voiceover ? `<div class="field"><label>קריינות / טקסט</label><textarea data-k="voiceover" rows="2">${esc(f.voiceover)}</textarea></div>` : ''}
      <div class="row">
        ${locked
          ? '<button class="small" data-a="unok">בטל אישור</button>'
          : `<button class="small primary" data-a="img">${f.image ? '↻ צור מחדש' : '🖼 צור תמונה'}</button>
             <button class="small ok" data-a="ok" ${f.image ? '' : 'disabled'}>✓ אשר</button>
             <button class="small" data-a="del">🗑</button>`}
      </div>
    </div>
  </div>`;
}

// ---------- stage 3: render ----------
function renderRender(el) {
  const p = project;
  const ve = config.engines.video;
  const frames = p.frames.filter((f) => f.imageApproved);
  const firstEngine = Object.keys(ve)[0];
  el.innerHTML = `
    ${config.keys.publicBaseUrl ? '' : `<div class="panel" style="border-color:var(--warn)">⚠️ PUBLIC_BASE_URL לא מוגדר — תמונות שנוצרו ב-GPT יישלחו כ-data URI. אם Higgsfield דוחה אותן, הגדר כתובת ציבורית (ngrok / Cloudflare Tunnel) ב-.env.</div>`}
    <div class="panel">
      <div class="toolbar">
        <strong>החל על כל הנבחרים:</strong>
        <select id="all_engine">${Object.entries(ve).map(([k, v]) => `<option value="${k}">${esc(v.label)}</option>`).join('')}</select>
        <select id="all_res"></select>
        <select id="all_dur"></select>
        <button id="applyAll">החל</button>
        <span style="flex:1"></span>
        <button id="refresh">↻ רענן סטטוס</button>
        <button id="sendRender" class="danger">🚀 שלח לרינדור (${selected.size})</button>
      </div>
    </div>
    <div class="frames">${frames.map((f) => renderCard(f, ve, firstEngine)).join('') || '<div class="empty">אין פריימים מאושרים.</div>'}</div>`;

  const fillOpts = (eng, resSel, durSel, cur = {}) => {
    resSel.innerHTML = ve[eng].resolutions.map((r) => `<option ${r === cur.resolution ? 'selected' : ''}>${r}</option>`).join('');
    durSel.innerHTML = ve[eng].durations.map((d) => `<option ${d == cur.duration ? 'selected' : ''}>${d}</option>`).join('');
  };
  fillOpts($('#all_engine').value, $('#all_res'), $('#all_dur'));
  $('#all_engine').onchange = (e) => fillOpts(e.target.value, $('#all_res'), $('#all_dur'));
  $('#applyAll').onclick = () => busy($('#applyAll'), async () => {
    if (!selected.size) return toast('סמן פריימים קודם', true);
    const r = { engine: $('#all_engine').value, resolution: $('#all_res').value, duration: Number($('#all_dur').value) };
    await save({ frames: [...selected].map((id) => ({ id, render: r })) }); render();
  });
  $('#refresh').onclick = () => busy($('#refresh'), refreshJobs);
  $('#sendRender').onclick = () => openConfirm();

  el.querySelectorAll('.frame').forEach((card) => {
    const fid = card.dataset.id;
    const f = project.frames.find((x) => x.id === fid);
    const [eSel, rSel, dSel] = ['engine', 'res', 'dur'].map((k) => card.querySelector(`[data-r="${k}"]`));
    fillOpts(eSel.value, rSel, dSel, f.render || {});
    const persist = () => save({ frames: [{ id: fid, render: { engine: eSel.value, resolution: rSel.value, duration: Number(dSel.value) } }] });
    eSel.onchange = () => { fillOpts(eSel.value, rSel, dSel); persist(); };
    rSel.onchange = dSel.onchange = persist;
    if (!f.render) persist();
    card.querySelector('.sel').onchange = (e) => { e.target.checked ? selected.add(fid) : selected.delete(fid); $('#sendRender').textContent = `🚀 שלח לרינדור (${selected.size})`; };
  });

  if (p.frames.some((f) => f.jobs.some((j) => j.requestId && !['completed', 'failed'].includes(j.status))))
    pollTimer = setInterval(refreshJobs, 10000);
}

async function refreshJobs() {
  project = await api('POST', `/api/projects/${project.id}/render/refresh`);
  if (view === 'render') render();
}

const STATUS = { queued: ['בתור', 'warn'], in_progress: ['ברינדור...', 'warn'], completed: ['הושלם', 'ok'], failed: ['נכשל', 'bad'] };

function renderCard(f, ve, firstEngine) {
  const last = [...f.jobs].reverse().find((j) => j.url);
  const r = f.render || {};
  return `<div class="frame" data-id="${f.id}">
    <div class="img">${last ? `<video src="${esc(last.url)}" controls loop></video>` : `<img src="${esc(imgSrc(f))}" alt="">`}</div>
    <div class="body">
      <div class="head"><label><input type="checkbox" class="sel" ${selected.has(f.id) ? 'checked' : ''}> <strong>פריים ${f.index + 1}</strong></label><span>${esc(f.camera || '')}</span></div>
      <div class="ltr" style="font-size:13px;color:var(--muted)">${esc(f.motion_prompt)}</div>
      <div class="row">
        <div class="field"><label>מנוע רינדור</label><select data-r="engine">${Object.entries(ve).map(([k, v]) => `<option value="${k}" ${k === (r.engine || firstEngine) ? 'selected' : ''}>${esc(v.label)}</option>`).join('')}</select></div>
        <div class="field"><label>רזולוציה</label><select data-r="res"></select></div>
        <div class="field"><label>שניות</label><select data-r="dur"></select></div>
      </div>
      <div class="jobs">${f.jobs.map((j) => {
        const [t, c] = STATUS[j.status] || [j.status, ''];
        return `<div>• ${esc(ve[j.engine]?.label || j.engine)} ${esc(j.resolution || '')} — <span class="badge ${c}">${t}</span>
          ${j.url ? `<a href="${esc(j.url)}" target="_blank" download>הורד</a>` : ''}${j.error ? ` <small>${esc(j.error)}</small>` : ''}</div>`;
      }).join('')}</div>
    </div>
  </div>`;
}

function openConfirm() {
  if (!selected.size) return toast('סמן את הפריימים שברצונך לרנדר', true);
  const ve = config.engines.video;
  const frames = project.frames.filter((f) => selected.has(f.id));
  $('#confirmTable').innerHTML = `<tr><th>פריים</th><th>מנוע</th><th>רזולוציה</th><th>שניות</th></tr>` +
    frames.map((f) => `<tr><td>${f.index + 1}</td><td>${esc(ve[f.render?.engine]?.label || '—')}</td><td>${esc(f.render?.resolution || '—')}</td><td>${esc(f.render?.duration || '—')}</td></tr>`).join('') +
    `<tr><td colspan="3"><strong>סה"כ שניות</strong></td><td><strong>${frames.reduce((s, f) => s + (Number(f.render?.duration) || 0), 0)}</strong></td></tr>`;
  const dlg = $('#confirmDialog'), chk = $('#confirmCheck'), go = $('#confirmGo');
  chk.checked = false; go.disabled = true;
  chk.onchange = () => (go.disabled = !chk.checked);
  $('#confirmCancel').onclick = () => dlg.close();
  go.onclick = () => busy(go, async () => {
    const out = await api('POST', `/api/projects/${project.id}/render`, { frameIds: [...selected], confirm: true });
    project = out.project; dlg.close(); selected.clear();
    const bad = out.results.filter((r) => !r.ok);
    toast(bad.length ? `נשלחו ${out.results.length - bad.length}, נכשלו ${bad.length}: ${bad[0].error}` : `נשלחו ${out.results.length} פריימים לרינדור 🚀`, !!bad.length);
    render();
  });
  dlg.showModal();
}

init().catch((e) => toast(e.message, true));
