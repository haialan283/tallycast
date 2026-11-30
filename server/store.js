// JSON-file store (MVP). One file, atomic writes, debounced saves.
// Holds: graphics (presets), kvs (themes), fonts (uploaded), settings.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

export const BUILTIN_FONTS = [
  { family: 'Be Vietnam Pro', builtIn: true, css: [400, 600, 800, 900].map((w) => `/vendor/fontsource/be-vietnam-pro/${w}.css`) },
  { family: 'Montserrat', builtIn: true, css: [400, 600, 800, 900].map((w) => `/vendor/fontsource/montserrat/${w}.css`) },
  { family: 'Roboto Condensed', builtIn: true, css: [400, 700, 900].map((w) => `/vendor/fontsource/roboto-condensed/${w}.css`) },
];

const DEFAULT_KV = {
  id: 'default', name: 'Mặc định (Dark)',
  colors: { primary: '#ff6a00', accent: '#00d1ff', bg: '#0b0b12', text: '#ffffff', muted: '#a9adbd',
            series: ['#ff6a00', '#00d1ff', '#f5c400', '#9b6bff', '#2ee59d', '#ff4d6d', '#5b8cff', '#ffa94d'] },
  bgOpacity: 0.92, radius: 10, logo: '', fonts: { title: 'Be Vietnam Pro', body: 'Be Vietnam Pro' }, uppercaseTitle: true,
};
const LIGHT_KV = {
  ...DEFAULT_KV, id: 'light', name: 'Sáng (Light)',
  colors: { primary: '#0057ff', accent: '#ff3d71', bg: '#ffffff', text: '#11131a', muted: '#5d6375',
            series: ['#0057ff', '#ff3d71', '#00b386', '#ffaa00', '#7b61ff', '#00a3d9', '#e05a00', '#5f6b7a'] },
  bgOpacity: 0.95, fonts: { title: 'Montserrat', body: 'Be Vietnam Pro' },
};

const SEED = {
  version: 1,
  settings: { vmixHost: '127.0.0.1:8088', vmixAuto: false, inputs: { l3: '', popup: '', bug: '' }, overlays: { l3: 1, bug: 2, popup: 3 },
    mascot: { mascotId: '', corner: 'br', exit: 'slide', size: 0.9, hold: 0, accent: '#e8322d', kicker: 'Thông báo',
      offX: 0, offY: 0, entry: 'edge', bubbleSide: 'auto', refImage: '' } },
  kvs: [DEFAULT_KV, LIGHT_KV],
  fonts: [], // uploaded: { family, file }
  players: [], // { id, teamId, ign, uid, role, aliases, photo (asset id), photoUrl (remote) }
  teams: [], // team registry: { id, name, short, aliases, color, logo (asset id|''), character (asset id|'') }
  assets: [], // library: { id, name, aliases, kind: logo|player|video|other, type: image|video, file, status }
  graphics: [
    { id: 'g-l3', name: 'Bảng điểm (L3)', mode: 'l3', chartType: 'bar', kvId: 'default', title: 'Tổng điểm sau 3 vòng', subtitle: 'Bảng xếp hạng tạm thời', unit: ' đ',
      rows: [['Đội Rồng', 42], ['Đội Hổ', 35], ['Đội Phượng', 28], ['Đội Kỳ Lân', 19], ['Đội Báo', 12]], source: { type: 'manual' }, autoUpdate: true },
    { id: 'g-popup', name: 'Kết quả bình chọn', mode: 'popup', chartType: 'donut', kvId: 'default', title: 'Bình chọn khán giả', subtitle: 'Cập nhật trực tiếp', unit: '%',
      rows: [['Phương án A', 45], ['Phương án B', 30], ['Phương án C', 15], ['Phương án D', 10]], source: { type: 'manual' }, autoUpdate: true },
    { id: 'g-bug', name: 'Người xem (Bug)', mode: 'bug', chartType: 'bignumber', kvId: 'default', title: 'Đang xem', subtitle: '', unit: '',
      rows: [['', 128450]], source: { type: 'manual' }, autoUpdate: true },
  ],
};

export function createStore(dataDir) {
  const file = path.join(dataDir, 'db.json');
  let db;
  try { db = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { db = structuredClone(SEED); }
  db.settings = { ...SEED.settings, ...db.settings };
  db.settings.mascot = { ...SEED.settings.mascot, ...db.settings.mascot };
  db.assets = db.assets || [];
  db.teams = db.teams || [];
  db.players = db.players || [];
  // photo URLs synced from the API before non-URL values ("NA") were filtered out
  for (const p of db.players) if (p.photoUrl && !/^(https?:\/\/|\/\/|\/|data:image\/)/i.test(String(p.photoUrl).trim())) delete p.photoUrl;
  db.mascots = db.mascots || [];   // character clip profiles (cue points, crop) for the callout output
  db.callouts = db.callouts || []; // saved short messages
  let timer = null;
  const save = () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      const tmp = file + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify(db, null, 2));
      fs.renameSync(tmp, file);
    }, 300);
  };
  save();

  const byId = (list, id) => db[list].find((x) => x.id === id);
  return {
    get db() { return db; },
    save,
    newId: (p) => `${p}-${crypto.randomBytes(3).toString('hex')}`,
    fonts: () => [...BUILTIN_FONTS, ...db.fonts.map((f) => ({ ...f, builtIn: false }))],
    graphic: (id) => byId('graphics', id),
    kv: (id) => byId('kvs', id) || db.kvs[0],
    upsert(list, item) {
      const i = db[list].findIndex((x) => x.id === item.id);
      if (i >= 0) db[list][i] = { ...db[list][i], ...item }; else db[list].push(item);
      save();
      return byId(list, item.id);
    },
    remove(list, id) { db[list] = db[list].filter((x) => x.id !== id); save(); },
  };
}
