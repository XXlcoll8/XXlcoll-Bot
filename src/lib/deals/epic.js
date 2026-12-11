// Epic Games Store: aktuelle und kommende Gratis-Spiele (offizielle, schlüssellose Store-API).
const { getJSON } = require('../http');

// Sprache der Texte = Server- bzw. Nutzersprache; Land = Shop-Region (country, z. B. 'DE', 'US') → Preise in deren Währung.
// Ohne Land: DE (bisheriges Verhalten). Der Cache (lib/http) hängt an der Adresse, also je Land und Sprache.
const LOCALE = { de: 'de', en: 'en-US' };
/** Epic-Land aus 'DE' oder Region-Objekt ({ country }). */
function countryOf(region) {
  const c = typeof region === 'string' ? region : region?.country;
  return typeof c === 'string' && /^[a-z]{2}$/i.test(c) ? c.toUpperCase() : 'DE';
}
const urlFor = (lang, country = 'DE') => `https://store-site-backend-static.ak.epicgames.com/freeGamesPromotions?locale=${LOCALE[lang] ?? 'de'}&country=${country}&allowCountries=${country}`;

function slugOf(e) {
  const home = e.catalogNs?.mappings?.find((m) => m.pageType === 'productHome')?.pageSlug;
  const slug = home || e.offerMappings?.[0]?.pageSlug || e.productSlug?.replace(/\/home$/, '') || e.urlSlug;
  return slug && !/^[0-9a-f]{32}$/.test(slug) ? slug : null;
}

function imageOf(e) {
  const pick = (t) => e.keyImages?.find((i) => i.type === t)?.url;
  return pick('OfferImageWide') || pick('DieselStoreFrontWide') || pick('featuredMedia') || pick('Thumbnail') || null;
}

function freeWindows(groups) {
  const out = [];
  for (const g of groups ?? []) {
    for (const o of g.promotionalOffers ?? []) {
      if (o.discountSetting?.discountPercentage === 0) out.push({ start: new Date(o.startDate), end: new Date(o.endDate) });
    }
  }
  return out;
}

/** region = Epic-Land ('US') oder Region-Objekt. → { current: Game[], upcoming: Game[] } */
async function fetchEpicFree(lang = 'de', region = null) {
  const loc = LOCALE[lang] ?? 'de';
  const json = await getJSON(urlFor(lang, countryOf(region)), { ttl: 10 * 60 * 1000 });
  const elements = json?.data?.Catalog?.searchStore?.elements ?? [];
  const now = Date.now();
  const current = [], upcoming = [];

  for (const e of elements) {
    const slug = slugOf(e);
    const base = {
      source: 'epic',
      platform: 'epic',
      id: e.id,
      title: e.title,
      description: e.description && e.description !== e.title ? e.description : '',
      url: slug ? `https://store.epicgames.com/${loc}/p/${slug}` : `https://store.epicgames.com/${loc}/free-games`,
      image: imageOf(e),
      originalPrice: e.price?.totalPrice?.fmtPrice?.originalPrice ?? null,
    };
    for (const w of freeWindows(e.promotions?.promotionalOffers)) {
      if (w.start.getTime() <= now && w.end.getTime() > now) current.push({ ...base, start: w.start, end: w.end });
    }
    for (const w of freeWindows(e.promotions?.upcomingPromotionalOffers)) {
      if (w.start.getTime() > now) upcoming.push({ ...base, start: w.start, end: w.end });
    }
  }
  upcoming.sort((a, b) => a.start - b.start);
  return { current, upcoming };
}

module.exports = { fetchEpicFree, countryOf, urlFor };
