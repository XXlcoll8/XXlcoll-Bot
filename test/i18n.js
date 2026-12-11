// Prüft die Sprachdateien (src/locales) und die Übersetzung der Slash-Befehle: node test/i18n.js
const assert = require('assert/strict');
const fs = require('fs');
const path = require('path');
const os = require('os');

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'xxlcoll-bot-i18n-'));

let passed = 0, failed = 0;
function test(name, fn) {
  try { fn(); passed++; console.log('  ✓', name); } catch (err) { failed++; console.log('  ✗', name, '\n    ', err.message.split('\n').slice(0, 25).join('\n     ')); }
}

const i18n = require('../src/lib/i18n');
const store = require('../src/lib/store');
const { loadCommands } = require('../src/commands');
const SRC = path.join(__dirname, '..', 'src');

/** Alle Blatt-Schlüssel eines Wörterbuchs (Pluralobjekte {one, other} zählen als ein Blatt). */
function leaves(obj, prefix = '', out = new Map()) {
  for (const [k, v] of Object.entries(obj)) {
    const key = prefix ? `${prefix}.${k}` : k;
    const plural = v && typeof v === 'object' && !Array.isArray(v) && Object.keys(v).every((x) => ['zero', 'one', 'two', 'few', 'many', 'other'].includes(x));
    if (v && typeof v === 'object' && !Array.isArray(v) && !plural) leaves(v, key, out);
    else out.set(key, v);
  }
  return out;
}
const placeholders = (v) => new Set(JSON.stringify(v).match(/\{(\w+)\}/g) ?? []);

console.log('Sprachdateien');
const dicts = i18n._dicts;
test('Sprachen vorhanden: en + de', () => { assert.ok(i18n.LANGS.includes('en')); assert.ok(i18n.LANGS.includes('de')); assert.equal(i18n.LANGS[0], 'en'); });

for (const lang of i18n.LANGS.filter((l) => l !== 'en')) {
  test(`${lang}: dieselben Schlüssel wie en (ohne commands)`, () => {
    const en = leaves({ ...dicts.en, commands: undefined });
    const other = leaves({ ...dicts[lang], commands: undefined });
    en.delete('commands'); other.delete('commands');
    const missing = [...en.keys()].filter((k) => !other.has(k));
    const extra = [...other.keys()].filter((k) => !en.has(k));
    assert.ok(!missing.length && !extra.length, `fehlt in ${lang}: ${missing.slice(0, 30).join(', ') || '–'}\nnur in ${lang}: ${extra.slice(0, 30).join(', ') || '–'}`);
  });
  test(`${lang}: Platzhalter wie in en`, () => {
    const en = leaves(dicts.en);
    const bad = [];
    for (const [k, v] of leaves(dicts[lang])) {
      if (k.startsWith('commands.') || !en.has(k)) continue;
      const a = placeholders(en.get(k)), b = placeholders(v);
      if ([...a].some((p) => !b.has(p) && p !== '{count}') || [...b].some((p) => !a.has(p))) bad.push(`${k}: en ${[...a]} / ${lang} ${[...b]}`);
    }
    assert.ok(!bad.length, bad.slice(0, 20).join('\n'));
  });
}
test('keine leeren Texte', () => {
  const empty = [];
  for (const lang of i18n.LANGS) for (const [k, v] of leaves(dicts[lang])) if (v === '' || v === null) empty.push(`${lang}:${k}`);
  assert.ok(!empty.length, empty.slice(0, 20).join(', '));
});
test('Englisch hat keine deutschen Umlaute (Hinweis auf vergessene Übersetzung)', () => {
  const hits = [...leaves(dicts.en)].filter(([k, v]) => typeof v === 'string' && /[äöüÄÖÜß]/.test(v) && !k.startsWith('commands.')).map(([k]) => k);
  assert.ok(!hits.length, hits.slice(0, 30).join(', '));
});

console.log('Verwendete Schlüssel');
function walk(dir, out = []) {
  for (const f of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, f.name);
    if (f.isDirectory()) { if (f.name !== 'locales') walk(p, out); } else if (f.name.endsWith('.js')) out.push(p);
  }
  return out;
}
const namespaces = new Set(Object.keys(dicts.en));
test('jeder Schlüssel im Code existiert auf Englisch', () => {
  const missing = [];
  for (const file of walk(SRC)) {
    const code = fs.readFileSync(file, 'utf8');
    for (const m of code.matchAll(/['"`]([a-zA-Z][\w-]*(?:\.[\w-]+)+)['"`]/g)) {
      const key = m[1];
      if (!namespaces.has(key.split('.')[0]) || key.endsWith('.')) continue;
      if (/\.(js|json|html|css|com|de|net|org|io|gg|tv|png|svg|webp|jpg|key)$/.test(key)) continue;
      if (i18n._lookup(store.GUILD_DEFAULTS, key) !== undefined) continue;   // Einstellungspfad wie 'leveling.message', kein Textschlüssel
      if (i18n._lookup(dicts.en, key) === undefined) missing.push(`${path.relative(SRC, file)}: ${key}`);
    }
  }
  assert.ok(!missing.length, missing.slice(0, 40).join('\n'));
});
test('Dashboard: jeder t()-Schlüssel in index.html existiert', () => {
  const html = fs.readFileSync(path.join(SRC, 'dashboard', 'index.html'), 'utf8');
  const keys = new Set([...html.matchAll(/\bt\(\s*['"]([\w.-]+)['"]/g)].map((m) => m[1]).concat([...html.matchAll(/data-i18n(?:-[a-z]+)?="([\w.-]+)"/g)].map((m) => m[1])));
  if (!dicts.en.dashboard) return;   // Oberfläche noch nicht umgestellt
  const missing = [...keys].filter((k) => i18n._lookup(dicts.en.dashboard, k) === undefined && i18n._lookup(dicts.en, k) === undefined);
  assert.ok(!missing.length, missing.slice(0, 40).join(', '));
});

console.log('Slash-Befehle');
const cmds = loadCommands();
const NAME = /^[-_\p{L}\p{N}]{1,32}$/u;
test('Grundsprache Englisch: Namen/Beschreibungen gültig, keine Umlaute', () => {
  const bad = [];
  const visit = (n, trail) => {
    if (!/^[-_a-z0-9]{1,32}$/.test(n.name)) bad.push(`${trail}: Name ${n.name}`);
    if (n.description !== undefined && (n.description.length > 100 || /[äöüÄÖÜß]/.test(n.description))) bad.push(`${trail}: Beschreibung „${n.description}“`);
    for (const c of n.choices ?? []) if (/[äöüÄÖÜß]/.test(c.name)) bad.push(`${trail}: Auswahl „${c.name}“`);
    for (const o of n.options ?? []) visit(o, `${trail} ${o.name}`);
  };
  for (const c of cmds.values()) visit(c.data.toJSON(), '/' + c.data.name);
  assert.ok(!bad.length, bad.slice(0, 30).join('\n'));
});
for (const lang of i18n.LANGS.filter((l) => l !== 'en')) {
  const loc = i18n.DISCORD_LOCALES[lang][0];
  test(`${lang}: jeder Befehl, jede Option und jeder Unterbefehl übersetzt, Namen gültig und eindeutig`, () => {
    const bad = [];
    const visit = (n, trail, siblings) => {
      const name = n.name_localizations?.[loc];
      if (!name) bad.push(`${trail}: kein Name`);
      else {
        if (!/^[-_a-z0-9äöüß]{1,32}$/.test(name) || !NAME.test(name) || name !== name.toLowerCase()) bad.push(`${trail}: Name „${name}“ ungültig`);
        if (siblings.has(name)) bad.push(`${trail}: Name „${name}“ doppelt`);
        siblings.add(name);
      }
      if (n.description !== undefined && n.description !== '') {
        const d = n.description_localizations?.[loc];
        if (!d) bad.push(`${trail}: keine Beschreibung`); else if (d.length > 100) bad.push(`${trail}: Beschreibung > 100`);
      }
      for (const c of n.choices ?? []) if (!c.name_localizations?.[loc] && /[a-z]{3}/i.test(c.name) && c.name !== c.value) bad.push(`${trail}: Auswahl ${c.value} ohne Übersetzung`);
      const kids = new Set();
      for (const o of n.options ?? []) visit(o, `${trail} ${o.name}`, kids);
    };
    const top = new Set();
    for (const c of cmds.values()) visit(i18n.localizeCommand(c.data.toJSON()), '/' + c.data.name, top);
    assert.ok(!bad.length, bad.slice(0, 40).join('\n'));
  });
  test(`${lang}: keine Übersetzungen für Befehle, die es nicht gibt`, () => {
    const stale = [];
    const check = (entry, node, trail) => {
      for (const [k, v] of Object.entries(entry.options ?? {})) {
        const o = (node.options ?? []).find((x) => x.name === k);
        if (!o) stale.push(`${trail} ${k}`); else check(v, o, `${trail} ${k}`);
      }
    };
    for (const [name, entry] of Object.entries(dicts[lang].commands ?? {})) {
      const c = cmds.get(name);
      if (!c) stale.push('/' + name); else check(entry, c.data.toJSON(), '/' + name);
    }
    assert.ok(!stale.length, stale.join(', '));
  });
}

console.log('Funktionen');
test('t(): Platzhalter, Rückfall auf Englisch, Plural, unbekannter Schlüssel', () => {
  assert.equal(i18n.t('de', 'language.current', { name: 'Deutsch' }), '🌐 Die Bot-Sprache auf diesem Server ist **Deutsch**.');
  assert.equal(i18n.t('xx', 'language.choice'), 'Language');
  assert.equal(i18n.t('de', 'gibt.es.nicht'), 'gibt.es.nicht');
  assert.equal(i18n.t('en', 'defaults.welcome.message'), 'Welcome {user} to **{server}**! You are member #{count}. 🎮');   // fremde Platzhalter bleiben
  assert.equal(i18n.template('', 'de', 'defaults.leveling.message'), '🎉 {user} ist jetzt **Level {level}**!');
  assert.equal(i18n.template('eigen', 'de', 'defaults.leveling.message'), 'eigen');
});
test('Sprache aus Discord-Locale', () => {
  assert.equal(i18n.fromLocale('de'), 'de');
  assert.equal(i18n.fromLocale('en-US'), 'en');
  assert.equal(i18n.fromLocale('fr'), null);
  assert.equal(i18n.userLang({ locale: 'de', guild: null }), 'de');
  assert.equal(i18n.userLang({ locale: 'fr', guild: null }), 'en');
});
test('Umstellung bestehender Server: Deal-Sprache wird Server-Sprache, alte deutsche Standardtexte → Standard', () => {
  const base = () => store._deepMerge(store.GUILD_DEFAULTS, {});
  const a = { ...base(), upgrades: ['deals-more'] };
  a.deals = { ...a.deals, language: 'en' };
  a.welcome = { ...a.welcome, message: 'Willkommen {user} auf **{server}**! Du bist Mitglied Nr. {count}. 🎮', leaveMessage: 'Tschüss {name}' };
  store._migrate(a);
  assert.equal(a.general.language, 'en');
  assert.equal('language' in a.deals, false);
  assert.equal(a.welcome.message, null);
  assert.equal(a.welcome.leaveMessage, 'Tschüss {name}');
  const b = { ...base(), upgrades: ['deals-more'] };
  b.deals = { ...b.deals, language: 'de' };
  store._migrate(b);
  assert.equal(b.general.language, 'de');
  a.general.language = 'de';
  store._migrate(a);                                  // nur einmal
  assert.equal(a.general.language, 'de');
});
test('neuer Server: Englisch, alle Umstellungen schon erledigt', () => {
  const g = store.guild('999000999000999000');
  assert.equal(g.general.language, 'en');
  assert.ok(g.upgrades.includes('i18n'));
  assert.equal(i18n.guildLang('999000999000999000'), 'en');
});

fs.rmSync(process.env.DATA_DIR, { recursive: true, force: true });
console.log(`\n${passed} bestanden, ${failed} fehlgeschlagen`);
process.exit(failed ? 1 : 0);
