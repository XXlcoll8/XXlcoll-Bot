// Klebende Rollen: Wer den Server verlässt und wiederkommt, bekommt Quarantäne, laufenden Timeout und eingestellte Rollen
// zurück – damit niemand Strafen durch Verlassen + Wiederbeitreten loswird. Einstellung: stickyRoles (store.js).
// Gespeichert in Bereich 'stickyMembers': { userId: { roles: [ids], quarantine: bool, timeoutUntil: ms|null, at } }, 30 Tage.
const { Events, PermissionFlagsBits: F } = require('discord.js');
const store = require('../lib/store');
const i18n = require('../lib/i18n');
const guildprefs = require('../lib/guildprefs');
const rolepolicy = require('../lib/rolepolicy');
const { modlog } = require('../lib/log');
const { COLORS, ts, cleanLog, errInfo } = require('../lib/util');

const AREA = 'stickyMembers';
const TTL_MS = 30 * 86400000;
const MAX_TIMEOUT_MS = 28 * 86400000;
const MAX_ROLES = 100;
const MAX_ENTRIES = 5000;            // je Server; darüber fallen die ältesten weg

const entries = (guildId) => store.area(AREA, guildId);
const active = (guild) => store.guild(guild.id).stickyRoles?.enabled !== false && guildprefs.enabled(guild, 'protection');

/**
 * Was soll beim Verlassen gemerkt werden? null = nichts.
 * @param {import('discord.js').GuildMember} member
 * @param {object} cfg stickyRoles-Einstellung
 * @param {string|null} qRoleId Quarantäne-Rolle
 * @param {boolean} quarantined steht das Mitglied in der Quarantäne-Liste?
 */
function collect(member, cfg, qRoleId, quarantined = false, now = Date.now()) {
  const out = { roles: [], quarantine: false, timeoutUntil: null, at: now };
  if (cfg.punishments !== false) {
    out.quarantine = Boolean(quarantined || (qRoleId && member.roles.cache.has(qRoleId)));
    const until = member.communicationDisabledUntilTimestamp;
    if (until && until > now) out.timeoutUntil = until;
  }
  const fixed = new Set(Array.isArray(cfg.roles) ? cfg.roles : []);
  out.roles = [...member.roles.cache.values()]
    .filter((r) => r.id !== member.guild.id && !r.managed && r.id !== qRoleId && (cfg.all || fixed.has(r.id)))
    .map((r) => r.id).slice(0, MAX_ROLES);
  return out.roles.length || out.quarantine || out.timeoutUntil ? out : null;
}

/**
 * Was wird beim Wiederbeitritt vergeben? Normale Rollen nur, wenn rolepolicy.grantable (nie Verwaltungs-/Moderationsrollen),
 * die Quarantäne-Rolle immer (wenn der Bot sie vergeben kann). null = abgelaufen/nichts.
 */
function plan(entry, guild, qRoleId, now = Date.now()) {
  if (!entry || !(now - (entry.at ?? 0) <= TTL_MS)) return null;
  const roles = [];
  let skipped = 0;
  for (const id of entry.roles ?? []) {
    const r = guild.roles.cache.get(id);
    if (r && rolepolicy.grantable(r)) roles.push(r.id); else skipped++;
  }
  let quarantine = false;
  if (entry.quarantine && qRoleId) {
    const q = guild.roles.cache.get(qRoleId);
    if (q?.editable) { roles.push(q.id); quarantine = true; }
  }
  const timeoutMs = entry.timeoutUntil && entry.timeoutUntil - now >= 1000 ? Math.min(entry.timeoutUntil - now, MAX_TIMEOUT_MS) : 0;
  return { roles: [...new Set(roles)], quarantine, timeoutMs, skipped };
}

function prune(guildId, now = Date.now()) {
  const list = entries(guildId);
  let n = 0;
  for (const [uid, e] of Object.entries(list)) if (!(now - (e?.at ?? 0) <= TTL_MS)) { delete list[uid]; n++; }
  const ids = Object.keys(list);
  if (ids.length > MAX_ENTRIES) {
    ids.sort((a, b) => (list[a].at ?? 0) - (list[b].at ?? 0));
    for (const uid of ids.slice(0, ids.length - MAX_ENTRIES)) { delete list[uid]; n++; }
  }
  if (n) store.save();
  return n;
}

async function onLeave(member) {
  const guild = member.guild;
  if (!guild || member.user?.bot || !active(guild)) return;
  const cfg = store.guild(guild.id).stickyRoles;
  const q = require('./quarantine');
  const qRoleId = store.guild(guild.id).quarantine?.roleId ?? null;
  const entry = collect(member, cfg, qRoleId, q.isQuarantined(guild.id, member.id));
  const list = entries(guild.id);
  if (entry) list[member.id] = entry; else delete list[member.id];
  prune(guild.id);
  store.save();
}

async function onJoin(member) {
  const guild = member.guild;
  if (!guild || member.user?.bot || !active(guild)) return;
  const list = entries(guild.id);
  if (!Object.hasOwn(list, member.id)) return;
  const entry = list[member.id];
  delete list[member.id];
  store.save();
  const qRoleId = store.guild(guild.id).quarantine?.roleId ?? null;
  const p = plan(entry, guild, qRoleId);
  if (!p) return;
  const me = guild.members.me;
  const lang = i18n.guildLang(guild);
  const t = i18n.T(lang);
  let rolesOk = false, timeoutOk = false;
  if (p.roles.length && me?.permissions.has(F.ManageRoles)) {
    try { await member.roles.add(p.roles, t('securityCore.sticky.audit')); rolesOk = true; } catch (err) { console.warn(`[stickyroles] ${cleanLog(guild.name)}: ${errInfo(err)}`); }
  }
  if (p.timeoutMs && me?.permissions.has(F.ModerateMembers) && member.moderatable) {
    try { await member.timeout(p.timeoutMs, t('securityCore.sticky.audit')); timeoutOk = true; } catch (err) { console.warn(`[stickyroles] ${cleanLog(guild.name)}: ${errInfo(err)}`); }
  }
  // Nur Strafen (Quarantäne/Timeout) ins Mod-Log – normale klebende Rollen wären zu viel Rauschen.
  if (p.quarantine || p.timeoutMs) {
    const fields = [];
    if (p.quarantine) fields.push([t('securityCore.sticky.f.quarantine'), rolesOk ? t('securityCore.sticky.reapplied') : t('securityCore.sticky.failed'), true]);
    if (p.timeoutMs) fields.push([t('securityCore.sticky.f.timeout'), timeoutOk ? ts(Date.now() + p.timeoutMs) : t('securityCore.sticky.failed'), true]);
    if (rolesOk && p.roles.length) fields.push([t('securityCore.sticky.f.roles'), p.roles.map((r) => `<@&${r}>`).join(' ').slice(0, 1000), false]);
    await modlog(guild, { kind: 'protection', title: t('securityCore.sticky.title'), color: COLORS.warn, user: member.user, moderator: t('securityCore.sticky.moderator'), fields });
  }
}

function start(client) {
  setInterval(() => {
    for (const id of client.guilds.cache.keys()) { try { prune(id); } catch { /* egal */ } }
  }, 12 * 3600000).unref();
}

module.exports = {
  name: 'stickyroles',
  events: { [Events.GuildMemberRemove]: onLeave, [Events.GuildMemberAdd]: onJoin },
  start,
  collect, plan, prune, onLeave, onJoin, AREA, TTL_MS,
};
