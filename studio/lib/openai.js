const BASE = 'https://api.openai.com/v1';

function key() {
  if (!process.env.OPENAI_API_KEY) throw Object.assign(new Error('OpenAI is not connected - open ⚙️ Connections and add your API key'), { status: 400 });
  return process.env.OPENAI_API_KEY;
}

async function call(pathname, body) {
  const res = await fetch(BASE + pathname, {
    method: 'POST',
    headers: { Authorization: `Bearer ${key()}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(`OpenAI: ${data?.error?.message || res.status}`), { status: 502 });
  return data;
}

export async function chat(messages, { json = false } = {}) {
  const data = await call('/chat/completions', {
    model: process.env.OPENAI_MODEL || 'gpt-4o',
    messages,
    ...(json ? { response_format: { type: 'json_object' } } : {}),
  });
  return data.choices[0].message.content;
}

export async function image(prompt, { size = '1024x1024', quality = 'medium', model = 'gpt-image-1' } = {}) {
  const data = await call('/images/generations', { model, prompt, size, quality, n: 1 });
  const item = data.data[0];
  if (item.b64_json) return { buffer: Buffer.from(item.b64_json, 'base64') };
  return { url: item.url };
}

async function callForm(pathname, form) {
  const res = await fetch(BASE + pathname, { method: 'POST', headers: { Authorization: `Bearer ${key()}` }, body: form });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(`OpenAI: ${data?.error?.message || res.status}`), { status: 502 });
  return data;
}

/** Transcribe a song section. Returns [{ start, end, text }] in seconds (relative to the file). */
export async function transcribe(buffer, { language, prompt } = {}) {
  const form = new FormData();
  form.append('file', new Blob([buffer], { type: 'audio/mpeg' }), 'song.mp3');
  form.append('model', 'whisper-1');
  form.append('response_format', 'verbose_json');
  form.append('timestamp_granularities[]', 'segment');
  if (language) form.append('language', language);
  if (prompt) form.append('prompt', prompt);
  const data = await callForm('/audio/transcriptions', form);
  return (data.segments || []).map((s) => ({ start: Math.round(s.start * 10) / 10, end: Math.round(s.end * 10) / 10, text: s.text.trim() }))
    .filter((s) => s.text);
}

/** Image generation that keeps a character's look, using reference image(s). */
export async function imageWithReference(prompt, refs, { size = '1024x1024', quality = 'medium', model = 'gpt-image-1' } = {}) {
  const form = new FormData();
  form.append('model', model);
  form.append('prompt', prompt);
  form.append('size', size);
  form.append('quality', quality);
  for (const r of refs) form.append('image[]', new Blob([r.buffer], { type: r.type || 'image/png' }), r.name || 'ref.png');
  const data = await callForm('/images/edits', form);
  const item = data.data[0];
  if (item.b64_json) return { buffer: Buffer.from(item.b64_json, 'base64') };
  return { url: item.url };
}

/** Check the key (and that the chosen model is available). Listing models is free. */
export async function testAuth(model = process.env.OPENAI_MODEL || 'gpt-4o') {
  const h = { Authorization: `Bearer ${key()}` };
  const res = await fetch(`${BASE}/models/${encodeURIComponent(model)}`, { headers: h });
  if (res.ok) return { ok: true };
  const data = await res.json().catch(() => ({}));
  if (res.status === 404) {
    const any = await fetch(`${BASE}/models`, { headers: h });
    if (any.ok) return { ok: true, warning: `The key works, but the model "${model}" is not available in your account` };
  }
  throw Object.assign(new Error(data?.error?.message || `OpenAI ${res.status}`), { status: 400 });
}
