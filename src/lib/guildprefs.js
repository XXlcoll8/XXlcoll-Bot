// Server-Einstellungen, die viele Bereiche brauchen: Region/Währung, Zeitzone, eigene Farbe/Fußzeile, abgeschaltete Module.
// Gespeichert in store.guild(id).general (siehe GUILD_DEFAULTS).
const store = require('./store');
const { COLORS } = require('./util');

/**
 * Shop-Regionen. cc = Steam-Ländercode, country = Epic-Land, currency = Anzeigewährung, tz = Vorschlag für die Zeitzone.
 * Steam rechnet in der Türkei und in Argentinien in USD ab, daher currency USD.
 */
const REGIONS = {
  us: { cc: 'us', country: 'US', currency: 'USD', tz: 'America/New_York' },
  gb: { cc: 'gb', country: 'GB', currency: 'GBP', tz: 'Europe/London' },
  ca: { cc: 'ca', country: 'CA', currency: 'CAD', tz: 'America/Toronto' },
  au: { cc: 'au', country: 'AU', currency: 'AUD', tz: 'Australia/Sydney' },
  de: { cc: 'de', country: 'DE', currency: 'EUR', tz: 'Europe/Berlin' },
  at: { cc: 'at', country: 'AT', currency: 'EUR', tz: 'Europe/Vienna' },
  ch: { cc: 'ch', country: 'CH', currency: 'CHF', tz: 'Europe/Zurich' },
  fr: { cc: 'fr', country: 'FR', currency: 'EUR', tz: 'Europe/Paris' },
  es: { cc: 'es', country: 'ES', currency: 'EUR', tz: 'Europe/Madrid' },
  it: { cc: 'it', country: 'IT', currency: 'EUR', tz: 'Europe/Rome' },
  nl: { cc: 'nl', country: 'NL', currency: 'EUR', tz: 'Europe/Amsterdam' },
  pl: { cc: 'pl', country: 'PL', currency: 'PLN', tz: 'Europe/Warsaw' },
  br: { cc: 'br', country: 'BR', currency: 'BRL', tz: 'America/Sao_Paulo' },
  tr: { cc: 'tr', country: 'TR', currency: 'USD', tz: 'Europe/Istanbul' },
  in: { cc: 'in', country: 'IN', currency: 'INR', tz: 'Asia/Kolkata' },
};

/** Discord-Locale des Servers (preferredLocale) → Region. */
const LOCALE_REGION = {
  'en-US': 'us', 'en-GB': 'gb', de: 'de', fr: 'fr', 'es-ES': 'es', 'es-419': 'us', it: 'it', nl: 'nl', pl: 'pl',
  'pt-BR': 'br', tr: 'tr', hi: 'in',
};

/** Module, die ein Server abschalten kann (Schlüssel in general.disabled). */
const MODULES = ['deals', 'moderation', 'protection', 'antinuke', 'welcome', 'leveling', 'roles', 'tickets', 'giveaways', 'community', 'starboard', 'socials', 'voice', 'counters', 'scheduler', 'autoresponder', 'modmail', 'invites', 'birthdays', 'utility'];

const cfg = (guildOrId) => store.guild(typeof guildOrId === 'string' ? guildOrId : guildOrId.id).general;

function regionKey(guildOrId) { const r = cfg(guildOrId).region; return Object.hasOwn(REGIONS, r) ? r : 'us'; }
function region(guildOrId) { return REGIONS[regionKey(guildOrId)]; }

function validTimezone(tz) {
  if (typeof tz !== 'string' || !tz || tz.length > 64) return false;
  try { new Intl.DateTimeFormat('en', { timeZone: tz }); return true; } catch { return false; }
}
function timezone(guildOrId) { const tz = cfg(guildOrId).timezone; return validTimezone(tz) ? tz : 'UTC'; }

/** Eigene Farbe des Servers oder fallback. */
function color(guildOrId, fallback = COLORS.brand) {
  const c = cfg(guildOrId).color;
  return Number.isInteger(c) && c >= 0 && c <= 0xffffff ? c : fallback;
}
function footer(guildOrId) { const f = cfg(guildOrId).footer; return typeof f === 'string' && f.trim() ? f.trim().slice(0, 200) : null; }

/** Ist das Modul auf diesem Server an? */
function enabled(guildOrId, mod) {
  if (!guildOrId) return true;
  return !cfg(guildOrId).disabled?.includes(mod);
}

const STATUS = new Set([COLORS.ok, COLORS.danger, COLORS.warn]);
/** Farbe für einen öffentlichen Post: eigene Server-Farbe ersetzt alles außer Status-Farben (ok/warn/danger). */
function postColor(guildOrId, wanted = COLORS.brand) {
  if (STATUS.has(wanted)) return wanted;
  return color(guildOrId, wanted);
}

/** Eigene Fußzeile an ein Embed hängen (bestehende Fußzeile bleibt davor). Gibt das Embed zurück. */
function applyFooter(embed, guildOrId) {
  const f = footer(guildOrId);
  if (!f) return embed;
  const cur = embed.data?.footer;
  const text = cur?.text ? `${cur.text} · ${f}` : f;
  embed.setFooter({ text: text.slice(0, 2048), iconURL: cur?.icon_url });
  return embed;
}

/** Embed + Farbe + Fußzeile für einen öffentlichen Post auf diesem Server. Fußzeile erst nach setFooter anderer Texte setzen → applyFooter. */
function postEmbed(guildOrId, wanted = COLORS.brand) {
  const { embed } = require('./util');
  return embed(postColor(guildOrId, wanted));
}

/** Startwerte für einen neu beigetretenen Server aus seiner Discord-Locale. */
function defaultsFromLocale(locale) {
  const r = LOCALE_REGION[locale] ?? 'us';
  return { region: r, timezone: REGIONS[r].tz };
}

module.exports = {
  REGIONS, MODULES, LOCALE_REGION, region, regionKey, timezone, validTimezone, color, footer, enabled, postColor, applyFooter, postEmbed, defaultsFromLocale,
};
