#!/bin/sh
# Aktualisiert den RSSHub-Container, wenn es ein neues Image gibt.
# Startet das neue Image nicht sauber, läuft wieder das alte. Einstellungen: /etc/rsshub.env
# Installiert als /usr/local/sbin/rsshub-update, ausgelöst von rsshub-update.timer (wöchentlich).
#
# Absicherung (10.12.2026):
#  - Ein neues Image wird erst übernommen, wenn es mindestens MIN_AGE_DAYS Tage alt ist. Wird ein Upstream-Tag
#    kompromittiert, fällt das meist innerhalb weniger Tage auf und wird zurückgezogen. Bewusst kein fester Digest:
#    TikTok/Instagram/X ändern sich ständig, ein eingefrorenes RSSHub würde regelmäßig brechen.
#  - Container gehärtet: keine Linux-Capabilities, keine Rechteausweitung, Dateisystem nur lesbar
#    (/tmp + /dev/shm für Chromium im RAM), Prozess- und Speichergrenze, Port nur auf 127.0.0.1.
#    Mit genau diesen Einstellungen am 10.12.2026 inkl. TikTok-Route (Chromium) getestet.
set -eu
IMG=diygod/rsshub:chromium-bundled
MIN_AGE_DAYS=${MIN_AGE_DAYS:-3}

run() {
  docker run -d --name rsshub --restart unless-stopped \
    --memory 1g --pids-limit 512 \
    --cap-drop ALL --security-opt no-new-privileges \
    --read-only --tmpfs /tmp:rw,size=256m --shm-size 256m \
    -p 127.0.0.1:1200:1200 --env-file /etc/rsshub.env "$1" >/dev/null
}
healthy() {
  i=0
  while [ $i -lt 45 ]; do
    curl -fs -o /dev/null --max-time 5 http://127.0.0.1:1200/ && return 0
    i=$((i + 1)); sleep 2
  done
  return 1
}

old=$(docker inspect rsshub --format '{{.Image}}' 2>/dev/null || true)
docker pull -q "$IMG" >/dev/null
new=$(docker image inspect "$IMG" --format '{{.Id}}')

# Läuft der Container noch nicht gehärtet (alter Start ohne --read-only), mit dem bisherigen Image gehärtet neu starten
hardened=$(docker inspect rsshub --format '{{.HostConfig.ReadonlyRootfs}}' 2>/dev/null || echo false)

if [ "$old" = "$new" ] && [ "$hardened" = "true" ]; then echo "RSSHub ist aktuell."; exit 0; fi

target=$new
if [ "$old" != "$new" ]; then
  created=$(docker image inspect "$new" --format '{{.Created}}')
  age_days=$(( ( $(date +%s) - $(date -d "$created" +%s) ) / 86400 ))
  if [ "$age_days" -lt "$MIN_AGE_DAYS" ] && [ -n "$old" ]; then
    echo "Neues RSSHub-Image ist erst $age_days Tag(e) alt – warte bis $MIN_AGE_DAYS Tage."
    target=$old
    [ "$hardened" = "true" ] && exit 0
  fi
fi

docker rm -f rsshub >/dev/null 2>&1 || true
run "$target"
if healthy; then
  echo "RSSHub läuft (${target#sha256:})" | cut -c1-90
  [ "$target" = "$new" ] && docker image prune -f >/dev/null
  exit 0
fi

echo "RSSHub-Image startet nicht – zurück zur alten Version." >&2
docker logs --tail 20 rsshub >&2 || true
docker rm -f rsshub >/dev/null 2>&1 || true
[ -n "$old" ] && run "$old"
exit 1
