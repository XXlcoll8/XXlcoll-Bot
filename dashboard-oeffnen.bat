@echo off
chcp 65001 >nul
cd /d "%~dp0"
rem Oeffnet das Dashboard im Browser (der Bot muss laufen, z. B. ueber start-bot.bat).
node src\dashboard-link.js --open
if errorlevel 1 pause
