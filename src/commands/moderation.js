const { SlashCommandBuilder, PermissionFlagsBits, InteractionContextType, ChannelType, MessageFlags } = require('discord.js');
const store = require('../lib/store');
const { modlog } = require('../lib/log');
const { purgeRecent } = require('../lib/punish');
const warnActions = require('../lib/warnactions');
const tempbans = require('../modules/tempbans');
const i18n = require('../lib/i18n');
const cases = require('../features/cases');
const appeals = require('../features/appeals');
const { COLORS, parseDuration, formatDuration, checkHierarchy, ok, fail, embed, ts, channelProblem, cooldownMap } = require('../lib/util');

const P = PermissionFlagsBits;
const guildOnly = (b) => b.setContexts(InteractionContextType.Guild);

// /warn schickt eine Direktnachricht und kann automatische Strafen auslösen → kurze Pause je Moderator.
const WARN_COOLDOWN_MS = 5000;
const warnCooldown = cooldownMap(60000, 1000);

// /slowmode, /lock, /unlock: Das Recht muss im ZIEL-Kanal gelten. Discord prüft es nur dort, wo der Befehl eingegeben wird.
const manageProblem = (i, ch) => channelProblem(i.member, ch, ['ViewChannel', 'ManageChannels'], i18n.userLang(i));

async function targetMember(interaction, user) {
  return interaction.guild.members.cache.get(user.id) ?? await interaction.guild.members.fetch(user.id).catch(() => null);
}

async function dm(user, text) { await user.send(text).catch(() => {}); }

/** „ · Fall #12“ für die private Antwort (leer ohne Fall). */
const caseNote = (tu, c) => (c ? tu('cases.inReply', { id: c.id }) : '');

/** Sprachen einer Moderations-Interaktion: u = private Antwort, g = alles, was andere sehen (Log, DM, Kanal). */
function langs(i) {
  const u = i18n.userLang(i), g = i18n.guildLang(i.guild);
  return { u, g, tu: i18n.T(u), tg: i18n.T(g) };
}

const memberOpt = (o) => o.setName('member').setDescription('Who?').setRequired(true);
const reasonOpt = (o) => o.setName('reason').setDescription('Reason').setMaxLength(400);

module.exports = [
  {
    data: guildOnly(new SlashCommandBuilder().setName('ban').setDescription('Bans a member')
      .addUserOption(memberOpt)
      .addStringOption(reasonOpt)
      .addIntegerOption((o) => o.setName('delete_messages').setDescription('Delete messages from the last …')
        .addChoices({ name: 'Nothing', value: 0 }, { name: '1 hour', value: 3600 }, { name: '24 hours', value: 86400 }, { name: '7 days', value: 604800 }))
      .addStringOption((o) => o.setName('duration').setDescription('Only for a while, e.g. 1d, 7d, 30d (empty = permanent)').setMaxLength(20))
      .setDefaultMemberPermissions(P.BanMembers)),
    async execute(i) {
      const { u, g, tu, tg } = langs(i);
      const user = i.options.getUser('member', true);
      const reason = i.options.getString('reason') ?? tg('moderation.noReason');
      const durText = i.options.getString('duration');
      const ms = durText ? parseDuration(durText) : null;
      if (durText && (!ms || ms < tempbans.MIN_MS || ms > tempbans.MAX_MS)) return fail(i, tu('moderation.ban.badDuration'));
      const member = await targetMember(i, user);
      if (member) {
        const err = checkHierarchy(i.member, member, i.guild.members.me, 'ban', u);
        if (err) return fail(i, err);
      }
      // Fallnummer vorab, damit der Appeal-Knopf in der Bann-DM sie kennt.
      const caseId = cases.reserve(i.guild.id);
      if (member) {
        await dm(user, appeals.banDm(i.guild, ms
          ? tg('moderation.ban.dmTimed', { server: i.guild.name, duration: formatDuration(ms, g), reason })
          : tg('moderation.ban.dm', { server: i.guild.name, reason }), caseId));
      }
      await i.guild.members.ban(user.id, { reason: `${i.user.tag}: ${reason}${ms ? tg('moderation.ban.auditFor', { duration: formatDuration(ms, g) }) : ''}`, deleteMessageSeconds: i.options.getInteger('delete_messages') ?? 0 });
      if (ms) tempbans.set(i.guild.id, user.id, Date.now() + ms, i.user.id, reason);
      else tempbans.clear(i.guild.id, user.id);   // dauerhafter Bann ersetzt einen zeitlich begrenzten
      const c = await modlog(i.guild, { title: ms ? tg('moderation.ban.titleTimed') : tg('moderation.ban.title'), color: COLORS.danger, user, moderator: i.user, reason,
        fields: ms ? [[tg('modlog.f.duration'), formatDuration(ms, g)], [tg('modlog.f.ends'), ts(Date.now() + ms, 'f')]] : [],
        case: { id: caseId, type: 'ban', duration: ms ?? null } });
      return ok(i, (ms
        ? tu('moderation.ban.doneTimed', { user: user.tag, duration: formatDuration(ms, u), until: ts(Date.now() + ms, 'f') })
        : tu('moderation.ban.done', { user: user.tag })) + caseNote(tu, c));
    },
  },
  {
    data: guildOnly(new SlashCommandBuilder().setName('softban').setDescription('Removes a member and deletes their messages from the last 24 h (ban + instant unban)')
      .addUserOption(memberOpt)
      .addStringOption(reasonOpt)
      .setDefaultMemberPermissions(P.BanMembers)),
    async execute(i) {
      const { u, tu, tg } = langs(i);
      const user = i.options.getUser('member', true);
      const reason = i.options.getString('reason') ?? tg('moderation.noReason');
      const member = await targetMember(i, user);
      if (member) {
        const err = checkHierarchy(i.member, member, i.guild.members.me, 'softban', u);
        if (err) return fail(i, err);
      }
      await i.guild.members.ban(user.id, { reason: `Softban ${i.user.tag}: ${reason}`, deleteMessageSeconds: 86400 });
      await i.guild.members.unban(user.id, 'Softban');
      const c = await modlog(i.guild, { title: tg('moderation.softban.title'), color: COLORS.danger, user, moderator: i.user, reason, case: 'softban' });
      return ok(i, tu('moderation.softban.done', { user: user.tag }) + caseNote(tu, c));
    },
  },
  {
    data: guildOnly(new SlashCommandBuilder().setName('unban').setDescription('Lifts a ban')
      .addStringOption((o) => o.setName('user_id').setDescription('User ID').setRequired(true))
      .addStringOption((o) => o.setName('reason').setDescription('Reason'))
      .setDefaultMemberPermissions(P.BanMembers)),
    async execute(i) {
      const { tu, tg } = langs(i);
      const id = i.options.getString('user_id', true).replace(/\D/g, '');
      const reason = i.options.getString('reason') ?? tg('moderation.noReason');
      try {
        const user = await i.guild.members.unban(id, `${i.user.tag}: ${reason}`);
        tempbans.clear(i.guild.id, id);
        const c = await modlog(i.guild, { title: tg('moderation.unban.title'), color: COLORS.ok, user: user ?? { id, tag: id }, moderator: i.user, reason, case: 'unban' });
        return ok(i, tu('moderation.unban.done', { user: user?.tag ?? id }) + caseNote(tu, c));
      } catch {
        return fail(i, tu('moderation.unban.notFound'));
      }
    },
  },
  {
    data: guildOnly(new SlashCommandBuilder().setName('kick').setDescription('Kicks a member')
      .addUserOption(memberOpt)
      .addStringOption(reasonOpt)
      .setDefaultMemberPermissions(P.KickMembers)),
    async execute(i) {
      const { u, tu, tg } = langs(i);
      const user = i.options.getUser('member', true);
      const reason = i.options.getString('reason') ?? tg('moderation.noReason');
      const member = await targetMember(i, user);
      if (!member) return fail(i, tu('moderation.notMember'));
      const err = checkHierarchy(i.member, member, i.guild.members.me, 'kick', u);
      if (err) return fail(i, err);
      await dm(user, tg('moderation.kick.dm', { server: i.guild.name, reason }));
      await member.kick(`${i.user.tag}: ${reason}`);
      const c = await modlog(i.guild, { title: tg('moderation.kick.title'), color: COLORS.warn, user, moderator: i.user, reason, case: 'kick' });
      return ok(i, tu('moderation.kick.done', { user: user.tag }) + caseNote(tu, c));
    },
  },
  {
    data: guildOnly(new SlashCommandBuilder().setName('timeout').setDescription('Times out a member (max. 28 days)')
      .addUserOption(memberOpt)
      .addStringOption((o) => o.setName('duration').setDescription('e.g. 10m, 2h, 1d, 1h30m').setRequired(true))
      .addStringOption(reasonOpt)
      .setDefaultMemberPermissions(P.ModerateMembers)),
    async execute(i) {
      const { u, g, tu, tg } = langs(i);
      const user = i.options.getUser('member', true);
      const ms = parseDuration(i.options.getString('duration', true));
      const reason = i.options.getString('reason') ?? tg('moderation.noReason');
      if (!ms || ms > 28 * 86400000) return fail(i, tu('moderation.timeout.badDuration'));
      const member = await targetMember(i, user);
      if (!member) return fail(i, tu('moderation.notMember'));
      const err = checkHierarchy(i.member, member, i.guild.members.me, 'timeout', u);
      if (err) return fail(i, err);
      await member.timeout(ms, `${i.user.tag}: ${reason}`);
      await dm(user, tg('moderation.timeout.dm', { server: i.guild.name, duration: formatDuration(ms, g), reason }));
      const c = await modlog(i.guild, { title: tg('moderation.timeout.title'), color: COLORS.warn, user, moderator: i.user, reason,
        fields: [[tg('modlog.f.duration'), formatDuration(ms, g)], [tg('modlog.f.ends'), ts(Date.now() + ms)]], case: { type: 'timeout', duration: ms } });
      return ok(i, tu('moderation.timeout.done', { user: user.tag, duration: formatDuration(ms, u) }) + caseNote(tu, c));
    },
  },
  {
    data: guildOnly(new SlashCommandBuilder().setName('untimeout').setDescription('Removes a timeout')
      .addUserOption(memberOpt)
      .setDefaultMemberPermissions(P.ModerateMembers)),
    async execute(i) {
      const { u, tu, tg } = langs(i);
      const user = i.options.getUser('member', true);
      const member = await targetMember(i, user);
      if (!member) return fail(i, tu('moderation.notMember'));
      const err = checkHierarchy(i.member, member, i.guild.members.me, 'untimeout', u);
      if (err) return fail(i, err);
      await member.timeout(null, tg('moderation.untimeout.audit', { mod: i.user.tag }));
      const c = await modlog(i.guild, { title: tg('moderation.untimeout.title'), color: COLORS.ok, user, moderator: i.user, case: 'untimeout' });
      return ok(i, tu('moderation.untimeout.done', { user: user.tag }) + caseNote(tu, c));
    },
  },
  {
    data: guildOnly(new SlashCommandBuilder().setName('warn').setDescription('Warns a member')
      .addUserOption(memberOpt)
      .addStringOption((o) => o.setName('reason').setDescription('Reason').setRequired(true).setMaxLength(400))
      .setDefaultMemberPermissions(P.ModerateMembers)),
    async execute(i) {
      const { u, tu, tg } = langs(i);
      const user = i.options.getUser('member', true);
      const reason = i.options.getString('reason', true);
      // Nur anwesende Mitglieder unterhalb der eigenen Rolle: Die Option nimmt jede Nutzer-ID an – der Bot würde sonst
      // Fremden eine Direktnachricht mit frei wählbarem Text und dem Servernamen schicken, und ein Helfer könnte einen
      // Admin so lange verwarnen, bis die automatische Strafe greift.
      const member = await targetMember(i, user);
      if (!member) return fail(i, tu('moderation.notMember'));
      if (user.bot) return fail(i, tu('moderation.warn.noBots'));
      const err = checkHierarchy(i.member, member, i.guild.members.me, 'warn', u);
      if (err) return fail(i, err);
      const list = store.warnings(i.guild.id, user.id);
      if (list.length >= warnActions.MAX_WARNINGS) {
        return fail(i, tu('moderation.warn.full', { user: user.tag, max: warnActions.MAX_WARNINGS }));
      }
      const cooldownKey = `${i.guild.id}:${i.user.id}`;
      const wait = warnCooldown.left(cooldownKey, WARN_COOLDOWN_MS);
      if (wait) return fail(i, tu('moderation.warn.cooldown', { seconds: Math.ceil(wait / 1000) }));
      warnCooldown.mark(cooldownKey);
      const entry = { id: Date.now().toString(36), reason, modId: i.user.id, at: Date.now() };
      list.push(entry);
      store.save();
      await dm(user, tg('moderation.warn.dm', { server: i.guild.name, count: list.length, reason }));
      const c = await modlog(i.guild, { title: tg('moderation.warn.title'), color: COLORS.warn, user, moderator: i.user, reason,
        fields: [[tg('modlog.f.count'), String(list.length)], [tg('modlog.f.id'), entry.id]], case: 'warn' });
      if (c) { entry.caseId = c.id; store.save(); }   // Verlauf (/history) zeigt die Verwarnung dann nur einmal
      const auto = await warnActions.apply(i.guild, user.id, list.length);
      return ok(i, tu('moderation.warn.done', { user: user.tag, count: list.length }) + caseNote(tu, c) + (auto ? tu('moderation.warn.auto', { action: auto }) : ''));
    },
  },
  {
    data: guildOnly(new SlashCommandBuilder().setName('warnings').setDescription("Shows a member's warnings")
      .addUserOption(memberOpt)
      .setDefaultMemberPermissions(P.ModerateMembers)),
    async execute(i) {
      const { tu } = langs(i);
      const user = i.options.getUser('member', true);
      const list = store.warnings(i.guild.id, user.id);
      const e = embed(COLORS.warn).setTitle(tu('moderation.warnings.title', { user: user.tag }))
        .setDescription(list.length
          ? list.slice(-20).map((w) => `\`${w.id}\` · ${ts(w.at, 'd')} · <@${w.modId}>\n> ${w.reason}`).join('\n')
          : tu('moderation.warnings.none'));
      return i.reply({ embeds: [e], flags: MessageFlags.Ephemeral });
    },
  },
  {
    data: guildOnly(new SlashCommandBuilder().setName('remove-warning').setDescription('Removes one or all warnings')
      .addUserOption(memberOpt)
      .addStringOption((o) => o.setName('id').setDescription('Warning ID (empty = all)'))
      .setDefaultMemberPermissions(P.ModerateMembers)),
    async execute(i) {
      const { tu, tg } = langs(i);
      const user = i.options.getUser('member', true);
      const id = i.options.getString('id');
      if (user.id === i.user.id && i.user.id !== i.guild.ownerId) return fail(i, tu('moderation.unwarn.self'));
      const list = store.warnings(i.guild.id, user.id);
      const before = list.length;
      if (id) { const idx = list.findIndex((w) => w.id === id); if (idx === -1) return fail(i, tu('moderation.unwarn.notFound')); list.splice(idx, 1); }
      else list.length = 0;
      store.save();
      await modlog(i.guild, { title: tg('moderation.unwarn.title'), color: COLORS.ok, user, moderator: i.user, fields: [[tg('modlog.f.removed'), String(before - list.length)]] });
      return ok(i, tu('moderation.unwarn.done', { count: before - list.length, user: user.tag }));
    },
  },
  {
    data: guildOnly(new SlashCommandBuilder().setName('clear').setDescription('Deletes messages in this channel')
      .addIntegerOption((o) => o.setName('amount').setDescription('1–100').setRequired(true).setMinValue(1).setMaxValue(100))
      .addUserOption((o) => o.setName('member').setDescription('Only messages from …'))
      .setDefaultMemberPermissions(P.ManageMessages)),
    async execute(i) {
      const { tu, tg } = langs(i);
      const amount = i.options.getInteger('amount', true);
      const user = i.options.getUser('member');
      await i.deferReply({ flags: MessageFlags.Ephemeral });
      let msgs = await i.channel.messages.fetch({ limit: 100 });
      if (user) msgs = msgs.filter((m) => m.author.id === user.id);
      msgs = msgs.first(amount);
      const deleted = await i.channel.bulkDelete(msgs, true);
      await modlog(i.guild, { title: tg('moderation.clear.title'), color: COLORS.info, moderator: i.user,
        fields: [[tg('modlog.f.channel'), `<#${i.channelId}>`], [tg('modlog.f.count'), String(deleted.size)], ...(user ? [[tg('modlog.f.onlyFrom'), `<@${user.id}>`]] : [])] });
      return ok(i, tu('moderation.clear.done', { count: deleted.size }) + (deleted.size < msgs.length ? tu('moderation.clear.tooOld') : ''));
    },
  },
  {
    data: guildOnly(new SlashCommandBuilder().setName('purge-user').setDescription("Deletes a member's messages from the last hour in all channels")
      .addUserOption(memberOpt)
      .setDefaultMemberPermissions(P.ManageMessages)),
    async execute(i) {
      const { u, tu, tg } = langs(i);
      const user = i.options.getUser('member', true);
      // Wirkt in allen Kanälen → das Recht muss serverweit gelten (nicht nur im Kanal, in dem der Befehl eingegeben wurde).
      if (!i.member.permissions.has(P.ManageMessages)) return fail(i, tu('moderation.purgeUser.needGlobal'));
      const member = await targetMember(i, user);
      if (member && member.id !== i.user.id) {
        const err = checkHierarchy(i.member, member, i.guild.members.me, 'moderate', u);
        if (err) return fail(i, err);
      }
      await i.deferReply({ flags: MessageFlags.Ephemeral });
      // Nur in Kanälen löschen, in denen der Aufrufer selbst Nachrichten verwalten darf.
      const n = await purgeRecent(i.guild, user.id, undefined, (ch) => Boolean(ch.permissionsFor(i.member)?.has([P.ViewChannel, P.ManageMessages])));
      await modlog(i.guild, { title: tg('moderation.purgeUser.title'), color: COLORS.info, user, moderator: i.user, fields: [[tg('modlog.f.count'), String(n)]] });
      return ok(i, tu('moderation.purgeUser.done', { count: n, user: user.tag }));
    },
  },
  {
    data: guildOnly(new SlashCommandBuilder().setName('slowmode').setDescription("Sets a channel's slowmode")
      .addIntegerOption((o) => o.setName('seconds').setDescription('0 = off, max. 21600').setRequired(true).setMinValue(0).setMaxValue(21600))
      .addChannelOption((o) => o.setName('channel').setDescription('Default: this channel').addChannelTypes(ChannelType.GuildText))
      .setDefaultMemberPermissions(P.ManageChannels)),
    async execute(i) {
      const { tu, tg } = langs(i);
      const ch = i.options.getChannel('channel') ?? i.channel;
      const problem = manageProblem(i, ch);
      if (problem) return fail(i, problem);
      const s = i.options.getInteger('seconds', true);
      await ch.setRateLimitPerUser(s, tg('moderation.slowmode.audit', { mod: i.user.tag }));
      return ok(i, s ? tu('moderation.slowmode.on', { channel: ch.id, count: s }) : tu('moderation.slowmode.off', { channel: ch.id }));
    },
  },
  {
    data: guildOnly(new SlashCommandBuilder().setName('lock').setDescription('Locks a channel for @everyone')
      .addChannelOption((o) => o.setName('channel').setDescription('Default: this channel').addChannelTypes(ChannelType.GuildText))
      .addStringOption((o) => o.setName('reason').setDescription('Reason'))
      .setDefaultMemberPermissions(P.ManageChannels)),
    async execute(i) {
      const { tu, tg } = langs(i);
      const ch = i.options.getChannel('channel') ?? i.channel;
      const problem = manageProblem(i, ch);
      if (problem) return fail(i, problem);
      const reason = i.options.getString('reason') ?? tg('moderation.lock.defaultReason');
      await ch.permissionOverwrites.edit(i.guild.roles.everyone, { SendMessages: false, CreatePublicThreads: false, SendMessagesInThreads: false, AddReactions: false }, { reason });
      await ch.send({ embeds: [embed(COLORS.danger).setDescription(tg('moderation.lock.notice', { reason }))] });
      await modlog(i.guild, { title: tg('moderation.lock.title'), color: COLORS.danger, moderator: i.user, reason, fields: [[tg('modlog.f.channel'), `<#${ch.id}>`]] });
      return ok(i, tu('moderation.lock.done', { channel: ch.id }));
    },
  },
  {
    data: guildOnly(new SlashCommandBuilder().setName('unlock').setDescription('Unlocks a channel')
      .addChannelOption((o) => o.setName('channel').setDescription('Default: this channel').addChannelTypes(ChannelType.GuildText))
      .setDefaultMemberPermissions(P.ManageChannels)),
    async execute(i) {
      const { tu, tg } = langs(i);
      const ch = i.options.getChannel('channel') ?? i.channel;
      const problem = manageProblem(i, ch);
      if (problem) return fail(i, problem);
      await ch.permissionOverwrites.edit(i.guild.roles.everyone, { SendMessages: null, CreatePublicThreads: null, SendMessagesInThreads: null, AddReactions: null });
      await ch.send({ embeds: [embed(COLORS.ok).setDescription(tg('moderation.unlock.notice'))] });
      await modlog(i.guild, { title: tg('moderation.unlock.title'), color: COLORS.ok, moderator: i.user, fields: [[tg('modlog.f.channel'), `<#${ch.id}>`]] });
      return ok(i, tu('moderation.unlock.done', { channel: ch.id }));
    },
  },
  {
    data: guildOnly(new SlashCommandBuilder().setName('nick').setDescription("Changes a member's nickname")
      .addUserOption(memberOpt)
      .addStringOption((o) => o.setName('name').setDescription('New name (empty = reset)').setMaxLength(32))
      .setDefaultMemberPermissions(P.ManageNicknames)),
    async execute(i) {
      const { u, tu, tg } = langs(i);
      const user = i.options.getUser('member', true);
      const member = await targetMember(i, user);
      if (!member) return fail(i, tu('moderation.notMember'));
      if (member.id !== i.user.id) {
        const err = checkHierarchy(i.member, member, i.guild.members.me, 'nick', u);
        if (err) return fail(i, err);
      }
      await member.setNickname(i.options.getString('name') ?? null, tg('moderation.nick.audit', { mod: i.user.tag }));
      return ok(i, tu('moderation.nick.done'));
    },
  },
  {
    data: guildOnly(new SlashCommandBuilder().setName('case').setDescription('Shows or edits a moderation case')
      .addSubcommand((s) => s.setName('show').setDescription('Shows a case')
        .addIntegerOption((o) => o.setName('id').setDescription('Case number').setRequired(true).setMinValue(1)))
      .addSubcommand((s) => s.setName('reason').setDescription("Changes a case's reason (also in the log)")
        .addIntegerOption((o) => o.setName('id').setDescription('Case number').setRequired(true).setMinValue(1))
        .addStringOption((o) => o.setName('reason').setDescription('New reason').setRequired(true).setMaxLength(400)))
      .addSubcommand((s) => s.setName('delete').setDescription('Deletes a case (administrators only)')
        .addIntegerOption((o) => o.setName('id').setDescription('Case number').setRequired(true).setMinValue(1)))
      .setDefaultMemberPermissions(P.ModerateMembers)),
    async execute(i) {
      const { u, tu, tg } = langs(i);
      if (!i.member.permissions.has(P.ModerateMembers)) return fail(i, tu('cases.history.needPerm'));
      const sub = i.options.getSubcommand();
      const id = i.options.getInteger('id', true);
      const c = cases.get(i.guild.id, id);
      if (!c) return fail(i, tu('cases.notFound', { id }));
      if (sub === 'show') return i.reply({ embeds: [cases.caseEmbed(i.guild, c, u)], flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] } });
      if (sub === 'reason') {
        if (!cases.canEditReason(i.member, c)) return fail(i, tu('cases.reason.notAllowed'));
        await i.deferReply({ flags: MessageFlags.Ephemeral });
        const r = await cases.updateReason(i.guild, id, i.options.getString('reason', true), i.member);
        return ok(i, tu('cases.reason.done', { id }) + (c.logMessageId ? tu(r?.logEdited ? 'cases.reason.logEdited' : 'cases.reason.logNotEdited') : ''));
      }
      // delete
      if (!i.member.permissions.has(P.Administrator)) return fail(i, tu('cases.delete.needAdmin'));
      cases.remove(i.guild.id, id);
      await modlog(i.guild, { title: tg('cases.delete.logTitle', { id }), color: COLORS.info, moderator: i.user,
        fields: [[tg('cases.show.member'), `<@${c.userId}> · \`${c.userTag || c.userId}\``], [tg('cases.show.type'), cases.typeLabel(c.type, i18n.guildLang(i.guild))]] });
      return ok(i, tu('cases.delete.done', { id }));
    },
  },
  {
    data: guildOnly(new SlashCommandBuilder().setName('history').setDescription('Shows all cases and warnings of a member')
      .addUserOption(memberOpt)
      .setDefaultMemberPermissions(P.ModerateMembers)),
    async execute(i) {
      const { u, tu } = langs(i);
      if (!i.member.permissions.has(P.ModerateMembers)) return fail(i, tu('cases.history.needPerm'));
      const user = i.options.getUser('member', true);
      return i.reply({ ...cases.historyPage(i.guild.id, user, 0, u), flags: MessageFlags.Ephemeral });
    },
  },
];
