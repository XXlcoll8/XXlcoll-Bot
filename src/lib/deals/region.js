// Shop-Region für Deal-Abrufe: auf einem Server dessen Einstellung (general.region), in der DM aus der Discord-Sprache
// des Nutzers (guildprefs.LOCALE_REGION, sonst us). Liefert immer { key, cc, country, currency, tz }.
const guildprefs = require('../guildprefs');

const { REGIONS } = guildprefs;

/** Region-Schlüssel → Region (unbekannt → fallback, Standard us). */
function byKey(key, fallback = 'us') {
  const k = typeof key === 'string' && Object.hasOwn(REGIONS, key) ? key : fallback;
  return { key: k, ...REGIONS[k] };
}

/** Region aus einer Discord-Locale (z. B. 'de' → de, 'en-GB' → gb, unbekannt → us). */
function fromLocale(locale) {
  return byKey(Object.hasOwn(guildprefs.LOCALE_REGION, locale ?? '') ? guildprefs.LOCALE_REGION[locale] : 'us');
}

/** Region eines Servers (Objekt oder ID). */
function ofGuild(guildOrId) {
  return byKey(guildprefs.regionKey(guildOrId));
}

/** Region für eine Interaktion: Server-Einstellung, in der DM (oder Server ohne Bot) die Locale des Nutzers. */
function forInteraction(i) {
  return i?.guild ? ofGuild(i.guild) : fromLocale(i?.locale);
}

/** Steam-Ländercode (cc) → Region (für Währungs-Rückfall); unbekannt → null. */
function byCc(cc) {
  const c = String(cc ?? '').toLowerCase();
  const key = Object.keys(REGIONS).find((k) => REGIONS[k].cc === c);
  return key ? byKey(key) : null;
}

const displayNames = new Map();
/** Ländername in der Sprache des Posts, z. B. ('de', 'de') → „Deutschland“, ('us', 'en') → „United States“. */
function countryName(cc, lang = 'en') {
  const code = String(cc ?? '').toUpperCase();
  if (!/^[A-Z]{2}$/.test(code)) return code || '?';
  const loc = lang === 'de' ? 'de' : 'en';
  try {
    if (!displayNames.has(loc)) displayNames.set(loc, new Intl.DisplayNames([loc], { type: 'region' }));
    return displayNames.get(loc).of(code) ?? code;
  } catch { return code; }
}

module.exports = { byKey, byCc, fromLocale, ofGuild, forInteraction, countryName, REGIONS };
