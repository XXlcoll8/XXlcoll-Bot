// Prüft Einstellungen, die das Dashboard schicken will. Rein funktional (ohne Discord) → testbar.
// Jedes Feld hat eine Regel; unbekannte Felder werden abgelehnt, nicht stillschweigend gespeichert.
const crypto = require('crypto');
const { PLATFORMS } = require('../lib/deals/gamerpower');
const { STORES } = require('../lib/deals/cheapshark');

const ACTIONS = ['softban', 'ban', 'kick', 'timeout'];
const COMPROMISED = ['timeout', 'softban', 'ban', 'kick', 'delete'];

// Regel-Bausteine
const bool = { t: 'bool' };
const int = (min, max) => ({ t: 'int', min, max });
const num = (min, max) => ({ t: 'num', min, max });
const text = (max) => ({ t: 'text', max });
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

/** section → { feld: regel }. 'general' = Felder direkt auf der Server-Konfiguration. */
const SCHEMA = {
  general: { logChannel: channel(), messageLogChannel: channel() },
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
    channelId: channel(), message: text(1500), leaveChannelId: channel(), leaveMessage: text(1500), autoroles: roles,
  },
  deals: {
    freeChannelId: channel(), dealsChannelId: channel(),
    freePlatforms: manyOf(Object.keys(PLATFORMS)), dealStores: manyOf(Object.keys(STORES)),
    includeLoot: bool, minDiscount: int(0, 100), maxPrice: num(0, 1000), minRating: int(0, 100), maxPostsPerRun: int(1, 20),
    pingRole: role, dealPingRole: role, platformRoles: roleMap(Object.keys(PLATFORMS)),
  },
  tickets: { categoryId: channel('category'), supportRoles: roles },
  verify: { roleId: role },
  moderation: {
    warnActions: items(10, { count: req(int(1, 50)), action: req(oneOf(['timeout', 'kick', 'softban', 'ban'])), minutes: int(1, 40320) }, { unique: 'count' }),
  },
  leveling: {
    enabled: bool, xpMin: int(1, 100), xpMax: int(1, 100), cooldownSec: int(0, 3600),
    announce: oneOf(['channel', 'fixed', 'dm', 'off']), announceChannelId: channel(), message: text(1000),
    rewards: items(25, { level: req(int(1, 500)), roleId: req(role) }, { unique: 'level' }),
    stackRewards: bool, noXpRoles: roles, noXpChannels: channels,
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
    postMessage: text(500), liveMessage: text(500),
  },
};

const SNOWFLAKE = /^\d{15,22}$/;
const DOMAIN = /^(?=.{3,253}$)([a-z0-9-]{1,63}\.)+[a-z]{2,63}$/;

function cleanDomain(d) {
  return String(d).trim().toLowerCase().replace(/^https?:\/\//, '').replace(/^www\./, '').split(/[/?#]/)[0];
}

/**
 * @param {object} rule
 * @param {*} v Eingabewert
 * @param {{channels: Map<string,string>, roles: Set<string>}} ctx channels: id → 'text' | 'category' | 'voice' | …
 * @returns {{value?:*, error?:string}}
 */
function check(rule, v, ctx) {
  switch (rule.t) {
    case 'bool':
      return typeof v === 'boolean' ? { value: v } : { error: 'muss an/aus sein' };
    case 'int':
    case 'num': {
      const n = typeof v === 'string' && v.trim() !== '' ? Number(v) : v;
      if (typeof n !== 'number' || !Number.isFinite(n)) return { error: 'muss eine Zahl sein' };
      if (rule.t === 'int' && !Number.isInteger(n)) return { error: 'muss eine ganze Zahl sein' };
      if (n < rule.min || n > rule.max) return { error: `muss zwischen ${rule.min} und ${rule.max} liegen` };
      return { value: rule.t === 'num' ? Math.round(n * 100) / 100 : n };
    }
    case 'text': {
      if (typeof v !== 'string') return { error: 'muss Text sein' };
      const s = v.replace(/\r\n/g, '\n').trim();
      if (s.length > rule.max) return { error: `höchstens ${rule.max} Zeichen` };
      return { value: s };
    }
    case 'enum':
      return rule.values.includes(v) ? { value: v } : { error: `ungültig (erlaubt: ${rule.values.join(', ')})` };
    case 'enumList': {
      if (!Array.isArray(v)) return { error: 'muss eine Liste sein' };
      const bad = v.filter((x) => !rule.values.includes(x));
      if (bad.length) return { error: `unbekannt: ${bad.join(', ')}` };
      return { value: [...new Set(v)] };
    }
    case 'channel': {
      if (v === null || v === '') return { value: null };
      if (typeof v !== 'string' || !SNOWFLAKE.test(v)) return { error: 'ungültige Kanal-ID' };
      const kind = ctx.channels.get(v);
      if (!kind) return { error: 'Kanal gibt es auf dem Server nicht' };
      if (kind !== rule.kind) return { error: rule.kind === 'category' ? 'muss eine Kategorie sein' : 'muss ein Textkanal sein' };
      return { value: v };
    }
    case 'channelList': {
      if (!Array.isArray(v)) return { error: 'muss eine Liste sein' };
      const bad = v.filter((id) => typeof id !== 'string' || !ctx.channels.has(id));
      if (bad.length) return { error: `unbekannte Kanäle: ${bad.join(', ')}` };
      return { value: [...new Set(v)] };
    }
    case 'role': {
      if (v === null || v === '') return { value: null };
      if (typeof v !== 'string' || !ctx.roles.has(v)) return { error: 'Rolle gibt es auf dem Server nicht' };
      return { value: v };
    }
    case 'roleList': {
      if (!Array.isArray(v)) return { error: 'muss eine Liste sein' };
      const bad = v.filter((id) => typeof id !== 'string' || !ctx.roles.has(id));
      if (bad.length) return { error: `unbekannte Rollen: ${bad.join(', ')}` };
      return { value: [...new Set(v)] };
    }
    case 'words': {
      if (!Array.isArray(v)) return { error: 'muss eine Liste sein' };
      const list = [...new Set(v.map((w) => String(w).trim().toLowerCase()).filter(Boolean))];
      if (list.length > rule.maxItems) return { error: `höchstens ${rule.maxItems} Einträge` };
      const long = list.find((w) => w.length > rule.maxLen);
      if (long) return { error: `„${long.slice(0, 20)}…“ ist länger als ${rule.maxLen} Zeichen` };
      return { value: list };
    }
    case 'domains': {
      if (!Array.isArray(v)) return { error: 'muss eine Liste sein' };
      const list = [...new Set(v.map(cleanDomain).filter(Boolean))];
      const bad = list.filter((d) => !DOMAIN.test(d));
      if (bad.length) return { error: `keine gültige Domain: ${bad.join(', ')}` };
      if (list.length > 200) return { error: 'höchstens 200 Domains' };
      return { value: list };
    }
    case 'roleMap': {
      if (!v || typeof v !== 'object' || Array.isArray(v)) return { error: 'muss eine Zuordnung sein' };
      const out = {};
      for (const [k, id] of Object.entries(v)) {
        if (!rule.keys.includes(k)) return { error: `unbekannte Plattform: ${k}` };
        if (id === null || id === '') continue;
        if (typeof id !== 'string' || !ctx.roles.has(id)) return { error: `Rolle für ${k} gibt es nicht` };
        out[k] = id;
      }
      return { value: out };
    }
    case 'slug': {
      const s = String(v ?? '').trim().toLowerCase();
      return /^[a-z0-9äöüß_-]{1,32}$/.test(s) ? { value: s } : { error: 'nur Kleinbuchstaben, Zahlen, - und _ (max. 32)' };
    }
    case 'emoji': {
      const s = String(v ?? '').trim();
      if (/^<?a?:?[\w~]{2,32}:\d{15,22}>?$/.test(s)) return { value: s };
      return s && s.length <= 16 && /\p{Extended_Pictographic}/u.test(s) ? { value: s } : { error: 'kein gültiges Emoji' };
    }
    case 'color':
      if (v === null || v === '') return { value: null };
      return /^#[0-9a-f]{6}$/i.test(v) ? { value: v.toLowerCase() } : { error: 'Farbe als #rrggbb' };
    case 'timestamp': {
      const n = Number(v);
      if (!Number.isFinite(n)) return { error: 'ungültige Zeit' };
      if (n < Date.now() - 60000) return { error: 'liegt in der Vergangenheit' };
      if (n > Date.now() + 366 * 86400000) return { error: 'höchstens ein Jahr im Voraus' };
      return { value: Math.round(n) };
    }
    case 'id':
      return typeof v === 'string' && /^[a-z0-9]{4,24}$/.test(v) ? { value: v } : { value: crypto.randomBytes(6).toString('hex') };
    case 'items': {
      if (!Array.isArray(v)) return { error: 'muss eine Liste sein' };
      if (v.length > rule.max) return { error: `höchstens ${rule.max} Einträge` };
      const out = [];
      for (const [i, item] of v.entries()) {
        if (!item || typeof item !== 'object') return { error: `Eintrag ${i + 1}: ungültig` };
        const clean = {};
        for (const [k, r] of Object.entries(rule.fields)) {
          const empty = item[k] === undefined || item[k] === null || item[k] === '';
          if (empty && !r.required && r.t !== 'id') { clean[k] = r.t === 'channelList' || r.t === 'roleList' ? [] : r.t === 'bool' ? false : null; continue; }
          if (empty && r.required) return { error: `Eintrag ${i + 1}: ${k} fehlt` };
          const res = check(r, item[k], ctx);
          if (res.error) return { error: `Eintrag ${i + 1} (${k}): ${res.error}` };
          clean[k] = res.value;
        }
        for (const k of Object.keys(item)) if (!(k in rule.fields) && !['lastError', 'lastSentAt'].includes(k)) return { error: `Eintrag ${i + 1}: unbekanntes Feld ${k}` };
        out.push(clean);
      }
      if (rule.unique) {
        const seen = new Set();
        for (const it of out) {
          if (seen.has(it[rule.unique])) return { error: `„${it[rule.unique]}“ kommt doppelt vor` };
          seen.add(it[rule.unique]);
        }
      }
      return { value: out };
    }
    default:
      return { error: 'unbekannte Regel' };
  }
}

/**
 * Prüft eine Teil-Aktualisierung eines Abschnitts.
 * @returns {{ok:true, changes:object} | {ok:false, errors:Record<string,string>}}
 */
function validateSection(section, body, ctx) {
  const rules = SCHEMA[section];
  if (!rules) return { ok: false, errors: { _: `Unbekannter Bereich „${section}“` } };
  if (!body || typeof body !== 'object' || Array.isArray(body)) return { ok: false, errors: { _: 'Erwarte ein JSON-Objekt' } };
  const changes = {};
  const errors = {};
  for (const [key, value] of Object.entries(body)) {
    const rule = rules[key];
    if (!rule) { errors[key] = 'unbekanntes Feld'; continue; }
    const r = check(rule, value, ctx);
    if (r.error) errors[key] = r.error; else changes[key] = r.value;
  }
  return Object.keys(errors).length ? { ok: false, errors } : { ok: true, changes };
}

/** Wendet geprüfte Änderungen auf die Server-Konfiguration an (gleiches Objekt bleibt erhalten). */
function applyChanges(cfg, section, changes) {
  const target = section === 'general' ? cfg : cfg[section];
  Object.assign(target, changes);
  return target;
}

module.exports = { SCHEMA, validateSection, applyChanges, cleanDomain, ACTIONS, COMPROMISED };
