// Deal-Modus „self-select“: Kanäle + Rollen je Quelle anlegen (sync), ungenutzte entfernen (cleanup, nur auf Wunsch),
// Auswahl-Panel posten und die Auswahl der Mitglieder umsetzen (customId „dealpick:select|all|none|cleanup“).
// Einstellungen: deals.selfSelect (store.js), Quellen: lib/deals/sources.js, Posten: modules/dealfeed.js runSelfSelect.
// Sicherheit: Rollen entstehen ohne jedes Recht (permissions 0) und damit unter der Bot-Rolle; vergeben/genommen werden nur
// Rollen aus selfSelect.roles/allRoleId und nur nach rolepolicy.grantable. Gelöscht wird nie automatisch – nur über cleanup,
// das der Aufrufer (Befehl/Dashboard) erst nach Bestätigung und eigener Prüfung „Kanäle verwalten“ + „Rollen verwalten“ startet.
const {
  ChannelType, PermissionFlagsBits: P, ActionRowBuilder, ButtonBuilder, ButtonStyle, StringSelectMenuBuilder, MessageFlags,
} = require('discord.js');
const store = require('../lib/store');
const i18n = require('../lib/i18n');
const guildprefs = require('../lib/guildprefs');
const rolepolicy = require('../lib/rolepolicy');
const sources = require('../lib/deals/sources');
const { COLORS, embed, errInfo, cleanLog } = require('../lib/util');

const EVERYONE_DENY = [P.ViewChannel, P.SendMessages, P.SendMessagesInThreads, P.CreatePublicThreads, P.CreatePrivateThreads];
const READER_ALLOW = [P.ViewChannel, P.ReadMessageHistory];
const BOT_ALLOW = [P.ViewChannel, P.SendMessages, P.EmbedLinks, P.AttachFiles, P.ReadMessageHistory, P.ManageMessages];
const MAX_PROBLEMS = 5;

/** Fehler mit Übersetzungs-Schlüssel unter deals.self.err.* */
class PickError extends Error {
  constructor(code, vars = {}) { super(code); this.code = code; this.vars = vars; }
}
const errText = (err, lang) => (err instanceof PickError ? i18n.t(lang, `deals.self.err.${err.code}`, err.vars) : err.message);

const cfgOf = (guild) => store.guild(guild.id).deals;
const ssOf = (guild) => cfgOf(guild).selfSelect;
const has = (obj, k) => Boolean(obj) && Object.hasOwn(obj, k) && Boolean(obj[k]);
const roleIn = (guild, id) => (id ? guild.roles.cache.get(id) ?? null : null);
const channelIn = (guild, id) => (id ? guild.channels.cache.get(id) ?? null : null);

/** Fehlt dem Bot „Kanäle verwalten“ oder „Rollen verwalten“? → PickError */
function requireBotManage(guild) {
  const me = guild.members.me;
  if (!me?.permissions.has(P.ManageChannels)) throw new PickError('botManageChannels');
  if (!me.permissions.has(P.ManageRoles)) throw new PickError('botManageRoles');
}

/** Darf dieses Mitglied Kanäle/Rollen anlegen bzw. löschen lassen? null = ja, sonst Text. Eigentümer darf alles. */
function actorProblem(member, lang = i18n.DEFAULT_LANG) {
  if (!member) return null;   // Besitzer-Schlüssel
  if (member.id === member.guild?.ownerId) return null;
  if (!member.permissions.has(P.ManageChannels) || !member.permissions.has(P.ManageRoles)) return i18n.t(lang, 'deals.self.err.actorManage');
  return null;
}

const categoryName = (guild) => ssOf(guild).categoryName?.trim() || i18n.t(i18n.guildLang(guild), 'deals.self.categoryDefault');
const roleName = (key, lang) => i18n.t(lang, 'deals.self.roleName', { source: sources.label(key, lang) }).slice(0, 100);

const busy = new Set();

/**
 * Kategorie, Rollen und Kanäle für alle gewählten Quellen anlegen bzw. wiederverwenden (über gespeicherte Kennungen).
 * Legt nur Fehlendes an, löscht nie. Fehlt bei einem vorhandenen Kanal die Freigabe einer Quellen-/Alle-Rolle, kommt sie dazu.
 * @returns {{ category: 'created'|'reused', createdRoles: string[], createdChannels: string[], fixed: number, problems: {code, vars}[] }}
 */
async function sync(guild) {
  requireBotManage(guild);
  const ss = ssOf(guild);
  const keys = ss.sources.filter(sources.isSource);
  if (!keys.length) throw new PickError('noSources');
  if (busy.has(guild.id)) throw new PickError('busy');
  busy.add(guild.id);
  const lang = i18n.guildLang(guild);
  const reason = i18n.t(lang, 'deals.self.auditSync');
  const me = guild.members.me;
  const report = { category: 'reused', createdRoles: [], createdChannels: [], fixed: 0, problems: [] };
  const problem = (code, vars = {}) => { report.problems.push({ code, vars }); return report.problems.length >= MAX_PROBLEMS; };
  try {
    // 1. Rollen (ohne Rechte, nicht erwähnbar, nicht abgesetzt – neue Rollen landen ganz unten, also unter dem Bot)
    const ensureRole = async (id, name) => {
      const existing = roleIn(guild, id);
      if (existing) {
        if (rolepolicy.isDangerous(existing) || !existing.editable || existing.managed) problem('roleUnusable', { role: existing.name });
        return { role: existing, created: false };
      }
      const role = await guild.roles.create({ name, permissions: [], mentionable: false, hoist: false, reason });
      return { role, created: true };
    };
    for (const key of keys) {
      try {
        const { role, created } = await ensureRole(has(ss.roles, key) ? ss.roles[key] : null, roleName(key, lang));
        ss.roles[key] = role.id;
        if (created) { report.createdRoles.push(key); store.save(); }
      } catch (err) { if (problem('createRole', { name: sources.label(key, lang), error: err.message })) return report; }
    }
    let allRole = null;
    if (ss.allRole) {
      try {
        const { role, created } = await ensureRole(ss.allRoleId, i18n.t(lang, 'deals.self.allRoleName'));
        ss.allRoleId = role.id;
        allRole = role;
        if (created) { report.createdRoles.push('*'); store.save(); }
      } catch (err) { if (problem('createRole', { name: i18n.t(lang, 'deals.self.allRoleName'), error: err.message })) return report; }
    }

    // 2. Kategorie
    const botAllow = BOT_ALLOW.filter((p) => me.permissions.has(p));   // Discord lässt nur Rechte vergeben, die der Bot selbst hat
    let cat = channelIn(guild, ss.categoryId);
    if (cat && cat.type !== ChannelType.GuildCategory) cat = null;
    const wantName = categoryName(guild).slice(0, 100);
    try {
      if (!cat) {
        cat = await guild.channels.create({
          name: wantName, type: ChannelType.GuildCategory, reason,
          permissionOverwrites: [{ id: guild.id, deny: [P.ViewChannel] }, { id: me.id, allow: botAllow }],
        });
        ss.categoryId = cat.id;
        report.category = 'created';
        store.save();
      } else if (cat.name !== wantName && typeof cat.setName === 'function') {
        await cat.setName(wantName, reason).catch(() => {});
      }
    } catch (err) { problem('createCategory', { error: err.message }); return report; }

    // 3. Kanäle je Quelle
    for (const key of keys) {
      const role = roleIn(guild, has(ss.roles, key) ? ss.roles[key] : null);
      const readers = [role, allRole].filter((r) => r && !rolepolicy.isDangerous(r));
      const existing = has(ss.channels, key) ? channelIn(guild, ss.channels[key]) : null;
      try {
        if (existing) {
          for (const r of readers) {
            if (existing.permissionOverwrites?.cache?.has(r.id)) continue;
            await existing.permissionOverwrites.edit(r.id, { ViewChannel: true, ReadMessageHistory: true }, { reason });
            report.fixed++;
          }
          continue;
        }
        const ch = await guild.channels.create({
          name: sources.channelName(key), type: ChannelType.GuildText, parent: cat.id, reason,
          topic: i18n.t(lang, 'deals.self.topic', { source: sources.label(key, lang) }).slice(0, 1024),
          permissionOverwrites: [
            { id: guild.id, deny: EVERYONE_DENY },
            ...readers.map((r) => ({ id: r.id, allow: READER_ALLOW })),
            { id: me.id, allow: botAllow },
          ],
        });
        ss.channels[key] = ch.id;
        report.createdChannels.push(key);
        store.save();
      } catch (err) { if (problem('createChannel', { name: sources.channelName(key), error: err.message })) return report; }
    }
    return report;
  } finally {
    busy.delete(guild.id);
    store.save();
    await refreshPanel(guild).catch(() => {});
  }
}

/** Text zum Ergebnis von sync() in lang. */
function syncText(report, lang) {
  const t = i18n.T(lang);
  const lines = [t('deals.self.synced', { channels: report.createdChannels.length, roles: report.createdRoles.length, fixed: report.fixed })];
  if (report.category === 'created') lines.push(t('deals.self.categoryCreated'));
  for (const p of report.problems) lines.push(`⚠️ ${t(`deals.self.err.${p.code}`, p.vars)}`);
  return lines.join('\n');
}

/** Was würde cleanup() entfernen? Nur gespeicherte Kennungen von Quellen, die nicht mehr gewählt sind. */
function cleanupPlan(guild) {
  const ss = ssOf(guild);
  const keep = new Set(ss.sources);
  const channels = Object.keys(ss.channels).filter((k) => !keep.has(k) && ss.channels[k]).map((k) => ({ key: k, id: ss.channels[k], exists: Boolean(channelIn(guild, ss.channels[k])) }));
  const roles = Object.keys(ss.roles).filter((k) => !keep.has(k) && ss.roles[k]).map((k) => ({ key: k, id: ss.roles[k], exists: Boolean(roleIn(guild, ss.roles[k])) }));
  if (!ss.allRole && ss.allRoleId) roles.push({ key: '*', id: ss.allRoleId, exists: Boolean(roleIn(guild, ss.allRoleId)) });
  return { channels, roles, empty: !channels.length && !roles.length };
}

/**
 * Ungenutzte Kanäle/Rollen löschen. Der Aufrufer hat bestätigt und actorProblem() geprüft.
 * Gelöscht werden nur Einträge aus cleanupPlan(); Rollen nur, wenn der Bot sie bearbeiten kann und sie keiner Integration gehören.
 */
async function cleanup(guild) {
  requireBotManage(guild);
  const ss = ssOf(guild);
  const plan = cleanupPlan(guild);
  const reason = i18n.t(i18n.guildLang(guild), 'deals.self.auditCleanup');
  const out = { channels: 0, roles: 0, failed: 0 };
  for (const c of plan.channels) {
    const ch = channelIn(guild, c.id);
    if (ch) {
      try { await ch.delete(reason); out.channels++; } catch (err) { out.failed++; console.warn(`[dealpick] ${cleanLog(guild.name)}: Kanal löschen:`, errInfo(err)); continue; }
    }
    delete ss.channels[c.key];
  }
  for (const r of plan.roles) {
    const role = roleIn(guild, r.id);
    if (role) {
      if (!role.editable || role.managed) { out.failed++; continue; }
      try { await role.delete(reason); out.roles++; } catch (err) { out.failed++; console.warn(`[dealpick] ${cleanLog(guild.name)}: Rolle löschen:`, errInfo(err)); continue; }
    }
    if (r.key === '*') ss.allRoleId = null; else delete ss.roles[r.key];
  }
  store.save();
  await refreshPanel(guild).catch(() => {});
  return out;
}

// ---------- Auswahl-Panel ----------
/** Quellen, die im Panel stehen: gewählt und mit vorhandener Rolle. */
function pickable(guild) {
  const ss = ssOf(guild);
  return ss.sources.filter((k) => sources.isSource(k) && has(ss.roles, k) && roleIn(guild, ss.roles[k]));
}

/** Panel-Nachricht in der Server-Sprache; null, wenn es noch keine Rollen gibt. */
function panelPayload(guild) {
  const lang = i18n.guildLang(guild);
  const t = i18n.T(lang);
  const ss = ssOf(guild);
  const keys = pickable(guild);
  if (!keys.length) return null;
  const lines = keys.map((k) => `${sources.emoji(k)} **${sources.label(k, lang)}**${has(ss.channels, k) ? ` → <#${ss.channels[k]}>` : ''}`);
  const e = guildprefs.postEmbed(guild, COLORS.brand).setTitle(t('deals.self.panel.title'))
    .setDescription(`${t('deals.self.panel.text')}\n\n${lines.join('\n')}`.slice(0, 4000));
  guildprefs.applyFooter(e, guild);
  const menu = new StringSelectMenuBuilder().setCustomId('dealpick:select').setPlaceholder(t('deals.self.panel.placeholder'))
    .setMinValues(0).setMaxValues(keys.length)
    .addOptions(keys.map((k) => ({ label: sources.label(k, lang).slice(0, 100), value: k, emoji: { name: sources.emoji(k) } })));
  const buttons = new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId('dealpick:all').setStyle(ButtonStyle.Success).setLabel(t('deals.self.panel.all')),
    new ButtonBuilder().setCustomId('dealpick:none').setStyle(ButtonStyle.Secondary).setLabel(t('deals.self.panel.none')),
  );
  return { embeds: [e], components: [new ActionRowBuilder().addComponents(menu), buttons], allowedMentions: { parse: [] } };
}

/** Panel in channel posten oder (gleicher Kanal) die bestehende Nachricht aktualisieren. Prüfungen des Aufrufers vorher. */
async function postPanel(guild, channel) {
  const payload = panelPayload(guild);
  if (!payload) throw new PickError('noRoles');
  const ss = ssOf(guild);
  const old = { ...ss.panel };
  const me = guild.members.me;
  if (old.messageId && old.channelId === channel.id) {
    const msg = await channel.messages?.fetch(old.messageId).catch(() => null);
    if (msg && msg.author?.id === me.id) { await msg.edit(payload); return { updated: true, messageId: msg.id }; }
  }
  const msg = await channel.send(payload);
  ss.panel = { channelId: channel.id, messageId: msg.id };
  store.save();
  // Altes Panel in einem anderen Kanal aufräumen (nur eigene Nachricht)
  if (old.messageId && old.channelId) {
    const oldCh = channelIn(guild, old.channelId);
    const oldMsg = oldCh?.messages ? await oldCh.messages.fetch(old.messageId).catch(() => null) : null;
    if (oldMsg && oldMsg.id !== msg.id && oldMsg.author?.id === me.id) await oldMsg.delete().catch(() => {});
  }
  return { updated: false, messageId: msg.id };
}

/** Bestehendes Panel nach Änderungen still aktualisieren (ohne neue Nachricht). */
async function refreshPanel(guild) {
  const ss = ssOf(guild);
  if (!ss.panel?.messageId) return false;
  const ch = channelIn(guild, ss.panel.channelId);
  const msg = ch?.messages ? await ch.messages.fetch(ss.panel.messageId).catch(() => null) : null;
  if (!msg || msg.author?.id !== guild.members.me?.id) return false;
  const payload = panelPayload(guild);
  if (!payload) return false;
  await msg.edit(payload);
  return true;
}

/**
 * Auswahl eines Mitglieds umsetzen. mode: 'select' (genau diese Quellen), 'all', 'none'.
 * Nur Rollen aus selfSelect.roles/allRoleId, jede nur nach rolepolicy.grantable.
 * @returns {{ added: string[], removed: string[], skipped: string[], visible: string[] }} Rollen-/Kanal-Kennungen
 */
async function applyPick(member, mode, values = []) {
  const guild = member.guild;
  const ss = ssOf(guild);
  const managed = new Map();   // roleId → Quelle ('*' = alle)
  for (const [k, id] of Object.entries(ss.roles)) if (id) managed.set(id, k);
  if (ss.allRoleId) managed.set(ss.allRoleId, '*');
  const current = pickable(guild);
  const allRole = ss.allRole ? roleIn(guild, ss.allRoleId) : null;

  const want = new Set();   // Rollen, die das Mitglied danach haben soll (nur aus managed)
  if (mode === 'all') {
    if (allRole && rolepolicy.grantable(allRole)) want.add(allRole.id);
    else for (const k of current) want.add(ss.roles[k]);
  } else if (mode === 'select') {
    for (const v of values) if (typeof v === 'string' && current.includes(v)) want.add(ss.roles[v]);
  }
  const keepOthers = mode === 'all' && want.has(allRole?.id);   // „Alle“ über die Alle-Rolle lässt Einzelrollen stehen
  const hasRole = (id) => member.roles.cache.has(id);
  const add = [], remove = [], skipped = [];
  for (const [id] of managed) {
    const role = roleIn(guild, id);
    if (!role) continue;
    const should = want.has(id) || (keepOthers && hasRole(id));
    if (should === hasRole(id)) continue;
    if (!rolepolicy.grantable(role)) { skipped.push(id); continue; }
    (should ? add : remove).push(role);
  }
  const reason = i18n.t(i18n.guildLang(guild), 'deals.self.auditPick');
  if (add.length) await member.roles.add(add, reason);
  if (remove.length) await member.roles.remove(remove, reason);
  const after = new Set([...member.roles.cache.keys()].filter((id) => !remove.some((r) => r.id === id)).concat(add.map((r) => r.id)));
  const seesAll = Boolean(allRole) && after.has(allRole.id);
  const visible = current.filter((k) => has(ss.channels, k) && (seesAll || after.has(ss.roles[k]))).map((k) => ss.channels[k]);
  return { added: add.map((r) => r.id), removed: remove.map((r) => r.id), skipped, visible };
}

// ---------- Knöpfe/Auswahlmenü ----------
const cooldown = new Map();   // `${guildId}:${userId}` → Zeitpunkt
const COOLDOWN_MS = 3000;

async function onComponent(i, rest) {
  const lang = i18n.userLang(i);
  const t = i18n.T(lang);
  const replyErr = (text) => (i.deferred || i.replied ? i.editReply({ content: `❌ ${text}`, embeds: [], components: [] }) : i.reply({ content: `❌ ${text}`, flags: MessageFlags.Ephemeral }));
  if (!i.guild || !i.member) return replyErr(t('deals.self.err.guildOnly'));
  const action = rest[0];

  if (action === 'cleanup') {
    // Bestätigungsknopf aus /dealfeed self-select cleanup (ephemer, nur der Aufrufer sieht ihn) – Rechte erneut prüfen
    if (!i.member.permissions.has(P.ManageGuild)) return replyErr(t('deals.self.err.actorManageGuild'));
    const problem = actorProblem(i.member, lang);
    if (problem) return replyErr(problem);
    try {
      await i.deferUpdate?.();
      const r = await cleanup(i.guild);
      const text = `✅ ${t('deals.self.cleaned', { channels: r.channels, roles: r.roles })}${r.failed ? `\n⚠️ ${t('deals.self.cleanFailed', { count: r.failed })}` : ''}`;
      return i.editReply({ content: text, embeds: [], components: [] });
    } catch (err) { return replyErr(errText(err, lang)); }
  }

  if (!['select', 'all', 'none'].includes(action)) return replyErr(t('deals.self.err.unknown'));
  if (cfgOf(i.guild).mode !== 'self-select') return replyErr(t('deals.self.err.inactive'));
  if (!i.guild.members.me?.permissions.has(P.ManageRoles)) return replyErr(t('deals.self.err.botManageRoles'));
  const ck = `${i.guild.id}:${i.user.id}`;
  const now = Date.now();
  if (now - (cooldown.get(ck) ?? 0) < COOLDOWN_MS) return replyErr(t('deals.self.err.slowDown'));
  cooldown.set(ck, now);
  if (cooldown.size > 5000) for (const [k, at] of cooldown) if (now - at > COOLDOWN_MS) cooldown.delete(k);

  await i.deferReply({ flags: MessageFlags.Ephemeral });
  try {
    const r = await applyPick(i.member, action, action === 'select' ? i.values ?? [] : []);
    const list = r.visible.length ? r.visible.map((id) => `<#${id}>`).join(', ') : t('deals.self.pickNone');
    let text = `✅ ${t('deals.self.picked', { list })}`;
    if (r.skipped.length) text += `\n⚠️ ${t('deals.self.pickSkipped', { count: r.skipped.length })}`;
    return i.editReply({ embeds: [embed(COLORS.ok).setDescription(text)] });
  } catch (err) {
    console.warn(`[dealpick] ${cleanLog(i.guild.name)}: Auswahl:`, errInfo(err));
    return replyErr(t('deals.self.err.pickFailed'));
  }
}

module.exports = {
  name: 'dealpick',
  components: { dealpick: 'deals' },
  buttons: { dealpick: onComponent },
  // Für /dealfeed, Dashboard und Tests
  PickError, errText, actorProblem, requireBotManage, sync, syncText, cleanupPlan, cleanup, panelPayload, postPanel, refreshPanel, applyPick, pickable,
  EVERYONE_DENY, READER_ALLOW, BOT_ALLOW, _cooldown: cooldown, _busy: busy,
};
