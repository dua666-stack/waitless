@echo off
setlocal
powershell.exe -NoLogo -NoProfile -ExecutionPolicy Bypass -File "%~dp0install.ps1" -Uninstall %*
set "RC=%ERRORLEVEL%"
echo.
if "%RC%"=="0" echo Done. else echo Failed with exit code %RC%.
pause
exit /b %RC%
