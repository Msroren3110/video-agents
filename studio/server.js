import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(fileURLToPath(import.meta.url)); // works with spaces/Hebrew in the folder name and on Windows
if (fs.existsSync(path.join(ROOT, '.env'))) process.loadEnvFile(path.join(ROOT, '.env'));

const store = await import('./lib/store.js');
const openai = await import('./lib/openai.js');
const hf = await import('./lib/higgsfield.js');
const assembler = await import('./lib/assemble.js');
const finisher = await import('./lib/finish.js');
const HAS_FFMPEG = assembler.ffmpegAvailable();
// ---------- connections (keys saved from the app, in data/settings.json; .env still works as a fallback) ----------
const SETTINGS_FILE = path.join(store.DATA_DIR, 'settings.json');
const SETTING_ENV = { openaiKey: 'OPENAI_API_KEY', openaiModel: 'OPENAI_MODEL', higgsfieldKey: 'HIGGSFIELD_API_KEY', higgsfieldSecret: 'HIGGSFIELD_API_SECRET', appPassword: 'APP_PASSWORD' };
const ENV_ORIGINAL = Object.fromEntries(Object.values(SETTING_ENV).map((v) => [v, process.env[v] || '']));
const readSettings = () => { try { return JSON.parse(fs.readFileSync(SETTINGS_FILE, 'utf8')); } catch { return {}; } };
function applySettings(st = readSettings()) {
  for (const [k, v] of Object.entries(SETTING_ENV)) {
    const val = st[k] || ENV_ORIGINAL[v];
    if (val) process.env[v] = val; else delete process.env[v];
  }
}
applySettings();
const mask = (v) => (v ? (v.length > 10 ? `${v.slice(0, 3)}…${v.slice(-4)}` : '••••') : '');

const ENGINES = JSON.parse(fs.readFileSync(path.join(ROOT, 'engines.json'), 'utf8'));
const PUBLIC_DIR = path.join(ROOT, 'public');

const err = (status, message) => Object.assign(new Error(message), { status });

// ---------- prompts ----------
const SCRIPT_SYSTEM = `You are a professional screenwriter for short videos, music videos and ads.
Write in the language the user writes in (usually Hebrew). Work with the user: ask a short question when something is missing,
and suggest a strong hook in the first 2 seconds. When you present a script, divide it into scenes with a heading for each scene,
a visual description, an action/movement, and voice-over/lyrics/on-screen text. Keep a clear, readable format.`;

const STORYBOARD_SYSTEM = `You are a storyboard artist and cinematographer. Turn the approved script into a list of frames (shots).
Return JSON only, in the form:
{"frames":[{"scene":"scene name","description":"short description in the script's language",
"image_prompt":"detailed English prompt for a single still image: subject, setting, lighting, lens, style, composition",
"motion_prompt":"English prompt for animating this frame: subject action and camera movement, concise",
"camera":"static|push in|pull out|pan left|pan right|tilt up|tilt down|orbit|handheld|crane up|dolly zoom",
"shot":"wide|medium|close-up|extreme close-up|over-the-shoulder|POV|aerial",
"duration":5,"voiceover":"text/lyrics for this shot, if any"}]}
Keep visual consistency (same characters, clothing, color palette) between frames by repeating the character and style descriptions in every image_prompt.`;

const SONG_SCRIPT_EXTRA = `This is a MUSIC VIDEO for a song. The user's character sings the song (lip-sync).
Build the script on the song's timeline: follow the lyrics and the song's energy, change shots on phrase boundaries,
mix performance shots (the character singing to camera, face and mouth clearly visible) with story/b-roll shots.
For every scene write the time range (e.g. 0:04-0:09) and the lyric line it covers.`;

const SONG_STORYBOARD_SYSTEM = `You are a music-video director and storyboard artist. Turn the approved script into frames on the song timeline.
Return JSON only:
{"frames":[{"scene":"scene name","description":"short description in the script's language",
"duration":4,
"lipsync":true,
"has_character":true,
"image_prompt":"detailed English prompt for a single still image",
"motion_prompt":"English prompt for the movement in this shot, concise",
"camera":"static|push in|pull out|pan left|pan right|tilt up|tilt down|orbit|handheld|crane up|dolly zoom",
"shot":"wide|medium|close-up|extreme close-up|over-the-shoulder|POV|aerial"}]}
Rules:
- "duration" is a WHOLE number of seconds between 3 and 10. The durations MUST add up exactly to the total given by the user.
- Cut on lyric phrase boundaries using the timestamps given.
- "lipsync": true when the character is singing on camera in this shot. For these shots the image_prompt must show the character's face
  clearly from the front or 3/4, mouth visible and slightly open as if singing, medium shot or close-up, nothing covering the mouth.
- "lipsync": false for b-roll / story shots and for instrumental parts.
- "has_character": whether the character appears in the shot.
- Describe the character identically in every image_prompt where it appears (face, hair, outfit), and keep one consistent style and palette.`;

// ---------- helpers ----------
async function readRaw(req, limit = 200 * 1024 * 1024) {
  const chunks = []; let size = 0;
  for await (const c of req) { size += c.length; if (size > limit) throw err(413, 'File too large'); chunks.push(c); }
  return Buffer.concat(chunks);
}

async function readBody(req) {
  const buf = await readRaw(req, 5 * 1024 * 1024);
  if (!buf.length) return {};
  try { return JSON.parse(buf.toString('utf8')); } catch { throw err(400, 'Invalid JSON'); }
}

function send(res, status, data) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(data));
}

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.mp4': 'video/mp4', '.svg': 'image/svg+xml',
  '.srt': 'application/x-subrip; charset=utf-8', '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.m4a': 'audio/mp4', '.aac': 'audio/aac', '.ogg': 'audio/ogg', '.flac': 'audio/flac' };
function serveFile(req, res, dir, rel) {
  const p = path.normalize(path.join(dir, decodeURIComponent(rel)));
  if (!p.startsWith(dir) || !fs.existsSync(p) || fs.statSync(p).isDirectory()) return false;
  const size = fs.statSync(p).size;
  const type = MIME[path.extname(p).toLowerCase()] || 'application/octet-stream';
  const m = /bytes=(\d*)-(\d*)/.exec(req.headers.range || '');
  if (m && (m[1] || m[2])) { // partial content so the player can seek
    const start = m[1] ? Number(m[1]) : Math.max(0, size - Number(m[2]));
    const end = m[1] && m[2] ? Math.min(Number(m[2]), size - 1) : size - 1;
    if (start >= size || start > end) { res.writeHead(416, { 'Content-Range': `bytes */${size}` }); res.end(); return true; }
    res.writeHead(206, { 'Content-Type': type, 'Content-Range': `bytes ${start}-${end}/${size}`, 'Accept-Ranges': 'bytes', 'Content-Length': end - start + 1 });
    fs.createReadStream(p, { start, end }).pipe(res);
    return true;
  }
  res.writeHead(200, { 'Content-Type': type, 'Content-Length': size, 'Accept-Ranges': 'bytes' });
  fs.createReadStream(p).pipe(res);
  return true;
}
const mediaFile = (url) => path.join(store.MEDIA_DIR, path.basename(url));

function checkAuth(req) {
  const pass = process.env.APP_PASSWORD;
  if (!pass) return true;
  const h = req.headers.authorization || '';
  if (!h.startsWith('Basic ')) return false;
  const given = Buffer.from(h.slice(6), 'base64').toString().split(':').slice(1).join(':');
  const a = Buffer.from(given), b = Buffer.from(pass);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

/** Upload the frame image to Higgsfield once (cached on the frame) and return its URL */
async function higgsfieldImageUrl(frame) {
  const img = frame.image;
  if (!img) throw err(400, `Frame ${frame.index + 1} has no image`);
  if (img.hfUrl) return img.hfUrl;
  let buf;
  if (img.localPath) buf = fs.readFileSync(path.join(store.MEDIA_DIR, path.basename(img.localPath)));
  else {
    const r = await fetch(img.remoteUrl);
    if (!r.ok) throw err(502, `Could not download the image for frame ${frame.index + 1}`);
    buf = Buffer.from(await r.arrayBuffer());
  }
  img.hfUrl = await hf.upload(buf, 'image/png');
  return img.hfUrl;
}

/** Song timeline: whole-second durations that add up to the song section, start times, lyrics per frame */
function fitDurations(frames, total, min = 2, max = 15) {
  total = Math.ceil(total);
  frames.forEach((f) => (f.duration = Math.min(max, Math.max(min, Math.round(Number(f.duration) || 4)))));
  let diff = total - frames.reduce((s, f) => s + f.duration, 0);
  for (let guard = 0; diff !== 0 && guard < 10000; guard++) {
    const cands = frames.filter((f) => (diff > 0 ? f.duration < max : f.duration > min));
    if (!cands.length) break;
    const f = cands.sort((a, b) => (diff > 0 ? a.duration - b.duration : b.duration - a.duration))[0];
    f.duration += diff > 0 ? 1 : -1; diff += diff > 0 ? -1 : 1;
  }
}

function recalcTimeline(p) {
  if (p.mode !== 'song') return;
  let t = 0;
  for (const f of p.frames) {
    f.start = t;
    const end = t + Number(f.duration || 0);
    f.lyrics = (p.song?.lyrics || []).filter((l) => l.end > t + 0.05 && l.start < end - 0.05).map((l) => l.text).join(' / ');
    t = end;
  }
}

const lyricsTimeline = (p) => (p.song?.lyrics || []).map((l) => `[${l.start.toFixed(1)}-${l.end.toFixed(1)}] ${l.text}`).join('\n');

/** Fill a request template from engines.json: "{x}" alone keeps the value's type, otherwise string substitution */
function fillTemplate(tpl, vars) {
  if (typeof tpl === 'string') {
    const whole = /^\{(\w+)\}$/.exec(tpl);
    if (whole) return vars[whole[1]];
    return tpl.replace(/\{(\w+)\}/g, (_, k) => vars[k] ?? '');
  }
  if (Array.isArray(tpl)) return tpl.map((x) => fillTemplate(x, vars));
  if (tpl && typeof tpl === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(tpl)) { const val = fillTemplate(v, vars); if (val !== undefined && val !== '') out[k] = val; }
    return out;
  }
  return tpl;
}
const DEFAULT_VIDEO_BODY = { image_url: '{image}', prompt: '{prompt}', duration: '{duration}', resolution: '{resolution}' };

/** The exact piece of the song for a lip-sync frame, uploaded to Higgsfield (cached per start/duration) */
async function higgsfieldAudioUrl(p, f) {
  const d = Number(f.duration);
  if (f.audio?.hfUrl && f.audio.start === f.start && f.audio.duration === d && f.audio.segment === p.song.segment) return f.audio.hfUrl;
  const piece = await assembler.cutAudio(mediaFile(p.song.segment), f.start, d, 'mp3');
  const hfUrl = await hf.upload(fs.readFileSync(piece.file), 'audio/mpeg');
  f.audio = { start: f.start, duration: d, segment: p.song.segment, localPath: piece.url, hfUrl };
  return hfUrl;
}

const languageCode = (lang = '') => (/עברית|hebrew|^he/i.test(lang) ? 'he' : /english|אנגלית|^en/i.test(lang) ? 'en' : undefined);

const findFrame = (p, fid) => {
  const f = p.frames.find((x) => x.id === fid);
  if (!f) throw err(404, 'Frame not found');
  return f;
};

// ---------- routes ----------
const routes = [];
const route = (method, pattern, handler, opts = {}) => routes.push({ method, re: new RegExp('^' + pattern.replace(/:(\w+)/g, '(?<$1>[^/]+)') + '$'), handler, ...opts });

route('GET', '/api/config', () => ({
  engines: ENGINES,
  keys: {
    openai: !!process.env.OPENAI_API_KEY,
    higgsfield: !!(process.env.HIGGSFIELD_API_KEY && process.env.HIGGSFIELD_API_SECRET),
    ffmpeg: HAS_FFMPEG,
    tests: readSettings().tests || {},
  },
}));

route('GET', '/api/settings', () => {
  const st = readSettings();
  const info = (k) => ({ set: !!process.env[SETTING_ENV[k]], masked: mask(process.env[SETTING_ENV[k]]), source: st[k] ? 'app' : ENV_ORIGINAL[SETTING_ENV[k]] ? 'env' : null });
  return {
    openaiKey: info('openaiKey'), higgsfieldKey: info('higgsfieldKey'), higgsfieldSecret: info('higgsfieldSecret'),
    appPassword: { set: !!process.env.APP_PASSWORD, source: st.appPassword ? 'app' : ENV_ORIGINAL.APP_PASSWORD ? 'env' : null },
    openaiModel: process.env.OPENAI_MODEL || 'gpt-4o',
    tests: st.tests || {},
  };
});

// value undefined = keep, '' = remove (falls back to .env if it has one)
route('PUT', '/api/settings', (_p, body) => {
  const st = readSettings();
  for (const k of Object.keys(SETTING_ENV)) {
    if (body[k] === undefined) continue;
    const v = String(body[k]).trim();
    if (/\s/.test(v)) throw err(400, 'A key cannot contain spaces - check that you pasted only the key');
    if (v) st[k] = v; else delete st[k];
    if (k !== 'appPassword') delete st.tests?.[k.startsWith('openai') ? 'openai' : 'higgsfield'];
  }
  fs.writeFileSync(SETTINGS_FILE, JSON.stringify(st, null, 2), { mode: 0o600 });
  applySettings(st);
  return { ok: true };
});

route('POST', '/api/settings/test', async (_p, { service }) => {
  const st = readSettings();
  let result;
  try {
    if (service === 'openai') result = await openai.testAuth();
    else if (service === 'higgsfield') { await hf.testAuth(); result = { ok: true }; }
    else throw err(400, 'Unknown service');
  } catch (e) { result = { ok: false, error: e.message }; }
  st.tests = { ...(st.tests || {}), [service]: { ...result, at: new Date().toISOString() } };
  fs.writeFileSync(SETTINGS_FILE, JSON.stringify(st, null, 2), { mode: 0o600 });
  return result;
});

route('GET', '/api/projects', () => store.listProjects());
route('POST', '/api/projects', async (_p, body) => store.createProject(body.title, body.mode));
route('GET', '/api/projects/:id', ({ id }) => store.getProject(id));

// Save manual edits: title, brief, script text, frame fields
route('PUT', '/api/projects/:id', ({ id }, body) => {
  const p = store.getProject(id);
  if (body.title !== undefined) p.title = body.title;
  if (body.brief) p.brief = { ...p.brief, ...body.brief };
  if (body.script?.text !== undefined && body.script.text !== p.script.text) {
    p.script.text = body.script.text;
    p.script.approved = false; // an edit cancels the approval
  }
  if (Array.isArray(body.frames)) {
    const editable = ['description', 'image_prompt', 'motion_prompt', 'camera', 'shot', 'duration', 'voiceover', 'render', 'lipsync', 'has_character'];
    for (const upd of body.frames) {
      const f = p.frames.find((x) => x.id === upd.id);
      if (!f) continue;
      for (const k of editable) if (upd[k] !== undefined) f[k] = upd[k];
      if (p.mode === 'song' && upd.duration !== undefined) f.duration = Math.max(1, Math.round(Number(upd.duration) || 1));
    }
  }
  if (body.autoAssemble !== undefined) p.autoAssemble = !!body.autoAssemble;
  if (body.finish) {
    const f = finishDefaults(p), b = body.finish;
    const num = (v, lo, hi, d) => (v === undefined ? d : Math.min(hi, Math.max(lo, Number(v) || 0)));
    const pick = (v, list, d) => (list.includes(v) ? v : d);
    p.finish = {
      clipVolume: num(b.clipVolume, 0, 2, f.clipVolume),
      music: { ...f.music, ...(b.music && {
        enabled: b.music.enabled ?? f.music.enabled,
        volume: num(b.music.volume, 0, 2, f.music.volume), start: num(b.music.start, 0, 36000, f.music.start),
        fadeIn: num(b.music.fadeIn, 0, 10, f.music.fadeIn), fadeOut: num(b.music.fadeOut, 0, 10, f.music.fadeOut), duck: b.music.duck ?? f.music.duck,
      }) },
      subtitles: { ...f.subtitles, ...(b.subtitles && {
        enabled: b.subtitles.enabled ?? f.subtitles.enabled,
        burn: b.subtitles.burn ?? f.subtitles.burn,
        font: String(b.subtitles.font ?? f.subtitles.font).replace(/[,\n]/g, '').slice(0, 40) || 'Arial',
        size: pick(b.subtitles.size ?? f.subtitles.size, ['s', 'm', 'l'], 'm'),
        style: pick(b.subtitles.style ?? f.subtitles.style, ['outline', 'yellow', 'box'], 'outline'),
        position: pick(b.subtitles.position ?? f.subtitles.position, ['bottom', 'middle', 'top'], 'bottom'),
        lines: Array.isArray(b.subtitles.lines) ? finisher.normalizeLines(b.subtitles.lines) : f.subtitles.lines,
      }) },
    };
  }
  if (body.character?.description !== undefined) p.character = { ...(p.character || {}), description: body.character.description };
  if (Array.isArray(body.song?.lyrics) && p.song) {
    p.song.lyrics = body.song.lyrics
      .map((l) => ({ start: Number(l.start) || 0, end: Number(l.end) || 0, text: String(l.text || '').trim() }))
      .filter((l) => l.text).sort((a, b) => a.start - b.start);
  }
  recalcTimeline(p);
  return store.saveProject(p);
});

// ----- Song (music video) -----
// Upload: raw bytes in the body, file name in ?name=
route('POST', '/api/projects/:id/upload/:kind', async ({ id, kind }, buf, url) => {
  const p = store.getProject(id);
  const name = url.searchParams.get('name') || 'file';
  const ext = path.extname(name).slice(1).toLowerCase();
  if (!buf.length) throw err(400, 'Empty file');
  if (kind === 'song') {
    if (!['mp3', 'wav', 'm4a', 'aac', 'ogg', 'flac'].includes(ext)) throw err(400, 'Unsupported audio file (mp3, wav, m4a, aac, ogg, flac)');
    if (!HAS_FFMPEG) throw err(400, 'ffmpeg is required to work with songs');
    const original = store.saveMedia(buf, ext);
    const { duration } = await assembler.probe(mediaFile(original));
    if (!duration) throw err(400, 'Could not read the audio file');
    p.song = { original, name, duration, start: 0, end: duration, segment: null, segmentDuration: 0, lyrics: [] };
    p.mode = 'song';
  } else if (kind === 'music') {
    if (!['mp3', 'wav', 'm4a', 'aac', 'ogg', 'flac'].includes(ext)) throw err(400, 'Unsupported audio file (mp3, wav, m4a, aac, ogg, flac)');
    const file = store.saveMedia(buf, ext);
    const { duration } = await assembler.probe(mediaFile(file));
    if (!duration) throw err(400, 'Could not read the audio file');
    const f = finishDefaults(p);
    p.finish = { ...f, music: { ...f.music, enabled: true, file, name, duration } };
  } else if (kind === 'character') {
    if (!['png', 'jpg', 'jpeg', 'webp'].includes(ext)) throw err(400, 'Unsupported image (png, jpg, webp)');
    p.character = { ...(p.character || {}), image: store.saveMedia(buf, ext) };
  } else throw err(400, 'Unknown upload type');
  return store.saveProject(p);
}, { raw: true });

route('DELETE', '/api/projects/:id/character/image', ({ id }) => {
  const p = store.getProject(id);
  if (p.character) delete p.character.image;
  return store.saveProject(p);
});

async function transcribeSong(p) {
  const small = await assembler.cutAudio(mediaFile(p.song.segment), 0, p.song.segmentDuration, 'mp3-small');
  try {
    p.song.lyrics = await openai.transcribe(fs.readFileSync(small.file), { language: languageCode(p.brief.language) });
  } finally { fs.rmSync(small.file, { force: true }); }
  p.song.transcribedAt = new Date().toISOString();
}

// Choose the part of the song (or all of it). Cuts it, and transcribes the lyrics with timestamps.
route('POST', '/api/projects/:id/song/segment', async ({ id }, { start = 0, end, transcribe = true }) => {
  const p = store.getProject(id);
  if (!p.song) throw err(400, 'Upload a song first');
  start = Math.max(0, Number(start) || 0);
  end = Math.min(p.song.duration, Number(end) || p.song.duration);
  if (end - start < 3) throw err(400, 'The section must be at least 3 seconds long');
  const seg = await assembler.cutAudio(mediaFile(p.song.original), start, end - start, 'wav');
  Object.assign(p.song, { start, end, segment: seg.url, segmentDuration: Math.round((end - start) * 100) / 100, lyrics: [] });
  p.brief.length = `${Math.round(end - start)} seconds (song section)`;
  // a new section invalidates the old timeline
  for (const f of p.frames) delete f.audio;
  if (transcribe && process.env.OPENAI_API_KEY) await transcribeSong(p);
  recalcTimeline(p);
  return store.saveProject(p);
});

route('POST', '/api/projects/:id/song/transcribe', async ({ id }) => {
  const p = store.getProject(id);
  if (!p.song?.segment) throw err(400, 'Choose a song section first');
  await transcribeSong(p);
  recalcTimeline(p);
  return store.saveProject(p);
});

// Stage 1: write the script together with GPT
route('POST', '/api/projects/:id/chat', async ({ id }, { message }) => {
  const p = store.getProject(id);
  if (!message) throw err(400, 'Empty message');
  const b = p.brief;
  const brief = `Project details: format ${b.format}, length ${b.length}, language ${b.language}${b.style ? `, style ${b.style}` : ''}.`
    + (p.mode === 'song' && p.song?.segment ? `\n\nSONG: "${p.song.name}", section length ${p.song.segmentDuration} seconds.\nLyrics with timestamps (seconds from the start of the section):\n${lyricsTimeline(p) || '(no lyrics yet)'}` : '')
    + (p.character?.description ? `\n\nThe main character (who sings): ${p.character.description}` : '')
    + (p.script.text ? `\n\nCurrent script (the user may have edited it):\n${p.script.text}` : '');
  p.chat.push({ role: 'user', content: message });
  const reply = await openai.chat([
    { role: 'system', content: SCRIPT_SYSTEM + (p.mode === 'song' ? '\n\n' + SONG_SCRIPT_EXTRA : '') + '\n\n' + brief },
    ...p.chat.slice(-20),
  ]);
  p.chat.push({ role: 'assistant', content: reply });
  return store.saveProject(p);
});

route('POST', '/api/projects/:id/script/approve', ({ id }, { text }) => {
  const p = store.getProject(id);
  if (text !== undefined) p.script.text = text;
  if (!p.script.text.trim()) throw err(400, 'The script is empty');
  p.script.approved = true;
  p.stage = 'storyboard';
  return store.saveProject(p);
});

route('POST', '/api/projects/:id/script/unapprove', ({ id }) => {
  const p = store.getProject(id);
  p.script.approved = false;
  p.stage = 'script';
  return store.saveProject(p);
});

// Stage 2: break into frames
route('POST', '/api/projects/:id/storyboard', async ({ id }) => {
  const p = store.getProject(id);
  if (!p.script.approved) throw err(400, 'Approve the script first');
  const song = p.mode === 'song';
  if (song && !p.song?.segment) throw err(400, 'Choose a song section first');
  const total = song ? Math.ceil(p.song.segmentDuration) : null;
  const out = JSON.parse(await openai.chat(song ? [
    { role: 'system', content: SONG_STORYBOARD_SYSTEM },
    { role: 'user', content: `Format: ${p.brief.format}. Style: ${p.brief.style || 'free'}.\nTOTAL duration (the frame durations must add up to exactly this): ${total} seconds.`
      + `\nCharacter: ${p.character?.description || 'as described in the script'}\n\nLyrics timeline (seconds):\n${lyricsTimeline(p) || '(instrumental / no lyrics)'}\n\nScript:\n${p.script.text}` },
  ] : [
    { role: 'system', content: STORYBOARD_SYSTEM },
    { role: 'user', content: `Format: ${p.brief.format}. Length: ${p.brief.length}. Style: ${p.brief.style || 'free'}.\n\nScript:\n${p.script.text}` },
  ], { json: true }));
  p.frames = (out.frames || []).map((f, i) => ({
    id: store.newId(), index: i, ...f,
    duration: Number(f.duration) || 5,
    lipsync: song ? !!f.lipsync : false,
    has_character: f.has_character !== false,
    image: null, imageApproved: false,
    render: null, // { engine, resolution, duration }
    jobs: [],
  }));
  if (!p.frames.length) throw err(502, 'GPT returned no frames - try again');
  if (song) { fitDurations(p.frames, total, 2, 15); recalcTimeline(p); }
  p.stage = 'storyboard';
  return store.saveProject(p);
});

// Generate an image for one frame - always through GPT (OpenAI)
route('POST', '/api/projects/:id/frames/:fid/image', async ({ id, fid }, { aspect = '9:16', quality = 'medium' }) => {
  const p = store.getProject(id);
  const f = findFrame(p, fid);
  const eng = ENGINES.image;
  const opts = { size: eng.aspect_ratios[aspect] || '1024x1024', quality, model: eng.model };
  const ref = p.character?.image && f.has_character !== false ? p.character.image : null;
  const r = ref
    ? await openai.imageWithReference(
      `The attached image is the reference for the main character: keep the same face, hair, body and outfit exactly. Create a NEW image for this shot:\n${f.image_prompt}`
        + (f.lipsync ? '\nThe character is singing: face clearly visible, mouth visible and slightly open, nothing covering the mouth.' : ''),
      [{ buffer: fs.readFileSync(mediaFile(ref)), type: MIME[path.extname(ref).toLowerCase()] || 'image/png', name: path.basename(ref) }], opts)
    : await openai.image(f.image_prompt, opts);
  const image = r.buffer ? { localPath: store.saveMedia(r.buffer, 'png') } : { remoteUrl: r.url };
  f.image = { ...image, engine: 'gpt', aspect, createdAt: new Date().toISOString() };
  f.imageApproved = false;
  return store.saveProject(p);
});

route('POST', '/api/projects/:id/frames/:fid/approve', ({ id, fid }, { approved = true }) => {
  const p = store.getProject(id);
  const f = findFrame(p, fid);
  if (approved && !f.image) throw err(400, 'No image to approve');
  f.imageApproved = !!approved;
  if (p.frames.length && p.frames.every((x) => x.imageApproved)) p.stage = 'render';
  return store.saveProject(p);
});

route('DELETE', '/api/projects/:id/frames/:fid', ({ id, fid }) => {
  const p = store.getProject(id);
  p.frames = p.frames.filter((x) => x.id !== fid).map((f, i) => ({ ...f, index: i }));
  recalcTimeline(p);
  return store.saveProject(p);
});

// Stage 3: send to render - only with explicit approval
route('POST', '/api/projects/:id/render', async ({ id }, { frameIds, confirm }) => {
  if (confirm !== true) throw err(400, 'Explicit approval is required before rendering');
  const p = store.getProject(id);
  const targets = p.frames.filter((f) => frameIds?.includes(f.id));
  if (!targets.length) throw err(400, 'No frames selected');
  const engineFor = (f) => (f.lipsync ? ENGINES.lipsync : ENGINES.video)?.[f.render?.engine];
  for (const f of targets) {
    if (!f.imageApproved) throw err(400, `Frame ${f.index + 1} has not been approved`);
    const eng = engineFor(f);
    if (!eng) throw err(400, `Frame ${f.index + 1}: no ${f.lipsync ? 'lip-sync' : 'render'} engine selected`);
    if (!eng.resolutions.includes(f.render.resolution)) throw err(400, `Frame ${f.index + 1}: resolution not supported by ${eng.label}`);
    if (f.lipsync) {
      if (!p.song?.segment) throw err(400, 'Lip-sync needs a song section');
      if (f.duration < eng.min || f.duration > eng.max) throw err(400, `Frame ${f.index + 1}: ${eng.label} supports ${eng.min}-${eng.max} seconds (frame is ${f.duration})`);
    }
  }
  const results = [];
  for (const f of targets) {
    const eng = engineFor(f);
    let body;
    try {
      const vars = {
        image: await higgsfieldImageUrl(f), // uploaded to Higgsfield automatically
        audio: f.lipsync ? await higgsfieldAudioUrl(p, f) : undefined, // exact piece of the song for this frame
        prompt: [f.motion_prompt, f.camera && f.camera !== 'static' ? `Camera: ${f.camera}.` : '',
          f.lipsync ? 'The character sings the lyrics with precise lip-sync to the audio, natural expressive singing.' : ''].filter(Boolean).join(' '),
        duration: f.lipsync ? Number(f.duration) : Number(f.render.duration) || eng.durations[0],
        resolution: f.render.resolution,
        aspect: f.image?.aspect,
      };
      body = fillTemplate(eng.body || DEFAULT_VIDEO_BODY, vars);
      const sub = await hf.submit(eng.path, body);
      f.jobs.push({ requestId: sub.requestId, statusUrl: sub.statusUrl, engine: f.render.engine, lipsync: !!f.lipsync, resolution: vars.resolution, duration: vars.duration, status: 'queued', url: null, createdAt: new Date().toISOString() });
      results.push({ frame: f.index + 1, ok: true });
    } catch (e) {
      f.jobs.push({ engine: f.render.engine, status: 'failed', error: e.message, createdAt: new Date().toISOString() });
      results.push({ frame: f.index + 1, ok: false, error: e.message });
    }
  }
  store.saveProject(p);
  return { project: p, results };
});

// Refresh render statuses
route('POST', '/api/projects/:id/render/refresh', async ({ id }) => {
  const p = store.getProject(id);
  for (const f of p.frames) for (const j of f.jobs) {
    if (!j.requestId || j.status === 'completed' || j.status === 'failed') continue;
    try {
      const st = await hf.status(j.requestId, j.statusUrl);
      j.status = st.status; j.rawStatus = st.rawStatus;
      if (st.url) j.url = st.url;
    } catch (e) { j.lastError = e.message; }
  }
  store.saveProject(p);
  // Music video: when every frame has a finished clip, join everything to the song automatically
  if (p.mode === 'song' && p.autoAssemble !== false && HAS_FFMPEG && p.song?.segment && p.final?.status !== 'processing' && p.frames.length
    && p.frames.every((f) => f.jobs.some((j) => j.status === 'completed' && j.url))) {
    const items = p.frames.map((f) => ({ frameId: f.id, jobIndex: f.jobs.map((j, i) => [j, i]).filter(([j]) => j.status === 'completed' && j.url).pop()[1] }));
    const sig = items.map((x) => `${x.frameId}:${x.jobIndex}:${findFrame(p, x.frameId).duration}`).join('|') + '|' + p.song.segment;
    if (p.final?.autoSig !== sig) {
      try {
        startAssemble(p, { items, aspect: p.final?.settings?.aspect || p.frames[0].image?.aspect || '9:16', resolution: p.final?.settings?.resolution || '1080p' });
        p.final.autoSig = sig;
        store.saveProject(p);
      } catch (e) { console.error('auto-assemble:', e.message); }
    }
  }
  return p;
});

// Stage 4: join the clips into one video (local ffmpeg, no credits)
// items: [{ frameId, jobIndex }] in the order they should appear
// Song projects: items = every frame in timeline order, jobIndex null = use the still image; the song is the soundtrack.
function startAssemble(p, { items, aspect = '9:16', resolution = '1080p', transition = 'cut', fadeDuration = 0.5 }) {
  if (!HAS_FFMPEG) throw err(400, 'ffmpeg is not installed on this computer');
  if (p.final?.status === 'processing') throw err(409, 'A video is already being joined - wait for it to finish');
  if (!Array.isArray(items) || !items.length) throw err(400, 'No clips selected');
  if (!assembler.SIZES[aspect]?.[resolution]) throw err(400, 'Unsupported aspect ratio or resolution');
  const song = p.mode === 'song' && p.song?.segment;
  const clips = items.map(({ frameId, jobIndex }) => {
    const f = findFrame(p, frameId);
    if (song && (jobIndex === null || jobIndex === undefined)) {
      const img = f.image?.localPath || f.image?.remoteUrl;
      if (!img) throw err(400, `Frame ${f.index + 1} has no clip and no image`);
      return { image: img, duration: f.duration };
    }
    const j = f.jobs[jobIndex];
    if (!j || j.status !== 'completed' || !j.url) throw err(400, `Frame ${f.index + 1}: the selected take has not finished rendering`);
    return song ? { url: j.url, duration: f.duration } : j.url;
  });
  const settings = song ? { aspect, resolution, transition: 'cut', items, song: true } : { aspect, resolution, transition, fadeDuration, items };
  p.final = { ...(p.final || {}), status: 'processing', settings, startedAt: new Date().toISOString(), error: null, history: p.final?.history || [] };
  store.saveProject(p);
  const id = p.id;

  (song ? assembler.assembleToSong(clips, mediaFile(p.song.segment), settings) : assembler.assemble(clips, settings)).then((out) => {
    const q = store.getProject(id);
    q.final = { ...q.final, status: 'done', ...out, finishedAt: new Date().toISOString(), error: null };
    q.final.history = [{ url: out.url, duration: out.duration, settings, createdAt: q.final.finishedAt }, ...(q.final.history || [])].slice(0, 10);
    store.saveProject(q);
  }).catch((e) => {
    console.error('assemble:', e.message);
    const q = store.getProject(id);
    q.final = { ...q.final, status: 'failed', error: e.message };
    store.saveProject(q);
  });
  return p;
}

route('POST', '/api/projects/:id/assemble', ({ id }, body) => startAssemble(store.getProject(id), body));

// ---------- finishing: background music + Hebrew subtitles (optional, on top of the final video) ----------
function finishDefaults(p) {
  const f = p.finish || {};
  return {
    clipVolume: f.clipVolume ?? 1,
    music: { enabled: false, file: null, name: '', duration: 0, volume: p.mode === 'song' ? 0.15 : 0.3, start: 0, fadeIn: 1, fadeOut: 2, duck: true, ...(f.music || {}) },
    subtitles: { enabled: false, lines: [], burn: true, font: 'Arial', size: 'm', style: 'outline', position: 'bottom', ...(f.subtitles || {}) },
  };
}

// Fill the subtitle lines from a source; the user can edit them afterwards
route('POST', '/api/projects/:id/subtitles/generate', async ({ id }, { source }) => {
  const p = store.getProject(id);
  if (p.final?.status !== 'done') throw err(400, 'Create the final video first');
  let lines = [];
  if (source === 'lyrics') {
    if (p.mode !== 'song' || !p.song?.lyrics?.length) throw err(400, 'This project has no song lyrics');
    lines = p.song.lyrics.map((l) => ({ ...l }));
  } else if (source === 'storyboard') {
    let tl = p.final.timeline;
    if (!tl) { // older videos: rebuild the timeline from the frames / takes
      let t = 0;
      tl = (p.final.settings?.items || []).map((it) => {
        const f = p.frames.find((x) => x.id === it.frameId);
        const d = p.mode === 'song' ? Number(f?.duration) || 0 : Number(f?.jobs?.[it.jobIndex]?.duration) || 0;
        const seg = { start: t, end: t + d }; t += d - (p.final.settings?.transition === 'fade' ? Number(p.final.settings.fadeDuration) || 0 : 0); return seg;
      });
    }
    (p.final.settings?.items || []).forEach((it, i) => {
      const f = p.frames.find((x) => x.id === it.frameId);
      const text = f?.voiceover || (p.mode === 'song' ? f?.lyrics?.replace(/ \/ /g, ' ') : '');
      if (f && tl[i] && text) lines.push(...finisher.splitToLines(text, tl[i].start, tl[i].end));
    });
    if (!lines.length) throw err(400, 'The storyboard frames have no text (voice-over / lyrics) to use');
  } else if (source === 'transcribe') {
    const small = await assembler.cutAudio(mediaFile(p.final.url), 0, p.final.duration, 'mp3-small');
    try { lines = await openai.transcribe(fs.readFileSync(small.file), { language: languageCode(p.brief.language) }); } finally { fs.rmSync(small.file, { force: true }); }
    if (!lines.length) throw err(400, 'No speech or singing was found in the video');
  } else throw err(400, 'Unknown source');
  const f = finishDefaults(p);
  p.finish = { ...f, subtitles: { ...f.subtitles, enabled: true, lines: finisher.normalizeLines(lines, p.final.duration) } };
  return store.saveProject(p);
});

route('POST', '/api/projects/:id/finish', ({ id }) => {
  if (!HAS_FFMPEG) throw err(400, 'ffmpeg is not installed on this computer');
  const p = store.getProject(id);
  if (p.final?.status !== 'done') throw err(400, 'Create the final video first');
  if (p.finished?.status === 'processing') throw err(409, 'Already working on it - wait for it to finish');
  const f = finishDefaults(p);
  const music = f.music.enabled && f.music.file ? { ...f.music, file: mediaFile(f.music.file) } : null;
  const subtitles = f.subtitles.enabled ? f.subtitles : null;
  if (subtitles && !subtitles.lines.length) throw err(400, 'There are no subtitle lines - generate or type them first');
  if (!music && !subtitles && f.clipVolume === 1) throw err(400, 'Choose music and/or subtitles first');
  const base = p.final.url;
  p.finished = { status: 'processing', base, startedAt: new Date().toISOString(), history: p.finished?.history || [] };
  store.saveProject(p);
  finisher.finish(mediaFile(base), { music, subtitles, clipVolume: f.clipVolume }).then((out) => {
    const q = store.getProject(id);
    q.finished = { ...q.finished, status: 'done', ...out, error: null, finishedAt: new Date().toISOString(),
      summary: { music: music ? f.music.name : null, subtitles: subtitles ? (subtitles.burn ? 'burned' : 'srt') : null } };
    q.finished.history = [{ url: out.url, srt: out.srt, createdAt: q.finished.finishedAt, summary: q.finished.summary }, ...(q.finished.history || [])].slice(0, 10);
    store.saveProject(q);
  }).catch((e) => {
    console.error('finish:', e.message);
    const q = store.getProject(id);
    q.finished = { ...q.finished, status: 'failed', error: e.message };
    store.saveProject(q);
  });
  return p;
});

// Jobs that were running when the app was closed can't finish - unlock them so they can be started again
for (const { id } of store.listProjects()) {
  const p = store.getProject(id);
  let changed = false;
  for (const k of ['final', 'finished']) {
    if (p[k]?.status === 'processing') { p[k] = { ...p[k], status: 'failed', error: 'Interrupted - the app was closed while this was running. Start it again.' }; changed = true; }
  }
  if (changed) store.saveProject(p);
}

// ---------- server ----------
const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://x');
    if (!checkAuth(req)) {
      res.writeHead(401, { 'WWW-Authenticate': 'Basic realm="Studio"' });
      return res.end('Authentication required');
    }
    if (url.pathname.startsWith('/api/')) {
      for (const r of routes) {
        const m = r.method === req.method && url.pathname.match(r.re);
        if (m) {
          const body = r.raw ? await readRaw(req) : ['POST', 'PUT'].includes(req.method) ? await readBody(req) : {};
          return send(res, 200, await r.handler(m.groups || {}, body, url));
        }
      }
      return send(res, 404, { error: 'Not found' });
    }
    if (url.pathname.startsWith('/media/') && serveFile(req, res, store.MEDIA_DIR, url.pathname.slice(7))) return;
    if (serveFile(req, res, PUBLIC_DIR, url.pathname === '/' ? 'index.html' : url.pathname)) return;
    res.writeHead(404).end('Not found');
  } catch (e) {
    if (!e.status || e.status >= 500) console.error(e);
    send(res, e.status || 500, { error: e.message });
  }
});

const port = Number(process.env.PORT) || 3000;
server.listen(port, () => console.log(`🎬 Studio running at http://localhost:${port}`));
