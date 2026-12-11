// Kleine Geheimnisse (z. B. Spiele-Keys aus Gewinnspielen) verschlüsselt in db.json ablegen.
// AES-256-GCM; der Schlüssel liegt getrennt von der Datenbank in data/secret.key (einmalig erzeugt, nur für den Bot lesbar).
// Wer nur db.json in die Hände bekommt (Sicherung, Kopie), sieht keine Keys.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { DATA_DIR } = require('./store');

const KEY_FILE = path.join(DATA_DIR, 'secret.key');
let key = null;

function getKey() {
  if (key) return key;
  try {
    const raw = Buffer.from(fs.readFileSync(KEY_FILE, 'utf8').trim(), 'base64');
    if (raw.length === 32) return (key = raw);
  } catch { /* noch keiner da */ }
  fs.mkdirSync(DATA_DIR, { recursive: true });
  key = crypto.randomBytes(32);
  fs.writeFileSync(KEY_FILE, key.toString('base64') + '\n', { encoding: 'utf8', mode: 0o600, flag: 'wx' });
  return key;
}

/** Text → "v1.<iv>.<tag>.<daten>" (base64url) */
function seal(text) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', getKey(), iv);
  const data = Buffer.concat([c.update(String(text), 'utf8'), c.final()]);
  return ['v1', iv, c.getAuthTag(), data].map((p) => (typeof p === 'string' ? p : p.toString('base64url'))).join('.');
}

/** Umkehrung von seal(); null, wenn manipuliert oder mit anderem Schlüssel verschlüsselt. */
function open(sealed) {
  try {
    const [v, iv, tag, data] = String(sealed).split('.');
    if (v !== 'v1') return null;
    const d = crypto.createDecipheriv('aes-256-gcm', getKey(), Buffer.from(iv, 'base64url'));
    d.setAuthTag(Buffer.from(tag, 'base64url'));
    return Buffer.concat([d.update(Buffer.from(data, 'base64url')), d.final()]).toString('utf8');
  } catch {
    return null;
  }
}

module.exports = { seal, open, KEY_FILE };
