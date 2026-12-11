// Lokales Datum/Stunde je Zeitzone (Statistiken, geplante Nachrichten). Jeder Server hat seine eigene Zeitzone
// (guildprefs.timezone(g)); TZ ist nur noch der Rückfall (STATS_TZ, Standard Europe/Berlin).
const TZ = process.env.STATS_TZ || 'Europe/Berlin';
const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

const formats = new Map();
/** Formatierer je Zeitzone (zwischengespeichert). Ungültige Zone → Rückfall TZ. */
function fmtFor(tz) {
  const zone = typeof tz === 'string' && tz ? tz : TZ;
  let f = formats.get(zone);
  if (!f) {
    try {
      f = new Intl.DateTimeFormat('en-CA', {
        timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
        hourCycle: 'h23', weekday: 'short',
      });
    } catch {
      return zone === TZ ? fmtFor('UTC') : fmtFor(TZ);
    }
    if (formats.size > 500) formats.clear();
    formats.set(zone, f);
  }
  return f;
}

/** Wanduhr-Bestandteile eines Zeitpunkts in der Zeitzone. */
function parts(date = new Date(), tz = TZ) {
  const p = Object.fromEntries(fmtFor(tz).formatToParts(new Date(date)).map((x) => [x.type, x.value]));
  return {
    year: Number(p.year), month: Number(p.month), day: Number(p.day),
    hour: Number(p.hour) % 24, minute: Number(p.minute), second: Number(p.second), weekday: WEEKDAYS.indexOf(p.weekday),
  };
}

/** @returns {{day:string, hour:number, weekday:number}} weekday 0 = Montag */
function local(date = new Date(), tz = TZ) {
  const p = parts(date, tz);
  const pad = (n) => String(n).padStart(2, '0');
  return { day: `${p.year}-${pad(p.month)}-${pad(p.day)}`, hour: p.hour, weekday: p.weekday };
}

/** Die letzten n Kalendertage als 'YYYY-MM-DD', ältester zuerst. */
function lastDays(n, now = Date.now(), tz = TZ) {
  const out = [];
  const seen = new Set();
  // In 12-h-Schritten rückwärts gehen, damit Sommerzeitwechsel keinen Tag überspringen
  for (let t = now; out.length < n; t -= 12 * 3600000) {
    const d = local(new Date(t), tz).day;
    if (!seen.has(d)) { seen.add(d); out.unshift(d); }
  }
  return out;
}

/** Wochentag (0 = Montag) eines 'YYYY-MM-DD' */
function weekdayOf(day) {
  const [y, m, d] = day.split('-').map(Number);
  return (new Date(Date.UTC(y, m - 1, d)).getUTCDay() + 6) % 7;
}

/** Abstand der Zeitzone zu UTC (ms) zum Zeitpunkt t. */
function offset(t, tz) {
  const p = parts(t, tz);
  const wall = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return wall - (Math.floor(t / 1000) * 1000);
}

/** Wanduhrzeit (als UTC-Millisekunden gelesen) in der Zeitzone → echter Zeitpunkt. */
function fromWall(wallMs, tz = TZ) {
  let t = wallMs - offset(wallMs, tz);
  const o = offset(t, tz);
  if (wallMs - o !== t) t = wallMs - o;   // Sommerzeit-Grenze: zweiter Durchgang
  return t;
}

/**
 * Zeitpunkt um `days` Kalendertage verschieben und dabei die Uhrzeit in der Zeitzone beibehalten
 * (geplante Nachrichten bleiben über die Sommerzeit-Umstellung bei „jeden Tag 18:00“).
 */
function addDays(ts, days, tz = TZ) {
  const p = parts(ts, tz);
  const ms = ((ts % 1000) + 1000) % 1000;
  return fromWall(Date.UTC(p.year, p.month - 1, p.day + days, p.hour, p.minute, p.second, ms), tz);
}

module.exports = { TZ, local, lastDays, weekdayOf, parts, addDays, fromWall };
