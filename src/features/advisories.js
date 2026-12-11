// Sicherheitswarnungen für Abhängigkeiten: liest package-lock.json, fragt die npm-Advisory-Datenbank (Bulk-Endpunkt)
// und schickt dem App-Besitzer eine DM bei hohen/kritischen Lücken in Produktions-Paketen – je Advisory nur einmal
// (gemerkt in data/advisories.json). Wöchentlich und 2 Minuten nach dem Start. Netzfehler brechen nie etwas ab.
const fs = require('fs');
const path = require('path');
const store = require('../lib/store');
const { embed, COLORS, truncate, errInfo } = require('../lib/util');

const URL_BULK = 'https://registry.npmjs.org/-/npm/v1/security/advisories/bulk';
const LOCK = path.join(__dirname, '..', '..', 'package-lock.json');
const TIMEOUT_MS = 20000;
const MAX_BYTES = 2 * 1024 * 1024;
const WEEK = 7 * 86400000;
const SEVERE = new Set(['high', 'critical']);
const stateFile = () => path.join(store.DATA_DIR, 'advisories.json');

/** Installierte Produktions-Pakete aus einer package-lock.json (v2/v3): { name: [versionen] } */
function installed(lock) {
  const out = {};
  for (const [key, p] of Object.entries(lock?.packages ?? {})) {
    if (!key || !p || p.link || p.dev || p.devOptional || typeof p.version !== 'string') continue;
    const i = key.lastIndexOf('node_modules/');
    if (i === -1) continue;
    const name = key.slice(i + 'node_modules/'.length);
    if (!/^(@[\w.-]+\/)?[\w.-]+$/.test(name)) continue;
    (out[name] ??= []);
    if (!out[name].includes(p.version)) out[name].push(p.version);
  }
  // Altes Format (lockfileVersion 1)
  if (!Object.keys(out).length && lock?.dependencies) {
    const walk = (deps) => {
      for (const [name, d] of Object.entries(deps ?? {})) {
        if (!d || d.dev || typeof d.version !== 'string') continue;
        (out[name] ??= []);
        if (!out[name].includes(d.version)) out[name].push(d.version);
        walk(d.dependencies);
      }
    };
    walk(lock.dependencies);
  }
  return out;
}

/** Antwort des Bulk-Endpunkts → nur hohe/kritische: [{ id, name, title, severity, url, range }] */
function severe(result) {
  const out = [];
  if (!result || typeof result !== 'object' || Array.isArray(result)) return out;
  for (const [name, list] of Object.entries(result)) {
    if (!Array.isArray(list)) continue;
    for (const a of list.slice(0, 50)) {
      if (!a || !SEVERE.has(String(a.severity).toLowerCase()) || a.id === undefined) continue;
      out.push({ id: String(a.id).slice(0, 40), name: name.slice(0, 100), title: truncate(String(a.title ?? ''), 200), severity: String(a.severity).toLowerCase(),
        url: typeof a.url === 'string' && /^https:\/\//.test(a.url) ? a.url.slice(0, 300) : null, range: truncate(String(a.vulnerable_versions ?? ''), 100) });
    }
  }
  return out;
}

/** Antwort mit Größengrenze lesen. */
async function readCapped(res, max = MAX_BYTES) {
  const len = Number(res.headers?.get?.('content-length') ?? 0);
  if (len > max) throw new Error('response too large');
  if (!res.body?.getReader) {
    const text = await res.text();
    if (text.length > max) throw new Error('response too large');
    return text;
  }
  const reader = res.body.getReader();
  const chunks = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) { await reader.cancel().catch(() => {}); throw new Error('response too large'); }
    chunks.push(value);
  }
  return Buffer.concat(chunks.map((c) => Buffer.from(c))).toString('utf8');
}

/** Bulk-Abfrage. fetchImpl zum Testen austauschbar. */
async function query(pkgs, fetchImpl = globalThis.fetch) {
  const res = await fetchImpl(URL_BULK, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json', 'user-agent': 'xxlcoll-bot (advisory check)' },
    body: JSON.stringify(pkgs),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return JSON.parse(await readCapped(res));
}

function loadState(file = stateFile()) {
  try {
    const s = JSON.parse(fs.readFileSync(file, 'utf8'));
    return { notified: s?.notified && typeof s.notified === 'object' ? s.notified : {}, lastRun: Number(s?.lastRun) || 0 };
  } catch { return { notified: {}, lastRun: 0 }; }
}
function saveState(state, file = stateFile()) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(state), { mode: 0o600 });
  fs.renameSync(tmp, file);
}

/** DM-Embed (Besitzer ist deutsch). */
function buildDm(list) {
  const e = embed(list.some((a) => a.severity === 'critical') ? COLORS.danger : COLORS.warn)
    .setTitle('⚠️ Sicherheitslücke in Abhängigkeiten')
    .setDescription('Die npm-Advisory-Datenbank meldet Lücken in installierten Paketen des Bots. `npm audit` zeigt Details, `npm update` bzw. `npm audit fix` behebt sie meist.');
  for (const a of list.slice(0, 10)) {
    e.addFields({ name: truncate(`${a.severity === 'critical' ? '🔴 kritisch' : '🟠 hoch'} · ${a.name}`, 256),
      value: truncate(`${a.title || '–'}\nBetroffen: \`${a.range || '?'}\`${a.url ? `\n${a.url}` : ''}`, 1024) });
  }
  if (list.length > 10) e.setFooter({ text: `… und ${list.length - 10} weitere` });
  return e;
}

/**
 * Ein Durchlauf. o = { fetchImpl, lockPath, stateFile, send: async (embed) => void, now }
 * Ergebnis: { checked, found, notified } oder { error }.
 */
async function run(client, o = {}) {
  try {
    const lock = JSON.parse(fs.readFileSync(o.lockPath ?? LOCK, 'utf8'));
    const pkgs = installed(lock);
    if (!Object.keys(pkgs).length) return { checked: 0, found: 0, notified: 0 };
    const list = severe(await query(pkgs, o.fetchImpl));
    const file = o.stateFile ?? stateFile();
    const state = loadState(file);
    state.lastRun = o.now ?? Date.now();
    const fresh = list.filter((a) => !Object.hasOwn(state.notified, a.id));
    if (fresh.length) {
      const send = o.send ?? (async (e) => {
        const owner = await require('../modules/ownernotify').owner(client);
        if (!owner) throw new Error('no owner');
        await owner.send({ embeds: [e] });
      });
      await send(buildDm(fresh));
      for (const a of fresh) state.notified[a.id] = state.lastRun;   // erst nach erfolgreicher DM merken
      console.log(`[advisories] ${fresh.length} neue Sicherheitswarnung(en) an den Besitzer gemeldet`);
    }
    saveState(state, file);
    return { checked: Object.keys(pkgs).length, found: list.length, notified: fresh.length };
  } catch (err) {
    console.warn('[advisories] Prüfung fehlgeschlagen:', errInfo(err));
    return { error: errInfo(err) };
  }
}

module.exports = {
  name: 'advisories',
  start(client) {
    setTimeout(() => { run(client).catch(() => {}); }, 2 * 60000).unref();
    setInterval(() => { run(client).catch(() => {}); }, WEEK).unref();
  },
  run, installed, severe, query, buildDm, readCapped, loadState,
};
