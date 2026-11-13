// XXlcoll Bot – Einstiegspunkt
const { Client, GatewayIntentBits, Partials, Events, ActivityType, MessageFlags, OAuth2Scopes } = require('discord.js');
const { required } = require('./lib/env');
const store = require('./lib/store');
const { loadCommands } = require('./commands');
const honeypot = require('./modules/honeypot');
const automod = require('./modules/automod');
const welcome = require('./modules/welcome');
const messagelog = require('./modules/messagelog');
const dealfeed = require('./modules/dealfeed');
const giveaways = require('./modules/giveaways');
const tickets = require('./modules/tickets');
const roles = require('./modules/roles');
const stats = require('./modules/stats');
const leveling = require('./modules/leveling');
const autoresponder = require('./modules/autoresponder');
const reactionroles = require('./modules/reactionroles');
const starboard = require('./modules/starboard');
const scheduler = require('./modules/scheduler');
const socials = require('./modules/socials');
const counters = require('./modules/counters');
const dashboard = require('./dashboard/server');
const { BOT_PERMISSION_FLAGS } = require('./lib/permissions');

const token = required('DISCORD_TOKEN');

// Läuft der Bot dauerhaft auf einem anderen Rechner (BOT_HOST), hier nicht starten – sonst postet er doppelt.
const botHost = process.env.BOT_HOST?.trim();
if (botHost && botHost.toLowerCase() !== require('os').hostname().toLowerCase() && !process.argv.includes('--hier')) {
  console.error(`
⛔ Der Bot läuft dauerhaft auf „${botHost}“ (Homeserver). Hier nicht starten – sonst antwortet und postet er doppelt.
   Dashboard: ${process.env.DASHBOARD_URL ?? 'siehe README'} · Trotzdem hier starten: node src/index.js --hier
`);
  process.exit(3);
}
store.load();

const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMembers,      // privilegiert: Begrüßung, Autorollen, Kontoalter
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.MessageContent,    // privilegiert: Honeypot-Log, Automod
    GatewayIntentBits.GuildModeration,
    GatewayIntentBits.GuildInvites,
    GatewayIntentBits.GuildMessageReactions, // Reaktionsrollen, Starboard
  ],
  partials: [Partials.Message, Partials.Channel, Partials.GuildMember, Partials.Reaction, Partials.User],
  allowedMentions: { parse: ['users'], repliedUser: false },
});
client.commands = loadCommands();

/** Einladungslink mit genau den Rechten, die der Bot braucht (kein Administrator). */
function inviteLink(c) {
  return c.generateInvite({ scopes: [OAuth2Scopes.Bot, OAuth2Scopes.ApplicationsCommands], permissions: BOT_PERMISSION_FLAGS });
}

client.once(Events.ClientReady, (c) => {
  console.log(`✅ Eingeloggt als ${c.user.tag} – ${c.guilds.cache.size} Server, ${client.commands.size} Befehle`);
  c.user.setActivity({ name: 'nach Gratis-Spielen 🎮', type: ActivityType.Watching });
  dealfeed.start(client);
  giveaways.startTicker(client);
  dashboard.start(client);
  stats.start(client);
  scheduler.start(client);
  socials.start(client);
  counters.start(client);
  if (!c.guilds.cache.size) console.log(`ℹ️ Noch auf keinem Server. Einladen: ${inviteLink(c)}`);
});

client.on(Events.MessageCreate, async (message) => {
  if (!message.guild) return;
  try {
    if (await honeypot.handle(message)) return;
    if (await automod.handle(message)) return;
    stats.onMessage(message);
    await leveling.onMessage(message);
    await autoresponder.onMessage(message);
  } catch (err) {
    console.error('[message]', err);
  }
});

client.on(Events.GuildMemberAdd, async (member) => {
  try {
    stats.onJoin(member);
    if (await automod.onJoin(member)) return;
    await welcome.onJoin(member);
  } catch (err) { console.error('[join]', err); }
});
client.on(Events.GuildMemberRemove, (member) => {
  stats.onLeave(member);
  welcome.onLeave(member).catch((err) => console.error('[leave]', err));
});

async function onReaction(reaction, user, added) {
  try {
    if (reaction.partial) await reaction.fetch();
    if (added) await reactionroles.onAdd(reaction, user); else await reactionroles.onRemove(reaction, user);
    await starboard.onReaction(reaction);
  } catch (err) { console.error('[reaction]', err.message); }
}
client.on(Events.MessageReactionAdd, (r, u) => onReaction(r, u, true));
client.on(Events.MessageReactionRemove, (r, u) => onReaction(r, u, false));
client.on(Events.MessageDelete, (m) => messagelog.onDelete(m).catch(() => {}));
client.on(Events.MessageUpdate, (o, n) => messagelog.onUpdate(o, n).catch(() => {}));

client.on(Events.InteractionCreate, async (i) => {
  try {
    if (i.isAutocomplete()) return await client.commands.get(i.commandName)?.autocomplete?.(i);
    if (i.isChatInputCommand()) {
      const cmd = client.commands.get(i.commandName);
      if (!cmd) return;
      stats.onCommand(i);
      return await cmd.execute(i, client);
    }
    if (i.isButton()) {
      const [kind, arg] = i.customId.split(':');
      if (kind === 'role') return await roles.onRoleButton(i, arg);
      if (kind === 'verify') return await roles.onVerifyButton(i, arg);
      if (kind === 'gw') return await giveaways.onButton(i);
      if (kind === 'ticket') return arg === 'open' ? await tickets.open(i) : await tickets.close(i);
    }
    if (i.isModalSubmit()) {
      const [kind, ...rest] = i.customId.split(':');
      if (kind === 'announce') return await client.commands.get('ankuendigung').modal(i, rest.join(':'));
    }
  } catch (err) {
    console.error(`[interaction ${i.customId ?? i.commandName}]`, err);
    const text = `❌ Fehler: ${err.rawError?.message ?? err.message}`;
    const payload = { content: text.slice(0, 1900), embeds: [], flags: MessageFlags.Ephemeral };
    if (i.deferred || i.replied) await i.followUp(payload).catch(() => {});
    else if (i.isRepliable()) await i.reply(payload).catch(() => {});
  }
});

client.on(Events.GuildCreate, (g) => {
  console.log(`➕ Neuer Server: ${g.name} (${g.id})`);
  store.addEvent(g.id, { kind: 'dashboard', title: '➕ XXlcoll Bot wurde zum Server hinzugefügt', user: null, moderator: null, reason: null, fields: [] });
  stats.snapshot(client);
});
client.on(Events.GuildDelete, (g) => console.log(`➖ Server verlassen: ${g.name ?? g.id}`));
client.on(Events.Error, (err) => console.error('[client]', err));
process.on('unhandledRejection', (err) => console.error('[unhandledRejection]', err));

function shutdown() {
  console.log('Beende …');
  dashboard.stop();
  try { store.saveNow(); } catch { /* egal */ }
  client.destroy().finally(() => process.exit(0));
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

client.login(token).catch((err) => {
  if (err.code === 'TokenInvalid') console.error('❌ Der Bot-Token ist ungültig. Im Developer Portal unter „Bot → Reset Token“ neu erzeugen und in .env eintragen.');
  else if (/disallowed intents/i.test(err.message)) console.error('❌ Im Developer Portal unter „Bot“ die Schalter „Server Members Intent“ und „Message Content Intent“ aktivieren.');
  else console.error('❌ Login fehlgeschlagen:', err.message);
  process.exit(1);
});
