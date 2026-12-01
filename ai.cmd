@echo off
setlocal
set "BRIDGE=%~dp0"
if exist "%BRIDGE%node.exe" (
  set "NODE=%BRIDGE%node.exe"
) else (
  set "NODE=node"
)
"%NODE%" --version >nul 2>&1
if errorlevel 1 (
  echo [ai-codex-bridge] Node.js not found. Install Node.js 18+ from https://nodejs.org/ 1>&2
  exit /b 1
)
"%NODE%" "%BRIDGE%src\cli.mjs" %*
exit /b %ERRORLEVEL%
