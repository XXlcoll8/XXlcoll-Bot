const { SlashCommandBuilder, InteractionContextType, MessageFlags, ChannelType } = require('discord.js');
const { embed, COLORS, ts } = require('../lib/util');

const GROUPS = [
  ['🎮 Deals & Gratis-Spiele', ['gratis', 'epic', 'deals', 'steam-angebote', 'preis']],
  ['🛡️ Moderation', ['ban', 'softban', 'unban', 'kick', 'timeout', 'untimeout', 'warn', 'verwarnungen', 'verwarnung-entfernen', 'clear', 'purge-user', 'slowmode', 'lock', 'unlock', 'nick']],
  ['🍯 Schutz', ['honeypot', 'automod']],
  ['🏆 Community', ['rang', 'rangliste', 'tag']],
  ['📣 Social Media', ['socials']],
  ['⚙️ Server-Management', ['setup', 'dealfeed', 'rollenpanel', 'verifizierung', 'ticket', 'giveaway', 'ankuendigung', 'sag']],
  ['ℹ️ Info', ['hilfe', 'ping', 'userinfo', 'serverinfo', 'avatar']],
];

module.exports = [
  {
    data: new SlashCommandBuilder().setName('hilfe').setDescription('Zeigt alle Befehle des XXlcoll Bots'),
    async execute(i) {
      // Befehls-IDs (für klickbare </befehl:id>-Links) – global und für diesen Server registrierte
      const ids = new Map();
      const global = await i.client.application.commands.fetch().catch(() => null);
      const local = i.guild ? await i.guild.commands.fetch().catch(() => null) : null;
      for (const c of [...(global?.values() ?? []), ...(local?.values() ?? [])]) ids.set(c.name, c.id);
      const e = embed(COLORS.brand).setTitle('🤖 XXlcoll Bot – Befehle')
        .setDescription('Deals von Steam, Epic, GOG & Co., Honeypot gegen Spam-Bots, Automod und Server-Management.');
      for (const [title, names] of GROUPS) {
        const lines = names.filter((n) => i.client.commands.has(n)).map((n) => {
          const desc = i.client.commands.get(n).data.description;
          return ids.has(n) ? `</${n}:${ids.get(n)}> – ${desc}` : `\`/${n}\` – ${desc}`;
        });
        // Felder dürfen max. 1024 Zeichen haben → bei Bedarf aufteilen
        let chunk = [], first = true;
        const flush = () => { if (chunk.length) e.addFields({ name: first ? title : '​', value: chunk.join('\n') }); chunk = []; first = false; };
        for (const l of lines) { if ([...chunk, l].join('\n').length > 1024) flush(); chunk.push(l); }
        flush();
      }
      return i.reply({ embeds: [e], flags: MessageFlags.Ephemeral });
    },
  },
  {
    data: new SlashCommandBuilder().setName('ping').setDescription('Antwortzeit des Bots'),
    async execute(i) {
      return i.reply({ content: `🏓 Pong! Gateway: ${Math.round(i.client.ws.ping)} ms`, flags: MessageFlags.Ephemeral });
    },
  },
  {
    data: new SlashCommandBuilder().setName('userinfo').setDescription('Infos zu einem Mitglied').setContexts(InteractionContextType.Guild)
      .addUserOption((o) => o.setName('mitglied').setDescription('Standard: du')),
    async execute(i) {
      const user = i.options.getUser('mitglied') ?? i.user;
      const member = await i.guild.members.fetch(user.id).catch(() => null);
      const e = embed(member?.displayColor || COLORS.brand)
        .setAuthor({ name: user.tag, iconURL: user.displayAvatarURL() })
        .setThumbnail(user.displayAvatarURL({ size: 256 }))
        .addFields(
          { name: 'ID', value: user.id, inline: true },
          { name: 'Account erstellt', value: `${ts(user.createdAt, 'D')} (${ts(user.createdAt)})`, inline: true },
        );
      if (member) {
        e.addFields(
          { name: 'Beigetreten', value: `${ts(member.joinedAt, 'D')} (${ts(member.joinedAt)})`, inline: true },
          { name: `Rollen (${member.roles.cache.size - 1})`, value: member.roles.cache.filter((r) => r.id !== i.guild.id).sort((a, b) => b.position - a.position).map((r) => `<@&${r.id}>`).slice(0, 30).join(' ') || '–' },
        );
        if (member.communicationDisabledUntil && member.communicationDisabledUntilTimestamp > Date.now()) {
          e.addFields({ name: '🔇 Timeout bis', value: ts(member.communicationDisabledUntil, 'f') });
        }
      }
      return i.reply({ embeds: [e], flags: MessageFlags.Ephemeral });
    },
  },
  {
    data: new SlashCommandBuilder().setName('serverinfo').setDescription('Infos zum Server').setContexts(InteractionContextType.Guild),
    async execute(i) {
      const g = i.guild;
      const channels = g.channels.cache;
      const e = embed(COLORS.brand).setTitle(g.name).setThumbnail(g.iconURL({ size: 256 }))
        .addFields(
          { name: 'Eigentümer', value: `<@${g.ownerId}>`, inline: true },
          { name: 'Erstellt', value: ts(g.createdAt, 'D'), inline: true },
          { name: 'Mitglieder', value: String(g.memberCount), inline: true },
          { name: 'Kanäle', value: `${channels.filter((c) => c.type === ChannelType.GuildText).size} Text · ${channels.filter((c) => c.type === ChannelType.GuildVoice).size} Sprache`, inline: true },
          { name: 'Rollen', value: String(g.roles.cache.size - 1), inline: true },
          { name: 'Boosts', value: `${g.premiumSubscriptionCount ?? 0} (Stufe ${g.premiumTier})`, inline: true },
        );
      return i.reply({ embeds: [e] });
    },
  },
  {
    data: new SlashCommandBuilder().setName('avatar').setDescription('Zeigt den Avatar eines Nutzers')
      .addUserOption((o) => o.setName('nutzer').setDescription('Standard: du')),
    async execute(i) {
      const user = i.options.getUser('nutzer') ?? i.user;
      return i.reply({ embeds: [embed(COLORS.brand).setTitle(user.username).setImage(user.displayAvatarURL({ size: 1024 }))] });
    },
  },
];
