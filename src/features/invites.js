// Einladungs-Tracking: merkt sich die Nutzungszahlen aller Einladungen je Server und findet beim Beitritt die benutzte
// (Differenz der Nutzungen, Vanity-URL, sonst unbekannt). Gespeichert im Bereich 'invites':
//   { members: { userId: { by: inviterId|null, code: string|null, kind: 'invite'|'vanity'|'unknown', at, fake, left, leftAt? } } }
// Braucht „Server verwalten“ (Einladungen lesen) und Intent GuildInvites.
const { Events, PermissionFlagsBits: F } = require('discord.js');
const store = require('../lib/store');
const i18n = require('../lib/i18n');
const guildprefs = require('../lib/guildprefs');
const { embed, COLORS, botCanSend, errInfo, cleanLog, safeName, ts } = require('../lib/util');

const MAX_MEMBERS = 20000;                 // Obergrenze gespeicherter Beitritte je Server (älteste fliegen raus)
const DELETED_KEEP_MS = 15000;             // gelöschte Einladungen kurz merken (letzte Nutzung löscht sie bei maxUses)
const cache = new Map();                   // guildId → Map(code → { uses, inviterId, maxUses })
const vanity = new Map();                  // guildId → uses
const deleted = new Map();                 // guildId → [{ code, inviterId, uses, maxUses, at }]
const queues = new Map();                  // guildId → { tail: Promise, pending } – Beitritte nacheinander auswerten
const MAX_PENDING = 25;                    // bei Beitrittswellen nicht hunderte Einladungs-Abrufe stapeln

/** Daten-Bereich des Servers (PER_GUILD 'invites' → wird beim Verlassen nach 30 Tagen gelöscht). */
function data(guildId) {
  const a = store.area('invites', guildId);
  a.members ??= {};
  return a;
}
const settings = (guild) => store.guild(guild.id).invites;
const active = (guild) => guildprefs.enabled(guild, 'invites') && settings(guild)?.enabled !== false;
const canRead = (guild) => Boolean(guild.members.me?.permissions?.has?.(F.ManageGuild));

function toMap(invites) {
  const m = new Map();
  for (const inv of invites.values()) m.set(inv.code, { uses: inv.uses ?? 0, inviterId: inv.inviterId ?? inv.inviter?.id ?? null, maxUses: inv.maxUses ?? 0 });
  return m;
}

/** Einladungen eines Servers neu einlesen (braucht „Server verwalten“). */
async function refresh(guild) {
  if (!canRead(guild)) return false;
  try {
    const list = await guild.invites.fetch({ cache: false });
    cache.set(guild.id, toMap(list));
  } catch (err) {
    console.warn(`[invites] ${cleanLog(guild.name)}: Einladungen nicht lesbar (${errInfo(err)})`);
    return false;
  }
  if (guild.vanityURLCode && typeof guild.fetchVanityData === 'function') {
    try { vanity.set(guild.id, (await guild.fetchVanityData()).uses ?? 0); } catch { /* egal */ }
  }
  return true;
}

/**
 * Welche Einladung wurde benutzt? Rein: vorher/nachher-Maps (code → { uses, inviterId, maxUses }).
 * Ergebnis { kind: 'invite', code, inviterId } | { kind: 'vanity' } | { kind: 'unknown', ambiguous? }
 */
function detect(before, after, { vanityBefore = null, vanityAfter = null, recentlyDeleted = [] } = {}) {
  const hits = [];
  for (const [code, now] of after) {
    const old = before?.get(code);
    const was = old ? old.uses : 0;
    if (now.uses > was) hits.push({ code, inviterId: now.inviterId ?? old?.inviterId ?? null });
  }
  if (hits.length === 1) return { kind: 'invite', ...hits[0] };
  if (hits.length > 1) return { kind: 'unknown', ambiguous: true };
  if (vanityBefore !== null && vanityAfter !== null && vanityAfter > vanityBefore) return { kind: 'vanity' };
  // Einladung mit Nutzungsgrenze, die durch genau diesen Beitritt aufgebraucht und gelöscht wurde
  const used = recentlyDeleted.filter((d) => d.maxUses > 0 && d.uses + 1 >= d.maxUses);
  if (used.length === 1) return { kind: 'invite', code: used[0].code, inviterId: used[0].inviterId };
  return { kind: 'unknown' };
}

/** Ist das Konto jünger als `days` Tage? */
function isFake(user, days, now = Date.now()) {
  if (!days || days <= 0) return false;
  const created = user?.createdTimestamp ?? 0;
  return now - created < days * 86400000;
}

/** Beitritt speichern (rein bis auf store). */
function record(guildId, userId, found, fake, now = Date.now()) {
  const a = data(guildId);
  a.members[userId] = { by: found.inviterId ?? null, code: found.code ?? null, kind: found.kind, at: now, fake: Boolean(fake), left: false };
  const keys = Object.keys(a.members);
  if (keys.length > MAX_MEMBERS) {
    keys.sort((x, y) => (a.members[x].at ?? 0) - (a.members[y].at ?? 0));
    for (const k of keys.slice(0, keys.length - MAX_MEMBERS)) delete a.members[k];
  }
  store.save();
  return a.members[userId];
}

function markLeft(guildId, userId, now = Date.now()) {
  const m = data(guildId).members[userId];
  if (!m || m.left) return false;
  m.left = true;
  m.leftAt = now;
  store.save();
  return true;
}

/** Zahlen eines Einladenden: { joins, left, fake, total } (total = Beitritte ohne Gegangene und Fake-Konten). */
function stats(guildId, inviterId) {
  const out = { joins: 0, left: 0, fake: 0, total: 0 };
  for (const m of Object.values(data(guildId).members)) {
    if (m.by !== inviterId) continue;
    out.joins++;
    if (m.left) out.left++;
    if (m.fake) out.fake++;
    if (!m.left && !m.fake) out.total++;
  }
  return out;
}

/** Bestenliste: [{ inviterId, joins, left, fake, total }] nach total absteigend. */
function leaderboard(guildId, n = 10) {
  const by = new Map();
  for (const m of Object.values(data(guildId).members)) {
    if (!m.by) continue;
    if (!by.has(m.by)) by.set(m.by, { inviterId: m.by, joins: 0, left: 0, fake: 0, total: 0 });
    const s = by.get(m.by);
    s.joins++;
    if (m.left) s.left++;
    if (m.fake) s.fake++;
    if (!m.left && !m.fake) s.total++;
  }
  return [...by.values()].sort((a, b) => b.total - a.total || b.joins - a.joins).slice(0, n);
}

/** Wer hat dieses Mitglied eingeladen? Datensatz oder null. */
function whoInvited(guildId, userId) {
  return data(guildId).members[userId] ?? null;
}

// ---------- Ereignisse ----------

/** Beitritte eines Servers nacheinander auswerten (sonst sehen zwei gleichzeitige Abrufe dieselbe Differenz). */
function onJoin(member) {
  const guild = member.guild;
  if (member.user?.bot || !active(guild)) return Promise.resolve();
  const q = queues.get(guild.id) ?? { tail: Promise.resolve(), pending: 0 };
  queues.set(guild.id, q);
  const skipFetch = q.pending >= MAX_PENDING;
  q.pending++;
  const run = q.tail.then(() => handleJoin(member, skipFetch)).finally(() => {
    q.pending--;
    if (!q.pending) queues.delete(guild.id);
  });
  q.tail = run.catch(() => {});
  return run;
}

async function handleJoin(member, skipFetch = false) {
  const guild = member.guild;
  const before = cache.get(guild.id);
  const vBefore = vanity.has(guild.id) ? vanity.get(guild.id) : null;
  let found = { kind: 'unknown' };
  if (!skipFetch && await refresh(guild)) {
    const now = Date.now();
    const recent = (deleted.get(guild.id) ?? []).filter((d) => now - d.at < DELETED_KEEP_MS);
    deleted.set(guild.id, recent);
    found = before
      ? detect(before, cache.get(guild.id), { vanityBefore: vBefore, vanityAfter: vanity.has(guild.id) ? vanity.get(guild.id) : null, recentlyDeleted: recent })
      : { kind: 'unknown' };
    if (found.kind === 'invite' && recent.some((d) => d.code === found.code)) deleted.set(guild.id, recent.filter((d) => d.code !== found.code));
  }
  const cfg = settings(guild);
  const fake = isFake(member.user, Number(cfg.fakeDays) || 0);
  const rec = record(guild.id, member.id, found, fake);
  await postLog(guild, member, rec);
}

async function postLog(guild, member, rec) {
  const chId = settings(guild).logChannelId;
  if (!chId) return;
  const ch = guild.channels.cache.get(chId);
  if (!ch?.isTextBased?.() || !botCanSend(ch, { embeds: true })) return;
  const lang = i18n.guildLang(guild);
  const t = i18n.T(lang);
  const e = embed(rec.fake ? COLORS.warn : COLORS.ok).setTitle(t('sectools.invites.logTitle'))
    .setDescription(t('sectools.invites.logJoined', { user: `<@${member.id}>`, name: safeName(member.user?.username ?? member.id) }))
    .setTimestamp();
  if (rec.kind === 'invite' && rec.by) {
    const s = stats(guild.id, rec.by);
    e.addFields(
      { name: t('sectools.invites.invitedBy'), value: `<@${rec.by}>`, inline: true },
      { name: t('sectools.invites.code'), value: `\`${rec.code}\``, inline: true },
      { name: t('sectools.invites.inviterTotal'), value: t('sectools.invites.countsShort', s), inline: true },
    );
  } else if (rec.kind === 'invite') {
    e.addFields({ name: t('sectools.invites.invitedBy'), value: t('sectools.invites.unknownInviter', { code: rec.code ?? '?' }) });
  } else {
    e.addFields({ name: t('sectools.invites.invitedBy'), value: t(rec.kind === 'vanity' ? 'sectools.invites.vanity' : canRead(guild) ? 'sectools.invites.unknown' : 'sectools.invites.noPerm') });
  }
  if (member.user?.createdTimestamp) e.addFields({ name: t('sectools.invites.accountAge'), value: ts(member.user.createdTimestamp), inline: true });
  if (rec.fake) e.addFields({ name: t('sectools.invites.fakeTitle'), value: t('sectools.invites.fakeText', { days: settings(guild).fakeDays }), inline: true });
  const avatar = member.user?.displayAvatarURL?.({ size: 128 });
  if (avatar) e.setThumbnail(avatar);
  await ch.send({ embeds: [e], allowedMentions: { parse: [] } }).catch((err) => console.warn(`[invites] Log ${cleanLog(guild.name)}: ${errInfo(err)}`));
}

function onInviteCreate(invite) {
  const g = invite.guild;
  if (!g?.id) return;
  if (!cache.has(g.id)) cache.set(g.id, new Map());
  cache.get(g.id).set(invite.code, { uses: invite.uses ?? 0, inviterId: invite.inviterId ?? invite.inviter?.id ?? null, maxUses: invite.maxUses ?? 0 });
}

function onInviteDelete(invite) {
  const g = invite.guild;
  if (!g?.id) return;
  const old = cache.get(g.id)?.get(invite.code);
  cache.get(g.id)?.delete(invite.code);
  if (old) {
    const list = (deleted.get(g.id) ?? []).filter((d) => Date.now() - d.at < DELETED_KEEP_MS);
    list.push({ code: invite.code, ...old, at: Date.now() });
    deleted.set(g.id, list.slice(-20));
  }
}

// ---------- Befehl /invites ----------

async function command(i) {
  const lang = i18n.userLang(i);
  const t = i18n.T(lang);
  const sub = i.options.getSubcommand();
  const { reply } = require('../lib/util');
  const color = guildprefs.color(i.guild);
  const note = canRead(i.guild) ? '' : `\n-# ${t('sectools.invites.noPermNote')}`;
  if (sub === 'user') {
    const user = i.options.getUser('member') ?? i.user;
    const s = stats(i.guild.id, user.id);
    return reply(i, { embeds: [embed(color).setTitle(t('sectools.invites.userTitle', { name: safeName(user.username) }))
      .setDescription(t('sectools.invites.counts', s) + note)] });
  }
  if (sub === 'leaderboard') {
    const top = leaderboard(i.guild.id, 10);
    const lines = top.map((s, n) => `**${n + 1}.** <@${s.inviterId}> – ${t('sectools.invites.countsShort', s)}`);
    return reply(i, { embeds: [embed(color).setTitle(t('sectools.invites.boardTitle'))
      .setDescription((lines.join('\n') || t('sectools.invites.boardEmpty')) + note)] });
  }
  if (sub === 'who') {
    const user = i.options.getUser('member', true);
    const rec = whoInvited(i.guild.id, user.id);
    let text;
    if (!rec) text = t('sectools.invites.whoNone', { user: `<@${user.id}>` });
    else if (rec.kind === 'invite' && rec.by) text = t('sectools.invites.whoBy', { user: `<@${user.id}>`, inviter: `<@${rec.by}>`, code: rec.code, date: ts(rec.at) });
    else if (rec.kind === 'vanity') text = t('sectools.invites.whoVanity', { user: `<@${user.id}>`, date: ts(rec.at) });
    else text = t('sectools.invites.whoUnknown', { user: `<@${user.id}>`, date: ts(rec.at) });
    if (rec?.fake) text += `\n${t('sectools.invites.whoFake')}`;
    if (rec?.left) text += `\n${t('sectools.invites.whoLeft')}`;
    return reply(i, { embeds: [embed(color).setDescription(text)] });
  }
}

let started = false;
module.exports = {
  name: 'invites',
  commands: { invites: 'invites' },
  events: {
    [Events.GuildMemberAdd]: (member) => onJoin(member),
    [Events.GuildMemberRemove]: (member) => { if (member.guild && !member.user?.bot) markLeft(member.guild.id, member.id); },
    [Events.InviteCreate]: (invite) => onInviteCreate(invite),
    [Events.InviteDelete]: (invite) => onInviteDelete(invite),
    [Events.GuildCreate]: (guild) => { if (active(guild)) return refresh(guild); },
  },
  start(client) {
    if (started) return;
    started = true;
    // Nach dem Start alle Server nacheinander einlesen (sanft, 1 s Abstand)
    (async () => {
      for (const guild of client.guilds.cache.values()) {
        if (!active(guild) || !canRead(guild)) continue;
        await refresh(guild);
        await new Promise((r) => setTimeout(r, 1000));
      }
    })().catch((err) => console.error('[invites] Start:', errInfo(err)));
  },
  // für Befehl / Dashboard / Tests
  command, stats, leaderboard, whoInvited, detect, isFake, record, markLeft, refresh, onJoin, onInviteCreate, onInviteDelete,
  _cache: cache, _vanity: vanity,
};
