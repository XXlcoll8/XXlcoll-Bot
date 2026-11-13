@echo off
chcp 65001 >nul
title XXlcoll Bot
cd /d "%~dp0"

if not exist node_modules (
  echo Installiere Abhaengigkeiten ...
  call npm install --no-fund --no-audit || goto :fehler
)
if not exist .env (
  copy .env.example .env >nul
  echo.
  echo Die Datei .env wurde angelegt. Trage DISCORD_TOKEN und CLIENT_ID ein und starte dann erneut.
  notepad .env
  pause
  exit /b 1
)

echo Registriere Slash-Befehle ...
call node src\deploy-commands.js || goto :fehler

:loop
echo Starte XXlcoll Bot ... (Fenster schliessen = Bot aus)
node src\index.js
if %errorlevel%==3 goto :woanders
echo.
echo Bot wurde beendet. Neustart in 10 Sekunden (Strg+C zum Abbrechen) ...
timeout /t 10 >nul
goto :loop

:woanders
pause
exit /b 0

:fehler
echo.
echo Fehler - siehe Meldung oben.
pause
exit /b 1
