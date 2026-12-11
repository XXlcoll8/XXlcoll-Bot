// Erweiterungen, die sich selbst anmelden: jede Datei in src/features/ (außer index.js) exportiert ein Objekt
//   {
//     name: 'antinuke',                                   // Pflicht, eindeutig
//     commands:  { 'backup': 'protection' },              // Slash-Befehl → Modul (null = immer verfügbar), für lib/modules.js
//     settings:  { 'antinuke': 'antinuke' },              // Einstellungs-Befehle (bleiben auch abgeschaltet nutzbar)
//     components:{ 'appeal': 'moderation' },              // customId-Präfix → Modul (null = immer)
//     buttons:   { 'appeal': async (i, rest) => {} },     // Knöpfe/Auswahlmenüs mit customId „appeal:…“ (rest = Teile nach dem Präfix)
//     modals:    { 'appeal': async (i, rest) => {} },     // Formulare mit customId „appeal:…“
//     events:    { [Events.GuildAuditLogEntryCreate]: async (entry, guild) => {} },
//     start(client) {},                                    // nach ClientReady (Ticker usw. mit .unref())
//   }
// Befehle selbst liegen wie bisher in src/commands/*.js. Fehler einer Erweiterung brechen nie die anderen ab.
const fs = require('fs');
const path = require('path');
const { errInfo } = require('../lib/util');

let loaded = null;
function all() {
  if (loaded) return loaded;
  loaded = [];
  for (const f of fs.readdirSync(__dirname).filter((x) => x.endsWith('.js') && x !== 'index.js').sort()) {
    const mod = require(path.join(__dirname, f));
    if (!mod?.name) throw new Error(`[features] ${f} exportiert keinen name`);
    if (loaded.some((x) => x.name === mod.name)) throw new Error(`[features] Name ${mod.name} doppelt (${f})`);
    loaded.push(mod);
  }
  return loaded;
}

/** Zusammengeführte Zuordnungen für lib/modules.js. */
function mappings() {
  const out = { commands: {}, settings: {}, components: {} };
  for (const f of all()) for (const k of Object.keys(out)) Object.assign(out[k], f[k] ?? {});
  return out;
}

/** Alle Ereignisse an die Erweiterungen hängen und start() aufrufen (einmal nach ClientReady). */
function start(client) {
  const byEvent = new Map();
  for (const f of all()) {
    for (const [ev, fn] of Object.entries(f.events ?? {})) {
      if (!byEvent.has(ev)) byEvent.set(ev, []);
      byEvent.get(ev).push([f.name, fn]);
    }
  }
  for (const [ev, list] of byEvent) {
    client.on(ev, (...args) => {
      for (const [name, fn] of list) {
        Promise.resolve().then(() => fn(...args, client)).catch((err) => console.error(`[feature ${name}] ${ev}:`, errInfo(err)));
      }
    });
  }
  for (const f of all()) {
    try { f.start?.(client); } catch (err) { console.error(`[feature ${f.name}] start:`, errInfo(err)); }
  }
}

/** Knopf/Formular an eine Erweiterung geben. true = behandelt. */
async function handleComponent(i) {
  if (!i.customId) return false;
  const [prefix, ...rest] = i.customId.split(':');
  const kind = i.isModalSubmit() ? 'modals' : (i.isButton() || i.isAnySelectMenu?.()) ? 'buttons' : null;
  if (!kind) return false;
  for (const f of all()) {
    const fn = f[kind]?.[prefix];
    if (fn) { await fn(i, rest); return true; }
  }
  return false;
}

module.exports = { all, mappings, start, handleComponent };
