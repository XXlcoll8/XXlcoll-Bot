// Geburtstage: Mitglieder tragen ihren Geburtstag selbst ein (/birthday set). Ab birthdays.hour (Server-Zeitzone) postet der
// Bot einen Glückwunsch in birthdays.channelId (pingt nur das Geburtstagskind) und gibt birthdays.roleId für 24 Stunden.
// Daten: store.area('birthdays', guildId) = { userId: { d, m, y?, last?, lastAt?, role?: { id, until } } }
//   y nur, wenn der Nutzer sein Alter zeigen möchte; last = zuletzt gefeierter Tag ('YYYY-MM-DD'), role = vergebene Rolle.
// 29. Februar wird in Nicht-Schaltjahren am 28. Februar gefeiert. Ticker alle 10 Min.; nie doppelt (last + lastAt).
const { PermissionFlagsBits: P } = require('discord.js');
const store = require('../lib/store');
const i18n = require('../lib/i18n');
const guildprefs = require('../lib/guildprefs');
const rolepolicy = require('../lib/rolepolicy');
const time = require('../lib/time');
const { botCanSend, errInfo, cleanLog, COLORS } = require('../lib/util');

const DAY_MS = 86400000;
const ROLE_MS = DAY_MS;
const REPEAT_GAP_MS = 300 * DAY_MS;   // wer sein Datum ändert, wird trotzdem höchstens einmal in 300 Tagen gefeiert
const MAX_PER_TICK = 25;              // Posts je Server und Durchlauf (Rest im nächsten Durchlauf)
const MAX_RECORDS = 10000;
const MAX_MESSAGE = 1000;
const DAYS_IN_MONTH = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

const isLeap = (y) => (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
const pad = (n) => String(n).padStart(2, '0');

function records(guildId) { return store.area('birthdays', guildId); }
function cfgOf(guildId) { return store.guild(guildId).birthdays; }
function hourOf(cfg) { const h = Number(cfg?.hour); return Number.isInteger(h) && h >= 0 && h <= 23 ? h : 9; }

/** Gültiges Datum? Jahr optional; der 29.2. ist ohne Jahr erlaubt (Feier am 28.2. in Nicht-Schaltjahren). */
function validDate(d, m, y = null, currentYear = new Date().getUTCFullYear()) {
  if (!Number.isInteger(d) || !Number.isInteger(m) || m < 1 || m > 12 || d < 1 || d > DAYS_IN_MONTH[m - 1]) return false;
  if (y != null) {
    if (!Number.isInteger(y) || y < 1900 || y > currentYear) return false;
    if (m === 2 && d === 29 && !isLeap(y)) return false;
  }
  return true;
}

/** Wird dieser Eintrag an diesem Kalendertag gefeiert? */
function celebratesOn(rec, year, month, day) {
  if (!rec) return false;
  if (rec.m === month && rec.d === day) return true;
  return rec.m === 2 && rec.d === 29 && !isLeap(year) && month === 2 && day === 28;
}

function ageIn(rec, year) { return Number.isInteger(rec?.y) ? year - rec.y : null; }

/**
 * Wer ist jetzt fällig? Erst ab der eingestellten Stunde; nie zweimal am selben Tag, nie zweimal innerhalb von 300 Tagen.
 * @returns {{ userId: string, rec: object, age: number|null, day: string }[]}
 */
function due(recs, now, tz, hour) {
  const p = time.parts(now, tz);
  if (p.hour < hour) return [];
  const day = `${p.year}-${pad(p.month)}-${pad(p.day)}`;
  const out = [];
  for (const [userId, rec] of Object.entries(recs)) {
    if (!rec || rec.last === day) continue;
    if (Number.isFinite(rec.lastAt) && now - rec.lastAt < REPEAT_GAP_MS) continue;
    if (celebratesOn(rec, p.year, p.month, p.day)) out.push({ userId, rec, age: ageIn(rec, p.year), day });
  }
  return out;
}

/** Tage bis zum nächsten Feiertag (0 = heute) in der Zeitzone. */
function daysUntil(rec, now, tz) {
  const p = time.parts(now, tz);
  const today = Date.UTC(p.year, p.month - 1, p.day);
  for (const y of [p.year, p.year + 1]) {
    const d = rec.m === 2 && rec.d === 29 && !isLeap(y) ? 28 : rec.d;
    const t = Date.UTC(y, rec.m - 1, d);
    if (t >= today) return Math.round((t - today) / DAY_MS);
  }
  return 366;
}

/** Die nächsten n Geburtstage: [{ userId, rec, days }] */
function upcoming(recs, now, tz, n = 10) {
  return Object.entries(recs)
    .filter(([, r]) => r && Number.isInteger(r.d) && Number.isInteger(r.m))
    .map(([userId, rec]) => ({ userId, rec, days: daysUntil(rec, now, tz) }))
    .sort((a, b) => a.days - b.days || a.userId.localeCompare(b.userId))
    .slice(0, n);
}

/** Glückwunsch-Nachricht in der Server-Sprache. Pingt nur das Geburtstagskind. */
function message(guild, userId, age, lang = i18n.guildLang(guild)) {
  const cfg = cfgOf(guild.id);
  const tpl = i18n.template(cfg.message, lang, age != null ? 'utility.birthday.defaultAge' : 'utility.birthday.default');
  const text = tpl.replaceAll('{user}', `<@${userId}>`).replaceAll('{age}', age != null ? String(age) : '')
    .replace(/[ \t]{2,}/g, ' ').trim().slice(0, 4000);
  const e = guildprefs.postEmbed(guild, COLORS.brand).setTitle(i18n.t(lang, 'utility.birthday.title')).setDescription(text);
  guildprefs.applyFooter(e, guild);
  return { content: `<@${userId}>`, embeds: [e], allowedMentions: { users: [userId], parse: [] } };
}

const canRoles = (guild) => Boolean(guild.members.me?.permissions.has(P.ManageRoles));

async function fetchMember(guild, userId) {
  const cached = guild.members.cache.get(userId);
  if (cached) return { member: cached };
  try { return { member: await guild.members.fetch(userId) }; } catch (err) { return { member: null, gone: err?.code === 10007 || err?.code === 10013 }; }
}

/** Geburtstagsrollen nach 24 h wieder wegnehmen (läuft auch bei abgeschaltetem Modul). */
async function removeRoles(guild, now = Date.now()) {
  const recs = records(guild.id);
  let changed = false;
  for (const [userId, rec] of Object.entries(recs)) {
    if (!rec?.role || !(rec.role.until <= now)) continue;
    const role = guild.roles.cache.get(rec.role.id);
    // Rolle weg oder inzwischen gefährlich/über dem Bot → nicht mehr anfassen
    if (!role || !rolepolicy.grantable(role)) { delete rec.role; changed = true; continue; }
    if (!canRoles(guild)) continue;   // später erneut
    const { member, gone } = await fetchMember(guild, userId);
    if (!member) { if (gone) { delete rec.role; changed = true; } continue; }
    try {
      if (member.roles.cache.has(role.id)) await member.roles.remove(role, i18n.t(i18n.guildLang(guild), 'utility.birthday.auditRemove'));
      delete rec.role; changed = true;
    } catch (err) {
      if (err?.code === 50013) continue;
      delete rec.role; changed = true;
      console.warn(`[birthdays] ${cleanLog(guild.name)} Rolle:`, errInfo(err));
    }
  }
  if (changed) store.save();
}

/** Fällige Geburtstage feiern. Gibt die Zahl der gefeierten Mitglieder zurück. */
async function celebrate(guild, now = Date.now()) {
  const cfg = cfgOf(guild.id);
  if (!cfg.channelId && !cfg.roleId) return 0;
  const recs = records(guild.id);
  const list = due(recs, now, guildprefs.timezone(guild), hourOf(cfg)).slice(0, MAX_PER_TICK);
  if (!list.length) return 0;
  const channel = cfg.channelId ? guild.channels.cache.get(cfg.channelId) : null;
  const canPost = Boolean(channel?.isTextBased?.() && botCanSend(channel, { embeds: true }));
  const role = cfg.roleId ? guild.roles.cache.get(cfg.roleId) : null;
  const lang = i18n.guildLang(guild);
  let count = 0;
  for (const { userId, rec, age, day } of list) {
    // Erst merken, dann posten: Bei Fehlern lieber einmal auslassen als doppelt posten.
    rec.last = day; rec.lastAt = now;
    store.save();
    const { member, gone } = await fetchMember(guild, userId);
    if (!member) { if (gone) delete recs[userId]; continue; }   // nicht mehr auf dem Server → Daten weg
    count++;
    if (canPost) await channel.send(message(guild, userId, age, lang)).catch((err) => console.warn(`[birthdays] ${cleanLog(guild.name)}:`, errInfo(err)));
    if (role && rolepolicy.grantable(role) && canRoles(guild) && !member.roles.cache.has(role.id)) {
      try {
        await member.roles.add(role, i18n.t(lang, 'utility.birthday.auditAdd'));
        rec.role = { id: role.id, until: now + ROLE_MS };
      } catch (err) { console.warn(`[birthdays] ${cleanLog(guild.name)} Rolle:`, errInfo(err)); }
    }
  }
  store.save();
  return count;
}

let running = false;
async function tick(client, now = Date.now()) {
  if (running) return;
  running = true;
  try {
    for (const guild of client.guilds.cache.values()) {
      try {
        await removeRoles(guild, now);
        if (guildprefs.enabled(guild, 'birthdays')) await celebrate(guild, now);
      } catch (err) { console.error(`[birthdays] ${cleanLog(guild.name)}:`, errInfo(err)); }
    }
  } finally { running = false; }
}

/** Eigenen Geburtstag setzen. { error: 'invalid'|'max' } oder { rec }. */
function setBirthday(guildId, userId, d, m, y = null, now = Date.now()) {
  if (!validDate(d, m, y, new Date(now).getUTCFullYear())) return { error: 'invalid' };
  const recs = records(guildId);
  const old = Object.hasOwn(recs, userId) ? recs[userId] : null;
  if (!old && Object.keys(recs).length >= MAX_RECORDS) return { error: 'max' };
  const rec = { d, m };
  if (y != null) rec.y = y;
  // Feier-/Rollenstand behalten, damit ein Ändern des Datums keine zweite Feier auslöst und die Rolle wieder wegkommt
  for (const k of ['last', 'lastAt', 'role']) if (old && old[k] !== undefined) rec[k] = old[k];
  recs[userId] = rec;
  store.save();
  return { rec };
}

/** Eigenen Geburtstag löschen (aktive Geburtstagsrolle wird sofort entfernt). */
async function removeBirthday(guild, userId) {
  const recs = records(guild.id);
  if (!Object.hasOwn(recs, userId)) return false;
  const rec = recs[userId];
  delete recs[userId];
  store.save();
  if (rec?.role) {
    const role = guild.roles.cache.get(rec.role.id);
    const member = guild.members.cache.get(userId) ?? await guild.members.fetch(userId).catch(() => null);
    if (role && member?.roles.cache.has(role.id) && rolepolicy.grantable(role) && canRoles(guild)) {
      await member.roles.remove(role, i18n.t(i18n.guildLang(guild), 'utility.birthday.auditRemove')).catch(() => {});
    }
  }
  return true;
}

module.exports = {
  name: 'birthdays',
  // Einstellungs-Befehl: bleibt bei abgeschaltetem Modul nutzbar (für /birthday config); set/remove/show/list prüft
  // src/commands/utility.js selbst und antwortet dann mit dem Hinweis „abgeschaltet“.
  settings: { birthday: 'birthdays' },
  start(client) {
    setTimeout(() => tick(client).catch(() => {}), 30000).unref?.();
    setInterval(() => tick(client).catch(() => {}), 10 * 60000).unref?.();
  },
  DAY_MS, ROLE_MS, REPEAT_GAP_MS, MAX_MESSAGE, MAX_RECORDS, isLeap, validDate, celebratesOn, ageIn, due, daysUntil, upcoming, message,
  records, hourOf, removeRoles, celebrate, tick, setBirthday, removeBirthday,
};
