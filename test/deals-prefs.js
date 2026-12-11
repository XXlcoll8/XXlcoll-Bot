// Server-Einstellungen im Bereich Deals/Social: Region, Währung, Post-Stil, eigene Farbe/Fußzeile, Modul-Schalter.
// Läuft ohne Netz (fetch wird ersetzt): node test/deals-prefs.js
const assert = require('assert/strict');
const fs = require('fs');
const path = require('path');
const os = require('os');

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'xxlcoll-bot-dealprefs-'));

let passed = 0, failed = 0;
const queue = [];
function test(name, fn) { queue.push([name, fn]); }
const section = (title) => queue.push([title, null]);

const store = require('../src/lib/store');
const httpLib = require('../src/lib/http');
const { money } = require('../src/lib/util');
const regions = require('../src/lib/deals/region');
const steam = require('../src/lib/deals/steam');
const epic = require('../src/lib/deals/epic');
const fmt = require('../src/lib/deals/format');
const dealfeed = require('../src/modules/dealfeed');
const socials = require('../src/modules/socials');
const wishlist = require('../src/modules/wishlist');

let n = 0;
const ID = () => String(900000000000000000n + BigInt(++n));

// ---- fetch-Attrappe: merkt sich alle Adressen, liefert passende Beispieldaten ----
const realFetch = globalThis.fetch;
let urls = [];
const json = (body) => new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
function fakeFetch(url) {
  const u = String(url);
  urls.push(u);
  const cc = new URL(u).searchParams.get('cc');
  const currency = { us: 'USD', gb: 'GBP', pl: 'PLN', in: 'INR' }[cc] ?? 'EUR';
  if (u.includes('/api/featuredcategories')) {
    return json({ specials: { items: [{ id: 10, name: 'Cheap Game', discounted: true, discount_percent: 80, final_price: 799, original_price: 3999, currency, discount_expiration: Math.floor(Date.now() / 1000) + 86400, header_image: 'https://cdn.example/h.jpg' }] } });
  }
  if (u.includes('/api/storesearch')) return json({ items: [{ id: 20, name: 'Found Game', price: { final: 1499, initial: 1999, currency } }] });
  if (u.includes('/api/appdetails')) {
    const ids = new URL(u).searchParams.get('appids').split(',');
    return json(Object.fromEntries(ids.map((id) => [id, { success: true, data: { price_overview: { final: 999, initial: 1999, discount_percent: 50, currency } } }])));
  }
  if (u.includes('epicgames.com')) {
    const day = 86400000;
    return json({ data: { Catalog: { searchStore: { elements: [{ id: 'e1', title: 'Epic Weekly', description: 'Nice', keyImages: [{ type: 'OfferImageWide', url: 'https://cdn.example/e.jpg' }], productSlug: 'weekly', price: { totalPrice: { fmtPrice: { originalPrice: '$19.99' } } }, promotions: { promotionalOffers: [{ promotionalOffers: [{ startDate: new Date(Date.now() - day).toISOString(), endDate: new Date(Date.now() + 5 * day).toISOString(), discountSetting: { discountPercentage: 0 } }] }], upcomingPromotionalOffers: [] } }] } } } });
  }
  if (u.includes('cheapshark.com/api/1.0/stores')) return json([{ storeID: '7', storeName: 'GOG' }]);
  if (u.includes('cheapshark.com')) return json([{ gameID: '1', dealID: 'd1', storeID: '7', title: 'Shop Game', salePrice: '4.99', normalPrice: '19.99', savings: '75', metacriticScore: '85', steamRatingPercent: '90', steamRatingText: 'Very Positive', steamAppID: '30' }]);
  if (u.includes('gamerpower.com')) return json([]);
  return json({});
}
const ccIn = (u) => new URL(u).searchParams.get('cc');

const end = new Date(Date.now() + 86400000);
const steamItem = (o = {}) => ({ title: 'S', url: 'https://store.steampowered.com/app/1/', discount: 80, price: 7.99, original: 39.99, currency: 'EUR', cc: 'de', end, image: 'https://cdn.example/s.jpg', ...o });
const shopItem = { title: 'D', url: 'https://www.cheapshark.com/redirect?dealID=1', store: 'GOG', savings: 75, salePrice: 4.99, normalPrice: 19.99, steamRating: 90, steamRatingText: 'Very Positive', metacritic: 85, image: 'https://cdn.example/d.jpg' };
const epicItem = { title: 'Game', description: '', url: 'https://store.epicgames.com/en-US/p/x', image: 'https://cdn.example/e.jpg', originalPrice: '$19.99', start: new Date(), end };
const gpItem = { title: 'G', description: '', worth: '$9.99', image: 'https://cdn.example/g.jpg', url: 'https://gamerpower.com/x', platforms: 'PC', platform: 'steam', end, type: 'Game' };

// ---------------- Region ----------------
section('Region');
test('Region aus Discord-Locale (DM) und vom Server', () => {
  assert.equal(regions.fromLocale('en-GB').cc, 'gb');
  assert.equal(regions.fromLocale('de').country, 'DE');
  assert.equal(regions.fromLocale('ja').key, 'us');           // unbekannt → us
  assert.equal(regions.fromLocale('__proto__').key, 'us');
  assert.equal(regions.forInteraction({ guild: null, locale: 'pl' }).currency, 'PLN');
  const gid = ID();
  store.guild(gid).general.region = 'in';
  assert.equal(regions.forInteraction({ guild: { id: gid }, locale: 'de' }).cc, 'in');   // Server schlägt Nutzer-Locale
  store.guild(gid).general.region = 'quatsch';
  assert.equal(regions.ofGuild(gid).key, 'us');
});
test('Ländername in der Post-Sprache', () => {
  assert.equal(regions.countryName('de', 'de'), 'Deutschland');
  assert.equal(regions.countryName('us', 'en'), 'United States');
  assert.equal(regions.countryName('gb', 'de'), 'Vereinigtes Königreich');
});
test('Steam: Adressen mit cc der Region, Cache je cc', async () => {
  urls = [];
  const us = await steam.fetchSpecials('en', regions.byKey('us'));
  const gb = await steam.fetchSpecials('en', 'gb');
  await steam.fetchSpecials('en', 'gb');                        // aus dem Cache
  assert.deepEqual(urls.map(ccIn), ['us', 'gb']);
  assert.equal(us[0].currency, 'USD'); assert.equal(us[0].cc, 'us');
  assert.equal(gb[0].currency, 'GBP');
  const hits = await steam.search('found', 'de', regions.byKey('pl'));
  assert.equal(ccIn(urls.at(-1)), 'pl');
  assert.equal(hits[0].currency, 'PLN');
  await steam.fetchSpecials('en', 'x"y');                       // ungültig → Standard (de)
  assert.equal(ccIn(urls.at(-1)), steam.DEFAULT_CC);
});
test('Epic: country/allowCountries der Region', async () => {
  urls = [];
  await epic.fetchEpicFree('en', regions.byKey('us'));
  await epic.fetchEpicFree('de', 'at');
  await epic.fetchEpicFree('de');
  const params = urls.map((u) => new URL(u).searchParams);
  assert.deepEqual(params.map((p) => p.get('country')), ['US', 'AT', 'DE']);
  assert.deepEqual(params.map((p) => p.get('allowCountries')), ['US', 'AT', 'DE']);
});
test('Währung: Anzeige je Region und Sprache', () => {
  assert.equal(money(9.99, 'GBP', 'en'), '£9.99');
  assert.equal(money(9.99, 'USD', 'en'), '$9.99');
  assert.equal(money(9.99, 'INR', 'en'), '₹9.99');
  const us = fmt.steamSpecial(steamItem({ currency: 'USD', cc: 'us' }), 'en').embeds[0].toJSON();
  assert.ok(us.fields[0].value.includes('$7.99'), us.fields[0].value);
  assert.equal(us.footer.text, 'Steam sale · prices for United States (USD)');
  const de = fmt.steamSpecial(steamItem(), 'de').embeds[0].toJSON();
  assert.equal(de.footer.text, 'Steam-Angebot · Preise für Deutschland (EUR)');
  assert.ok(fmt.shopDeal(shopItem, 'de').embeds[0].toJSON().footer.text.includes('USD'));   // CheapShark bleibt USD
});

// ---------------- Stil ----------------
section('Post-Stil');
test('Standard ohne Stil: großes Bild, alle Felder, Knopf', () => {
  const p = fmt.shopDeal(shopItem, 'en');
  const j = p.embeds[0].toJSON();
  assert.equal(j.image.url, shopItem.image);
  assert.ok(j.fields.some((f) => f.name === 'Steam rating'));
  assert.ok(j.fields[0].value.includes('~~'));
  assert.equal(p.components.length, 1);
});
test('image: thumbnail / none', () => {
  const th = fmt.steamSpecial(steamItem(), 'en', { style: { image: 'thumbnail' } }).embeds[0].toJSON();
  assert.equal(th.thumbnail.url, 'https://cdn.example/s.jpg');
  assert.equal(th.image, undefined);
  for (const p of [fmt.steamSpecial(steamItem(), 'en', { style: { image: 'none' } }), fmt.epicFree(epicItem, false, 'en', { style: { image: 'none' } }),
    fmt.giveaway(gpItem, 'en', { style: { image: 'none' } }), fmt.shopDeal(shopItem, 'en', { style: { image: 'none' } })]) {
    const j = p.embeds[0].toJSON();
    assert.equal(j.image, undefined); assert.equal(j.thumbnail, undefined);
  }
});
test('showRating / showEnd / showOriginal / buttons aus', () => {
  const style = { image: 'large', showRating: false, showEnd: false, showOriginal: false, buttons: false };
  const shop = fmt.shopDeal(shopItem, 'en', { style });
  const sj = shop.embeds[0].toJSON();
  assert.ok(!sj.fields.some((f) => f.name === 'Steam rating' || f.name === 'Metacritic'), 'keine Bewertung');
  assert.ok(!sj.fields[0].value.includes('~~'), 'kein Originalpreis');
  assert.deepEqual(shop.components, []);
  const st = fmt.steamSpecial(steamItem(), 'en', { style }).embeds[0].toJSON();
  assert.deepEqual(st.fields.map((f) => f.name), ['Price', 'Discount']);
  const ep = fmt.epicFree(epicItem, false, 'en', { style }).embeds[0].toJSON();
  assert.deepEqual(ep.fields.map((f) => f.name), ['Price']);
  assert.equal(ep.fields[0].value, '**Free**');
  const soon = fmt.epicFree(epicItem, true, 'en', { style }).embeds[0].toJSON();
  assert.ok(soon.fields.some((f) => f.name === 'Starts'), 'kommende Aktion zeigt immer den Start');
  const gp = fmt.giveaway(gpItem, 'en', { style }).embeds[0].toJSON();
  assert.ok(!gp.fields.some((f) => f.name === 'Ends'));
  assert.equal(gp.fields[0].value, '**Free**');
});
test('kaputter Stil → Standard', () => {
  assert.deepEqual(fmt.styleOf({ image: 'riesig', showRating: 'nein' }), { image: 'large', showRating: true, showEnd: true, showOriginal: true, buttons: true });
  assert.deepEqual(fmt.styleOf(null).image, 'large');
});

// ---------------- Farbe / Fußzeile ----------------
section('Eigene Farbe und Fußzeile');
const styled = ID();
Object.assign(store.guild(styled).general, { color: 0x123456, footer: 'Mein Server' });
test('Deal-Posts: eigene Farbe + Fußzeile (zuletzt angehängt)', () => {
  for (const p of [fmt.steamSpecial(steamItem(), 'de', { guild: styled }), fmt.shopDeal(shopItem, 'de', { guild: { id: styled } }),
    fmt.epicFree(epicItem, false, 'de', { guild: styled }), fmt.giveaway(gpItem, 'de', { guild: styled })]) {
    const j = p.embeds[0].toJSON();
    assert.equal(j.color, 0x123456);
    assert.ok(j.footer.text.endsWith(' · Mein Server'), j.footer.text);
  }
  const plain = fmt.steamSpecial(steamItem(), 'de').embeds[0].toJSON();   // privat / ohne Server: Standard
  assert.equal(plain.color, fmt.PLATFORM_COLOR.steam);
  assert.ok(!plain.footer.text.includes('Mein Server'));
});
test('Social-Posts: eigene Farbe + Fußzeile', () => {
  const item = { id: 'x', title: 'Video', url: 'https://bsky.app/x', published: Date.now() };
  const post = socials.postMessage({ postMessage: null }, { platform: 'bluesky', name: 'Kanal', message: '' }, item, 'Kanal', 'de', styled).embeds[0].toJSON();
  assert.equal(post.color, 0x123456);
  assert.equal(post.footer.text, 'Mein Server');
  const live = socials.liveMessage({ liveMessage: null }, { platform: 'twitch', name: 'S', message: '', url: 'https://www.twitch.tv/s' }, { name: 'S', title: 'Hi', url: 'https://www.twitch.tv/s' }, 'de', { id: styled }).embeds[0].toJSON();
  assert.equal(live.color, 0x123456);
  assert.equal(live.footer.text, 'Mein Server');
  const plain = socials.postMessage({ postMessage: null }, { platform: 'bluesky', name: 'Kanal', message: '' }, item, 'Kanal', 'de').embeds[0].toJSON();
  assert.equal(plain.footer, undefined);
});

// ---------------- Feed ----------------
section('Deal-Feed');
function feedGuild(region, style) {
  const gid = ID();
  const g = store.guild(gid);
  g.general.region = region;
  Object.assign(g.deals, { freeChannelId: ID(), dealsChannelId: ID(), freePlatforms: ['epic'], dealStores: ['steam', 'gog'], minDiscount: 50, maxPrice: 30, minRating: 0, pingRole: null, dealPingRole: null, platformRoles: {}, style });
  const sent = [];
  const mk = (id) => ({ id, name: 'c', isTextBased: () => true, send: async (m) => { sent.push(m); return { id: String(sent.length), crosspost: async () => {} }; } });
  const chans = { [g.deals.freeChannelId]: mk(g.deals.freeChannelId), [g.deals.dealsChannelId]: mk(g.deals.dealsChannelId) };
  return { gid, sent, guild: { id: gid, name: 'Feed', channels: { cache: { get: (id) => chans[id] ?? null }, fetch: async () => null } } };
}
test('Feed nutzt Region, Stil, Farbe und Fußzeile des Servers', async () => {
  urls = [];
  const { gid, sent, guild } = feedGuild('gb', { image: 'thumbnail', showRating: false, showEnd: true, showOriginal: true, buttons: false });
  Object.assign(store.guild(gid).general, { color: 0xabcdef, footer: 'Fuß' });
  const r = await dealfeed.runForGuild(guild);
  assert.equal(r.free, 1); assert.equal(r.deals, 2, JSON.stringify(r.errors));
  assert.ok(urls.some((u) => u.includes('featuredcategories') && ccIn(u) === 'gb'), 'Steam mit cc=gb');
  assert.ok(urls.some((u) => u.includes('epicgames.com') && u.includes('country=GB&allowCountries=GB')), 'Epic mit country=GB');
  for (const m of sent) {
    const j = m.embeds[0].toJSON();
    assert.equal(j.color, 0xabcdef);
    assert.ok(j.footer.text.endsWith(' · Fuß'), j.footer.text);
    assert.equal(j.image, undefined); assert.ok(j.thumbnail?.url);
    assert.deepEqual(m.components, []);
  }
  const steamPost = sent.find((m) => m.embeds[0].toJSON().author.name.startsWith('🎮')).embeds[0].toJSON();
  assert.ok(steamPost.fields[0].value.includes('£'), steamPost.fields[0].value);
  assert.ok(steamPost.footer.text.includes('United Kingdom (GBP)') || steamPost.footer.text.includes('Vereinigtes Königreich (GBP)'), steamPost.footer.text);
  const shop = sent.find((m) => m.embeds[0].toJSON().author.name.startsWith('🏷️')).embeds[0].toJSON();
  assert.ok(!shop.fields.some((f) => f.name === 'Steam rating' || f.name === 'Steam-Bewertung'));
});
test('Preisfilter: maxPrice wird für Rupien grob hochgerechnet', async () => {
  const { guild } = feedGuild('in', undefined);
  const r = await dealfeed.runForGuild(guild);   // 7,99 INR < 30 · 85
  assert.equal(r.deals, 2, JSON.stringify(r.errors));
  assert.equal(steam.priceScale('EUR'), 1);
});
test('Modul „deals“ aus → Feed überspringt den Server (auch runAll)', async () => {
  urls = [];
  const { gid, sent, guild } = feedGuild('de', undefined);
  store.guild(gid).general.disabled = ['deals'];
  const r = await dealfeed.runForGuild(guild);
  assert.equal(r.disabled, true);
  assert.equal(r.free + r.deals, 0);
  const all = await dealfeed.runAll({ guilds: { cache: new Map([[gid, guild]]) } });
  assert.deepEqual(all.failed, []);
  dealfeed.cancelRetry();
  assert.equal(sent.length, 0);
  assert.equal(urls.length, 0, 'keine Abrufe');
});
test('Modul „socials“ aus → Social-Prüfung überspringt den Server', async () => {
  const gid = ID();
  const g = store.guild(gid);
  g.general.disabled = ['socials'];
  g.socials.feeds.push({ uid: 'a', platform: 'rss', id: 'https://example.com/feed', name: 'X', seen: [], lastPublished: 0, checkedAt: 0 });
  const before = JSON.stringify(g.socials.feeds);
  assert.equal(await socials.checkGuild({ id: gid, name: 'S', channels: { cache: { get: () => null } } }), 0);
  assert.equal(JSON.stringify(g.socials.feeds), before, 'Einträge unverändert (nicht geprüft)');
});

// ---------------- Wunschliste ----------------
section('Wunschliste');
test('Region je Eintrag, Prüfung je cc gebündelt, alte Einträge = de', async () => {
  urls = [];
  const uid = ID(), old = ID();
  await wishlist.add(uid, '111', 'Game A', 5, 'en', regions.byKey('us'));
  assert.equal(wishlist.list(uid)[0].cc, 'us');
  assert.equal(ccIn(urls.at(-1)), 'us');
  wishlist.entry(old, true).items.push({ appId: '222', title: 'Altes Spiel', target: null, lastAlertPrice: null, freeAlerted: null });   // ohne cc
  assert.equal(wishlist.itemCc(wishlist.list(old)[0]), 'de');
  urls = [];
  httpLib.clearCache();
  const dms = new Map();
  const client = { users: { fetch: async (id) => ({ send: async (m) => { dms.set(id, m.embeds[0].toJSON()); } }) } };
  const count = await wishlist.check(client);
  assert.equal(count, 1);   // uid: 9,99 USD > Ziel 5 → kein Alarm; old: Rabatt → Alarm
  const details = urls.filter((u) => u.includes('/api/appdetails'));
  assert.deepEqual(details.map(ccIn).sort(), ['de', 'us']);
  assert.ok(details.find((u) => ccIn(u) === 'us').includes('appids=111'));
  assert.ok(details.find((u) => ccIn(u) === 'de').includes('appids=222'));
  assert.ok(dms.get(old).fields[0].value.includes('€'), dms.get(old).fields[0].value);
  const p = await wishlist.itemPrices([...wishlist.list(uid), ...wishlist.list(old)]);
  assert.equal(p.get(wishlist.list(uid)[0]).currency, 'USD');
  assert.equal(p.get(wishlist.list(old)[0]).currency, 'EUR');
  wishlist.clear(uid); wishlist.clear(old);
});
test('Hinzufügen ohne Region bleibt bei de (alte Aufrufe)', async () => {
  urls = [];
  const uid = ID();
  await wishlist.add(uid, '333', 'Game C', null, 'de');
  assert.equal(wishlist.list(uid)[0].cc, 'de');
  wishlist.clear(uid);
});

(async () => {
  globalThis.fetch = fakeFetch;
  httpLib._setRetryDelay(0);
  for (const [name, fn] of queue) {
    if (!fn) { console.log(name); continue; }
    httpLib.clearCache();
    try { await fn(); passed++; console.log('  ✓', name); } catch (err) { failed++; console.log('  ✗', name, '\n    ', String(err.stack || err.message).split('\n').slice(0, 8).join('\n     ')); }
  }
  globalThis.fetch = realFetch;
  store.flush?.();
  fs.rmSync(process.env.DATA_DIR, { recursive: true, force: true });
  console.log(`\n${passed} bestanden, ${failed} fehlgeschlagen`);
  process.exit(failed ? 1 : 0);
})();
