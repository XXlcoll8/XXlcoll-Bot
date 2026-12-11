// Auto-Veröffentlichen: In eingestellten Ankündigungskanälen werden neue Nachrichten automatisch an folgende Server
// weitergegeben (message.crosspost()). Einstellung: cfg.autopublish.channels = [{ channelId }].
// Discord erlaubt 10 Veröffentlichungen je Kanal und Stunde – darüber wird übersprungen und einmal gemeldet.
// Eigene Bot-Nachrichten (Deal-Feed veröffentlicht selbst) werden nicht angefasst.
const { Events, ChannelType, PermissionFlagsBits: P } = require('discord.js');
const store = require('../lib/store');
const guildprefs = require('../lib/guildprefs');
const i18n = require('../lib/i18n');
const { modlog } = require('../lib/log');
const { COLORS, errInfo, cleanLog } = require('../lib/util');

const MAX = 20;
const LIMIT = 10;
const WINDOW_MS = 3600000;

function channels(guildId) {
  const c = store.guild(guildId).autopublish;
  if (!Array.isArray(c.channels)) c.channels = [];
  return c.channels;
}
function find(guildId, channelId) { return channels(guildId).find((x) => x?.channelId === channelId) ?? null; }

/** channelId → { times: number[], warned: boolean } – nur im Speicher. */
const rate = new Map();
/**
 * Platz für eine Veröffentlichung nehmen. 'ok' = veröffentlichen, 'limited-first' = Grenze gerade erreicht (einmal melden),
 * 'limited' = weiter überspringen.
 */
function take(channelId, now = Date.now()) {
  let r = rate.get(channelId);
  if (!r) { r = { times: [], warned: false }; rate.set(channelId, r); }
  r.times = r.times.filter((t) => now - t < WINDOW_MS);
  if (r.times.length >= LIMIT) {
    if (r.warned) return 'limited';
    r.warned = true;
    return 'limited-first';
  }
  r.warned = false;
  r.times.push(now);
  return 'ok';
}

const permWarned = new Set();

async function onMessage(message, client) {
  if (!message.inGuild?.() || !message.guild) return;
  const channel = message.channel;
  if (channel?.type !== ChannelType.GuildAnnouncement) return;
  if (message.author?.id === client?.user?.id) return;
  if (!find(message.guild.id, channel.id) || !guildprefs.enabled(message.guild, 'utility')) return;
  if (!message.crosspostable) {
    // Häufigster Grund: fehlendes „Nachrichten verwalten“ des Bots → einmal je Kanal ins Konsolen-Log
    const me = message.guild.members.me;
    if (me && !channel.permissionsFor(me)?.has([P.ViewChannel, P.SendMessages, P.ManageMessages]) && !permWarned.has(channel.id)) {
      if (permWarned.size > 2000) permWarned.clear();
      permWarned.add(channel.id);
      console.warn(`[autopublish] ${cleanLog(message.guild.name)}/#${cleanLog(channel.name)}: Recht „Nachrichten verwalten“ fehlt`);
    }
    return;
  }
  const r = take(channel.id);
  if (r !== 'ok') {
    if (r === 'limited-first') {
      console.warn(`[autopublish] ${cleanLog(message.guild.name)}/#${cleanLog(channel.name)}: ${LIMIT}/h erreicht, überspringe`);
      const t = i18n.T(i18n.guildLang(message.guild));
      await modlog(message.guild, {
        title: t('utility.autopublish.logLimited'), color: COLORS.warn, moderator: client?.user ?? null,
        fields: [[t('modlog.f.channel'), `<#${channel.id}>`]], reason: t('utility.autopublish.limitedReason', { limit: LIMIT }),
      }).catch(() => {});
    }
    return;
  }
  await message.crosspost().catch((err) => console.warn(`[autopublish] ${cleanLog(message.guild.name)}/#${cleanLog(channel.name)}:`, errInfo(err)));
}

function add(guildId, channelId) {
  const list = channels(guildId);
  if (list.some((x) => x?.channelId === channelId)) return { created: false };
  if (list.length >= MAX) return { error: 'max' };
  list.push({ channelId });
  store.save();
  return { created: true };
}

function remove(guildId, channelId) {
  const list = channels(guildId);
  const idx = list.findIndex((x) => x?.channelId === channelId);
  if (idx === -1) return false;
  list.splice(idx, 1);
  rate.delete(channelId);
  store.save();
  return true;
}

module.exports = {
  name: 'autopublish',
  settings: { autopublish: 'utility' },
  events: {
    [Events.MessageCreate]: onMessage,
    [Events.ChannelDelete]: async (channel) => { if (channel?.guild) remove(channel.guild.id, channel.id); },
  },
  MAX, LIMIT, WINDOW_MS, channels, find, take, add, remove, onMessage, _rate: rate,
};
