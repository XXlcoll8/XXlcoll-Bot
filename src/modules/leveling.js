// Level-System: XP pro Nachricht (mit Abklingzeit), Level-Up-Nachricht, Belohnungsrollen.
// Formel wie bei verbreiteten Level-Bots: von Level l auf l+1 braucht man 5·l² + 50·l + 100 XP.
const crypto = require('crypto');
const store = require('../lib/store');
const i18n = require('../lib/i18n');
const guildprefs = require('../lib/guildprefs');
const { grantable } = require('../lib/rolepolicy');
const { safeName, botCanSend, embed, COLORS } = require('../lib/util');

const xpForLevel = (l) => 5 * l * l + 50 * l + 100;

/** Gesamt-XP → { level, into (XP im aktuellen Level), need (XP bis zum nächsten) } */
function levelFromXp(xp) {
  let level = 0;
  let rest = Math.max(0, Math.floor(xp));
  while (rest >= xpForLevel(level)) { rest -= xpForLevel(level); level++; }
  return { level, into: rest, need: xpForLevel(level) };
}

/** Gesamt-XP, die man für ein Level braucht */
function totalXpFor(level) {
  let t = 0;
  for (let l = 0; l < level; l++) t += xpForLevel(l);
  return t;
}

function fill(template, member, level) {
  return template
    .replaceAll('{user}', `<@${member.id}>`)
    .replaceAll('{name}', safeName(member.user.username))
    .replaceAll('{level}', String(level))
    .replaceAll('{server}', member.guild.name);
}

async function applyRewards(member, level, cfg) {
  const rewards = cfg.rewards.filter((r) => r.level <= level).sort((a, b) => a.level - b.level);
  if (!rewards.length) return;
  // Vergeben UND entfernen nur bei harmlosen Rollen: Sonst ließe sich über die Belohnungsliste eine Moderatorrolle
  // verteilen – oder (bei „nur höchste behalten“) jemandem wegnehmen.
  const allowed = (id) => grantable(member.guild.roles.cache.get(id));
  const wanted = cfg.stackRewards ? rewards.map((r) => r.roleId) : [rewards.at(-1).roleId];
  const add = wanted.filter((id) => allowed(id) && !member.roles.cache.has(id));
  const remove = cfg.stackRewards ? [] : cfg.rewards.map((r) => r.roleId).filter((id) => !wanted.includes(id) && member.roles.cache.has(id) && allowed(id));
  const tt = i18n.T(i18n.guildLang(member.guild));
  if (add.length) await member.roles.add(add, tt('leveling.reasonReached', { level })).catch(() => {});
  if (remove.length) await member.roles.remove(remove, tt('leveling.reasonHigher')).catch(() => {});
}

async function onMessage(message) {
  const cfg = store.guild(message.guild.id).leveling;
  if (!cfg.enabled || !guildprefs.enabled(message.guild, 'leveling') || message.author.bot || message.webhookId || !message.member) return;
  if (cfg.noXpChannels.includes(message.channelId) || cfg.noXpChannels.includes(message.channel.parentId)) return;
  if (cfg.noXpRoles.some((r) => message.member.roles.cache.has(r))) return;

  const data = store.levels(message.guild.id);
  const u = (data[message.author.id] ??= { xp: 0, messages: 0, last: 0 });
  u.messages++;
  const now = Date.now();
  if (now - u.last < cfg.cooldownSec * 1000) { store.save(); return; }
  u.last = now;
  await addXp(message.member, crypto.randomInt(cfg.xpMin, Math.max(cfg.xpMin, cfg.xpMax) + 1), message.channel);
}

/**
 * XP gutschreiben (Nachrichten und Sprachkanäle). Bei Level-Aufstieg: Belohnungsrollen + Meldung.
 * channel = wo „im selben Kanal“ gemeldet wird (bei Sprach-XP null → dann nur fester Kanal oder DM).
 */
async function addXp(member, amount, channel = null) {
  if (!guildprefs.enabled(member.guild, 'leveling')) return;   // Modul abgeschaltet: keine XP, keine Meldungen
  const cfg = store.guild(member.guild.id).leveling;
  const data = store.levels(member.guild.id);
  const u = (data[member.id] ??= { xp: 0, messages: 0, last: 0 });
  const before = levelFromXp(u.xp).level;
  u.xp += Math.max(0, Math.floor(amount));
  const after = levelFromXp(u.xp).level;
  store.save();
  if (after <= before) return;

  await applyRewards(member, after, cfg);
  if (cfg.announce === 'off') return;
  // Leere Vorlage (null) = Standardtext in der Server-Sprache
  const text = fill(i18n.template(cfg.message, i18n.guildLang(member.guild), 'defaults.leveling.message'), member, after);
  if (cfg.announce === 'dm') return member.send({ content: text.slice(0, 2000) }).catch(() => {});
  const ch = cfg.announce === 'fixed' && cfg.announceChannelId ? member.guild.channels.cache.get(cfg.announceChannelId) : channel;
  const payload = levelUpPayload(member, text);
  if (ch?.isTextBased?.() && botCanSend(ch, { embeds: Boolean(payload.embeds) })) await ch.send(payload).catch(() => {});
}

/**
 * Öffentliche Level-Up-Meldung. Ohne eigene Farbe/Fußzeile des Servers wie bisher reiner Text; mit eigener Farbe oder
 * Fußzeile als Embed. Die Erwähnung steht dann zusätzlich außerhalb des Embeds (Embeds pingen nicht).
 */
function levelUpPayload(member, text) {
  const guild = member.guild;
  const custom = guildprefs.color(guild, null) !== null || Boolean(guildprefs.footer(guild));
  if (!custom) return { content: text.slice(0, 2000), allowedMentions: { users: [member.id] } };
  const e = guildprefs.applyFooter(embed(guildprefs.postColor(guild, COLORS.brand)).setDescription(text.slice(0, 4096)), guild);
  const ping = text.includes(`<@${member.id}>`);
  return { ...(ping ? { content: `<@${member.id}>` } : {}), embeds: [e], allowedMentions: { users: ping ? [member.id] : [] } };
}

/** Rangliste: [{ userId, xp, level, messages, rank }] */
function leaderboard(guildId, limit = 100) {
  return Object.entries(store.levels(guildId))
    .filter(([, u]) => u.xp > 0)
    .sort((a, b) => b[1].xp - a[1].xp)
    .slice(0, limit)
    .map(([userId, u], i) => ({ userId, xp: u.xp, messages: u.messages, rank: i + 1, ...levelFromXp(u.xp) }));
}

function rank(guildId, userId) {
  const all = Object.entries(store.levels(guildId)).filter(([, u]) => u.xp > 0).sort((a, b) => b[1].xp - a[1].xp);
  const idx = all.findIndex(([id]) => id === userId);
  const u = store.levels(guildId)[userId] ?? { xp: 0, messages: 0 };
  return { ...levelFromXp(u.xp), xp: u.xp, messages: u.messages, rank: idx === -1 ? null : idx + 1, total: all.length };
}

function reset(guildId, userId) {
  const data = store.levels(guildId);
  if (userId) delete data[userId];
  else for (const k of Object.keys(data)) delete data[k];
  store.save();
}

/** XP eines Mitglieds direkt setzen (Dashboard) */
function setXp(guildId, userId, xp) {
  const data = store.levels(guildId);
  data[userId] ??= { xp: 0, messages: 0, last: 0 };
  data[userId].xp = Math.max(0, Math.floor(xp));
  store.save();
  return levelFromXp(data[userId].xp);
}

module.exports = { onMessage, addXp, leaderboard, rank, reset, setXp, levelFromXp, xpForLevel, totalXpFor, applyRewards, fill, levelUpPayload };
