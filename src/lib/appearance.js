// Bot-Profil je Server: Spitzname, Bio, Avatar, Banner (nur auf diesem Server sichtbar).
// discord.js 14.28: guild.members.editMe({ nick, bio, avatar, banner, reason }) → PATCH /guilds/{id}/members/@me.
// avatar/banner: data-URI (png/jpeg/gif/webp, ≤ 2 MB) = setzen, null = zurücksetzen, undefined = unverändert.
// Ergebnis { ok, error, changed }; error ist ein Kürzel aus ERRORS, Text dazu: errorText(code, lang) bzw. Schlüssel errorKey(code).
const { PermissionFlagsBits } = require('discord.js');
const store = require('./store');
const i18n = require('./i18n');
const { errInfo, cleanLog } = require('./util');

const MAX_BYTES = 2 * 1024 * 1024;
const MAX_NICK = 32;
const MAX_BIO = 190;
const TYPES = ['png', 'jpeg', 'gif', 'webp'];
const ERRORS = ['badType', 'tooBig', 'badImage', 'nickTooLong', 'bioTooLong', 'badValue', 'noNickPermission', 'noPermission', 'rateLimited', 'failed'];

const errorKey = (code) => `appearance.errors.${ERRORS.includes(code) ? code : 'failed'}`;
const errorText = (code, lang = i18n.DEFAULT_LANG) => i18n.t(lang, errorKey(code), { max: code === 'nickTooLong' ? MAX_NICK : code === 'bioTooLong' ? MAX_BIO : 2 });

/** Passen die ersten Bytes zum angegebenen Bildtyp? (verhindert z. B. HTML/SVG mit image/png-Etikett) */
function magicOk(type, buf) {
  if (type === 'png') return buf.length >= 8 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  if (type === 'jpeg') return buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
  if (type === 'gif') return buf.length >= 6 && /^GIF8[79]a$/.test(buf.subarray(0, 6).toString('latin1'));
  if (type === 'webp') return buf.length >= 12 && buf.subarray(0, 4).toString('latin1') === 'RIFF' && buf.subarray(8, 12).toString('latin1') === 'WEBP';
  return false;
}

/**
 * Bild prüfen. undefined → unverändert, null/'' → zurücksetzen. Gibt { value } oder { error } zurück.
 */
function checkImage(v) {
  if (v === undefined) return { value: undefined };
  if (v === null || v === '') return { value: null };
  if (typeof v !== 'string') return { error: 'badValue' };
  // Grob vorab: Base64 ist ~4/3 so groß wie die Daten – nichts Riesiges durch die Prüfung schicken
  if (v.length > Math.ceil(MAX_BYTES / 3) * 4 + 64) return { error: 'tooBig' };
  const mime = /^data:([^;,]{0,60})[;,]/.exec(v);
  if (!mime) return { error: 'badValue' };
  const type = /^image\/([a-z]+)$/.exec(mime[1])?.[1];
  if (!TYPES.includes(type)) return { error: 'badType' };
  const m = /^data:image\/[a-z]+;base64,([A-Za-z0-9+/]+={0,2})$/.exec(v);
  if (!m) return { error: 'badImage' };
  const b64 = m[1];
  if (b64.length % 4 !== 0) return { error: 'badImage' };
  const bytes = (b64.length / 4) * 3 - (b64.endsWith('==') ? 2 : b64.endsWith('=') ? 1 : 0);
  if (bytes > MAX_BYTES) return { error: 'tooBig' };
  const head = Buffer.from(b64.slice(0, 24), 'base64');
  if (!magicOk(type, head)) return { error: 'badImage' };
  return { value: v };
}

/** Text prüfen (Spitzname/Bio). undefined → unverändert, null/leer → zurücksetzen. */
function checkText(v, max, tooLong) {
  if (v === undefined) return { value: undefined };
  if (v === null) return { value: null };
  if (typeof v !== 'string') return { error: 'badValue' };
  const s = v.replace(/[\u0000-\u001f\u007f]/g, ' ').trim();
  if (!s) return { value: null };
  if ([...s].length > max) return { error: tooLong };
  return { value: s };
}

/** Alle Felder prüfen (rein, testbar). @returns {{ ok:true, changes:object } | { ok:false, error:string, field:string }} */
function validate({ nick, bio, avatar, banner } = {}) {
  const changes = {};
  const checks = [
    ['nick', checkText(nick, MAX_NICK, 'nickTooLong')],
    ['bio', checkText(bio, MAX_BIO, 'bioTooLong')],
    ['avatar', checkImage(avatar)],
    ['banner', checkImage(banner)],
  ];
  for (const [field, r] of checks) {
    if (r.error) return { ok: false, error: r.error, field };
    if (r.value !== undefined) changes[field] = r.value;
  }
  return { ok: true, changes };
}

function mapError(err) {
  if (err?.status === 429) return 'rateLimited';
  if (err?.code === 50013 || err?.status === 403) return 'noPermission';
  if (err?.code === 50035 || err?.status === 400) return 'badImage';
  return 'failed';
}

/**
 * Profil des Bots auf diesem Server setzen.
 * @param {import('discord.js').Guild} guild
 * @param {{ nick?: string|null, bio?: string|null, avatar?: string|null, banner?: string|null }} input
 * @param {string} [reason] Audit-Log-Grund
 * @returns {Promise<{ ok: boolean, error?: string, field?: string, changed?: string[] }>}
 */
async function apply(guild, input, reason) {
  const v = validate(input);
  if (!v.ok) return v;
  const fields = Object.keys(v.changes);
  if (!fields.length) return { ok: true, changed: [] };
  if ('nick' in v.changes && !guild.members.me?.permissions.has(PermissionFlagsBits.ChangeNickname)) {
    return { ok: false, error: 'noNickPermission', field: 'nick' };
  }
  try {
    await guild.members.editMe({ ...v.changes, reason: reason ? String(reason).slice(0, 400) : undefined });
  } catch (err) {
    console.error(`[appearance] ${cleanLog(guild.name)} (${guild.id}):`, errInfo(err));
    return { ok: false, error: mapError(err) };
  }
  const a = store.guild(guild.id).appearance;
  if ('nick' in v.changes) a.nick = v.changes.nick;
  if ('bio' in v.changes) a.bio = v.changes.bio;
  if ('avatar' in v.changes) a.avatar = v.changes.avatar !== null;
  if ('banner' in v.changes) a.banner = v.changes.banner !== null;
  a.updatedAt = Date.now();
  store.save();
  return { ok: true, changed: fields };
}

module.exports = { apply, validate, checkImage, errorKey, errorText, ERRORS, MAX_BYTES, MAX_NICK, MAX_BIO, TYPES };
