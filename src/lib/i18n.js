// Mehrsprachigkeit: Texte liegen in src/locales/<sprache>/*.json (alle Dateien einer Sprache werden zusammengeführt).
// Neue Sprache = neuer Ordner mit denselben Schlüsseln + Eintrag in DISCORD_LOCALES. Kein Code nötig.
//
//   t(lang, 'ns.key', { name: 'x' })   → Text mit {name} ersetzt; fehlt er in lang, dann Englisch, dann der Schlüssel.
//   Pluralformen: Wert als Objekt { "one": "…", "other": "…" } + vars.count.
//   Platzhalter, die nicht in vars stehen (z. B. {user} in Vorlagen), bleiben stehen.
const fs = require('fs');
const path = require('path');

const DIR = path.join(__dirname, '..', 'locales');
const DEFAULT_LANG = 'en';
/** Discord-Locale-Codes je Sprache (für Befehlsnamen). Englisch ist die Grundsprache der Befehle. */
const DISCORD_LOCALES = { de: ['de'], en: ['en-US', 'en-GB'] };
const LANG_NAMES = { en: 'English', de: 'Deutsch' };

function isPlain(v) { return v && typeof v === 'object' && !Array.isArray(v); }
function merge(into, from, file, trail = '') {
  for (const [k, v] of Object.entries(from)) {
    const key = trail ? `${trail}.${k}` : k;
    if (isPlain(v) && isPlain(into[k])) merge(into[k], v, file, key);
    else if (k in into) throw new Error(`[i18n] Schlüssel ${key} doppelt (${file})`);
    else into[k] = v;
  }
}

function loadAll() {
  const out = {};
  if (!fs.existsSync(DIR)) return out;
  for (const lang of fs.readdirSync(DIR)) {
    const dir = path.join(DIR, lang);
    if (!fs.statSync(dir).isDirectory()) continue;
    out[lang] = {};
    for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.json')).sort()) {
      merge(out[lang], JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')), `${lang}/${f}`);
    }
  }
  return out;
}

const dicts = loadAll();
const LANGS = Object.keys(dicts).sort((a, b) => (a === DEFAULT_LANG ? -1 : b === DEFAULT_LANG ? 1 : a.localeCompare(b)));

function lookup(dict, key) {
  let v = dict;
  for (const part of key.split('.')) {
    if (!isPlain(v) || !Object.hasOwn(v, part)) return undefined;
    v = v[part];
  }
  return v;
}

const pluralRules = new Map();
function pluralForm(lang, n) {
  if (!pluralRules.has(lang)) pluralRules.set(lang, new Intl.PluralRules(lang));
  return pluralRules.get(lang).select(Number(n) || 0);
}

function normLang(lang) { return Object.hasOwn(dicts, lang) ? lang : DEFAULT_LANG; }

/** Text holen. Fehlt der Schlüssel ganz, kommt der Schlüssel selbst zurück (fällt im Test auf). */
function t(lang, key, vars = {}) {
  lang = normLang(lang);
  let v = lookup(dicts[lang], key) ?? lookup(dicts[DEFAULT_LANG], key);
  if (v === undefined) return key;
  if (isPlain(v) && ('other' in v || 'one' in v)) v = v[pluralForm(lang, vars.count)] ?? v.other ?? v.one;
  if (typeof v !== 'string') return v;
  return v.replace(/\{(\w+)\}/g, (m, k) => (Object.hasOwn(vars, k) && vars[k] !== undefined && vars[k] !== null ? String(vars[k]) : m));
}

/** Gibt es den Schlüssel (in der Sprache oder auf Englisch)? */
function has(lang, key) { return lookup(dicts[normLang(lang)], key) !== undefined || lookup(dicts[DEFAULT_LANG], key) !== undefined; }

/** Gebundene Kurzform: const tt = T(lang); tt('ns.key', vars) */
const T = (lang) => (key, vars) => t(lang, key, vars);

/** Sprache aus einem Discord-Locale ('de', 'en-US', 'fr' …); null, wenn keine passende Übersetzung existiert. */
function fromLocale(locale) {
  const l = String(locale ?? '').toLowerCase();
  return LANGS.find((x) => l === x || l.startsWith(x + '-')) ?? null;
}

/** Sprache eines Servers (Einstellung general.language). */
function guildLang(guildOrId) {
  const id = typeof guildOrId === 'string' ? guildOrId : guildOrId?.id;
  if (!id) return DEFAULT_LANG;
  return normLang(require('./store').guild(id).general?.language);
}

/**
 * Sprache für eine Interaktion: private Antworten in der Sprache des Discord-Clients des Nutzers, sonst Server-Sprache.
 * Für Nachrichten, die öffentlich im Kanal landen, stattdessen guildLang(i.guild) nehmen.
 */
function userLang(i) {
  return fromLocale(i?.locale) ?? (i?.guild ? guildLang(i.guild) : DEFAULT_LANG);
}

/** Vorlagen mit Standardtext je Sprache (null/leer in der Einstellung = Standardtext der Server-Sprache). */
function template(value, lang, key) {
  return typeof value === 'string' && value.trim() ? value : t(lang, key);
}

/* ---------- Slash-Befehle: Übersetzungen aus commands.<name> in das Befehls-JSON einsetzen ---------- */

function applyLoc(node, entry, lang) {
  if (!isPlain(entry)) return;
  for (const loc of DISCORD_LOCALES[lang] ?? [lang]) {
    if (typeof entry.name === 'string') (node.name_localizations ??= {})[loc] = entry.name;
    if (typeof entry.description === 'string' && 'description' in node && node.description !== '') (node.description_localizations ??= {})[loc] = entry.description;
  }
  for (const opt of node.options ?? []) applyLoc(opt, entry.options?.[opt.name], lang);
  for (const ch of node.choices ?? []) {
    const name = entry.choices?.[String(ch.value)];
    if (typeof name === 'string') for (const loc of DISCORD_LOCALES[lang] ?? [lang]) (ch.name_localizations ??= {})[loc] = name;
  }
}

/** Befehls-JSON (data.toJSON()) mit allen Übersetzungen außer der Grundsprache Englisch. */
function localizeCommand(json) {
  const out = structuredClone(json);
  for (const lang of LANGS) {
    if (lang === DEFAULT_LANG) continue;
    applyLoc(out, dicts[lang]?.commands?.[json.name], lang);
  }
  return out;
}

module.exports = {
  t, T, has, LANGS, DEFAULT_LANG, LANG_NAMES, DISCORD_LOCALES, fromLocale, guildLang, userLang, template, localizeCommand,
  _dicts: dicts, _lookup: lookup,
};
