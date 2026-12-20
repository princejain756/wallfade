@echo off
rem One-click start file written by Kepler. Double-click to run this project.
setlocal
cd /d "%~dp0"
if not defined PORT set PORT=5173
set HOST=127.0.0.1
where npm >nul 2>nul || goto need
if not exist node_modules call npm install || exit /b 1
if not "%KEPLER_NO_BROWSER%"=="1" start "" /min cmd /c "ping -n 6 127.0.0.1 >nul & start http://127.0.0.1:%PORT%/"
call npm run dev -- --port %PORT% --host 127.0.0.1 --strictPort
exit /b %ERRORLEVEL%
:need
echo Node.js is needed to run this project. Install it, then run this file again.
if not "%KEPLER_NO_BROWSER%"=="1" pause
exit /b 1
