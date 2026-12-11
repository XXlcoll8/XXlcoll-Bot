// Sicherheits-Check: bewertet die Einstellungen eines Servers (0–100) und listet Probleme mit Hinweisen.
// Einige Probleme kann der Bot selbst beheben – immer gemessen an den Rechten des AUSLÖSERS (applyFix/fixProblem).
const { PermissionFlagsBits: F, PermissionsBitField, ChannelType, ButtonBuilder, ButtonStyle, ActionRowBuilder, MessageFlags } = require('discord.js');
const store = require('../lib/store');
const i18n = require('../lib/i18n');
const guildprefs = require('../lib/guildprefs');
const { embed, COLORS, truncate, errInfo, cleanLog } = require('../lib/util');
const { permName, missingPermissions } = require('../lib/permissions');

// Rechte, die @everyone nie haben sollte (serverweit). MentionEveryone gilt als Warnung, der Rest als Gefahr.
const EVERYONE_DANGER = ['Administrator', 'ManageGuild', 'ManageRoles', 'ManageChannels', 'ManageWebhooks', 'BanMembers', 'KickMembers',
  'ModerateMembers', 'ManageMessages', 'ManageGuildExpressions', 'ManageNicknames', 'ManageThreads', 'ManageEvents', 'ViewAuditLog'];
const EVERYONE_WARN = ['MentionEveryone'];
// In Kanal-Berechtigungen für @everyone gefährlich
const CHANNEL_DANGER = ['ManageChannels', 'ManageRoles', 'ManageWebhooks', 'MentionEveryone', 'ManageMessages', 'ManageThreads'];
const toBits = (names) => names.reduce((a, n) => a | F[n], 0n);
const EVERYONE_BITS = toBits([...EVERYONE_DANGER, ...EVERYONE_WARN]);
const CHANNEL_BITS = toBits(CHANNEL_DANGER);
const BACKUP_MAX_AGE = 14 * 86400000;
const WEIGHT = { danger: 20, warn: 6 };
const TEXT_TYPES = [ChannelType.GuildText, ChannelType.GuildAnnouncement, ChannelType.GuildForum];

const values = (x) => [...(x?.cache?.values?.() ?? [])];
const big = (p) => BigInt(p?.bitfield ?? p ?? 0n);
const listNames = (arr, max = 10) => {
  const shown = arr.slice(0, max).map((x) => `\`${truncate(String(x).replace(/`/g, "'"), 40)}\``).join(', ');
  return arr.length > max ? `${shown} … (+${arr.length - max})` : shown;
};

/** Welche Rechte braucht der Auslöser für eine Korrektur, welche der Bot? */
const FIXES = {
  'everyone-perms': { user: ['ManageRoles'], bot: ['ManageRoles'] },
  'everyone-channels': { user: ['ManageRoles', 'ManageChannels'], bot: ['ManageRoles', 'ManageChannels'] },
  verification: { user: ['ManageGuild'], bot: ['ManageGuild'] },
  'explicit-filter': { user: ['ManageGuild'], bot: ['ManageGuild'] },
  backups: { user: ['ManageGuild'], bot: [] },
  automod: { user: ['ManageGuild'], bot: [] },
};

function everyoneRole(guild) { return guild.roles.cache.get(guild.id) ?? guild.roles.everyone; }

/** Kanäle, in denen @everyone gefährliche Rechte per Kanal-Berechtigung bekommt: [{ channel, bits }] */
function riskyChannels(guild) {
  const out = [];
  for (const ch of values(guild.channels)) {
    const o = ch.permissionOverwrites?.cache?.get(guild.id);
    if (!o) continue;
    const b = big(o.allow) & CHANNEL_BITS;
    if (b) out.push({ channel: ch, bits: b });
  }
  return out;
}

/**
 * Prüft den Server. Ergebnis: { score: 0–100, items: [{ key, level: 'ok'|'warn'|'danger', title, detail, fix?: { action, label } }] }
 * Sortiert: Gefahr, Warnung, ok. Liest fast nur Caches (Webhooks werden einmal abgefragt, wenn der Bot sie sehen darf).
 */
async function check(guild, lang = i18n.DEFAULT_LANG) {
  const t = i18n.T(lang);
  const cfg = store.guild(guild.id);
  const me = guild.members.me;
  const items = [];
  const add = (key, level, vars = {}, fix = false, weight = null) => {
    const item = { key, level, title: t(`sectools.check.items.${key}.title`), detail: t(`sectools.check.items.${key}.${level}`, vars) };
    if (fix && level !== 'ok' && FIXES[key]) item.fix = { action: key, label: t(`sectools.check.items.${key}.fix`) };
    if (weight !== null) item.weight = weight;
    items.push(item);
  };

  // 1. @everyone serverweit
  const everyone = everyoneRole(guild);
  const evBits = big(everyone?.permissions) & EVERYONE_BITS;
  const evNames = new PermissionsBitField(evBits).toArray();
  const evDanger = evNames.filter((n) => EVERYONE_DANGER.includes(n));
  add('everyone-perms', evDanger.length ? 'danger' : evNames.length ? 'warn' : 'ok', { perms: evNames.map((n) => permName(n, lang)).join(', ') }, true);

  // 2. @everyone in Kanälen
  const risky = riskyChannels(guild);
  add('everyone-channels', risky.length ? 'danger' : 'ok', { count: risky.length, channels: listNames(risky.map((r) => '#' + r.channel.name)) }, true);

  // 3. Rollen mit Administrator
  const roles = values(guild.roles).filter((r) => r.id !== guild.id);
  const adminRoles = roles.filter((r) => !r.managed && big(r.permissions) & F.Administrator);
  add('admin-roles', adminRoles.length > 3 ? 'warn' : 'ok', { count: adminRoles.length, roles: adminRoles.length ? listNames(adminRoles.map((r) => r.name)) : '–' });
  const myRoleIds = new Set(me ? [...(me.roles?.cache?.keys?.() ?? [])] : []);
  const adminBots = roles.filter((r) => r.managed && !myRoleIds.has(r.id) && big(r.permissions) & F.Administrator);
  add('admin-bots', adminBots.length ? 'warn' : 'ok', { count: adminBots.length, roles: adminBots.length ? listNames(adminBots.map((r) => r.name)) : '–' });

  // 4. Position der Bot-Rolle: normale Rollen über dem Bot kann er nicht moderieren
  const top = me?.roles?.highest?.position ?? 0;
  const rolepolicy = require('../lib/rolepolicy');
  const above = roles.filter((r) => !r.managed && r.position >= top && !rolepolicy.isDangerous(r) && !myRoleIds.has(r.id));
  add('bot-position', above.length ? 'warn' : 'ok', { count: above.length, roles: above.length ? listNames(above.map((r) => r.name)) : '–' });

  // 5. fehlende Bot-Rechte
  const missing = missingPermissions(me, lang);
  add('bot-perms', missing.length ? 'warn' : 'ok', { perms: missing.join(', ') });

  // 6. Verifizierungsstufe, 7. Filter für anstößige Inhalte, 8. 2FA für Moderation
  const vl = guild.verificationLevel ?? 0;
  add('verification', vl === 0 ? 'danger' : vl === 1 ? 'warn' : 'ok', { level: t(`sectools.check.verificationLevels.${vl}`) }, true);
  add('explicit-filter', (guild.explicitContentFilter ?? 0) === 0 ? 'warn' : 'ok', {}, true);
  add('mfa', (guild.mfaLevel ?? 0) === 0 ? 'warn' : 'ok');

  // 9. eigene Schutzfunktionen
  add('honeypot', cfg.honeypot?.enabled && cfg.honeypot.channelId && guildprefs.enabled(guild, 'protection') ? 'ok' : 'warn');
  add('automod', cfg.automod?.enabled && guildprefs.enabled(guild, 'protection') ? 'ok' : 'warn', {}, guildprefs.enabled(guild, 'protection'));
  add('antinuke', cfg.antinuke?.enabled && guildprefs.enabled(guild, 'antinuke') ? 'ok' : 'warn');

  // 10. Backups
  let last = 0;
  try { last = Number(require('./backup').ids(guild.id)[0] ?? 0); } catch { /* keine */ }
  const fresh = last && Date.now() - last < BACKUP_MAX_AGE;
  add('backups', fresh ? 'ok' : 'warn', { date: last ? `<t:${Math.floor(last / 1000)}:R>` : t('sectools.check.never') }, true);

  // 11. Mod-Log
  const logCh = cfg.logChannel ? guild.channels.cache.get(cfg.logChannel) : null;
  add('modlog', logCh ? 'ok' : 'warn', { channel: logCh ? `<#${logCh.id}>` : '–' });

  // 12. Links/Embeds für alle in vielen Kanälen (günstig: nur Cache)
  const text = values(guild.channels).filter((c) => TEXT_TYPES.includes(c.type)).slice(0, 500);
  let open = 0;
  if (everyone) {
    for (const c of text) {
      const p = c.permissionsFor?.(everyone);
      if (p?.has?.([F.ViewChannel, F.SendMessages, F.EmbedLinks])) open++;
    }
  }
  const linksRisky = text.length >= 5 && open / text.length > 0.75 && !(cfg.automod?.enabled && cfg.automod.antiScam);
  add('links', linksRisky ? 'warn' : 'ok', { open, total: text.length }, false, 3);

  // 13. Webhooks (ein Abruf, nur mit „Webhooks verwalten“)
  if (me?.permissions?.has?.(F.ManageWebhooks) && typeof guild.fetchWebhooks === 'function') {
    try {
      const hooks = await guild.fetchWebhooks();
      const n = hooks.size ?? [...hooks.values()].length;
      add('webhooks', n > 10 ? 'warn' : 'ok', { count: n }, false, 3);
    } catch (err) {
      console.warn(`[securitycheck] ${cleanLog(guild.name)}: Webhooks nicht lesbar (${errInfo(err)})`);
      add('webhooks', 'warn', { count: '?' }, false, 2);
    }
  } else {
    items.push({ key: 'webhooks', level: 'warn', title: t('sectools.check.items.webhooks.title'), detail: t('sectools.check.items.webhooks.noPerm'), weight: 2 });
  }

  const order = { danger: 0, warn: 1, ok: 2 };
  items.sort((a, b) => order[a.level] - order[b.level]);
  const score = Math.max(0, Math.min(100, 100 - items.reduce((s, it) => s + (it.level === 'ok' ? 0 : it.weight ?? WEIGHT[it.level]), 0)));
  for (const it of items) delete it.weight;
  return { score, items };
}

/** Darf `member` die Korrektur `key` auslösen (und kann der Bot sie ausführen)? Fehlertext oder null. member null = Bot-Besitzer. */
function fixProblem(guild, key, member, lang = i18n.DEFAULT_LANG) {
  const t = i18n.T(lang);
  if (!Object.hasOwn(FIXES, key)) return t('sectools.check.unknownFix');
  const need = FIXES[key];
  if (member && member.id !== guild.ownerId) {
    const lack = need.user.filter((p) => !member.permissions?.has?.(F[p]));
    if (lack.length) return t('sectools.check.needPerms', { perms: lack.map((p) => permName(p, lang)).join(', ') });
  }
  const me = guild.members.me;
  const botLack = need.bot.filter((p) => !me?.permissions?.has?.(F[p]));
  if (botLack.length) return t('sectools.check.botNeeds', { perms: botLack.map((p) => permName(p, lang)).join(', ') });
  if (key === 'automod' && member) {
    // Automod verhängt Strafen – wer ihn einschaltet, braucht die passenden Rechte (wie /automod)
    const { actionProblem } = require('../lib/punish');
    const a = store.guild(guild.id).automod;
    for (const act of ['timeout', a.compromisedAction ?? 'timeout']) {
      const p = member.id === guild.ownerId ? null : actionProblem(member, act, lang);
      if (p) return p;
    }
  }
  return null;
}

/**
 * Korrektur ausführen. Nur sichere Änderungen: Rechte von @everyone entfernen, Verifizierung/Filter anheben,
 * Backup anlegen, Automod einschalten. Ergebnis: { ok: true, text } | { ok: false, text }.
 */
async function applyFix(guild, key, member, lang = i18n.DEFAULT_LANG) {
  const t = i18n.T(lang);
  const problem = fixProblem(guild, key, member, lang);
  if (problem) return { ok: false, text: problem };
  const reason = `Security check${member ? ` · ${cleanLog(member.user?.tag ?? member.id, 40)}` : ''}`;
  try {
    if (key === 'everyone-perms') {
      const role = everyoneRole(guild);
      const cur = big(role.permissions);
      const next = cur & ~EVERYONE_BITS;
      if (next === cur) return { ok: true, text: t('sectools.check.nothingToDo') };
      await role.setPermissions(next, reason);
      return { ok: true, text: t('sectools.check.fixed.everyone-perms', { perms: new PermissionsBitField(cur & EVERYONE_BITS).toArray().map((n) => permName(n, lang)).join(', ') }) };
    }
    if (key === 'everyone-channels') {
      let done = 0, skipped = 0;
      for (const { channel, bits } of riskyChannels(guild).slice(0, 50)) {
        // Auch der Auslöser muss in GENAU diesem Kanal Berechtigungen verwalten dürfen
        const mine = member && member.id !== guild.ownerId ? channel.permissionsFor?.(member) : null;
        const bots = channel.permissionsFor?.(guild.members.me);
        if ((mine && !mine.has(F.ManageRoles)) || !bots?.has?.(F.ManageRoles)) { skipped++; continue; }
        const edit = {};
        for (const n of new PermissionsBitField(bits).toArray()) edit[n] = null;
        try { await channel.permissionOverwrites.edit(guild.id, edit, { reason }); done++; } catch { skipped++; }
        await new Promise((r) => setTimeout(r, 300));
      }
      return { ok: done > 0 || skipped === 0, text: t('sectools.check.fixed.everyone-channels', { count: done, skipped }) };
    }
    if (key === 'verification') {
      if ((guild.verificationLevel ?? 0) >= 2) return { ok: true, text: t('sectools.check.nothingToDo') };
      await guild.setVerificationLevel(2, reason);   // Mittel: Konto älter als 5 Minuten – nie absenken
      return { ok: true, text: t('sectools.check.fixed.verification') };
    }
    if (key === 'explicit-filter') {
      if ((guild.explicitContentFilter ?? 0) !== 0) return { ok: true, text: t('sectools.check.nothingToDo') };
      await guild.setExplicitContentFilter(2, reason);
      return { ok: true, text: t('sectools.check.fixed.explicit-filter') };
    }
    if (key === 'backups') {
      const m = require('./backup').create(guild, member);
      return { ok: true, text: t('sectools.check.fixed.backups', { id: m.id }) };
    }
    if (key === 'automod') {
      store.guild(guild.id).automod.enabled = true;
      store.save();
      return { ok: true, text: t('sectools.check.fixed.automod') };
    }
  } catch (err) {
    console.warn(`[securitycheck] Korrektur ${key} auf ${cleanLog(guild.name)}: ${errInfo(err)}`);
    return { ok: false, text: t('sectools.check.fixFailed', { error: cleanLog(err?.rawError?.message ?? err?.message, 200) }) };
  }
  return { ok: false, text: t('sectools.check.unknownFix') };
}

// ---------- Discord-Oberfläche ----------

const ICON = { ok: '🟢', warn: '🟡', danger: '🔴' };

/** Antwort für /security-check: Embed + Knöpfe nur für Korrekturen, die der Aufrufer auslösen darf. */
async function report(guild, member, lang) {
  const t = i18n.T(lang);
  const { score, items } = await check(guild, lang);
  const color = score >= 80 ? COLORS.ok : score >= 50 ? COLORS.warn : COLORS.danger;
  const issues = items.filter((x) => x.level !== 'ok');
  const e = embed(color).setTitle(t('sectools.check.title', { score }))
    .setDescription(issues.length ? t('sectools.check.intro', { count: issues.length }) : t('sectools.check.allGood'));
  for (const it of issues.slice(0, 10)) e.addFields({ name: `${ICON[it.level]} ${it.title}`, value: truncate(it.detail, 1024) });
  const okCount = items.length - issues.length;
  if (okCount) e.addFields({ name: t('sectools.check.okTitle', { count: okCount }), value: truncate(items.filter((x) => x.level === 'ok').map((x) => `${ICON.ok} ${x.title}`).join('\n'), 1024) });
  const buttons = issues.filter((x) => x.fix && !fixProblem(guild, x.fix.action, member, lang)).slice(0, 5)
    .map((x) => new ButtonBuilder().setCustomId(`seccheck:fix:${x.fix.action}:${member?.id ?? '0'}`).setLabel(truncate(x.fix.label, 80)).setStyle(x.level === 'danger' ? ButtonStyle.Danger : ButtonStyle.Primary));
  return { embeds: [e], components: buttons.length ? [new ActionRowBuilder().addComponents(...buttons)] : [] };
}

async function onButton(i, rest) {
  const lang = i18n.userLang(i);
  const t = i18n.T(lang);
  const [action, key, uid] = rest;
  if (action !== 'fix' || !Object.hasOwn(FIXES, key ?? '')) return;
  if (uid !== i.user.id) return i.reply({ embeds: [embed(COLORS.danger).setDescription('❌ ' + t('sectools.notYours'))], flags: MessageFlags.Ephemeral });
  await i.deferUpdate();
  const r = await applyFix(i.guild, key, i.member, lang);
  if (r.ok) console.log(`[securitycheck] ${cleanLog(i.guild.name)}: ${key} behoben von ${cleanLog(i.user.tag)}`);
  const next = await report(i.guild, i.member, lang);
  next.embeds.unshift(embed(r.ok ? COLORS.ok : COLORS.danger).setDescription((r.ok ? '✅ ' : '❌ ') + r.text));
  await i.editReply(next).catch(() => {});
}

module.exports = {
  name: 'securitycheck',
  commands: { 'security-check': null },
  components: { seccheck: null },
  buttons: { seccheck: onButton },
  check, applyFix, fixProblem, report, FIXES,
};
