@echo off
chcp 65001 >nul
title XXlcoll Bot - Server aktualisieren
cd /d "%~dp0"
rem Überträgt den Code (ohne .env, data und node_modules) auf den Homeserver,
rem registriert die Slash-Befehle und startet den Dienst neu.
set SERVER=root@192.168.178.117
set KEY=%USERPROFILE%\.ssh\xxlcoll_bot

echo Teste lokal ...
call npm test --silent >nul 2>&1 || (echo Tests fehlgeschlagen - npm test ausfuehren. & goto :ende)

echo Uebertrage Code nach %SERVER% ...
tar -cf - src test package.json package-lock.json README.md AGENTS.md .env.example | ssh -i "%KEY%" %SERVER% "cd /opt/xxlcoll-bot && tar --no-same-owner -xf - && chown -R xxlcoll:xxlcoll . && runuser -u xxlcoll -- npm ci --omit=dev --no-fund --no-audit --loglevel=error && runuser -u xxlcoll -- node src/deploy-commands.js && systemctl restart xxlcoll-bot && sleep 6 && systemctl is-active xxlcoll-bot && journalctl -u xxlcoll-bot -n 4 -o cat --no-pager" || echo Fehler bei der Uebertragung.

:ende
if not "%~1"=="--ohne-pause" pause
