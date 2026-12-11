// Moderationsfälle: Jede Strafe im Mod-Log bekommt eine fortlaufende Nummer je Server (cases.counter).
// Datensätze im Bereich 'cases' ({ [id]: { id, type, userId, userTag, modId, modTag, reason, at, duration,
// logMessageId, logChannelId, edits: [{ at, modId, modTag, old }] } }), höchstens MAX_CASES je Server (älteste fliegen raus).
// Angelegt werden sie zentral von lib/log.js → modlog({ …, case: 'ban' | { id, type, duration } }).
// Befehle /case und /history stehen in src/commands/moderation.js, Blätter-Knöpfe hier (Präfix „cases“).
const { ActionRowBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder, PermissionFlagsBits, MessageFlags } = require('discord.js');
const store = require('../lib/store');
const i18n = require('../lib/i18n');
const { embed, COLORS, ts, botCanSend, formatDuration, cleanLog, errInfo } = require('../lib/util');

const MAX_CASES = 5000;
const MAX_EDITS = 20;
const MAX_REASON = 400;
const PAGE_SIZE = 8;
/** Bekannte Fall-Arten (Beschriftung unter cases.types.*); andere kurze Kennungen werden als „other“ angezeigt. */
const TYPES = ['ban', 'softban', 'unban', 'kick', 'timeout', 'untimeout', 'warn', 'quarantine', 'automod', 'honeypot', 'antinuke'];
const TYPE_RE = /^[a-z][a-z-]{0,19}$/;

/** Datenbereich je Server (store.area, Bereiche stehen in PER_GUILD → werden beim Verlassen nach 30 Tagen gelöscht). */
const area = (name, guildId) => store.area(name, guildId);

const cases = (guildId) => area('cases', guildId);

/** Nächste Fallnummer vergeben (z. B. vor der Bann-DM, damit der Appeal-Knopf die Nummer kennt). */
function reserve(guildId) {
  const c = store.guild(guildId).cases;
  c.counter = (Number.isInteger(c.counter) && c.counter > 0 ? c.counter : 0) + 1;
  store.save();
  return c.counter;
}

/** Älteste Fälle entfernen, bis höchstens max übrig sind. @returns Anzahl entfernter */
function prune(list, max = MAX_CASES) {
  const keys = Object.keys(list);
  if (keys.length <= max) return 0;
  keys.sort((a, b) => Number(a) - Number(b));
  const drop = keys.slice(0, keys.length - max);
  for (const k of drop) delete list[k];
  return drop.length;
}

const userTag = (u) => cleanLog(u?.tag ?? u?.username ?? u?.id ?? '', 100);

/**
 * Neuen Fall anlegen.
 * @param {string} guildId
 * @param {{ id?:number, type:string, user:{id,tag?,username?}, moderator?:object|string, reason?:string, duration?:number }} o
 */
function create(guildId, o) {
  const list = cases(guildId);
  let id = Number.isInteger(o.id) && o.id > 0 ? o.id : reserve(guildId);
  if (Object.hasOwn(list, String(id))) id = reserve(guildId);   // nie überschreiben
  const type = TYPE_RE.test(String(o.type ?? '')) ? o.type : 'other';
  const mod = o.moderator;
  const entry = {
    id, type,
    userId: String(o.user?.id ?? ''),
    userTag: userTag(o.user),
    modId: mod && typeof mod === 'object' ? String(mod.id) : null,
    modTag: mod ? (typeof mod === 'string' ? cleanLog(mod, 100) : userTag(mod)) : null,
    reason: o.reason ? String(o.reason).slice(0, MAX_REASON) : null,
    at: Date.now(),
    duration: Number.isFinite(o.duration) && o.duration > 0 ? o.duration : null,
    logMessageId: null, logChannelId: null,
    edits: [],
  };
  list[String(id)] = entry;
  prune(list);
  store.save();
  return entry;
}

function get(guildId, id) {
  const list = cases(guildId);
  const key = String(id);
  return Object.hasOwn(list, key) ? list[key] : null;
}

/** Fälle, neueste zuerst. Filter: userId, modId, type. Für das Dashboard: { total, items }. */
function list(guildId, { userId = null, modId = null, type = null, limit = 50, offset = 0 } = {}) {
  let items = Object.values(cases(guildId));
  if (userId) items = items.filter((c) => c.userId === userId);
  if (modId) items = items.filter((c) => c.modId === modId);
  if (type) items = items.filter((c) => c.type === type);
  items.sort((a, b) => b.id - a.id);
  const lim = Math.max(1, Math.min(500, Number(limit) || 50));
  const off = Math.max(0, Number(offset) || 0);
  return { total: items.length, items: items.slice(off, off + lim) };
}

function remove(guildId, id) {
  const l = cases(guildId);
  const key = String(id);
  if (!Object.hasOwn(l, key)) return false;
  delete l[key];
  store.save();
  return true;
}

/** Fall einer Log-Nachricht zuordnen (modlog ruft das nach dem Senden auf). */
function attachLog(guildId, id, message, channelId) {
  const c = get(guildId, id);
  if (!c || !message?.id) return;
  c.logMessageId = message.id;
  c.logChannelId = message.channelId ?? channelId ?? null;
  store.save();
}

/** Grund im Embed einer Log-Nachricht ersetzen (Feldname in jeder Sprache erkannt). Gibt die neuen Embed-Daten zurück. */
function applyReasonToEmbed(data, reason) {
  const e = EmbedBuilder.from(data);
  const names = new Set(i18n.LANGS.map((l) => i18n.t(l, 'modlog.reason')));
  const fields = [...(e.data.fields ?? [])];
  const idx = fields.findIndex((f) => names.has(f.name));
  const value = String(reason).slice(0, 1024) || '–';
  if (idx >= 0) fields[idx] = { ...fields[idx], value };
  else fields.push({ name: i18n.t(i18n.DEFAULT_LANG, 'modlog.reason'), value, inline: true });
  e.setFields(fields);
  return e;
}

/** Log-Nachricht eines Falls anpassen. @returns true, wenn bearbeitet */
async function editLogMessage(guild, c) {
  if (!c?.logChannelId || !c.logMessageId) return false;
  try {
    const ch = guild.channels.cache.get(c.logChannelId) ?? await guild.channels.fetch(c.logChannelId).catch(() => null);
    if (!ch?.isTextBased?.() || !botCanSend(ch, { embeds: true, history: true })) return false;
    const msg = await ch.messages.fetch(c.logMessageId).catch(() => null);
    if (!msg || msg.author?.id !== guild.members.me?.id || !msg.embeds?.[0]) return false;
    await msg.edit({ embeds: [applyReasonToEmbed(msg.embeds[0], c.reason ?? '–')], allowedMentions: { parse: [] } });
    return true;
  } catch (err) {
    console.warn(`[cases] ${guild.id}: Log-Nachricht nicht bearbeitbar (${errInfo(err)})`);
    return false;
  }
}

/** Darf actor (GuildMember) den Grund ändern? Eigener Fall oder „Server verwalten“. */
function canEditReason(actor, c) {
  if (!actor || !c) return false;
  if (c.modId && c.modId === actor.id) return true;
  return Boolean(actor.permissions?.has(PermissionFlagsBits.ManageGuild));
}

/**
 * Grund ändern (merkt alten Grund in edits) und die Log-Nachricht nachziehen.
 * @returns {Promise<{ case, logEdited:boolean }|null>} null = Fall unbekannt
 */
async function updateReason(guild, id, reason, actor) {
  const c = get(guild.id, id);
  if (!c) return null;
  c.edits ??= [];
  c.edits.push({ at: Date.now(), modId: actor?.id ?? null, modTag: userTag(actor?.user ?? actor), old: c.reason });
  if (c.edits.length > MAX_EDITS) c.edits.splice(0, c.edits.length - MAX_EDITS);
  c.reason = String(reason ?? '').slice(0, MAX_REASON) || null;
  store.save();
  const logEdited = await editLogMessage(guild, c);
  return { case: c, logEdited };
}

function typeLabel(type, lang) {
  return i18n.t(lang, `cases.types.${TYPES.includes(type) ? type : 'other'}`);
}

/** Detail-Embed eines Falls (privat → Sprache des Aufrufers). */
function caseEmbed(guild, c, lang) {
  const t = i18n.T(lang);
  const e = embed(COLORS.info).setTitle(t('cases.show.title', { id: c.id, type: typeLabel(c.type, lang) }))
    .addFields(
      { name: t('cases.show.member'), value: `<@${c.userId}> · \`${c.userTag || c.userId}\``, inline: true },
      { name: t('cases.show.moderator'), value: c.modId ? `<@${c.modId}>` : (c.modTag || '–'), inline: true },
      { name: t('cases.show.date'), value: ts(c.at, 'f'), inline: true },
      { name: t('cases.show.reason'), value: (c.reason || '–').slice(0, 1024), inline: false },
    );
  if (c.duration) e.addFields({ name: t('cases.show.duration'), value: formatDuration(c.duration, lang), inline: true });
  if (c.edits?.length) {
    const last = c.edits[c.edits.length - 1];
    e.addFields({ name: t('cases.show.edits'), value: t('cases.show.editsValue', { count: c.edits.length, mod: last.modId ? `<@${last.modId}>` : (last.modTag || '–'), when: ts(last.at) }), inline: false });
  }
  if (c.logChannelId && c.logMessageId) {
    e.addFields({ name: t('cases.show.log'), value: `[${t('cases.show.logLink')}](https://discord.com/channels/${guild.id}/${c.logChannelId}/${c.logMessageId})`, inline: true });
  }
  return e;
}

/** Verlauf eines Mitglieds: Fälle + Verwarnungen ohne eigenen Fall (alte Einträge), neueste zuerst. */
function historyEntries(guildId, userId) {
  const out = Object.values(cases(guildId)).filter((c) => c.userId === userId).map((c) => ({ kind: 'case', ...c }));
  const caseIds = new Set(out.map((c) => c.id));
  for (const w of store.allWarnings(guildId)[userId] ?? []) {
    if (w.caseId && caseIds.has(w.caseId)) continue;
    out.push({ kind: 'warning', id: w.id, type: 'warn', reason: w.reason, modId: w.modId, at: w.at });
  }
  return out.sort((a, b) => (b.at ?? 0) - (a.at ?? 0));
}

/** Seite des Verlaufs als Antwort-Payload (Knöpfe „cases:h:<userId>:<seite>“). */
function historyPage(guildId, user, page, lang) {
  const t = i18n.T(lang);
  const entries = historyEntries(guildId, user.id);
  const pages = Math.max(1, Math.ceil(entries.length / PAGE_SIZE));
  const p = Math.min(Math.max(0, Number(page) || 0), pages - 1);
  const lines = entries.slice(p * PAGE_SIZE, (p + 1) * PAGE_SIZE).map((x) => {
    const head = x.kind === 'case' ? `**#${x.id}**` : `\`${x.id}\` ${t('cases.history.warning')}`;
    const mod = x.modId ? `<@${x.modId}>` : (x.modTag || '–');
    const dur = x.duration ? ` · ${formatDuration(x.duration, lang)}` : '';
    return `${head} · ${typeLabel(x.type, lang)}${dur} · ${ts(x.at ?? 0, 'd')} · ${mod}\n> ${String(x.reason || '–').replace(/\n/g, ' ').slice(0, 180)}`;
  });
  const e = embed(COLORS.warn).setTitle(t('cases.history.title', { user: user.tag ?? user.username ?? user.id }))
    .setDescription(lines.length ? lines.join('\n') : t('cases.history.none'))
    .setFooter({ text: t('cases.history.footer', { page: p + 1, pages, count: entries.length }) });
  const components = pages > 1 ? [new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId(`cases:h:${user.id}:${p - 1}`).setLabel(t('cases.history.prev')).setStyle(ButtonStyle.Secondary).setDisabled(p === 0),
    new ButtonBuilder().setCustomId(`cases:h:${user.id}:${p + 1}`).setLabel(t('cases.history.next')).setStyle(ButtonStyle.Secondary).setDisabled(p >= pages - 1),
  )] : [];
  return { embeds: [e], components, allowedMentions: { parse: [] } };
}

async function onButton(i, rest) {
  const lang = i18n.userLang(i);
  if (!i.inGuild?.() || !i.guild) return;
  if (rest[0] !== 'h' || !/^\d{5,25}$/.test(rest[1] ?? '')) return;
  if (!i.member?.permissions?.has(PermissionFlagsBits.ModerateMembers)) {
    return i.reply({ embeds: [embed(COLORS.danger).setDescription('❌ ' + i18n.t(lang, 'cases.history.needPerm'))], flags: MessageFlags.Ephemeral });
  }
  const user = await i.client.users.fetch(rest[1]).catch(() => ({ id: rest[1], tag: rest[1] }));
  return i.update(historyPage(i.guild.id, user, Number(rest[2]) || 0, lang));
}

module.exports = {
  name: 'cases',
  commands: { case: 'moderation', history: 'moderation' },
  components: { cases: 'moderation' },
  buttons: { cases: onButton },
  // API (auch fürs Dashboard)
  MAX_CASES, TYPES, PAGE_SIZE, area,
  reserve, create, get, list, remove, prune, attachLog, updateReason, editLogMessage, applyReasonToEmbed, canEditReason,
  typeLabel, caseEmbed, historyEntries, historyPage,
};
