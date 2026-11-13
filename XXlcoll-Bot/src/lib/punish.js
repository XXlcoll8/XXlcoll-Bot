// Gemeinsame Strafen für Honeypot und Automod.
const { formatDuration } = require('./util');

const ACTION_LABEL = {
  softban: 'Softban (Ban + sofortiger Unban, Nachrichten der letzten 24 h gelöscht)',
  ban: 'Bann (Nachrichten der letzten 24 h gelöscht)',
  kick: 'Kick',
  timeout: 'Timeout',
  delete: 'Nur Nachrichten löschen',
};

/** Löscht die zwischengespeicherten Nachrichten eines Nutzers aus allen Kanälen (Standard: letzte Stunde). */
async function purgeRecent(guild, userId, sinceMs = 3600000) {
  const since = Date.now() - sinceMs;
  let deleted = 0;
  for (const ch of guild.channels.cache.values()) {
    if (!ch.isTextBased?.() || !ch.messages?.cache?.size) continue;
    const mine = ch.messages.cache.filter((m) => m.author?.id === userId && m.createdTimestamp >= since);
    if (!mine.size) continue;
    try {
      if (mine.size === 1) await mine.first().delete();
      else await ch.bulkDelete(mine, true);
      deleted += mine.size;
    } catch { /* fehlende Rechte in diesem Kanal */ }
  }
  return deleted;
}

/**
 * @param {GuildMember} member
 * @param {'softban'|'ban'|'kick'|'timeout'|'delete'} action
 * @param {{reason:string, timeoutMs?:number, dm?:string}} o
 * @returns {Promise<{ok:boolean, detail:string}>}
 */
async function punish(member, action, o) {
  const { guild } = member;
  const reason = (o.reason || 'XXlcoll-Bot').slice(0, 500);

  if (o.dm) await member.send(o.dm.slice(0, 1900)).catch(() => {});

  try {
    switch (action) {
      case 'softban':
        if (!member.bannable) return { ok: false, detail: 'Bot darf dieses Mitglied nicht bannen (Rolle/Rechte).' };
        await guild.members.ban(member.id, { deleteMessageSeconds: 86400, reason });
        await guild.members.unban(member.id, 'Softban – sofort entbannt');
        return { ok: true, detail: ACTION_LABEL.softban };
      case 'ban':
        if (!member.bannable) return { ok: false, detail: 'Bot darf dieses Mitglied nicht bannen (Rolle/Rechte).' };
        await guild.members.ban(member.id, { deleteMessageSeconds: 86400, reason });
        return { ok: true, detail: ACTION_LABEL.ban };
      case 'kick': {
        if (!member.kickable) return { ok: false, detail: 'Bot darf dieses Mitglied nicht kicken (Rolle/Rechte).' };
        const n = await purgeRecent(guild, member.id);
        await member.kick(reason);
        return { ok: true, detail: `Kick, ${n} Nachricht(en) gelöscht` };
      }
      case 'timeout': {
        if (!member.moderatable) return { ok: false, detail: 'Bot darf diesem Mitglied keinen Timeout geben (Rolle/Rechte).' };
        const ms = Math.min(o.timeoutMs ?? 3600000, 28 * 86400000);
        await member.timeout(ms, reason);
        const n = await purgeRecent(guild, member.id);
        return { ok: true, detail: `Timeout ${formatDuration(ms)}, ${n} Nachricht(en) gelöscht` };
      }
      case 'delete':
      default: {
        const n = await purgeRecent(guild, member.id);
        return { ok: true, detail: `${n} Nachricht(en) gelöscht` };
      }
    }
  } catch (err) {
    return { ok: false, detail: `Fehler: ${err.message}` };
  }
}

module.exports = { punish, purgeRecent, ACTION_LABEL };
