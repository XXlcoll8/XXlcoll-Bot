// Auto-Antworten: Auslöser-Wort/-Satz → Antwort des Bots. Abklingzeit pro Antwort und Kanal.
const store = require('../lib/store');
const guildprefs = require('../lib/guildprefs');
const { safeName, botCanSend, cooldownMap } = require('../lib/util');

// Mindest-Abklingzeiten, egal was eingestellt ist: Sonst lässt jeder, der den Auslöser kennt, den Bot auf jede
// Nachricht antworten (Sende-Warteschlange des Kanals läuft voll).
const MIN_COOLDOWN_MS = 3000;    // je Antwort + Kanal
const USER_COOLDOWN_MS = 3000;   // je Mitglied (über alle Antworten des Servers)
const lastFired = cooldownMap(3600000, 5000);   // räumt Einträge weg, die älter als die längste Abklingzeit (1 h) sind
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Passt die Nachricht auf den Auslöser? (Groß-/Kleinschreibung egal) */
function matches(item, content) {
  const text = content.toLowerCase().trim();
  const trig = item.trigger.toLowerCase().trim();
  if (!trig) return false;
  switch (item.match) {
    case 'exact': return text === trig;
    case 'startsWith': return text.startsWith(trig);
    case 'word': return new RegExp(`(^|[^\\p{L}\\p{N}])${escapeRe(trig)}($|[^\\p{L}\\p{N}])`, 'u').test(text);
    case 'contains':
    default: return text.includes(trig);
  }
}

function fill(template, message) {
  return template
    .replaceAll('{user}', `<@${message.author.id}>`)
    .replaceAll('{name}', safeName(message.member?.displayName ?? message.author.username))
    .replaceAll('{server}', message.guild.name)
    .replaceAll('{channel}', `<#${message.channelId}>`);
}

async function onMessage(message) {
  if (message.author.bot || message.webhookId || !message.content) return;
  const cfg = store.guild(message.guild.id).autoresponder;
  if (!cfg.enabled || !cfg.items.length || !guildprefs.enabled(message.guild, 'autoresponder')) return;
  const userKey = `u:${message.guild.id}:${message.author.id}`;
  if (lastFired.left(userKey, USER_COOLDOWN_MS)) return;
  const item = cfg.items.find((it) => (!it.channels?.length || it.channels.includes(message.channelId)) && matches(it, message.content));
  if (!item) return;
  const key = `${message.guild.id}:${item.id}:${message.channelId}`;
  if (lastFired.left(key, Math.max(MIN_COOLDOWN_MS, (item.cooldownSec ?? 0) * 1000))) return;
  // Ohne Senderecht still überspringen (Antworten als „Reply“ brauchen zusätzlich den Nachrichtenverlauf).
  if (!botCanSend(message.channel, { history: Boolean(item.reply) })) return;
  lastFired.mark(key);
  lastFired.mark(userKey);
  const payload = { content: fill(item.response, message).slice(0, 2000), allowedMentions: { users: [message.author.id], repliedUser: false } };
  await (item.reply ? message.reply(payload) : message.channel.send(payload)).catch(() => {});
}

module.exports = { onMessage, matches, fill, MIN_COOLDOWN_MS, USER_COOLDOWN_MS };
