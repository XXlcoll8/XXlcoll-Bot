// Steam Store: Angebote und Suche mit deutschen Preisen (EUR). Schlüssellos.
const { getJSON } = require('../http');

const CC = process.env.STEAM_COUNTRY || 'de';

/** Hervorgehobene Steam-Angebote (Startseite „Angebote“) */
async function fetchSpecials() {
  const j = await getJSON(`https://store.steampowered.com/api/featuredcategories?cc=${CC}&l=german`, { ttl: 15 * 60 * 1000 });
  const items = j?.specials?.items ?? [];
  const seen = new Set();
  return items
    .filter((i) => i.discounted && !seen.has(i.id) && seen.add(i.id))
    .map((i) => ({
      source: 'steam',
      platform: 'steam',
      id: i.id,
      title: i.name,
      discount: i.discount_percent,
      price: i.final_price / 100,
      original: i.original_price / 100,
      currency: i.currency || 'EUR',
      end: i.discount_expiration ? new Date(i.discount_expiration * 1000) : null,
      image: i.header_image || i.large_capsule_image,
      url: `https://store.steampowered.com/app/${i.id}/`,
    }));
}

/** Steam-Suche mit EUR-Preis */
async function search(term) {
  const j = await getJSON(`https://store.steampowered.com/api/storesearch/?term=${encodeURIComponent(term)}&cc=${CC}&l=german`);
  return (j?.items ?? []).map((i) => ({
    id: i.id,
    title: i.name,
    price: i.price ? i.price.final / 100 : 0,
    original: i.price ? i.price.initial / 100 : 0,
    currency: i.price?.currency || 'EUR',
    free: !i.price,
    metascore: i.metascore || null,
    image: `https://cdn.cloudflare.steamstatic.com/steam/apps/${i.id}/header.jpg`,
    url: `https://store.steampowered.com/app/${i.id}/`,
  }));
}

module.exports = { fetchSpecials, search };
