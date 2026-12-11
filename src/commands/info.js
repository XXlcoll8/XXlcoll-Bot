// /help, /ping, /userinfo, /serverinfo, /avatar – Texte: src/locales/<sprache>/info.json (Namensräume „help“, „info“)
const fs = require('fs');
const path = require('path');
const { SlashCommandBuilder, InteractionContextType, MessageFlags, ChannelType, ActionRowBuilder, ButtonBuilder, ButtonStyle } = require('discord.js');
const i18n = require('../lib/i18n');
const guildprefs = require('../lib/guildprefs');
const { embed, COLORS, ts } = require('../lib/util');

// /help baut die Liste aus den geladenen Befehlen (nie veraltet). Gruppiert wird nach Quelldatei,
// einzelne Befehle können per MOVE in eine andere Gruppe; Unbekanntes landet unter „other“.
const GROUP_ORDER = ['deals', 'moderation', 'protection', 'community', 'socials', 'server', 'info', 'other'];
const FILE_GROUP = {
  deals: 'deals', wishlist: 'deals', moderation: 'moderation', schutz: 'protection',
  community: 'community', gemeinschaft: 'community', socials: 'socials', server: 'server', info: 'info', language: 'info',
};
const MOVE = { dealfeed: 'server' };   // hinten an die Gruppe angehängt

function commandGroups(commands) {
  const groups = new Map(GROUP_ORDER.map((g) => [g, { main: [], late: [] }]));
  const seen = new Set();
  const files = fs.readdirSync(__dirname).filter((f) => f.endsWith('.js') && f !== 'index.js').sort();
  for (const file of files) {
    let mod;
    try { mod = require(path.join(__dirname, file)); } catch { continue; }
    for (const cmd of [].concat(mod)) {
      const name = cmd?.data?.name;
      if (!name || seen.has(name) || commands.get(name) !== cmd) continue;
      seen.add(name);
      const group = groups.get(MOVE[name] ?? FILE_GROUP[file.slice(0, -3)] ?? 'other');
      (MOVE[name] ? group.late : group.main).push(cmd);
    }
  }
  for (const [name, cmd] of commands) if (!seen.has(name)) groups.get('other').main.push(cmd);
  return GROUP_ORDER.map((g) => [g, [...groups.get(g).main, ...groups.get(g).late]]);
}

/** Name und Beschreibung eines Befehls in der Sprache lang (aus den Übersetzungen, die auch deploy-commands setzt). */
function localized(cmd, lang) {
  const json = cmd.data.toJSON();
  if (lang === i18n.DEFAULT_LANG) return { name: json.name, description: json.description };
  const loc = i18n.localizeCommand(json);
  const code = i18n.DISCORD_LOCALES[lang]?.[0] ?? lang;
  return { name: loc.name_localizations?.[code] ?? json.name, description: loc.description_localizations?.[code] ?? json.description };
}

/** Support-Adresse aus SUPPORT_URL – nur https und höchstens 512 Zeichen (Grenze für Link-Knöpfe), sonst null. */
function supportUrl(raw = process.env.SUPPORT_URL) {
  const s = String(raw ?? '').trim();
  if (!s || s.length > 512) return null;
  try { const u = new URL(s); return u.protocol === 'https:' && u.hostname ? u.href : null; } catch { return null; }
}

/** Öffentliche Antwort auf einem Server: eigene Farbe + Fußzeile; ohne Server (DM) unverändert. */
function styled(e, guild, wanted = COLORS.brand) {
  if (!guild) return e;
  e.setColor(guildprefs.postColor(guild, wanted));
  return guildprefs.applyFooter(e, guild);
}

module.exports = [
  {
    data: new SlashCommandBuilder().setName('help').setDescription('Shows all commands of XXlcoll Bot'),
    async execute(i) {
      const lang = i18n.userLang(i);
      const tt = i18n.T(lang);
      // Befehls-IDs (für klickbare </befehl:id>-Links) – global und für diesen Server registrierte (Schlüssel: englischer Name)
      const ids = new Map();
      const global = await i.client.application.commands.fetch().catch(() => null);
      const local = i.guild ? await i.guild.commands.fetch().catch(() => null) : null;
      for (const c of [...(global?.values() ?? []), ...(local?.values() ?? [])]) ids.set(c.name, c.id);
      const e = embed(COLORS.brand).setTitle(tt('help.title')).setDescription(tt('help.description'));
      for (const [group, cmds] of commandGroups(i.client.commands)) {
        const title = tt(`help.groups.${group}`);
        const lines = cmds.map((cmd) => {
          const { name, description } = localized(cmd, lang);
          const id = ids.get(cmd.data.name);
          // Klickbare Erwähnung braucht den Grundnamen (englisch); Discord zeigt ihn selbst in der Client-Sprache an
          return id ? `</${cmd.data.name}:${id}> – ${description}` : `\`/${name}\` – ${description}`;
        });
        // Felder dürfen max. 1024 Zeichen haben → bei Bedarf aufteilen
        let chunk = [], first = true;
        const flush = () => { if (chunk.length) e.addFields({ name: first ? title : '​', value: chunk.join('\n') }); chunk = []; first = false; };
        for (const l of lines) { if ([...chunk, l].join('\n').length > 1024) flush(); chunk.push(l); }
        flush();
      }
      // Rückmeldung: /feedback nur nennen, wenn es den Befehl gibt; Support-Server nur mit SUPPORT_URL (https)
      const extra = [];
      const feedback = i.client.commands.get('feedback');
      if (feedback) {
        const id = ids.get('feedback');
        extra.push(tt('help.feedback', { command: id ? `</feedback:${id}>` : `\`/${localized(feedback, lang).name}\`` }));
      }
      // Direkt an den Entwickler (App-Besitzer) schreiben – Erwähnung ohne Ping
      const ownerId = await require('../features/feedback').ownerId(i.client);
      if (ownerId) extra.push(tt('help.contact', { owner: `<@${ownerId}>` }));
      const url = supportUrl();
      if (url) extra.push(tt('help.support'));
      if (extra.length) e.addFields({ name: tt('help.moreTitle'), value: extra.join('\n').slice(0, 1024) });
      const components = url
        ? [new ActionRowBuilder().addComponents(new ButtonBuilder().setStyle(ButtonStyle.Link).setURL(url).setLabel(tt('help.supportButton')).setEmoji('💬'))]
        : [];
      return i.reply({ embeds: [e], components, flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] } });
    },
  },
  {
    data: new SlashCommandBuilder().setName('ping').setDescription('Bot response time'),
    async execute(i) {
      return i.reply({ content: i18n.t(i18n.userLang(i), 'info.pong', { ms: Math.round(i.client.ws.ping) }), flags: MessageFlags.Ephemeral });
    },
  },
  {
    data: new SlashCommandBuilder().setName('userinfo').setDescription('Info about a member').setContexts(InteractionContextType.Guild)
      .addUserOption((o) => o.setName('member').setDescription('Default: you')),
    async execute(i) {
      const tt = i18n.T(i18n.userLang(i));
      const user = i.options.getUser('member') ?? i.user;
      const member = await i.guild.members.fetch(user.id).catch(() => null);
      const e = embed(member?.displayColor || COLORS.brand)
        .setAuthor({ name: user.tag, iconURL: user.displayAvatarURL() })
        .setThumbnail(user.displayAvatarURL({ size: 256 }))
        .addFields(
          { name: 'ID', value: user.id, inline: true },
          { name: tt('info.user.created'), value: `${ts(user.createdAt, 'D')} (${ts(user.createdAt)})`, inline: true },
        );
      if (member) {
        e.addFields(
          { name: tt('info.user.joined'), value: `${ts(member.joinedAt, 'D')} (${ts(member.joinedAt)})`, inline: true },
          { name: tt('info.user.roles', { count: member.roles.cache.size - 1 }), value: member.roles.cache.filter((r) => r.id !== i.guild.id).sort((a, b) => b.position - a.position).map((r) => `<@&${r.id}>`).slice(0, 30).join(' ') || '–' },
        );
        if (member.communicationDisabledUntil && member.communicationDisabledUntilTimestamp > Date.now()) {
          e.addFields({ name: tt('info.user.timeoutUntil'), value: ts(member.communicationDisabledUntil, 'f') });
        }
      }
      return i.reply({ embeds: [e], flags: MessageFlags.Ephemeral });
    },
  },
  {
    data: new SlashCommandBuilder().setName('serverinfo').setDescription('Info about the server').setContexts(InteractionContextType.Guild),
    async execute(i) {
      const g = i.guild;
      const tt = i18n.T(i18n.guildLang(g));   // öffentliche Antwort
      const channels = g.channels.cache;
      const e = embed(COLORS.brand).setTitle(g.name).setThumbnail(g.iconURL({ size: 256 }))
        .addFields(
          { name: tt('info.server.owner'), value: `<@${g.ownerId}>`, inline: true },
          { name: tt('info.server.created'), value: ts(g.createdAt, 'D'), inline: true },
          { name: tt('info.server.members'), value: String(g.memberCount), inline: true },
          { name: tt('info.server.channels'), value: tt('info.server.channelCounts', { text: channels.filter((c) => c.type === ChannelType.GuildText).size, voice: channels.filter((c) => c.type === ChannelType.GuildVoice).size }), inline: true },
          { name: tt('info.server.roles'), value: String(g.roles.cache.size - 1), inline: true },
          { name: 'Boosts', value: tt('info.server.boosts', { count: g.premiumSubscriptionCount ?? 0, tier: g.premiumTier }), inline: true },
        );
      return i.reply({ embeds: [styled(e, g)] });
    },
  },
  {
    data: new SlashCommandBuilder().setName('avatar').setDescription('Shows a user\'s avatar')
      .addUserOption((o) => o.setName('user').setDescription('Default: you')),
    async execute(i) {
      const user = i.options.getUser('user') ?? i.user;
      const e = embed(COLORS.brand).setTitle(user.username).setImage(user.displayAvatarURL({ size: 1024 }));
      return i.reply({ embeds: [styled(e, i.inCachedGuild?.() ? i.guild : null)] });
    },
  },
];
module.exports.supportUrl = supportUrl;
