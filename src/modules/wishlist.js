// Wunschliste mit Preisalarm: Mitglieder merken sich Steam-Spiele (optional mit Zielpreis) und bekommen eine
// Direktnachricht, wenn der Preis darunter fällt, das Spiel im Angebot ist oder es bei Epic/GamerPower gratis gibt.
// Preise aus der Steam-API (mehrere Spiele pro Abruf) in der Shop-Region, die beim Hinzufügen galt (item.cc: Server-Region bzw.
// in der DM aus der Discord-Sprache). Alte Einträge ohne cc stammen aus der Zeit mit fester Region → 'de' (EUR).
// Der Zielpreis gilt in der Währung dieser Region. Daten je Nutzer, serverübergreifend; /wishlist clear löscht alles.
// Sprache der DMs: beim Benutzen des Befehls am Datensatz gemerkt (entry.lang), sonst DEFAULT_LANG. Texte: locales/*/wishlist.json.
const { EmbedBuilder } = require('discord.js');
const store = require('../lib/store');
const i18n = require('../lib/i18n');
const { getJSON } = require('../lib/http');
const { money, truncate, errInfo } = require('../lib/util');

const LEGACY_CC = 'de';   // Einträge von vor der Regionswahl wurden mit cc=de angelegt
const MAX_PER_USER = 25;
const MAX_USERS = 5000;
const CHECK_EVERY = 3 * 3600000;
const BATCH = 50;

const norm = (t) => String(t ?? '').toLowerCase().replace(/&/g, 'and').replace(/[^a-z0-9]/g, '');

const all = () => store.wishlist();
function entry(userId, create = false, lang = i18n.DEFAULT_LANG) {
  const w = all();
  if (!Object.hasOwn(w, userId)) {
    if (!create) return null;
    if (Object.keys(w).length >= MAX_USERS) throw new Error(i18n.t(lang, 'wishlist.errors.full'));
    w[userId] = { items: [], dmBlocked: false };
  }
  return w[userId];
}
const list = (userId) => entry(userId)?.items ?? [];

/** Sprache für die Preisalarm-DMs merken (nur bei vorhandener Liste; alte Einträge ohne lang → DEFAULT_LANG). */
function setLang(userId, lang) {
  const e = entry(userId);
  if (!e || !i18n.LANGS.includes(lang) || e.lang === lang) return;
  e.lang = lang;
  store.save();
}

/** Steam-Ländercode eines Eintrags (alte Einträge → de). */
const itemCc = (item) => (typeof item?.cc === 'string' && /^[a-z]{2}$/.test(item.cc) ? item.cc : LEGACY_CC);
/** cc aus Region-Objekt ({ cc }) oder String; unbrauchbar → de. */
const ccOf = (region) => {
  const c = typeof region === 'string' ? region : region?.cc;
  return typeof c === 'string' && /^[a-z]{2}$/i.test(c) ? c.toLowerCase() : LEGACY_CC;
};

/** Aktuelle Steam-Preise in einer Region. @returns Map appId → { price, initial, discount, currency } | { free: true } */
async function prices(appIds, cc = LEGACY_CC) {
  cc = ccOf(cc);
  const out = new Map();
  const ids = [...new Set(appIds.map(String))].filter((id) => /^\d{1,10}$/.test(id));
  for (let i = 0; i < ids.length; i += BATCH) {
    const chunk = ids.slice(i, i + BATCH);
    const j = await getJSON(`https://store.steampowered.com/api/appdetails?appids=${chunk.join(',')}&filters=price_overview&cc=${cc}`, { ttl: 30 * 60000 });
    for (const id of chunk) {
      const d = j?.[id];
      if (!d?.success) continue;
      const p = d.data?.price_overview;
      out.set(id, p ? { price: p.final / 100, initial: p.initial / 100, discount: p.discount_percent ?? 0, currency: p.currency || 'EUR' } : { free: true });
    }
  }
  return out;
}

/** Preise für beliebige Einträge, je Region gebündelt abgefragt. @returns Map item → Preis (fehlt = unbekannt) */
async function itemPrices(items) {
  const byCc = new Map();
  for (const it of items) { const cc = itemCc(it); if (!byCc.has(cc)) byCc.set(cc, []); byCc.get(cc).push(it); }
  const out = new Map();
  for (const [cc, group] of byCc) {
    const p = await prices(group.map((x) => x.appId), cc);
    for (const it of group) if (p.has(it.appId)) out.set(it, p.get(it.appId));
  }
  return out;
}

/**
 * Spiel hinzufügen. appId + Titel kommen aus der Steam-Suche (Autovervollständigung). lang = Sprache des Nutzers (Fehler + DMs),
 * region = Shop-Region des Aufrufs ({ cc } oder cc) – Preise und Zielpreis gelten in deren Währung.
 */
async function add(userId, appId, title, target = null, lang = i18n.DEFAULT_LANG, region = LEGACY_CC) {
  if (!/^\d{1,10}$/.test(String(appId))) throw new Error(i18n.t(lang, 'wishlist.errors.pickFromList'));
  const e = entry(userId, true, lang);
  e.dmBlocked = false;
  if (i18n.LANGS.includes(lang)) e.lang = lang;
  const id = String(appId);
  const cc = ccOf(region);
  const existing = e.items.find((x) => x.appId === id);
  if (!existing && e.items.length >= MAX_PER_USER) throw new Error(i18n.t(lang, 'wishlist.errors.max', { max: MAX_PER_USER }));
  const now = (await prices([id], cc).catch(() => new Map())).get(id) ?? null;
  if (now?.free) throw new Error(i18n.t(lang, 'wishlist.errors.alreadyFree', { title }));
  const item = existing ?? { appId: id, title: truncate(String(title), 120), added: Date.now(), lastAlertPrice: null, freeAlerted: null };
  item.cc = cc;   // auch beim Aktualisieren: der neue Zielpreis gilt in der aktuellen Region
  item.target = target == null ? null : Math.round(Number(target) * 100) / 100;
  item.lastAlertPrice = null;
  if (!existing) e.items.push(item);
  store.save();
  return { item, now, updated: Boolean(existing) };
}

function remove(userId, appId) {
  const e = entry(userId);
  if (!e) return false;
  const before = e.items.length;
  e.items = e.items.filter((x) => x.appId !== String(appId));
  if (!e.items.length) delete all()[userId];
  store.save();
  return before !== (e.items?.length ?? 0);
}

function clear(userId) {
  const had = Object.hasOwn(all(), userId);
  delete all()[userId];
  store.save();
  return had;
}

/** Soll für diesen Preis gemeldet werden? (Zielpreis erreicht bzw. ohne Ziel: irgendein Rabatt) */
const hit = (item, p) => Boolean(p && !p.free && (item.target == null ? p.discount > 0 : p.price <= item.target));

function alertEmbed(alerts, lang = i18n.DEFAULT_LANG) {
  const t = (key, vars) => i18n.t(lang, `wishlist.alert.${key}`, vars);
  const e = new EmbedBuilder().setColor(0x57f287).setTitle(t('title'))
    .setDescription(t('description')).setTimestamp();
  for (const a of alerts.slice(0, 20)) {
    const url = `https://store.steampowered.com/app/${a.item.appId}/`;
    const value = a.free
      ? t('freeAt', { where: a.free.where, url: a.free.url })
      : `${a.p.discount ? `~~${money(a.p.initial, a.p.currency, lang)}~~ → ` : ''}**${money(a.p.price, a.p.currency, lang)}**${a.p.discount ? ` (-${a.p.discount}%)` : ''}`
        + `${a.item.target != null ? t('goal', { price: money(a.item.target, a.p.currency, lang) }) : ''} · [Steam](${url})`;
    e.addFields({ name: truncate(a.item.title, 256), value: truncate(value, 1024) });
  }
  e.setFooter({ text: t('footer') });
  return e;
}

/** Aktuelle Gratis-Aktionen (Epic + GamerPower) als Map normTitel → { where, url } */
async function freeTitles() {
  const out = new Map();
  try {
    const { current } = await require('../lib/deals/epic').fetchEpicFree();
    for (const g of current) out.set(norm(g.title), { where: 'Epic Games', url: g.url, key: `epic:${g.id}` });
  } catch { /* Quelle gerade nicht erreichbar */ }
  try {
    for (const g of await require('../lib/deals/gamerpower').fetchGiveaways([], false)) {
      if (!out.has(norm(g.title))) out.set(norm(g.title), { where: g.platforms || 'GamerPower', url: g.url, key: `gp:${g.id}` });
    }
  } catch { /* egal */ }
  return out;
}

/** Alle Wunschlisten prüfen und Treffer per DM melden. @returns Anzahl benachrichtigter Nutzer */
async function check(client) {
  const w = all();
  const users = Object.entries(w).filter(([, e]) => e.items?.length && !e.dmBlocked);
  if (!users.length) return 0;
  const p = await itemPrices(users.flatMap(([, e]) => e.items));   // je Region (cc) gebündelt
  const free = await freeTitles();
  let notified = 0;
  for (const [userId, e] of users) {
    const alerts = [];
    for (const item of e.items) {
      const f = free.get(norm(item.title));
      if (f && item.freeAlerted !== f.key) { alerts.push({ item, free: f, mark: () => { item.freeAlerted = f.key; } }); continue; }
      const cur = p.get(item);
      if (!cur || cur.free) continue;
      if (!hit(item, cur)) { item.lastAlertPrice = null; continue; }           // nicht (mehr) im Angebot → nächstes Angebot wieder melden
      if (item.lastAlertPrice != null && cur.price >= item.lastAlertPrice) continue;   // schon zu diesem Preis gemeldet
      alerts.push({ item, p: cur, mark: () => { item.lastAlertPrice = cur.price; } });
    }
    if (!alerts.length) continue;
    try {
      const user = await client.users.fetch(userId);
      await user.send({ embeds: [alertEmbed(alerts, i18n.LANGS.includes(e.lang) ? e.lang : i18n.DEFAULT_LANG)] });
      for (const a of alerts) a.mark();
      notified++;
    } catch (err) {
      if (err?.code === 50007 || err?.code === 10013) e.dmBlocked = true;   // DMs zu / Nutzer gibt es nicht mehr
      else console.error('[wunschliste]', errInfo(err));
    }
  }
  store.save();
  return notified;
}

function start(client) {
  const run = () => check(client).then((n) => { if (n) console.log(`[wunschliste] ${n} Nutzer benachrichtigt`); }).catch((err) => console.error('[wunschliste]', errInfo(err)));
  setTimeout(run, 3 * 60000).unref?.();
  setInterval(run, CHECK_EVERY).unref?.();
}

module.exports = { start, add, remove, clear, list, entry, setLang, check, prices, itemPrices, itemCc, hit, alertEmbed, MAX_PER_USER, LEGACY_CC, norm };
