// Automatische Strafe ab einer bestimmten Anzahl Verwarnungen (z. B. 3 → Timeout 1 h, 5 → Kick).
const store = require('./store');
const { punish, ACTION_LABEL } = require('./punish');
const { modlog } = require('./log');
const { COLORS } = require('./util');

/** Wird nach jeder neuen Verwarnung aufgerufen. @returns {Promise<string|null>} Beschreibung der Strafe */
async function apply(guild, userId, count) {
  const rule = store.guild(guild.id).moderation.warnActions.find((r) => r.count === count);
  if (!rule) return null;
  const member = await guild.members.fetch(userId).catch(() => null);
  if (!member) return null;
  const result = await punish(member, rule.action, {
    reason: `Automatisch: ${count} Verwarnungen`,
    timeoutMs: (rule.minutes ?? 60) * 60000,
    dm: `⚠️ Du hast auf **${guild.name}** ${count} Verwarnungen erreicht. Automatische Maßnahme: ${ACTION_LABEL[rule.action]}.`,
  });
  await modlog(guild, {
    title: result.ok ? '⚖️ Automatische Strafe' : '⚖️ Automatische Strafe fehlgeschlagen',
    color: result.ok ? COLORS.danger : COLORS.warn,
    user: member.user,
    moderator: `Regel: ${count} Verwarnungen`,
    fields: [['Aktion', result.detail, false]],
  });
  return result.ok ? result.detail : null;
}

module.exports = { apply };
