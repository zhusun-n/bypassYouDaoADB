@echo off
setlocal
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js was not found in PATH.
  exit /b 1
)
if not exist logs mkdir logs
node ota-server.js
