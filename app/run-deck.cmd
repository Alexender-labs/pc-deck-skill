@echo off
rem Runs the PC Deck server and restarts it 5 seconds after it stops.
rem Started at sign-in by the "PC Deck" scheduled task (see scripts\install-autostart.ps1),
rem or by hand: double-click, or run it from a terminal. Logs: data\server.log
rem Exit code 2 means the port is already taken (PC Deck already runs): stop instead of looping.
cd /d "%~dp0"
if not exist data mkdir data
:loop
node server.js >> data\server.log 2>> data\server.err.log
if errorlevel 2 if not errorlevel 3 goto :eof
timeout /t 5 /nobreak >nul
goto loop
