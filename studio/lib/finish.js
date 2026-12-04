// Finishing pass on the assembled video: optional background music and optional Hebrew subtitles.
// Runs locally with ffmpeg (libass + fribidi handle right-to-left Hebrew text).
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { MEDIA_DIR } from './store.js';

const FFMPEG = () => process.env.FFMPEG_PATH || 'ffmpeg';
const FFPROBE = () => process.env.FFPROBE_PATH || 'ffprobe';

function run(cmd, args, cwd) {
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, args, { cwd });
    let out = '', errOut = '';
    p.stdout.on('data', (d) => (out += d));
    p.stderr.on('data', (d) => (errOut = (errOut + d).slice(-4000)));
    p.on('error', reject);
    p.on('close', (code) => (code === 0 ? resolve(out) : reject(new Error(`${path.basename(cmd)} failed: ${errOut.split('\n').filter(Boolean).slice(-3).join(' | ')}`))));
  });
}

async function videoInfo(file) {
  const out = JSON.parse(await run(FFPROBE(), ['-v', 'error', '-show_entries', 'format=duration:stream=codec_type,width,height', '-of', 'json', file]));
  const v = (out.streams || []).find((s) => s.codec_type === 'video') || {};
  return { duration: Number(out.format?.duration) || 0, width: v.width || 1080, height: v.height || 1920, hasAudio: (out.streams || []).some((s) => s.codec_type === 'audio') };
}

// ---------- subtitles ----------
const pad = (n, w = 2) => String(n).padStart(w, '0');
function assTime(t) {
  const cs = Math.max(0, Math.round(t * 100));
  return `${Math.floor(cs / 360000)}:${pad(Math.floor(cs / 6000) % 60)}:${pad(Math.floor(cs / 100) % 60)}.${pad(cs % 100)}`;
}
function srtTime(t) {
  const ms = Math.max(0, Math.round(t * 1000));
  return `${pad(Math.floor(ms / 3600000))}:${pad(Math.floor(ms / 60000) % 60)}:${pad(Math.floor(ms / 1000) % 60)},${pad(ms % 1000, 3)}`;
}

/** Clean, sort and clip subtitle lines to the video length */
export function normalizeLines(lines, duration = Infinity) {
  return (lines || [])
    .map((l) => ({ start: Math.max(0, Number(l.start) || 0), end: Number(l.end) || 0, text: String(l.text || '').replace(/\s+/g, ' ').trim() }))
    .filter((l) => l.text && l.end > l.start && l.start < duration)
    .map((l) => ({ ...l, end: Math.min(l.end, duration) }))
    .sort((a, b) => a.start - b.start);
}

export function toSrt(lines) {
  return lines.map((l, i) => `${i + 1}\n${srtTime(l.start)} --> ${srtTime(l.end)}\n${l.text}\n`).join('\n');
}

const STYLES = {
  // ASS colours are &HAABBGGRR (AA = transparency)
  outline: { primary: '&H00FFFFFF', outline: '&H00000000', back: '&H64000000', border: 1 },
  yellow: { primary: '&H0000E6FF', outline: '&H00000000', back: '&H64000000', border: 1 },
  box: { primary: '&H00FFFFFF', outline: '&H70000000', back: '&H70000000', border: 3 },
};

export function toAss(lines, { width, height, font = 'Arial', size = 'm', style = 'outline', position = 'bottom' }) {
  const short = Math.min(width, height);
  const fs_ = Math.round(short * ({ s: 0.045, m: 0.058, l: 0.075 }[size] || 0.058));
  const st = STYLES[style] || STYLES.outline;
  const align = { bottom: 2, middle: 5, top: 8 }[position] || 2;
  const vertical = height > width;
  const marginV = Math.round(height * (position === 'middle' ? 0 : vertical ? 0.14 : 0.07)); // keep clear of Reels/TikTok buttons
  const marginH = Math.round(width * 0.07);
  const outline = st.border === 3 ? Math.round(fs_ * 0.28) : Math.max(2, Math.round(fs_ * 0.08));
  // Encoding -1 = libass detects the paragraph direction from the text, so Hebrew is right-to-left
  // (punctuation, numbers and English words inside Hebrew land on the correct side)
  const esc = (t) => t.replace(/[{}]/g, (c) => (c === '{' ? '(' : ')')).replace(/\\/g, '/');
  return `[Script Info]
ScriptType: v4.00+
PlayResX: ${width}
PlayResY: ${height}
WrapStyle: 0
ScaledBorderAndShadow: yes

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Default,${font},${fs_},${st.primary},&H000000FF,${st.outline},${st.back},-1,0,0,0,100,100,0,0,${st.border},${outline},${st.border === 3 ? 0 : 1},${align},${marginH},${marginH},${marginV},-1

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
${lines.map((l) => `Dialogue: 0,${assTime(l.start)},${assTime(l.end)},Default,,0,0,0,,${esc(l.text)}`).join('\n')}
`;
}

/** Split a frame's text into readable subtitle lines spread over [start, end] */
export function splitToLines(text, start, end, maxWords = 7) {
  const words = String(text || '').replace(/\s+/g, ' ').trim().split(' ').filter(Boolean);
  if (!words.length || end <= start) return [];
  const chunks = [];
  for (let i = 0; i < words.length; i += maxWords) chunks.push(words.slice(i, i + maxWords).join(' '));
  const step = (end - start) / chunks.length;
  return chunks.map((t, i) => ({ start: +(start + i * step).toFixed(2), end: +(start + (i + 1) * step - 0.05).toFixed(2), text: t }));
}

// ---------- the finishing pass ----------
/**
 * opts: {
 *   music: { file, volume 0-1, start (s into the track), fadeIn, fadeOut, duck } | null,
 *   clipVolume: 0-1 (volume of the video's own sound),
 *   subtitles: { lines, burn, font, size, style, position } | null
 * }
 */
export async function finish(baseFile, opts) {
  const info = await videoInfo(baseFile);
  const T = info.duration;
  const id = crypto.randomBytes(5).toString('hex');
  const out = { url: null, srt: null, duration: Math.round(T * 10) / 10, width: info.width, height: info.height };
  const args = ['-y', '-i', baseFile];
  const filters = [];
  let vMap = '0:v', aMap = info.hasAudio ? '0:a' : null, reencodeVideo = false;

  // subtitles
  const lines = opts.subtitles ? normalizeLines(opts.subtitles.lines, T) : [];
  if (opts.subtitles && lines.length) {
    const srtName = `subs_${id}.srt`;
    fs.writeFileSync(path.join(MEDIA_DIR, srtName), '﻿' + toSrt(lines)); // BOM so phones/editors read Hebrew correctly
    out.srt = `/media/${srtName}`;
    if (opts.subtitles.burn !== false) {
      const assName = `subs_${id}.ass`;
      fs.writeFileSync(path.join(MEDIA_DIR, assName), toAss(lines, { ...opts.subtitles, width: info.width, height: info.height }));
      filters.push(`[0:v]ass=${assName}[vout]`); // relative name: ffmpeg runs in the media folder, so no path escaping issues
      vMap = '[vout]'; reencodeVideo = true;
    }
  }

  // audio: the clip's own sound + optional music
  const clipVol = Math.max(0, Math.min(2, Number(opts.clipVolume ?? 1)));
  const m = opts.music;
  if (m?.file) {
    args.push('-stream_loop', '-1', '-ss', String(Math.max(0, Number(m.start) || 0)), '-i', m.file);
    const fi = Math.max(0, Number(m.fadeIn) || 0), fo = Math.max(0, Math.min(T / 2, Number(m.fadeOut) || 0));
    let music = `[1:a]aformat=sample_rates=48000:channel_layouts=stereo,atrim=0:${T.toFixed(3)},asetpts=PTS-STARTPTS,volume=${Math.max(0, Math.min(2, Number(m.volume ?? 0.3)))}`
      + (fi ? `,afade=t=in:st=0:d=${fi}` : '') + (fo ? `,afade=t=out:st=${(T - fo).toFixed(3)}:d=${fo}` : '');
    if (info.hasAudio && clipVol > 0) {
      const clip = `[0:a]aformat=sample_rates=48000:channel_layouts=stereo,volume=${clipVol}`;
      if (m.duck) { // music dips while the video has voice/singing
        filters.push(`${clip},asplit=2[c1][c2]`, `${music}[mraw]`, `[mraw][c2]sidechaincompress=threshold=0.03:ratio=6:attack=30:release=500[mus]`, `[c1][mus]amix=inputs=2:duration=first:normalize=0[aout]`);
      } else {
        filters.push(`${clip}[c1]`, `${music}[mus]`, `[c1][mus]amix=inputs=2:duration=first:normalize=0[aout]`);
      }
    } else {
      filters.push(`${music}[aout]`);
    }
    aMap = '[aout]';
  } else if (info.hasAudio && clipVol !== 1) {
    filters.push(`[0:a]volume=${clipVol}[aout]`); aMap = '[aout]';
  }

  if (!filters.length && !out.srt) throw new Error('Nothing to add - choose music and/or subtitles');
  const name = `finished_${id}.mp4`;
  if (filters.length) args.push('-filter_complex', filters.join(';'));
  args.push('-map', vMap);
  if (aMap) args.push('-map', aMap);
  args.push(...(reencodeVideo ? ['-c:v', 'libx264', '-preset', 'medium', '-crf', '18'] : ['-c:v', 'copy']),
    '-c:a', 'aac', '-b:a', '256k', '-t', T.toFixed(3), '-movflags', '+faststart', name);
  await run(FFMPEG(), args, MEDIA_DIR);
  out.url = `/media/${name}`;
  out.lines = lines.length;
  return out;
}
