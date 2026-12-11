// Social-Media-Benachrichtigungen: neue Beiträge (YouTube, TikTok, Instagram, X, Bluesky, Reddit, RSS …)
// und Livestreams (Twitch, Kick). Plattformen in lib/socials/providers.js.
const crypto = require('crypto');
const { EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle, PermissionFlagsBits } = require('discord.js');
const store = require('../lib/store');
const i18n = require('../lib/i18n');
const guildprefs = require('../lib/guildprefs');
const { formatDuration } = require('../lib/util');
const { PROVIDERS, fetchPosts, providerLabel, providerAction, localize } = require('../lib/socials/providers');

// Texte: src/locales/*/socials.json. Öffentliche Meldungen und lastError in der Server-Sprache,
// Fehler beim Hinzufügen/Testen in der Sprache des Aufrufers (lang-Parameter).
const MAX_FEEDS = 30;
const POST_EVERY = 10 * 60000;
const LIVE_EVERY = 2 * 60000;
const GUILD_BUDGET_MS = 60000;   // Zeit je Server und Durchlauf
const CONCURRENT_GUILDS = 4;     // so viele Server werden gleichzeitig geprüft
const OFFLINE_CHECKS = 3; // so oft hintereinander offline, bevor ein Stream als beendet gilt (≈ 6 Min.)

const truncate = (s, n) => { const t = String(s ?? ''); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };
const httpUrl = (u) => (typeof u === 'string' && u.length <= 2000 && /^https?:\/\/\S+$/.test(u) ? u : null);
const fill = (tpl, vars) => Object.entries(vars).reduce((s, [k, v]) => s.replaceAll(`{${k}}`, v ?? ''), String(tpl ?? ''));

// Gleiche Kanäle auf mehreren Servern nur einmal pro Durchlauf abrufen.
const cache = new Map();
function cached(key, ttl, fn) {
  // Abgelaufene Einträge wegräumen (sonst bleiben große Feed-Antworten für immer im Arbeitsspeicher)
  if (cache.size > 200) for (const [k, v] of cache) if (Date.now() - v.at > 5 * 60000) cache.delete(k);
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < ttl) return hit.promise;
  const promise = fn();
  cache.set(key, { at: Date.now(), promise });
  promise.catch(() => cache.delete(key));
  return promise;
}

const adding = new Set();        // Server, auf denen gerade ein Konto hinzugefügt wird
const lastManual = new Map();    // guildId → Zeitpunkt des letzten Hinzufügens/Tests
/** Fehler mit Text aus socials.errors.<key> in der Sprache lang. */
const err = (lang, key, vars) => new Error(i18n.t(lang, `socials.errors.${key}`, vars));

/** Mindestens 3 Sekunden zwischen Aktionen eines Servers, die fremde Adressen abrufen. */
function throttle(guildId, lang = i18n.DEFAULT_LANG) {
  const now = Date.now();
  if (lastManual.size > 5000) for (const [k, t] of lastManual) if (now - t > 60000) lastManual.delete(k);
  if (now - (lastManual.get(guildId) ?? 0) < 3000) throw err(lang, 'wait');
  lastManual.set(guildId, now);
}

function feedsOf(guildId) { return store.guild(guildId).socials.feeds; }
function findFeed(guildId, uid) { return feedsOf(guildId).find((f) => f.uid === uid) ?? null; }

/**
 * Eintrag anlegen. Vorhandene Beiträge bzw. ein laufender Stream gelten als bekannt (kein Nachposten).
 * lang = Sprache der Fehlermeldungen (Slash-Befehl: userLang; sonst Server-Sprache).
 */
async function addFeed(guildId, platform, input, { channelId = null, pingRole = null, lang = i18n.guildLang(guildId) } = {}) {
  const p = typeof platform === 'string' && Object.hasOwn(PROVIDERS, platform) ? PROVIDERS[platform] : null;
  if (!p) throw err(lang, 'unknownPlatform');
  const needs = p.needs?.(lang);
  if (needs) throw new Error(needs);
  if (!String(input ?? '').trim()) throw err(lang, 'needInput');
  const cfg = store.guild(guildId).socials;
  if (cfg.feeds.length >= MAX_FEEDS) throw err(lang, 'maxFeeds', { max: MAX_FEEDS });
  // Je Server nur ein Hinzufügen gleichzeitig und mit Abstand: Jeder Versuch ruft fremde Adressen ab, und parallele
  // Versuche würden die Obergrenze umgehen.
  if (adding.has(guildId)) throw err(lang, 'busy');
  throttle(guildId, lang);
  adding.add(guildId);
  try {
    return await addFeedLocked(cfg, p, platform, input, { channelId, pingRole, lang });
  } catch (e) {
    throw localize(e, lang);
  } finally { adding.delete(guildId); }
}

async function addFeedLocked(cfg, p, platform, input, { channelId, pingRole, lang }) {
  const r = await p.resolve(String(input).trim().slice(0, 300));
  if (cfg.feeds.length >= MAX_FEEDS) throw err(lang, 'maxFeeds', { max: MAX_FEEDS });
  if (cfg.feeds.some((f) => f.platform === platform && f.id === r.id)) throw err(lang, 'exists', { name: r.name });
  const feed = {
    uid: crypto.randomBytes(4).toString('hex'), platform, id: truncate(r.id, 300), name: truncate(r.name, 100), url: httpUrl(r.url), avatar: httpUrl(r.avatar),
    via: r.via ?? null, channelId, pingRole, message: '', seen: [], lastPublished: Date.now(), live: null,
    lastError: null, failCount: 0, checkedAt: Date.now(), addedAt: Date.now(),
  };
  if (p.kind === 'posts') {
    const { items } = await fetchPosts(feed).catch(() => ({ items: [] }));
    feed.seen = items.slice(0, 30).map((i) => i.id);
    feed.lastPublished = Math.max(0, ...items.map((i) => i.published)) || Date.now();
  } else if (r.live?.live) {
    feed.live = { since: r.live.startedAt ?? Date.now(), streamId: r.live.streamId, messageId: null, channelId: null, title: truncate(r.live.title, 300), game: truncate(r.live.game, 100), offline: 0 };
  }
  cfg.feeds.push(feed);
  store.save();
  return feed;
}

function removeFeed(guildId, uid) {
  const cfg = store.guild(guildId).socials;
  const before = cfg.feeds.length;
  cfg.feeds = cfg.feeds.filter((f) => f.uid !== uid);
  store.save();
  return before !== cfg.feeds.length;
}

/** channelId/pingRole: null = Standard, pingRole 'none' = niemanden; message '' = Standardtext. */
function updateFeed(guildId, uid, changes) {
  const feed = findFeed(guildId, uid);
  if (!feed) return null;
  for (const k of ['channelId', 'pingRole', 'message']) if (k in changes) feed[k] = changes[k];
  store.save();
  return feed;
}

function targetChannel(guild, cfg, feed, live) {
  const id = feed.channelId || (live && cfg.liveChannelId) || cfg.channelId;
  const ch = id && guild.channels.cache.get(id);
  if (!ch?.isTextBased()) return null;
  const perms = ch.permissionsFor(guild.members.me);
  return perms?.has([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.EmbedLinks]) ? ch : null;
}
const pingOf = (cfg, feed) => (feed.pingRole === 'none' ? null : feed.pingRole || cfg.pingRole || null);
const mention = (role) => (role ? { roles: [role] } : { parse: [] });

/** Eigene Farbe des Servers statt der Plattformfarbe (nur mit guild). */
const colorFor = (guild, wanted) => (guild ? guildprefs.postColor(guild, wanted) : wanted);
/** Eigene Fußzeile des Servers anhängen (zuletzt aufrufen). */
const withFooter = (e, guild) => (guild ? guildprefs.applyFooter(e, guild) : e);

/**
 * Meldung für einen neuen Beitrag. lang = Server-Sprache (Standardtext, {action}, Plattformname).
 * guild (Objekt/ID, optional) = Server für eigene Farbe und Fußzeile.
 */
function postMessage(cfg, feed, item, name, lang = i18n.DEFAULT_LANG, guild = null) {
  const p = PROVIDERS[feed.platform];
  const url = httpUrl(item.url);
  const role = pingOf(cfg, feed);
  const label = providerLabel(feed.platform, lang);
  const tpl = feed.message || i18n.template(cfg.postMessage, lang, 'defaults.socials.postMessage');
  const text = fill(tpl, { author: name, title: item.title, url: url ?? '', platform: label, action: providerAction(feed.platform, lang), emoji: p.emoji });
  let content = `${role ? `<@&${role}> ` : ''}${text}`;
  if (!p.embed && url && !text.includes(url)) content += `\n${url}`;
  const embeds = [];
  if (p.embed) {
    const e = new EmbedBuilder().setColor(colorFor(guild, p.color))
      .setAuthor({ name: truncate(`${name} · ${label}`, 256), iconURL: httpUrl(feed.avatar) ?? undefined, url: httpUrl(feed.url) ?? undefined })
      .setTitle(truncate(item.title || i18n.t(lang, 'socials.post.newPost'), 256))
      .setTimestamp(item.published || Date.now());
    if (url) e.setURL(url);
    if (item.text && item.text.trim() !== String(item.title ?? '').trim()) e.setDescription(truncate(item.text, 400));
    if (httpUrl(item.image)) e.setImage(item.image);
    embeds.push(withFooter(e, guild));
  }
  return { content: truncate(content, 2000), embeds, allowedMentions: mention(role) };
}

/** Dauer in ganzen Minuten (mindestens 1), z. B. „1 Std 5 Min“ / „1 h 5 min“. */
const fmtDuration = (ms, lang) => formatDuration(Math.max(1, Math.round(ms / 60000)) * 60000, lang);
const numberFormats = new Map();
const nf = (lang) => {
  if (!numberFormats.has(lang)) numberFormats.set(lang, new Intl.NumberFormat(lang === 'de' ? 'de-DE' : 'en-US'));
  return numberFormats.get(lang);
};

/** Meldung für einen Livestream. lang = Server-Sprache, guild wie bei postMessage. */
function liveMessage(cfg, feed, st, lang = i18n.DEFAULT_LANG, guild = null) {
  const p = PROVIDERS[feed.platform];
  const url = httpUrl(st.url) ?? httpUrl(feed.url);
  const role = pingOf(cfg, feed);
  const label = providerLabel(feed.platform, lang);
  const tpl = feed.message || i18n.template(cfg.liveMessage, lang, 'defaults.socials.liveMessage');
  const text = fill(tpl, { author: st.name || feed.name, title: st.title ?? '', url: url ?? '', platform: label, action: providerAction(feed.platform, lang), emoji: p.emoji, game: st.game ?? '' });
  const e = new EmbedBuilder().setColor(colorFor(guild, p.color))
    .setAuthor({ name: truncate(i18n.t(lang, 'socials.post.liveAuthor', { name: st.name || feed.name, platform: label }), 256), iconURL: httpUrl(feed.avatar) ?? undefined, url: url ?? undefined })
    .setTitle(truncate(st.title || i18n.t(lang, 'socials.post.livestream'), 256))
    .setTimestamp(st.startedAt || Date.now());
  if (url) e.setURL(url);
  const fields = [];
  if (st.game) fields.push({ name: i18n.t(lang, 'socials.post.game'), value: truncate(st.game, 1024), inline: true });
  if (st.viewers != null) fields.push({ name: i18n.t(lang, 'socials.post.viewers'), value: nf(lang).format(st.viewers), inline: true });
  if (fields.length) e.addFields(fields);
  if (httpUrl(st.image)) e.setImage(st.image);
  withFooter(e, guild);
  const components = url ? [new ActionRowBuilder().addComponents(new ButtonBuilder().setStyle(ButtonStyle.Link).setLabel(i18n.t(lang, 'socials.post.toStream')).setURL(url))] : [];
  return { content: truncate(`${role ? `<@&${role}> ` : ''}${text}`, 2000), embeds: [e], components, allowedMentions: mention(role) };
}

/** Beendeter Stream: grau (wie abgelaufene Deals), eigene Fußzeile des Servers bleibt. */
function endedEmbed(feed, lang = i18n.DEFAULT_LANG, guild = null) {
  const t = (key, vars) => i18n.t(lang, `socials.post.${key}`, vars);
  const e = new EmbedBuilder().setColor(0x4f545c)
    .setAuthor({ name: truncate(t('wasLive', { name: feed.name, platform: providerLabel(feed.platform, lang) }), 256), iconURL: httpUrl(feed.avatar) ?? undefined, url: httpUrl(feed.url) ?? undefined })
    .setTitle(truncate(feed.live.title || t('livestream'), 256))
    .setDescription(t('ended', { duration: fmtDuration(Date.now() - feed.live.since, lang) }))
    .setTimestamp(Date.now());
  if (feed.live.game) e.addFields({ name: t('game'), value: truncate(feed.live.game, 1024), inline: true });
  withFooter(e, guild);
  const url = httpUrl(feed.url);
  return { embeds: [e], components: url ? [new ActionRowBuilder().addComponents(new ButtonBuilder().setStyle(ButtonStyle.Link).setLabel(t('viewChannel')).setURL(url))] : [] };
}

async function liveMessageRef(guild, feed) {
  if (!feed.live?.messageId || !feed.live.channelId) return null;
  const ch = guild.channels.cache.get(feed.live.channelId);
  return ch?.isTextBased() ? ch.messages.fetch(feed.live.messageId).catch(() => null) : null;
}

async function endLive(guild, cfg, feed, lang) {
  const msg = await liveMessageRef(guild, feed);
  if (msg && cfg.liveEnd === 'edit') await msg.edit(endedEmbed(feed, lang, guild)).catch(() => {});
  if (msg && cfg.liveEnd === 'delete') await msg.delete().catch(() => {});
  feed.live = null;
}

async function checkLiveFeed(guild, cfg, feed, p, lang) {
  const st = await cached(`${feed.platform}:${feed.id}`, 90000, () => p.live(feed));
  if (!st.exists) throw err(lang, 'channelGone');
  if (st.avatar) feed.avatar = httpUrl(st.avatar);
  if (st.name) feed.name = truncate(st.name, 100);
  if (st.live && feed.live && st.streamId && feed.live.streamId && st.streamId !== feed.live.streamId) await endLive(guild, cfg, feed, lang);
  if (!st.live) {
    if (feed.live && ++feed.live.offline >= OFFLINE_CHECKS) await endLive(guild, cfg, feed, lang);
    return 0;
  }
  if (feed.live) {
    feed.live.offline = 0;
    if ((st.title && st.title !== feed.live.title) || (st.game && st.game !== feed.live.game)) {
      Object.assign(feed.live, { title: truncate(st.title ?? feed.live.title, 300), game: truncate(st.game ?? feed.live.game, 100) });
      const msg = await liveMessageRef(guild, feed);
      if (msg) await msg.edit({ embeds: liveMessage(cfg, feed, st, lang, guild).embeds }).catch(() => {});
    }
    return 0;
  }
  const ch = targetChannel(guild, cfg, feed, true);
  feed.live = { since: st.startedAt ?? Date.now(), streamId: st.streamId ?? null, messageId: null, channelId: ch?.id ?? null, title: truncate(st.title, 300), game: truncate(st.game, 100), offline: 0 };
  if (!ch) throw err(lang, 'noChannel');
  const msg = await ch.send(liveMessage(cfg, feed, st, lang, guild));
  feed.live.messageId = msg.id;
  store.addEvent(guild.id, { kind: 'deals', title: i18n.t(lang, 'socials.post.eventLive', { name: feed.name, platform: providerLabel(feed.platform, lang) }), user: null, moderator: null, reason: null, fields: st.title ? [[i18n.t(lang, 'socials.post.eventTitle'), truncate(st.title, 200)]] : [] });
  return 1;
}

async function checkPostFeed(guild, cfg, feed, p, lang) {
  const { name, items } = await cached(`${feed.platform}:${feed.id}`, 90000, () => fetchPosts(feed));
  if (name) feed.name = truncate(name, 100);
  const fresh = items.filter((i) => !feed.seen.includes(i.id) && (!i.published || i.published > feed.lastPublished - 3600000)).slice(0, 3).reverse();
  let posted = 0;
  if (fresh.length) {
    const ch = targetChannel(guild, cfg, feed, false);
    if (!ch) throw err(lang, 'noChannel');
    let failed = null;
    for (const item of fresh) {
      try {
        await ch.send(postMessage(cfg, feed, item, feed.name, lang, guild));
        posted++;
      } catch (e) {
        // Fehlende Rechte: später erneut versuchen. Alles andere (z. B. ein Beitrag, den Discord ablehnt) gilt als
        // erledigt – sonst hinge der Feed für immer an diesem einen Beitrag fest.
        if (e?.code === 50013 || e?.code === 50001) throw e;
        failed = e;
      }
      feed.seen.unshift(item.id);
      feed.lastPublished = Math.max(feed.lastPublished, item.published || 0);
    }
    if (failed && !posted) throw failed;
  }
  feed.seen = [...new Set([...items.slice(0, 30).map((i) => i.id), ...feed.seen])].filter((id) => typeof id === 'string' && id.length <= 300).slice(0, 60);
  return posted;
}

/** Einträge eines Servers prüfen. kind: 'posts' | 'live' | undefined (beide). @returns Anzahl gesendeter Nachrichten */
async function checkGuild(guild, kind) {
  if (!guildprefs.enabled(guild, 'socials')) return 0;   // Modul auf diesem Server abgeschaltet
  const cfg = store.guild(guild.id).socials;
  const lang = i18n.guildLang(guild);
  let posted = 0; let posts = 0;
  const scheduled = Boolean(kind);                 // automatischer Durchlauf (von Hand ausgelöst: kind fehlt)
  const deadline = Date.now() + GUILD_BUDGET_MS;   // ein Server darf einen Durchlauf nicht beliebig lange belegen
  // Am längsten nicht geprüfte Einträge zuerst, damit bei knapper Zeit jeder einmal drankommt
  for (const feed of [...cfg.feeds].sort((a, b) => (a.checkedAt ?? 0) - (b.checkedAt ?? 0))) {
    const p = PROVIDERS[feed.platform];
    if (!p || (kind && p.kind !== kind) || p.needs?.()) continue;
    if (scheduled && Date.now() > deadline) break;
    // Einträge, die wiederholt scheitern, werden seltener geprüft (bis zu alle 6 Stunden)
    if (scheduled && (feed.failCount ?? 0) >= 3 && Date.now() < (feed.retryAt ?? 0)) continue;
    try {
      const n = p.kind === 'live' ? await checkLiveFeed(guild, cfg, feed, p, lang) : await checkPostFeed(guild, cfg, feed, p, lang);
      posted += n;
      if (p.kind === 'posts') posts += n;
      feed.lastError = null;
      feed.failCount = 0;
      feed.retryAt = null;
    } catch (e) {
      feed.lastError = truncate(localize(e, lang).message, 300);
      feed.failCount = Math.min((feed.failCount ?? 0) + 1, 1000);
      feed.retryAt = Date.now() + Math.min(6 * 3600000, POST_EVERY * 2 ** Math.min(feed.failCount - 2, 6));
    }
    feed.checkedAt = Date.now();
  }
  store.save();
  if (posts) store.addEvent(guild.id, { kind: 'deals', title: i18n.t(lang, 'socials.post.eventPosts', { count: posts }), user: null, moderator: null, reason: null, fields: [] });
  return posted;
}

function start(client) {
  const running = { posts: false, live: false };
  const run = (kind) => async () => {
    if (running[kind]) return;
    running[kind] = true;
    try {
      // Mehrere Server gleichzeitig prüfen: Ein Server mit langsamen Feeds hält die anderen dann nicht auf
      const queue = [...client.guilds.cache.values()].filter((g) => store.guild(g.id).socials.feeds.length && guildprefs.enabled(g, 'socials'));
      const worker = async () => { for (let g = queue.shift(); g; g = queue.shift()) await checkGuild(g, kind).catch(() => {}); };
      await Promise.all(Array.from({ length: Math.min(CONCURRENT_GUILDS, queue.length) }, worker));
    } finally { running[kind] = false; }
  };
  setTimeout(run('live'), 30000);
  setTimeout(run('posts'), 60000);
  setInterval(run('live'), LIVE_EVERY);
  setInterval(run('posts'), POST_EVERY);
}

/**
 * Testnachricht mit dem neuesten Beitrag bzw. dem aktuellen Stream-Status (ändert nichts am Gesehen-Stand).
 * Die Nachricht selbst kommt in der Server-Sprache, Fehler in lang (Sprache des Aufrufers).
 */
async function sendTest(guild, uid, lang = i18n.guildLang(guild)) {
  throttle(guild.id, lang);
  const postLang = i18n.guildLang(guild);
  const cfg = store.guild(guild.id).socials;
  const feed = findFeed(guild.id, uid);
  if (!feed) throw err(lang, 'entryNotFound');
  const p = PROVIDERS[feed.platform];
  const needs = p.needs?.(lang);
  if (needs) throw new Error(needs);
  const ch = targetChannel(guild, cfg, feed, p.kind === 'live');
  if (!ch) throw err(lang, 'noChannelPerms');
  let msg;
  try {
    if (p.kind === 'live') {
      const st = await p.live(feed);
      if (!st.exists) throw err(lang, 'channelNotFound');
      const title = st.live ? st.title : i18n.t(postLang, 'socials.post.offlinePreview', { title: st.title ?? i18n.t(postLang, 'socials.post.livestream') });
      msg = liveMessage(cfg, feed, { ...st, title }, postLang, guild);
    } else {
      const { name, items } = await fetchPosts(feed);
      if (!items.length) throw err(lang, 'noPosts');
      msg = postMessage(cfg, feed, items[0], name || feed.name, postLang, guild);
    }
  } catch (e) { throw localize(e, lang); }
  await ch.send({ ...msg, content: truncate(`🧪 **Test** · ${msg.content}`, 2000), allowedMentions: { parse: [] } });
  feed.lastError = null;
  store.save();
}

module.exports = { start, addFeed, removeFeed, updateFeed, findFeed, checkGuild, sendTest, postMessage, liveMessage, MAX_FEEDS, _clearCache: () => cache.clear() };
