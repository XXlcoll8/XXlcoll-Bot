// Lädt .env aus dem Projektordner (Node ≥ 21.7 kann das ohne Zusatzpaket).
const fs = require('fs');
const path = require('path');

const file = path.join(__dirname, '..', '..', '.env');
if (fs.existsSync(file)) process.loadEnvFile(file);

function required(name) {
  const v = process.env[name]?.trim();
  if (!v || v.startsWith('HIER_')) {
    console.error(`\n❌ ${name} fehlt in der .env-Datei (${file}).\n   Kopiere .env.example nach .env und trage die Werte ein – siehe README.md.\n`);
    process.exit(1);
  }
  return v;
}

module.exports = { required };
