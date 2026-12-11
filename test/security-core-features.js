// Bereich 1 (Schutz): Anti-Nuke, Quarantäne, klebende Rollen, nativer Discord-AutoMod, Phishing-Liste.
// node test/security-core-features.js – läuft ohne Netz.
const assert = require('assert/strict');
const fs = require('fs');
const path = require('path');
const os = require('os');

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'xxlcoll-bot-security-core-'));

let passed = 0, failed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log('  ✓', name); } catch (err) { failed++; console.log('  ✗', name, '\n    ', String(err?.stack ?? err).split('\n').slice(0, 8).join('\n     ')); }
}

const { PermissionFlagsBits: F, AuditLogEvent: AL, AutoModerationRuleTriggerType: TT, AutoModerationActionType: AT } = require('discord.js');
const store = require('../src/lib/store');
const antinuke = require('../src/features/antinuke');
const quarantine = require('../src/features/quarantine');
const stickyroles = require('../src/features/stickyroles');
const nativeAutomod = require('../src/features/nativeautomod');
const phishing = require('../src/features/phishing');
const { punish, actionProblem, actionLabel } = require('../src/lib/punish');
const { scamReason } = require('../src/modules/automod');
const features = require('../src/features');

// ---------- Fakes ----------
let next = 100000000000000000n;
const snowflake = () => String(next++);
const BOT = '900000000000000001';
const OWNER = '900000000000000002';

function perms(...flags) {
  const bits = flags.reduce((a, b) => a | b, 0n);
  return {
    bitfield: bits,
    has(want) {
      if (bits & F.Administrator) return true;
      const list = Array.isArray(want) ? want : [want];
      return list.every((w) => (bits & BigInt(w)) === BigInt(w));
    },
  };
}

function fakeGuild() {
  const id = snowflake();
  const guild = {
    id, name: 'Testserver', ownerId: OWNER, vanityURLCode: null,
    roles: { cache: new Map() }, channels: { cache: new Map() }, members: { cache: new Map() },
    bans: [], deletedHooks: [], owner: null,
  };
  guild.roles.everyone = fakeRole(guild, { id, name: '@everyone', position: 0 });
  guild.roles.create = async (o) => fakeRole(guild, { name: o.name, position: 1 });
  guild.members.fetch = async (uid) => { const m = guild.members.cache.get(uid); if (!m) throw new Error('Unknown Member'); return m; };
  guild.members.ban = async (uid) => { guild.bans.push(uid); };
  guild.client = {
    user: { id: BOT },
    users: { fetch: async (uid) => ({ id: uid, tag: `user${uid.slice(-3)}` }) },
    deleteWebhook: async (wid) => { guild.deletedHooks.push(wid); },
    guilds: { cache: new Map([[id, guild]]) },
  };
  guild.fetchOwner = async () => guild.owner;
  guild.members.me = fakeMember(guild, { id: BOT, bot: true, roles: [fakeRole(guild, { name: 'Bot', position: 50, managed: true, editable: false })], perms: [F.Administrator] });
  store.guild(id).general.language = 'en';
  return guild;
}

function fakeRole(guild, o = {}) {
  const role = { id: o.id ?? snowflake(), name: o.name ?? 'Role', guild, position: o.position ?? 1, managed: o.managed ?? false,
    permissions: perms(...(o.perms ?? [])) };
  Object.defineProperty(role, 'editable', { get: () => o.editable ?? (role.position < (guild.members.me?.roles.highest.position ?? 99)) });
  guild.roles.cache.set(role.id, role);
  return role;
}

function fakeMember(guild, o = {}) {
  const id = o.id ?? snowflake();
  const cache = new Map((o.roles ?? []).map((r) => [r.id, r]));
  const m = {
    id, guild, dms: [], kicked: false, timeoutMs: null,
    user: { id, tag: `${o.name ?? 'user'}#0001`, username: o.name ?? 'user', bot: o.bot ?? false, displayAvatarURL: () => null },
    permissions: perms(...(o.perms ?? [])),
    communicationDisabledUntilTimestamp: o.timeoutUntil ?? null,
    roles: {
      cache,
      get highest() { return [...cache.values()].reduce((a, r) => (r.position > a.position ? r : a), guild.roles.everyone ?? { position: 0 }); },
      async set(ids) { cache.clear(); for (const rid of ids) { const r = guild.roles.cache.get(rid); if (r) cache.set(rid, r); } },
      async add(ids) { for (const rid of [].concat(ids)) { const r = guild.roles.cache.get(rid); if (r) cache.set(rid, r); } },
      async remove(ids) { for (const rid of [].concat(ids)) cache.delete(rid); },
    },
    async kick() { m.kicked = true; guild.members.cache.delete(id); },
    async timeout(ms) { m.timeoutMs = ms; },
    async send(p) { m.dms.push(p); },
  };
  const above = () => m.roles.highest.position < (guild.members.me?.roles.highest.position ?? 99) && id !== guild.ownerId;
  Object.defineProperty(m, 'kickable', { get: above });
  Object.defineProperty(m, 'bannable', { get: above });
  Object.defineProperty(m, 'moderatable', { get: above });
  guild.members.cache.set(id, m);
  return m;
}

function fakeChannel(guild, o = {}) {
  const ch = { id: o.id ?? snowflake(), guild, name: o.name ?? 'general', overwrites: new Map(), sent: [],
    isThread: () => false, isTextBased: () => true,
    permissionsFor: () => perms(...(o.botPerms ?? [F.Administrator])),
    send: async (p) => { ch.sent.push(p); return { id: snowflake() }; } };
  ch.permissionOverwrites = { cache: new Map(), edit: async (role, value) => { ch.overwrites.set(role.id ?? role, value); } };
  guild.channels.cache.set(ch.id, ch);
  return ch;
}

const entry = (action, executorId, targetId = snowflake()) => ({ action, executorId, targetId });

async function main() {
  // ---------- Anti-Nuke ----------
  console.log('Anti-Nuke');
  await test('Zählen im Zeitfenster: alte Ereignisse fallen heraus', () => {
    antinuke._reset();
    assert.equal(antinuke.track('g', 'u', 'ban', 1000, 60000).count, 1);
    assert.equal(antinuke.track('g', 'u', 'ban', 2000, 60000).count, 2);
    assert.equal(antinuke.track('g', 'u', 'kick', 2000, 60000).count, 1);   // je Typ getrennt
    assert.equal(antinuke.track('g', 'u', 'ban', 61500, 60000).count, 2);   // 1000 ist raus, 2000 noch drin
    assert.equal(antinuke.track('g', 'u', 'ban', 200000, 60000).count, 1);
    assert.equal(antinuke.track('g', 'other', 'ban', 70000, 60000).count, 1);
  });

  await test('Grenze überschritten → Rollen weg, gemerkt, Eigentümer bekommt DM mit Knopf', async () => {
    antinuke._reset();
    const g = fakeGuild();
    const owner = fakeMember(g, { id: OWNER, name: 'owner' });
    g.owner = owner;
    const admin = fakeRole(g, { name: 'Admin', position: 10, perms: [F.Administrator] });
    const fun = fakeRole(g, { name: 'Fun', position: 2 });
    const evil = fakeMember(g, { name: 'evil', roles: [admin, fun] });
    Object.assign(store.guild(g.id).antinuke, { enabled: true, action: 'strip' });
    for (let n = 1; n <= 3; n++) {
      const r = await antinuke.onEntry(entry(AL.ChannelDelete, evil.id), g);
      assert.equal(r.triggered, false, `Löschung ${n} darf noch nicht auslösen`);
    }
    const r = await antinuke.onEntry(entry(AL.ChannelDelete, evil.id), g);
    assert.equal(r.triggered, true);
    assert.equal(r.result.ok, true);
    assert.equal(evil.roles.cache.size, 0);
    assert.deepEqual(store.area('antinuke', g.id)[evil.id].roles.sort(), [admin.id, fun.id].sort());
    assert.equal(owner.dms.length, 1);
    assert.equal(owner.dms[0].components[0].components[0].data.custom_id, `antinuke:restore:${g.id}:${evil.id}`);
    const again = await antinuke.onEntry(entry(AL.ChannelDelete, evil.id), g);
    assert.equal(again.already, true);
    assert.equal(owner.dms.length, 1, 'keine zweite Meldung');
    assert.ok(store.events(g.id).some((e) => e.kind === 'antinuke'));
  });

  await test('Eigentümer, Bot selbst und Whitelist werden nie gestoppt; abgeschaltet = nichts', async () => {
    antinuke._reset();
    const g = fakeGuild();
    const friend = fakeMember(g, { name: 'friend', roles: [fakeRole(g, { position: 5 })] });
    const cfg = store.guild(g.id).antinuke;
    Object.assign(cfg, { enabled: true, whitelist: [friend.id], limits: { ...cfg.limits, ban: 1 } });
    for (const uid of [OWNER, BOT, friend.id]) {
      for (let n = 0; n < 5; n++) assert.equal(await antinuke.onEntry(entry(AL.MemberBanAdd, uid), g), null);
    }
    cfg.enabled = false;
    const other = fakeMember(g, { name: 'x' });
    for (let n = 0; n < 5; n++) assert.equal(await antinuke.onEntry(entry(AL.MemberBanAdd, other.id), g), null);
    cfg.enabled = true;
    store.guild(g.id).general.disabled = ['antinuke'];
    assert.equal(await antinuke.onEntry(entry(AL.MemberBanAdd, other.id), g), null);
    store.guild(g.id).general.disabled = [];
  });

  await test('Aktion ban/kick, Bots ebenso; Rangfolge: über dem Bot → nichts', async () => {
    antinuke._reset();
    const g = fakeGuild();
    const cfg = store.guild(g.id).antinuke;
    Object.assign(cfg, { enabled: true, action: 'ban', limits: { ...cfg.limits, kick: 1 } });
    const a = fakeMember(g, { name: 'a', roles: [fakeRole(g, { position: 3 })] });
    await antinuke.onEntry(entry(AL.MemberKick, a.id), g);
    const r = await antinuke.onEntry(entry(AL.MemberKick, a.id), g);
    assert.equal(r.result.ok, true);
    assert.deepEqual(g.bans, [a.id]);
    cfg.action = 'kick';
    const evilBot = fakeMember(g, { name: 'nukebot', bot: true, roles: [fakeRole(g, { position: 4 })] });
    await antinuke.onEntry(entry(AL.MemberKick, evilBot.id), g);
    const rb = await antinuke.onEntry(entry(AL.MemberKick, evilBot.id), g);
    assert.equal(rb.result.ok, true);
    assert.equal(evilBot.kicked, true);
    const high = fakeMember(g, { name: 'high', roles: [fakeRole(g, { position: 60, editable: false })] });
    await antinuke.onEntry(entry(AL.MemberKick, high.id), g);
    const rh = await antinuke.onEntry(entry(AL.MemberKick, high.id), g);
    assert.equal(rh.result.ok, false);
    assert.equal(high.kicked, false);
  });

  await test('Webhooks aus dem Ausbruch werden gelöscht (auch danach im Fenster)', async () => {
    antinuke._reset();
    const g = fakeGuild();
    const cfg = store.guild(g.id).antinuke;
    Object.assign(cfg, { enabled: true, action: 'strip' });
    const w = fakeMember(g, { name: 'w', roles: [fakeRole(g, { position: 3 })] });
    const ids = [snowflake(), snowflake(), snowflake(), snowflake(), snowflake()];
    for (const id of ids.slice(0, 4)) await antinuke.onEntry(entry(AL.WebhookCreate, w.id, id), g);
    assert.deepEqual(g.deletedHooks, ids.slice(0, 4));
    await antinuke.onEntry(entry(AL.WebhookCreate, w.id, ids[4]), g);
    assert.deepEqual(g.deletedHooks, ids);
  });

  await test('Bot hinzugefügt: kick-Modus kickt den neuen Bot, Eigentümer darf immer', async () => {
    antinuke._reset();
    const g = fakeGuild();
    Object.assign(store.guild(g.id).antinuke, { enabled: true, botAdd: 'kick' });
    const adder = fakeMember(g, { name: 'adder' });
    const newBot = fakeMember(g, { name: 'newbot', bot: true });
    const r = await antinuke.onEntry({ action: AL.BotAdd, executorId: adder.id, targetId: newBot.id, target: newBot.user }, g);
    assert.equal(r.kicked, true);
    const ownerBot = fakeMember(g, { name: 'okbot', bot: true });
    assert.equal(await antinuke.onEntry({ action: AL.BotAdd, executorId: OWNER, targetId: ownerBot.id }, g), null);
    store.guild(g.id).antinuke.botAdd = 'off';
    const b3 = fakeMember(g, { name: 'b3', bot: true });
    assert.equal(await antinuke.onEntry({ action: AL.BotAdd, executorId: adder.id, targetId: b3.id }, g), null);
    assert.equal(b3.kicked, false);
  });

  await test('Knopf „Rollen zurückgeben“: nur Eigentümer/Whitelist; gibt Rollen zurück', async () => {
    antinuke._reset();
    const g = fakeGuild();
    const owner = fakeMember(g, { id: OWNER, name: 'owner' });
    g.owner = owner;
    const mod = fakeRole(g, { name: 'Mod', position: 6, perms: [F.ManageMessages] });
    const victim = fakeMember(g, { name: 'victim', roles: [mod] });
    Object.assign(store.guild(g.id).antinuke, { enabled: true, action: 'strip', limits: { ...store.GUILD_DEFAULTS.antinuke.limits, roleDelete: 1 } });
    await antinuke.onEntry(entry(AL.RoleDelete, victim.id), g);
    await antinuke.onEntry(entry(AL.RoleDelete, victim.id), g);
    assert.equal(victim.roles.cache.size, 0);
    const replies = [];
    const fakeI = (user) => ({ user, locale: 'en-US', client: g.client, guild: null, message: { edit: async () => {} }, deferred: false, replied: false,
      reply: async (p) => replies.push(p), editReply: async (p) => replies.push(p), deferReply: async function () { this.deferred = true; } });
    const stranger = fakeMember(g, { name: 'stranger', perms: [F.Administrator] });
    await features.handleComponent({ ...fakeI(stranger.user), customId: `antinuke:restore:${g.id}:${victim.id}`, isModalSubmit: () => false, isButton: () => true });
    assert.match(replies.at(-1).embeds[0].data.description, /Only the server owner/);
    assert.equal(victim.roles.cache.size, 0);
    const i = { ...fakeI(owner.user), customId: `antinuke:restore:${g.id}:${victim.id}`, isModalSubmit: () => false, isButton: () => true };
    await features.handleComponent(i);
    assert.ok(victim.roles.cache.has(mod.id), 'Rolle zurück');
    assert.equal(Object.hasOwn(store.area('antinuke', g.id), victim.id), false);
  });

  await test('Einstellungen: Whitelist nur Eigentümer, Abschwächen nur Eigentümer/Whitelist, Aktion braucht eigenes Recht', () => {
    const g = fakeGuild();
    const before = structuredClone(store.guild(g.id).antinuke);
    before.enabled = true;
    const admin = fakeMember(g, { name: 'admin', perms: [F.ManageGuild, F.ManageRoles] });
    const lang = 'en';
    const change = (fn) => { const a = structuredClone(before); fn(a); return a; };
    assert.match(antinuke.settingsProblem(admin, g, before, change((a) => a.whitelist.push(admin.id)), lang), /Only the server owner/);
    assert.equal(antinuke.settingsProblem(null, g, before, change((a) => a.whitelist.push(admin.id)), lang), null);   // Bot-Besitzer-Schlüssel
    assert.match(antinuke.settingsProblem(admin, g, before, change((a) => { a.enabled = false; }), lang), /weaken/);
    assert.match(antinuke.settingsProblem(admin, g, before, change((a) => { a.limits.ban = 50; }), lang), /weaken/);
    assert.equal(antinuke.settingsProblem(admin, g, before, change((a) => { a.limits.ban = 2; }), lang), null);
    assert.match(antinuke.settingsProblem(admin, g, before, change((a) => { a.action = 'ban'; }), lang), /Ban Members|Ban/);
    assert.match(antinuke.settingsProblem(admin, g, before, change((a) => { a.limits.ban = 0; }), lang), /between/);
    const trusted = structuredClone(before);
    trusted.whitelist = [admin.id];
    assert.equal(antinuke.settingsProblem(admin, g, trusted, { ...structuredClone(trusted), enabled: false }, lang), null);
    assert.equal(antinuke.settingsProblem(fakeMember(g, { id: OWNER }), g, before, change((a) => { a.enabled = false; a.whitelist = ['123456789012345678']; }), lang), null);
  });

  await test('/antinuke: Whitelist nur durch den Eigentümer', async () => {
    const g = fakeGuild();
    const cmd = require('../src/commands/schutz').find((c) => c.data.name === 'antinuke');
    const admin = fakeMember(g, { name: 'admin', perms: [F.ManageGuild] });
    const out = [];
    const i = { guild: g, member: admin, user: admin.user, locale: 'en-US', out,
      options: { getSubcommandGroup: () => 'whitelist', getSubcommand: () => 'add', getUser: () => admin.user },
      reply: async (p) => out.push(p), editReply: async (p) => out.push(p) };
    await cmd.execute(i);
    assert.match(out[0].embeds[0].data.description, /Only the server owner/);
    assert.deepEqual(store.guild(g.id).antinuke.whitelist, []);
    const owner = fakeMember(g, { id: OWNER, name: 'owner' });
    await cmd.execute({ ...i, member: owner, user: owner.user });
    assert.deepEqual(store.guild(g.id).antinuke.whitelist, [admin.id]);
  });

  // ---------- Quarantäne ----------
  console.log('Quarantäne');
  await test('quarantine: Rolle anlegen, Kanäle sperren, Rollen merken + entfernen', async () => {
    const g = fakeGuild();
    const qch = fakeChannel(g, { name: 'quarantine' });
    const other = fakeChannel(g, { name: 'general' });
    const thread = fakeChannel(g, { name: 'thread' });
    thread.isThread = () => true;
    store.guild(g.id).quarantine.channelId = qch.id;
    const fun = fakeRole(g, { name: 'Fun', position: 2 });
    const booster = fakeRole(g, { name: 'Booster', position: 3, managed: true, editable: false });
    const m = fakeMember(g, { name: 'm', roles: [fun, booster] });
    const r = await quarantine.quarantine(m, 'test', 'mod');
    assert.equal(r.ok, true, r.detail);
    const roleId = store.guild(g.id).quarantine.roleId;
    assert.ok(roleId);
    assert.deepEqual([...m.roles.cache.keys()].sort(), [booster.id, roleId].sort());
    assert.deepEqual(other.overwrites.get(roleId), { ViewChannel: false });
    assert.equal(qch.overwrites.get(roleId).ViewChannel, true);
    assert.equal(thread.overwrites.size, 0);
    assert.deepEqual(store.area('quarantined', g.id)[m.id].roles, [fun.id]);
    // zweites Mal: gemerkte Rollen bleiben erhalten
    await quarantine.quarantine(m, 'again', 'mod');
    assert.deepEqual(store.area('quarantined', g.id)[m.id].roles, [fun.id]);
  });

  await test('release: Rollen zurück; Nicht-Eigentümer nur Rollen unter der eigenen', async () => {
    const g = fakeGuild();
    const low = fakeRole(g, { name: 'Low', position: 2 });
    const high = fakeRole(g, { name: 'High', position: 8 });
    const m = fakeMember(g, { name: 'm', roles: [low, high] });
    await quarantine.quarantine(m, 'x', null);
    const modRole = fakeRole(g, { name: 'Mod', position: 5 });
    const moderator = fakeMember(g, { name: 'mod', roles: [modRole] });
    const r = await quarantine.release(m, moderator);
    assert.equal(r.ok, true);
    assert.equal(r.restored, 1);
    assert.equal(r.skipped, 1);
    assert.deepEqual([...m.roles.cache.keys()], [low.id]);
    assert.equal(quarantine.isQuarantined(g.id, m.id), false);
    assert.equal((await quarantine.release(m, moderator)).ok, false);
  });

  await test('Eigentümer/Bot nicht, Bot ohne Rollen-Recht nicht', async () => {
    const g = fakeGuild();
    assert.equal((await quarantine.quarantine(fakeMember(g, { id: OWNER }), 'x')).ok, false);
    assert.equal((await quarantine.quarantine(g.members.me, 'x')).ok, false);
    g.members.me.permissions = perms(F.KickMembers);
    assert.equal((await quarantine.quarantine(fakeMember(g, { name: 'y' }), 'x')).ok, false);
  });

  await test('Strafe „quarantine“ in punish: Recht Rollen verwalten, Bezeichnung, Ausführung', async () => {
    const g = fakeGuild();
    assert.match(actionProblem({ permissions: perms(F.BanMembers) }, 'quarantine', 'en'), /Manage Roles/);
    assert.equal(actionProblem({ permissions: perms(F.ManageRoles) }, 'quarantine', 'en'), null);
    assert.match(actionLabel('quarantine', 'de'), /Quarantäne/);
    const m = fakeMember(g, { name: 'spammer', roles: [fakeRole(g, { position: 2 })] });
    const r = await punish(m, 'quarantine', { reason: 'honeypot', lang: 'en' });
    assert.equal(r.ok, true, r.detail);
    assert.match(r.detail, /Quarantine \(1 roles removed\)/);
    assert.ok(quarantine.isQuarantined(g.id, m.id));
  });

  await test('Honeypot und Automod bieten „quarantine“ an', () => {
    const cmds = require('../src/commands/schutz');
    const json = (n) => cmds.find((c) => c.data.name === n).data.toJSON();
    const hp = json('honeypot').options.find((o) => o.name === 'action').options.find((o) => o.name === 'action');
    assert.ok(hp.choices.some((c) => c.value === 'quarantine'));
    const am = json('automod').options.find((o) => o.name === 'compromised-action').options[0];
    assert.ok(am.choices.some((c) => c.value === 'quarantine'));
  });

  // ---------- Klebende Rollen ----------
  console.log('Klebende Rollen');
  await test('collect: Quarantäne, Timeout, feste Rollen; all = alle außer verwalteten', () => {
    const g = fakeGuild();
    const q = fakeRole(g, { name: 'Q', position: 1 });
    const vip = fakeRole(g, { name: 'VIP', position: 2 });
    const fun = fakeRole(g, { name: 'Fun', position: 2 });
    const managed = fakeRole(g, { name: 'Boost', position: 3, managed: true });
    const now = 1_000_000;
    const m = fakeMember(g, { name: 'm', roles: [q, vip, fun, managed], timeoutUntil: now + 3600000 });
    const cfg = { enabled: true, punishments: true, roles: [vip.id], all: false };
    const e = stickyroles.collect(m, cfg, q.id, false, now);
    assert.equal(e.quarantine, true);
    assert.equal(e.timeoutUntil, now + 3600000);
    assert.deepEqual(e.roles, [vip.id]);
    assert.deepEqual(stickyroles.collect(m, { ...cfg, all: true }, q.id, false, now).roles.sort(), [vip.id, fun.id].sort());
    const plain = fakeMember(g, { name: 'plain', roles: [fun] });
    assert.equal(stickyroles.collect(plain, cfg, q.id, false, now), null);
    assert.equal(stickyroles.collect(m, { ...cfg, punishments: false, roles: [] }, q.id, false, now), null);
  });

  await test('plan: nur vergebbare Rollen, Quarantäne-Rolle immer, Rest-Timeout, nach 30 Tagen nichts', () => {
    const g = fakeGuild();
    const q = fakeRole(g, { name: 'Q', position: 1 });
    const vip = fakeRole(g, { name: 'VIP', position: 2 });
    const admin = fakeRole(g, { name: 'Admin', position: 3, perms: [F.Administrator] });
    const now = 10_000_000_000;
    const p = stickyroles.plan({ roles: [vip.id, admin.id, 'gone'], quarantine: true, timeoutUntil: now + 60000, at: now - 1000 }, g, q.id, now);
    assert.deepEqual(p.roles, [vip.id, q.id]);
    assert.equal(p.timeoutMs, 60000);
    assert.equal(p.skipped, 2);
    assert.equal(stickyroles.plan({ roles: [vip.id], at: now - 31 * 86400000 }, g, q.id, now), null);
    assert.equal(stickyroles.plan({ roles: [], timeoutUntil: now - 5, at: now }, g, q.id, now).timeoutMs, 0);
  });

  await test('Verlassen + Wiederbeitritt: Quarantäne und Timeout kommen zurück', async () => {
    const g = fakeGuild();
    const fun = fakeRole(g, { name: 'Fun', position: 2 });
    const m = fakeMember(g, { name: 'evader', roles: [fun] });
    await quarantine.quarantine(m, 'x', null);
    m.communicationDisabledUntilTimestamp = Date.now() + 3600000;
    await stickyroles.onLeave(m);
    assert.ok(Object.hasOwn(store.area('stickyMembers', g.id), m.id));
    g.members.cache.delete(m.id);
    const back = fakeMember(g, { id: m.id, name: 'evader' });
    await stickyroles.onJoin(back);
    assert.ok(back.roles.cache.has(store.guild(g.id).quarantine.roleId));
    assert.ok(back.timeoutMs > 3500000 && back.timeoutMs <= 3600000);
    assert.equal(Object.hasOwn(store.area('stickyMembers', g.id), m.id), false);
  });

  // ---------- Nativer AutoMod ----------
  console.log('Nativer AutoMod');
  await test('validate: Grenzen von Discord', () => {
    const base = { keywords: [], allow: [], mentionLimit: 6 };
    assert.equal(nativeAutomod.validate(base), null);
    assert.match(nativeAutomod.validate({ ...base, keywords: ['x'.repeat(61)] }), /too long/);
    assert.match(nativeAutomod.validate({ ...base, keywords: Array.from({ length: 1001 }, (_, n) => `w${n}`) }), /at most 1000/);
    assert.match(nativeAutomod.validate({ ...base, allow: Array.from({ length: 101 }, (_, n) => `w${n}`) }), /at most 100/);
    assert.match(nativeAutomod.validate({ ...base, keywords: ['**'] }), /match everything/);
    assert.match(nativeAutomod.validate({ ...base, mentionLimit: 51 }), /Mention limit/);
    assert.match(nativeAutomod.validate({ ...base, keywords: [''] }), /empty/);
  });

  await test('buildRules: Wörter, Einladungen, Spam, Erwähnungen + Meldekanal; aus → keine', () => {
    const cfg = { enabled: true, keywords: ['Badword', '*scam*', 'badword'], allow: ['ok'], blockSpam: true, mentionLimit: 6, blockInvites: true, alertChannelId: '123456789012345678' };
    const r = nativeAutomod.buildRules(cfg, { lang: 'en', vanity: 'MyServer' });
    assert.deepEqual(Object.keys(r).sort(), ['invite', 'keyword', 'mention', 'spam']);
    assert.deepEqual(r.keyword.triggerMetadata.keywordFilter, ['badword', '*scam*']);
    assert.deepEqual(r.keyword.triggerMetadata.allowList, ['ok']);
    assert.equal(r.keyword.triggerType, TT.Keyword);
    assert.equal(r.invite.triggerType, TT.Keyword);
    assert.deepEqual(r.invite.triggerMetadata.allowList, ['discord.gg/myserver']);
    assert.equal(r.mention.triggerMetadata.mentionTotalLimit, 6);
    assert.ok(r.spam.actions.some((a) => a.type === AT.SendAlertMessage && a.metadata.channel === cfg.alertChannelId));
    assert.ok(r.spam.actions.some((a) => a.type === AT.BlockMessage));
    assert.ok(nativeAutomod.INVITE_REGEX.length <= 260);
    assert.deepEqual(nativeAutomod.buildRules({ ...cfg, enabled: false }), {});
    assert.deepEqual(Object.keys(nativeAutomod.buildRules({ enabled: true, keywords: [], blockSpam: false, mentionLimit: 0, blockInvites: false })), []);
  });

  await test('sync/off: nur eigene Regeln, Discord-Grenzen (6 Wort-Regeln, 1 Spam-Regel)', async () => {
    const g = fakeGuild();
    const rules = new Map();
    const add = (o, creatorId) => {
      const r = { id: snowflake(), creatorId, triggerType: o.triggerType, enabled: true, data: o,
        edit: async (x) => { r.data = { ...r.data, ...x }; r.edited = (r.edited ?? 0) + 1; return r; }, delete: async () => { rules.delete(r.id); } };
      rules.set(r.id, r);
      return r;
    };
    for (let n = 0; n < 5; n++) add({ triggerType: TT.Keyword }, 'someone');
    add({ triggerType: TT.Spam }, 'someone');
    g.autoModerationRules = { fetch: async () => new Map(rules), create: async (o) => add(o, BOT) };
    Object.assign(store.guild(g.id).nativeAutomod, { enabled: true, keywords: ['bad'], blockInvites: true, blockSpam: true, mentionLimit: 5 });
    const r1 = await nativeAutomod.sync(g, 'en');
    assert.equal(r1.ok, true, JSON.stringify(r1));
    assert.deepEqual(r1.created.sort(), ['keyword', 'mention']);
    assert.deepEqual(r1.skipped.sort(), ['invite', 'spam']);
    const ids = store.guild(g.id).nativeAutomod.ruleIds;
    assert.ok(ids.keyword && ids.mention && !ids.invite);
    const r2 = await nativeAutomod.sync(g, 'en');
    assert.deepEqual(r2.updated.sort(), ['keyword', 'mention']);
    assert.equal(rules.get(ids.keyword).edited, 1);
    store.guild(g.id).nativeAutomod.keywords = [];
    const r3 = await nativeAutomod.sync(g, 'en');
    assert.deepEqual(r3.deleted, ['keyword']);
    assert.deepEqual(r3.created, ['invite'], 'freier Platz → Einladungs-Regel');
    const off = await nativeAutomod.off(g, 'en');
    assert.equal(off.deleted, 2);
    assert.equal([...rules.values()].filter((x) => x.creatorId === BOT).length, 0);
    assert.equal(rules.size, 6, 'fremde Regeln bleiben');
    assert.equal(store.guild(g.id).nativeAutomod.enabled, false);
    g.members.me.permissions = perms(F.KickMembers);
    assert.match((await nativeAutomod.sync(g, 'en')).error, /Manage Server/);
  });

  // ---------- Phishing ----------
  console.log('Phishing-Liste');
  await test('Liste lesen: Zeilen und JSON, ungültige/geschützte Einträge fallen weg', () => {
    assert.deepEqual(phishing.parse('a.com\nb.org\n', 'lines'), ['a.com', 'b.org', '']);
    assert.deepEqual(phishing.parse('{"domains":["x.ru"]}', 'json'), ['x.ru']);
    assert.equal(phishing.normalize(' WWW.Steam-Gift.RU. '), 'steam-gift.ru');
    for (const bad of ['bit.ly/abc', 'royaljapan02.*', 'nitro-discordapp', 'discord.com', 'cdn.discord.com', 'vercel.app', 'x'.repeat(300) + '.com', 'usdсаsе.соm']) {
      assert.equal(phishing.normalize(bad), null, bad);
    }
    assert.equal(phishing.normalize('xn--80ak6aa92e.com'), 'xn--80ak6aa92e.com');
  });

  await test('Treffer: genaue Domain und Subdomains, nie übergeordnete oder offizielle Domains', () => {
    phishing.setDomains(['steamcommunlty.ru', 'free-nitro.gift', 'scam.vercel.app', 'github.io']);
    assert.equal(phishing.isListed('steamcommunlty.ru'), true);
    assert.equal(phishing.isListed('login.steamcommunlty.ru'), true);
    assert.equal(phishing.isListed('www.free-nitro.gift'), true);
    assert.equal(phishing.isListed('scam.vercel.app'), false, 'Hoster-Subdomains schützt PROTECTED');
    assert.equal(phishing.isListed('ru'), false);
    assert.equal(phishing.isListed('communlty.ru'), false);
    assert.equal(phishing.isListed('other.github.io'), false);
    assert.equal(phishing.isListed('discord.com'), false);
  });

  await test('Automod-Scam-Prüfung blockt Listen-Domains, außer erlaubte/offizielle', () => {
    phishing.setDomains(['evil-domain.xyz', 'discord.gg']);
    assert.match(scamReason('look https://evil-domain.xyz/abc', [], 'en', phishing.isListed), /phishing domain/);
    assert.equal(scamReason('look https://evil-domain.xyz/abc', ['evil-domain.xyz'], 'en', phishing.isListed), null);
    assert.equal(scamReason('look https://evil-domain.xyz/abc', [], 'en'), null, 'ohne Liste wie bisher');
    assert.equal(scamReason('join https://discord.gg/abc', [], 'en', phishing.isListed), null);
  });

  // ---------- Anmeldung ----------
  console.log('Anmeldung der Erweiterungen');
  await test('Befehle und Knopf-Präfix zugeordnet', () => {
    const m = features.mappings();
    assert.equal(m.settings.antinuke, 'antinuke');
    assert.equal(m.settings['automod-native'], 'protection');
    assert.equal(m.commands.quarantine, 'protection');
    assert.equal(m.components.antinuke, null);
    const names = new Set(require('../src/commands/schutz').map((c) => c.data.name));
    for (const n of ['antinuke', 'quarantine', 'automod-native']) assert.ok(names.has(n), n);
  });

  fs.rmSync(process.env.DATA_DIR, { recursive: true, force: true });
  console.log(`\n${passed} bestanden, ${failed} fehlgeschlagen`);
  process.exit(failed ? 1 : 0);
}

main();
