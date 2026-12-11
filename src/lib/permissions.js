// Rechte, die der Bot braucht (Einladungslink + Prüfung im Dashboard). Bewusst ohne Administrator.
// Die Werte sind nur noch Rückfall – angezeigt wird permName(flag, lang) aus src/locales/<sprache>/core.json (perms.*).
const { PermissionFlagsBits: F } = require('discord.js');

const BOT_PERMISSIONS = {
  ViewChannel: 'Kanäle ansehen', SendMessages: 'Nachrichten senden', EmbedLinks: 'Links einbetten',
  AttachFiles: 'Dateien anhängen', ReadMessageHistory: 'Nachrichtenverlauf lesen', AddReactions: 'Reaktionen hinzufügen',
  UseExternalEmojis: 'Externe Emojis', ManageMessages: 'Nachrichten verwalten', ManageChannels: 'Kanäle verwalten',
  ManageRoles: 'Rollen verwalten', ManageNicknames: 'Spitznamen verwalten', ManageGuild: 'Server verwalten',
  ViewAuditLog: 'Audit-Log ansehen', KickMembers: 'Mitglieder kicken', BanMembers: 'Mitglieder bannen',
  ModerateMembers: 'Timeout vergeben', MentionEveryone: '@everyone erwähnen', SendMessagesInThreads: 'In Threads schreiben',
  CreatePublicThreads: 'Öffentliche Threads erstellen', Connect: 'Sprachkanälen beitreten', MoveMembers: 'Mitglieder verschieben', ManageWebhooks: 'Webhooks verwalten',
};

const BOT_PERMISSION_FLAGS = Object.keys(BOT_PERMISSIONS).map((k) => F[k]);

/** Anzeigename eines Rechts (Schlüssel aus PermissionFlagsBits) in der Sprache lang. */
function permName(flag, lang) {
  const i18n = require('./i18n');   // erst hier: i18n → store → … darf permissions nicht im Kreis laden
  const key = 'perms.' + flag;
  return i18n.has(lang, key) ? i18n.t(lang, key) : (BOT_PERMISSIONS[flag] ?? flag);
}

/** Fehlende Rechte des Bots auf einem Server, als Bezeichnungen in der Sprache lang. */
function missingPermissions(me, lang = 'en') {
  const keys = Object.keys(BOT_PERMISSIONS);
  return (me ? keys.filter((k) => !me.permissions.has(F[k])) : keys).map((k) => permName(k, lang));
}

module.exports = { BOT_PERMISSIONS, BOT_PERMISSION_FLAGS, missingPermissions, permName };
