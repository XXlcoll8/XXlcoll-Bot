// Gemeinschaft: /lfg (Mitspieler-Suche), /suggest, /remind (de: /lfg, /vorschlag, /erinnerung)
const { SlashCommandBuilder, InteractionContextType, PermissionFlagsBits: P, MessageFlags } = require('discord.js');
const store = require('../lib/store');
const i18n = require('../lib/i18n');
const guildprefs = require('../lib/guildprefs');
const lfg = require('../modules/lfg');
const suggestions = require('../modules/suggestions');
const reminders = require('../modules/reminders');
const { embed, COLORS, ok, fail, truncate, parseDuration, formatDuration, channelProblem, cooldownMap } = require('../lib/util');

const cooldown = cooldownMap(10 * 60000, 2000);
const wait = (i, key, ms, lang) => {
  const left = cooldown.left(`${key}:${i.guild?.id}:${i.user.id}`, ms);
  if (left) return i18n.t(lang, 'community.wait', { count: Math.ceil(left / 1000) });
  cooldown.mark(`${key}:${i.guild?.id}:${i.user.id}`);
  return null;
};

/**
 * Zeitzone für die Uhrzeit einer Erinnerung: die des Servers, auf dem sie angelegt wurde (nur solange der Bot dort ist),
 * sonst UTC (Erinnerungen aus der DM).
 */
function reminderTz(client, r) {
  if (r.guildId && client?.guilds?.cache?.has(r.guildId)) return guildprefs.timezone(r.guildId);
  return 'UTC';
}
const tzLabel = (tz) => (tz === 'UTC' ? 'UTC' : `(${tz.split('/').pop().replaceAll('_', ' ')})`);

const lfgCmd = {
  data: new SlashCommandBuilder().setName('lfg').setDescription('Find teammates – others click "Join"')
    .setContexts(InteractionContextType.Guild)
    .addStringOption((o) => o.setName('game').setDescription('Which game?').setRequired(true).setMaxLength(100))
    .addIntegerOption((o) => o.setName('slots').setDescription('How many players in total (including you)?').setRequired(true).setMinValue(2).setMaxValue(25))
    .addStringOption((o) => o.setName('when').setDescription('e.g. "now", "today 8 pm"').setMaxLength(100))
    .addStringOption((o) => o.setName('info').setDescription('Mode, rank, platform …').setMaxLength(500)),
  async execute(i) {
    const lang = i18n.userLang(i);
    const cfg = store.guild(i.guild.id).lfg;
    const channel = (cfg.channelId && i.guild.channels.cache.get(cfg.channelId)) || i.channel;
    const denied = channelProblem(i.member, channel, ['ViewChannel', 'SendMessages'], lang);
    if (denied) return fail(i, denied);
    if (!channel.permissionsFor(i.guild.members.me)?.has([P.ViewChannel, P.SendMessages, P.EmbedLinks])) return fail(i, i18n.t(lang, 'community.botCantWrite', { channel: channel.id }));
    const slow = wait(i, 'lfg', 60000, lang);
    if (slow) return fail(i, slow);
    try {
      const msg = await lfg.create(channel, i.member, { game: i.options.getString('game', true), slots: i.options.getInteger('slots', true), when: i.options.getString('when'), note: i.options.getString('info') }, lang);
      return ok(i, i18n.t(lang, 'lfg.started', { url: msg.url }));
    } catch (err) {
      return fail(i, err.message);
    }
  },
};

// Auswahlnamen englisch (Grundsprache); deutsch über commands.suggest in src/locales/de/community.json
const STATUS_CHOICES = Object.entries(suggestions.STATUS).filter(([k]) => k !== 'open')
  .map(([value, s]) => ({ name: `${s.emoji} ${suggestions.statusLabel(value, i18n.DEFAULT_LANG)}`, value }));

const suggestCmd = {
  data: new SlashCommandBuilder().setName('suggest').setDescription('Submit suggestions for the server and vote on them')
    .setContexts(InteractionContextType.Guild)
    .addSubcommand((s) => s.setName('new').setDescription('Submit a new suggestion')
      .addStringOption((o) => o.setName('text').setDescription('What do you suggest?').setRequired(true).setMinLength(10).setMaxLength(1500)))
    .addSubcommand((s) => s.setName('status').setDescription('Set the status (team)')
      .addIntegerOption((o) => o.setName('number').setDescription('Number of the suggestion').setRequired(true).setMinValue(1))
      .addStringOption((o) => o.setName('status').setDescription('New status').setRequired(true).addChoices(...STATUS_CHOICES))
      .addStringOption((o) => o.setName('reason').setDescription('Reason (shown on the suggestion)').setMaxLength(1000))),
  async execute(i) {
    const lang = i18n.userLang(i);
    const tt = i18n.T(lang);
    const cfg = store.guild(i.guild.id).suggestions;
    const sub = i.options.getSubcommand();
    if (sub === 'status') {
      if (i.user.id !== i.guild.ownerId && !i.member.permissions.has(P.ManageGuild)) return fail(i, tt('suggestions.teamOnly'));
      const s = await suggestions.setStatus(i.guild, i.options.getInteger('number', true), i.options.getString('status', true), i.options.getString('reason'));
      return s ? ok(i, tt('suggestions.statusSet', { n: s.n, status: suggestions.statusLabel(s.status, lang) })) : fail(i, tt('suggestions.notFound'));
    }
    const channel = cfg.channelId && i.guild.channels.cache.get(cfg.channelId);
    if (!channel?.isTextBased()) return fail(i, tt('suggestions.noChannel'));
    if (!channel.permissionsFor(i.guild.members.me)?.has([P.ViewChannel, P.SendMessages, P.EmbedLinks])) return fail(i, tt('community.botCantWrite', { channel: channel.id }));
    if (!channel.permissionsFor(i.member)?.has(P.ViewChannel)) return fail(i, tt('suggestions.cantSee'));
    const slow = wait(i, 'sug', 120000, lang);
    if (slow) return fail(i, slow);
    const { msg, s } = await suggestions.create(channel, i.member, i.options.getString('text', true));
    return ok(i, tt('suggestions.submitted', { n: s.n, url: msg.url }));
  },
};

const remindCmd = {
  data: new SlashCommandBuilder().setName('remind').setDescription('Get reminded of something later')
    .setContexts(InteractionContextType.Guild, InteractionContextType.BotDM)
    .addSubcommand((s) => s.setName('new').setDescription('New reminder')
      .addStringOption((o) => o.setName('when').setDescription('In how long? e.g. 30m, 2h, 1d12h').setRequired(true).setMaxLength(20))
      .addStringOption((o) => o.setName('text').setDescription('About what?').setRequired(true).setMaxLength(500))
      .addBooleanOption((o) => o.setName('private').setDescription('By direct message instead of here in the channel')))
    .addSubcommand((s) => s.setName('list').setDescription('Your open reminders'))
    .addSubcommand((s) => s.setName('delete').setDescription('Delete a reminder')
      .addStringOption((o) => o.setName('id').setDescription('Which one?').setRequired(true).setAutocomplete(true))),
  async execute(i) {
    const lang = i18n.userLang(i);
    const tt = i18n.T(lang);
    const sub = i.options.getSubcommand();
    if (sub === 'new') {
      const ms = parseDuration(i.options.getString('when', true));
      const dm = !i.guild || Boolean(i.options.getBoolean('private'));
      try {
        // Sprache am Datensatz merken: die Erinnerung kommt später in der Sprache, in der sie bestellt wurde
        const r = reminders.add({ userId: i.user.id, guildId: i.guild?.id ?? null, channelId: i.channelId, ms, text: i.options.getString('text', true), dm, lang });
        return ok(i, tt(dm ? 'reminders.setDm' : 'reminders.setHere', { time: `<t:${Math.floor(r.at / 1000)}:R>`, duration: formatDuration(ms, lang) }));
      } catch (err) {
        return fail(i, err.message);
      }
    }
    if (sub === 'delete') {
      return reminders.remove(i.user.id, i.options.getString('id', true)) ? ok(i, tt('reminders.deleted')) : fail(i, tt('reminders.notFound'));
    }
    const list = reminders.mine(i.user.id);
    if (!list.length) return fail(i, tt('reminders.none'));
    const e = embed(COLORS.brand).setTitle(tt('reminders.listTitle'))
      .setDescription(list.map(([id, r]) => `\`${id}\` <t:${Math.floor(r.at / 1000)}:R> – ${truncate(r.text, 120)}`).join('\n'));
    return i.reply({ embeds: [e], flags: MessageFlags.Ephemeral });
  },
  async autocomplete(i) {
    const locale = i18n.userLang(i) === 'de' ? 'de-DE' : 'en-GB';
    return i.respond(reminders.mine(i.user.id).slice(0, 25).map(([id, r]) => {
      const tz = reminderTz(i.client, r);
      return { name: truncate(`${new Date(r.at).toLocaleString(locale, { timeZone: tz, dateStyle: 'short', timeStyle: 'short' })} ${tzLabel(tz)} – ${r.text}`, 100), value: id };
    }));
  },
};

module.exports = [lfgCmd, suggestCmd, remindCmd];
module.exports.reminderTz = reminderTz;
