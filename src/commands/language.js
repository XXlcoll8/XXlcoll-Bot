// /language – Sprache des Bots auf diesem Server (general.language)
const { SlashCommandBuilder, PermissionFlagsBits, InteractionContextType } = require('discord.js');
const store = require('../lib/store');
const i18n = require('../lib/i18n');
const { ok, reply } = require('../lib/util');

module.exports = [{
  data: new SlashCommandBuilder().setName('language').setDescription('Show or change the bot language on this server')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .setContexts(InteractionContextType.Guild)
    .addStringOption((o) => o.setName('language').setDescription('New language (empty = show current)')
      .addChoices(...i18n.LANGS.map((l) => ({ name: i18n.LANG_NAMES[l] ?? l, value: l })))),
  async execute(i) {
    const cfg = store.guild(i.guild.id);
    const want = i.options.getString('language');
    if (!want) return reply(i, i18n.t(i18n.userLang(i), 'language.current', { name: i18n.LANG_NAMES[cfg.general.language] ?? cfg.general.language }));
    cfg.general.language = i18n.LANGS.includes(want) ? want : i18n.DEFAULT_LANG;
    cfg.general.languageSetAt = Date.now();
    store.save();
    store.addEvent(i.guild.id, { kind: 'dashboard', title: `🌐 ${i18n.LANG_NAMES[cfg.general.language]}`, user: null, moderator: i.user.tag, moderatorId: i.user.id, reason: null, fields: [] });
    return ok(i, i18n.t(cfg.general.language, 'language.set', { name: i18n.LANG_NAMES[cfg.general.language] }));
  },
}];
