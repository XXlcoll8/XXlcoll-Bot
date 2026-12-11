// Server-Backups: Rollen, Kanäle (mit Berechtigungen), Server-Einstellungen und die Bot-Konfiguration des Servers.
// Dateien unter data/backups/<guildId>/<id>.json (id = Erstellzeit in ms, Modus 600), die neuesten backups.keep bleiben.
// Wiederherstellen legt nur Fehlendes an und setzt Rechte zurück – es wird NIE etwas gelöscht.
// Nur Eigentümer oder Administratoren dürfen wiederherstellen/löschen (Bestätigungs-Knopf mit Zusammenfassung).
const fs = require('fs');
const path = require('path');
const {
  PermissionFlagsBits: F, PermissionsBitField, ChannelType, OverwriteType, ButtonBuilder, ButtonStyle, ActionRowBuilder, MessageFlags,
} = require('discord.js');
const store = require('../lib/store');
const i18n = require('../lib/i18n');
const guildprefs = require('../lib/guildprefs');
const { embed, COLORS, errInfo, cleanLog, truncate, ts } = require('../lib/util');

const VERSION = 1;
const MAX_KEEP = 25;
const MAX_FILE = 20 * 1024 * 1024;          // größere Dateien werden nicht gelesen
const ID_RE = /^\d{12,16}$/;
const GUILD_RE = /^\d{15,22}$/;
let DELAY = 400;                             // Pause zwischen Discord-Aufrufen beim Wiederherstellen (Rate-Limit)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const running = new Set();                   // Server, auf denen gerade wiederhergestellt wird
const newest = new Map();                    // guildId → Zeit des neuesten Backups (Cache für den Ticker)

/** Laufzeit-Zustand, der beim Zurückspielen der Bot-Konfiguration erhalten bleibt (sonst kaputte Zähler/offene Tickets). */
const KEEP_PATHS = ['upgrades', 'general.onboarded', 'general.languageSetAt', 'tickets.open', 'tickets.counter', 'tickets.meta',
  'suggestions.counter', 'cases.counter', 'honeypot.count', 'lockdown', 'appearance', 'nativeAutomod.ruleIds'];
const BAD_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

// ---------- Dateien ----------

function dir(guildId) {
  if (!GUILD_RE.test(String(guildId))) throw new Error('bad guild id');
  return path.join(store.DATA_DIR, 'backups', String(guildId));
}
function file(guildId, id) {
  if (!ID_RE.test(String(id))) return null;
  return path.join(dir(guildId), `${id}.json`);
}
function ids(guildId) {
  try {
    return fs.readdirSync(dir(guildId)).map((f) => f.match(/^(\d{12,16})\.json$/)?.[1]).filter(Boolean).sort((a, b) => Number(b) - Number(a));
  } catch { return []; }
}
function read(guildId, id) {
  const f = file(guildId, id);
  if (!f) return null;
  try {
    if (fs.statSync(f).size > MAX_FILE) return null;
    const data = JSON.parse(fs.readFileSync(f, 'utf8'));
    return data?.version && data.guildId === String(guildId) ? data : null;
  } catch { return null; }
}
function write(guildId, id, data) {
  const d = dir(guildId);
  fs.mkdirSync(d, { recursive: true, mode: 0o700 });
  const f = file(guildId, id);
  const tmp = `${f}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data), { mode: 0o600 });
  fs.renameSync(tmp, f);
  try { fs.chmodSync(f, 0o600); } catch { /* Windows */ }
}
const keepCount = (guildId) => Math.min(MAX_KEEP, Math.max(1, Math.floor(Number(store.guild(guildId).backups?.keep)) || 5));

/** Nur die neuesten `keep` Backups behalten. Gibt die gelöschten IDs zurück. */
function rotate(guildId, keep = keepCount(guildId)) {
  const gone = ids(guildId).slice(keep);
  for (const id of gone) { try { fs.rmSync(file(guildId, id), { force: true }); } catch { /* egal */ } }
  return gone;
}

// ---------- Schnappschuss ----------

const values = (x) => [...(x?.cache?.values?.() ?? [])];
const bits = (p) => String(p?.bitfield ?? p ?? 0n);
const roleColor = (r) => r.colors?.primaryColor ?? r.color ?? 0;
const isThread = (c) => Boolean(c.isThread?.()) || [ChannelType.PublicThread, ChannelType.PrivateThread, ChannelType.AnnouncementThread].includes(c.type);

/** Reiner Schnappschuss aus den Caches (kein Discord-Aufruf). */
function snapshot(guild) {
  const everyone = guild.id;
  const roleName = (id) => guild.roles.cache.get(id)?.name ?? null;
  const chName = (id) => (id ? guild.channels.cache.get(id)?.name ?? null : null);
  const roles = values(guild.roles).map((r) => ({
    id: r.id, name: r.name, color: roleColor(r), hoist: Boolean(r.hoist), mentionable: Boolean(r.mentionable),
    permissions: bits(r.permissions), position: r.position ?? 0, managed: Boolean(r.managed), everyone: r.id === everyone,
    icon: typeof r.iconURL === 'function' ? (r.iconURL({ size: 128 }) ?? null) : null, unicodeEmoji: r.unicodeEmoji ?? null,
  })).sort((a, b) => b.position - a.position);
  const channels = values(guild.channels).filter((c) => !isThread(c)).map((c) => ({
    id: c.id, type: c.type, name: c.name, topic: c.topic ?? null, nsfw: Boolean(c.nsfw), rateLimitPerUser: c.rateLimitPerUser ?? 0,
    bitrate: c.bitrate ?? null, userLimit: c.userLimit ?? null, parentId: c.parentId ?? null, parentName: chName(c.parentId),
    position: c.rawPosition ?? c.position ?? 0,
    overwrites: values(c.permissionOverwrites).map((o) => ({
      id: o.id, type: o.type === OverwriteType.Member || o.type === 'member' ? 'member' : 'role',
      name: o.id === everyone ? '@everyone' : roleName(o.id), allow: bits(o.allow), deny: bits(o.deny),
    })),
  })).sort((a, b) => (a.type === ChannelType.GuildCategory ? 0 : 1) - (b.type === ChannelType.GuildCategory ? 0 : 1) || a.position - b.position);
  const settings = {
    name: guild.name, verificationLevel: guild.verificationLevel ?? 0, defaultMessageNotifications: guild.defaultMessageNotifications ?? 0,
    explicitContentFilter: guild.explicitContentFilter ?? 0, afkTimeout: guild.afkTimeout ?? 300,
    afkChannelId: guild.afkChannelId ?? null, afkChannelName: chName(guild.afkChannelId),
    systemChannelId: guild.systemChannelId ?? null, systemChannelName: chName(guild.systemChannelId),
    rulesChannelId: guild.rulesChannelId ?? null, rulesChannelName: chName(guild.rulesChannelId),
  };
  return { roles, channels, settings, config: JSON.parse(JSON.stringify(store.guild(guild.id))) };
}

const meta = (data) => ({
  id: data.id, createdAt: data.createdAt, auto: !data.by, by: data.by ?? null, guildName: data.guildName,
  roles: data.roles?.filter((r) => !r.everyone && !r.managed).length ?? 0,
  channels: data.channels?.filter((c) => c.type !== ChannelType.GuildCategory).length ?? 0,
  categories: data.channels?.filter((c) => c.type === ChannelType.GuildCategory).length ?? 0,
  overwrites: data.channels?.reduce((n, c) => n + (c.overwrites?.length ?? 0), 0) ?? 0,
  hasConfig: Boolean(data.config),
});

// ---------- öffentliche Funktionen (auch fürs Dashboard) ----------

/** Liste der Backups, neueste zuerst: [{ id, createdAt, auto, by, guildName, roles, channels, categories, overwrites, hasConfig }] */
function list(guild) {
  return ids(guild.id).map((id) => read(guild.id, id)).filter(Boolean).map(meta);
}

/** Neues Backup. by = { id, tag } | User | GuildMember | null (automatisch). Gibt meta zurück. */
function create(guild, by = null) {
  let id = Date.now();
  const existing = new Set(ids(guild.id));
  while (existing.has(String(id))) id++;
  const who = by ? { id: String(by.id), tag: String(by.user?.tag ?? by.tag ?? by.user?.username ?? by.username ?? by.id).slice(0, 64) } : null;
  const data = { version: VERSION, id: String(id), guildId: guild.id, guildName: guild.name, createdAt: id, by: who, ...snapshot(guild) };
  write(guild.id, String(id), data);
  newest.set(guild.id, id);
  rotate(guild.id);
  return meta(data);
}

/** Details eines Backups oder null: meta + settings. */
function info(guild, id) {
  const data = read(guild.id, id);
  if (!data) return null;
  return { ...meta(data), settings: data.settings, roleNames: data.roles.filter((r) => !r.everyone && !r.managed).map((r) => r.name).slice(0, 250),
    channelNames: data.channels.map((c) => c.name).slice(0, 500) };
}

/** Backup löschen. true = gelöscht. */
function remove(guild, id) {
  const f = file(guild.id, id);
  if (!f || !fs.existsSync(f)) return false;
  fs.rmSync(f, { force: true });
  newest.delete(guild.id);
  return true;
}

/** Darf dieses Mitglied wiederherstellen/löschen? Nur Eigentümer oder Administrator. Fehlertext oder null. */
function restoreProblem(member, lang = i18n.DEFAULT_LANG) {
  if (!member) return null;   // null = Bot-Besitzer (Dashboard-Schlüssel)
  if (member.id === member.guild?.ownerId) return null;
  if (member.permissions?.has?.(F.Administrator)) return null;
  return i18n.t(lang, 'sectools.backup.needAdmin');
}

// ---------- Plan ----------

function botInfo(guild) {
  const me = guild.members.me;
  const perms = me?.permissions ?? new PermissionsBitField();
  const admin = perms.has(F.Administrator);
  return {
    top: me?.roles?.highest?.position ?? 0,
    admin,
    perms: admin ? PermissionsBitField.All : BigInt(perms.bitfield ?? 0n),
    manageRoles: admin || perms.has(F.ManageRoles),
    manageChannels: admin || perms.has(F.ManageChannels),
    manageGuild: admin || perms.has(F.ManageGuild),
  };
}

/** Wunsch-Rechte auf das begrenzen, was der Bot selbst hat; Rechte außerhalb seiner Reichweite bleiben wie sie sind. */
function limitPerms(wanted, current, botPerms) {
  return (BigInt(wanted) & botPerms) | (BigInt(current) & ~botPerms);
}

/**
 * Was würde ein Zurückspielen ändern? Rein (nur Caches lesen). Ergebnis ist JSON-tauglich:
 * { id, createdAt, roles: { create: [{ sid, name }], update: [{ id, name }], skipped: [{ name, reason }] },
 *   channels: { create: [{ sid, name, type, parent }] }, overwrites: [{ channelId|null, channelSid, channelName, targetName, … }],
 *   settings: [{ key, from, to }], config: boolean, missing: ['ManageRoles' …], empty: boolean }
 */
function buildPlan(guild, data) {
  const bot = botInfo(guild);
  const plan = { id: data.id, createdAt: data.createdAt, roles: { create: [], update: [], skipped: [] }, channels: { create: [] }, overwrites: [], settings: [], config: Boolean(data.config), missing: [] };
  if (!bot.manageRoles) plan.missing.push('ManageRoles');
  if (!bot.manageChannels) plan.missing.push('ManageChannels');
  if (!bot.manageGuild) plan.missing.push('ManageGuild');

  // Rollen: Zuordnung über den Namen (mehrfach vorhandene Namen werden der Reihe nach verbraucht)
  const byName = new Map();
  for (const r of values(guild.roles).sort((a, b) => b.position - a.position)) {
    if (r.id === guild.id) continue;
    if (!byName.has(r.name)) byName.set(r.name, []);
    byName.get(r.name).push(r);
  }
  const roleMap = {};   // Backup-Rollen-ID → aktuelle ID oder 'new:<sid>'
  for (const sr of data.roles) {
    if (sr.everyone) {
      roleMap[sr.id] = guild.id;
      const cur = guild.roles.cache.get(guild.id);
      const want = limitPerms(sr.permissions, bits(cur?.permissions), bot.perms);
      if (cur && want !== BigInt(bits(cur.permissions))) {
        if (bot.manageRoles) plan.roles.update.push({ id: guild.id, name: '@everyone', permissions: String(want) });
        else plan.roles.skipped.push({ name: '@everyone', reason: 'botPerms' });
      }
      continue;
    }
    const match = byName.get(sr.name)?.shift();
    if (match) {
      roleMap[sr.id] = match.id;
      const want = limitPerms(sr.permissions, bits(match.permissions), bot.perms);
      if (want === BigInt(bits(match.permissions))) continue;
      if (match.managed) plan.roles.skipped.push({ name: sr.name, reason: 'managed' });
      else if (match.position >= bot.top) plan.roles.skipped.push({ name: sr.name, reason: 'above' });
      else if (!bot.manageRoles) plan.roles.skipped.push({ name: sr.name, reason: 'botPerms' });
      else plan.roles.update.push({ id: match.id, name: sr.name, permissions: String(want) });
      continue;
    }
    if (sr.managed) continue;   // Bot-/Booster-Rollen legt Discord selbst an
    roleMap[sr.id] = `new:${sr.id}`;
    if (bot.manageRoles) plan.roles.create.push({ sid: sr.id, name: sr.name });
    else plan.roles.skipped.push({ name: sr.name, reason: 'botPerms' });
  }
  const roleBelowBot = (id) => {
    if (String(id).startsWith('new:')) return true;   // neue Rollen landen unten
    if (id === guild.id) return true;
    const r = guild.roles.cache.get(id);
    return Boolean(r && !r.managed && r.position < bot.top);
  };

  // Kanäle: Zuordnung über Typ + Name + Name der Kategorie
  const key = (type, name, parent) => `${type}|${name}|${parent ?? ''}`;
  const byKey = new Map();
  for (const c of values(guild.channels).filter((c) => !isThread(c)).sort((a, b) => (a.rawPosition ?? 0) - (b.rawPosition ?? 0))) {
    const k = key(c.type, c.name, c.parentId ? guild.channels.cache.get(c.parentId)?.name : null);
    if (!byKey.has(k)) byKey.set(k, []);
    byKey.get(k).push(c);
  }
  const chanMap = {};
  for (const sc of data.channels) {
    const match = byKey.get(key(sc.type, sc.name, sc.parentName))?.shift();
    if (match) { chanMap[sc.id] = match.id; continue; }
    chanMap[sc.id] = `new:${sc.id}`;
    if (bot.manageChannels) plan.channels.create.push({ sid: sc.id, name: sc.name, type: sc.type, parent: sc.parentName ?? null });
  }

  // Berechtigungen bestehender Kanäle (neue Kanäle bekommen sie direkt beim Anlegen)
  if (bot.manageRoles || bot.admin) {
    for (const sc of data.channels) {
      const cid = chanMap[sc.id];
      if (cid.startsWith('new:')) continue;
      const ch = guild.channels.cache.get(cid);
      for (const o of sc.overwrites ?? []) {
        const target = o.type === 'member' ? (guild.members.cache.has(o.id) ? o.id : null) : roleMap[o.id];
        if (!target || (o.type !== 'member' && !roleBelowBot(target))) continue;
        const cur = target.startsWith('new:') ? null : ch?.permissionOverwrites?.cache?.get(target);
        const allow = BigInt(o.allow) & bot.perms, deny = BigInt(o.deny) & bot.perms;
        if (cur && BigInt(bits(cur.allow)) === allow && BigInt(bits(cur.deny)) === deny) continue;
        if (!allow && !deny && !cur) continue;
        plan.overwrites.push({ channelId: cid, channelName: sc.name, target, targetName: o.name ?? o.id, type: o.type, allow: String(allow), deny: String(deny) });
      }
    }
  }

  // Server-Einstellungen
  if (bot.manageGuild) {
    const s = data.settings ?? {};
    for (const k of ['name', 'verificationLevel', 'defaultMessageNotifications', 'explicitContentFilter', 'afkTimeout']) {
      if (s[k] !== undefined && s[k] !== null && s[k] !== guild[k]) plan.settings.push({ key: k, from: guild[k] ?? null, to: s[k] });
    }
    for (const k of ['afkChannel', 'systemChannel', 'rulesChannel']) {
      const sid = s[`${k}Id`];
      if (!sid || !chanMap[sid]) continue;
      const cur = guild[`${k}Id`] ?? null;
      if (cur === chanMap[sid]) continue;
      plan.settings.push({ key: k, from: cur ? guild.channels.cache.get(cur)?.name ?? cur : null, to: s[`${k}Name`] ?? sid, sid });
    }
  }
  plan.roleMap = roleMap;
  plan.chanMap = chanMap;
  plan.empty = !plan.roles.create.length && !plan.roles.update.length && !plan.channels.create.length && !plan.overwrites.length && !plan.settings.length;
  return plan;
}

/** Plan fürs Dashboard / die Bestätigung, oder null wenn es das Backup nicht gibt. */
function restorePlan(guild, id) {
  const data = read(guild.id, id);
  if (!data) return null;
  const { roleMap, chanMap, ...plan } = buildPlan(guild, data);
  return plan;
}

// ---------- Wiederherstellen ----------

function getPath(o, p) { return p.split('.').reduce((x, k) => (x && typeof x === 'object' ? x[k] : undefined), o); }
function setPath(o, p, v) {
  const parts = p.split('.');
  let x = o;
  for (const k of parts.slice(0, -1)) { if (!x[k] || typeof x[k] !== 'object') x[k] = {}; x = x[k]; }
  if (v === undefined) delete x[parts.at(-1)]; else x[parts.at(-1)] = v;
}
/** IDs ersetzen (alte Kanal-/Rollen-IDs → neu angelegte), gefährliche Schlüssel verwerfen. */
function remap(v, map) {
  if (typeof v === 'string') return Object.hasOwn(map, v) ? map[v] : v;
  if (Array.isArray(v)) return v.map((x) => remap(x, map));
  if (v && typeof v === 'object') {
    const out = {};
    for (const [k, x] of Object.entries(v)) if (!BAD_KEYS.has(k)) out[Object.hasOwn(map, k) ? map[k] : k] = remap(x, map);
    return out;
  }
  return v;
}

/** Bot-Konfiguration aus dem Backup übernehmen (gleiches Objekt behalten – store.guild() liefert immer dasselbe). */
function restoreConfig(guildId, config, idMap) {
  const cur = store.guild(guildId);
  const next = remap(config, idMap);
  for (const p of KEEP_PATHS) setPath(next, p, structuredClone(getPath(cur, p)));
  for (const k of Object.keys(store.GUILD_DEFAULTS)) {
    if (!Object.hasOwn(next, k) || BAD_KEYS.has(k)) continue;
    const def = store.GUILD_DEFAULTS[k];
    cur[k] = def && typeof def === 'object' && !Array.isArray(def) ? store._deepMerge(def, next[k]) : next[k];
  }
  if (Object.hasOwn(next, 'upgrades')) cur.upgrades = next.upgrades;
  store.save();
}

function overwriteOptions(allow, deny) {
  const o = {};
  for (const name of new PermissionsBitField(BigInt(allow)).toArray()) o[name] = true;
  for (const name of new PermissionsBitField(BigInt(deny)).toArray()) o[name] = false;
  return o;
}

const MAX_BITRATE = { 0: 96000, 1: 128000, 2: 256000, 3: 384000 };

/**
 * Backup zurückspielen. by = GuildMember (Rechte werden geprüft) oder null (Bot-Besitzer/Dashboard-Schlüssel).
 * opts = { config: boolean, onProgress?: (done, total, step) => void }
 * Ergebnis: { ok, error?, rolesCreated, rolesUpdated, channelsCreated, overwrites, settings, config, failed: [{ step, name, error }] }
 */
async function restore(guild, id, opts = {}, by = null) {
  const problem = restoreProblem(by, opts.lang);
  if (problem) return { ok: false, error: 'forbidden', text: problem };
  if (running.has(guild.id)) return { ok: false, error: 'running' };
  const data = read(guild.id, id);
  if (!data) return { ok: false, error: 'notFound' };
  running.add(guild.id);
  const report = { ok: true, rolesCreated: 0, rolesUpdated: 0, channelsCreated: 0, overwrites: 0, settings: 0, config: false, failed: [] };
  const reason = `Backup ${id}${by ? ` · ${cleanLog(by.user?.tag ?? by.id, 40)}` : ''}`.slice(0, 400);
  try {
    const plan = buildPlan(guild, data);
    const total = plan.roles.create.length + plan.roles.update.length + plan.channels.create.length + plan.overwrites.length + (plan.settings.length ? 1 : 0) + (opts.config ? 1 : 0);
    let done = 0;
    const step = async (kind, name, fn) => {
      try { await fn(); return true; } catch (err) {
        report.failed.push({ step: kind, name: String(name).slice(0, 100), error: cleanLog(err?.rawError?.message ?? err?.message ?? err, 200) });
        return false;
      } finally {
        done++;
        try { opts.onProgress?.(done, total, kind); } catch { /* egal */ }
        await sleep(DELAY);
      }
    };
    const idMap = {};   // alte ID → neue ID (für Konfiguration + Kanal-Berechtigungen)
    const resolve = (sid, map) => { const v = map[sid]; return v?.startsWith('new:') ? idMap[v.slice(4)] ?? null : v ?? null; };
    const bot = botInfo(guild);
    const roleIcons = (guild.features ?? []).includes?.('ROLE_ICONS');

    // 1. fehlende Rollen (von oben nach unten anlegen → Reihenfolge bleibt erhalten)
    for (const pr of plan.roles.create) {
      const sr = data.roles.find((r) => r.id === pr.sid);
      await step('roleCreate', sr.name, async () => {
        const o = { name: sr.name, colors: { primaryColor: sr.color || 0 }, hoist: sr.hoist, mentionable: sr.mentionable,
          permissions: BigInt(sr.permissions) & bot.perms, reason };
        if (roleIcons && sr.unicodeEmoji) o.unicodeEmoji = sr.unicodeEmoji;
        else if (roleIcons && typeof sr.icon === 'string' && sr.icon.startsWith('https://cdn.discordapp.com/')) o.icon = sr.icon;
        const role = await guild.roles.create(o);
        idMap[sr.id] = role.id;
        report.rolesCreated++;
      });
    }
    // 2. Rechte bestehender Rollen (nur unterhalb des Bots)
    for (const u of plan.roles.update) {
      await step('roleUpdate', u.name, async () => {
        const role = guild.roles.cache.get(u.id);
        if (!role) throw new Error('role gone');
        await role.setPermissions(BigInt(u.permissions), reason);
        report.rolesUpdated++;
      });
    }
    // 3. fehlende Kanäle (Kategorien zuerst, Plan ist schon so sortiert) samt Berechtigungen
    for (const pc of plan.channels.create) {
      const sc = data.channels.find((c) => c.id === pc.sid);
      await step('channelCreate', sc.name, async () => {
        const permissionOverwrites = [];
        for (const o of sc.overwrites ?? []) {
          const target = o.type === 'member' ? (guild.members.cache.has(o.id) ? o.id : null) : resolve(o.id, plan.roleMap);
          if (!target) continue;
          if (o.type !== 'member' && target !== guild.id) {
            const r = guild.roles.cache.get(target);
            if (!r || r.managed || r.position >= bot.top) continue;
          }
          permissionOverwrites.push({ id: target, type: o.type === 'member' ? OverwriteType.Member : OverwriteType.Role,
            allow: BigInt(o.allow) & bot.perms, deny: BigInt(o.deny) & bot.perms });
        }
        const opt = { name: sc.name, type: sc.type, permissionOverwrites, reason };
        const parent = sc.parentId ? resolve(sc.parentId, plan.chanMap) : null;
        if (parent && sc.type !== ChannelType.GuildCategory) opt.parent = parent;
        if (sc.topic && [ChannelType.GuildText, ChannelType.GuildAnnouncement, ChannelType.GuildForum, ChannelType.GuildMedia].includes(sc.type)) opt.topic = sc.topic.slice(0, 1024);
        if (sc.nsfw) opt.nsfw = true;
        if (sc.rateLimitPerUser) opt.rateLimitPerUser = sc.rateLimitPerUser;
        if ([ChannelType.GuildVoice, ChannelType.GuildStageVoice].includes(sc.type)) {
          if (sc.bitrate) opt.bitrate = Math.min(sc.bitrate, MAX_BITRATE[guild.premiumTier ?? 0] ?? 96000);
          if (sc.userLimit) opt.userLimit = sc.userLimit;
        }
        let ch;
        try { ch = await guild.channels.create(opt); } catch (err) {
          if (sc.type !== ChannelType.GuildAnnouncement) throw err;
          ch = await guild.channels.create({ ...opt, type: ChannelType.GuildText });   // ohne Community-Funktion keine Ankündigungskanäle
        }
        idMap[sc.id] = ch.id;
        report.channelsCreated++;
      });
    }
    // 4. Berechtigungen bestehender Kanäle
    for (const o of plan.overwrites) {
      await step('overwrite', `#${o.channelName} → ${o.targetName}`, async () => {
        const ch = guild.channels.cache.get(o.channelId);
        const target = o.target.startsWith('new:') ? idMap[o.target.slice(4)] : o.target;
        if (!ch || !target) throw new Error('target gone');
        await ch.permissionOverwrites.create(target, overwriteOptions(o.allow, o.deny), { type: o.type === 'member' ? OverwriteType.Member : OverwriteType.Role, reason });
        report.overwrites++;
      });
    }
    // 5. Server-Einstellungen in einem Aufruf
    if (plan.settings.length) {
      await step('settings', guild.name, async () => {
        const edit = { reason };
        for (const s of plan.settings) {
          if (s.sid) { const cid = resolve(s.sid, plan.chanMap); if (cid) edit[s.key] = cid; } else edit[s.key] = s.to;
        }
        await guild.edit(edit);
        report.settings = plan.settings.length;
      });
    }
    // 6. Bot-Konfiguration (eigene Wahl)
    if (opts.config && data.config) {
      await step('config', 'config', async () => { restoreConfig(guild.id, data.config, idMap); report.config = true; });
    }
  } finally {
    running.delete(guild.id);
  }
  return report;
}

// ---------- Discord-Oberfläche ----------

const fmtDate = (ms) => ts(ms, 'f');
const userLang = (i) => i18n.userLang(i);
const names = (list, max = 15) => {
  if (!list.length) return '–';
  const shown = list.slice(0, max).map((x) => `\`${truncate(String(x).replace(/`/g, "'"), 40)}\``).join(', ');
  return list.length > max ? `${shown} … (+${list.length - max})` : shown;
};

/** Zusammenfassung eines Plans als Embed (Sprache lang). */
function planEmbed(plan, lang) {
  const t = i18n.T(lang);
  const e = embed(plan.empty ? COLORS.ok : COLORS.warn).setTitle(t('sectools.backup.planTitle'))
    .setDescription(`${t('sectools.backup.planIntro', { date: fmtDate(plan.createdAt) })}\n${t('sectools.backup.neverDelete')}`)
    .addFields(
      { name: t('sectools.backup.rolesCreate', { count: plan.roles.create.length }), value: names(plan.roles.create.map((r) => r.name)) },
      { name: t('sectools.backup.rolesUpdate', { count: plan.roles.update.length }), value: names(plan.roles.update.map((r) => r.name)) },
      { name: t('sectools.backup.channelsCreate', { count: plan.channels.create.length }), value: names(plan.channels.create.map((c) => c.name)) },
      { name: t('sectools.backup.overwrites', { count: plan.overwrites.length }), value: names([...new Set(plan.overwrites.map((o) => `#${o.channelName}`))]) },
      { name: t('sectools.backup.settings', { count: plan.settings.length }), value: names(plan.settings.map((s) => t(`sectools.backup.setting.${s.key}`))) },
    );
  if (plan.roles.skipped.length) {
    e.addFields({ name: t('sectools.backup.skipped', { count: plan.roles.skipped.length }),
      value: truncate(plan.roles.skipped.slice(0, 15).map((s) => `\`${truncate(s.name, 40)}\` – ${t(`sectools.backup.skip.${s.reason}`)}`).join('\n'), 1024) });
  }
  if (plan.missing.length) {
    const { permName } = require('../lib/permissions');
    e.addFields({ name: t('sectools.backup.botMissing'), value: plan.missing.map((p) => permName(p, lang)).join(', ') });
  }
  e.addFields({ name: t('sectools.backup.configTitle'), value: t(plan.config ? 'sectools.backup.configChoice' : 'sectools.backup.configNone') });
  return e;
}

function reportEmbed(r, lang) {
  const t = i18n.T(lang);
  const e = embed(r.failed.length ? COLORS.warn : COLORS.ok).setTitle(t('sectools.backup.doneTitle'))
    .setDescription([
      t('sectools.backup.doneRoles', { created: r.rolesCreated, updated: r.rolesUpdated }),
      t('sectools.backup.doneChannels', { created: r.channelsCreated, overwrites: r.overwrites }),
      t('sectools.backup.doneSettings', { count: r.settings }),
      t(r.config ? 'sectools.backup.doneConfig' : 'sectools.backup.doneNoConfig'),
    ].join('\n'));
  if (r.failed.length) {
    e.addFields({ name: t('sectools.backup.doneFailed', { count: r.failed.length }),
      value: truncate(r.failed.slice(0, 10).map((f) => `• ${truncate(f.name, 50)}: ${truncate(f.error, 80)}`).join('\n'), 1024) });
  }
  return e;
}

/** /backup restore → Plan zeigen + Bestätigungsknöpfe. */
async function askRestore(i, id) {
  const lang = userLang(i);
  const t = i18n.T(lang);
  const problem = restoreProblem(i.member, lang);
  if (problem) return { embeds: [embed(COLORS.danger).setDescription('❌ ' + problem)] };
  const plan = restorePlan(i.guild, id);
  if (!plan) return { embeds: [embed(COLORS.danger).setDescription('❌ ' + t('sectools.backup.notFound'))] };
  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId(`backup:go:${plan.id}:0:${i.user.id}`).setLabel(t('sectools.backup.btnRestore')).setStyle(ButtonStyle.Danger).setDisabled(plan.empty),
    new ButtonBuilder().setCustomId(`backup:go:${plan.id}:1:${i.user.id}`).setLabel(t('sectools.backup.btnRestoreConfig')).setStyle(ButtonStyle.Danger).setDisabled(!plan.config),
    new ButtonBuilder().setCustomId(`backup:no:${i.user.id}`).setLabel(t('sectools.backup.btnCancel')).setStyle(ButtonStyle.Secondary),
  );
  return { embeds: [planEmbed(plan, lang)], components: [row] };
}

async function onButton(i, rest) {
  const lang = userLang(i);
  const t = i18n.T(lang);
  const [action, a, b, c] = rest;
  const owner = action === 'go' ? c : a;
  if (owner !== i.user.id) return i.reply({ embeds: [embed(COLORS.danger).setDescription('❌ ' + t('sectools.notYours'))], flags: MessageFlags.Ephemeral });
  if (action === 'no') return i.update({ embeds: [embed(COLORS.info).setDescription(t('sectools.backup.cancelled'))], components: [] });
  if (action !== 'go' || !ID_RE.test(a ?? '')) return;
  const problem = restoreProblem(i.member, lang);
  if (problem) return i.update({ embeds: [embed(COLORS.danger).setDescription('❌ ' + problem)], components: [] });
  if (running.has(i.guild.id)) return i.update({ embeds: [embed(COLORS.warn).setDescription(t('sectools.backup.running'))], components: [] });
  await i.update({ embeds: [embed(COLORS.info).setDescription(t('sectools.backup.progress', { done: 0, total: '…' }))], components: [] });
  let last = 0;
  const onProgress = (done, total) => {
    if (Date.now() - last < 2500 && done < total) return;
    last = Date.now();
    i.editReply({ embeds: [embed(COLORS.info).setDescription(t('sectools.backup.progress', { done, total }))] }).catch(() => {});
  };
  const r = await restore(i.guild, a, { config: b === '1', onProgress, lang }, i.member);
  if (!r.ok) {
    const text = r.text ?? t(`sectools.backup.err.${r.error}`);
    return i.editReply({ embeds: [embed(COLORS.danger).setDescription('❌ ' + text)] }).catch(() => {});
  }
  console.log(`[backup] ${cleanLog(i.guild.name)}: Backup ${a} zurückgespielt von ${cleanLog(i.user.tag)} (${r.failed.length} Fehler)`);
  await i.editReply({ embeds: [reportEmbed(r, lang)] }).catch(() => {});
  // Mod-Log in Server-Sprache
  const gl = i18n.guildLang(i.guild);
  const gt = i18n.T(gl);
  try {
    await require('../lib/log').modlog(i.guild, { title: gt('sectools.backup.logRestored'), color: COLORS.warn, moderator: i.user, kind: 'backup',
      fields: [[gt('sectools.backup.logId'), `\`${a}\``], [gt('sectools.backup.logResult'), gt('sectools.backup.doneRoles', { created: r.rolesCreated, updated: r.rolesUpdated }) + '\n' + gt('sectools.backup.doneChannels', { created: r.channelsCreated, overwrites: r.overwrites })]] });
  } catch (err) { console.warn('[backup] Mod-Log:', errInfo(err)); }
}

// ---------- automatische Backups ----------

function newestAt(guildId) {
  if (!newest.has(guildId)) newest.set(guildId, Number(ids(guildId)[0] ?? 0));
  return newest.get(guildId);
}
const INTERVAL = { daily: 86400000, weekly: 7 * 86400000 };

/** Ist ein automatisches Backup fällig? (rein) */
function due(cfg, last, now = Date.now()) {
  const every = INTERVAL[cfg?.auto];
  if (!every) return false;
  return now - (last || 0) >= every - 3600000;   // 1 h Spielraum, damit der Stunden-Takt nicht immer einen Tag verrutscht
}

let ticking = false;
async function tick(client) {
  if (ticking) return;
  ticking = true;
  try {
    for (const guild of client.guilds.cache.values()) {
      try {
        if (!guildprefs.enabled(guild, 'antinuke')) continue;
        const cfg = store.guild(guild.id).backups;
        if (!due(cfg, newestAt(guild.id))) continue;
        create(guild, null);
        await sleep(1000);
      } catch (err) { console.error(`[backup] ${cleanLog(guild.name)}:`, errInfo(err)); }
    }
  } finally { ticking = false; }
}

module.exports = {
  name: 'backup',
  commands: { backup: 'antinuke' },
  components: { backup: 'antinuke' },
  buttons: { backup: onButton },
  start(client) {
    setTimeout(() => tick(client).catch(() => {}), 10 * 60000).unref();
    setInterval(() => tick(client).catch(() => {}), 3600000).unref();
  },
  // fürs Dashboard / den Befehl
  list, create, info, restorePlan, restore, remove, restoreProblem, askRestore, planEmbed, reportEmbed,
  // für Tests
  snapshot, buildPlan, rotate, due, remap, restoreConfig, ids, _setDelay: (ms) => { DELAY = ms; }, _running: running,
};
