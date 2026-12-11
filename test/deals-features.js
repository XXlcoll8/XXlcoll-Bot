// Deal-Erweiterungen: Steam Free Weekends (featuredcategories-Spotlights) und Allzeit-Tiefstpreise (CheapShark /games?ids).
// Läuft ohne Netz (fetch wird ersetzt): node test/deals-features.js
const assert = require('assert/strict');
const fs = require('fs');
const path = require('path');
const os = require('os');

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'xxlcoll-bot-dealfeat-'));

let passed = 0, failed = 0;
const queue = [];
function test(name, fn) { queue.push([name, fn]); }
const section = (title) => queue.push([title, null]);

const store = require('../src/lib/store');
const httpLib = require('../src/lib/http');
const steam = require('../src/lib/deals/steam');
const cs = require('../src/lib/deals/cheapshark');
const gp = require('../src/lib/deals/gamerpower');
const fmt = require('../src/lib/deals/format');
const regions = require('../src/lib/deals/region');
const dealfeed = require('../src/modules/dealfeed');

let n = 0;
const ID = () => String(910000000000000000n + BigInt(++n));
const HOUR = 3600000, DAY = 24 * HOUR;

// ---- fetch-Attrappe ----
const realFetch = globalThis.fetch;
let urls = [];
let lows = {};            // gameID → cheapestPriceEver
let appdetailsFail = false;
let spotlights = [];
let specials = [];
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
function fakeFetch(url) {
  const u = String(url);
  urls.push(u);
  const q = new URL(u).searchParams;
  if (u.includes('/api/featuredcategories')) {
    const body = { specials: { id: 'cat_specials', items: specials }, status: 1 };
    spotlights.forEach((s, i) => { body[String(i)] = { id: 'cat_spotlight', name: 'Spotlights', items: [s] }; });
    body[String(spotlights.length)] = { id: 'cat_dailydeal', name: 'Daily Deal', items: [{ id: 5, name: 'Daily', discounted: true }] };
    return json(body);
  }
  if (u.includes('/api/appdetails')) {
    if (appdetailsFail) return json(null, 429);
    const id = q.get('appids');
    const de = q.get('l') === 'german';
    return json({ [id]: { success: true, data: { name: `App ${id}`, short_description: de ? 'Ein <b>tolles</b> Spiel &amp; mehr' : 'A <b>great</b> game &amp; more', header_image: `https://cdn.example/${id}.jpg` } } });
  }
  if (u.includes('cheapshark.com/api/1.0/stores')) return json([{ storeID: '7', storeName: 'GOG' }]);
  if (u.includes('cheapshark.com/api/1.0/games?ids=')) {
    const out = {};
    for (const id of q.get('ids').split(',')) if (lows[id]) out[id] = { info: { title: `G${id}` }, cheapestPriceEver: lows[id], deals: [] };
    return json(out);
  }
  if (u.includes('cheapshark.com/api/1.0/deals')) {
    return json([
      { gameID: '1', dealID: 'd1', storeID: '7', title: 'Low Game', salePrice: '4.99', normalPrice: '19.99', savings: '75', steamAppID: '30' },
      { gameID: '2', dealID: 'd2', storeID: '7', title: 'Normal Game', salePrice: '9.99', normalPrice: '39.99', savings: '75', steamAppID: '31' },
    ]);
  }
  if (u.includes('gamerpower.com')) return json([]);
  return json({});
}
const reset = () => { urls = []; lows = {}; appdetailsFail = false; spotlights = []; specials = []; httpLib.clearCache(); cs._lowCache.clear(); };

const inDays = (d) => Math.floor((Date.now() + d * DAY) / 1000);
const spot = (name, body, url) => ({ name, header_image: 'https://shared.akamai.steamstatic.com/spot.jpg', body, url });
const special = (id, o = {}) => ({ id, type: 0, name: `Sale ${id}`, discounted: true, discount_percent: 60, original_price: 2999, final_price: 1199, currency: 'EUR', discount_expiration: inDays(3), header_image: `https://cdn.example/h${id}.jpg`, ...o });

// ---------------- Free Weekends ----------------
section('Steam Free Weekends');
test('Spotlights: „Free Weekend“/„Play for free“ erkannt, Sale-Seiten und andere Spotlights nicht', () => {
  const j = {
    0: { id: 'cat_spotlight', items: [spot('Free Weekend', 'Offer ends %1$s.', 'https://store.steampowered.com/app/1808500')] },
    1: { id: 'cat_spotlight', items: [spot('MIDWEEK DEAL', 'Offer ends %1$s.', 'https://store.steampowered.com/app/108600')] },
    2: { id: 'cat_spotlight', items: [spot('Weekend Deal', 'Play for free until %1$s.', 'https://store.steampowered.com/app/264710/Subnautica/')] },
    3: { id: 'cat_spotlight', items: [spot('Free Weekend', 'Offer ends %1$s.', 'https://store.steampowered.com/sale/SomeFranchise')] },
    4: { id: 'cat_spotlight', items: [spot('FREE WEEKEND', '', 'https://store.steampowered.com/app/1808500/')] },   // doppelt
    5: { id: 'cat_spotlight', items: [spot('Free Weekend', '', 'https://evil.example/app/1')] },
    specials: { id: 'cat_specials', items: [] },
  };
  assert.deepEqual(steam.freeWeekendApps(j).map((a) => a.id), [1808500, 264710]);
  assert.deepEqual(steam.freeWeekendApps(null), []);
  assert.deepEqual(steam.freeWeekendApps({ 0: { id: 'cat_spotlight', items: 'x' } }), []);
});
test('fetchFreeWeekends: englische Erkennung, Texte in Post-Sprache, Ende/Preis aus dem Wochenend-Angebot', async () => {
  reset();
  spotlights = [spot('Free Weekend', 'Play for free until %1$s.', 'https://store.steampowered.com/app/100'), spot('Free Weekend', 'Offer ends %1$s.', 'https://store.steampowered.com/app/200')];
  specials = [special(100), special(200, { discount_expiration: inDays(14) })];   // 200: langes Angebot → Ende offen
  const list = await steam.fetchFreeWeekends('de', regions.byKey('de'));
  assert.equal(list.length, 2);
  const fc = urls.find((u) => u.includes('featuredcategories'));
  assert.ok(fc.includes('l=english') && fc.includes('cc=de'), fc);
  const a = list[0];
  assert.equal(a.title, 'App 100');
  assert.equal(a.description, 'Ein tolles Spiel & mehr');
  assert.equal(a.platform, 'steam-weekend');
  assert.equal(a.kind, 'weekend');
  assert.ok(a.end instanceof Date && a.end.getTime() > Date.now());
  assert.equal(a.discount, 60); assert.equal(a.price, 11.99); assert.equal(a.currency, 'EUR');
  assert.equal(a.url, 'https://store.steampowered.com/app/100/');
  assert.equal(list[1].end, null, 'Angebot länger als ein Wochenende → Ende offen');
  assert.ok(urls.some((u) => u.includes('appdetails?appids=100') && u.includes('l=german') && u.includes('filters=basic')));
});
test('fetchFreeWeekends: appdetails gebremst → Name aus specials; ohne Name/Angebot übersprungen', async () => {
  reset();
  appdetailsFail = true;
  spotlights = [spot('Free Weekend', '', 'https://store.steampowered.com/app/300'), spot('Free Weekend', '', 'https://store.steampowered.com/app/400')];
  specials = [special(300)];
  const list = await steam.fetchFreeWeekends('en', 'us');
  assert.deepEqual(list.map((w) => w.title), ['Sale 300']);
  reset();
  assert.deepEqual(await steam.fetchFreeWeekends('en', 'us'), [], 'keine Spotlights → nichts, kein appdetails-Abruf');
  assert.ok(!urls.some((u) => u.includes('appdetails')));
});
test('Post „gratis spielbar bis …“ statt „zum Behalten“; Stil showEnd respektiert', () => {
  const end = new Date(Date.now() + 2 * DAY);
  const w = { title: 'Fun', description: 'D', url: 'https://store.steampowered.com/app/1/', end, discount: 50, price: 9.99, original: 19.99, currency: 'USD', cc: 'us', image: 'https://cdn.example/x.jpg' };
  const en = fmt.freeWeekend(w, 'en').embeds[0].toJSON();
  assert.equal(en.author.name, '⏳ Steam · Free Weekend');
  assert.equal(en.fields[0].value, '**Free to play** – not free to keep');
  assert.equal(en.fields[1].name, 'Free to play until');
  assert.ok(en.fields[1].value.includes(`<t:${Math.floor(end.getTime() / 1000)}:f>`));
  assert.ok(en.fields[2].value.includes('$9.99') && en.fields[2].value.includes('-50%'), en.fields[2].value);
  assert.ok(!JSON.stringify(en).includes('keep it'), 'kein „behalten“-Versprechen');
  const de = fmt.freeWeekend({ ...w, end: null, discount: 0, price: null }, 'de').embeds[0].toJSON();
  assert.equal(de.fields[1].name, 'Gratis spielbar bis');
  assert.equal(de.fields[1].value, 'Zeitlich begrenzt');
  assert.equal(de.fields.length, 2, 'ohne Rabatt kein Kaufpreis');
  const noEnd = fmt.freeWeekend(w, 'en', { style: { showEnd: false, buttons: false } });
  assert.equal(noEnd.embeds[0].toJSON().fields.length, 2);
  assert.deepEqual(noEnd.components, []);
  assert.ok(fmt.line('en').weekend(w).includes('free to play until'));
  assert.equal(fmt.settingLabel('steam-weekend', 'en'), 'Steam Free Weekends (play free, not keep)');
});
test('Plattform „steam-weekend“: opt-in, kein GamerPower-Abruf dafür, GamerPower-Plattformen unberührt', async () => {
  reset();
  assert.ok(Object.hasOwn(gp.PLATFORMS, 'steam-weekend'), 'Schlüssel bekannt (Befehle/Dashboard)');
  assert.ok(!store.GUILD_DEFAULTS.deals.freePlatforms.includes('steam-weekend'), 'nicht standardmäßig an');
  assert.deepEqual(await gp.fetchGiveaways(['steam-weekend'], false), []);
  assert.equal(urls.length, 0, 'kein GamerPower-Abruf');
  spotlights = [spot('Free Weekend', '', 'https://store.steampowered.com/app/100')];
  specials = [special(100)];
  const only = await dealfeed.collectFree({ freePlatforms: ['steam-weekend'], includeLoot: false }, 'en', { region: regions.byKey('us') });
  assert.deepEqual(only.items.map((it) => [it.platform, it.title, it.weekend]), [['steam-weekend', 'App 100', true]]);
  assert.ok(only.items[0].key.startsWith('sw:100:'));
  assert.ok(!urls.some((u) => u.includes('gamerpower.com')));
  urls = [];
  await dealfeed.collectFree({ freePlatforms: ['steam'], includeLoot: false }, 'en', {});
  assert.ok(!urls.some((u) => u.includes('featuredcategories')), 'ohne Opt-in kein Steam-Abruf');
});
test('Feed: Free Weekend im Gratis-Kanal, gleichzeitiger Rabatt bleibt im Rabatt-Kanal; nicht doppelt', async () => {
  reset();
  spotlights = [spot('Free Weekend', '', 'https://store.steampowered.com/app/100')];
  specials = [special(100, { name: 'App 100', discount_percent: 80 })];
  const gid = ID();
  const g = store.guild(gid);
  g.general.region = 'de';
  Object.assign(g.deals, { freeChannelId: ID(), dealsChannelId: ID(), freePlatforms: ['steam-weekend'], dealStores: ['steam'], minDiscount: 50, maxPrice: 60, minRating: 0, pingRole: null, dealPingRole: null, platformRoles: {} });
  const sent = { free: [], deals: [] };
  const mk = (id, bucket) => ({ id, name: 'c', isTextBased: () => true, send: async (m) => { sent[bucket].push(m); return { id: ID(), crosspost: async () => {} }; } });
  const chans = { [g.deals.freeChannelId]: mk(g.deals.freeChannelId, 'free'), [g.deals.dealsChannelId]: mk(g.deals.dealsChannelId, 'deals') };
  const guild = { id: gid, name: 'Feed', channels: { cache: { get: (id) => chans[id] ?? null }, fetch: async () => null } };
  const r = await dealfeed.runForGuild(guild);
  assert.deepEqual([r.free, r.deals], [1, 1], JSON.stringify(r.errors));
  assert.ok(sent.free[0].embeds[0].toJSON().author.name.includes('Free Weekend'));
  assert.ok(sent.deals[0].embeds[0].toJSON().author.name.startsWith('🎮 Steam · -80%'));
  const again = await dealfeed.runForGuild(guild);
  assert.deepEqual([again.free, again.deals], [0, 0]);
});

// ---------------- Allzeit-Tiefstpreis ----------------
section('Allzeit-Tiefstpreis (CheapShark)');
test('Sammelabfrage in 25er-Paketen, ungültige IDs raus, 6 h Cache je Spiel', async () => {
  reset();
  const ids = Array.from({ length: 30 }, (_, i) => String(i + 1));
  for (const id of ids) lows[id] = { price: '1.00', date: 1700000000 };
  delete lows['30'];
  const now = Date.now();
  const m = await cs.historicLows([...ids, '1', 'abc', '../x', '__proto__'], now);
  const calls = urls.filter((u) => u.includes('/games?ids='));
  assert.equal(calls.length, 2);
  assert.equal(new URL(calls[0]).searchParams.get('ids').split(',').length, 25);
  assert.equal(new URL(calls[1]).searchParams.get('ids').split(',').length, 5);
  assert.deepEqual(m.get('1'), { price: 1, date: new Date(1700000000 * 1000) });
  assert.equal(m.get('30'), null, 'unbekanntes Spiel → null (auch gemerkt)');
  assert.equal(m.size, 30);
  urls = [];
  await cs.historicLows(ids, now + 5 * HOUR);
  assert.equal(urls.length, 0, 'innerhalb von 6 h aus dem Cache');
  await cs.historicLows(['1', '2'], now + 6 * HOUR + 1);
  assert.equal(urls.length, 1, 'nach 6 h neu, wieder gebündelt');
});
test('Ausfall oder seltsame Antwort → kein Abzeichen, kein Fehler, nicht gemerkt', async () => {
  reset();
  const saved = globalThis.fetch;
  httpLib._setRetryDelay(0);
  globalThis.fetch = async () => { throw new TypeError('fetch failed'); };
  try { assert.equal((await cs.historicLows(['5'])).size, 0); } finally { globalThis.fetch = saved; }
  globalThis.fetch = async (u) => { urls.push(String(u)); return json([{ gameID: '5' }]); };   // Array statt Objekt
  try { assert.equal((await cs.historicLows(['5'])).size, 0); } finally { globalThis.fetch = saved; }
  assert.equal(cs._lowCache.size, 0);
});
test('Abzeichen: gleich = „Historic low“, darunter = „New historic low“ mit altem Preis, darüber = nichts', () => {
  const base = { title: 'D', url: 'https://www.cheapshark.com/redirect?dealID=1', store: 'GOG', savings: 75, salePrice: 4.99, normalPrice: 19.99, image: null };
  const date = new Date(1700000000 * 1000);
  const same = fmt.shopDeal({ ...base, lowest: { price: 4.99, date } }, 'en').embeds[0].toJSON();
  assert.ok(same.description.startsWith('📉 **Historic low!**'), same.description);
  assert.ok(same.description.includes('$4.99') && same.description.includes('<t:1700000000:D>'), same.description);
  const below = fmt.shopDeal({ ...base, lowest: { price: 6.5, date } }, 'de').embeds[0].toJSON();
  assert.ok(below.description.startsWith('📉 **Neuer Allzeit-Tiefstpreis!**'), below.description);
  assert.ok(below.description.includes('6,50'), below.description);
  assert.equal(fmt.shopDeal({ ...base, lowest: { price: 3.99, date } }, 'en').embeds[0].toJSON().description, undefined);
  assert.equal(fmt.shopDeal(base, 'en').embeds[0].toJSON().description, undefined, 'ohne Daten nichts');
  assert.ok(fmt.shopDeal({ ...base, lowest: { price: 4.99, date: null } }, 'en').embeds[0].toJSON().description.includes('Lowest price ever ($4.99)'));
  // auch mit sparsamem Stil (kurze Zeile, kein Feld)
  const lean = fmt.shopDeal({ ...base, lowest: { price: 4.99, date } }, 'en', { style: { showRating: false, showOriginal: false, image: 'none', buttons: false } }).embeds[0].toJSON();
  assert.ok(lean.description.includes('Historic low'));
  assert.ok(fmt.line('en').deal({ ...base, lowest: { price: 5, date } }).endsWith('📉 historic low'));
  assert.ok(!fmt.line('en').deal({ ...base, lowest: null }).includes('📉'));
});
test('Feed: CheapShark-Posts bekommen das Abzeichen, Steam-Angebote (Landeswährung) nie', async () => {
  reset();
  lows = { 1: { price: '4.99', date: 1700000000 }, 2: { price: '2.99', date: 1600000000 } };
  specials = [special(77, { discount_percent: 90 })];
  const items = (await dealfeed.collectDeals({ dealStores: ['steam', 'gog'], minDiscount: 50, maxPrice: 60, minRating: 0 }, 'en', { region: regions.byKey('us') })).items;
  const desc = (title) => items.find((it) => it.payload.embeds[0].toJSON().title === title).payload.embeds[0].toJSON().description;
  assert.ok(desc('Low Game')?.includes('Historic low'));
  assert.equal(desc('Normal Game'), undefined);
  assert.equal(desc('Sale 77'), undefined);
  assert.equal(urls.filter((u) => u.includes('/games?ids=')).length, 1, 'eine Sammelabfrage für beide Listen');
});

(async () => {
  globalThis.fetch = fakeFetch;
  httpLib._setRetryDelay(0);
  for (const [name, fn] of queue) {
    if (!fn) { console.log(name); continue; }
    try { await fn(); passed++; console.log('  ✓', name); } catch (err) { failed++; console.log('  ✗', name, '\n    ', String(err.stack || err.message).split('\n').slice(0, 8).join('\n     ')); }
  }
  globalThis.fetch = realFetch;
  store.flush?.();
  fs.rmSync(process.env.DATA_DIR, { recursive: true, force: true });
  console.log(`\n${passed} bestanden, ${failed} fehlgeschlagen`);
  process.exit(failed ? 1 : 0);
})();
