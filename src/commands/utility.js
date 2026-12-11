// Werkzeuge: /sticky, /temprole, /autothread, /autopublish, /birthday
// Logik: src/features/{sticky,temproles,autothread,autopublish,birthdays}.js
// Texte: src/locales/<sprache>/utility.json (Namensraum „utility“), deutsche Befehlsnamen dort unter „commands“.
const { SlashCommandBuilder, PermissionFlagsBits: P, InteractionContextType, ChannelType, MessageFlags } = require('discord.js');
const store = require('../lib/store');
const i18n = require('../lib/i18n');
const guildprefs = require('../lib/guildprefs');
const rolepolicy = require('../lib/rolepolicy');
const { embed, COLORS, ok, fail, reply, ts, truncate, parseDuration, formatDuration, channelProblem, botCanSend } = require('../lib/util');
const sticky = require('../features/sticky');
const temproles = require('../features/temproles');
const autothread = require('../features/autothread');
const autopublish = require('../features/autopublish');
const birthdays = require('../features/birthdays');

const TEXT = [ChannelType.GuildText, ChannelType.GuildAnnouncement];
const channelOpt = (o, types = TEXT) => o.setName('channel').setDescription('Channel').setRequired(true).addChannelTypes(...types);
/** Kanal aus der Option als vollständiges Kanal-Objekt. */
const optChannel = (i) => { const c = i.options.getChannel('channel', true); return i.guild.channels.cache.get(c.id) ?? c; };

// ---------- /sticky ----------
const stickyCmd = {
  data: new SlashCommandBuilder().setName('sticky').setDescription('Sticky messages that stay at the bottom of a channel')
    .setContexts(InteractionContextType.Guild)
    .setDefaultMemberPermissions(P.ManageMessages)
    .addSubcommand((s) => s.setName('set').setDescription('Set or change the sticky message of a channel')
      .addChannelOption((o) => channelOpt(o))
      .addStringOption((o) => o.setName('text').setDescription('Text (\\n = new line)').setRequired(true).setMaxLength(sticky.MAX_TEXT))
      .addBooleanOption((o) => o.setName('embed').setDescription('Show as embed'))
      .addIntegerOption((o) => o.setName('every').setDescription('Repost after this many new messages (default 1)').setMinValue(1).setMaxValue(sticky.MAX_EVERY)))
    .addSubcommand((s) => s.setName('remove').setDescription('Remove the sticky message of a channel').addChannelOption((o) => channelOpt(o)))
    .addSubcommand((s) => s.setName('list').setDescription('Show all sticky messages')),
  async execute(i) {
    const lang = i18n.userLang(i);
    const tt = i18n.T(lang);
    const sub = i.options.getSubcommand();
    if (sub === 'list') {
      const list = sticky.items(i.guild.id);
      if (!list.length) return reply(i, tt('utility.sticky.none'));
      const lines = list.map((x) => `<#${x.channelId}> · ${x.embed ? 'Embed' : tt('utility.sticky.plain')} · ${tt('utility.sticky.everyShort', { count: x.every ?? 1 })}\n> ${truncate(String(x.content ?? '').replace(/\s+/g, ' '), 80)}`);
      return reply(i, { embeds: [embed(COLORS.brand).setTitle(tt('utility.sticky.listTitle', { count: list.length, max: sticky.MAX })).setDescription(lines.join('\n'))], allowedMentions: { parse: [] } });
    }
    const channel = optChannel(i);
    const problem = channelProblem(i.member, channel, ['ViewChannel', 'SendMessages', 'ManageMessages'], lang);
    if (problem) return fail(i, problem);
    if (sub === 'remove') {
      const item = await sticky.remove(i.guild, channel.id);
      return item ? ok(i, tt('utility.sticky.removed', { channel: channel.id })) : fail(i, tt('utility.sticky.notFound', { channel: channel.id }));
    }
    // set
    const text = i.options.getString('text', true).replaceAll('\\n', '\n').trim();
    if (!text) return fail(i, tt('utility.sticky.empty'));
    const old = sticky.find(i.guild.id, channel.id);
    const asEmbed = i.options.getBoolean('embed') ?? old?.embed ?? false;
    const every = i.options.getInteger('every') ?? old?.every ?? 1;
    if (!botCanSend(channel, { embeds: asEmbed })) return fail(i, tt('utility.botCantSend', { channel: channel.id }));
    const res = sticky.upsert(i.guild.id, channel.id, { content: text, embed: asEmbed, every });
    if (res.error) return fail(i, tt('utility.sticky.max', { max: sticky.MAX }));
    await i.deferReply({ flags: MessageFlags.Ephemeral });
    const posted = await sticky.repost(channel).catch(() => false);
    if (!posted) return fail(i, tt('utility.botCantSend', { channel: channel.id }));
    return ok(i, tt(res.created ? 'utility.sticky.created' : 'utility.sticky.updated', { channel: channel.id, count: res.item.every }));
  },
};

// ---------- /temprole ----------
const tempRoleCmd = {
  data: new SlashCommandBuilder().setName('temprole').setDescription('Give a role for a limited time')
    .setContexts(InteractionContextType.Guild)
    .setDefaultMemberPermissions(P.ManageRoles)
    .addSubcommand((s) => s.setName('add').setDescription('Give a member a role for a limited time')
      .addUserOption((o) => o.setName('member').setDescription('Member').setRequired(true))
      .addRoleOption((o) => o.setName('role').setDescription('Role').setRequired(true))
      .addStringOption((o) => o.setName('duration').setDescription('Duration, e.g. 30m, 12h, 7d').setRequired(true).setMaxLength(20))
      .addStringOption((o) => o.setName('reason').setDescription('Reason').setMaxLength(300)))
    .addSubcommand((s) => s.setName('remove').setDescription('Take a temporary role away now')
      .addUserOption((o) => o.setName('member').setDescription('Member').setRequired(true))
      .addRoleOption((o) => o.setName('role').setDescription('Role').setRequired(true)))
    .addSubcommand((s) => s.setName('list').setDescription('Show temporary roles')
      .addUserOption((o) => o.setName('member').setDescription('Only this member'))),
  async execute(i) {
    const lang = i18n.userLang(i);
    const tt = i18n.T(lang);
    const sub = i.options.getSubcommand();
    if (sub === 'list') {
      const user = i.options.getUser('member');
      const list = temproles.entries(i.guild.id).filter((e) => !user || e.userId === user.id).sort((a, b) => a.until - b.until);
      if (!list.length) return reply(i, tt('utility.temprole.none'));
      const lines = list.slice(0, 25).map((e) => `<@${e.userId}> · <@&${e.roleId}> · ${ts(e.until)}`);
      if (list.length > 25) lines.push(tt('utility.more', { count: list.length - 25 }));
      return reply(i, { embeds: [embed(COLORS.brand).setTitle(tt('utility.temprole.listTitle', { count: list.length })).setDescription(lines.join('\n'))] });
    }
    const role = i.options.getRole('role', true);
    const user = i.options.getUser('member', true);
    const member = i.options.getMember('member') ?? await i.guild.members.fetch(user.id).catch(() => null);
    if (sub === 'remove') {
      const res = await temproles.remove({ guild: i.guild, actor: i.member, userId: user.id, member, role, lang });
      return res.error ? fail(i, res.error) : ok(i, tt('utility.temprole.removed', { user: user.id, role: role.id }));
    }
    const ms = parseDuration(i.options.getString('duration', true));
    if (!ms) return fail(i, tt('utility.temprole.badDuration'));
    await i.deferReply({ flags: MessageFlags.Ephemeral });
    const res = await temproles.add({ guild: i.guild, actor: i.member, member, role, ms, reason: i.options.getString('reason'), lang })
      .catch(() => ({ error: tt('utility.temprole.failed') }));
    if (res.error) return fail(i, res.error);
    return ok(i, tt(res.extended ? 'utility.temprole.extended' : 'utility.temprole.added', {
      user: user.id, role: role.id, duration: formatDuration(ms, lang), until: ts(res.entry.until),
    }));
  },
};

// ---------- /autothread ----------
const ARCHIVE_CHOICES = [
  { name: '1 hour', value: 60 }, { name: '24 hours', value: 1440 }, { name: '3 days', value: 4320 }, { name: '1 week', value: 10080 },
];
const autoThreadCmd = {
  data: new SlashCommandBuilder().setName('autothread').setDescription('Create a thread for every new message in a channel')
    .setContexts(InteractionContextType.Guild)
    .setDefaultMemberPermissions(P.ManageChannels)
    .addSubcommand((s) => s.setName('add').setDescription('Turn on auto-threads in a channel (or change it)')
      .addChannelOption((o) => channelOpt(o))
      .addStringOption((o) => o.setName('name').setDescription('Thread name with {user} {date} (empty = start of the message)').setMaxLength(autothread.MAX_TEMPLATE))
      .addIntegerOption((o) => o.setName('archive').setDescription('Archive after inactivity').addChoices(...ARCHIVE_CHOICES)))
    .addSubcommand((s) => s.setName('remove').setDescription('Turn off auto-threads in a channel').addChannelOption((o) => channelOpt(o)))
    .addSubcommand((s) => s.setName('list').setDescription('Show channels with auto-threads')),
  async execute(i) {
    const lang = i18n.userLang(i);
    const tt = i18n.T(lang);
    const sub = i.options.getSubcommand();
    if (sub === 'list') {
      const list = autothread.channels(i.guild.id);
      if (!list.length) return reply(i, tt('utility.autothread.none'));
      const lines = list.map((x) => `<#${x.channelId}> · ${x.name ? `\`${truncate(x.name, 60).replaceAll('`', "'")}\`` : tt('utility.autothread.fromMessage')} · ${formatDuration((x.archiveMinutes ?? autothread.DEFAULT_ARCHIVE) * 60000, lang)}`);
      return reply(i, { embeds: [embed(COLORS.brand).setTitle(tt('utility.autothread.listTitle', { count: list.length, max: autothread.MAX })).setDescription(lines.join('\n'))] });
    }
    const channel = optChannel(i);
    const problem = channelProblem(i.member, channel, ['ViewChannel', 'SendMessages', 'CreatePublicThreads', 'ManageChannels'], lang);
    if (problem) return fail(i, problem);
    if (sub === 'remove') {
      return autothread.remove(i.guild.id, channel.id) ? ok(i, tt('utility.autothread.removed', { channel: channel.id })) : fail(i, tt('utility.autothread.notFound', { channel: channel.id }));
    }
    const old = autothread.find(i.guild.id, channel.id);
    const nameOpt = i.options.getString('name');
    const res = autothread.upsert(i.guild.id, channel.id, {
      name: nameOpt === '-' ? null : (nameOpt ?? old?.name ?? null),
      archiveMinutes: i.options.getInteger('archive') ?? old?.archiveMinutes ?? autothread.DEFAULT_ARCHIVE,
    });
    if (res.error) return fail(i, tt('utility.autothread.max', { max: autothread.MAX }));
    const me = i.guild.members.me;
    const botOk = me && channel.permissionsFor(me)?.has([P.ViewChannel, P.CreatePublicThreads, P.ReadMessageHistory]);
    return ok(i, tt('utility.autothread.added', { channel: channel.id }) + (botOk ? '' : `\n⚠️ ${tt('utility.autothread.botMissing')}`));
  },
};

// ---------- /autopublish ----------
const autoPublishCmd = {
  data: new SlashCommandBuilder().setName('autopublish').setDescription('Publish new messages in announcement channels automatically')
    .setContexts(InteractionContextType.Guild)
    .setDefaultMemberPermissions(P.ManageChannels)
    .addSubcommand((s) => s.setName('add').setDescription('Auto-publish in an announcement channel').addChannelOption((o) => channelOpt(o, [ChannelType.GuildAnnouncement])))
    .addSubcommand((s) => s.setName('remove').setDescription('Stop auto-publishing in a channel').addChannelOption((o) => channelOpt(o, [ChannelType.GuildAnnouncement])))
    .addSubcommand((s) => s.setName('list').setDescription('Show auto-published channels')),
  async execute(i) {
    const lang = i18n.userLang(i);
    const tt = i18n.T(lang);
    const sub = i.options.getSubcommand();
    if (sub === 'list') {
      const list = autopublish.channels(i.guild.id);
      if (!list.length) return reply(i, tt('utility.autopublish.none'));
      return reply(i, { embeds: [embed(COLORS.brand).setTitle(tt('utility.autopublish.listTitle', { count: list.length, max: autopublish.MAX })).setDescription(list.map((x) => `<#${x.channelId}>`).join('\n'))] });
    }
    const channel = optChannel(i);
    if (channel.type !== ChannelType.GuildAnnouncement) return fail(i, tt('utility.autopublish.notAnnouncement'));
    const problem = channelProblem(i.member, channel, ['ViewChannel', 'SendMessages', 'ManageMessages', 'ManageChannels'], lang);
    if (problem) return fail(i, problem);
    if (sub === 'remove') {
      return autopublish.remove(i.guild.id, channel.id) ? ok(i, tt('utility.autopublish.removed', { channel: channel.id })) : fail(i, tt('utility.autopublish.notFound', { channel: channel.id }));
    }
    const res = autopublish.add(i.guild.id, channel.id);
    if (res.error) return fail(i, tt('utility.autopublish.max', { max: autopublish.MAX }));
    const me = i.guild.members.me;
    const botOk = me && channel.permissionsFor(me)?.has([P.ViewChannel, P.SendMessages, P.ManageMessages]);
    return ok(i, tt('utility.autopublish.added', { channel: channel.id, limit: autopublish.LIMIT }) + (botOk ? '' : `\n⚠️ ${tt('utility.autopublish.botMissing')}`));
  },
};

// ---------- /birthday ----------
const birthdayCmd = {
  data: new SlashCommandBuilder().setName('birthday').setDescription('Birthdays: set your own, see upcoming ones')
    .setContexts(InteractionContextType.Guild)
    .addSubcommand((s) => s.setName('set').setDescription('Set your birthday')
      .addIntegerOption((o) => o.setName('day').setDescription('Day (1-31)').setRequired(true).setMinValue(1).setMaxValue(31))
      .addIntegerOption((o) => o.setName('month').setDescription('Month (1-12)').setRequired(true).setMinValue(1).setMaxValue(12))
      .addIntegerOption((o) => o.setName('year').setDescription('Birth year - only if your age should be shown').setMinValue(1900).setMaxValue(2100)))
    .addSubcommand((s) => s.setName('remove').setDescription('Delete your birthday'))
    .addSubcommand((s) => s.setName('show').setDescription('Show a birthday')
      .addUserOption((o) => o.setName('member').setDescription('Member (empty = you)')))
    .addSubcommand((s) => s.setName('list').setDescription('The next 10 birthdays'))
    .addSubcommand((s) => s.setName('config').setDescription('Settings: channel, role, time, message (Manage Server)')
      .addChannelOption((o) => o.setName('channel').setDescription('Channel for birthday wishes').addChannelTypes(...TEXT))
      .addRoleOption((o) => o.setName('role').setDescription('Birthday role (for 24 hours)'))
      .addIntegerOption((o) => o.setName('hour').setDescription('Hour of the post in the server time zone (0-23)').setMinValue(0).setMaxValue(23))
      .addStringOption((o) => o.setName('message').setDescription('Message with {user} {age} (- = default text)').setMaxLength(birthdays.MAX_MESSAGE))
      .addStringOption((o) => o.setName('clear').setDescription('Turn off / reset a setting')
        .addChoices({ name: 'Channel', value: 'channel' }, { name: 'Role', value: 'role' }, { name: 'Message', value: 'message' }))),
  async execute(i) {
    const lang = i18n.userLang(i);
    const tt = i18n.T(lang);
    const sub = i.options.getSubcommand();
    if (sub === 'config') return birthdayConfig(i, lang);
    // Mitglieder-Funktionen sperren, wenn das Modul aus ist (der Befehl selbst bleibt für config nutzbar)
    if (!guildprefs.enabled(i.guild, 'birthdays')) {
      const modules = require('../lib/modules');
      return reply(i, { embeds: [embed(COLORS.warn).setDescription(modules.disabledText('birthdays', lang))] });
    }
    const tz = guildprefs.timezone(i.guild);
    const recs = birthdays.records(i.guild.id);
    const dateText = (rec) => new Intl.DateTimeFormat(lang === 'de' ? 'de-DE' : 'en-US', { day: 'numeric', month: 'long', timeZone: 'UTC' })
      .format(new Date(Date.UTC(2000, rec.m - 1, rec.d)));
    const year = () => new Date().getUTCFullYear();
    switch (sub) {
      case 'set': {
        const d = i.options.getInteger('day', true), m = i.options.getInteger('month', true), y = i.options.getInteger('year');
        const res = birthdays.setBirthday(i.guild.id, i.user.id, d, m, y);
        if (res.error === 'invalid') return fail(i, tt('utility.birthday.invalid'));
        if (res.error) return fail(i, tt('utility.birthday.full'));
        return ok(i, tt(y != null ? 'utility.birthday.savedAge' : 'utility.birthday.saved', { date: dateText(res.rec) })
          + (store.guild(i.guild.id).birthdays.channelId ? '' : `\n${tt('utility.birthday.noChannelYet')}`));
      }
      case 'remove':
        return (await birthdays.removeBirthday(i.guild, i.user.id)) ? ok(i, tt('utility.birthday.removed')) : fail(i, tt('utility.birthday.notSetSelf'));
      case 'show': {
        const user = i.options.getUser('member') ?? i.user;
        const rec = Object.hasOwn(recs, user.id) ? recs[user.id] : null;
        if (!rec) return reply(i, tt(user.id === i.user.id ? 'utility.birthday.notSetSelf' : 'utility.birthday.notSet', { user: user.id }));
        const days = birthdays.daysUntil(rec, Date.now(), tz);
        // Alter beim nächsten Geburtstag (nur wenn das Mitglied sein Geburtsjahr angegeben hat)
        const age = birthdays.ageIn(rec, year() + (days > 0 && isPassed(rec) ? 1 : 0));
        let text = tt('utility.birthday.show', { user: user.id, date: dateText(rec) });
        text += ' ' + (days === 0 ? tt('utility.birthday.today') : tt('utility.birthday.inDays', { count: days }));
        if (age != null) text += ' ' + tt('utility.birthday.age', { age });
        return reply(i, { embeds: [embed(COLORS.brand).setDescription(text)], allowedMentions: { parse: [] } });
      }
      case 'list': {
        const list = birthdays.upcoming(recs, Date.now(), tz, 10);
        if (!list.length) return reply(i, tt('utility.birthday.none'));
        const lines = list.map((x) => `**${dateText(x.rec)}** · <@${x.userId}> · ${x.days === 0 ? tt('utility.birthday.today') : tt('utility.birthday.inDays', { count: x.days })}`);
        return reply(i, { embeds: [embed(COLORS.brand).setTitle(tt('utility.birthday.listTitle')).setDescription(lines.join('\n'))], allowedMentions: { parse: [] } });
      }
    }
    return null;
  },
};

/** Ist der Geburtstag in diesem Kalenderjahr schon vorbei? (für die Altersanzeige „wird X“, UTC genügt hier) */
function isPassed(rec) {
  const now = new Date();
  return rec.m < now.getUTCMonth() + 1 || (rec.m === now.getUTCMonth() + 1 && rec.d < now.getUTCDate());
}

async function birthdayConfig(i, lang) {
  const tt = i18n.T(lang);
  if (!i.member.permissions.has(P.ManageGuild)) return fail(i, tt('utility.birthday.needManageGuild'));
  const cfg = store.guild(i.guild.id).birthdays;
  const opt = { channel: i.options.getChannel('channel'), role: i.options.getRole('role'), hour: i.options.getInteger('hour'), message: i.options.getString('message'), clear: i.options.getString('clear') };
  const changed = [];
  if (opt.channel) {
    const channel = i.guild.channels.cache.get(opt.channel.id) ?? opt.channel;
    const problem = channelProblem(i.member, channel, ['ViewChannel', 'SendMessages'], lang);
    if (problem) return fail(i, problem);
    if (!botCanSend(channel, { embeds: true })) return fail(i, tt('utility.botCantSend', { channel: channel.id }));
  }
  if (opt.role) {
    const problem = rolepolicy.grantProblem(opt.role, i.member, lang);
    if (problem) return fail(i, `${problem}.`);
  }
  if (opt.message != null && opt.message.trim() !== '-' && !opt.message.trim()) return fail(i, tt('utility.birthday.emptyMessage'));
  if (opt.channel) { cfg.channelId = opt.channel.id; changed.push('channel'); }
  if (opt.role) { cfg.roleId = opt.role.id; changed.push('role'); }
  if (opt.hour != null) { cfg.hour = opt.hour; changed.push('hour'); }
  if (opt.message != null) { cfg.message = opt.message.trim() === '-' ? null : opt.message.trim().replaceAll('\\n', '\n').slice(0, birthdays.MAX_MESSAGE); changed.push('message'); }
  if (opt.clear === 'channel') cfg.channelId = null;
  if (opt.clear === 'role') cfg.roleId = null;
  if (opt.clear === 'message') cfg.message = null;
  if (opt.clear) changed.push(opt.clear);
  if (changed.length) store.save();
  const off = tt('utility.off');
  const e = embed(changed.length ? COLORS.ok : COLORS.brand).setTitle(tt(changed.length ? 'utility.birthday.configSaved' : 'utility.birthday.configTitle')).addFields(
    { name: tt('utility.birthday.fChannel'), value: cfg.channelId ? `<#${cfg.channelId}>` : off, inline: true },
    { name: tt('utility.birthday.fRole'), value: cfg.roleId ? `<@&${cfg.roleId}>` : off, inline: true },
    { name: tt('utility.birthday.fHour'), value: `${String(birthdays.hourOf(cfg)).padStart(2, '0')}:00 (${guildprefs.timezone(i.guild)})`, inline: true },
    { name: tt('utility.birthday.fMessage'), value: truncate(cfg.message ?? tt('utility.birthday.defaultText'), 1000) },
  );
  if (!guildprefs.enabled(i.guild, 'birthdays')) e.setFooter({ text: tt('utility.birthday.moduleOff') });
  return reply(i, { embeds: [e], allowedMentions: { parse: [] } });
}

module.exports = [stickyCmd, tempRoleCmd, autoThreadCmd, autoPublishCmd, birthdayCmd];
