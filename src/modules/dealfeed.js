// Automatischer Deal-Feed: postet neue Gratis-Spiele und starke Rabatte in die eingestellten Kanäle.
const { ChannelType, PermissionFlagsBits } = require('discord.js');
const { cleanLog, errInfo, botCanSend } = require('../lib/util');
const store = require('../lib/store');
const i18n = require('../lib/i18n');
const guildprefs = require('../lib/guildprefs');
const { fetchEpicFree } = require('../lib/deals/epic');
const { fetchGiveaways, onlyOfficialLoot, NON_GP } = require('../lib/deals/gamerpower');
const { fetchDeals, historicLows } = require('../lib/deals/cheapshark');
const { fetchSpecials, fetchFreeWeekends, priceScale } = require('../lib/deals/steam');
const fmt = require('../lib/deals/format');
const regions = require('../lib/deals/region');
const sources = require('../lib/deals/sources');

const norm = (t) => t.toLowerCase().replace(/[^a-z0-9]/g, '');
// DLCs/Items: nur frisch veröffentlichte posten. GamerPower führt ~80 aktive Item-Aktionen, viele Monate alt –
// die alle nachzuholen würde den Kanal stundenlang fluten. Spiele werden unabhängig vom Alter gepostet.
const LOOT_MAX_AGE = 3 * 86400000;
const week = () => Math.floor(Date.now() / (7 * 86400000));

async function resolveChannel(guild, id) {
  if (!id) return null;
  const ch = guild.channels.cache.get(id) ?? await guild.channels.fetch(id).catch(() => null);
  return ch?.isTextBased() ? ch : null;
}

// Veröffentlichen (Crosspost): Discord erlaubt ca. 10 je Kanal und Stunde – darüber gäbe es 429 für den ganzen Bot.
const PUBLISH_PER_HOUR = 9;
const published = new Map();   // channelId → Zeitpunkte der letzten Stunde
async function publish(channel, message, cfg) {
  if (!cfg.publish || channel.type !== ChannelType.GuildAnnouncement) return false;
  const now = Date.now();
  const recent = (published.get(channel.id) ?? []).filter((t) => now - t < 3600000);
  if (recent.length >= PUBLISH_PER_HOUR) { published.set(channel.id, recent); return false; }
  recent.push(now);
  published.set(channel.id, recent);
  return message.crosspost().then(() => true).catch(() => false);
}

/** Posts mit Ablaufdatum merken (höchstens 200 je Server), damit sie später als abgelaufen markiert werden. */
function remember(guildId, cfg, channelId, message, end) {
  if (!cfg.markExpired || !end || !message?.id) return;
  const t = end instanceof Date ? end.getTime() : Number(end);
  if (!Number.isFinite(t) || t <= Date.now()) return;
  const list = store.dealMsgs(guildId);
  list[message.id] = { channelId, end: t };
  const ids = Object.keys(list);
  if (ids.length > 200) for (const id of ids.sort((a, b) => list[a].end - list[b].end).slice(0, ids.length - 200)) delete list[id];
  store.save();
}

/** Abgelaufene Deal-Posts grau färben, „Abgelaufen“ davorschreiben und den Knopf entfernen. */
async function markExpired(client) {
  const now = Date.now();
  for (const guild of client.guilds.cache.values()) {
    const list = store.dealMsgs(guild.id);
    const lang = i18n.guildLang(guild);
    for (const [messageId, entry] of Object.entries(list)) {
      if (entry.end > now) continue;
      delete list[messageId];
      const ch = guild.channels.cache.get(entry.channelId);
      if (!ch?.isTextBased() || !ch.permissionsFor(guild.members.me)?.has([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.ReadMessageHistory])) continue;
      const msg = await ch.messages.fetch(messageId).catch(() => null);
      if (!msg || msg.author?.id !== client.user.id || !msg.embeds.length) continue;
      const embeds = msg.embeds.map((e, i) => {
        const j = e.toJSON();
        if (i === 0) {
          j.color = 0x4f545c;
          if (j.author?.name && !j.author.name.startsWith('⌛')) j.author.name = `⌛ ${i18n.t(lang, 'deals.post.expired')} · ${j.author.name}`.slice(0, 256);
          j.footer = { ...(j.footer ?? {}), text: `${j.footer?.text ? `${j.footer.text} · ` : ''}${i18n.t(lang, 'deals.post.ended')}`.slice(0, 2048) };
        }
        return j;
      });
      await msg.edit({ embeds, components: [] }).catch(() => {});
    }
    store.save();
  }
}

function mentionFor(roleId) {
  return roleId ? { content: `<@&${roleId}>`, allowedMentions: { roles: [roleId] } } : { allowedMentions: { parse: [] } };
}

// Eine Rolle höchstens einmal je Durchlauf pingen (beim ersten neuen Post), und frühestens nach PING_GAP_MS wieder.
// Früher bekam jeder Post einen eigenen Ping – sechs Gratis-Spiele = sechs Pings in Sekunden. Das nervt und
// Schutz-Bots wie Wick werten es als Massen-Erwähnung (Steam Discount, 08.12.2026: Bot in Quarantäne).
const PING_GAP_MS = 10 * 60000;
const lastPing = new Map();   // `${guildId}:${roleId}` → Zeitpunkt
function mentionOnce(guildId, roleId, now = Date.now()) {
  if (!roleId) return mentionFor(null);
  const key = `${guildId}:${roleId}`;
  if (now - (lastPing.get(key) ?? 0) < PING_GAP_MS) return mentionFor(null);
  lastPing.set(key, now);
  return mentionFor(roleId);
}

/**
 * Sammelt Gratis-Spiele für einen Server (noch nicht gepostete zuerst gefiltert). lang = Server-Sprache der Posts.
 * opts: { region (Shop-Region, Standard DE), guild (eigene Farbe/Fußzeile) } – Stil kommt aus cfg.style.
 */
async function collectFree(cfg, lang = i18n.DEFAULT_LANG, opts = {}) {
  const look = { style: cfg.style, guild: opts.guild ?? null };
  const out = [];
  const errors = [];
  const epicTitles = new Set();
  if (cfg.freePlatforms.includes('epic')) {
    try {
      const { current } = await fetchEpicFree(lang, opts.region);
      for (const g of current) epicTitles.add(norm(g.title));
      for (const g of current) out.push({ key: `epic:${g.id}:${g.end.toISOString().slice(0, 10)}`, platform: 'epic', platforms: ['epic'], title: g.title, end: g.end, payload: fmt.epicFree(g, false, lang, look) });
    } catch (err) { errors.push(`Epic: ${err.message}`); }
  }
  const gpPlatforms = cfg.freePlatforms.filter((k) => !NON_GP.has(k));
  if (gpPlatforms.length) {
    try {
      const fresh = (await fetchGiveaways(gpPlatforms, cfg.includeLoot))
        .filter((g) => g.type === 'Game' || (g.published && Date.now() - g.published.getTime() < LOOT_MAX_AGE));
      // DLC/Items nur, wenn der Link auf einer offiziellen Seite landet (keine kleinen Gewinnspiel-Seiten)
      for (const g of await onlyOfficialLoot(fresh)) {
        // Nur überspringen, was die Epic-API selbst schon liefert (das Wochen-Gratisspiel). Andere Epic-Aktionen
        // (z. B. Verlags-Aktionen wie „Zi“/„Julai“ im Dez. 2026) kennt nur GamerPower – die fielen früher alle weg.
        if (epicTitles.has(norm(g.title))) continue;
        out.push({ key: `gp:${g.id}`, platform: g.platform, platforms: g.keys ?? [g.platform], title: g.title, end: g.end, payload: fmt.giveaway(g, lang, look) });
      }
    } catch (err) { errors.push(`GamerPower: ${err.message}`); }
  }
  // Steam Free Weekends (opt-in): nur zeitweise gratis spielbar – eigener Post-Typ, zuletzt (Behalten-Aktionen haben Vorrang)
  if (cfg.freePlatforms.includes('steam-weekend')) {
    try {
      for (const w of await fetchFreeWeekends(lang, opts.region)) {
        out.push({ key: `sw:${w.id}:${week()}`, platform: 'steam-weekend', platforms: ['steam-weekend'], title: w.title, end: w.end, weekend: true, payload: fmt.freeWeekend(w, lang, look) });
      }
    } catch (err) { errors.push(`Steam Free Weekend: ${err.message}`); }
  }
  return { items: out, errors };
}

/** Rabatte für einen Server; opts wie collectFree. Steam in der Währung der Region, CheapShark immer USD. */
async function collectDeals(cfg, lang = i18n.DEFAULT_LANG, opts = {}) {
  const look = { style: cfg.style, guild: opts.guild ?? null };
  const out = [];
  const errors = [];
  if (cfg.dealStores.includes('steam')) {
    try {
      for (const s of await fetchSpecials(lang, opts.region)) {
        // maxPrice ist eine Zahl ohne Währung (EUR/USD-Größenordnung) → für INR, PLN … grob hochrechnen
        if (s.discount < cfg.minDiscount || s.price > cfg.maxPrice * priceScale(s.currency)) continue;
        out.push({ key: `steam:${s.id}:${s.price}`, store: 'steam', norm: norm(s.title), titleKey: `t:${norm(s.title)}:${week()}`, end: s.end, payload: fmt.steamSpecial(s, lang, look) });
      }
    } catch (err) { errors.push(`Steam: ${err.message}`); }
  }
  const shops = cfg.dealStores.filter((s) => s !== 'steam');
  if (shops.length) {
    try {
      // Zwei Sichten: die besten Deals UND die neuesten – sonst sieht der Feed immer nur dieselben 40 Spitzenreiter
      // und bemerkt neue Angebote erst, wenn sie dort hineinrutschen. 60 je Abfrage (CheapShark-Maximum), im Cache 10 Min.
      const base = { stores: shops, minDiscount: cfg.minDiscount, maxPrice: cfg.maxPrice, minRating: cfg.minRating, pageSize: 60 };
      const lists = await Promise.allSettled([fetchDeals({ ...base, sortBy: 'Recent' }), fetchDeals({ ...base, sortBy: 'Deal Rating' })]);
      if (lists.every((r) => r.status === 'rejected')) throw lists[0].reason;
      const deals = lists.flatMap((r) => (r.status === 'fulfilled' ? r.value : []));
      // Allzeit-Tiefstpreise in 25er-Paketen, je Spiel 6 h im Cache; fällt das aus, gibt es eben kein Abzeichen
      const lows = await historicLows(deals.map((d) => d.gameID)).catch(() => new Map());
      const seenGames = new Set();
      for (const d of deals) {
        if (seenGames.has(d.gameID)) continue; // pro Spiel nur das beste Angebot
        seenGames.add(d.gameID);
        const low = lows.get(String(d.gameID));
        if (low) d.lowest = low;
        out.push({ key: `cs:${d.gameID}:${d.storeID}:${d.salePrice}`, store: sources.storeKeyById(d.storeID), norm: norm(d.title), titleKey: `t:${norm(d.title)}:${week()}`, payload: fmt.shopDeal(d, lang, look) });
      }
    } catch (err) { errors.push(`CheapShark: ${err.message}`); }
  }
  return { items: out, errors };
}

/**
 * Prüft einen Server. errors sind Texte in der Server-Sprache; sourceErrors zählt nur ausgefallene Quellen
 * (nicht Sendefehler) – danach richtet sich der zweite Versuch in runAll.
 * @returns {{free:number, deals:number, errors:string[], sourceErrors:number}}
 */
async function runForGuild(guild) {
  const cfg = store.guild(guild.id).deals;
  const lang = i18n.guildLang(guild);
  const result = { free: 0, deals: 0, errors: [], sourceErrors: 0 };
  if (!guildprefs.enabled(guild, 'deals')) return { ...result, disabled: true };   // Modul auf diesem Server abgeschaltet
  const opts = { region: regions.ofGuild(guild), guild };
  if (cfg.mode === 'self-select') return runSelfSelect(guild, cfg, lang, opts, result);

  const freeCh = await resolveChannel(guild, cfg.freeChannelId);
  const dealCh = await resolveChannel(guild, cfg.dealsChannelId);
  if (!freeCh && !dealCh) return result;

  // Gratis-Spiele immer holen: auch damit gerade kostenlose Spiele nicht zusätzlich als Rabatt erscheinen
  const { items: freeItems, errors: freeErrors } = await collectFree(cfg, lang, opts);
  // Free Weekends zählen nicht: das Spiel ist nur ausleihbar, ein gleichzeitiger Rabatt darf trotzdem in den Rabatt-Kanal
  const freeTitles = new Set(freeItems.filter((it) => !it.weekend).map((it) => norm(it.title)));

  if (freeCh) {
    const items = freeItems;
    result.errors.push(...freeErrors);
    result.sourceErrors += freeErrors.length;
    let budget = cfg.maxPostsPerRun;
    for (const it of items) {
      if (budget <= 0) break;
      const titleKey = `ft:${norm(it.title)}:${week()}`; // gleiches Spiel aus zwei Quellen nur einmal
      if (store.wasPosted(guild.id, it.key) || store.wasPosted(guild.id, titleKey)) continue;
      const role = cfg.platformRoles[it.platform] || cfg.pingRole;
      try {
        const msg = await freeCh.send({ ...it.payload, ...mentionOnce(guild.id, role) });
        await publish(freeCh, msg, cfg);
        remember(guild.id, cfg, freeCh.id, msg, it.end);
        store.markPosted(guild.id, it.key);
        store.markPosted(guild.id, titleKey);
        result.free++; budget--;
      } catch (err) { result.errors.push(i18n.t(lang, 'deals.feed.sendError', { channel: freeCh.name, error: err.message })); break; }
    }
  }

  if (dealCh) {
    const { items, errors } = await collectDeals(cfg, lang, opts);
    result.errors.push(...errors);
    result.sourceErrors += errors.length;
    let budget = cfg.maxPostsPerRun;
    for (const it of items) {
      if (budget <= 0) break;
      if (freeTitles.has(it.norm)) continue;
      if (store.wasPosted(guild.id, it.key) || store.wasPosted(guild.id, it.titleKey)) continue;
      try {
        const msg = await dealCh.send({ ...it.payload, ...mentionOnce(guild.id, cfg.dealPingRole) });
        await publish(dealCh, msg, cfg);
        remember(guild.id, cfg, dealCh.id, msg, it.end);
        store.markPosted(guild.id, it.key);
        store.markPosted(guild.id, it.titleKey);
        result.deals++; budget--;
      } catch (err) { result.errors.push(i18n.t(lang, 'deals.feed.sendError', { channel: dealCh.name, error: err.message })); break; }
    }
  }
  if (result.free || result.deals) {
    store.addEvent(guild.id, { kind: 'deals', title: i18n.t(lang, 'deals.feed.event', { free: result.free, deals: result.deals }), user: null, moderator: null, reason: null, fields: [] });
  }
  return result;
}

/** Hat der Server überhaupt ein Ziel für Posts? (Befehl /dealfeed now, Dashboard „Jetzt prüfen“) */
function hasTargets(cfg) {
  if (cfg.mode === 'self-select') return cfg.selfSelect.sources.some((k) => Object.hasOwn(cfg.selfSelect.channels, k) && cfg.selfSelect.channels[k]);
  return Boolean(cfg.freeChannelId || cfg.dealsChannelId);
}

/**
 * Modus „self-select“: jede Aktion in den Kanal jeder passenden gewählten Quelle (lib/deals/sources.js).
 * Abgefragt werden nur die Plattformen/Shops der Quellen, die gerade einen beschreibbaren Kanal haben. Entdoppelt wird
 * je Server und Aktion (ein Spiel in steam + gog zählt einmal, geht aber in beide Kanäle). Pings nur mit pingOnPost,
 * dann die Quellen-Rolle über mentionOnce. Ein Kanal mit Sendefehler wird für den Rest des Durchlaufs übersprungen.
 */
async function runSelfSelect(guild, cfg, lang, opts, result) {
  const ss = cfg.selfSelect;
  const targets = new Map();   // Quelle → Kanal
  for (const key of ss.sources) {
    if (!sources.isSource(key) || !Object.hasOwn(ss.channels, key)) continue;
    const ch = await resolveChannel(guild, ss.channels[key]);
    if (ch && botCanSend(ch, { embeds: true })) targets.set(key, ch);
  }
  if (!targets.size) return result;
  const active = [...targets.keys()];
  const eff = { ...cfg, freePlatforms: sources.freePlatformsFor(active), dealStores: sources.storesFor(active) };
  const failedCh = new Set();
  const roleOf = (key) => (ss.pingOnPost && Object.hasOwn(ss.roles, key) && guild.roles?.cache?.has(ss.roles[key]) ? ss.roles[key] : null);

  /** In alle Kanäle der Quellen senden; true, wenn mindestens ein Kanal es bekommen hat. */
  const deliver = async (it, keys) => {
    let any = false;
    for (const key of keys) {
      const ch = targets.get(key);
      if (!ch || failedCh.has(ch.id)) continue;
      try {
        const msg = await ch.send({ ...it.payload, ...mentionOnce(guild.id, roleOf(key)) });
        await publish(ch, msg, cfg);
        remember(guild.id, cfg, ch.id, msg, it.end);
        any = true;
      } catch (err) {
        failedCh.add(ch.id);
        result.errors.push(i18n.t(lang, 'deals.feed.sendError', { channel: ch.name, error: err.message }));
      }
    }
    return any;
  };

  const { items: freeItems, errors: freeErrors } = await collectFree(eff, lang, opts);
  result.errors.push(...freeErrors);
  result.sourceErrors += freeErrors.length;
  const freeTitles = new Set(freeItems.filter((it) => !it.weekend).map((it) => norm(it.title)));
  let budget = cfg.maxPostsPerRun;
  for (const it of freeItems) {
    if (budget <= 0) break;
    const keys = sources.sourcesOfPlatforms(it.platforms ?? [it.platform]).filter((k) => targets.has(k));
    if (!keys.length) continue;
    const titleKey = `ft:${norm(it.title)}:${week()}`;
    if (store.wasPosted(guild.id, it.key) || store.wasPosted(guild.id, titleKey)) continue;
    if (await deliver(it, keys)) {
      store.markPosted(guild.id, it.key);
      store.markPosted(guild.id, titleKey);
      result.free++; budget--;
    }
  }

  if (eff.dealStores.length) {
    const { items, errors } = await collectDeals(eff, lang, opts);
    result.errors.push(...errors);
    result.sourceErrors += errors.length;
    budget = cfg.maxPostsPerRun;
    for (const it of items) {
      if (budget <= 0) break;
      if (freeTitles.has(it.norm)) continue;
      const keys = sources.sourcesOfStore(it.store).filter((k) => targets.has(k));
      if (!keys.length) continue;
      if (store.wasPosted(guild.id, it.key) || store.wasPosted(guild.id, it.titleKey)) continue;
      if (await deliver(it, keys)) {
        store.markPosted(guild.id, it.key);
        store.markPosted(guild.id, it.titleKey);
        result.deals++; budget--;
      }
    }
  }
  if (result.free || result.deals) {
    store.addEvent(guild.id, { kind: 'deals', title: i18n.t(lang, 'deals.feed.event', { free: result.free, deals: result.deals }), user: null, moderator: null, reason: null, fields: [] });
  }
  return result;
}

// Fallen Quellen aus (z. B. nächtliche Zwangstrennung des Routers), wird nicht erst beim nächsten
// regulären Lauf (30 Min.) nachgeholt, sondern einmal nach RETRY_MS – nur für die betroffenen Server.
const RETRY_MS = 2 * 60000;
let running = false;
let retryTimer = null;

/** @param {string[]|null} onlyIds nur diese Server (Wiederholung), sonst alle */
async function runAll(client, onlyIds = null) {
  if (running) return { skipped: true };
  running = true;
  const failed = [];
  try {
    const guilds = (onlyIds ? onlyIds.map((id) => client.guilds.cache.get(id)).filter(Boolean) : [...client.guilds.cache.values()])
      .filter((g) => guildprefs.enabled(g, 'deals'));
    for (const guild of guilds) {
      try {
        const r = await runForGuild(guild);
        if (r.sourceErrors) failed.push(guild.id);
        if (r.free || r.deals || r.errors.length) {
          console.log(`[deals] ${cleanLog(guild.name)}${onlyIds ? ' (2. Versuch)' : ''}: ${r.free} gratis, ${r.deals} Rabatte${r.errors.length ? ' | Fehler: ' + cleanLog(r.errors.join('; '), 500) : ''}`);
        }
      } catch (err) {
        console.error(`[deals] ${cleanLog(guild.name)}:`, errInfo(err));
      }
    }
    store.prunePosted();
  } finally {
    running = false;
  }
  if (failed.length && !onlyIds && !retryTimer) {
    console.log(`[deals] Quellen nicht erreichbar – neuer Versuch in ${RETRY_MS / 60000} Minuten für ${failed.length} Server`);
    retryTimer = setTimeout(() => { retryTimer = null; runAll(client, failed).catch(() => {}); }, RETRY_MS);
    retryTimer.unref?.();
  }
  return { failed };
}

function start(client) {
  const minutes = Math.max(10, Number(process.env.DEAL_INTERVAL_MIN) || 30);
  setTimeout(() => runAll(client), 20000);
  setInterval(() => markExpired(client).catch((err) => console.error('[deals] Ablauf markieren:', errInfo(err))), 10 * 60000).unref?.();
  setInterval(() => runAll(client), minutes * 60000);
  console.log(`[deals] Feed aktiv, Prüfung alle ${minutes} Minuten`);
}

function cancelRetry() { clearTimeout(retryTimer); retryTimer = null; }

module.exports = { start, runForGuild, hasTargets, runAll, cancelRetry, collectFree, collectDeals, markExpired, publish, remember, mentionOnce, _lastPing: lastPing };
