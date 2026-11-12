const { PermissionFlagsBits, EmbedBuilder, MessageFlags } = require('discord.js');

const COLORS = {
  brand: 0x8b5cf6,
  ok: 0x22c55e,
  warn: 0xf59e0b,
  danger: 0xef4444,
  info: 0x3b82f6,
  steam: 0x1b2838,
  epic: 0x2a2a2a,
  gog: 0x86328a,
  free: 0x10b981,
};

const UNITS = { s: 1000, m: 60000, h: 3600000, d: 86400000, w: 604800000 };

/** "10m", "1h30m", "2d", "90" (Minuten) → Millisekunden; null bei ungültig. */
function parseDuration(input) {
  if (input == null) return null;
  const str = String(input).trim().toLowerCase().replace(/\s+/g, '');
  if (/^\d+$/.test(str)) return Number(str) * UNITS.m;
  const re = /(\d+)(w|d|h|m|s)/g;
  let total = 0, matched = '', m;
  while ((m = re.exec(str))) { total += Number(m[1]) * UNITS[m[2]]; matched += m[0]; }
  return matched === str && total > 0 ? total : null;
}

function formatDuration(ms) {
  const parts = [];
  for (const [label, size] of [['T', UNITS.d], ['Std', UNITS.h], ['Min', UNITS.m]]) {
    const n = Math.floor(ms / size);
    if (n) { parts.push(`${n} ${label}`); ms -= n * size; }
  }
  return parts.join(' ') || `${Math.round(ms / 1000)} Sek`;
}

function truncate(text, max) {
  if (!text) return '';
  return text.length > max ? text.slice(0, max - 1) + '…' : text;
}

const eur = new Intl.NumberFormat('de-DE', { style: 'currency', currency: 'EUR' });
const usd = new Intl.NumberFormat('de-DE', { style: 'currency', currency: 'USD' });
function money(amount, currency = 'EUR') {
  if (amount == null || Number.isNaN(Number(amount))) return '–';
  if (currency === 'EUR') return eur.format(Number(amount));
  if (currency === 'USD') return usd.format(Number(amount));
  return new Intl.NumberFormat('de-DE', { style: 'currency', currency }).format(Number(amount));
}

/** Discord-Zeitstempel <t:…:R> */
const ts = (date, style = 'R') => `<t:${Math.floor(new Date(date).getTime() / 1000)}:${style}>`;

/** Ist das Mitglied Staff (Admin / Nachrichten verwalten) oder in einer Ausnahme-Rolle? */
function isStaff(member, exemptRoles = []) {
  if (!member) return false;
  if (member.id === member.guild.ownerId) return true;
  if (member.permissions.has(PermissionFlagsBits.Administrator)) return true;
  if (member.permissions.has(PermissionFlagsBits.ManageMessages)) return true;
  return exemptRoles.some((r) => member.roles.cache.has(r));
}

/**
 * Darf `moderator` gegen `target` vorgehen, und kann der Bot es technisch?
 * Gibt einen Fehlertext zurück oder null.
 */
function checkHierarchy(moderator, target, botMember, action = 'moderieren') {
  if (!target) return null;
  if (target.id === moderator.id) return 'Du kannst dich nicht selbst ' + action + '.';
  if (target.id === target.guild.ownerId) return 'Gegen den Server-Eigentümer geht das nicht.';
  if (moderator.id !== moderator.guild.ownerId && target.roles.highest.position >= moderator.roles.highest.position) {
    return 'Dieses Mitglied hat eine gleich hohe oder höhere Rolle als du.';
  }
  if (target.roles.highest.position >= botMember.roles.highest.position) {
    return 'Meine höchste Rolle liegt nicht über der dieses Mitglieds – verschiebe die XXlcoll-Bot-Rolle nach oben.';
  }
  return null;
}

function embed(color = COLORS.brand) {
  return new EmbedBuilder().setColor(color);
}

/** Kurze, private Antwort (funktioniert auch nach deferReply). */
async function reply(interaction, content, color = COLORS.info) {
  const payload = typeof content === 'string'
    ? { embeds: [embed(color).setDescription(content)] }
    : content;
  if (interaction.deferred || interaction.replied) return interaction.editReply(payload);
  return interaction.reply({ ...payload, flags: MessageFlags.Ephemeral });
}

const ok = (i, text) => reply(i, '✅ ' + text, COLORS.ok);
const fail = (i, text) => reply(i, '❌ ' + text, COLORS.danger);

function fillTemplate(template, member) {
  return template
    .replaceAll('{user}', `<@${member.id}>`)
    .replaceAll('{name}', member.user.username)
    .replaceAll('{server}', member.guild.name)
    .replaceAll('{count}', String(member.guild.memberCount));
}

module.exports = {
  COLORS, parseDuration, formatDuration, truncate, money, ts, isStaff, checkHierarchy,
  embed, reply, ok, fail, fillTemplate,
};
