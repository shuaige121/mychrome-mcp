#!/usr/bin/env node
/* PANEL1 (problems-20261101, contracts-batch6.md): the menu-bar panel's power controls, offline only.
 *   1. Keep screen awake holds both IOPM assertions or neither (a refused one rolls the other back and shows it);
 *   2. 「立即关闭显示器 / Turn display off now」: a verified PreventUserIdleSystemSleep first, then display-off.json
 *      (SCREEN1's schema: src/power.js), no display assertion and no user-activity declarations while it is on; the
 *      initial sleep by a live worker under the input lease, else by the panel itself (fixed argv); the button again or
 *      the user's return (input outside a hold, ≥ 1 s after the click and ≥ 2 s after any worker's own input) ends it;
 *      Keep screen awake recomputed (an expired timer stays expired);
 *   3. 「合盖不休眠 / Keep running with lid closed」: `pmset -g` SleepDisabled 1/0/unknown, one administrator prompt with a
 *      fixed command on the user's click, success only when the readback changed, one battery notification per episode;
 *   4. settings sub-texts ≤ 60 zh / 150 en; the activity list shows the duration and only finite details.
 * Everything runs through `bin/cbmenu --power-sim` (the production PowerControl against a recorded fake: no assertion,
 * no pmset/osascript/sysadminctl, no notification reaches the system), `--snapshot` (offscreen PNG) and `--read-activity`.
 * A binary without the sim (an older build) is never started: it would open a real panel (TODO.md, 2026-10-18).
 * PANEL1_CASE=<name>[,…] runs those cases; PANEL1_SNAP_DIR keeps the snapshots; CBMENU_BIN picks the binary.
 * A child process that times out or ends by a signal (or without a status) is not an assertion failure: the case prints
 * `TIMEOUT  [kind] name:` or `SIGNAL  [kind] name:` (never FAIL) and the file exits 124 (Codex QA r1 A3);
 * PANEL1_CHILD_TIMEOUT_MS overrides every child timeout (rerun.sh's watchdog proof). */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync, copyFileSync, statSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { classify } from './ui-strings-scan.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CBMENU = process.env.CBMENU_BIN || path.join(ROOT, 'bin', 'cbmenu');
const CGEVENT = path.join(ROOT, 'bin', 'cgevent');
const TMP = mkdtempSync(path.join(os.tmpdir(), 'panel1-'));
const ONLY = process.env.PANEL1_CASE ? process.env.PANEL1_CASE.split(',') : null;
const SNAP_DIR = process.env.PANEL1_SNAP_DIR || null;

const LID_ON = ['/usr/bin/osascript', '-e', 'do shell script "/usr/bin/pmset -a disablesleep 1" with administrator privileges'];
const LID_OFF = ['/usr/bin/osascript', '-e', 'do shell script "/usr/bin/pmset -a disablesleep 0" with administrator privileges'];
const DISPLAY_SLEEP = ['/usr/bin/pmset', 'displaysleepnow'];
const READ_POWER = ['/usr/bin/pmset', '-g'];
const READ_LOCK = ['/usr/sbin/sysadminctl', '-screenLock', 'status'];
const ALLOWED = [LID_ON, LID_OFF, DISPLAY_SLEEP, READ_POWER, READ_LOCK].map(a => JSON.stringify(a));

/* SCREEN1's schema (src/power.js validState, copied rule for rule). After integration the real one is checked too. */
const BY = ['panel', 'user_return', 'user_takeover', 'handoff'];
function validStateCopy(v) {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  const { on, generation, setAt, by } = v;
  if (typeof on !== 'boolean' || !Number.isSafeInteger(generation) || generation < 0 ||
      typeof setAt !== 'number' || !Number.isFinite(setAt) || setAt <= 0 || !BY.includes(by) || (on && by !== 'panel')) return null;
  return { on, generation, setAt, by };
}
const POWER_JS = path.join(ROOT, 'src', 'power.js');
const realPower = existsSync(POWER_JS) ? await import(pathToFileURL(POWER_JS).href).catch(() => null) : null;
const validators = [['copy', validStateCopy], ...(realPower?.validState ? [['src/power.js', realPower.validState]] : [])];

const cases = [];
const add = (kind, name, label, fn) => cases.push({ kind, name, label, fn });

/** A child that ran past its time or ended by a signal: a harness failure, never the case's FAIL. */
class HarnessError extends Error { constructor(kind, message) { super(message); this.harness = kind; } }
const CHILD_MS = process.env.PANEL1_CHILD_TIMEOUT_MS ? Number(process.env.PANEL1_CHILD_TIMEOUT_MS) : null;
function child(file, args, opts) {
  const timeout = CHILD_MS ?? opts.timeout;
  try { return execFileSync(file, args, { ...opts, timeout, killSignal: 'SIGKILL' }); }
  catch (e) {
    const what = `${path.basename(file)} ${args[0] ?? ''}`.trim();
    if (e.code === 'ETIMEDOUT') throw new HarnessError('TIMEOUT', `${what} ran past ${timeout} ms`);
    if (e.signal || e.status == null) throw new HarnessError('SIGNAL', `${what} ended by ${e.signal ?? 'no exit status'}`);
    throw e;   // a numeric exit status: an ordinary failure of the case
  }
}

/** The sim exists in this binary (looked up in its bytes, never by starting it: an older build opens a real panel). */
const SIM_MARK = 'power-sim needs CHROME_BRIDGE_DISPLAY_OFF and CHROME_BRIDGE_LOCK';
let simChecked = null;
function requireSim() {
  if (simChecked == null) simChecked = existsSync(CBMENU) && readFileSync(CBMENU).includes(Buffer.from(SIM_MARK));
  assert.ok(simChecked, `${CBMENU} has no --power-sim (an older build); not started`);
}
let n = 0;
/** One scenario through the production PowerControl; returns {calls, states, dir}. */
function sim(steps, { lang = 'en' } = {}) {
  requireSim();
  const dir = path.join(TMP, `sim-${++n}`);
  mkdirSync(path.join(dir, 'home'), { recursive: true });
  writeFileSync(path.join(dir, 'scenario.json'), JSON.stringify({ steps }));
  const out = child(CBMENU, ['--power-sim', path.join(dir, 'scenario.json')], { encoding: 'utf8', timeout: 30_000, env: {
    PATH: '/usr/bin:/bin', HOME: path.join(dir, 'home'), TMPDIR: dir, CHROME_BRIDGE_UI_LANG: lang,
    CHROME_BRIDGE_DISPLAY_OFF: path.join(dir, 'support', 'display-off.json'), CHROME_BRIDGE_LOCK: path.join(dir, 'cache', 'input.lock'),
    CHROME_BRIDGE_SETTINGS: path.join(dir, 'settings.json'), CHROME_BRIDGE_ACTIVITY: path.join(dir, 'activity.jsonl') } });
  const r = JSON.parse(out);
  assert.equal(r.ok, true, out);
  for (const c of r.calls.filter(c => c.op === 'run')) assert.ok(ALLOWED.includes(JSON.stringify(c.argv)), `unexpected command ${JSON.stringify(c.argv)}`);
  return { ...r, dir };
}
const after = (r, i) => r.calls.slice(i === 0 ? 0 : r.states[i - 1].calls, r.states[i].calls);
const callsAfter = (r, i) => r.calls.slice(r.states[i].calls);
const runs = (calls, argv) => calls.filter(c => c.op === 'run' && JSON.stringify(c.argv) === JSON.stringify(argv)).length;
const count = (calls, op, type) => calls.filter(c => c.op === op && (type == null || c.type === type)).length;
const last = r => r.states.at(-1);

/* ------------------------------------------------------------------ 1. the assertions */

add('new', 'assert-partial', 'a refused system assertion: no display assertion, no "on"; display ok + system refused never leaves one', () => {
  const r = sim([{ op: 'set', createSystem: 'fail' }, { op: 'keep', mode: 'forever' }, { op: 'tick' }]);
  const s = last(r);
  assert.deepEqual(s.held, { display: false, system: false });
  assert.equal(s.view.keepHeld, false);
  assert.equal(s.view.holdError, 'refused');
  assert.equal(count(r.calls, 'create', 'display'), 0, 'display assertion asked for without the system one');
  assert.equal(count(r.calls, 'declare'), 0, 'activity declared without the assertions');
  // the system one granted, the display one refused: the system one is rolled back (no half "keep screen awake")
  const p = sim([{ op: 'set', createDisplay: 'fail' }, { op: 'keep', mode: 'forever' }, { op: 'tick' }]);
  assert.deepEqual(last(p).held, { display: false, system: false }, JSON.stringify(p.calls));
  assert.equal(count(p.calls, 'create', 'system'), 1);
  assert.equal(count(p.calls, 'release', 'system'), 1, 'partial acquisition not rolled back');
  assert.equal(last(p).view.keepHeld, false);
  assert.equal(last(p).view.holdError, 'refused');
  // tried again after 30 s, not every tick; then both held and the error gone
  const q = sim([{ op: 'set', createDisplay: 'fail' }, { op: 'keep', mode: 'forever' }, { op: 'tick' }, { op: 'ticks', count: 5, advance: 1000 },
    { op: 'set', createDisplay: 'ok' }, { op: 'tick', advance: 10_000 }, { op: 'tick', advance: 20_000 }]);
  assert.equal(count(q.calls, 'create', 'display'), 2, 'retried before 30 s or not at all');
  assert.equal(last(q).view.keepHeld, true);
  assert.equal(last(q).view.holdError, null);
  return 'refused → rolled back, shown, retried after 30 s';
});

add('new', 'real-create-checked', "RealPowerSystem returns no assertion unless IOPMAssertionCreateWithName returned kIOReturnSuccess", () => {
  const r = sim([{ op: 'realCreate', returns: 'error' }, { op: 'realCreate', returns: 'success' }]);
  const res = r.calls.filter(c => c.op === 'realCreate');
  assert.equal(res.length, 2);
  assert.equal(res[0].id, null, 'an error result was taken as an assertion');
  assert.ok(Number.isInteger(res[1].id) && res[1].id > 0, JSON.stringify(res[1]));
  return 'error → nil, success → id';
});

add('guard', 'keep-awake-unchanged', 'Keep screen awake as before: both assertions, user activity declared now and every 50 s, both released when off', () => {
  const r = sim([{ op: 'keep', mode: 'forever' }, { op: 'tick' }, { op: 'ticks', count: 18, advance: 10_000 }, { op: 'keep', mode: 'off' }, { op: 'tick' }]);
  assert.equal(r.states[1].view.keepHeld, true);
  assert.equal(count(after(r, 1), 'declare'), 1, 'not declared at once');
  assert.equal(count(after(r, 2), 'declare'), 3, '180 s: every > 50 s');
  assert.deepEqual(last(r).held, { display: false, system: false });
  assert.equal(count(after(r, 4), 'release', 'display') + count(after(r, 4), 'release', 'system'), 2);
  return '1 + 3 declarations in 3 min, released';
});

/* ------------------------------------------------------------------ 2. display off */

add('new', 'off-system-verified', 'the button: a refused PreventUserIdleSystemSleep → no state written, no sleep, the failure shown', () => {
  const r = sim([{ op: 'set', createSystem: 'fail' }, { op: 'tick' }, { op: 'press' }]);
  const s = last(r);
  assert.equal(s.file, null, 'the mode was written without the system assertion');
  assert.equal(runs(r.calls, DISPLAY_SLEEP), 0);
  assert.equal(s.view.displayOff, 'off');
  assert.equal(s.view.displayOffError, 'system_refused');
  return 'nothing written, nothing slept';
});

add('new', 'off-no-worker', 'no worker: the panel writes the mode (SCREEN1 schema) and runs `pmset displaysleepnow` once; no display assertion or activity for 3 min', () => {
  const r = sim([{ op: 'keep', mode: 'forever' }, { op: 'tick' }, { op: 'press' }, { op: 'ticks', count: 18, advance: 10_000 }]);
  const press = r.states[2];
  for (const [name, v] of validators) assert.ok(v(press.file), `${name} rejects the panel's record ${JSON.stringify(press.file)}`);
  assert.equal(press.file.on, true);
  assert.equal(press.file.by, 'panel');
  assert.equal(press.file.generation, 1);
  const c = after(r, 2);
  assert.equal(count(c, 'release', 'display'), 1, 'display assertion kept while off');
  assert.equal(count(c, 'release', 'activity'), 1, 'the user-activity assertion kept while off');
  assert.equal(count(c, 'release', 'system'), 0, 'system assertion dropped');
  assert.equal(runs(c, DISPLAY_SLEEP), 1);
  const later = after(r, 3);
  assert.equal(count(later, 'declare'), 0, 'user activity declared while the display is off');
  assert.equal(count(later, 'create', 'display'), 0);
  assert.equal(runs(r.calls, DISPLAY_SLEEP), 1, 'slept again');
  assert.deepEqual(last(r).held, { display: false, system: true });
  assert.equal(last(r).view.displayOff, 'on');
  assert.equal(last(r).view.keepHeld, false);
  return `record ${JSON.stringify(press.file)}`;
});

add('new', 'off-worker-sleeps', 'a live worker: the panel only writes the request; the worker sleeps under the lease (sleptGeneration) → "on"', () => {
  const r = sim([{ op: 'worker', pid: 4242 }, { op: 'tick' }, { op: 'press' }, { op: 'ticks', count: 3, advance: 1000 },
    { op: 'worker', pid: 4242, sleptGeneration: 1 }, { op: 'tick' }, { op: 'worker', pid: 4242, sleptGeneration: 1, alive: false }, { op: 'ticks', count: 3 }]);
  assert.equal(r.states[2].view.displayOff, 'waiting');
  assert.equal(r.states[3].view.displayOff, 'waiting');
  assert.equal(r.states[5].view.displayOff, 'on');
  assert.equal(last(r).view.displayOff, 'on');
  assert.equal(runs(r.calls, DISPLAY_SLEEP), 0, 'the panel slept the display although a worker did it (or once it left)');
  assert.deepEqual(last(r).held, { display: false, system: true });
  // the worker leaves before doing it: nobody holds input, the panel does it once
  const g = sim([{ op: 'worker', pid: 4242 }, { op: 'press' }, { op: 'tick' }, { op: 'worker', pid: 4242, alive: false }, { op: 'tick' }, { op: 'tick' }]);
  assert.equal(g.states[2].view.displayOff, 'waiting');
  assert.equal(runs(g.calls, DISPLAY_SLEEP), 1);
  assert.equal(last(g).view.displayOff, 'on');
  return 'waiting → on, 0 panel sleeps; worker gone → 1';
});

add('new', 'handover-pending', "a rebuilt panel keeps a pending initial sleep pending (no \"off\" without evidence) and does it when the worker leaves", () => {
  // the request is with a live worker when the panel is replaced
  const r = sim([{ op: 'worker', pid: 4242 }, { op: 'press' }, { op: 'tick' }, { op: 'handover' }, { op: 'restart' }, { op: 'tick' }, { op: 'tick' },
    { op: 'worker', pid: 4242, alive: false }, { op: 'tick' }, { op: 'ticks', count: 3 }]);
  assert.equal(r.states[2].view.displayOff, 'waiting');
  assert.equal(r.states[5].view.displayOff, 'waiting', 'the new panel showed "off" without completion evidence');
  assert.equal(r.states[6].view.displayOff, 'waiting');
  assert.equal(runs(r.calls.slice(0, r.states[7].calls), DISPLAY_SLEEP), 0, 'slept while the worker that should do it was alive');
  assert.equal(r.states[8].view.displayOff, 'on', 'the worker left before sleeping and the new panel did not take it over');
  assert.equal(runs(r.calls, DISPLAY_SLEEP), 1);
  assert.equal(last(r).done, 1);
  // the worker slept, the old panel saw it, the worker left, then the hand-over: "on" and no second sleep
  const w = sim([{ op: 'worker', pid: 4242 }, { op: 'press' }, { op: 'worker', pid: 4242, sleptGeneration: 1 }, { op: 'tick' },
    { op: 'worker', pid: 4242, sleptGeneration: 1, alive: false }, { op: 'handover' }, { op: 'restart' }, { op: 'ticks', count: 3 }]);
  assert.equal(last(w).view.displayOff, 'on');
  assert.equal(runs(w.calls, DISPLAY_SLEEP), 0, 'slept again after the worker that did it had left');
  // the panel's own sleep before the hand-over is evidence too
  const p = sim([{ op: 'press' }, { op: 'handover' }, { op: 'restart' }, { op: 'ticks', count: 3 }]);
  assert.equal(last(p).view.displayOff, 'on');
  assert.equal(runs(p.calls, DISPLAY_SLEEP), 1);
  // a mode with no evidence at all (written while no panel ran): pending; the lock held → nothing; free → the panel sleeps
  const n = sim([{ op: 'set', idle: null }, { op: 'state', json: { on: true, generation: 5, setAt: 5, by: 'panel' } }, { op: 'lock', pid: 5151 },
    { op: 'tick' }, { op: 'unlock' }, { op: 'tick' }]);
  assert.equal(n.states[3].view.displayOff, 'waiting');
  assert.equal(runs(after(n, 3), DISPLAY_SLEEP), 0);
  assert.equal(last(n).view.displayOff, 'on');
  assert.equal(runs(after(n, 5), DISPLAY_SLEEP), 1);
  return 'pending kept across the hand-over; worker gone → 1 sleep; evidence → none';
});

add('new', 'off-generation', "the request's generation is above the file's and every worker's sleptGeneration", () => {
  const r = sim([{ op: 'worker', pid: 4242, sleptGeneration: 7 }, { op: 'state', json: { on: false, generation: 3, setAt: 5, by: 'user_return' } }, { op: 'press' }]);
  assert.equal(last(r).file.generation, 8, JSON.stringify(last(r).file));
  const f = sim([{ op: 'state', json: { on: false, generation: 3, setAt: 5, by: 'handoff' } }, { op: 'press' }]);
  assert.equal(last(f).file.generation, 4);
  return 'generation 8 over sleptGeneration 7; 4 over file 3';
});

add('new', 'off-lock-held', 'no worker but the input lock held (an agent without a stamp): no panel sleep until it is free', () => {
  const r = sim([{ op: 'lock', pid: 5151 }, { op: 'press' }, { op: 'tick' }, { op: 'unlock' }, { op: 'tick' }]);
  assert.equal(r.states[1].view.displayOff, 'waiting');
  assert.equal(runs(after(r, 1), DISPLAY_SLEEP) + runs(after(r, 2), DISPLAY_SLEEP), 0, 'slept during a hold');
  assert.equal(runs(after(r, 4), DISPLAY_SLEEP), 1);
  assert.equal(last(r).view.displayOff, 'on');
  return 'held → waiting; free → 1 sleep';
});

add('new', 'user-return', "the user's input ≥ 1 s after the click ends the mode (by user_return); Keep screen awake comes back", () => {
  const r = sim([{ op: 'keep', mode: 'forever' }, { op: 'tick' }, { op: 'press' },
    { op: 'set', idle: 0.1 }, { op: 'tick', advance: 500 },              // the click's own movement (input at +0.4 s)
    { op: 'set', idle: 3600 }, { op: 'tick', advance: 5000 },
    { op: 'set', idle: 0.2 }, { op: 'tick', advance: 1000 }]);
  assert.equal(r.states[4].file.on, true, 'the click itself ended the mode');
  assert.equal(r.states[6].file.on, true);
  const end = last(r);
  assert.equal(end.file.on, false);
  assert.equal(end.file.by, 'user_return');
  assert.equal(end.file.generation, 2);
  for (const [name, v] of validators) assert.ok(v(end.file), `${name} rejects ${JSON.stringify(end.file)}`);
  assert.equal(end.view.displayOff, 'off');
  assert.equal(end.view.keepHeld, true, 'Keep screen awake (forever) not recomputed');
  assert.equal(count(after(r, 8), 'declare'), 1);
  return 'ended by user_return, keep-awake held again';
});

add('new', 'own-input-not-user', "an agent's input is not the user's: input during a hold, or < 2 s after a worker's own input, keeps the mode", () => {
  const r = sim([{ op: 'press' }, { op: 'lock', pid: 5151 }, { op: 'set', idle: 0 }, { op: 'tick', advance: 3000 }, { op: 'tick', advance: 3000 }]);
  assert.equal(last(r).file.on, true, 'input under a live hold counted as the user');
  // a worker published its own input end 1.5 s ahead; input at that moment and 1 s later is its own
  const w = sim([{ op: 'press' }, { op: 'advance', advance: 3000 }, { op: 'worker', pid: 4242, ownInputEndIn: 0, sleptGeneration: 1 },
    { op: 'set', idle: 0 }, { op: 'tick', advance: 1000 }, { op: 'tick', advance: 500 }, { op: 'tick', advance: 1000 }]);
  assert.equal(w.states[4].file.on, true, 'input 1 s after a worker\'s own input counted as the user');
  assert.equal(w.states[5].file.on, true, 'input 1.5 s after a worker\'s own input counted as the user');
  assert.equal(last(w).file.on, false, 'input 2.5 s after it is the user\'s');
  // a stale lock (owner gone or older than 90 s) is no hold
  const s = sim([{ op: 'press' }, { op: 'lock', pid: 5151, sinceAgo: 95_000 }, { op: 'set', idle: 0 }, { op: 'tick', advance: 3000 }]);
  assert.equal(last(s).file.on, false);
  const d = sim([{ op: 'press' }, { op: 'lock', pid: 5151, alive: false }, { op: 'set', idle: 0 }, { op: 'tick', advance: 3000 }]);
  assert.equal(last(d).file.on, false);
  // unknown idle is no proof
  const u = sim([{ op: 'press' }, { op: 'set', idle: null }, { op: 'tick', advance: 3000 }]);
  assert.equal(last(u).file.on, true);
  return 'hold, worker grace, stale lock, unknown idle';
});

add('new', 'button-again', 'the button again ends the mode (by panel) and Keep screen awake is held again', () => {
  const r = sim([{ op: 'keep', mode: 'forever' }, { op: 'tick' }, { op: 'press' }, { op: 'tick' }, { op: 'press' }, { op: 'tick', advance: 60_000 }]);
  assert.equal(r.states[4].file.on, false);
  assert.equal(r.states[4].file.by, 'panel');
  assert.equal(r.states[4].view.keepHeld, true);
  assert.equal(r.states[4].view.displayOff, 'off');
  assert.equal(count(after(r, 4), 'create', 'display'), 1);
  assert.ok(count(after(r, 4), 'declare') + count(after(r, 5), 'declare') >= 1, 'activity declarations did not resume');
  return 'off by panel; keep-awake back';
});

add('new', 'expired-not-resurrected', 'a Keep screen awake timer that expires while the display is off stays expired after the mode ends', () => {
  const r = sim([{ op: 'keep', mode: '15' }, { op: 'tick' }, { op: 'press' }, { op: 'ticks', count: 20, advance: 60_000 }, { op: 'press' }, { op: 'tick' }]);
  assert.equal(r.states[3].keepMode, 'off', 'the timer did not expire during the mode');
  assert.equal(r.states[3].file.on, true);
  const end = last(r);
  assert.equal(end.file.on, false);
  assert.equal(end.view.keepHeld, false, 'an expired timer was resurrected');
  assert.deepEqual(end.held, { display: false, system: false });
  assert.equal(count(callsAfter(r, 3), 'create', 'display'), 0);
  return 'expired during the mode, off after it';
});

add('new', 'worker-end', "SCREEN1's ends (user_takeover, handoff) read as off; the assertions follow", () => {
  for (const by of ['user_takeover', 'handoff']) {
    const r = sim([{ op: 'keep', mode: 'forever' }, { op: 'tick' }, { op: 'press' }, { op: 'tick' },
      { op: 'state', json: { on: false, generation: 2, setAt: 1, by } }, { op: 'tick' }]);
    assert.equal(last(r).view.displayOff, 'off', by);
    assert.equal(last(r).view.keepHeld, true, by);
    assert.equal(count(after(r, 5), 'create', 'display'), 1, by);
  }
  return 'both ends';
});

add('new', 'invalid-state-off', 'a record outside the schema reads as off (no system assertion for it, nothing slept)', () => {
  const bad = [{ on: true, generation: 1, setAt: 5, by: 'user_return' }, { on: true, generation: -1, setAt: 5, by: 'panel' },
    { on: true, generation: 1.5, setAt: 5, by: 'panel' }, { on: 'true', generation: 1, setAt: 5, by: 'panel' }, { on: 1, generation: 1, setAt: 5, by: 'panel' },
    { on: true, generation: 1, setAt: 0, by: 'panel' }, { on: true, generation: 1, setAt: 5, by: 'agent' }, { on: true, generation: 1, by: 'panel' }];
  for (const json of bad) {
    for (const [name, v] of validators) assert.equal(v(json), null, `${name} accepts ${JSON.stringify(json)}`);
    // idle unknown: the user-return rule must not be what ends a wrongly accepted "on" (a 1970 setAt reads as "back since")
    const r = sim([{ op: 'set', idle: null }, { op: 'state', json }, { op: 'tick' }, { op: 'tick' }]);
    assert.equal(last(r).view.displayOff, 'off', JSON.stringify(json));
    assert.deepEqual(last(r).held, { display: false, system: false }, JSON.stringify(json));
    assert.equal(last(r).file?.on, json.on, `${JSON.stringify(json)} was rewritten`);
    assert.equal(runs(r.calls, DISPLAY_SLEEP), 0, JSON.stringify(json));
  }
  const t = sim([{ op: 'state', text: '{"on":true,' }, { op: 'tick' }]);
  assert.equal(last(t).view.displayOff, 'off');
  // and a valid one with extra keys is read (idle unknown: a 1970 setAt would otherwise read as the user being back since)
  const ok = sim([{ op: 'set', idle: null }, { op: 'state', json: { on: true, generation: 4, setAt: 5, by: 'panel', extra: 'x' } }, { op: 'tick' }]);
  assert.equal(last(ok).view.displayOff, 'on');
  assert.deepEqual(last(ok).held, { display: false, system: true });
  return `${bad.length} invalid + 1 torn read as off`;
});

add('new', 'sleep-failed', "`pmset displaysleepnow` failing cancels the mode (no false \"off\"), with the failure shown", () => {
  const r = sim([{ op: 'set', displaySleepCode: 1 }, { op: 'tick' }, { op: 'press' }, { op: 'tick' }]);
  assert.equal(last(r).file.on, false);
  assert.equal(last(r).file.by, 'panel');
  assert.equal(last(r).view.displayOff, 'off');
  assert.equal(last(r).view.displayOffError, 'sleep_failed');
  assert.deepEqual(last(r).held, { display: false, system: false });
  return 'cancelled, shown';
});

add('new', 'exit-ends-mode', 'Quit or a signal ends the mode and releases everything; a hand-over to a rebuilt panel keeps the mode', () => {
  const r = sim([{ op: 'keep', mode: 'forever' }, { op: 'tick' }, { op: 'press' }, { op: 'leave' }]);
  assert.equal(last(r).file.on, false);
  assert.equal(last(r).file.by, 'panel');
  assert.deepEqual(last(r).held, { display: false, system: false });
  const h = sim([{ op: 'press' }, { op: 'handover' }]);
  assert.equal(last(h).file.on, true, 'a hand-over ended the mode');
  assert.deepEqual(last(h).held, { display: false, system: false });
  return 'quit ends, hand-over keeps';
});

add('new', 'fixed-argv', 'every command is one of five fixed argv lists; the display sleep is `displaysleepnow` (never `sleepnow`)', () => {
  const r = sim([{ op: 'tick' }, { op: 'refresh' }, { op: 'press' }, { op: 'lid' }, { op: 'lid' }, { op: 'tick', advance: 61_000 }]);
  const all = r.calls.filter(c => c.op === 'run').map(c => JSON.stringify(c.argv));
  assert.ok(all.includes(JSON.stringify(DISPLAY_SLEEP)), all.join('\n'));
  assert.ok(all.includes(JSON.stringify(LID_ON)) && all.includes(JSON.stringify(LID_OFF)), all.join('\n'));
  assert.ok(all.includes(JSON.stringify(READ_LOCK)) && all.includes(JSON.stringify(READ_POWER)), all.join('\n'));
  assert.ok(all.every(a => !/"sleepnow"|-c disablesleep|sudo/.test(a)), all.join('\n'));
  return `${all.length} commands, ${new Set(all).size} distinct`;
});

add('new', 'screen-lock', '`sysadminctl -screenLock status` → off / on (immediate or a delay) / unknown, read when the panel opens', () => {
  const v = out => last(sim([{ op: 'set', screenLockOut: out }, { op: 'refresh' }])).view.screenLock;
  assert.equal(v('screenLock is off'), 'off');
  assert.equal(v('screenLock delay is immediate'), 'on');
  assert.equal(v('screenLock delay is 300 seconds'), 'on');
  assert.equal(v('something else'), 'unknown');
  return 'off, on, on, unknown';
});

/* ------------------------------------------------------------------ 3. the lid toggle */

const pmsetThisMac = 'System-wide power settings:\n SleepDisabled\t\t1\nCurrently in use:\n standby              1\n sleep                0 (sleep prevented by caffeinate)\n displaysleep         10\n';
add('new', 'lid-parse', '`pmset -g` SleepDisabled → 1 / 0 / unknown (no line, another value, a failed read): unknown is never off', () => {
  const v = (raw, code = 0) => last(sim([{ op: 'set', pmsetRaw: raw, pmsetCode: code }, { op: 'tick' }])).view;
  assert.equal(v(pmsetThisMac).lid, 1);
  assert.equal(v('System-wide power settings:\n SleepDisabled\t\t0\nCurrently in use:\n').lid, 0);
  for (const raw of ['System-wide power settings:\nCurrently in use:\n sleep 0\n', ' SleepDisabled\t\t2\n', ' SleepDisabled 1 extra\n', '']) {
    const s = v(raw);
    assert.equal(s.lid, null, JSON.stringify(raw));
    assert.equal(s.lidRead, true);
  }
  assert.equal(v(pmsetThisMac, 1).lid, null, 'a failed pmset read as a value');
  return '1, 0, unknown ×5';
});

add('new', 'lid-admin', "the click: one administrator prompt (fixed command), then the readback; on → off by this toggle; 'outside MyChrome' when not set here", () => {
  const r = sim([{ op: 'tick' }, { op: 'lid' }, { op: 'lid' }]);
  assert.equal(r.states[0].view.lid, 0);
  const on = after(r, 1), off = after(r, 2);
  assert.deepEqual(on.filter(c => c.op === 'run').map(c => c.argv), [LID_ON, READ_POWER]);
  assert.equal(r.states[1].view.lid, 1);
  assert.equal(r.states[1].view.lidByPanel, true);
  assert.equal(r.states[1].lidRecord?.value, 1);
  assert.deepEqual(off.filter(c => c.op === 'run').map(c => c.argv), [LID_OFF, READ_POWER]);
  assert.equal(r.states[2].view.lid, 0);
  assert.equal(r.states[2].lidRecord, null);
  const outside = sim([{ op: 'set', sleepDisabled: 1 }, { op: 'tick' }]);
  assert.equal(last(outside).view.lid, 1);
  assert.equal(last(outside).view.lidByPanel, false);
  const unknown = sim([{ op: 'set', sleepDisabled: null }, { op: 'tick' }, { op: 'lid' }]);
  assert.deepEqual(after(unknown, 2).filter(c => c.op === 'run').map(c => c.argv), [LID_ON, READ_POWER], 'unknown: the click turns it on');
  return 'on, off, outside, unknown → on';
});

add('new', 'lid-cancel', 'a cancelled, refused, timed-out or ineffective prompt leaves the state as read back; no success shown', () => {
  for (const [admin, note] of [['cancel', 'cancelled'], ['deny', 'denied'], ['timeout', 'denied'], ['noeffect', 'unchanged']]) {
    const r = sim([{ op: 'set', admin }, { op: 'tick' }, { op: 'lid' }]);
    const s = last(r);
    assert.equal(s.view.lid, 0, admin);
    assert.equal(s.view.lidNote, note, admin);
    assert.equal(s.view.lidBusy, false, admin);
    assert.equal(s.lidRecord, null, admin);
    assert.equal(runs(after(r, 2), READ_POWER), 1, `${admin}: not read back`);
  }
  return 'cancel, deny, timeout, no effect';
});

add('new', 'lid-unknown-before', "state unknown before the click: a cancelled or refused prompt stays cancelled whatever the readback; an 'on' readback is never claimed as MyChrome's", () => {
  for (const [admin, note] of [['cancel', 'cancelled'], ['deny', 'denied'], ['timeout', 'denied']]) {
    // this Mac: SleepDisabled is already 1, but the read before the click failed
    const r = sim([{ op: 'set', sleepDisabled: 1, pmsetCode: 1 }, { op: 'tick' }, { op: 'set', pmsetCode: 0, admin }, { op: 'lid' }]);
    assert.equal(r.states[1].view.lid, null, `${admin}: the first read was not unknown`);
    const s = last(r);
    assert.equal(s.view.lidNote, note, `${admin}: a readback of 1 hid the ${note} prompt`);
    assert.equal(s.lidRecord, null, `${admin}: recorded as set by MyChrome`);
    assert.equal(s.view.lidByPanel, false, admin);
    assert.equal(s.view.lid, 1, admin);
  }
  const a = sim([{ op: 'set', sleepDisabled: 0, pmsetCode: 1 }, { op: 'tick' }, { op: 'set', pmsetCode: 0, admin: 'allow' }, { op: 'lid' }]);
  assert.equal(last(a).view.lid, 1);
  assert.equal(last(a).view.lidNote, 'unconfirmed');
  assert.equal(last(a).lidRecord, null, 'an unconfirmed transition recorded as MyChrome\'s');
  assert.equal(last(a).view.lidByPanel, false);
  return 'cancel, deny, timeout → unchanged note, no record; allow from unknown → unconfirmed, no record';
});

add('new', 'lid-one-prompt', 'one prompt at a time: clicks while it is open start no second prompt', () => {
  const r = sim([{ op: 'tick' }, { op: 'set', deferRuns: true }, { op: 'lid' }, { op: 'lid' }, { op: 'lid' }, { op: 'set', deferRuns: false }, { op: 'flush' }, { op: 'tick' }]);
  assert.equal(runs(r.calls, LID_ON), 1);
  assert.equal(r.states[3].view.lidBusy, true);
  assert.equal(last(r).view.lid, 1);
  assert.equal(last(r).view.lidBusy, false);
  return '3 clicks, 1 prompt';
});

add('new', 'battery-once', 'lid toggle on and the Mac on battery: one notification per battery episode (and none with the toggle off)', () => {
  const r = sim([{ op: 'set', sleepDisabled: 1 }, { op: 'tick' }, { op: 'set', battery: true }, { op: 'ticks', count: 6, advance: 20_000 },
    { op: 'set', battery: false }, { op: 'ticks', count: 3, advance: 1000 }, { op: 'set', battery: true }, { op: 'ticks', count: 4, advance: 1000 }]);
  const notes = r.calls.filter(c => c.op === 'notify');
  assert.equal(notes.length, 2, `${notes.length} notifications for 2 battery episodes`);
  assert.match(notes[0].text, /battery/);
  assert.ok(notes[0].text.length <= 240, `${notes[0].text.length} chars`);
  assert.equal(r.states[3].view.onBattery, true);
  const off = sim([{ op: 'set', sleepDisabled: 0, battery: true }, { op: 'ticks', count: 4 }]);
  assert.equal(off.calls.filter(c => c.op === 'notify').length, 0);
  const quiet = sim([{ op: 'set', sleepDisabled: 1, battery: true }, { op: 'ticks', count: 4, notify: false }]);
  assert.equal(quiet.calls.filter(c => c.op === 'notify').length, 0, 'notifications turned off in Settings');
  const zh = sim([{ op: 'set', sleepDisabled: 1, battery: true }, { op: 'tick' }], { lang: 'zh' });
  const t = zh.calls.find(c => c.op === 'notify')?.text ?? '';
  assert.match(t, /合盖不休眠/);
  assert.ok([...t].length <= 120, `${[...t].length} chars`);
  return '2 episodes → 2; toggle off → 0; notifications off → 0';
});

/* ------------------------------------------------------------------ 4. text and the activity list */

const SRC = readFileSync(path.join(ROOT, 'src', 'menubar.swift'), 'utf8');
function pairsBetween(startMark, endMark) {
  const start = SRC.indexOf(startMark), end = SRC.indexOf(endMark, start + 1);
  assert.ok(start >= 0 && end > start, `section missing: ${startMark}`);
  const a = SRC.slice(0, start).split('\n').length, b = SRC.slice(0, end).split('\n').length;
  return classify(SRC).filter(r => r.kind === 'pair' && r.line >= a && r.line <= b && !r.raw.includes('\\('));
}
add('new', 'text-budgets', 'settings sub-texts and the new power rows: ≤ 60 zh / 150 en each', () => {
  const rows = [...pairsBetween('@ViewBuilder var settingsPage', '// MARK: 记录'), ...pairsBetween('// PANEL1 power rows: begin', '// PANEL1 power rows: end')];
  assert.ok(rows.length >= 30, `${rows.length} texts found`);
  const over = rows.filter(r => [...r.raw].length > 60 || r.english.length > 150).map(r => `${r.line}: ${[...r.raw].length} zh / ${r.english.length} en ${r.english.slice(0, 50)}`);
  assert.deepEqual(over, []);
  const max = rows.reduce((m, r) => [Math.max(m[0], [...r.raw].length), Math.max(m[1], r.english.length)], [0, 0]);
  return `${rows.length} texts, longest ${max[0]} zh / ${max[1]} en`;
});

add('new', 'activity-row', 'the activity list: duration from `ms`; details are finite words, numbers and booleans only (no text, URL or title)', () => {
  const dir = path.join(TMP, 'activity'); mkdirSync(dir, { recursive: true });
  const log = path.join(dir, 'activity.jsonl');
  writeFileSync(log, [
    { t: 1, tool: 'click', ok: false, code: 'site_blocked', ms: 1234, who: 'x', host: 'a.test', inputDelivery: 'not_sent', stage: 'site_gate', queueMs: 40,
      keyWindowIsTarget: false, title: 'Secret Page Title', url: 'https://a.test/path?q=secret', typed: 'hello world', nested: { a: 1 }, 'bad key': 'x' },
    { t: 2, tool: 'read_page', ok: true, ms: 95, who: 'x', host: 'b.test' }, { t: 3, tool: 'scroll', ok: true, who: 'x' }].map(x => JSON.stringify(x)).join('\n') + '\n');
  const items = JSON.parse(child(CBMENU, ['--read-activity'], { encoding: 'utf8', timeout: 30_000, env: {
    PATH: '/usr/bin:/bin', HOME: path.join(dir), TMPDIR: dir, CHROME_BRIDGE_UI_LANG: 'en', CHROME_BRIDGE_ACTIVITY: log,
    CHROME_BRIDGE_SETTINGS: path.join(dir, 'none.json'), CHROME_BRIDGE_LOCK: path.join(dir, 'input.lock') } }));
  const click = items.find(x => x.tool === 'click');
  assert.equal(click.ms, 1234);
  assert.equal(click.duration, '1.2 s');
  assert.deepEqual(click.details, { code: 'site_blocked', inputDelivery: 'not_sent', keyWindowIsTarget: 'false', queueMs: '40', stage: 'site_gate' });
  assert.equal(items.find(x => x.tool === 'read_page').duration, '95 ms');
  assert.equal(items.find(x => x.tool === 'scroll').duration, null);
  assert.doesNotMatch(JSON.stringify(items), /Secret|hello world|path\?q|nested/);
  return 'duration + 5 finite details; text fields dropped';
});

/* ------------------------------------------------------------------ 5. offscreen snapshots (zh / en) */

const ocr = png => JSON.parse(child(CGEVENT, ['ocr', png, '--langs', 'zh-Hans,en-US'], { encoding: 'utf8', timeout: 120_000,
  env: { PATH: '/usr/bin:/bin', HOME: TMP, TMPDIR: TMP } })).lines.map(l => l.text).join('\n').replace(/\bAl\b/g, 'AI');
function shot(name, lang, args) {
  const dir = path.join(TMP, 'snap'); mkdirSync(dir, { recursive: true });
  const out = path.join(dir, `${name}-${lang}.png`);
  const r = JSON.parse(child(CBMENU, ['--snapshot', out, '--habits', 'none', ...args], { encoding: 'utf8', timeout: 60_000, env: {
    PATH: '/usr/bin:/bin', HOME: dir, TMPDIR: dir, CHROME_BRIDGE_UI_LANG: lang, CHROME_BRIDGE_SETTINGS: path.join(dir, 'none.json'),
    CHROME_BRIDGE_LOCK: path.join(dir, 'cache', 'input.lock'), CHROME_BRIDGE_ACTIVITY: path.join(dir, 'none.jsonl'),
    CHROME_BRIDGE_DISPLAY_OFF: path.join(dir, 'display-off.json'), CHROME_BRIDGE_ONBOARDING: path.join(dir, 'onboarding.json'), CHROME_BRIDGE_HABITS: 'off' } }));
  assert.equal(r.w, 360, `${name}-${lang}: ${r.w} pt wide`);
  if (SNAP_DIR) { mkdirSync(SNAP_DIR, { recursive: true }); copyFileSync(out, path.join(SNAP_DIR, `${name}-${lang}.png`)); }
  assert.ok(statSync(out).size > 10_000);
  return { out, h: r.h };
}
const SHOTS = [
  ['status-off', ['--page', 'status'], ['Turn display off now', 'Keep running with lid closed', 'Display and sleep'], ['立即关闭显示器', '合盖不休眠', '屏幕与睡眠']],
  ['display-off-on', ['--page', 'status', '--mode', 'forever', '--display-off', 'on'], ['Display off', 'background work continues', 'Cancel'], ['显示器已关闭', '后台继续运行']],
  ['display-off-waiting', ['--page', 'status', '--display-off', 'waiting', '--screen-lock', 'on'], ['Turning the display off', 'locks when the display sleeps'], ['即将关闭显示器', '会锁屏']],
  ['lid-on', ['--page', 'status', '--lid', 'on'], ['On: the Mac keeps running'], ['已开启']],
  ['lid-outside-battery', ['--page', 'status', '--lid', 'outside', '--battery'], ['set outside MyChrome', 'On battery now'], ['MyChrome 之外', '正在用电池']],
  ['lid-unknown-note', ['--page', 'status', '--lid', 'unknown', '--lid-note', 'cancelled', '--screen-lock', 'unknown'], ['could not be read', 'Cancelled', 'may lock'], ['读不到', '已取消']],
  ['hold-error', ['--page', 'status', '--mode', 'forever', '--hold-error', '--display-off-error', 'system_refused'], ['Keep screen awake failed', 'could not be kept awake'], ['没能保持屏幕常亮']],
  ['settings', ['--page', 'settings', '--demo'], [], []],
  ['records-open', ['--page', 'records', '--demo', '--activity-open'], ['inputDelivery', 'not_sent'], ['inputDelivery']],
];
add('new', 'snapshots', 'offscreen panel snapshots in English and Chinese: the new rows and states render at 360 pt', () => {
  const sizes = [];
  for (const [name, args, en, zh] of SHOTS) {
    for (const [lang, words] of [['en', en], ['zh', zh]]) {
      const { out, h } = shot(name, lang, args);
      sizes.push(`${name}-${lang} ${h}`);
      if (!words.length) continue;
      const text = ocr(out).replace(/\s+/g, ' ');
      // OCR drops or adds spaces around Chinese: Chinese words are compared without spaces
      const has = w => lang === 'zh' ? text.replace(/\s+/g, '').includes(w.replace(/\s+/g, '')) : text.includes(w);
      for (const w of words) assert.ok(has(w), `${name}-${lang} lacks "${w}":\n${text}`);
      if (lang === 'en') assert.equal(/[一-鿿]/.test(text.replace(/中文/g, '')), false, `${name}-en shows Chinese:\n${text}`);
    }
  }
  return sizes.join(', ');
});

/* ------------------------------------------------------------------ run */

let failed = 0, harness = 0, ran = 0;
for (const c of cases) {
  if (ONLY && !ONLY.includes(c.name)) continue;
  ran++;
  try { const d = c.fn(); console.log(`  ok  [${c.kind}] ${c.name}: ${c.label}${d ? ` (${d})` : ''}`); }
  catch (e) {
    if (e?.harness) { harness++; console.log(`${e.harness}  [${c.kind}] ${c.name}: ${e.message}`); continue; }
    failed++; console.log(`FAIL  [${c.kind}] ${c.name}: ${c.label}\n${String(e?.stack || e).split('\n').slice(0, 6).join('\n')}`);
  }
}
console.log(`display-panel: ${ran - failed}/${ran} passed${validators.length > 1 ? ' (schema also checked with src/power.js)' : ' (schema checked with the copied rules; src/power.js not in this tree)'}`);
if (harness) console.log(`display-panel: ${harness} case(s) stopped by a child timeout or signal (exit 124, not a test result)`);
process.exit(harness ? 124 : failed ? 1 : ran ? 0 : 3);
