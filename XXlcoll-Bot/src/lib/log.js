// Schreibt Einträge in den Moderations- bzw. Nachrichten-Log-Kanal eines Servers.
const store = require('./store');
const { embed, COLORS } = require('./util');

async function send(guild, channelId, payload) {
  if (!channelId) return;
  try {
    const ch = guild.channels.cache.get(channelId) ?? await guild.channels.fetch(channelId).catch(() => null);
    if (ch?.isTextBased()) await ch.send(payload);
  } catch (err) {
    console.warn(`[log] ${guild.name}: Log-Kanal nicht beschreibbar (${err.message})`);
  }
}

/**
 * Moderations-Log.
 * @param {object} o { title, color, user (User), moderator (User|string), reason, fields: [[name,value],...] }
 */
async function modlog(guild, o) {
  const cfg = store.guild(guild.id);
  const e = embed(o.color ?? COLORS.warn).setTitle(o.title).setTimestamp();
  if (o.user) {
    e.addFields({ name: 'Mitglied', value: `<@${o.user.id}> · \`${o.user.tag ?? o.user.username}\` · \`${o.user.id}\``, inline: false });
    if (o.user.displayAvatarURL) e.setThumbnail(o.user.displayAvatarURL());
  }
  if (o.moderator) {
    const mod = typeof o.moderator === 'string' ? o.moderator : `<@${o.moderator.id}>`;
    e.addFields({ name: 'Durch', value: mod, inline: true });
  }
  if (o.reason) e.addFields({ name: 'Grund', value: String(o.reason).slice(0, 1024), inline: true });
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
  });
  await send(guild, cfg.logChannel, { embeds: [e], allowedMentions: { parse: [] } });
}

async function messageLog(guild, payload) {
  const cfg = store.guild(guild.id);
  await send(guild, cfg.messageLogChannel || cfg.logChannel, { ...payload, allowedMentions: { parse: [] } });
}

module.exports = { modlog, messageLog };
