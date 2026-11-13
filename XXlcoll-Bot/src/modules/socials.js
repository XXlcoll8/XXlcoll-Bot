// Social-Media-Benachrichtigungen: neue Beiträge (YouTube, TikTok, Instagram, X, Bluesky, Reddit, RSS …)
// und Livestreams (Twitch, Kick). Plattformen in lib/socials/providers.js.
const crypto = require('crypto');
const { EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle, PermissionFlagsBits } = require('discord.js');
const store = require('../lib/store');
const { PROVIDERS, fetchPosts } = require('../lib/socials/providers');

const MAX_FEEDS = 30;
const DEFAULT_POST = '{emoji} **{author}** {action}!';
const DEFAULT_LIVE = '🔴 **{author}** ist jetzt live auf {platform}!';
const POST_EVERY = 10 * 60000;
const LIVE_EVERY = 2 * 60000;
const OFFLINE_CHECKS = 3; // so oft hintereinander offline, bevor ein Stream als beendet gilt (≈ 6 Min.)

const truncate = (s, n) => { const t = String(s ?? ''); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };
const httpUrl = (u) => (typeof u === 'string' && /^https?:\/\/\S+$/.test(u) ? u : null);
const fill = (tpl, vars) => Object.entries(vars).reduce((s, [k, v]) => s.replaceAll(`{${k}}`, v ?? ''), String(tpl ?? ''));

// Gleiche Kanäle auf mehreren Servern nur einmal pro Durchlauf abrufen.
const cache = new Map();
function cached(key, ttl, fn) {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < ttl) return hit.promise;
  const promise = fn();
  cache.set(key, { at: Date.now(), promise });
  promise.catch(() => cache.delete(key));
  return promise;
}

function feedsOf(guildId) { return store.guild(guildId).socials.feeds; }
function findFeed(guildId, uid) { return feedsOf(guildId).find((f) => f.uid === uid) ?? null; }

/** Eintrag anlegen. Vorhandene Beiträge bzw. ein laufender Stream gelten als bekannt (kein Nachposten). */
async function addFeed(guildId, platform, input, { channelId = null, pingRole = null } = {}) {
  const p = PROVIDERS[platform];
  if (!p) throw new Error('Unbekannte Plattform.');
  const needs = p.needs?.();
  if (needs) throw new Error(needs);
  if (!String(input ?? '').trim()) throw new Error('Bitte Konto oder Adresse angeben.');
  const cfg = store.guild(guildId).socials;
  if (cfg.feeds.length >= MAX_FEEDS) throw new Error(`Höchstens ${MAX_FEEDS} Einträge pro Server.`);
  const r = await p.resolve(String(input).trim().slice(0, 300));
  if (cfg.feeds.some((f) => f.platform === platform && f.id === r.id)) throw new Error(`${r.name} ist schon eingetragen.`);
  const feed = {
    uid: crypto.randomBytes(4).toString('hex'), platform, id: r.id, name: truncate(r.name, 100), url: httpUrl(r.url), avatar: httpUrl(r.avatar),
    via: r.via ?? null, channelId, pingRole, message: '', seen: [], lastPublished: Date.now(), live: null,
    lastError: null, failCount: 0, checkedAt: Date.now(), addedAt: Date.now(),
  };
  if (p.kind === 'posts') {
    const { items } = await fetchPosts(feed).catch(() => ({ items: [] }));
    feed.seen = items.slice(0, 30).map((i) => i.id);
    feed.lastPublished = Math.max(0, ...items.map((i) => i.published)) || Date.now();
  } else if (r.live?.live) {
    feed.live = { since: r.live.startedAt ?? Date.now(), streamId: r.live.streamId, messageId: null, channelId: null, title: r.live.title, game: r.live.game, offline: 0 };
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

function postMessage(cfg, feed, item, name) {
  const p = PROVIDERS[feed.platform];
  const url = httpUrl(item.url);
  const role = pingOf(cfg, feed);
  const text = fill(feed.message || cfg.postMessage || DEFAULT_POST, { author: name, title: item.title, url: url ?? '', platform: p.label, action: p.action, emoji: p.emoji });
  let content = `${role ? `<@&${role}> ` : ''}${text}`;
  if (!p.embed && url && !text.includes(url)) content += `\n${url}`;
  const embeds = [];
  if (p.embed) {
    const e = new EmbedBuilder().setColor(p.color)
      .setAuthor({ name: truncate(`${name} · ${p.label}`, 256), iconURL: httpUrl(feed.avatar) ?? undefined, url: httpUrl(feed.url) ?? undefined })
      .setTitle(truncate(item.title || 'Neuer Beitrag', 256))
      .setTimestamp(item.published || Date.now());
    if (url) e.setURL(url);
    if (item.text && item.text.trim() !== String(item.title ?? '').trim()) e.setDescription(truncate(item.text, 400));
    if (httpUrl(item.image)) e.setImage(item.image);
    embeds.push(e);
  }
  return { content: truncate(content, 2000), embeds, allowedMentions: mention(role) };
}

const fmtDuration = (ms) => { const m = Math.max(1, Math.round(ms / 60000)); return m >= 60 ? `${Math.floor(m / 60)} Std. ${m % 60} Min.` : `${m} Min.`; };
const nf = new Intl.NumberFormat('de-DE');

function liveMessage(cfg, feed, st) {
  const p = PROVIDERS[feed.platform];
  const url = httpUrl(st.url) ?? httpUrl(feed.url);
  const role = pingOf(cfg, feed);
  const text = fill(feed.message || cfg.liveMessage || DEFAULT_LIVE, { author: st.name || feed.name, title: st.title ?? '', url: url ?? '', platform: p.label, action: p.action, emoji: p.emoji, game: st.game ?? '' });
  const e = new EmbedBuilder().setColor(p.color)
    .setAuthor({ name: truncate(`${st.name || feed.name} ist live auf ${p.label}`, 256), iconURL: httpUrl(feed.avatar) ?? undefined, url: url ?? undefined })
    .setTitle(truncate(st.title || 'Livestream', 256))
    .setTimestamp(st.startedAt || Date.now());
  if (url) e.setURL(url);
  const fields = [];
  if (st.game) fields.push({ name: 'Spiel / Kategorie', value: truncate(st.game, 1024), inline: true });
  if (st.viewers != null) fields.push({ name: 'Zuschauer', value: nf.format(st.viewers), inline: true });
  if (fields.length) e.addFields(fields);
  if (httpUrl(st.image)) e.setImage(st.image);
  const components = url ? [new ActionRowBuilder().addComponents(new ButtonBuilder().setStyle(ButtonStyle.Link).setLabel('Zum Stream').setURL(url))] : [];
  return { content: truncate(`${role ? `<@&${role}> ` : ''}${text}`, 2000), embeds: [e], components, allowedMentions: mention(role) };
}

function endedEmbed(feed) {
  const p = PROVIDERS[feed.platform];
  const e = new EmbedBuilder().setColor(0x4f545c)
    .setAuthor({ name: truncate(`${feed.name} war live auf ${p.label}`, 256), iconURL: httpUrl(feed.avatar) ?? undefined, url: httpUrl(feed.url) ?? undefined })
    .setTitle(truncate(feed.live.title || 'Livestream', 256))
    .setDescription(`Stream beendet · Dauer ${fmtDuration(Date.now() - feed.live.since)}`)
    .setTimestamp(Date.now());
  if (feed.live.game) e.addFields({ name: 'Spiel / Kategorie', value: truncate(feed.live.game, 1024), inline: true });
  const url = httpUrl(feed.url);
  return { embeds: [e], components: url ? [new ActionRowBuilder().addComponents(new ButtonBuilder().setStyle(ButtonStyle.Link).setLabel('Kanal ansehen').setURL(url))] : [] };
}

async function liveMessageRef(guild, feed) {
  if (!feed.live?.messageId || !feed.live.channelId) return null;
  const ch = guild.channels.cache.get(feed.live.channelId);
  return ch?.isTextBased() ? ch.messages.fetch(feed.live.messageId).catch(() => null) : null;
}

async function endLive(guild, cfg, feed) {
  const msg = await liveMessageRef(guild, feed);
  if (msg && cfg.liveEnd === 'edit') await msg.edit(endedEmbed(feed)).catch(() => {});
  if (msg && cfg.liveEnd === 'delete') await msg.delete().catch(() => {});
  feed.live = null;
}

async function checkLiveFeed(guild, cfg, feed, p) {
  const st = await cached(`${feed.platform}:${feed.id}`, 90000, () => p.live(feed));
  if (!st.exists) throw new Error('Kanal nicht mehr gefunden.');
  if (st.avatar) feed.avatar = httpUrl(st.avatar);
  if (st.name) feed.name = truncate(st.name, 100);
  if (st.live && feed.live && st.streamId && feed.live.streamId && st.streamId !== feed.live.streamId) await endLive(guild, cfg, feed);
  if (!st.live) {
    if (feed.live && ++feed.live.offline >= OFFLINE_CHECKS) await endLive(guild, cfg, feed);
    return 0;
  }
  if (feed.live) {
    feed.live.offline = 0;
    if ((st.title && st.title !== feed.live.title) || (st.game && st.game !== feed.live.game)) {
      Object.assign(feed.live, { title: st.title ?? feed.live.title, game: st.game ?? feed.live.game });
      const msg = await liveMessageRef(guild, feed);
      if (msg) await msg.edit({ embeds: liveMessage(cfg, feed, st).embeds }).catch(() => {});
    }
    return 0;
  }
  const ch = targetChannel(guild, cfg, feed, true);
  feed.live = { since: st.startedAt ?? Date.now(), streamId: st.streamId ?? null, messageId: null, channelId: ch?.id ?? null, title: st.title, game: st.game, offline: 0 };
  if (!ch) throw new Error('Kein Discord-Kanal gewählt oder mir fehlen dort Rechte.');
  const msg = await ch.send(liveMessage(cfg, feed, st));
  feed.live.messageId = msg.id;
  store.addEvent(guild.id, { kind: 'deals', title: `🔴 ${feed.name} ist live auf ${p.label}`, user: null, moderator: null, reason: null, fields: st.title ? [['Titel', truncate(st.title, 200)]] : [] });
  return 1;
}

async function checkPostFeed(guild, cfg, feed, p) {
  const { name, items } = await cached(`${feed.platform}:${feed.id}`, 90000, () => fetchPosts(feed));
  if (name) feed.name = truncate(name, 100);
  const fresh = items.filter((i) => !feed.seen.includes(i.id) && (!i.published || i.published > feed.lastPublished - 3600000)).slice(0, 3).reverse();
  let posted = 0;
  if (fresh.length) {
    const ch = targetChannel(guild, cfg, feed, false);
    if (!ch) throw new Error('Kein Discord-Kanal gewählt oder mir fehlen dort Rechte.');
    for (const item of fresh) {
      await ch.send(postMessage(cfg, feed, item, feed.name));
      feed.seen.unshift(item.id);
      feed.lastPublished = Math.max(feed.lastPublished, item.published || 0);
      posted++;
    }
  }
  feed.seen = [...new Set([...items.slice(0, 30).map((i) => i.id), ...feed.seen])].slice(0, 60);
  return posted;
}

/** Einträge eines Servers prüfen. kind: 'posts' | 'live' | undefined (beide). @returns Anzahl gesendeter Nachrichten */
async function checkGuild(guild, kind) {
  const cfg = store.guild(guild.id).socials;
  let posted = 0; let posts = 0;
  for (const feed of [...cfg.feeds]) {
    const p = PROVIDERS[feed.platform];
    if (!p || (kind && p.kind !== kind) || p.needs?.()) continue;
    try {
      const n = p.kind === 'live' ? await checkLiveFeed(guild, cfg, feed, p) : await checkPostFeed(guild, cfg, feed, p);
      posted += n;
      if (p.kind === 'posts') posts += n;
      feed.lastError = null;
      feed.failCount = 0;
    } catch (err) {
      feed.lastError = truncate(err.message, 300);
      feed.failCount = (feed.failCount ?? 0) + 1;
    }
    feed.checkedAt = Date.now();
  }
  store.save();
  if (posts) store.addEvent(guild.id, { kind: 'deals', title: `📣 Social Media: ${posts} neue(r) Beitrag/Beiträge gepostet`, user: null, moderator: null, reason: null, fields: [] });
  return posted;
}

function start(client) {
  const running = { posts: false, live: false };
  const run = (kind) => async () => {
    if (running[kind]) return;
    running[kind] = true;
    try { for (const g of client.guilds.cache.values()) await checkGuild(g, kind).catch(() => {}); } finally { running[kind] = false; }
  };
  setTimeout(run('live'), 30000);
  setTimeout(run('posts'), 60000);
  setInterval(run('live'), LIVE_EVERY);
  setInterval(run('posts'), POST_EVERY);
}

/** Testnachricht mit dem neuesten Beitrag bzw. dem aktuellen Stream-Status (ändert nichts am Gesehen-Stand). */
async function sendTest(guild, uid) {
  const cfg = store.guild(guild.id).socials;
  const feed = findFeed(guild.id, uid);
  if (!feed) throw new Error('Eintrag nicht gefunden.');
  const p = PROVIDERS[feed.platform];
  const needs = p.needs?.();
  if (needs) throw new Error(needs);
  const ch = targetChannel(guild, cfg, feed, p.kind === 'live');
  if (!ch) throw new Error('Kein Discord-Kanal gewählt oder mir fehlen dort Rechte (Kanal sehen, Nachrichten senden, Links einbetten).');
  let msg;
  if (p.kind === 'live') {
    const st = await p.live(feed);
    if (!st.exists) throw new Error('Kanal nicht gefunden.');
    msg = liveMessage(cfg, feed, { ...st, title: st.live ? st.title : `${st.title ?? 'Livestream'} (gerade offline – so sähe die Meldung aus)` });
  } else {
    const { name, items } = await fetchPosts(feed);
    if (!items.length) throw new Error('Der Feed enthält noch keine Beiträge.');
    msg = postMessage(cfg, feed, items[0], name || feed.name);
  }
  await ch.send({ ...msg, content: truncate(`🧪 **Test** · ${msg.content}`, 2000), allowedMentions: { parse: [] } });
  feed.lastError = null;
  store.save();
}

module.exports = { start, addFeed, removeFeed, updateFeed, findFeed, checkGuild, sendTest, postMessage, liveMessage, MAX_FEEDS, _clearCache: () => cache.clear() };
