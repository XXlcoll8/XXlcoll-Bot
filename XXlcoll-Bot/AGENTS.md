# XXlcoll-Bot

## Zweck
Discord-Bot „XXlcoll Bot“ für Gaming-/Deal-Server (öffentlich einladbar): Gratis-Spiele und Rabatte (Steam, Epic, GOG, GamerPower, CheapShark), Honeypot gegen Spam-Bots, Automod, Moderation, Server-Management, Level-System, Reaktionsrollen, Auto-Antworten/Tags, Starboard, Social Media (YouTube, Twitch, Kick, TikTok/Instagram/X/Threads per RSS-Brücke, Bluesky, Mastodon, Reddit, Steam, GitHub, RSS), geplante Nachrichten, Zähler-Kanäle, Statistiken; Web-Dashboard im Discord-Stil mit Discord-Login. Bedienung und Texte auf Deutsch. Nutzer-Anleitung: README.md.

## Struktur
| Pfad | Inhalt |
|---|---|
| src/index.js | Client, Intents, Event- und Interaction-Routing (Buttons `role:` `verify:` `gw:` `ticket:`, Modal `announce:`) |
| src/deploy-commands.js | Slash-Befehle global registrieren (`--guild` nur GUILD_ID zum Testen, `--clear` leert) |
| src/commands/*.js | je Datei ein Array `{ data, execute, autocomplete? }`; `index.js` lädt alle automatisch |
| src/modules/ | honeypot, automod, dealfeed, welcome, messagelog, giveaways, tickets, roles, stats, leveling, reactionroles, autoresponder, starboard, scheduler, socials (Beiträge alle 10 Min., Livestreams alle 2 Min.), counters |
| src/lib/socials/ | `providers.js` (je Plattform `resolve` + `posts`/`feedUrl` bzw. `live`; `needs()` = fehlender Schlüssel), `net.js` (`getText` mit Sperre für lokale Adressen, Größen-/Zeitlimit; `parseFeed` für RSS/Atom) |
| src/lib/warnactions.js, time.js | Strafe ab X Verwarnungen; Tagesschlüssel in `STATS_TZ` (Standard Europe/Berlin) |
| src/lib/store.js | JSON-Speicher `data/db.json` (atomar, Standardwerte per deepMerge in `GUILD_DEFAULTS`) |
| src/lib/deals/ | epic, gamerpower, cheapshark, steam (Abruf) + format (Embeds) |
| src/lib/punish.js | gemeinsame Strafen softban/ban/kick/timeout/delete |
| src/dashboard/ | Web-Dashboard: `server.js` (node:http, API `/api/…`, Zugriffsprüfung je Server), `auth.js` (Discord-OAuth2, Sitzungen, Einladungslinks), `schema.js` (Feld-Prüfung je Bereich inkl. Listen `items`), `key.js` (Besitzer-Schlüssel/Port), `index.html` (komplette Oberfläche im Discord-Stil, eine Datei) |
| test/run.js, test/live.js | Offline-Tests / Live-Test gegen echte APIs mit simuliertem Kanal |

## Kommandos
```powershell
cd "D:\Arbeit\Dev\XXlcoll-Bot"
npm test             # offline
npm run test:live    # Deal-APIs live
npm run deploy       # Befehle registrieren
npm start            # Bot starten (oder start-bot.bat)
npm run invite       # Einladungslink
npm run dashboard    # Dashboard-Link mit Schlüssel öffnen (= dashboard-oeffnen.bat)
server-aktualisieren.bat   # Code auf den Homeserver übertragen + Befehle registrieren + Dienst neu starten
```

## Betrieb
Läuft produktiv auf Proxmox CT 103 `xxlcoll-bot` (192.168.178.117, Debian 13, Node 24 aus nodejs.org-Tarball): `/opt/xxlcoll-bot`, systemd-Dienst `xxlcoll-bot` (User `xxlcoll`, `ProtectSystem=strict`, nur `data/` beschreibbar), RSSHub als Docker `rsshub` auf `127.0.0.1:1200`. SSH: `root@192.168.178.117` mit Schlüssel `~/.ssh/xxlcoll_bot`. Server-`.env` hat zusätzlich `BOT_HOST`, `RSSHUB_URL`, `DASHBOARD_HOST=0.0.0.0`, `DASHBOARD_URL`. Die gültige `data/db.json` liegt auf dem Server, nicht im PC-Ordner.

## Regeln
- Nur Abhängigkeit: discord.js 14. `.env` per `process.loadEnvFile` (Node ≥ 22), kein dotenv.
- Neue Server-Einstellung → Standardwert in `GUILD_DEFAULTS` ergänzen, nie Zugriff ohne `store.guild()`.
- Neue Befehle: Name `^[-_a-z0-9]{1,32}$`, Beschreibung ≤ 100 Zeichen; `npm test` prüft das.
- Antworten privat über `ok()/fail()` aus lib/util (Ephemeral via `MessageFlags`), nie `ephemeral: true`.
- Deal-Feed entdoppelt über `store.markPosted` (ID-Schlüssel + Titel-pro-Woche-Schlüssel); gerade gratis Spiele nicht als Rabatt posten.
- Nach Änderungen an Befehlsdefinitionen `npm run deploy` erneut ausführen.
- Dashboard: neue Server-Einstellung zusätzlich in `src/dashboard/schema.js` (Regel) und in `FIELDS` in `index.html` eintragen – unbekannte Felder lehnt die API ab. Moderationsaktionen über `modlog()` loggen, das schreibt auch ins Aktivitätsprotokoll (`store.addEvent`, max. 300 je Server).
- Listen-Einstellungen (Regeln, Auto-Antworten, Tags, Planung, Belohnungen) über Regel `items(max, felder)` in schema.js und Feldtyp `items` in `FIELDS`; Entwurfswerte über Pfade `sec.key[.idx.sub]` (`getPath/setPath`). Aktionen mit Nebenwirkung (Nachricht posten, Kanal anlegen) bekommen eigene Routen statt Konfig-Feldern.
- Zugriff: Bearer-Schlüssel = alle Server; Discord-Sitzung (Cookie `xxl_sid`, nur Hash in `db.sessions`) = nur Server, auf denen der Nutzer laut Bot „Server verwalten“ hat (`guildFor`, 60 s Cache). Routen mit `:gid` bekommen `ctx.guild` bereits geprüft. Cookie-Anfragen mit Änderungen brauchen Header `X-XXL-Dashboard: 1` (CSRF).
- Dashboard-Sicherheit: lauscht standardmäßig nur auf 127.0.0.1, Bearer-Schlüssel (`data/dashboard.key` oder `DASHBOARD_KEY`), Host-Prüfung gegen DNS-Rebinding (erlaubt zusätzlich den Host aus `DASHBOARD_URL`), CSP mit SHA-256-Hashes der eingebetteten `<script>`/`<style>` (werden pro Anfrage berechnet). Darum in `index.html` keine `onclick=`/`style=`-Attribute – Farben per `data-color` + `paint()`.

## Stolperfallen
- `store.guild()` muss immer dasselbe Objekt liefern (nur erster Zugriff merged). Früher wurde bei jedem Aufruf neu gemerged → Änderungen an einer über ein `await` gehaltenen Referenz gingen verloren (Honeypot meldete „aktiv“, gespeichert war `enabled:false`). Regressionstest in test/run.js.
- Privilegierte Intents (Server Members, Message Content) müssen im Developer Portal an sein, sonst Login-Fehler „disallowed intents“.
- Bot-Rolle muss über den zu moderierenden Rollen stehen (`checkHierarchy`, `role.editable`).
- CheapShark liefert nur USD; Euro-Preise kommen nur aus der Steam-API (`cc=de`).
- GamerPower `/api/filter` braucht Plattformen; ohne Filter `/api/giveaways` nutzen. Antwort ohne Treffer ist ein Objekt, kein Array.
- `purgeRecent` sieht nur Nachrichten im Cache (seit Bot-Start); Softban/Ban löschen serverseitig 24 h.
- Discord-Login braucht `DISCORD_CLIENT_SECRET` und den Redirect `<DASHBOARD_URL oder http://localhost:3080>/auth/callback` im Developer Portal (OAuth2 → Redirects); ohne Secret gibt `/auth/login` 400.
- Dashboard-Grids: `.fields`/`.items` brauchen `grid-template-columns: minmax(0, 1fr)`, sonst laufen lange Inhalte auf dem Handy seitlich über.
- Reaktionsrollen/Starboard brauchen Intent GuildMessageReactions + Partials Reaction/User (nicht privilegiert).
- Social Media: nur offizielle/öffentliche Wege – keine inoffiziellen Client-IDs oder internen APIs (z. B. Twitch-GQL, Instagram-Web-API). TikTok/Instagram/X/Threads nur per RSS-Brücke. Nutzer-Adressen immer über `net.getText` (blockt localhost/LAN, nur Port 80/443); `trusted` nur für Adressen aus `.env` (RSSHUB_URL).
- Twitch ohne Schlüssel: Live = `"isLiveBroadcast":true` auf der Kanalseite, Titel/Spiel aus `og:description` – der Text ist sprachabhängig (`Streamt … für … Zuschauer` bzw. `Streaming … for … viewers`) und teils zwischengespeichert.
- YouTube-@Handle: Kanal-ID aus `<link rel="canonical">` lesen; das erste `"channelId"` auf der Seite gehört oft zu einem empfohlenen Kanal.
- Alter Bereich `youtube` wird in `store.migrate()` nach `socials.feeds` übernommen und gelöscht; alte Links `#/<gid>/youtube` leiten auf `socials` um.
- `BOT_HOST` in `.env`: auf anderem Rechner (Hostname) beendet sich `src/index.js` mit Code 3 (`start-bot.bat` stoppt dann die Schleife). Zwei Instanzen mit demselben Token würden alles doppelt posten.
- Windows-`tar` → Linux: beim Entpacken `--no-same-owner`, sonst bricht `tar` mit „Cannot change ownership“ ab.
- RSSHub braucht das Image `diygod/rsshub:chromium-bundled` (TikTok läuft über Puppeteer); X-Route braucht `TWITTER_AUTH_TOKEN`.
- Große Dateien nie per Bash-Heredoc schreiben (bricht ab ~8 KB ab) – Write/Edit nutzen.
- `index.html` wird bei jeder Anfrage frisch gelesen: Oberflächen-Änderungen brauchen keinen Bot-Neustart, Änderungen an `server.js`/`schema.js` schon.
- Norton-HTTPS-Inspektion: Node läuft über `NODE_EXTRA_CA_CERTS` (systemweit gesetzt).
