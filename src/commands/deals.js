// Öffentliche Deal-Befehle + /dealfeed (Einstellungen für automatische Posts).
// Befehle englisch im Builder, Deutsch in src/locales/de/deals.json (commands.*). Antworten privat in der Sprache des Aufrufers.
// Shop-Region (Steam cc / Epic country / Währung): auf dem Server dessen Einstellung, in der DM aus der Discord-Sprache (region.js).
const { SlashCommandBuilder, PermissionFlagsBits, InteractionContextType, ChannelType, MessageFlags, ActionRowBuilder, ButtonBuilder, ButtonStyle } = require('discord.js');
const store = require('../lib/store');
const i18n = require('../lib/i18n');
const { fetchEpicFree } = require('../lib/deals/epic');
const { fetchGiveaways, onlyOfficialLoot, PLATFORMS } = require('../lib/deals/gamerpower');
const { fetchDeals, searchGames, gameDetails, historicLows, STORES } = require('../lib/deals/cheapshark');
const steam = require('../lib/deals/steam');
const fmt = require('../lib/deals/format');
const regions = require('../lib/deals/region');
const dealfeed = require('../modules/dealfeed');
const rolepolicy = require('../lib/rolepolicy');
const sources = require('../lib/deals/sources');
const dealpick = require('../features/dealpick');
const { embed, COLORS, money, ts, ok, fail, truncate, errInfo, channelProblem } = require('../lib/util');

const EN = i18n.DEFAULT_LANG;
const PLATFORM_CHOICES = Object.keys(PLATFORMS).map((value) => ({ name: fmt.settingLabel(value, EN), value }));
const STORE_CHOICES = Object.entries(STORES).map(([value, s]) => ({ name: s.label, value }));
const SOURCE_CHOICES = sources.list(EN).map((s) => ({ name: s.label, value: s.key }));
const MODE_CHOICES = ['general', 'self-select'].map((value) => ({ name: i18n.t(EN, `deals.self.modes.${value}`), value }));

/** Zeilen in ein Embed packen (Beschreibung max. 4096 Zeichen, Rest wird gezählt) */
function listEmbeds(title, lines, color, footer, lang = EN) {
  let desc = '';
  let used = 0;
  for (const l of lines) {
    if ((desc + '\n' + l).length > 3900) break;
    desc += (desc ? '\n' : '') + l;
    used++;
  }
  if (used < lines.length) desc += `\n${i18n.t(lang, 'deals.cmd.more', { count: lines.length - used })}`;
  const e = embed(color).setTitle(title).setDescription(desc);
  if (footer) e.setFooter({ text: footer });
  return [e];
}

async function safe(i, fn) {
  await i.deferReply({ flags: MessageFlags.Ephemeral });   // nur der Aufrufer sieht die Liste – kein Spam im Kanal
  const lang = i18n.userLang(i);
  const t = (key, vars) => i18n.t(lang, `deals.cmd.${key}`, vars);
  try { return await fn(lang, t, regions.forInteraction(i)); } catch (err) {
    console.error('[deals]', errInfo(err));   // nie das Fehlerobjekt: bei Discord-Fehlern steckt das Interaktions-Token in err.url
    return i.editReply({ content: t('sourceDown', { error: err.message }) });
  }
}

const free = {
  data: new SlashCommandBuilder().setName('free')
    .setDescription('Games that are free right now (Epic, Steam, GOG, consoles …)')
    .addStringOption((o) => o.setName('platform').setDescription('Only one platform').addChoices(...PLATFORM_CHOICES))
    .addBooleanOption((o) => o.setName('dlc').setDescription('Also show DLCs / in-game items')),
  execute: (i) => safe(i, async (lang, t, region) => {
    const platform = i.options.getString('platform');
    const line = fmt.line(lang);
    const lines = [];
    let epicTitles = new Set();
    if (!platform || platform === 'epic') {
      const { current } = await fetchEpicFree(lang, region);
      for (const g of current) { lines.push(line.epic(g)); epicTitles.add(g.title.toLowerCase()); }
    }
    const list = await onlyOfficialLoot(await fetchGiveaways(platform ? [platform] : [], i.options.getBoolean('dlc') ?? false));
    for (const g of list) {
      if (epicTitles.has(g.title.toLowerCase())) continue;
      lines.push(line.giveaway(g));
    }
    // Steam Free Weekends (nur spielen, nicht behalten) – Ausfall der Quelle blockiert die Liste nicht
    if (!platform || platform === 'steam-weekend') {
      for (const w of await steam.fetchFreeWeekends(lang, region).catch(() => [])) lines.push(line.weekend(w));
    }
    if (!lines.length) return i.editReply(t('noFree'));
    const title = `🎁 ${t('freeTitle')}${platform ? ' · ' + fmt.platformLabel(platform, lang) : ''} (${lines.length})`;
    return i.editReply({ embeds: listEmbeds(title, lines.slice(0, 40), COLORS.free, t('freeSources'), lang) });
  }),
};

const epic = {
  data: new SlashCommandBuilder().setName('epic').setDescription('Epic Games: free now and free next week'),
  execute: (i) => safe(i, async (lang, t, region) => {
    const { current, upcoming } = await fetchEpicFree(lang, region);
    const shown = current.slice(0, 5);
    const embeds = shown.map((g) => fmt.epicFree(g, false, lang).embeds[0]);
    // Ein Button pro Spiel, mit Spielnamen – sonst steht unter allen Embeds nur mehrfach „Jetzt holen“
    const components = shown.length ? [new ActionRowBuilder().addComponents(shown.map((g) =>
      new ButtonBuilder().setStyle(ButtonStyle.Link).setURL(g.url).setLabel(truncate(i18n.t(lang, 'deals.post.get', { title: g.title }), 80))))] : [];
    if (upcoming.length) {
      embeds.push(embed(0x313131).setTitle(t('soon'))
        .setDescription(upcoming.map((g) => `**[${g.title}](${g.url})** – ${t('from')} ${ts(g.start, 'f')} (${ts(g.start)})`).join('\n')));
    }
    if (!embeds.length) return i.editReply(t('epicNothing'));
    return i.editReply({ embeds: embeds.slice(0, 10), components });
  }),
};

const deals = {
  data: new SlashCommandBuilder().setName('deals').setDescription('Current top discounts from many stores')
    .addStringOption((o) => o.setName('store').setDescription('Only one store').addChoices(...STORE_CHOICES))
    .addIntegerOption((o) => o.setName('min_discount').setDescription('Minimum discount in % (default 50)').setMinValue(0).setMaxValue(100))
    .addNumberOption((o) => o.setName('max_price').setDescription('Maximum price (USD)').setMinValue(0))
    .addStringOption((o) => o.setName('sort').setDescription('Sort order').addChoices(
      { name: 'Best deal (default)', value: 'Deal Rating' },
      { name: 'Highest discount', value: 'Savings' },
      { name: 'Lowest price', value: 'Price' },
      { name: 'Best rating', value: 'Reviews' },
      { name: 'Newest', value: 'Recent' })),
  execute: (i) => safe(i, async (lang, t) => {
    const shop = i.options.getString('store');
    const list = await fetchDeals({
      stores: shop ? [shop] : Object.keys(STORES),
      minDiscount: i.options.getInteger('min_discount') ?? 50,
      maxPrice: i.options.getNumber('max_price') ?? undefined,
      sortBy: i.options.getString('sort') ?? 'Deal Rating',
      pageSize: 60,
    });
    const seen = new Set();
    const top = list.filter((d) => !seen.has(d.gameID) && seen.add(d.gameID)).slice(0, 20);
    // Allzeit-Tiefstpreise: eine Sammelabfrage (≤ 25 IDs), ohne Antwort einfach ohne Markierung
    const lows = await historicLows(top.map((d) => d.gameID)).catch(() => new Map());
    const lines = top.map((d) => fmt.line(lang).deal({ ...d, lowest: lows.get(String(d.gameID)) ?? null }));
    if (!lines.length) return i.editReply(t('noDeals'));
    return i.editReply({ embeds: listEmbeds(`🏷️ ${t('topDeals')}${shop ? ' · ' + STORES[shop].label : ''}`, lines, COLORS.warn, t('dealsFooter'), lang) });
  }),
};

const steamSales = {
  data: new SlashCommandBuilder().setName('steam-sales')
    .setDescription('Current Steam sales with prices for your region')
    .addIntegerOption((o) => o.setName('min_discount').setDescription('Minimum discount in %').setMinValue(0).setMaxValue(100)),
  execute: (i) => safe(i, async (lang, t, region) => {
    const min = i.options.getInteger('min_discount') ?? 0;
    const list = (await steam.fetchSpecials(lang, region)).filter((s) => s.discount >= min).sort((a, b) => b.discount - a.discount);
    if (!list.length) return i.editReply(t('noSteam'));
    return i.editReply({ embeds: listEmbeds(`🎮 ${t('steamTitle')} (${list.length})`, list.slice(0, 25).map(fmt.line(lang).steam), COLORS.steam, t('steamFooter', { country: regions.countryName(region.cc, lang), currency: region.currency }), lang) });
  }),
};

const price = {
  data: new SlashCommandBuilder().setName('price')
    .setDescription('Price check for a game: Steam (your region) + all stores (USD) + all-time low')
    .addStringOption((o) => o.setName('game').setDescription('Game title').setRequired(true).setMaxLength(100)),
  execute: (i) => safe(i, async (lang, t, region) => {
    const q = i.options.getString('game', true);
    const [steamHits, csHits] = await Promise.all([steam.search(q, lang, region).catch(() => []), searchGames(q, 5).catch(() => [])]);
    // Exakter Titeltreffer vor dem ersten Suchergebnis („Hades“ soll nicht „Hades II“ liefern)
    const n = (x) => x.toLowerCase().replace(/[^a-z0-9]/g, '');
    const st = steamHits.find((h) => n(h.title) === n(q)) ?? steamHits[0];
    const cs = (st && csHits.find((g) => g.steamAppID === String(st.id))) || csHits.find((g) => n(g.title) === n(q)) || csHits[0];
    if (!st && !cs) return i.editReply(t('notFound', { query: truncate(q, 80) }));

    const details = cs ? await gameDetails(cs.gameID).catch(() => null) : null;
    const title = st?.title ?? details?.title ?? cs.title;
    const e = embed(COLORS.brand).setTitle(`💶 ${title}`);
    if (st) {
      e.setURL(st.url).setImage(st.image);
      const off = st.original > st.price ? Math.round((1 - st.price / st.original) * 100) : 0;
      e.addFields({
        name: t('steamRegion', { country: regions.countryName(region.cc, lang) }),
        value: st.free ? t('freeWord') : off ? `~~${money(st.original, st.currency, lang)}~~ **${money(st.price, st.currency, lang)}** (-${off}%)` : `**${money(st.price, st.currency, lang)}**`,
        inline: true,
      });
      if (st.metascore) e.addFields({ name: 'Metascore', value: String(st.metascore), inline: true });
    }
    if (details?.deals.length) {
      e.addFields({
        name: t('cheapest'),
        value: details.deals.slice(0, 8).map((d) => `[${d.store}](${d.url}): **${money(d.price, 'USD', lang)}**${d.savings ? ` (-${d.savings}%)` : ''}`).join('\n'),
      });
    }
    if (details?.lowest) e.addFields({ name: t('lowest'), value: `${money(details.lowest.price, 'USD', lang)} ${t('on')} ${ts(details.lowest.date, 'D')}`, inline: true });
    if (!st && details?.thumb) e.setThumbnail(details.thumb);
    e.setFooter({ text: t('priceSources') });
    return i.editReply({ embeds: [e] });
  }),
};

// ---------- /dealfeed ----------
const ROLE_TARGETS = [{ name: i18n.t(EN, 'deals.feed.roleTargets._free'), value: '_free' }, { name: i18n.t(EN, 'deals.feed.roleTargets._deals'), value: '_deals' }, ...PLATFORM_CHOICES];
const targetName = (target, lang) => (target.startsWith('_') ? i18n.t(lang, `deals.feed.roleTargets.${target}`) : fmt.settingLabel(target, lang));

const dealfeedCmd = {
  data: new SlashCommandBuilder().setName('dealfeed').setDescription('Set up automatic deal posts')
    .setContexts(InteractionContextType.Guild)
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .addSubcommand((s) => s.setName('free-channel').setDescription('Channel for free games')
      .addChannelOption((o) => o.setName('channel').setDescription('Channel').setRequired(true).addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement)))
    .addSubcommand((s) => s.setName('deals-channel').setDescription('Channel for discounts (Steam, GOG, Humble …)')
      .addChannelOption((o) => o.setName('channel').setDescription('Channel').setRequired(true).addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement)))
    .addSubcommand((s) => s.setName('filter').setDescription('Which discounts get posted')
      .addIntegerOption((o) => o.setName('min_discount').setDescription('Minimum discount in %').setMinValue(1).setMaxValue(100))
      .addNumberOption((o) => o.setName('max_price').setDescription('Maximum price').setMinValue(0))
      .addIntegerOption((o) => o.setName('min_rating').setDescription('Minimum Steam rating in % (0 = any)').setMinValue(0).setMaxValue(100))
      .addIntegerOption((o) => o.setName('max_posts').setDescription('Max. posts per run').setMinValue(1).setMaxValue(20))
      .addBooleanOption((o) => o.setName('dlc').setDescription('Also free DLCs / in-game items')))
    .addSubcommand((s) => s.setName('platform').setDescription('Turn free games of a platform on/off')
      .addStringOption((o) => o.setName('platform').setDescription('Platform').setRequired(true).addChoices(...PLATFORM_CHOICES))
      .addBooleanOption((o) => o.setName('enabled').setDescription('on/off').setRequired(true)))
    .addSubcommand((s) => s.setName('store').setDescription('Turn discounts of a store on/off')
      .addStringOption((o) => o.setName('store').setDescription('Store').setRequired(true).addChoices(...STORE_CHOICES))
      .addBooleanOption((o) => o.setName('enabled').setDescription('on/off').setRequired(true)))
    .addSubcommand((s) => s.setName('role').setDescription('Role that gets pinged for new posts')
      .addStringOption((o) => o.setName('for').setDescription('For which posts?').setRequired(true).addChoices(...ROLE_TARGETS))
      .addRoleOption((o) => o.setName('role').setDescription('Role (empty = no mention)')))
    .addSubcommand((s) => s.setName('now').setDescription('Look for new deals and post them right away'))
    .addSubcommand((s) => s.setName('off').setDescription('Turn the feed off')
      .addStringOption((o) => o.setName('type').setDescription('Which one?').setRequired(true).addChoices({ name: 'Free games', value: 'free' }, { name: 'Discounts', value: 'deals' }, { name: 'Both', value: 'both' })))
    .addSubcommand((s) => s.setName('status').setDescription('Show the feed settings'))
    .addSubcommand((s) => s.setName('mode').setDescription('Deal mode: general or self-select per source')
      .addStringOption((o) => o.setName('mode').setDescription('Mode').setRequired(true).addChoices(...MODE_CHOICES)))
    .addSubcommandGroup((g) => g.setName('self-select').setDescription('Self-select mode: sources, channels, roles and panel')
      .addSubcommand((s) => s.setName('sources').setDescription('Select or deselect a source')
        .addStringOption((o) => o.setName('source').setDescription('Source').setRequired(true).addChoices(...SOURCE_CHOICES))
        .addBooleanOption((o) => o.setName('enabled').setDescription('on/off').setRequired(true)))
      .addSubcommand((s) => s.setName('setup').setDescription('Create/sync the category, channels and roles per source')
        .addStringOption((o) => o.setName('category_name').setDescription('Category name (default "Deals")').setMaxLength(90))
        .addBooleanOption((o) => o.setName('all_role').setDescription('Extra role that sees all deal channels'))
        .addBooleanOption((o) => o.setName('ping').setDescription('Ping the source role on new posts')))
      .addSubcommand((s) => s.setName('panel').setDescription('Post or update the picker panel')
        .addChannelOption((o) => o.setName('channel').setDescription('Channel for the panel').setRequired(true).addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement)))
      .addSubcommand((s) => s.setName('cleanup').setDescription('Delete channels/roles of deselected sources (asks first)'))),
  async execute(i) {
    const cfg = store.guild(i.guild.id).deals;
    const sub = i.options.getSubcommand();
    const lang = i18n.userLang(i);
    const t = (key, vars) => i18n.t(lang, `deals.feed.${key}`, vars);
    if (i.options.getSubcommandGroup(false) === 'self-select') return selfSelectCmd(i, sub, cfg, lang);
    if (sub === 'mode') {
      cfg.mode = i.options.getString('mode', true) === 'self-select' ? 'self-select' : 'general';
      store.save();
      const tt = i18n.T(lang);
      return ok(i, `${tt('deals.self.modeSet', { mode: tt(`deals.self.modes.${cfg.mode}`) })}${cfg.mode === 'self-select' ? `\n${tt('deals.self.modeHint')}` : ''}`);
    }
    const onOff = (v) => t(v ? 'on' : 'off');
    const setToggle = (arr, key, on) => { const has = arr.includes(key); if (on && !has) arr.push(key); if (!on && has) arr.splice(arr.indexOf(key), 1); };

    if (sub === 'free-channel' || sub === 'deals-channel') {
      const ch = i.options.getChannel('channel', true);
      const perms = ch.permissionsFor(i.guild.members.me);
      if (!perms?.has(['ViewChannel', 'SendMessages', 'EmbedLinks'])) return fail(i, t('botMissing', { channel: ch.id }));
      const denied = channelProblem(i.member, ch, ['ViewChannel', 'SendMessages'], lang);
      if (denied) return fail(i, denied);
      cfg[sub === 'free-channel' ? 'freeChannelId' : 'dealsChannelId'] = ch.id;
      store.save();
      return ok(i, t('channelSet', { what: t(sub === 'free-channel' ? 'whatFree' : 'whatDeals'), channel: ch.id }));
    }
    if (sub === 'filter') {
      const map = { min_discount: 'minDiscount', max_price: 'maxPrice', min_rating: 'minRating', max_posts: 'maxPostsPerRun' };
      for (const [opt, key] of Object.entries(map)) {
        const v = opt === 'max_price' ? i.options.getNumber(opt) : i.options.getInteger(opt);
        if (v != null) cfg[key] = v;
      }
      const dlc = i.options.getBoolean('dlc');
      if (dlc != null) cfg.includeLoot = dlc;
      store.save();
      return ok(i, t('filterSet', { discount: cfg.minDiscount, price: cfg.maxPrice, rating: cfg.minRating, posts: cfg.maxPostsPerRun, dlc: onOff(cfg.includeLoot) }));
    }
    if (sub === 'platform') {
      const p = i.options.getString('platform', true);
      setToggle(cfg.freePlatforms, p, i.options.getBoolean('enabled', true));
      store.save();
      return ok(i, t('platformsSet', { list: cfg.freePlatforms.map((k) => fmt.settingLabel(k, lang)).join(', ') || t('noPlatform') }));
    }
    if (sub === 'store') {
      const s = i.options.getString('store', true);
      setToggle(cfg.dealStores, s, i.options.getBoolean('enabled', true));
      store.save();
      return ok(i, t('storesSet', { list: cfg.dealStores.map((k) => STORES[k]?.label ?? k).join(', ') || t('noStore') }));
    }
    if (sub === 'role') {
      const target = i.options.getString('for', true);
      const role = i.options.getRole('role');
      // Der Bot pingt die Rolle später bei jedem Post – das darf nur einstellen, wer sie selbst erwähnen dürfte.
      const problem = role ? rolepolicy.pingProblem(role, i.member, null, lang) : null;
      if (problem) return fail(i, `${problem}.`);
      if (target === '_free') cfg.pingRole = role?.id ?? null;
      else if (target === '_deals') cfg.dealPingRole = role?.id ?? null;
      else if (role) cfg.platformRoles[target] = role.id;
      else delete cfg.platformRoles[target];
      store.save();
      return ok(i, role ? t('rolePinged', { role: role.id, target: targetName(target, lang) }) : t('roleRemoved'));
    }
    if (sub === 'now') {
      if (!dealfeed.hasTargets(cfg)) return fail(i, cfg.mode === 'self-select' ? i18n.t(lang, 'deals.self.err.noRoles') : t('needChannel'));
      await i.deferReply({ flags: MessageFlags.Ephemeral });
      const r = await dealfeed.runForGuild(i.guild);
      return ok(i, `${t('done', { free: r.free, deals: r.deals })}${r.errors.length ? `\n⚠️ ${r.errors.join('\n⚠️ ')}` : ''}${!r.free && !r.deals ? `\n${t('nothingNew')}` : ''}`);
    }
    if (sub === 'off') {
      const art = i.options.getString('type', true);
      if (art !== 'deals') cfg.freeChannelId = null;
      if (art !== 'free') cfg.dealsChannelId = null;
      store.save();
      return ok(i, t('turnedOff'));
    }

    // status
    const s = (key, vars) => t(`status.${key}`, vars);
    const guildLang = i18n.guildLang(i.guild);
    const roles = Object.entries(cfg.platformRoles).map(([k, r]) => `${fmt.settingLabel(k, lang)}: <@&${r}>`);
    const e = embed(COLORS.brand).setTitle(s('title'))
      .addFields(
        { name: s('freeChannel'), value: cfg.freeChannelId ? `<#${cfg.freeChannelId}>` : t('off'), inline: true },
        { name: s('dealsChannel'), value: cfg.dealsChannelId ? `<#${cfg.dealsChannelId}>` : t('off'), inline: true },
        { name: s('language'), value: s('languageValue', { name: i18n.LANG_NAMES[guildLang] ?? guildLang }), inline: true },
        { name: s('interval'), value: s('intervalValue', { minutes: Math.max(10, Number(process.env.DEAL_INTERVAL_MIN) || 30) }), inline: true },
        { name: s('platforms'), value: cfg.freePlatforms.map((k) => fmt.settingLabel(k, lang)).join(', ') || '–' },
        { name: s('stores'), value: cfg.dealStores.map((k) => STORES[k]?.label ?? k).join(', ') || '–' },
        { name: s('filter'), value: s('filterValue', { discount: cfg.minDiscount, price: cfg.maxPrice, rating: cfg.minRating, posts: cfg.maxPostsPerRun, dlc: onOff(cfg.includeLoot) }) },
        { name: i18n.t(lang, 'deals.self.statusMode'), value: i18n.t(lang, `deals.self.modes.${cfg.mode === 'self-select' ? 'self-select' : 'general'}`), inline: true },
        ...(cfg.mode === 'self-select' ? [
          { name: i18n.t(lang, 'deals.self.statusSources'), value: truncate(cfg.selfSelect.sources.map((k) => sources.label(k, lang)).join(', ') || i18n.t(lang, 'deals.self.noSources'), 1024) },
          { name: i18n.t(lang, 'deals.self.statusChannels'), value: truncate(cfg.selfSelect.sources.filter((k) => Object.hasOwn(cfg.selfSelect.channels, k)).map((k) => `<#${cfg.selfSelect.channels[k]}>`).join(' ') || '–', 1024) },
        ] : []),
        { name: s('pings'), value: [cfg.pingRole && s('pingFree', { role: cfg.pingRole }), cfg.dealPingRole && s('pingDeals', { role: cfg.dealPingRole }), ...roles].filter(Boolean).join('\n') || s('none') },
      );
    return i.reply({ embeds: [e], flags: MessageFlags.Ephemeral });
  },
};

/** /dealfeed self-select … – Kanäle/Rollen anlegen und löschen nur mit eigenem „Kanäle verwalten“ + „Rollen verwalten“. */
async function selfSelectCmd(i, sub, cfg, lang) {
  const tt = i18n.T(lang);
  const ss = cfg.selfSelect;
  if (sub === 'sources') {
    const key = i.options.getString('source', true);
    if (!sources.isSource(key)) return fail(i, tt('deals.self.err.unknown'));
    const on = i.options.getBoolean('enabled', true);
    if (on && !ss.sources.includes(key)) ss.sources.push(key);
    if (!on && ss.sources.includes(key)) ss.sources.splice(ss.sources.indexOf(key), 1);
    store.save();
    return ok(i, tt('deals.self.sourcesSet', { list: ss.sources.map((k) => sources.label(k, lang)).join(', ') || tt('deals.self.noSources') }));
  }
  if (sub === 'setup') {
    const problem = dealpick.actorProblem(i.member, lang);
    if (problem) return fail(i, problem);
    const ping = i.options.getBoolean('ping');
    // Der Bot pingt die (nicht erwähnbaren) Quellen-Rollen später im Auftrag – das darf nur einstellen, wer selbst alle Rollen erwähnen darf
    if (ping && !ss.pingOnPost && i.member.id !== i.guild.ownerId && !i.member.permissions.has(PermissionFlagsBits.MentionEveryone)) return fail(i, tt('deals.self.err.actorMention'));
    const name = i.options.getString('category_name');
    const allRole = i.options.getBoolean('all_role');
    if (name != null) ss.categoryName = name.trim().slice(0, 90) || null;
    if (allRole != null) ss.allRole = allRole;
    if (ping != null) ss.pingOnPost = ping;
    store.save();
    await i.deferReply({ flags: MessageFlags.Ephemeral });
    try {
      const report = await dealpick.sync(i.guild);
      const hint = cfg.mode === 'self-select' ? '' : `\n${tt('deals.self.err.notSelfSelect')}`;
      return ok(i, `${dealpick.syncText(report, lang)}${hint}`);
    } catch (err) { return fail(i, dealpick.errText(err, lang)); }
  }
  if (sub === 'panel') {
    const ch = i.options.getChannel('channel', true);
    if (!ch.permissionsFor(i.guild.members.me)?.has(['ViewChannel', 'SendMessages', 'EmbedLinks'])) return fail(i, i18n.t(lang, 'deals.feed.botMissing', { channel: ch.id }));
    const denied = channelProblem(i.member, ch, ['ViewChannel', 'SendMessages'], lang);
    if (denied) return fail(i, denied);
    await i.deferReply({ flags: MessageFlags.Ephemeral });
    try {
      const r = await dealpick.postPanel(i.guild, ch);
      return ok(i, tt(r.updated ? 'deals.self.panelUpdated' : 'deals.self.panelPosted', { channel: ch.id }));
    } catch (err) { return fail(i, dealpick.errText(err, lang)); }
  }
  // cleanup: erst zeigen, was gelöscht würde, dann Bestätigungsknopf (dealpick:cleanup prüft die Rechte erneut)
  const problem = dealpick.actorProblem(i.member, lang);
  if (problem) return fail(i, problem);
  const plan = dealpick.cleanupPlan(i.guild);
  if (plan.empty) return ok(i, tt('deals.self.cleanNothing'));
  const list = [...plan.channels.filter((c) => c.exists).map((c) => `<#${c.id}>`), ...plan.roles.filter((r) => r.exists).map((r) => `<@&${r.id}>`)];
  const row = new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId('dealpick:cleanup').setStyle(ButtonStyle.Danger).setLabel(tt('deals.self.cleanButton')));
  return i.reply({
    embeds: [embed(COLORS.warn).setDescription(truncate(tt('deals.self.cleanConfirm', { list: list.join(' ') || '–' }), 4000))],
    components: [row], flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] },
  });
}

module.exports = [free, epic, deals, steamSales, price, dealfeedCmd];
