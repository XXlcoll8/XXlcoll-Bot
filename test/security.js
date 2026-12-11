// Sicherheits-Tests ohne Discord-Verbindung (kleine Attrappen statt echter Discord-Objekte): node test/security.js
const assert = require('assert/strict');
const path = require('path');
const os = require('os');
const fs = require('fs');

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'xxlcoll-bot-security-'));

let passed = 0, failed = 0;
function test(name, fn) {
  try { fn(); passed++; console.log('  ✓', name); } catch (err) { failed++; console.log('  ✗', name, '\n    ', err.message); }
}
async function atest(name, fn) {
  try { await fn(); passed++; console.log('  ✓', name); } catch (err) { failed++; console.log('  ✗', name, '\n    ', err.message); }
}

const { PermissionFlagsBits: F, PermissionsBitField, ChannelType, MessageFlags } = require('discord.js');
const store = require('../src/lib/store');

const BS = String.fromCharCode(92);   // Backslash
const perms = (...flags) => new PermissionsBitField(flags);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let seq = 0;
const snowflake = () => String(100000000000000000n + BigInt(++seq));
const GID = snowflake(), OWNER = snowflake(), BOT = snowflake();
const BOT_CHANNEL_PERMS = [F.ViewChannel, F.SendMessages, F.EmbedLinks, F.ReadMessageHistory, F.ManageMessages];

// ---------- Attrappen: nur die Eigenschaften, die der Bot-Code tatsächlich liest ----------
function fakeMember(guild, o = {}) {
  const id = o.id ?? snowflake();
  const member = {
    id, guild, added: [], removed: [], dms: [],
    displayName: o.displayName ?? o.name ?? 'nutzer',
    permissions: perms(...(o.perms ?? [])),
    permissionsIn: (ch) => ch.permissionsFor(member),
    isCommunicationDisabled: () => false,
    send: async (t) => { member.dms.push(t); },
  };
  member.user = { id, bot: o.bot ?? false, username: o.name ?? 'nutzer', tag: o.name ?? 'nutzer', createdTimestamp: 0, createdAt: new Date(0),
    displayAvatarURL: () => 'https://example.org/a.png', send: member.send };
  member.roles = {
    cache: new Map(),
    highest: { position: o.position ?? 1, comparePositionTo: (role) => (o.position ?? 1) - role.position },
    add: async (r) => { for (const x of [].concat(r)) member.added.push(x.id ?? x); },
    remove: async (r) => { for (const x of [].concat(r)) member.removed.push(x.id ?? x); },
  };
  guild.members.cache.set(id, member);
  return member;
}

function fakeGuild(id = snowflake()) {
  const guild = { id, name: 'Testserver', ownerId: OWNER, memberCount: 3, vanityURLCode: null, systemChannelId: null, rulesChannelId: null, iconURL: () => null,
    roles: { cache: new Map(), everyone: { id } }, channels: { cache: new Map() }, members: { cache: new Map() } };
  guild.members.fetch = async (uid) => { const m = guild.members.cache.get(uid); if (!m) throw new Error('Unknown Member'); return m; };
  guild.members.me = fakeMember(guild, { id: BOT, name: 'bot', bot: true, position: 50, perms: [F.Administrator] });
  store.guild(id).general.language = 'de';   // deutsche Texte erwarten (Interaktionen ohne locale → Server-Sprache)
  return guild;
}

function fakeRole(guild, o = {}) {
  const role = { id: o.id ?? snowflake(), name: o.name ?? 'Rolle', guild, editable: o.editable ?? true, managed: o.managed ?? false,
    mentionable: o.mentionable ?? false, position: o.position ?? 1, permissions: perms(...(o.perms ?? [])) };
  guild.roles.cache.set(role.id, role);
  return role;
}

/** memberPerms = Rechte normaler Mitglieder in diesem Kanal, botPerms = Rechte des Bots */
function fakeChannel(guild, o = {}) {
  const ch = { id: snowflake(), name: o.name ?? 'allgemein', guild, guildId: guild.id, type: ChannelType.GuildText, sent: [], deleted: false,
    isTextBased: () => true, isThread: () => o.thread ?? false,
    permissionsFor: (m) => perms(...(m === guild.members.me ? (o.botPerms ?? BOT_CHANNEL_PERMS) : (o.memberPerms ?? []))),
    messages: { fetch: async () => null },
    send: async (p) => { ch.sent.push(p); return { id: snowflake(), url: 'https://discord.com/channels/1/2/3', pin: async () => {} }; },
    delete: async () => { ch.deleted = true; } };
  guild.channels.cache.set(ch.id, ch);
  return ch;
}

/** Slash-Befehl / Button: opts = Werte der Optionen nach Namen; i.text() = alles, was geantwortet wurde */
function fakeInteraction(guild, member, o = {}) {
  const get = (n) => o.opts?.[n] ?? null;
  const i = { guild, member, user: member.user, client: o.client ?? { user: { id: BOT } }, channel: o.channel ?? null, channelId: o.channel?.id ?? null,
    deferred: false, replied: false, out: [],
    options: { getSubcommand: () => o.sub, getString: get, getInteger: get, getBoolean: get, getChannel: get, getRole: get, getUser: get, getAttachment: get },
    fields: { getTextInputValue: (n) => (n === 'farbe' ? '' : 'Text') },
    reply: async (p) => { i.replied = true; i.out.push(p); },
    editReply: async (p) => { i.out.push(p); },
    deferReply: async () => { i.deferred = true; },
    showModal: async () => { i.out.push('[fenster]'); } };
  i.text = () => i.out.map((p) => (typeof p === 'string' ? p : p.content ?? p.embeds?.[0]?.data?.description ?? '')).join('\n');
  return i;
}

const g = fakeGuild(GID);
const owner = fakeMember(g, { id: OWNER, name: 'chefin' });
const everyone = fakeRole(g, { id: GID, name: '@everyone' });
const harmless = fakeRole(g, { name: 'Gamer', position: 2 });
const adminRole = fakeRole(g, { name: 'Admin', position: 3, perms: [F.Administrator] });
const modRole = fakeRole(g, { name: 'Mod', position: 3, perms: [F.ManageMessages] });

// ---------- Rollen: was darf der Bot vergeben / anpingen, und wer darf das einstellen? ----------
const rolepolicy = require('../src/lib/rolepolicy');
console.log('Rollen-Regeln');
test('grantable: nur harmlose Rollen, die der Bot bearbeiten kann', () => {
  assert.equal(rolepolicy.grantable(harmless), true);
  const others = [adminRole, modRole, everyone, fakeRole(g, { name: 'App', managed: true }), fakeRole(g, { name: 'über dem Bot', editable: false }), null, undefined];
  for (const r of others) assert.equal(rolepolicy.grantable(r), false, r?.name);
  for (const flag of [F.ManageGuild, F.ManageRoles, F.KickMembers, F.BanMembers, F.ModerateMembers, F.MentionEveryone, F.ManageChannels, F.ManageWebhooks]) {
    assert.equal(rolepolicy.grantable(fakeRole(g, { perms: [flag] })), false);
  }
});
test('grantProblem: „Rollen verwalten“ nötig, Rolle muss unter der eigenen liegen', () => {
  const manager = fakeMember(g, { position: 10, perms: [F.ManageRoles] });
  const noRoles = fakeMember(g, { position: 10, perms: [F.ManageGuild] });
  const high = fakeRole(g, { name: 'Hoch', position: 30 });
  assert.equal(rolepolicy.grantProblem(harmless, manager), null);
  assert.equal(typeof rolepolicy.grantProblem(harmless, noRoles), 'string');
  assert.equal(typeof rolepolicy.grantProblem(high, manager), 'string');
  assert.equal(rolepolicy.grantProblem(high, owner), null);                    // Eigentümer: jede harmlose Rolle
  for (const r of [adminRole, modRole, everyone, null]) {                      // … aber nie gefährliche, auch nicht für ihn
    assert.equal(typeof rolepolicy.grantProblem(r, owner), 'string', r?.name);
    assert.equal(typeof rolepolicy.grantProblem(r, manager), 'string', r?.name);
  }
});
test('pingProblem: erwähnbare Rolle oder eigenes Erwähnungsrecht (im Kanal)', () => {
  const news = fakeRole(g, { name: 'News', mentionable: true });
  const quiet = fakeRole(g, { name: 'Alle Spieler' });
  const pinger = fakeMember(g, { perms: [F.MentionEveryone] });
  const plain = fakeMember(g, { perms: [F.ManageMessages] });
  assert.equal(rolepolicy.pingProblem(news, plain, null), null);
  assert.equal(typeof rolepolicy.pingProblem(quiet, plain, null), 'string');
  assert.equal(rolepolicy.pingProblem(quiet, pinger, null), null);
  assert.equal(rolepolicy.pingProblem(quiet, owner, null), null);
  // Mit Kanal zählt das Recht in genau diesem Kanal
  assert.equal(rolepolicy.pingProblem(quiet, plain, fakeChannel(g, { memberPerms: [F.MentionEveryone] })), null);
  assert.equal(typeof rolepolicy.pingProblem(quiet, pinger, fakeChannel(g, { memberPerms: [] })), 'string');
  assert.equal(typeof rolepolicy.pingProblem(undefined, pinger, null), 'string');
});

// ---------- Texte, Logs, Hilfsfunktionen ----------
const util = require('../src/lib/util');
const autoresponder = require('../src/modules/autoresponder');
const leveling = require('../src/modules/leveling');
const LINK = '[Nitro](https://evil.tld)';
console.log('Namen und Logs');
test('safeName: Markdown und maskierte Links werden entschärft', () => {
  const out = util.safeName(`${LINK} **fett** _kursiv_ ||x|| ~~y~~`);
  assert.equal(out.includes(LINK), false);
  for (const c of ['[', ']', '(', ')', '*', '_', '|', '~']) {
    for (let k = out.indexOf(c); k !== -1; k = out.indexOf(c, k + 1)) assert.equal(out[k - 1], BS, `ungeschütztes ${c} in ${out}`);
  }
  assert.equal(util.safeName('max_mustermann'), `max${BS}_mustermann`);
  // Ein Backslash im Namen darf die Entschärfung nicht aufheben (aus Backslash + Klammer wird: zwei Backslashes, dann die geschützte Klammer)
  assert.equal(util.safeName(`${BS}[x](https://e.tld)`), `${BS}${BS}${BS}[x${BS}]${BS}(https://e.tld${BS})`);
  assert.equal(util.safeName(null), '');
});
test('{name} in Begrüßung, Auto-Antwort und Level-Up entschärft – {user} bleibt eine Erwähnung', () => {
  const m = fakeMember(g, { name: LINK, displayName: LINK });
  const texts = [
    util.fillTemplate('{user} | {name} | {server} {count}', m),
    autoresponder.fill('{user} | {name} | {server}', { author: m.user, member: m, guild: g, channelId: '1' }),
    leveling.fill('{user} | {name} | {level}', m, 7),
  ];
  for (const t of texts) {
    assert.ok(t.startsWith(`<@${m.id}> | `), t);
    assert.equal(t.includes(LINK), false, t);
    assert.ok(t.includes(util.safeName(LINK)), t);
  }
});
test('Logs: keine Steuerzeichen aus Namen, nie das ganze Fehlerobjekt', () => {
  const name = util.cleanLog('Server\r\n[honeypot] gefälscht\x1b[2J\u0085');
  assert.equal(/[\u0000-\u001f\u007f-\u009f]/.test(name), false);
  const err = Object.assign(new Error('Missing Access'), { code: 50001, status: 403,
    url: 'https://discord.com/api/v10/interactions/1/GEHEIMES-TOKEN/callback', requestBody: { json: { content: 'privater Inhalt' } } });
  const line = util.errInfo(err);
  assert.ok(line.includes('50001') && line.includes('403') && line.includes('Missing Access'));
  assert.equal(/GEHEIMES-TOKEN|privater Inhalt|interactions/.test(line), false);
  assert.equal(util.errInfo(new Error('Zeile 1\nZeile 2')).includes('\n'), false);
});
test('cooldownMap: sperrt, läuft ab, räumt auf', () => {
  const c = util.cooldownMap(1000, 3);
  assert.equal(c.left('a', 5000, 0), 0);
  c.mark('a', 0);
  assert.equal(c.left('a', 5000, 2000), 3000);
  assert.equal(c.left('a', 5000, 5000), 0);
  for (const k of ['b', 'c', 'd']) c.mark(k, 100000);   // mehr als 3 Einträge → alles, was älter als 1 s ist, fliegt raus
  assert.equal(c.size, 3);
  assert.equal(c.left('d', 5000, 100001), 4999);
});
test('channelProblem: Rechte des Aufrufers im Zielkanal', () => {
  const m = fakeMember(g);
  const need = ['ViewChannel', 'SendMessages', 'ManageMessages'];
  assert.equal(util.channelProblem(m, fakeChannel(g, { memberPerms: [F.ViewChannel, F.SendMessages, F.ManageMessages] }), need), null);
  assert.match(util.channelProblem(m, fakeChannel(g, { memberPerms: [F.ViewChannel, F.SendMessages] }), need, 'de'), /Nachrichten verwalten/);
  assert.equal(typeof util.channelProblem(m, null, need), 'string');
  // In Threads zählt „In Threads schreiben“, nicht „Nachrichten senden“
  assert.equal(typeof util.channelProblem(m, fakeChannel(g, { thread: true, memberPerms: [F.ViewChannel, F.SendMessages] }), ['ViewChannel', 'SendMessages']), 'string');
  assert.equal(util.channelProblem(m, fakeChannel(g, { thread: true, memberPerms: [F.ViewChannel, F.SendMessagesInThreads] }), ['ViewChannel', 'SendMessages']), null);
});
test('botCanSend: fehlende Rechte, Threads, Timeout des Bots', () => {
  assert.equal(util.botCanSend(fakeChannel(g), { embeds: true, history: true }), true);
  assert.equal(util.botCanSend(fakeChannel(g, { botPerms: [F.ViewChannel] })), false);
  assert.equal(util.botCanSend(fakeChannel(g, { botPerms: [F.SendMessages] })), false);
  assert.equal(util.botCanSend(fakeChannel(g, { botPerms: [F.ViewChannel, F.SendMessages] }), { embeds: true }), false);
  assert.equal(util.botCanSend(fakeChannel(g, { botPerms: [F.ViewChannel, F.SendMessages] }), { history: true }), false);
  assert.equal(util.botCanSend(fakeChannel(g, { thread: true, botPerms: [F.ViewChannel, F.SendMessages] })), false);
  assert.equal(util.botCanSend(fakeChannel(g, { thread: true, botPerms: [F.ViewChannel, F.SendMessagesInThreads] })), true);
  assert.equal(util.botCanSend(null), false);
  const muted = fakeGuild();
  muted.members.me.isCommunicationDisabled = () => true;
  assert.equal(util.botCanSend(fakeChannel(muted)), false);
});

// ---------- Strafen, Wortfilter, Befehlsliste ----------
const punish = require('../src/lib/punish');
const automod = require('../src/modules/automod');
const { loadCommands, isGuildOnly } = require('../src/commands');
const commands = loadCommands();
console.log('Strafen und Grenzen');
test('actionProblem: Strafe einstellen nur mit dem passenden eigenen Recht', () => {
  const none = fakeMember(g, { perms: [F.ManageGuild] });
  const all = fakeMember(g, { perms: [F.BanMembers, F.KickMembers, F.ModerateMembers] });
  for (const a of ['ban', 'softban', 'kick', 'timeout']) {
    assert.equal(typeof punish.actionProblem(none, a), 'string', a);
    assert.equal(punish.actionProblem(all, a), null, a);
  }
  assert.equal(typeof punish.actionProblem(fakeMember(g, { perms: [F.KickMembers] }), 'ban'), 'string');
  assert.equal(punish.actionProblem(fakeMember(g, { perms: [F.Administrator] }), 'ban'), null);
  for (const a of ['delete', '__proto__', 'constructor']) assert.equal(punish.actionProblem(none, a), null, a);
});
test('Wortfilter und erlaubte Domains: Obergrenzen', () => {
  assert.equal(automod.wordProblem([], 'pfui'), null);
  for (const w of ['', '   ', 'x'.repeat(61), null]) assert.equal(typeof automod.wordProblem([], w), 'string', JSON.stringify(w));
  assert.equal(automod.wordProblem([], 'x'.repeat(60)), null);
  assert.equal(typeof automod.wordProblem(Array.from({ length: automod.MAX_WORDS }, (_, k) => `w${k}`), 'neu'), 'string');
  assert.equal(automod.wordProblem(Array.from({ length: automod.MAX_WORDS - 1 }, (_, k) => `w${k}`), 'neu'), null);
  assert.equal(automod.domainProblem([], 'meinshop.de'), null);
  for (const d of ['', ' ', 'a b.de', `${'a'.repeat(251)}.de`]) assert.equal(typeof automod.domainProblem([], d), 'string', d.slice(0, 20));
  assert.equal(typeof automod.domainProblem(Array.from({ length: automod.MAX_DOMAINS }, (_, k) => `d${k}.de`), 'neu.de'), 'string');
});
test('Befehle ohne Server-Bezug bleiben ohne Server nutzbar, alle anderen sind als Server-Befehl erkennbar', () => {
  const free = [...commands.values()].filter((c) => !isGuildOnly(c)).map((c) => c.data.name).sort();
  assert.deepEqual(free, ['avatar', 'deals', 'epic', 'feedback', 'free', 'help', 'ping', 'price', 'remind', 'steam-sales', 'wishlist']);
});

// ---------- Gewinnspiele ----------
const giveaways = require('../src/modules/giveaways');
const noClient = { user: { id: BOT }, channels: { fetch: async () => null } };
const gwId = snowflake(), foreignId = snowflake();
const newGiveaway = (guildId) => ({ guildId, channelId: snowflake(), prize: 'Key', winners: 1, hostId: OWNER, endsAt: Date.now() + 60000, entrants: ['1', '2'], winnerIds: [], ended: false });
store.giveaways[gwId] = newGiveaway(GID);
store.giveaways[foreignId] = newGiveaway(snowflake());   // gehört einem anderen Server
console.log('Gewinnspiele');
test('Nachrichten-ID: nur Snowflakes und nur eigene Einträge', () => {
  for (const bad of ['__proto__', 'constructor', 'toString', 'hasOwnProperty', '', 'abc', '123', `${gwId}0000`, ` ${gwId}`, null, undefined, 42, {}]) {
    assert.equal(giveaways.get(bad), null, String(bad));
  }
  assert.equal(giveaways.get(gwId), store.giveaways[gwId]);
});
test('find: Gewinnspiele anderer Server bleiben unerreichbar', () => {
  assert.equal(giveaways.find(gwId, GID), store.giveaways[gwId]);
  assert.equal(giveaways.find(` ${gwId} `, GID), store.giveaways[gwId]);
  assert.equal(giveaways.find(foreignId, GID), null);
  assert.equal(giveaways.find(gwId, undefined), null);
  assert.equal(giveaways.find('__proto__', GID), null);
});

async function main() {
  await atest('end/reroll mit „__proto__“ verändern Object.prototype nicht', async () => {
    for (const id of ['__proto__', 'constructor', 'prototype']) {
      assert.equal(await giveaways.end(noClient, id), null, id);
      assert.equal(await giveaways.reroll(noClient, id, 1), null, id);
    }
    assert.equal(({}).ended, undefined);
    assert.equal(({}).endedAt, undefined);
    assert.equal(({}).winnerIds, undefined);
    assert.equal(Object.hasOwn(Object.prototype, 'ended'), false);
  });
  await atest('/giveaway end|reroll: fremder Server und „__proto__“ werden abgelehnt', async () => {
    const admin = fakeMember(g, { perms: [F.ManageGuild] });
    for (const [sub, id] of [['end', foreignId], ['reroll', foreignId], ['end', '__proto__'], ['reroll', '__proto__'], ['end', 'abc']]) {
      const i = fakeInteraction(g, admin, { sub, opts: { message_id: id }, client: noClient });
      await commands.get('giveaway').execute(i);
      assert.ok(i.text().includes('❌'), `${sub} ${id}: ${i.text()}`);
    }
    assert.equal(store.giveaways[foreignId].ended, false);
    assert.deepEqual(store.giveaways[foreignId].winnerIds, []);
    assert.equal(({}).ended, undefined);
    const i = fakeInteraction(g, admin, { sub: 'end', opts: { message_id: gwId }, client: noClient });
    await commands.get('giveaway').execute(i);
    assert.ok(i.text().includes('✅'), i.text());
    assert.equal(store.giveaways[gwId].ended, true);
    assert.equal(store.giveaways[gwId].winnerIds.length, 1);
  });

  // ---------- Befehle: Rechte im Zielkanal, Pings, Rangordnung ----------
  console.log('Befehle');
  const POST = [F.ViewChannel, F.SendMessages];
  await atest('/say: „Nachrichten verwalten“ muss im Zielkanal gelten', async () => {
    const mod = fakeMember(g);
    const here = fakeChannel(g, { memberPerms: [...POST, F.ManageMessages] });
    const other = fakeChannel(g, { memberPerms: POST });
    const refused = fakeInteraction(g, mod, { channel: here, opts: { text: 'hallo', channel: other } });
    await commands.get('say').execute(refused);
    assert.equal(other.sent.length, 0);
    assert.ok(refused.text().includes('❌'));
    await commands.get('say').execute(fakeInteraction(g, mod, { channel: here, opts: { text: 'hallo' } }));
    assert.equal(here.sent.length, 1);
  });
  await atest('/announce: @everyone und stumme Rollen nur mit Erwähnungsrecht – auch beim Absenden des Fensters', async () => {
    const cmd = commands.get('announce');
    const mod = fakeMember(g);
    const chan = fakeChannel(g, { memberPerms: [...POST, F.ManageMessages] });
    const quiet = fakeRole(g, { name: 'Alle' });
    for (const role of [everyone, quiet]) {
      const i = fakeInteraction(g, mod, { channel: chan, opts: { channel: chan, ping: role } });
      await cmd.execute(i);
      assert.ok(i.text().includes('❌') && !i.text().includes('[fenster]'), i.text());
      const forged = fakeInteraction(g, mod, { channel: chan });          // Fenster mit frei gewählter custom_id
      await cmd.modal(forged, `${chan.id}:${role.id}`);
      assert.ok(forged.text().includes('❌'), forged.text());
    }
    assert.equal(chan.sent.length, 0);
    const hidden = fakeChannel(g, { memberPerms: [] });                    // Kanal, in dem der Aufrufer nichts darf
    await cmd.modal(fakeInteraction(g, mod, { channel: chan }), `${hidden.id}:`);
    assert.equal(hidden.sent.length, 0);
    const open = fakeInteraction(g, mod, { channel: chan, opts: { channel: chan } });
    await cmd.execute(open);
    assert.ok(open.text().includes('[fenster]'));
    const loud = fakeChannel(g, { memberPerms: [...POST, F.ManageMessages, F.MentionEveryone] });
    await cmd.modal(fakeInteraction(g, mod, { channel: loud }), `${loud.id}:${GID}`);
    assert.equal(loud.sent.length, 1);
    assert.deepEqual(loud.sent[0].allowedMentions, { parse: ['everyone'] });
  });
  await atest('/warn: nur anwesende Mitglieder unter der eigenen Rolle, mit Pause und Obergrenze', async () => {
    const cmd = commands.get('warn');
    const warn = async (mod, user) => { const i = fakeInteraction(g, mod, { opts: { member: user, reason: 'Klick hier: evil.tld' } }); await cmd.execute(i); return i.text(); };
    const count = (id) => (store.allWarnings(GID)[id] ?? []).length;
    const mod = fakeMember(g, { position: 10, perms: [F.ModerateMembers] });
    let dms = 0;
    const stranger = { id: snowflake(), bot: false, tag: 'fremd', send: async () => { dms++; } };   // nicht auf dem Server
    assert.ok((await warn(mod, stranger)).includes('❌'));
    assert.equal(dms, 0);
    assert.equal(Object.hasOwn(store.allWarnings(GID), stranger.id), false);
    const boss = fakeMember(g, { position: 20 }), robot = fakeMember(g, { bot: true });
    for (const m of [boss, robot, owner, mod]) {
      assert.ok((await warn(mod, m.user)).includes('❌'), m.user.tag);
      assert.equal(count(m.id), 0);
      assert.equal(m.dms.length, 0);
    }
    const target = fakeMember(g, { position: 1 });
    assert.ok((await warn(mod, target.user)).includes('✅'));
    assert.equal(count(target.id), 1);
    assert.equal(target.dms.length, 1);
    assert.ok((await warn(mod, target.user)).includes('❌'));                    // sofort noch einmal → Pause
    assert.equal(count(target.id), 1);
    const full = fakeMember(g, { position: 1 });
    store.warnings(GID, full.id).push(...Array.from({ length: 50 }, (_, k) => ({ id: String(k), reason: 'x', modId: '1', at: 0 })));
    assert.ok((await warn(fakeMember(g, { position: 10, perms: [F.ModerateMembers] }), full.user)).includes('❌'));
    assert.equal(count(full.id), 50);
  });
  await atest('/remove-warning nicht für sich selbst, /untimeout und /purge-user mit Rangordnung', async () => {
    const mod = fakeMember(g, { position: 10, perms: [F.ModerateMembers, F.ManageMessages] });
    store.warnings(GID, mod.id).push({ id: 'w1', reason: 'x', modId: '1', at: 0 });
    await commands.get('remove-warning').execute(fakeInteraction(g, mod, { opts: { member: mod.user } }));
    assert.equal(store.allWarnings(GID)[mod.id].length, 1);
    const boss = fakeMember(g, { position: 20 });
    let lifted = 0;
    boss.timeout = async () => { lifted++; };
    await commands.get('untimeout').execute(fakeInteraction(g, mod, { opts: { member: boss.user } }));
    assert.equal(lifted, 0);
    const purge = fakeInteraction(g, mod, { opts: { member: boss.user } });
    await commands.get('purge-user').execute(purge);
    assert.ok(purge.text().includes('❌') && !purge.deferred);
    // „Nachrichten verwalten“ nur in einem Kanal reicht für /purge-user (alle Kanäle) nicht
    const local = fakeInteraction(g, fakeMember(g, { position: 10 }), { opts: { member: fakeMember(g).user } });
    await commands.get('purge-user').execute(local);
    assert.ok(local.text().includes('❌') && !local.deferred);
  });
  await atest('/slowmode: „Kanäle verwalten“ muss im Zielkanal gelten', async () => {
    const mod = fakeMember(g);
    let set = 0;
    const own = fakeChannel(g, { memberPerms: [F.ViewChannel, F.ManageChannels] }), foreign = fakeChannel(g, { memberPerms: [F.ViewChannel] });
    own.setRateLimitPerUser = foreign.setRateLimitPerUser = async () => { set++; };
    await commands.get('slowmode').execute(fakeInteraction(g, mod, { channel: own, opts: { seconds: 30, channel: foreign } }));
    assert.equal(set, 0);
    await commands.get('slowmode').execute(fakeInteraction(g, mod, { channel: own, opts: { seconds: 30 } }));
    assert.equal(set, 1);
  });
  await atest('/setup autorole, /role-panel, /verification: keine gefährlichen Rollen, „Rollen verwalten“ nötig', async () => {
    const cfg = store.guild(GID);
    const admin = fakeMember(g, { position: 10, perms: [F.ManageGuild, F.ManageRoles] });
    const noRoles = fakeMember(g, { position: 10, perms: [F.ManageGuild] });
    const autorole = async (m, rolle) => commands.get('setup').execute(fakeInteraction(g, m, { sub: 'autorole', opts: { role: rolle } }));
    await autorole(admin, adminRole);
    await autorole(admin, modRole);
    await autorole(noRoles, harmless);
    assert.deepEqual(cfg.welcome.autoroles, []);
    await autorole(admin, harmless);
    assert.deepEqual(cfg.welcome.autoroles, [harmless.id]);
    cfg.welcome.autoroles.push(modRole.id);            // Altbestand: Entfernen muss weiter gehen
    await autorole(noRoles, modRole);
    assert.deepEqual(cfg.welcome.autoroles, [harmless.id]);

    const panel = fakeChannel(g, { memberPerms: [F.ViewChannel, F.SendMessages] });
    await commands.get('role-panel').execute(fakeInteraction(g, admin, { opts: { channel: panel, title: 'Rollen', role1: harmless, role2: modRole } }));
    await commands.get('role-panel').execute(fakeInteraction(g, noRoles, { opts: { channel: panel, title: 'Rollen', role1: harmless } }));
    await commands.get('verification').execute(fakeInteraction(g, admin, { opts: { channel: panel, role: adminRole } }));
    assert.equal(panel.sent.length, 0);
    assert.equal(cfg.verify.roleId, null);
    await commands.get('verification').execute(fakeInteraction(g, admin, { opts: { channel: panel, role: harmless } }));
    await commands.get('role-panel').execute(fakeInteraction(g, admin, { opts: { channel: panel, title: 'Rollen', role1: harmless } }));
    assert.equal(panel.sent.length, 2);
    assert.equal(cfg.verify.roleId, harmless.id);
  });
  await atest('/honeypot und /automod: Strafen einstellen nur mit dem passenden eigenen Recht', async () => {
    const hp = store.guild(GID).honeypot, am = store.guild(GID).automod;
    const weak = fakeMember(g, { perms: [F.ManageGuild] });
    const strong = fakeMember(g, { perms: [F.ManageGuild, F.BanMembers, F.KickMembers, F.ModerateMembers] });
    const run = (name, m, sub, opts) => commands.get(name).execute(fakeInteraction(g, m, { sub, opts }));
    hp.action = 'timeout';
    await run('honeypot', weak, 'action', { action: 'ban' });
    assert.equal(hp.action, 'timeout');
    await run('honeypot', strong, 'action', { action: 'ban' });
    assert.equal(hp.action, 'ban');
    const bait = fakeChannel(g);
    await run('honeypot', weak, 'set', { channel: bait, warning: false });      // Aktion „ban“ ohne Bannrecht
    assert.equal(hp.enabled, false);
    g.systemChannelId = bait.id;                                                     // Kanal für Systemnachrichten
    await run('honeypot', strong, 'set', { channel: bait, warning: false });
    g.systemChannelId = null;
    g.rulesChannelId = bait.id;                                                      // Regelkanal
    await run('honeypot', strong, 'set', { channel: bait, warning: false });
    g.rulesChannelId = null;
    assert.equal(hp.enabled, false);
    await run('honeypot', strong, 'set', { channel: bait, warning: false });
    assert.equal(hp.enabled, true);
    assert.equal(hp.channelId, bait.id);
    hp.enabled = false;

    await run('automod', weak, 'account-age', { days: 7 });
    assert.equal(am.minAccountAgeDays, 0);
    await run('automod', weak, 'compromised-action', { action: 'ban' });
    assert.equal(am.compromisedAction, 'timeout');
    am.antiSpam = false;
    await run('automod', weak, 'filter', { filter: 'antiSpam', enabled: true });           // Filter verhängt Timeouts
    assert.equal(am.antiSpam, false);
    await run('automod', strong, 'filter', { filter: 'antiSpam', enabled: true });
    await run('automod', strong, 'account-age', { days: 7 });
    assert.equal(am.antiSpam, true);
    assert.equal(am.minAccountAgeDays, 7);
    await run('automod', weak, 'account-age', { days: 0 });                            // abschalten darf jeder mit „Server verwalten“
    assert.equal(am.minAccountAgeDays, 0);
  });
  await atest('/automod word: leere Wörter und volle Liste werden abgelehnt, Entfernen geht immer', async () => {
    const am = store.guild(GID).automod;
    const admin = fakeMember(g, { perms: [F.ManageGuild] });
    const word = (wort) => commands.get('automod').execute(fakeInteraction(g, admin, { sub: 'word', opts: { word: wort } }));
    await word('   ');
    assert.deepEqual(am.badWords, []);
    am.badWords.push(...Array.from({ length: 200 }, (_, k) => `wort${k}`));
    await word('neu');
    assert.equal(am.badWords.length, 200);
    await word('wort5');
    assert.equal(am.badWords.length, 199);
    am.badWords.length = 0;
  });

  // ---------- Tickets ----------
  const tickets = require('../src/modules/tickets');
  console.log('Tickets');
  test('Ticket-Zuordnung nur über gespeicherte Kanäle; @everyone ist kein Support', () => {
    const cfg = { open: { 111: 'c1' }, supportRoles: [GID] };
    assert.equal(tickets.ticketOwner(cfg, 'c1'), '111');
    assert.equal(tickets.ticketOwner(cfg, 'c2'), null);
    assert.equal(tickets.ticketOwner(cfg, undefined), null);
    const anyone = fakeMember(g);
    anyone.roles.cache.set(GID, everyone);
    assert.equal(tickets.isSupport(anyone, cfg), false);
  });
  await atest('Schließen löscht keinen Kanal, der nur „ticket-…“ heißt', async () => {
    const tg = fakeGuild();
    const cfg = store.guild(tg.id).tickets;
    const role = fakeRole(tg, { name: 'Support' });
    cfg.supportRoles.push(role.id);
    const supporter = fakeMember(tg);
    supporter.roles.cache.set(role.id, role);
    const rules = fakeChannel(tg, { name: 'ticket-regeln' });
    const i = fakeInteraction(tg, supporter, { channel: rules });
    await tickets.close(i);
    assert.ok(i.text().includes('kein Ticket-Kanal'), i.text());
    // Ein gespeichertes Ticket darf das Support-Team schließen; ein Fremder nicht
    const real = fakeChannel(tg, { name: 'ticket-0001-kunde' });
    const customer = fakeMember(tg);
    cfg.open[customer.id] = real.id;
    await tickets.close(fakeInteraction(tg, fakeMember(tg), { channel: real }));
    assert.equal(cfg.open[customer.id], real.id);
    await tickets.close(fakeInteraction(tg, supporter, { channel: real }));
    assert.equal(Object.hasOwn(cfg.open, customer.id), false);
    await sleep(30);
    assert.equal(rules.deleted, false);
  });
  await atest('/ticket add und support-role: nur Berechtigte, nie @everyone', async () => {
    const tg = fakeGuild();
    const cfg = store.guild(tg.id).tickets;
    const room = fakeChannel(tg);
    let edits = 0;
    room.permissionOverwrites = { edit: async () => { edits++; } };
    const customer = fakeMember(tg), guest = fakeMember(tg), friend = fakeMember(tg);
    cfg.open[customer.id] = room.id;
    const add = (m) => commands.get('ticket').execute(fakeInteraction(tg, m, { sub: 'add', channel: room, opts: { member: friend.user } }));
    await add(guest);
    assert.equal(edits, 0);
    await add(customer);
    assert.equal(edits, 1);
    const admin = fakeMember(tg, { perms: [F.ManageGuild] });
    const allRole = fakeRole(tg, { id: tg.id, name: '@everyone' });
    for (const rolle of [allRole, fakeRole(tg, { managed: true })]) {
      await commands.get('ticket').execute(fakeInteraction(tg, admin, { sub: 'support-role', opts: { role: rolle } }));
    }
    assert.deepEqual(cfg.supportRoles, []);
  });
  await atest('Ticket öffnen: parallele Klicks → ein Kanal; danach Wartezeit und Obergrenze', async () => {
    const tg = fakeGuild();
    const cfg = store.guild(tg.id).tickets;
    let created = 0;
    tg.channels.create = async (o) => { created++; await sleep(15); return fakeChannel(tg, { name: o.name }); };
    const customer = fakeMember(tg, { name: 'kunde' });
    const clicks = [1, 2, 3, 4, 5].map(() => fakeInteraction(tg, customer));
    await Promise.all(clicks.map((i) => tickets.open(i)));
    assert.equal(created, 1);
    assert.equal(Object.keys(cfg.open).length, 1);
    delete cfg.open[customer.id];                                  // Ticket geschlossen → sofort ein neues?
    const again = fakeInteraction(tg, customer);
    await tickets.open(again);
    assert.equal(created, 1);
    assert.ok(again.text().includes('warte'), again.text());
    for (let k = 0; k < tickets.MAX_OPEN; k++) cfg.open[snowflake()] = fakeChannel(tg).id;
    const late = fakeInteraction(tg, fakeMember(tg));
    await tickets.open(late);
    assert.equal(created, 1);
    assert.ok(late.text().includes('zu viele Tickets'), late.text());
  });

  // ---------- Automatische Rollenvergabe ----------
  console.log('Rollenvergabe');
  await atest('Autorollen: nicht für Bots, nie gefährliche Rollen', async () => {
    const wg = fakeGuild();
    const fine = fakeRole(wg), bad = fakeRole(wg, { perms: [F.BanMembers] });
    store.guild(wg.id).welcome.autoroles.push(fine.id, bad.id);
    const human = fakeMember(wg), robot = fakeMember(wg, { bot: true });
    await require('../src/modules/welcome').onJoin(human);
    await require('../src/modules/welcome').onJoin(robot);
    assert.deepEqual(human.added, [fine.id]);
    assert.deepEqual(robot.added, []);
  });
  await atest('Level-Belohnungen: gefährliche Rollen weder vergeben noch entfernen', async () => {
    const lg = fakeGuild();
    const r1 = fakeRole(lg), r2 = fakeRole(lg), staff = fakeRole(lg, { perms: [F.KickMembers] });
    const m = fakeMember(lg);
    await leveling.applyRewards(m, 10, { stackRewards: true, rewards: [{ level: 1, roleId: r1.id }, { level: 5, roleId: staff.id }] });
    assert.deepEqual(m.added, [r1.id]);
    const m2 = fakeMember(lg);                                      // „nur höchste behalten“: r1 darf weg, die Team-Rolle nicht
    m2.roles.cache.set(r1.id, r1);
    m2.roles.cache.set(staff.id, staff);
    await leveling.applyRewards(m2, 10, { stackRewards: false, rewards: [{ level: 1, roleId: r1.id }, { level: 2, roleId: staff.id }, { level: 5, roleId: r2.id }] });
    assert.deepEqual(m2.added, [r2.id]);
    assert.deepEqual(m2.removed, [r1.id]);
  });
  await atest('Buttons: Verifizierung nur mit der gespeicherten Rolle, Rollen-Button nie gefährlich', async () => {
    const roles = require('../src/modules/roles');
    const rg = fakeGuild();
    const verified = fakeRole(rg), other = fakeRole(rg), boss = fakeRole(rg, { perms: [F.Administrator] });
    store.guild(rg.id).verify.roleId = verified.id;
    const m = fakeMember(rg);
    await roles.onVerifyButton(fakeInteraction(rg, m), other.id);     // gefälschte custom_id
    await roles.onVerifyButton(fakeInteraction(rg, m), boss.id);
    // Rollen-Knopf, der wirklich auf dem Panel steht (custom_id role:<id>)
    const panelClick = (id, onMessage = [id]) => Object.assign(fakeInteraction(rg, m), {
      customId: `role:${id}`, message: { components: [{ components: onMessage.map((x) => ({ customId: `role:${x}` })) }] } });
    await roles.onRoleButton(panelClick(boss.id), boss.id);
    assert.deepEqual(m.added, []);
    await roles.onRoleButton(panelClick(other.id, [verified.id]), other.id);   // Knopf steht nicht auf der Nachricht
    await roles.onRoleButton(fakeInteraction(rg, m), other.id);                // ganz ohne Nachricht
    assert.deepEqual(m.added, []);
    await roles.onVerifyButton(fakeInteraction(rg, m), verified.id);
    await roles.onRoleButton(panelClick(other.id), other.id);
    assert.deepEqual(m.added, [verified.id, other.id]);
    verified.permissions = perms(F.ManageRoles);                      // Rolle bekommt nachträglich Verwaltungsrechte
    const m2 = fakeMember(rg);
    await roles.onVerifyButton(fakeInteraction(rg, m2), verified.id);
    assert.deepEqual(m2.added, []);
  });
  await atest('Reaktionsrollen: gefährliche Rolle wird nicht vergeben', async () => {
    const reactionroles = require('../src/modules/reactionroles');
    const xg = fakeGuild();
    const fine = fakeRole(xg), danger = fakeRole(xg, { perms: [F.ManageGuild] });
    const mid = snowflake();
    store.guild(xg.id).reactionRoles.messages.push({ messageId: mid, channelId: '1', mode: 'normal', pairs: [{ emoji: '⭐', roleId: danger.id }, { emoji: '🎮', roleId: fine.id }] });
    const m = fakeMember(xg);
    const reaction = (name) => ({ emoji: { id: null, name }, message: { id: mid, guild: xg, reactions: { cache: [] } } });
    await reactionroles.onAdd(reaction('⭐'), m.user);
    assert.deepEqual(m.added, []);
    await reactionroles.onAdd(reaction('🎮'), m.user);
    assert.deepEqual(m.added, [fine.id]);
  });

  // ---------- Automod und Auto-Antworten ----------
  console.log('Automod und Auto-Antworten');
  await atest('Automod: mehrere gleichzeitige Nachrichten ergeben eine Aktion', async () => {
    const ag = fakeGuild();
    store.guild(ag.id).automod.badWords.push('pfui');
    const chan = fakeChannel(ag);
    const m = fakeMember(ag);
    let deletes = 0;
    const message = () => ({ guild: ag, member: m, author: m.user, channelId: chan.id, id: snowflake(), content: 'so ein pfui hier', webhookId: null,
      attachments: new Map(), mentions: { users: new Map(), roles: new Map() }, client: { user: { id: BOT } },
      deletable: true, delete: async () => { deletes++; await sleep(5); } });
    const handled = await Promise.all([message(), message(), message()].map((msg) => automod.handle(msg)));
    assert.deepEqual(handled, [true, true, true]);
    assert.equal(deletes, 3);                                                                 // gelöscht wird jede Nachricht …
    assert.equal(store.allWarnings(ag.id)[m.id].length, 1);                                   // … verwarnt, angeschrieben
    assert.equal(m.dms.length, 1);
    assert.equal(store.events(ag.id).filter((e) => e.kind === 'automod').length, 1);          // und protokolliert nur einmal
  });
  await atest('Auto-Antworten: Mindest-Abklingzeit, Pause je Mitglied, kein Sendeversuch ohne Recht', async () => {
    const rg = fakeGuild();
    const item = (id, trigger, response) => ({ id, trigger, match: 'contains', response, reply: false, cooldownSec: 0, channels: [] });
    store.guild(rg.id).autoresponder.items.push(item('a1', 'hallo', 'Hi {name}!'), item('a2', 'tschüss', 'Bye'));
    const chan = fakeChannel(rg), locked = fakeChannel(rg, { botPerms: [F.ViewChannel] });
    const u1 = fakeMember(rg, { displayName: LINK }), u2 = fakeMember(rg), u3 = fakeMember(rg), u4 = fakeMember(rg);
    const say = (m, content, c = chan) => autoresponder.onMessage({ guild: rg, author: m.user, member: m, content, channelId: c.id, channel: c, webhookId: null });
    await say(u1, 'hallo');
    assert.equal(chan.sent.length, 1);
    assert.equal(chan.sent[0].content.includes(LINK), false);
    await say(u2, 'hallo');          // gleiche Antwort im selben Kanal nach < 3 s – trotz cooldownSec 0 keine zweite
    await say(u1, 'tschüss');        // andere Antwort, aber dasselbe Mitglied nach < 3 s
    assert.equal(chan.sent.length, 1);
    await say(u3, 'tschüss');        // anderes Mitglied, andere Antwort → erlaubt
    assert.equal(chan.sent.length, 2);
    await say(u4, 'hallo', locked);  // Bot darf dort nicht schreiben → gar nicht erst versuchen
    assert.equal(locked.sent.length, 0);
  });

  // ---------- Prüfung 27.11.2026: Slash-Befehle mit denselben Regeln wie das Dashboard ----------
  await atest('/setup log|message-log: eigenes Recht + Schreibrecht im Ziel-Kanal nötig', async () => {
    const sg = fakeGuild();
    const cfg = store.guild(sg.id);
    const open = fakeChannel(sg, { memberPerms: [F.ViewChannel, F.SendMessages] });
    const closed = fakeChannel(sg, { memberPerms: [] });
    const manager = fakeMember(sg, { perms: [F.ManageGuild] });
    const auditor = fakeMember(sg, { perms: [F.ManageGuild, F.ViewAuditLog] });
    const admin = fakeMember(sg, { perms: [F.ManageGuild, F.Administrator] });
    const run = (m, sub, kanal) => commands.get('setup').execute(fakeInteraction(sg, m, { sub, opts: { channel: kanal } }));
    await run(manager, 'message-log', open);
    await run(auditor, 'message-log', open);
    await run(manager, 'log', open);
    await run(auditor, 'log', closed);          // darf dort selbst nicht schreiben
    assert.equal(cfg.messageLogChannel ?? null, null);
    assert.equal(cfg.logChannel ?? null, null);
    await run(auditor, 'log', open);
    await run(admin, 'message-log', open);
    assert.equal(cfg.logChannel, open.id);
    assert.equal(cfg.messageLogChannel, open.id);
    const greet = fakeMember(sg, { perms: [F.ManageGuild] });
    await commands.get('setup').execute(fakeInteraction(sg, greet, { sub: 'welcome', opts: { channel: closed } }));
    assert.notEqual(cfg.welcome.channelId, closed.id);
  });
  await atest('Nachrichten-Log ohne eigenen Kanal landet nicht im Moderations-Log', async () => {
    const { messageLog } = require('../src/lib/log');
    const lg = fakeGuild();
    const modlogCh = fakeChannel(lg);
    store.guild(lg.id).logChannel = modlogCh.id;
    await messageLog(lg, { content: 'gelöscht' });
    assert.equal(modlogCh.sent.length, 0);
    const msgCh = fakeChannel(lg);
    store.guild(lg.id).messageLogChannel = msgCh.id;
    await messageLog(lg, { content: 'gelöscht' });
    assert.equal(msgCh.sent.length, 1);
  });
  await atest('/ticket support-role: „Rollen verwalten“ und Rolle unter der eigenen nötig', async () => {
    const tg = fakeGuild();
    const cfg = store.guild(tg.id).tickets;
    const low = fakeRole(tg, { position: 2 }), high = fakeRole(tg, { position: 20 });
    const manager = fakeMember(tg, { perms: [F.ManageGuild], position: 10 });
    const roleAdmin = fakeMember(tg, { perms: [F.ManageGuild, F.ManageRoles], position: 10 });
    const run = (m, rolle) => commands.get('ticket').execute(fakeInteraction(tg, m, { sub: 'support-role', opts: { role: rolle } }));
    await run(manager, low);
    await run(roleAdmin, high);
    assert.deepEqual(cfg.supportRoles, []);
    await run(roleAdmin, low);
    assert.deepEqual(cfg.supportRoles, [low.id]);
    await run(manager, low);                    // Entfernen geht weiter ohne Zusatzrecht
    assert.deepEqual(cfg.supportRoles, []);
  });
  await atest('Starboard kopiert nichts aus privaten Kanälen in öffentlichere', async () => {
    const { leaks } = require('../src/modules/starboard');
    const sg = fakeGuild();
    const everyoneRole = fakeRole(sg, { id: sg.id, name: '@everyone' });
    sg.roles.everyone = everyoneRole;
    const team = fakeRole(sg, { name: 'Team' }), vip = fakeRole(sg, { name: 'VIP' });
    const ch = (viewers, overwrites = []) => ({
      guild: sg, isThread: () => false,
      permissionsFor: (who) => perms(...(viewers.includes(who) ? [F.ViewChannel] : [])),
      permissionOverwrites: { cache: new Map(overwrites.map((r) => [r.id, { id: r.id, type: 0, allow: perms(F.ViewChannel) }])) },
    });
    const pub = ch([everyoneRole, team, vip]);
    const teamOnly = ch([team], [team]);
    const teamAndVip = ch([team, vip], [team, vip]);
    assert.equal(leaks(pub, teamOnly), false);          // öffentlich → überall hin
    assert.equal(leaks(teamOnly, pub), true);           // privat → öffentlich: nein
    assert.equal(leaks(teamOnly, teamAndVip), true);    // VIP sieht das Board, aber nicht die Quelle
    assert.equal(leaks(teamAndVip, teamOnly), false);   // Board-Leser sehen die Quelle auch
  });
  await atest('Dashboard: Kanal-Felder nur mit eigenem Schreibrecht, Belohnungs-Level und Support-Rolle geprüft', async () => {
    const { policyErrors } = require('../src/dashboard/server')._test;
    const dg = fakeGuild();
    const cfg = store.guild(dg.id);
    const open = fakeChannel(dg, { memberPerms: [F.ViewChannel, F.SendMessages] });
    const closed = fakeChannel(dg, { memberPerms: [F.ViewChannel] });
    const manager = fakeMember(dg, { perms: [F.ManageGuild], position: 10 });
    const ctx = { guild: dg, member: manager };
    assert.ok(policyErrors(ctx, 'welcome', { channelId: closed.id }, cfg).channelId);
    assert.ok(policyErrors(ctx, 'socials', { liveChannelId: closed.id }, cfg).liveChannelId);
    assert.ok(policyErrors(ctx, 'starboard', { channelId: closed.id }, cfg).channelId);
    assert.deepEqual(policyErrors(ctx, 'welcome', { channelId: open.id }, cfg), {});
    cfg.welcome.channelId = closed.id;                                   // unveränderter Altbestand bleibt speicherbar
    assert.deepEqual(policyErrors(ctx, 'welcome', { channelId: closed.id }, cfg), {});

    const reward = fakeRole(dg, { position: 2 });
    cfg.leveling.rewards = [{ level: 50, roleId: reward.id }];
    assert.ok(policyErrors(ctx, 'leveling', { rewards: [{ level: 1, roleId: reward.id }] }, cfg).rewards);   // Level senken = neue Vergabe
    assert.deepEqual(policyErrors(ctx, 'leveling', { rewards: [{ level: 50, roleId: reward.id }] }, cfg), {});

    const roleAdmin = fakeMember(dg, { perms: [F.ManageGuild, F.ManageRoles], position: 5 });
    const above = fakeRole(dg, { position: 9 });
    assert.ok(policyErrors({ guild: dg, member: roleAdmin }, 'tickets', { supportRoles: [above.id] }, cfg).supportRoles);
    assert.deepEqual(policyErrors({ guild: dg, member: roleAdmin }, 'tickets', { supportRoles: [reward.id] }, cfg), {});
  });
  test('Adress-Sperre: eigenes IPv6-Heimnetz zählt als lokal', () => {
    const { isPrivateIp } = require('../src/lib/socials/net');
    const own = Object.values(os.networkInterfaces()).flat()
      .find((i) => i && !i.internal && (i.family === 'IPv6' || i.family === 6) && /^[23]/.test(i.address));
    if (!own) { console.log('    (kein öffentliches IPv6 auf diesem Rechner – übersprungen)'); return; }
    const prefix = own.address.split(':').slice(0, 4).join(':');
    assert.equal(isPrivateIp(`${prefix}::1`), true);                // z. B. die FritzBox im selben /64
    assert.equal(isPrivateIp('2606:4700:4700::1111'), false);       // öffentliches Ziel bleibt erlaubt
  });

  // ---------- Neue Funktionen 27.11.2026 ----------
  await atest('Gewinnspiel: Bedingungen, Bonuslose, Keys nur für Gewinner', async () => {
    const giveaways = require('../src/modules/giveaways');
    const secretbox = require('../src/lib/secretbox');
    const fg = fakeGuild();
    const vip = fakeRole(fg, { name: 'VIP' }), member = fakeRole(fg, { name: 'Mitglied' });
    assert.deepEqual(giveaways.parseKeys('AAAA-1111, BBBB-2222\nCCCC-3333', 'de'), ['AAAA-1111', 'BBBB-2222', 'CCCC-3333']);
    assert.throws(() => giveaways.parseKeys(Array.from({ length: 21 }, (_, n) => `K${n}`).join(' '), 'de'), /Höchstens/);
    // Gewichtung: mit 10 Losen gegen 1 Los muss der Bonus-Teilnehmer deutlich öfter gewinnen
    let bonusWins = 0;
    for (let n = 0; n < 400; n++) if (giveaways.draw(['a', 'b'], 1, { a: 10 })[0] === 'a') bonusWins++;
    assert.ok(bonusWins > 300, `Bonus gewann nur ${bonusWins}/400`);
    assert.deepEqual(giveaways.draw(['a', 'b', 'c'], 5).sort(), ['a', 'b', 'c']);

    const gw = { guildId: fg.id, requirements: { roleId: member.id, minDays: 7 } };
    const m = fakeMember(fg);
    m.joinedTimestamp = Date.now() - 2 * 86400000;
    assert.match(giveaways.requirementProblem(gw, m, 'de'), /Rolle/);
    m.roles.cache.set(member.id, member);
    assert.match(giveaways.requirementProblem(gw, m, 'de'), /7 Tagen/);
    m.joinedTimestamp = Date.now() - 8 * 86400000;
    assert.equal(giveaways.requirementProblem(gw, m, 'de'), null);

    // Key aufdecken: nur Gewinner, nur der eigene Key, verschlüsselt gespeichert
    const mid = snowflake();
    const winner = fakeMember(fg), loser = fakeMember(fg);
    store.giveaways[mid] = { guildId: fg.id, channelId: snowflake(), prize: 'Hades', winners: 1, hostId: OWNER, endsAt: 0, ended: true,
      entrants: [winner.id, loser.id], winnerIds: [winner.id], keys: [secretbox.seal('HADES-KEY-1')], keyOf: { [winner.id]: 0 } };
    assert.equal(JSON.stringify(store.giveaways[mid]).includes('HADES-KEY-1'), false);
    const click = (m2) => Object.assign(fakeInteraction(fg, m2), { customId: `gw:key:${mid}` });
    const iLoser = click(loser);
    await giveaways.onButton(iLoser);
    assert.equal(iLoser.text().includes('HADES-KEY-1'), false);
    const iWin = click(winner);
    await giveaways.onButton(iWin);
    assert.ok(iWin.text().includes('HADES-KEY-1'));
    assert.equal(iWin.out[0].flags, MessageFlags.Ephemeral);
    const iForeign = Object.assign(fakeInteraction(fakeGuild(), winner), { customId: `gw:key:${mid}` });   // anderer Server
    await giveaways.onButton(iForeign);
    assert.equal(iForeign.text().includes('HADES-KEY-1'), false);
    delete store.giveaways[mid];
  });
  await atest('Deal-Feed: Veröffentlichen nur in Ankündigungskanälen und höchstens 9×/Stunde, Ablauf wird gemerkt', async () => {
    const dealfeed = require('../src/modules/dealfeed');
    const cfg = { publish: true, markExpired: true };
    let posts = 0;
    const msg = { id: snowflake(), crosspost: async () => { posts++; } };
    const news = { id: snowflake(), type: ChannelType.GuildAnnouncement };
    const text = { id: snowflake(), type: ChannelType.GuildText };
    assert.equal(await dealfeed.publish(text, msg, cfg), false);
    for (let n = 0; n < 12; n++) await dealfeed.publish(news, msg, cfg);
    assert.equal(posts, 9);
    assert.equal(await dealfeed.publish({ ...news, id: snowflake() }, msg, { ...cfg, publish: false }), false);
    const dg = snowflake();
    dealfeed.remember(dg, cfg, text.id, { id: 'm1' }, new Date(Date.now() + 3600000));
    dealfeed.remember(dg, cfg, text.id, { id: 'm2' }, new Date(Date.now() - 1000));      // schon abgelaufen → nicht merken
    dealfeed.remember(dg, { markExpired: false }, text.id, { id: 'm3' }, new Date(Date.now() + 3600000));
    assert.deepEqual(Object.keys(store.dealMsgs(dg)), ['m1']);
  });
  await atest('Zeitlich begrenzter Bann: läuft ab, wird aufgehoben und protokolliert', async () => {
    const tempbans = require('../src/modules/tempbans');
    const bg = fakeGuild();
    const unbanned = [];
    bg.members.unban = async (id) => { unbanned.push(id); return { id, tag: 'x' }; };
    tempbans.set(bg.id, 'u1', Date.now() - 1000, OWNER, 'Spam');
    tempbans.set(bg.id, 'u2', Date.now() + 3600000, OWNER, 'Spam');
    await tempbans.tick({ user: { id: BOT }, guilds: { cache: new Map([[bg.id, bg]]) } });
    assert.deepEqual(unbanned, ['u1']);
    assert.deepEqual(Object.keys(store.tempBans(bg.id)), ['u2']);
    assert.equal(tempbans.clear(bg.id, 'u2'), true);
  });
  await atest('Wunschliste: Treffer-Regel, keine Doppelmeldung, Obergrenze, Löschen', async () => {
    const wishlist = require('../src/modules/wishlist');
    const item = { appId: '1', title: 'Hades', target: 10, lastAlertPrice: null };
    assert.equal(wishlist.hit(item, { price: 12, discount: 20 }), false);
    assert.equal(wishlist.hit(item, { price: 9.99, discount: 50 }), true);
    assert.equal(wishlist.hit({ ...item, target: null }, { price: 20, discount: 0 }), false);
    assert.equal(wishlist.hit({ ...item, target: null }, { price: 15, discount: 25 }), true);
    assert.equal(wishlist.hit(item, { free: true }), false);
    const uid = snowflake();
    const e = wishlist.entry(uid, true);
    for (let n = 0; n < wishlist.MAX_PER_USER; n++) e.items.push({ appId: String(n + 10), title: `Spiel ${n}`, target: null });
    await assert.rejects(wishlist.add(uid, '999', 'Zu viel', null, 'de'), /Höchstens/);
    await assert.rejects(wishlist.add(uid, '__proto__', 'x', null, 'de'), /nicht gefunden/);
    assert.equal(wishlist.remove(uid, '10'), true);
    assert.equal(wishlist.list(uid).length, wishlist.MAX_PER_USER - 1);
    assert.equal(wishlist.clear(uid), true);
    assert.equal(wishlist.entry(uid), null);
  });
  await atest('Massenlöschung: Zusammenfassung + Textdatei, Bots ausgenommen', async () => {
    const messagelog = require('../src/modules/messagelog');
    const lg = fakeGuild();
    const logCh = fakeChannel(lg);
    store.guild(lg.id).messageLogChannel = logCh.id;
    const ch = fakeChannel(lg, { name: 'allgemein' });
    const mk = (id, bot, content) => [id, { partial: false, createdTimestamp: Date.now(), author: { id: `a${id}`, tag: `nutzer${id}`, bot }, content, attachments: new Map() }];
    await messagelog.onBulkDelete(new Map([mk('1', false, 'hallo'), mk('2', true, 'bot'), mk('3', false, 'tschüss')]), ch);
    assert.equal(logCh.sent.length, 1);
    const sent = logCh.sent[0];
    assert.match(sent.embeds[0].data.title, /3 Nachrichten/);
    assert.equal(sent.files.length, 1);
    const txt = sent.files[0].attachment.toString('utf8');
    assert.ok(txt.includes('hallo') && txt.includes('tschüss') && !txt.includes('bot'));
  });

  // ---------- Zweite Runde 28.11.2026 ----------
  await atest('Raid-Schutz: Welle erkennen, Neue kicken, Bots/Besitzer ausgenommen', async () => {
    const antiraid = require('../src/modules/antiraid');
    const rg = fakeGuild();
    Object.assign(store.guild(rg.id).antiraid, { enabled: true, joins: 3, seconds: 30, action: 'kick', minutes: 5, lockdown: false });
    rg.members.me.permissions = perms(F.KickMembers, F.ModerateMembers, F.Administrator);
    const kicked = [];
    const join = (o = {}) => {
      const m = fakeMember(rg, o);
      m.kickable = true; m.moderatable = true; m.client = { user: { id: BOT } };
      m.kick = async () => { kicked.push(m.id); };
      return m;
    };
    const a = join(), b = join();
    assert.equal(await antiraid.onJoin(a), false);
    assert.equal(await antiraid.onJoin(b), false);
    assert.deepEqual(kicked, []);
    const c = join();
    await antiraid.onJoin(c);                               // dritter Beitritt in 30 s → Welle
    assert.deepEqual(kicked.sort(), [a.id, b.id, c.id].sort());
    assert.equal(antiraid.inRaid(rg.id), true);
    const d = join();
    assert.equal(await antiraid.onJoin(d), true);           // im Schutzmodus: jeder Neue
    const bot = join({ bot: true });
    assert.equal(await antiraid.onJoin(bot), false);        // Bots nie
    antiraid._raidUntil.delete(rg.id);
  });
  await atest('Lockdown: sperrt nur öffentliche Kanäle und stellt alte Freigaben exakt wieder her', async () => {
    const antiraid = require('../src/modules/antiraid');
    const lg = fakeGuild();
    lg.roles.everyone = { id: lg.id };
    const mk = (pub, prevAllow = []) => {
      const edits = [];
      const ch = fakeChannel(lg);
      ch.type = ChannelType.GuildText;
      ch.permissionsFor = (who) => (who === lg.members.me ? perms(F.ViewChannel, F.ManageChannels, F.ManageRoles) : perms(...(pub ? [F.ViewChannel, F.SendMessages] : [])));
      ch.permissionOverwrites = { cache: new Map(prevAllow.length ? [[lg.id, { allow: perms(...prevAllow), deny: perms() }]] : []), edit: async (id, p) => { edits.push(p); } };
      ch.edits = edits;
      return ch;
    };
    const open = mk(true, [F.AddReactions]), plain = mk(true), secret = mk(false);
    const n = await antiraid.lock(lg, 'Test');
    assert.equal(n, 2);
    assert.equal(secret.edits.length, 0);
    assert.equal(open.edits[0].SendMessages, false);
    assert.equal(store.guild(lg.id).lockdown.active, true);
    assert.equal(await antiraid.unlock(lg), 2);
    assert.equal(open.edits[1].AddReactions, true);          // vorher ausdrücklich erlaubt → wieder erlaubt
    assert.equal(open.edits[1].SendMessages, null);          // vorher neutral → wieder neutral
    assert.equal(plain.edits[1].AddReactions, null);
    assert.equal(store.guild(lg.id).lockdown.active, false);
  });
  await atest('Captcha: richtiger Code gibt die Rolle, 3 Fehlversuche sperren', async () => {
    const roles = require('../src/modules/roles');
    const cg = fakeGuild();
    const vr = fakeRole(cg, { name: 'Verifiziert' });
    Object.assign(store.guild(cg.id).verify, { roleId: vr.id, captcha: true });
    const m = fakeMember(cg);
    const i1 = fakeInteraction(cg, m);
    await roles.onVerifyButton(i1, vr.id);
    assert.deepEqual(m.added, []);                           // erst Code, keine Rolle
    const code = roles._captchas.get(`${cg.id}:${m.id}`).code;
    assert.ok(i1.text().includes(code.split('').join(' ')));
    const submit = (value) => {
      const i = fakeInteraction(cg, m);
      i.fields = { getTextInputValue: () => value };
      return roles.onCaptchaModal(i, vr.id).then(() => i);
    };
    await submit('FALSCH');
    assert.deepEqual(m.added, []);
    await submit(code.toLowerCase().split('').join(' '));    // Leerzeichen/Kleinschreibung egal
    assert.deepEqual(m.added, [vr.id]);
    const m2 = fakeMember(cg);
    await roles.onVerifyButton(fakeInteraction(cg, m2), vr.id);
    for (let n = 0; n < 3; n++) { const i = fakeInteraction(cg, m2); i.fields = { getTextInputValue: () => 'XXXXX' }; await roles.onCaptchaModal(i, vr.id); }
    const right = roles._captchas.get(`${cg.id}:${m2.id}`).code;
    const late = fakeInteraction(cg, m2); late.fields = { getTextInputValue: () => right };
    await roles.onCaptchaModal(late, vr.id);
    assert.deepEqual(m2.added, []);                          // nach 3 Fehlversuchen gesperrt
  });
  test('Ticket-Verlauf: HTML ohne eingeschleusten Code', () => {
    const tickets = require('../src/modules/tickets');
    const html = tickets.transcriptHtml({ name: 'ticket-0001', guild: 'G', ownerId: 'a', closedBy: 'b', meta: { answers: [['Frage', '<img src=x onerror=alert(1)>']] },
      messages: [{ createdTimestamp: 0, author: { tag: '<script>x</script>' }, content: '"><svg onload=alert(1)>', attachments: new Map(), embeds: [] }] });
    assert.equal(/<script>x|<svg|<img src=x/.test(html), false);
    assert.ok(html.includes('&lt;script&gt;'));
  });
  await atest('Ticket: Schließen nur mit Rückfrage, Übernehmen nur Team', async () => {
    const tickets = require('../src/modules/tickets');
    const tg = fakeGuild();
    const room = fakeChannel(tg);
    const cfg = store.guild(tg.id).tickets;
    const owner = fakeMember(tg), stranger = fakeMember(tg), team = fakeMember(tg, { perms: [F.ManageChannels] });
    cfg.open[owner.id] = room.id;
    const btn = (m) => Object.assign(fakeInteraction(tg, m, { channel: room }), { update: async () => {} });
    const ask = btn(owner);
    await tickets.askClose(ask);
    assert.equal(ask.out[0].components[0].components[0].data.custom_id, 'ticket:closeyes');
    const no = btn(stranger);
    await tickets.askClose(no);
    assert.equal(no.out[0].components, undefined);
    const c1 = btn(owner);
    await tickets.claim(c1);
    assert.equal(cfg.meta?.[room.id]?.claimedBy ?? null, null);
    await tickets.claim(btn(team));
    assert.equal(cfg.meta[room.id].claimedBy, team.id);
  });
  test('Sprachkanäle: nur aktive Mitglieder zählen, Kanalname bereinigt', () => {
    const voice = require('../src/modules/voice');
    const vg = fakeGuild();
    const mm = (o = {}) => ({ id: snowflake(), user: { bot: o.bot ?? false }, voice: { selfDeaf: o.deaf ?? false, serverDeaf: false, selfMute: o.mute ?? false, serverMute: false } });
    const ch = (members) => ({ id: snowflake(), guild: vg, members: new Map(members.map((m) => [m.id, m])) });
    assert.equal(voice.activeMembers(ch([mm()])).length, 0);                       // allein zählt nicht
    assert.equal(voice.activeMembers(ch([mm(), mm({ bot: true })])).length, 0);    // Bot zählt nicht als Gesellschaft
    assert.equal(voice.activeMembers(ch([mm(), mm(), mm({ mute: true })])).length, 2);
    vg.afkChannelId = 'afk';
    assert.equal(voice.activeMembers({ ...ch([mm(), mm()]), id: 'afk' }).length, 0);
    assert.equal(voice.channelName('🔊 {name}', { displayName: 'Max\u0007' }), '🔊 Max');
  });
  await atest('LFG: mitmachen bis voll, Ersteller kann nicht austreten, Fremde können nicht schließen', async () => {
    const lfg = require('../src/modules/lfg');
    const fg = fakeGuild();
    const ch = fakeChannel(fg);
    const host = fakeMember(fg), a = fakeMember(fg), b = fakeMember(fg);
    const msg = await lfg.create(ch, host, { game: 'Valorant', slots: 2 });
    const click = (m, action) => {
      const i = fakeInteraction(fg, m, { channel: ch });
      Object.assign(i, { customId: `lfg:${action}`, message: { id: msg.id, reply: async () => {} }, update: async (p) => { i.out.push(p); } });
      return lfg.onButton(i).then(() => i);
    };
    await click(a, 'join');
    const full = await click(b, 'join');
    assert.ok(full.text().includes('voll'));
    const g = store.lfg(fg.id)[msg.id];
    assert.deepEqual(g.members, [host.id, a.id]);
    await click(host, 'leave');
    assert.deepEqual(g.members, [host.id, a.id]);
    await click(b, 'close');
    assert.equal(g.closed, false);
    await click(host, 'close');
    assert.equal(g.closed, true);
  });
  await atest('Vorschläge: eine Stimme je Mitglied, umschaltbar; Status per Nummer', async () => {
    const suggestions = require('../src/modules/suggestions');
    const sg = fakeGuild();
    const ch = fakeChannel(sg);
    store.guild(sg.id).suggestions.threads = false;
    const author = fakeMember(sg), voter = fakeMember(sg);
    const { msg, s } = await suggestions.create(ch, author, 'Mehr Gratis-Spiele-Kanäle bitte');
    const vote = (m, up) => {
      const i = fakeInteraction(sg, m);
      Object.assign(i, { customId: up ? 'sug:up' : 'sug:down', message: { id: msg.id }, update: async () => {} });
      return suggestions.onButton(i);
    };
    await vote(voter, true); await vote(voter, true);
    assert.equal(s.up.length, 0);                              // zweimal = zurückgenommen
    await vote(voter, true); await vote(voter, false);
    assert.deepEqual([s.up.length, s.down.length], [0, 1]);    // umgeschwenkt
    await suggestions.setStatus(sg, s.n, 'rejected', 'Passt nicht');
    await vote(author, true);
    assert.equal(s.up.length, 0);                              // abgelehnt → keine Abstimmung mehr
  });
  await atest('Erinnerungen: Grenzen, nur eigene löschen, Zustellung per DM wenn Kanal fehlt', async () => {
    const reminders = require('../src/modules/reminders');
    const uid = snowflake();
    assert.throws(() => reminders.add({ userId: uid, ms: 1000, text: 'x', lang: 'de' }), /1 Minute/);
    const r = reminders.add({ userId: uid, guildId: 'g', channelId: 'gibtsnicht', ms: 60000, text: 'Pizza' });
    assert.equal(reminders.remove(snowflake(), r.id), false);
    for (let n = 1; n < reminders.MAX_PER_USER; n++) reminders.add({ userId: uid, ms: 120000, text: `#${n}` });
    assert.throws(() => reminders.add({ userId: uid, ms: 120000, text: 'zu viel', lang: 'de' }), /Höchstens/);
    store.reminders()[r.id].at = Date.now() - 1;
    const dms = [];
    await reminders.tick({ guilds: { cache: new Map() }, users: { fetch: async () => ({ send: async (p) => { dms.push(p.content); } }) } });
    assert.equal(dms.length, 1);
    assert.ok(dms[0].includes('Pizza'));
    assert.equal(Object.hasOwn(store.reminders(), r.id), false);
    for (const [id] of reminders.mine(uid)) reminders.remove(uid, id);
  });
  test('Dashboard: Raid-Strafe und Lockdown nur mit eigenen Rechten, Erstellen-Kanal muss Sprachkanal sein', () => {
    const { policyErrors } = require('../src/dashboard/server')._test;
    const { validateSection } = require('../src/dashboard/schema');
    const dg = fakeGuild();
    const cfg = store.guild(dg.id);
    const weak = fakeMember(dg, { perms: [F.ManageGuild] });
    const strong = fakeMember(dg, { perms: [F.ManageGuild, F.KickMembers, F.ManageChannels, F.ManageRoles] });
    assert.ok(policyErrors({ guild: dg, member: weak }, 'antiraid', { enabled: true }, cfg).enabled);
    assert.ok(policyErrors({ guild: dg, member: weak }, 'antiraid', { lockdown: true }, cfg).lockdown);
    assert.deepEqual(policyErrors({ guild: dg, member: strong }, 'antiraid', { enabled: true, lockdown: true }, cfg), {});
    const vctx = { channels: new Map([['111111111111111111', 'voice'], ['222222222222222222', 'text']]), roles: new Set() };
    assert.equal(validateSection('voice', { createChannelId: '111111111111111111' }, vctx).ok, true);
    assert.equal(validateSection('voice', { createChannelId: '222222222222222222' }, vctx).ok, false);
    assert.equal(validateSection('tickets', { questions: [{ label: 'x'.repeat(46) }] }, vctx).ok, false);
  });

  assert.equal(({}).ended, undefined);
}

main().catch((err) => { failed++; console.error(err); }).finally(() => {
  fs.rmSync(process.env.DATA_DIR, { recursive: true, force: true });
  console.log(`\n${passed} bestanden, ${failed} fehlgeschlagen`);
  process.exit(failed ? 1 : 0);
});
