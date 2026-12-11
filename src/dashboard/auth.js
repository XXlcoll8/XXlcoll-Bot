// Anmeldung im Dashboard mit dem eigenen Discord-Konto (OAuth2, Scopes identify + guilds).
// Sitzungen: zufällige ID im HttpOnly-Cookie, gespeichert wird nur ihr SHA-256-Hash.
const crypto = require('crypto');
const { PermissionsBitField } = require('discord.js');
const store = require('../lib/store');
const { BOT_PERMISSION_FLAGS } = require('../lib/permissions');
const dash = require('./key');

const API = 'https://discord.com/api/v10';
const SESSION_DAYS = 7;
const MAX_SESSIONS_PER_USER = 5;     // ältere Sitzungen desselben Kontos werden beim Anmelden entfernt
const MAX_SESSIONS = 5000;           // Obergrenze insgesamt (älteste zuerst raus)
const MAX_PENDING_STATES = 2000;     // laufende Anmeldeversuche
const MANAGE_GUILD = 0x20n;
const ADMINISTRATOR = 0x8n;
const pendingStates = new Map(); // state → Ablaufzeit (Einfügereihenfolge = Alter)

const hash = (s) => crypto.createHash('sha256').update(s).digest('hex');
const clientId = () => process.env.CLIENT_ID?.trim();
const secret = () => process.env.DISCORD_CLIENT_SECRET?.trim();
const enabled = () => Boolean(clientId() && secret() && !secret().startsWith('HIER_'));
const publicUrl = () => (process.env.DASHBOARD_URL?.trim() || `http://localhost:${dash.port()}`).replace(/\/+$/, '');
const redirectUri = () => `${publicUrl()}/auth/callback`;
const secure = () => publicUrl().startsWith('https://');
/* Cookie-Namen: über HTTPS mit Präfix. „__Host-“ verhindert, dass eine andere Subdomain derselben Domain ein
   Sitzungs-Cookie für das Dashboard unterschieben kann (gilt nur mit Secure, Path=/ und ohne Domain). */
const sessionCookie = () => (secure() ? '__Host-xxl_sid' : 'xxl_sid');
const stateCookie = () => (secure() ? '__Secure-xxl_state' : 'xxl_state');

function parseCookies(req) {
  const out = Object.create(null);
  for (const part of String(req.headers.cookie ?? '').split(';')) {
    const i = part.indexOf('=');
    if (i <= 0) continue;
    // Ein kaputt kodiertes fremdes Cookie darf die Anfrage nicht scheitern lassen
    try { out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim()); } catch { /* ignorieren */ }
  }
  return out;
}

function cookie(name, value, { maxAge, path = '/' } = {}) {
  return `${name}=${encodeURIComponent(value)}; Path=${path}; HttpOnly; SameSite=Lax${secure() ? '; Secure' : ''}${maxAge != null ? `; Max-Age=${maxAge}` : ''}`;
}

/** Bot-Einladungslink, optional für einen bestimmten Server vorausgewählt. */
function inviteUrl(guildId) {
  const perms = PermissionsBitField.resolve(BOT_PERMISSION_FLAGS).toString();
  const u = new URL('https://discord.com/oauth2/authorize');
  u.searchParams.set('client_id', clientId());
  u.searchParams.set('permissions', perms);
  u.searchParams.set('scope', 'bot applications.commands');
  if (guildId) { u.searchParams.set('guild_id', guildId); u.searchParams.set('disable_guild_select', 'true'); }
  return u.toString();
}

/** Fehler mit einem Kürzel, das die Anmeldeseite in einen festen Text übersetzt (kein freier Text in der Adresse). */
class AuthError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}

async function discord(path, token, init = {}) {
  const res = await fetch(API + path, {
    ...init,
    headers: { Authorization: `Bearer ${token}`, 'User-Agent': 'XXlcoll-Bot-Dashboard (1.0)', ...(init.headers ?? {}) },
    signal: AbortSignal.timeout(15000),
  });
  if (res.status === 429) throw new AuthError('bremse', 'Discord bremst gerade – bitte in ein paar Sekunden erneut versuchen.');
  if (res.status === 401) throw new AuthError('abgelaufen', 'Die Discord-Freigabe ist abgelaufen – bitte neu anmelden.');
  if (!res.ok) throw new AuthError('sonst', `Discord antwortet mit ${res.status}`);
  return res.json();
}

async function tokenRequest(params) {
  const res = await fetch(`${API}/oauth2/token`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      Authorization: 'Basic ' + Buffer.from(`${clientId()}:${secret()}`).toString('base64'),
    },
    body: new URLSearchParams(params),
    signal: AbortSignal.timeout(15000),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    if (data.error === 'invalid_client') throw new AuthError('secret', 'Client-Secret ist falsch (DISCORD_CLIENT_SECRET in .env prüfen).');
    if (data.error === 'invalid_grant') throw new AuthError('abgelaufen', 'Anmeldung abgelaufen – bitte erneut versuchen. Falls es wiederholt auftritt: Redirect-URL im Developer Portal prüfen.');
    if (res.status === 429) throw new AuthError('bremse', 'Discord bremst gerade – bitte in ein paar Sekunden erneut versuchen.');
    throw new AuthError('sonst', `Token-Anfrage fehlgeschlagen (${res.status})`);
  }
  return data;
}

/* Discord-Zugangsschlüssel der Sitzungen werden nur verschlüsselt gespeichert (AES-256-GCM). Der Schlüssel wird aus
   DISCORD_CLIENT_SECRET abgeleitet, liegt also nicht neben db.json. Ändert sich das Secret, sind alte Sitzungen
   unlesbar und der Nutzer meldet sich einfach neu an. */
function tokenKey() {
  if (!secret()) throw new Error('DISCORD_CLIENT_SECRET fehlt – Sitzungsschlüssel können nicht geschützt werden.');
  return Buffer.from(crypto.hkdfSync('sha256', secret(), 'xxlcoll-dashboard', 'session-tokens-v1', 32));
}
function seal(obj) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', tokenKey(), iv, { authTagLength: 16 });
  const ct = Buffer.concat([c.update(JSON.stringify(obj), 'utf8'), c.final()]);
  return ['v1', iv.toString('base64url'), c.getAuthTag().toString('base64url'), ct.toString('base64url')].join('.');
}
function unseal(str) {
  const [v, iv, tag, ct] = String(str ?? '').split('.');
  if (v !== 'v1' || !ct) throw new Error('kein gültiger Sitzungsschlüssel');
  const d = crypto.createDecipheriv('aes-256-gcm', tokenKey(), Buffer.from(iv, 'base64url'), { authTagLength: 16 });
  d.setAuthTag(Buffer.from(tag, 'base64url'));
  return JSON.parse(Buffer.concat([d.update(Buffer.from(ct, 'base64url')), d.final()]).toString('utf8'));
}
const sealTokens = (tok) => seal({ access: tok.access_token, refresh: tok.refresh_token ?? null });

/** Ältere Sitzungen mit Klartext-Schlüsseln umstellen und abgelaufene löschen (beim Start). */
function migrateSessions() {
  const sessions = store.sessions();
  let changed = false;
  for (const [k, s] of Object.entries(sessions)) {
    if (!s || s.exp < Date.now()) { delete sessions[k]; changed = true; continue; }
    if ('token' in s || 'refresh' in s) {
      if (secret() && s.token) s.tokens = seal({ access: s.token, refresh: s.refresh ?? null });
      delete s.token; delete s.refresh; changed = true;
    }
    // Mit einem anderen (z. B. zurückgesetzten) Client-Secret versiegelt → Sitzung beenden, der Nutzer meldet sich neu an
    if (s.tokens) {
      try { if (!secret()) throw new Error('kein Secret'); unseal(s.tokens); } catch { delete sessions[k]; changed = true; }
    }
  }
  if (changed) store.save();
}

/**
 * Grobe Geräte-Angabe aus dem User-Agent („Firefox · Windows“) – gespeichert wird nur das, nie der ganze Text.
 * @returns {string|null}
 */
function shortUa(ua) {
  const s = String(ua ?? '').slice(0, 400);
  if (!s) return null;
  const browser = /Edg\//.test(s) ? 'Edge' : /OPR\/|Opera/.test(s) ? 'Opera' : /Firefox\//.test(s) ? 'Firefox' : /Chrome\//.test(s) ? 'Chrome'
    : /Safari\//.test(s) ? 'Safari' : /Discord/.test(s) ? 'Discord' : null;
  const os = /Android/.test(s) ? 'Android' : /iPhone|iPad|iPod/.test(s) ? 'iOS' : /Windows/.test(s) ? 'Windows' : /Mac OS X|Macintosh/.test(s) ? 'macOS'
    : /CrOS/.test(s) ? 'ChromeOS' : /Linux/.test(s) ? 'Linux' : null;
  return [browser, os].filter(Boolean).join(' · ') || null;
}
const LAST_SEEN_STEP = 5 * 60000;   // „zuletzt benutzt“ höchstens alle 5 Minuten speichern

/** Hat der Nutzer laut Discord „Server verwalten“ (oder Admin/Eigentümer)? */
function oauthCanManage(g) {
  let p = 0n;
  try { p = BigInt(g.permissions ?? 0); } catch { /* unlesbar = keine Rechte */ }
  return Boolean(g.owner) || (p & ADMINISTRATOR) === ADMINISTRATOR || (p & MANAGE_GUILD) === MANAGE_GUILD;
}

/** Gespeichert werden nur Server, die der Nutzer verwalten darf – mehr braucht das Dashboard nicht. */
const slimGuilds = (list) => (Array.isArray(list) ? list : []).filter(oauthCanManage).slice(0, 200)
  .map((g) => ({ id: String(g.id), name: String(g.name ?? '').slice(0, 100), icon: g.icon ?? null, owner: Boolean(g.owner), permissions: String(g.permissions ?? '0') }));

/** GET /auth/login → weiter zu Discord */
function login(res, headers = {}) {
  const now = Date.now();
  for (const [s, exp] of pendingStates) { if (exp >= now && pendingStates.size <= MAX_PENDING_STATES) break; pendingStates.delete(s); }
  const state = crypto.randomBytes(18).toString('base64url');
  pendingStates.set(state, now + 10 * 60000);
  const u = new URL('https://discord.com/oauth2/authorize');
  u.searchParams.set('client_id', clientId());
  u.searchParams.set('redirect_uri', redirectUri());
  u.searchParams.set('response_type', 'code');
  u.searchParams.set('scope', 'identify guilds');
  u.searchParams.set('state', state);
  u.searchParams.set('prompt', 'none');
  res.writeHead(302, { ...headers, Location: u.toString(), 'Set-Cookie': cookie(stateCookie(), state, { maxAge: 600, path: '/auth' }), 'Cache-Control': 'no-store' });
  res.end();
}

/** Zurück zur Anmeldeseite mit einem Fehlerkürzel (die Seite zeigt dazu einen festen Text). */
function redirectWithError(res, code, headers = {}) {
  const safe = /^[a-z]{1,20}$/.test(code) ? code : 'sonst';
  res.writeHead(302, { ...headers, Location: `/#/login?fehler=${safe}`, 'Set-Cookie': cookie(stateCookie(), '', { maxAge: 0, path: '/auth' }), 'Cache-Control': 'no-store' });
  res.end();
}

/** GET /auth/callback?code&state */
async function callback(req, res, url, headers = {}) {
  const state = url.searchParams.get('state');
  const code = url.searchParams.get('code');
  if (url.searchParams.get('error')) return redirectWithError(res, 'abgebrochen', headers);
  const exp = state ? pendingStates.get(state) : null;
  if (!state || !code || code.length > 200 || !exp || exp < Date.now() || parseCookies(req)[stateCookie()] !== state) {
    return redirectWithError(res, 'ungueltig', headers);
  }
  pendingStates.delete(state);
  try {
    const tok = await tokenRequest({ grant_type: 'authorization_code', code, redirect_uri: redirectUri() });
    const [user, guilds] = await Promise.all([discord('/users/@me', tok.access_token), discord('/users/@me/guilds', tok.access_token)]);
    if (!/^\d{15,22}$/.test(String(user?.id))) throw new AuthError('sonst', 'Unerwartete Antwort von Discord');
    const sid = crypto.randomBytes(32).toString('base64url');
    const now = Date.now();
    const sessions = store.sessions();
    for (const [k, s] of Object.entries(sessions)) if (!s || s.exp < now) delete sessions[k];
    // Pro Konto nur wenige Sitzungen: sonst ließe sich die Datenbank durch endloses Anmelden aufblähen
    const mine = Object.entries(sessions).filter(([, s]) => s.userId === user.id).sort((a, b) => (a[1].created ?? 0) - (b[1].created ?? 0));
    for (const [k] of mine.slice(0, Math.max(0, mine.length - (MAX_SESSIONS_PER_USER - 1)))) delete sessions[k];
    const all = Object.entries(sessions);
    if (all.length >= MAX_SESSIONS) for (const [k] of all.sort((a, b) => (a[1].created ?? 0) - (b[1].created ?? 0)).slice(0, all.length - MAX_SESSIONS + 1)) delete sessions[k];
    sessions[hash(sid)] = {
      userId: user.id,
      user: { id: user.id, username: String(user.username ?? '').slice(0, 64), globalName: user.global_name ? String(user.global_name).slice(0, 64) : null, avatar: typeof user.avatar === 'string' ? user.avatar.slice(0, 64) : null },
      guilds: slimGuilds(guilds),
      tokens: sealTokens(tok), tokenExp: now + (Number(tok.expires_in) || 0) * 1000,
      created: now, exp: now + SESSION_DAYS * 86400000, guildsAt: now, lastSeen: now, ua: shortUa(req.headers['user-agent']),
    };
    store.save();
    console.log(`[dashboard] Anmeldung: Discord-Konto ${user.id}`);
    res.writeHead(302, {
      ...headers,
      Location: '/#/servers',
      'Set-Cookie': [cookie(sessionCookie(), sid, { maxAge: SESSION_DAYS * 86400 }), cookie(stateCookie(), '', { maxAge: 0, path: '/auth' })],
      'Cache-Control': 'no-store',
    });
    res.end();
  } catch (err) {
    console.warn('[dashboard] OAuth fehlgeschlagen:', err.message);
    redirectWithError(res, err instanceof AuthError ? err.code : 'sonst', headers);
  }
}

/** Sitzung zum Cookie der Anfrage (oder null) */
function session(req) {
  const sid = parseCookies(req)[sessionCookie()];
  if (!sid || sid.length > 100) return null;
  const sessions = store.sessions();
  const key = hash(sid);
  const s = Object.hasOwn(sessions, key) ? sessions[key] : null;
  if (!s || s.exp < Date.now()) return null;
  if (!s.lastSeen || Date.now() - s.lastSeen > LAST_SEEN_STEP) { s.lastSeen = Date.now(); store.save(); }
  return s;
}

/** Öffentliche Kennung einer Sitzung für die Liste „Aktive Sitzungen“ – abgeleitet aus dem Hash, nicht umkehrbar. */
const publicId = (key) => crypto.createHash('sha256').update('session-list:' + key).digest('hex').slice(0, 24);

/** Sitzungen eines Kontos (ohne Schlüssel): [{ id, created, lastSeen, exp, ua, current }], neueste zuerst. */
function listSessions(userId, current) {
  const now = Date.now();
  return Object.entries(store.sessions())
    .filter(([, s]) => s && s.userId === userId && s.exp >= now)
    .map(([k, s]) => ({ id: publicId(k), created: s.created ?? null, lastSeen: s.lastSeen ?? s.created ?? null, exp: s.exp, ua: s.ua ?? null, current: s === current }))
    .sort((a, b) => Number(b.current) - Number(a.current) || (b.lastSeen ?? 0) - (a.lastSeen ?? 0));
}

/**
 * Sitzungen eines Kontos beenden – nur eigene. id = öffentliche Kennung (eine Sitzung) oder null = alle außer `keep`.
 * @returns {number} Zahl der beendeten Sitzungen
 */
function dropUserSessions(userId, id, keep = null) {
  const sessions = store.sessions();
  let n = 0;
  for (const [k, s] of Object.entries(sessions)) {
    if (!s || s.userId !== userId) continue;
    if (id ? publicId(k) !== id : s === keep) continue;
    delete sessions[k];
    n++;
  }
  if (n) store.save();
  return n;
}

/** Sitzung serverseitig löschen (z. B. wenn Discord die Freigabe widerrufen hat). */
function dropSession(s) {
  const sessions = store.sessions();
  for (const [k, v] of Object.entries(sessions)) if (v === s) delete sessions[k];
  store.save();
}

function logout(req, res, headers = {}) {
  const sid = parseCookies(req)[sessionCookie()];
  if (sid && sid.length <= 100) { delete store.sessions()[hash(sid)]; store.save(); }
  res.writeHead(200, { ...headers, 'Set-Cookie': cookie(sessionCookie(), '', { maxAge: 0 }), 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  res.end('{"ok":true}');
}

/**
 * Serverliste des Nutzers neu von Discord holen (z. B. nach dem Einladen).
 * Wirft AuthError mit code 'abgelaufen', wenn Discord die Freigabe nicht mehr anerkennt.
 */
async function refreshGuilds(s) {
  if (Date.now() - (s.guildsAt ?? 0) < 5000) return s.guilds;
  let t;
  try { t = unseal(s.tokens); } catch { return s.guilds; }   // Schlüssel nicht lesbar → letzte bekannte Liste behalten
  if (s.tokenExp < Date.now() + 60000 && t.refresh) {
    const tok = await tokenRequest({ grant_type: 'refresh_token', refresh_token: t.refresh });
    Object.assign(s, { tokens: sealTokens(tok), tokenExp: Date.now() + (Number(tok.expires_in) || 0) * 1000 });
    t = { access: tok.access_token };
  }
  s.guilds = slimGuilds(await discord('/users/@me/guilds', t.access));
  s.guildsAt = Date.now();
  store.save();
  return s.guilds;
}

module.exports = {
  enabled, login, callback, session, logout, refreshGuilds, oauthCanManage, inviteUrl, publicUrl, redirectUri, parseCookies,
  redirectWithError, dropSession, AuthError, migrateSessions, listSessions, dropUserSessions, shortUa, _seal: seal, _unseal: unseal,
  get COOKIE() { return sessionCookie(); },
};
