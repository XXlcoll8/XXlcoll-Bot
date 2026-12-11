// Vorschläge (/suggest, de: /vorschlag): Post im Vorschlagskanal mit 👍/👎-Knöpfen (eine Stimme je Mitglied, umschaltbar),
// optional mit Diskussions-Thread. Das Team setzt den Status (angenommen, abgelehnt, umgesetzt, wird geprüft).
const { ActionRowBuilder, ButtonBuilder, ButtonStyle, MessageFlags, PermissionFlagsBits } = require('discord.js');
const store = require('../lib/store');
const i18n = require('../lib/i18n');
const guildprefs = require('../lib/guildprefs');
const { embed, truncate } = require('../lib/util');

const MAX_KEEP = 500;
const MAX_VOTERS = 10000;
// Status-Werte (Schlüssel) stehen in gespeicherten Vorschlägen und als Choice-Werte – nie umbenennen.
// Anzeigenamen: suggestions.status.<schlüssel> in src/locales/*/community.json
const STATUS = {
  open: { color: 0x5865f2, emoji: '💡' },
  review: { color: 0xf0b232, emoji: '🔎' },
  accepted: { color: 0x23a55a, emoji: '✅' },
  done: { color: 0x2dc770, emoji: '🚀' },
  rejected: { color: 0xf23f43, emoji: '❌' },
};

const statusLabel = (status, lang = i18n.DEFAULT_LANG) => i18n.t(lang, `suggestions.status.${Object.hasOwn(STATUS, status) ? status : 'open'}`);

/** Öffentlicher Post (Sprache des Servers). guild (optional) = eigene Farbe (nur offene Vorschläge) und Fußzeile. */
function view(s, lang = i18n.DEFAULT_LANG, guild = null) {
  const tt = i18n.T(lang);
  const key = Object.hasOwn(STATUS, s.status) ? s.status : 'open';
  const st = STATUS[key];
  const e = embed(guild && key === 'open' ? guildprefs.postColor(guild, st.color) : st.color)
    .setAuthor({ name: tt('suggestions.author', { n: s.n }) })
    .setDescription(truncate(s.text, 3000))
    .addFields(
      { name: tt('suggestions.from'), value: `<@${s.authorId}>`, inline: true },
      { name: tt('suggestions.statusField'), value: `${st.emoji} ${statusLabel(key, lang)}`, inline: true },
      { name: tt('suggestions.votes'), value: `👍 ${s.up.length} · 👎 ${s.down.length}`, inline: true },
    );
  if (s.reason) e.addFields({ name: tt('suggestions.reason'), value: truncate(s.reason, 1000) });
  if (guild) guildprefs.applyFooter(e, guild);
  const closed = s.status === 'rejected' || s.status === 'done';
  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId('sug:up').setStyle(ButtonStyle.Success).setEmoji('👍').setLabel(String(s.up.length)).setDisabled(closed),
    new ButtonBuilder().setCustomId('sug:down').setStyle(ButtonStyle.Danger).setEmoji('👎').setLabel(String(s.down.length)).setDisabled(closed),
  );
  return { embeds: [e], components: [row], allowedMentions: { parse: [] } };
}

async function create(channel, member, text) {
  const gid = channel.guild.id;
  const cfg = store.guild(gid).suggestions;
  cfg.counter = (cfg.counter ?? 0) + 1;
  const s = { n: cfg.counter, authorId: member.id, text: String(text).slice(0, 2000), up: [], down: [], status: 'open', reason: null, channelId: channel.id, at: Date.now() };
  const lang = i18n.guildLang(channel.guild);
  const msg = await channel.send(view(s, lang, channel.guild));
  const list = store.suggestions(gid);
  list[msg.id] = s;
  const ids = Object.keys(list);
  if (ids.length > MAX_KEEP) for (const id of ids.sort((a, b) => list[a].at - list[b].at).slice(0, ids.length - MAX_KEEP)) delete list[id];
  store.save();
  if (cfg.threads && channel.permissionsFor(channel.guild.members.me)?.has(PermissionFlagsBits.CreatePublicThreads)) {
    await msg.startThread({ name: truncate(i18n.t(lang, 'suggestions.thread', { n: s.n, text: s.text }), 90), autoArchiveDuration: 10080 }).catch(() => {});
  }
  return { msg, s };
}

async function onButton(interaction) {
  const list = store.suggestions(interaction.guild.id);
  const id = interaction.message.id;
  const s = Object.hasOwn(list, id) ? list[id] : null;
  const say = (key) => interaction.reply({ content: i18n.t(i18n.userLang(interaction), key), flags: MessageFlags.Ephemeral });
  if (!s) return say('suggestions.unknown');
  if (s.status === 'rejected' || s.status === 'done') return say('suggestions.closed');
  const up = interaction.customId === 'sug:up';
  const uid = interaction.user.id;
  const mine = up ? s.up : s.down;
  const other = up ? s.down : s.up;
  if (mine.includes(uid)) mine.splice(mine.indexOf(uid), 1);
  else {
    if (s.up.length + s.down.length >= MAX_VOTERS) return say('suggestions.maxVotes');
    mine.push(uid);
    if (other.includes(uid)) other.splice(other.indexOf(uid), 1);
  }
  store.save();
  return interaction.update(view(s, i18n.guildLang(interaction.guild), interaction.guild));
}

function byNumber(guildId, n) {
  const list = store.suggestions(guildId);
  const id = Object.keys(list).find((k) => list[k].n === n);
  return id ? { id, s: list[id] } : null;
}

async function setStatus(guild, n, status, reason) {
  const hit = byNumber(guild.id, n);
  if (!hit) return null;
  hit.s.status = status;
  hit.s.reason = reason ? String(reason).slice(0, 1000) : null;
  store.save();
  const ch = guild.channels.cache.get(hit.s.channelId);
  const msg = ch?.isTextBased() ? await ch.messages.fetch(hit.id).catch(() => null) : null;
  if (msg) await msg.edit(view(hit.s, i18n.guildLang(guild), guild)).catch(() => {});
  return hit.s;
}

module.exports = { create, onButton, setStatus, byNumber, view, statusLabel, STATUS };
