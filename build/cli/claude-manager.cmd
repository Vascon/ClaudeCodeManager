@echo off
rem claude-manager launcher shipped inside the Claude Code Manager app folder.
rem Runs the CLI bundle on the app's own Electron binary, so Node is not required.
setlocal
set "ENTRY=%~dp0claude-manager.cjs"
set "APP=%~dp0..\..\Claude Code Manager.exe"

if not exist "%ENTRY%" (
  echo claude-manager: bundle not found at "%ENTRY%" 1>&2
  exit /b 1
)

if exist "%APP%" (
  set "ELECTRON_RUN_AS_NODE=1"
  "%APP%" "%ENTRY%" %*
  exit /b %ERRORLEVEL%
)

where node >nul 2>nul
if %ERRORLEVEL%==0 (
  node "%ENTRY%" %*
  exit /b %ERRORLEVEL%
)

echo claude-manager: neither the bundled app runtime nor node was found 1>&2
exit /b 1
