// Zugangsschlüssel und Adresse des Dashboards.
// Schlüssel: DASHBOARD_KEY aus .env, sonst einmalig erzeugt und in data/dashboard.key gespeichert.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { DATA_DIR } = require('../lib/store');

const KEY_FILE = path.join(DATA_DIR, 'dashboard.key');

function getKey() {
  const fromEnv = process.env.DASHBOARD_KEY?.trim();
  if (fromEnv && fromEnv.length >= 16) return fromEnv;
  try {
    const k = fs.readFileSync(KEY_FILE, 'utf8').trim();
    if (k.length >= 16) return k;
  } catch { /* noch keiner da */ }
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const k = crypto.randomBytes(24).toString('base64url');
  fs.writeFileSync(KEY_FILE, k + '\n', { encoding: 'utf8', mode: 0o600 });
  return k;
}

const port = () => Number(process.env.DASHBOARD_PORT) || 3080;
const host = () => process.env.DASHBOARD_HOST?.trim() || '127.0.0.1';
const enabled = () => !/^(0|aus|off|false|nein)$/i.test(process.env.DASHBOARD?.trim() ?? '');

/** Link, der sich direkt anmeldet (Schlüssel steht im #-Teil und wird nie an den Server geschickt). */
const base = () => process.env.DASHBOARD_URL?.trim().replace(/\/+$/, '') || `http://localhost:${port()}`;
const link = (withKey = true) => `${base()}/${withKey ? '#key=' + getKey() : ''}`;

module.exports = { getKey, port, host, enabled, link, KEY_FILE };
