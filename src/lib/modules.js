// Modul-Schalter: welcher Slash-Befehl / welcher Knopf gehört zu welchem abschaltbaren Modul (guildprefs.MODULES).
// index.js fragt vor jedem Befehl, Knopf und Formular `denyIfDisabled(i)`; ist das Modul auf dem Server aus, kommt
// eine private Antwort mit Hinweis statt der Ausführung. Hintergrundarbeit prüft jedes Modul selbst (guildprefs.enabled).
//
// Grundsätze der Zuordnung:
//  - null = immer verfügbar (Hilfe/Info, Sprache, Feedback, allgemeine Einrichtung, persönliche Funktionen wie
//    Erinnerung und Wunschliste, Ankündigung/Say).
//  - Einstellungs-Befehle eines Moduls (SETTINGS) bleiben auch abgeschaltet nutzbar – Admins sollen vorab einrichten
//    und z. B. einen Lockdown jederzeit aufheben können. Sie gehören trotzdem zum Modul (für Anzeige/Doku).
//  - Alles, was Mitglieder benutzen oder was öffentlich postet, wird gesperrt.
const { MessageFlags } = require('discord.js');
const guildprefs = require('./guildprefs');
const i18n = require('./i18n');

const { MODULES } = guildprefs;

/** Befehl (englischer Grundname) → Modul, das ihn sperrt; null = immer verfügbar. */
const COMMANDS = {
  // immer verfügbar
  help: null, ping: null, avatar: null, userinfo: null, serverinfo: null, language: null, feedback: null,
  setup: null, announce: null, say: null, remind: null, wishlist: null,
  // Deals (Abfragen)
  free: 'deals', epic: 'deals', deals: 'deals', 'steam-sales': 'deals', price: 'deals',
  // Moderation
  ban: 'moderation', softban: 'moderation', unban: 'moderation', kick: 'moderation', timeout: 'moderation',
  untimeout: 'moderation', warn: 'moderation', warnings: 'moderation', 'remove-warning': 'moderation', clear: 'moderation',
  'purge-user': 'moderation', slowmode: 'moderation', lock: 'moderation', unlock: 'moderation', nick: 'moderation',
  // Level
  rank: 'leveling', leaderboard: 'leveling',
  // Rollen (Panels, Verifizierung)
  'role-panel': 'roles', verification: 'roles',
  // Tickets, Gewinnspiele
  ticket: 'tickets', giveaway: 'giveaways',
  // Community
  lfg: 'community', suggest: 'community',
  // Auto-Antworten / Tags
  tag: 'autoresponder',
};

/** Einstellungs-Befehle: gehören zum Modul, bleiben aber auch abgeschaltet nutzbar. */
const SETTINGS = {
  dealfeed: 'deals', honeypot: 'protection', automod: 'protection', lockdown: 'protection', socials: 'socials',
};

/** Präfix der customId (Teil vor dem ersten „:“) → Modul; null = immer. */
const COMPONENTS = {
  role: 'roles', verify: 'roles', vcap: 'roles', vcapm: 'roles',
  gw: 'giveaways', ticket: 'tickets', lfg: 'community', sug: 'community',
  announce: null,
};

// Erweiterungen (src/features/*.js) melden ihre Befehle und Knopf-Präfixe selbst an.
{
  const m = require('../features').mappings();
  Object.assign(COMMANDS, m.commands);
  Object.assign(SETTINGS, m.settings);
  Object.assign(COMPONENTS, m.components);
}

/** Modul, das diesen Befehl sperrt (null = nie gesperrt). */
function commandModule(name) {
  return Object.hasOwn(COMMANDS, name) ? COMMANDS[name] : null;
}
/** Modul, zu dem der Befehl gehört – auch Einstellungs-Befehle (nur Anzeige). */
function commandOwner(name) {
  if (Object.hasOwn(SETTINGS, name)) return SETTINGS[name];
  return commandModule(name);
}
function componentModule(customId) {
  const kind = String(customId ?? '').split(':')[0];
  return Object.hasOwn(COMPONENTS, kind) ? COMPONENTS[kind] : null;
}

/** Modul, das diese Interaktion sperrt (ohne Rücksicht auf den Server). */
function moduleFor(i) {
  if (i.isChatInputCommand?.() || i.isAutocomplete?.()) return commandModule(i.commandName);
  if (i.isButton?.() || i.isModalSubmit?.()) return componentModule(i.customId);
  return null;
}

/** Abgeschaltetes Modul dieser Interaktion auf ihrem Server, sonst null. Ohne Server (DM, nur Befehle autorisiert) nie gesperrt. */
function blocked(i) {
  if (!i.guild) return null;
  const mod = moduleFor(i);
  return mod && !guildprefs.enabled(i.guild, mod) ? mod : null;
}

function label(mod, lang) { return i18n.t(lang, `modules.labels.${mod}`); }

function dashboardUrl() {
  const u = process.env.DASHBOARD_URL?.trim();
  return u && /^https?:\/\/[^\s]+$/i.test(u) ? u.replace(/\/+$/, '') : null;
}

/** Hinweistext „Funktion abgeschaltet“ in der Sprache des Nutzers. */
function disabledText(mod, lang) {
  const t = i18n.T(lang);
  const url = dashboardUrl();
  return `${t('modules.disabled', { module: label(mod, lang) })}\n${url ? t('modules.hintUrl', { url }) : t('modules.hint')}`;
}

/**
 * Vor dem Ausführen aufrufen. Ist das Modul abgeschaltet, antwortet sie privat (Autocomplete: leere Liste) und gibt true zurück.
 */
async function denyIfDisabled(i) {
  const mod = blocked(i);
  if (!mod) return false;
  if (i.isAutocomplete?.()) { await i.respond([]).catch(() => {}); return true; }
  const { embed, COLORS } = require('./util');
  await i.reply({ embeds: [embed(COLORS.warn).setDescription(disabledText(mod, i18n.userLang(i)))], flags: MessageFlags.Ephemeral });
  return true;
}

/** Liste für Dashboard/Hilfe: [{ key, label, description, commands, settings, enabled? }] in `lang`. */
function list(lang = i18n.DEFAULT_LANG, guildOrId = null) {
  return MODULES.map((key) => ({
    key,
    label: label(key, lang),
    description: i18n.t(lang, `modules.desc.${key}`),
    commands: Object.keys(COMMANDS).filter((c) => COMMANDS[c] === key),
    settings: Object.keys(SETTINGS).filter((c) => SETTINGS[c] === key),
    ...(guildOrId ? { enabled: guildprefs.enabled(guildOrId, key) } : {}),
  }));
}

module.exports = {
  MODULES, COMMANDS, SETTINGS, COMPONENTS, commandModule, commandOwner, componentModule, moduleFor, blocked, label, list,
  disabledText, denyIfDisabled, dashboardUrl,
};
