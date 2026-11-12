// Öffentliche Deal-Befehle + /dealfeed (Einstellungen für automatische Posts)
const { SlashCommandBuilder, PermissionFlagsBits, InteractionContextType, ChannelType, MessageFlags, ActionRowBuilder, ButtonBuilder, ButtonStyle } = require('discord.js');
const store = require('../lib/store');
const { fetchEpicFree } = require('../lib/deals/epic');
const { fetchGiveaways, PLATFORMS } = require('../lib/deals/gamerpower');
const { fetchDeals, searchGames, gameDetails, STORES } = require('../lib/deals/cheapshark');
const steam = require('../lib/deals/steam');
const fmt = require('../lib/deals/format');
const dealfeed = require('../modules/dealfeed');
const { embed, COLORS, money, ts, ok, fail, truncate } = require('../lib/util');

const PLATFORM_CHOICES = Object.entries(PLATFORMS).map(([value, p]) => ({ name: p.label, value }));
const STORE_CHOICES = Object.entries(STORES).map(([value, s]) => ({ name: s.label, value }));

/** Zeilen in ein Embed packen (Beschreibung max. 4096 Zeichen, Rest wird gezählt) */
function listEmbeds(title, lines, color, footer) {
  let desc = '';
  let used = 0;
  for (const l of lines) {
    if ((desc + '\n' + l).length > 3900) break;
    desc += (desc ? '\n' : '') + l;
    used++;
  }
  if (used < lines.length) desc += `\n… und ${lines.length - used} weitere`;
  const e = embed(color).setTitle(title).setDescription(desc);
  if (footer) e.setFooter({ text: footer });
  return [e];
}

async function safe(i, fn) {
  await i.deferReply();
  try { return await fn(); } catch (err) {
    console.error('[deals]', err);
    return i.editReply({ content: `❌ Die Deal-Quelle antwortet gerade nicht (${err.message}). Versuch es gleich nochmal.` });
  }
}

const gratis = {
  data: new SlashCommandBuilder().setName('gratis').setDescription('Aktuell kostenlose Spiele (Epic, Steam, GOG, Konsolen …)')
    .addStringOption((o) => o.setName('plattform').setDescription('Nur eine Plattform').addChoices(...PLATFORM_CHOICES))
    .addBooleanOption((o) => o.setName('dlc').setDescription('Auch DLCs / Ingame-Items zeigen')),
  execute: (i) => safe(i, async () => {
    const platform = i.options.getString('plattform');
    const lines = [];
    let epicTitles = new Set();
    if (!platform || platform === 'epic') {
      const { current } = await fetchEpicFree();
      for (const g of current) { lines.push(fmt.line.epic(g)); epicTitles.add(g.title.toLowerCase()); }
    }
    const list = await fetchGiveaways(platform ? [platform] : [], i.options.getBoolean('dlc') ?? false);
    for (const g of list) {
      if (g.platform === 'epic' && [...epicTitles].some((t) => g.title.toLowerCase().includes(t))) continue;
      lines.push(fmt.line.giveaway(g));
    }
    if (!lines.length) return i.editReply('Gerade keine Gratis-Spiele gefunden. 😕');
    const title = `🎁 Gratis-Spiele${platform ? ' · ' + PLATFORMS[platform].label : ''} (${lines.length})`;
    return i.editReply({ embeds: listEmbeds(title, lines.slice(0, 40), COLORS.free, 'Quellen: Epic Games Store, GamerPower') });
  }),
};

const epic = {
  data: new SlashCommandBuilder().setName('epic').setDescription('Epic Games: jetzt gratis und nächste Woche gratis'),
  execute: (i) => safe(i, async () => {
    const { current, upcoming } = await fetchEpicFree();
    const shown = current.slice(0, 5);
    const embeds = shown.map((g) => fmt.epicFree(g).embeds[0]);
    // Ein Button pro Spiel, mit Spielnamen – sonst steht unter allen Embeds nur mehrfach „Jetzt holen“
    const components = shown.length ? [new ActionRowBuilder().addComponents(shown.map((g) =>
      new ButtonBuilder().setStyle(ButtonStyle.Link).setURL(g.url).setLabel(truncate(`${g.title} holen`, 80))))] : [];
    if (upcoming.length) {
      embeds.push(embed(0x313131).setTitle('⏭️ Demnächst gratis')
        .setDescription(upcoming.map((g) => `**[${g.title}](${g.url})** – ab ${ts(g.start, 'f')} (${ts(g.start)})`).join('\n')));
    }
    if (!embeds.length) return i.editReply('Bei Epic ist gerade nichts gratis.');
    return i.editReply({ embeds: embeds.slice(0, 10), components });
  }),
};

const deals = {
  data: new SlashCommandBuilder().setName('deals').setDescription('Aktuelle Top-Rabatte aus vielen Shops')
    .addStringOption((o) => o.setName('shop').setDescription('Nur ein Shop').addChoices(...STORE_CHOICES))
    .addIntegerOption((o) => o.setName('min_rabatt').setDescription('Mindest-Rabatt in % (Standard 50)').setMinValue(0).setMaxValue(100))
    .addNumberOption((o) => o.setName('max_preis').setDescription('Höchstpreis (USD)').setMinValue(0))
    .addStringOption((o) => o.setName('sortierung').setDescription('Sortierung').addChoices(
      { name: 'Bester Deal (Standard)', value: 'Deal Rating' }, { name: 'Höchster Rabatt', value: 'Savings' },
      { name: 'Günstigster Preis', value: 'Price' }, { name: 'Beste Bewertung', value: 'Reviews' }, { name: 'Neueste', value: 'Recent' })),
  execute: (i) => safe(i, async () => {
    const shop = i.options.getString('shop');
    const list = await fetchDeals({
      stores: shop ? [shop] : Object.keys(STORES),
      minDiscount: i.options.getInteger('min_rabatt') ?? 50,
      maxPrice: i.options.getNumber('max_preis') ?? undefined,
      sortBy: i.options.getString('sortierung') ?? 'Deal Rating',
      pageSize: 60,
    });
    const seen = new Set();
    const lines = list.filter((d) => !seen.has(d.gameID) && seen.add(d.gameID)).slice(0, 20).map(fmt.line.deal);
    if (!lines.length) return i.editReply('Keine passenden Angebote gefunden.');
    return i.editReply({ embeds: listEmbeds(`🏷️ Top-Deals${shop ? ' · ' + STORES[shop].label : ''}`, lines, COLORS.warn, 'Preise in USD laut CheapShark – im Shop gilt der EUR-Preis') });
  }),
};

const steamAngebote = {
  data: new SlashCommandBuilder().setName('steam-angebote').setDescription('Aktuelle Steam-Angebote mit Euro-Preisen')
    .addIntegerOption((o) => o.setName('min_rabatt').setDescription('Mindest-Rabatt in %').setMinValue(0).setMaxValue(100)),
  execute: (i) => safe(i, async () => {
    const min = i.options.getInteger('min_rabatt') ?? 0;
    const list = (await steam.fetchSpecials()).filter((s) => s.discount >= min).sort((a, b) => b.discount - a.discount);
    if (!list.length) return i.editReply('Keine passenden Steam-Angebote gefunden.');
    return i.editReply({ embeds: listEmbeds(`🎮 Steam-Angebote (${list.length})`, list.slice(0, 25).map(fmt.line.steam), COLORS.steam, 'Preise für Deutschland · store.steampowered.com') });
  }),
};

const preis = {
  data: new SlashCommandBuilder().setName('preis').setDescription('Preisvergleich für ein Spiel: Steam (EUR) + alle Shops + Tiefstpreis')
    .addStringOption((o) => o.setName('spiel').setDescription('Spielname').setRequired(true).setMaxLength(100)),
  execute: (i) => safe(i, async () => {
    const q = i.options.getString('spiel', true);
    const [steamHits, csHits] = await Promise.all([steam.search(q).catch(() => []), searchGames(q, 5).catch(() => [])]);
    // Exakter Titeltreffer vor dem ersten Suchergebnis („Hades“ soll nicht „Hades II“ liefern)
    const n = (t) => t.toLowerCase().replace(/[^a-z0-9]/g, '');
    const st = steamHits.find((h) => n(h.title) === n(q)) ?? steamHits[0];
    const cs = (st && csHits.find((g) => g.steamAppID === String(st.id))) || csHits.find((g) => n(g.title) === n(q)) || csHits[0];
    if (!st && !cs) return i.editReply(`Nichts gefunden für „${truncate(q, 80)}“.`);

    const details = cs ? await gameDetails(cs.gameID).catch(() => null) : null;
    const title = st?.title ?? details?.title ?? cs.title;
    const e = embed(COLORS.brand).setTitle(`💶 ${title}`);
    if (st) {
      e.setURL(st.url).setImage(st.image);
      const off = st.original > st.price ? Math.round((1 - st.price / st.original) * 100) : 0;
      e.addFields({
        name: 'Steam (Deutschland)',
        value: st.free ? '**Kostenlos**' : off ? `~~${money(st.original, st.currency)}~~ **${money(st.price, st.currency)}** (-${off}%)` : `**${money(st.price, st.currency)}**`,
        inline: true,
      });
      if (st.metascore) e.addFields({ name: 'Metascore', value: String(st.metascore), inline: true });
    }
    if (details?.deals.length) {
      e.addFields({
        name: 'Günstigste Shops (USD)',
        value: details.deals.slice(0, 8).map((d) => `[${d.store}](${d.url}): **${money(d.price, 'USD')}**${d.savings ? ` (-${d.savings}%)` : ''}`).join('\n'),
      });
    }
    if (details?.lowest) e.addFields({ name: 'Allzeit-Tiefstpreis', value: `${money(details.lowest.price, 'USD')} am ${ts(details.lowest.date, 'D')}`, inline: true });
    if (!st && details?.thumb) e.setThumbnail(details.thumb);
    e.setFooter({ text: 'Quellen: Steam Store, CheapShark' });
    return i.editReply({ embeds: [e] });
  }),
};

// ---------- /dealfeed ----------
const ROLE_TARGETS = [{ name: 'Alle Gratis-Spiele', value: '_free' }, { name: 'Rabatt-Posts', value: '_deals' }, ...PLATFORM_CHOICES];

const dealfeedCmd = {
  data: new SlashCommandBuilder().setName('dealfeed').setDescription('Automatische Deal-Posts einrichten')
    .setContexts(InteractionContextType.Guild)
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .addSubcommand((s) => s.setName('gratis-kanal').setDescription('Kanal für Gratis-Spiele')
      .addChannelOption((o) => o.setName('kanal').setDescription('Kanal').setRequired(true).addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement)))
    .addSubcommand((s) => s.setName('rabatt-kanal').setDescription('Kanal für Rabatte (Steam, GOG, Humble …)')
      .addChannelOption((o) => o.setName('kanal').setDescription('Kanal').setRequired(true).addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement)))
    .addSubcommand((s) => s.setName('filter').setDescription('Welche Rabatte gepostet werden')
      .addIntegerOption((o) => o.setName('min_rabatt').setDescription('Mindest-Rabatt in %').setMinValue(1).setMaxValue(100))
      .addNumberOption((o) => o.setName('max_preis').setDescription('Höchstpreis').setMinValue(0))
      .addIntegerOption((o) => o.setName('min_bewertung').setDescription('Steam-Bewertung mind. % (0 = egal)').setMinValue(0).setMaxValue(100))
      .addIntegerOption((o) => o.setName('max_posts').setDescription('Max. Posts pro Durchlauf').setMinValue(1).setMaxValue(20))
      .addBooleanOption((o) => o.setName('dlc').setDescription('Auch Gratis-DLCs / Ingame-Items')))
    .addSubcommand((s) => s.setName('plattform').setDescription('Gratis-Spiele einer Plattform an/aus')
      .addStringOption((o) => o.setName('plattform').setDescription('Plattform').setRequired(true).addChoices(...PLATFORM_CHOICES))
      .addBooleanOption((o) => o.setName('an').setDescription('an/aus').setRequired(true)))
    .addSubcommand((s) => s.setName('shop').setDescription('Rabatte eines Shops an/aus')
      .addStringOption((o) => o.setName('shop').setDescription('Shop').setRequired(true).addChoices(...STORE_CHOICES))
      .addBooleanOption((o) => o.setName('an').setDescription('an/aus').setRequired(true)))
    .addSubcommand((s) => s.setName('rolle').setDescription('Rolle, die bei neuen Posts gepingt wird')
      .addStringOption((o) => o.setName('fuer').setDescription('Für welche Posts?').setRequired(true).addChoices(...ROLE_TARGETS))
      .addRoleOption((o) => o.setName('rolle').setDescription('Rolle (leer = keine Erwähnung)')))
    .addSubcommand((s) => s.setName('jetzt').setDescription('Sofort nach neuen Deals suchen und posten'))
    .addSubcommand((s) => s.setName('aus').setDescription('Feed abschalten')
      .addStringOption((o) => o.setName('art').setDescription('Welchen?').setRequired(true).addChoices({ name: 'Gratis-Spiele', value: 'free' }, { name: 'Rabatte', value: 'deals' }, { name: 'Beide', value: 'both' })))
    .addSubcommand((s) => s.setName('status').setDescription('Zeigt die Feed-Einstellungen')),
  async execute(i) {
    const cfg = store.guild(i.guild.id).deals;
    const sub = i.options.getSubcommand();
    const setToggle = (arr, key, on) => { const has = arr.includes(key); if (on && !has) arr.push(key); if (!on && has) arr.splice(arr.indexOf(key), 1); };

    if (sub === 'gratis-kanal' || sub === 'rabatt-kanal') {
      const ch = i.options.getChannel('kanal', true);
      const perms = ch.permissionsFor(i.guild.members.me);
      if (!perms?.has(['ViewChannel', 'SendMessages', 'EmbedLinks'])) return fail(i, `Mir fehlen in <#${ch.id}> Rechte (Kanal sehen, Nachrichten senden, Links einbetten).`);
      cfg[sub === 'gratis-kanal' ? 'freeChannelId' : 'dealsChannelId'] = ch.id;
      store.save();
      return ok(i, `${sub === 'gratis-kanal' ? 'Gratis-Spiele' : 'Rabatte'} werden in <#${ch.id}> gepostet. Mit \`/dealfeed jetzt\` sofort starten.`);
    }
    if (sub === 'filter') {
      const map = { min_rabatt: 'minDiscount', max_preis: 'maxPrice', min_bewertung: 'minRating', max_posts: 'maxPostsPerRun' };
      for (const [opt, key] of Object.entries(map)) {
        const v = opt === 'max_preis' ? i.options.getNumber(opt) : i.options.getInteger(opt);
        if (v != null) cfg[key] = v;
      }
      const dlc = i.options.getBoolean('dlc');
      if (dlc != null) cfg.includeLoot = dlc;
      store.save();
      return ok(i, `Filter: ab **-${cfg.minDiscount}%**, bis **${cfg.maxPrice}**, Bewertung ≥ **${cfg.minRating}%**, max. **${cfg.maxPostsPerRun}** Posts/Durchlauf, DLCs ${cfg.includeLoot ? 'an' : 'aus'}.`);
    }
    if (sub === 'plattform') {
      const p = i.options.getString('plattform', true);
      setToggle(cfg.freePlatforms, p, i.options.getBoolean('an', true));
      store.save();
      return ok(i, `Gratis-Spiele: ${cfg.freePlatforms.map((k) => PLATFORMS[k]?.label ?? k).join(', ') || 'keine Plattform'}.`);
    }
    if (sub === 'shop') {
      const s = i.options.getString('shop', true);
      setToggle(cfg.dealStores, s, i.options.getBoolean('an', true));
      store.save();
      return ok(i, `Rabatt-Shops: ${cfg.dealStores.map((k) => STORES[k]?.label ?? k).join(', ') || 'keiner'}.`);
    }
    if (sub === 'rolle') {
      const target = i.options.getString('fuer', true);
      const role = i.options.getRole('rolle');
      if (target === '_free') cfg.pingRole = role?.id ?? null;
      else if (target === '_deals') cfg.dealPingRole = role?.id ?? null;
      else if (role) cfg.platformRoles[target] = role.id;
      else delete cfg.platformRoles[target];
      store.save();
      return ok(i, role ? `<@&${role.id}> wird bei ${ROLE_TARGETS.find((t) => t.value === target).name} gepingt.` : 'Erwähnung entfernt.');
    }
    if (sub === 'jetzt') {
      if (!cfg.freeChannelId && !cfg.dealsChannelId) return fail(i, 'Erst einen Kanal setzen: `/dealfeed gratis-kanal` oder `/dealfeed rabatt-kanal`.');
      await i.deferReply({ flags: MessageFlags.Ephemeral });
      const r = await dealfeed.runForGuild(i.guild);
      return ok(i, `Fertig: ${r.free} Gratis-Spiel(e), ${r.deals} Rabatt(e) gepostet.${r.errors.length ? `\n⚠️ ${r.errors.join('\n⚠️ ')}` : ''}${!r.free && !r.deals ? '\n(Nichts Neues – bereits gepostete Deals werden nicht wiederholt.)' : ''}`);
    }
    if (sub === 'aus') {
      const art = i.options.getString('art', true);
      if (art !== 'deals') cfg.freeChannelId = null;
      if (art !== 'free') cfg.dealsChannelId = null;
      store.save();
      return ok(i, 'Feed abgeschaltet.');
    }

    const roles = Object.entries(cfg.platformRoles).map(([k, r]) => `${PLATFORMS[k]?.label ?? k}: <@&${r}>`);
    const e = embed(COLORS.brand).setTitle('🎮 Deal-Feed')
      .addFields(
        { name: 'Gratis-Kanal', value: cfg.freeChannelId ? `<#${cfg.freeChannelId}>` : 'aus', inline: true },
        { name: 'Rabatt-Kanal', value: cfg.dealsChannelId ? `<#${cfg.dealsChannelId}>` : 'aus', inline: true },
        { name: 'Intervall', value: `alle ${Math.max(10, Number(process.env.DEAL_INTERVAL_MIN) || 30)} Min`, inline: true },
        { name: 'Gratis-Plattformen', value: cfg.freePlatforms.map((k) => PLATFORMS[k]?.label ?? k).join(', ') || '–' },
        { name: 'Rabatt-Shops', value: cfg.dealStores.map((k) => STORES[k]?.label ?? k).join(', ') || '–' },
        { name: 'Filter', value: `ab -${cfg.minDiscount}% · bis ${cfg.maxPrice} · Bewertung ≥ ${cfg.minRating}% · max. ${cfg.maxPostsPerRun} Posts · DLCs ${cfg.includeLoot ? 'an' : 'aus'}` },
        { name: 'Pings', value: [cfg.pingRole && `Gratis: <@&${cfg.pingRole}>`, cfg.dealPingRole && `Rabatte: <@&${cfg.dealPingRole}>`, ...roles].filter(Boolean).join('\n') || 'keine' },
      );
    return i.reply({ embeds: [e], flags: MessageFlags.Ephemeral });
  },
};

module.exports = [gratis, epic, deals, steamAngebote, preis, dealfeedCmd];
