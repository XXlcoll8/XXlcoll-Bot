// /backup, /security-check und /invites (Logik in src/features/backup.js, securitycheck.js, invites.js)
const { SlashCommandBuilder, PermissionFlagsBits, InteractionContextType, MessageFlags } = require('discord.js');
const i18n = require('../lib/i18n');
const { embed, COLORS, ok, fail, ts, truncate, cooldownMap, cleanLog } = require('../lib/util');
const backup = require('../features/backup');
const securitycheck = require('../features/securitycheck');
const invites = require('../features/invites');

const createCooldown = cooldownMap(3600000);
const CREATE_GAP_MS = 2 * 60000;   // manuelle Backups höchstens alle 2 Minuten je Server
const checkCooldown = cooldownMap(3600000);

const idOption = (o) => o.setName('id').setDescription('Backup ID (see /backup list)').setRequired(true).setAutocomplete(true).setMaxLength(16);

const backupCmd = {
  data: new SlashCommandBuilder().setName('backup').setDescription('Server backups: roles, channels, permissions and settings')
    .setContexts(InteractionContextType.Guild)
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .addSubcommand((s) => s.setName('create').setDescription('Creates a backup of this server now'))
    .addSubcommand((s) => s.setName('list').setDescription('Lists the saved backups'))
    .addSubcommand((s) => s.setName('info').setDescription('Shows what a backup contains').addStringOption(idOption))
    .addSubcommand((s) => s.setName('restore').setDescription('Recreates missing roles/channels from a backup (owner/admin)').addStringOption(idOption))
    .addSubcommand((s) => s.setName('delete').setDescription('Deletes a backup (owner/admin)').addStringOption(idOption)),
  async autocomplete(i) {
    const q = String(i.options.getFocused() ?? '').trim();
    const lang = i18n.userLang(i);
    const list = backup.list(i.guild).filter((b) => !q || b.id.includes(q)).slice(0, 25);
    const fmt = new Intl.DateTimeFormat(lang === 'de' ? 'de-DE' : 'en-GB', { dateStyle: 'medium', timeStyle: 'short', timeZone: require('../lib/guildprefs').timezone(i.guild) });
    return i.respond(list.map((b) => ({ name: truncate(`${fmt.format(b.createdAt)} · ${b.auto ? i18n.t(lang, 'sectools.backup.auto') : (b.by?.tag ?? '?')} · ${b.id}`, 100), value: b.id })));
  },
  async execute(i) {
    const sub = i.options.getSubcommand();
    const lang = i18n.userLang(i);
    const t = i18n.T(lang);
    if (sub === 'create') {
      const left = createCooldown.left(i.guild.id, CREATE_GAP_MS);
      if (left) return fail(i, t('sectools.backup.cooldown', { seconds: Math.ceil(left / 1000) }));
      createCooldown.mark(i.guild.id);
      const m = backup.create(i.guild, i.member);
      console.log(`[backup] ${cleanLog(i.guild.name)}: Backup ${m.id} von ${cleanLog(i.user.tag)}`);
      return ok(i, t('sectools.backup.created', { id: m.id, roles: m.roles, channels: m.channels, categories: m.categories }));
    }
    if (sub === 'list') {
      const list = backup.list(i.guild);
      const { auto, keep } = require('../lib/store').guild(i.guild.id).backups;
      const e = embed(COLORS.info).setTitle(t('sectools.backup.listTitle'))
        .setDescription(list.length
          ? list.map((b) => `\`${b.id}\` · ${ts(b.createdAt, 'f')} · ${b.auto ? t('sectools.backup.auto') : `<@${b.by?.id}>`} · ${t('sectools.backup.countsShort', { roles: b.roles, channels: b.channels })}`).join('\n')
          : t('sectools.backup.listEmpty'))
        .setFooter({ text: t('sectools.backup.listFooter', { auto: t(`sectools.backup.autoMode.${auto}`), keep }) });
      return i.reply({ embeds: [e], flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] } });
    }
    const id = i.options.getString('id', true).trim();
    if (sub === 'info') {
      const b = backup.info(i.guild, id);
      if (!b) return fail(i, t('sectools.backup.notFound'));
      const s = b.settings ?? {};
      const e = embed(COLORS.info).setTitle(t('sectools.backup.infoTitle', { id: b.id }))
        .setDescription(`${ts(b.createdAt, 'F')} · ${b.auto ? t('sectools.backup.auto') : `<@${b.by?.id}>`}`)
        .addFields(
          { name: t('sectools.backup.infoRoles', { count: b.roles }), value: truncate(b.roleNames.map((n) => `\`${n.replace(/`/g, "'")}\``).join(', ') || '–', 1024) },
          { name: t('sectools.backup.infoChannels', { channels: b.channels, categories: b.categories }), value: truncate(b.channelNames.map((n) => `\`${n.replace(/`/g, "'")}\``).join(', ') || '–', 1024) },
          { name: t('sectools.backup.infoOverwrites'), value: String(b.overwrites), inline: true },
          { name: t('sectools.backup.infoServer'), value: truncate(String(s.name ?? '–'), 100), inline: true },
          { name: t('sectools.backup.configTitle'), value: t(b.hasConfig ? 'sectools.backup.infoConfigYes' : 'sectools.backup.configNone'), inline: true },
        );
      return i.reply({ embeds: [e], flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] } });
    }
    if (sub === 'restore') {
      const payload = await backup.askRestore(i, id);
      return i.reply({ ...payload, flags: MessageFlags.Ephemeral });
    }
    if (sub === 'delete') {
      const problem = backup.restoreProblem(i.member, lang);
      if (problem) return fail(i, problem);
      if (!backup.remove(i.guild, id)) return fail(i, t('sectools.backup.notFound'));
      console.log(`[backup] ${cleanLog(i.guild.name)}: Backup ${cleanLog(id, 20)} gelöscht von ${cleanLog(i.user.tag)}`);
      return ok(i, t('sectools.backup.deleted', { id }));
    }
  },
};

const checkCmd = {
  data: new SlashCommandBuilder().setName('security-check').setDescription('Rates the security settings of this server and suggests fixes')
    .setContexts(InteractionContextType.Guild)
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild),
  async execute(i) {
    const lang = i18n.userLang(i);
    const left = checkCooldown.left(i.guild.id, 15000);
    if (left) return fail(i, i18n.t(lang, 'sectools.check.cooldown', { seconds: Math.ceil(left / 1000) }));
    checkCooldown.mark(i.guild.id);
    await i.deferReply({ flags: MessageFlags.Ephemeral });
    return i.editReply(await securitycheck.report(i.guild, i.member, lang));
  },
};

const invitesCmd = {
  data: new SlashCommandBuilder().setName('invites').setDescription('Invite tracking: who invited whom')
    .setContexts(InteractionContextType.Guild)
    .addSubcommand((s) => s.setName('user').setDescription('Shows how many people a member invited')
      .addUserOption((o) => o.setName('member').setDescription('Member (default: you)')))
    .addSubcommand((s) => s.setName('leaderboard').setDescription('Top inviters of this server'))
    .addSubcommand((s) => s.setName('who').setDescription('Shows who invited a member')
      .addUserOption((o) => o.setName('member').setDescription('Member').setRequired(true))),
  execute: (i) => invites.command(i),
};

module.exports = [backupCmd, checkCmd, invitesCmd];
