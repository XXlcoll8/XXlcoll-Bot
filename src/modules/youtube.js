// YouTube-Benachrichtigungen über den öffentlichen RSS-Feed (kein API-Schlüssel nötig).
const store = require('../lib/store');

const UA = { 'User-Agent': 'Mozilla/5.0 (XXlcoll-Bot)', 'Accept-Language': 'de-DE,de;q=0.9', Cookie: 'SOCS=CAI; CONSENT=YES+1' };
const CHANNEL_ID = /UC[\w-]{22}/;

async function getText(url) {
  const res = await fetch(url, { headers: UA, signal: AbortSignal.timeout(15000) });
  if (!res.ok) throw new Error(`HTTP ${res.status} bei ${new URL(url).host}`);
  return res.text();
}

const decode = (s) => s.replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'");

/** Liest den Feed eines Kanals. @returns {{name:string, videos:{id,title,url,published}[]}} (neueste zuerst) */
async function fetchFeed(channelId) {
  const xml = await getText(`https://www.youtube.com/feeds/videos.xml?channel_id=${channelId}`);
  const name = decode(/<author>\s*<name>([^<]*)<\/name>/.exec(xml)?.[1] ?? /<title>([^<]*)<\/title>/.exec(xml)?.[1] ?? channelId);
  const videos = [...xml.matchAll(/<entry>([\s\S]*?)<\/entry>/g)].map(([, e]) => ({
    id: /<yt:videoId>([^<]+)</.exec(e)?.[1],
    title: decode(/<title>([^<]*)<\/title>/.exec(e)?.[1] ?? ''),
    published: Date.parse(/<published>([^<]+)</.exec(e)?.[1] ?? '') || 0,
  })).filter((v) => v.id).map((v) => ({ ...v, url: `https://www.youtube.com/watch?v=${v.id}` }));
  videos.sort((a, b) => b.published - a.published);
  return { name, videos };
}

/** Kanal-ID aus Eingabe ermitteln: UC…-ID, Kanal-Link oder @Handle. */
async function resolveChannel(input) {
  const s = String(input ?? '').trim();
  const direct = CHANNEL_ID.exec(s);
  if (direct) return direct[0];
  const handle = /@([\w.-]{3,30})/.exec(s)?.[1] ?? (/^[\w.-]{3,30}$/.test(s) ? s : null);
  if (!handle) throw new Error('Bitte Kanal-Link, Kanal-ID (UC…) oder @Handle angeben.');
  const html = await getText(`https://www.youtube.com/@${encodeURIComponent(handle)}`);
  const id = /"(?:channelId|externalId)":"(UC[\w-]{22})"/.exec(html)?.[1] ?? /channel\/(UC[\w-]{22})/.exec(html)?.[1];
  if (!id) throw new Error('Kanal nicht gefunden. Tipp: Kanal-Link mit /channel/UC… einfügen.');
  return id;
}

/** Neuen Kanal hinzufügen – vorhandene Videos gelten als bekannt (kein Nachposten alter Videos). */
async function addFeed(guildId, input) {
  const id = await resolveChannel(input);
  const cfg = store.guild(guildId).youtube;
  if (cfg.feeds.some((f) => f.id === id)) throw new Error('Dieser Kanal ist schon eingetragen.');
  if (cfg.feeds.length >= 25) throw new Error('Höchstens 25 Kanäle.');
  const { name, videos } = await fetchFeed(id);
  const feed = { id, name, lastPublished: videos[0]?.published ?? Date.now(), seen: videos.slice(0, 15).map((v) => v.id), addedAt: Date.now() };
  cfg.feeds.push(feed);
  store.save();
  return feed;
}

function removeFeed(guildId, id) {
  const cfg = store.guild(guildId).youtube;
  const before = cfg.feeds.length;
  cfg.feeds = cfg.feeds.filter((f) => f.id !== id);
  store.save();
  return before !== cfg.feeds.length;
}

async function checkGuild(guild) {
  const cfg = store.guild(guild.id).youtube;
  if (!cfg.channelId || !cfg.feeds.length) return 0;
  const ch = guild.channels.cache.get(cfg.channelId);
  if (!ch?.isTextBased()) return 0;
  let posted = 0;
  for (const feed of cfg.feeds) {
    try {
      const { name, videos } = await fetchFeed(feed.id);
      feed.name = name;
      feed.lastError = null;
      const fresh = videos.filter((v) => !feed.seen.includes(v.id) && v.published > feed.lastPublished - 3600000).slice(0, 3).reverse();
      for (const v of fresh) {
        const text = (cfg.message || '{url}').replaceAll('{author}', name).replaceAll('{title}', v.title).replaceAll('{url}', v.url);
        await ch.send({
          content: `${cfg.pingRole ? `<@&${cfg.pingRole}> ` : ''}${text}${text.includes(v.url) ? '' : `\n${v.url}`}`.slice(0, 2000),
          allowedMentions: cfg.pingRole ? { roles: [cfg.pingRole] } : { parse: [] },
        });
        posted++;
        feed.lastPublished = Math.max(feed.lastPublished, v.published);
      }
      feed.seen = [...new Set([...videos.slice(0, 15).map((v) => v.id), ...feed.seen])].slice(0, 30);
    } catch (err) {
      feed.lastError = err.message;
    }
  }
  store.save();
  if (posted) store.addEvent(guild.id, { kind: 'deals', title: `📺 YouTube: ${posted} neue(s) Video(s) gepostet`, user: null, moderator: null, reason: null, fields: [] });
  return posted;
}

function start(client) {
  const run = async () => { for (const g of client.guilds.cache.values()) await checkGuild(g).catch(() => {}); };
  setTimeout(run, 60000);
  setInterval(run, 10 * 60000);
}

module.exports = { start, addFeed, removeFeed, checkGuild, fetchFeed, resolveChannel };
