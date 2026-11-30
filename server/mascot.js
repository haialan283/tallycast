// Mascot clips: analyse a character video with alpha (where the character is in each frame) and build a
// light, cropped copy for the "callout" output. The analysis gives the cue points the output page needs:
//   enterAt = the character has arrived (speech bubble pops in)
//   loopA..loopB = idle segment repeated while the bubble is on screen (loopA = frame closest to the last frame)
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawn } from 'node:child_process';

function run(ffmpeg, args) {
  return new Promise((resolve, reject) => {
    const p = spawn(ffmpeg, args, { windowsHide: true });
    let err = '';
    p.stderr.on('data', (d) => { err += d; if (err.length > 4e6) err = err.slice(-2e6); });
    p.on('error', reject);
    p.on('close', (code) => (code === 0 ? resolve(err) : reject(new Error(err.trim().split(/\r?\n/).slice(-2).join(' ') || 'ffmpeg lỗi ' + code))));
  });
}
const dec = (file) => (/\.webm$/i.test(file) ? ['-c:v', 'libvpx-vp9'] : []); // libvpx decoder reads the WebM alpha channel
const even = (n) => Math.max(2, Math.round(n / 2) * 2);

// Per-frame bounding box of the visible (alpha) pixels.
async function boxes(ffmpeg, src) {
  const log = await run(ffmpeg, ['-hide_banner', ...dec(src), '-i', src, '-vf', 'alphaextract,bbox=min_val=40', '-f', 'null', '-']);
  const out = [];
  for (const m of log.matchAll(/pts_time:([\d.]+).*?x1:(\d+) x2:(\d+) y1:(\d+) y2:(\d+)/g)) out.push({ t: +m[1], x1: +m[2], x2: +m[3], y1: +m[4], y2: +m[5] });
  const size = /Stream #0:0.*?, (\d{2,5})x(\d{2,5})/.exec(log);
  return { frames: out, w: size ? +size[1] : 0, h: size ? +size[2] : 0 };
}

export async function buildMascot(ffmpeg, src, dest, { maxSide = 960 } = {}) {
  if (!ffmpeg) throw new Error('Cần ffmpeg để phân tích clip nhân vật');
  const { frames, w: W, h: H } = await boxes(ffmpeg, src);
  if (frames.length < 10 || !W) throw new Error('Không thấy nhân vật: clip cần nền trong suốt (WebM VP9 alpha hoặc .mov ProRes 4444)');
  const T = frames.at(-1).t;
  const last = frames.slice(-Math.max(1, Math.round(frames.length * 0.08)));            // final pose ≈ last 8% of frames
  const med = (k) => last.map((f) => f[k]).sort((a, b) => a - b)[last.length >> 1];
  const fin = { x1: med('x1'), x2: med('x2'), y1: med('y1'), y2: med('y2') };
  const tol = Math.max(12, (fin.y2 - fin.y1) * 0.08);
  const near = (f) => ['x1', 'x2', 'y1', 'y2'].every((k) => Math.abs(f[k] - fin[k]) <= tol);
  // arrival: first frame close to the final pose that stays close for 0.5s
  let enterAt = 0;
  for (let i = 0; i < frames.length; i++) {
    if (!near(frames[i])) continue;
    const until = frames[i].t + 0.5; let ok = true;
    for (let j = i; j < frames.length && frames[j].t <= until; j++) if (!near(frames[j])) { ok = false; break; }
    if (ok) { enterAt = frames[i].t; break; }
  }
  const first = frames[0];
  const runsFrom = first.x2 >= W - 3 && fin.x2 < W - 3 ? 'right' : first.x1 <= 2 && fin.x1 > 2 ? 'left' : 'none';

  // crop: everything the character ever covers (keeps the edge it runs in from), capped to maxSide
  const pad = 6;
  const cx = Math.max(0, Math.min(...frames.map((f) => f.x1)) - pad), cy = Math.max(0, Math.min(...frames.map((f) => f.y1)) - pad);
  const cw = even(Math.min(W, Math.max(...frames.map((f) => f.x2)) + pad + 1) - cx), ch = even(Math.min(H, Math.max(...frames.map((f) => f.y2)) + pad + 1) - cy);
  const k = Math.min(1, maxSide / Math.max(cw, ch));
  const ow = even(cw * k), oh = even(ch * k);

  // loop start: frame after arrival that looks most like the last frame (PSNR against it)
  let loopA = enterAt, loopB = Math.max(enterAt, T - 0.02);
  const span = T - enterAt;
  if (span > 2) {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mascot-'));
    try {
      const lastPng = path.join(tmp, 'last.png'), stats = path.join(tmp, 'psnr.txt');
      await run(ffmpeg, ['-y', ...dec(src), '-sseof', '-0.05', '-i', src, '-frames:v', '1', lastPng]);
      // frames right before the end always look like the end: search only where the loop would be ≥ ~3.5s (or 60% of the idle)
      const from = enterAt + Math.min(0.4, span * 0.1), minLoop = Math.min(3.5, (T - from) * 0.6), len = Math.max(0.3, T - minLoop - from);
      await run(ffmpeg, ['-y', ...dec(src), '-ss', from.toFixed(3), '-t', len.toFixed(3), '-i', src, '-loop', '1', '-i', lastPng,
        '-lavfi', `[0:v]format=rgba[a];[1:v]format=rgba[b];[a][b]psnr=stats_file='${stats.replace(/\\/g, '/').replace(/:/g, '\\:')}':shortest=1`, '-f', 'null', '-']);
      const rows = fs.readFileSync(stats, 'utf8').trim().split(/\r?\n/).map((l, i) => ({ i, v: parseFloat((/psnr_avg:([\d.inf]+)/.exec(l) || [])[1]) }));
      const fps = (frames.length - 1) / (T - first.t || 1);
      // earliest frame within 1 dB of the best match: nearly as seamless, and a longer idle loop repeats less visibly
      const fin = rows.filter((r) => Number.isFinite(r.v)); const top = Math.max(...fin.map((r) => r.v));
      const best = fin.find((r) => r.v >= top - 1 && r.v >= 28) || fin.find((r) => r.v === top);
      if (best) loopA = Math.round((from + best.i / fps) * 100) / 100;
    } catch { /* keep loopA = enterAt */ } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
  }

  // light copy: cropped, scaled, keyframes on the cue points so seeking back into the loop is instant
  await run(ffmpeg, ['-y', ...dec(src), '-i', src, '-vf', `crop=${cw}:${ch}:${cx}:${cy},scale=${ow}:${oh}:flags=lanczos`,
    '-c:v', 'libvpx-vp9', '-pix_fmt', 'yuva420p', '-crf', '31', '-b:v', '0', '-row-mt', '1', '-deadline', 'good', '-cpu-used', '3',
    '-auto-alt-ref', '0', '-g', '60', '-force_key_frames', `0,${enterAt.toFixed(3)},${loopA.toFixed(3)}`, '-an', dest]);
  // still of the idle pose, for the panel's position editor
  const posePath = dest.replace(/\.webm$/i, '') + '.pose.png';
  try { await run(ffmpeg, ['-y', '-c:v', 'libvpx-vp9', '-ss', loopA.toFixed(3), '-i', dest, '-frames:v', '1', posePath]); } catch { /* optional */ }
  const map = (v, o) => Math.round((v - o) * k);
  return {
    w: ow, h: oh, duration: Math.round(T * 100) / 100, runsFrom,
    cues: { enterAt: Math.round(enterAt * 100) / 100, loopA, loopB: Math.round(loopB * 100) / 100 },
    box: { x1: map(fin.x1, cx), x2: map(fin.x2, cx), y1: map(fin.y1, cy), y2: map(fin.y2, cy) },
    head: 0.24, posePath: fs.existsSync(posePath) ? posePath : null,
  };
}

// Tokens, read from the graphic exactly as it shows on air (resolved payload: same sort, same names):
//   {1} = name in row 1 · {1.v} = its main value · {1.2} = value in column 2 · {title}
// Bar race: rows ranked by the last frame and {n.v} = the last frame's value.
export function fillTokens(text, gp) {
  const s = String(text || '');
  if (!gp || !/\{[^}]+\}/.test(s)) return s;
  const labels = gp.labels || [], mx = gp.matrix || [];
  let order = labels.map((_, i) => i);
  const race = gp.chartType === 'barrace';
  if (race) order.sort((a, b) => (mx[b]?.at(-1) ?? 0) - (mx[a]?.at(-1) ?? 0));
  const fmt = (v) => { const n = Number(v); return Number.isFinite(n) ? n.toLocaleString('vi-VN', { maximumFractionDigits: 1 }) : String(v ?? ''); };
  return s.replace(/\{(\d+)(?:\.(v|\d+))?\}|\{title\}/g, (all, r, c) => {
    if (all === '{title}') return gp.title || '';
    const i = order[Number(r) - 1]; if (i == null) return '—';
    if (!c) return String(labels[i] ?? '');
    const row = mx[i] || [];
    return fmt(c === 'v' ? (race ? row.at(-1) : row[0]) : row[Number(c) - 1]);
  });
}
