// Discords eigene AutoMod-Regeln aus der Einstellung nativeAutomod anlegen/aktualisieren (/automod-native, Dashboard).
// Der Bot fasst nur Regeln an, die er selbst angelegt hat (creatorId = Bot); ihre IDs stehen in nativeAutomod.ruleIds.
// Vorteil gegenüber dem eigenen Automod: Discord blockiert die Nachricht, bevor sie jemand sieht – auch wenn der Bot offline ist.
const {
  PermissionFlagsBits: F, AutoModerationRuleTriggerType: T, AutoModerationRuleEventType: E, AutoModerationActionType: A,
} = require('discord.js');
const store = require('../lib/store');
const i18n = require('../lib/i18n');
const { cleanLog, errInfo } = require('../lib/util');

// Discord-Grenzen (https://discord.com/developers/docs/resources/auto-moderation)
const LIMITS = {
  keywordRules: 6, keywords: 1000, keywordLength: 60, allow: 100, allowLength: 60, mentionMin: 1, mentionMax: 50, customMessage: 150,
};
const RULE_KEYS = ['keyword', 'invite', 'spam', 'mention'];
const SINGLETON = { spam: T.Spam, mention: T.MentionSpam };   // höchstens eine Regel je Server
// Rust-Regex (Discord), höchstens 260 Zeichen
const INVITE_REGEX = '(discord\\.gg|discord(app)?\\.com/invite|dsc\\.gg|discord\\.(io|me|li|link))/[a-zA-Z0-9-]{2,}';
const SNOWFLAKE = /^\d{15,22}$/;

const cleanList = (list) => (Array.isArray(list) ? list : []).map((w) => (typeof w === 'string' ? w.trim().toLowerCase() : w));

/** Einstellung prüfen. Fehlertext in `lang` oder null. */
function validate(cfg, lang = i18n.DEFAULT_LANG) {
  const t = i18n.T(lang);
  if (!cfg || typeof cfg !== 'object') return t('securityCore.native.err.invalid');
  for (const [field, max, maxLen] of [['keywords', LIMITS.keywords, LIMITS.keywordLength], ['allow', LIMITS.allow, LIMITS.allowLength]]) {
    const list = cfg[field] ?? [];
    if (!Array.isArray(list)) return t('securityCore.native.err.invalid');
    const name = t(`securityCore.native.field.${field}`);
    if (list.length > max) return t('securityCore.native.err.tooMany', { field: name, max });
    for (const w of list) {
      if (typeof w !== 'string' || !w.trim()) return t('securityCore.native.err.empty', { field: name });
      if (w.trim().length > maxLen) return t('securityCore.native.err.tooLong', { word: cleanLog(w, 70), max: maxLen });
      if (/^\**$/.test(w.trim())) return t('securityCore.native.err.wildcard', { word: cleanLog(w, 70) });
    }
  }
  if (cfg.mentionLimit != null && (!Number.isInteger(cfg.mentionLimit) || cfg.mentionLimit < 0 || cfg.mentionLimit > LIMITS.mentionMax)) {
    return t('securityCore.native.err.mention', { max: LIMITS.mentionMax });
  }
  if (cfg.alertChannelId != null && !SNOWFLAKE.test(String(cfg.alertChannelId))) return t('securityCore.native.err.invalid');
  return null;
}

/** Darf dieses Wort NEU auf die Liste? Fehlertext oder null. */
function keywordProblem(list, word, lang = i18n.DEFAULT_LANG) {
  return validate({ keywords: [...(list ?? []), word], allow: [] }, lang);
}

/**
 * Gewünschte Regeln als discord.js-Optionen (create/edit). Nicht gewünschte Regeln fehlen im Ergebnis.
 * @param {object} cfg nativeAutomod
 * @param {{ lang?: string, vanity?: string|null }} o
 */
function buildRules(cfg, { lang = i18n.DEFAULT_LANG, vanity = null } = {}) {
  if (!cfg?.enabled) return {};
  const t = i18n.T(lang);
  const alert = cfg.alertChannelId && SNOWFLAKE.test(String(cfg.alertChannelId)) ? [{ type: A.SendAlertMessage, metadata: { channel: String(cfg.alertChannelId) } }] : [];
  const block = [{ type: A.BlockMessage, metadata: { customMessage: t('securityCore.native.blocked').slice(0, LIMITS.customMessage) } }];
  const base = (key, triggerType, triggerMetadata) => ({
    name: t(`securityCore.native.rule.${key}`).slice(0, 100), eventType: E.MessageSend, triggerType, triggerMetadata, actions: [...block, ...alert], enabled: true,
  });
  const out = {};
  const keywords = [...new Set(cleanList(cfg.keywords).filter((w) => typeof w === 'string' && w))].slice(0, LIMITS.keywords);
  const allow = [...new Set(cleanList(cfg.allow).filter((w) => typeof w === 'string' && w))].slice(0, LIMITS.allow);
  if (keywords.length) out.keyword = base('keyword', T.Keyword, { keywordFilter: keywords, allowList: allow });
  if (cfg.blockInvites) {
    const own = vanity && /^[\w-]{2,32}$/.test(vanity) ? [`discord.gg/${vanity.toLowerCase()}`] : [];
    out.invite = base('invite', T.Keyword, { regexPatterns: [INVITE_REGEX], allowList: own });
  }
  if (cfg.blockSpam) out.spam = base('spam', T.Spam, {});
  if (Number.isInteger(cfg.mentionLimit) && cfg.mentionLimit >= LIMITS.mentionMin) {
    out.mention = base('mention', T.MentionSpam, { mentionTotalLimit: Math.min(cfg.mentionLimit, LIMITS.mentionMax), mentionRaidProtectionEnabled: true });
  }
  return out;
}

const botId = (guild) => guild.client?.user?.id ?? guild.members.me?.id;

/**
 * Regeln abgleichen: gewünschte anlegen/aktualisieren, nicht mehr gewünschte eigene Regeln löschen (für das Dashboard:
 * nach dem Speichern von nativeAutomod aufrufen). `lang` = Sprache der Fehlertexte.
 * @returns {Promise<{ok:boolean, error?:string, created:string[], updated:string[], deleted:string[], skipped:string[], errors:string[]}>}
 */
async function sync(guild, lang = i18n.guildLang(guild)) {
  const t = i18n.T(lang);
  const cfg = store.guild(guild.id).nativeAutomod;
  const res = { ok: false, created: [], updated: [], deleted: [], skipped: [], errors: [] };
  const problem = validate(cfg, lang);
  if (problem) return { ...res, error: problem };
  if (!guild.members.me?.permissions.has(F.ManageGuild)) return { ...res, error: t('securityCore.native.err.botManageGuild') };
  let existing;
  try { existing = await guild.autoModerationRules.fetch(); } catch (err) { return { ...res, error: t('securityCore.native.err.fetch', { error: cleanLog(err.message, 200) }) }; }
  const me = botId(guild);
  // Regelnamen und Blockier-Hinweis sieht der ganze Server → Server-Sprache; Fehlertexte in `lang` (Aufrufer).
  const gl = i18n.guildLang(guild);
  const wanted = buildRules(cfg, { lang: gl, vanity: guild.vanityURLCode ?? null });
  const ids = { ...(cfg.ruleIds ?? {}) };
  const reason = i18n.t(gl, 'securityCore.native.audit');
  const ours = (key) => {
    const id = Object.hasOwn(ids, key) ? ids[key] : null;
    const r = id ? existing.get(id) : null;
    return r && r.creatorId === me ? r : null;
  };
  // Belegte Wort-Regel-Plätze (fremde + eigene); wird beim Löschen eigener Regeln frei, beim Anlegen belegt.
  let keywordRules = [...existing.values()].filter((r) => r.triggerType === T.Keyword).length;

  for (const key of RULE_KEYS) {
    const spec = Object.hasOwn(wanted, key) ? wanted[key] : null;
    const cur = ours(key);
    try {
      if (!spec) {
        if (cur) { await cur.delete(reason); res.deleted.push(key); if (cur.triggerType === T.Keyword) keywordRules--; }
        delete ids[key];
        continue;
      }
      if (cur) {
        const { triggerType, ...edit } = spec;   // Typ lässt sich nicht ändern
        await cur.edit({ ...edit, reason });
        res.updated.push(key);
        continue;
      }
      if (spec.triggerType === T.Keyword) {
        if (keywordRules >= LIMITS.keywordRules) { res.skipped.push(key); delete ids[key]; continue; }
        keywordRules++;
      } else if ([...existing.values()].some((r) => r.triggerType === SINGLETON[key])) {
        res.skipped.push(key); delete ids[key]; continue;   // Server hat schon eine (fremde) Regel dieser Art
      }
      const r = await guild.autoModerationRules.create({ ...spec, reason });
      ids[key] = r.id;
      res.created.push(key);
    } catch (err) {
      res.errors.push(`${key}: ${cleanLog(err.message, 200)}`);
      console.warn(`[nativeautomod] ${cleanLog(guild.name)} ${key}: ${errInfo(err)}`);
    }
  }
  cfg.ruleIds = ids;
  store.save();
  return { ...res, ok: !res.errors.length };
}

/** Alle Regeln löschen, die der Bot angelegt hat, und die Einstellung abschalten. */
async function off(guild, lang = i18n.guildLang(guild)) {
  const t = i18n.T(lang);
  const cfg = store.guild(guild.id).nativeAutomod;
  const res = { ok: false, deleted: 0, errors: [] };
  cfg.enabled = false;
  store.save();
  if (!guild.members.me?.permissions.has(F.ManageGuild)) return { ...res, error: t('securityCore.native.err.botManageGuild') };
  let existing;
  try { existing = await guild.autoModerationRules.fetch(); } catch (err) { return { ...res, error: t('securityCore.native.err.fetch', { error: cleanLog(err.message, 200) }) }; }
  const me = botId(guild);
  for (const r of existing.values()) {
    if (r.creatorId !== me) continue;
    try { await r.delete(t('securityCore.native.audit')); res.deleted++; } catch (err) { res.errors.push(cleanLog(err.message, 200)); }
  }
  cfg.ruleIds = {};
  store.save();
  return { ...res, ok: !res.errors.length };
}

/** Zustand der eigenen Regeln: { key: { id, exists, enabled } } */
async function status(guild) {
  const cfg = store.guild(guild.id).nativeAutomod;
  const out = {};
  let existing = null;
  if (guild.members.me?.permissions.has(F.ManageGuild)) existing = await guild.autoModerationRules.fetch().catch(() => null);
  for (const key of RULE_KEYS) {
    const id = cfg.ruleIds?.[key] ?? null;
    const r = id && existing ? existing.get(id) : null;
    out[key] = { id, exists: existing ? Boolean(r) : null, enabled: r ? r.enabled : null };
  }
  return out;
}

module.exports = {
  name: 'nativeautomod',
  settings: { 'automod-native': 'protection' },
  sync, off, status, validate, keywordProblem, buildRules, LIMITS, RULE_KEYS, INVITE_REGEX,
};
