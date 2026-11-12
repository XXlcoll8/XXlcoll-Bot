const { SlashCommandBuilder, PermissionFlagsBits, InteractionContextType, ChannelType, MessageFlags } = require('discord.js');
const store = require('../lib/store');
const { modlog } = require('../lib/log');
const { purgeRecent } = require('../lib/punish');
const warnActions = require('../lib/warnactions');
const { COLORS, parseDuration, formatDuration, checkHierarchy, ok, fail, embed, ts } = require('../lib/util');

const P = PermissionFlagsBits;
const guildOnly = (b) => b.setContexts(InteractionContextType.Guild);

async function targetMember(interaction, user) {
  return interaction.guild.members.cache.get(user.id) ?? await interaction.guild.members.fetch(user.id).catch(() => null);
}

async function dm(user, text) { await user.send(text).catch(() => {}); }

module.exports = [
  {
    data: guildOnly(new SlashCommandBuilder().setName('ban').setDescription('Bannt ein Mitglied')
      .addUserOption((o) => o.setName('mitglied').setDescription('Wer?').setRequired(true))
      .addStringOption((o) => o.setName('grund').setDescription('Grund').setMaxLength(400))
      .addIntegerOption((o) => o.setName('nachrichten_loeschen').setDescription('Nachrichten der letzten … löschen')
        .addChoices({ name: 'nichts', value: 0 }, { name: '1 Stunde', value: 3600 }, { name: '24 Stunden', value: 86400 }, { name: '7 Tage', value: 604800 }))
      .setDefaultMemberPermissions(P.BanMembers)),
    async execute(i) {
      const user = i.options.getUser('mitglied', true);
      const reason = i.options.getString('grund') ?? 'Kein Grund angegeben';
      const member = await targetMember(i, user);
      if (member) {
        const err = checkHierarchy(i.member, member, i.guild.members.me, 'bannen');
        if (err) return fail(i, err);
        await dm(user, `🔨 Du wurdest von **${i.guild.name}** gebannt.\nGrund: ${reason}`);
      }
      await i.guild.members.ban(user.id, { reason: `${i.user.tag}: ${reason}`, deleteMessageSeconds: i.options.getInteger('nachrichten_loeschen') ?? 0 });
      await modlog(i.guild, { title: '🔨 Gebannt', color: COLORS.danger, user, moderator: i.user, reason });
      return ok(i, `**${user.tag}** wurde gebannt.`);
    },
  },
  {
    data: guildOnly(new SlashCommandBuilder().setName('softban').setDescription('Wirft raus und löscht Nachrichten der letzten 24 h (Ban + sofortiger Unban)')
      .addUserOption((o) => o.setName('mitglied').setDescription('Wer?').setRequired(true))
      .addStringOption((o) => o.setName('grund').setDescription('Grund').setMaxLength(400))
      .setDefaultMemberPermissions(P.BanMembers)),
    async execute(i) {
      const user = i.options.getUser('mitglied', true);
      const reason = i.options.getString('grund') ?? 'Kein Grund angegeben';
      const member = await targetMember(i, user);
      if (member) {
        const err = checkHierarchy(i.member, member, i.guild.members.me, 'softbannen');
        if (err) return fail(i, err);
      }
      await i.guild.members.ban(user.id, { reason: `Softban ${i.user.tag}: ${reason}`, deleteMessageSeconds: 86400 });
      await i.guild.members.unban(user.id, 'Softban');
      await modlog(i.guild, { title: '🧹 Softban', color: COLORS.danger, user, moderator: i.user, reason });
      return ok(i, `**${user.tag}** wurde entfernt, Nachrichten der letzten 24 h gelöscht.`);
    },
  },
  {
    data: guildOnly(new SlashCommandBuilder().setName('unban').setDescription('Hebt einen Bann auf')
      .addStringOption((o) => o.setName('user_id').setDescription('Nutzer-ID').setRequired(true))
      .addStringOption((o) => o.setName('grund').setDescription('Grund'))
      .setDefaultMemberPermissions(P.BanMembers)),
    async execute(i) {
      const id = i.options.getString('user_id', true).replace(/\D/g, '');
      const reason = i.options.getString('grund') ?? 'Kein Grund angegeben';
      try {
        const user = await i.guild.members.unban(id, `${i.user.tag}: ${reason}`);
        await modlog(i.guild, { title: '♻️ Entbannt', color: COLORS.ok, user, moderator: i.user, reason });
        return ok(i, `**${user?.tag ?? id}** wurde entbannt.`);
      } catch {
        return fail(i, 'Kein Bann für diese ID gefunden.');
      }
    },
  },
  {
    data: guildOnly(new SlashCommandBuilder().setName('kick').setDescription('Wirft ein Mitglied raus')
      .addUserOption((o) => o.setName('mitglied').setDescription('Wer?').setRequired(true))
      .addStringOption((o) => o.setName('grund').setDescription('Grund').setMaxLength(400))
      .setDefaultMemberPermissions(P.KickMembers)),
    async execute(i) {
      const user = i.options.getUser('mitglied', true);
      const reason = i.options.getString('grund') ?? 'Kein Grund angegeben';
      const member = await targetMember(i, user);
      if (!member) return fail(i, 'Dieses Mitglied ist nicht auf dem Server.');
      const err = checkHierarchy(i.member, member, i.guild.members.me, 'kicken');
      if (err) return fail(i, err);
      await dm(user, `👢 Du wurdest von **${i.guild.name}** gekickt.\nGrund: ${reason}`);
      await member.kick(`${i.user.tag}: ${reason}`);
      await modlog(i.guild, { title: '👢 Gekickt', color: COLORS.warn, user, moderator: i.user, reason });
      return ok(i, `**${user.tag}** wurde gekickt.`);
    },
  },
  {
    data: guildOnly(new SlashCommandBuilder().setName('timeout').setDescription('Schaltet ein Mitglied stumm (max. 28 Tage)')
      .addUserOption((o) => o.setName('mitglied').setDescription('Wer?').setRequired(true))
      .addStringOption((o) => o.setName('dauer').setDescription('z. B. 10m, 2h, 1d, 1h30m').setRequired(true))
      .addStringOption((o) => o.setName('grund').setDescription('Grund').setMaxLength(400))
      .setDefaultMemberPermissions(P.ModerateMembers)),
    async execute(i) {
      const user = i.options.getUser('mitglied', true);
      const ms = parseDuration(i.options.getString('dauer', true));
      const reason = i.options.getString('grund') ?? 'Kein Grund angegeben';
      if (!ms || ms > 28 * 86400000) return fail(i, 'Ungültige Dauer. Beispiele: `10m`, `2h`, `1d` (max. 28 Tage).');
      const member = await targetMember(i, user);
      if (!member) return fail(i, 'Dieses Mitglied ist nicht auf dem Server.');
      const err = checkHierarchy(i.member, member, i.guild.members.me, 'stummschalten');
      if (err) return fail(i, err);
      await member.timeout(ms, `${i.user.tag}: ${reason}`);
      await dm(user, `🔇 Du bist auf **${i.guild.name}** für ${formatDuration(ms)} stummgeschaltet.\nGrund: ${reason}`);
      await modlog(i.guild, { title: '🔇 Timeout', color: COLORS.warn, user, moderator: i.user, reason, fields: [['Dauer', formatDuration(ms)], ['Endet', ts(Date.now() + ms)]] });
      return ok(i, `**${user.tag}** ist für ${formatDuration(ms)} stummgeschaltet.`);
    },
  },
  {
    data: guildOnly(new SlashCommandBuilder().setName('untimeout').setDescription('Hebt eine Stummschaltung auf')
      .addUserOption((o) => o.setName('mitglied').setDescription('Wer?').setRequired(true))
      .setDefaultMemberPermissions(P.ModerateMembers)),
    async execute(i) {
      const user = i.options.getUser('mitglied', true);
      const member = await targetMember(i, user);
      if (!member) return fail(i, 'Dieses Mitglied ist nicht auf dem Server.');
      await member.timeout(null, `Aufgehoben von ${i.user.tag}`);
      await modlog(i.guild, { title: '🔊 Timeout aufgehoben', color: COLORS.ok, user, moderator: i.user });
      return ok(i, `Stummschaltung von **${user.tag}** aufgehoben.`);
    },
  },
  {
    data: guildOnly(new SlashCommandBuilder().setName('warn').setDescription('Verwarnt ein Mitglied')
      .addUserOption((o) => o.setName('mitglied').setDescription('Wer?').setRequired(true))
      .addStringOption((o) => o.setName('grund').setDescription('Grund').setRequired(true).setMaxLength(400))
      .setDefaultMemberPermissions(P.ModerateMembers)),
    async execute(i) {
      const user = i.options.getUser('mitglied', true);
      const reason = i.options.getString('grund', true);
      const list = store.warnings(i.guild.id, user.id);
      const entry = { id: Date.now().toString(36), reason, modId: i.user.id, at: Date.now() };
      list.push(entry);
      store.save();
      await dm(user, `⚠️ Du wurdest auf **${i.guild.name}** verwarnt (${list.length}. Verwarnung).\nGrund: ${reason}`);
      await modlog(i.guild, { title: '⚠️ Verwarnung', color: COLORS.warn, user, moderator: i.user, reason, fields: [['Anzahl', String(list.length)], ['ID', entry.id]] });
      const auto = await warnActions.apply(i.guild, user.id, list.length);
      return ok(i, `**${user.tag}** verwarnt – jetzt ${list.length} Verwarnung(en).${auto ? `\n⚖️ Automatische Strafe: ${auto}` : ''}`);
    },
  },
  {
    data: guildOnly(new SlashCommandBuilder().setName('verwarnungen').setDescription('Zeigt die Verwarnungen eines Mitglieds')
      .addUserOption((o) => o.setName('mitglied').setDescription('Wer?').setRequired(true))
      .setDefaultMemberPermissions(P.ModerateMembers)),
    async execute(i) {
      const user = i.options.getUser('mitglied', true);
      const list = store.warnings(i.guild.id, user.id);
      const e = embed(COLORS.warn).setTitle(`Verwarnungen von ${user.tag}`)
        .setDescription(list.length
          ? list.slice(-20).map((w) => `\`${w.id}\` · ${ts(w.at, 'd')} · <@${w.modId}>\n> ${w.reason}`).join('\n')
          : 'Keine Verwarnungen. 👍');
      return i.reply({ embeds: [e], flags: MessageFlags.Ephemeral });
    },
  },
  {
    data: guildOnly(new SlashCommandBuilder().setName('verwarnung-entfernen').setDescription('Entfernt eine oder alle Verwarnungen')
      .addUserOption((o) => o.setName('mitglied').setDescription('Wer?').setRequired(true))
      .addStringOption((o) => o.setName('id').setDescription('ID der Verwarnung (leer = alle)'))
      .setDefaultMemberPermissions(P.ModerateMembers)),
    async execute(i) {
      const user = i.options.getUser('mitglied', true);
      const id = i.options.getString('id');
      const list = store.warnings(i.guild.id, user.id);
      const before = list.length;
      if (id) { const idx = list.findIndex((w) => w.id === id); if (idx === -1) return fail(i, 'Keine Verwarnung mit dieser ID.'); list.splice(idx, 1); }
      else list.length = 0;
      store.save();
      await modlog(i.guild, { title: '🧽 Verwarnung(en) entfernt', color: COLORS.ok, user, moderator: i.user, fields: [['Entfernt', String(before - list.length)]] });
      return ok(i, `${before - list.length} Verwarnung(en) von **${user.tag}** entfernt.`);
    },
  },
  {
    data: guildOnly(new SlashCommandBuilder().setName('clear').setDescription('Löscht Nachrichten im Kanal')
      .addIntegerOption((o) => o.setName('anzahl').setDescription('1–100').setRequired(true).setMinValue(1).setMaxValue(100))
      .addUserOption((o) => o.setName('mitglied').setDescription('Nur Nachrichten von …'))
      .setDefaultMemberPermissions(P.ManageMessages)),
    async execute(i) {
      const amount = i.options.getInteger('anzahl', true);
      const user = i.options.getUser('mitglied');
      await i.deferReply({ flags: MessageFlags.Ephemeral });
      let msgs = await i.channel.messages.fetch({ limit: 100 });
      if (user) msgs = msgs.filter((m) => m.author.id === user.id);
      msgs = msgs.first(amount);
      const deleted = await i.channel.bulkDelete(msgs, true);
      await modlog(i.guild, { title: '🧹 Nachrichten gelöscht', color: COLORS.info, moderator: i.user, fields: [['Kanal', `<#${i.channelId}>`], ['Anzahl', String(deleted.size)], ...(user ? [['Nur von', `<@${user.id}>`]] : [])] });
      return ok(i, `${deleted.size} Nachricht(en) gelöscht.${deleted.size < msgs.length ? ' (Nachrichten älter als 14 Tage kann Discord nicht sammeln-löschen.)' : ''}`);
    },
  },
  {
    data: guildOnly(new SlashCommandBuilder().setName('purge-user').setDescription('Löscht alle Nachrichten eines Mitglieds der letzten Stunde in allen Kanälen')
      .addUserOption((o) => o.setName('mitglied').setDescription('Wer?').setRequired(true))
      .setDefaultMemberPermissions(P.ManageMessages)),
    async execute(i) {
      const user = i.options.getUser('mitglied', true);
      await i.deferReply({ flags: MessageFlags.Ephemeral });
      const n = await purgeRecent(i.guild, user.id);
      await modlog(i.guild, { title: '🧹 Nachrichten eines Mitglieds gelöscht', color: COLORS.info, user, moderator: i.user, fields: [['Anzahl', String(n)]] });
      return ok(i, `${n} Nachricht(en) von **${user.tag}** gelöscht (nur die, die der Bot seit dem Start gesehen hat).`);
    },
  },
  {
    data: guildOnly(new SlashCommandBuilder().setName('slowmode').setDescription('Setzt den Slowmode eines Kanals')
      .addIntegerOption((o) => o.setName('sekunden').setDescription('0 = aus, max. 21600').setRequired(true).setMinValue(0).setMaxValue(21600))
      .addChannelOption((o) => o.setName('kanal').setDescription('Standard: dieser Kanal').addChannelTypes(ChannelType.GuildText))
      .setDefaultMemberPermissions(P.ManageChannels)),
    async execute(i) {
      const ch = i.options.getChannel('kanal') ?? i.channel;
      const s = i.options.getInteger('sekunden', true);
      await ch.setRateLimitPerUser(s, `Slowmode durch ${i.user.tag}`);
      return ok(i, s ? `Slowmode in <#${ch.id}>: ${s} Sekunden.` : `Slowmode in <#${ch.id}> aus.`);
    },
  },
  {
    data: guildOnly(new SlashCommandBuilder().setName('lock').setDescription('Sperrt einen Kanal für @everyone')
      .addChannelOption((o) => o.setName('kanal').setDescription('Standard: dieser Kanal').addChannelTypes(ChannelType.GuildText))
      .addStringOption((o) => o.setName('grund').setDescription('Grund'))
      .setDefaultMemberPermissions(P.ManageChannels)),
    async execute(i) {
      const ch = i.options.getChannel('kanal') ?? i.channel;
      const reason = i.options.getString('grund') ?? 'Kanal gesperrt';
      await ch.permissionOverwrites.edit(i.guild.roles.everyone, { SendMessages: false, CreatePublicThreads: false, SendMessagesInThreads: false, AddReactions: false }, { reason });
      await ch.send({ embeds: [embed(COLORS.danger).setDescription(`🔒 Dieser Kanal wurde gesperrt.\n**Grund:** ${reason}`)] });
      await modlog(i.guild, { title: '🔒 Kanal gesperrt', color: COLORS.danger, moderator: i.user, reason, fields: [['Kanal', `<#${ch.id}>`]] });
      return ok(i, `<#${ch.id}> gesperrt.`);
    },
  },
  {
    data: guildOnly(new SlashCommandBuilder().setName('unlock').setDescription('Entsperrt einen Kanal')
      .addChannelOption((o) => o.setName('kanal').setDescription('Standard: dieser Kanal').addChannelTypes(ChannelType.GuildText))
      .setDefaultMemberPermissions(P.ManageChannels)),
    async execute(i) {
      const ch = i.options.getChannel('kanal') ?? i.channel;
      await ch.permissionOverwrites.edit(i.guild.roles.everyone, { SendMessages: null, CreatePublicThreads: null, SendMessagesInThreads: null, AddReactions: null });
      await ch.send({ embeds: [embed(COLORS.ok).setDescription('🔓 Dieser Kanal ist wieder offen.')] });
      await modlog(i.guild, { title: '🔓 Kanal entsperrt', color: COLORS.ok, moderator: i.user, fields: [['Kanal', `<#${ch.id}>`]] });
      return ok(i, `<#${ch.id}> entsperrt.`);
    },
  },
  {
    data: guildOnly(new SlashCommandBuilder().setName('nick').setDescription('Ändert den Spitznamen eines Mitglieds')
      .addUserOption((o) => o.setName('mitglied').setDescription('Wer?').setRequired(true))
      .addStringOption((o) => o.setName('name').setDescription('Neuer Name (leer = zurücksetzen)').setMaxLength(32))
      .setDefaultMemberPermissions(P.ManageNicknames)),
    async execute(i) {
      const user = i.options.getUser('mitglied', true);
      const member = await targetMember(i, user);
      if (!member) return fail(i, 'Dieses Mitglied ist nicht auf dem Server.');
      if (member.id !== i.user.id) {
        const err = checkHierarchy(i.member, member, i.guild.members.me, 'umbenennen');
        if (err) return fail(i, err);
      }
      await member.setNickname(i.options.getString('name') ?? null, `durch ${i.user.tag}`);
      return ok(i, 'Spitzname geändert.');
    },
  },
];
