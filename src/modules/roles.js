// Selbst-Rollen (Button-Panel) und Verifizierung.
// Die Rollen-ID steckt im Button (role:<id> / verify:<id>). Sie wird nie ungeprüft übernommen: Eine custom_id lässt sich
// fälschen, deshalb entscheidet bei jedem Klick rolepolicy.grantable() – und bei der Verifizierung zusätzlich die
// gespeicherte Rolle (verify.roleId).
const crypto = require('crypto');
const { MessageFlags, ActionRowBuilder, ButtonBuilder, ButtonStyle, ModalBuilder, TextInputBuilder, TextInputStyle } = require('discord.js');
const store = require('../lib/store');
const i18n = require('../lib/i18n');
const guildprefs = require('../lib/guildprefs');
const { modlog } = require('../lib/log');
const { grantable } = require('../lib/rolepolicy');

/** Modul „roles“ abgeschaltet → private Antwort, keine Rollenvergabe über alte Panels. */
function moduleOff(interaction) {
  if (guildprefs.enabled(interaction.guild, 'roles')) return null;
  return interaction.reply({ content: i18n.t(i18n.userLang(interaction), 'roles.moduleOff'), flags: MessageFlags.Ephemeral });
}

// Antworten sind privat (userLang); Audit-Log-Gründe und Mod-Log in der Server-Sprache.
async function onRoleButton(interaction, roleId) {
  const off = moduleOff(interaction);
  if (off) return off;
  const tt = i18n.T(i18n.userLang(interaction));
  const onPanel = interaction.message?.components?.some((row) => row.components?.some((c) => c.customId === interaction.customId));
  if (!onPanel) return interaction.reply({ content: tt('roles.notOnPanel'), flags: MessageFlags.Ephemeral });
  const role = interaction.guild.roles.cache.get(roleId);
  if (!role) return interaction.reply({ content: tt('roles.roleGone'), flags: MessageFlags.Ephemeral });
  if (!grantable(role)) {
    return interaction.reply({ content: tt('roles.cantGrant'), flags: MessageFlags.Ephemeral });
  }
  const member = interaction.member;
  const reason = i18n.t(i18n.guildLang(interaction.guild), 'roles.selfRoleReason');
  if (member.roles.cache.has(roleId)) {
    await member.roles.remove(role, reason);
    return interaction.reply({ content: tt('roles.removed', { role: role.name }), flags: MessageFlags.Ephemeral });
  }
  await member.roles.add(role, reason);
  return interaction.reply({ content: tt('roles.added', { role: role.name }), flags: MessageFlags.Ephemeral });
}

async function onVerifyButton(interaction, roleId) {
  const off = moduleOff(interaction);
  if (off) return off;
  // Nur die eingerichtete Verifizierungsrolle – nicht irgendeine Rolle, deren ID im Button steht.
  const stored = store.guild(interaction.guild.id).verify.roleId;
  const role = stored && stored === roleId ? interaction.guild.roles.cache.get(roleId) : null;
  const tt = i18n.T(i18n.userLang(interaction));
  if (!grantable(role)) return interaction.reply({ content: tt('roles.verifyBroken'), flags: MessageFlags.Ephemeral });
  if (interaction.member.roles.cache.has(roleId)) return interaction.reply({ content: tt('roles.alreadyVerified'), flags: MessageFlags.Ephemeral });
  if (store.guild(interaction.guild.id).verify.captcha) return showCaptcha(interaction, roleId);
  return grantVerified(interaction, role);
}

async function grantVerified(interaction, role) {
  const pub = i18n.T(i18n.guildLang(interaction.guild));
  await interaction.member.roles.add(role, pub('roles.verifiedReason'));
  await modlog(interaction.guild, { title: pub('roles.verifiedLog'), color: 0x22c55e, user: interaction.user });
  return interaction.reply({ content: i18n.t(i18n.userLang(interaction), 'roles.verified'), flags: MessageFlags.Ephemeral });
}

// ---------- Captcha ----------
// Ohne Bild-Bibliothek: Code als Text in einer nur für das Mitglied sichtbaren Nachricht, Eingabe per Formular.
// Hält einfache Bots auf, die nur Knöpfe drücken. 3 Versuche je Code, danach 2 Minuten Pause.
const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';   // ohne 0/O, 1/I
const CAPTCHA_TTL = 5 * 60000;
const captchas = new Map();   // `${guildId}:${userId}` → { code, tries, at, lockedUntil }

function newCode() {
  return Array.from({ length: 5 }, () => CODE_CHARS[crypto.randomInt(CODE_CHARS.length)]).join('');
}
function prune(now = Date.now()) {
  if (captchas.size < 2000) return;
  for (const [k, v] of captchas) if (now - v.at > CAPTCHA_TTL && (v.lockedUntil ?? 0) < now) captchas.delete(k);
}

async function showCaptcha(interaction, roleId) {
  const tt = i18n.T(i18n.userLang(interaction));
  const key = `${interaction.guild.id}:${interaction.user.id}`;
  const now = Date.now();
  prune(now);
  const prev = captchas.get(key);
  if (prev?.lockedUntil > now) return interaction.reply({ content: tt('roles.captcha.lockedWait', { count: Math.ceil((prev.lockedUntil - now) / 1000) }), flags: MessageFlags.Ephemeral });
  const code = newCode();
  captchas.set(key, { code, tries: 0, at: now, lockedUntil: 0 });
  return interaction.reply({
    content: `${tt('roles.captcha.intro')}\n# ${code.split('').join(' ')}\n-# ${tt('roles.captcha.hint')}`,
    components: [new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId(`vcap:${roleId}`).setStyle(ButtonStyle.Primary).setLabel(tt('roles.captcha.enterButton')))],
    flags: MessageFlags.Ephemeral,
  });
}

async function onCaptchaButton(interaction, roleId) {
  const tt = i18n.T(i18n.userLang(interaction));
  const modal = new ModalBuilder().setCustomId(`vcapm:${roleId}`).setTitle(tt('roles.captcha.modalTitle'))
    .addComponents(new ActionRowBuilder().addComponents(
      new TextInputBuilder().setCustomId('code').setLabel(tt('roles.captcha.modalLabel')).setStyle(TextInputStyle.Short).setMinLength(5).setMaxLength(12).setRequired(true),
    ));
  return interaction.showModal(modal);
}

async function onCaptchaModal(interaction, roleId) {
  const off = moduleOff(interaction);
  if (off) return off;
  const tt = i18n.T(i18n.userLang(interaction));
  const say = (content) => interaction.reply({ content, flags: MessageFlags.Ephemeral });
  const stored = store.guild(interaction.guild.id).verify.roleId;
  const role = stored && stored === roleId ? interaction.guild.roles.cache.get(roleId) : null;
  if (!grantable(role)) return say(tt('roles.verifyBroken'));
  const key = `${interaction.guild.id}:${interaction.user.id}`;
  const c = captchas.get(key);
  const now = Date.now();
  if (!c || now - c.at > CAPTCHA_TTL) return say(tt('roles.captcha.expired'));
  if (c.lockedUntil > now) return say(tt('roles.captcha.locked'));
  const input = interaction.fields.getTextInputValue('code').toUpperCase().replace(/\s+/g, '');
  if (input !== c.code) {
    c.tries++;
    if (c.tries >= 3) { c.lockedUntil = now + 2 * 60000; return say(tt('roles.captcha.lockedNow')); }
    return say(tt('roles.captcha.wrong', { count: 3 - c.tries }));
  }
  captchas.delete(key);
  if (interaction.member.roles.cache.has(roleId)) return say(tt('roles.alreadyVerified'));
  return grantVerified(interaction, role);
}

module.exports = { onRoleButton, onVerifyButton, onCaptchaButton, onCaptchaModal, _captchas: captchas };
