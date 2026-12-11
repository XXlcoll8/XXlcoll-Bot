# Mehrsprachigkeit – Regeln für alle Bereiche

Ziel: Der Bot ist vollständig auf Englisch **und** Deutsch nutzbar; weitere Sprachen kommen später nur über neue Dateien.
Grundsprache (Fallback, Befehlsnamen) ist **Englisch**.

## Werkzeuge (src/lib/i18n.js)
- `t(lang, 'ns.key', vars)` – Text holen; `{name}` wird aus vars ersetzt, unbekannte Platzhalter bleiben stehen. Fehlt der Text in `lang`, kommt Englisch, sonst der Schlüssel selbst.
- `T(lang)` – gebundene Kurzform: `const tt = T(lang); tt('ns.key', { x })`.
- Pluralformen: Wert als `{ "one": "1 item", "other": "{count} items" }` und `vars.count`.
- `i18n.userLang(i)` – Sprache für **private** Antworten einer Interaktion (Discord-Sprache des Nutzers, sonst Server-Sprache).
- `i18n.guildLang(guildOrId)` – Sprache des Servers (Einstellung `general.language`).
- `i18n.template(wert, lang, 'defaults.x.y')` – Vorlage oder, wenn leer/null, der Standardtext der Sprache.
- `i18n.fromLocale(locale)`, `i18n.LANGS`, `i18n.LANG_NAMES`, `i18n.DEFAULT_LANG` ('en').

## Welche Sprache wofür
- **Private/ephemere Antworten** (ok/fail/reply, deferReply ephemeral, Autocomplete-Texte) → `userLang(i)`.
- **Alles, was andere sehen** (öffentliche Posts und Embeds, Button-Beschriftungen auf öffentlichen Nachrichten, Mod-Log, `store.addEvent`-Titel, Begrüßung, Level-Up, Tickets, Gewinnspiele, DMs, die ein Server-Ereignis auslöst wie Bann-DM) → `guildLang(guild)`.
- **DMs, die ein Nutzer mit seinem Befehl selbst bestellt** (Erinnerung, Wunschliste) → Sprache beim Anlegen am Datensatz merken (`lang`), Rückfall `guildLang`/`DEFAULT_LANG`.
- Konsolen-Logs (`console.log/error`) und Code-Kommentare bleiben deutsch.

## Sprachdateien
- `src/locales/en/<bereich>.json` und `src/locales/de/<bereich>.json`. Alle Dateien einer Sprache werden zusammengeführt; derselbe Endschlüssel in zwei Dateien = Startfehler.
- Jeder Bereich hat **eigene** Dateien und eigene Namensräume (oberste Schlüssel). Fremde Dateien nicht anfassen.
- en und de haben **dieselben Schlüssel** – Ausnahme: der Abschnitt `commands` steht nur in den nicht-englischen Dateien.
- Deutsch = die bisherigen Texte (Wortlaut beibehalten). Englisch = natürliches, knappes Englisch (wie Discord selbst formuliert).
- Gültiges JSON prüfen: `node -e "JSON.parse(require('fs').readFileSync('src/locales/de/x.json','utf8'))"`.

## Slash-Befehle
- Im Builder steht alles **englisch** (Name, Beschreibung, Optionen, Auswahlnamen). Keine `setNameLocalizations`/`setDescriptionLocalizations` mehr im Code.
- Deutsch in `src/locales/de/<bereich>.json` unter `commands.<englischerName>`:
  ```json
  { "commands": { "free": { "name": "gratis", "description": "…",
      "options": { "platform": { "name": "plattform", "description": "…", "choices": { "epic": "Epic Games" } },
                   "<subcommand>": { "name": "…", "description": "…", "options": { … } } } } } }
  ```
  `deploy-commands.js` setzt das per `localizeCommand()` ein. Deutsche Namen = die bisherigen Namen (deutsche Nutzer behalten `/gratis` usw.).
- Im Code Optionen/Unterbefehle immer über den **englischen** Namen lesen (`getString('platform')`, `getSubcommand() === 'free-channel'`). Choice-**Werte** nie ändern (stehen in gespeicherten Daten).
- Namen `^[-_a-z0-9]{1,32}$` (auch die deutschen), Beschreibungen ≤ 100 Zeichen, Geschwister-Namen eindeutig. Befehlsnamen sind global eindeutig – `language` ist vergeben.
- Texte, die einen Befehl nennen („nutze /dealfeed jetzt“), stehen je Sprache mit dem Befehlsnamen dieser Sprache in der Sprachdatei.

## Geänderte gemeinsame Helfer (lang ist jeweils der letzte Parameter, Standard 'en')
`checkHierarchy(mod, target, me, _unbenutzt, lang)`, `channelProblem(member, ch, perms, lang)`, `formatDuration(ms, lang)`, `money(betrag, währung, lang)`,
`rolepolicy.grantProblem(role, actor, lang)`, `rolepolicy.pingProblem(role, actor, ch, lang)`, `permissions.permName(flag, lang)`, `permissions.missingPermissions(me, lang)`.
Texte dazu: `src/locales/*/core.json` (Namensräume `core`, `perms`, `rolepolicy`, `defaults`, `language`).

## Neue Einstellungen
- `general.language` ('en'|'de', neue Server aus `preferredLocale`, Bestand: alte Deal-Sprache bzw. 'de'). Befehl `/language` (de: `/sprache`). `deals.language` gibt es nicht mehr.
- `welcome.message`, `welcome.leaveMessage`, `leveling.message`, `socials.postMessage`, `socials.liveMessage` sind standardmäßig `null` → `i18n.template(cfg.welcome.message, lang, 'defaults.welcome.message')` usw.

## Nicht ändern
customIds, gespeicherte Datenformate, Choice-Werte, Sicherheitsprüfungen (siehe AGENTS.md „Sicherheit“), Konsolen-Logs. Kein Deploy, kein SSH, kein Git.
Große Dateien per Write/Edit statt Bash-Heredoc. Tests: `npm test` (run.js, security.js, i18n.js); Testserver sind auf Deutsch gestellt (`fakeGuild()` in security.js).
