// Schutz vor Beitrittswellen (Raids): Kommen in kurzer Zeit sehr viele neue Mitglieder, schaltet der Bot in einen
// Schutzmodus – die Welle und alle weiteren Neuen werden gekickt bzw. stummgeschaltet, auf Wunsch wird der ganze Server
// gesperrt (Lockdown). Der Schutzmodus endet nach `minutes` von selbst.
// Lockdown: in allen öffentlichen Textkanälen darf @everyone nicht mehr schreiben; die vorherigen Freigaben werden
// gemerkt (store.guild().lockdown.prev) und beim Entsperren genau so wiederhergestellt.
const { ChannelType, PermissionFlagsBits: P } = require('discord.js');
const store = require('../lib/store');
const { modlog } = require('../lib/log');
const { COLORS, errInfo, cleanLog } = require('../lib/util');
const i18n = require('../lib/i18n');
const guildprefs = require('../lib/guildprefs');

const LOCK_PERMS = ['SendMessages', 'SendMessagesInThreads', 'CreatePublicThreads', 'AddReactions'];
const waves = new Map();        // guildId → [{ id, at }]
const raidUntil = new Map();    // guildId → Zeitpunkt
const lockBusy = new Set();

const inRaid = (guildId, now = Date.now()) => (raidUntil.get(guildId) ?? 0) > now;

/** Kanäle, die der Lockdown betrifft: Text/Ankündigung, für @everyone sichtbar und beschreibbar. */
function lockable(guild) {
  const everyone = guild.roles.everyone;
  return [...guild.channels.cache.values()].filter((c) => [ChannelType.GuildText, ChannelType.GuildAnnouncement, ChannelType.GuildForum].includes(c.type)
    && c.permissionsFor(everyone)?.has([P.ViewChannel, P.SendMessages])
    && c.permissionsFor(guild.members.me)?.has([P.ViewChannel, P.ManageChannels, P.ManageRoles]));
}

/** Server sperren. @returns Anzahl gesperrter Kanäle */
async function lock(guild, reason, auto = false) {
  const cfg = store.guild(guild.id);
  if (lockBusy.has(guild.id)) return 0;
  lockBusy.add(guild.id);
  try {
    cfg.lockdown ??= { active: false, auto: false, prev: {}, since: null };
    const everyoneId = guild.roles.everyone.id;
    const auditReason = i18n.t(i18n.guildLang(guild), 'protection.antiraid.lockAudit', { reason });
    let n = 0;
    for (const ch of lockable(guild)) {
      const ow = ch.permissionOverwrites.cache.get(everyoneId);
      // vorherigen Zustand je Recht merken: true (erlaubt), false (verboten), null (neutral)
      cfg.lockdown.prev[ch.id] = Object.fromEntries(LOCK_PERMS.map((p) => [p, ow?.allow.has(P[p]) ? true : ow?.deny.has(P[p]) ? false : null]));
      const ok = await ch.permissionOverwrites.edit(everyoneId, Object.fromEntries(LOCK_PERMS.map((p) => [p, false])), { reason: auditReason }).then(() => true).catch(() => false);
      if (ok) n++; else delete cfg.lockdown.prev[ch.id];
    }
    Object.assign(cfg.lockdown, { active: true, auto, since: Date.now() });
    store.save();
    return n;
  } finally {
    lockBusy.delete(guild.id);
  }
}

/** Sperre aufheben und alte Freigaben wiederherstellen. @returns Anzahl entsperrter Kanäle */
async function unlock(guild, reason) {
  const cfg = store.guild(guild.id);
  reason ??= i18n.t(i18n.guildLang(guild), 'protection.antiraid.unlockDefault');
  if (!cfg.lockdown?.active || lockBusy.has(guild.id)) return 0;
  lockBusy.add(guild.id);
  try {
    let n = 0;
    for (const [chId, prev] of Object.entries(cfg.lockdown.prev ?? {})) {
      const ch = guild.channels.cache.get(chId);
      if (ch) {
        const ok = await ch.permissionOverwrites.edit(guild.roles.everyone.id, Object.fromEntries(LOCK_PERMS.map((p) => [p, prev?.[p] ?? null])), { reason }).then(() => true).catch(() => false);
        if (ok) n++;
      }
    }
    cfg.lockdown = { active: false, auto: false, prev: {}, since: null };
    store.save();
    return n;
  } finally {
    lockBusy.delete(guild.id);
  }
}

async function punish(member, cfg, raidMinutes) {
  if (member.user.bot || member.id === member.guild.ownerId) return false;
  const me = member.guild.members.me;
  const t = i18n.T(i18n.guildLang(member.guild));
  if (cfg.action === 'kick' && member.kickable && me.permissions.has(P.KickMembers)) {
    await member.send(t('protection.antiraid.dm', { server: member.guild.name, minutes: raidMinutes })).catch(() => {});
    return member.kick(t('protection.antiraid.audit')).then(() => true).catch(() => false);
  }
  if (cfg.action === 'timeout' && member.moderatable && me.permissions.has(P.ModerateMembers)) {
    return member.timeout(raidMinutes * 60000, t('protection.antiraid.audit')).then(() => true).catch(() => false);
  }
  return false;
}

/** Bei jedem Beitritt aufrufen. @returns true, wenn das Mitglied entfernt/stummgeschaltet wurde (Begrüßung überspringen). */
async function onJoin(member) {
  const cfg = store.guild(member.guild.id).antiraid;
  if (!cfg?.enabled || member.user.bot) return false;
  if (!guildprefs.enabled(member.guild, 'protection')) return false;   // Modul „Schutz“ abgeschaltet (Lockdown selbst bleibt per /lockdown aufhebbar)
  const gid = member.guild.id;
  const now = Date.now();
  if (inRaid(gid, now)) return punish(member, cfg, cfg.minutes);

  const list = (waves.get(gid) ?? []).filter((j) => now - j.at < cfg.seconds * 1000);
  list.push({ id: member.id, at: now });
  waves.set(gid, list.slice(-200));
  if (list.length < cfg.joins) return false;

  // Welle erkannt → Schutzmodus
  raidUntil.set(gid, now + cfg.minutes * 60000);
  waves.delete(gid);
  let hit = 0;
  for (const j of list) {
    const m = member.guild.members.cache.get(j.id);
    if (m && await punish(m, cfg, cfg.minutes)) hit++;
  }
  const t = i18n.T(i18n.guildLang(member.guild));
  const locked = cfg.lockdown ? await lock(member.guild, t('protection.antiraid.lockReason'), true) : 0;
  const what = ['kick', 'timeout', 'none'].includes(cfg.action) ? t(`protection.antiraid.what.${cfg.action}`) : cfg.action;
  await modlog(member.guild, {
    title: t('protection.antiraid.title'), color: COLORS.danger, moderator: member.client.user,
    reason: t('protection.antiraid.reason', { count: list.length, seconds: cfg.seconds }),
    fields: [
      [t('modlog.f.newMembers'), `${what} (${hit})`],
      [t('modlog.f.protection'), t('protection.antiraid.minutes', { minutes: cfg.minutes })],
      [t('modlog.f.lockdown'), locked ? t('protection.antiraid.locked', { count: locked }) : t('protection.antiraid.no')],
    ],
  });
  if (cfg.alertRole) {
    const logCh = member.guild.channels.cache.get(store.guild(gid).logChannel);
    if (logCh?.isTextBased()) await logCh.send({ content: t('protection.antiraid.alert', { role: cfg.alertRole }), allowedMentions: { roles: [cfg.alertRole] } }).catch(() => {});
  }
  console.log(`[antiraid] ${cleanLog(member.guild.name)}: Welle (${list.length} in ${cfg.seconds}s), ${hit} × ${cfg.action}`);
  return list.some((j) => j.id === member.id) && hit > 0;
}

/** Schutzmodus beenden, wenn abgelaufen; automatischen Lockdown aufheben. */
async function tick(client) {
  const now = Date.now();
  for (const [gid, until] of raidUntil) {
    if (until > now) continue;
    raidUntil.delete(gid);
    const guild = client.guilds.cache.get(gid);
    const ld = guild && store.guild(gid).lockdown;
    if (guild && ld?.active && ld.auto) {
      const t = i18n.T(i18n.guildLang(guild));
      const n = await unlock(guild, t('protection.antiraid.ended')).catch((err) => { console.error('[antiraid]', errInfo(err)); return 0; });
      await modlog(guild, { title: t('protection.antiraid.endedTitle'), color: COLORS.ok, moderator: client.user, fields: [[t('modlog.f.unlocked'), t('protection.antiraid.channels', { count: n })]] });
    }
  }
}

function start(client) {
  // Nach einem Neustart: automatisch gesetzten Lockdown nicht ewig stehen lassen – in 5 Minuten aufheben.
  for (const g of client.guilds.cache.values()) {
    const ld = store.guild(g.id).lockdown;
    if (ld?.active && ld.auto) raidUntil.set(g.id, Date.now() + 5 * 60000);
  }
  setInterval(() => tick(client).catch(() => {}), 30000).unref?.();
}

module.exports = { onJoin, lock, unlock, lockable, inRaid, tick, start, LOCK_PERMS, _raidUntil: raidUntil };
