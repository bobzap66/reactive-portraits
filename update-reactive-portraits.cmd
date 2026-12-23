@echo off
setlocal
cd /d "%~dp0"
title Update and launch Reactive Portraits
where node >nul 2>&1
if errorlevel 1 (
  echo Node.js 20 or newer is required.
  pause
  exit /b 1
)
node updater.cjs --launch
if errorlevel 1 pause
