#!/bin/sh
# Wird von server-aktualisieren.bat aufgerufen, nachdem der Code nach /opt/xxlcoll-bot/.release entpackt wurde.
# Tauscht die Code-Ordner als Ganzes aus, damit gelöschte Dateien nicht auf dem Server liegen bleiben
# (src/features/ wird automatisch geladen – eine alte Datei dort würde sonst weiterlaufen).
# .env, data/ und node_modules bleiben, wo sie sind.
set -eu
APP=/opt/xxlcoll-bot
REL=$APP/.release
cd "$APP"

[ -f "$REL/package.json" ] && [ -d "$REL/src" ] || { echo "Release unvollständig – nichts geändert." >&2; exit 1; }

# Code-Ordner austauschen (alte Stände als *.old, bis der neue läuft)
for d in src test server; do
  rm -rf "$APP/$d.old"
  [ -d "$APP/$d" ] && mv "$APP/$d" "$APP/$d.old"
  [ -d "$REL/$d" ] && mv "$REL/$d" "$APP/$d"
done
# Einzeldateien überschreiben
for f in package.json package-lock.json README.md AGENTS.md .env.example; do
  [ -f "$REL/$f" ] && mv -f "$REL/$f" "$APP/$f"
done
rm -rf "$REL"

chown -R xxlcoll:xxlcoll "$APP"
chmod 600 "$APP/.env" "$APP/data/dashboard.key" 2>/dev/null || true
runuser -u xxlcoll -- npm ci --omit=dev --no-fund --no-audit --loglevel=error
runuser -u xxlcoll -- node src/deploy-commands.js
systemctl restart xxlcoll-bot
sleep 6
if systemctl is-active --quiet xxlcoll-bot; then
  rm -rf "$APP/src.old" "$APP/test.old" "$APP/server.old"
  systemctl is-active xxlcoll-bot
  journalctl -u xxlcoll-bot -n 4 -o cat --no-pager
else
  echo "Bot startet nicht – alter Stand liegt noch in src.old/test.old. Zurück: mv src src.kaputt && mv src.old src && systemctl restart xxlcoll-bot" >&2
  journalctl -u xxlcoll-bot -n 20 -o cat --no-pager >&2
  exit 1
fi
