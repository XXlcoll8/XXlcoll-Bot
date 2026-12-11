// /honeypot, /automod, /lockdown, /antinuke, /quarantine und /automod-native
const { SlashCommandBuilder, PermissionFlagsBits, InteractionContextType, ChannelType, MessageFlags } = require('discord.js');
const store = require('../lib/store');
const honeypot = require('../modules/honeypot');
const automod = require('../modules/automod');
const { actionLabel, actionProblem } = require('../lib/punish');
const i18n = require('../lib/i18n');
const { embed, COLORS, ok, fail } = require('../lib/util');

// Auswahl-Namen englisch (Grundsprache); Deutsch steht in src/locales/de/protection.json unter commands.*.choices.
const ACTIONS = [
  { name: 'Softban (recommended: remove + delete messages)', value: 'softban' },
  { name: 'Ban (permanent)', value: 'ban' },
  { name: 'Kick', value: 'kick' },
  { name: 'Timeout', value: 'timeout' },
  { name: 'Quarantine (remove roles, hide all channels)', value: 'quarantine' },
];

const FILTERS = ['enabled', 'antiScam', 'antiDuplicate', 'antiSpam', 'antiMassMention', 'antiInvite'];
const filterName = (f, lang) => i18n.t(lang, `protection.filters.${f}`);

/** Welche Strafen löst ein Automod-Filter aus? Wer ihn einschaltet, braucht die passenden Rechte. */
function filterActions(filter, cfg) {
  const compromised = cfg.compromisedAction ?? 'timeout';
  switch (filter) {
    case 'antiScam': case 'antiDuplicate': return [compromised];
    case 'antiSpam': case 'antiMassMention': return ['timeout'];
    case 'enabled': return [
      ...(cfg.antiScam || cfg.antiDuplicate ? [compromised] : []),
      ...(cfg.antiSpam || cfg.antiMassMention ? ['timeout'] : []),
      ...(cfg.minAccountAgeDays ? ['kick'] : []),
    ];
    default: return [];
  }
}
const firstProblem = (member, actions, lang) => actions.map((a) => actionProblem(member, a, lang)).find(Boolean) ?? null;

const toggle = (arr, id) => { const i = arr.indexOf(id); if (i === -1) { arr.push(id); return true; } arr.splice(i, 1); return false; };
const onOff = (b, lang) => i18n.t(lang, b ? 'protection.on' : 'protection.off');

const honeypotCmd = {
  data: new SlashCommandBuilder().setName('honeypot').setDescription('Bait channel against spam bots and hacked accounts')
    .setContexts(InteractionContextType.Guild)
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .addSubcommand((s) => s.setName('create').setDescription('Creates a new honeypot channel and enables it')
      .addStringOption((o) => o.setName('name').setDescription('Channel name (tip: inconspicuous, e.g. “chat-rules-2”)').setMaxLength(90))
      .addStringOption((o) => o.setName('action').setDescription('What happens to offenders?').addChoices(...ACTIONS)))
    .addSubcommand((s) => s.setName('set').setDescription('Turns an existing channel into the honeypot')
      .addChannelOption((o) => o.setName('channel').setDescription('Channel').setRequired(true).addChannelTypes(ChannelType.GuildText))
      .addBooleanOption((o) => o.setName('warning').setDescription('Post a warning embed in the channel (default: yes)')))
    .addSubcommand((s) => s.setName('action').setDescription('Sets the punishment')
      .addStringOption((o) => o.setName('action').setDescription('Punishment').setRequired(true).addChoices(...ACTIONS))
      .addIntegerOption((o) => o.setName('timeout_minutes').setDescription('Timeout only (default 1440 = 1 day)').setMinValue(1).setMaxValue(40320)))
    .addSubcommand((s) => s.setName('exempt').setDescription('Exempt a role from the honeypot / include it again')
      .addRoleOption((o) => o.setName('role').setDescription('Role').setRequired(true)))
    .addSubcommand((s) => s.setName('dm').setDescription('Inform offenders by DM?')
      .addBooleanOption((o) => o.setName('enabled').setDescription('on/off').setRequired(true)))
    .addSubcommand((s) => s.setName('off').setDescription('Disable the honeypot'))
    .addSubcommand((s) => s.setName('status').setDescription('Shows the honeypot settings')),
  async execute(i) {
    const cfg = store.guild(i.guild.id).honeypot;
    const sub = i.options.getSubcommand();
    const u = i18n.userLang(i);
    const t = i18n.T(u);
    const minutes = () => (cfg.action === 'timeout' ? t('protection.minutes', { minutes: cfg.timeoutMinutes }) : '');

    if (sub === 'create') {
      const action = i.options.getString('action') ?? cfg.action;
      const denied = actionProblem(i.member, action, u);
      if (denied) return fail(i, denied);
      await i.deferReply({ flags: MessageFlags.Ephemeral });
      const ch = await honeypot.createChannel(i.guild, i.options.getString('name') ?? 'honeypot').catch((e) => e);
      if (ch instanceof Error) return fail(i, t('protection.honeypot.createFailed', { error: ch.message }));
      Object.assign(cfg, { enabled: true, channelId: ch.id, action });
      store.save();
      return ok(i, t('protection.honeypot.created', { channel: ch.id, action: actionLabel(cfg.action, u) }));
    }
    if (sub === 'set') {
      const ch = i.options.getChannel('channel', true);
      const denied = actionProblem(i.member, cfg.action, u);
      if (denied) return fail(i, denied);
      // In diesen Kanälen schreibt Discord selbst (Beitrittsmeldungen) bzw. liest jedes neue Mitglied – als Köder ungeeignet.
      if (ch.id === i.guild.systemChannelId || ch.id === i.guild.rulesChannelId) {
        return fail(i, t('protection.honeypot.badChannel'));
      }
      Object.assign(cfg, { enabled: true, channelId: ch.id });
      store.save();
      if (i.options.getBoolean('warning') ?? true) {
        const msg = await ch.send({ embeds: [honeypot.warningEmbed(i18n.guildLang(i.guild))] }).catch(() => null);
        await msg?.pin().catch(() => {});
      }
      return ok(i, t('protection.honeypot.set', { channel: ch.id, action: actionLabel(cfg.action, u) }));
    }
    if (sub === 'action') {
      const denied = actionProblem(i.member, i.options.getString('action', true), u);
      if (denied) return fail(i, denied);
      cfg.action = i.options.getString('action', true);
      cfg.timeoutMinutes = i.options.getInteger('timeout_minutes') ?? cfg.timeoutMinutes;
      store.save();
      return ok(i, t('protection.honeypot.action', { action: actionLabel(cfg.action, u), extra: minutes() }));
    }
    if (sub === 'exempt') {
      const role = i.options.getRole('role', true);
      const added = toggle(cfg.exemptRoles, role.id);
      store.save();
      return ok(i, t(added ? 'protection.honeypot.exempt' : 'protection.honeypot.notExempt', { role: role.id }));
    }
    if (sub === 'dm') {
      cfg.dm = i.options.getBoolean('enabled', true);
      store.save();
      return ok(i, t('protection.honeypot.dm', { state: onOff(cfg.dm, u) }));
    }
    if (sub === 'off') {
      cfg.enabled = false;
      store.save();
      return ok(i, t('protection.honeypot.disabled'));
    }
    const e = embed(COLORS.brand).setTitle(t('protection.honeypot.status.title'))
      .addFields(
        { name: t('protection.honeypot.status.status'), value: onOff(cfg.enabled, u), inline: true },
        { name: t('protection.honeypot.status.channel'), value: cfg.channelId ? `<#${cfg.channelId}>` : '–', inline: true },
        { name: t('protection.honeypot.status.caught'), value: String(cfg.count), inline: true },
        { name: t('protection.honeypot.status.action'), value: actionLabel(cfg.action, u) + minutes() },
        { name: t('protection.honeypot.status.dm'), value: onOff(cfg.dm, u), inline: true },
        { name: t('protection.honeypot.status.exempt'), value: cfg.exemptRoles.map((r) => `<@&${r}>`).join(' ') || t('protection.staffOnly'), inline: true },
      );
    return i.reply({ embeds: [e], flags: MessageFlags.Ephemeral });
  },
};

const automodCmd = {
  data: new SlashCommandBuilder().setName('automod').setDescription('Automatic protection: scam, spam, invites, word filter')
    .setContexts(InteractionContextType.Guild)
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .addSubcommand((s) => s.setName('status').setDescription('Shows all Automod settings'))
    .addSubcommand((s) => s.setName('filter').setDescription('Turn filters on/off')
      .addStringOption((o) => o.setName('filter').setDescription('Which one?').setRequired(true)
        .addChoices(...FILTERS.map((f) => ({ name: filterName(f, 'en'), value: f }))))
      .addBooleanOption((o) => o.setName('enabled').setDescription('on/off').setRequired(true)))
    .addSubcommand((s) => s.setName('compromised-action').setDescription('Punishment for scam links / spam across many channels')
      .addStringOption((o) => o.setName('action').setDescription('Punishment').setRequired(true).addChoices(
        { name: 'Timeout 24 h + delete messages (default)', value: 'timeout' }, ...ACTIONS.filter((a) => a.value !== 'timeout'), { name: 'Delete only', value: 'delete' })))
    .addSubcommand((s) => s.setName('mentions').setDescription('From how many mentions should Automod step in?')
      .addIntegerOption((o) => o.setName('amount').setDescription('3–50').setRequired(true).setMinValue(3).setMaxValue(50)))
    .addSubcommand((s) => s.setName('account-age').setDescription('Kick accounts younger than X days when they join (0 = off)')
      .addIntegerOption((o) => o.setName('days').setDescription('Days').setRequired(true).setMinValue(0).setMaxValue(365)))
    .addSubcommand((s) => s.setName('word').setDescription('Add / remove a word in the word filter')
      .addStringOption((o) => o.setName('word').setDescription('Word').setRequired(true).setMaxLength(60)))
    .addSubcommand((s) => s.setName('exempt-role').setDescription('Exempt a role from Automod / include it again')
      .addRoleOption((o) => o.setName('role').setDescription('Role').setRequired(true)))
    .addSubcommand((s) => s.setName('exempt-channel').setDescription('Exempt a channel from Automod / include it again')
      .addChannelOption((o) => o.setName('channel').setDescription('Channel').setRequired(true)))
    .addSubcommand((s) => s.setName('domain').setDescription('Exempt a domain from the scam filter / check it again')
      .addStringOption((o) => o.setName('domain').setDescription('e.g. myshop.com').setRequired(true))),
  async execute(i) {
    const cfg = store.guild(i.guild.id).automod;
    const sub = i.options.getSubcommand();
    const u = i18n.userLang(i);
    const t = i18n.T(u);

    if (sub === 'filter') {
      const f = i.options.getString('filter', true);
      if (!FILTERS.includes(f)) return fail(i, t('protection.automod.unknownFilter'));
      if (i.options.getBoolean('enabled', true)) {
        const denied = firstProblem(i.member, filterActions(f, cfg), u);
        if (denied) return fail(i, denied);
      }
      cfg[f] = i.options.getBoolean('enabled', true);
      store.save();
      return ok(i, t('protection.automod.filterSet', { filter: filterName(f, u), state: onOff(cfg[f], u) }));
    }
    if (sub === 'compromised-action') {
      const denied = actionProblem(i.member, i.options.getString('action', true), u);
      if (denied) return fail(i, denied);
      cfg.compromisedAction = i.options.getString('action', true);
      store.save();
      return ok(i, t('protection.automod.compromised', { action: actionLabel(cfg.compromisedAction, u) }));
    }
    if (sub === 'mentions' && actionProblem(i.member, 'timeout', u)) return fail(i, actionProblem(i.member, 'timeout', u));
    if (sub === 'mentions') { cfg.massMentionLimit = i.options.getInteger('amount', true); store.save(); return ok(i, t('protection.automod.mentions', { count: cfg.massMentionLimit })); }
    if (sub === 'account-age') {
      const denied = i.options.getInteger('days', true) > 0 ? actionProblem(i.member, 'kick', u) : null;
      if (denied) return fail(i, denied);
      cfg.minAccountAgeDays = i.options.getInteger('days', true);
      store.save();
      return ok(i, cfg.minAccountAgeDays ? t('protection.automod.accountAge', { days: cfg.minAccountAgeDays }) : t('protection.automod.accountAgeOff'));
    }
    if (sub === 'word') {
      const w = i.options.getString('word', true).toLowerCase().trim();
      const full = cfg.badWords.includes(w) ? null : automod.wordProblem(cfg.badWords, w, u);   // Entfernen geht immer
      if (full) return fail(i, full);
      const added = toggle(cfg.badWords, w);
      store.save();
      return ok(i, t(added ? 'protection.automod.wordAdded' : 'protection.automod.wordRemoved', { word: w }));
    }
    if (sub === 'exempt-role') {
      const r = i.options.getRole('role', true);
      const added = toggle(cfg.exemptRoles, r.id);
      store.save();
      return ok(i, t(added ? 'protection.automod.roleExempt' : 'protection.automod.roleNotExempt', { role: r.id }));
    }
    if (sub === 'exempt-channel') {
      const c = i.options.getChannel('channel', true);
      const added = toggle(cfg.exemptChannels, c.id);
      store.save();
      return ok(i, t(added ? 'protection.automod.channelExempt' : 'protection.automod.channelNotExempt', { channel: c.id }));
    }
    if (sub === 'domain') {
      const d = i.options.getString('domain', true).toLowerCase().trim().replace(/^https?:\/\//, '').replace(/^www\./, '').split('/')[0];
      const full = cfg.allowedDomains.includes(d) ? null : automod.domainProblem(cfg.allowedDomains, d, u);   // Entfernen geht immer
      if (full) return fail(i, full);
      const added = toggle(cfg.allowedDomains, d);
      store.save();
      return ok(i, t(added ? 'protection.automod.domainAdded' : 'protection.automod.domainRemoved', { domain: d }));
    }

    const e = embed(COLORS.brand).setTitle(t('protection.automod.status.title'))
      .addFields(
        ...FILTERS.map((f) => ({ name: filterName(f, u), value: onOff(cfg[f], u), inline: true })),
        { name: t('protection.automod.status.compromised'), value: actionLabel(cfg.compromisedAction, u), inline: false },
        { name: t('protection.automod.status.mentions'), value: String(cfg.massMentionLimit), inline: true },
        { name: t('protection.automod.status.accountAge'), value: cfg.minAccountAgeDays ? t('protection.automod.status.days', { days: cfg.minAccountAgeDays }) : t('protection.automod.status.off'), inline: true },
        { name: t('protection.automod.status.words'), value: cfg.badWords.length ? cfg.badWords.map((w) => `||${w}||`).join(', ').slice(0, 1000) : '–' },
        { name: t('protection.automod.status.roles'), value: cfg.exemptRoles.map((r) => `<@&${r}>`).join(' ') || t('protection.staffOnly'), inline: true },
        { name: t('protection.automod.status.channels'), value: cfg.exemptChannels.map((c) => `<#${c}>`).join(' ') || '–', inline: true },
        { name: t('protection.automod.status.domains'), value: cfg.allowedDomains.join(', ').slice(0, 1000) || '–', inline: true },
      );
    return i.reply({ embeds: [e], flags: MessageFlags.Ephemeral });
  },
};

// ---------- /lockdown ----------
const antiraid = require('../modules/antiraid');
const { modlog } = require('../lib/log');
const lockdownCmd = {
  data: new SlashCommandBuilder().setName('lockdown').setDescription('Lock the whole server: nobody but the team can write')
    .setContexts(InteractionContextType.Guild)
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageChannels)
    .addSubcommand((s) => s.setName('on').setDescription('Lock all public text channels')
      .addStringOption((o) => o.setName('reason').setDescription('Reason (shown in the log)').setMaxLength(300)))
    .addSubcommand((s) => s.setName('off').setDescription('Lift the lock (old permissions are restored)'))
    .addSubcommand((s) => s.setName('status').setDescription('Is the server locked?')),
  async execute(i) {
    const sub = i.options.getSubcommand();
    const ld = store.guild(i.guild.id).lockdown;
    const t = i18n.T(i18n.userLang(i));
    const tg = i18n.T(i18n.guildLang(i.guild));
    if (sub === 'status') {
      return ok(i, ld?.active
        ? t('protection.lockdown.status', { since: Math.floor(ld.since / 1000), count: Object.keys(ld.prev ?? {}).length, auto: ld.auto ? t('protection.lockdown.statusAuto') : '' })
        : t('protection.lockdown.notLocked'));
    }
    // Wer sperrt, braucht die Rechte selbst: Kanäle verwalten + Rollen verwalten (Freigaben ändern)
    if (i.user.id !== i.guild.ownerId && !i.member.permissions.has([PermissionFlagsBits.ManageChannels, PermissionFlagsBits.ManageRoles])) {
      return fail(i, t('protection.lockdown.needPerms'));
    }
    await i.deferReply({ flags: MessageFlags.Ephemeral });
    if (sub === 'on') {
      if (ld?.active) return fail(i, t('protection.lockdown.already'));
      const reason = i.options.getString('reason') ?? tg('protection.lockdown.defaultReason');
      const n = await antiraid.lock(i.guild, `${i.user.tag}: ${reason}`);
      if (!n) return fail(i, t('protection.lockdown.noChannels'));
      await modlog(i.guild, { title: tg('protection.lockdown.title'), color: COLORS.danger, moderator: i.user, reason, fields: [[tg('modlog.f.channels'), String(n)]] });
      return ok(i, t('protection.lockdown.done', { count: n }));
    }
    if (!ld?.active) return fail(i, t('protection.lockdown.notLocked'));
    const n = await antiraid.unlock(i.guild, tg('protection.lockdown.liftedAudit', { mod: i.user.tag }));
    await modlog(i.guild, { title: tg('protection.lockdown.liftedTitle'), color: COLORS.ok, moderator: i.user, fields: [[tg('modlog.f.channels'), String(n)]] });
    return ok(i, t('protection.lockdown.lifted', { count: n }));
  },
};

// ---------- /antinuke ----------
const antinuke = require('../features/antinuke');
const quarantineFeature = require('../features/quarantine');
const nativeAutomod = require('../features/nativeautomod');
const { channelProblem, checkHierarchy } = require('../lib/util');
const { permName } = require('../lib/permissions');

const NUKE_ACTIONS = [
  { name: 'Strip all roles (recommended)', value: 'strip' },
  { name: 'Quarantine', value: 'quarantine' },
  { name: 'Ban', value: 'ban' },
  { name: 'Kick', value: 'kick' },
];
const NUKE_TYPES = antinuke.LIMIT_KEYS.map((k) => ({ name: i18n.t('en', `securityCore.antinuke.types.${k}`), value: k }));
const BOT_ADD_MODES = [
  { name: 'Alert only', value: 'alert' },
  { name: 'Kick the new bot', value: 'kick' },
  { name: 'Off', value: 'off' },
];

function antinukeStatus(i, cfg, u) {
  const k = (key, v) => i18n.t(u, `securityCore.antinuke.${key}`, v);
  const missing = antinuke.missingBotPerms(i.guild, cfg);
  const e = embed(COLORS.brand).setTitle(k('status.title'))
    .addFields(
      { name: k('status.status'), value: onOff(cfg.enabled, u), inline: true },
      { name: k('status.action'), value: k(`actions.${cfg.action}`), inline: true },
      { name: k('status.window'), value: k('status.seconds', { seconds: cfg.windowSec }), inline: true },
      { name: k('status.limits'), value: antinuke.LIMIT_KEYS.map((x) => `${k(`types.${x}`)}: **${antinuke.limitOf(cfg, x)}**`).join('\n'), inline: false },
      { name: k('status.botAdd'), value: k(`botAdd.${cfg.botAdd}`), inline: true },
      { name: k('status.alertChannel'), value: cfg.alertChannelId ? `<#${cfg.alertChannelId}>` : k('status.modlog'), inline: true },
      { name: k('status.whitelist'), value: cfg.whitelist.map((id) => `<@${id}>`).join(' ').slice(0, 1000) || k('status.ownerOnly'), inline: false },
    );
  if (missing.length) e.addFields({ name: k('status.missing'), value: missing.map((p) => permName(p, u)).join(', '), inline: false });
  return i.reply({ embeds: [e], flags: MessageFlags.Ephemeral });
}

const antinukeCmd = {
  data: new SlashCommandBuilder().setName('antinuke').setDescription('Stops mass deletions, bans and webhook spam by hacked admins or bots')
    .setContexts(InteractionContextType.Guild)
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .addSubcommand((s) => s.setName('status').setDescription('Shows the anti-nuke settings'))
    .addSubcommand((s) => s.setName('enable').setDescription('Turn anti-nuke on'))
    .addSubcommand((s) => s.setName('disable').setDescription('Turn anti-nuke off (owner or whitelist only)'))
    .addSubcommand((s) => s.setName('action').setDescription('What happens to whoever exceeds a limit?')
      .addStringOption((o) => o.setName('action').setDescription('Action').setRequired(true).addChoices(...NUKE_ACTIONS)))
    .addSubcommand((s) => s.setName('limit').setDescription('How many actions per time window are allowed?')
      .addStringOption((o) => o.setName('type').setDescription('Kind of action').setRequired(true).addChoices(...NUKE_TYPES))
      .addIntegerOption((o) => o.setName('amount').setDescription('1–100').setRequired(true).setMinValue(antinuke.LIMIT_MIN).setMaxValue(antinuke.LIMIT_MAX)))
    .addSubcommand((s) => s.setName('window').setDescription('Time window for the limits')
      .addIntegerOption((o) => o.setName('seconds').setDescription('10–600 (default 60)').setRequired(true).setMinValue(antinuke.WINDOW_MIN).setMaxValue(antinuke.WINDOW_MAX)))
    .addSubcommandGroup((g) => g.setName('whitelist').setDescription('Users anti-nuke never stops (only the owner can change it)')
      .addSubcommand((s) => s.setName('add').setDescription('Add a user or bot')
        .addUserOption((o) => o.setName('user').setDescription('User or bot').setRequired(true)))
      .addSubcommand((s) => s.setName('remove').setDescription('Remove a user or bot')
        .addUserOption((o) => o.setName('user').setDescription('User or bot').setRequired(true)))
      .addSubcommand((s) => s.setName('list').setDescription('Shows the whitelist')))
    .addSubcommand((s) => s.setName('bot-add').setDescription('What happens when someone adds a bot?')
      .addStringOption((o) => o.setName('mode').setDescription('Mode').setRequired(true).addChoices(...BOT_ADD_MODES)))
    .addSubcommand((s) => s.setName('alert-channel').setDescription('Channel for anti-nuke alerts (empty = mod log)')
      .addChannelOption((o) => o.setName('channel').setDescription('Channel').addChannelTypes(ChannelType.GuildText))),
  async execute(i) {
    const u = i18n.userLang(i);
    const k = (key, v) => i18n.t(u, `securityCore.antinuke.${key}`, v);
    const cfg = store.guild(i.guild.id).antinuke;
    const group = i.options.getSubcommandGroup?.(false) ?? null;
    const sub = i.options.getSubcommand();
    if (i.user.id !== i.guild.ownerId && !i.member.permissions.has(PermissionFlagsBits.ManageGuild)) return fail(i, k('cmd.needManageGuild'));
    if (!group && sub === 'status') return antinukeStatus(i, cfg, u);
    if (group === 'whitelist' && sub === 'list') {
      return ok(i, cfg.whitelist.length ? k('cmd.whitelistList', { users: cfg.whitelist.map((id) => `<@${id}>`).join(' ') }) : k('cmd.whitelistEmpty'));
    }

    const after = structuredClone(cfg);
    let msg;
    if (group === 'whitelist') {
      const user = i.options.getUser('user', true);
      if (sub === 'add') {
        if (after.whitelist.includes(user.id)) return fail(i, k('cmd.whitelistAlready', { user: user.id }));
        if (after.whitelist.length >= antinuke.MAX_WHITELIST) return fail(i, k('cmd.whitelistFull', { max: antinuke.MAX_WHITELIST }));
        after.whitelist.push(user.id);
        msg = k('cmd.whitelistAdded', { user: user.id });
      } else {
        if (!after.whitelist.includes(user.id)) return fail(i, k('cmd.whitelistMissing', { user: user.id }));
        after.whitelist = after.whitelist.filter((id) => id !== user.id);
        msg = k('cmd.whitelistRemoved', { user: user.id });
      }
    } else if (sub === 'enable') { after.enabled = true; msg = k('cmd.enabled'); }
    else if (sub === 'disable') { after.enabled = false; msg = k('cmd.disabled'); }
    else if (sub === 'action') { after.action = i.options.getString('action', true); msg = k('cmd.actionSet', { action: k(`actions.${after.action}`) }); }
    else if (sub === 'limit') {
      const type = i.options.getString('type', true);
      if (!antinuke.LIMIT_KEYS.includes(type)) return fail(i, k('cmd.invalid'));
      after.limits = { ...after.limits, [type]: i.options.getInteger('amount', true) };
      msg = k('cmd.limitSet', { type: k(`types.${type}`), count: after.limits[type], seconds: after.windowSec });
    } else if (sub === 'window') { after.windowSec = i.options.getInteger('seconds', true); msg = k('cmd.windowSet', { seconds: after.windowSec }); }
    else if (sub === 'bot-add') { after.botAdd = i.options.getString('mode', true); msg = k('cmd.botAddSet', { mode: k(`botAdd.${after.botAdd}`) }); }
    else if (sub === 'alert-channel') {
      const ch = i.options.getChannel('channel');
      if (ch) {
        const problem = channelProblem(i.member, ch, ['ViewChannel', 'SendMessages'], u);
        if (problem) return fail(i, problem);
      }
      after.alertChannelId = ch?.id ?? null;
      msg = ch ? k('cmd.alertSet', { channel: ch.id }) : k('cmd.alertReset');
    } else return fail(i, k('cmd.invalid'));

    const problem = antinuke.settingsProblem(i.member, i.guild, cfg, after, u);
    if (problem) return fail(i, problem);
    Object.assign(cfg, after);
    store.save();
    const tg = i18n.T(i18n.guildLang(i.guild));
    await modlog(i.guild, { kind: 'antinuke', title: tg('securityCore.antinuke.cmd.changedTitle'), color: COLORS.info, moderator: i.user,
      fields: [[tg('securityCore.antinuke.cmd.changedField'), `/antinuke ${group ? `${group} ` : ''}${sub}`]] });
    const missing = cfg.enabled ? antinuke.missingBotPerms(i.guild, cfg) : [];
    return ok(i, msg + (missing.length ? `\n${k('cmd.missingPerms', { perms: missing.map((p) => permName(p, u)).join(', ') })}` : ''));
  },
};

// ---------- /quarantine ----------
const quarantineCmd = {
  data: new SlashCommandBuilder().setName('quarantine').setDescription('Isolate a member: remove their roles and hide all channels')
    .setContexts(InteractionContextType.Guild)
    .setDefaultMemberPermissions(PermissionFlagsBits.ModerateMembers)
    .addSubcommand((s) => s.setName('add').setDescription('Put a member in quarantine')
      .addUserOption((o) => o.setName('member').setDescription('Who?').setRequired(true))
      .addStringOption((o) => o.setName('reason').setDescription('Reason').setMaxLength(300)))
    .addSubcommand((s) => s.setName('remove').setDescription('Release a member (their roles are given back)')
      .addUserOption((o) => o.setName('member').setDescription('Who?').setRequired(true)))
    .addSubcommand((s) => s.setName('list').setDescription('Shows who is in quarantine')),
  async execute(i) {
    const u = i18n.userLang(i);
    const k = (key, v) => i18n.t(u, `securityCore.quarantine.${key}`, v);
    const sub = i.options.getSubcommand();
    if (!i.member.permissions.has([PermissionFlagsBits.ModerateMembers, PermissionFlagsBits.ManageRoles])) return fail(i, k('cmd.needPerms'));
    if (sub === 'list') {
      const list = quarantineFeature.list(i.guild.id);
      if (!list.length) return ok(i, k('cmd.listEmpty'));
      const lines = list.slice(0, 25).map((r) => `<@${r.userId}> · <t:${Math.floor((r.at ?? 0) / 1000)}:R>${r.reason ? ` · ${String(r.reason).slice(0, 80)}` : ''}`);
      const e = embed(COLORS.brand).setTitle(k('cmd.listTitle', { count: list.length })).setDescription(lines.join('\n').slice(0, 4000));
      return i.reply({ embeds: [e], flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] } });
    }
    const user = i.options.getUser('member', true);
    const member = await i.guild.members.fetch(user.id).catch(() => null);
    if (!member) return fail(i, k('cmd.notMember'));
    const h = checkHierarchy(i.member, member, i.guild.members.me, null, u);
    if (h) return fail(i, h);
    await i.deferReply({ flags: MessageFlags.Ephemeral });
    const gl = i18n.guildLang(i.guild);
    const tg = i18n.T(gl);
    if (sub === 'add') {
      const reason = i.options.getString('reason') ?? null;
      const r = await quarantineFeature.quarantine(member, `${i.user.tag ?? i.user.id}: ${reason ?? tg('securityCore.quarantine.noReason')}`.slice(0, 400), i.member, u);
      if (!r.ok) return fail(i, r.detail);
      await modlog(i.guild, { kind: 'quarantine', case: 'quarantine', title: tg('securityCore.quarantine.cmd.logAdd'), color: COLORS.danger, user, moderator: i.user, reason: reason ?? undefined,
        fields: [[tg('modlog.f.action'), tg('securityCore.quarantine.done', { count: r.removed })]] });
      return ok(i, k('cmd.added', { user: user.id, count: r.removed }));
    }
    const r = await quarantineFeature.release(member, i.member, u);
    if (!r.ok) return fail(i, r.detail);
    await modlog(i.guild, { kind: 'quarantine', case: false, title: tg('securityCore.quarantine.cmd.logRemove'), color: COLORS.ok, user, moderator: i.user,
      fields: [[tg('modlog.f.action'), tg('securityCore.quarantine.released', { count: r.restored, skipped: r.skipped })]] });
    return ok(i, k('cmd.removed', { user: user.id, count: r.restored, skipped: r.skipped }));
  },
};

// ---------- /automod-native ----------
function nativeSummary(r, u) {
  const k = (key, v) => i18n.t(u, `securityCore.native.${key}`, v);
  const name = (x) => k(`rule.${x}`);
  const parts = [];
  if (r.created.length) parts.push(k('sum.created', { rules: r.created.map(name).join(', ') }));
  if (r.updated.length) parts.push(k('sum.updated', { rules: r.updated.map(name).join(', ') }));
  if (r.deleted.length) parts.push(k('sum.deleted', { rules: r.deleted.map(name).join(', ') }));
  if (r.skipped.length) parts.push(k('sum.skipped', { rules: r.skipped.map(name).join(', ') }));
  if (r.errors.length) parts.push(k('sum.errors', { errors: r.errors.join('\n').slice(0, 1500) }));
  return parts.join('\n') || k('sum.nothing');
}

const nativeCmd = {
  data: new SlashCommandBuilder().setName('automod-native').setDescription('Discord\'s built-in AutoMod: blocks messages before anyone sees them')
    .setContexts(InteractionContextType.Guild)
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .addSubcommand((s) => s.setName('sync').setDescription('Turn on and create/update the rules from the settings'))
    .addSubcommand((s) => s.setName('status').setDescription('Shows the settings and the rules'))
    .addSubcommand((s) => s.setName('off').setDescription('Delete the bot\'s AutoMod rules'))
    .addSubcommand((s) => s.setName('keyword').setDescription('Add / remove a blocked word (*word* = also inside other words)')
      .addStringOption((o) => o.setName('word').setDescription('Word or phrase').setRequired(true).setMaxLength(60)))
    .addSubcommand((s) => s.setName('config').setDescription('Spam, mention and invite rules, alert channel')
      .addBooleanOption((o) => o.setName('block_spam').setDescription('Block suspected spam'))
      .addIntegerOption((o) => o.setName('mention_limit').setDescription('Block messages with more mentions (0 = off)').setMinValue(0).setMaxValue(nativeAutomod.LIMITS.mentionMax))
      .addBooleanOption((o) => o.setName('block_invites').setDescription('Block Discord invite links'))
      .addChannelOption((o) => o.setName('alert_channel').setDescription('Channel for alerts').addChannelTypes(ChannelType.GuildText))
      .addBooleanOption((o) => o.setName('no_alerts').setDescription('Turn alerts off'))),
  async execute(i) {
    const u = i18n.userLang(i);
    const k = (key, v) => i18n.t(u, `securityCore.native.${key}`, v);
    const cfg = store.guild(i.guild.id).nativeAutomod;
    const sub = i.options.getSubcommand();
    if (i.user.id !== i.guild.ownerId && !i.member.permissions.has(PermissionFlagsBits.ManageGuild)) return fail(i, k('err.needManageGuild'));
    if (sub === 'status') {
      const st = await nativeAutomod.status(i.guild);
      const state = (x) => (st[x].exists === null ? '?' : st[x].exists ? (st[x].enabled ? k('state.active') : k('state.paused')) : k('state.none'));
      const e = embed(COLORS.brand).setTitle(k('status.title'))
        .addFields(
          { name: k('status.status'), value: onOff(cfg.enabled, u), inline: true },
          { name: k('status.keywords'), value: String(cfg.keywords.length), inline: true },
          { name: k('status.mentions'), value: cfg.mentionLimit ? String(cfg.mentionLimit) : k('state.off'), inline: true },
          { name: k('status.spam'), value: onOff(cfg.blockSpam, u), inline: true },
          { name: k('status.invites'), value: onOff(cfg.blockInvites, u), inline: true },
          { name: k('status.alerts'), value: cfg.alertChannelId ? `<#${cfg.alertChannelId}>` : k('state.off'), inline: true },
          { name: k('status.rules'), value: nativeAutomod.RULE_KEYS.map((x) => `${k(`rule.${x}`)}: ${state(x)}`).join('\n'), inline: false },
          { name: k('status.words'), value: cfg.keywords.length ? cfg.keywords.map((w) => `||${w}||`).join(', ').slice(0, 1000) : '–', inline: false },
        );
      return i.reply({ embeds: [e], flags: MessageFlags.Ephemeral });
    }
    if (sub === 'keyword') {
      const w = i.options.getString('word', true).trim().toLowerCase();
      if (cfg.keywords.includes(w)) {
        cfg.keywords = cfg.keywords.filter((x) => x !== w);
        store.save();
        return ok(i, k('cmd.keywordRemoved', { word: w }));
      }
      const problem = nativeAutomod.keywordProblem(cfg.keywords, w, u);
      if (problem) return fail(i, problem);
      cfg.keywords.push(w);
      store.save();
      return ok(i, k('cmd.keywordAdded', { word: w }));
    }
    if (sub === 'config') {
      const ch = i.options.getChannel('alert_channel');
      if (ch) {
        const problem = channelProblem(i.member, ch, ['ViewChannel', 'SendMessages'], u);
        if (problem) return fail(i, problem);
      }
      const spam = i.options.getBoolean('block_spam');
      const mentions = i.options.getInteger('mention_limit');
      const invites = i.options.getBoolean('block_invites');
      if (spam !== null) cfg.blockSpam = spam;
      if (mentions !== null) cfg.mentionLimit = mentions;
      if (invites !== null) cfg.blockInvites = invites;
      if (ch) cfg.alertChannelId = ch.id;
      if (i.options.getBoolean('no_alerts')) cfg.alertChannelId = null;
      store.save();
      return ok(i, k('cmd.configSaved'));
    }
    await i.deferReply({ flags: MessageFlags.Ephemeral });
    if (sub === 'off') {
      const r = await nativeAutomod.off(i.guild, u);
      if (r.error) return fail(i, r.error);
      return r.ok ? ok(i, k('cmd.off', { count: r.deleted })) : fail(i, k('sum.errors', { errors: r.errors.join('\n').slice(0, 1500) }));
    }
    const was = cfg.enabled;
    cfg.enabled = true;
    const r = await nativeAutomod.sync(i.guild, u);
    if (r.error) { cfg.enabled = was; store.save(); return fail(i, r.error); }
    return r.ok ? ok(i, nativeSummary(r, u)) : fail(i, nativeSummary(r, u));
  },
};

module.exports = [honeypotCmd, automodCmd, lockdownCmd, antinukeCmd, quarantineCmd, nativeCmd];
