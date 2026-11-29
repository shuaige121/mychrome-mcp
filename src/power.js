/**
 * Display-off mode, worker side (SCREEN1, batch 6). The user's menu-bar button 「立即关闭显示器 / Turn display off now」
 * (src/menubar.swift, PANEL1) turns every display off while background agents, browser agents included, keep working.
 * This module owns the shared state file (schema, validation, reads and writes), the per-worker stamp files, the
 * user-return rule, how a lease tenure's end is classified, and the one fixed power command. src/index.js decides when,
 * always under the shared input lease (src/lock.js). Nothing here takes input, a lease or a privilege.
 *
 * Files (<dir> = the state file's directory: ~/Library/Application Support/chrome-bridge-mcp, unless
 * CHROME_BRIDGE_DISPLAY_OFF names the state file itself):
 *   <dir>/display-off.json                 {on, generation, setAt, by}
 *       on          true: the mode is on. Only the panel writes on:true (by 'panel'); a worker only ever ends it.
 *       generation  a non-negative integer, +1 on every write; a worker's end is a compare-and-set on it.
 *       setAt       epoch ms of that write.
 *       by          'panel' (the button) | 'user_return' (physical input that is the user's, see userReturned) |
 *                   'user_takeover' (Esc twice, a shake or swallowed input ended an agent's takeover) |
 *                   'handoff' (an agent handed the screen to the user: wait_for_user).
 *       Anything else (missing, unreadable, another shape) reads as "off": MyChrome then behaves as before the mode.
 *   <dir>/display-off-workers/<pid>.json   {pid, at, ownInputEnd, sleptGeneration}, one per live worker of this build
 *       ownInputEnd      epoch ms until which input is MyChrome's own (its last posted key or button, its own wake).
 *       sleptGeneration  the newest generation whose initial sleep this worker performed (0: none).
 *       The file's presence (pid alive) says a worker that performs the panel's initial sleep under the lease is running.
 */
import { readFileSync, writeFileSync, renameSync, mkdirSync, readdirSync, rmSync } from 'node:fs';
import { spawn as spawnChild } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { SUPPORT_DIR } from './settings.js';

export const DISPLAY_OFF_BY = Object.freeze(['panel', 'user_return', 'user_takeover', 'handoff']);
/** Input within this long after MyChrome's own last input or wake is MyChrome's (Fable r2 #2). */
export const OWN_GRACE_MS = 2000;
/** Input within this long after the mode was set is the button press itself. */
export const SET_GRACE_MS = 1000;
/** `caffeinate -u -t 2` (bridge.js ensureScreenAwake): the user-activity assertion of MyChrome's own wake. */
export const WAKE_HOLD_MS = 2000;
/** The one power command: fixed executable, fixed argument list, no shell, no privilege (`pmset sleepnow` would sleep the Mac). */
export const DISPLAY_SLEEP_COMMAND = Object.freeze({ file: '/usr/bin/pmset', args: Object.freeze(['displaysleepnow']) });

const expand = v => v === '~' ? os.homedir() : v.startsWith('~/') ? path.join(os.homedir(), v.slice(2)) : v;
export const displayOffPath = (env = process.env) =>
  env.CHROME_BRIDGE_DISPLAY_OFF ? expand(env.CHROME_BRIDGE_DISPLAY_OFF) : path.join(SUPPORT_DIR, 'display-off.json');

/** The mode record, frozen, or null (invalid = off). */
export function validState(v) {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  const { on, generation, setAt, by } = v;
  if (typeof on !== 'boolean' || !Number.isSafeInteger(generation) || generation < 0 ||
      typeof setAt !== 'number' || !Number.isFinite(setAt) || setAt <= 0 || !DISPLAY_OFF_BY.includes(by) ||
      (on && by !== 'panel')) return null;
  return Object.freeze({ on, generation, setAt, by });
}

/** A worker stamp record, or null. */
export function validWorker(v) {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  const { pid, at, ownInputEnd, sleptGeneration } = v;
  if (!Number.isSafeInteger(pid) || pid <= 0 || typeof at !== 'number' || !Number.isFinite(at) || at <= 0 ||
      typeof ownInputEnd !== 'number' || !Number.isFinite(ownInputEnd) || ownInputEnd < 0 ||
      !Number.isSafeInteger(sleptGeneration) || sleptGeneration < 0) return null;
  return Object.freeze({ pid, at, ownInputEnd, sleptGeneration });
}

/**
 * Fable r2 #2: physical input is the user's only while no MyChrome hold is active, at least OWN_GRACE_MS after
 * MyChrome's own last input (any worker) and at least SET_GRACE_MS after the mode was set.
 * @returns true | false | null (the last-input time is unknown: not proof either way)
 */
export function userReturned({ lastInputAt, ownInputEnd = 0, setAt = 0, holdActive = false } = {}) {
  if (holdActive) return false;
  if (typeof lastInputAt !== 'number' || !Number.isFinite(lastInputAt)) return null;
  return lastInputAt >= setAt + SET_GRACE_MS && lastInputAt >= ownInputEnd + OWN_GRACE_MS;
}
/** `cgevent idle` → when the last HID input happened (epoch ms), read against `readAt` (taken before the read), or null. */
export function lastInputAt(reply, readAt) {
  const s = reply?.idle;
  return typeof s === 'number' && Number.isFinite(s) && s >= 0 && Number.isFinite(readAt) ? readAt - s * 1000 : null;
}

const USER_ABORTS = new Set(['esc', 'shake', 'user', 'tap_disabled_user_input']);
/** Ends that are known not to be the user's: the caller's cancel, the helper's safety limits. */
const NOT_USER_ENDS = new Set(['caller', 'caller_cancel', 'timeout', 'idle']);
const USER_CODES = new Set(['user_cancelled', 'user_interrupted']);
const count = v => Number.isInteger(v) && v >= 0 ? v : null;

/**
 * The finite facts of how a lease tenure's last turn ended: a runInputAction result (`kind:'result'`), its error
 * (`'error'`), or a kept hold's releaseKept reply (`'kept_end'`). Only these fields are read; no text.
 */
export function endFacts(x, { kind, takeover = true, cancelled = false, userInputHeld = false, abortedBy = null } = {}) {
  const o = x && typeof x === 'object' ? x : {};
  const end = kind === 'kept_end' ? o : (o.end && typeof o.end === 'object' ? o.end : o.reply && typeof o.reply === 'object' ? o.reply : null);
  const tk = end?.takeover && typeof end.takeover === 'object' ? end.takeover : null;
  const by = o.terminalAbortedBy || abortedBy || o.by || tk?.abortedBy || null;
  return {
    kind, takeover: !!takeover, outcome: o.outcome ?? null, late: o.late === true, handedOver: !!o.handedOver, kept: !!o.kept,
    swallowedKeys: count(tk?.swallowedKeys), swallowedPointer: count(tk?.swallowedPointer),
    interrupted: !!(o.interrupted || end?.interrupted), terminalInterrupted: o.terminalInterrupted === true,
    abortedBy: typeof by === 'string' ? by : null,
    inputReleased: o.inputReleased === true ? true : o.inputReleased === false ? false : null,
    releaseReason: o.releaseReason === 'human_handoff' ? 'human_handoff' : null,
    code: typeof o.code === 'string' ? o.code : null, lateUser: o.lateUser === true,
    helperUnconfirmed: o.helperStop === 'unconfirmed', cancelled: !!cancelled, userInputHeld: !!userInputHeld,
  };
}

/**
 * Fable r2 #1: how a tenure ended decides the cleanup.
 *   'clean'    an agent end with no sign of the user: the display goes back to sleep;
 *   'user'     the user ended or touched it (Esc twice, a shake, swallowed or interrupting input): the mode ends;
 *   'handoff'  handed to the user (wait_for_user), or a hand-off of this worker is pending: the mode ends;
 *   'transfer' another agent took the takeover over: nothing now (its own end decides);
 *   'kept'     the job keeps its hold: its end decides;
 *   'unknown'  no proof either way: neither (the display stays as it is, the mode stays on).
 * `kind:'request'` (the panel's initial sleep) and `'tool'` (wake_screen) have no takeover.
 */
export function classifyEnd(f) {
  if (!f || typeof f !== 'object') return 'unknown';
  if (f.kind === 'request') return 'clean';
  if (f.handedOver) return 'transfer';
  if (f.kept) return 'kept';
  if (f.releaseReason === 'human_handoff' || f.pendingHandoff) return 'handoff';
  if (f.kind === 'tool') return 'clean';
  if (USER_ABORTS.has(f.abortedBy) || USER_CODES.has(f.code) || f.interrupted || f.lateUser || f.userInputHeld ||
      f.swallowedKeys > 0 || f.swallowedPointer > 0 || f.outcome === 'user') return 'user';
  if (f.cancelled || f.helperUnconfirmed || f.inputReleased === false) return 'unknown';
  if ((f.terminalInterrupted || f.code === 'task_hold_lost') && !NOT_USER_ENDS.has(f.abortedBy)) return 'unknown';
  const counted = f.swallowedKeys === 0 && f.swallowedPointer === 0;
  if (f.kind === 'error') return 'clean';
  if (f.kind === 'result') return f.outcome === 'ok' && !f.late && (!f.takeover || (counted && f.inputReleased === true)) ? 'clean' : 'unknown';
  if (f.kind === 'kept_end') return counted && f.inputReleased === true ? 'clean' : 'unknown';
  return 'unknown';
}

/**
 * The production adapter: plain files and the fixed command (tests pass fakes instead; `spawn` is injectable so the argv
 * can be checked without running anything).
 * sleepDisplays settles only once the command's process has exited (r1 A2): exit 0 resolves, any other exit or a spawn
 * failure rejects with `settled: true`. Past `timeoutMs` it sends SIGTERM, after `termGraceMs` SIGKILL; it still waits for
 * the exit. Only when the process has not exited `killGraceMs` after SIGKILL (stuck in the kernel) does it reject with
 * `settled: false` (code `display_sleep_unconfirmed`): an explicit unknown. Worst case 5 + 2 + 3 = 10 s.
 */
export function realPowerAdapter({ spawn = spawnChild, timeoutMs = 5000, termGraceMs = 2000, killGraceMs = 3000 } = {}) {
  return {
    now: () => Date.now(),
    readFile: p => readFileSync(p, 'utf8'),
    writeFileAtomic(p, text) {
      mkdirSync(path.dirname(p), { recursive: true, mode: 0o700 });
      const tmp = `${p}.${process.pid}.tmp`;
      writeFileSync(tmp, text, { mode: 0o600 });
      renameSync(tmp, p);
    },
    listDir: d => readdirSync(d),
    removeFile: p => rmSync(p, { force: true }),
    alive(pid) { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } },
    sleepDisplays: () => new Promise((resolve, reject) => {
      const failure = (code, settled) => Object.assign(new Error(code), { code, settled });
      let child, over = false, stopping = null, timer = null;
      const finish = fn => { if (over) return; over = true; clearTimeout(timer); fn(); };
      try { child = spawn(DISPLAY_SLEEP_COMMAND.file, [...DISPLAY_SLEEP_COMMAND.args], { stdio: 'ignore' }); }
      catch (e) { reject(Object.assign(e, { settled: true })); return; }
      // A spawn failure has no process (no pid); an error after the spawn (a failed kill) waits for the exit as before.
      child.once('error', e => { if (child.pid == null) finish(() => reject(Object.assign(e, { settled: true }))); });
      child.once('exit', code => finish(() => code === 0 ? resolve()
        : reject(failure(stopping ? 'display_sleep_timeout' : `display_sleep_exit_${code}`, true))));
      const signal = sig => { stopping = sig; try { child.kill(sig); } catch {} };
      timer = setTimeout(() => {
        signal('SIGTERM');
        timer = setTimeout(() => {
          signal('SIGKILL');
          timer = setTimeout(() => finish(() => reject(failure('display_sleep_unconfirmed', false))), killGraceMs);
        }, termGraceMs);
      }, timeoutMs);
    }),
    endWake: () => {},
  };
}

/** One worker's view of the mode: reads, the compare-and-set end, its stamp file, the sleep command. */
export function createDisplayOff({ adapter, file = displayOffPath(), pid = process.pid } = {}) {
  const a = adapter;
  const workerDir = path.join(path.dirname(file), 'display-off-workers');
  const mine = path.join(workerDir, `${pid}.json`);
  let stamp = { ownInputEnd: 0, sleptGeneration: 0 };
  const parse = text => { try { return JSON.parse(text); } catch { return null; } };
  const read = () => { let text; try { text = a.readFile(file); } catch { return null; } return validState(parse(text)); };
  const workers = () => {
    let names = [];
    try { names = a.listDir(workerDir); } catch { return []; }
    const out = [];
    for (const n of names) {
      if (!/^\d+\.json$/.test(n)) continue;
      let w = null;
      try { w = validWorker(parse(a.readFile(path.join(workerDir, n)))); } catch {}
      if (w && String(w.pid) === n.slice(0, -5) && (w.pid === pid || a.alive(w.pid))) out.push(w);
    }
    return out;
  };
  return {
    file, workerDir,
    read,
    /** The mode record when it is on, else null. */
    on() { const s = read(); return s && s.on ? s : null; },
    /** End the mode seen as `seen`, only if it is still that generation and on (a newer panel write wins). */
    end(seen, by) {
      if (!seen || !['user_return', 'user_takeover', 'handoff'].includes(by)) return false;
      const cur = read();
      if (!cur || !cur.on || cur.generation !== seen.generation) return false;
      try {
        a.writeFileAtomic(file, JSON.stringify({ on: false, generation: cur.generation + 1, setAt: a.now(), by }));
        return true;
      } catch { return false; }
    },
    /** This worker's stamp file (written on arm, after its own wake and at each cleanup; never lowered). */
    publish({ ownInputEnd = 0, sleptGeneration = 0 } = {}) {
      stamp = { ownInputEnd: Math.max(stamp.ownInputEnd, Number.isFinite(ownInputEnd) ? ownInputEnd : 0),
        sleptGeneration: Math.max(stamp.sleptGeneration, Number.isSafeInteger(sleptGeneration) ? sleptGeneration : 0) };
      try { a.writeFileAtomic(mine, JSON.stringify({ pid, at: a.now(), ...stamp })); return true; } catch { return false; }
    },
    workers,
    /** The latest own-input end of any live worker of this build (this one included). */
    ownInputEnd() { return Math.max(stamp.ownInputEnd, 0, ...workers().map(w => w.ownInputEnd)); },
    /** A live worker already performed the initial sleep of `generation`. */
    slept(generation) { return workers().some(w => w.sleptGeneration >= generation); },
    removeWorker() { try { a.removeFile(mine); } catch {} },
    /** The fixed command, awaited; this worker's own wake assertion is ended first. */
    async sleep() { try { await a.endWake?.(); } catch {} return a.sleepDisplays(); },
  };
}
