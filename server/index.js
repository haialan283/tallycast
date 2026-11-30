// Tallycast — server
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import { spawn, execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';
import { createStore } from './store.js';
import { createConnectorManager, parseCSV, toNumber, registerSource } from './connectors.js';
import { resolvePayload, normName } from '../public/shared/resolve.js';
import { buildMascot, fillTokens } from './mascot.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DATA = path.join(ROOT, 'data');
const ASSETS = path.join(DATA, 'assets');
const PORT = Number(process.env.PORT || 4000);
fs.mkdirSync(path.join(ASSETS, 'fonts'), { recursive: true });
fs.mkdirSync(path.join(ASSETS, 'logos'), { recursive: true });
fs.mkdirSync(path.join(ASSETS, 'backgrounds'), { recursive: true });
fs.mkdirSync(path.join(ASSETS, 'library'), { recursive: true });
fs.mkdirSync(path.join(ASSETS, 'mascots'), { recursive: true });

const store = createStore(DATA);
const MODES = ['l3', 'popup', 'bug'];
const onAir = { l3: null, popup: null, bug: null };   // graphicId on program per mode
const program = { l3: null, popup: null, bug: null }; // last payload per mode (resume after reload)

// ---------------- helpers ----------------
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.svg': 'image/svg+xml', '.webp': 'image/webp',
  '.woff2': 'font/woff2', '.woff': 'font/woff', '.ttf': 'font/ttf', '.otf': 'font/otf', '.webm': 'video/webm', '.mp4': 'video/mp4' };

const STATIC = [
  ['/panel', path.join(ROOT, 'public/panel')],
  ['/render', path.join(ROOT, 'public/render')],
  ['/shared', path.join(ROOT, 'public/shared')],
  ['/assets', ASSETS],
  ['/vendor/echarts', path.join(ROOT, 'node_modules/echarts/dist')],
  ['/vendor/gsap', path.join(ROOT, 'node_modules/gsap/dist')],
  ['/vendor/fontsource', path.join(ROOT, 'node_modules/@fontsource')],
];

function serveStatic(req, res, pathname) {
  for (const [prefix, dir] of STATIC) {
    if (pathname !== prefix && !pathname.startsWith(prefix + '/')) continue;
    let rel = decodeURIComponent(pathname.slice(prefix.length)) || '/index.html';
    if (rel.endsWith('/')) rel += 'index.html';
    const file = path.normalize(path.join(dir, rel));
    if (file !== dir && !file.startsWith(dir + path.sep)) break;
    return fs.stat(file, (err, st) => {
      if (err || !st.isFile()) { res.writeHead(404); return res.end('Not found'); }
      const type = MIME[path.extname(file).toLowerCase()] || 'application/octet-stream';
      const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
      if (range && type.startsWith('video/')) { // byte ranges: needed for video seek/loop
        const start = range[1] ? +range[1] : 0, end = range[2] ? Math.min(+range[2], st.size - 1) : st.size - 1;
        res.writeHead(206, { 'Content-Type': type, 'Content-Range': `bytes ${start}-${end}/${st.size}`, 'Accept-Ranges': 'bytes', 'Content-Length': end - start + 1 });
        return fs.createReadStream(file, { start, end }).pipe(res);
      }
      res.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'no-cache', 'Accept-Ranges': 'bytes', 'Content-Length': st.size });
      fs.createReadStream(file).pipe(res);
    });
  }
  res.writeHead(404); res.end('Not found');
}

const readRaw = (req, limit = 20 * 1024 * 1024) => new Promise((resolve, reject) => {
  const chunks = []; let size = 0;
  req.on('data', (c) => { size += c.length; if (size > limit) { reject(new Error('File quá lớn (>20MB)')); req.destroy(); } else chunks.push(c); });
  req.on('end', () => resolve(Buffer.concat(chunks)));
  req.on('error', reject);
});
const readJSON = async (req) => { const b = await readRaw(req, 2 * 1024 * 1024); return b.length ? JSON.parse(b.toString('utf8')) : {}; };
const send = (res, code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' }); res.end(JSON.stringify(obj)); };

function lanIPs() {
  return Object.values(os.networkInterfaces()).flat().filter((i) => i && i.family === 'IPv4' && !i.internal).map((i) => i.address);
}

async function callVmix(query) {
  const url = `http://${store.db.settings.vmixHost}/api/${query ? '?' + query : ''}`;
  const t0 = Date.now(); const ctrl = new AbortController(); const t = setTimeout(() => ctrl.abort(), 3000);
  try {
    const r = await fetch(url, { signal: ctrl.signal }); const body = await r.text();
    return { ok: r.ok, status: r.status, ms: Date.now() - t0, body: body.slice(0, 200000) };
  } catch (e) { return { ok: false, error: String(e.cause?.code || e.message || e), ms: Date.now() - t0 }; }
  finally { clearTimeout(t); }
}

function vmixOverlay(mode, on) {
  const s = store.db.settings;
  if (!s.vmixAuto || !s.inputs?.[mode]) return;
  callVmix(`Function=OverlayInput${s.overlays?.[mode] || 1}${on ? 'In' : 'Out'}&Input=${encodeURIComponent(s.inputs[mode])}`)
    .then((r) => activity(`vMix overlay ${mode} ${on ? 'In' : 'Out'}: ${r.ok ? 'OK' : r.error || r.status} (${r.ms} ms)`, r.ok ? 'ok' : 'error', 'vmix'));
}

const payloadFor = (g) => resolvePayload(g, store.kv(g.kvId), store.fonts(), store.db.assets, store.db.teams, store.db.players);

// ---------------- asset helpers ----------------
// ffmpeg is optional: only needed to turn .mov (ProRes) into WebM VP9 with alpha, which Chromium/vMix Browser can play.
const FFMPEG = (() => {
  if (process.env.FFMPEG && fs.existsSync(process.env.FFMPEG)) return process.env.FFMPEG;
  // portable build may ship ffmpeg next to the app (tools/ffmpeg.exe + ffprobe.exe)
  const bundled = path.join(ROOT, 'tools', process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg');
  if (fs.existsSync(bundled)) return bundled;
  try { const out = execFileSync(process.platform === 'win32' ? 'where' : 'which', ['ffmpeg'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }); const p = out.split(/\r?\n/)[0].trim(); if (p) return p; }
  catch { /* not on PATH (e.g. PATH changed after this shell started) */ }
  // winget installs (Gyan.FFmpeg / BtbN) live under %LOCALAPPDATA%\Microsoft\WinGet\Packages\<pkg>\<build>\bin
  try {
    const pk = path.join(process.env.LOCALAPPDATA || '', 'Microsoft', 'WinGet', 'Packages');
    for (const d of fs.readdirSync(pk).filter((n) => /ffmpeg/i.test(n))) {
      for (const b of fs.readdirSync(path.join(pk, d))) {
        const exe = path.join(pk, d, b, 'bin', 'ffmpeg.exe');
        if (fs.existsSync(exe)) return exe;
      }
    }
  } catch { /* no winget packages */ }
  return null;
})();

const MAX_ASSET = 4 * 1024 * 1024 * 1024; // 4GB: ProRes 4444 at 1080p is ~1-2GB per minute

function streamToFile(req, dest, limit) {
  return new Promise((resolve, reject) => {
    const declared = Number(req.headers['content-length'] || 0);
    const tooBig = () => new Error(`File quá lớn (tối đa ${limit >= 1073741824 ? (limit / 1073741824) + 'GB' : Math.round(limit / 1048576) + 'MB'})`);
    if (declared > limit) return reject(Object.assign(tooBig(), { early: true }));
    let size = 0; const out = fs.createWriteStream(dest);
    req.on('data', (c) => { size += c.length; if (size > limit) { req.unpipe(out); out.destroy(); fs.rm(dest, () => {}); reject(tooBig()); } });
    req.on('aborted', () => { out.destroy(); fs.rm(dest, () => {}); reject(new Error('Upload bị huỷ')); });
    req.pipe(out);
    out.on('finish', resolve); out.on('error', reject); req.on('error', reject);
  });
}

// Video caps for live output: VP9 with alpha is decoded in software, so pixels x fps is what costs CPU in vMix/OBS.
const VIDEO_CAP = { max: 1080, fps: 30 };
function probeVideo(file) {
  try {
    const probe = path.join(path.dirname(FFMPEG), process.platform === 'win32' ? 'ffprobe.exe' : 'ffprobe');
    const j = JSON.parse(execFileSync(probe, ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height,r_frame_rate:format=duration', '-of', 'json', file], { encoding: 'utf8', windowsHide: true }));
    const st = j.streams?.[0] || {}; const [n, d] = String(st.r_frame_rate || '0/1').split('/').map(Number);
    return { w: st.width || 0, h: st.height || 0, fps: d ? Math.round(n / d * 100) / 100 : 0, duration: parseFloat(j.format?.duration) || 0 };
  } catch { return null; }
}
const needsOptimize = (a) => a && a.type === 'video' && (Math.max(a.w || 0, a.h || 0) > VIDEO_CAP.max || (a.fps || 0) > VIDEO_CAP.fps + 0.5);
const fileOf = (url) => path.join(ASSETS, decodeURIComponent(url.replace('/assets/', '')));
const urlOf = (file) => `/assets/${path.relative(ASSETS, file).split(path.sep).map(encodeURIComponent).join('/')}`;

// Re-encode to WebM VP9 keeping alpha. Used for .mov (ProRes) and for "optimize" (downscale to 1080 / 30fps).
function transcode(asset, src, { optimize = true } = {}) {
  const m = probeVideo(src) || {};
  const dest = src.replace(/\.(mov|webm|mp4)$/i, '') + (/\.webm$/i.test(src) ? '.opt.webm' : '.webm');
  const vf = [];
  if (optimize && Math.max(m.w || 0, m.h || 0) > VIDEO_CAP.max) vf.push(`scale='if(gte(iw,ih),${VIDEO_CAP.max},-2)':'if(gte(iw,ih),-2,${VIDEO_CAP.max})'`);
  const fpsArgs = optimize && (m.fps || 0) > VIDEO_CAP.fps + 0.5 ? ['-r', String(VIDEO_CAP.fps)] : [];
  const dec = /\.webm$/i.test(src) ? ['-c:v', 'libvpx-vp9'] : []; // libvpx decoder reads the WebM alpha channel
  const args = ['-y', ...dec, '-i', src, ...(vf.length ? ['-vf', vf.join(',')] : []), ...fpsArgs, '-c:v', 'libvpx-vp9', '-pix_fmt', 'yuva420p', '-b:v', '0', '-crf', '32',
    '-deadline', 'realtime', '-cpu-used', '5', '-row-mt', '1', '-an', '-progress', 'pipe:1', '-nostats', '-loglevel', 'error', dest];
  const a0 = store.db.assets.find((x) => x.id === asset.id); if (a0) { a0.status = 'converting'; a0.progress = 0; store.save(); toPanels({ type: 'assets', assets: store.db.assets }); }
  const p = spawn(FFMPEG, args, { windowsHide: true });
  let errTail = '', lastPush = 0;
  p.stderr.on('data', (d) => { errTail = (errTail + d).slice(-600); });
  p.stdout.on('data', (d) => {
    const mm = /out_time_us=(\d+)/.exec(String(d)); if (!mm || !m.duration) return;
    const pct = Math.min(99, Math.round(Number(mm[1]) / 1e6 / m.duration * 100));
    const a = store.db.assets.find((x) => x.id === asset.id);
    if (a && Date.now() - lastPush > 800) { a.progress = pct; lastPush = Date.now(); toPanels({ type: 'assetProgress', id: a.id, progress: pct }); }
  });
  p.on('close', (code) => {
    const a = store.db.assets.find((x) => x.id === asset.id); if (!a) { fs.rm(dest, () => {}); return; }
    delete a.progress;
    if (code !== 0) {
      fs.rm(dest, () => {});
      // a failed optimize keeps the original playable file; a failed .mov conversion is unusable
      a.status = /\.mov$/i.test(src) ? 'error' : 'ready';
      activity(`Xử lý video lỗi · ${a.name}: ${errTail.trim().slice(-160) || 'mã ' + code}`, 'error', 'ffmpeg');
    } else {
      const before = `${m.w}×${m.h} ${m.fps}fps`;
      a.status = 'ready'; a.file = urlOf(dest); fs.rm(src, () => {});
      if (a.poster) { fs.rm(fileOf(a.poster), () => {}); delete a.poster; }
      Object.assign(a, (({ w, h, fps }) => ({ w, h, fps }))(probeVideo(dest) || {}));
      activity(`Đã tối ưu video · ${a.name}: ${before} → ${a.w}×${a.h} ${a.fps}fps`, 'ok', 'ffmpeg');
      makePoster(a);
    }
    store.save(); toPanels({ type: 'assets', assets: store.db.assets }); refreshOnAir();
  });
}

// Still frame (PNG, keeps alpha) for a video asset: used wherever only a small picture fits (logos in bar/legend/leaderboard).
function makePoster(asset) {
  if (!FFMPEG || asset.type !== 'video' || asset.status !== 'ready') return;
  const src = path.join(ASSETS, decodeURIComponent(asset.file.replace('/assets/', '')));
  const out = src.replace(/\.(webm|mp4)$/i, '') + '.poster.png';
  // libvpx-vp9 decoder is needed to read the WebM alpha channel; take a frame at 30% of the clip (usually a good pose)
  const dec = /\.webm$/i.test(src) ? ['-c:v', 'libvpx-vp9'] : [];
  let dur = 0;
  try { dur = parseFloat(execFileSync(path.join(path.dirname(FFMPEG), process.platform === 'win32' ? 'ffprobe.exe' : 'ffprobe'), ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', src], { encoding: 'utf8', windowsHide: true })) || 0; } catch {}
  const p = spawn(FFMPEG, ['-y', '-ss', String((dur * 0.3).toFixed(2)), ...dec, '-i', src, '-frames:v', '1', '-vf', 'scale=512:-1', out], { windowsHide: true });
  p.on('close', (code) => {
    const a = store.db.assets.find((x) => x.id === asset.id); if (!a || code !== 0) return;
    a.poster = asset.file.replace(/\.(webm|mp4)$/i, '') + '.poster.png';
    store.save(); toPanels({ type: 'assets', assets: store.db.assets }); refreshOnAir();
  });
}

// Re-send every on-air graphic (asset names/files or layouts changed).
function refreshOnAir() { for (const mo of MODES) if (onAir[mo]) update(onAir[mo], 'auto'); }

// ---------------- FF Stats API (esports stats REST API) ----------------
// The API's SQL fails on undefined bind params when neither a series nor dates are given: always send a date range.
function ffScope(q = {}) {
  const out = { tournament_series: q.tournament_series || q.series || '', round: q.round || '', start_date: q.start_date || '', end_date: q.end_date || '' };
  if (!out.start_date || !out.end_date) {
    const ymd = (d) => new Date(d.getTime() + 7 * 3600e3).toISOString().slice(0, 10); // Asia/Ho_Chi_Minh
    const now = new Date();
    out.end_date = out.end_date || ymd(now);
    out.start_date = out.start_date || ymd(new Date(now.getTime() - 30 * 86400e3));
  }
  return out;
}
// Image fields from the API must be real URLs: sheets often say "NA", "-", "none" for "no picture" (shown as a broken image)
const isImgUrl = (u) => typeof u === 'string' && /^(https?:\/\/|\/\/|\/|data:image\/)/i.test(u.trim());
function cleanImages(v) {
  if (Array.isArray(v)) { v.forEach(cleanImages); return v; }
  if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) {
    if (typeof x === 'string' && /^(avatar|portrait|logo|image|image_url|imageUrl|photo)$/i.test(k) && !isImgUrl(x)) v[k] = null;
    else if (x && typeof x === 'object') cleanImages(x);
  }
  return v;
}
const ffapiPublic = () => { const f = store.db.settings.ffapi || {}; return { baseUrl: f.baseUrl || '', hasToken: !!f.token }; };
async function ffapiGet(pathname, params = {}) {
  const f = store.db.settings.ffapi || {};
  if (!f.baseUrl) throw new Error('Chưa nhập địa chỉ FF Stats API');
  const u = new URL(f.baseUrl + pathname);
  for (const [k, v] of Object.entries(params)) if (v != null && v !== '') u.searchParams.set(k, v);
  const ctrl = new AbortController(); const t = setTimeout(() => ctrl.abort(), 15000);
  try {
    const r = await fetch(u, { headers: f.token ? { Authorization: `Bearer ${f.token}` } : {}, signal: ctrl.signal });
    const text = await r.text(); let j = null; try { j = JSON.parse(text); } catch {}
    if (r.status === 401) throw new Error('Sai token (401 Unauthorized)');
    if (r.status === 503 && /ESPORTS_API_SECRET/.test(text)) throw new Error('Server API chưa đặt ESPORTS_API_SECRET (503)');
    if (!r.ok) throw new Error(j?.error || `HTTP ${r.status}`);
    if (!j) throw new Error('Phản hồi không phải JSON');
    return cleanImages(j);
  } catch (e) { throw new Error(e.name === 'AbortError' ? 'Quá thời gian chờ (15 giây)' : (e.cause?.code || e.message)); }
  finally { clearTimeout(t); }
}
// One account (UID) can be used by different players in different tournaments, so a registry player is tied to a UID
// only inside one tournament: player.uids = [{ uid, t }] with t = scopeKey(...) of the tournament it was synced from.
const scopeKey = (o) => (o?.mode === 'cs' ? 'cs:' + normName(o.tournament || '') : 'br:' + normName(o?.series || o?.tournament_series || ''));
const hasBinding = (p, uid, t) => (p.uids || []).some((b) => b.uid === String(uid) && b.t === t);
// leaderboard JSON -> registry merge. Team key = short name; player key = player_id (uid), else team + ign.
function mergeRosterFromApi(j, t) {
  let nt = 0, np = 0, renamed = 0;
  const teamById = {};
  for (const t of Object.values(j.teams || {})) {
    const short = String(t.short || '').trim(); if (!short) continue;
    let team = store.db.teams.find((x) => x.short.toLowerCase() === short.toLowerCase());
    if (!team) { team = { id: store.newId('t'), name: t.name || short, short, aliases: '', color: '', logo: '', character: '' }; store.db.teams.push(team); nt++; }
    if (!team.name || team.name === team.short) team.name = t.name || team.name;
    if (t.logo) team.logoUrl = t.logo; // remote logo, used when no library logo is picked/found
    team.apiId = t.id; teamById[t.id] = team;
  }
  for (const pl of j.players || []) {
    const team = teamById[pl.team_id]; const ign = String(pl.ign || '').trim(); if (!ign) continue;
    const uid = String(pl.player_id || '');
    let x = (uid && store.db.players.find((y) => hasBinding(y, uid, t))) || store.db.players.find((y) => team && y.teamId === team.id && y.ign.toLowerCase() === ign.toLowerCase());
    if (!x) { x = { id: store.newId('p'), teamId: team?.id || '', ign, uid: String(pl.player_id || ''), role: pl.role || '', aliases: '', photo: '', photoUrl: '', apiIgn: ign }; store.db.players.push(x); np++; }
    else if (x.ign !== ign && (x.apiIgn != null ? x.ign === x.apiIgn : !!x.uid)) { // API now has a (mapped) name and the operator never renamed this player
      x.aliases = [...new Set([...String(x.aliases || '').split(',').map((a) => a.trim()).filter(Boolean), x.ign])].join(', ');
      x.ign = ign; renamed++;
    }
    x.apiIgn = ign;
    if (pl.images?.avatar) x.photoUrl = pl.images.avatar;
    if (!x.role && pl.role) x.role = pl.role;
    if (!x.uid && uid) x.uid = uid;
    if (uid && !hasBinding(x, uid, t)) { // the account now belongs to this player in this tournament
      for (const y of store.db.players) if (y !== x && hasBinding(y, uid, t)) y.uids = y.uids.filter((b) => !(b.uid === uid && b.t === t));
      x.uids = [...(x.uids || []), { uid, t }];
    }
    if (!x.teamId && team) x.teamId = team.id;
  }
  store.save();
  return { teams: nt, players: np, renamed, totalTeams: Object.keys(j.teams || {}).length, totalPlayers: (j.players || []).length };
}

// Registry player with this API uid: its team + ign is the on-air name (renamed in 👤 Tuyển thủ wins over the API).
const regByUid = (uid, t) => (uid ? store.db.players.find((p) => hasBinding(p, uid, t)) : null);
function apiLabel(src, uid, short, ign) {
  const r = regByUid(uid, scopeKey(src));
  const name = r?.ign || ign;
  const sh = (r && store.db.teams.find((t) => t.id === r.teamId)?.short) || short;
  if (src.labelFormat === 'ign') { const tag = /^([^.\s]{1,12})\./.exec(name)?.[1]; return tag && sh && normName(tag) === normName(sh) ? name.slice(tag.length + 1) : name; }
  return !sh ? name : teamIgn(sh, name);
}
// registry player id for an API uid in this source's tournament: lets the chart find the right photo even when two players share a name
const pidOf = (src, uid) => regByUid(uid, scopeKey(src))?.id || null;
// Photos the API now returns for players already in the registry (matched by uid): keep them in sync without a manual roster sync.
function syncApiPhotos(list, t) {
  let changed = false;
  for (const pl of list || []) {
    const r = regByUid(pl.player_id, t); const u = pl.images?.avatar;
    if (r && u && r.photoUrl !== u) { r.photoUrl = u; changed = true; }
  }
  if (changed) { store.save(); toPanels({ type: 'players', players: store.db.players }); }
}
// "<TEAM>.<IGN>" without doubling a team tag the API already left in the name (e.g. ign "AGAL.SAIFA")
const teamIgn = (short, ign) => { const n = String(ign || ''); if (!short) return n; const tag = /^([^.\s]{1,12})\./.exec(n)?.[1]; return tag && normName(tag) === normName(short) ? n : `${short}.${n}`; };
// ---------- picked teams / players: src.pick = [{ id, label }] taken from /api/ffapi/candidates (API ids), display order ----------
const picks = (src) => (Array.isArray(src.pick) ? src.pick : []).filter((x) => x && typeof x === 'object' && (x.id || x.label));
const sameLabel = (a, b) => normName(a) && normName(a) === normName(b);
const findPickedPlayer = (list, e, shortOf) => list.find((x) => (e.id && String(x.player_id) === String(e.id)) || sameLabel(teamIgn(shortOf(x), x.ign), e.label));
const findPickedTeam = (list, e) => list.find((x) => (e.id && String(x.team_id ?? x.id) === String(e.id)) || sameLabel(x.short, e.label) || sameLabel(x.name, e.label));
const pickLabel = (src, e) => (src.labelFormat === 'ign' ? String(e.label).replace(/^[^.\s]{1,12}\./, '') : e.label);
const pickNote = (missing) => (missing.length ? `Không có số liệu: ${missing.join(', ')}` : '');

// ---------- Clash Squad (/api/v1/esports/clash/*) ----------
// source.mode === 'cs'. Views: standings (teams), players (leaderboard), match (score of latest / given match), matchPlayers.
const CS_TEAM_COLS = { wins: 'Thắng', losses: 'Thua', round_diff: 'Hiệu số', rounds_won: 'Round thắng', rounds_lost: 'Round thua', kills: 'Hạ gục', damage: 'Sát thương', matches: 'Số trận' };
const CS_PLAYER_COLS = { kills: 'Hạ gục', deaths: 'Chết', kd: 'K/D', damage: 'Sát thương', knock_down: 'Knock', rescue: 'Cứu', headshot_pct: 'Headshot %' };
const CS_MATCH_COLS = { score: 'Round', kills: 'Hạ gục', damage: 'Sát thương' };
const csList = (v, def) => String(v || def).split(',').map((s) => s.trim()).filter(Boolean);
// Only the CS tournament: start_date/end_date in a source belong to the BR series picked earlier and would filter the CS round out.
const csScope = (src) => ({ tournament: src.tournament || '', start_date: src.csStart || '', end_date: src.csEnd || '' });
const emptyNote = (j, what) => { const f = j?.meta?.filters || {}; return `API không trả ${what} nào cho "${f.tournament || '?'}" (${f.start_date || '?'} → ${f.end_date || '?'})`; };
const csLabel = (src, short, ign) => (src.labelFormat === 'ign' || !short ? ign : teamIgn(short, ign));
async function csMatch(src) {
  let id = String(src.matchId || '').trim();
  if (!id) { // latest match of the tournament
    const list = await ffapiGet('/api/v1/esports/clash/matches', { ...csScope(src), limit: 1 });
    id = list.matches?.[0]?.match_id;
    if (!id) throw new Error('Giải này chưa có trận nào');
  }
  return ffapiGet(`/api/v1/esports/clash/match/${encodeURIComponent(id)}`);
}
// The CS source has no death count: older API builds send deaths = 0 and K/D = kills for everyone. When no player in
// the response has a death, deaths and K/D are unknown (NaN → column hidden by dropEmptyCols), never 0 / "K/D = kills".
const csDeathsUnknown = (list, deathsOf) => (list || []).length > 0 && list.every((p) => !(Number(deathsOf(p)) > 0));
const csVal = (v, k, unknown) => (unknown && (k === 'deaths' || k === 'kd') ? NaN : Number(v ?? NaN));
async function csSource(src) {
  const view = src.csView || 'standings';
  if (view === 'standings') {
    const cols = csList(src.csTeamCols, 'wins,round_diff,kills').filter((k) => CS_TEAM_COLS[k]);
    if (src.pickOn && picks(src).length) {
      const j = await ffapiGet('/api/v1/esports/clash/standings', { ...csScope(src), limit: 100 });
      const rows = [], missing = [];
      for (const e of picks(src)) { const t = findPickedTeam(j.teams || [], e); if (t) rows.push([t.short || t.name, ...cols.map((k) => Number(t[k] ?? NaN))]); else missing.push(e.label); }
      return { columns: cols.map((k) => CS_TEAM_COLS[k]), rows, note: pickNote(missing), sort: 'keep' };
    }
    const j = await ffapiGet('/api/v1/esports/clash/standings', { ...csScope(src), limit: src.limit || 12 });
    return { columns: cols.map((k) => CS_TEAM_COLS[k]), rows: (j.teams || []).map((t) => [t.short || t.name, ...cols.map((k) => Number(t[k] ?? NaN))]), note: (j.teams || []).length ? '' : emptyNote(j, 'đội'), sort: 'keep' };
  }
  if (view === 'players') {
    const cols = csList(src.csMetrics, 'kills').filter((k) => CS_PLAYER_COLS[k]);
    if (src.pickOn && picks(src).length) {
      const j = await ffapiGet('/api/v1/esports/clash/leaderboard', { ...csScope(src), metric: src.csMetric || cols[0], limit: 50 });
      const rows = [], missing = [], pids = [];
      const noDeaths = csDeathsUnknown(j.players, (p) => p.stats?.deaths?.value);
      syncApiPhotos(j.players, scopeKey(src));
      for (const e of picks(src)) { const pl = findPickedPlayer(j.players || [], e, (x) => x.team_short); if (pl) pids.push(pidOf(src, pl.player_id)); if (pl) rows.push([regByUid(pl.player_id, scopeKey(src)) ? apiLabel(src, pl.player_id, pl.team_short, pl.ign) : pickLabel(src, e), ...cols.map((k) => csVal(pl.stats?.[k]?.value, k, noDeaths))]); else missing.push(e.label); }
      return { columns: cols.map((k) => CS_PLAYER_COLS[k]), rows, pids, note: pickNote(missing), sort: cols.indexOf(src.csMetric || cols[0]) >= 0 ? cols.indexOf(src.csMetric || cols[0]) : 'keep' };
    }
    const j = await ffapiGet('/api/v1/esports/clash/leaderboard', { ...csScope(src), metric: src.csMetric || cols[0], limit: src.limit || 10 });
    const noDeaths = csDeathsUnknown(j.players, (p) => p.stats?.deaths?.value);
    syncApiPhotos(j.players, scopeKey(src));
    return { columns: cols.map((k) => CS_PLAYER_COLS[k]), rows: (j.players || []).map((pl) => [apiLabel(src, pl.player_id, pl.team_short, pl.ign), ...cols.map((k) => csVal(pl.stats?.[k]?.value, k, noDeaths))]), pids: (j.players || []).map((pl) => pidOf(src, pl.player_id)), photos: (j.players || []).map((pl) => pl.images?.avatar || null), note: (j.players || []).length ? '' : emptyNote(j, 'tuyển thủ'), sort: cols.indexOf(src.csMetric || cols[0]) >= 0 ? cols.indexOf(src.csMetric || cols[0]) : 'keep' };
  }
  const j = await csMatch(src);
  const m = j.match || {};
  if (view === 'match') { // two rows A/B: ready for the Versus chart
    const cols = csList(src.csMatchCols, 'score,kills,damage').filter((k) => CS_MATCH_COLS[k]);
    return { columns: cols.map((k) => CS_MATCH_COLS[k]), rows: [m.team_a, m.team_b].filter(Boolean).map((t) => [t.short || t.name, ...cols.map((k) => Number(t[k] ?? NaN))]) };
  }
  // matchPlayers
  const cols = csList(src.csMetrics, 'kills,deaths,damage').filter((k) => CS_PLAYER_COLS[k]);
  const shortOf = { [m.team_a?.team_id]: m.team_a?.short, [m.team_b?.team_id]: m.team_b?.short };
  syncApiPhotos(j.players, scopeKey(src));
  const noDeaths = csDeathsUnknown(j.players, (p) => p.deaths);
  const list = (j.players || []).map((pl) => ({ pid: pidOf(src, pl.player_id), row: [apiLabel(src, pl.player_id, shortOf[pl.team_id], pl.ign), ...cols.map((k) => csVal(pl[k], k, noDeaths))] }))
    .sort((a, b) => (b.row[1] || 0) - (a.row[1] || 0)).slice(0, src.limit || 10);
  return { columns: cols.map((k) => CS_PLAYER_COLS[k]), rows: list.map((x) => x.row), pids: list.map((x) => x.pid), sort: 'keep' };
}
// CS standings + leaderboard -> same merge as BR (teams keyed by short, players by uid / team+ign).
async function csRosterPayload(q) {
  const [st, lb] = await Promise.all([
    ffapiGet('/api/v1/esports/clash/standings', { ...csScope(q), limit: 100 }),
    ffapiGet('/api/v1/esports/clash/leaderboard', { ...csScope(q), metric: 'kills', limit: 50 }),
  ]);
  const teams = {};
  for (const t of st.teams || []) teams[t.team_id] = { id: t.team_id, short: t.short, name: t.name, logo: t.logo };
  for (const pl of lb.players || []) if (pl.team_id && !teams[pl.team_id]) teams[pl.team_id] = { id: pl.team_id, short: pl.team_short, name: pl.team_short, logo: null };
  return { teams, players: (lb.players || []).map((pl) => ({ team_id: pl.team_id, ign: pl.ign, player_id: pl.player_id, images: pl.images })) };
}

// ---------- Bar race by game / day: frames = Game 1, 2, 3… or days; one metric; cumulative by default ----------
const raceOn = (src) => src.chartType === 'barrace' && ['game', 'day'].includes(src.raceBy);
const matchCache = new Map(); // match_id -> { at, j }: finished matches never change, the latest ones are refreshed
async function csMatchDetail(id, fresh) {
  const c = matchCache.get(id);
  if (c && (!fresh || Date.now() - c.at < 30e3)) return c.j;
  const j = await ffapiGet(`/api/v1/esports/clash/match/${encodeURIComponent(id)}`);
  matchCache.set(id, { at: Date.now(), j }); return j;
}
async function mapLimit(list, n, fn) { const out = new Array(list.length); let i = 0; await Promise.all(Array.from({ length: Math.min(n, list.length) }, async () => { while (i < list.length) { const k = i++; out[k] = await fn(list[k], k); } })); return out; }
const ddmm = (d) => { const [, m, dd] = String(d).slice(0, 10).split('-'); return dd && m ? `${dd}/${m}` : String(d); };
const RATIO = new Set(['kd', 'headshot_pct', 'rating']);
// entities: Map key -> { label, inc: number[] (value in each frame), extra } ; returns the table for the chart
function raceTable(frames, ents, metric, cumulative, nameOf, note) {
  const rows = []; const pidByLabel = new Map(); const photoByLabel = new Map();
  for (const e of ents.values()) {
    let acc = 0, accA = 0, accB = 0, seen = 0;
    const vals = frames.map((_, f) => {
      const v = e.inc[f];
      if (metric === 'kd' || (metric === 'headshot_pct' && e.a?.some((x) => x != null))) {
        const k = metric === 'kd' ? 1 : 100, d = metric === 'kd' ? 100 : 10;
        accA += e.a?.[f] || 0; accB += e.b?.[f] || 0;
        return cumulative ? Math.round(accA / Math.max(1, accB) * k * d) / d : (e.a?.[f] != null ? Math.round((e.a[f] || 0) / Math.max(1, e.b[f] || 0) * k * d) / d : 0);
      }
      if (RATIO.has(metric)) { if (v != null) { acc += v; seen++; } return cumulative ? (seen ? Math.round(acc / seen * 10) / 10 : 0) : (v ?? 0); }
      acc += v || 0; return cumulative ? acc : (v || 0);
    });
    rows.push([e.label, ...vals]); pidByLabel.set(e.label, e.pid || null); photoByLabel.set(e.label, e.photo || null);
  }
  rows.sort((a, b) => (b[b.length - 1] || 0) - (a[a.length - 1] || 0));
  return { columns: frames, rows, pids: rows.map((r) => pidByLabel.get(r[0]) || null), photos: rows.map((r) => photoByLabel.get(r[0]) || null), sort: 'keep', note: note || `Bar race theo ${nameOf} · ${frames.length} mốc${cumulative ? ' · cộng dồn' : ''}` };
}
const pickFilter = (src, id, label) => !(src.pickOn && picks(src).length) || picks(src).some((e) => (e.id && String(e.id) === String(id)) || sameLabel(e.label, label));
async function csRace(src) {
  const list = await ffapiGet('/api/v1/esports/clash/matches', { ...csScope(src), limit: 300, order: 'asc' });
  const ms = list.meta?.order === 'oldest_first' ? (list.matches || []).slice() : (list.matches || []).slice().reverse();
  if (!ms.length) return { columns: [], rows: [], note: emptyNote(list, 'trận') };
  const details = await mapLimit(ms, 6, (m, i) => csMatchDetail(m.match_id, i >= ms.length - 2));
  const byDay = src.raceBy === 'day';
  const frameOf = []; const frames = [];
  ms.forEach((m, i) => { const label = byDay ? ddmm(m.date) : `Game ${i + 1}`; if (frames.at(-1) !== label) frames.push(label); frameOf[i] = frames.length - 1; });
  const players = ['players', 'matchPlayers'].includes(src.csView);
  const metric = players ? (src.csMetric || csList(src.csMetrics, 'kills')[0]) : csList(src.csTeamCols, 'wins')[0];
  const ents = new Map();
  const ent = (key, label) => { if (!ents.has(key)) ents.set(key, { label, inc: frames.map(() => null), a: frames.map(() => null), b: frames.map(() => null) }); return ents.get(key); };
  const add = (e, f, v) => { e.inc[f] = (e.inc[f] || 0) + v; };
  details.forEach((j, i) => {
    const f = frameOf[i]; const m = j.match || {}; const A = m.team_a || {}, B = m.team_b || {};
    if (!players) {
      for (const [t, o] of [[A, B], [B, A]]) {
        if (!t.team_id) continue;
        const label = t.short || t.name; if (!pickFilter(src, t.team_id, label)) continue;
        const sc = Number(t.score) || 0, so = Number(o.score) || 0;
        const v = { wins: m.winner_team_id === t.team_id ? 1 : 0, losses: m.winner_team_id && m.winner_team_id !== t.team_id ? 1 : 0, rounds_won: sc, rounds_lost: so, round_diff: sc - so, kills: Number(t.kills) || 0, damage: Number(t.damage) || 0, matches: 1 }[metric] ?? 0;
        add(ent(t.team_id, label), f, v);
      }
      return;
    }
    const shortOf = { [A.team_id]: A.short, [B.team_id]: B.short };
    for (const pl of j.players || []) {
      const label = apiLabel(src, pl.player_id, shortOf[pl.team_id], pl.ign);
      if (!pickFilter(src, pl.player_id, label)) continue;
      const e = ent(String(pl.player_id), label); e.pid = pidOf(src, pl.player_id); e.photo = e.photo || pl.images?.avatar || null;
      if (metric === 'kd') { e.a[f] = (e.a[f] || 0) + (Number(pl.kills) || 0); e.b[f] = (e.b[f] || 0) + (Number(pl.deaths) || 0); e.inc[f] = 0; continue; }
      const v = Number(pl[metric]); if (!Number.isFinite(v)) continue;
      if (RATIO.has(metric)) e.inc[f] = e.inc[f] == null ? v : (e.inc[f] + v) / 2; else add(e, f, v);
    }
  });
  return raceTable(frames, ents, metric, src.raceCum !== false, byDay ? 'ngày' : 'game');
}
const brDayCache = new Map(); // finished days never change
const BR_GAME_METRIC = { kills: 'kills', damage: 'damage', booyah: 'booyah', headshot_pct: 'headshot_pct', matches: 'matches', damage_per_match: 'damage_per_match' };
async function brGameRace(src) {
  const sc = ffScope(src); const asked = src.metric || String(src.metrics || 'kills').split(',')[0].trim();
  const metric = BR_GAME_METRIC[asked] || 'kills';
  const j = await ffapiGet('/api/v1/esports/matches', { ...sc, include_players: 1, limit: 300 });
  const ms = j.matches || [];
  if (!ms.length) return { columns: [], rows: [], note: 'Không có game nào trong phạm vi này' };
  const teamMode = src.pickOn && src.pickKind === 'team';
  // parallel lobbies (same day + same game label, e.g. two groups playing GAME 1 together) form one frame
  const frameOf = new Map(); const frames = [];
  for (const m of ms) { const k = m.game_label ? `${m.date}|${String(m.game_label).trim().toLowerCase()}` : m.match_id; if (!frameOf.has(k)) { frameOf.set(k, frames.length); frames.push(`Game ${frames.length + 1}`); } m._f = frameOf.get(k); }
  const ents = new Map();
  const ent = (key, label) => { if (!ents.has(key)) ents.set(key, { label, inc: frames.map(() => null), a: frames.map(() => null), b: frames.map(() => null) }); return ents.get(key); };
  const add = (arr, f, v) => { arr[f] = (arr[f] || 0) + (Number(v) || 0); };
  ms.forEach((m) => {
    const f = m._f;
    const teams = new Map((m.teams_detail || []).map((t) => [t.team_id, t]));
    if (teamMode) {
      for (const t of teams.values()) {
        const label = t.short || t.name; if (!pickFilter(src, t.team_id, label)) continue;
        const e = ent(String(t.team_id), label);
        const tp = (m.players || []).filter((p) => p.team_id === t.team_id);
        const v = { kills: t.kills, damage: t.damage, booyah: t.booyah ? 1 : 0, matches: 1, damage_per_match: t.damage }[metric];
        if (metric === 'headshot_pct') { add(e.a, f, tp.reduce((s, p) => s + (p.headshots || 0), 0)); add(e.b, f, tp.reduce((s, p) => s + (p.kills || 0), 0)); e.inc[f] = 0; continue; }
        add(e.inc, f, v);
      }
      return;
    }
    for (const p of m.players || []) {
      const short = teams.get(p.team_id)?.short || '';
      const label = apiLabel(src, p.player_id, short, p.ign);
      if (!pickFilter(src, p.player_id, label)) continue;
      const e = ent(String(p.player_id), label); e.pid = pidOf(src, p.player_id); e.photo = e.photo || p.images?.avatar || null;
      if (metric === 'headshot_pct') { add(e.a, f, p.headshots); add(e.b, f, p.kills); e.inc[f] = 0; continue; }
      add(e.inc, f, { kills: p.kills, damage: p.damage, booyah: teams.get(p.team_id)?.booyah ? 1 : 0, matches: 1, damage_per_match: p.damage }[metric]);
    }
  });
  const cumulative = src.raceCum !== false;
  const t = raceTable(frames, ents, metric, cumulative, 'game');
  if (metric === 'damage_per_match' && cumulative) { // running average over the games each one played
    for (const r of t.rows) { const e = [...ents.values()].find((x) => x.label === r[0]); let s = 0, c = 0; for (let f = 0; f < frames.length; f++) { if (e.inc[f] != null) { s += e.inc[f]; c++; } r[f + 1] = c ? Math.round(s / c) : 0; } }
    t.rows.sort((a, b) => (b[b.length - 1] || 0) - (a[a.length - 1] || 0)); t.pids = t.rows.map((r) => [...ents.values()].find((x) => x.label === r[0])?.pid || null); t.photos = t.rows.map((r) => [...ents.values()].find((x) => x.label === r[0])?.photo || null);
  }
  if (metric !== asked) t.note = `${t.note} · ${FF_METRIC_NAMES[asked] || asked} không có theo từng game, đang chạy Hạ gục`;
  return t;
}
async function brRace(src) {
  if (src.raceBy === 'game') {
    try { return await brGameRace(src); }
    catch (e) { if (!/404|not found/i.test(e.message)) throw e; } // API not deployed yet: fall back to days below
  }
  const gameAsked = src.raceBy === 'game';
  const sc = ffScope(src); const metric = src.metric || String(src.metrics || 'kills').split(',')[0].trim();
  const today = ffScope({}).end_date; const end = sc.end_date < today ? sc.end_date : today;
  const days = []; for (let d = new Date(sc.start_date + 'T00:00:00Z'); d.toISOString().slice(0, 10) <= end && days.length < 45; d = new Date(d.getTime() + 86400e3)) days.push(d.toISOString().slice(0, 10));
  if (!days.length) return { columns: [], rows: [], note: 'Khoảng ngày trống' };
  const cumulative = src.raceCum !== false;
  const lists = await mapLimit(days, 4, async (d) => {
    const q = { ...sc, start_date: cumulative ? sc.start_date : d, end_date: d, metric, limit: 50 };
    const key = JSON.stringify(q); if (d < today && brDayCache.has(key)) return brDayCache.get(key);
    const j = await ffapiGet('/api/v1/esports/leaderboard', q); if (d < today) brDayCache.set(key, j); return j;
  });
  const teamMode = src.pickOn && src.pickKind === 'team';
  // the API already returns totals per range: cumulative frames come straight from it; keep days where something changed
  const frames = [], snaps = [];
  lists.forEach((j, i) => {
    const snap = new Map(); const teams = j.teams || {};
    for (const pl of j.players || []) {
      const v = Number(pl.stats?.[metric]?.value); if (!Number.isFinite(v)) continue;
      const short = teams[pl.team_id]?.short || '';
      const key = teamMode ? String(pl.team_id) : String(pl.player_id);
      const label = teamMode ? (short || teams[pl.team_id]?.name || key) : apiLabel(src, pl.player_id, short, pl.ign);
      if (!pickFilter(src, key, label)) continue;
      const cur = snap.get(key); snap.set(key, { label, v: (cur?.v || 0) + v, n: (cur?.n || 0) + 1 });
    }
    if (RATIO.has(metric)) for (const x of snap.values()) x.v = Math.round(x.v / x.n * 100) / 100;
    const sig = JSON.stringify([...snap].map(([k, x]) => [k, x.v]));
    if (!snap.size || (cumulative && snaps.length && sig === snaps.at(-1).sig)) return; // no match that day
    frames.push(ddmm(days[i])); snaps.push({ snap, sig });
  });
  if (!frames.length) return { columns: [], rows: [], note: 'Không có trận nào trong khoảng ngày này' };
  const labels = new Map(); for (const { snap } of snaps) for (const [k, x] of snap) labels.set(k, x.label);
  const rows = [...labels].map(([k, label]) => [label, ...snaps.map(({ snap }, f) => { const x = snap.get(k); if (x) return x.v; if (!cumulative) return 0; for (let p = f - 1; p >= 0; p--) { const y = snaps[p].snap.get(k); if (y) return y.v; } return 0; })]);
  rows.sort((a, b) => (b[b.length - 1] || 0) - (a[a.length - 1] || 0));
  return { columns: frames, rows, sort: 'keep', note: `${gameAsked ? 'API BR chưa có số liệu từng game (cần deploy bản mới), đang chạy theo ngày · ' : 'Bar race theo ngày · '}${frames.length} ngày có trận${cumulative ? ' · cộng dồn' : ''}` };
}

// Graphic data source "ffapi": player leaderboard -> rows labelled "<TEAM>.<IGN>", one column per chosen metric.
const FF_METRIC_NAMES = { rating: 'Rating', kills: 'Hạ gục', damage: 'Sát thương', damage_per_match: 'ST/trận', booyah: 'Booyah', mvp: 'MVP', headshot_pct: 'Headshot %', matches: 'Số trận', kd: 'K/D' };
// Columns the API has no numbers for (every row empty, e.g. CS deaths / K/D: the CS source has no death count) are
// dropped instead of being drawn as 0, with a note saying which ones.
function dropEmptyCols(t) {
  if (!t || !Array.isArray(t.columns) || !Array.isArray(t.rows) || !t.rows.length) return t;
  const empty = t.columns.map((_, i) => t.rows.every((r) => !Number.isFinite(Number(r[i + 1])) || r[i + 1] === null));
  if (!empty.some(Boolean) || empty.every(Boolean)) return t;
  const keep = t.columns.map((_, i) => i).filter((i) => !empty[i]);
  const gone = t.columns.filter((_, i) => empty[i]);
  const sort = Number.isInteger(t.sort) ? (empty[t.sort] ? 0 : keep.indexOf(t.sort)) : t.sort;
  return { ...t, columns: keep.map((i) => t.columns[i]), rows: t.rows.map((r) => [r[0], ...keep.map((i) => r[i + 1])]), sort,
    note: [t.note, `API chưa có số liệu: ${gone.join(', ')} (đã ẩn cột)`].filter(Boolean).join(' · ') };
}
registerSource('ffapi', async (src) => {
  if (raceOn(src)) return src.mode === 'cs' ? csRace(src) : brRace(src);
  if (src.mode === 'cs') return dropEmptyCols(await csSource(src));
  const metrics = String(src.metrics || src.metric || 'kills').split(',').map((s) => s.trim()).filter(Boolean);
  if (src.pickOn && picks(src).length) {
    const j = await ffapiGet('/api/v1/esports/leaderboard', { ...ffScope(src), metric: src.metric || metrics[0], limit: 50 });
    const teamsById = j.teams || {}; const shortOf = (x) => teamsById[x.team_id]?.short || ''; const rows = [], missing = [];
    if (src.pickKind === 'team') { // BR has no team endpoint: sum the team's players in the top 50 (rating / % = average)
      for (const e of picks(src)) {
        const t = findPickedTeam(Object.values(teamsById), e);
        const mine = t ? (j.players || []).filter((pl) => pl.team_id === t.id) : [];
        if (!mine.length) { missing.push(e.label); continue; }
        rows.push([t.short || t.name, ...metrics.map((k) => { const vals = mine.map((pl) => Number(pl.stats?.[k]?.value)).filter(Number.isFinite); if (!vals.length) return NaN; const sum = vals.reduce((a, b) => a + b, 0); return ['rating', 'headshot_pct', 'kd'].includes(k) ? Math.round(sum / vals.length * 100) / 100 : sum; })]);
      }
      return { columns: metrics.map((k) => FF_METRIC_NAMES[k] || k), rows, note: pickNote(missing), sort: Math.max(0, metrics.indexOf(src.metric || metrics[0])) };
    }
    const pids = [];
    for (const e of picks(src)) {
      const pl = findPickedPlayer(j.players || [], e, shortOf);
      if (pl) { pids.push(pidOf(src, pl.player_id)); rows.push([regByUid(pl.player_id, scopeKey(src)) ? apiLabel(src, pl.player_id, shortOf(pl), pl.ign) : pickLabel(src, e), ...metrics.map((k) => { const v = pl.stats?.[k]?.value; return v == null ? NaN : Number(v); })]); continue; }
      if (e.id) { // outside the top 50: ask the player endpoint
        try {
          const d = await ffapiGet(`/api/v1/esports/player/${encodeURIComponent(e.id)}`, { ...ffScope(src) });
          const f2 = d.player?.full_stats || {};
          pids.push(pidOf(src, e.id)); rows.push([pickLabel(src, e), ...metrics.map((k) => (f2[k] == null ? NaN : Number(f2[k])))]); continue;
        } catch { /* fall through */ }
      }
      missing.push(e.label);
    }
    return { columns: metrics.map((k) => FF_METRIC_NAMES[k] || k), rows, pids, note: pickNote(missing), sort: Math.max(0, metrics.indexOf(src.metric || metrics[0])) };
  }
  const j = await ffapiGet('/api/v1/esports/leaderboard', { ...ffScope(src), metric: src.metric || metrics[0], limit: src.limit || 10 });
  const teams = j.teams || {};
  syncApiPhotos(j.players, scopeKey(src));
  const rows = (j.players || []).map((pl) => {
    const label = apiLabel(src, pl.player_id, teams[pl.team_id]?.short || '', pl.ign);
    return [label, ...metrics.map((k) => { const v = pl.stats?.[k]?.value; return v == null ? NaN : Number(v); })];
  });
  return { columns: metrics.map((k) => FF_METRIC_NAMES[k] || k), rows, pids: (j.players || []).map((pl) => pidOf(src, pl.player_id)), photos: (j.players || []).map((pl) => pl.images?.avatar || null), sort: Math.max(0, metrics.indexOf(src.metric || metrics[0])) };
});

// ---------------- activity log ----------------
const ACTIVITY = path.join(DATA, 'activity.log');
const recent = [];
function activity(text, level = '', who = '') {
  const e = { at: Date.now(), text, level, who };
  recent.push(e); if (recent.length > 300) recent.shift();
  fs.appendFile(ACTIVITY, `${new Date(e.at).toISOString()}\t${level || 'info'}\t${who}\t${text}\n`, () => {});
  toPanels({ type: 'log', ...e });
}
const nameOf = (id) => store.graphic(id)?.name || id;

// ---------------- program control ----------------
let lastTaken = null; // for TAKE NEXT (rundown order = graphics array order)
function take(graphicId, who) {
  const g = store.graphic(graphicId); if (!g) return { ok: false, error: 'Không tìm thấy graphic' };
  const mode = g.mode;
  const replacing = onAir[mode] && onAir[mode] !== g.id;
  onAir[mode] = g.id; lastTaken = g.id;
  program[mode] = payloadFor(g);
  toRenders(mode, { action: replacing ? 'swap' : 'show', mode, payload: program[mode] });
  if (!replacing) vmixOverlay(mode, true);
  broadcastState();
  activity(`TAKE ${mode.toUpperCase()} · ${g.name}`, 'ok', who);
  const list = store.db.graphics; const nx = list[(list.findIndex((x) => x.id === g.id) + 1) % list.length];
  if (nx && nx.id !== g.id) setTimeout(() => cue(nx.id), 1200); // after the in-animation, so it never competes with it
  return { ok: true, graphicId: g.id };
}
function update(graphicId, who) {
  const g = store.graphic(graphicId); if (!g) return { ok: false, error: 'Không tìm thấy graphic' };
  if (onAir[g.mode] !== g.id) return { ok: false, error: 'Graphic không On-Air' };
  program[g.mode] = payloadFor(g);
  toRenders(g.mode, { action: 'update', mode: g.mode, payload: program[g.mode] });
  if (who !== 'auto') activity(`UPDATE ${g.mode.toUpperCase()} · ${g.name}`, '', who);
  return { ok: true };
}
function out(mode, who) {
  if (!MODES.includes(mode)) return { ok: false, error: 'Mode không hợp lệ' };
  const was = onAir[mode];
  onAir[mode] = null; program[mode] = null;
  toRenders(mode, { action: 'hide', mode });
  vmixOverlay(mode, false);
  broadcastState();
  if (was) activity(`OUT ${mode.toUpperCase()} · ${nameOf(was)}`, '', who);
  return { ok: true };
}
// Warm the output page's caches (fonts, videos, logos) for a graphic without showing it.
function cue(graphicId) {
  const g = store.graphic(graphicId); if (!g) return { ok: false, error: 'Không tìm thấy graphic' };
  if (onAir[g.mode] === g.id) return { ok: true };
  toRenders(g.mode, { action: 'preload', mode: g.mode, payload: payloadFor(g) });
  return { ok: true };
}
function next(who) {
  const list = store.db.graphics;
  if (!list.length) return { ok: false, error: 'Chưa có graphic' };
  const i = list.findIndex((g) => g.id === lastTaken);
  return take(list[(i + 1) % list.length].id, who);
}
// ---------------- mascot callouts ----------------
// A character runs into a corner, says a short line in a speech bubble, then leaves. Own output (/render/mascot.html,
// its own vMix input) so it can play over L3 / Bug / Popup. Messages queue up and play one after another.
const mq = { current: null, queue: [], timer: null };
const mascotRenders = () => [...wss.clients].filter((c) => c.role === 'render' && c.mode === 'mascot' && c.readyState === 1).length;
const activeMascot = () => { const id = store.db.settings.mascot?.mascotId; const ok = store.db.mascots.filter((x) => x.status === 'ready'); return ok.find((x) => x.id === id) || ok[0] || null; };
const mascotProfile = (mc) => mc && { id: mc.id, src: mc.file, w: mc.w, h: mc.h, cues: mc.cues, box: mc.box, runsFrom: mc.runsFrom, head: mc.head ?? 0.24 };
const mascotState = () => ({ current: mq.current && { id: mq.current.id, text: mq.current.text, kicker: mq.current.kicker, at: mq.current.at },
  queue: mq.queue.map((x) => ({ id: x.id, label: x.label })), outputs: mascotRenders() });
const pushMascotState = () => toPanels({ type: 'mascotQueue', ...mascotState() });
function mascotPreload() { toRenders('mascot', { action: 'mascot-preload', mascot: mascotProfile(activeMascot()) }); }
function calloutText(item) { // filled in when it goes on air, so data tokens show the latest numbers
  const g = item.graphicId && store.graphic(item.graphicId);
  const gp = g ? payloadFor(g).graphic : null;
  return { text: fillTokens(item.text, gp).trim(), kicker: fillTokens(item.kicker ?? '', gp).trim() };
}
function mascotEnqueue(input, who) {
  const set = store.db.settings.mascot || {};
  const saved = input.calloutId ? store.db.callouts.find((c) => c.id === input.calloutId || (c.name && c.name.toLowerCase() === String(input.calloutId).toLowerCase())) : null;
  if (input.calloutId && !saved) return { ok: false, error: 'Không tìm thấy câu thông báo' };
  const given = Object.fromEntries(Object.entries(input).filter(([k, v]) => k !== 'calloutId' && v !== undefined && v !== null && v !== ''));
  const base = { ...(saved || {}), ...given };
  if (!String(base.text || '').trim()) return { ok: false, error: 'Chưa có nội dung' };
  if (!activeMascot()) return { ok: false, error: 'Chưa có character sẵn sàng. Tạo character trong 📣 Character.' };
  if (!mascotRenders()) return { ok: false, error: 'Chưa có output Character (Link Output → CHARACTER).' };
  const item = { id: store.newId('mq'), calloutId: saved?.id || null, label: (() => { try { return calloutText(base).text; } catch { return String(base.text); } })().slice(0, 60), // as it reads now
    text: String(base.text), kicker: base.kicker ?? set.kicker ?? '',
    graphicId: base.graphicId || '', corner: base.corner || set.corner, exit: base.exit || set.exit, size: Number(base.size) || Number(set.size) || 0.9,
    hold: Number(base.hold) || Number(set.hold) || 0, accent: base.accent || set.accent,
    offX: Number(base.offX ?? set.offX) || 0, offY: Number(base.offY ?? set.offY) || 0, entry: base.entry || set.entry || 'edge', bubbleSide: base.bubbleSide || set.bubbleSide || 'auto', who };
  mq.queue.push(item);
  pumpMascot();
  pushMascotState();
  return { ok: true, id: item.id, queued: mq.current?.id !== item.id, position: mq.queue.findIndex((x) => x.id === item.id) + 1 };
}
function pumpMascot() {
  if (mq.current || !mq.queue.length) return;
  const mc = activeMascot(); if (!mc || !mascotRenders()) return;
  const item = mq.queue.shift();
  const { text, kicker } = calloutText(item);
  mq.current = { ...item, text, kicker, at: Date.now() };
  toRenders('mascot', { action: 'mascot', item: { id: item.id, text, kicker, corner: item.corner, exit: item.exit, size: item.size, hold: item.hold, accent: item.accent, offX: item.offX, offY: item.offY, entry: item.entry, bubbleSide: item.bubbleSide }, mascot: mascotProfile(mc) });
  activity(`CHARACTER · ${text}`, 'ok', item.who);
  // safety net if no output reports back (closed, crashed): arrival + longest hold + exit + margin
  clearTimeout(mq.timer);
  mq.timer = setTimeout(() => mascotDone(item.id), ((mc.cues?.enterAt || 4) + (item.hold || 8) + 6) * 1000);
  pushMascotState();
}
function mascotDone(id) {
  if (!mq.current || mq.current.id !== id) return;
  clearTimeout(mq.timer); mq.current = null;
  pushMascotState();
  setTimeout(pumpMascot, 500); // short gap between two messages
}
function mascotStop(clear, who) {
  if (clear) mq.queue = [];
  if (mq.current) toRenders('mascot', { action: 'mascot-stop', id: mq.current.id });
  activity(clear ? 'CHARACTER · dừng, xoá hàng đợi' : 'CHARACTER · bỏ qua', '', who);
  pushMascotState();
  return { ok: true };
}
const mascotJobs = new Set();
async function analyzeMascot(mc) {
  const a = store.db.assets.find((x) => x.id === mc.assetId);
  const set = (fields) => { Object.assign(mc, fields); store.save(); toPanels({ type: 'mascots', mascots: store.db.mascots }); };
  if (!a || a.type !== 'video' || a.status !== 'ready') return set({ status: 'error', error: 'Video chưa sẵn sàng (đang chuyển đổi hoặc đã xoá)' });
  if (mascotJobs.has(mc.id)) return;
  mascotJobs.add(mc.id); set({ status: 'analyzing', error: '' });
  const dest = path.join(ASSETS, 'mascots', `${mc.id}-${Date.now().toString(36)}.webm`);
  try {
    const prof = await buildMascot(FFMPEG, fileOf(a.file), dest);
    if (mc.file) fs.rm(fileOf(mc.file), () => {});
    if (mc.pose) fs.rm(fileOf(mc.pose), () => {});
    const { posePath, ...rest } = prof;
    set({ ...rest, file: urlOf(dest), pose: posePath ? urlOf(posePath) : '', status: 'ready', error: '' });
    activity(`Character sẵn sàng · ${mc.name}: vào ${prof.cues.enterAt}s, lặp ${prof.cues.loopA}–${prof.cues.loopB}s, ${prof.w}×${prof.h}`, 'ok', 'ffmpeg');
    if (activeMascot()?.id === mc.id) mascotPreload();
  } catch (e) {
    fs.rm(dest, () => {});
    set({ status: 'error', error: String(e.message || e).slice(0, 200) });
    activity(`Character lỗi · ${mc.name}: ${String(e.message || e).slice(0, 160)}`, 'error', 'ffmpeg');
  } finally { mascotJobs.delete(mc.id); }
}

function findGraphic(q) { // id or (case-insensitive) name
  return store.graphic(q) || store.db.graphics.find((g) => g.name.toLowerCase() === String(q).toLowerCase());
}

// Apply a new data table to a graphic (connectors + webhook)
function applyTable(id, table) {
  const { columns, rows } = table;
  const g = store.graphic(id); if (!g) return { ok: false, error: 'Không tìm thấy graphic' };
  const patch = { id, rows, sortCol: table.sort ?? null, rowPids: Array.isArray(table.pids) && table.pids.some(Boolean) ? table.pids : null, rowPhotos: Array.isArray(table.photos) && table.photos.some(Boolean) ? table.photos : null };
  if (columns && columns.length) patch.columns = columns;
  const same = JSON.stringify(g.rows) === JSON.stringify(rows) && (!patch.columns || JSON.stringify(g.columns) === JSON.stringify(patch.columns)) && (g.sortCol ?? null) === patch.sortCol && JSON.stringify(g.rowPids ?? null) === JSON.stringify(patch.rowPids) && JSON.stringify(g.rowPhotos ?? null) === JSON.stringify(patch.rowPhotos);
  if (same) return { ok: true, changed: false };
  const ng = store.upsert('graphics', patch);
  toPanels({ type: 'graphic', graphic: ng });
  const live = onAir[ng.mode] === id && ng.autoUpdate !== false;
  if (live) update(id, 'auto');
  return { ok: true, changed: true, pushed: live };
}

// ---------------- connectors ----------------
const lastOk = new Map();
const connectors = createConnectorManager({
  onRows(id, table) { applyTable(id, table); },
  onStatus(id, status) {
    toPanels({ type: 'sourceStatus', id, status });
    if (!status.ok && lastOk.get(id) !== false) activity(`Nguồn dữ liệu lỗi · ${nameOf(id)}: ${status.error}`, 'error', 'connector');
    lastOk.set(id, status.ok);
  },
});
store.db.graphics.forEach((g) => connectors.sync(g));
if (FFMPEG) for (const a of store.db.assets.filter((x) => x.type === 'video' && x.status === 'ready' && !x.w)) Object.assign(a, (({ w, h, fps }) => ({ w, h, fps }))(probeVideo(fileOf(a.file)) || {}));
store.db.assets.filter((a) => a.type === 'video' && !a.poster).forEach((a) => makePoster(a)); // older video assets

// Webhook body -> { columns, rows }. Accepts:
//   {"rows":[["A",1],["B",2]], "columns":["Điểm"]}   {"value": 123}   {"data":{"A":1,"B":2}}   {"A":1,"B":2}   or CSV text
function parseIncoming(body) {
  if (typeof body === 'string') {
    const t = parseCSV(body);
    if (!t.length) throw new Error('CSV rỗng');
    const hasHeader = t[0].slice(1).some((c) => Number.isNaN(toNumber(c)));
    const rowsRaw = hasHeader ? t.slice(1) : t;
    const rows = rowsRaw.map((r) => [String(r[0]).trim(), ...r.slice(1).map(toNumber)]).filter((r) => Number.isFinite(r[1]));
    if (!rows.length) throw new Error('Không có dòng số liệu hợp lệ');
    return { columns: hasHeader ? t[0].slice(1) : [], rows };
  }
  if (Array.isArray(body.rows)) {
    const rows = body.rows.filter(Array.isArray).map((r) => [String(r[0] ?? ''), ...r.slice(1).map(toNumber)]).filter((r) => Number.isFinite(r[1]));
    if (!rows.length) throw new Error('Không có dòng số liệu hợp lệ');
    return { columns: body.columns || [], rows };
  }
  if (body.value != null && Number.isNaN(toNumber(body.value))) throw new Error('value không phải số');
  if (body.value != null) return { columns: [], rows: [[String(body.label ?? ''), toNumber(body.value)]] };
  const obj = body.data && typeof body.data === 'object' ? body.data : body;
  const rows = Object.entries(obj).map(([k, v]) => (Array.isArray(v) ? [k, ...v.map(toNumber)] : [k, toNumber(v)])).filter((r) => Number.isFinite(r[1]));
  if (!rows.length) throw new Error('Không đọc được dữ liệu');
  return { columns: body.columns || [], rows };
}

// ---------------- HTTP ----------------
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  const p = url.pathname; const m = req.method;
  try {
    if (p === '/') { res.writeHead(302, { Location: '/panel/' }); return res.end(); }

    if (p === '/api/bootstrap') {
      return send(res, 200, { graphics: store.db.graphics, kvs: store.db.kvs, fonts: store.fonts(), teams: store.db.teams, players: store.db.players, mascots: store.db.mascots, callouts: store.db.callouts, mascotQueue: mascotState(), ffapi: ffapiPublic(), assets: store.db.assets, ffmpeg: !!FFMPEG, maxAsset: MAX_ASSET, videoCap: VIDEO_CAP, settings: { ...store.db.settings, ffapi: undefined }, onAir, lastTaken,
        info: { ips: lanIPs(), port: PORT }, sourceStatus: Object.fromEntries(store.db.graphics.map((g) => [g.id, connectors.status(g.id)])) });
    }

    if (p === '/api/graphics' && m === 'POST') {
      const body = await readJSON(req);
      const g = store.upsert('graphics', { ...body, id: body.id || store.newId('g') });
      connectors.sync(g);
      toPanels({ type: 'graphic', graphic: g });
      return send(res, 200, g);
    }
    if (p.startsWith('/api/graphics/') && m === 'DELETE') {
      const id = p.split('/').pop();
      for (const mo of MODES) if (onAir[mo] === id) out(mo);
      connectors.stop(id); store.remove('graphics', id);
      toPanels({ type: 'graphicDeleted', id });
      return send(res, 200, { ok: true });
    }

    if (p === '/api/kvs' && m === 'POST') {
      const body = await readJSON(req);
      const kv = store.upsert('kvs', { ...body, id: body.id || store.newId('kv') });
      toPanels({ type: 'kv', kv });
      for (const mo of MODES) { const g = onAir[mo] && store.graphic(onAir[mo]); if (g && g.kvId === kv.id) update(g.id); } // live restyle
      return send(res, 200, kv);
    }
    if (p.startsWith('/api/kvs/') && m === 'DELETE') {
      const id = p.split('/').pop();
      if (store.db.kvs.length <= 1) return send(res, 400, { error: 'Phải còn ít nhất 1 KV' });
      store.remove('kvs', id);
      toPanels({ type: 'kvDeleted', id });
      return send(res, 200, { ok: true });
    }

    // Upload: POST /api/upload?kind=font|logo|bg|asset&name=<filename>[&family=<font>][&label=<asset name>][&assetKind=logo|player|video|other]
    // Body = raw file, streamed to disk (videos can be large).
    if (p === '/api/upload' && m === 'POST') {
      const kind = url.searchParams.get('kind');
      const rawName = url.searchParams.get('name') || 'file';
      const name = rawName.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/đ/g, 'd').replace(/Đ/g, 'D').replace(/[^\w.\- ]+/g, '_');
      const ext = path.extname(name).toLowerCase();
      const IMG = ['.png', '.jpg', '.jpeg', '.svg', '.webp'], VID = ['.webm', '.mp4', '.mov'];
      const okExt = kind === 'font' ? ['.ttf', '.otf', '.woff', '.woff2'] : kind === 'asset' ? [...IMG, ...VID] : IMG;
      if (!okExt.includes(ext)) return send(res, 400, { error: `Định dạng không hỗ trợ. Cho phép: ${okExt.join(', ')}` });
      if (ext === '.mov' && !FFMPEG) return send(res, 400, { error: 'File .mov (ProRes) không phát được trong trình duyệt/vMix Browser. Hãy xuất sang WebM (VP9, có alpha) hoặc MP4 (H.264), hoặc cài ffmpeg để app tự chuyển.' });
      const folder = { font: 'fonts', bg: 'backgrounds', asset: 'library' }[kind] || 'logos';
      const fname = `${Date.now().toString(36)}-${name.replace(/\s+/g, '_')}`;
      const dest = path.join(ASSETS, folder, fname);
      try { await streamToFile(req, dest, kind === 'asset' ? MAX_ASSET : 20 * 1024 * 1024); }
      catch (e) { res.setHeader('Connection', 'close'); return send(res, 413, { error: String(e.message || e) }); }
      const fileUrl = `/assets/${folder}/${encodeURIComponent(fname)}`;
      if (kind === 'font') {
        const family = (url.searchParams.get('family') || path.basename(name, ext)).trim();
        store.db.fonts = store.db.fonts.filter((f) => f.family !== family).concat({ family, file: fileUrl });
        store.save();
        toPanels({ type: 'fonts', fonts: store.fonts() });
        return send(res, 200, { family, file: fileUrl });
      }
      if (kind === 'asset') {
        const isVid = VID.includes(ext);
        const asset = { id: store.newId('a'), name: (url.searchParams.get('label') || path.basename(rawName, path.extname(rawName))).trim(), aliases: '',
          kind: url.searchParams.get('assetKind') || (isVid ? 'video' : 'logo'), type: isVid ? 'video' : 'image', file: fileUrl, status: 'ready', at: Date.now() };
        if (isVid && FFMPEG) Object.assign(asset, (({ w, h, fps }) => ({ w, h, fps }))(probeVideo(dest) || {}));
        if (ext === '.mov') { asset.status = 'converting'; setImmediate(() => transcode(asset, dest)); }
        else if (isVid && FFMPEG && needsOptimize(asset)) { asset.status = 'converting'; setImmediate(() => transcode(asset, dest)); }
        else if (isVid) setImmediate(() => makePoster(asset));
        store.db.assets.push(asset); store.save();
        toPanels({ type: 'assets', assets: store.db.assets });
        activity(`Thêm asset · ${asset.name}`, '', 'panel');
        return send(res, 200, asset);
      }
      return send(res, 200, { file: fileUrl });
    }
    if (p === '/api/assets' && m === 'POST') { // rename / aliases / kind
      const b = await readJSON(req);
      const a = store.db.assets.find((x) => x.id === b.id); if (!a) return send(res, 404, { error: 'Không tìm thấy asset' });
      for (const k of ['name', 'aliases', 'kind']) if (b[k] != null) a[k] = String(b[k]);
      store.save(); toPanels({ type: 'assets', assets: store.db.assets }); refreshOnAir();
      return send(res, 200, a);
    }
    // Team registry. POST /api/teams {team} upsert · POST /api/teams/bulk {teams:[...], mode:'merge'|'replace'} · DELETE /api/teams/<id>
    const cleanTeam = (t) => ({ id: t.id || store.newId('t'), name: String(t.name || '').trim(), short: String(t.short || '').trim(), aliases: String(t.aliases || '').trim(),
      color: /^#[0-9a-f]{6}$/i.test(t.color || '') ? t.color : '', logo: String(t.logo || ''), character: String(t.character || '') });
    const teamsChanged = () => { store.save(); toPanels({ type: 'teams', teams: store.db.teams }); refreshOnAir(); };
    if (p === '/api/teams' && m === 'POST') {
      const t = cleanTeam(await readJSON(req));
      if (!t.name && !t.short) return send(res, 400, { error: 'Cần tên hoặc tên viết tắt' });
      const i = store.db.teams.findIndex((x) => x.id === t.id);
      if (i >= 0) store.db.teams[i] = t; else store.db.teams.push(t);
      teamsChanged(); return send(res, 200, t);
    }
    if (p === '/api/teams/bulk' && m === 'POST') {
      const { teams = [], mode = 'merge' } = await readJSON(req);
      const incoming = teams.map(cleanTeam).filter((t) => t.name || t.short);
      if (mode === 'replace') store.db.teams = incoming;
      else for (const t of incoming) { // merge by short name (or full name)
        const key = (x) => (x.short || x.name).toLowerCase();
        const i = store.db.teams.findIndex((x) => key(x) === key(t));
        if (i >= 0) store.db.teams[i] = { ...store.db.teams[i], ...Object.fromEntries(Object.entries(t).filter(([k, v]) => v && k !== 'id')) }; else store.db.teams.push(t);
      }
      teamsChanged(); return send(res, 200, { ok: true, count: incoming.length, teams: store.db.teams });
    }
    if (p.startsWith('/api/teams/') && m === 'DELETE') {
      const id = p.split('/').pop(); store.db.teams = store.db.teams.filter((x) => x.id !== id);
      teamsChanged(); return send(res, 200, { ok: true });
    }
    // Players. Label convention on air: "<TEAM SHORT>.<IGN>" (e.g. HCM.Dragon).
    // POST /api/players {player} upsert · POST /api/players/bulk {players:[...], mode} · DELETE /api/players/<id>
    const cleanPlayer = (x) => ({ id: x.id || store.newId('p'), teamId: String(x.teamId || ''), ign: String(x.ign || '').trim(), uid: String(x.uid || '').trim(),
      role: String(x.role || '').trim(), aliases: String(x.aliases || '').trim(), photo: String(x.photo || ''), photoUrl: String(x.photoUrl || ''),
      apiIgn: x.apiIgn != null ? String(x.apiIgn) : '',
      uids: (Array.isArray(x.uids) ? x.uids : store.db.players.find((y) => y.id === x.id)?.uids || []).filter((b) => b && b.uid && b.t).map((b) => ({ uid: String(b.uid), t: String(b.t) })) }); // '' = saved by hand: a roster sync never renames it
    const playersChanged = () => { store.save(); toPanels({ type: 'players', players: store.db.players }); refreshOnAir(); };
    if (p === '/api/players' && m === 'POST') {
      const x = cleanPlayer(await readJSON(req));
      if (!x.ign) return send(res, 400, { error: 'Cần tên tuyển thủ (IGN)' });
      const i = store.db.players.findIndex((y) => y.id === x.id);
      if (i >= 0) store.db.players[i] = x; else store.db.players.push(x);
      playersChanged(); return send(res, 200, x);
    }
    if (p === '/api/players/bulk' && m === 'POST') {
      const { players = [], mode = 'merge' } = await readJSON(req);
      const incoming = players.map(cleanPlayer).filter((x) => x.ign);
      if (mode === 'replace') store.db.players = incoming;
      else for (const x of incoming) { // merge by uid, otherwise by team + ign
        const i = store.db.players.findIndex((y) => (x.uid && y.uid === x.uid) || (y.teamId === x.teamId && y.ign.toLowerCase() === x.ign.toLowerCase()));
        if (i >= 0) store.db.players[i] = { ...store.db.players[i], ...Object.fromEntries(Object.entries(x).filter(([k, v]) => v && k !== 'id')) }; else store.db.players.push(x);
      }
      playersChanged(); return send(res, 200, { ok: true, count: incoming.length, players: store.db.players });
    }
    if (p.startsWith('/api/players/') && m === 'DELETE') {
      const id = p.split('/').pop(); store.db.players = store.db.players.filter((y) => y.id !== id);
      playersChanged(); return send(res, 200, { ok: true });
    }

    // FF Stats API (/api/v1/esports/*). Settings hold base URL + Bearer token; the token never goes back to the browser.
    if (p === '/api/ffapi/settings' && m === 'POST') {
      const b = await readJSON(req); const cur = store.db.settings.ffapi || {};
      const baseUrl = String(b.baseUrl ?? cur.baseUrl ?? '').trim().replace(/\/+$/, '');
      const keepToken = b.token === undefined || b.token === '••••';
      // A saved token is only sent to the address it was entered for: changing the address without a new token clears it.
      store.db.settings.ffapi = { baseUrl, token: keepToken ? (baseUrl === (cur.baseUrl || '') ? (cur.token || '') : '') : String(b.token).trim() };
      store.save(); return send(res, 200, ffapiPublic());
    }
    // GET /api/ffapi/candidates?mode=br|cs&kind=player|team&series=&round=&tournament=&start_date=&end_date=
    if (p === '/api/ffapi/candidates') {
      const q = Object.fromEntries(url.searchParams); const out = [];
      try {
        if (q.mode === 'cs') {
          if (q.kind === 'team') { const j = await ffapiGet('/api/v1/esports/clash/standings', { ...csScope(q), limit: 100 }); for (const t of j.teams || []) out.push({ id: t.team_id, label: t.short || t.name, sub: t.name }); }
          else { const j = await ffapiGet('/api/v1/esports/clash/leaderboard', { ...csScope(q), metric: 'kills', limit: 50 }); for (const pl of j.players || []) out.push({ id: String(pl.player_id ?? ''), label: apiLabel({ mode: 'cs', tournament: q.tournament }, pl.player_id, pl.team_short, pl.ign), sub: `${pl.stats?.kills?.value ?? 0} hạ gục` }); }
        } else {
          const j = await ffapiGet('/api/v1/esports/leaderboard', { ...ffScope(q), metric: 'kills', limit: 50 });
          if (q.kind === 'team') for (const t of Object.values(j.teams || {})) out.push({ id: t.id, label: t.short || t.name, sub: t.name });
          else for (const pl of j.players || []) { const sh = j.teams?.[pl.team_id]?.short; out.push({ id: String(pl.player_id ?? ''), label: apiLabel({ mode: 'br', series: q.series }, pl.player_id, sh, pl.ign), sub: `${pl.stats?.kills?.value ?? 0} hạ gục` }); }
        }
        return send(res, 200, { ok: true, items: out });
      } catch (e) { return send(res, 200, { ok: false, error: String(e.message || e) }); }
    }
    if (p === '/api/ffapi/cs-tournaments') {
      try { const j = await ffapiGet('/api/v1/esports/clash/tournaments'); return send(res, 200, { ok: true, tournaments: j.tournaments || [] }); }
      catch (e) { return send(res, 200, { ok: false, error: /404/.test(e.message) ? 'Server API chưa có endpoint Clash Squad (cần deploy bản mới)' : String(e.message || e) }); }
    }
    if (p === '/api/ffapi/cs-matches') {
      try { const j = await ffapiGet('/api/v1/esports/clash/matches', { tournament: url.searchParams.get('tournament') || '', limit: 30 }); return send(res, 200, { ok: true, matches: j.matches || [] }); }
      catch (e) { return send(res, 200, { ok: false, error: String(e.message || e) }); }
    }
    if (p === '/api/ffapi/test') {
      try { const j = await ffapiGet('/api/v1/esports/tournaments'); return send(res, 200, { ok: true, tournaments: j.tournaments || [] }); }
      catch (e) { return send(res, 200, { ok: false, error: String(e.message || e) }); }
    }
    // Pull teams + players from a leaderboard scope into the registry (merge, never deletes).
    if (p === '/api/ffapi/sync-roster' && m === 'POST') {
      const q = await readJSON(req);
      try {
        if (q.mode === 'cs' && !q.tournament) return send(res, 200, { ok: false, error: 'Chọn giải Clash Squad trước' });
        const j = q.mode === 'cs' ? await csRosterPayload(q) : await ffapiGet('/api/v1/esports/leaderboard', { ...ffScope(q), limit: 50, metric: 'kills' });
        const r = mergeRosterFromApi(j, scopeKey(q));
        toPanels({ type: 'teams', teams: store.db.teams }); toPanels({ type: 'players', players: store.db.players }); refreshOnAir();
        activity(`Đồng bộ roster ${q.mode === 'cs' ? 'Clash Squad' : 'BR'} từ FF Stats API: ${r.teams} đội, ${r.players} tuyển thủ`, 'ok', 'ffapi');
        return send(res, 200, { ok: true, ...r });
      } catch (e) { return send(res, 200, { ok: false, error: String(e.message || e) }); }
    }

    if (p === '/api/assets/optimize' && m === 'POST') {
      const { id } = await readJSON(req); const a = store.db.assets.find((x) => x.id === id);
      if (!a || a.type !== 'video') return send(res, 404, { error: 'Không tìm thấy video' });
      if (!FFMPEG) return send(res, 400, { error: 'Cần ffmpeg để tối ưu video' });
      if (a.status !== 'ready') return send(res, 400, { error: 'Video đang được xử lý' });
      transcode(a, fileOf(a.file));
      return send(res, 200, { ok: true });
    }
    if (p.startsWith('/api/assets/') && m === 'DELETE') {
      const id = p.split('/').pop(); const a = store.db.assets.find((x) => x.id === id);
      if (!a) return send(res, 404, { error: 'Không tìm thấy asset' });
      store.db.assets = store.db.assets.filter((x) => x.id !== id); store.save();
      const f = path.join(ASSETS, decodeURIComponent(a.file.replace('/assets/', ''))); await fs.promises.rm(f, { force: true });
      if (a.poster) await fs.promises.rm(path.join(ASSETS, decodeURIComponent(a.poster.replace('/assets/', ''))), { force: true });
      toPanels({ type: 'assets', assets: store.db.assets }); refreshOnAir();
      return send(res, 200, { ok: true });
    }
    if (p === '/api/fonts' && m === 'DELETE') {
      const family = url.searchParams.get('family');
      store.db.fonts = store.db.fonts.filter((f) => f.family !== family); store.save();
      toPanels({ type: 'fonts', fonts: store.fonts() });
      return send(res, 200, { ok: true });
    }

    if (p === '/api/settings' && m === 'POST') {
      const { ffapi: _ignored, ...body } = await readJSON(req); // FF API config only via /api/ffapi/settings
      const prevMascot = store.db.settings.mascot?.mascotId, oldMascot = store.db.settings.mascot || {};
      store.db.settings = { ...store.db.settings, ...body };
      // mascot settings merge field by field (a panel only sends what it changed), then every panel gets the result
      store.db.settings.mascot = { ...oldMascot, ...(body.mascot || {}) }; store.save();
      if (body.mascot) toPanels({ type: 'mascotSettings', mascot: store.db.settings.mascot });
      if (store.db.settings.mascot.mascotId !== prevMascot) mascotPreload();
      return send(res, 200, { ...store.db.settings, ffapi: undefined }); // never echo the API token
    }
    if (p === '/api/vmix') return send(res, 200, await callVmix(url.searchParams.get('q') || ''));

    if (p === '/api/source/test' && m === 'POST') {
      try { return send(res, 200, { ok: true, ...(await connectors.test(await readJSON(req))) }); }
      catch (e) { return send(res, 200, { ok: false, error: String(e.message || e) }); }
    }

    // Program control — POST /api/program {action:'take'|'update', graphicId} | {action:'out', mode} | {action:'next'}
    if (p === '/api/program' && m === 'POST') {
      const b = await readJSON(req);
      const by = b.by || 'panel';
      const r = b.action === 'take' ? take(b.graphicId, by) : b.action === 'update' ? update(b.graphicId, by)
        : b.action === 'out' ? out(b.mode, by) : b.action === 'next' ? next(by) : b.action === 'cue' ? cue(b.graphicId) : { ok: false, error: 'action không hợp lệ' };
      return send(res, r.ok ? 200 : 400, r);
    }
    // GET shortcuts for Stream Deck / Bitfocus Companion ("HTTP GET" buttons):
    //   /api/take?id=<id|tên>   /api/update?id=<id|tên>   /api/out?mode=l3|popup|bug|all   /api/next
    if (m === 'GET' && ['/api/take', '/api/update', '/api/out', '/api/next'].includes(p)) {
      const q = url.searchParams;
      if (p === '/api/next') { const r = next('streamdeck'); return send(res, r.ok ? 200 : 400, r); }
      if (p === '/api/out') {
        const mo = q.get('mode') || 'all';
        if (mo === 'all') { MODES.forEach((x) => out(x, 'streamdeck')); return send(res, 200, { ok: true }); }
        const r = out(mo, 'streamdeck'); return send(res, r.ok ? 200 : 400, r);
      }
      const g = findGraphic(q.get('id') || q.get('name') || '');
      if (!g) return send(res, 404, { ok: false, error: 'Không tìm thấy graphic' });
      const r = p === '/api/take' ? take(g.id, 'streamdeck') : update(g.id, 'streamdeck');
      return send(res, r.ok ? 200 : 400, r);
    }

    // Rundown order: POST /api/graphics/order {ids:[...]}
    if (p === '/api/graphics/order' && m === 'POST') {
      const { ids = [] } = await readJSON(req);
      const pos = new Map(ids.map((id, i) => [id, i]));
      store.db.graphics.sort((x, y) => (pos.get(x.id) ?? 1e9) - (pos.get(y.id) ?? 1e9)); store.save();
      toPanels({ type: 'order', ids: store.db.graphics.map((g) => g.id) });
      return send(res, 200, { ok: true });
    }

    // Webhook: POST /api/data/<id|tên>  (JSON or CSV body, see parseIncoming)
    if (p.startsWith('/api/data/') && m === 'POST') {
      const g = findGraphic(decodeURIComponent(p.slice('/api/data/'.length)));
      if (!g) return send(res, 404, { ok: false, error: 'Không tìm thấy graphic' });
      const raw = (await readRaw(req, 2 * 1024 * 1024)).toString('utf8');
      let table;
      try { table = parseIncoming(/^\s*[[{]/.test(raw) ? JSON.parse(raw) : raw); }
      catch (e) { return send(res, 400, { ok: false, error: String(e.message || e) }); }
      const r = applyTable(g.id, table);
      if (r.changed) activity(`Webhook cập nhật · ${g.name} (${table.rows.length} dòng)${r.pushed ? ' → lên sóng' : ''}`, '', 'webhook');
      return send(res, 200, r);
    }

    // Mascot callouts — POST /api/mascot/play {text, kicker?, calloutId?, graphicId?, corner?, exit?, size?, hold?}
    //   POST /api/mascot/stop {clear}  ·  Stream Deck: GET /api/mascot?id=<câu đã lưu|tên>  |  ?text=...   GET /api/mascot/stop
    if (p === '/api/mascot/play' && m === 'POST') { const b = await readJSON(req); const r = mascotEnqueue(b, b.by || 'panel'); return send(res, r.ok ? 200 : 400, r); }
    if (p === '/api/mascot/stop' && (m === 'POST' || m === 'GET')) {
      const b = m === 'POST' ? await readJSON(req) : { clear: url.searchParams.get('clear') !== '0' };
      return send(res, 200, mascotStop(!!b.clear, m === 'GET' ? 'streamdeck' : 'panel'));
    }
    if (p === '/api/mascot' && m === 'GET') {
      const q = url.searchParams;
      const r = mascotEnqueue({ calloutId: q.get('id') || undefined, text: q.get('text') || undefined, kicker: q.get('kicker') ?? undefined, corner: q.get('corner') || undefined }, 'streamdeck');
      return send(res, r.ok ? 200 : 400, r);
    }
    if (p === '/api/mascot/state') return send(res, 200, mascotState());
    if (p === '/api/mascot/preview-text' && m === 'POST') { const b = await readJSON(req); return send(res, 200, calloutText(b)); }
    // Character profiles: POST /api/mascots {assetId, name} (analyse) · POST /api/mascots/<id> {name, cues, head, runsFrom, reanalyze} · DELETE /api/mascots/<id>
    if (p === '/api/mascots' && m === 'POST') {
      const b = await readJSON(req);
      if (!FFMPEG) return send(res, 400, { error: 'Cần ffmpeg để phân tích clip nhân vật (cài: winget install Gyan.FFmpeg)' });
      const a = store.db.assets.find((x) => x.id === b.assetId && x.type === 'video');
      if (!a) return send(res, 404, { error: 'Chọn một video trong Assets' });
      const mc = { id: store.newId('mc'), name: String(b.name || a.name).trim(), assetId: a.id, status: 'analyzing', at: Date.now() };
      store.db.mascots.push(mc);
      if (!store.db.settings.mascot.mascotId) store.db.settings.mascot.mascotId = mc.id;
      store.save(); toPanels({ type: 'mascots', mascots: store.db.mascots });
      setImmediate(() => analyzeMascot(mc));
      return send(res, 200, mc);
    }
    if (p.startsWith('/api/mascots/') && (m === 'POST' || m === 'DELETE')) {
      const id = p.split('/').pop(); const mc = store.db.mascots.find((x) => x.id === id);
      if (!mc) return send(res, 404, { error: 'Không tìm thấy nhân vật' });
      if (m === 'DELETE') {
        store.db.mascots = store.db.mascots.filter((x) => x.id !== id);
        if (mc.file) fs.rm(fileOf(mc.file), () => {});
        if (mc.pose) fs.rm(fileOf(mc.pose), () => {});
        if (store.db.settings.mascot.mascotId === id) store.db.settings.mascot.mascotId = store.db.mascots[0]?.id || '';
        store.save(); toPanels({ type: 'mascots', mascots: store.db.mascots }); mascotPreload();
        return send(res, 200, { ok: true });
      }
      const b = await readJSON(req);
      if (b.name != null) mc.name = String(b.name).trim() || mc.name;
      if (b.cues && mc.cues) {
        const c = { ...mc.cues, ...b.cues };
        for (const k of ['enterAt', 'loopA', 'loopB']) c[k] = Math.max(0, Math.min(mc.duration || 999, Number(c[k]) || 0));
        if (c.loopB <= c.loopA) c.loopB = Math.min(mc.duration || c.loopA + 1, c.loopA + 1);
        mc.cues = c;
      }
      if (b.head != null) mc.head = Math.max(0, Math.min(1, Number(b.head) || 0.24));
      if (['left', 'right', 'none'].includes(b.runsFrom)) mc.runsFrom = b.runsFrom;
      store.save(); toPanels({ type: 'mascots', mascots: store.db.mascots });
      if (b.reanalyze) setImmediate(() => analyzeMascot(mc)); else if (activeMascot()?.id === mc.id) mascotPreload();
      return send(res, 200, mc);
    }
    // Saved callouts: POST /api/callouts {id?, text, kicker, graphicId, name} · DELETE /api/callouts/<id> · POST /api/callouts/order {ids}
    if (p === '/api/callouts/order' && m === 'POST') {
      const { ids = [] } = await readJSON(req); const pos = new Map(ids.map((x, i) => [x, i]));
      store.db.callouts.sort((x, y) => (pos.get(x.id) ?? 1e9) - (pos.get(y.id) ?? 1e9)); store.save();
      toPanels({ type: 'callouts', callouts: store.db.callouts }); return send(res, 200, { ok: true });
    }
    if (p === '/api/callouts' && m === 'POST') {
      const b = await readJSON(req);
      const c = { id: b.id || store.newId('co'), text: String(b.text || '').slice(0, 200), kicker: String(b.kicker ?? '').slice(0, 40), graphicId: String(b.graphicId || ''), name: String(b.name || '').slice(0, 40) };
      const i = store.db.callouts.findIndex((x) => x.id === c.id); if (i >= 0) store.db.callouts[i] = c; else store.db.callouts.push(c);
      store.save(); toPanels({ type: 'callouts', callouts: store.db.callouts });
      return send(res, 200, c);
    }
    if (p.startsWith('/api/callouts/') && m === 'DELETE') {
      store.db.callouts = store.db.callouts.filter((x) => x.id !== p.split('/').pop()); store.save();
      toPanels({ type: 'callouts', callouts: store.db.callouts }); return send(res, 200, { ok: true });
    }

    if (p === '/api/activity') return send(res, 200, recent.slice(-Number(url.searchParams.get('limit') || 200)));

    serveStatic(req, res, p);
  } catch (e) {
    console.error(e);
    send(res, 500, { error: String(e.message || e) });
  }
});

// ---------------- WebSocket ----------------
const wss = new WebSocketServer({ server, path: '/ws' });
function toPanels(msg) { const d = JSON.stringify(msg); for (const c of wss.clients) if (c.role === 'panel' && c.readyState === 1) c.send(d); }
function toRenders(mode, msg) { const d = JSON.stringify(msg); for (const c of wss.clients) if (c.role === 'render' && c.mode === mode && c.readyState === 1) c.send(d); }
function broadcastState() {
  const renders = [...wss.clients].filter((c) => c.role === 'render' && c.readyState === 1).map((c) => c.mode);
  toPanels({ type: 'state', onAir, renders, lastTaken });
}

wss.on('connection', (ws, req) => {
  const q = new URL(req.url, 'http://x').searchParams;
  ws.role = q.get('role') === 'panel' ? 'panel' : 'render';
  ws.mode = [...MODES, 'mascot'].includes(q.get('mode')) ? q.get('mode') : 'l3';
  if (ws.role === 'render' && ws.mode === 'mascot') { ws.send(JSON.stringify({ action: 'mascot-preload', mascot: mascotProfile(activeMascot()) })); setTimeout(() => { pumpMascot(); pushMascotState(); }, 300); }
  if (ws.role === 'render' && program[ws.mode]) ws.send(JSON.stringify({ action: 'show', mode: ws.mode, payload: program[ws.mode], resume: true }));
  ws.on('message', (raw) => {
    let msg; try { msg = JSON.parse(raw); } catch { return; }
    if (msg.type === 'stats' && ws.role === 'render') toPanels(msg);
    if (msg.type === 'mascot-done' && ws.role === 'render') mascotDone(msg.id);
  });
  broadcastState();
  ws.on('close', () => { broadcastState(); if (ws.mode === 'mascot') pushMascotState(); });
});

server.requestTimeout = 0; // large video uploads can take longer than Node's default 5 minutes
server.listen(PORT, '0.0.0.0', () => {
  console.log(`\nTallycast đang chạy`);
  console.log(`  Bảng điều khiển : http://localhost:${PORT}/panel/`);
  for (const ip of lanIPs()) console.log(`  Từ máy khác     : http://${ip}:${PORT}/panel/`);
  console.log(`  Link cho vMix   : xem nút "Link Output" trong bảng điều khiển\n`);
});
