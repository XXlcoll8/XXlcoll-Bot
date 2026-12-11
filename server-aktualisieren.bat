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
rem In ein frisches Verzeichnis entpacken, dann tauscht server/deploy.sh die Code-Ordner komplett aus (keine Altdateien).
tar -cf - src test server package.json package-lock.json README.md AGENTS.md .env.example | ssh -i "%KEY%" %SERVER% "rm -rf /opt/xxlcoll-bot/.release && mkdir -p /opt/xxlcoll-bot/.release && tar --no-same-owner -xf - -C /opt/xxlcoll-bot/.release && sh /opt/xxlcoll-bot/.release/server/deploy.sh" || echo Fehler bei der Uebertragung.

:ende
if not "%~1"=="--ohne-pause" pause
