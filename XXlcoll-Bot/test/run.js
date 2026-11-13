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
test('formatDuration', () => assert.equal(formatDuration(90061000), '1 T 1 Std 1 Min'));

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
  assert.equal(rr.emojiError('🎮', guild), null);
  assert.equal(rr.emojiError('abc', guild), 'Kein gültiges Emoji');
  assert.equal(rr.emojiError('<:xy:999999999999999999>', guild), 'Dieses Server-Emoji gibt es nicht');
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
test('kein Feed → verständlicher Fehler', () => assert.throws(() => socNet.parseFeed('<html><body>nope</body></html>'), /kein RSS/));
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
  const yt = socials.postMessage(cfg, { platform: 'youtube', name: 'Kanal', message: '' }, item, 'Kanal');
  assert.match(yt.content, /^<@&\d+> 📺 \*\*Kanal\*\* hat ein neues Video hochgeladen!\nhttps:\/\/www\.youtube\.com/);
  assert.equal(yt.embeds.length, 0);
  assert.deepEqual(yt.allowedMentions, { roles: [ID(10)] });
  const bs = socials.postMessage(cfg, { platform: 'bluesky', name: 'Bob', message: '', pingRole: 'none', avatar: 'javascript:alert(1)' }, { ...item, url: 'https://bsky.app/x', text: 'Lang und mehr' }, 'Bob');
  assert.equal(bs.embeds.length, 1);
  assert.equal(bs.embeds[0].toJSON().author.icon_url, undefined);
  assert.deepEqual(bs.allowedMentions, { parse: [] });
  const live = socials.liveMessage({ liveMessage: '' }, { platform: 'twitch', name: 'Streamer', message: '', url: 'https://www.twitch.tv/s' }, { name: 'Streamer', title: 'Hallo', game: 'Minecraft', viewers: 1234, url: 'https://www.twitch.tv/s' });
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
  console.log('Social Media: Netz-Sperre');
  await atest('localhost, LAN, fremde Ports und file: werden abgelehnt', async () => {
    for (const u of ['http://localhost/feed', 'http://127.0.0.1/', 'http://192.168.178.1/', 'http://[::1]/', 'https://example.com:8080/', 'file:///C:/Windows/win.ini', 'http://user:pw@example.com/', 'http://router.local/']) {
      await assert.rejects(socNet.assertPublicUrl(u), undefined, u);
    }
  });
  dashboard.stop();
}

asyncTests().finally(() => {
  fs.rmSync(process.env.DATA_DIR, { recursive: true, force: true });
  console.log(`\n${passed} bestanden, ${failed} fehlgeschlagen`);
  process.exit(failed ? 1 : 0);
});
