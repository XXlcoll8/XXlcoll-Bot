// Lokales Datum/Stunde für Statistiken (Standard Europe/Berlin, per STATS_TZ änderbar).
const TZ = process.env.STATS_TZ || 'Europe/Berlin';
const fmt = new Intl.DateTimeFormat('en-CA', {
  timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23', weekday: 'short',
});
const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

/** @returns {{day:string, hour:number, weekday:number}} weekday 0 = Montag */
function local(date = new Date()) {
  const p = Object.fromEntries(fmt.formatToParts(date).map((x) => [x.type, x.value]));
  return { day: `${p.year}-${p.month}-${p.day}`, hour: Number(p.hour) % 24, weekday: WEEKDAYS.indexOf(p.weekday) };
}

/** Die letzten n Kalendertage als 'YYYY-MM-DD', ältester zuerst. */
function lastDays(n, now = Date.now()) {
  const out = [];
  const seen = new Set();
  // In 12-h-Schritten rückwärts gehen, damit Sommerzeitwechsel keinen Tag überspringen
  for (let t = now; out.length < n; t -= 12 * 3600000) {
    const d = local(new Date(t)).day;
    if (!seen.has(d)) { seen.add(d); out.unshift(d); }
  }
  return out;
}

/** Wochentag (0 = Montag) eines 'YYYY-MM-DD' */
function weekdayOf(day) {
  const [y, m, d] = day.split('-').map(Number);
  return (new Date(Date.UTC(y, m - 1, d)).getUTCDay() + 6) % 7;
}

module.exports = { TZ, local, lastDays, weekdayOf };
