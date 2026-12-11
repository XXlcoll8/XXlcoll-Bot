// Sammelt alle Slash-Befehle aus diesem Ordner.
const fs = require('fs');
const path = require('path');
const { InteractionContextType } = require('discord.js');

/**
 * Braucht der Befehl den Bot als Mitglied des Servers? Das sind alle mit setContexts(Guild). Die übrigen (Hilfe, Ping,
 * Avatar, Deal-Abfragen) laufen auch in Direktnachrichten und dort, wo nur die Befehle autorisiert wurden.
 */
function isGuildOnly(cmd) {
  const ctx = cmd?.data?.contexts;
  return Array.isArray(ctx) && ctx.length > 0 && ctx.every((c) => c === InteractionContextType.Guild);
}

function loadCommands() {
  const map = new Map();
  for (const file of fs.readdirSync(__dirname).filter((f) => f.endsWith('.js') && f !== 'index.js')) {
    const mod = require(path.join(__dirname, file));
    for (const cmd of Array.isArray(mod) ? mod : [mod]) {
      if (!cmd?.data || !cmd.execute) continue;
      if (map.has(cmd.data.name)) throw new Error(`Befehl /${cmd.data.name} doppelt (${file})`);
      map.set(cmd.data.name, cmd);
    }
  }
  return map;
}

module.exports = { loadCommands, isGuildOnly };
