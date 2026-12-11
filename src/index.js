// XXlcoll Bot – Einstiegspunkt
const { Client, GatewayIntentBits, Partials, Events, ActivityType, MessageFlags, OAuth2Scopes, PermissionFlagsBits } = require('discord.js');
const { required } = require('./lib/env');
const store = require('./lib/store');
const { cleanLog, errInfo } = require('./lib/util');
const i18n = require('./lib/i18n');
const { loadCommands, isGuildOnly } = require('./commands');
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
const tempbans = require('./modules/tempbans');
const wishlist = require('./modules/wishlist');
const antiraid = require('./modules/antiraid');
const voice = require('./modules/voice');
const lfg = require('./modules/lfg');
const suggestions = require('./modules/suggestions');
const reminders = require('./modules/reminders');
const counters = require('./modules/counters');
const ownernotify = require('./modules/ownernotify');
const features = require('./features');
const onboarding = require('./modules/onboarding');
const topgg = require('./modules/topgg');
const modules = require('./lib/modules');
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
    GatewayIntentBits.GuildVoiceStates,  // Join-to-Create, Sprach-XP (nicht privilegiert)
    GatewayIntentBits.GuildWebhooks,     // Anti-Nuke: neue Webhooks (nicht privilegiert)
    GatewayIntentBits.DirectMessages,    // Modmail: DMs an den Bot (nicht privilegiert)
  ],
  partials: [Partials.Message, Partials.Channel, Partials.GuildMember, Partials.Reaction, Partials.User],
  allowedMentions: { parse: ['users'], repliedUser: false },
});
client.commands = loadCommands();

/**
 * Fehler loggen, ohne das Fehlerobjekt auszugeben: Ein DiscordAPIError trägt `url` (bei Interaktionen mit Token) und
 * `requestBody`. Nur bei Programmfehlern (kein Discord-/HTTP-Fehler) kommen zusätzlich die obersten Aufrufzeilen dazu.
 */
function logErr(tag, err) {
  console.error(tag, errInfo(err));
  if (err instanceof Error && err.status === undefined && err.url === undefined && err.requestBody === undefined) {
    const frames = String(err.stack ?? '').split('\n').filter((l) => /^\s+at /.test(l)).slice(0, 5);
    if (frames.length) console.error(frames.join('\n'));
  }
}

const noGuild = (i) => i18n.t(i18n.fromLocale(i.locale) ?? i18n.DEFAULT_LANG, 'core.noGuild');
const GUILD_COMPONENTS = new Set(['role', 'verify', 'vcap', 'vcapm', 'gw', 'ticket', 'announce', 'lfg', 'sug']);

/** Einladungslink mit genau den Rechten, die der Bot braucht (kein Administrator). */
function inviteLink(c) {
  return c.generateInvite({ scopes: [OAuth2Scopes.Bot, OAuth2Scopes.ApplicationsCommands], permissions: BOT_PERMISSION_FLAGS });
}

/** Server ohne Bot als „verlassen“ markieren und deren Daten nach Ablauf der Frist löschen. */
function syncGuildData(c) {
  for (const id of store.knownGuildIds()) {
    if (c.guilds.cache.has(id)) store.markJoined(id); else store.markLeft(id);
  }
  const gone = store.purgeLeft(store.LEFT_KEEP_DAYS);
  if (gone.length) console.log(`🧹 Daten von ${gone.length} verlassenen Server(n) gelöscht (älter als ${store.LEFT_KEEP_DAYS} Tage)`);
}

client.once(Events.ClientReady, (c) => {
  console.log(`✅ Eingeloggt als ${c.user.tag} – ${c.guilds.cache.size} Server, ${client.commands.size} Befehle`);
  // Eigener Status ohne „Schaut zu“-Präfix, wechselt alle 5 Minuten durch die Bereiche des Bots
  const statuses = [
    () => '🎮 Free games & deals',
    () => '🛡️ Keeping servers safe',
    () => '⭐ Levels, roles & giveaways',
    () => '📣 YouTube & Twitch alerts',
    () => '🌐 English & Deutsch · /language',
    () => { const n = c.guilds.cache.size; return `👥 Active on ${n} server${n === 1 ? '' : 's'}`; },
  ];
  let st = 0;
  const setStatus = () => c.user.setActivity({ name: 'status', state: statuses[st++ % statuses.length](), type: ActivityType.Custom });
  setStatus();
  setInterval(setStatus, 5 * 60000).unref();
  dealfeed.start(client);
  giveaways.startTicker(client);
  tempbans.start(client);
  wishlist.start(client);
  antiraid.start(client);
  voice.start(client);
  lfg.start(client);
  reminders.start(client);
  dashboard.start(client);
  stats.start(client);
  scheduler.start(client);
  socials.start(client);
  counters.start(client);
  features.start(client);   // Erweiterungen aus src/features (Ereignisse + Ticker)
  topgg.start(client);
  syncGuildData(c);
  setInterval(() => syncGuildData(c), 6 * 3600000).unref();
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
    logErr('[message]', err);
  }
});

client.on(Events.GuildMemberAdd, async (member) => {
  try {
    stats.onJoin(member);
    if (await antiraid.onJoin(member)) return;
    if (await automod.onJoin(member)) return;
    await welcome.onJoin(member);
  } catch (err) { logErr('[join]', err); }
});
client.on(Events.GuildMemberRemove, (member) => {
  stats.onLeave(member);
  welcome.onLeave(member).catch((err) => logErr('[leave]', err));
});

async function onReaction(reaction, user, added) {
  try {
    if (reaction.partial) {
      // Nachladen braucht „Nachrichtenverlauf lesen“. Fehlt es, würde jede Reaktion eine abgelehnte Anfrage (403) erzeugen.
      const ch = reaction.message.channel;
      if (ch?.guild && !ch.permissionsFor(ch.guild.members.me)?.has([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.ReadMessageHistory])) return;
      await reaction.fetch();
    }
    if (added) await reactionroles.onAdd(reaction, user); else await reactionroles.onRemove(reaction, user);
    await starboard.onReaction(reaction);
  } catch (err) { console.error('[reaction]', err.message); }
}
client.on(Events.MessageReactionAdd, (r, u) => onReaction(r, u, true));
client.on(Events.MessageReactionRemove, (r, u) => onReaction(r, u, false));
client.on(Events.MessageDelete, (m) => messagelog.onDelete(m).catch(() => {}));
client.on(Events.MessageUpdate, (o, n) => messagelog.onUpdate(o, n).catch(() => {}));
client.on(Events.VoiceStateUpdate, (o, n) => voice.onVoiceStateUpdate(o, n).catch((err) => logErr('[voice]', err)));
client.on(Events.MessageBulkDelete, (msgs, ch) => messagelog.onBulkDelete(msgs, ch).catch(() => {}));

client.on(Events.InteractionCreate, async (i) => {
  try {
    // Wurde nur „applications.commands“ autorisiert (Bot ist kein Mitglied), fehlt i.guild – Server-Befehle würden mit
    // einem TypeError abbrechen. Befehle ohne Server-Bezug (Hilfe, Ping, Avatar, Deals) laufen weiter.
    if (i.isAutocomplete()) {
      const cmd = client.commands.get(i.commandName);
      if (cmd && isGuildOnly(cmd) && !i.inCachedGuild()) return await i.respond([]);
      if (await modules.denyIfDisabled(i)) return;
      return await cmd?.autocomplete?.(i);
    }
    if (i.isChatInputCommand()) {
      const cmd = client.commands.get(i.commandName);
      if (!cmd) return;
      if (isGuildOnly(cmd) && !i.inCachedGuild()) return await i.reply({ content: noGuild(i), flags: MessageFlags.Ephemeral });
      if (await modules.denyIfDisabled(i)) return;   // Modul auf diesem Server abgeschaltet → privater Hinweis
      stats.onCommand(i);
      return await cmd.execute(i, client);
    }
    if ((i.isButton() || i.isModalSubmit()) && GUILD_COMPONENTS.has(i.customId.split(':')[0]) && !i.inCachedGuild()) {
      return await i.reply({ content: noGuild(i), flags: MessageFlags.Ephemeral });
    }
    if ((i.isButton() || i.isModalSubmit()) && await modules.denyIfDisabled(i)) return;   // auch Knöpfe alter Nachrichten
    if ((i.isButton() || i.isModalSubmit() || i.isAnySelectMenu()) && await features.handleComponent(i)) return;   // Erweiterungen aus src/features
    if (i.isButton()) {
      const [kind, arg] = i.customId.split(':');
      if (kind === 'role') return await roles.onRoleButton(i, arg);
      if (kind === 'verify') return await roles.onVerifyButton(i, arg);
      if (kind === 'vcap') return await roles.onCaptchaButton(i, arg);
      if (kind === 'gw') return await giveaways.onButton(i);
      if (kind === 'lfg') return await lfg.onButton(i);
      if (kind === 'sug') return await suggestions.onButton(i);
      if (kind === 'ticket') {
        if (arg === 'open') return await tickets.open(i);
        if (arg === 'claim') return await tickets.claim(i);
        if (arg === 'closeyes') return await tickets.close(i);
        return await tickets.askClose(i);
      }
    }
    if (i.isModalSubmit()) {
      const [kind, ...rest] = i.customId.split(':');
      if (kind === 'announce') return await client.commands.get('announce').modal(i, rest.join(':'));
      if (kind === 'vcapm') return await roles.onCaptchaModal(i, rest[0]);
      if (kind === 'ticket' && rest[0] === 'form') return await tickets.onForm(i);
    }
  } catch (err) {
    // Nutzer sehen nur eine Fehlernummer, nie den internen Fehlertext; die Nummer steht mit dem Fehler im Protokoll
    const errorId = require('crypto').randomBytes(4).toString('hex').toUpperCase();
    logErr(`[interaction ${cleanLog(i.customId ?? i.commandName, 100)}] Fehler-ID ${errorId}`, err);
    const text = i18n.t(i18n.userLang(i), 'core.errorId', { id: errorId });
    const payload = { content: text.slice(0, 1900), embeds: [], flags: MessageFlags.Ephemeral };
    if (i.deferred || i.replied) await i.followUp(payload).catch(() => {});
    else if (i.isRepliable()) await i.reply(payload).catch(() => {});
  }
});

client.on(Events.GuildCreate, (g) => {
  console.log(`➕ Neuer Server: ${cleanLog(g.name)} (${g.id})`);
  store.markJoined(g.id);
  // Neuer Server: Sprache aus der Server-Sprache in Discord (Community-Einstellung „Primäre Sprache“), sonst Englisch
  const cfg = store.guild(g.id);
  if (!cfg.general.languageSetAt) {
    cfg.general.language = i18n.fromLocale(g.preferredLocale) ?? i18n.DEFAULT_LANG;
    Object.assign(cfg.general, require('./lib/guildprefs').defaultsFromLocale(g.preferredLocale));   // Region + Zeitzone
    cfg.general.languageSetAt = Date.now();
    store.save();
  }
  store.addEvent(g.id, { kind: 'dashboard', title: i18n.t(cfg.general.language, 'core.addedEvent'), user: null, moderator: null, reason: null, fields: [] });
  stats.snapshot(client);
  ownernotify.notify(client, 'join', g);
  onboarding.welcome(g, client).catch((err) => logErr('[onboarding]', err));   // einmalige Begrüßung in der Server-Sprache
  topgg.schedule(client);
});
client.on(Events.GuildDelete, (g) => {
  if (g.available === false) return;   // nur Discord-Ausfall, der Bot ist nicht wirklich entfernt
  console.log(`➖ Server verlassen: ${cleanLog(g.name ?? g.id)} – Daten werden in ${store.LEFT_KEEP_DAYS} Tagen gelöscht`);
  store.markLeft(g.id);
  ownernotify.notify(client, 'leave', g);
  topgg.schedule(client);
});
client.on(Events.Error, (err) => logErr('[client]', err));
process.on('unhandledRejection', (err) => logErr('[unhandledRejection]', err));

// systemd beendet den Dienst mit SIGTERM: zuerst die noch nicht geschriebenen Änderungen sichern, dann aufräumen.
let stopping = false;
function flush() {
  try { store.saveNow(); } catch (err) { console.error('[store] Speichern beim Beenden fehlgeschlagen:', errInfo(err)); }
}
function shutdown() {
  if (stopping) return;
  stopping = true;
  console.log('Beende …');
  flush();                                   // sofort – falls danach etwas hängt oder scheitert
  try { dashboard.stop(); } catch { /* egal */ }
  const exit = () => { flush(); process.exit(0); };
  setTimeout(exit, 5000).unref();            // falls das Trennen der Verbindung hängt
  Promise.resolve().then(() => client.destroy()).catch(() => {}).finally(exit);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

client.login(token).catch((err) => {
  if (err.code === 'TokenInvalid') console.error('❌ Der Bot-Token ist ungültig. Im Developer Portal unter „Bot → Reset Token“ neu erzeugen und in .env eintragen.');
  else if (/disallowed intents/i.test(err.message)) console.error('❌ Im Developer Portal unter „Bot“ die Schalter „Server Members Intent“ und „Message Content Intent“ aktivieren.');
  else console.error('❌ Login fehlgeschlagen:', err.message);
  process.exit(1);
});
