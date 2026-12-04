// Higgsfield API adapter. Model paths live in engines.json.
// Auth: "Authorization: Key <key>:<secret>". If your account uses a different scheme,
// only this file needs to change.

const base = () => (process.env.HIGGSFIELD_BASE_URL || 'https://platform.higgsfield.ai').replace(/\/$/, '');

function headers() {
  const { HIGGSFIELD_API_KEY: k, HIGGSFIELD_API_SECRET: s } = process.env;
  if (!k || !s) throw Object.assign(new Error('HIGGSFIELD_API_KEY / HIGGSFIELD_API_SECRET are missing from .env'), { status: 400 });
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
