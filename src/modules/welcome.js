// Begrüßung, Abschied, automatische Rollen und Beitritts-/Austritts-Log.
const store = require('../lib/store');
const { modlog } = require('../lib/log');
const { embed, COLORS, fillTemplate, ts, formatDuration } = require('../lib/util');

async function onJoin(member) {
  const cfg = store.guild(member.guild.id);
  const w = cfg.welcome;

  for (const roleId of w.autoroles) {
    const role = member.guild.roles.cache.get(roleId);
    if (role?.editable) await member.roles.add(role, 'Autorolle').catch(() => {});
  }

  if (w.channelId && w.message) {
    const ch = member.guild.channels.cache.get(w.channelId);
    if (ch?.isTextBased()) {
      const e = embed(COLORS.brand)
        .setAuthor({ name: member.user.username, iconURL: member.user.displayAvatarURL() })
        .setDescription(fillTemplate(w.message, member))
        .setThumbnail(member.user.displayAvatarURL({ size: 256 }));
      await ch.send({ content: `<@${member.id}>`, embeds: [e], allowedMentions: { users: [member.id] } }).catch(() => {});
    }
  }

  const age = Date.now() - member.user.createdTimestamp;
  await modlog(member.guild, { kind: 'member',
    title: '📥 Mitglied beigetreten',
    color: age < 7 * 86400000 ? COLORS.warn : COLORS.ok,
    user: member.user,
    fields: [['Account erstellt', `${ts(member.user.createdAt, 'D')} (${formatDuration(age)})`], ['Mitglieder', String(member.guild.memberCount)]],
  });
}

async function onLeave(member) {
  const w = store.guild(member.guild.id).welcome;
  if (w.leaveChannelId && w.leaveMessage) {
    const ch = member.guild.channels.cache.get(w.leaveChannelId);
    if (ch?.isTextBased()) {
      await ch.send({ embeds: [embed(COLORS.info).setDescription(fillTemplate(w.leaveMessage, member))], allowedMentions: { parse: [] } }).catch(() => {});
    }
  }
  await modlog(member.guild, { kind: 'member',
    title: '📤 Mitglied hat den Server verlassen',
    color: COLORS.info,
    user: member.user,
    fields: member.joinedAt ? [['Dabei seit', ts(member.joinedAt, 'D')]] : [],
  });
}

module.exports = { onJoin, onLeave };
