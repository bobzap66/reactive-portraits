@echo off
setlocal
cd /d "%~dp0"
title Reactive Portraits
where node >nul 2>&1
if errorlevel 1 (
  echo Node.js 20 or newer is required. Install Node.js, then try again.
  pause
  exit /b 1
)
node launcher.cjs %*
if errorlevel 1 pause
