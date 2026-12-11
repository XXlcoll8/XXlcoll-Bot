// Honeypot: Ein Köder-Kanal, den echte Mitglieder nicht beschreiben sollen.
// Spam-Bots und gehackte Accounts posten blind in jeden Kanal – wer hier schreibt, fliegt.
const { ChannelType, PermissionFlagsBits } = require('discord.js');
const store = require('../lib/store');
const { punish, actionLabel } = require('../lib/punish');
const { modlog } = require('../lib/log');
const { embed, COLORS, isStaff, cleanLog } = require('../lib/util');
const i18n = require('../lib/i18n');
const { enabled } = require('../lib/guildprefs');

const inFlight = new Set();

/** Warnhinweis im Köder-Kanal (öffentlich → Server-Sprache übergeben). */
function warningEmbed(lang = i18n.DEFAULT_LANG) {
  const t = i18n.T(lang);
  return embed(COLORS.danger)
    .setTitle(t('protection.honeypot.warning.title'))
    .setDescription(t('protection.honeypot.warning.body'))
    .setFooter({ text: t('protection.honeypot.warning.footer') });
}

/** Legt einen Honeypot-Kanal ganz oben auf dem Server an. */
async function createChannel(guild, name = 'honeypot') {
  const lang = i18n.guildLang(guild);
  const ch = await guild.channels.create({
    name,
    type: ChannelType.GuildText,
    topic: i18n.t(lang, 'protection.honeypot.warning.topic'),
    position: 0,
    permissionOverwrites: [
      { id: guild.roles.everyone.id, allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages] },
      { id: guild.members.me.id, allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.ManageMessages, PermissionFlagsBits.EmbedLinks] },
    ],
    reason: 'XXlcoll-Bot Honeypot',
  });
  await ch.setPosition(0).catch(() => {});
  const msg = await ch.send({ embeds: [warningEmbed(lang)] });
  await msg.pin().catch(() => {});
  return ch;
}

/** @returns {Promise<boolean>} true, wenn die Nachricht vom Honeypot behandelt wurde */
async function handle(message) {
  const cfg = store.guild(message.guild.id).honeypot;
  if (!cfg.enabled || !cfg.channelId || message.channelId !== cfg.channelId) return false;
  if (!enabled(message.guild, 'protection')) return false;   // Modul „Schutz“ abgeschaltet
  if (message.author.bot || message.webhookId || message.system) return true;

  const member = message.member ?? await message.guild.members.fetch(message.author.id).catch(() => null);
  if (!member || isStaff(member, cfg.exemptRoles)) return true; // Staff darf hier schreiben (z. B. Warnhinweis pflegen)

  await message.delete().catch(() => {});
  if (inFlight.has(member.id)) return true;
  inFlight.add(member.id);

  try {
    const lang = i18n.guildLang(message.guild);
    const t = i18n.T(lang);
    const dm = cfg.dm
      ? t('protection.honeypot.dmText', { server: message.guild.name }) +
        (cfg.action === 'softban' || cfg.action === 'kick' ? t('protection.honeypot.dmRejoin') : '')
      : null;

    const result = await punish(member, cfg.action, {
      reason: t('protection.honeypot.reason'),
      timeoutMs: cfg.timeoutMinutes * 60000,
      dm,
      lang,
    });

    if (result.ok) { cfg.count += 1; store.save(); }
    await modlog(message.guild, { kind: 'honeypot', case: result.case,
      title: result.ok ? t('protection.honeypot.triggered') : t('protection.honeypot.triggeredFailed'),
      color: result.ok ? COLORS.danger : COLORS.warn,
      user: member.user,
      moderator: t('protection.honeypot.moderator'),
      fields: [
        [t('modlog.f.action'), result.ok ? result.detail : `${actionLabel(cfg.action, lang)} → ${result.detail}`, false],
        [t('modlog.f.message'), (message.content || t('protection.honeypot.noContent')).slice(0, 1000), false],
        [t('modlog.f.caughtTotal'), String(cfg.count)],
      ],
    });
    console.log(`[honeypot] ${cleanLog(message.guild.name)}: ${cleanLog(member.user.tag)} → ${cleanLog(result.detail, 200)}`);
  } finally {
    setTimeout(() => inFlight.delete(member.id), 10000);
  }
  return true;
}

module.exports = { handle, createChannel, warningEmbed };
