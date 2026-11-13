// Einheitliche Embeds und Link-Buttons für alle Deal-Quellen.
const { ActionRowBuilder, ButtonBuilder, ButtonStyle } = require('discord.js');
const { embed, COLORS, money, ts, truncate } = require('../util');
const { PLATFORMS } = require('./gamerpower');

const PLATFORM_COLOR = { epic: 0x313131, steam: 0x1b2838, gog: 0x86328a, ubisoft: 0x0070ff, ea: 0xff4747, playstation: 0x003791, xbox: 0x107c10, switch: 0xe60012 };
const PLATFORM_EMOJI = { epic: '🟦', steam: '🎮', gog: '🟣', ubisoft: '🔷', ea: '🟥', itchio: '🎲', battlenet: '❄️', playstation: '🎮', xbox: '🟩', switch: '🔴', mobile: '📱', 'drm-free': '🔓', pc: '💻' };

const platformLabel = (k) => PLATFORMS[k]?.label ?? (k === 'pc' ? 'PC' : k);

function linkRow(url, label = 'Zum Angebot') {
  return new ActionRowBuilder().addComponents(new ButtonBuilder().setStyle(ButtonStyle.Link).setURL(url).setLabel(label));
}

function epicFree(g, upcoming = false) {
  const e = embed(PLATFORM_COLOR.epic)
    .setAuthor({ name: upcoming ? 'Epic Games · bald gratis' : 'Epic Games · jetzt GRATIS' })
    .setTitle(g.title)
    .setURL(g.url)
    .setDescription(truncate(g.description, 300) || null)
    .addFields(
      { name: 'Preis', value: g.originalPrice && g.originalPrice !== '0' ? `~~${g.originalPrice}~~ → **Gratis**` : '**Gratis**', inline: true },
      upcoming
        ? { name: 'Ab', value: `${ts(g.start, 'f')} (${ts(g.start)})`, inline: true }
        : { name: 'Bis', value: `${ts(g.end, 'f')} (${ts(g.end)})`, inline: true },
    )
    .setFooter({ text: 'Epic Games Store' });
  if (g.image) e.setImage(g.image);
  return { embeds: [e], components: [linkRow(g.url, upcoming ? 'Im Store ansehen' : truncate(`${g.title} holen`, 80))] };
}

function giveaway(g) {
  const e = embed(PLATFORM_COLOR[g.platform] ?? COLORS.free)
    .setAuthor({ name: `${PLATFORM_EMOJI[g.platform] ?? '🎁'} ${platformLabel(g.platform)} · GRATIS` })
    .setTitle(g.title)
    .setURL(g.url)
    .setDescription(truncate(g.description, 350) || null)
    .addFields({ name: 'Wert', value: g.worth ? `~~${g.worth}~~ → **Gratis**` : '**Gratis**', inline: true });
  if (g.end) e.addFields({ name: 'Endet', value: ts(g.end), inline: true });
  e.addFields({ name: 'Plattform', value: g.platforms, inline: true });
  if (g.type && g.type !== 'Game') e.addFields({ name: 'Art', value: g.type === 'DLC' ? 'DLC / Ingame-Item' : g.type, inline: true });
  if (g.image) e.setImage(g.image);
  e.setFooter({ text: 'Quelle: GamerPower' });
  return { embeds: [e], components: [linkRow(g.url, 'Jetzt holen')] };
}

function steamSpecial(s) {
  const e = embed(PLATFORM_COLOR.steam)
    .setAuthor({ name: `🎮 Steam · -${s.discount}%` })
    .setTitle(s.title)
    .setURL(s.url)
    .addFields(
      { name: 'Preis', value: `~~${money(s.original, s.currency)}~~ → **${money(s.price, s.currency)}**`, inline: true },
      { name: 'Rabatt', value: `**-${s.discount}%**`, inline: true },
    );
  if (s.end) e.addFields({ name: 'Endet', value: ts(s.end), inline: true });
  if (s.image) e.setImage(s.image);
  e.setFooter({ text: 'Steam-Angebot · Preise für Deutschland' });
  return { embeds: [e], components: [linkRow(s.url, 'Im Steam-Store')] };
}

function shopDeal(d) {
  const e = embed(COLORS.warn)
    .setAuthor({ name: `🏷️ ${d.store} · -${d.savings}%` })
    .setTitle(d.title)
    .setURL(d.url)
    .addFields(
      { name: 'Preis', value: `~~${money(d.normalPrice, 'USD')}~~ → **${money(d.salePrice, 'USD')}**`, inline: true },
      { name: 'Rabatt', value: `**-${d.savings}%**`, inline: true },
    );
  if (d.steamRating) e.addFields({ name: 'Steam-Bewertung', value: `${d.steamRating}% (${d.steamRatingText})`, inline: true });
  if (d.metacritic) e.addFields({ name: 'Metacritic', value: String(d.metacritic), inline: true });
  if (d.image) e.setImage(d.image);
  e.setFooter({ text: 'Preise in USD laut CheapShark · im Shop gilt der EUR-Preis' });
  return { embeds: [e], components: [linkRow(d.url, `Bei ${d.store}`)] };
}

/** Kompakte Listenzeile für Übersichten */
const line = {
  epic: (g) => `🟦 **[${g.title}](${g.url})** – gratis bis ${ts(g.end)}`,
  giveaway: (g) => `${PLATFORM_EMOJI[g.platform] ?? '🎁'} **[${truncate(g.title, 70)}](${g.url})** · ${platformLabel(g.platform)}${g.worth ? ` · ~~${g.worth}~~` : ''}${g.end ? ` · endet ${ts(g.end)}` : ''}`,
  steam: (s) => `**-${s.discount}%** [${truncate(s.title, 60)}](${s.url}) · ~~${money(s.original, s.currency)}~~ **${money(s.price, s.currency)}**`,
  deal: (d) => `**-${d.savings}%** [${truncate(d.title, 55)}](${d.url}) · ${d.store} · ~~${money(d.normalPrice, 'USD')}~~ **${money(d.salePrice, 'USD')}**`,
};

module.exports = { epicFree, giveaway, steamSpecial, shopDeal, line, platformLabel, PLATFORM_EMOJI };
