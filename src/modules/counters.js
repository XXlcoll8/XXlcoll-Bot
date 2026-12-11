// Zähler-Kanäle: gesperrte Sprachkanäle, deren Name z. B. „👥 Members: 1,234“ bzw. „👥 Mitglieder: 1.234“ zeigt.
// Discord erlaubt nur 2 Umbenennungen pro Kanal in 10 Minuten → Aktualisierung alle 10 Minuten.
// Vorlage: item.template = eigene Vorlage bleibt, wie sie ist. Leer oder ein unveränderter Standardtext (egal welcher
// Sprache, auch die alten deutschen) = Standard in der Server-Sprache (counters.types.<art>.template).
const { ChannelType, PermissionFlagsBits } = require('discord.js');
const store = require('../lib/store');
const i18n = require('../lib/i18n');
const guildprefs = require('../lib/guildprefs');

const formats = new Map();
const nf = (lang) => {
  if (!formats.has(lang)) formats.set(lang, new Intl.NumberFormat(lang === 'de' ? 'de-DE' : 'en-US'));
  return formats.get(lang);
};

const label = (type, lang = i18n.DEFAULT_LANG) => i18n.t(lang, `counters.types.${type}.label`);
const defaultTemplate = (type, lang = i18n.DEFAULT_LANG) => i18n.t(lang, `counters.types.${type}.template`);

const VALUES = {
  members: { value: (g) => g.memberCount },
  humans: { value: (g) => g.members.cache.filter((m) => !m.user.bot).size, needsMembers: true },
  bots: { value: (g) => g.members.cache.filter((m) => m.user.bot).size, needsMembers: true },
  channels: { value: (g) => g.channels.cache.filter((c) => !c.isThread() && c.type !== ChannelType.GuildCategory).size },
  roles: { value: (g) => g.roles.cache.size - 1 },
  boosts: { value: (g) => g.premiumSubscriptionCount ?? 0 },
};
// label/template ohne Sprache = Englisch (Grundsprache); für eine bestimmte Sprache label(type, lang) / defaultTemplate(type, lang)
const TYPES = Object.fromEntries(Object.entries(VALUES).map(([k, v]) => [k, {
  ...v,
  get label() { return label(k); },
  get template() { return defaultTemplate(k); },
}]));

/** Ist das eine der mitgelieferten Standard-Vorlagen (irgendeiner Sprache)? Dann folgt der Kanal der Server-Sprache. */
const isDefaultTemplate = (type, template) => i18n.LANGS.some((l) => defaultTemplate(type, l) === template);

/** Vorlage eines Zählers: eigene Vorlage bleibt unverändert, Standard (null oder unveränderter Standardtext) in der Server-Sprache. */
function templateFor(guild, item) {
  const t = typeof item.template === 'string' ? item.template.trim() : '';
  if (t && !isDefaultTemplate(item.type, t)) return t;
  return defaultTemplate(item.type, i18n.guildLang(guild));
}

const nameFor = (guild, item) => templateFor(guild, item).replaceAll('{count}', nf(i18n.guildLang(guild)).format(TYPES[item.type].value(guild))).slice(0, 100);

async function ensureMembers(guild, items) {
  if (items.some((i) => TYPES[i.type]?.needsMembers) && guild.members.cache.size < guild.memberCount) {
    await guild.members.fetch().catch(() => {});
  }
}

/** lang = Sprache der Fehlertexte (Standard: Server-Sprache). */
async function create(guild, type, template, lang = null) {
  const tt = i18n.T(lang ?? i18n.guildLang(guild));
  if (typeof type !== 'string' || !Object.hasOwn(TYPES, type)) throw new Error(tt('counters.unknown'));
  if (template != null && (typeof template !== 'string' || template.length > 100)) throw new Error(tt('counters.templateTooLong'));
  if (store.guild(guild.id).counters.items.length >= 10) throw new Error(tt('counters.max'));
  // Gespeichert wird wie bisher immer ein Text; ist es ein unveränderter Standardtext, folgt der Name der Server-Sprache (templateFor)
  const item = { type, template: template?.trim() || defaultTemplate(type, i18n.guildLang(guild)) };
  if (!item.template.includes('{count}')) throw new Error(tt('counters.needCount'));
  await ensureMembers(guild, [item]);
  const reasonLang = i18n.guildLang(guild);
  const ch = await guild.channels.create({
    name: nameFor(guild, item),
    type: ChannelType.GuildVoice,
    position: 0,
    permissionOverwrites: [
      { id: guild.roles.everyone.id, allow: [PermissionFlagsBits.ViewChannel], deny: [PermissionFlagsBits.Connect] },
      { id: guild.members.me.id, allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.ManageChannels, PermissionFlagsBits.Connect] },
    ],
    reason: i18n.t(reasonLang, 'counters.reasonCreate'),
  });
  item.channelId = ch.id;
  store.guild(guild.id).counters.items.push(item);
  store.save();
  return item;
}

async function remove(guild, channelId, deleteChannel) {
  const cfg = store.guild(guild.id).counters;
  // Nur Kanäle anfassen, die wirklich als Zähler eingetragen sind. Früher wurde hier JEDER Kanal mit dieser
  // Kennung gelöscht – auch wenn er gar kein Zähler war.
  if (!cfg.items.some((i) => i.channelId === channelId)) return false;
  cfg.items = cfg.items.filter((i) => i.channelId !== channelId);
  store.save();
  if (deleteChannel) {
    const ch = guild.channels.cache.get(channelId);
    if (ch && ch.type === ChannelType.GuildVoice) await ch.delete(i18n.t(i18n.guildLang(guild), 'counters.reasonRemove')).catch(() => {});
  }
  return true;
}

async function updateGuild(guild) {
  const cfg = store.guild(guild.id).counters;
  if (!cfg.items.length || !guildprefs.enabled(guild, 'counters')) return;
  await ensureMembers(guild, cfg.items);
  for (const item of cfg.items) {
    const ch = guild.channels.cache.get(item.channelId);
    if (!ch || !Object.hasOwn(TYPES, item.type)) continue;
    const name = nameFor(guild, item);
    if (ch.name !== name) await ch.setName(name, i18n.t(i18n.guildLang(guild), 'counters.reasonUpdate')).catch(() => {});
  }
}

function start(client) {
  const run = async () => { for (const g of client.guilds.cache.values()) await updateGuild(g).catch(() => {}); };
  setTimeout(run, 30000);
  setInterval(run, 10 * 60000);
}

module.exports = { TYPES, create, remove, updateGuild, start, nameFor, label, defaultTemplate, templateFor };
