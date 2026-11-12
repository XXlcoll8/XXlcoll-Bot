// Server-Management: /setup, /rollenpanel, /verifizierung, /ticket, /giveaway, /ankuendigung, /sag
const {
  SlashCommandBuilder, PermissionFlagsBits, InteractionContextType, ChannelType, MessageFlags,
  ActionRowBuilder, ButtonBuilder, ButtonStyle, ModalBuilder, TextInputBuilder, TextInputStyle,
} = require('discord.js');
const store = require('../lib/store');
const tickets = require('../modules/tickets');
const giveaways = require('../modules/giveaways');
const { embed, COLORS, ok, fail, parseDuration, formatDuration, ts } = require('../lib/util');

const P = PermissionFlagsBits;
const TEXT = [ChannelType.GuildText, ChannelType.GuildAnnouncement];
const ch = (o, req = true) => o.setName('kanal').setDescription('Kanal').setRequired(req).addChannelTypes(...TEXT);

// ---------- /setup ----------
const setup = {
  data: new SlashCommandBuilder().setName('setup').setDescription('Grundeinstellungen: Logs, Begrüßung, Autorollen')
    .setContexts(InteractionContextType.Guild)
    .setDefaultMemberPermissions(P.ManageGuild)
    .addSubcommand((s) => s.setName('log').setDescription('Kanal für das Moderations-Log').addChannelOption((o) => ch(o)))
    .addSubcommand((s) => s.setName('nachrichtenlog').setDescription('Kanal für gelöschte/bearbeitete Nachrichten').addChannelOption((o) => ch(o)))
    .addSubcommand((s) => s.setName('willkommen').setDescription('Begrüßung neuer Mitglieder').addChannelOption((o) => ch(o))
      .addStringOption((o) => o.setName('text').setDescription('Platzhalter: {user} {name} {server} {count}').setMaxLength(1500)))
    .addSubcommand((s) => s.setName('abschied').setDescription('Nachricht, wenn jemand geht').addChannelOption((o) => ch(o))
      .addStringOption((o) => o.setName('text').setDescription('Platzhalter: {user} {name} {server} {count}').setMaxLength(1500)))
    .addSubcommand((s) => s.setName('autorolle').setDescription('Rolle, die neue Mitglieder automatisch bekommen (nochmal = entfernen)')
      .addRoleOption((o) => o.setName('rolle').setDescription('Rolle').setRequired(true)))
    .addSubcommand((s) => s.setName('aus').setDescription('Eine Funktion abschalten')
      .addStringOption((o) => o.setName('funktion').setDescription('Was?').setRequired(true).addChoices(
        { name: 'Moderations-Log', value: 'log' }, { name: 'Nachrichten-Log', value: 'msglog' },
        { name: 'Begrüßung', value: 'welcome' }, { name: 'Abschied', value: 'leave' })))
    .addSubcommand((s) => s.setName('uebersicht').setDescription('Zeigt alle Einstellungen dieses Servers')),
  async execute(i) {
    const cfg = store.guild(i.guild.id);
    const sub = i.options.getSubcommand();
    const channel = ['log', 'nachrichtenlog', 'willkommen', 'abschied'].includes(sub) ? i.options.getChannel('kanal', true) : null;
    if (channel && !channel.permissionsFor(i.guild.members.me)?.has(['ViewChannel', 'SendMessages', 'EmbedLinks'])) {
      return fail(i, `Mir fehlen in <#${channel.id}> Rechte (Kanal sehen, Nachrichten senden, Links einbetten).`);
    }
    switch (sub) {
      case 'log': cfg.logChannel = channel.id; break;
      case 'nachrichtenlog': cfg.messageLogChannel = channel.id; break;
      case 'willkommen':
        cfg.welcome.channelId = channel.id;
        cfg.welcome.message = i.options.getString('text')?.replaceAll('\\n', '\n') ?? cfg.welcome.message;
        break;
      case 'abschied':
        cfg.welcome.leaveChannelId = channel.id;
        cfg.welcome.leaveMessage = i.options.getString('text')?.replaceAll('\\n', '\n') ?? cfg.welcome.leaveMessage;
        break;
      case 'autorolle': {
        const role = i.options.getRole('rolle', true);
        if (!role.editable) return fail(i, 'Diese Rolle liegt über meiner – verschiebe die XXlcoll-Bot-Rolle nach oben.');
        const idx = cfg.welcome.autoroles.indexOf(role.id);
        if (idx === -1) cfg.welcome.autoroles.push(role.id); else cfg.welcome.autoroles.splice(idx, 1);
        store.save();
        return ok(i, idx === -1 ? `Neue Mitglieder bekommen <@&${role.id}>.` : `<@&${role.id}> ist keine Autorolle mehr.`);
      }
      case 'aus': {
        const f = i.options.getString('funktion', true);
        if (f === 'log') cfg.logChannel = null;
        if (f === 'msglog') cfg.messageLogChannel = null;
        if (f === 'welcome') cfg.welcome.channelId = null;
        if (f === 'leave') cfg.welcome.leaveChannelId = null;
        store.save();
        return ok(i, 'Abgeschaltet.');
      }
      case 'uebersicht': {
        const c = (id) => (id ? `<#${id}>` : 'aus');
        const e = embed(COLORS.brand).setTitle(`⚙️ Einstellungen · ${i.guild.name}`).addFields(
          { name: 'Moderations-Log', value: c(cfg.logChannel), inline: true },
          { name: 'Nachrichten-Log', value: c(cfg.messageLogChannel), inline: true },
          { name: 'Honeypot', value: cfg.honeypot.enabled ? `${c(cfg.honeypot.channelId)} · ${cfg.honeypot.action}` : 'aus', inline: true },
          { name: 'Begrüßung', value: c(cfg.welcome.channelId), inline: true },
          { name: 'Abschied', value: c(cfg.welcome.leaveChannelId), inline: true },
          { name: 'Autorollen', value: cfg.welcome.autoroles.map((r) => `<@&${r}>`).join(' ') || '–', inline: true },
          { name: 'Gratis-Feed', value: c(cfg.deals.freeChannelId), inline: true },
          { name: 'Rabatt-Feed', value: c(cfg.deals.dealsChannelId), inline: true },
          { name: 'Automod', value: cfg.automod.enabled ? 'an' : 'aus', inline: true },
          { name: 'Tickets', value: `Kategorie: ${cfg.tickets.categoryId ? `<#${cfg.tickets.categoryId}>` : '–'} · Support: ${cfg.tickets.supportRoles.map((r) => `<@&${r}>`).join(' ') || '–'}` },
        ).setFooter({ text: 'Details: /honeypot status · /automod status · /dealfeed status' });
        return i.reply({ embeds: [e], flags: MessageFlags.Ephemeral });
      }
    }
    store.save();
    return ok(i, `Gespeichert: **${sub}** → <#${channel.id}>.`);
  },
};

// ---------- /rollenpanel ----------
const rollenpanelData = new SlashCommandBuilder().setName('rollenpanel').setDescription('Panel mit Buttons, über die sich Mitglieder Rollen selbst geben')
  .setContexts(InteractionContextType.Guild)
  .setDefaultMemberPermissions(P.ManageRoles)
  .addChannelOption((o) => ch(o))
  .addStringOption((o) => o.setName('titel').setDescription('Überschrift').setRequired(true).setMaxLength(200))
  .addRoleOption((o) => o.setName('rolle1').setDescription('Rolle').setRequired(true));
for (let n = 2; n <= 10; n++) rollenpanelData.addRoleOption((o) => o.setName(`rolle${n}`).setDescription('Weitere Rolle'));
rollenpanelData.addStringOption((o) => o.setName('beschreibung').setDescription('Text über den Buttons').setMaxLength(1500));

const rollenpanel = {
  data: rollenpanelData,
  async execute(i) {
    const channel = i.options.getChannel('kanal', true);
    const roles = [];
    for (let n = 1; n <= 10; n++) { const r = i.options.getRole(`rolle${n}`); if (r && !roles.some((x) => x.id === r.id)) roles.push(r); }
    const bad = roles.filter((r) => !r.editable || r.permissions.has(P.Administrator) || r.managed);
    if (bad.length) return fail(i, `Diese Rollen kann ich nicht vergeben: ${bad.map((r) => `<@&${r.id}>`).join(' ')} (Rollen-Reihenfolge/Admin-Rechte prüfen).`);
    const rows = [];
    for (let k = 0; k < roles.length; k += 5) {
      rows.push(new ActionRowBuilder().addComponents(roles.slice(k, k + 5).map((r) =>
        new ButtonBuilder().setCustomId(`role:${r.id}`).setStyle(ButtonStyle.Secondary).setLabel(r.name.slice(0, 80)))));
    }
    const desc = i.options.getString('beschreibung')?.replaceAll('\\n', '\n')
      ?? `Klicke auf einen Button, um die Rolle zu bekommen – nochmal klicken entfernt sie.\n\n${roles.map((r) => `• <@&${r.id}>`).join('\n')}`;
    await channel.send({ embeds: [embed(COLORS.brand).setTitle(i.options.getString('titel', true)).setDescription(desc)], components: rows, allowedMentions: { parse: [] } });
    return ok(i, `Rollen-Panel in <#${channel.id}> erstellt.`);
  },
};

// ---------- /verifizierung ----------
const verifizierung = {
  data: new SlashCommandBuilder().setName('verifizierung').setDescription('Verifizierungs-Button: Mitglieder bekommen nach Klick eine Rolle')
    .setContexts(InteractionContextType.Guild)
    .setDefaultMemberPermissions(P.ManageRoles)
    .addChannelOption((o) => ch(o))
    .addRoleOption((o) => o.setName('rolle').setDescription('Rolle nach der Verifizierung').setRequired(true))
    .addStringOption((o) => o.setName('text').setDescription('Text im Panel').setMaxLength(1500)),
  async execute(i) {
    const channel = i.options.getChannel('kanal', true);
    const role = i.options.getRole('rolle', true);
    if (!role.editable || role.permissions.has(P.Administrator)) return fail(i, 'Diese Rolle kann ich nicht vergeben.');
    store.guild(i.guild.id).verify.roleId = role.id;
    store.save();
    await channel.send({
      embeds: [embed(COLORS.ok).setTitle('✅ Verifizierung').setDescription(i.options.getString('text')?.replaceAll('\\n', '\n') ?? 'Lies die Regeln und klicke dann auf **Verifizieren**, um den Server freizuschalten.')],
      components: [new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId(`verify:${role.id}`).setStyle(ButtonStyle.Success).setLabel('Verifizieren').setEmoji('✅'))],
    });
    return ok(i, `Verifizierung in <#${channel.id}> eingerichtet → <@&${role.id}>.\nTipp: @everyone den Zugriff auf die übrigen Kanäle entziehen und nur <@&${role.id}> erlauben.`);
  },
};

// ---------- /ticket ----------
const ticket = {
  data: new SlashCommandBuilder().setName('ticket').setDescription('Support-Ticket-System')
    .setContexts(InteractionContextType.Guild)
    .addSubcommand((s) => s.setName('panel').setDescription('Ticket-Panel posten (Admin)').addChannelOption((o) => ch(o))
      .addStringOption((o) => o.setName('titel').setDescription('Überschrift').setMaxLength(200))
      .addStringOption((o) => o.setName('text').setDescription('Beschreibung').setMaxLength(1500)))
    .addSubcommand((s) => s.setName('kategorie').setDescription('Kategorie für neue Tickets (Admin)')
      .addChannelOption((o) => o.setName('kategorie').setDescription('Kategorie').setRequired(true).addChannelTypes(ChannelType.GuildCategory)))
    .addSubcommand((s) => s.setName('support-rolle').setDescription('Rolle, die Tickets sieht (Admin, nochmal = entfernen)')
      .addRoleOption((o) => o.setName('rolle').setDescription('Rolle').setRequired(true)))
    .addSubcommand((s) => s.setName('hinzufuegen').setDescription('Mitglied zu diesem Ticket hinzufügen')
      .addUserOption((o) => o.setName('mitglied').setDescription('Wer?').setRequired(true)))
    .addSubcommand((s) => s.setName('schliessen').setDescription('Dieses Ticket schließen')),
  async execute(i) {
    const cfg = store.guild(i.guild.id).tickets;
    const sub = i.options.getSubcommand();
    const isAdmin = i.member.permissions.has(P.ManageGuild);
    if (['panel', 'kategorie', 'support-rolle'].includes(sub) && !isAdmin) return fail(i, 'Dafür brauchst du „Server verwalten“.');

    if (sub === 'panel') {
      const channel = i.options.getChannel('kanal', true);
      await channel.send(tickets.panelPayload(i.options.getString('titel') ?? '🎫 Support', i.options.getString('text')?.replaceAll('\\n', '\n') ?? 'Du brauchst Hilfe oder willst etwas melden? Klicke auf **Ticket öffnen** – nur du und das Team sehen den Kanal.'));
      return ok(i, `Ticket-Panel in <#${channel.id}> gepostet.`);
    }
    if (sub === 'kategorie') { cfg.categoryId = i.options.getChannel('kategorie', true).id; store.save(); return ok(i, 'Ticket-Kategorie gespeichert.'); }
    if (sub === 'support-rolle') {
      const r = i.options.getRole('rolle', true);
      const idx = cfg.supportRoles.indexOf(r.id);
      if (idx === -1) cfg.supportRoles.push(r.id); else cfg.supportRoles.splice(idx, 1);
      store.save();
      return ok(i, idx === -1 ? `<@&${r.id}> sieht neue Tickets.` : `<@&${r.id}> ist keine Support-Rolle mehr.`);
    }
    if (sub === 'hinzufuegen') {
      if (!Object.values(cfg.open).includes(i.channelId)) return fail(i, 'Das ist kein offenes Ticket.');
      const u = i.options.getUser('mitglied', true);
      await i.channel.permissionOverwrites.edit(u.id, { ViewChannel: true, SendMessages: true, ReadMessageHistory: true });
      return ok(i, `<@${u.id}> wurde zum Ticket hinzugefügt.`);
    }
    return tickets.close(i);
  },
};

// ---------- /giveaway ----------
const giveaway = {
  data: new SlashCommandBuilder().setName('giveaway').setDescription('Gewinnspiele (z. B. Spiele-Keys)')
    .setContexts(InteractionContextType.Guild)
    .setDefaultMemberPermissions(P.ManageGuild)
    .addSubcommand((s) => s.setName('start').setDescription('Neues Gewinnspiel starten')
      .addStringOption((o) => o.setName('preis').setDescription('Was gibt es zu gewinnen?').setRequired(true).setMaxLength(200))
      .addStringOption((o) => o.setName('dauer').setDescription('z. B. 30m, 1d, 2d12h').setRequired(true))
      .addIntegerOption((o) => o.setName('gewinner').setDescription('Anzahl Gewinner (Standard 1)').setMinValue(1).setMaxValue(20))
      .addChannelOption((o) => ch(o, false))
      .addStringOption((o) => o.setName('beschreibung').setDescription('Zusätzlicher Text').setMaxLength(1000)))
    .addSubcommand((s) => s.setName('ende').setDescription('Gewinnspiel sofort beenden')
      .addStringOption((o) => o.setName('nachricht_id').setDescription('ID der Gewinnspiel-Nachricht').setRequired(true)))
    .addSubcommand((s) => s.setName('reroll').setDescription('Neue Gewinner ziehen')
      .addStringOption((o) => o.setName('nachricht_id').setDescription('ID der Gewinnspiel-Nachricht').setRequired(true))
      .addIntegerOption((o) => o.setName('anzahl').setDescription('Wie viele neu ziehen? (Standard 1)').setMinValue(1).setMaxValue(20)))
    .addSubcommand((s) => s.setName('liste').setDescription('Laufende Gewinnspiele')),
  async execute(i) {
    const sub = i.options.getSubcommand();
    if (sub === 'start') {
      const ms = parseDuration(i.options.getString('dauer', true));
      if (!ms || ms < 60000 || ms > 60 * 86400000) return fail(i, 'Ungültige Dauer (1 Minute bis 60 Tage, z. B. `1d`, `12h`).');
      const channel = i.options.getChannel('kanal') ?? i.channel;
      const msg = await giveaways.start(channel, {
        prize: i.options.getString('preis', true),
        description: i.options.getString('beschreibung')?.replaceAll('\\n', '\n'),
        durationMs: ms,
        winners: i.options.getInteger('gewinner') ?? 1,
        hostId: i.user.id,
      });
      return ok(i, `Gewinnspiel gestartet: ${msg.url} (läuft ${formatDuration(ms)}).`);
    }
    if (sub === 'ende') {
      const gw = await giveaways.end(i.client, i.options.getString('nachricht_id', true).trim());
      return gw ? ok(i, 'Gewinnspiel beendet.') : fail(i, 'Kein laufendes Gewinnspiel mit dieser ID.');
    }
    if (sub === 'reroll') {
      const fresh = await giveaways.reroll(i.client, i.options.getString('nachricht_id', true).trim(), i.options.getInteger('anzahl') ?? 1);
      if (fresh == null) return fail(i, 'Kein beendetes Gewinnspiel mit dieser ID.');
      return fresh.length ? ok(i, `Neu gezogen: ${fresh.map((u) => `<@${u}>`).join(', ')}`) : fail(i, 'Keine weiteren Teilnehmer übrig.');
    }
    const running = Object.entries(store.giveaways).filter(([, g]) => g.guildId === i.guild.id && !g.ended);
    const e = embed(COLORS.brand).setTitle('🎉 Laufende Gewinnspiele')
      .setDescription(running.map(([id, g]) => `**${g.prize}** · <#${g.channelId}> · endet ${ts(g.endsAt)} · ${g.entrants.length} Teilnehmer · ID \`${id}\``).join('\n') || 'Keine.');
    return i.reply({ embeds: [e], flags: MessageFlags.Ephemeral });
  },
};

// ---------- /ankuendigung (Modal für mehrzeiligen Text) ----------
const ankuendigung = {
  data: new SlashCommandBuilder().setName('ankuendigung').setDescription('Schöne Ankündigung als Embed posten (Text im Eingabefenster)')
    .setContexts(InteractionContextType.Guild)
    .setDefaultMemberPermissions(P.ManageMessages)
    .addChannelOption((o) => ch(o))
    .addRoleOption((o) => o.setName('ping').setDescription('Rolle erwähnen (z. B. @everyone)'))
    .addAttachmentOption((o) => o.setName('bild').setDescription('Bild im Embed')),
  async execute(i) {
    const channel = i.options.getChannel('kanal', true);
    const role = i.options.getRole('ping');
    const img = i.options.getAttachment('bild');
    const key = `${channel.id}:${role?.id ?? ''}`;
    pendingImages.set(`${i.user.id}:${key}`, img?.url ?? null);
    const modal = new ModalBuilder().setCustomId(`announce:${key}`).setTitle('Ankündigung').addComponents(
      new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('titel').setLabel('Titel').setStyle(TextInputStyle.Short).setMaxLength(256).setRequired(true)),
      new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('text').setLabel('Text (Markdown erlaubt)').setStyle(TextInputStyle.Paragraph).setMaxLength(4000).setRequired(true)),
      new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('farbe').setLabel('Farbe (Hex, optional)').setStyle(TextInputStyle.Short).setPlaceholder('#8b5cf6').setRequired(false).setMaxLength(7)),
    );
    return i.showModal(modal);
  },
  async modal(i, key) {
    const [channelId, roleId] = key.split(':');
    const channel = i.guild.channels.cache.get(channelId);
    if (!channel) return fail(i, 'Kanal nicht gefunden.');
    const hex = i.fields.getTextInputValue('farbe')?.replace('#', '');
    const color = /^[0-9a-f]{6}$/i.test(hex ?? '') ? parseInt(hex, 16) : COLORS.brand;
    const e = embed(color).setTitle(i.fields.getTextInputValue('titel')).setDescription(i.fields.getTextInputValue('text'))
      .setFooter({ text: i.guild.name, iconURL: i.guild.iconURL() ?? undefined }).setTimestamp();
    const imgKey = `${i.user.id}:${key}`;
    if (pendingImages.get(imgKey)) e.setImage(pendingImages.get(imgKey));
    pendingImages.delete(imgKey);
    const content = roleId ? (roleId === i.guild.id ? '@everyone' : `<@&${roleId}>`) : undefined;
    await channel.send({ content, embeds: [e], allowedMentions: roleId ? (roleId === i.guild.id ? { parse: ['everyone'] } : { roles: [roleId] }) : { parse: [] } });
    return ok(i, `Ankündigung in <#${channel.id}> gepostet.`);
  },
};
const pendingImages = new Map();

// ---------- /sag ----------
const sag = {
  data: new SlashCommandBuilder().setName('sag').setDescription('Der Bot schreibt eine Nachricht')
    .setContexts(InteractionContextType.Guild)
    .setDefaultMemberPermissions(P.ManageMessages)
    .addStringOption((o) => o.setName('text').setDescription('Text (\\n = Zeilenumbruch)').setRequired(true).setMaxLength(2000))
    .addChannelOption((o) => ch(o, false)),
  async execute(i) {
    const channel = i.options.getChannel('kanal') ?? i.channel;
    await channel.send({ content: i.options.getString('text', true).replaceAll('\\n', '\n'), allowedMentions: { parse: [] } });
    return ok(i, 'Gesendet.');
  },
};

module.exports = [setup, rollenpanel, verifizierung, ticket, giveaway, ankuendigung, sag];
