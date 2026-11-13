// Automod: Einladungslinks, Scam-/Phishing-Links, Spam, gleiche Nachricht in vielen Kanälen
// (typisch für gehackte Accounts), Massen-Erwähnungen, Wortfilter, Mindest-Kontoalter.
const { PermissionFlagsBits } = require('discord.js');
const store = require('../lib/store');
const { punish } = require('../lib/punish');
const { modlog } = require('../lib/log');
const { COLORS, isStaff, formatDuration } = require('../lib/util');

// ---------- Scam-Erkennung ----------
const OFFICIAL = [
  'discord.com', 'discord.gg', 'discordapp.com', 'discordapp.net', 'discord.media', 'discord.new', 'discord.gift', 'discordstatus.com', 'dis.gd',
  'steampowered.com', 'steamcommunity.com', 'steamstatic.com', 'steamgames.com', 'steam-chat.com', 'steamdeck.com', 's.team',
  'epicgames.com', 'unrealengine.com', 'gog.com', 'humblebundle.com', 'fanatical.com', 'ea.com', 'ubisoft.com', 'xbox.com', 'playstation.com', 'nintendo.com',
  // bekannte, seriöse Seiten mit Markennamen im Domainnamen
  'discord.js.org', 'discordjs.guide', 'discord.bots.gg', 'discordbotlist.com', 'disboard.org', 'discords.com', 'discordservers.com',
  'discordpy.readthedocs.io', 'discord.dev', 'discord.co', 'discord.design', 'discordmerch.com', 'discord.me', 'discordlist.gg',
  'steamdb.info', 'steamcharts.com', 'steamgifts.com', 'steamtrades.com', 'steamladder.com', 'steamrep.com', 'steamid.io',
];
const BRANDS = ['discord', 'discordapp', 'discordgift', 'steamcommunity', 'steampowered', 'steamcomunity', 'epicgames'];
const IP_LOGGERS = ['grabify.link', 'iplogger.org', 'iplogger.com', 'iplogger.ru', '2no.co', 'yip.su', 'blasze.tk', 'ps3cfw.com', 'gyazo.in', 'bmwforum.co', 'leancoding.co', 'stopify.co', 'freegiftcards.co', 'joinmy.site', 'curiouscat.club', 'catsnthings.fun', 'catsnthing.com', 'xn--yutube-iqc.com', 'quickmessage.us', 'spottyfly.com', 'iplis.ru', 'shrekis.life'];

const URL_RE = /https?:\/\/([^\s/?#<>]+)[^\s<>]*/gi;
const INVITE_RE = /(?:discord(?:app)?\.com\/invite|discord\.(?:gg|io|me|li|link)|dsc\.gg|invite\.gg)\/([\w-]{2,})/gi;

function levenshtein(a, b) {
  const dp = Array.from({ length: a.length + 1 }, (_, i) => [i]);
  for (let j = 1; j <= b.length; j++) dp[0][j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
  }
  return dp[a.length][b.length];
}

const matchesDomain = (host, list) => list.some((d) => host === d || host.endsWith('.' + d));

/** Gibt einen Grund zurück, wenn die Nachricht wie Scam/Phishing aussieht, sonst null. */
function scamReason(content, allowed = []) {
  const text = content.toLowerCase();
  const hosts = [...text.matchAll(URL_RE)].map((m) => m[1].replace(/^www\./, '').replace(/:\d+$/, ''));

  for (const host of hosts) {
    if (matchesDomain(host, IP_LOGGERS)) return `IP-Logger-Link (${host})`;
    if (matchesDomain(host, OFFICIAL) || matchesDomain(host, allowed)) continue;
    const labels = host.split('.').slice(0, -1).join('.');               // ohne TLD
    const tokens = [labels.replace(/[.-]/g, ''), ...labels.split(/[.-]/)];
    for (const t of tokens) {
      if (t.length < 5) continue;
      for (const b of BRANDS) {
        if (t.includes(b)) return `Gefälschte ${b}-Domain (${host})`;
        if (Math.abs(t.length - b.length) <= 2 && levenshtein(t, b) <= 2) return `Nachgemachte ${b}-Domain (${host})`;
      }
    }
  }
  if (hosts.length) {
    const bait = /(free|gratis|giveaway|gift|geschenk)/.test(text) && /(nitro|steam|skin|cs2|csgo|\$\d+|\d+\s?\$)/.test(text);
    if (bait && /@everyone|@here/.test(text)) return 'Nitro-/Steam-Köder mit @everyone und Link';
    if (/(nitro).{0,40}(free|gratis|3 months|1 month|for free)/.test(text)) return 'Gratis-Nitro-Köder';
    if (/(onlyfans|nudes|18\+|leaks?).{0,60}(free|gratis)/.test(text) && /@everyone|@here/.test(text)) return '@everyone-Spam mit Erwachsenen-Köder';
  }
  return null;
}

// ---------- Eigene Einladungen erlauben ----------
const ownInvites = new Map(); // guildId → { codes:Set, expires }
async function isOwnInvite(guild, code) {
  if (guild.vanityURLCode && guild.vanityURLCode.toLowerCase() === code.toLowerCase()) return true;
  let entry = ownInvites.get(guild.id);
  if (!entry || entry.expires < Date.now()) {
    const codes = new Set();
    if (guild.members.me.permissions.has(PermissionFlagsBits.ManageGuild)) {
      const invites = await guild.invites.fetch().catch(() => null);
      invites?.forEach((i) => codes.add(i.code));
    }
    entry = { codes, expires: Date.now() + 15 * 60000 };
    ownInvites.set(guild.id, entry);
  }
  return entry.codes.has(code);
}

// ---------- Spam-Tracker ----------
const history = new Map(); // `${guild}:${user}` → [{t, channelId, id, sig}]
const WINDOW = 60000;

function signature(message) {
  const text = message.content.toLowerCase().replace(/\s+/g, ' ').trim();
  const files = [...message.attachments.values()].map((a) => `${a.name}:${a.size}`).join('|');
  return text.length >= 8 || files ? `${text}#${files}` : null;
}

function track(message) {
  const key = `${message.guild.id}:${message.author.id}`;
  const now = Date.now();
  const list = (history.get(key) ?? []).filter((e) => now - e.t < WINDOW);
  list.push({ t: now, channelId: message.channelId, id: message.id, sig: signature(message) });
  history.set(key, list);
  return list;
}

setInterval(() => {
  const now = Date.now();
  for (const [k, list] of history) if (!list.some((e) => now - e.t < WINDOW)) history.delete(k);
}, 120000).unref();

async function deleteTracked(guild, entries) {
  for (const e of entries) {
    const ch = guild.channels.cache.get(e.channelId);
    await ch?.messages?.delete(e.id).catch(() => {});
  }
}

async function act(message, rule, action, opts = {}) {
  const member = message.member;
  if (opts.deleteEntries) await deleteTracked(message.guild, opts.deleteEntries);
  else await message.delete().catch(() => {});

  let detail = 'Nachricht gelöscht';
  if (action !== 'delete') {
    const r = await punish(member, action, { reason: `Automod: ${rule}`, timeoutMs: opts.timeoutMs, dm: opts.dm });
    detail = r.detail;
  } else if (opts.dm) {
    await member.send(opts.dm).catch(() => {});
  }

  if (opts.warn) {
    store.warnings(message.guild.id, member.id).push({ id: Date.now().toString(36), reason: `Automod: ${rule}`, modId: message.client.user.id, at: Date.now() });
    store.save();
  }

  await modlog(message.guild, { kind: 'automod',
    title: `🛡️ Automod: ${rule}`,
    color: action === 'delete' ? COLORS.warn : COLORS.danger,
    user: member.user,
    moderator: 'Automod',
    fields: [
      ['Aktion', detail, false],
      ['Kanal', `<#${message.channelId}>`],
      ['Inhalt', (message.content || '*(Anhang)*').slice(0, 900), false],
      ...(opts.extra ?? []),
    ],
  });
}

/** @returns {Promise<boolean>} true, wenn eingegriffen wurde */
async function handle(message) {
  const cfg = store.guild(message.guild.id).automod;
  if (!cfg.enabled || message.author.bot || message.webhookId || !message.member) return false;
  if (cfg.exemptChannels.includes(message.channelId)) return false;
  if (isStaff(message.member, cfg.exemptRoles)) return false;

  const content = message.content ?? '';
  const recent = track(message);

  // 1) Scam / Phishing → gehackter Account sehr wahrscheinlich
  if (cfg.antiScam) {
    const why = scamReason(content, cfg.allowedDomains);
    if (why) {
      await act(message, `Scam-Link – ${why}`, cfg.compromisedAction ?? 'timeout', {
        timeoutMs: 86400000,
        deleteEntries: recent,
        dm: `🚫 Deine Nachricht auf **${message.guild.name}** wurde als Scam/Phishing erkannt und entfernt. Falls du das nicht selbst warst: Passwort ändern und 2FA aktivieren!`,
      });
      return true;
    }
  }

  // 2) Gleiche Nachricht in ≥3 Kanälen innerhalb 60 s → gehackter Account / Spam-Bot
  if (cfg.antiDuplicate) {
    const sig = signature(message);
    if (sig) {
      const same = recent.filter((e) => e.sig === sig);
      const channels = new Set(same.map((e) => e.channelId));
      if (channels.size >= 3) {
        await act(message, 'Gleiche Nachricht in mehreren Kanälen', cfg.compromisedAction ?? 'timeout', {
          timeoutMs: 86400000,
          deleteEntries: same,
          dm: `🚫 Du hast auf **${message.guild.name}** dieselbe Nachricht in mehreren Kanälen gepostet – das sieht nach einem gehackten Account aus. Bitte Passwort ändern und 2FA aktivieren.`,
          extra: [['Kanäle', [...channels].map((c) => `<#${c}>`).join(' ')]],
        });
        history.delete(`${message.guild.id}:${message.author.id}`);
        return true;
      }
    }
  }

  // 3) Flood: ≥7 Nachrichten in 7 Sekunden
  if (cfg.antiSpam) {
    const burst = recent.filter((e) => Date.now() - e.t < 7000);
    if (burst.length >= 7) {
      await act(message, 'Spam (zu viele Nachrichten)', 'timeout', { timeoutMs: 10 * 60000, deleteEntries: burst, warn: true });
      history.delete(`${message.guild.id}:${message.author.id}`);
      return true;
    }
  }

  // 4) Massen-Erwähnungen
  if (cfg.antiMassMention) {
    const count = message.mentions.users.size + message.mentions.roles.size;
    if (count >= cfg.massMentionLimit) {
      await act(message, `Massen-Erwähnung (${count})`, 'timeout', { timeoutMs: 60 * 60000, warn: true });
      return true;
    }
  }

  // 5) Fremde Server-Einladungen
  if (cfg.antiInvite) {
    for (const m of content.matchAll(INVITE_RE)) {
      if (!(await isOwnInvite(message.guild, m[1]))) {
        await act(message, 'Fremde Discord-Einladung', 'delete', {
          dm: `ℹ️ Einladungen zu anderen Servern sind auf **${message.guild.name}** nicht erlaubt – deine Nachricht wurde entfernt.`,
        });
        return true;
      }
    }
  }

  // 6) Wortfilter
  if (cfg.badWords.length) {
    const lower = content.toLowerCase();
    const hit = cfg.badWords.find((w) => new RegExp(`(^|[^\\p{L}\\p{N}])${w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}($|[^\\p{L}\\p{N}])`, 'iu').test(lower));
    if (hit) {
      await act(message, 'Gefiltertes Wort', 'delete', {
        warn: true,
        dm: `ℹ️ Deine Nachricht auf **${message.guild.name}** enthielt ein gesperrtes Wort und wurde entfernt.`,
      });
      return true;
    }
  }
  return false;
}

/** Beim Beitritt: zu junge Accounts kicken. @returns true, wenn gekickt */
async function onJoin(member) {
  const cfg = store.guild(member.guild.id).automod;
  if (!cfg.enabled || !cfg.minAccountAgeDays || member.user.bot) return false;
  const age = Date.now() - member.user.createdTimestamp;
  if (age >= cfg.minAccountAgeDays * 86400000) return false;
  if (!member.kickable) return false;
  await member.send(`ℹ️ Dein Discord-Account ist zu neu für **${member.guild.name}** (mindestens ${cfg.minAccountAgeDays} Tage). Versuch es später noch einmal.`).catch(() => {});
  await member.kick(`Account jünger als ${cfg.minAccountAgeDays} Tage`).catch(() => {});
  await modlog(member.guild, { kind: 'automod',
    title: '🛡️ Automod: Account zu neu – gekickt',
    color: COLORS.warn,
    user: member.user,
    moderator: 'Automod',
    fields: [['Account-Alter', formatDuration(age)], ['Minimum', `${cfg.minAccountAgeDays} Tage`]],
  });
  return true;
}

module.exports = { handle, onJoin, scamReason, levenshtein };
