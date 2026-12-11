// Dashboard: neue Bereiche der Erweiterungen (Schema-Regeln, Rechte-Prüfungen), Moderatoren-Zugriff, aktive Sitzungen,
// Embed-Baukasten, Backup-/Appeal-Routen. Läuft ohne Netz: node test/dashboard-features.js
const assert = require('assert/strict');
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const http = require('http');

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'xxlcoll-bot-dashfeat-'));
process.env.DASHBOARD_PORT = String(30000 + Math.floor(Math.random() * 20000));
process.env.DASHBOARD_KEY = 'test-schluessel-features-1234567890';
delete process.env.DASHBOARD_URL;

let passed = 0, failed = 0;
function test(name, fn) {
  try { fn(); passed++; console.log('  ✓', name); } catch (err) { failed++; console.log('  ✗', name, '\n    ', err.message.split('\n').slice(0, 25).join('\n     ')); }
}
async function atest(name, fn) {
  try { await fn(); passed++; console.log('  ✓', name); } catch (err) { failed++; console.log('  ✗', name, '\n    ', err.message.split('\n').slice(0, 25).join('\n     ')); }
}

const { Collection, PermissionsBitField, PermissionFlagsBits: F, ChannelType } = require('discord.js');
const store = require('../src/lib/store');
const { validateSection, applyChanges, ACCESS_SECTIONS } = require('../src/dashboard/schema');

const ID = (n) => String(100000000000000000n + BigInt(n));
const vctx = { channels: new Map([[ID(1), 'text'], [ID(2), 'text']]), roles: new Set([ID(10), ID(11)]) };
const ok = (section, body) => { const r = validateSection(section, body, vctx); assert.equal(r.ok, true, JSON.stringify(r.errors)); return r.changes; };
const bad = (section, body, field) => { const r = validateSection(section, body, vctx); assert.equal(r.ok, false, `${JSON.stringify(body)} sollte abgelehnt werden`); assert.ok(r.errors[field], `Fehler an ${field} erwartet: ${JSON.stringify(r.errors)}`); };

console.log('Schema: neue Bereiche');
test('antinuke: Grenzen, Aktion, Whitelist, Alarm-Kanal', () => {
  const c = ok('antinuke', { enabled: true, windowSec: 60, action: 'quarantine', limits: { ban: 3, kick: 100 }, whitelist: [ID(5)], botAdd: 'kick', alertChannelId: ID(1) });
  assert.deepEqual(c.limits, { ban: 3, kick: 100 });
  bad('antinuke', { windowSec: 5 }, 'windowSec');
  bad('antinuke', { action: 'nuke' }, 'action');
  bad('antinuke', { limits: { ban: 0 } }, 'limits');
  bad('antinuke', { limits: { unknown: 3 } }, 'limits');
  bad('antinuke', { whitelist: ['abc'] }, 'whitelist');
  bad('antinuke', { whitelist: Array.from({ length: 26 }, (_, i) => ID(200 + i)) }, 'whitelist');
  bad('antinuke', { botAdd: 'ban' }, 'botAdd');
  bad('antinuke', { alertChannelId: ID(99) }, 'alertChannelId');
});
test('quarantine, stickyRoles, phishing, backups', () => {
  ok('quarantine', { roleId: ID(10), channelId: ID(1), restoreOnRelease: false });
  bad('quarantine', { roleId: ID(99) }, 'roleId');
  ok('stickyRoles', { enabled: true, punishments: false, roles: [ID(10)], all: true });
  bad('stickyRoles', { roles: [ID(99)] }, 'roles');
  ok('phishing', { enabled: false });
  bad('phishing', { enabled: 'no' }, 'enabled');
  ok('backups', { auto: 'daily', keep: 25 });
  bad('backups', { auto: 'hourly' }, 'auto');
  bad('backups', { keep: 26 }, 'keep');
});
test('nativeAutomod: Wörter (Discord-Grenzen), Erwähnungen, Alarm-Kanal', () => {
  assert.deepEqual(ok('nativeAutomod', { keywords: ['  Spam ', 'spam', '*scam*'] }).keywords, ['spam', '*scam*']);
  bad('nativeAutomod', { keywords: ['x'.repeat(61)] }, 'keywords');
  bad('nativeAutomod', { allow: Array.from({ length: 101 }, (_, i) => 'w' + i) }, 'allow');
  bad('nativeAutomod', { mentionLimit: 51 }, 'mentionLimit');
  bad('nativeAutomod', { ruleIds: {} }, 'ruleIds');   // intern
});
test('invites, appeals, modmail, birthdays', () => {
  ok('invites', { enabled: true, logChannelId: ID(1), fakeDays: 7 });
  bad('invites', { fakeDays: 400 }, 'fakeDays');
  ok('appeals', { enabled: true, channelId: ID(2), cooldownDays: 0 });
  bad('appeals', { cooldownDays: -1 }, 'cooldownDays');
  assert.equal(ok('modmail', { greeting: '', closeMessage: 'Bye', staffRoles: [ID(11)], anonymous: true }).greeting, null);
  bad('modmail', { greeting: 'x'.repeat(1001) }, 'greeting');
  ok('birthdays', { channelId: ID(1), roleId: ID(10), message: null, hour: 23 });
  bad('birthdays', { hour: 24 }, 'hour');
});
test('sticky/autothread/autopublish: Listen mit eindeutigem Kanal', () => {
  ok('sticky', { items: [{ channelId: ID(1), content: 'Regeln lesen!', embed: true, every: 3 }] });
  bad('sticky', { items: [{ channelId: ID(1), content: '' }] }, 'items');
  bad('sticky', { items: [{ channelId: ID(1), content: 'a' }, { channelId: ID(1), content: 'b' }] }, 'items');
  bad('sticky', { items: Array.from({ length: 11 }, (_, i) => ({ channelId: ID(1), content: String(i) })) }, 'items');
  assert.equal(ok('autothread', { channels: [{ channelId: ID(1), name: '{user}', archiveMinutes: '4320' }] }).channels[0].archiveMinutes, 4320);
  bad('autothread', { channels: [{ channelId: ID(1), archiveMinutes: 30 }] }, 'channels');
  ok('autopublish', { channels: [{ channelId: ID(2) }] });
  bad('autopublish', { channels: [{ channelId: ID(99) }] }, 'channels');
});
test('sticky: lastMessageId kommt nie aus der Anfrage, nur vom gespeicherten Eintrag', () => {
  const cfg = store.guild(ID(700));
  cfg.sticky.items = [{ channelId: ID(1), content: 'alt', embed: false, every: 1, lastMessageId: ID(77) }];
  const changes = ok('sticky', { items: [{ channelId: ID(1), content: 'neu', lastMessageId: ID(666) }, { channelId: ID(2), content: 'x', lastMessageId: ID(667) }] });
  assert.equal(changes.items[0].lastMessageId, undefined);
  applyChanges(cfg, 'sticky', changes);
  assert.equal(cfg.sticky.items[0].lastMessageId, ID(77));
  assert.equal(cfg.sticky.items[1].lastMessageId, null);
});
test('dashboardAccess: nur Bereiche aus der festen Liste (nie general/dashboardAccess/antinuke/backups)', () => {
  ok('dashboardAccess', { roles: [{ roleId: ID(10), sections: ['cases', 'moderation'] }] });
  for (const s of ['general', 'dashboardAccess', 'antinuke', 'backups', 'customize', 'server', 'security', '__proto__']) {
    assert.ok(!ACCESS_SECTIONS.includes(s), s);
    bad('dashboardAccess', { roles: [{ roleId: ID(10), sections: [s] }] }, 'roles');
  }
  bad('dashboardAccess', { roles: [{ roleId: ID(10), sections: ['cases'] }, { roleId: ID(10), sections: ['stats'] }] }, 'roles');
  bad('dashboardAccess', { roles: [{ roleId: ID(99), sections: ['cases'] }] }, 'roles');
});
test('Strafe „quarantine“ in Honeypot, Automod und Verwarnungs-Regeln angenommen', () => {
  assert.equal(ok('honeypot', { action: 'quarantine' }).action, 'quarantine');
  assert.equal(ok('automod', { compromisedAction: 'quarantine' }).compromisedAction, 'quarantine');
  assert.equal(ok('moderation', { warnActions: [{ count: 3, action: 'quarantine' }] }).warnActions[0].action, 'quarantine');
  bad('honeypot', { action: 'jail' }, 'action');
});

// ---------- Attrappen ----------
const dashboard = require('../src/dashboard/server');
const T = dashboard._test;
const GID = ID(900), MANAGER = ID(901), PLEB = ID(902), BOT = ID(903), OWNER = ID(904), MOD = ID(905), ADMIN = ID(906), BANNER = ID(907);
const ROLE_MOD = ID(950), ROLE_LOW = ID(951), ROLE_HIGH = ID(952);
const bits = (...f) => new PermissionsBitField(f);
const guild = {
  id: GID, name: 'Testserver', ownerId: OWNER, memberCount: 5, createdTimestamp: 0, premiumSubscriptionCount: 0, premiumTier: 0,
  systemChannelId: null, rulesChannelId: null, publicUpdatesChannelId: null,
  iconURL: () => null, bannerURL: () => null,
  channels: { cache: new Collection() }, roles: { cache: new Collection() },
  emojis: { cache: new Collection() }, members: { cache: new Collection() },
};
const mkRole = (id, name, position, extra = {}) => ({ id, name, position, guild, managed: false, editable: true, mentionable: false, hexColor: '#000000', permissions: bits(), comparePositionTo(o) { return this.position - o.position; }, ...extra });
for (const r of [mkRole(GID, '@everyone', 0), mkRole(ROLE_MOD, 'Mods', 5), mkRole(ROLE_LOW, 'Low', 2), mkRole(ROLE_HIGH, 'High', 20)]) guild.roles.cache.set(r.id, r);
function fakeMember(id, perms, roleIds = [], highest = 1) {
  const cache = new Collection(roleIds.map((r) => [r, guild.roles.cache.get(r)]));
  return {
    id, guild, nickname: null, permissions: bits(...perms), user: { id, username: 'u' + id.slice(-2), tag: 'u' + id.slice(-2), bot: id === BOT },
    roles: { cache, highest: { name: 'Top', position: highest, comparePositionTo(o) { return this.position - o.position; } } }, permissionsIn: () => bits(...perms),
  };
}
guild.members.me = fakeMember(BOT, [F.Administrator], [], 50);
for (const m of [guild.members.me, fakeMember(MANAGER, [F.ManageGuild, F.ViewChannel, F.SendMessages], [], 10), fakeMember(PLEB, [F.SendMessages]),
  fakeMember(OWNER, []), fakeMember(MOD, [F.ModerateMembers, F.SendMessages, F.ViewChannel], [ROLE_MOD], 5),
  fakeMember(ADMIN, [F.Administrator, F.ManageGuild], [], 30), fakeMember(BANNER, [F.ManageGuild, F.BanMembers], [], 10)]) guild.members.cache.set(m.id, m);
guild.members.fetch = async (uid) => { const m = guild.members.cache.get(uid); if (!m) throw new Error('Unknown Member'); return m; };
const unbanned = [];
guild.members.unban = async (uid) => { unbanned.push(uid); return { id: uid, tag: 'gebannt#0' }; };
const sent = [];
const TEXT = ID(960);
guild.channels.cache.set(TEXT, {
  id: TEXT, name: 'allgemein', type: ChannelType.GuildText, parentId: null, rawPosition: 0, guild,
  isThread: () => false, isTextBased: () => true, permissionsFor: () => bits(F.Administrator),
  send: async (p) => { sent.push(p); return { url: 'https://discord.com/channels/x/y/z' }; },
});
const client = {
  isReady: () => true, uptime: 1000, ws: { ping: 5 },
  user: { id: BOT, tag: 'Bot#0', username: 'Bot', displayAvatarURL: () => 'https://cdn.discordapp.com/embed/avatars/0.png' },
  guilds: { cache: new Collection([[GID, guild]]) }, users: { cache: new Collection(), fetch: async () => { throw new Error('offline'); } },
};

console.log('Rechte-Prüfungen (policyErrors)');
const pe = (memberId, section, body) => {
  const v = validateSection(section, body, { channels: new Map([[TEXT, 'text']]), roles: new Set([ROLE_MOD, ROLE_LOW, ROLE_HIGH]) });
  assert.equal(v.ok, true, JSON.stringify(v.errors));
  return T.policyErrors({ guild, member: memberId ? guild.members.cache.get(memberId) : null, lang: 'en' }, section, v.changes, store.guild(GID));
};
test('Anti-Nuke: settingsProblem greift – Whitelist nur Eigentümer, Abschalten nur Eigentümer/Whitelist', () => {
  store.guild(GID).antinuke.enabled = true;
  assert.ok(pe(MANAGER, 'antinuke', { whitelist: [MANAGER] }).whitelist, 'Whitelist durch Verwalter');
  assert.ok(pe(MANAGER, 'antinuke', { enabled: false }).enabled, 'Abschwächen durch Nicht-Whitelist');
  assert.ok(pe(MANAGER, 'antinuke', { limits: { ban: 50 } }).limits, 'Grenze hochsetzen = abschwächen');
  assert.deepEqual(pe(OWNER, 'antinuke', { whitelist: [MANAGER], enabled: false }), {}, 'Eigentümer darf alles');
  assert.deepEqual(pe(null, 'antinuke', { enabled: false }), {}, 'Bot-Besitzer (Schlüssel) darf alles');
  assert.ok(pe(MANAGER, 'antinuke', { action: 'ban' }).action, 'Bann-Aktion ohne eigenes Bann-Recht');
  assert.deepEqual(pe(BANNER, 'antinuke', { action: 'ban' }), {});
});
test('Strafe „quarantine“ braucht „Rollen verwalten“ (Honeypot, Automod, Verwarnungs-Regeln)', () => {
  assert.ok(pe(MANAGER, 'moderation', { warnActions: [{ count: 2, action: 'quarantine' }] }).warnActions);
  assert.ok(pe(MANAGER, 'automod', { compromisedAction: 'quarantine' }).compromisedAction);
  guild.members.cache.set(ID(908), fakeMember(ID(908), [F.ManageGuild, F.ManageRoles], [], 10));
  assert.deepEqual(pe(ID(908), 'moderation', { warnActions: [{ count: 2, action: 'quarantine' }] }), {});
});
test('Modmail-Team-Rollen: „Rollen verwalten“ und unter der eigenen höchsten Rolle', () => {
  assert.ok(pe(MANAGER, 'modmail', { staffRoles: [ROLE_LOW] }).staffRoles, 'ohne Rollen verwalten');
  assert.ok(pe(ID(908), 'modmail', { staffRoles: [ROLE_HIGH] }).staffRoles, 'Rolle über der eigenen');
  assert.deepEqual(pe(ID(908), 'modmail', { staffRoles: [ROLE_LOW] }), {});
});
test('Geburtstags-/Quarantäne-Rolle über grantProblem, Kanäle nur mit eigenem Schreibrecht', () => {
  assert.ok(pe(MANAGER, 'birthdays', { roleId: ROLE_LOW }).roleId);
  assert.ok(pe(MANAGER, 'quarantine', { roleId: ROLE_LOW }).roleId);
  assert.deepEqual(pe(ID(908), 'birthdays', { roleId: ROLE_LOW }), {});
  guild.members.cache.set(ID(909), { ...fakeMember(ID(909), [F.ManageGuild], [], 10), permissionsIn: () => bits(F.ManageGuild) });
  assert.ok(pe(ID(909), 'birthdays', { channelId: TEXT }).channelId, 'kein Schreibrecht im Kanal');
  assert.ok(pe(ID(909), 'antinuke', { alertChannelId: TEXT }).alertChannelId, 'Alarm-Kanal ebenso');
});
test('Dashboard-Zugriff vergeben: „Server verwalten“ + Rolle unter der eigenen', () => {
  assert.ok(pe(MANAGER, 'dashboardAccess', { roles: [{ roleId: ROLE_HIGH, sections: ['cases'] }] }).roles, 'Rolle über dem Verwalter');
  assert.deepEqual(pe(MANAGER, 'dashboardAccess', { roles: [{ roleId: ROLE_MOD, sections: ['cases'] }] }), {});
  assert.ok(pe(MANAGER, 'dashboardAccess', { roles: [{ roleId: ROLE_MOD, sections: [] }] }).roles, 'leere Bereiche');
  assert.ok(pe(MOD, 'dashboardAccess', { roles: [{ roleId: ROLE_LOW, sections: ['cases'] }] }).roles, 'ohne Server verwalten');
});

console.log('Embed-Baukasten (Prüfung)');
test('gültiges Embed mit Feldern und Link-Knöpfen', () => {
  const r = T.checkEmbed({ embed: { title: 'T', description: 'D', color: '#ff0000', url: 'https://example.org', author: { name: 'A', iconUrl: 'https://cdn.discordapp.com/a.png' },
    thumbnail: 'https://example.org/t.png', image: 'https://example.org/i.png', footer: { text: 'F' }, fields: [{ name: 'n', value: 'v', inline: true }], timestamp: true },
  buttons: [{ label: 'Docs', url: 'https://example.org/docs' }] });
  assert.deepEqual(r.errors, {});
  assert.equal(r.embed.color, 0xff0000);
  assert.equal(r.buttons.length, 1);
  assert.equal(r.embed.fields[0].inline, true);
});
test('nur https, Discord-Grenzen (Felder, Knöpfe, 6000 Zeichen), nicht leer', () => {
  const err = (body, field) => assert.ok(T.checkEmbed(body).errors[field], `${field}: ${JSON.stringify(T.checkEmbed(body).errors)}`);
  err({ embed: { title: 'x', url: 'http://example.org' } }, 'url');
  err({ embed: { title: 'x', image: 'javascript:alert(1)' } }, 'image');
  err({ embed: { title: 'x', thumbnail: 'https://user:pw@example.org/a.png' } }, 'thumbnail');
  err({ embed: { title: 'x'.repeat(257) } }, 'title');
  err({ embed: { description: 'x'.repeat(4097) } }, 'description');
  err({ embed: { title: 'x', fields: Array.from({ length: 11 }, () => ({ name: 'a', value: 'b' })) } }, 'fields');
  err({ embed: { title: 'x', fields: [{ name: 'a', value: '' }] } }, 'fields');
  err({ embed: { title: 'x', fields: [{ name: 'a', value: 'v'.repeat(1025) }] } }, 'fields');
  err({ embed: { description: 'x'.repeat(4000), fields: Array.from({ length: 3 }, () => ({ name: 'a', value: 'v'.repeat(1000) })) } }, 'description');
  err({ embed: { title: 'x' }, buttons: Array.from({ length: 6 }, () => ({ label: 'a', url: 'https://example.org' })) }, 'buttons');
  err({ embed: { title: 'x' }, buttons: [{ label: 'a', url: 'http://example.org' }] }, 'buttons');
  err({ embed: { title: 'x' }, buttons: [{ label: '', url: 'https://example.org' }] }, 'buttons');
  err({ embed: { author: { iconUrl: 'https://example.org/a.png' }, title: 'x' } }, 'authorName');
  err({ embed: {} }, 'description');
  assert.deepEqual(T.checkEmbed({ title: 'alt', text: 'alte Form' }).errors, {}, 'ältere Körper-Form');
});

// ---------- HTTP ----------
function addSession(userId, extra = {}) {
  const sid = 'sitzung-' + userId + '-' + crypto.randomBytes(6).toString('hex');
  store.sessions()[crypto.createHash('sha256').update(sid).digest('hex')] = { userId, user: { id: userId, username: 't' }, guilds: [], exp: Date.now() + 600000, created: Date.now(), ...extra };
  return sid;
}
function request(method, p, { headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? null : Buffer.from(JSON.stringify(body));
    const req = http.request({
      host: '127.0.0.1', port: process.env.DASHBOARD_PORT, path: p, method,
      headers: { Host: `localhost:${process.env.DASHBOARD_PORT}`, ...(data ? { 'Content-Type': 'application/json', 'Content-Length': data.length } : {}), ...headers },
    }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => { let json = null; try { json = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { /* leer */ } resolve({ status: res.statusCode, json }); });
    });
    req.on('error', reject);
    if (data) req.write(data);
    req.end();
  });
}
const csrf = { 'X-XXL-Dashboard': '1' };
const as = (sid) => ({ Cookie: `xxl_sid=${sid}`, ...csrf });
const key = { Authorization: `Bearer ${process.env.DASHBOARD_KEY}` };
const G = `/api/guilds/${GID}`;

async function httpTests() {
  dashboard.start(client);
  await new Promise((r) => setTimeout(r, 200));

  console.log('Moderatoren-Zugriff');
  const mod = addSession(MOD), pleb = addSession(PLEB), manager = addSession(MANAGER);
  await atest('ohne freigegebene Rolle → 403 (wie bisher)', async () => {
    assert.equal((await request('GET', G, { headers: as(mod) })).status, 403);
  });
  store.guild(GID).dashboardAccess.roles = [{ roleId: ROLE_MOD, sections: ['cases', 'moderation'] }];
  await atest('mit Rolle: Server sichtbar (Teilzugriff), Konfiguration nur der freigegebenen Bereiche', async () => {
    const r = await request('GET', G, { headers: as(mod) });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.equal(r.json.access.partial, true);
    assert.deepEqual(r.json.access.views.sort(), ['cases', 'moderation']);
    assert.ok(r.json.config.moderation);
    for (const s of ['honeypot', 'antinuke', 'dashboardAccess', 'tickets', 'backups']) assert.equal(r.json.config[s], undefined, s);
    assert.equal(r.json.config.general.logChannel, undefined);
  });
  await atest('/api/me listet den Server mit Kennzeichen „partial“', async () => {
    const r = await request('GET', '/api/me', { headers: as(mod) });
    assert.equal(r.status, 200);
    const g = r.json.guilds.find((x) => x.id === GID);
    assert.ok(g && g.partial && g.botIn, JSON.stringify(r.json.guilds));
  });
  await atest('freigegebene Seiten erreichbar, andere nicht', async () => {
    assert.equal((await request('GET', `${G}/cases`, { headers: as(mod) })).status, 200);
    assert.equal((await request('GET', `${G}/warnings`, { headers: as(mod) })).status, 200);
    for (const p of ['/events', '/stats', '/levels', '/giveaways', '/backups', '/security', '/protection', '/appeals', '/modmail']) {
      assert.equal((await request('GET', G + p, { headers: as(mod) })).status, 403, p);
    }
    for (const s of ['general', 'honeypot', 'dashboardAccess', 'antinuke', 'backups', 'tickets']) {
      assert.equal((await request('PUT', `${G}/config/${s}`, { headers: as(mod), body: {} })).status, 403, s);
    }
    assert.equal((await request('PUT', `${G}/appearance`, { headers: as(mod), body: { bio: 'x' } })).status, 403);
    assert.equal((await request('POST', `${G}/message`, { headers: as(mod), body: { channelId: TEXT, embed: { title: 'x' } } })).status, 403);
  });
  await atest('Rechte-Prüfungen bleiben streng: Bann-Regel ohne eigenes Bann-Recht → 422', async () => {
    const r = await request('PUT', `${G}/config/moderation`, { headers: as(mod), body: { warnActions: [{ count: 3, action: 'ban' }] } });
    assert.equal(r.status, 422, JSON.stringify(r.json));
    assert.ok(r.json.errors.warnActions);
    const okr = await request('PUT', `${G}/config/moderation`, { headers: as(mod), body: { warnActions: [{ count: 3, action: 'timeout', minutes: 10 }] } });
    assert.equal(okr.status, 200, JSON.stringify(okr.json));
    assert.equal(okr.json.access.partial, true, 'Antwort bleibt gefiltert');
    assert.equal(okr.json.config.honeypot, undefined);
  });
  await atest('Fall löschen braucht Administrator, auch mit Zugriff auf Fälle', async () => {
    require('../src/features/cases').create(GID, { type: 'warn', user: { id: PLEB, tag: 'p' }, moderator: { id: MOD, tag: 'm' }, reason: 'r' });
    const id = require('../src/features/cases').list(GID).items[0].id;
    assert.equal((await request('DELETE', `${G}/cases/${id}`, { headers: as(mod) })).status, 403);
    assert.equal((await request('PUT', `${G}/cases/${id}`, { headers: as(mod), body: { reason: 'neu' } })).status, 200, 'eigener Fall');
    assert.equal((await request('DELETE', `${G}/cases/${id}`, { headers: key })).status, 200);
  });
  await atest('ohne Rolle weiterhin kein Zugriff; Rolle entzogen → sofort 403', async () => {
    assert.equal((await request('GET', G, { headers: as(pleb) })).status, 403);
    store.guild(GID).dashboardAccess.roles = [];
    assert.equal((await request('GET', `${G}/cases`, { headers: as(mod) })).status, 403);
  });
  await atest('Zugriff einstellen: Verwalter ja (Rolle darunter), Rolle darüber → 422', async () => {
    const okr = await request('PUT', `${G}/config/dashboardAccess`, { headers: as(manager), body: { roles: [{ roleId: ROLE_MOD, sections: ['cases'] }] } });
    assert.equal(okr.status, 200, JSON.stringify(okr.json));
    const r = await request('PUT', `${G}/config/dashboardAccess`, { headers: as(manager), body: { roles: [{ roleId: ROLE_HIGH, sections: ['cases'] }] } });
    assert.equal(r.status, 422);
    store.guild(GID).dashboardAccess.roles = [];
  });

  console.log('Aktive Sitzungen');
  const s1 = addSession(PLEB, { ua: 'Firefox · Windows' }), s2 = addSession(PLEB), other = addSession(MANAGER);
  await atest('Liste zeigt nur eigene Sitzungen, aktuelle markiert, keine Schlüssel', async () => {
    const r = await request('GET', '/api/me/sessions', { headers: as(s1) });
    assert.equal(r.status, 200);
    assert.ok(r.json.sessions.length >= 3, 'pleb, s1, s2');
    assert.equal(r.json.sessions.filter((x) => x.current).length, 1);
    assert.ok(r.json.sessions.every((x) => /^[0-9a-f]{24}$/.test(x.id)));
    const raw = JSON.stringify(r.json);
    for (const k of Object.keys(store.sessions())) assert.ok(!raw.includes(k), 'kein Hash in der Antwort');
  });
  await atest('fremde Sitzung abmelden → 404, sie bleibt bestehen', async () => {
    const theirs = (await request('GET', '/api/me/sessions', { headers: as(other) })).json.sessions[0].id;
    const r = await request('DELETE', `/api/me/sessions/${theirs}`, { headers: as(s1) });
    assert.equal(r.status, 404);
    assert.equal((await request('GET', '/api/me/sessions', { headers: as(other) })).status, 200);
  });
  await atest('ohne CSRF-Kopf → 403', async () => {
    const mine = (await request('GET', '/api/me/sessions', { headers: as(s1) })).json.sessions.find((x) => !x.current).id;
    assert.equal((await request('DELETE', `/api/me/sessions/${mine}`, { headers: { Cookie: `xxl_sid=${s1}` } })).status, 403);
    assert.equal((await request('POST', '/api/me/sessions/logout-others', { headers: { Cookie: `xxl_sid=${s1}` } })).status, 403);
  });
  await atest('eine eigene Sitzung abmelden, dann alle anderen', async () => {
    const list = (await request('GET', '/api/me/sessions', { headers: as(s1) })).json.sessions;
    const target = list.find((x) => !x.current);
    const r = await request('DELETE', `/api/me/sessions/${target.id}`, { headers: as(s1) });
    assert.equal(r.status, 200);
    assert.equal(r.json.sessions.length, list.length - 1);
    const r2 = await request('POST', '/api/me/sessions/logout-others', { headers: as(s1) });
    assert.equal(r2.status, 200);
    assert.equal(r2.json.sessions.length, 1);
    assert.equal(r2.json.sessions[0].current, true);
    assert.equal((await request('GET', '/api/me', { headers: as(s2) })).status, 401, 'andere Sitzung beendet');
    assert.equal((await request('GET', '/api/me/sessions', { headers: as(other) })).status, 200, 'fremdes Konto unberührt');
  });
  await atest('Besitzer-Schlüssel hat keine Sitzungen → 400', async () => {
    assert.equal((await request('GET', '/api/me/sessions', { headers: key })).status, 400);
  });

  console.log('Embed-Baukasten (Route)');
  await atest('Embed mit Link-Knopf wird gesendet', async () => {
    const r = await request('POST', `${G}/message`, { headers: key, body: { channelId: TEXT, embed: { title: 'Hallo', fields: [{ name: 'a', value: 'b' }] }, buttons: [{ label: 'Web', url: 'https://example.org' }] } });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    const p = sent.at(-1);
    assert.equal(p.embeds[0].data.title, 'Hallo');
    assert.equal(p.components[0].components[0].data.url, 'https://example.org/');
    assert.deepEqual(p.allowedMentions, { parse: [] });
  });
  await atest('ungültig → 422, nichts gesendet; Rollen-Ping ohne Recht → 422 (pingProblem)', async () => {
    const before = sent.length;
    assert.equal((await request('POST', `${G}/message`, { headers: key, body: { channelId: TEXT, embed: { title: 'x', image: 'http://x.org/a.png' } } })).status, 422);
    const r = await request('POST', `${G}/message`, { headers: as(manager), body: { channelId: TEXT, embed: { title: 'x' }, roleId: ROLE_LOW } });
    assert.equal(r.status, 422, JSON.stringify(r.json));
    assert.ok(r.json.errors.roleId);
    assert.equal(sent.length, before);
  });

  console.log('Backups und Entbannungs-Anträge');
  await atest('Backup wiederherstellen/löschen: nur Eigentümer oder Administrator', async () => {
    assert.equal((await request('POST', `${G}/backups/1700000000000/restore`, { headers: as(manager), body: { confirm: '1700000000000' } })).status, 403);
    assert.equal((await request('DELETE', `${G}/backups/1700000000000`, { headers: as(manager) })).status, 403);
    assert.equal((await request('DELETE', `${G}/backups/1700000000000`, { headers: as(addSession(ADMIN)) })).status, 404, 'Admin kommt durch (Backup fehlt)');
    assert.equal((await request('POST', `${G}/backups/1700000000000/restore`, { headers: as(addSession(ADMIN)), body: {} })).status, 422, 'ohne Bestätigung');
  });
  await atest('Appeal annehmen braucht „Mitglieder bannen“', async () => {
    const d = require('../src/features/appeals').data(GID);
    d.items['5'] = { caseId: 5, userId: ID(999), userTag: 'x', text: 'bitte', at: Date.now(), status: 'open', messageId: null, channelId: null };
    assert.equal((await request('POST', `${G}/appeals/5/accept`, { headers: as(manager) })).status, 403);
    assert.equal(d.items['5'].status, 'open');
    const r = await request('POST', `${G}/appeals/5/accept`, { headers: as(addSession(BANNER)) });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.equal(d.items['5'].status, 'accepted');
    assert.deepEqual(unbanned, [ID(999)]);
    assert.equal((await request('POST', `${G}/appeals/5/deny`, { headers: key })).status, 409, 'schon entschieden');
  });
  await atest('Anti-Nuke-Rollen zurückgeben: nur Eigentümer/Whitelist', async () => {
    assert.equal((await request('POST', `${G}/antinuke/${ID(999)}/restore`, { headers: as(manager) })).status, 403);
  });
  dashboard.stop();
}

httpTests().catch((err) => { failed++; console.log('  ✗ HTTP-Tests abgebrochen:', err.stack); }).finally(() => {
  console.log(`\n${passed} bestanden, ${failed} fehlgeschlagen`);
  setTimeout(() => process.exit(failed ? 1 : 0), 50);
});
