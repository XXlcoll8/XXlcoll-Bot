// Bereich C (Community/Server): Begrüßungskarte, eigene Farbe/Fußzeile, Modul-Schalter, Zeitzonen – node test/community-prefs.js
const assert = require('assert/strict');
const fs = require('fs');
const path = require('path');
const os = require('os');

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'xxlcoll-bot-community-'));

let passed = 0, failed = 0;
function test(name, fn) {
  try { fn(); passed++; console.log('  ✓', name); } catch (err) { failed++; console.log('  ✗', name, '\n    ', err.message.split('\n').slice(0, 25).join('\n     ')); }
}
async function atest(name, fn) {
  try { await fn(); passed++; console.log('  ✓', name); } catch (err) { failed++; console.log('  ✗', name, '\n    ', err.message.split('\n').slice(0, 25).join('\n     ')); }
}

const { PermissionsBitField, PermissionFlagsBits: F } = require('discord.js');
const store = require('../src/lib/store');
const { COLORS } = require('../src/lib/util');
const welcome = require('../src/modules/welcome');
const leveling = require('../src/modules/leveling');
const lfg = require('../src/modules/lfg');
const giveaways = require('../src/modules/giveaways');
const tickets = require('../src/modules/tickets');
const autoresponder = require('../src/modules/autoresponder');
const reactionroles = require('../src/modules/reactionroles');

// ---------- Attrappen (nur, was der Code liest) ----------
let seq = 0;
const snowflake = () => String(200000000000000000n + BigInt(++seq));
const ALL = new PermissionsBitField(Object.values(F));

function fakeGuild(o = {}) {
  const id = snowflake();
  const guild = { id, name: o.name ?? 'Testserver', memberCount: 42, ownerId: snowflake(),
    roles: { cache: new Map(), everyone: { id } }, channels: { cache: new Map() }, members: { cache: new Map() },
    bannerURL: (opt) => (o.banner ? `${o.banner}?size=${opt?.size}` : null), iconURL: () => null };
  guild.members.me = { id: snowflake(), guild, isCommunicationDisabled: () => false, roles: { highest: { position: 100 } } };
  guild.members.fetch = async (uid) => guild.members.cache.get(uid) ?? null;
  store.guild(id).general.language = o.lang ?? 'en';
  return guild;
}
function fakeChannel(guild) {
  const ch = { id: snowflake(), name: 'general', guild, guildId: guild.id, sent: [],
    isTextBased: () => true, isThread: () => false, permissionsFor: () => ALL,
    send: async (p) => { ch.sent.push(p); return { id: snowflake(), url: 'https://discord.com/channels/1/2/3' }; } };
  guild.channels.cache.set(ch.id, ch);
  return ch;
}
function fakeRole(guild) {
  const role = { id: snowflake(), name: 'Rolle', guild, editable: true, managed: false, position: 1, permissions: new PermissionsBitField([]) };
  guild.roles.cache.set(role.id, role);
  return role;
}
function fakeMember(guild, o = {}) {
  const id = snowflake();
  const m = { id, guild, displayName: o.displayName ?? 'Neuling', added: [], dms: [],
    displayAvatarURL: (opt) => `https://cdn.example/guild-avatar.png?size=${opt?.size}`,
    roles: { cache: new Map(), add: async (r) => { for (const x of [].concat(r)) m.added.push(x.id ?? x); }, remove: async () => {} },
    send: async (p) => { m.dms.push(p); } };
  m.user = { id, bot: false, username: o.name ?? 'neuling', tag: o.name ?? 'neuling', createdTimestamp: 0, createdAt: new Date(0),
    displayAvatarURL: (opt) => `https://cdn.example/avatar.png?size=${opt?.size ?? 128}` };
  guild.members.cache.set(id, m);
  return m;
}
const json = (e) => e.toJSON?.() ?? e.data;

(async () => {
  console.log('Begrüßungskarte');
  test('Bild-Adresse: nur https, höchstens 500 Zeichen', () => {
    assert.equal(welcome.cardImageUrl('https://example.org/bild.png'), 'https://example.org/bild.png');
    assert.equal(welcome.cardImageUrl('http://example.org/bild.png'), null);
    assert.equal(welcome.cardImageUrl('javascript:alert(1)'), null);
    assert.equal(welcome.cardImageUrl('https://example.org/a b.png'), null);
    assert.equal(welcome.cardImageUrl('https://user:pw@example.org/a.png'), null);
    assert.equal(welcome.cardImageUrl(`https://example.org/${'a'.repeat(500)}`), null);
    assert.equal(welcome.cardImageUrl(null), null);
  });

  await atest('Karte: Titel, Avatar, eigenes Bild, Erwähnung bleibt', async () => {
    const g = fakeGuild({ banner: 'https://cdn.example/banner.png' });
    const ch = fakeChannel(g);
    const w = store.guild(g.id).welcome;
    w.channelId = ch.id;
    w.card = { enabled: true, title: '{name} ist da – {server} #{count}', imageUrl: 'https://example.org/karte.png' };
    const m = fakeMember(g, { displayName: 'Anna' });
    await welcome.onJoin(m);
    assert.equal(ch.sent.length, 1);
    const p = ch.sent[0];
    assert.equal(p.content, `<@${m.id}>`);
    assert.deepEqual(p.allowedMentions, { users: [m.id] });
    const e = json(p.embeds[0]);
    assert.equal(e.title, 'Anna ist da – Testserver #42');
    assert.equal(e.thumbnail.url, 'https://cdn.example/guild-avatar.png?size=256');
    assert.equal(e.image.url, 'https://example.org/karte.png');
    assert.ok(e.description.includes(`<@${m.id}>`), e.description);   // Standardtext mit {user}
    assert.equal(e.color, COLORS.brand);
  });

  await atest('Karte: Standardtitel in Server-Sprache, http-Bild ignoriert → Server-Banner', async () => {
    const g = fakeGuild({ lang: 'de', banner: 'https://cdn.example/banner.png' });
    const ch = fakeChannel(g);
    const w = store.guild(g.id).welcome;
    w.channelId = ch.id;
    w.card = { enabled: true, title: null, imageUrl: 'http://unsicher.example/x.png' };
    await welcome.onJoin(fakeMember(g));
    const e = json(ch.sent[0].embeds[0]);
    assert.equal(e.title, 'Willkommen auf Testserver!');
    assert.equal(e.image.url, 'https://cdn.example/banner.png?size=1024');
  });

  await atest('Karte: ohne Banner kein Bild; Karte aus = bisheriges Embed', async () => {
    const g = fakeGuild();
    const ch = fakeChannel(g);
    const w = store.guild(g.id).welcome;
    w.channelId = ch.id;
    w.card = { enabled: true, title: null, imageUrl: null };
    await welcome.onJoin(fakeMember(g));
    assert.equal(json(ch.sent[0].embeds[0]).image, undefined);
    w.card.enabled = false;
    const m = fakeMember(g);
    await welcome.onJoin(m);
    const e = json(ch.sent[1].embeds[0]);
    assert.equal(e.title, undefined);
    assert.equal(e.author.name, m.user.username);
    assert.equal(ch.sent[1].content, `<@${m.id}>`);
  });

  console.log('Farbe und Fußzeile');
  await atest('Begrüßung: eigene Farbe + Fußzeile', async () => {
    const g = fakeGuild();
    const ch = fakeChannel(g);
    const cfg = store.guild(g.id);
    Object.assign(cfg.general, { color: 0x123456, footer: 'Powered by Test' });
    cfg.welcome.channelId = ch.id;
    cfg.welcome.card = { enabled: true, title: null, imageUrl: null };
    await welcome.onJoin(fakeMember(g));
    const e = json(ch.sent[0].embeds[0]);
    assert.equal(e.color, 0x123456);
    assert.equal(e.footer.text, 'Powered by Test');
  });

  test('LFG: Server-Farbe für offene Suche, Status-Farbe „voll“ bleibt, Fußzeile angehängt', () => {
    const g = fakeGuild();
    Object.assign(store.guild(g.id).general, { color: 0xabcdef, footer: 'Mein Server' });
    const entry = { hostId: '1', game: 'Valorant', slots: 3, when: null, note: null, members: ['1'], closed: false };
    const open = json(lfg.view(entry, 'en', g).embeds[0]);
    assert.equal(open.color, 0xabcdef);
    assert.ok(open.footer.text.endsWith(' · Mein Server'), open.footer.text);
    const full = json(lfg.view({ ...entry, members: ['1', '2', '3'] }, 'en', g).embeds[0]);
    assert.equal(full.color, COLORS.ok);
    const plain = json(lfg.view(entry, 'en').embeds[0]);   // ohne Server: wie bisher
    assert.equal(plain.color, COLORS.brand);
  });

  await atest('Level-Up: ohne eigene Farbe Text, mit eigener Farbe/Fußzeile Embed + Erwähnung', async () => {
    const g = fakeGuild();
    const ch = fakeChannel(g);
    store.guild(g.id).leveling.enabled = true;
    const m = fakeMember(g);
    await leveling.addXp(m, 200, ch);
    assert.equal(ch.sent.length, 1);
    assert.equal(ch.sent[0].embeds, undefined);
    assert.ok(ch.sent[0].content.includes(`<@${m.id}>`));
    Object.assign(store.guild(g.id).general, { color: 0x00ff00, footer: 'Level-Fuß' });
    await leveling.addXp(m, 2000, ch);
    const p = ch.sent[1];
    assert.equal(p.content, `<@${m.id}>`);
    assert.deepEqual(p.allowedMentions, { users: [m.id] });
    const e = json(p.embeds[0]);
    assert.equal(e.color, 0x00ff00);
    assert.equal(e.footer.text, 'Level-Fuß');
  });

  test('Gewinnspiel: laufend Server-Farbe, beendet grau; Fußzeile hinter der eigenen', () => {
    const g = fakeGuild();
    Object.assign(store.guild(g.id).general, { color: 0x111111, footer: 'GW' });
    const gw = { guildId: g.id, prize: 'Spiel', winners: 1, hostId: '1', endsAt: Date.now() + 60000, entrants: [], winnerIds: [], ended: false };
    const run = json(giveaways.buildEmbed(gw, 'en'));
    assert.equal(run.color, 0x111111);
    assert.ok(run.footer.text.endsWith(' · GW'));
    assert.equal(json(giveaways.buildEmbed({ ...gw, ended: true }, 'en')).color, 0x6b7280);
  });

  test('Ticket-Panel und Reaktionsrollen: Server-Farbe, eigene Nachrichtenfarbe bleibt', () => {
    const g = fakeGuild();
    Object.assign(store.guild(g.id).general, { color: 0x222222, footer: 'F' });
    const panel = json(tickets.panelPayload('T', 'Text', 'en', g).embeds[0]);
    assert.equal(panel.color, 0x222222);
    assert.equal(panel.footer.text, 'F');
    assert.equal(json(tickets.panelPayload('T', 'Text', 'en').embeds[0]).color, COLORS.brand);   // alter Aufruf
    g.emojis = { cache: new Map() };
    assert.equal(json(reactionroles.buildEmbed(g, { pairs: [], mode: 'normal' })).color, 0x222222);
    assert.equal(json(reactionroles.buildEmbed(g, { pairs: [], mode: 'normal', color: 0x999999 })).color, 0x999999);
  });

  console.log('Abgeschaltete Module');
  await atest('welcome aus: keine Begrüßung, Autorollen (Modul roles) laufen weiter', async () => {
    const g = fakeGuild();
    const ch = fakeChannel(g);
    const role = fakeRole(g);
    const cfg = store.guild(g.id);
    cfg.welcome.channelId = ch.id;
    cfg.welcome.leaveChannelId = ch.id;
    cfg.welcome.autoroles.push(role.id);
    cfg.general.disabled = ['welcome'];
    const m = fakeMember(g);
    await welcome.onJoin(m);
    await welcome.onLeave(m);
    assert.equal(ch.sent.length, 0);
    assert.deepEqual(m.added, [role.id]);
    cfg.general.disabled = ['roles'];
    const m2 = fakeMember(g);
    await welcome.onJoin(m2);
    assert.deepEqual(m2.added, []);
    assert.equal(ch.sent.length, 1);
  });

  await atest('leveling aus: keine XP aus Nachrichten oder addXp', async () => {
    const g = fakeGuild();
    const ch = fakeChannel(g);
    const cfg = store.guild(g.id);
    cfg.leveling.enabled = true;
    cfg.general.disabled = ['leveling'];
    const m = fakeMember(g);
    await leveling.onMessage({ guild: g, author: m.user, member: m, webhookId: null, channelId: ch.id, channel: ch });
    await leveling.addXp(m, 5000, ch);
    assert.equal(store.levels(g.id)[m.id], undefined);
    assert.equal(ch.sent.length, 0);
    cfg.general.disabled = [];
    await leveling.addXp(m, 50, ch);
    assert.equal(store.levels(g.id)[m.id].xp, 50);
  });

  await atest('autoresponder aus: keine Antwort', async () => {
    const g = fakeGuild();
    const ch = fakeChannel(g);
    const cfg = store.guild(g.id);
    cfg.autoresponder.items.push({ id: 'a', trigger: 'hallo', match: 'contains', response: 'Hi!', reply: false, cooldownSec: 0, channels: [] });
    cfg.general.disabled = ['autoresponder'];
    const m = fakeMember(g);
    await autoresponder.onMessage({ guild: g, author: m.user, member: m, content: 'hallo', channelId: ch.id, channel: ch, webhookId: null });
    assert.equal(ch.sent.length, 0);
  });

  await atest('giveaways aus: laufende Gewinnspiele werden trotzdem beendet und ausgelost', async () => {
    const g = fakeGuild();
    store.guild(g.id).general.disabled = ['giveaways'];
    const ch = fakeChannel(g);
    const mid = snowflake();
    const replies = [], edits = [];
    const msg = { edit: async (p) => { edits.push(p); }, reply: async (p) => { replies.push(p); } };
    ch.messages = { fetch: async (id) => (id === mid ? msg : null) };
    const client = { channels: { fetch: async (id) => (id === ch.id ? ch : null) } };
    store.giveaways[mid] = { guildId: g.id, channelId: ch.id, prize: 'Key', winners: 1, hostId: '1', endsAt: Date.now() - 1000,
      entrants: ['111111111111111111'], winnerIds: [], ended: false, requirements: null, bonus: null, tickets: {}, keys: [], keyOf: {} };
    const gw = await giveaways.end(client, mid);
    assert.equal(gw.ended, true);
    assert.deepEqual(gw.winnerIds, ['111111111111111111']);
    assert.equal(edits.length, 1);
    assert.equal(replies.length, 1);
    assert.ok(replies[0].content.includes('<@111111111111111111>'));
  });

  await atest('roles aus: Reaktionsrollen vergeben nichts', async () => {
    const g = fakeGuild();
    const role = fakeRole(g);
    const m = fakeMember(g);
    const cfg = store.guild(g.id);
    const messageId = snowflake();
    cfg.reactionRoles.messages.push({ messageId, channelId: '1', mode: 'normal', pairs: [{ emoji: '⭐', roleId: role.id }] });
    cfg.general.disabled = ['roles'];
    const reaction = { emoji: { id: null, name: '⭐' }, message: { id: messageId, guild: g, reactions: { cache: new Map() } } };
    await reactionroles.onAdd(reaction, m.user);
    assert.deepEqual(m.added, []);
    cfg.general.disabled = [];
    await reactionroles.onAdd(reaction, m.user);
    assert.deepEqual(m.added, [role.id]);
  });

  console.log('Zeitzone und Hilfe');
  test('Ticket-Verlauf: Uhrzeiten in der Server-Zeitzone, ungültige Zone → UTC', () => {
    const base = { name: 't', guild: 'G', ownerId: 'a', closedBy: 'b', meta: {}, lang: 'en',
      messages: [{ createdTimestamp: Date.UTC(2026, 0, 1, 12, 0), author: { tag: 'x' }, content: 'hi', attachments: new Map(), embeds: [] }] };
    const ny = tickets.transcriptHtml({ ...base, tz: 'America/New_York' });
    assert.ok(ny.includes('07:00'), 'New York = UTC-5');
    assert.ok(ny.includes('America/New_York'));
    const bad = tickets.transcriptHtml({ ...base, tz: 'Mond/Basis' });
    assert.ok(bad.includes('12:00') && bad.includes('UTC'));
  });

  test('Erinnerungs-Liste: Zeitzone des Servers, sonst UTC', () => {
    const { reminderTz } = require('../src/commands/gemeinschaft');
    const g = fakeGuild();
    store.guild(g.id).general.timezone = 'Asia/Kolkata';
    const client = { guilds: { cache: new Map([[g.id, g]]) } };
    assert.equal(reminderTz(client, { guildId: g.id }), 'Asia/Kolkata');
    assert.equal(reminderTz(client, { guildId: null }), 'UTC');
    assert.equal(reminderTz(client, { guildId: '123456789012345678' }), 'UTC');   // Bot nicht mehr auf dem Server
  });

  test('/help: SUPPORT_URL nur als https-Link', () => {
    const { supportUrl } = require('../src/commands/info');
    assert.equal(supportUrl('https://discord.gg/abc'), 'https://discord.gg/abc');
    assert.equal(supportUrl('http://discord.gg/abc'), null);
    assert.equal(supportUrl(''), null);
    assert.equal(supportUrl(undefined), null);
  });

  fs.rmSync(process.env.DATA_DIR, { recursive: true, force: true });
  console.log(`\n${passed} bestanden, ${failed} fehlgeschlagen`);
  process.exit(failed ? 1 : 0);
})();
