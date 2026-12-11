// Feedback & Fragen an den Bot-Besitzer (App-Eigentümer aus ownernotify.owner) – mit Antwort-Verlauf.
// Wege: /feedback (src/commands/feedback.js), Dashboard (/api/me/feedback, Posteingang /api/owner/feedback) und direkte DM.
// Jede neue Anfrage und jede Nachricht des Nutzers → DM an den Besitzer mit Knöpfen (nur der Besitzer, nur in der DM):
//   fb:reply:<id> (Formular → Antwort), fb:close:<id>, fb:reopen:<id>.
// Antwort → DM an den Fragenden in SEINER Sprache (beim Anlegen gemerkt) mit Knopf fb:ureply:<id> (nur der Fragende).
// Gespeichert in store.feedback() (serverübergreifend, je Nutzer); höchstens MAX_ITEMS Anfragen, zuerst fallen die ältesten erledigten.
const {
  ActionRowBuilder, ButtonBuilder, ButtonStyle, ModalBuilder, TextInputBuilder, TextInputStyle, EmbedBuilder, MessageFlags, escapeMarkdown,
} = require('discord.js');
const store = require('../lib/store');
const i18n = require('../lib/i18n');
const { embed, COLORS, truncate, errInfo, ok, fail, reply } = require('../lib/util');
const ownernotify = require('../modules/ownernotify');

const TYPES = ['feedback', 'question', 'bug'];
const STATUSES = ['open', 'answered', 'closed'];
const MIN_TEXT = 10;          // erste Nachricht (wie bisher /feedback)
const MAX_FIRST = 1500;       // erste Nachricht und Nachfragen des Nutzers
const MAX_TEXT = 2000;        // jede gespeicherte Nachricht (Antworten des Besitzers)
const MAX_ITEMS = 2000;
const MAX_MESSAGES = 50;      // je Anfrage (erste bleibt, dann die neuesten)
const MAX_OWNER_MSGS = 10;    // gemerkte DMs an den Besitzer je Anfrage (zum Nachziehen des Status)
const OWNER_LANG = 'de';      // Meldungen an den Besitzer – wie ownernotify auf Deutsch
const HOUR = 3600000;
const PER_USER = 3;
const TOTAL = 30;
const STATUS_COLOR = { open: COLORS.info, answered: COLORS.ok, closed: 0x99aab5 };

// ---------- Bremse (gemeinsam für Befehl, Dashboard und Nachfragen): 3 je Nutzer und Stunde, 30 je Stunde insgesamt ----------
let all = [];
const perUser = new Map();
/** Darf dieser Nutzer jetzt etwas schicken? Merkt den Versuch, wenn ja. null = ja, sonst 'user' | 'total'. */
function allow(userId, now = Date.now()) {
  all = all.filter((t) => now - t < HOUR);
  const mine = (perUser.get(userId) ?? []).filter((t) => now - t < HOUR);
  if (mine.length) perUser.set(userId, mine); else perUser.delete(userId);
  if (mine.length >= PER_USER) return 'user';
  if (all.length >= TOTAL) return 'total';
  mine.push(now);
  perUser.set(userId, mine);
  all.push(now);
  if (perUser.size > 5000) for (const [k, v] of perUser) if (!v.some((t) => now - t < HOUR)) perUser.delete(k);
  return null;
}

// ---------- Speicher ----------
const data = () => store.feedback();
const parseId = (x) => (/^[1-9]\d{0,8}$/.test(String(x ?? '')) ? String(Number(x)) : null);
function get(id) {
  const key = parseId(id);
  const items = data().items;
  return key && Object.hasOwn(items, key) ? items[key] : null;
}
const clip = (s, n) => String(s ?? '').trim().slice(0, n);

/** Höchstens MAX_ITEMS: zuerst die ältesten erledigten, notfalls die ältesten überhaupt. */
function prune(d = data()) {
  const list = Object.values(d.items);
  let over = list.length - MAX_ITEMS;
  if (over <= 0) return;
  list.sort((a, b) => (a.updated ?? 0) - (b.updated ?? 0));
  for (const closedOnly of [true, false]) {
    for (const it of list) {
      if (over <= 0) return;
      const key = String(it.id);
      if ((!closedOnly || it.status === 'closed') && Object.hasOwn(d.items, key)) { delete d.items[key]; over--; }
    }
  }
}

function pushMsg(item, msg) {
  item.messages.push(msg);
  if (item.messages.length > MAX_MESSAGES) item.messages = [item.messages[0], ...item.messages.slice(-(MAX_MESSAGES - 1))];
  item.updated = msg.at;
}

/** Prüft Art und Text einer neuen Anfrage. null = in Ordnung, sonst Fehler-Kürzel. */
function checkNew(type, text) {
  if (!TYPES.includes(type)) return 'badType';
  const s = String(text ?? '').trim();
  if (s.length < MIN_TEXT) return 'tooShort';
  if (s.length > MAX_FIRST) return 'tooLong';
  return null;
}

/** Neue Anfrage anlegen (ohne Prüfung der Bremse). */
function create({ user, type, text, lang, guild = null, guildId = null, source = 'command' }) {
  const d = data();
  const id = ++d.seq;
  const now = Date.now();
  const item = {
    id,
    userId: String(user.id),
    userTag: clip(user.tag ?? user.username ?? '?', 100),
    lang: i18n.LANGS.includes(lang) ? lang : i18n.DEFAULT_LANG,
    type: TYPES.includes(type) ? type : 'feedback',
    source: source === 'dashboard' ? 'dashboard' : 'command',
    guildId: guild?.id ?? guildId ?? null,
    guildName: guild?.name ? clip(guild.name, 100) : null,
    status: 'open',
    created: now,
    updated: now,
    messages: [{ from: 'user', text: clip(text, MAX_FIRST), at: now }],
    ownerMsgs: [],
  };
  d.items[String(id)] = item;
  prune(d);
  store.save();
  return item;
}

/** Für die API: ohne interne Felder; Besitzer-Sicht zusätzlich mit Nutzer und Sprache. */
function view(item, { owner = false } = {}) {
  const out = {
    id: item.id, type: item.type, status: item.status, source: item.source, created: item.created, updated: item.updated,
    guildId: item.guildId, guildName: item.guildName,
    messages: item.messages.map((m) => ({ from: m.from, text: m.text, at: m.at, ...(m.from === 'owner' ? { delivered: m.delivered !== false } : {}) })),
  };
  if (owner) Object.assign(out, { userId: item.userId, userTag: item.userTag, lang: item.lang });
  return out;
}
const byUpdated = (a, b) => (b.updated ?? 0) - (a.updated ?? 0);
/** Eigene Anfragen eines Nutzers (neueste zuerst, höchstens 100). */
function listFor(userId) {
  return Object.values(data().items).filter((x) => x.userId === String(userId)).sort(byUpdated).slice(0, 100).map((x) => view(x));
}
/** Alle Anfragen für den Besitzer, optional nach Status gefiltert (höchstens 200), dazu die Anzahl je Status. */
function listAll(status = null) {
  const items = Object.values(data().items);
  const counts = Object.fromEntries(STATUSES.map((s) => [s, 0]));
  for (const x of items) if (Object.hasOwn(counts, x.status)) counts[x.status]++;
  const list = items.filter((x) => !status || x.status === status).sort(byUpdated);
  return { items: list.slice(0, 200).map((x) => view(x, { owner: true })), total: list.length, counts };
}

// ---------- Discord-Nachrichten ----------
const clean = (s) => truncate(escapeMarkdown(String(s ?? '?')), 100);
const ot = i18n.T(OWNER_LANG);

function statusLabel(lang, status) { return i18n.t(lang, `feedback.statuses.${status}`); }

/** Embed für den Besitzer (rein, testbar). followUp = Nachfrage des Nutzers in einer bestehenden Anfrage. */
function ownerEmbed(item, { followUp = false } = {}) {
  const userMsgs = item.messages.filter((m) => m.from === 'user');
  const text = followUp ? userMsgs.at(-1)?.text : item.messages[0]?.text;
  const e = embed(STATUS_COLOR[item.status] ?? COLORS.info)
    .setTitle(followUp ? ot('feedback.dm.followUpTitle', { id: item.id }) : ot(`feedback.dm.titles.${item.type}`, { id: item.id }))
    .setDescription(truncate(String(text ?? ''), 4000) || '–')
    .addFields(
      { name: ot('feedback.dm.server'), value: item.guildName ? `${clean(item.guildName)} · \`${item.guildId}\`` : item.guildId ? `\`${item.guildId}\`` : ot('feedback.dm.noServer'), inline: false },
      { name: ot('feedback.dm.user'), value: `<@${item.userId}> · ${clean(item.userTag)} · \`${item.userId}\``, inline: true },
      { name: ot('feedback.dm.language'), value: i18n.LANG_NAMES[item.lang] ?? String(item.lang), inline: true },
      { name: ot('feedback.dm.type'), value: ot(`feedback.types.${item.type}`), inline: true },
      { name: ot('feedback.dm.source'), value: ot(`feedback.dm.sources.${item.source}`), inline: true },
      { name: ot('feedback.dm.request'), value: `#${item.id}`, inline: true },
      { name: ot('feedback.dm.status'), value: statusLabel(OWNER_LANG, item.status), inline: true },
    )
    .setTimestamp();
  if (followUp) {
    const lastOwner = item.messages.filter((m) => m.from === 'owner').at(-1);
    if (lastOwner) e.addFields({ name: ot('feedback.dm.lastReply'), value: truncate(lastOwner.text, 1024), inline: false });
  }
  return e;
}

/** Vorhandenes Besitzer-Embed auf den aktuellen Status bringen (Farbe + Feld „Status“). */
function withStatus(embedData, item) {
  const e = EmbedBuilder.from(embedData);
  const name = ot('feedback.dm.status');
  const fields = (e.data.fields ?? []).map((f) => (f.name === name ? { ...f, value: statusLabel(OWNER_LANG, item.status) } : f));
  return e.setFields(fields).setColor(STATUS_COLOR[item.status] ?? COLORS.info);
}

function ownerComponents(item) {
  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId(`fb:reply:${item.id}`).setStyle(ButtonStyle.Primary).setLabel(ot('feedback.owner.reply')).setEmoji('↩️'),
    item.status === 'closed'
      ? new ButtonBuilder().setCustomId(`fb:reopen:${item.id}`).setStyle(ButtonStyle.Secondary).setLabel(ot('feedback.owner.reopen'))
      : new ButtonBuilder().setCustomId(`fb:close:${item.id}`).setStyle(ButtonStyle.Success).setLabel(ot('feedback.owner.close')),
  );
  return [row];
}
function userComponents(item, lang) {
  return [new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId(`fb:ureply:${item.id}`).setStyle(ButtonStyle.Primary).setLabel(i18n.t(lang, 'feedback.user.replyButton')).setEmoji('↩️'),
  )];
}

/** Antwort-DM an den Fragenden (rein, testbar). */
function userMessage(item, text) {
  const lang = item.lang;
  const t = i18n.T(lang);
  const lastUser = item.messages.filter((m) => m.from === 'user').at(-1);
  const e = embed(COLORS.brand)
    .setTitle(t('feedback.user.replyTitle', { id: item.id }))
    .setDescription(truncate(String(text ?? ''), 4000))
    .setFooter({ text: t('feedback.user.footer') })
    .setTimestamp();
  if (lastUser) e.addFields({ name: t('feedback.user.yourMessage'), value: truncate(lastUser.text, 1024) });
  return { embeds: [e], components: userComponents(item, lang), allowedMentions: { parse: [] } };
}

/** ID des App-Besitzers (null, wenn unbekannt). */
async function ownerId(client) {
  try { return (await ownernotify.owner(client))?.id ?? null; } catch { return null; }
}
/** Name/Link des Besitzers für Dashboard und Texte. */
async function ownerInfo(client) {
  try {
    const o = await ownernotify.owner(client);
    if (!o?.id) return null;
    return { id: o.id, username: o.username ?? null, name: o.globalName ?? o.username ?? null, url: `https://discord.com/users/${o.id}` };
  } catch { return null; }
}

/** Neue Anfrage oder Nachfrage per DM an den Besitzer. true = zugestellt. */
async function notifyOwner(client, item, { followUp = false } = {}) {
  try {
    const to = await ownernotify.owner(client);
    if (!to) throw new Error('kein Besitzer gefunden');
    const msg = await to.send({ embeds: [ownerEmbed(item, { followUp })], components: ownerComponents(item), allowedMentions: { parse: [] } });
    if (msg?.id && msg.channelId) {
      item.ownerMsgs = [...(item.ownerMsgs ?? []), { c: msg.channelId, m: msg.id }].slice(-MAX_OWNER_MSGS);
      store.save();
    }
    return true;
  } catch (err) {
    console.error('[feedback] DM an den Besitzer:', errInfo(err));
    return false;
  }
}

/** Status in allen gemerkten Besitzer-DMs nachziehen (wo möglich; gelöschte Nachrichten werden übersprungen). */
async function refreshOwnerMsgs(client, item, skipMessageId = null) {
  for (const ref of item.ownerMsgs ?? []) {
    if (ref.m === skipMessageId) continue;
    try {
      const ch = await client.channels.fetch(ref.c);
      const msg = await ch?.messages?.fetch(ref.m);
      if (!msg?.embeds?.[0]) continue;
      await msg.edit({ embeds: [withStatus(msg.embeds[0], item)], components: ownerComponents(item) });
    } catch { /* Nachricht weg o. Ä. – egal */ }
  }
}

// ---------- Aktionen (gemeinsam für Discord-Knöpfe und Dashboard) ----------

/** Antwort des Besitzers speichern und dem Fragenden per DM schicken. → { item, delivered } oder { error } */
async function ownerReply(client, id, text) {
  const item = get(id);
  if (!item) return { error: 'notFound' };
  const s = String(text ?? '').trim();
  if (!s) return { error: 'empty' };
  if (s.length > MAX_TEXT) return { error: 'tooLong' };
  const msg = { from: 'owner', text: s, at: Date.now(), delivered: false };
  pushMsg(item, msg);
  item.status = 'answered';
  store.save();
  try {
    const user = await client.users.fetch(item.userId);
    await user.send(userMessage(item, s));
    msg.delivered = true;
  } catch (err) {
    console.log(`[feedback] Antwort auf #${item.id} nicht per DM zustellbar (${errInfo(err)}) – bleibt im Dashboard sichtbar`);
  }
  store.save();
  await refreshOwnerMsgs(client, item);
  return { item, delivered: msg.delivered };
}

/** Erledigt / wieder öffnen. → item oder null */
function setStatus(id, status) {
  const item = get(id);
  if (!item || !['open', 'closed'].includes(status)) return null;
  if (status === 'open') {
    // Wieder öffnen: war die letzte Nachricht vom Besitzer, gilt die Anfrage als beantwortet
    status = item.messages.at(-1)?.from === 'owner' ? 'answered' : 'open';
  }
  item.status = status;
  item.updated = Date.now();
  store.save();
  return item;
}

/** Nachfrage des Fragenden (nur der eigene Verlauf). → { item, notified } oder { error } */
async function userFollowUp(client, id, userId, text) {
  const item = get(id);
  if (!item || item.userId !== String(userId)) return { error: 'notYours' };
  const s = String(text ?? '').trim();
  if (s.length < 2) return { error: 'tooShort' };
  if (s.length > MAX_FIRST) return { error: 'tooLong' };
  pushMsg(item, { from: 'user', text: s, at: Date.now() });
  item.status = 'open';
  store.save();
  const notified = await notifyOwner(client, item, { followUp: true });
  await refreshOwnerMsgs(client, item);
  return { item, notified };
}

// ---------- Knöpfe und Formulare ----------
const OWNER_ACTIONS = ['reply', 'close', 'reopen'];

/** Nur der App-Besitzer, nur in der DM mit dem Bot. Liefert einen Fehlertext oder null. */
async function ownerProblem(i) {
  if (i.user?.id !== await ownerId(i.client)) return i18n.t(i18n.userLang(i), 'feedback.user.notOwner');
  if (i.guildId) return ot('feedback.owner.onlyDm');
  return null;
}

function ownerModal(item) {
  return new ModalBuilder().setCustomId(`fb:reply:${item.id}`).setTitle(ot('feedback.owner.modalTitle', { id: item.id }).slice(0, 45)).addComponents(
    new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('text').setLabel(ot('feedback.owner.modalLabel').slice(0, 45))
      .setStyle(TextInputStyle.Paragraph).setRequired(true).setMinLength(1).setMaxLength(MAX_TEXT)),
  );
}
function userModal(item, lang) {
  return new ModalBuilder().setCustomId(`fb:ureply:${item.id}`).setTitle(i18n.t(lang, 'feedback.user.modalTitle', { id: item.id }).slice(0, 45)).addComponents(
    new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('text').setLabel(i18n.t(lang, 'feedback.user.modalLabel').slice(0, 45))
      .setStyle(TextInputStyle.Paragraph).setRequired(true).setMinLength(2).setMaxLength(MAX_FIRST)),
  );
}

async function onButton(i, [action, rawId] = []) {
  const lang = i18n.userLang(i);
  if (OWNER_ACTIONS.includes(action)) {
    const problem = await ownerProblem(i);
    if (problem) return fail(i, problem);
    const item = get(rawId);
    if (!item) return fail(i, ot('feedback.owner.notFound', { id: String(rawId ?? '?') }));
    if (action === 'reply') return i.showModal(ownerModal(item));
    setStatus(item.id, action === 'close' ? 'closed' : 'open');
    const old = i.message?.embeds?.[0];
    await i.update({ ...(old ? { embeds: [withStatus(old, item)] } : {}), components: ownerComponents(item) });
    await refreshOwnerMsgs(i.client, item, i.message?.id);
    return;
  }
  if (action === 'ureply') {
    const item = get(rawId);
    if (!item || item.userId !== i.user?.id) return fail(i, i18n.t(lang, 'feedback.user.notYours'));
    return i.showModal(userModal(item, lang));
  }
  return fail(i, i18n.t(lang, 'feedback.user.notYours'));
}

async function onModal(i, [action, rawId] = []) {
  const lang = i18n.userLang(i);
  const text = i.fields?.getTextInputValue?.('text') ?? '';
  if (action === 'reply') {
    const problem = await ownerProblem(i);
    if (problem) return fail(i, problem);
    if (!get(rawId)) return fail(i, ot('feedback.owner.notFound', { id: String(rawId ?? '?') }));
    await i.deferReply({ flags: MessageFlags.Ephemeral });
    const r = await ownerReply(i.client, rawId, text);
    if (r.error) return fail(i, ot(`feedback.owner.errors.${r.error}`, { id: String(rawId), max: MAX_TEXT }));
    const vars = { id: r.item.id, user: clean(r.item.userTag) };
    return r.delivered ? ok(i, ot('feedback.owner.replySent', vars)) : reply(i, '⚠️ ' + ot('feedback.owner.replyNoDm', vars), COLORS.warn);
  }
  if (action === 'ureply') {
    const item = get(rawId);
    if (!item || item.userId !== i.user?.id) return fail(i, i18n.t(lang, 'feedback.user.notYours'));
    const limit = allow(i.user.id);
    if (limit) return fail(i, i18n.t(lang, limit === 'user' ? 'feedback.limitUser' : 'feedback.limitTotal'));
    await i.deferReply({ flags: MessageFlags.Ephemeral });
    const r = await userFollowUp(i.client, item.id, i.user.id, text);
    if (r.error) return fail(i, i18n.t(lang, `feedback.user.errors.${r.error}`, { max: MAX_FIRST }));
    return ok(i, i18n.t(lang, 'feedback.user.followUpSent', { id: item.id }));
  }
  return fail(i, i18n.t(lang, 'feedback.user.notYours'));
}

module.exports = {
  name: 'feedback',
  components: { fb: null },   // in DMs und auf jedem Server, nie abschaltbar
  buttons: { fb: onButton },
  modals: { fb: onModal },
  // Hilfen für /feedback und das Dashboard
  TYPES, STATUSES, MIN_TEXT, MAX_FIRST, MAX_TEXT, MAX_ITEMS, OWNER_LANG,
  allow, checkNew, create, get, listFor, listAll, view, prune,
  ownerEmbed, ownerComponents, userMessage, withStatus,
  ownerId, ownerInfo, notifyOwner, refreshOwnerMsgs, ownerReply, setStatus, userFollowUp,
  _reset: () => { all = []; perUser.clear(); },
};
