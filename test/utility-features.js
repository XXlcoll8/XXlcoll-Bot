// Bereich 4 (Werkzeuge): Sticky-Nachrichten, Zeitrollen, Auto-Threads, Auto-Veröffentlichen, Geburtstage.
// node test/utility-features.js – läuft ohne Netz und ohne Discord.
const assert = require('assert/strict');
const fs = require('fs');
const path = require('path');
const os = require('os');

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'xxlcoll-bot-utility-'));

let passed = 0, failed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log('  ✓', name); } catch (err) { failed++; console.log('  ✗', name, '\n    ', String(err?.stack ?? err).split('\n').slice(0, 8).join('\n     ')); }
}

const { ChannelType, PermissionFlagsBits: P } = require('discord.js');
const store = require('../src/lib/store');
if (typeof store.area !== 'function') {
  // store.js definiert area(), exportiert es aber (noch) nicht – Ersatz im Speicher, damit die Logik prüfbar bleibt.
  console.log('  ⚠ store.area ist nicht exportiert (Koordinator: in module.exports von src/lib/store.js ergänzen) – Test nutzt Ersatz');
  const mem = {};
  store.area = (name, guildId) => { mem[name] ??= {}; mem[name][guildId] ??= {}; return mem[name][guildId]; };
}
const features = require('../src/features');
const sticky = require('../src/features/sticky');
const temproles = require('../src/features/temproles');
const autothread = require('../src/features/autothread');
const autopublish = require('../src/features/autopublish');
const birthdays = require('../src/features/birthdays');
const { loadCommands } = require('../src/commands');

// ---------- Fakes ----------
let seq = 0;
const tick = () => new Promise((r) => setImmediate(r));

function fakeRole(guild, id, { position = 1, perms = 0n, editable = true, managed = false } = {}) {
  return {
    id, name: `role${id}`, guild, position, editable, managed, permissions: { bitfield: perms },
    comparePositionTo(o) { return this.position - o.position; },
  };
}

function fakeGuild(id, { tz = 'UTC', lang = 'en' } = {}) {
  const g = { id, name: `Guild ${id}`, ownerId: 'owner', roles: { cache: new Map() }, channels: { cache: new Map() }, actions: [] };
  g.members = {
    cache: new Map(),
    fetch: async (uid) => {
      const m = g.members.cache.get(uid);
      if (!m) { const e = new Error('Unknown Member'); e.code = 10007; throw e; }
      return m;
    },
  };
  g.roles.everyone = fakeRole(g, id, { position: 0 });
  g.members.me = { id: 'bot', permissions: { has: () => true }, roles: { highest: fakeRole(g, 'botrole', { position: 50 }) }, isCommunicationDisabled: () => false };
  const cfg = store.guild(id);
  cfg.general.timezone = tz;
  cfg.general.language = lang;
  cfg.general.disabled = [];
  return g;
}

function fakeMember(guild, id, { roles = [], perms = [], cache = true } = {}) {
  const rc = new Map(roles.map((r) => [r.id, r]));
  const m = {
    id, guild, user: { id, tag: `user${id}`, username: `user${id}`, bot: false }, displayName: `User ${id}`,
    roles: {
      cache: rc,
      get highest() { return [...rc.values()].sort((a, b) => b.position - a.position)[0] ?? guild.roles.everyone; },
      add: async (r) => { rc.set(r.id, r); guild.actions.push(['add', id, r.id]); },
      remove: async (r) => { rc.delete(r.id); guild.actions.push(['remove', id, r.id]); },
    },
    permissions: { has: (p) => perms.includes('all') || perms.includes(p) },
  };
  if (cache) guild.members.cache.set(id, m);
  return m;
}

function fakeChannel(guild, id, type = ChannelType.GuildText) {
  const ch = {
    id, name: `chan${id}`, guild, guildId: guild.id, type, sent: [], deleted: [],
    isTextBased: () => true, isThread: () => false,
    permissionsFor: () => ({ has: () => true }),
    send: async (p) => { const msg = { id: `m${++seq}`, ...p, delete: async () => { ch.deleted.push(msg.id); } }; ch.sent.push(msg); return msg; },
    messages: { delete: async (mid) => { ch.deleted.push(mid); } },
  };
  guild.channels.cache.set(id, ch);
  return ch;
}

const client = { user: { id: 'bot' }, guilds: { cache: new Map() } };
function fakeMessage(guild, channel, authorId, extra = {}) {
  return {
    id: `msg${++seq}`, guild, guildId: guild.id, channel, channelId: channel.id, inGuild: () => true,
    author: { id: authorId, bot: authorId === 'bot', username: `user${authorId}` }, member: { displayName: `User ${authorId}` },
    system: false, content: '', cleanContent: '', ...extra,
  };
}

async function main() {
  console.log('Anmeldung der Erweiterungen');
  await test('alle Befehle aus utility.js sind einem Modul zugeordnet', () => {
    const m = features.mappings();
    const cmds = require('../src/commands/utility').map((c) => c.data.name);
    for (const c of cmds) assert.ok(Object.hasOwn(m.commands, c) || Object.hasOwn(m.settings, c), `/${c} fehlt`);
    assert.equal(m.commands.temprole, 'utility');
    assert.equal(m.settings.birthday, 'birthdays');
    assert.ok(loadCommands().has('sticky'));
  });

  console.log('Sticky-Nachrichten');
  await test('Bremse: erst nach `every` Nachrichten, höchstens alle 15 s', () => {
    const now = 1_000_000;
    assert.equal(sticky.decide({ count: 0, lastPost: 0 }, 1, now).action, 'skip');
    assert.equal(sticky.decide({ count: 1, lastPost: 0 }, 1, now).action, 'post');
    const w = sticky.decide({ count: 1, lastPost: now - 5000 }, 1, now);
    assert.equal(w.action, 'wait');
    assert.equal(w.delay, 10000);
    assert.equal(sticky.decide({ count: 2, lastPost: 0 }, 3, now).action, 'skip');
    assert.equal(sticky.decide({ count: 3, lastPost: now - sticky.DEBOUNCE_MS }, 3, now).action, 'post');
  });
  await test('höchstens 10 je Server, Ändern geht auch dann', () => {
    const g = fakeGuild('900000000000000001');
    for (let n = 0; n < sticky.MAX; n++) assert.ok(sticky.upsert(g.id, `c${n}`, { content: 'x' }).created);
    assert.equal(sticky.upsert(g.id, 'c-extra', { content: 'x' }).error, 'max');
    const r = sticky.upsert(g.id, 'c3', { content: 'neu', embed: true, every: 999 });
    assert.equal(r.created, false);
    assert.equal(r.item.every, sticky.MAX_EVERY);
    assert.equal(sticky.items(g.id).length, sticky.MAX);
  });
  await test('neue Nachricht → neu posten, alte löschen; zweite innerhalb 15 s wartet; eigene zählen nicht', async () => {
    const g = fakeGuild('900000000000000002');
    const ch = fakeChannel(g, 'sc1');
    sticky.upsert(g.id, ch.id, { content: 'Regeln lesen! @everyone', every: 1 });
    await sticky.repost(ch);
    const first = sticky.find(g.id, ch.id).lastMessageId;
    assert.equal(ch.sent.length, 1);
    assert.deepEqual(ch.sent[0].allowedMentions, { parse: [] });
    // eigene Nachricht: nichts
    await sticky.onMessage(fakeMessage(g, ch, 'bot'), client);
    assert.equal(sticky._state.get(ch.id).count, 0);
    // fremde Nachricht direkt nach dem Posten → wartet (Timer), postet nicht sofort
    await sticky.onMessage(fakeMessage(g, ch, 'u1'), client);
    await tick();
    assert.equal(ch.sent.length, 1);
    const s = sticky._state.get(ch.id);
    assert.ok(s.timer, 'Timer gesetzt');
    clearTimeout(s.timer); s.timer = null;
    // nach Ablauf der Sperre → sofort posten, alte Sticky löschen
    s.lastPost = Date.now() - sticky.DEBOUNCE_MS - 1;
    await sticky.onMessage(fakeMessage(g, ch, 'u2'), client);
    await tick(); await tick();
    assert.equal(ch.sent.length, 2);
    assert.ok(ch.deleted.includes(first));
    assert.equal(sticky.find(g.id, ch.id).lastMessageId, ch.sent[1].id);
    // Modul aus → nichts
    store.guild(g.id).general.disabled = ['utility'];
    const before = s.count;
    await sticky.onMessage(fakeMessage(g, ch, 'u3'), client);
    assert.equal(s.count, before);
    store.guild(g.id).general.disabled = [];
    await sticky.remove(g, ch.id);
    assert.equal(sticky.find(g.id, ch.id), null);
  });
  await test('Embed-Variante nutzt Server-Farbe und Fußzeile', () => {
    const g = fakeGuild('900000000000000003');
    store.guild(g.id).general.color = 0x123456;
    store.guild(g.id).general.footer = 'Mein Server';
    const p = sticky.payload(g, { content: 'Hallo', embed: true });
    assert.equal(p.embeds[0].data.color, 0x123456);
    assert.equal(p.embeds[0].data.footer.text, 'Mein Server');
  });

  console.log('Zeitrollen');
  const tg = fakeGuild('900000000000000010');
  const safe = fakeRole(tg, 'r-safe', { position: 5 });
  const danger = fakeRole(tg, 'r-danger', { position: 4, perms: P.ManageMessages });
  const high = fakeRole(tg, 'r-high', { position: 20 });
  const modRole = fakeRole(tg, 'r-mod', { position: 10 });
  for (const r of [safe, danger, high, modRole]) tg.roles.cache.set(r.id, r);
  const actor = fakeMember(tg, 'mod', { roles: [modRole], perms: [P.ManageRoles] });
  const target = fakeMember(tg, 'target');
  await test('gefährliche Rolle wird abgelehnt (auch für Moderatoren)', async () => {
    const res = await temproles.add({ guild: tg, actor, member: target, role: danger, ms: 3600000 });
    assert.ok(res.error && /permissions|Rechte|manage|never/i.test(res.error), res.error);
    assert.ok(!target.roles.cache.has(danger.id));
  });
  await test('Rolle über der eigenen / ohne „Rollen verwalten“ abgelehnt', async () => {
    assert.ok((await temproles.add({ guild: tg, actor, member: target, role: high, ms: 3600000 })).error);
    const noPerm = fakeMember(tg, 'noperm', { roles: [modRole] });
    assert.ok((await temproles.add({ guild: tg, actor: noPerm, member: target, role: safe, ms: 3600000 })).error);
  });
  await test('Dauer außerhalb 1 min … 365 d abgelehnt', async () => {
    assert.ok((await temproles.add({ guild: tg, actor, member: target, role: safe, ms: 1000 })).error);
    assert.ok((await temproles.add({ guild: tg, actor, member: target, role: safe, ms: 400 * 86400000 })).error);
  });
  await test('vergeben → läuft ab → Ticker nimmt sie weg (Neustart-fest über store)', async () => {
    const now = Date.UTC(2026, 11, 9, 12);
    const res = await temproles.add({ guild: tg, actor, member: target, role: safe, ms: 2 * 3600000, now });
    assert.ok(!res.error, res.error);
    assert.ok(target.roles.cache.has(safe.id));
    assert.equal(store.area('tempRoles', tg.id)[temproles.key(target.id, safe.id)].until, now + 2 * 3600000);
    assert.equal(await temproles.expire(tg, now + 3600000), 0);
    assert.ok(target.roles.cache.has(safe.id));
    assert.equal(await temproles.expire(tg, now + 2 * 3600000 + 1), 1);
    assert.ok(!target.roles.cache.has(safe.id));
    assert.equal(temproles.entries(tg.id).length, 0);
  });
  await test('dauerhaft vorhandene Rolle wird nicht zur Zeitrolle', async () => {
    const m = fakeMember(tg, 'perm', { roles: [safe] });
    assert.ok((await temproles.add({ guild: tg, actor, member: m, role: safe, ms: 3600000 })).error);
  });
  await test('inzwischen gefährliche Rolle wird beim Ablauf nicht angefasst', async () => {
    const r = fakeRole(tg, 'r-later', { position: 3 });
    tg.roles.cache.set(r.id, r);
    const m = fakeMember(tg, 'm-later');
    const now = Date.UTC(2026, 11, 9, 12);
    assert.ok(!(await temproles.add({ guild: tg, actor, member: m, role: r, ms: 60000, now })).error);
    r.permissions.bitfield = P.Administrator;
    await temproles.expire(tg, now + 120000);
    assert.ok(m.roles.cache.has(r.id), 'Rolle bleibt (nicht grantable)');
    assert.equal(temproles.entries(tg.id).length, 0, 'Eintrag entfernt');
  });
  await test('höchstens 500 je Server', async () => {
    const g = fakeGuild('900000000000000011');
    const r = fakeRole(g, 'rr', { position: 2 });
    const a = fakeMember(g, 'a', { roles: [fakeRole(g, 'ra', { position: 9 })], perms: [P.ManageRoles] });
    const area = store.area('tempRoles', g.id);
    for (let n = 0; n < temproles.MAX; n++) area[`x${n}:rr`] = { userId: `x${n}`, roleId: 'rr', until: Date.now() + 1e9 };
    const res = await temproles.add({ guild: g, actor: a, member: fakeMember(g, 'neu'), role: r, ms: 3600000 });
    assert.ok(res.error && res.error.includes('500'), res.error);
  });

  console.log('Auto-Threads');
  await test('Namensvorlage {user} {date}, sonst Nachrichtenanfang, sonst Autor', () => {
    assert.equal(autothread.threadName('Frage von {user} am {date}', { content: 'egal', user: 'Alice', date: '2026-12-09' }), 'Frage von Alice am 2026-12-09');
    const long = 'Das ist eine ziemlich lange Nachricht,\n die mehr als fünfzig Zeichen hat und weitergeht';
    const n = autothread.threadName(null, { content: long, user: 'Bob', date: 'x' });
    assert.ok(n.length <= 50 && !n.includes('\n') && n.startsWith('Das ist eine ziemlich lange Nachricht, die'), n);
    assert.equal(autothread.threadName(null, { content: '   ', user: 'Bob', date: 'x' }), 'Bob');
    assert.ok(autothread.threadName('{user}'.repeat(30), { user: 'abcdefgh', date: 'x' }).length <= 100);
  });
  await test('neue Nachricht bekommt Thread mit Archivzeit; Bots/Threads nicht', async () => {
    const g = fakeGuild('900000000000000020', { tz: 'Europe/Berlin' });
    const ch = fakeChannel(g, 'at1');
    autothread.upsert(g.id, ch.id, { name: '{user}', archiveMinutes: 4320 });
    const started = [];
    const msg = fakeMessage(g, ch, 'u1', { content: 'Hallo', cleanContent: 'Hallo', startThread: async (o) => { started.push(o); } });
    await autothread.onMessage(msg);
    assert.deepEqual(started, [{ name: 'User u1', autoArchiveDuration: 4320 }]);
    await autothread.onMessage(fakeMessage(g, ch, 'bot', { startThread: async (o) => { started.push(o); } }));
    assert.equal(started.length, 1);
    assert.equal(autothread.upsert(g.id, ch.id, { archiveMinutes: 77 }).item.archiveMinutes, autothread.DEFAULT_ARCHIVE);
  });

  console.log('Auto-Veröffentlichen');
  await test('10 je Kanal und Stunde, dann überspringen und nur einmal melden', () => {
    const t0 = 5_000_000;
    for (let n = 0; n < autopublish.LIMIT; n++) assert.equal(autopublish.take('ap-a', t0 + n), 'ok');
    assert.equal(autopublish.take('ap-a', t0 + 100), 'limited-first');
    assert.equal(autopublish.take('ap-a', t0 + 200), 'limited');
    assert.equal(autopublish.take('ap-b', t0 + 200), 'ok', 'anderer Kanal unabhängig');
    assert.equal(autopublish.take('ap-a', t0 + autopublish.WINDOW_MS + 1), 'ok', 'nach einer Stunde wieder frei');
  });
  await test('veröffentlicht fremde Nachrichten, eigene nicht, 11. übersprungen', async () => {
    const g = fakeGuild('900000000000000030');
    const ch = fakeChannel(g, 'ap1', ChannelType.GuildAnnouncement);
    assert.ok(autopublish.add(g.id, ch.id).created);
    let published = 0;
    const mk = (author) => fakeMessage(g, ch, author, { crosspostable: true, crosspost: async () => { published++; } });
    await autopublish.onMessage(mk('bot'), client);
    assert.equal(published, 0);
    for (let n = 0; n < 11; n++) await autopublish.onMessage(mk('u1'), client);
    assert.equal(published, autopublish.LIMIT);
    const events = store.events(g.id).filter((e) => /Auto-publish/.test(e.title));
    assert.equal(events.length, 1, 'genau eine Meldung');
    const textCh = fakeChannel(g, 'ap2', ChannelType.GuildText);
    autopublish.add(g.id, textCh.id);
    await autopublish.onMessage(fakeMessage(g, textCh, 'u1', { crosspostable: true, crosspost: async () => { published++; } }), client);
    assert.equal(published, autopublish.LIMIT, 'nur Ankündigungskanäle');
  });

  console.log('Geburtstage');
  await test('Datum prüfen (29.2. ohne Jahr erlaubt, mit Nicht-Schaltjahr nicht)', () => {
    assert.ok(birthdays.validDate(29, 2));
    assert.ok(birthdays.validDate(29, 2, 2000, 2026));
    assert.ok(!birthdays.validDate(29, 2, 2001, 2026));
    assert.ok(!birthdays.validDate(31, 4));
    assert.ok(!birthdays.validDate(1, 13));
    assert.ok(!birthdays.validDate(1, 1, 2030, 2026));
  });
  await test('Zeitpunkt in der Server-Zeitzone (Auckland ist Berlin einen Tag voraus)', () => {
    const recs = { u1: { d: 10, m: 12 } };
    const at = (iso) => Date.parse(iso);
    // 2026-12-09 20:00 UTC = 10.12. 09:00 in Auckland (UTC+13)
    assert.equal(birthdays.due(recs, at('2026-12-09T20:00:00Z'), 'Pacific/Auckland', 9).length, 1);
    assert.equal(birthdays.due(recs, at('2026-12-09T19:59:00Z'), 'Pacific/Auckland', 9).length, 0, 'vor 9 Uhr');
    assert.equal(birthdays.due(recs, at('2026-12-09T20:00:00Z'), 'Europe/Berlin', 9).length, 0, 'in Berlin noch der 9.');
    assert.equal(birthdays.due(recs, at('2026-12-10T08:00:00Z'), 'Europe/Berlin', 9).length, 1, '09:00 Berlin');
  });
  await test('29. Februar: in Nicht-Schaltjahren am 28. Februar', () => {
    const recs = { u1: { d: 29, m: 2 } };
    const at = (iso) => Date.parse(iso);
    assert.equal(birthdays.due(recs, at('2027-02-28T10:00:00Z'), 'UTC', 9).length, 1);
    assert.equal(birthdays.due(recs, at('2027-03-01T10:00:00Z'), 'UTC', 9).length, 0);
    assert.equal(birthdays.due(recs, at('2028-02-28T10:00:00Z'), 'UTC', 9).length, 0, 'Schaltjahr: nicht am 28.');
    assert.equal(birthdays.due(recs, at('2028-02-29T10:00:00Z'), 'UTC', 9).length, 1);
    assert.equal(birthdays.daysUntil(recs.u1, at('2027-02-01T10:00:00Z'), 'UTC'), 27);
    assert.equal(birthdays.daysUntil(recs.u1, at('2028-02-01T10:00:00Z'), 'UTC'), 28);
  });
  await test('Liste: nächste zuerst', () => {
    const recs = { a: { d: 1, m: 1 }, b: { d: 15, m: 12 }, c: { d: 9, m: 12 } };
    const list = birthdays.upcoming(recs, Date.parse('2026-12-09T10:00:00Z'), 'UTC', 10);
    assert.deepEqual(list.map((x) => [x.userId, x.days]), [['c', 0], ['b', 6], ['a', 23]]);
  });

  const bg = fakeGuild('900000000000000040', { tz: 'Europe/Berlin', lang: 'de' });
  const bch = fakeChannel(bg, 'bday');
  const brole = fakeRole(bg, 'r-bday', { position: 3 });
  bg.roles.cache.set(brole.id, brole);
  const bcfg = store.guild(bg.id).birthdays;
  bcfg.channelId = bch.id; bcfg.roleId = brole.id; bcfg.hour = 9;
  const kid = fakeMember(bg, 'kid');
  const NOW = Date.parse('2026-12-10T08:30:00Z');   // 09:30 in Berlin
  await test('Glückwunsch postet einmal, pingt nur das Geburtstagskind, Alter nur mit Jahr', async () => {
    assert.ok(!birthdays.setBirthday(bg.id, kid.id, 10, 12, 2000, NOW).error);
    fakeMember(bg, 'other');
    birthdays.setBirthday(bg.id, 'other', 11, 12, null, NOW);
    assert.equal(await birthdays.celebrate(bg, NOW), 1);
    assert.equal(bch.sent.length, 1);
    const p = bch.sent[0];
    assert.equal(p.content, '<@kid>');
    assert.deepEqual(p.allowedMentions, { users: ['kid'], parse: [] });
    assert.ok(p.embeds[0].data.description.includes('26'), p.embeds[0].data.description);
    assert.ok(p.embeds[0].data.description.includes('Geburtstag'), 'Server-Sprache de');
  });
  await test('kein Doppelpost (gleicher Tag, auch nach Datumswechsel des Nutzers)', async () => {
    assert.equal(await birthdays.celebrate(bg, NOW + 10 * 60000), 0);
    assert.equal(await birthdays.celebrate(bg, NOW + 5 * 3600000), 0);
    // Datum auf morgen umstellen → trotzdem nicht erneut feiern
    birthdays.setBirthday(bg.id, kid.id, 11, 12, null, NOW);
    assert.equal(birthdays.due(birthdays.records(bg.id), NOW + 86400000, 'Europe/Berlin', 9).some((x) => x.userId === 'kid'), false);
    assert.equal(bch.sent.length, 1);
  });
  await test('Geburtstagsrolle für 24 h, danach entfernt', async () => {
    assert.ok(kid.roles.cache.has(brole.id));
    assert.equal(birthdays.records(bg.id).kid.role.until, NOW + birthdays.ROLE_MS);
    await birthdays.removeRoles(bg, NOW + 23 * 3600000);
    assert.ok(kid.roles.cache.has(brole.id), 'nach 23 h noch da');
    await birthdays.removeRoles(bg, NOW + birthdays.ROLE_MS);
    assert.ok(!kid.roles.cache.has(brole.id), 'nach 24 h weg');
    assert.equal(birthdays.records(bg.id).kid.role, undefined);
  });
  await test('gefährliche Geburtstagsrolle wird nie vergeben; ausgetretene Mitglieder werden gelöscht', async () => {
    const g = fakeGuild('900000000000000041');
    const ch = fakeChannel(g, 'b2');
    const bad = fakeRole(g, 'r-bad', { position: 2, perms: P.KickMembers });
    g.roles.cache.set(bad.id, bad);
    Object.assign(store.guild(g.id).birthdays, { channelId: ch.id, roleId: bad.id, hour: 0 });
    const m = fakeMember(g, 'm1');
    const now = Date.parse('2026-12-09T10:00:00Z');
    birthdays.setBirthday(g.id, 'm1', 9, 12, null, now);
    birthdays.setBirthday(g.id, 'gone', 9, 12, null, now);
    assert.equal(await birthdays.celebrate(g, now), 1);
    assert.ok(!m.roles.cache.has(bad.id));
    assert.equal(ch.sent.length, 1);
    assert.ok(!ch.sent[0].embeds[0].data.description.includes('{age}'));
    assert.equal(Object.hasOwn(birthdays.records(g.id), 'gone'), false);
  });
  await test('Modul aus → keine Glückwünsche, Rollen-Ablauf läuft weiter', async () => {
    const g = fakeGuild('900000000000000042');
    const ch = fakeChannel(g, 'b3');
    Object.assign(store.guild(g.id).birthdays, { channelId: ch.id, hour: 0 });
    store.guild(g.id).general.disabled = ['birthdays'];
    fakeMember(g, 'm1');
    birthdays.setBirthday(g.id, 'm1', 9, 12, null);
    const c = { user: { id: 'bot' }, guilds: { cache: new Map([[g.id, g]]) } };
    await birthdays.tick(c, Date.parse('2026-12-09T10:00:00Z'));
    assert.equal(ch.sent.length, 0);
  });

  console.log(`\n${passed} bestanden, ${failed} fehlgeschlagen`);
  process.exit(failed ? 1 : 0);
}

main();
