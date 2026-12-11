// Server-Statistiken: Nachrichten, Beitritte, Austritte, Befehle, aktive Stunden, Top-Kanäle/-Mitglieder.
// Gespeichert werden nur Zähler pro Tag (keine Nachrichteninhalte). Aufbewahrung: 120 Tage.
const store = require('../lib/store');
const { local, lastDays, weekdayOf } = require('../lib/time');
const { timezone } = require('../lib/guildprefs');

const KEEP_DAYS = 120;

function bucket(guild, date = new Date()) {
  const s = store.stats(guild.id);
  s.days ??= {};
  const { day } = local(date, timezone(guild));   // Tage in der Zeitzone des Servers
  s.days[day] ??= { messages: 0, joins: 0, leaves: 0, commands: 0, members: null, channels: {}, users: {}, hours: Array(24).fill(0), cmds: {} };
  const b = s.days[day];
  if (b.members == null) b.members = guild.memberCount;
  return b;
}

function onMessage(message) {
  if (!message.guild || message.author.bot || message.webhookId || message.system) return;
  const b = bucket(message.guild, message.createdAt);
  const { hour } = local(message.createdAt, timezone(message.guild));
  b.messages++;
  b.hours[hour]++;
  b.channels[message.channelId] = (b.channels[message.channelId] ?? 0) + 1;
  b.users[message.author.id] = (b.users[message.author.id] ?? 0) + 1;
  store.save();
}

/** Minuten in Sprachkanälen (vom Sprach-Ticker, einmal je Minute aufsummiert). */
function onVoiceMinutes(guild, minutes) {
  const b = bucket(guild);
  b.voice = (b.voice ?? 0) + minutes;
  store.save();
}

function onJoin(member) {
  const b = bucket(member.guild);
  b.joins++;
  b.members = member.guild.memberCount;
  store.save();
}

function onLeave(member) {
  const b = bucket(member.guild);
  b.leaves++;
  b.members = member.guild.memberCount;
  store.save();
}

function onCommand(interaction) {
  if (!interaction.guild) return;
  const b = bucket(interaction.guild);
  b.commands++;
  b.cmds[interaction.commandName] = (b.cmds[interaction.commandName] ?? 0) + 1;
  store.save();
}

/** Mitgliederzahl des Tages festhalten und Altes löschen (stündlich). */
function snapshot(client) {
  for (const guild of client.guilds.cache.values()) {
    const limit = new Set(lastDays(KEEP_DAYS, Date.now(), timezone(guild)));
    bucket(guild).members = guild.memberCount;
    const s = store.stats(guild.id);
    for (const day of Object.keys(s.days ?? {})) if (!limit.has(day)) delete s.days[day];
  }
  store.save();
}

function start(client) {
  snapshot(client);
  setInterval(() => snapshot(client), 3600000);
}

const sumInto = (target, src) => { for (const [k, v] of Object.entries(src ?? {})) target[k] = (target[k] ?? 0) + v; };
const top = (obj, n) => Object.entries(obj).sort((a, b) => b[1] - a[1]).slice(0, n);

/**
 * Auswertung für das Dashboard.
 * @returns Zeitreihen je Tag, Heatmap Wochentag × Stunde, Top-Listen, Summen
 */
function summary(guildId, days = 30) {
  const s = store.stats(guildId);
  const range = lastDays(days, Date.now(), timezone(guildId));
  const series = [];
  const heat = Array.from({ length: 7 }, () => Array(24).fill(0));
  const channels = {}, users = {}, cmds = {};
  let lastMembers = null;
  // Startwert der Mitgliederzahl: letzter bekannter Wert vor dem Zeitraum
  for (const d of Object.keys(s.days ?? {}).sort()) {
    if (d >= range[0]) break;
    if (s.days[d].members != null) lastMembers = s.days[d].members;
  }
  for (const day of range) {
    const b = s.days?.[day];
    if (b?.members != null) lastMembers = b.members;
    series.push({ day, messages: b?.messages ?? 0, joins: b?.joins ?? 0, leaves: b?.leaves ?? 0, commands: b?.commands ?? 0, voice: b?.voice ?? 0, members: lastMembers, active: b ? Object.keys(b.users).length : 0 });
    if (!b) continue;
    const wd = weekdayOf(day);
    b.hours.forEach((n, h) => { heat[wd][h] += n; });
    sumInto(channels, b.channels);
    sumInto(users, b.users);
    sumInto(cmds, b.cmds);
  }
  const totals = series.reduce((t, d) => ({
    messages: t.messages + d.messages, joins: t.joins + d.joins, leaves: t.leaves + d.leaves, commands: t.commands + d.commands, voice: t.voice + d.voice,
  }), { messages: 0, joins: 0, leaves: 0, commands: 0, voice: 0 });
  totals.activeMembers = Object.keys(users).length;
  const firstMembers = series.find((d) => d.members != null)?.members ?? null;
  const tracking = Object.keys(s.days ?? {}).sort()[0] ?? null;
  return {
    days, series, heat, totals, firstMembers, trackingSince: tracking,
    topChannels: top(channels, 10), topUsers: top(users, 10), topCommands: top(cmds, 10),
  };
}

module.exports = { onMessage, onJoin, onLeave, onCommand, onVoiceMinutes, start, snapshot, summary, KEEP_DAYS };
