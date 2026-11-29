/**
 * CATALOG1 (docs/catalog1-design.md §1, §6): one site element catalog per site, kept on this Mac only:
 * <settings dir>/catalogs/<site key>.json (CHROME_BRIDGE_CATALOGS_DIR overrides), directory 0700, file 0600, never through
 * a symlink, owned by this user. A catalog names what the site itself shows (filter labels, option labels, the site's own
 * option codes and URL parameter names) and how each entry was checked; it never holds a value the user chose (a price, a
 * size, a search text), an account's data, a coordinate, a marker, a selector or a result row.
 *
 * Writes: inside a PID-verified symlink lock (copied from src/routines.js createRoutineStore: locked / dead / owner, wait
 * at most 5 s), the file is read again, the caller's entry-level change is applied to that fresh copy, the whole catalog
 * is validated, the previous version is kept as <key>.json.prev, and the new one is written atomically (temporary file,
 * fsync, rename, directory fsync). Reads take no lock: a rename is atomic, so a reader sees the old or the new file, never
 * half of one. Two agents changing different entries therefore never lose each other's change (§6.1).
 *
 * Validation: a closed Ajv schema (the options of src/validate.js AJV_OPTIONS: no coercion, no defaults, no removal,
 * strict keywords) plus the limits of §1.4 and the secret rules: every label, name and code passes literalSecret, every
 * URL parameter name passes secretName (both copied from fix/b8-store8 src/site-script-schema.js, STORE8 r2, with
 * attribution below). A file that fails is `catalog_corrupt` (never repaired into meaning); a newer `format` is read-only
 * (`catalog_format_newer`).
 */
import Ajv from 'ajv';
import { constants } from 'node:fs';
import { mkdir, lstat, open, rename, unlink, symlink, readlink, rmdir, readdir } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { settingsPath } from './settings.js';
import { AJV_OPTIONS } from './validate.js';
import { siteOf } from './site-route.js';

export const CATALOG_FORMAT = 1;
export const CATALOG_LIMITS = Object.freeze({ bytes: 512 * 1024, sites: 200, surfaces: 8, entries: 64, openers: 32, commits: 16,
  options: 400, groups: 32, string: 160, checks: 3, words: 8, path: 512 });
export const CATALOG_ERRORS = Object.freeze(['catalog_corrupt', 'catalog_format_newer', 'catalog_unsafe', 'catalog_unreadable',
  'catalog_busy', 'catalog_conflict', 'catalog_capacity', 'catalog_too_large', 'catalog_bad_key', 'catalog_invalid']);
/** Why an entry was marked stale (§2.4); `marked`: the agent said so (site_flow mark). */
export const STALE_CODES = Object.freeze(['target_missing', 'target_ambiguous', 'scope_missing', 'state_unreadable', 'mismatch', 'marked']);
/** One URL check's outcome (§4.2). */
export const CHECK_RESULTS = Object.freeze(['matched', 'zero_results', 'no_effect', 'param_dropped', 'mismatch', 'effect_only', 'count_unknown']);
export const ID_RE = /^[a-z0-9][a-z0-9_]{0,47}$/;
const FILE_KEY = /^[a-z0-9][a-z0-9.-]{0,252}$/;
const RETIRE_COUNT = 3, RETIRE_MS = 30 * 86_400_000;

export class CatalogError extends Error {
  constructor(code, detail) { super(code); this.code = code; if (detail) this.detail = detail; }
}
const fail = (code, detail) => { throw new CatalogError(code, detail); };
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const plain = v => v !== null && typeof v === 'object' && !Array.isArray(v);

/* ------------------------------------------------------------------ secret rules (copied, with attribution) */
// Copied from fix/b8-store8 src/site-script-schema.js (STORE8, batch 8; there "kept byte-identical to src/routines.js"):
// SENSITIVE, SECRET_KEY, hasSecret, BEARER, SECRET_WORDS, literalSecret, nameWords, secretName. Not merged from that branch.
const SENSITIVE = /password|passcode|one[\s_-]*time|verification[\s_-]*code|security[\s_-]*code|captcha|api[\s_-]*key|access[\s_-]*token|secret|验证码|密码/i;
const SECRET_KEY = /^(?:token|access[-_]?token|refresh[-_]?token|secret|password|passcode|otp|code|auth|authorization|session|sessionid|reset|reset[-_]?password)$/i;
const hasSecret = value => /[\w.+-]+@[\w.-]+\.[a-z]{2,}/i.test(value) || /\d{6,}/.test(value)
  || /\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)?\b/.test(value)
  || /(?:token|secret|password|authorization|otp|code)\s*[:=]\s*\S+/i.test(value)
  || /\b(?=[A-Za-z0-9_-]{24,}\b)(?=[A-Za-z0-9_-]*[0-9])[A-Za-z0-9_-]+\b/.test(value);
const BEARER = /\bbearer\s+\S{8,}/i;
const SECRET_WORDS = /^(?:token|secret|password|passwd|pwd|passcode|pin|otp|totp|mfa|2fa|code|auth|authorization|session|sessionid|cookie|csrf|xsrf|bearer|jwt|credential|credentials|apikey|cvv|cvc|captcha|reset)$/i;
/** True when a string holds a literal secret (an email, a long number, a token, `key=value`, a bearer credential). */
export const literalSecret = value => typeof value === 'string' && (hasSecret(value) || BEARER.test(value));
export const nameWords = name => String(name).replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
  .replace(/([A-Za-z])([0-9])/g, '$1 $2').replace(/([0-9])([A-Za-z])/g, '$1 $2').split(/[\s_\-.~]+/).filter(Boolean).map(w => w.toLowerCase());
/** True when a parameter / query key names a secret (STORE8 r2): the name, its words and their spaced and joined forms. */
export function secretName(name) {
  if (typeof name !== 'string') return true;
  const words = nameWords(name), spaced = words.join(' '), joined = words.join('');
  return [name, spaced, joined].some(form => SECRET_KEY.test(form) || SENSITIVE.test(form) || SECRET_WORDS.test(form))
    || words.some(word => SECRET_KEY.test(word) || SECRET_WORDS.test(word));
}
/* ------------------------------------------------------------------ end of the copied block */

/** A URL parameter name the catalog may hold: a plain identifier that names no secret. */
export const PARAM_RE = /^[A-Za-z][A-Za-z0-9_.[\]-]{0,63}$/;
export const validParam = name => typeof name === 'string' && PARAM_RE.test(name) && !secretName(name);
/** A site's own option code (`L`, `DT3`, `ENTIRE`): short, plain, no secret. */
export const CODE_RE = /^[A-Za-z0-9_.~:+-]{1,64}$/;
export const validCode = code => typeof code === 'string' && CODE_RE.test(code) && !literalSecret(code);

/* ------------------------------------------------------------------ schema */

const ISO = { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}(?:\\.\\d{3})?Z$' };
const REV = { type: 'integer', minimum: 0, maximum: 1_000_000_000 };
const STR = { type: 'string', minLength: 1, maxLength: CATALOG_LIMITS.string };
const IDS = { type: 'string', pattern: ID_RE.source };
const COUNT = { type: 'integer', minimum: 0, maximum: 1_000_000 };
const STAMPS = { seen_at: ISO, verified_at: ISO, verified_by: { enum: ['click', 'url'] }, stale_at: ISO,
  stale_code: { enum: STALE_CODES }, stale_count: COUNT, slow_count: COUNT, retired: { type: 'boolean' }, added_rev: REV, updated_rev: REV };
const obj = (properties, required = []) => ({ type: 'object', additionalProperties: false, properties, ...(required.length ? { required } : {}) });
const map = (value, max) => ({ type: 'object', maxProperties: max, propertyNames: { pattern: ID_RE.source }, additionalProperties: value });
const TARGET = obj({ role: { type: 'string', pattern: '^[a-z][a-z-]{0,39}$' }, name: STR, tag: { type: 'string', pattern: '^[a-z][a-z0-9-]{0,39}$' },
  testId: { type: 'string', pattern: '^[A-Za-z0-9_.:-]{1,80}$' }, id: { type: 'string', pattern: '^[A-Za-z0-9_.:-]{1,80}$' } }, ['role', 'name']);
const CHECK = obj({ at: ISO, result: { enum: CHECK_RESULTS } }, ['at', 'result']);
const URL_PARAM = obj({ param: { type: 'string', pattern: PARAM_RE.source }, status: { enum: ['verified', 'unverified', 'rejected'] },
  evidence: { enum: ['title', 'chips', 'control_state'] }, value_rule: { enum: ['label_code', 'option_code'] },
  multi: { enum: ['verified', 'unverified'] }, multi_style: { enum: ['repeat', 'comma'] },
  checked_at: ISO, verified_at: ISO, checks: { type: 'array', maxItems: CATALOG_LIMITS.checks, items: CHECK } }, ['param', 'status', 'checks']);
const RANGE_URL = obj({ min: URL_PARAM, max: URL_PARAM });
const OPTION = obj({ label: STR, target: TARGET, state: { enum: ['checked', 'pressed', 'selected', 'expanded', null] },
  url_value: { type: 'string', pattern: CODE_RE.source }, ...STAMPS }, ['label']);
const CONTROL = obj({ target: TARGET, input: { enum: ['type_replace', 'select'] }, ...STAMPS }, ['target']);
const EFFECT = obj({ dialog: STR, expanded: { type: 'boolean' }, appears: TARGET, gone_dialog: STR, results: { enum: ['changes'] } });
const OPENER = obj({ target: TARGET, within: IDS, effect: EFFECT, ...STAMPS }, ['target']);
const GROUP = obj({ label: STR, opener: IDS, select_all: OPTION, options: map(OPTION, CATALOG_LIMITS.options), ...STAMPS }, ['label', 'options']);
const ENTRY = obj({
  label: STR, kind: { enum: ['single', 'multi', 'range', 'text'] }, path: { type: 'array', maxItems: 8, items: IDS },
  scope: obj({ anchor: STR, within: IDS }), apply: IDS, semantics: { enum: ['unknown', 'at_least', 'exact'] },
  unit: STR, format: { enum: ['integer', 'number'] }, max_choose: { type: 'integer', minimum: 1, maximum: 30 },
  options: map(OPTION, CATALOG_LIMITS.options), groups: map(GROUP, CATALOG_LIMITS.groups), min: CONTROL, max: CONTROL,
  url: { anyOf: [{ type: 'null' }, URL_PARAM, RANGE_URL] }, ...STAMPS }, ['label', 'kind']);
const COMMIT = obj({ target: TARGET, within: IDS, class: { enum: ['apply', 'commit'] }, effect: EFFECT, ...STAMPS }, ['target', 'class']);
const RESULTS = obj({
  count: obj({ in: { enum: ['headings', 'title', 'text'] }, words: { type: 'array', minItems: 1, maxItems: CATALOG_LIMITS.words, items: STR } }, ['in', 'words']),
  list: obj({ anchor: { enum: ['count'] }, item: obj({ tag: { type: 'string', pattern: '^[a-z][a-z0-9-]{0,39}$' }, role: { type: 'string', pattern: '^[a-z][a-z-]{0,39}$' } }),
    per_page: { type: 'integer', minimum: 1, maximum: 500 }, fields: { type: 'array', maxItems: 20, items: { type: 'string', pattern: '^[a-z_]{1,32}$' } } }),
  applied: obj({ in: { enum: ['title', 'chips', 'headings'] } }, ['in']),
  pager: obj({ next: TARGET, url: URL_PARAM }),
  baseline: obj({ count: COUNT, at: ISO }, ['count', 'at']),
  ...STAMPS });
const SURFACE = obj({ label: STR, match: obj({ origin: { type: 'string', maxLength: 300 }, path: { type: 'string', maxLength: CATALOG_LIMITS.path } }, ['origin', 'path']),
  start_url: { type: 'string', maxLength: 1024 }, openers: map(OPENER, CATALOG_LIMITS.openers), entries: map(ENTRY, CATALOG_LIMITS.entries),
  commits: map(COMMIT, CATALOG_LIMITS.commits), results: RESULTS, added_rev: REV, updated_rev: REV }, ['match', 'start_url', 'openers', 'entries', 'commits']);
const CATALOG = obj({ format: { type: 'integer', minimum: 1 }, site: { type: 'string', pattern: FILE_KEY.source }, rev: REV,
  created_at: ISO, updated_at: ISO, surfaces: map(SURFACE, CATALOG_LIMITS.surfaces) }, ['format', 'site', 'rev', 'created_at', 'updated_at', 'surfaces']);

const ajv = new Ajv({ ...AJV_OPTIONS });
const schemaCheck = ajv.compile(CATALOG);

/** An origin the catalog may name: http(s), no credentials, no path. */
export function cleanOrigin(value) {
  if (typeof value !== 'string') return null;
  try { const u = new URL(value); return ['http:', 'https:'].includes(u.protocol) && !u.username && !u.password && u.origin === value ? value : null; }
  catch { return null; }
}
/** A surface path (a prefix match, §1.1): no query, no fragment, no secret-looking segment. */
export function cleanSurfacePath(value) {
  if (typeof value !== 'string' || !value.startsWith('/') || value.startsWith('//') || value.length > CATALOG_LIMITS.path || /[?#\\\s\u0000-\u001f\u007f%]/.test(value)) return null;
  let previous = false;
  for (const part of value.split('/')) {
    if (previous || literalSecret(part)) return null;
    previous = SECRET_KEY.test(part);
  }
  return value;
}
/** The catalog's text fields, walked: every one must be free of a literal secret. */
function textProblems(value, at = '') {
  const out = [];
  const walk = (v, p) => {
    if (typeof v === 'string') { if (literalSecret(v)) out.push(p); return; }
    if (Array.isArray(v)) { v.forEach((x, i) => walk(x, `${p}.${i}`)); return; }
    if (plain(v)) for (const [k, x] of Object.entries(v)) { if (literalSecret(k)) out.push(`${p}.<key>`); walk(x, p ? `${p}.${k}` : k); }
  };
  walk(value, at);
  return out;
}

/** The whole catalog, or catalog_corrupt (format newer: catalog_format_newer). `key`: the file's site key, when known. */
export function validateCatalog(data, key = null) {
  if (plain(data) && Number.isSafeInteger(data.format) && data.format > CATALOG_FORMAT) fail('catalog_format_newer');
  if (!schemaCheck(data)) fail('catalog_corrupt', 'schema');
  if (data.format !== CATALOG_FORMAT || (key && data.site !== key)) fail('catalog_corrupt', 'site');
  if (textProblems(data).length) fail('catalog_corrupt', 'secret');
  for (const [sid, s] of Object.entries(data.surfaces)) {
    const origin = cleanOrigin(s.match.origin);
    if (!origin || !cleanSurfacePath(s.match.path) || siteOf(origin + '/')?.key !== data.site) fail('catalog_corrupt', `surface ${sid}`);
    let start;
    try { start = new URL(s.start_url); } catch { fail('catalog_corrupt', 'start_url'); }
    if (start.origin !== origin || start.search || start.hash || start.username || start.password || !cleanSurfacePath(start.pathname)) fail('catalog_corrupt', 'start_url');
    const openers = new Set(Object.keys(s.openers)), commits = new Set(Object.keys(s.commits));
    for (const o of Object.values(s.openers)) if (o.within && !openers.has(o.within)) fail('catalog_corrupt', 'within');
    for (const c of Object.values(s.commits)) if (c.within && !openers.has(c.within)) fail('catalog_corrupt', 'within');
    for (const e of Object.values(s.entries)) {
      if ((e.path ?? []).some(p => !openers.has(p)) || (e.scope?.within && !openers.has(e.scope.within)) || (e.apply && !commits.has(e.apply))) fail('catalog_corrupt', 'reference');
      let options = Object.keys(e.options ?? {}).length;
      for (const g of Object.values(e.groups ?? {})) { options += Object.keys(g.options).length; if (g.opener && !openers.has(g.opener)) fail('catalog_corrupt', 'reference'); }
      if (options > CATALOG_LIMITS.options) fail('catalog_corrupt', 'options');
      const range = e.kind === 'range';
      if (e.url) {
        const isRange = !Object.hasOwn(e.url, 'param');
        if (isRange !== range) fail('catalog_corrupt', 'url');
        for (const u of isRange ? [e.url.min, e.url.max].filter(Boolean) : [e.url]) if (secretName(u.param)) fail('catalog_corrupt', 'param');
      }
      for (const o of allOptions(e)) if (o.url_value !== undefined && !validCode(o.url_value)) fail('catalog_corrupt', 'code');
    }
    if (s.results?.pager?.url && secretName(s.results.pager.url.param)) fail('catalog_corrupt', 'param');
  }
  return data;
}
/** Every option of an entry: its own, then each group's (and the group's select-all control). */
export function allOptions(entry) {
  const out = Object.values(entry?.options ?? {});
  for (const g of Object.values(entry?.groups ?? {})) out.push(...Object.values(g.options));
  return out;
}
/** [id, option, group id|null] for each option of an entry. */
export function optionEntries(entry) {
  const out = Object.entries(entry?.options ?? {}).map(([id, o]) => [id, o, null]);
  for (const [gid, g] of Object.entries(entry?.groups ?? {})) for (const [id, o] of Object.entries(g.options)) out.push([id, o, gid]);
  return out;
}

/* ------------------------------------------------------------------ merge rules (§6.1) */

export const iso = t => new Date(t).toISOString();
const later = (a, b) => !b || (a && Date.parse(a) > Date.parse(b));
/** A verification: newer wins; it clears an older stale mark. */
export function stampVerified(node, at, by, rev) {
  if (!plain(node)) return false;
  if (!later(at, node.verified_at) && node.verified_at) return false;
  node.verified_at = at; node.verified_by = by;
  if (node.stale_at && Date.parse(node.stale_at) <= Date.parse(at)) { delete node.stale_at; delete node.stale_code; node.stale_count = 0; delete node.retired; }
  if (rev != null) node.updated_rev = rev;
  return true;
}
/** A stale mark: never over a newer verification (stale_at < verified_at is ignored); three marks or thirty days retire it. */
export function stampStale(node, at, code, rev) {
  if (!plain(node) || !STALE_CODES.includes(code)) return false;
  if (node.verified_at && Date.parse(node.verified_at) > Date.parse(at)) return false;
  // stale_at stays the first mark of this stale spell (a verification clears it), so "stale for 30 days" is measurable.
  if (!node.stale_at) { node.stale_at = at; node.stale_count = 0; }
  node.stale_count = (node.stale_count ?? 0) + 1;
  node.stale_code = code;
  if (node.stale_count >= RETIRE_COUNT || Date.parse(at) - Date.parse(node.stale_at) >= RETIRE_MS) node.retired = true;
  if (rev != null) node.updated_rev = rev;
  return true;
}
/** One URL check, the last three kept in time order. */
export function pushCheck(url, at, result) {
  if (!plain(url) || !CHECK_RESULTS.includes(result)) return;
  url.checks = [...(url.checks ?? []), { at, result }].sort((a, b) => Date.parse(a.at) - Date.parse(b.at)).slice(-CATALOG_LIMITS.checks);
  url.checked_at = at;
}
/** capture's base_rev (§6.1): a node changed by someone else since the caller read it is a conflict. */
export function checkBase(node, baseRev) {
  if (baseRev == null || !plain(node)) return;
  if (Number.isSafeInteger(node.updated_rev) && node.updated_rev > baseRev) fail('catalog_conflict');
}

/* ------------------------------------------------------------------ the store */

function defaultDir() {
  const selected = process.env.CHROME_BRIDGE_CATALOGS_DIR;
  if (selected === '~') return os.homedir();
  if (selected?.startsWith('~/')) return path.join(os.homedir(), selected.slice(2));
  return selected || path.join(path.dirname(settingsPath()), 'catalogs');
}
export const catalogsDir = () => path.resolve(defaultDir());
/** The catalog's file key for a URL or host key: the site key (hostKey, eTLD+1) when it is a plain file name. */
export function catalogKey(urlOrKey) {
  const key = typeof urlOrKey === 'string' && /^https?:\/\//i.test(urlOrKey) ? siteOf(urlOrKey)?.key : urlOrKey;
  return typeof key === 'string' && FILE_KEY.test(key) && !key.includes('..') ? key : null;
}
/** A new, empty catalog for a site key. */
export function emptyCatalog(key, t) {
  return { format: CATALOG_FORMAT, site: key, rev: 0, created_at: iso(t), updated_at: iso(t), surfaces: {} };
}

/** The store: `read`, `summary`, `transaction` (the one write path), `markStale`, `list`, `remove`. */
export function createCatalogStore({ dir = catalogsDir(), now = Date.now } = {}) {
  dir = path.resolve(dir);
  const fileOf = key => path.join(dir, `${key}.json`);
  const keyOrFail = key => catalogKey(key) ?? fail('catalog_bad_key');
  const tails = new Map();
  async function prepare() {
    await mkdir(dir, { recursive: true, mode: 0o700 });
    const s = await lstat(dir);
    if (!s.isDirectory() || (process.getuid && s.uid !== process.getuid()) || (s.mode & 0o077)) fail('catalog_unsafe');
  }
  async function readFile(file, key) {
    let handle;
    try { handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW); }
    catch (e) { if (e.code === 'ENOENT') return null; if (e.code === 'ELOOP') fail('catalog_unsafe'); fail('catalog_unreadable'); }
    try {
      const st = await handle.stat();
      // nlink 0: a writer renamed the next version over this one after we opened it (reads take no lock, §6.1): the open
      // file is the complete older version. Only a second link (another name for the same file) is unsafe.
      if (!st.isFile() || st.nlink > 1 || (st.mode & 0o077) || (process.getuid && st.uid !== process.getuid())) fail('catalog_unsafe');
      if (st.size > CATALOG_LIMITS.bytes) fail('catalog_corrupt', 'size');
      let value;
      try { value = JSON.parse(await handle.readFile('utf8')); } catch { fail('catalog_corrupt', 'json'); }
      return validateCatalog(value, key);
    } finally { await handle.close(); }
  }
  async function writeAtomic(file, text) {
    const temp = path.join(dir, `.${path.basename(file)}-${process.pid}-${randomUUID()}.tmp`);
    let handle;
    try {
      handle = await open(temp, 'wx', 0o600);
      await handle.writeFile(text);
      await handle.sync();
      await handle.close(); handle = null;
      await rename(temp, file);
      const directory = await open(dir, constants.O_RDONLY);
      try { await directory.sync(); } finally { await directory.close(); }
    } finally { if (handle) await handle.close(); await unlink(temp).catch(e => { if (e.code !== 'ENOENT') throw e; }); }
  }
  // The lock: copied from src/routines.js createRoutineStore (owner / dead / locked), one lock file per site.
  const integer = (v, lo, hi) => Number.isSafeInteger(v) && v >= lo && v <= hi;
  const owner = async lock => { try { return await readlink(lock); } catch { return null; } };
  const dead = value => {
    const match = /^(\d+):[0-9a-f-]{36}$/i.exec(value ?? '');
    if (!match || !integer(Number(match[1]), 1, 2147483647)) return false;
    try { process.kill(Number(match[1]), 0); return false; } catch (e) { return e.code === 'ESRCH'; }
  };
  async function locked(key, fn) {
    await prepare();
    const lock = path.join(dir, `.${key}.lock`), recovery = path.join(dir, `.${key}.recovery`);
    const token = `${process.pid}:${randomUUID()}`, until = Date.now() + 5000;
    for (;;) {
      try { await symlink(token, lock); break; } catch (e) { if (e.code !== 'EEXIST') throw e; }
      if (dead(await owner(lock))) {
        let claimed = false;
        try { await mkdir(recovery, { mode: 0o700 }); claimed = true; if (dead(await owner(lock))) await unlink(lock); }
        catch (e) { if (!['EEXIST', 'ENOENT'].includes(e.code)) throw e; }
        finally { if (claimed) await rmdir(recovery); }
      }
      if (Date.now() >= until) fail('catalog_busy');
      await pause(5);
    }
    try { return await fn(); }
    finally { if (await owner(lock) === token) await unlink(lock); }
  }
  /**
   * The one write path: `fn(catalog | null, { rev, at })` changes the fresh copy in place (or returns a new catalog for a
   * site with none, `create`) and returns its result; nothing changed (fn returned `{ unchanged: true }` as `changed:false`)
   * writes nothing. Serialised in this process (tail) and across processes (the lock).
   */
  function transaction(key, fn) {
    key = keyOrFail(key);
    const previous = tails.get(key) ?? Promise.resolve();
    const result = previous.then(() => locked(key, async () => {
      const file = fileOf(key), current = await readFile(file, key);
      if (!current) {
        const names = (await readdir(dir).catch(() => [])).filter(n => n.endsWith('.json'));
        if (names.length >= CATALOG_LIMITS.sites) fail('catalog_capacity');
      }
      const t = now(), at = iso(t), rev = (current?.rev ?? 0) + 1;
      const draft = current ? structuredClone(current) : emptyCatalog(key, t);
      const out = await fn(draft, { rev, at, created: !current });
      if (out?.changed === false) return { ...out, rev: current?.rev ?? 0 };
      draft.rev = rev; draft.updated_at = at;
      validateCatalog(draft, key);
      const text = `${JSON.stringify(draft)}\n`;
      if (Buffer.byteLength(text) > CATALOG_LIMITS.bytes) fail('catalog_too_large');
      if (current) await writeAtomic(`${file}.prev`, `${JSON.stringify(current)}\n`);
      await writeAtomic(file, text);
      return { ...out, rev };
    }));
    tails.set(key, result.catch(() => {}));
    return result;
  }
  /** Reads create nothing (site_route's summary is no write): no directory yet means no catalog; a foreign one is unsafe. */
  async function inspect() {
    let s;
    try { s = await lstat(dir); } catch (e) { if (e.code === 'ENOENT') return false; fail('catalog_unreadable'); }
    if (!s.isDirectory() || (process.getuid && s.uid !== process.getuid()) || (s.mode & 0o077)) fail('catalog_unsafe');
    return true;
  }
  return {
    dir, fileOf,
    async read(key) { key = keyOrFail(key); return await inspect() ? readFile(fileOf(key), key) : null; },
    async readPrev(key) { key = keyOrFail(key); return await inspect() ? readFile(`${fileOf(key)}.prev`, key) : null; },
    transaction,
    /** The compact view a site_route reply names (surfaces and rev), or null when the site has no catalog. */
    async summary(key) {
      const c = await this.read(key);
      return c && Object.keys(c.surfaces).length ? { surfaces: Object.keys(c.surfaces), rev: c.rev } : null;
    },
    /** Mark ids stale (`entry`, `entry.option`, `opener:<id>`): §2.5; older than a verification: ignored. */
    markStale(key, surfaceId, ids, code = 'marked') {
      return transaction(key, (c, { rev, at }) => {
        const s = c.surfaces[surfaceId];
        if (!s) fail('catalog_invalid', 'surface');
        const marked = [], ignored = [];
        for (const id of ids) {
          const node = nodeOf(s, id);
          if (!node) { ignored.push(id); continue; }
          (stampStale(node, at, code, rev) ? marked : ignored).push(id);
        }
        return marked.length ? { marked, ignored } : { marked, ignored, changed: false };
      });
    },
    async list() {
      if (!await inspect()) return [];
      return (await readdir(dir)).filter(n => n.endsWith('.json') && FILE_KEY.test(n.slice(0, -5))).map(n => n.slice(0, -5)).sort();
    },
    async remove(key) {
      key = keyOrFail(key);
      return locked(key, async () => {
        for (const f of [fileOf(key), `${fileOf(key)}.prev`]) await unlink(f).catch(e => { if (e.code !== 'ENOENT') throw e; });
        return true;
      });
    },
  };
}
/** The node an id names in a surface: `entry`, `entry.option`, `entry.group.option` (a group's), `opener:<id>`, `commit:<id>`. */
export function nodeOf(surface, id) {
  if (typeof id !== 'string') return null;
  if (id.startsWith('opener:')) return surface.openers[id.slice(7)] ?? null;
  if (id.startsWith('commit:')) return surface.commits[id.slice(7)] ?? null;
  const [entryId, optionId] = id.split('.');
  const entry = Object.hasOwn(surface.entries, entryId) ? surface.entries[entryId] : null;
  if (!entry || optionId === undefined) return entry;
  if (Object.hasOwn(entry.options ?? {}, optionId)) return entry.options[optionId];
  for (const g of Object.values(entry.groups ?? {})) if (Object.hasOwn(g.options, optionId)) return g.options[optionId];
  return null;
}
