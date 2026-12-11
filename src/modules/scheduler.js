// Geplante Nachrichten: einmalig, täglich oder wöchentlich zu einer festen Zeit.
// nextAt ist ein absoluter Zeitpunkt (ms); Wiederholungen zählen in der Zeitzone des Servers weiter (guildprefs.timezone).
const store = require('../lib/store');
const i18n = require('../lib/i18n');
const guildprefs = require('../lib/guildprefs');
const { addDays } = require('../lib/time');
const { COLORS, errInfo } = require('../lib/util');

const STEP = { daily: 1, weekly: 7 };

async function sendItem(guild, it) {
  const ch = guild.channels.cache.get(it.channelId);
  if (!ch?.isTextBased()) throw new Error(i18n.t(i18n.guildLang(guild), 'scheduler.channelNotFound'));
  // Eigene Farbe der Nachricht hat Vorrang, sonst Server-Farbe (öffentlicher Post)
  const own = typeof it.color === 'string' && /^#[0-9a-f]{6}$/i.test(it.color) ? parseInt(it.color.slice(1), 16) : null;
  const e = guildprefs.postEmbed(guild, COLORS.brand).setDescription(it.text || null);
  if (own !== null) e.setColor(own);
  if (it.title) e.setTitle(it.title);
  guildprefs.applyFooter(e, guild);
  await ch.send({
    content: it.roleId ? `<@&${it.roleId}>` : undefined,
    embeds: [e],
    allowedMentions: it.roleId ? { roles: [it.roleId] } : { parse: [] },
  });
}

/** Nächster Termin nach `now`: in Ortszeit des Servers weiterzählen, damit die Uhrzeit über die Sommerzeit gleich bleibt. */
function advance(nextAt, repeat, now, tz) {
  const days = STEP[repeat];
  let t = nextAt;
  for (let n = 0; t <= now && n < 10000; n++) t = addDays(t, days, tz);
  return t;
}

let running = false;

/** Ein Durchlauf. Läuft der vorige noch (langsames Senden, Rate-Limit), wird dieser übersprungen – sonst ginge dieselbe Nachricht samt Rollen-Ping doppelt raus. */
async function tick(client) {
  if (running) return;
  running = true;
  try {
    await run(client);
  } finally {
    running = false;
  }
}

async function run(client, now = Date.now()) {
  for (const guild of client.guilds.cache.values()) {
    const cfg = store.guild(guild.id).scheduled;
    const on = guildprefs.enabled(guild, 'scheduler');
    const tz = guildprefs.timezone(guild);
    let changed = false;
    for (const it of [...cfg.items]) {
      if (!it.nextAt || it.nextAt > now) continue;
      if (!on) {
        // Modul abgeschaltet: nichts senden. Wiederholungen still weiterzählen (sonst käme beim Einschalten eine alte
        // Nachricht), einmalige bleiben stehen und gehen erst nach dem Wiedereinschalten raus.
        if (STEP[it.repeat]) { it.nextAt = advance(it.nextAt, it.repeat, now, tz); changed = true; }
        continue;
      }
      try {
        await sendItem(guild, it);
        it.lastError = null;
        it.lastSentAt = now;
      } catch (err) {
        it.lastError = err.message;
      }
      changed = true;
      if (STEP[it.repeat]) it.nextAt = advance(it.nextAt, it.repeat, now, tz);
      else cfg.items.splice(cfg.items.indexOf(it), 1);
    }
    if (changed) store.save();
  }
}

function start(client) {
  setInterval(() => tick(client).catch((err) => console.error('[scheduler]', errInfo(err))), 30000);
}

module.exports = { start, tick, run, sendItem, advance };
