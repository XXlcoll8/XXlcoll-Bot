// Quarantäne: Mitglied isolieren – alle Rollen, die der Bot wegnehmen kann, werden gemerkt und entfernt, dazu kommt
// eine Quarantäne-Rolle ohne Rechte, die (fast) alle Kanäle nicht sieht. release() gibt die Rollen zurück.
// Genutzt von /quarantine, der Strafe „quarantine“ (lib/punish.js → Honeypot, Automod, Verwarnungs-Regeln) und Anti-Nuke.
const { Events, PermissionFlagsBits: F } = require('discord.js');
const store = require('../lib/store');
const i18n = require('../lib/i18n');
const guildprefs = require('../lib/guildprefs');
const { cleanLog, errInfo } = require('../lib/util');

const AREA = 'quarantined';          // { userId: { roles: [ids], at, by, reason } }
const MAX_SAVED_ROLES = 250;

const records = (guildId) => store.area(AREA, guildId);
const cfgOf = (guild) => store.guild(guild.id).quarantine;

/** Quarantäne-Rolle des Servers (nur wenn sie noch existiert), sonst null. */
function quarantineRole(guild) {
  const id = cfgOf(guild).roleId;
  return id ? guild.roles.cache.get(id) ?? null : null;
}

/** Rollen, die der Bot diesem Mitglied wegnehmen kann (ohne @everyone, verwaltete Rollen und `exceptId`). */
function removableRoles(member, exceptId = null) {
  return [...member.roles.cache.values()].filter((r) => r.id !== member.guild.id && !r.managed && r.editable && r.id !== exceptId);
}

/** Darf der Bot die Freigaben dieses Kanals ändern? (Threads haben keine eigenen Freigaben) */
function canEditOverwrites(ch, me) {
  if (!ch?.permissionOverwrites || ch.isThread?.()) return false;
  return Boolean(ch.permissionsFor?.(me)?.has([F.ViewChannel, F.ManageRoles]));
}

const byId = (by) => (by == null ? null : typeof by === 'string' ? by.slice(0, 40) : by.id ?? null);

/** Freigabe der Quarantäne-Rolle in einem Kanal setzen: Quarantäne-Kanal sichtbar, alles andere unsichtbar. */
async function isolateChannel(ch, role, cfg, reason) {
  if (ch.id === cfg.channelId) {
    await ch.permissionOverwrites.edit(role, { ViewChannel: true, SendMessages: true, ReadMessageHistory: true }, { reason });
  } else {
    await ch.permissionOverwrites.edit(role, { ViewChannel: false }, { reason });
  }
}

/** Freigabe für den Quarantäne-Kanal setzen, falls sie fehlt (z. B. nachdem er im Dashboard gewählt wurde). */
async function applyChannel(guild) {
  const cfg = cfgOf(guild);
  const role = quarantineRole(guild);
  const ch = cfg.channelId ? guild.channels.cache.get(cfg.channelId) : null;
  if (!role || !ch || !canEditOverwrites(ch, guild.members.me)) return false;
  if (ch.permissionOverwrites.cache?.get(role.id)?.allow?.has?.(F.ViewChannel)) return true;
  await isolateChannel(ch, role, cfg, i18n.t(i18n.guildLang(guild), 'securityCore.quarantine.audit.channel')).catch(() => {});
  return true;
}

/**
 * Quarantäne-Rolle holen oder anlegen (keine Rechte, in allen bearbeitbaren Kanälen/Kategorien „Kanal ansehen“ verweigert).
 * Wirft einen Fehler mit i18nKey, wenn es nicht geht.
 */
async function ensureRole(guild) {
  const existing = quarantineRole(guild);
  if (existing) { await applyChannel(guild); return existing; }
  const me = guild.members.me;
  const lang = i18n.guildLang(guild);
  const t = i18n.T(lang);
  if (!me?.permissions.has(F.ManageRoles)) {
    const err = new Error(t('securityCore.quarantine.err.botManageRoles'));
    err.i18nKey = 'securityCore.quarantine.err.botManageRoles';
    throw err;
  }
  const cfg = cfgOf(guild);
  const reason = t('securityCore.quarantine.audit.role');
  const role = await guild.roles.create({ name: t('securityCore.quarantine.roleName'), permissions: [], mentionable: false, hoist: false, reason });
  cfg.roleId = role.id;
  store.save();
  let done = 0;
  for (const ch of guild.channels.cache.values()) {
    if (!canEditOverwrites(ch, me)) continue;
    try { await isolateChannel(ch, role, cfg, reason); done++; } catch { /* Kanal nicht bearbeitbar */ }
  }
  console.log(`[quarantine] ${cleanLog(guild.name)}: Rolle angelegt, ${done} Kanäle gesperrt`);
  return role;
}

/**
 * Mitglied in Quarantäne setzen.
 * @param {import('discord.js').GuildMember} member
 * @param {string} reason Audit-Log-/Speicher-Grund
 * @param {import('discord.js').GuildMember|import('discord.js').User|string|null} by Auslöser (Mitglied, Nutzer oder Kürzel wie 'antinuke')
 * @returns {Promise<{ok:boolean, detail:string, removed?:number}>} detail in `lang` (Standard: Server-Sprache)
 */
async function quarantine(member, reason, by = null, lang = i18n.guildLang(member.guild)) {
  const { guild } = member;
  const t = i18n.T(lang);
  const me = guild.members.me;
  if (member.id === guild.ownerId || member.id === me?.id) return { ok: false, detail: t('securityCore.quarantine.err.target') };
  if (!me?.permissions.has(F.ManageRoles)) return { ok: false, detail: t('securityCore.quarantine.err.botManageRoles') };
  if (member.roles.highest.position >= me.roles.highest.position) return { ok: false, detail: t('securityCore.quarantine.err.hierarchy') };

  let role;
  try { role = await ensureRole(guild); } catch (err) {
    return { ok: false, detail: err.i18nKey ? t(err.i18nKey) : t('securityCore.quarantine.err.role', { error: cleanLog(err.message, 200) }) };
  }
  if (!role.editable) return { ok: false, detail: t('securityCore.quarantine.err.roleTooHigh') };

  const recs = records(guild.id);
  const prev = Object.hasOwn(recs, member.id) ? recs[member.id] : null;
  const remove = removableRoles(member, role.id);
  const removeIds = new Set(remove.map((r) => r.id));
  recs[member.id] = {
    roles: [...new Set([...(prev?.roles ?? []), ...removeIds])].slice(0, MAX_SAVED_ROLES),
    at: prev?.at ?? Date.now(),
    by: byId(by) ?? prev?.by ?? null,
    reason: String(reason ?? '').slice(0, 300),
  };
  store.save();

  // Verwaltete Rollen und Rollen über dem Bot bleiben (lassen sich nicht ändern), alles andere → nur Quarantäne-Rolle.
  const keep = [...member.roles.cache.values()].filter((r) => r.id !== guild.id && !removeIds.has(r.id)).map((r) => r.id);
  try {
    await member.roles.set([...new Set([...keep, role.id])], String(reason || t('securityCore.quarantine.audit.add')).slice(0, 500));
  } catch (err) {
    if (prev) recs[member.id] = prev; else delete recs[member.id];
    store.save();
    console.warn(`[quarantine] ${cleanLog(guild.name)}: ${errInfo(err)}`);
    return { ok: false, detail: t('securityCore.quarantine.err.failed', { error: cleanLog(err.message, 200) }) };
  }
  return { ok: true, detail: t('securityCore.quarantine.done', { count: remove.length }), removed: remove.length };
}

/**
 * Quarantäne aufheben. Gemerkte Rollen kommen zurück (wenn restoreOnRelease), soweit sie noch existieren, der Bot sie
 * vergeben kann und – wenn ein Mitglied auslöst – sie unter dessen höchster Rolle stehen (Eigentümer: alle).
 * @returns {Promise<{ok:boolean, detail:string, restored?:number, skipped?:number}>}
 */
async function release(member, by = null, lang = i18n.guildLang(member.guild)) {
  const { guild } = member;
  const t = i18n.T(lang);
  const cfg = cfgOf(guild);
  const recs = records(guild.id);
  const rec = Object.hasOwn(recs, member.id) ? recs[member.id] : null;
  const role = quarantineRole(guild);
  const hasRole = Boolean(role && member.roles.cache.has(role.id));
  if (!rec && !hasRole) return { ok: false, detail: t('securityCore.quarantine.err.notQuarantined') };
  if (!guild.members.me?.permissions.has(F.ManageRoles)) return { ok: false, detail: t('securityCore.quarantine.err.botManageRoles') };

  const actor = by?.roles?.highest ? by : null;   // nur ein Mitglied hat eine Rollen-Hierarchie
  const restore = [];
  let skipped = 0;
  if (rec && cfg.restoreOnRelease !== false) {
    for (const id of rec.roles ?? []) {
      const r = guild.roles.cache.get(id);
      const allowed = r && !r.managed && r.editable && r.id !== guild.id && r.id !== role?.id
        && (!actor || actor.id === guild.ownerId || r.position < actor.roles.highest.position);
      if (allowed) restore.push(r.id); else skipped++;
    }
  }
  const keep = [...member.roles.cache.values()].filter((r) => r.id !== guild.id && r.id !== role?.id).map((r) => r.id);
  try {
    await member.roles.set([...new Set([...keep, ...restore])], t('securityCore.quarantine.audit.release'));
  } catch (err) {
    return { ok: false, detail: t('securityCore.quarantine.err.failed', { error: cleanLog(err.message, 200) }) };
  }
  delete recs[member.id];
  store.save();
  return { ok: true, detail: t('securityCore.quarantine.released', { count: restore.length, skipped }), restored: restore.length, skipped };
}

/** Gespeicherte Quarantäne-Einträge: [{ userId, roles, at, by, reason }] (neueste zuerst). */
function list(guildId) {
  return Object.entries(records(guildId)).map(([userId, r]) => ({ userId, ...r })).sort((a, b) => (b.at ?? 0) - (a.at ?? 0));
}

const isQuarantined = (guildId, userId) => Object.hasOwn(records(guildId), userId);

/** Neuer Kanal: Quarantäne-Rolle dort gleich aussperren. */
async function onChannelCreate(ch) {
  const guild = ch.guild;
  if (!guild || !guildprefs.enabled(guild, 'protection')) return;
  const role = quarantineRole(guild);
  if (!role || !canEditOverwrites(ch, guild.members.me)) return;
  await isolateChannel(ch, role, cfgOf(guild), i18n.t(i18n.guildLang(guild), 'securityCore.quarantine.audit.channel')).catch(() => {});
}

module.exports = {
  name: 'quarantine',
  commands: { quarantine: 'protection' },
  events: { [Events.ChannelCreate]: onChannelCreate },
  quarantine, release, ensureRole, applyChannel, quarantineRole, removableRoles, list, isQuarantined, AREA,
};
