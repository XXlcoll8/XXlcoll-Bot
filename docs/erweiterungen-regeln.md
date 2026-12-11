# Erweiterungen (src/features) – Regeln für parallele Arbeit (09.12.2026)

Zusätzlich gelten `docs/i18n-regeln.md`, `docs/anpassung-regeln.md` und AGENTS.md (Abschnitt **Sicherheit** – nichts davon aufweichen).

## Bauweise
- Neue Funktionen als Datei in `src/features/<name>.js` (Format oben in `src/features/index.js`): Ereignisse, Knöpfe/Formulare (customId-Präfix), `start(client)` für Ticker (`setInterval(...).unref()`), Zuordnung Befehl/Präfix → Modul. **index.js nicht anfassen.**
- Slash-Befehle wie bisher in `src/commands/<datei>.js` (englische Grundnamen, deutsche Namen in `src/locales/de/<bereich>.json` unter `commands`). Jeder neue Befehl und jedes neue customId-Präfix muss in `commands`/`settings`/`components` der Erweiterung stehen (Test prüft das).
- In Erweiterungen `lib/modules.js` nicht auf oberster Ebene `require`n (Kreis-Import) – nur innerhalb von Funktionen.
- Einstellungen stehen schon in `store.js` GUILD_DEFAULTS (antinuke, quarantine, stickyRoles, nativeAutomod, phishing, backups, invites, cases, appeals, modmail, sticky, autothread, autopublish, birthdays, dashboardAccess). Form nicht ändern; fehlt etwas, im Bericht melden (Koordinator ergänzt).
- Daten je Server über `store.area('<name>', guildId)` (Bereiche schon in PER_GUILD: cases, quarantined, stickyMembers, invites, tempRoles, birthdays, modmail, appeals, antinuke). Danach `store.save()`. Server-Backups als Dateien unter `path.join(store.DATA_DIR, 'backups', guildId)` (Modus 600; werden beim Datenlöschen nach 30 Tagen mit entfernt).
- Module (guildprefs.MODULES): antinuke, protection, moderation, modmail, invites, birthdays, utility usw. Hintergrundarbeit prüft `guildprefs.enabled(guild, '<modul>')`.
- Bot-Rechte: neu „Webhooks verwalten“ (ManageWebhooks). Vor jeder Aktion prüfen, ob der Bot das Recht hat; fehlt es, freundlich melden statt 403-Flut (`util.botCanSend` usw.).
- Texte: eigene Sprachdateien je Bereich (siehe unten), en + de mit identischen Schlüsseln, Namensräume nicht mit bestehenden kollidieren lassen. Labels neuer Module stehen schon in `extras.json` (`modules.labels.*`).
- Öffentliche Posts mit `guildprefs.postColor` + `applyFooter`; Server-Sprache `i18n.guildLang`, private Antworten `i18n.userLang`.
- Alles, was der Bot im Auftrag tut, an den Rechten des Auslösers messen (AGENTS.md Sicherheit: `channelProblem`, `checkHierarchy`, `rolepolicy.grantProblem`/`grantable`, `pingProblem`). Keine gefährlichen Rollen automatisch vergeben.
- Tests: eigene Datei `test/<bereich>-features.js` (Mini-`test()` wie in test/i18n.js, `process.env.DATA_DIR` vor dem ersten require auf ein Temp-Verzeichnis). Bestehende Testdateien nicht ändern – Fehlschläge melden.
- Kein Deploy, kein SSH, kein Git, kein Developer Portal. Große Dateien per Write/Edit, keine Bash-Heredocs.

## Bereiche (nur eigene Dateien anfassen)
1. **Schutz** – src/features/{antinuke,quarantine,stickyroles,nativeautomod,phishing}.js, src/commands/schutz.js, src/modules/{automod,honeypot}.js, src/lib/punish.js, src/lib/warnactions.js; Sprachdateien `security-core.json`.
2. **Sicherung & Prüfung** – src/features/{backup,securitycheck,invites,advisories}.js, neue src/commands/security.js; Sprachdateien `security-tools.json`.
3. **Moderation** – src/features/{cases,appeals,modmail}.js, src/commands/moderation.js, src/lib/log.js, neue src/commands/modmail.js; Sprachdateien `moderation-extra.json`.
4. **Werkzeuge** – src/features/{sticky,temproles,autothread,autopublish,birthdays}.js, neue src/commands/utility.js; Sprachdateien `utility.json`.
5. **Deals** – src/lib/deals/*, src/modules/dealfeed.js, src/commands/deals.js; Sprachdateien deals.json.
6. **Dashboard** (danach) – src/dashboard/*, dashboard*.json.
