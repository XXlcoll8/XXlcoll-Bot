// fetch mit Timeout, User-Agent und kleinem In-Memory-Cache.
const cache = new Map();
const MAX_ENTRIES = 300;   // Obergrenze: Befehle wie /deals erzeugen je nach Eingabe immer neue Adressen

/** Abgelaufene Einträge entfernen; ist der Speicher trotzdem voll, die ältesten zuerst. */
function sweep() {
  const now = Date.now();
  for (const [k, v] of cache) if (v.expires <= now) cache.delete(k);
  for (const k of cache.keys()) { if (cache.size < MAX_ENTRIES) break; cache.delete(k); }
}

let retryDelayMs = 3000;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
/** Lohnt ein zweiter Versuch? Netzfehler, Zeitüberschreitung und Serverfehler (5xx) – nicht 4xx/429. */
const transient = (err) => err?.retry === true || err?.name === 'TimeoutError' || err?.name === 'AbortError' || err?.message === 'fetch failed';

async function fetchOnce(url, timeout) {
  const res = await fetch(url, {
    headers: { 'User-Agent': 'XXlcoll-Bot/1.0 (Discord deal bot)', Accept: 'application/json' },
    signal: AbortSignal.timeout(timeout),
  });
  if (!res.ok && res.status !== 201) {
    const err = new Error(`HTTP ${res.status} bei ${new URL(url).host}`);
    err.retry = res.status >= 500;
    throw err;
  }
  return res.json();
}

async function getJSON(url, { ttl = 5 * 60 * 1000, timeout = 15000, retries = 1 } = {}) {
  const hit = cache.get(url);
  if (hit && hit.expires > Date.now()) return hit.data;
  if (cache.size >= MAX_ENTRIES) sweep();

  let data;
  for (let attempt = 0; ; attempt++) {
    try { data = await fetchOnce(url, timeout); break; } catch (err) {
      if (attempt >= retries || !transient(err)) throw err;
      await wait(retryDelayMs);
    }
  }
  if (ttl > 0) cache.set(url, { data, expires: Date.now() + ttl });
  return data;
}

function clearCache() { cache.clear(); }

module.exports = { getJSON, clearCache, _setRetryDelay: (ms) => { retryDelayMs = ms; } };
