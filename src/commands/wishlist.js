// /wishlist – Steam-Spiele merken und per Direktnachricht benachrichtigt werden, wenn sie günstiger oder gratis werden.
// Befehl englisch im Builder, Deutsch in src/locales/de/wishlist.json (commands.wishlist; de: /wunschliste).
// Auch in der DM nutzbar – i.guild nur über regions.forInteraction (fehlt er, gilt die Region aus der Discord-Sprache).
// Die Sprache des Nutzers wird für die Preisalarm-DMs gemerkt, die Shop-Region je Spiel (item.cc) beim Hinzufügen.
const { SlashCommandBuilder, InteractionContextType, MessageFlags } = require('discord.js');
const i18n = require('../lib/i18n');
const steam = require('../lib/deals/steam');
const regions = require('../lib/deals/region');
const wishlist = require('../modules/wishlist');
const { embed, COLORS, ok, fail, truncate, money } = require('../lib/util');

const withTimeout = (p, ms) => Promise.race([p, new Promise((r) => setTimeout(() => r(null), ms))]);

/** Freitext oder App-ID aus der Autovervollständigung → { id, title } */
async function resolveGame(input, lang, region) {
  const s = String(input ?? '').trim();
  const [id, ...rest] = s.split('|');
  if (/^\d{1,10}$/.test(id) && rest.length) return { id, title: rest.join('|') };
  const hits = await steam.search(s, lang, region).catch(() => []);
  const n = (t) => t.toLowerCase().replace(/[^a-z0-9]/g, '');
  const hit = hits.find((h) => n(h.title) === n(s)) ?? hits[0];
  return hit ? { id: String(hit.id), title: hit.title } : null;
}

module.exports = [
  {
    data: new SlashCommandBuilder().setName('wishlist').setDescription("Save games – I'll message you when they get cheaper or free")
      .setContexts(InteractionContextType.Guild, InteractionContextType.BotDM)
      .addSubcommand((s) => s.setName('add').setDescription('Add a game to your wishlist (Steam)')
        .addStringOption((o) => o.setName('game').setDescription('Game title').setRequired(true).setAutocomplete(true).setMaxLength(150))
        .addNumberOption((o) => o.setName('target_price').setDescription('Notify once it costs at most this much (empty = on any discount)').setMinValue(0).setMaxValue(1000)))
      .addSubcommand((s) => s.setName('remove').setDescription('Remove a game from your wishlist')
        .addStringOption((o) => o.setName('game').setDescription('Which one?').setRequired(true).setAutocomplete(true)))
      .addSubcommand((s) => s.setName('list').setDescription('Your wishlist with current prices'))
      .addSubcommand((s) => s.setName('clear').setDescription('Delete your whole wishlist')),

    async execute(i) {
      const sub = i.options.getSubcommand();
      const uid = i.user.id;
      const lang = i18n.userLang(i);
      const region = regions.forInteraction(i);
      const t = (key, vars) => i18n.t(lang, `wishlist.cmd.${key}`, vars);
      if (sub !== 'clear') wishlist.setLang(uid, lang);   // DMs in der zuletzt benutzten Sprache
      if (sub === 'add') {
        await i.deferReply({ flags: MessageFlags.Ephemeral });
        const game = await resolveGame(i.options.getString('game', true), lang, region);
        if (!game) return fail(i, t('notFound'));
        const target = i.options.getNumber('target_price');
        try {
          const { now, updated } = await wishlist.add(uid, game.id, game.title, target, lang, region);
          const price = now && !now.free ? t('currently', { price: money(now.price, now.currency, lang), discount: now.discount ? ` (-${now.discount}%)` : '' }) : '';
          const when = target == null ? t('whenSale') : t('whenTarget', { price: money(target, now?.currency ?? region.currency, lang) });
          return ok(i, `${t('added', { title: truncate(game.title, 100), verb: t(updated ? 'verbUpdated' : 'verbSaved'), when, price })}\n${t('dmNote')}`);
        } catch (err) {
          return fail(i, err.message);
        }
      }
      if (sub === 'remove') {
        const id = String(i.options.getString('game', true)).split('|')[0];
        const item = wishlist.list(uid).find((x) => x.appId === id || x.title.toLowerCase() === id.toLowerCase());
        if (!item) return fail(i, t('notOnList'));
        wishlist.remove(uid, item.appId);
        return ok(i, t('removed', { title: truncate(item.title, 100) }));
      }
      if (sub === 'clear') {
        return wishlist.clear(uid) ? ok(i, t('cleared')) : fail(i, t('alreadyEmpty'));
      }
      // list
      const items = wishlist.list(uid);
      if (!items.length) return fail(i, t('empty'));
      await i.deferReply({ flags: MessageFlags.Ephemeral });
      const p = await wishlist.itemPrices(items).catch(() => new Map());   // je Spiel in der Region, in der es gemerkt wurde
      const fallbackCurrency = (x) => regions.byCc(wishlist.itemCc(x))?.currency ?? 'EUR';
      const lines = items.map((x) => {
        const cur = p.get(x);
        const now = !cur ? t('priceUnknown') : cur.free ? t('free') : `${money(cur.price, cur.currency, lang)}${cur.discount ? ` (-${cur.discount}%) 🔥` : ''}`;
        const goal = x.target == null ? t('anyDiscount') : t('goal', { price: money(x.target, cur?.currency ?? fallbackCurrency(x), lang) });
        return `${wishlist.hit(x, cur) ? '✅' : '•'} [${truncate(x.title, 60)}](https://store.steampowered.com/app/${x.appId}/) – ${now} · ${goal}`;
      });
      const e = embed(COLORS.brand).setTitle(t('title')).setDescription(truncate(lines.join('\n'), 4000))
        .setFooter({ text: t('footer', { count: items.length, max: wishlist.MAX_PER_USER, country: [...new Set(items.map((x) => regions.countryName(wishlist.itemCc(x), lang)))].join(', ') }) });
      if (wishlist.entry(uid)?.dmBlocked) e.addFields({ name: t('dmBlockedTitle'), value: t('dmBlockedText') });
      return i.editReply({ embeds: [e] });
    },

    async autocomplete(i) {
      const sub = i.options.getSubcommand();
      const lang = i18n.userLang(i);
      const region = regions.forInteraction(i);
      const q = String(i.options.getFocused() ?? '').trim();
      if (sub === 'remove') {
        return i.respond(wishlist.list(i.user.id).filter((x) => x.title.toLowerCase().includes(q.toLowerCase())).slice(0, 25)
          .map((x) => ({ name: truncate(x.title, 100), value: x.appId })));
      }
      if (q.length < 2) return i.respond([]);
      const hits = (await withTimeout(steam.search(q, lang, region).catch(() => []), 2500)) ?? [];
      return i.respond(hits.slice(0, 25).map((h) => {
        const price = h.free ? i18n.t(lang, 'wishlist.cmd.free') : money(h.price, h.currency, lang);
        return { name: truncate(`${h.title} – ${price}`, 100), value: `${h.id}|${h.title}`.slice(0, 100) };
      }));
    },
  },
];
