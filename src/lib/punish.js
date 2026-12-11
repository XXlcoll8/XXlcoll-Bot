// Gemeinsame Strafen für Honeypot und Automod.
const { PermissionFlagsBits } = require('discord.js');
const { permName } = require('./permissions');
const { formatDuration } = require('./util');
const i18n = require('./i18n');

const ACTIONS = ['softban', 'ban', 'kick', 'timeout', 'delete', 'quarantine'];
/** Fall-Arten der Strafen (cases.TYPES); „delete“ legt keinen eigenen Fall an. */
const CASE_ACTIONS = ['softban', 'ban', 'kick', 'timeout', 'quarantine'];


/** Bezeichnung einer Strafe in der Sprache lang (unbekannte Aktion → der Schlüssel selbst). */
function actionLabel(action, lang = i18n.DEFAULT_LANG) {
  return ACTIONS.includes(action) ? i18n.t(lang, `punish.label.${action}`) : String(action);
}

/** Alle Bezeichnungen als Objekt { softban: '…', … } in der Sprache lang (z. B. für das Dashboard). */
function actionLabels(lang = i18n.DEFAULT_LANG) {
  return Object.fromEntries(ACTIONS.map((a) => [a, actionLabel(a, lang)]));
}

/** Nur zur Kompatibilität (Dashboard): deutsche Bezeichnungen. Neu: actionLabel(action, lang) / actionLabels(lang). */
const ACTION_LABEL = actionLabels('de');

/**
 * Wer eine automatische Strafe einstellt oder einschaltet, braucht selbst das passende Discord-Recht (serverweit) –
 * sonst ließe sich mit „Server verwalten“ über den Bot bannen oder kicken, ohne es selbst zu dürfen.
 */
const ACTION_PERMISSION = { ban: 'BanMembers', softban: 'BanMembers', kick: 'KickMembers', timeout: 'ModerateMembers', quarantine: 'ManageRoles' };

/** Fehlertext, wenn dem Mitglied das Recht für diese Strafe fehlt, sonst null („delete“ braucht kein eigenes Recht). */
function actionProblem(member, action, lang = i18n.DEFAULT_LANG) {
  if (!Object.hasOwn(ACTION_PERMISSION, action)) return null;
  const flag = ACTION_PERMISSION[action];
  if (member?.permissions?.has(PermissionFlagsBits[flag])) return null;
  return i18n.t(lang, 'punish.needPerm', { action: actionLabel(action, lang).split(' (')[0], perm: permName(flag, lang) });
}

/**
 * Löscht die zwischengespeicherten Nachrichten eines Nutzers aus allen Kanälen (Standard: letzte Stunde).
 * `allow(kanal)` schränkt die Kanäle ein – für Befehle: nur dort, wo auch der Aufrufer löschen dürfte.
 */
async function purgeRecent(guild, userId, sinceMs = 3600000, allow = null) {
  const since = Date.now() - sinceMs;
  const me = guild.members.me;
  let deleted = 0;
  for (const ch of guild.channels.cache.values()) {
    if (!ch.isTextBased?.() || !ch.messages?.cache?.size) continue;
    if (allow && !allow(ch)) continue;
    const mine = ch.messages.cache.filter((m) => m.author?.id === userId && m.createdTimestamp >= since);
    if (!mine.size) continue;
    // Ohne Löschrecht gar nicht erst versuchen – jede abgelehnte Anfrage (403) zählt gegen den Bot.
    if (!ch.permissionsFor(me)?.has([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.ManageMessages])) continue;
    try {
      if (mine.size === 1) await mine.first().delete();
      else await ch.bulkDelete(mine, true);
      deleted += mine.size;
    } catch { /* fehlende Rechte in diesem Kanal */ }
  }
  return deleted;
}

/**
 * @param {GuildMember} member
 * @param {'softban'|'ban'|'kick'|'timeout'|'delete'|'quarantine'} action
 * @param {{reason:string, timeoutMs?:number, dm?:string|object, lang?:string, by?:any}} o  lang = Sprache von detail (Standard: Server-Sprache),
 *   by = Auslöser (für Quarantäne), dm = Text oder fertige Nachricht (Payload)
 * @returns {Promise<{ok:boolean, detail:string, case?:object|false}>} case → an modlog({ case }) weitergeben
 *   (Bann: vorab reservierte Fallnummer, die auch im Appeal-Knopf der DM steht; Fehlschlag: false = kein Fall)
 */
async function punish(member, action, o) {
  const { guild } = member;
  const lang = o.lang ?? i18n.guildLang(guild);
  const reason = (o.reason || 'XXlcoll-Bot').slice(0, 500);

  // Fall für die Strafe (lib/log.js legt ihn an). Bann: Nummer vorab reservieren, damit der Appeal-Knopf sie kennt.
  const caseSpec = CASE_ACTIONS.includes(action) ? { type: action } : undefined;
  let dm = o.dm ? (typeof o.dm === 'string' ? o.dm.slice(0, 1900) : o.dm) : null;
  if (action === 'ban' && member.bannable) {
    try {
      caseSpec.id = require('../features/cases').reserve(guild.id);
      if (typeof dm === 'string') dm = require('../features/appeals').banDm(guild, dm, caseSpec.id);
    } catch { /* Fälle/Appeals nicht verfügbar → ohne Nummer */ }
  }
  if (dm) await member.send(dm).catch(() => {});

  const r = await run(member, action, o, lang, reason);
  return { ...r, case: r.ok ? caseSpec : false };
}

async function run(member, action, o, lang, reason) {
  const { guild } = member;
  const t = i18n.T(lang);
  try {
    switch (action) {
      case 'softban':
        if (!member.bannable) return { ok: false, detail: t('punish.cantBan') };
        await guild.members.ban(member.id, { deleteMessageSeconds: 86400, reason });
        await guild.members.unban(member.id, t('punish.softbanAudit'));
        return { ok: true, detail: actionLabel('softban', lang) };
      case 'ban':
        if (!member.bannable) return { ok: false, detail: t('punish.cantBan') };
        await guild.members.ban(member.id, { deleteMessageSeconds: 86400, reason });
        return { ok: true, detail: actionLabel('ban', lang) };
      case 'kick': {
        if (!member.kickable) return { ok: false, detail: t('punish.cantKick') };
        const n = await purgeRecent(guild, member.id);
        await member.kick(reason);
        return { ok: true, detail: t('punish.kicked', { count: n }) };
      }
      case 'timeout': {
        if (!member.moderatable) return { ok: false, detail: t('punish.cantTimeout') };
        const ms = Math.min(o.timeoutMs ?? 3600000, 28 * 86400000);
        await member.timeout(ms, reason);
        const n = await purgeRecent(guild, member.id);
        return { ok: true, detail: t('punish.timedOut', { duration: formatDuration(ms, lang), count: n }) };
      }
      case 'quarantine': {
        // Rollen merken + entfernen, Quarantäne-Rolle geben (src/features/quarantine.js); erst innerhalb der Funktion laden (Kreis-Import).
        const r = await require('../features/quarantine').quarantine(member, reason, o.by ?? null, lang);
        if (!r.ok) return { ok: false, detail: r.detail };
        const n = await purgeRecent(guild, member.id);
        return { ok: true, detail: t('punish.quarantined', { count: n, roles: r.removed ?? 0 }) };
      }
      case 'delete':
      default: {
        const n = await purgeRecent(guild, member.id);
        return { ok: true, detail: t('punish.deleted', { count: n }) };
      }
    }
  } catch (err) {
    return { ok: false, detail: t('punish.error', { error: err.message }) };
  }
}

module.exports = { punish, purgeRecent, ACTION_LABEL, ACTION_PERMISSION, actionProblem, actionLabel, actionLabels };
