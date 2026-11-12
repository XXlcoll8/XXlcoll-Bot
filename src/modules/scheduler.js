// Geplante Nachrichten: einmalig, täglich oder wöchentlich zu einer festen Zeit.
const store = require('../lib/store');
const { embed, COLORS } = require('../lib/util');

const STEP = { daily: 86400000, weekly: 7 * 86400000 };

async function sendItem(guild, it) {
  const ch = guild.channels.cache.get(it.channelId);
  if (!ch?.isTextBased()) throw new Error('Kanal nicht gefunden');
  const e = embed(it.color ? parseInt(it.color.slice(1), 16) : COLORS.brand).setDescription(it.text || null);
  if (it.title) e.setTitle(it.title);
  await ch.send({
    content: it.roleId ? `<@&${it.roleId}>` : undefined,
    embeds: [e],
    allowedMentions: it.roleId ? { roles: [it.roleId] } : { parse: [] },
  });
}

async function tick(client) {
  const now = Date.now();
  for (const guild of client.guilds.cache.values()) {
    const cfg = store.guild(guild.id).scheduled;
    let changed = false;
    for (const it of [...cfg.items]) {
      if (!it.nextAt || it.nextAt > now) continue;
      try {
        await sendItem(guild, it);
        it.lastError = null;
        it.lastSentAt = now;
      } catch (err) {
        it.lastError = err.message;
      }
      changed = true;
      if (STEP[it.repeat]) {
        // In Ortszeit weiterzählen, damit die Uhrzeit über die Sommerzeit-Umstellung gleich bleibt
        const days = it.repeat === 'weekly' ? 7 : 1;
        while (it.nextAt <= now) { const d = new Date(it.nextAt); d.setDate(d.getDate() + days); it.nextAt = d.getTime(); }
      } else {
        cfg.items.splice(cfg.items.indexOf(it), 1);
      }
    }
    if (changed) store.save();
  }
}

function start(client) {
  setInterval(() => tick(client).catch((err) => console.error('[scheduler]', err)), 30000);
}

module.exports = { start, tick, sendItem };
