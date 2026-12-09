@echo off
setlocal

echo Stopping Yuketang headless assistant...
powershell -NoProfile -Command "$p = Get-CimInstance Win32_Process | Where-Object { $_.Name -eq 'node.exe' -and $_.CommandLine -like '*index.js*' }; if (-not $p) { Write-Host 'No running instance found.'; exit 1 }; foreach ($x in $p) { Write-Host ('Killing PID ' + $x.ProcessId); Stop-Process -Id $x.ProcessId -Force }; exit 0"

if errorlevel 1 (
  echo.
  ping -n 3 127.0.0.1 >nul
  exit /b 0
)

echo Stopped.
echo.
ping -n 3 127.0.0.1 >nul
exit /b 0
