import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

export const DATA_DIR = path.resolve(process.env.DATA_DIR || fileURLToPath(new URL('../data', import.meta.url)));
export const MEDIA_DIR = path.join(DATA_DIR, 'media');
const PROJECTS_DIR = path.join(DATA_DIR, 'projects');
fs.mkdirSync(MEDIA_DIR, { recursive: true });
fs.mkdirSync(PROJECTS_DIR, { recursive: true });

export const newId = () => crypto.randomBytes(6).toString('hex');
const file = (id) => {
  if (!/^[a-f0-9]{12}$/.test(id)) throw Object.assign(new Error('bad id'), { status: 400 });
  return path.join(PROJECTS_DIR, `${id}.json`);
};

export function listProjects() {
  return fs.readdirSync(PROJECTS_DIR)
    .filter((f) => f.endsWith('.json'))
    .map((f) => JSON.parse(fs.readFileSync(path.join(PROJECTS_DIR, f), 'utf8')))
    .map(({ id, title, updatedAt, stage }) => ({ id, title, updatedAt, stage }))
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

export function getProject(id) {
  const f = file(id);
  if (!fs.existsSync(f)) throw Object.assign(new Error('Project not found'), { status: 404 });
  return JSON.parse(fs.readFileSync(f, 'utf8'));
}

export function saveProject(p) {
  p.updatedAt = new Date().toISOString();
  fs.writeFileSync(file(p.id), JSON.stringify(p, null, 2));
  return p;
}

export function createProject(title, mode = 'clip') {
  return saveProject({
    id: newId(),
    title: title || 'New project',
    mode: mode === 'song' ? 'song' : 'clip', // 'song' = music video with lip-sync
    song: null,      // { original, name, duration, start, end, segment, segmentDuration, lyrics: [{start,end,text}] }
    character: null, // { image, description }
    autoAssemble: true,
    stage: mode === 'song' ? 'song' : 'script', // (song ->) script -> storyboard -> render -> final
    createdAt: new Date().toISOString(),
    brief: { format: 'Reels 9:16', length: '30 seconds', style: '', language: 'Hebrew' },
    chat: [],
    script: { text: '', approved: false },
    frames: [],
  });
}

export function saveMedia(buffer, ext = 'png') {
  ext = String(ext).replace(/[^a-z0-9]/gi, '').slice(0, 5) || 'bin';
  const name = `${newId()}.${ext}`;
  fs.writeFileSync(path.join(MEDIA_DIR, name), buffer);
  return `/media/${name}`;
}
