// Netzwerk-Helfer für Social-Media-Feeds: sicherer Abruf fremder Adressen und ein kleiner RSS/Atom-Parser.
// Adressen kommen teils von Dashboard-Nutzern → nur öffentliche Ziele (kein localhost/LAN), Größen- und Zeitlimit.
// Der Parser bekommt fremde Daten: Er arbeitet deshalb mit festen Obergrenzen und ohne Suchmuster, die bei
// präparierten Eingaben quadratisch lange brauchen (das würde den ganzen Bot für alle Server einfrieren).
const dns = require('dns');
const net = require('net');
const os = require('os');
const crypto = require('crypto');
const i18n = require('../i18n');
/** Fehler mit englischem Text + i18nKey; providers.localize(err, lang) übersetzt ihn für die Anzeige. */
function netError(key, vars) {
  const err = new Error(i18n.t('en', 'net.' + key, vars));
  err.i18nKey = 'net.' + key;
  err.i18nVars = vars;
  return err;
}


const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36 XXlcoll-Bot';
const TOTAL_TIMEOUT = 20000;      // Gesamtzeit für einen Abruf inkl. Namensauflösung und Weiterleitungen
const MAX_BYTES = 1_000_000;      // Standard-Obergrenze für Antworten

// ---------- Nur öffentliche Ziele ----------
// Sperrliste statt Textvergleich: erkennt auch IPv4-Adressen in IPv6-Schreibweise (::ffff:c0a8:b201 = 192.168.178.1).
const blocked = new net.BlockList();
for (const [a, p] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12],
  ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 3]]) blocked.addSubnet(a, p, 'ipv4');
for (const [a, p] of [['::', 96], ['64:ff9b::', 96], ['64:ff9b:1::', 48], ['100::', 64], ['2001::', 32], ['2001:db8::', 32], ['2002::', 16],
  ['fc00::', 7], ['fe80::', 10], ['fec0::', 10], ['ff00::', 8]]) blocked.addSubnet(a, p, 'ipv6');

// Eigene Netze: Im Heimnetz vergibt der Router global gültige IPv6-Adressen (2a00:…/64). Die stehen in keiner
// Sperrliste, gehören aber zum LAN (FritzBox, NAS …). Darum die Präfixe der eigenen Netzwerkkarten ebenfalls sperren –
// der Anbieter wechselt das Präfix, also alle 5 Minuten neu einlesen.
let ownNets = { list: null, at: 0 };
function ownNetworks() {
  if (ownNets.list && Date.now() - ownNets.at < 300000) return ownNets.list;
  const list = new net.BlockList();
  for (const i of Object.values(os.networkInterfaces()).flat()) {
    if (!i || i.internal || !i.cidr) continue;
    const v6 = i.family === 'IPv6' || i.family === 6;
    const prefix = Number(i.cidr.split('/')[1]);
    try { list.addSubnet(i.address.split('%')[0], v6 ? Math.min(prefix || 64, 64) : (prefix || 24), v6 ? 'ipv6' : 'ipv4'); } catch { /* ungültig */ }
  }
  ownNets = { list, at: Date.now() };
  return list;
}

/** true für alles, was kein öffentliches Internet-Ziel ist (auch für Unlesbares). */
function isPrivateIp(ip) {
  const s = String(ip).toLowerCase().replace(/^\[|\]$/g, '');
  if (s.includes('%')) return true;                       // Adressen mit Zonen-Angabe sind immer lokal
  if (net.isIPv4(s)) return blocked.check(s, 'ipv4') || ownNetworks().check(s, 'ipv4');
  if (net.isIPv6(s)) return blocked.check(s, 'ipv6') || ownNetworks().check(s, 'ipv6');
  return true;
}

const withTimeout = (promise, ms, message) => new Promise((resolve, reject) => {
  const t = setTimeout(() => reject(new Error(message)), ms);
  promise.then((v) => { clearTimeout(t); resolve(v); }, (e) => { clearTimeout(t); reject(e); });
});

/** Wirft, wenn die Adresse kein öffentliches http(s)-Ziel ist. */
async function assertPublicUrl(raw) {
  let url;
  try { url = new URL(raw); } catch { throw netError('badUrl'); }
  if (!['http:', 'https:'].includes(url.protocol)) throw netError('httpOnly');
  if (url.username || url.password) throw netError('credentials');
  if (url.port && !['80', '443'].includes(url.port)) throw netError('ports');
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (/^(localhost|.*\.localhost|.*\.local|.*\.internal|.*\.lan|.*\.home\.arpa)\.?$/i.test(host)) throw netError('local');
  const addrs = net.isIP(host) ? [{ address: host }]
    : await withTimeout(dns.promises.lookup(host, { all: true }), 8000, `${host} antwortet nicht.`).catch(() => []);
  if (!addrs.length) throw netError('unreachable', { host });
  if (addrs.some((a) => isPrivateIp(a.address))) throw netError('private');
  return url;
}

/*
 * Verbindungen für fremde Adressen: Die Prüfung oben löst den Namen auf – der eigentliche Abruf würde ihn aber ein
 * zweites Mal auflösen. Ein Angreifer kann dazwischen eine andere (interne) Adresse liefern („DNS-Rebinding“).
 * Darum prüft dieser Abruf die Adresse noch einmal genau in dem Moment, in dem die Verbindung aufgebaut wird.
 */
function safeLookup(hostname, options, callback) {
  dns.lookup(hostname, { ...options, all: true }, (err, addrs) => {
    if (err) return callback(err);
    const list = Array.isArray(addrs) ? addrs : [{ address: addrs, family: net.isIPv6(addrs) ? 6 : 4 }];
    if (!list.length || list.some((a) => isPrivateIp(a.address))) return callback(Object.assign(netError('private'), { code: 'EPRIVATE' }));
    return options?.all ? callback(null, list) : callback(null, list[0].address, list[0].family);
  });
}
let pinned = null; // { fetch, dispatcher } aus undici (kommt mit discord.js); fehlt es, bleibt nur die Vorab-Prüfung
function pinnedFetch() {
  if (pinned === null) {
    try {
      const undici = require('undici');
      pinned = { fetch: undici.fetch, dispatcher: new undici.Agent({ connect: { lookup: safeLookup, timeout: 10000 }, headersTimeout: 15000, bodyTimeout: 15000 }) };
    } catch {
      console.warn('[socials] undici nicht verfügbar – Abrufe laufen ohne Prüfung beim Verbindungsaufbau.');
      pinned = false;
    }
  }
  return pinned || null;
}

/**
 * Rohdaten abrufen (gemeinsamer Kern von getText/getBuffer). trusted = Adresse stammt aus .env (z. B. eigenes RSSHub auf
 * localhost) → keine Netz-Prüfung. Weiterleitungen werden einzeln geprüft, Antworten über maxBytes abgebrochen; für alles
 * zusammen gilt timeout. acceptType (RegExp) prüft den Content-Type vor dem Lesen des Körpers.
 * @returns {Promise<{ buffer: Buffer, type: string }>}
 */
async function fetchBody(url, { headers = {}, trusted = false, maxBytes = MAX_BYTES, method = 'GET', body, acceptType = null, timeout = TOTAL_TIMEOUT } = {}) {
  const signal = AbortSignal.timeout(timeout);
  const p = trusted ? null : pinnedFetch();
  let cur = url;
  for (let hop = 0; hop < 4; hop++) {
    if (!trusted) await assertPublicUrl(cur);
    if (signal.aborted) throw netError('timeout');
    const init = { method, body, redirect: 'manual', signal, headers: { 'User-Agent': UA, 'Accept-Language': 'de-DE,de;q=0.9,en;q=0.8', ...headers } };
    let res;
    try {
      res = p ? await p.fetch(cur, { ...init, dispatcher: p.dispatcher }) : await fetch(cur, init);
    } catch (err) {
      if (err?.cause?.code === 'EPRIVATE' || err?.code === 'EPRIVATE') throw netError('private');
      if (signal.aborted) throw netError('timeout');
      throw err;
    }
    const loc = res.headers.get('location');
    if (res.status >= 300 && res.status < 400 && loc) { await res.body?.cancel().catch(() => {}); cur = new URL(loc, cur).href; continue; }
    if (!res.ok) { await res.body?.cancel().catch(() => {}); throw netError('http', { status: res.status, host: new URL(cur).host }); }
    const type = String(res.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase();
    if (acceptType && !acceptType.test(type)) { await res.body?.cancel().catch(() => {}); throw netError('badType'); }
    const declared = Number(res.headers.get('content-length'));
    if (Number.isFinite(declared) && declared > maxBytes) { await res.body?.cancel().catch(() => {}); throw netError('tooLarge'); }
    const reader = res.body.getReader();
    const chunks = [];
    let n = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      n += value.length;
      if (n > maxBytes) { await reader.cancel().catch(() => {}); throw netError('tooLarge'); }
      chunks.push(value);
    }
    return { buffer: Buffer.concat(chunks), type };
  }
  throw netError('redirects');
}

/** Text abrufen (siehe fetchBody). */
async function getText(url, opts = {}) {
  const { buffer } = await fetchBody(url, { ...opts, acceptType: null });
  return buffer.toString('utf8');
}

const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
/**
 * Bild als Buffer abrufen – dieselben Schutzregeln wie getText (nur öffentliche Ziele, Port 80/443, Weiterleitungen
 * einzeln geprüft), höchstens 5 MB, Content-Type image/*, 15 s. Die Bildgröße in Pixeln prüft der Aufrufer vor dem Dekodieren.
 * @returns {Promise<{ buffer: Buffer, type: string }>}
 */
function getBuffer(url, { maxBytes = MAX_IMAGE_BYTES, headers = {}, timeout = 15000 } = {}) {
  return fetchBody(url, { maxBytes: Math.min(maxBytes, MAX_IMAGE_BYTES), acceptType: /^image\/[a-z0-9.+-]+$/, timeout, headers: { Accept: 'image/png,image/jpeg,image/webp,image/gif;q=0.8,*/*;q=0.1', ...headers } });
}

async function getJson(url, opts = {}) {
  const text = await getText(url, { ...opts, headers: { Accept: 'application/json', ...(opts.headers ?? {}) } });
  try { return JSON.parse(text); } catch { throw netError('badJson', { host: new URL(url).host }); }
}

// ---------- RSS / Atom ----------
const MAX_ITEMS = 50;          // mehr Beiträge je Feed werden nicht gelesen
const MAX_BLOCK = 64_000;      // Zeichen je Beitrag
const MAX_FIELD = 20_000;      // Zeichen je Textfeld vor der Bereinigung
const MAX_TAG = 2_000;         // Zeichen je öffnendem Tag (für Attribute)

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
const codePoint = (n) => (Number.isInteger(n) && n > 0 && n <= 0x10ffff && !(n >= 0xd800 && n <= 0xdfff) ? String.fromCodePoint(n) : '');
function decode(s) {
  return String(s ?? '')
    .replace(/&#x([0-9a-f]{1,8});/gi, (_, h) => codePoint(parseInt(h, 16)))
    .replace(/&#(\d{1,8});/g, (_, d) => codePoint(Number(d)))
    .replace(/&([a-z]{1,10});/gi, (m, n) => ENTITIES[n.toLowerCase()] ?? m);
}
function unwrap(s) {
  const t = s.trim();
  return t.startsWith('<![CDATA[') && t.endsWith(']]>') ? t.slice(9, -3) : decode(t);
}
/** HTML → schlichter Text (für Vorschauen). */
function stripHtml(html) {
  return decode(String(html ?? '').slice(0, MAX_FIELD).replace(/<br\s{0,5}\/?>/gi, '\n').replace(/<\/p>/gi, '\n\n').replace(/<[^<>]*>/g, ''))
    .replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim();
}

const isNameEnd = (c) => c === undefined || c === '>' || c === '/' || c === ' ' || c === '\n' || c === '\t' || c === '\r';
/** Nächstes öffnendes Tag `<name …>` ab Position `from`. `low` ist der klein geschriebene Block. */
function findOpen(low, name, from) {
  const needle = '<' + name;
  for (let i = low.indexOf(needle, from); i !== -1; i = low.indexOf(needle, i + 1)) {
    if (!isNameEnd(low[i + needle.length])) continue;
    const end = low.indexOf('>', i);
    if (end === -1) return null;
    return { start: i, end, selfClosing: low[end - 1] === '/' };
  }
  return null;
}
/** Inhalt des ersten Tags `name` (ohne Verschachtelung). */
function tag(block, name, low = block.toLowerCase()) {
  const n = name.toLowerCase();
  const open = findOpen(low, n, 0);
  if (!open || open.selfClosing) return null;
  const close = low.indexOf(`</${n}>`, open.end);
  if (close === -1) return null;
  return unwrap(block.slice(open.end + 1, Math.min(close, open.end + 1 + MAX_FIELD))).trim();
}
/** Attribut des ersten passenden Tags `name`. */
function attr(block, name, attribute, where = () => true, low = block.toLowerCase()) {
  const n = name.toLowerCase();
  let from = 0;
  for (let k = 0; k < 40; k++) {
    const open = findOpen(low, n, from);
    if (!open) return null;
    from = open.end + 1;
    const inner = block.slice(open.start + n.length + 1, Math.min(open.end, open.start + MAX_TAG));
    const attrs = Object.create(null);
    for (const a of inner.matchAll(/([\w:-]{1,40})\s{0,5}=\s{0,5}(?:"([^"]*)"|'([^']*)')/g)) attrs[a[1].toLowerCase()] = decode(a[2] ?? a[3]);
    if (attrs[attribute] && where(attrs)) return attrs[attribute];
  }
  return null;
}
const cap = (s, n) => (typeof s === 'string' && s.length > n ? s.slice(0, n) : s);
/** Kennungen bleiben kurz: überlange werden durch einen Fingerabdruck ersetzt (sie landen dauerhaft in der Datenbank). */
const shortId = (s) => (typeof s === 'string' && s.length > 200 ? 'h:' + crypto.createHash('sha1').update(s).digest('hex') : s);

/** RSS 2.0 / Atom parsen. @returns {{title, link, image, items: {id,title,url,published,text,image,author}[]}} neueste zuerst */
function parseFeed(xml) {
  xml = String(xml ?? '');
  if (!/<(rss|feed|rdf:RDF)\b/i.test(xml.slice(0, 20000))) throw netError('notFeed');
  const low = xml.toLowerCase();
  const blocks = [];
  let headEnd = -1;
  let pos = 0;
  while (blocks.length < MAX_ITEMS) {
    const a = findOpen(low, 'item', pos), b = findOpen(low, 'entry', pos);
    const open = a && b ? (a.start < b.start ? a : b) : a ?? b;
    if (!open) break;
    if (headEnd === -1) headEnd = open.start;
    const name = open === a ? 'item' : 'entry';
    if (open.selfClosing) { pos = open.end + 1; continue; }
    const close = low.indexOf(`</${name}>`, open.end);
    if (close === -1) break;
    blocks.push(xml.slice(open.end + 1, Math.min(close, open.end + 1 + MAX_BLOCK)));
    pos = close + name.length + 3;
  }
  const head = (headEnd === -1 ? xml : xml.slice(0, headEnd)).slice(0, MAX_BLOCK);
  const headLow = head.toLowerCase();

  const items = blocks.map((b) => {
    const l = b.toLowerCase();
    const url = attr(b, 'link', 'href', (x) => !x.rel || x.rel === 'alternate', l) ?? tag(b, 'link', l) ?? attr(b, 'link', 'href', undefined, l);
    const html = tag(b, 'content:encoded', l) ?? tag(b, 'content', l) ?? tag(b, 'description', l) ?? tag(b, 'summary', l) ?? tag(b, 'media:description', l) ?? '';
    const inner = decode(html).slice(0, MAX_FIELD);
    const image = attr(b, 'media:thumbnail', 'url', undefined, l) ?? attr(b, 'media:content', 'url', (x) => !x.medium || x.medium === 'image', l)
      ?? attr(b, 'enclosure', 'url', (x) => /^image\//.test(x.type ?? ''), l) ?? attr(b, 'itunes:image', 'href', undefined, l)
      ?? attr(inner, 'img', 'src') ?? attr(inner, 'video', 'poster') ?? null;
    const text = stripHtml(html);
    const rawTitle = stripHtml(tag(b, 'title', l) ?? tag(b, 'media:title', l) ?? '');
    const authorBlock = tag(b, 'author', l);
    const cleanUrl = cap(url?.trim(), 2000) || null;
    return {
      id: shortId(tag(b, 'guid', l) ?? tag(b, 'id', l) ?? cleanUrl),
      title: cap(rawTitle, 300) || text.split('\n')[0].slice(0, 200),
      url: cleanUrl,
      published: Date.parse(cap(tag(b, 'pubDate', l) ?? tag(b, 'published', l) ?? tag(b, 'updated', l) ?? tag(b, 'dc:date', l) ?? '', 100)) || 0,
      text: text.slice(0, 600),
      image: image && /^https?:\/\//.test(image) && image.length <= 2000 ? image : null,
      author: cap(stripHtml(tag(b, 'dc:creator', l) ?? (authorBlock ? tag(authorBlock, 'name') : null) ?? authorBlock ?? ''), 100) || null,
    };
  }).filter((i) => i.id);
  items.sort((a, b) => b.published - a.published);
  const imageBlock = tag(head, 'image', headLow);
  return {
    title: cap(stripHtml(tag(head, 'title', headLow) ?? ''), 300) || null,
    link: cap(attr(head, 'link', 'href', (x) => !x.rel || x.rel === 'alternate', headLow) ?? tag(head, 'link', headLow), 2000),
    image: cap((imageBlock ? tag(imageBlock, 'url') : null) ?? tag(head, 'icon', headLow) ?? tag(head, 'logo', headLow) ?? attr(head, 'itunes:image', 'href', undefined, headLow), 2000),
    items,
  };
}

module.exports = { UA, getText, getBuffer, getJson, MAX_IMAGE_BYTES, parseFeed, stripHtml, decode, isPrivateIp, assertPublicUrl, MAX_BYTES, TOTAL_TIMEOUT, _safeLookup: safeLookup };
