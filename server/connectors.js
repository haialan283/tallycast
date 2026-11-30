// Data connectors: pull rows [[label, value], ...] from external sources on an interval.
// source = { type: 'manual'|'gsheet'|'rest'|'csv', url, file, labelCol, valueCol, path, labelKey, valueKey, pollSec, header }
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// The app's own data folder (db.json holds API tokens) must never be readable through a CSV source.
const DATA_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'data');
async function csvPath(file) {
  const f = path.resolve(String(file).trim().replace(/^"|"$/g, ''));
  if (!['.csv', '.tsv', '.txt'].includes(path.extname(f).toLowerCase())) throw new Error('Chỉ đọc file .csv, .tsv hoặc .txt');
  // realpath on both sides: defeats symlinks/junctions and Windows 8.3 short names (C:\USERS~1\...).
  const [real, dataReal] = await Promise.all([fs.realpath(f), fs.realpath(DATA_DIR).catch(() => DATA_DIR)]);
  const rel = path.relative(dataReal.toLowerCase(), real.toLowerCase());
  if (!rel.startsWith('..') && !path.isAbsolute(rel)) throw new Error('Không được đọc file trong thư mục data của Tallycast');
  return real;
}

// Detect the delimiter from the first line: Vietnamese Excel exports use ';' (comma is the decimal mark).
function detectDelimiter(text) {
  const first = text.split(/\r?\n/, 1)[0] || '';
  const count = (ch) => first.split(ch).length - 1;
  const [best, n] = [['\t', count('\t')], [';', count(';')], [',', count(',')]].sort((a, b) => b[1] - a[1])[0];
  return n > 0 ? best : ',';
}

export function parseCSV(text) {
  text = text.replace(/^﻿/, ''); // Excel UTF-8 BOM
  const delim = detectDelimiter(text);
  const rows = []; let row = [], cell = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (c === '"') q = false;
      else cell += c;
    } else if (c === '"') q = true;
    else if (c === delim) { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(cell); rows.push(row); row = []; cell = '';
    } else cell += c;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows.filter((r) => r.some((x) => x.trim() !== ''));
}

export function toNumber(v) {
  if (typeof v === 'number') return v;
  let s = String(v ?? '').trim().replace(/[%\s]/g, '');
  if (s === '') return NaN; // blank cell = no value (not 0)
  // "1.234.567" or "1,234,567" thousands -> strip; "12,5" decimal -> 12.5
  if (/^-?\d{1,3}([.,]\d{3})+$/.test(s)) s = s.replace(/[.,]/g, '');
  else s = s.replace(',', '.');
  return Number(s);
}

const colIndex = (c, def) => {
  if (c == null || c === '') return def;
  if (/^\d+$/.test(String(c))) return Number(c) - 1;
  return String(c).toUpperCase().charCodeAt(0) - 65; // A -> 0
};

// Label column + every column from valueCol to the right that holds numbers -> { columns, rows }
function tableToRows(table, src) {
  const header = src.header === false ? null : table[0];
  const body = header ? table.slice(1) : table;
  const li = colIndex(src.labelCol, 0), vi = colIndex(src.valueCol, 1);
  const width = Math.max(0, ...body.map((r) => r.length));
  const valueIdx = [];
  for (let c = vi; c < width; c++) {
    if (c === li) continue;
    if (c === vi || body.some((r) => !Number.isNaN(toNumber(r[c])) && String(r[c] ?? '').trim() !== '')) valueIdx.push(c);
    else break; // stop at the first non-numeric column
  }
  const rows = body.map((r) => [String(r[li] ?? '').trim(), ...valueIdx.map((c) => toNumber(r[c]))]).filter((r) => r.slice(1).some(Number.isFinite));
  const columns = valueIdx.map((c, i) => (header?.[c] ?? '').trim() || `Cột ${i + 1}`);
  return { columns, rows };
}

// Google Sheets share link -> CSV export (sheet must be "Anyone with the link can view")
export function gsheetCsvUrl(url) {
  const id = url.match(/\/d\/([a-zA-Z0-9-_]+)/)?.[1];
  if (!id) return url; // already a published CSV URL
  const gid = url.match(/[#&?]gid=(\d+)/)?.[1] || '0';
  return `https://docs.google.com/spreadsheets/d/${id}/export?format=csv&gid=${gid}`;
}

const getPath = (obj, p) => (p ? p.split('.').reduce((o, k) => (o == null ? o : o[k]), obj) : obj);

async function fetchText(url) {
  const ctrl = new AbortController(); const t = setTimeout(() => ctrl.abort(), 8000);
  try {
    const r = await fetch(url, { signal: ctrl.signal, redirect: 'follow' });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return await r.text();
  } finally { clearTimeout(t); }
}

// Extra source types provided by the server (they need settings/secrets the connector module doesn't hold).
const EXTRA_SOURCES = {};
export function registerSource(type, fn) { EXTRA_SOURCES[type] = fn; }

export async function pull(src) {
  if (EXTRA_SOURCES[src.type]) return EXTRA_SOURCES[src.type](src);
  if (['gsheet', 'rest'].includes(src.type) && !String(src.url || '').trim()) throw new Error('Chưa nhập link');
  if (src.type === 'gsheet' && !/^https?:\/\//.test(src.url.trim())) throw new Error('Link Google Sheets không hợp lệ');
  if (src.type === 'csv' && !String(src.file || '').trim()) throw new Error('Chưa nhập đường dẫn file');
  if (src.type === 'gsheet') return tableToRows(parseCSV(await fetchText(gsheetCsvUrl(src.url))), src);
  if (src.type === 'csv') return tableToRows(parseCSV(await fs.readFile(await csvPath(src.file), 'utf8')), src);
  if (src.type === 'rest') {
    const data = getPath(JSON.parse(await fetchText(src.url)), src.path);
    const keys = String(src.valueKey || 'value').split(',').map((k) => k.trim()).filter(Boolean); // "kills,assists" -> multi-column
    if (Array.isArray(data)) {
      const rows = data.map((d) => Array.isArray(d) ? [String(d[0]), ...d.slice(1).map(toNumber)]
        : [String(getPath(d, src.labelKey || 'label') ?? ''), ...keys.map((k) => toNumber(getPath(d, k)))])
        .filter((r) => !Number.isNaN(r[1]));
      return { columns: keys.length > 1 || !Array.isArray(data[0]) ? keys : [], rows };
    }
    if (data && typeof data === 'object') return { columns: [], rows: Object.entries(data).map(([k, v]) => [k, toNumber(v)]).filter((r) => !Number.isNaN(r[1])) };
    if (data != null) return { columns: [], rows: [['', toNumber(data)]] };
    throw new Error('Không tìm thấy dữ liệu tại path');
  }
  throw new Error('Nguồn không hỗ trợ: ' + src.type);
}

// Keeps one poll timer per graphic. onRows(graphicId, rows) / onStatus(graphicId, status)
export function createConnectorManager({ onRows, onStatus }) {
  const timers = new Map();
  const status = new Map();

  async function tick(g) {
    try {
      const table = await pull({ ...g.source, chartType: g.chartType }); // chartType: sources may shape data for it (bar race by game/day)
      const st = { ok: true, at: Date.now(), count: table.rows.length, note: table.note || '' };
      status.set(g.id, st); onStatus(g.id, st);
      onRows(g.id, table);
    } catch (e) {
      const st = { ok: false, at: Date.now(), error: String(e.message || e) };
      status.set(g.id, st); onStatus(g.id, st);
    }
  }

  return {
    status: (id) => status.get(id) || null,
    sync(g) { // (re)start or stop polling to match g.source
      clearInterval(timers.get(g.id)); timers.delete(g.id);
      if (!g.source || ['manual', 'webhook'].includes(g.source.type)) { status.delete(g.id); return; }
      const sec = Math.max(2, Number(g.source.pollSec) || 5);
      tick(g);
      timers.set(g.id, setInterval(() => tick(g), sec * 1000));
    },
    test: (src) => pull(src),
    stop(id) { clearInterval(timers.get(id)); timers.delete(id); status.delete(id); },
  };
}
