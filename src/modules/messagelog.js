// Protokoll gelöschter und bearbeiteter Nachrichten (Texte in der Server-Sprache).
const { AttachmentBuilder } = require('discord.js');
const { messageLog } = require('../lib/log');
const { embed, COLORS, truncate } = require('../lib/util');
const i18n = require('../lib/i18n');
const { enabled } = require('../lib/guildprefs');

async function onDelete(message) {
  if (!message.guild || message.author?.bot) return;
  if (!enabled(message.guild, 'moderation')) return;   // Modul „Moderation“ abgeschaltet
  if (!message.author && !message.content) return; // nicht im Cache, nichts Sinnvolles zu melden
  const t = i18n.T(i18n.guildLang(message.guild));
  const e = embed(COLORS.danger)
    .setTitle(t('modlog.msg.deletedTitle'))
    .addFields(
      { name: t('modlog.msg.author'), value: message.author ? `<@${message.author.id}> · \`${message.author.tag}\`` : t('modlog.msg.unknown'), inline: true },
      { name: t('modlog.msg.channel'), value: `<#${message.channelId}>`, inline: true },
      { name: t('modlog.msg.content'), value: truncate(message.content, 1000) || t('modlog.msg.emptyOrAttachment') },
    )
    .setTimestamp();
  if (message.attachments?.size) {
    e.addFields({ name: t('modlog.msg.attachments'), value: truncate([...message.attachments.values()].map((a) => a.name).join(', '), 1000) });
  }
  await messageLog(message.guild, { embeds: [e] });
}

async function onUpdate(oldMsg, newMsg) {
  if (!newMsg.guild || newMsg.author?.bot) return;
  if (!enabled(newMsg.guild, 'moderation')) return;
  if (oldMsg.partial || oldMsg.content == null || oldMsg.content === newMsg.content) return;
  const t = i18n.T(i18n.guildLang(newMsg.guild));
  const e = embed(COLORS.warn)
    .setTitle(t('modlog.msg.editedTitle'))
    .setURL(newMsg.url)
    .addFields(
      { name: t('modlog.msg.author'), value: `<@${newMsg.author.id}> · \`${newMsg.author.tag}\``, inline: true },
      { name: t('modlog.msg.channel'), value: `<#${newMsg.channelId}>`, inline: true },
      { name: t('modlog.msg.before'), value: truncate(oldMsg.content, 1000) || t('modlog.msg.empty') },
      { name: t('modlog.msg.after'), value: truncate(newMsg.content, 1000) || t('modlog.msg.empty') },
    )
    .setTimestamp();
  await messageLog(newMsg.guild, { embeds: [e] });
}

/** Massenlöschung (/clear, /purge-user, andere Bots): eine Zusammenfassung + Textdatei der Nachrichten im Cache. */
async function onBulkDelete(messages, channel) {
  const guild = channel?.guild;
  if (!guild || !enabled(guild, 'moderation')) return;
  const t = i18n.T(i18n.guildLang(guild));
  const known = [...messages.values()].filter((m) => !m.partial && m.author && !m.author.bot)
    .sort((a, b) => a.createdTimestamp - b.createdTimestamp);
  const authors = new Map();
  for (const m of known) authors.set(m.author.id, (authors.get(m.author.id) ?? 0) + 1);
  const top = [...authors].sort((a, b) => b[1] - a[1]).slice(0, 10).map(([id, n]) => `<@${id}> (${n})`).join(', ');
  const e = embed(COLORS.danger)
    .setTitle(t('modlog.msg.bulkTitle', { count: messages.size }))
    .addFields(
      { name: t('modlog.msg.channel'), value: `<#${channel.id}>`, inline: true },
      { name: t('modlog.msg.logged'), value: t('modlog.msg.loggedValue', { count: known.length }), inline: true },
    )
    .setTimestamp();
  if (top) e.addFields({ name: t('modlog.msg.from'), value: truncate(top, 1000) });
  const files = [];
  if (known.length) {
    const lines = known.map((m) => {
      const att = m.attachments?.size ? ` [${t('modlog.msg.fileAttachments', { names: [...m.attachments.values()].map((a) => a.name).join(', ') })}]` : '';
      return `[${new Date(m.createdTimestamp).toISOString().replace('T', ' ').slice(0, 19)}] ${m.author.tag ?? m.author.username} (${m.author.id}): ${m.content ?? ''}${att}`;
    });
    files.push(new AttachmentBuilder(Buffer.from(lines.join('\n'), 'utf8'), { name: `${t('modlog.msg.fileName')}-${channel.name ?? channel.id}.txt`.replace(/[^\w.-]/g, '_') }));
  }
  await messageLog(guild, { embeds: [e], files });
}

module.exports = { onDelete, onUpdate, onBulkDelete };
