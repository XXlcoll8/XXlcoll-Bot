// Begrüßungs-/Abschiedskarte als Bild (PNG): eigener Hintergrund (Thema, Server-Banner oder https-Bild), runder Avatar,
// Überschrift, Name, Untertitel. Gezeichnet mit @napi-rs/canvas (vorgebaute Binärdateien, siehe AGENTS.md „Regeln“).
// Schriften liegen in src/assets/fonts (OFL, Lizenzen daneben, Nachweis in CREDITS.md).
//
// Sicherheit: Fremde Bilder nur über net.getBuffer (gleiche Sperren wie getText: kein LAN/localhost, Port 80/443,
// Weiterleitungen einzeln geprüft, 5 MB, image/*). Vor dem Dekodieren werden Format und Pixelmaße aus dem Dateikopf
// gelesen (höchstens 4096 × 4096) – sonst könnte ein kleines PNG mit riesigen Maßen Hunderte MB Speicher belegen.
// Nutzertexte werden bereinigt (Steuer-/Richtungszeichen, Zalgo), gemessen, verkleinert und notfalls mit … gekürzt.
const path = require('path');
const fs = require('fs');
const i18n = require('./i18n');

const W = 1100;
const H = 400;
const MAX_PNG = 1024 * 1024 - 1;   // Ergebnis unter 1 MB
const MAX_DIM = 4096;
const THEMES = ['aurora', 'midnight', 'minimal', 'neon'];
const MODES = ['image', 'embed'];
const MAX_URL = 500;
const MAX_HEADLINE = 60;
const MAX_SUBTITLE = 120;
const DEFAULT_ACCENT = 0x8b5cf6;
const FONT_DIR = path.join(__dirname, '..', 'assets', 'fonts');

// ---------- Canvas + Schriften (einmalig, faul geladen: fehlt das Paket, wirft render() und der Aufrufer fällt zurück) ----------
let canvasLib = null;
function lib() {
  if (canvasLib) return canvasLib;
  canvasLib = require('@napi-rs/canvas');
  registerFonts(canvasLib.GlobalFonts);
  return canvasLib;
}

/** Je Datei ein eigener Familienname: Skia wählt bei gleichem Namen sonst nur eine Datei (Gewicht/Teilmenge gehen verloren). */
const FAMILY = { bold: [], medium: [], emoji: [] };
function registerFonts(GlobalFonts) {
  const files = fs.existsSync(FONT_DIR) ? fs.readdirSync(FONT_DIR).filter((f) => f.endsWith('.woff2')).sort() : [];
  const order = (f) => (f.startsWith('outfit-latin-') && !f.includes('-ext-') ? 0 : f.startsWith('outfit') ? 1 : f.startsWith('noto-sans-latin-') && !f.includes('-ext-') ? 2 : 3);
  for (const f of files.sort((a, b) => order(a) - order(b) || a.localeCompare(b))) {
    const alias = 'XXL ' + f.replace(/\.woff2$/, '');
    if (!GlobalFonts.registerFromPath(path.join(FONT_DIR, f), alias)) continue;
    if (f.startsWith('noto-emoji')) FAMILY.emoji.push(alias);
    else if (/-(700|800)-normal/.test(f)) FAMILY.bold.push(alias);
    else FAMILY.medium.push(alias);
  }
}
const stack = (kind) => [...FAMILY[kind], ...FAMILY.emoji, 'sans-serif'].map((f) => (f === 'sans-serif' ? f : `"${f}"`)).join(', ');
const font = (kind, size) => `${size}px ${stack(kind)}`;

// ---------- Farben ----------
const rgbOf = (n) => [(n >> 16) & 255, (n >> 8) & 255, n & 255];
const css = ([r, g, b], a = 1) => `rgba(${Math.round(r)}, ${Math.round(g)}, ${Math.round(b)}, ${a})`;
const mix = (a, b, t) => a.map((v, i) => v + (b[i] - v) * t);
const luminance = ([r, g, b]) => {
  const ch = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
  return 0.2126 * ch(r) + 0.7152 * ch(g) + 0.0722 * ch(b);
};
function toHsl([r, g, b]) {
  r /= 255; g /= 255; b /= 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b);
  let h = 0, s = 0;
  const l = (max + min) / 2;
  if (max !== min) {
    const d = max - min;
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    h = max === r ? (g - b) / d + (g < b ? 6 : 0) : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
    h *= 60;
  }
  return [h, s, l];
}
function fromHsl([h, s, l]) {
  h = ((h % 360) + 360) % 360 / 360;
  if (!s) return [l * 255, l * 255, l * 255];
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s, p = 2 * l - q;
  const f = (t) => { t = (t + 1) % 1; return t < 1 / 6 ? p + (q - p) * 6 * t : t < 1 / 2 ? q : t < 2 / 3 ? p + (q - p) * (2 / 3 - t) * 6 : p; };
  return [f(h + 1 / 3) * 255, f(h) * 255, f(h - 1 / 3) * 255];
}
/** Farbton verschieben, Sättigung/Helligkeit in sinnvollen Grenzen halten (auch graue Server-Farben ergeben ein Leuchten). */
function shift(rgb, deg, { s = null, l = null } = {}) {
  const [h, sat, lig] = toHsl(rgb);
  return fromHsl([h + deg, s ?? Math.max(sat, 0.55), l ?? Math.min(Math.max(lig, 0.45), 0.65)]);
}
/** Akzent für dunkle Flächen: nicht zu dunkel. */
const onDark = (rgb) => (luminance(rgb) < 0.12 ? fromHsl([toHsl(rgb)[0], Math.max(toHsl(rgb)[1], 0.5), 0.62]) : rgb);
/** Akzent für helle Flächen: dunkel genug für Text (Kontrast ≥ ~4.5 zu Weiß). */
function onLight(rgb) {
  let c = rgb;
  for (let k = 0; k < 12 && luminance(c) > 0.18; k++) c = mix(c, [0, 0, 0], 0.12);
  return c;
}

// ---------- Text ----------
const seg = new Intl.Segmenter('en', { granularity: 'grapheme' });
const graphemes = (s) => [...seg.segment(s)].map((x) => x.segment);

/** Steuer-, Richtungs- und unsichtbare Zeichen raus, Zalgo begrenzen, „𝓕𝓪𝓷𝓬𝔂“-Buchstaben → normale (NFKC). */
function cleanText(raw, max = 200) {
  const s = String(raw ?? '').slice(0, max * 4).normalize('NFKC')
    .replace(/[\u0000-\u001f\u007f-\u009f­؜ᅟᅠ᠎​‌‎‏‪-‮⁠-⁤⁦-⁯ㅤ︀-︎﻿ﾠ]/g, '')
    .replace(/(\p{M}{2})\p{M}+/gu, '$1')
    .replace(/\s+/g, ' ')
    .trim();
  return graphemes(s).slice(0, max).join('');
}

/** Zeichen, für die eine mitgelieferte Schrift da ist (Latein, Griechisch, Kyrillisch, Satzzeichen, Emoji). */
function supportedChar(ch) {
  const cp = ch.codePointAt(0);
  if (cp < 0x0250 || (cp >= 0x1e00 && cp <= 0x1fff) || (cp >= 0x2000 && cp <= 0x215f) || (cp >= 0x2190 && cp <= 0x21ff)) return true;
  if (cp === 0x200d || cp === 0xfe0f || cp === 0x20e3 || (cp >= 0xe0020 && cp <= 0xe007f)) return true;
  return /[\p{Script=Latin}\p{Script=Greek}\p{Script=Cyrillic}\p{M}\p{Extended_Pictographic}\p{Emoji_Component}]/u.test(ch);
}
const fullySupported = (s) => [...s].every(supportedChar);
const stripUnsupported = (s) => [...s].filter(supportedChar).join('').replace(/\s+/g, ' ').trim();

/** Anzeigename für die Karte: erster Kandidat, der vollständig darstellbar ist; sonst der Rest ohne fremde Zeichen. */
function pickName(candidates, fallback) {
  const clean = candidates.map((c) => cleanText(c, 64)).filter(Boolean);
  for (const c of clean) if (fullySupported(c) && /[\p{L}\p{N}\p{Extended_Pictographic}]/u.test(c)) return c;
  for (const c of clean) { const s = stripUnsupported(c); if (/[\p{L}\p{N}]/u.test(s)) return s; }
  return fallback;
}

function measure(ctx, text, spacing = 0) {
  ctx.letterSpacing = `${spacing}px`;
  return ctx.measureText(text).width;
}

/**
 * Text einpassen: Größe von size bis min verkleinern; passt er dann noch nicht, Graphem-genau mit … kürzen.
 * @returns {{ text: string, size: number, width: number }}
 */
function fit(ctx, text, { kind = 'bold', size, min, maxWidth, spacing = 0 }) {
  let s = size;
  for (; s >= min; s -= 2) {
    ctx.font = font(kind, s);
    const w = measure(ctx, text, spacing);
    if (w <= maxWidth) return { text, size: s, width: w };
  }
  s = min;
  ctx.font = font(kind, s);
  const g = graphemes(text);
  let lo = 0, hi = g.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (measure(ctx, g.slice(0, mid).join('').trimEnd() + '…', spacing) <= maxWidth) lo = mid; else hi = mid - 1;
  }
  const out = g.slice(0, lo).join('').trimEnd() + '…';
  return { text: out, size: s, width: measure(ctx, out, spacing) };
}

function drawText(ctx, t, x, y, { kind = 'bold', color, spacing = 0, align = 'left', stroke = null, shadow = null }) {
  ctx.save();
  ctx.font = font(kind, t.size);
  ctx.letterSpacing = `${spacing}px`;
  ctx.textBaseline = 'alphabetic';
  // letterSpacing hängt auch hinter das letzte Zeichen Abstand an → bei Zentrierung ausgleichen
  const w = t.width - (spacing > 0 ? spacing : 0);
  const left = align === 'center' ? x - w / 2 : align === 'right' ? x - w : x;
  ctx.textAlign = 'left';
  if (shadow) { ctx.shadowColor = shadow.color; ctx.shadowBlur = shadow.blur; ctx.shadowOffsetY = shadow.y ?? 0; }
  if (stroke) { ctx.lineWidth = stroke.width; ctx.strokeStyle = stroke.color; ctx.lineJoin = 'round'; ctx.strokeText(t.text, left, y); }
  if (color) { ctx.fillStyle = color; ctx.fillText(t.text, left, y); }
  ctx.restore();
}

// ---------- Bilder: Format/Maße prüfen, sicher laden, zwischenspeichern ----------
/** Format und Pixelmaße aus dem Dateikopf (PNG, JPEG, GIF, WebP). null = unbekannt/kaputt. */
function sniffImage(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 24) return null;
  if (buf.readUInt32BE(0) === 0x89504e47 && buf.toString('ascii', 12, 16) === 'IHDR') return { type: 'png', w: buf.readUInt32BE(16), h: buf.readUInt32BE(20) };
  if (buf.toString('ascii', 0, 4) === 'GIF8') return { type: 'gif', w: buf.readUInt16LE(6), h: buf.readUInt16LE(8) };
  if (buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP' && buf.length >= 30) {
    const chunk = buf.toString('ascii', 12, 16);
    if (chunk === 'VP8 ') return { type: 'webp', w: buf.readUInt16LE(26) & 0x3fff, h: buf.readUInt16LE(28) & 0x3fff };
    if (chunk === 'VP8L') { const b = buf.readUInt32LE(21); return { type: 'webp', w: (b & 0x3fff) + 1, h: ((b >>> 14) & 0x3fff) + 1 }; }
    if (chunk === 'VP8X') return { type: 'webp', w: 1 + buf.readUIntLE(24, 3), h: 1 + buf.readUIntLE(27, 3) };
    return null;
  }
  if (buf[0] === 0xff && buf[1] === 0xd8) {
    let i = 2;
    for (let n = 0; n < 500 && i + 9 < buf.length; n++) {
      if (buf[i] !== 0xff) return null;
      const m = buf[i + 1];
      if (m === 0xff) { i++; continue; }
      if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) return { type: 'jpeg', w: buf.readUInt16BE(i + 7), h: buf.readUInt16BE(i + 5) };
      if (m === 0xd8 || (m >= 0xd0 && m <= 0xd7) || m === 0x01) { i += 2; continue; }
      i += 2 + buf.readUInt16BE(i + 2);
    }
  }
  return null;
}

/** Buffer → Bild, nur bekannte Formate bis MAX_DIM × MAX_DIM. Wirft sonst. */
async function decodeImage(buf) {
  const info = sniffImage(buf);
  if (!info) throw new Error('unbekanntes Bildformat');
  if (!info.w || !info.h || info.w > MAX_DIM || info.h > MAX_DIM) throw new Error(`Bild zu groß (${info.w}×${info.h})`);
  return lib().loadImage(buf);
}

let fetcher = null;   // (url) → Promise<{ buffer }>; Standard: net.getBuffer, in Tests ersetzbar
const fetchImage = (url) => (fetcher ?? require('./socials/net').getBuffer)(url);

const CACHE_MS = 10 * 60000;
const FAIL_MS = 2 * 60000;
const avatarCache = new Map();   // url → { at, buf | null }
const bgCache = new Map();       // url → { at, canvas | null } – fertig zugeschnitten (W × H), nie das Originalbild
function cacheGet(map, key, okMs = CACHE_MS) {
  const hit = map.get(key);
  if (!hit) return undefined;
  if (Date.now() - hit.at > (hit.value === null ? FAIL_MS : okMs)) { map.delete(key); return undefined; }
  return hit.value;
}
function cacheSet(map, key, value, max) {
  if (map.size >= max) map.delete(map.keys().next().value);
  map.set(key, { at: Date.now(), value });
}

/** https-Adresse für Hintergründe: nur https, ohne Zugangsdaten/Leerzeichen, ≤ 500 Zeichen. Sonst null. */
function httpsUrl(raw) {
  if (typeof raw !== 'string') return null;
  const s = raw.trim();
  if (!s || s.length > MAX_URL || /\s/.test(s)) return null;
  try {
    const u = new URL(s);
    return u.protocol === 'https:' && u.hostname && !u.username && !u.password && u.href.length <= MAX_URL ? u.href : null;
  } catch { return null; }
}
/** Einstellung „background“: null (Thema), 'banner' (Server-Banner) oder https-Adresse. undefined = ungültig. */
function cleanBackground(raw) {
  if (raw === null || raw === undefined || raw === '' || raw === '-') return null;
  if (raw === 'banner') return 'banner';
  return httpsUrl(raw) ?? undefined;
}

/** Avatar laden (kurz zwischengespeichert). null bei Fehler → Platzhalter mit Anfangsbuchstaben. */
async function loadAvatar(url, buffer) {
  try {
    if (buffer) return await decodeImage(buffer);
    if (!url) return null;
    let buf = cacheGet(avatarCache, url);
    if (buf === undefined) {
      buf = await fetchImage(url).then((r) => r.buffer).catch(() => null);
      if (buf && !sniffImage(buf)) buf = null;
      cacheSet(avatarCache, url, buf, 300);
    }
    return buf ? await decodeImage(buf) : null;
  } catch { return null; }
}

/** Hintergrund laden und auf W × H zuschneiden (cover). Wirft bei unsicherer/ungültiger Adresse oder kaputtem Bild. */
async function loadBackground(url) {
  const clean = httpsUrl(url);
  if (!clean) throw new Error('nur https-Adressen');
  const hit = cacheGet(bgCache, clean);
  if (hit) return hit;
  if (hit === null) throw new Error('Hintergrund zuletzt nicht ladbar');
  try {
    const { buffer } = await fetchImage(clean);
    const img = await decodeImage(buffer);
    const c = lib().createCanvas(W, H);
    const ctx = c.getContext('2d');
    const scale = Math.max(W / img.width, H / img.height);
    const dw = img.width * scale, dh = img.height * scale;
    ctx.drawImage(img, (W - dw) / 2, (H - dh) / 2, dw, dh);
    cacheSet(bgCache, clean, c, 12);
    return c;
  } catch (err) {
    cacheSet(bgCache, clean, null, 12);
    throw err;
  }
}

// ---------- Zeichenhilfen ----------
function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}
function glow(ctx, x, y, r, rgb, alpha) {
  const g = ctx.createRadialGradient(x, y, 0, x, y, r);
  g.addColorStop(0, css(rgb, alpha));
  g.addColorStop(0.45, css(rgb, alpha * 0.45));
  g.addColorStop(1, css(rgb, 0));
  ctx.fillStyle = g;
  ctx.fillRect(x - r, y - r, r * 2, r * 2);
}
/** Runder Avatar (cover) oder Platzhalter mit Anfangsbuchstaben. */
function drawAvatar(ctx, img, cx, cy, r, accent, initial) {
  ctx.save();
  ctx.beginPath();
  ctx.arc(cx, cy, r, 0, Math.PI * 2);
  ctx.closePath();
  ctx.clip();
  if (img) {
    const s = Math.max((2 * r) / img.width, (2 * r) / img.height);
    ctx.drawImage(img, cx - (img.width * s) / 2, cy - (img.height * s) / 2, img.width * s, img.height * s);
  } else {
    const g = ctx.createLinearGradient(cx - r, cy - r, cx + r, cy + r);
    g.addColorStop(0, css(shift(accent, -20)));
    g.addColorStop(1, css(shift(accent, 35)));
    ctx.fillStyle = g;
    ctx.fillRect(cx - r, cy - r, 2 * r, 2 * r);
    ctx.fillStyle = 'rgba(255,255,255,0.92)';
    ctx.font = font('bold', Math.round(r * 0.95));
    ctx.letterSpacing = '0px';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(initial, cx, cy + r * 0.04);
  }
  ctx.restore();
}
function ring(ctx, cx, cy, r, width, style, shadow = null) {
  ctx.save();
  if (shadow) { ctx.shadowColor = shadow.color; ctx.shadowBlur = shadow.blur; }
  ctx.beginPath();
  ctx.arc(cx, cy, r, 0, Math.PI * 2);
  ctx.lineWidth = width;
  ctx.strokeStyle = style;
  ctx.stroke();
  ctx.restore();
}
function conicRing(ctx, cx, cy, colors) {
  const g = ctx.createConicGradient(-Math.PI / 2, cx, cy);
  colors.forEach((c, i) => g.addColorStop(i / (colors.length - 1), c));
  return g;
}
function darken(ctx, alpha) {
  if (alpha <= 0) return;
  ctx.fillStyle = `rgba(0,0,0,${alpha})`;
  ctx.fillRect(0, 0, W, H);
}
/** Feines Rauschen gegen Farbstreifen in großen Verläufen (deterministisch, damit Tests stabil sind). */
function grain(ctx, alpha = 0.035) {
  let seed = 7;
  const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
  for (let k = 0; k < 2600; k++) {
    ctx.fillStyle = rnd() > 0.5 ? `rgba(255,255,255,${alpha})` : `rgba(0,0,0,${alpha * 1.4})`;
    ctx.fillRect(rnd() * W, rnd() * H, 1.4, 1.4);
  }
}

/**
 * Zeilen senkrecht mittig stapeln. parts = [{ h: Höhe über der Grundlinie bzw. Blockhöhe, gap: Abstand danach }].
 * @returns {number[]} y je Teil (Grundlinie bei Text = oberer Rand + h)
 */
function stackY(parts, center = H / 2) {
  const total = parts.reduce((n, p, i) => n + p.h + (i < parts.length - 1 ? p.gap ?? 0 : 0), 0);
  let y = center - total / 2;
  return parts.map((p) => { const base = y + p.h; y = base + (p.gap ?? 0); return base; });
}
const capH = (size) => size * 0.72;

// ---------- Themen ----------
// Jedes Thema bekommt d = { accent (rgb), bg (Canvas|null), overlay (0–0.8), avatar (Bild|null), initial, headline, name, subtitle }.

function aurora(ctx, d) {
  const a = onDark(d.accent);
  const b = shift(a, 48), c = shift(a, -42);
  ctx.fillStyle = css(mix(a, [6, 6, 14], 0.9));
  ctx.fillRect(0, 0, W, H);
  if (d.bg) { ctx.drawImage(d.bg, 0, 0); darken(ctx, d.overlay); }
  const k = d.bg ? 0.65 : 1;
  ctx.save();
  ctx.globalCompositeOperation = 'screen';
  glow(ctx, W * 0.80, -30, 470, a, 0.62 * k);
  glow(ctx, W * 1.02, H + 40, 400, b, 0.50 * k);
  glow(ctx, W * 0.42, H + 150, 420, c, 0.34 * k);
  glow(ctx, 210, 200, 260, a, 0.30 * k);
  ctx.restore();
  // weicher Verlauf links, damit Text auf jedem Hintergrund lesbar bleibt
  const shade = ctx.createLinearGradient(0, 0, W, 0);
  shade.addColorStop(0, `rgba(4,4,10,${d.bg ? 0.72 : 0.55})`);
  shade.addColorStop(0.62, `rgba(4,4,10,${d.bg ? 0.45 : 0.18})`);
  shade.addColorStop(1, `rgba(4,4,10,${d.bg ? 0.2 : 0})`);
  ctx.fillStyle = shade;
  ctx.fillRect(0, 0, W, H);
  grain(ctx);

  const cx = 205, cy = 200, r = 116;
  ring(ctx, cx, cy, r + 15, 7, conicRing(ctx, cx, cy, [css(a), css(b), css(c), css(a)]), { color: css(a, 0.85), blur: 36 });
  ring(ctx, cx, cy, r + 4, 8, 'rgba(8,8,16,0.9)');
  drawAvatar(ctx, d.avatar, cx, cy, r, a, d.initial);

  const x = 384, maxW = W - x - 64;
  const head = fit(ctx, d.headline, { size: 30, min: 18, maxWidth: maxW, spacing: 9 });
  const name = fit(ctx, d.name, { size: 80, min: 44, maxWidth: maxW });
  const sub = fit(ctx, d.subtitle, { kind: 'medium', size: 31, min: 20, maxWidth: maxW });
  const [headY, nameY, barY, subY] = stackY([
    { h: capH(head.size), gap: 22 + name.size * 0.04 }, { h: capH(name.size) + 2, gap: 12 + name.size * 0.2 }, { h: 6, gap: 30 }, { h: capH(sub.size) },
  ], 204);
  drawText(ctx, head, x, headY, { color: css(mix(a, [255, 255, 255], 0.62)), spacing: 9, shadow: d.bg ? { color: 'rgba(0,0,0,0.5)', blur: 10 } : null });
  drawText(ctx, name, x - 2, nameY, { color: '#ffffff', shadow: { color: 'rgba(0,0,0,0.4)', blur: 18, y: 4 } });
  const bar = ctx.createLinearGradient(x, 0, x + 96, 0);
  bar.addColorStop(0, css(a));
  bar.addColorStop(1, css(b));
  ctx.fillStyle = bar;
  roundRect(ctx, x + 1, barY - 6, 96, 6, 3);
  ctx.fill();
  drawText(ctx, sub, x, subY, { kind: 'medium', color: 'rgba(255,255,255,0.78)', shadow: d.bg ? { color: 'rgba(0,0,0,0.5)', blur: 10 } : null });
}

function midnight(ctx, d) {
  const a = onDark(d.accent);
  if (d.bg) { ctx.drawImage(d.bg, 0, 0); darken(ctx, d.overlay * 0.6); }
  else {
    const g = ctx.createLinearGradient(0, 0, W, H);
    g.addColorStop(0, css(mix(a, [10, 14, 30], 0.8)));
    g.addColorStop(1, '#070a16');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, W, H);
    glow(ctx, 130, 40, 380, a, 0.55);
    glow(ctx, W - 120, H - 10, 360, shift(a, 160, { l: 0.55 }), 0.38);
    // große, ruhige Kreise als Struktur hinter dem Glas
    ctx.save();
    ctx.strokeStyle = 'rgba(255,255,255,0.07)';
    ctx.lineWidth = 2;
    for (const [x, y, r] of [[W - 210, 200, 150], [W - 210, 200, 230], [W - 210, 200, 310]]) { ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.stroke(); }
    ctx.restore();
  }
  // Glasfläche: unscharfe Kopie des Hintergrunds, heller Schleier, feiner Rand
  const px = 38, py = 38, pw = W - 76, ph = H - 76, pr = 30;
  const copy = lib().createCanvas(W, H);
  copy.getContext('2d').drawImage(ctx.canvas, 0, 0);
  ctx.save();
  ctx.shadowColor = 'rgba(0,0,0,0.45)';
  ctx.shadowBlur = 40;
  ctx.shadowOffsetY = 12;
  roundRect(ctx, px, py, pw, ph, pr);
  ctx.fillStyle = 'rgba(10,12,24,0.35)';
  ctx.fill();
  ctx.restore();
  ctx.save();
  roundRect(ctx, px, py, pw, ph, pr);
  ctx.clip();
  ctx.filter = 'blur(22px)';
  ctx.drawImage(copy, 0, 0);
  ctx.filter = 'none';
  ctx.fillStyle = d.bg ? `rgba(12,14,28,${0.42 + d.overlay * 0.4})` : 'rgba(14,18,36,0.42)';
  ctx.fillRect(px, py, pw, ph);
  const sheen = ctx.createLinearGradient(px, py, px + pw * 0.6, py + ph);
  sheen.addColorStop(0, 'rgba(255,255,255,0.13)');
  sheen.addColorStop(0.5, 'rgba(255,255,255,0.03)');
  sheen.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = sheen;
  ctx.fillRect(px, py, pw, ph);
  ctx.restore();
  ctx.save();
  roundRect(ctx, px + 0.75, py + 0.75, pw - 1.5, ph - 1.5, pr);
  ctx.lineWidth = 1.5;
  ctx.strokeStyle = 'rgba(255,255,255,0.20)';
  ctx.stroke();
  ctx.restore();

  // Avatar rechts, Text links
  const cx = W - 190, cy = 200, r = 104;
  glow(ctx, cx, cy, 190, a, 0.40);
  ring(ctx, cx, cy, r + 10, 3, css(a, 0.9));
  ring(ctx, cx, cy, r + 3, 6, 'rgba(255,255,255,0.95)');
  drawAvatar(ctx, d.avatar, cx, cy, r, a, d.initial);

  const x = 100, maxW = cx - r - 50 - x;
  // Überschrift als Pille
  const head = fit(ctx, d.headline, { size: 22, min: 15, maxWidth: maxW - 40, spacing: 5 });
  const name = fit(ctx, d.name, { size: 72, min: 40, maxWidth: maxW });
  const sub = fit(ctx, d.subtitle, { kind: 'medium', size: 29, min: 19, maxWidth: maxW - 26 });
  const [pillB, nameY, subY] = stackY([{ h: 40, gap: 30 }, { h: capH(name.size) + 2, gap: 30 }, { h: capH(sub.size) }], 200);
  const pillW = head.width - 5 + 40, pillH = 40, pillY = pillB - pillH;
  ctx.save();
  roundRect(ctx, x, pillY, pillW, pillH, pillH / 2);
  ctx.fillStyle = css(a, 0.92);
  ctx.fill();
  ctx.restore();
  drawText(ctx, head, x + 20, pillY + 20 + capH(head.size) / 2, { color: luminance(a) > 0.45 ? '#0d0f1a' : '#ffffff', spacing: 5 });
  drawText(ctx, name, x - 3, nameY, { color: '#ffffff', shadow: { color: 'rgba(0,0,0,0.3)', blur: 14, y: 3 } });
  ctx.fillStyle = css(a);
  ctx.beginPath();
  ctx.arc(x + 7, subY - capH(sub.size) / 2, 6, 0, Math.PI * 2);
  ctx.fill();
  drawText(ctx, sub, x + 26, subY, { kind: 'medium', color: 'rgba(255,255,255,0.8)' });
}

function minimal(ctx, d) {
  const a = onLight(d.accent);
  const paper = [248, 248, 251];
  ctx.fillStyle = css(paper);
  ctx.fillRect(0, 0, W, H);
  const split = 640;
  if (d.bg) {
    ctx.save();
    ctx.beginPath();
    ctx.rect(split - 60, 0, W - split + 60, H);
    ctx.clip();
    ctx.drawImage(d.bg, 0, 0);
    ctx.fillStyle = `rgba(0,0,0,${d.overlay * 0.5})`;
    ctx.fillRect(0, 0, W, H);
    ctx.restore();
    const fade = ctx.createLinearGradient(split - 60, 0, split + 200, 0);
    fade.addColorStop(0, css(paper, 1));
    fade.addColorStop(0.35, css(paper, 0.75));
    fade.addColorStop(1, css(paper, 0));
    ctx.fillStyle = fade;
    ctx.fillRect(split - 61, 0, 262, H);
  } else {
    // ruhige Geometrie rechts: Viertelkreis in Akzent-Tönung, feiner Bogen, Punktraster
    ctx.fillStyle = css(mix(d.accent, paper, 0.9));
    ctx.beginPath();
    ctx.arc(W + 10, H + 10, 250, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = css(mix(d.accent, paper, 0.72));
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(W + 10, H + 10, 300, 0, Math.PI * 2);
    ctx.stroke();
    ctx.fillStyle = css(mix(d.accent, paper, 0.6));
    for (let gx = 0; gx < 6; gx++) for (let gy = 0; gy < 4; gy++) {
      ctx.beginPath();
      ctx.arc(W - 200 + gx * 24, 52 + gy * 24, 2.6, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  // feine Akzentlinie oben
  ctx.fillStyle = css(d.accent);
  ctx.fillRect(0, 0, W, 6);

  const cx = 196, cy = 200, r = 106;
  ctx.save();
  ctx.shadowColor = 'rgba(20,22,40,0.20)';
  ctx.shadowBlur = 34;
  ctx.shadowOffsetY = 10;
  ctx.beginPath();
  ctx.arc(cx, cy, r + 9, 0, Math.PI * 2);
  ctx.fillStyle = '#ffffff';
  ctx.fill();
  ctx.restore();
  ring(ctx, cx, cy, r + 9, 3, css(d.accent));
  drawAvatar(ctx, d.avatar, cx, cy, r, d.accent, d.initial);

  const x = 358, maxW = (d.bg ? split + 20 : W - 90) - x;
  const head = fit(ctx, d.headline, { size: 26, min: 16, maxWidth: maxW, spacing: 7 });
  const name = fit(ctx, d.name, { size: 76, min: 42, maxWidth: maxW });
  const sub = fit(ctx, d.subtitle, { kind: 'medium', size: 29, min: 19, maxWidth: maxW });
  const [headY, nameY, lineY, subY] = stackY([
    { h: capH(head.size), gap: 24 }, { h: capH(name.size) + 2, gap: 12 + name.size * 0.22 }, { h: 2, gap: 30 }, { h: capH(sub.size) },
  ], 203);
  drawText(ctx, head, x, headY, { color: css(a), spacing: 7 });
  drawText(ctx, name, x - 2, nameY, { color: '#14151c' });
  ctx.fillStyle = 'rgba(20,21,28,0.12)';
  ctx.fillRect(x, lineY - 2, Math.min(maxW, 360), 2);
  drawText(ctx, sub, x, subY, { kind: 'medium', color: '#565b6b' });
}

function neon(ctx, d) {
  const a = onDark(shift(d.accent, 0, { s: Math.max(toHsl(d.accent)[1], 0.75), l: 0.6 }));
  const b = shift(a, 55, { s: 0.85, l: 0.6 });
  ctx.fillStyle = '#05050a';
  ctx.fillRect(0, 0, W, H);
  if (d.bg) { ctx.filter = 'blur(4px)'; ctx.drawImage(d.bg, 0, 0); ctx.filter = 'none'; darken(ctx, Math.max(d.overlay, 0.62)); }
  // Perspektiv-Gitter als Boden
  const vx = W / 2, vy = 176;
  ctx.save();
  ctx.beginPath();
  ctx.rect(0, vy, W, H - vy);
  ctx.clip();
  // Linien zum Horizont hin ausblenden (Verlauf in der Strichfarbe, keine deckende Fläche → keine Kante im Hintergrundbild)
  const lineFade = ctx.createLinearGradient(0, vy, 0, H);
  lineFade.addColorStop(0, css(a, 0));
  lineFade.addColorStop(0.35, css(a, 0.16));
  lineFade.addColorStop(1, css(a, 0.42));
  ctx.strokeStyle = lineFade;
  ctx.lineWidth = 1.2;
  for (let k = -14; k <= 14; k++) { ctx.beginPath(); ctx.moveTo(vx, vy); ctx.lineTo(vx + k * 120, H + 40); ctx.stroke(); }
  for (let k = 1; k < 12; k++) { const y = vy + (H - vy) * (k / 11) ** 2.1; ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(W, y); ctx.stroke(); }
  ctx.restore();
  glow(ctx, vx, vy, 520, a, 0.22);
  glow(ctx, vx, H + 60, 360, b, 0.18);

  // Leuchtrahmen
  for (const [blur, alpha, lw] of [[28, 0.9, 3], [8, 1, 2]]) {
    ctx.save();
    ctx.shadowColor = css(a, alpha);
    ctx.shadowBlur = blur;
    roundRect(ctx, 18, 18, W - 36, H - 36, 26);
    ctx.lineWidth = lw;
    ctx.strokeStyle = css(mix(a, [255, 255, 255], 0.25));
    ctx.stroke();
    ctx.restore();
  }

  // Avatar oben mittig
  const cx = W / 2, cy = 124, r = 74;
  ring(ctx, cx, cy, r + 9, 4, css(mix(a, [255, 255, 255], 0.3)), { color: css(a), blur: 30 });
  ring(ctx, cx, cy, r + 9, 2, css(mix(a, [255, 255, 255], 0.6)), { color: css(a), blur: 10 });
  ring(ctx, cx, cy, r + 3, 6, '#05050a');
  drawAvatar(ctx, d.avatar, cx, cy, r, a, d.initial);

  const maxW = W - 160;
  const head = fit(ctx, d.headline, { size: 40, min: 22, maxWidth: maxW, spacing: 10 });
  drawText(ctx, head, cx, 268, { stroke: { width: 2.2, color: css(mix(a, [255, 255, 255], 0.35)) }, spacing: 10, align: 'center', shadow: { color: css(a), blur: 18 } });
  const name = fit(ctx, d.name, { size: 54, min: 30, maxWidth: maxW });
  drawText(ctx, name, cx, 322, { color: '#ffffff', align: 'center', shadow: { color: css(a, 0.9), blur: 22 } });
  const sub = fit(ctx, d.subtitle, { kind: 'medium', size: 24, min: 17, maxWidth: maxW });
  drawText(ctx, sub, cx, 359, { kind: 'medium', color: css(mix(b, [255, 255, 255], 0.55)), align: 'center' });
}

const DRAW = { aurora, midnight, minimal, neon };

// ---------- Hauptfunktion ----------
function fillCardTemplate(tpl, vars) {
  return String(tpl).replaceAll('{server}', vars.server).replaceAll('{count}', vars.count).replaceAll('{name}', vars.name).replaceAll('{user}', vars.name);
}

/**
 * Karte zeichnen.
 * @param {object} o
 * @param {{ displayName?, globalName?, username, avatarUrl?, avatar?: Buffer }} o.user
 * @param {{ name, memberCount, bannerUrl?, color?: number }} o.guild
 * @param {'welcome'|'leave'} [o.kind]
 * @param {object} [o.style] welcome.card-Einstellungen (theme, background, accent, headline, subtitle, overlay)
 * @param {string} [o.lang]
 * @param {boolean} [o.strict] true = nicht ladbarer Hintergrund wirft (Vorschau), sonst Rückfall auf das Thema
 * @returns {Promise<Buffer>} PNG (< 1 MB)
 */
async function render({ user, guild, kind = 'welcome', style = {}, lang = i18n.DEFAULT_LANG, strict = false }) {
  const { createCanvas } = lib();
  const tt = i18n.T(lang);
  const theme = THEMES.includes(style.theme) ? style.theme : 'aurora';
  const accentInt = Number.isInteger(style.accent) && style.accent >= 0 && style.accent <= 0xffffff ? style.accent
    : Number.isInteger(guild.color) && guild.color >= 0 && guild.color <= 0xffffff ? guild.color : DEFAULT_ACCENT;
  const overlay = Math.min(Math.max(Number.isFinite(style.overlay) ? style.overlay : 40, 0), 80) / 100;
  const leave = kind === 'leave';

  const name = pickName([user.displayName, user.globalName, user.username], tt('welcomecard.unknownName'));
  const serverName = pickName([guild.name], tt('welcomecard.thisServer'));
  const vars = { server: serverName, count: new Intl.NumberFormat(lang === 'de' ? 'de-DE' : 'en-US').format(Math.max(0, Number(guild.memberCount) || 0)), name };
  const headTpl = typeof style.headline === 'string' && style.headline.trim() ? style.headline : tt(leave ? 'welcomecard.headlineLeave' : 'welcomecard.headline');
  const subTpl = typeof style.subtitle === 'string' && style.subtitle.trim() ? style.subtitle : tt(leave ? 'welcomecard.subtitleLeave' : 'welcomecard.subtitle');
  const headline = cleanText(fillCardTemplate(headTpl, vars), MAX_HEADLINE + 40) || ' ';
  const subtitle = cleanText(fillCardTemplate(subTpl, vars), MAX_SUBTITLE + 60) || ' ';

  // Hintergrund: eigenes Bild > Server-Banner > Thema. Fehler beim Laden → Thema (die Begrüßung soll nie daran scheitern).
  const bgSetting = cleanBackground(style.background);
  let bg = null;
  const bgUrl = bgSetting === 'banner' ? guild.bannerUrl : bgSetting;
  if (bgUrl) {
    bg = await loadBackground(bgUrl).catch((err) => {
      if (strict) throw Object.assign(new Error(`Hintergrund nicht ladbar: ${err?.message ?? err}`), { code: 'BACKGROUND' });
      return null;
    });
  }
  const avatar = await loadAvatar(user.avatarUrl, user.avatar);

  const canvas = createCanvas(W, H);
  const ctx = canvas.getContext('2d');
  ctx.save();
  roundRect(ctx, 0, 0, W, H, 28);
  ctx.clip();
  DRAW[theme](ctx, {
    accent: rgbOf(accentInt), bg, overlay, avatar,
    initial: graphemes(stripUnsupported(name) || '?')[0].toUpperCase(),
    headline, name, subtitle,
  });
  ctx.restore();
  const png = await canvas.encode('png');
  if (png.length > MAX_PNG) throw new Error(`Karte zu groß (${png.length} Bytes)`);
  return png;
}

/** Felder aus discord.js-Objekten (GuildMember oder User + Guild). */
function fromMember(member, guildOverride = null) {
  const guild = guildOverride ?? member.guild;
  const user = member.user ?? member;
  const avatarUrl = (member.displayAvatarURL ?? user.displayAvatarURL).call(member.displayAvatarURL ? member : user, { extension: 'png', size: 256, forceStatic: true });
  return {
    user: { displayName: member.displayName ?? user.globalName, globalName: user.globalName, username: user.username, avatarUrl },
    guild: { name: guild.name, memberCount: guild.memberCount, bannerUrl: guild.bannerURL?.({ extension: 'png', size: 1024 }) ?? null },
  };
}

module.exports = {
  render, fromMember, cleanBackground, httpsUrl, cleanText, pickName, sniffImage,
  THEMES, MODES, W, H, MAX_URL, MAX_HEADLINE, MAX_SUBTITLE, MAX_DIM,
  _loadBackground: loadBackground, _decodeImage: decodeImage,
  _setFetcher: (fn) => { fetcher = fn; avatarCache.clear(); bgCache.clear(); },
  _clearCache: () => { avatarCache.clear(); bgCache.clear(); },
};
