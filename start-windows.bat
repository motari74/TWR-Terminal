@echo off
cd /d "%~dp0"
echo Starting TWR Terminal...
echo.
echo Open this address in your browser:
echo http://127.0.0.1:3000
echo.
set "CODEX_NODE=%USERPROFILE%\.cache\codex-runtimes\codex-primary-runtime\dependencies\node\bin\node.exe"
if exist "%CODEX_NODE%" (
  "%CODEX_NODE%" server.js
) else (
  node server.js
)
