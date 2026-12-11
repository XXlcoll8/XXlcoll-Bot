const { PermissionFlagsBits, EmbedBuilder, MessageFlags, escapeMarkdown } = require('discord.js');
const { permName } = require('./permissions');
const i18n = require('./i18n');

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

/** 90061000 → „1 d 1 h 1 min“ (en) bzw. „1 T 1 Std 1 Min“ (de). */
function formatDuration(ms, lang = i18n.DEFAULT_LANG) {
  const parts = [];
  for (const [unit, size] of [['d', UNITS.d], ['h', UNITS.h], ['m', UNITS.m]]) {
    const n = Math.floor(ms / size);
    if (n) { parts.push(`${n} ${i18n.t(lang, 'core.duration.' + unit)}`); ms -= n * size; }
  }
  return parts.join(' ') || `${Math.round(ms / 1000)} ${i18n.t(lang, 'core.duration.s')}`;
}

function truncate(text, max) {
  if (!text) return '';
  return text.length > max ? text.slice(0, max - 1) + '…' : text;
}

const moneyFormats = new Map();
/** Preis formatieren; lang 'en' → „€19.99“ statt „19,99 €“. */
function money(amount, currency = 'EUR', lang = 'de') {
  if (amount == null || Number.isNaN(Number(amount))) return '–';
  const key = `${lang}:${currency}`;
  if (!moneyFormats.has(key)) moneyFormats.set(key, new Intl.NumberFormat(lang === 'en' ? 'en-US' : 'de-DE', { style: 'currency', currency }));
  return moneyFormats.get(key).format(Number(amount));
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
 * Gibt einen Fehlertext (in `lang`) zurück oder null. Der 4. Parameter (früher das Verb) wird nicht mehr genutzt.
 */
function checkHierarchy(moderator, target, botMember, _action, lang = i18n.DEFAULT_LANG) {
  if (!target) return null;
  const t = i18n.T(lang);
  if (target.id === moderator.id) return t('core.hierarchy.self');
  if (target.id === target.guild.ownerId) return t('core.hierarchy.owner');
  if (moderator.id !== moderator.guild.ownerId && target.roles.highest.position >= moderator.roles.highest.position) {
    return t('core.hierarchy.higher');
  }
  if (target.roles.highest.position >= botMember.roles.highest.position) return t('core.hierarchy.bot');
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

/**
 * Namen von Nutzern gefahrlos in Bot-Nachrichten einsetzen: Markdown wirkungslos machen – auch eckige und runde
 * Klammern, damit aus einem Spitznamen wie „[Nitro](https://…)“ kein maskierter Link wird, den der Bot postet.
 */
function safeName(text) {
  return escapeMarkdown(String(text ?? ''), { heading: true, bulletedList: true, numberedList: true })
    .replace(/[[\]()]/g, '\\$&');
}

/** Für Konsolen-Logs: Steuerzeichen (Zeilenumbruch, ESC …) entfernen, damit Namen keine Log-Zeilen fälschen können. */
function cleanLog(text, max = 100) {
  return String(text ?? '').replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, ' ').slice(0, max);
}

/**
 * Fehler als eine Log-Zeile: nur Code, Status und Text. Nie das ganze Fehlerobjekt loggen – ein DiscordAPIError
 * enthält `url` (bei Interaktionen samt Token, 15 Minuten gültig) und `requestBody`.
 */
function errInfo(err) {
  const parts = [];
  if (err?.code !== undefined) parts.push(`code=${cleanLog(err.code, 40)}`);
  if (err?.status !== undefined) parts.push(`status=${cleanLog(err.status, 10)}`);
  parts.push(cleanLog(err?.message ?? err, 500));
  return parts.join(' ');
}

/**
 * Kann der Bot in diesem Kanal senden? Vorab-Prüfung für häufige Sendewege: Ohne sie erzeugt jeder Versuch in einem
 * Kanal ohne Rechte eine abgelehnte Anfrage (403) – zu viele davon, und Discord sperrt den Bot für alle Server.
 */
function botCanSend(channel, { embeds = false, history = false } = {}) {
  const me = channel?.guild?.members.me;
  if (!me || me.isCommunicationDisabled?.()) return false;
  const need = [PermissionFlagsBits.ViewChannel, channel.isThread?.() ? PermissionFlagsBits.SendMessagesInThreads : PermissionFlagsBits.SendMessages];
  if (embeds) need.push(PermissionFlagsBits.EmbedLinks);
  if (history) need.push(PermissionFlagsBits.ReadMessageHistory);
  return Boolean(channel.permissionsFor(me)?.has(need));
}

/**
 * Fehlen dem Mitglied in GENAU DIESEM Kanal Rechte? Discord prüft die Berechtigung eines Befehls nur in dem Kanal, in
 * dem er eingegeben wird – ein Kanal aus einer Option muss deshalb selbst geprüft werden, sonst handelt der Bot dort
 * stellvertretend für jemanden, der es selbst nicht dürfte. `perms` = Namen aus PermissionFlagsBits. Fehlertext oder null.
 */
function channelProblem(member, channel, perms, lang = i18n.DEFAULT_LANG) {
  if (!channel?.permissionsFor) return i18n.t(lang, 'core.channelNotFound');
  const names = perms.map((p) => (p === 'SendMessages' && channel.isThread?.() ? 'SendMessagesInThreads' : p));
  const have = channel.permissionsFor(member);
  const missing = have ? names.filter((p) => !have.has(PermissionFlagsBits[p])) : names;
  if (!missing.length) return null;
  return i18n.t(lang, 'core.channelMissing', { channel: channel.id, perms: missing.map((p) => permName(p, lang)).join(', ') });
}

/**
 * Abklingzeiten im Arbeitsspeicher: left(key, ms) = verbleibende Millisekunden (0 = frei), mark(key) merkt „jetzt“.
 * Räumt sich selbst auf – ab `maxKeys` Einträgen fliegt alles raus, was älter als `maxAgeMs` ist (höchstens 1× pro Minute).
 */
function cooldownMap(maxAgeMs = 3600000, maxKeys = 5000) {
  const map = new Map();
  let pruned = 0;
  return {
    left(key, ms, now = Date.now()) {
      const t = map.get(key);
      return t !== undefined && now - t < ms ? ms - (now - t) : 0;
    },
    mark(key, now = Date.now()) {
      map.set(key, now);
      if (map.size > maxKeys && now - pruned >= 60000) {
        pruned = now;
        for (const [k, t] of map) if (now - t > maxAgeMs) map.delete(k);
      }
    },
    get size() { return map.size; },
  };
}

function fillTemplate(template, member) {
  return template
    .replaceAll('{user}', `<@${member.id}>`)
    .replaceAll('{name}', safeName(member.user.username))
    .replaceAll('{server}', member.guild.name)
    .replaceAll('{count}', String(member.guild.memberCount));
}

module.exports = {
  COLORS, parseDuration, formatDuration, truncate, money, ts, isStaff, checkHierarchy,
  embed, reply, ok, fail, fillTemplate, safeName, cleanLog, errInfo, botCanSend, channelProblem, cooldownMap,
};
