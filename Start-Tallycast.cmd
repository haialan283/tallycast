@echo off
chcp 65001 >nul
title Tallycast
cd /d "%~dp0"

where node >nul 2>nul
if errorlevel 1 (
  echo [LOI] Chua cai Node.js. Tai ban LTS tai https://nodejs.org roi chay lai file nay.
  pause
  exit /b 1
)

if not exist node_modules (
  echo Dang cai thu vien lan dau...
  call npm install --no-audit --no-fund
  if errorlevel 1 ( echo [LOI] npm install that bai. & pause & exit /b 1 )
)

start "" http://localhost:4000/panel/
echo Dang chay Tallycast. Dong cua so nay de tat.
node server\index.js
pause
