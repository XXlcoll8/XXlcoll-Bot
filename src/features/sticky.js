// Sticky-Nachrichten: je Kanal eine Nachricht, die der Bot nach neuen Nachrichten wieder ganz unten postet.
// Einstellung: cfg.sticky.items = [{ channelId, content, embed, lastMessageId, every }] (max. 10 je Server).
// Bremse: höchstens alle 15 s neu posten und erst nach `every` fremden Nachrichten (Standard 1). Zähler/Timer nur im Speicher.
const { Events } = require('discord.js');
const store = require('../lib/store');
const guildprefs = require('../lib/guildprefs');
const { botCanSend, errInfo, cleanLog } = require('../lib/util');

const MAX = 10;
const DEBOUNCE_MS = 15000;
const MAX_TEXT = 2000;
const MAX_EVERY = 50;

/** channelId → { count, lastPost, timer, busy } */
const state = new Map();

function items(guildId) {
  const c = store.guild(guildId).sticky;
  if (!Array.isArray(c.items)) c.items = [];
  return c.items;
}
function find(guildId, channelId) { return items(guildId).find((x) => x?.channelId === channelId) ?? null; }
function every(item) { const n = Number(item?.every); return Number.isInteger(n) && n >= 1 ? Math.min(n, MAX_EVERY) : 1; }

function stateOf(channelId) {
  let s = state.get(channelId);
  if (!s) { s = { count: 0, lastPost: 0, timer: null, busy: false }; state.set(channelId, s); }
  return s;
}
function forget(channelId) {
  const s = state.get(channelId);
  if (s?.timer) clearTimeout(s.timer);
  state.delete(channelId);
}

/**
 * Was tun nach einer neuen Nachricht? skip = noch nicht genug Nachrichten, wait = in `delay` ms posten, post = jetzt.
 * @param {{count:number,lastPost:number}} s
 */
function decide(s, everyN, now) {
  if (s.count < Math.max(1, everyN)) return { action: 'skip' };
  const left = DEBOUNCE_MS - (now - s.lastPost);
  return left > 0 ? { action: 'wait', delay: left } : { action: 'post' };
}

/** Nachricht für den Kanal: Text oder einfaches Embed in Server-Farbe/-Fußzeile. Nie Pings. */
function payload(guild, item) {
  if (item.embed) {
    const e = guildprefs.postEmbed(guild).setDescription(String(item.content ?? '').slice(0, 4000) || '​');
    guildprefs.applyFooter(e, guild);
    return { embeds: [e], allowedMentions: { parse: [] } };
  }
  return { content: String(item.content ?? '').slice(0, MAX_TEXT) || '​', allowedMentions: { parse: [] } };
}

/** Alte Sticky löschen (eigene Nachricht, braucht kein „Nachrichten verwalten“) und neu posten. false = Bot darf nicht senden. */
async function post(channel, item) {
  if (!botCanSend(channel, { embeds: Boolean(item.embed) })) return false;
  const old = item.lastMessageId;
  if (old) await channel.messages.delete(old).catch(() => {});
  const msg = await channel.send(payload(channel.guild, item));
  // Während des Sendens kann die Sticky entfernt oder ersetzt worden sein
  if (find(channel.guild.id, channel.id) === item) item.lastMessageId = msg.id;
  else await msg.delete().catch(() => {});
  store.save();
  return true;
}

function schedule(channel, s) {
  const item = find(channel.guild.id, channel.id);
  if (!item) { forget(channel.id); return; }
  if (s.timer || s.busy) return;   // läuft schon; nach dem Posten wird erneut geprüft
  const d = decide(s, every(item), Date.now());
  if (d.action === 'skip') return;
  if (d.action === 'wait') {
    s.timer = setTimeout(() => { s.timer = null; schedule(channel, s); }, d.delay);
    s.timer.unref?.();
    return;
  }
  s.busy = true; s.count = 0; s.lastPost = Date.now();
  post(channel, item)
    .catch((err) => console.warn(`[sticky] ${cleanLog(channel.guild.name)}/#${cleanLog(channel.name)}:`, errInfo(err)))
    .finally(() => { s.busy = false; if (s.count >= every(item)) schedule(channel, s); });
}

async function onMessage(message, client) {
  if (!message.inGuild?.() || !message.guild) return;
  if (message.author?.id === client?.user?.id) return;   // eigene Nachrichten (auch die Sticky selbst) zählen nicht
  if (!find(message.guild.id, message.channelId)) return;
  if (!guildprefs.enabled(message.guild, 'utility')) return;
  const s = stateOf(message.channelId);
  s.count++;
  schedule(message.channel, s);
}

/** Anlegen oder ändern. { item, created } oder { error: 'max' }. */
function upsert(guildId, channelId, { content, embed = false, every: n = 1 }) {
  const list = items(guildId);
  let item = list.find((x) => x?.channelId === channelId);
  const created = !item;
  if (created) {
    if (list.length >= MAX) return { error: 'max' };
    item = { channelId, content: '', embed: false, lastMessageId: null, every: 1 };
    list.push(item);
  }
  item.content = String(content ?? '').slice(0, MAX_TEXT);
  item.embed = Boolean(embed);
  item.every = Math.min(Math.max(1, Number(n) || 1), MAX_EVERY);
  store.save();
  return { item, created };
}

/** Sofort (ohne Bremse) neu posten, z. B. nach /sticky set. */
async function repost(channel) {
  const item = find(channel.guild.id, channel.id);
  if (!item) return false;
  const s = stateOf(channel.id);
  if (s.timer) { clearTimeout(s.timer); s.timer = null; }
  s.count = 0; s.lastPost = Date.now();
  return post(channel, item);
}

/** Entfernen; löscht auch die zuletzt gepostete Sticky. Gibt den Eintrag zurück oder null. */
async function remove(guild, channelId) {
  const list = items(guild.id);
  const idx = list.findIndex((x) => x?.channelId === channelId);
  if (idx === -1) return null;
  const [item] = list.splice(idx, 1);
  forget(channelId);
  store.save();
  const ch = guild.channels.cache.get(channelId);
  if (item.lastMessageId && ch?.messages) await ch.messages.delete(item.lastMessageId).catch(() => {});
  return item;
}

module.exports = {
  name: 'sticky',
  settings: { sticky: 'utility' },
  events: {
    [Events.MessageCreate]: onMessage,
    [Events.ChannelDelete]: async (channel) => {
      if (!channel?.guild) return;
      const list = items(channel.guild.id);
      const idx = list.findIndex((x) => x?.channelId === channel.id);
      if (idx !== -1) { list.splice(idx, 1); forget(channel.id); store.save(); }
    },
  },
  // für Befehle, Dashboard und Tests
  MAX, DEBOUNCE_MS, MAX_TEXT, MAX_EVERY, items, find, decide, upsert, repost, remove, payload, onMessage, _state: state,
};
