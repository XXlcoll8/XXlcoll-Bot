// Kleiner JSON-Speicher: eine Datei data/db.json, atomar geschrieben (tmp + rename).
// Reicht für einen oder einige Server; kein nativer Build nötig.
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, '..', '..', 'data');
const FILE = path.join(DATA_DIR, 'db.json');

const GUILD_DEFAULTS = {
  logChannel: null,          // Moderations-Log
  messageLogChannel: null,   // gelöschte / bearbeitete Nachrichten
  honeypot: {
    enabled: false,
    channelId: null,
    action: 'softban',        // softban | ban | kick | timeout
    timeoutMinutes: 1440,
    exemptRoles: [],
    dm: true,
    count: 0,
  },
  automod: {
    enabled: true,
    antiInvite: true,
    antiScam: true,
    antiSpam: true,
    antiDuplicate: true,      // gleiche Nachricht in vielen Kanälen = gehackter Account
    antiMassMention: true,
    massMentionLimit: 5,
    badWords: [],
    minAccountAgeDays: 0,     // 0 = aus
    compromisedAction: 'timeout', // bei Scam-Link / Kanal-Spam: timeout | softban | ban | kick | delete
    exemptRoles: [],
    exemptChannels: [],
    allowedDomains: [],       // vom Scam-Filter ausgenommene Domains
  },
  welcome: {
    channelId: null,
    message: 'Willkommen {user} auf **{server}**! Du bist Mitglied Nr. {count}. 🎮',
    leaveChannelId: null,
    leaveMessage: '**{name}** hat den Server verlassen.',
    autoroles: [],
  },
  deals: {
    freeChannelId: null,       // Gratis-Spiele (Epic, GamerPower)
    dealsChannelId: null,      // Rabatte (Steam, CheapShark-Shops)
    freePlatforms: ['epic', 'steam', 'gog', 'ubisoft', 'ea', 'battlenet'], // itch.io/DRM-frei sind oft Kleinkram → per /dealfeed plattform zuschaltbar
    dealStores: ['steam', 'gog', 'epic', 'humble', 'fanatical', 'gmg', 'ubisoft', 'ea', 'gamesplanet', 'indiegala'],
    includeLoot: false,        // DLC / Ingame-Items aus GamerPower
    minDiscount: 75,
    maxPrice: 30,
    minRating: 80,             // Steam-Bewertung in % (CheapShark)
    maxPostsPerRun: 6,
    pingRole: null,            // allgemeine Rolle für Gratis-Spiele
    dealPingRole: null,        // Rolle für Rabatt-Posts
    platformRoles: {},         // { epic: roleId, steam: roleId, ... }
  },
  tickets: { categoryId: null, supportRoles: [], counter: 0, open: {} },
  verify: { roleId: null },
  moderation: {
    warnActions: [],           // [{ count, action: timeout|kick|softban|ban, minutes }] – automatische Strafe ab X Verwarnungen
  },
  leveling: {
    enabled: false,
    xpMin: 15, xpMax: 25, cooldownSec: 60,
    announce: 'channel',       // channel (wo geschrieben wurde) | fixed (announceChannelId) | dm | off
    announceChannelId: null,
    message: '🎉 {user} ist jetzt **Level {level}**!',
    rewards: [],               // [{ level, roleId }]
    stackRewards: true,        // false = nur die höchste Belohnungsrolle behalten
    noXpRoles: [], noXpChannels: [],
  },
  autoresponder: { enabled: true, items: [] },   // [{ id, trigger, match, response, reply, cooldownSec, channels }]
  tags: { items: [] },                            // [{ name, content }] → /tag name
  starboard: { enabled: false, channelId: null, emoji: '⭐', threshold: 3, selfStar: false, ignoredChannels: [] },
  reactionRoles: { messages: [] },                // [{ messageId, channelId, title, mode, pairs: [{ emoji, roleId }] }]
  scheduled: { items: [] },                       // [{ id, channelId, title, text, color, roleId, nextAt, repeat }]
  // Social Media: feeds [{ uid, platform, id, name, url, avatar, via, channelId, pingRole, message, seen, lastPublished, live, lastError }]
  socials: {
    channelId: null, liveChannelId: null, pingRole: null, liveEnd: 'edit',
    postMessage: '{emoji} **{author}** {action}!', liveMessage: '🔴 **{author}** ist jetzt live auf {platform}!', feeds: [],
  },
  counters: { items: [] },                        // [{ channelId, type, template }]
};

let db = { guilds: {}, warnings: {}, giveaways: {}, posted: {}, events: {}, stats: {}, levels: {}, starPosts: {}, sessions: {} };
const MAX_EVENTS = 300;
let saveTimer = null;

function deepMerge(defaults, value) {
  if (Array.isArray(defaults)) return Array.isArray(value) ? value : [...defaults];
  if (defaults && typeof defaults === 'object') {
    const out = {};
    const v = value && typeof value === 'object' ? value : {};
    for (const k of Object.keys(defaults)) out[k] = deepMerge(defaults[k], v[k]);
    for (const k of Object.keys(v)) if (!(k in out)) out[k] = v[k];
    return out;
  }
  return value === undefined ? defaults : value;
}

function load() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  if (!fs.existsSync(FILE)) return;
  try {
    const raw = JSON.parse(fs.readFileSync(FILE, 'utf8'));
    db = { ...db, ...raw };
    merged.clear();
  } catch (err) {
    const broken = FILE + '.defekt-' + Date.now();
    fs.copyFileSync(FILE, broken);
    console.error(`[store] db.json unlesbar, Kopie unter ${broken}:`, err.message);
  }
}

function saveNow() {
  clearTimeout(saveTimer);
  saveTimer = null;
  const tmp = FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(db, null, 2), 'utf8');
  fs.renameSync(tmp, FILE);
}

function save() {
  if (saveTimer) return;
  saveTimer = setTimeout(() => {
    try { saveNow(); } catch (err) { console.error('[store] Speichern fehlgeschlagen:', err); }
  }, 500);
}

const merged = new Set();

const OLD_YT_MESSAGE = '📺 **{author}** hat ein neues Video hochgeladen: **{title}**';
/** Alte Einstellungsformate übernehmen (früherer Bereich „youtube“ → „socials“). */
function migrate(g) {
  const yt = g.youtube;
  if (!yt) return;
  g.socials.channelId ??= yt.channelId ?? null;
  g.socials.pingRole ??= yt.pingRole ?? null;
  const custom = yt.message && yt.message !== OLD_YT_MESSAGE ? yt.message : '';
  for (const f of yt.feeds ?? []) {
    if (g.socials.feeds.some((x) => x.platform === 'youtube' && x.id === f.id)) continue;
    g.socials.feeds.push({
      uid: crypto.randomBytes(4).toString('hex'), platform: 'youtube', id: f.id, name: f.name ?? f.id,
      url: `https://www.youtube.com/channel/${f.id}`, avatar: null, via: null, channelId: null, pingRole: null, message: custom,
      seen: f.seen ?? [], lastPublished: f.lastPublished ?? Date.now(), live: null, lastError: f.lastError ?? null, failCount: 0,
      checkedAt: null, addedAt: f.addedAt ?? Date.now(),
    });
  }
  delete g.youtube;
  save();
}

/**
 * Konfiguration eines Servers (mit Standardwerten ergänzt, direkt veränderbar; danach save()).
 * Liefert bei jedem Aufruf DASSELBE Objekt – nur beim ersten Zugriff wird mit den Standardwerten
 * zusammengeführt. Sonst gingen Änderungen an einer gehaltenen Referenz verloren, wenn während
 * eines await ein anderes Ereignis store.guild() aufruft.
 */
function guild(guildId) {
  if (!merged.has(guildId) || !db.guilds[guildId]) {
    db.guilds[guildId] = deepMerge(GUILD_DEFAULTS, db.guilds[guildId]);
    migrate(db.guilds[guildId]);
    merged.add(guildId);
  }
  return db.guilds[guildId];
}

function warnings(guildId, userId) {
  db.warnings[guildId] ??= {};
  db.warnings[guildId][userId] ??= [];
  return db.warnings[guildId][userId];
}

/** Aktivitätsprotokoll fürs Dashboard (neueste zuerst, begrenzt). */
function events(guildId) {
  db.events ??= {};
  db.events[guildId] ??= [];
  return db.events[guildId];
}

function addEvent(guildId, entry) {
  const list = events(guildId);
  list.unshift({ at: Date.now(), ...entry });
  if (list.length > MAX_EVENTS) list.length = MAX_EVENTS;
  save();
}

/** Rohdaten-Bereiche pro Server (nicht Teil der Konfiguration). */
function area(name, guildId) {
  db[name] ??= {};
  db[name][guildId] ??= {};
  return db[name][guildId];
}
const stats = (guildId) => area('stats', guildId);         // { days: { 'YYYY-MM-DD': {...} } }
const levels = (guildId) => area('levels', guildId);       // { userId: { xp, messages, last } }
const starPosts = (guildId) => area('starPosts', guildId); // { originalMessageId: starboardMessageId }
function sessions() { db.sessions ??= {}; return db.sessions; }

/** Alle Verwarnungen eines Servers: { userId: [ … ] } */
function allWarnings(guildId) {
  return db.warnings[guildId] ?? {};
}

/** Anzahl gemerkter Deal-Schlüssel (ohne Titel-Schlüssel) */
function postedCount(guildId) {
  return Object.keys(db.posted[guildId] ?? {}).filter((k) => !/^f?t:/.test(k)).length;
}

/** Merkt sich bereits gepostete Deals pro Server. true = neu (und jetzt gemerkt). */
function markPosted(guildId, key) {
  db.posted[guildId] ??= {};
  if (db.posted[guildId][key]) return false;
  db.posted[guildId][key] = Date.now();
  save();
  return true;
}

function wasPosted(guildId, key) {
  return Boolean(db.posted[guildId]?.[key]);
}

function prunePosted(maxAgeDays = 90) {
  const limit = Date.now() - maxAgeDays * 86400000;
  for (const g of Object.values(db.posted)) {
    for (const [k, t] of Object.entries(g)) if (t < limit) delete g[k];
  }
  save();
}

module.exports = {
  load, save, saveNow, guild, warnings, allWarnings, events, addEvent, postedCount, markPosted, wasPosted, prunePosted,
  stats, levels, starPosts, sessions,
  get giveaways() { return db.giveaways; },
  GUILD_DEFAULTS, DATA_DIR, _deepMerge: deepMerge,
};
