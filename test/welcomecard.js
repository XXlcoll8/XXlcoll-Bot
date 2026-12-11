// Begrüßungskarte als Bild (lib/welcomecard.js + modules/welcome.js + Dashboard-Vorschau) – node test/welcomecard.js
// Läuft ohne Netz: Avatar und Hintergründe kommen aus einem Ersatz-Abruf (welcomecard._setFetcher).
const assert = require('assert/strict');
const fs = require('fs');
const path = require('path');
const os = require('os');

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'xxlcoll-bot-welcomecard-'));
// Bestandsserver mit der alten Embed-Karte (vor dem Upgrade 'card-image') – muss Embed behalten
const OLD_GID = '111111111111111111';
fs.writeFileSync(path.join(process.env.DATA_DIR, 'db.json'), JSON.stringify({ guilds: {
  [OLD_GID]: { welcome: { channelId: null, card: { enabled: true, title: null, imageUrl: null } }, upgrades: ['deals-more', 'i18n', 'prefs'] },
} }));

let passed = 0, failed = 0;
function test(name, fn) {
  try { fn(); passed++; console.log('  ✓', name); } catch (err) { failed++; console.log('  ✗', name, '\n    ', err.message.split('\n').slice(0, 25).join('\n     ')); }
}
async function atest(name, fn) {
  try { await fn(); passed++; console.log('  ✓', name); } catch (err) { failed++; console.log('  ✗', name, '\n    ', String(err?.stack ?? err).split('\n').slice(0, 25).join('\n     ')); }
}

const { PermissionsBitField, PermissionFlagsBits: F, Collection, ChannelType } = require('discord.js');
const { createCanvas, loadImage } = require('@napi-rs/canvas');
const store = require('../src/lib/store');
const welcomecard = require('../src/lib/welcomecard');
const welcome = require('../src/modules/welcome');
const antiraid = require('../src/modules/antiraid');
const schema = require('../src/dashboard/schema');
store.load();

// ---------- Testbilder ----------
function png(w, h, paint) {
  const c = createCanvas(w, h);
  paint(c.getContext('2d'));
  return c.toBuffer('image/png');
}
const AVATAR = png(64, 64, (x) => { x.fillStyle = '#3b82f6'; x.fillRect(0, 0, 64, 64); x.fillStyle = '#fff'; x.fillRect(20, 20, 24, 24); });
const WHITE_BG = png(1600, 700, (x) => { x.fillStyle = '#ffffff'; x.fillRect(0, 0, 1600, 700); });
/** PNG-Kopf mit riesigen Maßen (Dekomprimierungsbombe) – darf nie dekodiert werden. */
function bombHeader(w, h) {
  const b = Buffer.alloc(64);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(b, 0);
  b.writeUInt32BE(13, 8); b.write('IHDR', 12, 'ascii'); b.writeUInt32BE(w, 16); b.writeUInt32BE(h, 20);
  return b;
}
const fetched = [];
function mockFetch() {
  welcomecard._setFetcher(async (url) => {
    fetched.push(url);
    if (url.includes('avatar')) return { buffer: AVATAR, type: 'image/png' };
    if (url.includes('white')) return { buffer: WHITE_BG, type: 'image/png' };
    if (url.includes('bomb')) return { buffer: bombHeader(30000, 30000), type: 'image/png' };
    if (url.includes('text')) return { buffer: Buffer.from('<html>nope</html>'), type: 'image/png' };
    throw new Error('nicht erreichbar');
  });
}
mockFetch();

// Hinweis: Anhänge nie über assert.equal/deepEqual vergleichen – bei einem Fehlschlag erzeugt assert einen Diff der
// ganzen PNG-Puffer und belegt dabei viele GB Speicher. Stattdessen assert.ok(!x.files).
const isPng = (b) => Buffer.isBuffer(b) && b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
async function pixel(buf, x, y) {
  const img = await loadImage(buf);
  const c = createCanvas(img.width, img.height);
  const ctx = c.getContext('2d');
  ctx.drawImage(img, 0, 0);
  return [...ctx.getImageData(x, y, 1, 1).data];
}
const user = (o = {}) => ({ displayName: 'Nova', username: 'nova', avatarUrl: 'https://cdn.discordapp.com/avatars/1/avatar.png', ...o });
const guildData = (o = {}) => ({ name: 'Testserver', memberCount: 1234, bannerUrl: 'https://cdn.discordapp.com/banners/1/white.png', color: null, ...o });

// ---------- Discord-Attrappen ----------
let seq = 0;
const snowflake = () => String(300000000000000000n + BigInt(++seq));
const ALL = new PermissionsBitField(Object.values(F));
function fakeGuild(o = {}) {
  const id = snowflake();
  const guild = { id, name: o.name ?? 'Testserver', memberCount: 42, ownerId: snowflake(),
    roles: { cache: new Collection(), everyone: { id } }, channels: { cache: new Collection() }, members: { cache: new Collection() },
    bannerURL: () => o.banner ?? null, iconURL: () => null };
  guild.members.me = { id: snowflake(), guild, isCommunicationDisabled: () => false, roles: { highest: { position: 100 } } };
  store.guild(id).general.language = o.lang ?? 'en';
  return guild;
}
function fakeChannel(guild, perms = ALL) {
  const ch = { id: snowflake(), name: 'welcome', type: ChannelType.GuildText, guild, guildId: guild.id, sent: [],
    isTextBased: () => true, isThread: () => false, permissionsFor: () => perms,
    send: async (p) => { ch.sent.push(p); return { id: snowflake() }; } };
  guild.channels.cache.set(ch.id, ch);
  return ch;
}
function fakeMember(guild, o = {}) {
  const id = snowflake();
  const m = { id, guild, displayName: o.displayName ?? 'Neuling', roles: { cache: new Map(), add: async () => {} }, joinedAt: new Date(0),
    displayAvatarURL: () => 'https://cdn.discordapp.com/avatars/1/avatar.png' };
  m.user = { id, bot: false, username: 'neuling', globalName: null, createdTimestamp: 0, createdAt: new Date(0), displayAvatarURL: () => 'https://cdn.discordapp.com/avatars/1/avatar.png' };
  guild.members.cache.set(id, m);
  return m;
}
const json = (e) => e.toJSON?.() ?? e.data;
/** Server mit Begrüßungskanal und Bild-Karte. */
function imageGuild(card = {}, o = {}) {
  const g = fakeGuild(o);
  const ch = fakeChannel(g);
  const w = store.guild(g.id).welcome;
  w.channelId = ch.id;
  w.leaveChannelId = ch.id;
  Object.assign(w.card, { enabled: true, mode: 'image', theme: 'aurora' }, card);
  return { g, ch, w };
}

(async () => {
  console.log('Zeichnen');
  for (const theme of welcomecard.THEMES) {
    for (const lang of ['en', 'de']) {
      await atest(`Thema ${theme} (${lang}): PNG 1100 × 400, unter 1 MB`, async () => {
        const buf = await welcomecard.render({ user: user(), guild: guildData(), style: { theme }, lang });
        assert.ok(isPng(buf), 'PNG-Signatur');
        assert.ok(buf.length < 1024 * 1024, `zu groß: ${buf.length}`);
        assert.equal(buf.readUInt32BE(16), 1100);
        assert.equal(buf.readUInt32BE(20), 400);
      });
    }
  }

  await atest('Mit Hintergrundbild (Banner und eigene Adresse) in allen Themen', async () => {
    for (const theme of welcomecard.THEMES) {
      for (const background of ['banner', 'https://img.example.org/white.png']) {
        const buf = await welcomecard.render({ user: user(), guild: guildData(), style: { theme, background, overlay: 40 }, lang: 'de', strict: true });
        assert.ok(isPng(buf) && buf.length < 1024 * 1024);
      }
    }
  });

  await atest('Lange, Unicode-, Emoji-, Zalgo- und Steuerzeichen-Namen werfen nicht', async () => {
    const names = [
      'A'.repeat(300), 'Привет Мир 🎮🔥', '山田太郎', '𝓕𝓪𝓷𝓬𝔂 𝕹𝖆𝖒𝖊', 'Z̷̧̛̪̖͎̈́̓a̸̡̛͙l̷̨̛g̶o̴', '‮evil‬ name\u0000\n\t', '👨‍👩‍👧‍👦🏳️‍🌈', '', '   ',
      'مرحبا بالعالم', '​​​',
    ];
    for (const displayName of names) {
      for (const theme of welcomecard.THEMES) {
        const buf = await welcomecard.render({ user: user({ displayName, username: 'fallback.user' }), guild: guildData({ name: displayName || 'X' }), style: { theme, headline: displayName, subtitle: `{name} ${displayName}` }, lang: 'en' });
        assert.ok(isPng(buf));
      }
    }
  });

  test('Namenswahl: nicht darstellbare Schrift → Nutzername, NFKC, Steuerzeichen raus', () => {
    assert.equal(welcomecard.pickName(['山田太郎', 'yamada.t'], 'New member'), 'yamada.t');
    assert.equal(welcomecard.pickName(['𝓕𝓪𝓷𝓬𝔂'], 'x'), 'Fancy');
    assert.equal(welcomecard.pickName(['‮abc‬'], 'x'), 'abc');
    assert.equal(welcomecard.pickName(['', null], 'New member'), 'New member');
    assert.equal(welcomecard.cleanText('a\u0000b\nc  d'), 'abc d');
    assert.ok([...welcomecard.cleanText('Z' + '́'.repeat(50))].length <= 3, 'Zalgo begrenzt');
  });

  await atest('Akzentfarbe wird verwendet (Linie oben im Thema minimal)', async () => {
    const red = await pixel(await welcomecard.render({ user: user(), guild: guildData(), style: { theme: 'minimal', accent: 0xff0000 } }), 550, 2);
    const blue = await pixel(await welcomecard.render({ user: user(), guild: guildData(), style: { theme: 'minimal', accent: 0x0000ff } }), 550, 2);
    assert.ok(red[0] > 200 && red[2] < 60, `rot erwartet: ${red}`);
    assert.ok(blue[2] > 200 && blue[0] < 60, `blau erwartet: ${blue}`);
    // ohne eigene Akzentfarbe: Server-Farbe
    const green = await pixel(await welcomecard.render({ user: user(), guild: guildData({ color: 0x00ff00 }), style: { theme: 'minimal' } }), 550, 2);
    assert.ok(green[1] > 200 && green[0] < 60, `grün erwartet: ${green}`);
  });

  await atest('Abdunkelung (overlay) macht helle Hintergründe dunkler', async () => {
    const style = (overlay) => ({ theme: 'aurora', background: 'https://img.example.org/white.png', overlay });
    const light = await pixel(await welcomecard.render({ user: user(), guild: guildData(), style: style(0) }), 1050, 60);
    const dark = await pixel(await welcomecard.render({ user: user(), guild: guildData(), style: style(80) }), 1050, 60);
    const lum = (p) => p[0] + p[1] + p[2];
    assert.ok(lum(dark) < lum(light) - 150, `overlay ohne Wirkung: ${light} vs. ${dark}`);
  });

  console.log('Fremde Bilder');
  test('Einstellung background: nur https, „banner“, null', () => {
    assert.equal(welcomecard.cleanBackground(null), null);
    assert.equal(welcomecard.cleanBackground('-'), null);
    assert.equal(welcomecard.cleanBackground('banner'), 'banner');
    assert.equal(welcomecard.cleanBackground('https://example.org/a.png'), 'https://example.org/a.png');
    assert.equal(welcomecard.cleanBackground('http://example.org/a.png'), undefined);
    assert.equal(welcomecard.cleanBackground('javascript:alert(1)'), undefined);
    assert.equal(welcomecard.cleanBackground('https://u:p@example.org/a.png'), undefined);
    assert.equal(welcomecard.cleanBackground(`https://example.org/${'a'.repeat(500)}`), undefined);
  });

  await atest('Hintergrund: http und interne Adressen werden abgelehnt (echter Abruf über net.getBuffer)', async () => {
    welcomecard._setFetcher(null);   // Standard-Abruf: net.getBuffer mit Sperrliste
    await assert.rejects(welcomecard._loadBackground('http://example.org/a.png'));
    for (const url of ['https://127.0.0.1/a.png', 'https://192.168.178.1/a.png', 'https://10.0.0.5/a.png', 'https://[::1]/a.png', 'https://[::ffff:c0a8:b201]/a.png', 'https://localhost/a.png', 'https://169.254.169.254/latest']) {
      await assert.rejects(welcomecard._loadBackground(url), undefined, url);
    }
    // ohne strict: Karte wird trotzdem gezeichnet (Thema statt Bild); mit strict (Vorschau): Fehler
    const buf = await welcomecard.render({ user: user({ avatarUrl: null }), guild: guildData(), style: { theme: 'neon', background: 'https://192.168.0.1/x.png' } });
    assert.ok(isPng(buf));
    await assert.rejects(welcomecard.render({ user: user({ avatarUrl: null }), guild: guildData(), style: { background: 'https://10.1.2.3/x.png' }, strict: true }), /Hintergrund/);
    mockFetch();
  });

  await atest('Riesige Bildmaße und Nicht-Bilder werden nicht dekodiert', async () => {
    assert.deepEqual(welcomecard.sniffImage(bombHeader(30000, 30000)), { type: 'png', w: 30000, h: 30000 });
    await assert.rejects(welcomecard._decodeImage(bombHeader(30000, 30000)), /zu groß/);
    await assert.rejects(welcomecard._decodeImage(Buffer.from('GIF89a' + 'x'.repeat(40))), /zu groß|Bildformat/);
    await assert.rejects(welcomecard._loadBackground('https://img.example.org/bomb.png'));
    await assert.rejects(welcomecard._loadBackground('https://img.example.org/text.png'));
    const buf = await welcomecard.render({ user: user({ avatarUrl: 'https://cdn.discordapp.com/avatars/1/bomb.png' }), guild: guildData(), style: { background: 'https://img.example.org/bomb.png' } });
    assert.ok(isPng(buf), 'Platzhalter-Avatar + Thema');
    assert.equal(welcomecard.sniffImage(AVATAR).w, 64);
  });

  test('net.getBuffer: 5 MB Obergrenze und Bild-Typ', () => {
    const net = require('../src/lib/socials/net');
    assert.equal(net.MAX_IMAGE_BYTES, 5 * 1024 * 1024);
    assert.equal(typeof net.getBuffer, 'function');
  });

  console.log('Begrüßung im Kanal');
  await atest('Bild-Karte: PNG als Anhang im Embed, Erwähnung außerhalb, allowedMentions nur das Mitglied', async () => {
    const { g, ch } = imageGuild({ theme: 'midnight' });
    const m = fakeMember(g);
    await welcome.onJoin(m);
    const p = ch.sent[0];
    assert.equal(p.content, `<@${m.id}>`);
    assert.deepEqual(p.allowedMentions, { users: [m.id] });
    assert.equal(p.files?.length, 1);
    assert.ok(isPng(p.files[0].attachment));
    assert.equal(json(p.embeds[0]).image.url, 'attachment://welcome.png');
    assert.ok(json(p.embeds[0]).description.includes(`<@${m.id}>`));
  });

  await atest('Zeichnen schlägt fehl → Begrüßung ohne Bild (nie verloren)', async () => {
    const { g, ch } = imageGuild();
    const orig = welcomecard.render;
    welcomecard.render = async () => { throw new Error('kaputt'); };
    const warn = console.warn; console.warn = () => {};
    try { await welcome.onJoin(fakeMember(g)); } finally { welcomecard.render = orig; console.warn = warn; }
    const p = ch.sent[0];
    assert.ok(p, 'nichts gesendet');
    assert.ok(!p.files, 'kein Anhang erwartet');
    assert.ok(json(p.embeds[0]).description);
    assert.equal(json(p.embeds[0]).image, undefined);
  });

  await atest('Raid-Welle oder Lockdown → nur Text, kein Bild', async () => {
    const a = imageGuild();
    antiraid._raidUntil.set(a.g.id, Date.now() + 60000);
    await welcome.onJoin(fakeMember(a.g));
    antiraid._raidUntil.delete(a.g.id);
    assert.equal(a.ch.sent.length, 1);
    assert.ok(!a.ch.sent[0].files, 'kein Anhang erwartet');
    const b = imageGuild();
    store.guild(b.g.id).lockdown.active = true;
    await welcome.onJoin(fakeMember(b.g));
    assert.ok(!b.ch.sent[0].files, 'kein Anhang erwartet');
  });

  await atest('Höchstens ein Bild pro Sekunde und Server', async () => {
    const { g, ch } = imageGuild();
    await welcome.onJoin(fakeMember(g));
    await welcome.onJoin(fakeMember(g));
    assert.equal(ch.sent.length, 2);
    assert.equal(ch.sent[0].files?.length, 1);
    assert.ok(!ch.sent[1].files, 'kein Anhang erwartet');
  });

  await atest('Ohne „Dateien anhängen“ → Begrüßung ohne Bild', async () => {
    const g = fakeGuild();
    // ohne Administrator – der schließt sonst „Dateien anhängen“ ein
    const ch = fakeChannel(g, new PermissionsBitField(Object.values(F).filter((x) => x !== F.AttachFiles && x !== F.Administrator)));
    const w = store.guild(g.id).welcome;
    w.channelId = ch.id;
    Object.assign(w.card, { enabled: true, mode: 'image' });
    await welcome.onJoin(fakeMember(g));
    assert.ok(!ch.sent[0].files, 'kein Anhang erwartet');
  });

  await atest('Modus embed bleibt die alte Karte (kein Bild-Anhang)', async () => {
    const { g, ch } = imageGuild({ mode: 'embed', imageUrl: 'https://example.org/x.png' });
    await welcome.onJoin(fakeMember(g));
    assert.ok(!ch.sent[0].files, 'kein Anhang erwartet');
    assert.equal(json(ch.sent[0].embeds[0]).image.url, 'https://example.org/x.png');
  });

  await atest('Abschied: Bild nur mit card.leave, sonst Text', async () => {
    const a = imageGuild({ leave: false });
    await welcome.onLeave(fakeMember(a.g));
    assert.ok(!a.ch.sent[0].files, 'kein Anhang erwartet');
    const b = imageGuild({ leave: true }, { lang: 'de' });
    await welcome.onLeave(fakeMember(b.g));
    assert.equal(b.ch.sent[0].files?.length, 1);
    assert.equal(json(b.ch.sent[0].embeds[0]).image.url, 'attachment://goodbye.png');
    assert.deepEqual(b.ch.sent[0].allowedMentions, { parse: [] });
  });

  await atest('Modul „welcome“ aus → keine Begrüßung', async () => {
    const { g, ch } = imageGuild();
    store.guild(g.id).general.disabled = ['welcome'];
    await welcome.onJoin(fakeMember(g));
    assert.equal(ch.sent.length, 0);
  });

  console.log('Einstellungen');
  test('Standardwerte und Umstellung alter Karten', () => {
    const fresh = store.guild(snowflake()).welcome.card;
    assert.equal(fresh.mode, 'image');
    assert.equal(fresh.theme, 'aurora');
    assert.equal(fresh.overlay, 40);
    assert.equal(fresh.leave, false);
    assert.equal(fresh.background, null);
    const old = store.guild(OLD_GID);
    assert.equal(old.welcome.card.mode, 'embed', 'aktive Alt-Karte bleibt Embed');
    assert.equal(old.welcome.card.enabled, true);
    assert.ok(old.upgrades.includes('card-image'));
  });

  test('Dashboard-Schema: Felder der Bild-Karte', () => {
    const rule = schema.SCHEMA.welcome.card;
    const ctx = { channels: new Map(), roles: new Set() };
    const ok = schema.check(rule, { mode: 'image', theme: 'neon', background: 'banner', accent: '#ff8800', headline: '', subtitle: 'Hi {name}', overlay: 55, leave: true }, ctx, 'en');
    assert.deepEqual(ok.value, { mode: 'image', theme: 'neon', background: 'banner', accent: 0xff8800, headline: null, subtitle: 'Hi {name}', overlay: 55, leave: true });
    assert.equal(schema.check(rule, { background: '' }, ctx).value.background, null);
    assert.equal(schema.check(rule, { background: 'https://example.org/a.png' }, ctx).value.background, 'https://example.org/a.png');
    for (const bad of [{ background: 'http://example.org/a.png' }, { background: 'ftp://x' }, { background: `https://e.org/${'a'.repeat(500)}` },
      { theme: 'sapphire' }, { mode: 'gif' }, { overlay: 81 }, { overlay: -1 }, { accent: 'red' }, { headline: 'x'.repeat(61) }, { subtitle: 'x'.repeat(121) }, { leave: 'yes' }]) {
      assert.ok(schema.check(rule, bad, ctx).error, JSON.stringify(bad).slice(0, 60));
    }
  });

  await atest('Dashboard-Vorschau: zeichnet ungespeicherte Werte, prüft sie, liefert data-URL', async () => {
    const dash = require('../src/dashboard/server');
    const r = dash._routes.find((x) => x.method === 'POST' && x.re.test('/api/guilds/123456789012345678/welcome/preview'));
    assert.ok(r, 'Route fehlt');
    assert.equal(r.access, 'welcome');
    assert.equal(typeof r.before, 'function', 'Bremse fehlt');
    const g = fakeGuild();
    const member = fakeMember(g);
    const before = { ...store.guild(g.id).welcome.card };
    const out = await r.handler({ guild: g, member, lang: 'en', body: { card: { theme: 'neon', overlay: 70 } }, p: { id: 'user:1' } });
    assert.match(out.image, /^data:image\/png;base64,/);
    assert.ok(isPng(Buffer.from(out.image.split(',')[1], 'base64')));
    assert.deepEqual(store.guild(g.id).welcome.card, before, 'Vorschau darf nichts speichern');
    await assert.rejects(r.handler({ guild: g, member, lang: 'en', body: { card: { background: 'http://x.org/a.png' } }, p: { id: 'user:1' } }), (e) => e.status === 422);
    await assert.rejects(r.handler({ guild: g, member, lang: 'en', body: { card: { theme: '__proto__' } }, p: { id: 'user:1' } }), (e) => e.status === 422);
    const warn = console.warn; console.warn = () => {};
    try {
      await assert.rejects(r.handler({ guild: g, member, lang: 'de', body: { card: { background: 'https://img.example.org/bomb.png' } }, p: { id: 'user:1' } }), (e) => e.status === 422);
    } finally { console.warn = warn; }
    // Bremse: 20 je Minute und Anmeldung
    const ctx = { p: { id: 'user:rate-test' }, guild: g };
    for (let k = 0; k < 20; k++) r.before(ctx);
    assert.throws(() => r.before(ctx), (e) => e.status === 429);
  });

  fs.rmSync(process.env.DATA_DIR, { recursive: true, force: true });
  console.log(`\n${passed} bestanden, ${failed} fehlgeschlagen`);
  process.exit(failed ? 1 : 0);
})();
