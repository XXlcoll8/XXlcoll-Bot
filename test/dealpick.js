// Deal-Modus „self-select“: Quellen-Zuordnung, Kanäle/Rollen anlegen (sync), Aufräumen nur mit Rechten, Auswahl-Panel,
// Feed-Verteilung je Quelle. Läuft ohne Netz (fetch wird ersetzt): node test/dealpick.js
// Hinweis: nur kleine Werte vergleichen (keine ganzen Discord-Attrappen in assert – Diffs großer Objekte fressen Speicher).
const assert = require('assert/strict');
const fs = require('fs');
const path = require('path');
const os = require('os');

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'xxlcoll-bot-dealpick-'));
process.env.DASHBOARD_KEY = 'test-schluessel-dealpick-1234567890';
delete process.env.DASHBOARD_URL;

let passed = 0, failed = 0;
const queue = [];
function test(name, fn) { queue.push([name, fn]); }
const section = (title) => queue.push([title, null]);

const { Collection, PermissionsBitField, PermissionFlagsBits: F, ChannelType } = require('discord.js');
const store = require('../src/lib/store');
const httpLib = require('../src/lib/http');
const gp = require('../src/lib/deals/gamerpower');
const cs = require('../src/lib/deals/cheapshark');
const sources = require('../src/lib/deals/sources');
const rolepolicy = require('../src/lib/rolepolicy');
const dealfeed = require('../src/modules/dealfeed');
const dealpick = require('../src/features/dealpick');
const features = require('../src/features');
const { validateSection, applyChanges } = require('../src/dashboard/schema');

let n = 0;
const ID = () => String(930000000000000000n + BigInt(++n));
const bits = (...f) => new PermissionsBitField(f);

// ---------- Discord-Attrappen ----------
function fakeGuild({ botPerms = [F.ManageChannels, F.ManageRoles, F.ViewChannel, F.SendMessages, F.EmbedLinks, F.AttachFiles, F.ReadMessageHistory, F.ManageMessages] } = {}) {
  const guild = { id: ID(), name: 'Datenbank-Test', ownerId: ID(), calls: { roleCreate: 0, channelCreate: 0, deletes: 0 } };
  guild.roles = { cache: new Collection() };
  guild.channels = { cache: new Collection(), fetch: async (id) => guild.channels.cache.get(id) ?? null };
  const mkRole = (id, name, o = {}) => {
    const role = {
      id, name, guild, position: 1, managed: false, editable: true, mentionable: false, permissions: bits(...(o.perms ?? [])), ...o.extra,
      delete: async () => { guild.calls.deletes++; guild.roles.cache.delete(id); },
    };
    guild.roles.cache.set(id, role);
    return role;
  };
  mkRole(guild.id, '@everyone');
  guild.mkRole = mkRole;
  guild.roles.create = async (o) => { guild.calls.roleCreate++; const r = mkRole(ID(), o.name, { perms: o.permissions ?? [] }); r.createOpts = o; return r; };
  guild.mkChannel = (o) => {
    const id = ID();
    const ow = new Collection((o.permissionOverwrites ?? []).map((x) => [x.id, { id: x.id, allow: bits(...(x.allow ?? [])), deny: bits(...(x.deny ?? [])) }]));
    const ch = {
      id, name: o.name, type: o.type, parentId: o.parent ?? null, guild, sent: [], topic: o.topic ?? null,
      isTextBased: () => o.type !== ChannelType.GuildCategory, isThread: () => false,
      permissionsFor: () => bits(F.Administrator),
      permissionOverwrites: { cache: ow, edit: async (rid, perms) => { ow.set(rid, { id: rid, allow: bits(...Object.keys(perms).map((k) => F[k])), deny: bits() }); } },
      setName: async (nm) => { ch.name = nm; },
      delete: async () => { guild.calls.deletes++; guild.channels.cache.delete(id); },
      messages: { fetch: async (mid) => ch.sent.find((m) => m.id === mid) ?? null },
      send: async (p) => {
        const msg = { id: ID(), author: { id: guild.members.me.id }, payload: p, crosspost: async () => {}, edit: async (q) => { msg.payload = q; msg.edited = true; }, delete: async () => { msg.deleted = true; } };
        ch.sent.push(msg);
        return msg;
      },
    };
    guild.channels.cache.set(id, ch);
    return ch;
  };
  guild.channels.create = async (o) => { guild.calls.channelCreate++; return guild.mkChannel(o); };
  const me = { id: ID(), permissions: bits(...botPerms), isCommunicationDisabled: () => false, guild };
  guild.members = { me, cache: new Collection([[me.id, me]]) };
  return guild;
}
function fakeMember(guild, perms = [], { owner = false } = {}) {
  const id = owner ? guild.ownerId : ID();
  const m = { id, guild, user: { id }, permissions: bits(...perms), roles: null, adds: [], removes: [] };
  const cache = new Collection();
  m.roles = {
    cache,
    add: async (list) => { for (const r of list) { m.adds.push(r.id); cache.set(r.id, r); } return m; },
    remove: async (list) => { for (const r of list) { m.removes.push(r.id); cache.delete(r.id); } return m; },
  };
  return m;
}
const setup = (guild, keys, extra = {}) => {
  const c = store.guild(guild.id).deals;
  Object.assign(c, { mode: 'self-select' });
  Object.assign(c.selfSelect, { sources: [...keys], ...extra });
  return c;
};
const flags = (ow) => ({ allow: ow.allow.toArray().sort().join(','), deny: ow.deny.toArray().sort().join(',') });

// ---------- fetch-Attrappe für den Feed ----------
const realFetch = globalThis.fetch;
let giveaways = [], specials = [], shopDeals = [];
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
function fakeFetch(url) {
  const u = String(url);
  if (u.includes('/api/featuredcategories')) return json({ specials: { id: 'cat_specials', items: specials }, status: 1 });
  if (u.includes('gamerpower.com/api/giveaways')) return json(giveaways);
  if (u.includes('cheapshark.com/api/1.0/stores')) return json([{ storeID: '7', storeName: 'GOG' }, { storeID: '11', storeName: 'Humble Store' }]);
  if (u.includes('cheapshark.com/api/1.0/games?ids=')) return json({});
  if (u.includes('cheapshark.com/api/1.0/deals')) return json(shopDeals);
  return json({});
}
const resetFeed = () => { giveaways = []; specials = []; shopDeals = []; httpLib.clearCache(); cs._lowCache.clear(); dealfeed._lastPing.clear(); };
const giveaway = (id, platforms, o = {}) => ({
  id, title: `Free ${id}`, status: 'Active', type: 'Game', platforms, worth: '$9.99', image: 'https://cdn.example/g.jpg', thumbnail: '',
  description: 'desc', instructions: '', open_giveaway_url: `https://www.gamerpower.com/open/${id}`, gamerpower_url: '', end_date: 'N/A', published_date: '2026-12-10 10:00:00', ...o,
});
const special = (id, o = {}) => ({ id, type: 0, name: `Sale ${id}`, discounted: true, discount_percent: 80, original_price: 2999, final_price: 599, currency: 'EUR', discount_expiration: Math.floor(Date.now() / 1000) + 86400, header_image: `https://cdn.example/h${id}.jpg`, ...o });
const shopDeal = (gameID, storeID, o = {}) => ({ gameID, dealID: `d${gameID}`, storeID, title: `Shop ${gameID}`, salePrice: '4.99', normalPrice: '19.99', savings: '75', steamRatingPercent: '90', steamAppID: '', thumb: 'https://cdn.example/t.jpg', ...o });

// ---------------- Quellen ----------------
section('Quellen-Zuordnung');
test('jede Gratis-Plattform und jeder Rabatt-Shop gehört zu genau einer Quelle', () => {
  for (const p of Object.keys(gp.PLATFORMS)) assert.equal(sources.sourcesOfPlatforms([p]).length, 1, p);
  for (const s of Object.keys(cs.STORES)) assert.equal(sources.sourcesOfStore(s).length, 1, s);
  assert.ok(sources.SOURCE_KEYS.length <= 25, 'passt in ein Auswahlmenü / in Befehls-Auswahlen');
  for (const k of sources.SOURCE_KEYS) assert.ok(sources.SOURCES[k].free.length + sources.SOURCES[k].stores.length > 0, k);
});
test('Beispiele: Steam (inkl. Free Weekend), Blizzard → battlenet, mehrere Plattformen, Shop-IDs', () => {
  assert.equal(sources.sourcesOfPlatforms(['steam-weekend'])[0], 'steam');
  assert.equal(sources.sourcesOfStore('blizzard')[0], 'battlenet');
  assert.equal(sources.sourcesOfPlatforms(['steam', 'gog', 'pc']).join(','), 'steam,gog,pc');
  assert.equal(sources.storeKeyById('1'), 'steam');
  assert.equal(sources.storeKeyById('7'), 'gog');
  assert.equal(sources.storeKeyById('999'), null);
  assert.equal(sources.freePlatformsFor(['steam', 'humble', '__proto__']).join(','), 'steam,steam-weekend');
  assert.equal(sources.storesFor(['steam', 'humble', 'itchio']).join(','), 'steam,humble');
  assert.equal(sources.label('drm-free', 'de'), 'DRM-frei');
  assert.equal(sources.channelName('steam'), '🎮│steam');
  assert.equal(sources.isSource('constructor'), false);
});
test('Standard: bestehende Server bleiben im Modus „general“', () => {
  const c = store.guild(ID()).deals;
  assert.equal(c.mode, 'general');
  assert.equal(c.selfSelect.sources.length, 0);
  assert.equal(c.selfSelect.pingOnPost, false);
});
test('Erweiterung angemeldet: customId „dealpick“ gehört zum Modul deals', () => {
  assert.equal(features.mappings().components.dealpick, 'deals');
});

// ---------------- Dashboard-Schema ----------------
section('Dashboard-Schema');
test('mode + selfSelect: gültige Werte, Laufzeit-Kennungen aus der Anfrage werden verworfen', () => {
  const vctx = { channels: new Map(), roles: new Set() };
  const r = validateSection('deals', { mode: 'self-select', selfSelect: { sources: ['steam', 'gog'], categoryName: ' ', allRole: true, pingOnPost: false, channels: { steam: '1' }, roles: { steam: '2' }, categoryId: '3', allRoleId: '4', panel: {} } }, vctx);
  assert.equal(r.ok, true, JSON.stringify(r.errors));
  assert.equal(Object.keys(r.changes.selfSelect).sort().join(','), 'allRole,categoryName,pingOnPost,sources');
  assert.equal(r.changes.selfSelect.categoryName, null);
  const cfg = store.guild(ID());
  cfg.deals.selfSelect.channels = { steam: '555' };
  applyChanges(cfg, 'deals', r.changes);
  assert.equal(cfg.deals.selfSelect.channels.steam, '555', 'Kennungen bleiben, wie der Bot sie gespeichert hat');
  assert.equal(cfg.deals.selfSelect.sources.join(','), 'steam,gog');
  assert.equal(validateSection('deals', { mode: 'chaos' }, vctx).ok, false);
  assert.equal(validateSection('deals', { selfSelect: { sources: ['nope'] } }, vctx).ok, false);
  assert.equal(validateSection('deals', { selfSelect: { evil: 1 } }, vctx).ok, false);
});

// ---------------- sync ----------------
section('Kanäle und Rollen anlegen (sync)');
test('legt Kategorie, je Quelle Rolle + Kanal an – Rollen ohne Rechte, richtige Freigaben', async () => {
  const guild = fakeGuild();
  setup(guild, ['steam', 'gog'], { allRole: true });
  const r = await dealpick.sync(guild);
  assert.equal(r.problems.length, 0, JSON.stringify(r.problems));
  assert.equal(r.category, 'created');
  assert.equal(r.createdChannels.join(','), 'steam,gog');
  assert.equal(r.createdRoles.join(','), 'steam,gog,*');
  const ss = store.guild(guild.id).deals.selfSelect;
  for (const id of [...Object.values(ss.roles), ss.allRoleId]) {
    const role = guild.roles.cache.get(id);
    assert.equal(role.permissions.bitfield, 0n, 'keine Rechte');
    assert.equal(rolepolicy.isDangerous(role), false);
    assert.equal(role.createOpts.mentionable, false);
    assert.equal('position' in role.createOpts, false, 'keine Position → unter dem Bot');
    assert.equal(rolepolicy.grantable(role), true);
  }
  assert.equal(guild.roles.cache.get(ss.roles.steam).name, 'Steam Deals');
  const cat = guild.channels.cache.get(ss.categoryId);
  assert.equal(cat.type, ChannelType.GuildCategory);
  assert.equal(cat.name, 'Deals');
  const ch = guild.channels.cache.get(ss.channels.steam);
  assert.equal(ch.name, '🎮│steam');
  assert.equal(ch.parentId, cat.id);
  const ev = flags(ch.permissionOverwrites.cache.get(guild.id));
  assert.ok(ev.deny.includes('ViewChannel') && ev.deny.includes('SendMessages'), ev.deny);
  assert.equal(ev.allow, '');
  const rd = flags(ch.permissionOverwrites.cache.get(ss.roles.steam));
  assert.equal(rd.allow, 'ReadMessageHistory,ViewChannel');
  assert.equal(rd.deny, '');
  assert.equal(flags(ch.permissionOverwrites.cache.get(ss.allRoleId)).allow, 'ReadMessageHistory,ViewChannel');
  assert.equal(ch.permissionOverwrites.cache.has(ss.roles.gog), false, 'gog-Rolle sieht den Steam-Kanal nicht');
  const bot = flags(ch.permissionOverwrites.cache.get(guild.members.me.id)).allow;
  for (const p of ['ViewChannel', 'SendMessages', 'EmbedLinks', 'AttachFiles', 'ReadMessageHistory', 'ManageMessages']) assert.ok(bot.includes(p), p);
});
test('zweiter Lauf legt nichts doppelt an; fehlende Freigabe einer neuen Alle-Rolle wird ergänzt', async () => {
  const guild = fakeGuild();
  setup(guild, ['steam']);
  await dealpick.sync(guild);
  const before = { ...guild.calls };
  const again = await dealpick.sync(guild);
  assert.equal(again.createdChannels.length + again.createdRoles.length, 0);
  assert.equal(again.category, 'reused');
  assert.equal(guild.calls.roleCreate, before.roleCreate);
  assert.equal(guild.calls.channelCreate, before.channelCreate);
  store.guild(guild.id).deals.selfSelect.allRole = true;
  const third = await dealpick.sync(guild);
  assert.equal(third.createdRoles.join(','), '*');
  assert.equal(third.fixed, 1);
  const ss = store.guild(guild.id).deals.selfSelect;
  assert.ok(guild.channels.cache.get(ss.channels.steam).permissionOverwrites.cache.has(ss.allRoleId));
});
test('vorhandene (gespeicherte) Kanäle/Rollen werden wiederverwendet; gefährliche Rolle wird gemeldet, nicht freigegeben', async () => {
  const guild = fakeGuild();
  const role = guild.mkRole(ID(), 'Mods', { perms: [F.BanMembers] });
  const ch = guild.mkChannel({ name: 'steam-alt', type: ChannelType.GuildText });
  setup(guild, ['steam'], { roles: { steam: role.id }, channels: { steam: ch.id } });
  const r = await dealpick.sync(guild);
  assert.equal(r.createdChannels.length + r.createdRoles.length, 0);
  assert.equal(r.problems[0].code, 'roleUnusable');
  assert.equal(ch.permissionOverwrites.cache.has(role.id), false, 'gefährliche Rolle bekommt keine Freigabe');
});
test('ohne Bot-Rechte oder ohne Quellen: Fehler, nichts angelegt', async () => {
  const g1 = fakeGuild({ botPerms: [F.ManageChannels] });
  setup(g1, ['steam']);
  await assert.rejects(dealpick.sync(g1), (e) => e.code === 'botManageRoles');
  const g2 = fakeGuild();
  setup(g2, []);
  await assert.rejects(dealpick.sync(g2), (e) => e.code === 'noSources');
  assert.equal(g1.calls.channelCreate + g2.calls.channelCreate + g1.calls.roleCreate + g2.calls.roleCreate, 0);
});
test('Ohne ManageMessages beim Bot: Kanal-Freigabe enthält das Recht nicht (Discord würde ablehnen)', async () => {
  const guild = fakeGuild({ botPerms: [F.ManageChannels, F.ManageRoles, F.ViewChannel, F.SendMessages, F.EmbedLinks, F.ReadMessageHistory] });
  setup(guild, ['gog']);
  await dealpick.sync(guild);
  const ss = store.guild(guild.id).deals.selfSelect;
  const bot = flags(guild.channels.cache.get(ss.channels.gog).permissionOverwrites.cache.get(guild.members.me.id)).allow;
  assert.ok(!bot.includes('ManageMessages') && !bot.includes('AttachFiles'), bot);
});

// ---------------- Aufräumen ----------------
section('Aufräumen (cleanup)');
test('Abwählen löscht nie automatisch – auch nicht beim nächsten sync', async () => {
  const guild = fakeGuild();
  setup(guild, ['steam', 'gog']);
  await dealpick.sync(guild);
  store.guild(guild.id).deals.selfSelect.sources = ['steam'];
  await dealpick.sync(guild);
  assert.equal(guild.calls.deletes, 0);
  const plan = dealpick.cleanupPlan(guild);
  assert.equal(plan.channels.map((c) => c.key).join(','), 'gog');
  assert.equal(plan.roles.map((r) => r.key).join(','), 'gog');
});
test('Aufräumen braucht eigenes „Kanäle verwalten“ + „Rollen verwalten“ (Knopf prüft erneut)', async () => {
  const guild = fakeGuild();
  setup(guild, ['steam', 'gog']);
  await dealpick.sync(guild);
  store.guild(guild.id).deals.selfSelect.sources = ['steam'];
  const weak = fakeMember(guild, [F.ManageGuild, F.ManageChannels]);
  assert.ok(dealpick.actorProblem(weak, 'en'));
  assert.equal(dealpick.actorProblem(fakeMember(guild, [F.ManageGuild, F.ManageChannels, F.ManageRoles]), 'en'), null);
  assert.equal(dealpick.actorProblem(fakeMember(guild, [], { owner: true }), 'en'), null);
  const replies = [];
  const i = { guild, member: weak, user: weak.user, locale: 'en', customId: 'dealpick:cleanup', deferred: false, replied: false,
    reply: async (p) => { replies.push(p); }, editReply: async (p) => { replies.push(p); }, deferUpdate: async () => { i.deferred = true; },
    isButton: () => true, isModalSubmit: () => false };
  await dealpick.buttons.dealpick(i, ['cleanup']);
  assert.equal(guild.calls.deletes, 0);
  assert.ok(String(replies[0].content).startsWith('❌'));
  const ok = { ...i, member: fakeMember(guild, [F.ManageGuild, F.ManageChannels, F.ManageRoles]), deferred: false };
  ok.deferUpdate = async () => { ok.deferred = true; };
  ok.editReply = async (p) => { replies.push(p); };
  await dealpick.buttons.dealpick(ok, ['cleanup']);
  assert.equal(guild.calls.deletes, 2, 'gog-Kanal + gog-Rolle');
  const ss = store.guild(guild.id).deals.selfSelect;
  assert.equal(Object.keys(ss.channels).join(','), 'steam');
  assert.equal(Object.keys(ss.roles).join(','), 'steam');
  assert.ok(guild.channels.cache.has(ss.channels.steam), 'gewählte Quelle bleibt');
  assert.equal(dealpick.cleanupPlan(guild).empty, true);
});
test('Aufräumen löscht keine verwalteten oder zu hohen Rollen', async () => {
  const guild = fakeGuild();
  const high = guild.mkRole(ID(), 'Hoch', { extra: { editable: false } });
  setup(guild, [], { roles: { gog: high.id } });
  const r = await dealpick.cleanup(guild);
  assert.equal(r.roles, 0);
  assert.equal(r.failed, 1);
  assert.ok(guild.roles.cache.has(high.id));
});

// ---------------- Auswahl-Panel ----------------
section('Auswahl-Panel');
test('Panel: Menü mit gewählten Quellen (min 0, max N), Alle/Keine; Aktualisieren statt neu posten', async () => {
  const guild = fakeGuild();
  store.guild(guild.id).general.language = 'de';
  setup(guild, ['steam', 'gog', 'humble']);
  await assert.rejects(dealpick.postPanel(guild, guild.mkChannel({ name: 'x', type: ChannelType.GuildText })), (e) => e.code === 'noRoles');
  await dealpick.sync(guild);
  const panelCh = guild.mkChannel({ name: 'rollen', type: ChannelType.GuildText });
  const r = await dealpick.postPanel(guild, panelCh);
  assert.equal(r.updated, false);
  const p = panelCh.sent[0].payload;
  const menu = p.components[0].toJSON().components[0];
  assert.equal(menu.custom_id, 'dealpick:select');
  assert.equal(menu.min_values, 0);
  assert.equal(menu.max_values, 3);
  assert.equal(menu.options.map((o) => o.value).join(','), 'steam,gog,humble');
  assert.equal(p.components[1].toJSON().components.map((b) => b.custom_id).join(','), 'dealpick:all,dealpick:none');
  assert.equal(p.embeds[0].toJSON().title, '🎮 Wähle deine Deal-Quellen', 'Server-Sprache');
  const again = await dealpick.postPanel(guild, panelCh);
  assert.equal(again.updated, true);
  assert.equal(panelCh.sent.length, 1);
  const other = guild.mkChannel({ name: 'neu', type: ChannelType.GuildText });
  await dealpick.postPanel(guild, other);
  assert.equal(panelCh.sent[0].deleted, true, 'altes eigenes Panel entfernt');
  assert.equal(store.guild(guild.id).deals.selfSelect.panel.channelId, other.id);
});
test('Auswahl vergibt/nimmt nur verwaltete Rollen, fremde Werte werden ignoriert', async () => {
  const guild = fakeGuild();
  setup(guild, ['steam', 'gog'], { allRole: true });
  await dealpick.sync(guild);
  const ss = store.guild(guild.id).deals.selfSelect;
  const foreign = guild.mkRole(ID(), 'VIP');
  const m = fakeMember(guild);
  m.roles.cache.set(foreign.id, foreign);
  let r = await dealpick.applyPick(m, 'select', ['steam', foreign.id, '__proto__', 'humble']);
  assert.equal(r.added.join(','), ss.roles.steam);
  assert.equal(r.visible.join(','), ss.channels.steam);
  r = await dealpick.applyPick(m, 'select', ['gog']);
  assert.equal(r.added.join(','), ss.roles.gog);
  assert.equal(r.removed.join(','), ss.roles.steam);
  r = await dealpick.applyPick(m, 'all');
  assert.equal(r.added.join(','), ss.allRoleId, '„Alle“ über die Alle-Rolle');
  assert.equal(r.visible.length, 2);
  r = await dealpick.applyPick(m, 'none');
  assert.equal(r.removed.sort().join(','), [ss.roles.gog, ss.allRoleId].sort().join(','));
  assert.ok(m.roles.cache.has(foreign.id), 'fremde Rolle bleibt');
  assert.ok(!m.adds.includes(foreign.id) && !m.removes.includes(foreign.id));
});
test('grantable vor jeder Vergabe und Wegnahme: gefährlich gewordene Rolle wird übersprungen', async () => {
  const guild = fakeGuild();
  setup(guild, ['steam']);
  await dealpick.sync(guild);
  const role = guild.roles.cache.get(store.guild(guild.id).deals.selfSelect.roles.steam);
  role.permissions = bits(F.Administrator);
  const m = fakeMember(guild);
  const r = await dealpick.applyPick(m, 'select', ['steam']);
  assert.equal(r.added.length, 0);
  assert.equal(r.skipped.length, 1);
  m.roles.cache.set(role.id, role);
  const r2 = await dealpick.applyPick(m, 'none');
  assert.equal(r2.removed.length, 0, 'auch keine Wegnahme');
});
test('Knopf/Menü: Antwort privat in Nutzersprache, im Modus „general“ abgelehnt, Bremse', async () => {
  const guild = fakeGuild();
  setup(guild, ['steam']);
  await dealpick.sync(guild);
  const m = fakeMember(guild);
  const out = [];
  const mk = () => ({ guild, member: m, user: m.user, locale: 'de', values: ['steam'], deferred: false, replied: false,
    reply: async (p) => { out.push(p); }, deferReply: async function () { this.deferred = true; }, editReply: async (p) => { out.push(p); } });
  await dealpick.buttons.dealpick(mk(), ['select']);
  assert.ok(out[0].embeds[0].toJSON().description.startsWith('✅ Du siehst jetzt:'));
  await dealpick.buttons.dealpick(mk(), ['select']);
  assert.ok(String(out[1].content).includes('langsamer'), 'Bremse');
  dealpick._cooldown.clear();
  store.guild(guild.id).deals.mode = 'general';
  await dealpick.buttons.dealpick(mk(), ['none']);
  assert.ok(String(out[2].content).startsWith('❌'));
  assert.equal(m.removes.length, 0);
});

// ---------------- Feed ----------------
section('Feed im Modus „self-select“');
test('Aktion für Steam + GOG geht in beide Kanäle, zählt einmal; Rabatte nach Shop; zweiter Lauf nichts', async () => {
  resetFeed();
  const guild = fakeGuild();
  store.guild(guild.id).general.region = 'de';
  const cfg = setup(guild, ['steam', 'gog', 'humble']);
  Object.assign(cfg, { minDiscount: 50, maxPrice: 60, minRating: 0, includeLoot: false, maxPostsPerRun: 6, freeChannelId: null, dealsChannelId: null });
  await dealpick.sync(guild);
  const ss = cfg.selfSelect;
  giveaways = [giveaway(1, 'PC, Steam, GOG'), giveaway(2, 'PlayStation 4')];
  specials = [special(77)];
  shopDeals = [shopDeal('10', '7'), shopDeal('11', '11'), shopDeal('12', '3')];
  const r = await dealfeed.runForGuild(guild);
  assert.equal(r.errors.length, 0, r.errors.join('; '));
  assert.equal(r.free, 1);
  assert.equal(r.deals, 3, 'Steam-Angebot, GOG-Deal, Humble-Deal (GMG nicht gewählt)');
  const titles = (key) => guild.channels.cache.get(ss.channels[key]).sent.map((m) => m.payload.embeds[0].toJSON().title).join('|');
  assert.equal(titles('steam'), 'Free 1|Sale 77');
  assert.equal(titles('gog'), 'Free 1|Shop 10');
  assert.equal(titles('humble'), 'Shop 11');
  const steamPost = guild.channels.cache.get(ss.channels.steam).sent[0].payload;
  assert.equal(steamPost.content, undefined, 'ohne pingOnPost kein Ping');
  assert.equal(steamPost.allowedMentions.parse.length, 0);
  const again = await dealfeed.runForGuild(guild);
  assert.equal(again.free + again.deals, 0);
});
test('pingOnPost: Quellen-Rolle einmal je Durchlauf; Kanal ohne Bot-Schreibrecht wird übersprungen', async () => {
  resetFeed();
  const guild = fakeGuild();
  const cfg = setup(guild, ['steam', 'gog'], { pingOnPost: true });
  Object.assign(cfg, { minDiscount: 50, maxPrice: 60, minRating: 0, includeLoot: false });
  await dealpick.sync(guild);
  const ss = cfg.selfSelect;
  guild.channels.cache.get(ss.channels.gog).permissionsFor = () => bits(F.ViewChannel);   // Bot darf dort nicht schreiben
  giveaways = [giveaway(5, 'Steam, GOG'), giveaway(6, 'Steam')];
  const r = await dealfeed.runForGuild(guild);
  assert.equal(r.free, 2);
  const sent = guild.channels.cache.get(ss.channels.steam).sent;
  assert.equal(sent[0].payload.content, `<@&${ss.roles.steam}>`);
  assert.equal(sent[0].payload.allowedMentions.roles.join(','), ss.roles.steam);
  assert.equal(sent[1].payload.content, undefined, 'zweiter Post ohne Ping');
  assert.equal(guild.channels.cache.get(ss.channels.gog).sent.length, 0);
});
test('Sendefehler in einem Kanal: anderer Kanal bekommt den Post trotzdem, Aktion gilt als gepostet', async () => {
  resetFeed();
  const guild = fakeGuild();
  const cfg = setup(guild, ['steam', 'gog']);
  Object.assign(cfg, { includeLoot: false, dealStores: [] });
  await dealpick.sync(guild);
  guild.channels.cache.get(cfg.selfSelect.channels.steam).send = async () => { throw new Error('Missing Access'); };
  giveaways = [giveaway(8, 'Steam, GOG')];
  const r = await dealfeed.runForGuild(guild);
  assert.equal(r.free, 1);
  assert.equal(r.errors.length, 1);
  assert.equal(guild.channels.cache.get(cfg.selfSelect.channels.gog).sent.length, 1);
});
test('Modus „general“ unverändert: Gratis-Kanal wie bisher, Quellen-Kanäle bleiben leer', async () => {
  resetFeed();
  const guild = fakeGuild();
  const cfg = setup(guild, ['steam']);
  await dealpick.sync(guild);
  const free = guild.mkChannel({ name: 'gratis', type: ChannelType.GuildText });
  Object.assign(cfg, { mode: 'general', freeChannelId: free.id, dealsChannelId: null, freePlatforms: ['steam'], includeLoot: false, pingRole: null, platformRoles: {} });
  giveaways = [giveaway(9, 'Steam')];
  const r = await dealfeed.runForGuild(guild);
  assert.equal(r.free, 1);
  assert.equal(free.sent.length, 1);
  assert.equal(guild.channels.cache.get(cfg.selfSelect.channels.steam).sent.length, 0);
  assert.equal(dealfeed.hasTargets(cfg), true);
  cfg.freeChannelId = null;
  assert.equal(dealfeed.hasTargets(cfg), false);
  cfg.mode = 'self-select';
  assert.equal(dealfeed.hasTargets(cfg), true);
});

// ---------------- Dashboard-Routen ----------------
section('Dashboard-Routen');
test('sync/cleanup brauchen eigene Rechte, cleanup eine Bestätigung, panel eigenes Schreibrecht', async () => {
  const dashboard = require('../src/dashboard/server');
  const find = (m, pth) => dashboard._routes.find((r) => r.method === m && r.re.source.includes(pth)).handler;
  const guild = fakeGuild();
  setup(guild, ['steam']);
  const weak = fakeMember(guild, [F.ManageGuild]);
  weak.permissionsIn = () => bits(F.ManageGuild);
  const ctx = (member, body = null) => ({ guild, member, body, lang: 'en', params: { gid: guild.id }, p: { kind: 'user', actorId: member?.id ?? null, name: 'x' }, access: null });
  await assert.rejects(find('POST', 'deals\\/self\\/sync')(ctx(weak)), (e) => e.status === 403);
  await assert.rejects(find('POST', 'deals\\/self\\/cleanup')(ctx(weak, { confirm: true })), (e) => e.status === 403);
  const strong = fakeMember(guild, [F.ManageGuild, F.ManageChannels, F.ManageRoles]);
  strong.permissionsIn = () => bits(F.ManageGuild);
  await assert.rejects(find('POST', 'deals\\/self\\/cleanup')(ctx(strong, {})), (e) => e.status === 400);
  assert.equal(guild.calls.roleCreate, 0);
  const ch = guild.mkChannel({ name: 'panel', type: ChannelType.GuildText });
  await assert.rejects(find('POST', 'deals\\/self\\/panel')(ctx(strong, { channelId: ch.id })), (e) => e.status === 403);
});
test('Einstellung pingOnPost einschalten braucht „Alle Rollen erwähnen“', () => {
  const dashboard = require('../src/dashboard/server');
  const guild = fakeGuild();
  const cfg = store.guild(guild.id);
  const pe = (member) => dashboard._test.policyErrors({ guild, member, lang: 'en' }, 'deals', { selfSelect: { pingOnPost: true } }, cfg);
  assert.ok(pe(fakeMember(guild, [F.ManageGuild])).selfSelect);
  assert.equal(Object.keys(pe(fakeMember(guild, [F.ManageGuild, F.MentionEveryone]))).length, 0);
  assert.equal(Object.keys(pe(null)).length, 0, 'Besitzer-Schlüssel');
});

(async () => {
  globalThis.fetch = fakeFetch;
  httpLib._setRetryDelay(0);
  for (const [name, fn] of queue) {
    if (!fn) { console.log(name); continue; }
    try { await fn(); passed++; console.log('  ✓', name); } catch (err) { failed++; console.log('  ✗', name, '\n    ', String(err.stack || err.message).split('\n').slice(0, 8).join('\n     ')); }
  }
  globalThis.fetch = realFetch;
  store.flush?.();
  fs.rmSync(process.env.DATA_DIR, { recursive: true, force: true });
  console.log(`\n${passed} bestanden, ${failed} fehlgeschlagen`);
  process.exit(failed ? 1 : 0);
})();
