// Starboard: Nachrichten mit genug ⭐-Reaktionen landen in einem eigenen Kanal.
const { ActionRowBuilder, ButtonBuilder, ButtonStyle, PermissionFlagsBits, ChannelType, OverwriteType } = require('discord.js');
const store = require('../lib/store');
const i18n = require('../lib/i18n');
const guildprefs = require('../lib/guildprefs');
const { embed, botCanSend } = require('../lib/util');
const { emojiKey } = require('./reactionroles');

const queue = new Map(); // messageId → Promise (verhindert doppelte Posts bei schnellen Reaktionen)

function payload(message, count, emoji, lang = i18n.DEFAULT_LANG) {
  const guild = message.guild;
  const e = embed(guild ? guildprefs.postColor(guild, 0xf0b232) : 0xf0b232)
    .setAuthor({ name: message.member?.displayName ?? message.author.username, iconURL: message.author.displayAvatarURL({ size: 64 }) })
    .setDescription(message.content?.slice(0, 4000) || null)
    .setFooter({ text: `#${message.channel.name}` })
    .setTimestamp(message.createdAt);
  const img = message.attachments.find((a) => a.contentType?.startsWith('image/'));
  if (img) e.setImage(img.url);
  if (guild) guildprefs.applyFooter(e, guild);
  return {
    content: `${emoji} **${count}** · <#${message.channelId}>`,
    embeds: [e],
    components: [new ActionRowBuilder().addComponents(new ButtonBuilder().setStyle(ButtonStyle.Link).setURL(message.url).setLabel(i18n.t(lang, 'starboard.jump')))],
    allowedMentions: { parse: [] },
  };
}

/**
 * Würde das Board Inhalte Leuten zeigen, die den Ursprungskanal nicht sehen dürfen?
 * Öffentliche Quelle → nie. Öffentliches Board, private Quelle → immer. Beide privat → jede Rolle/Person, die das Board
 * per Freigabe sehen darf, muss auch die Quelle sehen. Private Threads gelten immer als privat.
 */
function leaks(source, board) {
  const guild = board.guild;
  const view = (ch, who) => Boolean(who && ch.permissionsFor(who)?.has(PermissionFlagsBits.ViewChannel));
  if (source.isThread?.() && source.type === ChannelType.PrivateThread) return true;
  const src = source.isThread?.() ? source.parent : source;
  if (!src?.permissionsFor) return true;
  const everyone = guild.roles.everyone;
  if (view(src, everyone)) return false;
  if (view(board, everyone)) return true;
  for (const ow of board.permissionOverwrites?.cache?.values() ?? []) {
    if (!ow.allow.has(PermissionFlagsBits.ViewChannel)) continue;
    const who = ow.type === OverwriteType.Role ? guild.roles.cache.get(ow.id) : guild.members.cache.get(ow.id);
    if (!who || !view(src, who)) return true;   // unbekannt → lieber nicht kopieren
  }
  return false;
}

async function update(reaction) {
  // Günstige Prüfungen zuerst (ohne Anfrage an Discord): Reaktionen lassen sich beliebig oft setzen und entfernen –
  // jede abgelehnte Anfrage (403) wegen fehlender Rechte zählt gegen den Bot.
  const guild = reaction.message.guild;
  if (!guild) return;
  const cfg = store.guild(guild.id).starboard;
  if (!cfg.enabled || !guildprefs.enabled(guild, 'starboard') || !cfg.channelId || emojiKey(reaction.emoji) !== emojiKey(cfg.emoji)) return;
  const board = guild.channels.cache.get(cfg.channelId);
  if (!board?.isTextBased() || !botCanSend(board, { embeds: true })) return;
  // Nachricht bzw. Liste der Reagierenden nachladen geht nur mit „Nachrichtenverlauf lesen“ im Ursprungskanal.
  const needsFetch = reaction.message.partial || !cfg.selfStar;
  const source = reaction.message.channel;
  if (needsFetch && !source?.permissionsFor(guild.members.me)?.has([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.ReadMessageHistory])) return;
  if (!source || leaks(source, board)) return;   // nichts aus privaten Kanälen in einen Kanal kopieren, den mehr Leute sehen

  const message = reaction.message.partial ? await reaction.message.fetch().catch(() => null) : reaction.message;
  if (!message?.guild) return;
  if (message.channelId === cfg.channelId || cfg.ignoredChannels.includes(message.channelId) || message.author.bot) return;

  const r = message.reactions.cache.find((x) => emojiKey(x.emoji) === emojiKey(cfg.emoji));
  let count = r?.count ?? 0;
  if (r && !cfg.selfStar) {
    const users = await r.users.fetch({ limit: 100 }).catch(() => null);
    if (users?.has(message.author.id)) count--;
  }
  const posts = store.starPosts(message.guild.id);
  const existing = posts[message.id];
  if (count >= cfg.threshold) {
    const p = payload(message, count, cfg.emoji, i18n.guildLang(guild));
    if (existing) {
      const ok = await board.messages.edit(existing, p).then(() => true).catch(() => false);
      if (ok) return;
    }
    const sent = await board.send(p).catch(() => null);
    if (sent) { posts[message.id] = sent.id; store.save(); }
  } else if (existing) {
    await board.messages.delete(existing).catch(() => {});
    delete posts[message.id];
    store.save();
  }
}

function onReaction(reaction) {
  const id = reaction.message.id;
  const next = (queue.get(id) ?? Promise.resolve()).then(() => update(reaction)).catch((err) => console.error('[starboard]', err.message));
  queue.set(id, next);
  next.finally(() => { if (queue.get(id) === next) queue.delete(id); });
  return next;
}

module.exports = { onReaction, leaks, payload };
