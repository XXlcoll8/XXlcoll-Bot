// Zeitlich begrenzte Rollen: /temprole add gibt eine Rolle für eine Dauer, der Ticker (jede Minute) nimmt sie danach wieder weg.
// Daten: store.area('tempRoles', guildId) = { '<userId>:<roleId>': { userId, roleId, until, at, by, reason } } (max. 500 je Server).
// Sicherheit: nur Rollen, die der Auslöser selbst vergeben dürfte (rolepolicy.grantProblem – nie gefährliche Rollen);
// rolepolicy.grantable direkt vor jeder Vergabe und Wegnahme.
const { PermissionFlagsBits: P } = require('discord.js');
const store = require('../lib/store');
const i18n = require('../lib/i18n');
const rolepolicy = require('../lib/rolepolicy');
const { modlog } = require('../lib/log');
const { COLORS, errInfo, cleanLog, formatDuration } = require('../lib/util');

const MAX = 500;
const MIN_MS = 60000;
const MAX_MS = 365 * 86400000;

const key = (userId, roleId) => `${userId}:${roleId}`;
function list(guildId) { return store.area('tempRoles', guildId); }
function entries(guildId) { return Object.values(list(guildId)).filter((e) => e && e.userId && e.roleId); }

function botCanManageRoles(guild) { return Boolean(guild.members.me?.permissions.has(P.ManageRoles)); }

/**
 * Rolle auf Zeit vergeben. Gibt { error } (Text in lang) oder { entry, extended } zurück.
 * @param {{ guild, actor, member, role, ms, reason?, lang?, now? }} o actor = auslösendes Mitglied
 */
async function add({ guild, actor, member, role, ms, reason = null, lang = i18n.DEFAULT_LANG, now = Date.now() }) {
  const t = i18n.T(lang);
  if (!member) return { error: t('utility.notMember') };
  if (!Number.isFinite(ms) || ms < MIN_MS || ms > MAX_MS) return { error: t('utility.temprole.badDuration') };
  if (!botCanManageRoles(guild)) return { error: t('utility.botNeedsManageRoles') };
  const problem = rolepolicy.grantProblem(role, actor, lang);
  if (problem) return { error: problem };
  // Gegen Mitglieder über (oder gleich) der eigenen höchsten Rolle nichts tun – wie bei Moderationsaktionen.
  if (actor && actor.id !== guild.ownerId && member.id !== actor.id && member.roles.highest.position >= actor.roles.highest.position) {
    return { error: t('core.hierarchy.higher') };
  }
  const data = list(guild.id);
  const k = key(member.id, role.id);
  const existing = Object.hasOwn(data, k) ? data[k] : null;
  if (!existing && member.roles.cache.has(role.id)) return { error: t('utility.temprole.alreadyHas', { role: role.id }) };
  if (!existing && Object.keys(data).length >= MAX) return { error: t('utility.temprole.max', { max: MAX }) };
  if (!rolepolicy.grantable(role)) return { error: t('rolepolicy.cantGrant', { role: role.name }) };
  if (!member.roles.cache.has(role.id)) await member.roles.add(role, t('utility.temprole.auditAdd', { duration: formatDuration(ms, lang) }));
  const entry = { userId: member.id, roleId: role.id, until: now + ms, at: now, by: actor?.id ?? null, reason: reason ? String(reason).slice(0, 300) : null };
  data[k] = entry;
  store.save();
  const g = i18n.T(i18n.guildLang(guild));
  await modlog(guild, {
    title: g('utility.temprole.logAdded'), color: COLORS.info, user: member.user, moderator: actor?.user ?? null, reason: entry.reason,
    fields: [[g('utility.temprole.role'), `<@&${role.id}>`], [g('modlog.f.duration'), formatDuration(ms, i18n.guildLang(guild))]],
  }).catch(() => {});
  return { entry, extended: Boolean(existing) };
}

/** Vorzeitig wegnehmen. { error } oder { removed: true }. */
async function remove({ guild, actor, userId, member = null, role, lang = i18n.DEFAULT_LANG }) {
  const t = i18n.T(lang);
  const data = list(guild.id);
  const k = key(userId, role?.id);
  if (!role || !Object.hasOwn(data, k)) return { error: t('utility.temprole.notFound') };
  const problem = rolepolicy.grantProblem(role, actor, lang);
  if (problem) return { error: problem };
  if (member?.roles.cache.has(role.id)) {
    if (!botCanManageRoles(guild) || !rolepolicy.grantable(role)) return { error: t('rolepolicy.cantGrant', { role: role.name }) };
    await member.roles.remove(role, t('utility.temprole.auditRemove'));
  }
  delete data[k];
  store.save();
  const g = i18n.T(i18n.guildLang(guild));
  await modlog(guild, {
    title: g('utility.temprole.logRemoved'), color: COLORS.ok, user: member?.user ?? { id: userId, tag: userId }, moderator: actor?.user ?? null,
    fields: [[g('utility.temprole.role'), `<@&${role.id}>`]],
  }).catch(() => {});
  return { removed: true };
}

/** Abgelaufene Rollen eines Servers wegnehmen. Gibt die Zahl erledigter Einträge zurück. */
async function expire(guild, now = Date.now()) {
  const data = list(guild.id);
  let done = 0;
  for (const [k, e] of Object.entries(data)) {
    if (!e || !(e.until <= now)) continue;
    const role = guild.roles.cache.get(e.roleId);
    const g = i18n.T(i18n.guildLang(guild));
    if (!role) { delete data[k]; done++; continue; }
    if (!rolepolicy.grantable(role)) {
      // Rolle ist inzwischen gefährlich oder über dem Bot – nicht mehr anfassen, nur melden.
      delete data[k]; done++;
      await modlog(guild, {
        title: g('utility.temprole.logStuck'), color: COLORS.warn, user: { id: e.userId, tag: e.userId },
        fields: [[g('utility.temprole.role'), `<@&${role.id}>`]],
      }).catch(() => {});
      continue;
    }
    if (!botCanManageRoles(guild)) continue;   // später erneut versuchen
    let member = guild.members.cache.get(e.userId);
    if (!member) {
      try { member = await guild.members.fetch(e.userId); } catch (err) {
        if (err?.code === 10007 || err?.code === 10013) { delete data[k]; done++; }   // nicht mehr auf dem Server
        continue;
      }
    }
    try {
      if (member.roles.cache.has(role.id)) await member.roles.remove(role, g('utility.temprole.auditExpired'));
      delete data[k]; done++;
      await modlog(guild, {
        title: g('utility.temprole.logExpired'), color: COLORS.ok, user: member.user, moderator: guild.client?.user ?? null,
        fields: [[g('utility.temprole.role'), `<@&${role.id}>`], [g('modlog.f.duration'), formatDuration(Math.max(0, e.until - (e.at ?? e.until)), i18n.guildLang(guild))]],
      }).catch(() => {});
    } catch (err) {
      if (err?.code === 50013) continue;   // fehlende Rechte → nächste Minute erneut
      delete data[k]; done++;
      console.error(`[temprole] ${cleanLog(guild.name)} ${e.userId}/${e.roleId}:`, errInfo(err));
    }
  }
  if (done) store.save();
  return done;
}

let running = false;
async function tick(client, now = Date.now()) {
  if (running) return;
  running = true;
  try {
    for (const guild of client.guilds.cache.values()) {
      try { await expire(guild, now); } catch (err) { console.error(`[temprole] ${cleanLog(guild.name)}:`, errInfo(err)); }
    }
  } finally { running = false; }
}

module.exports = {
  name: 'temproles',
  commands: { temprole: 'utility' },
  // Ablauf läuft auch bei abgeschaltetem Modul weiter (vergebene Rollen sollen nicht hängen bleiben).
  start(client) {
    setTimeout(() => tick(client).catch(() => {}), 20000).unref?.();
    setInterval(() => tick(client).catch(() => {}), 60000).unref?.();
  },
  MAX, MIN_MS, MAX_MS, key, list, entries, add, remove, expire, tick,
};
