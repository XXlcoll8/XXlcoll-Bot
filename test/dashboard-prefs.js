// Dashboard: neue Einstellungen je Server (Region, Zeitzone, Farbe, Fußzeile, Module, Deal-Stil, Begrüßungskarte)
// und die Route für das Bot-Profil (PUT /api/guilds/:gid/appearance). Läuft ohne Netz: node test/dashboard-prefs.js
const assert = require('assert/strict');
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const http = require('http');

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'xxlcoll-bot-dashprefs-'));
process.env.DASHBOARD_PORT = String(30000 + Math.floor(Math.random() * 20000));
process.env.DASHBOARD_KEY = 'test-schluessel-prefs-1234567890';
delete process.env.DASHBOARD_URL;

let passed = 0, failed = 0;
function test(name, fn) {
  try { fn(); passed++; console.log('  ✓', name); } catch (err) { failed++; console.log('  ✗', name, '\n    ', err.message.split('\n').slice(0, 25).join('\n     ')); }
}
async function atest(name, fn) {
  try { await fn(); passed++; console.log('  ✓', name); } catch (err) { failed++; console.log('  ✗', name, '\n    ', err.message.split('\n').slice(0, 25).join('\n     ')); }
}

const { Collection, PermissionsBitField, PermissionFlagsBits: F } = require('discord.js');
const store = require('../src/lib/store');
const guildprefs = require('../src/lib/guildprefs');
const { validateSection, applyChanges, nextValue } = require('../src/dashboard/schema');

const ID = (n) => String(100000000000000000n + BigInt(n));
const vctx = { channels: new Map([[ID(1), 'text']]), roles: new Set([ID(10)]) };
const ok = (section, body) => { const r = validateSection(section, body, vctx); assert.equal(r.ok, true, JSON.stringify(r.errors)); return r.changes; };
const bad = (section, body, field) => { const r = validateSection(section, body, vctx); assert.equal(r.ok, false, `${JSON.stringify(body)} sollte abgelehnt werden`); assert.ok(r.errors[field], `Fehler an ${field} erwartet: ${JSON.stringify(r.errors)}`); };

console.log('Schema: general');
test('Region: alle Regionen aus guildprefs gültig, unbekannte abgelehnt', () => {
  for (const key of Object.keys(guildprefs.REGIONS)) assert.equal(ok('general', { region: key }).region, key);
  bad('general', { region: 'xx' }, 'region');
  bad('general', { region: 'DE' }, 'region');
  bad('general', { region: '__proto__' }, 'region');
  bad('general', { region: null }, 'region');
});
test('Zeitzone: gültige IANA-Zonen (kanonisch gespeichert), ungültige abgelehnt', () => {
  assert.equal(ok('general', { timezone: 'Europe/Berlin' }).timezone, 'Europe/Berlin');
  assert.equal(ok('general', { timezone: 'america/new_york' }).timezone, 'America/New_York');
  assert.equal(ok('general', { timezone: 'UTC' }).timezone, 'UTC');
  for (const tz of ['Mars/Olympus', '', null, 42, 'x'.repeat(80), 'Europe/Berlin; DROP']) bad('general', { timezone: tz }, 'timezone');
});
test('Farbe: Zahl 0…0xFFFFFF oder null; #rrggbb wird zur Zahl', () => {
  assert.equal(ok('general', { color: 0x5865f2 }).color, 0x5865f2);
  assert.equal(ok('general', { color: 0 }).color, 0);
  assert.equal(ok('general', { color: 0xffffff }).color, 0xffffff);
  assert.equal(ok('general', { color: '#FF0000' }).color, 0xff0000);
  assert.equal(ok('general', { color: null }).color, null);
  assert.equal(ok('general', { color: '' }).color, null);
  for (const c of [0x1000000, -1, 1.5, '#fff', 'red', '0xff0000', [], {}]) bad('general', { color: c }, 'color');
});
test('Fußzeile: höchstens 200 Zeichen, leer = null', () => {
  assert.equal(ok('general', { footer: '  Meine Community  ' }).footer, 'Meine Community');
  assert.equal(ok('general', { footer: '' }).footer, null);
  assert.equal(ok('general', { footer: null }).footer, null);
  assert.equal(ok('general', { footer: 'x'.repeat(200) }).footer.length, 200);
  bad('general', { footer: 'x'.repeat(201) }, 'footer');
  bad('general', { footer: 5 }, 'footer');
});
test('Module: nur Schlüssel aus guildprefs.MODULES, doppelte entfernt', () => {
  assert.deepEqual(ok('general', { disabled: ['deals', 'deals', 'leveling'] }).disabled, ['deals', 'leveling']);
  assert.deepEqual(ok('general', { disabled: [] }).disabled, []);
  assert.deepEqual(ok('general', { disabled: [...guildprefs.MODULES] }).disabled, guildprefs.MODULES);
  bad('general', { disabled: ['deals', 'nope'] }, 'disabled');
  bad('general', { disabled: 'deals' }, 'disabled');
  bad('general', { onboarded: true }, 'onboarded');   // nur intern
});
test('neue general-Felder landen in cfg.general (Sprache wie bisher), Log-Kanäle direkt auf der Konfiguration', () => {
  const cfg = store.guild(ID(500));
  const general = cfg.general;
  applyChanges(cfg, 'general', ok('general', { region: 'gb', timezone: 'Europe/London', color: '#112233', footer: 'F', disabled: ['voice'], logChannel: ID(1) }));
  assert.equal(store.guild(ID(500)).general, general, 'dasselbe Objekt');
  assert.equal(general.region, 'gb');
  assert.equal(general.timezone, 'Europe/London');
  assert.equal(general.color, 0x112233);
  assert.equal(general.footer, 'F');
  assert.deepEqual(general.disabled, ['voice']);
  assert.equal(cfg.logChannel, ID(1));
  assert.equal(cfg.region, undefined);
  assert.equal(guildprefs.timezone(ID(500)), 'Europe/London');
  assert.equal(guildprefs.enabled(ID(500), 'voice'), false);
});

console.log('Schema: Deal-Stil und Begrüßungskarte');
test('deals.style: Aufzählung und Schalter, unbekannte Teilfelder abgelehnt', () => {
  assert.deepEqual(ok('deals', { style: { image: 'thumbnail', showRating: false, showEnd: true, showOriginal: false, buttons: true } }).style,
    { image: 'thumbnail', showRating: false, showEnd: true, showOriginal: false, buttons: true });
  bad('deals', { style: { image: 'huge' } }, 'style');
  bad('deals', { style: { buttons: 'yes' } }, 'style');
  bad('deals', { style: { extra: true } }, 'style');
  bad('deals', { style: { __proto__: { image: 'none' }, constructor: 1 } }, 'style');
  bad('deals', { style: 'large' }, 'style');
  bad('deals', { style: null }, 'style');
});
test('deals.style: Teil-Änderung wird zusammengeführt, Objekt bleibt dasselbe', () => {
  const cfg = store.guild(ID(501));
  const style = cfg.deals.style;
  assert.deepEqual(nextValue(cfg, 'deals', 'style', { image: 'none' }), { ...style, image: 'none' });
  applyChanges(cfg, 'deals', ok('deals', { style: { image: 'none' } }));
  assert.equal(store.guild(ID(501)).deals.style, style);
  assert.equal(style.image, 'none');
  assert.equal(style.buttons, true, 'nicht geschickte Teilfelder bleiben');
});
test('welcome.card: Titel ≤ 256 (leer = Standard), Bild nur https ≤ 500', () => {
  assert.deepEqual(ok('welcome', { card: { enabled: true, title: '', imageUrl: 'https://cdn.example.org/a.png' } }).card,
    { enabled: true, title: null, imageUrl: 'https://cdn.example.org/a.png' });
  assert.equal(ok('welcome', { card: { imageUrl: '' } }).card.imageUrl, null);
  assert.equal(ok('welcome', { card: { imageUrl: null } }).card.imageUrl, null);
  assert.equal(ok('welcome', { card: { title: 'Hallo {name}' } }).card.title, 'Hallo {name}');
  bad('welcome', { card: { title: 'x'.repeat(257) } }, 'card');
  for (const url of ['http://example.org/a.png', 'javascript:alert(1)', 'data:image/png;base64,AAAA', 'https://user:pw@example.org/a.png',
    'https://example.org/a b.png', 'ftp://example.org/a.png', 'https://', 'example.org/a.png', 'https://example.org/' + 'a'.repeat(500)]) {
    bad('welcome', { card: { imageUrl: url } }, 'card');
  }
  bad('welcome', { card: { enabled: 'true' } }, 'card');
  bad('welcome', { card: { size: 1 } }, 'card');
});

// ---------- HTTP: Bot-Profil ----------
const dashboard = require('../src/dashboard/server');
const T = dashboard._test;

console.log('Bot-Profil: Prüfung des Körpers');
const png = (bytes) => 'data:image/png;base64,' + Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(Math.max(0, bytes - 8))]).toString('base64');
test('checkAppearance: gültige Felder, null = zurücksetzen, unbekannte/zu lange/falsche Bilder abgelehnt', () => {
  const good = T.checkAppearance({ nick: '  Botti ', bio: null, avatar: png(1000), banner: null });
  assert.deepEqual(Object.keys(good.errors), []);
  assert.equal(good.value.nick, 'Botti');
  assert.equal(good.value.bio, null);
  assert.equal(good.value.banner, null);
  assert.equal(T.checkAppearance({ nick: '' }).value.nick, null);
  assert.ok(T.checkAppearance({ nick: 'x'.repeat(33) }).errors.nick);
  assert.ok(!T.checkAppearance({ nick: '🎮'.repeat(32) }).errors.nick, 'Emoji zählen als ein Zeichen');
  assert.ok(T.checkAppearance({ bio: 'x'.repeat(191) }).errors.bio);
  assert.ok(T.checkAppearance({ avatar: 'https://example.org/a.png' }).errors.avatar);
  assert.ok(T.checkAppearance({ avatar: 'data:image/svg+xml;base64,PHN2Zz4=' }).errors.avatar);
  assert.ok(T.checkAppearance({ avatar: 'data:image/png;base64,' + Buffer.from('<html>').toString('base64') }).errors.avatar, 'Inhalt passt nicht zum Typ');
  assert.ok(T.checkAppearance({ avatar: png(2 * 1024 * 1024 + 10) }).errors.avatar, 'über 2 MB');
  assert.ok(T.checkAppearance({ owner: 'x' }).errors.owner);
  assert.ok(T.checkAppearance({}).errors._, 'leerer Körper');
});
test('Körper-Grenze: Standard 64 KB, nur die Profil-Route ~3 MB', () => {
  assert.equal(T.MAX_BODY, 64 * 1024);
  assert.ok(T.APPEARANCE_MAX_BODY >= Math.ceil((2 * 1024 * 1024) / 3) * 4 + 1024, 'muss ein 2-MB-Bild als data-URI fassen');
  assert.ok(T.APPEARANCE_MAX_BODY <= 4 * 1024 * 1024);
  const big = dashboard._routes.filter((r) => r.maxBody > T.MAX_BODY);
  assert.equal(big.length, 1, 'genau eine Route mit größerem Körper');
  assert.equal(big[0].method, 'PUT');
  assert.ok(big[0].re.test(`/api/guilds/${ID(1)}/appearance`));
  assert.ok(typeof big[0].before === 'function', 'Bremse vor dem Lesen des Körpers');
});

// Attrappen: Server mit Bot, einem Verwalter und einem einfachen Mitglied
const GID = ID(900), MANAGER = ID(901), PLEB = ID(902), BOT = ID(903), OWNER = ID(904);
const bits = (...f) => new PermissionsBitField(f);
function fakeMember(guild, id, perms, nickname = null) {
  return { id, guild, nickname, avatar: null, banner: null, permissions: bits(...perms), user: { id, username: 'u' + id.slice(-2), bot: id === BOT },
    roles: { highest: { name: 'Rolle', position: 1 } }, permissionsIn: () => bits(...perms) };
}
const guild = {
  id: GID, name: 'Testserver', ownerId: OWNER, memberCount: 3, createdTimestamp: 0, premiumSubscriptionCount: 0, premiumTier: 0,
  systemChannelId: null, rulesChannelId: null, publicUpdatesChannelId: null,
  iconURL: () => null, bannerURL: () => null,
  channels: { cache: new Collection() }, roles: { cache: new Collection([[GID, { id: GID, name: '@everyone', position: 0 }]]) },
  emojis: { cache: new Collection() }, members: { cache: new Collection() },
};
guild.members.me = fakeMember(guild, BOT, [F.Administrator]);
guild.members.cache.set(BOT, guild.members.me);
guild.members.cache.set(MANAGER, fakeMember(guild, MANAGER, [F.ManageGuild, F.ManageNicknames]));
guild.members.cache.set(PLEB, fakeMember(guild, PLEB, [F.SendMessages]));
guild.members.fetch = async (uid) => { const m = guild.members.cache.get(uid); if (!m) throw new Error('Unknown Member'); return m; };
const client = {
  isReady: () => true, uptime: 1000, ws: { ping: 5 },
  user: { id: BOT, tag: 'Bot#0', username: 'Bot', displayAvatarURL: () => 'https://cdn.discordapp.com/embed/avatars/0.png' },
  guilds: { cache: new Collection([[GID, guild]]) }, users: { cache: new Collection(), fetch: async () => null },
};

function addSession(userId) {
  const sid = 'sitzung-' + userId + '-' + crypto.randomBytes(6).toString('hex');
  store.sessions()[crypto.createHash('sha256').update(sid).digest('hex')] = { userId, user: { id: userId, username: 't' }, guilds: [], exp: Date.now() + 600000 };
  return sid;
}
function request(method, p, { headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? null : Buffer.from(typeof body === 'string' ? body : JSON.stringify(body));
    const req = http.request({
      host: '127.0.0.1', port: process.env.DASHBOARD_PORT, path: p, method,
      headers: { Host: `localhost:${process.env.DASHBOARD_PORT}`, ...(data ? { 'Content-Type': 'application/json', 'Content-Length': data.length } : {}), ...headers },
    }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => { let json = null; try { json = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { /* leer */ } resolve({ status: res.statusCode, json }); });
    });
    // Der Server darf zu große Körper abbrechen – dann zählt die Antwort, falls eine kam
    req.on('error', (err) => (err.code === 'ECONNRESET' || err.code === 'EPIPE' ? resolve({ status: 'reset', json: null }) : reject(err)));
    if (data) req.write(data);
    req.end();
  });
}

async function httpTests() {
  console.log('Bot-Profil: Route PUT /api/guilds/:gid/appearance');
  dashboard.start(client);
  await new Promise((r) => setTimeout(r, 200));
  const calls = [];
  T.setAppearanceLib({
    apply: async (g, input, reason) => { calls.push({ g, input, reason }); return { ok: true, changed: Object.keys(input) }; },
    errorText: (code) => `Fehler ${code}`,
  });
  const url = `/api/guilds/${GID}/appearance`;
  const csrf = { 'X-XXL-Dashboard': '1' };
  const manager = addSession(MANAGER), pleb = addSession(PLEB);
  const cookie = (sid) => ({ Cookie: `xxl_sid=${sid}` });

  await atest('ohne CSRF-Kopf → 403, nichts angewendet', async () => {
    const r = await request('PUT', url, { headers: cookie(manager), body: { nick: 'X' } });
    assert.equal(r.status, 403);
    assert.equal(calls.length, 0);
  });
  await atest('von fremder Seite → 403', async () => {
    const r = await request('PUT', url, { headers: { ...cookie(manager), ...csrf, Origin: 'https://evil.example' }, body: { nick: 'X' } });
    assert.equal(r.status, 403);
    assert.equal(calls.length, 0);
  });
  await atest('ohne „Server verwalten“ → 403, nichts angewendet', async () => {
    const r = await request('PUT', url, { headers: { ...cookie(pleb), ...csrf }, body: { nick: 'X' } });
    assert.equal(r.status, 403);
    assert.equal(calls.length, 0);
  });
  await atest('ohne Anmeldung → 401', async () => assert.equal((await request('PUT', url, { headers: csrf, body: { nick: 'X' } })).status, 401));
  await atest('mit Zugriff + CSRF → 200, lib/appearance.apply mit geprüften Werten und Grund, Ereignis protokolliert', async () => {
    const r = await request('PUT', url, { headers: { ...cookie(manager), ...csrf }, body: { nick: ' Botti ', bio: null, avatar: png(500) } });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.equal(calls.length, 1);
    assert.equal(calls[0].g, guild);
    assert.deepEqual(Object.keys(calls[0].input).sort(), ['avatar', 'bio', 'nick']);
    assert.equal(calls[0].input.nick, 'Botti');
    assert.equal(typeof calls[0].reason, 'string');
    assert.ok(r.json.appearance && 'current' in r.json.appearance, 'Server-Daten enthalten appearance');
    assert.ok(r.json.prefs && r.json.prefs.timezone, 'Server-Daten enthalten prefs');
    assert.ok(store.events(GID).some((e) => e.kind === 'dashboard'), 'Aktivitätsprotokoll');
  });
  await atest('ungültige Werte → 422 mit Feldfehler, nichts angewendet', async () => {
    const before = calls.length;
    const r = await request('PUT', url, { headers: { ...cookie(manager), ...csrf }, body: { avatar: 'data:image/svg+xml;base64,PHN2Zz4=', foo: 1 } });
    assert.equal(r.status, 422);
    assert.ok(r.json.errors.avatar && r.json.errors.foo);
    assert.equal(calls.length, before);
  });
  await atest('Spitzname nur mit „Spitznamen verwalten“', async () => {
    guild.members.cache.set(ID(905), fakeMember(guild, ID(905), [F.ManageGuild]));
    const r = await request('PUT', url, { headers: { ...cookie(addSession(ID(905))), ...csrf }, body: { nick: 'Neu' } });
    assert.equal(r.status, 403);
  });
  await atest('Fehler aus lib/appearance → Text über errorText, Feldfehler', async () => {
    T.setAppearanceLib({ apply: async () => ({ ok: false, error: 'tooBig', field: 'banner' }), errorText: (code) => `Fehler ${code}` });
    const r = await request('PUT', url, { headers: { Authorization: `Bearer ${process.env.DASHBOARD_KEY}` }, body: { banner: png(100) } });
    assert.equal(r.status, 400);
    assert.equal(r.json.error, 'Fehler tooBig');
    assert.equal(r.json.errors.banner, 'Fehler tooBig');
  });
  await atest('fehlt lib/appearance → 503', async () => {
    T.setAppearanceLib({});
    const r = await request('PUT', url, { headers: { Authorization: `Bearer ${process.env.DASHBOARD_KEY}` }, body: { bio: 'x' } });
    assert.equal(r.status, 503);
  });
  T.setAppearanceLib({ apply: async (g, input) => { calls.push({ g, input }); return { ok: true }; }, errorText: (c) => c });
  await atest('Körper-Grenze: 2,5 MB auf der Profil-Route angenommen', async () => {
    const r = await request('PUT', url, { headers: { Authorization: `Bearer ${process.env.DASHBOARD_KEY}` }, body: { avatar: png(1900 * 1024) } });
    assert.equal(r.status, 200, JSON.stringify(r.json));
  });
  await atest('Körper-Grenze: über 3 MB auf der Profil-Route → 413', async () => {
    const r = await request('PUT', url, { headers: { Authorization: `Bearer ${process.env.DASHBOARD_KEY}` }, body: { avatar: png(2400 * 1024) } });
    assert.ok(r.status === 413 || r.status === 'reset', String(r.status));
  });
  await atest('Körper-Grenze: andere Routen bleiben bei 64 KB', async () => {
    const r = await request('PUT', `/api/guilds/${GID}/config/general`, { headers: { Authorization: `Bearer ${process.env.DASHBOARD_KEY}` }, body: { footer: 'x'.repeat(100 * 1024) } });
    assert.ok(r.status === 413 || r.status === 'reset', String(r.status));
  });
  await atest('Bremse: höchstens 10 Profil-Änderungen je Stunde, Konto und Server (auch über mehrere Sitzungen)', async () => {
    const A = ID(906), B = ID(907);
    guild.members.cache.set(A, fakeMember(guild, A, [F.ManageGuild]));
    guild.members.cache.set(B, fakeMember(guild, B, [F.ManageGuild]));
    const statuses = [];
    for (let i = 0; i < 10; i++) statuses.push((await request('PUT', url, { headers: { ...cookie(addSession(A)), ...csrf }, body: { bio: 'b' + i } })).status);
    assert.deepEqual(statuses, Array(10).fill(200));
    assert.equal((await request('PUT', url, { headers: { ...cookie(addSession(A)), ...csrf }, body: { bio: 'zu viel' } })).status, 429, 'neue Sitzung umgeht die Bremse nicht');
    // ein anderes Konto ist nicht betroffen
    assert.equal((await request('PUT', url, { headers: { ...cookie(addSession(B)), ...csrf }, body: { bio: 'z' } })).status, 200);
  });

  console.log('Einstellungen über die API');
  const key = { Authorization: `Bearer ${process.env.DASHBOARD_KEY}` };
  await atest('PUT config/general: Region, Zeitzone, Farbe, Fußzeile, Module werden gespeichert', async () => {
    const r = await request('PUT', `/api/guilds/${GID}/config/general`, { headers: key, body: { region: 'fr', timezone: 'Europe/Paris', color: '#00ff00', footer: 'Fuß', disabled: ['giveaways'] } });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    const g = store.guild(GID).general;
    assert.equal(g.region, 'fr');
    assert.equal(g.timezone, 'Europe/Paris');
    assert.equal(g.color, 0x00ff00);
    assert.deepEqual(g.disabled, ['giveaways']);
    assert.equal(r.json.prefs.region, 'fr');
    assert.equal(r.json.prefs.currency, 'EUR');
  });
  await atest('PUT config/general mit ungültigen Werten → 422 je Feld', async () => {
    const r = await request('PUT', `/api/guilds/${GID}/config/general`, { headers: key, body: { region: 'xx', timezone: 'Nope/Nope', color: 0x1000000, footer: 'x'.repeat(201), disabled: ['nope'] } });
    assert.equal(r.status, 422);
    for (const f of ['region', 'timezone', 'color', 'footer', 'disabled']) assert.ok(r.json.errors[f], f);
  });
  await atest('abgeschaltetes Modul: neues Gewinnspiel → 409', async () => {
    const r = await request('POST', `/api/guilds/${GID}/giveaways`, { headers: key, body: { prize: 'X', duration: '1h', channelId: ID(1) } });
    assert.equal(r.status, 409);
  });
  await atest('Status liefert Regionen und Module mit Beschriftung', async () => {
    const r = await request('GET', '/api/status', { headers: key });
    assert.equal(r.status, 200);
    assert.deepEqual(r.json.meta.regions.map((x) => x.key), Object.keys(guildprefs.REGIONS));
    assert.deepEqual(r.json.meta.modules.map((x) => x.key), guildprefs.MODULES);
    assert.ok(r.json.meta.modules.every((m) => typeof m.label === 'string' && m.label));
  });
  dashboard.stop();
}

httpTests().catch((err) => { failed++; console.log('  ✗ HTTP-Tests abgebrochen:', err.message); }).finally(() => {
  console.log(`\n${passed} bestanden, ${failed} fehlgeschlagen`);
  setTimeout(() => process.exit(failed ? 1 : 0), 50);
});
