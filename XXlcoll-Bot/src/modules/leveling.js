// Level-System: XP pro Nachricht (mit Abklingzeit), Level-Up-Nachricht, Belohnungsrollen.
// Formel wie bei verbreiteten Level-Bots: von Level l auf l+1 braucht man 5·l² + 50·l + 100 XP.
const crypto = require('crypto');
const store = require('../lib/store');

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
    .replaceAll('{name}', member.user.username)
    .replaceAll('{level}', String(level))
    .replaceAll('{server}', member.guild.name);
}

async function applyRewards(member, level, cfg) {
  const rewards = cfg.rewards.filter((r) => r.level <= level).sort((a, b) => a.level - b.level);
  if (!rewards.length) return;
  const editable = (id) => member.guild.roles.cache.get(id)?.editable;
  const wanted = cfg.stackRewards ? rewards.map((r) => r.roleId) : [rewards.at(-1).roleId];
  const add = wanted.filter((id) => editable(id) && !member.roles.cache.has(id));
  const remove = cfg.stackRewards ? [] : cfg.rewards.map((r) => r.roleId).filter((id) => !wanted.includes(id) && member.roles.cache.has(id) && editable(id));
  if (add.length) await member.roles.add(add, `Level ${level} erreicht`).catch(() => {});
  if (remove.length) await member.roles.remove(remove, 'Höhere Level-Belohnung').catch(() => {});
}

async function onMessage(message) {
  const cfg = store.guild(message.guild.id).leveling;
  if (!cfg.enabled || message.author.bot || message.webhookId || !message.member) return;
  if (cfg.noXpChannels.includes(message.channelId) || cfg.noXpChannels.includes(message.channel.parentId)) return;
  if (cfg.noXpRoles.some((r) => message.member.roles.cache.has(r))) return;

  const data = store.levels(message.guild.id);
  const u = (data[message.author.id] ??= { xp: 0, messages: 0, last: 0 });
  u.messages++;
  const now = Date.now();
  if (now - u.last < cfg.cooldownSec * 1000) { store.save(); return; }
  u.last = now;
  const before = levelFromXp(u.xp).level;
  u.xp += crypto.randomInt(cfg.xpMin, Math.max(cfg.xpMin, cfg.xpMax) + 1);
  const after = levelFromXp(u.xp).level;
  store.save();
  if (after <= before) return;

  await applyRewards(message.member, after, cfg);
  if (cfg.announce === 'off' || !cfg.message) return;
  const text = fill(cfg.message, message.member, after);
  const payload = { content: text.slice(0, 2000), allowedMentions: { users: [message.author.id] } };
  if (cfg.announce === 'dm') return message.author.send({ content: payload.content }).catch(() => {});
  const ch = cfg.announce === 'fixed' && cfg.announceChannelId ? message.guild.channels.cache.get(cfg.announceChannelId) : message.channel;
  if (ch?.isTextBased()) await ch.send(payload).catch(() => {});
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

module.exports = { onMessage, leaderboard, rank, reset, setXp, levelFromXp, xpForLevel, totalXpFor, applyRewards };
