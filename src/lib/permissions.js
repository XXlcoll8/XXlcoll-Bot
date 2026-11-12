// Rechte, die der Bot braucht (Einladungslink + Prüfung im Dashboard). Bewusst ohne Administrator.
const { PermissionFlagsBits: F } = require('discord.js');

const BOT_PERMISSIONS = {
  ViewChannel: 'Kanäle ansehen', SendMessages: 'Nachrichten senden', EmbedLinks: 'Links einbetten',
  AttachFiles: 'Dateien anhängen', ReadMessageHistory: 'Nachrichtenverlauf lesen', AddReactions: 'Reaktionen hinzufügen',
  UseExternalEmojis: 'Externe Emojis', ManageMessages: 'Nachrichten verwalten', ManageChannels: 'Kanäle verwalten',
  ManageRoles: 'Rollen verwalten', ManageNicknames: 'Spitznamen verwalten', ManageGuild: 'Server verwalten',
  ViewAuditLog: 'Audit-Log ansehen', KickMembers: 'Mitglieder kicken', BanMembers: 'Mitglieder bannen',
  ModerateMembers: 'Timeout vergeben', MentionEveryone: '@everyone erwähnen', SendMessagesInThreads: 'In Threads schreiben',
};

const BOT_PERMISSION_FLAGS = Object.keys(BOT_PERMISSIONS).map((k) => F[k]);

/** Fehlende Rechte des Bots auf einem Server, als deutsche Bezeichnungen. */
function missingPermissions(me) {
  if (!me) return Object.values(BOT_PERMISSIONS);
  return Object.entries(BOT_PERMISSIONS).filter(([k]) => !me.permissions.has(F[k])).map(([, label]) => label);
}

module.exports = { BOT_PERMISSIONS, BOT_PERMISSION_FLAGS, missingPermissions };
