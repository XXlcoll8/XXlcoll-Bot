// Automatische Strafe ab einer bestimmten Anzahl Verwarnungen (z. B. 3 → Timeout 1 h, 5 → Kick).
const store = require('./store');
const { punish, actionLabel } = require('./punish');
const { modlog } = require('./log');
const { COLORS } = require('./util');
const i18n = require('./i18n');

/** Höchstzahl gespeicherter Verwarnungen je Mitglied (danach erst alte entfernen). */
const MAX_WARNINGS = 50;

/**
 * Wird nach jeder neuen Verwarnung aufgerufen.
 * @returns {Promise<string|null>} Beschreibung der Strafe (in der Server-Sprache, wie im Mod-Log)
 */
async function apply(guild, userId, count) {
  const rule = store.guild(guild.id).moderation.warnActions.find((r) => r.count === count);
  if (!rule) return null;
  const member = await guild.members.fetch(userId).catch(() => null);
  // Nur gegen echte, anwesende Mitglieder – nie gegen Bots oder den Eigentümer (auch keine Direktnachricht an sie).
  if (!member || member.user.bot || member.id === guild.ownerId) return null;
  const lang = i18n.guildLang(guild);
  const t = i18n.T(lang);
  const result = await punish(member, rule.action, {
    reason: t('punish.warnRule.reason', { count }),
    timeoutMs: (rule.minutes ?? 60) * 60000,
    dm: t('punish.warnRule.dm', { server: guild.name, count, action: actionLabel(rule.action, lang) }),
    lang,
  });
  await modlog(guild, {
    case: result.ok ? (result.case || rule.action) : false,
    title: result.ok ? t('punish.warnRule.title') : t('punish.warnRule.failed'),
    color: result.ok ? COLORS.danger : COLORS.warn,
    user: member.user,
    moderator: t('punish.warnRule.moderator', { count }),
    fields: [[t('modlog.f.action'), result.detail, false]],
  });
  return result.ok ? result.detail : null;
}

module.exports = { apply, MAX_WARNINGS };
