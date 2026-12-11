// /feedback – Feedback, Frage oder Fehlermeldung an den App-Besitzer (DM mit Antwort-Knöpfen, Verlauf in features/feedback.js).
// Bremse: 3 je Nutzer und Stunde, 30 je Stunde insgesamt (gemeinsam mit dem Dashboard und Nachfragen).
const { SlashCommandBuilder, InteractionContextType, ActionRowBuilder, ButtonBuilder, ButtonStyle, MessageFlags } = require('discord.js');
const i18n = require('../lib/i18n');
const { embed, COLORS, errInfo, fail } = require('../lib/util');
const fb = require('../features/feedback');

function supportUrl() {
  const u = process.env.SUPPORT_URL?.trim();
  return u && /^https:\/\/[^\s]+$/i.test(u) ? u : null;
}

/** Embed für den Besitzer (rein, testbar) – ältere Form, baut eine Anfrage nur für die Vorschau. */
function buildFeedback({ text, user, guild, guildId, lang, type = 'feedback', id = 0, source = 'command' }) {
  return fb.ownerEmbed({
    id, type, source, lang, status: 'open', userId: String(user.id), userTag: user.tag ?? user.username,
    guildId: guild?.id ?? guildId ?? null, guildName: guild?.name ?? null, messages: [{ from: 'user', text: String(text ?? ''), at: Date.now() }],
  });
}

module.exports = [{
  data: new SlashCommandBuilder().setName('feedback').setDescription('Send feedback, a question or a bug report to the bot developer')
    .setContexts(InteractionContextType.Guild, InteractionContextType.BotDM)
    .addStringOption((o) => o.setName('text').setDescription('Your message (10-1500 characters)').setRequired(true).setMinLength(10).setMaxLength(1500))
    .addStringOption((o) => o.setName('type').setDescription('What is it about? (default: feedback)')
      .addChoices({ name: 'Feedback', value: 'feedback' }, { name: 'Question', value: 'question' }, { name: 'Bug report', value: 'bug' })),
  async execute(i, client = i.client) {
    const lang = i18n.userLang(i);
    const t = i18n.T(lang);
    const text = (i.options.getString('text') ?? '').trim();
    const rawType = i.options.getString('type');
    const type = fb.TYPES.includes(rawType) ? rawType : 'feedback';
    if (text.length < fb.MIN_TEXT) return fail(i, t('feedback.tooShort'));
    const limit = fb.allow(i.user.id);
    if (limit) return fail(i, t(limit === 'user' ? 'feedback.limitUser' : 'feedback.limitTotal'));
    await i.deferReply({ flags: MessageFlags.Ephemeral });   // Besitzer nachladen + DM kann dauern
    let item;
    try {
      item = fb.create({ user: i.user, type, text, lang, guild: i.guild ?? null, guildId: i.guildId ?? null, source: 'command' });
    } catch (err) {
      console.error('[feedback]', errInfo(err));
      return fail(i, t('feedback.failed'));
    }
    // Auch wenn die DM an den Besitzer scheitert, liegt die Anfrage im Posteingang des Dashboards
    await fb.notifyOwner(client, item);
    const ownerId = await fb.ownerId(client);
    const lines = [`✅ ${t('feedback.sent')}`, t('feedback.sentId', { id: item.id })];
    if (ownerId) lines.push(t('feedback.directDm', { owner: `<@${ownerId}>` }));
    const url = supportUrl();
    if (url) lines.push(t('feedback.support', { url }));
    const payload = { embeds: [embed(COLORS.ok).setDescription(lines.join('\n'))], allowedMentions: { parse: [] } };
    if (url) payload.components = [new ActionRowBuilder().addComponents(new ButtonBuilder().setStyle(ButtonStyle.Link).setURL(url).setLabel(t('feedback.supportButton')))];
    return i.editReply(payload);
  },
}];

module.exports.allow = fb.allow;
module.exports.buildFeedback = buildFeedback;
module.exports._reset = fb._reset;
