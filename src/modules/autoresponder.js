// Auto-Antworten: Auslöser-Wort/-Satz → Antwort des Bots. Abklingzeit pro Antwort und Kanal.
const store = require('../lib/store');

const lastFired = new Map();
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
    .replaceAll('{name}', message.member?.displayName ?? message.author.username)
    .replaceAll('{server}', message.guild.name)
    .replaceAll('{channel}', `<#${message.channelId}>`);
}

async function onMessage(message) {
  if (message.author.bot || message.webhookId || !message.content) return;
  const cfg = store.guild(message.guild.id).autoresponder;
  if (!cfg.enabled || !cfg.items.length) return;
  const item = cfg.items.find((it) => (!it.channels?.length || it.channels.includes(message.channelId)) && matches(it, message.content));
  if (!item) return;
  const key = `${message.guild.id}:${item.id}:${message.channelId}`;
  const now = Date.now();
  if (now - (lastFired.get(key) ?? 0) < (item.cooldownSec ?? 0) * 1000) return;
  lastFired.set(key, now);
  const payload = { content: fill(item.response, message).slice(0, 2000), allowedMentions: { users: [message.author.id], repliedUser: false } };
  await (item.reply ? message.reply(payload) : message.channel.send(payload)).catch(() => {});
}

module.exports = { onMessage, matches };
