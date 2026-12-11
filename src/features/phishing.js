// Öffentliche Phishing-Domainlisten (Discord-Scam-Links) zusätzlich zum eigenen Scam-Filter in modules/automod.js.
// Alle 6 h von festen, vertrauenswürdigen Adressen geladen (über lib/socials/net.js getText, Größenlimit), im Speicher
// als Set gehalten und in data/phishing.json zwischengespeichert (Neustart ohne Netz → letzter Stand).
const fs = require('fs');
const path = require('path');
const store = require('../lib/store');
const net = require('../lib/socials/net');
const { cleanLog, errInfo } = require('../lib/util');

// Feste Quellen (keine Nutzereingaben). Beide getestet 09.12.2026: list.txt = eine Domain je Zeile (~37k, ~700 KB),
// domain-list.json = { "domains": [ … ] } (~22k, ~580 KB).
const SOURCES = [
  { url: 'https://raw.githubusercontent.com/Discord-AntiScam/scam-links/main/list.txt', format: 'lines' },
  { url: 'https://raw.githubusercontent.com/nikolaischunk/discord-phishing-links/main/domain-list.json', format: 'json' },
];
const REFRESH_MS = 6 * 3600000;
const MAX_BYTES = 4_000_000;        // je Quelle
const MAX_DOMAINS = 200_000;        // insgesamt
const FILE = () => path.join(store.DATA_DIR, 'phishing.json');

// Nie sperren – auch nicht, wenn eine Liste sie (versehentlich) enthält: offizielle Seiten und große Hoster, deren
// Subdomains einzelnen Leuten gehören (eine einzelne Phishing-Seite dort steht mit voller Subdomain in der Liste).
const PROTECTED = [
  'discord.com', 'discord.gg', 'discordapp.com', 'discordapp.net', 'discord.media', 'discord.new', 'discord.gift', 'discordstatus.com', 'dis.gd', 'discord.dev',
  'steampowered.com', 'steamcommunity.com', 'steamstatic.com', 's.team', 'epicgames.com', 'gog.com', 'xbox.com', 'playstation.com', 'nintendo.com',
  'google.com', 'youtube.com', 'youtu.be', 'twitch.tv', 'twitter.com', 'x.com', 'reddit.com', 'github.com', 'microsoft.com', 'apple.com',
  'github.io', 'githubusercontent.com', 'vercel.app', 'pages.dev', 'workers.dev', 'netlify.app', 'web.app', 'firebaseapp.com', 'herokuapp.com',
  'glitch.me', 'repl.co', 'onrender.com', 'blogspot.com', 'wixsite.com', 'weebly.com', 'gitbook.io', 'surge.sh', 'ngrok.io', 'ngrok-free.app',
];
const matchesDomain = (host, list) => list.some((d) => host === d || host.endsWith('.' + d));
const isProtected = (host) => matchesDomain(host, PROTECTED);

// Eine Domain: Labels aus a-z0-9-, TLD Buchstaben oder Punycode. Länge wird vorher geprüft (≤ 253) → linear.
const DOMAIN_RE = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+(?:[a-z]{2,63}|xn--[a-z0-9-]{1,59})$/;

/** Eintrag aus einer Liste → Domain oder null (ungültig, Pfad/Platzhalter, geschützt). */
function normalize(raw) {
  let d = String(raw ?? '').trim().toLowerCase();
  if (!d || d.length > 253) return null;
  if (d.endsWith('.')) d = d.slice(0, -1);
  if (d.startsWith('www.')) d = d.slice(4);
  if (d.length < 4 || !DOMAIN_RE.test(d)) return null;
  if (isProtected(d) || PROTECTED.some((p) => p.endsWith('.' + d))) return null;
  return d;
}

/** Rohtext einer Quelle → Liste von Einträgen (noch nicht normalisiert). */
function parse(text, format) {
  if (format === 'json') {
    const j = JSON.parse(text);
    const list = Array.isArray(j) ? j : Array.isArray(j?.domains) ? j.domains : [];
    return list.slice(0, MAX_DOMAINS);
  }
  return String(text).split('\n', MAX_DOMAINS);
}

let domains = new Set();
let meta = { at: 0, count: 0, sources: 0 };

function setDomains(list, at = Date.now(), sources = 0) {
  const next = new Set();
  for (const raw of list) {
    const d = normalize(raw);
    if (d) next.add(d);
    if (next.size >= MAX_DOMAINS) break;
  }
  domains = next;
  meta = { at, count: next.size, sources };
  return next.size;
}

/** Steht der Host (oder eine übergeordnete Domain davon) auf der Liste? Offizielle Domains nie. */
function isListed(host) {
  if (!domains.size || typeof host !== 'string') return false;
  let h = host.toLowerCase().replace(/\.$/, '');
  if (h.startsWith('www.')) h = h.slice(4);
  if (!h || h.length > 253 || isProtected(h)) return false;
  const parts = h.split('.');
  for (let i = 0; i < parts.length - 1; i++) if (domains.has(parts.slice(i).join('.'))) return true;
  return false;
}

function loadCache() {
  try {
    const j = JSON.parse(fs.readFileSync(FILE(), 'utf8'));
    if (Array.isArray(j?.domains)) setDomains(j.domains, Number(j.at) || 0, Number(j.sources) || 0);
  } catch { /* noch kein Zwischenspeicher */ }
}

function saveCache() {
  try {
    fs.mkdirSync(store.DATA_DIR, { recursive: true });
    const tmp = FILE() + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify({ at: meta.at, sources: meta.sources, domains: [...domains] }), { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(tmp, FILE());
  } catch (err) { console.warn('[phishing] Zwischenspeicher nicht geschrieben:', errInfo(err)); }
}

let running = false;
/** Listen neu laden. Fallen alle Quellen aus, bleibt der alte Stand. @returns Anzahl Domains */
async function refresh() {
  if (running) return meta.count;
  running = true;
  try {
    const results = await Promise.allSettled(SOURCES.map(async (s) => parse(await net.getText(s.url, { maxBytes: MAX_BYTES }), s.format)));
    const ok = results.filter((r) => r.status === 'fulfilled');
    for (const r of results) if (r.status === 'rejected') console.warn('[phishing] Quelle nicht erreichbar:', errInfo(r.reason));
    if (!ok.length) return meta.count;
    const all = ok.flatMap((r) => r.value);
    const n = setDomains(all, Date.now(), ok.length);
    if (!n) return n;
    saveCache();
    console.log(`[phishing] ${n} Domains aus ${ok.length}/${SOURCES.length} Quellen`);
    return n;
  } catch (err) {
    console.warn('[phishing] Aktualisierung fehlgeschlagen:', cleanLog(errInfo(err), 300));
    return meta.count;
  } finally { running = false; }
}

function start() {
  loadCache();
  if (Date.now() - meta.at > REFRESH_MS) refresh().catch(() => {});
  setInterval(() => refresh().catch(() => {}), REFRESH_MS).unref();
}

module.exports = {
  name: 'phishing',
  start,
  isListed, refresh, normalize, parse, setDomains, isProtected,
  status: () => ({ ...meta }),
  SOURCES, PROTECTED,
};
