// Support-Tickets: Panel mit Button → privater Kanal für Mitglied + Support-Team.
const { ActionRowBuilder, ButtonBuilder, ButtonStyle, ChannelType, PermissionFlagsBits, MessageFlags, AttachmentBuilder, ModalBuilder, TextInputBuilder, TextInputStyle } = require('discord.js');
const store = require('../lib/store');
const i18n = require('../lib/i18n');
const guildprefs = require('../lib/guildprefs');
const { modlog } = require('../lib/log');
const { embed, COLORS, cooldownMap } = require('../lib/util');

const MAX_OPEN = 50;               // offene Tickets je Server
const OPEN_COOLDOWN_MS = 60000;    // Pause zwischen zwei Tickets desselben Mitglieds (Öffnen pingt das Support-Team)
const opening = new Set();         // `${guildId}:${userId}` – Ticket wird gerade angelegt
const closing = new Set();         // Kanal-IDs, die gerade geschlossen werden
const lastOpened = cooldownMap(2 * OPEN_COOLDOWN_MS, 1000);

/**
 * Ticket-Panel (öffentlich) – lang = Server-Sprache für die Knopf-Beschriftung.
 * guild (optional) = Server für eigene Farbe und Fußzeile.
 */
function panelPayload(title, text, lang = i18n.DEFAULT_LANG, guild = null) {
  const e = embed(guild ? guildprefs.postColor(guild, COLORS.brand) : COLORS.brand).setTitle(title).setDescription(text);
  if (guild) guildprefs.applyFooter(e, guild);
  return {
    embeds: [e],
    components: [new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId('ticket:open').setStyle(ButtonStyle.Primary).setEmoji('🎫').setLabel(i18n.t(lang, 'tickets.openButton')),
    )],
  };
}

/** Gültige Support-Rollen: ohne @everyone (sonst wäre jeder „Support“ und jedes Ticket öffentlich) und ohne gelöschte Rollen. */
function supportRoleIds(guild, cfg) {
  return cfg.supportRoles.filter((r) => r !== guild.id && guild.roles.cache.has(r));
}

function isSupport(member, cfg) {
  return member.permissions.has(PermissionFlagsBits.ManageChannels) || supportRoleIds(member.guild, cfg).some((r) => member.roles.cache.has(r));
}

/**
 * Wem gehört das Ticket in diesem Kanal? Es zählen nur gespeicherte Tickets (cfg.open: Nutzer-ID → Kanal-ID) – nie der
 * Kanalname, sonst ließe sich jeder Kanal schließen und löschen, der zufällig „ticket-…“ heißt. null = kein Ticket.
 */
function ticketOwner(cfg, channelId) {
  if (!channelId) return null;
  return Object.keys(cfg.open).find((uid) => cfg.open[uid] === channelId) ?? null;
}

/** Darf dieses Mitglied jetzt ein Ticket öffnen? Fehlertext (in lang) oder null. */
function openProblem(guild, user, cfg, lang = i18n.DEFAULT_LANG) {
  const tt = i18n.T(lang);
  const key = `${guild.id}:${user.id}`;
  if (opening.has(key)) return tt('tickets.creating');
  const existing = cfg.open[user.id] && guild.channels.cache.get(cfg.open[user.id]);
  if (existing) return tt('tickets.alreadyOpen', { channel: existing.id });
  const wait = lastOpened.left(key, OPEN_COOLDOWN_MS);
  if (wait) return tt('tickets.cooldown', { count: Math.ceil(wait / 1000) });
  // Einträge gelöschter Kanäle vergessen, dann die Obergrenze prüfen (gerade entstehende Tickets zählen mit).
  let stale = false;
  for (const [uid, chId] of Object.entries(cfg.open)) if (!guild.channels.cache.has(chId)) { delete cfg.open[uid]; stale = true; }
  if (stale) store.save();
  const pending = [...opening].filter((k) => k.startsWith(`${guild.id}:`)).length;
  if (Object.keys(cfg.open).length + pending >= MAX_OPEN) return tt('tickets.tooMany', { max: MAX_OPEN });
  return null;
}

/** Modul abgeschaltet → private Antwort statt neuem Ticket (Schließen bestehender Tickets geht weiter). */
function moduleOff(interaction) {
  if (guildprefs.enabled(interaction.guild, 'tickets')) return null;
  return interaction.reply({ content: i18n.t(i18n.userLang(interaction), 'tickets.moduleOff'), flags: MessageFlags.Ephemeral });
}

async function open(interaction) {
  const { guild, user } = interaction;
  const cfg = store.guild(guild.id).tickets;
  const lang = i18n.userLang(interaction);
  const off = moduleOff(interaction);
  if (off) return off;
  const problem = openProblem(guild, user, cfg, lang);
  if (problem) return interaction.reply({ content: problem, flags: MessageFlags.Ephemeral });
  const questions = (cfg.questions ?? []).slice(0, 5);
  if (questions.length) {
    const modal = new ModalBuilder().setCustomId('ticket:form').setTitle(i18n.t(lang, 'tickets.openButton'));
    questions.forEach((q, n) => {
      const input = new TextInputBuilder().setCustomId(`q${n}`).setLabel(String(q.label).slice(0, 45))
        .setStyle(q.long ? TextInputStyle.Paragraph : TextInputStyle.Short).setRequired(q.required !== false).setMaxLength(q.long ? 1000 : 200);
      if (q.placeholder) input.setPlaceholder(String(q.placeholder).slice(0, 100));
      modal.addComponents(new ActionRowBuilder().addComponents(input));
    });
    return interaction.showModal(modal);
  }
  return start(interaction, cfg, []);
}

/** Formular abgeschickt → Ticket mit den Antworten anlegen (Bedingungen erneut prüfen, sie können sich geändert haben). */
async function onForm(interaction) {
  const { guild, user } = interaction;
  const cfg = store.guild(guild.id).tickets;
  const off = moduleOff(interaction);
  if (off) return off;
  const problem = openProblem(guild, user, cfg, i18n.userLang(interaction));
  if (problem) return interaction.reply({ content: problem, flags: MessageFlags.Ephemeral });
  const answers = (cfg.questions ?? []).slice(0, 5).map((q, n) => {
    let v = '';
    try { v = interaction.fields.getTextInputValue(`q${n}`); } catch { /* Frage nachträglich geändert */ }
    return [String(q.label).slice(0, 45), String(v ?? '').trim().slice(0, 1000)];
  }).filter(([, v]) => v);
  return start(interaction, cfg, answers);
}

async function start(interaction, cfg, answers) {
  const key = `${interaction.guild.id}:${interaction.user.id}`;
  opening.add(key);       // vor dem ersten await – sonst legen parallele Klicks mehrere Kanäle an
  lastOpened.mark(key);   // zählt ab dem Versuch: auch ein fehlgeschlagenes Anlegen (fehlende Rechte) darf nicht im Sekundentakt wiederholt werden
  try {
    return await create(interaction, cfg, answers);
  } finally {
    opening.delete(key);
  }
}

/** Knöpfe in der Ticket-Nachricht (öffentlich) – lang = Server-Sprache. */
function ticketButtons(cfg, claimedBy = null, lang = i18n.DEFAULT_LANG) {
  const tt = i18n.T(lang);
  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId('ticket:close').setStyle(ButtonStyle.Danger).setEmoji('🔒').setLabel(tt('tickets.closeButton')),
  );
  if (cfg.claim !== false) {
    row.addComponents(new ButtonBuilder().setCustomId('ticket:claim').setStyle(ButtonStyle.Secondary).setEmoji('🙋')
      .setLabel(tt(claimedBy ? 'tickets.claimed' : 'tickets.claimButton')).setDisabled(Boolean(claimedBy)));
  }
  return row;
}

async function create(interaction, cfg, answers = []) {
  const { guild, user } = interaction;
  const supportRoles = supportRoleIds(guild, cfg);
  const tt = i18n.T(i18n.userLang(interaction));   // private Antworten
  const pub = i18n.T(i18n.guildLang(guild));        // Ticket-Kanal (sehen Team und Mitglied)
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  cfg.counter += 1;
  const name = `ticket-${String(cfg.counter).padStart(4, '0')}-${user.username}`.toLowerCase().replace(/[^a-z0-9-]/g, '').slice(0, 90);
  const allow = [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.ReadMessageHistory, PermissionFlagsBits.AttachFiles];

  let channel;
  try {
    channel = await guild.channels.create({
      name,
      type: ChannelType.GuildText,
      parent: cfg.categoryId && guild.channels.cache.has(cfg.categoryId) ? cfg.categoryId : null,
      topic: pub('tickets.topic', { user: user.tag, id: user.id }),
      permissionOverwrites: [
        { id: guild.roles.everyone.id, deny: [PermissionFlagsBits.ViewChannel] },
        { id: user.id, allow },
        { id: guild.members.me.id, allow: [...allow, PermissionFlagsBits.ManageChannels, PermissionFlagsBits.ManageMessages] },
        ...supportRoles.map((r) => ({ id: r, allow })),
      ],
      reason: pub('tickets.createReason', { user: user.tag }),
    });
  } catch (err) {
    return interaction.editReply(tt('tickets.createFailed', { error: err.message }));
  }
  cfg.open[user.id] = channel.id;
  cfg.meta ??= {};
  cfg.meta[channel.id] = { openedAt: Date.now(), claimedBy: null, answers };
  store.save();

  const pings = [`<@${user.id}>`, ...supportRoles.map((r) => `<@&${r}>`)].join(' ');
  const e = embed(guildprefs.postColor(guild, COLORS.brand)).setTitle(pub('tickets.openedTitle'))
    .setDescription(pub(answers.length ? 'tickets.openedWithAnswers' : 'tickets.openedText'));
  for (const [label, value] of answers) e.addFields({ name: label, value: value.slice(0, 1024) });
  guildprefs.applyFooter(e, guild);
  await channel.send({ content: pings, embeds: [e], components: [ticketButtons(cfg, null, i18n.guildLang(guild))], allowedMentions: { users: [user.id], roles: supportRoles } });
  return interaction.editReply(tt('tickets.yourTicket', { channel: channel.id }));
}

/** Knopf „Ticket schließen“: erst nachfragen (versehentliche Klicks löschen sonst den ganzen Verlauf). */
async function askClose(interaction) {
  const tt = i18n.T(i18n.userLang(interaction));
  const cfg = store.guild(interaction.guild.id).tickets;
  const ownerId = ticketOwner(cfg, interaction.channelId);
  if (!ownerId) return interaction.reply({ content: tt('tickets.notTicket'), flags: MessageFlags.Ephemeral });
  if (interaction.member.id !== ownerId && !isSupport(interaction.member, cfg)) {
    return interaction.reply({ content: tt('tickets.closeNotAllowed'), flags: MessageFlags.Ephemeral });
  }
  return interaction.reply({
    content: tt('tickets.confirmClose'),
    components: [new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId('ticket:closeyes').setStyle(ButtonStyle.Danger).setLabel(tt('tickets.confirmButton')))],
    flags: MessageFlags.Ephemeral,
  });
}

async function claim(interaction) {
  const tt = i18n.T(i18n.userLang(interaction));
  const glang = i18n.guildLang(interaction.guild);
  const cfg = store.guild(interaction.guild.id).tickets;
  const ownerId = ticketOwner(cfg, interaction.channelId);
  if (!ownerId) return interaction.reply({ content: tt('tickets.notTicket'), flags: MessageFlags.Ephemeral });
  if (!isSupport(interaction.member, cfg)) return interaction.reply({ content: tt('tickets.claimNotAllowed'), flags: MessageFlags.Ephemeral });
  cfg.meta ??= {};
  const meta = (cfg.meta[interaction.channelId] ??= { openedAt: null, claimedBy: null, answers: [] });
  if (meta.claimedBy) return interaction.reply({ content: tt('tickets.alreadyClaimed', { user: meta.claimedBy }), flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] } });
  meta.claimedBy = interaction.user.id;
  store.save();
  await interaction.update({ components: [ticketButtons(cfg, interaction.user.id, glang)] }).catch(() => {});
  await interaction.channel.send({ content: i18n.t(glang, 'tickets.claimedBy', { user: interaction.user.id }), allowedMentions: { parse: [] } }).catch(() => {});
}

async function close(interaction) {
  const { guild, channel, member } = interaction;
  const tt = i18n.T(i18n.userLang(interaction));
  const cfg = store.guild(guild.id).tickets;
  const ownerId = ticketOwner(cfg, interaction.channelId);
  if (!ownerId || !channel) {
    return interaction.reply({ content: tt('tickets.notTicket'), flags: MessageFlags.Ephemeral });
  }
  if (member.id !== ownerId && !isSupport(member, cfg)) {
    return interaction.reply({ content: tt('tickets.closeNotAllowed'), flags: MessageFlags.Ephemeral });
  }
  if (closing.has(channel.id)) return interaction.reply({ content: tt('tickets.alreadyClosing'), flags: MessageFlags.Ephemeral });
  closing.add(channel.id);
  try {
    await finish(interaction, cfg, ownerId);
  } finally {
    closing.delete(channel.id);
  }
}

async function finish(interaction, cfg, ownerId) {
  const { guild, channel, member } = interaction;
  const lang = i18n.guildLang(guild);   // Nachricht im Ticket-Kanal, Log und Verlauf sehen andere
  const pub = i18n.T(lang);
  await interaction.reply({ content: pub('tickets.closingSoon') });

  // Verlauf (bis 1000 Nachrichten) als HTML-Datei ins Log
  const meta = cfg.meta?.[channel.id] ?? {};
  const all = await fetchHistory(channel, 1000);
  const file = new AttachmentBuilder(Buffer.from(transcriptHtml({
    lang, tz: guildprefs.timezone(guild), name: channel.name, guild: guild.name, closedBy: member.user.tag, messages: all,
    ownerId: guild.members.cache.get(ownerId)?.user.tag ?? ownerId,
    meta: { ...meta, claimedBy: meta.claimedBy ? (guild.members.cache.get(meta.claimedBy)?.user.tag ?? meta.claimedBy) : null },
  }), 'utf8'), { name: `${channel.name}.html` });
  const logId = store.guild(guild.id).logChannel;
  const logCh = logId && guild.channels.cache.get(logId);
  if (logCh?.isTextBased()) {
    await logCh.send({ embeds: [embed(COLORS.info).setTitle(pub('tickets.closedTitle')).setDescription(pub('tickets.closedLog', { name: channel.name, owner: ownerId ? `<@${ownerId}>` : pub('tickets.unknown'), by: member.id }))], files: [file], allowedMentions: { parse: [] } }).catch(() => {});
  } else {
    await modlog(guild, { title: pub('tickets.closedTitle'), color: COLORS.info, moderator: member.user, fields: [[pub('tickets.channelField'), channel.name]] });
  }

  if (cfg.open[ownerId] === channel.id) delete cfg.open[ownerId];
  if (cfg.meta) delete cfg.meta[channel.id];
  store.save();
  setTimeout(() => channel.delete(pub('tickets.deleteReason', { user: member.user.tag })).catch(() => {}), 5000);
}

async function fetchHistory(channel, max) {
  const out = [];
  let before;
  while (out.length < max) {
    const batch = await channel.messages.fetch({ limit: 100, ...(before ? { before } : {}) }).catch(() => null);
    if (!batch?.size) break;
    out.push(...batch.values());
    before = batch.last().id;
    if (batch.size < 100) break;
  }
  return out.reverse();
}

const h = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/** Eigenständige HTML-Datei (kein Skript, keine externen Dateien außer Anhang-Links). */
function transcriptHtml({ name, guild, ownerId, closedBy, meta, messages, lang = i18n.DEFAULT_LANG, tz = 'UTC' }) {
  if (!guildprefs.validTimezone(tz)) tz = 'UTC';
  const tt = i18n.T(lang);
  const locale = lang === 'de' ? 'de-DE' : 'en-GB';
  const rows = messages.map((m) => {
    const att = [...(m.attachments?.values() ?? [])].map((a) => `<a href="${h(a.url)}" rel="noopener">📎 ${h(a.name)}</a>`).join(' ');
    const emb = (m.embeds ?? []).map((e) => `<div class="emb">${e.title ? `<b>${h(e.title)}</b><br>` : ''}${h(e.description ?? '')}${(e.fields ?? []).map((f) => `<br><b>${h(f.name)}:</b> ${h(f.value)}`).join('')}</div>`).join('');
    const when = new Date(m.createdTimestamp).toLocaleString(locale, { timeZone: tz });
    return `<div class="msg"><div class="head"><b>${h(m.author?.tag ?? m.author?.username ?? '?')}</b>${m.author?.bot ? ' <span class="bot">BOT</span>' : ''} <time>${h(when)}</time></div><div class="body">${h(m.content).replace(/\n/g, '<br>')}</div>${emb}${att ? `<div class="att">${att}</div>` : ''}</div>`;
  }).join('\n');
  const answers = (meta.answers ?? []).map(([q, a]) => `<li><b>${h(q)}:</b> ${h(a)}</li>`).join('');
  return `<!doctype html><html lang="${h(lang)}"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${h(name)} – ${h(tt('tickets.transcript.title'))}</title>
<style>body{font:15px/1.45 system-ui,sans-serif;background:#313338;color:#dbdee1;margin:0;padding:24px;max-width:900px}h1{font-size:20px;color:#fff;margin:0 0 4px}
.meta{color:#949ba4;margin-bottom:16px}.msg{padding:8px 0;border-top:1px solid #3f4147}.head b{color:#fff}time{color:#949ba4;font-size:12px;margin-left:6px}
.bot{background:#5865f2;color:#fff;font-size:10px;padding:1px 4px;border-radius:3px}.emb{border-left:4px solid #5865f2;background:#2b2d31;padding:6px 10px;margin-top:4px;border-radius:4px}
.att a{color:#00a8fc}ul{margin:4px 0 16px}</style>
<h1>🎫 ${h(name)}</h1>
<div class="meta">${h(guild)} · ${h(tt('tickets.transcript.openedBy', { user: ownerId ?? tt('tickets.unknown') }))}${meta.claimedBy ? ` · ${h(tt('tickets.transcript.claimedBy', { user: meta.claimedBy }))}` : ''} · ${h(tt('tickets.transcript.closedBy', { user: closedBy }))} · ${h(tt('tickets.transcript.messages', { count: messages.length }))} · ${h(tz)}</div>
${answers ? `<ul>${answers}</ul>` : ''}
${rows || `<p>${h(tt('tickets.transcript.empty'))}</p>`}
</html>`;
}

module.exports = { panelPayload, open, onForm, askClose, claim, close, isSupport, ticketOwner, transcriptHtml, MAX_OPEN, OPEN_COOLDOWN_MS };
