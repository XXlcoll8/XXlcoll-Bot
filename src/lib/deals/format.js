// Einheitliche Embeds und Link-Buttons für alle Deal-Quellen. Texte: src/locales/*/deals.json (deals.post.*),
// Sprache = Server-Sprache (Feed) bzw. Sprache des Aufrufers (private Befehlsantworten).
// opts (nur Feed-Posts): { style: deals.style des Servers, guild: Server (Objekt/ID) für eigene Farbe + Fußzeile }.
// Ohne opts: Standard-Aussehen (großes Bild, alle Felder, Knopf) und Standardfarben – so für private Befehlsantworten.
const { ActionRowBuilder, ButtonBuilder, ButtonStyle } = require('discord.js');
const { embed, COLORS, money, ts, truncate } = require('../util');
const i18n = require('../i18n');
const guildprefs = require('../guildprefs');
const { PLATFORMS } = require('./gamerpower');
const { countryName } = require('./region');
const { DEFAULT_CC } = require('./steam');
const { isHistoricLow } = require('./cheapshark');

const PLATFORM_COLOR = { epic: 0x313131, steam: 0x1b2838, gog: 0x86328a, ubisoft: 0x0070ff, ea: 0xff4747, playstation: 0x003791, xbox: 0x107c10, switch: 0xe60012 };
const PLATFORM_EMOJI = { 'steam-weekend': '⏳', epic: '🟦', steam: '🎮', gog: '🟣', ubisoft: '🔷', ea: '🟥', itchio: '🎲', battlenet: '❄️', playstation: '🎮', xbox: '🟩', switch: '🔴', mobile: '📱', 'drm-free': '🔓', pc: '💻' };

const D = i18n.DEFAULT_LANG;
const P = (lang) => (key, vars) => i18n.t(lang, `deals.post.${key}`, vars);

// In Posts heißt „Andere PC-Launcher“ (Einstellung) einfach „PC“.
const platformLabel = (k, lang = D) => (k === 'drm-free' ? P(lang)('drmFree') : k === 'pc' ? P(lang)('pc') : k === 'steam-weekend' ? P(lang)('weekendTag') : PLATFORMS[k]?.label ?? k);

/** Plattform-Name wie in Einstellungen/Befehlen („Andere PC-Launcher“ statt „PC“). */
const settingLabel = (k, lang = D) => (i18n.has(lang, `deals.platformNames.${k}`) ? i18n.t(lang, `deals.platformNames.${k}`) : PLATFORMS[k]?.label ?? k);

const IMAGE_MODES = ['large', 'thumbnail', 'none'];
/** deals.style → vollständige Stil-Angaben (unbekannt/fehlend = Standard: großes Bild, alles an). */
function styleOf(style) {
  const s = style && typeof style === 'object' ? style : {};
  return {
    image: IMAGE_MODES.includes(s.image) ? s.image : 'large',
    showRating: s.showRating !== false,
    showEnd: s.showEnd !== false,
    showOriginal: s.showOriginal !== false,
    buttons: s.buttons !== false,
  };
}
const optsOf = (o) => ({ style: styleOf(o?.style), guild: o?.guild ?? null });

/** Farbe eines Posts: auf einem Server die eigene Farbe (postColor), sonst die übliche. */
const colorOf = (wanted, o) => (o.guild ? guildprefs.postColor(o.guild, wanted) : wanted);

function setPicture(e, url, o) {
  if (!url || o.style.image === 'none') return;
  if (o.style.image === 'thumbnail') e.setThumbnail(url); else e.setImage(url);
}

/** Abschluss: eigene Fußzeile (zuletzt) und Knopf je nach Stil. */
function finish(e, row, o) {
  if (o.guild) guildprefs.applyFooter(e, o.guild);
  return { embeds: [e], components: o.style.buttons ? [row] : [] };
}

/** „~~alt~~ → neu“ bzw. nur „neu“, wenn der Server den Originalpreis ausblendet. */
const was = (original, now, o, sep = ' → ') => (original && o.style.showOriginal ? `~~${original}~~${sep}${now}` : now);

function linkRow(url, label) {
  return new ActionRowBuilder().addComponents(new ButtonBuilder().setStyle(ButtonStyle.Link).setURL(url).setLabel(label));
}

function epicFree(g, upcoming = false, lang = D, opts) {
  const t = P(lang);
  const o = optsOf(opts);
  const orig = g.originalPrice && g.originalPrice !== '0' ? g.originalPrice : null;
  const e = embed(colorOf(PLATFORM_COLOR.epic, o))
    .setAuthor({ name: upcoming ? t('epicSoon') : t('epicNow') })
    .setTitle(g.title)
    .setURL(g.url)
    .setDescription(truncate(g.description, 300) || null)
    .addFields({ name: t('price'), value: was(orig, `**${t('free')}**`, o), inline: true });
  // Kommende Aktionen zeigen immer den Start; „Bis“ nur, wenn der Server Enddaten zeigt
  if (upcoming) e.addFields({ name: t('from'), value: `${ts(g.start, 'f')} (${ts(g.start)})`, inline: true });
  else if (o.style.showEnd) e.addFields({ name: t('until'), value: `${ts(g.end, 'f')} (${ts(g.end)})`, inline: true });
  e.setFooter({ text: t('epicStore') });
  setPicture(e, g.image, o);
  return finish(e, linkRow(g.url, upcoming ? t('viewInStore') : truncate(t('get', { title: g.title }), 80)), o);
}

function giveaway(g, lang = D, opts) {
  const t = P(lang);
  const o = optsOf(opts);
  const e = embed(colorOf(PLATFORM_COLOR[g.platform] ?? COLORS.free, o))
    .setAuthor({ name: `${PLATFORM_EMOJI[g.platform] ?? '🎁'} ${platformLabel(g.platform, lang)} · ${t('freeTag')}` })
    .setTitle(g.title)
    .setURL(g.url)
    .setDescription(truncate(g.description, 350) || null)
    .addFields({ name: t('worth'), value: was(g.worth, `**${t('free')}**`, o), inline: true });
  if (g.end && o.style.showEnd) e.addFields({ name: t('ends'), value: ts(g.end), inline: true });
  e.addFields({ name: t('platform'), value: g.platforms, inline: true });
  if (g.type && g.type !== 'Game') e.addFields({ name: t('kind'), value: g.type === 'DLC' ? t('dlc') : g.type, inline: true });
  setPicture(e, g.image, o);
  e.setFooter({ text: t('sourceGp') });
  return finish(e, linkRow(g.url, t('getNow')), o);
}

/** Steam-Angebot; Preise in s.currency, Fußzeile nennt das Land der Preise (s.cc aus fetchSpecials). */
function steamSpecial(s, lang = D, opts) {
  const t = P(lang);
  const o = optsOf(opts);
  const e = embed(colorOf(PLATFORM_COLOR.steam, o))
    .setAuthor({ name: `🎮 Steam · -${s.discount}%` })
    .setTitle(s.title)
    .setURL(s.url)
    .addFields(
      { name: t('price'), value: was(money(s.original, s.currency, lang), `**${money(s.price, s.currency, lang)}**`, o), inline: true },
      { name: t('discount'), value: `**-${s.discount}%**`, inline: true },
    );
  if (s.end && o.style.showEnd) e.addFields({ name: t('ends'), value: ts(s.end), inline: true });
  setPicture(e, s.image, o);
  e.setFooter({ text: t('steamFooter', { country: countryName(s.cc ?? DEFAULT_CC, lang), currency: s.currency }) });
  return finish(e, linkRow(s.url, t('toSteam')), o);
}

/**
 * „Historic low“-Zeile für ein CheapShark-Angebot mit d.lowest = { price, date } (aus cheapshark.historicLows), sonst null.
 * Unter dem bisherigen Tiefstpreis → „neuer Tiefstpreis“ mit dem alten Wert; gleich → Tiefstpreis seit Datum.
 */
function historicLowLine(d, lang = D) {
  if (!isHistoricLow(d?.salePrice, d?.lowest)) return null;
  const t = P(lang);
  const date = d.lowest.date ? ts(d.lowest.date, 'D') : null;
  if (d.salePrice < d.lowest.price - 0.005) return t(date ? 'lowNew' : 'lowNewNoDate', { price: money(d.lowest.price, 'USD', lang), date });
  return t(date ? 'lowSame' : 'lowSameNoDate', { price: money(d.lowest.price, 'USD', lang), date });
}

/**
 * Steam Free Weekend: gratis SPIELEN bis …, nicht behalten. Ende = Ende des Wochenend-Angebots (falls bekannt),
 * sonst „zeitlich begrenzt“. Hat die App gleichzeitig einen Rabatt, steht der Kaufpreis in der Landeswährung dabei.
 */
function freeWeekend(w, lang = D, opts) {
  const t = P(lang);
  const o = optsOf(opts);
  const e = embed(colorOf(PLATFORM_COLOR.steam, o))
    .setAuthor({ name: `⏳ Steam · ${t('weekendTag')}` })
    .setTitle(w.title)
    .setURL(w.url)
    .setDescription(truncate(w.description, 300) || null)
    .addFields({ name: t('price'), value: t('weekendPlay'), inline: true });
  if (w.end) {
    if (o.style.showEnd) e.addFields({ name: t('weekendUntil'), value: `${ts(w.end, 'f')} (${ts(w.end)})`, inline: true });
  } else e.addFields({ name: t('weekendUntil'), value: t('weekendLimited'), inline: true });
  if (w.discount && w.price != null) {
    e.addFields({ name: t('weekendBuy'), value: `${was(money(w.original, w.currency, lang), `**${money(w.price, w.currency, lang)}**`, o)} (-${w.discount}%)`, inline: true });
  }
  setPicture(e, w.image, o);
  e.setFooter({ text: t('weekendFooter', { country: countryName(w.cc ?? DEFAULT_CC, lang), currency: w.currency }) });
  return finish(e, linkRow(w.url, t('weekendButton')), o);
}

/** CheapShark-Angebot (immer USD, so beschriftet). */
function shopDeal(d, lang = D, opts) {
  const t = P(lang);
  const o = optsOf(opts);
  // Orange ist hier Deko, keine Status-Farbe → eigene Server-Farbe ersetzt sie (postColor ließe warn stehen)
  const e = embed(o.guild ? guildprefs.color(o.guild, COLORS.warn) : COLORS.warn)
    .setAuthor({ name: `🏷️ ${d.store} · -${d.savings}%` })
    .setTitle(d.title)
    .setURL(d.url)
    .addFields(
      { name: t('price'), value: was(money(d.normalPrice, 'USD', lang), `**${money(d.salePrice, 'USD', lang)}**`, o), inline: true },
      { name: t('discount'), value: `**-${d.savings}%**`, inline: true },
    );
  // Allzeit-Tiefstpreis (CheapShark, USD): nur eine kurze Zeile, und nur wenn es wirklich einer ist
  const low = historicLowLine(d, lang);
  if (low) e.setDescription(low);
  if (o.style.showRating) {
    if (d.steamRating) e.addFields({ name: t('steamRating'), value: `${d.steamRating}% (${d.steamRatingText})`, inline: true });
    if (d.metacritic) e.addFields({ name: 'Metacritic', value: String(d.metacritic), inline: true });
  }
  setPicture(e, d.image, o);
  e.setFooter({ text: t('csFooter') });
  return finish(e, linkRow(d.url, t('atStore', { store: d.store })), o);
}

/** Kompakte Listenzeilen für Übersichten: line(lang).epic(g) … */
const line = (lang = D) => {
  const t = P(lang);
  return {
    epic: (g) => `🟦 **[${g.title}](${g.url})** – ${t('lineEpic')} ${ts(g.end)}`,
    giveaway: (g) => `${PLATFORM_EMOJI[g.platform] ?? '🎁'} **[${truncate(g.title, 70)}](${g.url})** · ${platformLabel(g.platform, lang)}${g.worth ? ` · ~~${g.worth}~~` : ''}${g.end ? ` · ${t('lineEnds')} ${ts(g.end)}` : ''}`,
    steam: (s) => `**-${s.discount}%** [${truncate(s.title, 60)}](${s.url}) · ~~${money(s.original, s.currency, lang)}~~ **${money(s.price, s.currency, lang)}**`,
    deal: (d) => `**-${d.savings}%** [${truncate(d.title, 55)}](${d.url}) · ${d.store} · ~~${money(d.normalPrice, 'USD', lang)}~~ **${money(d.salePrice, 'USD', lang)}**${isHistoricLow(d.salePrice, d.lowest) ? ` · 📉 ${t('lineLow')}` : ''}`,
    weekend: (w) => `⏳ **[${truncate(w.title, 70)}](${w.url})** · Steam · ${w.end ? `${t('lineWeekend')} ${ts(w.end)}` : t('lineWeekendOpen')}`,
  };
};

module.exports = { epicFree, giveaway, steamSpecial, shopDeal, freeWeekend, historicLowLine, line, platformLabel, settingLabel, styleOf, PLATFORM_EMOJI, PLATFORM_COLOR };
