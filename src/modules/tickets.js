// Support-Tickets: Panel mit Button → privater Kanal für Mitglied + Support-Team.
const { ActionRowBuilder, ButtonBuilder, ButtonStyle, ChannelType, PermissionFlagsBits, MessageFlags, AttachmentBuilder } = require('discord.js');
const store = require('../lib/store');
const { modlog } = require('../lib/log');
const { embed, COLORS } = require('../lib/util');

function panelPayload(title, text) {
  return {
    embeds: [embed(COLORS.brand).setTitle(title).setDescription(text)],
    components: [new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId('ticket:open').setStyle(ButtonStyle.Primary).setEmoji('🎫').setLabel('Ticket öffnen'),
    )],
  };
}

function isSupport(member, cfg) {
  return member.permissions.has(PermissionFlagsBits.ManageChannels) || cfg.supportRoles.some((r) => member.roles.cache.has(r));
}

async function open(interaction) {
  const { guild, user } = interaction;
  const cfg = store.guild(guild.id).tickets;

  const existing = cfg.open[user.id] && guild.channels.cache.get(cfg.open[user.id]);
  if (existing) return interaction.reply({ content: `Du hast schon ein offenes Ticket: <#${existing.id}>`, flags: MessageFlags.Ephemeral });

  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  cfg.counter += 1;
  const name = `ticket-${String(cfg.counter).padStart(4, '0')}-${user.username}`.toLowerCase().replace(/[^a-z0-9-]/g, '').slice(0, 90);
  const allow = [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.ReadMessageHistory, PermissionFlagsBits.AttachFiles];

  let channel;
  try {
    channel = await guild.channels.create({
      name,
      type: ChannelType.GuildText,
      parent: cfg.categoryId && guild.channels.cache.has(cfg.categoryId) ? cfg.categoryId : null,
      topic: `Ticket von ${user.tag} (${user.id})`,
      permissionOverwrites: [
        { id: guild.roles.everyone.id, deny: [PermissionFlagsBits.ViewChannel] },
        { id: user.id, allow },
        { id: guild.members.me.id, allow: [...allow, PermissionFlagsBits.ManageChannels, PermissionFlagsBits.ManageMessages] },
        ...cfg.supportRoles.filter((r) => guild.roles.cache.has(r)).map((r) => ({ id: r, allow })),
      ],
      reason: `Ticket von ${user.tag}`,
    });
  } catch (err) {
    return interaction.editReply(`❌ Ticket konnte nicht erstellt werden: ${err.message}`);
  }
  cfg.open[user.id] = channel.id;
  store.save();

  const pings = [`<@${user.id}>`, ...cfg.supportRoles.map((r) => `<@&${r}>`)].join(' ');
  await channel.send({
    content: pings,
    embeds: [embed(COLORS.brand).setTitle('🎫 Ticket geöffnet').setDescription('Beschreibe dein Anliegen – das Team meldet sich gleich.\nMit dem Button unten wird das Ticket geschlossen.')],
    components: [new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId('ticket:close').setStyle(ButtonStyle.Danger).setEmoji('🔒').setLabel('Ticket schließen'),
    )],
    allowedMentions: { users: [user.id], roles: cfg.supportRoles },
  });
  return interaction.editReply(`✅ Dein Ticket: <#${channel.id}>`);
}

async function close(interaction) {
  const { guild, channel, member } = interaction;
  const cfg = store.guild(guild.id).tickets;
  const ownerId = Object.keys(cfg.open).find((uid) => cfg.open[uid] === channel.id);
  if (!ownerId && !channel.name.startsWith('ticket-')) {
    return interaction.reply({ content: 'Das ist kein Ticket-Kanal.', flags: MessageFlags.Ephemeral });
  }
  if (member.id !== ownerId && !isSupport(member, cfg)) {
    return interaction.reply({ content: 'Nur der Ticket-Ersteller oder das Support-Team kann schließen.', flags: MessageFlags.Ephemeral });
  }
  await interaction.reply({ content: '🔒 Ticket wird in 5 Sekunden geschlossen …' });

  // Verlauf als Textdatei ins Log
  const msgs = await channel.messages.fetch({ limit: 100 }).catch(() => null);
  const lines = msgs ? [...msgs.values()].reverse().map((m) => `[${m.createdAt.toLocaleString('de-DE')}] ${m.author.tag}: ${m.content}${m.attachments.size ? ' [Anhang: ' + [...m.attachments.values()].map((a) => a.url).join(', ') + ']' : ''}`) : [];
  const file = new AttachmentBuilder(Buffer.from(lines.join('\n') || '(leer)', 'utf8'), { name: `${channel.name}.txt` });
  const logId = store.guild(guild.id).logChannel;
  const logCh = logId && guild.channels.cache.get(logId);
  if (logCh?.isTextBased()) {
    await logCh.send({ embeds: [embed(COLORS.info).setTitle('🎫 Ticket geschlossen').setDescription(`**${channel.name}**\nErsteller: ${ownerId ? `<@${ownerId}>` : 'unbekannt'}\nGeschlossen von: <@${member.id}>`)], files: [file], allowedMentions: { parse: [] } }).catch(() => {});
  } else {
    await modlog(guild, { title: '🎫 Ticket geschlossen', color: COLORS.info, moderator: member.user, fields: [['Kanal', channel.name]] });
  }

  if (ownerId) { delete cfg.open[ownerId]; store.save(); }
  setTimeout(() => channel.delete(`Ticket geschlossen von ${member.user.tag}`).catch(() => {}), 5000);
}

module.exports = { panelPayload, open, close };
