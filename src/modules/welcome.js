// Begrüßung, Abschied, automatische Rollen und Beitritts-/Austritts-Log.
// Begrüßungskarte: mode 'embed' = Embed mit Avatar + Bild-Adresse; mode 'image' = selbst gezeichnetes PNG (lib/welcomecard.js)
// als Anhang im Embed. Schlägt das Bild fehl (oder Raid/Lockdown/Bremse), geht die Begrüßung ohne Bild raus – nie gar nicht.
const { AttachmentBuilder, PermissionFlagsBits } = require('discord.js');
const store = require('../lib/store');
const welcomecard = require('../lib/welcomecard');
const antiraid = require('./antiraid');
const i18n = require('../lib/i18n');
const guildprefs = require('../lib/guildprefs');
const { modlog } = require('../lib/log');
const { grantable } = require('../lib/rolepolicy');
const { embed, COLORS, fillTemplate, ts, formatDuration, botCanSend, errInfo, cleanLog } = require('../lib/util');

const MAX_IMAGE_URL = 500;

/** Bild-Adresse für die Begrüßungskarte: nur https, höchstens 500 Zeichen, keine Leerzeichen. Sonst null. */
function cardImageUrl(raw) {
  if (typeof raw !== 'string') return null;
  const s = raw.trim();
  if (!s || s.length > MAX_IMAGE_URL || /\s/.test(s)) return null;
  try {
    const u = new URL(s);
    return u.protocol === 'https:' && u.hostname && !u.username && !u.password ? u.href : null;
  } catch { return null; }
}

/** Titel der Karte: Klartext (Titel zeigen weder Markdown noch Erwähnungen) → {user}/{name} = Anzeigename. */
function cardTitle(template, member) {
  const name = String(member.displayName ?? member.user.username ?? '').replace(/[\u0000-\u001f]/g, '');
  return template
    .replaceAll('{user}', name)
    .replaceAll('{name}', name)
    .replaceAll('{server}', member.guild.name)
    .replaceAll('{count}', String(member.guild.memberCount))
    .slice(0, 256);
}

const avatarOf = (member) => member.displayAvatarURL?.({ size: 256 }) ?? member.user.displayAvatarURL({ size: 256 });

/** Nachricht für den Begrüßungskanal (öffentlich, Server-Sprache). Inhalt außerhalb des Embeds erwähnt das Mitglied. */
function welcomePayload(member, lang = i18n.guildLang(member.guild), { plain = false } = {}) {
  const guild = member.guild;
  const w = store.guild(guild.id).welcome;
  const text = fillTemplate(i18n.template(w.message, lang, 'defaults.welcome.message'), member);
  const e = embed(guildprefs.postColor(guild, COLORS.brand)).setDescription(text.slice(0, 4096));
  if (w.card?.enabled && !plain) {
    e.setTitle(cardTitle(i18n.template(w.card.title, lang, 'welcome.cardTitle'), member))
      .setThumbnail(avatarOf(member));
    const image = cardImageUrl(w.card.imageUrl) ?? guild.bannerURL?.({ size: 1024 }) ?? null;
    if (image) e.setImage(image);
  } else {
    e.setAuthor({ name: member.user.username, iconURL: member.user.displayAvatarURL() })
      .setThumbnail(member.user.displayAvatarURL({ size: 256 }));
  }
  guildprefs.applyFooter(e, guild);
  return { content: `<@${member.id}>`, embeds: [e], allowedMentions: { users: [member.id] } };
}

// ---------- Bild-Karte ----------
const RENDER_GAP_MS = 1000;            // höchstens ein Bild je Sekunde und Server (Beitrittswellen)
const lastRender = new Map();          // guildId → Zeitpunkt

/** Darf jetzt ein Bild gezeichnet werden? Nein bei Raid-Welle, Lockdown oder zu schnell hintereinander. Merkt den Zeitpunkt. */
function imageAllowed(guild, now = Date.now()) {
  if (antiraid.inRaid(guild.id, now) || store.guild(guild.id).lockdown?.active) return false;
  if (now - (lastRender.get(guild.id) ?? 0) < RENDER_GAP_MS) return false;
  lastRender.set(guild.id, now);
  if (lastRender.size > 5000) for (const [k, t] of lastRender) if (now - t > 60000) lastRender.delete(k);
  return true;
}

/** Bild-Karte für dieses Mitglied zeichnen. kind 'welcome' | 'leave'. card = Einstellungen (Standard: gespeicherte). Wirft bei Fehlern. */
async function renderCard(member, kind, lang, card = store.guild(member.guild.id).welcome.card, { strict = false } = {}) {
  const { user, guild } = welcomecard.fromMember(member);
  return welcomecard.render({ user, guild: { ...guild, color: guildprefs.color(member.guild, COLORS.brand) }, kind, style: card, lang, strict });
}

/** Bild-Karte als Anhang oder null (Fehler werden protokolliert, nie geworfen). */
async function cardFile(member, kind, lang) {
  try {
    const buf = await renderCard(member, kind, lang);
    return new AttachmentBuilder(buf, { name: kind === 'leave' ? 'goodbye.png' : 'welcome.png' });
  } catch (err) {
    console.warn(`[welcome] Karte für ${cleanLog(member.guild.name)} nicht gezeichnet – sende ohne Bild:`, errInfo(err));
    return null;
  }
}

const canAttach = (ch) => Boolean(ch.permissionsFor?.(ch.guild.members.me)?.has(PermissionFlagsBits.AttachFiles));
const wantsImage = (w, kind) => Boolean(w.card?.enabled && w.card.mode === 'image' && (kind !== 'leave' || w.card.leave));

/**
 * Begrüßung fertig zum Senden: Bild-Karte (wenn eingestellt und möglich), sonst welcomePayload (Embed/Text).
 * Erwähnung bleibt außerhalb des Embeds, allowedMentions unverändert.
 */
async function buildWelcome(member, ch, lang = i18n.guildLang(member.guild)) {
  const w = store.guild(member.guild.id).welcome;
  if (wantsImage(w, 'welcome') && canAttach(ch) && imageAllowed(member.guild)) {
    const file = await cardFile(member, 'welcome', lang);
    if (file) {
      const text = fillTemplate(i18n.template(w.message, lang, 'defaults.welcome.message'), member);
      const e = embed(guildprefs.postColor(member.guild, COLORS.brand)).setDescription(text.slice(0, 4096)).setImage(`attachment://${file.name}`);
      guildprefs.applyFooter(e, member.guild);
      return { content: `<@${member.id}>`, embeds: [e], files: [file], allowedMentions: { users: [member.id] } };
    }
  }
  if (w.card?.enabled && w.card.mode === 'image') {
    // Rückfall ohne Bild: dieselbe Nachricht wie ohne Karte (Embed-Karte wäre hier eine andere Einstellung)
    return welcomePayload(member, lang, { plain: true });
  }
  return welcomePayload(member, lang);
}

/** Abschied fertig zum Senden (Bild-Karte nur mit card.leave). */
async function buildLeave(member, ch, lang = i18n.guildLang(member.guild)) {
  const w = store.guild(member.guild.id).welcome;
  const e = embed(guildprefs.postColor(member.guild, COLORS.info)).setDescription(fillTemplate(i18n.template(w.leaveMessage, lang, 'defaults.welcome.leaveMessage'), member));
  const out = { embeds: [e], allowedMentions: { parse: [] } };
  if (wantsImage(w, 'leave') && canAttach(ch) && imageAllowed(member.guild)) {
    const file = await cardFile(member, 'leave', lang);
    if (file) { e.setImage(`attachment://${file.name}`); out.files = [file]; }
  }
  guildprefs.applyFooter(e, member.guild);
  return out;
}

async function onJoin(member) {
  const cfg = store.guild(member.guild.id);
  const w = cfg.welcome;
  const lang = i18n.guildLang(member.guild);   // alles hier ist öffentlich bzw. Mod-Log
  const tt = i18n.T(lang);

  // Autorollen sind für Menschen gedacht – Bots bekommen ihre Rolle über die Einladung. Vor jeder Vergabe prüfen,
  // dass die Rolle (inzwischen) keine Verwaltungs-/Moderationsrechte trägt. Autorollen gehören zum Modul „roles“.
  if (!member.user.bot && guildprefs.enabled(member.guild, 'roles')) {
    for (const roleId of w.autoroles) {
      const role = member.guild.roles.cache.get(roleId);
      if (grantable(role)) await member.roles.add(role, tt('welcome.autoroleReason')).catch(() => {});
    }
  }

  // message null/leer = Standardtext der Server-Sprache
  if (w.channelId && guildprefs.enabled(member.guild, 'welcome')) {
    const ch = member.guild.channels.cache.get(w.channelId);
    if (ch?.isTextBased() && botCanSend(ch, { embeds: true })) {
      await ch.send(await buildWelcome(member, ch, lang)).catch(() => {});
    }
  }

  const age = Date.now() - member.user.createdTimestamp;
  await modlog(member.guild, { kind: 'member',
    title: tt('welcome.joinedLog'),
    color: age < 7 * 86400000 ? COLORS.warn : COLORS.ok,
    user: member.user,
    fields: [[tt('welcome.accountCreated'), `${ts(member.user.createdAt, 'D')} (${formatDuration(age, lang)})`], [tt('welcome.members'), String(member.guild.memberCount)]],
  });
}

async function onLeave(member) {
  const w = store.guild(member.guild.id).welcome;
  const lang = i18n.guildLang(member.guild);
  const tt = i18n.T(lang);
  if (w.leaveChannelId && guildprefs.enabled(member.guild, 'welcome')) {
    const ch = member.guild.channels.cache.get(w.leaveChannelId);
    if (ch?.isTextBased() && botCanSend(ch, { embeds: true })) {
      await ch.send(await buildLeave(member, ch, lang)).catch(() => {});
    }
  }
  await modlog(member.guild, { kind: 'member',
    title: tt('welcome.leftLog'),
    color: COLORS.info,
    user: member.user,
    fields: member.joinedAt ? [[tt('welcome.memberSince'), ts(member.joinedAt, 'D')]] : [],
  });
}

module.exports = { onJoin, onLeave, welcomePayload, buildWelcome, buildLeave, renderCard, imageAllowed, cardImageUrl, cardTitle, MAX_IMAGE_URL, _lastRender: lastRender };
