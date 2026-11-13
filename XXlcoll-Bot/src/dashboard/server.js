// Web-Dashboard: kleiner HTTP-Server im Bot-Prozess (nur node:http, keine Zusatzpakete).
// Anmeldung: mit Discord (OAuth2) – jeder sieht nur Server, auf denen er „Server verwalten“ darf –
// oder mit dem Besitzer-Schlüssel (data/dashboard.key) für alle Server.
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { ChannelType, PermissionFlagsBits, version: djsVersion } = require('discord.js');
const store = require('../lib/store');
const { modlog } = require('../lib/log');
const { ACTION_LABEL } = require('../lib/punish');
const { missingPermissions } = require('../lib/permissions');
const { parseDuration, embed, COLORS } = require('../lib/util');
const { PLATFORMS } = require('../lib/deals/gamerpower');
const { STORES } = require('../lib/deals/cheapshark');
const honeypot = require('../modules/honeypot');
const dealfeed = require('../modules/dealfeed');
const giveaways = require('../modules/giveaways');
const stats = require('../modules/stats');
const leveling = require('../modules/leveling');
const reactionroles = require('../modules/reactionroles');
const socials = require('../modules/socials');
const socialProviders = require('../lib/socials/providers');
const counters = require('../modules/counters');
const scheduler = require('../modules/scheduler');
const { TZ } = require('../lib/time');
const { validateSection, applyChanges } = require('./schema');
const auth = require('./auth');
const dash = require('./key');

const PAGE = path.join(__dirname, 'index.html');
const MAX_BODY = 64 * 1024;
const SECTION_LABEL = {
  general: 'Logs', honeypot: 'Honeypot', automod: 'Automod', welcome: 'Begrüßung', deals: 'Deal-Feed', tickets: 'Tickets',
  verify: 'Verifizierung', moderation: 'Moderation', leveling: 'Level-System', autoresponder: 'Auto-Antworten', tags: 'Tags',
  starboard: 'Starboard', scheduled: 'Geplante Nachrichten', socials: 'Social Media',
};

class HttpError extends Error {
  constructor(status, message, extra) { super(message); this.status = status; this.extra = extra; }
}

let server = null;
let client = null;
let keyHash = null;
const failedAuth = new Map(); // ip → { n, until }
const accessCache = new Map(); // userId:guildId → { ok, at }

// ---------- Hilfen ----------

const sha = (s) => crypto.createHash('sha256').update(s).digest();
const avatarUrl = (u) => (u.avatar ? `https://cdn.discordapp.com/avatars/${u.id}/${u.avatar}.png?size=64` : `https://cdn.discordapp.com/embed/avatars/${Number((BigInt(u.id) >> 22n) % 6n)}.png`);

function allowedHosts() {
  const p = dash.port();
  const hosts = [`localhost:${p}`, `127.0.0.1:${p}`, `[::1]:${p}`];
  if (process.env.DASHBOARD_URL) { try { hosts.push(new URL(process.env.DASHBOARD_URL).host.toLowerCase()); } catch { /* ungültig */ } }
  return hosts;
}

/** Schutz gegen DNS-Rebinding: nur bekannte Hostnamen (bei LAN-Betrieb ohne DASHBOARD_URL abgeschaltet). */
function checkHost(req) {
  const local = ['127.0.0.1', 'localhost', '::1'].includes(dash.host());
  if (!local && !process.env.DASHBOARD_URL) return;
  if (!allowedHosts().includes((req.headers.host ?? '').toLowerCase())) throw new HttpError(421, 'Unerwarteter Host.');
}

/** Wer fragt? Besitzer-Schlüssel (Bearer) oder Discord-Sitzung (Cookie). */
function principal(req) {
  const ip = req.socket.remoteAddress ?? '?';
  const m = /^Bearer (.+)$/.exec(req.headers.authorization ?? '');
  if (m) {
    const f = failedAuth.get(ip);
    if (f && f.n >= 10 && f.until > Date.now()) throw new HttpError(429, 'Zu viele Fehlversuche – bitte 10 Minuten warten.');
    if (crypto.timingSafeEqual(sha(m[1]), keyHash)) { failedAuth.delete(ip); return { kind: 'key', actor: 'Dashboard (Besitzer)' }; }
    failedAuth.set(ip, { n: (f && f.until > Date.now() ? f.n : 0) + 1, until: Date.now() + 10 * 60000 });
    throw new HttpError(401, 'Zugangsschlüssel ist falsch.');
  }
  const s = auth.session(req);
  if (s) return { kind: 'user', session: s, actor: `${s.user.globalName ?? s.user.username} (Dashboard)` };
  throw new HttpError(401, 'Nicht angemeldet.');
}

/** Gegen CSRF: Änderungen mit Cookie-Sitzung brauchen unseren Header und dieselbe Herkunft. */
function checkCsrf(req, p) {
  if (p.kind !== 'user' || req.method === 'GET') return;
  if (req.headers['x-xxl-dashboard'] !== '1') throw new HttpError(403, 'Anfrage abgelehnt (CSRF-Schutz).');
  const origin = req.headers.origin;
  if (origin) {
    let host = '';
    try { host = new URL(origin).host.toLowerCase(); } catch { /* ungültig */ }
    if (!allowedHosts().includes(host) && host !== (req.headers.host ?? '').toLowerCase()) throw new HttpError(403, 'Fremde Herkunft abgelehnt.');
  }
}

async function guildFor(p, gid) {
  const guild = client.guilds.cache.get(gid);
  if (!guild) throw new HttpError(404, 'Der Bot ist nicht auf diesem Server.');
  if (p.kind === 'key') return guild;
  const uid = p.session.userId;
  if (guild.ownerId === uid) return guild;
  const key = `${uid}:${gid}`;
  const c = accessCache.get(key);
  let ok = c && Date.now() - c.at < 60000 ? c.ok : null;
  if (ok === null) {
    const member = await guild.members.fetch(uid).catch(() => null);
    ok = Boolean(member?.permissions.has(PermissionFlagsBits.ManageGuild));
    accessCache.set(key, { ok, at: Date.now() });
  }
  if (!ok) throw new HttpError(403, 'Dafür brauchst du auf diesem Server das Recht „Server verwalten“.');
  return guild;
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    if (req.method === 'GET' || req.method === 'HEAD') return resolve(null);
    if (!/^application\/json\b/i.test(req.headers['content-type'] ?? '')) {
      if (!Number(req.headers['content-length'] ?? 0)) return resolve(null);
      return reject(new HttpError(415, 'Erwarte JSON.'));
    }
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > MAX_BODY) { reject(new HttpError(413, 'Anfrage zu groß.')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => {
      if (!chunks.length) return resolve(null);
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); } catch { reject(new HttpError(400, 'Ungültiges JSON.')); }
    });
    req.on('error', reject);
  });
}

const BASE_HEADERS = { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'X-Frame-Options': 'DENY' };
function send(res, status, data, headers = {}) {
  const raw = typeof data === 'string' || Buffer.isBuffer(data);
  res.writeHead(status, { 'Content-Type': raw ? 'text/plain; charset=utf-8' : 'application/json; charset=utf-8', ...BASE_HEADERS, ...headers });
  res.end(raw ? data : JSON.stringify(data));
}

/** Liefert index.html mit einer CSP, die genau die eingebetteten Skripte/Styles per Hash erlaubt. */
function servePage(res) {
  const html = fs.readFileSync(PAGE, 'utf8');
  const hashes = (tag) => [...html.matchAll(new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`, 'g'))]
    .map((m) => `'sha256-${crypto.createHash('sha256').update(m[1]).digest('base64')}'`).join(' ');
  const csp = [
    "default-src 'none'", `script-src ${hashes('script')}`, `style-src ${hashes('style')}`,
    "img-src 'self' data: https://cdn.discordapp.com https://i.ytimg.com", "connect-src 'self'",
    "base-uri 'none'", "form-action 'none'", "frame-ancestors 'none'",
  ].join('; ');
  send(res, 200, html, { 'Content-Type': 'text/html; charset=utf-8', 'Content-Security-Policy': csp });
}

const TEXT_TYPES = new Set([ChannelType.GuildText, ChannelType.GuildAnnouncement]);
function channelKind(ch) {
  if (TEXT_TYPES.has(ch.type)) return 'text';
  if (ch.type === ChannelType.GuildCategory) return 'category';
  if (ch.type === ChannelType.GuildVoice || ch.type === ChannelType.GuildStageVoice) return 'voice';
  if (ch.type === ChannelType.GuildForum) return 'forum';
  return 'other';
}

function validationContext(guild) {
  return {
    channels: new Map(guild.channels.cache.filter((c) => !c.isThread()).map((c) => [c.id, channelKind(c)])),
    roles: new Set(guild.roles.cache.filter((r) => r.id !== guild.id).map((r) => r.id)),
  };
}

function listChannels(guild) {
  const me = guild.members.me;
  const all = [...guild.channels.cache.filter((c) => !c.isThread()).values()];
  const catPos = (id) => guild.channels.cache.get(id)?.rawPosition ?? 0;
  const key = (c) => (c.parentId ? [catPos(c.parentId) + 1, 1, c.rawPosition]
    : c.type === ChannelType.GuildCategory ? [c.rawPosition + 1, 0, 0] : [0, 0, c.rawPosition]);
  all.sort((a, b) => { const ka = key(a), kb = key(b); return ka[0] - kb[0] || ka[1] - kb[1] || ka[2] - kb[2]; });
  return all.map((c) => {
    const p = me ? c.permissionsFor(me) : null;
    return {
      id: c.id, name: c.name, kind: channelKind(c), parentId: c.parentId,
      canSend: Boolean(p?.has([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.EmbedLinks])),
    };
  });
}

function listRoles(guild) {
  return [...guild.roles.cache.filter((r) => r.id !== guild.id).values()]
    .sort((a, b) => b.position - a.position)
    .map((r) => ({ id: r.id, name: r.name, color: r.hexColor === '#000000' ? null : r.hexColor, managed: r.managed, editable: r.editable }));
}

function overviewStats(guild) {
  const cfg = store.guild(guild.id);
  const warns = Object.values(store.allWarnings(guild.id));
  const week = Date.now() - 7 * 86400000;
  const recent = store.events(guild.id).filter((e) => e.at >= week);
  const byKind = (k) => recent.filter((e) => e.kind === k).length;
  const s = stats.summary(guild.id, 7);
  return {
    honeypotCaught: cfg.honeypot.count,
    warnings: warns.reduce((n, l) => n + l.length, 0),
    warnedUsers: warns.filter((l) => l.length).length,
    openTickets: Object.keys(cfg.tickets.open).length,
    activeGiveaways: Object.values(store.giveaways).filter((g) => g.guildId === guild.id && !g.ended).length,
    postedDeals: store.postedCount(guild.id),
    leveled: Object.keys(store.levels(guild.id)).length,
    messages7d: s.totals.messages, joins7d: s.totals.joins, leaves7d: s.totals.leaves, active7d: s.totals.activeMembers,
    sparkline: s.series.map((d) => ({ day: d.day, n: d.messages })),
    week: { honeypot: byKind('honeypot'), automod: byKind('automod'), mod: byKind('mod'), member: byKind('member'), deals: byKind('deals') },
  };
}

function guildPayload(guild) {
  const cfg = store.guild(guild.id);
  const { open, ...ticketCfg } = cfg.tickets;
  return {
    guild: {
      id: guild.id, name: guild.name, icon: guild.iconURL({ size: 128 }), banner: guild.bannerURL({ size: 600 }),
      memberCount: guild.memberCount, ownerId: guild.ownerId, createdAt: guild.createdTimestamp,
      boosts: guild.premiumSubscriptionCount ?? 0, boostTier: guild.premiumTier,
    },
    bot: { missing: missingPermissions(guild.members.me), highestRole: guild.members.me?.roles.highest.name ?? null },
    config: {
      ...cfg, tickets: { ...ticketCfg, openCount: Object.keys(open).length },
      socials: { ...cfg.socials, feeds: cfg.socials.feeds.map(({ seen, ...f }) => f) },
    },
    channels: listChannels(guild),
    roles: listRoles(guild),
    emojis: guild.emojis.cache.map((e) => ({ id: e.id, name: e.name, animated: e.animated, url: e.imageURL({ size: 48 }), code: e.toString() })),
    stats: overviewStats(guild),
  };
}

async function textChannel(guild, id) {
  const ch = id && (guild.channels.cache.get(id) ?? await guild.channels.fetch(id).catch(() => null));
  if (!ch || !ch.isTextBased() || ch.isThread()) throw new HttpError(400, 'Bitte einen Textkanal wählen.');
  const p = ch.permissionsFor(guild.members.me);
  if (!p?.has([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.EmbedLinks])) {
    throw new HttpError(400, `Mir fehlen in #${ch.name} Rechte (Kanal sehen, Nachrichten senden, Links einbetten).`);
  }
  return ch;
}

async function resolveUser(id, guild) {
  const m = guild?.members.cache.get(id);
  if (m) return { id, tag: m.user.tag ?? m.user.username, name: m.displayName, avatar: m.displayAvatarURL({ size: 64 }) };
  const u = client.users.cache.get(id) ?? await client.users.fetch(id).catch(() => null);
  return u ? { id, tag: u.tag ?? u.username, name: u.globalName ?? u.username, avatar: u.displayAvatarURL({ size: 64 }) } : { id, tag: `Unbekannt (${id})`, name: 'Unbekannt', avatar: null };
}

/** Viele Mitglieder auf einmal holen (ein Gateway-Request statt vieler REST-Aufrufe). */
async function preloadMembers(guild, ids) {
  const missing = ids.filter((id) => !guild.members.cache.has(id)).slice(0, 100);
  if (missing.length) await guild.members.fetch({ user: missing }).catch(() => {});
}

const ev = (guild, ctx, title, fields = []) => store.addEvent(guild.id, { kind: 'dashboard', title, user: null, moderator: ctx.p.actor, reason: null, fields });
const invalid = (field, msg) => new HttpError(422, msg, { errors: { [field]: msg } });

// ---------- Routen ----------
// handler(ctx) mit ctx = { params, body, url, p (Anmeldung), guild (bei :gid, Zugriff bereits geprüft) }

const routes = [];
function route(method, pattern, handler, { public: isPublic = false } = {}) {
  const names = [];
  const re = new RegExp('^' + pattern.replace(/:(\w+)/g, (_, n) => { names.push(n); return '([^/]+)'; }) + '$');
  routes.push({ method, re, names, handler, isPublic });
}

route('GET', '/api/auth/config', () => ({
  oauth: auth.enabled(),
  bot: client?.isReady() ? { name: client.user.username, avatar: client.user.displayAvatarURL({ size: 128 }) } : null,
  redirectUri: auth.redirectUri(),
}), { public: true });

function meList(p) {
  if (p.kind === 'key') {
    return client.guilds.cache.map((g) => ({ id: g.id, name: g.name, icon: g.iconURL({ size: 128 }), botIn: true, memberCount: g.memberCount, owner: false }));
  }
  return p.session.guilds.filter(auth.oauthCanManage).map((g) => {
    const bg = client.guilds.cache.get(g.id);
    return {
      id: g.id, name: g.name, owner: g.owner,
      icon: g.icon ? `https://cdn.discordapp.com/icons/${g.id}/${g.icon}.png?size=128` : null,
      botIn: Boolean(bg), memberCount: bg?.memberCount ?? null, inviteUrl: bg ? null : auth.inviteUrl(g.id),
    };
  }).sort((a, b) => Number(b.botIn) - Number(a.botIn) || a.name.localeCompare(b.name, 'de'));
}

function mePayload(p) {
  const u = p.kind === 'user' ? p.session.user : null;
  return {
    auth: p.kind,
    user: u ? { id: u.id, name: u.globalName ?? u.username, username: u.username, avatar: avatarUrl(u) } : { id: null, name: 'Bot-Besitzer', username: 'Schlüssel-Zugang', avatar: client.user.displayAvatarURL({ size: 64 }) },
    guilds: meList(p),
    inviteUrl: auth.inviteUrl(),
    oauth: auth.enabled(),
  };
}

route('GET', '/api/me', ({ p }) => mePayload(p));
route('POST', '/api/me/refresh', async ({ p }) => {
  if (p.kind === 'user') await auth.refreshGuilds(p.session);
  for (const k of accessCache.keys()) if (p.kind === 'user' && k.startsWith(p.session.userId + ':')) accessCache.delete(k);
  return mePayload(p);
});

route('GET', '/api/status', () => ({
  bot: {
    tag: client.user.tag, id: client.user.id, avatar: client.user.displayAvatarURL({ size: 128 }),
    ping: client.ws.ping, uptime: client.uptime, guilds: client.guilds.cache.size,
  },
  meta: {
    platforms: Object.entries(PLATFORMS).map(([key, p]) => ({ key, label: p.label })),
    stores: Object.entries(STORES).map(([key, s]) => ({ key, label: s.label })),
    socialPlatforms: socialProviders.describe(),
    counterTypes: Object.entries(counters.TYPES).map(([key, t]) => ({ key, label: t.label, template: t.template })),
    actions: ACTION_LABEL,
    dealIntervalMin: Math.max(10, Number(process.env.DEAL_INTERVAL_MIN) || 30),
    timezone: TZ,
    node: process.version, discordjs: djsVersion, memoryMb: Math.round(process.memoryUsage().rss / 1048576),
  },
}));

route('GET', '/api/guilds/:gid', ({ guild }) => guildPayload(guild));

route('PUT', '/api/guilds/:gid/config/:section', async (ctx) => {
  const { guild, params: { section }, body } = ctx;
  const v = validateSection(section, body, validationContext(guild));
  if (!v.ok) throw new HttpError(422, 'Einige Werte sind ungültig.', { errors: v.errors });

  const cfg = store.guild(guild.id);
  const errors = {};
  const editable = (id) => guild.roles.cache.get(id)?.editable;
  const roleName = (id) => guild.roles.cache.get(id)?.name ?? id;
  if (section === 'welcome' && v.changes.autoroles) {
    const bad = v.changes.autoroles.filter((id) => !editable(id));
    if (bad.length) errors.autoroles = `Diese Rollen kann ich nicht vergeben (liegen über meiner Rolle oder sind verwaltet): ${bad.map(roleName).join(', ')}`;
  }
  if (section === 'verify' && v.changes.roleId && !editable(v.changes.roleId)) errors.roleId = 'Diese Rolle kann ich nicht vergeben – Bot-Rolle höher ziehen.';
  if (section === 'leveling') {
    const next = { ...cfg.leveling, ...v.changes };
    if (next.xpMax < next.xpMin) errors.xpMax = 'Maximum muss mindestens so groß wie das Minimum sein.';
    const bad = (v.changes.rewards ?? []).filter((r) => !editable(r.roleId));
    if (bad.length) errors.rewards = `Diese Rollen kann ich nicht vergeben: ${bad.map((r) => roleName(r.roleId)).join(', ')}`;
    if (next.announce === 'fixed' && !next.announceChannelId) errors.announceChannelId = 'Kanal für Level-Ups wählen.';
  }
  if (section === 'honeypot') {
    const next = { ...cfg.honeypot, ...v.changes };
    if (next.enabled && !next.channelId) errors.channelId = 'Zum Einschalten zuerst einen Kanal wählen oder anlegen.';
  }
  if (section === 'starboard') {
    const next = { ...cfg.starboard, ...v.changes };
    if (next.enabled && !next.channelId) errors.channelId = 'Starboard-Kanal wählen.';
  }
  if (section === 'scheduled') {
    for (const it of v.changes.items ?? []) {
      const ch = guild.channels.cache.get(it.channelId);
      if (!ch?.permissionsFor(guild.members.me)?.has([PermissionFlagsBits.SendMessages, PermissionFlagsBits.EmbedLinks])) { errors.items = `Mir fehlen in #${ch?.name ?? '?'} Schreibrechte.`; break; }
      if (!it.title && !it.text) { errors.items = 'Jede geplante Nachricht braucht Titel oder Text.'; break; }
    }
  }
  if (Object.keys(errors).length) throw new HttpError(422, 'Einige Werte sind ungültig.', { errors });

  const target = section === 'general' ? cfg : cfg[section];
  const changed = Object.keys(v.changes).filter((k) => JSON.stringify(target[k]) !== JSON.stringify(v.changes[k]));
  applyChanges(cfg, section, v.changes);
  store.save();
  if (changed.length) ev(guild, ctx, `⚙️ ${SECTION_LABEL[section]} im Dashboard geändert`, [['Felder', changed.join(', ')]]);
  return guildPayload(guild);
});

route('POST', '/api/guilds/:gid/honeypot/channel', async (ctx) => {
  const { guild, body } = ctx;
  const name = String(body?.name ?? 'honeypot').trim().toLowerCase().replace(/\s+/g, '-').slice(0, 90) || 'honeypot';
  if (!guild.members.me.permissions.has(PermissionFlagsBits.ManageChannels)) throw new HttpError(400, 'Mir fehlt das Recht „Kanäle verwalten“.');
  const ch = await honeypot.createChannel(guild, name);
  Object.assign(store.guild(guild.id).honeypot, { enabled: true, channelId: ch.id });
  store.save();
  ev(guild, ctx, `🍯 Honeypot-Kanal #${ch.name} angelegt`);
  return guildPayload(guild);
});

route('POST', '/api/guilds/:gid/deals/run', async ({ guild }) => {
  const cfg = store.guild(guild.id).deals;
  if (!cfg.freeChannelId && !cfg.dealsChannelId) throw new HttpError(400, 'Erst einen Gratis- oder Rabatt-Kanal einstellen.');
  return dealfeed.runForGuild(guild);
});

route('GET', '/api/guilds/:gid/events', ({ guild }) => store.events(guild.id));

// --- Statistiken ---
const memberFetchAt = new Map();
route('GET', '/api/guilds/:gid/stats', async ({ guild, url }) => {
  const days = [7, 30, 90].includes(Number(url.searchParams.get('days'))) ? Number(url.searchParams.get('days')) : 30;
  const s = stats.summary(guild.id, days);
  // Menschen/Bots zählen – volle Mitgliederliste höchstens alle 10 Minuten laden
  if (guild.members.cache.size < guild.memberCount && Date.now() - (memberFetchAt.get(guild.id) ?? 0) > 600000 && guild.memberCount <= 25000) {
    memberFetchAt.set(guild.id, Date.now());
    await guild.members.fetch().catch(() => {});
  }
  await preloadMembers(guild, s.topUsers.map(([id]) => id));
  const topUsers = [];
  for (const [id, n] of s.topUsers) topUsers.push({ ...(await resolveUser(id, guild)), count: n, level: leveling.rank(guild.id, id).level });
  const bots = guild.members.cache.filter((m) => m.user.bot).size;
  const complete = guild.members.cache.size >= guild.memberCount;
  return {
    ...s,
    topUsers,
    topChannels: s.topChannels.map(([id, n]) => ({ id, name: guild.channels.cache.get(id)?.name ?? 'gelöschter-kanal', count: n })),
    topCommands: s.topCommands.map(([name, n]) => ({ name, count: n })),
    server: {
      members: guild.memberCount, humans: complete ? guild.memberCount - bots : null, bots: complete ? bots : null,
      textChannels: guild.channels.cache.filter((c) => TEXT_TYPES.has(c.type)).size,
      voiceChannels: guild.channels.cache.filter((c) => c.type === ChannelType.GuildVoice || c.type === ChannelType.GuildStageVoice).size,
      categories: guild.channels.cache.filter((c) => c.type === ChannelType.GuildCategory).size,
      roles: guild.roles.cache.size - 1, emojis: guild.emojis.cache.size, boosts: guild.premiumSubscriptionCount ?? 0, boostTier: guild.premiumTier,
      createdAt: guild.createdTimestamp, timezone: TZ,
    },
  };
});

// --- Verwarnungen ---
route('GET', '/api/guilds/:gid/warnings', async ({ guild }) => {
  const out = [];
  for (const [userId, list] of Object.entries(store.allWarnings(guild.id))) {
    if (!list.length) continue;
    const user = await resolveUser(userId, guild);
    const items = [];
    for (const w of list) items.push({ ...w, mod: (await resolveUser(w.modId, guild)).tag });
    out.push({ user, warnings: items.sort((a, b) => b.at - a.at) });
  }
  return out.sort((a, b) => b.warnings.length - a.warnings.length || b.warnings[0].at - a.warnings[0].at);
});

async function removeWarnings(ctx, wid) {
  const { guild, params: { uid } } = ctx;
  const list = store.warnings(guild.id, uid);
  const before = list.length;
  if (wid) {
    const idx = list.findIndex((w) => w.id === wid);
    if (idx === -1) throw new HttpError(404, 'Verwarnung nicht gefunden.');
    list.splice(idx, 1);
  } else list.length = 0;
  store.save();
  const user = await client.users.fetch(uid).catch(() => ({ id: uid, username: uid }));
  await modlog(guild, { title: '🧽 Verwarnung(en) entfernt', color: COLORS.ok, user, moderator: ctx.p.actor, fields: [['Entfernt', String(before - list.length)]] });
  return { removed: before - list.length };
}
route('DELETE', '/api/guilds/:gid/warnings/:uid', (ctx) => removeWarnings(ctx, null));
route('DELETE', '/api/guilds/:gid/warnings/:uid/:wid', (ctx) => removeWarnings(ctx, ctx.params.wid));

// --- Level ---
route('GET', '/api/guilds/:gid/levels', async ({ guild }) => {
  const list = leveling.leaderboard(guild.id, 100);
  await preloadMembers(guild, list.map((u) => u.userId));
  const out = [];
  for (const u of list) out.push({ ...u, user: await resolveUser(u.userId, guild) });
  return out;
});
route('PUT', '/api/guilds/:gid/levels/:uid', async (ctx) => {
  const xp = Number(ctx.body?.xp);
  if (!Number.isFinite(xp) || xp < 0 || xp > 1e9) throw invalid('xp', 'XP: 0 bis 1.000.000.000');
  const r = leveling.setXp(ctx.guild.id, ctx.params.uid, xp);
  const member = await ctx.guild.members.fetch(ctx.params.uid).catch(() => null);
  if (member) await leveling.applyRewards(member, r.level, store.guild(ctx.guild.id).leveling);
  ev(ctx.guild, ctx, '🏆 XP im Dashboard geändert', [['Mitglied', `<@${ctx.params.uid}>`], ['Neu', `${xp} XP (Level ${r.level})`]]);
  return r;
});
route('POST', '/api/guilds/:gid/levels/reset', (ctx) => {
  const uid = ctx.body?.userId ?? null;
  leveling.reset(ctx.guild.id, uid);
  ev(ctx.guild, ctx, uid ? '🏆 XP eines Mitglieds zurückgesetzt' : '🏆 Alle XP zurückgesetzt', uid ? [['Mitglied', `<@${uid}>`]] : []);
  return { ok: true };
});

// --- Reaktionsrollen ---
route('POST', '/api/guilds/:gid/reactionroles', async (ctx) => {
  const { guild, body } = ctx;
  const mode = ['normal', 'unique', 'verify'].includes(body?.mode) ? body.mode : null;
  if (!mode) throw invalid('mode', 'Modus wählen');
  const title = String(body?.title ?? '').trim().slice(0, 256);
  const description = String(body?.description ?? '').trim().slice(0, 1500);
  const pairs = Array.isArray(body?.pairs) ? body.pairs : [];
  if (!pairs.length || pairs.length > 20) throw invalid('pairs', '1 bis 20 Emoji-Rollen-Paare');
  const seen = new Set();
  for (const [i, p] of pairs.entries()) {
    const err = reactionroles.emojiError(p?.emoji, guild);
    if (err) throw invalid('pairs', `Zeile ${i + 1}: ${err}`);
    const k = reactionroles.emojiKey(p.emoji);
    if (seen.has(k)) throw invalid('pairs', `Zeile ${i + 1}: Emoji doppelt`);
    seen.add(k);
    const role = guild.roles.cache.get(p?.roleId);
    if (!role) throw invalid('pairs', `Zeile ${i + 1}: Rolle wählen`);
    if (!role.editable) throw invalid('pairs', `Zeile ${i + 1}: @${role.name} liegt über meiner Rolle`);
  }
  const ch = await textChannel(guild, body?.channelId);
  if (!ch.permissionsFor(guild.members.me).has([PermissionFlagsBits.AddReactions, PermissionFlagsBits.ReadMessageHistory])) throw new HttpError(400, `Mir fehlt in #${ch.name} das Recht „Reaktionen hinzufügen“.`);
  const color = /^#[0-9a-f]{6}$/i.test(body?.color ?? '') ? parseInt(body.color.slice(1), 16) : null;
  const r = await reactionroles.create(ch, { title, description, mode, color, pairs: pairs.map((p) => ({ emoji: String(p.emoji).trim(), roleId: p.roleId })) });
  ev(guild, ctx, `🎭 Reaktionsrollen „${title || 'Rollen auswählen'}“ erstellt`, [['Kanal', `<#${ch.id}>`], ['Paare', String(pairs.length)]]);
  return { ...guildPayload(guild), created: r };
});
route('DELETE', '/api/guilds/:gid/reactionroles/:mid', async (ctx) => {
  const ok = await reactionroles.remove(ctx.guild, ctx.params.mid, ctx.url.searchParams.get('nachricht') === '1');
  if (!ok) throw new HttpError(404, 'Nicht gefunden.');
  ev(ctx.guild, ctx, '🎭 Reaktionsrollen-Nachricht entfernt');
  return guildPayload(ctx.guild);
});

// --- Social Media ---
async function feedTargets(guild, body) {
  const out = {};
  if ('channelId' in body) out.channelId = body.channelId ? (await textChannel(guild, body.channelId)).id : null;
  if ('pingRole' in body) {
    const r = body.pingRole;
    if (r && r !== 'none' && !guild.roles.cache.has(r)) throw invalid('pingRole', 'Rolle nicht gefunden.');
    out.pingRole = r || null;
  }
  if ('message' in body) {
    if (typeof body.message !== 'string' || body.message.length > 500) throw invalid('message', 'Text: höchstens 500 Zeichen.');
    out.message = body.message.trim();
  }
  return out;
}
route('POST', '/api/guilds/:gid/socials/feeds', async (ctx) => {
  const body = ctx.body ?? {};
  if (!socialProviders.PROVIDERS[body.platform]) throw invalid('platform', 'Bitte eine Plattform wählen.');
  const targets = await feedTargets(ctx.guild, { channelId: body.channelId, pingRole: body.pingRole });
  let feed;
  try { feed = await socials.addFeed(ctx.guild.id, body.platform, body.input, targets); } catch (err) { throw invalid('input', err.message); }
  ev(ctx.guild, ctx, `📣 ${socialProviders.PROVIDERS[feed.platform].label}: „${feed.name}“ hinzugefügt`);
  return guildPayload(ctx.guild);
});
route('PUT', '/api/guilds/:gid/socials/feeds/:uid', async (ctx) => {
  if (!socials.findFeed(ctx.guild.id, ctx.params.uid)) throw new HttpError(404, 'Nicht gefunden.');
  socials.updateFeed(ctx.guild.id, ctx.params.uid, await feedTargets(ctx.guild, ctx.body ?? {}));
  return guildPayload(ctx.guild);
});
route('DELETE', '/api/guilds/:gid/socials/feeds/:uid', (ctx) => {
  const feed = socials.findFeed(ctx.guild.id, ctx.params.uid);
  if (!feed || !socials.removeFeed(ctx.guild.id, ctx.params.uid)) throw new HttpError(404, 'Nicht gefunden.');
  ev(ctx.guild, ctx, `📣 ${socialProviders.PROVIDERS[feed.platform]?.label ?? feed.platform}: „${feed.name}“ entfernt`);
  return guildPayload(ctx.guild);
});
route('POST', '/api/guilds/:gid/socials/feeds/:uid/test', async (ctx) => {
  try { await socials.sendTest(ctx.guild, ctx.params.uid); } catch (err) { throw new HttpError(400, err.message); }
  return guildPayload(ctx.guild);
});
route('POST', '/api/guilds/:gid/socials/check', async ({ guild }) => {
  const cfg = store.guild(guild.id).socials;
  if (!cfg.channelId && !cfg.liveChannelId && !cfg.feeds.some((f) => f.channelId)) throw new HttpError(400, 'Erst einen Discord-Kanal wählen und speichern.');
  return { posted: await socials.checkGuild(guild), payload: guildPayload(guild) };
});

// --- Zähler-Kanäle ---
route('POST', '/api/guilds/:gid/counters', async (ctx) => {
  if (!ctx.guild.members.me.permissions.has(PermissionFlagsBits.ManageChannels)) throw new HttpError(400, 'Mir fehlt das Recht „Kanäle verwalten“.');
  if (store.guild(ctx.guild.id).counters.items.length >= 10) throw new HttpError(400, 'Höchstens 10 Zähler.');
  try { await counters.create(ctx.guild, ctx.body?.type, ctx.body?.template); } catch (err) { throw invalid('template', err.message); }
  ev(ctx.guild, ctx, '📊 Zähler-Kanal angelegt', [['Art', counters.TYPES[ctx.body.type].label]]);
  return guildPayload(ctx.guild);
});
route('DELETE', '/api/guilds/:gid/counters/:cid', async (ctx) => {
  const ok = await counters.remove(ctx.guild, ctx.params.cid, ctx.url.searchParams.get('kanal') === '1');
  if (!ok) throw new HttpError(404, 'Nicht gefunden.');
  return guildPayload(ctx.guild);
});

// --- Geplante Nachrichten: Testversand ---
route('POST', '/api/guilds/:gid/scheduled/:sid/test', async ({ guild, params }) => {
  const it = store.guild(guild.id).scheduled.items.find((x) => x.id === params.sid);
  if (!it) throw new HttpError(404, 'Erst speichern, dann testen.');
  await scheduler.sendItem(guild, it);
  return { ok: true };
});

// --- Gewinnspiele ---
route('GET', '/api/guilds/:gid/giveaways', async ({ guild }) => {
  const out = [];
  for (const [messageId, g] of Object.entries(store.giveaways)) {
    if (g.guildId !== guild.id) continue;
    const winners = [];
    for (const id of g.winnerIds) winners.push((await resolveUser(id, guild)).tag);
    out.push({
      messageId, prize: g.prize, channel: guild.channels.cache.get(g.channelId)?.name ?? '?', channelId: g.channelId,
      endsAt: g.endsAt, ended: g.ended, entrants: g.entrants.length, winners: g.winners, winnerTags: winners,
      url: `https://discord.com/channels/${guild.id}/${g.channelId}/${messageId}`,
    });
  }
  return out.sort((a, b) => Number(a.ended) - Number(b.ended) || b.endsAt - a.endsAt);
});

route('POST', '/api/guilds/:gid/giveaways', async (ctx) => {
  const { guild, body } = ctx;
  const prize = String(body?.prize ?? '').trim();
  if (!prize || prize.length > 200) throw invalid('prize', 'Preis fehlt (max. 200 Zeichen).');
  const ms = parseDuration(body?.duration);
  if (!ms || ms < 60000 || ms > 30 * 86400000) throw invalid('duration', 'Dauer z. B. 30m, 2h, 1d – zwischen 1 Minute und 30 Tagen');
  const winners = Number(body?.winners ?? 1);
  if (!Number.isInteger(winners) || winners < 1 || winners > 20) throw invalid('winners', 'Gewinner: 1–20');
  const description = String(body?.description ?? '').trim().slice(0, 1000);
  const ch = await textChannel(guild, body?.channelId);
  const msg = await giveaways.start(ch, { prize, description, durationMs: ms, winners, hostId: ctx.p.kind === 'user' ? ctx.p.session.userId : client.user.id });
  ev(guild, ctx, `🎉 Gewinnspiel „${prize}“ gestartet`, [['Kanal', `<#${ch.id}>`]]);
  return { messageId: msg.id };
});

route('POST', '/api/guilds/:gid/giveaways/:mid/end', async ({ guild, params: { mid } }) => {
  const g = store.giveaways[mid];
  if (!g || g.guildId !== guild.id) throw new HttpError(404, 'Gewinnspiel nicht gefunden.');
  if (g.ended) throw new HttpError(400, 'Schon beendet.');
  await giveaways.end(client, mid);
  return { ok: true };
});

route('POST', '/api/guilds/:gid/giveaways/:mid/reroll', async ({ guild, params: { mid } }) => {
  const g = store.giveaways[mid];
  if (!g || g.guildId !== guild.id) throw new HttpError(404, 'Gewinnspiel nicht gefunden.');
  if (!g.ended) throw new HttpError(400, 'Läuft noch – erst beenden.');
  const fresh = await giveaways.reroll(client, mid, 1);
  if (!fresh?.length) throw new HttpError(400, 'Keine weiteren Teilnehmer zum Auslosen.');
  return { ok: true };
});

// --- Nachricht senden ---
route('POST', '/api/guilds/:gid/message', async (ctx) => {
  const { guild, body } = ctx;
  const title = String(body?.title ?? '').trim().slice(0, 256);
  const text = String(body?.text ?? '').trim();
  if (!text && !title) throw invalid('text', 'Titel oder Text angeben');
  if (text.length > 4000) throw invalid('text', 'max. 4000 Zeichen');
  const color = /^#[0-9a-f]{6}$/i.test(body?.color ?? '') ? parseInt(body.color.slice(1), 16) : COLORS.brand;
  const ch = await textChannel(guild, body?.channelId);
  const roleId = body?.roleId || null;
  const everyone = body?.ping === 'everyone';
  if (roleId && !guild.roles.cache.has(roleId)) throw invalid('roleId', 'Rolle gibt es nicht');
  if (everyone && !ch.permissionsFor(guild.members.me).has(PermissionFlagsBits.MentionEveryone)) throw new HttpError(400, 'Mir fehlt in diesem Kanal das Recht „@everyone erwähnen“.');
  const image = /^https:\/\/\S+$/i.test(body?.image ?? '') ? body.image : null;
  const e = embed(color).setDescription(text || null).setTimestamp();
  if (title) e.setTitle(title);
  if (image) e.setImage(image);
  const msg = await ch.send({
    content: everyone ? '@everyone' : roleId ? `<@&${roleId}>` : undefined,
    embeds: [e],
    allowedMentions: everyone ? { parse: ['everyone'] } : roleId ? { roles: [roleId] } : { parse: [] },
  });
  ev(guild, ctx, '📢 Nachricht über das Dashboard gesendet', [['Kanal', `<#${ch.id}>`], ['Titel', title || '–']]);
  return { url: msg.url };
});

// ---------- Server ----------

async function handle(req, res) {
  try {
    checkHost(req);
    const url = new URL(req.url, 'http://x');
    if (req.method === 'GET' && (url.pathname === '/' || url.pathname === '/index.html')) return servePage(res);
    if (req.method === 'GET' && url.pathname === '/favicon.ico') {
      if (client?.isReady()) { res.writeHead(302, { Location: client.user.displayAvatarURL({ size: 64, extension: 'png' }) }); return res.end(); }
      return send(res, 204, '');
    }
    if (req.method === 'GET' && url.pathname === '/auth/login') {
      if (!auth.enabled()) throw new HttpError(400, 'Discord-Anmeldung ist nicht eingerichtet (DISCORD_CLIENT_SECRET fehlt in .env).');
      return auth.login(res);
    }
    if (req.method === 'GET' && url.pathname === '/auth/callback') return await auth.callback(req, res, url);
    if (req.method === 'POST' && url.pathname === '/auth/logout') return auth.logout(req, res);
    if (!url.pathname.startsWith('/api/')) throw new HttpError(404, 'Nicht gefunden.');

    const matching = routes.filter((r) => r.re.test(url.pathname));
    const r = matching.find((x) => x.method === req.method);
    if (!r) throw new HttpError(matching.length ? 405 : 404, 'Nicht gefunden.');
    if (r.isPublic) return send(res, 200, await r.handler({ url }));

    const p = principal(req);
    checkCsrf(req, p);
    if (!client?.isReady()) throw new HttpError(503, 'Bot ist noch nicht verbunden.');
    const m = r.re.exec(url.pathname);
    const params = Object.fromEntries(r.names.map((n, i) => [n, decodeURIComponent(m[i + 1])]));
    const ctx = { params, url, p, body: await readBody(req) };
    if (params.gid) ctx.guild = await guildFor(p, params.gid);
    const data = await r.handler(ctx);
    return send(res, 200, data ?? { ok: true });
  } catch (err) {
    if (err instanceof HttpError) return send(res, err.status, { error: err.message, ...err.extra });
    const msg = err.rawError?.message ?? err.message ?? String(err);
    console.error('[dashboard]', err);
    return send(res, 500, { error: `Fehler: ${msg}` });
  }
}

function start(c) {
  if (server || !dash.enabled()) return;
  client = c;
  keyHash = sha(dash.getKey());
  server = http.createServer((req, res) => { handle(req, res); });
  server.on('error', (err) => {
    console.warn(`[dashboard] Konnte nicht starten (${err.code === 'EADDRINUSE' ? `Port ${dash.port()} belegt – DASHBOARD_PORT in .env ändern` : err.message}). Der Bot läuft ohne Dashboard weiter.`);
    server = null;
  });
  server.listen(dash.port(), dash.host(), () => {
    console.log(`🌐 Dashboard: ${auth.publicUrl()}  (${auth.enabled() ? 'Anmeldung mit Discord aktiv' : 'Discord-Anmeldung aus – DISCORD_CLIENT_SECRET fehlt'}; Besitzer-Link: dashboard-oeffnen.bat)`);
  });
}

function stop() {
  server?.close();
  server = null;
}

module.exports = { start, stop, _handle: handle, _routes: routes, HttpError };
