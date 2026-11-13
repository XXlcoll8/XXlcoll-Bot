// Social-Media-Plattformen. Jede liefert resolve(input) → { id, name, url, avatar, via? }
// und je nach Art posts(feed) → { name, items[] } bzw. live(feed) → { name, live, title, game, viewers, startedAt, image, url }.
// Nur offizielle/öffentliche Schnittstellen. TikTok, Instagram, X und Threads haben keinen offenen Feed →
// über eine RSS-Brücke (eigenes RSSHub per RSSHUB_URL oder eine fertige Feed-Adresse, z. B. von rss.app).
const { getText, getJson, parseFeed, decode } = require('./net');

const env = (k) => (process.env[k] ?? '').trim();
const rsshub = () => env('RSSHUB_URL').replace(/\/+$/, '');
const DOMAIN = /^(?=.{3,253}$)([a-z0-9-]{1,63}\.)+[a-z]{2,63}$/i;
const fail = (msg) => { throw new Error(msg); };
const clean = (s) => String(s ?? '').trim();

async function feedOf(url, trusted = false) {
  return parseFeed(await getText(url, { trusted, headers: { Accept: 'application/rss+xml, application/atom+xml, application/xml, text/xml;q=0.9, */*;q=0.5' } }));
}

// ---------- YouTube ----------
const YT_COOKIE = { Cookie: 'SOCS=CAI; CONSENT=YES+1' };
async function youtubeChannelId(input) {
  const s = clean(input);
  const direct = /UC[\w-]{22}/.exec(s);
  if (direct) return direct[0];
  const handle = /@([\w.-]{3,30})/.exec(s)?.[1] ?? (/^[\w.-]{3,30}$/.test(s) ? s : null);
  if (!handle) fail('Bitte Kanal-Link, Kanal-ID (UC…) oder @Handle angeben.');
  const html = await getText(`https://www.youtube.com/@${encodeURIComponent(handle)}`, { headers: YT_COOKIE });
  // Kanonischer Link zuerst – "channelId" taucht auf der Seite auch für empfohlene Kanäle auf.
  return /<link rel="canonical" href="https:\/\/www\.youtube\.com\/channel\/(UC[\w-]{22})"/.exec(html)?.[1]
    ?? /"externalId":"(UC[\w-]{22})"/.exec(html)?.[1] ?? /itemprop="identifier" content="(UC[\w-]{22})"/.exec(html)?.[1]
    ?? fail('Kanal nicht gefunden. Tipp: Kanal-Link mit /channel/UC… einfügen.');
}

// ---------- Twitch ----------
// Mit TWITCH_CLIENT_ID + TWITCH_CLIENT_SECRET (kostenlos auf dev.twitch.tv) über die offizielle Helix-API,
// sonst über die öffentliche Kanalseite (Live-Status, Titel, Spiel).
let twitchToken = null;
async function helix(path) {
  if (!twitchToken || twitchToken.exp < Date.now() + 60000) {
    const q = new URLSearchParams({ client_id: env('TWITCH_CLIENT_ID'), client_secret: env('TWITCH_CLIENT_SECRET'), grant_type: 'client_credentials' });
    const t = await getJson(`https://id.twitch.tv/oauth2/token?${q}`, { method: 'POST' });
    twitchToken = { value: t.access_token, exp: Date.now() + (t.expires_in ?? 3600) * 1000 };
  }
  return getJson(`https://api.twitch.tv/helix/${path}`, { headers: { 'Client-Id': env('TWITCH_CLIENT_ID'), Authorization: `Bearer ${twitchToken.value}` } });
}
const twitchLogin = (input) => {
  const s = clean(input);
  const login = /twitch\.tv\/([A-Za-z0-9_]{3,25})/i.exec(s)?.[1] ?? (/^@?([A-Za-z0-9_]{3,25})$/.exec(s)?.[1]);
  return login?.toLowerCase() ?? fail('Bitte Twitch-Name oder Kanal-Link angeben.');
};
const twitchPreview = (login) => `https://static-cdn.jtvnw.net/previews-ttv/live_user_${login}-640x360.jpg?t=${Math.floor(Date.now() / 60000)}`;
async function twitchStatus(login) {
  if (env('TWITCH_CLIENT_ID') && env('TWITCH_CLIENT_SECRET')) {
    const [{ data: users }, { data: streams }] = await Promise.all([helix(`users?login=${login}`), helix(`streams?user_login=${login}`)]);
    const u = users?.[0];
    if (!u) return { exists: false };
    const st = streams?.[0];
    return {
      exists: true, id: u.login, name: u.display_name, avatar: u.profile_image_url, url: `https://www.twitch.tv/${u.login}`,
      live: st?.type === 'live', streamId: st?.id ?? null, title: st?.title ?? null, game: st?.game_name || null,
      viewers: st?.viewer_count ?? null, startedAt: st ? Date.parse(st.started_at) : null, image: st ? twitchPreview(u.login) : null,
    };
  }
  const html = await getText(`https://www.twitch.tv/${login}`);
  const ld = /<script type="application\/ld\+json">([\s\S]*?)<\/script>/.exec(html)?.[1];
  let person = null;
  try { person = JSON.parse(ld)['@graph']?.find((x) => x['@type'] === 'ProfilePage')?.mainEntity ?? null; } catch { /* keine Profildaten */ }
  if (!person) return { exists: false };
  const realLogin = String(person.alternateName || login).toLowerCase();
  const live = html.includes('"isLiveBroadcast":true');
  let title = null; let game = null; let viewers = null;
  if (live) {
    const desc = decode(/<meta property="og:description" content="([^"]*)"/.exec(html)?.[1] ?? '');
    const m = /^([\s\S]*?) \| (?:Streaming|Streamt) (.+?) (?:for|für) ([\d.,]+) (?:viewers?|Zuschauer)/.exec(desc);
    title = m?.[1] ?? (desc || null);
    game = m?.[2] ?? null;
    viewers = m ? Number(m[3].replace(/[.,]/g, '')) : null;
  }
  return {
    exists: true, id: realLogin, name: person.name || realLogin, avatar: person.image ?? null, url: `https://www.twitch.tv/${realLogin}`,
    live, streamId: null, title, game, viewers, startedAt: null, image: live ? twitchPreview(realLogin) : null,
  };
}

// ---------- Kick (nur offizielle API mit Schlüssel; die Webseite blockt Bots) ----------
let kickToken = null;
async function kick(path) {
  if (!kickToken || kickToken.exp < Date.now() + 60000) {
    const body = new URLSearchParams({ grant_type: 'client_credentials', client_id: env('KICK_CLIENT_ID'), client_secret: env('KICK_CLIENT_SECRET') });
    const t = await getJson('https://id.kick.com/oauth/token', { method: 'POST', body, headers: { 'Content-Type': 'application/x-www-form-urlencoded' } });
    kickToken = { value: t.access_token, exp: Date.now() + (t.expires_in ?? 3600) * 1000 };
  }
  return getJson(`https://api.kick.com/public/v1/${path}`, { headers: { Authorization: `Bearer ${kickToken.value}` } });
}
async function kickStatus(slug) {
  const c = (await kick(`channels?slug=${encodeURIComponent(slug)}`)).data?.[0];
  if (!c) return { exists: false };
  const st = c.stream ?? {};
  return {
    exists: true, id: c.slug, name: c.slug, avatar: null, url: `https://kick.com/${c.slug}`,
    live: Boolean(st.is_live), streamId: st.start_time ?? null, title: c.stream_title || null, game: c.category?.name ?? null,
    viewers: st.viewer_count ?? null, startedAt: st.start_time ? Date.parse(st.start_time) : null, image: st.is_live ? (st.thumbnail || null) : null,
  };
}

// ---------- Bluesky (öffentliche AppView-API) ----------
const BSKY = 'https://public.api.bsky.app/xrpc';
function bskyActor(input) {
  let s = clean(input).replace(/^@/, '');
  s = /bsky\.app\/profile\/([^/?#\s]+)/i.exec(s)?.[1] ?? s;
  if (/^did:plc:[a-z0-9]{24}$/.test(s)) return s;
  if (!s.includes('.')) s += '.bsky.social';
  return DOMAIN.test(s) ? s.toLowerCase() : fail('Bitte Bluesky-Handle (name.bsky.social) oder Profil-Link angeben.');
}
const bskyImage = (e) => e?.images?.[0]?.thumb ?? e?.external?.thumb ?? e?.media?.images?.[0]?.thumb ?? e?.thumbnail ?? null;

// ---------- Mastodon / Fediverse ----------
function mastodonHandle(input) {
  const s = clean(input);
  const link = /^https?:\/\/([^/\s]+)\/@([\w.-]+)/i.exec(s);
  const at = /^@?([\w.-]+)@([^@\s/]+)$/.exec(s);
  const [user, host] = link ? [link[2], link[1]] : at ? [at[1], at[2]] : [];
  if (!user || !DOMAIN.test(host)) fail('Bitte @name@instanz.social oder den Profil-Link angeben.');
  return { user, host: host.toLowerCase() };
}

// ---------- Reddit ----------
function redditTarget(input) {
  const s = clean(input);
  const m = /(?:reddit\.com\/|^\/?)(r|u|user)\/([\w-]{2,32})/i.exec(s) ?? (/^([\w-]{2,32})$/.test(s) ? [null, 'r', s] : null);
  if (!m) fail('Bitte r/subreddit, u/nutzer oder einen Reddit-Link angeben.');
  return `${m[1].toLowerCase() === 'r' ? 'r' : 'u'}/${m[2]}`;
}
const redditFeed = (id) => (id.startsWith('r/') ? `https://www.reddit.com/${id}/new/.rss` : `https://www.reddit.com/user/${id.slice(2)}/submitted/.rss`);

// ---------- RSS-Brücke (TikTok, Instagram, X, Threads) ----------
/** „Khabane lame (@khaby.lame) | TikTok“ → „Khabane lame“ */
const tidyName = (t) => String(t ?? '').replace(/\s*[|–-]\s*(TikTok|Instagram|X|Twitter|Threads)\b.*$/i, '').replace(/\s+on Threads$/i, '')
  .replace(/\s*\(@[\w.]+\)\s*$/, '').trim() || null;
function bridge(key, label, ownHosts, route, userRe = /^@?([\w.]{2,30})$/) {
  return {
    async resolve(input) {
      const s = clean(input);
      let host = null;
      if (/^https?:\/\//i.test(s)) { try { host = new URL(s).hostname; } catch { fail('Ungültige Adresse.'); } }
      if (host && !ownHosts.test(host)) {
        const f = await feedOf(s);
        return { id: s, name: tidyName(f.title) || label, url: f.link || s, avatar: f.image ?? null, via: 'url' };
      }
      const user = (ownHosts.test(s) ? /\/@?([\w.]{2,30})\/?(?:[?#]|$)/.exec(s.replace(/\/(video|p|reel|status)\/.*$/, ''))?.[1] : userRe.exec(s)?.[1]);
      if (!user) fail(`Bitte ${label}-Namen oder eine Feed-Adresse angeben.`);
      if (!rsshub()) {
        fail(`${label} bietet keinen offenen Feed. Füge die Feed-Adresse eines RSS-Dienstes ein (z. B. rss.app oder ein eigenes RSSHub) – oder trage RSSHUB_URL in die .env des Bots ein.`);
      }
      const f = await feedOf(rsshub() + route(user), true);
      return { id: user.toLowerCase(), name: tidyName(f.title) || user, url: f.link || null, avatar: f.image ?? null, via: 'rsshub' };
    },
    feedUrl: (feed) => (feed.via === 'url' ? feed.id : rsshub() + route(feed.id)),
    trusted: (feed) => feed.via === 'rsshub',
    tidyName,
  };
}

/** Plattform-Definitionen. kind: posts | live; embed: eigene Einbettung statt Discord-Vorschau des Links. */
const PROVIDERS = {
  youtube: {
    label: 'YouTube', emoji: '📺', color: 0xff0033, kind: 'posts', embed: false, action: 'hat ein neues Video hochgeladen',
    placeholder: 'Kanal-Link, @Handle oder Kanal-ID (UC…)',
    async resolve(input) {
      const id = await youtubeChannelId(input);
      const f = await feedOf(`https://www.youtube.com/feeds/videos.xml?channel_id=${id}`);
      return { id, name: f.title || id, url: `https://www.youtube.com/channel/${id}`, avatar: null };
    },
    feedUrl: (feed) => `https://www.youtube.com/feeds/videos.xml?channel_id=${feed.id}`,
  },
  twitch: {
    label: 'Twitch', emoji: '🟣', color: 0x9146ff, kind: 'live', action: 'ist jetzt live auf Twitch',
    placeholder: 'Twitch-Name oder Kanal-Link',
    hint: () => (env('TWITCH_CLIENT_ID') ? 'Offizielle Twitch-API aktiv.' : 'Läuft ohne Schlüssel über die öffentliche Kanalseite. Mit TWITCH_CLIENT_ID/SECRET in der .env genauer (Startzeit, Zuschauer).'),
    async resolve(input) {
      const st = await twitchStatus(twitchLogin(input));
      if (!st.exists) fail('Twitch-Kanal nicht gefunden.');
      return { id: st.id, name: st.name, url: st.url, avatar: st.avatar, live: st };
    },
    live: (feed) => twitchStatus(feed.id),
  },
  kick: {
    label: 'Kick', emoji: '🟢', color: 0x53fc18, kind: 'live', action: 'ist jetzt live auf Kick',
    placeholder: 'Kick-Name oder Kanal-Link',
    needs: () => (env('KICK_CLIENT_ID') && env('KICK_CLIENT_SECRET') ? null : 'Kick braucht einen kostenlosen API-Schlüssel: auf kick.com unter Einstellungen → Entwickler eine App anlegen und KICK_CLIENT_ID/KICK_CLIENT_SECRET in die .env eintragen.'),
    async resolve(input) {
      const slug = /kick\.com\/([\w-]{2,30})/i.exec(clean(input))?.[1] ?? /^@?([\w-]{2,30})$/.exec(clean(input))?.[1] ?? fail('Bitte Kick-Name oder Kanal-Link angeben.');
      const st = await kickStatus(slug.toLowerCase());
      if (!st.exists) fail('Kick-Kanal nicht gefunden.');
      return { id: st.id, name: st.name, url: st.url, avatar: null, live: st };
    },
    live: (feed) => kickStatus(feed.id),
  },
  tiktok: {
    label: 'TikTok', emoji: '🎵', color: 0xfe2c55, kind: 'posts', embed: true, action: 'hat ein neues TikTok gepostet',
    placeholder: '@name oder Feed-Adresse', bridge: true,
    ...bridge('tiktok', 'TikTok', /(^|\.)tiktok\.com$|tiktok\.com/i, (u) => `/tiktok/user/@${u}`),
  },
  instagram: {
    label: 'Instagram', emoji: '📸', color: 0xe1306c, kind: 'posts', embed: true, action: 'hat einen neuen Beitrag auf Instagram',
    placeholder: 'Name oder Feed-Adresse', bridge: true,
    ...bridge('instagram', 'Instagram', /(^|\.)instagram\.com$|instagram\.com/i, (u) => `/instagram/user/${u}`),
  },
  x: {
    label: 'X (Twitter)', emoji: '✖️', color: 0x000000, kind: 'posts', embed: true, action: 'hat auf X gepostet',
    placeholder: '@name oder Feed-Adresse', bridge: true,
    ...bridge('x', 'X', /(^|\.)(x|twitter)\.com$|(x|twitter)\.com/i, (u) => `/twitter/user/${u}`, /^@?(\w{1,15})$/),
  },
  threads: {
    label: 'Threads', emoji: '🧵', color: 0x101010, kind: 'posts', embed: true, action: 'hat auf Threads gepostet',
    placeholder: '@name oder Feed-Adresse', bridge: true,
    ...bridge('threads', 'Threads', /(^|\.)threads\.(net|com)$|threads\.(net|com)/i, (u) => `/threads/${u}`),
  },
  bluesky: {
    label: 'Bluesky', emoji: '🦋', color: 0x1185fe, kind: 'posts', embed: true, action: 'hat auf Bluesky gepostet',
    placeholder: 'name.bsky.social oder Profil-Link',
    async resolve(input) {
      const p = await getJson(`${BSKY}/app.bsky.actor.getProfile?actor=${encodeURIComponent(bskyActor(input))}`).catch(() => fail('Bluesky-Profil nicht gefunden.'));
      return { id: p.did, name: p.displayName || p.handle, url: `https://bsky.app/profile/${p.handle}`, avatar: p.avatar ?? null, handle: p.handle };
    },
    async posts(feed) {
      const r = await getJson(`${BSKY}/app.bsky.feed.getAuthorFeed?actor=${encodeURIComponent(feed.id)}&limit=15&filter=posts_no_replies`);
      const items = (r.feed ?? []).filter((x) => !x.reason && x.post?.author?.did === feed.id).map(({ post }) => ({
        id: post.uri, title: (post.record?.text ?? '').split('\n')[0].slice(0, 200) || 'Neuer Beitrag', text: (post.record?.text ?? '').slice(0, 600),
        url: `https://bsky.app/profile/${post.author.handle}/post/${post.uri.split('/').pop()}`,
        published: Date.parse(post.record?.createdAt ?? post.indexedAt) || 0, image: bskyImage(post.embed), author: post.author.displayName || post.author.handle,
      }));
      const a = r.feed?.[0]?.post?.author;
      return { name: a?.did === feed.id ? (a.displayName || a.handle) : feed.name, items };
    },
  },
  mastodon: {
    label: 'Mastodon', emoji: '🐘', color: 0x6364ff, kind: 'posts', embed: true, action: 'hat auf Mastodon gepostet',
    placeholder: '@name@instanz.social',
    async resolve(input) {
      const { user, host } = mastodonHandle(input);
      const f = await feedOf(`https://${host}/@${user}.rss`).catch(() => fail('Mastodon-Profil nicht gefunden (oder die Instanz bietet keinen RSS-Feed).'));
      return { id: `${user}@${host}`, name: f.title || `@${user}`, url: `https://${host}/@${user}`, avatar: f.image ?? null };
    },
    feedUrl: (feed) => { const [u, h] = feed.id.split('@'); return `https://${h}/@${u}.rss`; },
  },
  reddit: {
    label: 'Reddit', emoji: '🤖', color: 0xff4500, kind: 'posts', embed: true, action: 'hat einen neuen Beitrag',
    placeholder: 'r/subreddit oder u/nutzer',
    async resolve(input) {
      const id = redditTarget(input);
      await feedOf(redditFeed(id)).catch(() => fail(`${id} nicht gefunden oder privat.`));
      return { id, name: id, url: `https://www.reddit.com/${id.startsWith('r/') ? id : `user/${id.slice(2)}`}`, avatar: null };
    },
    feedUrl: (feed) => redditFeed(feed.id),
    keepName: true,
    hint: () => 'Reddit begrenzt Abrufe stark. Meldet ein Eintrag „HTTP 429“, klappt es meist beim nächsten Durchlauf.',
  },
  steam: {
    label: 'Steam-News', emoji: '🎮', color: 0x1b2838, kind: 'posts', embed: true, action: 'hat neue Spiel-News',
    placeholder: 'Store-Link oder App-ID (z. B. 730)',
    async resolve(input) {
      const id = /app\/(\d{1,10})/.exec(clean(input))?.[1] ?? (/^\d{1,10}$/.test(clean(input)) ? clean(input) : fail('Bitte Steam-Store-Link oder App-ID angeben.'));
      const d = (await getJson(`https://store.steampowered.com/api/appdetails?appids=${id}&filters=basic&l=german`))?.[id];
      if (!d?.success) fail('Spiel nicht gefunden.');
      return { id, name: d.data.name, url: `https://store.steampowered.com/app/${id}/`, avatar: d.data.header_image ?? null };
    },
    feedUrl: (feed) => `https://store.steampowered.com/feeds/news/app/${feed.id}/?l=german`,
    keepName: true,
  },
  github: {
    label: 'GitHub', emoji: '🐙', color: 0x24292f, kind: 'posts', embed: true, action: 'hat eine neue Version veröffentlicht',
    placeholder: 'besitzer/projekt oder Link',
    async resolve(input) {
      const m = /(?:github\.com\/|^)([\w.-]{1,39})\/([\w.-]{1,100})/i.exec(clean(input).replace(/\.git$/, ''));
      if (!m) fail('Bitte besitzer/projekt oder einen GitHub-Link angeben.');
      const id = `${m[1]}/${m[2]}`;
      await feedOf(`https://github.com/${id}/releases.atom`).catch(() => fail('Projekt nicht gefunden.'));
      return { id, name: id, url: `https://github.com/${id}/releases`, avatar: `https://github.com/${m[1]}.png?size=96` };
    },
    feedUrl: (feed) => `https://github.com/${feed.id}/releases.atom`,
    keepName: true,
  },
  rss: {
    label: 'RSS-Feed', emoji: '📰', color: 0xf26522, kind: 'posts', embed: true, action: 'hat einen neuen Beitrag veröffentlicht',
    placeholder: 'Feed-Adresse (https://…)',
    hint: () => 'Jeder RSS- oder Atom-Feed: Blogs, News-Seiten, Podcasts, Twitch-/TikTok-Feeds von RSS-Diensten …',
    async resolve(input) {
      const s = clean(input);
      if (!/^https?:\/\//i.test(s)) fail('Bitte eine vollständige Feed-Adresse mit https:// angeben.');
      const f = await feedOf(s);
      return { id: s, name: f.title || new URL(s).hostname, url: f.link || s, avatar: f.image ?? null };
    },
    feedUrl: (feed) => feed.id,
  },
};

/** Neueste Beiträge eines Eintrags (für posts-Plattformen). */
async function fetchPosts(feed) {
  const p = PROVIDERS[feed.platform];
  if (p.posts) return p.posts(feed);
  const f = await feedOf(p.feedUrl(feed), p.trusted?.(feed) ?? false);
  return { name: p.keepName ? feed.name : ((p.tidyName ? p.tidyName(f.title) : f.title) || feed.name), items: f.items };
}

/** Infos für das Dashboard (welche Plattformen gehen, was fehlt). */
function describe() {
  return Object.entries(PROVIDERS).map(([key, p]) => ({
    key, label: p.label, emoji: p.emoji, kind: p.kind, placeholder: p.placeholder, color: `#${p.color.toString(16).padStart(6, '0')}`,
    needs: p.needs?.() ?? null,
    hint: p.hint?.() ?? (p.bridge ? (rsshub() ? 'Über dein RSSHub (RSSHUB_URL). Manche Routen brauchen dort eigene Zugangsdaten.' : 'Kein offener Feed: Feed-Adresse eines RSS-Dienstes einfügen (z. B. rss.app) oder RSSHUB_URL in der .env setzen.') : null),
  }));
}

module.exports = { PROVIDERS, fetchPosts, describe, twitchLogin, bskyActor, mastodonHandle, redditTarget, youtubeChannelId };
