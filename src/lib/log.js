// Schreibt Einträge in den Moderations- bzw. Nachrichten-Log-Kanal eines Servers.
const store = require('./store');
const { embed, COLORS, botCanSend, cleanLog } = require('./util');
const i18n = require('./i18n');

/** @returns gesendete Nachricht oder null */
async function send(guild, channelId, payload) {
  if (!channelId) return null;
  try {
    const ch = guild.channels.cache.get(channelId) ?? await guild.channels.fetch(channelId).catch(() => null);
    // Ohne Rechte still überspringen: Log-Einträge entstehen bei jeder Nachricht/Aktion, jeder Versuch wäre ein 403.
    if (ch?.isTextBased() && botCanSend(ch, { embeds: true })) {
      const msg = await ch.send(payload);
      if (msg && !msg.channelId) msg.channelId = ch.id;
      return msg ?? null;
    }
  } catch (err) {
    console.warn(`[log] ${cleanLog(guild.name)}: Log-Kanal nicht beschreibbar (${cleanLog(err.message, 200)})`);
  }
  return null;
}

// Log-Arten, die ohne ausdrückliches `case` trotzdem einen Fall bekommen (automatische Strafen aus fremden Modulen).
const AUTO_CASE_KINDS = new Set(['honeypot', 'automod', 'quarantine', 'antinuke']);

/** Fall für einen Log-Eintrag anlegen (oder null). o.case: 'ban' | { id, type, duration } | false. */
function openCase(guild, o) {
  const spec = o.case !== undefined ? o.case : (AUTO_CASE_KINDS.has(o.kind) ? o.kind : null);
  if (!spec || !o.user?.id) return null;
  try {
    const cases = require('../features/cases');
    const s = typeof spec === 'object' ? spec : { type: String(spec) };
    return cases.create(guild.id, { ...s, user: o.user, moderator: o.moderator, reason: o.reason ?? o.caseReason ?? o.title });
  } catch (err) {
    console.error(`[log] Fall nicht angelegt (${cleanLog(err?.message, 200)})`);
    return null;
  }
}

/**
 * Moderations-Log.
 * @param {object} o { title, color, user (User), moderator (User|string), reason, fields: [[name,value],...],
 *   case: 'ban'|'kick'|… oder { id (vorab per cases.reserve), type, duration } oder false (kein Fall) }
 *   Ohne `case` bekommen nur Einträge mit kind honeypot/automod/quarantine/antinuke (und Mitglied) automatisch einen Fall.
 * @returns {Promise<object|null>} angelegter Fall { id, … } oder null
 * Titel, Feldnamen und Text-Moderator kommen schon übersetzt (Server-Sprache: i18n.guildLang(guild)),
 * die festen Bezeichnungen Mitglied/Durch/Grund setzt modlog selbst in der Server-Sprache.
 */
async function modlog(guild, o) {
  const cfg = store.guild(guild.id);
  const t = i18n.T(i18n.guildLang(guild));
  const c = openCase(guild, o);
  const e = embed(o.color ?? COLORS.warn).setTitle(c ? `${t('cases.prefix', { id: c.id })} · ${o.title}`.slice(0, 256) : o.title).setTimestamp();
  if (o.user) {
    e.addFields({ name: t('modlog.member'), value: `<@${o.user.id}> · \`${o.user.tag ?? o.user.username}\` · \`${o.user.id}\``, inline: false });
    if (o.user.displayAvatarURL) e.setThumbnail(o.user.displayAvatarURL());
  }
  if (o.moderator) {
    const mod = typeof o.moderator === 'string' ? o.moderator : `<@${o.moderator.id}>`;
    e.addFields({ name: t('modlog.by'), value: mod, inline: true });
  }
  if (o.reason) e.addFields({ name: t('modlog.reason'), value: String(o.reason).slice(0, 1024), inline: true });
  for (const [name, value, inline = true] of o.fields ?? []) {
    e.addFields({ name, value: String(value).slice(0, 1024) || '–', inline });
  }
  store.addEvent(guild.id, {
    title: o.title,
    kind: o.kind ?? 'mod',
    user: o.user ? { id: o.user.id, tag: o.user.tag ?? o.user.username, avatar: o.user.displayAvatarURL?.({ size: 64 }) ?? null } : null,
    moderator: o.moderator ? (typeof o.moderator === 'string' ? o.moderator : (o.moderator.tag ?? o.moderator.username)) : null,
    reason: o.reason ? String(o.reason).slice(0, 300) : null,
    fields: (o.fields ?? []).map(([name, value]) => [name, String(value).slice(0, 300)]),
    ...(c ? { caseId: c.id } : {}),
  });
  const msg = await send(guild, cfg.logChannel, { embeds: [e], allowedMentions: { parse: [] } });
  if (c && msg) require('../features/cases').attachLog(guild.id, c.id, msg, cfg.logChannel);
  return c;
}

async function messageLog(guild, payload) {
  const cfg = store.guild(guild.id);
  // Kein Rückfall auf logChannel: Wer nur das Moderations-Log einstellen darf, soll keine gelöschten Nachrichten sehen.
  if (!cfg.messageLogChannel) return;
  await send(guild, cfg.messageLogChannel, { ...payload, allowedMentions: { parse: [] } });
}

module.exports = { modlog, messageLog };
