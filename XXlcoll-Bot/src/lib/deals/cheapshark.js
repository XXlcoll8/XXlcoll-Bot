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

module.exports = { fetchDeals, searchGames, gameDetails, STORES, storeName };
