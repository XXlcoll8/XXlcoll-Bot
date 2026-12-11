// Quellen für den Deal-Modus „self-select“: Mitglieder wählen selbst, welche Shops/Plattformen sie sehen.
// Eine Quelle bündelt Gratis-Plattformen (gamerpower.PLATFORMS-Schlüssel) und Rabatt-Shops (cheapshark.STORES-Schlüssel):
//   Gratis-Aktion  → alle Plattform-Schlüssel des Giveaways (platformKeys) → Quellen, die eine davon in `free` führen
//   Rabatt         → Steam-Angebote (steam.fetchSpecials) = 'steam'; CheapShark-Shop (storeID → Shop-Schlüssel) → Quellen mit dem Shop in `stores`
// Jeder PLATFORMS- und jeder STORES-Schlüssel gehört zu genau einer Quelle (Test in test/dealpick.js).
// Die Schlüssel stehen in gespeicherten Daten (deals.selfSelect.sources/channels/roles) – nie umbenennen.
const i18n = require('../i18n');
const { STORES } = require('./cheapshark');

/** emoji: Präfix des Kanalnamens und Symbol im Auswahlmenü (je ein Zeichen ohne Variationsselektor) */
const SOURCES = {
  steam: { label: 'Steam', emoji: '🎮', free: ['steam', 'steam-weekend'], stores: ['steam'] },
  epic: { label: 'Epic Games', emoji: '🟦', free: ['epic'], stores: ['epic'] },
  gog: { label: 'GOG', emoji: '🟣', free: ['gog'], stores: ['gog'] },
  ubisoft: { label: 'Ubisoft', emoji: '🔷', free: ['ubisoft'], stores: ['ubisoft'] },
  ea: { label: 'EA', emoji: '🟥', free: ['ea'], stores: ['ea'] },
  battlenet: { label: 'Battle.net', emoji: '🔵', free: ['battlenet'], stores: ['blizzard'] },
  itchio: { label: 'itch.io', emoji: '🎲', free: ['itchio'], stores: [] },
  humble: { label: 'Humble', emoji: '🧡', free: [], stores: ['humble'] },
  fanatical: { label: 'Fanatical', emoji: '🔥', free: [], stores: ['fanatical'] },
  gmg: { label: 'Green Man Gaming', emoji: '🟢', free: [], stores: ['gmg'] },
  gamesplanet: { label: 'Gamesplanet', emoji: '🪐', free: [], stores: ['gamesplanet'] },
  indiegala: { label: 'IndieGala', emoji: '🎪', free: [], stores: ['indiegala'] },
  gamersgate: { label: 'GamersGate', emoji: '🚪', free: [], stores: ['gamersgate'] },
  wingamestore: { label: 'WinGameStore', emoji: '🪟', free: [], stores: ['wingamestore'] },
  gamebillet: { label: 'GameBillet', emoji: '🎫', free: [], stores: ['gamebillet'] },
  'drm-free': { label: null, emoji: '🔓', free: ['drm-free'], stores: [] },
  pc: { label: null, emoji: '💻', free: ['pc'], stores: [] },
  playstation: { label: 'PlayStation', emoji: '💙', free: ['playstation'], stores: [] },
  xbox: { label: 'Xbox', emoji: '💚', free: ['xbox'], stores: [] },
  switch: { label: 'Nintendo Switch', emoji: '🔴', free: ['switch'], stores: [] },
  mobile: { label: null, emoji: '📱', free: ['mobile'], stores: [] },
};
const SOURCE_KEYS = Object.keys(SOURCES);

const isSource = (k) => typeof k === 'string' && Object.hasOwn(SOURCES, k);

/** Anzeigename einer Quelle (sprachabhängig nur bei DRM-frei / Andere PC / Mobil). */
function label(key, lang = i18n.DEFAULT_LANG) {
  if (!isSource(key)) return String(key);
  return SOURCES[key].label ?? i18n.t(lang, `deals.self.src.${key}`);
}
const emoji = (key) => (isSource(key) ? SOURCES[key].emoji : '🎁');

/** Kanalname „🎮│steam“ (Discord schreibt Textkanäle ohnehin klein). */
const channelName = (key) => `${emoji(key)}│${key}`;

/** Alle Quellen für Auswahllisten (Befehle, Dashboard). */
const list = (lang = i18n.DEFAULT_LANG) => SOURCE_KEYS.map((key) => ({ key, label: label(key, lang), emoji: SOURCES[key].emoji }));

const uniq = (arr) => [...new Set(arr)];
/** Gratis-Plattformen, die für diese Quellen abgefragt werden müssen. */
const freePlatformsFor = (keys) => uniq(keys.filter(isSource).flatMap((k) => SOURCES[k].free));
/** Rabatt-Shops, die für diese Quellen abgefragt werden müssen. */
const storesFor = (keys) => uniq(keys.filter(isSource).flatMap((k) => SOURCES[k].stores));

/** Quellen zu Gratis-Plattform-Schlüsseln (eine Aktion kann mehrere Plattformen haben). */
const sourcesOfPlatforms = (platforms) => uniq(SOURCE_KEYS.filter((k) => SOURCES[k].free.some((p) => platforms.includes(p))));
/** Quellen zu einem Rabatt-Shop-Schlüssel. */
const sourcesOfStore = (store) => SOURCE_KEYS.filter((k) => SOURCES[k].stores.includes(store));

/** CheapShark-storeID → unser Shop-Schlüssel (null = unbekannt). */
function storeKeyById(id) {
  const hit = Object.entries(STORES).find(([, s]) => s.id === String(id));
  return hit ? hit[0] : null;
}

module.exports = { SOURCES, SOURCE_KEYS, isSource, label, emoji, channelName, list, freePlatformsFor, storesFor, sourcesOfPlatforms, sourcesOfStore, storeKeyById };
