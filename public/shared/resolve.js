// Shared by server (program output) and panel (preview + suggestions).
// Pure functions only — no DOM, no Node APIs.
//
// Data model: g.rows = [[label, v1, v2, ...], ...], g.columns = ['v1 name', 'v2 name', ...]
// Single-value charts use v1; multi-column charts (radar, barrace) use every value column.

export const CHARTS = {
  bignumber: { name: 'Số lớn', icon: '#' },
  gauge: { name: 'Đồng hồ', icon: '◠' },
  bar: { name: 'Bar ngang', icon: '▤' },
  donut: { name: 'Donut', icon: '◔' },
  line: { name: 'Đường', icon: '⟋' },
  versus: { name: 'Đối đầu', icon: '⇄' },
  leaderboard: { name: 'Bảng xếp hạng', icon: '☰' },
  radar: { name: 'Radar', icon: '✶', multi: true },
  barrace: { name: 'Bar race', icon: '⏩', multi: true },
};

export const MODES = {
  l3: { name: 'Lower Third', short: 'L3', allowed: ['bignumber', 'gauge', 'bar', 'versus', 'line', 'donut', 'leaderboard', 'barrace'], maxItems: 6 },
  popup: { name: 'Popup', short: 'POPUP', allowed: Object.keys(CHARTS), maxItems: 12 },
  bug: { name: 'Bug (góc)', short: 'BUG', allowed: ['bignumber', 'gauge', 'versus', 'bar'], maxItems: 3 },
};

// Default box per display mode on the 1920x1080 canvas. Safe zone = 96px left/right, 54px top/bottom (5%).
export const SAFE = { x: 96, y: 54, w: 1728, h: 972 };
export const DEFAULT_LAYOUTS = {
  l3: { x: 96, y: 706, w: 1150, h: 320 },
  popup: { x: 360, y: 180, w: 1200, h: 720 },
  bug: { x: 1404, y: 54, w: 420, h: 220 },
};
const LAYOUT_COMMON = { scale: 1, bgImage: '', bgVideo: '', bgOpacity: 1, bgFit: 'stretch', hideBg: false, inset: [0, 0, 0, 0], showHead: true };
export function layoutFor(kv, mode) {
  return { ...LAYOUT_COMMON, ...DEFAULT_LAYOUTS[mode], ...(kv?.layouts?.[mode] || {}) };
}

// ---------- asset mapping: data label -> image from the asset library ----------
// An asset matches when its name or one of its aliases equals the label (ignoring case, accents, spaces, punctuation).
export const normName = (s) => String(s ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[đĐ]/g, 'd').toLowerCase().replace(/[^a-z0-9]/g, '');
export const mediaOf = (a) => (a ? { url: a.file, kind: a.kind, type: a.type, poster: a.poster || '' } : null);
export function matchAsset(label, assets, overrides) {
  const o = overrides?.[label];
  if (o === 'none') return null;
  const list = (assets || []).filter((a) => (a.type === 'image' || a.type === 'video') && a.status === 'ready');
  if (o) { const picked = list.find((a) => a.id === o); if (picked) return picked; } // picked asset deleted -> fall back to name match
  const key = normName(label); if (!key) return null;
  return list.find((a) => [a.name, ...String(a.aliases || '').split(',')].some((n) => normName(n) === key)) || null;
}

// ---------- team registry ----------
// A data label belongs to a team when it equals the team's full name, short name or one of its aliases.
export function findTeam(label, teams) {
  const key = normName(label); if (!key || !teams?.length) return null;
  return teams.find((t) => [t.name, t.short, ...String(t.aliases || '').split(',')].some((n) => normName(n) === key)) || null;
}
const readyAsset = (assets, id) => (id ? (assets || []).find((a) => a.id === id && a.status === 'ready') || null : null);
// Team logo: the asset picked in the registry, otherwise an image asset named like the team.
export function teamLogo(team, assets) {
  if (!team) return null;
  const picked = readyAsset(assets, team.logo); if (picked) return picked;
  for (const n of [team.short, team.name, ...String(team.aliases || '').split(',')]) { const a = matchAsset(n, (assets || []).filter((x) => x.type === 'image')); if (a) return a; }
  return team.logoUrl ? { file: team.logoUrl, kind: 'logo', type: 'image', name: team.short || team.name } : null;
}
// Picture for one data row: manual pick in the graphic > team logo > asset with the same name.
export function rowMedia(label, assets, teams, overrides, players, prefer = 'photo', known) {
  const o = overrides?.[label];
  if (o === 'none') return null;
  if (o) { const picked = readyAsset(assets, o); if (picked) return picked; }
  const fp = known || findPlayer(label, players, teams);
  if (fp) { const ph = prefer === 'logo' ? null : playerPhoto(fp.player, assets); return ph || teamLogo(fp.team, assets) || matchAsset(label, assets); }
  return teamLogo(findTeam(label, teams), assets) || matchAsset(label, assets);
}

// ---------- players ----------
// On-air convention "<TEAM SHORT>.<IGN>" (e.g. "HCM.Dragon"). A label also matches a player's uid or one of its aliases.
export function findPlayer(label, players, teams) {
  const raw = String(label ?? '').trim(); if (!raw) return null;
  const list = players || [];
  const byUid = list.find((p) => p.uid && p.uid === raw); if (byUid) return { player: byUid, team: (teams || []).find((t) => t.id === byUid.teamId) || null };
  const m = /^([^.\s]{1,12})\.(.+)$/.exec(raw);
  const team = m ? findTeam(m[1], teams) : null;
  const ignKey = normName(m ? m[2] : raw);
  if (m && !team) return null; // "XYZ.name" but XYZ is not a registered team: not our player
  // names synced from the API often keep the team tag ("FX.BUTZIN"): compare with and without it
  const rawKey = normName(raw);
  const same = (p) => [p.ign, ...String(p.aliases || '').split(',')].some((n) => { const k = normName(n); return k && (k === ignKey || k === rawKey || normName(String(n).replace(/^[^.\s]{1,12}\./, '')) === ignKey); });
  const hits = list.filter((p) => same(p) && (!team || p.teamId === team.id));
  // several players share the name: the one whose name is exactly the label wins ("FL.THEGOD" over "THEGOD'")
  const exact = hits.filter((p) => [p.ign, ...String(p.aliases || '').split(',')].some((n) => normName(n) === rawKey || normName(n) === ignKey && !m));
  if (exact.length === 1) return { player: exact[0], team: team || (teams || []).find((t) => t.id === exact[0].teamId) || null };
  if (hits.length === 1 || (team && hits.length)) return { player: hits[0], team: team || (teams || []).find((t) => t.id === hits[0].teamId) || null };
  if (team) return { player: null, team }; // known team prefix, unknown player: still use the team's colour/logo
  return null;
}
const playerPhoto = (player, assets) => {
  if (!player) return null;
  const a = player.photo ? (assets || []).find((x) => x.id === player.photo && x.status === 'ready') : null;
  if (a) return a;
  return player.photoUrl && /^(https?:\/\/|\/\/|\/|data:image\/)/i.test(String(player.photoUrl).trim()) ? { file: player.photoUrl, kind: 'player', type: 'image', name: player.ign } : null;
};

const TIME_RE = /^(\d{1,2}[:h']\d{0,2}|\d{1,2}\/\d{1,2}(\/\d{2,4})?|T\d+|Q\d|v[òo]ng\s*\d+|ng[àa]y\s*\d+|tr[ậa]n\s*\d+|\d+'|\d{4}|th[áa]ng\s*\d+|game\s*\d+|map\s*\d+)$/i;
const num = (v) => (v === '' || v == null ? NaN : Number(v));

export function valueColumns(g) {
  const width = Math.max(1, ...(g.rows || []).map((r) => (r?.length || 1) - 1));
  return Array.from({ length: width }, (_, i) => (g.columns?.[i] ?? (width === 1 ? 'Giá trị' : `Cột ${i + 1}`)));
}

// rows + columns -> { list: ranked chart types, warn: [] }
export function suggest(rows, mode, columns = []) {
  const clean = rows.filter((r) => !Number.isNaN(num(r[1])));
  const n = clean.length;
  const ncol = Math.max(1, ...clean.map((r) => r.length - 1));
  const sum = clean.reduce((a, r) => a + num(r[1]), 0);
  const percent = n >= 2 && Math.abs(sum - 100) < 0.6;
  const timeRows = n >= 3 && clean.every((r) => TIME_RE.test(String(r[0]).trim()));
  const timeCols = ncol >= 3 && columns.slice(0, ncol).filter(Boolean).every((c) => TIME_RE.test(String(c).trim()));
  let list;
  if (ncol >= 3 && timeCols && n >= 2) list = ['barrace', 'bar', 'leaderboard'];
  else if (ncol >= 2 && n === 2) list = ['versus', 'radar', 'bar'];
  else if (ncol === 2 && n > 2) list = ['versus', 'barrace', 'bar'];
  else if (ncol >= 3 && n <= 3) list = ['radar', 'versus', 'bar'];
  else if (ncol >= 2 && n >= 2) list = ['barrace', 'radar', 'bar'];
  else if (n <= 1) list = ['bignumber', 'gauge'];
  else if (timeRows) list = ['line', 'bar'];
  else if (n === 2) list = ['versus', 'donut', 'bar'];
  else if (percent && n <= 6) list = ['donut', 'bar', 'leaderboard'];
  else if (n > 6) list = ['leaderboard', 'bar', 'barrace'];
  else list = ['bar', 'leaderboard', 'donut'];
  const allowed = MODES[mode]?.allowed || Object.keys(CHARTS);
  list = list.filter((t) => allowed.includes(t));
  if (!list.length) list = [allowed[0]];
  const warn = [];
  const max = MODES[mode]?.maxItems || 12;
  if (n > max && ['bar', 'leaderboard', 'donut', 'barrace'].includes(list[0])) warn.push(`${MODES[mode].short} chỉ hiện tối đa ${max} mục, sẽ lấy Top ${max}.`);
  if (CHARTS[list[0]]?.multi && ncol < 2) warn.push('Chart này cần nhiều cột số liệu.');
  return { list, warn, percent };
}

// graphic + kv + fonts -> render payload
export function resolvePayload(g, kv, allFonts, assets = [], teams = [], players = []) {
  const max = MODES[g.mode]?.maxItems || 12;
  const cols = valueColumns(g);
  const multi = CHARTS[g.chartType]?.multi;
  let rows = (g.rows || []).filter((r) => r && (multi ? r.slice(1).some((v) => !Number.isNaN(num(v))) : !Number.isNaN(num(r[1]))))
    .map((r) => [String(r[0] ?? ''), ...cols.map((_, i) => (Number.isNaN(num(r[i + 1])) ? 0 : num(r[i + 1])))]);
  const t = g.chartType;
  // bar / leaderboard rank by g.sortCol (set by API sources): a value-column index, 'keep' = source order, default = first column
  if (['bar', 'leaderboard'].includes(t)) {
    const fromApi = g.source && g.source.type && g.source.type !== 'manual'; // a stale sortCol from an old API source must not affect typed data
    const sc = fromApi && g.sortCol === 'keep' ? null : 1 + (fromApi && Number.isInteger(g.sortCol) ? g.sortCol : 0);
    rows = (sc == null ? rows : [...rows].sort((a, b) => (b[sc] ?? -Infinity) - (a[sc] ?? -Infinity))).slice(0, max);
  }
  else if (t === 'versus') {
    if (cols.length === 2 && rows.length > 2) { // rows = metrics, 2 columns = teams -> transpose
      const metrics = rows.map((r) => r[0]);
      rows = [0, 1].map((k) => [cols[k], ...rows.map((r) => r[k + 1])]);
      cols.splice(0, cols.length, ...metrics);
    } else rows = rows.slice(0, 2);
    if (g.mode === 'bug') { cols.splice(3); rows = rows.map((r) => r.slice(0, 4)); }
    else if (cols.length > max) { cols.splice(max); rows = rows.map((r) => r.slice(0, max + 1)); }
  }
  else if (t === 'bignumber' || t === 'gauge') rows = rows.slice(0, 1);
  else if (t === 'donut') rows = rows.slice(0, Math.min(max, 8));
  else if (t === 'radar') rows = rows.slice(0, 3);
  else if (t === 'barrace') rows = rows.slice(0, 30); // top-N is applied per frame in the renderer
  const families = new Set([kv?.fonts?.title, kv?.fonts?.body]);
  const v1 = rows.map((r) => r[1]);
  let gaugeMax = Number(g.max) || 0;
  if (t === 'gauge' && !gaugeMax) { const v = v1[0] || 0; gaugeMax = v <= 100 ? 100 : Math.pow(10, Math.ceil(Math.log10(v * 1.05))); }
  // API sources send the registry player of each row (matched by uid in that tournament): exact even when two players share a name
  const pidByLabel = new Map((g.rows || []).map((r, i) => [String(r?.[0] ?? ''), g.rowPids?.[i]]));
  const byPid = (label) => { const p = pidByLabel.get(label) && (players || []).find((x) => x.id === pidByLabel.get(label)); return p ? { player: p, team: (teams || []).find((x) => x.id === p.teamId) || null } : null; };
  // photo the API gave for the row, used when the registry has none (players never synced into the registry)
  const photoByLabel = new Map((g.rows || []).map((r, i) => [String(r?.[0] ?? ''), g.rowPhotos?.[i] || null]));
  const rowPlayers = rows.map((r) => {
    const fp = byPid(r[0]) || findPlayer(r[0], players, teams); const url = photoByLabel.get(r[0]);
    if (!url || (fp?.player && (fp.player.photo || fp.player.photoUrl))) return fp;
    return { player: { ...(fp?.player || { ign: r[0], virtual: true }), photoUrl: url }, team: fp?.team || null };
  });
  const rowTeams = rows.map((r, i) => rowPlayers[i]?.team || findTeam(r[0], teams));
  const teamColors = rowTeams.map((t) => t?.color || null);
  const shownLabel = (r, i) => {
    const fp = rowPlayers[i];
    if (fp?.player) { const bare = fp.team?.short && normName(String(fp.player.ign).split('.')[0]) === normName(fp.team.short) && String(fp.player.ign).includes('.') ? String(fp.player.ign).slice(String(fp.player.ign).indexOf('.') + 1) : fp.player.ign; if (g.playerLabel === 'ign') return bare; if (g.playerLabel === 'full') return fp.team?.short ? `${fp.team.short}.${bare}` : bare; return r[0]; }
    const t = rowTeams[i]; if (fp && !fp.player) return r[0]; if (!t || !g.teamLabel || g.teamLabel === 'data') return r[0]; return g.teamLabel === 'short' ? (t.short || t.name) : (t.name || t.short); };
  return {
    id: g.id,
    graphic: {
      chartType: t, title: g.title || '', subtitle: g.subtitle || '', unit: g.unit || '',
      labels: rows.map(shownLabel), values: v1,
      sortCol: g.source?.type && g.source.type !== 'manual' && Number.isInteger(g.sortCol) ? g.sortCol : 0,
      colors: teamColors, characters: rows.map((r, i) => mediaOf(playerPhoto(rowPlayers[i]?.player, assets) || readyAsset(assets, rowTeams[i]?.character))),
      teamLogos: rowTeams.map((t) => mediaOf(teamLogo(t, assets))),
      columns: cols, matrix: rows.map((r) => r.slice(1)),
      images: rows.map((r, i) => mediaOf(rowMedia(r[0], assets, teams, g.images, players, g.playerImage, rowPlayers[i]))),
      // Decoration on the left/right of ANY chart (asset ids). Empty = none (versus may still use the two teams' images).
      decorLeft: mediaOf((assets || []).find((a) => a.id === g.decorLeft && a.status === 'ready')),
      decorRight: mediaOf((assets || []).find((a) => a.id === g.decorRight && a.status === 'ready')),
      decorOffL: g.decorLeft === 'none', decorOffR: g.decorRight === 'none', // "none" = no side picture even when the data has one
      vsImages: g.vsImages || 'auto',
      vsSideSize: Number(g.vsSideSize) || 24, vsSideY: Number(g.vsSideY) || 0, vsSideX: Number(g.vsSideX) || 0, vsFlipB: !!g.vsFlipB,
      vsStyle: g.vsStyle || 'auto', colorA: g.colorA || teamColors[0] || '', colorB: g.colorB || teamColors[1] || '', compact: !!g.compact,
      max: gaugeMax, raceSec: Math.max(0.5, Number(g.raceSec) || 2), loop: g.loop !== false, topN: max,
    },
    kv,
    layout: layoutFor(kv, g.mode),
    fonts: (allFonts || []).filter((f) => families.has(f.family)),
    sentTs: Date.now(),
  };
}
