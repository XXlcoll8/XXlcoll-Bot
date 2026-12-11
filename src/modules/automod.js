// Automod: Einladungslinks, Scam-/Phishing-Links, Spam, gleiche Nachricht in vielen Kanälen
// (typisch für gehackte Accounts), Massen-Erwähnungen, Wortfilter, Mindest-Kontoalter.
const { PermissionFlagsBits } = require('discord.js');
const store = require('../lib/store');
const { punish } = require('../lib/punish');
const { modlog } = require('../lib/log');
const { MAX_WARNINGS } = require('../lib/warnactions');
const { COLORS, isStaff, formatDuration } = require('../lib/util');
const i18n = require('../lib/i18n');
const guildprefs = require('../lib/guildprefs');
const phishing = require('../features/phishing');   // öffentliche Phishing-Domainliste (alle 6 h aktualisiert)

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

/**
 * Gibt einen Grund (in der Sprache lang) zurück, wenn die Nachricht wie Scam/Phishing aussieht, sonst null.
 * `listed(host)` = zusätzliche Prüfung gegen die Phishing-Liste (features/phishing.js); offizielle und erlaubte Domains nie.
 */
function scamReason(content, allowed = [], lang = i18n.DEFAULT_LANG, listed = null) {
  const tt = i18n.T(lang);
  const text = content.toLowerCase();
  const hosts = [...text.matchAll(URL_RE)].map((m) => m[1].replace(/^www\./, '').replace(/:\d+$/, ''));

  for (const host of hosts) {
    if (matchesDomain(host, IP_LOGGERS)) return tt('protection.automod.scam.ipLogger', { host });
    if (matchesDomain(host, OFFICIAL) || matchesDomain(host, allowed)) continue;
    if (typeof listed === 'function' && listed(host)) return tt('securityCore.phishing.reason', { host });
    const labels = host.split('.').slice(0, -1).join('.');               // ohne TLD
    const tokens = [labels.replace(/[.-]/g, ''), ...labels.split(/[.-]/)];
    for (const t of tokens) {
      if (t.length < 5) continue;
      for (const b of BRANDS) {
        if (t.includes(b)) return tt('protection.automod.scam.fake', { brand: b, host });
        if (Math.abs(t.length - b.length) <= 2 && levenshtein(t, b) <= 2) return tt('protection.automod.scam.lookalike', { brand: b, host });
      }
    }
  }
  if (hosts.length) {
    const bait = /(free|gratis|giveaway|gift|geschenk)/.test(text) && /(nitro|steam|skin|cs2|csgo|\$\d+|\d+\s?\$)/.test(text);
    if (bait && /@everyone|@here/.test(text)) return tt('protection.automod.scam.bait');
    if (/(nitro).{0,40}(free|gratis|3 months|1 month|for free)/.test(text)) return tt('protection.automod.scam.nitro');
    if (/(onlyfans|nudes|18\+|leaks?).{0,60}(free|gratis)/.test(text) && /@everyone|@here/.test(text)) return tt('protection.automod.scam.adult');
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
  const me = guild.members.me;
  for (const e of entries) {
    const ch = guild.channels.cache.get(e.channelId);
    // Ohne Löschrecht gar nicht erst versuchen – jede abgelehnte Anfrage (403) zählt gegen den Bot.
    if (!ch?.messages || !ch.permissionsFor(me)?.has([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.ManageMessages])) continue;
    await ch.messages.delete(e.id).catch(() => {});
  }
}

// Läuft für dieses Mitglied gerade schon eine Automod-Aktion? Mehrere Nachrichten derselben Welle kommen fast
// gleichzeitig an; ohne diese Sperre gäbe es für jede einen eigenen Timeout, eine eigene Verwarnung und einen Log-Eintrag.
const inFlight = new Map(); // `${guild}:${user}` → { punishing }
const IN_FLIGHT_TAIL_MS = 5000;

async function act(message, rule, action, opts = {}) {
  const member = message.member;
  const key = `${message.guild.id}:${member.id}`;
  const punishing = action !== 'delete';
  const running = inFlight.get(key);
  // Nur eine echte Strafe darf eine laufende „nur löschen“-Aktion noch überholen.
  if (running && (running.punishing || !punishing)) {
    if (message.deletable) await message.delete().catch(() => {});
    return;
  }
  const token = { punishing };
  inFlight.set(key, token);
  try {
    await enforce(message, rule, action, opts);
  } finally {
    setTimeout(() => { if (inFlight.get(key) === token) inFlight.delete(key); }, IN_FLIGHT_TAIL_MS).unref();
  }
}

async function enforce(message, rule, action, opts) {
  const member = message.member;
  const lang = i18n.guildLang(message.guild);
  const t = i18n.T(lang);
  if (opts.deleteEntries) await deleteTracked(message.guild, opts.deleteEntries);
  else if (message.deletable) await message.delete().catch(() => {});

  let detail = t('protection.automod.deleted');
  let caseSpec;   // undefined = Standard von lib/log.js (kind automod)
  if (action !== 'delete') {
    const r = await punish(member, action, { reason: t('protection.automod.reason', { rule }), timeoutMs: opts.timeoutMs, dm: opts.dm, lang });
    detail = r.detail;
    caseSpec = r.case;
  } else if (opts.dm) {
    await member.send(opts.dm).catch(() => {});
  }

  if (opts.warn) {
    const list = store.warnings(message.guild.id, member.id);
    if (list.length < MAX_WARNINGS) {
      list.push({ id: Date.now().toString(36), reason: t('protection.automod.reason', { rule }), modId: message.client.user.id, at: Date.now() });
      store.save();
    }
  }

  await modlog(message.guild, { kind: 'automod', case: caseSpec,
    title: t('protection.automod.title', { rule }),
    color: action === 'delete' ? COLORS.warn : COLORS.danger,
    user: member.user,
    moderator: t('protection.automod.moderator'),
    fields: [
      [t('modlog.f.action'), detail, false],
      [t('modlog.f.channel'), `<#${message.channelId}>`],
      [t('modlog.f.content'), (message.content || t('protection.automod.attachment')).slice(0, 900), false],
      ...(opts.extra ?? []),
    ],
  });
}

/** @returns {Promise<boolean>} true, wenn eingegriffen wurde */
async function handle(message) {
  const cfg = store.guild(message.guild.id).automod;
  if (!cfg.enabled || message.author.bot || message.webhookId || !message.member) return false;
  if (!guildprefs.enabled(message.guild, 'protection')) return false;   // Modul „Schutz“ abgeschaltet
  if (cfg.exemptChannels.includes(message.channelId)) return false;
  if (isStaff(message.member, cfg.exemptRoles)) return false;

  const content = message.content ?? '';
  const recent = track(message);
  const t = i18n.T(i18n.guildLang(message.guild));
  const server = message.guild.name;

  // 1) Scam / Phishing → gehackter Account sehr wahrscheinlich
  if (cfg.antiScam) {
    const usePhishingList = store.guild(message.guild.id).phishing?.enabled !== false;
    const why = scamReason(content, cfg.allowedDomains, i18n.guildLang(message.guild), usePhishingList ? phishing.isListed : null);
    if (why) {
      await act(message, t('protection.automod.rule.scam', { why }), cfg.compromisedAction ?? 'timeout', {
        timeoutMs: 86400000,
        deleteEntries: recent,
        dm: t('protection.automod.dm.scam', { server }),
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
        await act(message, t('protection.automod.rule.duplicate'), cfg.compromisedAction ?? 'timeout', {
          timeoutMs: 86400000,
          deleteEntries: same,
          dm: t('protection.automod.dm.duplicate', { server }),
          extra: [[t('modlog.f.channels'), [...channels].map((c) => `<#${c}>`).join(' ')]],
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
      await act(message, t('protection.automod.rule.spam'), 'timeout', { timeoutMs: 10 * 60000, deleteEntries: burst, warn: true });
      history.delete(`${message.guild.id}:${message.author.id}`);
      return true;
    }
  }

  // 4) Massen-Erwähnungen
  if (cfg.antiMassMention) {
    const count = message.mentions.users.size + message.mentions.roles.size;
    if (count >= cfg.massMentionLimit) {
      await act(message, t('protection.automod.rule.massMention', { count }), 'timeout', { timeoutMs: 60 * 60000, warn: true });
      return true;
    }
  }

  // 5) Fremde Server-Einladungen
  if (cfg.antiInvite) {
    for (const m of content.matchAll(INVITE_RE)) {
      if (!(await isOwnInvite(message.guild, m[1]))) {
        await act(message, t('protection.automod.rule.invite'), 'delete', {
          dm: t('protection.automod.dm.invite', { server }),
        });
        return true;
      }
    }
  }

  // 6) Wortfilter
  if (cfg.badWords.length) {
    const lower = content.toLowerCase();
    const hit = cfg.badWords.find((w) => typeof w === 'string' && w.trim() && new RegExp(`(^|[^\\p{L}\\p{N}])${w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}($|[^\\p{L}\\p{N}])`, 'iu').test(lower));
    if (hit) {
      await act(message, t('protection.automod.rule.word'), 'delete', {
        warn: true,
        dm: t('protection.automod.dm.word', { server }),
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
  if (!guildprefs.enabled(member.guild, 'protection')) return false;
  const age = Date.now() - member.user.createdTimestamp;
  if (age >= cfg.minAccountAgeDays * 86400000) return false;
  if (!member.kickable) return false;
  const lang = i18n.guildLang(member.guild);
  const t = i18n.T(lang);
  const days = cfg.minAccountAgeDays;
  await member.send(t('protection.automod.dm.tooNew', { server: member.guild.name, days })).catch(() => {});
  await member.kick(t('protection.automod.tooNewAudit', { days })).catch(() => {});
  await modlog(member.guild, { kind: 'automod',
    title: t('protection.automod.tooNewTitle'),
    color: COLORS.warn,
    user: member.user,
    moderator: t('protection.automod.moderator'),
    fields: [[t('modlog.f.accountAge'), formatDuration(age, lang)], [t('modlog.f.minimum'), t('protection.automod.status.days', { days })]],
  });
  return true;
}

// ---------- Grenzen für Wortfilter und erlaubte Domains ----------
const MAX_WORDS = 200, MAX_WORD_LENGTH = 60, MAX_DOMAINS = 200, MAX_DOMAIN_LENGTH = 253;

/** Darf dieses (bereits getrimmte, kleingeschriebene) Wort NEU in den Wortfilter? Fehlertext (Sprache lang) oder null. */
function wordProblem(list, word, lang = i18n.DEFAULT_LANG) {
  if (typeof word !== 'string' || !word.trim()) return i18n.t(lang, 'protection.automod.wordEmpty');
  if (word.length > MAX_WORD_LENGTH) return i18n.t(lang, 'protection.automod.wordTooLong', { max: MAX_WORD_LENGTH });
  if (list.length >= MAX_WORDS) return i18n.t(lang, 'protection.automod.wordsFull', { max: MAX_WORDS });
  return null;
}

/** Darf diese Domain NEU auf die Ausnahmeliste des Scam-Filters? Fehlertext (Sprache lang) oder null. */
function domainProblem(list, domain, lang = i18n.DEFAULT_LANG) {
  if (typeof domain !== 'string' || !domain.trim() || /\s/.test(domain)) return i18n.t(lang, 'protection.automod.domainInvalid');
  if (domain.length > MAX_DOMAIN_LENGTH) return i18n.t(lang, 'protection.automod.domainTooLong', { max: MAX_DOMAIN_LENGTH });
  if (list.length >= MAX_DOMAINS) return i18n.t(lang, 'protection.automod.domainsFull', { max: MAX_DOMAINS });
  return null;
}

module.exports = { handle, onJoin, scamReason, levenshtein, wordProblem, domainProblem, MAX_WORDS, MAX_DOMAINS };
