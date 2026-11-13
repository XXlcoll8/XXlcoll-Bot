// Sammelt alle Slash-Befehle aus diesem Ordner.
const fs = require('fs');
const path = require('path');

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

module.exports = { loadCommands };
