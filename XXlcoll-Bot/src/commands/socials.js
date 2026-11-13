// /socials – Social-Media-Benachrichtigungen (YouTube, Twitch, TikTok, Instagram, X, Bluesky, Reddit, RSS …)
const { SlashCommandBuilder, InteractionContextType, PermissionFlagsBits, ChannelType, MessageFlags } = require('discord.js');
const store = require('../lib/store');
const socials = require('../modules/socials');
const { PROVIDERS } = require('../lib/socials/providers');
const { embed, COLORS, ok, fail, truncate } = require('../lib/util');

const PLATFORM_CHOICES = Object.entries(PROVIDERS).map(([value, p]) => ({ name: `${p.emoji} ${p.label}`, value }));

function feedLine(f) {
  const p = PROVIDERS[f.platform];
  const live = f.live && p?.kind === 'live' ? ' · 🔴 live' : '';
  const where = f.channelId ? ` → <#${f.channelId}>` : '';
  const err = f.lastError ? `\n  ⚠️ ${truncate(f.lastError, 120)}` : '';
  return `${p?.emoji ?? '•'} **${f.name}** (${p?.label ?? f.platform})${where}${live}${err}`;
}

module.exports = [
  {
    data: new SlashCommandBuilder().setName('socials').setDescription('Benachrichtigungen für YouTube, Twitch, TikTok, Instagram & Co.')
      .setContexts(InteractionContextType.Guild)
      .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
      .addSubcommand((s) => s.setName('hinzufuegen').setDescription('Konto oder Kanal hinzufügen')
        .addStringOption((o) => o.setName('plattform').setDescription('Plattform').setRequired(true).addChoices(...PLATFORM_CHOICES))
        .addStringOption((o) => o.setName('konto').setDescription('Name, Link oder Feed-Adresse').setRequired(true).setMaxLength(300))
        .addChannelOption((o) => o.setName('kanal').setDescription('Discord-Kanal (leer = Standard aus dem Dashboard)').addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement))
        .addRoleOption((o) => o.setName('rolle').setDescription('Rolle, die erwähnt wird (leer = Standard)')))
      .addSubcommand((s) => s.setName('entfernen').setDescription('Eintrag entfernen')
        .addStringOption((o) => o.setName('eintrag').setDescription('Welcher?').setRequired(true).setAutocomplete(true)))
      .addSubcommand((s) => s.setName('kanal').setDescription('Standard-Kanal für Benachrichtigungen')
        .addChannelOption((o) => o.setName('kanal').setDescription('Neue Beiträge').setRequired(true).addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement))
        .addChannelOption((o) => o.setName('live_kanal').setDescription('Livestreams (leer = gleicher Kanal)').addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement))
        .addRoleOption((o) => o.setName('rolle').setDescription('Rolle, die erwähnt wird')))
      .addSubcommand((s) => s.setName('test').setDescription('Testnachricht für einen Eintrag senden')
        .addStringOption((o) => o.setName('eintrag').setDescription('Welcher?').setRequired(true).setAutocomplete(true)))
      .addSubcommand((s) => s.setName('liste').setDescription('Alle Einträge anzeigen')),

    async execute(i) {
      const cfg = store.guild(i.guild.id).socials;
      const sub = i.options.getSubcommand();
      const canPost = (ch) => ch.permissionsFor(i.guild.members.me)?.has(['ViewChannel', 'SendMessages', 'EmbedLinks']);

      if (sub === 'kanal') {
        const ch = i.options.getChannel('kanal', true);
        const live = i.options.getChannel('live_kanal');
        for (const c of [ch, live].filter(Boolean)) if (!canPost(c)) return fail(i, `Mir fehlen in <#${c.id}> Rechte (Kanal sehen, Nachrichten senden, Links einbetten).`);
        cfg.channelId = ch.id;
        cfg.liveChannelId = live?.id ?? null;
        const role = i.options.getRole('rolle');
        if (role) cfg.pingRole = role.id;
        store.save();
        return ok(i, `Neue Beiträge kommen in <#${ch.id}>${live ? `, Livestreams in <#${live.id}>` : ''}.${role ? ` Erwähnt wird <@&${role.id}>.` : ''}`);
      }

      if (sub === 'hinzufuegen') {
        const ch = i.options.getChannel('kanal');
        if (ch && !canPost(ch)) return fail(i, `Mir fehlen in <#${ch.id}> Rechte (Kanal sehen, Nachrichten senden, Links einbetten).`);
        if (!ch && !cfg.channelId) return fail(i, 'Bitte einen Kanal angeben oder zuerst `/socials kanal` festlegen.');
        await i.deferReply({ flags: MessageFlags.Ephemeral });
        try {
          const feed = await socials.addFeed(i.guild.id, i.options.getString('plattform', true), i.options.getString('konto', true),
            { channelId: ch?.id ?? null, pingRole: i.options.getRole('rolle')?.id ?? null });
          const p = PROVIDERS[feed.platform];
          return ok(i, `${p.emoji} **${feed.name}** (${p.label}) hinzugefügt. ${p.kind === 'live' ? 'Ich melde, sobald ein Stream startet (Prüfung alle 2 Minuten).' : 'Neue Beiträge melde ich automatisch (Prüfung alle 10 Minuten).'}`);
        } catch (err) {
          return fail(i, err.message);
        }
      }

      if (sub === 'entfernen') {
        const feed = socials.findFeed(i.guild.id, i.options.getString('eintrag', true));
        if (!feed) return fail(i, 'Eintrag nicht gefunden – bitte aus der Liste wählen.');
        socials.removeFeed(i.guild.id, feed.uid);
        return ok(i, `**${feed.name}** entfernt.`);
      }

      if (sub === 'test') {
        await i.deferReply({ flags: MessageFlags.Ephemeral });
        try {
          await socials.sendTest(i.guild, i.options.getString('eintrag', true));
          return ok(i, 'Testnachricht gesendet.');
        } catch (err) {
          return fail(i, err.message);
        }
      }

      const list = cfg.feeds;
      const e = embed(COLORS.brand).setTitle('📣 Social Media')
        .setDescription(list.length ? truncate(list.map(feedLine).join('\n'), 4000) : 'Noch keine Einträge. Mit `/socials hinzufuegen` oder im Dashboard anlegen.')
        .addFields(
          { name: 'Beiträge', value: cfg.channelId ? `<#${cfg.channelId}>` : '–', inline: true },
          { name: 'Livestreams', value: cfg.liveChannelId ? `<#${cfg.liveChannelId}>` : cfg.channelId ? 'wie Beiträge' : '–', inline: true },
          { name: 'Erwähnung', value: cfg.pingRole ? `<@&${cfg.pingRole}>` : 'niemand', inline: true },
        )
        .setFooter({ text: `${list.length} / ${socials.MAX_FEEDS} Einträge` });
      return i.reply({ embeds: [e], flags: MessageFlags.Ephemeral });
    },

    async autocomplete(i) {
      const q = i.options.getFocused().toLowerCase();
      const list = store.guild(i.guild.id).socials.feeds
        .filter((f) => `${f.name} ${f.platform}`.toLowerCase().includes(q))
        .slice(0, 25)
        .map((f) => ({ name: truncate(`${PROVIDERS[f.platform]?.label ?? f.platform}: ${f.name}`, 100), value: f.uid }));
      return i.respond(list);
    },
  },
];
