@echo off
setlocal
cd /d "%~dp0"

where node >nul 2>nul
if errorlevel 1 (
  echo [ERROR] Node.js not found in PATH.
  echo Install Node.js first: https://nodejs.org
  echo.
  pause
  exit /b 1
)

if not exist "index.js" (
  echo [ERROR] index.js not found in current folder.
  echo Put this .bat next to index.js and run again.
  echo.
  pause
  exit /b 1
)

if not exist "user-data" (
  echo [ERROR] Login state not found: .\user-data
  echo Run "npm run login" first, then start again.
  echo.
  pause
  exit /b 1
)

echo Checking running instances...
powershell -NoProfile -Command "$p = Get-CimInstance Win32_Process | Where-Object { $_.Name -eq 'node.exe' -and $_.CommandLine -like '*index.js*' }; if ($p) { exit 2 } else { exit 0 }"
if errorlevel 2 (
  echo [WARN] An instance is already running. Skip start.
  echo To restart: run stop-hidden.bat first.
  echo.
  ping -n 5 127.0.0.1 >nul
  exit /b 0
)

echo Starting Yuketang headless assistant in background...
powershell -NoProfile -ExecutionPolicy Bypass -Command "Start-Process -FilePath 'node' -ArgumentList 'index.js' -WorkingDirectory '%~dp0' -WindowStyle Hidden"

if errorlevel 1 (
  echo [ERROR] Failed to start. Try running "npm start" manually to see the error.
  echo.
  pause
  exit /b 1
)

echo.
echo Started successfully.
echo Logs are in .\log\ folder (one file per start).
echo Stop with: stop-hidden.bat
echo.
ping -n 5 127.0.0.1 >nul
exit /b 0
