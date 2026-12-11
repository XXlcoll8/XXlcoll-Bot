// Prüft Einstellungen, die das Dashboard schicken will. Rein funktional (ohne Discord) → testbar.
// Jedes Feld hat eine Regel; unbekannte Felder werden abgelehnt, nicht stillschweigend gespeichert.
// Fehlertexte kommen aus src/locales/<sprache>/dashboard-api.json (api.schema.*) in der Sprache der Anfrage.
const crypto = require('crypto');
const i18n = require('../lib/i18n');
const { PLATFORMS } = require('../lib/deals/gamerpower');
const { STORES } = require('../lib/deals/cheapshark');
const { SOURCE_KEYS } = require('../lib/deals/sources');
const guildprefs = require('../lib/guildprefs');
const welcomecard = require('../lib/welcomecard');

const ACTIONS = ['softban', 'ban', 'kick', 'timeout', 'quarantine'];
const COMPROMISED = ['timeout', 'softban', 'ban', 'kick', 'delete', 'quarantine'];
const WARN_ACTIONS = ['timeout', 'kick', 'softban', 'ban', 'quarantine'];
/** Bereiche, die der Server-Besitzer bzw. „Server verwalten“ Moderatoren-Rollen freigeben kann (dashboardAccess.roles[].sections).
 *  Seiten-Schlüssel der Oberfläche – nie 'general'/'customize'/'server', 'dashboardAccess', 'antinuke', 'backups' oder 'security'. */
const ACCESS_SECTIONS = [
  'stats', 'activity', 'honeypot', 'automod', 'moderation', 'cases', 'appeals', 'modmail', 'welcome', 'levels', 'reactionroles',
  'autoresponder', 'starboard', 'community', 'deals', 'socials', 'message', 'scheduled', 'giveaways', 'voice', 'counters',
  'birthdays', 'invites', 'tools',
];
const ANTINUKE_LIMITS = ['channelDelete', 'channelCreate', 'roleDelete', 'roleCreate', 'ban', 'kick', 'webhookCreate', 'emojiDelete'];

// Regel-Bausteine
const bool = { t: 'bool' };
const int = (min, max) => ({ t: 'int', min, max });
const num = (min, max) => ({ t: 'num', min, max });
const text = (max) => ({ t: 'text', max });
/** Vorlage mit Standardtext je Sprache: null oder '' = Standardtext der Server-Sprache (gespeichert wird null). */
const template = (max) => ({ t: 'text', max, nullable: true });
const oneOf = (values) => ({ t: 'enum', values });
const manyOf = (values) => ({ t: 'enumList', values });
const channel = (kind = 'text') => ({ t: 'channel', kind, nullable: true });
const channels = { t: 'channelList' };
const role = { t: 'role', nullable: true };
const roles = { t: 'roleList' };
const words = (maxItems, maxLen) => ({ t: 'words', maxItems, maxLen });
const domains = { t: 'domains' };
const roleMap = (keys) => ({ t: 'roleMap', keys });
const items = (max, fields, opts = {}) => ({ t: 'items', max, fields, ...opts });
const slug = { t: 'slug' };
const emoji = { t: 'emoji' };
const color = { t: 'color', nullable: true };
const timestamp = { t: 'timestamp' };
const req = (rule) => ({ ...rule, required: true });
const idField = { t: 'id' };
/** Farbe als Zahl 0xRRGGBB (auch '#rrggbb' wird angenommen) oder null = Standardfarbe. */
const colorInt = { t: 'colorInt', nullable: true };
/** IANA-Zeitzone (gespeichert in der kanonischen Schreibweise). */
const timezone = { t: 'timezone' };
/** Nur https-Adressen, ohne Zugangsdaten und Leerzeichen; null oder '' = keine. */
const httpsUrl = (max) => ({ t: 'httpsUrl', max, nullable: true });
/** Hintergrund der Bild-Karte: null/'' = Thema, 'banner' = Server-Banner, sonst https-Adresse (≤ max). */
const cardBackground = (max) => ({ t: 'cardBackground', max });
/** Objekt mit festen Feldern; Teil-Änderungen werden in das gespeicherte Objekt übernommen (applyChanges). */
const obj = (fields, ignore = []) => ({ t: 'object', fields, ignore });   // ignore: Laufzeit-Felder, die die Oberfläche mitschickt, die aber nur der Bot schreibt
/** Liste von Discord-Nutzer-IDs (z. B. Anti-Nuke-Whitelist). */
const users = (max) => ({ t: 'userList', max });
/** Ganzzahl aus einer festen Auswahl (auch als Text, z. B. aus einem <select>). */
const intOneOf = (values) => ({ t: 'intEnum', values });

/**
 * section → { feld: regel }. 'general' = Felder direkt auf der Server-Konfiguration,
 * außer den Feldern in GENERAL_NESTED (die liegen in cfg.general, z. B. die Sprache).
 */
const SCHEMA = {
  general: {
    logChannel: channel(), messageLogChannel: channel(), language: oneOf(i18n.LANGS),
    region: oneOf(Object.keys(guildprefs.REGIONS)), timezone, color: colorInt, footer: template(200), disabled: manyOf(guildprefs.MODULES),
  },
  honeypot: {
    enabled: bool, channelId: channel(), action: oneOf(ACTIONS), timeoutMinutes: int(1, 40320),
    exemptRoles: roles, dm: bool,
  },
  automod: {
    enabled: bool, antiInvite: bool, antiScam: bool, antiSpam: bool, antiDuplicate: bool, antiMassMention: bool,
    massMentionLimit: int(3, 50), badWords: words(200, 60), minAccountAgeDays: int(0, 365),
    compromisedAction: oneOf(COMPROMISED), exemptRoles: roles, exemptChannels: channels, allowedDomains: domains,
  },
  welcome: {
    channelId: channel(), message: template(1500), leaveChannelId: channel(), leaveMessage: template(1500), autoroles: roles,
    card: obj({
      enabled: bool, title: template(256), imageUrl: httpsUrl(500),
      mode: oneOf(welcomecard.MODES), theme: oneOf(welcomecard.THEMES), background: cardBackground(welcomecard.MAX_URL),
      accent: colorInt, headline: template(welcomecard.MAX_HEADLINE), subtitle: template(welcomecard.MAX_SUBTITLE), overlay: int(0, 80), leave: bool,
    }),
  },
  deals: {
    freeChannelId: channel(), dealsChannelId: channel(),
    freePlatforms: manyOf(Object.keys(PLATFORMS)), dealStores: manyOf(Object.keys(STORES)),
    includeLoot: bool, minDiscount: int(0, 100), maxPrice: num(0, 1000), minRating: int(0, 100), maxPostsPerRun: int(1, 20),
    pingRole: role, dealPingRole: role, platformRoles: roleMap(Object.keys(PLATFORMS)),
    publish: bool, markExpired: bool,
    style: obj({ image: oneOf(['large', 'thumbnail', 'none']), showRating: bool, showEnd: bool, showOriginal: bool, buttons: bool }),
    mode: oneOf(['general', 'self-select']),
    // Kennungen (Kategorie, Kanäle, Rollen, Panel) setzt nur der Bot über die Aktions-Routen – aus der Anfrage werden sie verworfen
    selfSelect: obj({ sources: manyOf(SOURCE_KEYS), categoryName: template(90), allRole: bool, pingOnPost: bool }, ['categoryId', 'channels', 'roles', 'allRoleId', 'panel']),
  },
  tickets: {
    categoryId: channel('category'), supportRoles: roles, claim: bool,
    questions: items(5, { label: req(text(45)), placeholder: text(100), required: bool, long: bool }),
  },
  verify: { roleId: role, captcha: bool },
  antiraid: {
    enabled: bool, joins: int(3, 100), seconds: int(5, 300), action: oneOf(['kick', 'timeout', 'none']), minutes: int(1, 1440),
    alertRole: role, lockdown: bool,
  },
  voice: { createChannelId: channel('voice'), categoryId: channel('category'), nameTemplate: text(80), userLimit: int(0, 99) },
  lfg: { channelId: channel(), pingRole: role },
  suggestions: { channelId: channel(), threads: bool },
  moderation: {
    warnActions: items(10, { count: req(int(1, 50)), action: req(oneOf(WARN_ACTIONS)), minutes: int(1, 40320) }, { unique: 'count' }),
  },
  leveling: {
    enabled: bool, xpMin: int(1, 100), xpMax: int(1, 100), cooldownSec: int(0, 3600),
    announce: oneOf(['channel', 'fixed', 'dm', 'off']), announceChannelId: channel(), message: template(1000),
    rewards: items(25, { level: req(int(1, 500)), roleId: req(role) }, { unique: 'level' }),
    stackRewards: bool, noXpRoles: roles, noXpChannels: channels, voiceXp: int(0, 100),
  },
  autoresponder: {
    enabled: bool,
    items: items(50, {
      id: idField, trigger: req(text(100)), match: req(oneOf(['contains', 'exact', 'startsWith', 'word'])),
      response: req(text(2000)), reply: bool, cooldownSec: int(0, 3600), channels,
    }),
  },
  tags: { items: items(100, { name: req(slug), content: req(text(2000)) }, { unique: 'name' }) },
  starboard: { enabled: bool, channelId: channel(), emoji, threshold: int(1, 100), selfStar: bool, ignoredChannels: channels },
  scheduled: {
    items: items(25, {
      id: idField, channelId: req(channel()), title: text(256), text: text(4000), color, roleId: role,
      nextAt: req(timestamp), repeat: req(oneOf(['none', 'daily', 'weekly'])),
    }),
  },
  socials: {
    channelId: channel(), liveChannelId: channel(), pingRole: role, liveEnd: oneOf(['edit', 'delete', 'keep']),
    postMessage: template(500), liveMessage: template(500),
  },
  // ---- Erweiterungen (src/features) – Grenzen wie in den Features selbst ----
  antinuke: {
    enabled: bool, windowSec: int(10, 600), action: oneOf(['strip', 'quarantine', 'ban', 'kick']),
    limits: obj(Object.fromEntries(ANTINUKE_LIMITS.map((k) => [k, int(1, 100)]))),
    whitelist: users(25), botAdd: oneOf(['alert', 'kick', 'off']), alertChannelId: channel(),
  },
  quarantine: { roleId: role, channelId: channel(), restoreOnRelease: bool },
  stickyRoles: { enabled: bool, punishments: bool, roles, all: bool },
  nativeAutomod: {
    enabled: bool, keywords: words(1000, 60), allow: words(100, 60), blockSpam: bool, mentionLimit: int(0, 50), blockInvites: bool, alertChannelId: channel(),
  },
  phishing: { enabled: bool },
  backups: { auto: oneOf(['off', 'daily', 'weekly']), keep: int(1, 25) },
  invites: { enabled: bool, logChannelId: channel(), fakeDays: int(0, 365) },
  appeals: { enabled: bool, channelId: channel(), cooldownDays: int(0, 365) },
  modmail: { enabled: bool, channelId: channel(), staffRoles: roles, greeting: template(1000), closeMessage: template(1000), anonymous: bool },
  // lastMessageId ist Laufzeit-Zustand: nie vom Nutzer übernehmen (sonst ließe der Bot beliebige Nachrichten löschen), sondern vom gespeicherten Eintrag
  sticky: { items: items(10, { channelId: req(channel()), content: req(text(2000)), embed: bool, every: int(1, 50) }, { unique: 'channelId', carry: { key: 'channelId', fields: ['lastMessageId'] } }) },
  autothread: { channels: items(20, { channelId: req(channel()), name: template(80), archiveMinutes: intOneOf([60, 1440, 4320, 10080]) }, { unique: 'channelId' }) },
  autopublish: { channels: items(20, { channelId: req(channel()) }, { unique: 'channelId' }) },
  birthdays: { channelId: channel(), roleId: role, message: template(1000), hour: int(0, 23) },
  dashboardAccess: { roles: items(25, { roleId: req(role), sections: req(manyOf(ACCESS_SECTIONS)) }, { unique: 'roleId' }) },
};

/** Felder des Bereichs 'general', die nicht direkt auf der Server-Konfiguration liegen, sondern in cfg.general. */
const GENERAL_NESTED = new Set(['language', 'region', 'timezone', 'color', 'footer', 'disabled']);

const SNOWFLAKE = /^\d{15,22}$/;
const DOMAIN = /^(?=.{3,253}$)([a-z0-9-]{1,63}\.)+[a-z]{2,63}$/;

function cleanDomain(d) {
  return String(d).trim().toLowerCase().replace(/^https?:\/\//, '').replace(/^www\./, '').split(/[/?#]/)[0];
}

const list5 = (values, len) => values.map((x) => String(x).slice(0, len)).slice(0, 5).join(', ');

/**
 * @param {object} rule
 * @param {*} v Eingabewert
 * @param {{channels: Map<string,string>, roles: Set<string>}} ctx channels: id → 'text' | 'category' | 'voice' | …
 * @param {string} lang Sprache der Fehlertexte
 * @returns {{value?:*, error?:string}}
 */
function check(rule, v, ctx, lang = i18n.DEFAULT_LANG) {
  const tt = (key, vars) => i18n.t(lang, 'api.schema.' + key, vars);
  switch (rule.t) {
    case 'bool':
      return typeof v === 'boolean' ? { value: v } : { error: tt('bool') };
    case 'int':
    case 'num': {
      const n = typeof v === 'string' && v.trim() !== '' ? Number(v) : v;
      if (typeof n !== 'number' || !Number.isFinite(n)) return { error: tt('number') };
      if (rule.t === 'int' && !Number.isInteger(n)) return { error: tt('integer') };
      if (n < rule.min || n > rule.max) return { error: tt('range', { min: rule.min, max: rule.max }) };
      return { value: rule.t === 'num' ? Math.round(n * 100) / 100 : n };
    }
    case 'text': {
      if (rule.nullable && v === null) return { value: null };
      if (typeof v !== 'string') return { error: tt('text') };
      const s = v.replace(/\r\n/g, '\n').trim();
      if (s.length > rule.max) return { error: tt('maxChars', { max: rule.max }) };
      return { value: rule.nullable && !s ? null : s };
    }
    case 'enum':
      return rule.values.includes(v) ? { value: v } : { error: tt('enum', { values: rule.values.join(', ') }) };
    case 'enumList': {
      if (!Array.isArray(v)) return { error: tt('list') };
      const bad = v.filter((x) => !rule.values.includes(x));
      if (bad.length) return { error: tt('unknownValues', { values: list5(bad, 30) }) };
      return { value: [...new Set(v)] };
    }
    case 'channel': {
      if (v === null || v === '') return { value: null };
      if (typeof v !== 'string' || !SNOWFLAKE.test(v)) return { error: tt('badChannelId') };
      const kind = ctx.channels.get(v);
      if (!kind) return { error: tt('noChannel') };
      if (kind !== rule.kind) return { error: tt({ category: 'mustCategory', voice: 'mustVoice' }[rule.kind] ?? 'mustText') };
      return { value: v };
    }
    case 'channelList': {
      if (!Array.isArray(v)) return { error: tt('list') };
      if (v.length > 500) return { error: tt('tooMany') };
      const bad = v.filter((id) => typeof id !== 'string' || !ctx.channels.has(id));
      if (bad.length) return { error: tt('unknownChannels', { values: list5(bad, 30) }) };
      return { value: [...new Set(v)] };
    }
    case 'userList': {
      if (!Array.isArray(v)) return { error: tt('list') };
      const list = [...new Set(v.map((x) => String(x ?? '').trim()))];
      if (list.length > rule.max) return { error: tt('maxItems', { max: rule.max }) };
      const bad = list.filter((id) => !SNOWFLAKE.test(id));
      if (bad.length) return { error: tt('badUserId', { values: list5(bad, 30) }) };
      return { value: list };
    }
    case 'intEnum': {
      const n = typeof v === 'string' && /^\d{1,9}$/.test(v) ? Number(v) : v;
      return rule.values.includes(n) ? { value: n } : { error: tt('enum', { values: rule.values.join(', ') }) };
    }
    case 'role': {
      if (v === null || v === '') return { value: null };
      if (typeof v !== 'string' || !ctx.roles.has(v)) return { error: tt('noRole') };
      return { value: v };
    }
    case 'roleList': {
      if (!Array.isArray(v)) return { error: tt('list') };
      if (v.length > 250) return { error: tt('tooMany') };
      const bad = v.filter((id) => typeof id !== 'string' || !ctx.roles.has(id));
      if (bad.length) return { error: tt('unknownRoles', { values: list5(bad, 30) }) };
      return { value: [...new Set(v)] };
    }
    case 'words': {
      if (!Array.isArray(v)) return { error: tt('list') };
      const list = [...new Set(v.map((w) => String(w).trim().toLowerCase()).filter(Boolean))];
      if (list.length > rule.maxItems) return { error: tt('maxItems', { max: rule.maxItems }) };
      const long = list.find((w) => w.length > rule.maxLen);
      if (long) return { error: tt('wordTooLong', { word: long.slice(0, 20), max: rule.maxLen }) };
      return { value: list };
    }
    case 'domains': {
      if (!Array.isArray(v)) return { error: tt('list') };
      const list = [...new Set(v.map(cleanDomain).filter(Boolean))];
      const bad = list.filter((d) => !DOMAIN.test(d));
      if (bad.length) return { error: tt('badDomain', { values: list5(bad, 60) }) };
      if (list.length > 200) return { error: tt('maxDomains') };
      return { value: list };
    }
    case 'roleMap': {
      if (!v || typeof v !== 'object' || Array.isArray(v)) return { error: tt('map') };
      const out = {};
      for (const [k, id] of Object.entries(v)) {
        if (!rule.keys.includes(k)) return { error: tt('unknownPlatform', { key: k.slice(0, 30) }) };
        if (id === null || id === '') continue;
        if (typeof id !== 'string' || !ctx.roles.has(id)) return { error: tt('platformRole', { key: k }) };
        out[k] = id;
      }
      return { value: out };
    }
    case 'slug': {
      const s = String(v ?? '').trim().toLowerCase();
      return /^[a-z0-9äöüß_-]{1,32}$/.test(s) ? { value: s } : { error: tt('slug') };
    }
    case 'emoji': {
      const s = String(v ?? '').trim();
      if (/^<?a?:?[\w~]{2,32}:\d{15,22}>?$/.test(s)) return { value: s };
      return s && s.length <= 16 && /\p{Extended_Pictographic}/u.test(s) ? { value: s } : { error: tt('emoji') };
    }
    case 'color':
      if (v === null || v === '') return { value: null };
      return typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v) ? { value: v.toLowerCase() } : { error: tt('color') };
    case 'colorInt': {
      if (v === null || v === '') return { value: null };
      const n = typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v) ? parseInt(v.slice(1), 16) : v;
      return Number.isInteger(n) && n >= 0 && n <= 0xffffff ? { value: n } : { error: tt('colorInt') };
    }
    case 'timezone': {
      if (!guildprefs.validTimezone(v)) return { error: tt('timezone') };
      return { value: new Intl.DateTimeFormat('en', { timeZone: v }).resolvedOptions().timeZone };
    }
    case 'httpsUrl': {
      if (rule.nullable && (v === null || v === '')) return { value: null };
      if (typeof v !== 'string') return { error: tt('httpsUrl') };
      const s = v.trim();
      if (!s && rule.nullable) return { value: null };
      if (s.length > rule.max) return { error: tt('maxChars', { max: rule.max }) };
      let u;
      try { u = new URL(s); } catch { return { error: tt('httpsUrl') }; }
      if (/\s/.test(s) || u.protocol !== 'https:' || !u.hostname || u.username || u.password) return { error: tt('httpsUrl') };
      return u.href.length <= rule.max ? { value: u.href } : { error: tt('maxChars', { max: rule.max }) };
    }
    case 'cardBackground': {
      if (v === null || v === '') return { value: null };
      if (v === 'banner') return { value: 'banner' };
      return check({ t: 'httpsUrl', max: rule.max, nullable: true }, v, ctx, lang);
    }
    case 'object': {
      if (!v || typeof v !== 'object' || Array.isArray(v)) return { error: tt('object') };
      const out = {};
      for (const [k, x] of Object.entries(v)) {
        const r = Object.hasOwn(rule.fields, k) ? rule.fields[k] : null;
        if (!r && (rule.ignore ?? []).includes(k)) continue;
        if (!r) return { error: tt('objUnknown', { field: k.slice(0, 40) }) };
        const res = check(r, x, ctx, lang);
        if (res.error) return { error: tt('objError', { field: k, error: res.error }) };
        out[k] = res.value;
      }
      return { value: out };
    }
    case 'timestamp': {
      const n = Number(v);
      if (!Number.isFinite(n)) return { error: tt('time') };
      if (n < Date.now() - 60000) return { error: tt('past') };
      if (n > Date.now() + 366 * 86400000) return { error: tt('future') };
      return { value: Math.round(n) };
    }
    case 'id':
      return typeof v === 'string' && /^[a-z0-9]{4,24}$/.test(v) ? { value: v } : { value: crypto.randomBytes(6).toString('hex') };
    case 'items': {
      if (!Array.isArray(v)) return { error: tt('list') };
      if (v.length > rule.max) return { error: tt('maxItems', { max: rule.max }) };
      const out = [];
      for (const [i, item] of v.entries()) {
        if (!item || typeof item !== 'object' || Array.isArray(item)) return { error: tt('entryInvalid', { n: i + 1 }) };
        const clean = {};
        for (const [k, r] of Object.entries(rule.fields)) {
          const empty = item[k] === undefined || item[k] === null || item[k] === '';
          if (empty && !r.required && r.t !== 'id') { clean[k] = r.t === 'channelList' || r.t === 'roleList' ? [] : r.t === 'bool' ? false : null; continue; }
          if (empty && r.required) return { error: tt('entryMissing', { n: i + 1, field: k }) };
          const res = check(r, item[k], ctx, lang);
          if (res.error) return { error: tt('entryError', { n: i + 1, field: k, error: res.error }) };
          clean[k] = res.value;
        }
        const runtime = ['lastError', 'lastSentAt', ...(rule.carry?.fields ?? [])];
        for (const k of Object.keys(item)) if (!Object.hasOwn(rule.fields, k) && !runtime.includes(k)) return { error: tt('entryUnknown', { n: i + 1, field: k.slice(0, 40) }) };
        out.push(clean);
      }
      if (rule.unique) {
        const seen = new Set();
        for (const it of out) {
          if (seen.has(it[rule.unique])) return { error: tt('duplicate', { value: String(it[rule.unique]).slice(0, 40) }) };
          seen.add(it[rule.unique]);
        }
      }
      return { value: out };
    }
    default:
      return { error: tt('unknownRule') };
  }
}

/**
 * Prüft eine Teil-Aktualisierung eines Abschnitts.
 * @param {string} [lang] Sprache der Fehlertexte (Sprache der Anfrage)
 * @returns {{ok:true, changes:object} | {ok:false, errors:Record<string,string>}}
 */
function validateSection(section, body, ctx, lang = i18n.DEFAULT_LANG) {
  const rules = Object.hasOwn(SCHEMA, section) ? SCHEMA[section] : null;   // nie geerbte Eigenschaften wie „constructor“
  if (!rules) return { ok: false, errors: { _: i18n.t(lang, 'api.schema.unknownSection', { section: String(section).slice(0, 30) }) } };
  if (!body || typeof body !== 'object' || Array.isArray(body)) return { ok: false, errors: { _: i18n.t(lang, 'api.schema.expectObject') } };
  const changes = {};
  const errors = {};
  for (const [key, value] of Object.entries(body)) {
    const rule = Object.hasOwn(rules, key) ? rules[key] : null;
    if (!rule) { errors[key] = i18n.t(lang, 'api.schema.unknownField'); continue; }
    const r = check(rule, value, ctx, lang);
    if (r.error) errors[key] = r.error; else changes[key] = r.value;
  }
  return Object.keys(errors).length ? { ok: false, errors } : { ok: true, changes };
}

/** Objekt, in dem ein Feld eines Bereichs gespeichert ist (gleiches Objekt wie in der Server-Konfiguration). */
function targetOf(cfg, section, key) {
  if (section !== 'general') return cfg[section];
  if (GENERAL_NESTED.has(key)) return (cfg.general ??= { language: i18n.DEFAULT_LANG });
  return cfg;
}

/** Aktuell gespeicherter Wert eines Felds. */
const currentValue = (cfg, section, key) => targetOf(cfg, section, key)?.[key];

const isPlainObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isObjectRule = (section, key) => Object.hasOwn(SCHEMA, section) && Object.hasOwn(SCHEMA[section], key) && SCHEMA[section][key].t === 'object';

/** Wert eines Felds nach dem Anwenden von value (Objekt-Felder werden mit dem gespeicherten Objekt zusammengeführt). */
function nextValue(cfg, section, key, value) {
  const cur = currentValue(cfg, section, key);
  return isObjectRule(section, key) && isPlainObj(cur) && isPlainObj(value) ? { ...cur, ...value } : value;
}

/** Wendet geprüfte Änderungen auf die Server-Konfiguration an (gleiche Objekte bleiben erhalten). */
function applyChanges(cfg, section, changes) {
  for (const [k, v] of Object.entries(changes)) {
    const target = targetOf(cfg, section, k);
    // Objekt-Felder (deals.style, welcome.card): nur die geschickten Teilfelder ändern, dasselbe Objekt behalten
    if (isObjectRule(section, k) && isPlainObj(target[k]) && isPlainObj(v)) Object.assign(target[k], v);
    else {
      // Laufzeit-Felder von Listen-Einträgen (z. B. sticky.items[].lastMessageId) nur vom gespeicherten Eintrag übernehmen
      const carry = Object.hasOwn(SCHEMA, section) && Object.hasOwn(SCHEMA[section], k) ? SCHEMA[section][k].carry : null;
      if (carry && Array.isArray(v) && Array.isArray(target[k])) {
        for (const it of v) {
          const old = target[k].find((x) => x && x[carry.key] === it[carry.key]);
          for (const f of carry.fields) it[f] = old && old[f] !== undefined ? old[f] : null;
        }
      }
      target[k] = v;
    }
  }
  return section === 'general' ? cfg : cfg[section];
}

module.exports = { SCHEMA, validateSection, applyChanges, currentValue, nextValue, cleanDomain, check, ACTIONS, COMPROMISED, WARN_ACTIONS, ACCESS_SECTIONS };
