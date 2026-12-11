// Feedback & Fragen an den Bot-Besitzer: /feedback, Besitzer-/Nutzer-Knöpfe (fb:…), Antwort-Verlauf, Dashboard-Routen.
// Läuft ohne Netz: node test/feedback-features.js
const assert = require('assert/strict');
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const http = require('http');

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'xxlcoll-bot-feedback-'));
process.env.DASHBOARD_PORT = String(30000 + Math.floor(Math.random() * 20000));
process.env.DASHBOARD_KEY = 'test-schluessel-feedback-1234567890';
delete process.env.DASHBOARD_URL;
delete process.env.SUPPORT_URL;

let passed = 0, failed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log('  ✓', name); } catch (err) { failed++; console.log('  ✗', name, '\n    ', String(err?.stack ?? err).split('\n').slice(0, 10).join('\n     ')); }
}

const { Collection } = require('discord.js');
const store = require('../src/lib/store');
const features = require('../src/features');
const fb = require('../src/features/feedback');
const ownernotify = require('../src/modules/ownernotify');
const modules = require('../src/lib/modules');
const { loadCommands } = require('../src/commands');
const commands = loadCommands();

const ID = (n) => String(100000000000000000n + BigInt(n));
const OWNER = ID(1), USER = ID(2), OTHER = ID(3), GID = ID(900), GID2 = ID(901), BOT = ID(999);

// ---------- Attrappen ----------
const ownerDms = [];      // { payload, msg }
const userDms = [];       // { to, payload }
const closedDms = new Set([OTHER]);   // OTHER hat DMs zu
const msgs = new Map();   // messageId → Nachricht in der Besitzer-DM
let seq = 0;
function dmMessage(payload) {
  const msg = { id: String(500000000000000000n + BigInt(++seq)), channelId: 'owner-dm', embeds: payload.embeds, components: payload.components, edits: [] };
  msg.edit = async (p) => { msg.edits.push(p); if (p.embeds) msg.embeds = p.embeds; if (p.components) msg.components = p.components; return msg; };
  msgs.set(msg.id, msg);
  return msg;
}
const ownerUser = { id: OWNER, username: 'xxlcoll', globalName: 'XXlcoll', send: async (p) => { const msg = dmMessage(p); ownerDms.push({ payload: p, msg }); return msg; } };
const mkUser = (id, name) => ({ id, username: name, tag: name, send: async (p) => { if (closedDms.has(id)) throw Object.assign(new Error('Cannot send messages to this user'), { code: 50007 }); userDms.push({ to: id, payload: p }); } });
const users = { [OWNER]: ownerUser, [USER]: mkUser(USER, 'nutzer'), [OTHER]: mkUser(OTHER, 'anderer') };
const guild = { id: GID, name: 'Testserver', ownerId: ID(50), memberCount: 3, members: { cache: new Collection([[USER, { id: USER }]]) }, iconURL: () => null };
const guild2 = { id: GID2, name: 'Fremder Server', ownerId: ID(51), memberCount: 3, members: { cache: new Collection() }, iconURL: () => null };
const client = {
  isReady: () => true, uptime: 1000, ws: { ping: 5 },
  user: { id: BOT, tag: 'Bot#0', username: 'Bot', displayAvatarURL: () => 'https://cdn.discordapp.com/embed/avatars/0.png' },
  application: { fetch: async () => ({ owner: ownerUser }) },
  users: { cache: new Collection(), fetch: async (id) => { if (!users[id]) throw new Error('Unknown User'); return users[id]; } },
  channels: { fetch: async (id) => (id === 'owner-dm' ? { messages: { fetch: async (m) => { if (!msgs.has(m)) throw new Error('Unknown Message'); return msgs.get(m); } } } : null) },
  guilds: { cache: new Collection([[GID, guild], [GID2, guild2]]) },
  commands,
};

/** Fake-Interaktion (Befehl, Knopf oder Formular). */
function fakeI({ kind = 'command', customId, user, guildId = null, locale = 'de', options = {}, fields = {}, message = null }) {
  const out = { replies: [], updates: [], modals: [] };
  const i = {
    client, customId, user, guildId, guild: guildId === GID ? guild : null, locale, message, deferred: false, replied: false,
    isButton: () => kind === 'button', isModalSubmit: () => kind === 'modal', isAnySelectMenu: () => false, isChatInputCommand: () => kind === 'command',
    options: { getString: (n) => options[n] ?? null },
    fields: { getTextInputValue: (k) => fields[k] ?? '' },
    reply: async (p) => { i.replied = true; out.replies.push(p); },
    deferReply: async () => { i.deferred = true; },
    editReply: async (p) => { out.replies.push(p); },
    update: async (p) => { out.updates.push(p); },
    showModal: async (m) => { out.modals.push(m.toJSON ? m.toJSON() : m); },
  };
  return { i, out };
}
const desc = (p) => p?.embeds?.[0]?.data?.description ?? p?.embeds?.[0]?.description ?? '';
const ids = (payload) => (payload.components ?? []).flatMap((r) => (r.toJSON ? r.toJSON() : r).components.map((c) => c.custom_id ?? c.url));
const lastOwnerDm = () => ownerDms.at(-1);
const reset = () => { fb._reset(); };

async function discordTests() {
  console.log('Befehl /feedback');
  ownernotify._reset();
  await test('Option „type“ (feedback|question|bug) mit deutschen Auswahlnamen, auch in DMs nutzbar', () => {
    const cmd = commands.get('feedback').data.toJSON();
    const type = cmd.options.find((o) => o.name === 'type');
    assert.deepEqual(type.choices.map((c) => c.value), ['feedback', 'question', 'bug']);
    const de = require('../src/lib/i18n').localizeCommand(cmd).options.find((o) => o.name === 'type');
    assert.equal(de.name_localizations.de, 'art');
    assert.deepEqual(de.choices.map((c) => c.name_localizations.de), ['Feedback', 'Frage', 'Fehlermeldung']);
    assert.ok(cmd.contexts.includes(1), 'BotDM erlaubt');
    assert.ok(Object.hasOwn(modules.COMPONENTS, 'fb'), 'Präfix fb angemeldet');
    assert.equal(modules.COMPONENTS.fb, null, 'nie abschaltbar');
  });
  await test('Frage auf dem Server: gespeichert, DM an den Besitzer mit Knöpfen, Bestätigung mit Besitzer-Erwähnung', async () => {
    reset();
    const { i, out } = fakeI({ user: users[USER], guildId: GID, options: { text: 'Wie richte ich den Deal-Feed ein?', type: 'question' } });
    await commands.get('feedback').execute(i, client);
    const item = fb.get(1);
    assert.ok(item);
    assert.equal(item.type, 'question'); assert.equal(item.source, 'command'); assert.equal(item.lang, 'de');
    assert.equal(item.guildId, GID); assert.equal(item.guildName, 'Testserver'); assert.equal(item.status, 'open');
    assert.equal(ownerDms.length, 1);
    const e = lastOwnerDm().payload.embeds[0].data;
    assert.match(e.title, /Neue Frage #1/);
    assert.equal(e.description, 'Wie richte ich den Deal-Feed ein?');
    assert.ok(e.fields.some((f) => f.value.includes('Testserver') && f.value.includes(GID)));
    assert.ok(e.fields.some((f) => f.value === 'Befehl'));
    assert.deepEqual(ids(lastOwnerDm().payload), ['fb:reply:1', 'fb:close:1']);
    assert.deepEqual(lastOwnerDm().payload.allowedMentions, { parse: [] });
    assert.deepEqual(item.ownerMsgs, [{ c: 'owner-dm', m: lastOwnerDm().msg.id }]);
    const d = desc(out.replies[0]);
    assert.match(d, /Danke!/); assert.ok(d.includes('#1')); assert.ok(d.includes(`<@${OWNER}>`), d);
    assert.deepEqual(out.replies[0].allowedMentions, { parse: [] });
  });
  await test('in der DM (ohne Server): Standard-Art feedback, „Direktnachricht“, Sprache des Nutzers', async () => {
    const { i } = fakeI({ user: users[OTHER], locale: 'en-US', options: { text: 'Great bot, thanks a lot!' } });
    await commands.get('feedback').execute(i, client);
    const item = fb.get(2);
    assert.equal(item.type, 'feedback'); assert.equal(item.guildId, null); assert.equal(item.lang, 'en');
    assert.ok(lastOwnerDm().payload.embeds[0].data.fields.some((f) => f.value === 'Direktnachricht'));
  });
  await test('ungültige Art → feedback; zu kurz → Fehler ohne Speichern', async () => {
    const before = Object.keys(store.feedback().items).length;
    let r = fakeI({ user: users[USER], options: { text: 'kurz' } });
    await commands.get('feedback').execute(r.i, client);
    assert.match(desc(r.out.replies[0]), /mindestens 10/);
    assert.equal(Object.keys(store.feedback().items).length, before);
    r = fakeI({ user: users[USER], options: { text: 'Text mit seltsamer Art', type: 'hack' } });
    await commands.get('feedback').execute(r.i, client);
    assert.equal(fb.get(3).type, 'feedback');
  });
  await test('Bremse: 3 je Nutzer und Stunde (Befehl), danach Hinweis', async () => {
    // USER hat schon 3 (Anfrage 1, zu kurz zählt nicht, Anfrage 3) → noch einer frei
    const r1 = fakeI({ user: users[USER], options: { text: 'Noch ein Feedback hier' } });
    await commands.get('feedback').execute(r1.i, client);
    const r2 = fakeI({ user: users[USER], options: { text: 'Und noch eins dazu' } });
    await commands.get('feedback').execute(r2.i, client);
    assert.match(desc(r2.out.replies[0]), /3 Nachrichten/);
    reset();
  });

  console.log('Knöpfe des Besitzers (fb:reply / fb:close / fb:reopen)');
  const first = ownerDms[0].msg;
  await test('nur der App-Besitzer, nur in der DM', async () => {
    let r = fakeI({ kind: 'button', customId: 'fb:close:1', user: users[USER], message: first });
    assert.equal(await features.handleComponent(r.i), true);
    assert.match(desc(r.out.replies[0]), /Entwickler/);
    assert.equal(fb.get(1).status, 'open');
    r = fakeI({ kind: 'button', customId: 'fb:reply:1', user: users[OTHER], locale: 'en-US', message: first });
    await features.handleComponent(r.i);
    assert.equal(r.out.modals.length, 0);
    assert.match(desc(r.out.replies[0]), /Only the bot developer/);
    r = fakeI({ kind: 'button', customId: 'fb:close:1', user: ownerUser, guildId: GID, message: first });
    await features.handleComponent(r.i);
    assert.match(desc(r.out.replies[0]), /in der DM/);
    assert.equal(fb.get(1).status, 'open');
  });
  await test('Erledigt / Wieder öffnen: Status, Nachricht nachgezogen (Feld + Knöpfe)', async () => {
    let r = fakeI({ kind: 'button', customId: 'fb:close:1', user: ownerUser, message: first });
    await features.handleComponent(r.i);
    assert.equal(fb.get(1).status, 'closed');
    const up = r.out.updates[0];
    assert.ok(up.embeds[0].data.fields.some((f) => f.name === 'Status' && f.value === 'Erledigt'));
    assert.deepEqual(ids(up), ['fb:reply:1', 'fb:reopen:1']);
    r = fakeI({ kind: 'button', customId: 'fb:reopen:1', user: ownerUser, message: first });
    await features.handleComponent(r.i);
    assert.equal(fb.get(1).status, 'open');
    assert.deepEqual(ids(r.out.updates[0]), ['fb:reply:1', 'fb:close:1']);
    r = fakeI({ kind: 'button', customId: 'fb:close:777', user: ownerUser });
    await features.handleComponent(r.i);
    assert.match(desc(r.out.replies[0]), /gibt es nicht mehr/);
  });
  await test('Antworten öffnet das Formular (≤ 2000 Zeichen)', async () => {
    const r = fakeI({ kind: 'button', customId: 'fb:reply:1', user: ownerUser, message: first });
    await features.handleComponent(r.i);
    assert.equal(r.out.modals[0].custom_id, 'fb:reply:1');
    assert.equal(r.out.modals[0].components[0].components[0].max_length, 2000);
  });

  console.log('Antwort-Verlauf');
  await test('Antwort: gespeichert, Status „beantwortet“, DM an den Fragenden in SEINER Sprache mit Antworten-Knopf', async () => {
    const r = fakeI({ kind: 'modal', customId: 'fb:reply:1', user: ownerUser, fields: { text: 'Mit /dealfeed gratis-kanal.' } });
    await features.handleComponent(r.i);
    const item = fb.get(1);
    assert.equal(item.status, 'answered');
    assert.deepEqual(item.messages.map((m) => m.from), ['user', 'owner']);
    assert.equal(item.messages[1].delivered, true);
    const dm = userDms.at(-1);
    assert.equal(dm.to, USER);
    assert.match(dm.payload.embeds[0].data.title, /Antwort auf deine Anfrage #1/);
    assert.equal(dm.payload.embeds[0].data.description, 'Mit /dealfeed gratis-kanal.');
    assert.deepEqual(ids(dm.payload), ['fb:ureply:1']);
    assert.match(desc(r.out.replies[0]), /an nutzer geschickt/);
    // gemerkte Besitzer-DM auf „Beantwortet“ gezogen
    assert.ok(first.edits.at(-1).embeds[0].data.fields.some((f) => f.name === 'Status' && f.value === 'Beantwortet'));
  });
  await test('Antworten-Knopf des Fragenden: nur für ihn; Nachfrage landet im selben Verlauf beim Besitzer', async () => {
    let r = fakeI({ kind: 'button', customId: 'fb:ureply:1', user: users[OTHER], locale: 'en-US' });
    await features.handleComponent(r.i);
    assert.equal(r.out.modals.length, 0);
    assert.match(desc(r.out.replies[0]), /isn't for you/);
    r = fakeI({ kind: 'button', customId: 'fb:ureply:1', user: users[USER] });
    await features.handleComponent(r.i);
    assert.equal(r.out.modals[0].custom_id, 'fb:ureply:1');
    r = fakeI({ kind: 'modal', customId: 'fb:ureply:1', user: users[OTHER], fields: { text: 'fremd' } });
    await features.handleComponent(r.i);
    assert.equal(fb.get(1).messages.length, 2, 'Fremder kann nichts anhängen');
    const n = ownerDms.length;
    r = fakeI({ kind: 'modal', customId: 'fb:ureply:1', user: users[USER], fields: { text: 'Danke, und wo finde ich die Plattformen?' } });
    await features.handleComponent(r.i);
    const item = fb.get(1);
    assert.equal(item.status, 'open');
    assert.deepEqual(item.messages.map((m) => m.from), ['user', 'owner', 'user']);
    assert.equal(ownerDms.length, n + 1);
    const e = lastOwnerDm().payload.embeds[0].data;
    assert.match(e.title, /Neue Nachricht zu Anfrage #1/);
    assert.equal(e.description, 'Danke, und wo finde ich die Plattformen?');
    assert.ok(e.fields.some((f) => f.value === 'Mit /dealfeed gratis-kanal.'), 'letzte Antwort als Kontext');
    assert.deepEqual(ids(lastOwnerDm().payload), ['fb:reply:1', 'fb:close:1']);
    assert.match(desc(r.out.replies[0]), /Anfrage #1/);
    assert.equal(item.ownerMsgs.length, 2);
  });
  await test('DMs des Fragenden zu: Besitzer bekommt Hinweis, Antwort bleibt gespeichert (delivered=false)', async () => {
    const r = fakeI({ kind: 'modal', customId: 'fb:reply:2', user: ownerUser, fields: { text: 'Thanks!' } });
    const log = console.log; console.log = () => {};
    try { await features.handleComponent(r.i); } finally { console.log = log; }
    const item = fb.get(2);
    assert.equal(item.status, 'answered');
    assert.equal(item.messages.at(-1).delivered, false);
    assert.match(desc(r.out.replies[0]), /DM an anderer ging nicht/);
    assert.match(desc(r.out.replies[0]), /Meine Anfragen/);
  });
  await test('leere Antwort wird abgelehnt', async () => {
    const r = await fb.ownerReply(client, 1, '   ');
    assert.equal(r.error, 'empty');
    assert.equal((await fb.ownerReply(client, 1, 'x'.repeat(2001))).error, 'tooLong');
  });
}

// ---------- HTTP ----------
function addSession(userId, extra = {}) {
  const sid = 'sitzung-' + userId + '-' + crypto.randomBytes(6).toString('hex');
  store.sessions()[crypto.createHash('sha256').update(sid).digest('hex')] = { userId, user: { id: userId, username: users[userId]?.username ?? 'x' }, guilds: [], exp: Date.now() + 600000, created: Date.now(), ...extra };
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
const as = (sid, lang = 'en') => ({ Cookie: `xxl_sid=${sid}`, 'X-XXL-Dashboard': '1', 'X-XXL-Lang': lang });
const key = { Authorization: `Bearer ${process.env.DASHBOARD_KEY}` };

async function httpTests() {
  const dashboard = require('../src/dashboard/server');
  dashboard.start(client);
  await new Promise((r) => setTimeout(r, 200));
  const sUser = addSession(USER), sOther = addSession(OTHER), sOwner = addSession(OWNER);
  reset();

  console.log('Dashboard: eigene Anfragen');
  await test('GET /api/me/feedback: nur eigene Anfragen, Besitzer mit Link, keine internen Felder', async () => {
    const r = await request('GET', '/api/me/feedback', { headers: as(sUser) });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.ok(r.json.items.length >= 1);
    assert.ok(r.json.items.every((x) => x.userId === undefined && x.ownerMsgs === undefined));
    assert.ok(!r.json.items.some((x) => x.id === 2), 'fremde Anfrage nicht sichtbar');
    assert.deepEqual(r.json.owner, { id: OWNER, username: 'xxlcoll', name: 'XXlcoll', url: `https://discord.com/users/${OWNER}` });
    assert.equal(r.json.isOwner, false); assert.equal(r.json.canSend, true);
    const o = await request('GET', '/api/me/feedback', { headers: as(sOther) });
    assert.deepEqual(o.json.items.map((x) => x.id), [2]);
    assert.equal(o.json.items[0].messages.at(-1).delivered, false, 'nicht zugestellte Antwort sichtbar');
  });
  await test('POST ohne CSRF-Kopf → 403, ohne Anmeldung → 401', async () => {
    assert.equal((await request('POST', '/api/me/feedback', { headers: { Cookie: `xxl_sid=${sUser}` }, body: { type: 'bug', text: 'Fehler beim Speichern' } })).status, 403);
    assert.equal((await request('POST', '/api/me/feedback', { headers: { 'X-XXL-Dashboard': '1' }, body: { type: 'bug', text: 'Fehler beim Speichern' } })).status, 401);
  });
  await test('POST: Anfrage aus dem Dashboard (Sprache der Oberfläche, eigener Server) → DM an den Besitzer', async () => {
    const n = ownerDms.length;
    const r = await request('POST', '/api/me/feedback', { headers: as(sUser, 'en'), body: { type: 'bug', text: 'The deal feed posts twice.', guildId: GID } });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    const item = fb.get(r.json.item.id);
    assert.equal(item.source, 'dashboard'); assert.equal(item.lang, 'en'); assert.equal(item.type, 'bug'); assert.equal(item.guildId, GID);
    assert.equal(ownerDms.length, n + 1);
    assert.ok(lastOwnerDm().payload.embeds[0].data.fields.some((f) => f.value === 'Dashboard'));
    assert.ok(r.json.items.some((x) => x.id === item.id));
  });
  await test('POST: Prüfungen (Art, Länge, fremder Server, Schlüssel)', async () => {
    let r = await request('POST', '/api/me/feedback', { headers: as(sUser), body: { type: 'spam', text: 'Lang genug für die Prüfung' } });
    assert.equal(r.status, 422); assert.ok(r.json.errors.type);
    r = await request('POST', '/api/me/feedback', { headers: as(sUser), body: { type: 'bug', text: 'kurz' } });
    assert.equal(r.status, 422); assert.ok(r.json.errors.text);
    r = await request('POST', '/api/me/feedback', { headers: as(sUser), body: { type: 'bug', text: 'x'.repeat(1501) } });
    assert.equal(r.status, 422);
    r = await request('POST', '/api/me/feedback', { headers: as(sUser), body: { type: 'bug', text: 'Lang genug für die Prüfung', guildId: GID2 } });
    assert.equal(r.status, 422, 'Server, auf dem der Nutzer nicht ist'); assert.ok(r.json.errors.guildId);
    r = await request('POST', '/api/me/feedback', { headers: as(sUser), body: { type: 'bug', text: 'Lang genug für die Prüfung', guildId: '__proto__' } });
    assert.equal(r.status, 422);
    r = await request('POST', '/api/me/feedback', { headers: key, body: { type: 'bug', text: 'Lang genug für die Prüfung' } });
    assert.equal(r.status, 400);
    const k = await request('GET', '/api/me/feedback', { headers: key });
    assert.equal(k.status, 200); assert.deepEqual(k.json.items, []); assert.equal(k.json.isOwner, true); assert.equal(k.json.canSend, false);
  });
  await test('Bremse gemeinsam mit dem Befehl: 4. Anfrage in der Stunde → 429', async () => {
    reset();
    for (let n = 0; n < 3; n++) assert.equal((await request('POST', '/api/me/feedback', { headers: as(sOther), body: { text: `Anfrage Nummer ${n} aus dem Test` } })).status, 200);
    const r = await request('POST', '/api/me/feedback', { headers: as(sOther), body: { text: 'Eine zu viel in dieser Stunde' } });
    assert.equal(r.status, 429);
    const c = fakeI({ user: users[OTHER], options: { text: 'Auch per Befehl gesperrt' } });
    await commands.get('feedback').execute(c.i, client);
    assert.match(desc(c.out.replies[0]), /3 Nachrichten/);
    reset();
  });

  console.log('Dashboard: Posteingang des Besitzers');
  await test('nur Besitzer (Discord-Konto des App-Eigentümers oder Schlüssel)', async () => {
    assert.equal((await request('GET', '/api/owner/feedback', { headers: as(sUser) })).status, 403);
    assert.equal((await request('POST', '/api/owner/feedback/1/reply', { headers: as(sUser), body: { text: 'Hack' } })).status, 403);
    assert.equal((await request('POST', '/api/owner/feedback/1/status', { headers: as(sOther), body: { status: 'closed' } })).status, 403);
    const r = await request('GET', '/api/owner/feedback', { headers: as(sOwner) });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.ok(r.json.items.length >= 3 && r.json.items.every((x) => x.userId && x.lang));
    assert.equal(r.json.total, r.json.items.length);
    const open = await request('GET', '/api/owner/feedback?status=open', { headers: key });
    assert.equal(open.status, 200);
    assert.ok(open.json.items.every((x) => x.status === 'open'));
    assert.equal(open.json.counts.open, open.json.total);
    const me = await request('GET', '/api/me', { headers: as(sOwner) });
    assert.equal(me.json.feedbackOwner, true);
    assert.equal((await request('GET', '/api/me', { headers: as(sUser) })).json.feedbackOwner, false);
  });
  await test('Antwort aus dem Dashboard: DM an den Fragenden in seiner Sprache, CSRF nötig', async () => {
    const id = Object.values(store.feedback().items).find((x) => x.userId === USER && x.source === 'dashboard').id;
    assert.equal((await request('POST', `/api/owner/feedback/${id}/reply`, { headers: { Cookie: `xxl_sid=${sOwner}` }, body: { text: 'Fixed!' } })).status, 403);
    const n = userDms.length;
    const r = await request('POST', `/api/owner/feedback/${id}/reply`, { headers: as(sOwner, 'de'), body: { text: 'Ist behoben, danke!' } });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.equal(r.json.delivered, true);
    assert.equal(r.json.item.status, 'answered');
    assert.equal(userDms.length, n + 1);
    assert.match(userDms.at(-1).payload.embeds[0].data.title, /Answer to your request/, 'Sprache der Anfrage (en), nicht die des Besitzers');
    assert.equal((await request('POST', `/api/owner/feedback/${id}/reply`, { headers: as(sOwner), body: { text: '  ' } })).status, 422);
    const mine = await request('GET', '/api/me/feedback', { headers: as(sUser) });
    assert.equal(mine.json.items.find((x) => x.id === id).messages.at(-1).text, 'Ist behoben, danke!');
  });
  await test('Status setzen: erledigt / wieder öffnen; ungültige Werte und Kennungen', async () => {
    let r = await request('POST', '/api/owner/feedback/1/status', { headers: key, body: { status: 'closed' } });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.equal(fb.get(1).status, 'closed');
    r = await request('POST', '/api/owner/feedback/1/status', { headers: as(sOwner), body: { status: 'open' } });
    assert.equal(fb.get(1).status, 'open', 'letzte Nachricht vom Nutzer → offen');
    assert.equal((await request('POST', '/api/owner/feedback/1/status', { headers: key, body: { status: 'answered' } })).status, 422);
    assert.equal((await request('POST', '/api/owner/feedback/99999/status', { headers: key, body: { status: 'closed' } })).status, 404);
    assert.equal((await request('POST', '/api/owner/feedback/abc/status', { headers: key, body: { status: 'closed' } })).status, 400);
    assert.equal((await request('POST', '/api/owner/feedback/0/reply', { headers: key, body: { text: 'x' } })).status, 400);
  });
  dashboard.stop();
}

async function storageTests() {
  console.log('Speicher');
  await test(`höchstens ${fb.MAX_ITEMS} Anfragen, zuerst fallen die ältesten erledigten`, () => {
    const d = store.feedback();
    const keepOpen = fb.get(1);
    const closed = [];
    for (let n = 0; n < 5; n++) { const it = fb.create({ user: { id: ID(700 + n), username: 'v' }, type: 'feedback', text: 'Alte erledigte Anfrage', lang: 'de' }); it.status = 'closed'; it.updated = 1 + n; closed.push(it.id); }
    keepOpen.updated = 0;   // älteste überhaupt, aber offen
    while (Object.keys(d.items).length < fb.MAX_ITEMS) fb.create({ user: { id: ID(800), username: 'f' }, type: 'feedback', text: 'Füllanfrage Nummer x', lang: 'en' });
    const extra = [fb.create({ user: { id: ID(801), username: 'n' }, type: 'bug', text: 'Neu nach dem Limit 1', lang: 'en' }), fb.create({ user: { id: ID(801), username: 'n' }, type: 'bug', text: 'Neu nach dem Limit 2', lang: 'en' })];
    assert.equal(Object.keys(d.items).length, fb.MAX_ITEMS);
    assert.equal(fb.get(closed[0]), null); assert.equal(fb.get(closed[1]), null);
    assert.ok(fb.get(closed[2]), 'nur so viele wie nötig');
    assert.ok(fb.get(1), 'offene Anfrage bleibt');
    assert.ok(extra.every((x) => fb.get(x.id)));
  });
  await test('Nachrichten gekappt (2000 Zeichen je Antwort, 50 je Verlauf, erste bleibt)', async () => {
    const it = fb.create({ user: users[USER], type: 'question', text: 'Erste Nachricht im Verlauf', lang: 'de' });
    for (let n = 0; n < 60; n++) await fb.userFollowUp({ ...client, application: { fetch: async () => { throw new Error('offline'); } } }, it.id, USER, `Nachfrage ${n}`).catch(() => {});
    assert.equal(it.messages.length, 50);
    assert.equal(it.messages[0].text, 'Erste Nachricht im Verlauf');
    assert.equal(it.messages.at(-1).text, 'Nachfrage 59');
    assert.ok(!JSON.stringify(store.feedback()).includes('token'));
  });
}

(async () => {
  const err = console.error; console.error = () => {};   // erwartete DM-Fehler nicht ausgeben
  try {
    await discordTests();
    await httpTests();
    ownernotify._reset();
    await storageTests();
  } catch (e) { failed++; console.log('  ✗ abgebrochen:', e.stack); } finally { console.error = err; }
  fs.rmSync(process.env.DATA_DIR, { recursive: true, force: true });
  console.log(`\n${passed} bestanden, ${failed} fehlgeschlagen`);
  setTimeout(() => process.exit(failed ? 1 : 0), 50);
})();
