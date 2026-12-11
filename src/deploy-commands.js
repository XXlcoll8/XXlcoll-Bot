// Registriert die Slash-Befehle bei Discord.
//   Standard: global → auf ALLEN Servern, auf die der Bot eingeladen wird.
//             Befehle, die früher nur auf GUILD_ID registriert waren, werden dort entfernt (sonst doppelt).
//   --guild   nur auf GUILD_ID (schneller Test neuer Befehle)
//   --clear   alle Befehle entfernen
// Aufruf: npm run deploy   |   npm run deploy -- --guild   |   npm run deploy -- --clear
const { REST, Routes } = require('discord.js');
const { required } = require('./lib/env');
const { loadCommands } = require('./commands');
const { localizeCommand } = require('./lib/i18n');

const token = required('DISCORD_TOKEN');
const clientId = required('CLIENT_ID');
const guildId = process.env.GUILD_ID?.trim();
const clear = process.argv.includes('--clear');
const guildOnly = process.argv.includes('--guild');

(async () => {
  const body = clear ? [] : [...loadCommands().values()].map((c) => localizeCommand(c.data.toJSON()))   // Grundsprache Englisch + Übersetzungen aus src/locales;
  const rest = new REST().setToken(token);
  if (guildOnly) {
    if (!guildId) throw new Error('--guild braucht GUILD_ID in der .env');
    const res = await rest.put(Routes.applicationGuildCommands(clientId, guildId), { body });
    console.log(`✅ ${res.length} Befehle nur auf Server ${guildId} registriert.`);
    return;
  }
  const res = await rest.put(Routes.applicationCommands(clientId), { body });
  console.log(`✅ ${res.length} Befehle global registriert${clear ? ' (geleert)' : ''} – gelten auf jedem Server mit dem Bot.`);
  if (guildId) {
    await rest.put(Routes.applicationGuildCommands(clientId, guildId), { body: [] }).catch(() => {});
  }
})().catch((err) => {
  console.error('❌ Registrieren fehlgeschlagen:', err.rawError ?? err.message);
  process.exit(1);
});
