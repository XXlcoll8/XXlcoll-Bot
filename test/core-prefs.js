// Bereich B (Kern): Modul-Schalter, Bot-Profil, Feedback, Zeitzonen, Begrüßung nach dem Einladen, top.gg.
// node test/core-prefs.js – läuft ohne Netz.
const assert = require('assert/strict');
const fs = require('fs');
const path = require('path');
const os = require('os');

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'xxlcoll-bot-core-'));
delete process.env.TOPGG_TOKEN;
delete process.env.SUPPORT_URL;
process.env.DASHBOARD_URL = 'https://dash.example.com';

let passed = 0, failed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log('  ✓', name); } catch (err) { failed++; console.log('  ✗', name, '\n    ', String(err?.stack ?? err).split('\n').slice(0, 8).join('\n     ')); }
}

const { MessageFlags, ChannelType } = require('discord.js');
const store = require('../src/lib/store');
const i18n = require('../src/lib/i18n');
const guildprefs = require('../src/lib/guildprefs');
const modules = require('../src/lib/modules');
const appearance = require('../src/lib/appearance');
const time = require('../src/lib/time');
const { loadCommands } = require('../src/commands');
const SRC = path.join(__dirname, '..', 'src');

const commands = loadCommands();

/** Fake-Interaktion für den Modul-Schalter. */
function fakeI({ kind = 'command', name, customId, guild, locale = 'en-US' }) {
  const out = { replies: [], responded: null };
  const i = {
    commandName: name, customId, guild, guildId: guild?.id ?? null, locale,
    isChatInputCommand: () => kind === 'command', isAutocomplete: () => kind === 'autocomplete',
    isButton: () => kind === 'button', isModalSubmit: () => kind === 'modal',
    reply: async (p) => { out.replies.push(p); },
    respond: async (list) => { out.responded = list; },
  };
  return { i, out };
}

async function main() {
  console.log('Modul-Schalter');
  await test('jeder Slash-Befehl ist zugeordnet (immer / Modul / Einstellung), Module gültig', () => {
    const missing = [...commands.keys()].filter((n) => !Object.hasOwn(modules.COMMANDS, n) && !Object.hasOwn(modules.SETTINGS, n));
    assert.deepEqual(missing, [], 'ohne Zuordnung: ' + missing.join(', '));
    const both = Object.keys(modules.SETTINGS).filter((n) => Object.hasOwn(modules.COMMANDS, n));
    assert.deepEqual(both, []);
    const stale = [...Object.keys(modules.COMMANDS), ...Object.keys(modules.SETTINGS)].filter((n) => !commands.has(n));
    assert.deepEqual(stale, [], 'Befehl gibt es nicht: ' + stale.join(', '));
    for (const m of [...Object.values(modules.COMMANDS), ...Object.values(modules.SETTINGS), ...Object.values(modules.COMPONENTS)]) {
      assert.ok(m === null || guildprefs.MODULES.includes(m), `unbekanntes Modul ${m}`);
    }
  });
  await test('jedes customId-Präfix aus index.js ist zugeordnet', () => {
    const code = fs.readFileSync(path.join(SRC, 'index.js'), 'utf8');
    const set = /GUILD_COMPONENTS = new Set\(\[([^\]]*)\]\)/.exec(code);
    assert.ok(set, 'GUILD_COMPONENTS nicht gefunden');
    const prefixes = new Set([...set[1].matchAll(/'([\w-]+)'/g)].map((m) => m[1]));
    for (const m of code.matchAll(/kind === '([\w-]+)'/g)) prefixes.add(m[1]);
    const missing = [...prefixes].filter((p) => !Object.hasOwn(modules.COMPONENTS, p));
    assert.deepEqual(missing, [], 'ohne Zuordnung: ' + missing.join(', '));
  });
  await test('Module haben Namen und Beschreibung in jeder Sprache', () => {
    for (const lang of i18n.LANGS) {
      for (const m of modules.list(lang)) {
        assert.notEqual(m.label, `modules.labels.${m.key}`);
        assert.notEqual(m.description, `modules.desc.${m.key}`);
      }
    }
    assert.equal(modules.list('de').find((m) => m.key === 'protection').label, 'Schutz');
    assert.deepEqual(modules.list('en').find((m) => m.key === 'protection').settings, ['honeypot', 'automod', 'lockdown', 'automod-native']);
  });
  await test('abgeschaltetes Modul sperrt Befehl, Autocomplete und Knopf; Einstellungen + DMs bleiben', async () => {
    const guild = { id: '700000000000000001', name: 'Test' };
    const cfg = store.guild(guild.id).general;
    cfg.disabled = [];
    let r = fakeI({ name: 'rank', guild });
    assert.equal(await modules.denyIfDisabled(r.i), false);
    cfg.disabled = ['leveling', 'giveaways', 'deals'];
    r = fakeI({ name: 'rank', guild, locale: 'de' });
    assert.equal(await modules.denyIfDisabled(r.i), true);
    assert.equal(r.out.replies.length, 1);
    assert.equal(r.out.replies[0].flags, MessageFlags.Ephemeral);
    const text = r.out.replies[0].embeds[0].data.description;
    assert.match(text, /\*\*Level\*\* ist auf diesem Server abgeschaltet/);
    assert.ok(text.includes('https://dash.example.com'));
    r = fakeI({ kind: 'autocomplete', name: 'rank', guild });
    assert.equal(await modules.denyIfDisabled(r.i), true);
    assert.deepEqual(r.out.responded, []);
    r = fakeI({ kind: 'button', customId: 'gw:key:123', guild });
    assert.equal(await modules.denyIfDisabled(r.i), true);
    r = fakeI({ kind: 'button', customId: 'ticket:open', guild });
    assert.equal(await modules.denyIfDisabled(r.i), false);
    r = fakeI({ name: 'dealfeed', guild });                       // Einstellungs-Befehl bleibt nutzbar
    assert.equal(await modules.denyIfDisabled(r.i), false);
    r = fakeI({ name: 'help', guild });
    assert.equal(await modules.denyIfDisabled(r.i), false);
    r = fakeI({ name: 'free', guild: null });                     // DM: nie gesperrt
    assert.equal(await modules.denyIfDisabled(r.i), false);
    r = fakeI({ kind: 'modal', customId: 'announce:abc', guild });
    assert.equal(await modules.denyIfDisabled(r.i), false);
    cfg.disabled = [];
  });
  await test('Hintergrund: Honeypot und Nachrichten-Log ruhen, wenn das Modul aus ist', async () => {
    const honeypot = require('../src/modules/honeypot');
    const messagelog = require('../src/modules/messagelog');
    const gid = '700000000000000002';
    const g = store.guild(gid);
    g.honeypot.enabled = true; g.honeypot.channelId = 'bait';
    g.general.disabled = ['protection', 'moderation'];
    const msg = { guild: { id: gid, name: 'x' }, channelId: 'bait', author: { bot: false, id: 'u' }, content: 'spam' };
    assert.equal(await honeypot.handle(msg), false);
    await messagelog.onDelete(msg);                               // würde ohne Log-Kanal ohnehin nichts tun – darf nicht werfen
    g.general.disabled = [];
  });

  console.log('Bot-Profil');
  const png = (bytes = 64) => 'data:image/png;base64,' + Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(bytes)]).toString('base64');
  await test('Prüfung: Typ, Größe, Inhalt, Länge von Spitzname und Bio', () => {
    assert.equal(appearance.validate({ avatar: 'data:image/svg+xml;base64,PHN2Zz4=' }).error, 'badType');
    assert.equal(appearance.validate({ avatar: 'data:text/html;base64,PGI+' }).error, 'badType');
    assert.equal(appearance.validate({ avatar: 'https://example.com/a.png' }).error, 'badValue');
    assert.equal(appearance.validate({ banner: png(2 * 1024 * 1024) }).error, 'tooBig');
    assert.equal(appearance.validate({ avatar: 'data:image/png;base64,' + 'A'.repeat(4 * 1024 * 1024) }).error, 'tooBig');
    assert.equal(appearance.validate({ avatar: 'data:image/png;base64,' + Buffer.from('<html>evil</html>').toString('base64') }).error, 'badImage');
    assert.equal(appearance.validate({ avatar: 'data:image/png;base64,%%%' }).error, 'badImage');
    assert.equal(appearance.validate({ nick: 'x'.repeat(33) }).error, 'nickTooLong');
    assert.equal(appearance.validate({ bio: 'x'.repeat(191) }).error, 'bioTooLong');
    assert.equal(appearance.validate({ nick: 5 }).error, 'badValue');
    const okRes = appearance.validate({ nick: '  Deal Bot ', bio: '', avatar: png(), banner: null });
    assert.equal(okRes.ok, true);
    assert.deepEqual(Object.keys(okRes.changes).sort(), ['avatar', 'banner', 'bio', 'nick']);
    assert.equal(okRes.changes.nick, 'Deal Bot');
    assert.equal(okRes.changes.bio, null);
    assert.equal(okRes.changes.banner, null);
    assert.deepEqual(appearance.validate({}).changes, {});
    assert.equal(appearance.validate({ nick: 'x'.repeat(32), bio: 'y'.repeat(190) }).ok, true);
  });
  await test('Fehlertexte je Sprache', () => {
    for (const code of appearance.ERRORS) {
      for (const lang of i18n.LANGS) assert.notEqual(appearance.errorText(code, lang), appearance.errorKey(code), `${lang}:${code}`);
    }
    assert.match(appearance.errorText('nickTooLong', 'en'), /32/);
    assert.match(appearance.errorText('tooBig', 'de'), /2 MB/);
  });
  await test('apply(): nur geänderte Felder an Discord, speichert appearance, Fehler als Kürzel', async () => {
    const calls = [];
    let fail = null;
    let canNick = true;
    const guild = {
      id: '700000000000000003', name: 'Profil',
      members: { me: { permissions: { has: () => canNick } }, editMe: async (o) => { if (fail) throw fail; calls.push(o); return {}; } },
    };
    let r = await appearance.apply(guild, { nick: 'Neu', avatar: png() }, 'Dashboard: test');
    assert.equal(r.ok, true);
    assert.deepEqual(Object.keys(calls[0]).sort(), ['avatar', 'nick', 'reason']);
    assert.equal(calls[0].reason, 'Dashboard: test');
    let a = store.guild(guild.id).appearance;
    assert.equal(a.nick, 'Neu'); assert.equal(a.avatar, true); assert.equal(a.banner, false); assert.ok(a.updatedAt);
    r = await appearance.apply(guild, { avatar: null });
    assert.equal(r.ok, true);
    assert.equal(calls[1].avatar, null);
    assert.equal(store.guild(guild.id).appearance.avatar, false);
    assert.equal(store.guild(guild.id).appearance.nick, 'Neu');
    r = await appearance.apply(guild, { nick: 'x'.repeat(40) });
    assert.deepEqual([r.ok, r.error, r.field], [false, 'nickTooLong', 'nick']);
    assert.equal(calls.length, 2);
    canNick = false;
    r = await appearance.apply(guild, { nick: 'Neu2' });
    assert.equal(r.error, 'noNickPermission');
    canNick = true;
    fail = Object.assign(new Error('You are being rate limited.'), { status: 429 });
    const origErr = console.error; console.error = () => {};
    try { r = await appearance.apply(guild, { bio: 'Hallo' }); } finally { console.error = origErr; }
    assert.deepEqual([r.ok, r.error], [false, 'rateLimited']);
    assert.equal(store.guild(guild.id).appearance.bio, null);   // nichts gespeichert
  });
  await test('discord.js unterstützt editMe mit avatar/banner/bio', () => {
    const src = fs.readFileSync(path.join(path.dirname(require.resolve('discord.js')), 'managers', 'GuildMemberManager.js'), 'utf8');
    assert.match(src, /async editMe\(/);
    assert.match(src, /@property \{\?string\} \[bio\]/);
    assert.match(src, /avatar: options\.avatar &&/);
    assert.match(src, /banner: options\.banner &&/);
  });

  console.log('Feedback');
  const fb = require('../src/commands/feedback');
  await test('Bremse: 3 je Nutzer und Stunde, 30 insgesamt', () => {
    fb._reset();
    const t = 1_000_000_000;
    for (let n = 0; n < 3; n++) assert.equal(fb.allow('u1', t + n), null);
    assert.equal(fb.allow('u1', t + 10), 'user');
    assert.equal(fb.allow('u1', t + 3600000 + 5), null);      // eine Stunde später wieder frei
    fb._reset();
    for (let n = 0; n < 30; n++) assert.equal(fb.allow(`x${n % 10}`, t + n), null);
    assert.equal(fb.allow('neu', t + 40), 'total');
    assert.equal(fb.allow('neu', t + 3600000 + 40), null);
    fb._reset();
  });
  await test('/feedback: DM an den Besitzer, private Bestätigung in Nutzersprache, Support-Link', async () => {
    const ownernotify = require('../src/modules/ownernotify');
    ownernotify._reset(); fb._reset();
    const dms = [];
    const client = { application: { fetch: async () => ({ owner: { id: 'o', send: async (p) => { dms.push(p); } } }) } };
    const replies = [];
    const mk = (text) => ({
      client, locale: 'de', user: { id: '42', tag: 'Tester', username: 'tester' }, guild: { id: '700000000000000004', name: '**Fake** Server' }, guildId: '700000000000000004',
      options: { getString: () => text }, deferred: false, replied: false,
      deferReply: async function () { this.deferred = true; }, editReply: async (p) => { replies.push(p); }, reply: async (p) => { replies.push(p); },
    });
    process.env.SUPPORT_URL = 'https://discord.gg/beispiel';
    await commands.get('feedback').execute(mk('Bitte mehr Gratis-Spiele!'), client);
    assert.equal(dms.length, 1);
    const e = dms[0].embeds[0].data;
    assert.equal(e.description, 'Bitte mehr Gratis-Spiele!');
    assert.ok(e.fields.some((f) => f.value.includes('700000000000000004') && f.value.includes('\\*\\*Fake\\*\\*')));
    assert.ok(e.fields.some((f) => f.value.includes('`42`')));
    assert.ok(e.fields.some((f) => f.value === 'Deutsch'));
    assert.match(replies[0].embeds[0].data.description, /Danke! Dein Feedback/);
    assert.ok(replies[0].embeds[0].data.description.includes('https://discord.gg/beispiel'));
    assert.equal(replies[0].components[0].components[0].data.url, 'https://discord.gg/beispiel');
    delete process.env.SUPPORT_URL;
    await commands.get('feedback').execute(mk('Zweites Feedback'), client);
    await commands.get('feedback').execute(mk('Drittes Feedback'), client);
    await commands.get('feedback').execute(mk('Viertes Feedback'), client);
    assert.equal(dms.length, 3);
    assert.match(replies.at(-1).embeds[0].data.description, /3 Nachrichten/);
    fb._reset(); ownernotify._reset();
  });

  console.log('Zeitzonen');
  await test('time.local je Zeitzone, Rückfall bei ungültiger Zone', () => {
    const d = new Date(Date.UTC(2026, 0, 1, 3, 30));
    assert.deepEqual(time.local(d, 'UTC'), { day: '2026-01-01', hour: 3, weekday: 3 });
    assert.deepEqual(time.local(d, 'America/New_York'), { day: '2025-12-31', hour: 22, weekday: 2 });
    assert.deepEqual(time.local(d, 'Asia/Tokyo'), { day: '2026-01-01', hour: 12, weekday: 3 });
    assert.deepEqual(time.local(d, 'Kein/Ort'), time.local(d, time.TZ));
    assert.deepEqual(time.local(d), time.local(d, time.TZ));
    const days = time.lastDays(2, d.getTime(), 'America/New_York');
    assert.deepEqual(days, ['2025-12-30', '2025-12-31']);
  });
  await test('addDays hält die Ortszeit über die Sommerzeit-Umstellung', () => {
    const tz = 'Europe/Berlin';
    const before = Date.UTC(2026, 2, 28, 17, 0);                 // Sa 28.03. 18:00 MEZ
    const after = time.addDays(before, 1, tz);                     // So 29.03. 18:00 MESZ
    assert.equal(after, Date.UTC(2026, 2, 29, 16, 0));
    assert.equal(time.parts(after, tz).hour, 18);
    assert.equal(time.addDays(Date.UTC(2026, 9, 24, 16, 0), 7, tz), Date.UTC(2026, 9, 31, 17, 0));
    assert.equal(time.addDays(Date.UTC(2026, 0, 1, 12, 0, 0, 123), 1, 'UTC'), Date.UTC(2026, 0, 2, 12, 0, 0, 123));
  });
  await test('Statistik zählt Tage in der Zeitzone des Servers', () => {
    const stats = require('../src/modules/stats');
    const guild = { id: '700000000000000005', memberCount: 3 };
    store.guild(guild.id).general.timezone = 'Pacific/Kiritimati';   // UTC+14
    const at = new Date(Date.UTC(2026, 5, 1, 12, 0));
    stats.onMessage({ guild, author: { id: 'u', bot: false }, channelId: 'c', createdAt: at });
    const s = store.stats(guild.id);
    assert.ok(s.days['2026-06-02'], Object.keys(s.days).join(','));
    assert.equal(s.days['2026-06-02'].hours[2], 1);
  });
  await test('Planer: Wiederholung in Server-Zeitzone, abgeschaltet = nichts senden', async () => {
    const scheduler = require('../src/modules/scheduler');
    const sent = [];
    const gid = '700000000000000006';
    const guild = { id: gid, channels: { cache: new Map([['c1', { isTextBased: () => true, send: async (p) => { sent.push(p); } }]]) } };
    const client = { guilds: { cache: new Map([[gid, guild]]) } };
    const g = store.guild(gid);
    g.general.timezone = 'Europe/Berlin';
    const first = Date.UTC(2026, 2, 28, 17, 0);
    g.scheduled.items = [{ id: 'a', channelId: 'c1', title: 'T', text: 'Hallo', color: '#ff0000', roleId: null, nextAt: first, repeat: 'daily' }];
    await scheduler.run(client, first + 1000);
    assert.equal(sent.length, 1);
    assert.equal(sent[0].embeds[0].data.color, 0xff0000);
    assert.deepEqual(sent[0].allowedMentions, { parse: [] });
    assert.equal(g.scheduled.items[0].nextAt, Date.UTC(2026, 2, 29, 16, 0));
    g.general.disabled = ['scheduler'];
    await scheduler.run(client, Date.UTC(2026, 2, 31, 17, 0));
    assert.equal(sent.length, 1);
    assert.equal(g.scheduled.items[0].nextAt, Date.UTC(2026, 3, 1, 16, 0));   // still weitergezählt
    g.general.disabled = [];
  });

  console.log('Begrüßung nach dem Einladen');
  const onboarding = require('../src/modules/onboarding');
  const botUser = { id: '900000000000000000' };
  const me = (audit = false) => ({ id: botUser.id, isCommunicationDisabled: () => false, permissions: { has: () => audit } });
  function chan(id, { can = true, pos = 0, type = ChannelType.GuildText } = {}) {
    const c = { id, type, rawPosition: pos, parent: null, sent: [], isThread: () => false, permissionsFor: () => ({ has: () => can }), send: async (p) => { c.sent.push(p); } };
    return c;
  }
  function fakeGuild(id, { system, channels = [], audit = false, executor = null } = {}) {
    const g = {
      id, name: 'Neuer Server', preferredLocale: 'de', client: { user: botUser }, systemChannel: system ?? null,
      members: { me: me(audit) },
      channels: { cache: new Map(channels.map((c) => [c.id, c])) },
      fetchAuditLogs: async () => ({ entries: [{ target: { id: botUser.id }, executor }] }),
    };
    for (const c of [...channels, system].filter(Boolean)) c.guild = g;
    return g;
  }
  const client = { commands, user: botUser };
  await test('Systemkanal zuerst, genau eine Nachricht, keine Pings, Server-Sprache', async () => {
    const sys = chan('sys'), other = chan('a');
    const g = fakeGuild('700000000000000010', { system: sys, channels: [other] });
    store.guild(g.id).general.language = 'de';
    assert.equal(store.guild(g.id).general.onboarded, false);
    assert.equal(await onboarding.welcome(g, client), 'channel');
    assert.equal(sys.sent.length, 1); assert.equal(other.sent.length, 0);
    const p = sys.sent[0];
    assert.deepEqual(p.allowedMentions, { parse: [] });
    assert.equal(p.content, undefined);
    const e = p.embeds[0].data;
    assert.match(e.title, /Danke/);
    const quick = e.fields[0].value;
    assert.ok(quick.includes('/dealfeed gratis-kanal'), quick);
    assert.ok(quick.includes('/honeypot erstellen'), quick);
    assert.ok(quick.includes('/setup willkommen'), quick);
    assert.ok(e.fields[1].value.includes('/sprache'));
    const btn = p.components[0].components.map((b) => b.data);
    assert.deepEqual(btn.map((b) => b.url), ['https://dash.example.com']);
    assert.equal(store.guild(g.id).general.onboarded, true);
    assert.equal(await onboarding.welcome(g, client), 'skipped');   // zweites Mal: nichts
    assert.equal(sys.sent.length, 1);
  });
  await test('Englisch + Support-Knopf; ohne Systemkanal-Recht → erster beschreibbarer Textkanal', async () => {
    process.env.SUPPORT_URL = 'https://discord.gg/support';
    const sys = chan('sys', { can: false });
    const voice = chan('v', { pos: 0, type: ChannelType.GuildVoice });
    const noSend = chan('n', { pos: 1, can: false });
    const second = chan('b', { pos: 5 });
    const first = chan('a', { pos: 2 });
    const g = fakeGuild('700000000000000011', { system: sys, channels: [voice, noSend, second, first] });
    assert.equal(await onboarding.welcome(g, client), 'channel');
    assert.equal(first.sent.length, 1);
    assert.equal(second.sent.length + sys.sent.length + noSend.sent.length + voice.sent.length, 0);
    const e = first.sent[0].embeds[0].data;
    assert.ok(e.fields[0].value.includes('/dealfeed free-channel'));
    assert.ok(e.fields[1].value.includes('/language'));
    assert.equal(first.sent[0].components[0].components.length, 2);
    delete process.env.SUPPORT_URL;
  });
  await test('kein Kanal → DM an den Einladenden (nur mit Audit-Log), sonst nichts; onboarded in beiden Fällen', async () => {
    const dms = [];
    const executor = { id: '1', bot: false, send: async (p) => { dms.push(p); } };
    const g1 = fakeGuild('700000000000000012', { channels: [chan('a', { can: false })], audit: true, executor });
    assert.equal(await onboarding.welcome(g1, client), 'dm');
    assert.equal(dms.length, 1);
    assert.match(dms[0].embeds[0].data.description, /Neuer Server/);
    const g2 = fakeGuild('700000000000000013', { channels: [], audit: false, executor });
    const log = console.log; console.log = () => {};
    try { assert.equal(await onboarding.welcome(g2, client), 'none'); } finally { console.log = log; }
    assert.equal(dms.length, 1);
    assert.equal(store.guild(g2.id).general.onboarded, true);
  });

  console.log('top.gg');
  const topgg = require('../src/modules/topgg');
  await test('ohne Token nichts, mit Token Serverzahl melden, Token nie im Log', async () => {
    const calls = [];
    const fetchFn = async (url, opts) => { calls.push({ url, opts }); return { ok: calls.length === 1, status: calls.length === 1 ? 200 : 401 }; };
    const c = { user: { id: '123' }, application: { id: '123' }, guilds: { cache: { size: 7 } } };
    topgg._reset();
    assert.equal(await topgg.post(c, { force: true, fetchFn }), false);
    assert.equal(calls.length, 0);
    process.env.TOPGG_TOKEN = 'geheimer-token-xyz';
    assert.equal(await topgg.post(c, { force: true, fetchFn }), true);
    assert.equal(calls[0].url, 'https://top.gg/api/bots/123/stats');
    assert.equal(calls[0].opts.method, 'POST');
    assert.deepEqual(JSON.parse(calls[0].opts.body), { server_count: 7 });
    assert.equal(calls[0].opts.headers.Authorization, 'geheimer-token-xyz');
    assert.equal(await topgg.post(c, { fetchFn }), false);              // gleiche Zahl kurz danach: nicht erneut
    assert.equal(calls.length, 1);
    const logged = [];
    const err = console.error; console.error = (...a) => logged.push(a.join(' '));
    try { assert.equal(await topgg.post(c, { force: true, fetchFn }), false); } finally { console.error = err; }
    assert.ok(logged.length && !logged.join('\n').includes('geheimer-token-xyz'));
    delete process.env.TOPGG_TOKEN;
    topgg._reset();
  });
}

main().finally(() => {
  fs.rmSync(process.env.DATA_DIR, { recursive: true, force: true });
  console.log(`\n${passed} bestanden, ${failed} fehlgeschlagen`);
  process.exit(failed ? 1 : 0);
});
