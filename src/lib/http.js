// fetch mit Timeout, User-Agent und kleinem In-Memory-Cache.
const cache = new Map();

async function getJSON(url, { ttl = 5 * 60 * 1000, timeout = 15000 } = {}) {
  const hit = cache.get(url);
  if (hit && hit.expires > Date.now()) return hit.data;

  const res = await fetch(url, {
    headers: { 'User-Agent': 'XXlcoll-Bot/1.0 (Discord deal bot)', Accept: 'application/json' },
    signal: AbortSignal.timeout(timeout),
  });
  if (!res.ok && res.status !== 201) throw new Error(`HTTP ${res.status} bei ${new URL(url).host}`);
  const data = await res.json();
  if (ttl > 0) cache.set(url, { data, expires: Date.now() + ttl });
  return data;
}

function clearCache() { cache.clear(); }

module.exports = { getJSON, clearCache };
