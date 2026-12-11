// /modmail close|block|unblock|note – Werkzeuge des Teams für Modmail-Threads (Logik: src/features/modmail.js).
// Ohne Standardrecht, weil auch Mitglieder mit modmail.staffRoles (ohne „Nachrichten verwalten“) sie nutzen sollen –
// die Prüfung passiert hier (isModmailStaff).
const { SlashCommandBuilder, InteractionContextType, MessageFlags } = require('discord.js');
const store = require('../lib/store');
const i18n = require('../lib/i18n');
const { ok, fail, embed, COLORS, cleanLog } = require('../lib/util');
const modmail = require('../features/modmail');

const P_MAX_REASON = 400;

module.exports = [
  {
    data: new SlashCommandBuilder().setName('modmail').setDescription('Modmail tools for the team')
      .setContexts(InteractionContextType.Guild)
      .addSubcommand((s) => s.setName('close').setDescription('Closes this modmail conversation and notifies the user')
        .addStringOption((o) => o.setName('reason').setDescription('Reason (sent to the user)').setMaxLength(P_MAX_REASON)))
      .addSubcommand((s) => s.setName('note').setDescription('Adds an internal note to this thread (not sent to the user)')
        .addStringOption((o) => o.setName('text').setDescription('Note').setRequired(true).setMaxLength(1500)))
      .addSubcommand((s) => s.setName('block').setDescription('Stops a user from using modmail on this server')
        .addUserOption((o) => o.setName('user').setDescription('Who?').setRequired(true))
        .addStringOption((o) => o.setName('reason').setDescription('Reason (internal)').setMaxLength(200)))
      .addSubcommand((s) => s.setName('unblock').setDescription('Allows a user to use modmail again')
        .addUserOption((o) => o.setName('user').setDescription('Who?').setRequired(true))),
    async execute(i, client) {
      const u = i18n.userLang(i);
      const t = i18n.T(u);
      if (!modmail.isModmailStaff(i.member)) return fail(i, t('modmail.cmd.notStaff'));
      const sub = i.options.getSubcommand();
      const cfg = store.guild(i.guild.id).modmail;

      if (sub === 'block' || sub === 'unblock') {
        const user = i.options.getUser('user', true);
        if (sub === 'block') {
          if (user.id === i.user.id || user.bot) return fail(i, t('modmail.cmd.cantBlock'));
          const r = modmail.block(i.guild.id, user.id, i.user.id, i.options.getString('reason'));
          if (r === null) return fail(i, t('modmail.cmd.blockFull'));
          return r ? ok(i, t('modmail.cmd.blocked', { user: cleanLog(user.tag ?? user.username, 100) })) : fail(i, t('modmail.cmd.alreadyBlocked'));
        }
        return modmail.unblock(i.guild.id, user.id)
          ? ok(i, t('modmail.cmd.unblocked', { user: cleanLog(user.tag ?? user.username, 100) }))
          : fail(i, t('modmail.cmd.notBlocked'));
      }

      // close / note: nur im Modmail-Thread
      const ch = i.channel;
      const userId = ch?.isThread?.() && ch.parentId === cfg.channelId ? modmail.userByThread(i.guild.id, ch.id) : null;
      if (!userId) return fail(i, t('modmail.cmd.notThread'));

      if (sub === 'note') {
        const g = i18n.guildLang(i.guild);
        const e = embed(COLORS.warn).setAuthor({ name: i18n.t(g, 'modmail.thread.note', { mod: cleanLog(i.member.displayName ?? i.user.username, 80) }) })
          .setDescription(modmail.defuse(i.options.getString('text', true)));
        await i.reply({ embeds: [e], allowedMentions: { parse: [] } });
        return;
      }
      // close – erst antworten (danach ist der Thread archiviert)
      await i.deferReply({ flags: MessageFlags.Ephemeral });
      const r = await modmail.close(i.guild, userId, i.user, i.options.getString('reason'), client ?? i.client);
      if (!r) return fail(i, t('modmail.cmd.notThread'));
      return ok(i, t(r.dm ? 'modmail.cmd.closed' : 'modmail.cmd.closedNoDm'));
    },
  },
];
