// GamerPower: Gratis-Spiele (Giveaways) über alle Plattformen – Steam, Epic, GOG, Ubisoft, EA,
// itch.io, Battle.net, PlayStation, Xbox, Switch, Mobile. Schlüssellose öffentliche API.
const { getJSON } = require('../http');

/** Unsere Plattform-Schlüssel → GamerPower-Plattformkennungen */
const PLATFORMS = {
  epic: { label: 'Epic Games', gp: ['epic-games-store'] },
  steam: { label: 'Steam', gp: ['steam'] },
  gog: { label: 'GOG', gp: ['gog'] },
  ubisoft: { label: 'Ubisoft Connect', gp: ['ubisoft'] },
  ea: { label: 'EA App', gp: ['origin'] },
  itchio: { label: 'itch.io', gp: ['itchio'] },
  battlenet: { label: 'Battle.net', gp: ['battlenet'] },
  'drm-free': { label: 'DRM-frei', gp: ['drm-free'] },
  playstation: { label: 'PlayStation', gp: ['ps4', 'ps5'] },
  xbox: { label: 'Xbox', gp: ['xbox-one', 'xbox-series-xs', 'xbox-360'] },
  switch: { label: 'Nintendo Switch', gp: ['switch'] },
  mobile: { label: 'Android / iOS', gp: ['android', 'ios'] },
  pc: { label: 'Andere PC-Launcher', gp: ['pc'] },  // Stove, Rockstar, Bethesda, VR-Shops … (kein eigener Store-Eintrag bei GamerPower)
  // Kein GamerPower-Eintrag: Steam-„Free Weekends“ (nur spielen, nicht behalten) kommen aus Steams eigener
  // featuredcategories-API (steam.fetchFreeWeekends). Steht hier, damit Befehle/Dashboard den Schlüssel kennen. Opt-in.
  'steam-weekend': { label: 'Steam Free Weekend', gp: [] },
};
/** Schlüssel, die nicht über GamerPower laufen. */
const NON_GP = new Set(['steam-weekend']);

/**
 * Alle unsere Plattformen, die im Plattform-Text eines Giveaways vorkommen. „PC, Playstation 4, Xbox One“ ergibt
 * playstation, xbox UND pc – sonst fiele ein Giveaway, das auch für PC gilt, auf Servern ohne PlayStation durch.
 * „pc“ steht nur für PC-Giveaways ohne bekannten Store (Stove, Bethesda-Launcher, VR …).
 */
function platformKeys(text = '') {
  const t = text.toLowerCase();
  const keys = [];
  const add = (k, hit) => { if (hit && !keys.includes(k)) keys.push(k); };
  add('epic', t.includes('epic'));
  add('steam', t.includes('steam'));
  add('gog', t.includes('gog'));
  add('ubisoft', t.includes('ubisoft'));
  add('ea', t.includes('origin') || t.includes('ea app') || /\bea\b/.test(t));
  add('itchio', t.includes('itch'));
  add('battlenet', t.includes('battle'));
  add('drm-free', t.includes('drm'));
  add('playstation', t.includes('playstation') || t.includes('ps4') || t.includes('ps5'));
  add('xbox', t.includes('xbox'));
  add('switch', t.includes('switch'));
  add('mobile', t.includes('android') || t.includes('ios'));
  const pcStore = keys.some((k) => ['epic', 'steam', 'gog', 'ubisoft', 'ea', 'itchio', 'battlenet', 'drm-free'].includes(k));
  if (!pcStore && (/\bpc\b/.test(t) || /\bvr\b/.test(t) || !keys.length)) keys.push('pc');
  return keys;
}

/** Ordnet den Plattform-Text eines Giveaways ("PC, Steam") unserem Schlüssel zu (für Anzeige und Rollen-Ping). */
function platformKey(text = '') {
  const t = text.toLowerCase();
  if (t.includes('epic')) return 'epic';
  if (t.includes('steam')) return 'steam';
  if (t.includes('gog')) return 'gog';
  if (t.includes('ubisoft')) return 'ubisoft';
  if (t.includes('origin') || t.includes('ea app') || /\bea\b/.test(t)) return 'ea';
  if (t.includes('itch')) return 'itchio';
  if (t.includes('battle')) return 'battlenet';
  if (t.includes('playstation') || t.includes('ps4') || t.includes('ps5')) return 'playstation';
  if (t.includes('xbox')) return 'xbox';
  if (t.includes('switch')) return 'switch';
  if (t.includes('android') || t.includes('ios')) return 'mobile';
  if (t.includes('drm')) return 'drm-free';
  return 'pc';
}

const ALL_URL = 'https://www.gamerpower.com/api/giveaways';

/**
 * Alle aktiven Giveaways einmal holen (10 Min. zwischengespeichert, für alle Server dieselbe Anfrage) und hier filtern.
 * Früher lief der Filter über /api/filter je Server – Giveaways ohne Store-Eintrag („PC“) kamen so nie an.
 * @param {string[]} platforms Unsere Schlüssel (leer = alle)
 * @param {boolean} includeLoot DLC/Items mitnehmen
 */
async function fetchGiveaways(platforms = [], includeLoot = false) {
  const wanted = new Set(platforms);
  for (const k of NON_GP) wanted.delete(k);
  if (platforms.length && !wanted.size) return [];   // nur Nicht-GamerPower-Plattformen gewählt (z. B. nur Free Weekends)
  const data = await getJSON(ALL_URL, { ttl: 10 * 60 * 1000 });
  if (!Array.isArray(data)) return []; // {status:0,...} = keine aktiven Giveaways

  return data
    .filter((g) => g.status === 'Active' && (g.type === 'Game' || (includeLoot && g.type === 'DLC')))
    .map((g) => ({ g, keys: platformKeys(g.platforms) }))
    .filter(({ keys }) => !wanted.size || keys.some((k) => wanted.has(k)))
    .map(({ g, keys }) => ({
      source: 'gamerpower',
      id: g.id,
      title: g.title
        .replace(/\s*Giveaway\s*$/i, '')
        .replace(/\s+Key\s*$/i, '')
        .replace(/\s*\((Steam|Epic Games|Epic|GOG|PC|Ubisoft|IndieGala|itch\.io|Mobile|Android|iOS|PS4|PS5|Xbox[^)]*|Switch|Battle\.net|EA App|Origin|Stove|Rift)\)\s*$/i, '')
        .trim() || g.title,
      rawTitle: g.title,
      description: g.description,
      instructions: g.instructions,
      worth: g.worth && g.worth !== 'N/A' ? g.worth : null,
      image: g.image || g.thumbnail,
      url: g.open_giveaway_url || g.gamerpower_url,
      platforms: g.platforms,
      // Anzeige/Rollen-Ping: die erste Plattform, die der Server ausgewählt hat
      platform: keys.find((k) => wanted.has(k)) ?? keys[0] ?? 'pc',
      keys,   // alle Plattformen (Modus „self-select“: Post in jeden passenden Quellen-Kanal)
      type: g.type,
      end: g.end_date && g.end_date !== 'N/A' ? new Date(g.end_date.replace(' ', 'T') + 'Z') : null,
      published: g.published_date ? new Date(g.published_date.replace(' ', 'T') + 'Z') : null,
    }));
}

// ---------- Ziel-Prüfung für DLC-/Item-Aktionen ----------
// GamerPower verlinkt über gamerpower.com/open/… auf den eigentlichen Anbieter. Bei Spielen sind das immer Stores,
// bei Items teils kleine Gewinnspiel-Seiten (Konto-Pflicht, Aufgaben, Datensammeln). Gepostet werden Items nur, wenn
// das Ziel auf dieser Liste steht (Domain oder Subdomain davon). Unbekannte Ziele landen einmal im Protokoll –
// sind sie offiziell, hier ergänzen.
const OFFICIAL_LOOT_HOSTS = [
  // Plattformen und Stores
  'steampowered.com', 'steamcommunity.com', 'epicgames.com', 'gog.com', 'ubisoft.com', 'ea.com', 'origin.com',
  'battle.net', 'blizzard.com', 'xbox.com', 'microsoft.com', 'playstation.com', 'nintendo.com', 'indiegala.com',
  'itch.io', 'humblebundle.com', 'onstove.com', 'meta.com', 'oculus.com', 'amazongames.com', 'amazon.com',
  'gaming.amazon.com', 'twitch.tv', 'riotgames.com', 'rockstargames.com', 'bethesda.net',
  // Hardware-/Partner-Programme der Hersteller
  'alienwarearena.com', 'amdgaming.com', 'amd.com', 'nvidia.com', 'steelseries.com', 'razer.com', 'logitechg.com',
  'intel.com', 'samsung.com',
  // Spiele-/Verlagsseiten
  'bungie.net', 'minecraft.net', 'mojang.com', 'thewitcher.com', 'cdprojektred.com', 'paradoxinteractive.com',
  'amplitude-studios.com', 'overkillsoftware.com', 'rocketleague.com', 'warframe.com', 'farming-simulator.com',
  'wargaming.net', 'wargaming-aff.com', 'worldoftanks.com', 'worldofwarships.com', 'wotblitz.com',
  'square-enix-games.com', 'sega.com', 'bandainamcoent.com', '2k.com', 'activision.com',
  'callofduty.com', 'pubg.com', 'krafton.com', 'nexon.com', 'arc.games', 'gearboxsoftware.com',
  'digitalextremes.com', 'hoyoverse.com', 'netmarble.com', 'ncsoft.com', 'playstationplus.com',
];
const officialHost = (host) => typeof host === 'string' && OFFICIAL_LOOT_HOSTS.some((d) => host === d || host.endsWith(`.${d}`));

const targetCache = new Map();   // Giveaway-ID → Ziel-Host (oder null); Aktionen ändern ihr Ziel nicht
const reportedHosts = new Set();

/** Ziel-Host einer GamerPower-Weiterleitung, ohne das Ziel selbst abzurufen (nur den Location-Header lesen). */
async function targetHost(item) {
  if (targetCache.has(item.id)) return targetCache.get(item.id);
  let host = null;
  try {
    let url = item.url;
    for (let hop = 0; hop < 3 && url; hop++) {
      const u = new URL(url);
      if (u.protocol !== 'https:' || !(u.hostname === 'gamerpower.com' || u.hostname.endsWith('.gamerpower.com'))) { host = u.hostname; break; }
      const res = await fetch(u, { redirect: 'manual', signal: AbortSignal.timeout(8000) });
      await res.body?.cancel().catch(() => {});
      const loc = res.headers.get('location');
      url = loc ? new URL(loc, u).href : null;
    }
  } catch { host = null; }
  if (targetCache.size > 2000) targetCache.clear();
  targetCache.set(item.id, host);
  return host;
}

/**
 * Spiele bleiben, DLC/Items nur mit offiziellem Ziel (siehe OFFICIAL_LOOT_HOSTS).
 * Nicht erreichbare Weiterleitung → Item fällt diesmal weg (lieber nichts posten als etwas Ungeprüftes).
 */
async function onlyOfficialLoot(list) {
  // Weiterleitungen zu sechst parallel auflösen (beim ersten /gratis dlc:true sind es ~80, danach im Cache)
  const loot = list.filter((g) => g.type !== 'Game');
  for (let i = 0; i < loot.length; i += 6) await Promise.all(loot.slice(i, i + 6).map(targetHost));
  const out = [];
  for (const g of list) {
    if (g.type === 'Game') { out.push(g); continue; }
    const host = await targetHost(g);
    if (officialHost(host)) { out.push({ ...g, target: host }); continue; }
    if (host && !reportedHosts.has(host)) { reportedHosts.add(host); console.log(`[deals] DLC-Ziel nicht auf der Liste, übersprungen: ${host}`); }
  }
  return out;
}

module.exports = { fetchGiveaways, PLATFORMS, NON_GP, platformKey, platformKeys, officialHost, targetHost, onlyOfficialLoot, OFFICIAL_LOOT_HOSTS, _targetCache: targetCache };
