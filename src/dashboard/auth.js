// Anmeldung im Dashboard mit dem eigenen Discord-Konto (OAuth2, Scopes identify + guilds).
// Sitzungen: zufällige ID im HttpOnly-Cookie, gespeichert wird nur ihr SHA-256-Hash.
const crypto = require('crypto');
const { PermissionsBitField } = require('discord.js');
const store = require('../lib/store');
const { BOT_PERMISSION_FLAGS } = require('../lib/permissions');
const dash = require('./key');

const API = 'https://discord.com/api/v10';
const SESSION_DAYS = 7;
const COOKIE = 'xxl_sid';
const STATE_COOKIE = 'xxl_state';
const MANAGE_GUILD = 0x20n;
const ADMINISTRATOR = 0x8n;
const pendingStates = new Map(); // state → Ablaufzeit

const hash = (s) => crypto.createHash('sha256').update(s).digest('hex');
const clientId = () => process.env.CLIENT_ID?.trim();
const secret = () => process.env.DISCORD_CLIENT_SECRET?.trim();
const enabled = () => Boolean(clientId() && secret() && !secret().startsWith('HIER_'));
const publicUrl = () => (process.env.DASHBOARD_URL?.trim() || `http://localhost:${dash.port()}`).replace(/\/+$/, '');
const redirectUri = () => `${publicUrl()}/auth/callback`;
const secure = () => publicUrl().startsWith('https://');

function parseCookies(req) {
  const out = {};
  for (const part of (req.headers.cookie ?? '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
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

async function discord(path, token, init = {}) {
  const res = await fetch(API + path, {
    ...init,
    headers: { Authorization: `Bearer ${token}`, 'User-Agent': 'XXlcoll-Bot-Dashboard (1.0)', ...(init.headers ?? {}) },
    signal: AbortSignal.timeout(15000),
  });
  if (res.status === 429) {
    const body = await res.json().catch(() => ({}));
    throw new Error(`Discord bremst gerade (bitte in ${Math.ceil(body.retry_after ?? 5)} s erneut versuchen).`);
  }
  if (!res.ok) throw new Error(`Discord antwortet mit ${res.status}`);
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
    if (data.error === 'invalid_client') throw new Error('Client-Secret ist falsch (DISCORD_CLIENT_SECRET in .env prüfen).');
    if (data.error === 'invalid_grant') throw new Error('Anmeldung abgelaufen – bitte erneut versuchen. Falls es wiederholt auftritt: Redirect-URL im Developer Portal prüfen.');
    throw new Error(`Token-Anfrage fehlgeschlagen (${data.error ?? res.status})`);
  }
  return data;
}

const slimGuilds = (list) => list.map((g) => ({ id: g.id, name: g.name, icon: g.icon, owner: g.owner, permissions: g.permissions }));

/** GET /auth/login → weiter zu Discord */
function login(res) {
  const state = crypto.randomBytes(18).toString('base64url');
  pendingStates.set(state, Date.now() + 10 * 60000);
  for (const [s, exp] of pendingStates) if (exp < Date.now()) pendingStates.delete(s);
  const u = new URL('https://discord.com/oauth2/authorize');
  u.searchParams.set('client_id', clientId());
  u.searchParams.set('redirect_uri', redirectUri());
  u.searchParams.set('response_type', 'code');
  u.searchParams.set('scope', 'identify guilds');
  u.searchParams.set('state', state);
  u.searchParams.set('prompt', 'none');
  res.writeHead(302, { Location: u.toString(), 'Set-Cookie': cookie(STATE_COOKIE, state, { maxAge: 600, path: '/auth' }), 'Cache-Control': 'no-store' });
  res.end();
}

function redirectWithError(res, message) {
  res.writeHead(302, { Location: `/#/login?fehler=${encodeURIComponent(message)}`, 'Set-Cookie': cookie(STATE_COOKIE, '', { maxAge: 0, path: '/auth' }) });
  res.end();
}

/** GET /auth/callback?code&state */
async function callback(req, res, url) {
  const state = url.searchParams.get('state');
  const code = url.searchParams.get('code');
  if (url.searchParams.get('error')) return redirectWithError(res, 'Anmeldung bei Discord abgebrochen.');
  const exp = pendingStates.get(state);
  if (!state || !code || !exp || exp < Date.now() || parseCookies(req)[STATE_COOKIE] !== state) {
    return redirectWithError(res, 'Anmeldung ungültig oder abgelaufen – bitte erneut versuchen.');
  }
  pendingStates.delete(state);
  try {
    const tok = await tokenRequest({ grant_type: 'authorization_code', code, redirect_uri: redirectUri() });
    const [user, guilds] = await Promise.all([discord('/users/@me', tok.access_token), discord('/users/@me/guilds', tok.access_token)]);
    const sid = crypto.randomBytes(32).toString('base64url');
    const now = Date.now();
    const sessions = store.sessions();
    for (const [k, s] of Object.entries(sessions)) if (s.exp < now) delete sessions[k];
    sessions[hash(sid)] = {
      userId: user.id,
      user: { id: user.id, username: user.username, globalName: user.global_name ?? null, avatar: user.avatar },
      guilds: slimGuilds(guilds),
      token: tok.access_token, refresh: tok.refresh_token, tokenExp: now + tok.expires_in * 1000,
      created: now, exp: now + SESSION_DAYS * 86400000, guildsAt: now,
    };
    store.save();
    console.log(`[dashboard] Anmeldung: ${user.username} (${user.id})`);
    res.writeHead(302, {
      Location: '/#/servers',
      'Set-Cookie': [cookie(COOKIE, sid, { maxAge: SESSION_DAYS * 86400 }), cookie(STATE_COOKIE, '', { maxAge: 0, path: '/auth' })],
      'Cache-Control': 'no-store',
    });
    res.end();
  } catch (err) {
    console.warn('[dashboard] OAuth fehlgeschlagen:', err.message);
    redirectWithError(res, err.message);
  }
}

/** Sitzung zum Cookie der Anfrage (oder null) */
function session(req) {
  const sid = parseCookies(req)[COOKIE];
  if (!sid) return null;
  const s = store.sessions()[hash(sid)];
  if (!s || s.exp < Date.now()) return null;
  return s;
}

function logout(req, res) {
  const sid = parseCookies(req)[COOKIE];
  if (sid) { delete store.sessions()[hash(sid)]; store.save(); }
  res.writeHead(200, { 'Set-Cookie': cookie(COOKIE, '', { maxAge: 0 }), 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  res.end('{"ok":true}');
}

/** Serverliste des Nutzers neu von Discord holen (z. B. nach dem Einladen). */
async function refreshGuilds(s) {
  if (Date.now() - (s.guildsAt ?? 0) < 5000) return s.guilds;
  if (s.tokenExp < Date.now() + 60000 && s.refresh) {
    const tok = await tokenRequest({ grant_type: 'refresh_token', refresh_token: s.refresh });
    Object.assign(s, { token: tok.access_token, refresh: tok.refresh_token, tokenExp: Date.now() + tok.expires_in * 1000 });
  }
  s.guilds = slimGuilds(await discord('/users/@me/guilds', s.token));
  s.guildsAt = Date.now();
  store.save();
  return s.guilds;
}

/** Hat der Nutzer laut Discord „Server verwalten“ (oder Admin/Eigentümer)? */
function oauthCanManage(g) {
  const p = BigInt(g.permissions ?? 0);
  return g.owner || (p & ADMINISTRATOR) === ADMINISTRATOR || (p & MANAGE_GUILD) === MANAGE_GUILD;
}

module.exports = {
  enabled, login, callback, session, logout, refreshGuilds, oauthCanManage, inviteUrl, publicUrl, redirectUri, parseCookies, COOKIE,
};
