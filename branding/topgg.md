# top.gg – Texte zum Einfügen

Bot-Seite auf top.gg: Texte unten kopieren. top.gg erlaubt eine Sprache je Feld – Englisch als Hauptseite,
der deutsche Text kann z. B. unter „Deutsch“ ans Ende der langen Beschreibung.
Serverzahl: `TOPGG_TOKEN` in die Server-`.env` (top.gg → Bot bearbeiten → Webhooks/API → Token), dann meldet
`src/modules/topgg.js` sie alle 30 Minuten.

Links: Website https://xxlcoll-bot.xxlcoll.com · Dashboard https://dashboard.xxlcoll.com · Einladen: `npm run invite`

---

## English

### Short description (max. 140 characters)

```
Free games & deals from 14 stores, honeypot anti-spam, automod, levels, tickets, giveaways and social alerts. English & German.
```

### Long description (Markdown)

```markdown
# XXlcoll Bot

**The all-rounder for gaming communities** – free games, deals, protection and server management in one bot,
configured in a web dashboard that looks and feels like Discord.

## 🎮 Free games & deals
- Free games from **Epic Games, Steam, GOG, Ubisoft, EA, Battle.net, itch.io**, DRM-free stores and more – consoles and mobile optional
- Deals from **14 stores**, Steam sales in your currency, price check with all-time low (`/price`)
- **Deal feed**: posts new free games and deals automatically, no duplicates, role pings per platform,
  auto-publish in announcement channels, expired offers are greyed out
- **Wishlist**: get a DM when a Steam game drops in price or goes free

## 🛡️ Protection
- **Honeypot**: a bait channel – spam bots and hacked accounts that post there are removed automatically
- **Automod**: scam/phishing links, the same message in many channels, spam, mass mentions, invites, word filter, minimum account age
- **Raid protection**: detects join waves and can lock the server until the wave is over

## 🔨 Moderation & logs
Ban (also temporary), softban, kick, timeout, warnings with automatic actions, clear, slowmode, lock –
with role hierarchy checks, DMs and a mod log. Message log for deleted and edited messages.

## ⭐ Community
Levels and level roles, voice XP, reaction roles and role panels, verification (optional captcha), tickets with forms
and HTML transcripts, giveaways (with requirements and hidden game keys), suggestions with voting, looking-for-group,
reminders, starboard, auto responses and tags, scheduled messages, counter channels and server statistics.

## 📣 Social media alerts
YouTube, Twitch, Kick, TikTok, Instagram, X, Threads, Bluesky, Mastodon, Reddit, Steam news, GitHub and any RSS feed.

## ⚙️ Your server, your way
- **Web dashboard** with Discord login – every setting in one place
- **English & German**: `/language` sets the server language, private replies follow each member's Discord language
- Region and currency, time zone, embed color and footer, switch off modules you don't need,
  custom bot nickname and profile per server

## 🚀 Quick start
`/dealfeed free-channel` · `/honeypot create` · `/setup welcome` · `/help`

No admin permission needed – the bot only asks for the permissions it really uses.
```

### Tags (top.gg allows up to 10 – pick from its list)

Recommended set: **Gaming, Moderation, Utility, Leveling, Giveaway, Logging, Social, Web Dashboard**
(if top.gg offers them: also **Free Games**, **Anti-Spam**)

---

## Deutsch

### Kurzbeschreibung (max. 140 Zeichen)

```
Gratis-Spiele & Deals aus 14 Shops, Honeypot gegen Spam, Automod, Level, Tickets, Gewinnspiele, Social Alerts. Deutsch & Englisch.
```

### Lange Beschreibung (Markdown)

```markdown
# XXlcoll Bot

**Der Allrounder für Gaming-Server** – Gratis-Spiele, Deals, Schutz und Server-Verwaltung in einem Bot,
eingestellt im Web-Dashboard im Discord-Stil.

## 🎮 Gratis-Spiele & Rabatte
- Gratis-Spiele von **Epic Games, Steam, GOG, Ubisoft, EA, Battle.net, itch.io**, DRM-freien Shops u. a. – Konsolen und Mobile zuschaltbar
- Angebote aus **14 Shops**, Steam-Rabatte in deiner Währung, Preisvergleich mit Allzeit-Tiefstpreis (`/preis`)
- **Deal-Feed**: postet neue Gratis-Spiele und Rabatte automatisch, ohne Dubletten, mit Rollen-Ping je Plattform,
  veröffentlicht in Ankündigungskanälen automatisch, abgelaufene Aktionen werden grau markiert
- **Wunschliste**: DM, wenn ein Steam-Spiel im Preis fällt oder gratis ist

## 🛡️ Schutz
- **Honeypot**: ein Köder-Kanal – Spam-Bots und gehackte Accounts, die dort schreiben, fliegen automatisch
- **Automod**: Scam-/Phishing-Links, gleiche Nachricht in vielen Kanälen, Spam, Massen-Erwähnungen, Einladungen, Wortfilter, Mindest-Kontoalter
- **Raid-Schutz**: erkennt Beitrittswellen und kann den Server sperren, bis die Welle vorbei ist

## 🔨 Moderation & Logs
Bann (auch auf Zeit), Softban, Kick, Timeout, Verwarnungen mit automatischen Strafen, Clear, Slowmode, Lock –
mit Rollen-Hierarchie-Prüfung, DM und Mod-Log. Nachrichten-Log für gelöschte und bearbeitete Nachrichten.

## ⭐ Community
Level und Level-Rollen, Sprach-XP, Reaktionsrollen und Rollen-Panels, Verifizierung (optional mit Captcha), Tickets mit
Formular und HTML-Verlauf, Gewinnspiele (mit Bedingungen und verdeckten Spiele-Keys), Vorschläge mit Abstimmung,
Mitspielersuche, Erinnerungen, Starboard, Auto-Antworten und Tags, geplante Nachrichten, Zähler-Kanäle und Statistiken.

## 📣 Social-Media-Benachrichtigungen
YouTube, Twitch, Kick, TikTok, Instagram, X, Threads, Bluesky, Mastodon, Reddit, Steam-News, GitHub und beliebige RSS-Feeds.

## ⚙️ Dein Server, deine Regeln
- **Web-Dashboard** mit Discord-Anmeldung – alle Einstellungen an einem Ort
- **Deutsch & Englisch**: `/sprache` stellt die Server-Sprache ein, private Antworten kommen in der Discord-Sprache des Mitglieds
- Region und Währung, Zeitzone, eigene Embed-Farbe und Fußzeile, nicht benötigte Module abschalten,
  eigener Bot-Spitzname und eigenes Profil je Server

## 🚀 Schnellstart
`/dealfeed gratis-kanal` · `/honeypot erstellen` · `/setup willkommen` · `/hilfe`

Keine Administrator-Rechte nötig – der Bot fragt nur nach den Rechten, die er wirklich nutzt.
```

### Tags

Wie oben (top.gg-Tags sind englisch): **Gaming, Moderation, Utility, Leveling, Giveaway, Logging, Social, Web Dashboard**
