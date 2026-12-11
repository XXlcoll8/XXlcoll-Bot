// Welche Rollen darf der Bot automatisch vergeben, und wer darf das einstellen?
// Hintergrund: Der Bot steht in der Rollenliste meist weit oben. Ohne diese Prüfung könnte jemand, der im Dashboard
// nur „Server verwalten“ hat, den Bot dazu bringen, ihm eine Admin- oder Moderatorrolle zu geben.
const { PermissionFlagsBits: F, PermissionsBitField } = require('discord.js');
const i18n = require('./i18n');

/** Rechte, mit denen eine Rolle nie automatisch (Autorolle, Level, Reaktion, Button) vergeben wird. */
const DANGEROUS = [
  F.Administrator, F.ManageGuild, F.ManageRoles, F.ManageChannels, F.ManageWebhooks, F.ManageGuildExpressions, F.ManageEvents,
  F.KickMembers, F.BanMembers, F.ModerateMembers, F.MentionEveryone, F.ManageMessages, F.ManageThreads, F.ManageNicknames,
  F.ViewAuditLog, F.MuteMembers, F.DeafenMembers, F.MoveMembers,
];
const DANGEROUS_BITS = DANGEROUS.reduce((a, b) => a | b, 0n);

/** true, wenn die Rolle Verwaltungs- oder Moderationsrechte trägt. */
function isDangerous(role) {
  return (BigInt(role.permissions?.bitfield ?? 0n) & DANGEROUS_BITS) !== 0n;
}

/** Darf der Bot diese Rolle jetzt automatisch vergeben? (Prüfung direkt vor jeder Vergabe) */
function grantable(role) {
  return Boolean(role && role.editable && !role.managed && role.id !== role.guild.id && !isDangerous(role));
}

/**
 * Warum darf diese Rolle im Dashboard NICHT als automatisch vergebene Rolle eingestellt werden? null = erlaubt.
 * @param {import('discord.js').Role} role
 * @param {import('discord.js').GuildMember|null} actor handelndes Mitglied; null = Bot-Besitzer (Schlüssel)
 */
function grantProblem(role, actor, lang = i18n.DEFAULT_LANG) {
  const t = i18n.T(lang);
  if (!role) return t('rolepolicy.noRole');
  if (role.managed || !role.editable || role.id === role.guild.id) return t('rolepolicy.cantGrant', { role: role.name });
  if (isDangerous(role)) return t('rolepolicy.dangerous', { role: role.name });
  if (!actor || actor.id === role.guild.ownerId) return null;
  if (!actor.permissions.has(F.ManageRoles)) return t('rolepolicy.needManageRoles');
  if (actor.roles.highest.comparePositionTo(role) <= 0) return t('rolepolicy.notBelow', { role: role.name });
  return null;
}

/** Darf das Mitglied diese Rolle in einer Nachricht anpingen lassen? (wie in Discord selbst) */
function pingProblem(role, actor, channel, lang = i18n.DEFAULT_LANG) {
  if (!role) return i18n.t(lang, 'rolepolicy.noRole');
  if (!actor || actor.id === role.guild.ownerId || role.mentionable) return null;
  const perms = channel ? actor.permissionsIn(channel) : actor.permissions;
  return perms.has(F.MentionEveryone) ? null : i18n.t(lang, 'rolepolicy.needMention', { role: role.name });
}

module.exports = { isDangerous, grantable, grantProblem, pingProblem, DANGEROUS_NAMES: new PermissionsBitField(DANGEROUS_BITS).toArray() };
