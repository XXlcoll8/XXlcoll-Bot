// Gewinnspiele (z. B. Spiele-Keys verlosen) mit Teilnahme-Button.
// Optional: Teilnahmebedingungen (Rolle, Level, Tage auf dem Server), Bonuslose für eine Rolle und Keys, die nur der
// jeweilige Gewinner per Knopf aufdecken kann (verschlüsselt gespeichert, siehe lib/secretbox.js).
const crypto = require('crypto');
const { ActionRowBuilder, ButtonBuilder, ButtonStyle, MessageFlags } = require('discord.js');
const store = require('../lib/store');
const i18n = require('../lib/i18n');
const secretbox = require('../lib/secretbox');
const guildprefs = require('../lib/guildprefs');
const { embed, COLORS, ts, errInfo } = require('../lib/util');

const ID_RE = /^\d{17,20}$/;     // Nachrichten-ID (Snowflake)
const MAX_ENTRANTS = 10000;     // Teilnehmer je Gewinnspiel (liegen alle in db.json)
const MAX_KEYS = 20;
const MAX_KEY_LEN = 200;

/**
 * Gewinnspiel zu einer Nachrichten-ID. Die ID kommt teils direkt vom Nutzer (/giveaway ende|reroll, Dashboard), deshalb
 * nur echte Snowflakes und nur eigene Einträge: `store.giveaways['__proto__']` wäre sonst Object.prototype – und
 * `gw.ended = true` würde es für den ganzen Prozess verändern. null = gibt es nicht.
 */
function get(messageId) {
  if (typeof messageId !== 'string' || !ID_RE.test(messageId) || !Object.hasOwn(store.giveaways, messageId)) return null;
  const gw = store.giveaways[messageId];
  return gw && typeof gw === 'object' ? gw : null;
}

/** Wie get(), aber nur Gewinnspiele DIESES Servers – Befehle dürfen keine Gewinnspiele fremder Server anfassen. */
function find(messageId, guildId) {
  const gw = get(String(messageId ?? '').trim());
  return gw && guildId && gw.guildId === guildId ? gw : null;
}

/** Freitext → Liste von Keys (getrennt durch Zeilenumbruch, Komma, Semikolon oder Leerzeichen). Wirft bei Unsinn (Text in lang). */
function parseKeys(text, lang = i18n.DEFAULT_LANG) {
  const keys = String(text ?? '').split(/[\s,;]+/).map((k) => k.trim()).filter(Boolean);
  if (keys.length > MAX_KEYS) throw new Error(i18n.t(lang, 'giveaways.tooManyKeys', { max: MAX_KEYS }));
  if (keys.some((k) => k.length > MAX_KEY_LEN)) throw new Error(i18n.t(lang, 'giveaways.keyTooLong', { max: MAX_KEY_LEN }));
  return keys;
}

// Gewinnspiel-Posts und ihre Knöpfe sind öffentlich → Server-Sprache.
const langOf = (gw) => i18n.guildLang(gw.guildId);

function requirementLines(gw, lang = langOf(gw)) {
  const tt = i18n.T(lang);
  const r = gw.requirements ?? {};
  const need = [
    r.roleId && tt('giveaways.req.role', { role: r.roleId }),
    r.minLevel && tt('giveaways.req.level', { level: r.minLevel }),
    r.minDays && tt('giveaways.req.days', { count: r.minDays }),
  ].filter(Boolean);
  return [
    need.length ? tt('giveaways.req.line', { need: need.join(' · ') }) : null,
    gw.bonus?.roleId ? tt('giveaways.req.bonus', { role: gw.bonus.roleId, entries: gw.bonus.entries }) : null,
    gw.keys?.length ? tt('giveaways.req.keys') : null,
  ].filter(Boolean);
}

function buildEmbed(gw, lang = langOf(gw)) {
  const tt = i18n.T(lang);
  // Beendet = grau (Status, bleibt); laufend = eigene Server-Farbe. Eigene Fußzeile zuletzt.
  const e = embed(gw.ended ? 0x6b7280 : (gw.guildId ? guildprefs.postColor(gw.guildId, COLORS.brand) : COLORS.brand))
    .setTitle(`🎉 ${gw.prize}`)
    .setDescription([
      gw.description || null,
      gw.ended
        ? (gw.winnerIds.length ? tt('giveaways.post.winners', { users: gw.winnerIds.map((id) => `<@${id}>`).join(', ') }) : tt('giveaways.post.noEntrants'))
        : tt('giveaways.post.running', { relative: ts(gw.endsAt), date: ts(gw.endsAt, 'f') }),
      ...requirementLines(gw, lang),
      tt('giveaways.post.counts', { winners: gw.winners, entrants: gw.entrants.length }),
      tt('giveaways.post.host', { user: gw.hostId }),
    ].filter(Boolean).join('\n\n'))
    .setFooter({ text: tt(gw.ended ? 'giveaways.post.footerEnded' : 'giveaways.post.footerRunning') })
    .setTimestamp(gw.endsAt);
  return gw.guildId ? guildprefs.applyFooter(e, gw.guildId) : e;
}

function buildRow(gw, lang = langOf(gw)) {
  return new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId('gw:join').setStyle(ButtonStyle.Success).setEmoji('🎉')
      .setLabel(i18n.t(lang, 'giveaways.post.joinButton', { count: gw.entrants.length })).setDisabled(gw.ended),
  );
}

const keyRow = (messageId, lang = i18n.DEFAULT_LANG) => new ActionRowBuilder().addComponents(
  new ButtonBuilder().setCustomId(`gw:key:${messageId}`).setStyle(ButtonStyle.Primary).setEmoji('🔑').setLabel(i18n.t(lang, 'giveaways.post.keyButton')),
);

/**
 * @param {{prize, description, durationMs, winners, hostId, requirements?: {roleId?, minLevel?, minDays?},
 *          bonus?: {roleId, entries}, keys?: string[]}} o
 */
async function start(channel, o) {
  const gw = {
    guildId: channel.guild.id, channelId: channel.id, prize: o.prize, description: o.description, winners: o.winners, hostId: o.hostId,
    endsAt: Date.now() + o.durationMs, entrants: [], winnerIds: [], ended: false,
    requirements: o.requirements && Object.values(o.requirements).some(Boolean) ? o.requirements : null,
    bonus: o.bonus?.roleId && o.bonus.entries > 1 ? { roleId: o.bonus.roleId, entries: o.bonus.entries } : null,
    tickets: {},                                   // userId → Lose (nur wenn > 1)
    keys: (o.keys ?? []).map((k) => secretbox.seal(k)),
    keyOf: {},                                     // userId → Index in keys
  };
  const msg = await channel.send({ embeds: [buildEmbed(gw)], components: [buildRow(gw)], allowedMentions: { parse: [] } });
  store.giveaways[msg.id] = gw;
  store.save();
  return msg;
}

/** Ziehen ohne Zurücklegen; Lose gewichten (Bonusrolle). */
function draw(entrants, count, tickets = {}) {
  const pool = entrants.map((id) => ({ id, w: Math.max(1, Number(tickets[id]) || 1) }));
  const out = [];
  while (pool.length && out.length < count) {
    let r = crypto.randomInt(pool.reduce((n, p) => n + p.w, 0));
    const idx = pool.findIndex((p) => (r -= p.w) < 0);
    out.push(pool.splice(idx, 1)[0].id);
  }
  return out;
}

/** Freie Keys an neue Gewinner verteilen (Reihenfolge der Ziehung). */
function assignKeys(gw, winners) {
  if (!gw.keys?.length) return;
  gw.keyOf ??= {};
  const used = new Set(Object.values(gw.keyOf));
  for (const id of winners) {
    if (Object.hasOwn(gw.keyOf, id)) continue;
    const free = gw.keys.findIndex((_, i) => !used.has(i));
    if (free === -1) break;
    gw.keyOf[id] = free;
    used.add(free);
  }
}

async function fetchMessage(client, messageId, gw) {
  const ch = await client.channels.fetch(gw.channelId).catch(() => null);
  return ch?.messages.fetch(messageId).catch(() => null);
}

function winnerText(gw, ids, rerolled = false, lang = langOf(gw)) {
  const tt = i18n.T(lang);
  const names = ids.map((id) => `<@${id}>`).join(', ');
  const hand = gw.keys?.length ? tt('giveaways.post.handKeys') : tt('giveaways.post.handHost', { user: gw.hostId });
  return tt(rerolled ? 'giveaways.post.rerolled' : 'giveaways.post.congrats', { users: names, prize: gw.prize, hand });
}

async function end(client, messageId) {
  const gw = get(messageId);
  if (!gw || gw.ended) return null;
  gw.ended = true;
  gw.endedAt = Date.now();
  gw.winnerIds = draw(gw.entrants, gw.winners, gw.tickets);
  assignKeys(gw, gw.winnerIds);
  store.save();

  const msg = await fetchMessage(client, messageId, gw);
  if (msg) {
    const lang = langOf(gw);
    await msg.edit({ embeds: [buildEmbed(gw, lang)], components: [buildRow(gw, lang)] }).catch(() => {});
    const text = gw.winnerIds.length ? winnerText(gw, gw.winnerIds, false, lang) : i18n.t(lang, 'giveaways.post.endedEmpty', { prize: gw.prize });
    const components = gw.winnerIds.length && gw.keys?.length ? [keyRow(messageId, lang)] : [];
    await msg.reply({ content: text, components, allowedMentions: { users: gw.winnerIds } }).catch(() => {});
  }
  return gw;
}

async function reroll(client, messageId, count = 1) {
  const gw = get(messageId);
  if (!gw || !gw.ended) return null;
  const pool = gw.entrants.filter((id) => !gw.winnerIds.includes(id));
  const fresh = draw(pool, count, gw.tickets);
  gw.winnerIds.push(...fresh);
  assignKeys(gw, fresh);
  store.save();
  const msg = await fetchMessage(client, messageId, gw);
  if (msg && fresh.length) {
    const lang = langOf(gw);
    await msg.edit({ embeds: [buildEmbed(gw, lang)] }).catch(() => {});
    await msg.reply({ content: winnerText(gw, fresh, true, lang), components: gw.keys?.length ? [keyRow(messageId, lang)] : [], allowedMentions: { users: fresh } });
  }
  return fresh;
}

/** Erfüllt das Mitglied die Bedingungen? Fehlertext (in lang) oder null. */
function requirementProblem(gw, member, lang = i18n.DEFAULT_LANG) {
  const tt = i18n.T(lang);
  const r = gw.requirements;
  if (!r) return null;
  if (r.roleId && !member.roles.cache.has(r.roleId)) return tt('giveaways.join.needRole', { role: r.roleId });
  if (r.minLevel) {
    const level = require('./leveling').rank(gw.guildId, member.id).level;
    if (level < r.minLevel) return tt('giveaways.join.needLevel', { min: r.minLevel, level });
  }
  if (r.minDays) {
    const days = member.joinedTimestamp ? (Date.now() - member.joinedTimestamp) / 86400000 : 0;
    if (days < r.minDays) return tt('giveaways.join.needDays', { count: r.minDays, days: Math.floor(days) });
  }
  return null;
}

async function onJoin(interaction) {
  const lang = i18n.userLang(interaction);
  const tt = i18n.T(lang);
  const gw = get(interaction.message.id);
  if (!gw || gw.ended) return interaction.reply({ content: tt('giveaways.join.ended'), flags: MessageFlags.Ephemeral });
  const uid = interaction.user.id;
  const i = gw.entrants.indexOf(uid);
  if (i === -1) {
    if (gw.entrants.length >= MAX_ENTRANTS) return interaction.reply({ content: tt('giveaways.join.full'), flags: MessageFlags.Ephemeral });
    const problem = requirementProblem(gw, interaction.member, lang);
    if (problem) return interaction.reply({ content: `❌ ${problem}`, flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] } });
    gw.entrants.push(uid);
    gw.tickets ??= {};
    if (gw.bonus?.roleId && interaction.member.roles.cache.has(gw.bonus.roleId)) gw.tickets[uid] = gw.bonus.entries;
  } else {
    gw.entrants.splice(i, 1);
    if (gw.tickets) delete gw.tickets[uid];
  }
  store.save();
  await interaction.update({ embeds: [buildEmbed(gw)], components: [buildRow(gw)] });
  const bonus = i === -1 && gw.tickets?.[uid] ? tt('giveaways.join.bonus', { entries: gw.tickets[uid] }) : '';
  await interaction.followUp({ content: i === -1 ? tt('giveaways.join.joined') + bonus : tt('giveaways.join.left'), flags: MessageFlags.Ephemeral });
}

async function onKey(interaction, messageId) {
  const gw = find(messageId, interaction.guild?.id);
  const tt = i18n.T(i18n.userLang(interaction));
  const reply = (content) => interaction.reply({ content, flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] } });
  if (!gw) return reply(tt('giveaways.key.gone'));
  const uid = interaction.user.id;
  if (!gw.winnerIds.includes(uid)) return reply(tt('giveaways.key.winnersOnly'));
  if (!Object.hasOwn(gw.keyOf ?? {}, uid)) return reply(tt('giveaways.key.noneLeft', { user: gw.hostId }));
  const key = secretbox.open(gw.keys[gw.keyOf[uid]]);
  if (!key) return reply(tt('giveaways.key.decryptFailed', { user: gw.hostId }));
  if (!gw.revealed?.[uid]) {
    (gw.revealed ??= {})[uid] = Date.now();
    store.save();
    store.addEvent(gw.guildId, { kind: 'dashboard', title: i18n.t(langOf(gw), 'giveaways.key.event', { prize: gw.prize }), user: interaction.user, moderator: null, reason: null, fields: [] });
  }
  return reply(`${tt('giveaways.key.yours', { prize: gw.prize })}\n\`\`\`\n${key.replace(/`/g, 'ˋ')}\n\`\`\`${tt('giveaways.key.onlyYou')}`);
}

async function onButton(interaction) {
  const [, action, arg] = interaction.customId.split(':');
  if (action === 'key') return onKey(interaction, arg);
  return onJoin(interaction);
}

// Abgeschaltetes Modul: keine neuen Gewinnspiele (Befehle/Dashboard sperren das), laufende werden trotzdem
// regulär beendet und ausgelost – sonst blieben sie für immer offen.
function startTicker(client) {
  setInterval(async () => {
    const now = Date.now();
    for (const [id, gw] of Object.entries(store.giveaways)) {
      if (!gw.ended && gw.endsAt <= now) await end(client, id).catch((err) => console.error('[giveaway]', errInfo(err)));
      else if (gw.ended && now - (gw.endedAt ?? gw.endsAt) > 30 * 86400000) { delete store.giveaways[id]; store.save(); }
    }
  }, 15000);
}

module.exports = { start, end, reroll, onButton, startTicker, buildEmbed, get, find, parseKeys, draw, requirementProblem, MAX_ENTRANTS, MAX_KEYS };
