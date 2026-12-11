// Zeitlich begrenzte Banns: /ban … duration:7d merkt sich das Ende, dieser Ticker hebt den Bann danach auf.
const store = require('../lib/store');
const { modlog } = require('../lib/log');
const { COLORS, errInfo, formatDuration } = require('../lib/util');
const i18n = require('../lib/i18n');

const MIN_MS = 60000;
const MAX_MS = 365 * 86400000;

function set(guildId, userId, untilMs, by, reason) {
  store.tempBans(guildId)[userId] = { at: Date.now(), until: untilMs, by, reason: String(reason ?? '').slice(0, 300) };
  store.save();
}

/** Bann ist (wieder) dauerhaft oder wurde aufgehoben → Eintrag weg. */
function clear(guildId, userId) {
  const list = store.tempBans(guildId);
  if (!Object.hasOwn(list, userId)) return false;
  delete list[userId];
  store.save();
  return true;
}

async function tick(client) {
  const now = Date.now();
  for (const guild of client.guilds.cache.values()) {
    const list = store.tempBans(guild.id);
    for (const [userId, entry] of Object.entries(list)) {
      if (!entry || entry.until > now) continue;
      const t = i18n.T(i18n.guildLang(guild));
      try {
        const user = await guild.members.unban(userId, t('moderation.tempban.audit'));
        delete list[userId];
        await modlog(guild, { case: 'unban',
          title: t('moderation.tempban.title'), color: COLORS.ok, user: user ?? { id: userId, tag: userId }, moderator: client.user,
          reason: entry.reason || null, fields: entry.at ? [[t('modlog.f.duration'), formatDuration(entry.until - entry.at, i18n.guildLang(guild))]] : [],
        });
      } catch (err) {
        // 10026 = kein Bann (schon von Hand aufgehoben) → erledigt. Fehlende Rechte → später erneut versuchen.
        if (err?.code === 10026) delete list[userId];
        else if (err?.code !== 50013) { delete list[userId]; console.error(`[tempban] ${guild.id}/${userId}:`, errInfo(err)); }
      }
    }
  }
  store.save();
}

function start(client) {
  setTimeout(() => tick(client).catch(() => {}), 15000);
  setInterval(() => tick(client).catch(() => {}), 60000).unref?.();
}

module.exports = { start, set, clear, tick, MIN_MS, MAX_MS };
