// Gibt den Einladungslink für den Bot aus (ohne einzuloggen). Aufruf: npm run invite
const { PermissionsBitField, PermissionFlagsBits: F } = require('discord.js');
const { required } = require('./lib/env');

const perms = new PermissionsBitField([
  F.ViewChannel, F.SendMessages, F.EmbedLinks, F.AttachFiles, F.ReadMessageHistory, F.AddReactions, F.UseExternalEmojis,
  F.ManageMessages, F.ManageChannels, F.ManageRoles, F.ManageNicknames, F.ManageGuild, F.ViewAuditLog,
  F.KickMembers, F.BanMembers, F.ModerateMembers, F.MentionEveryone, F.SendMessagesInThreads,
]);
const id = required('CLIENT_ID');
console.log(`https://discord.com/oauth2/authorize?client_id=${id}&permissions=${perms.bitfield}&scope=bot+applications.commands`);
