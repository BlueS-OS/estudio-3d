@echo off
setlocal
cd /d "%~dp0"
echo.
echo   Estudio 3D - visor de modelos
echo   http://localhost:5180
echo.
start "" "http://localhost:5180/"
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0serve.ps1" -Port 5180
