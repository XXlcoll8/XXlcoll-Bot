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
};

/** Ordnet den Plattform-Text eines Giveaways ("PC, Steam") unserem Schlüssel zu. */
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

/**
 * @param {string[]} platforms Unsere Schlüssel (leer = alle)
 * @param {boolean} includeLoot DLC/Items mitnehmen
 */
async function fetchGiveaways(platforms = [], includeLoot = false) {
  const type = includeLoot ? 'game.loot' : 'game';
  const gp = platforms.flatMap((p) => PLATFORMS[p]?.gp ?? []);
  const url = gp.length
    ? `https://www.gamerpower.com/api/filter?platform=${gp.join('.')}&type=${type}`
    : 'https://www.gamerpower.com/api/giveaways';
  const data = await getJSON(url, { ttl: 10 * 60 * 1000 });
  if (!Array.isArray(data)) return []; // {status:0,...} = keine aktiven Giveaways

  return data
    .filter((g) => g.status === 'Active' && (includeLoot ? g.type !== 'Early Access' : g.type === 'Game'))
    .map((g) => ({
      source: 'gamerpower',
      id: g.id,
      title: g.title
        .replace(/\s*Giveaway\s*$/i, '')
        .replace(/\s+Key\s*$/i, '')
        .replace(/\s*\((Steam|Epic Games|Epic|GOG|PC|Ubisoft|IndieGala|itch\.io|Mobile|Android|iOS|PS4|PS5|Xbox[^)]*|Switch|Battle\.net|EA App|Origin)\)\s*$/i, '')
        .trim() || g.title,
      rawTitle: g.title,
      description: g.description,
      instructions: g.instructions,
      worth: g.worth && g.worth !== 'N/A' ? g.worth : null,
      image: g.image || g.thumbnail,
      url: g.open_giveaway_url || g.gamerpower_url,
      platforms: g.platforms,
      platform: platformKey(g.platforms),
      type: g.type,
      end: g.end_date && g.end_date !== 'N/A' ? new Date(g.end_date.replace(' ', 'T') + 'Z') : null,
      published: g.published_date ? new Date(g.published_date.replace(' ', 'T') + 'Z') : null,
    }));
}

module.exports = { fetchGiveaways, PLATFORMS, platformKey };
