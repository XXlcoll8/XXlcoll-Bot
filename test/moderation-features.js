// Tests für Bereich 3 (Moderation): Fälle, Appeals, Modmail – ohne Discord-Verbindung: node test/moderation-features.js
const assert = require('assert/strict');
const path = require('path');
const os = require('os');
const fs = require('fs');

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'xxlcoll-bot-modfeat-'));

let passed = 0, failed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log('  ✓', name); } catch (err) { failed++; console.log('  ✗', name, '\n    ', String(err.stack ?? err.message).split('\n').slice(0, 6).join('\n     ')); }
}

const { PermissionFlagsBits: F, PermissionsBitField, ChannelType, EmbedBuilder } = require('discord.js');
const store = require('../src/lib/store');
const i18n = require('../src/lib/i18n');

const perms = (...flags) => new PermissionsBitField(flags);
let seq = 0;
const snowflake = () => String(300000000000000000n + BigInt(++seq));
const OWNER = snowflake(), BOT = snowflake();
const BOT_PERMS = [F.ViewChannel, F.SendMessages, F.SendMessagesInThreads, F.EmbedLinks, F.ReadMessageHistory, F.AddReactions, F.CreatePublicThreads, F.BanMembers];

// ---------- Attrappen ----------
function fakeUser(o = {}) {
  const id = o.id ?? snowflake();
  const u = { id, bot: o.bot ?? false, username: o.name ?? 'nutzer', tag: o.name ?? 'nutzer', createdTimestamp: 0, dms: [],
    displayAvatarURL: () => 'https://example.org/a.png' };
  u.send = async (p) => { if (o.dmClosed) throw Object.assign(new Error('Cannot send'), { code: 50007 }); u.dms.push(p); return { id: snowflake() }; };
  return u;
}
function fakeMember(guild, o = {}) {
  const user = o.user ?? fakeUser(o);
  const roleIds = new Map((o.roles ?? []).map((r) => [r, { id: r }]));
  const member = { id: user.id, user, guild, displayName: user.username, permissions: perms(...(o.perms ?? [])),
    joinedTimestamp: 1, isCommunicationDisabled: () => false, send: user.send, displayAvatarURL: () => null,
    roles: { cache: roleIds, highest: { position: o.position ?? 1 } } };
  guild.members.cache.set(member.id, member);
  return member;
}
function fakeGuild(o = {}) {
  const id = o.id ?? snowflake();
  const guild = { id, name: o.name ?? 'Testserver', ownerId: OWNER, iconURL: () => null,
    roles: { cache: new Map(), everyone: { id } }, channels: { cache: new Map() }, members: { cache: new Map() },
    bansSet: new Set(), unbanned: [], banned: [] };
  guild.members.fetch = async (uid) => { const m = guild.members.cache.get(uid); if (!m) throw new Error('Unknown Member'); return m; };
  guild.channels.fetch = async (cid) => guild.channels.cache.get(cid) ?? null;
  guild.members.me = fakeMember(guild, { id: BOT, name: 'bot', bot: true, position: 50, perms: [F.Administrator] });
  guild.members.ban = async (uid) => { guild.bansSet.add(uid); guild.banned.push(uid); };
  guild.members.unban = async (uid) => {
    if (!guild.bansSet.has(uid)) throw Object.assign(new Error('Unknown Ban'), { code: 10026 });
    guild.bansSet.delete(uid); guild.unbanned.push(uid); return { id: uid, tag: 'x' };
  };
  guild.bans = { fetch: async ({ user }) => (guild.bansSet.has(user) ? { user: { id: user } } : null) };
  store.guild(id).general.language = o.lang ?? 'de';
  return guild;
}
function fakeChannel(guild, o = {}) {
  const ch = { id: o.id ?? snowflake(), name: o.name ?? 'kanal', guild, guildId: guild.id, type: o.type ?? ChannelType.GuildText, parentId: o.parentId ?? null,
    sent: [], msgs: new Map(), locked: false, archived: false,
    isTextBased: () => true, isThread: () => Boolean(o.thread),
    permissionsFor: (m) => perms(...(m === guild.members.me ? (o.botPerms ?? BOT_PERMS) : (o.memberPerms ?? []))),
    setArchived: async (v) => { ch.archived = v; } };
  ch.send = async (p) => {
    const msg = { id: snowflake(), channelId: ch.id, author: { id: BOT }, payload: p, embeds: (p.embeds ?? []).map((e) => e.toJSON?.() ?? e), edits: [] };
    msg.edit = async (x) => { msg.edits.push(x); };
    ch.msgs.set(msg.id, msg); ch.sent.push(p);
    return msg;
  };
  ch.messages = { fetch: async (mid) => ch.msgs.get(mid) ?? null };
  ch.threads = { created: [], create: async (opts) => { const th = fakeChannel(guild, { thread: true, parentId: ch.id, name: opts.name }); ch.threads.created.push(th); return th; } };
  guild.channels.cache.set(ch.id, ch);
  return ch;
}
function fakeClient(guilds, users = []) {
  const map = new Map(guilds.map((g) => [g.id, g]));
  const um = new Map(users.map((u) => [u.id, u]));
  return { user: { id: BOT }, guilds: { cache: map }, users: { fetch: async (id) => { if (!um.has(id)) throw new Error('Unknown User'); return um.get(id); } } };
}
/** Interaktion; guild null = DM. */
function fakeInteraction(o = {}) {
  const get = (n) => o.opts?.[n] ?? null;
  const i = { guild: o.guild ?? null, member: o.member ?? null, user: o.user ?? o.member?.user, client: o.client, channel: o.channel ?? null, customId: o.customId,
    locale: o.locale ?? 'de', message: o.message ?? null, values: o.values ?? [], deferred: false, replied: false, out: [], modals: [], updates: [],
    inGuild: () => Boolean(o.guild), isFromMessage: () => Boolean(o.message), isStringSelectMenu: () => Boolean(o.values),
    options: { getSubcommand: () => o.sub, getString: get, getInteger: get, getUser: get, getChannel: get },
    fields: { getTextInputValue: (n) => o.fields?.[n] ?? '' },
    reply: async (p) => { i.replied = true; i.out.push(p); },
    editReply: async (p) => { i.out.push(p); },
    followUp: async (p) => { i.out.push(p); },
    deferReply: async () => { i.deferred = true; },
    update: async (p) => { i.replied = true; i.updates.push(p); },
    showModal: async (m) => { i.modals.push(m); } };
  i.text = () => i.out.map((p) => (typeof p === 'string' ? p : p.content ?? p.embeds?.[0]?.data?.description ?? '')).join('\n');
  return i;
}

const cases = require('../src/features/cases');
const appeals = require('../src/features/appeals');
const modmail = require('../src/features/modmail');
const { modlog } = require('../src/lib/log');
const { loadCommands } = require('../src/commands');
const commands = loadCommands();

(async () => {
  console.log('Erweiterung angemeldet');
  await test('Befehle und Präfixe stehen in den Zuordnungen', () => {
    const m = require('../src/features').mappings();
    for (const c of ['case', 'history', 'modmail']) { assert.ok(Object.hasOwn(m.commands, c), c); assert.ok(commands.has(c), c); }
    for (const p of ['cases', 'appeal', 'appealmod', 'modmail']) assert.ok(Object.hasOwn(m.components, p), p);
  });

  console.log('Fälle');
  await test('fortlaufende Nummern je Server, Log zeigt „Fall #N“ und merkt die Nachricht', async () => {
    const g = fakeGuild();
    const log = fakeChannel(g);
    store.guild(g.id).logChannel = log.id;
    const user = fakeUser({ name: 'opfer' }), mod = fakeUser({ name: 'mod' });
    const c1 = await modlog(g, { title: '🔨 Gebannt', user, moderator: mod, reason: 'Spam', case: 'ban' });
    const c2 = await modlog(g, { title: '👢 Gekickt', user, moderator: mod, reason: 'x', case: 'kick' });
    assert.equal(c1.id, 1); assert.equal(c2.id, 2);
    assert.equal(log.sent[0].embeds[0].data.title, 'Fall #1 · 🔨 Gebannt');
    assert.equal(cases.get(g.id, 1).logChannelId, log.id);
    assert.ok(cases.get(g.id, 1).logMessageId);
    assert.equal(cases.get(g.id, 1).type, 'ban');
    assert.equal(cases.get(g.id, 1).modId, mod.id);
    // anderer Server zählt eigenständig
    const g2 = fakeGuild();
    assert.equal((await modlog(g2, { title: 't', user, moderator: mod, case: 'warn' })).id, 1);
    // ohne case / ohne Mitglied: kein Fall; honeypot/automod automatisch
    assert.equal(await modlog(g, { title: 'Lock', moderator: mod }), null);
    assert.equal(await modlog(g, { title: 'Info', user, moderator: mod }), null);
    const auto = await modlog(g, { kind: 'honeypot', title: 'Honeypot', user, moderator: 'Honeypot' });
    assert.equal(auto.id, 3); assert.equal(auto.type, 'honeypot'); assert.equal(auto.modId, null); assert.equal(auto.modTag, 'Honeypot');
    assert.equal(await modlog(g, { kind: 'automod', title: 'x', user, moderator: 'Automod', case: false }), null);
    // vorab reservierte Nummer (Bann-DM mit Appeal-Knopf)
    const r = cases.reserve(g.id);
    assert.equal(r, 4);
    assert.equal((await modlog(g, { title: 'Bann', user, moderator: mod, case: { id: r, type: 'ban', duration: 60000 } })).id, 4);
    assert.equal(cases.get(g.id, 4).duration, 60000);
    assert.equal((await modlog(g, { title: 'x', user, moderator: mod, case: 'kick' })).id, 5);
    // Ereignis fürs Dashboard trägt die Fallnummer
    assert.equal(store.events(g.id)[0].caseId, 5);
  });
  await test(`höchstens ${cases.MAX_CASES} Fälle je Server, älteste fliegen raus`, () => {
    const g = fakeGuild();
    const user = fakeUser();
    for (let k = 0; k < cases.MAX_CASES + 5; k++) cases.create(g.id, { type: 'warn', user, moderator: user, reason: 'r' });
    const all = cases.list(g.id, { limit: 500 });
    assert.equal(all.total, cases.MAX_CASES);
    assert.equal(cases.get(g.id, 5), null);
    assert.ok(cases.get(g.id, 6));
    assert.equal(all.items[0].id, cases.MAX_CASES + 5);    // neueste zuerst
    assert.equal(store.guild(g.id).cases.counter, cases.MAX_CASES + 5);
    // Nummern werden nach dem Kürzen nicht wiederverwendet
    assert.equal(cases.create(g.id, { type: 'kick', user }).id, cases.MAX_CASES + 6);
  });
  await test('Grund ändern: alter Grund in edits, Log-Nachricht wird angepasst (Feldname jeder Sprache)', async () => {
    const g = fakeGuild();
    const log = fakeChannel(g);
    store.guild(g.id).logChannel = log.id;
    const user = fakeUser(), modUser = fakeUser({ name: 'mod' });
    const c = await modlog(g, { title: 'Bann', user, moderator: modUser, reason: 'alt', case: 'ban' });
    const mod = fakeMember(g, { user: modUser, perms: [F.ModerateMembers] });
    const r = await cases.updateReason(g, c.id, 'neuer Grund', mod);
    assert.equal(r.case.reason, 'neuer Grund');
    assert.equal(r.case.edits.length, 1);
    assert.equal(r.case.edits[0].old, 'alt');
    assert.equal(r.case.edits[0].modId, mod.id);
    assert.equal(r.logEdited, true);
    const msg = log.msgs.get(c.logMessageId);
    const fields = msg.edits[0].embeds[0].data.fields;
    assert.equal(fields.find((f) => f.name === 'Grund').value, 'neuer Grund');
    assert.equal(fields.filter((f) => f.name === 'Grund').length, 1);
    // englischer Log-Eintrag wird ebenso erkannt
    const en = cases.applyReasonToEmbed(new EmbedBuilder().addFields({ name: 'Reason', value: 'old' }).toJSON(), 'new');
    assert.deepEqual(en.data.fields, [{ name: 'Reason', value: 'new' }]);
    // Log-Kanal weg → Grund trotzdem geändert, logEdited false
    log.msgs.clear();
    assert.equal((await cases.updateReason(g, c.id, 'dritter', mod)).logEdited, false);
    assert.equal(cases.get(g.id, c.id).reason, 'dritter');
    assert.equal(await cases.updateReason(g, 999, 'x', mod), null);
  });
  await test('/case: Grund nur eigener Fall oder „Server verwalten“, Löschen nur Administrator', async () => {
    const g = fakeGuild();
    const author = fakeMember(g, { perms: [F.ModerateMembers] });
    const other = fakeMember(g, { perms: [F.ModerateMembers] });
    const manager = fakeMember(g, { perms: [F.ModerateMembers, F.ManageGuild] });
    const admin = fakeMember(g, { perms: [F.Administrator] });
    const c = cases.create(g.id, { type: 'warn', user: fakeUser(), moderator: author.user, reason: 'r' });
    const cmd = commands.get('case');
    const run = async (m, sub, opts) => { const i = fakeInteraction({ guild: g, member: m, sub, opts: { id: c.id, ...opts } }); await cmd.execute(i); return i.text(); };
    assert.ok((await run(other, 'reason', { reason: 'fremd' })).includes('❌'));
    assert.equal(cases.get(g.id, c.id).reason, 'r');
    assert.ok((await run(author, 'reason', { reason: 'eigen' })).includes('✅'));
    assert.ok((await run(manager, 'reason', { reason: 'chef' })).includes('✅'));
    assert.equal(cases.get(g.id, c.id).reason, 'chef');
    assert.ok((await run(manager, 'delete')).includes('❌'));
    assert.ok(cases.get(g.id, c.id));
    assert.ok((await run(admin, 'delete')).includes('✅'));
    assert.equal(cases.get(g.id, c.id), null);
    assert.ok((await run(admin, 'show')).includes('❌'));
    const noPerm = fakeInteraction({ guild: g, member: fakeMember(g), sub: 'show', opts: { id: 1 } });
    await cmd.execute(noPerm);
    assert.ok(noPerm.text().includes('❌'));
  });
  await test('/ban: Antwort nennt den Fall, Bann-DM mit Appeal-Knopf nur wenn Appeals an', async () => {
    const g = fakeGuild();
    const mod = fakeMember(g, { position: 10, perms: [F.BanMembers] });
    const a = fakeMember(g, { position: 1 }), b = fakeMember(g, { position: 1 });
    const ban = async (m) => { const i = fakeInteraction({ guild: g, member: mod, opts: { member: m.user, reason: 'Spam' } }); await commands.get('ban').execute(i); return i.text(); };
    assert.ok((await ban(a)).includes('Fall #1'));
    assert.equal(a.user.dms.length, 1);
    assert.deepEqual(a.user.dms[0].components, []);
    store.guild(g.id).appeals.enabled = true;
    store.guild(g.id).appeals.channelId = fakeChannel(g).id;
    assert.ok((await ban(b)).includes('Fall #2'));
    const btn = b.user.dms[0].components[0].components[0].data;
    assert.equal(btn.custom_id, `appeal:${g.id}:2`);
    assert.equal(cases.get(g.id, 2).userId, b.id);
    // Rangordnung bleibt: höherer Mod wird nicht gebannt, keine Nummer verbraucht
    const boss = fakeMember(g, { position: 20 });
    assert.ok((await ban(boss)).includes('❌'));
    assert.equal(store.guild(g.id).cases.counter, 2);
  });
  await test('/warn verknüpft die Verwarnung mit dem Fall, /history zeigt sie nur einmal', async () => {
    const g = fakeGuild();
    const mod = fakeMember(g, { position: 10, perms: [F.ModerateMembers] });
    const target = fakeMember(g, { position: 1 });
    store.warnings(g.id, target.id).push({ id: 'alt1', reason: 'alte Verwarnung', modId: mod.id, at: 1 });   // vor den Fällen
    const i = fakeInteraction({ guild: g, member: mod, opts: { member: target.user, reason: 'Ton' } });
    await commands.get('warn').execute(i);
    assert.ok(i.text().includes('Fall #1'));
    assert.equal(store.warnings(g.id, target.id)[1].caseId, 1);
    const entries = cases.historyEntries(g.id, target.id);
    assert.equal(entries.length, 2);
    assert.deepEqual(entries.map((e) => e.kind), ['case', 'warning']);
    for (let k = 0; k < 20; k++) cases.create(g.id, { type: 'timeout', user: target.user, moderator: mod.user, duration: 60000 });
    const page = cases.historyPage(g.id, target.user, 0, 'de');
    assert.equal(page.components[0].components[0].data.custom_id, `cases:h:${target.id}:-1`);
    assert.equal(page.components[0].components[1].data.custom_id, `cases:h:${target.id}:1`);
    // Blättern nur mit „Mitglieder im Timeout“
    const h = require('../src/features/cases').buttons.cases;
    const client = fakeClient([g], [target.user]);
    const denied = fakeInteraction({ guild: g, member: fakeMember(g), client });
    await h(denied, ['h', target.id, '1']);
    assert.equal(denied.updates.length, 0);
    const allowed = fakeInteraction({ guild: g, member: mod, client });
    await h(allowed, ['h', target.id, '1']);
    assert.equal(allowed.updates.length, 1);
    assert.ok(allowed.updates[0].embeds[0].data.footer.text.startsWith('Seite 2/'));
  });

  console.log('Appeals');
  const ag = fakeGuild();
  const appealCh = fakeChannel(ag);
  Object.assign(store.guild(ag.id).appeals, { enabled: true, channelId: appealCh.id, cooldownDays: 30 });
  const banned = fakeUser({ name: 'gebannt' });
  const stranger = fakeUser({ name: 'fremd' });
  const aclient = fakeClient([ag], [banned, stranger]);
  const banCase = cases.create(ag.id, { type: 'ban', user: banned, moderator: 'Mod', reason: 'Spam' });
  ag.bansSet.add(banned.id);
  const btn = (user, caseId) => fakeInteraction({ user, client: aclient, customId: `appeal:${ag.id}:${caseId}` });
  await test('Appeal: nur der Gebannte, nur solange gebannt, Formular → Post im Appeal-Kanal', async () => {
    const other = btn(stranger, banCase.id);
    await appeals.buttons.appeal(other, [ag.id, String(banCase.id)]);
    assert.equal(other.modals.length, 0);
    assert.ok(other.text().includes('❌'));
    const ok = btn(banned, banCase.id);
    await appeals.buttons.appeal(ok, [ag.id, String(banCase.id)]);
    assert.equal(ok.modals.length, 1);
    assert.equal(ok.modals[0].data.custom_id, `appeal:${ag.id}:${banCase.id}`);
    const sub = fakeInteraction({ user: banned, client: aclient, fields: { text: 'Bitte entbannen, war ein Versehen.' } });
    await appeals.modals.appeal(sub, [ag.id, String(banCase.id)]);
    assert.ok(sub.text().includes('✅'), sub.text());
    assert.equal(appealCh.sent.length, 1);
    assert.deepEqual(appealCh.sent[0].allowedMentions, { parse: [] });
    const row = appealCh.sent[0].components[0].components.map((c) => c.data.custom_id);
    assert.deepEqual(row, [`appealmod:accept:${banCase.id}`, `appealmod:deny:${banCase.id}`]);
    assert.equal(appeals.list(ag.id).items[0].status, 'open');
  });
  await test('Appeal: einer je Bann, Abklingzeit je Nutzer, nicht gebannt → kein Formular', async () => {
    const again = btn(banned, banCase.id);
    await appeals.buttons.appeal(again, [ag.id, String(banCase.id)]);
    assert.equal(again.modals.length, 0);
    assert.ok(again.text().includes('schon Einspruch'), again.text());
    const second = cases.create(ag.id, { type: 'ban', user: banned, moderator: 'Mod', reason: 'nochmal' });
    assert.equal(appeals.appealProblem(ag.id, second.id, banned.id).key, 'cooldown');
    assert.equal(appeals.appealProblem(ag.id, second.id, banned.id, Date.now() + 31 * 86400000), null);
    store.guild(ag.id).appeals.cooldownDays = 0;
    assert.equal(appeals.appealProblem(ag.id, second.id, banned.id), null);
    store.guild(ag.id).appeals.cooldownDays = 30;
    // nicht (mehr) gebannt
    const free = fakeUser();
    aclient.users.fetch = async (id) => [banned, stranger, free].find((u) => u.id === id);
    const fc = cases.create(ag.id, { type: 'ban', user: free, moderator: 'Mod' });
    const i = btn(free, fc.id);
    await appeals.buttons.appeal(i, [ag.id, String(fc.id)]);
    assert.equal(i.modals.length, 0);
    // Appeals aus → nichts
    store.guild(ag.id).appeals.enabled = false;
    const off = btn(banned, second.id);
    await appeals.buttons.appeal(off, [ag.id, String(second.id)]);
    assert.equal(off.modals.length, 0);
    store.guild(ag.id).appeals.enabled = true;
  });
  await test('Appeal annehmen braucht „Mitglieder bannen“, entbannt, loggt (Fall) und schreibt dem Nutzer', async () => {
    const postMsg = [...appealCh.msgs.values()][0];
    const helper = fakeMember(ag, { perms: [F.ManageMessages, F.KickMembers] });
    const deny = fakeInteraction({ guild: ag, member: helper, client: aclient, message: postMsg });
    await appeals.buttons.appealmod(deny, ['accept', String(banCase.id)]);
    assert.ok(deny.text().includes('❌'));
    assert.equal(ag.unbanned.length, 0);
    const denyBtn = fakeInteraction({ guild: ag, member: helper, client: aclient, message: postMsg });
    await appeals.buttons.appealmod(denyBtn, ['deny', String(banCase.id)]);
    assert.equal(denyBtn.modals.length, 0);
    // Knopf einer fremden Nachricht zählt nicht
    const banner = fakeMember(ag, { perms: [F.BanMembers] });
    const wrong = fakeInteraction({ guild: ag, member: banner, client: aclient, message: { id: 'fremd', embeds: [] } });
    await appeals.buttons.appealmod(wrong, ['accept', String(banCase.id)]);
    assert.equal(ag.unbanned.length, 0);
    const log = fakeChannel(ag);
    store.guild(ag.id).logChannel = log.id;
    const before = store.guild(ag.id).cases.counter;
    const yes = fakeInteraction({ guild: ag, member: banner, client: aclient, message: postMsg });
    await appeals.buttons.appealmod(yes, ['accept', String(banCase.id)]);
    assert.deepEqual(ag.unbanned, [banned.id]);
    assert.equal(appeals.list(ag.id).items[0].status, 'accepted');
    assert.equal(yes.updates.length, 1);
    assert.deepEqual(yes.updates[0].components, []);
    assert.equal(store.guild(ag.id).cases.counter, before + 1);
    assert.equal(cases.get(ag.id, before + 1).type, 'unban');
    assert.ok(banned.dms.some((d) => String(d.content).includes('angenommen')));
    // erneut klicken → schon entschieden
    const twice = fakeInteraction({ guild: ag, member: banner, client: aclient, message: postMsg });
    await appeals.buttons.appealmod(twice, ['accept', String(banCase.id)]);
    assert.ok(twice.text().includes('❌'));
  });
  await test('Appeal ablehnen: Formular mit optionalem Grund, Nutzer bekommt DM', async () => {
    const u = fakeUser();
    aclient.users.fetch = async (id) => [banned, stranger, u].find((x) => x.id === id);
    ag.bansSet.add(u.id);
    const c = cases.create(ag.id, { type: 'ban', user: u, moderator: 'Mod' });
    const sub = fakeInteraction({ user: u, client: aclient, fields: { text: 'Bitte, bitte, bitte.' } });
    await appeals.modals.appeal(sub, [ag.id, String(c.id)]);
    const msg = [...appealCh.msgs.values()].at(-1);
    const banner = fakeMember(ag, { perms: [F.BanMembers] });
    const ask = fakeInteraction({ guild: ag, member: banner, client: aclient, message: msg });
    await appeals.buttons.appealmod(ask, ['deny', String(c.id)]);
    assert.equal(ask.modals[0].data.custom_id, `appealmod:deny:${c.id}`);
    const done = fakeInteraction({ guild: ag, member: banner, client: aclient, message: msg, fields: { reason: 'Nein.' } });
    await appeals.modals.appealmod(done, ['deny', String(c.id)]);
    assert.equal(appeals.list(ag.id, { status: 'denied' }).items[0].decisionReason, 'Nein.');
    assert.ok(u.dms.some((d) => String(d.content).includes('abgelehnt') && String(d.content).includes('Nein.')));
    assert.ok(ag.bansSet.has(u.id));
  });

  console.log('Modmail');
  function mmGuild(o = {}) {
    const g = fakeGuild(o);
    const ch = fakeChannel(g, { name: 'modmail' });
    Object.assign(store.guild(g.id).modmail, { enabled: o.enabled ?? true, channelId: ch.id, staffRoles: o.staffRoles ?? [] });
    return { g, ch };
  }
  await test('Zuordnung: ein Server → direkt, mehrere → Auswahl, gesperrt/ohne Modmail → keiner, laufendes Gespräch hat Vorrang', async () => {
    const user = fakeUser();
    const a = mmGuild(), b = mmGuild(), off = mmGuild({ enabled: false }), notMember = mmGuild();
    for (const x of [a, b, off]) fakeMember(x.g, { user });
    let client = fakeClient([a.g, off.g, notMember.g], [user]);
    let r = await modmail.route(client, user.id);
    assert.equal(r.type, 'one'); assert.equal(r.guilds[0].id, a.g.id);
    client = fakeClient([a.g, b.g, off.g, notMember.g], [user]);
    r = await modmail.route(client, user.id);
    assert.equal(r.type, 'many'); assert.deepEqual(r.guilds.map((g) => g.id).sort(), [a.g.id, b.g.id].sort());
    // Modul abgeschaltet zählt wie aus
    store.guild(b.g.id).general.disabled = ['modmail'];
    assert.equal((await modmail.route(client, user.id)).type, 'one');
    store.guild(b.g.id).general.disabled = [];
    modmail.block(a.g.id, user.id, OWNER);
    modmail.block(b.g.id, user.id, OWNER);
    assert.equal((await modmail.route(client, user.id)).type, 'blocked');
    modmail.unblock(a.g.id, user.id); modmail.unblock(b.g.id, user.id);
    modmail.data(b.g.id).sessions[user.id] = { threadId: 'x', openedAt: 1, lastAt: 2 };
    r = await modmail.route(client, user.id);
    assert.equal(r.type, 'session'); assert.equal(r.guilds[0].id, b.g.id);
    delete modmail.data(b.g.id).sessions[user.id];
    assert.equal((await modmail.route(fakeClient([notMember.g], [user]), user.id)).type, 'none');
  });
  await test('DM → neuer Thread mit Begrüßung, weitere DM in denselben Thread, mehrere Server → Auswahlmenü', async () => {
    const user = fakeUser({ name: 'fragesteller' });
    const a = mmGuild();
    fakeMember(a.g, { user });
    const client = fakeClient([a.g], [user]);
    const dm = (content, extra = {}) => ({ author: user, content, guild: null, attachments: new Map(), react: async () => {}, ...extra });
    await modmail.onDm(dm('Hallo @everyone <@&123> Hilfe'), client);
    assert.equal(a.ch.threads.created.length, 1);
    const th = a.ch.threads.created[0];
    assert.equal(th.name, `fragesteller-${user.id.slice(-4)}`);
    assert.equal(modmail.data(a.g.id).sessions[user.id].threadId, th.id);
    assert.equal(th.sent.length, 2);                       // Kopf + Nachricht
    const relayed = th.sent[1];
    assert.deepEqual(relayed.allowedMentions, { parse: [] });
    assert.ok(!relayed.embeds[0].data.description.includes('@everyone'));
    assert.ok(!relayed.embeds[0].data.description.includes('<@&123>'));
    assert.ok(user.dms.length >= 1);                       // Begrüßung
    const att = new Map([['1', { name: 'bild.png', url: 'https://cdn.discordapp.com/a/bild.png' }]]);
    await modmail.onDm(dm('noch was', { attachments: att }), client);
    assert.equal(a.ch.threads.created.length, 1);
    assert.equal(th.sent.length, 3);
    assert.ok(th.sent[2].embeds[0].data.fields[0].value.includes('https://cdn.discordapp.com/a/bild.png'));
    // zwei Server → Auswahl, nichts weitergeleitet
    const u2 = fakeUser();
    const b = mmGuild(), c = mmGuild();
    fakeMember(b.g, { user: u2 }); fakeMember(c.g, { user: u2 });
    await modmail.onDm({ author: u2, content: 'hi', guild: null, attachments: new Map() }, fakeClient([b.g, c.g], [u2]));
    assert.equal(b.ch.threads.created.length + c.ch.threads.created.length, 0);
    assert.equal(u2.dms[0].components[0].components[0].data.custom_id, 'modmail:pick');
    const pick = fakeInteraction({ user: u2, client: fakeClient([b.g, c.g], [u2]), values: [c.g.id] });
    await modmail.buttons.modmail(pick, ['pick']);
    assert.equal(c.ch.threads.created.length, 1);
    assert.equal(c.ch.threads.created[0].sent.length, 2);
  });
  await test('kein Senden ohne Rechte: Team-Kanal ohne Thread-Recht → kein Thread, Nutzer bekommt Hinweis', async () => {
    const user = fakeUser();
    const g = fakeGuild();
    const ch = fakeChannel(g, { botPerms: [F.ViewChannel, F.SendMessages, F.EmbedLinks] });
    Object.assign(store.guild(g.id).modmail, { enabled: true, channelId: ch.id });
    fakeMember(g, { user });
    await modmail.onDm({ author: user, content: 'hi', guild: null, attachments: new Map() }, fakeClient([g], [user]));
    assert.equal(ch.threads.created.length, 0);
    assert.equal(Object.keys(modmail.data(g.id).sessions).length, 0);
    assert.ok(String(user.dms.at(-1).content).includes('nicht verfügbar'));
  });
  await test('Team-Antwort: nur Team-Rolle oder „Nachrichten verwalten“, „!“ bleibt intern, anonym zeigt „Team“', async () => {
    const user = fakeUser();
    const staffRole = snowflake();
    const a = mmGuild({ staffRoles: [staffRole] });
    fakeMember(a.g, { user });
    const client = fakeClient([a.g], [user]);
    await modmail.onDm({ author: user, content: 'Frage', guild: null, attachments: new Map() }, client);
    const th = a.ch.threads.created[0];
    const roleStaff = fakeMember(a.g, { roles: [staffRole], name: 'helferin' });
    const manager = fakeMember(a.g, { perms: [F.ManageMessages], name: 'mod' });
    const nobody = fakeMember(a.g, { name: 'zufall' });
    assert.equal(modmail.isModmailStaff(roleStaff), true);
    assert.equal(modmail.isModmailStaff(manager), true);
    assert.equal(modmail.isModmailStaff(nobody), false);
    const say = (m, content) => modmail.onThreadMessage({ author: m.user, member: m, guild: a.g, channel: th, content, attachments: new Map(), react: async () => {} }, client);
    const before = user.dms.length;
    await say(nobody, 'ich bin kein Team');
    await say(manager, '!interne Notiz');
    assert.equal(user.dms.length, before);
    await say(roleStaff, 'Antwort @here');
    assert.equal(user.dms.length, before + 1);
    const dm = user.dms.at(-1);
    assert.deepEqual(dm.allowedMentions, { parse: [] });
    assert.ok(dm.embeds[0].data.author.name.startsWith('helferin'));
    assert.ok(!dm.embeds[0].data.description.includes('@here'));
    store.guild(a.g.id).modmail.anonymous = true;
    await say(manager, 'anonym');
    assert.ok(user.dms.at(-1).embeds[0].data.author.name.startsWith('Team'));
    // fremder Thread unter einem anderen Kanal wird ignoriert
    const other = fakeChannel(a.g, { thread: true, parentId: 'anders' });
    await modmail.onThreadMessage({ author: manager.user, member: manager, guild: a.g, channel: other, content: 'x', attachments: new Map() }, client);
    assert.equal(user.dms.length, before + 2);
    // DM zu → Hinweis im Thread
    const closedUser = fakeUser({ dmClosed: true });
    modmail.data(a.g.id).sessions[closedUser.id] = { threadId: th.id, openedAt: 1, lastAt: 1 };
    delete modmail.data(a.g.id).sessions[user.id];
    const sent = th.sent.length;
    await modmail.onThreadMessage({ author: manager.user, member: manager, guild: a.g, channel: th, content: 'hallo?', attachments: new Map() }, fakeClient([a.g], [closedUser]));
    assert.equal(th.sent.length, sent + 1);
  });
  await test('/modmail: Sperrliste, close nur im Thread und nur fürs Team, Schließen-DM', async () => {
    const user = fakeUser();
    const a = mmGuild();
    fakeMember(a.g, { user });
    const client = fakeClient([a.g], [user]);
    const cmd = commands.get('modmail');
    const mod = fakeMember(a.g, { perms: [F.ManageMessages] });
    const nobody = fakeMember(a.g);
    const run = async (m, sub, opts = {}, channel = null) => { const i = fakeInteraction({ guild: a.g, member: m, sub, opts, channel, client }); await cmd.execute(i, client); return i.text(); };
    assert.ok((await run(nobody, 'block', { user })).includes('❌'));
    assert.equal(modmail.isBlocked(a.g.id, user.id), false);
    assert.ok((await run(mod, 'block', { user })).includes('✅'));
    assert.ok((await run(mod, 'block', { user })).includes('❌'));
    assert.equal(modmail.isBlocked(a.g.id, user.id), true);
    const before = user.dms.length;
    await modmail.onDm({ author: user, content: 'hallo', guild: null, attachments: new Map() }, client);
    assert.equal(a.ch.threads.created.length, 0);
    assert.ok(user.dms.length <= before + 1);
    assert.ok((await run(mod, 'unblock', { user })).includes('✅'));
    assert.ok((await run(mod, 'unblock', { user })).includes('❌'));
    modmail._hits.clear();
    await modmail.onDm({ author: user, content: 'jetzt aber', guild: null, attachments: new Map() }, client);
    const th = a.ch.threads.created[0];
    assert.ok(th);
    assert.ok((await run(mod, 'close', {}, a.ch)).includes('❌'));          // nicht im Thread
    assert.ok((await run(nobody, 'close', {}, th)).includes('❌'));        // kein Team
    assert.ok(modmail.data(a.g.id).sessions[user.id]);
    const n = user.dms.length;
    assert.ok((await run(mod, 'close', { reason: 'erledigt' }, th)).includes('✅'));
    assert.equal(modmail.data(a.g.id).sessions[user.id], undefined);
    assert.equal(user.dms.length, n + 1);
    assert.ok(user.dms.at(-1).embeds[0].data.description.includes('erledigt'));
    assert.equal(th.archived, true);
  });
  await test('Bremse: höchstens 5 Nachrichten in 10 s je Nutzer, Bots werden ignoriert', async () => {
    const id = snowflake();
    const t0 = 1_000_000;
    for (let k = 0; k < modmail.RATE_MAX; k++) assert.equal(modmail.rateOk(id, t0 + k), true);
    assert.equal(modmail.rateOk(id, t0 + 10), false);
    assert.equal(modmail.rateOk(id, t0 + modmail.RATE_WINDOW_MS + 10), true);
    const botUser = fakeUser({ bot: true });
    const a = mmGuild();
    fakeMember(a.g, { user: botUser });
    await modmail.events.messageCreate({ author: botUser, content: 'beep', guild: null, attachments: new Map() }, fakeClient([a.g], [botUser]));
    assert.equal(a.ch.threads.created.length, 0);
  });
  await test('Texte entschärft: @everyone/@here/Rollen', () => {
    const s = modmail.defuse('@everyone @here <@&42> <@7>');
    assert.ok(!/@everyone|@here|<@&42>/.test(s));
    assert.ok(s.includes('<@7>'));
  });

  fs.rmSync(process.env.DATA_DIR, { recursive: true, force: true });
  console.log(`\n${passed} bestanden, ${failed} fehlgeschlagen`);
  process.exit(failed ? 1 : 0);
})();
