// Erinnerungen (/remind, de: /erinnerung): zum Zeitpunkt im selben Kanal (mit Erwähnung) oder per Direktnachricht.
// Gespeichert in store.reminders() (serverübergreifend), nach dem Auslösen gelöscht.
const crypto = require('crypto');
const store = require('../lib/store');
const i18n = require('../lib/i18n');
const { truncate, errInfo, botCanSend } = require('../lib/util');

const MAX_PER_USER = 10;
const MAX_TOTAL = 20000;
const MIN_MS = 60000;
const MAX_MS = 365 * 86400000;

const mine = (userId) => Object.entries(store.reminders()).filter(([, r]) => r.userId === userId).sort((a, b) => a[1].at - b[1].at);

/** lang = Sprache dessen, der die Erinnerung bestellt (für Fehlertexte und die spätere Nachricht). */
function add({ userId, guildId = null, channelId = null, ms, text, dm = false, lang = null }) {
  const tt = i18n.T(lang ?? i18n.DEFAULT_LANG);
  if (!Number.isFinite(ms) || ms < MIN_MS || ms > MAX_MS) throw new Error(tt('reminders.range'));
  const all = store.reminders();
  if (mine(userId).length >= MAX_PER_USER) throw new Error(tt('reminders.maxUser', { max: MAX_PER_USER }));
  if (Object.keys(all).length >= MAX_TOTAL) throw new Error(tt('reminders.full'));
  const id = crypto.randomBytes(3).toString('hex');
  all[id] = { userId, guildId, channelId: dm ? null : channelId, at: Date.now() + ms, text: String(text).slice(0, 500), created: Date.now() };
  if (lang && i18n.LANGS.includes(lang)) all[id].lang = lang;
  store.save();
  return { id, ...all[id] };
}

function remove(userId, id) {
  const all = store.reminders();
  if (!Object.hasOwn(all, id) || all[id].userId !== userId) return false;
  delete all[id];
  store.save();
  return true;
}

async function deliver(client, r) {
  const guild = r.guildId ? client.guilds.cache.get(r.guildId) : null;
  // Alte Einträge ohne lang: Server-Sprache (nur, wenn der Bot noch auf dem Server ist), sonst Englisch
  const lang = r.lang && i18n.LANGS.includes(r.lang) ? r.lang : guild ? i18n.guildLang(guild) : i18n.DEFAULT_LANG;
  const text = i18n.t(lang, 'reminders.message', { created: `<t:${Math.floor(r.created / 1000)}:R>`, text: truncate(r.text, 1800) });
  if (r.channelId && r.guildId) {
    const ch = guild?.channels.cache.get(r.channelId);
    const member = guild && await guild.members.fetch(r.userId).catch(() => null);
    // Nur im Kanal, wenn das Mitglied ihn noch sehen kann – sonst lieber per DM
    if (ch?.isTextBased() && member && ch.permissionsFor(member)?.has('ViewChannel') && botCanSend(ch)) {
      const ok = await ch.send({ content: `<@${r.userId}> ${text}`, allowedMentions: { users: [r.userId] } }).then(() => true).catch(() => false);
      if (ok) return true;
    }
  }
  const user = await client.users.fetch(r.userId).catch(() => null);
  return user ? user.send({ content: text }).then(() => true).catch(() => false) : false;
}

async function tick(client) {
  const now = Date.now();
  const all = store.reminders();
  for (const [id, r] of Object.entries(all)) {
    if (r.at > now) continue;
    delete all[id];
    await deliver(client, r).catch((err) => console.error('[erinnerung]', errInfo(err)));
  }
  store.save();
}

function start(client) {
  setInterval(() => tick(client).catch(() => {}), 30000).unref?.();
}

module.exports = { add, remove, mine, tick, start, MAX_PER_USER };
