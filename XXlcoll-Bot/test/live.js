// Live-Test gegen die echten Deal-APIs (braucht Internet, kein Discord): node test/live.js
// Simuliert einen Server mit zwei Kanälen und prüft, dass der Feed gültige Nachrichten erzeugt und nichts doppelt postet.
const path = require('path');
const os = require('os');
const fs = require('fs');
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'xxlcoll-bot-live-'));

const { fetchEpicFree } = require('../src/lib/deals/epic');
const { fetchGiveaways } = require('../src/lib/deals/gamerpower');
const { fetchDeals, searchGames, gameDetails } = require('../src/lib/deals/cheapshark');
const steam = require('../src/lib/deals/steam');
const store = require('../src/lib/store');
const dealfeed = require('../src/modules/dealfeed');

function fakeChannel(name) {
  const sent = [];
  return {
    name, sent,
    isTextBased: () => true,
    async send(payload) {
      payload.embeds?.forEach((e) => e.toJSON());          // validiert Längen/URLs
      payload.components?.forEach((c) => c.toJSON());
      sent.push(payload);
      return { id: String(sent.length) };
    },
  };
}

(async () => {
  let ok = true;
  const check = async (label, fn) => {
    try { const r = await fn(); console.log(`✓ ${label}: ${r}`); } catch (err) { ok = false; console.log(`✗ ${label}: ${err.message}`); }
  };

  await check('Epic gratis', async () => { const r = await fetchEpicFree(); return `${r.current.length} jetzt (${r.current.map((g) => g.title).join(', ')}), ${r.upcoming.length} demnächst`; });
  await check('GamerPower PC', async () => `${(await fetchGiveaways(['steam', 'gog', 'epic'])).length} Giveaways`);
  await check('GamerPower Konsole', async () => `${(await fetchGiveaways(['playstation', 'xbox', 'switch'])).length} Giveaways`);
  await check('CheapShark Deals', async () => { const d = await fetchDeals({ stores: ['gog', 'humble', 'fanatical'], minDiscount: 70, pageSize: 10 }); return `${d.length} (${d.slice(0, 2).map((x) => `${x.title} @ ${x.store} -${x.savings}%`).join('; ')})`; });
  await check('CheapShark Preisvergleich', async () => { const g = (await searchGames('witcher 3', 1))[0]; const d = await gameDetails(g.gameID); return `${d.title}: ${d.deals.length} Shops, Tiefstpreis $${d.lowest?.price}`; });
  await check('Steam Angebote', async () => { const s = await steam.fetchSpecials(); return `${s.length} (${s.slice(0, 2).map((x) => `${x.title} -${x.discount}% ${x.price}€`).join('; ')})`; });
  await check('Steam Suche', async () => { const s = await steam.search('hades'); return `${s[0].title} ${s[0].price} ${s[0].currency}`; });

  // Feed-Simulation
  store.load();
  const free = fakeChannel('gratis');
  const deals = fakeChannel('rabatte');
  const guild = { id: 'test-guild', name: 'Testserver', channels: { cache: new Map([['1', free], ['2', deals]]), fetch: async () => null } };
  Object.assign(store.guild(guild.id).deals, { freeChannelId: '1', dealsChannelId: '2', maxPostsPerRun: 8, minDiscount: 60, maxPrice: 40, pingRole: '999' });

  await check('Feed Durchlauf 1', async () => {
    const r = await dealfeed.runForGuild(guild);
    if (r.errors.length) throw new Error(r.errors.join('; '));
    const titles = [...free.sent, ...deals.sent].map((p) => p.embeds[0].data.title);
    return `${r.free} gratis + ${r.deals} Rabatte → ${titles.join(' | ')}`;
  });
  await check('Feed Durchlauf 2 (keine Dubletten)', async () => {
    const before = free.sent.length + deals.sent.length;
    const r = await dealfeed.runForGuild(guild);
    const titles = [...free.sent, ...deals.sent].map((p) => p.embeds[0].data.title);
    if (new Set(titles).size !== titles.length) throw new Error('Doppelter Titel gepostet');
    return `${r.free + r.deals} weitere neue Posts (vorher ${before}), keine Dubletten`;
  });
  await check('Ping-Rolle gesetzt', async () => {
    const p = free.sent[0];
    if (!p) return 'kein Gratis-Post zum Prüfen';
    if (p.content !== '<@&999>' || !p.allowedMentions.roles.includes('999')) throw new Error(JSON.stringify(p.allowedMentions));
    return 'ok';
  });

  fs.rmSync(process.env.DATA_DIR, { recursive: true, force: true });
  console.log(ok ? '\nAlles ok.' : '\nEs gab Fehler.');
  process.exit(ok ? 0 : 1);
})();
