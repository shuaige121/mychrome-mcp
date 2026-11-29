#!/usr/bin/env node
/* SCREEN1 (problems-20261101, contracts-batch6.md): display-off mode, worker side. While the user's 「立即关闭显示器」 mode
 * is on (src/power.js owns display-off.json), MyChrome lights the displays only under the shared input lease, for a call
 * that needs them, and puts them back to sleep before that lease is released, after a clean agent end only; a user-ended
 * takeover, a hand-off to the user or the user's return ends the mode; task_plan holds -i only; wake_screen is a temporary
 * wake with the same cleanup. Mode off: as before.
 * Production callTool with fake bridges and a fake power adapter (test/display-off-worker.mjs); the two-worker race uses
 * the real shared lease (src/lock.js) with worker B in a forked child. Nothing reaches Chrome, the input helper, pmset or
 * caffeinate. Kinds: new (the fix: each FAILs with src/ at 5a30ace), guard (a limit of the new code), kept (existing
 * behaviour pinned). SCREEN1_CASE=<name>[,…] runs those cases; a watchdog prints TIMEOUT (never FAIL) and exits 124. */
import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { EventEmitter } from 'node:events';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const tmp = mkdtempSync(path.join(os.tmpdir(), 'cb-screen1-'));
for (const k of Object.keys(process.env)) if (/^(CLAUDE_CODE_|KITTY_)/.test(k) || k === 'CLAUDECODE') delete process.env[k];
for (const k of ['MYCHROME_FOCUS_BACKEND', 'CHROME_BRIDGE_RETRY_MAX_MS', 'CHROME_BRIDGE_CALL_BUDGET_MS', 'CHROME_BRIDGE_SECURE_WAIT_MS',
  'CHROME_BRIDGE_IDLE_S', 'CHROME_BRIDGE_IDLE_MAX_MS', 'CHROME_BRIDGE_TAKEOVER', 'CHROME_BRIDGE_TASK_GAP_MS', 'CGEVENT_DRYRUN', 'CGEVENT_BIN',
  'CHROME_BRIDGE_HANDOFF_WAIT_MS']) delete process.env[k];
process.env.TMPDIR = tmp;
const FIXTURE = fileURLToPath(new URL('./display-off-worker.mjs', import.meta.url));
const W = await import('./display-off-worker.mjs');
const P = W.paths(tmp);
Object.assign(process.env, W.workerEnv(tmp, 'A'));
for (const n of ['A', 'B']) mkdirSync(path.join(tmp, `home-${n}`), { recursive: true });
mkdirSync(path.join(tmp, 'lock'), { recursive: true });
for (const n of ['A', 'B']) writeFileSync(path.join(tmp, `agent-${n}.json`), JSON.stringify({ byProfile: { Default: { windowId: 7, name: 'Me' } } }));
const A = await W.boot('A', tmp);
const idx = A.idx;
const POWER = await import('../src/power.js').catch(() => null);
const bridge = await import('../src/bridge.js');
const ONLY = process.env.SCREEN1_CASE ? process.env.SCREEN1_CASE.split(',') : null;
const sleep = ms => new Promise(r => setTimeout(r, ms));

/* ------------------------------------------------------------ fixture */

const readJson = p => { try { return JSON.parse(readFileSync(p, 'utf8')); } catch { return null; } };
const writeJson = (p, v) => { mkdirSync(path.dirname(p), { recursive: true }); const t = `${p}.t`; writeFileSync(t, JSON.stringify(v)); renameSync(t, p); };
const ev = () => (existsSync(P.events) ? readFileSync(P.events, 'utf8') : '').split('\n').filter(Boolean);
const idxOf = (list, re, from = 0) => { for (let i = from; i < list.length; i++) if (re.test(list[i])) return i; return -1; };
const count = (list, re) => list.filter(l => re.test(l)).length;
const mode = () => readJson(P.state);
const setMode = (on, generation, extra = {}) => writeJson(P.state, { on, generation, setAt: Date.now() - 10_000, by: on ? 'panel' : 'user_return', ...extra });
const setDisplay = o => writeJson(P.display, { asleep: false, locked: false, lastUserInputAt: 0, ...o });
const stamp = pid => readJson(path.join(path.dirname(P.state), 'display-off-workers', `${pid}.json`));
const QUEUE = P.lock + '.queue';
const queued = pid => { try { return readdirSync(QUEUE).some(n => n.endsWith('.json') && readJson(path.join(QUEUE, n))?.pid === pid); } catch { return false; } };
/** r1 A3: worker B (a child process) died, was signalled or never booted: infrastructure, never an assertion verdict. The
 * runner prints `INFRA  [kind] case:`, runs no further case and exits 125, which rerun.sh's strict RED rejects. */
class InfraError extends Error {}
const childGone = c => c && (c.exitCode !== null || c.signalCode !== null);
async function waitFor(fn, ms, what) {
  for (const t0 = Date.now(); Date.now() - t0 < ms; await sleep(20)) {
    if (await fn()) return;
    if (childGone(child)) throw new InfraError(`worker B exited (code ${child.exitCode}, signal ${child.signalCode}) while waiting for ${what}`);
  }
  assert.fail(`waited ${ms} ms for ${what}; events: ${ev().join(' | ')}`);
}

class WatchdogTimeout extends Error {}
/** SCREEN1_WATCHDOG_MS=<ms> shortens every watchdog (runs/SCREEN1/rerun.sh's proof that a timeout is never RED). */
const WATCHDOG_MS = Number(process.env.SCREEN1_WATCHDOG_MS) > 0 ? Number(process.env.SCREEN1_WATCHDOG_MS) : null;
async function within(promise, ms, label) {
  ms = WATCHDOG_MS ?? ms;
  const TIMED_OUT = Symbol('t');
  let timer;
  const r = await Promise.race([promise, new Promise(res => { timer = setTimeout(res, ms, TIMED_OUT); })]);
  clearTimeout(timer);
  if (r === TIMED_OUT) throw new WatchdogTimeout(`${label}: still running after ${ms} ms (watchdog)`);
  return r;
}
const run = (tool, args, ms = 30_000) => within(A.run(tool, args), ms, `A ${tool}`);

let child = null;
async function world({ armed = true, display = { asleep: true }, on = true } = {}) {
  for (const t = Date.now(); idx.__taskHoldForTests() && Date.now() - t < 3000;) await sleep(20);
  if (idx.__taskHoldForTests()) await idx.endTaskHold().catch(() => {});
  if (typeof idx.__setDisplayOffForTests === 'function') idx.__setDisplayOffForTests(null);
  if (child) { child.kill(); child = null; }
  idx.__resetPanelTaskForTests(); idx.__resetLedgerForTests(); idx.__resetNativeTargetsForTests();
  idx.__setRetryForTests({ maxMs: 20_000, pauseMs: 50 });
  for (const p of [P.lock, QUEUE, P.events, P.display, P.state, path.join(path.dirname(P.state), 'display-off-workers'), P.gate('A'), P.gate('B')]) rmSync(p, { recursive: true, force: true });
  Object.assign(A.state, { swallowedKeys: 0, abortedBy: null, infoThrows: false, sessionThrows: false, stopAfterKey: null, closed: false,
    onIdle: null, onSleep: null, onKey: null, calls: [], sleepNoEffect: false, displaysRead: 'ok', idleHangClosedMs: 0, sleepReject: null });
  setDisplay(display);
  if (armed) await A.arm(true);   // before the mode is written: arming with the mode on is the panel's request (panel-request)
  if (on) setMode(true, 1);
}
/** Input up to 2 s after this worker's last own input is its own: wait past it (OWN_INPUT_END outlives a case). */
async function pastOwnInput() {
  for (const t0 = Date.now(); Date.now() < idx.__ownInputEndForTests() + 2600 && Date.now() - t0 < 5000;) await sleep(50);
}

/** Worker B: a forked child on the same lock, state file and fake display. */
async function forkB() {
  const env = { ...process.env, ...W.workerEnv(tmp, 'B'), TMPDIR: tmp, SCREEN1_WORKER: 'B', SCREEN1_DIR: tmp };
  const c = fork(FIXTURE, [], { env, stdio: ['ignore', 'pipe', 'pipe', 'ipc'] });
  let out = '';
  c.stdout.on('data', d => { out += d; }); c.stderr.on('data', d => { out += d; });
  const pending = new Map();
  let seq = 0;
  const ready = new Promise((res, rej) => {
    // r1 A3: an exit or a signal is infrastructure: the boot wait and every pending command end with InfraError.
    c.once('exit', (code, signal) => {
      const e = new InfraError(`worker B exited (code ${code}, signal ${signal}): ${out.slice(-1500)}`);
      rej(e);
      for (const p of pending.values()) p.rej(e);
      pending.clear();
    });
    c.on('message', m => {
      if (m.t === 'ready') { if (m.error) rej(new InfraError(`worker B did not boot: ${m.error}`)); else res(m.pid); return; }
      const p = pending.get(m.id); if (!p) return;
      pending.delete(m.id);
      if (m.error) p.rej(new Error(`worker B: ${m.error}`)); else p.res(m.result);
    });
  });
  child = c;
  // SCREEN1_INFRA_PROOF=boot (runs/SCREEN1/rerun.sh): worker B is killed by a signal while it boots.
  if (process.env.SCREEN1_INFRA_PROOF === 'boot') c.kill('SIGKILL');
  const pid = await within(ready, 20_000, 'worker B boot');
  const cmd = (m, ms = 30_000) => within(new Promise((res, rej) => {
    if (childGone(c)) { rej(new InfraError(`worker B is gone (code ${c.exitCode}, signal ${c.signalCode})`)); return; }
    const id = ++seq; pending.set(id, { res, rej });
    try { c.send({ ...m, id }); } catch (e) { pending.delete(id); rej(new InfraError(`worker B unreachable: ${e.message}`)); }
  }), ms, `B ${m.t} ${m.tool || ''}`);
  return { pid, cmd, kill: () => c.kill() };
}

const cases = [];
const add = (kind, name, label, fn) => cases.push({ kind, name, label, fn });
const evidence = [];

/* ------------------------------------------------------------ 1. the two-worker race (Codex r2 #1) */

/**
 * A's re-sleep is paused before it completes (gate-A); B is queued meanwhile. B must not check or wake the screen or send
 * input until A's sleep settled and the lease went to B; B's wake is confirmed before its first input; no A sleep after.
 * `exit`: ordinary (a standalone call), task (task_plan done:true → endTaskHoldNow), handoff (A's job hands its takeover
 * to B between steps: A never sleeps; B, owning the turn, sleeps once at its end).
 */
async function race(exit) {
  await world({ on: false });
  const B = await forkB();
  await B.cmd({ t: 'arm', on: true });
  setMode(true, 1);
  let aRun;
  if (exit === 'standalone-handoff') {
    // A's standalone call is paused at its key until B waits for the lease (inherit): A offers its takeover at its end.
    A.state.onKey = async () => { A.state.onKey = null; await waitFor(() => queued(B.pid), 10_000, 'B queued behind A\'s action'); };
    aRun = run('press_key', { tab: 10, key: 'enter' });
    await waitFor(() => ev().some(l => l === 'A input key'), 10_000, "A's key");
    const [a, b] = await Promise.all([aRun, B.cmd({ t: 'run', tool: 'press_key', args: { tab: 11, key: 'enter' } })]);
    assert.equal(a.isError, false, `A: ${a.text}`);
    assert.equal(b.isError, false, `B: ${b.text}`);
  } else if (exit === 'handoff') {
    const k = await run('press_key', { tab: 10, key: 'enter', task: 'A job' });
    assert.equal(k.isError, false, k.text);
    assert.notEqual(idx.__taskHoldForTests(), null, 'A kept no hold');
    const b = await B.cmd({ t: 'run', tool: 'press_key', args: { tab: 11, key: 'enter' } });
    assert.equal(b.isError, false, `B: ${b.text}`);
    assert.equal(idx.__taskHoldForTests(), null, 'A still holds: no hand-off happened');
  } else {
    writeFileSync(P.gate('A'), '');
    if (exit === 'ordinary') aRun = run('press_key', { tab: 10, key: 'enter' });
    else {
      const plan = await run('task_plan', { task: 'A plan' });
      assert.equal(plan.isError, false, plan.text);
      const k = await run('press_key', { tab: 10, key: 'enter' });
      assert.equal(k.isError, false, k.text);
      aRun = run('task_plan', { done: true });
    }
    await waitFor(() => ev().some(l => l.startsWith('A sleep_start')), 10_000, "A's re-sleep");
    const bRun = B.cmd({ t: 'run', tool: 'press_key', args: { tab: 11, key: 'enter' } });
    await waitFor(() => queued(B.pid), 10_000, 'B queued for the lease');
    await sleep(1500);   // longer than the 1 s settle read-back: only an awaited command still holds the lease here
    const during = ev();
    assert.equal(idxOf(during, /^B (screen_check|wake|input)/), -1, `B checked, woke or sent input while A's sleep was pending: ${during.join(' | ')}`);
    assert.equal(readJson(path.join(P.lock, 'owner.json'))?.pid, process.pid, 'the lease left A before its sleep settled');
    rmSync(P.gate('A'), { force: true });
    const [a, b] = await Promise.all([aRun, bRun]);
    assert.equal(a.isError, false, `A: ${a.text}`);
    assert.equal(b.isError, false, `B: ${b.text}`);
  }
  const e = ev();
  evidence.push(`race-${exit}: ${e.filter(l => !/keepawake|session_close|bindNativeTarget|nativeChrome|begin/.test(l)).join(' | ')}`);
  assert.equal(count(e, /while_asleep/), 0, `input while the displays were asleep: ${e.join(' | ')}`);
  const bFirst = idxOf(e, /^B (screen_check|wake|input)/);
  const bCheck = idxOf(e, /^B screen_check/), bInput = idxOf(e, /^B input/);
  assert.ok(bCheck >= 0 && bInput > bCheck, `B's authoritative check is not before its first input: ${e.join(' | ')}`);
  assert.equal(idxOf(e, /^A sleep_/, bFirst), -1, `a late A sleep after B's turn began: ${e.join(' | ')}`);
  if (exit === 'handoff' || exit === 'standalone-handoff') {
    assert.equal(count(e, /^A sleep_/), 0, `A slept although its takeover went to B: ${e.join(' | ')}`);
    assert.match(e[bCheck], /lock=other/, 'B checks the screen inside the offered turn');
  } else {
    assert.equal(count(e, /^A sleep_start/), 1, `A's sleeps: ${e.join(' | ')}`);
    const aDone = idxOf(e, /^A sleep_done/);
    assert.ok(aDone >= 0 && aDone < bFirst, `B began before A's sleep settled: ${e.join(' | ')}`);
    assert.match(e[idxOf(e, /^A sleep_start/)], /lock=mine/); assert.match(e[aDone], /lock=mine/);
    assert.match(e[bCheck], /lock=mine/, 'B checks the screen only once the lease is its own');
    assert.ok(idxOf(e, /^B wake/) > aDone && idxOf(e, /^B wake/) < bInput, `B's wake is not between A's sleep and B's input: ${e.join(' | ')}`);
  }
  const bSleeps = e.map((l, i) => [l, i]).filter(([l]) => /^B sleep_start/.test(l));
  assert.equal(bSleeps.length, 1, `B's sleeps: ${e.join(' | ')}`);
  assert.ok(bSleeps[0][1] > e.findLastIndex(l => /^B input/.test(l)), 'B slept before its last input');
  assert.match(bSleeps[0][0], /lock=mine/);
  assert.equal(A.display().asleep, true, 'the displays are not asleep at the end');
  assert.deepEqual([mode()?.on, mode()?.generation], [true, 1], 'the mode changed');
  await B.cmd({ t: 'exit' }).catch(() => {});
}
add('new', 'race-ordinary', 'two workers, the real lease: A (standalone call) sleeps under the lease; B waits, then wakes before its first input; no late A sleep', () => race('ordinary'));
add('new', 'race-task', 'two workers: A ends a task_plan (endTaskHoldNow) and sleeps after releaseKept, before its lease goes; B waits, wakes, acts', () => race('task'));
add('new', 'race-handoff', 'two workers: A\'s job hands its takeover to B between steps: A never sleeps; B checks the screen in the offered turn and sleeps once at its end', () => race('handoff'));
add('new', 'race-handoff-standalone', 'two workers: A\'s standalone call hands its takeover to the waiting B at its end: A never sleeps; B sleeps once at its end', () => race('standalone-handoff'));

/* ------------------------------------------------------------ 2. wake on need, under the lease, with a cleanup obligation */

add('new', 'wake-under-lease', 'mode on: no screen check before the lease; the wake under this worker\'s lease, its own wake ended, the sleep before the lease goes; the mode stays on', async () => {
  await world();
  const r = await run('press_key', { tab: 10, key: 'enter' });
  assert.equal(r.isError, false, r.text);
  const e = ev();
  evidence.push(`wake-under-lease: ${e.join(' | ')}`);
  assert.equal(count(e, /^A screen_check/), 1, `screen checks: ${e.join(' | ')}`);
  assert.match(e[idxOf(e, /^A screen_check/)], /lock=mine/, 'the screen was checked before the lease');
  const wake = idxOf(e, /^A wake/), input = idxOf(e, /^A input/), close = idxOf(e, /^A session_close/), end = idxOf(e, /^A end_wake/), start = idxOf(e, /^A sleep_start/);
  assert.ok(wake >= 0 && wake < input && input < close && close < end && end < start, `order: ${e.join(' | ')}`);
  assert.match(e[idxOf(e, /^A sleep_done/)], /lock=mine/);
  assert.equal(existsSync(P.lock), false, 'the lease is still held after the call');
  assert.equal(A.display().asleep, true);
  assert.deepEqual([mode().on, mode().generation], [true, 1]);
  assert.ok(stamp(process.pid)?.ownInputEnd > 0, 'no own-input stamp published');
});

add('new', 'refusal-after-wake', 'a refusal after the wake and before any takeover still puts the display back to sleep under the lease: screen locked (press_key, open_tab), the input helper failing to start', async () => {
  for (const [label, setup, tool, args, code] of [
    ['press_key locked', () => setDisplay({ asleep: true, locked: true }), 'press_key', { tab: 10, key: 'enter' }, 'screen_locked'],
    ['open_tab locked', () => setDisplay({ asleep: true, locked: true }), 'open_tab', { url: 'https://shop.test/new', why: 'user_asked' }, 'screen_locked'],
    ['session fails', () => { A.state.sessionThrows = true; }, 'press_key', { tab: 10, key: 'enter' }, 'session_failed'],
    ['task press_key locked', () => setDisplay({ asleep: true, locked: true }), 'press_key', { tab: 10, key: 'enter', task: 'locked job' }, 'screen_locked'],
  ]) {
    await world();
    idx.__setRetryForTests({ maxMs: 300, pauseMs: 20 });
    setup();
    const r = await run(tool, args);
    const e = ev();
    evidence.push(`refusal-after-wake ${label}: ${r.error?.code} ${r.error?.inputDelivery}; ${e.join(' | ')}`);
    assert.equal(r.error?.code, code, `${label}: ${r.text}`);
    assert.equal(count(e, /^A input/), 0, `${label}: input sent`);
    const checks = e.map((l, i) => [l, i]).filter(([l]) => /^A screen_check/.test(l)).map(([, i]) => i);
    assert.ok(checks.length >= 1, `${label}: no wake check`);
    for (const [n, i] of checks.entries()) {
      assert.match(e[i], /lock=mine/, `${label}: a screen check outside the lease`);
      const s = idxOf(e, /^A sleep_done lock=mine/, i);
      assert.ok(s > i && (n + 1 === checks.length || s < checks[n + 1]), `${label}: wake ${n + 1} has no sleep before the next wake or the end: ${e.join(' | ')}`);
    }
    assert.equal(A.display().asleep, true, `${label}: the display stays on`);
    assert.deepEqual([mode().on, mode().generation], [true, 1], `${label}: the mode changed`);
  }
});

add('new', 'wake-screen-temporary', 'wake_screen while the mode is on: a temporary wake under the lease with the same cleanup (asleep again), the mode stays on; mode off: as before (no lease, no sleep)', async () => {
  await world();
  const r = await run('wake_screen', {});
  const e = ev();
  evidence.push(`wake-screen-temporary on: ${JSON.stringify(r.text)}; ${e.join(' | ')}`);
  assert.equal(r.isError, false, r.text);
  assert.match(r.text, /已重新关闭/);
  assert.match(e[idxOf(e, /^A screen_check/)], /lock=mine/);
  assert.ok(idxOf(e, /^A wake/) < idxOf(e, /^A sleep_start lock=mine/), e.join(' | '));
  assert.equal(count(e, /^A sleep_done lock=mine/), 1);
  assert.equal(A.display().asleep, true);
  assert.deepEqual([mode().on, mode().generation], [true, 1], 'wake_screen ended the mode');
  await world({ on: false });
  const off = await run('wake_screen', {});
  const e2 = ev();
  evidence.push(`wake-screen-temporary off: ${JSON.stringify(off.text)}; ${e2.join(' | ')}`);
  assert.match(off.text, /已点亮熄灭的屏幕/);
  assert.match(e2[idxOf(e2, /^A screen_check/)], /lock=none/, 'mode off: wake_screen took the lease');
  assert.equal(count(e2, /^A sleep/), 0);
});

/* ------------------------------------------------------------ 3. only after a clean agent end (Fable r2 #1) */

add('new', 'user-ended-takeover', 'swallowed input (standalone), Esc twice ending a job, a hand-off to the user: zero re-sleeps, the mode ends (on:false, by user_takeover | handoff)', async () => {
  await world();
  A.state.swallowedKeys = 1;
  const r = await run('press_key', { tab: 10, key: 'enter' });
  let e = ev();
  evidence.push(`user-ended-takeover swallowedKeys:1: ${r.isError ? r.error?.code : 'ok'}; ${e.join(' | ')}; mode ${JSON.stringify(mode())}`);
  assert.equal(count(e, /^A sleep/), 0, `slept after swallowed input: ${e.join(' | ')}`);
  assert.deepEqual([mode().on, mode().by, mode().generation], [false, 'user_takeover', 2]);
  assert.equal(A.display().asleep, false);

  await world();
  assert.equal((await run('task_plan', { task: 'swallowed job' })).isError, false);
  assert.equal((await run('press_key', { tab: 10, key: 'enter' })).isError, false);
  A.state.swallowedKeys = 1;   // the user typed into the held gap: counted when the job's session closes
  await run('task_plan', { done: true });
  e = ev();
  evidence.push(`user-ended-takeover kept hold swallowedKeys:1: ${e.join(' | ')}; mode ${JSON.stringify(mode())}`);
  assert.equal(count(e, /^A sleep/), 0, `slept after input swallowed in a job's hold: ${e.join(' | ')}`);
  assert.deepEqual([mode().on, mode().by], [false, 'user_takeover']);

  await world();
  assert.equal((await run('task_plan', { task: 'esc job' })).isError, false);
  assert.equal((await run('press_key', { tab: 10, key: 'enter' })).isError, false);
  A.state.abortedBy = 'esc';
  await run('task_plan', { done: true });
  e = ev();
  evidence.push(`user-ended-takeover esc: ${e.join(' | ')}; mode ${JSON.stringify(mode())}`);
  assert.equal(count(e, /^A sleep/), 0, `slept after Esc: ${e.join(' | ')}`);
  assert.deepEqual([mode().on, mode().by], [false, 'user_takeover']);

  await world();
  assert.equal((await run('press_key', { tab: 10, key: 'enter', task: 'handed job' })).isError, false);
  assert.notEqual(idx.__taskHoldForTests(), null);
  const end = await idx.endTaskHold({ releaseReason: 'human_handoff' });
  e = ev();
  evidence.push(`user-ended-takeover handoff: released ${end?.inputReleased}; ${e.join(' | ')}; mode ${JSON.stringify(mode())}`);
  assert.equal(count(e, /^A sleep/), 0, `slept on a hand-off to the user: ${e.join(' | ')}`);
  assert.deepEqual([mode().on, mode().by], [false, 'handoff']);
});

add('new', 'task-user-stop', 'a job step the user stops (Esc twice during its action): the hold is not kept, zero re-sleeps, the mode ends before the lease goes', async () => {
  await world();
  A.state.stopAfterKey = 'esc';
  const r = await run('press_key', { tab: 10, key: 'enter', task: 'stopped job' });
  const e = ev();
  evidence.push(`task-user-stop: ${r.isError ? r.error?.code : 'ok'}; hold ${!!idx.__taskHoldForTests()}; ${e.join(' | ')}; mode ${JSON.stringify(mode())}`);
  assert.equal(idx.__taskHoldForTests(), null, 'the stopped step kept its hold');
  assert.equal(count(e, /^A sleep/), 0, `slept after the user stopped the job: ${e.join(' | ')}`);
  assert.deepEqual([mode().on, mode().by], [false, 'user_takeover']);
});

add('new', 'user-return', 'the user\'s return ends the mode (input >= 2 s after any worker\'s own input, after the set time, no hold); MyChrome\'s own input within 2 s is not the user\'s (this worker\'s and another worker\'s stamp)', async () => {
  await world();
  await pastOwnInput();
  setDisplay({ asleep: false, lastUserInputAt: Date.now() - 500 });
  const r = await run('press_key', { tab: 10, key: 'enter' });
  let e = ev();
  evidence.push(`user-return: ${r.isError ? r.error?.code : 'ok'}; ${e.join(' | ')}; mode ${JSON.stringify(mode())}`);
  assert.equal(r.isError, false, r.text);
  assert.deepEqual([mode().on, mode().by, mode().generation], [false, 'user_return', 2]);
  assert.equal(count(e, /^A sleep/), 0, 'slept on the returned user');

  await world();
  assert.equal((await run('press_key', { tab: 10, key: 'enter' })).isError, false);
  const own = stamp(process.pid)?.ownInputEnd;
  assert.ok(own > Date.now() - 10_000, `own stamp ${own}`);
  setDisplay({ asleep: true, lastUserInputAt: own + 1000 });
  assert.equal((await run('press_key', { tab: 10, key: 'enter' })).isError, false);
  e = ev();
  evidence.push(`user-return own input (+1 s after its stamp): mode ${JSON.stringify(mode())}; sleeps ${count(e, /^A sleep_done/)}`);
  assert.deepEqual([mode().on, mode().generation], [true, 1], 'own input counted as the user\'s');
  assert.equal(count(e, /^A sleep_done/), 2);

  await world();
  await pastOwnInput();   // this worker's own input is > 2 s old: only the other worker's stamp makes the input MyChrome's
  const other = path.join(path.dirname(P.state), 'display-off-workers', `${process.ppid}.json`);
  const at = Date.now();
  writeJson(other, { pid: process.ppid, at, ownInputEnd: at, sleptGeneration: 0 });
  setDisplay({ asleep: true, lastUserInputAt: at });
  assert.equal((await run('press_key', { tab: 10, key: 'enter' })).isError, false);
  evidence.push(`user-return another worker's input (at its stamp, own input > 2.6 s old): mode ${JSON.stringify(mode())}`);
  assert.deepEqual([mode().on, mode().generation], [true, 1], 'another worker\'s own input counted as the user\'s');
});

add('new', 'generation-recheck', 'the mode changes between the cleanup decision and the command (a newer panel write, or off): no sleep', async () => {
  for (const [label, next] of [['newer generation', { on: true, generation: 2, by: 'panel' }], ['turned off', { on: false, generation: 2, by: 'panel' }]]) {
    await world();
    let done = false;
    A.state.onIdle = () => { if (A.state.closed && !done) { done = true; writeJson(P.state, { ...next, setAt: Date.now() }); } };
    const r = await run('press_key', { tab: 10, key: 'enter' });
    const e = ev();
    evidence.push(`generation-recheck ${label}: ${r.isError ? r.error?.code : 'ok'}; ${e.join(' | ')}`);
    assert.equal(r.isError, false, r.text);
    assert.ok(done, `${label}: the cleanup never read the user state after the session closed`);
    assert.equal(count(e, /^A sleep/), 0, `${label}: slept after the mode changed`);
  }
});

/* ------------------------------------------------------------ 4. assertions, the panel's request */

add('new', 'task-assertion', 'task_plan: -d -i as before with the mode off, -i only with it on; a change mid-plan starts the new assertion before the old one stops; done stops it', async () => {
  await world({ on: false });
  assert.equal((await run('task_plan', { task: 'awake job' })).isError, false);
  setMode(true, 1);
  await idx.__displayOffChangedForTests();
  setMode(false, 2, { by: 'panel' });
  await idx.__displayOffChangedForTests();
  await run('task_plan', { done: true });
  let e = ev().filter(l => /keepawake/.test(l));
  evidence.push(`task-assertion: ${e.join(' | ')}`);
  assert.deepEqual(e, ['A keepawake -d', 'A keepawake -i', 'A keepawake_stop -d', 'A keepawake -d', 'A keepawake_stop -i', 'A keepawake_stop -d']);
  await world();
  assert.equal((await run('task_plan', { task: 'awake job 2' })).isError, false);
  await run('task_plan', { done: true });
  e = ev().filter(l => /keepawake/.test(l));
  assert.deepEqual(e, ['A keepawake -i', 'A keepawake_stop -i']);
  // bridge.keepAwake itself (spawn injected, nothing runs): -d -i as before, -i only for systemOnly. A bridge.js without the
  // injection would spawn the real caffeinate: refuse before calling it.
  assert.equal(typeof bridge.endScreenWake, 'function', 'bridge.js has no injectable caffeinate spawn: not called');
  const argv = [];
  const fakeSpawn = (file, args) => { argv.push([file, ...args.slice(0, -1)]); return { unref() {}, kill() {} }; };
  bridge.keepAwake({ spawnFn: fakeSpawn })();
  bridge.keepAwake({ systemOnly: true, spawnFn: fakeSpawn })();
  assert.deepEqual(argv, [['/usr/bin/caffeinate', '-d', '-i', '-w'], ['/usr/bin/caffeinate', '-i', '-w']]);
});

add('new', 'panel-request', 'the panel\'s initial sleep (a new on-generation): performed under the lease, once; skipped when a live worker slept that generation; waits for another holder; aborted when the mode ends meanwhile; the user back since the set time ends the mode', async () => {
  await world({ on: false, display: { asleep: false } });
  setMode(true, 1, { setAt: Date.now() - 5000 });
  await idx.__displayOffChangedForTests();
  let e = ev();
  assert.equal(count(e, /^A sleep_done lock=mine/), 1, e.join(' | '));
  assert.equal(stamp(process.pid)?.sleptGeneration, 1);
  await idx.__displayOffChangedForTests();
  assert.equal(count(ev(), /^A sleep_done/), 1, 'the same generation slept twice');
  const other = path.join(path.dirname(P.state), 'display-off-workers', `${process.ppid}.json`);
  writeJson(other, { pid: process.ppid, at: Date.now(), ownInputEnd: 0, sleptGeneration: 2 });
  setMode(true, 2, { setAt: Date.now() - 5000 });
  await idx.__displayOffChangedForTests();
  assert.equal(count(ev(), /^A sleep_done/), 1, 'slept a generation another worker had slept');
  rmSync(other, { force: true });
  // Another holder: wait; then sleep under our own lease.
  mkdirSync(P.lock, { recursive: true });
  writeJson(path.join(P.lock, 'owner.json'), { pid: process.ppid, since: Date.now(), label: 'other agent', token: 'other-token' });
  setMode(true, 3, { setAt: Date.now() - 5000 });
  const pending = idx.__displayOffChangedForTests();
  await sleep(600);
  assert.equal(count(ev(), /^A sleep_done/), 1, 'slept while another worker held the lease');
  rmSync(P.lock, { recursive: true, force: true });
  await within(pending, 10_000, 'the request after the lease came free');
  e = ev();
  assert.equal(count(e, /^A sleep_done lock=mine/), 2, e.join(' | '));
  // Ended while waiting: never sleeps.
  mkdirSync(P.lock, { recursive: true });
  writeJson(path.join(P.lock, 'owner.json'), { pid: process.ppid, since: Date.now(), label: 'other agent', token: 'other-token' });
  setMode(true, 4, { setAt: Date.now() - 5000 });
  const waiting = idx.__displayOffChangedForTests();
  await sleep(300);
  setMode(false, 5, { by: 'panel' });
  await idx.__displayOffChangedForTests();
  await within(waiting, 10_000, 'the aborted request');
  rmSync(P.lock, { recursive: true, force: true });
  await sleep(200);
  assert.equal(count(ev(), /^A sleep_done/), 2, 'slept after the mode was turned off');
  // The user back since the set time: no sleep, the mode ends.
  await pastOwnInput();
  setDisplay({ asleep: false, lastUserInputAt: Date.now() - 500 });
  setMode(true, 6, { setAt: Date.now() - 5000 });
  await idx.__displayOffChangedForTests();
  evidence.push(`panel-request: ${ev().join(' | ')}; mode ${JSON.stringify(mode())}`);
  assert.equal(count(ev(), /^A sleep_done/), 2, 'slept on the returned user');
  assert.deepEqual([mode().on, mode().by, mode().generation], [false, 'user_return', 7]);
});

/* ------------------------------------------------------------ r1: confirmed sleep, settled command, bounded cleanup */

add('new', 'sleep-unconfirmed', 'r1 A1: the command exits 0 but no read shows the displays asleep (still awake, read failing): no "turned off" wording, no sleptGeneration stamp; only a positive asleep read-back counts', async () => {
  for (const [label, setup] of [['still awake', () => { A.state.sleepNoEffect = true; }],
    ['read fails', () => { A.state.displaysRead = 'throw'; }]]) {
    await world();
    setup();
    const r = await run('wake_screen', {});
    evidence.push(`sleep-unconfirmed wake_screen ${label}: ${JSON.stringify(r.text)}`);
    assert.equal(r.isError, false, r.text);
    assert.doesNotMatch(r.text, /已重新关闭/, `${label}: claimed the display was turned off`);
    assert.match(r.text, /没有确认显示器已熄灭/, label);
    assert.equal(count(ev(), /^A sleep_done/), 1, `${label}: the command was not run once`);
    await world({ on: false, display: { asleep: false } });
    setup();
    setMode(true, 1, { setAt: Date.now() - 5000 });
    await idx.__displayOffChangedForTests();
    evidence.push(`sleep-unconfirmed request ${label}: stamp ${JSON.stringify(stamp(process.pid))}`);
    assert.equal(count(ev(), /^A sleep_done/), 1, `${label}: the request did not run the command`);
    assert.equal(stamp(process.pid)?.sleptGeneration, 0, `${label}: the initial sleep was stamped as done`);
  }
  await world();
  const ok = await run('wake_screen', {});
  assert.match(ok.text, /已重新关闭/, 'a confirmed sleep no longer says so');
});

add('new', 'sleep-timeout', 'r1 A2: a command past its timeout is stopped and its exit awaited before the cleanup returns (SIGTERM ignored → SIGKILL; late exits); not exited by the hard bound → an explicit unknown; under the lease throughout', async () => {
  assert.ok(POWER, 'src/power.js is missing');
  const t0 = Date.now(), order = [];
  const at = () => Date.now() - t0;
  /** A fake pmset: `onSignal(sig)` returns ms until it exits (null: it does not), `exitAfter` ms on its own. */
  const fake = ({ onSignal = () => null, exitAfter = null, code = 0 } = {}) => () => {
    const c = new EventEmitter(); c.pid = 4321;
    // A signalled process exits with code null and the signal (Node's 'exit'); its own exit carries `code`.
    const exit = (ms, why) => setTimeout(() => { order.push(`exit:${why}`); c.emit('exit', why === 'own' ? code : null, why === 'own' ? null : why); }, ms);
    c.kill = sig => { order.push(`kill:${sig}`); const ms = onSignal(sig); if (ms != null) exit(ms, sig); return true; };
    order.push('spawn');
    if (exitAfter != null) exit(exitAfter, 'own');
    return c;
  };
  const timing = { timeoutMs: 40, termGraceMs: 60, killGraceMs: 80 };
  const settle = p => p.then(() => { order.push('resolved'); return null; }, e => { order.push('rejected'); return e; });
  // SIGTERM ignored, SIGKILL exits 30 ms later: rejected only after that exit, settled.
  let e = await settle(POWER.realPowerAdapter({ spawn: fake({ onSignal: sig => sig === 'SIGKILL' ? 30 : null }), ...timing }).sleepDisplays());
  assert.deepEqual(order, ['spawn', 'kill:SIGTERM', 'kill:SIGKILL', 'exit:SIGKILL', 'rejected']);
  assert.deepEqual([e?.code, e?.settled], ['display_sleep_timeout', true]);
  // Exits 20 ms after SIGTERM: rejected after the exit, settled; no SIGKILL.
  order.length = 0;
  e = await settle(POWER.realPowerAdapter({ spawn: fake({ onSignal: sig => sig === 'SIGTERM' ? 20 : null }), ...timing }).sleepDisplays());
  assert.deepEqual(order, ['spawn', 'kill:SIGTERM', 'exit:SIGTERM', 'rejected']);
  assert.deepEqual([e?.code, e?.settled], ['display_sleep_timeout', true]);
  // Exits 0 late, during the SIGTERM grace: the command completed before the lease could go: resolved.
  order.length = 0;
  e = await settle(POWER.realPowerAdapter({ spawn: fake({ exitAfter: 70 }), ...timing }).sleepDisplays());
  assert.deepEqual(order, ['spawn', 'kill:SIGTERM', 'exit:own', 'resolved']);
  // Never exits: the hard bound after SIGKILL → settled:false, never earlier than timeout + both graces.
  order.length = 0;
  const started = at();
  e = await settle(POWER.realPowerAdapter({ spawn: fake(), ...timing }).sleepDisplays());
  assert.deepEqual(order, ['spawn', 'kill:SIGTERM', 'kill:SIGKILL', 'rejected']);
  assert.deepEqual([e?.code, e?.settled], ['display_sleep_unconfirmed', false]);
  assert.ok(at() - started >= 170, `the unknown came after ${at() - started} ms, before the hard bound`);
  // Production path: the adapter takes 300 ms to give up (settled or not): the cleanup waits for it under its own lease,
  // then says so (no "turned off" wording), and the mode stays on.
  for (const settled of [true, false]) {
    await world();
    A.state.sleepReject = { afterMs: 300, settled };
    const r = await run('wake_screen', {});
    const ev1 = ev();
    evidence.push(`sleep-timeout production settled=${settled}: ${JSON.stringify(r.text)}; ${ev1.filter(l => /sleep/.test(l)).join(' | ')}`);
    assert.match(ev1.find(l => /^A sleep_rejected/.test(l)) || '', /lock=mine/, 'the lease went before the command settled');
    assert.match(r.text, /重新关闭没有完成（结果未知）/);
    assert.doesNotMatch(r.text, /已重新关闭/);
    assert.equal(existsSync(P.lock), false, 'the lease is still held after the call');
    assert.deepEqual([mode().on, mode().generation], [true, 1]);
  }
});

add('new', 'cleanup-bounded', 'r1 B1: a display read that hangs (each read waited for at most 300 ms, the read-back at most 1 s) and an idle read that hangs after the session closed (at most 1 s, then no sleep) keep the cleanup bounded', async () => {
  await world();
  A.state.displaysRead = 5000;   // each display read takes 5 s
  let started = Date.now();
  const r = await run('wake_screen', {});
  const ms = Date.now() - started;
  evidence.push(`cleanup-bounded display reads hang: ${ms} ms; ${JSON.stringify(r.text)}`);
  assert.ok(ms < 3000, `wake_screen waited ${ms} ms on hanging display reads`);
  assert.match(r.text, /没有确认显示器已熄灭/);
  await world();
  A.state.idleHangClosedMs = 5000;   // the cleanup's idle read (after the session closed) takes 5 s
  started = Date.now();
  const k = await run('press_key', { tab: 10, key: 'enter' });
  const ms2 = Date.now() - started;
  evidence.push(`cleanup-bounded idle read hangs: ${ms2} ms; sleeps ${count(ev(), /^A sleep_start/)}`);
  assert.equal(k.isError, false, k.text);
  assert.ok(ms2 < 4000, `press_key waited ${ms2} ms on a hanging idle read`);
  assert.equal(count(ev(), /^A sleep_start/), 0, 'slept without knowing whether the user was back');
  assert.deepEqual([mode().on, mode().generation], [true, 1]);
});

/* ------------------------------------------------------------ 5. mode off → as before */

add('guard', 'mode-off-identical', 'armed with the mode off, no file, or an invalid file: the same bridge calls and events as unarmed (press_key; task_plan + press_key + done), no lease work of its own, no sleep', async () => {
  const sequence = async () => {
    const out = [];
    out.push((await run('press_key', { tab: 10, key: 'enter' })).isError);
    out.push((await run('task_plan', { task: 'same job' })).isError);
    out.push((await run('press_key', { tab: 10, key: 'enter' })).isError);
    out.push((await run('task_plan', { done: true })).isError);
    return { out, calls: [...A.state.calls], events: ev() };
  };
  await world({ armed: false, on: false });
  const base = await sequence();
  assert.deepEqual(base.out, [false, false, false, false]);
  assert.ok(base.calls.includes('screen check') && base.events.includes('A keepawake -d'), base.events.join(' | '));
  const variants = [['off', () => setMode(false, 3, { by: 'panel' })], ['no file', () => {}],
    ['on without panel', () => writeJson(P.state, { on: true, generation: 1, setAt: Date.now(), by: 'user_return' })],
    ['string on', () => writeJson(P.state, { on: 'true', generation: 1, setAt: Date.now(), by: 'panel' })],
    ['negative generation', () => writeJson(P.state, { on: true, generation: -1, setAt: Date.now(), by: 'panel' })],
    ['array', () => writeJson(P.state, [true])], ['not json', () => { mkdirSync(path.dirname(P.state), { recursive: true }); writeFileSync(P.state, '{on'); }]];
  for (const [label, setup] of variants) {
    await world({ on: false, armed: false });
    setup();
    A.arm(true);
    const got = await sequence();
    evidence.push(`mode-off-identical ${label}: ${got.calls.length} bridge calls, ${got.events.length} events`);
    assert.deepEqual(got.out, base.out, label);
    assert.deepEqual(got.calls, base.calls, `${label}: bridge calls differ`);
    assert.deepEqual(got.events, base.events, `${label}: events differ`);
  }
});

/* ------------------------------------------------------------ 6. src/power.js: schema, rules, the command */

add('new', 'power-unit', 'power.js: strict schema (invalid = off), compare-and-set end, worker stamps (dead/invalid ignored), the user-return rule, the end classification, the fixed pmset argv (no shell), endScreenWake', async () => {
  assert.ok(POWER, 'src/power.js is missing');
  const S = POWER.validState;
  assert.deepEqual(S({ on: true, generation: 3, setAt: 5, by: 'panel' }), { on: true, generation: 3, setAt: 5, by: 'panel' });
  assert.deepEqual(S({ on: false, generation: 0, setAt: 1, by: 'handoff', extra: 'x' }), { on: false, generation: 0, setAt: 1, by: 'handoff' });
  for (const bad of [null, [], 'on', { on: 1, generation: 1, setAt: 1, by: 'panel' }, { on: true, generation: 1.5, setAt: 1, by: 'panel' },
    { on: true, generation: -1, setAt: 1, by: 'panel' }, { on: true, generation: 1, setAt: 0, by: 'panel' }, { on: true, generation: 1, setAt: NaN, by: 'panel' },
    { on: true, generation: 1, setAt: 1, by: 'user_return' }, { on: false, generation: 1, setAt: 1, by: 'worker' }, { on: true, generation: 1, setAt: 1 }]) {
    assert.equal(S(bad), null, JSON.stringify(bad));
  }
  assert.deepEqual(POWER.DISPLAY_OFF_BY, ['panel', 'user_return', 'user_takeover', 'handoff']);
  assert.equal(POWER.validWorker({ pid: 5, at: 1, ownInputEnd: 0, sleptGeneration: 0 })?.pid, 5);
  for (const bad of [{ pid: 0, at: 1, ownInputEnd: 0, sleptGeneration: 0 }, { pid: 5, at: 1, ownInputEnd: -1, sleptGeneration: 0 }, { pid: 5, at: 1, ownInputEnd: 0, sleptGeneration: 0.5 }]) {
    assert.equal(POWER.validWorker(bad), null, JSON.stringify(bad));
  }
  // Files: compare-and-set end, stamps.
  const dir = mkdtempSync(path.join(tmp, 'pu-'));
  const file = path.join(dir, 'display-off.json');
  const fs = { now: () => 1000, readFile: f => readFileSync(f, 'utf8'), writeFileAtomic: (f, t) => writeJson(f, JSON.parse(t)), listDir: d => readdirSync(d),
    removeFile: f => rmSync(f, { force: true }), alive: pid => pid === 4242 || pid === process.pid, sleepDisplays: async () => {} };
  const ctl = POWER.createDisplayOff({ adapter: fs, file, pid: 4242 });
  assert.equal(ctl.on(), null);
  writeJson(file, { on: true, generation: 7, setAt: 1, by: 'panel' });
  assert.equal(ctl.end({ generation: 6 }, 'user_return'), false, 'ended an older generation');
  assert.equal(ctl.end({ generation: 7 }, 'panel'), false, 'a worker wrote by:panel');
  assert.equal(ctl.end({ generation: 7 }, 'user_takeover'), true);
  assert.deepEqual(readJson(file), { on: false, generation: 8, setAt: 1000, by: 'user_takeover' });
  assert.equal(ctl.end({ generation: 8 }, 'user_return'), false, 'ended a mode that was already off');
  ctl.publish({ ownInputEnd: 500 }); ctl.publish({ ownInputEnd: 100, sleptGeneration: 3 });
  assert.deepEqual(readJson(path.join(dir, 'display-off-workers', '4242.json')), { pid: 4242, at: 1000, ownInputEnd: 500, sleptGeneration: 3 });
  writeJson(path.join(dir, 'display-off-workers', `${process.pid}.json`), { pid: process.pid, at: 1, ownInputEnd: 900, sleptGeneration: 9 });
  writeJson(path.join(dir, 'display-off-workers', '777.json'), { pid: 777, at: 1, ownInputEnd: 99_999, sleptGeneration: 99 });   // dead
  writeJson(path.join(dir, 'display-off-workers', '4243.json'), { pid: process.pid, at: 1, ownInputEnd: 99_999, sleptGeneration: 99 });   // name ≠ pid
  writeFileSync(path.join(dir, 'display-off-workers', '4244.json'), 'nope');
  assert.equal(ctl.ownInputEnd(), 900);
  assert.equal(ctl.slept(9), true); assert.equal(ctl.slept(10), false);
  ctl.removeWorker();
  assert.equal(existsSync(path.join(dir, 'display-off-workers', '4242.json')), false);
  // The user-return rule.
  const U = POWER.userReturned;
  assert.equal(U({ lastInputAt: 10_000, ownInputEnd: 8_000, setAt: 9_000 }), true);
  assert.equal(U({ lastInputAt: 9_999, ownInputEnd: 8_000, setAt: 0 }), false, 'within 2 s of own input');
  assert.equal(U({ lastInputAt: 9_999, ownInputEnd: 0, setAt: 9_000 }), false, 'within 1 s of the set time');
  assert.equal(U({ lastInputAt: 10_000, ownInputEnd: 8_000, setAt: 0, holdActive: true }), false, 'under a hold');
  assert.equal(U({ lastInputAt: null, ownInputEnd: 0, setAt: 0 }), null);
  assert.equal(POWER.lastInputAt({ idle: 2.5 }, 10_000), 7_500);
  assert.equal(POWER.lastInputAt({ idle: -1 }, 10_000), null); assert.equal(POWER.lastInputAt(null, 10_000), null);
  assert.deepEqual([POWER.OWN_GRACE_MS, POWER.SET_GRACE_MS, POWER.WAKE_HOLD_MS], [2000, 1000, 2000]);
  // The end classification (Fable r2 #1).
  const C = f => POWER.classifyEnd(f), F = POWER.endFacts;
  const ok = { outcome: 'ok', inputReleased: true, end: { ok: true, takeover: { active: false, swallowedKeys: 0, swallowedPointer: 0 } } };
  assert.equal(C(F(ok, { kind: 'result' })), 'clean');
  assert.equal(C(F({ ...ok, end: { takeover: { swallowedKeys: 1, swallowedPointer: 0 } } }, { kind: 'result' })), 'user');
  assert.equal(C(F({ ...ok, end: { takeover: { swallowedKeys: 0, swallowedPointer: 2 } } }, { kind: 'result' })), 'user');
  assert.equal(C(F({ ...ok, end: { takeover: {} } }, { kind: 'result' })), 'unknown', 'uncounted takeover');
  assert.equal(C(F({ ...ok, end: { takeover: {} } }, { kind: 'result', takeover: false })), 'clean', 'monitored mode');
  assert.equal(C(F({ ...ok, outcome: 'user', late: true }, { kind: 'result' })), 'user');
  assert.equal(C(F({ ...ok, handedOver: 123 }, { kind: 'result' })), 'transfer');
  assert.equal(C(F({ ...ok, releaseReason: 'human_handoff' }, { kind: 'result' })), 'handoff');
  assert.equal(C({ ...F(ok, { kind: 'result' }), pendingHandoff: true }), 'handoff');
  assert.equal(C(F({ ...ok, inputReleased: false }, { kind: 'result' })), 'unknown');
  const kept = { ok: true, takeover: { active: false, swallowedKeys: 0, swallowedPointer: 0 }, inputReleased: true };
  assert.equal(C(F(kept, { kind: 'kept_end' })), 'clean');
  assert.equal(C(F({ ...kept, terminalInterrupted: true, terminalAbortedBy: 'esc' }, { kind: 'kept_end' })), 'user');
  assert.equal(C(F({ ...kept, takeover: { aborted: true, abortedBy: 'shake', swallowedKeys: 0, swallowedPointer: 0 } }, { kind: 'kept_end' })), 'user');
  assert.equal(C(F(kept, { kind: 'kept_end', cancelled: true })), 'unknown');
  assert.equal(C(F(null, { kind: 'kept_end' })), 'unknown', 'no end reply');
  assert.equal(C(F({ ...kept, terminalInterrupted: true, terminalAbortedBy: 'timeout' }, { kind: 'kept_end' })), 'clean', 'the helper\'s safety limit');
  assert.equal(C(F({ ...kept, terminalInterrupted: true }, { kind: 'kept_end' })), 'unknown');
  assert.equal(C(F({ code: 'screen_locked', inputDelivery: 'not_sent' }, { kind: 'error' })), 'clean');
  assert.equal(C(F({ code: 'cancelled', terminalInterrupted: true, terminalAbortedBy: 'caller', inputReleased: true }, { kind: 'error' })), 'clean');
  assert.equal(C(F({ code: 'user_cancelled' }, { kind: 'error' })), 'user');
  assert.equal(C(F({ code: 'click_failed', interrupted: { kind: 'move' } }, { kind: 'error' })), 'user');
  assert.equal(C(F({ code: 'click_failed' }, { kind: 'error', userInputHeld: true })), 'user');
  assert.equal(C(F({ code: 'task_hold_lost', by: null }, { kind: 'error' })), 'unknown');
  assert.equal(C(F({ code: 'task_hold_lost', by: 'esc' }, { kind: 'error' })), 'user');
  assert.equal(C(F({ code: 'session_failed', helperStop: 'unconfirmed' }, { kind: 'error' })), 'unknown');
  assert.equal(C({ kind: 'request' }), 'clean'); assert.equal(C({ kind: 'tool' }), 'clean'); assert.equal(C({ kind: 'tool', pendingHandoff: true }), 'handoff');
  assert.equal(C(null), 'unknown');
  assert.equal(Object.values(F({ ...ok, message: 'secret page text', text: 'typed' }, { kind: 'result' })).some(v => typeof v === 'string' && /secret|typed/.test(v)), false, 'text in the facts');
  // The command: fixed argv, no shell; resolves on exit 0 only; a timeout kills it.
  assert.deepEqual(POWER.DISPLAY_SLEEP_COMMAND, { file: '/usr/bin/pmset', args: ['displaysleepnow'] });
  const spawned = [];
  const child = (code, { error = null, never = false } = {}) => (file, args, opts) => {
    const c = new EventEmitter(); c.killed = false; c.kill = () => { c.killed = true; };
    spawned.push({ file, args, opts, c });
    if (!never) setTimeout(() => error ? c.emit('error', error) : c.emit('exit', code), 5);
    return c;
  };
  await POWER.realPowerAdapter({ spawn: child(0) }).sleepDisplays();
  assert.deepEqual([spawned[0].file, spawned[0].args, spawned[0].opts.shell], ['/usr/bin/pmset', ['displaysleepnow'], undefined]);
  await assert.rejects(POWER.realPowerAdapter({ spawn: child(1) }).sleepDisplays(), /display_sleep_exit_1/);
  await assert.rejects(POWER.realPowerAdapter({ spawn: child(0, { error: new Error('ENOENT') }) }).sleepDisplays(), /ENOENT/);
  assert.ok(spawned.every(s => s.file === '/usr/bin/pmset' && JSON.stringify(s.args) === '["displaysleepnow"]'));
  // The state-file path: the support directory, or CHROME_BRIDGE_DISPLAY_OFF.
  assert.equal(POWER.displayOffPath({}), path.join(os.homedir(), 'Library', 'Application Support', 'chrome-bridge-mcp', 'display-off.json'));
  assert.equal(POWER.displayOffPath({ CHROME_BRIDGE_DISPLAY_OFF: '~/x.json' }), path.join(os.homedir(), 'x.json'));
  // endScreenWake ends this process's own wake assertion (spawn injected: nothing runs; refused without the injection).
  assert.equal(typeof bridge.endScreenWake, 'function', 'bridge.js has no injectable caffeinate spawn: not called');
  const kids = [];
  const wakeSpawn = (file, args) => { const c = new EventEmitter(); Object.assign(c, { file, args, exitCode: null, signalCode: null, unref() {}, kill() { c.killedNow = true; } }); kids.push(c); setTimeout(() => c.emit('spawn'), 1); return c; };
  let reads = 0;
  await bridge.ensureScreenAwake({ waitMs: 0, probes: { spawn: wakeSpawn, now: () => 0, sleep: async () => {},
    readDisplays: async () => (reads++ ? { displays: [{ id: 1 }], displaysAsleep: false, locked: false } : { displays: [{ id: 1 }], displaysAsleep: true, locked: false }) } });
  assert.deepEqual([kids[0].file, kids[0].args], ['/usr/bin/caffeinate', ['-u', '-t', '2']]);
  bridge.endScreenWake();
  assert.equal(kids[0].killedNow, true, 'the own wake assertion was not ended');
  kids[0].killedNow = false; bridge.endScreenWake();
  assert.equal(kids[0].killedNow, false, 'ended twice');
  evidence.push('power-unit: schema 11 invalid shapes, CAS end, stamps (dead/mismatched/invalid ignored), rule edges, 27 classifications, argv fixed, endScreenWake');
});

/* ------------------------------------------------------------ run */

let passed = 0, failed = 0, timedOut = 0, infra = 0;
every: for (const kind of ['new', 'guard', 'kept']) {
  for (const c of cases.filter(x => x.kind === kind && (!ONLY || ONLY.includes(x.name)))) {
    try { await within(c.fn(), 120_000, c.name); passed++; console.log(`  ok    [${kind}] ${c.name}: ${c.label}`); }
    catch (e) {
      if (e instanceof WatchdogTimeout) {
        timedOut++; console.log(`TIMEOUT  [${kind}] ${c.name}: ${c.label}\n  ${e.message}; no verdict, no further case run`);
        break every;
      }
      if (e instanceof InfraError) {
        infra++; console.log(`INFRA  [${kind}] ${c.name}: ${c.label}\n  ${e.message}; no verdict, no further case run (exit 125)`);
        break every;
      }
      failed++; console.log(`FAIL  [${kind}] ${c.name}: ${c.label}\n${e.stack}`);
    }
  }
}
assert.ok(passed + failed + timedOut + infra > 0, `no case named ${ONLY}`);
if (child) child.kill();
if (typeof idx.__setDisplayOffForTests === 'function') idx.__setDisplayOffForTests(null);
idx.__resetPanelTaskForTests();
for (const line of evidence) console.log(`  evidence  ${line}`);
console.log(`\ndisplay-off tests: ${passed} passed, ${failed} failed${timedOut ? `, ${timedOut} watchdog timeout (exit 124)` : ''}${infra ? `, ${infra} infrastructure failure (exit 125)` : ''}.`);
rmSync(tmp, { recursive: true, force: true });
process.exit(timedOut ? 124 : infra ? 125 : failed ? 1 : 0);
