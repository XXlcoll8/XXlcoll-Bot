# Anpassbarkeit je Server – gemeinsame Regeln (09.12.2026)

Gilt zusätzlich zu `docs/i18n-regeln.md` und AGENTS.md (Sicherheit!). Alle Texte zweisprachig über `src/locales` (en + de, gleiche Schlüssel).

## Neue Einstellungen (store.js GUILD_DEFAULTS, schon angelegt)
- `general.region` – Shop-Region (`lib/guildprefs.js` REGIONS: us gb ca au de at ch fr es it nl pl br tr in). Bestehende Server: `de`; neue: aus `preferredLocale`.
- `general.timezone` – IANA-Zeitzone. Bestehende: Europe/Berlin; neue: aus der Region.
- `general.color` – eigene Embed-Farbe (Integer 0xRRGGBB) oder null.
- `general.footer` – eigene Fußzeile (≤ 200 Zeichen) oder null.
- `general.disabled` – Liste abgeschalteter Module (guildprefs.MODULES: deals moderation protection welcome leveling roles tickets giveaways community starboard socials voice counters scheduler autoresponder).
- `general.onboarded` – Begrüßung nach dem Einladen schon gesendet.
- `deals.style` – `{ image: 'large'|'thumbnail'|'none', showRating, showEnd, showOriginal, buttons }` (Booleans, Standard true).
- `welcome.card` – `{ enabled, title, imageUrl }`; title null = Standardtext, imageUrl null = Server-Banner (falls vorhanden). Nur https-Bild-URLs.
- `appearance` – `{ nick, bio, avatar: bool, banner: bool, updatedAt }` = zuletzt gesetztes Bot-Profil auf dem Server.

## Helfer (src/lib/guildprefs.js)
`region(g)` → `{ cc, country, currency, tz }`, `regionKey(g)`, `timezone(g)`, `validTimezone(tz)`, `color(g, fallback)`, `footer(g)`,
`enabled(g, modul)`, `postColor(g, wunschfarbe)` (eigene Farbe ersetzt alles außer ok/warn/danger), `applyFooter(embed, g)` (zuletzt aufrufen,
hängt die eigene Fußzeile an eine vorhandene an), `postEmbed(g, farbe)`, `defaultsFromLocale(locale)`.

## Verhalten
- **Öffentliche Posts** des Bots (Deals, Social Media, Begrüßung, Level-Up, Gewinnspiele, Ticket-Panels, Rollen-Panels, Reaktionsrollen, Starboard, Vorschläge, LFG, Ankündigungen, geplante Nachrichten): Farbe über `postColor`, eigene Fußzeile über `applyFooter`. Private Antworten und Mod-Log behalten die Standardfarben.
- **Abgeschaltetes Modul**: Hintergrundarbeit des Moduls läuft für diesen Server nicht (kein Feed, keine XP, keine Begrüßung …), Befehle antworten privat mit einem Hinweis (zentral in index.js). Buttons alter Nachrichten antworten ebenso.
- **Region**: Steam `cc`, Epic `country`/`allowCountries`, Währung bei der Anzeige. CheapShark bleibt USD (so beschriften).
- **Zeitzone**: Statistik-Tage, geplante Nachrichten, angezeigte Uhrzeiten (Transkripte, Erinnerungs-Liste) in `timezone(g)`. Discord-Zeitstempel `<t:…>` zeigt jeder ohnehin lokal.
- **Bot-Profil** (`src/lib/appearance.js`, Bereich B): `apply(guild, { nick, bio, avatar, banner })` – avatar/banner als data-URI (png/jpeg/gif/webp, ≤ 2 MB) oder null = zurücksetzen, undefined = unverändert; nick ≤ 32, bio ≤ 190. Über `guild.members.editMe`. Speichert in `appearance`.

## Dateien je Bereich (nur die eigenen anfassen)
- **A Deals/Social**: src/lib/deals/*, src/modules/dealfeed.js, src/commands/deals.js, src/modules/socials.js, src/commands/socials.js, src/lib/socials/*, src/modules/wishlist.js, src/commands/wishlist.js; Sprachdateien deals/socials/wishlist.json.
- **B Kern**: src/index.js, src/lib/time.js, src/lib/appearance.js (neu), src/lib/modules.js (neu), src/modules/{stats,scheduler,ownernotify,onboarding(neu),topgg(neu),automod,honeypot,antiraid,messagelog}.js, src/commands/feedback.js (neu), branding/topgg.md (neu), .env.example; Sprachdatei extras.json (neu).
- **C Community/Server**: src/commands/{server,info,community,gemeinschaft}.js, src/modules/{welcome,leveling,giveaways,tickets,roles,reactionroles,starboard,suggestions,lfg,reminders,voice,counters,autoresponder}.js; Sprachdateien server/info/community.json.
- **D Dashboard**: src/dashboard/{server,schema}.js, src/dashboard/index.html; Sprachdateien dashboard/dashboard-api.json.
- Nicht anfassen: src/lib/store.js, src/lib/guildprefs.js, src/lib/i18n.js, src/lib/util.js, test/*.js (Fehlschläge melden; der Koordinator passt Tests an). Neue Tests schreiben: in eine eigene Datei `test/<bereich>-prefs.js` exportfrei mit derselben `test()`-Mini-Struktur wie test/i18n.js – der Koordinator hängt sie an `npm test`.
