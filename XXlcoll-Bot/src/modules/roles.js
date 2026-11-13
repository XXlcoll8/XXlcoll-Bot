// Selbst-Rollen (Button-Panel) und Verifizierung.
// Die Rollen-ID steckt im Button (role:<id> / verify:<id>), dadurch ist kein Speicher nötig.
const { MessageFlags, PermissionFlagsBits } = require('discord.js');
const { modlog } = require('../lib/log');

async function onRoleButton(interaction, roleId) {
  const role = interaction.guild.roles.cache.get(roleId);
  if (!role) return interaction.reply({ content: '❌ Diese Rolle gibt es nicht mehr.', flags: MessageFlags.Ephemeral });
  if (!role.editable || role.permissions.has(PermissionFlagsBits.Administrator)) {
    return interaction.reply({ content: '❌ Diese Rolle kann ich nicht vergeben (Rollen-Reihenfolge prüfen).', flags: MessageFlags.Ephemeral });
  }
  const member = interaction.member;
  if (member.roles.cache.has(roleId)) {
    await member.roles.remove(role, 'Selbst-Rolle');
    return interaction.reply({ content: `➖ Rolle **${role.name}** entfernt.`, flags: MessageFlags.Ephemeral });
  }
  await member.roles.add(role, 'Selbst-Rolle');
  return interaction.reply({ content: `➕ Rolle **${role.name}** hinzugefügt.`, flags: MessageFlags.Ephemeral });
}

async function onVerifyButton(interaction, roleId) {
  const role = interaction.guild.roles.cache.get(roleId);
  if (!role?.editable) return interaction.reply({ content: '❌ Verifizierung ist falsch eingerichtet – bitte ein Teammitglied informieren.', flags: MessageFlags.Ephemeral });
  if (interaction.member.roles.cache.has(roleId)) return interaction.reply({ content: '✅ Du bist bereits verifiziert.', flags: MessageFlags.Ephemeral });
  await interaction.member.roles.add(role, 'Verifiziert');
  await modlog(interaction.guild, { title: '✅ Verifiziert', color: 0x22c55e, user: interaction.user });
  return interaction.reply({ content: '✅ Verifiziert – willkommen!', flags: MessageFlags.Ephemeral });
}

module.exports = { onRoleButton, onVerifyButton };
