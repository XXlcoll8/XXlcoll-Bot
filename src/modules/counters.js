// Zähler-Kanäle: gesperrte Sprachkanäle, deren Name z. B. „👥 Mitglieder: 1.234“ zeigt.
// Discord erlaubt nur 2 Umbenennungen pro Kanal in 10 Minuten → Aktualisierung alle 10 Minuten.
const { ChannelType, PermissionFlagsBits } = require('discord.js');
const store = require('../lib/store');

const nf = new Intl.NumberFormat('de-DE');
const TYPES = {
  members: { label: 'Mitglieder', template: '👥 Mitglieder: {count}', value: (g) => g.memberCount },
  humans: { label: 'Menschen', template: '🙂 Menschen: {count}', value: (g) => g.members.cache.filter((m) => !m.user.bot).size, needsMembers: true },
  bots: { label: 'Bots', template: '🤖 Bots: {count}', value: (g) => g.members.cache.filter((m) => m.user.bot).size, needsMembers: true },
  channels: { label: 'Kanäle', template: '💬 Kanäle: {count}', value: (g) => g.channels.cache.filter((c) => !c.isThread() && c.type !== ChannelType.GuildCategory).size },
  roles: { label: 'Rollen', template: '🏷️ Rollen: {count}', value: (g) => g.roles.cache.size - 1 },
  boosts: { label: 'Boosts', template: '🚀 Boosts: {count}', value: (g) => g.premiumSubscriptionCount ?? 0 },
};

const nameFor = (guild, item) => (item.template || TYPES[item.type].template).replaceAll('{count}', nf.format(TYPES[item.type].value(guild))).slice(0, 100);

async function ensureMembers(guild, items) {
  if (items.some((i) => TYPES[i.type]?.needsMembers) && guild.members.cache.size < guild.memberCount) {
    await guild.members.fetch().catch(() => {});
  }
}

async function create(guild, type, template) {
  if (!TYPES[type]) throw new Error('Unbekannter Zähler.');
  const item = { type, template: template?.trim() || TYPES[type].template };
  if (!item.template.includes('{count}')) throw new Error('Die Vorlage braucht {count}.');
  await ensureMembers(guild, [item]);
  const ch = await guild.channels.create({
    name: nameFor(guild, item),
    type: ChannelType.GuildVoice,
    position: 0,
    permissionOverwrites: [
      { id: guild.roles.everyone.id, allow: [PermissionFlagsBits.ViewChannel], deny: [PermissionFlagsBits.Connect] },
      { id: guild.members.me.id, allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.ManageChannels, PermissionFlagsBits.Connect] },
    ],
    reason: 'XXlcoll-Bot Zähler-Kanal',
  });
  item.channelId = ch.id;
  store.guild(guild.id).counters.items.push(item);
  store.save();
  return item;
}

async function remove(guild, channelId, deleteChannel) {
  const cfg = store.guild(guild.id).counters;
  const before = cfg.items.length;
  cfg.items = cfg.items.filter((i) => i.channelId !== channelId);
  store.save();
  if (deleteChannel) await guild.channels.cache.get(channelId)?.delete('Zähler entfernt').catch(() => {});
  return before !== cfg.items.length;
}

async function updateGuild(guild) {
  const cfg = store.guild(guild.id).counters;
  if (!cfg.items.length) return;
  await ensureMembers(guild, cfg.items);
  for (const item of cfg.items) {
    const ch = guild.channels.cache.get(item.channelId);
    if (!ch || !TYPES[item.type]) continue;
    const name = nameFor(guild, item);
    if (ch.name !== name) await ch.setName(name, 'Zähler aktualisiert').catch(() => {});
  }
}

function start(client) {
  const run = async () => { for (const g of client.guilds.cache.values()) await updateGuild(g).catch(() => {}); };
  setTimeout(run, 30000);
  setInterval(run, 10 * 60000);
}

module.exports = { TYPES, create, remove, updateGuild, start, nameFor };
