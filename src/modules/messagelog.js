// Protokoll gelöschter und bearbeiteter Nachrichten.
const { messageLog } = require('../lib/log');
const { embed, COLORS, truncate } = require('../lib/util');

async function onDelete(message) {
  if (!message.guild || message.author?.bot) return;
  if (!message.author && !message.content) return; // nicht im Cache, nichts Sinnvolles zu melden
  const e = embed(COLORS.danger)
    .setTitle('🗑️ Nachricht gelöscht')
    .addFields(
      { name: 'Autor', value: message.author ? `<@${message.author.id}> · \`${message.author.tag}\`` : 'unbekannt', inline: true },
      { name: 'Kanal', value: `<#${message.channelId}>`, inline: true },
      { name: 'Inhalt', value: truncate(message.content, 1000) || '*(leer / nur Anhang)*' },
    )
    .setTimestamp();
  if (message.attachments?.size) {
    e.addFields({ name: 'Anhänge', value: truncate([...message.attachments.values()].map((a) => a.name).join(', '), 1000) });
  }
  await messageLog(message.guild, { embeds: [e] });
}

async function onUpdate(oldMsg, newMsg) {
  if (!newMsg.guild || newMsg.author?.bot) return;
  if (oldMsg.partial || oldMsg.content == null || oldMsg.content === newMsg.content) return;
  const e = embed(COLORS.warn)
    .setTitle('✏️ Nachricht bearbeitet')
    .setURL(newMsg.url)
    .addFields(
      { name: 'Autor', value: `<@${newMsg.author.id}> · \`${newMsg.author.tag}\``, inline: true },
      { name: 'Kanal', value: `<#${newMsg.channelId}>`, inline: true },
      { name: 'Vorher', value: truncate(oldMsg.content, 1000) || '*(leer)*' },
      { name: 'Nachher', value: truncate(newMsg.content, 1000) || '*(leer)*' },
    )
    .setTimestamp();
  await messageLog(newMsg.guild, { embeds: [e] });
}

module.exports = { onDelete, onUpdate };
