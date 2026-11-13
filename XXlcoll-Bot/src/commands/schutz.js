// /honeypot und /automod
const { SlashCommandBuilder, PermissionFlagsBits, InteractionContextType, ChannelType, MessageFlags } = require('discord.js');
const store = require('../lib/store');
const honeypot = require('../modules/honeypot');
const { ACTION_LABEL } = require('../lib/punish');
const { embed, COLORS, ok, fail } = require('../lib/util');

const ACTIONS = [
  { name: 'Softban (empfohlen: rauswerfen + Nachrichten löschen)', value: 'softban' },
  { name: 'Bann (dauerhaft)', value: 'ban' },
  { name: 'Kick', value: 'kick' },
  { name: 'Timeout', value: 'timeout' },
];

const FILTERS = [
  { name: 'Alles (Automod an/aus)', value: 'enabled' },
  { name: 'Scam-/Phishing-Links', value: 'antiScam' },
  { name: 'Gleiche Nachricht in vielen Kanälen', value: 'antiDuplicate' },
  { name: 'Spam / Flood', value: 'antiSpam' },
  { name: 'Massen-Erwähnungen', value: 'antiMassMention' },
  { name: 'Fremde Discord-Einladungen', value: 'antiInvite' },
];

const toggle = (arr, id) => { const i = arr.indexOf(id); if (i === -1) { arr.push(id); return true; } arr.splice(i, 1); return false; };
const onOff = (b) => (b ? '🟢 an' : '🔴 aus');

const honeypotCmd = {
  data: new SlashCommandBuilder().setName('honeypot').setDescription('Köder-Kanal gegen Spam-Bots und gehackte Accounts')
    .setContexts(InteractionContextType.Guild)
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .addSubcommand((s) => s.setName('erstellen').setDescription('Legt einen neuen Honeypot-Kanal an und aktiviert ihn')
      .addStringOption((o) => o.setName('name').setDescription('Kanalname (Tipp: unauffällig, z. B. „chat-regeln-2“)').setMaxLength(90))
      .addStringOption((o) => o.setName('aktion').setDescription('Was passiert mit Tätern?').addChoices(...ACTIONS)))
    .addSubcommand((s) => s.setName('setzen').setDescription('Macht einen vorhandenen Kanal zum Honeypot')
      .addChannelOption((o) => o.setName('kanal').setDescription('Kanal').setRequired(true).addChannelTypes(ChannelType.GuildText))
      .addBooleanOption((o) => o.setName('warnhinweis').setDescription('Warn-Embed in den Kanal posten (Standard: ja)')))
    .addSubcommand((s) => s.setName('aktion').setDescription('Legt die Strafe fest')
      .addStringOption((o) => o.setName('aktion').setDescription('Strafe').setRequired(true).addChoices(...ACTIONS))
      .addIntegerOption((o) => o.setName('timeout_minuten').setDescription('Nur bei Timeout (Standard 1440 = 1 Tag)').setMinValue(1).setMaxValue(40320)))
    .addSubcommand((s) => s.setName('ausnahme').setDescription('Rolle vom Honeypot ausnehmen / wieder aufnehmen')
      .addRoleOption((o) => o.setName('rolle').setDescription('Rolle').setRequired(true)))
    .addSubcommand((s) => s.setName('dm').setDescription('Täter per Direktnachricht informieren?')
      .addBooleanOption((o) => o.setName('an').setDescription('an/aus').setRequired(true)))
    .addSubcommand((s) => s.setName('aus').setDescription('Honeypot deaktivieren'))
    .addSubcommand((s) => s.setName('status').setDescription('Zeigt die Honeypot-Einstellungen')),
  async execute(i) {
    const cfg = store.guild(i.guild.id).honeypot;
    const sub = i.options.getSubcommand();

    if (sub === 'erstellen') {
      await i.deferReply({ flags: MessageFlags.Ephemeral });
      const ch = await honeypot.createChannel(i.guild, i.options.getString('name') ?? 'honeypot').catch((e) => e);
      if (ch instanceof Error) return fail(i, `Kanal konnte nicht erstellt werden: ${ch.message}`);
      Object.assign(cfg, { enabled: true, channelId: ch.id, action: i.options.getString('aktion') ?? cfg.action });
      store.save();
      return ok(i, `Honeypot <#${ch.id}> ist aktiv. Aktion: **${ACTION_LABEL[cfg.action]}**.\nTipp: Der Kanal steht ganz oben, damit Spam-Bots ihn zuerst treffen.`);
    }
    if (sub === 'setzen') {
      const ch = i.options.getChannel('kanal', true);
      Object.assign(cfg, { enabled: true, channelId: ch.id });
      store.save();
      if (i.options.getBoolean('warnhinweis') ?? true) {
        const msg = await ch.send({ embeds: [honeypot.warningEmbed()] }).catch(() => null);
        await msg?.pin().catch(() => {});
      }
      return ok(i, `<#${ch.id}> ist jetzt der Honeypot. Aktion: **${ACTION_LABEL[cfg.action]}**.`);
    }
    if (sub === 'aktion') {
      cfg.action = i.options.getString('aktion', true);
      cfg.timeoutMinutes = i.options.getInteger('timeout_minuten') ?? cfg.timeoutMinutes;
      store.save();
      return ok(i, `Honeypot-Aktion: **${ACTION_LABEL[cfg.action]}**${cfg.action === 'timeout' ? ` (${cfg.timeoutMinutes} Min)` : ''}.`);
    }
    if (sub === 'ausnahme') {
      const role = i.options.getRole('rolle', true);
      const added = toggle(cfg.exemptRoles, role.id);
      store.save();
      return ok(i, added ? `<@&${role.id}> ist vom Honeypot ausgenommen.` : `<@&${role.id}> ist nicht mehr ausgenommen.`);
    }
    if (sub === 'dm') {
      cfg.dm = i.options.getBoolean('an', true);
      store.save();
      return ok(i, `Direktnachricht an Täter: ${onOff(cfg.dm)}.`);
    }
    if (sub === 'aus') {
      cfg.enabled = false;
      store.save();
      return ok(i, 'Honeypot deaktiviert. Der Kanal bleibt bestehen – lösche ihn bei Bedarf selbst.');
    }
    const e = embed(COLORS.brand).setTitle('🍯 Honeypot')
      .addFields(
        { name: 'Status', value: onOff(cfg.enabled), inline: true },
        { name: 'Kanal', value: cfg.channelId ? `<#${cfg.channelId}>` : '–', inline: true },
        { name: 'Gefangen', value: String(cfg.count), inline: true },
        { name: 'Aktion', value: ACTION_LABEL[cfg.action] + (cfg.action === 'timeout' ? ` (${cfg.timeoutMinutes} Min)` : '') },
        { name: 'DM an Täter', value: onOff(cfg.dm), inline: true },
        { name: 'Ausnahmen', value: cfg.exemptRoles.map((r) => `<@&${r}>`).join(' ') || 'nur Admins & Moderatoren', inline: true },
      );
    return i.reply({ embeds: [e], flags: MessageFlags.Ephemeral });
  },
};

const automodCmd = {
  data: new SlashCommandBuilder().setName('automod').setDescription('Automatischer Schutz: Scam, Spam, Einladungen, Wortfilter')
    .setContexts(InteractionContextType.Guild)
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .addSubcommand((s) => s.setName('status').setDescription('Zeigt alle Automod-Einstellungen'))
    .addSubcommand((s) => s.setName('filter').setDescription('Filter ein-/ausschalten')
      .addStringOption((o) => o.setName('filter').setDescription('Welcher?').setRequired(true).addChoices(...FILTERS))
      .addBooleanOption((o) => o.setName('an').setDescription('an/aus').setRequired(true)))
    .addSubcommand((s) => s.setName('gehackt-aktion').setDescription('Strafe bei Scam-Links / Spam über viele Kanäle')
      .addStringOption((o) => o.setName('aktion').setDescription('Strafe').setRequired(true).addChoices(
        { name: 'Timeout 24 h + Nachrichten löschen (Standard)', value: 'timeout' }, ...ACTIONS.filter((a) => a.value !== 'timeout'), { name: 'Nur löschen', value: 'delete' })))
    .addSubcommand((s) => s.setName('erwaehnungen').setDescription('Ab wie vielen Erwähnungen eingreifen?')
      .addIntegerOption((o) => o.setName('anzahl').setDescription('3–50').setRequired(true).setMinValue(3).setMaxValue(50)))
    .addSubcommand((s) => s.setName('kontoalter').setDescription('Accounts jünger als X Tage beim Beitritt kicken (0 = aus)')
      .addIntegerOption((o) => o.setName('tage').setDescription('Tage').setRequired(true).setMinValue(0).setMaxValue(365)))
    .addSubcommand((s) => s.setName('wort').setDescription('Wort im Wortfilter hinzufügen / entfernen')
      .addStringOption((o) => o.setName('wort').setDescription('Wort').setRequired(true).setMaxLength(60)))
    .addSubcommand((s) => s.setName('ausnahme-rolle').setDescription('Rolle vom Automod ausnehmen / wieder aufnehmen')
      .addRoleOption((o) => o.setName('rolle').setDescription('Rolle').setRequired(true)))
    .addSubcommand((s) => s.setName('ausnahme-kanal').setDescription('Kanal vom Automod ausnehmen / wieder aufnehmen')
      .addChannelOption((o) => o.setName('kanal').setDescription('Kanal').setRequired(true)))
    .addSubcommand((s) => s.setName('domain').setDescription('Domain vom Scam-Filter ausnehmen / wieder aufnehmen')
      .addStringOption((o) => o.setName('domain').setDescription('z. B. meinshop.de').setRequired(true))),
  async execute(i) {
    const cfg = store.guild(i.guild.id).automod;
    const sub = i.options.getSubcommand();

    if (sub === 'filter') {
      const f = i.options.getString('filter', true);
      cfg[f] = i.options.getBoolean('an', true);
      store.save();
      return ok(i, `${FILTERS.find((x) => x.value === f).name}: ${onOff(cfg[f])}.`);
    }
    if (sub === 'gehackt-aktion') {
      cfg.compromisedAction = i.options.getString('aktion', true);
      store.save();
      return ok(i, `Bei Scam/Kanal-Spam: **${ACTION_LABEL[cfg.compromisedAction]}**.`);
    }
    if (sub === 'erwaehnungen') { cfg.massMentionLimit = i.options.getInteger('anzahl', true); store.save(); return ok(i, `Massen-Erwähnung ab ${cfg.massMentionLimit} Erwähnungen.`); }
    if (sub === 'kontoalter') {
      cfg.minAccountAgeDays = i.options.getInteger('tage', true);
      store.save();
      return ok(i, cfg.minAccountAgeDays ? `Neue Accounts unter ${cfg.minAccountAgeDays} Tagen werden beim Beitritt gekickt.` : 'Kontoalter-Prüfung aus.');
    }
    if (sub === 'wort') {
      const w = i.options.getString('wort', true).toLowerCase().trim();
      const added = toggle(cfg.badWords, w);
      store.save();
      return ok(i, added ? `„${w}“ wird gefiltert.` : `„${w}“ aus dem Filter entfernt.`);
    }
    if (sub === 'ausnahme-rolle') {
      const r = i.options.getRole('rolle', true);
      const added = toggle(cfg.exemptRoles, r.id);
      store.save();
      return ok(i, added ? `<@&${r.id}> ist vom Automod ausgenommen.` : `<@&${r.id}> ist nicht mehr ausgenommen.`);
    }
    if (sub === 'ausnahme-kanal') {
      const c = i.options.getChannel('kanal', true);
      const added = toggle(cfg.exemptChannels, c.id);
      store.save();
      return ok(i, added ? `<#${c.id}> ist vom Automod ausgenommen.` : `<#${c.id}> ist nicht mehr ausgenommen.`);
    }
    if (sub === 'domain') {
      const d = i.options.getString('domain', true).toLowerCase().replace(/^https?:\/\//, '').replace(/^www\./, '').split('/')[0];
      const added = toggle(cfg.allowedDomains, d);
      store.save();
      return ok(i, added ? `\`${d}\` ist vom Scam-Filter ausgenommen.` : `\`${d}\` wird wieder geprüft.`);
    }

    const e = embed(COLORS.brand).setTitle('🛡️ Automod')
      .addFields(
        ...FILTERS.map((f) => ({ name: f.name, value: onOff(cfg[f.value]), inline: true })),
        { name: 'Bei Scam / Kanal-Spam', value: ACTION_LABEL[cfg.compromisedAction], inline: false },
        { name: 'Massen-Erwähnung ab', value: String(cfg.massMentionLimit), inline: true },
        { name: 'Mindest-Kontoalter', value: cfg.minAccountAgeDays ? `${cfg.minAccountAgeDays} Tage` : 'aus', inline: true },
        { name: 'Wortfilter', value: cfg.badWords.length ? cfg.badWords.map((w) => `||${w}||`).join(', ').slice(0, 1000) : '–' },
        { name: 'Ausgenommene Rollen', value: cfg.exemptRoles.map((r) => `<@&${r}>`).join(' ') || 'nur Admins & Moderatoren', inline: true },
        { name: 'Ausgenommene Kanäle', value: cfg.exemptChannels.map((c) => `<#${c}>`).join(' ') || '–', inline: true },
        { name: 'Erlaubte Domains', value: cfg.allowedDomains.join(', ').slice(0, 1000) || '–', inline: true },
      );
    return i.reply({ embeds: [e], flags: MessageFlags.Ephemeral });
  },
};

module.exports = [honeypotCmd, automodCmd];
