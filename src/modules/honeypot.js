// Honeypot: Ein Köder-Kanal, den echte Mitglieder nicht beschreiben sollen.
// Spam-Bots und gehackte Accounts posten blind in jeden Kanal – wer hier schreibt, fliegt.
const { ChannelType, PermissionFlagsBits } = require('discord.js');
const store = require('../lib/store');
const { punish, ACTION_LABEL } = require('../lib/punish');
const { modlog } = require('../lib/log');
const { embed, COLORS, isStaff } = require('../lib/util');

const inFlight = new Set();

function warningEmbed() {
  return embed(COLORS.danger)
    .setTitle('⚠️ NICHT IN DIESEN KANAL SCHREIBEN ⚠️')
    .setDescription([
      'Dies ist ein **Honeypot** gegen Spam-Bots und gehackte Accounts.',
      '',
      '**Jede Nachricht hier führt automatisch zum Rauswurf** und alle Nachrichten der letzten 24 Stunden werden gelöscht.',
      '',
      'Echte Mitglieder: einfach ignorieren. 🙂',
      '',
      '**DO NOT POST HERE** – anything sent in this channel gets you removed automatically.',
    ].join('\n'))
    .setFooter({ text: 'XXlcoll Bot · Honeypot' });
}

/** Legt einen Honeypot-Kanal ganz oben auf dem Server an. */
async function createChannel(guild, name = 'honeypot') {
  const ch = await guild.channels.create({
    name,
    type: ChannelType.GuildText,
    topic: '⚠️ Nicht schreiben – automatischer Rauswurf. Do not post here.',
    position: 0,
    permissionOverwrites: [
      { id: guild.roles.everyone.id, allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages] },
      { id: guild.members.me.id, allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.ManageMessages, PermissionFlagsBits.EmbedLinks] },
    ],
    reason: 'XXlcoll-Bot Honeypot',
  });
  await ch.setPosition(0).catch(() => {});
  const msg = await ch.send({ embeds: [warningEmbed()] });
  await msg.pin().catch(() => {});
  return ch;
}

/** @returns {Promise<boolean>} true, wenn die Nachricht vom Honeypot behandelt wurde */
async function handle(message) {
  const cfg = store.guild(message.guild.id).honeypot;
  if (!cfg.enabled || !cfg.channelId || message.channelId !== cfg.channelId) return false;
  if (message.author.bot || message.webhookId || message.system) return true;

  const member = message.member ?? await message.guild.members.fetch(message.author.id).catch(() => null);
  if (!member || isStaff(member, cfg.exemptRoles)) return true; // Staff darf hier schreiben (z. B. Warnhinweis pflegen)

  await message.delete().catch(() => {});
  if (inFlight.has(member.id)) return true;
  inFlight.add(member.id);

  try {
    const dm = cfg.dm
      ? `🚫 Du wurdest automatisch von **${message.guild.name}** entfernt, weil dein Account in den Honeypot-Kanal geschrieben hat.\n` +
        'Das passiert meist, wenn ein Account gehackt wurde und Spam verschickt. Ändere bitte dein Passwort und aktiviere 2FA.' +
        (cfg.action === 'softban' || cfg.action === 'kick' ? '\nDanach kannst du dem Server über eine Einladung wieder beitreten.' : '')
      : null;

    const result = await punish(member, cfg.action, {
      reason: 'Honeypot: Nachricht im Köder-Kanal',
      timeoutMs: cfg.timeoutMinutes * 60000,
      dm,
    });

    if (result.ok) { cfg.count += 1; store.save(); }
    await modlog(message.guild, { kind: 'honeypot',
      title: result.ok ? '🍯 Honeypot ausgelöst' : '🍯 Honeypot ausgelöst – Strafe fehlgeschlagen',
      color: result.ok ? COLORS.danger : COLORS.warn,
      user: member.user,
      moderator: 'Honeypot (automatisch)',
      fields: [
        ['Aktion', result.ok ? result.detail : `${ACTION_LABEL[cfg.action]} → ${result.detail}`, false],
        ['Nachricht', (message.content || '*(nur Anhänge/Embeds)*').slice(0, 1000), false],
        ['Gefangen gesamt', String(cfg.count)],
      ],
    });
    console.log(`[honeypot] ${message.guild.name}: ${member.user.tag} → ${result.detail}`);
  } finally {
    setTimeout(() => inFlight.delete(member.id), 10000);
  }
  return true;
}

module.exports = { handle, createChannel, warningEmbed };
