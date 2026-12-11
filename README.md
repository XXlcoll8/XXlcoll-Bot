# XXlcoll Bot

Discord-Bot für Gaming-/Deal-Server: **Gratis-Spiele und Rabatte** von Steam, Epic Games, GOG, Humble, Fanatical, Ubisoft, EA, PlayStation, Xbox, Switch u. a., **Honeypot** gegen Spam-Bots und gehackte Accounts, **Automod** und komplettes **Server-Management** (Moderation, Logs, Begrüßung, Rollen, Tickets, Gewinnspiele) – dazu Level-System, Reaktionsrollen, Auto-Antworten, Starboard, **Social-Media-Benachrichtigungen** (YouTube, Twitch, Kick, TikTok, Instagram, X, Threads, Bluesky, Mastodon, Reddit, Steam-News, GitHub, RSS), geplante Nachrichten, Zähler-Kanäle und Server-Statistiken. Alles lässt sich im **Web-Dashboard im Discord-Stil** einstellen, die Anmeldung läuft über das eigene Discord-Konto.

**Sprachen:** Englisch und Deutsch. Jeder Server stellt seine Bot-Sprache mit `/language` (deutsch: `/sprache`) oder im Dashboard unter „Logs & Tickets“ ein. Danach richten sich Posts, Logs und Standardtexte. Private Antworten kommen in der Discord-Sprache des jeweiligen Mitglieds, und die Befehle zeigt Discord ebenfalls in dieser Sprache an (`/free` bzw. `/gratis`). Das Dashboard hat oben rechts einen eigenen Sprachumschalter. Weitere Sprachen: einen Ordner `src/locales/<sprache>/` mit denselben Dateien anlegen.

## Einrichtung (einmalig, ca. 5 Minuten)

1. **Bot anlegen:** <https://discord.com/developers/applications> → *New Application* → Name „XXlcoll Bot“.
2. **General Information:** die *Application ID* kopieren.
3. **Bot** (linke Leiste):
   - *Reset Token* → Token kopieren (nur einmal sichtbar, niemandem zeigen).
   - Unter *Privileged Gateway Intents* **Server Members Intent** und **Message Content Intent** einschalten → *Save*.
4. Im Projektordner `start-bot.bat` doppelklicken. Beim ersten Start öffnet sich `.env` im Editor:
   - `DISCORD_TOKEN=` Token eintragen
   - `CLIENT_ID=` Application ID eintragen
   - `GUILD_ID=` (optional) ID deines Haupt-Servers. Die Befehle werden global registriert und gelten auf jedem Server mit dem Bot. `npm run deploy -- --guild` registriert sie zum schnellen Testen nur dort.
5. **Einladen:** `npm run invite` ausführen und den Link öffnen (oder der Bot zeigt ihn beim Start an).
6. **Wichtig:** In den Server-Einstellungen → *Rollen* die Rolle **XXlcoll Bot** möglichst weit nach oben ziehen. Der Bot kann nur Mitglieder bestrafen und Rollen vergeben, die **unter** seiner Rolle stehen.
7. `start-bot.bat` erneut starten. Das Fenster muss offen bleiben, solange der Bot laufen soll (bei Absturz startet er nach 10 s neu).

## Empfohlene Erst-Einrichtung im Discord

```
/setup log kanal:#mod-log
/setup nachrichtenlog kanal:#nachrichten-log
/honeypot erstellen name:chat-regeln-2
/dealfeed gratis-kanal kanal:#gratis-spiele
/dealfeed rabatt-kanal kanal:#deals
/sprache English                     (Bot-Sprache des Servers; Englisch: /language)
/dealfeed jetzt
/setup willkommen kanal:#willkommen
/rollenpanel kanal:#rollen titel:Benachrichtigungen rolle1:@Epic-Gratis rolle2:@Steam-Deals
/dealfeed rolle fuer:Epic Games rolle:@Epic-Gratis
```

`/hilfe` zeigt alle Befehle, `/setup uebersicht` alle Einstellungen.

## Funktionen

| Bereich | Befehle | Was passiert |
|---|---|---|
| **Gratis-Spiele** | `/gratis` (`/free`) `[plattform]`, `/epic` | Epic (jetzt + nächste Woche), Steam, GOG, Ubisoft, EA, Battle.net, itch.io, PlayStation, Xbox, Switch, Mobile |
| **Rabatte** | `/deals [shop] [min_rabatt] [max_preis]`, `/steam-angebote`, `/preis spiel` | Top-Deals aus 14 Shops, Steam mit Euro-Preisen, Preisvergleich mit Allzeit-Tiefstpreis |
| **Deal-Feed** | `/dealfeed …` | Postet neue Gratis-Spiele/Rabatte automatisch (alle 30 Min), mit Rollen-Ping je Plattform, ohne Dubletten. In Ankündigungskanälen wird automatisch veröffentlicht (andere Server können folgen), abgelaufene Aktionen werden grau als „Abgelaufen“ markiert. Gratis-Quellen: Epic (auch Sonderaktionen außerhalb des Wochen-Spiels), Steam, GOG, Ubisoft, EA, Battle.net, itch.io, IndieGala/DRM-frei, andere PC-Launcher und – wenn eingeschaltet – frische Gratis-DLCs/Items; Konsolen und Mobile zuschaltbar. `/dealfeed sprache` bzw. Dashboard → Deal-Feed → Darstellung: Posts und die Deal-Befehle auf **Englisch** (Titel/Beschreibungen von Epic und Steam dann ebenfalls englisch; Preise bleiben € bzw. $) |
| **Wunschliste** | `/wunschliste hinzufuegen/entfernen/liste/leeren` | Steam-Spiele merken (optional mit Zielpreis). Der Bot schreibt per Direktnachricht, wenn der Preis fällt oder das Spiel bei Epic/GamerPower gratis ist. Geht auch direkt in der DM mit dem Bot |
| **Honeypot** | `/honeypot erstellen/setzen/aktion/ausnahme/dm/aus/status` | Wer in den Köder-Kanal schreibt, wird automatisch softgebannt (Standard), gebannt, gekickt oder stummgeschaltet; seine Nachrichten werden gelöscht |
| **Automod** | `/automod …` | Scam-/Phishing-Links (Fake-Discord/Steam, IP-Logger, Nitro-Köder), gleiche Nachricht in ≥3 Kanälen (gehackter Account), Spam-Flut, Massen-Erwähnungen, fremde Einladungen, Wortfilter, Mindest-Kontoalter |
| **Moderation** | `/ban [dauer] /softban /unban /kick /timeout /untimeout /warn /verwarnungen /verwarnung-entfernen /clear /purge-user /slowmode /lock /unlock /nick` | mit Rollen-Hierarchie-Prüfung, DM an Betroffene und Log |
| **Logs** | `/setup log`, `/setup nachrichtenlog` | Moderationsaktionen, Beitritte/Austritte (mit Kontoalter), gelöschte und bearbeitete Nachrichten, Massenlöschungen (mit Textdatei der gelöschten Nachrichten) |
| **Begrüßung** | `/setup willkommen/abschied/autorolle` | Platzhalter `{user} {name} {server} {count}` |
| **Rollen** | `/rollenpanel`, `/verifizierung` | Selbst-Rollen per Button, Verifizierungs-Button (optional mit Captcha: Code abtippen) |
| **Raid-Schutz** | `/lockdown an/aus/status` | Erkennt Beitrittswellen (z. B. 10 in 30 Sekunden) und kickt bzw. stummt die Welle; optional sperrt der Bot den ganzen Server, bis der Schutzmodus endet. Alte Kanal-Rechte werden beim Entsperren genau wiederhergestellt |
| **Sprachkanäle** | – (Dashboard) | Join-to-Create: eigener Sprachkanal beim Betreten des Erstellen-Kanals, verschwindet wenn leer. XP pro Minute im Sprachkanal (nicht allein, nicht stumm). Sprachminuten in der Statistik |
| **Mitspieler-Suche** | `/lfg spiel plaetze [wann] [info]` | Post mit Mitmachen/Austreten, meldet „Gruppe voll“, schließt nach 24 h |
| **Vorschläge** | `/vorschlag neu/status` | Vorschlag mit 👍/👎 (eine Stimme je Mitglied) und Diskussions-Thread; Team setzt Status (angenommen, abgelehnt, umgesetzt …) |
| **Erinnerungen** | `/erinnerung neu/liste/loeschen` | „Erinnere mich in 2h an …“ – im Kanal oder per DM, auch direkt in der DM mit dem Bot |
| **Tickets** | `/ticket panel/kategorie/support-rolle/hinzufuegen/schliessen` | privater Kanal pro Ticket, optional Formular beim Öffnen (bis 5 Fragen), „Übernehmen“-Knopf fürs Team, Rückfrage vor dem Schließen, Verlauf als HTML-Datei ins Log |
| **Gewinnspiele** | `/giveaway start/ende/reroll/liste` | z. B. Spiele-Keys verlosen, Teilnahme per Button. Optional: nur mit Rolle, ab Level, nach X Tagen auf dem Server; Bonus-Lose für eine Rolle; Keys hinterlegen – nur der Gewinner sieht seinen Key per „Key aufdecken“ |
| **Level-System** | `/rang [mitglied]`, `/rangliste` | XP pro Nachricht mit Abklingzeit, Level-Up-Nachricht (gleicher Kanal, fester Kanal oder DM), Belohnungsrollen ab Level X |
| **Tags** | `/tag name [fuer]` | Textbausteine aus dem Dashboard, mit Autovervollständigung |
| **Social Media** | `/socials hinzufuegen/entfernen/kanal/test/liste` | Neue Videos und Beiträge (alle 10 Min.) und Livestreams (alle 2 Min.) melden, pro Konto eigener Kanal, eigene Rolle und eigener Text; bei Stream-Ende wird die Meldung auf „Stream beendet“ geändert |
| **Nur im Dashboard** | – | Reaktionsrollen (normal / nur eine / nur hinzufügen), Auto-Antworten, Starboard, geplante Nachrichten (einmalig/täglich/wöchentlich), Zähler-Kanäle, automatische Strafen ab X Verwarnungen, Statistiken |
| **Sonstiges** | `/ankuendigung`, `/sag`, `/userinfo`, `/serverinfo`, `/avatar`, `/ping`, `/hilfe` | |

## Dashboard

Das Web-Dashboard ist im Stil von Discord gebaut: links eine Server-Leiste, daneben die Bereiche, die Einstellungen als Karten. Es läuft automatisch mit, sobald der Bot gestartet ist: <http://localhost:3080>.

**Anmelden**

- **Mit Discord (empfohlen):** Du meldest dich mit deinem Discord-Konto an und siehst alle Server, auf denen du *Server verwalten* darfst.
  - Bei Servern mit Bot öffnet *Dashboard öffnen* die Einstellungen.
  - Bei Servern ohne Bot lädt *Bot einladen* ihn direkt dorthin ein. Der Server ist dabei schon vorausgewählt.
  - Der Bot prüft bei jedem Zugriff noch einmal selbst, ob du auf dem Server das Recht hast.
- **Mit Besitzer-Schlüssel:** `dashboard-oeffnen.bat` öffnet das Dashboard mit Zugriff auf alle Server des Bots. Der Schlüssel liegt in `data\dashboard.key`. Gib den Link mit `#key=…` nicht weiter.

**Discord-Anmeldung einrichten (einmalig)**

1. Öffne <https://discord.com/developers/applications>, wähle deine App und dann den Bereich **OAuth2**.
2. Unter **Redirects** *Add Redirect* klicken, `http://localhost:3080/auth/callback` eintragen und speichern.
3. Unter **Client Secret** auf *Reset Secret* klicken, den Wert kopieren und in die `.env` eintragen: `DISCORD_CLIENT_SECRET=…`. Das Secret ist geheim wie der Token.
4. Damit andere den Bot einladen dürfen, muss unter **Bot** der Schalter **Public Bot** an sein.
5. Bot neu starten. Auf der Anmeldeseite erscheint dann *Mit Discord anmelden*.

**Andere Leute über das Internet:** `localhost` funktioniert nur auf diesem PC. Damit Freunde das Dashboard nutzen können, gehören Bot und Dashboard auf einen Rechner, der dauerhaft läuft. Dazu kommt eine HTTPS-Adresse, z. B. per Cloudflare Tunnel oder Reverse-Proxy mit eigener Domain. Diese Adresse trägst du als `DASHBOARD_URL=https://…` in die `.env` und als Redirect `https://…/auth/callback` im Developer Portal ein. Das Dashboard selbst lauscht weiter nur lokal, der Tunnel bzw. Proxy leitet die Anfragen weiter.

**Bereiche**

| Gruppe | Bereiche |
|---|---|
| Übersicht | Übersicht, **Statistiken** (Mitgliederverlauf, Nachrichten pro Tag, Beitritte/Austritte, aktivste Zeiten als Heatmap, Top-Kanäle und -Mitglieder, beliebteste Befehle; 7/30/90 Tage, auch als Tabelle), Aktivitätsprotokoll |
| Schutz | Honeypot, Automod, Moderation (automatische Strafen ab X Verwarnungen, Verwarnungen verwalten) |
| Community | Begrüßung, Level-System mit Rangliste, Reaktionsrollen, Auto-Antworten & Tags, Starboard |
| Inhalte | Deal-Feed, **Social Media**, Nachricht senden, geplante Nachrichten, Gewinnspiele |
| Server | Logs & Tickets, Zähler-Kanäle |

Änderungen gelten sofort. Ungespeicherte Änderungen zeigt die Leiste unten, gespeichert wird mit *Änderungen speichern* oder Strg+S.

**Gespeicherte Daten:** Statistiken sind nur Zähler pro Tag, Nachrichteninhalte speichert der Bot nicht. Sie werden 120 Tage aufbewahrt und beginnen mit diesem Update.

**Sicherheit**

- Das Dashboard lauscht nur auf `127.0.0.1`.
- Sitzungen laufen über HttpOnly-Cookies, gespeichert wird nur ein Hash der Sitzung.
- Änderungen sind gegen CSRF geschützt (eigener Header und Prüfung der Herkunft).
- Eine Content-Security-Policy (CSP) erlaubt nur die Skripte und Styles der Seite selbst, per Hash.
- **Neuer Besitzer-Schlüssel:** `data\dashboard.key` löschen und den Bot neu starten.

**Weitere Einstellungen in `.env`**

- `DASHBOARD_PORT` wählt einen anderen Port.
- `DASHBOARD=aus` schaltet das Dashboard ab.
- Zeitzone, Shop-Region (Währung), Farbe/Fußzeile der Posts, abschaltbare Module und ein eigenes Bot-Profil (Spitzname, Avatar, Banner) stellt jeder Server im Dashboard unter „Anpassung“ ein. `STATS_TZ` ist nur noch der Rückfall.
- Optional in `.env`: `SUPPORT_URL` (Link zum Support-Server) und `TOPGG_TOKEN` (Serverzahl an top.gg melden; Eintragstexte in `branding/topgg.md`).

## Social Media

| Plattform | Was eintragen | Nötig |
|---|---|---|
| YouTube | Kanal-Link, @Handle oder UC…-ID | nichts (offizieller RSS-Feed) |
| Twitch | Name oder Link | nichts (öffentliche Kanalseite); genauer mit `TWITCH_CLIENT_ID`/`TWITCH_CLIENT_SECRET` |
| Kick | Name oder Link | `KICK_CLIENT_ID`/`KICK_CLIENT_SECRET` (kostenlose App auf kick.com) |
| Bluesky | name.bsky.social oder Profil-Link | nichts |
| Mastodon / Fediverse | @name@instanz.social | nichts |
| Reddit | r/subreddit oder u/nutzer | nichts (Reddit begrenzt Abrufe, „HTTP 429“ erledigt sich meist von selbst) |
| Steam-News | Store-Link oder App-ID | nichts |
| GitHub | besitzer/projekt | nichts (neue Releases) |
| RSS-Feed | Feed-Adresse | nichts – Blogs, News, Podcasts … |
| TikTok, Instagram, X, Threads | Feed-Adresse eines RSS-Dienstes (z. B. rss.app) – oder nur den Namen, wenn `RSSHUB_URL` auf ein eigenes RSSHub zeigt | Diese Plattformen bieten keinen offenen Feed und keine kostenlose API |

Beim Hinzufügen gilt alles Vorhandene als bekannt, gemeldet wird nur Neues. Mit *Test* (Dashboard) bzw. `/socials test` siehst du sofort, wie die Meldung aussieht. Feed-Adressen im lokalen Netz (localhost, 192.168.…) nimmt der Bot nicht an. Frühere YouTube-Einstellungen wurden automatisch übernommen.

## Datenquellen (alle ohne API-Schlüssel)

- **Epic Games Store** – offizielle Gratis-Spiele-Schnittstelle
- **Steam Store** – Angebote und Suche mit deutschen Preisen
- **GamerPower** – Gratis-Aktionen aller Plattformen
- **CheapShark** – Preise aus ~30 PC-Shops (in USD; im Shop gilt der Euro-Preis)

## Dauerbetrieb (Homeserver)

Der Bot läuft rund um die Uhr auf dem Proxmox-Homeserver, unabhängig vom PC:

| | |
|---|---|
| Container | Proxmox CT **103 „xxlcoll-bot“** (Debian 13, 2 Kerne, 2 GB RAM, startet beim Booten) |
| Adresse | `192.168.178.117` – Dashboard: <http://192.168.178.117:3080> (`dashboard-oeffnen.bat` öffnet es mit Schlüssel) |
| Bot | `/opt/xxlcoll-bot`, Dienst `xxlcoll-bot` (Benutzer `xxlcoll`, Neustart bei Absturz) |
| RSSHub | Docker-Container `rsshub` (nur `127.0.0.1:1200`) für TikTok, Instagram, Threads |
| Daten | `/opt/xxlcoll-bot/data/db.json` – **die gültige Datenbank liegt jetzt auf dem Server**, die Kopie im PC-Ordner ist veraltet |

- **Änderungen übertragen:** `server-aktualisieren.bat` (testet, kopiert den Code, registriert die Befehle, startet neu). `.env` und `data` werden dabei nicht überschrieben.
- **Logs ansehen:** `ssh -i %USERPROFILE%\.ssh\xxlcoll_bot root@192.168.178.117 journalctl -u xxlcoll-bot -f`
- **Neustart:** dasselbe mit `systemctl restart xxlcoll-bot`
- **Auf dem PC:** `start-bot.bat` startet nicht mehr (`BOT_HOST=xxlcoll-bot` in der `.env`), damit der Bot nicht doppelt läuft. Ausnahme: `node src\index.js --hier`.
- X (Twitter) über RSSHub braucht dort `TWITTER_AUTH_TOKEN` eines X-Kontos (Docker-Variable am Container `rsshub`).
- Sicherheitsupdates installiert der Container automatisch (unattended-upgrades). RSSHub holt sich jeden Montag gegen 4:30 Uhr die neueste Version; startet sie nicht, läuft die alte weiter.
- Sind die Deal-Quellen kurz nicht erreichbar (z. B. nächtliche Zwangstrennung), versucht der Bot es nach 3 Sekunden und nach 2 Minuten erneut, statt 30 Minuten zu warten.

## Tests

```
npm test          # offline: Dauer-Parser, Scam-Erkennung, Speicher, Befehle, Embeds, Dashboard (Prüfung, Sicherheit)
npm run test:live # online: alle Deal-Quellen + simulierter Feed-Durchlauf
```
