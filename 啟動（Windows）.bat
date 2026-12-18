@echo off
chcp 65001 >nul
cd /d "%~dp0"
start "" http://localhost:8000/teacher
python server.py
if errorlevel 1 py server.py
pause
