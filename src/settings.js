/**
 * The settings the menu-bar panel changes (src/menubar.swift, page 「设置」), for people who do not edit
 * MCP configs (owner 2026-10-14: the panel shows and sets too little for someone who does not code).
 *
 * One JSON file, ~/Library/Application Support/chrome-bridge-mcp/settings.json (CHROME_BRIDGE_SETTINGS
 * overrides). Every server reads it again when it changes (mtime), so a change applies to the next
 * action without a restart. A CHROME_BRIDGE_* variable set in the MCP config wins over the file; the
 * panel then shows that setting as fixed by the config (servers report which ones: presence files).
 *
 * Also here: the presence file each server keeps for the panel (servers/<pid>.json) and the activity
 * log (activity.jsonl): what the AI did, when, on which site and whether it worked. Never what was
 * typed, never a full URL or a page title: the host name only.
 */
import { readFileSync, statSync, lstatSync, readlinkSync, symlinkSync, unlinkSync, rmdirSync, writeFileSync, mkdirSync, appendFileSync, renameSync, rmSync, chmodSync, readdirSync } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { normalizePagePromptSettings } from './page-events.js';
import { OPEN_WHY, TIERS, TIER_REASONS } from './site-route.js';
import { LANES, LANE_REASONS, SCRIPT_TOOLS, SETTING_VALUES } from './input-lane.js';

export const SUPPORT_DIR = path.join(os.homedir(), 'Library', 'Application Support', 'chrome-bridge-mcp');
/** A path override from the environment, with ~ expanded as the panel does (Codex r13 B3). */
const envPath = (v, def) => !v ? def : v === '~' ? os.homedir() : v.startsWith('~/') ? path.join(os.homedir(), v.slice(2)) : v;
export const settingsPath = (env = process.env) => envPath(env.CHROME_BRIDGE_SETTINGS, path.join(SUPPORT_DIR, 'settings.json'));

const PAUSE_TOKEN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Independent of JSON and its write lock. Only our zero-byte UUID files count. */
function pauseTokens(file) {
  const dir = `${file}.paused`;
  try {
    const directory = lstatSync(dir);
    if (!directory.isDirectory() || directory.uid !== process.getuid()) return [];
    return readdirSync(dir).filter(name => {
      if (!PAUSE_TOKEN.test(name)) return false;
      try {
        const entry = lstatSync(path.join(dir, name));
        return entry.isFile() && entry.size === 0 && entry.uid === process.getuid();
      } catch { return false; }
    });
  } catch { return []; }
}
function requestPause(file) {
  const dir = `${file}.paused`;
  try { mkdirSync(dir, { mode: 0o700 }); } catch (e) { if (e.code !== 'EEXIST') throw e; }
  const directory = lstatSync(dir);
  if (!directory.isDirectory() || directory.uid !== process.getuid()) throw new Error('pause_unavailable');
  const token = randomUUID();
  writeFileSync(path.join(dir, token), '', { flag: 'wx', mode: 0o600 });
  return token;
}

/**
 * key: { env, def, parse(raw) -> value | undefined (bad: ignored) }. The file holds the values as the
 * panel writes them; the env variable keeps its own old spelling (TAKEOVER=0, TAB_TTL_MIN=10...).
 */
// File values must have the JSON type (true, not 1; 3, not "3"): the panel reads them the same strict way.
const oneOf = (...xs) => (v) => xs.includes(v) ? v : undefined;
const num = (lo, hi) => (v) => typeof v === 'number' && Number.isFinite(v) && v >= lo && v <= hi ? v : undefined;
const bool = (v) => v === true || v === false ? v : undefined;
// Env values are strings.
const envNum = (lo, hi) => (v) => /^\d+(\.\d+)?$/.test(v) && Number(v) >= lo && Number(v) <= hi ? Number(v) : undefined;
const envBool = (v) => v === '0' ? false : v === '1' ? true : undefined;
export const INPUT_SPEEDS = [0.5, 0.75, 1, 1.5, 2, 3];
export const SETTINGS = {
  /** Every tool but list_tabs refuses while true (the panel's 「暂停 AI 操作」). */
  paused: { env: null, def: false, file: bool },
  /** Where the agent's window goes: the display the user is not on / always the secondary / the main one / the user's own window. */
  agentDisplay: { env: 'CHROME_BRIDGE_AGENT_DISPLAY', def: 'away', file: oneOf('away', 'secondary', 'main', 'off'), fromEnv: oneOf('away', 'secondary', 'main', 'off') },
  /** Formerly: seconds the user's keys had to rest before a takeover. TAKE8 (2026-11-08): ignored — a takeover never waits
   * for the user; still parsed so old settings files and environments read and round-trip as before (no panel row). */
  idleSeconds: { env: 'CHROME_BRIDGE_IDLE_S', def: 1.5, file: num(0.5, 10), fromEnv: envNum(0, 60) },
  /** An explicit user choice overrides an agent's input_mode; the default preserves the tool choice. */
  inputMode: { env: 'CHROME_BRIDGE_INPUT_MODE', def: 'auto', file: oneOf('auto', 'keys', 'paste'), fromEnv: oneOf('auto', 'keys', 'paste') },
  /** The native human timing model's pace, including keyboard and pointer operations. */
  inputSpeed: { env: 'CHROME_BRIDGE_INPUT_SPEED', def: 1, file: oneOf(...INPUT_SPEEDS),
    fromEnv: v => /^\d+(\.\d+)?$/.test(v) ? oneOf(...INPUT_SPEEDS)(Number(v)) : undefined },
  /** Minutes an agent tab may stay unused before the sweep closes it; 0 = never by age. */
  tabIdleMinutes: { env: 'CHROME_BRIDGE_TAB_TTL_MIN', def: 10, file: num(0, 24 * 60), fromEnv: envNum(0, 1e6) },
  /** System notifications (keys held during an action, a site that needs the user). */
  notify: { env: 'CHROME_BRIDGE_NOTIFY', def: true, file: bool, fromEnv: envBool },
  /** HEADLESS2: open pages the site rules allow in MyChrome's own headless browser (src/headless.js); off in the open-source build. */
  headless: { env: 'CHROME_BRIDGE_HEADLESS', def: false, file: bool, fromEnv: envBool },
  /** Keep the activity log for the panel's 「记录」 page. */
  activityLog: { env: null, def: true, file: bool },
  /** CC-LIVE: mirror a Claude Code session's own conversation (read-only) in the GUI and the takeover sidebar. */
  claudeFeed: { env: 'CHROME_BRIDGE_CLAUDE_FEED', def: true, file: bool, fromEnv: envBool },
  /** I18N1: the language of MyChrome's own UI and notifications; auto follows the Mac's first preferred language (zh* → Chinese,
   * otherwise English). The older CHROME_BRIDGE_LANG (en|zh) still applies when this is auto (src/index.js uiEnglish). */
  uiLanguage: { env: 'CHROME_BRIDGE_UI_LANG', def: 'auto', file: oneOf('auto', 'en', 'zh'), fromEnv: oneOf('auto', 'en', 'zh') },
  /** Deliberate reviewed rules only; changes use the locked per-rule operations below. */
  pagePrompt: { env: null, def: { version: 1, policy: 'notify_ai', rules: [] },
    file: value => { const normalized = normalizePagePromptSettings(value); return normalized.valid ? normalized.value : undefined; } },
  /** ROUTE9: the user's own site rules (the panel's 「网站用哪个工具」, or this file): site_route answers `use` for a site whose
   * key matches a rule's domain (src/site-route.js). Starts empty; an invalid list is ignored whole (never half-applied). */
  siteRoutes: { env: null, def: [], file: v => siteRoutesValue(v) }
};

/** ROUTE9: what a site rule may hold; the panel (src/menubar.swift SiteRoutesState) checks the same. */
export const SITE_ROUTE_USES = Object.freeze(['mychrome', 'headless', 'fetch']);
export const SITE_ROUTES_MAX = 200, SITE_PROFILE_MAX = 64;
/** A lowercase host name (letters, digits, -, _; labels of 1–63, 253 at most), an IPv4 address, or an [IPv6] address. */
export const SITE_DOMAIN = /^(?:(?=[a-z0-9_.-]{1,253}$)[a-z0-9_](?:[a-z0-9_-]{0,61}[a-z0-9_])?(?:\.[a-z0-9_](?:[a-z0-9_-]{0,61}[a-z0-9_])?)*|\[[0-9a-f:.]{2,45}\])$/;
/** A Chrome profile name, email or folder: 1–64 characters (code points), no control characters. */
const SITE_PROFILE = /^[^\u0000-\u001f\u007f-\u009f]+$/u;
/** The validated rules (each {domain, use, profile?}), or undefined: not an array, too many, an unknown field, a bad value
 * or the same domain twice. */
export function siteRoutesValue(v) {
  if (!Array.isArray(v) || v.length > SITE_ROUTES_MAX) return undefined;
  const out = [], seen = new Set();
  for (const r of v) {
    if (!r || typeof r !== 'object' || Array.isArray(r) || Object.keys(r).some(k => !['domain', 'use', 'profile'].includes(k))) return undefined;
    // ROUTE9 r1 (A1): own properties only (a host name may be `__proto__`; nothing inherited counts).
    const domain = Object.hasOwn(r, 'domain') ? r.domain : undefined, use = Object.hasOwn(r, 'use') ? r.use : undefined;
    const profile = Object.hasOwn(r, 'profile') ? r.profile : undefined;
    if (typeof domain !== 'string' || !SITE_DOMAIN.test(domain) || seen.has(domain) || !SITE_ROUTE_USES.includes(use)) return undefined;
    if (Object.hasOwn(r, 'profile') && (typeof profile !== 'string' || !SITE_PROFILE.test(profile) || [...profile].length > SITE_PROFILE_MAX)) return undefined;
    seen.add(domain);
    out.push(Object.hasOwn(r, 'profile') ? { domain, use, profile } : { domain, use });
  }
  return out;
}

let cache = { path: null, mtimeMs: -1, size: -1, data: {} };
/** The file as last read; re-read when its mtime or size changes. A missing or broken file is {}. */
export function readSettingsFile(env = process.env) {
  const p = settingsPath(env);
  let st = null;
  try { st = statSync(p); } catch {}
  if (!st) { cache = { path: p, mtimeMs: -1, size: -1, data: {} }; return cache.data; }
  if (cache.path === p && cache.mtimeMs === st.mtimeMs && cache.size === st.size) return cache.data;
  let data = {};
  try { const j = JSON.parse(readFileSync(p, 'utf8')); if (j && typeof j === 'object' && !Array.isArray(j)) data = j; } catch {}
  cache = { path: p, mtimeMs: st.mtimeMs, size: st.size, data };
  return data;
}

/** {value, source: 'env' | 'file' | 'default' | 'emergency'}. */
export function setting(key, env = process.env) {
  const s = SETTINGS[key];
  if (!s) throw new Error(`unknown setting ${key}`);
  if (key === 'paused' && pauseTokens(settingsPath(env)).length) return { value: true, source: 'emergency' };
  if (s.env && env[s.env] != null && String(env[s.env]).trim() !== '') {
    const v = s.fromEnv(String(env[s.env]).trim());
    if (v !== undefined) return { value: v, source: 'env' };
  }
  const f = readSettingsFile(env);
  if (Object.prototype.hasOwnProperty.call(f, key)) {
    const v = s.file(f[key]);
    if (v !== undefined) return { value: v, source: 'file' };
  }
  return { value: s.def, source: 'default' };
}
export const get = (key, env = process.env) => setting(key, env).value;

/** FASTPATH2: the input lane setting (src/input-lane.js): `real` (default: every input on the real mouse and keyboard) or
 * `auto` (sites off the anti-automation list fill selects and text fields by page script). CHROME_BRIDGE_INPUT_LANE wins over
 * the file's `inputLane`, as for the settings above. Kept out of SETTINGS on purpose: the panel (src/menubar.swift) reads
 * exactly SETTINGS (test/settings.test.mjs compares both) and has no control for it yet. {value, source} like setting(). */
export function inputLaneSetting(env = process.env) {
  const raw = env.CHROME_BRIDGE_INPUT_LANE;
  if (raw != null && String(raw).trim() !== '' && SETTING_VALUES.includes(String(raw).trim())) return { value: String(raw).trim(), source: 'env' };
  const f = readSettingsFile(env);
  if (Object.prototype.hasOwnProperty.call(f, 'inputLane') && SETTING_VALUES.includes(f.inputLane)) return { value: f.inputLane, source: 'file' };
  return { value: 'real', source: 'default' };
}

/** Effective policy and validation status; the raw nested member is never repaired on read. */
export function readPagePromptSettings(env = process.env) {
  return normalizePagePromptSettings(readSettingsFile(env).pagePrompt);
}

/** The settings an env variable fixes in this process, with their values (the panel shows them as fixed). */
export const envLocked = (env = process.env) =>
  Object.fromEntries(Object.keys(SETTINGS).map(k => [k, setting(k, env)]).filter(([, x]) => x.source === 'env').map(([k, x]) => [k, x.value]));

/** Same symlink protocol as both native writers. Never reclaim by age. */
function withSettingsWriteLock(file, write) {
  const lock = `${file}.write-lock`, recovery = `${file}.write-recovery`;
  const token = `${process.pid}:${randomUUID()}`;
  const owner = () => { try { return readlinkSync(lock); } catch { return null; } };
  const dead = value => {
    const match = /^(\d+):[0-9a-f-]{36}$/i.exec(value ?? '');
    const pid = match && Number(match[1]);
    if (!Number.isSafeInteger(pid) || pid <= 0 || pid > 2147483647) return false;
    try { process.kill(pid, 0); return false; } catch (e) { return e.code === 'ESRCH'; }
  };
  const until = Date.now() + 500;
  for (;;) {
    try { symlinkSync(token, lock); break; }
    catch (e) { if (e.code !== 'EEXIST') throw e; }
    if (dead(owner())) {
      let claimed = false;
      try {
        mkdirSync(recovery, { mode: 0o700 }); claimed = true;
        // Another cleaner may already have freed the old lock. Re-read while
        // exclusively cleaning; an alive new writer can never be removed.
        if (dead(owner())) unlinkSync(lock);
      } catch { /* Busy or unknown recovery state stays closed. */ }
      finally { if (claimed) { try { rmdirSync(recovery); } catch {} } }
    }
    if (Date.now() >= until) throw Object.assign(new Error('settings_busy'), { code: 'settings_busy' });
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5);
  }
  try { return write(); }
  finally { if (owner() === token) unlinkSync(lock); }
}

/** Read under the write lock, without the UI read cache's permissive fallback. */
function settingsForWrite(file) {
  let data;
  try { data = readFileSync(file, 'utf8'); }
  catch (e) {
    if (e.code === 'ENOENT') {
      try { lstatSync(file); } catch (missing) { if (missing.code === 'ENOENT') return {}; }
    }
    throw Object.assign(new Error('settings_unreadable'), { code: 'settings_unreadable' });
  }
  try {
    const value = JSON.parse(data);
    if (value && typeof value === 'object' && !Array.isArray(value)) return value;
  } catch {}
  throw Object.assign(new Error('settings_invalid'), { code: 'settings_invalid' });
}

/** Change settings atomically under the shared native/Node lock. Bad data is never replaced. */
export function writeSettings(patch, env = process.env) {
  for (const [k, v] of Object.entries(patch)) {
    if (!SETTINGS[k]) throw new Error(`unknown setting ${k}`);
    if (k === 'pagePrompt') throw new Error('page_prompt_requires_locked_mutation');
    if (SETTINGS[k].file(v) === undefined) throw new Error(`bad value for ${k}: ${JSON.stringify(v)}`);
  }
  const p = settingsPath(env);
  mkdirSync(path.dirname(p), { recursive: true });
  const token = patch.paused === true ? requestPause(p) : null;
  const observed = patch.paused === false ? pauseTokens(p) : [];
  try {
    withSettingsWriteLock(p, () => {
      const effective = { ...patch };
      // A delayed pause save must not resurrect a request already resumed.
      if (token && !pauseTokens(p).includes(token)) delete effective.paused;
      if (!Object.keys(effective).length) return;
      const cur = settingsForWrite(p), tmp = `${p}.${process.pid}.${randomUUID()}.tmp`;
      try {
        writeFileSync(tmp, JSON.stringify({ ...cur, ...effective, version: 1 }, null, 2), { mode: 0o600 });
        renameSync(tmp, p);
      } finally { try { unlinkSync(tmp); } catch (e) { if (e.code !== 'ENOENT') throw e; } }
      const remaining = new Set(pauseTokens(p));
      for (const name of observed) if (remaining.has(name)) {
        try { unlinkSync(path.join(`${p}.paused`, name)); }
        catch (error) { if (error.code !== 'ENOENT') throw error; }
      }
    });
  } catch (error) {
    // A standalone pause already succeeded through its independent token.
    // Other preference writes and every failed resume still report failure.
    if (!token || Object.keys(patch).length !== 1) throw error;
  }
  cache = { path: null, mtimeMs: -1, size: -1, data: {} };
  const result = readSettingsFile(env);
  return pauseTokens(p).length ? { ...result, paused: true } : result;
}

/** Never replace a GUI's stale rules array. Read, modify and validate inside the SAME settings lock. */
function mutatePagePrompt(change, env) {
  const file = settingsPath(env);
  mkdirSync(path.dirname(file), { recursive: true });
  withSettingsWriteLock(file, () => {
    const current = settingsForWrite(file);
    const normalized = normalizePagePromptSettings(current.pagePrompt);
    if (!normalized.valid) throw new Error(normalized.reason);
    const next = change({ ...normalized.value, rules: normalized.value.rules.map(rule => ({ ...rule })) });
    const validated = normalizePagePromptSettings(next);
    if (!validated.valid) throw new Error(validated.reason);
    const tmp = `${file}.${process.pid}.${randomUUID()}.tmp`;
    try {
      writeFileSync(tmp, JSON.stringify({ ...current, pagePrompt: validated.value, version: 1 }, null, 2), { mode: 0o600 });
      renameSync(tmp, file);
    } finally { try { unlinkSync(tmp); } catch (error) { if (error.code !== 'ENOENT') throw error; } }
  });
  cache = { path: null, mtimeMs: -1, size: -1, data: {} };
  return readPagePromptSettings(env);
}

export function writePagePromptPolicy(policy, env = process.env) {
  if (!['off', 'notify_ai', 'auto_safe'].includes(policy)) throw new Error('invalid_page_prompt_settings');
  return mutatePagePrompt(current => ({ ...current, policy }), env);
}

/** Add is create-only; toggle and delete address exactly one existing rule ID. */
export function updatePagePromptRule(operation, env = process.env) {
  const exact = keys => operation && typeof operation === 'object' && !Array.isArray(operation)
    && Object.keys(operation).length === keys.length && keys.every(key => Object.hasOwn(operation, key));
  if (!(operation?.op === 'add' && exact(['op', 'rule'])
    || operation?.op === 'toggle' && exact(['op', 'id', 'enabled']) && typeof operation.enabled === 'boolean'
    || operation?.op === 'delete' && exact(['op', 'id']))) throw new Error('invalid_page_prompt_mutation');
  return mutatePagePrompt(current => {
    const id = operation.op === 'add' ? operation.rule?.id : operation.id;
    if (typeof id !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}(?![\s\S])/.test(id)) throw new Error('invalid_page_prompt_mutation');
    const index = current.rules.findIndex(rule => rule.id === id);
    if (operation.op === 'add') {
      if (index !== -1) throw new Error('page_prompt_rule_exists');
      current.rules.push(operation.rule);
    } else {
      if (index === -1) throw new Error('page_prompt_rule_missing');
      if (operation.op === 'toggle') current.rules[index] = { ...current.rules[index], enabled: operation.enabled };
      else current.rules.splice(index, 1);
    }
    return current;
  }, env);
}

/* ------------------------------------------------------- presence (servers/<pid>.json) */

/** Where the panel looks for the servers (next to tasks/, under the lock's folder). */
export const serversDir = (lockDir) => path.join(path.dirname(lockDir), 'servers');

/** Write this server's presence; fields merge into what was written before. Never throws. */
let presence = {};
export function writePresence(lockDir, fields, pid = process.pid) {
  presence = { ...presence, ...fields, pid, at: Date.now() };
  try {
    const dir = serversDir(lockDir);
    mkdirSync(dir, { recursive: true });
    const p = path.join(dir, `${pid}.json`), tmp = `${p}.tmp`;
    writeFileSync(tmp, JSON.stringify(presence));
    renameSync(tmp, p);
  } catch {}
}
export function removePresence(lockDir, pid = process.pid) {
  try { rmSync(path.join(serversDir(lockDir), `${pid}.json`), { force: true }); } catch {}
}

/**
 * What the server runs: the JS modules in src/ (page scripts are read at each use, the helpers are
 * started per action, the panel replaces itself). The panel hashes the same files the same way and
 * shows 「需要重启」 when they differ (Codex r13 A4: uncommitted edits; Fable r13 A3: a panel-only commit).
 * sha256 over "<name>\0<bytes>\0" for sorted src-relative JS/catalog inputs; the first 16 hex digits.
 */
export function sourceFingerprint(root) {
  const dir = path.join(root, 'src');
  const h = createHash('sha256');
  const names = [...readdirSync(dir).filter(n => n.endsWith('.js')), 'page-prompt-templates.json', 'page/prompt-observation.js'].sort();
  for (const n of names) {
    h.update(n); h.update('\0'); h.update(readFileSync(path.join(dir, n))); h.update('\0');
  }
  return h.digest('hex').slice(0, 16);
}

/**
 * Another live server of the same app has a setup check at least as new as `since` (one answer per app):
 * that check (the newest), or null. A session that skips its own check keeps a copy (Codex r13 r4 A1).
 */
export function freshCheckFor(lockDir, app, since, selfPid = process.pid) {
  let names = [], best = null;
  try { names = readdirSync(serversDir(lockDir)); } catch { return null; }
  for (const n of names) {
    if (!n.endsWith('.json')) continue;
    try {
      const j = JSON.parse(readFileSync(path.join(serversDir(lockDir), n), 'utf8'));
      if (j.pid === selfPid || !j.checks || j.checks.app !== app || !(j.checks.at >= since)) continue;
      try { process.kill(j.pid, 0); } catch (e) { if (e.code !== 'EPERM') continue; }
      if (!best || j.checks.at > best.at) best = j.checks;
    } catch {}
  }
  return best;
}

/**
 * Claim one panel request for one app (mkdir is atomic): true for the first session of that app only.
 * Claims older than a minute are removed by the next claim.
 */
export function claimCheck(lockDir, app, at) {
  const dir = path.join(path.dirname(lockDir), 'check-claims');
  const key = createHash('sha256').update(String(app)).digest('hex').slice(0, 12);
  try {
    mkdirSync(dir, { recursive: true });
    for (const n of readdirSync(dir)) {
      try { if (Date.now() - statSync(path.join(dir, n)).mtimeMs > 60_000) rmSync(path.join(dir, n), { recursive: true, force: true }); } catch {}
    }
    mkdirSync(path.join(dir, `${key}-${Math.round(at)}`));
    return true;
  } catch { return false; }
}

/* ------------------------------------------------------- activity log */

export const activityPath = (env = process.env) => envPath(env.CHROME_BRIDGE_ACTIVITY, path.join(SUPPORT_DIR, 'activity.jsonl'));
/** The previous file: past ACTIVITY_MAX_BYTES the log is renamed to it and a new one starts (so 2 × the cap at most). */
export const activityOldPath = (p) => p.replace(/(\.jsonl)?$/, '.1.jsonl');
export const ACTIVITY_MAX_BYTES = 256 * 1024;

/** Wake polling has no task outcome; list/plan lifecycle metadata aids diagnosis. */
const NOT_LOGGED = new Set(['wake_screen']);
/** TIER1: site_route is retired; its only row is an older prompt's call answered `retired` (no host, nothing submitted). */
const ROW_ONLY = { site_route: 'retired' };

/** The host of a URL, nothing else (no path, no query: they can hold names, ids, search words). */
export function hostOf(url) {
  try { const u = new URL(String(url)); return /^https?:$/.test(u.protocol) ? u.hostname : u.protocol.replace(/:$/, ''); } catch { return null; }
}

/** STUCK1: `stuckKeyCleared`, the keys released inside a hold, from a finite set only: up to four names joined by '+',
 * each an ANSI key cap (A–Z, 0–9), one of five named keys, or key0–key127 (the helper's stuckKeyToken). */
const STUCK_KEY_NAME = '(?:[A-Z0-9]|return|space|escape|tab|delete|key(?:\\d|[1-9]\\d|1[01]\\d|12[0-7]))';
export const STUCK_KEY_CLEARED = new RegExp(`^${STUCK_KEY_NAME}(?:\\+${STUCK_KEY_NAME}){0,3}$`);
export const stuckKeyClearedValue = (v) => typeof v === 'string' && STUCK_KEY_CLEARED.test(v) ? v : undefined;
/** STUCK1 r2: a key code's finite name (the ANSI key cap of a letter or digit key, five named keys, else key<code>), so the
 * bridge's per-key ledger names a key the same way whether or not the helper replied. Never the layout's character. */
const ANSI_KEY_CAPS = { 0: 'A', 1: 'S', 2: 'D', 3: 'F', 4: 'H', 5: 'G', 6: 'Z', 7: 'X', 8: 'C', 9: 'V', 11: 'B', 12: 'Q', 13: 'W',
  14: 'E', 15: 'R', 16: 'Y', 17: 'T', 18: '1', 19: '2', 20: '3', 21: '4', 22: '6', 23: '5', 25: '9', 26: '7',
  28: '8', 29: '0', 31: 'O', 32: 'U', 34: 'I', 35: 'P', 37: 'L', 38: 'J', 40: 'K', 45: 'N', 46: 'M',
  36: 'return', 49: 'space', 53: 'escape', 48: 'tab', 51: 'delete' };
export const stuckKeyToken = (code) => Number.isInteger(code) && code >= 0 && code < 128 ? ANSI_KEY_CAPS[code] ?? `key${code}` : undefined;
/** SMALL5: which branch of select_option's keyboard path ended in select_failed (the row and the error receipt). */
export const SELECT_FAIL_REASONS = Object.freeze(['no_focus', 'typeahead_unsupported', 'readback_mismatch', 'other']);
/** DIAG1: which check of type_text ended in input_unconfirmed (the row and the error receipt); never the typed text. */
export const TYPE_FAIL_REASONS = Object.freeze(['binding_changed', 'selection_changed', 'text_mismatch', 'readback_unavailable',
  'routing_unconfirmed']);
/** DIAG1: where dialog_probe_unknown's probe stopped (the native and bridge failure sites, bridge.js / native-chrome.swift). */
export const DIALOG_PROBE_POINTS = Object.freeze(['native_attribute_deadline', 'native_attribute_read', 'native_windows_shape',
  'native_subrole_shape', 'native_sheets_shape', 'native_walk_guard', 'native_button_title', 'native_button_label',
  'native_text_value', 'native_children_read', 'native_dialog_final', 'cli_inspect_catch',
  'bridge_child_failed', 'bridge_output_invalid', 'bridge_reply_invalid']);
/** DIALOGDIAG1: why the native dialog check stopped at native_dialog_final, a dialog_ambiguous kind, and the candidate window's
 * AX subrole and size as closed words (native-chrome.swift DialogFailure; bridge.js and index.js check the same sets). Never a
 * window title, dialog text, button label, id or coordinate. */
export const DIALOG_FINAL_REASONS = Object.freeze(['deadline', 'no_buttons', 'no_title']);
export const DIALOG_AMBIGUITIES = Object.freeze(['candidates', 'rect_no_chrome_row', 'rect_many_chrome_rows', 'rect_shared_by_windows']);
export const DIALOG_CAND_SUBROLES = Object.freeze(['AXDialog', 'AXSystemDialog', 'AXFloatingWindow', 'AXSystemFloatingWindow', 'AXUnknown',
  'none', 'other']);
export const DIALOG_CAND_SIZES = Object.freeze(['tiny', 'small', 'medium', 'large', 'unknown']);
/** TOOLTIP2: the candidate window's AXRole as a closed word, and the first condition of the passive-window rule an AXUnknown
 * candidate failed (native-chrome.swift DialogFailure.Candidate; bridge.js and index.js check the same sets). */
export const DIALOG_CAND_ROLES = Object.freeze(['AXWindow', 'AXHelpTag', 'other']);
export const DIALOG_PASSIVE_FAILS = Object.freeze(['role', 'modal', 'focused', 'main', 'size', 'answer_role', 'walk_read', 'walk_limit',
  'deadline']);
/** FIELDFIX1: which read stopped a native_attribute_read / native_children_read scan, as closed words (native-chrome.swift
 * DialogFailure.ReadAt / ReadStatus; bridge.js and index.js check the same sets), why the unreadable-strip rule did not pass
 * that window (QuietFail), and which case of the rule let one by on a call that went on (QuietCase). */
export const DIALOG_READ_AT = Object.freeze(['windows', 'subrole', 'role', 'title', 'description', 'value', 'children', 'other']);
export const DIALOG_READ_STATUS = Object.freeze(['no_value', 'unsupported', 'failure', 'illegal_argument', 'not_implemented',
  'api_disabled', 'nil_value', 'not_list', 'other']);
export const DIALOG_QUIET_FAILS = Object.freeze(['sheet', 'subrole', 'role', 'modal', 'focused', 'main', 'answer_role', 'deadline',
  'rule', 'height', 'point']);
export const DIALOG_QUIET = Object.freeze(['subrole', 'walk']);
/** FIELDFIX1: the read facts on a native_attribute_read / native_children_read refusal (with dialogQuietFail), or beside
 * dialogQuiet on a row whose call went on past an unreadable strip (without it). */
function dialogReadFields({ code, stage, dialogProbePoint, systemDialogFrom, dialogQuiet, dialogReadAt, dialogReadStatus, dialogReadDepth,
  dialogQuietFail }) {
  const readStop = (code === 'dialog_probe_unknown' || (code === 'system_dialog' && systemDialogFrom === 'dialog_probe_unknown')) &&
    stage === 'dialog_inspect' && ['native_attribute_read', 'native_children_read'].includes(dialogProbePoint);
  const quiet = !readStop && DIALOG_QUIET.includes(dialogQuiet);
  if (!readStop && !quiet) return {};
  return {
    ...(quiet ? { dialogQuiet } : {}),
    ...(DIALOG_READ_AT.includes(dialogReadAt) ? { dialogReadAt } : {}),
    ...(DIALOG_READ_STATUS.includes(dialogReadStatus) ? { dialogReadStatus } : {}),
    ...(Number.isInteger(dialogReadDepth) && dialogReadDepth >= 0 && dialogReadDepth <= 12 ? { dialogReadDepth } : {}),
    ...(readStop && DIALOG_QUIET_FAILS.includes(dialogQuietFail) ? { dialogQuietFail } : {}),
  };
}
/** The pattern, each captured count at most its bound: dialogCandRoles b/t/f 0–99 and e 0–600, dialogCounts c/s/r 0–64. */
const boundedCounts = (v, pattern, max) => {
  const m = typeof v === 'string' ? pattern.exec(v) : null;
  return m !== null && m.slice(1).every((n, i) => Number(n) <= max[i]);
};
/** DIALOGDIAG1: the row's dialog facts, each on its own refusal only: the reason on dialog_probe_unknown (or the system_dialog
 * that replaced it) at native_dialog_final; the kind on dialog_ambiguous (candidates at inspect, a rect kind at binding) and
 * the counts at binding; the candidate's subrole, size and role counts on both. */
function dialogDiagFields({ code, stage, dialogProbePoint, systemDialogFrom, dialogFinalReason, dialogAmbiguity, dialogCounts,
  dialogCandSubrole, dialogCandSize, dialogCandRoles, dialogCandRole, dialogPassiveFail }) {
  const finalStop = (code === 'dialog_probe_unknown' || (code === 'system_dialog' && systemDialogFrom === 'dialog_probe_unknown')) &&
    stage === 'dialog_inspect' && dialogProbePoint === 'native_dialog_final';
  const binding = code === 'dialog_ambiguous' && stage === 'dialog_binding';
  const candidate = finalStop || binding;
  return {
    ...(finalStop && DIALOG_FINAL_REASONS.includes(dialogFinalReason) ? { dialogFinalReason } : {}),
    ...((code === 'dialog_ambiguous' && stage === 'dialog_inspect' && dialogAmbiguity === 'candidates') ||
      (binding && dialogAmbiguity !== 'candidates' && DIALOG_AMBIGUITIES.includes(dialogAmbiguity)) ? { dialogAmbiguity } : {}),
    ...(binding && boundedCounts(dialogCounts, /^c(\d{1,2})s(\d{1,2})r(\d{1,2})$/, [64, 64, 64]) ? { dialogCounts } : {}),
    ...(candidate && DIALOG_CAND_SUBROLES.includes(dialogCandSubrole) ? { dialogCandSubrole } : {}),
    ...(candidate && DIALOG_CAND_SIZES.includes(dialogCandSize) ? { dialogCandSize } : {}),
    ...(candidate && boundedCounts(dialogCandRoles, /^b(\d{1,2})t(\d{1,2})f(\d{1,2})e(\d{1,3})$/, [99, 99, 99, 600]) ? { dialogCandRoles } : {}),
    // TOOLTIP2: the candidate's role word; why an AXUnknown candidate was not passive (only beside that subrole).
    ...(candidate && DIALOG_CAND_ROLES.includes(dialogCandRole) ? { dialogCandRole } : {}),
    ...(candidate && dialogCandSubrole === 'AXUnknown' && DIALOG_PASSIVE_FAILS.includes(dialogPassiveFail) ? { dialogPassiveFail } : {}),
  };
}
/** SYSDLG7: the owner of the macOS system prompt a `system_dialog` refusal names (chromectl.swift SystemDialogProbe.owners,
 * bridge.js SYSTEM_DIALOG_OWNERS); never a window title or dialog text. */
export const SYSTEM_DIALOG_OWNERS = Object.freeze(['SecurityAgent', 'coreautha', 'universalAccessAuthWarn']);
export const SYSTEM_DIALOG_FROM = Object.freeze(['dialog_probe_unknown', 'native_read_unknown']);
/** DIAG1: a native read's closed point/reason pair (native-chrome.swift ReadFailure), here for the dialog CLI's catch. */
const NATIVE_READ_GETTERS = ['windows', 'window_ids', 'window', 'bounds', 'minimized', 'index',
  'tabs', 'tab_ids', 'tab_urls', 'tab_url_ids', 'active_tab', 'active_tab_id', 'title'];
const nativeReadPairValid = (point, reason) => typeof point === 'string' && typeof reason === 'string' && (
  (NATIVE_READ_GETTERS.includes(point) && ['before_deadline', 'nil_or_type', 'after_deadline', 'objc_exception'].includes(reason)) ||
  (['window_ids_shape', 'tab_url_ids_shape', 'row_shape'].includes(point) && reason === 'shape') ||
  (point === 'runner' && reason === 'runner_other'));

/** FIELDFIX1: why click's wheel loop stopped short of a target_offscreen target (index.js scrollToTarget / noteScrollFacts;
 * planScrollStep's unreachable words, too_many, or none). */
export const SCROLL_REASONS = Object.freeze(['too_many', 'horizontal', 'not_scrollable', 'at_limit', 'no_progress', 'no_pointer_spot',
  'none']);
/** CLOSE1: why close_tab refused an agent tab as taken over (`takeoverWhy`), from this finite set only: the sticky reasons
 * src/tabs.js checkTakeover and src/index.js write into the takeover flag (navigation_unverified: older builds), and the
 * transient front-tab reasons of closeAgentTab (viewing_unverified; user_viewing is both). */
export const TAKEOVER_WHY = Object.freeze(['moved_window', 'url_changed', 'user_viewing', 'user_interrupted',
  'navigation_unverified', 'viewing_unverified']);
/** HOLDGAP1: why MyChrome gave a plan's hold back by itself (the `auto_release` row's code): no call of the agent for the
 * plan gap, or the hold's 30-minute limit. Any other code on such a row is dropped. */
export const AUTO_RELEASE_CODES = Object.freeze(['plan_idle', 'plan_max', 'outside_window']);
/** BLOCKER1 (docs/blocker1-design.md §1.1): what was in the way, the closed vocabulary of the `blocker` field (activity row,
 * structuredContent.error, the repeat breaker's facts). native-chrome.swift names five of them from its scan, bridge.js and
 * index.js the rest from closed facts. Never a title, text, label, app name or URL. */
export const BLOCKERS = Object.freeze(['page_js_dialog', 'chrome_permission_prompt', 'chrome_translate_bubble', 'chrome_bubble',
  'chrome_web_popup', 'chrome_transient', 'chrome_menu', 'ambiguous_windows', 'system_auth_prompt', 'system_permission_prompt',
  'other_app_front', 'other_app_window', 'secure_input', 'screen_locked', 'site_challenge', 'probe_unknown']);
/** BLOCKER1 stage 2: Chrome's own windows the native check names without binding them (they do not suspend the page). */
export const CHROME_OWN_BLOCKERS = Object.freeze(['chrome_web_popup', 'chrome_transient', 'chrome_bubble']);
/** BLOCKER1: the macOS owners of windows only the user may answer (a covering window of one of these is system_*, never
 * other_app_window): the password / Touch ID prompts and the login window, and the permission prompts. */
export const SYSTEM_AUTH_OWNERS = Object.freeze(['SecurityAgent', 'coreautha', 'loginwindow']);
export const SYSTEM_PERMISSION_OWNERS = Object.freeze(['universalAccessAuthWarn', 'UserNotificationCenter']);
export const takeoverWhyValue = (v) => typeof v === 'string' && TAKEOVER_WHY.includes(v) ? v : undefined;

/** ROUTINE1: one routine step's finite facts (the routine result's `steps`, the routine row's `routineSteps`): the step number,
 * its tool, its action's own outcome (`ok`, before the runner's postcondition check), whether the step's requested input was
 * sent, why it stopped, and its focus / Chrome popup / stale-key facts, each from the finite sets the activity row uses. Never
 * action text, a target, a page, a URL or a title. Own data properties only (no getter runs); anything else is dropped, and
 * a missing or invalid delivery reads `unknown` (never `not_sent`). The runner passes step, tool and ok itself (2nd argument). */
export const ROUTINE_DELIVERY = Object.freeze(['sent', 'not_sent', 'unknown']);
const ROUTINE_STEP_TOOLS = ['click', 'hover', 'type_text', 'select_option', 'press_key', 'scroll'];
const ROUTINE_STEP_WORDS = {
  focusDriver: ['legacy', 'skylight', 'carbon'],
  focusFallback: ['symbols_missing', 'tab_unbound', 'off_screen', 'owner', 'layer', 'ax_window', 'mode_unknown', 'mode_not_normal', 'psn'],
  focusChild: ['posted', 'front_only', 'post_refused', 'front_error', 'signal', 'timeout', 'malformed', 'spawn_failed'],
  focusFact: ['focus_backend_disabled'],
  popupKind: ['permission', 'translate', 'indicator', 'js_dialog', 'unknown'],
  popupAction: ['none', 'allow', 'dismiss', 'observe'],
  popupDelivery: ['not_sent', 'sent', 'unknown'],
  popupResult: ['cleared', 'remains', 'changed', 'unknown'],
  destinationEvidence: ['ordinary', 'probe', 'image', 'unknown'],
  probeResult: ['not_used', 'landed', 'not_landed', 'unknown', 'prohibited', 'unavailable', 'no_hold'],
};
export function routineStepFacts(value, { step, tool, ok, maxStep = 50 } = {}) {
  if (value === null || typeof value !== 'object') value = {};
  const own = key => { try { const d = Object.getOwnPropertyDescriptor(value, key); return d && Object.hasOwn(d, 'value') ? d.value : undefined; } catch { return undefined; } };
  step ??= own('step'); tool ??= own('tool'); ok ??= own('ok');
  if (!Number.isSafeInteger(step) || step < 1 || step > maxStep || !ROUTINE_STEP_TOOLS.includes(tool) || typeof ok !== 'boolean') return null;
  const delivery = own('inputDelivery'), out = { step, tool, ok, inputDelivery: ROUTINE_DELIVERY.includes(delivery) ? delivery : 'unknown' };
  const token = key => { const v = own(key); return typeof v === 'string' && /^[a-z_]{1,64}$/.test(v) ? v : undefined; };
  if (!ok && token('code')) out.code = token('code');
  if (!ok && token('stage')) out.stage = token('stage');
  // FOCUS3: why a focus refusal failed (a refused step only).
  if (!ok && ['other_app_front', 'covered', 'not_key', 'tab_not_current', 'unknown'].includes(own('focusReason'))) out.focusReason = own('focusReason');
  for (const [key, words] of Object.entries(ROUTINE_STEP_WORDS)) if (words.includes(own(key))) out[key] = own(key);
  for (const key of ['keyWindowIsTarget', 'axWindowMissing']) if (typeof own(key) === 'boolean') out[key] = own(key);
  if (own('focusAppleActivate') === true) out.focusAppleActivate = true;
  if (Number.isSafeInteger(own('probeChars')) && own('probeChars') >= 0 && own('probeChars') <= 2) out.probeChars = own('probeChars');
  // STUCK1: the stale keys this step's hold released (sent / may have been sent) and the ones that then read released.
  for (const key of ['stuckKeyCleared', 'stuckKeyReleased', 'stuckKeyMaybeReleased']) if (stuckKeyClearedValue(own(key))) out[key] = own(key);
  if (out.code === 'taken_over' && takeoverWhyValue(own('takeoverWhy'))) out.takeoverWhy = own('takeoverWhy');
  if (out.code === 'select_failed' && SELECT_FAIL_REASONS.includes(own('selectFailReason'))) out.selectFailReason = own('selectFailReason');
  // DIAG1 + ROUTINE1 (integration): why typing could not be confirmed, a refused input_unconfirmed step only.
  if (out.code === 'input_unconfirmed' && TYPE_FAIL_REASONS.includes(own('typeFailReason'))) out.typeFailReason = own('typeFailReason');
  return out;
}
/** ROUTINE1: a run's requested-input delivery from its steps': sent when any step's was, else unknown when any step's may have
 * been, else not_sent (no step sent anything). Side effects (a popup press, a stale-key release) stay on their own step. */
export const routineDeliveryOf = steps => steps.some(s => s.inputDelivery === 'sent') ? 'sent'
  : steps.some(s => s.inputDelivery !== 'not_sent') ? 'unknown' : 'not_sent';
/** ROUTINE1: the row's `routineSteps`: an array of at most 50 steps, each checked again (an invalid entry is dropped). */
function routineStepsField(steps) {
  let list = [];
  try { if (Array.isArray(steps) && steps.length <= 50) list = steps.map(s => routineStepFacts(s)).filter(Boolean); } catch { list = []; }
  return list.length ? { routineSteps: list } : {};
}

/** CATALOG1 (docs/catalog1-design.md §7.1): the site_flow row's closed words. Its `code` is one of FLOW_CODES (anything
 * else is dropped); its other fields are finite words or bounded counts, never an entry id, a label, a value, a URL or a
 * row. src/site-flow.js uses the same sets. */
export const FLOW_CODES = Object.freeze(['catalog_missing', 'catalog_corrupt', 'catalog_format_newer', 'catalog_busy', 'catalog_conflict',
  'catalog_unsafe', 'catalog_unreadable', 'catalog_capacity', 'catalog_too_large', 'catalog_invalid', 'catalog_bad_key',
  'surface_missing', 'wrong_surface', 'unknown_entry', 'bad_choice', 'too_many_values', 'too_many_entries', 'commit_not_supported',
  'site_cooling', 'flow_busy', 'routine_busy', 'click_route_unavailable', 'no_param_mapped', 'verify_quota', 'nonce_conflict',
  'nonce_required', 'run_not_found', 'rows_expired', 'capacity_reached', 'invalid_request', 'site_blocked', 'cannot_check',
  'page_dialog', 'wait_timeout', 'flow_timeout', 'cancelled', 'user_cancelled', 'paused_by_user', 'task_interrupted',
  'lock_timeout', 'open_failed', 'read_failed', 'cross_origin', 'secret_param', 'literal_secret', 'target_missing',
  'target_ambiguous', 'scope_missing', 'within_missing', 'anchor_ambiguous', 'sensitive_target', 'result_too_large',
  'cleanup_unconfirmed', 'action_failed', 'no_such_tab', 'not_your_tab', 'handoff_pending', 'continuation_required',
  'continuation_read_required', 'conversation_waiting', 'bad_request', 'unsupported_page', 'page_error', 'stale_registry',
  'repeat_blocked', 'invalid_arguments']);
export const FLOW_ROUTES = Object.freeze(['url', 'click', 'mixed']);
export const FLOW_ACTIONS = Object.freeze(['catalog', 'apply', 'status', 'stop', 'capture', 'verify', 'mark']);
export const FLOW_COMPLETE = Object.freeze(['complete', 'partial', 'unknown']);
const boundedInt = (v, max) => Number.isSafeInteger(v) && v >= 0 && v <= max;
/** CATALOG1: the site_flow row's fields (§7.1), each checked again here. flowSteps: click steps (stage 2), as routineSteps. */
function flowFields({ tool, flowAction, flowRoute, flowSteps, flowRows, flowSiteCount, flowPages, flowComplete, flowStale }) {
  if (tool !== 'site_flow') return {};
  let steps = [];
  try { if (Array.isArray(flowSteps) && flowSteps.length <= 50) steps = flowSteps.map(s => routineStepFacts(s)).filter(Boolean); } catch { steps = []; }
  return {
    ...(FLOW_ACTIONS.includes(flowAction) ? { flowAction } : {}),
    ...(FLOW_ROUTES.includes(flowRoute) ? { flowRoute } : {}),
    ...(steps.length ? { flowSteps: steps } : {}),
    ...(boundedInt(flowRows, 1_000_000) ? { flowRows } : {}),
    ...(boundedInt(flowSiteCount, 1_000_000) ? { flowSiteCount } : {}),
    ...(boundedInt(flowPages, 10) ? { flowPages } : {}),
    ...(FLOW_COMPLETE.includes(flowComplete) ? { flowComplete } : {}),
    ...(boundedInt(flowStale, 50) ? { flowStale } : {}),
  };
}

/**
 * The line logged for one tool call: only these fields, whatever the tool was given. `text` of
 * type_text, `url` paths, keys pressed, page titles never reach the file. The only key name in the file is the finite
 * `stuckKeyCleared` token (STUCK1: a stale key MyChrome released inside its hold), never a typed key or a layout character.
 */
/** HEADLESS2 (design §3.7): the tools whose rows may say what the headless tier did, and why an open left it. */
export const HEADLESS_ROW_TOOLS = Object.freeze(['open_tab', 'site_flow', 'read_page', 'click', 'type_text', 'scroll', 'select_option',
  'screenshot', 'click_at', 'press_key', 'hover', 'upload_file', 'answer_dialog', 'wait_for_user', 'close_tab', 'auto_close']);
export const ESCALATIONS = Object.freeze(['blocked', 'login', 'policy', 'private', 'scheme', 'download', 'crash', 'off', 'unavailable', 'full', 'broken']);
export function activityRecord({ tool, host = null, ok, code = null, ms = null, who = null, color = 0, pid = process.pid, t = Date.now(),
  routineDelivery, routineSteps,
  flowAction, flowRoute, flowSteps, flowRows, flowSiteCount, flowPages, flowComplete, flowStale,
  stage, firstErrorCode, firstErrorStage, firstErrorOsStatus, bindingReason, lastWriteStage, exceptionName, queueMs, idleWaitMs, inputDelivery, captureMs, ocrMs, typedChars, charsPerSec,
  focusDriver, focusFallback, focusChild, focusFact, tSpawnMs, tKeyMs, focusReason, keyWindowIsTarget, axWindowMissing, focusAppleActivate,
  ocrStatus, ocrHelperMs, ocrGapMs, ocrGapFrom, ocrPrevMs, ocrOverlap, readTier,
  popupKind, popupAction, popupDelivery, popupResult, destinationEvidence, probeResult, probeChars, stuckKeyCleared, takeoverWhy, selectFailReason,
  dialogProbePoint, axRetries, axError, nativeReadPoint, nativeReadReason, typeFailReason, systemDialogOwner, systemDialogFrom, repeatedCode,
  dialogFinalReason, dialogAmbiguity, dialogCounts, dialogCandSubrole, dialogCandSize, dialogCandRoles, dialogCandRole, dialogPassiveFail,
  blocker, scrollReason, scrollBursts, scrollNotches, tier, tierReason, tierServed, openWhy, lane, laneReason, tierFrom, escalation, browserStartMs,
  heldKeys, heldCombined, heldButtons, heldHidDownMs, heldCombinedDownMs, heldOwnMs, heldSeen, heldGapMs, heldClear, dialogQuiet, dialogReadAt, dialogReadStatus, dialogReadDepth, dialogQuietFail }) {
  return { t, pid, who: who == null ? null : String(who).slice(0, 80), color: Number(color) || 0, tool: String(tool),
    host: host == null ? null : String(host).slice(0, 253), ok: !!ok,
    code: code == null || (tool === 'auto_release' && !AUTO_RELEASE_CODES.includes(code)) || (tool === 'site_flow' && !FLOW_CODES.includes(code))
      ? null : String(code).slice(0, 40),
    ms: Number.isFinite(ms) ? Math.round(ms) : null,
    ...(/^[a-z_]{1,64}$/.test(stage ?? '') ? { stage } : {}),
    ...(/^[a-z_]{1,64}$/.test(firstErrorCode ?? '') ? { firstErrorCode } : {}),
    ...(/^[a-z_]{1,64}$/.test(firstErrorStage ?? '') ? { firstErrorStage } : {}),
    ...(Number.isSafeInteger(firstErrorOsStatus) ? { firstErrorOsStatus } : {}),
    ...(typeof bindingReason === 'string' && /^[a-z_]{1,64}$/.test(bindingReason) ? { bindingReason } : {}),
    ...(typeof lastWriteStage === 'string' && /^[a-z_]{1,64}$/.test(lastWriteStage) ? { lastWriteStage } : {}),
    // CRASH1: a caught Objective-C exception's name, an identifier only.
    ...(typeof exceptionName === 'string' && /^[A-Za-z_][A-Za-z0-9_]{0,63}$/.test(exceptionName) ? { exceptionName } : {}),
    // FOCUS2: the activation backend (driver, why it fell back, the child's outcome, the breaker) and its timings.
    ...(['legacy', 'skylight', 'carbon'].includes(focusDriver) ? { focusDriver } : {}),
    ...(typeof focusFallback === 'string' && /^[a-z_]{1,32}$/.test(focusFallback) ? { focusFallback } : {}),
    ...(typeof focusChild === 'string' && /^[a-z_]{1,32}$/.test(focusChild) ? { focusChild } : {}),
    ...(focusFact === 'focus_backend_disabled' ? { focusFact } : {}),
    ...(Number.isSafeInteger(tSpawnMs) && tSpawnMs >= 0 ? { tSpawnMs } : {}),
    ...(Number.isSafeInteger(tKeyMs) && tKeyMs >= 0 ? { tKeyMs } : {}),
    // FOCUS3: why a focus refusal failed, from this finite set only.
    ...(['other_app_front', 'covered', 'not_key', 'tab_not_current', 'unknown'].includes(focusReason) ? { focusReason } : {}),
    ...(typeof keyWindowIsTarget === 'boolean' ? { keyWindowIsTarget } : {}),
    // FOCUS4: the activation skipped AX main/raise because the AX window list did not hold the target (diagnostic).
    ...(typeof axWindowMissing === 'boolean' ? { axWindowMissing } : {}),
    // FOCUS4 amendment A: the activation sent Chrome's `activate` Apple Event because Chrome was not frontmost.
    ...(focusAppleActivate === true ? { focusAppleActivate } : {}),
    // PERM1 (ruling 5): a Chrome popup above the target and what was done about it; how type_text's destination was
    // established and its probe. Explicit finite sets and a bounded count only: never a label, text, URL or title.
    ...(['permission', 'translate', 'indicator', 'js_dialog', 'unknown'].includes(popupKind) ? { popupKind } : {}),
    ...(['none', 'allow', 'dismiss', 'observe'].includes(popupAction) ? { popupAction } : {}),
    ...(['not_sent', 'sent', 'unknown'].includes(popupDelivery) ? { popupDelivery } : {}),
    ...(['cleared', 'remains', 'changed', 'unknown'].includes(popupResult) ? { popupResult } : {}),
    ...(['ordinary', 'probe', 'image', 'unknown'].includes(destinationEvidence) ? { destinationEvidence } : {}),
    ...(['not_used', 'landed', 'not_landed', 'unknown', 'prohibited', 'unavailable', 'no_hold'].includes(probeResult) ? { probeResult } : {}),
    ...(Number.isSafeInteger(probeChars) && probeChars >= 0 && probeChars <= 2 ? { probeChars } : {}),
    // STUCK1: the stale keys released inside the hold, finite key names only (never the layout's character).
    ...(stuckKeyClearedValue(stuckKeyCleared) ? { stuckKeyCleared } : {}),
    // CLOSE1: why a close_tab refusal counted the tab as taken over, finite words only.
    ...(takeoverWhyValue(takeoverWhy) ? { takeoverWhy } : {}),
    // SMALL5: select_failed's branch, from this finite set only.
    ...(SELECT_FAIL_REASONS.includes(selectFailReason) ? { selectFailReason } : {}),
    // DIAG1: dialog_probe_unknown's failure site, its AX rescans (0–4) and last AXError code, and the native read point
    // the dialog CLI's catch merged; type_text's failed check. Finite words and bounded integers only.
    ...(DIALOG_PROBE_POINTS.includes(dialogProbePoint) ? { dialogProbePoint } : {}),
    ...(Number.isInteger(axRetries) && axRetries >= 0 && axRetries <= 4 ? { axRetries,
      ...(Number.isInteger(axError) && axError >= -25212 && axError <= -25200 ? { axError } : {}) } : {}),
    ...(nativeReadPairValid(nativeReadPoint, nativeReadReason) ? { nativeReadPoint, nativeReadReason } : {}),
    ...(TYPE_FAIL_REASONS.includes(typeFailReason) ? { typeFailReason } : {}),
    // FIELDFIX1: an input_held refusal's readings: finite key names, words and bounded ms / counts only (index.js noteHeldDiag).
    ...(code === 'input_held' ? {
      ...(stuckKeyClearedValue(heldKeys) ? { heldKeys } : {}),
      ...(['down', 'up', 'mixed'].includes(heldCombined) ? { heldCombined } : {}),
      ...(boundedInt(heldButtons, 32) ? { heldButtons } : {}),
      ...(boundedInt(heldHidDownMs, 86_400_000) ? { heldHidDownMs } : {}),
      ...(boundedInt(heldCombinedDownMs, 86_400_000) ? { heldCombinedDownMs } : {}),
      ...(boundedInt(heldOwnMs, 86_400_000) ? { heldOwnMs } : {}),
      ...(['same', 'other', 'none', 'unknown'].includes(heldSeen) ? { heldSeen } : {}),
      ...(boundedInt(heldGapMs, 86_400_000) ? { heldGapMs } : {}),
      ...(['skipped', 'cleared', 'failed'].includes(heldClear) ? { heldClear } : {}) } : {}),
    // FIELDFIX1: a target_offscreen refusal's wheel loop: why it stopped (closed words) and the bursts / notches it sent.
    ...(code === 'target_offscreen' && SCROLL_REASONS.includes(scrollReason) ? { scrollReason,
      ...(boundedInt(scrollBursts, 64) ? { scrollBursts } : {}), ...(boundedInt(scrollNotches, 2000) ? { scrollNotches } : {}) } : {}),
    // DIALOGDIAG1: the native dialog check's closed facts, for its own refusal only (dialogDiagFields).
    ...dialogDiagFields({ code, stage, dialogProbePoint, systemDialogFrom, dialogFinalReason, dialogAmbiguity, dialogCounts,
      dialogCandSubrole, dialogCandSize, dialogCandRoles, dialogCandRole, dialogPassiveFail }),
    // FIELDFIX1: the failed read of a read-stopped scan, or of the unreadable strip a call went on past (dialogReadFields).
    ...dialogReadFields({ code, stage, dialogProbePoint, systemDialogFrom, dialogQuiet, dialogReadAt, dialogReadStatus, dialogReadDepth,
      dialogQuietFail }),
    // SYSDLG7: the allowlisted owner of the macOS system prompt a system_dialog refusal names, on that refusal only.
    ...(code === 'system_dialog' && SYSTEM_DIALOG_OWNERS.includes(systemDialogOwner) ? { systemDialogOwner } : {}),
    // SYSDLG7 r2: the code that refusal replaced (its probe diagnostics stay on the row as for that code).
    ...(code === 'system_dialog' && SYSTEM_DIALOG_FROM.includes(systemDialogFrom) ? { systemDialogFrom } : {}),
    // BREAKER1: the code a repeat_blocked refusal saw repeated, on that refusal only (an identifier, as firstErrorCode).
    ...(code === 'repeat_blocked' && typeof repeatedCode === 'string' && /^[a-z_]{1,64}$/.test(repeatedCode) ? { repeatedCode } : {}),
    // BLOCKER1: what was in the way (a refusal), or which of Chrome's own windows a call went on past (ok: CHROME_OWN_BLOCKERS).
    ...(BLOCKERS.includes(blocker) && (!ok || CHROME_OWN_BLOCKERS.includes(blocker)) ? { blocker } : {}),
    ...(Number.isFinite(queueMs) && queueMs >= 0 ? { queueMs: Math.round(queueMs) } : {}),
    ...(Number.isFinite(idleWaitMs) && idleWaitMs >= 0 ? { idleWaitMs: Math.round(idleWaitMs) } : {}),
    ...(Number.isFinite(captureMs) && captureMs >= 0 ? { captureMs: Math.round(captureMs) } : {}),
    ...(Number.isFinite(ocrMs) && ocrMs >= 0 ? { ocrMs: Math.round(ocrMs) } : {}),
    // OCR1: fixed words and bounded integers only (definitions: src/ocr-job.js); never OCR text.
    ...(['ok', 'failed', 'timeout', 'busy'].includes(ocrStatus) ? { ocrStatus } : {}),
    // FASTREAD1: read_page served a screen read because Chrome did not answer its read eval (a served reply: ok true).
    ...(ok && readTier === 'screen_no_answer' ? { readTier } : {}),
    ...(Number.isSafeInteger(ocrHelperMs) && ocrHelperMs >= 0 && ocrHelperMs <= 600_000 ? { ocrHelperMs } : {}),
    ...(Number.isSafeInteger(ocrGapMs) && ocrGapMs >= 0 && ocrGapMs <= 2_592_000_000 ? { ocrGapMs } : {}),
    ...(['real', 'warm', 'none', 'invalid'].includes(ocrGapFrom) ? { ocrGapFrom } : {}),
    ...(Number.isSafeInteger(ocrPrevMs) && ocrPrevMs >= 0 && ocrPrevMs <= 600_000 ? { ocrPrevMs } : {}),
    ...(Number.isSafeInteger(ocrOverlap) && ocrOverlap >= 0 && ocrOverlap <= 99 ? { ocrOverlap } : {}),
    ...(Number.isFinite(typedChars) && typedChars >= 0 ? { typedChars: Math.round(typedChars) } : {}),
    ...(Number.isFinite(charsPerSec) && charsPerSec >= 0 ? { charsPerSec: Math.round(charsPerSec * 100) / 100 } : {}),
    // ROUTINE1: a finished routine's requested-input delivery and its steps' finite facts (routineStepFacts; ≤ 50 steps).
    ...(ROUTINE_DELIVERY.includes(routineDelivery) ? { routineDelivery } : {}),
    ...routineStepsField(routineSteps),
    // TIER1: an open's decided tier, its reason and the tier served (open_tab, site_flow's open), and open_tab's why hint.
    ...(['open_tab', 'site_flow'].includes(tool) && TIERS.includes(tier) && TIER_REASONS.includes(tierReason) && TIERS.includes(tierServed)
      ? { tier, tierReason, tierServed } : {}),
    ...(tool === 'open_tab' && OPEN_WHY.includes(openWhy) ? { openWhy } : {}),
    // HEADLESS2 (design §3.7): a page call served by MyChrome's headless browser, an auto_close of an idle headless tab
    // (tierServed 'headless' alone); an open that moved from headless (tierFrom), why it moved or did not go headless
    // (escalation), and a browser start the call waited for (ms). Closed words and a bounded integer only.
    ...(!['open_tab', 'site_flow'].includes(tool) && HEADLESS_ROW_TOOLS.includes(tool) && tierServed === 'headless' ? { tierServed } : {}),
    ...(['open_tab', 'site_flow', 'click', 'click_at', 'type_text', 'press_key', 'select_option', 'read_page', 'wait_for_user'].includes(tool) &&
      tierFrom === 'headless' ? { tierFrom } : {}),
    ...(HEADLESS_ROW_TOOLS.includes(tool) && ESCALATIONS.includes(escalation) ? { escalation } : {}),
    ...(['open_tab', 'site_flow'].includes(tool) && Number.isSafeInteger(browserStartMs) && browserStartMs >= 0 && browserStartMs <= 60_000 ? { browserStartMs } : {}),
    // CATALOG1: a site_flow call's finite facts (flowFields).
    ...flowFields({ tool, flowAction, flowRoute, flowSteps, flowRows, flowSiteCount, flowPages, flowComplete, flowStale }),
    // FASTPATH2: select_option / type_text's input lane and why, closed words only (src/input-lane.js); never a URL or value.
    ...(SCRIPT_TOOLS.includes(tool) && LANES.includes(lane) && LANE_REASONS.includes(laneReason) ? { lane, laneReason } : {}),
    ...(['sent', 'not_sent', 'unknown'].includes(inputDelivery) ? { inputDelivery } : {}) };
}

export function logActivity(rec, env = process.env) {
  if (NOT_LOGGED.has(rec.tool) || (Object.hasOwn(ROW_ONLY, rec.tool) && rec.code !== ROW_ONLY[rec.tool]) || !get('activityLog', env)) return false;
  const p = activityPath(env);
  try {
    mkdirSync(path.dirname(p), { recursive: true });
    appendFileSync(p, JSON.stringify(activityRecord(rec)) + '\n', { mode: 0o600 });
    try { chmodSync(p, 0o600); } catch {}
    let size = 0;
    try { size = statSync(p).size; } catch {}
    if (size > ACTIVITY_MAX_BYTES) rotateActivity(p);
    return true;
  } catch { return false; }
}

/**
 * Rename, never rewrite: several servers append to the log, and a read-trim-rename would drop the lines
 * another one appended meanwhile (Codex/Fable r13 B). A line appended during the rename lands in one file
 * or the other. One server rotates at a time (a lock directory; one left by a crash is taken after 10 s).
 */
function rotateActivity(p) {
  const lock = `${p}.lock`;
  try { mkdirSync(lock); } catch {
    try { if (Date.now() - statSync(lock).mtimeMs < 10_000) return; rmSync(lock, { recursive: true, force: true }); mkdirSync(lock); } catch { return; }
  }
  try {
    let size = 0;
    try { size = statSync(p).size; } catch {}
    if (size > ACTIVITY_MAX_BYTES) renameSync(p, activityOldPath(p));
  } catch {} finally { try { rmSync(lock, { recursive: true, force: true }); } catch {} }
}
