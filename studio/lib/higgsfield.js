// Higgsfield API adapter, built to match Higgsfield's official client (higgsfield-client):
//   Authorization: Key <key>:<secret>, base https://api.higgsfield.ai
//   POST /<model path>                 -> { request_id, status_url, cancel_url }
//   GET  /requests/<id>/status         -> { status: queued|in_progress|completed|failed|nsfw|canceled, ... }
//   POST /files/generate-upload-url    -> { public_url, upload_url, upload_headers? } then PUT the file to upload_url
// Model paths live in engines.json.

const base = () => (process.env.HIGGSFIELD_BASE_URL || 'https://api.higgsfield.ai').replace(/\/$/, '');

function headers() {
  const { HIGGSFIELD_API_KEY: k, HIGGSFIELD_API_SECRET: s } = process.env;
  if (!k || !s) throw Object.assign(new Error('Higgsfield is not connected - open ⚙️ Connections and add your API key and secret'), { status: 400 });
  return { Authorization: `Key ${k}:${s}`, 'Content-Type': 'application/json', Accept: 'application/json' };
}

async function req(method, url, body) {
  const res = await fetch(url, { method, headers: headers(), body: body ? JSON.stringify(body) : undefined });
  const text = await res.text();
  let data;
  try { data = JSON.parse(text); } catch { data = { raw: text }; }
  if (!res.ok) throw Object.assign(new Error(`Higgsfield ${res.status}: ${data?.detail || data?.message || text.slice(0, 300)}`), { status: 502 });
  return data;
}

/** Submit a job. Returns { requestId, raw } */
export async function submit(modelPath, body) {
  const data = await req('POST', `${base()}/${modelPath.replace(/^\//, '')}`, body);
  const requestId = data.request_id || data.id || data.job_set_id || data?.jobs?.[0]?.id;
  if (!requestId) throw Object.assign(new Error('Higgsfield did not return a request id: ' + JSON.stringify(data).slice(0, 300)), { status: 502 });
  return { requestId, statusUrl: data.status_url, raw: data };
}

/** Check job status. Returns { status: queued|in_progress|completed|failed, url, raw } */
export async function status(requestId, statusUrl) {
  const data = await req('GET', statusUrl || `${base()}/requests/${requestId}/status`);
  const s = String(data.status || data?.jobs?.[0]?.status || '').toLowerCase();
  const url = data?.video?.url || data?.videos?.[0]?.url || data?.images?.[0]?.url || data?.image?.url
    || data?.jobs?.[0]?.results?.raw?.url || data?.output?.url || data?.result?.url || null;
  let norm = 'in_progress';
  if (['completed', 'succeeded', 'success', 'done'].includes(s)) norm = 'completed';
  else if (['failed', 'error', 'nsfw', 'canceled', 'cancelled'].includes(s)) norm = 'failed';
  else if (['queued', 'pending', 'waiting'].includes(s)) norm = 'queued';
  return { status: norm, rawStatus: s, url, raw: data };
}

/** Upload a file to Higgsfield storage. Returns the public URL Higgsfield models can read. */
export async function upload(buffer, contentType = 'image/png') {
  const slot = await req('POST', `${base()}/files/generate-upload-url`, { content_type: contentType });
  if (!slot.upload_url || !slot.public_url) throw Object.assign(new Error('Higgsfield did not return an upload URL: ' + JSON.stringify(slot).slice(0, 300)), { status: 502 });
  const put = await fetch(slot.upload_url, { method: 'PUT', headers: slot.upload_headers || { 'Content-Type': contentType }, body: buffer });
  if (!put.ok) throw Object.assign(new Error(`Upload to Higgsfield failed (${put.status})`), { status: 502 });
  return slot.public_url;
}

/** Check the key and secret with a harmless authenticated call (asks for an upload slot; nothing is uploaded or charged). */
export async function testAuth() {
  await req('POST', `${base()}/files/generate-upload-url`, { content_type: 'image/png' });
  return true;
}
