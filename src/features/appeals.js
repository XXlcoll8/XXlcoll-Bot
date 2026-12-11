// Entbannungs-Anträge (Appeals): Die Bann-DM bekommt einen Knopf „appeal:<guildId>:<caseId>“. Der Knopf funktioniert in
// der DM, auch wenn der Nutzer keinen Server mehr mit dem Bot teilt. Formular → Post im appeals.channelId mit
// Annehmen (entbannt, braucht „Mitglieder bannen“ beim Klickenden + Log) / Ablehnen (optional Grund). Ergebnis per DM.
// Daten im Bereich 'appeals': { items: { [caseId]: { caseId, userId, userTag, text, at, status, messageId, channelId,
//   decidedBy, decidedByTag, decidedAt, decisionReason } }, last: { [userId]: at } }  (last = Abklingzeit je Nutzer)
const {
  ActionRowBuilder, ButtonBuilder, ButtonStyle, ModalBuilder, TextInputBuilder, TextInputStyle, EmbedBuilder,
  PermissionFlagsBits, MessageFlags,
} = require('discord.js');
const store = require('../lib/store');
const i18n = require('../lib/i18n');
const guildprefs = require('../lib/guildprefs');
const { embed, COLORS, ts, botCanSend, ok, fail, errInfo, cleanLog } = require('../lib/util');
const cases = require('./cases');

const MAX_TEXT = 1000;
const MAX_ITEMS = 1000;
const DAY = 86400000;

const data = (guildId) => {
  const a = cases.area('appeals', guildId);
  a.items ??= {};
  a.last ??= {};
  return a;
};

/** Sind Appeals auf diesem Server nutzbar? */
function active(guild) {
  const cfg = store.guild(guild.id).appeals;
  return Boolean(cfg.enabled && cfg.channelId && guildprefs.enabled(guild, 'moderation'));
}

function cooldownMs(guildId) {
  const d = Number(store.guild(guildId).appeals.cooldownDays);
  return Number.isFinite(d) ? Math.min(365, Math.max(0, d)) * DAY : 30 * DAY;
}

/** Knopf-Zeile für die Bann-DM (leer, wenn Appeals aus sind). Sprache: Server. */
function banComponents(guild, caseId) {
  if (!guild || !Number.isInteger(caseId) || !active(guild)) return [];
  return [new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId(`appeal:${guild.id}:${caseId}`).setLabel(i18n.t(i18n.guildLang(guild), 'appeals.button')).setStyle(ButtonStyle.Primary).setEmoji('📨'),
  )];
}

/** Bann-DM als Payload: Text + ggf. Appeal-Knopf. Für moderation.js, punish.js (Bereich Schutz) usw. */
function banDm(guild, content, caseId) {
  return { content: String(content).slice(0, 1900), components: banComponents(guild, caseId), allowedMentions: { parse: [] } };
}

/** Darf dieser Nutzer jetzt einen Antrag stellen? Fehlerschlüssel (appeals.fail.*) + Variablen oder null. Ohne Discord-Abfragen. */
function appealProblem(guildId, caseId, userId, now = Date.now()) {
  const c = cases.get(guildId, caseId);
  if (!c || c.userId !== userId) return { key: 'notYours' };
  const d = data(guildId);
  if (Object.hasOwn(d.items, String(caseId))) return { key: 'already' };
  const last = Object.hasOwn(d.last, userId) ? d.last[userId] : 0;
  const cd = cooldownMs(guildId);
  if (last && now - last < cd) return { key: 'cooldown', vars: { when: ts(last + cd) } };
  return null;
}

/** Vollständige Prüfung inkl. Discord: Server da, Appeals an, Nutzer noch gebannt. */
async function checkAll(i, gid, caseId) {
  const guild = i.client.guilds.cache.get(gid);
  if (!guild || !active(guild)) return { problem: { key: 'unavailable' } };
  const p = appealProblem(gid, caseId, i.user.id);
  if (p) return { problem: p, guild };
  if (!guild.members.me?.permissions.has(PermissionFlagsBits.BanMembers)) return { problem: { key: 'unavailable' }, guild };
  const ban = await guild.bans.fetch({ user: i.user.id, force: true }).catch(() => null);
  if (!ban) return { problem: { key: 'notBanned' }, guild };
  return { guild, case: cases.get(gid, caseId) };
}

const failText = (lang, p) => i18n.t(lang, `appeals.fail.${p.key}`, p.vars ?? {});

/** Knopf in der DM: Formular öffnen. */
async function onUserButton(i, gid, caseId) {
  const lang = i18n.userLang(i);
  const r = await checkAll(i, gid, caseId);
  if (r.problem) return fail(i, failText(lang, r.problem));
  const title = i18n.t(lang, 'appeals.modal.title', { server: r.guild.name }).slice(0, 45);
  const modal = new ModalBuilder().setCustomId(`appeal:${gid}:${caseId}`).setTitle(title).addComponents(
    new ActionRowBuilder().addComponents(
      new TextInputBuilder().setCustomId('text').setLabel(i18n.t(lang, 'appeals.modal.label').slice(0, 45))
        .setStyle(TextInputStyle.Paragraph).setRequired(true).setMinLength(10).setMaxLength(MAX_TEXT),
    ),
  );
  return i.showModal(modal);
}

function decisionRow(caseId, lang, disabled = false) {
  return new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId(`appealmod:accept:${caseId}`).setLabel(i18n.t(lang, 'appeals.post.accept')).setStyle(ButtonStyle.Success).setDisabled(disabled),
    new ButtonBuilder().setCustomId(`appealmod:deny:${caseId}`).setLabel(i18n.t(lang, 'appeals.post.deny')).setStyle(ButtonStyle.Danger).setDisabled(disabled),
  );
}

/** Formular aus der DM abgeschickt: erneut prüfen, im Appeal-Kanal posten. */
async function onUserModal(i, gid, caseId) {
  const lang = i18n.userLang(i);
  const r = await checkAll(i, gid, caseId);
  if (r.problem) return fail(i, failText(lang, r.problem));
  const { guild } = r;
  const text = String(i.fields.getTextInputValue('text') ?? '').trim().slice(0, MAX_TEXT);
  if (!text) return fail(i, failText(lang, { key: 'unavailable' }));
  const cfg = store.guild(gid).appeals;
  const ch = guild.channels.cache.get(cfg.channelId) ?? await guild.channels.fetch(cfg.channelId).catch(() => null);
  if (!ch?.isTextBased?.() || !botCanSend(ch, { embeds: true })) {
    console.warn(`[appeals] ${guild.id}: Appeal-Kanal fehlt oder nicht beschreibbar`);
    return fail(i, failText(lang, { key: 'channel' }));
  }
  const g = i18n.guildLang(guild);
  const t = i18n.T(g);
  const c = r.case;
  const e = embed(COLORS.warn).setTitle(t('appeals.post.title', { id: caseId }))
    .setAuthor({ name: cleanLog(i.user.tag ?? i.user.username, 100), iconURL: i.user.displayAvatarURL?.() })
    .setDescription(text)
    .addFields(
      { name: t('appeals.post.member'), value: `<@${i.user.id}> · \`${i.user.id}\``, inline: true },
      { name: t('appeals.post.bannedAt'), value: ts(c.at, 'f'), inline: true },
      { name: t('appeals.post.banReason'), value: (c.reason || '–').slice(0, 1024), inline: false },
    ).setTimestamp();
  let msg;
  try {
    msg = await ch.send({ embeds: [e], components: [decisionRow(caseId, g)], allowedMentions: { parse: [] } });
  } catch (err) {
    console.warn(`[appeals] ${guild.id}: Posten fehlgeschlagen (${errInfo(err)})`);
    return fail(i, failText(lang, { key: 'channel' }));
  }
  const d = data(gid);
  d.items[String(caseId)] = {
    caseId, userId: i.user.id, userTag: cleanLog(i.user.tag ?? i.user.username, 100), text, at: Date.now(), status: 'open',
    messageId: msg?.id ?? null, channelId: ch.id, decidedBy: null, decidedByTag: null, decidedAt: null, decisionReason: null,
  };
  d.last[i.user.id] = Date.now();
  pruneItems(d);
  store.save();
  return ok(i, i18n.t(lang, 'appeals.sent', { server: guild.name }));
}

/** Höchstens MAX_ITEMS Anträge: zuerst die ältesten entschiedenen entfernen. */
function pruneItems(d, max = MAX_ITEMS) {
  const all = Object.values(d.items);
  if (all.length <= max) return;
  const drop = all.sort((a, b) => (a.status === 'open') - (b.status === 'open') || a.at - b.at).slice(0, all.length - max);
  for (const x of drop) delete d.items[String(x.caseId)];
}

/** Darf member über Appeals entscheiden? (serverweit „Mitglieder bannen“) */
function canDecide(member) {
  return Boolean(member?.permissions?.has(PermissionFlagsBits.BanMembers));
}

/** Offenen Antrag zu diesem Knopf holen (muss genau diese Nachricht sein). */
function openItem(i, caseId) {
  const d = data(i.guild.id);
  const key = String(caseId);
  const item = Object.hasOwn(d.items, key) ? d.items[key] : null;
  if (!item || item.status !== 'open') return null;
  if (item.messageId && i.message?.id && item.messageId !== i.message.id) return null;
  return item;
}

function decidedEmbed(i, status, mod, reason, lang) {
  const t = i18n.T(lang);
  const base = i.message?.embeds?.[0] ? EmbedBuilder.from(i.message.embeds[0]) : embed(COLORS.info);
  base.setColor(status === 'accepted' ? COLORS.ok : COLORS.danger)
    .addFields({ name: t('appeals.post.status'), value: t(status === 'accepted' ? 'appeals.post.statusAccepted' : 'appeals.post.statusDenied', { mod: `<@${mod.id}>` }), inline: false });
  if (reason) base.addFields({ name: t('appeals.post.decisionReason'), value: reason.slice(0, 1024), inline: false });
  return base;
}

async function dmUser(client, userId, content) {
  try {
    const user = await client.users.fetch(userId);
    await user.send({ content: content.slice(0, 1900), allowedMentions: { parse: [] } });
    return true;
  } catch { return false; }
}

async function accept(i, caseId) {
  const u = i18n.userLang(i), g = i18n.guildLang(i.guild);
  if (!canDecide(i.member)) return fail(i, i18n.t(u, 'appeals.needBan'));
  const item = openItem(i, caseId);
  if (!item) return fail(i, i18n.t(u, 'appeals.closed'));
  if (!i.guild.members.me?.permissions.has(PermissionFlagsBits.BanMembers)) return fail(i, i18n.t(u, 'appeals.botNeedsBan'));
  let wasBanned = true, user = null;
  try {
    user = await i.guild.members.unban(item.userId, `${i.user.tag}: ${i18n.t(g, 'appeals.log.acceptedReason', { id: caseId })}`.slice(0, 500));
  } catch (err) {
    if (err?.code === 10026) wasBanned = false;   // kein Bann mehr
    else { console.warn(`[appeals] ${i.guild.id}: Entbannen fehlgeschlagen (${errInfo(err)})`); return fail(i, i18n.t(u, 'appeals.botNeedsBan')); }
  }
  require('../modules/tempbans').clear(i.guild.id, item.userId);
  Object.assign(item, { status: 'accepted', decidedBy: i.user.id, decidedByTag: cleanLog(i.user.tag, 100), decidedAt: Date.now() });
  store.save();
  if (wasBanned) {
    const { modlog } = require('../lib/log');
    await modlog(i.guild, { title: i18n.t(g, 'appeals.log.accepted'), color: COLORS.ok, user: user ?? { id: item.userId, tag: item.userTag },
      moderator: i.user, reason: i18n.t(g, 'appeals.log.acceptedReason', { id: caseId }), case: 'unban' });
  }
  const dmOk = await dmUser(i.client, item.userId, i18n.t(g, 'appeals.dm.accepted', { server: i.guild.name }));
  await i.update({ embeds: [decidedEmbed(i, 'accepted', i.user, null, g)], components: [], allowedMentions: { parse: [] } });
  const text = i18n.t(u, wasBanned ? 'appeals.doneAccepted' : 'appeals.doneAcceptedNotBanned', { user: item.userTag || item.userId }) + (dmOk ? '' : i18n.t(u, 'appeals.dmFailed'));
  return i.followUp({ embeds: [embed(COLORS.ok).setDescription('✅ ' + text)], flags: MessageFlags.Ephemeral }).catch(() => {});
}

async function askDeny(i, caseId) {
  const u = i18n.userLang(i);
  if (!canDecide(i.member)) return fail(i, i18n.t(u, 'appeals.needBan'));
  if (!openItem(i, caseId)) return fail(i, i18n.t(u, 'appeals.closed'));
  return i.showModal(new ModalBuilder().setCustomId(`appealmod:deny:${caseId}`).setTitle(i18n.t(u, 'appeals.denyModal.title').slice(0, 45)).addComponents(
    new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('reason').setLabel(i18n.t(u, 'appeals.denyModal.label').slice(0, 45))
      .setStyle(TextInputStyle.Paragraph).setRequired(false).setMaxLength(400)),
  ));
}

async function deny(i, caseId) {
  const u = i18n.userLang(i), g = i18n.guildLang(i.guild);
  if (!canDecide(i.member)) return fail(i, i18n.t(u, 'appeals.needBan'));
  const item = openItem(i, caseId);
  if (!item) return fail(i, i18n.t(u, 'appeals.closed'));
  const reason = String(i.fields?.getTextInputValue('reason') ?? '').trim().slice(0, 400) || null;
  Object.assign(item, { status: 'denied', decidedBy: i.user.id, decidedByTag: cleanLog(i.user.tag, 100), decidedAt: Date.now(), decisionReason: reason });
  store.save();
  const dmOk = await dmUser(i.client, item.userId, i18n.t(g, 'appeals.dm.denied', { server: i.guild.name }) + (reason ? i18n.t(g, 'appeals.dm.deniedReason', { reason }) : ''));
  const payload = { embeds: [decidedEmbed(i, 'denied', i.user, reason, g)], components: [], allowedMentions: { parse: [] } };
  if (i.isFromMessage?.()) await i.update(payload);
  else if (item.channelId && item.messageId) {
    const ch = i.guild.channels.cache.get(item.channelId);
    const msg = ch && botCanSend(ch, { embeds: true, history: true }) ? await ch.messages.fetch(item.messageId).catch(() => null) : null;
    await msg?.edit(payload).catch(() => {});
  }
  const text = i18n.t(u, 'appeals.doneDenied') + (dmOk ? '' : i18n.t(u, 'appeals.dmFailed'));
  const out = { embeds: [embed(COLORS.ok).setDescription('✅ ' + text)], flags: MessageFlags.Ephemeral };
  return (i.replied || i.deferred ? i.followUp(out) : i.reply(out)).catch(() => {});
}

/** Liste fürs Dashboard: neueste zuerst. status: open | accepted | denied | null (alle). */
function list(guildId, { status = null, limit = 50, offset = 0 } = {}) {
  let items = Object.values(data(guildId).items);
  if (status) items = items.filter((x) => x.status === status);
  items.sort((a, b) => b.at - a.at);
  const lim = Math.max(1, Math.min(500, Number(limit) || 50));
  const off = Math.max(0, Number(offset) || 0);
  return { total: items.length, items: items.slice(off, off + lim) };
}

const SNOWFLAKE = /^\d{5,25}$/;
const parseCase = (x) => (/^\d{1,9}$/.test(String(x ?? '')) ? Number(x) : null);

module.exports = {
  name: 'appeals',
  components: { appeal: 'moderation', appealmod: 'moderation' },
  buttons: {
    async appeal(i, rest) {
      const caseId = parseCase(rest[1]);
      if (!SNOWFLAKE.test(rest[0] ?? '') || !caseId) return;
      return onUserButton(i, rest[0], caseId);
    },
    async appealmod(i, rest) {
      const caseId = parseCase(rest[1]);
      if (!i.guild || !caseId) return;
      if (rest[0] === 'accept') return accept(i, caseId);
      if (rest[0] === 'deny') return askDeny(i, caseId);
    },
  },
  modals: {
    async appeal(i, rest) {
      const caseId = parseCase(rest[1]);
      if (!SNOWFLAKE.test(rest[0] ?? '') || !caseId) return;
      return onUserModal(i, rest[0], caseId);
    },
    async appealmod(i, rest) {
      const caseId = parseCase(rest[1]);
      if (!i.guild || !caseId || rest[0] !== 'deny') return;
      return deny(i, caseId);
    },
  },
  // API
  MAX_TEXT, active, banComponents, banDm, appealProblem, canDecide, list, data, cooldownMs, pruneItems,
};
