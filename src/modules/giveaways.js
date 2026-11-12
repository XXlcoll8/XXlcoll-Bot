// Gewinnspiele (z. B. Spiele-Keys verlosen) mit Teilnahme-Button.
const crypto = require('crypto');
const { ActionRowBuilder, ButtonBuilder, ButtonStyle, MessageFlags } = require('discord.js');
const store = require('../lib/store');
const { embed, COLORS, ts } = require('../lib/util');

function buildEmbed(gw) {
  const e = embed(gw.ended ? 0x6b7280 : COLORS.brand)
    .setTitle(`🎉 ${gw.prize}`)
    .setDescription([
      gw.description || null,
      gw.ended
        ? (gw.winnerIds.length ? `**Gewinner:** ${gw.winnerIds.map((id) => `<@${id}>`).join(', ')}` : '**Keine gültigen Teilnehmer.**')
        : `Klicke auf **Teilnehmen**!\nEndet ${ts(gw.endsAt)} (${ts(gw.endsAt, 'f')})`,
      `Gewinner: **${gw.winners}** · Teilnehmer: **${gw.entrants.length}**`,
      `Veranstaltet von <@${gw.hostId}>`,
    ].filter(Boolean).join('\n\n'))
    .setFooter({ text: gw.ended ? 'Beendet' : 'Gewinnspiel läuft' })
    .setTimestamp(gw.endsAt);
  return e;
}

function buildRow(gw) {
  return new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId('gw:join').setStyle(ButtonStyle.Success).setEmoji('🎉')
      .setLabel(`Teilnehmen (${gw.entrants.length})`).setDisabled(gw.ended),
  );
}

async function start(channel, { prize, description, durationMs, winners, hostId }) {
  const gw = { guildId: channel.guild.id, channelId: channel.id, prize, description, winners, hostId, endsAt: Date.now() + durationMs, entrants: [], winnerIds: [], ended: false };
  const msg = await channel.send({ embeds: [buildEmbed(gw)], components: [buildRow(gw)] });
  store.giveaways[msg.id] = gw;
  store.save();
  return msg;
}

function draw(entrants, count) {
  const pool = [...entrants];
  const out = [];
  while (pool.length && out.length < count) out.push(pool.splice(crypto.randomInt(pool.length), 1)[0]);
  return out;
}

async function fetchMessage(client, messageId, gw) {
  const ch = await client.channels.fetch(gw.channelId).catch(() => null);
  return ch?.messages.fetch(messageId).catch(() => null);
}

async function end(client, messageId) {
  const gw = store.giveaways[messageId];
  if (!gw || gw.ended) return null;
  gw.ended = true;
  gw.endedAt = Date.now();
  gw.winnerIds = draw(gw.entrants, gw.winners);
  store.save();

  const msg = await fetchMessage(client, messageId, gw);
  if (msg) {
    await msg.edit({ embeds: [buildEmbed(gw)], components: [buildRow(gw)] }).catch(() => {});
    const text = gw.winnerIds.length
      ? `🎉 Glückwunsch ${gw.winnerIds.map((id) => `<@${id}>`).join(', ')}! Ihr habt **${gw.prize}** gewonnen. Meldet euch bei <@${gw.hostId}>.`
      : `Das Gewinnspiel **${gw.prize}** ist beendet – leider gab es keine Teilnehmer.`;
    await msg.reply({ content: text, allowedMentions: { users: gw.winnerIds } }).catch(() => {});
  }
  return gw;
}

async function reroll(client, messageId, count = 1) {
  const gw = store.giveaways[messageId];
  if (!gw || !gw.ended) return null;
  const pool = gw.entrants.filter((id) => !gw.winnerIds.includes(id));
  const fresh = draw(pool, count);
  gw.winnerIds.push(...fresh);
  store.save();
  const msg = await fetchMessage(client, messageId, gw);
  if (msg && fresh.length) {
    await msg.edit({ embeds: [buildEmbed(gw)] }).catch(() => {});
    await msg.reply({ content: `🔁 Neu ausgelost: ${fresh.map((id) => `<@${id}>`).join(', ')} gewinnt **${gw.prize}**!`, allowedMentions: { users: fresh } });
  }
  return fresh;
}

async function onButton(interaction) {
  const gw = store.giveaways[interaction.message.id];
  if (!gw || gw.ended) return interaction.reply({ content: 'Dieses Gewinnspiel ist beendet.', flags: MessageFlags.Ephemeral });
  const i = gw.entrants.indexOf(interaction.user.id);
  if (i === -1) gw.entrants.push(interaction.user.id); else gw.entrants.splice(i, 1);
  store.save();
  await interaction.update({ embeds: [buildEmbed(gw)], components: [buildRow(gw)] });
  await interaction.followUp({ content: i === -1 ? '🎉 Du nimmst teil – viel Glück!' : 'Du hast deine Teilnahme zurückgezogen.', flags: MessageFlags.Ephemeral });
}

function startTicker(client) {
  setInterval(async () => {
    const now = Date.now();
    for (const [id, gw] of Object.entries(store.giveaways)) {
      if (!gw.ended && gw.endsAt <= now) await end(client, id).catch((err) => console.error('[giveaway]', err));
      else if (gw.ended && now - (gw.endedAt ?? gw.endsAt) > 30 * 86400000) { delete store.giveaways[id]; store.save(); }
    }
  }, 15000);
}

module.exports = { start, end, reroll, onButton, startTicker };
