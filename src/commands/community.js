// Community: /rank, /leaderboard, /tag (de: /rang, /rangliste, /tag)
const { SlashCommandBuilder, InteractionContextType, MessageFlags } = require('discord.js');
const store = require('../lib/store');
const i18n = require('../lib/i18n');
const guildprefs = require('../lib/guildprefs');
const leveling = require('../modules/leveling');
const { embed, COLORS, fail } = require('../lib/util');

const formats = new Map();
const nf = (lang) => {
  if (!formats.has(lang)) formats.set(lang, new Intl.NumberFormat(lang === 'de' ? 'de-DE' : 'en-US'));
  return formats.get(lang);
};

function bar(into, need, width = 16) {
  const filled = Math.round((into / need) * width);
  return '▰'.repeat(filled) + '▱'.repeat(width - filled);
}

module.exports = [
  {
    data: new SlashCommandBuilder().setName('rank').setDescription("Show level and XP (yours or someone else's)")
      .setContexts(InteractionContextType.Guild)
      .addUserOption((o) => o.setName('member').setDescription('Who?')),
    async execute(i) {
      if (!store.guild(i.guild.id).leveling.enabled) return fail(i, i18n.t(i18n.userLang(i), 'leveling.disabled'));
      const tt = i18n.T(i18n.guildLang(i.guild));   // Antwort ist öffentlich
      const n = nf(i18n.guildLang(i.guild));
      const user = i.options.getUser('member') ?? i.user;
      const r = leveling.rank(i.guild.id, user.id);
      const e = embed(COLORS.brand)
        .setAuthor({ name: user.displayName ?? user.username, iconURL: user.displayAvatarURL({ size: 64 }) })
        .addFields(
          { name: tt('leveling.level'), value: `**${r.level}**`, inline: true },
          { name: tt('leveling.rank'), value: r.rank ? tt('leveling.rankOf', { rank: r.rank, total: r.total }) : '–', inline: true },
          { name: tt('leveling.messages'), value: n.format(r.messages), inline: true },
          { name: tt('leveling.progress', { into: n.format(r.into), need: n.format(r.need) }), value: bar(r.into, r.need) },
        )
        .setFooter({ text: tt('leveling.total', { xp: n.format(r.xp) }) })
        .setColor(guildprefs.postColor(i.guild, COLORS.brand));
      return i.reply({ embeds: [guildprefs.applyFooter(e, i.guild)] });
    },
  },
  {
    data: new SlashCommandBuilder().setName('leaderboard').setDescription('The most active members by XP')
      .setContexts(InteractionContextType.Guild),
    async execute(i) {
      if (!store.guild(i.guild.id).leveling.enabled) return fail(i, i18n.t(i18n.userLang(i), 'leveling.disabledShort'));
      const lang = i18n.guildLang(i.guild);
      const tt = i18n.T(lang);
      const n = nf(lang);
      const list = leveling.leaderboard(i.guild.id, 10);
      const medal = ['🥇', '🥈', '🥉'];
      const e = embed(COLORS.brand).setTitle(tt('leveling.leaderboardTitle', { server: i.guild.name }))
        .setDescription(list.length
          ? list.map((u) => tt('leveling.leaderboardLine', { medal: medal[u.rank - 1] ?? `**${u.rank}.**`, user: `<@${u.userId}>`, level: u.level, xp: n.format(u.xp) })).join('\n')
          : tt('leveling.leaderboardEmpty'))
        .setColor(guildprefs.postColor(i.guild, COLORS.brand));
      return i.reply({ embeds: [guildprefs.applyFooter(e, i.guild)], allowedMentions: { parse: [] } });
    },
  },
  {
    data: new SlashCommandBuilder().setName('tag').setDescription('Show a saved text snippet (tags in the dashboard)')
      .setContexts(InteractionContextType.Guild)
      .addStringOption((o) => o.setName('name').setDescription('Which tag?').setRequired(true).setAutocomplete(true))
      .addUserOption((o) => o.setName('for').setDescription('Mention a member (optional)')),
    async autocomplete(i) {
      const q = i.options.getFocused().toLowerCase();
      const items = store.guild(i.guild.id).tags.items.filter((t) => t.name.includes(q)).slice(0, 25);
      await i.respond(items.map((t) => ({ name: t.name, value: t.name })));
    },
    async execute(i) {
      const name = i.options.getString('name', true).toLowerCase();
      const tag = store.guild(i.guild.id).tags.items.find((t) => t.name === name);
      if (!tag) return i.reply({ content: i18n.t(i18n.userLang(i), 'tags.notFound', { name }), flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] } });
      const target = i.options.getUser('for');
      return i.reply({ content: `${target ? `<@${target.id}> ` : ''}${tag.content}`.slice(0, 2000), allowedMentions: { users: target ? [target.id] : [] } });
    },
  },
];
