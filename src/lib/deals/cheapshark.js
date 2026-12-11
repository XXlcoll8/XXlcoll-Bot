// CheapShark: Preisvergleich über ~30 PC-Shops (Steam, GOG, Epic, Humble, Fanatical, GMG, …).
// Schlüssellos, Preise in USD.
const { getJSON } = require('../http');

const BASE = 'https://www.cheapshark.com/api/1.0';

/** Unsere Shop-Schlüssel → CheapShark-storeID */
const STORES = {
  steam: { id: '1', label: 'Steam' },
  gmg: { id: '3', label: 'GreenManGaming' },
  gog: { id: '7', label: 'GOG' },
  ea: { id: '8', label: 'EA App' },
  humble: { id: '11', label: 'Humble Store' },
  ubisoft: { id: '13', label: 'Ubisoft Store' },
  fanatical: { id: '15', label: 'Fanatical' },
  epic: { id: '25', label: 'Epic Games' },
  gamesplanet: { id: '27', label: 'Gamesplanet' },
  indiegala: { id: '30', label: 'IndieGala' },
  gamersgate: { id: '2', label: 'GamersGate' },
  wingamestore: { id: '21', label: 'WinGameStore' },
  gamebillet: { id: '23', label: 'GameBillet' },
  blizzard: { id: '31', label: 'Blizzard' },
};

let storeNames = null;
async function storeName(id) {
  if (!storeNames) {
    try {
      const list = await getJSON(`${BASE}/stores`, { ttl: 24 * 3600 * 1000 });
      storeNames = Object.fromEntries(list.map((s) => [s.storeID, s.storeName]));
    } catch { storeNames = {}; }
  }
  return storeNames[id] ?? Object.values(STORES).find((s) => s.id === id)?.label ?? `Shop ${id}`;
}

const dealUrl = (dealID) => `https://www.cheapshark.com/redirect?dealID=${dealID}`;

/**
 * Aktuelle Angebote.
 * @param {object} o { stores: string[] (unsere Schlüssel), minDiscount, maxPrice, minRating, sortBy, pageSize, title }
 */
async function fetchDeals(o = {}) {
  const p = new URLSearchParams({ onSale: '1', pageSize: String(o.pageSize ?? 30), sortBy: o.sortBy ?? 'Deal Rating' });
  const ids = (o.stores ?? []).map((s) => STORES[s]?.id).filter(Boolean);
  if (ids.length) p.set('storeID', ids.join(','));
  if (o.maxPrice != null) p.set('upperPrice', String(o.maxPrice));
  if (o.minRating) p.set('steamRating', String(o.minRating));
  if (o.title) p.set('title', o.title);
  const data = await getJSON(`${BASE}/deals?${p}`, { ttl: 10 * 60 * 1000 });

  const out = [];
  for (const d of data) {
    const savings = Math.round(Number(d.savings));
    if (o.minDiscount && savings < o.minDiscount) continue;
    out.push({
      source: 'cheapshark',
      gameID: d.gameID,
      dealID: d.dealID,
      storeID: d.storeID,
      store: await storeName(d.storeID),
      title: d.title,
      salePrice: Number(d.salePrice),
      normalPrice: Number(d.normalPrice),
      savings,
      metacritic: Number(d.metacriticScore) || null,
      steamRating: Number(d.steamRatingPercent) || null,
      steamRatingText: d.steamRatingText,
      steamAppID: d.steamAppID,
      image: d.steamAppID ? `https://cdn.cloudflare.steamstatic.com/steam/apps/${d.steamAppID}/header.jpg` : d.thumb,
      url: dealUrl(d.dealID),
    });
  }
  return out;
}

/** Spielsuche → Liste {gameID, title, cheapest, thumb, steamAppID} */
async function searchGames(title, limit = 10) {
  const data = await getJSON(`${BASE}/games?title=${encodeURIComponent(title)}&limit=${limit}`);
  return data.map((g) => ({ gameID: g.gameID, title: g.external, cheapest: Number(g.cheapest), thumb: g.thumb, steamAppID: g.steamAppID }));
}

/** Preise eines Spiels in allen Shops + Allzeit-Tiefstpreis */
async function gameDetails(gameID) {
  const g = await getJSON(`${BASE}/games?id=${encodeURIComponent(gameID)}`);
  const deals = [];
  for (const d of g.deals ?? []) {
    deals.push({
      store: await storeName(d.storeID),
      price: Number(d.price),
      retail: Number(d.retailPrice),
      savings: Math.round(Number(d.savings)),
      url: dealUrl(d.dealID),
    });
  }
  deals.sort((a, b) => a.price - b.price);
  return {
    title: g.info?.title,
    steamAppID: g.info?.steamAppID,
    thumb: g.info?.thumb,
    lowest: g.cheapestPriceEver ? { price: Number(g.cheapestPriceEver.price), date: new Date(g.cheapestPriceEver.date * 1000) } : null,
    deals,
  };
}

// ---------- Allzeit-Tiefstpreise (für das Abzeichen „Historic low“ in Deal-Posts) ----------
// /games?ids=a,b,c liefert je Spiel cheapestPriceEver {price, date}; höchstens 25 IDs je Anfrage (CheapShark-Doku).
// Eigener Cache je gameID (6 h), damit dieselben Spiele über alle Server und Läufe nur einmal abgefragt werden.
const LOW_BATCH = 25;
const LOW_TTL = 6 * 3600 * 1000;
const LOW_MAX = 5000;
const lowCache = new Map();   // gameID → { low: {price, date}|null, expires }

/**
 * Allzeit-Tiefstpreise (USD) für viele Spiele. Ausgefallene Abfragen werden übersprungen (nächster Lauf versucht es neu).
 * @param {Array<string|number>} gameIDs
 * @returns {Promise<Map<string, {price:number, date:Date|null}|null>>}
 */
async function historicLows(gameIDs, now = Date.now()) {
  const ids = [...new Set((gameIDs ?? []).map(String).filter((id) => /^\d{1,10}$/.test(id)))];
  const missing = ids.filter((id) => !(lowCache.get(id)?.expires > now));
  for (let i = 0; i < missing.length; i += LOW_BATCH) {
    const chunk = missing.slice(i, i + LOW_BATCH);
    let data;
    try { data = await getJSON(`${BASE}/games?ids=${chunk.join(',')}`, { ttl: 0 }); } catch { continue; }
    if (!data || typeof data !== 'object' || Array.isArray(data)) continue;
    for (const id of chunk) {
      const c = Object.hasOwn(data, id) ? data[id]?.cheapestPriceEver : null;
      const price = Number(c?.price);
      const date = Number(c?.date);
      const low = c && Number.isFinite(price) && price >= 0 ? { price, date: Number.isFinite(date) && date > 0 ? new Date(date * 1000) : null } : null;
      lowCache.set(id, { low, expires: now + LOW_TTL });
    }
  }
  if (lowCache.size > LOW_MAX) {
    for (const [k, v] of lowCache) if (v.expires <= now) lowCache.delete(k);
    for (const k of lowCache.keys()) { if (lowCache.size <= LOW_MAX) break; lowCache.delete(k); }
  }
  const out = new Map();
  for (const id of ids) if (lowCache.has(id)) out.set(id, lowCache.get(id).low);
  return out;
}

/** Ist der Preis ein Allzeit-Tiefstpreis (gleich oder darunter)? */
const isHistoricLow = (price, low) => !!low && Number.isFinite(price) && Number.isFinite(low.price) && price <= low.price + 0.001;

module.exports = { fetchDeals, searchGames, gameDetails, historicLows, isHistoricLow, STORES, storeName, _lowCache: lowCache };
