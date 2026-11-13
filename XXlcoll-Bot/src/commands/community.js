// Community: /rang, /rangliste, /tag
const { SlashCommandBuilder, InteractionContextType, MessageFlags } = require('discord.js');
const store = require('../lib/store');
const leveling = require('../modules/leveling');
const { embed, COLORS, fail } = require('../lib/util');

const nf = new Intl.NumberFormat('de-DE');

function bar(into, need, width = 16) {
  const filled = Math.round((into / need) * width);
  return '▰'.repeat(filled) + '▱'.repeat(width - filled);
}

module.exports = [
  {
    data: new SlashCommandBuilder().setName('rang').setDescription('Zeigt Level und XP (deins oder von jemand anderem)')
      .setContexts(InteractionContextType.Guild)
      .addUserOption((o) => o.setName('mitglied').setDescription('Wer?')),
    async execute(i) {
      if (!store.guild(i.guild.id).leveling.enabled) return fail(i, 'Das Level-System ist auf diesem Server aus (Dashboard → Level-System).');
      const user = i.options.getUser('mitglied') ?? i.user;
      const r = leveling.rank(i.guild.id, user.id);
      const e = embed(COLORS.brand)
        .setAuthor({ name: user.displayName ?? user.username, iconURL: user.displayAvatarURL({ size: 64 }) })
        .addFields(
          { name: 'Level', value: `**${r.level}**`, inline: true },
          { name: 'Rang', value: r.rank ? `#${r.rank} von ${r.total}` : '–', inline: true },
          { name: 'Nachrichten', value: nf.format(r.messages), inline: true },
          { name: `Fortschritt · ${nf.format(r.into)} / ${nf.format(r.need)} XP`, value: bar(r.into, r.need) },
        )
        .setFooter({ text: `Gesamt ${nf.format(r.xp)} XP` });
      return i.reply({ embeds: [e] });
    },
  },
  {
    data: new SlashCommandBuilder().setName('rangliste').setDescription('Die aktivsten Mitglieder nach XP')
      .setContexts(InteractionContextType.Guild),
    async execute(i) {
      if (!store.guild(i.guild.id).leveling.enabled) return fail(i, 'Das Level-System ist auf diesem Server aus.');
      const list = leveling.leaderboard(i.guild.id, 10);
      const medal = ['🥇', '🥈', '🥉'];
      const e = embed(COLORS.brand).setTitle(`🏆 Rangliste · ${i.guild.name}`)
        .setDescription(list.length
          ? list.map((u) => `${medal[u.rank - 1] ?? `**${u.rank}.**`} <@${u.userId}> · Level **${u.level}** · ${nf.format(u.xp)} XP`).join('\n')
          : 'Noch niemand hat XP gesammelt.');
      return i.reply({ embeds: [e], allowedMentions: { parse: [] } });
    },
  },
  {
    data: new SlashCommandBuilder().setName('tag').setDescription('Zeigt einen gespeicherten Text-Baustein (Tags im Dashboard)')
      .setContexts(InteractionContextType.Guild)
      .addStringOption((o) => o.setName('name').setDescription('Welcher Tag?').setRequired(true).setAutocomplete(true))
      .addUserOption((o) => o.setName('fuer').setDescription('Mitglied erwähnen (optional)')),
    async autocomplete(i) {
      const q = i.options.getFocused().toLowerCase();
      const items = store.guild(i.guild.id).tags.items.filter((t) => t.name.includes(q)).slice(0, 25);
      await i.respond(items.map((t) => ({ name: t.name, value: t.name })));
    },
    async execute(i) {
      const name = i.options.getString('name', true).toLowerCase();
      const tag = store.guild(i.guild.id).tags.items.find((t) => t.name === name);
      if (!tag) return i.reply({ content: `❌ Tag „${name}“ gibt es nicht. Tags legst du im Dashboard an.`, flags: MessageFlags.Ephemeral });
      const target = i.options.getUser('fuer');
      return i.reply({ content: `${target ? `<@${target.id}> ` : ''}${tag.content}`.slice(0, 2000), allowedMentions: { users: target ? [target.id] : [] } });
    },
  },
];
