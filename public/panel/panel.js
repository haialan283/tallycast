// Tallycast — control panel
import { kmeans, paletteToKv, suggestDistinct, contrast, loadPixels } from '/shared/palette.js';
import { mascotLayout, bubbleSpot } from '/shared/mascot-layout.js';
import { CHARTS, MODES, suggest, resolvePayload, valueColumns, layoutFor, matchAsset, rowMedia, findTeam, teamLogo, findPlayer } from '/shared/resolve.js';

const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

const S = { players: [], ffapi: {}, teams: [], assets: [], ffmpeg: false, graphics: [], kvs: [], fonts: [], settings: {}, onAir: {}, renders: [], info: { ips: [], port: 4000 }, sourceStatus: {}, selId: null, kvSelId: null };
const sel = () => S.graphics.find((g) => g.id === S.selId);
const kvOf = (id) => S.kvs.find((k) => k.id === id) || S.kvs[0];

// ---------------- api ----------------
async function api(path, opts = {}) {
  const r = await fetch(path, { headers: opts.body && !(opts.body instanceof Blob) ? { 'Content-Type': 'application/json' } : {}, ...opts,
    body: opts.body && !(opts.body instanceof Blob) ? JSON.stringify(opts.body) : opts.body });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || r.status);
  return j;
}
function toast(msg, err) { const t = $('#toast'); t.textContent = msg; t.className = 'toast on' + (err ? ' err' : ''); clearTimeout(t._t); t._t = setTimeout(() => (t.className = 'toast'), 2600); }
const ROLE = new URLSearchParams(location.search).get('role') === 'data' ? 'data' : 'operator';
if (ROLE === 'data') document.body.classList.add('role-data');
function log(text, level = '', who = '', at = Date.now()) {
  const d = $('#log');
  d.insertAdjacentHTML('afterbegin', `<div class="${level}">${new Date(at).toLocaleTimeString()}  ${esc(text)}${who ? ` <span class="who">· ${esc(who)}</span>` : ''}</div>`);
  while (d.children.length > 300) d.lastChild.remove();
}
async function copyText(c) {
  try { await navigator.clipboard.writeText(c); } catch { const t = document.createElement('textarea'); t.value = c; document.body.appendChild(t); t.select(); document.execCommand('copy'); t.remove(); }
  toast('Đã copy');
}

// ---------------- fonts in panel (for samples) ----------------
const loaded = new Set();
function ensureFont(f) {
  if (!f || loaded.has(f.family)) return; loaded.add(f.family);
  if (f.css) f.css.forEach((href) => { const l = document.createElement('link'); l.rel = 'stylesheet'; l.href = href; document.head.appendChild(l); });
  if (f.file) { const face = new FontFace(f.family, `url("${f.file}")`, { weight: '100 900' }); document.fonts.add(face); face.load().catch(() => {}); }
}

// ---------------- saving (debounced) ----------------
let saveTimer = null, pendingSave = null;
function scheduleSave(g) {
  $('#saved').textContent = 'Đang lưu…';
  clearTimeout(saveTimer);
  pendingSave = g;
  saveTimer = setTimeout(flushSave, 400);
  pushPreview();
}
async function flushSave() {
  clearTimeout(saveTimer);
  const g = pendingSave; pendingSave = null;
  if (!g) return;
  try { await api('/api/graphics', { method: 'POST', body: g }); $('#saved').textContent = 'Đã lưu'; }
  catch (e) { $('#saved').textContent = 'Lỗi lưu'; toast('Không lưu được: ' + e.message, true); }
}

// ---------------- list ----------------
function renderList() {
  const nextId = nextUpId();
  $('#glist').innerHTML = S.graphics.map((g, idx) => {
    const live = S.onAir[g.mode] === g.id;
    const st = S.sourceStatus[g.id];
    const src = g.source?.type && g.source.type !== 'manual'
      ? `<span class="src-dot ${st ? (st.ok ? 'ok' : 'err') : (g.source.type === 'webhook' ? 'ok' : '')}">● ${({ gsheet: 'Sheets', rest: 'API', csv: 'CSV', webhook: 'Webhook', ffapi: g.source.mode === 'cs' ? 'FF CS' : 'FF API' })[g.source.type] || g.source.type}</span>` : '';
    return `<div class="gitem ${g.id === S.selId ? 'sel' : ''} ${g.id === nextId ? 'next-up' : ''}" data-id="${g.id}" draggable="true" title="${g.id === nextId ? 'Mục tiếp theo (F4)' : ''}">
      <div class="t"><span class="idx">${idx + 1}</span>${live ? '<span class="live-dot" title="On-Air"></span>' : ''}${esc(g.name || 'Không tên')}</div>
      <div class="m"><span class="badge">${MODES[g.mode]?.short}</span><span>${CHARTS[g.chartType]?.icon} ${CHARTS[g.chartType]?.name}</span>${src}</div></div>`;
  }).join('') || '<div class="muted">Chưa có graphic nào.</div>';
}
$('#glist').addEventListener('click', async (e) => {
  const it = e.target.closest('.gitem'); if (!it) return;
  await flushSave(); select(it.dataset.id);
});
function nextUpId() {
  const list = S.graphics; if (!list.length) return null;
  const i = list.findIndex((g) => g.id === S.lastTaken);
  return list[(i + 1) % list.length].id;
}
// drag & drop reorder
let dragId = null;
$('#glist').addEventListener('dragstart', (e) => { const it = e.target.closest('.gitem'); if (!it) return; dragId = it.dataset.id; it.classList.add('dragging'); e.dataTransfer.effectAllowed = 'move'; });
$('#glist').addEventListener('dragend', () => { dragId = null; $$('.gitem').forEach((x) => x.classList.remove('dragging', 'drop-before', 'drop-after')); });
$('#glist').addEventListener('dragover', (e) => {
  const it = e.target.closest('.gitem'); if (!it || !dragId) return; e.preventDefault();
  const after = e.offsetY > it.offsetHeight / 2;
  $$('.gitem').forEach((x) => x.classList.remove('drop-before', 'drop-after'));
  it.classList.add(after ? 'drop-after' : 'drop-before');
});
$('#glist').addEventListener('drop', async (e) => {
  const it = e.target.closest('.gitem'); if (!it || !dragId || it.dataset.id === dragId) return; e.preventDefault();
  const after = it.classList.contains('drop-after');
  const ids = S.graphics.map((g) => g.id).filter((id) => id !== dragId);
  ids.splice(ids.indexOf(it.dataset.id) + (after ? 1 : 0), 0, dragId);
  applyOrder(ids); renderList();
  await api('/api/graphics/order', { method: 'POST', body: { ids } });
});
function applyOrder(ids) { const pos = new Map(ids.map((id, i) => [id, i])); S.graphics.sort((a, b) => (pos.get(a.id) ?? 1e9) - (pos.get(b.id) ?? 1e9)); }

function select(id) {
  S.selId = id; renderList(); renderEditor(); loadPreview(); renderProgram();
  // warm the output page (fonts, videos, logos) so a later TAKE starts instantly
  if (id && ROLE !== 'data') api('/api/program', { method: 'POST', body: { action: 'cue', graphicId: id } }).catch(() => {});
}

$('#btnNew').onclick = async () => {
  await flushSave();
  const g = await api('/api/graphics', { method: 'POST', body: { name: 'Graphic mới', mode: 'l3', chartType: 'bar', kvId: S.kvs[0]?.id, title: 'Tiêu đề', subtitle: '', unit: '',
    rows: [['Mục A', 30], ['Mục B', 20], ['Mục C', 10]], source: { type: 'manual' }, autoUpdate: true } });
  upsertLocal(g); select(g.id); $('#gName').select();
};
$('#btnDelete').onclick = async () => {
  const g = sel(); if (!g || !confirm(`Xoá "${g.name}"?`)) return;
  await api('/api/graphics/' + g.id, { method: 'DELETE' });
  S.graphics = S.graphics.filter((x) => x.id !== g.id);
  select(S.graphics[0]?.id || null);
};

// ---------------- editor ----------------
function renderEditor() {
  const g = sel();
  $('#editor').style.visibility = g ? 'visible' : 'hidden';
  if (!g) return;
  $('#gName').value = g.name || '';
  $('#gTitle').value = g.title || ''; $('#gTeamLabel').value = g.teamLabel || 'data'; $('#gPlayerLabel').value = g.playerLabel || 'data'; $('#gPlayerImage').value = g.playerImage || 'photo'; $('#gSubtitle').value = g.subtitle || ''; $('#gUnit').value = g.unit || '';
  $('#gKv').innerHTML = S.kvs.map((k) => `<option value="${k.id}">${esc(k.name)}</option>`).join('');
  $('#gKv').value = g.kvId || S.kvs[0]?.id;
  $('#gAuto').checked = g.autoUpdate !== false;
  $$('#modeSeg button').forEach((b) => b.classList.toggle('on', b.dataset.mode === g.mode));
  const type = g.source?.type || 'manual';
  $$('#srcTabs button').forEach((b) => b.classList.toggle('on', b.dataset.src === type));
  $$('.src-pane').forEach((p) => p.classList.toggle('on', p.dataset.pane === type));
  $$('.src-pane [data-s]').forEach((inp) => {
    const v = g.source?.[inp.dataset.s];
    if (inp.type === 'checkbox') inp.checked = v !== false; else inp.value = v ?? '';
  });
  renderGrid(); renderSrcStatus(); renderCharts(); renderWebhook(); renderFfSource();
  // only show what has an effect for this graphic
  const hasTeam = (g.rows || []).some((r) => findTeam(r[0], S.teams) || findPlayer(r[0], S.players, S.teams)?.team);
  const hasPlayer = (g.rows || []).some((r) => findPlayer(r[0], S.players, S.teams)?.player) || g.source?.type === 'ffapi';
  $('#nameOpts').hidden = !(hasTeam || hasPlayer);
  $$('#nameOpts .player-opt').forEach((el) => (el.hidden = !hasPlayer));
  $('#gAutoWrap').hidden = !g.source || g.source.type === 'manual';
  const dsum = [g.decorLeft && (g.decorLeft === 'none' ? 'trái: tắt' : 'trái'), g.decorRight && (g.decorRight === 'none' ? 'phải: tắt' : 'phải')].filter(Boolean).join(' + ');
  $('#decorSum').textContent = dsum ? '· ' + dsum : '';
  if (dsum || g.vsImages === 'sides') $('#decorBox').open = true;
  if (g.source?.type === 'ffapi') { $('#ffsLimit').value = g.source.limit || 10; $('#ffsLabel').value = g.source.labelFormat || 'team.ign'; $('#ffsPoll').value = g.source.pollSec || 60; }
  $('#saved').textContent = '';
}

function patch(fields) { const g = sel(); if (!g) return; Object.assign(g, fields); scheduleSave(g); renderList(); }
$('#gName').oninput = (e) => patch({ name: e.target.value });
$('#gTitle').oninput = (e) => patch({ title: e.target.value });
$('#gTeamLabel').onchange = (e) => patch({ teamLabel: e.target.value });
$('#gPlayerLabel').onchange = (e) => patch({ playerLabel: e.target.value });
$('#gPlayerImage').onchange = (e) => { patch({ playerImage: e.target.value }); renderGrid(); };
$('#gSubtitle').oninput = (e) => patch({ subtitle: e.target.value });
$('#gUnit').oninput = (e) => patch({ unit: e.target.value });
$('#gKv').onchange = (e) => patch({ kvId: e.target.value });
$('#gAuto').onchange = (e) => patch({ autoUpdate: e.target.checked });

$('#modeSeg').onclick = (e) => {
  const b = e.target.closest('button'); const g = sel(); if (!b || !g || b.dataset.mode === g.mode) return;
  if (S.onAir[g.mode] === g.id) return toast('Graphic đang On-Air. Bấm OUT trước khi đổi kiểu hiển thị.', true);
  const allowed = MODES[b.dataset.mode].allowed;
  const chartType = allowed.includes(g.chartType) ? g.chartType : suggest(g.rows || [], b.dataset.mode).list[0];
  patch({ mode: b.dataset.mode, chartType });
  renderEditor(); loadPreview(); renderProgram();
};

// --- data source tabs ---
$('#srcTabs').onclick = (e) => {
  const b = e.target.closest('button'); const g = sel(); if (!b || !g) return;
  const defaults = { manual: {}, gsheet: { labelCol: 'A', valueCol: 'B', header: true, pollSec: 5 }, rest: { pollSec: 5, labelKey: 'label', valueKey: 'value' }, csv: { labelCol: 'A', valueCol: 'B', header: true, pollSec: 3 }, webhook: {}, ffapi: { metric: 'kills', metrics: 'kills', limit: 10, labelFormat: 'team.ign', pollSec: 60 } };
  patch({ source: { ...defaults[b.dataset.src], ...(g.source?.type === b.dataset.src ? g.source : {}), type: b.dataset.src } });
  renderEditor();
};
$$('.src-pane [data-s]').forEach((inp) => inp.addEventListener(inp.type === 'checkbox' ? 'change' : 'input', () => {
  const g = sel(); if (!g) return;
  const v = inp.type === 'checkbox' ? inp.checked : inp.type === 'number' ? Number(inp.value) || '' : inp.value.trim();
  patch({ source: { ...g.source, [inp.dataset.s]: v } });
  $$(`.src-pane [data-s="${inp.dataset.s}"]`).forEach((o) => o !== inp && (o.type === 'checkbox' ? (o.checked = inp.checked) : (o.value = inp.value)));
}));
function renderSrcStatus() {
  const g = sel(); const el = $('#srcStatus');
  if (!g || !g.source || g.source.type === 'manual') { el.textContent = ''; el.className = 'src-status'; return; }
  if (g.source.type === 'webhook') { const n = (g.rows || []).length; el.textContent = n ? `Dữ liệu hiện có: ${n} dòng. Mỗi lần nhận dữ liệu mới sẽ tự cập nhật.` : 'Đang chờ dữ liệu gửi tới…'; el.className = 'src-status'; return; }
  const st = S.sourceStatus[g.id];
  if (!st) { el.textContent = 'Đang chờ lấy dữ liệu… (cần nhập đủ link/đường dẫn)'; el.className = 'src-status'; return; }
  if (!st.ok) { el.textContent = `✕ Lỗi: ${st.error}`; el.className = 'src-status err'; return; }
  const preview = (g.rows || []).slice(0, 4).map((r) => `${r[0] || '—'}: ${r[1]}`).join(' · ');
  el.textContent = `✓ ${st.count} dòng · cập nhật ${new Date(st.at).toLocaleTimeString()} · ${preview}${(g.rows || []).length > 4 ? ' …' : ''}${st.note ? ' · ⚠ ' + st.note : ''}`;
  el.className = 'src-status ok';
}

// --- manual grid (label + N value columns, editable header) ---
function gridCols(g) { return valueColumns(g); }
function renderGrid() {
  const g = sel(); if (!g) return;
  const cols = gridCols(g);
  const rows = g.rows?.length ? g.rows : [['', '']];
  $('#grid thead').innerHTML = `<tr><th>Nhãn</th><th title="Ảnh từ Thư viện Assets">Ảnh</th>${cols.map((c, j) => `<th><input data-h="${j}" value="${esc(c)}" title="Tên cột">${cols.length > 1 ? `<button class="delcol" data-delcol="${j}" title="Xoá cột">✕</button>` : ''}</th>`).join('')}<th><button class="addcol" title="Thêm cột">+</button></th></tr>`;
  $('#grid tbody').innerHTML = rows.map((r, i) => `<tr data-i="${i}"><td><input data-c="0" value="${esc(r[0])}" placeholder="Nhãn"></td>${imgCell(g, r[0])}
    ${cols.map((_, j) => `<td class="num"><input data-c="${j + 1}" value="${esc(r[j + 1] ?? '')}" inputmode="decimal" placeholder="0"></td>`).join('')}
    <td><button class="del" title="Xoá dòng">✕</button></td></tr>`).join('');
}
function imgCell(g, label) {
  const a = rowMedia(label, S.assets, S.teams, g.images, S.players, g.playerImage); const manual = g.images?.[label]; const fp = findPlayer(label, S.players, S.teams); const team = fp?.team || findTeam(label, S.teams);
  const inner = a ? (a.type === 'video' ? `<video src="${esc(a.file)}" muted loop autoplay playsinline></video>` : `<img src="${esc(a.file)}" alt="">`) : '<span class="ph">＋</span>';
  return `<td class="img"><button class="imgbtn ${a && !manual ? 'auto' : ''}" data-imgfor="${esc(label)}" title="${a ? esc(a.name) + (manual ? ' (chọn tay)' : team ? ' (logo đội ' + esc(team.short || team.name) + ')' : ' (tự khớp theo tên)') : team ? 'Đội ' + esc(team.short || team.name) + ' chưa có logo' : 'Chọn ảnh'}">${inner}</button></td>`;
}
// image picker popover
function openPicker(btn) {
  const g = sel(); const label = btn.dataset.imgfor; const cur = g.images?.[label];
  const imgs = S.assets.filter((a) => a.type === 'image' || (a.type === 'video' && a.status === 'ready'));
  const p = $('#imgPicker');
  p.innerHTML = `<div class="it ${!cur ? 'sel' : ''}" data-pick=""><span class="ic">✦</span>Tự động theo tên</div>
    <div class="it ${cur === 'none' ? 'sel' : ''}" data-pick="none"><span class="ic">⦸</span>Không dùng ảnh</div>`
    + imgs.map((a) => `<div class="it ${cur === a.id ? 'sel' : ''}" data-pick="${a.id}">${a.type === 'video' ? `<video src="${esc(a.file)}" muted loop autoplay playsinline></video>` : `<img src="${esc(a.file)}" alt="">`}${esc(a.name)}${a.type === 'video' ? ' <span class="muted">(video, hiện 2 bên Đối đầu)</span>' : ''}</div>`).join('')
    + (imgs.length ? '' : '<div class="hint" style="padding:6px">Chưa có ảnh. Mở 🖼 Assets để tải lên.</div>');
  p.dataset.label = label;
  const r = btn.getBoundingClientRect(); p.style.left = Math.min(r.left, innerWidth - 280) + 'px'; p.style.top = Math.min(r.bottom + 4, innerHeight - 330) + 'px';
  p.classList.add('on');
}
document.addEventListener('click', (e) => {
  const btn = e.target.closest('.imgbtn'); if (btn) { e.stopPropagation(); openPicker(btn); return; }
  const it = e.target.closest('#imgPicker .it');
  if (it) {
    const g = sel(); const label = $('#imgPicker').dataset.label; const images = { ...(g.images || {}) };
    if (it.dataset.pick) images[label] = it.dataset.pick; else delete images[label];
    patch({ images }); renderGrid();
  }
  if (!e.target.closest('#imgPicker')) $('#imgPicker').classList.remove('on');
});

function parseNum(s) {
  let t = String(s).trim().replace(/[%\s]/g, '');
  if (/^-?\d{1,3}([.,]\d{3})+$/.test(t)) t = t.replace(/[.,]/g, ''); else t = t.replace(',', '.');
  return t === '' ? '' : Number(t);
}
$('#grid').addEventListener('input', (e) => {
  const inp = e.target.closest('input'); if (!inp) return;
  const g = sel();
  if (inp.dataset.h != null) { const cols = [...gridCols(g)]; cols[+inp.dataset.h] = inp.value; patch({ columns: cols }); renderCharts(); return; }
  const i = +inp.closest('tr').dataset.i; const c = +inp.dataset.c;
  const rows = (g.rows || []).map((r) => [...r]); while (rows.length <= i) rows.push(['', '']);
  rows[i][c] = c >= 1 ? (Number.isNaN(parseNum(inp.value)) ? inp.value : parseNum(inp.value)) : inp.value;
  patch({ rows }); renderCharts();
});
$('#grid').addEventListener('click', (e) => {
  const g = sel();
  if (e.target.dataset.delcol != null) {
    const j = +e.target.dataset.delcol;
    patch({ rows: (g.rows || []).map((r) => r.filter((_, k) => k !== j + 1)), columns: gridCols(g).filter((_, k) => k !== j) });
    renderGrid(); renderCharts(); return;
  }
  if (!e.target.classList.contains('del')) return;
  const i = +e.target.closest('tr').dataset.i;
  patch({ rows: (g.rows || []).filter((_, k) => k !== i) }); renderGrid(); renderCharts();
});
$('#grid').addEventListener('paste', (e) => {
  const text = e.clipboardData.getData('text'); if (!/[\t\n]/.test(text)) return; // single value: normal paste
  e.preventDefault();
  let lines = text.replace(/\r/g, '').split('\n').filter((l) => l.trim() !== '').map((l) => l.split('\t'));
  if (!lines.length) return;
  // A first line whose value cells are not numbers is the header (column names).
  const isHeader = lines.length > 1 && lines[0].length > 1 && lines[0].slice(1).every((c) => c.trim() === '' || Number.isNaN(parseNum(c)));
  const header = isHeader ? lines.shift() : null;
  const rows = lines.map((c) => (c.length === 1 ? ['', parseNum(c[0])] : [c[0].trim(), ...c.slice(1).map(parseNum)])).filter((r) => r[1] !== '' && !Number.isNaN(r[1]));
  if (!rows.length) return toast('Không đọc được số liệu từ clipboard', true);
  const fields = { rows };
  if (header) fields.columns = header.slice(1).map((s) => s.trim());
  else if ((rows[0].length - 1) !== gridCols(sel()).length) fields.columns = [];
  patch(fields); renderGrid(); renderCharts();
  toast(`Đã dán ${rows.length} dòng × ${rows[0].length - 1} cột`);
});
$('#btnAddRow').onclick = () => { const g = sel(); const w = gridCols(g).length; patch({ rows: [...(g.rows || []), ['', ...Array(w).fill('')]] }); renderGrid(); $$('#grid tbody tr:last-child input')[0]?.focus(); };
$('#grid').addEventListener('click', (e) => { if (e.target.classList.contains('addcol')) $('#btnAddCol').click(); });
$('#btnAddCol').onclick = () => {
  const g = sel(); const cols = gridCols(g);
  patch({ columns: [...cols, `Cột ${cols.length + 1}`], rows: (g.rows || [['']]).map((r) => { const x = [...r]; while (x.length < cols.length + 1) x.push(''); x.push(''); return x; }) });
  renderGrid(); renderCharts();
};

// --- chart chips + chart options ---
function renderCharts() {
  const g = sel(); if (!g) return;
  const rows = (g.rows || []).filter((r) => r[1] !== '' && !Number.isNaN(Number(r[1])));
  const { list, warn } = suggest(rows, g.mode, gridCols(g));
  const allowed = MODES[g.mode].allowed;
  $('#charts').innerHTML = Object.entries(CHARTS).map(([k, c]) => `<button class="chip ${k === g.chartType ? 'on' : ''} ${allowed.includes(k) ? '' : 'off'}" data-t="${k}" ${allowed.includes(k) ? '' : 'disabled title="Không dùng cho kiểu hiển thị này"'}>
    ${k === list[0] ? '<span class="sg">Gợi ý</span>' : ''}<span class="ic">${c.icon}</span>${c.name}</button>`).join('');
  const w = [...warn];
  if (['bar', 'donut', 'line'].includes(g.chartType) && gridCols(g).length > 1) w.push(`${CHARTS[g.chartType].name} chỉ vẽ cột đầu tiên (${gridCols(g)[0] || 'cột 1'}). Muốn hiện tất cả chỉ số thì chọn Bảng xếp hạng.`);
  if (CHARTS[g.chartType]?.multi && gridCols(g).length < 2) w.push(`${CHARTS[g.chartType].name} cần từ 2 cột số liệu trở lên (bấm "+ Cột").`);
  // Two teams with near-identical colours are hard to tell apart on air (common when colours come from similar logos).
  const rgb = (h) => [1, 3, 5].map((k) => parseInt(h.slice(k, k + 2), 16));
  const shown = (g.rows || []).slice(0, 8).map((r) => findTeam(r[0], S.teams)).filter((t) => t?.color);
  for (let i = 0; i < shown.length; i++) for (let j = i + 1; j < shown.length; j++) {
    const d = Math.hypot(...rgb(shown[i].color).map((v, k) => v - rgb(shown[j].color)[k]));
    if (d < 70) { w.push(`Màu đội ${shown[i].short || shown[i].name} và ${shown[j].short || shown[j].name} gần giống nhau, khó phân biệt trên sóng. Đổi màu trong 👥 Đội.`); i = shown.length; break; }
  }
  $('#warn').textContent = [...new Set(w)].join(' ');
  renderRaceBox(g);
  $$('#opts .opt').forEach((o) => o.classList.toggle('on', o.dataset.for === g.chartType));
  $('#gMax').value = g.max ?? ''; $('#gRaceSec').value = g.raceSec ?? ''; $('#gLoop').checked = g.loop !== false;
  const kvc = kvOf(g.kvId)?.colors || {};
  $('#gVsStyle').value = g.vsStyle || 'auto'; $('#gCompact').checked = !!g.compact; $('#gVsImages').value = g.vsImages || 'auto'; const dOpts = (cur) => {
    const media = S.assets.filter((a) => a.status === 'ready' && (a.type === 'image' || a.type === 'video'));
    const auto = { versus: 'Theo dữ liệu (ảnh tuyển thủ / đội)', radar: 'Theo dữ liệu (ảnh tuyển thủ hàng 1 / hàng 2)' }[g.chartType];
    return (auto ? `<option value="">${auto}</option><option value="none" ${cur === 'none' ? 'selected' : ''}>— Không hiện ảnh —</option>` : `<option value="">— Không —</option>`) + media.map((a) => `<option value="${a.id}" ${a.id === cur ? 'selected' : ''}>${esc(a.name)}${a.type === 'video' ? ' (video)' : ''}</option>`).join('');
  };
  $('#gDecorL').innerHTML = dOpts(g.decorLeft); $('#gDecorR').innerHTML = dOpts(g.decorRight);
  $('#gSideSize').value = g.vsSideSize || 24; $('#gSideV').textContent = (g.vsSideSize || 24) + '% bề ngang';
  $('#gSideY').value = g.vsSideY || 0; $('#gSideYV').textContent = sideYText(g.vsSideY || 0);
  $('#gSideX').value = g.vsSideX || 0; $('#gSideXV').textContent = sideXText(g.vsSideX || 0); $('#gFlipB').checked = !!g.vsFlipB;
  const tA = findTeam(g.rows?.[0]?.[0], S.teams)?.color, tB = findTeam(g.rows?.[1]?.[0], S.teams)?.color;
  $('#gColorA').value = g.colorA || tA || kvc.series?.[0] || kvc.primary || '#ff6a00';
  $('#gColorB').value = g.colorB || tB || kvc.series?.[1] || kvc.accent || '#00d1ff';
  if (g.chartType === 'versus' && gridCols(g).length >= 2) {
    const n = Math.max(gridCols(g).length, (g.rows || []).length > 2 ? (g.rows || []).length : 0);
    const lim = { popup: 6, l3: 3, bug: 3 }[g.mode];
    if (n > lim) $('#warn').textContent = [$('#warn').textContent, `${MODES[g.mode].short} nên tối đa ${lim} chỉ số để dễ đọc (đang có ${n}).`].filter(Boolean).join(' ');
  }
}
$('#charts').onclick = (e) => { const b = e.target.closest('.chip'); if (!b || b.disabled) return; patch({ chartType: b.dataset.t }); renderCharts(); };
$('#gMax').oninput = (e) => patch({ max: e.target.value === '' ? '' : Number(e.target.value) });
$('#gRaceSec').oninput = (e) => patch({ raceSec: e.target.value === '' ? '' : Number(e.target.value) });
$('#gLoop').onchange = (e) => patch({ loop: e.target.checked });
$('#gVsStyle').onchange = (e) => patch({ vsStyle: e.target.value });
$('#gVsImages').onchange = (e) => patch({ vsImages: e.target.value });
const sideYText = (v) => (+v === 0 ? 'sát đáy' : +v === 100 ? 'sát trên' : v + '% từ dưới lên');
const sideXText = (v) => (+v === 0 ? 'giữa cột' : +v > 0 ? v + '% vào trong' : -v + '% ra ngoài');
$('#gSideY').oninput = (e) => { $('#gSideYV').textContent = sideYText(e.target.value); patch({ vsSideY: +e.target.value }); };
$('#gSideX').oninput = (e) => { $('#gSideXV').textContent = sideXText(e.target.value); patch({ vsSideX: +e.target.value }); };
$('#gFlipB').onchange = (e) => patch({ vsFlipB: e.target.checked });
$('#gDecorL').onchange = (e) => patch({ decorLeft: e.target.value });
$('#gDecorR').onchange = (e) => patch({ decorRight: e.target.value });
$('#gSideSize').oninput = (e) => { $('#gSideV').textContent = e.target.value + '% bề ngang'; patch({ vsSideSize: +e.target.value }); };
$('#gCompact').onchange = (e) => patch({ compact: e.target.checked });
$('#gColorA').oninput = (e) => patch({ colorA: e.target.value });
$('#gColorB').oninput = (e) => patch({ colorB: e.target.value });
$('#gColorReset').onclick = () => { patch({ colorA: '', colorB: '' }); renderCharts(); toast('Dùng lại màu đội (Danh bạ) hoặc màu KV'); };

// --- webhook info ---
function renderWebhook() {
  const g = sel(); if (!g) return;
  const host = S.info.ips[0] || 'localhost';
  const u = `http://${host}:${S.info.port}/api/data/${g.id}`;
  $('#whUrl').value = u;
  $('#whEx').textContent = `curl -X POST ${u} -H "Content-Type: application/json" \\\n  -d '{"rows":[["Đội A",42],["Đội B",35]]}'\n\nHoặc: {"value": 128450}   {"Đội A": 42, "Đội B": 35}   hoặc nội dung CSV`;
}
$('#whCopy').onclick = () => copyText($('#whUrl').value);

// ---------------- preview ----------------
let pvReady = false;
function loadPreview() {
  const g = sel(); pvReady = false;
  if (!g) { $('#pv').src = 'about:blank'; return; }
  $('#pvMode').textContent = MODES[g.mode].name;
  $('#pv').src = `/render/?mode=${g.mode}&preview=1&checker=1`;
}
function pushPreview() {
  const g = sel(); if (!g || !pvReady) return;
  $('#pv').contentWindow.postMessage({ __livechart: true, action: 'update', mode: g.mode, payload: resolvePayload(g, kvOf(g.kvId), S.fonts, S.assets, S.teams, S.players) }, location.origin);
}
addEventListener('message', (e) => {
  if (e.origin !== location.origin || !e.data?.__livechartReady) return;
  if (e.source === $('#pv').contentWindow) { pvReady = true; pushPreview(); }
  if (e.source === $('#kvPv').contentWindow) { kvPvReady = true; pushKvPreview(); }
});

// ---------------- program ----------------
async function program(action) {
  if (ROLE === 'data') return;
  const g = sel(); if (!g && action !== 'next') return;
  await flushSave();
  const body = action === 'out' ? { action, mode: g.mode } : action === 'next' ? { action } : { action, graphicId: g.id };
  const r = await api('/api/program', { method: 'POST', body }).catch((e) => ({ ok: false, error: e.message }));
  if (!r.ok) return toast(r.error || 'Lỗi', true);
  if (action === 'next' && r.graphicId) select(r.graphicId);
}
$('#btnTake').onclick = () => program('take');
$('#btnUpdate').onclick = () => program('update');
$('#btnOut').onclick = () => program('out');
$('#btnNext').onclick = () => program('next');
addEventListener('keydown', (e) => {
  if ($('.modal.on')) return;
  const map = { F1: 'take', F2: 'update', F3: 'out', F4: 'next' };
  if (map[e.key]) { e.preventDefault(); program(map[e.key]); }
});

function renderProgram() {
  const g = sel();
  // top on-air bar
  $('#onairBar').innerHTML = Object.entries(MODES).map(([m, info]) => {
    const id = S.onAir[m]; const og = S.graphics.find((x) => x.id === id);
    const hasOut = S.renders.includes(m);
    return `<div class="oa ${id ? 'live' : ''}"><span class="noin ${hasOut ? 'on' : ''}" title="${hasOut ? 'Đã có output (vMix) kết nối' : 'Chưa có output nào mở link ' + info.short}"></span>
      <b>${info.short}</b><span class="nm">${og ? esc(og.name) : 'trống'}</span>${id ? `<button data-out="${m}">OUT</button>` : ''}</div>`;
  }).join('') + (() => { // mascot callouts: own output, shows what is playing + queue length
    const mq = S.mascotQueue || {}; const hasOut = (mq.outputs || 0) > 0; const n = (mq.queue || []).length;
    if (!hasOut && !mq.current && !(S.mascots || []).length) return '';
    return `<div class="oa ${mq.current ? 'live' : ''}" title="Character"><span class="noin ${hasOut ? 'on' : ''}" title="${hasOut ? 'Output Character đã kết nối' : 'Chưa có output Character'}"></span>
      <b>CHAR</b><span class="nm">${mq.current ? esc(mq.current.text) : 'trống'}${n ? ` · chờ ${n}` : ''}</span>${mq.current ? '<button data-mcskip="1">BỎ QUA</button>' : ''}</div>`;
  })();
  const nx = S.graphics.find((x) => x.id === nextUpId());
  $('#nextName').textContent = nx ? `· ${nx.name}` : '';
  if (!g) return;
  const liveHere = S.onAir[g.mode] === g.id; const other = S.onAir[g.mode] && !liveHere;
  $('#btnTake').innerHTML = (other ? 'THAY THẾ' : 'TAKE') + ' <kbd>F1</kbd>';
  $('#btnTake').disabled = liveHere;
  $('#btnUpdate').disabled = !liveHere;
  $('#btnOut').disabled = !S.onAir[g.mode];
  const st = $('#progStatus');
  if (liveHere) { st.textContent = `● Đang On-Air ở ${MODES[g.mode].name}. Sửa số xong bấm UPDATE.`; st.className = 'status-line live'; }
  else if (other) { st.textContent = `${MODES[g.mode].short} đang phát "${S.graphics.find((x) => x.id === S.onAir[g.mode])?.name}". TAKE sẽ thay thế.`; st.className = 'status-line'; }
  else { st.textContent = S.renders.includes(g.mode) ? 'Sẵn sàng.' : `Chưa có output ${MODES[g.mode].short} nào kết nối. Mở "Link Output" để thêm vào vMix.`; st.className = 'status-line'; }
}
$('#onairBar').onclick = (e) => { const m = e.target.dataset.out; if (m) api('/api/program', { method: 'POST', body: { action: 'out', mode: m } });
  if (e.target.dataset.mcskip) api('/api/mascot/stop', { method: 'POST', body: { clear: false } }); };

// ---------------- modals ----------------
$$('[data-open]').forEach((b) => b.onclick = () => openModal(b.dataset.open));
async function closeModal(m) { if (m.id === 'mKV' && !(await confirmLeaveKv())) return; m.classList.remove('on'); }
$$('.modal').forEach((m) => m.addEventListener('click', (e) => { if (e.target === m || e.target.closest('[data-close]')) closeModal(m); }));
addEventListener('keydown', (e) => { if (e.key === 'Escape') $$('.modal.on').forEach((m) => closeModal(m)); });
addEventListener('beforeunload', (e) => { if (kvDirty) { e.preventDefault(); e.returnValue = ''; } });
function openModal(id) {
  $('#' + id).classList.add('on');
  if (id === 'mLinks') renderLinks();
  if (id === 'mKV') { S.kvSelId = S.kvSelId || sel()?.kvId || S.kvs[0]?.id; kvMode = sel()?.mode || kvMode; renderKV(); loadKvPreview(); }
  if (id === 'mVmix') renderVmix();
  if (id === 'mMascot') renderMascot();
  if (id === 'mAssets') renderAssets();
  if (id === 'mTeams') { renderTeams(); if (tmTab === 'players') renderPlayers(); if (tmTab === 'api') renderFfApi(); }
}

// --- links ---
function renderLinks() {
  const main = S.info.ips[0] || 'localhost';
  const outRows = (h) => Object.entries(MODES).map(([m, info]) => { const u = `http://${h}:${S.info.port}/render/?mode=${m}`;
    return `<div class="link-row"><b>${info.short}</b><input readonly value="${u}"><button class="small" data-copy="${u}" title="Copy link (trong suốt) để dán vào vMix/OBS">Copy</button><button class="small" data-openurl="${u}&checker=1&safe=1" title="Mở bản xem thử có nền ô vuông">Xem thử</button></div>`; }).join('');
  const mascotRow = (h) => { const u = `http://${h}:${S.info.port}/render/mascot.html`;
    return `<div class="link-row"><b>CHARACTER</b><input readonly value="${u}"><button class="small" data-copy="${u}" title="Copy link (trong suốt) cho vMix/OBS: đặt Overlay riêng">Copy</button><button class="small" data-openurl="${u}?checker=1" title="Mở bản xem thử có nền ô vuông">Xem thử</button></div>`; };
  const simple = (k, u) => `<div class="link-row"><b>${k}</b><input readonly value="${u}"><button class="small" data-copy="${u}">Copy</button><span></span></div>`;
  const others = [...S.info.ips.slice(1), ...(main === 'localhost' ? [] : ['localhost'])]
    .map((h) => `<div class="link-group"><div class="ip">${h === 'localhost' ? 'Cùng máy với server' : 'IP ' + h}</div>${outRows(h)}${mascotRow(h)}</div>`).join('');
  const panel = `http://${main}:${S.info.port}/panel/`;
  $('#links').innerHTML = outRows(main) + mascotRow(main)
    + `<details class="more"><summary>Link khác: bảng điều khiển, nhập liệu, Stream Deck, IP khác</summary>
        <div class="link-group"><div class="ip">Bảng điều khiển từ máy khác</div>${simple('PANEL', panel)}${simple('NHẬP LIỆU', panel + '?role=data')}</div>
        ${streamDeckLinks()}${others}</details>`;
}
function streamDeckLinks() {
  const base = `http://${S.info.ips[0] || 'localhost'}:${S.info.port}`;
  const rows = [['TAKE TIẾP', `${base}/api/next`], ['OUT TẤT CẢ', `${base}/api/out?mode=all`],
    ...S.graphics.map((g) => [`TAKE ${MODES[g.mode].short}`, `${base}/api/take?id=${g.id}`, g.name]),
    ...(S.callouts || []).map((c) => ['CHARACTER', `${base}/api/mascot?id=${c.id}`, c.text]), ['CHAR: DỪNG', `${base}/api/mascot/stop`]];
  return `<div class="link-group"><div class="ip">Stream Deck / Bitfocus Companion: tạo nút "HTTP GET" với các link sau</div>${rows.map(([k, u, n]) =>
    `<div class="link-row"><b title="${esc(n || '')}">${esc(k)}</b><input readonly value="${u}" title="${esc(n || '')}"><button class="small" data-copy="${u}">Copy</button><span class="muted" style="font-size:11px">${esc(n || '')}</span></div>`).join('')}</div>`;
}
document.addEventListener('click', async (e) => {
  const c = e.target.dataset?.copy; const o = e.target.dataset?.openurl;
  if (c) copyText(c);
  if (o) window.open(o, '_blank');
});

// --- Team registry ---
const teamTimers = {};
let teamRedrawPending = false;
const typingInTeams = () => !!document.activeElement?.matches?.('#tmBody input, #tmBody select');
function refreshTeamViews() {
  if ($('#mTeams').classList.contains('on')) { if (typingInTeams()) teamRedrawPending = true; else renderTeams(); }
  renderGrid(); renderCharts(); pushPreview();
}
$('#tmBody').addEventListener('focusout', () => setTimeout(() => { if (teamRedrawPending && !typingInTeams()) { teamRedrawPending = false; renderTeams(); } }, 0));
function renderTeams() {
  const imgs = S.assets.filter((a) => a.type === 'image' && a.status === 'ready');
  const media = S.assets.filter((a) => a.status === 'ready' && (a.type === 'image' || a.type === 'video'));
  $('#tmCount').textContent = S.teams.length ? `${S.teams.length} đội` : '';
  $('#tmBody').innerHTML = S.teams.map((t) => {
    const lg = teamLogo(t, S.assets);
    return `<tr data-tid="${t.id}">
      <td class="tlogo-cell">${lg ? `<img src="${esc(lg.file)}" alt="">` : '<span class="ph">—</span>'}
        <select data-tf="logo" title="Logo"><option value="">Tự tìm theo tên${!t.logo && lg ? ' (' + esc(lg.name) + ')' : ''}</option>${imgs.map((a) => `<option value="${a.id}" ${a.id === t.logo ? 'selected' : ''}>${esc(a.name)}</option>`).join('')}</select></td>
      <td><input data-tf="name" value="${esc(t.name)}" placeholder="TP. Hồ Chí Minh"></td>
      <td><input data-tf="short" value="${esc(t.short)}" placeholder="HCM"></td>
      <td><input data-tf="aliases" value="${esc(t.aliases)}" placeholder="TP.HCM, Hồ Chí Minh"></td>
      <td class="tcolor"><input type="color" data-tf="color" value="${t.color || '#888888'}"><button class="small" data-tcolor="${t.id}" title="Lấy màu từ logo">↺</button>${t.color ? '' : '<span class="muted" title="Chưa đặt màu: dùng màu KV">·</span>'}</td>
      <td><select data-tf="character"><option value="">— Không —</option>${media.map((a) => `<option value="${a.id}" ${a.id === t.character ? 'selected' : ''}>${esc(a.name)}${a.type === 'video' ? ' (video)' : ''}</option>`).join('')}</select></td>
      <td><button class="small danger-ghost" data-tdel="${t.id}">Xoá</button></td></tr>`;
  }).join('') || '<tr><td colspan="7" class="muted" style="padding:14px">Chưa có đội nào. Bấm "Tạo từ logo trong Thư viện" hoặc "Dán từ Excel".</td></tr>';
}
function saveTeam(t, delay = 400) {
  clearTimeout(teamTimers[t.id]);
  teamTimers[t.id] = setTimeout(() => api('/api/teams', { method: 'POST', body: t }).catch((e) => toast('Không lưu được đội: ' + e.message, true)), delay);
}
$('#tmBody').addEventListener('input', (e) => {
  const f = e.target.dataset.tf; if (!f) return;
  const t = S.teams.find((x) => x.id === e.target.closest('tr').dataset.tid); if (!t) return;
  t[f] = e.target.value; saveTeam(t);
  renderGrid(); renderCharts(); pushPreview();
  if (f === 'logo') { const lg = teamLogo(t, S.assets); e.target.closest('td').querySelector('img, .ph').outerHTML = lg ? `<img src="${esc(lg.file)}" alt="">` : '<span class="ph">—</span>'; }
});
$('#tmBody').addEventListener('click', async (e) => {
  const del = e.target.dataset.tdel, colorFor = e.target.dataset.tcolor;
  if (colorFor) {
    const t = S.teams.find((x) => x.id === colorFor); const lg = teamLogo(t, S.assets);
    if (!lg) return toast('Đội này chưa có logo', true);
    const c = await dominantColor(lg.file); if (!c) return toast('Không lấy được màu từ logo', true);
    t.color = c; saveTeam(t, 0); renderTeams(); renderCharts(); pushPreview(); toast(`Màu ${t.short || t.name}: ${c}`);
  }
  if (del) {
    const t = S.teams.find((x) => x.id === del); if (!confirm(`Xoá đội "${t?.name || t?.short}"?`)) return;
    const before = S.teams; S.teams = S.teams.filter((x) => x.id !== del); refreshTeamViews();
    try { await api('/api/teams/' + del, { method: 'DELETE' }); } catch (err) { S.teams = before; refreshTeamViews(); toast(err.message, true); }
  }
});
$('#tmAdd').onclick = async () => {
  const t = await api('/api/teams', { method: 'POST', body: { name: 'Đội mới', short: '' } });
  if (!S.teams.some((x) => x.id === t.id)) S.teams.push(t);
  renderTeams(); $('#tmBody tr:last-child [data-tf=name]')?.select();
};
// Most common saturated colour of a logo (ignores transparent, grey, near-white and near-black pixels).
async function dominantColor(url) {
  const img = new Image(); img.crossOrigin = 'anonymous'; img.src = url;
  try { await Promise.race([img.decode(), new Promise((_, no) => setTimeout(no, 3000))]); } catch { return null; }
  const c = document.createElement('canvas'); c.width = c.height = 64; const x = c.getContext('2d');
  x.drawImage(img, 0, 0, 64, 64); const d = x.getImageData(0, 0, 64, 64).data;
  const bins = new Map();
  for (let i = 0; i < d.length; i += 4) {
    const [r, g, b, a] = [d[i], d[i + 1], d[i + 2], d[i + 3]]; if (a < 128) continue;
    const mx = Math.max(r, g, b), mn = Math.min(r, g, b); const sat = mx ? (mx - mn) / mx : 0;
    if (sat < 0.3 || mx < 50 || (mn > 225)) continue;
    const k = ((r >> 4) << 8) | ((g >> 4) << 4) | (b >> 4);
    const e = bins.get(k) || { n: 0, r: 0, g: 0, b: 0 }; e.n++; e.r += r; e.g += g; e.b += b; bins.set(k, e);
  }
  const best = [...bins.values()].sort((a, b) => b.n - a.n)[0]; if (!best) return null;
  return '#' + [best.r, best.g, best.b].map((v) => Math.round(v / best.n).toString(16).padStart(2, '0')).join('');
}
$('#tmFromLogos').onclick = async () => {
  const logos = S.assets.filter((a) => a.type === 'image' && a.status === 'ready' && a.kind === 'logo');
  const fresh = logos.filter((a) => !S.teams.some((t) => teamLogo(t, S.assets)?.id === a.id));
  if (!fresh.length) return toast('Mọi logo trong Thư viện đã có đội');
  const teams = [];
  for (const a of fresh) teams.push({ name: a.name, short: a.name, logo: a.id, color: (await dominantColor(a.file)) || '' });
  const r = await api('/api/teams/bulk', { method: 'POST', body: { teams, mode: 'merge' } });
  S.teams = r.teams; renderTeams(); refreshTeamViews();
  toast(`Đã tạo ${teams.length} đội từ logo. Hãy sửa lại Tên đầy đủ cho từng đội.`);
};
$('#tmPasteToggle').onclick = () => { $('#tmPaste').hidden = !$('#tmPaste').hidden; if (!$('#tmPaste').hidden) $('#tmPasteText').focus(); };
$('#tmPasteApply').onclick = async () => {
  const lines = $('#tmPasteText').value.replace(/\r/g, '').split('\n').map((l) => l.split(/\t|;/).map((c) => c.trim())).filter((c) => c.some(Boolean));
  if (lines.length && /t[eê]n|name/i.test(lines[0][0] || '')) lines.shift(); // header row
  const teams = lines.map(([name, short, color, aliases]) => ({ name, short: short || '', color: /^#?[0-9a-f]{6}$/i.test(color || '') ? (color.startsWith('#') ? color : '#' + color) : '', aliases: aliases || (color && !/^#?[0-9a-f]{6}$/i.test(color) ? color : '') }));
  if (!teams.length) return toast('Không đọc được dòng nào', true);
  const r = await api('/api/teams/bulk', { method: 'POST', body: { teams, mode: 'merge' } });
  S.teams = r.teams; $('#tmPasteText').value = ''; $('#tmPaste').hidden = true; renderTeams(); refreshTeamViews();
  toast(`Đã nhập ${teams.length} đội`);
};
$('#tmAutoColor').onclick = async () => {
  let n = 0;
  for (const t of S.teams.filter((x) => !x.color)) { const lg = teamLogo(t, S.assets); const c = lg && await dominantColor(lg.file); if (c) { t.color = c; n++; } }
  if (!n) return toast('Không có đội nào cần lấy màu (hoặc chưa có logo)');
  const r = await api('/api/teams/bulk', { method: 'POST', body: { teams: S.teams, mode: 'replace' } });
  S.teams = r.teams; renderTeams(); refreshTeamViews(); toast(`Đã lấy màu cho ${n} đội`);
};

// --- Players + FF Stats API (inside the team registry dialog) ---
let tmTab = 'teams', ffTournaments = [];
$('#tmTabs').onclick = (e) => {
  const b = e.target.closest('button'); if (!b) return; tmTab = b.dataset.tm;
  $$('#tmTabs button').forEach((x) => x.classList.toggle('on', x === b));
  $$('#mTeams .tm-pane').forEach((p) => (p.hidden = p.dataset.tmp !== tmTab));
  if (tmTab === 'players') renderPlayers(); if (tmTab === 'api') renderFfApi();
};
const teamShort = (id) => { const t = S.teams.find((x) => x.id === id); return t ? (t.short || t.name) : ''; };
function playerThumb(p) { const a = p.photo ? S.assets.find((x) => x.id === p.photo) : null; const u = a?.type === 'video' ? a.poster : a?.file || p.photoUrl; return u ? `<img src="${esc(u)}" alt="">` : '<span class="ph">—</span>'; }
function renderPlayers() {
  $('#plCount').textContent = S.players.length ? `(${S.players.length})` : '';
  const f = $('#plFilter').value;
  $('#plFilter').innerHTML = '<option value="">Tất cả đội</option>' + S.teams.map((t) => `<option value="${t.id}">${esc(t.short || t.name)}</option>`).join('');
  $('#plFilter').value = f;
  const teamOpts = (cur) => '<option value="">— Đội —</option>' + S.teams.map((t) => `<option value="${t.id}" ${t.id === cur ? 'selected' : ''}>${esc(t.short || t.name)}</option>`).join('');
  const media = S.assets.filter((a) => a.status === 'ready' && (a.type === 'image' || a.type === 'video'));
  const list = S.players.filter((p) => !f || p.teamId === f).sort((a, b) => teamShort(a.teamId).localeCompare(teamShort(b.teamId)) || a.ign.localeCompare(b.ign));
  $('#plBody').innerHTML = list.map((p) => `<tr data-pid="${p.id}">
      <td class="tlogo-cell">${playerThumb(p)}<select data-pf="photo" title="Ảnh / nhân vật tách nền"><option value="">${p.photoUrl ? 'Ảnh từ API' : '— Không —'}</option>${media.map((a) => `<option value="${a.id}" ${a.id === p.photo ? 'selected' : ''}>${esc(a.name)}${a.type === 'video' ? ' (video)' : ''}</option>`).join('')}</select></td>
      <td><select data-pf="teamId">${teamOpts(p.teamId)}</select></td>
      <td><input data-pf="ign" value="${esc(p.ign)}" placeholder="Dragon"></td>
      <td><code class="onair-name">${esc(teamShort(p.teamId) ? teamShort(p.teamId) + '.' + p.ign : p.ign)}</code></td>
      <td><input data-pf="uid" value="${esc(p.uid)}" placeholder="UID"></td>
      <td><input data-pf="role" value="${esc(p.role)}" placeholder="Rusher"></td>
      <td><input data-pf="aliases" value="${esc(p.aliases)}" placeholder="Tên khác"></td>
      <td><button class="small danger-ghost" data-pdel="${p.id}">Xoá</button></td></tr>`).join('')
    || '<tr><td colspan="8" class="muted" style="padding:14px">Chưa có tuyển thủ. Bấm "Dán từ Excel" hoặc "Đồng bộ từ FF Stats API".</td></tr>';
}
$('#plFilter').onchange = renderPlayers;
const playerTimers = {};
$('#plBody').addEventListener('input', (e) => {
  const f = e.target.dataset.pf; if (!f) return;
  const p = S.players.find((x) => x.id === e.target.closest('tr').dataset.pid); if (!p) return;
  p[f] = e.target.value;
  clearTimeout(playerTimers[p.id]); playerTimers[p.id] = setTimeout(() => api('/api/players', { method: 'POST', body: p }).catch((err) => toast(err.message, true)), 400);
  const tr = e.target.closest('tr');
  tr.querySelector('.onair-name').textContent = teamShort(p.teamId) ? teamShort(p.teamId) + '.' + p.ign : p.ign;
  if (f === 'photo') tr.querySelector('.tlogo-cell img, .tlogo-cell .ph').outerHTML = playerThumb(p);
  renderGrid(); pushPreview();
});
$('#plBody').addEventListener('click', async (e) => {
  const id = e.target.dataset.pdel; if (!id) return;
  const p = S.players.find((x) => x.id === id); if (!confirm(`Xoá tuyển thủ "${p?.ign}"?`)) return;
  const before = S.players; S.players = S.players.filter((x) => x.id !== id); renderPlayers(); renderGrid(); pushPreview();
  try { await api('/api/players/' + id, { method: 'DELETE' }); } catch (err) { S.players = before; renderPlayers(); toast(err.message, true); }
});
$('#plAdd').onclick = async () => {
  const p = await api('/api/players', { method: 'POST', body: { ign: 'Tuyển thủ mới', teamId: $('#plFilter').value || S.teams[0]?.id || '' } });
  if (!S.players.some((x) => x.id === p.id)) S.players.push(p); renderPlayers();
};
$('#plPasteToggle').onclick = () => { $('#plPaste').hidden = !$('#plPaste').hidden; if (!$('#plPaste').hidden) $('#plPasteText').focus(); };
$('#plPasteApply').onclick = async () => {
  const lines = $('#plPasteText').value.replace(/\r/g, '').split('\n').map((l) => l.split(/\t|;/).map((c) => c.trim())).filter((c) => c.some(Boolean));
  if (lines.length && /t[eê]n|ign|đội|team/i.test(lines[0].join(' '))) lines.shift();
  const missing = new Set(); const players = [];
  for (const c of lines) {
    let short, ign, uid, role;
    const dot = /^([^.\s]{1,12})\.(.+)$/.exec(c[0]);
    if (dot) { [short, ign] = [dot[1], dot[2]]; [uid, role] = [c[1], c[2]]; } else { [short, ign, uid, role] = c; }
    const team = findTeam(short, S.teams);
    if (!team) { missing.add(short); continue; }
    if (ign) players.push({ teamId: team.id, ign, uid: uid || '', role: role || '' });
  }
  if (!players.length) return toast(missing.size ? `Chưa có đội: ${[...missing].join(', ')}. Thêm đội trước.` : 'Không đọc được dòng nào', true);
  const r = await api('/api/players/bulk', { method: 'POST', body: { players, mode: 'merge' } });
  S.players = r.players; $('#plPasteText').value = ''; $('#plPaste').hidden = true; renderPlayers(); renderGrid(); pushPreview();
  toast(`Đã nhập ${players.length} tuyển thủ` + (missing.size ? ` · bỏ qua đội chưa có: ${[...missing].join(', ')}` : ''), !!missing.size);
};
// FF Stats API settings / roster sync
function renderFfApi() {
  $('#ffBase').value = S.ffapi?.baseUrl || ''; $('#ffToken').value = S.ffapi?.hasToken ? '••••' : '';
  $('#ffStatus').textContent = S.ffapi?.baseUrl ? (S.ffapi.hasToken ? 'Đã lưu địa chỉ + token' : 'Đã lưu địa chỉ, chưa có token') : '';
}
function fillSeries(sel, roundSel, cur = '', curRound = '') {
  sel.innerHTML = '<option value="">— Chọn giải —</option>' + ffTournaments.map((t) => `<option value="${esc(t.series)}" ${t.series === cur ? 'selected' : ''}>${esc(t.series)}</option>`).join('');
  const t = ffTournaments.find((x) => x.series === cur);
  roundSel.innerHTML = '<option value="">Tất cả vòng</option>' + (t?.rounds || []).map((r) => `<option value="${esc(r.round)}" ${r.round === curRound ? 'selected' : ''}>${esc(r.round)}</option>`).join('');
}
async function loadTournaments() {
  const r = await api('/api/ffapi/test');
  if (!r.ok) throw new Error(r.error);
  ffTournaments = r.tournaments; return r;
}
$('#ffSave').onclick = async () => {
  S.ffapi = await api('/api/ffapi/settings', { method: 'POST', body: { baseUrl: $('#ffBase').value, token: $('#ffToken').value } });
  renderFfApi(); toast('Đã lưu cấu hình FF Stats API');
};
$('#ffTest').onclick = async () => {
  await $('#ffSave').onclick();
  $('#ffStatus').textContent = 'Đang kết nối…';
  try { await loadTournaments(); $('#ffStatus').innerHTML = `<span class="ok">✓ Kết nối được · ${ffTournaments.length} giải</span>`; fillSeries($('#ffSeries'), $('#ffRound')); fillCsSyncTournaments(); }
  catch (err) { $('#ffStatus').innerHTML = `<span class="bad">✕ ${esc(err.message)}</span>`; }
};
$('#ffSeries').onchange = (e) => fillSeries($('#ffSeries'), $('#ffRound'), e.target.value);
async function syncRoster(series, round) {
  const r = await api('/api/ffapi/sync-roster', { method: 'POST', body: { tournament_series: series, round, ...seriesDates(series, round) } });
  if (!r.ok) return toast('Đồng bộ lỗi: ' + r.error, true);
  toast(`Đồng bộ xong: thêm ${r.teams} đội, ${r.players} tuyển thủ${r.renamed ? `, cập nhật ${r.renamed} tên theo mapping` : ''} (giải có ${r.totalTeams} đội, ${r.totalPlayers} tuyển thủ trong top)`);
}
$('#ffSyncRoster').onclick = () => syncRoster($('#ffSeries').value, $('#ffRound').value); // no series = last 30 days
$('#plSync').onclick = () => { $('#tmTabs [data-tm=api]').click(); toast('Chọn giải rồi bấm "Đồng bộ đội + tuyển thủ của giải này"'); };

// graphic source "FF Stats API"
const FF_METRICS = { kills: 'Hạ gục', damage: 'Sát thương', rating: 'Rating', damage_per_match: 'ST/trận', booyah: 'Booyah', mvp: 'MVP', headshot_pct: 'Headshot %', matches: 'Số trận' };
async function renderFfSource() {
  const g = sel(); if (!g || g.source?.type !== 'ffapi') return;
  const cs = g.source.mode === 'cs';
  renderPick(g); renderRaceBox(g);
  $$('#ffsMode button').forEach((b) => b.classList.toggle('on', b.dataset.m === (cs ? 'cs' : 'br')));
  $('#ffsBR').hidden = cs; $('#ffsCS').hidden = !cs;
  if (cs) return renderCsSource(g);
  if (!ffTournaments.length && S.ffapi?.baseUrl) { try { await loadTournaments(); } catch (err) { $('#srcStatus').textContent = '✕ ' + err.message; $('#srcStatus').className = 'src-status err'; } }
  fillSeries($('#ffsSeries'), $('#ffsRound'), g.source.series || '', g.source.round || '');
  if (g.source.series && !ffTournaments.some((t) => t.series === g.source.series)) $('#ffsSeries').insertAdjacentHTML('beforeend', `<option value="${esc(g.source.series)}" selected>${esc(g.source.series)}</option>`);
  const chosen = String(g.source.metrics || g.source.metric || 'kills').split(',');
  $('#ffsMetric').innerHTML = Object.entries(FF_METRICS).map(([k, n]) => `<option value="${k}" ${k === (g.source.metric || chosen[0]) ? 'selected' : ''}>${n}</option>`).join('');
  $('#ffsCols').innerHTML = Object.entries(FF_METRICS).map(([k, n]) => `<label class="check"><input type="checkbox" value="${k}" ${chosen.includes(k) ? 'checked' : ''}> ${n}</label>`).join('');
}
function patchFfSource(fields) { const g = sel(); patch({ source: { ...g.source, ...fields } }); }
// Bar race frames: metric columns (default) or Game 1, 2, 3… / days built by the server from the match list
const RACE_METRIC_NAME = (src) => {
  if (src.mode !== 'cs') return FF_METRICS[src.metric || String(src.metrics || 'kills').split(',')[0]] || 'Hạ gục';
  return ['players', 'matchPlayers'].includes(src.csView) ? (CS_PLAYER_NAMES[src.csMetric || String(src.csMetrics || 'kills').split(',')[0]] || 'Hạ gục') : (CS_TEAM_NAMES[String(src.csTeamCols || 'wins').split(',')[0]] || 'Thắng');
};
const CS_PLAYER_NAMES = { kills: 'Hạ gục', deaths: 'Chết', kd: 'K/D', damage: 'Sát thương', knock_down: 'Knock', rescue: 'Cứu', headshot_pct: 'Headshot %' };
const CS_TEAM_NAMES = { wins: 'Thắng', losses: 'Thua', round_diff: 'Hiệu số', rounds_won: 'Round thắng', rounds_lost: 'Round thua', kills: 'Hạ gục', damage: 'Sát thương', matches: 'Số trận' };
function renderRaceBox(g) {
  const box = $('#ffRace'); if (!box) return;
  const on = g?.chartType === 'barrace' && g.source?.type === 'ffapi';
  box.hidden = !on; if (!on) return;
  const by = ['game', 'day'].includes(g.source.raceBy) ? g.source.raceBy : 'metric';
  const br = g.source.mode !== 'cs';
  $$('#ffRaceBy button').forEach((b) => { b.classList.toggle('on', b.dataset.r === by); b.disabled = false; b.title = ''; });
  $('#ffRaceCumWrap').hidden = by === 'metric';
  $('#ffRaceCum').checked = g.source.raceCum !== false;
  $('#ffRaceNote').textContent = by === 'metric' ? 'Mỗi cột số liệu được tick là 1 mốc.'
    : by === 'game' && br && !['kills', 'damage', 'booyah', 'headshot_pct', 'damage_per_match', 'matches'].includes(g.source.metric || 'kills') ? `${RACE_METRIC_NAME(g.source)} không có theo từng game: bar race sẽ chạy Hạ gục. Đổi "Xếp hạng theo" sang Hạ gục / Sát thương / Booyah / Headshot %.`
    : `Chỉ số chạy: ${RACE_METRIC_NAME(g.source)} (đổi ở ô "Xếp hạng theo"${g.source.mode === 'cs' && !['players', 'matchPlayers'].includes(g.source.csView) ? ' / cột đầu tiên được tick' : ''}). Mỗi ${by === 'game' ? 'trận' : 'ngày có trận'} là 1 mốc.`;
}
$('#ffRaceBy').onclick = (e) => { const b = e.target.closest('button'); if (!b) return; patchFfSource({ raceBy: b.dataset.r }); renderRaceBox(sel()); };
$('#ffRaceCum').onchange = (e) => { patchFfSource({ raceCum: e.target.checked }); };
// ---------- pick specific teams / players ----------
// source.pick = [{ id, label }] (API ids, display order). Candidates come from the API for the chosen tournament/round,
// so only teams/players with data there are offered. CS: kind follows the view (BXH đội = team, Top tuyển thủ = player).
function pickKindOf(src) { return src.mode === 'cs' ? ((src.csView || 'standings') === 'standings' ? 'team' : 'player') : (src.pickKind || 'player'); }
const pickItems = (src) => (Array.isArray(src.pick) ? src.pick : []).filter((x) => x && typeof x === 'object');
const candCache = {};
function candKey(src) { const k = pickKindOf(src); return src.mode === 'cs' ? `cs|${k}|${src.tournament || ''}` : `br|${k}|${src.series || ''}|${src.round || ''}`; }
async function loadCandidates(src) {
  const key = candKey(src); if (candCache[key]) return candCache[key];
  const cs = src.mode === 'cs';
  const q = new URLSearchParams(cs ? { mode: 'cs', kind: pickKindOf(src), tournament: src.tournament || '' }
    : { mode: 'br', kind: pickKindOf(src), series: src.series || '', round: src.round || '', start_date: src.start_date || '', end_date: src.end_date || '' });
  const r = await api('/api/ffapi/candidates?' + q);
  if (!r.ok) throw new Error(r.error);
  return (candCache[key] = r.items);
}
const chipColor = (label) => { const m = /^([^.\s]{1,12})\./.exec(label); return (findTeam(m ? m[1] : label, S.teams))?.color || ''; };
async function renderPick(g) {
  const src = g.source; const kind = pickKindOf(src);
  const usable = src.mode !== 'cs' || ['standings', 'players'].includes(src.csView || 'standings');
  $('#ffPick').hidden = !usable;
  if (!usable) return;
  const on = !!src.pickOn;
  $$('#ffPickMode button').forEach((b) => b.classList.toggle('on', b.dataset.p === (on ? 'pick' : 'top')));
  $('#ffPickKind').hidden = !on || src.mode === 'cs';
  $$('#ffPickKind button').forEach((b) => b.classList.toggle('on', b.dataset.k === kind));
  $('#ffPickArea').hidden = !on;
  $('#ffsLimit').closest('div').hidden = on;
  if (!on) return;
  const items = pickItems(src);
  $('#ffPickChips').innerHTML = items.map((e, i) => {
    const c = chipColor(e.label);
    return `<span class="pick-chip"><span class="n">${i + 1}</span>${c ? `<i style="background:${c}"></i>` : ''}${esc(e.label)}${i ? `<button data-pup="${i}" title="Lên trước">◀</button>` : ''}<button data-pdel="${i}" title="Bỏ">×</button></span>`;
  }).join('') || '<span class="muted" style="font-size:12px">Chưa chọn. Thứ tự chọn là thứ tự trên chart; chọn 2 để dùng chart Đối đầu.</span>';
  const needScope = src.mode === 'cs' ? !src.tournament : !src.series;
  $('#ffPickSearch').disabled = needScope;
  $('#ffPickSearch').placeholder = needScope ? 'Chọn giải trước' : 'Đang tải danh sách…';
  if (needScope) return;
  try {
    const cands = await loadCandidates(src);
    if (sel()?.id !== g.id) return;
    const chosen = new Set(items.map((e) => e.id || e.label));
    $('#ffPickList').innerHTML = cands.filter((c) => !chosen.has(c.id || c.label)).map((c) => `<option value="${esc(c.label)}">${esc(c.sub || '')}</option>`).join('');
    $('#ffPickSearch').placeholder = cands.length ? `Gõ tên ${kind === 'team' ? 'đội' : 'tuyển thủ'} để thêm (${cands.length} có số liệu)` : 'Giải này chưa có số liệu';
  } catch (err) { $('#ffPickSearch').placeholder = '✕ ' + err.message; }
}
$('#ffPickMode').onclick = (e) => { const b = e.target.closest('button'); if (!b) return; patchFfSource({ pickOn: b.dataset.p === 'pick' }); renderEditor(); };
$('#ffPickKind').onclick = (e) => { const b = e.target.closest('button'); if (!b) return; const g = sel(); if (b.dataset.k === pickKindOf(g.source)) return; patchFfSource({ pickKind: b.dataset.k, pick: [] }); renderFfSource(); };
$('#ffPickSearch').addEventListener('input', async (e) => { // choosing a datalist option fires input with its full value
  const g = sel(); const v = e.target.value.trim(); if (!v) return;
  const cands = candCache[candKey(g.source)] || [];
  const hit = cands.find((c) => c.label.toLowerCase() === v.toLowerCase());
  if (!hit) return;
  const items = pickItems(g.source);
  if (!items.some((x) => (x.id && x.id === hit.id) || x.label === hit.label)) items.push({ id: hit.id, label: hit.label });
  e.target.value = ''; patchFfSource({ pick: items, pickKind: pickKindOf(g.source) }); renderFfSource();
});
$('#ffPickChips').onclick = (e) => {
  const g = sel(); const items = pickItems(g.source);
  const del = e.target.dataset.pdel, up = e.target.dataset.pup;
  if (del != null) items.splice(+del, 1);
  if (up != null) { const i = +up; [items[i - 1], items[i]] = [items[i], items[i - 1]]; }
  if (del != null || up != null) { patchFfSource({ pick: items }); renderFfSource(); }
};
const seriesDates = (series, round) => { const t = ffTournaments.find((x) => x.series === series); const r = t?.rounds?.find((x) => x.round === round); return { start_date: (r || t)?.start_date || '', end_date: (r || t)?.end_date || '' }; };
$('#ffsSeries').onchange = (e) => { fillSeries($('#ffsSeries'), $('#ffsRound'), e.target.value); patchFfSource({ series: e.target.value, round: '', ...seriesDates(e.target.value, '') }); };
$('#ffsRound').onchange = (e) => patchFfSource({ round: e.target.value, ...seriesDates($('#ffsSeries').value, e.target.value) });
$('#ffsMetric').onchange = (e) => { const cols = [...$$('#ffsCols input:checked')].map((i) => i.value); if (!cols.includes(e.target.value)) cols.unshift(e.target.value); patchFfSource({ metric: e.target.value, metrics: cols.join(',') }); renderFfSource(); };
$('#ffsCols').onchange = () => { const cols = [...$$('#ffsCols input:checked')].map((i) => i.value); patchFfSource({ metrics: (cols.length ? cols : [$('#ffsMetric').value]).join(',') }); };
$('#ffsLimit').oninput = (e) => patchFfSource({ limit: Math.max(1, Math.min(50, Number(e.target.value) || 10)) });
$('#ffsLabel').onchange = (e) => patchFfSource({ labelFormat: e.target.value });
$('#ffsPoll').oninput = (e) => patchFfSource({ pollSec: Math.max(15, Number(e.target.value) || 60) });
// ---------- FF Stats API source: Clash Squad mode ----------
const CS_VIEW_COLS = {
  standings: { key: 'csTeamCols', def: 'wins,round_diff,kills', opts: { wins: 'Thắng', losses: 'Thua', round_diff: 'Hiệu số', rounds_won: 'Round thắng', rounds_lost: 'Round thua', kills: 'Hạ gục', damage: 'Sát thương', matches: 'Số trận' } },
  players: { key: 'csMetrics', def: 'kills', opts: { kills: 'Hạ gục', deaths: 'Chết', kd: 'K/D', damage: 'Sát thương', knock_down: 'Knock', rescue: 'Cứu', headshot_pct: 'Headshot %' } },
  match: { key: 'csMatchCols', def: 'score,kills,damage', opts: { score: 'Round', kills: 'Hạ gục', damage: 'Sát thương' } },
  matchPlayers: { key: 'csMetrics', def: 'kills,deaths,damage', opts: { kills: 'Hạ gục', deaths: 'Chết', kd: 'K/D', damage: 'Sát thương', knock_down: 'Knock', rescue: 'Cứu', headshot_pct: 'Headshot %' } },
};
let csTournaments = null, csMatchCache = {};
async function loadCsTournaments(force) {
  if (csTournaments && !force) return csTournaments;
  const r = await api('/api/ffapi/cs-tournaments'); if (!r.ok) throw new Error(r.error);
  return (csTournaments = r.tournaments);
}
async function loadCsMatches(t) {
  if (!t) return [];
  if (csMatchCache[t]) return csMatchCache[t];
  const r = await api('/api/ffapi/cs-matches?tournament=' + encodeURIComponent(t)); if (!r.ok) throw new Error(r.error);
  return (csMatchCache[t] = r.matches);
}
async function renderCsSource(g) {
  const src = g.source; const view = src.csView || 'standings'; const spec = CS_VIEW_COLS[view];
  $('#csView').value = view;
  $('#ffsCS .cs-match').hidden = !(view === 'match' || view === 'matchPlayers');
  $('#ffsCS .cs-players').hidden = view !== 'players';
  $('#ffsCS .cs-limit').hidden = view === 'match' || (!!src.pickOn && ['standings', 'players'].includes(view));
  $('#csLimit').value = src.limit || '';
  try {
    const list = await loadCsTournaments();
    $('#csTournament').innerHTML = '<option value="">— Chọn giải —</option>' + list.map((t) => `<option value="${esc(t.name)}" ${t.name === src.tournament ? 'selected' : ''}>${esc(t.name)}</option>`).join('');
  } catch (err) { $('#csTournament').innerHTML = `<option value="">✕ ${esc(err.message)}</option>`; }
  const chosen = String(src[spec.key] || spec.def).split(',');
  $('#csCols').innerHTML = Object.entries(spec.opts).map(([k, n]) => `<label class="check"><input type="checkbox" value="${k}" ${chosen.includes(k) ? 'checked' : ''}> ${n}</label>`).join('');
  if (view === 'players') $('#csMetric').innerHTML = Object.entries(spec.opts).map(([k, n]) => `<option value="${k}" ${k === (src.csMetric || chosen[0]) ? 'selected' : ''}>${n}</option>`).join('');
  if (!$('#ffsCS .cs-match').hidden) {
    let ms = []; try { ms = await loadCsMatches(src.tournament); } catch {}
    $('#csMatch').innerHTML = '<option value="">Trận mới nhất (tự động)</option>' + ms.map((m) => `<option value="${esc(m.match_id)}" ${m.match_id === src.matchId ? 'selected' : ''}>${esc(m.team_a?.short || '?')} ${m.team_a?.score ?? ''}–${m.team_b?.score ?? ''} ${esc(m.team_b?.short || '?')} · ${esc(m.date || '')}</option>`).join('');
  }
}
$('#ffsMode').onclick = (e) => {
  const b = e.target.closest('button'); if (!b) return; const g = sel();
  const fields = b.dataset.m === 'cs' ? { mode: 'cs', csView: g.source.csView || 'standings', pollSec: g.source.pollSec || 30 } : { mode: 'br' };
  patchFfSource(fields); renderFfSource();
};
$('#csTournament').onchange = (e) => { csMatchCache = {}; patchFfSource({ tournament: e.target.value, matchId: '' }); renderFfSource(); };
$('#csView').onchange = (e) => { const g = sel(); const was = pickKindOf(g.source); const next = pickKindOf({ ...g.source, csView: e.target.value }); patchFfSource({ csView: e.target.value, ...(was !== next ? { pick: [] } : {}), ...(e.target.value === 'match' ? { pollSec: 15 } : {}) }); renderFfSource(); };
$('#csMatch').onchange = (e) => patchFfSource({ matchId: e.target.value });
$('#csMetric').onchange = (e) => { const g = sel(); const cols = String(g.source.csMetrics || 'kills').split(','); if (!cols.includes(e.target.value)) cols.unshift(e.target.value); patchFfSource({ csMetric: e.target.value, csMetrics: cols.join(',') }); renderFfSource(); };
$('#csCols').onchange = () => {
  const g = sel(); const spec = CS_VIEW_COLS[g.source.csView || 'standings'];
  const cols = [...$$('#csCols input:checked')].map((i) => i.value);
  patchFfSource({ [spec.key]: (cols.length ? cols : [spec.def.split(',')[0]]).join(',') });
};
$('#csLimit').oninput = (e) => patchFfSource({ limit: Math.max(1, Math.min(50, Number(e.target.value) || 10)) });

// roster sync for Clash Squad (👥 Đội → FF Stats API)
async function fillCsSyncTournaments() {
  try { const list = await loadCsTournaments(true); $('#ffCsTournament').innerHTML = '<option value="">— Chọn giải CS —</option>' + list.map((t) => `<option value="${esc(t.name)}">${esc(t.name)}</option>`).join(''); }
  catch (err) { $('#ffCsTournament').innerHTML = `<option value="">✕ ${esc(err.message)}</option>`; }
}
$('#ffCsSync').onclick = async () => {
  const t = $('#ffCsTournament').value; if (!t) return toast('Chọn giải Clash Squad trước', true);
  const r = await api('/api/ffapi/sync-roster', { method: 'POST', body: { mode: 'cs', tournament: t } });
  if (!r.ok) return toast('Đồng bộ lỗi: ' + r.error, true);
  toast(`Đồng bộ CS xong: thêm ${r.teams} đội, ${r.players} tuyển thủ${r.renamed ? `, cập nhật ${r.renamed} tên theo mapping` : ''}`);
};


// --- Import KV / overlay -> automatic palette ---
let kvPalPending = null;
const swatch = (h, label) => `<span class="sw-chip"><i style="background:${h}"></i>${label ? `<b>${label}</b>` : ''}<code>${h}</code></span>`;
async function analyzeKvImage(url) {
  const px = await loadPixels(url, 120);
  if (px.length < 50) throw new Error('Ảnh gần như trong suốt, không đủ màu để phân tích');
  return paletteToKv(kmeans(px, 8));
}
function showKvPalette(pal, url) {
  kvPalPending = { pal, url };
  $('#kvPal').hidden = false;
  $('#kvPal .pal-swatches').innerHTML = pal.swatches.map((c) => `<i title="${c.hex} · ${Math.round(c.share * 100)}%" style="background:${c.hex};flex:${Math.max(0.6, c.share * 20)}"></i>`).join('');
  $('#kvPal .pal-roles').innerHTML = swatch(pal.bg, 'Nền') + swatch(pal.primary, 'Chính') + swatch(pal.accent, 'Phụ') + swatch(pal.text, 'Chữ') + swatch(pal.muted, 'Chữ phụ');
  $('#kvPal .pal-series').innerHTML = pal.series.map((h) => `<i style="background:${h}" title="${h}"></i>`).join('');
}
$('#kvImport').onchange = async (e) => {
  const f = e.target.files[0]; if (!f) return;
  try {
    toast('Đang phân tích màu…');
    const r = await upload('bg', f);
    const pal = await analyzeKvImage(r.file);
    showKvPalette(pal, r.file); toast('Đã lấy bảng màu. Kiểm tra rồi bấm "Áp dụng".');
  } catch (err) { toast(err.message, true); }
  e.target.value = '';
};
$('#kvFromBg').onclick = async () => {
  const L = lyNow(); if (!L.bgImage) return toast('KV này chưa có ảnh nền ở ' + MODES[kvMode].name, true);
  try { showKvPalette(await analyzeKvImage(L.bgImage), null); } catch (err) { toast(err.message, true); }
};
$('#kvPalApply').onclick = async () => {
  if (!kvPalPending) return;
  const { pal, url } = kvPalPending;
  patchKV({ colors: { ...kvSel().colors, bg: pal.bg, primary: pal.primary, accent: pal.accent, text: pal.text, muted: pal.muted, series: pal.series } });
  if (url && $('#kvImportBg').checked) {
    const img = new Image(); img.src = url; await Promise.race([img.decode(), new Promise((ok) => setTimeout(ok, 2000))]).catch(() => {});
    const fields = { bgImage: url, hideBg: true };
    if (img.naturalWidth && img.naturalWidth <= 1920 && img.naturalHeight <= 1080 && !(img.naturalWidth === 1920 && img.naturalHeight === 1080)) { fields.w = img.naturalWidth; fields.h = img.naturalHeight; }
    patchLayout(fields);
  }
  renderKV(); $('#kvPal').hidden = true; kvPalPending = null; toast('Đã áp dụng bảng màu vào KV');
};
$('#kvPalCancel').onclick = () => { $('#kvPal').hidden = true; kvPalPending = null; };

// --- Team colours suggested from the KV background ---
let teamSuggest = null;
async function kvBackgroundHex(kv, mode) {
  const L = layoutFor(kv, mode);
  if (L.bgImage) { try { const cl = kmeans(await loadPixels(L.bgImage, 96), 6); if (cl.length) return cl[0].hex; } catch {} }
  return kv.colors?.bg || '#000000';
}
$('#tmKvColors').onclick = async () => {
  if (!S.teams.length) return toast('Chưa có đội', true);
  const g = sel(); const kv = kvOf(g?.kvId); const mode = g?.mode || 'popup';
  const bg = await kvBackgroundHex(kv, mode);
  const cols = suggestDistinct(S.teams.length, bg);
  teamSuggest = S.teams.map((t, i) => ({ id: t.id, color: cols[i] }));
  $('#tmSuggest').hidden = false;
  $('#tmSuggest .sg-info').innerHTML = `Theo KV <b>${esc(kv.name)}</b> (${MODES[mode].name}), nền chủ đạo ${swatch(bg)} · mỗi màu tương phản ≥ 3:1 với nền và cách xa nhau về sắc độ`;
  $('#tmSuggest .sg-list').innerHTML = S.teams.map((t, i) => `<span class="sw-chip"><i style="background:${t.color || '#888'}"></i>→<i style="background:${cols[i]}"></i><b>${esc(t.short || t.name)}</b><code>${cols[i]} · ${contrast(cols[i], bg).toFixed(1)}:1</code></span>`).join('');
};
$('#tmSuggestApply').onclick = async () => {
  if (!teamSuggest) return;
  for (const s of teamSuggest) { const t = S.teams.find((x) => x.id === s.id); if (t) t.color = s.color; }
  const r = await api('/api/teams/bulk', { method: 'POST', body: { teams: S.teams, mode: 'replace' } });
  S.teams = r.teams; teamSuggest = null; $('#tmSuggest').hidden = true; renderTeams(); refreshTeamViews(); toast('Đã áp dụng màu đội');
};
$('#tmSuggestCancel').onclick = () => { teamSuggest = null; $('#tmSuggest').hidden = true; };

// --- Asset library ---
const KIND_NAMES = { logo: 'Logo đội', player: 'Ảnh tuyển thủ', video: 'Video', other: 'Khác' };
const heavy = (a) => a.type === 'video' && (Math.max(a.w || 0, a.h || 0) > (S.videoCap?.max || 1080) || (a.fps || 0) > (S.videoCap?.fps || 30) + 0.5);
function renderAssets() {
  $('#movNote').textContent = S.ffmpeg ? ' · .MOV (tự chuyển sang WebM)' : ' · .MOV cần cài ffmpeg';
  $('#assetGrid').innerHTML = S.assets.map((a) => `<div class="asset" data-aid="${a.id}">
    <div class="th">${a.type === 'video' ? `<video src="${esc(a.file)}" muted loop autoplay playsinline></video>` : `<img src="${esc(a.file)}" alt="">`}
      ${a.status !== 'ready' ? `<span class="st ${a.status}">${a.status === 'converting' ? 'ĐANG CHUYỂN' + (a.progress != null ? ' ' + a.progress + '%' : '…') : 'LỖI'}</span>` : ''}</div>
    ${a.type === 'video' && a.w ? `<div class="meta ${heavy(a) ? 'heavy' : ''}">${a.w}×${a.h} · ${a.fps}fps${heavy(a) ? ' · nặng cho live' : ''}${heavy(a) && a.status === 'ready' && S.ffmpeg ? ` <button class="small" data-aopt="${a.id}">Tối ưu</button>` : ''}</div>` : ''}
    <input data-af="name" value="${esc(a.name)}" placeholder="Tên (dùng để mapping)">
    <input data-af="aliases" value="${esc(a.aliases || '')}" placeholder="Bí danh: TP.HCM, HCM">
    <div class="row"><select data-af="kind">${Object.entries(KIND_NAMES).map(([k, n]) => `<option value="${k}" ${a.kind === k ? 'selected' : ''}>${n}</option>`).join('')}</select>
      <button class="small" data-copy="${esc(location.origin + a.file)}" title="Copy link file">Link</button><button class="small danger-ghost" data-adel="${a.id}">Xoá</button></div>
  </div>`).join('') || '<div class="muted">Chưa có asset nào.</div>';
}
let assetTimer = {}, assetRedrawPending = false;
// Fallback for when focusout is not delivered (e.g. window without OS focus): check twice a second while a redraw is held.
let assetHoldTimer = null;
function holdAssetRedraw() {
  assetRedrawPending = true; if (assetHoldTimer) return;
  assetHoldTimer = setInterval(() => { if (!typingInAssets()) { clearInterval(assetHoldTimer); assetHoldTimer = null; if (assetRedrawPending) { assetRedrawPending = false; renderAssets(); } } }, 500);
}
const typingInAssets = () => !!document.activeElement?.matches?.('#assetGrid input, #assetGrid select');
// Redraw everything that shows assets. The asset grid waits only while a name/alias/kind field has focus.
function refreshAssetViews() {
  if ($('#mTeams').classList.contains('on') && !typingInTeams()) renderTeams();
  if ($('#mAssets').classList.contains('on')) { if (typingInAssets()) holdAssetRedraw(); else renderAssets(); }
  renderGrid(); renderCharts(); pushPreview(); if ($('#mKV').classList.contains('on')) renderLayout();
}
$('#assetGrid').addEventListener('focusout', () => setTimeout(() => { if (assetRedrawPending && !typingInAssets()) { assetRedrawPending = false; renderAssets(); } }, 0));
$('#assetGrid').addEventListener('input', (e) => {
  const f = e.target.dataset.af; if (!f) return;
  const id = e.target.closest('.asset').dataset.aid; const a = S.assets.find((x) => x.id === id); a[f] = e.target.value;
  clearTimeout(assetTimer[id]); assetTimer[id] = setTimeout(() => api('/api/assets', { method: 'POST', body: { id, name: a.name, aliases: a.aliases, kind: a.kind } }), 400);
  renderGrid(); pushPreview();
});
$('#assetGrid').addEventListener('click', async (e) => {
  const oid = e.target.dataset.aopt;
  if (oid) { try { await api('/api/assets/optimize', { method: 'POST', body: { id: oid } }); toast('Đang tối ưu video (giảm còn ≤1080px, 30fps)…'); } catch (err) { toast(err.message, true); } return; }
  const id = e.target.dataset.adel; if (!id) return;
  const a = S.assets.find((x) => x.id === id); if (!confirm(`Xoá asset "${a?.name}"? Graphic đang dùng sẽ không còn ảnh này.`)) return;
  const before = S.assets;
  S.assets = S.assets.filter((x) => x.id !== id); refreshAssetViews();
  try { await api('/api/assets/' + id, { method: 'DELETE' }); toast(`Đã xoá "${a?.name}"`); }
  catch (err) { S.assets = before; refreshAssetViews(); toast('Không xoá được: ' + err.message, true); }
});
const fmtSize = (b) => (b >= 1073741824 ? (b / 1073741824).toFixed(1) + 'GB' : Math.round(b / 1048576) + 'MB');
// XHR instead of fetch: gives upload progress, and a readable error instead of "Failed to fetch".
function uploadWithProgress(url, file, onProgress) {
  return new Promise((resolve, reject) => {
    const x = new XMLHttpRequest();
    x.open('POST', url);
    x.upload.onprogress = (e) => e.lengthComputable && onProgress(e.loaded / e.total);
    x.onload = () => { let j = {}; try { j = JSON.parse(x.responseText); } catch {} x.status < 300 ? resolve(j) : reject(new Error(j.error || 'Lỗi ' + x.status)); };
    x.onerror = () => reject(new Error('Mất kết nối tới server khi đang tải lên (server có đang chạy không?)'));
    x.send(file);
  });
}
async function uploadAssets(files) {
  const bar = $('#assetUpBar');
  for (const f of files) {
    if (S.maxAsset && f.size > S.maxAsset) { toast(`${f.name}: ${fmtSize(f.size)} vượt giới hạn ${fmtSize(S.maxAsset)}. Hãy rút ngắn video hoặc xuất ở độ phân giải bằng khung.`, true); continue; }
    if (/\.mov$/i.test(f.name) && !S.ffmpeg) { toast(`${f.name}: cần ffmpeg để chuyển .mov. Hãy xuất WebM/MP4 hoặc cài ffmpeg.`, true); continue; }
    try {
      const q = new URLSearchParams({ kind: 'asset', name: f.name }); const k = $('#assetKindNew').value; if (k) q.set('assetKind', k);
      bar.hidden = false; bar.querySelector('span').textContent = `Đang tải ${f.name} (${fmtSize(f.size)})… 0%`; bar.querySelector('i').style.width = '0%';
      const a = await uploadWithProgress('/api/upload?' + q, f, (r) => {
        bar.querySelector('i').style.width = (r * 100).toFixed(1) + '%';
        bar.querySelector('span').textContent = `Đang tải ${f.name} (${fmtSize(f.size)})… ${Math.round(r * 100)}%`;
      });
      if (!S.assets.some((x) => x.id === a.id)) S.assets.push(a);
      if (a.status === 'converting') toast(`Đã tải ${f.name}. Đang chuyển sang WebM, xem % trên ảnh xem trước.`);
    } catch (err) { toast(`${f.name}: ${err.message}`, true); }
  }
  bar.hidden = true;
  renderAssets(); renderGrid(); pushPreview();
}
$('#assetFiles').onchange = (e) => { uploadAssets([...e.target.files]); e.target.value = ''; };
['dragenter', 'dragover'].forEach((ev) => $('#assetDrop').addEventListener(ev, (e) => { e.preventDefault(); $('#assetDrop').classList.add('over'); }));
['dragleave', 'drop'].forEach((ev) => $('#assetDrop').addEventListener(ev, (e) => { e.preventDefault(); $('#assetDrop').classList.remove('over'); }));
$('#assetDrop').addEventListener('drop', (e) => uploadAssets([...e.dataTransfer.files]));

// --- KV editor ---
const COLOR_FIELDS = [['primary', 'Màu chính'], ['accent', 'Màu phụ'], ['bg', 'Nền'], ['text', 'Chữ'], ['muted', 'Chữ phụ']];
let kvTimer = null, kvPvReady = false;
const kvSaved = () => S.kvs.find((k) => k.id === S.kvSelId) || S.kvs[0];
let kvDraft = null, kvDirty = false;
const kvSel = () => { const saved = kvSaved(); if (!saved) return null; if (!kvDraft || kvDraft.id !== saved.id) { kvDraft = structuredClone(saved); setKvDirty(false); } return kvDraft; };
function setKvDirty(v) {
  kvDirty = v;
  $('#kvSaveBar')?.classList.toggle('dirty', v);
  $('#kvSaveBtn') && ($('#kvSaveBtn').disabled = !v); $('#kvRevertBtn') && ($('#kvRevertBtn').disabled = !v);
  const live = Object.values(S.onAir || {}).some((id) => S.graphics.find((g) => g.id === id)?.kvId === S.kvSelId);
  if ($('#kvSaved')) $('#kvSaved').textContent = v ? (live ? '● Chưa lưu · graphic đang On-Air chưa đổi' : '● Chưa lưu') : '';
}
async function saveKvDraft() {
  if (!kvDraft || !kvDirty) return true;
  try {
    const saved = await api('/api/kvs', { method: 'POST', body: kvDraft });
    upsertKv(saved); kvDraft = structuredClone(saved); setKvDirty(false);
    $('#kvSaved').textContent = '✓ Đã lưu & áp dụng'; setTimeout(() => { if (!kvDirty) $('#kvSaved').textContent = ''; }, 2500);
    renderKVList(); renderEditor(); pushPreview();
    return true;
  } catch (e) { toast('Không lưu được KV: ' + e.message, true); return false; }
}
function revertKvDraft() { kvDraft = null; kvSel(); renderKV(); pushKvPreview(); }
// leaving the draft (switch KV / close dialog) asks first when there are unsaved changes
async function confirmLeaveKv() {
  if (!kvDirty) return true;
  if (confirm('KV có thay đổi chưa lưu.\nOK = Lưu & áp dụng · Cancel = Bỏ thay đổi')) return saveKvDraft();
  revertKvDraft(); return true;
}
function upsertKv(kv) { const i = S.kvs.findIndex((k) => k.id === kv.id); if (i >= 0) S.kvs[i] = kv; else S.kvs.push(kv); }
function renderKVList() {
  const kv = kvSel(); if (!kv) return;
  $('#kvList').innerHTML = S.kvs.map((k) => `<div class="kv-item ${k.id === kv.id ? 'sel' : ''}" data-kv="${k.id}"><span class="sw">${[k.colors.primary, k.colors.accent, k.colors.bg].map((c) => `<i style="background:${c}"></i>`).join('')}</span>${esc(k.name)}</div>`).join('');
}
function renderKV() {
  const kv = kvSel(); if (!kv) return;
  S.kvSelId = kv.id;
  renderKVList(); renderLayout();
  $('#kvName').value = kv.name;
  $('#kvColors').innerHTML = COLOR_FIELDS.map(([k, n]) => `<div><label>${n}</label><input type="color" data-color="${k}" value="${kv.colors[k]}"></div>`).join('');
  $('#kvSeries').innerHTML = Array.from({ length: 8 }, (_, i) => `<input type="color" data-series="${i}" value="${kv.colors.series?.[i] || '#888888'}">`).join('');
  $('#kvOpacity').value = kv.bgOpacity ?? .92; $('#kvOpV').textContent = Math.round((kv.bgOpacity ?? .92) * 100) + '%';
  $('#kvRadius').value = kv.radius ?? 10; $('#kvRadV').textContent = (kv.radius ?? 10) + 'px';
  $('#kvUpper').checked = kv.uppercaseTitle !== false;
  const opts = S.fonts.map((f) => `<option value="${esc(f.family)}">${esc(f.family)}${f.builtIn ? '' : ' (đã import)'}</option>`).join('');
  $('#kvFontTitle').innerHTML = opts; $('#kvFontBody').innerHTML = opts;
  $('#kvFontTitle').value = kv.fonts?.title; $('#kvFontBody').value = kv.fonts?.body;
  $('#kvLogoImg').src = kv.logo || '';
  renderFonts(); renderSample();
}
function renderSample() {
  const kv = kvSel(); if (!kv) return;
  [kv.fonts?.title, kv.fonts?.body].forEach((fam) => ensureFont(S.fonts.find((f) => f.family === fam)));
  $('#kvSample .s-title').style.fontFamily = `"${kv.fonts?.title}"`; $('#kvSample .s-title').style.textTransform = kv.uppercaseTitle === false ? 'none' : 'uppercase';
  $('#kvSample .s-body').style.fontFamily = `"${kv.fonts?.body}"`;
}
function renderFonts() {
  S.fonts.forEach(ensureFont);
  $('#fontList').innerHTML = S.fonts.map((f) => `<div class="font-item"><span class="fam" style="font-family:'${esc(f.family)}'">${esc(f.family)} — Ầ ữ đ</span>
    ${f.builtIn ? '<span class="tag">có sẵn</span>' : `<button class="small danger-ghost" data-delfont="${esc(f.family)}">Xoá</button>`}</div>`).join('');
}
function patchKV(fields) {
  const kv = kvSel(); Object.assign(kv, fields);
  setKvDirty(true);
  renderSample(); pushKvPreview(); // only the KV preview; on-air and the main preview change on save
  $$('#kvList .kv-item.sel').forEach((el) => (el.lastChild.textContent = kv.name));
}
function pushKvPreview() {
  const kv = kvSel(); if (!kv || !kvPvReady) return;
  const sample = { id: 'kv-sample', mode: kvMode, ...SAMPLES[kvMode] };
  $('#kvPv').contentWindow.postMessage({ __livechart: true, action: 'update', mode: kvMode, payload: resolvePayload(sample, kv, S.fonts, S.assets, S.teams, S.players) }, location.origin);
}
// --- KV layout editor (position / size / font scale / PNG background per display mode) ---
let kvMode = 'popup';
const SAMPLES = {
  l3: { chartType: 'bar', title: 'Tổng điểm sau 3 vòng', subtitle: 'Bảng xếp hạng tạm thời', unit: ' đ', rows: [['Đội Rồng', 42], ['Đội Hổ', 35], ['Đội Phượng', 28], ['Đội Kỳ Lân', 19]] },
  popup: { chartType: 'versus', title: 'Đối đầu chung kết', subtitle: 'Thống kê sau 3 trận', unit: '', columns: ['Hạ gục', 'Hỗ trợ', 'Sát thương', 'Thính'],
           rows: [['Đội Rồng', 42, 30, 18500, 12], ['Đội Hổ', 35, 38, 16200, 15]] },
  bug: { chartType: 'bignumber', title: 'Đang xem', subtitle: '', unit: '', rows: [['', 128450]] },
};
const lyNow = () => layoutFor(kvSel(), kvMode);
function loadKvPreview() { kvPvReady = false; $('#kvPv').src = `/render/?mode=${kvMode}&preview=1&checker=1&safe=1&edit=1`; }
function renderLayout() {
  const L = lyNow();
  $$('#kvModeSeg button').forEach((b) => b.classList.toggle('on', b.dataset.m === kvMode));
  $('#lyModeName').textContent = '· ' + MODES[kvMode].name;
  $$('[data-ly]').forEach((i) => { if (document.activeElement !== i) i.value = L[i.dataset.ly]; });
  $('#lyScale').value = L.scale; $('#lyScaleV').textContent = Math.round(L.scale * 100) + '%';
  $('#lyBgImg').src = L.bgImage || ''; $('#lyBgFit').value = L.bgFit; $('#lyHideBg').checked = !!L.hideBg;
  $('#lyBgVideo').innerHTML = '<option value="">— Không dùng video —</option>' + S.assets.filter((a) => a.type === 'video').map((a) => `<option value="${esc(a.file)}" ${a.status !== 'ready' ? 'disabled' : ''}>${esc(a.name)}${a.status === 'converting' ? ' (đang chuyển…)' : ''}</option>`).join('');
  $('#lyBgVideo').value = L.bgVideo || '';
  $('#lyBgOpacity').value = L.bgOpacity ?? 1; $('#lyBgOpV').textContent = Math.round((L.bgOpacity ?? 1) * 100) + '%';
  $$('[data-inset]').forEach((i) => { if (document.activeElement !== i) i.value = L.inset?.[+i.dataset.inset] ?? 0; });
  $('#lyShowHead').checked = L.showHead !== false;
  const rd = kvSel().readability || {};
  $('#rdPlate').value = rd.plate || 'auto'; $('#rdShadow').value = rd.shadow || 'auto';
  $('#rdOpacity').value = rd.plateOpacity ?? 0.6; $('#rdOpV').textContent = Math.round((rd.plateOpacity ?? 0.6) * 100) + '%';
}
function patchReadability(fields) { patchKV({ readability: { ...(kvSel().readability || {}), ...fields } }); renderLayout(); }
$('#rdPlate').onchange = (e) => patchReadability({ plate: e.target.value });
$('#rdShadow').onchange = (e) => patchReadability({ shadow: e.target.value });
$('#rdOpacity').oninput = (e) => patchReadability({ plateOpacity: +e.target.value });
function patchLayout(fields) {
  const kv = kvSel(); const layouts = { ...(kv.layouts || {}) };
  layouts[kvMode] = { ...(layouts[kvMode] || {}), ...fields };
  patchKV({ layouts }); renderLayout();
}
$('#kvModeSeg').onclick = (e) => { const b = e.target.closest('button'); if (!b) return; kvMode = b.dataset.m; renderLayout(); loadKvPreview(); };
$$('[data-ly]').forEach((i) => i.addEventListener('input', () => { const v = Number(i.value); if (Number.isFinite(v)) patchLayout({ [i.dataset.ly]: Math.round(v) }); }));
$('#lyScale').oninput = (e) => patchLayout({ scale: +e.target.value });
$('#lyAlign').onclick = (e) => {
  if (e.target.id === 'lyReset') { const kv = kvSel(); const layouts = { ...(kv.layouts || {}) }; const keep = layouts[kvMode] || {};
    layouts[kvMode] = { bgImage: keep.bgImage, bgFit: keep.bgFit, hideBg: keep.hideBg, inset: keep.inset, showHead: keep.showHead }; patchKV({ layouts }); renderLayout(); return; }
  const al = e.target.dataset.al; if (!al) return;
  const L = lyNow(); const S0 = { x: 96, y: 54, r: 1824, b: 1026 };
  const x = al.endsWith('l') ? S0.x : al.endsWith('r') ? S0.r - L.w : Math.round((1920 - L.w) / 2);
  const y = al.startsWith('t') ? S0.y : al.startsWith('b') ? S0.b - L.h : Math.round((1080 - L.h) / 2);
  patchLayout({ x, y });
};
$('#lyBgFile').onchange = async (e) => {
  const f = e.target.files[0]; if (!f) return;
  try {
    const r = await upload('bg', f);
    // Use the image's own pixel size for the box: designers export frames at the exact size.
    const img = new Image(); img.src = r.file;
    await Promise.race([img.decode(), new Promise((ok) => setTimeout(ok, 2000))]).catch(() => {}); // decode can stall in a background tab
    const fields = { bgImage: r.file };
    if (img.naturalWidth && img.naturalHeight && img.naturalWidth <= 1920 && img.naturalHeight <= 1080) { fields.w = img.naturalWidth; fields.h = img.naturalHeight; }
    patchLayout(fields);
    toast(fields.w ? `Đã đặt ảnh nền, khung = ${fields.w}×${fields.h}px theo kích thước ảnh` : 'Đã đặt ảnh nền');
  } catch (err) { toast(err.message, true); }
  e.target.value = '';
};
$('#lyBgRemove').onclick = () => patchLayout({ bgImage: '' });
$('#lyBgFit').onchange = (e) => patchLayout({ bgFit: e.target.value });
$('#lyBgVideo').onchange = (e) => patchLayout({ bgVideo: e.target.value });
$('#lyBgOpacity').oninput = (e) => patchLayout({ bgOpacity: +e.target.value });
$('#lyHideBg').onchange = (e) => patchLayout({ hideBg: e.target.checked });
$$('[data-inset]').forEach((i) => i.addEventListener('input', () => { const ins = [...(lyNow().inset || [0, 0, 0, 0])]; ins[+i.dataset.inset] = Math.max(0, Number(i.value) || 0); patchLayout({ inset: ins }); }));
$('#lyShowHead').onchange = (e) => patchLayout({ showHead: e.target.checked });
addEventListener('message', (e) => {
  if (e.origin !== location.origin || !e.data?.__livechartLayout || e.data.mode !== kvMode) return;
  patchLayout({ x: e.data.x, y: e.data.y, w: e.data.w, h: e.data.h });
});

$('#kvList').onclick = async (e) => { const it = e.target.closest('.kv-item'); if (!it || it.dataset.kv === S.kvSelId) return; if (!(await confirmLeaveKv())) return; S.kvSelId = it.dataset.kv; kvDraft = null; renderKV(); pushKvPreview(); };
$('#kvSaveBtn').onclick = () => saveKvDraft();
$('#kvRevertBtn').onclick = () => revertKvDraft();
$('#kvName').oninput = (e) => patchKV({ name: e.target.value });
$('#kvColors').oninput = (e) => { const k = e.target.dataset.color; if (k) patchKV({ colors: { ...kvSel().colors, [k]: e.target.value } }); };
$('#kvSeries').oninput = (e) => { const i = e.target.dataset.series; if (i == null) return; const s = [...(kvSel().colors.series || [])]; s[+i] = e.target.value; patchKV({ colors: { ...kvSel().colors, series: s } }); };
$('#kvOpacity').oninput = (e) => { $('#kvOpV').textContent = Math.round(e.target.value * 100) + '%'; patchKV({ bgOpacity: +e.target.value }); };
$('#kvRadius').oninput = (e) => { $('#kvRadV').textContent = e.target.value + 'px'; patchKV({ radius: +e.target.value }); };
$('#kvUpper').onchange = (e) => patchKV({ uppercaseTitle: e.target.checked });
$('#kvFontTitle').onchange = (e) => patchKV({ fonts: { ...kvSel().fonts, title: e.target.value } });
$('#kvFontBody').onchange = (e) => patchKV({ fonts: { ...kvSel().fonts, body: e.target.value } });
$('#btnKvNew').onclick = async () => {
  if (!(await confirmLeaveKv())) return;
  const base = kvSel();
  const kv = await api('/api/kvs', { method: 'POST', body: { ...structuredClone(base), id: undefined, name: base.name + ' (bản sao)' } });
  upsertKv(kv); S.kvSelId = kv.id; kvDraft = null; renderKV(); renderEditor(); pushKvPreview();
};
$('#btnKvDelete').onclick = async () => {
  const kv = kvSel(); if (!confirm(`Xoá KV "${kv.name}"?`)) return;
  try { await api('/api/kvs/' + kv.id, { method: 'DELETE' }); S.kvs = S.kvs.filter((k) => k.id !== kv.id); S.kvSelId = S.kvs[0]?.id; kvDraft = null; setKvDirty(false); renderKV(); renderEditor(); pushKvPreview(); }
  catch (e) { toast(e.message, true); }
};
async function upload(kind, file, extra = {}) {
  const q = new URLSearchParams({ kind, name: file.name, ...extra });
  return api('/api/upload?' + q, { method: 'POST', body: file });
}
$('#kvLogoFile').onchange = async (e) => {
  const f = e.target.files[0]; if (!f) return;
  try { const r = await upload('logo', f); patchKV({ logo: r.file }); $('#kvLogoImg').src = r.file; toast('Đã tải logo'); } catch (err) { toast(err.message, true); }
  e.target.value = '';
};
$('#kvLogoRemove').onclick = () => { patchKV({ logo: '' }); $('#kvLogoImg').src = ''; };
$('#fontFile').onchange = async (e) => {
  const f = e.target.files[0]; if (!f) return;
  const family = $('#fontFamily').value.trim() || f.name.replace(/\.(ttf|otf|woff2?)$/i, '');
  try {
    const r = await upload('font', f, { family });
    S.fonts = S.fonts.filter((x) => x.family !== r.family).concat({ family: r.family, file: r.file, builtIn: false });
    loaded.delete(r.family); renderKV(); toast(`Đã import font "${r.family}". Chọn ở ô Font tiêu đề/nội dung.`);
    $('#fontFamily').value = '';
  } catch (err) { toast(err.message, true); }
  e.target.value = '';
};
$('#fontList').onclick = async (e) => {
  const fam = e.target.dataset.delfont; if (!fam || !confirm(`Xoá font "${fam}"?`)) return;
  await api('/api/fonts?family=' + encodeURIComponent(fam), { method: 'DELETE' });
  S.fonts = S.fonts.filter((f) => f.family !== fam); renderKV();
};

// --- vMix ---
let vmInputs = [];
function renderVmix() {
  const s = S.settings;
  $('#vmHost').value = s.vmixHost || ''; $('#vmAuto').checked = !!s.vmixAuto;
  $('#vmMap').innerHTML = Object.entries(MODES).map(([m, info]) => {
    const cur = s.inputs?.[m] || '';
    const opts = ['<option value="">— chọn input —</option>', ...vmInputs.map((i) => `<option value="${esc(i.key)}" ${i.key === cur || i.number === cur ? 'selected' : ''}>${i.number}. ${esc(i.title)}</option>`)];
    if (cur && !vmInputs.some((i) => i.key === cur || i.number === cur)) opts.push(`<option value="${esc(cur)}" selected>${esc(cur)} (đã lưu)</option>`);
    return `<tr><td>${info.short}</td><td><select data-vin="${m}">${opts.join('')}</select></td>
      <td><select data-vov="${m}">${[1, 2, 3, 4].map((n) => `<option ${+s.overlays?.[m] === n ? 'selected' : ''}>${n}</option>`).join('')}</select></td></tr>`;
  }).join('');
}
async function saveSettings(fields) { const { mascot: _m, ...rest } = S.settings; S.settings = await api('/api/settings', { method: 'POST', body: { ...rest, ...fields } }); } // mascot settings: mcSaveSettings
$('#vmHost').onchange = (e) => saveSettings({ vmixHost: e.target.value.trim() });
$('#vmAuto').onchange = (e) => saveSettings({ vmixAuto: e.target.checked });
$('#vmMap').onchange = (e) => {
  const m = e.target.dataset.vin, o = e.target.dataset.vov;
  if (m) saveSettings({ inputs: { ...S.settings.inputs, [m]: e.target.value } });
  if (o) saveSettings({ overlays: { ...S.settings.overlays, [o]: +e.target.value } });
};
$('#btnVmTest').onclick = async () => {
  await saveSettings({ vmixHost: $('#vmHost').value.trim() });
  $('#vmInfo').textContent = 'Đang kết nối…';
  const r = await api('/api/vmix');
  if (!r.ok) { $('#vmInfo').innerHTML = `<span class="err">Không kết nối được (${esc(r.error || r.status)}). Kiểm tra IP/port và bật Web Controller.</span>`; return; }
  const doc = new DOMParser().parseFromString(r.body, 'text/xml');
  vmInputs = $$('inputs > input', doc).map((i) => ({ key: i.getAttribute('key'), number: i.getAttribute('number'), title: i.getAttribute('title'), type: i.getAttribute('type') }));
  // Auto-map browser inputs pointing at our render URLs
  const inputs = { ...S.settings.inputs };
  for (const i of vmInputs) { const mm = (i.title || '').match(/mode=(l3|popup|bug)/); if (mm && !inputs[mm[1]]) inputs[mm[1]] = i.key; }
  await saveSettings({ inputs });
  $('#vmInfo').innerHTML = `<span class="ok">✓ vMix ${esc(doc.querySelector('edition')?.textContent || '')} ${esc(doc.querySelector('version')?.textContent || '')} · ${r.ms} ms · ${vmInputs.length} input</span>`;
  renderVmix();
};

// ---------------- mascot callouts (📣 Character) ----------------
const MC_STATUS = { analyzing: 'đang phân tích…', ready: 'sẵn sàng', error: 'lỗi' };
const mcSet = () => S.settings?.mascot || {};
const typingInMascot = () => !!document.activeElement?.closest?.('#mcList, #mcProfiles');
function mcGraphicOptions(cur) {
  return `<option value="">— không dùng số liệu —</option>` + S.graphics.map((g) => `<option value="${g.id}" ${g.id === cur ? 'selected' : ''}>${esc(g.name)}</option>`).join('');
}
async function mcSaveSettings(fields) { // send only the changed fields: two panels editing at once never overwrite each other
  S.settings = await api('/api/settings', { method: 'POST', body: { mascot: fields } }); renderMascotTop(); if ($('#mMascot').classList.contains('on')) drawMascotStage(); }
function renderMascotTop() { // output status + now playing + queue (cheap, redrawn on every queue event)
  const qd = S.mascotQueue || { queue: [], outputs: 0 };
  const ready = (S.mascots || []).filter((x) => x.status === 'ready');
  $('#mcOut').innerHTML = !ready.length ? '<span class="err">Chưa có character</span>'
    : qd.outputs ? `<span class="ok">● Output (${qd.outputs})</span>` : '<span class="err" title="Link Output → CHARACTER">● Chưa có output</span>';
  $('#mcNow').innerHTML = qd.current
    ? `<div class="mc-live"><span class="live-dot"></span><b>ĐANG PHÁT</b><span class="nm">${qd.current.kicker ? `<i>${esc(qd.current.kicker)}</i> ` : ''}${esc(qd.current.text)}</span>
       <button class="small" data-mcstop="0" title="Rời đi ngay, phát câu tiếp theo">Bỏ qua</button><button class="small out" data-mcstop="1" title="Dừng và xoá hàng đợi">Dừng</button></div>`
      + (qd.queue.length ? `<div class="mc-queue">Chờ: ${qd.queue.map((x, i) => `<span>${i + 1}. ${esc(x.label)}</span>`).join('')}</div>` : '')
    : (qd.queue.length ? `<div class="mc-queue">Chờ: ${qd.queue.map((x, i) => `<span>${i + 1}. ${esc(x.label)}</span>`).join('')}</div>` : '');
}
function renderMascotList() {
  if (typingInMascot()) return;
  const list = S.callouts || [];
  $('#mcList').innerHTML = list.length ? list.map((c, i) => `<div class="mc-item" data-co="${c.id}">
      <span class="badge" title="${i < 9 ? 'Alt+' + (i + 1) : ''}">${i < 9 ? 'Alt+' + (i + 1) : '·'}</span>
      <input class="k" data-f="kicker" value="${esc(c.kicker)}" placeholder="Nhãn">
      <input class="t" data-f="text" value="${esc(c.text)}" placeholder="Nội dung">
      <select data-f="graphicId" title="Lấy số liệu từ graphic">${mcGraphicOptions(c.graphicId)}</select>
      <button class="small take" data-coplay="${c.id}" title="Phát câu này">▶</button>
      <button class="small" data-coup="${c.id}" title="Đưa lên" ${i ? '' : 'disabled'}>↑</button>
      <button class="small danger-ghost" data-codel="${c.id}" title="Xoá">✕</button></div>`).join('')
    : '<div class="muted" style="font-size:12px">Chưa có câu nào.</div>';
}
function renderMascotProfiles() {
  if (typingInMascot()) return;
  const set = mcSet();
  const active = (S.mascots || []).find((x) => x.id === set.mascotId && x.status === 'ready') || (S.mascots || []).find((x) => x.status === 'ready');
  $('#mcProfiles').innerHTML = (S.mascots || []).map((mc) => {
    const a = S.assets.find((x) => x.id === mc.assetId); const thumb = a?.poster ? `<img src="${esc(a.poster)}" alt="">` : '<span class="ph">📣</span>';
    const c = mc.cues || {};
    return `<div class="mc-prof ${active?.id === mc.id ? 'on' : ''}" data-mc="${mc.id}">
      <div class="mc-prof-head">${thumb}
        <label class="check" style="margin:0"><input type="radio" name="mcActive" value="${mc.id}" ${active?.id === mc.id ? 'checked' : ''} ${mc.status === 'ready' ? '' : 'disabled'}> <input class="nm" data-mf="name" value="${esc(mc.name)}"></label>
        <span class="st ${mc.status}">${MC_STATUS[mc.status] || mc.status}</span>
        <button class="small" data-mcre="${mc.id}" title="Phân tích lại từ video gốc" ${mc.status === 'analyzing' ? 'disabled' : ''}>↻</button>
        <button class="small danger-ghost" data-mcdel="${mc.id}" title="Xoá character">✕</button></div>
      ${mc.status === 'error' ? `<div class="err" style="font-size:12px">${esc(mc.error || '')}</div>` : ''}
      ${mc.status === 'ready' ? `<div class="row3 mc-cues">
        <div><label title="Lúc nhân vật đứng lại, bóng thoại bắt đầu hiện">Bóng thoại (s)</label><input type="number" step="0.05" data-cue="enterAt" value="${c.enterAt}"></div>
        <div><label title="Đoạn đứng yên được lặp khi bóng thoại còn trên màn hình">Lặp từ (s)</label><input type="number" step="0.05" data-cue="loopA" value="${c.loopA}"></div>
        <div><label>đến (s)</label><input type="number" step="0.05" data-cue="loopB" value="${c.loopB}"></div>
        <div><label title="Nhân vật chạy vào từ mép nào của clip">Chạy vào từ</label><select data-mf="runsFrom">${[['right', 'phải'], ['left', 'trái'], ['none', 'không chạy']].map(([v, t]) => `<option value="${v}" ${mc.runsFrom === v ? 'selected' : ''}>${t}</option>`).join('')}</select></div>
      </div><div class="muted" style="font-size:11px">${mc.w}×${mc.h} · dài ${mc.duration}s</div>` : ''}
    </div>`;
  }).join('') || '<div class="muted" style="font-size:12px">Chưa có character.</div>';
  const vids = S.assets.filter((a) => a.type === 'video' && a.status === 'ready');
  $('#mcAsset').innerHTML = vids.length ? vids.map((a) => `<option value="${a.id}">${esc(a.name)}${a.w ? ` (${a.w}×${a.h})` : ''}</option>`).join('') : '<option value="">— chưa có video trong Assets —</option>';
  $('#mcCreate').disabled = !vids.length || !S.ffmpeg;
  $('#mcCreate').title = S.ffmpeg ? '' : 'Cần ffmpeg trên máy chạy server';
}
function renderMascot() {
  const set = mcSet();
  if (document.activeElement?.id !== 'mcKicker' && !$('#mcKicker').value) $('#mcKicker').value = set.kicker ?? '';
  const gsel = $('#mcGraphic'), gcur = gsel.value; gsel.innerHTML = mcGraphicOptions(gcur);
  $('#mcCorner').value = set.corner || 'br'; $('#mcExit').value = set.exit || 'slide';
  $('#mcSize').value = set.size || 0.9; $('#mcSizeV').textContent = '×' + Number(set.size || 0.9).toFixed(2);
  $('#mcHold').value = set.hold || 0; $('#mcAccent').value = set.accent || '#e8322d'; $('#mcKickerDef').value = set.kicker ?? '';
  renderMascotTop(); renderMascotList(); renderMascotProfiles(); mcCount(); renderMascotPos();
}
// ---- position editor: same layout maths as the output page (shared/mascot-layout.js) ----
const mcActive = () => { const set = mcSet(); const ok = (S.mascots || []).filter((x) => x.status === 'ready'); return ok.find((x) => x.id === set.mascotId) || ok[0] || null; };
function renderMascotPos() {
  const set = mcSet(), st = $('#mcStage');
  const imgs = S.assets.filter((a) => a.type === 'image');
  $('#mcRef').innerHTML = '<option value="">— nền ô vuông —</option>' + imgs.map((a) => `<option value="${a.id}" ${a.id === set.refImage ? 'selected' : ''}>${esc(a.name)}</option>`).join('');
  if (document.activeElement?.id !== 'mcOffX') $('#mcOffX').value = Math.round(set.offX || 0);
  if (document.activeElement?.id !== 'mcOffY') $('#mcOffY').value = Math.round(set.offY || 0);
  $('#mcBubbleSide').value = set.bubbleSide || 'auto'; $('#mcEntry').value = set.entry || 'edge';
  drawMascotStage();
}
function drawMascotStage() {
  const set = mcSet(), st = $('#mcStage'), mc = mcActive();
  const ref = S.assets.find((a) => a.id === set.refImage && a.type === 'image');
  st.style.backgroundImage = ref ? `url("${ref.file}")` : ''; st.classList.toggle('has-ref', !!ref);
  st.style.setProperty('--mc-accent', set.accent || '#e8322d');
  const s = (st.clientWidth || 640) / 1920, px = (v) => v * s + 'px';
  for (const id of ['#mcGhost', '#mcCharBox', '#mcBub']) $(id).hidden = !mc;
  if (!mc) { $('#mcCoord').textContent = 'Chưa có character'; return; }
  const g = mascotLayout(mc, set);
  Object.assign($('#mcGhost').style, { left: px(g.left), top: px(g.top), width: px(g.W), height: px(g.H) });
  $('#mcGhost').classList.toggle('flip', g.flip);
  const img = $('#mcGhostImg'); if (mc.pose) { if (img.getAttribute('src') !== mc.pose) img.src = mc.pose; img.hidden = false; } else img.hidden = true;
  Object.assign($('#mcCharBox').style, { left: px(g.charL), top: px(g.charT), width: px(g.charR - g.charL), height: px(g.charB - g.charT) });
  const bw = 440, bh = 118, b = bubbleSpot(g, bw, bh);
  Object.assign($('#mcBub').style, { left: px(b.x), top: px(b.y), width: px(bw), height: px(bh), fontSize: Math.max(8, 30 * s) + 'px' });
  $('#mcCoord').textContent = `X ${Math.round(set.offX || 0)} · Y ${Math.round(set.offY || 0)}`;
  const off = g.charL < 0 || g.charR > 1920 || g.charT < 0 || g.charB > 1080;
  $('#mcPosNote').innerHTML = off ? '<span class="err">Ra ngoài màn hình</span>' : '';
}
function mcMoveTo(offX, offY, save) {
  S.settings.mascot = { ...mcSet(), offX: Math.round(Math.max(-1920, Math.min(1920, offX))), offY: Math.round(Math.max(-1080, Math.min(1080, offY))) };
  $('#mcOffX').value = S.settings.mascot.offX; $('#mcOffY').value = S.settings.mascot.offY;
  drawMascotStage();
  clearTimeout(mcMoveTo.t);
  if (save) mcMoveTo.t = setTimeout(() => mcSaveSettings({ offX: S.settings.mascot.offX, offY: S.settings.mascot.offY }), 250);
}
$('#mcGhost').addEventListener('pointerdown', (e) => {
  e.preventDefault(); const el = e.currentTarget; el.setPointerCapture(e.pointerId); el.classList.add('drag'); $('#mcStage').focus();
  const s = $('#mcStage').clientWidth / 1920, x0 = e.clientX, y0 = e.clientY, o = { x: mcSet().offX || 0, y: mcSet().offY || 0 };
  const move = (ev) => mcMoveTo(o.x + (ev.clientX - x0) / s, o.y + (ev.clientY - y0) / s, false);
  const up = (ev) => { move(ev); el.classList.remove('drag'); el.removeEventListener('pointermove', move); el.removeEventListener('pointerup', up); mcMoveTo(mcSet().offX, mcSet().offY, true); };
  el.addEventListener('pointermove', move); el.addEventListener('pointerup', up);
});
$('#mcStage').addEventListener('keydown', (e) => {
  const d = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key]; if (!d) return;
  e.preventDefault(); const k = e.shiftKey ? 10 : 1; mcMoveTo((mcSet().offX || 0) + d[0] * k, (mcSet().offY || 0) + d[1] * k, true);
});
$('#mcOffX').onchange = () => mcMoveTo(Number($('#mcOffX').value) || 0, mcSet().offY || 0, true);
$('#mcOffY').onchange = () => mcMoveTo(mcSet().offX || 0, Number($('#mcOffY').value) || 0, true);
$('#mcPosReset').onclick = () => mcMoveTo(0, 0, true);
$('#mcBubbleSide').onchange = (e) => mcSaveSettings({ bubbleSide: e.target.value }).then(drawMascotStage);
$('#mcEntry').onchange = (e) => mcSaveSettings({ entry: e.target.value }).then(drawMascotStage);
$('#mcRef').onchange = (e) => mcSaveSettings({ refImage: e.target.value }).then(drawMascotStage);
$('#mcRefFile').onchange = async (e) => {
  const file = e.target.files[0]; if (!file) return;
  try { const a = await upload('asset', file, { label: 'Layout tham chiếu', assetKind: 'other' }); if (!S.assets.some((x) => x.id === a.id)) S.assets.push(a); await mcSaveSettings({ refImage: a.id }); renderMascotPos(); toast('Đã đặt ảnh layout'); }
  catch (err) { toast(err.message || 'Lỗi tải ảnh', true); }
  e.target.value = '';
};
addEventListener('resize', () => { if ($('#mMascot').classList.contains('on')) drawMascotStage(); });
function mcCount() { const n = $('#mcText').value.length; $('#mcCount').textContent = n ? `${n}/160` : ''; }
let mcPrevT = null;
function mcPreviewText() { // show the sentence with data filled in, as it would go on air now
  clearTimeout(mcPrevT);
  mcPrevT = setTimeout(async () => {
    const text = $('#mcText').value, graphicId = $('#mcGraphic').value;
    if (!/\{[^}]+\}/.test(text)) { $('#mcPreview').textContent = ''; return; }
    const r = await api('/api/mascot/preview-text', { method: 'POST', body: { text, kicker: $('#mcKicker').value, graphicId } }).catch(() => null);
    $('#mcPreview').innerHTML = r ? `→ <b>${esc(r.text)}</b>${graphicId ? '' : ' <span class="err">(chưa chọn graphic)</span>'}` : '';
  }, 250);
}
async function mcPlay(body) {
  const r = await api('/api/mascot/play', { method: 'POST', body }).catch((e) => ({ ok: false, error: e.message }));
  if (!r.ok) return toast(r.error || 'Lỗi', true);
  toast(r.queued ? `Đã xếp hàng (thứ ${r.position})` : 'Đang phát');
}
$('#mcText').oninput = () => { mcCount(); mcPreviewText(); };
$('#mcGraphic').onchange = mcPreviewText;
$('#mcText').onkeydown = (e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); $('#mcPlay').click(); } };
$('#mcPlay').onclick = () => { const text = $('#mcText').value.trim(); if (!text) return toast('Chưa có nội dung', true); mcPlay({ text, kicker: $('#mcKicker').value, graphicId: $('#mcGraphic').value }); };
$('#mcSave').onclick = async () => {
  const text = $('#mcText').value.trim(); if (!text) return toast('Chưa có nội dung', true);
  await api('/api/callouts', { method: 'POST', body: { text, kicker: $('#mcKicker').value, graphicId: $('#mcGraphic').value } });
  $('#mcText').value = ''; mcCount(); $('#mcPreview').textContent = ''; toast('Đã lưu');
};
$('#mcCorner').onchange = (e) => mcSaveSettings({ corner: e.target.value });
$('#mcExit').onchange = (e) => mcSaveSettings({ exit: e.target.value });
$('#mcSize').oninput = (e) => { $('#mcSizeV').textContent = '×' + Number(e.target.value).toFixed(2); S.settings.mascot = { ...mcSet(), size: Number(e.target.value) }; drawMascotStage(); };
$('#mcSize').onchange = (e) => mcSaveSettings({ size: Number(e.target.value) });
$('#mcHold').onchange = (e) => mcSaveSettings({ hold: Math.max(0, Number(e.target.value) || 0) });
$('#mcAccent').onchange = (e) => mcSaveSettings({ accent: e.target.value });
$('#mcKickerDef').onchange = (e) => mcSaveSettings({ kicker: e.target.value });
$('#mcPreviewOut').onclick = () => window.open('/render/mascot.html?checker=1', '_blank');
$('#mcLab').onclick = () => window.open('/render/mascot.html?ui=1', '_blank');
$('#mcCreate').onclick = async () => {
  const assetId = $('#mcAsset').value; if (!assetId) return;
  const r = await api('/api/mascots', { method: 'POST', body: { assetId } }).catch((e) => ({ error: e.message }));
  if (r.error) return toast(r.error, true);
  toast('Đang phân tích clip… (vài chục giây)');
};
$('#mMascot').addEventListener('click', async (e) => {
  const d = e.target.dataset || {};
  if (d.mcstop != null) await api('/api/mascot/stop', { method: 'POST', body: { clear: d.mcstop === '1' } });
  if (d.coplay) mcPlay({ calloutId: d.coplay });
  if (d.codel) await api('/api/callouts/' + d.codel, { method: 'DELETE' });
  if (d.coup) { const ids = S.callouts.map((c) => c.id); const i = ids.indexOf(d.coup); if (i > 0) { [ids[i - 1], ids[i]] = [ids[i], ids[i - 1]]; await api('/api/callouts/order', { method: 'POST', body: { ids } }); } }
  if (d.mcre) await api('/api/mascots/' + d.mcre, { method: 'POST', body: { reanalyze: true } });
  if (d.mcdel && confirm('Xoá character này?')) await api('/api/mascots/' + d.mcdel, { method: 'DELETE' });
});
$('#mcList').addEventListener('change', (e) => { // edit a saved callout in place
  const row = e.target.closest('[data-co]'); const f = e.target.dataset.f; if (!row || !f) return;
  const c = S.callouts.find((x) => x.id === row.dataset.co); if (!c) return;
  c[f] = e.target.value; api('/api/callouts', { method: 'POST', body: c });
});
$('#mcProfiles').addEventListener('change', (e) => {
  const row = e.target.closest('[data-mc]'); if (!row) return; const id = row.dataset.mc;
  if (e.target.name === 'mcActive') return mcSaveSettings({ mascotId: e.target.value }).then(renderMascotProfiles);
  if (e.target.dataset.cue) return api('/api/mascots/' + id, { method: 'POST', body: { cues: { [e.target.dataset.cue]: Number(e.target.value) } } });
  if (e.target.dataset.mf) api('/api/mascots/' + id, { method: 'POST', body: { [e.target.dataset.mf]: e.target.value } });
});
// Alt+1..9 plays saved callout n (operator only, not while typing in a field)
addEventListener('keydown', (e) => {
  if (!e.altKey || e.ctrlKey || ROLE === 'data' || !/^Digit[1-9]$/.test(e.code)) return;
  const c = (S.callouts || [])[Number(e.code.slice(5)) - 1]; if (!c) return;
  e.preventDefault(); mcPlay({ calloutId: c.id });
});

// ---------------- state sync ----------------
function upsertLocal(g) { const i = S.graphics.findIndex((x) => x.id === g.id); if (i >= 0) S.graphics[i] = g; else S.graphics.push(g); }

async function bootstrap() {
  const b = await api('/api/bootstrap');
  Object.assign(S, { mascots: b.mascots || [], callouts: b.callouts || [], mascotQueue: b.mascotQueue || null, players: b.players || [], ffapi: b.ffapi || {}, teams: b.teams || [], assets: b.assets || [], ffmpeg: !!b.ffmpeg, maxAsset: b.maxAsset || 0, videoCap: b.videoCap || { max: 1080, fps: 30 }, graphics: b.graphics, kvs: b.kvs, fonts: b.fonts, settings: b.settings, onAir: b.onAir, info: b.info, lastTaken: b.lastTaken });
  const acts = await api('/api/activity?limit=100').catch(() => []);
  $('#log').innerHTML = ''; acts.forEach((a) => log(a.text, a.level, a.who, a.at));
  S.sourceStatus = Object.fromEntries(Object.entries(b.sourceStatus).filter(([, v]) => v));
  if (!S.graphics.find((g) => g.id === S.selId)) S.selId = S.graphics[0]?.id || null;
  renderList(); renderEditor(); loadPreview(); renderProgram();
}

function connect() {
  const ws = new WebSocket(`ws://${location.host}/ws?role=panel`);
  ws.onopen = () => { $('#conn').className = 'conn ok'; $('#conn').title = 'Đã kết nối server'; bootstrap(); };
  ws.onclose = () => { $('#conn').className = 'conn'; $('#conn').title = 'Mất kết nối server — đang thử lại'; setTimeout(connect, 1500); };
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.type === 'state') { S.onAir = m.onAir; S.renders = m.renders; S.lastTaken = m.lastTaken; renderList(); renderProgram(); }
    else if (m.type === 'order') { applyOrder(m.ids); renderList(); renderProgram(); }
    else if (m.type === 'graphic') {
      const cur = S.graphics.find((x) => x.id === m.graphic.id);
      if (cur && cur.id === S.selId) { // don't clobber what the user is typing — only take connector rows
        if (m.graphic.source?.type !== 'manual' && JSON.stringify([cur.rows, cur.columns]) !== JSON.stringify([m.graphic.rows, m.graphic.columns])) { cur.rows = m.graphic.rows; cur.columns = m.graphic.columns; renderGrid(); renderCharts(); renderSrcStatus(); pushPreview(); }
      } else upsertLocal(m.graphic);
      renderList();
    }
    else if (m.type === 'graphicDeleted') { S.graphics = S.graphics.filter((g) => g.id !== m.id); if (S.selId === m.id) select(S.graphics[0]?.id); else renderList(); }
    else if (m.type === 'kv') {
      // The WS echo can arrive before the POST response: upsert by id so a new KV is never added twice.
      upsertKv(m.kv); // saved copy; an open draft (kvDraft) is untouched
      if ($('#mKV').classList.contains('on')) renderKVList();
      if (m.kv.id === S.kvSelId && !kvDirty) { kvDraft = null; if ($('#mKV').classList.contains('on')) { renderKV(); pushKvPreview(); } }
      pushPreview();
    }
    else if (m.type === 'kvDeleted') { S.kvs = S.kvs.filter((k) => k.id !== m.id); }
    else if (m.type === 'fonts') { S.fonts = m.fonts; }
    else if (m.type === 'teams') { S.teams = m.teams; refreshTeamViews(); if ($('#mTeams').classList.contains('on') && tmTab === 'players' && !document.activeElement?.closest('#plBody')) renderPlayers(); }
    else if (m.type === 'players') { S.players = m.players; if ($('#mTeams').classList.contains('on') && tmTab === 'players' && !document.activeElement?.closest('#plBody')) renderPlayers(); renderGrid(); renderCharts(); pushPreview(); }
    else if (m.type === 'assetProgress') {
      const a = S.assets.find((x) => x.id === m.id); if (a) a.progress = m.progress;
      const st = document.querySelector(`.asset[data-aid="${m.id}"] .st`); if (st) st.textContent = 'ĐANG CHUYỂN ' + m.progress + '%';
    }
    else if (m.type === 'assets') {
      S.assets = m.assets;
      refreshAssetViews();
    }
    else if (m.type === 'sourceStatus') { S.sourceStatus[m.id] = m.status; if (m.id === S.selId) renderSrcStatus(); renderList(); }
    else if (m.type === 'log') log(m.text, m.level, m.who, m.at);
    else if (m.type === 'mascotQueue') { S.mascotQueue = m; renderProgram(); if ($('#mMascot').classList.contains('on')) renderMascotTop(); }
    else if (m.type === 'mascots') { S.mascots = m.mascots; if ($('#mMascot').classList.contains('on')) { renderMascotProfiles(); renderMascotTop(); drawMascotStage(); } }
    else if (m.type === 'callouts') { S.callouts = m.callouts; if ($('#mMascot').classList.contains('on')) renderMascotList(); }
    else if (m.type === 'mascotSettings') { S.settings = { ...S.settings, mascot: m.mascot }; if ($('#mMascot').classList.contains('on') && !document.activeElement?.closest?.('#mMascot')) renderMascot(); }
  };
}
connect();
