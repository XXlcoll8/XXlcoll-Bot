// Server-Management: /setup, /role-panel, /verification, /ticket, /giveaway, /announce, /say
// Texte: src/locales/<sprache>/server.json (Namensraum „server“), deutsche Befehlsnamen dort unter „commands“.
const {
  SlashCommandBuilder, PermissionFlagsBits, InteractionContextType, ChannelType, MessageFlags,
  ActionRowBuilder, ButtonBuilder, ButtonStyle, ModalBuilder, TextInputBuilder, TextInputStyle,
} = require('discord.js');
const store = require('../lib/store');
const i18n = require('../lib/i18n');
const guildprefs = require('../lib/guildprefs');
const welcome = require('../modules/welcome');
const welcomecard = require('../lib/welcomecard');
const tickets = require('../modules/tickets');
const giveaways = require('../modules/giveaways');
const rolepolicy = require('../lib/rolepolicy');
const { embed, COLORS, ok, fail, parseDuration, formatDuration, ts, channelProblem, cooldownMap, errInfo } = require('../lib/util');
const { AttachmentBuilder } = require('discord.js');

const previewCooldown = cooldownMap(60000);
const PREVIEW_GAP_MS = 8000;
const THEME_CHOICES = [{ name: 'Aurora', value: 'aurora' }, { name: 'Midnight', value: 'midnight' }, { name: 'Minimal', value: 'minimal' }, { name: 'Neon', value: 'neon' }];

const P = PermissionFlagsBits;
const TEXT = [ChannelType.GuildText, ChannelType.GuildAnnouncement];

// Kanal aus einer Option (oder der aktuelle): Der Aufrufer muss DORT selbst schreiben dürfen und das Recht des Befehls
// haben. Discord prüft die Befehls-Berechtigung nur in dem Kanal, in dem der Befehl eingegeben wird.
const postProblem = (i, channel, ...perms) => channelProblem(i.member, channel, ['ViewChannel', 'SendMessages', ...perms], i18n.userLang(i));
const ch = (o, req = true) => o.setName('channel').setDescription('Channel').setRequired(req).addChannelTypes(...TEXT);

// ---------- /setup ----------
const setup = {
  data: new SlashCommandBuilder().setName('setup').setDescription('Basic settings: logs, welcome, auto roles')
    .setContexts(InteractionContextType.Guild)
    .setDefaultMemberPermissions(P.ManageGuild)
    .addSubcommand((s) => s.setName('log').setDescription('Channel for the moderation log').addChannelOption((o) => ch(o)))
    .addSubcommand((s) => s.setName('message-log').setDescription('Channel for deleted/edited messages').addChannelOption((o) => ch(o)))
    .addSubcommand((s) => s.setName('welcome').setDescription('Greet new members').addChannelOption((o) => ch(o))
      .addStringOption((o) => o.setName('text').setDescription('Placeholders: {user} {name} {server} {count}').setMaxLength(1500)))
    .addSubcommand((s) => s.setName('welcome-card').setDescription('Welcome as a card with avatar and image')
      .addBooleanOption((o) => o.setName('enabled').setDescription('Show the welcome as a card?').setRequired(true))
      .addStringOption((o) => o.setName('title').setDescription('Title, placeholders: {user} {name} {server} {count} ("-" = default)').setMaxLength(256))
      .addStringOption((o) => o.setName('image_url').setDescription('Embed mode: image (https link, "-" = server banner)').setMaxLength(welcome.MAX_IMAGE_URL))
      .addStringOption((o) => o.setName('mode').setDescription('Generated image or classic embed').addChoices({ name: 'Image', value: 'image' }, { name: 'Embed', value: 'embed' }))
      .addStringOption((o) => o.setName('theme').setDescription('Image design').addChoices(...THEME_CHOICES))
      .addStringOption((o) => o.setName('background').setDescription('Image background: https link, "banner" = server banner, "-" = theme').setMaxLength(welcomecard.MAX_URL))
      .addStringOption((o) => o.setName('accent').setDescription('Accent color like #5865f2 ("-" = server color)').setMaxLength(7))
      .addStringOption((o) => o.setName('headline').setDescription('Headline, placeholders: {name} {server} {count} ("-" = default)').setMaxLength(welcomecard.MAX_HEADLINE))
      .addStringOption((o) => o.setName('subtitle').setDescription('Subtitle, placeholders: {name} {server} {count} ("-" = default)').setMaxLength(welcomecard.MAX_SUBTITLE))
      .addIntegerOption((o) => o.setName('overlay').setDescription('Darken the background image (0–80 %)').setMinValue(0).setMaxValue(80))
      .addBooleanOption((o) => o.setName('leave').setDescription('Also post a card when someone leaves?')))
    .addSubcommand((s) => s.setName('welcome-preview').setDescription('Shows you the welcome card privately')
      .addStringOption((o) => o.setName('kind').setDescription('Which card?').addChoices({ name: 'Welcome', value: 'welcome' }, { name: 'Goodbye', value: 'leave' })))
    .addSubcommand((s) => s.setName('goodbye').setDescription('Message when someone leaves').addChannelOption((o) => ch(o))
      .addStringOption((o) => o.setName('text').setDescription('Placeholders: {user} {name} {server} {count}').setMaxLength(1500)))
    .addSubcommand((s) => s.setName('autorole').setDescription('Role new members get automatically (again = remove)')
      .addRoleOption((o) => o.setName('role').setDescription('Role').setRequired(true)))
    .addSubcommand((s) => s.setName('off').setDescription('Turn a feature off')
      .addStringOption((o) => o.setName('feature').setDescription('Which one?').setRequired(true).addChoices(
        { name: 'Moderation log', value: 'log' }, { name: 'Message log', value: 'msglog' },
        { name: 'Welcome', value: 'welcome' }, { name: 'Goodbye', value: 'leave' })))
    .addSubcommand((s) => s.setName('overview').setDescription('Shows all settings of this server')),
  async execute(i) {
    const lang = i18n.userLang(i);
    const tt = i18n.T(lang);
    const cfg = store.guild(i.guild.id);
    const sub = i.options.getSubcommand();
    const channel = ['log', 'message-log', 'welcome', 'goodbye'].includes(sub) ? i.options.getChannel('channel', true) : null;
    if (channel && !channel.permissionsFor(i.guild.members.me)?.has(['ViewChannel', 'SendMessages', 'EmbedLinks'])) {
      return fail(i, tt('server.setup.botMissing', { channel: channel.id }));
    }
    // Dieselben Regeln wie im Dashboard (policyErrors): „Server verwalten“ allein reicht nicht für Logs –
    // die zeigen Inhalte aus Kanälen, die der Aufrufer vielleicht nicht sehen darf.
    if (channel) {
      const denied = postProblem(i, channel);
      if (denied) return fail(i, denied);
    }
    const LOG_PERM = { log: ['ViewAuditLog', 'server.setup.permAuditLog'], 'message-log': ['Administrator', 'server.setup.permAdmin'] }[sub];
    if (LOG_PERM && i.user.id !== i.guild.ownerId && !i.member.permissions.has(P[LOG_PERM[0]])) {
      return fail(i, tt('server.setup.needPerm', { perm: tt(LOG_PERM[1]) }));
    }
    switch (sub) {
      case 'log': cfg.logChannel = channel.id; break;
      case 'message-log': cfg.messageLogChannel = channel.id; break;
      case 'welcome':
        cfg.welcome.channelId = channel.id;
        cfg.welcome.message = i.options.getString('text')?.replaceAll('\\n', '\n') ?? cfg.welcome.message;
        break;
      case 'goodbye':
        cfg.welcome.leaveChannelId = channel.id;
        cfg.welcome.leaveMessage = i.options.getString('text')?.replaceAll('\\n', '\n') ?? cfg.welcome.leaveMessage;
        break;
      case 'welcome-card': {
        const card = cfg.welcome.card;
        const title = i.options.getString('title')?.trim();
        const image = i.options.getString('image_url')?.trim();
        // Bild: nur https-Adressen (Discord lädt sie selbst über seinen Proxy); „-“ = zurück zum Server-Banner
        let imageUrl = card.imageUrl;
        if (image === '-') imageUrl = null;
        else if (image) {
          imageUrl = welcome.cardImageUrl(image);
          if (!imageUrl) return fail(i, tt('server.setup.cardBadUrl', { max: welcome.MAX_IMAGE_URL }));
        }
        // Bild-Karte: alles erst prüfen, dann speichern (kein halb übernommener Stand)
        const bgRaw = i.options.getString('background')?.trim();
        const background = bgRaw === undefined ? card.background : welcomecard.cleanBackground(bgRaw.toLowerCase() === 'banner' ? 'banner' : bgRaw);
        if (background === undefined) return fail(i, tt('server.setup.cardBadBackground', { max: welcomecard.MAX_URL }));
        const accentRaw = i.options.getString('accent')?.trim();
        let accent = card.accent;
        if (accentRaw === '-') accent = null;
        else if (accentRaw) {
          if (!/^#?[0-9a-f]{6}$/i.test(accentRaw)) return fail(i, tt('server.setup.cardBadAccent'));
          accent = parseInt(accentRaw.replace('#', ''), 16);
        }
        const textOpt = (name, max, cur) => {
          const v = i.options.getString(name)?.replace(/[\r\n]+/g, ' ').trim();
          return v === '-' ? null : v ? v.slice(0, max) : cur;
        };
        card.enabled = i.options.getBoolean('enabled', true);
        if (title === '-') card.title = null;
        else if (title) card.title = title.slice(0, 256);
        card.imageUrl = imageUrl;
        card.mode = i.options.getString('mode') ?? card.mode ?? 'image';
        card.theme = i.options.getString('theme') ?? card.theme ?? 'aurora';
        card.background = background;
        card.accent = accent;
        card.headline = textOpt('headline', welcomecard.MAX_HEADLINE, card.headline);
        card.subtitle = textOpt('subtitle', welcomecard.MAX_SUBTITLE, card.subtitle);
        card.overlay = i.options.getInteger('overlay') ?? card.overlay ?? 40;
        card.leave = i.options.getBoolean('leave') ?? Boolean(card.leave);
        store.save();
        if (!card.enabled) return ok(i, tt('server.setup.cardOff'));
        const noChannel = cfg.welcome.channelId ? '' : ` ${tt('server.setup.cardNoChannel')}`;
        if (card.mode === 'image') {
          return ok(i, tt('server.setup.cardOnImage', {
            theme: card.theme,
            background: tt(card.background === 'banner' ? 'server.setup.cardBanner' : card.background ? 'server.setup.cardCustom' : 'server.setup.cardThemeBg'),
            leave: tt(card.leave ? 'server.setup.cardLeaveOn' : 'server.setup.cardLeaveOff'),
          }) + noChannel);
        }
        return ok(i, tt('server.setup.cardOn', {
          title: card.title ? tt('server.setup.cardCustom') : tt('server.setup.cardDefault'),
          image: card.imageUrl ? tt('server.setup.cardCustom') : tt('server.setup.cardBanner'),
        }) + noChannel);
      }
      case 'welcome-preview': {
        const wait = previewCooldown.left(i.user.id, PREVIEW_GAP_MS);
        if (wait) return fail(i, tt('server.setup.previewWait', { seconds: Math.ceil(wait / 1000) }));
        previewCooldown.mark(i.user.id);
        const kind = i.options.getString('kind') ?? 'welcome';
        await i.deferReply({ flags: MessageFlags.Ephemeral });
        const card = cfg.welcome.card;
        try {
          // Die Karte selbst ist öffentlich → Server-Sprache, wie sie später im Kanal erscheint
          const buf = await welcome.renderCard(i.member, kind, i18n.guildLang(i.guild), card, { strict: true });
          const note = card.enabled && card.mode === 'image' ? '' : `\n${tt('server.setup.previewInactive')}`;
          return i.editReply({ content: tt(kind === 'leave' ? 'server.setup.previewLeave' : 'server.setup.previewWelcome') + note, files: [new AttachmentBuilder(buf, { name: 'preview.png' })] });
        } catch (err) {
          console.warn('[setup] Vorschau der Begrüßungskarte fehlgeschlagen:', errInfo(err));
          return i.editReply({ content: tt('server.setup.previewFailed') });
        }
      }
      case 'autorole': {
        const role = i.options.getRole('role', true);
        const idx = cfg.welcome.autoroles.indexOf(role.id);
        // Neu eintragen nur harmlose Rollen unterhalb der eigenen (und nur mit „Rollen verwalten“); Entfernen geht immer.
        const problem = idx === -1 ? rolepolicy.grantProblem(role, i.member, lang) : null;
        if (problem) return fail(i, `${problem}.`);
        if (idx === -1) cfg.welcome.autoroles.push(role.id); else cfg.welcome.autoroles.splice(idx, 1);
        store.save();
        return ok(i, tt(idx === -1 ? 'server.setup.autoroleAdded' : 'server.setup.autoroleRemoved', { role: role.id }));
      }
      case 'off': {
        const f = i.options.getString('feature', true);
        if (f === 'log') cfg.logChannel = null;
        if (f === 'msglog') cfg.messageLogChannel = null;
        if (f === 'welcome') cfg.welcome.channelId = null;
        if (f === 'leave') cfg.welcome.leaveChannelId = null;
        store.save();
        return ok(i, tt('server.setup.turnedOff'));
      }
      case 'overview': {
        const off = tt('server.overview.off');
        const c = (id) => (id ? `<#${id}>` : off);
        const roles = (ids) => ids.map((r) => `<@&${r}>`).join(' ') || '–';
        const e = embed(COLORS.brand).setTitle(tt('server.overview.title', { server: i.guild.name })).addFields(
          { name: tt('server.overview.modLog'), value: c(cfg.logChannel), inline: true },
          { name: tt('server.overview.messageLog'), value: c(cfg.messageLogChannel), inline: true },
          { name: 'Honeypot', value: cfg.honeypot.enabled ? `${c(cfg.honeypot.channelId)} · ${cfg.honeypot.action}` : off, inline: true },
          { name: tt('server.overview.welcome'), value: c(cfg.welcome.channelId) + (cfg.welcome.card?.enabled ? ` · ${tt('server.overview.welcomeCard')}` : ''), inline: true },
          { name: tt('server.overview.goodbye'), value: c(cfg.welcome.leaveChannelId), inline: true },
          { name: tt('server.overview.autoroles'), value: roles(cfg.welcome.autoroles), inline: true },
          { name: tt('server.overview.freeFeed'), value: c(cfg.deals.freeChannelId), inline: true },
          { name: tt('server.overview.dealsFeed'), value: c(cfg.deals.dealsChannelId), inline: true },
          { name: 'Automod', value: cfg.automod.enabled ? tt('server.overview.on') : off, inline: true },
          { name: 'Tickets', value: tt('server.overview.tickets', { category: cfg.tickets.categoryId ? `<#${cfg.tickets.categoryId}>` : '–', roles: roles(cfg.tickets.supportRoles) }) },
        ).setFooter({ text: tt('server.overview.footer') });
        return i.reply({ embeds: [e], flags: MessageFlags.Ephemeral });
      }
    }
    store.save();
    return ok(i, tt('server.setup.saved', { what: tt(`server.setup.what.${sub}`), channel: channel.id }));
  },
};

// ---------- /role-panel ----------
const rolePanelData = new SlashCommandBuilder().setName('role-panel').setDescription('Panel with buttons members use to give themselves roles')
  .setContexts(InteractionContextType.Guild)
  .setDefaultMemberPermissions(P.ManageRoles)
  .addChannelOption((o) => ch(o))
  .addStringOption((o) => o.setName('title').setDescription('Heading').setRequired(true).setMaxLength(200))
  .addRoleOption((o) => o.setName('role1').setDescription('Role').setRequired(true));
for (let n = 2; n <= 10; n++) rolePanelData.addRoleOption((o) => o.setName(`role${n}`).setDescription('Another role'));
rolePanelData.addStringOption((o) => o.setName('description').setDescription('Text above the buttons').setMaxLength(1500));

const rolePanel = {
  data: rolePanelData,
  async execute(i) {
    const lang = i18n.userLang(i);
    const channel = i.options.getChannel('channel', true);
    const denied = postProblem(i, channel);
    if (denied) return fail(i, denied);
    const roles = [];
    for (let n = 1; n <= 10; n++) { const r = i.options.getRole(`role${n}`); if (r && !roles.some((x) => x.id === r.id)) roles.push(r); }
    // Jede Rolle im Panel kann sich später jedes Mitglied selbst geben → nur harmlose Rollen unterhalb der eigenen.
    const problems = [...new Set(roles.map((r) => rolepolicy.grantProblem(r, i.member, lang)).filter(Boolean))];
    if (problems.length) return fail(i, `${i18n.t(lang, 'server.rolePanel.badRoles')}\n${problems.map((p) => `• ${p}.`).join('\n')}`);
    const rows = [];
    for (let k = 0; k < roles.length; k += 5) {
      rows.push(new ActionRowBuilder().addComponents(roles.slice(k, k + 5).map((r) =>
        new ButtonBuilder().setCustomId(`role:${r.id}`).setStyle(ButtonStyle.Secondary).setLabel(r.name.slice(0, 80)))));
    }
    const desc = i.options.getString('description')?.replaceAll('\\n', '\n')
      ?? `${i18n.t(i18n.guildLang(i.guild), 'server.rolePanel.defaultText')}\n\n${roles.map((r) => `• <@&${r.id}>`).join('\n')}`;
    const panel = embed(guildprefs.postColor(i.guild, COLORS.brand)).setTitle(i.options.getString('title', true)).setDescription(desc);
    await channel.send({ embeds: [guildprefs.applyFooter(panel, i.guild)], components: rows, allowedMentions: { parse: [] } });
    return ok(i, i18n.t(lang, 'server.rolePanel.created', { channel: channel.id }));
  },
};

// ---------- /verification ----------
const verification = {
  data: new SlashCommandBuilder().setName('verification').setDescription('Verification button: members get a role after clicking')
    .setContexts(InteractionContextType.Guild)
    .setDefaultMemberPermissions(P.ManageRoles)
    .addChannelOption((o) => ch(o))
    .addRoleOption((o) => o.setName('role').setDescription('Role after verification').setRequired(true))
    .addStringOption((o) => o.setName('text').setDescription('Text in the panel').setMaxLength(1500)),
  async execute(i) {
    const lang = i18n.userLang(i);
    const pub = i18n.T(i18n.guildLang(i.guild));
    const channel = i.options.getChannel('channel', true);
    const role = i.options.getRole('role', true);
    const denied = postProblem(i, channel);
    if (denied) return fail(i, denied);
    const problem = rolepolicy.grantProblem(role, i.member, lang);
    if (problem) return fail(i, `${problem}.`);
    store.guild(i.guild.id).verify.roleId = role.id;
    store.save();
    await channel.send({
      embeds: [guildprefs.applyFooter(embed(guildprefs.postColor(i.guild, COLORS.ok)).setTitle(pub('server.verification.title')).setDescription(i.options.getString('text')?.replaceAll('\\n', '\n') ?? pub('server.verification.defaultText')), i.guild)],
      components: [new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId(`verify:${role.id}`).setStyle(ButtonStyle.Success).setLabel(pub('server.verification.button')).setEmoji('✅'))],
    });
    return ok(i, i18n.t(lang, 'server.verification.created', { channel: channel.id, role: role.id }));
  },
};

// ---------- /ticket ----------
const ticket = {
  data: new SlashCommandBuilder().setName('ticket').setDescription('Support ticket system')
    .setContexts(InteractionContextType.Guild)
    .addSubcommand((s) => s.setName('panel').setDescription('Post the ticket panel (admin)').addChannelOption((o) => ch(o))
      .addStringOption((o) => o.setName('title').setDescription('Heading').setMaxLength(200))
      .addStringOption((o) => o.setName('text').setDescription('Description').setMaxLength(1500)))
    .addSubcommand((s) => s.setName('category').setDescription('Category for new tickets (admin)')
      .addChannelOption((o) => o.setName('category').setDescription('Category').setRequired(true).addChannelTypes(ChannelType.GuildCategory)))
    .addSubcommand((s) => s.setName('support-role').setDescription('Role that sees tickets (admin, again = remove)')
      .addRoleOption((o) => o.setName('role').setDescription('Role').setRequired(true)))
    .addSubcommand((s) => s.setName('add').setDescription('Add a member to this ticket')
      .addUserOption((o) => o.setName('member').setDescription('Who?').setRequired(true)))
    .addSubcommand((s) => s.setName('close').setDescription('Close this ticket')),
  async execute(i) {
    const tt = i18n.T(i18n.userLang(i));
    const cfg = store.guild(i.guild.id).tickets;
    const sub = i.options.getSubcommand();
    const isAdmin = i.member.permissions.has(P.ManageGuild);
    if (['panel', 'category', 'support-role'].includes(sub) && !isAdmin) return fail(i, tt('server.ticket.needManageGuild'));

    if (sub === 'panel') {
      const channel = i.options.getChannel('channel', true);
      const denied = postProblem(i, channel);
      if (denied) return fail(i, denied);
      const glang = i18n.guildLang(i.guild);
      await channel.send(tickets.panelPayload(
        i.options.getString('title') ?? i18n.t(glang, 'tickets.panelTitle'),
        i.options.getString('text')?.replaceAll('\\n', '\n') ?? i18n.t(glang, 'tickets.panelText'),
        glang,
        i.guild,
      ));
      return ok(i, tt('server.ticket.panelPosted', { channel: channel.id }));
    }
    if (sub === 'category') { cfg.categoryId = i.options.getChannel('category', true).id; store.save(); return ok(i, tt('server.ticket.categorySaved')); }
    if (sub === 'support-role') {
      const r = i.options.getRole('role', true);
      const idx = cfg.supportRoles.indexOf(r.id);
      // @everyone als Support-Rolle würde jedes Ticket für alle öffnen; Rollen von Apps/Integrationen gehören keinem Team.
      if (idx === -1 && (r.id === i.guild.id || r.managed)) return fail(i, tt('server.ticket.supportRoleInvalid'));
      // Support-Rollen lesen alle Tickets mit: wie im Dashboard „Rollen verwalten“ + Rolle unter der eigenen höchsten
      if (idx === -1 && i.user.id !== i.guild.ownerId) {
        if (!i.member.permissions.has(P.ManageRoles)) return fail(i, tt('server.ticket.supportRoleNeedsManageRoles'));
        if (r.position >= i.member.roles.highest.position) return fail(i, tt('server.ticket.supportRoleTooHigh', { role: r.id }));
      }
      if (idx === -1) cfg.supportRoles.push(r.id); else cfg.supportRoles.splice(idx, 1);
      store.save();
      return ok(i, tt(idx === -1 ? 'server.ticket.supportRoleAdded' : 'server.ticket.supportRoleRemoved', { role: r.id }));
    }
    if (sub === 'add') {
      const ownerId = tickets.ticketOwner(cfg, i.channelId);
      if (!ownerId) return fail(i, tt('server.ticket.notOpenTicket'));
      if (i.user.id !== ownerId && !tickets.isSupport(i.member, cfg)) return fail(i, tt('server.ticket.addNotAllowed'));
      const u = i.options.getUser('member', true);
      await i.channel.permissionOverwrites.edit(u.id, { ViewChannel: true, SendMessages: true, ReadMessageHistory: true });
      return ok(i, tt('server.ticket.added', { user: u.id }));
    }
    return tickets.close(i);
  },
};

// ---------- /giveaway ----------
const giveaway = {
  data: new SlashCommandBuilder().setName('giveaway').setDescription('Giveaways (e.g. game keys)')
    .setContexts(InteractionContextType.Guild)
    .setDefaultMemberPermissions(P.ManageGuild)
    .addSubcommand((s) => s.setName('start').setDescription('Start a new giveaway')
      .addStringOption((o) => o.setName('prize').setDescription('What can be won?').setRequired(true).setMaxLength(200))
      .addStringOption((o) => o.setName('duration').setDescription('e.g. 30m, 1d, 2d12h').setRequired(true))
      .addIntegerOption((o) => o.setName('winners').setDescription('Number of winners (default 1)').setMinValue(1).setMaxValue(20))
      .addChannelOption((o) => ch(o, false))
      .addStringOption((o) => o.setName('description').setDescription('Additional text').setMaxLength(1000))
      .addRoleOption((o) => o.setName('role').setDescription('Only members with this role can enter'))
      .addIntegerOption((o) => o.setName('min_level').setDescription('Entry only from this level').setMinValue(1).setMaxValue(500))
      .addIntegerOption((o) => o.setName('min_days').setDescription('Entry only after this many days on the server').setMinValue(1).setMaxValue(3650))
      .addRoleOption((o) => o.setName('bonus_role').setDescription('This role gets extra entries'))
      .addIntegerOption((o) => o.setName('bonus_entries').setDescription('Entries for the bonus role (default 2)').setMinValue(2).setMaxValue(10))
      .addStringOption((o) => o.setName('keys').setDescription('Keys for the winners (separated by comma/space), only winners can see them').setMaxLength(2000)))
    .addSubcommand((s) => s.setName('end').setDescription('End a giveaway now')
      .addStringOption((o) => o.setName('message_id').setDescription('ID of the giveaway message').setRequired(true)))
    .addSubcommand((s) => s.setName('reroll').setDescription('Draw new winners')
      .addStringOption((o) => o.setName('message_id').setDescription('ID of the giveaway message').setRequired(true))
      .addIntegerOption((o) => o.setName('count').setDescription('How many to draw again? (default 1)').setMinValue(1).setMaxValue(20)))
    .addSubcommand((s) => s.setName('list').setDescription('Running giveaways')),
  async execute(i) {
    const lang = i18n.userLang(i);
    const tt = i18n.T(lang);
    const sub = i.options.getSubcommand();
    if (sub === 'start') {
      const ms = parseDuration(i.options.getString('duration', true));
      if (!ms || ms < 60000 || ms > 60 * 86400000) return fail(i, tt('server.giveaway.badDuration'));
      const channel = i.options.getChannel('channel') ?? i.channel;
      const denied = postProblem(i, channel, 'ManageGuild');
      if (denied) return fail(i, denied);
      const role = i.options.getRole('role');
      const bonusRole = i.options.getRole('bonus_role');
      if ([role, bonusRole].some((r) => r?.id === i.guild.id)) return fail(i, tt('server.giveaway.everyoneRole'));
      const minLevel = i.options.getInteger('min_level');
      if (minLevel && !store.guild(i.guild.id).leveling.enabled) return fail(i, tt('server.giveaway.levelingOff'));
      let keys = [];
      try { keys = giveaways.parseKeys(i.options.getString('keys'), lang); } catch (err) { return fail(i, err.message); }
      const winners = i.options.getInteger('winners') ?? 1;
      const msg = await giveaways.start(channel, {
        prize: i.options.getString('prize', true),
        description: i.options.getString('description')?.replaceAll('\\n', '\n'),
        durationMs: ms,
        winners,
        hostId: i.user.id,
        requirements: { roleId: role?.id ?? null, minLevel: minLevel ?? null, minDays: i.options.getInteger('min_days') ?? null },
        bonus: bonusRole ? { roleId: bonusRole.id, entries: i.options.getInteger('bonus_entries') ?? 2 } : null,
        keys,
      });
      const keyNote = keys.length
        ? ` ${tt('server.giveaway.keysStored', { count: keys.length })}${keys.length < winners ? tt('server.giveaway.fewerKeys', { winners }) : ''}.`
        : '';
      return ok(i, tt('server.giveaway.started', { url: msg.url, duration: formatDuration(ms, lang) }) + keyNote);
    }
    if (sub === 'end' || sub === 'reroll') {
      // Die ID tippt der Nutzer frei ein: nur echte Nachrichten-IDs und nur Gewinnspiele DIESES Servers.
      const id = i.options.getString('message_id', true).trim();
      if (!giveaways.find(id, i.guild.id)) return fail(i, tt('server.giveaway.notFound'));
      if (sub === 'end') {
        const gw = await giveaways.end(i.client, id);
        return gw ? ok(i, tt('server.giveaway.ended')) : fail(i, tt('server.giveaway.noRunning'));
      }
      const fresh = await giveaways.reroll(i.client, id, i.options.getInteger('count') ?? 1);
      if (fresh == null) return fail(i, tt('server.giveaway.noEnded'));
      return fresh.length ? ok(i, tt('server.giveaway.rerolled', { users: fresh.map((u) => `<@${u}>`).join(', ') })) : fail(i, tt('server.giveaway.noneLeft'));
    }
    const running = Object.entries(store.giveaways).filter(([, g]) => g.guildId === i.guild.id && !g.ended);
    const e = embed(COLORS.brand).setTitle(tt('server.giveaway.listTitle'))
      .setDescription(running.map(([id, g]) => tt('server.giveaway.listLine', { prize: g.prize, channel: g.channelId, ends: ts(g.endsAt), count: g.entrants.length, id })).join('\n') || tt('server.giveaway.listEmpty'));
    return i.reply({ embeds: [e], flags: MessageFlags.Ephemeral });
  },
};

// ---------- /announce (Modal für mehrzeiligen Text) ----------
// Bild aus dem Befehl bis zum Absenden des Fensters merken. Wird das Fenster abgebrochen, verfällt der Eintrag.
const pendingImages = new Map();   // `${userId}:${kanalId}:${rollenId}` → { url, at }
const PENDING_MS = 15 * 60000;
function prunePending(now = Date.now()) {
  for (const [k, v] of pendingImages) if (now - v.at > PENDING_MS) pendingImages.delete(k);
}

/**
 * Darf das Mitglied diese Ankündigung so posten? Geprüft wird beim Befehl UND beim Absenden des Fensters: Dessen
 * custom_id (Kanal + Rolle) lässt sich fälschen, und Rechte können sich in der Zwischenzeit ändern. Fehlertext oder null.
 */
function announceProblem(i, channel, roleId) {
  const lang = i18n.userLang(i);
  if (!channel || channel.guildId !== i.guild.id || !TEXT.includes(channel.type)) return i18n.t(lang, 'core.channelNotFound');
  const denied = postProblem(i, channel, 'ManageMessages');
  if (denied) return denied;
  if (!roleId) return null;
  if (roleId === i.guild.id) {
    return channel.permissionsFor(i.member)?.has(P.MentionEveryone) ? null : i18n.t(lang, 'server.announce.needEveryone', { channel: channel.id });
  }
  const problem = rolepolicy.pingProblem(i.guild.roles.cache.get(roleId), i.member, channel, lang);
  return problem ? `${problem}.` : null;
}

const announce = {
  data: new SlashCommandBuilder().setName('announce').setDescription('Post a nice announcement embed (text in a pop-up window)')
    .setContexts(InteractionContextType.Guild)
    .setDefaultMemberPermissions(P.ManageMessages)
    .addChannelOption((o) => ch(o))
    .addRoleOption((o) => o.setName('ping').setDescription('Mention a role (e.g. @everyone)'))
    .addAttachmentOption((o) => o.setName('image').setDescription('Image in the embed')),
  async execute(i) {
    const tt = i18n.T(i18n.userLang(i));
    const channel = i.options.getChannel('channel', true);
    const role = i.options.getRole('ping');
    const problem = announceProblem(i, channel, role?.id);
    if (problem) return fail(i, problem);
    const img = i.options.getAttachment('image');
    const key = `${channel.id}:${role?.id ?? ''}`;
    prunePending();
    if (img?.url) pendingImages.set(`${i.user.id}:${key}`, { url: img.url, at: Date.now() });
    else pendingImages.delete(`${i.user.id}:${key}`);
    // customIds der Felder (titel/text/farbe) bleiben unverändert
    const modal = new ModalBuilder().setCustomId(`announce:${key}`).setTitle(tt('server.announce.modalTitle')).addComponents(
      new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('titel').setLabel(tt('server.announce.fieldTitle')).setStyle(TextInputStyle.Short).setMaxLength(256).setRequired(true)),
      new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('text').setLabel(tt('server.announce.fieldText')).setStyle(TextInputStyle.Paragraph).setMaxLength(4000).setRequired(true)),
      new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('farbe').setLabel(tt('server.announce.fieldColor')).setStyle(TextInputStyle.Short).setPlaceholder('#8b5cf6').setRequired(false).setMaxLength(7)),
    );
    return i.showModal(modal);
  },
  async modal(i, key) {
    const [channelId, roleId] = key.split(':');
    const channel = i.guild.channels.cache.get(channelId);
    const problem = announceProblem(i, channel, roleId || null);
    if (problem) return fail(i, problem);
    const hex = i.fields.getTextInputValue('farbe')?.replace('#', '');
    // Im Fenster angegebene Farbe hat Vorrang, sonst die eigene Farbe des Servers
    const color = /^[0-9a-f]{6}$/i.test(hex ?? '') ? parseInt(hex, 16) : guildprefs.postColor(i.guild, COLORS.brand);
    const e = embed(color).setTitle(i.fields.getTextInputValue('titel')).setDescription(i.fields.getTextInputValue('text'))
      .setFooter({ text: i.guild.name, iconURL: i.guild.iconURL() ?? undefined }).setTimestamp();
    guildprefs.applyFooter(e, i.guild);
    const imgKey = `${i.user.id}:${key}`;
    prunePending();
    if (pendingImages.get(imgKey)?.url) e.setImage(pendingImages.get(imgKey).url);
    pendingImages.delete(imgKey);
    const content = roleId ? (roleId === i.guild.id ? '@everyone' : `<@&${roleId}>`) : undefined;
    await channel.send({ content, embeds: [e], allowedMentions: roleId ? (roleId === i.guild.id ? { parse: ['everyone'] } : { roles: [roleId] }) : { parse: [] } });
    return ok(i, i18n.t(i18n.userLang(i), 'server.announce.posted', { channel: channel.id }));
  },
};

// ---------- /say ----------
const say = {
  data: new SlashCommandBuilder().setName('say').setDescription('The bot writes a message')
    .setContexts(InteractionContextType.Guild)
    .setDefaultMemberPermissions(P.ManageMessages)
    .addStringOption((o) => o.setName('text').setDescription('Text (\\n = line break)').setRequired(true).setMaxLength(2000))
    .addChannelOption((o) => ch(o, false)),
  async execute(i) {
    const channel = i.options.getChannel('channel') ?? i.channel;
    const denied = postProblem(i, channel, 'ManageMessages');
    if (denied) return fail(i, denied);
    await channel.send({ content: i.options.getString('text', true).replaceAll('\\n', '\n'), allowedMentions: { parse: [] } });
    return ok(i, i18n.t(i18n.userLang(i), 'server.say.sent'));
  },
};

module.exports = [setup, rolePanel, verification, ticket, giveaway, announce, say];
