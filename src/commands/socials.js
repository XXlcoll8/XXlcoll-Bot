// /socials – Social-Media-Benachrichtigungen (YouTube, Twitch, TikTok, Instagram, X, Bluesky, Reddit, RSS …)
// Befehl englisch im Builder, Deutsch in src/locales/de/socials.json (commands.socials). Antworten privat (userLang).
const { SlashCommandBuilder, InteractionContextType, PermissionFlagsBits, ChannelType, MessageFlags } = require('discord.js');
const store = require('../lib/store');
const i18n = require('../lib/i18n');
const socials = require('../modules/socials');
const { PROVIDERS, providerLabel } = require('../lib/socials/providers');
const rolepolicy = require('../lib/rolepolicy');
const { embed, COLORS, ok, fail, truncate, channelProblem } = require('../lib/util');

const PLATFORM_CHOICES = Object.entries(PROVIDERS).map(([value, p]) => ({ name: `${p.emoji} ${providerLabel(value, i18n.DEFAULT_LANG)}`, value }));

function feedLine(f, lang) {
  const p = PROVIDERS[f.platform];
  const live = f.live && p?.kind === 'live' ? ' · 🔴 live' : '';
  const where = f.channelId ? ` → <#${f.channelId}>` : '';
  const err = f.lastError ? `\n  ⚠️ ${truncate(f.lastError, 120)}` : '';
  return `${p?.emoji ?? '•'} **${f.name}** (${p ? providerLabel(f.platform, lang) : f.platform})${where}${live}${err}`;
}

module.exports = [
  {
    data: new SlashCommandBuilder().setName('socials').setDescription('Notifications for YouTube, Twitch, TikTok, Instagram & more')
      .setContexts(InteractionContextType.Guild)
      .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
      .addSubcommand((s) => s.setName('add').setDescription('Add an account or channel')
        .addStringOption((o) => o.setName('platform').setDescription('Platform').setRequired(true).addChoices(...PLATFORM_CHOICES))
        .addStringOption((o) => o.setName('account').setDescription('Name, link or feed URL').setRequired(true).setMaxLength(300))
        .addChannelOption((o) => o.setName('channel').setDescription('Discord channel (empty = default from the dashboard)').addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement))
        .addRoleOption((o) => o.setName('role').setDescription('Role to mention (empty = default)')))
      .addSubcommand((s) => s.setName('remove').setDescription('Remove an entry')
        .addStringOption((o) => o.setName('entry').setDescription('Which one?').setRequired(true).setAutocomplete(true)))
      .addSubcommand((s) => s.setName('channel').setDescription('Default channel for notifications')
        .addChannelOption((o) => o.setName('channel').setDescription('New posts').setRequired(true).addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement))
        .addChannelOption((o) => o.setName('live_channel').setDescription('Livestreams (empty = same channel)').addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement))
        .addRoleOption((o) => o.setName('role').setDescription('Role to mention')))
      .addSubcommand((s) => s.setName('test').setDescription('Send a test message for an entry')
        .addStringOption((o) => o.setName('entry').setDescription('Which one?').setRequired(true).setAutocomplete(true)))
      .addSubcommand((s) => s.setName('list').setDescription('Show all entries')),

    async execute(i) {
      const cfg = store.guild(i.guild.id).socials;
      const sub = i.options.getSubcommand();
      const lang = i18n.userLang(i);
      const t = (key, vars) => i18n.t(lang, `socials.cmd.${key}`, vars);
      const canPost = (ch) => ch.permissionsFor(i.guild.members.me)?.has(['ViewChannel', 'SendMessages', 'EmbedLinks']);

      // Der Bot pingt die Rolle später bei jeder Benachrichtigung – das darf nur einstellen, wer sie selbst erwähnen dürfte.
      if (sub === 'channel' || sub === 'add') {
        const pingRole = i.options.getRole('role');
        const problem = pingRole ? rolepolicy.pingProblem(pingRole, i.member, null, lang) : null;
        if (problem) return fail(i, `${problem}.`);
      }

      if (sub === 'channel') {
        const ch = i.options.getChannel('channel', true);
        const live = i.options.getChannel('live_channel');
        for (const c of [ch, live].filter(Boolean)) {
          if (!canPost(c)) return fail(i, t('botMissing', { channel: c.id }));
          const denied = channelProblem(i.member, c, ['ViewChannel', 'SendMessages'], lang);
          if (denied) return fail(i, denied);
        }
        cfg.channelId = ch.id;
        cfg.liveChannelId = live?.id ?? null;
        const role = i.options.getRole('role');
        if (role) cfg.pingRole = role.id;
        store.save();
        return ok(i, `${live ? t('channelSetLive', { channel: ch.id, live: live.id }) : t('channelSet', { channel: ch.id })}${role ? t('roleMentioned', { role: role.id }) : ''}`);
      }

      if (sub === 'add') {
        const ch = i.options.getChannel('channel');
        if (ch && !canPost(ch)) return fail(i, t('botMissing', { channel: ch.id }));
        const denied = ch && channelProblem(i.member, ch, ['ViewChannel', 'SendMessages'], lang);
        if (denied) return fail(i, denied);
        if (!ch && !cfg.channelId) return fail(i, t('needChannel'));
        await i.deferReply({ flags: MessageFlags.Ephemeral });
        try {
          const feed = await socials.addFeed(i.guild.id, i.options.getString('platform', true), i.options.getString('account', true),
            { channelId: ch?.id ?? null, pingRole: i.options.getRole('role')?.id ?? null, lang });
          const p = PROVIDERS[feed.platform];
          return ok(i, t('added', { emoji: p.emoji, name: feed.name, platform: providerLabel(feed.platform, lang), info: t(p.kind === 'live' ? 'infoLive' : 'infoPosts') }));
        } catch (err) {
          return fail(i, err.message);
        }
      }

      if (sub === 'remove') {
        const feed = socials.findFeed(i.guild.id, i.options.getString('entry', true));
        if (!feed) return fail(i, t('pickFromList'));
        socials.removeFeed(i.guild.id, feed.uid);
        return ok(i, t('removed', { name: feed.name }));
      }

      if (sub === 'test') {
        await i.deferReply({ flags: MessageFlags.Ephemeral });
        try {
          await socials.sendTest(i.guild, i.options.getString('entry', true), lang);
          return ok(i, t('testSent'));
        } catch (err) {
          return fail(i, err.message);
        }
      }

      // list
      const list = cfg.feeds;
      const e = embed(COLORS.brand).setTitle(t('listTitle'))
        .setDescription(list.length ? truncate(list.map((f) => feedLine(f, lang)).join('\n'), 4000) : t('listEmpty'))
        .addFields(
          { name: t('posts'), value: cfg.channelId ? `<#${cfg.channelId}>` : '–', inline: true },
          { name: t('livestreams'), value: cfg.liveChannelId ? `<#${cfg.liveChannelId}>` : cfg.channelId ? t('sameAsPosts') : '–', inline: true },
          { name: t('mention'), value: cfg.pingRole ? `<@&${cfg.pingRole}>` : t('nobody'), inline: true },
        )
        .setFooter({ text: t('footer', { count: list.length, max: socials.MAX_FEEDS }) });
      return i.reply({ embeds: [e], flags: MessageFlags.Ephemeral });
    },

    async autocomplete(i) {
      const lang = i18n.userLang(i);
      const q = i.options.getFocused().toLowerCase();
      const list = store.guild(i.guild.id).socials.feeds
        .filter((f) => `${f.name} ${f.platform}`.toLowerCase().includes(q))
        .slice(0, 25)
        .map((f) => ({ name: truncate(`${Object.hasOwn(PROVIDERS, f.platform) ? providerLabel(f.platform, lang) : f.platform}: ${f.name}`, 100), value: f.uid }));
      return i.respond(list);
    },
  },
];
