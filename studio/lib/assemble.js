// Joins the rendered clips into one video with ffmpeg (runs locally, costs no credits).
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { MEDIA_DIR } from './store.js';

const FFMPEG = () => process.env.FFMPEG_PATH || 'ffmpeg';
const FFPROBE = () => process.env.FFPROBE_PATH || 'ffprobe';
const CLIPS_DIR = path.join(MEDIA_DIR, 'clips');
fs.mkdirSync(CLIPS_DIR, { recursive: true });

export function ffmpegAvailable() {
  try { return spawnSync(FFMPEG(), ['-version']).status === 0; } catch { return false; }
}

export const SIZES = {
  '9:16': { '720p': [720, 1280], '1080p': [1080, 1920] },
  '16:9': { '720p': [1280, 720], '1080p': [1920, 1080] },
  '1:1': { '720p': [720, 720], '1080p': [1080, 1080] },
};

export function run(cmd, args) {
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, args);
    let out = '', errOut = '';
    p.stdout.on('data', (d) => (out += d));
    p.stderr.on('data', (d) => (errOut = (errOut + d).slice(-4000)));
    p.on('error', reject);
    p.on('close', (code) => (code === 0 ? resolve(out) : reject(new Error(`${path.basename(cmd)} failed: ${errOut.split('\n').filter(Boolean).slice(-3).join(' | ')}`))));
  });
}

/** Local copy of a clip or image (downloaded once and cached) */
export async function localFile(url, ext = '.mp4') {
  if (url.startsWith('/media/')) return path.join(MEDIA_DIR, path.basename(url));
  const file = path.join(CLIPS_DIR, crypto.createHash('sha1').update(url).digest('hex') + ext);
  if (fs.existsSync(file)) return file;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Could not download a clip (${res.status})`);
  fs.writeFileSync(file, Buffer.from(await res.arrayBuffer()));
  return file;
}

export async function probe(file) {
  const out = JSON.parse(await run(FFPROBE(), ['-v', 'error', '-show_entries', 'format=duration:stream=codec_type', '-of', 'json', file]));
  return {
    duration: Number(out.format?.duration) || 0,
    hasAudio: (out.streams || []).some((s) => s.codec_type === 'audio'),
  };
}

/**
 * clips: [url], opts: { aspect, resolution, transition: 'cut'|'fade', fadeDuration }
 * Returns the /media/... path of the finished video.
 */
export async function assemble(clips, { aspect = '9:16', resolution = '1080p', transition = 'cut', fadeDuration = 0.5 } = {}) {
  if (!clips.length) throw new Error('No clips to join');
  const [W, H] = SIZES[aspect]?.[resolution] || SIZES['9:16']['1080p'];
  const files = [];
  for (const url of clips) files.push(await localFile(url));
  const info = [];
  for (const f of files) info.push(await probe(f));
  if (info.some((i) => i.duration <= 0)) throw new Error('One of the clips is invalid (duration 0)');

  const fade = transition === 'fade' && files.length > 1
    ? Math.max(0.1, Math.min(Number(fadeDuration) || 0.5, Math.min(...info.map((i) => i.duration)) / 2 - 0.05))
    : 0;

  // Normalize every clip: same size, fps, pixel format; audio stereo 48k (silence if the clip has no audio)
  const parts = [];
  info.forEach(({ duration: d, hasAudio }, i) => {
    parts.push(`[${i}:v]trim=0:${d},setpts=PTS-STARTPTS,scale=${W}:${H}:force_original_aspect_ratio=decrease,pad=${W}:${H}:(ow-iw)/2:(oh-ih)/2:black,setsar=1,fps=30,format=yuv420p,settb=AVTB[v${i}]`);
    parts.push(hasAudio
      ? `[${i}:a]aformat=sample_rates=48000:channel_layouts=stereo,atrim=0:${d},asetpts=PTS-STARTPTS[a${i}]`
      : `anullsrc=r=48000:cl=stereo,atrim=0:${d},asetpts=PTS-STARTPTS[a${i}]`);
  });

  if (!fade) {
    parts.push(`${info.map((_, i) => `[v${i}][a${i}]`).join('')}concat=n=${info.length}:v=1:a=1[vout][aout]`);
  } else {
    let v = 'v0', a = 'a0', length = info[0].duration;
    for (let i = 1; i < info.length; i++) {
      const offset = (length - fade).toFixed(3);
      const last = i === info.length - 1;
      parts.push(`[${v}][v${i}]xfade=transition=fade:duration=${fade}:offset=${offset}[${last ? 'vout' : `vx${i}`}]`);
      parts.push(`[${a}][a${i}]acrossfade=d=${fade}[${last ? 'aout' : `ax${i}`}]`);
      v = `vx${i}`; a = `ax${i}`;
      length += info[i].duration - fade;
    }
  }

  const name = `final_${crypto.randomBytes(5).toString('hex')}.mp4`;
  const outFile = path.join(MEDIA_DIR, name);
  await run(FFMPEG(), [
    '-y', ...files.flatMap((f) => ['-i', f]),
    '-filter_complex', parts.join(';'),
    '-map', '[vout]', '-map', '[aout]',
    '-c:v', 'libx264', '-preset', 'medium', '-crf', '18',
    '-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart',
    outFile,
  ]);
  const total = (await probe(outFile)).duration;
  // where each clip sits in the final video (for subtitles)
  let t = 0;
  const timeline = info.map((x, i) => { const start = t; t += x.duration - (i < info.length - 1 ? fade : 0); return { start: +start.toFixed(2), end: +(start + x.duration).toFixed(2) }; });
  return { url: `/media/${name}`, duration: Math.round(total * 10) / 10, width: W, height: H, timeline };
}

// ---------- song / music-video helpers ----------

/** Cut [start, start+duration] from an audio file. format: 'wav' (master) | 'mp3' (upload) | 'mp3-small' (transcription) */
export async function cutAudio(src, start, duration, format = 'mp3') {
  const ext = format === 'wav' ? 'wav' : 'mp3';
  const name = `audio_${crypto.randomBytes(5).toString('hex')}.${ext}`;
  const codec = {
    wav: ['-c:a', 'pcm_s16le', '-ar', '48000', '-ac', '2'],
    mp3: ['-c:a', 'libmp3lame', '-b:a', '192k', '-ar', '44100', '-ac', '2'],
    'mp3-small': ['-c:a', 'libmp3lame', '-b:a', '64k', '-ar', '16000', '-ac', '1'],
  }[format];
  await run(FFMPEG(), ['-y', '-i', src, '-ss', String(start), '-t', String(duration), '-vn', ...codec, path.join(MEDIA_DIR, name)]);
  return { url: `/media/${name}`, file: path.join(MEDIA_DIR, name) };
}

/**
 * Music video: lay the clips on the song's timeline and use the song as the only soundtrack.
 * items: [{ url, duration }] or [{ image, duration }] (a still for frames that have no clip yet), in timeline order.
 * Each clip is trimmed (or its last frame held) to exactly `duration`, so the picture stays in sync with the song.
 */
export async function assembleToSong(items, songFile, { aspect = '9:16', resolution = '1080p' } = {}) {
  if (!items.length) throw new Error('No frames to join');
  const [W, H] = SIZES[aspect]?.[resolution] || SIZES['9:16']['1080p'];
  const args = ['-y'];
  const parts = [];
  for (const [i, it] of items.entries()) {
    const d = Number(it.duration);
    if (it.url) args.push('-i', await localFile(it.url));
    else args.push('-loop', '1', '-framerate', '30', '-t', String(d), '-i', await localFile(it.image, '.png'));
    parts.push(`[${i}:v]scale=${W}:${H}:force_original_aspect_ratio=decrease,pad=${W}:${H}:(ow-iw)/2:(oh-ih)/2:black,setsar=1,fps=30,format=yuv420p,`
      + `tpad=stop_mode=clone:stop_duration=${d},trim=0:${d},setpts=PTS-STARTPTS,settb=AVTB[v${i}]`);
  }
  parts.push(`${items.map((_, i) => `[v${i}]`).join('')}concat=n=${items.length}:v=1:a=0[vout]`);
  args.push('-i', songFile);
  const song = await probe(songFile);
  const total = Math.min(items.reduce((s, it) => s + Number(it.duration), 0), song.duration);
  const name = `final_${crypto.randomBytes(5).toString('hex')}.mp4`;
  await run(FFMPEG(), [
    ...args,
    '-filter_complex', parts.join(';'),
    '-map', '[vout]', '-map', `${items.length}:a`, '-t', total.toFixed(3),
    '-c:v', 'libx264', '-preset', 'medium', '-crf', '18',
    '-c:a', 'aac', '-b:a', '256k', '-movflags', '+faststart',
    path.join(MEDIA_DIR, name),
  ]);
  let t = 0;
  const timeline = items.map((it) => { const start = t; t += Number(it.duration); return { start, end: t }; });
  return { url: `/media/${name}`, duration: Math.round(total * 10) / 10, width: W, height: H, timeline };
}
