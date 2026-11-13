// Netzwerk-Helfer für Social-Media-Feeds: sicherer Abruf fremder Adressen und ein kleiner RSS/Atom-Parser.
// Adressen kommen teils von Dashboard-Nutzern → nur öffentliche Ziele (kein localhost/LAN), Größen- und Zeitlimit.
const dns = require('dns').promises;
const net = require('net');

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36 XXlcoll-Bot';

function isPrivateIp(ip) {
  const s = String(ip).toLowerCase().replace(/^\[|\]$/g, '');
  if (net.isIPv4(s)) {
    const [a, b] = s.split('.').map(Number);
    return a === 0 || a === 10 || a === 127 || a >= 224 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31)
      || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || (a === 198 && (b === 18 || b === 19));
  }
  if (net.isIPv6(s)) {
    if (s === '::' || s === '::1') return true;
    const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(s);
    if (mapped) return isPrivateIp(mapped[1]);
    return /^(fc|fd|fe[89ab]|ff)/.test(s) || s.startsWith('64:ff9b:') || s.startsWith('2001:db8');
  }
  return true;
}

/** Wirft, wenn die Adresse kein öffentliches http(s)-Ziel ist. */
async function assertPublicUrl(raw) {
  let url;
  try { url = new URL(raw); } catch { throw new Error('Ungültige Adresse.'); }
  if (!['http:', 'https:'].includes(url.protocol)) throw new Error('Nur http- und https-Adressen.');
  if (url.username || url.password) throw new Error('Adressen mit Zugangsdaten sind nicht erlaubt.');
  if (url.port && !['80', '443'].includes(url.port)) throw new Error('Nur die Standard-Ports 80 und 443.');
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (/^(localhost|.*\.localhost|.*\.local|.*\.internal|.*\.lan|.*\.home\.arpa)$/i.test(host)) throw new Error('Lokale Adressen sind nicht erlaubt.');
  const addrs = net.isIP(host) ? [{ address: host }] : await dns.lookup(host, { all: true }).catch(() => []);
  if (!addrs.length) throw new Error(`${host} ist nicht erreichbar.`);
  if (addrs.some((a) => isPrivateIp(a.address))) throw new Error('Adressen im lokalen Netz sind nicht erlaubt.');
  return url;
}

/**
 * Text abrufen. trusted = Adresse stammt aus .env (z. B. eigenes RSSHub auf localhost) → keine Netz-Prüfung.
 * Weiterleitungen werden einzeln geprüft, Antworten über maxBytes abgebrochen.
 */
async function getText(url, { headers = {}, trusted = false, maxBytes = 3_000_000, method = 'GET', body } = {}) {
  let cur = url;
  for (let hop = 0; hop < 4; hop++) {
    if (!trusted) await assertPublicUrl(cur);
    const res = await fetch(cur, {
      method, body, redirect: 'manual', signal: AbortSignal.timeout(15000),
      headers: { 'User-Agent': UA, 'Accept-Language': 'de-DE,de;q=0.9,en;q=0.8', ...headers },
    });
    const loc = res.headers.get('location');
    if (res.status >= 300 && res.status < 400 && loc) { cur = new URL(loc, cur).href; continue; }
    if (!res.ok) throw new Error(`HTTP ${res.status} bei ${new URL(cur).host}`);
    const reader = res.body.getReader();
    const chunks = [];
    let n = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      n += value.length;
      if (n > maxBytes) { await reader.cancel().catch(() => {}); throw new Error('Antwort zu groß.'); }
      chunks.push(value);
    }
    return Buffer.concat(chunks).toString('utf8');
  }
  throw new Error('Zu viele Weiterleitungen.');
}

async function getJson(url, opts = {}) {
  const text = await getText(url, { ...opts, headers: { Accept: 'application/json', ...(opts.headers ?? {}) } });
  try { return JSON.parse(text); } catch { throw new Error(`Keine gültige Antwort von ${new URL(url).host}.`); }
}

// ---------- RSS / Atom ----------
const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
function decode(s) {
  return String(s ?? '')
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
    .replace(/&([a-z]+);/gi, (m, n) => ENTITIES[n.toLowerCase()] ?? m);
}
const unwrap = (s) => { const c = /^\s*<!\[CDATA\[([\s\S]*?)\]\]>\s*$/.exec(s); return c ? c[1] : decode(s); };
/** HTML → schlichter Text (für Vorschauen). */
function stripHtml(html) {
  return decode(String(html ?? '').replace(/<br\s*\/?>/gi, '\n').replace(/<\/p>/gi, '\n\n').replace(/<[^>]+>/g, ''))
    .replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim();
}
const esc = (n) => n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
function tag(block, name) {
  const m = new RegExp(`<${esc(name)}(?:\\s[^>]*)?>([\\s\\S]*?)</${esc(name)}>`, 'i').exec(block);
  return m ? unwrap(m[1]).trim() : null;
}
function attr(block, name, attribute, where = () => true) {
  for (const m of block.matchAll(new RegExp(`<${esc(name)}\\b([^>]*)/?>`, 'gi'))) {
    const attrs = Object.fromEntries([...m[1].matchAll(/([\w:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)].map((a) => [a[1].toLowerCase(), decode(a[2] ?? a[3])]));
    if (attrs[attribute] && where(attrs)) return attrs[attribute];
  }
  return null;
}

/** RSS 2.0 / Atom parsen. @returns {{title, link, image, items: {id,title,url,published,text,image,author}[]}} neueste zuerst */
function parseFeed(xml) {
  if (!/<(rss|feed|rdf:RDF)\b/i.test(xml)) throw new Error('Das ist kein RSS- oder Atom-Feed.');
  const first = xml.search(/<(item|entry)\b/i);
  const head = first === -1 ? xml : xml.slice(0, first);
  const blocks = [...xml.matchAll(/<(item|entry)\b[^>]*>([\s\S]*?)<\/\1>/gi)].map((m) => m[2]);
  const items = blocks.map((b) => {
    const url = attr(b, 'link', 'href', (a) => !a.rel || a.rel === 'alternate') ?? tag(b, 'link') ?? attr(b, 'link', 'href');
    const html = tag(b, 'content:encoded') ?? tag(b, 'content') ?? tag(b, 'description') ?? tag(b, 'summary') ?? tag(b, 'media:description') ?? '';
    const image = attr(b, 'media:thumbnail', 'url') ?? attr(b, 'media:content', 'url', (a) => !a.medium || a.medium === 'image')
      ?? attr(b, 'enclosure', 'url', (a) => /^image\//.test(a.type ?? '')) ?? attr(b, 'itunes:image', 'href')
      ?? /<img[^>]+src=["']([^"']+)["']/i.exec(decode(html))?.[1] ?? /<video[^>]+poster=["']([^"']+)["']/i.exec(decode(html))?.[1] ?? null;
    const text = stripHtml(html);
    const rawTitle = stripHtml(tag(b, 'title') ?? tag(b, 'media:title') ?? '');
    return {
      id: tag(b, 'guid') ?? tag(b, 'id') ?? url,
      title: rawTitle || text.split('\n')[0].slice(0, 200),
      url: url?.trim() || null,
      published: Date.parse(tag(b, 'pubDate') ?? tag(b, 'published') ?? tag(b, 'updated') ?? tag(b, 'dc:date') ?? '') || 0,
      text: text.slice(0, 600),
      image: image && /^https?:\/\//.test(image) ? image : null,
      author: stripHtml(tag(b, 'dc:creator') ?? tag(tag(b, 'author') ?? '', 'name') ?? tag(b, 'author') ?? '') || null,
    };
  }).filter((i) => i.id);
  items.sort((a, b) => b.published - a.published);
  return {
    title: stripHtml(tag(head, 'title') ?? '') || null,
    link: attr(head, 'link', 'href', (a) => !a.rel || a.rel === 'alternate') ?? tag(head, 'link'),
    image: tag(tag(head, 'image') ?? '', 'url') ?? tag(head, 'icon') ?? tag(head, 'logo') ?? attr(head, 'itunes:image', 'href'),
    items,
  };
}

module.exports = { UA, getText, getJson, parseFeed, stripHtml, decode, isPrivateIp, assertPublicUrl };
