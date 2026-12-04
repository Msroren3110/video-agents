import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const ROOT = path.dirname(new URL(import.meta.url).pathname);
if (fs.existsSync(path.join(ROOT, '.env'))) process.loadEnvFile(path.join(ROOT, '.env'));

const store = await import('./lib/store.js');
const openai = await import('./lib/openai.js');
const hf = await import('./lib/higgsfield.js');
const assembler = await import('./lib/assemble.js');
const HAS_FFMPEG = assembler.ffmpegAvailable();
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

// ---------- helpers ----------
async function readBody(req) {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  if (!chunks.length) return {};
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { throw err(400, 'Invalid JSON'); }
}

function send(res, status, data) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(data));
}

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.mp4': 'video/mp4', '.svg': 'image/svg+xml' };
function serveFile(res, dir, rel) {
  const p = path.normalize(path.join(dir, rel));
  if (!p.startsWith(dir) || !fs.existsSync(p) || fs.statSync(p).isDirectory()) return false;
  res.writeHead(200, { 'Content-Type': MIME[path.extname(p)] || 'application/octet-stream' });
  fs.createReadStream(p).pipe(res);
  return true;
}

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

const findFrame = (p, fid) => {
  const f = p.frames.find((x) => x.id === fid);
  if (!f) throw err(404, 'Frame not found');
  return f;
};

// ---------- routes ----------
const routes = [];
const route = (method, pattern, handler) => routes.push({ method, re: new RegExp('^' + pattern.replace(/:(\w+)/g, '(?<$1>[^/]+)') + '$'), handler });

route('GET', '/api/config', () => ({
  engines: ENGINES,
  keys: {
    openai: !!process.env.OPENAI_API_KEY,
    higgsfield: !!(process.env.HIGGSFIELD_API_KEY && process.env.HIGGSFIELD_API_SECRET),
    ffmpeg: HAS_FFMPEG,
  },
}));

route('GET', '/api/projects', () => store.listProjects());
route('POST', '/api/projects', async (_p, body) => store.createProject(body.title));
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
    const editable = ['description', 'image_prompt', 'motion_prompt', 'camera', 'shot', 'duration', 'voiceover', 'render'];
    for (const upd of body.frames) {
      const f = p.frames.find((x) => x.id === upd.id);
      if (!f) continue;
      for (const k of editable) if (upd[k] !== undefined) f[k] = upd[k];
    }
  }
  return store.saveProject(p);
});

// Stage 1: write the script together with GPT
route('POST', '/api/projects/:id/chat', async ({ id }, { message }) => {
  const p = store.getProject(id);
  if (!message) throw err(400, 'Empty message');
  const b = p.brief;
  const brief = `Project details: format ${b.format}, length ${b.length}, language ${b.language}${b.style ? `, style ${b.style}` : ''}.`
    + (p.script.text ? `\n\nCurrent script (the user may have edited it):\n${p.script.text}` : '');
  p.chat.push({ role: 'user', content: message });
  const reply = await openai.chat([
    { role: 'system', content: SCRIPT_SYSTEM + '\n\n' + brief },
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
  const out = JSON.parse(await openai.chat([
    { role: 'system', content: STORYBOARD_SYSTEM },
    { role: 'user', content: `Format: ${p.brief.format}. Length: ${p.brief.length}. Style: ${p.brief.style || 'free'}.\n\nScript:\n${p.script.text}` },
  ], { json: true }));
  p.frames = (out.frames || []).map((f, i) => ({
    id: store.newId(), index: i, ...f,
    duration: Number(f.duration) || 5,
    image: null, imageApproved: false,
    render: null, // { engine, resolution, duration }
    jobs: [],
  }));
  p.stage = 'storyboard';
  return store.saveProject(p);
});

// Generate an image for one frame - always through GPT (OpenAI)
route('POST', '/api/projects/:id/frames/:fid/image', async ({ id, fid }, { aspect = '9:16', quality = 'medium' }) => {
  const p = store.getProject(id);
  const f = findFrame(p, fid);
  const eng = ENGINES.image;
  const r = await openai.image(f.image_prompt, { size: eng.aspect_ratios[aspect] || '1024x1024', quality, model: eng.model });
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
  return store.saveProject(p);
});

// Stage 3: send to render - only with explicit approval
route('POST', '/api/projects/:id/render', async ({ id }, { frameIds, confirm }) => {
  if (confirm !== true) throw err(400, 'Explicit approval is required before rendering');
  const p = store.getProject(id);
  const targets = p.frames.filter((f) => frameIds?.includes(f.id));
  if (!targets.length) throw err(400, 'No frames selected');
  for (const f of targets) {
    if (!f.imageApproved) throw err(400, `Frame ${f.index + 1} has not been approved`);
    const eng = ENGINES.video[f.render?.engine];
    if (!eng) throw err(400, `Frame ${f.index + 1}: no render engine selected`);
    if (!eng.resolutions.includes(f.render.resolution)) throw err(400, `Frame ${f.index + 1}: resolution not supported by ${eng.label}`);
  }
  const results = [];
  for (const f of targets) {
    const eng = ENGINES.video[f.render.engine];
    let body;
    try {
      body = {
        image_url: await higgsfieldImageUrl(f), // uploaded to Higgsfield automatically
        prompt: [f.motion_prompt, f.camera && f.camera !== 'static' ? `Camera: ${f.camera}.` : ''].filter(Boolean).join(' '),
        duration: Number(f.render.duration) || eng.durations[0],
        resolution: f.render.resolution,
      };
      const sub = await hf.submit(eng.path, body);
      f.jobs.push({ requestId: sub.requestId, statusUrl: sub.statusUrl, engine: f.render.engine, resolution: body.resolution, duration: body.duration, status: 'queued', url: null, createdAt: new Date().toISOString() });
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
  return store.saveProject(p);
});

// Stage 4: join the clips into one video (local ffmpeg, no credits)
// items: [{ frameId, jobIndex }] in the order they should appear
route('POST', '/api/projects/:id/assemble', ({ id }, { items, aspect = '9:16', resolution = '1080p', transition = 'cut', fadeDuration = 0.5 }) => {
  if (!HAS_FFMPEG) throw err(400, 'ffmpeg is not installed on this computer');
  const p = store.getProject(id);
  if (p.final?.status === 'processing') throw err(409, 'A video is already being joined - wait for it to finish');
  if (!Array.isArray(items) || !items.length) throw err(400, 'No clips selected');
  if (!assembler.SIZES[aspect]?.[resolution]) throw err(400, 'Unsupported aspect ratio or resolution');
  const clips = items.map(({ frameId, jobIndex }) => {
    const f = findFrame(p, frameId);
    const j = f.jobs[jobIndex];
    if (!j || j.status !== 'completed' || !j.url) throw err(400, `Frame ${f.index + 1}: the selected take has not finished rendering`);
    return j.url;
  });
  const settings = { aspect, resolution, transition, fadeDuration, items };
  p.final = { status: 'processing', settings, startedAt: new Date().toISOString(), history: p.final?.history || [] };
  store.saveProject(p);

  assembler.assemble(clips, settings).then((out) => {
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
});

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
          const body = ['POST', 'PUT'].includes(req.method) ? await readBody(req) : {};
          return send(res, 200, await r.handler(m.groups || {}, body));
        }
      }
      return send(res, 404, { error: 'Not found' });
    }
    if (url.pathname.startsWith('/media/') && serveFile(res, store.MEDIA_DIR, url.pathname.slice(7))) return;
    if (serveFile(res, PUBLIC_DIR, url.pathname === '/' ? 'index.html' : url.pathname)) return;
    res.writeHead(404).end('Not found');
  } catch (e) {
    if (!e.status || e.status >= 500) console.error(e);
    send(res, e.status || 500, { error: e.message });
  }
});

const port = Number(process.env.PORT) || 3000;
server.listen(port, () => console.log(`🎬 Studio running at http://localhost:${port}`));
