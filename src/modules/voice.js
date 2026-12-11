// Sprachkanäle:
// - Join-to-Create: Wer den „Erstellen“-Kanal betritt, bekommt einen eigenen Sprachkanal (darf ihn umbenennen und Leute
//   rausschieben). Ist er leer, wird er gelöscht. Gemerkt in store.tempVoice (übersteht Neustarts).
// - Sprach-XP und Sprachminuten: jede Minute für alle, die mit mindestens einer weiteren Person im Kanal sind und weder
//   stumm noch taub geschaltet sind (AFK-Kanal zählt nicht).
const { ChannelType, PermissionFlagsBits: P } = require('discord.js');
const store = require('../lib/store');
const i18n = require('../lib/i18n');
const guildprefs = require('../lib/guildprefs');
const leveling = require('./leveling');
const stats = require('./stats');
const { cooldownMap, errInfo } = require('../lib/util');

const MAX_TEMP = 50;
const CREATE_COOLDOWN_MS = 15000;
const createCooldown = cooldownMap(60000, 2000);
const creating = new Set();

const tempOf = (guildId) => store.tempVoice(guildId);   // { channelId: ownerId }

function channelName(template, member, lang = i18n.DEFAULT_LANG) {
  const name = String(member.displayName ?? member.user?.username ?? i18n.t(lang, 'voice.fallbackName')).replace(/[\u0000-\u001f]/g, '').slice(0, 60);
  return String(template || '🔊 {name}').replaceAll('{name}', name).replaceAll('{user}', name).slice(0, 100) || i18n.t(lang, 'voice.fallbackChannel');
}

async function createFor(member, cfg) {
  const guild = member.guild;
  const lang = i18n.guildLang(guild);
  const key = `${guild.id}:${member.id}`;
  if (creating.has(key) || createCooldown.left(key, CREATE_COOLDOWN_MS)) return null;
  const temps = tempOf(guild.id);
  // Hat das Mitglied schon einen eigenen Kanal? Dann dorthin.
  const own = Object.entries(temps).find(([, owner]) => owner === member.id)?.[0];
  if (own && guild.channels.cache.has(own)) { await member.voice.setChannel(own).catch(() => {}); return own; }
  if (Object.keys(temps).length >= MAX_TEMP) return null;
  const me = guild.members.me;
  if (!me.permissions.has([P.ManageChannels, P.MoveMembers])) return null;
  const hub = guild.channels.cache.get(cfg.createChannelId);
  const parent = (cfg.categoryId && guild.channels.cache.get(cfg.categoryId)) || hub?.parent || null;
  creating.add(key);
  createCooldown.mark(key);
  try {
    const ch = await guild.channels.create({
      name: channelName(cfg.nameTemplate, member, lang),
      type: ChannelType.GuildVoice,
      parent: parent?.id ?? null,
      userLimit: Math.max(0, Math.min(99, Number(cfg.userLimit) || 0)),
      permissionOverwrites: [
        ...(parent ? [...parent.permissionOverwrites.cache.values()].map((o) => ({ id: o.id, type: o.type, allow: o.allow, deny: o.deny })) : []),
        { id: member.id, allow: [P.ManageChannels, P.MoveMembers, P.Connect, P.Speak, P.ViewChannel] },
        { id: me.id, allow: [P.ManageChannels, P.MoveMembers, P.Connect, P.ViewChannel] },
      ],
      reason: i18n.t(lang, 'voice.reasonCreate', { user: member.user.tag }),
    });
    temps[ch.id] = member.id;
    store.save();
    await member.voice.setChannel(ch).catch(async () => {
      // Mitglied ist schon wieder weg → leeren Kanal gleich entfernen
      await ch.delete(i18n.t(lang, 'voice.reasonGone')).catch(() => {});
      delete temps[ch.id];
      store.save();
    });
    return ch.id;
  } catch (err) {
    console.error('[voice] Kanal anlegen:', errInfo(err));
    return null;
  } finally {
    creating.delete(key);
  }
}

async function cleanup(guild, channelId) {
  const temps = tempOf(guild.id);
  if (!Object.hasOwn(temps, channelId)) return;
  const ch = guild.channels.cache.get(channelId);
  if (ch && ch.members.size > 0) return;
  if (ch) await ch.delete(i18n.t(i18n.guildLang(guild), 'voice.reasonEmpty')).catch(() => {});
  delete temps[channelId];
  store.save();
}

async function onVoiceStateUpdate(oldState, newState) {
  const guild = newState.guild ?? oldState.guild;
  const cfg = store.guild(guild.id).voice;
  // Aufräumen bestehender Kanäle läuft auch bei abgeschaltetem Modul weiter – nur neue werden nicht angelegt.
  if (oldState.channelId && oldState.channelId !== newState.channelId) await cleanup(guild, oldState.channelId);
  if (!guildprefs.enabled(guild, 'voice')) return;
  if (!cfg?.createChannelId || !newState.channelId || newState.channelId !== cfg.createChannelId) return;
  const member = newState.member;
  if (!member || member.user.bot) return;
  await createFor(member, cfg);
}

/** Wer zählt gerade als aktiv im Sprachkanal? */
function activeMembers(channel) {
  if (channel.guild.afkChannelId === channel.id) return [];
  const humans = [...channel.members.values()].filter((m) => !m.user.bot);
  if (humans.length < 2) return [];
  return humans.filter((m) => !m.voice.selfDeaf && !m.voice.serverDeaf && !m.voice.selfMute && !m.voice.serverMute);
}

async function minuteTick(client) {
  for (const guild of client.guilds.cache.values()) {
    const lv = store.guild(guild.id).leveling;
    const xp = lv.enabled && guildprefs.enabled(guild, 'leveling') ? Number(lv.voiceXp) || 0 : 0;
    let minutes = 0;
    for (const ch of guild.channels.cache.values()) {
      if (ch.type !== ChannelType.GuildVoice && ch.type !== ChannelType.GuildStageVoice) continue;
      for (const m of activeMembers(ch)) {
        minutes++;
        if (xp > 0 && !lv.noXpRoles.some((r) => m.roles.cache.has(r)) && !lv.noXpChannels.includes(ch.id) && !lv.noXpChannels.includes(ch.parentId)) {
          await leveling.addXp(m, xp, null).catch(() => {});
        }
      }
    }
    if (minutes) stats.onVoiceMinutes(guild, minutes);
  }
}

/** Nach dem Start: verwaiste oder leere Join-to-Create-Kanäle aufräumen. */
async function sweep(client) {
  for (const guild of client.guilds.cache.values()) {
    for (const chId of Object.keys(tempOf(guild.id))) await cleanup(guild, chId);
  }
}

function start(client) {
  setTimeout(() => sweep(client).catch(() => {}), 10000);
  setInterval(() => minuteTick(client).catch((err) => console.error('[voice]', errInfo(err))), 60000).unref?.();
}

module.exports = { start, onVoiceStateUpdate, activeMembers, channelName, minuteTick, cleanup, MAX_TEMP };
