// Steam Store: Angebote und Suche mit Preisen der Shop-Region (cc). Schlüssellos.
// region = Steam-Ländercode ('de') oder Region-Objekt aus region.js / guildprefs.region() ({ cc, currency }).
// Ohne Angabe: STEAM_COUNTRY bzw. 'de' (bisheriges Verhalten). Der Cache (lib/http) hängt an der Adresse, also je cc.
const { getJSON } = require('../http');
const { byCc } = require('./region');

const DEFAULT_CC = /^[a-z]{2}$/i.test(process.env.STEAM_COUNTRY ?? '') ? process.env.STEAM_COUNTRY.toLowerCase() : 'de';

/** Steam-Ländercode aus String oder Region-Objekt (nur zwei Buchstaben, sonst Standard). */
function ccOf(region) {
  const c = typeof region === 'string' ? region : region?.cc;
  return typeof c === 'string' && /^[a-z]{2}$/i.test(c) ? c.toLowerCase() : DEFAULT_CC;
}
/** Anzeigewährung, falls Steam keine mitliefert. */
const fallbackCurrency = (region, cc) => (typeof region === 'object' && region?.currency) || byCc(cc)?.currency || 'EUR';

const L = (lang) => (lang === 'en' ? 'english' : 'german');

/** Hervorgehobene Steam-Angebote (Startseite „Angebote“) in der Währung der Region. */
async function fetchSpecials(lang = 'de', region = null) {
  const cc = ccOf(region);
  const cur = fallbackCurrency(region, cc);
  const j = await getJSON(`https://store.steampowered.com/api/featuredcategories?cc=${cc}&l=${L(lang)}`, { ttl: 15 * 60 * 1000 });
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
      currency: i.currency || cur,
      cc,
      end: i.discount_expiration ? new Date(i.discount_expiration * 1000) : null,
      image: i.header_image || i.large_capsule_image,
      url: `https://store.steampowered.com/app/${i.id}/`,
    }));
}

/** Steam-Suche mit Preis der Region. */
async function search(term, lang = 'de', region = null) {
  const cc = ccOf(region);
  const cur = fallbackCurrency(region, cc);
  const j = await getJSON(`https://store.steampowered.com/api/storesearch/?term=${encodeURIComponent(term)}&cc=${cc}&l=${L(lang)}`);
  return (j?.items ?? []).map((i) => ({
    id: i.id,
    title: i.name,
    price: i.price ? i.price.final / 100 : 0,
    original: i.price ? i.price.initial / 100 : 0,
    currency: i.price?.currency || cur,
    cc,
    free: !i.price,
    metascore: i.metascore || null,
    image: `https://cdn.cloudflare.steamstatic.com/steam/apps/${i.id}/header.jpg`,
    url: `https://store.steampowered.com/app/${i.id}/`,
  }));
}

// ---------- Free Weekends (Spiel zeitweise gratis spielbar, NICHT behalten) ----------
// Quelle: dieselbe öffentliche featuredcategories-API wie fetchSpecials. Steam zeigt Free Weekends dort als
// „Spotlight“ (Abschnitte '0'…'n' mit id cat_spotlight): name „Free Weekend“, body „Play for free until %1$s.“ oder
// „Offer ends %1$s.“, url = Store-Seite der App. Ein Enddatum steht nicht drin – das Ende nehmen wir vom Wochenend-Angebot
// derselben App aus specials (discount_expiration), sonst bleibt es offen („zeitlich begrenzt“).
// Erkannt wird immer über die englischen Texte (l=english), Name/Beschreibung kommen aus appdetails in der Post-Sprache.
const FREE_WEEKEND_NAME = /free\s{0,3}weekend/i;
const FREE_WEEKEND_BODY = /play\s{1,3}(?:for\s{1,3})?free/i;
const APP_URL = /^https?:\/\/store\.steampowered\.com\/app\/(\d{1,10})(?:[/?#]|$)/;
const WEEKEND_MAX_MS = 5 * 86400000;   // längeres Angebot ≠ Ende des Gratis-Spielens → Ende offen lassen

/** HTML-Reste aus kurzen Steam-Texten entfernen (Eingabe gekappt, keine offenen Suchmuster). */
function plain(text, max = 600) {
  return String(text ?? '').slice(0, max)
    .replace(/<[^<>]{0,300}>/g, ' ')
    .replace(/&quot;/g, '"').replace(/&#0?39;|&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ').trim();
}

/** App-IDs der Free-Weekend-Spotlights aus einer featuredcategories-Antwort (höchstens 10). */
function freeWeekendApps(j) {
  const out = [];
  if (!j || typeof j !== 'object') return out;
  for (const v of Object.values(j)) {
    if (v?.id !== 'cat_spotlight' || !Array.isArray(v.items)) continue;
    for (const it of v.items.slice(0, 20)) {
      const name = String(it?.name ?? '').slice(0, 100);
      const body = String(it?.body ?? '').slice(0, 300);
      if (!FREE_WEEKEND_NAME.test(name) && !FREE_WEEKEND_BODY.test(body)) continue;
      const m = APP_URL.exec(String(it.url ?? '').slice(0, 300));
      if (!m) continue;   // Free Weekends für ganze Reihen (/sale/…) haben keine einzelne App
      const id = Number(m[1]);
      if (!out.some((a) => a.id === id)) out.push({ id, spotlight: typeof it.header_image === 'string' && it.header_image.startsWith('https://') ? it.header_image : null });
    }
  }
  return out.slice(0, 10);
}

/**
 * Aktuelle Steam Free Weekends mit Preis der Region (falls die App gleichzeitig im Angebot ist).
 * @returns {Promise<Array<{kind:'weekend', id, title, description, end:Date|null, discount, price, original, currency, cc, image, url}>>}
 */
async function fetchFreeWeekends(lang = 'de', region = null) {
  const cc = ccOf(region);
  const cur = fallbackCurrency(region, cc);
  const j = await getJSON(`https://store.steampowered.com/api/featuredcategories?cc=${cc}&l=english`, { ttl: 15 * 60 * 1000 });
  const apps = freeWeekendApps(j);
  if (!apps.length) return [];
  const specials = new Map((Array.isArray(j?.specials?.items) ? j.specials.items : []).map((i) => [i.id, i]));
  const now = Date.now();
  const out = [];
  for (const a of apps) {
    let info = null;
    try {
      const d = await getJSON(`https://store.steampowered.com/api/appdetails?appids=${a.id}&cc=${cc}&l=${L(lang)}&filters=basic`, { ttl: 6 * 3600 * 1000 });
      info = d?.[a.id]?.success ? d[a.id].data : null;
    } catch { info = null; }   // appdetails gebremst → mit den Angebotsdaten weiter
    const s = specials.get(a.id);
    const title = plain(info?.name ?? s?.name, 200);
    if (!title) continue;
    const exp = s?.discount_expiration ? new Date(s.discount_expiration * 1000) : null;
    const end = exp && exp.getTime() > now && exp.getTime() - now <= WEEKEND_MAX_MS ? exp : null;
    const sale = s?.discounted && s.discount_percent > 0;
    out.push({
      source: 'steam',
      kind: 'weekend',
      platform: 'steam-weekend',
      id: a.id,
      title,
      description: plain(info?.short_description) || null,
      end,
      discount: sale ? s.discount_percent : 0,
      price: sale ? s.final_price / 100 : null,
      original: sale ? s.original_price / 100 : null,
      currency: s?.currency || cur,
      cc,
      image: (typeof info?.header_image === 'string' && info.header_image) || s?.header_image || a.spotlight,
      url: `https://store.steampowered.com/app/${a.id}/`,
    });
  }
  return out;
}

// Grobe Größenordnung je Währung für den Preisfilter des Feeds (maxPrice ist eine Zahl ohne Währung, bisher EUR/USD).
// Kein Wechselkurs – nur damit z. B. „30“ in Indien nicht 30 Rupien bedeutet. EUR/USD/GBP/CHF = 1 (bisheriges Verhalten).
const PRICE_SCALE = { USD: 1, EUR: 1, GBP: 1, CHF: 1, CAD: 1.4, AUD: 1.5, PLN: 4, BRL: 5.5, INR: 85 };
const priceScale = (currency) => PRICE_SCALE[currency] ?? 1;

module.exports = { fetchSpecials, fetchFreeWeekends, freeWeekendApps, search, ccOf, priceScale, DEFAULT_CC };
