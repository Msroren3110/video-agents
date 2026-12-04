const $ = (s, el = document) => el.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

let config, project, view = 'script', pollTimer;
const imgSettings = { aspect: '9:16', quality: 'medium' };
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

const fmtT = (t) => { t = Math.max(0, Number(t) || 0); const m = Math.floor(t / 60); return `${m}:${(t - m * 60).toFixed(1).padStart(4, '0')}`; };
const parseT = (v) => { const m = String(v).trim().match(/^(?:(\d+):)?(\d+(?:\.\d+)?)$/); return m ? Number(m[1] || 0) * 60 + Number(m[2]) : NaN; };
const isSong = () => project?.mode === 'song';

async function busy(btn, fn) {
  const old = btn?.innerHTML;
  if (btn) { btn.disabled = true; btn.innerHTML = '<span class="spin">⏳</span> ' + old; }
  try { return await fn(); } catch (e) { toast(e.message, true); } finally { if (btn) { btn.disabled = false; btn.innerHTML = old; } }
}

// ---------- connections ----------
async function loadConfig() {
  config = await api('GET', '/api/config');
  const k = config.keys, t = k.tests || {};
  const chip = (name, set, test) => {
    const state = !set ? 'off' : test?.ok === false ? 'off' : 'on';
    const title = !set ? 'לא מחובר' : test?.ok === false ? 'החיבור נכשל' : test?.ok ? 'מחובר ונבדק' : 'מפתח הוזן (לא נבדק)';
    return `<span dir="ltr" class="${state}" title="${title}">${name} ${set ? (test?.ok ? '●' : test?.ok === false ? '✕' : '◐') : '○'}</span>`;
  };
  $('#keys').innerHTML = chip('GPT', k.openai, t.openai) + chip('Higgsfield', k.higgsfield, t.higgsfield)
    + `<span dir="ltr" class="${k.ffmpeg ? 'on' : 'off'}" title="${k.ffmpeg ? 'מותקן' : 'לא מותקן'}">ffmpeg ${k.ffmpeg ? '●' : '○'}</span>`;
  $('#keys').querySelectorAll('span').forEach((el) => (el.onclick = openSettings));
}

function renderWelcome() {
  $('#main').innerHTML = `<div class="panel conn" style="margin:40px auto">
    <h2 style="margin-top:0">👋 ברוך הבא לסטודיו</h2>
    <p>לפני שמתחילים צריך לחבר את החשבונות שלך — פעם אחת בלבד, בערך 3 דקות:</p>
    <p>${config.keys.openai ? '✅' : '⬜'} <strong>GPT</strong> — תסריטים, סטוריבורד, תמונות ותמלול שירים<br>
       ${config.keys.higgsfield ? '✅' : '⬜'} <strong>Higgsfield</strong> — רינדור הווידאו ותיאום השפתיים</p>
    <button class="primary" id="goConn">⚙️ לחיבור החשבונות</button></div>`;
  $('#goConn').onclick = openSettings;
}

async function openSettings() {
  clearInterval(pollTimer);
  view = 'settings';
  document.querySelectorAll('#projects li').forEach((li) => li.classList.remove('active'));
  await renderSettings();
}

async function renderSettings() {
  const st = await api('GET', '/api/settings');
  const main = $('#main');
  const status = (svc, ...keys) => {
    const t = st.tests[svc];
    if (!keys.every((k) => st[k].set)) return '<span class="badge bad">לא מחובר</span>';
    if (!t) return '<span class="badge warn">מפתח הוזן — לא נבדק</span>';
    return t.ok ? `<span class="badge ok">✓ מחובר</span>` : '<span class="badge bad">✕ החיבור נכשל</span>';
  };
  const result = (svc) => {
    const t = st.tests[svc]; if (!t) return '';
    const when = new Date(t.at).toLocaleString('he-IL');
    if (!t.ok) {
      const hint = /401|403|incorrect|invalid|unauthor/i.test(t.error) ? 'המפתח שגוי או בוטל — צור מפתח חדש והדבק שוב. '
        : /quota|billing|insufficient/i.test(t.error) ? 'אין יתרה בחשבון — הוסף קרדיט בדף החיוב. '
        : /fetch failed|ENOTFOUND|network/i.test(t.error) ? 'אין חיבור לאינטרנט או שהשירות לא זמין. ' : '';
      return `<div class="result bad">✕ ${hint}<small class="ltr" style="display:block">${esc(t.error)} (${when})</small></div>`;
    }
    return `<div class="result ${t.warning ? 'warn' : 'ok'}">✓ החיבור עובד${t.warning ? ` — ⚠️ ${esc(t.warning)}` : ''} <small>(${when})</small></div>`;
  };
  const src = (k) => (st[k].source === 'env' ? ' <small style="color:var(--muted)">(מקובץ .env)</small>' : '');
  const keyRow = (id, label, k, ph) => `<div class="keyrow"><label>${label}</label>
    <input type="password" id="${id}" autocomplete="off" spellcheck="false" placeholder="${st[k].set ? `מחובר: ${esc(st[k].masked)} — הדבק כדי להחליף` : ph}">
    <button class="small eye" data-for="${id}" title="הצג/הסתר">👁</button></div>`;

  main.innerHTML = `<div class="conn">
    <h2>⚙️ חיבורים</h2>
    <p style="color:var(--muted)">המפתחות נשמרים רק אצלך במחשב (בתיקייה <code>data</code> של האפליקציה) ולא נשלחים לשום מקום חוץ מ-OpenAI ו-Higgsfield עצמם.
      הכניסה לשני האתרים היא עם חשבון הגוגל שלך, ושם יוצרים מפתח שמחבר את האפליקציה לחשבון.</p>

    <div class="panel">
      <div class="row" style="justify-content:space-between"><h3 style="margin:0">🤖 GPT (OpenAI)</h3>${status('openai', 'openaiKey')}</div>
      <ol>
        <li><a href="https://platform.openai.com/api-keys" target="_blank" rel="noopener">פתח את דף המפתחות של OpenAI ↗</a> והתחבר עם <strong>Continue with Google</strong> — אותו חשבון גוגל של ChatGPT.</li>
        <li>לחץ <strong>Create new secret key</strong>, תן שם (למשל "הסטודיו שלי"), ולחץ Create.</li>
        <li>העתק את המפתח (מתחיל ב-<code>sk-</code>) והדבק כאן. הוא מוצג רק פעם אחת באתר שלהם.</li>
        <li>ודא שיש יתרה ב-<a href="https://platform.openai.com/settings/organization/billing/overview" target="_blank" rel="noopener">דף החיוב ↗</a> — ה-API הוא חשבון תשלום נפרד מהמנוי ל-ChatGPT (משלמים לפי שימוש).</li>
      </ol>
      ${keyRow('openaiKey', 'מפתח API', 'openaiKey', 'sk-...')}
      <div class="keyrow"><label>מודל לתסריטים</label><input id="openaiModel" value="${esc(st.openaiModel)}" list="models"><datalist id="models"><option>gpt-4o</option><option>gpt-4.1</option><option>gpt-4o-mini</option></datalist></div>
      <div class="row"><button class="primary" id="saveOpenai">שמור ובדוק</button>
        ${st.openaiKey.set ? '<button id="testOpenai">בדוק שוב</button>' : ''}
        ${st.openaiKey.source === 'app' ? '<button class="small" id="rmOpenai">נתק</button>' : ''}${src('openaiKey')}</div>
      ${result('openai')}
    </div>

    <div class="panel">
      <div class="row" style="justify-content:space-between"><h3 style="margin:0">🎬 Higgsfield</h3>${status('higgsfield', 'higgsfieldKey', 'higgsfieldSecret')}</div>
      <ol>
        <li><a href="https://cloud.higgsfield.ai/" target="_blank" rel="noopener">פתח את Higgsfield Cloud ↗</a> והתחבר עם חשבון הגוגל שלך (אותו חשבון של Higgsfield).</li>
        <li>היכנס ל-<strong>API Keys</strong> ולחץ על יצירת מפתח חדש.</li>
        <li>העתק את ה-<strong>API Key</strong> ואת ה-<strong>Secret</strong> — ה-Secret מוצג רק פעם אחת, אז העתק אותו מיד.</li>
        <li>הרינדורים יורדים מהקרדיטים בחשבון שלך — ותמיד רק אחרי האישור שלך באפליקציה.</li>
      </ol>
      ${keyRow('higgsfieldKey', 'API Key', 'higgsfieldKey', 'API key')}
      ${keyRow('higgsfieldSecret', 'Secret', 'higgsfieldSecret', 'API secret')}
      <div class="row"><button class="primary" id="saveHf">שמור ובדוק</button>
        ${st.higgsfieldKey.set && st.higgsfieldSecret.set ? '<button id="testHf">בדוק שוב</button>' : ''}
        ${st.higgsfieldKey.source === 'app' || st.higgsfieldSecret.source === 'app' ? '<button class="small" id="rmHf">נתק</button>' : ''}${src('higgsfieldKey')}</div>
      ${result('higgsfield')}
    </div>

    <div class="panel">
      <div class="row" style="justify-content:space-between"><h3 style="margin:0">🎞 ffmpeg (חיבור קליפים ושירים)</h3>
        ${config.keys.ffmpeg ? '<span class="badge ok">✓ מותקן</span>' : '<span class="badge bad">לא מותקן</span>'}</div>
      ${config.keys.ffmpeg ? '<p style="color:var(--muted)">הכל מוכן.</p>' : `<p>התקן פעם אחת ואז הפעל מחדש את האפליקציה:</p>
        <p class="ltr"><code>Mac: brew install ffmpeg</code><br><code>Windows: winget install ffmpeg</code></p>`}
    </div>

    <div class="panel">
      <div class="row" style="justify-content:space-between"><h3 style="margin:0">🔒 סיסמה לאפליקציה</h3>
        ${st.appPassword.set ? '<span class="badge ok">מוגדרת</span>' : '<span class="badge warn">ללא סיסמה</span>'}</div>
      <p style="color:var(--muted)">לא חובה כשהאפליקציה רצה רק על המחשב שלך. אם תגדיר — הדפדפן יבקש אותה (שם משתמש: כל דבר).</p>
      <div class="keyrow"><label>סיסמה חדשה</label><input type="password" id="appPassword" autocomplete="new-password" placeholder="${st.appPassword.set ? 'הדבק כדי להחליף' : 'בחר סיסמה'}"><button class="small eye" data-for="appPassword">👁</button></div>
      <div class="row"><button id="savePass">שמור סיסמה</button>${st.appPassword.source === 'app' ? '<button class="small" id="rmPass">הסר סיסמה</button>' : ''}${src('appPassword')}</div>
    </div>
  </div>`;

  main.querySelectorAll('.eye').forEach((b) => (b.onclick = () => { const i = $('#' + b.dataset.for); i.type = i.type === 'password' ? 'text' : 'password'; }));
  const val = (id) => $('#' + id).value.trim();
  const saveAndTest = (btn, service, fields) => busy(btn, async () => {
    const body = {};
    for (const f of fields) if (val(f)) body[f] = val(f);
    if (service === 'openai' && val('openaiModel') !== st.openaiModel) body.openaiModel = val('openaiModel');
    if (Object.keys(body).length) await api('PUT', '/api/settings', body);
    const r = await api('POST', '/api/settings/test', { service });
    await loadConfig(); await renderSettings();
    toast(r.ok ? (r.warning ? '⚠️ ' + r.warning : '✓ מחובר!') : 'החיבור נכשל — ראה פירוט', !r.ok);
  });
  const remove = (btn, fields, msg) => busy(btn, async () => {
    if (!confirm(msg)) return;
    await api('PUT', '/api/settings', Object.fromEntries(fields.map((f) => [f, ''])));
    await loadConfig(); await renderSettings();
  });
  $('#saveOpenai').onclick = () => saveAndTest($('#saveOpenai'), 'openai', ['openaiKey']);
  $('#testOpenai') && ($('#testOpenai').onclick = () => saveAndTest($('#testOpenai'), 'openai', []));
  $('#rmOpenai') && ($('#rmOpenai').onclick = () => remove($('#rmOpenai'), ['openaiKey'], 'לנתק את OpenAI מהאפליקציה?'));
  $('#saveHf').onclick = () => saveAndTest($('#saveHf'), 'higgsfield', ['higgsfieldKey', 'higgsfieldSecret']);
  $('#testHf') && ($('#testHf').onclick = () => saveAndTest($('#testHf'), 'higgsfield', []));
  $('#rmHf') && ($('#rmHf').onclick = () => remove($('#rmHf'), ['higgsfieldKey', 'higgsfieldSecret'], 'לנתק את Higgsfield מהאפליקציה?'));
  $('#savePass').onclick = () => busy($('#savePass'), async () => {
    if (!val('appPassword')) return toast('הקלד סיסמה', true);
    await api('PUT', '/api/settings', { appPassword: val('appPassword') });
    alert('הסיסמה נשמרה. הדפדפן יבקש אותה עכשיו (שם משתמש: כל דבר).'); location.reload();
  });
  $('#rmPass') && ($('#rmPass').onclick = () => remove($('#rmPass'), ['appPassword'], 'להסיר את הסיסמה?'));
}

// ---------- init ----------
async function init() {
  await loadConfig();
  $('#openSettings').onclick = openSettings;
  if (!config.keys.openai || !config.keys.higgsfield) renderWelcome();
  $('#newProject').onclick = async () => {
    const title = prompt('שם הפרויקט:', 'קליפ חדש');
    if (title === null) return;
    project = await api('POST', '/api/projects', { title });
    view = 'script'; await loadList(); render();
  };
  $('#newSong').onclick = async () => {
    const title = prompt('שם הקליפ:', 'קליפ לשיר');
    if (title === null) return;
    project = await api('POST', '/api/projects', { title, mode: 'song' });
    view = 'song'; await loadList(); render();
  };
  await loadList();
}

async function loadList() {
  const list = await api('GET', '/api/projects');
  $('#projects').innerHTML = list.map((p) => `<li data-id="${p.id}" class="${project?.id === p.id ? 'active' : ''}">${esc(p.title)}
    <small>${{ song: '🎤 שיר', script: 'תסריט', storyboard: 'סטוריבורד', render: 'רינדור' }[p.stage] || ''} · ${new Date(p.updatedAt).toLocaleDateString('he-IL')}</small></li>`).join('');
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
  const anyClip = p.frames.some((f) => f.jobs?.some((j) => j.status === 'completed' && j.url));
  const song = p.mode === 'song', n = song ? 1 : 0;
  const songReady = !song || !!p.song?.segment;
  if (view === 'song' && !song) view = 'script';
  main.innerHTML = `
    <input class="title-input" id="title" value="${esc(p.title)}">
    <div class="steps">
      ${song ? `<button data-v="song" class="${view === 'song' ? 'cur' : ''} ${p.song?.segment ? 'done' : ''}">1. 🎤 שיר ודמות</button>` : ''}
      <button data-v="script" class="${view === 'script' ? 'cur' : ''} ${p.script.approved ? 'done' : ''}" ${songReady ? '' : 'disabled'}>${1 + n}. תסריט</button>
      <button data-v="storyboard" class="${view === 'storyboard' ? 'cur' : ''} ${p.frames.length && p.frames.every((f) => f.imageApproved) ? 'done' : ''}" ${p.script.approved ? '' : 'disabled'}>${2 + n}. סטוריבורד + הנפשה</button>
      <button data-v="render" class="${view === 'render' ? 'cur' : ''}" ${anyImgApproved ? '' : 'disabled'}>${3 + n}. רינדור</button>
      <button data-v="final" class="${view === 'final' ? 'cur' : ''} ${p.final?.status === 'done' ? 'done' : ''}" ${anyClip || (song && anyImgApproved) ? '' : 'disabled'}>${4 + n}. סרטון סופי</button>
    </div>
    <div id="stage"></div>`;
  $('#title').onchange = async (e) => { await save({ title: e.target.value }); loadList(); };
  main.querySelectorAll('.steps button').forEach((b) => (b.onclick = () => { view = b.dataset.v; render(); }));
  ({ song: renderSong, script: renderScript, storyboard: renderStoryboard, render: renderRender, final: renderFinal })[view]($('#stage'));
}

// ---------- stage 0 (music video): song + character ----------
async function uploadFile(kind, file) {
  const res = await fetch(`/api/projects/${project.id}/upload/${kind}?name=${encodeURIComponent(file.name)}`, { method: 'POST', body: file });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || res.statusText);
  project = data;
}

let songSel = null; // { projectId, start, end } - selection being edited

function renderSong(el) {
  const p = project, s = p.song, ch = p.character || {};
  if (s && songSel?.projectId !== p.id) songSel = { projectId: p.id, start: s.start, end: s.end };
  const len = s ? songSel.end - songSel.start : 0;
  const dirty = s && (Math.abs(songSel.start - s.start) > 0.01 || Math.abs(songSel.end - s.end) > 0.01 || !s.segment);

  el.innerHTML = `
    <div class="panel">
      <h3>🎵 השיר</h3>
      ${!s ? `<p style="color:var(--muted)">העלה את השיר (mp3 / wav / m4a). אחר כך תבחר אם להשתמש בכולו או רק בחלק ממנו.</p>
        <input type="file" id="songFile" accept="audio/*,.mp3,.wav,.m4a,.aac,.ogg,.flac">` : `
        <div class="row" style="justify-content:space-between"><strong>${esc(s.name)}</strong><span class="badge">אורך השיר: ${fmtT(s.duration)}</span></div>
        <audio id="orig" src="${esc(s.original)}" controls style="width:100%;margin:10px 0"></audio>
        <div class="toolbar">
          <label>התחלה</label><input id="selStart" value="${fmtT(songSel.start)}" size="7" class="ltr">
          <button class="small" id="setStart">⏱ מהמיקום הנוכחי</button>
          <label>סוף</label><input id="selEnd" value="${fmtT(songSel.end)}" size="7" class="ltr">
          <button class="small" id="setEnd">⏱ מהמיקום הנוכחי</button>
          <button class="small" id="whole">כל השיר</button>
          <button class="small" id="playSel">▶ השמע את הקטע</button>
          <span class="badge ${len < 3 ? 'bad' : ''}">אורך הקטע: ${fmtT(len)}</span>
        </div>
        <div class="row">
          <label class="check" style="margin:0"><input type="checkbox" id="doTranscribe" checked ${config.keys.openai ? '' : 'disabled'}> תמלל את המילים אוטומטית (GPT)</label>
          <span style="flex:1"></span>
          <button id="saveSeg" class="${dirty ? 'primary' : ''}" ${len < 3 ? 'disabled' : ''}>✂️ ${s.segment ? 'עדכן קטע' : 'השתמש בקטע הזה'}</button>
          <label class="small" style="cursor:pointer;color:var(--muted)">החלף שיר <input type="file" id="songFile" accept="audio/*" style="display:none"></label>
        </div>
        ${s.segment ? `<div style="margin-top:10px"><small style="color:var(--muted)">הקטע שנבחר (<bdi dir="ltr">${fmtT(s.start)}–${fmtT(s.end)}</bdi>):</small>
          <audio src="${esc(s.segment)}" controls style="width:100%"></audio></div>` : ''}
        ${s.segment && dirty ? '<small style="color:var(--warn)">שינית את הבחירה — לחץ "עדכן קטע" כדי להחיל אותה.</small>' : ''}`}
    </div>

    ${s?.segment ? `<div class="panel">
      <div class="row" style="justify-content:space-between">
        <h3 style="margin:0">📝 מילים ותזמון</h3>
        <div class="row"><button class="small" id="retranscribe" ${config.keys.openai ? '' : 'disabled'}>🎙 תמלל מחדש</button><button class="small" id="addLine">+ שורה</button><button class="small ok" id="saveLyrics">שמור מילים</button></div>
      </div>
      <small style="color:var(--muted)">הזמנים הם מתחילת הקטע. התמלול האוטומטי לא תמיד מדויק בשירים — תקן את המילים אם צריך. התזמון קובע איפה מחליפים שוט.</small>
      <table id="lyrics">${(s.lyrics || []).map((l) => `<tr>
        <td style="width:80px"><input class="ltr ls" value="${l.start}" size="5"></td><td style="width:80px"><input class="ltr le" value="${l.end}" size="5"></td>
        <td><input class="lt" value="${esc(l.text)}" style="width:100%"></td><td style="width:40px"><button class="small del">✕</button></td></tr>`).join('')
        || '<tr><td colspan="4" style="color:var(--muted)">אין מילים (קטע אינסטרומנטלי או שלא תומלל). אפשר להוסיף שורות ידנית.</td></tr>'}</table>
    </div>` : ''}

    <div class="panel">
      <h3>🧑‍🎤 הדמות ששרה</h3>
      <div class="split">
        <div>
          ${ch.image ? `<img src="${esc(ch.image)}" style="max-width:100%;max-height:260px;border-radius:8px;display:block">
            <button class="small" id="rmChar" style="margin-top:6px">הסר תמונה</button>`
            : '<p style="color:var(--muted)">העלה תמונה של הדמות שיצרת. היא תשמש כרפרנס בכל הפריימים, כדי שהדמות תיראה אותו דבר לאורך כל הקליפ.</p>'}
          <label style="display:block;margin-top:8px">${ch.image ? 'החלף תמונה' : 'העלה תמונה'}: <input type="file" id="charFile" accept="image/png,image/jpeg,image/webp"></label>
        </div>
        <div class="field"><label>תיאור הדמות (פנים, שיער, בגדים, סגנון)</label>
          <textarea id="charDesc" rows="8" placeholder="למשל: זמרת בת 25, שיער שחור מתולתל ארוך, מעיל עור אדום, עגילי זהב, איפור ניאון...">${esc(ch.description || '')}</textarea></div>
      </div>
    </div>
    ${s?.segment ? '<button class="primary" id="toScript">המשך לתסריט ⬅</button>' : ''}`;

  // song upload
  el.querySelectorAll('#songFile').forEach((inp) => (inp.onchange = () => busy(null, async () => {
    const file = inp.files[0]; if (!file) return;
    if (s && !confirm('להחליף את השיר? הבחירה והמילים הקיימות יימחקו.')) return;
    toast('מעלה את השיר...'); await uploadFile('song', file); songSel = null; render(); loadList();
  })));
  if (s) {
    const a = $('#orig');
    const setSel = (k, v) => { if (!isNaN(v)) { songSel[k] = Math.min(s.duration, Math.max(0, v)); if (songSel.end <= songSel.start) songSel.end = Math.min(s.duration, songSel.start + 3); } render(); };
    $('#selStart').onchange = (e) => setSel('start', parseT(e.target.value));
    $('#selEnd').onchange = (e) => setSel('end', parseT(e.target.value));
    $('#setStart').onclick = () => setSel('start', Math.round(a.currentTime * 10) / 10);
    $('#setEnd').onclick = () => setSel('end', Math.round(a.currentTime * 10) / 10);
    $('#whole').onclick = () => { songSel.start = 0; songSel.end = s.duration; render(); };
    $('#playSel').onclick = () => {
      a.currentTime = songSel.start; a.play();
      a.ontimeupdate = () => { if (a.currentTime >= songSel.end) { a.pause(); a.ontimeupdate = null; } };
    };
    $('#saveSeg').onclick = () => busy($('#saveSeg'), async () => {
      if (s.segment && project.frames.length && !confirm('שינוי הקטע משנה את התזמון. כדאי ליצור מחדש את הסטוריבורד אחרי זה. להמשיך?')) return;
      project = await api('POST', `/api/projects/${p.id}/song/segment`, { start: songSel.start, end: songSel.end, transcribe: $('#doTranscribe').checked });
      toast(project.song.lyrics.length ? `נשמר ✓ תומללו ${project.song.lyrics.length} שורות` : 'הקטע נשמר ✓'); render(); loadList();
    });
  }
  // lyrics
  const readLyrics = () => [...el.querySelectorAll('#lyrics tr')].filter((tr) => tr.querySelector('.lt'))
    .map((tr) => ({ start: Number(tr.querySelector('.ls').value), end: Number(tr.querySelector('.le').value), text: tr.querySelector('.lt').value }));
  if (s?.segment) {
    el.querySelectorAll('#lyrics .del').forEach((b) => (b.onclick = () => b.closest('tr').remove()));
    $('#addLine').onclick = () => {
      const rows = readLyrics(); const last = rows[rows.length - 1];
      project.song.lyrics = [...rows, { start: last ? last.end : 0, end: Math.min(s.segmentDuration, (last ? last.end : 0) + 3), text: '...' }];
      render();
    };
    $('#saveLyrics').onclick = () => busy($('#saveLyrics'), async () => { await save({ song: { lyrics: readLyrics() } }); toast('המילים נשמרו'); render(); });
    $('#retranscribe').onclick = () => busy($('#retranscribe'), async () => {
      if (s.lyrics?.length && !confirm('התמלול יחליף את המילים הנוכחיות. להמשיך?')) return;
      project = await api('POST', `/api/projects/${p.id}/song/transcribe`); render();
    });
    $('#toScript').onclick = () => { view = 'script'; render(); };
  }
  // character
  $('#charFile').onchange = (e) => busy(null, async () => { const f = e.target.files[0]; if (f) { await uploadFile('character', f); render(); } });
  $('#rmChar') && ($('#rmChar').onclick = async () => { project = await api('DELETE', `/api/projects/${p.id}/character/image`); render(); });
  $('#charDesc').onchange = (e) => save({ character: { description: e.target.value } }).then(() => toast('נשמר'));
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
          <textarea id="msg" rows="3" placeholder="${p.mode === 'song' ? 'למשל: הדמות שרה על גג בתל אביב בשקיעה, ובפזמון עוברים למועדון ניאון...' : 'למשל: קליפ לשיר שלי על נסיעה בלילה בתל אביב, אווירה נוסטלגית...'}"></textarea>
          <button id="send" class="primary">שלח</button>
          ${p.mode === 'song' && !p.script.approved ? '<button id="autoScript">🪄 כתוב לי תסריט לפי השיר</button>' : ''}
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
  $('#autoScript') && ($('#autoScript').onclick = () => {
    $('#msg').value = ($('#msg').value.trim() ? $('#msg').value.trim() + '\n\n' : '')
      + 'כתוב תסריט מלא לקליפ לפי השיר, צמוד לתזמון של המילים: לכל סצנה טווח זמן, שורת המילים, מה רואים, והאם הדמות שרה למצלמה (תיאום שפתיים) או שזה שוט אווירה.';
    send();
  });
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
  const eng = config.engines.image;
  const song = p.mode === 'song';
  const sum = p.frames.reduce((a, f) => a + Number(f.duration || 0), 0);
  const target = song ? Math.ceil(p.song?.segmentDuration || 0) : 0;
  el.innerHTML = `
    <div class="panel">
      <div class="toolbar">
        <button id="genSb" class="${p.frames.length ? '' : 'primary'}">${p.frames.length ? '↻ פרק מחדש לפריימים' : '✨ צור סטוריבורד מהתסריט'}</button>
        ${song ? `<button id="autoAll" class="primary">🪄 צור הכל אוטומטית</button>
          <span class="badge ${sum === target ? 'ok' : 'bad'}">⏱ ${sum} / ${target} שנ׳ ${sum === target ? '✓' : '— לא תואם לאורך השיר'}</span>
          <span class="badge">🎤 ${p.frames.filter((f) => f.lipsync).length} שוטים עם שירה</span>` : ''}
        <span style="flex:1"></span>
        <span class="badge">🖼 תמונות דרך GPT</span>
        <label>יחס</label>
        <select id="i_aspect">${Object.keys(eng.aspect_ratios).map((a) => `<option ${a === imgSettings.aspect ? 'selected' : ''}>${a}</option>`).join('')}</select>
        <label>איכות</label><select id="i_quality">${eng.qualities.map((q) => `<option ${q === imgSettings.quality ? 'selected' : ''}>${q}</option>`).join('')}</select>
        <button id="genAll" ${p.frames.length ? '' : 'disabled'}>🖼 צור תמונות לכל הפריימים החסרים</button>
        <button id="approveAll" ${p.frames.some((f) => f.image && !f.imageApproved) ? '' : 'disabled'}>✓ אשר את כל התמונות</button>
      </div>
      <small style="color:var(--muted)">ערוך את הפרומפטים לפני יצירת תמונה. כל פריים צריך אישור לפני שאפשר לשלוח אותו לרינדור.
        ${song ? `<br>🪄 "צור הכל אוטומטית" מחלק את השיר לפריימים ויוצר את כל התמונות${p.character?.image ? ' (עם תמונת הדמות שלך כרפרנס)' : ''}. אחר כך אתה עובר על התמונות ומאשר.` : ''}</small>
    </div>
    <div class="frames">${p.frames.map(frameCard).join('')}</div>
    ${p.frames.some((f) => f.imageApproved) ? '<div style="margin-top:16px"><button class="primary" id="toRender">המשך לרינדור ⬅</button></div>' : ''}`;

  $('#i_aspect').onchange = (e) => (imgSettings.aspect = e.target.value);
  $('#i_quality').onchange = (e) => (imgSettings.quality = e.target.value);
  $('#toRender') && ($('#toRender').onclick = () => { view = 'render'; render(); });

  $('#genSb').onclick = () => busy($('#genSb'), async () => {
    if (p.frames.length && !confirm('זה יחליף את כל הפריימים הקיימים (כולל תמונות). להמשיך?')) return;
    project = await api('POST', `/api/projects/${p.id}/storyboard`); render();
  });
  const genMissing = async () => {
    const todo = project.frames.filter((f) => !f.image);
    for (const [k, f] of todo.entries()) {
      toast(`יוצר תמונה ${k + 1} מתוך ${todo.length} (פריים ${f.index + 1})...`);
      project = await api('POST', `/api/projects/${p.id}/frames/${f.id}/image`, imgSettings);
    }
    render();
  };
  $('#genAll').onclick = () => busy($('#genAll'), genMissing);
  $('#autoAll') && ($('#autoAll').onclick = () => busy($('#autoAll'), async () => {
    if (project.frames.length && !confirm('ליצור מחדש את הסטוריבורד ואת כל התמונות?')) return;
    toast('מחלק את השיר לפריימים...');
    project = await api('POST', `/api/projects/${p.id}/storyboard`); render();
    await genMissing();
    toast('הכל מוכן — עבור על התמונות ואשר 👀');
  }));
  $('#approveAll').onclick = () => busy($('#approveAll'), async () => {
    for (const f of project.frames.filter((x) => x.image && !x.imageApproved))
      project = await api('POST', `/api/projects/${p.id}/frames/${f.id}/approve`, { approved: true });
    render(); loadList();
  });

  el.querySelectorAll('.frame').forEach((card) => {
    const fid = card.dataset.id;
    card.querySelectorAll('[data-k]').forEach((inp) => (inp.onchange = () => {
      const k = inp.dataset.k;
      save({ frames: [{ id: fid, [k]: fieldVal(inp) }] })
        .then(() => { if (song && ['duration', 'lipsync', 'has_character'].includes(k)) render(); }) // timeline changed
        .catch((e) => toast(e.message, true));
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
  card.querySelectorAll('[data-k]').forEach((i) => (patch[i.dataset.k] = fieldVal(i)));
  await save({ frames: [patch] });
}

const fieldVal = (i) => (i.type === 'checkbox' ? i.checked : i.dataset.k === 'duration' ? Number(i.value) : i.value);

function imgSrc(f) { return f.image?.localPath || f.image?.remoteUrl; }

function frameCard(f) {
  const locked = f.imageApproved;
  return `<div class="frame ${locked ? 'approved' : ''}" data-id="${f.id}">
    <div class="img">${f.image ? `<img src="${esc(imgSrc(f))}" alt="">` : 'אין תמונה עדיין'}</div>
    <div class="body">
      <div class="head"><strong>פריים ${f.index + 1} · ${esc(f.scene || '')}</strong>
        ${locked ? '<span class="badge ok">✓ מאושר</span>' : f.image ? '<span class="badge warn">ממתין לאישור</span>' : ''}</div>
      ${isSong() ? `<div class="row" style="justify-content:space-between">
          <span class="badge">⏱ <bdi dir="ltr">${fmtT(f.start)}–${fmtT(f.start + f.duration)}</bdi></span>
          <label><input type="checkbox" data-k="lipsync" ${f.lipsync ? 'checked' : ''}> 🎤 שר (תיאום שפתיים)</label>
          <label><input type="checkbox" data-k="has_character" ${f.has_character !== false ? 'checked' : ''} ${locked ? 'disabled' : ''}> 🧑‍🎤 הדמות בפריים</label>
        </div>
        ${f.lyrics ? `<div style="font-size:13px;background:var(--panel2);padding:6px 8px;border-radius:6px">🎵 ${esc(f.lyrics)}</div>` : ''}` : ''}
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
const engineSet = (f) => Object.fromEntries(Object.entries((f.lipsync ? config.engines.lipsync : config.engines.video) || {}).filter(([k]) => !k.startsWith('_')));
const allEngines = () => ({ ...config.engines.video, ...Object.fromEntries(Object.entries(config.engines.lipsync || {}).filter(([k]) => !k.startsWith('_'))) });
// clip length for a frame: lip-sync = exactly the frame; regular = the engine's shortest option that covers the frame (trimmed when joining)
function durationsFor(f, eng) {
  if (f.lipsync) return [f.duration];
  if (!isSong()) return eng.durations;
  const cover = eng.durations.filter((d) => d >= f.duration);
  return cover.length ? cover : [Math.max(...eng.durations)];
}

function renderRender(el) {
  const p = project;
  const song = isSong();
  const frames = p.frames.filter((f) => f.imageApproved);
  const ve = config.engines.video, le = engineSet({ lipsync: true });
  const allRes = [...new Set(Object.values(allEngines()).flatMap((e) => e.resolutions))];
  el.innerHTML = `
    <div class="panel">
      <div class="toolbar">
        <button class="small" id="selAll">בחר הכל</button>
        <strong>החל על הנבחרים:</strong>
        <label>וידאו</label><select id="all_engine">${Object.entries(ve).map(([k, v]) => `<option value="${k}">${esc(v.label)}</option>`).join('')}</select>
        ${song ? `<label>🎤 שירה</label><select id="all_lip">${Object.entries(le).map(([k, v]) => `<option value="${k}">${esc(v.label)}</option>`).join('')}</select>` : ''}
        <select id="all_res">${allRes.map((r) => `<option ${r === '720p' ? 'selected' : ''}>${r}</option>`).join('')}</select>
        <button id="applyAll">החל</button>
        <span style="flex:1"></span>
        <button id="refresh">↻ רענן סטטוס</button>
        <button id="sendRender" class="danger">🚀 שלח לרינדור (${selected.size})</button>
      </div>
      ${song ? `<small style="color:var(--muted)">🎤 בפריימים עם שירה, האפליקציה חותכת בדיוק את קטע השיר של הפריים ושולחת אותו עם התמונה למנוע תיאום השפתיים. שוטים רגילים נחתכים לאורך הפריים בחיבור הסופי.
        ${p.autoAssemble !== false ? 'כשכל הקליפים יהיו מוכנים — הסרטון הסופי יתחבר לשיר אוטומטית.' : ''}</small>` : ''}
    </div>
    <div class="frames">${frames.map(renderCard).join('') || '<div class="empty">אין פריימים מאושרים.</div>'}</div>`;

  const fillOpts = (f, engKey, resSel, durSel, cur = {}) => {
    const eng = engineSet(f)[engKey];
    resSel.innerHTML = eng.resolutions.map((r) => `<option ${r === cur.resolution ? 'selected' : ''}>${r}</option>`).join('');
    durSel.innerHTML = durationsFor(f, eng).map((d) => `<option ${d == cur.duration ? 'selected' : ''}>${d}</option>`).join('');
    durSel.disabled = !!f.lipsync;
  };
  $('#selAll').onclick = () => { frames.forEach((f) => selected.add(f.id)); render(); };
  $('#applyAll').onclick = () => busy($('#applyAll'), async () => {
    if (!selected.size) return toast('סמן פריימים קודם', true);
    const res = $('#all_res').value;
    await save({ frames: [...selected].map((id) => {
      const f = p.frames.find((x) => x.id === id);
      const engine = f.lipsync ? $('#all_lip')?.value : $('#all_engine').value;
      const eng = engineSet(f)[engine];
      if (!eng) return { id };
      return { id, render: { engine, resolution: eng.resolutions.includes(res) ? res : eng.resolutions[0], duration: durationsFor(f, eng)[0] } };
    }) });
    render();
  });
  $('#refresh').onclick = () => busy($('#refresh'), refreshJobs);
  $('#sendRender').onclick = () => openConfirm();

  el.querySelectorAll('.frame').forEach((card) => {
    const fid = card.dataset.id;
    const f = project.frames.find((x) => x.id === fid);
    const [eSel, rSel, dSel] = ['engine', 'res', 'dur'].map((k) => card.querySelector(`[data-r="${k}"]`));
    if (!eSel.value) return;
    const valid = f.render && engineSet(f)[f.render.engine];
    fillOpts(f, eSel.value, rSel, dSel, valid ? f.render : {});
    const persist = () => save({ frames: [{ id: fid, render: { engine: eSel.value, resolution: rSel.value, duration: Number(dSel.value) } }] });
    eSel.onchange = () => { fillOpts(f, eSel.value, rSel, dSel); persist(); };
    rSel.onchange = dSel.onchange = persist;
    if (!valid || (f.lipsync && f.render.duration !== f.duration)) persist();
    card.querySelector('.sel').onchange = (e) => { e.target.checked ? selected.add(fid) : selected.delete(fid); $('#sendRender').textContent = `🚀 שלח לרינדור (${selected.size})`; };
  });

  if (p.frames.some((f) => f.jobs.some((j) => j.requestId && !['completed', 'failed'].includes(j.status))))
    pollTimer = setInterval(refreshJobs, 10000);
}

async function refreshJobs() {
  const before = project.final?.status;
  project = await api('POST', `/api/projects/${project.id}/render/refresh`);
  if (project.final?.status === 'processing' && before !== 'processing') toast('כל הקליפים מוכנים — מחבר לסרטון אחד עם השיר 🎬');
  if (view === 'render') render();
}

const STATUS = { queued: ['בתור', 'warn'], in_progress: ['ברינדור...', 'warn'], completed: ['הושלם', 'ok'], failed: ['נכשל', 'bad'] };

function renderCard(f) {
  const last = [...f.jobs].reverse().find((j) => j.url);
  const set = engineSet(f), all = allEngines();
  const r = f.render && set[f.render.engine] ? f.render : {};
  const cur = set[r.engine || Object.keys(set)[0]];
  const outOfRange = f.lipsync && cur && (f.duration < cur.min || f.duration > cur.max);
  return `<div class="frame" data-id="${f.id}">
    <div class="img">${last ? `<video src="${esc(last.url)}" controls loop></video>` : `<img src="${esc(imgSrc(f))}" alt="">`}</div>
    <div class="body">
      <div class="head"><label><input type="checkbox" class="sel" ${selected.has(f.id) ? 'checked' : ''}> <strong>פריים ${f.index + 1}</strong></label>
        <span>${f.lipsync ? '<span class="badge ok">🎤 תיאום שפתיים</span>' : esc(f.camera || '')}${isSong() ? ` <span class="badge"><bdi dir="ltr">${fmtT(f.start)}–${fmtT(f.start + f.duration)}</bdi></span>` : ''}</span></div>
      ${f.lyrics && f.lipsync ? `<div style="font-size:13px">🎵 ${esc(f.lyrics)}</div>` : ''}
      <div class="ltr" style="font-size:13px;color:var(--muted)">${esc(f.motion_prompt)}</div>
      ${Object.keys(set).length ? `<div class="row">
        <div class="field"><label>${f.lipsync ? 'מנוע שירה' : 'מנוע רינדור'}</label><select data-r="engine">${Object.entries(set).map(([k, v]) => `<option value="${k}" ${k === (r.engine || Object.keys(set)[0]) ? 'selected' : ''}>${esc(v.label)}</option>`).join('')}</select></div>
        <div class="field"><label>רזולוציה</label><select data-r="res"></select></div>
        <div class="field"><label>שניות</label><select data-r="dur"></select></div>
      </div>` : '<div class="badge bad">אין מנועים מוגדרים ב-engines.json</div>'}
      ${outOfRange ? `<div class="badge bad">${esc(cur.label)} תומך ב-${cur.min}–${cur.max} שנ׳ — שנה את אורך הפריים בסטוריבורד</div>` : ''}
      <div class="jobs">${f.jobs.map((j) => {
        const [t, c] = STATUS[j.status] || [j.status, ''];
        return `<div>• ${j.lipsync ? '🎤 ' : ''}${esc(all[j.engine]?.label || j.engine)} ${esc(j.resolution || '')} — <span class="badge ${c}">${t}</span>
          ${j.url ? `<a href="${esc(j.url)}" target="_blank" download>הורד</a>` : ''}${j.error ? ` <small>${esc(j.error)}</small>` : ''}</div>`;
      }).join('')}</div>
    </div>
  </div>`;
}

function openConfirm() {
  if (!selected.size) return toast('סמן את הפריימים שברצונך לרנדר', true);
  const all = allEngines();
  const frames = project.frames.filter((f) => selected.has(f.id));
  const secs = (f) => (f.lipsync ? f.duration : Number(f.render?.duration) || 0);
  $('#confirmTable').innerHTML = `<tr><th>פריים</th><th>סוג</th><th>מנוע</th><th>רזולוציה</th><th>שניות</th></tr>` +
    frames.map((f) => `<tr><td>${f.index + 1}</td><td>${f.lipsync ? '🎤 שירה' : 'וידאו'}</td><td>${esc(all[f.render?.engine]?.label || '—')}</td><td>${esc(f.render?.resolution || '—')}</td><td>${secs(f)}</td></tr>`).join('') +
    `<tr><td colspan="4"><strong>סה"כ שניות</strong></td><td><strong>${frames.reduce((s, f) => s + secs(f), 0)}</strong></td></tr>`;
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

// ---------- stage 4: join all clips into one video ----------
let fin = null; // UI state for the final-video screen, per project

const doneTakes = (f) => f.jobs.map((j, i) => ({ ...j, i })).filter((j) => j.status === 'completed' && j.url);

function initFinal(p) {
  if (fin?.projectId === p.id) {
    // add frames that got clips since last time
    for (const f of p.frames) if (doneTakes(f).length && !fin.order.includes(f.id)) { fin.order.push(f.id); fin.include[f.id] = true; }
    fin.order = fin.order.filter((id) => p.frames.some((f) => f.id === id && doneTakes(f).length));
    return;
  }
  const s = p.final?.settings;
  const withClips = p.frames.filter((f) => doneTakes(f).length);
  const guessAspect = withClips[0]?.image?.aspect || (/16:9/.test(p.brief.format) ? '16:9' : /1:1/.test(p.brief.format) ? '1:1' : '9:16');
  fin = {
    projectId: p.id,
    order: withClips.map((f) => f.id),
    include: Object.fromEntries(withClips.map((f) => [f.id, true])),
    take: Object.fromEntries(withClips.map((f) => { const t = doneTakes(f); return [f.id, t[t.length - 1].i]; })), // newest take
    aspect: s?.aspect || guessAspect,
    resolution: s?.resolution || '1080p',
    transition: s?.transition || 'cut',
    fadeDuration: s?.fadeDuration || 0.5,
  };
}

function finalStatusHtml(p) {
  const busyNow = p.final?.status === 'processing';
  return `
    ${p.final?.status ? `<div class="panel">
      ${busyNow ? '<span class="spin">⏳</span> מחבר את הקליפים... זה יכול לקחת דקה-שתיים.' : ''}
      ${p.final.status === 'failed' ? `<span class="badge bad">החיבור נכשל</span> <small>${esc(p.final.error)}</small>` : ''}
      ${p.final.status === 'done' ? `<div class="row" style="justify-content:space-between"><h3 style="margin:0">✅ הסרטון הסופי</h3>
          <span><bdi dir="ltr">${esc(p.final.width)}×${esc(p.final.height)}</bdi> · ${esc(p.final.duration)} שנ׳ · <a href="${esc(p.final.url)}" download="${esc(p.title)}.mp4" style="color:var(--accent)">⬇ הורד</a></span></div>
        <video src="${esc(p.final.url)}" controls style="width:100%;max-height:70vh;margin-top:10px;background:#000;border-radius:8px"></video>` : ''}
      ${(p.final.history || []).length > 1 ? `<details style="margin-top:10px"><summary>גרסאות קודמות</summary>${p.final.history.slice(1).map((h) => `<div>• <a href="${esc(h.url)}" target="_blank" style="color:var(--accent)">${new Date(h.createdAt).toLocaleString('he-IL')}</a> · ${esc(h.duration)} שנ׳ · ${esc(h.settings.resolution)} ${esc(h.settings.transition)}</div>`).join('')}</details>` : ''}
    </div>` : ''}`;
}

function pollFinal(p) {
  if (p.final?.status === 'processing') pollTimer = setInterval(async () => {
    project = await api('GET', `/api/projects/${p.id}`);
    if (project.final?.status !== 'processing') { render(); toast(project.final.status === 'done' ? 'הסרטון מוכן 🎬' : 'החיבור נכשל', project.final.status !== 'done'); }
  }, 2000);
  else if (p.finished?.status === 'processing') pollTimer = setInterval(async () => {
    project = await api('GET', `/api/projects/${p.id}`);
    if (project.finished?.status !== 'processing') { render(); toast(project.finished.status === 'done' ? 'הגרסה הסופית מוכנה ✨' : 'יצירת הגרסה נכשלה', project.finished.status !== 'done'); }
  }, 2000);
}

// ---------- music + Hebrew subtitles (optional finishing pass) ----------
function finishOpts(p) {
  const f = p.finish || {};
  return {
    clipVolume: f.clipVolume ?? 1,
    music: { enabled: false, file: null, name: '', volume: p.mode === 'song' ? 0.15 : 0.3, start: 0, fadeIn: 1, fadeOut: 2, duck: true, ...(f.music || {}) },
    subtitles: { enabled: false, lines: [], burn: true, font: 'Arial', size: 'm', style: 'outline', position: 'bottom', ...(f.subtitles || {}) },
  };
}

function finishPanelHtml(p) {
  if (p.final?.status !== 'done') return '';
  const o = finishOpts(p), m = o.music, sb = o.subtitles, fin = p.finished;
  const pct = (v) => Math.round(v * 100);
  const sel = (id, vals, cur) => `<select id="${id}">${vals.map(([v, t]) => `<option value="${v}" ${String(v) === String(cur) ? 'selected' : ''}>${t}</option>`).join('')}</select>`;
  const busyNow = fin?.status === 'processing';
  return `<div class="panel" id="finishPanel">
    <h3 style="margin-top:0">✨ מוזיקה וכתוביות <small style="color:var(--muted);font-weight:normal">— אופציונלי, יוצר גרסה חדשה בלי לגעת בסרטון המקורי</small></h3>
    <div class="split">
      <div class="panel" style="margin:0;background:var(--panel2)">
        <label style="font-size:16px"><input type="checkbox" id="mOn" ${m.enabled ? 'checked' : ''}> 🎵 הוסף מוזיקת רקע</label>
        ${m.enabled ? `
          ${p.mode === 'song' ? '<p style="color:var(--warn);font-size:13px">השיר שלך כבר פס הקול — מוזיקה נוספת תתערבב איתו (טוב לאווירה/אפקטים בעוצמה נמוכה).</p>' : ''}
          <div style="margin:10px 0">${m.file ? `<strong>${esc(m.name)}</strong> <small style="color:var(--muted)">(${fmtT(m.duration)})</small>
            <audio src="${esc(m.file)}" controls style="width:100%;margin-top:6px"></audio>` : ''}
            <label style="display:block;margin-top:6px">${m.file ? 'החלף קובץ' : 'בחר קובץ מוזיקה (mp3 / wav / m4a)'}: <input type="file" id="mFile" accept="audio/*"></label></div>
          <div class="field"><label>עוצמת המוזיקה: <b id="mVolV">${pct(m.volume)}%</b></label><input type="range" id="mVol" min="0" max="100" value="${pct(m.volume)}" style="width:100%"></div>
          <div class="field"><label>עוצמת הסאונד של הסרטון ${p.mode === 'song' ? '(השיר)' : '(הקליפים)'}: <b id="cVolV">${pct(o.clipVolume)}%</b></label><input type="range" id="cVol" min="0" max="100" value="${pct(o.clipVolume)}" style="width:100%"></div>
          <div class="row">
            <div class="field"><label>התחל מהשנייה</label><input id="mStart" type="number" min="0" step="0.5" value="${m.start}" style="width:80px"></div>
            <div class="field"><label>כניסה הדרגתית</label>${sel('mFadeIn', [[0, 'בלי'], [1, '1 שנ׳'], [2, '2 שנ׳'], [3, '3 שנ׳']], m.fadeIn)}</div>
            <div class="field"><label>יציאה הדרגתית</label>${sel('mFadeOut', [[0, 'בלי'], [1, '1 שנ׳'], [2, '2 שנ׳'], [3, '3 שנ׳'], [5, '5 שנ׳']], m.fadeOut)}</div>
          </div>
          <label><input type="checkbox" id="mDuck" ${m.duck ? 'checked' : ''}> הנמך את המוזיקה אוטומטית כשיש דיבור / שירה</label>
          <small style="display:block;color:var(--muted)">מוזיקה קצרה מהסרטון מתנגנת בלופ.</small>` : ''}
      </div>

      <div class="panel" style="margin:0;background:var(--panel2)">
        <label style="font-size:16px"><input type="checkbox" id="sOn" ${sb.enabled ? 'checked' : ''}> 💬 הוסף כתוביות בעברית</label>
        ${sb.enabled ? `
          <div class="row" style="margin:10px 0"><small style="color:var(--muted)">מלא אוטומטית מ:</small>
            ${p.mode === 'song' ? '<button class="small" data-src="lyrics">🎵 מילות השיר</button>' : ''}
            <button class="small" data-src="storyboard">📝 הטקסט בסטוריבורד</button>
            <button class="small" data-src="transcribe" ${config.keys.openai ? '' : 'disabled'}>🎙 תמלול אוטומטי</button></div>
          <table id="subs">${sb.lines.map((l) => `<tr>
            <td style="width:64px"><input class="ltr ss" value="${l.start}" size="4"></td><td style="width:64px"><input class="ltr se" value="${l.end}" size="4"></td>
            <td><input class="st" value="${esc(l.text)}" style="width:100%"></td><td style="width:34px"><button class="small del">✕</button></td></tr>`).join('')
            || '<tr><td colspan="4" style="color:var(--muted)">אין עדיין שורות — מלא אוטומטית או הוסף ידנית.</td></tr>'}</table>
          <button class="small" id="addSub">+ שורה</button>
          <div class="row" style="margin-top:10px">
            <div class="field"><label>מיקום</label>${sel('sPos', [['bottom', 'למטה'], ['middle', 'אמצע'], ['top', 'למעלה']], sb.position)}</div>
            <div class="field"><label>גודל</label>${sel('sSize', [['s', 'קטן'], ['m', 'בינוני'], ['l', 'גדול']], sb.size)}</div>
            <div class="field"><label>עיצוב</label>${sel('sStyle', [['outline', 'לבן עם מסגרת'], ['yellow', 'צהוב'], ['box', 'רקע כהה']], sb.style)}</div>
            <div class="field"><label>גופן</label><input id="sFont" value="${esc(sb.font)}" list="fonts" size="9"><datalist id="fonts"><option>Arial</option><option>Arial Hebrew</option><option>Tahoma</option><option>David</option><option>Rubik</option><option>Heebo</option><option>Assistant</option></datalist></div>
          </div>
          <div class="field"><label>אופן</label>${sel('sBurn', [['1', 'צרובות בתוך הסרטון'], ['0', 'קובץ SRT נפרד בלבד (להעלאה לאינסטגרם/יוטיוב)']], sb.burn ? '1' : '0')}</div>` : ''}
      </div>
    </div>
    <div class="row" style="margin-top:12px">
      <button class="primary" id="doFinish" ${busyNow || !config.keys.ffmpeg ? 'disabled' : ''}>✨ צור גרסה סופית</button>
      ${busyNow ? '<span><span class="spin">⏳</span> יוצר את הגרסה... (כתוביות צרובות לוקחות קצת יותר)</span>' : ''}
      ${fin?.status === 'failed' ? `<span class="badge bad">נכשל</span> <small>${esc(fin.error)}</small>` : ''}
    </div>
    ${fin?.status === 'done' ? `<div style="margin-top:14px">
      ${fin.base !== p.final.url ? '<div class="badge warn" style="margin-bottom:8px">⚠️ הגרסה הזו נוצרה מסרטון קודם — לחץ "צור גרסה סופית" כדי לעדכן</div>' : ''}
      <div class="row" style="justify-content:space-between"><strong>✨ הגרסה הסופית</strong>
        <span>${fin.summary?.music ? `🎵 ${esc(fin.summary.music)} · ` : ''}${fin.summary?.subtitles ? `💬 ${fin.summary.subtitles === 'burned' ? 'כתוביות צרובות' : 'SRT'} · ` : ''}
          <a href="${esc(fin.url)}" download="${esc(p.title)} - final.mp4" style="color:var(--accent)">⬇ הורד סרטון</a>
          ${fin.srt ? ` · <a href="${esc(fin.srt)}" download="${esc(p.title)}.srt" style="color:var(--accent)">⬇ קובץ כתוביות</a>` : ''}</span></div>
      <video src="${esc(fin.url)}" controls style="width:100%;max-height:70vh;margin-top:8px;background:#000;border-radius:8px"></video></div>` : ''}
  </div>`;
}

function bindFinish(el, p) {
  if (!$('#finishPanel')) return;
  const saveF = (patch) => save({ finish: patch }).catch((e) => toast(e.message, true));
  const readSubs = () => [...el.querySelectorAll('#subs tr')].filter((tr) => tr.querySelector('.st'))
    .map((tr) => ({ start: Number(tr.querySelector('.ss').value), end: Number(tr.querySelector('.se').value), text: tr.querySelector('.st').value }));
  const on = (id, ev, fn) => { const x = $('#' + id); if (x) x[ev] = fn; };

  on('mOn', 'onchange', async (e) => { await saveF({ music: { enabled: e.target.checked } }); render(); });
  on('sOn', 'onchange', async (e) => { await saveF({ subtitles: { enabled: e.target.checked } }); render(); });
  on('mFile', 'onchange', (e) => busy(null, async () => { const f = e.target.files[0]; if (f) { toast('מעלה מוזיקה...'); await uploadFile('music', f); render(); } }));
  on('mVol', 'oninput', (e) => ($('#mVolV').textContent = e.target.value + '%'));
  on('mVol', 'onchange', (e) => saveF({ music: { volume: e.target.value / 100 } }));
  on('cVol', 'oninput', (e) => ($('#cVolV').textContent = e.target.value + '%'));
  on('cVol', 'onchange', (e) => saveF({ clipVolume: e.target.value / 100 }));
  on('mStart', 'onchange', (e) => saveF({ music: { start: Number(e.target.value) } }));
  on('mFadeIn', 'onchange', (e) => saveF({ music: { fadeIn: Number(e.target.value) } }));
  on('mFadeOut', 'onchange', (e) => saveF({ music: { fadeOut: Number(e.target.value) } }));
  on('mDuck', 'onchange', (e) => saveF({ music: { duck: e.target.checked } }));
  on('sPos', 'onchange', (e) => saveF({ subtitles: { position: e.target.value } }));
  on('sSize', 'onchange', (e) => saveF({ subtitles: { size: e.target.value } }));
  on('sStyle', 'onchange', (e) => saveF({ subtitles: { style: e.target.value } }));
  on('sFont', 'onchange', (e) => saveF({ subtitles: { font: e.target.value } }));
  on('sBurn', 'onchange', (e) => saveF({ subtitles: { burn: e.target.value === '1' } }));
  el.querySelectorAll('#subs .del').forEach((b) => (b.onclick = () => { b.closest('tr').remove(); saveF({ subtitles: { lines: readSubs() } }); }));
  el.querySelectorAll('#subs input').forEach((i) => (i.onchange = () => saveF({ subtitles: { lines: readSubs() } })));
  on('addSub', 'onclick', async () => {
    const rows = readSubs(); const last = rows[rows.length - 1]; const st = last ? last.end + 0.1 : 0;
    await saveF({ subtitles: { lines: [...rows, { start: +st.toFixed(1), end: +Math.min(p.final.duration, st + 3).toFixed(1), text: 'טקסט...' }] } });
    render();
  });
  el.querySelectorAll('[data-src]').forEach((b) => (b.onclick = () => busy(b, async () => {
    if (finishOpts(project).subtitles.lines.length && !confirm('זה יחליף את שורות הכתוביות הנוכחיות. להמשיך?')) return;
    project = await api('POST', `/api/projects/${p.id}/subtitles/generate`, { source: b.dataset.src });
    toast(`נוצרו ${project.finish.subtitles.lines.length} שורות — אפשר לערוך`); render();
  })));
  on('doFinish', 'onclick', () => busy($('#doFinish'), async () => {
    if ($('#subs')) await save({ finish: { subtitles: { lines: readSubs() } } });
    project = await api('POST', `/api/projects/${p.id}/finish`);
    render();
  }));
}

// Music video: frames stay in song order; each frame uses a chosen take, or its still image if no clip is ready yet
let finS = null;
function renderFinalSong(el) {
  const p = project;
  const all = allEngines();
  if (finS?.projectId !== p.id) finS = { projectId: p.id, take: {}, aspect: p.final?.settings?.aspect || p.frames[0]?.image?.aspect || '9:16', resolution: p.final?.settings?.resolution || '1080p' };
  for (const f of p.frames) {
    const t = doneTakes(f);
    if (!(f.id in finS.take) || (finS.take[f.id] !== null && !t.some((x) => x.i === finS.take[f.id]))) finS.take[f.id] = t.length ? t[t.length - 1].i : null;
  }
  const busyNow = p.final?.status === 'processing';
  const missing = p.frames.filter((f) => finS.take[f.id] === null).length;
  const opt = (vals, cur) => vals.map((v) => `<option value="${v}" ${v === cur ? 'selected' : ''}>${v}</option>`).join('');
  el.innerHTML = `
    ${config.keys.ffmpeg ? '' : `<div class="panel" style="border-color:var(--bad)">⚠️ ffmpeg לא מותקן במחשב. התקן אותו (Mac: <code>brew install ffmpeg</code> · Windows: <code>winget install ffmpeg</code>) והפעל מחדש את האפליקציה.</div>`}
    <div class="panel">
      <div class="toolbar">
        <label>יחס</label><select id="s_aspect">${opt(['9:16', '16:9', '1:1'], finS.aspect)}</select>
        <label>רזולוציה</label><select id="s_res">${opt(['720p', '1080p'], finS.resolution)}</select>
        <label><input type="checkbox" id="autoAsm" ${p.autoAssemble !== false ? 'checked' : ''}> חבר אוטומטית כשכל הקליפים מוכנים</label>
        <span style="flex:1"></span>
        <span class="badge">🎵 ${fmtT(p.song?.segmentDuration)} · ${p.frames.length} פריימים${missing ? ` · ${missing} עדיין כתמונה` : ''}</span>
        <button id="assembleSong" class="primary" ${!config.keys.ffmpeg || !p.frames.length || busyNow ? 'disabled' : ''}>🎬 חבר לסרטון עם השיר</button>
      </div>
      <small style="color:var(--muted)">פס הקול הוא השיר המקורי שלך — כל קליפ נחתך בדיוק לזמן שלו, כך שתיאום השפתיים נשאר מסונכרן. פריים שאין לו עדיין קליפ מוצג כתמונה (טוב לתצוגה מקדימה).</small>
    </div>
    ${finalStatusHtml(p)}
    ${finishPanelHtml(p)}
    <div class="panel">
      <h3>ציר הזמן</h3>
      <table>${p.frames.map((f) => {
        const t = doneTakes(f); const cur = f.jobs[finS.take[f.id]];
        return `<tr data-id="${f.id}">
          <td style="white-space:nowrap"><bdi dir="ltr">${fmtT(f.start)}–${fmtT(f.start + f.duration)}</bdi></td>
          <td>${f.lipsync ? '🎤' : '🎞'} פריים ${f.index + 1}<br><small style="color:var(--muted)">${esc(f.lyrics || '')}</small></td>
          <td>${cur ? `<video src="${esc(cur.url)}" muted loop onmouseenter="this.play()" onmouseleave="this.pause()" style="height:70px;border-radius:6px;background:#000"></video>`
            : f.image ? `<img src="${esc(imgSrc(f))}" style="height:70px;border-radius:6px">` : ''}</td>
          <td><select class="take"><option value="">🖼 תמונה (סטילס)</option>${t.map((x) => `<option value="${x.i}" ${x.i === finS.take[f.id] ? 'selected' : ''}>${x.lipsync ? '🎤 ' : ''}${esc(all[x.engine]?.label || x.engine)} ${esc(x.resolution)} · ${new Date(x.createdAt).toLocaleTimeString('he-IL', { hour: '2-digit', minute: '2-digit' })}</option>`).join('')}</select></td>
        </tr>`;
      }).join('')}</table>
    </div>`;
  $('#s_aspect').onchange = (e) => { finS.aspect = e.target.value; };
  $('#s_res').onchange = (e) => { finS.resolution = e.target.value; };
  $('#autoAsm').onchange = (e) => save({ autoAssemble: e.target.checked });
  el.querySelectorAll('tr[data-id] .take').forEach((sel) => (sel.onchange = () => {
    finS.take[sel.closest('tr').dataset.id] = sel.value === '' ? null : Number(sel.value); render();
  }));
  $('#assembleSong').onclick = () => busy($('#assembleSong'), async () => {
    project = await api('POST', `/api/projects/${p.id}/assemble`, {
      items: p.frames.map((f) => ({ frameId: f.id, jobIndex: finS.take[f.id] })), aspect: finS.aspect, resolution: finS.resolution,
    });
    render();
  });
  bindFinish(el, p);
  pollFinal(p);
}

function renderFinal(el) {
  if (isSong()) return renderFinalSong(el);
  const p = project;
  initFinal(p);
  const ve = config.engines.video;
  const fr = (id) => p.frames.find((f) => f.id === id);
  const chosen = fin.order.filter((id) => fin.include[id]);
  const total = chosen.reduce((s, id) => s + (Number(fr(id).jobs[fin.take[id]]?.duration) || 0), 0)
    - (fin.transition === 'fade' ? Math.max(0, chosen.length - 1) * fin.fadeDuration : 0);
  const busyNow = p.final?.status === 'processing';
  const opt = (vals, cur) => vals.map((v) => `<option value="${v[0]}" ${String(v[0]) === String(cur) ? 'selected' : ''}>${v[1]}</option>`).join('');

  el.innerHTML = `
    ${config.keys.ffmpeg ? '' : `<div class="panel" style="border-color:var(--bad)">⚠️ ffmpeg לא מותקן במחשב. התקן אותו (Mac: <code>brew install ffmpeg</code> · Windows: <code>winget install ffmpeg</code>) והפעל מחדש את האפליקציה.</div>`}
    <div class="panel">
      <div class="toolbar">
        <label>יחס</label><select id="f_aspect">${opt([['9:16', '9:16'], ['16:9', '16:9'], ['1:1', '1:1']], fin.aspect)}</select>
        <label>רזולוציה</label><select id="f_res">${opt([['720p', '720p'], ['1080p', '1080p']], fin.resolution)}</select>
        <label>מעבר</label><select id="f_tr">${opt([['cut', 'חיתוך ישר'], ['fade', 'מעבר רך (crossfade)']], fin.transition)}</select>
        ${fin.transition === 'fade' ? `<label>משך מעבר</label><select id="f_fade">${opt([[0.3, '0.3 שנ׳'], [0.5, '0.5 שנ׳'], [0.8, '0.8 שנ׳'], [1, '1 שנ׳']], fin.fadeDuration)}</select>` : ''}
        <span style="flex:1"></span>
        <span class="badge">${chosen.length} קליפים · ~${Math.max(0, Math.round(total * 10) / 10)} שנ׳</span>
        <button id="assemble" class="primary" ${!config.keys.ffmpeg || !chosen.length || busyNow ? 'disabled' : ''}>🎬 חבר לסרטון אחד</button>
      </div>
      <small style="color:var(--muted)">החיבור נעשה אצלך במחשב (ffmpeg) ולא עולה קרדיטים. קליפים בלי סאונד מקבלים שקט, כך שהסרטון תמיד מסונכרן.</small>
    </div>

    ${finalStatusHtml(p)}
    ${finishPanelHtml(p)}

    <div class="panel">
      <h3>סדר הקליפים</h3>
      <table class="order">${fin.order.map((id, pos) => {
        const f = fr(id); const takes = doneTakes(f); const cur = f.jobs[fin.take[id]];
        return `<tr data-id="${id}" style="${fin.include[id] ? '' : 'opacity:.45'}">
          <td><input type="checkbox" class="inc" ${fin.include[id] ? 'checked' : ''}></td>
          <td><strong>${pos + 1}.</strong> פריים ${f.index + 1} · ${esc(f.scene || '')}</td>
          <td><video src="${esc(cur?.url)}" muted loop onmouseenter="this.play()" onmouseleave="this.pause()" style="height:70px;border-radius:6px;background:#000"></video></td>
          <td><select class="take">${takes.map((t) => `<option value="${t.i}" ${t.i === fin.take[id] ? 'selected' : ''}>${esc(ve[t.engine]?.label || t.engine)} ${esc(t.resolution)} · ${esc(t.duration)}שנ׳ · ${new Date(t.createdAt).toLocaleTimeString('he-IL', { hour: '2-digit', minute: '2-digit' })}</option>`).join('')}</select></td>
          <td style="white-space:nowrap"><button class="small up" ${pos ? '' : 'disabled'}>▲</button> <button class="small down" ${pos < fin.order.length - 1 ? '' : 'disabled'}>▼</button></td>
        </tr>`;
      }).join('')}</table>
      ${p.frames.some((f) => f.imageApproved && !doneTakes(f).length) ? `<small style="color:var(--warn)">יש פריימים מאושרים שעדיין אין להם קליפ מוכן — הם לא ייכללו.</small>` : ''}
    </div>`;

  const set = (k, v) => { fin[k] = v; render(); };
  $('#f_aspect').onchange = (e) => set('aspect', e.target.value);
  $('#f_res').onchange = (e) => set('resolution', e.target.value);
  $('#f_tr').onchange = (e) => set('transition', e.target.value);
  $('#f_fade') && ($('#f_fade').onchange = (e) => set('fadeDuration', Number(e.target.value)));
  el.querySelectorAll('table.order tr').forEach((tr) => {
    const id = tr.dataset.id, i = fin.order.indexOf(id);
    const swap = (j) => { [fin.order[i], fin.order[j]] = [fin.order[j], fin.order[i]]; render(); };
    tr.querySelector('.inc').onchange = (e) => { fin.include[id] = e.target.checked; render(); };
    tr.querySelector('.take').onchange = (e) => { fin.take[id] = Number(e.target.value); render(); };
    tr.querySelector('.up').onclick = () => swap(i - 1);
    tr.querySelector('.down').onclick = () => swap(i + 1);
  });
  $('#assemble').onclick = () => busy($('#assemble'), async () => {
    project = await api('POST', `/api/projects/${p.id}/assemble`, {
      items: chosen.map((id) => ({ frameId: id, jobIndex: fin.take[id] })),
      aspect: fin.aspect, resolution: fin.resolution, transition: fin.transition, fadeDuration: fin.fadeDuration,
    });
    render();
  });

  bindFinish(el, p);
  pollFinal(p);
}

init().catch((e) => toast(e.message, true));
