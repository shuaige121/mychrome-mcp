#!/usr/bin/env node
/* CONT7-CORE r2 (problems-20261101, contracts-batch7.md Amendment r4): the continuation gate, kept simple.
 * A hand-off stays pending until the user clicks Continue in MyChrome (cbmenu writes
 * <support>/continue-requests/<pid>-<id>.json {handoffId, generation, at}; the worker publishes the hand-off as `handoff`
 * in tasks/<pid>.json), answers the client's dialog accept + continue:true, or it is abandoned (Stop, done).
 * While pending, input on the tab is refused (continuation_required, not_sent); after Continue the next input needs a
 * complete successful read_page of that tab begun after the click (continuation_read_required otherwise); a challenge
 * met again after Continue (read or input precheck) is a new generation. Memory only.
 * Cases: the module (src/continuation.js) with a fake dialog client and a fake clock; the production path (callTool,
 * and an MCP SDK client over an in-memory transport for the dialog; a fake bridge as test/handoff-slices.test.mjs; the
 * panel's request written to the production request path). No child process; nothing reaches Chrome or the screen.
 * Kinds: new (production path: each FAILs with src/index.js at fd936bc), unit (the module, proven by targeted
 * mutations), kept (existing behaviour; passes on fd936bc too).
 * CONT7_CASE=<name>[,…] runs those cases; CONT7_WATCHDOG_MS shortens every watchdog (TIMEOUT, never FAIL, exit 124);
 * CONT7_SELF_SIGNAL=1 makes this process end by SIGKILL before any case (the runner's signal path, for rerun.sh). */
import './isolate-settings.mjs';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, readdir, rm } from 'node:fs/promises';
import { existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';

if (process.env.CONT7_SELF_SIGNAL === '1') process.kill(process.pid, 'SIGKILL');
const BUDGET = 4000;   // CHROME_BRIDGE_CALL_BUDGET_MS (100 s in production); reserve 10 %
const tmp = await mkdtemp(path.join(os.tmpdir(), 'c7-'));
Object.assign(process.env, {
  HOME: path.join(tmp, 'home'), CHROME_BRIDGE_TAB_DIR: path.join(tmp, 'tabs'), CHROME_BRIDGE_LOCK: path.join(tmp, 'lock', 'input.lock'),
  CHROME_BRIDGE_AGENT_STATE: path.join(tmp, 'agent-window.json'), CHROME_BRIDGE_NOTIFY: '0', CHROME_BRIDGE_AGENT_NAME: 'cont7-test',
  CHROME_BRIDGE_HABITS: 'off', CHROME_BRIDGE_MENUBAR: '0', CHROME_BRIDGE_LANG: 'zh', CHROME_BRIDGE_WARM: '0',
  CHROME_BRIDGE_CALL_BUDGET_MS: String(BUDGET),
});
for (const k of ['CHROME_BRIDGE_LAUNCHER_PID', 'CHROME_BRIDGE_WORKER', 'CHROME_BRIDGE_CLIENT_PID', 'CHROME_BRIDGE_RETRY_MAX_MS',
  'CHROME_BRIDGE_TAKEOVER', 'CGEVENT_DRYRUN', 'CGEVENT_BIN', 'CHROME_BRIDGE_TIMING_DETAIL']) delete process.env[k];
await mkdir(path.join(tmp, 'lock'), { recursive: true });
await mkdir(process.env.HOME, { recursive: true });
await writeFile(process.env.CHROME_BRIDGE_AGENT_STATE, JSON.stringify({ byProfile: { Default: { windowId: 7, name: 'Me' } } }));

const C = await import('../src/continuation.js');
const idx = await import('../src/index.js');
const T = await import('../src/tabs.js');
const { Client } = await import('@modelcontextprotocol/sdk/client/index.js');
const { InMemoryTransport } = await import('@modelcontextprotocol/sdk/inMemory.js');
const { ElicitRequestSchema } = await import('@modelcontextprotocol/sdk/types.js');
const ONLY = process.env.CONT7_CASE ? process.env.CONT7_CASE.split(',') : null;
const WATCHDOG_MS = Number(process.env.CONT7_WATCHDOG_MS) > 0 ? Number(process.env.CONT7_WATCHDOG_MS) : null;
const sleep = ms => new Promise(r => setTimeout(r, ms));
const evidence = [];
idx.__notifyForTests({ send: () => {}, everyMs: 60_000 });
const CORE = idx.__continuationForTests?.() ?? { store: null, requestDir: path.join(tmp, 'none'), taskStateFile: path.join(tmp, 'none.json'), requestIdBase: Infinity };   // fd936bc
const STORE = CORE.store;

class WatchdogTimeout extends Error {}
/** A promise that must settle by `ms`: a hang is a TIMEOUT (no verdict), never a FAIL. */
async function within(promise, ms, label) {
  const limit = WATCHDOG_MS ?? ms, TIMED_OUT = Symbol('t');
  let timer;
  const r = await Promise.race([promise, new Promise(res => { timer = setTimeout(res, limit, TIMED_OUT); })]);
  clearTimeout(timer);
  if (r === TIMED_OUT) throw new WatchdogTimeout(`${label}: still running after ${limit} ms (watchdog)`);
  return r;
}
/** A bounded condition (an assertion with a time limit, not a watchdog): FAIL when it does not hold within `ms`. */
async function until(pred, ms, label) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) { if (await pred()) return; await sleep(10); }
  assert.fail(`${label}: not within ${ms} ms`);
}

/* ======================================================= module fixtures */

const REQ_DIR = path.join(tmp, 'continue-requests');
mkdirSync(REQ_DIR, { recursive: true });
let reqN = 0;
/** A store with a fake dialog client, reading its own `<prefix><id>.json` requests; `changes` counts republications. */
function store({ elicit = null, supports = !!elicit, stop = () => null, now, setTimer } = {}) {
  const prefix = `${90000 + ++reqN}-`;
  const meta = { changes: 0 };
  const s = C.createContinuations({ requestDir: REQ_DIR, requestPrefix: prefix, onChange: () => meta.changes++,
    elicit, supportsElicitation: () => supports, stopToken: stop, now, setTimer });
  return Object.assign(s, { prefix, meta, requestFile: e => path.join(REQ_DIR, `${prefix}${e.handoffId}.json`) });
}
const TGT = { tabId: 10, windowId: 7, chromePid: 42 };
const begin = (s, patch = {}) => s.begin({ ...TGT, token: 'tok-' + Math.random().toString(36).slice(2), task: 'job', agent: 'Claude', ...patch });
/** The panel's click on `e`'s row, as cbmenu writes it (`<pid>-<id>.json`; `name` overrides the file's id part). */
function click(s, e, patch = {}, name = null) {
  writeFileSync(path.join(REQ_DIR, `${s.prefix}${name ?? e.handoffId}.json`),
    JSON.stringify({ handoffId: e.handoffId, generation: e.generation, at: Date.now(), ...patch }));
}
const pendingFiles = s => readdirSync(REQ_DIR).filter(n => n.startsWith(s.prefix));
/** A dialog client: accept | decline | cancel | false | fail | never (answers on .late; cancels by itself after 2.5 s) | deaf (ignores cancellation). */
function dialog(mode) {
  const d = { count: 0, signals: [], late: null };
  d.elicit = (params, options) => {
    d.count++; d.signals.push(options.signal); d.params = params; d.options = options;
    if (mode === 'accept') return Promise.resolve({ action: 'accept', content: { continue: true } });
    if (mode === 'false') return Promise.resolve({ action: 'accept', content: { continue: false } });
    if (mode === 'decline') return Promise.resolve({ action: 'decline' });
    if (mode === 'cancel') return Promise.resolve({ action: 'cancel' });
    if (mode === 'fail') return Promise.reject(new Error('client error'));
    if (mode === 'deaf') return new Promise(resolve => { d.late = resolve; });
    return new Promise((resolve, reject) => {
      d.late = resolve;
      const t = setTimeout(() => resolve({ action: 'cancel' }), 2500); t.unref();
      options.signal.addEventListener('abort', () => { clearTimeout(t); reject(new Error('aborted')); }, { once: true });
    });
  };
  return d;
}
const budget = (ms = 3000) => ({ deadline: Date.now() + ms, reserve: 100 });

const cases = [];
const add = (kind, name, label, fn) => cases.push({ kind, name, label, fn });

/* ======================================================= A. the module */

add('unit', 'request-schema', 'the panel request is exactly {handoffId, generation, at}: extra keys, wrong types, missing fields are not requests', async () => {
  const ok = { handoffId: '11111111-1111-4111-8111-111111111111', generation: 2, at: 1_700_000_000_000 };
  assert.deepEqual(C.validRequest(ok), ok);
  for (const bad of [{ ...ok, continue: true }, { ...ok, url: 'https://x.test' }, { ...ok, generation: '2' }, { ...ok, generation: 0 },
    { ...ok, at: 'now' }, { ...ok, handoffId: 'x' }, { handoffId: ok.handoffId, generation: 2 }, [ok], null, 'continue']) {
    assert.equal(C.validRequest(bad), null, JSON.stringify(bad));
  }
});

add('unit', 'pending-until-continue', 'a hand-off is pending until a matching Continue request: another id, another generation, a file named for another id, extra keys, malformed JSON grant nothing; every request is deleted; one is applied once; other workers\' files are not touched', async () => {
  const s = store();
  const e = begin(s);
  assert.deepEqual([s.check(TGT).admit, s.check(TGT).phase], [false, 'pending']);
  assert.equal(s.check({ tabId: 11, chromePid: 42 }).admit, true, 'another tab is not gated');
  assert.deepEqual(s.published(), { id: e.handoffId, generation: 1, tabId: 10, windowId: 7, since: e.since, state: 'pending' });
  const other = store();
  const oe = begin(other, { tabId: 12 });
  click(other, oe);
  for (const [patch, name] of [[{ handoffId: '22222222-2222-4222-8222-222222222222' }, '22222222-2222-4222-8222-222222222222'], [{ generation: 2 }, null],
    [{}, '33333333-3333-4333-8333-333333333333'], [{ extra: 1 }, null], [{ at: 'now' }, null]]) {
    click(s, e, patch, name);
    assert.equal(s.check(TGT).phase, 'pending', JSON.stringify(patch));
    assert.deepEqual(pendingFiles(s), [], `a request was left behind: ${JSON.stringify(patch)}`);
  }
  writeFileSync(path.join(REQ_DIR, `${s.prefix}${e.handoffId}.json`), '{not json');
  assert.equal(s.check(TGT).phase, 'pending');
  assert.deepEqual(pendingFiles(s), []);
  assert.equal(pendingFiles(other).length, 1, 'another worker\'s request was consumed');
  const before = s.meta.changes;
  click(s, e);
  assert.equal(s.check(TGT).phase, 'read_needed');
  assert.equal(s.forTab(10).source, 'panel');
  assert.deepEqual(pendingFiles(s), [], 'the accepted request was not deleted');
  assert.ok(s.meta.changes > before, 'the task-state file was not republished');
  assert.equal(s.published().state, 'read_needed');
  assert.deepEqual(Object.keys(s.published()).sort(), ['generation', 'id', 'since', 'state', 'tabId', 'windowId'], 'finite fields only');
  s.readDone(s.readStart(10), TGT);
  assert.equal(s.published(), null, 'the user has nothing left to do once the read proof is in');
});

add('unit', 'read-proof', 'the read proof: a read begun after the Continue, of the same tab and Chrome; a read begun before it (even if it ends after) is none', async () => {
  const s = store();
  const e = begin(s);
  const early = s.readStart(10);
  assert.equal(s.readDone(early, TGT), false, 'a read with no Continue');
  const spanning = s.readStart(10);
  click(s, e);
  s.check(TGT);
  assert.equal(s.readDone(spanning, TGT), false, 'a read begun before the click counted');
  assert.equal(s.readDone(s.readStart(11), { ...TGT, tabId: 11 }), false, 'another tab');
  assert.equal(s.check(TGT).phase, 'read_needed');
  assert.equal(s.readDone(s.readStart(10), TGT), true);
  assert.equal(s.check(TGT).admit, true);
  click(s, e);   // a duplicate click after the read: the proof stays
  assert.equal(s.check(TGT).admit, true, 'a duplicate click dropped the read proof');
  assert.equal(s.consume(TGT).admit, true);
  assert.equal(s.forTab(10), null, 'the admitted input did not resume (end) the hand-off');
  assert.equal(s.endedWhy(e.token), 'resumed');
  const s2 = store();
  begin(s2);
  assert.equal(s2.check({ ...TGT, chromePid: 99 }).admit, true, 'the tab id in a new Chrome process is another page');
  assert.equal(s2.forTab(10), null);
});

add('unit', 'challenge-renews', 'a challenge after Continue opens a new generation (pending, the old click no longer counts); a pending hand-off stays as it is', async () => {
  const s = store();
  const e = begin(s);
  assert.equal(s.challenged(10), false, 'pending: unchanged');
  assert.equal(s.forTab(10).generation, 1);
  click(s, e);
  s.check(TGT);
  s.readDone(s.readStart(10), TGT);
  assert.equal(s.challenged(10), true);
  const now = s.forTab(10);
  assert.deepEqual([now.generation, now.state, now.readProof], [2, 'pending', false]);
  click(s, { handoffId: e.handoffId, generation: 1 });
  assert.equal(s.check(TGT).phase, 'pending', 'a click of the old generation continued the new one');
  click(s, now);
  assert.equal(s.check(TGT).phase, 'read_needed');
});

add('unit', 'stop-sync', 'a Stop (the task\'s TASK_CANCELLED taking a value) abandons at once; another task\'s Stop does not; a Stop in force when the hand-off began does not', async () => {
  let token = 'earlier task';
  const s = store({ stop: () => token });
  const e = begin(s);
  s.syncStop();
  assert.ok(s.forTab(10), 'a Stop from before the hand-off abandoned it');
  token = 'other';
  s.syncStop();
  assert.ok(s.forTab(10), 'another task\'s Stop abandoned it');
  token = null; s.syncStop(); token = 'job';
  s.syncStop();
  assert.equal(s.forTab(10), null);
  assert.equal(s.endedWhy(e.token), 'stopped');
  // A hand-off without a task, begun while an earlier task's Stop is still in force: that Stop is not this one's.
  const s3 = store({ stop: () => token });
  token = 'earlier task';
  begin(s3, { task: '' });
  s3.syncStop();
  assert.ok(s3.forTab(10), 'an earlier Stop abandoned a task-less hand-off');
  const s2 = store({ stop: () => token });
  token = null;
  const e2 = begin(s2, { task: '' });
  token = 'anything';
  assert.equal(s2.check(TGT).admit, true, 'a hand-off without a task: any Stop abandons it (check syncs first)');
  assert.equal(s2.endedWhy(e2.token), 'stopped');
});

add('unit', 'abandon-replace', 'the agent\'s done abandons every hand-off; a new hand-off on the tab replaces the old (its click no longer counts)', async () => {
  const s = store();
  const a = begin(s);
  const b = begin(s);
  assert.equal(s.endedWhy(a.token), 'replaced');
  click(s, a);
  assert.equal(s.check(TGT).phase, 'pending', 'the replaced hand-off\'s click continued the new one');
  s.abandon('done');
  assert.equal(s.forTab(10), null);
  assert.equal(s.endedWhy(b.token), 'done');
  assert.equal(s.published(), null, 'the task-state file kept an abandoned hand-off');
});

add('unit', 'dialog-accept', 'the client\'s dialog: accept + continue:true continues the bound hand-off; the request is a one-boolean form without URL', async () => {
  const d = dialog('accept');
  const s = store({ elicit: d.elicit });
  const e = begin(s);
  assert.equal(await s.ask(e, budget()), 'accepted');
  assert.equal(s.check(TGT).phase, 'read_needed');
  assert.equal(s.forTab(10).source, 'elicitation');
  assert.equal(d.count, 1);
  assert.deepEqual(d.params.requestedSchema, { type: 'object', properties: { continue: { type: 'boolean', title: '继续', description: '让 AI 继续操作这个标签' } }, required: ['continue'] });
  assert.doesNotMatch(d.params.message, /https?:|\.test/);
  assert.equal(d.options.timeout, C.ELICIT_LISTEN_MS);
});

add('unit', 'dialog-no', 'decline, accept with false, cancel, a client error, no capability, no budget: no Continue; a terminal answer is not asked again', async () => {
  for (const [mode, want] of [['decline', 'declined'], ['false', 'declined'], ['cancel', 'cancelled'], ['fail', 'failed']]) {
    const d = dialog(mode);
    const s = store({ elicit: d.elicit });
    const e = begin(s);
    assert.equal(await s.ask(e, budget()), want, mode);
    assert.equal(s.check(TGT).phase, 'pending', mode);
    assert.equal(await s.ask(e, budget()), want);
    assert.equal(d.count, 1, `${mode}: asked again`);
  }
  const d = dialog('accept');
  const u = store({ elicit: d.elicit, supports: false });
  assert.equal(await u.ask(begin(u), budget()), 'unsupported');
  const nb = store({ elicit: d.elicit });
  assert.equal(await nb.ask(begin(nb), { deadline: null }), 'no_time');
  assert.equal(d.count, 0, 'a dialog without capability or budget');
});

add('unit', 'dialog-bounded', 'a client that never answers: the wait ends at budget − reserve, no Continue, the dialog stays listened to; the wait never exceeds 60 s', async () => {
  const d = dialog('never');
  const s = store({ elicit: d.elicit });
  const e = begin(s);
  const t = Date.now();
  const out = await within(s.ask(e, { deadline: Date.now() + 1300, reserve: 200 }), 8000, 'ask');
  const ms = Date.now() - t;
  evidence.push(`dialog-bounded: an unanswered dialog released the call after ${ms} ms (bound 1100 ms)`);
  assert.equal(out, 'timeout');
  assert.ok(ms >= 1000 && ms < 1500, `${ms} ms`);
  assert.equal(d.signals[0].aborted, false, 'the bound cancelled the dialog (a late answer would be lost)');
  // A budget of 120 s: the wait is clamped to 60 s (a fake clock that advances with every timer).
  let clock = 1_000_000;
  const fake = store({ elicit: dialog('deaf').elicit, now: () => clock, setTimer: (f, ms2) => { clock += ms2; setImmediate(f); return null; } });
  const fe = begin(fake);
  const start = clock;
  assert.equal(await within(fake.ask(fe, { deadline: clock + 120_000, reserve: 100 }), 5000, 'clamped ask'), 'timeout');
  assert.equal(clock - start, C.ELICIT_MAX_WAIT_MS, `waited ${clock - start} ms of fake time`);
});

add('unit', 'dialog-late', 'a late accept after the call returned continues the hand-off; one dialog per generation (a second call waits on it)', async () => {
  const d = dialog('never');
  const s = store({ elicit: d.elicit });
  const e = begin(s);
  await within(s.ask(e, { deadline: Date.now() + 1200, reserve: 100 }), 5000, 'ask');
  const second = s.ask(e, { deadline: Date.now() + 1500, reserve: 100 });
  await sleep(50);
  d.late({ action: 'accept', content: { continue: true } });
  assert.equal(await within(second, 5000, 'second ask'), 'accepted');
  assert.equal(d.count, 1, 'a second dialog');
  assert.equal(s.check(TGT).phase, 'read_needed');
});

add('unit', 'dialog-abort', 'the call\'s abort signal cancels the dialog; a later call may show it again', async () => {
  const d = dialog('never');
  const s = store({ elicit: d.elicit });
  const e = begin(s);
  const ac = new AbortController();
  const p = s.ask(e, { ...budget(), signal: ac.signal });
  await sleep(50);
  ac.abort();
  assert.equal(await within(p, 1000, 'aborted ask'), 'aborted');
  assert.equal(d.signals[0].aborted, true);
  assert.equal(s.check(TGT).phase, 'pending');
  await within(s.ask(e, { deadline: Date.now() + 1100, reserve: 50 }), 5000, 'ask again');
  assert.equal(d.count, 2);
});

add('unit', 'dialog-late-renewed', 'a late accept for an older generation (renewed after a challenge) or an abandoned hand-off continues nothing — even from a client that ignores the withdrawal', async () => {
  const d = dialog('deaf');
  const s = store({ elicit: d.elicit });
  const e = begin(s);
  s.openDialog(e);
  await sleep(0);   // the request goes out
  click(s, e); s.check(TGT); s.readDone(s.readStart(10), TGT);
  s.challenged(10);   // generation 2, pending
  d.late({ action: 'accept', content: { continue: true } });
  await sleep(20);
  assert.equal(s.check(TGT).phase, 'pending', 'the generation-1 answer continued generation 2');
});

add('unit', 'carry', 'hot swap (CONT7-INTEG wires it): pending and continued hand-offs are carried with their state; malformed entries are dropped', async () => {
  const a = store();
  const e = begin(a);
  click(a, e); a.check(TGT);
  const list = a.exportCarry();
  const b = store();
  assert.equal(b.importCarry([...list, { ...list[0], tabId: 12, handoffId: 'x' }, { ...list[0], tabId: 13, state: 'granted' }, null]), 1);
  assert.equal(b.check(TGT).phase, 'read_needed', 'consent lost in the swap');
  assert.equal(b.forTab(10).handoffId, e.handoffId);
});

/* ======================================================= B. the production path (index.js) */

let state, log, sessions;
const url = id => state.urls[id];
const target = id => ({ tabId: id, windowId: 7, chromePid: state.chromePid, cgWindow: 70, tabActive: id === state.front, minimized: false,
  bounds: { left: 0, top: 0, width: 1200, height: 900 }, url: url(id), title: `t${id}` });
function page(kind, vars, tab) {
  const id = tab == null ? state.front : Number(tab);
  const t = target(id);
  state.onEval?.(kind, id);
  if (kind === 'block') return { ok: true, blocked: state.blocked[id] || null, target: t };
  // A field hand-off (as test/handoff-slices.test.mjs): locate the field, arm / read / disarm its highlight.
  if (kind === 'locate') return { bounds: t.bounds, focusToken: 'native-focus', view: { innerWidth: 1200, innerHeight: 800, outerWidth: 1200, outerHeight: 900 },
    aim: { x: 100, y: 112 }, rect: { x: 10, y: 100, width: 200, height: 24 }, visible: { x: 10, y: 100, width: 200, height: 24 }, hitOk: true, chain: [], target: t };
  if (kind === 'ask') {
    const a = vars.ASK || {};
    if (a.arm) { state.armed = a.arm; return { ok: true, armed: true, kind: 'single', password: true, filled: false, target: t }; }
    if (a.read) return { ok: true, armed: state.armed === a.read, connected: true, target: t };
    if (a.disarm) { if (state.armed === a.disarm) state.armed = null; return { ok: true, armed: false, target: t }; }
  }
  if (kind === 'read') return state.opaque ? { ok: true, text: '', count: 0, hint: '', opaque: 1, outline: [], visibility: 'visible', target: t }
    : { ok: true, text: '=== 这一屏\n[1] 按钮', count: 1, hint: '', opaque: 0, outline: [], target: t };
  throw new Error(`unexpected page script ${kind}`);
}
function fakeBridge() {
  const fake = Object.fromEntries(idx.__bridgeKeysForTests().map(k => [k, async () => { throw new Error(`B.${k} reached in cont7 test`); }]));
  return Object.assign(fake, {
    pageDialog: async () => ({ ok: true, open: false }),
    ensureScreenAwake: async () => ({ locked: false, displays: 1, woke: false }),
    pageScript: async (kind, vars = {}) => `fakePage(${JSON.stringify(kind)}, ${JSON.stringify(vars)})`,
    evalInPage: async (src, tab) => {
      const kinds = [...src.matchAll(/fakePage\("(\w+)"/g)].map(m => m[1]);
      log.push(`eval ${kinds.join('+')}${src.includes('"disarm"') ? ' disarm' : ''}`);
      return JSON.parse(vm.runInNewContext(src, { fakePage: (k, v) => JSON.stringify(page(k, v, tab)) }));
    },
    chromeInfo: async (tab) => { state.onInfo?.(tab); return target(tab == null ? state.front : Number(tab)); },
    listTabs: async () => ({ ok: true, frontmost: 'WeChat', chromePid: state.chromePid, windows: [{ id: 7, index: 1, minimized: false, mode: 'normal',
      tabs: Object.keys(state.urls).map(id => ({ id: Number(id), url: state.urls[id], title: `t${id}`, active: Number(id) === state.front })) }] }),
    openInputSession: async () => {
      sessions++;
      state.onSession?.();
      let held = false;
      return {
        request: async req => {
          log.push(`session ${req.op}`);
          // Esc pressed twice during an action on that tab (the helper's own stop).
          if (req.op === 'hold' && state.escOnHold) throw Object.assign(new Error('Esc twice'), { code: 'user_cancelled' });
          if (req.op === 'hold') { held = true; return { ok: true, epoch: 1, pointer: { x: 10, y: 20 }, heldAt: Date.now() }; }
          if (req.op === 'recordNativeScene') return { ok: true, epoch: 1, restoreToken: 'r'.repeat(64) };
          return { ok: true, epoch: 1, operationId: req.operationId, stages: [], inputDelivery: req.op === 'nativeChrome' ? 'sent' : undefined,
            inputMonitor: true, takeover: { active: held }, ...(req.op === 'warp' ? { verified: true, warped: req.to } : {}) };
        },
        close: async () => { log.push('session close'); held = false; return { ok: true, takeover: { active: false } }; },
      };
    },
    snapshotScene: async () => ({ appPid: 99, chromeWindow: 7, chromeTab: 10 }),
    restoreScene: async (_scene, options) => { await options.native({ kind: 'restoreScene' }, { policy: 'restore' }); return { ok: true, appFrontmost: true }; },
    selectTab: async (id, opts) => { log.push(`native selectTab ${id}`); await opts.native({ kind: 'selectTab', tabId: id, windowId: opts.windowId }); return { ok: true }; },
    activateChrome: async (id, hint, opts) => { log.push(`native activate ${id}`); await opts.native({ kind: 'activate', tabId: id, windowId: hint.windowId });
      return { ok: true, targetOnTop: true, ...target(id), frontmostPid: state.chromePid, keyWindowIsTarget: true,
        geometry: { mode: 'fit-current', beforeBounds: { ...target(id).bounds }, displayId: 1, branch: 'usable', changed: false, possiblyChanged: false } }; },
    keepAwake: () => () => {},
    openNavigationObserver: async ({ maxMs } = {}) => ({ maxMs, startedAt: Date.now(), untouched: async () => true, close: async () => {} }),
    disposePagePromptObserver: async () => {},
    cgevent: async (args) => {
      if (args[0] === 'displays') return state.screenOk ? { locked: false, displaysAsleep: false, displays: [{ id: 1 }] } : { displays: [] };
      if (args[0] === 'mousepos') return { x: 10, y: 20 };
      if (args[0] === 'idle') return { ok: true, idle: 100, keyIdle: 100, held: [], clickIdle: 100 };
      throw new Error(`B.cgevent ${args[0]} reached in cont7 test`);
    },
  });
}
async function world() {
  idx.__resetPanelTaskForTests();
  idx.__gotoForTests().writeTask();
  idx.__resetLedgerForTests();
  for (const n of await readdir(T.TAB_DIR).catch(() => [])) await rm(path.join(T.TAB_DIR, n), { force: true });
  state = { urls: { 10: 'https://shop.test/login', 11: 'https://bank.test/home' }, front: 10, blocked: {}, chromePid: 42 };
  log = []; sessions = 0;
  idx.__setBridgeForTests(fakeBridge());
  idx.__setWaitPollForTests(20, 15, 200);
  await T.registerTab(10, url(10), { windowId: 7, agentName: 'cont7-test' });
}
const call = async (name, args = {}, extra = {}) => {
  const started = Date.now();
  const r = await idx.callTool({ params: { name, arguments: args } }, extra);
  return { text: r.content.filter(c => c.type === 'text').map(c => c.text).join('\n'), isError: !!r.isError,
    error: r.structuredContent?.error || null, ms: Date.now() - started };
};
const readTaskFile = async () => JSON.parse(await readFile(CORE.taskStateFile, 'utf8').catch(() => 'null'));
const tokenOf = text => (text.match(/resume="([^"]+)"/) || [])[1] || null;
/** `fn` after `ms`, never an uncaught exception (on the base there is no store: the case fails, the run goes on). */
const later = (fn, ms) => setTimeout(() => { try { fn(); } catch {} }, ms);
/** The panel's Continue for the hand-off on `tab`, written where cbmenu writes it (the production request path). */
function panelClick(tab = 10, patch = {}) {
  const e = STORE.forTab(tab);
  assert.ok(e, `no pending hand-off on tab ${tab}`);
  mkdirSync(CORE.requestDir, { recursive: true });
  writeFileSync(path.join(CORE.requestDir, `${process.pid}-${e.handoffId}.json`),
    JSON.stringify({ handoffId: e.handoffId, generation: e.generation, at: Date.now(), ...patch }));
  return e;
}
let moves = 0;
/** A hand-off on `tab` whose page the user moves on (the observation ends) — the hand-off is still pending. */
async function handedBack(tab = 10) {
  setTimeout(() => { state.urls[tab] = `${state.urls[tab].split('#')[0]}#done${++moves}`; }, 60);
  const r = await within(call('wait_for_user', { tab, reason: '在这个页面登录', minutes: 0.2 }), BUDGET + 2000, 'wait_for_user');
  assert.match(r.text, /^✅ 页面已经变了/, r.text);
  // TEXT7: the observation-end receipt names the Continue click once (HANDOFF_NEXT), then says the hand-off still waits.
  assert.match(r.text, /本次观察已结束，这不代表收到继续授权：要等用户在 MyChrome 点「继续」（或在对话框里选继续）/, r.text);
  assert.match(r.text, /交接仍在等用户确认继续。调用 wait_for_user/, r.text);
  assert.ok(tokenOf(r.text), 'no resume token to wait for the confirmation');
  const e = STORE.forTab(tab);
  assert.ok(e, 'the observation ending ended the hand-off');
  assert.equal(e.state, 'pending');
  return { e, token: tokenOf(r.text), text: r.text };
}
const INPUTS = [['click', { tab: 10, marker: 1 }], ['type_text', { tab: 10, text: 'abc' }], ['press_key', { tab: 10, key: 'enter' }],
  ['scroll', { tab: 10, direction: 'down' }], ['hover', { tab: 10, marker: 1 }], ['select_option', { tab: 10, marker: 1, option: 'a' }]];
/** Refused before any session, page eval or native call: not_sent. */
async function refused(name, args, code = 'continuation_required') {
  const before = { sessions, log: log.length };
  const x = await within(call(name, args), BUDGET + 2000, name);
  assert.equal(x.isError, true, `${name}: ${x.text}`);
  assert.equal(x.error?.code, code, `${name}: ${x.text}`);
  assert.equal(x.error?.inputDelivery, 'not_sent');
  assert.equal(sessions, before.sessions, `${name}: an input session was opened`);
  assert.deepEqual(log.slice(before.log).filter(e => /^(session|native)/.test(e)), [], `${name}: native work`);
  assert.ok(x.text.length <= 600, `${x.text.length} chars`);
  return x;
}
/** Past the gate: the input reached its session and its preparation. */
async function admitted(name, args) {
  const before = sessions, at = log.length;
  const x = await within(call(name, args), BUDGET + 2000, name);
  assert.ok(!/^continuation_/.test(x.error?.code || ''), `${name} refused by the gate: ${x.text}`);
  assert.ok(sessions > before, `${name} did not reach its input session: ${x.error?.code} ${x.text}`);
  assert.ok(log.slice(at).some(e => /^native (selectTab|activate)/.test(e)), `${name} did not reach its preparation: ${log.slice(at)}`);
  return x;
}
/** CONT7-INTEG item 1: TAKE8's inputs for a call without tab — window 7 is the user's front window (no agent window
 * recorded), so an omitted tab resolves to its active tab (as test/handoff-slices.test.mjs gate-default-tab does). */
async function asUserWindow(fn) {
  const saved = await readFile(process.env.CHROME_BRIDGE_AGENT_STATE, 'utf8');
  await writeFile(process.env.CHROME_BRIDGE_AGENT_STATE, JSON.stringify({ byProfile: {} }));
  try { return await fn(); } finally { await writeFile(process.env.CHROME_BRIDGE_AGENT_STATE, saved); }
}
/** Continue clicked, then a successful read: the next input on tab 10 is admitted. */
async function ready(tab = 10) {
  panelClick(tab);
  const rp = await call('read_page', { tab });
  assert.equal(rp.isError, false, rp.text);
  assert.equal(STORE.forTab(tab)?.readProof, true, 'no read proof after the click and a successful read');
}

add('new', 'gate-pending', 'production: the page moving on ends the observation only; every input tool on the tab is continuation_required, not_sent, nothing taken over; the receipt is truthful', async () => {
  await world();
  const { token } = await handedBack();
  for (const [name, args] of INPUTS) {
    const x = await refused(name, args);
    assert.match(x.text, /用户还没有确认继续/);
    assert.match(x.text, /the user must click Continue in MyChrome \(or answer the dialog\)/);
    assert.match(x.text, new RegExp(`resume="${token}"`));
    assert.match(x.text, /在对话里说「继续」不能代替这次确认/);
  }
});

add('new', 'gate-default-target', 'production: tab omitted with the pending tab current: refused; another tab current: not gated', async () => {
  await world();
  await handedBack();
  await asUserWindow(async () => {
    await refused('press_key', { key: 'enter' });
    state.front = 11;
    await admitted('press_key', { key: 'enter' });
  });
});

add('new', 'continue-during-wait', 'production: the panel\'s Continue while wait_for_user observes ends the call with "continued"; the input then needs a read; after it the input passes and the hand-off is over', async () => {
  await world();
  later(() => panelClick(10), 120);
  const w = await within(call('wait_for_user', { tab: 10, reason: '在这个页面登录', minutes: 0.5 }), BUDGET + 2000, 'wait_for_user');
  assert.equal(w.isError, false, w.text);
  assert.match(w.text, /^▶️ 用户已确认继续（在 MyChrome 点了「继续」）/, w.text);
  assert.ok(w.ms < 1500, `returned after ${w.ms} ms`);
  const x = await refused('press_key', { tab: 10, key: 'enter' }, 'continuation_read_required');
  assert.match(x.text, /用户已在 MyChrome 点了「继续」/);
  assert.match(x.text, /先 read_page（tab=10）/);
  assert.equal((await call('read_page', { tab: 10 })).isError, false);
  const e = STORE.forTab(10);
  await admitted('press_key', { tab: 10, key: 'enter' });
  assert.equal(STORE.forTab(10), null, 'the admitted input did not end the hand-off');
  assert.equal(STORE.endedWhy(e.token), 'resumed');
  await admitted('press_key', { tab: 10, key: 'enter' });
});

add('new', 'continue-after-observation', 'production: after the observation ended, a resume waits for Continue within its budget (still waiting), and returns "continued" on the click', async () => {
  await world();
  const { token } = await handedBack();
  const w1 = await within(call('wait_for_user', { tab: 10, resume: token }), BUDGET + 2000, 'resume 1');
  assert.equal(w1.isError, false, w1.text);
  assert.match(w1.text, /^⏳ 用户还没确认继续/, w1.text);
  assert.equal(tokenOf(w1.text), token);
  assert.ok(w1.ms >= BUDGET * 0.85 && w1.ms < BUDGET, `${w1.ms} ms of a ${BUDGET} ms budget`);
  evidence.push(`continue-after-observation: a resume with no click returned still waiting after ${w1.ms} ms of ${BUDGET}`);
  later(() => panelClick(10), 150);
  const w2 = await within(call('wait_for_user', { tab: 10, resume: token }), BUDGET + 2000, 'resume 2');
  assert.match(w2.text, /^▶️ 用户已确认继续/, w2.text);
  assert.ok(w2.ms < 1500, `${w2.ms} ms`);
});

add('new', 'continue-parked', 'production: a Continue while no call runs (parked observation) is picked up by the worker: the panel list says continued, the observation ends, a resume answers at once', async () => {
  await world();
  const r = await within(call('wait_for_user', { tab: 10, reason: '在这个页面登录', minutes: 0.5 }), BUDGET + 2000, 'wait_for_user');
  assert.match(r.text, /^⏳ 用户还没处理完/);
  assert.match(r.text, /交接要等用户确认继续才结束/);
  panelClick(10);
  await until(async () => JSON.parse(await readFile(CORE.taskStateFile, 'utf8').catch(() => '{}')).handoff?.state === 'read_needed', 1500, 'the task-state file');
  await until(() => idx.__handoffsForTests().size === 0, 1500, 'the parked observation ended');
  const w = await within(call('wait_for_user', { tab: 10, resume: tokenOf(r.text) }), BUDGET + 2000, 'resume');
  assert.match(w.text, /^▶️ 用户已确认继续/, w.text);
  assert.ok(w.ms < 500, `${w.ms} ms`);
});

add('new', 'task-state-handoff', 'production (r4 interface): the hand-off is published in tasks/<pid>.json as handoff {id, generation, tabId, windowId, since, state} — pending, then read_needed after the click; gone after the read', async () => {
  await world();
  const { e } = await handedBack();
  const read = async () => JSON.parse(await readFile(CORE.taskStateFile, 'utf8').catch(() => '{}'));
  const t1 = await read();
  assert.deepEqual(t1.handoff, { id: e.handoffId, generation: 1, tabId: 10, windowId: 7, since: e.since, state: 'pending' }, JSON.stringify(t1));
  assert.doesNotMatch(JSON.stringify(t1.handoff), /https?:|shop\.test/);
  panelClick(10);
  await until(async () => (await read()).handoff?.state === 'read_needed', 1500, 'read_needed published');
  await call('read_page', { tab: 10 });
  assert.equal((await read()).handoff, undefined, 'a hand-off with the read proof in is still shown as waiting for the user');
});

add('new', 'stale-click', 'production: a click of another hand-off, an older generation or a malformed request continues nothing', async () => {
  await world();
  await handedBack();
  for (const patch of [{ handoffId: '33333333-3333-4333-8333-333333333333' }, { generation: 2 }, { continue: true }]) {
    panelClick(10, patch);
    await refused('press_key', { tab: 10, key: 'enter' });
  }
  writeFileSync(path.join(CORE.requestDir, `${process.pid}-${STORE.forTab(10).handoffId}.json`), 'continue');
  await refused('press_key', { tab: 10, key: 'enter' });
  assert.equal(STORE.forTab(10).state, 'pending');
  assert.deepEqual(readdirSync(CORE.requestDir).filter(n => n.startsWith(`${process.pid}-`)), [], 'a request was left behind');
});

add('new', 'read-before-click', 'production: a read_page before the click is no proof; neither is one that began before the click and ended after it', async () => {
  await world();
  await handedBack();
  assert.equal((await call('read_page', { tab: 10 })).isError, false);
  panelClick(10);
  await refused('press_key', { tab: 10, key: 'enter' }, 'continuation_read_required');
  // A new hand-off; the click lands while the read is under way (after it began).
  await world();
  await handedBack();
  let clicked = false;
  // The click is applied while the read is under way (after it began): the worker picks it up there and then.
  state.onEval = kind => { if (kind === 'block' && !clicked) { clicked = true; panelClick(10); STORE.check({ tabId: 10 }); } };
  assert.equal((await call('read_page', { tab: 10 })).isError, false);
  state.onEval = null;
  assert.ok(clicked);
  assert.equal(STORE.forTab(10).state, 'continued');
  await refused('press_key', { tab: 10, key: 'enter' }, 'continuation_read_required');
  assert.equal(STORE.forTab(10).readProof, false, 'a read begun before the click counted');
});

add('new', 'read-incomplete', 'production (Codex A1): a read_page that fails in its screen tier (cancelled), or whose call was cancelled, is no proof', async () => {
  await world();
  await handedBack();
  panelClick(10);
  STORE.check({ tabId: 10 });
  state.opaque = true;   // unreadable DOM: the read goes on to the screen tier
  const ac = new AbortController();
  state.onEval = kind => { if (kind === 'block' || kind === 'read') ac.abort(); };
  const rp = await call('read_page', { tab: 10 }, { signal: ac.signal });
  state.onEval = null; state.opaque = false;
  assert.equal(rp.isError, true, `the cancelled screen tier read succeeded: ${rp.text}`);
  assert.equal(STORE.forTab(10).readProof, false, 'a failed read_page left a read proof');
  await refused('press_key', { tab: 10, key: 'enter' }, 'continuation_read_required');
  const ac2 = new AbortController();
  state.onEval = kind => { if (kind === 'block') ac2.abort(); };
  await call('read_page', { tab: 10 }, { signal: ac2.signal });
  state.onEval = null;
  assert.equal(STORE.forTab(10).readProof, false, 'a cancelled read_page left a read proof');
});

add('new', 'read-other-tab', 'production: a read of another tab is no proof for the hand-off\'s tab', async () => {
  await world();
  await handedBack();
  panelClick(10);
  await call('read_page', { tab: 11 });
  await refused('press_key', { tab: 10, key: 'enter' }, 'continuation_read_required');
});

add('new', 'challenge-read', 'production: a challenge met by read_page after Continue opens a new generation: the user must click Continue again', async () => {
  await world();
  await handedBack();
  panelClick(10);
  state.blocked[10] = { kind: 'captcha', vendor: '', evidence: 'fixture check' };
  assert.equal((await call('read_page', { tab: 10 })).error?.code, 'site_blocked');
  delete state.blocked[10];
  const e = STORE.forTab(10);
  assert.deepEqual([e.generation, e.state], [2, 'pending']);
  await call('read_page', { tab: 10 });
  await refused('press_key', { tab: 10, key: 'enter' });
});

add('new', 'challenge-input', 'production (Codex A2): a challenge met by the input precheck after Continue + read opens a new generation; once cleared, input still waits for a new Continue', async () => {
  await world();
  await handedBack();
  await ready();
  state.blocked[10] = { kind: 'captcha', vendor: '', evidence: 'fixture check' };
  const x = await within(call('press_key', { tab: 10, key: 'enter' }), BUDGET + 2000, 'press_key');
  assert.equal(x.error?.code, 'site_blocked', x.text);
  delete state.blocked[10];
  const e = STORE.forTab(10);
  assert.ok(e, 'the hand-off ended at a refused input');
  assert.deepEqual([e.generation, e.state, e.readProof], [2, 'pending', false]);
  await call('read_page', { tab: 10 });
  await refused('press_key', { tab: 10, key: 'enter' });
});

add('new', 'challenge-screenshot', 'production (Codex r2 A1): Continue → read_page → a screenshot meets a renewed CAPTCHA → the user clears it → input stays refused until a new Continue', async () => {
  await world();
  await handedBack();
  await ready();
  state.blocked[10] = { kind: 'captcha', vendor: '', evidence: 'fixture check' };
  state.screenOk = true;
  const shot = await call('screenshot', { tab: 10 });
  state.screenOk = false;
  assert.equal(shot.error?.code, 'site_blocked', shot.text);
  delete state.blocked[10];
  const e = STORE.forTab(10);
  assert.ok(e, 'the hand-off ended');
  assert.deepEqual([e.generation, e.state, e.readProof], [2, 'pending', false]);
  await call('read_page', { tab: 10 });
  await refused('press_key', { tab: 10, key: 'enter' });
  panelClick(10);
  await call('read_page', { tab: 10 });
  await admitted('press_key', { tab: 10, key: 'enter' });
});

add('new', 'stop-other-action', 'production (Codex r2 A2): observation ended, then Esc×2 stops another action of the same task: the hand-off is abandoned at the Stop (no later call); an old-row Continue request is never applied and is deleted by the next look; nothing stays published', async () => {
  await world();
  await call('task_plan', { task: 'job', steps: ['a'], return_focus: 'current' });
  const { e } = await handedBack();
  assert.equal(STORE.forTab(10).task, 'job');
  state.escOnHold = true;
  const x = await within(call('press_key', { tab: 11, key: 'enter' }), BUDGET + 2000, 'press_key on tab 11');
  state.escOnHold = false;
  assert.equal(x.error?.code, 'user_cancelled', x.text);
  assert.equal(STORE.forTab(10), null, 'the Stop left the hand-off pending');
  assert.equal(STORE.endedWhy(e.token), 'stopped');
  assert.equal((await readTaskFile())?.handoff, undefined, 'the abandoned hand-off is still published');
  mkdirSync(CORE.requestDir, { recursive: true });
  const file = path.join(CORE.requestDir, `${process.pid}-${e.handoffId}.json`);
  writeFileSync(file, JSON.stringify({ handoffId: e.handoffId, generation: e.generation, at: Date.now() }));
  await sleep(4 * C.POLL_MS);
  assert.equal(STORE.forTab(10), null, 'the old-row request revived the hand-off');
  // The next look at the folder (here: a new hand-off on the tab) deletes it without effect.
  await call('task_plan', { task: 'job 2', steps: ['a'], return_focus: 'current' });
  const next = await handedBack();
  assert.equal(existsSync(file), false, 'the old-row request was not deleted');
  assert.equal(next.e.state, 'pending', 'the old-row request continued the new hand-off');
  await call('task_plan', { done: true });
});

add('new', 'field-continue', 'production (Codex r2 A3): a field hand-off continued in the panel withdraws its highlight, listeners and alert (the page\'s disarm runs) and returns continued', async () => {
  await world();
  const w = call('wait_for_user', { tab: 10, field: 1, reason: '短信验证码', minutes: 0.5 });
  await until(() => STORE.forTab(10)?.state === 'pending' && state.armed, 3000, 'the field hand-off armed');
  const armed = state.armed;
  assert.equal((await readTaskFile())?.alertToken != null, true, 'no alert while the field waits');
  panelClick(10);
  const r = await within(w, BUDGET + 2000, 'field wait');
  assert.match(r.text, /^▶️ 用户已确认继续（在 MyChrome 点了「继续」）/, r.text);
  assert.equal(state.armed, null, `the highlight ${armed} stayed armed after Continue`);
  assert.ok(log.some(x => /^eval ask.* disarm$/.test(x)), `no disarm eval: ${log}`);
  const t = await readTaskFile();
  assert.equal(t?.alert ?? null, null, 'the "needs you" alert stayed after Continue');
  assert.equal(t?.handoff?.state, 'read_needed');
});

add('new', 'replace-active', 'production: a new hand-off on the tab while the older one is still observed ends the older call as "replaced" (not a Stop); its token says so', async () => {
  await world();
  const older = call('wait_for_user', { tab: 10, reason: '第一个交接', minutes: 0.5 });
  await until(() => STORE.forTab(10)?.state === 'pending', 2000, 'the older hand-off');
  const first = STORE.forTab(10);
  const newer = call('wait_for_user', { tab: 10, reason: '第二个交接', minutes: 0.5 });
  const o = await within(older, BUDGET + 2000, 'older');
  assert.match(o.text, /已结束：同一标签开始了新的交接/, o.text);
  await within(newer, BUDGET + 2000, 'newer');
  const r = await call('wait_for_user', { tab: 10, resume: first.token });
  assert.match(r.text, /结束：同一标签开始了新的交接/, r.text);
  assert.doesNotMatch(r.text, /用户停止了任务/);
});

add('new', 'stop-sync', 'production (Codex A3): a Stop followed at once by a new task_plan or a pause (both clear the Stop mark) still abandons the hand-off', async () => {
  await world();
  const { e } = await handedBack();
  idx.__setTaskCancelledForTests('a stopped task');   // Esc×2 in another takeover of this agent
  await call('task_plan', { task: 'next job', steps: ['a'], return_focus: 'current' });   // clears TASK_CANCELLED synchronously
  assert.equal(STORE.forTab(10), null, 'the Stop was lost when the new plan cleared it');
  assert.equal(STORE.endedWhy(e.token), 'stopped');
  await call('task_plan', { done: true });
  // A Stop followed at once by the user's pause (which clears the Stop mark too).
  await world();
  const second = await handedBack();
  const S = await import('../src/settings.js');
  idx.__setTaskCancelledForTests('a stopped task');
  S.writeSettings({ paused: true });
  try { await call('press_key', { tab: 10, key: 'enter' }); } finally { S.writeSettings({ paused: false }); }
  assert.equal(STORE.forTab(10), null, 'the Stop was lost when the pause cleared it');
  assert.equal(STORE.endedWhy(second.e.token), 'stopped');
});

add('new', 'done-abandons', 'production: the agent\'s task_plan done:true abandons its pending hand-offs', async () => {
  await world();
  const { e } = await handedBack();
  await call('task_plan', { done: true });
  assert.equal(STORE.forTab(10), null);
  assert.equal(STORE.endedWhy(e.token), 'done');
});

add('new', 'pause-cancel-keep', 'production: a cancelled wait_for_user, a pause, a new task_plan or the window running out do not end the hand-off: input stays refused', async () => {
  await world();
  const r = await within(call('wait_for_user', { tab: 10, reason: '在这个页面登录', minutes: 0.5 }), BUDGET + 2000, 'wait_for_user');
  const ac = new AbortController(); ac.abort();
  const c = await call('wait_for_user', { tab: 10, resume: tokenOf(r.text) }, { signal: ac.signal });
  assert.equal(c.error?.code, 'cancelled', c.text);
  assert.equal(STORE.forTab(10)?.state, 'pending', 'a cancelled wait abandoned the hand-off');
  const S = await import('../src/settings.js');
  S.writeSettings({ paused: true });
  try { await sleep(400); } finally { S.writeSettings({ paused: false }); }
  assert.equal(STORE.forTab(10)?.state, 'pending', 'a pause abandoned the hand-off');
  await call('task_plan', { task: 'go on', steps: ['a'], return_focus: 'current' });
  assert.equal(STORE.forTab(10)?.state, 'pending', 'a new task_plan abandoned the hand-off');
  await refused('press_key', { tab: 10, key: 'enter' });
  await call('task_plan', { done: true });
  // The window running out inside a call ends the observation display only.
  await world();
  const w = await within(call('wait_for_user', { tab: 10, reason: '在这个页面登录', minutes: 0.005 }), BUDGET + 2000, 'short window');
  assert.match(w.text, /^⏳ 等了 [\d.]+ 分钟，用户还没处理/, w.text);
  assert.match(w.text, /交接仍在等用户确认继续/);
  assert.equal(STORE.forTab(10)?.state, 'pending', 'the window end ended the hand-off');
  await refused('press_key', { tab: 10, key: 'enter' });
});

add('new', 'final-boundary', 'production: admitted before the queue, then a challenge renews the hand-off during preparation: the final boundary refuses; before the preparation, nothing native runs', async () => {
  await world();
  await handedBack();
  await ready();
  let fired = false;
  state.onSession = () => { if (!fired) { fired = true; STORE.challenged(10); } };
  const at = log.length;
  const x = await within(call('press_key', { tab: 10, key: 'enter' }), BUDGET + 2000, 'press_key');
  state.onSession = null;
  assert.ok(fired);
  assert.equal(x.error?.code, 'continuation_required', x.text);
  assert.equal(x.error?.inputDelivery, 'not_sent');
  assert.deepEqual(log.slice(at).filter(e => /^native /.test(e)), [], 'a native step ran for a stale admission');
  // Renewed inside the preparation (at its first native read): refused at the final boundary.
  panelClick(10);
  await call('read_page', { tab: 10 });
  let n = 0;
  state.onInfo = () => { if (++n === 1) STORE.challenged(10); };
  const y = await within(call('press_key', { tab: 10, key: 'enter' }), BUDGET + 2000, 'press_key 2');
  state.onInfo = null;
  assert.equal(n >= 1, true, 'the preparation hook did not run');
  assert.equal(y.error?.code, 'continuation_required', y.text);
  assert.equal(STORE.forTab(10)?.state, 'pending');
});

add('new', 'chrome-restart', 'production: the tab id under another Chrome process is not the handed-off page: a tab-less input is not gated', async () => {
  await world();
  await handedBack();
  state.chromePid = 43;
  await asUserWindow(() => admitted('press_key', { key: 'enter' }));
  assert.equal(STORE.forTab(10), null);
});

add('new', 'agent-paths', 'production: a model-supplied continue flag, a stale resume, page_event_ack and task_plan continue nothing', async () => {
  await world();
  const { e } = await handedBack();
  await refused('press_key', { tab: 10, key: 'enter', continue: true, consent: 'granted' });
  await call('wait_for_user', { tab: 10, resume: 'not-a-token' });
  await call('page_event_ack', { event_id: 'x', task_generation: String(e.generation), delivery_token: e.handoffId });
  assert.equal(STORE.forTab(10).state, 'pending');
  await refused('press_key', { tab: 10, key: 'enter' });
});

/* ---- the client's dialog through the real MCP SDK (Client ⇄ InMemoryTransport ⇄ the production server) */

const DIALOG = { count: 0, mode: 'accept', ids: [], pending: [], cancelled: 0 };
let CLIENT = null;
async function connectClient(elicitation = true) {
  if (CLIENT) { await CLIENT.close().catch(() => {}); CLIENT = null; await sleep(20); }
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await idx.__connectForTests(serverSide);
  const client = new Client({ name: 'cont7-dialog-client', version: '1' }, { capabilities: elicitation ? { elicitation: { form: {} } } : {} });
  if (elicitation) client.setRequestHandler(ElicitRequestSchema, (req, extra) => {
    DIALOG.count++; DIALOG.ids.push(extra.requestId); DIALOG.last = req.params;
    if (DIALOG.mode === 'accept') return { action: 'accept', content: { continue: true } };
    if (DIALOG.mode === 'decline') return { action: 'decline' };
    if (DIALOG.mode === 'cancel') return { action: 'cancel' };
    return new Promise((resolve, reject) => {
      DIALOG.pending.push(resolve);
      extra.signal.addEventListener('abort', () => { DIALOG.cancelled++; reject(new Error('cancelled by the server')); }, { once: true });
    });
  });
  await client.connect(clientSide);
  CLIENT = client;
}
async function mcpCall(name, args, options = {}) {
  const t = Date.now();
  const r = await CLIENT.callTool({ name, arguments: args }, undefined, options);
  return { text: r.content.filter(c => c.type === 'text').map(c => c.text).join('\n'), error: r.structuredContent?.error || null, ms: Date.now() - t };
}
const resetDialog = mode => Object.assign(DIALOG, { count: 0, mode, ids: [], pending: [], cancelled: 0, last: null });

add('new', 'mcp-dialog-wait', 'MCP: wait_for_user shows the client\'s dialog once; accept ends it "continued" (dialog source); request ids above every earlier worker\'s; no URL in the dialog', async () => {
  await world();
  await connectClient(true);
  resetDialog('accept');
  const w = await within(mcpCall('wait_for_user', { tab: 10, reason: '在这个页面登录', minutes: 0.5 }), BUDGET + 2000, 'wait_for_user');
  assert.match(w.text, /^▶️ 用户已确认继续（在对话框里选了继续）/, w.text);
  assert.equal(DIALOG.count, 1);
  assert.ok(DIALOG.ids[0] >= CORE.requestIdBase, `request id ${DIALOG.ids[0]} below the worker base`);
  assert.doesNotMatch(DIALOG.last.message, /shop\.test|https?:/);
  await mcpCall('read_page', { tab: 10 });
  const ok = await within(mcpCall('press_key', { tab: 10, key: 'enter' }), BUDGET + 2000, 'press_key');
  assert.ok(!/^continuation_/.test(ok.error?.code || ''), ok.text);
});

add('new', 'mcp-dialog-late', 'MCP: the user does not answer: wait_for_user returns still waiting within its budget (dialog kept open); the late accept is recorded; the resume answers "continued" with no second dialog', async () => {
  await world();
  await connectClient(true);
  resetDialog('never');
  const w = await within(mcpCall('wait_for_user', { tab: 10, reason: '在这个页面登录', minutes: 0.5 }), BUDGET + 3000, 'wait_for_user');
  assert.match(w.text, /^⏳ 用户还没处理完/, w.text);
  assert.ok(w.ms < BUDGET, `${w.ms} ms`);
  assert.equal(DIALOG.cancelled, 0, 'the dialog was withdrawn at the call\'s end');
  DIALOG.pending[0]({ action: 'accept', content: { continue: true } });
  await until(() => STORE.forTab(10)?.state === 'continued', 1000, 'late accept');
  const again = await within(mcpCall('wait_for_user', { tab: 10, resume: tokenOf(w.text) }), BUDGET + 2000, 'resume');
  assert.match(again.text, /^▶️ 用户已确认继续/, again.text);
  assert.equal(DIALOG.count, 1, 'a second dialog');
});

add('new', 'mcp-dialog-input', 'MCP: input while pending waits on the hand-off\'s open dialog (one dialog, at most 60 s of the call\'s budget): accept → continuation_read_required; after a decline it is not asked again', async () => {
  await world();
  await connectClient(true);
  resetDialog('never');
  await handedBack();   // wait_for_user showed the dialog; the page moved on; nobody answered
  assert.equal(DIALOG.count, 1);
  const p = within(mcpCall('press_key', { tab: 10, key: 'enter' }), BUDGET + 2000, 'press_key');
  await sleep(200);
  DIALOG.pending[0]({ action: 'accept', content: { continue: true } });
  const y = await p;
  assert.equal(y.error?.code, 'continuation_read_required', y.text);
  assert.match(y.text, /在对话框里选了继续/);
  assert.equal(DIALOG.count, 1, 'a second dialog');
  await world();
  resetDialog('decline');
  await handedBack();
  const x = await within(mcpCall('press_key', { tab: 10, key: 'enter' }), BUDGET + 2000, 'press_key 2');
  assert.equal(x.error?.code, 'continuation_required', x.text);
  assert.match(x.text, /对话框里用户没有选择继续/);
  assert.ok(x.ms < 1000, `waited ${x.ms} ms on a declined dialog`);
  assert.equal(DIALOG.count, 1, 'asked again after a decline');
});

add('new', 'mcp-dialog-abort', 'MCP: wait_for_user is cancelled while its dialog is open: the dialog is cancelled too (notifications/cancelled); the hand-off stays pending', async () => {
  await world();
  await connectClient(true);
  resetDialog('never');
  const ac = new AbortController();
  const p = mcpCall('wait_for_user', { tab: 10, reason: '在这个页面登录', minutes: 0.5 }, { signal: ac.signal }).catch(e => ({ aborted: e }));
  await until(() => DIALOG.count === 1, 2000, 'dialog shown');
  ac.abort();
  await within(p, 2000, 'cancelled call');
  await until(() => DIALOG.cancelled === 1, 1000, 'dialog cancelled');
  assert.equal(STORE.forTab(10).state, 'pending');
});

add('new', 'mcp-no-dialog', 'MCP: a client without the elicitation capability gets no dialog; the refusal names the Continue click', async () => {
  await world();
  await connectClient(false);
  resetDialog('accept');
  await handedBack();
  const x = await within(mcpCall('press_key', { tab: 10, key: 'enter' }), BUDGET + 2000, 'press_key');
  assert.equal(x.error?.code, 'continuation_required', x.text);
  assert.equal(DIALOG.count, 0);
});

/* ---- kept */

add('kept', 'kept-no-handoff', 'no hand-off: input is not gated (reaches its session and preparation as before)', async () => {
  await world();
  await admitted('press_key', { tab: 10, key: 'enter' });
  await asUserWindow(() => admitted('press_key', { key: 'enter' }));
});

add('kept', 'kept-observing', 'while the hand-off is observed: handoff_pending as before', async () => {
  await world();
  const r = await within(call('wait_for_user', { tab: 10, reason: '在这个页面登录', minutes: 0.5 }), BUDGET + 2000, 'wait_for_user');
  assert.match(r.text, /^⏳ 用户还没处理完/);
  await refused('press_key', { tab: 10, key: 'enter' }, 'handoff_pending');
});

/* ------------------------------------------------------------ run */

let passed = 0, failed = 0, timedOut = 0;
every: for (const kind of ['new', 'unit', 'kept']) {
  for (const c of cases.filter(x => x.kind === kind && (!ONLY || ONLY.includes(x.name)))) {
    try { await c.fn(); passed++; console.log(`  ok    [${kind}] ${c.name}: ${c.label}`); }
    catch (e) {
      if (e instanceof WatchdogTimeout) {
        timedOut++; console.log(`TIMEOUT  [${kind}] ${c.name}: ${c.label}\n  ${e.message}; no verdict, no further case run`);
        break every;
      }
      failed++; console.log(`FAIL  [${kind}] ${c.name}: ${c.label}\n${e.stack}`);
    }
  }
}
assert.ok(passed + failed + timedOut > 0, `no case named ${ONLY}`);
await CLIENT?.close().catch(() => {});
idx.__resetPanelTaskForTests();
for (const line of evidence) console.log(`  evidence  ${line}`);
console.log(`\ncont7-core tests: ${passed} passed, ${failed} failed${timedOut ? `, ${timedOut} watchdog timeout (exit 124)` : ''}.`);
await rm(tmp, { recursive: true, force: true }).catch(() => {});
process.exit(timedOut ? 124 : failed ? 1 : 0);
