// Tests für Bereich 2 „Sicherung & Prüfung“ (Backups, Sicherheits-Check, Einladungs-Tracking, Advisories): node test/security-tools-features.js
const assert = require('assert/strict');
const fs = require('fs');
const path = require('path');
const os = require('os');

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'xxlcoll-bot-sectools-'));

let passed = 0, failed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log('  ✓', name); } catch (err) { failed++; console.log('  ✗', name, '\n    ', String(err.stack ?? err.message).split('\n').slice(0, 6).join('\n     ')); }
}

const { PermissionFlagsBits: F, PermissionsBitField, ChannelType, OverwriteType } = require('discord.js');
const store = require('../src/lib/store');
const i18n = require('../src/lib/i18n');
const backup = require('../src/features/backup');
const securitycheck = require('../src/features/securitycheck');
const invites = require('../src/features/invites');
const advisories = require('../src/features/advisories');

backup._setDelay(0);
let seq = 0;
const snowflake = () => String(200000000000000000n + BigInt(++seq));
const perms = (...flags) => new PermissionsBitField(flags);

// ---------- Attrappen ----------
function fakeGuild(o = {}) {
  const id = snowflake();
  const calls = { deleted: [], created: [], edits: [], overwrites: [], rolePerms: [], sent: [] };
  const guild = {
    id, name: o.name ?? 'Testserver', ownerId: snowflake(), verificationLevel: o.verificationLevel ?? 2, defaultMessageNotifications: 1,
    explicitContentFilter: o.explicitContentFilter ?? 2, mfaLevel: o.mfaLevel ?? 1, afkTimeout: 300, afkChannelId: null, systemChannelId: null, rulesChannelId: null,
    premiumTier: 0, features: [], vanityURLCode: null, calls,
    roles: { cache: new Map() }, channels: { cache: new Map() }, members: { cache: new Map() },
  };
  guild.edit = async (e) => { calls.edits.push(e); };
  guild.setVerificationLevel = async (lvl) => { calls.edits.push({ verificationLevel: lvl }); guild.verificationLevel = lvl; };
  guild.setExplicitContentFilter = async (lvl) => { calls.edits.push({ explicitContentFilter: lvl }); guild.explicitContentFilter = lvl; };
  guild.roles.create = async (opt) => {
    const r = fakeRole(guild, { name: opt.name, perms: opt.permissions, position: 1 });
    calls.created.push(['role', opt.name]);
    return r;
  };
  guild.channels.create = async (opt) => {
    const c = fakeChannel(guild, { name: opt.name, type: opt.type, parentId: opt.parent ?? null });
    for (const ow of opt.permissionOverwrites ?? []) c.permissionOverwrites.cache.set(ow.id, { id: ow.id, type: ow.type, allow: new PermissionsBitField(ow.allow), deny: new PermissionsBitField(ow.deny) });
    calls.created.push(['channel', opt.name, opt.parent ?? null]);
    return c;
  };
  fakeRole(guild, { id, name: '@everyone', position: 0, perms: o.everyonePerms ?? [F.ViewChannel, F.SendMessages] });
  const botRole = fakeRole(guild, { name: 'XXlcoll Bot', position: o.botPosition ?? 10, managed: true, perms: o.botPerms ?? [F.Administrator] });
  guild.members.me = fakeMember(guild, { perms: o.botPerms ?? [F.Administrator], position: o.botPosition ?? 10, roles: [botRole] });
  store.guild(id).general.language = 'en';
  return guild;
}
function fakeRole(guild, o = {}) {
  const role = {
    id: o.id ?? snowflake(), guild, name: o.name ?? 'Rolle', color: o.color ?? 0, hoist: false, mentionable: false,
    permissions: new PermissionsBitField(o.perms ?? []), position: o.position ?? 1, managed: o.managed ?? false,
    iconURL: () => null, unicodeEmoji: null,
    setPermissions: async (p) => { guild.calls.rolePerms.push([role.name, BigInt(p)]); role.permissions = new PermissionsBitField(BigInt(p)); },
    delete: async () => { guild.calls.deleted.push(['role', role.name]); },
  };
  guild.roles.cache.set(role.id, role);
  if (role.id === guild.id) guild.roles.everyone = role;
  return role;
}
function fakeChannel(guild, o = {}) {
  const ch = {
    id: o.id ?? snowflake(), guild, name: o.name ?? 'chat', type: o.type ?? ChannelType.GuildText, topic: o.topic ?? null, nsfw: false,
    rateLimitPerUser: 0, bitrate: o.type === ChannelType.GuildVoice ? 64000 : undefined, userLimit: 0, parentId: o.parentId ?? null,
    rawPosition: guild.channels.cache.size,
    permissionOverwrites: { cache: new Map() },
    isTextBased: () => (o.type ?? ChannelType.GuildText) === ChannelType.GuildText,
    isThread: () => false,
    delete: async () => { guild.calls.deleted.push(['channel', ch.name]); },
    send: async (p) => { guild.calls.sent.push(p); },
    permissionsFor: (who) => {
      const base = who.permissions ?? who.roles?.highest?.permissions ?? new PermissionsBitField();
      if (base.has(F.Administrator)) return new PermissionsBitField(PermissionsBitField.All);
      let bits = BigInt(base.bitfield);
      const ow = ch.permissionOverwrites.cache.get(guild.id);
      if (ow) bits = (bits & ~BigInt(ow.deny.bitfield)) | BigInt(ow.allow.bitfield);
      return new PermissionsBitField(bits);
    },
  };
  ch.permissionOverwrites.create = async (target, opts, extra) => {
    const allow = new PermissionsBitField(Object.entries(opts).filter(([, v]) => v === true).map(([k]) => F[k]));
    const deny = new PermissionsBitField(Object.entries(opts).filter(([, v]) => v === false).map(([k]) => F[k]));
    ch.permissionOverwrites.cache.set(target, { id: target, type: extra?.type, allow, deny });
    guild.calls.overwrites.push([ch.name, target]);
  };
  ch.permissionOverwrites.edit = async (target, opts) => {
    const cur = ch.permissionOverwrites.cache.get(target);
    let allow = BigInt(cur?.allow.bitfield ?? 0n), deny = BigInt(cur?.deny.bitfield ?? 0n);
    for (const [k, v] of Object.entries(opts)) {
      allow &= ~F[k]; deny &= ~F[k];
      if (v === true) allow |= F[k]; if (v === false) deny |= F[k];
    }
    ch.permissionOverwrites.cache.set(target, { id: target, type: OverwriteType.Role, allow: new PermissionsBitField(allow), deny: new PermissionsBitField(deny) });
    guild.calls.overwrites.push([ch.name, target]);
  };
  guild.channels.cache.set(ch.id, ch);
  return ch;
}
function fakeMember(guild, o = {}) {
  const id = o.id ?? snowflake();
  const m = {
    id, guild, permissions: new PermissionsBitField(o.perms ?? []),
    user: { id, username: o.name ?? 'nutzer', tag: o.name ?? 'nutzer', bot: o.bot ?? false, createdTimestamp: o.created ?? Date.now() - 365 * 86400000, displayAvatarURL: () => null },
    roles: { cache: new Map((o.roles ?? []).map((r) => [r.id, r])), highest: { position: o.position ?? 1 } },
  };
  guild.members.cache.set(id, m);
  return m;
}

// Typischer Server: Kategorie, zwei Kanäle (einer mit Rechten), Rollen unter/über dem Bot
function richGuild() {
  const g = fakeGuild();
  const mod = fakeRole(g, { name: 'Mods', position: 5, perms: [F.KickMembers, F.ManageMessages] });
  const member = fakeRole(g, { name: 'Member', position: 2, perms: [F.ViewChannel, F.SendMessages] });
  const admin = fakeRole(g, { name: 'Owner-Team', position: 20, perms: [F.Administrator] });
  const cat = fakeChannel(g, { name: 'Info', type: ChannelType.GuildCategory });
  const rules = fakeChannel(g, { name: 'rules', parentId: cat.id, topic: 'Regeln' });
  const staff = fakeChannel(g, { name: 'staff', parentId: cat.id });
  staff.permissionOverwrites.cache.set(g.id, { id: g.id, type: OverwriteType.Role, allow: perms(), deny: perms(F.ViewChannel) });
  staff.permissionOverwrites.cache.set(mod.id, { id: mod.id, type: OverwriteType.Role, allow: perms(F.ViewChannel), deny: perms() });
  const voice = fakeChannel(g, { name: 'Talk', type: ChannelType.GuildVoice });
  g.rulesChannelId = rules.id;
  return { g, mod, member, admin, cat, rules, staff, voice };
}

(async () => {
  console.log('Backups');
  await test('Schnappschuss: Rollen, Kanäle mit Berechtigungen, Einstellungen, Bot-Konfiguration', () => {
    const { g, staff, mod } = richGuild();
    store.guild(g.id).logChannel = staff.id;
    const s = backup.snapshot(g);
    assert.equal(s.roles.length, 5);                           // @everyone, Bot, Mods, Member, Owner-Team
    assert.ok(s.roles.find((r) => r.everyone));
    assert.equal(s.roles[0].name, 'Owner-Team');               // nach Position absteigend
    assert.equal(typeof s.roles[0].permissions, 'string');
    assert.equal(s.channels[0].type, ChannelType.GuildCategory);   // Kategorien zuerst
    const st = s.channels.find((c) => c.name === 'staff');
    assert.equal(st.parentName, 'Info');
    assert.deepEqual(st.overwrites.map((o) => o.name).sort(), ['@everyone', 'Mods']);
    assert.equal(st.overwrites.find((o) => o.id === mod.id).allow, String(F.ViewChannel));
    assert.equal(s.settings.rulesChannelName, 'rules');
    assert.equal(s.config.logChannel, staff.id);
    assert.doesNotThrow(() => JSON.stringify(s));               // keine BigInts
  });

  await test('create/list/info + nur die neuesten keep bleiben', () => {
    const { g } = richGuild();
    store.guild(g.id).backups.keep = 3;
    const made = [];
    for (let n = 0; n < 5; n++) made.push(backup.create(g, { id: '1', tag: 'admin' }).id);
    const list = backup.list(g);
    assert.equal(list.length, 3);
    assert.deepEqual(list.map((b) => b.id), made.slice(-3).reverse());
    assert.equal(list[0].by.tag, 'admin');
    assert.equal(list[0].auto, false);
    const inf = backup.info(g, made.at(-1));
    assert.equal(inf.roles, 3);                                 // ohne @everyone und verwaltete Bot-Rolle
    assert.equal(inf.categories, 1);
    assert.equal(backup.info(g, '../../db'), null);            // keine Pfade
    assert.equal(backup.info(g, made[0]), null);               // weg-rotiert
    const dir = path.join(store.DATA_DIR, 'backups', g.id);
    assert.equal(fs.readdirSync(dir).length, 3);
    if (process.platform !== 'win32') assert.equal(fs.statSync(path.join(dir, `${made.at(-1)}.json`)).mode & 0o777, 0o600);
    assert.equal(backup.remove(g, made.at(-1)), true);
    assert.equal(backup.remove(g, made.at(-1)), false);
    assert.equal(backup.list(g).length, 2);
  });

  await test('automatische Backups: fällig nach Intervall, aus = nie', () => {
    const now = Date.now();
    assert.equal(backup.due({ auto: 'off' }, 0, now), false);
    assert.equal(backup.due({ auto: 'daily' }, 0, now), true);
    assert.equal(backup.due({ auto: 'daily' }, now - 3600000, now), false);
    assert.equal(backup.due({ auto: 'weekly' }, now - 2 * 86400000, now), false);
    assert.equal(backup.due({ auto: 'weekly' }, now - 7 * 86400000, now), true);
  });

  await test('Plan: nur Fehlendes anlegen, Rechte nur unterhalb des Bots, nichts löschen', () => {
    const { g, mod, admin, staff, rules } = richGuild();
    const b = backup.create(g, null);
    // Angriff: Rolle + Kanal gelöscht, Rechte verändert, neuer Kanal angelegt
    g.roles.cache.delete(g.roles.cache.get([...g.roles.cache.keys()].find((k) => g.roles.cache.get(k).name === 'Member')).id);
    g.channels.cache.delete(staff.id);
    mod.permissions = perms(F.Administrator);                    // unter dem Bot → wird zurückgesetzt
    admin.permissions = perms(F.ViewChannel);                    // über dem Bot → übersprungen
    fakeChannel(g, { name: 'nuked-1' });
    rules.name = 'rules';
    const plan = backup.restorePlan(g, b.id);
    assert.deepEqual(plan.roles.create.map((r) => r.name), ['Member']);
    assert.deepEqual(plan.channels.create.map((c) => c.name), ['staff']);
    assert.deepEqual(plan.roles.update.map((r) => r.name), ['Mods']);
    assert.ok(plan.roles.skipped.some((s) => s.name === 'Owner-Team' && s.reason === 'above'));
    assert.equal(plan.empty, false);
    assert.equal('roleMap' in plan, false);
    assert.doesNotThrow(() => JSON.stringify(plan));
    assert.equal(backup.restorePlan(g, '123456789012'), null);
  });

  await test('Wiederherstellen: legt an, setzt Rechte, stellt Konfiguration mit neuen IDs her, löscht nie', async () => {
    const { g, mod, staff, cat } = richGuild();
    const owner = fakeMember(g, { id: g.ownerId });
    store.guild(g.id).logChannel = staff.id;
    store.guild(g.id).tickets.counter = 7;
    const b = backup.create(g, owner);
    const memberRole = [...g.roles.cache.values()].find((r) => r.name === 'Member');
    g.roles.cache.delete(memberRole.id);
    g.channels.cache.delete(staff.id);
    mod.permissions = perms(F.Administrator);
    store.guild(g.id).logChannel = null;
    store.guild(g.id).tickets.counter = 42;
    const steps = [];
    const r = await backup.restore(g, b.id, { config: true, onProgress: (d, t) => steps.push([d, t]) }, owner);
    assert.equal(r.ok, true);
    assert.equal(r.rolesCreated, 1);
    assert.equal(r.channelsCreated, 1);
    assert.equal(r.rolesUpdated, 1);
    assert.equal(r.config, true);
    assert.deepEqual(r.failed, []);
    assert.equal(g.calls.deleted.length, 0);
    const newStaff = [...g.channels.cache.values()].find((c) => c.name === 'staff');
    assert.equal(newStaff.parentId, cat.id);                            // in die bestehende Kategorie
    assert.ok(newStaff.permissionOverwrites.cache.has(mod.id));          // Berechtigungen gleich beim Anlegen
    assert.ok(newStaff.permissionOverwrites.cache.has(g.id));
    assert.equal(mod.permissions.has(F.Administrator), false);
    assert.equal(store.guild(g.id).logChannel, newStaff.id);            // alte Kanal-ID → neue
    assert.equal(store.guild(g.id).tickets.counter, 42);                 // Laufzeit-Zustand bleibt
    assert.ok(steps.length >= 4 && steps.at(-1)[0] === steps.at(-1)[1]);
    // zweiter Lauf: nichts mehr zu tun
    const again = backup.restorePlan(g, b.id);
    assert.equal(again.roles.create.length + again.channels.create.length + again.roles.update.length, 0);
  });

  await test('Wiederherstellen: nur Eigentümer oder Administrator', async () => {
    const { g } = richGuild();
    const b = backup.create(g, null);
    const manager = fakeMember(g, { perms: [F.ManageGuild, F.ManageRoles, F.ManageChannels] });
    const adminM = fakeMember(g, { perms: [F.Administrator] });
    const owner = fakeMember(g, { id: g.ownerId });
    assert.ok(backup.restoreProblem(manager, 'de').includes('Administrator'));
    assert.equal(backup.restoreProblem(adminM), null);
    assert.equal(backup.restoreProblem(owner), null);
    assert.equal(backup.restoreProblem({ id: '5', user: { id: '5' } }) !== null, true);   // User ohne Rechte-Objekt
    const r = await backup.restore(g, b.id, {}, manager);
    assert.equal(r.ok, false);
    assert.equal(r.error, 'forbidden');
    assert.equal(g.calls.created.length, 0);
    assert.equal((await backup.restore(g, '999999999999', {}, adminM)).error, 'notFound');
  });

  await test('Wiederherstellen ohne Bot-Rechte: Abschnitte werden übersprungen statt Fehler-Flut', () => {
    const g = fakeGuild({ botPerms: [F.ViewChannel, F.SendMessages] });
    fakeRole(g, { name: 'Gone', position: 2 });
    fakeChannel(g, { name: 'gone' });
    const b = backup.create(g, null);
    for (const [id, r] of g.roles.cache) if (r.name === 'Gone') g.roles.cache.delete(id);
    for (const [id, c] of g.channels.cache) if (c.name === 'gone') g.channels.cache.delete(id);
    const plan = backup.restorePlan(g, b.id);
    assert.deepEqual(plan.missing, ['ManageRoles', 'ManageChannels', 'ManageGuild']);
    assert.equal(plan.roles.create.length, 0);
    assert.equal(plan.channels.create.length, 0);
    assert.ok(plan.roles.skipped.some((s) => s.name === 'Gone' && s.reason === 'botPerms'));
  });

  await test('remap: IDs ersetzt, __proto__ verworfen', () => {
    const out = backup.remap(JSON.parse('{"a":"1","b":["1","2"],"__proto__":{"x":1},"c":{"1":"z"}}'), { 1: '9' });
    assert.deepEqual(out, { a: '9', b: ['9', '2'], c: { 9: 'z' } });
    assert.equal(({}).x, undefined);
  });

  console.log('Sicherheits-Check');
  await test('Punktzahl: sicherer Server hoch, unsicherer niedrig mit Gefahren', async () => {
    const good = richGuild().g;
    const cfg = store.guild(good.id);
    Object.assign(cfg.honeypot, { enabled: true, channelId: '1' });
    cfg.antinuke.enabled = true;
    cfg.logChannel = [...good.channels.cache.values()].find((c) => c.name === 'rules').id;
    backup.create(good, null);
    const a = await securitycheck.check(good, 'en');
    const bad = fakeGuild({ everyonePerms: [F.Administrator, F.MentionEveryone], verificationLevel: 0, explicitContentFilter: 0, mfaLevel: 0 });
    store.guild(bad.id).automod.enabled = false;
    const b = await securitycheck.check(bad, 'de');
    assert.ok(a.score >= 85, `gut: ${a.score} ${JSON.stringify(a.items.filter((x) => x.level !== 'ok').map((x) => x.key))}`);
    assert.ok(b.score < 50, `schlecht: ${b.score}`);
    assert.ok(b.score >= 0 && a.score <= 100);
    assert.equal(b.items[0].level, 'danger');
    const ev = b.items.find((x) => x.key === 'everyone-perms');
    assert.equal(ev.level, 'danger');
    assert.equal(ev.fix.action, 'everyone-perms');
    assert.equal(b.items.find((x) => x.key === 'verification').level, 'danger');
    assert.equal(b.items.find((x) => x.key === 'mfa').fix, undefined);   // kann der Bot nicht
    for (const it of [...a.items, ...b.items]) {
      assert.ok(!it.title.startsWith('sectools.') && !it.detail.startsWith('sectools.'), `Text fehlt: ${it.key}/${it.level}`);
      assert.ok(['ok', 'warn', 'danger'].includes(it.level));
    }
  });

  await test('@everyone-Rechte in Kanälen werden erkannt und mit Rechten des Auslösers korrigiert', async () => {
    const g = fakeGuild();
    const ch = fakeChannel(g, { name: 'open' });
    ch.permissionOverwrites.cache.set(g.id, { id: g.id, type: OverwriteType.Role, allow: perms(F.ManageChannels, F.SendMessages), deny: perms() });
    const r = await securitycheck.check(g, 'en');
    assert.equal(r.items.find((x) => x.key === 'everyone-channels').level, 'danger');
    const weak = fakeMember(g, { perms: [F.ManageGuild] });
    assert.ok(securitycheck.fixProblem(g, 'everyone-channels', weak, 'en'));
    assert.equal((await securitycheck.applyFix(g, 'everyone-channels', weak, 'en')).ok, false);
    assert.ok(ch.permissionOverwrites.cache.get(g.id).allow.has(F.ManageChannels));
    const strong = fakeMember(g, { perms: [F.ManageRoles, F.ManageChannels] });
    const done = await securitycheck.applyFix(g, 'everyone-channels', strong, 'en');
    assert.equal(done.ok, true, done.text);
    const ow = ch.permissionOverwrites.cache.get(g.id);
    assert.equal(ow.allow.has(F.ManageChannels), false);
    assert.equal(ow.allow.has(F.SendMessages), true);           // harmlose Freigaben bleiben
  });

  await test('Korrekturen: Rechte-Prüfung, nur anheben, unbekannte Aktion', async () => {
    const g = fakeGuild({ verificationLevel: 0, everyonePerms: [F.ViewChannel, F.MentionEveryone, F.ManageGuild] });
    const nobody = fakeMember(g, { perms: [F.ManageGuild] });
    const roles = fakeMember(g, { perms: [F.ManageRoles] });
    const owner = fakeMember(g, { id: g.ownerId });
    assert.ok(securitycheck.fixProblem(g, 'everyone-perms', nobody, 'en').includes('Manage Roles') || securitycheck.fixProblem(g, 'everyone-perms', nobody, 'en').length > 0);
    assert.equal(securitycheck.fixProblem(g, 'everyone-perms', roles, 'en'), null);
    assert.equal(securitycheck.fixProblem(g, 'everyone-perms', owner, 'en'), null);
    assert.ok(securitycheck.fixProblem(g, 'mfa', owner, 'en'));
    assert.ok(securitycheck.fixProblem(g, 'constructor', owner, 'en'));
    const r = await securitycheck.applyFix(g, 'everyone-perms', roles, 'en');
    assert.equal(r.ok, true, r.text);
    const ev = g.roles.cache.get(g.id).permissions;
    assert.equal(ev.has(F.MentionEveryone) || ev.has(F.ManageGuild), false);
    assert.equal(ev.has(F.ViewChannel), true);
    assert.equal((await securitycheck.applyFix(g, 'verification', nobody, 'en')).ok, true);
    assert.equal(g.verificationLevel, 2);
    g.verificationLevel = 4;
    const again = await securitycheck.applyFix(g, 'verification', nobody, 'en');
    assert.equal(again.ok, true);
    assert.equal(g.verificationLevel, 4);                        // nie absenken
    const noTimeout = fakeMember(g, { perms: [F.ManageGuild] });
    store.guild(g.id).automod.enabled = false;
    assert.equal((await securitycheck.applyFix(g, 'automod', noTimeout, 'en')).ok, false);   // Automod verhängt Timeouts
    assert.equal(store.guild(g.id).automod.enabled, false);
    const mod = fakeMember(g, { perms: [F.ManageGuild, F.ModerateMembers] });
    assert.equal((await securitycheck.applyFix(g, 'automod', mod, 'en')).ok, true);
    assert.equal(store.guild(g.id).automod.enabled, true);
  });

  await test('Bericht: Knöpfe nur für erlaubte Korrekturen, customId mit Präfix seccheck', async () => {
    const g = fakeGuild({ verificationLevel: 0, everyonePerms: [F.ViewChannel, F.Administrator] });
    const m = fakeMember(g, { perms: [F.ManageGuild] });
    const out = await securitycheck.report(g, m, 'de');
    const ids = out.components.flatMap((row) => row.components.map((c) => c.data.custom_id));
    assert.ok(ids.includes(`seccheck:fix:verification:${m.id}`));
    assert.ok(!ids.some((x) => x.includes('everyone-perms')));   // ohne „Rollen verwalten“ kein Knopf
    assert.ok(out.embeds[0].data.title.includes('/100'));
  });

  console.log('Einladungen');
  const inv = (pairs) => new Map(pairs.map(([code, uses, inviterId = 'u-' + code, maxUses = 0]) => [code, { uses, inviterId, maxUses }]));
  await test('Erkennung: Nutzungs-Differenz, neue Einladung, Vanity, aufgebrauchte Einladung, mehrdeutig', () => {
    assert.deepEqual(invites.detect(inv([['a', 1], ['b', 5]]), inv([['a', 1], ['b', 6]])), { kind: 'invite', code: 'b', inviterId: 'u-b' });
    assert.deepEqual(invites.detect(inv([['a', 1]]), inv([['a', 1], ['n', 1]])), { kind: 'invite', code: 'n', inviterId: 'u-n' });
    assert.deepEqual(invites.detect(inv([['a', 1]]), inv([['a', 1]]), { vanityBefore: 3, vanityAfter: 4 }), { kind: 'vanity' });
    const del = [{ code: 'once', uses: 0, maxUses: 1, inviterId: 'x' }];
    assert.deepEqual(invites.detect(inv([['a', 1]]), inv([['a', 1]]), { recentlyDeleted: del }), { kind: 'invite', code: 'once', inviterId: 'x' });
    assert.equal(invites.detect(inv([['a', 1], ['b', 1]]), inv([['a', 2], ['b', 2]])).ambiguous, true);
    assert.equal(invites.detect(inv([['a', 1]]), inv([['a', 1]])).kind, 'unknown');
  });

  await test('Fake-Konten, Statistik, Gegangene, Bestenliste', () => {
    const now = Date.now();
    assert.equal(invites.isFake({ createdTimestamp: now - 2 * 86400000 }, 7, now), true);
    assert.equal(invites.isFake({ createdTimestamp: now - 30 * 86400000 }, 7, now), false);
    assert.equal(invites.isFake({ createdTimestamp: now }, 0, now), false);
    const gid = snowflake();
    invites.record(gid, 'm1', { kind: 'invite', code: 'a', inviterId: 'A' }, false);
    invites.record(gid, 'm2', { kind: 'invite', code: 'a', inviterId: 'A' }, true);
    invites.record(gid, 'm3', { kind: 'invite', code: 'a', inviterId: 'A' }, false);
    invites.record(gid, 'm4', { kind: 'invite', code: 'b', inviterId: 'B' }, false);
    invites.record(gid, 'm5', { kind: 'vanity' }, false);
    assert.equal(invites.markLeft(gid, 'm3'), true);
    assert.equal(invites.markLeft(gid, 'm3'), false);
    assert.deepEqual(invites.stats(gid, 'A'), { joins: 3, left: 1, fake: 1, total: 1 });
    assert.deepEqual(invites.leaderboard(gid).map((s) => s.inviterId), ['A', 'B']);   // gleich viele, A mehr Beitritte
    assert.equal(invites.whoInvited(gid, 'm4').by, 'B');
    assert.equal(invites.whoInvited(gid, 'm5').kind, 'vanity');
  });

  await test('Beitritt: findet Einladung, markiert Fake, Log ohne Pings in Server-Sprache', async () => {
    const g = fakeGuild();
    const log = fakeChannel(g, { name: 'invite-log' });
    store.guild(g.id).invites.logChannelId = log.id;
    store.guild(g.id).general.language = 'de';
    let uses = 2;
    g.invites = { fetch: async () => new Map([['abc', { code: 'abc', uses, inviterId: 'INV', maxUses: 0 }]]) };
    await invites.refresh(g);
    uses = 3;
    const newbie = fakeMember(g, { created: Date.now() - 86400000 });
    await invites.onJoin(newbie);
    const rec = invites.whoInvited(g.id, newbie.id);
    assert.equal(rec.by, 'INV');
    assert.equal(rec.code, 'abc');
    assert.equal(rec.fake, true);
    assert.equal(g.calls.sent.length, 1);
    assert.deepEqual(g.calls.sent[0].allowedMentions, { parse: [] });
    assert.equal(g.calls.sent[0].embeds[0].data.title, i18n.t('de', 'sectools.invites.logTitle'));
    // Bot ohne „Server verwalten“: unbekannt, aber gespeichert
    const g2 = fakeGuild({ botPerms: [F.ViewChannel, F.SendMessages] });
    const m2 = fakeMember(g2, {});
    await invites.onJoin(m2);
    assert.equal(invites.whoInvited(g2.id, m2.id).kind, 'unknown');
    // abgeschaltetes Modul: nichts
    const g3 = fakeGuild();
    store.guild(g3.id).general.disabled = ['invites'];
    const m3 = fakeMember(g3, {});
    await invites.onJoin(m3);
    assert.equal(invites.whoInvited(g3.id, m3.id), null);
  });

  console.log('Advisories');
  const lock = {
    lockfileVersion: 3,
    packages: {
      '': { name: 'x', version: '1.0.0' },
      'node_modules/discord.js': { version: '14.28.1' },
      'node_modules/undici': { version: '6.21.0' },
      'node_modules/@discordjs/rest': { version: '2.6.0' },
      'node_modules/a/node_modules/undici': { version: '5.0.0' },
      'node_modules/devtool': { version: '1.0.0', dev: true },
      'node_modules/linked': { version: '1.0.0', link: true },
    },
  };
  await test('package-lock lesen: nur Produktions-Pakete, verschachtelte Versionen', () => {
    const p = advisories.installed(lock);
    assert.deepEqual(p.undici.sort(), ['5.0.0', '6.21.0']);
    assert.deepEqual(p['@discordjs/rest'], ['2.6.0']);
    assert.equal('devtool' in p, false);
    assert.equal('linked' in p, false);
    assert.equal('' in p, false);
  });

  await test('Abfrage mit gemocktem fetch: nur hoch/kritisch, je Advisory nur einmal melden, Netzfehler werfen nicht', async () => {
    const lockPath = path.join(process.env.DATA_DIR, 'lock.json');
    fs.writeFileSync(lockPath, JSON.stringify(lock));
    const stateFile = path.join(process.env.DATA_DIR, 'adv-state.json');
    let body = null;
    const answer = {
      undici: [{ id: 1001, title: 'Request smuggling', severity: 'high', url: 'https://github.com/advisories/GHSA-x', vulnerable_versions: '<5.1.0' },
        { id: 1002, title: 'Kleinkram', severity: 'low', url: 'https://x' }],
      'discord.js': [{ id: 1003, title: 'Böse', severity: 'critical', url: 'javascript:alert(1)', vulnerable_versions: '*' }],
    };
    const fetchImpl = async (url, opt) => {
      assert.equal(url, 'https://registry.npmjs.org/-/npm/v1/security/advisories/bulk');
      assert.equal(opt.method, 'POST');
      assert.ok(opt.signal);
      body = JSON.parse(opt.body);
      return { ok: true, status: 200, headers: new Map(), text: async () => JSON.stringify(answer) };
    };
    const sent = [];
    const send = async (e) => { sent.push(e); };
    const r1 = await advisories.run(null, { fetchImpl, lockPath, stateFile, send });
    assert.equal(r1.notified, 2, JSON.stringify(r1));
    assert.ok(body.undici.includes('6.21.0'));
    assert.equal(sent.length, 1);
    const fields = sent[0].data.fields;
    assert.equal(fields.length, 2);
    assert.ok(!JSON.stringify(fields).includes('javascript:'));   // nur https-Links
    const r2 = await advisories.run(null, { fetchImpl, lockPath, stateFile, send });
    assert.equal(r2.notified, 0);
    assert.equal(sent.length, 1);
    assert.deepEqual(Object.keys(advisories.loadState(stateFile).notified).sort(), ['1001', '1003']);
    // DM scheitert → nicht als gemeldet merken
    const st2 = path.join(process.env.DATA_DIR, 'adv-state2.json');
    const r3 = await advisories.run(null, { fetchImpl, lockPath, stateFile: st2, send: async () => { throw new Error('DMs zu'); } });
    assert.ok(r3.error);
    assert.equal(Object.keys(advisories.loadState(st2).notified).length, 0);
    // Netzfehler, HTTP-Fehler, zu große Antwort
    const r4 = await advisories.run(null, { fetchImpl: async () => { throw new Error('ECONNRESET'); }, lockPath, stateFile, send });
    assert.ok(r4.error.includes('ECONNRESET'));
    const r5 = await advisories.run(null, { fetchImpl: async () => ({ ok: false, status: 503 }), lockPath, stateFile, send });
    assert.ok(r5.error.includes('503'));
    const big = { ok: true, status: 200, headers: new Map([['content-length', String(50 * 1024 * 1024)]]), text: async () => '{}' };
    const r6 = await advisories.run(null, { fetchImpl: async () => big, lockPath, stateFile, send });
    assert.ok(r6.error.includes('too large'));
    const r7 = await advisories.run(null, { fetchImpl, lockPath: path.join(process.env.DATA_DIR, 'fehlt.json'), stateFile, send });
    assert.ok(r7.error);
  });

  await test('severe(): ungültige Antworten ergeben leere Liste', () => {
    assert.deepEqual(advisories.severe(null), []);
    assert.deepEqual(advisories.severe([]), []);
    assert.deepEqual(advisories.severe({ x: 'kaputt', y: [{ severity: 'high' }] }), []);   // ohne id
  });

  console.log('Texte & Anmeldung');
  await test('alle dynamischen Texte des Sicherheits-Checks existieren in en + de', () => {
    const levels = ['ok', 'warn', 'danger', 'fix', 'noPerm'];
    const en = i18n._dicts.en.sectools.check.items;
    for (const [key, entry] of Object.entries(en)) {
      for (const l of levels) if (entry[l] !== undefined) assert.ok(i18n._lookup(i18n._dicts.de, `sectools.check.items.${key}.${l}`), `de fehlt ${key}.${l}`);
    }
    for (const k of Object.keys(securitycheck.FIXES)) {
      assert.ok(en[k]?.fix, `fix-Label ${k}`);
      assert.ok(i18n._lookup(i18n._dicts.en, `sectools.check.fixed.${k}`), `fixed ${k}`);
    }
    for (const k of ['name', 'verificationLevel', 'defaultMessageNotifications', 'explicitContentFilter', 'afkTimeout', 'afkChannel', 'systemChannel', 'rulesChannel']) assert.ok(i18n.has('de', `sectools.backup.setting.${k}`));
    for (const k of ['botPerms', 'managed', 'above']) assert.ok(i18n.has('en', `sectools.backup.skip.${k}`));
    for (const k of ['forbidden', 'running', 'notFound']) assert.ok(i18n.has('en', `sectools.backup.err.${k}`));
    for (const k of ['off', 'daily', 'weekly']) assert.ok(i18n.has('de', `sectools.backup.autoMode.${k}`));
  });

  await test('Erweiterungen melden Befehle und Knopf-Präfixe an', () => {
    const m = require('../src/features').mappings();
    assert.equal(m.commands.backup, 'antinuke');
    assert.equal(m.commands['security-check'], null);
    assert.equal(m.commands.invites, 'invites');
    assert.equal(m.components.backup, 'antinuke');
    assert.equal(m.components.seccheck, null);
    const { loadCommands } = require('../src/commands');
    const cmds = loadCommands();
    for (const n of ['backup', 'security-check', 'invites']) assert.ok(cmds.has(n), n);
    assert.equal(i18n.localizeCommand(cmds.get('backup').data.toJSON()).name_localizations.de, 'sicherung');
  });

  fs.rmSync(process.env.DATA_DIR, { recursive: true, force: true });
  console.log(`\n${passed} bestanden, ${failed} fehlgeschlagen`);
  process.exit(failed ? 1 : 0);
})();
