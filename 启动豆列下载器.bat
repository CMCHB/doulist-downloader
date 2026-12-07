@echo off
cd /d "%~dp0"
title Doulist Downloader
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js not found. Please install it from https://nodejs.org/
  pause
  exit /b 1
)
if not exist "node_modules\playwright-core" (
  echo Installing dependencies, please wait...
  call npm install --no-audit --no-fund
)
node server.js
pause
