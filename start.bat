@echo off
REM One-click start: installs on first run, opens the app, restarts it if it ever crashes.
title Market Desk server - keep this window open
cd /d "%~dp0"
if not exist ".venv\Scripts\python.exe" (
  echo First run: setting up, this takes 1-2 minutes...
  python -m venv .venv || (echo Python 3.10+ is required: https://www.python.org/downloads/ & pause & exit /b 1)
  ".venv\Scripts\python.exe" -m pip install -q -r requirements.txt || (pause & exit /b 1)
)
if not exist data mkdir data
start "" http://127.0.0.1:8790
:run
echo [%date% %time%] Market Desk starting. Keep this window open; closing it stops the app.
echo [%date% %time%] start >> data\server.log
".venv\Scripts\python.exe" -m uvicorn app.main:app --host 127.0.0.1 --port 8790 --log-level warning 2>> data\server.log
echo [%date% %time%] stopped with code %errorlevel% >> data\server.log
echo Server stopped (code %errorlevel%). Restarting in 5 seconds... close this window to quit.
timeout /t 5 /nobreak >nul
goto run
