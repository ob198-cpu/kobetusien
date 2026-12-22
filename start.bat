@echo off
chcp 65001 >nul
cd /d "%~dp0"
set "PY=python"
if exist "%~dp0runtime\python.exe" set "PY=%~dp0runtime\python.exe"
"%PY%" server.py --open --seed %*
pause
