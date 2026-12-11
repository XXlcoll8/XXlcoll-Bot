// Anti-Nuke: zählt gefährliche Aktionen je Ausführendem (Audit-Log) und greift ein, wenn jemand in kurzer Zeit zu viele
// Kanäle/Rollen löscht oder anlegt, bannt, kickt, Webhooks anlegt oder Emojis löscht (gehackter Admin, böser Bot).
// Nie gegen Eigentümer, den Bot selbst oder Nutzer auf der Whitelist. Einstellung: antinuke (store.js).
// Gestrippte Rollen liegen in Bereich 'antinuke' ({ userId: { roles, at, type } }) – Knopf „Rollen zurückgeben“ (Eigentümer/Whitelist).
const {
  Events, AuditLogEvent: AL, PermissionFlagsBits: F, ActionRowBuilder, ButtonBuilder, ButtonStyle, MessageFlags,
} = require('discord.js');
const store = require('../lib/store');
const i18n = require('../lib/i18n');
const guildprefs = require('../lib/guildprefs');
const rolepolicy = require('../lib/rolepolicy');
const { modlog } = require('../lib/log');
const { embed, COLORS, botCanSend, cleanLog, errInfo, ok, fail } = require('../lib/util');
const quarantine = require('./quarantine');

const AREA = 'antinuke';
const TYPES = {
  [AL.ChannelDelete]: 'channelDelete', [AL.ChannelCreate]: 'channelCreate', [AL.RoleDelete]: 'roleDelete', [AL.RoleCreate]: 'roleCreate',
  [AL.MemberBanAdd]: 'ban', [AL.MemberKick]: 'kick', [AL.WebhookCreate]: 'webhookCreate', [AL.EmojiDelete]: 'emojiDelete',
};
const LIMIT_KEYS = ['channelDelete', 'channelCreate', 'roleDelete', 'roleCreate', 'ban', 'kick', 'webhookCreate', 'emojiDelete'];
const ACTIONS = ['strip', 'quarantine', 'ban', 'kick'];
const BOT_ADD = ['alert', 'kick', 'off'];
const LIMIT_MIN = 1, LIMIT_MAX = 100, WINDOW_MIN = 10, WINDOW_MAX = 600, MAX_WHITELIST = 25;
/** Recht, das braucht, wer die Aktion einstellt (die Aktion selbst führt der Bot aus). */
const ACTION_PERMISSION = { strip: 'ManageRoles', quarantine: 'ManageRoles', ban: 'BanMembers', kick: 'KickMembers' };
const SNOWFLAKE = /^\d{15,22}$/;

const cfgOf = (guildId) => store.guild(guildId).antinuke;
const stripped = (guildId) => store.area(AREA, guildId);
const windowSec = (cfg) => (Number.isInteger(cfg.windowSec) ? Math.min(Math.max(cfg.windowSec, WINDOW_MIN), WINDOW_MAX) : 60);
function limitOf(cfg, type) {
  const n = cfg.limits?.[type];
  return Number.isInteger(n) && n >= LIMIT_MIN ? n : store.GUILD_DEFAULTS.antinuke.limits[type];
}

// ---------- Zählen (Arbeitsspeicher) ----------
const tracker = new Map();   // `${guild}:${user}` → { events: { type: [ms] }, webhooks: [{ id, t }], until, last }

/** Ereignis zählen; Anzahl dieses Typs im Zeitfenster. */
function track(guildId, userId, type, now = Date.now(), windowMs = 60000) {
  const key = `${guildId}:${userId}`;
  let s = tracker.get(key);
  if (!s) { s = { events: {}, webhooks: [], until: 0, last: now }; tracker.set(key, s); }
  s.last = now;
  const list = (s.events[type] ?? []).filter((t) => now - t < windowMs);
  list.push(now);
  s.events[type] = list.slice(-500);
  return { state: s, count: list.length };
}
setInterval(() => {
  const now = Date.now();
  for (const [k, s] of tracker) if (now - s.last > WINDOW_MAX * 1000 && s.until < now) tracker.delete(k);
}, 5 * 60000).unref();

/** Nie stoppen: Eigentümer, der Bot selbst, Whitelist. */
function isExempt(guild, cfg, userId) {
  if (!userId) return true;
  return userId === guild.ownerId || userId === guild.members.me?.id || userId === guild.client?.user?.id
    || (Array.isArray(cfg.whitelist) && cfg.whitelist.includes(userId));
}

// ---------- Eingreifen ----------
const label = (lang, key, vars) => i18n.t(lang, `securityCore.antinuke.${key}`, vars);

/** Hat das Mitglied (Bot/Integration) eine verwaltete Rolle mit Verwaltungsrechten? Die lässt sich nicht entfernen. */
const hasDangerousManagedRole = (member) => [...member.roles.cache.values()].some((r) => r.managed && rolepolicy.isDangerous(r));

/**
 * Aktion gegen den Ausführenden. @returns {Promise<{ok, detail, restorable}>} detail in lang
 */
async function act(guild, member, action, reason, lang) {
  const me = guild.members.me;
  if (!member) return { ok: false, detail: label(lang, 'result.noMember'), restorable: false };
  if (member.id === guild.ownerId || member.id === me?.id) return { ok: false, detail: label(lang, 'result.exempt'), restorable: false };
  if (member.roles.highest.position >= me.roles.highest.position) return { ok: false, detail: label(lang, 'result.hierarchy'), restorable: false };
  try {
    let out;
    if (action === 'ban') {
      if (!me.permissions.has(F.BanMembers) || !member.bannable) return { ok: false, detail: label(lang, 'result.cantBan'), restorable: false };
      await guild.members.ban(member.id, { reason, deleteMessageSeconds: 0 });
      return { ok: true, detail: label(lang, 'result.banned'), restorable: false };
    }
    if (action === 'kick') {
      if (!me.permissions.has(F.KickMembers) || !member.kickable) return { ok: false, detail: label(lang, 'result.cantKick'), restorable: false };
      await member.kick(reason);
      return { ok: true, detail: label(lang, 'result.kicked'), restorable: false };
    }
    if (action === 'quarantine') {
      const r = await quarantine.quarantine(member, reason, 'antinuke', lang);
      out = { ok: r.ok, detail: r.detail, restorable: r.ok };
    } else {
      // strip: alle Rollen, die der Bot entfernen kann, merken und entfernen
      if (!me.permissions.has(F.ManageRoles)) return { ok: false, detail: label(lang, 'result.cantStrip'), restorable: false };
      const roles = quarantine.removableRoles(member);
      const recs = stripped(guild.id);
      const prev = Object.hasOwn(recs, member.id) ? recs[member.id] : null;
      recs[member.id] = { roles: [...new Set([...(prev?.roles ?? []), ...roles.map((r) => r.id)])].slice(0, 250), at: Date.now() };
      store.save();
      if (roles.length) await member.roles.remove(roles.map((r) => r.id), reason);
      out = { ok: true, detail: label(lang, 'result.stripped', { count: roles.length }), restorable: roles.length > 0 || Boolean(prev) };
    }
    // Bots/Integrationen behalten ihre verwaltete Rolle (nicht entfernbar) → zusätzlich kicken, sonst bleiben die Rechte.
    if (member.user?.bot && hasDangerousManagedRole(member) && member.kickable && me.permissions.has(F.KickMembers)) {
      await member.kick(reason).then(() => { out.detail += ` · ${label(lang, 'result.botKicked')}`; }).catch(() => {});
    }
    return out;
  } catch (err) {
    console.warn(`[antinuke] ${cleanLog(guild.name)}: ${errInfo(err)}`);
    return { ok: false, detail: label(lang, 'result.error', { error: cleanLog(err.message, 200) }), restorable: false };
  }
}

/** Im Zeitfenster angelegte Webhooks dieses Ausführenden löschen (nur mit „Webhooks verwalten“). */
async function deleteWebhooks(guild, state, reason) {
  if (!state.webhooks.length) return 0;
  if (!guild.members.me?.permissions.has(F.ManageWebhooks)) return -1;
  let n = 0;
  for (const w of state.webhooks.splice(0)) {
    try { await guild.client.deleteWebhook(w.id, { reason }); n++; } catch { /* schon weg */ }
  }
  return n;
}

function restoreButton(guildId, userId, lang) {
  return new ActionRowBuilder().addComponents(new ButtonBuilder()
    .setCustomId(`antinuke:restore:${guildId}:${userId}`).setStyle(ButtonStyle.Secondary).setLabel(label(lang, 'alert.restore')).setEmoji('↩️'));
}

/** Meldung: Mod-Log (immer), eigener Alarm-Kanal (falls anders als Mod-Log) und DM an den Eigentümer. */
async function alert(guild, { title, color, user, fields, button, caseSpec }) {
  const lang = i18n.guildLang(guild);
  const cfg = cfgOf(guild.id);
  await modlog(guild, { kind: 'antinuke', case: caseSpec, title, color, user, moderator: label(lang, 'moderator'), fields });
  const e = embed(color).setTitle(title).setTimestamp();
  if (user) e.addFields({ name: label(lang, 'alert.user'), value: `<@${user.id}> · \`${cleanLog(user.tag ?? user.username ?? user.id, 40)}\` · \`${user.id}\``, inline: false });
  for (const [name, value, inline = true] of fields) e.addFields({ name, value: String(value).slice(0, 1024) || '–', inline });
  const components = button ? [button] : [];
  const logChannel = store.guild(guild.id).logChannel;
  if (cfg.alertChannelId && cfg.alertChannelId !== logChannel) {
    const ch = guild.channels.cache.get(cfg.alertChannelId);
    if (ch?.isTextBased?.() && botCanSend(ch, { embeds: true })) await ch.send({ embeds: [e], components, allowedMentions: { parse: [] } }).catch(() => {});
  } else if (button && logChannel) {
    // Mod-Log-Eintrag hat keinen Knopf → Knopf separat dazu
    const ch = guild.channels.cache.get(logChannel);
    if (ch?.isTextBased?.() && botCanSend(ch, { embeds: true })) await ch.send({ embeds: [embed(color).setDescription(label(lang, 'alert.restoreHint'))], components, allowedMentions: { parse: [] } }).catch(() => {});
  }
  const owner = await guild.fetchOwner?.().catch(() => null);
  if (owner && !owner.user?.bot) {
    const dm = embed(color).setTitle(title).setDescription(label(lang, 'alert.dmIntro', { server: cleanLog(guild.name, 100) })).setTimestamp();
    dm.addFields(...e.data.fields ?? []);
    await owner.send({ embeds: [dm], components }).catch(() => {});
  }
}

/** Grenze überschritten → eingreifen, Webhooks entfernen, melden. */
async function trigger(guild, cfg, userId, type, count, state) {
  const lang = i18n.guildLang(guild);
  const reason = label(lang, 'audit', { type: label(lang, `types.${type}`), count, seconds: windowSec(cfg) });
  const member = await guild.members.fetch(userId).catch(() => null);
  const action = ACTIONS.includes(cfg.action) ? cfg.action : 'strip';
  const result = await act(guild, member, action, reason, lang);
  const hooks = await deleteWebhooks(guild, state, reason);
  const user = member?.user ?? await guild.client.users?.fetch(userId).catch(() => null) ?? { id: userId };
  const fields = [
    [label(lang, 'alert.trigger'), label(lang, 'alert.triggerValue', { type: label(lang, `types.${type}`), count, limit: limitOf(cfg, type), seconds: windowSec(cfg) }), false],
    [label(lang, 'alert.action'), `${label(lang, `actions.${action}`)} → ${result.detail}`, false],
  ];
  if (hooks) fields.push([label(lang, 'alert.webhooks'), hooks < 0 ? label(lang, 'alert.webhooksNoPerm') : String(hooks), true]);
  await alert(guild, {
    title: result.ok ? label(lang, 'alert.title') : label(lang, 'alert.titleFailed'),
    color: COLORS.danger, user, fields, caseSpec: result.ok ? 'antinuke' : false,
    button: result.restorable ? restoreButton(guild.id, userId, lang) : null,
  });
  console.log(`[antinuke] ${cleanLog(guild.name)}: ${cleanLog(user.tag ?? userId)} ${type}×${count} → ${action} (${result.ok ? 'ok' : 'fehlgeschlagen'})`);
  return { triggered: true, type, count, result, hooks };
}

async function onBotAdd(entry, guild, cfg) {
  const mode = BOT_ADD.includes(cfg.botAdd) ? cfg.botAdd : 'alert';
  if (mode === 'off' || isExempt(guild, cfg, entry.executorId)) return null;
  const lang = i18n.guildLang(guild);
  const botId = entry.targetId;
  let kicked = null;
  if (mode === 'kick') {
    const m = botId ? await guild.members.fetch(botId).catch(() => null) : null;
    kicked = false;
    if (m && m.kickable && guild.members.me?.permissions.has(F.KickMembers)) {
      kicked = await m.kick(label(lang, 'botAudit')).then(() => true).catch(() => false);
    }
  }
  const bot = entry.target?.id ? entry.target : botId ? await guild.client.users?.fetch(botId).catch(() => null) : null;
  const executor = entry.executor ?? (entry.executorId ? { id: entry.executorId } : null);
  const fields = [
    [label(lang, 'alert.addedBy'), executor ? `<@${executor.id}> · \`${executor.id}\`` : '–', true],
    [label(lang, 'alert.action'), kicked === null ? label(lang, 'alert.alertOnly') : kicked ? label(lang, 'result.botKicked') : label(lang, 'result.cantKickBot'), true],
  ];
  await alert(guild, { title: label(lang, 'alert.botTitle'), color: COLORS.warn, user: bot ?? (botId ? { id: botId } : null), fields, caseSpec: kicked ? 'kick' : false });
  return { botAdd: true, kicked };
}

/** Audit-Log-Eintrag auswerten (Ereignis GuildAuditLogEntryCreate). */
async function onEntry(entry, guild) {
  if (!guild || !entry) return null;
  const cfg = cfgOf(guild.id);
  if (!cfg.enabled || !guildprefs.enabled(guild, 'antinuke')) return null;
  if (entry.action === AL.BotAdd) return onBotAdd(entry, guild, cfg);
  const type = TYPES[entry.action];
  const userId = entry.executorId;
  if (!type || isExempt(guild, cfg, userId)) return null;
  const now = Date.now();
  const windowMs = windowSec(cfg) * 1000;
  const { state, count } = track(guild.id, userId, type, now, windowMs);
  if (type === 'webhookCreate' && entry.targetId) state.webhooks.push({ id: entry.targetId, t: now });
  state.webhooks = state.webhooks.filter((w) => now - w.t < windowMs);
  if (state.until > now) {
    // Schon eingegriffen: keine zweite Meldung, nur weitere Webhooks entfernen.
    if (type === 'webhookCreate') await deleteWebhooks(guild, state, label(i18n.guildLang(guild), 'audit', { type: label(i18n.guildLang(guild), 'types.webhookCreate'), count, seconds: windowSec(cfg) }));
    return { triggered: false, already: true, type, count };
  }
  if (count <= limitOf(cfg, type)) return { triggered: false, type, count };
  state.until = now + windowMs;
  return trigger(guild, cfg, userId, type, count, state);
}

// ---------- Rollen zurückgeben ----------
/**
 * Gestrippte Rollen (und Quarantäne aus Anti-Nuke) zurückgeben. actor = Mitglied, das auslöst (Eigentümer/Whitelist).
 * Nicht-Eigentümer geben nur Rollen unter ihrer eigenen höchsten Rolle zurück.
 */
async function restore(guild, userId, actor, lang = i18n.guildLang(guild)) {
  const t = (k, v) => label(lang, k, v);
  const member = await guild.members.fetch(userId).catch(() => null);
  if (!member) return { ok: false, detail: t('restore.memberGone') };
  const recs = stripped(guild.id);
  const rec = Object.hasOwn(recs, userId) ? recs[userId] : null;
  let restored = 0, skipped = 0, released = null;
  if (quarantine.isQuarantined(guild.id, userId)) {
    const r = await quarantine.release(member, actor, lang);
    if (!r.ok) return { ok: false, detail: r.detail };
    restored += r.restored ?? 0; skipped += r.skipped ?? 0; released = true;
  }
  if (rec) {
    if (!guild.members.me?.permissions.has(F.ManageRoles)) return { ok: false, detail: t('result.cantStrip') };
    const ids = [];
    for (const id of rec.roles ?? []) {
      const r = guild.roles.cache.get(id);
      const allowed = r && !r.managed && r.editable && r.id !== guild.id
        && (!actor || actor.id === guild.ownerId || r.position < actor.roles.highest.position);
      if (allowed) ids.push(r.id); else skipped++;
    }
    try { if (ids.length) await member.roles.add(ids, t('restore.audit', { user: cleanLog(actor?.user?.tag ?? actor?.id ?? '?', 40) })); } catch (err) {
      return { ok: false, detail: t('result.error', { error: cleanLog(err.message, 200) }) };
    }
    restored += ids.length;
    delete recs[userId];
    store.save();
  }
  if (!rec && !released) return { ok: false, detail: t('restore.nothing') };
  await modlog(guild, {
    kind: 'antinuke', case: false, title: t('restore.title'), color: COLORS.ok, user: member.user, moderator: actor?.user ?? actor ?? t('moderator'),
    fields: [[t('restore.roles'), t('restore.count', { count: restored, skipped }), false]],
  });
  return { ok: true, detail: t('restore.done', { count: restored, skipped }), restored, skipped };
}

/** Knopf „antinuke:restore:<guildId>:<userId>“ – auch aus der DM an den Eigentümer. */
async function onButton(i, rest) {
  const lang = i18n.userLang(i);
  const [op, guildId, userId] = rest;
  if (op !== 'restore' || !SNOWFLAKE.test(guildId ?? '') || !SNOWFLAKE.test(userId ?? '')) return fail(i, label(lang, 'restore.invalid'));
  const guild = i.client.guilds.cache.get(guildId);
  if (!guild) return fail(i, label(lang, 'restore.guildGone'));
  const cfg = cfgOf(guildId);
  if (i.user.id !== guild.ownerId && !cfg.whitelist.includes(i.user.id)) return fail(i, label(lang, 'restore.notAllowed'));
  const actor = await guild.members.fetch(i.user.id).catch(() => null);
  if (!actor) return fail(i, label(lang, 'restore.notAllowed'));
  await i.deferReply({ flags: MessageFlags.Ephemeral });
  const r = await restore(guild, userId, actor, lang);
  if (r.ok) await i.message?.edit({ components: [] }).catch(() => {});
  return r.ok ? ok(i, r.detail) : fail(i, r.detail);
}

// ---------- Einstellungen (Slash-Befehl + Dashboard) ----------
const BOT_ADD_RANK = { off: 0, alert: 1, kick: 2 };
const sameSet = (a = [], b = []) => a.length === b.length && a.every((x) => b.includes(x));

/** Schwächt die Änderung den Schutz ab? (ausschalten, Grenze hoch, Zeitfenster kürzer, Bot-Schutz runter) */
function weakens(before, after) {
  if (before.enabled && !after.enabled) return true;
  if (windowSec(after) < windowSec(before)) return true;
  if (LIMIT_KEYS.some((k) => limitOf(after, k) > limitOf(before, k))) return true;
  return (BOT_ADD_RANK[after.botAdd] ?? 1) < (BOT_ADD_RANK[before.botAdd] ?? 1);
}

/** Form prüfen. Fehlertext oder null. */
function validate(cfg, lang = i18n.DEFAULT_LANG) {
  const t = (k, v) => label(lang, k, v);
  if (!ACTIONS.includes(cfg.action)) return t('cmd.invalid');
  if (!BOT_ADD.includes(cfg.botAdd)) return t('cmd.invalid');
  if (!Number.isInteger(cfg.windowSec) || cfg.windowSec < WINDOW_MIN || cfg.windowSec > WINDOW_MAX) return t('cmd.invalidWindow', { min: WINDOW_MIN, max: WINDOW_MAX });
  for (const k of LIMIT_KEYS) {
    const n = cfg.limits?.[k];
    if (!Number.isInteger(n) || n < LIMIT_MIN || n > LIMIT_MAX) return t('cmd.invalidLimit', { min: LIMIT_MIN, max: LIMIT_MAX });
  }
  if (!Array.isArray(cfg.whitelist) || cfg.whitelist.length > MAX_WHITELIST || cfg.whitelist.some((x) => !SNOWFLAKE.test(String(x)))) return t('cmd.whitelistFull', { max: MAX_WHITELIST });
  if (cfg.alertChannelId != null && !SNOWFLAKE.test(String(cfg.alertChannelId))) return t('cmd.invalid');
  return null;
}

/**
 * Darf `actor` die Einstellung von `before` auf `after` ändern? Fehlertext oder null.
 * actor = null → Bot-Besitzer (Dashboard-Schlüssel). Whitelist: nur der Eigentümer. Abschwächen: Eigentümer oder Whitelist.
 * Aktion/Bot-Kick: eigenes Discord-Recht nötig. Alarm-Kanal: „Audit-Log ansehen“ (wie /setup log); Kanalrechte prüft der Aufrufer.
 */
function settingsProblem(actor, guild, before, after, lang = i18n.DEFAULT_LANG) {
  const t = (k, v) => label(lang, k, v);
  const shape = validate(after, lang);
  if (shape) return shape;
  const owner = !actor || actor.id === guild.ownerId;
  if (!sameSet(before.whitelist, after.whitelist) && !owner) return t('cmd.ownerOnly');
  if (!owner && !before.whitelist.includes(actor.id) && weakens(before, after)) return t('cmd.trustedOnly');
  if (owner) return null;
  const perm = (flag) => actor.permissions?.has(F[flag]);
  if (after.enabled && (!before.enabled || after.action !== before.action) && !perm(ACTION_PERMISSION[after.action])) {
    return t('cmd.needPerm', { action: t(`actions.${after.action}`), perm: require('../lib/permissions').permName(ACTION_PERMISSION[after.action], lang) });
  }
  if (after.botAdd === 'kick' && before.botAdd !== 'kick' && !perm('KickMembers')) {
    return t('cmd.needPerm', { action: t('botAdd.kick'), perm: require('../lib/permissions').permName('KickMembers', lang) });
  }
  if (after.alertChannelId && after.alertChannelId !== before.alertChannelId && !perm('ViewAuditLog')) {
    return t('cmd.needPerm', { action: t('cmd.alertChannelAction'), perm: require('../lib/permissions').permName('ViewAuditLog', lang) });
  }
  return null;
}

/** Fehlende Bot-Rechte für Anti-Nuke (Namen aus PermissionFlagsBits). */
function missingBotPerms(guild, cfg = cfgOf(guild.id)) {
  const me = guild.members.me;
  const need = ['ViewAuditLog', 'ManageWebhooks'];
  need.push(cfg.action === 'ban' ? 'BanMembers' : cfg.action === 'kick' ? 'KickMembers' : 'ManageRoles');
  if (cfg.botAdd === 'kick') need.push('KickMembers');
  return [...new Set(need)].filter((p) => !me?.permissions.has(F[p]));
}

module.exports = {
  name: 'antinuke',
  settings: { antinuke: 'antinuke' },
  components: { antinuke: null },   // Rollen zurückgeben geht immer (auch aus der DM, auch wenn das Modul aus ist)
  buttons: { antinuke: onButton },
  events: { [Events.GuildAuditLogEntryCreate]: onEntry },
  onEntry, restore, track, isExempt, act, settingsProblem, validate, weakens, missingBotPerms, limitOf,
  TYPES, LIMIT_KEYS, ACTIONS, BOT_ADD, ACTION_PERMISSION, LIMIT_MIN, LIMIT_MAX, WINDOW_MIN, WINDOW_MAX, MAX_WHITELIST, AREA,
  _reset: () => tracker.clear(),
};
