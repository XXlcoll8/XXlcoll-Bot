// Reaktionsrollen: Nachricht mit Emojis, Reaktion = Rolle bekommen.
// Modi: normal (an/aus), unique (nur eine Rolle der Nachricht), verify (nur hinzufügen, nie entfernen).
const store = require('../lib/store');
const i18n = require('../lib/i18n');
const guildprefs = require('../lib/guildprefs');
const { grantable } = require('../lib/rolepolicy');
const { embed, COLORS } = require('../lib/util');

const CUSTOM = /^<?a?:?([\w~]{2,32}):(\d{15,22})>?$/;

/** Einheitlicher Schlüssel: ID bei eigenen Emojis, sonst das Unicode-Zeichen ohne Variations-Selektor */
function emojiKey(e) {
  if (!e) return '';
  if (typeof e === 'string') {
    const m = CUSTOM.exec(e.trim());
    return m ? m[2] : e.trim().replace(/️/g, '');
  }
  return e.id ?? (e.name ?? '').replace(/️/g, '');
}

/** Prüft ein Emoji aus dem Dashboard. @returns {string|null} Fehlertext (in lang) */
function emojiError(raw, guild, lang = i18n.DEFAULT_LANG) {
  const s = String(raw ?? '').trim();
  if (!s) return i18n.t(lang, 'reactionroles.emojiMissing');
  const m = CUSTOM.exec(s);
  if (m) return guild.emojis.cache.has(m[2]) ? null : i18n.t(lang, 'reactionroles.emojiUnknown');
  if (s.length > 16 || !/\p{Extended_Pictographic}|\p{Regional_Indicator}|[#*0-9]️?⃣/u.test(s)) return i18n.t(lang, 'reactionroles.emojiInvalid');
  return null;
}

const display = (raw, guild) => {
  const m = CUSTOM.exec(String(raw).trim());
  if (!m) return String(raw).trim();
  const e = guild.emojis.cache.get(m[2]);
  return e ? e.toString() : String(raw);
};

/** Öffentliche Nachricht → Server-Sprache. */
function buildEmbed(guild, def) {
  const tt = i18n.T(i18n.guildLang(guild));
  const lines = def.pairs.map((p) => `${display(p.emoji, guild)} → <@&${p.roleId}>`);
  const hint = ['normal', 'unique', 'verify'].includes(def.mode) ? tt(`reactionroles.hint.${def.mode}`) : undefined;
  // Eigene Farbe der Nachricht bleibt; sonst Server-Farbe. Eigene Fußzeile des Servers zuletzt.
  const e = embed(def.color ?? guildprefs.postColor(guild, COLORS.brand))
    .setTitle(def.title || tt('reactionroles.defaultTitle'))
    .setDescription([def.description, lines.join('\n'), `*${hint}*`].filter(Boolean).join('\n\n').slice(0, 4000));
  return guildprefs.applyFooter(e, guild);
}

/** Postet eine neue Reaktionsrollen-Nachricht. */
async function create(channel, def) {
  const msg = await channel.send({ embeds: [buildEmbed(channel.guild, def)], allowedMentions: { parse: [] } });
  const failed = [];
  for (const p of def.pairs) {
    const m = CUSTOM.exec(p.emoji.trim());
    await msg.react(m ? m[2] : p.emoji.trim()).catch(() => failed.push(p.emoji));
  }
  const entry = { messageId: msg.id, channelId: channel.id, title: def.title, description: def.description ?? '', mode: def.mode, pairs: def.pairs, color: def.color ?? null, createdAt: Date.now() };
  store.guild(channel.guild.id).reactionRoles.messages.push(entry);
  store.save();
  return { entry, failed, url: msg.url };
}

async function remove(guild, messageId, deleteMessage) {
  const cfg = store.guild(guild.id).reactionRoles;
  const idx = cfg.messages.findIndex((m) => m.messageId === messageId);
  if (idx === -1) return false;
  const [entry] = cfg.messages.splice(idx, 1);
  store.save();
  if (deleteMessage) {
    const ch = guild.channels.cache.get(entry.channelId);
    await ch?.messages.delete(messageId).catch(() => {});
  }
  return true;
}

async function resolve(reaction, user) {
  if (user.bot || !reaction.message.guild) return null;
  const guild = reaction.message.guild;
  if (!guildprefs.enabled(guild, 'roles')) return null;   // Modul abgeschaltet: keine Rollen über Reaktionen
  const entry = store.guild(guild.id).reactionRoles.messages.find((m) => m.messageId === reaction.message.id);
  if (!entry) return null;
  const pair = entry.pairs.find((p) => emojiKey(p.emoji) === emojiKey(reaction.emoji));
  if (!pair) return null;
  const role = guild.roles.cache.get(pair.roleId);
  if (!grantable(role)) return null;   // nie Rollen mit Verwaltungs-/Moderationsrechten, auch wenn sie so gespeichert sind
  const member = await guild.members.fetch(user.id).catch(() => null);
  return member ? { entry, pair, role, member } : null;
}

async function onAdd(reaction, user) {
  const r = await resolve(reaction, user);
  if (!r) return;
  const guild = reaction.message.guild;
  if (r.entry.mode === 'unique') {
    for (const p of r.entry.pairs) {
      if (p === r.pair || !r.member.roles.cache.has(p.roleId) || !grantable(guild.roles.cache.get(p.roleId))) continue;
      await r.member.roles.remove(p.roleId, i18n.t(i18n.guildLang(guild), 'reactionroles.reasonUnique')).catch(() => {});
      const other = reaction.message.reactions.cache.find((x) => emojiKey(x.emoji) === emojiKey(p.emoji));
      await other?.users.remove(user.id).catch(() => {});
    }
  }
  if (!r.member.roles.cache.has(r.role.id)) await r.member.roles.add(r.role, i18n.t(i18n.guildLang(guild), 'reactionroles.reasonAdd')).catch(() => {});
}

async function onRemove(reaction, user) {
  const r = await resolve(reaction, user);
  if (!r || r.entry.mode === 'verify') return;
  if (r.member.roles.cache.has(r.role.id)) await r.member.roles.remove(r.role, i18n.t(i18n.guildLang(reaction.message.guild), 'reactionroles.reasonRemove')).catch(() => {});
}

module.exports = { create, remove, onAdd, onRemove, emojiKey, emojiError, buildEmbed };
