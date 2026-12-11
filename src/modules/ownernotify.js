// DM an den Bot-Besitzer, wenn der Bot einem Server beitritt oder entfernt wird.
// Besitzer = Eigentümer der App im Developer Portal (bei einem Team dessen Besitzer); keine Einstellung nötig.
const { AuditLogEvent, PermissionFlagsBits, escapeMarkdown } = require('discord.js');
const { embed, COLORS, truncate, errInfo } = require('../lib/util');

const MAX_PER_HOUR = 20;           // Schutz vor DM-Flut, falls der Bot auf einen Schlag sehr vielen Servern beitritt
let sent = [];
let ownerCache = null;

/** App-Besitzer (bei einem Team dessen Besitzer) als User mit send(), sonst null. Wird zwischengespeichert. */
async function owner(client) {
  if (ownerCache) return ownerCache;
  const app = await client.application.fetch();
  const o = app.owner;
  ownerCache = o?.owner?.user ?? o?.owner ?? o;   // Team → Team-Besitzer, sonst der User selbst
  return ownerCache?.send ? ownerCache : null;
}

function allow(now = Date.now()) {
  sent = sent.filter((t) => now - t < 3600000);
  if (sent.length >= MAX_PER_HOUR) return false;
  sent.push(now);
  return true;
}

const name = (s) => truncate(escapeMarkdown(String(s ?? '?')), 100);

/** Embed für die Meldung (rein, testbar). */
function buildNotice(kind, g, { total, ownerTag, addedBy } = {}) {
  const joined = kind === 'join';
  const e = embed(joined ? COLORS.ok : COLORS.danger)
    .setTitle(joined ? '➕ Neuer Server' : '➖ Server verlassen')
    .setDescription(joined
      ? `XXlcoll Bot wurde zu **${name(g.name)}** hinzugefügt.`
      : `XXlcoll Bot ist nicht mehr auf **${name(g.name ?? g.id)}**. Die Daten werden nach 30 Tagen gelöscht.`)
    .addFields({ name: 'Server-ID', value: `\`${g.id}\``, inline: true });
  if (g.memberCount) e.addFields({ name: 'Mitglieder', value: String(g.memberCount), inline: true });
  if (ownerTag) e.addFields({ name: 'Eigentümer', value: name(ownerTag), inline: true });
  if (addedBy) e.addFields({ name: 'Hinzugefügt von', value: name(addedBy), inline: true });
  if (total !== undefined) e.addFields({ name: 'Server insgesamt', value: String(total), inline: true });
  const icon = g.iconURL?.({ size: 128 });
  if (icon) e.setThumbnail(icon);
  return e;
}

/** Wer hat den Bot eingeladen? Nur mit „Audit-Log einsehen“, sonst leer. */
async function whoAdded(g) {
  try {
    if (!g.members.me?.permissions.has(PermissionFlagsBits.ViewAuditLog)) return null;
    const logs = await g.fetchAuditLogs({ type: AuditLogEvent.BotAdd, limit: 5 });
    const entry = logs.entries.find((e) => e.target?.id === g.client.user.id);
    return entry?.executor?.tag ?? null;
  } catch { return null; }
}

async function notify(client, kind, g) {
  try {
    if (!allow()) return console.log('[ownernotify] Stundengrenze erreicht – keine weitere DM');
    const to = await owner(client);
    if (!to) return;
    const extra = { total: client.guilds.cache.size };
    if (kind === 'join') {
      extra.ownerTag = await g.fetchOwner().then((m) => m.user.tag).catch(() => null);
      extra.addedBy = await whoAdded(g);
    }
    await to.send({ embeds: [buildNotice(kind, g, extra)] });
  } catch (err) {
    console.error('[ownernotify]', errInfo(err));   // z. B. DMs vom Bot geschlossen
  }
}

module.exports = { notify, buildNotice, allow, owner, _reset: () => { sent = []; ownerCache = null; } };
