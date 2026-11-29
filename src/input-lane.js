/**
 * FASTPATH2 (docs/fastpath2-design.md): which input lane select_option and type_text use on a page, decided by code.
 *   real   — the real mouse and keyboard (the takeover path every input tool used before).
 *   script — a page script (src/page/act.js through src/script-lane.js): no input lock, no veil, no window activation.
 * Owner 2026-11-22: real input only on the anti-automation list (BOT_HOSTILE) and where it is needed; everything else by
 * page script. The open-source default is `real` (setting inputLane / CHROME_BRIDGE_INPUT_LANE); `auto` turns the lane on.
 * In tier terms (owner 2026-11-29): `takeover` → real; `loaded` / `headless` → script when the setting is `auto` and the
 * target qualifies, else real.
 *
 * inputLane() is pure (first match wins; any doubt is `real`):
 *   1 setting is not `auto`                                   → real  setting_real
 *   2 the agent asked for the real lane                       → real  asked_real     (only ever more conservative)
 *   3 the tool has no script version (hover, press_key, …)    → real  tool_not_scriptable
 *   4 no site key for the tab's real URL                      → real  no_site
 *   5 the key is on BOT_HOSTILE                               → real  bot_hostile
 *   6 the user's rule for the key says input "real"           → real  user_rule      (a rule never yields script)
 *   7 a script-lane block was recorded for the key (cool-down) → real  script_blocked
 *   8 a "blocked" sighting within 30 days (site-evidence)     → real  blocked_seen
 *   9 the target (or the request) does not qualify            → real  <TARGET_REASONS word>
 *  10 target checked and plain                                → script eligible
 *  11 target not checked yet                                  → script site_ok   (the page script checks it before writing)
 *
 * The cool-down (owner 2026-11-22: 「403直接就加入白名单，然后等16分后再用一个新的打开」): a 403 / 429 / human check seen on the
 * script lane records "blocked" in the site evidence and starts COOLDOWN_MS here. During it every call naming that tab, and
 * open_tab to that site, is refused before the queue (script_cooldown, not_sent); afterwards the site is on the real lane
 * (rule 7/8) and the old tab stays retired: a new tab is used.
 *
 * The cool-down file: <settings dir>/site-cooldown.json, next to site-evidence.json, the same discipline (0600, atomic
 * rename, the PID-verified symlink lock of src/site-route.js, never through a symlink, bounded):
 * {version: 1, sites: {<key>: {at, until, tabs: [ids], realBlockedAt?}}}. No URL, path, title or text. Dictionaries keyed by a
 * host have no prototype (a key may be `__proto__` or `constructor`).
 */
import { closeSync, constants as FS, mkdirSync, openSync, renameSync, unlinkSync, writeSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { BOT_HOSTILE, DECIDE_DAYS, withLock, readOwn } from './site-route.js';

export const LANES = Object.freeze(['script', 'real']);
export const SETTING_VALUES = Object.freeze(['real', 'auto']);
export const SCRIPT_TOOLS = Object.freeze(['select_option', 'type_text']);
/** Why a target or a request stays on the real lane (src/page/act.js and src/index.js name them; nothing else counts). */
export const TARGET_REASONS = Object.freeze(['no_marker', 'submit_requested', 'routine_step', 'host_changed', 'target_stale',
  'target_password', 'target_otp', 'target_private', 'target_file', 'target_submit', 'target_temporal', 'target_custom',
  'target_multiple', 'target_shadow', 'target_iframe', 'target_disabled', 'target_no_option', 'target_maxlength',
  'page_refused', 'script_unavailable', 'target_unknown']);
export const LANE_REASONS = Object.freeze(['setting_real', 'asked_real', 'tool_not_scriptable', 'no_site', 'bot_hostile', 'user_rule',
  'script_blocked', 'blocked_seen', ...TARGET_REASONS, 'eligible', 'site_ok']);
export const COOLDOWN_MS = 16 * 60_000;
export const COOLDOWN_KEEP_MS = DECIDE_DAYS * 86_400_000;
export const COOLDOWN_MAX_KEYS = 500, COOLDOWN_MAX_TABS = 16;

const own = (o, k) => (o !== null && typeof o === 'object' && Object.hasOwn(o, k) ? o[k] : undefined);
const dict = () => Object.create(null);
const DAY = 86_400_000;

/** Pure: {lane, reason}. See the header for the order. `now` only dates the evidence. */
export function inputLane({ key = null, tool = null, target = null, rule = null, evidence = null, cooldown = null, setting = 'real',
  asked = null, now = Date.now() } = {}) {
  const real = reason => ({ lane: 'real', reason });
  if (setting !== 'auto') return real('setting_real');
  if (asked === 'real') return real('asked_real');
  if (!SCRIPT_TOOLS.includes(tool)) return real('tool_not_scriptable');
  if (typeof key !== 'string' || !key) return real('no_site');
  if (BOT_HOSTILE.includes(key)) return real('bot_hostile');
  if (own(rule, 'input') === 'real') return real('user_rule');
  if (cooldown && Number.isSafeInteger(own(cooldown, 'at'))) return real('script_blocked');
  const blocked = own(evidence, 'blocked'), at = own(blocked, 'at');
  if (Number.isSafeInteger(at) && at <= now + DAY && now - at <= DECIDE_DAYS * DAY) return real('blocked_seen');
  if (target === null || target === undefined) return { lane: 'script', reason: 'site_ok' };
  if (target === 'ok') return { lane: 'script', reason: 'eligible' };
  return real(TARGET_REASONS.includes(target) ? target : 'target_unknown');
}

/** The cool-down's state at `now`: 'cooling' (refuse), 'over' (the site stays real, the old tabs stay retired), or null. */
export function cooldownState(rec, now = Date.now()) {
  const at = own(rec, 'at'), until = own(rec, 'until');
  if (!Number.isSafeInteger(at) || !Number.isSafeInteger(until)) return null;
  if (now - at > COOLDOWN_KEEP_MS) return null;
  return now < until ? 'cooling' : 'over';
}

export const cooldownPath = settingsFile => path.join(path.dirname(settingsFile), 'site-cooldown.json');
const KEY = /^(?=.{1,255}$)(?:\[[0-9a-f:.]+\]|[a-z0-9_.-]+)$/;

/** The valid part of a parsed file: finite records only. */
export function cleanCooldown(data, now) {
  const out = dict();
  const sites = !Array.isArray(data) && own(data, 'version') === 1 ? own(data, 'sites') : null;
  if (!sites || typeof sites !== 'object' || Array.isArray(sites)) return out;
  for (const [key, r] of Object.entries(sites)) {
    if (!KEY.test(key) || !r || typeof r !== 'object' || Array.isArray(r)) continue;
    const at = own(r, 'at'), until = own(r, 'until'), tabs = own(r, 'tabs'), real = own(r, 'realBlockedAt');
    if (!Number.isSafeInteger(at) || !Number.isSafeInteger(until) || until < at || until - at > COOLDOWN_MS) continue;
    if (at > now + DAY || now - at > COOLDOWN_KEEP_MS) continue;
    const rec = { at, until, tabs: Array.isArray(tabs) ? tabs.filter(t => Number.isSafeInteger(t) && t > 0).slice(-COOLDOWN_MAX_TABS) : [] };
    if (Number.isSafeInteger(real)) rec.realBlockedAt = real;
    // HEADLESS2: which lane met the block ('headless': MyChrome's own headless browser; absent: the script lane).
    if (own(r, 'via') === 'headless') rec.via = 'headless';
    out[key] = rec;
  }
  return out;
}

export function createCooldownStore({ file, now = Date.now } = {}) {
  const fileOf = () => (typeof file === 'function' ? file() : file);
  const load = t => { try { return cleanCooldown(JSON.parse(readOwn(fileOf()) || 'null'), t); } catch { return dict(); } };
  const write = change => {
    const f = fileOf();
    try {
      mkdirSync(path.dirname(f), { recursive: true, mode: 0o700 });
      return withLock(f, () => {
        const t = now(), sites = load(t);
        change(sites, t);
        const keys = Object.keys(sites).sort((a, b) => sites[b].at - sites[a].at || (a < b ? -1 : 1)).slice(0, COOLDOWN_MAX_KEYS);
        const kept = dict();
        for (const k of keys) kept[k] = sites[k];
        const tmp = `${f}.${process.pid}.${randomUUID()}.tmp`;
        const fd = openSync(tmp, FS.O_WRONLY | FS.O_CREAT | FS.O_EXCL | FS.O_NOFOLLOW, 0o600);
        try { writeSync(fd, JSON.stringify({ version: 1, sites: kept })); } finally { closeSync(fd); }
        try { renameSync(tmp, f); } catch (e) { try { unlinkSync(tmp); } catch {} throw e; }
      });
    } catch { return false; }
  };
  return {
    /** The key's record, or null. */
    get(key) { const sites = load(now()); return typeof key === 'string' && Object.hasOwn(sites, key) ? sites[key] : null; },
    /** {key, rec} of the record naming tab `id` (the newest), or null. */
    forTab(id) {
      const tab = Number(id);
      if (!Number.isSafeInteger(tab) || tab <= 0) return null;
      const sites = load(now());
      let best = null;
      for (const key of Object.keys(sites)) if (sites[key].tabs.includes(tab) && (!best || sites[key].at > best.rec.at)) best = { key, rec: sites[key] };
      return best;
    },
    /** Start (or restart) the key's cool-down, naming `tab`; false when it could not be written. HEADLESS2: `via`
     * 'headless' when MyChrome's headless browser met the block (the refusal's words and code differ; one store). */
    start(key, tab, { via = null } = {}) {
      if (!KEY.test(String(key))) return false;
      return write((sites, t) => {
        const prev = Object.hasOwn(sites, key) ? sites[key].tabs : [];
        const tabs = [...prev.filter(x => x !== Number(tab)), ...(Number.isSafeInteger(Number(tab)) && Number(tab) > 0 ? [Number(tab)] : [])];
        sites[key] = { at: t, until: t + COOLDOWN_MS, tabs: tabs.slice(-COOLDOWN_MAX_TABS), ...(via === 'headless' ? { via } : {}) };
      });
    },
    /** The real lane was blocked too after the cool-down: noted once (the stop is said in the reply). */
    realBlocked(key) {
      if (!KEY.test(String(key))) return false;
      return write((sites, t) => { if (Object.hasOwn(sites, key)) sites[key].realBlockedAt = t; });
    }
  };
}
