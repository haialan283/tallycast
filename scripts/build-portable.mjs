// Build a portable Windows folder + zip: bundled node.exe, no install needed on the target machine.
//   node scripts/build-portable.mjs              -> clean build (empty data, seed KV/graphics)
//   node scripts/build-portable.mjs --ffmpeg     -> also ship ffmpeg.exe/ffprobe.exe (for .mov -> WebM, video thumbnails)
//   node scripts/build-portable.mjs --data       -> also ship current data/ (graphics, teams, assets).
//                                                   WARNING: data/db.json holds the FF API token.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const APP = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = new Set(process.argv.slice(2));
const pkg = JSON.parse(fs.readFileSync(path.join(APP, 'package.json'), 'utf8'));
const name = `Tallycast-portable-${pkg.version}${args.has("--ffmpeg") ? "-ffmpeg" : ""}${args.has("--data") ? "-data" : ""}`; // variants never overwrite each other
const DIST = path.resolve(APP, '..', 'dist');
const OUT = path.join(DIST, name);

if (process.platform !== 'win32') { console.error('Bản portable này dành cho Windows (node.exe).'); process.exit(1); }
if (!fs.existsSync(path.join(APP, 'node_modules', 'ws'))) { console.error('Chưa có node_modules. Chạy "npm install" trước.'); process.exit(1); }

fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(OUT, { recursive: true });
const cp = (rel, dest = rel) => fs.cpSync(path.join(APP, rel), path.join(OUT, dest), { recursive: true });

for (const rel of ['server', 'public', 'node_modules', 'package.json', 'README.md']) cp(rel);
fs.mkdirSync(path.join(OUT, 'runtime'));
fs.copyFileSync(process.execPath, path.join(OUT, 'runtime', 'node.exe'));
console.log('node.exe', process.version, '←', process.execPath);

if (args.has('--ffmpeg')) {
  let ff = process.env.FFMPEG;
  if (!ff) try { ff = execFileSync('where', ['ffmpeg'], { encoding: 'utf8' }).split(/\r?\n/)[0].trim(); } catch {}
  if (!ff) {
    const pk = path.join(process.env.LOCALAPPDATA || '', 'Microsoft', 'WinGet', 'Packages');
    try { for (const d of fs.readdirSync(pk).filter((n) => /ffmpeg/i.test(n))) for (const b of fs.readdirSync(path.join(pk, d))) { const e = path.join(pk, d, b, 'bin', 'ffmpeg.exe'); if (fs.existsSync(e)) ff = e; } } catch {}
  }
  if (!ff || !fs.existsSync(ff)) { console.error('Không tìm thấy ffmpeg để đóng gói (--ffmpeg).'); process.exit(1); }
  fs.mkdirSync(path.join(OUT, 'tools'));
  for (const exe of ['ffmpeg.exe', 'ffprobe.exe']) fs.copyFileSync(path.join(path.dirname(ff), exe), path.join(OUT, 'tools', exe));
  console.log('ffmpeg ←', path.dirname(ff));
}

if (args.has('--data')) {
  fs.cpSync(path.join(APP, 'data'), path.join(OUT, 'data'), { recursive: true, filter: (s) => !/\.(tmp|bak)$|backup/i.test(s) });
  console.log('Đã kèm data/ hiện tại (có token FF API trong db.json, đừng chia sẻ zip này rộng rãi).');
}

const launcher = `@echo off
chcp 65001 >nul
title Tallycast
cd /d "%~dp0"
set PORT=4000
netstat -ano | findstr /r /c:":%PORT% .*LISTENING" >nul
if not errorlevel 1 (
  echo Tallycast da chay san tren cong %PORT%. Mo bang dieu khien...
  start "" http://localhost:%PORT%/panel/
  timeout /t 3 >nul
  exit /b 0
)
start "" /b cmd /c "timeout /t 2 /nobreak >nul & start "" http://localhost:%PORT%/panel/"
echo Dang chay Tallycast. Dong cua so nay de tat.
"%~dp0runtime\\node.exe" server\\index.js
echo.
echo Tallycast da dung. Neu loi, chup man hinh cua so nay gui doi ky thuat.
pause
`;
fs.writeFileSync(path.join(OUT, 'Tallycast.cmd'), launcher.replace(/\n/g, '\r\n'));

fs.writeFileSync(path.join(OUT, 'HUONG-DAN.txt'), `Tallycast ${pkg.version} - ban portable (khong can cai Node.js)

1. Giai nen ca thu muc ra o dia (vd. D:\\Tallycast). Khong chay truc tiep trong file zip.
2. Bam dup Tallycast.cmd. Bang dieu khien tu mo: http://localhost:4000/panel/
3. Lan dau Windows Firewall co the hoi: chon "Allow" (Private network) de may khac trong LAN mo duoc panel / vMix lay link.
4. vMix: Add Input > Web Browser, dan link tu nut "Link Output", 1920x1080.

Du lieu nam trong thu muc data\\ (db.json + assets). Sao luu = copy thu muc data.
Nang cap phien ban: giai nen ban moi, copy thu muc data\\ cu sang.
Doi cong: sua dong "set PORT=4000" trong Tallycast.cmd.
${args.has('--ffmpeg') ? '' : '\nBan nay khong kem ffmpeg: upload video .mov se bao loi. Cai ffmpeg (winget install Gyan.FFmpeg) hoac dat ffmpeg.exe + ffprobe.exe vao thu muc tools\\.\n'}`.replace(/\n/g, '\r\n'));

const zip = path.join(DIST, `${name}.zip`);
fs.rmSync(zip, { force: true });
execFileSync(path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe'), ['-a', '-c', '-f', path.basename(zip), name], { cwd: DIST, stdio: 'inherit' });
const mb = (p) => (fs.statSync(p).size / 1048576).toFixed(1) + ' MB';
console.log('\nXong:', OUT, '\nZip :', zip, mb(zip));
