const BASE = 'https://api.openai.com/v1';

function key() {
  if (!process.env.OPENAI_API_KEY) throw Object.assign(new Error('OPENAI_API_KEY is missing from .env'), { status: 400 });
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
