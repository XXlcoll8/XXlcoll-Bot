// Offline-Tests ohne Discord-Verbindung: node test/run.js
const assert = require('assert/strict');
const path = require('path');
const os = require('os');
const fs = require('fs');

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'xxlcoll-bot-test-'));

let passed = 0, failed = 0;
function test(name, fn) {
  try { fn(); passed++; console.log('  ✓', name); } catch (err) { failed++; console.log('  ✗', name, '\n    ', err.message); }
}

const { parseDuration, formatDuration } = require('../src/lib/util');
console.log('Dauer');
test('10m', () => assert.equal(parseDuration('10m'), 600000));
test('1h30m', () => assert.equal(parseDuration('1h30m'), 5400000));
test('2d', () => assert.equal(parseDuration('2d'), 172800000));
test('Zahl = Minuten', () => assert.equal(parseDuration('90'), 5400000));
test('Unsinn → null', () => { assert.equal(parseDuration('abc'), null); assert.equal(parseDuration('10x'), null); assert.equal(parseDuration('0m'), null); });
test('formatDuration', () => { assert.equal(formatDuration(90061000, 'de'), '1 T 1 Std 1 Min'); assert.equal(formatDuration(90061000, 'en'), '1 d 1 h 1 min'); });

const { scamReason, levenshtein } = require('../src/modules/automod');
console.log('Scam-Erkennung');
test('levenshtein', () => assert.equal(levenshtein('dlscord', 'discord'), 1));
const scams = [
  'free nitro https://dlscord-gift.com/abc @everyone',
  'Claim here https://discord-nitro.ru/xyz',
  'https://steamcommunlty.com/tradeoffer/new',
  'look https://steamcomunity.ru/gift/123',
  'https://grabify.link/ABC123',
  '@everyone free $50 steam gift https://bit.ly/xyz',
  'Get Discord Nitro for free! https://example.xyz/n',
  'https://discordapp.gifts/claim',
  'https://dicsord.com/airdrop',
];
for (const s of scams) test(`erkennt: ${s}`, () => assert.ok(scamReason(s), 'nicht erkannt'));
const clean = [
  'schau mal https://store.steampowered.com/app/1145360/Hades/',
  'https://discord.com/channels/1/2/3',
  'https://cdn.discordapp.com/attachments/1/2/bild.png',
  'https://steamcommunity.com/id/xxl',
  'https://discord.js.org/docs',
  'https://disboard.org/server/123',
  'https://steamdb.info/sales/',
  'https://store.epicgames.com/de/free-games',
  'https://www.gog.com/de/game/witcher',
  'free games heute bei https://store.epicgames.com @everyone',
  'Ich hab mir Nitro gekauft, lohnt sich',
  'https://youtube.com/watch?v=abc',
];
for (const s of clean) test(`lässt durch: ${s}`, () => assert.equal(scamReason(s), null));
test('erlaubte Domain wird übersprungen', () => assert.equal(scamReason('https://discordtools.io/x', ['discordtools.io']), null));

const store = require('../src/lib/store');
console.log('Speicher');
test('Standardwerte werden ergänzt', () => {
  const merged = store._deepMerge(store.GUILD_DEFAULTS, { honeypot: { enabled: true }, extra: 1 });
  assert.equal(merged.honeypot.enabled, true);
  assert.equal(merged.honeypot.action, 'softban');
  assert.deepEqual(merged.automod.badWords, []);
  assert.equal(merged.extra, 1);
});
test('guild() liefert immer dasselbe Objekt (Regression: Honeypot-Einstellung ging verloren)', () => {
  const held = store.guild('g-ref').honeypot;   // Referenz wie in einem Befehl vor einem await
  store.guild('g-ref');                          // anderes Ereignis greift dazwischen zu
  held.enabled = true;
  held.channelId = '123';
  assert.equal(store.guild('g-ref').honeypot.enabled, true);
  assert.equal(store.guild('g-ref').honeypot.channelId, '123');
});
test('markPosted entdoppelt', () => {
  store.load();
  assert.equal(store.markPosted('g', 'k'), true);
  assert.equal(store.markPosted('g', 'k'), false);
  store.saveNow();
  assert.ok(fs.existsSync(path.join(process.env.DATA_DIR, 'db.json')));
});

console.log('Befehle');
const { loadCommands } = require('../src/commands');
let cmds;
test('alle Befehle laden', () => { cmds = loadCommands(); assert.ok(cmds.size >= 30, `nur ${cmds.size}`); });
test('alle Befehle sind gültiges Discord-JSON', () => {
  let total = 0;
  for (const c of cmds.values()) {
    const json = c.data.toJSON();
    assert.match(json.name, /^[-_a-z0-9]{1,32}$/, json.name);
    assert.ok(json.description.length <= 100, `${json.name}: Beschreibung zu lang`);
    total += JSON.stringify(json).length;
  }
  assert.ok(cmds.size <= 100);
  console.log(`     ${cmds.size} Befehle, ${total} Byte`);
});

console.log('Deal-Embeds');
const fmt = require('../src/lib/deals/format');
test('Embeds bauen ohne Validierungsfehler', () => {
  const end = new Date(Date.now() + 86400000);
  const payloads = [
    fmt.epicFree({ title: 'Spiel', description: '', url: 'https://store.epicgames.com/de/p/x', image: null, originalPrice: '19,99 €', start: new Date(), end }),
    fmt.epicFree({ title: 'Bald', description: 'x', url: 'https://store.epicgames.com/de/p/y', image: 'https://a.b/c.jpg', originalPrice: '0', start: end, end }, true),
    fmt.giveaway({ title: 'GP', description: '', worth: null, image: null, url: 'https://gamerpower.com/x', platforms: 'PC, Steam', platform: 'steam', end: null, type: 'Game' }),
    fmt.steamSpecial({ title: 'S', url: 'https://store.steampowered.com/app/1/', discount: 80, price: 7.99, original: 39.99, currency: 'EUR', end, image: null }),
    fmt.shopDeal({ title: 'D', url: 'https://www.cheapshark.com/redirect?dealID=1', store: 'GOG', savings: 75, salePrice: 4.99, normalPrice: 19.99, steamRating: 90, steamRatingText: 'Very Positive', metacritic: 85, image: null }),
  ];
  for (const p of payloads) { p.embeds.forEach((e) => e.toJSON()); p.components.forEach((c) => c.toJSON()); }
});
test('Deal-Posts auf Englisch und Deutsch', () => {
  const end = new Date(Date.now() + 86400000);
  const epic = fmt.epicFree({ title: 'Game', description: '', url: 'https://store.epicgames.com/en-US/p/x', image: null, originalPrice: '€19.99', start: new Date(), end }, false, 'en');
  const ej = epic.embeds[0].toJSON();
  assert.equal(ej.author.name, 'Epic Games · FREE now');
  assert.deepEqual(ej.fields.map((f) => f.name), ['Price', 'Until']);
  assert.equal(epic.components[0].toJSON().components[0].label, 'Get Game');
  const st = fmt.steamSpecial({ title: 'S', url: 'https://store.steampowered.com/app/1/', discount: 80, price: 7.99, original: 39.99, currency: 'EUR', end, image: null }, 'en').embeds[0].toJSON();
  assert.ok(st.fields[0].value.includes('€7.99'), st.fields[0].value);
  assert.equal(fmt.giveaway({ title: 'G', description: '', worth: null, image: null, url: 'https://gamerpower.com/x', platforms: 'PC', platform: 'drm-free', end: null, type: 'DLC' }, 'en').embeds[0].toJSON().fields.at(-1).value, 'DLC / in-game item');
  assert.ok(fmt.line('en').epic({ title: 'X', url: 'https://x.y', end }).includes('free until'));
  // Deutsch auf Wunsch, unbekannte Sprache fällt auf Englisch zurück
  assert.ok(fmt.steamSpecial({ title: 'S', url: 'https://store.steampowered.com/app/1/', discount: 80, price: 7.99, original: 39.99, currency: 'EUR', end, image: null }, 'de').embeds[0].toJSON().fields[0].value.includes('7,99 €'));
  assert.equal(require('../src/lib/i18n').t('fr', 'deals.post.expired'), 'Expired');
});

console.log('Dashboard: Einstellungen prüfen');
const { validateSection, applyChanges } = require('../src/dashboard/schema');
const ID = (n) => String(100000000000000000n + BigInt(n));
const ctx = {
  channels: new Map([[ID(1), 'text'], [ID(2), 'category'], [ID(3), 'voice']]),
  roles: new Set([ID(10), ID(11)]),
};
test('gültige Honeypot-Änderung', () => {
  const r = validateSection('honeypot', { enabled: true, channelId: ID(1), action: 'ban', timeoutMinutes: '60', exemptRoles: [ID(10), ID(10)] }, ctx);
  assert.equal(r.ok, true, JSON.stringify(r.errors));
  assert.equal(r.changes.timeoutMinutes, 60);
  assert.deepEqual(r.changes.exemptRoles, [ID(10)]);
});
test('unbekannte Felder werden abgelehnt (z. B. count)', () => {
  const r = validateSection('honeypot', { count: 999 }, ctx);
  assert.equal(r.ok, false);
  assert.ok(r.errors.count);
});
test('Kanaltyp wird geprüft', () => {
  assert.equal(validateSection('general', { logChannel: ID(2) }, ctx).ok, false);
  assert.equal(validateSection('tickets', { categoryId: ID(1) }, ctx).ok, false);
  assert.equal(validateSection('tickets', { categoryId: ID(2) }, ctx).ok, true);
  assert.equal(validateSection('general', { logChannel: ID(99) }, ctx).ok, false);
  assert.equal(validateSection('general', { logChannel: null }, ctx).ok, true);
});
test('Grenzen und Aufzählungen', () => {
  assert.equal(validateSection('automod', { massMentionLimit: 2 }, ctx).ok, false);
  assert.equal(validateSection('automod', { massMentionLimit: 4.5 }, ctx).ok, false);
  assert.equal(validateSection('honeypot', { action: 'delete' }, ctx).ok, false);
  assert.equal(validateSection('automod', { compromisedAction: 'delete' }, ctx).ok, true);
  assert.equal(validateSection('deals', { freePlatforms: ['epic', 'nope'] }, ctx).ok, false);
  assert.equal(validateSection('deals', { maxPrice: 9.999 }, ctx).changes.maxPrice, 10);
  const oldLang = validateSection('deals', { language: 'en' }, ctx);   // deals.language gibt es nicht mehr
  assert.equal(oldLang.ok, false);
  assert.ok(oldLang.errors.language);
  assert.equal(validateSection('general', { language: 'de' }, ctx).changes.language, 'de');
  assert.equal(validateSection('general', { language: 'fr' }, ctx).ok, false);
  assert.equal(validateSection('honeypot', { enabled: 'true' }, ctx).ok, false);
});
test('Domains und Wörter werden bereinigt', () => {
  const r = validateSection('automod', { allowedDomains: ['https://www.MeinShop.de/abc', 'meinshop.de'], badWords: [' Spam ', 'spam', ''] }, ctx);
  assert.equal(r.ok, true, JSON.stringify(r.errors));
  assert.deepEqual(r.changes.allowedDomains, ['meinshop.de']);
  assert.deepEqual(r.changes.badWords, ['spam']);
  assert.equal(validateSection('automod', { allowedDomains: ['kein domain'] }, ctx).ok, false);
});
test('Rolle je Plattform', () => {
  const r = validateSection('deals', { platformRoles: { epic: ID(11), steam: null } }, ctx);
  assert.deepEqual(r.changes.platformRoles, { epic: ID(11) });
  assert.equal(validateSection('deals', { platformRoles: { epic: ID(12) } }, ctx).ok, false);
});
test('applyChanges behält dasselbe Objekt', () => {
  const cfg = store.guild('g-apply');
  const hp = cfg.honeypot;
  applyChanges(cfg, 'honeypot', { enabled: true });
  applyChanges(cfg, 'general', { logChannel: ID(1) });
  assert.equal(store.guild('g-apply').honeypot, hp);
  assert.equal(hp.enabled, true);
  assert.equal(store.guild('g-apply').logChannel, ID(1));
});
test('Aktivitätsprotokoll: neueste zuerst, begrenzt', () => {
  for (let i = 0; i < 310; i++) store.addEvent('g-ev', { kind: 'mod', title: `#${i}` });
  const ev = store.events('g-ev');
  assert.equal(ev.length, 300);
  assert.equal(ev[0].title, '#309');
});

console.log('Dashboard: Oberfläche');
const html = fs.readFileSync(path.join(__dirname, '..', 'src', 'dashboard', 'index.html'), 'utf8');
test('Skript in index.html ist gültiges JavaScript', () => {
  const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)];
  assert.equal(scripts.length, 1);
  new Function(scripts[0][1]); // wirft bei Syntaxfehlern
});
test('CSP-Hash passt auch bei CRLF in index.html (Browser hashen mit LF)', () => {
  // 10.12.2026: Datei hatte CRLF → Server-Hash ≠ Browser-Hash → Skript gesperrt, Dashboard blieb leer
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'dashboard', 'server.js'), 'utf8');
  assert.match(src, /readFileSync\(PAGE, 'utf8'\)\.replace\(\/\\r\\n\?\/g, '\\n'\)/);
  assert.doesNotMatch(html, /\r/, 'index.html bitte mit LF speichern');
});
test('keine Inline-Handler oder style-Attribute (würden von der CSP blockiert)', () => {
  assert.doesNotMatch(html, /\son[a-z]+=["']/i);
  assert.doesNotMatch(html, /\sstyle=["']/i);
});

console.log('Neue Module');
const leveling = require('../src/modules/leveling');
test('Level-Formel', () => {
  assert.equal(leveling.xpForLevel(0), 100);
  assert.deepEqual(leveling.levelFromXp(0), { level: 0, into: 0, need: 100 });
  assert.equal(leveling.levelFromXp(99).level, 0);
  assert.equal(leveling.levelFromXp(100).level, 1);
  assert.equal(leveling.totalXpFor(2), 255);
  assert.equal(leveling.levelFromXp(255).level, 2);
});
const { matches } = require('../src/modules/autoresponder');
test('Auto-Antwort: Trefferarten', () => {
  assert.equal(matches({ trigger: 'Hallo', match: 'word' }, 'na hallo du'), true);
  assert.equal(matches({ trigger: 'hallo', match: 'word' }, 'hallowelt'), false);
  assert.equal(matches({ trigger: 'hallo', match: 'contains' }, 'hallowelt'), true);
  assert.equal(matches({ trigger: 'wann stream', match: 'exact' }, '  Wann Stream '), true);
  assert.equal(matches({ trigger: '!regeln', match: 'startsWith' }, '!regeln bitte'), true);
  assert.equal(matches({ trigger: 'ä', match: 'word' }, 'bär'), false);
});
const rr = require('../src/modules/reactionroles');
test('Reaktionsrollen: Emoji-Schlüssel', () => {
  assert.equal(rr.emojiKey('<:pepe:123456789012345678>'), '123456789012345678');
  assert.equal(rr.emojiKey('<a:dance:123456789012345678>'), '123456789012345678');
  assert.equal(rr.emojiKey('❤️'), rr.emojiKey({ name: '❤' }));
  assert.equal(rr.emojiKey({ id: '5', name: 'x' }), '5');
  const guild = { emojis: { cache: new Map([['123456789012345678', {}]]) } };
  assert.equal(rr.emojiError('🎮', guild, 'de'), null);
  assert.equal(rr.emojiError('abc', guild, 'de'), 'Kein gültiges Emoji');
  assert.equal(rr.emojiError('<:xy:999999999999999999>', guild, 'de'), 'Dieses Server-Emoji gibt es nicht');
  assert.equal(rr.emojiError('abc', guild), 'Not a valid emoji');
});
const time = require('../src/lib/time');
test('Zeit: letzte Tage und Wochentag', () => {
  const d = time.lastDays(3);
  assert.equal(d.length, 3);
  assert.ok(d[0] < d[1] && d[1] < d[2]);
  assert.equal(d[2], time.local().day);
  assert.equal(time.weekdayOf('2026-11-09'), 0); // Montag
  assert.equal(time.weekdayOf('2026-11-15'), 6); // Sonntag
});
const statsMod = require('../src/modules/stats');
test('Statistik: Nachrichten, Beitritte, Auswertung', () => {
  const guild = { id: 'g-stats', memberCount: 10 };
  const msg = (uid, ch) => ({ guild, author: { id: uid, bot: false }, channelId: ch, createdAt: new Date() });
  statsMod.onMessage(msg('u1', 'c1'));
  statsMod.onMessage(msg('u1', 'c1'));
  statsMod.onMessage(msg('u2', 'c2'));
  statsMod.onMessage({ ...msg('bot', 'c1'), author: { id: 'bot', bot: true } });
  statsMod.onJoin({ guild: { ...guild, memberCount: 11 } });
  const s = statsMod.summary('g-stats', 7);
  assert.equal(s.series.length, 7);
  assert.equal(s.totals.messages, 3);
  assert.equal(s.totals.joins, 1);
  assert.equal(s.totals.activeMembers, 2);
  assert.equal(s.heat.flat().reduce((a, b) => a + b, 0), 3);
  assert.deepEqual(s.topUsers[0], ['u1', 2]);
  assert.equal(s.series.at(-1).members, 11);
});
test('Prüfung: Listen-Einträge (Auto-Antworten, Tags, Planung)', () => {
  assert.equal(validateSection('autoresponder', { items: [{ trigger: '', match: 'contains', response: 'x' }] }, ctx).ok, false);
  assert.equal(validateSection('tags', { items: [{ name: 'Regeln', content: 'a' }, { name: 'regeln', content: 'b' }] }, ctx).ok, false);
  assert.equal(validateSection('tags', { items: [{ name: 'mit leerzeichen', content: 'a' }] }, ctx).ok, false);
  assert.equal(validateSection('scheduled', { items: [{ channelId: ID(1), text: 'x', nextAt: Date.now() - 3600000, repeat: 'none' }] }, ctx).ok, false);
  assert.equal(validateSection('scheduled', { items: [{ channelId: ID(1), text: 'x', nextAt: Date.now() + 3600000, repeat: 'daily', lastError: 'alt' }] }, ctx).ok, true);
  assert.equal(validateSection('starboard', { emoji: '⭐' }, ctx).ok, true);
  assert.equal(validateSection('starboard', { emoji: 'stern' }, ctx).ok, false);
  assert.equal(validateSection('leveling', { rewards: [{ level: 5, roleId: ID(10) }, { level: 5, roleId: ID(11) }] }, ctx).ok, false);
});
const authMod = require('../src/dashboard/auth');
test('Discord-Rechte: Server verwalten', () => {
  assert.equal(authMod.oauthCanManage({ owner: false, permissions: String(0x20) }), true);
  assert.equal(authMod.oauthCanManage({ owner: false, permissions: String(0x8) }), true);
  assert.equal(authMod.oauthCanManage({ owner: true, permissions: '0' }), true);
  assert.equal(authMod.oauthCanManage({ owner: false, permissions: String(0x400 | 0x800) }), false);
});
test('Discord-Schlüssel: verschlüsselt, fälschungssicher, ohne Klartext', () => {
  const before = process.env.DISCORD_CLIENT_SECRET;
  process.env.DISCORD_CLIENT_SECRET = 'test-secret-1';
  try {
    const sealed = authMod._seal({ access: 'AKKESS-123', refresh: 'REFR-456' });
    assert.ok(!sealed.includes('AKKESS') && !sealed.includes('REFR'));
    assert.deepEqual(authMod._unseal(sealed), { access: 'AKKESS-123', refresh: 'REFR-456' });
    const parts = sealed.split('.'); parts[3] = parts[3].slice(0, -2) + (parts[3].endsWith('A') ? 'BB' : 'AA');
    assert.throws(() => authMod._unseal(parts.join('.')));
    process.env.DISCORD_CLIENT_SECRET = 'anderes-secret';
    assert.throws(() => authMod._unseal(sealed));
    // alte Sitzung mit Klartext wird beim Start umgestellt
    process.env.DISCORD_CLIENT_SECRET = 'test-secret-1';
    const s = store.sessions();
    s.alt = { userId: '9', exp: Date.now() + 60000, token: 'KLAR-1', refresh: 'KLAR-2' };
    s.weg = { userId: '8', exp: Date.now() - 1, token: 'X' };
    authMod.migrateSessions();
    assert.equal(s.weg, undefined);
    assert.equal(s.alt.token, undefined); assert.equal(s.alt.refresh, undefined);
    assert.deepEqual(authMod._unseal(s.alt.tokens), { access: 'KLAR-1', refresh: 'KLAR-2' });
    assert.ok(!JSON.stringify(s).includes('KLAR-'));
    // nach einem neuen Client-Secret: alte, versiegelte Sitzungen werden beim Start beendet
    process.env.DISCORD_CLIENT_SECRET = 'neues-secret-2';
    authMod.migrateSessions();
    assert.equal(s.alt, undefined);
    delete s.alt;
  } finally {
    if (before === undefined) delete process.env.DISCORD_CLIENT_SECRET; else process.env.DISCORD_CLIENT_SECRET = before;
  }
});
test('Server verlassen: Daten erst nach Frist gelöscht, Rückkehr hebt auf', () => {
  const A = '900000000000000001', B = '900000000000000002';
  store.guild(A).honeypot.enabled = true; store.warnings(A, '1').push({ reason: 'x' }); store.levels(A)['1'] = { xp: 5 }; store.addEvent(A, { kind: 't' });
  store.guild(B); store.levels(B)['2'] = { xp: 7 };
  store.giveaways.gwA = { guildId: A, prize: 'Key' };
  assert.ok(store.knownGuildIds().includes(A));
  store.markLeft(A, Date.now() - 31 * 86400000);
  store.markLeft(B, Date.now() - 31 * 86400000);
  store.markJoined(B);                       // B ist zurück → bleibt
  store.markLeft('900000000000000003');      // gerade erst verlassen → noch nicht löschen
  assert.deepEqual(store.purgeLeft(30), [A]);
  assert.ok(!store.knownGuildIds().includes(A));
  assert.equal(store.giveaways.gwA, undefined);
  assert.equal(store.allWarnings(A)['1'], undefined);
  assert.equal(store.levels(B)['2'].xp, 7);
  assert.equal(store.guild(A).honeypot.enabled, false);   // neu angelegt = Standardwerte
});

console.log('Social Media');
const socNet = require('../src/lib/socials/net');
const socProv = require('../src/lib/socials/providers');
test('RSS 2.0: CDATA, Entities, Bild, neueste zuerst', () => {
  const f = socNet.parseFeed(`<?xml version="1.0"?><rss version="2.0" xmlns:media="http://search.yahoo.com/mrss/"><channel><title>Mein Blog &amp; mehr</title><link>https://blog.example/</link>
    <item><title><![CDATA[Alt <b>fett</b>]]></title><link>https://blog.example/1</link><guid>a1</guid><pubDate>Mon, 01 Jan 2024 10:00:00 GMT</pubDate><description>Text 1</description></item>
    <item><title>Neu &#8211; &quot;zwei&quot;</title><link>https://blog.example/2</link><guid>a2</guid><pubDate>Tue, 02 Jan 2024 10:00:00 GMT</pubDate><media:thumbnail url="https://img.example/2.jpg"/><description>&lt;p&gt;Hallo&lt;/p&gt;</description></item>
  </channel></rss>`);
  assert.equal(f.title, 'Mein Blog & mehr');
  assert.deepEqual(f.items.map((i) => i.id), ['a2', 'a1']);
  assert.equal(f.items[0].title, 'Neu – "zwei"');
  assert.equal(f.items[0].image, 'https://img.example/2.jpg');
  assert.equal(f.items[0].text, 'Hallo');
  assert.equal(f.items[1].title, 'Alt fett');
});
test('Atom: Link rel=alternate, Autor, YouTube-Format', () => {
  const f = socNet.parseFeed(`<feed xmlns="http://www.w3.org/2005/Atom" xmlns:yt="http://www.youtube.com/xml/schemas/2015"><title>Kanal X</title>
    <entry><id>yt:video:abc</id><title>Video 1</title><link rel="alternate" href="https://www.youtube.com/watch?v=abc"/><author><name>Kanal X</name></author><published>2026-11-01T10:00:00+00:00</published></entry></feed>`);
  assert.equal(f.title, 'Kanal X');
  assert.equal(f.items[0].url, 'https://www.youtube.com/watch?v=abc');
  assert.equal(f.items[0].author, 'Kanal X');
  assert.ok(f.items[0].published > 0);
});
test('Vorschaubild aus <video poster> (TikTok über RSSHub)', () => {
  const f = socNet.parseFeed('<rss><channel><title>T</title><item><title>Clip</title><guid>v1</guid><description>&lt;video controls="" poster="https://p16.example/x.jpg?a=1&amp;amp;b=2"&gt;&lt;/video&gt;</description></item></channel></rss>');
  assert.equal(f.items[0].image, 'https://p16.example/x.jpg?a=1&b=2');
});
test('kein Feed → verständlicher Fehler', () => assert.throws(() => socNet.parseFeed('<html><body>nope</body></html>'), /not an RSS/));
test('private Adressen werden erkannt', () => {
  for (const ip of ['127.0.0.1', '10.1.2.3', '192.168.178.1', '172.20.0.1', '169.254.169.254', '100.64.0.1', '0.0.0.0', '::1', 'fd00::1', 'fe80::1', '::ffff:192.168.0.1']) assert.equal(socNet.isPrivateIp(ip), true, ip);
  for (const ip of ['8.8.8.8', '1.1.1.1', '172.32.0.1', '2606:4700:4700::1111']) assert.equal(socNet.isPrivateIp(ip), false, ip);
});
test('Eingaben werden erkannt (Twitch, Bluesky, Mastodon, Reddit)', () => {
  assert.equal(socProv.twitchLogin('https://www.twitch.tv/PapaPlatte'), 'papaplatte');
  assert.equal(socProv.twitchLogin('@shroud'), 'shroud');
  assert.throws(() => socProv.twitchLogin('a b'));
  assert.equal(socProv.bskyActor('@name'), 'name.bsky.social');
  assert.equal(socProv.bskyActor('https://bsky.app/profile/bsky.app'), 'bsky.app');
  assert.deepEqual(socProv.mastodonHandle('@Gargron@mastodon.social'), { user: 'Gargron', host: 'mastodon.social' });
  assert.deepEqual(socProv.mastodonHandle('https://chaos.social/@user'), { user: 'user', host: 'chaos.social' });
  assert.throws(() => socProv.mastodonHandle('nur-name'));
  assert.equal(socProv.redditTarget('https://www.reddit.com/r/gaming/'), 'r/gaming');
  assert.equal(socProv.redditTarget('u/spez'), 'u/spez');
  assert.equal(socProv.redditTarget('pcgaming'), 'r/pcgaming');
});
test('Namen aus RSS-Brücken werden aufgeräumt', () => {
  const t = socProv.PROVIDERS.tiktok.tidyName;
  assert.equal(t('Khabane lame (@khaby.lame) | TikTok'), 'Khabane lame');
  assert.equal(t('NASA (@nasa) - Instagram'), 'NASA');
  assert.equal(t('Mark Zuckerberg (@zuck) on Threads'), 'Mark Zuckerberg');
});
test('Plattform-Liste fürs Dashboard', () => {
  const list = socProv.describe();
  for (const k of ['youtube', 'twitch', 'kick', 'tiktok', 'instagram', 'x', 'bluesky', 'reddit', 'rss']) assert.ok(list.some((p) => p.key === k), k);
  assert.ok(list.every((p) => /^#[0-9a-f]{6}$/.test(p.color) && p.label && p.emoji && p.placeholder));
  delete process.env.KICK_CLIENT_ID;
  assert.match(list.find((p) => p.key === 'kick').needs, /KICK_CLIENT_ID/);
});
test('Social-Einstellungen prüfen', () => {
  const r = validateSection('socials', { channelId: ID(1), liveChannelId: null, liveEnd: 'delete', postMessage: '{emoji} {author}: {title}' }, ctx);
  assert.equal(r.ok, true, JSON.stringify(r.errors));
  assert.equal(validateSection('socials', { liveEnd: 'explodieren' }, ctx).ok, false);
  assert.equal(validateSection('socials', { feeds: [] }, ctx).ok, false);
});
test('Nachricht: YouTube als Link, andere als Karte, Erwähnung nur der Rolle', () => {
  const socials = require('../src/modules/socials');
  const cfg = { postMessage: '{emoji} **{author}** {action}!', pingRole: ID(10) };
  const item = { id: '1', title: 'Neues Video', url: 'https://www.youtube.com/watch?v=abc', published: Date.now(), text: '', image: null };
  const yt = socials.postMessage(cfg, { platform: 'youtube', name: 'Kanal', message: '' }, item, 'Kanal', 'de');
  assert.match(yt.content, /^<@&\d+> 📺 \*\*Kanal\*\* hat ein neues Video hochgeladen!\nhttps:\/\/www\.youtube\.com/);
  assert.equal(yt.embeds.length, 0);
  assert.deepEqual(yt.allowedMentions, { roles: [ID(10)] });
  const bs = socials.postMessage(cfg, { platform: 'bluesky', name: 'Bob', message: '', pingRole: 'none', avatar: 'javascript:alert(1)' }, { ...item, url: 'https://bsky.app/x', text: 'Lang und mehr' }, 'Bob', 'de');
  assert.equal(bs.embeds.length, 1);
  assert.equal(bs.embeds[0].toJSON().author.icon_url, undefined);
  assert.deepEqual(bs.allowedMentions, { parse: [] });
  const live = socials.liveMessage({ liveMessage: '' }, { platform: 'twitch', name: 'Streamer', message: '', url: 'https://www.twitch.tv/s' }, { name: 'Streamer', title: 'Hallo', game: 'Minecraft', viewers: 1234, url: 'https://www.twitch.tv/s' }, 'de');
  assert.match(live.content, /ist jetzt live auf Twitch/);
  assert.equal(live.embeds[0].toJSON().fields.length, 2);
  assert.equal(live.components.length, 1);
});
test('alte YouTube-Einstellungen werden übernommen', () => {
  store.saveNow();
  const file = path.join(process.env.DATA_DIR, 'db.json');
  const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
  raw.guilds[ID(99)] = { youtube: { channelId: ID(1), pingRole: ID(10), message: '📺 **{author}** hat ein neues Video hochgeladen: **{title}**', feeds: [{ id: 'UC' + 'a'.repeat(22), name: 'Alt', seen: ['v1'], lastPublished: 5, addedAt: 1 }] } };
  fs.writeFileSync(file, JSON.stringify(raw));
  store.load();
  const g = store.guild(ID(99));
  assert.equal(g.youtube, undefined);
  assert.equal(g.socials.channelId, ID(1));
  assert.equal(g.socials.pingRole, ID(10));
  assert.equal(g.socials.feeds.length, 1);
  assert.equal(g.socials.feeds[0].platform, 'youtube');
  assert.deepEqual(g.socials.feeds[0].seen, ['v1']);
  assert.equal(g.socials.feeds[0].message, '');
});

async function asyncTests() {
  console.log('Dashboard: Server');
  process.env.DASHBOARD_PORT = String(30000 + Math.floor(Math.random() * 20000));
  process.env.DASHBOARD_KEY = 'test-schluessel-1234567890';
  const http = require('http');
  const dashboard = require('../src/dashboard/server');
  dashboard.start({ isReady: () => false });
  await new Promise((r) => setTimeout(r, 200));
  const request = (p, headers = {}) => new Promise((resolve, reject) => {
    http.get({ host: '127.0.0.1', port: process.env.DASHBOARD_PORT, path: p, headers: { Host: `localhost:${process.env.DASHBOARD_PORT}`, ...headers } }, (res) => {
      res.resume();
      resolve(res);
    }).on('error', reject);
  });
  async function atest(name, fn) {
    try { await fn(); passed++; console.log('  ✓', name); } catch (err) { failed++; console.log('  ✗', name, '\n    ', err.message); }
  }
  const auth = { Authorization: `Bearer ${process.env.DASHBOARD_KEY}` };
  await atest('Seite mit CSP-Hashes', async () => {
    const r = await request('/');
    assert.equal(r.statusCode, 200);
    const csp = r.headers['content-security-policy'];
    assert.match(csp, /script-src 'sha256-[A-Za-z0-9+/=]+'/);
    assert.match(csp, /default-src 'none'/);
    assert.equal(r.headers['x-frame-options'], 'DENY');
  });
  await atest('API ohne Schlüssel → 401', async () => assert.equal((await request('/api/status')).statusCode, 401));
  await atest('API mit falschem Schlüssel → 401', async () => assert.equal((await request('/api/status', { Authorization: 'Bearer falsch' })).statusCode, 401));
  await atest('fremder Host → 421 (DNS-Rebinding)', async () => assert.equal((await request('/', { Host: 'evil.example' })).statusCode, 421));
  await atest('richtiger Schlüssel, Bot nicht bereit → 503', async () => assert.equal((await request('/api/status', auth)).statusCode, 503));
  await atest('Anmelde-Konfiguration ist öffentlich', async () => assert.equal((await request('/api/auth/config')).statusCode, 200));
  await atest('Datenschutz-Link nur mit https-Adresse', async () => {
    const cfg = async () => (await fetch(`http://127.0.0.1:${process.env.DASHBOARD_PORT}/api/auth/config`)).json();
    delete process.env.PRIVACY_URL;
    assert.equal((await cfg()).privacyUrl, null);
    process.env.PRIVACY_URL = 'javascript:alert(1)';
    assert.equal((await cfg()).privacyUrl, null);
    process.env.PRIVACY_URL = 'https://example.org/datenschutz';
    assert.equal((await cfg()).privacyUrl, 'https://example.org/datenschutz');
    delete process.env.PRIVACY_URL;
  });
  // Sitzung wie nach einer Discord-Anmeldung anlegen
  const sid = 'test-sitzung-' + Date.now();
  store.sessions()[require('crypto').createHash('sha256').update(sid).digest('hex')] = { userId: '1', user: { id: '1', username: 't' }, guilds: [], exp: Date.now() + 60000 };
  const post = (p, headers) => new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port: process.env.DASHBOARD_PORT, path: p, method: 'POST', headers: { Host: `localhost:${process.env.DASHBOARD_PORT}`, ...headers } }, (res) => { res.resume(); resolve(res); });
    req.on('error', reject);
    req.end();
  });
  await atest('Sitzungs-Cookie ohne CSRF-Header → 403', async () => assert.equal((await post('/api/me/refresh', { Cookie: `xxl_sid=${sid}` })).statusCode, 403));
  await atest('Sitzungs-Cookie von fremder Seite → 403', async () => assert.equal((await post('/api/me/refresh', { Cookie: `xxl_sid=${sid}`, 'X-XXL-Dashboard': '1', Origin: 'https://evil.example' })).statusCode, 403));
  await atest('Sitzungs-Cookie mit Header → durch (503, Bot nicht bereit)', async () => assert.equal((await post('/api/me/refresh', { Cookie: `xxl_sid=${sid}`, 'X-XXL-Dashboard': '1' })).statusCode, 503));
  await atest('unbekannte Sitzung → 401', async () => assert.equal((await post('/api/me/refresh', { Cookie: 'xxl_sid=falsch', 'X-XXL-Dashboard': '1' })).statusCode, 401));
  await atest('Discord-Login ohne Secret → verständlicher Fehler', async () => assert.equal((await request('/auth/login')).statusCode, 400));

  console.log('Dashboard: Härtung');
  const dashTest = dashboard._test;
  await atest('Kennungen: nur Discord-IDs, nie __proto__ / constructor / Pfade', async () => {
    for (const bad of ['__proto__', 'constructor', 'toString', '../../123456789012345678', '123', '', '12345678901234567x', 'a'.repeat(9000)]) {
      assert.equal(dashTest.PARAM_RULES.uid.test(bad), false, bad.slice(0, 20));
      assert.equal(dashTest.PARAM_RULES.gid.test(bad), false, bad.slice(0, 20));
    }
    assert.equal(dashTest.PARAM_RULES.uid.test('123456789012345678'), true);
    assert.equal(dashTest.PARAM_RULES.section.test('__proto__'), false);
    assert.equal(validateSection('constructor', {}, { channels: new Map(), roles: new Set() }).ok, false);
    assert.equal(validateSection('__proto__', {}, { channels: new Map(), roles: new Set() }).ok, false);
    assert.equal(validateSection('scheduled', { items: [{ channelId: '1', color: ['#ffffff'], nextAt: Date.now() + 1e6, repeat: 'none' }] }, { channels: new Map([['1', 'text']]), roles: new Set() }).ok, false);
  });
  await atest('Besucher-Adresse: CF-Connecting-IP nur vom eigenen Rechner (Tunnel)', async () => {
    const req = (peer, cf) => ({ socket: { remoteAddress: peer }, headers: cf ? { 'cf-connecting-ip': cf } : {} });
    assert.equal(dashTest.clientIp(req('127.0.0.1', '203.0.113.9')), '203.0.113.9');
    assert.equal(dashTest.clientIp(req('::1', '2001:db8::7')), '2001:db8::7');
    assert.equal(dashTest.clientIp(req('192.168.1.50', '203.0.113.9')), '192.168.1.50');   // fremder Absender darf den Kopf nicht fälschen
    assert.equal(dashTest.clientIp(req('127.0.0.1', 'x'.repeat(500))), '127.0.0.1');
    assert.equal(dashTest.clientIp(req('127.0.0.1', '1.2.3.4, 5.6.7.8')), '127.0.0.1');
  });
  await atest('Schlüssel-Sperre gilt je Besucher, nicht für alle', async () => {
    for (let i = 0; i < 10; i++) assert.equal((await request('/api/status', { Authorization: 'Bearer falsch', 'CF-Connecting-IP': '203.0.113.50' })).statusCode, 401);
    assert.equal((await request('/api/status', { ...auth, 'CF-Connecting-IP': '203.0.113.50' })).statusCode, 429);   // der Angreifer ist gesperrt
    assert.equal((await request('/api/status', { ...auth, 'CF-Connecting-IP': '198.51.100.7' })).statusCode, 503);    // der Besitzer kommt weiter durch
  });
  await atest('Bremse zählt je Schlüssel', async () => {
    for (let i = 0; i < 5; i++) dashTest.rateLimit('test:a', 5, 60000);
    assert.throws(() => dashTest.rateLimit('test:a', 5, 60000));
    dashTest.rateLimit('test:b', 5, 60000);
  });
  await atest('Abmelden nur mit eigenem Kopf (kein Abmelden per fremder Seite)', async () => {
    assert.equal((await post('/auth/logout', { Cookie: `xxl_sid=${sid}` })).statusCode, 403);
    assert.ok(authMod.session({ headers: { cookie: `xxl_sid=${sid}` } }));
  });
  await atest('Kaputtes fremdes Cookie stört die Anfrage nicht', async () => {
    assert.equal(authMod.parseCookies({ headers: { cookie: 'a=%; xxl_sid=ok; b=%E0%A4%A' } }).xxl_sid, 'ok');
    assert.equal((await request('/api/auth/config', { Cookie: 'kaputt=%' })).statusCode, 200);
  });
  await atest('http wird auf https umgeleitet, https bekommt HSTS und Sicherheitsköpfe', async () => {
    process.env.DASHBOARD_URL = 'https://dash.test';
    try {
      const plain = await request('/irgendwas?x=1', { Host: 'dash.test', 'X-Forwarded-Proto': 'http' });
      assert.equal(plain.statusCode, 308);
      assert.equal(plain.headers.location, 'https://dash.test/irgendwas?x=1');
      const tls = await request('/', { Host: 'dash.test', 'X-Forwarded-Proto': 'https' });
      assert.equal(tls.statusCode, 200);
      assert.match(tls.headers['strict-transport-security'], /max-age=\d+/);
      assert.match(tls.headers['content-security-policy'], /default-src 'none'/);
      assert.equal(tls.headers['x-frame-options'], 'DENY');
      assert.equal(authMod.COOKIE, '__Host-xxl_sid');
    } finally { delete process.env.DASHBOARD_URL; }
    assert.equal(authMod.COOKIE, 'xxl_sid');
  });
  await atest('Rollen-Regeln im Dashboard: keine Rolle über der eigenen, keine Rollen mit Moderationsrechten', async () => {
    const { PermissionsBitField, PermissionFlagsBits: F } = require('discord.js');
    const guildFake = { id: '500000000000000000', ownerId: '500000000000000001', roles: { cache: new Map() }, channels: { cache: new Map() } };
    const mkRole = (id, position, perms = 0n, extra = {}) => {
      const r = { id, name: 'r' + position, position, guild: guildFake, editable: true, managed: false, mentionable: false, permissions: new PermissionsBitField(perms), ...extra };
      guildFake.roles.cache.set(id, r); return r;
    };
    const low = mkRole('500000000000000010', 1), mid = mkRole('500000000000000011', 5), high = mkRole('500000000000000012', 9);
    const admin = mkRole('500000000000000013', 3, F.Administrator), modRole = mkRole('500000000000000014', 2, F.KickMembers);
    const member = (perms, top) => ({ id: '500000000000000099', permissions: new PermissionsBitField(perms), roles: { highest: { comparePositionTo: (r) => top - r.position } }, permissionsIn: () => new PermissionsBitField(perms) });
    const cfg = store.guild(guildFake.id);
    const errs = (m, section, changes) => dashTest.policyErrors({ guild: guildFake, member: m }, section, changes, cfg);
    const manager = member(F.ManageGuild, 5), roleManager = member(F.ManageGuild | F.ManageRoles, 5);
    assert.ok(errs(manager, 'welcome', { autoroles: [low.id] }).autoroles, 'ohne „Rollen verwalten“ keine Autorolle');
    assert.equal(errs(roleManager, 'welcome', { autoroles: [low.id] }).autoroles, undefined);
    assert.ok(errs(roleManager, 'welcome', { autoroles: [mid.id] }).autoroles, 'gleich hohe Rolle');
    assert.ok(errs(roleManager, 'leveling', { rewards: [{ level: 1, roleId: high.id }] }).rewards, 'höhere Rolle');
    assert.ok(errs(roleManager, 'welcome', { autoroles: [admin.id] }).autoroles, 'Admin-Rolle');
    assert.ok(errs(null, 'welcome', { autoroles: [admin.id] }).autoroles, 'Admin-Rolle auch für den Bot-Besitzer nicht');
    assert.ok(errs(roleManager, 'leveling', { rewards: [{ level: 1, roleId: modRole.id }] }).rewards, 'Moderationsrolle');
    assert.equal(errs(null, 'welcome', { autoroles: [high.id] }).autoroles, undefined, 'Bot-Besitzer darf jede harmlose Rolle');
    // Strafen und Pings nur mit eigenen Rechten
    assert.ok(errs(manager, 'honeypot', { enabled: true, channelId: null, action: 'ban' }).action);
    assert.equal(errs(member(F.ManageGuild | F.BanMembers, 5), 'honeypot', { enabled: true, action: 'ban' }).action, undefined);
    assert.ok(errs(manager, 'moderation', { warnActions: [{ count: 1, action: 'kick', minutes: null }] }).warnActions);
    assert.ok(errs(manager, 'deals', { pingRole: low.id }).pingRole, 'nicht erwähnbare Rolle');
    low.mentionable = true;
    assert.equal(errs(manager, 'deals', { pingRole: low.id }).pingRole, undefined);
    assert.ok(errs(manager, 'general', { messageLogChannel: '500000000000000020' }).messageLogChannel);
  });
  await atest('Zähler entfernen löscht nie einen fremden Kanal', async () => {
    const countersMod = require('../src/modules/counters');
    const gid = '600000000000000000';
    let deleted = 0;
    const channel = { id: '600000000000000005', type: 2, delete: async () => { deleted++; } };
    const g = { id: gid, channels: { cache: new Map([[channel.id, channel]]) } };
    store.guild(gid).counters.items = [];
    assert.equal(await countersMod.remove(g, channel.id, true), false);
    assert.equal(deleted, 0);
    store.guild(gid).counters.items = [{ type: 'members', template: 'x {count}', channelId: channel.id }];
    assert.equal(await countersMod.remove(g, channel.id, true), true);
    assert.equal(deleted, 1);
  });
  await atest('Feeds: interne Adressen in jeder Schreibweise gesperrt', async () => {
    for (const ip of ['::ffff:c0a8:b201', '[::ffff:7f00:1]', '::ffff:a9fe:a9fe', '::ffff:192.168.1.1', 'fe80::1%eth0', '2002:c0a8:101::1', '64:ff9b::a00:1', '0.0.0.0', '100.64.0.1', 'kein-ip']) assert.equal(socNet.isPrivateIp(ip), true, ip);
    for (const ip of ['8.8.8.8', '::ffff:8.8.8.8', '2606:4700::1111']) assert.equal(socNet.isPrivateIp(ip), false, ip);
    for (const u of ['http://[::ffff:c0a8:b201]/', 'http://[::ffff:7f00:1]/feed', 'http://2130706433/', 'http://localhost./']) await assert.rejects(socNet.assertPublicUrl(u), undefined, u);
    const lookup = (h) => new Promise((r) => socNet._safeLookup(h, { all: true }, (e) => r(e?.code ?? null)));
    assert.equal(await lookup('localhost'), 'EPRIVATE');   // Prüfung im Moment des Verbindungsaufbaus
  });
  await atest('Feeds: präparierte Eingaben blockieren den Bot nicht', async () => {
    const big = 1_000_000;
    const cases = ['<rss><item><link ' + 'a'.repeat(big) + '></item></rss>', '<rss>' + '<item>'.repeat(big / 6), '<rss><item><guid>1</guid><description>' + '<'.repeat(big) + '</description></item></rss>',
      '<rss><item><guid>1</guid><title><![CDATA[' + ']]>'.repeat(big / 3) + '</title></item></rss>', '<rss>' + '<item><guid>x</guid></item>'.repeat(40000) + '</rss>'];
    const t0 = Date.now();
    for (const xml of cases) { const f = socNet.parseFeed(xml); assert.ok(f.items.length <= 50); }
    assert.ok(Date.now() - t0 < 1500, `zu langsam: ${Date.now() - t0} ms`);
    const long = socNet.parseFeed('<rss><item><guid>' + 'g'.repeat(5000) + '</guid><title>' + 't'.repeat(5000) + '</title></item></rss>').items[0];
    assert.match(long.id, /^h:[0-9a-f]{40}$/);
    assert.ok(long.title.length <= 300);
    assert.equal(socNet.decode('&#x110000;&#99999999;&#x41;'), 'A');
  });
  console.log('Social Media: Netz-Sperre');
  await atest('localhost, LAN, fremde Ports und file: werden abgelehnt', async () => {
    for (const u of ['http://localhost/feed', 'http://127.0.0.1/', 'http://192.168.178.1/', 'http://[::1]/', 'https://example.com:8080/', 'file:///C:/Windows/win.ini', 'http://user:pw@example.com/', 'http://router.local/']) {
      await assert.rejects(socNet.assertPublicUrl(u), undefined, u);
    }
  });
  console.log('Deal-Abruf: Wiederholung');
  {
    const httpLib = require('../src/lib/http');
    httpLib._setRetryDelay(5);
    let hits = { flaky: 0, missing: 0 };
    const srv = http.createServer((req, res) => {
      if (req.url === '/flaky') { hits.flaky++; res.writeHead(hits.flaky === 1 ? 503 : 200, { 'Content-Type': 'application/json' }); return res.end('{"ok":1}'); }
      hits.missing++; res.writeHead(404); res.end();
    });
    await new Promise((r) => srv.listen(0, '127.0.0.1', r));
    const base = `http://127.0.0.1:${srv.address().port}`;
    await atest('503 → zweiter Versuch klappt', async () => {
      assert.deepEqual(await httpLib.getJSON(`${base}/flaky`, { ttl: 0 }), { ok: 1 });
      assert.equal(hits.flaky, 2);
    });
    await atest('404 → kein zweiter Versuch', async () => {
      await assert.rejects(httpLib.getJSON(`${base}/fehlt`, { ttl: 0 }), /HTTP 404/);
      assert.equal(hits.missing, 1);
    });
    srv.close();

    const dealfeed = require('../src/modules/dealfeed');
    const realFetch = globalThis.fetch;
    let calls = 0;
    globalThis.fetch = async () => { calls++; throw new TypeError('fetch failed'); };
    httpLib.clearCache();
    const gid = ID(70);
    store.guild(gid).deals.freeChannelId = ID(71);
    const channel = { id: ID(71), name: 'gratis', isTextBased: () => true, send: async () => { throw new Error('darf nicht senden'); } };
    const guild = { id: gid, name: 'Test', channels: { cache: { get: (id) => (id === ID(71) ? channel : null) }, fetch: async () => null } };
    const client = { guilds: { cache: new Map([[gid, guild]]) } };
    await atest('Quellen nicht erreichbar → betroffener Server wird für den 2. Versuch vorgemerkt', async () => {
      const r = await dealfeed.runAll(client);
      assert.deepEqual(r.failed, [gid]);
      assert.ok(calls >= 2, `nur ${calls} Abrufe – Wiederholung im Abruf fehlt`);
      dealfeed.cancelRetry();
    });
    await atest('Wiederholungslauf plant keinen weiteren', async () => {
      const r = await dealfeed.runAll(client, [gid]);
      assert.deepEqual(r.failed, [gid]);
      dealfeed.cancelRetry();
    });
    globalThis.fetch = realFetch;
    httpLib._setRetryDelay(3000);
    store.guild(gid).deals.freeChannelId = null;

    // Gratis-Quellen: Epic-Sonderaktionen, PC-Giveaways auf mehreren Plattformen, frische vs. alte DLCs
    const day = 86400000;
    const gpDate = (ms) => new Date(Date.now() - ms).toISOString().slice(0, 19).replace('T', ' ');
    const gpItem = (id, title, platforms, type, ageMs) => ({ id, title: `${title} Giveaway`, platforms, type, status: 'Active', worth: '$9.99', description: '', end_date: 'N/A', published_date: gpDate(ageMs), open_giveaway_url: `https://www.gamerpower.com/open/${id}` });
    const promo = (start, end) => [{ promotionalOffers: [{ startDate: new Date(start).toISOString(), endDate: new Date(end).toISOString(), discountSetting: { discountPercentage: 0 } }] }];
    globalThis.fetch = async (url) => {
      const u = String(url);
      let body = [];
      if (u.includes('gamerpower.com/open/')) {
        const target = u.endsWith('/8') ? 'https://www.dungeonloot.com/giveaway/x' : 'https://store.steampowered.com/app/1/';
        return new Response(null, { status: 302, headers: { Location: target } });
      }
      if (u.includes('epicgames.com')) body = { data: { Catalog: { searchStore: { elements: [{ id: 'w1', title: 'Weekly Game', description: '', keyImages: [], productSlug: 'weekly', promotions: { promotionalOffers: promo(Date.now() - day, Date.now() + 5 * day), upcomingPromotionalOffers: [] } }] } } } };
      else if (u.includes('gamerpower.com')) body = [
        gpItem(1, 'Weekly Game (Epic Games)', 'PC, Epic Games Store', 'Game', day),
        gpItem(2, 'Zi (Epic Games)', 'PC, Epic Games Store', 'Game', day),
        gpItem(3, 'Cross Game', 'PC, Playstation 4, Xbox One', 'Game', 40 * day),
        gpItem(4, 'Old Skin Pack', 'PC, Steam', 'DLC', 30 * day),
        gpItem(5, 'Fresh Skin Pack', 'PC, Steam', 'DLC', day),
        gpItem(6, 'Beta Access', 'PC, Steam', 'Early Access', day),
        gpItem(7, 'Phone Game', 'Android, iOS', 'Game', day),
        gpItem(8, 'Shady Skin Pack', 'PC, Steam', 'DLC', day),
      ];
      return new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
    };
    httpLib.clearCache();
    await atest('Gratis-Feed: Epic-Sonderaktionen, PC-Giveaways mit Konsolen, nur frische DLCs', async () => {
      const cfg = { freePlatforms: ['epic', 'steam', 'pc'], includeLoot: true };
      const titles = (await dealfeed.collectFree(cfg, 'de')).items.map((it) => it.title);
      assert.deepEqual(titles, ['Weekly Game', 'Zi', 'Cross Game', 'Fresh Skin Pack']);   // Shady Skin Pack → Gewinnspiel-Seite, raus
      const noLoot = (await dealfeed.collectFree({ ...cfg, includeLoot: false }, 'de')).items.map((it) => it.title);
      assert.deepEqual(noLoot, ['Weekly Game', 'Zi', 'Cross Game']);
    });
    await atest('Ping-Rolle: nur einmal je Durchlauf, nicht bei jedem Post', async () => {
      const gid2 = ID(80);
      const role = ID(81);
      Object.assign(store.guild(gid2).deals, { freeChannelId: ID(82), dealsChannelId: null, freePlatforms: ['epic', 'steam', 'pc'], includeLoot: true, pingRole: role, platformRoles: {} });
      const sent = [];
      const ch = { id: ID(82), name: 'free', isTextBased: () => true, send: async (m) => { sent.push(m); return { id: String(sent.length), crosspost: async () => {} }; } };
      const g2 = { id: gid2, name: 'Ping', channels: { cache: { get: (id) => (id === ID(82) ? ch : null) }, fetch: async () => null } };
      const r = await dealfeed.runForGuild(g2);
      assert.equal(r.free, 4);
      assert.equal(sent.filter((m) => m.content === `<@&${role}>`).length, 1, 'genau ein Ping');
      assert.equal(sent[0].content, `<@&${role}>`, 'Ping beim ersten Post');
      assert.ok(sent.slice(1).every((m) => !m.content && m.allowedMentions.parse.length === 0), 'Folgeposts ohne Erwähnung');
      // Zweite Rolle/andere Kanäle derselben Runde: dieselbe Rolle nicht erneut, erst nach 10 Min. wieder
      assert.equal(dealfeed.mentionOnce(gid2, role).content, undefined);
      assert.equal(dealfeed.mentionOnce(gid2, role, Date.now() + 11 * 60000).content, `<@&${role}>`);
      assert.equal(dealfeed.mentionOnce(ID(83), role).content, `<@&${role}>`, 'anderer Server zählt getrennt');
      store.guild(gid2).deals.freeChannelId = null;
    });
    globalThis.fetch = realFetch;
    httpLib.clearCache();
  }
  console.log('Deal-Feed: Plattformen und Umstellung');
  {
    const gp = require('../src/lib/deals/gamerpower');
    test('Plattformen eines Giveaways', () => {
      assert.deepEqual(gp.platformKeys('PC, Steam'), ['steam']);
      assert.deepEqual(gp.platformKeys('PC, Playstation 4, Xbox One'), ['playstation', 'xbox', 'pc']);
      assert.deepEqual(gp.platformKeys('PC'), ['pc']);
      assert.deepEqual(gp.platformKeys('VR'), ['pc']);
      assert.deepEqual(gp.platformKeys('Android, iOS'), ['mobile']);
      assert.deepEqual(gp.platformKeys('PC, Itch.io, DRM-Free'), ['itchio', 'drm-free']);
      assert.deepEqual(gp.platformKeys('PC, Battle.net'), ['battlenet']);   // „Battle“ enthält kein Wort „ea“
    });
    test('DLC-Ziele: nur offizielle Seiten', () => {
      for (const h of ['www.alienwarearena.com', 'na.alienwarearena.com', 'store.steampowered.com', 'track.wargaming-aff.com', 'freebies.indiegala.com', 'garagemonke.itch.io']) assert.ok(gp.officialHost(h), h);
      for (const h of ['www.dungeonloot.com', 'mmo-it.com', 'www.mmobomb.com', 'steampowered.com.evil.example', 'fakesteampowered.com', null]) assert.ok(!gp.officialHost(h), String(h));
    });
    test('Umstellung: alte Standard-Plattformen bekommen die neuen Quellen, eigene Auswahl bleibt', () => {
      const fresh = (deals) => ({ ...store._deepMerge(store.GUILD_DEFAULTS, {}), deals: { ...store._deepMerge(store.GUILD_DEFAULTS, {}).deals, ...deals } });
      const a = fresh({ freePlatforms: ['epic', 'steam', 'gog', 'ubisoft', 'ea', 'battlenet'], includeLoot: false });
      store._migrate(a);
      assert.deepEqual(a.deals.freePlatforms, ['epic', 'steam', 'gog', 'ubisoft', 'ea', 'battlenet', 'itchio', 'drm-free', 'pc']);
      assert.equal(a.deals.includeLoot, true);
      a.deals.includeLoot = false;
      store._migrate(a);                                          // nur einmal
      assert.equal(a.deals.includeLoot, false);
      const b = fresh({ freePlatforms: ['epic'], includeLoot: false });
      store._migrate(b);
      assert.deepEqual(b.deals.freePlatforms, ['epic']);
      assert.equal(b.deals.includeLoot, false);
    });
  }
  dashboard.stop();
}

console.log('Besitzer-DM bei Beitritt/Entfernen');
{
  const on = require('../src/modules/ownernotify');
  test('Meldung: Name entschärft, Felder gesetzt, Stundengrenze', () => {
    const j = on.buildNotice('join', { id: '1', name: '**Fake** @everyone', memberCount: 42 }, { total: 4, ownerTag: 'owner', addedBy: 'adder' }).toJSON();
    assert.match(j.title, /Neuer Server/);
    assert.ok(j.description.includes('\\*\\*Fake\\*\\*'));
    assert.deepEqual(j.fields.map((f) => f.name), ['Server-ID', 'Mitglieder', 'Eigentümer', 'Hinzugefügt von', 'Server insgesamt']);
    const l = on.buildNotice('leave', { id: '2' }, { total: 3 }).toJSON();
    assert.match(l.title, /verlassen/);
    on._reset();
    const t = Date.now();
    for (let n = 0; n < 20; n++) assert.equal(on.allow(t), true);
    assert.equal(on.allow(t), false);
    assert.equal(on.allow(t + 3600001), true);
    on._reset();
  });
}

asyncTests().finally(() => {
  fs.rmSync(process.env.DATA_DIR, { recursive: true, force: true });
  console.log(`\n${passed} bestanden, ${failed} fehlgeschlagen`);
  process.exit(failed ? 1 : 0);
});
