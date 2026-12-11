// Web-Dashboard: kleiner HTTP-Server im Bot-Prozess (nur node:http, keine Zusatzpakete).
// Anmeldung: mit Discord (OAuth2) – jeder sieht nur Server, auf denen er „Server verwalten“ darf –
// oder mit dem Besitzer-Schlüssel (data/dashboard.key) für alle Server.
// Sprache: Antworten der API in der Sprache der Anfrage (Kopf X-XXL-Lang, sonst Accept-Language, sonst Englisch);
// Einträge im Aktivitätsprotokoll in der Server-Sprache (i18n.guildLang). Texte: src/locales/<sprache>/dashboard-api.json.
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { ChannelType, PermissionFlagsBits, EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle, version: djsVersion } = require('discord.js');
const store = require('../lib/store');
const i18n = require('../lib/i18n');
const { modlog } = require('../lib/log');
const punish = require('../lib/punish');
const { missingPermissions, permName } = require('../lib/permissions');
const { parseDuration, embed, COLORS, errInfo } = require('../lib/util');
const { PLATFORMS } = require('../lib/deals/gamerpower');
const dealFormat = require('../lib/deals/format');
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
const guildprefs = require('../lib/guildprefs');
const modulesLib = require('../lib/modules');
const { SCHEMA, validateSection, applyChanges, currentValue, nextValue, check: checkRule, ACCESS_SECTIONS } = require('./schema');
const welcome = require('../modules/welcome');
// Erweiterungen (src/features) – Logik bleibt dort, das Dashboard ruft nur ihre Hilfen auf
const antinuke = require('../features/antinuke');
const quarantine = require('../features/quarantine');
const nativeautomod = require('../features/nativeautomod');
const phishing = require('../features/phishing');
const backup = require('../features/backup');
const dealpick = require('../features/dealpick');
const dealSources = require('../lib/deals/sources');
const securitycheck = require('../features/securitycheck');
const cases = require('../features/cases');
const appeals = require('../features/appeals');
const modmail = require('../features/modmail');
const invites = require('../features/invites');
const birthdays = require('../features/birthdays');
const temproles = require('../features/temproles');
const feedback = require('../features/feedback');
const rolePolicy = require('../lib/rolepolicy');
const auth = require('./auth');
const dash = require('./key');

const PAGE = path.join(__dirname, 'index.html');
const MAX_BODY = 64 * 1024;
/* Nur die Route für das Bot-Profil darf mehr schicken (Bild als data-URI: 2 MB Datei ≈ 2,7 MB base64). Der Körper wird erst
   nach Anmeldung, CSRF-Prüfung, Zugriffsprüfung und Bremse gelesen – Fremde können den Bot also keine 3 MB puffern lassen. */
const APPEARANCE_MAX_BODY = 3 * 1024 * 1024;
const IMAGE_MAX_BYTES = 2 * 1024 * 1024;
const SNOWFLAKE = /^\d{15,22}$/;
/* Kennungen aus der Adresse werden geprüft, bevor irgendetwas mit ihnen passiert. Ohne das ließen sich mit Werten wie
   „__proto__“ oder „../../<anderer Server>“ fremde Daten ansprechen, Objekte des Prozesses verändern oder die
   Datenbank mit beliebigen Schlüsseln füllen. */
const PARAM_RULES = {
  gid: SNOWFLAKE, uid: SNOWFLAKE, mid: SNOWFLAKE, cid: SNOWFLAKE,
  sid: /^[a-z0-9]{4,24}$/, wid: /^[a-z0-9]{1,24}$/i, section: /^[a-z][a-zA-Z]{0,23}$/,
  rid: SNOWFLAKE, bid: /^\d{12,16}$/, caseId: /^[1-9]\d{0,8}$/, sessId: /^[0-9a-f]{24}$/, fbId: /^[1-9]\d{0,8}$/,
  lang: /^[a-z]{2,3}(?:-[a-z0-9]{2,8})?$/i,   // zusätzlich nur Sprachen aus i18n.LANGS (Prüfung in der Route)
};
const FEED_ID = /^[0-9a-f]{8}$/;
const MAX_REACTION_ROLE_MESSAGES = 50;
const MAX_ACTIVE_GIVEAWAYS = 20;

/**
 * Fehler mit HTTP-Status. Der Text ist entweder fertig (String) oder ein Übersetzungs-Schlüssel (Hilfsfunktion k, Schlüssel unter api.*), der erst beim
 * Antworten in die Sprache der Anfrage übersetzt wird – so brauchen Prüfungen vor der Route (Anmeldung, CSRF, Bremse)
 * die Sprache nicht zu kennen. Dasselbe gilt für die Werte in `extra.errors`.
 */
class HttpError extends Error {
  constructor(status, message, extra) {
    super(typeof message === 'string' ? message : message?.key ?? '');
    this.status = status; this.extra = extra;
    if (message && typeof message === 'object') this.msg = message;
  }
}
/** Übersetzungs-Schlüssel für HttpError / Feldfehler (wird erst beim Antworten übersetzt). */
const k = (key, vars = {}) => ({ key, vars });
const tr = (v, lang) => (v && typeof v === 'object' && typeof v.key === 'string' ? i18n.t(lang, v.key, v.vars) : v);

/** Sprache der Anfrage: X-XXL-Lang (vom Dashboard), sonst Accept-Language (z. B. Anmelde-Links), sonst Englisch. */
function requestLang(req) {
  const h = String(req.headers['x-xxl-lang'] ?? '').trim().toLowerCase();
  if (h && i18n.LANGS.includes(h)) return h;
  const wanted = String(req.headers['accept-language'] ?? '').slice(0, 300).split(',').slice(0, 20)
    .map((part, i) => {
      const [tag, ...params] = part.trim().split(';');
      const q = Number(/^\s*q=([\d.]+)\s*$/.exec(params.find((x) => /^\s*q=/.test(x)) ?? '')?.[1] ?? 1);
      return { tag: tag.trim(), q: Number.isFinite(q) ? q : 0, i };
    })
    .filter((x) => x.tag && x.q > 0)
    .sort((a, b) => b.q - a.q || a.i - b.i);
  for (const { tag } of wanted) { const l = i18n.fromLocale(tag); if (l) return l; }
  return i18n.DEFAULT_LANG;
}

/** Rechte-Namen (Schlüssel aus PermissionFlagsBits) als „A“ und „B“ in der Sprache lang. */
const permList = (keys, lang) => keys.map((p) => i18n.t(lang, 'api.quote', { x: permName(p, lang) })).join(i18n.t(lang, 'api.and'));
/** Bezeichnungen der Strafen – mit punish.actionLabel(action, lang), sobald es die gibt. */
const actionLabels = (lang) => (typeof punish.actionLabel === 'function'
  ? Object.fromEntries(Object.keys(punish.ACTION_LABEL).map((a) => [a, punish.actionLabel(a, lang)]))
  : punish.ACTION_LABEL);
/** Name des Handelnden für Protokolle (in der Sprache, in der das Protokoll geschrieben wird). */
const actorName = (p, lang) => (p.kind === 'key' ? i18n.t(lang, 'api.actor.owner') : i18n.t(lang, 'api.actor.user', { name: p.name }));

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
  if (!allowedHosts().includes((req.headers.host ?? '').toLowerCase())) throw new HttpError(421, k('api.http.host'));
}

/**
 * Adresse des Besuchers. Hinter dem Cloudflare-Tunnel kommt jede Verbindung von 127.0.0.1; die echte Adresse steht dann
 * in CF-Connecting-IP. Dem Kopf wird nur geglaubt, wenn die Verbindung wirklich vom eigenen Rechner kommt (also vom
 * Tunnel) – ein Besucher kann ihn nicht fälschen, weil Cloudflare ihn überschreibt.
 */
function clientIp(req) {
  const peer = req.socket.remoteAddress ?? '?';
  const loopback = peer === '127.0.0.1' || peer === '::1' || peer === '::ffff:127.0.0.1';
  const cf = req.headers['cf-connecting-ip'];
  if (loopback && typeof cf === 'string' && /^[0-9a-fA-F:.]{3,45}$/.test(cf)) return cf;
  return peer;
}

/** Einfache Bremse: höchstens `max` Aufrufe je `windowMs` und Schlüssel. */
const buckets = new Map(); // schlüssel → { n, until }
function rateLimit(key, max, windowMs, message = k('api.http.rate')) {
  const now = Date.now();
  if (buckets.size > 20000) for (const [k, b] of buckets) if (b.until <= now) buckets.delete(k);
  const b = buckets.get(key);
  if (!b || b.until <= now) { buckets.set(key, { n: 1, until: now + windowMs }); return; }
  if (++b.n > max) throw new HttpError(429, message);
}

/** Wer fragt? Besitzer-Schlüssel (Bearer) oder Discord-Sitzung (Cookie). */
function principal(req) {
  const ip = clientIp(req);
  const m = /^Bearer (.+)$/.exec(req.headers.authorization ?? '');
  if (m) {
    const now = Date.now();
    if (failedAuth.size > 5000) for (const [k, v] of failedAuth) if (v.until <= now) failedAuth.delete(k);
    const f = failedAuth.get(ip);
    if (f && f.n >= 10 && f.until > now) throw new HttpError(429, k('api.http.lockout'));
    if (crypto.timingSafeEqual(sha(m[1]), keyHash)) { failedAuth.delete(ip); return { kind: 'key', id: 'key:' + ip, name: null, actorId: null }; }
    failedAuth.set(ip, { n: (f && f.until > now ? f.n : 0) + 1, until: now + 10 * 60000 });
    throw new HttpError(401, k('api.http.wrongKey'));
  }
  const s = auth.session(req);
  if (s) return { kind: 'user', id: 'user:' + s.userId, session: s, name: s.user.globalName ?? s.user.username, actorId: s.userId };
  throw new HttpError(401, k('api.http.notLoggedIn'));
}

/** Gegen CSRF: Änderungen mit Cookie-Sitzung brauchen unseren Header und dieselbe Herkunft. */
function checkCsrf(req, p) {
  if (p.kind !== 'user' || req.method === 'GET') return;
  if (req.headers['x-xxl-dashboard'] !== '1') throw new HttpError(403, k('api.http.csrf'));
  const origin = req.headers.origin;
  if (origin) {
    let host = '';
    try { host = new URL(origin).host.toLowerCase(); } catch { /* ungültig */ }
    if (!allowedHosts().includes(host) && host !== (req.headers.host ?? '').toLowerCase()) throw new HttpError(403, k('api.http.foreignOrigin'));
  }
}

const NO_ACCESS = k('api.access.noManage');
/** Aktionen, die in einem abgeschalteten Modul etwas Neues anlegen oder posten, werden abgelehnt (409). */
function requireModule(ctx, mod) {
  if (guildprefs.enabled(ctx.guild, mod)) return;
  throw new HttpError(409, i18n.t(ctx.lang ?? i18n.DEFAULT_LANG, 'api.module.disabled', { module: modulesLib.label(mod, ctx.lang ?? i18n.DEFAULT_LANG) }));
}
/**
 * Server zur Anfrage – mit Zugriffsprüfung. Liefert zusätzlich das handelnde Mitglied (null beim Besitzer-Schlüssel),
 * damit einzelne Aktionen dessen Discord-Rechte prüfen können.
 */
async function guildFor(p, gid) {
  const guild = client.guilds.cache.get(gid);
  if (p.kind === 'key') {
    if (!guild) throw new HttpError(404, k('api.access.botNotIn'));
    return { guild, member: null };
  }
  const uid = p.session.userId;
  // Ob der Bot auf einem Server ist, erfährt nur, wer diesen Server laut Discord-Anmeldung selbst verwaltet
  if (!guild) throw p.session.guilds.some((g) => g.id === gid && auth.oauthCanManage(g)) ? new HttpError(404, k('api.access.botNotIn')) : new HttpError(403, NO_ACCESS);
  let member = guild.members.cache.get(uid) ?? null;
  if (!member) {
    // Kein Mitglied im Speicher: bei Discord nachfragen, ein „nein“ aber eine Minute merken (sonst ließe sich der Bot
    // mit Anfragen zu fremden Servern zu endlosen Discord-Abfragen zwingen)
    const key = `${uid}:${gid}`;
    const c = accessCache.get(key);
    if (c && Date.now() - c.at < 60000) throw new HttpError(403, NO_ACCESS);
    if (accessCache.size > 20000) accessCache.clear();
    member = await guild.members.fetch(uid).catch(() => null);
    if (!member) { accessCache.set(key, { ok: false, at: Date.now() }); throw new HttpError(403, NO_ACCESS); }
  }
  // Rechte werden bei jeder Anfrage frisch aus den aktuellen Rollen berechnet
  if (guild.ownerId !== uid && !member.permissions.has(PermissionFlagsBits.ManageGuild)) {
    // Moderatoren-Zugriff: Rollen aus dashboardAccess.roles öffnen nur die freigegebenen Seiten (Teilzugriff)
    const views = grantedViews(guild, member);
    if (!views.size) throw new HttpError(403, NO_ACCESS);
    return { guild, member, access: views };
  }
  return { guild, member, access: null };
}

// ---------- Moderatoren-Zugriff (dashboardAccess) ----------
/* Freigegeben werden Seiten (ACCESS_SECTIONS in schema.js), nie Server-weite Bereiche wie Allgemein, Anpassung, Anti-Nuke,
   Backups oder der Zugriff selbst. Jede Seite darf nur ihre eigenen Einstellungs-Bereiche ändern; alle Rechte-Prüfungen
   (policyErrors, requireActor, Kanal-/Rollen-Regeln) gelten unverändert. */
const ACCESS_CONFIG = {
  honeypot: ['honeypot'], automod: ['automod', 'antiraid'], moderation: ['moderation'], appeals: ['appeals'], modmail: ['modmail'],
  welcome: ['welcome'], levels: ['leveling'], autoresponder: ['autoresponder', 'tags'], starboard: ['starboard'], community: ['suggestions', 'lfg'],
  deals: ['deals'], socials: ['socials'], scheduled: ['scheduled'], voice: ['voice'], birthdays: ['birthdays'], invites: ['invites'],
  tools: ['sticky', 'autothread', 'autopublish'],
};
/** Zusätzliche Konfigurationsdaten, die eine Seite nur lesen muss (Listen, die über eigene Routen geändert werden). */
const ACCESS_READ = { reactionroles: ['reactionRoles'], counters: ['counters'], giveaways: ['leveling'] };
const sectionView = (section) => Object.keys(ACCESS_CONFIG).find((v) => ACCESS_CONFIG[v].includes(section)) ?? null;

/** Seiten, die dieses Mitglied über seine Rollen sehen darf (Set, leer = keine). */
function grantedViews(guild, member) {
  const out = new Set();
  const list = store.guild(guild.id).dashboardAccess?.roles;
  if (!Array.isArray(list) || !member?.roles?.cache) return out;
  for (const e of list) {
    if (!e || typeof e.roleId !== 'string' || e.roleId === guild.id || !member.roles.cache.has(e.roleId)) continue;
    for (const v of Array.isArray(e.sections) ? e.sections : []) if (ACCESS_SECTIONS.includes(v)) out.add(v);
  }
  return out;
}

/** Bricht mit 403 ab, wenn ein Mitglied mit Teilzugriff eine nicht freigegebene Route aufruft. */
function checkAccess(r, ctx) {
  if (!ctx.access) return;
  const need = typeof r.access === 'function' ? r.access(ctx) : r.access;
  if (need === 'any' || (need && ctx.access.has(need))) return;
  throw new HttpError(403, k('api.access.notGranted'));
}

/** Hat das handelnde Mitglied diese Discord-Rechte (auf dem Server oder in einem Kanal)? Besitzer-Schlüssel und Server-Eigentümer dürfen alles. */
function actorHas(ctx, perms, channel = null) {
  const m = ctx.member;
  if (!m || m.id === ctx.guild.ownerId) return true;
  return (channel ? m.permissionsIn(channel) : m.permissions).has(perms);
}
/**
 * Bricht mit 403 ab, wenn dem Handelnden eines dieser Rechte fehlt.
 * @param {string[]} perms Schlüssel aus PermissionFlagsBits, z. B. ['ManageChannels']
 * @param {string|null} noteKey optionaler Zusatz (Übersetzungs-Schlüssel), z. B. 'api.access.rewardRolesNote'
 */
function requireActor(ctx, perms, channel = null, noteKey = null) {
  if (actorHas(ctx, perms.map((p) => PermissionFlagsBits[p]), channel)) return;
  const lang = ctx.lang ?? i18n.DEFAULT_LANG;
  const vars = { perms: permList(perms, lang), channel: channel?.name, note: noteKey ? i18n.t(lang, noteKey) : '' };
  throw new HttpError(403, i18n.t(lang, channel ? 'api.access.needPermIn' : 'api.access.needPerm', vars));
}
/** Wer über das Dashboard in einen Kanal schreiben lässt, muss dort selbst lesen und schreiben dürfen. */
function requireCanPost(ctx, ch) {
  requireActor(ctx, ['ViewChannel', 'SendMessages'], ch);
}

/** @param {number} limit Obergrenze in Bytes (Standard MAX_BODY; größer nur über die Routen-Option maxBody) */
function readBody(req, limit = MAX_BODY) {
  return new Promise((resolve, reject) => {
    if (req.method === 'GET' || req.method === 'HEAD') return resolve(null);
    if (!/^application\/json\b/i.test(req.headers['content-type'] ?? '')) {
      if (!Number(req.headers['content-length'] ?? 0)) return resolve(null);
      return reject(new HttpError(415, k('api.http.expectJson')));
    }
    // Angekündigte Größe zuerst prüfen – zu große Anfragen gar nicht erst lesen
    if (Number(req.headers['content-length'] ?? 0) > limit) return reject(new HttpError(413, k('api.http.tooLarge')));
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) { reject(new HttpError(413, k('api.http.tooLarge'))); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => {
      if (!chunks.length) return resolve(null);
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); } catch { reject(new HttpError(400, k('api.http.badJson'))); }
    });
    req.on('error', reject);
  });
}

const BASE_HEADERS = {
  'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'X-Frame-Options': 'DENY',
  'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Resource-Policy': 'same-origin',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=(), usb=()',
};
const isHttps = () => auth.publicUrl().startsWith('https://');
/** Kopfzeilen für jede Antwort; über HTTPS zusätzlich HSTS (Browser nutzen dann nie wieder http). */
const baseHeaders = () => (isHttps() ? { ...BASE_HEADERS, 'Strict-Transport-Security': 'max-age=15552000' } : BASE_HEADERS);
function send(res, status, data, headers = {}) {
  const raw = typeof data === 'string' || Buffer.isBuffer(data);
  res.writeHead(status, { 'Content-Type': raw ? 'text/plain; charset=utf-8' : 'application/json; charset=utf-8', ...baseHeaders(), ...headers });
  res.end(raw ? data : JSON.stringify(data));
}

/** Liefert index.html mit einer CSP, die genau die eingebetteten Skripte/Styles per Hash erlaubt. */
let pageCache = null; // { mtimeMs, html, csp } – nur neu lesen und hashen, wenn sich die Datei geändert hat
function servePage(res) {
  const { mtimeMs } = fs.statSync(PAGE);
  if (!pageCache || pageCache.mtimeMs !== mtimeMs) {
    // Zeilenenden vereinheitlichen: Browser rechnen den CSP-Hash über den Text mit LF – CRLF in der Datei würde das Skript sperren
    const html = fs.readFileSync(PAGE, 'utf8').replace(/\r\n?/g, '\n');
    const hashes = (tag) => [...html.matchAll(new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`, 'g'))]
      .map((m) => `'sha256-${crypto.createHash('sha256').update(m[1]).digest('base64')}'`).join(' ');
    const csp = [
      "default-src 'none'", `script-src ${hashes('script')}`, `style-src ${hashes('style')}`,
      "img-src 'self' data: https://cdn.discordapp.com", "connect-src 'self'",
      "base-uri 'none'", "form-action 'none'", "frame-ancestors 'none'",
    ].join('; ');
    pageCache = { mtimeMs, html, csp };
  }
  send(res, 200, pageCache.html, { 'Content-Type': 'text/html; charset=utf-8', 'Content-Security-Policy': pageCache.csp });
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

/** Vorlagen, deren Wert null sein darf (= Standardtext der Server-Sprache) → Schlüssel in defaults.* */
const TEMPLATE_FIELDS = ['welcome.message', 'welcome.leaveMessage', 'leveling.message', 'socials.postMessage', 'socials.liveMessage'];

/** Standard-Titel der Begrüßungskarte (Text aus dem Bereich Community; fehlt er noch, null = Oberfläche zeigt ihren eigenen Platzhalter). */
function cardTitleDefault(lang) {
  const key = 'welcome.cardTitle';
  return i18n.has(lang, key) ? i18n.t(lang, key) : null;
}

/** Bot-Profil auf diesem Server: zuletzt über das Dashboard gesetzt (store) + was Discord gerade zeigt. */
function appearancePayload(guild) {
  const a = store.guild(guild.id).appearance ?? {};
  const me = guild.members.me;
  const url = (hash, fn, size) => (me && hash && typeof me[fn] === 'function' ? me[fn]({ size }) ?? null : null);
  return {
    nick: a.nick ?? null, bio: a.bio ?? null, avatar: Boolean(a.avatar), banner: Boolean(a.banner), updatedAt: a.updatedAt ?? null,
    current: { nick: me?.nickname ?? null, avatarUrl: url(me?.avatar, 'avatarURL', 128), bannerUrl: url(me?.banner, 'bannerURL', 512) },
  };
}

/** Konfiguration für ein Mitglied mit Teilzugriff: nur die Bereiche der freigegebenen Seiten (+ Sprache/Aussehen für Vorschauen). */
function partialConfig(config, access) {
  const keep = new Set([...access].flatMap((v) => [...(ACCESS_CONFIG[v] ?? []), ...(ACCESS_READ[v] ?? [])]));
  const out = Object.fromEntries(Object.entries(config).filter(([key]) => keep.has(key)));
  const g = config.general ?? {};
  out.general = { language: g.language, region: g.region, timezone: g.timezone, color: g.color, footer: g.footer, disabled: g.disabled ?? [] };
  return out;
}
const payload = (ctx) => guildPayload(ctx.guild, ctx.lang, ctx.access ?? null);

/**
 * @param {string} lang Sprache der Anfrage (Rechte-Namen); Standardtexte kommen in der Server-Sprache.
 * @param {Set<string>|null} access Teilzugriff (freigegebene Seiten) oder null = voller Zugriff
 */
function guildPayload(guild, lang = i18n.DEFAULT_LANG, access = null) {
  const full = fullGuildPayload(guild, lang);
  if (!access) return { ...full, access: { partial: false, views: null } };
  return { ...full, config: partialConfig(full.config, access), access: { partial: true, views: [...access] } };
}
function fullGuildPayload(guild, lang) {
  const cfg = store.guild(guild.id);
  const { open, ...ticketCfg } = cfg.tickets;
  const serverLang = i18n.guildLang(guild);
  return {
    language: cfg.general?.language ?? serverLang,
    defaults: { ...Object.fromEntries(TEMPLATE_FIELDS.map((f) => [f, i18n.t(serverLang, 'defaults.' + f)])), 'welcome.card.title': cardTitleDefault(serverLang),
      'welcome.card.headline': i18n.t(serverLang, 'welcomecard.headline'), 'welcome.card.subtitle': i18n.t(serverLang, 'welcomecard.subtitle') },
    prefs: { region: guildprefs.regionKey(guild), timezone: guildprefs.timezone(guild), currency: guildprefs.region(guild).currency },
    appearance: appearancePayload(guild),
    guild: {
      id: guild.id, name: guild.name, icon: guild.iconURL({ size: 128 }), banner: guild.bannerURL({ size: 512 }),
      memberCount: guild.memberCount, ownerId: guild.ownerId, createdAt: guild.createdTimestamp,
      boosts: guild.premiumSubscriptionCount ?? 0, boostTier: guild.premiumTier,
    },
    bot: { missing: missingPermissions(guild.members.me, lang), highestRole: guild.members.me?.roles.highest.name ?? null },
    config: {
      ...cfg, tickets: { ...ticketCfg, openCount: Object.keys(open).length },
      socials: { ...cfg.socials, feeds: cfg.socials.feeds.map(({ seen, ...f }) => f) },
    },
    channels: listChannels(guild),
    roles: listRoles(guild),
    emojis: guild.emojis.cache.map((e) => ({ id: e.id, name: e.name, animated: e.animated, url: e.imageURL({ size: 64 }), code: e.toString() })),
    stats: overviewStats(guild),
  };
}

async function textChannel(guild, id) {
  const ch = id && (guild.channels.cache.get(id) ?? await guild.channels.fetch(id).catch(() => null));
  if (!ch || !ch.isTextBased() || ch.isThread()) throw new HttpError(400, k('api.channel.pickText'));
  const p = ch.permissionsFor(guild.members.me);
  if (!p?.has([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.EmbedLinks])) {
    throw new HttpError(400, k('api.channel.botMissing', { channel: ch.name }));
  }
  return ch;
}

async function resolveUser(id, guild, lang = i18n.DEFAULT_LANG) {
  const m = guild?.members.cache.get(id);
  if (m) return { id, tag: m.user.tag ?? m.user.username, name: m.displayName, avatar: m.displayAvatarURL({ size: 64 }) };
  const u = client.users.cache.get(id) ?? await client.users.fetch(id).catch(() => null);
  return u ? { id, tag: u.tag ?? u.username, name: u.globalName ?? u.username, avatar: u.displayAvatarURL({ size: 64 }) }
    : { id, tag: i18n.t(lang, 'api.user.unknownTag', { id }), name: i18n.t(lang, 'api.user.unknown'), avatar: null };
}

/** Viele Mitglieder auf einmal holen (ein Gateway-Request statt vieler REST-Aufrufe). */
async function preloadMembers(guild, ids) {
  const missing = ids.filter((id) => !guild.members.cache.has(id)).slice(0, 100);
  if (missing.length) await guild.members.fetch({ user: missing }).catch(() => {});
}

/**
 * Eintrag im Aktivitätsprotokoll – in der Server-Sprache, weil ihn mehrere Leute lesen.
 * @param {string} key Schlüssel api.ev.* · vars: Objekt oder (lang) => Objekt · fields: [[feldSchlüssel (api.ev.field.*), wert]]
 */
function ev(ctx, key, vars = {}, fields = []) {
  const lang = i18n.guildLang(ctx.guild);
  const v = typeof vars === 'function' ? vars(lang) : vars;
  store.addEvent(ctx.guild.id, {
    kind: 'dashboard', title: i18n.t(lang, 'api.ev.' + key, v), user: null, moderator: actorName(ctx.p, lang), moderatorId: ctx.p.actorId, reason: null,
    fields: fields.map(([f, value]) => [i18n.t(lang, 'api.ev.field.' + f), value]),
  });
}
/** 422 mit Fehler an einem Feld; msg = fertiger Text oder k('api.…'). */
const invalid = (field, msg) => new HttpError(422, msg, { errors: { [field]: msg } });

// ---------- Routen ----------
// handler(ctx) mit ctx = { params, body, url, lang (Sprache der Anfrage), p (Anmeldung), guild + member (bei :gid, Zugriff bereits geprüft) }
// Öffentliche Routen bekommen nur { url, lang, params }.
// Jede Kennung aus der Adresse muss zu PARAM_RULES passen (oder zur Regel in `params` der Route).

const routes = [];
/* access (nur Routen mit :gid): Seite, die ein Mitglied mit Teilzugriff freigegeben haben muss ('any' = jede, Funktion(ctx) = abhängig
   von der Adresse, fehlt = nur voller Zugriff). */
function route(method, pattern, handler, { public: isPublic = false, params: paramRules = {}, badParamStatus = 400, headers = {}, maxBody = MAX_BODY, before = null, access = null } = {}) {
  const names = [];
  const re = new RegExp('^' + pattern.replace(/\./g, '\\.').replace(/:(\w+)/g, (_, n) => { names.push(n); return '([^/]+)'; }) + '$');
  for (const n of names) if (!paramRules[n] && !PARAM_RULES[n]) throw new Error(`Route ${pattern}: keine Prüfregel für :${n}`);
  routes.push({ method, re, names, handler, isPublic, badParamStatus, headers, maxBody, before, access, rules: { ...PARAM_RULES, ...paramRules } });
}

/** Kennungen aus der Adresse lesen und gegen die Regeln prüfen. */
function parseParams(r, pathname) {
  const m = r.re.exec(pathname);
  const params = {};
  for (const [i, n] of r.names.entries()) {
    let v;
    try { v = decodeURIComponent(m[i + 1]); } catch { throw new HttpError(r.badParamStatus, k(r.badParamStatus === 404 ? 'api.http.notFound' : 'api.http.badAddress')); }
    if (!r.rules[n].test(v)) throw new HttpError(r.badParamStatus, k(r.badParamStatus === 404 ? 'api.http.notFound' : 'api.http.badId'));
    params[n] = v;
  }
  return params;
}

/* ---------- Oberflächen-Texte: GET /i18n/<lang>.json (öffentlich, auch für die Anmeldeseite) ----------
   Liefert den Namensraum „dashboard“ der Sprache, über den englischen gelegt (fehlende Texte → Englisch).
   Die Sprachdateien werden bei Änderungen neu gelesen (wie index.html), damit Text-Änderungen keinen Neustart brauchen. */
const LOCALES_DIR = path.join(__dirname, '..', 'locales');
const isPlain = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
function deepMerge(base, over) {
  const out = { ...base };
  for (const [key, v] of Object.entries(over ?? {})) {
    if (key === '__proto__' || key === 'constructor' || key === 'prototype') continue;
    out[key] = isPlain(v) && isPlain(out[key]) ? deepMerge(out[key], v) : v;
  }
  return out;
}
const uiCache = new Map(); // lang → { stamp, ns }
function uiNamespace(lang) {
  const dir = path.join(LOCALES_DIR, lang);
  let files = [];
  try { files = fs.readdirSync(dir).filter((f) => f.endsWith('.json')).sort(); } catch { /* keine Dateien */ }
  const stamp = files.map((f) => { try { return `${f}:${fs.statSync(path.join(dir, f)).mtimeMs}`; } catch { return f; } }).join('|');
  const hit = uiCache.get(lang);
  if (hit && hit.stamp === stamp) return hit.ns;
  let ns = {};
  try {
    for (const f of files) {
      const data = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
      if (isPlain(data?.dashboard)) ns = deepMerge(ns, data.dashboard);
    }
  } catch (err) {
    console.warn(`[dashboard] Sprachdatei ${lang} unlesbar, nehme den Stand vom Start:`, errInfo(err));
    ns = isPlain(i18n._dicts[lang]?.dashboard) ? i18n._dicts[lang].dashboard : {};
  }
  uiCache.set(lang, { stamp, ns });
  return ns;
}

route('GET', '/i18n/:lang.json', ({ params: { lang } }) => {
  if (!i18n.LANGS.includes(lang)) throw new HttpError(404, k('api.http.notFound'));
  const en = uiNamespace(i18n.DEFAULT_LANG);
  return {
    lang,
    langs: i18n.LANGS.map((code) => ({ code, name: i18n.LANG_NAMES[code] ?? code })),
    ui: lang === i18n.DEFAULT_LANG ? en : deepMerge(en, uiNamespace(lang)),
  };
}, { public: true, badParamStatus: 404, headers: { 'Cache-Control': 'no-cache' } });

route('GET', '/api/auth/config', () => ({
  oauth: auth.enabled(),
  bot: client?.isReady() ? { name: client.user.username, avatar: client.user.displayAvatarURL({ size: 128 }) } : null,
  redirectUri: auth.redirectUri(),
  privacyUrl: /^https:\/\//.test(process.env.PRIVACY_URL?.trim() ?? '') ? process.env.PRIVACY_URL.trim() : null,
}), { public: true });

/**
 * Server, auf denen der Nutzer zwar nicht „Server verwalten“ hat, aber über eine Rolle aus dashboardAccess Teilzugriff.
 * Nur Server des Bots mit eingetragenen Zugriffs-Rollen; Mitglieder werden höchstens 20-mal je Aufruf bei Discord
 * nachgefragt, ein „kein Mitglied“ eine Minute gemerkt (wie in guildFor).
 */
async function partialGuilds(uid, skip) {
  const out = [];
  let fetches = 0;
  for (const g of client.guilds.cache.values()) {
    if (skip.has(g.id) || g.ownerId === uid) continue;
    const list = store.guild(g.id).dashboardAccess?.roles;
    if (!Array.isArray(list) || !list.length) continue;
    let member = g.members.cache.get(uid) ?? null;
    if (!member) {
      const key = `${uid}:${g.id}`;
      const c = accessCache.get(key);
      if ((c && Date.now() - c.at < 60000) || fetches >= 20) continue;
      fetches++;
      member = await g.members.fetch(uid).catch(() => null);
      if (!member) { accessCache.set(key, { ok: false, at: Date.now() }); continue; }
    }
    if (member.permissions.has(PermissionFlagsBits.ManageGuild)) continue;
    const views = grantedViews(g, member);
    if (views.size) out.push({ id: g.id, name: g.name, icon: g.iconURL({ size: 128 }), botIn: true, memberCount: g.memberCount, owner: false, partial: true, views: [...views] });
  }
  return out;
}

async function meList(p, lang) {
  if (p.kind === 'key') {
    return client.guilds.cache.map((g) => ({ id: g.id, name: g.name, icon: g.iconURL({ size: 128 }), botIn: true, memberCount: g.memberCount, owner: false }));
  }
  const managed = p.session.guilds.filter(auth.oauthCanManage).map((g) => {
    const bg = client.guilds.cache.get(g.id);
    return {
      id: g.id, name: g.name, owner: g.owner,
      icon: g.icon ? `https://cdn.discordapp.com/icons/${g.id}/${g.icon}.png?size=128` : null,
      botIn: Boolean(bg), memberCount: bg?.memberCount ?? null, inviteUrl: bg ? null : auth.inviteUrl(g.id),
    };
  });
  const extra = await partialGuilds(p.session.userId, new Set(managed.map((g) => g.id)));
  return [...managed, ...extra].sort((a, b) => Number(b.botIn) - Number(a.botIn) || a.name.localeCompare(b.name, lang));
}

async function mePayload(p, lang) {
  const u = p.kind === 'user' ? p.session.user : null;
  return {
    auth: p.kind,
    user: u ? { id: u.id, name: u.globalName ?? u.username, username: u.username, avatar: avatarUrl(u) }
      : { id: null, name: i18n.t(lang, 'api.user.owner'), username: i18n.t(lang, 'api.user.keyAccess'), avatar: client.user.displayAvatarURL({ size: 64 }) },
    guilds: await meList(p, lang),
    inviteUrl: auth.inviteUrl(),
    oauth: auth.enabled(),
    feedbackOwner: await isFeedbackOwner(p),   // zeigt den Feedback-Posteingang
  };
}

route('GET', '/api/me', ({ p, lang }) => mePayload(p, lang));

// --- Aktive Sitzungen des eigenen Discord-Kontos (nur Hashes gespeichert; Kennungen in der Liste sind davon abgeleitet) ---
function requireUserSession(p) {
  if (p.kind !== 'user') throw new HttpError(400, k('api.sessions.keyOnly'));
}
route('GET', '/api/me/sessions', ({ p }) => {
  requireUserSession(p);
  return { sessions: auth.listSessions(p.session.userId, p.session) };
});
route('DELETE', '/api/me/sessions/:sessId', ({ p, params }) => {
  requireUserSession(p);
  // Nur Sitzungen desselben Kontos – fremde Kennungen finden schlicht nichts
  if (!auth.dropUserSessions(p.session.userId, params.sessId)) throw new HttpError(404, k('api.http.notFound'));
  return { sessions: auth.listSessions(p.session.userId, p.session) };
});
route('POST', '/api/me/sessions/logout-others', ({ p }) => {
  requireUserSession(p);
  const removed = auth.dropUserSessions(p.session.userId, null, p.session);
  return { removed, sessions: auth.listSessions(p.session.userId, p.session) };
});
route('POST', '/api/me/refresh', async ({ p, lang }) => {
  if (p.kind === 'user') {
    try { await auth.refreshGuilds(p.session); } catch (err) {
      // Discord erkennt die Freigabe nicht mehr an → Sitzung beenden statt endlos Fehler zu liefern
      if (err instanceof auth.AuthError && err.code === 'abgelaufen') { auth.dropSession(p.session); throw new HttpError(401, k('api.auth.sessionExpired')); }
      if (err instanceof auth.AuthError) throw new HttpError(503, k(i18n.has(lang, 'api.auth.' + err.code) ? 'api.auth.' + err.code : 'api.auth.sonst'));
      throw err;
    }
  }
  for (const key of accessCache.keys()) if (p.kind === 'user' && key.startsWith(p.session.userId + ':')) accessCache.delete(key);
  return mePayload(p, lang);
});

// --- Feedback & Fragen an den Bot-Besitzer (Logik in features/feedback.js; je Nutzer, an keinen Server gebunden) ---
/** Bot-Besitzer = Besitzer-Schlüssel oder das Discord-Konto des App-Eigentümers. */
async function isFeedbackOwner(p) {
  if (p.kind === 'key') return true;
  const id = await feedback.ownerId(client);
  return Boolean(id) && p.session.userId === id;
}
async function requireFeedbackOwner(p) {
  if (!await isFeedbackOwner(p)) throw new HttpError(403, k('api.feedback.notOwner'));
}
route('GET', '/api/me/feedback', async ({ p }) => ({
  // Nur die eigenen Anfragen (der Schlüssel hat kein Discord-Konto → leer)
  items: p.kind === 'user' ? feedback.listFor(p.session.userId) : [],
  owner: await feedback.ownerInfo(client),
  isOwner: await isFeedbackOwner(p),
  canSend: p.kind === 'user',
  types: feedback.TYPES, minText: feedback.MIN_TEXT, maxText: feedback.MAX_FIRST,
}));
route('POST', '/api/me/feedback', async ({ p, body, lang }) => {
  if (p.kind !== 'user') throw new HttpError(400, k('api.feedback.keyOnly'));
  const type = body?.type === undefined || body?.type === null ? 'feedback' : body.type;
  const text = typeof body?.text === 'string' ? body.text.trim() : '';
  const problem = feedback.checkNew(type, text);
  if (problem) throw invalid(problem === 'badType' ? 'type' : 'text', k(`api.feedback.${problem}`, { max: feedback.MAX_FIRST }));
  // Optional ein Server: nur einer, auf dem der Bot ist und den der Nutzer kennt (Sitzungsliste oder Mitglied im Cache)
  let guild = null;
  const gid = body?.guildId;
  if (gid !== undefined && gid !== null && gid !== '') {
    const bg = typeof gid === 'string' && SNOWFLAKE.test(gid) ? client.guilds.cache.get(gid) : null;
    const known = bg && ((p.session.guilds ?? []).some((g) => g.id === gid) || bg.members?.cache?.has(p.session.userId));
    if (!known) throw invalid('guildId', k('api.feedback.badGuild'));
    guild = bg;
  }
  const limit = feedback.allow(p.session.userId);   // gemeinsam mit /feedback: 3/h je Nutzer, 30/h insgesamt
  if (limit) throw new HttpError(429, k(limit === 'user' ? 'api.feedback.limitUser' : 'api.feedback.limitTotal'));
  const u = p.session.user ?? {};
  const item = feedback.create({ user: { id: p.session.userId, username: u.username ?? '?' }, type, text, lang, guild, source: 'dashboard' });
  await feedback.notifyOwner(client, item);
  return { item: feedback.view(item), items: feedback.listFor(p.session.userId) };
});
// Posteingang des Besitzers
route('GET', '/api/owner/feedback', ({ url }) => {
  const s = url.searchParams.get('status');
  return feedback.listAll(feedback.STATUSES.includes(s) ? s : null);
}, { before: (ctx) => requireFeedbackOwner(ctx.p) });
route('POST', '/api/owner/feedback/:fbId/reply', async ({ params, body }) => {
  if (!feedback.get(params.fbId)) throw new HttpError(404, k('api.feedback.notFound'));
  const r = await feedback.ownerReply(client, params.fbId, typeof body?.text === 'string' ? body.text : '');
  if (r.error === 'notFound') throw new HttpError(404, k('api.feedback.notFound'));
  if (r.error) throw invalid('text', k(r.error === 'tooLong' ? 'api.feedback.tooLong' : 'api.feedback.empty', { max: feedback.MAX_TEXT }));
  return { item: feedback.view(r.item, { owner: true }), delivered: r.delivered };
}, { before: (ctx) => requireFeedbackOwner(ctx.p) });
route('POST', '/api/owner/feedback/:fbId/status', async ({ params, body }) => {
  const status = body?.status;
  if (status !== 'open' && status !== 'closed') throw invalid('status', k('api.feedback.badStatus'));
  const item = feedback.setStatus(params.fbId, status);
  if (!item) throw new HttpError(404, k('api.feedback.notFound'));
  await feedback.refreshOwnerMsgs(client, item);
  return { item: feedback.view(item, { owner: true }) };
}, { before: (ctx) => requireFeedbackOwner(ctx.p) });

route('GET', '/api/status', ({ p, lang }) => ({
  bot: {
    tag: client.user.tag, id: client.user.id, avatar: client.user.displayAvatarURL({ size: 128 }),
    ping: client.ws.ping, uptime: client.uptime,
    // Wie viele Server der Bot hat und technische Details sieht nur der Bot-Besitzer
    guilds: p.kind === 'key' ? client.guilds.cache.size : null,
  },
  meta: {
    platforms: Object.keys(PLATFORMS).map((key) => ({ key, label: typeof dealFormat.settingLabel === 'function' ? dealFormat.settingLabel(key, lang) : PLATFORMS[key].label })),
    stores: Object.entries(STORES).map(([key, s]) => ({ key, label: s.label })),
    dealSources: dealSources.list(lang),
    socialPlatforms: socialProviders.describe(lang),
    counterTypes: Object.keys(counters.TYPES).map((key) => ({ key, label: counterLabel(key, lang), template: counterTemplate(key, lang) })),
    actions: actionLabels(lang),
    dealIntervalMin: Math.max(10, Number(process.env.DEAL_INTERVAL_MIN) || 30),
    timezone: TZ,
    // Auswahl für die Seite „Anpassung“ (Ländernamen setzt die Oberfläche per Intl.DisplayNames in ihre Sprache)
    regions: Object.entries(guildprefs.REGIONS).map(([key, r]) => ({ key, country: r.country, currency: r.currency, tz: r.tz })),
    modules: modulesLib.list(lang).map(({ key, label, description, commands }) => ({ key, label, description, commands })),
    ...(p.kind === 'key' ? { node: process.version, discordjs: djsVersion, memoryMb: Math.round(process.memoryUsage().rss / 1048576) } : {}),
  },
}));

route('GET', '/api/guilds/:gid', (ctx) => payload(ctx), { access: 'any' });

/** Strafe → eigenes Recht, das der Handelnde dafür braucht (Schlüssel aus PermissionFlagsBits). */
const ACTION_PERM = { ban: 'BanMembers', softban: 'BanMembers', kick: 'KickMembers', timeout: 'ModerateMembers', delete: 'ManageMessages', quarantine: 'ManageRoles' };
const actionPerm = (action) => {
  if (!Object.hasOwn(ACTION_PERM, action)) throw new Error(`Unbekannte Strafe: ${String(action).slice(0, 20)}`);
  return ACTION_PERM[action];
};

/**
 * Prüft, ob das handelnde Mitglied die Einstellungen überhaupt setzen darf – gemessen an seinen eigenen Discord-Rechten.
 * „Server verwalten“ allein reicht nicht, um über den Bot Rollen zu verteilen, Leute zu bannen, alle anzupingen oder
 * fremde Kanäle mitzulesen. Geprüft wird nur, was sich gegenüber dem gespeicherten Stand ändert.
 * @returns {Record<string,string>} Feld → Fehlermeldung
 */
function policyErrors(ctx, section, changes, cfg) {
  const { guild, member } = ctx;
  const lang = ctx.lang ?? i18n.DEFAULT_LANG;
  const tt = i18n.T(lang);
  const errors = {};
  const role = (id) => guild.roles.cache.get(id);
  const differs = (a, b) => JSON.stringify(a ?? null) !== JSON.stringify(b ?? null);
  const first = (list) => list.find(Boolean) ?? null;
  // perm = Schlüssel aus PermissionFlagsBits
  const need = (field, perm) => {
    if (!Object.hasOwn(PermissionFlagsBits, perm)) throw new Error(`Unbekanntes Recht: ${perm}`);
    if (!errors[field] && !actorHas(ctx, PermissionFlagsBits[perm])) errors[field] = tt('api.access.needPerm', { perms: permList([perm], lang), note: '' });
  };
  const grant = (field, ids, known) => {
    const problem = first(ids.filter((id) => !known.includes(id)).map((id) => rolePolicy.grantProblem(role(id), member, lang)));
    if (problem) errors[field] = problem + '.';
  };
  const ping = (field, ids, known, channel = null) => {
    const problem = first(ids.filter((id) => id && !known.includes(id)).map((id) => rolePolicy.pingProblem(role(id), member, channel, lang)));
    if (problem) errors[field] = problem + '.';
  };
  const cantWrite = (ch) => tt('api.access.cantWriteIn', { channel: ch.name });

  if (section === 'welcome' && changes.autoroles) grant('autoroles', changes.autoroles, cfg.welcome.autoroles);
  if (section === 'verify' && changes.roleId) grant('roleId', [changes.roleId], [cfg.verify.roleId]);
  // Belohnung gilt als neu, wenn Rolle ODER Level neu ist – sonst ließe sich eine Rolle von Level 50 auf 1 holen
  if (section === 'leveling' && changes.rewards) {
    const old = new Set(cfg.leveling.rewards.map((r) => `${r.roleId}:${r.level}`));
    grant('rewards', changes.rewards.filter((r) => !old.has(`${r.roleId}:${r.level}`)).map((r) => r.roleId), []);
  }
  // Kanäle, in die der Bot im Auftrag schreibt: nur mit eigenem Schreibrecht dort
  const CHANNEL_FIELDS = {
    general: ['logChannel', 'messageLogChannel'], welcome: ['channelId', 'leaveChannelId'], leveling: ['announceChannelId'],
    socials: ['channelId', 'liveChannelId'], deals: ['freeChannelId', 'dealsChannelId'], starboard: ['channelId'], lfg: ['channelId'], suggestions: ['channelId'],
    // Erweiterungen: Alarm-/Log-Kanäle und Kanäle, in die der Bot postet oder Threads anlegt
    antinuke: ['alertChannelId'], nativeAutomod: ['alertChannelId'], quarantine: ['channelId'], invites: ['logChannelId'],
    appeals: ['channelId'], modmail: ['channelId'], birthdays: ['channelId'],
  };
  const current = section === 'general' ? cfg : cfg[section];
  for (const field of CHANNEL_FIELDS[section] ?? []) {
    const id = changes[field];
    if (!id || id === current?.[field] || errors[field]) continue;
    const ch = guild.channels.cache.get(id);
    if (ch && !actorHas(ctx, [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages], ch)) {
      errors[field] = cantWrite(ch);
    }
  }

  if (section === 'deals') {
    if (changes.pingRole) ping('pingRole', [changes.pingRole], [cfg.deals.pingRole]);
    if (changes.dealPingRole) ping('dealPingRole', [changes.dealPingRole], [cfg.deals.dealPingRole]);
    if (changes.platformRoles) ping('platformRoles', Object.values(changes.platformRoles), Object.values(cfg.deals.platformRoles ?? {}));
    // Selbstwahl: der Bot pingt die (nicht erwähnbaren) Quellen-Rollen im Auftrag → nur, wer selbst alle Rollen erwähnen darf
    if (changes.selfSelect?.pingOnPost === true && !cfg.deals.selfSelect?.pingOnPost) need('selfSelect', 'MentionEveryone');
  }
  if (section === 'socials' && changes.pingRole) ping('pingRole', [changes.pingRole], [cfg.socials.pingRole]);
  if (section === 'scheduled' && changes.items) {
    for (const it of changes.items) {
      const old = cfg.scheduled.items.find((x) => x.id === it.id);
      const ch = guild.channels.cache.get(it.channelId);
      if (ch && (!old || old.channelId !== it.channelId) && !actorHas(ctx, [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages], ch)) {
        errors.items = cantWrite(ch); break;
      }
      if (it.roleId && (!old || old.roleId !== it.roleId)) {
        const problem = rolePolicy.pingProblem(role(it.roleId), member, ch, lang);
        if (problem) { errors.items = problem + '.'; break; }
      }
    }
  }

  // Strafen: Wer den Bot bannen, kicken oder stummschalten lässt, muss das auf dem Server selbst dürfen
  if (section === 'honeypot') {
    const next = { ...cfg.honeypot, ...changes };
    // Der Köder-Kanal darf kein Kanal sein, in den Discord oder neue Mitglieder von selbst schreiben
    if (changes.channelId && [guild.systemChannelId, guild.rulesChannelId, guild.publicUpdatesChannelId].includes(changes.channelId)) {
      errors.channelId = tt('api.policy.honeypotSystemChannel');
    }
    const touched = ['enabled', 'channelId', 'action'].some((key) => key in changes && differs(changes[key], cfg.honeypot[key]));
    if (touched && next.enabled) need(changes.action !== undefined ? 'action' : 'enabled', actionPerm(next.action));
  }
  if (section === 'automod') {
    const next = { ...cfg.automod, ...changes };
    if ('enabled' in changes && changes.enabled && !cfg.automod.enabled) need('enabled', actionPerm('delete'));
    if ('compromisedAction' in changes && differs(changes.compromisedAction, cfg.automod.compromisedAction)) need('compromisedAction', actionPerm(next.compromisedAction));
    if ('minAccountAgeDays' in changes && changes.minAccountAgeDays > 0 && differs(changes.minAccountAgeDays, cfg.automod.minAccountAgeDays)) need('minAccountAgeDays', actionPerm('kick'));
  }
  if (section === 'moderation' && changes.warnActions && differs(changes.warnActions, cfg.moderation.warnActions)) {
    for (const a of changes.warnActions) need('warnActions', actionPerm(a.action));
  }
  // Raid-Schutz: Strafe nur mit dem passenden eigenen Recht; Lockdown ändert Kanal-Freigaben
  if (section === 'antiraid') {
    const next = { ...cfg.antiraid, ...changes };
    const touched = ['enabled', 'action'].some((key) => key in changes && differs(changes[key], cfg.antiraid[key]));
    if (touched && next.enabled && next.action !== 'none') need(changes.action !== undefined ? 'action' : 'enabled', actionPerm(next.action));
    if (changes.lockdown && !cfg.antiraid.lockdown) {
      need('lockdown', 'ManageChannels');
      need('lockdown', 'ManageRoles');
    }
    if (changes.alertRole) ping('alertRole', [changes.alertRole], [cfg.antiraid.alertRole]);
  }
  if (section === 'voice' && changes.createChannelId && differs(changes.createChannelId, cfg.voice.createChannelId)) {
    need('createChannelId', 'ManageChannels');
  }
  if (section === 'lfg' && changes.pingRole) ping('pingRole', [changes.pingRole], [cfg.lfg.pingRole]);
  // Log-Kanäle zeigen Inhalte aus Kanälen, die man selbst vielleicht nicht sehen darf
  if (section === 'general') {
    if (changes.messageLogChannel && differs(changes.messageLogChannel, cfg.messageLogChannel)) need('messageLogChannel', 'Administrator');
    if (changes.logChannel && differs(changes.logChannel, cfg.logChannel)) need('logChannel', 'ViewAuditLog');
  }
  // Support-Rollen lesen alle Tickets mit
  if (section === 'tickets' && changes.supportRoles && changes.supportRoles.some((id) => !cfg.tickets.supportRoles.includes(id))) {
    need('supportRoles', 'ManageRoles');
  }
  if (section === 'tickets' && changes.supportRoles?.some((id) => role(id)?.managed)) errors.supportRoles = tt('api.policy.appRole');
  if (section === 'tickets' && !errors.supportRoles && member && member.id !== guild.ownerId) {
    const high = changes.supportRoles?.filter((id) => !cfg.tickets.supportRoles.includes(id)).map(role).find((r) => r && r.position >= member.roles.highest.position);
    if (high) errors.supportRoles = tt('api.policy.notBelow', { role: high.name });
  }

  // ---- Erweiterungen ----
  // Rolle, die über anderen Rollen Rechte verteilt (Team-Rollen): „Rollen verwalten“ + unter der eigenen höchsten Rolle (wie Ticket-Support-Rollen)
  const teamRoles = (field, ids, known) => {
    const added = ids.filter((id) => !known.includes(id));
    if (!added.length) return;
    need(field, 'ManageRoles');
    if (errors[field]) return;
    if (added.some((id) => role(id)?.managed)) { errors[field] = tt('api.policy.appRole'); return; }
    if (member && member.id !== guild.ownerId) {
      const high = added.map(role).find((r) => r && r.position >= member.roles.highest.position);
      if (high) errors[field] = tt('api.policy.notBelow', { role: high.name });
    }
  };
  // Neue/geänderte Kanäle in Listen (Sticky, Auto-Thread, Auto-Veröffentlichen): eigene Rechte dort wie beim Slash-Befehl
  const listChannels = (field, list, oldList, perms, same = (a, b) => JSON.stringify(a) === JSON.stringify(b)) => {
    for (const it of list) {
      const old = oldList.find((x) => x?.channelId === it.channelId);
      if (old && same(old, it)) continue;
      const ch = guild.channels.cache.get(it.channelId);
      if (ch && !actorHas(ctx, perms.map((p) => PermissionFlagsBits[p]), ch)) {
        errors[field] = tt('api.access.needPermIn', { perms: permList(perms, lang), channel: ch.name, note: '' });
        return;
      }
    }
  };

  if (section === 'antinuke') {
    // Dieselbe Prüfung wie /antinuke: Whitelist nur Eigentümer, Abschwächen nur Eigentümer/Whitelist, Strafe/Alarm mit eigenem Recht
    const before = cfg.antinuke;
    const after = { ...before, ...changes, limits: { ...before.limits, ...(changes.limits ?? {}) } };
    const problem = antinuke.settingsProblem(member, guild, before, after, lang);
    if (problem) {
      const field = 'whitelist' in changes && differs(changes.whitelist, before.whitelist) ? 'whitelist'
        : Object.keys(changes).find((key) => differs(changes[key], before[key])) ?? Object.keys(changes)[0] ?? 'enabled';
      errors[field] = problem;
    }
  }
  if (section === 'quarantine') {
    if (changes.roleId) grant('roleId', [changes.roleId], [cfg.quarantine.roleId]);
    // Der Quarantäne-Kanal bekommt eigene Freigaben (Kanal-Berechtigungen) → „Rollen verwalten“ nötig
    if (changes.channelId && differs(changes.channelId, cfg.quarantine.channelId)) need('channelId', 'ManageRoles');
    if (changes.roleId && changes.roleId === guild.id) errors.roleId = tt('api.policy.everyoneRole');
  }
  if (section === 'stickyRoles') {
    if (changes.roles) grant('roles', changes.roles, cfg.stickyRoles.roles);
    if (changes.all && !cfg.stickyRoles.all) need('all', 'ManageRoles');
    // Abschalten lässt Strafrollen beim Wiederbeitreten verschwinden → nur, wer selbst Mitglieder stummschalten/Rollen verwalten darf
    for (const key of ['enabled', 'punishments']) if (key in changes && changes[key] === false && cfg.stickyRoles[key] !== false) { need(key, 'ModerateMembers'); need(key, 'ManageRoles'); }
  }
  if (section === 'nativeAutomod') {
    const next = { ...cfg.nativeAutomod, ...changes };
    const problem = nativeautomod.validate(next, lang);
    if (problem) errors[['keywords', 'allow', 'mentionLimit', 'alertChannelId'].find((key) => key in changes) ?? 'keywords'] = problem;
  }
  if (section === 'phishing' && changes.enabled === false && cfg.phishing.enabled !== false) need('enabled', actionPerm('delete'));
  // Weniger Backups behalten / automatische Backups aus löscht bzw. verhindert Sicherungen → wie Löschen nur Eigentümer/Administrator
  if (section === 'backups') {
    if ('keep' in changes && changes.keep < (Number(cfg.backups.keep) || 5)) need('keep', 'Administrator');
    if (changes.auto === 'off' && cfg.backups.auto !== 'off') need('auto', 'Administrator');
  }
  if (section === 'modmail' && changes.staffRoles) teamRoles('staffRoles', changes.staffRoles, cfg.modmail.staffRoles);
  if (section === 'appeals' && changes.enabled && !cfg.appeals.enabled) need('enabled', 'BanMembers');
  if (section === 'birthdays' && changes.roleId) grant('roleId', [changes.roleId], [cfg.birthdays.roleId]);
  if (section === 'sticky' && changes.items) listChannels('items', changes.items, cfg.sticky.items, ['ViewChannel', 'SendMessages', 'ManageMessages'],
    (a, b) => a.content === b.content && Boolean(a.embed) === Boolean(b.embed) && (a.every ?? 1) === (b.every ?? 1));
  if (section === 'autothread' && changes.channels) listChannels('channels', changes.channels, cfg.autothread.channels, ['ViewChannel', 'SendMessages', 'CreatePublicThreads', 'ManageChannels'],
    (a, b) => (a.name ?? null) === (b.name ?? null) && Number(a.archiveMinutes) === Number(b.archiveMinutes));
  if (section === 'autopublish' && changes.channels) listChannels('channels', changes.channels, cfg.autopublish.channels, ['ViewChannel', 'SendMessages', 'ManageMessages', 'ManageChannels'], () => true);
  // Dashboard-Zugriff vergeben: „Server verwalten“ + nur für Rollen unter der eigenen höchsten Rolle
  if (section === 'dashboardAccess' && changes.roles) {
    need('roles', 'ManageGuild');
    if (!errors.roles) {
      const old = cfg.dashboardAccess.roles ?? [];
      for (const e of changes.roles) {
        const r = role(e.roleId);
        if (!e.sections.length) { errors.roles = tt('api.policy.accessEmpty', { role: r?.name ?? '?' }); break; }
        const prev = old.find((x) => x?.roleId === e.roleId);
        if (prev && !differs([...prev.sections].sort(), [...e.sections].sort())) continue;
        if (!r || r.managed) { errors.roles = tt('api.policy.appRoleAccess'); break; }
        if (member && member.id !== guild.ownerId && r.position >= member.roles.highest.position) { errors.roles = tt('api.policy.notBelow', { role: r.name }); break; }
      }
    }
  }
  return errors;
}

/**
 * Nebenwirkungen nach dem Speichern: Discord-AutoMod-Regeln abgleichen (nativeAutomod), Freigaben des Quarantäne-Kanals setzen.
 * @returns {Promise<object>} Zusatzfelder für die Antwort (nativeSync, quarantineChannel)
 */
async function afterConfigSaved(ctx, section, changed) {
  const { guild, lang } = ctx;
  if (section === 'nativeAutomod' && changed.length) {
    const r = await nativeautomod.sync(guild, lang).catch((err) => ({ ok: false, error: errInfo(err), created: [], updated: [], deleted: [], skipped: [], errors: [] }));
    return { nativeSync: { ok: Boolean(r.ok), error: r.error ?? null, created: r.created, updated: r.updated, deleted: r.deleted, skipped: r.skipped, errors: r.errors } };
  }
  if (section === 'quarantine' && changed.includes('channelId') && store.guild(guild.id).quarantine.channelId) {
    return { quarantineChannel: await quarantine.applyChannel(guild).catch(() => false) };
  }
  return {};
}

route('PUT', '/api/guilds/:gid/config/:section', async (ctx) => {
  const { guild, params: { section }, body, lang } = ctx;
  const v = validateSection(section, body, validationContext(guild), lang);
  if (!v.ok) throw new HttpError(422, k('api.http.invalidValues'), { errors: v.errors });

  const cfg = store.guild(guild.id);
  const errors = policyErrors(ctx, section, v.changes, cfg);
  const tt = i18n.T(lang);
  if (section === 'leveling') {
    const next = { ...cfg.leveling, ...v.changes };
    if (next.xpMax < next.xpMin) errors.xpMax = tt('api.config.xpMax');
    if (next.announce === 'fixed' && !next.announceChannelId) errors.announceChannelId = tt('api.config.announceChannel');
  }
  if (section === 'honeypot') {
    const next = { ...cfg.honeypot, ...v.changes };
    if (next.enabled && !next.channelId) errors.channelId = tt('api.config.honeypotChannel');
  }
  if (section === 'starboard') {
    const next = { ...cfg.starboard, ...v.changes };
    if (next.enabled && !next.channelId) errors.channelId = tt('api.config.starboardChannel');
  }
  if (section === 'scheduled') {
    for (const it of v.changes.items ?? []) {
      const ch = guild.channels.cache.get(it.channelId);
      if (!ch?.permissionsFor(guild.members.me)?.has([PermissionFlagsBits.SendMessages, PermissionFlagsBits.EmbedLinks])) { errors.items = tt('api.channel.botMissingWrite', { channel: ch?.name ?? '?' }); break; }
      if (!it.title && !it.text) { errors.items = tt('api.config.scheduledEmpty'); break; }
    }
  }
  // Erweiterungen: was die Features selbst verlangen
  for (const [sec, field] of [['appeals', 'channelId'], ['modmail', 'channelId']]) {
    if (section !== sec) continue;
    const next = { ...cfg[sec], ...v.changes };
    if (next.enabled && !next[field] && !errors[field]) errors[field] = tt('api.config.needChannel');
  }
  if (section === 'autopublish') {
    const bad = (v.changes.channels ?? []).map((it) => guild.channels.cache.get(it.channelId)).find((ch) => ch && ch.type !== ChannelType.GuildAnnouncement);
    if (bad) errors.channels = tt('api.config.mustAnnouncement', { channel: bad.name });
  }
  if (section === 'sticky') {
    for (const it of v.changes.items ?? []) {
      const ch = guild.channels.cache.get(it.channelId);
      if (!ch?.permissionsFor(guild.members.me)?.has([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, ...(it.embed ? [PermissionFlagsBits.EmbedLinks] : [])])) {
        errors.items = tt('api.channel.botMissingWrite', { channel: ch?.name ?? '?' }); break;
      }
    }
  }
  if (Object.keys(errors).length) throw new HttpError(422, k('api.http.invalidValues'), { errors });

  // Objekt-Felder (deals.style, welcome.card) werden zusammengeführt – verglichen wird mit dem Stand danach
  const changed = Object.keys(v.changes).filter((key) => JSON.stringify(currentValue(cfg, section, key)) !== JSON.stringify(nextValue(cfg, section, key, v.changes[key])));
  applyChanges(cfg, section, v.changes);
  store.save();
  // Titel in der (ggf. gerade neu gewählten) Server-Sprache
  if (changed.length) ev(ctx, 'configChanged', (l) => ({ section: i18n.t(l, 'api.sections.' + section) }), [['fields', changed.join(', ')]]);
  const extra = await afterConfigSaved(ctx, section, changed);
  return { ...payload(ctx), ...extra };
}, { access: (ctx) => sectionView(ctx.params.section) });

// --- Vorschau der Bild-Begrüßungskarte mit den (noch nicht gespeicherten) Werten aus dem Formular ---
// Gezeichnet für den angemeldeten Nutzer (Besitzer-Schlüssel: für den Bot selbst). Fremde Hintergrundbilder lädt
// lib/welcomecard nur über net.getBuffer (keine LAN-Ziele, 5 MB, 4096 px). Antwort als data-URL (CSP: img-src data:).
route('POST', '/api/guilds/:gid/welcome/preview', async (ctx) => {
  const { guild, body, lang } = ctx;
  const saved = store.guild(guild.id).welcome.card;
  let card = { ...saved };
  if (body?.card !== undefined) {
    const r = checkRule(SCHEMA.welcome.card, body.card, validationContext(guild), lang);
    if (r.error) throw invalid('card', r.error);
    card = { ...card, ...r.value };
  }
  const kind = body?.kind === 'leave' ? 'leave' : 'welcome';
  const member = ctx.member ?? guild.members.me;
  if (!member) throw new HttpError(503, k('api.http.notReady'));
  let buf;
  try {
    buf = await welcome.renderCard(member, kind, i18n.guildLang(guild), card, { strict: true });
  } catch (err) {
    console.warn('[dashboard] Vorschau der Begrüßungskarte:', errInfo(err));
    throw new HttpError(422, k('api.welcome.previewFailed'));
  }
  return { image: 'data:image/png;base64,' + buf.toString('base64'), bytes: buf.length };
}, { access: 'welcome', before: (ctx) => rateLimit(`wcprev:${ctx.p.id}`, 20, 60000, k('api.welcome.previewRate')) });

// --- Bot-Profil auf diesem Server (Spitzname, Info, Avatar, Banner) ---
/* lib/appearance.js (Bereich Kern) setzt das Profil über guild.members.editMe. Fehlt die Datei noch, antwortet die Route mit 503.
   Für Tests lässt sich das Modul über _test.setAppearanceLib ersetzen. */
let appearanceOverride = null;
function appearanceLib() {
  if (appearanceOverride) return appearanceOverride;
  try { return require('../lib/appearance'); } catch (err) {
    if (err?.code === 'MODULE_NOT_FOUND' && String(err.message).includes('appearance')) return null;
    throw err;
  }
}
const IMAGE_TYPES = ['png', 'jpeg', 'gif', 'webp'];
/** Erkennt das Bildformat an den ersten Bytes (die Angabe im data-URI allein genügt nicht). */
function sniffImage(buf) {
  if (buf.length >= 8 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'png';
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'jpeg';
  if (buf.length >= 6 && /^GIF8[79]a$/.test(buf.subarray(0, 6).toString('latin1'))) return 'gif';
  if (buf.length >= 12 && buf.subarray(0, 4).toString('latin1') === 'RIFF' && buf.subarray(8, 12).toString('latin1') === 'WEBP') return 'webp';
  return null;
}
/** Bild als data-URI prüfen: png/jpeg/gif/webp, Inhalt passt zum Typ, höchstens 2 MB. @returns {string|object} Wert oder Fehler k(…) */
function checkImage(v) {
  if (typeof v !== 'string' || v.length > APPEARANCE_MAX_BODY) return { error: k('api.appearance.imageType') };
  const m = /^data:image\/(png|jpeg|gif|webp);base64,([A-Za-z0-9+/]+={0,2})$/.exec(v);
  if (!m || !IMAGE_TYPES.includes(m[1])) return { error: k('api.appearance.imageType') };
  const b64 = m[2];
  const bytes = Math.floor((b64.length * 3) / 4) - (b64.endsWith('==') ? 2 : b64.endsWith('=') ? 1 : 0);
  if (bytes > IMAGE_MAX_BYTES) return { error: k('api.appearance.imageSize', { mb: IMAGE_MAX_BYTES / 1048576 }) };
  if (sniffImage(Buffer.from(b64.slice(0, 32), 'base64')) !== m[1]) return { error: k('api.appearance.imageType') };
  return { value: v };
}
/**
 * Körper für PUT /appearance prüfen. Fehlt ein Feld = unverändert, null = zurücksetzen.
 * @returns {{ value: object, errors: Record<string, object> }}
 */
function checkAppearance(body) {
  const value = {}, errors = {};
  const textField = (key, max) => {
    const v = body[key];
    if (v === null) { value[key] = null; return; }
    if (typeof v !== 'string') { errors[key] = k('api.appearance.text', { max }); return; }
    const s = v.replace(/\r\n/g, '\n').trim();
    if ([...s].length > max) { errors[key] = k('api.appearance.text', { max }); return; }   // Zeichen wie bei Discord (Emoji = 1)
    value[key] = s || null;
  };
  for (const key of Object.keys(body)) {
    if (key === 'nick') textField('nick', 32);
    else if (key === 'bio') textField('bio', 190);
    else if (key === 'avatar' || key === 'banner') {
      if (body[key] === null) { value[key] = null; continue; }
      const r = checkImage(body[key]);
      if (r.error) errors[key] = r.error; else value[key] = r.value;
    } else errors[key.slice(0, 40)] = k('api.schema.unknownField');
  }
  if (!Object.keys(errors).length && !Object.keys(value).length) errors._ = k('api.appearance.nothing');
  return { value, errors };
}

route('PUT', '/api/guilds/:gid/appearance', async (ctx) => {
  const { guild, lang } = ctx;
  const { value, errors } = checkAppearance(ctx.body ?? {});
  if (Object.keys(errors).length) throw new HttpError(422, k('api.http.invalidValues'), { errors });
  // Einen fremden Spitznamen ändern darf in Discord nur, wer „Spitznamen verwalten“ hat – für den Bot gilt dasselbe
  if ('nick' in value && value.nick !== (guild.members.me?.nickname ?? null)) requireActor(ctx, ['ManageNicknames']);
  const lib = appearanceLib();
  if (!lib || typeof lib.apply !== 'function') throw new HttpError(503, k('api.appearance.unavailable'));
  const gl = i18n.guildLang(guild);
  const r = await lib.apply(guild, value, i18n.t(gl, 'api.appearance.reason', { name: actorName(ctx.p, gl) }));
  if (!r?.ok) {
    // Fehler aus lib/appearance: Kürzel (ERRORS) → Text über errorText in der Sprache der Anfrage; field = betroffenes Feld
    const msg = typeof r?.error === 'string' && typeof lib.errorText === 'function' ? lib.errorText(r.error, lang) : k('api.appearance.failed');
    const status = r?.error === 'rateLimited' ? 429 : r?.error === 'noNickPermission' || r?.error === 'noPermission' ? 403 : 400;
    throw new HttpError(status, msg, typeof r?.field === 'string' && Object.hasOwn(value, r.field) ? { errors: { [r.field]: msg } } : undefined);
  }
  const what = Object.keys(value).map((f) => i18n.t(gl, 'api.ev.field.' + f) + (value[f] === null ? ' ' + i18n.t(gl, 'api.ev.reset') : ''));
  ev(ctx, 'appearanceChanged', {}, [['fields', what.join(', ')]]);
  return payload(ctx);
}, {
  maxBody: APPEARANCE_MAX_BODY,
  // Bremse vor dem Lesen des (großen) Körpers: 10 Änderungen je Stunde, Anmeldung und Server
  before: (ctx) => rateLimit(`appearance:${ctx.p.id}:${ctx.guild.id}`, 10, 3600000, k('api.appearance.rate')),
});

route('POST', '/api/guilds/:gid/honeypot/channel', async (ctx) => {
  const { guild, body } = ctx;
  requireModule(ctx, 'protection');
  const name = String(body?.name ?? 'honeypot').trim().toLowerCase().replace(/\s+/g, '-').slice(0, 90) || 'honeypot';
  if (!guild.members.me.permissions.has(PermissionFlagsBits.ManageChannels)) throw new HttpError(400, k('api.channel.botMissingManageChannels'));
  requireActor(ctx, ['ManageChannels']);
  const hp = store.guild(guild.id).honeypot;
  requireActor(ctx, [actionPerm(hp.action)]);
  if (hp.channelId && guild.channels.cache.has(hp.channelId)) throw new HttpError(400, k('api.honeypot.exists'));
  const ch = await honeypot.createChannel(guild, name);
  Object.assign(store.guild(guild.id).honeypot, { enabled: true, channelId: ch.id });
  store.save();
  ev(ctx, 'honeypotCreated', { channel: ch.name });
  return payload(ctx);
}, { access: 'honeypot' });

route('POST', '/api/guilds/:gid/deals/run', async (ctx) => {
  const { guild } = ctx;
  requireModule(ctx, 'deals');
  const cfg = store.guild(guild.id).deals;
  if (!dealfeed.hasTargets(cfg)) throw new HttpError(400, cfg.mode === 'self-select' ? i18n.t(ctx.lang, 'deals.self.err.noRoles') : k('api.deals.noChannel'));
  return dealfeed.runForGuild(guild);
}, { access: 'deals' });

// --- Deal-Modus „Selbstwahl“: Kanäle/Rollen je Quelle, Auswahl-Panel, Aufräumen (Logik in features/dealpick.js) ---
/** dealpick-Fehler (PickError) → 400 mit Text in der Sprache der Anfrage */
async function pickAction(ctx, fn) {
  try { return await fn(); } catch (err) {
    if (err instanceof dealpick.PickError) throw new HttpError(err.code === 'busy' ? 429 : 400, dealpick.errText(err, ctx.lang));
    throw err;
  }
}
function requireSelfSelect(ctx) {
  requireModule(ctx, 'deals');
  if (store.guild(ctx.guild.id).deals.mode !== 'self-select') throw new HttpError(400, k('api.deals.needSelf'));
}
route('POST', '/api/guilds/:gid/deals/self/sync', async (ctx) => {
  requireSelfSelect(ctx);
  requireActor(ctx, ['ManageChannels', 'ManageRoles']);   // Kanäle und Rollen entstehen im Auftrag des Nutzers
  rateLimit(`dealsync:${ctx.guild.id}`, 5, 60000);
  const report = await pickAction(ctx, () => dealpick.sync(ctx.guild));
  ev(ctx, 'dealsSynced', {}, [['channels', String(report.createdChannels.length)], ['roles', String(report.createdRoles.length)]]);
  return { ...payload(ctx), sync: { ...report, text: dealpick.syncText(report, ctx.lang) } };
}, { access: 'deals' });
route('POST', '/api/guilds/:gid/deals/self/panel', async (ctx) => {
  requireSelfSelect(ctx);
  rateLimit(`dealpanel:${ctx.guild.id}`, 10, 60000);
  const ch = await textChannel(ctx.guild, typeof ctx.body?.channelId === 'string' && SNOWFLAKE.test(ctx.body.channelId) ? ctx.body.channelId : null);
  requireCanPost(ctx, ch);
  const r = await pickAction(ctx, () => dealpick.postPanel(ctx.guild, ch));
  ev(ctx, 'dealsPanel', {}, [['channel', `<#${ch.id}>`]]);
  return { ...payload(ctx), panel: { channelId: ch.id, messageId: r.messageId, updated: r.updated } };
}, { access: 'deals' });
route('POST', '/api/guilds/:gid/deals/self/cleanup', async (ctx) => {
  requireModule(ctx, 'deals');
  requireActor(ctx, ['ManageChannels', 'ManageRoles']);
  if (ctx.body?.confirm !== true) throw new HttpError(400, k('api.deals.confirm'));
  rateLimit(`dealclean:${ctx.guild.id}`, 5, 60000);
  const r = await pickAction(ctx, () => dealpick.cleanup(ctx.guild));
  ev(ctx, 'dealsCleanup', {}, [['channels', String(r.channels)], ['roles', String(r.roles)]]);
  return { ...payload(ctx), cleanup: r };
}, { access: 'deals' });

route('GET', '/api/guilds/:gid/events', ({ guild }) => store.events(guild.id), { access: 'activity' });

// --- Statistiken ---
const memberFetchAt = new Map();
route('GET', '/api/guilds/:gid/stats', async ({ guild, url, lang }) => {
  const days = [7, 30, 90].includes(Number(url.searchParams.get('days'))) ? Number(url.searchParams.get('days')) : 30;
  const s = stats.summary(guild.id, days);
  // Menschen/Bots zählen – volle Mitgliederliste höchstens alle 10 Minuten laden
  if (guild.members.cache.size < guild.memberCount && Date.now() - (memberFetchAt.get(guild.id) ?? 0) > 600000 && guild.memberCount <= 25000) {
    memberFetchAt.set(guild.id, Date.now());
    await guild.members.fetch().catch(() => {});
  }
  await preloadMembers(guild, s.topUsers.map(([id]) => id));
  const topUsers = [];
  for (const [id, n] of s.topUsers) topUsers.push({ ...(await resolveUser(id, guild, lang)), count: n, level: leveling.rank(guild.id, id).level });
  const bots = guild.members.cache.filter((m) => m.user.bot).size;
  const complete = guild.members.cache.size >= guild.memberCount;
  return {
    ...s,
    topUsers,
    topChannels: s.topChannels.map(([id, n]) => ({ id, name: guild.channels.cache.get(id)?.name ?? i18n.t(lang, 'api.deletedChannel'), count: n })),
    topCommands: s.topCommands.map(([name, n]) => ({ name, count: n })),
    server: {
      members: guild.memberCount, humans: complete ? guild.memberCount - bots : null, bots: complete ? bots : null,
      textChannels: guild.channels.cache.filter((c) => TEXT_TYPES.has(c.type)).size,
      voiceChannels: guild.channels.cache.filter((c) => c.type === ChannelType.GuildVoice || c.type === ChannelType.GuildStageVoice).size,
      categories: guild.channels.cache.filter((c) => c.type === ChannelType.GuildCategory).size,
      roles: guild.roles.cache.size - 1, emojis: guild.emojis.cache.size, boosts: guild.premiumSubscriptionCount ?? 0, boostTier: guild.premiumTier,
      createdAt: guild.createdTimestamp, timezone: guildprefs.timezone(guild),
    },
  };
}, { access: 'stats' });

// --- Verwarnungen ---
route('GET', '/api/guilds/:gid/warnings', async ({ guild, lang }) => {
  const out = [];
  for (const [userId, list] of Object.entries(store.allWarnings(guild.id))) {
    if (!list.length) continue;
    const user = await resolveUser(userId, guild, lang);
    const items = [];
    for (const w of list) items.push({ ...w, mod: (await resolveUser(w.modId, guild, lang)).tag });
    out.push({ user, warnings: items.sort((a, b) => b.at - a.at) });
  }
  return out.sort((a, b) => b.warnings.length - a.warnings.length || b.warnings[0].at - a.warnings[0].at);
}, { access: 'moderation' });

async function removeWarnings(ctx, wid) {
  const { guild, params: { uid } } = ctx;
  requireActor(ctx, ['ModerateMembers']);
  // wie /verwarnung-entfernen: eigene Verwarnungen löscht nur der Besitzer
  if (ctx.member && uid === ctx.member.id && uid !== guild.ownerId) throw new HttpError(403, k('api.warnings.own'));
  const all = store.allWarnings(guild.id);
  const list = Object.hasOwn(all, uid) ? all[uid] : null;   // nichts anlegen, nur Vorhandenes ändern
  if (!Array.isArray(list) || !list.length) throw new HttpError(404, k('api.warnings.noneFound'));
  const before = list.length;
  if (wid) {
    const idx = list.findIndex((w) => w.id === wid);
    if (idx === -1) throw new HttpError(404, k('api.warnings.notFound'));
    list.splice(idx, 1);
  } else list.length = 0;
  store.save();
  const user = await client.users.fetch(uid).catch(() => ({ id: uid, username: uid }));
  const gl = i18n.guildLang(guild);   // Mod-Log lesen mehrere → Server-Sprache
  await modlog(guild, {
    title: i18n.t(gl, 'moderation.unwarn.title'), color: COLORS.ok, user, moderator: actorName(ctx.p, gl),
    fields: [[i18n.t(gl, 'modlog.f.removed'), String(before - list.length)]],
  });
  return { removed: before - list.length };
}
route('DELETE', '/api/guilds/:gid/warnings/:uid', (ctx) => removeWarnings(ctx, null), { access: 'moderation' });
route('DELETE', '/api/guilds/:gid/warnings/:uid/:wid', (ctx) => removeWarnings(ctx, ctx.params.wid), { access: 'moderation' });

// --- Level ---
route('GET', '/api/guilds/:gid/levels', async ({ guild, lang }) => {
  const list = leveling.leaderboard(guild.id, 100);
  await preloadMembers(guild, list.map((u) => u.userId));
  const out = [];
  for (const u of list) out.push({ ...u, user: await resolveUser(u.userId, guild, lang) });
  return out;
}, { access: 'levels' });
route('PUT', '/api/guilds/:gid/levels/:uid', async (ctx) => {
  const xp = Number(ctx.body?.xp);
  if (!Number.isFinite(xp) || xp < 0 || xp > 1e9) throw invalid('xp', k('api.levels.xpRange'));
  // Nur für Mitglieder des Servers oder bereits vorhandene Einträge – sonst ließe sich die Datenbank mit beliebigen Kennungen füllen
  const member = await ctx.guild.members.fetch(ctx.params.uid).catch(() => null);
  if (!member && !Object.hasOwn(store.levels(ctx.guild.id), ctx.params.uid)) throw new HttpError(404, k('api.levels.noMember'));
  // Level-Belohnungen sind Rollen: XP von Hand setzen darf nur, wer selbst Rollen verwalten darf
  if (store.guild(ctx.guild.id).leveling.rewards.length) requireActor(ctx, ['ManageRoles'], null, 'api.access.rewardRolesNote');
  const r = leveling.setXp(ctx.guild.id, ctx.params.uid, xp);
  if (member) await leveling.applyRewards(member, r.level, store.guild(ctx.guild.id).leveling);
  ev(ctx, 'xpChanged', {}, [['member', `<@${ctx.params.uid}>`], ['new', i18n.t(i18n.guildLang(ctx.guild), 'api.ev.xpValue', { xp, level: r.level })]]);
  return r;
}, { access: 'levels' });
route('POST', '/api/guilds/:gid/levels/reset', (ctx) => {
  const uid = ctx.body?.userId ?? null;
  if (uid !== null && (typeof uid !== 'string' || !SNOWFLAKE.test(uid))) throw invalid('userId', k('api.levels.badUserId'));
  leveling.reset(ctx.guild.id, uid);
  ev(ctx, uid ? 'xpResetOne' : 'xpResetAll', {}, uid ? [['member', `<@${uid}>`]] : []);
  return { ok: true };
}, { access: 'levels' });

// --- Reaktionsrollen ---
route('POST', '/api/guilds/:gid/reactionroles', async (ctx) => {
  const { guild, body, lang } = ctx;
  requireModule(ctx, 'roles');
  const line = (i, error) => i18n.t(lang, 'api.rr.line', { n: i + 1, error });
  const mode = ['normal', 'unique', 'verify'].includes(body?.mode) ? body.mode : null;
  if (!mode) throw invalid('mode', k('api.rr.mode'));
  const title = String(body?.title ?? '').trim().slice(0, 256);
  const description = String(body?.description ?? '').trim().slice(0, 1500);
  const pairs = Array.isArray(body?.pairs) ? body.pairs : [];
  if (!pairs.length || pairs.length > 20) throw invalid('pairs', k('api.rr.pairs'));
  const seen = new Set();
  for (const [i, p] of pairs.entries()) {
    const err = reactionroles.emojiError(p?.emoji, guild, lang);
    if (err) throw invalid('pairs', line(i, err));
    const key = reactionroles.emojiKey(p.emoji);
    if (seen.has(key)) throw invalid('pairs', line(i, i18n.t(lang, 'api.rr.dupEmoji')));
    seen.add(key);
    const role = typeof p?.roleId === 'string' ? guild.roles.cache.get(p.roleId) : null;
    if (!role) throw invalid('pairs', line(i, i18n.t(lang, 'api.rr.pickRole')));
    const problem = rolePolicy.grantProblem(role, ctx.member, lang);
    if (problem) throw invalid('pairs', line(i, problem + '.'));
  }
  if (store.guild(guild.id).reactionRoles.messages.length >= MAX_REACTION_ROLE_MESSAGES) throw new HttpError(400, k('api.rr.max', { max: MAX_REACTION_ROLE_MESSAGES }));
  const ch = await textChannel(guild, body?.channelId);
  requireCanPost(ctx, ch);
  if (!ch.permissionsFor(guild.members.me).has([PermissionFlagsBits.AddReactions, PermissionFlagsBits.ReadMessageHistory])) throw new HttpError(400, k('api.channel.botMissingReactions', { channel: ch.name }));
  const color = /^#[0-9a-f]{6}$/i.test(body?.color ?? '') ? parseInt(body.color.slice(1), 16) : null;
  const r = await reactionroles.create(ch, { title, description, mode, color, pairs: pairs.map((p) => ({ emoji: String(p.emoji).trim(), roleId: p.roleId })) });
  ev(ctx, 'rrCreated', (l) => ({ title: title || i18n.t(l, 'api.rr.defaultTitle') }), [['channel', `<#${ch.id}>`], ['pairs', String(pairs.length)]]);
  return { ...payload(ctx), created: r };
}, { access: 'reactionroles' });
route('DELETE', '/api/guilds/:gid/reactionroles/:mid', async (ctx) => {
  const ok = await reactionroles.remove(ctx.guild, ctx.params.mid, ctx.url.searchParams.get('nachricht') === '1');
  if (!ok) throw new HttpError(404, k('api.http.notFound'));
  ev(ctx, 'rrRemoved');
  return payload(ctx);
}, { access: 'reactionroles' });

// --- Social Media ---
const platformLabel = (key, lang) => (typeof socialProviders.providerLabel === 'function' ? socialProviders.providerLabel(key, lang) : null)
  ?? (Object.hasOwn(socialProviders.PROVIDERS, key) ? socialProviders.PROVIDERS[key].label : key);
async function feedTargets(ctx, body, old = null) {
  const { guild } = ctx;
  const out = {};
  let ch = null;
  if ('channelId' in body) {
    ch = body.channelId ? await textChannel(guild, body.channelId) : null;
    if (ch && ch.id !== old?.channelId) requireCanPost(ctx, ch);
    out.channelId = ch?.id ?? null;
  }
  if ('pingRole' in body) {
    const r = body.pingRole;
    if (r && r !== 'none' && (typeof r !== 'string' || !guild.roles.cache.has(r))) throw invalid('pingRole', k('api.socials.roleNotFound'));
    if (r && r !== 'none' && r !== old?.pingRole) {
      const problem = rolePolicy.pingProblem(guild.roles.cache.get(r), ctx.member, ch, ctx.lang);
      if (problem) throw invalid('pingRole', problem + '.');
    }
    out.pingRole = r || null;
  }
  if ('message' in body) {
    if (typeof body.message !== 'string' || body.message.length > 500) throw invalid('message', k('api.socials.messageMax'));
    out.message = body.message.trim();
  }
  return out;
}
const addingFeed = new Set(); // je Server nur ein Hinzufügen gleichzeitig (Obergrenze und fremde Abrufe nicht parallel umgehbar)
route('POST', '/api/guilds/:gid/socials/feeds', async (ctx) => {
  requireModule(ctx, 'socials');
  const body = ctx.body ?? {};
  if (typeof body.platform !== 'string' || !Object.hasOwn(socialProviders.PROVIDERS, body.platform)) throw invalid('platform', k('api.socials.pickPlatform'));
  if (typeof body.input !== 'string' || !body.input.trim() || body.input.length > 300) throw invalid('input', k('api.socials.input'));
  if (addingFeed.has(ctx.guild.id)) throw new HttpError(429, k('api.socials.busy'));
  const targets = await feedTargets(ctx, { channelId: body.channelId, pingRole: body.pingRole });
  let feed;
  addingFeed.add(ctx.guild.id);
  try { feed = await socials.addFeed(ctx.guild.id, body.platform, body.input, { ...targets, lang: ctx.lang }); } catch (err) { throw invalid('input', socialProviders.localize?.(err, ctx.lang)?.message ?? err.message); } finally { addingFeed.delete(ctx.guild.id); }
  ev(ctx, 'feedAdded', (l) => ({ platform: platformLabel(feed.platform, l), name: feed.name }));
  return payload(ctx);
}, { access: 'socials' });
route('PUT', '/api/guilds/:gid/socials/feeds/:uid', async (ctx) => {
  const feed = socials.findFeed(ctx.guild.id, ctx.params.uid);
  if (!feed) throw new HttpError(404, k('api.http.notFound'));
  socials.updateFeed(ctx.guild.id, ctx.params.uid, await feedTargets(ctx, ctx.body ?? {}, feed));
  return payload(ctx);
}, { params: { uid: FEED_ID }, access: 'socials' });
route('DELETE', '/api/guilds/:gid/socials/feeds/:uid', (ctx) => {
  const feed = socials.findFeed(ctx.guild.id, ctx.params.uid);
  if (!feed || !socials.removeFeed(ctx.guild.id, ctx.params.uid)) throw new HttpError(404, k('api.http.notFound'));
  ev(ctx, 'feedRemoved', (l) => ({ platform: platformLabel(feed.platform, l), name: feed.name }));
  return payload(ctx);
}, { params: { uid: FEED_ID }, access: 'socials' });
route('POST', '/api/guilds/:gid/socials/feeds/:uid/test', async (ctx) => {
  requireModule(ctx, 'socials');
  rateLimit(`fetch:${ctx.guild.id}`, 6, 60000, k('api.http.rateFetch'));
  try { await socials.sendTest(ctx.guild, ctx.params.uid, ctx.lang); } catch (err) { throw new HttpError(400, socialProviders.localize?.(err, ctx.lang)?.message ?? err.message); }
  return payload(ctx);
}, { params: { uid: FEED_ID }, access: 'socials' });
route('POST', '/api/guilds/:gid/socials/check', async (ctx) => {
  const { guild, lang } = ctx;
  requireModule(ctx, 'socials');
  const cfg = store.guild(guild.id).socials;
  if (!cfg.channelId && !cfg.liveChannelId && !cfg.feeds.some((f) => f.channelId)) throw new HttpError(400, k('api.socials.noChannel'));
  rateLimit(`fetch:${guild.id}`, 6, 60000, k('api.http.rateFetch'));
  return { posted: await socials.checkGuild(guild), payload: payload(ctx) };
}, { access: 'socials' });

// --- Zähler-Kanäle ---
const counterLabel = (type, lang) => (typeof counters.label === 'function' ? counters.label(type, lang) : counters.TYPES[type].label);
const counterTemplate = (type, lang) => (typeof counters.defaultTemplate === 'function' ? counters.defaultTemplate(type, lang) : counters.TYPES[type].template);
const creatingCounter = new Set(); // Server, auf denen gerade ein Zähler entsteht (sonst umgehen gleichzeitige Anfragen die Obergrenze)
route('POST', '/api/guilds/:gid/counters', async (ctx) => {
  requireModule(ctx, 'counters');
  if (!ctx.guild.members.me.permissions.has(PermissionFlagsBits.ManageChannels)) throw new HttpError(400, k('api.channel.botMissingManageChannels'));
  requireActor(ctx, ['ManageChannels']);
  const type = ctx.body?.type, template = ctx.body?.template;
  if (typeof type !== 'string' || !Object.hasOwn(counters.TYPES, type)) throw invalid('type', k('api.counters.unknown'));
  if (template != null && (typeof template !== 'string' || template.length > 100)) throw invalid('template', k('api.counters.templateMax'));
  if (creatingCounter.has(ctx.guild.id)) throw new HttpError(429, k('api.counters.busy'));
  if (store.guild(ctx.guild.id).counters.items.length >= 10) throw new HttpError(400, k('api.counters.max'));
  creatingCounter.add(ctx.guild.id);
  try { await counters.create(ctx.guild, type, template, ctx.lang); } catch (err) { throw invalid('template', err.message); } finally { creatingCounter.delete(ctx.guild.id); }
  ev(ctx, 'counterCreated', {}, [['type', counterLabel(type, i18n.guildLang(ctx.guild))]]);
  return payload(ctx);
}, { access: 'counters' });
route('DELETE', '/api/guilds/:gid/counters/:cid', async (ctx) => {
  // Nur Kanäle, die wirklich als Zähler eingetragen sind – niemals irgendeinen Kanal mit dieser Kennung
  if (!store.guild(ctx.guild.id).counters.items.some((i) => i.channelId === ctx.params.cid)) throw new HttpError(404, k('api.http.notFound'));
  const withChannel = ctx.url.searchParams.get('kanal') === '1';
  if (withChannel) requireActor(ctx, ['ManageChannels']);
  const ok = await counters.remove(ctx.guild, ctx.params.cid, withChannel);
  if (!ok) throw new HttpError(404, k('api.http.notFound'));
  ev(ctx, withChannel ? 'counterDeleted' : 'counterRemoved');
  return payload(ctx);
}, { access: 'counters' });

// --- Geplante Nachrichten: Testversand ---
route('POST', '/api/guilds/:gid/scheduled/:sid/test', async (ctx) => {
  const { guild, params } = ctx;
  requireModule(ctx, 'scheduler');
  const it = store.guild(guild.id).scheduled.items.find((x) => x.id === params.sid);
  if (!it) throw new HttpError(404, k('api.scheduled.saveFirst'));
  const ch = guild.channels.cache.get(it.channelId);
  if (ch) requireCanPost(ctx, ch);
  if (it.roleId) {
    const problem = rolePolicy.pingProblem(guild.roles.cache.get(it.roleId), ctx.member, ch, ctx.lang);
    if (problem) throw new HttpError(403, problem + '.');
  }
  await scheduler.sendItem(guild, it);
  ev(ctx, 'scheduledTest', {}, ch ? [['channel', `<#${ch.id}>`]] : []);
  return { ok: true };
}, { access: 'scheduled' });

// --- Gewinnspiele ---
route('GET', '/api/guilds/:gid/giveaways', async ({ guild, lang }) => {
  const out = [];
  for (const [messageId, g] of Object.entries(store.giveaways)) {
    if (g.guildId !== guild.id) continue;
    const winners = [];
    for (const id of g.winnerIds) winners.push((await resolveUser(id, guild, lang)).tag);
    out.push({
      messageId, prize: g.prize, channel: guild.channels.cache.get(g.channelId)?.name ?? '?', channelId: g.channelId,
      endsAt: g.endsAt, ended: g.ended, entrants: g.entrants.length, winners: g.winners, winnerTags: winners,
      keys: g.keys?.length ?? 0, revealed: Object.keys(g.revealed ?? {}).length, conditions: Boolean(g.requirements || g.bonus),
      url: `https://discord.com/channels/${guild.id}/${g.channelId}/${messageId}`,
    });
  }
  return out.sort((a, b) => Number(a.ended) - Number(b.ended) || b.endsAt - a.endsAt);
}, { access: 'giveaways' });

route('POST', '/api/guilds/:gid/giveaways', async (ctx) => {
  const { guild, body, lang } = ctx;
  requireModule(ctx, 'giveaways');
  const prize = String(body?.prize ?? '').trim();
  if (!prize || prize.length > 200) throw invalid('prize', k('api.giveaways.prize'));
  const ms = parseDuration(body?.duration);
  if (!ms || ms < 60000 || ms > 30 * 86400000) throw invalid('duration', k('api.giveaways.duration'));
  const winners = Number(body?.winners ?? 1);
  if (!Number.isInteger(winners) || winners < 1 || winners > 20) throw invalid('winners', k('api.giveaways.winners'));
  const description = String(body?.description ?? '').trim().slice(0, 1000);
  const active = Object.values(store.giveaways).filter((g) => g.guildId === guild.id && !g.ended).length;
  if (active >= MAX_ACTIVE_GIVEAWAYS) throw new HttpError(400, k('api.giveaways.max', { max: MAX_ACTIVE_GIVEAWAYS }));
  // Optional: Bedingungen, Bonuslose, Keys
  const optRole = (field) => {
    const id = body?.[field];
    if (!id) return null;
    if (typeof id !== 'string' || id === guild.id || !guild.roles.cache.has(id)) throw invalid(field, k('api.giveaways.pickRole'));
    return id;
  };
  const optInt = (field, min, max, labelKey) => {
    const v = body?.[field];
    if (v === undefined || v === null || v === '') return null;
    const n = Number(v);
    if (!Number.isInteger(n) || n < min || n > max) throw invalid(field, k('api.giveaways.range', { label: i18n.t(lang, labelKey), min, max }));
    return n;
  };
  const requirements = { roleId: optRole('requiredRoleId'), minLevel: optInt('minLevel', 1, 500, 'api.giveaways.minLevel'), minDays: optInt('minDays', 1, 3650, 'api.giveaways.minDays') };
  if (requirements.minLevel && !store.guild(guild.id).leveling.enabled) throw invalid('minLevel', k('api.giveaways.levelingOff'));
  const bonusRoleId = optRole('bonusRoleId');
  const bonus = bonusRoleId ? { roleId: bonusRoleId, entries: optInt('bonusEntries', 2, 10, 'api.giveaways.bonusEntries') ?? 2 } : null;
  if (body?.keys !== undefined && typeof body.keys !== 'string') throw invalid('keys', k('api.giveaways.keysText'));
  if ((body?.keys ?? '').length > 2000) throw invalid('keys', k('api.giveaways.keysMax'));
  let keys;
  try { keys = giveaways.parseKeys(body?.keys ?? '', lang); } catch (err) { throw invalid('keys', err.message); }
  const ch = await textChannel(guild, body?.channelId);
  requireCanPost(ctx, ch);
  const msg = await giveaways.start(ch, {
    prize, description, durationMs: ms, winners, hostId: ctx.p.kind === 'user' ? ctx.p.session.userId : client.user.id,
    requirements, bonus, keys,
  });
  ev(ctx, 'gwStarted', { prize }, [['channel', `<#${ch.id}>`]]);
  return { messageId: msg.id };
}, { access: 'giveaways' });

route('POST', '/api/guilds/:gid/giveaways/:mid/end', async (ctx) => {
  const { guild, params: { mid } } = ctx;
  const g = Object.hasOwn(store.giveaways, mid) ? store.giveaways[mid] : null;
  if (!g || g.guildId !== guild.id) throw new HttpError(404, k('api.giveaways.notFound'));
  if (g.ended) throw new HttpError(400, k('api.giveaways.ended'));
  await giveaways.end(client, mid);
  ev(ctx, 'gwEnded', { prize: g.prize });
  return { ok: true };
}, { access: 'giveaways' });

route('POST', '/api/guilds/:gid/giveaways/:mid/reroll', async (ctx) => {
  const { guild, params: { mid } } = ctx;
  const g = Object.hasOwn(store.giveaways, mid) ? store.giveaways[mid] : null;
  if (!g || g.guildId !== guild.id) throw new HttpError(404, k('api.giveaways.notFound'));
  if (!g.ended) throw new HttpError(400, k('api.giveaways.running'));
  const fresh = await giveaways.reroll(client, mid, 1);
  if (!fresh?.length) throw new HttpError(400, k('api.giveaways.noMore'));
  ev(ctx, 'gwRerolled', { prize: g.prize });
  return { ok: true };
}, { access: 'giveaways' });

// --- Nachricht senden (Embed-Baukasten) ---
/** Discord-Grenzen für Embeds und Link-Knöpfe (https://discord.com/developers/docs/resources/message#embed-object-embed-limits). */
const EMBED_LIMITS = {
  title: 256, description: 4096, fields: 10, fieldName: 256, fieldValue: 1024, footer: 2048, author: 256, total: 6000,
  url: 2048, buttons: 5, buttonLabel: 80, buttonUrl: 512,
};
/**
 * Embed + Link-Knöpfe aus dem Körper prüfen. Ältere Form (title/text/image/color direkt im Körper) wird weiter angenommen.
 * @returns {{ embed: object, buttons: {label:string,url:string}[], errors: Record<string, object|string> }}
 */
function checkEmbed(body, lang = i18n.DEFAULT_LANG) {
  const src = body?.embed && typeof body.embed === 'object' && !Array.isArray(body.embed) ? body.embed
    : { title: body?.title, description: body?.text, image: body?.image, color: body?.color };
  const errors = {};
  const out = {};
  const str = (field, v, max) => {
    if (v === undefined || v === null || v === '') return null;
    if (typeof v !== 'string') { errors[field] = k('api.schema.text'); return null; }
    const s = v.replace(/\r\n/g, '\n').trim();
    if (s.length > max) { errors[field] = k('api.schema.maxChars', { max }); return null; }
    return s || null;
  };
  const url = (field, v, max = EMBED_LIMITS.url) => {
    if (v === undefined || v === null || v === '') return null;
    const r = checkRule({ t: 'httpsUrl', max, nullable: true }, v, null, lang);
    if (r.error) { errors[field] = r.error; return null; }
    return r.value;
  };
  const obj = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});
  out.title = str('title', src.title, EMBED_LIMITS.title);
  out.description = str('description', src.description, EMBED_LIMITS.description);
  out.url = url('url', src.url);
  if (src.color === undefined || src.color === null || src.color === '') out.color = null;
  else {
    const r = checkRule({ t: 'colorInt', nullable: true }, src.color, null, lang);
    if (r.error) errors.color = r.error; else out.color = r.value;
  }
  const author = obj(src.author);
  out.author = { name: str('authorName', author.name, EMBED_LIMITS.author), iconUrl: url('authorIcon', author.iconUrl), url: url('authorUrl', author.url) };
  const footer = obj(src.footer);
  out.footer = { text: str('footerText', footer.text, EMBED_LIMITS.footer), iconUrl: url('footerIcon', footer.iconUrl) };
  out.thumbnail = url('thumbnail', src.thumbnail);
  out.image = url('image', src.image);
  out.timestamp = src.timestamp === true;
  out.fields = [];
  const fields = src.fields ?? [];
  if (!Array.isArray(fields)) errors.fields = k('api.schema.list');
  else if (fields.length > EMBED_LIMITS.fields) errors.fields = k('api.schema.maxItems', { max: EMBED_LIMITS.fields });
  else {
    for (const [i, f] of fields.entries()) {
      const name = typeof f?.name === 'string' ? f.name.trim() : '';
      const value = typeof f?.value === 'string' ? f.value.replace(/\r\n/g, '\n').trim() : '';
      if (!name || !value) { errors.fields = k('api.message.fieldMissing', { n: i + 1 }); break; }
      if (name.length > EMBED_LIMITS.fieldName || value.length > EMBED_LIMITS.fieldValue) {
        errors.fields = k('api.message.fieldTooLong', { n: i + 1, name: EMBED_LIMITS.fieldName, value: EMBED_LIMITS.fieldValue }); break;
      }
      out.fields.push({ name, value, inline: f.inline === true });
    }
  }
  if (out.author.iconUrl && !out.author.name) errors.authorName = k('api.message.authorNameMissing');
  if (out.footer.iconUrl && !out.footer.text) errors.footerText = k('api.message.footerTextMissing');
  const total = [out.title, out.description, out.author.name, out.footer.text, ...out.fields.flatMap((f) => [f.name, f.value])]
    .reduce((n, s) => n + (s ? s.length : 0), 0);
  if (total > EMBED_LIMITS.total) errors.description = k('api.message.total', { max: EMBED_LIMITS.total, n: total });
  if (!Object.keys(errors).length && !out.title && !out.description && !out.fields.length && !out.image && !out.thumbnail && !out.author.name) {
    errors.description = k('api.message.empty');
  }
  const buttons = [];
  const rawButtons = body?.buttons ?? [];
  if (!Array.isArray(rawButtons)) errors.buttons = k('api.schema.list');
  else if (rawButtons.length > EMBED_LIMITS.buttons) errors.buttons = k('api.schema.maxItems', { max: EMBED_LIMITS.buttons });
  else {
    for (const [i, b] of rawButtons.entries()) {
      const label = typeof b?.label === 'string' ? b.label.trim() : '';
      if (!label || label.length > EMBED_LIMITS.buttonLabel) { errors.buttons = k('api.message.buttonLabel', { n: i + 1, max: EMBED_LIMITS.buttonLabel }); break; }
      const r = typeof b?.url === 'string' && b.url.trim() ? checkRule({ t: 'httpsUrl', max: EMBED_LIMITS.buttonUrl, nullable: false }, b.url, null, lang) : { error: true };
      if (r.error) { errors.buttons = k('api.message.buttonUrl', { n: i + 1 }); break; }
      buttons.push({ label, url: r.value });
    }
  }
  return { embed: out, buttons, errors };
}

route('POST', '/api/guilds/:gid/message', async (ctx) => {
  const { guild, body } = ctx;
  const { embed: spec, buttons, errors } = checkEmbed(body, ctx.lang);
  if (Object.keys(errors).length) throw new HttpError(422, k('api.http.invalidValues'), { errors });
  const ch = await textChannel(guild, body?.channelId);
  requireCanPost(ctx, ch);
  const roleId = body?.roleId || null;
  const everyone = body?.ping === 'everyone';
  if (roleId && (typeof roleId !== 'string' || !guild.roles.cache.has(roleId))) throw invalid('roleId', k('api.message.noRole'));
  if (everyone && !ch.permissionsFor(guild.members.me).has(PermissionFlagsBits.MentionEveryone)) throw new HttpError(400, k('api.channel.botMissingMentionEveryone'));
  if (everyone) requireActor(ctx, ['MentionEveryone'], ch);
  if (roleId && !everyone) {
    const problem = rolePolicy.pingProblem(guild.roles.cache.get(roleId), ctx.member, ch, ctx.lang);
    if (problem) throw invalid('roleId', problem + '.');
  }
  const e = embed(spec.color ?? COLORS.brand).setDescription(spec.description);
  if (spec.title) e.setTitle(spec.title);
  if (spec.url) e.setURL(spec.url);
  if (spec.author.name) e.setAuthor({ name: spec.author.name, iconURL: spec.author.iconUrl ?? undefined, url: spec.author.url ?? undefined });
  if (spec.thumbnail) e.setThumbnail(spec.thumbnail);
  if (spec.image) e.setImage(spec.image);
  if (spec.fields.length) e.addFields(spec.fields);
  if (spec.footer.text) e.setFooter({ text: spec.footer.text, iconURL: spec.footer.iconUrl ?? undefined });
  e.setTimestamp(spec.timestamp ? new Date() : null);
  const components = buttons.length
    ? [new ActionRowBuilder().addComponents(buttons.map((b) => new ButtonBuilder().setStyle(ButtonStyle.Link).setLabel(b.label).setURL(b.url)))]
    : [];
  const msg = await ch.send({
    content: everyone ? '@everyone' : roleId ? `<@&${roleId}>` : undefined,
    embeds: [e], components,
    allowedMentions: everyone ? { parse: ['everyone'] } : roleId ? { roles: [roleId] } : { parse: [] },
  });
  ev(ctx, 'messageSent', {}, [['channel', `<#${ch.id}>`], ['title', spec.title || '–']]);
  return { url: msg.url };
}, { access: 'message' });

// ---------- Erweiterungen: Aktionen und Listen ----------
const listQuery = (url, key, re) => { const v = url.searchParams.get(key); return v && re.test(v) ? v : null; };
const pageOf = (url) => Math.min(1000, Math.max(1, Number.parseInt(url.searchParams.get('page') ?? '1', 10) || 1));
const PAGE_SIZE = 25;

// --- Backups (Logik: features/backup.js; Wiederherstellen/Löschen nur Eigentümer oder Administrator) ---
const backupRuns = new Map();   // guildId → { running, startedAt, by, result }
function requireBackupAdmin(ctx) {
  const problem = backup.restoreProblem(ctx.member, ctx.lang);
  if (problem) throw new HttpError(403, problem);
}
const backupState = (guild) => {
  const r = backupRuns.get(guild.id);
  return { running: Boolean(backup._running?.has(guild.id)), last: r ? { startedAt: r.startedAt, finishedAt: r.finishedAt ?? null, result: r.result ?? null } : null };
};
route('GET', '/api/guilds/:gid/backups', ({ guild }) => ({ list: backup.list(guild), settings: store.guild(guild.id).backups, ...backupState(guild) }));
route('POST', '/api/guilds/:gid/backups', (ctx) => {
  rateLimit(`backup-create:${ctx.guild.id}`, 1, 120000, k('api.backups.rate'));
  const by = ctx.member ?? { id: 'owner', tag: actorName(ctx.p, i18n.guildLang(ctx.guild)) };
  const m = backup.create(ctx.guild, by);
  ev(ctx, 'backupCreated', { id: m.id });
  return { created: m, list: backup.list(ctx.guild), ...backupState(ctx.guild) };
});
route('GET', '/api/guilds/:gid/backups/:bid', ({ guild, params }) => {
  const info = backup.info(guild, params.bid);
  if (!info) throw new HttpError(404, k('api.backups.notFound'));
  return { info, plan: backup.restorePlan(guild, params.bid) };
});
route('POST', '/api/guilds/:gid/backups/:bid/restore', (ctx) => {
  const { guild, params, body } = ctx;
  requireBackupAdmin(ctx);
  // Ausdrückliche Bestätigung: die Kennung des Backups muss mitgeschickt werden
  if (body?.confirm !== params.bid) throw invalid('confirm', k('api.backups.confirm'));
  if (!backup.info(guild, params.bid)) throw new HttpError(404, k('api.backups.notFound'));
  if (backup._running?.has(guild.id)) throw new HttpError(409, k('api.backups.running'));
  rateLimit(`backup-restore:${guild.id}`, 3, 3600000, k('api.backups.rate'));
  const run = { startedAt: Date.now(), result: null };
  backupRuns.set(guild.id, run);
  // Läuft im Hintergrund (kann Minuten dauern); das Ergebnis holt die Oberfläche über GET /backups
  backup.restore(guild, params.bid, { config: body?.config === true, lang: ctx.lang }, ctx.member)
    .then((r) => { run.result = r; })
    .catch((err) => { run.result = { ok: false, error: 'failed', text: errInfo(err) }; })
    .finally(() => { run.finishedAt = Date.now(); });
  ev(ctx, 'backupRestore', { id: params.bid }, [['config', body?.config === true ? '✓' : '–']]);
  return { started: true, ...backupState(guild) };
}, { before: (ctx) => rateLimit(`backup-restore-try:${ctx.p.id}`, 10, 3600000) });
route('DELETE', '/api/guilds/:gid/backups/:bid', (ctx) => {
  requireBackupAdmin(ctx);
  rateLimit(`backup-delete:${ctx.guild.id}`, 30, 3600000, k('api.backups.rate'));
  if (!backup.remove(ctx.guild, ctx.params.bid)) throw new HttpError(404, k('api.backups.notFound'));
  ev(ctx, 'backupDeleted', { id: ctx.params.bid });
  return { list: backup.list(ctx.guild), ...backupState(ctx.guild) };
});

// --- Sicherheits-Check (Korrekturen immer mit den Rechten des Handelnden) ---
route('GET', '/api/guilds/:gid/security', async (ctx) => {
  rateLimit(`seccheck:${ctx.guild.id}`, 10, 60000);
  return securitycheck.check(ctx.guild, ctx.lang);
});
route('POST', '/api/guilds/:gid/security/fix', async (ctx) => {
  const key = ctx.body?.key;
  if (typeof key !== 'string' || !Object.hasOwn(securitycheck.FIXES, key)) throw invalid('key', k('api.security.unknownFix'));
  rateLimit(`secfix:${ctx.guild.id}`, 10, 60000);
  const r = await securitycheck.applyFix(ctx.guild, key, ctx.member, ctx.lang);
  if (!r.ok) throw new HttpError(403, r.text);
  ev(ctx, 'securityFix', { key });
  return { text: r.text, check: await securitycheck.check(ctx.guild, ctx.lang) };
});

// --- Anti-Nuke / Quarantäne / Phishing: Zustand und „Rollen zurückgeben“ ---
route('GET', '/api/guilds/:gid/protection', async ({ guild, lang }) => {
  const stripped = Object.entries(store.area(antinuke.AREA, guild.id)).map(([userId, r]) => ({ userId, roles: (r.roles ?? []).length, at: r.at ?? null }));
  const quarantined = quarantine.list(guild.id).map((r) => ({ userId: r.userId, roles: (r.roles ?? []).length, at: r.at ?? null, reason: r.reason ?? null }));
  const ids = [...new Set([...stripped, ...quarantined].map((x) => x.userId))].slice(0, 100);
  await preloadMembers(guild, ids);
  const users = {};
  for (const id of ids) users[id] = await resolveUser(id, guild, lang);
  return {
    stripped, quarantined, users, phishing: phishing.status(),
    antinukeMissing: antinuke.missingBotPerms(guild).map((p) => permName(p, lang)),
    quarantineRole: quarantine.quarantineRole(guild)?.id ?? null,
  };
});
route('POST', '/api/guilds/:gid/antinuke/:uid/restore', async (ctx) => {
  const { guild, member, params } = ctx;
  // Wie der Knopf in der Warnung: nur Eigentümer, Whitelist oder Bot-Besitzer (Schlüssel)
  if (member && member.id !== guild.ownerId && !store.guild(guild.id).antinuke.whitelist.includes(member.id)) throw new HttpError(403, k('api.antinuke.notAllowed'));
  rateLimit(`antinuke-restore:${guild.id}`, 20, 3600000);
  const r = await antinuke.restore(guild, params.uid, member, ctx.lang);
  if (!r.ok) throw new HttpError(400, r.detail);
  ev(ctx, 'antinukeRestore', {}, [['member', `<@${params.uid}>`]]);
  return { text: r.detail };
});

// --- Moderationsfälle ---
route('GET', '/api/guilds/:gid/cases', ({ guild, url, lang }) => {
  const page = pageOf(url);
  const type = listQuery(url, 'type', /^[a-z][a-z-]{0,19}$/);
  const r = cases.list(guild.id, { userId: listQuery(url, 'user', SNOWFLAKE), modId: listQuery(url, 'mod', SNOWFLAKE), type, limit: PAGE_SIZE, offset: (page - 1) * PAGE_SIZE });
  return {
    total: r.total, page, pageSize: PAGE_SIZE, types: cases.TYPES.map((key) => ({ key, label: cases.typeLabel(key, lang) })),
    items: r.items.map((c) => ({ ...c, typeLabel: cases.typeLabel(c.type, lang), edits: (c.edits ?? []).length })),
  };
}, { access: 'cases' });
route('PUT', '/api/guilds/:gid/cases/:caseId', async (ctx) => {
  const { guild, params, body, member } = ctx;
  const c = cases.get(guild.id, params.caseId);
  if (!c) throw new HttpError(404, k('api.cases.notFound'));
  if (typeof body?.reason !== 'string' || body.reason.length > 400) throw invalid('reason', k('api.cases.reason'));
  // wie /case reason: eigener Fall oder „Server verwalten“ (Bot-Besitzer/Eigentümer immer)
  if (member && member.id !== guild.ownerId && !cases.canEditReason(member, c)) throw new HttpError(403, k('api.cases.notAllowed'));
  const actor = member ?? { id: null, tag: actorName(ctx.p, i18n.guildLang(guild)) };
  const r = await cases.updateReason(guild, params.caseId, body.reason.trim(), actor);
  ev(ctx, 'caseReason', { id: params.caseId });
  return { case: r.case, logEdited: r.logEdited };
}, { access: 'cases' });
route('DELETE', '/api/guilds/:gid/cases/:caseId', (ctx) => {
  requireActor(ctx, ['Administrator']);   // wie /case delete
  if (!cases.remove(ctx.guild.id, ctx.params.caseId)) throw new HttpError(404, k('api.cases.notFound'));
  ev(ctx, 'caseDeleted', { id: ctx.params.caseId });
  return { ok: true };
}, { access: 'cases' });

// --- Entbannungs-Anträge (gleiche Regeln wie die Knöpfe im Team-Kanal: „Mitglieder bannen“) ---
async function dmUser(userId, content) {
  try {
    const user = await client.users.fetch(userId);
    await user.send({ content: content.slice(0, 1900), allowedMentions: { parse: [] } });
    return true;
  } catch { return false; }
}
/** Post des Antrags im Team-Kanal nachziehen (Farbe, Status, Knöpfe weg). */
async function updateAppealPost(guild, item, status, modId, reason) {
  if (!item.channelId || !item.messageId) return;
  const ch = guild.channels.cache.get(item.channelId);
  if (!ch?.isTextBased?.() || !ch.permissionsFor?.(guild.members.me)?.has([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.ReadMessageHistory])) return;
  const msg = await ch.messages.fetch(item.messageId).catch(() => null);
  if (!msg || msg.author?.id !== guild.members.me?.id) return;
  const g = i18n.guildLang(guild);
  const e = msg.embeds?.[0] ? EmbedBuilder.from(msg.embeds[0]) : embed(COLORS.info);
  e.setColor(status === 'accepted' ? COLORS.ok : COLORS.danger)
    .addFields({ name: i18n.t(g, 'appeals.post.status'), value: i18n.t(g, status === 'accepted' ? 'appeals.post.statusAccepted' : 'appeals.post.statusDenied', { mod: modId ? `<@${modId}>` : actorName({ kind: 'key' }, g) }), inline: false });
  if (reason) e.addFields({ name: i18n.t(g, 'appeals.post.decisionReason'), value: reason.slice(0, 1024), inline: false });
  await msg.edit({ embeds: [e], components: [], allowedMentions: { parse: [] } }).catch(() => {});
}
async function decideAppeal(ctx, status) {
  const { guild, params } = ctx;
  requireActor(ctx, ['BanMembers']);
  const d = appeals.data(guild.id);
  const key = String(Number(params.caseId));
  const item = Object.hasOwn(d.items, key) ? d.items[key] : null;
  if (!item) throw new HttpError(404, k('api.appeals.notFound'));
  if (item.status !== 'open') throw new HttpError(409, k('api.appeals.closed'));
  const g = i18n.guildLang(guild);
  const modName = ctx.member?.user?.tag ?? actorName(ctx.p, g);
  let reason = null, wasBanned = true;
  if (status === 'accepted') {
    if (!guild.members.me?.permissions.has(PermissionFlagsBits.BanMembers)) throw new HttpError(400, i18n.t(ctx.lang, 'appeals.botNeedsBan'));
    let user = null;
    try {
      user = await guild.members.unban(item.userId, `${modName}: ${i18n.t(g, 'appeals.log.acceptedReason', { id: key })}`.slice(0, 500));
    } catch (err) {
      if (err?.code === 10026) wasBanned = false;   // gar nicht (mehr) gebannt
      else throw new HttpError(400, i18n.t(ctx.lang, 'appeals.botNeedsBan'));
    }
    require('../modules/tempbans').clear(guild.id, item.userId);
    Object.assign(item, { status, decidedBy: ctx.p.actorId, decidedByTag: String(modName).slice(0, 100), decidedAt: Date.now() });
    store.save();
    if (wasBanned) {
      await modlog(guild, { title: i18n.t(g, 'appeals.log.accepted'), color: COLORS.ok, user: user ?? { id: item.userId, tag: item.userTag },
        moderator: ctx.member?.user ?? actorName(ctx.p, g), reason: i18n.t(g, 'appeals.log.acceptedReason', { id: key }), case: 'unban' });
    }
  } else {
    if (ctx.body?.reason != null && (typeof ctx.body.reason !== 'string' || ctx.body.reason.length > 400)) throw invalid('reason', k('api.cases.reason'));
    reason = typeof ctx.body?.reason === 'string' ? ctx.body.reason.trim().slice(0, 400) || null : null;
    Object.assign(item, { status, decidedBy: ctx.p.actorId, decidedByTag: String(modName).slice(0, 100), decidedAt: Date.now(), decisionReason: reason });
    store.save();
  }
  const dm = status === 'accepted' ? i18n.t(g, 'appeals.dm.accepted', { server: guild.name })
    : i18n.t(g, 'appeals.dm.denied', { server: guild.name }) + (reason ? i18n.t(g, 'appeals.dm.deniedReason', { reason }) : '');
  const dmOk = await dmUser(item.userId, dm);
  await updateAppealPost(guild, item, status, ctx.p.actorId, reason);
  ev(ctx, status === 'accepted' ? 'appealAccepted' : 'appealDenied', { id: key }, [['member', `<@${item.userId}>`]]);
  return { item, wasBanned, dm: dmOk };
}
route('GET', '/api/guilds/:gid/appeals', ({ guild, url }) => {
  const status = listQuery(url, 'status', /^(open|accepted|denied)$/);
  const page = pageOf(url);
  const r = appeals.list(guild.id, { status, limit: PAGE_SIZE, offset: (page - 1) * PAGE_SIZE });
  return { ...r, page, pageSize: PAGE_SIZE };
}, { access: 'appeals' });
route('POST', '/api/guilds/:gid/appeals/:caseId/accept', (ctx) => decideAppeal(ctx, 'accepted'), { access: 'appeals' });
route('POST', '/api/guilds/:gid/appeals/:caseId/deny', (ctx) => decideAppeal(ctx, 'denied'), { access: 'appeals' });

// --- Modmail: offene Gespräche und Sperrliste ---
function requireModmailStaff(ctx) {
  if (ctx.member && !modmail.isModmailStaff(ctx.member)) throw new HttpError(403, k('api.modmail.notStaff'));
}
route('GET', '/api/guilds/:gid/modmail', async (ctx) => {
  requireModmailStaff(ctx);
  const { guild, lang } = ctx;
  const sessions = modmail.sessions(guild.id).slice(0, 100);
  const blocked = modmail.blockedList(guild.id).slice(0, 200);
  const users = {};
  for (const id of [...new Set([...sessions, ...blocked].map((x) => x.userId))].slice(0, 150)) users[id] = await resolveUser(id, guild, lang);
  return {
    sessions: sessions.map((s) => ({ ...s, url: s.threadId ? `https://discord.com/channels/${guild.id}/${s.threadId}` : null })),
    blocked, users,
  };
}, { access: 'modmail' });
route('DELETE', '/api/guilds/:gid/modmail/blocked/:uid', (ctx) => {
  requireModmailStaff(ctx);
  if (!modmail.unblock(ctx.guild.id, ctx.params.uid)) throw new HttpError(404, k('api.http.notFound'));
  ev(ctx, 'modmailUnblocked', {}, [['member', `<@${ctx.params.uid}>`]]);
  return { blocked: modmail.blockedList(ctx.guild.id).slice(0, 200) };
}, { access: 'modmail' });

// --- Einladungen ---
route('GET', '/api/guilds/:gid/invites', async ({ guild, lang }) => {
  const top = invites.leaderboard(guild.id, 25);
  await preloadMembers(guild, top.map((x) => x.inviterId));
  const out = [];
  for (const x of top) out.push({ ...x, user: await resolveUser(x.inviterId, guild, lang) });
  return { leaderboard: out };
}, { access: 'invites' });
route('GET', '/api/guilds/:gid/invites/:uid', async ({ guild, params, lang }) => {
  const rec = invites.whoInvited(guild.id, params.uid);
  return {
    user: await resolveUser(params.uid, guild, lang), stats: invites.stats(guild.id, params.uid),
    invitedBy: rec ? { ...rec, inviter: rec.by ? await resolveUser(rec.by, guild, lang) : null } : null,
  };
}, { access: 'invites' });

// --- Geburtstage ---
route('GET', '/api/guilds/:gid/birthdays', async ({ guild, lang }) => {
  const recs = birthdays.records(guild.id);
  const now = Date.now();
  const list = birthdays.upcoming(recs, now, guildprefs.timezone(guild), 25);
  await preloadMembers(guild, list.map((x) => x.userId));
  const out = [];
  for (const x of list) out.push({ userId: x.userId, d: x.rec.d, m: x.rec.m, days: x.days, age: Number.isInteger(x.rec.y) ? new Date(now + x.days * 86400000).getUTCFullYear() - x.rec.y : null, user: await resolveUser(x.userId, guild, lang) });
  return { total: Object.keys(recs).length, upcoming: out, timezone: guildprefs.timezone(guild) };
}, { access: 'birthdays' });

// --- Rollen auf Zeit ---
route('GET', '/api/guilds/:gid/temproles', async ({ guild, lang }) => {
  const list = temproles.entries(guild.id).sort((a, b) => a.until - b.until).slice(0, 200);
  await preloadMembers(guild, list.map((x) => x.userId));
  const out = [];
  for (const x of list) out.push({ ...x, user: await resolveUser(x.userId, guild, lang), role: guild.roles.cache.get(x.roleId)?.name ?? null });
  return { items: out };
}, { access: 'tools' });
route('DELETE', '/api/guilds/:gid/temproles/:uid/:rid', async (ctx) => {
  const { guild, params } = ctx;
  const role = guild.roles.cache.get(params.rid) ?? null;
  const member = await guild.members.fetch(params.uid).catch(() => null);
  // temproles.remove prüft grantProblem mit dem Handelnden (Bot-Besitzer = null)
  const r = await temproles.remove({ guild, actor: ctx.member, userId: params.uid, member, role, lang: ctx.lang });
  if (r.error) throw new HttpError(400, r.error);
  ev(ctx, 'tempRoleRemoved', {}, [['member', `<@${params.uid}>`], ['role', `<@&${params.rid}>`]]);
  return { ok: true };
}, { access: 'tools' });

// ---------- Server ----------

/** Kam die Anfrage unverschlüsselt bei Cloudflare an? (Der Tunnel meldet das in X-Forwarded-Proto.) */
function cameOverPlainHttp(req) {
  const peer = req.socket.remoteAddress ?? '';
  const loopback = peer === '127.0.0.1' || peer === '::1' || peer === '::ffff:127.0.0.1';
  return loopback && String(req.headers['x-forwarded-proto'] ?? '').split(',')[0].trim().toLowerCase() === 'http';
}

async function handle(req, res) {
  const lang = requestLang(req);
  try {
    checkHost(req);
    // Öffentlich nur über HTTPS: http-Aufrufe werden umgeleitet, bevor irgendetwas anderes passiert
    if (isHttps() && cameOverPlainHttp(req)) {
      if (req.method !== 'GET' && req.method !== 'HEAD') throw new HttpError(400, k('api.http.useHttps'));
      res.writeHead(308, { Location: auth.publicUrl() + (req.url.startsWith('/') && !req.url.startsWith('//') ? req.url : '/'), ...baseHeaders() });
      return res.end();
    }
    const url = new URL(req.url, 'http://x');
    if (req.method === 'GET' && (url.pathname === '/' || url.pathname === '/index.html')) return servePage(res);
    if (req.method === 'GET' && url.pathname === '/favicon.ico') {
      if (client?.isReady()) { res.writeHead(302, { Location: client.user.displayAvatarURL({ size: 64, extension: 'png' }), ...baseHeaders() }); return res.end(); }
      return send(res, 204, '');
    }
    if (req.method === 'GET' && (url.pathname === '/auth/login' || url.pathname === '/auth/callback')) {
      if (!auth.enabled()) throw new HttpError(400, k('api.http.oauthOff'));
      // Bremse je Besucher: jede Anmeldung löst Anfragen an Discord aus
      try { rateLimit(`auth:${clientIp(req)}`, 15, 60000); } catch { return auth.redirectWithError(res, 'zuviele', baseHeaders()); }
      return url.pathname === '/auth/login' ? auth.login(res, baseHeaders()) : await auth.callback(req, res, url, baseHeaders());
    }
    if (req.method === 'POST' && url.pathname === '/auth/logout') {
      if (req.headers['x-xxl-dashboard'] !== '1') throw new HttpError(403, k('api.http.csrf'));
      return auth.logout(req, res, baseHeaders());
    }
    if (!url.pathname.startsWith('/api/') && !url.pathname.startsWith('/i18n/')) throw new HttpError(404, k('api.http.notFound'));

    const matching = routes.filter((r) => r.re.test(url.pathname));
    const r = matching.find((x) => x.method === req.method);
    if (!r) throw new HttpError(matching.length ? 405 : 404, k('api.http.notFound'));
    if (r.isPublic) {
      rateLimit(`pub:${clientIp(req)}`, 120, 60000);
      const params = parseParams(r, url.pathname);
      return send(res, 200, await r.handler({ url, lang, params }), r.headers);
    }

    const p = principal(req);
    checkCsrf(req, p);
    // Bremse je Anmeldung: Änderungen deutlich knapper als Lesezugriffe
    if (req.method === 'GET') rateLimit(`r:${p.id}`, 600, 60000); else rateLimit(`w:${p.id}`, 60, 60000);
    if (!client?.isReady()) throw new HttpError(503, k('api.http.notReady'));
    const params = parseParams(r, url.pathname);
    const ctx = { params, url, p, body: null, member: null, lang };
    // Zugriff vor dem Lesen des Körpers prüfen (große Körper nur für Berechtigte), danach die Routen-Bremse
    if (params.gid) { Object.assign(ctx, await guildFor(p, params.gid)); checkAccess(r, ctx); }
    if (r.before) await r.before(ctx);
    const body = await readBody(req, r.maxBody);
    if (body !== null && (typeof body !== 'object' || Array.isArray(body))) throw new HttpError(400, k('api.http.expectObject'));
    ctx.body = body;
    const data = await r.handler(ctx);
    return send(res, 200, data ?? { ok: true }, r.headers);
  } catch (err) {
    if (err instanceof HttpError) {
      // Texte erst hier übersetzen (Sprache der Anfrage) – auch die Feldfehler in extra.errors
      const extra = err.extra?.errors
        ? { ...err.extra, errors: Object.fromEntries(Object.entries(err.extra.errors).map(([f, v]) => [f, tr(v, lang)])) }
        : err.extra;
      return send(res, err.status, { error: tr(err.msg, lang) ?? err.message, ...extra });
    }
    // Fehler von Discord (z. B. „Missing Permissions“) helfen dem Nutzer; alles andere bleibt intern
    const fromDiscord = typeof err?.rawError?.message === 'string';
    console.error('[dashboard]', fromDiscord ? `Discord ${err.status ?? ''} ${err.code ?? ''}: ${err.rawError.message} (${req.method} ${String(req.url).split('?')[0]})` : errInfo(err));
    return send(res, 500, { error: fromDiscord ? i18n.t(lang, 'api.http.discord', { message: err.rawError.message }) : i18n.t(lang, 'api.http.internal') });
  }
}

function start(c) {
  if (server || !dash.enabled()) return;
  client = c;
  auth.migrateSessions();
  keyHash = sha(dash.getKey());
  server = http.createServer((req, res) => { handle(req, res); });
  // Langsame oder hängende Verbindungen nicht ewig offen halten
  server.headersTimeout = 20000;
  server.requestTimeout = 30000;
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

module.exports = { start, stop, _handle: handle, _routes: routes, HttpError, _test: {
  PARAM_RULES, clientIp, rateLimit, policyErrors, checkAppearance, MAX_BODY, APPEARANCE_MAX_BODY,
  checkEmbed, grantedViews, sectionView, partialConfig, ACCESS_CONFIG, EMBED_LIMITS, backupRuns,
  setAppearanceLib: (lib) => { appearanceOverride = lib; },
} };
