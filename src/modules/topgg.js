// top.gg: Serverzahl melden (nur mit TOPGG_TOKEN in .env). Alle 30 Min. und kurz nach Beitritt/Entfernen (gebündelt).
// Den Token nie loggen – Fehler nur mit Status.
const API = 'https://top.gg/api/bots';
const EVERY_MS = 30 * 60000;
const DEBOUNCE_MS = 60000;

let timer = null;
let pending = null;
let last = { count: null, at: 0 };

const token = () => process.env.TOPGG_TOKEN?.trim() || null;

/** Serverzahl an top.gg senden. @returns {Promise<boolean>} */
async function post(client, { force = false, fetchFn = globalThis.fetch } = {}) {
  const key = token();
  if (!key || !client?.user) return false;
  const count = client.guilds.cache.size;
  if (!force && count === last.count && Date.now() - last.at < EVERY_MS - 5000) return false;
  const id = client.application?.id ?? client.user.id;
  try {
    const res = await fetchFn(`${API}/${encodeURIComponent(id)}/stats`, {
      method: 'POST',
      headers: { Authorization: key, 'Content-Type': 'application/json' },
      body: JSON.stringify({ server_count: count }),
      signal: AbortSignal.timeout(15000),
    });
    if (!res.ok) { console.error(`[topgg] Serverzahl nicht gemeldet: HTTP ${res.status}`); return false; }
    last = { count, at: Date.now() };
    return true;
  } catch (err) {
    console.error('[topgg] Serverzahl nicht gemeldet:', err?.name === 'TimeoutError' ? 'Zeitüberschreitung' : String(err?.message ?? err).slice(0, 200));
    return false;
  }
}

/** Nach Beitritt/Entfernen: eine Meldung in 60 s (mehrere Ereignisse werden zusammengefasst). */
function schedule(client) {
  if (!token() || pending) return;
  pending = setTimeout(() => { pending = null; post(client, { force: true }); }, DEBOUNCE_MS);
  pending.unref?.();
}

function start(client) {
  if (!token() || timer) return;
  post(client, { force: true });
  timer = setInterval(() => post(client), EVERY_MS);
  timer.unref?.();
  console.log('📈 top.gg: Serverzahl wird alle 30 Min. gemeldet');
}

module.exports = { start, schedule, post, _reset: () => { clearInterval(timer); clearTimeout(pending); timer = pending = null; last = { count: null, at: 0 }; } };
