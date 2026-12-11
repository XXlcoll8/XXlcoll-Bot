// Modmail: Nutzer schreiben dem Bot eine DM → Thread im Team-Kanal (modmail.channelId, öffentlicher Thread darunter).
// Teilt der Nutzer mehrere Server mit Modmail, fragt ein Auswahlmenü („modmail:pick“). Nachrichten gehen in beide
// Richtungen (Anhänge als Links, ohne Pings); im Thread antworten nur Mitglieder mit modmail.staffRoles oder
// „Nachrichten verwalten“; Nachrichten mit „!“ am Anfang bleiben intern. Befehle: src/commands/modmail.js.
// Daten im Bereich 'modmail': { sessions: { [userId]: { threadId, openedAt, lastAt } }, blocked: { [userId]: { by, at, reason } } }
const {
  Events, ActionRowBuilder, StringSelectMenuBuilder, PermissionFlagsBits, ChannelType,
} = require('discord.js');
const store = require('../lib/store');
const i18n = require('../lib/i18n');
const guildprefs = require('../lib/guildprefs');
const { embed, COLORS, ts, botCanSend, isStaff, cleanLog, errInfo, cooldownMap } = require('../lib/util');
const cases = require('./cases');

const RATE_MAX = 5, RATE_WINDOW_MS = 10000;
const MAX_SESSIONS = 200;        // offene Gespräche je Server
const MAX_BLOCKED = 1000;
const MAX_CONTENT = 3800;        // Embed-Beschreibung (Grenze 4096)
const MAX_ATTACHMENTS = 10;
const PICK_TTL_MS = 5 * 60000;

const data = (guildId) => {
  const a = cases.area('modmail', guildId);
  a.sessions ??= {};
  a.blocked ??= {};
  return a;
};
const cfgOf = (guildId) => store.guild(guildId).modmail;

/** Modmail auf diesem Server nutzbar (eingeschaltet, Kanal gesetzt, Modul an)? */
function active(guild) {
  const cfg = cfgOf(guild.id);
  return Boolean(cfg.enabled && cfg.channelId && guildprefs.enabled(guild, 'modmail'));
}

function isBlocked(guildId, userId) { return Object.hasOwn(data(guildId).blocked, userId); }

function block(guildId, userId, by, reason = null) {
  const b = data(guildId).blocked;
  if (Object.hasOwn(b, userId)) return false;
  if (Object.keys(b).length >= MAX_BLOCKED) return null;
  b[userId] = { by: by ?? null, at: Date.now(), reason: reason ? String(reason).slice(0, 200) : null };
  store.save();
  return true;
}
function unblock(guildId, userId) {
  const b = data(guildId).blocked;
  if (!Object.hasOwn(b, userId)) return false;
  delete b[userId];
  store.save();
  return true;
}

/** Nutzer-ID zum Thread (oder null). */
function userByThread(guildId, threadId) {
  for (const [uid, s] of Object.entries(data(guildId).sessions)) if (s?.threadId === threadId) return uid;
  return null;
}

/** Darf member im Modmail-Thread antworten / Befehle nutzen? */
function isModmailStaff(member) {
  if (!member?.guild) return false;
  const roles = cfgOf(member.guild.id).staffRoles ?? [];
  return isStaff(member, Array.isArray(roles) ? roles : []);
}

// ---------- Texte entschärfen ----------
/** @everyone/@here und Rollen-Erwähnungen unwirksam machen (zusätzlich zu allowedMentions: none). */
function defuse(text) {
  return String(text ?? '')
    .replace(/@(everyone|here)/gi, '@​$1')
    .replace(/<@&(\d+)>/g, '<@​&$1>');
}

function attachmentLinks(message) {
  const list = [...(message.attachments?.values?.() ?? [])].slice(0, MAX_ATTACHMENTS);
  return list.map((a) => `[${cleanLog(a.name ?? 'file', 80).replace(/[[\]()]/g, '')}](${a.url})`).join('\n').slice(0, 1024);
}

/** Nachricht des Nutzers → Thread. */
function userToStaffPayload(message, lang) {
  const t = i18n.T(lang);
  const e = embed(COLORS.info)
    .setAuthor({ name: cleanLog(message.author.tag ?? message.author.username, 100), iconURL: message.author.displayAvatarURL?.() })
    .setDescription(defuse(message.content).slice(0, MAX_CONTENT) || '–')
    .setFooter({ text: `ID ${message.author.id}` })
    .setTimestamp();
  const links = attachmentLinks(message);
  if (links) e.addFields({ name: t('modmail.attachments'), value: links, inline: false });
  return { embeds: [e], allowedMentions: { parse: [] } };
}

/** Antwort des Teams → DM an den Nutzer (anonym = „Team“ statt Name). */
function staffToUserPayload(message, guild, anonymous, lang, content = message.content) {
  const t = i18n.T(lang);
  const name = anonymous ? t('modmail.staff') : cleanLog(message.member?.displayName ?? message.author.username, 80);
  const icon = anonymous ? guild.iconURL?.() ?? undefined : (message.member?.displayAvatarURL?.() ?? message.author.displayAvatarURL?.());
  const e = guildprefs.postEmbed(guild, COLORS.brand)
    .setAuthor({ name: `${name} · ${cleanLog(guild.name, 80)}`, iconURL: icon || undefined })
    .setDescription(defuse(content).slice(0, MAX_CONTENT) || '–')
    .setTimestamp();
  const links = attachmentLinks(message);
  if (links) e.addFields({ name: t('modmail.attachments'), value: links, inline: false });
  guildprefs.applyFooter(e, guild);
  return { embeds: [e], allowedMentions: { parse: [] } };
}

// ---------- Bremsen ----------
const hits = new Map();
/** true = Nachricht erlaubt (höchstens RATE_MAX in RATE_WINDOW_MS je Nutzer). */
function rateOk(userId, now = Date.now()) {
  const list = (hits.get(userId) ?? []).filter((x) => now - x < RATE_WINDOW_MS);
  if (list.length >= RATE_MAX) { hits.set(userId, list); return false; }
  list.push(now);
  hits.set(userId, list);
  if (hits.size > 5000) for (const [k, v] of hits) if (!v.some((x) => now - x < RATE_WINDOW_MS)) hits.delete(k);
  return true;
}
const noticeCooldown = cooldownMap(3600000, 5000);   // Hinweise an den Nutzer (z. B. „kein Server“) nicht bei jeder DM
const pending = new Map();                           // userId → { message, at } während der Server-Auswahl

async function memberOf(guild, userId) {
  return guild.members.cache.get(userId) ?? await guild.members.fetch(userId).catch(() => null);
}

/**
 * Wohin gehört die DM dieses Nutzers?
 * @returns {Promise<{ type:'session'|'one'|'many'|'none'|'blocked', guilds: Guild[] }>}
 *   session = laufendes Gespräch (hat Vorrang), blocked = nur gesperrte Server
 */
async function route(client, userId) {
  // 1) laufendes Gespräch (jüngstes zuerst)
  let best = null;
  for (const guild of client.guilds.cache.values()) {
    if (!active(guild)) continue;
    const s = data(guild.id).sessions[userId];
    if (s && Object.hasOwn(data(guild.id).sessions, userId) && (!best || (s.lastAt ?? 0) > best.at)) best = { guild, at: s.lastAt ?? 0 };
  }
  if (best && !isBlocked(best.guild.id, userId)) return { type: 'session', guilds: [best.guild] };
  // 2) gemeinsame Server mit Modmail
  const found = [];
  let blocked = 0;
  for (const guild of client.guilds.cache.values()) {
    if (!active(guild)) continue;
    if (!(await memberOf(guild, userId))) continue;
    if (isBlocked(guild.id, userId)) { blocked++; continue; }
    found.push(guild);
  }
  if (found.length === 1) return { type: 'one', guilds: found };
  if (found.length > 1) return { type: 'many', guilds: found.slice(0, 25) };
  return { type: blocked ? 'blocked' : 'none', guilds: [] };
}

async function tellUser(user, text) {
  await user.send({ content: text.slice(0, 1900), allowedMentions: { parse: [] } }).catch(() => {});
}

/** Bot-Rechte im Team-Kanal für neue Threads. */
function canOpenIn(parent) {
  const me = parent?.guild?.members.me;
  if (!me || parent.type !== ChannelType.GuildText) return false;
  return Boolean(parent.permissionsFor(me)?.has([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.CreatePublicThreads,
    PermissionFlagsBits.SendMessagesInThreads, PermissionFlagsBits.EmbedLinks]));
}

async function fetchThread(guild, threadId) {
  if (!threadId) return null;
  const th = guild.channels.cache.get(threadId) ?? await guild.channels.fetch(threadId).catch(() => null);
  if (!th?.isThread?.() || th.locked) return null;
  return th;
}

function threadName(user) {
  const base = String(user.username ?? 'user').replace(/[^\p{L}\p{N}_.\- ]/gu, '').trim().slice(0, 80) || 'user';
  return `${base}-${String(user.id).slice(-4)}`;
}

/** Thread anlegen + Kopf-Nachricht + Begrüßung per DM. @returns Thread oder null */
async function openThread(guild, user) {
  const cfg = cfgOf(guild.id);
  const d = data(guild.id);
  if (Object.keys(d.sessions).length >= MAX_SESSIONS) return null;
  const parent = guild.channels.cache.get(cfg.channelId) ?? await guild.channels.fetch(cfg.channelId).catch(() => null);
  if (!canOpenIn(parent)) { console.warn(`[modmail] ${guild.id}: Team-Kanal fehlt oder keine Thread-Rechte`); return null; }
  const g = i18n.guildLang(guild);
  const t = i18n.T(g);
  let thread;
  try {
    thread = await parent.threads.create({ name: threadName(user), autoArchiveDuration: 10080, type: ChannelType.PublicThread, reason: 'Modmail' });
  } catch (err) {
    console.warn(`[modmail] ${guild.id}: Thread nicht angelegt (${errInfo(err)})`);
    return null;
  }
  const member = await memberOf(guild, user.id);
  const head = embed(COLORS.brand).setTitle(t('modmail.thread.title', { user: cleanLog(user.tag ?? user.username, 80) }))
    .setThumbnail(user.displayAvatarURL?.() ?? null)
    .setDescription(t('modmail.thread.howto'))
    .addFields(
      { name: t('modmail.thread.user'), value: `<@${user.id}> · \`${user.id}\``, inline: false },
      { name: t('modmail.thread.account'), value: user.createdTimestamp ? ts(user.createdTimestamp, 'D') : '–', inline: true },
      { name: t('modmail.thread.joined'), value: member?.joinedTimestamp ? ts(member.joinedTimestamp, 'D') : t('modmail.thread.notMember'), inline: true },
    );
  await thread.send({ embeds: [head], allowedMentions: { parse: [] } }).catch(() => {});
  d.sessions[user.id] = { threadId: thread.id, openedAt: Date.now(), lastAt: Date.now() };
  store.save();
  const greeting = i18n.template(cfg.greeting, g, 'modmail.defaults.greeting').replaceAll('{server}', guild.name);
  await user.send({ embeds: [guildprefs.applyFooter(guildprefs.postEmbed(guild, COLORS.brand).setDescription(greeting.slice(0, 4000)), guild)], allowedMentions: { parse: [] } }).catch(() => {});
  return thread;
}

/** DM-Nachricht an das Team dieses Servers weitergeben. @returns true bei Erfolg */
async function relayToGuild(guild, message) {
  const user = message.author;
  const g = i18n.guildLang(guild);
  if (!active(guild)) { await tellUser(user, i18n.t(g, 'modmail.dm.unavailable', { server: guild.name })); return false; }
  if (isBlocked(guild.id, user.id)) { await tellUser(user, i18n.t(g, 'modmail.dm.blocked', { server: guild.name })); return false; }
  const d = data(guild.id);
  let thread = Object.hasOwn(d.sessions, user.id) ? await fetchThread(guild, d.sessions[user.id].threadId) : null;
  if (!thread) {
    if (Object.hasOwn(d.sessions, user.id)) { delete d.sessions[user.id]; store.save(); }
    thread = await openThread(guild, user);
  }
  // Nie in einen Kanal senden, in dem der Bot nicht schreiben darf (403-Flut).
  if (!thread || !botCanSend(thread, { embeds: true })) {
    await tellUser(user, i18n.t(g, 'modmail.dm.unavailable', { server: guild.name }));
    return false;
  }
  try {
    await thread.send(userToStaffPayload(message, g));
  } catch (err) {
    console.warn(`[modmail] ${guild.id}: Weiterleiten fehlgeschlagen (${errInfo(err)})`);
    await tellUser(user, i18n.t(g, 'modmail.dm.unavailable', { server: guild.name }));
    return false;
  }
  if (Object.hasOwn(d.sessions, user.id)) { d.sessions[user.id].lastAt = Date.now(); store.save(); }
  await message.react?.('✅').catch(() => {});
  return true;
}

/** DM an den Bot. */
async function onDm(message, client) {
  const user = message.author;
  if (!rateOk(user.id)) {
    if (!noticeCooldown.left(`rate:${user.id}`, 30000)) { noticeCooldown.mark(`rate:${user.id}`); await tellUser(user, i18n.t(i18n.DEFAULT_LANG, 'modmail.dm.slowDown', { max: RATE_MAX })); }
    return;
  }
  const r = await route(client, user.id);
  if (r.type === 'session' || r.type === 'one') return relayToGuild(r.guilds[0], message);
  if (r.type === 'many') {
    if (pending.size > 1000) for (const [k, v] of pending) if (Date.now() - v.at > PICK_TTL_MS) pending.delete(k);
    pending.set(user.id, { message, at: Date.now() });
    const lang = i18n.guildLang(r.guilds[0]);
    const menu = new StringSelectMenuBuilder().setCustomId('modmail:pick').setPlaceholder(i18n.t(lang, 'modmail.dm.pickPlaceholder'))
      .addOptions(r.guilds.map((g) => ({ label: cleanLog(g.name, 100) || g.id, value: g.id })));
    await user.send({ content: i18n.t(lang, 'modmail.dm.pick'), components: [new ActionRowBuilder().addComponents(menu)], allowedMentions: { parse: [] } }).catch(() => {});
    return;
  }
  // Kein Ziel: höchstens einmal pro Stunde Bescheid geben (DMs an den Bot können auch Versehen sein).
  if (noticeCooldown.left(`none:${user.id}`, 3600000)) return;
  noticeCooldown.mark(`none:${user.id}`);
  await tellUser(user, i18n.t(i18n.DEFAULT_LANG, r.type === 'blocked' ? 'modmail.dm.blockedAll' : 'modmail.dm.noServer'));
}

/** Auswahlmenü in der DM. */
async function onPick(i, rest) {
  if (rest[0] !== 'pick' || !i.isStringSelectMenu?.()) return;
  const lang = i18n.userLang(i);
  const p = pending.get(i.user.id);
  const gid = i.values?.[0];
  if (!p || Date.now() - p.at > PICK_TTL_MS) { pending.delete(i.user.id); return i.update({ content: i18n.t(lang, 'modmail.dm.expired'), components: [] }); }
  const guild = i.client.guilds.cache.get(gid);
  // Erneut prüfen: Server hat Modmail, Nutzer ist Mitglied und nicht gesperrt.
  if (!guild || !active(guild) || isBlocked(guild.id, i.user.id) || !(await memberOf(guild, i.user.id))) {
    return i.update({ content: i18n.t(lang, 'modmail.dm.unavailable', { server: guild?.name ?? '?' }), components: [] });
  }
  pending.delete(i.user.id);
  await i.update({ content: i18n.t(lang, 'modmail.dm.picked', { server: guild.name }), components: [] });
  await relayToGuild(guild, p.message);
}

/** Nachricht im Modmail-Thread (Team → Nutzer). */
async function onThreadMessage(message, client) {
  const ch = message.channel;
  const cfg = cfgOf(message.guild.id);
  if (!cfg.enabled || !cfg.channelId || ch.parentId !== cfg.channelId) return;
  if (!guildprefs.enabled(message.guild, 'modmail')) return;
  const userId = userByThread(message.guild.id, ch.id);
  if (!userId) return;
  if (String(message.content ?? '').startsWith('!')) return;   // interne Notiz
  const member = message.member ?? await memberOf(message.guild, message.author.id);
  if (!isModmailStaff(member)) return;
  await sendToUser(message.guild, ch, userId, message, client);
}

/** Antwort an den Nutzer schicken; bei Fehler Hinweis im Thread. @returns true bei Erfolg */
async function sendToUser(guild, thread, userId, message, client) {
  const g = i18n.guildLang(guild);
  const cfg = cfgOf(guild.id);
  let delivered = false;
  try {
    const user = await client.users.fetch(userId);
    await user.send(staffToUserPayload(message, guild, Boolean(cfg.anonymous), g));
    delivered = true;
  } catch { /* DMs zu oder Nutzer unbekannt */ }
  const d = data(guild.id);
  if (Object.hasOwn(d.sessions, userId)) { d.sessions[userId].lastAt = Date.now(); store.save(); }
  const me = guild.members.me;
  if (delivered) {
    if (thread.permissionsFor?.(me)?.has([PermissionFlagsBits.AddReactions, PermissionFlagsBits.ReadMessageHistory])) await message.react?.('✅').catch(() => {});
  } else if (botCanSend(thread)) {
    await thread.send({ content: i18n.t(g, 'modmail.thread.dmFailed'), allowedMentions: { parse: [] } }).catch(() => {});
  }
  return delivered;
}

/** Gespräch schließen: DM mit closeMessage, Thread archivieren. @returns { dm:boolean } oder null (kein Gespräch) */
async function close(guild, userId, actor, reason, client) {
  const d = data(guild.id);
  if (!Object.hasOwn(d.sessions, userId)) return null;
  const s = d.sessions[userId];
  delete d.sessions[userId];
  store.save();
  const g = i18n.guildLang(guild);
  const cfg = cfgOf(guild.id);
  let text = i18n.template(cfg.closeMessage, g, 'modmail.defaults.closeMessage').replaceAll('{server}', guild.name);
  if (reason) text += i18n.t(g, 'modmail.dm.closedReason', { reason: defuse(reason) });
  let dm = false;
  try {
    const user = await client.users.fetch(userId);
    await user.send({ embeds: [guildprefs.applyFooter(guildprefs.postEmbed(guild, COLORS.info).setDescription(text.slice(0, 4000)), guild)], allowedMentions: { parse: [] } });
    dm = true;
  } catch { /* DMs zu */ }
  const thread = await fetchThread(guild, s.threadId);
  if (thread) {
    if (botCanSend(thread, { embeds: true })) {
      const e = embed(COLORS.danger).setDescription(i18n.t(g, 'modmail.thread.closed', { mod: actor ? `<@${actor.id}>` : '–' }) +
        (reason ? `\n${i18n.t(g, 'modmail.thread.closedReason', { reason: defuse(reason).slice(0, 1000) })}` : ''));
      await thread.send({ embeds: [e], allowedMentions: { parse: [] } }).catch(() => {});
    }
    await thread.setArchived(true, 'Modmail closed').catch(() => {});
  }
  return { dm };
}

async function onThreadDelete(thread) {
  if (!thread?.guild) return;
  const uid = userByThread(thread.guild.id, thread.id);
  if (uid) { delete data(thread.guild.id).sessions[uid]; store.save(); }
}

/** Fürs Dashboard: offene Gespräche und Sperrliste. */
function sessions(guildId) {
  return Object.entries(data(guildId).sessions).map(([userId, s]) => ({ userId, ...s })).sort((a, b) => (b.lastAt ?? 0) - (a.lastAt ?? 0));
}
function blockedList(guildId) {
  return Object.entries(data(guildId).blocked).map(([userId, b]) => ({ userId, ...b })).sort((a, b) => b.at - a.at);
}

module.exports = {
  name: 'modmail',
  commands: { modmail: 'modmail' },
  components: { modmail: 'modmail' },
  buttons: { modmail: onPick },
  events: {
    [Events.MessageCreate]: async (message, client) => {
      if (!message?.author || message.author.bot || message.webhookId || message.system) return;
      if (!message.guild) return onDm(message, client);
      if (message.channel?.isThread?.()) return onThreadMessage(message, client);
    },
    [Events.ThreadDelete]: onThreadDelete,
  },
  // API
  RATE_MAX, RATE_WINDOW_MS, MAX_SESSIONS,
  active, data, route, rateOk, defuse, userToStaffPayload, staffToUserPayload, isModmailStaff, isBlocked, block, unblock,
  userByThread, relayToGuild, sendToUser, close, sessions, blockedList, onDm, onThreadMessage, threadName,
  _pending: pending, _hits: hits,
};
