// Begrüßung nach dem Einladen: genau EINE Nachricht in der Server-Sprache (general.onboarded).
// Ziel: Systemkanal → erster Textkanal, in dem der Bot schreiben darf → DM an den Einladenden (nur mit Audit-Log-Recht).
// Pingt nie jemanden.
const { ActionRowBuilder, ButtonBuilder, ButtonStyle, ChannelType, PermissionFlagsBits, AuditLogEvent, escapeMarkdown } = require('discord.js');
const store = require('../lib/store');
const i18n = require('../lib/i18n');
const guildprefs = require('../lib/guildprefs');
const { botCanSend, COLORS, cleanLog, errInfo, truncate } = require('../lib/util');

const linkUrl = (v) => {
  const u = typeof v === 'string' ? v.trim() : '';
  return /^https?:\/\/[^\s]+$/i.test(u) ? u.replace(/\/+$/, '') : null;
};

/**
 * Befehl als Text in der Sprache `lang`: mit bekannter Befehls-ID klickbar (</name sub:id>, Discord zeigt ihn dann
 * selbst übersetzt), sonst „/dealfeed gratis-kanal“ mit den übersetzten Namen.
 */
function commandRef(client, lang, name, sub) {
  const cmd = client?.commands?.get(name);
  const id = client?.application?.commands?.cache?.find?.((c) => c.name === name)?.id;
  if (id) return `</${sub ? `${name} ${sub}` : name}:${id}>`;
  if (!cmd) return `/${sub ? `${name} ${sub}` : name}`;
  const json = i18n.localizeCommand(cmd.data.toJSON());
  const loc = (i18n.DISCORD_LOCALES[lang] ?? [])[0];
  const nm = (n) => (lang !== i18n.DEFAULT_LANG && n.name_localizations?.[loc]) || n.name;
  let out = '/' + nm(json);
  if (sub) {
    const s = (json.options ?? []).find((o) => o.name === sub);
    out += ' ' + (s ? nm(s) : sub);
  }
  return out;
}

/** Nachricht bauen (rein, testbar). */
function buildMessage(guild, client, lang = i18n.guildLang(guild), { dm = false, ownerId = null } = {}) {
  const t = i18n.T(lang);
  const ref = (n, s) => commandRef(client, lang, n, s);
  const quick = [
    t('onboarding.quickDeals', { cmd: ref('dealfeed', 'free-channel') }),
    t('onboarding.quickHoneypot', { cmd: ref('honeypot', 'create') }),
    t('onboarding.quickWelcome', { cmd: ref('setup', 'welcome') }),
  ].map((l) => `• ${l}`).join('\n');
  const e = guildprefs.postEmbed(guild, COLORS.brand)
    .setTitle(t('onboarding.title'))
    .setDescription([
      dm ? t('onboarding.dmIntro', { server: truncate(escapeMarkdown(String(guild.name ?? '')), 100) }) : null,
      t('onboarding.intro'),
    ].filter(Boolean).join('\n\n'))
    .addFields(
      { name: t('onboarding.quickTitle'), value: quick },
      { name: t('onboarding.moreTitle'), value: [
        t('onboarding.more', { help: ref('help') }),
        t('onboarding.language', { name: i18n.LANG_NAMES[lang] ?? lang, cmd: ref('language') }),
        // Direkt an den Entwickler (App-Besitzer): Erwähnung ohne Ping (allowedMentions leer)
        ownerId ? t('onboarding.contact', { feedback: ref('feedback'), owner: `<@${ownerId}>` }) : null,
      ].filter(Boolean).join('\n') },
    );
  const buttons = [];
  const dash = linkUrl(process.env.DASHBOARD_URL);
  const support = linkUrl(process.env.SUPPORT_URL);
  if (dash) buttons.push(new ButtonBuilder().setStyle(ButtonStyle.Link).setURL(dash).setLabel(t('onboarding.dashboardButton')));
  if (support) buttons.push(new ButtonBuilder().setStyle(ButtonStyle.Link).setURL(support).setLabel(t('onboarding.supportButton')));
  return {
    embeds: [e],
    components: buttons.length ? [new ActionRowBuilder().addComponents(...buttons)] : [],
    allowedMentions: { parse: [] },
  };
}

/** Kanal für die Begrüßung: Systemkanal, sonst erster Textkanal (Reihenfolge wie in Discord), in dem der Bot schreiben darf. */
function pickChannel(guild) {
  const opts = { embeds: true };
  const sys = guild.systemChannel;
  if (sys && botCanSend(sys, opts)) return sys;
  const sortKey = (c) => [c.parent ? (c.parent.rawPosition ?? 0) + 1 : 0, c.rawPosition ?? c.position ?? 0];
  const list = [...(guild.channels?.cache?.values?.() ?? [])]
    .filter((c) => c.type === ChannelType.GuildText)
    .sort((a, b) => { const x = sortKey(a), y = sortKey(b); return x[0] - y[0] || x[1] - y[1]; });
  return list.find((c) => botCanSend(c, opts)) ?? null;
}

/** Wer hat den Bot eingeladen? Nur mit „Audit-Log einsehen“. */
async function inviter(guild) {
  try {
    if (!guild.members?.me?.permissions.has(PermissionFlagsBits.ViewAuditLog)) return null;
    const logs = await guild.fetchAuditLogs({ type: AuditLogEvent.BotAdd, limit: 5 });
    const entry = logs.entries.find((e) => e.target?.id === guild.client.user.id);
    return entry?.executor && !entry.executor.bot ? entry.executor : null;
  } catch { return null; }
}

/**
 * Beim Beitritt aufrufen (nach dem Setzen der Sprache). Sendet höchstens einmal je Server.
 * @returns {Promise<'channel'|'dm'|'none'|'skipped'>}
 */
async function welcome(guild, client = guild.client) {
  const cfg = store.guild(guild.id).general;
  if (cfg.onboarded) return 'skipped';
  cfg.onboarded = true;          // sofort merken – auch bei Fehlern oder doppeltem GuildCreate nur ein Versuch
  store.save();
  const lang = i18n.guildLang(guild);
  try {
    // Befehls-IDs für klickbare Erwähnungen (globale Befehle; einmal je Prozess nachladen)
    const cmds = client?.application?.commands;
    if (cmds?.fetch && !cmds.cache?.size) await cmds.fetch().catch(() => {});
    const ownerId = client?.application ? await require('../features/feedback').ownerId(client) : null;
    const ch = pickChannel(guild);
    if (ch) {
      await ch.send(buildMessage(guild, client, lang, { ownerId }));
      return 'channel';
    }
    const user = await inviter(guild);
    if (user) {
      await user.send(buildMessage(guild, client, lang, { dm: true, ownerId }));
      return 'dm';
    }
    console.log(`[onboarding] ${cleanLog(guild.name)} (${guild.id}): kein Kanal und keine DM möglich – keine Begrüßung`);
  } catch (err) {
    console.error('[onboarding]', errInfo(err));
  }
  return 'none';
}

module.exports = { welcome, buildMessage, pickChannel, commandRef, inviter };
