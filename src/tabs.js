/**
 * Tabs the agents opened themselves — and only those — get closed when the
 * agents are done with them: open_tab's (registerTab) and the ones an agent's
 * own click on its own tab opened (claimTab, create-only). A tab the user
 * opened is never in this registry, so nothing here can close it. A
 * registered tab the user may have taken over is never closed automatically either.
 *
 * One small file per tab (atomic write, no cross-process contention):
 *   ~/Library/Caches/chrome-bridge-mcp/agent-tabs-v2/<tabId>.json
 *   { tabId, ownerPid, windowId, expectedUrl, openedAt, lastUsed, takenOver, closeBlocked,
 *     agentName?, openedFrom? }
 * agentName (who opened it, for other agents' list_tabs) and openedFrom (the tab whose click
 * opened it) are optional: records of older builds lack them, and those builds keep them when
 * they rewrite a record (every write spreads the record read).
 *
 * Popups (claimTab: a tab the agent's own click opened) are kept as <tabId>.popup.json with
 * `popup: true` (and `proof`, how it is known the clicked page opened it). No sweep ever closes
 * one — not idle, not session end, not owner gone (decideSweep); only close_tab by its owner, with
 * every takeover refusal. The other file name keeps them out of the sight of older builds (they
 * read /^\d+\.json$/ only), which would otherwise close them when idle or orphaned: to those builds
 * a popup is an unregistered tab, which they never close. A <tabId>.json for the same id wins
 * (open_tab's registration overwrites, a claim never does).
 * New opens with incomplete attribution use <tabId>.protected.json. Old sweeps cannot see
 * them; new sweeps always retain them. An original complete observation can resolve their
 * ownershipUncertain state, but their protected filename remains until an explicit guarded close.
 * plus create-only flag files <tabId>.taken.json / <tabId>.blocked.json, so a
 * concurrent read-modify-write of the record (touchTab in another server) can
 * never clear a flag once set. Only forgetTab removes them.
 *
 * The directory differs from the one older server builds use (agent-tabs/):
 * those builds do not know `takenOver` and would close such a tab when it
 * idles. They keep sweeping their own records; this build never touches them.
 *
 * Takeover (sticky): the tab is now in another window, its URL differs from
 * the last URL an agent navigation produced, or a sweep saw it as the active
 * tab of the front window while Chrome was frontmost and no input lock was
 * held. Only noteAgentNavigation moves expectedUrl; touchTab moves lastUsed.
 * There is no grace period: a URL is the agent's only when the agent itself
 * recorded it (open_tab after the load settled, an input action that followed
 * its navigation until it settled). A redirect that lands later marks the tab,
 * which leaks it rather than closing a tab the user may be using (codex2-3).
 * Records written by earlier builds may still carry `agentNavUntil`; it is ignored.
 *
 * Every closing path (sweep, session end, close_tab) goes through closeVerdict
 * and closeAndConfirm: a tab is forgotten only once a fresh listing shows it
 * gone; still there after CLOSE_CONFIRM_MS -> closeBlocked, never retried.
 * For an explicit held close that clock starts at native request entry;
 * other callers retain the original close-request clock.
 * An explicit held close may also settle its own unconfirmed observer from
 * the same guarded native close's definitive receipt and unchanged registry.
 */
import { mkdir, readdir, readFile, writeFile, rename, rm, stat, open, link } from 'node:fs/promises';
import { readFileSync, readdirSync, writeFileSync, renameSync, rmSync, mkdirSync, openSync, fstatSync, statSync, closeSync, existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { LOCK_DIR, STALE_MS, tryInputLock } from './lock.js';
import * as S from './settings.js';

const CACHE = path.join(os.homedir(), 'Library', 'Caches', 'chrome-bridge-mcp');
export const TAB_DIR = process.env.CHROME_BRIDGE_TAB_DIR || path.join(CACHE, 'agent-tabs-v2');
/** Registry of older server builds; read-only here (list_tabs may show it). */
export const LEGACY_TAB_DIR = path.join(CACHE, 'agent-tabs');
/** How long an agent tab may stay unused before a sweep closes it (the menu-bar panel sets it; 0 minutes = never by age). */
export const tabTtlMs = () => { const m = S.get('tabIdleMinutes'); return m > 0 ? m * 60_000 : Infinity; };
export const CLOSE_CONFIRM_MS = 3000;
// Authorization budget for an explicit held close, matching one driver invocation.
// This is not a total tool timeout: the caller still drains preparation, whose
// component timeouts and filesystem IO are unchanged.
export const CLOSE_PREPARE_MS = 25_000;
const CLOSE_POLL_MS = 250;
// Only closeAgentTab can attach this same-call observer capability. Generic
// callbacks (including sweep) cannot promote a closed-shaped return value.
const HELD_CLOSE_OBSERVER = Symbol('heldCloseObserver');
// SWEEP1: only sweepTabs can attach the sweep's close (one tab, its gate, its reservation). A close request is
// written only before SWEEP_PREPARE_MS from the reservation; after it the gate is sealed and nothing is sent. An
// entered request gets SWEEP_SETTLE_MS more for its receipt before the confirmation reads Chrome.
const SWEEP_CLOSE = Symbol('sweepClose');
export const SWEEP_PREPARE_MS = 20_000;
export const SWEEP_SETTLE_MS = 10_000;

const file = (id) => path.join(TAB_DIR, `${id}.json`);
const popupFile = (id) => path.join(TAB_DIR, `${id}.popup.json`);
// Like popup records, protected records are invisible to older sweep schemas.
// They remain protected even after readiness recovers; only an explicit guarded close may remove them.
const protectedFile = (id) => path.join(TAB_DIR, `${id}.protected.json`);
const recFile = (rec) => rec.protected ? protectedFile(rec.tabId) : rec.popup ? popupFile(rec.tabId) : file(rec.tabId);
const protectedRecord = rec => ({ ...rec, protected: true,
  ownershipUncertain: rec.protected === true ? rec.ownershipUncertain !== false : true });
const flagFile = (id, flag) => path.join(TAB_DIR, `${id}.${flag}.json`);
/** A wait_for_user hand-off on this tab (any server): { pending, keepUntil, at, ownerPid }. Its own file, so a
 * concurrent read-modify-write of the record never drops it; older builds do not read it (the name keeps it
 * out of their pattern), but the hand-off also moves lastUsed, which they do honour. */
const handoffFile = (id) => path.join(TAB_DIR, `${id}.handoff.json`);
/** After a hand-off ends its tab is kept this long from any sweep (the user may still be on it: 10-30 19:01). */
export const HANDOFF_GRACE_MS = 10 * 60_000;
/** The longest window noteHandoff is given: wait_for_user caps `minutes` at 10 (index.js waitMinutes, schema maximum). */
export const HANDOFF_MAX_WINDOW_MS = 10 * 60_000;
/** No hand-off record keeps its tab longer than this after it was written (`at`): the longest window plus the grace.
 * A record that claims more, or cannot be read, is uncertain: kept until its file's mtime plus this (handoffHold). */
export const HANDOFF_KEEP_BOUND_MS = HANDOFF_MAX_WINDOW_MS + HANDOFF_GRACE_MS;

function alive(pid) {
  try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; }
}

let TMP_SEQ = 0;
async function put(rec) {
  await mkdir(TAB_DIR, { recursive: true });
  const tmp = `${recFile(rec)}.${process.pid}.${++TMP_SEQ}.tmp`;   // two writes in one process never share it
  // Read from the hand-off and input flag files, never stored here.
  const { handoffRead, handoffKeepUntil, handoffPending, agentInput, agentInputKind, ...stored } = rec;
  await writeFile(tmp, JSON.stringify(stored));
  await rename(tmp, recFile(rec));
}

/** Create-only: the first writer wins, later calls keep the original reason. */
async function setFlag(tabId, flag, info) {
  await mkdir(TAB_DIR, { recursive: true });
  let fh;
  try {
    fh = await open(flagFile(tabId, flag), 'wx');
    await fh.writeFile(JSON.stringify(info));
  } catch (e) {
    if (e.code !== 'EEXIST') throw e;
  } finally {
    await fh?.close();
  }
}

async function readFlag(tabId, flag) {
  try { return JSON.parse(await readFile(flagFile(tabId, flag), 'utf8')); } catch (e) {
    return e.code === 'ENOENT' ? null : {};
  }
}

/** The hand-off file as read, for handoffHold: null only when there is none (ENOENT). Otherwise
 * { ok, keepUntil, at, pending, mtimeMs }: ok = a JSON object was read; mtimeMs null = not even stat worked. */
async function readHandoff(tabId) {
  const f = handoffFile(tabId);
  const uncertain = async () => ({ ok: false, mtimeMs: await stat(f).then(s => s.mtimeMs, () => null) });
  let fh;
  try { fh = await open(f, 'r'); } catch (e) { return e.code === 'ENOENT' ? null : uncertain(); }
  try {
    const { mtimeMs } = await fh.stat();
    let h = null;
    try { h = JSON.parse(await fh.readFile('utf8')); } catch {}
    return h && typeof h === 'object' && !Array.isArray(h)
      ? { ok: true, keepUntil: h.keepUntil, at: h.at, pending: h.pending === true, mtimeMs } : { ok: false, mtimeMs };
  } catch { return uncertain(); } finally { await fh.close().catch(() => {}); }
}

/**
 * What a record's hand-off file (withFlags: handoffRead) means for a sweep at `now`:
 * - null: no hand-off file;
 * - { until }: valid (keepUntil a finite number, at most `at` + HANDOFF_KEEP_BOUND_MS; `now` stands in for a missing,
 *   invalid or later `at`): no sweep closes the tab before `until`, only the idle rule after it;
 * - { until, uncertain: true }: unreadable, corrupt, keepUntil missing, not a number or past the bound: the same,
 *   with `until` = the file's mtime + HANDOFF_KEEP_BOUND_MS;
 * - { skip: true }: not even stat worked: this sweep leaves the tab alone (the next one reads it again).
 */
export function handoffHold(rec, now) {
  const h = rec?.handoffRead;
  if (!h) return null;
  const base = Number.isFinite(h.at) && h.at <= now ? h.at : now;
  if (h.ok && Number.isFinite(h.keepUntil) && h.keepUntil <= base + HANDOFF_KEEP_BOUND_MS) return { until: h.keepUntil };
  return Number.isFinite(h.mtimeMs) ? { until: h.mtimeMs + HANDOFF_KEEP_BOUND_MS, uncertain: true } : { skip: true };
}

async function withFlags(rec) {
  const [taken, blocked, handoff, input] = await Promise.all([readFlag(rec.tabId, 'taken'), readFlag(rec.tabId, 'blocked'), readHandoff(rec.tabId),
    readFlag(rec.tabId, 'input')]);
  const out = { ...rec };
  // Only the hand-off file speaks for a hand-off, only the input flag for agent input: a copy a record write carried is dropped.
  delete out.handoffRead; delete out.handoffKeepUntil; delete out.handoffPending; delete out.agentInput; delete out.agentInputKind;
  if (handoff) out.handoffRead = handoff;
  // SWEEP1 r0: an input flag that cannot be read still counts (unknown -> not closed).
  if (input) Object.assign(out, { agentInput: true, agentInputKind: AGENT_INPUT_KINDS.has(input.kind) ? input.kind : 'unknown' });
  if (taken) Object.assign(out, { takenOver: true, takenOverWhy: taken.why ?? out.takenOverWhy ?? null, takenOverAt: taken.at ?? out.takenOverAt ?? null });
  if (blocked) Object.assign(out, { closeBlocked: true, closeBlockedAt: blocked.at ?? out.closeBlockedAt ?? null });
  return out;
}

/** Same URL for Chrome and for us ("https://a.com" vs "https://a.com/"); the fragment counts. */
export function sameUrl(a, b) {
  if (a == null || b == null) return false;
  const norm = (u) => { try { return new URL(u).href; } catch { return String(u); } };
  return norm(a) === norm(b);
}

/**
 * Whose tabs these are: the session's. Under the hot-swap launcher (src/launcher.js) that is the launcher,
 * which lives as long as the session while workers come and go; otherwise this process.
 */
export const OWNER_PID = Number(process.env.CHROME_BRIDGE_LAUNCHER_PID) || process.pid;

/*
 * SWEEP1: what each server process (worker) of a session is doing, for every server's sweep:
 *   <TAB_DIR>-activity/<ownerPid>.<workerPid>.json  { ownerPid, workerPid, busy (calls under way), plan (an open
 *   task_plan or a held job), at }
 * src/index.js writes it synchronously when a call starts, when it ends (after that call's lastUsed touch) and when its
 * plan or hold changes; the worker removes it when it exits. Beside the registry, not in it: the registry's directory
 * holds only record and flag files. ownerActivity reads it; a sweep reads it before the registry at the send boundary.
 */
const ACTIVITY_DIR = `${TAB_DIR}-activity`;
const LOCAL_ACTIVITY = { busy: 0, plan: false };
const activityFile = () => path.join(ACTIVITY_DIR, `${OWNER_PID}.${process.pid}.json`);

/** This worker's activity (src/index.js). persist false: memory only (an imported module, e.g. a test without isolation). */
export function noteOwnerActivity({ busy = 0, plan = false, persist = true } = {}) {
  LOCAL_ACTIVITY.busy = Number.isSafeInteger(busy) && busy > 0 ? busy : 0;
  LOCAL_ACTIVITY.plan = plan === true;
  if (!persist) return;
  const f = activityFile();
  try {
    mkdirSync(ACTIVITY_DIR, { recursive: true });
    const tmp = `${f}.${++TMP_SEQ}.tmp`;
    writeFileSync(tmp, JSON.stringify({ ownerPid: OWNER_PID, workerPid: process.pid, ...LOCAL_ACTIVITY, at: Date.now() }));
    renameSync(tmp, f);
  } catch {
    // A record that could not be written must not stay behind looking idle: without it other servers defer (unknown).
    try { rmSync(f, { force: true }); } catch {}
  }
}

/** The worker exits: its record goes (a record of a dead worker is ignored anyway). */
export function clearOwnerActivity() { try { rmSync(activityFile(), { force: true }); } catch {} }

/**
 * Is an owner (a session: ownerPid as in the registry) doing anything? Synchronous, so the send boundary reads it
 * with no await. 'active': a live worker has a call under way or an open plan/hold; 'unknown': a live worker's record
 * cannot be read, or the owner is alive with no live worker record (an older build, or one not yet written);
 * 'idle' otherwise. This worker's own state comes from memory.
 */
export function ownerActivity(ownerPid, { isAlive = alive } = {}) {
  const owner = Number(ownerPid);
  if (!Number.isSafeInteger(owner) || owner <= 0) return 'unknown';
  let names;
  try { names = readdirSync(ACTIVITY_DIR); } catch (e) { if (e.code !== 'ENOENT') return 'unknown'; names = []; }
  let live = 0, active = false, unknown = false;
  if (owner === OWNER_PID) { live++; active = LOCAL_ACTIVITY.busy > 0 || LOCAL_ACTIVITY.plan; }
  for (const n of names) {
    const m = /^(\d+)\.(\d+)\.json$/.exec(n);
    if (!m || Number(m[1]) !== owner) continue;
    const worker = Number(m[2]);
    if (owner === OWNER_PID && worker === process.pid) continue;
    if (!isAlive(worker)) continue;   // a worker that is gone has no call under way
    live++;
    try {
      const a = JSON.parse(readFileSync(path.join(ACTIVITY_DIR, n), 'utf8'));
      if (!a || a.ownerPid !== owner || a.workerPid !== worker || !Number.isSafeInteger(a.busy) || a.busy < 0 || typeof a.plan !== 'boolean') unknown = true;
      else if (a.busy > 0 || a.plan) active = true;
    } catch { unknown = true; }   // r1 (A3): gone after enumeration (an exit, a failed publication's cleanup) is unknown too
  }
  if (active) return 'active';
  if (unknown) return 'unknown';
  return live || !isAlive(owner) ? 'idle' : 'unknown';
}

const newRecord = (tabId, url, { windowId = null, now = Date.now(), ownerPid = OWNER_PID, agentName = null, openedFrom = null }) => ({
  tabId: Number(tabId), ownerPid, windowId: windowId == null ? null : Number(windowId),
  expectedUrl: url, openedAt: now, lastUsed: now, agentDoneAt: now, takenOver: false, closeBlocked: false, inputTracked: true,
  ...(agentName ? { agentName: String(agentName) } : {}), ...(openedFrom != null ? { openedFrom: Number(openedFrom) } : {})
});

/**
 * Register a tab created by an explicit agent call (open_tab). A tab that
 * appeared during a click goes through claimTab instead (create-only).
 * @param opts  { windowId, now, ownerPid, agentName, uncertainty? }; a number is taken as `now` (old signature)
 */
export async function registerTab(tabId, url, opts = {}) {
  const options = typeof opts === 'number' ? { now: opts } : opts;
  const rec = newRecord(tabId, url, options);
  if (options.uncertainty) Object.assign(rec, { protected: true, ownershipUncertain: true,
    ownershipObservation: options.uncertainty });
  if (rec.protected) {
    // registerTab is only for a tab just created by open_tab, under the input lock. Chrome may
    // reuse an id after restarting. Retire any obsolete ordinary/popup record from old readers'
    // filename set before publishing its new owner; preserve all independent sticky flags.
    for (const previous of [file(tabId), popupFile(tabId)]) {
      try { await rename(previous, protectedFile(tabId)); }
      catch (e) { if (e.code !== 'ENOENT') throw e; }
    }
  }
  await put(rec);
}

/** Only the original, fully covered native observation may resolve a new uncertainty.
 * This never removes takeover/close flags or makes the record eligible for automatic cleanup. */
export async function confirmNavigationOwnership(tabId, proof) {
  const rec = await getTab(tabId), anchor = rec?.ownershipObservation;
  if (!rec || Number(rec.ownerPid) !== OWNER_PID || !rec.protected || !rec.ownershipUncertain ||
      rec.takenOver || rec.closeBlocked || !anchor || !proof || proof.known !== true || proof.untouched !== true ||
      !anchor.token || proof.token !== anchor.token || !Number.isFinite(anchor.since) || proof.since !== anchor.since ||
      Number(proof.windowId) !== Number(rec.windowId) || !proof.url ||
      !Number.isInteger(anchor.native?.chromePid) || anchor.native.chromePid <= 0 ||
      !Number.isInteger(anchor.native?.cgWindow) || anchor.native.cgWindow <= 0 ||
      proof.native?.chromePid !== anchor.native.chromePid || proof.native?.cgWindow !== anchor.native.cgWindow) return null;
  await put({ ...rec, ownershipUncertain: false, expectedUrl: proof.url, lastUsed: Date.now() });
  // Independent create-only flags win even if another process observed takeover during our write.
  const after = await getTab(tabId);
  return after && !after.takenOver && !after.closeBlocked ? after : null;
}

/**
 * Register a tab the agent's own click opened (target=_blank, window.open; see
 * popupCandidates) as a popup (never closed by a sweep, see above), create-only:
 * if any server registered this tab id first, it stays theirs. The record is
 * written whole, then linked into place.
 * @param opts  { windowId, now, ownerPid, agentName, openedFrom, proof }
 * @returns {Promise<boolean>}  true when this call created the record
 */
export async function claimTab(tabId, url, opts = {}) {
  await mkdir(TAB_DIR, { recursive: true });
  if (await stat(file(tabId)).then(() => true, () => false) ||
      await stat(protectedFile(tabId)).then(() => true, () => false)) return false;
  const tmp = `${popupFile(tabId)}.${process.pid}.claim.tmp`;
  await writeFile(tmp, JSON.stringify({ ...newRecord(tabId, url, opts), popup: true, ...(opts.proof ? { proof: String(opts.proof) } : {}) }));
  try {
    await link(tmp, popupFile(tabId));
    return true;
  } catch (e) {
    if (e.code === 'EEXIST') return false;
    throw e;
  } finally {
    await rm(tmp, { force: true });
  }
}

/**
 * The agent finished an action on this tab (B4): from here on a mouse button going down is the
 * user's, not the agent's — "the user is looking at it" needs such a click, not just the tab being
 * in front (the agent itself leaves it there).
 */
export async function noteAgentDone(tabId, now = Date.now()) {
  if (tabId == null) return;
  const rec = await getTab(tabId);
  if (rec) await put({ ...rec, agentDoneAt: now });
}

export async function getTab(tabId) {
  const r = await readTabRecord(tabId);
  return r || null;
}

/**
 * Like getTab, but tells "no record" (null) from "could not read it right now" (undefined), so a
 * read error is never taken for a tab that was unregistered (src/index.js reconcileLedger).
 * <tabId>.json first, then <tabId>.protected.json, then the popup's <tabId>.popup.json.
 */
export async function readTabRecord(tabId) {
  for (const f of [file(tabId), protectedFile(tabId), popupFile(tabId)]) {
    let raw;
    try { raw = await readFile(f, 'utf8'); } catch (e) { if (e.code === 'ENOENT') continue; return undefined; }
    try { return await withFlags(f === protectedFile(tabId) ? protectedRecord(JSON.parse(raw)) : JSON.parse(raw)); } catch { return undefined; }
  }
  return null;
}

/** Final held-close authorization only: no async gap after the native status check. */
function readHeldCloseRecordSync(tabId) {
  let rec = null;
  for (const f of [file(tabId), protectedFile(tabId), popupFile(tabId)]) {
    let raw;
    try { raw = readFileSync(f, 'utf8'); } catch (e) { if (e.code === 'ENOENT') continue; return null; }
    try {
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
      rec = f === protectedFile(tabId) ? protectedRecord(parsed) : parsed;
    } catch { return null; }
    break;
  }
  if (!rec) return null;
  for (const flag of ['taken', 'blocked']) {
    // Any flag file is a veto, including malformed or unreadable content.
    try { readFileSync(flagFile(tabId, flag), 'utf8'); return null; }
    catch (e) { if (e.code !== 'ENOENT') return null; }
  }
  return rec;
}

/** SWEEP1: readHandoff, synchronously (the same three readings). */
function readHandoffSync(tabId) {
  const f = handoffFile(tabId);
  const uncertain = () => { try { return { ok: false, mtimeMs: statSync(f).mtimeMs }; } catch { return { ok: false, mtimeMs: null }; } };
  let fd;
  try { fd = openSync(f, 'r'); } catch (e) { return e.code === 'ENOENT' ? null : uncertain(); }
  try {
    const { mtimeMs } = fstatSync(fd);
    let h = null;
    try { h = JSON.parse(readFileSync(fd, 'utf8')); } catch {}
    return h && typeof h === 'object' && !Array.isArray(h)
      ? { ok: true, keepUntil: h.keepUntil, at: h.at, pending: h.pending === true, mtimeMs } : { ok: false, mtimeMs };
  } catch { return uncertain(); } finally { try { closeSync(fd); } catch {} }
}

/** SWEEP1: the record as withFlags gives it (flags, hand-off), read synchronously for the sweep's send boundary.
 * null: no record; undefined: something could not be read (unknown). */
function readSweepRecordSync(tabId) {
  let rec = null;
  for (const f of [file(tabId), protectedFile(tabId), popupFile(tabId)]) {
    let raw;
    try { raw = readFileSync(f, 'utf8'); } catch (e) { if (e.code === 'ENOENT') continue; return undefined; }
    try {
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return undefined;
      rec = f === protectedFile(tabId) ? protectedRecord(parsed) : parsed;
    } catch { return undefined; }
    break;
  }
  if (!rec) return null;
  const out = { ...rec };
  delete out.handoffRead; delete out.handoffKeepUntil; delete out.handoffPending; delete out.agentInput; delete out.agentInputKind;
  for (const [flag, key] of [['taken', 'takenOver'], ['blocked', 'closeBlocked'], ['input', 'agentInput']]) {
    try { readFileSync(flagFile(tabId, flag), 'utf8'); out[key] = true; } catch (e) { if (e.code !== 'ENOENT') return undefined; }
  }
  const h = readHandoffSync(tabId);
  if (h) out.handoffRead = h;
  return out;
}

/** SWEEP1: the record a sweep selected is the one at its send boundary: same registration, same last use and agent
 * navigation, no flag. Anything an agent or the user did on it since moves one of these. */
const SWEEP_SAME = ['tabId', 'ownerPid', 'openedAt', 'windowId', 'expectedUrl', 'lastUsed', 'agentDoneAt'];
function sameSweepRecord(a, b) {
  return !!a && !!b && SWEEP_SAME.every(k => a[k] === b[k]) && !!a.popup === !!b.popup && !!a.protected === !!b.protected &&
    !!a.ownershipUncertain === !!b.ownershipUncertain && !a.takenOver && !b.takenOver && !a.closeBlocked && !b.closeBlocked &&
    a.ownershipObservation?.token === b.ownershipObservation?.token;
}

/**
 * A wait_for_user hand-off on an agent tab started, resumed, or ended: lastUsed moves, and the shared
 * hand-off file keeps the tab from any server's sweep (idle, session end, owner gone: decideSweep) while it
 * is pending (until its window end) and HANDOFF_GRACE_MS after `until`. A no-op for tabs the agent did not open.
 * @param o  { pending, until (window end while pending, the end time once ended), now }
 */
export async function noteHandoff(tabId, { pending, until, now = Date.now() } = {}) {
  if (tabId == null) return null;
  const rec = await getTab(tabId);
  if (!rec) return null;
  await mkdir(TAB_DIR, { recursive: true });
  const info = { pending: !!pending, keepUntil: Number(until) + HANDOFF_GRACE_MS, at: now, ownerPid: OWNER_PID };
  const tmp = `${handoffFile(tabId)}.${process.pid}.${++TMP_SEQ}.tmp`;
  await writeFile(tmp, JSON.stringify(info));
  await rename(tmp, handoffFile(tabId));
  await put({ ...rec, lastUsed: now });
  return info;
}

/** Mark an agent tab as just used (lastUsed only); a no-op for tabs the agent did not open. */
export async function touchTab(tabId, now = Date.now()) {
  if (tabId == null) return;
  const rec = await getTab(tabId);
  if (rec) await put({ ...rec, lastUsed: now });
}

/**
 * The only way expectedUrl changes: at the end of an agent input action the
 * user did not interrupt (and after its observation of the page settled), and
 * by open_tab. Does not clear takenOver.
 */
export async function noteAgentNavigation(tabId, url, now = Date.now()) {
  if (tabId == null) return null;
  const rec = await getTab(tabId);
  if (!rec) return null;
  const { agentNavUntil, ...rest } = rec;
  const next = { ...rest, expectedUrl: url, lastUsed: now };
  await put(next);
  // SWEEP1 r0: the agent's record followed the tab to another document: what was typed there is gone with it. The same
  // document (unchanged URL, or only its fragment) keeps the flag, as does an unknown previous URL.
  const doc = u => { try { const x = new URL(u); x.hash = ''; return x.href; } catch { return null; } };
  if (doc(rec.expectedUrl) != null && doc(url) != null && doc(rec.expectedUrl) !== doc(url)) await rm(flagFile(tabId, 'input'), { force: true });
  return next;
}

/**
 * SWEEP1 r0: the agent sent input that may leave unsaved state on the page (and gives it the user activation Chrome needs
 * before a page may ask "Leave site?"): keys (type_text, press_key, select_option's type-ahead), Return, paste, a file
 * chosen (upload_file), a click on a form field (input, textarea, select, contenteditable) or on something unknown
 * (click_at, a field hand-off's focus click). Not a click on a link or button, a scroll or a hover. Create-only
 * <tabId>.input.json, written synchronously before the input request is issued; a sweep never closes such a tab
 * (decideSweep) until noteAgentNavigation clears it. Registered agent tabs only.
 * @returns {boolean} the flag is set now
 */
export const AGENT_INPUT_KINDS = new Set(['key', 'enter', 'paste', 'upload', 'field_focus', 'click']);
export function markAgentInput(tabId, kind) {
  const id = Number(tabId);
  if (!Number.isSafeInteger(id) || id <= 0 || !AGENT_INPUT_KINDS.has(kind)) return false;
  if (![file(id), protectedFile(id), popupFile(id)].some(f => existsSync(f))) return false;
  try {
    writeFileSync(flagFile(id, 'input'), JSON.stringify({ kind, at: Date.now(), ownerPid: OWNER_PID }), { flag: 'wx' });
    return true;
  } catch (e) { return e.code === 'EEXIST'; }
}

/** Persist takeover (sticky; the first reason is kept). */
export async function markTakenOver(tabId, why, now = Date.now()) {
  await setFlag(tabId, 'taken', { why, at: now, observedByPid: process.pid, observedByOwnerPid: OWNER_PID });
  const rec = await getTab(tabId);
  if (rec) await put({ ...rec, takenOver: true });
  return rec;
}

/** Persist a close that did not happen (a beforeunload dialog or similar). */
export async function markCloseBlocked(tabId, now = Date.now()) {
  await setFlag(tabId, 'blocked', { at: now });
  const rec = await getTab(tabId);
  if (rec) await put({ ...rec, closeBlocked: true });
  return rec;
}

export async function forgetTab(tabId) {
  await Promise.all([file(tabId), popupFile(tabId), protectedFile(tabId), flagFile(tabId, 'taken'), flagFile(tabId, 'blocked'),
    flagFile(tabId, 'input'), handoffFile(tabId)]
    .map(f => rm(f, { force: true })));
}

/** @param popups  include popup/protected records (this registry only); a <tabId>.json for the same id wins */
async function readRegistry(dir, withFlagFiles, { popups = false } = {}) {
  let names = [];
  try { names = await readdir(dir); } catch { return []; }
  const pick = popups ? /^\d+(\.(popup|protected))?\.json$/ : /^\d+\.json$/;
  const rank = n => n.includes('.popup') ? 2 : n.includes('.protected') ? 1 : 0;
  const sorted = names.filter(n => pick.test(n)).sort((a, b) => rank(a) - rank(b));
  const recs = await Promise.all(sorted.map(n => readFile(path.join(dir, n), 'utf8')
    .then(raw => n.endsWith('.protected.json') ? protectedRecord(JSON.parse(raw)) : JSON.parse(raw)).catch(() => null)));
  const seen = new Set();
  const ok = recs.filter(r => r && !seen.has(Number(r.tabId)) && seen.add(Number(r.tabId)));
  return withFlagFiles ? Promise.all(ok.map(withFlags)) : ok;
}

export function allTabs() { return readRegistry(TAB_DIR, true, { popups: true }); }

/** Records written by older server builds ({tabId, ownerPid, openedAt, lastUsed, url}); never closed here. */
export function legacyTabs() { return readRegistry(LEGACY_TAB_DIR, false); }

/* ------------------------------------------------------------ pure parts */

/**
 * A tab as a `chromectl list` result shows it.
 * @returns {{id:number, url:string, title:string, active:boolean, windowId:number,
 *            windowIndex:number, minimized:boolean}|null}
 */
export function findLiveTab(list, tabId) {
  for (const w of list?.windows || []) {
    const t = (w.tabs || []).find(x => Number(x.id) === Number(tabId));
    if (t) return { id: Number(t.id), url: t.url, title: t.title, active: !!t.active,
      windowId: Number(w.id), windowIndex: w.index, minimized: !!w.minimized };
  }
  return null;
}

/** Chrome is the frontmost app according to a listing. */
export function chromeFrontmost(list) {
  if (list?.frontmostPid != null && list?.chromePid != null) return Number(list.frontmostPid) === Number(list.chromePid);
  return list?.frontmost === 'Google Chrome';
}

/** The active tab of the front, non-minimized Chrome window while Chrome is frontmost; else null. */
export function frontActiveTabId(list) {
  if (!chromeFrontmost(list)) return null;
  const front = (list.windows || []).find(w => w.index === 1 && !w.minimized);
  const t = front && (front.tabs || []).find(x => x.active);
  return t ? Number(t.id) : null;
}

/**
 * Takeover check, run BEFORE any use of a registered tab and in every sweep.
 * @param rec        registry record (or null: not an agent tab)
 * @param liveTab    findLiveTab() result, or null when the tab is gone
 * @param opts.userTabId  tab the user is looking at with no input lock held
 *                   (sweep only; see observeUserTab), or null
 * @returns {{rec, changed:boolean, why:string|null}}
 *          why: moved_window | url_changed | user_viewing. Never changes expectedUrl.
 *          Every reason a close_tab refusal can carry (takeoverWhy on its row and receipt) is in S.TAKEOVER_WHY.
 */
export function checkTakeover(rec, liveTab, { userTabId = null } = {}) {
  if (!rec || !liveTab) return { rec, changed: false, why: null };
  if (rec.takenOver) return { rec, changed: false, why: rec.takenOverWhy ?? null };
  const taken = (why) => ({ rec: { ...rec, takenOver: true, takenOverWhy: why }, changed: true, why });
  if (rec.windowId != null && Number(liveTab.windowId) !== Number(rec.windowId)) return taken('moved_window');
  // Unattributed loading redirects are unknown, not evidence of user input. A real user-viewing
  // observation still wins, and the protected record cannot be automatically closed in either case.
  if (rec.protected && rec.ownershipUncertain) {
    if (userTabId != null && Number(userTabId) === Number(rec.tabId)) return taken('user_viewing');
    return { rec, changed: false, why: null };
  }
  // A missing current URL is unavailable metadata, not an observed navigation.
  if (typeof liveTab.url === 'string' && liveTab.url.trim() && !sameUrl(liveTab.url, rec.expectedUrl)) return taken('url_changed');
  if (userTabId != null && Number(userTabId) === Number(rec.tabId)) return taken('user_viewing');
  return { rec, changed: false, why: null };
}

/**
 * The one ownership check every closing path uses.
 * @returns {{ok:true}|{ok:false, reason:'not_agent_tab'|'gone'|'taken_over'|'close_blocked'|'ownership_unverified'}}
 */
export function closeVerdict(rec, liveTab) {
  if (!rec) return { ok: false, reason: 'not_agent_tab' };
  if (!liveTab) return { ok: false, reason: 'gone' };
  const recorded = closeRecordVerdict(rec);
  if (!recorded.ok) return recorded;
  if (typeof liveTab.url !== 'string' || !liveTab.url.trim()) return { ok: false, reason: 'ownership_unverified' };
  return { ok: true };
}

/** Registry-only recheck after the caller has validated current tab metadata. */
function closeRecordVerdict(rec) {
  if (!rec) return { ok: false, reason: 'not_agent_tab' };
  if (rec.takenOver) return { ok: false, reason: 'taken_over' };
  if (rec.closeBlocked) return { ok: false, reason: 'close_blocked' };
  if (rec.ownershipUncertain) return { ok: false, reason: 'ownership_unverified' };
  return { ok: true };
}

/**
 * Pure decision: which registered tabs should be closed now.
 * @param recs      registry records (takeover already applied, see planSweep)
 * @param existing  Set of tab ids that still exist in Chrome
 * @param onScreen  tab id the user is looking at, or null — never closed
 * @param opts.exitingPid  close everything this pid owns (its session ended)
 * @param opts.activity  (ownerPid) -> 'idle'|'active'|'unknown' (ownerActivity; sweepTabs always passes it): a tab
 *                       whose owner is not known idle is not closed, whatever the reason
 * @returns {{close: object[], drop: object[]}}  drop = gone already, just unregister
 */
export function decideSweep(recs, existing, onScreen, { now = Date.now(), ttlMs = tabTtlMs(), exitingPid = null, isAlive = alive, activity = null } = {}) {
  const close = [], drop = [];
  for (const r of recs) {
    if (!existing.has(Number(r.tabId))) { drop.push(r); continue; }
    // A popup an agent's click opened is never closed by a sweep: only by its owner's close_tab.
    if (r.takenOver || r.closeBlocked || r.popup || r.protected) continue;
    // SWEEP1 r0: the agent typed, selected, pressed keys or clicked a field on this page (markAgentInput): it may ask
    // "Leave site?" when closed. Kept until a navigation the agent's record follows clears the flag.
    if (r.agentInput) continue;
    if (onScreen != null && Number(r.tabId) === Number(onScreen)) continue;
    // A hand-off to the user (any server's <tabId>.handoff.json) pending on it, or ended less than
    // HANDOFF_GRACE_MS ago: no sweep closes it, whatever the reason. The protection is finite (handoffHold: at most
    // HANDOFF_KEEP_BOUND_MS after the record was written, as a dead owner never clears `pending`). After it, the
    // idle rule alone: the session's end or its owner going is no reason, as that may have come during the hand-off.
    const hold = handoffHold(r, now);
    if (hold && (hold.skip || hold.until > now)) continue;
    // SWEEP1: an owner with a call under way (a long one may have touched the tab only at its start: 11-05 08:42) or an
    // open task_plan, in any of its server processes, or whose activity cannot be read: its tab is not idle.
    if (activity && activity(r.ownerPid) !== 'idle') continue;
    const idle = now - r.lastUsed > ttlMs ? 'idle' : null;
    const reason = hold ? idle
      : exitingPid != null && r.ownerPid === exitingPid ? 'session_end'
      : !isAlive(r.ownerPid) ? 'owner_gone'
      : idle;
    if (reason) close.push({ ...r, reason });
  }
  return { close, drop };
}

/**
 * Pure sweep over one listing: takeover marks first, then the close decision.
 * While an input lock was held during the listing, an agent may be moving or
 * navigating its own tab and has not yet reported it (noteAgentNavigation), so
 * that sweep only unregisters gone tabs: no marks, no closes.
 * @param lockQuiet  observeUserTab().quiet
 * @param userTabId  observeUserTab().userTabId
 * @returns {{marks:{tabId,why}[], close:object[], drop:object[]}}
 */
export function planSweep(recs, list, { userTabId = null, lockQuiet = true, ...opts } = {}) {
  const existing = new Set((list?.windows || []).flatMap(w => (w.tabs || []).map(t => Number(t.id))));
  if (!lockQuiet) return { marks: [], close: [], drop: recs.filter(r => !existing.has(Number(r.tabId))) };
  const marks = [];
  const checked = recs.map(r => {
    const c = checkTakeover(r, findLiveTab(list, r.tabId), { userTabId });
    if (c.changed) marks.push({ tabId: Number(r.tabId), why: c.why });
    return c.rec;
  });
  return { marks, ...decideSweep(checked, existing, frontActiveTabId(list), opts) };
}

/**
 * Tabs present after a click that were not there before (the user or another
 * agent may have opened some of them; popupCandidates picks the ones the
 * clicking agent may own).
 * @returns {{tabId, windowId, url, title}[]}
 */
export function diffNewTabs(before, after) {
  const had = new Set((before?.windows || []).flatMap(w => (w.tabs || []).map(t => Number(t.id))));
  const out = [];
  for (const w of after?.windows || []) {
    for (const t of w.tabs || []) {
      if (!had.has(Number(t.id))) out.push({ tabId: Number(t.id), windowId: Number(w.id), url: t.url, title: t.title });
    }
  }
  return out;
}

/**
 * Of the tabs that appeared during a click on the agent's own tab, the ones it
 * may register as its own (claimTab): only in the clicked tab's window or in a
 * window that did not exist before (window.open popups), and only web pages or
 * a page still loading (about:blank). A user's Cmd+T shows chrome://newtab and
 * is never one. The caller also requires that the click ended untouched by the
 * user and that no mouse button went down since (src/index.js claimPopups).
 * @param opts.srcWindowId  window of the clicked tab
 * @returns {{tabId, windowId, url, title}[]}
 */
export function popupCandidates(before, after, { srcWindowId }) {
  const hadWin = new Set((before?.windows || []).map(w => Number(w.id)));
  return diffNewTabs(before, after).filter(n =>
    (Number(n.windowId) === Number(srcWindowId) || !hadWin.has(Number(n.windowId))) &&
    (!n.url || /^(https?:\/\/|about:blank$)/i.test(n.url)));
}

/** Short Chinese status for list_tabs; null for an ordinary agent tab. */
export function tabStatus(rec) {
  if (!rec) return null;
  if (rec.closeBlocked) return '关闭没有完成（可能有未保存内容的提示框），不会再自动尝试';
  if (rec.takenOver) return '可能已被你接手，不会自动关闭';
  if (rec.ownershipUncertain) return '加载归属尚未核实，可在原标签继续；不会自动关闭';
  if (rec.protected) return '归属已核实；保留自动关闭保护';
  return null;
}

/* ------------------------------------------------------------ async parts */

// Tests stand in for ./bridge.js here; they must never start the real chromectl.
let BRIDGE_FOR_TESTS = null;
export function __setBridgeForTests(b) { BRIDGE_FOR_TESTS = b; }

/** cold: a sweep (timer, startup, session end) reads Chrome without the warm helper pool, so a
 * session nobody uses neither starts, refills nor keeps alive warm helpers. A generic caller still has no native
 * Session (nativeSessionAvailable:false); only a sweep gets sweepClose, the monitored non-takeover close
 * (bridge.js sweepCloseTab), and only sweepTabs can hand it to closeAndConfirm (SWEEP_CLOSE). */
async function defaultDeps({ cold = false } = {}) {
  const b = BRIDGE_FOR_TESTS || await import('./bridge.js');
  return { listTabs: cold ? () => b.listTabs({ cold: true }) : b.listTabs, closeTab: b.closeTab,
    nativeSessionAvailable: false, clickedSince: (t0) => clickedSince(b.cgevent, t0),
    ...(cold && typeof b.sweepCloseTab === 'function' ? { sweepClose: (target, hooks) => b.sweepCloseTab(target, hooks) } : {}) };
}

/** Did a mouse button go down after t0 (epoch ms)? Unknown stays unknown: it may prevent a
 * close, but cannot become permanent evidence that the user took over an agent's tab. */
export async function clickedSince(cgevent, t0) {
  try {
    const r = await cgevent(['idle']);
    return Number.isFinite(r?.clickIdle) && r.clickIdle >= 0 && Number.isFinite(t0)
      ? r.clickIdle * 1000 <= Date.now() - t0 : null;
  } catch { return null; }
}

const realSleep = (ms) => new Promise(r => setTimeout(r, ms));

/**
 * Input-lock state for the frontmost-active rule. `stamp` is the mtime of the
 * lock's parent directory, which changes whenever the lock is created or
 * removed, so an acquire+release between two snapshots is detectable.
 */
export async function inputLockSnapshot({ lockDir = LOCK_DIR, isAlive = alive, now = Date.now() } = {}) {
  let stamp = null;
  try { stamp = (await stat(path.dirname(lockDir))).mtimeMs; } catch {}
  let held = false;
  try {
    const s = await stat(lockDir);
    held = true;
    try {
      const o = JSON.parse(await readFile(path.join(lockDir, 'owner.json'), 'utf8'));
      if ((o.pid && !isAlive(o.pid)) || now - o.since > STALE_MS) held = false;
    } catch {
      if (now - s.mtimeMs > STALE_MS) held = false;
    }
  } catch (e) {
    // An unreadable lock is not proof that no agent owns the mouse.
    if (e.code !== 'ENOENT') held = true;
  }
  return { held, stamp };
}

/**
 * One listing plus the tab the user is looking at. quiet = the input lock was
 * free and untouched across the whole listing; userTabId is null otherwise (an
 * agent action puts its own tab in front while it holds the lock).
 * @returns {Promise<{list, quiet:boolean, userTabId:number|null, viewingUnknown:boolean}>}
 */
export async function observeUserTab({ listTabs, lockDir = LOCK_DIR, clickedSince = null } = {}) {
  const a = await inputLockSnapshot({ lockDir });
  const list = await listTabs();
  const b = await inputLockSnapshot({ lockDir });
  let quiet = !a.held && !b.held && a.stamp === b.stamp;
  let userTabId = quiet ? frontActiveTabId(list) : null;
  let viewingUnknown = false;
  // B4: an agent tab left in front by the agent is not the user's unless they clicked since.
  if (userTabId != null && clickedSince) {
    const rec = await getTab(userTabId);
    if (rec && rec.agentDoneAt != null) {
      const clicked = await clickedSince(rec.agentDoneAt).catch(() => null);
      viewingUnknown = clicked !== true && clicked !== false;
      if (clicked !== true) userTabId = null;
    }
  }
  // The native idle probe and registry lookup can overlap another agent acquiring the lock.
  // Include them in the observation interval, otherwise its click looks like a user's click.
  const c = await inputLockSnapshot({ lockDir });
  quiet = quiet && !c.held && b.stamp === c.stamp;
  if (!quiet) userTabId = null;
  return { list, quiet, userTabId, viewingUnknown };
}

/**
 * Takeover check before an agent uses a tab; persists a new mark.
 * @param liveTab  {id, url, windowId} of the tab right now
 * @returns {Promise<{rec, takenOver:boolean, why:string|null}>}  rec null = not an agent tab
 */
export async function checkTabBeforeUse(tabId, liveTab, now = Date.now()) {
  const rec = await getTab(tabId);
  if (!rec) return { rec: null, takenOver: false, why: null };
  const c = checkTakeover(rec, liveTab);
  if (c.changed) await markTakenOver(tabId, c.why, now);
  return { rec: c.rec, takenOver: !!c.rec.takenOver, why: c.rec.takenOverWhy ?? c.why };
}

/**
 * Close tabs that passed closeVerdict, then confirm with fresh listings.
 * A tab is forgotten only once a listing no longer shows it; still listed
 * after confirmMs -> closeBlocked, kept, not retried. Only the private held
 * observer starts confirmation at native entry and seals expired preparation.
 * @param deps  { listTabs, closeTab, sleep(ms), clock() -> ms, confirmMs, pollMs,
 *                expectedRecords?: Map, canCloseRecord?: (record) -> boolean }
 * @returns {Promise<{closed:number[], blocked:number[], refused?:object[]}>}
 */
export async function closeAndConfirm(tabIds, { listTabs, closeTab, sleep = realSleep, clock = Date.now,
  confirmMs = CLOSE_CONFIRM_MS, pollMs = CLOSE_POLL_MS, expectedRecords = null, canCloseRecord = null, nativeSessionAvailable = true,
  [HELD_CLOSE_OBSERVER]: heldCloseObserver = null, [SWEEP_CLOSE]: sweepClose = null } = {}) {
  const ids = tabIds.map(Number);
  if (!ids.length) return { closed: [], blocked: [] };
  // SWEEP1: the sweep's own close stands in for a native Session; never for more than its one tab or with the observer.
  if ((!nativeSessionAvailable && !sweepClose) || (sweepClose && (ids.length !== 1 || heldCloseObserver))) return { closed: [], blocked: [],
    refused: ids.map(tabId => ({ tabId, ok: false, reason: 'native_session_required', inputDelivery: 'not_sent' })) };
  const t0 = clock();
  let closeEnteredAt = null, prepareSealed = false;
  const prepareDeadline = t0 + CLOSE_PREPARE_MS;
  const prepareTimeout = () => Object.assign(new Error('关闭前的准备超过了时限，没有发送关闭。'), {
    code: 'close_prepare_timeout', stage: 'close_preflight', inputDelivery: 'not_sent', noRetry: true,
  });
  // Only the eligible same-call observer receives this gate. The input guard
  // calls it synchronously after its final awaited check, at native enqueue.
  const beforeCloseEnqueue = () => {
    if (prepareSealed || closeEnteredAt !== null || clock() >= prepareDeadline) {
      prepareSealed = true;
      throw prepareTimeout();
    }
    closeEnteredAt = clock();
    return true;
  };
  // Wait for a call at most until `deadline` (clock time); a result that
  // arrives later is dropped. A close that opens a beforeunload dialog may not
  // return promptly, and a listing of a stalled Chrome may take up to the
  // driver's 25 s timeout: neither may hold the caller past the deadline.
  const until = async (fn, deadline) => {
    let done = false, value = null;
    Promise.resolve().then(fn).then(v => { value = v; }, () => {}).finally(() => { done = true; });
    while (!done && clock() < deadline) await sleep(Math.min(pollMs, 50, Math.max(1, deadline - clock())));
    return done ? value : null;
  };
  // The listing/idle probe may have awaited while another observer wrote a sticky flag.
  // Read the registry and its independent flags at the actual send boundary, then invoke
  // closeTab without another await. This narrows the race; it is not a lock on user input.
  const sent = [], refused = [], requests = [];
  let closedOut = false;
  for (const id of ids) {
    const rec = await getTab(id);
    const expected = expectedRecords?.get(id);
    let verdict = closeRecordVerdict(rec);
    if (verdict.ok && expected && (rec.ownerPid !== expected.ownerPid || rec.openedAt !== expected.openedAt ||
        rec.windowId !== expected.windowId || !!rec.popup !== !!expected.popup || !!rec.protected !== !!expected.protected ||
        rec.ownershipObservation?.token !== expected.ownershipObservation?.token)) {
      verdict = { ok: false, reason: 'ownership_unverified' };
    }
    if (verdict.ok && canCloseRecord && !canCloseRecord(rec)) verdict = { ok: false, reason: 'ownership_unverified' };
    if (!verdict.ok) { refused.push({ tabId: id, ...verdict, why: rec?.takenOverWhy ?? null }); continue; }
    sent.push(id);
    const refusedBeforeSend = error => {
      if (closedOut) return null;
      const ownObserver = heldCloseObserver?.tabId === id;
      const beforeEntry = ownObserver && !heldCloseObserver.evidence.entered();
      const deliveries = [error?.inputDelivery, error?.reply?.inputDelivery];
      const preciseDelivery = deliveries.includes('unknown') ? 'unknown' : deliveries.includes('sent') ? 'sent' : null;
      // Generic callbacks retain their existing explicit not_sent predicate.
      // A held pre-entry failure is preserved even when preparation already
      // carries a sent/unknown diagnostic; it cannot become a new not_sent claim.
      if (beforeEntry || ((!ownObserver || !preciseDelivery) && deliveries.includes('not_sent'))) {
        const index = sent.indexOf(id); if (index >= 0) sent.splice(index, 1);
        refused.push({ tabId: id, ok: false, reason: error.code || error.reply?.error || 'native_session_required',
          inputDelivery: beforeEntry ? preciseDelivery || 'not_sent' : 'not_sent',
          ...(beforeEntry && error.stage ? { stage: error.stage } : {}),
          ...(beforeEntry && error.noRetry === true ? { noRetry: true } : {}) });
      }
      return null;
    };
    try { requests.push(Promise.resolve(heldCloseObserver?.tabId === id
      ? closeTab(id, beforeCloseEnqueue)
      // SWEEP1: only a resolved send (a complete closed receipt) can make this an auto_close success.
      : sweepClose ? sweepClose.send(id).then(v => { sweepClose.resolved = true; return v; })
      : closeTab(id)).catch(refusedBeforeSend)); }
    catch (error) { refusedBeforeSend(error); }
  }
  const withRefusals = result => refused.length ? { ...result, refused: heldCloseObserver ? [...refused] : refused } : result;
  if (!sent.length) return withRefusals({ closed: [], blocked: [] });
  let confirmFrom = t0;
  if (heldCloseObserver) {
    let settled = false;
    Promise.all(requests).finally(() => { settled = true; });
    while (closeEnteredAt === null && !settled && clock() < prepareDeadline) {
      await sleep(Math.min(pollMs, 50, Math.max(1, prepareDeadline - clock())));
    }
    if (closeEnteredAt === null) {
      // Seal before returning: resumed preparation can no longer enqueue close.
      // A settled refusal already removed its id; never invent a sticky mark.
      prepareSealed = true;
      closedOut = true;
      if (sent.includes(heldCloseObserver.tabId)) refused.push({ tabId: heldCloseObserver.tabId, ok: false,
        reason: settled ? 'native_session_required' : 'close_prepare_timeout', inputDelivery: 'not_sent',
        ...(!settled ? { stage: 'close_preflight', noRetry: true } : {}) });
      return withRefusals({ closed: [], blocked: [] });
    }
    confirmFrom = closeEnteredAt;
  } else if (sweepClose) {
    // SWEEP1: the reservation is held until this settles. Preparation that has not reached the close request by the
    // gate's deadline is sealed out (it can never send later) and nothing was sent; an entered request is awaited
    // for its receipt (bounded), then Chrome is read again from that moment.
    const gate = sweepClose.gate;
    let settled = false;
    Promise.all(requests).finally(() => { settled = true; });
    while (!settled && clock() < gate.deadline) await sleep(Math.min(pollMs, 50, Math.max(1, gate.deadline - clock())));
    if (!settled && !gate.seal()) {
      closedOut = true;
      for (const id of sent) refused.push({ tabId: id, ok: false, reason: 'close_prepare_timeout', inputDelivery: 'not_sent', stage: 'close_preflight' });
      return withRefusals({ closed: [], blocked: [] });
    }
    const settleBy = gate.deadline + SWEEP_SETTLE_MS;
    while (!settled && clock() < settleBy) await sleep(Math.min(pollMs, 50, Math.max(1, settleBy - clock())));
    confirmFrom = clock();
  }
  if (!sweepClose) await until(() => Promise.all(requests), confirmFrom + confirmMs);
  if (!sent.length) return withRefusals({ closed: [], blocked: [] });
  const pending = new Set(sent);
  const closed = [];
  for (let first = true; ; first = false) {
    // The first listing always gets a short window, even when the close used up the deadline.
    const list = await until(listTabs, first ? Math.max(confirmFrom + confirmMs, clock() + pollMs) : confirmFrom + confirmMs);
    if (list) {
      for (const id of [...pending]) {
        if (!findLiveTab(list, id)) { pending.delete(id); closed.push(id); await forgetTab(id); }
      }
    }
    if (!pending.size || clock() - confirmFrom >= confirmMs) break;
    await sleep(Math.min(pollMs, Math.max(1, confirmMs - (clock() - confirmFrom))));
  }
  for (const id of pending) {
    // An explicit held native close is already awaited by its caller. Defer only
    // this observer's mark until that same call settles. Generic observers
    // retain the original bounded marking behavior.
    if (heldCloseObserver?.tabId === id && heldCloseObserver.evidence.entered()) {
      heldCloseObserver.pending = true;
    } else await markCloseBlocked(id, clock());
  }
  // SWEEP1: gone without a complete closed receipt (unknown delivery): unregistered, but never reported as closed.
  if (sweepClose && !sweepClose.resolved && closed.length) return withRefusals({ closed: [], blocked: [...pending], unconfirmed: closed });
  return withRefusals({ closed, blocked: [...pending] });
}

/**
 * close_tab: the same takeover check (including the user looking at it) and
 * verdict as the sweep, then close + confirm. With the input lock held the
 * on-screen tab may be an agent's action or the user: it is not marked, but
 * not closed either (transient refusal, as decideSweep never closes it).
 * @param deps  closeAndConfirm deps + lockDir; listTabs/closeTab default to bridge.js
 * @returns {Promise<{ok:true, closed:true}|{ok:true, closed:false, reason:'gone'}|
 *                   {ok:false, reason:'not_agent_tab'|'taken_over'|'close_blocked'|'ownership_unverified', why?, transient?}>}
 */
export async function closeAgentTab(tabId, deps = {}) {
  const d = { ...(deps.listTabs && deps.closeTab ? {} : await defaultDeps()), ...deps };
  const rec0 = await getTab(tabId);
  if (!rec0) return { ok: false, reason: 'not_agent_tab' };
  const { list, quiet, userTabId, viewingUnknown } = await observeUserTab({ listTabs: d.listTabs, lockDir: d.lockDir ?? LOCK_DIR, clickedSince: d.clickedSince });
  const live = findLiveTab(list, tabId);
  const now = Date.now();
  const latest = await getTab(tabId);
  if (!latest) return { ok: false, reason: 'not_agent_tab' };
  const c = checkTakeover(latest, live, { userTabId });
  if (c.changed) await markTakenOver(tabId, c.why, now);
  const v = closeVerdict(c.rec, live);
  if (!v.ok) {
    if (v.reason === 'gone') { await forgetTab(tabId); return { ok: true, closed: false, reason: 'gone' }; }
    return { ...v, why: c.rec.takenOverWhy ?? null };
  }
  if ((!quiet || viewingUnknown) && frontActiveTabId(list) === Number(tabId)) {
    const h = d.verifiedOwnHold;
    // Only this original owner's exact held target can explain a front tab.
    // Sticky takeover/unknown/protected ownership checks above and at send remain mandatory.
    const own = !viewingUnknown && h && h.ownerPid === OWNER_PID && Number(c.rec.ownerPid) === OWNER_PID &&
      h.tabId === Number(tabId) && h.windowId === Number(live.windowId) &&
      Number.isInteger(h.chromePid) && h.chromePid > 0 && h.chromePid === list.chromePid && Number.isInteger(h.cgWindow) && h.cgWindow > 0 &&
      typeof h.check === 'function';
    if (!own) return { ok: false, reason: 'taken_over', why: viewingUnknown ? 'viewing_unverified' : 'user_viewing', transient: true };
    await h.check();
  }
  const h = d.verifiedOwnHold, evidence = d.heldCloseSettlement;
  const observer = evidence && ['entered', 'check', 'confirmed', 'failure'].every(k => typeof evidence[k] === 'function') &&
    h?.ownerPid === OWNER_PID && Number(rec0.ownerPid) === OWNER_PID && h.tabId === Number(tabId) &&
    h.windowId === Number(rec0.windowId) && h.chromePid === list.chromePid && Number.isInteger(h.cgWindow) && h.cgWindow > 0 &&
    typeof h.check === 'function' && !rec0.protected && !rec0.takenOver && !rec0.closeBlocked && !rec0.ownershipUncertain
    ? { tabId: Number(tabId), evidence, pending: false } : null;
  const r = await closeAndConfirm([tabId], { ...d, expectedRecords: new Map([[Number(tabId), rec0]]),
    [HELD_CLOSE_OBSERVER]: observer });
  if (r.refused?.length) {
    const { reason, why } = r.refused[0];
    if (observer && reason === 'close_prepare_timeout' && r.refused[0].inputDelivery === 'not_sent') return { ok: false, reason, why,
      stage: 'close_preflight', inputDelivery: 'not_sent', noRetry: true };
    if (observer) {
      const { tabId: _tabId, ...refusal } = r.refused[0];
      return { ...refusal, why };
    }
    return { ok: false, reason, why };
  }
  const result = r.closed.length ? { ok: true, closed: true } : { ok: false, reason: 'close_blocked' };
  if (!observer?.pending) return result;
  let settled = false;
  return { ...result, settleHeldClose: async () => {
    if (settled) return result;
    settled = true;
    let error = evidence.failure(), confirmed = false;
    // getTab reads both independent sticky flags as well as the original record.
    // No blocked mark from this observer exists, so any blocked flag is a veto.
    const initial = await getTab(tabId);
    const unchanged = current => current && current.tabId === rec0.tabId && current.ownerPid === rec0.ownerPid &&
      current.openedAt === rec0.openedAt && current.windowId === rec0.windowId && current.expectedUrl === rec0.expectedUrl &&
      !!current.popup === !!rec0.popup && !current.protected && !current.takenOver && !current.closeBlocked &&
      !current.ownershipUncertain && current.ownershipObservation?.token === rec0.ownershipObservation?.token;
    // Keep the existing post-close check after async registry IO, then refresh
    // registry authorization synchronously: flags or replacements can arrive
    // while that native status request is pending.
    if (!error) {
      try { await evidence.check(); } catch (e) { error = e; }
    }
    const current = readHeldCloseRecordSync(tabId);
    const mayComplete = unchanged(initial) && unchanged(current);
    if (!error) {
      try { confirmed = evidence.confirmed() === true; } catch (e) { error = e; }
    }
    // No further awaited check precedes cleanup. The cooperative lease and
    // final synchronous snapshot still do not constitute filesystem CAS.
    if (mayComplete) {
      if (!error && confirmed) { await forgetTab(tabId); return { ok: true, closed: true }; }
      if (error?.inputDelivery !== 'not_sent' && error?.reply?.inputDelivery !== 'not_sent') {
        // Bookkeeping failure must not replace an already precise native/Stop error.
        await markCloseBlocked(tabId).catch(e => { if (!error) throw e; });
      }
    }
    if (error) throw error;
    return result;
  } };
}

/** SWEEP1: a sweep's close that did not pass a check before its request: nothing was sent; the next sweep looks again. */
const sweepDeferral = (code, stage = 'sweep_recheck') => Object.assign(new Error('自动关闭前的复核未通过，没有发送关闭。'),
  { code, stage, inputDelivery: 'not_sent' });

/** SWEEP1: the one close request a sweep may write, before its deadline; once sealed (the deadline passed with no
 * request), never. enter() is the synchronous last step before the request. */
function sweepGate(clock, ms) {
  const deadline = clock() + ms;
  let sealed = false, entered = false;
  return { deadline,
    enter() {
      if (sealed || entered || clock() >= deadline) { sealed = true; throw sweepDeferral('close_prepare_timeout', 'close_preflight'); }
      entered = true;
    },
    /** @returns {boolean} whether the request was entered (then it is awaited); otherwise sealed now */
    seal() { if (!entered) sealed = true; return entered; } };
}

/**
 * SWEEP1 r1 (A2): the tab in front of the user, for a sweep, with "unknown" kept apart from a verified absence:
 * { known: true, tabId: null } Chrome is known not to be the frontmost app; { known: true, tabId } the one active tab of
 * Chrome's front window (index 1, not minimized) while Chrome is frontmost; { known: false } anything else (no
 * frontmost app in the listing, a window without an index, a minimized or missing front window, no single active tab).
 */
export function sweepFrontTab(list) {
  if (!list || !Array.isArray(list.windows)) return { known: false };
  let chromeFront;
  if (Number.isSafeInteger(list.frontmostPid) && Number.isSafeInteger(list.chromePid)) chromeFront = list.frontmostPid === list.chromePid;
  else if (typeof list.frontmost === 'string' && list.frontmost.trim()) chromeFront = list.frontmost === 'Google Chrome';
  else return { known: false };
  if (!chromeFront) return { known: true, tabId: null };
  if (list.windows.some(w => !Number.isSafeInteger(w?.index))) return { known: false };
  const win = list.windows.find(w => w.index === 1);
  if (!win || win.minimized !== false) return { known: false };
  const active = (win.tabs || []).filter(t => t?.active === true);
  if (active.length !== 1 || !Number.isSafeInteger(Number(active[0].id))) return { known: false };
  return { known: true, tabId: Number(active[0].id) };
}

/** SWEEP1: what a fresh listing says against the selected record; null = still the same idle agent tab, not in front. */
function sweepLiveMismatch(rec, list, chromePid) {
  if (!list || Number(list.chromePid) !== chromePid) return 'chrome_changed';
  const live = findLiveTab(list, rec.tabId);
  if (!live || rec.windowId == null || live.windowId !== Number(rec.windowId)) return 'tab_changed';
  if (typeof live.url !== 'string' || !live.url.trim() || !sameUrl(live.url, rec.expectedUrl)) return 'url_changed';
  const front = sweepFrontTab(list);
  if (!front.known) return 'front_unknown';
  if (front.tabId === Number(rec.tabId)) return 'front_tab';
  return null;
}

/** SWEEP1: a test's closeTab stands in for the monitored Session; the same checks, in the same order, run around it. */
const genericSweepClose = closeTab => async (target, hooks) => { await hooks.afterMonitor(); hooks.final(); return closeTab(target.tabId); };

/**
 * Sweep (timer, startup, and session end with exitingPid = this pid).
 * SWEEP1: it closes again, one tab at a time, each under a non-waiting reservation of the input lock held until that
 * close is settled (busy: deferred to the next sweep; a takeover always holds the lock). The close goes through a
 * monitored, begun, non-takeover native Session (bridge.js sweepCloseTab): no hold, veil, activation or input event.
 * Right before it, with the monitor running, Chrome and the registry are read again: same Chrome, same window, the
 * agent's URL, not the front window's active tab, the record unchanged since selection, every protection, the owner
 * idle. Anything else, or anything unknown, defers. A close whose outcome is not a complete closed receipt is never
 * retried and never reported closed (closeBlocked if the tab stays).
 * @param opts  { exitingPid, now, ttlMs, isAlive, lockDir } + closeAndConfirm deps (+ sweepClose, activity for tests)
 * @returns {Promise<{closed:object[], blocked:object[], dropped:object[], marked:{tabId,why}[], unconfirmed?, deferred?}>}
 */
export async function sweepTabs({ exitingPid = null, now = Date.now(), ttlMs = tabTtlMs(), isAlive = alive, lockDir = LOCK_DIR, ...deps } = {}) {
  // 「暂停 AI 操作」 in the panel: no automatic closing either (Codex r13 A2); a later sweep does it after the resume.
  const none = { closed: [], blocked: [], dropped: [], marked: [] };
  if (S.get('paused')) return { ...none, paused: true };
  const recs = await allTabs();
  if (!recs.length) return none;
  const d = { ...(deps.listTabs && deps.closeTab ? {} : await defaultDeps({ cold: true })), ...deps };
  const activity = d.activity || (ownerPid => ownerActivity(ownerPid, { isAlive }));
  const { list, quiet, userTabId } = await observeUserTab({ listTabs: d.listTabs, lockDir, clickedSince: d.clickedSince });
  const opts = { exitingPid, now, ttlMs, isAlive, activity };
  const plan = planSweep(recs, list, { userTabId, lockQuiet: quiet, ...opts });
  for (const m of plan.marks) await markTakenOver(m.tabId, m.why, now);
  for (const r of plan.drop) await forgetTab(r.tabId);
  // SWEEP1 r0: only a record whose agent input is tracked (inputTracked: written by this build) can be known free of it.
  const ok = plan.close.filter(r => r.inputTracked === true && closeVerdict(r, findLiveTab(list, r.tabId)).ok);
  if (ok.length && S.get('paused')) return { ...none, dropped: plan.drop, marked: plan.marks, paused: true };
  const existing = new Set((list?.windows || []).flatMap(w => (w.tabs || []).map(t => Number(t.id))));
  const decide = (rec, front) => !S.get('paused') && decideSweep([rec], existing, front, opts).close.length === 1;
  const chromePid = Number.isSafeInteger(list?.chromePid) && list.chromePid > 0 ? list.chromePid : null;
  const selectionFront = sweepFrontTab(list);   // r1 (A2): unknown at the selection defers every close of this sweep
  const transport = d.sweepClose || (d.nativeSessionAvailable === false ? null : genericSweepClose(d.closeTab));
  const clock = d.clock || Date.now;
  const out = { closed: [], blocked: [], unconfirmed: [], deferred: [] };
  for (const r of ok) {
    const tabId = Number(r.tabId);
    const defer = reason => out.deferred.push({ tabId, ok: false, reason, inputDelivery: 'not_sent' });
    if (!transport) { defer('native_session_required'); continue; }
    if (chromePid == null) { defer('chrome_unknown'); continue; }
    if (!selectionFront.known) { defer('front_unknown'); continue; }
    const reserved = await tryInputLock('close idle agent tab', async reservation => {
      const gate = sweepGate(clock, SWEEP_PREPARE_MS);
      let front = selectionFront.tabId;
      const seen = { prompt: false };
      const hooks = {
        identity: info => {
          if (!sameUrl(info.url, r.expectedUrl)) throw sweepDeferral('url_changed');
        },
        // Chrome again, with the helper's monitor running: a user's navigation, a move, a restart or the tab in front.
        afterMonitor: async () => {
          if (!reservation.ours()) throw sweepDeferral('input_busy');
          const fresh = await d.listTabs();
          const why = sweepLiveMismatch(r, fresh, chromePid);
          if (why) throw sweepDeferral(why);
          front = sweepFrontTab(fresh).tabId;
        },
        // Synchronous, the last step before the close request: owner activity first, then the registry (a call's end
        // touch is written before it stops counting as busy).
        final: () => {
          if (S.get('paused')) throw sweepDeferral('paused_by_user');
          if (!reservation.ours()) throw sweepDeferral('input_busy');
          if (activity(r.ownerPid) !== 'idle') throw sweepDeferral('owner_active');
          const current = readSweepRecordSync(tabId);
          if (current?.inputTracked !== true || !sameSweepRecord(current, r) || !decide(current, front)) throw sweepDeferral('ownership_unverified');
          gate.enter();
        },
      };
      const sweep = { gate, resolved: false,
        // r0: whether the page asked "Leave site?" (the helper's close_prompt_pending): never answered, told once (index.js).
        send: () => transport({ tabId, windowId: Number(r.windowId), chromePid, expectedUrl: r.expectedUrl }, hooks)
          .catch(e => {
            if ((e?.promptPending === true || e?.code === 'close_prompt_pending') && e.inputDelivery !== 'not_sent') seen.prompt = true;
            throw e;
          }) };
      const res = await closeAndConfirm([tabId], { ...d, expectedRecords: new Map([[tabId, r]]),
        canCloseRecord: rec => decide(rec, front), [SWEEP_CLOSE]: sweep });
      // Tests only (r1 A4): runs while the reservation is still held, after the close settled (or was sealed out).
      if (typeof d.settledForTests === 'function') await d.settledForTests();
      return { ...res, promptPending: seen.prompt };
    }, { lockDir });
    if (!reserved.ok) { defer('input_busy'); continue; }
    const res = reserved.result;
    if (res.closed.includes(tabId)) out.closed.push(r);
    if (res.blocked.includes(tabId)) out.blocked.push(res.promptPending ? { ...r, promptPending: true } : r);
    if (res.unconfirmed?.includes(tabId)) out.unconfirmed.push(r);
    out.deferred.push(...(res.refused || []));
  }
  return { closed: out.closed, blocked: out.blocked, dropped: plan.drop, marked: plan.marks,
    ...(out.unconfirmed.length ? { unconfirmed: out.unconfirmed } : {}), ...(out.deferred.length ? { deferred: out.deferred } : {}) };
}
