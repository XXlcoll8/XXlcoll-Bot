// Auto-Threads: In eingestellten Kanälen bekommt jede neue Nachricht (nicht von Bots) einen öffentlichen Thread.
// Einstellung: cfg.autothread.channels = [{ channelId, name, archiveMinutes }] – name = Vorlage mit {user} {date} oder null
// (dann die ersten 50 Zeichen der Nachricht). Bot braucht „Öffentliche Threads erstellen“.
const { Events, ChannelType, PermissionFlagsBits: P } = require('discord.js');
const store = require('../lib/store');
const guildprefs = require('../lib/guildprefs');
const time = require('../lib/time');
const { errInfo, cleanLog } = require('../lib/util');

const MAX = 20;
const ARCHIVE = [60, 1440, 4320, 10080];
const DEFAULT_ARCHIVE = 1440;
const MAX_TEMPLATE = 80;
const TYPES = [ChannelType.GuildText, ChannelType.GuildAnnouncement];

function channels(guildId) {
  const c = store.guild(guildId).autothread;
  if (!Array.isArray(c.channels)) c.channels = [];
  return c.channels;
}
function find(guildId, channelId) { return channels(guildId).find((x) => x?.channelId === channelId) ?? null; }
function archiveOf(item) { return ARCHIVE.includes(Number(item?.archiveMinutes)) ? Number(item.archiveMinutes) : DEFAULT_ARCHIVE; }

/**
 * Thread-Name: Vorlage mit {user}/{date}, sonst die ersten 50 Zeichen der Nachricht, sonst der Name des Autors. Max. 100 Zeichen.
 * @param {string|null} template
 * @param {{ content?: string, user: string, date: string }} v
 */
function threadName(template, { content = '', user, date }) {
  const flat = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();
  let name;
  if (typeof template === 'string' && template.trim()) name = flat(template).replaceAll('{user}', flat(user)).replaceAll('{date}', date);
  else name = flat(content).slice(0, 50).trim() || flat(user);
  return flat(name).slice(0, 100) || 'Thread';
}

const warned = new Set();
function warnOnce(channel, what) {
  const k = `${channel.id}:${what}`;
  if (warned.has(k)) return;
  if (warned.size > 2000) warned.clear();
  warned.add(k);
  console.warn(`[autothread] ${cleanLog(channel.guild.name)}/#${cleanLog(channel.name)}: ${what}`);
}

async function onMessage(message) {
  if (!message.inGuild?.() || !message.guild || message.author?.bot || message.system || message.webhookId) return;
  const channel = message.channel;
  if (!channel || channel.isThread?.() || !TYPES.includes(channel.type)) return;
  const item = find(message.guild.id, channel.id);
  if (!item || !guildprefs.enabled(message.guild, 'utility') || message.hasThread) return;
  const me = message.guild.members.me;
  if (!me || !channel.permissionsFor(me)?.has([P.ViewChannel, P.CreatePublicThreads, P.ReadMessageHistory])) {
    warnOnce(channel, 'Recht „Öffentliche Threads erstellen“/„Nachrichtenverlauf lesen“ fehlt');
    return;
  }
  const name = threadName(item.name, {
    content: message.cleanContent ?? message.content,
    user: message.member?.displayName ?? message.author.globalName ?? message.author.username,
    date: time.local(new Date(), guildprefs.timezone(message.guild)).day,
  });
  await message.startThread({ name, autoArchiveDuration: archiveOf(item) })
    .catch((err) => console.warn(`[autothread] ${cleanLog(message.guild.name)}/#${cleanLog(channel.name)}:`, errInfo(err)));
}

/** Kanal eintragen oder ändern. { item, created } oder { error: 'max' }. */
function upsert(guildId, channelId, { name = null, archiveMinutes = DEFAULT_ARCHIVE } = {}) {
  const list = channels(guildId);
  let item = list.find((x) => x?.channelId === channelId);
  const created = !item;
  if (created) {
    if (list.length >= MAX) return { error: 'max' };
    item = { channelId, name: null, archiveMinutes: DEFAULT_ARCHIVE };
    list.push(item);
  }
  item.name = typeof name === 'string' && name.trim() ? name.trim().slice(0, MAX_TEMPLATE) : null;
  item.archiveMinutes = ARCHIVE.includes(Number(archiveMinutes)) ? Number(archiveMinutes) : DEFAULT_ARCHIVE;
  store.save();
  return { item, created };
}

function remove(guildId, channelId) {
  const list = channels(guildId);
  const idx = list.findIndex((x) => x?.channelId === channelId);
  if (idx === -1) return null;
  const [item] = list.splice(idx, 1);
  store.save();
  return item;
}

module.exports = {
  name: 'autothread',
  settings: { autothread: 'utility' },
  events: {
    [Events.MessageCreate]: onMessage,
    [Events.ChannelDelete]: async (channel) => { if (channel?.guild) remove(channel.guild.id, channel.id); },
  },
  MAX, ARCHIVE, DEFAULT_ARCHIVE, MAX_TEMPLATE, TYPES, channels, find, threadName, upsert, remove, onMessage,
};
