// Kleiner JSON-Speicher: eine Datei data/db.json, atomar geschrieben (tmp + rename).
// Reicht für einen oder einige Server; kein nativer Build nötig.
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, '..', '..', 'data');
const FILE = path.join(DATA_DIR, 'db.json');

const GUILD_DEFAULTS = {
  general: {
    language: 'en',            // Sprache des Bots auf diesem Server (src/locales/<sprache>); neue Server: aus preferredLocale
    region: 'us',              // Shop-Region (Steam cc / Epic country / Währung), siehe lib/guildprefs REGIONS
    timezone: 'UTC',           // IANA-Zeitzone für Statistiken, Datumsangaben, geplante Nachrichten
    color: null,               // eigene Embed-Farbe (Zahl 0xRRGGBB) statt Marken-Lila; null = Standard
    footer: null,              // eigene Fußzeile unter öffentlichen Bot-Posts; null = keine
    disabled: [],              // abgeschaltete Module (Schlüssel aus guildprefs MODULES)
    onboarded: false,          // Begrüßung nach dem Einladen schon gesendet
  },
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
    message: null,             // null = Standardtext der Server-Sprache (defaults.welcome.message)
    leaveChannelId: null,
    leaveMessage: null,        // null = defaults.welcome.leaveMessage
    // Begrüßungskarte. mode 'embed' = Embed mit Avatar + Bild (title null = Standardtext, imageUrl null = Server-Banner);
    // mode 'image' = selbst gezeichnetes PNG (lib/welcomecard.js): theme, background null|'banner'|https-URL, accent null = Server-Farbe,
    // headline/subtitle null = Standardtext der Server-Sprache, overlay 0–80 (% Abdunkelung des Hintergrunds), leave = auch beim Abschied
    card: { enabled: false, title: null, imageUrl: null, mode: 'image', theme: 'aurora', background: null, accent: null, headline: null, subtitle: null, overlay: 40, leave: false },
    autoroles: [],
  },
  deals: {
    freeChannelId: null,       // Gratis-Spiele (Epic, GamerPower)
    dealsChannelId: null,      // Rabatte (Steam, CheapShark-Shops)
    freePlatforms: ['epic', 'steam', 'gog', 'ubisoft', 'ea', 'battlenet', 'itchio', 'drm-free', 'pc'], // Konsolen/Mobile per /dealfeed plattform zuschaltbar
    dealStores: ['steam', 'gog', 'epic', 'humble', 'fanatical', 'gmg', 'ubisoft', 'ea', 'gamesplanet', 'indiegala'],
    includeLoot: true,         // DLC / Ingame-Items aus GamerPower (nur frisch veröffentlichte, siehe dealfeed LOOT_MAX_AGE)
    minDiscount: 75,
    maxPrice: 30,
    minRating: 80,             // Steam-Bewertung in % (CheapShark)
    publish: true,             // in Ankündigungskanälen automatisch veröffentlichen (andere Server können folgen)
    markExpired: true,         // abgelaufene Aktionen grau markieren und den Knopf entfernen
    maxPostsPerRun: 6,
    style: { image: 'large', showRating: true, showEnd: true, showOriginal: true, buttons: true },   // Aussehen der Deal-Posts; image: large | thumbnail | none
    pingRole: null,            // allgemeine Rolle für Gratis-Spiele
    dealPingRole: null,        // Rolle für Rabatt-Posts
    platformRoles: {},         // { epic: roleId, steam: roleId, ... }
    // 'general' = Gratis-/Rabatt-Kanal oben (bisheriges Verhalten) · 'self-select' = je Quelle ein Kanal + Rolle, Mitglieder wählen selbst
    mode: 'general',
    // Quellen-Schlüssel: lib/deals/sources.js. Kennungen schreibt nur der Bot (features/dealpick.js sync/cleanup/panel), nie das Dashboard.
    selfSelect: {
      sources: [],             // gewählte Quellen (Reihenfolge = Reihenfolge der Kanäle)
      categoryName: null,      // null = „Deals“ in der Server-Sprache
      allRole: false,          // zusätzliche Rolle „Alle Deals“, die alle Kanäle sieht
      pingOnPost: false,       // Quellen-Rolle bei neuen Posts erwähnen (mentionOnce)
      categoryId: null,
      channels: {},            // { quelle: channelId }
      roles: {},               // { quelle: roleId }
      allRoleId: null,
      panel: { channelId: null, messageId: null },
    },
  },
  tickets: { categoryId: null, supportRoles: [], counter: 0, open: {}, questions: [], claim: true, meta: {} },
  verify: { roleId: null, captcha: false },
  antiraid: { enabled: false, joins: 10, seconds: 30, action: 'kick', minutes: 10, alertRole: null, lockdown: false },
  lockdown: { active: false, auto: false, prev: {}, since: null },
  voice: { createChannelId: null, categoryId: null, nameTemplate: '🔊 {name}', userLimit: 0 },
  lfg: { channelId: null, pingRole: null },
  suggestions: { channelId: null, threads: true, counter: 0 },
  moderation: {
    warnActions: [],           // [{ count, action: timeout|kick|softban|ban, minutes }] – automatische Strafe ab X Verwarnungen
  },
  leveling: {
    enabled: false,
    voiceXp: 0,                // XP je Minute im Sprachkanal (0 = aus)
    xpMin: 15, xpMax: 25, cooldownSec: 60,
    announce: 'channel',       // channel (wo geschrieben wurde) | fixed (announceChannelId) | dm | off
    announceChannelId: null,
    message: null,             // null = defaults.leveling.message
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
    postMessage: null, liveMessage: null, feeds: [],   // null = defaults.socials.postMessage / liveMessage
  },
  counters: { items: [] },                        // [{ channelId, type, template }]
  appearance: { nick: null, bio: null, avatar: false, banner: false, updatedAt: null },   // eigenes Bot-Profil auf diesem Server (lib/appearance.js)
  // ---- Erweiterungen (src/features, Regeln: docs/erweiterungen-regeln.md) ----
  antinuke: {
    enabled: false, windowSec: 60, action: 'strip',   // strip (alle Rollen weg) | quarantine | ban | kick
    limits: { channelDelete: 3, channelCreate: 10, roleDelete: 3, roleCreate: 10, ban: 5, kick: 5, webhookCreate: 3, emojiDelete: 5 },
    whitelist: [],             // Nutzer-IDs, die nie gestoppt werden (Eigentümer immer)
    botAdd: 'alert',           // unbekannter Bot hinzugefügt: alert | kick | off
    alertChannelId: null,      // null = Mod-Log
  },
  quarantine: { roleId: null, channelId: null, restoreOnRelease: true },
  stickyRoles: { enabled: true, punishments: true, roles: [], all: false },   // Strafrollen/Timeout beim Wiederbeitritt zurückgeben; roles = weitere feste Rollen; all = alle Rollen
  nativeAutomod: { enabled: false, keywords: [], allow: [], blockSpam: true, mentionLimit: 6, blockInvites: false, alertChannelId: null, ruleIds: {} },
  phishing: { enabled: true },   // öffentliche Phishing-Domainliste zusätzlich zum eigenen Scam-Filter
  backups: { auto: 'weekly', keep: 5 },   // auto: off | daily | weekly
  invites: { enabled: true, logChannelId: null, fakeDays: 7 },
  cases: { counter: 0 },
  appeals: { enabled: false, channelId: null, cooldownDays: 30 },
  modmail: { enabled: false, channelId: null, staffRoles: [], greeting: null, closeMessage: null, anonymous: false },
  sticky: { items: [] },        // [{ channelId, content, embed, lastMessageId, every }]
  autothread: { channels: [] }, // [{ channelId, name, archiveMinutes }]
  autopublish: { channels: [] },
  birthdays: { channelId: null, roleId: null, message: null, hour: 9 },
  dashboardAccess: { roles: [] },   // [{ roleId, sections: [...] }] – Moderatoren ohne „Server verwalten“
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
  // Ohne Einrückung (kleiner, schneller) und nur für den Bot-Benutzer lesbar: Die Datei enthält Sitzungen und Verwarnungen
  fs.writeFileSync(tmp, JSON.stringify(db), { encoding: 'utf8', mode: 0o600 });
  fs.renameSync(tmp, FILE);
  try { fs.chmodSync(FILE, 0o600); } catch { /* z. B. unter Windows ohne Wirkung */ }
}

/* Gespeichert wird die ganze Datei. Bei regem Betrieb (jede Nachricht zählt für Statistik und Level) wären das zwei
   komplette Schreibvorgänge pro Sekunde; darum sammelt save() Änderungen ein paar Sekunden lang. Beim Beenden
   schreibt index.js mit saveNow() sofort. */
const SAVE_DELAY_MS = 3000;
function save() {
  if (saveTimer) return;
  saveTimer = setTimeout(() => {
    try { saveNow(); } catch (err) { console.error('[store] Speichern fehlgeschlagen:', err); }
  }, SAVE_DELAY_MS);
}

const merged = new Set();

const OLD_YT_MESSAGE = '📺 **{author}** hat ein neues Video hochgeladen: **{title}**';
/** Alte Einstellungsformate übernehmen (früherer Bereich „youtube“ → „socials“). */
const OLD_FREE_PLATFORMS = ['epic', 'steam', 'gog', 'ubisoft', 'ea', 'battlenet'];

/** Frühere deutsche Standardtexte: stehen sie noch unverändert in einer Einstellung, gilt wieder der Standard der Sprache. */
const OLD_DEFAULT_TEXTS = {
  'welcome.message': 'Willkommen {user} auf **{server}**! Du bist Mitglied Nr. {count}. 🎮',
  'welcome.leaveMessage': '**{name}** hat den Server verlassen.',
  'leveling.message': '🎉 {user} ist jetzt **Level {level}**!',
  'socials.postMessage': '{emoji} **{author}** {action}!',
  'socials.liveMessage': '🔴 **{author}** ist jetzt live auf {platform}!',
};
const ALL_UPGRADES = ['deals-more', 'i18n', 'prefs', 'card-image'];

function migrate(g) {
  // 08.12.2026: mehr Gratis-Quellen. Nur Server, die die alten Standardwerte nie geändert haben, bekommen die neuen.
  g.upgrades ??= [];
  if (!g.upgrades.includes('deals-more')) {
    const d = g.deals;
    if (d.freePlatforms.length === OLD_FREE_PLATFORMS.length && OLD_FREE_PLATFORMS.every((k) => d.freePlatforms.includes(k))) {
      d.freePlatforms.push('itchio', 'drm-free', 'pc');
      d.includeLoot = true;
    }
    g.upgrades.push('deals-more');
    save();
  }
  // 08.12.2026: Bot mehrsprachig. Bisherige Server behalten ihre Deal-Sprache (bzw. Deutsch) als Server-Sprache.
  if (!g.upgrades.includes('i18n')) {
    g.general.language = g.deals?.language === 'en' ? 'en' : 'de';
    if (g.deals) delete g.deals.language;
    for (const [p, old] of Object.entries(OLD_DEFAULT_TEXTS)) {
      const [sec, key] = p.split('.');
      if (g[sec] && g[sec][key] === old) g[sec][key] = null;
    }
    g.upgrades.push('i18n');
    save();
  }
  // 09.12.2026: Region/Zeitzone je Server. Bestehende Server liefen bisher fest mit Deutschland / Europe/Berlin.
  if (!g.upgrades.includes('prefs')) {
    g.general.region = 'de';
    g.general.timezone = process.env.STATS_TZ || 'Europe/Berlin';
    g.general.onboarded = true;
    g.upgrades.push('prefs');
    save();
  }
  // 10.12.2026: Begrüßungskarte als Bild (mode 'image' ist neuer Standard). Wer die alte Embed-Karte schon an hatte, behält sie.
  if (!g.upgrades.includes('card-image')) {
    if (g.welcome?.card?.enabled) g.welcome.card.mode = 'embed';
    g.upgrades.push('card-image');
    save();
  }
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
    const fresh = !db.guilds[guildId];
    db.guilds[guildId] = deepMerge(GUILD_DEFAULTS, db.guilds[guildId]);
    if (fresh) db.guilds[guildId].upgrades = [...ALL_UPGRADES];   // neue Server haben schon alles im neuen Format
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
const dealMsgs = (guildId) => area('dealMsgs', guildId);   // { messageId: { channelId, end } } – Deal-Posts mit Ablaufdatum
const tempVoice = (guildId) => area('tempVoice', guildId); // { channelId: ownerId } – Join-to-Create-Kanäle
const lfg = (guildId) => area('lfg', guildId);             // { messageId: { hostId, game, slots, members, … } }
const suggestions = (guildId) => area('suggestions', guildId); // { messageId: { n, authorId, text, up, down, status, … } }
const tempBans = (guildId) => area('tempBans', guildId);   // { userId: { until, by, reason } } – zeitlich begrenzte Banns
function sessions() { db.sessions ??= {}; return db.sessions; }
/** Wunschlisten je Nutzer (serverübergreifend): { userId: { items: [...], dmBlocked } } */
function wishlist() { db.wishlist ??= {}; return db.wishlist; }
/** Erinnerungen je Nutzer (serverübergreifend): { id: { userId, guildId, channelId, at, text, created } } */
function reminders() { db.reminders ??= {}; return db.reminders; }
/** Feedback/Fragen an den Bot-Besitzer (je Nutzer, serverübergreifend): { seq, items: { id: { userId, type, status, messages: [...] } } } – Logik in features/feedback.js */
function feedback() {
  if (!db.feedback || typeof db.feedback !== 'object') db.feedback = { seq: 0, items: {} };
  db.feedback.items ??= {};
  db.feedback.seq ??= 0;
  return db.feedback;
}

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

/* Datensparsamkeit: Wird der Bot von einem Server entfernt, merken wir uns den Zeitpunkt. Kommt er innerhalb der Frist
   zurück, ist alles noch da; sonst löscht purgeLeft() alle Daten dieses Servers. */
const PER_GUILD = ['guilds', 'warnings', 'posted', 'events', 'stats', 'levels', 'starPosts', 'dealMsgs', 'tempBans', 'tempVoice', 'lfg', 'suggestions',
  // Erweiterungen (src/features) – Bereiche je Server über area(name, guildId)
  'cases', 'quarantined', 'stickyMembers', 'invites', 'tempRoles', 'birthdays', 'modmail', 'appeals', 'antinuke'];
function left() { db.left ??= {}; return db.left; }
function markLeft(guildId, at = Date.now()) { if (!left()[guildId]) { left()[guildId] = at; save(); } }
function markJoined(guildId) { if (left()[guildId]) { delete left()[guildId]; save(); } }

/** Alle Server-IDs, zu denen Daten gespeichert sind. */
function knownGuildIds() {
  const ids = new Set();
  for (const name of PER_GUILD) for (const id of Object.keys(db[name] ?? {})) ids.add(id);
  for (const g of Object.values(db.giveaways ?? {})) if (g?.guildId) ids.add(g.guildId);
  return [...ids];
}

/** Daten aller Server löschen, die der Bot seit mehr als `days` Tagen verlassen hat. Liefert die gelöschten IDs. */
function purgeLeft(days = 30) {
  const limit = Date.now() - days * 86400000;
  const gone = Object.entries(left()).filter(([, at]) => at < limit).map(([id]) => id);
  for (const id of gone) {
    for (const name of PER_GUILD) if (db[name]) delete db[name][id];
    for (const [mid, g] of Object.entries(db.giveaways ?? {})) if (g?.guildId === id) delete db.giveaways[mid];
    delete db.left[id];
    merged.delete(id);
    // Server-Backups liegen als Dateien unter data/backups/<id>/
    if (/^\d{15,22}$/.test(String(id))) { try { fs.rmSync(path.join(DATA_DIR, 'backups', String(id)), { recursive: true, force: true }); } catch { /* egal */ } }
  }
  if (gone.length) save();
  return gone;
}

module.exports = {
  load, save, saveNow, guild, warnings, allWarnings, events, addEvent, postedCount, markPosted, wasPosted, prunePosted,
  markLeft, markJoined, knownGuildIds, purgeLeft, LEFT_KEEP_DAYS: 30,
  stats, levels, starPosts, dealMsgs, tempBans, tempVoice, lfg, suggestions, sessions, wishlist, reminders, feedback,
  get giveaways() { return db.giveaways; },
  area, GUILD_DEFAULTS, DATA_DIR, _deepMerge: deepMerge, _migrate: migrate,
};
