// Starboard: Nachrichten mit genug ⭐-Reaktionen landen in einem eigenen Kanal.
const { ActionRowBuilder, ButtonBuilder, ButtonStyle } = require('discord.js');
const store = require('../lib/store');
const { embed } = require('../lib/util');
const { emojiKey } = require('./reactionroles');

const queue = new Map(); // messageId → Promise (verhindert doppelte Posts bei schnellen Reaktionen)

function payload(message, count, emoji) {
  const e = embed(0xf0b232)
    .setAuthor({ name: message.member?.displayName ?? message.author.username, iconURL: message.author.displayAvatarURL({ size: 64 }) })
    .setDescription(message.content?.slice(0, 4000) || null)
    .setFooter({ text: `#${message.channel.name}` })
    .setTimestamp(message.createdAt);
  const img = message.attachments.find((a) => a.contentType?.startsWith('image/'));
  if (img) e.setImage(img.url);
  return {
    content: `${emoji} **${count}** · <#${message.channelId}>`,
    embeds: [e],
    components: [new ActionRowBuilder().addComponents(new ButtonBuilder().setStyle(ButtonStyle.Link).setURL(message.url).setLabel('Zur Nachricht'))],
    allowedMentions: { parse: [] },
  };
}

async function update(reaction) {
  const message = reaction.message.partial ? await reaction.message.fetch().catch(() => null) : reaction.message;
  if (!message?.guild) return;
  const cfg = store.guild(message.guild.id).starboard;
  if (!cfg.enabled || !cfg.channelId || emojiKey(reaction.emoji) !== emojiKey(cfg.emoji)) return;
  if (message.channelId === cfg.channelId || cfg.ignoredChannels.includes(message.channelId) || message.author.bot) return;
  const board = message.guild.channels.cache.get(cfg.channelId);
  if (!board?.isTextBased()) return;

  const r = message.reactions.cache.find((x) => emojiKey(x.emoji) === emojiKey(cfg.emoji));
  let count = r?.count ?? 0;
  if (r && !cfg.selfStar) {
    const users = await r.users.fetch({ limit: 100 }).catch(() => null);
    if (users?.has(message.author.id)) count--;
  }
  const posts = store.starPosts(message.guild.id);
  const existing = posts[message.id];
  if (count >= cfg.threshold) {
    const p = payload(message, count, cfg.emoji);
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

module.exports = { onReaction };
