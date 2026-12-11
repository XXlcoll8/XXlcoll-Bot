// Mitspieler-Suche (/lfg): Post mit „Join“/„Leave“ (de: „Mitmachen“/„Austreten“), Liste der Mitspieler, Meldung wenn die Gruppe voll ist.
// Gespeichert in store.lfg(guildId) { messageId: { hostId, game, slots, when, note, members, channelId, closed, at } }.
// Nach 24 Stunden wird der Post geschlossen und der Eintrag gelöscht.
const { ActionRowBuilder, ButtonBuilder, ButtonStyle, MessageFlags, PermissionFlagsBits } = require('discord.js');
const store = require('../lib/store');
const i18n = require('../lib/i18n');
const guildprefs = require('../lib/guildprefs');
const { embed, COLORS, truncate, errInfo } = require('../lib/util');

const MAX_OPEN_PER_GUILD = 30;
const MAX_OPEN_PER_USER = 3;
const TTL = 24 * 3600000;

/** Öffentlicher Post (Sprache des Servers). guild (optional) = eigene Farbe und Fußzeile des Servers. */
function view(g, lang = i18n.DEFAULT_LANG, guild = null) {
  const tt = i18n.T(lang);
  const full = g.members.length >= g.slots;
  const open = guild ? guildprefs.postColor(guild, COLORS.brand) : COLORS.brand;
  const e = embed(g.closed ? 0x6b7280 : full ? COLORS.ok : open)
    .setTitle(tt('lfg.title', { game: truncate(g.game, 200), state: tt(g.closed ? 'lfg.state.closed' : full ? 'lfg.state.full' : 'lfg.state.open') }))
    .setDescription([
      g.note ? truncate(g.note, 1000) : null,
      g.when ? tt('lfg.when', { when: truncate(g.when, 100) }) : null,
      tt('lfg.slots', { have: g.members.length, slots: g.slots }),
      g.members.map((id, n) => `${n + 1}. <@${id}>${id === g.hostId ? tt('lfg.host') : ''}`).join('\n'),
    ].filter(Boolean).join('\n\n'))
    .setFooter({ text: tt(g.closed ? 'lfg.footerClosed' : 'lfg.footerOpen') });
  if (guild) guildprefs.applyFooter(e, guild);
  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId('lfg:join').setStyle(ButtonStyle.Success).setLabel(tt('lfg.join')).setEmoji('➕').setDisabled(g.closed || full),
    new ButtonBuilder().setCustomId('lfg:leave').setStyle(ButtonStyle.Secondary).setLabel(tt('lfg.leave')).setDisabled(g.closed),
    new ButtonBuilder().setCustomId('lfg:close').setStyle(ButtonStyle.Danger).setLabel(tt('lfg.close')).setDisabled(g.closed),
  );
  return { embeds: [e], components: [row], allowedMentions: { parse: [] } };
}

function openCount(guildId, userId = null) {
  return Object.values(store.lfg(guildId)).filter((g) => !g.closed && (!userId || g.hostId === userId)).length;
}

/** Neue Suche posten. errLang = Sprache der Fehlertexte (private Antwort an den Aufrufer). @returns Nachricht */
async function create(channel, member, { game, slots, when, note }, errLang = null) {
  const gid = channel.guild.id;
  const lang = i18n.guildLang(channel.guild);
  const te = i18n.T(errLang ?? lang);
  if (openCount(gid) >= MAX_OPEN_PER_GUILD) throw new Error(te('lfg.tooManyGuild', { max: MAX_OPEN_PER_GUILD }));
  if (openCount(gid, member.id) >= MAX_OPEN_PER_USER) throw new Error(te('lfg.tooManyUser', { max: MAX_OPEN_PER_USER }));
  const g = { hostId: member.id, game: String(game).slice(0, 100), slots, when: when ? String(when).slice(0, 100) : null, note: note ? String(note).slice(0, 500) : null,
    members: [member.id], channelId: channel.id, closed: false, at: Date.now() };
  const cfg = store.guild(gid).lfg;
  const role = cfg.pingRole && channel.guild.roles.cache.get(cfg.pingRole);
  const msg = await channel.send({ ...view(g, lang, channel.guild), ...(role ? { content: `<@&${role.id}>`, allowedMentions: { roles: [role.id] } } : {}) });
  store.lfg(gid)[msg.id] = g;
  store.save();
  return msg;
}

async function onButton(interaction) {
  const action = interaction.customId.split(':')[1];
  const list = store.lfg(interaction.guild.id);
  const id = interaction.message.id;
  const g = Object.hasOwn(list, id) ? list[id] : null;
  const say = (key) => interaction.reply({ content: i18n.t(i18n.userLang(interaction), key), flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] } });
  if (!g || g.closed) return say('lfg.over');
  const uid = interaction.user.id;
  if (action === 'join') {
    if (g.members.includes(uid)) return say('lfg.already');
    if (g.members.length >= g.slots) return say('lfg.full');
    g.members.push(uid);
  } else if (action === 'leave') {
    if (uid === g.hostId) return say('lfg.hostLeave');
    if (!g.members.includes(uid)) return say('lfg.notIn');
    g.members = g.members.filter((x) => x !== uid);
  } else if (action === 'close') {
    const team = interaction.member.permissionsIn(interaction.channel).has(PermissionFlagsBits.ManageMessages);
    if (uid !== g.hostId && !team) return say('lfg.closeDenied');
    g.closed = true;
  } else return say('lfg.unknown');
  store.save();
  const lang = i18n.guildLang(interaction.guild);
  await interaction.update(view(g, lang, interaction.guild));
  if (action === 'join' && g.members.length >= g.slots) {
    const content = i18n.t(lang, 'lfg.groupFull', { game: truncate(g.game, 100), members: g.members.map((x) => `<@${x}>`).join(' ') });
    await interaction.message.reply({ content, allowedMentions: { users: g.members } }).catch(() => {});
  }
}

/** Alte Suchen schließen und vergessen (stündlich). */
async function sweep(client) {
  const now = Date.now();
  for (const guild of client.guilds.cache.values()) {
    const list = store.lfg(guild.id);
    for (const [mid, g] of Object.entries(list)) {
      if (now - g.at < TTL) continue;
      if (!g.closed) {
        g.closed = true;
        const ch = guild.channels.cache.get(g.channelId);
        const msg = ch?.isTextBased() ? await ch.messages.fetch(mid).catch(() => null) : null;
        if (msg) await msg.edit(view(g, i18n.guildLang(guild), guild)).catch(() => {});
      }
      delete list[mid];
    }
  }
  store.save();
}

function start(client) {
  setInterval(() => sweep(client).catch((err) => console.error('[lfg]', errInfo(err))), 3600000).unref?.();
}

module.exports = { create, onButton, view, sweep, start, MAX_OPEN_PER_USER };
