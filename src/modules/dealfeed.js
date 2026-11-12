// Automatischer Deal-Feed: postet neue Gratis-Spiele und starke Rabatte in die eingestellten Kanäle.
const store = require('../lib/store');
const { fetchEpicFree } = require('../lib/deals/epic');
const { fetchGiveaways } = require('../lib/deals/gamerpower');
const { fetchDeals } = require('../lib/deals/cheapshark');
const { fetchSpecials } = require('../lib/deals/steam');
const fmt = require('../lib/deals/format');

const norm = (t) => t.toLowerCase().replace(/[^a-z0-9]/g, '');
const week = () => Math.floor(Date.now() / (7 * 86400000));

async function resolveChannel(guild, id) {
  if (!id) return null;
  const ch = guild.channels.cache.get(id) ?? await guild.channels.fetch(id).catch(() => null);
  return ch?.isTextBased() ? ch : null;
}

function mentionFor(roleId) {
  return roleId ? { content: `<@&${roleId}>`, allowedMentions: { roles: [roleId] } } : { allowedMentions: { parse: [] } };
}

/** Sammelt Gratis-Spiele für einen Server (noch nicht gepostete zuerst gefiltert). */
async function collectFree(cfg) {
  const out = [];
  const errors = [];
  if (cfg.freePlatforms.includes('epic')) {
    try {
      const { current } = await fetchEpicFree();
      for (const g of current) out.push({ key: `epic:${g.id}:${g.end.toISOString().slice(0, 10)}`, platform: 'epic', title: g.title, payload: fmt.epicFree(g) });
    } catch (err) { errors.push(`Epic: ${err.message}`); }
  }
  const gpPlatforms = cfg.freePlatforms;
  if (gpPlatforms.length) {
    try {
      const list = await fetchGiveaways(gpPlatforms, cfg.includeLoot);
      for (const g of list) {
        if (g.platform === 'epic' && cfg.freePlatforms.includes('epic')) continue; // kommt schon über die Epic-API
        out.push({ key: `gp:${g.id}`, platform: g.platform, title: g.title, payload: fmt.giveaway(g) });
      }
    } catch (err) { errors.push(`GamerPower: ${err.message}`); }
  }
  return { items: out, errors };
}

async function collectDeals(cfg) {
  const out = [];
  const errors = [];
  if (cfg.dealStores.includes('steam')) {
    try {
      for (const s of await fetchSpecials()) {
        if (s.discount < cfg.minDiscount || s.price > cfg.maxPrice) continue;
        out.push({ key: `steam:${s.id}:${s.price}`, norm: norm(s.title), titleKey: `t:${norm(s.title)}:${week()}`, payload: fmt.steamSpecial(s) });
      }
    } catch (err) { errors.push(`Steam: ${err.message}`); }
  }
  const shops = cfg.dealStores.filter((s) => s !== 'steam');
  if (shops.length) {
    try {
      const deals = await fetchDeals({ stores: shops, minDiscount: cfg.minDiscount, maxPrice: cfg.maxPrice, minRating: cfg.minRating, pageSize: 40 });
      const seenGames = new Set();
      for (const d of deals) {
        if (seenGames.has(d.gameID)) continue; // pro Spiel nur das beste Angebot
        seenGames.add(d.gameID);
        out.push({ key: `cs:${d.gameID}:${d.storeID}:${d.salePrice}`, norm: norm(d.title), titleKey: `t:${norm(d.title)}:${week()}`, payload: fmt.shopDeal(d) });
      }
    } catch (err) { errors.push(`CheapShark: ${err.message}`); }
  }
  return { items: out, errors };
}

/** Prüft einen Server. @returns {{free:number, deals:number, errors:string[]}} */
async function runForGuild(guild) {
  const cfg = store.guild(guild.id).deals;
  const result = { free: 0, deals: 0, errors: [] };

  const freeCh = await resolveChannel(guild, cfg.freeChannelId);
  const dealCh = await resolveChannel(guild, cfg.dealsChannelId);
  if (!freeCh && !dealCh) return result;

  // Gratis-Spiele immer holen: auch damit gerade kostenlose Spiele nicht zusätzlich als Rabatt erscheinen
  const { items: freeItems, errors: freeErrors } = await collectFree(cfg);
  const freeTitles = new Set(freeItems.map((it) => norm(it.title)));

  if (freeCh) {
    const items = freeItems;
    result.errors.push(...freeErrors);
    let budget = cfg.maxPostsPerRun;
    for (const it of items) {
      if (budget <= 0) break;
      const titleKey = `ft:${norm(it.title)}:${week()}`; // gleiches Spiel aus zwei Quellen nur einmal
      if (store.wasPosted(guild.id, it.key) || store.wasPosted(guild.id, titleKey)) continue;
      const role = cfg.platformRoles[it.platform] || cfg.pingRole;
      try {
        await freeCh.send({ ...it.payload, ...mentionFor(role) });
        store.markPosted(guild.id, it.key);
        store.markPosted(guild.id, titleKey);
        result.free++; budget--;
      } catch (err) { result.errors.push(`Senden in #${freeCh.name}: ${err.message}`); break; }
    }
  }

  if (dealCh) {
    const { items, errors } = await collectDeals(cfg);
    result.errors.push(...errors);
    let budget = cfg.maxPostsPerRun;
    for (const it of items) {
      if (budget <= 0) break;
      if (freeTitles.has(it.norm)) continue;
      if (store.wasPosted(guild.id, it.key) || store.wasPosted(guild.id, it.titleKey)) continue;
      try {
        await dealCh.send({ ...it.payload, ...mentionFor(cfg.dealPingRole) });
        store.markPosted(guild.id, it.key);
        store.markPosted(guild.id, it.titleKey);
        result.deals++; budget--;
      } catch (err) { result.errors.push(`Senden in #${dealCh.name}: ${err.message}`); break; }
    }
  }
  if (result.free || result.deals) {
    store.addEvent(guild.id, { kind: 'deals', title: `🎮 Deal-Feed: ${result.free} gratis, ${result.deals} Rabatte gepostet`, user: null, moderator: null, reason: null, fields: [] });
  }
  return result;
}

async function runAll(client) {
  for (const guild of client.guilds.cache.values()) {
    try {
      const r = await runForGuild(guild);
      if (r.free || r.deals || r.errors.length) {
        console.log(`[deals] ${guild.name}: ${r.free} gratis, ${r.deals} Rabatte${r.errors.length ? ' | Fehler: ' + r.errors.join('; ') : ''}`);
      }
    } catch (err) {
      console.error(`[deals] ${guild.name}:`, err);
    }
  }
  store.prunePosted();
}

function start(client) {
  const minutes = Math.max(10, Number(process.env.DEAL_INTERVAL_MIN) || 30);
  setTimeout(() => runAll(client), 20000);
  setInterval(() => runAll(client), minutes * 60000);
  console.log(`[deals] Feed aktiv, Prüfung alle ${minutes} Minuten`);
}

module.exports = { start, runForGuild, runAll, collectFree, collectDeals };
