#!/usr/bin/env node
/* ROUTINE1 (problems-20261101, contracts-batch6.md): a routine's result and its activity row carry each acted step's finite
 * facts. The routine `act` adapter (src/index.js) projects an allowlist of the step call's own facts (requested-input
 * delivery sent | not_sent | unknown, failure code/stage, focus / Chrome popup facts, stale-key clear and release facts,
 * takeoverWhy, selectFailReason); the runner (src/routine-runner.js) validates them (src/settings.js routineStepFacts) into
 * `steps` and a run-level `delivery`, carries them across a worker handover, and the routines call puts them on its row
 * (`routineSteps`, `routineDelivery`). A routine whose step 1 sent input and whose step 2 refused never reads as nothing sent.
 * Production paths: the routines MCP call through callTool with a fake bridge and a fake input session (as
 * test/small5.test.mjs), the real runner, act adapter, activityRecord and carry; the runner cases use the real runner with a
 * fake adapter (as test/routine-runner.test.mjs). Nothing reaches Chrome, the input helper or the screen.
 * CATALOG1 (docs/catalog1-design.md decision 3): the MCP `routines` tool is gone (site_flow took its place). Runs now start
 * where the GUI starts them (gui-ipc 'routine' → ROUTINES.query, the same runner, act adapter and guarded input path);
 * the result's step facts are as before, and no `routines` activity row exists any more (noRoutinesRow checks that).
 * Kinds: new (each FAILs with src/ at 5a30ace), guard (a limit of the new code), kept (existing behaviour pinned).
 * ROUTINE1_CASE=<name>[,…] runs those cases; ROUTINE1_WATCHDOG_MS shortens every watchdog (a watchdog prints TIMEOUT, never
 * FAIL, and exits 124). */
import './isolate-settings.mjs';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';

const tmp = await mkdtemp(path.join(os.tmpdir(), 'cb-routine1-'));
for (const k of Object.keys(process.env)) if (/^(CLAUDE_CODE_|KITTY_)/.test(k) || k === 'CLAUDECODE') delete process.env[k];
Object.assign(process.env, {
  HOME: path.join(tmp, 'home'), TMPDIR: tmp,
  CHROME_BRIDGE_TAB_DIR: path.join(tmp, 'tabs'), CHROME_BRIDGE_LOCK: path.join(tmp, 'lock', 'input.lock'),
  CHROME_BRIDGE_AGENT_STATE: path.join(tmp, 'agent-window.json'), CHROME_BRIDGE_NOTIFY: '0', CHROME_BRIDGE_AGENT_NAME: 'routine1-test',
  CHROME_BRIDGE_HABITS: 'off', CHROME_BRIDGE_MENUBAR: '0', CHROME_BRIDGE_LANG: 'zh', CHROME_BRIDGE_WARM: '0',
});
for (const k of ['MYCHROME_FOCUS_BACKEND', 'MYCHROME_FOCUS_CARBON_FLAG', 'MYCHROME_FOCUS_RERAISE', 'CHROME_BRIDGE_RETRY_MAX_MS',
  'CHROME_BRIDGE_CALL_BUDGET_MS', 'CHROME_BRIDGE_SECURE_WAIT_MS', 'CHROME_BRIDGE_IDLE_S', 'CHROME_BRIDGE_IDLE_MAX_MS',
  'CHROME_BRIDGE_TAKEOVER', 'CGEVENT_DRYRUN', 'CGEVENT_BIN', 'CHROME_BRIDGE_CLICK_DIAGNOSTICS', 'CHROME_BRIDGE_TIMING_DETAIL']) delete process.env[k];
await mkdir(path.join(tmp, 'lock'));
await mkdir(process.env.HOME);
await writeFile(process.env.CHROME_BRIDGE_AGENT_STATE, JSON.stringify({ byProfile: { Default: { windowId: 7, name: 'Me' } } }));

const idx = await import('../src/index.js');
const bridge = await import('../src/bridge.js');
const T = await import('../src/tabs.js');
const S = await import('../src/settings.js');
const { createRoutineRunner } = await import('../src/routine-runner.js');
const ACTIVITY = process.env.CHROME_BRIDGE_ACTIVITY;
const TAB_DIR = process.env.CHROME_BRIDGE_TAB_DIR;
const LOCK = process.env.CHROME_BRIDGE_LOCK;
const ONLY = process.env.ROUTINE1_CASE ? process.env.ROUTINE1_CASE.split(',') : null;
const sleep = ms => new Promise(r => setTimeout(r, ms));
idx.__recordForTests(true);
idx.__notifyForTests({ send: () => {}, everyMs: 60_000 });   // no real notification can leave this file
/** Planted text that must never reach a routine result, a row or the carry (a page title, a URL path, a runtime value). */
const SECRET = { title: 'R1SECRETTITLE', url: 'r1-secret-path', value: 'R1SECRETVALUE', text: 'R1SECRETPAGETEXT' };

/* ------------------------------------------------------------ fixture: one page, one routine store, a fake bridge */

const BOUNDS = { left: 0, top: 0, width: 1200, height: 900 };
const ORIGIN = 'https://shop.test';
const PAGE = { origin: ORIGIN, path: '/t10' };
const FINGERPRINT = createHash('sha256').update(JSON.stringify([])).digest('hex');   // routine-runner.js routinePage of view []
const RECORDED = { ...PAGE, fingerprint: FINGERPRINT };
const FIELD = { version: 1, tag: 'input', role: 'textbox', name: 'Search' };
const BUTTON = { version: 1, tag: 'button', role: 'button', name: 'Send' };
const keyStep = (key = 'enter') => ({ tool: 'press_key', before: RECORDED, after: RECORDED, target: FIELD, args: { key, times: 1 } });
const clickStep = () => ({ tool: 'click', before: RECORDED, after: { ...RECORDED, path: '/sent' }, target: BUTTON, args: {} });
const ROUTINE = steps => ({ id: 'routine1-fixture', site: ORIGIN, name: 'routine1 fixture', archived: false, steps, parameters: [] });
const routines = idx.__routinesForTests();
let saved = ROUTINE([keyStep()]);
routines.store.get = async () => structuredClone(saved);
routines.store.recordRun = async () => {};

let state, log, nonceSeq = 0;
const note = e => log.push(e);
const target = id => ({ tabId: id, windowId: 7, chromePid: 42, cgWindow: 70, tabActive: true, minimized: false,
  bounds: { ...BOUNDS }, url: `${ORIGIN}/t${id}?${SECRET.url}`, title: `${SECRET.title} t${id}` });
/** The routine page script (src/page/routine.js) as the page would answer: the page identity, and the recorded target bound
 * to marker 5 (focused unless the page moved focus away). `state.routineHook(request, n)` may change one answer. */
function routineAnswer(request) {
  state.routineReads++;
  const hooked = state.routineHook?.(request, state.routineReads);
  if (hooked) return hooked;
  const base = { ok: true, page: { ...PAGE }, view: [] };
  if (request.mode === 'resolve') return { ...base, marker: 5, targetState: { focused: state.focused !== false } };
  return base;
}
function page(kind, vars, tab) {
  const t = target(tab == null ? 10 : Number(tab));
  if (kind === 'block') return { ok: true, blocked: null, target: t };
  if (kind === 'routine') return routineAnswer(vars.ROUTINE);
  if (kind === 'locate') return { bounds: t.bounds, view: { innerWidth: 1200, innerHeight: 800, outerWidth: 1200, outerHeight: 900 },
    aim: { x: 100, y: 112 }, rect: { x: 10, y: 100, width: 200, height: 24 }, visible: { x: 10, y: 100, width: 200, height: 24 },
    land: { x: 10, y: 100, width: 200, height: 24 }, hitOk: true, chain: [], tag: 'button', target: t };
  if (kind === 'ack') return { ok: true, armed: true, met: false, target: t };
  if (kind === 'native-select') return { ok: true, nativeSelect: false, hasFocus: true, target: t };
  if (kind === 'read') return { ok: true, target: t, text: `Readable ${SECRET.text}`, hint: '', count: 1, opaque: 0, visibility: 'visible', outline: [] };
  throw new Error(`unexpected page script ${kind}`);
}
function fakeBridge() {
  const fake = Object.fromEntries(idx.__bridgeKeysForTests().map(k => [k, async () => { throw new Error(`B.${k} reached in routine1 test`); }]));
  return Object.assign(fake, {
    pageDialog: async () => {
      note('dialog probe');
      const d = typeof state.dialog === 'function' ? state.dialog() : state.dialog;
      return d ?? { ok: true, known: true, open: false };
    },
    axMenuState: async () => ({ ok: true, known: true, menuOpen: false }),
    keepAwake: () => () => {},
    ensureScreenAwake: async () => ({ locked: false, displays: 1, woke: false }),
    axInput: async () => ({ ok: true, pid: 42, expectedWindow: 70, frontmost: true, windowMatches: true, nodeFound: true, documentToken: 'doc1',
      focusedDocumentToken: 'doc1', menuOpen: false, menuState: 'closed', nativeMenuOpen: false, nativePopup: false, blocker: null }),
    pageScript: async (kind, vars = {}) => `fakePage(${JSON.stringify(kind)}, ${JSON.stringify(vars)})`,
    evalInPage: async (src, tab) => {
      const kinds = [...src.matchAll(/fakePage\("([\w-]+)"/g)].map(m => m[1]);
      note(`eval ${kinds.join('+')}`);
      return JSON.parse(vm.runInNewContext(src, { fakePage: (k, v) => JSON.stringify(page(k, v, tab)) }));
    },
    pageContentRect: async () => ({ ok: false }),
    chromeInfo: async tab => target(tab == null ? 10 : Number(tab)),
    listTabs: async () => ({ ok: true, frontmost: 'Google Chrome', chromePid: 42, windows: [{ id: 7, index: 1, minimized: false, mode: 'normal',
      tabs: [10].map(id => ({ id, url: target(id).url, title: target(id).title, active: true })) }] }),
    openInputSession: async () => {
      note('open session');
      let held = false;
      return {
        request: async req => {
          note(`session ${req.op}`);
          if (req.op === 'hold') {
            if (state.holdReply) { const r = state.holdReply(req); if (r.ok === false) return r; held = true; return r; }
            held = true; return { ok: true, epoch: 1, pointer: { x: 10, y: 20 }, heldAt: Date.now() };
          }
          if (req.op === 'recordNativeScene') return { ok: true, epoch: 1, restoreToken: 'r'.repeat(64) };
          if (req.op === 'routed') return { ok: true, allToChrome: true, ms: 1 };
          if (req.op === 'veil') return { ok: true, held, takeover: { active: held } };
          if (['key', 'click', 'type', 'wheel', 'move'].includes(req.op)) {
            state.inputs.push(req.op);
            const hooked = await state.inputHook?.(req, state.inputs.length);
            if (hooked) return hooked;
          }
          return { ok: true, epoch: 1, operationId: req.operationId, stages: [], inputDelivery: req.op === 'nativeChrome' ? 'sent' : undefined,
            inputMonitor: true, takeover: { active: held }, ...(req.op === 'warp' ? { verified: true, warped: req.to } : {}),
            ...(req.op === 'click' ? { landed: { x: 100, y: 112 } } : {}) };
        },
        close: async () => { note('session close'); held = false; return { ok: true, takeover: { active: false, swallowedKeys: 0, swallowedPointer: 0 } }; },
      };
    },
    snapshotScene: async () => ({ appPid: 99, chromeWindow: 7, chromeTab: 10 }),
    restoreScene: async (_scene, options) => { await options.native({ kind: 'restoreScene' }, { policy: 'restore' }); return { ok: true, appFrontmost: true }; },
    activateChrome: async (id, hint, opts) => {
      note(`native activate ${id}`);
      await opts.native({ kind: 'activate', tabId: id, windowId: hint?.windowId ?? 7 });
      return { ok: true, targetOnTop: true, ...target(id), frontmostPid: 42, keyWindowIsTarget: true, focusDriver: 'legacy',
        geometry: { mode: 'fit-current', beforeBounds: { ...BOUNDS }, displayId: 1, branch: 'usable', changed: false, possiblyChanged: false } };
    },
    selectTab: async (id, o) => { await o.native({ kind: 'selectTab', tabId: id, windowId: o.windowId }); return { ok: true, ...target(id), changed: false }; },
    openNavigationObserver: async () => ({ startedAt: Date.now(), untouched: async () => true, close: async () => {} }),
    capturePageContent: async () => { throw new Error('capture reached in routine1 test'); },
    cgevent: async args => {
      if (args[0] === 'displays') return { ok: true, displays: [], locked: false, displaysAsleep: false };
      if (args[0] === 'mousepos') return { x: 10, y: 20 };
      if (args[0] === 'windowsat') return { windows: [] };
      if (args[0] !== 'idle') throw new Error(`B.cgevent ${args[0]} reached in routine1 test`);
      return state.idle ? state.idle() : { ok: true, idle: 100, keyIdle: 100, held: [], clickIdle: 100 };
    },
  });
}
async function world(o = {}) {
  for (const t = Date.now(); idx.__taskHoldForTests() && Date.now() - t < 3000;) await sleep(20);
  assert.equal(idx.__taskHoldForTests(), null, 'a job hold leaked from the previous case');
  assert.equal(routines.runner.busy(), null, 'a routine run leaked from the previous case');
  idx.__resetPanelTaskForTests(); idx.__resetLedgerForTests(); idx.__resetNativeTargetsForTests(); idx.__resetShotsForTests();
  idx.__setCallBudgetForTests(100_000);
  idx.__setRetryForTests({ maxMs: 20_000, pauseMs: 50 });
  S.writeSettings({ inputMode: 'auto', inputSpeed: 1 });
  state = { inputs: [], routineReads: 0, focused: true, ...o };
  log = [];
  idx.__setBridgeForTests(fakeBridge());
  await rm(TAB_DIR, { recursive: true, force: true });
  await rm(LOCK, { recursive: true, force: true });
  await T.registerTab(10, target(10).url, { windowId: 7, agentName: 'routine1-test' });
  await rm(ACTIVITY, { force: true });
}
class WatchdogTimeout extends Error {}
const WATCHDOG_MS = Number(process.env.ROUTINE1_WATCHDOG_MS) > 0 ? Number(process.env.ROUTINE1_WATCHDOG_MS) : null;
async function within(promise, ms, label) {
  const limit = WATCHDOG_MS ?? ms, TIMED_OUT = Symbol('timed_out');
  let timer;
  const r = await Promise.race([promise, new Promise(res => { timer = setTimeout(res, limit, TIMED_OUT); })]);
  clearTimeout(timer);
  if (r === TIMED_OUT) throw new WatchdogTimeout(`${label}: still running after ${limit} ms (watchdog)`);
  return r;
}
const ROWS = async () => (await readFile(ACTIVITY, 'utf8').catch(() => '')).split('\n').filter(Boolean).map(l => JSON.parse(l));
/** One production routine run from the GUI's entry point (ROUTINES.query, as gui-ipc 'routine' calls it): the result, any
 * `routines` activity row (none since CATALOG1), what reached the fake bridge. */
async function routine(steps, args = {}, limit = 30_000) {
  saved = ROUTINE(steps);
  const mark = log.length, nonce = `routine1-${++nonceSeq}`;
  let result = null, error = null;
  try { result = await within(routines.query({ action: 'run', id: saved.id, tab: 10, params: {}, nonce, ...args }), limit, `routines run ${steps.map(s => s.tool)}`); }
  catch (e) { if (e instanceof WatchdogTimeout) throw e; error = e?.code ?? 'error'; }
  const rows = await ROWS();
  return { raw: result, isError: !!error, result, text: JSON.stringify(result ?? { error }),
    row: rows.filter(x => x.tool === 'routines').at(-1) ?? null, rows, nonce, calls: log.slice(mark) };
}
const said = r => `${r.result?.status}/${r.result?.code ?? '-'} completed ${r.result?.completed}; delivery ${r.result?.delivery}; ` +
  `steps ${JSON.stringify(r.result?.steps)}; row ${JSON.stringify(r.row && { routineDelivery: r.row.routineDelivery, routineSteps: r.row.routineSteps })}; inputs [${state.inputs}]`;
/** The result, its MCP text, the row and the carry never hold planted page text or a URL. */
function clean(r, label) {
  const all = r.text + JSON.stringify(r.result) + JSON.stringify(r.rows);
  for (const s of Object.values(SECRET)) assert.equal(all.includes(s), false, `${label}: "${s}" in the result or a row`);
}
/** CATALOG1: the run's facts are in its result only; the GUI entry writes no `routines` activity row (the MCP tool, whose
 * call carried them on its row, is gone). */
function noRoutinesRow(r, label) {
  assert.equal(r.row, null, `${label}: a routines row ${JSON.stringify(r.row)}`);
  assert.ok(Array.isArray(r.result?.steps) && ['sent', 'not_sent', 'unknown'].includes(r.result.delivery), `${label}: no step facts in the result`);
}

const cases = [];
const add = (kind, name, label, fn) => cases.push({ kind, name, label, fn });
const evidence = [];

/* ------------------------------------------------------------ production: the act adapter through callTool */

add('new', 'sent-then-refused', 'step 1 (press_key) sends its key; then the field loses focus, so step 2 is refused before it acts: the result says delivery sent with step 1 sent and confirmed; the row carries the same facts', async () => {
  await world({ inputHook: (_req, n) => { if (n === 1) state.focused = false; } });
  const r = await routine([keyStep(), keyStep()]);
  evidence.push(`sent-then-refused: ${said(r)}; MCP text ${r.text.length} chars`);
  assert.equal(r.result?.status, 'blocked', r.text);
  assert.equal(r.result.code, 'target_changed');
  assert.equal(r.result.completed, 1);
  assert.deepEqual(state.inputs, ['key'], 'step 2 sent input');
  assert.equal(r.result.delivery, 'sent', said(r));
  assert.deepEqual(r.result.steps.map(s => [s.step, s.tool, s.ok, s.inputDelivery]), [[1, 'press_key', true, 'sent']], said(r));
  noRoutinesRow(r, 'sent-then-refused');
  clean(r, 'sent-then-refused');
});

/** A page dialog as the bridge reports it (D's native binding: identity.tabId). */
const DIALOG = tabId => ({ ok: true, known: true, open: true, surface: 'js_dialog', attached: true, title: SECRET.title, texts: [SECRET.text],
  buttons: ['OK'], hasField: false, complete: true, origin: null,
  identity: { version: 1, tabId, windowId: 7, chromePid: 42, cgWindow: 70, dialogCgWindow: 90, token: 'd'.repeat(64) },
  inputDelivery: 'not_sent', stage: 'dialog_inspect' });
const unfocused = { ok: true, page: { ...PAGE }, view: [], marker: 5, targetState: { focused: false } };
/** After `afterKeys` keys, the `nth` focused bind of the field (the act adapter's own bind, then its call's guard) reads unfocused. */
const loseFocusAt = (nth, afterKeys = 1) => {
  let seen = 0;
  return request => {
    if (state.inputs.length < afterKeys || request.mode !== 'resolve' || request.focused !== true) return null;
    return ++seen === nth ? unfocused : null;
  };
};

add('new', 'refused-in-call', 'step 1 sends its key; step 2\'s own call is refused before its input (its guard finds the field unfocused): delivery sent, step 1 sent, step 2 refused and never not_sent-for-the-run; one key in all', async () => {
  await world({ routineHook: loseFocusAt(2) });
  const r = await routine([keyStep(), keyStep()]);
  evidence.push(`refused-in-call: ${said(r)}`);
  assert.equal(r.result?.status, 'blocked', r.text);
  assert.equal(r.result.code, 'target_changed');
  assert.deepEqual(state.inputs, ['key'], 'step 2 sent input');
  assert.equal(r.result.delivery, 'sent', said(r));
  assert.deepEqual(r.result.steps.map(s => [s.step, s.ok, s.inputDelivery]).slice(0, 1), [[1, true, 'sent']], said(r));
  assert.equal(r.result.steps.length, 2, said(r));
  assert.deepEqual([r.result.steps[1].step, r.result.steps[1].ok, r.result.steps[1].code], [2, false, 'target_changed'], said(r));
  assert.notEqual(r.result.steps[1].inputDelivery, 'sent', said(r));
  noRoutinesRow(r, 'refused-in-call');
  clean(r, 'refused-in-call');
});

add('new', 'click-dialog', 'one click step: the click is delivered and a page dialog opens, so the step is refused: completed 0, yet delivery sent and the step says sent with page_dialog (before: nothing in the result said a click went out)', async () => {
  await world({ dialog: () => state.inputs.includes('click') ? DIALOG(10) : null });
  const r = await routine([clickStep()]);
  evidence.push(`click-dialog: ${said(r)}`);
  assert.equal(r.result?.status, 'blocked', r.text);
  assert.equal(r.result.code, 'page_dialog');
  assert.equal(r.result.completed, 0);
  assert.deepEqual(state.inputs.filter(x => x === 'click'), ['click']);
  assert.equal(r.result.delivery, 'sent', said(r));
  assert.deepEqual(r.result.steps, [{ step: 1, tool: 'click', ok: false, inputDelivery: 'sent', code: 'page_dialog' }], said(r));
  noRoutinesRow(r, 'click-dialog');
  clean(r, 'click-dialog');
});

add('new', 'unknown', 'a key request that never answers (the helper went away): the step reads unknown, never not_sent; the run reads unknown when nothing else was sent, and sent when step 1 had sent', async () => {
  const lost = () => { throw Object.assign(new Error('fixture: the helper exited'), { code: 'session_closed' }); };
  await world({ inputHook: (_req, n) => n === 1 ? lost() : null });
  const a = await routine([keyStep(), keyStep()]);
  evidence.push(`unknown (step 1): ${said(a)}`);
  assert.equal(a.result?.status, 'blocked', a.text);
  assert.equal(a.result.completed, 0);
  assert.equal(a.result.delivery, 'unknown', said(a));
  assert.deepEqual(a.result.steps.map(s => [s.step, s.ok, s.inputDelivery]), [[1, false, 'unknown']], said(a));
  noRoutinesRow(a, 'unknown step 1');
  await world({ inputHook: (_req, n) => n === 2 ? lost() : null });
  const b = await routine([keyStep(), keyStep()]);
  evidence.push(`unknown (step 2): ${said(b)}`);
  assert.equal(b.result.delivery, 'sent', said(b));
  assert.deepEqual(b.result.steps.map(s => [s.step, s.ok, s.inputDelivery]), [[1, true, 'sent'], [2, false, 'unknown']], said(b));
  noRoutinesRow(b, 'unknown step 2');
});

add('new', 'cancelled', 'the agent stops the routine (routines stop) during step 2 before its key, and in another run right after step 1\'s key went out: status cancelled, delivery sent, the sent step listed (completed 0 in the second)', async () => {
  const stop = async nonce => { const s = await routines.query({ action: 'stop', nonce }); note(`stop ${s?.status}`); };
  let nonce = `routine1-${nonceSeq + 1}`;
  await world({ routineHook: req => { if (state.inputs.length === 1 && req.mode === 'resolve' && req.focused === true && !state.stopped) { state.stopped = stop(nonce); } return null; } });
  const a = await routine([keyStep(), keyStep()]);
  await state.stopped;
  evidence.push(`cancelled (during step 2): ${said(a)}`);
  assert.equal(a.result?.status, 'cancelled', a.text);
  assert.deepEqual(state.inputs, ['key']);
  assert.equal(a.result.delivery, 'sent', said(a));
  assert.deepEqual(a.result.steps[0], { step: 1, tool: 'press_key', ok: true, inputDelivery: 'sent' }, said(a));
  assert.ok(a.result.steps.every(s => s.step < 2 || s.inputDelivery !== 'sent'), said(a));
  noRoutinesRow(a, 'cancelled during step 2');
  nonce = `routine1-${nonceSeq + 1}`;
  await world({ inputHook: async (_req, n) => { if (n === 1) await stop(nonce); return null; } });
  const b = await routine([keyStep(), keyStep()]);
  evidence.push(`cancelled (after step 1's key): ${said(b)}`);
  assert.equal(b.result?.status, 'cancelled', b.text);
  assert.equal(b.result.completed, 0);
  assert.equal(b.result.delivery, 'sent', said(b));
  assert.deepEqual(b.result.steps.map(s => [s.step, s.inputDelivery]), [[1, 'sent']], said(b));
  noRoutinesRow(b, 'cancelled after step 1');
});

/** One routines request by nonce (status, stop, start recovery) through the GUI's entry point (CATALOG1: no MCP tool). */
const routinesCall = async (args, label) => {
  try { return await within(routines.query(args), 20_000, label); }
  catch (e) { if (e instanceof WatchdogTimeout) throw e; return { code: e?.code ?? 'error' }; }
};

add('new', 'in-flight', 'r1 A1: status and stop while a step\'s key request is still answering (the key already went out, the action not settled): delivery unknown, never not_sent; at step 2 the settled step 1 keeps it sent; the runner alone (an action awaiting) reads the same', async () => {
  const seen = [];
  let nonce = `routine1-${nonceSeq + 1}`;
  await world({ inputHook: async (_req, n) => { seen.push([n, await routinesCall({ action: 'status', nonce }, `status during key ${n}`)]); return null; } });
  const a = await routine([keyStep(), keyStep()]);
  evidence.push(`in-flight (status): ${seen.map(([n, v]) => `key ${n}: ${v?.status} delivery ${v?.delivery} steps ${v?.steps?.length}`).join('; ')}; final ${said(a)}`);
  assert.equal(a.result?.status, 'completed', a.text);
  assert.deepEqual(seen.map(([n, v]) => [n, v?.status, v?.step, v?.delivery, v?.steps?.length]), [[1, 'running', 1, 'unknown', 0], [2, 'running', 2, 'sent', 1]]);
  nonce = `routine1-${nonceSeq + 1}`;
  let stopped = null;
  await world({ inputHook: async (_req, n) => { if (n === 1) stopped = await routinesCall({ action: 'stop', nonce }, 'stop during key 1'); return null; } });
  const b = await routine([keyStep(), keyStep()]);
  evidence.push(`in-flight (stop): stop answered ${stopped?.status} delivery ${stopped?.delivery}; final ${said(b)}`);
  assert.deepEqual([stopped?.status, stopped?.delivery], ['running', 'unknown'], JSON.stringify(stopped));
  assert.deepEqual([b.result?.status, b.result?.delivery], ['cancelled', 'sent'], said(b));
  let settle = null;
  const reached = async () => { for (let i = 0; i < 2000 && !settle; i++) await sleep(1); assert.ok(settle, 'the action was never reached'); };
  const two = harness([step0(), step0('click', 1)], async (_h, n) => n === 1 ? { ok: true, step: { inputDelivery: 'sent' } }
    : new Promise(resolve => { settle = resolve; }));
  const running = two.runner.run(two.request());
  await reached();
  assert.equal(two.runner.status({ nonce: 'nonce-a' }).delivery, 'sent', 'the settled step 1 lost its sent');
  settle({ ok: false, code: 'focus_unconfirmed', step: { inputDelivery: 'not_sent' } });
  await running;
  settle = null;
  const one = harness([step0()], async () => new Promise(resolve => { settle = resolve; }));
  const lone = one.runner.run(one.request());
  await reached();
  assert.equal(one.runner.status({ nonce: 'nonce-a' }).delivery, 'unknown', 'an unsettled action read not_sent');
  assert.equal(one.runner.cancel({ nonce: 'nonce-a' }).delivery, 'unknown');
  settle({ ok: true, step: { inputDelivery: 'sent' } });
  const end = await lone;
  assert.deepEqual([end.status, end.delivery], ['cancelled', 'sent']);
});

add('new', 'nonce-recovery', 'r1 A2: the same start asked again with the same nonce after its run sent input and was refused returns the run as it is now (blocked, delivery sent, the step), not the receipt cached at start; the call\'s row carries the same facts', async () => {
  await world({ inputHook: (_req, n) => { if (n === 1) state.focused = false; } });
  const r = await routine([keyStep(), keyStep()]);
  assert.equal(r.result?.delivery, 'sent', said(r));
  const again = await routinesCall({ action: 'start', id: saved.id, tab: 10, params: {}, nonce: r.nonce }, 'same-nonce start');
  const row = (await ROWS()).filter(x => x.tool === 'routines').at(-1);
  evidence.push(`nonce-recovery: start again → ${again?.status}/${again?.code} delivery ${again?.delivery} steps ${JSON.stringify(again?.steps)}; row ${row?.routineDelivery}`);
  assert.deepEqual(again, r.result);
  assert.deepEqual(state.inputs, ['key'], 'the recovery acted again');
  assert.equal(row, undefined, 'CATALOG1: no routines row');
  const h = harness([step0()], async () => ({ ok: true, step: { inputDelivery: 'sent' } }));
  const done = await h.runner.run(h.request());
  assert.deepEqual(await h.runner.start(h.request()), done);
  assert.equal(h.acted, 1);
});

add('new', 'bind-stage', 'r1 A3: the press_key bind\'s dialog probe fails (dialog_probe_unknown, stage dialog_inspect): the step keeps its stage with code and not_sent in the result, the row and the carry', async () => {
  const unknownDialog = () => Object.assign(new bridge.BridgeError('dialog_probe_unknown', '❌ fixture: dialog state unknown'),
    { stage: 'dialog_inspect', inputDelivery: 'not_sent' });
  await world({ dialog: () => { if (state.probeFails) throw unknownDialog(); return null; },
    routineHook: req => { if (req.mode === 'resolve' && req.focused !== true) state.probeFails = true; return null; } });
  const r = await routine([keyStep()]);
  evidence.push(`bind-stage: ${said(r)}`);
  assert.equal(r.result?.code, 'dialog_probe_unknown', r.text);
  assert.deepEqual(state.inputs, []);
  assert.deepEqual(r.result.steps, [{ step: 1, tool: 'press_key', ok: false, inputDelivery: 'not_sent', code: 'dialog_probe_unknown', stage: 'dialog_inspect' }], said(r));
  noRoutinesRow(r, 'bind-stage');
  const fresh = harness([step0()], async () => { throw new Error('acted'); });
  fresh.runner.importCarry(JSON.parse(JSON.stringify(idx.handoverCarry().routines)));
  assert.equal(fresh.runner.status({ nonce: r.nonce }).steps[0].stage, 'dialog_inspect', 'the carry lost the stage');
});

/** Two stale keys (A, S) read held with no key activity for 31 s (STUCK1's silent rule) until the hold's key-ups clear `clears`. */
const staleKeys = clears => ({
  idle: () => state.cleared ? { ok: true, idle: 100, keyIdle: 100, held: [], heldCodes: [], clickIdle: 100 }
    : { ok: true, idle: 31, keyIdle: 31, keyAt: Date.now() - 31_000, clickIdle: 100, held: ['A', 'S'], heldCodes: [0, 1] },
  holdReply: req => {
    if (!req.clearStuck) return { ok: true, epoch: 1, pointer: { x: 10, y: 20 }, heldAt: Date.now() };
    const report = req.clearStuck.keys.map(key => ({ key, posted: true, held: !clears.includes(key) }));
    state.holds = (state.holds ?? 0) + 1;
    if (report.some(k => k.held)) return { ok: false, error: 'input_stuck', message: 'held: S', stuckKeys: report };
    state.cleared = true;
    return { ok: true, epoch: 1, pointer: { x: 10, y: 20 }, heldAt: Date.now(), stuckKeys: report, stuckKeyClear: 'cleared' };
  },
});

add('new', 'stale-key-partial', 'step 1\'s hold releases the stale keys A and S once; only A then reads up: step 1 is refused (input_stuck) with stuckKeyCleared A and stuckKeyReleased A+S on the result and the row; its requested key was not sent', async () => {
  await world(staleKeys([0]));
  const r = await routine([keyStep(), keyStep()]);
  evidence.push(`stale-key-partial: ${said(r)}`);
  assert.equal(r.result?.status, 'blocked', r.text);
  assert.equal(r.result.code, 'input_stuck');
  assert.deepEqual(state.inputs, []);
  const s1 = r.result.steps[0];
  assert.deepEqual([s1.step, s1.ok, s1.code, s1.stuckKeyCleared, s1.stuckKeyReleased], [1, false, 'input_stuck', 'A', 'A+S'], said(r));
  assert.equal(r.result.steps.length, 1);
  noRoutinesRow(r, 'stale-key-partial');
  clean(r, 'stale-key-partial');
});

add('new', 'stale-key-cleared', 'step 1\'s hold releases the stale keys A and S and both clear: step 1 proceeds and records stuckKeyCleared and stuckKeyReleased A+S; step 2 under the kept hold sends without another release', async () => {
  await world({ ...staleKeys([0, 1]) });
  const r = await routine([keyStep(), keyStep()]);
  evidence.push(`stale-key-cleared: ${said(r)}`);
  assert.equal(r.result?.status, 'completed', r.text);
  assert.equal(state.holds, 1);
  assert.deepEqual(state.inputs, ['key', 'key']);
  assert.equal(r.result.delivery, 'sent');
  assert.deepEqual([r.result.steps[0].stuckKeyCleared, r.result.steps[0].stuckKeyReleased], ['A+S', 'A+S'], said(r));
  assert.equal('stuckKeyCleared' in r.result.steps[1], false, said(r));
  noRoutinesRow(r, 'stale-key-cleared');
});

add('new', 'hover-sent', 'a hover step\'s pointer move is its requested input: the step reads sent (ok), the run sent; the move went out once', async () => {
  await world({});
  const r = await routine([{ tool: 'hover', before: RECORDED, after: RECORDED, target: BUTTON, args: {} }]);
  evidence.push(`hover-sent: ${said(r)}`);
  assert.equal(r.result?.status, 'completed', r.text);
  assert.deepEqual(state.inputs, ['move']);
  assert.deepEqual(r.result.steps.map(s => [s.step, s.tool, s.ok, s.inputDelivery]), [[1, 'hover', true, 'sent']], said(r));
  assert.equal(r.result.delivery, 'sent');
  noRoutinesRow(r, 'hover-sent');
});

/** A Chrome surface of its own above the window (not a page dialog): PERM1 r1 A4's chrome_popup_unknown before any input. */
const BROWSER_POPUP = { ok: true, known: true, open: true, surface: 'browser', attached: true, title: SECRET.title, texts: [SECRET.text],
  buttons: [], hasField: false, complete: true, identity: { version: 1, tabId: 10, windowId: 7, chromePid: 42, cgWindow: 70, dialogCgWindow: 91, token: 'e'.repeat(64) } };

add('new', 'popup-facts', 'step 1 sends its key; a Chrome popup of its own appears before step 2\'s input: step 2 is refused not_sent with the popup facts (unknown / none / not_sent / remains); the run still reads sent', async () => {
  await world({ dialog: () => state.popup ? BROWSER_POPUP : null,
    routineHook: req => { if (state.inputs.length === 1 && req.mode === 'resolve' && req.focused === true) state.popup = true; return null; } });
  const r = await routine([keyStep(), keyStep()]);
  evidence.push(`popup-facts: ${said(r)}`);
  assert.equal(r.result?.status, 'blocked', r.text);
  assert.equal(r.result.code, 'chrome_popup_unknown');
  assert.deepEqual(state.inputs, ['key']);
  assert.equal(r.result.delivery, 'sent', said(r));
  const s2 = r.result.steps[1];
  assert.deepEqual([s2.step, s2.ok, s2.inputDelivery, s2.code, s2.popupKind, s2.popupAction, s2.popupDelivery, s2.popupResult],
    [2, false, 'not_sent', 'chrome_popup_unknown', 'unknown', 'none', 'not_sent', 'remains'], said(r));
  noRoutinesRow(r, 'popup-facts');
  clean(r, 'popup-facts');
});

add('new', 'focus-facts', 'step 1 sends its key; at step 2 another app is in front after the activation: step 2 is refused not_sent with focusReason other_app_front and the AX key-window fact; the run reads sent', async () => {
  await world({});
  const fake = fakeBridge(), activate = fake.activateChrome;
  fake.activateChrome = async (...a) => ({ ...await activate(...a), ...(state.inputs.length ? { frontmostPid: 555, frontmost: 'Terminal', keyWindowIsTarget: false } : {}) });
  idx.__setBridgeForTests(fake);
  const r = await routine([keyStep(), keyStep()]);
  evidence.push(`focus-facts: ${said(r)}`);
  assert.equal(r.result?.status, 'blocked', r.text);
  assert.deepEqual(state.inputs, ['key']);
  assert.equal(r.result.delivery, 'sent', said(r));
  const s2 = r.result.steps[1];
  assert.deepEqual([s2?.step, s2?.ok, s2?.inputDelivery, s2?.focusReason, s2?.keyWindowIsTarget], [2, false, 'not_sent', 'other_app_front', false], said(r));
  noRoutinesRow(r, 'focus-facts');
  clean(r, 'focus-facts');
});

add('new', 'select-fail-reason', 'a select_option step refused as select_failed carries its finite selectFailReason; the runtime option value is in no result or row', async () => {
  await world({});
  const fake = fakeBridge(), evalInPage = fake.evalInPage;
  fake.evalInPage = async (src, tab) => {
    if (/fakePage\("select"/.test(src)) throw Object.assign(new bridge.BridgeError('select_failed', '❌ fixture select error'), { selectFailReason: 'typeahead_unsupported' });
    return evalInPage(src, tab);
  };
  idx.__setBridgeForTests(fake);
  const step = { tool: 'select_option', before: RECORDED, after: RECORDED, target: { version: 1, tag: 'select', role: 'combobox', name: 'Region' },
    args: { valueParam: 'option_1' } };
  saved = { ...ROUTINE([step]), parameters: [{ name: 'option_1', label: 'Region' }] };
  const result = await within(routines.query({ action: 'run', id: saved.id, tab: 10,
    params: { option_1: SECRET.value }, nonce: `routine1-${++nonceSeq}` }), 30_000, 'select routine');
  const rows = await ROWS();
  const out = { result, text: JSON.stringify(result), rows, row: rows.filter(x => x.tool === 'routines').at(-1) ?? null };
  evidence.push(`select-fail-reason: ${said(out)}`);
  assert.equal(out.result?.code, 'select_failed', out.text);
  assert.deepEqual([out.result.steps[0].code, out.result.steps[0].selectFailReason], ['select_failed', 'typeahead_unsupported'], said(out));
  noRoutinesRow(out, 'select-fail-reason');
  clean(out, 'select-fail-reason');
});

add('new', 'not-sent', 'nothing acted: a run stopped at its first step\'s page check says delivery not_sent with no steps; a press_key whose own bind finds a challenge page says that step not_sent (site_blocked)', async () => {
  await world({ routineHook: (req, n) => n >= 2 && req.mode === 'state' ? { ok: true, page: { ...PAGE, path: '/elsewhere' }, view: [] } : null });
  const a = await routine([keyStep()]);
  evidence.push(`not-sent (page changed): ${said(a)}`);
  assert.equal(a.result?.code, 'page_changed', a.text);
  assert.deepEqual([a.result.delivery, a.result.steps], ['not_sent', []], said(a));
  assert.equal(a.row, null, 'CATALOG1: no routines row');
  await world({});
  const fake = fakeBridge(), evalInPage = fake.evalInPage;
  fake.evalInPage = async (src, tab) => {
    if (/fakePage\("routine"/.test(src) && src.includes('"focused":true')) { note('challenge'); return { ok: true, gateOnly: true, gate: { blocked: { kind: 'challenge' } }, target: target(10) }; }
    return evalInPage(src, tab);
  };
  idx.__setBridgeForTests(fake);
  const b = await routine([keyStep()]);
  evidence.push(`not-sent (challenge at the bind): ${said(b)}`);
  assert.equal(b.result?.code, 'site_blocked', b.text);
  assert.deepEqual(state.inputs, []);
  assert.deepEqual(b.result.steps, [{ step: 1, tool: 'press_key', ok: false, inputDelivery: 'not_sent', code: 'site_blocked' }], said(b));
  assert.equal(b.result.delivery, 'not_sent');
  noRoutinesRow(b, 'not-sent challenge');
});

add('guard', 'rows-only-finished', 'CATALOG1: a run started and queried from the GUI\'s entry point writes no routines row (start, status), its status returns the finished run\'s facts; an ordinary input row never gains routine fields', async () => {
  await world({});
  saved = ROUTINE([keyStep(), keyStep()]);
  const nonce = `routine1-${++nonceSeq}`;
  const started = await routines.query({ action: 'start', id: saved.id, tab: 10, params: {}, nonce });
  assert.equal(started?.status, 'running', JSON.stringify(started));
  for (const t = Date.now(); routines.runner.busy() && Date.now() - t < 20_000;) await sleep(20);
  const status = await routines.query({ action: 'status', nonce });
  const rows = (await ROWS()).filter(x => x.tool === 'routines');
  evidence.push(`rows-only-finished: routines rows ${rows.length}; status ${status.status} delivery ${status.delivery}`);
  assert.equal(rows.length, 0);
  assert.equal(status.status, 'completed');
  assert.equal(status.delivery, 'sent');
  assert.equal(status.steps.length, 2);
  await world({});
  await idx.callTool({ params: { name: 'press_key', arguments: { tab: 10, key: 'enter' } } }, {});
  const plain = (await ROWS()).at(-1);
  assert.equal(plain.tool, 'press_key');
  assert.equal('routineDelivery' in plain || 'routineSteps' in plain, false, JSON.stringify(plain));
});

/* ------------------------------------------------------------ the result schema: the real runner, a fake adapter */

const step0 = (tool = 'click', n = 0) => ({ tool, before: { origin: ORIGIN, path: '/form', fingerprint: String(n).padStart(64, '0') },
  after: { origin: ORIGIN, path: '/form', fingerprint: String(n + 1).padStart(64, '0') }, target: BUTTON, args: {} });
function harness(steps, act) {
  const h = { page: steps[0].before, acted: 0 };
  const r = { id: 'routine-a', site: ORIGIN, name: 'fixture', archived: false, steps, parameters: [] };
  h.runner = createRoutineRunner({ store: { get: async () => structuredClone(r), recordRun: async () => {} }, wait: async () => {}, adapter: {
    inspect: async () => ({ page: structuredClone(h.page) }),
    resolve: async () => ({ ok: true, marker: 1, targetState: {} }),
    begin: async () => {}, finish: async () => {},
    act: async (tool, args, context) => { const out = await act(h, ++h.acted, context); if (out?.ok) h.page = steps[h.acted - 1].after; return out; },
  } });
  h.request = (nonce = 'nonce-a') => ({ id: r.id, tab: 17, nonce, params: {} });
  return h;
}
const hostile = () => {
  const facts = { inputDelivery: 'sent', code: `secret ${SECRET.text}`, stage: SECRET.url, focusReason: 'other_app_front', popupKind: SECRET.title,
    popupAction: 'allow', popupDelivery: 'sent', popupResult: 'cleared', stuckKeyCleared: `A ${SECRET.value}`, stuckKeyReleased: 'A',
    probeChars: 9, probeResult: 'landed', url: `${ORIGIN}/${SECRET.url}`, title: SECRET.title, text: SECRET.text, step: 40, tool: 'answer_dialog',
    ok: true, focusDriver: 'legacy', takeoverWhy: 'url_changed', selectFailReason: 'other' };
  Object.defineProperty(facts, 'focusFallback', { enumerable: true, get() { throw new Error(SECRET.text); } });
  return facts;
};

add('new', 'runner-schema', 'the runner\'s result: `delivery` and `steps` from each acted step\'s reported facts (sent, then a refusal not_sent), in every view (run, status, stop); an adapter that reports nothing or throws reads unknown, never not_sent', async () => {
  const h = harness([step0('click', 0), step0('click', 1), step0('click', 2)], async (_h, n) => n === 1 ? { ok: true, step: { inputDelivery: 'sent' } }
    : { ok: false, code: 'focus_unconfirmed', step: { inputDelivery: 'not_sent', code: 'focus_unconfirmed', stage: 'activate_verify', focusReason: 'covered' } });
  const r = await h.runner.run(h.request());
  evidence.push(`runner-schema: ${JSON.stringify({ status: r.status, completed: r.completed, delivery: r.delivery, steps: r.steps })}`);
  assert.equal(r.status, 'blocked');
  assert.equal(r.completed, 1);
  assert.equal(r.delivery, 'sent');
  assert.deepEqual(r.steps, [{ step: 1, tool: 'click', ok: true, inputDelivery: 'sent' },
    { step: 2, tool: 'click', ok: false, inputDelivery: 'not_sent', code: 'focus_unconfirmed', stage: 'activate_verify', focusReason: 'covered' }]);
  assert.deepEqual(Object.keys(r).sort(), ['code', 'completed', 'delivery', 'message', 'nonce', 'routineId', 'runId', 'status', 'step', 'steps', 'tab', 'total']);
  assert.deepEqual(h.runner.status({ nonce: 'nonce-a' }), r);
  assert.deepEqual(h.runner.cancel({ nonce: 'nonce-a' }), r);
  const silent = harness([step0()], async () => ({ ok: false, code: 'delivery_unconfirmed' }));
  const s = await silent.runner.run(silent.request());
  assert.deepEqual([s.delivery, s.steps], ['unknown', [{ step: 1, tool: 'click', ok: false, inputDelivery: 'unknown' }]], JSON.stringify(s));
  const thrown = harness([step0()], async () => { throw Object.assign(new Error('private native detail'), { code: 'session_closed' }); });
  const t = await thrown.runner.run(thrown.request());
  assert.deepEqual([t.delivery, t.steps], ['unknown', [{ step: 1, tool: 'click', ok: false, inputDelivery: 'unknown' }]], JSON.stringify(t));
  const carried = harness([step0()], async () => { throw Object.assign(new Error('x'), { code: 'page_dialog', routineStep: { inputDelivery: 'not_sent', code: 'page_dialog' } }); });
  const c = await carried.runner.run(carried.request());
  assert.deepEqual(c.steps, [{ step: 1, tool: 'click', ok: false, inputDelivery: 'not_sent', code: 'page_dialog' }], JSON.stringify(c));
});

add('guard', 'hostile-facts', 'hostile step facts from an adapter: text in code/stage/popup/stuck fields, extra url/title/text keys, a throwing getter, a wrong step/tool/ok, an out-of-range count and an invalid delivery are dropped or read unknown; only finite words reach the result', async () => {
  const h = harness([step0(), step0('click', 1)], async (_h, n) => n === 1 ? { ok: false, code: 'focus_unconfirmed', step: hostile() }
    : { ok: true, step: { inputDelivery: 'maybe' } });
  const r = await h.runner.run(h.request());
  evidence.push(`hostile-facts: ${JSON.stringify(r.steps)}`);
  assert.deepEqual(r.steps, [{ step: 1, tool: 'click', ok: false, inputDelivery: 'sent', focusReason: 'other_app_front', popupAction: 'allow',
    popupDelivery: 'sent', popupResult: 'cleared', stuckKeyReleased: 'A', probeResult: 'landed', focusDriver: 'legacy' }]);
  assert.equal(JSON.stringify(r).includes('R1SECRET') || JSON.stringify(r).includes(SECRET.url), false);
  const second = harness([step0(), step0('click', 1)], async (_h, n) => n === 1 ? { ok: true, step: { inputDelivery: 'not_sent' } } : { ok: true, step: { inputDelivery: 'maybe' } });
  const s = await second.runner.run(second.request());
  assert.deepEqual(s.steps.map(x => x.inputDelivery), ['not_sent', 'unknown']);
  assert.equal(s.delivery, 'unknown', 'an invalid delivery read as not_sent');
});

add('new', 'type-fail-reason', 'integration (DIAG1 + ROUTINE1): a type_text step refused as input_unconfirmed carries its finite typeFailReason in the projection (production routineStepOf), the validator and the run result; only with input_unconfirmed; out-of-set values dropped', async () => {
  const src = await readFile(new URL('../src/index.js', import.meta.url), 'utf8');
  const start = src.indexOf('function routineStepOf(');
  const body = src.slice(start, src.indexOf('\n}', start) + 2);
  const project = vm.runInNewContext(`(${body})`, {});
  const ctx = { failed: true, code: 'input_unconfirmed', inputDelivery: 'unknown', typeFailReason: 'text_mismatch' };
  assert.equal(project(ctx, false).typeFailReason, 'text_mismatch', 'routineStepOf drops typeFailReason');
  assert.equal(project({ ...ctx, code: 'select_failed' }, false).typeFailReason, undefined, 'typeFailReason projected for another code');
  const f = (o, fixed) => S.routineStepFacts(o, fixed);
  const fixed = { step: 1, tool: 'type_text', ok: false };
  assert.deepEqual(f({ inputDelivery: 'unknown', code: 'input_unconfirmed', typeFailReason: 'binding_changed' }, fixed),
    { step: 1, tool: 'type_text', ok: false, inputDelivery: 'unknown', code: 'input_unconfirmed', typeFailReason: 'binding_changed' });
  for (const bad of ['typed hello', 'other', SECRET.text, 3, null]) assert.equal('typeFailReason' in f({ code: 'input_unconfirmed', typeFailReason: bad }, fixed), false, JSON.stringify(bad));
  assert.equal('typeFailReason' in f({ code: 'focus_unconfirmed', typeFailReason: 'text_mismatch' }, fixed), false);
  // The runner passes the step's facts through unchanged by tool (a valid recorded click step keeps the fixture minimal).
  const h = harness([step0('click', 0)], async () => ({ ok: false, code: 'input_unconfirmed',
    step: { inputDelivery: 'unknown', code: 'input_unconfirmed', typeFailReason: 'readback_unavailable' } }));
  const r = await h.runner.run(h.request());
  evidence.push(`type-fail-reason: ${JSON.stringify(r.steps)}`);
  assert.deepEqual(r.steps, [{ step: 1, tool: 'click', ok: false, inputDelivery: 'unknown', code: 'input_unconfirmed', typeFailReason: 'readback_unavailable' }]);
});

add('guard', 'step-validator', 'settings.js routineStepFacts and the row: finite words only; takeoverWhy only with taken_over, selectFailReason only with select_failed, focusReason/code/stage only on a refused step; activityRecord drops invalid routineSteps entries, more than 50 steps, and an invalid routineDelivery', async () => {
  const f = (o, fixed) => S.routineStepFacts(o, fixed);
  assert.equal(f({}), null);
  assert.deepEqual(f({ step: 1, tool: 'click', ok: true }), { step: 1, tool: 'click', ok: true, inputDelivery: 'unknown' });
  for (const bad of [{ step: 0, tool: 'click', ok: true }, { step: 51, tool: 'click', ok: true }, { step: 1, tool: 'answer_dialog', ok: true },
    { step: 1, tool: 'click', ok: 'yes' }, { step: 1.5, tool: 'click', ok: true }, null, 'click']) assert.equal(f(bad), null, JSON.stringify(bad));
  assert.equal(f({ step: 3, tool: 'click', ok: true }, { maxStep: 2 }), null);
  const refused = f({ inputDelivery: 'not_sent', code: 'taken_over', stage: 'activate_verify', takeoverWhy: 'user_viewing', selectFailReason: 'other', focusReason: 'covered' }, { step: 2, tool: 'click', ok: false });
  assert.deepEqual(refused, { step: 2, tool: 'click', ok: false, inputDelivery: 'not_sent', code: 'taken_over', stage: 'activate_verify', focusReason: 'covered', takeoverWhy: 'user_viewing' });
  assert.deepEqual(f({ inputDelivery: 'not_sent', code: 'select_failed', selectFailReason: 'no_focus', takeoverWhy: 'user_viewing' }, { step: 1, tool: 'select_option', ok: false }),
    { step: 1, tool: 'select_option', ok: false, inputDelivery: 'not_sent', code: 'select_failed', selectFailReason: 'no_focus' });
  assert.deepEqual(f({ inputDelivery: 'sent', code: 'x', stage: 'y', focusReason: 'covered' }, { step: 1, tool: 'click', ok: true }),
    { step: 1, tool: 'click', ok: true, inputDelivery: 'sent' });
  for (const bad of ['Click Me', 'focus unconfirmed', SECRET.text, 'a'.repeat(65), 3, null]) {
    assert.equal('code' in f({ code: bad }, { step: 1, tool: 'click', ok: false }), false, JSON.stringify(bad));
  }
  for (const [k, v] of [['popupKind', 'dialog'], ['popupAction', 'press'], ['stuckKeyCleared', 'A+B+C+D+E'], ['stuckKeyReleased', 'Ä'],
    ['probeChars', 3], ['probeChars', -1], ['keyWindowIsTarget', 'false'], ['focusAppleActivate', false], ['focusChild', 'Hello'], ['focusDriver', 'other']]) {
    assert.equal(k in f({ [k]: v }, { step: 1, tool: 'click', ok: false }), false, `${k}=${JSON.stringify(v)}`);
  }
  const step = { step: 1, tool: 'press_key', ok: true, inputDelivery: 'sent' };
  const rec = o => S.activityRecord({ tool: 'routines', ok: true, ...o });
  assert.deepEqual(rec({ routineDelivery: 'sent', routineSteps: [step] }).routineSteps, [step]);
  assert.equal(rec({ routineDelivery: 'sent', routineSteps: [step] }).routineDelivery, 'sent');
  const mixed = rec({ routineSteps: [step, { ...step, step: 2, url: SECRET.url, code: SECRET.text, ok: false }, { step: 0 }, 'x'] });
  assert.deepEqual(mixed.routineSteps, [step, { step: 2, tool: 'press_key', ok: false, inputDelivery: 'sent' }]);
  assert.equal('routineSteps' in rec({ routineSteps: Array.from({ length: 51 }, (_, i) => ({ ...step, step: (i % 50) + 1 })) }), false);
  for (const bad of ['maybe', 'SENT', '', null, ['sent']]) assert.equal('routineDelivery' in rec({ routineDelivery: bad }), false, JSON.stringify(bad));
  assert.equal('routineSteps' in rec({ routineSteps: 'sent' }), false);
  assert.equal(JSON.stringify(mixed).includes('R1SECRET'), false);
});

add('new', 'carry-steps', 'a finished run\'s step facts and delivery survive the worker handover (index.js handoverCarry → JSON → a fresh runner) exactly; status there returns the same receipt and acts nothing', async () => {
  await world({ inputHook: (_req, n) => { if (n === 1) state.focused = false; } });
  const r = await routine([keyStep(), keyStep()]);
  assert.equal(r.result?.delivery, 'sent', said(r));
  const carry = JSON.parse(JSON.stringify(idx.handoverCarry().routines));
  const fresh = harness([step0()], async () => { throw new Error('a carried receipt was acted on'); });
  assert.ok(fresh.runner.importCarry(carry) >= 1);
  const view = fresh.runner.status({ nonce: r.nonce });
  evidence.push(`carry-steps: carried ${JSON.stringify({ status: view.status, delivery: view.delivery, steps: view.steps })}`);
  assert.deepEqual(view, r.result);
  assert.equal(fresh.acted, 0);
  const again = harness([step0()], async () => { throw new Error('acted'); });
  again.runner.importCarry(JSON.parse(JSON.stringify(fresh.runner.exportCarry())));
  assert.deepEqual(again.runner.status({ nonce: r.nonce }), r.result, 'a second handover keeps the facts');
});

add('guard', 'carry-tamper', 'a carried receipt with tampered step facts is rejected atomically: an extra key, a text code, an unvalidated entry, a delivery that disagrees with its steps, delivery without steps (or steps without delivery), unordered or out-of-range steps', async () => {
  const h = harness([step0(), step0('click', 1)], async (_h, n) => n === 1 ? { ok: true, step: { inputDelivery: 'sent' } }
    : { ok: false, code: 'focus_unconfirmed', step: { inputDelivery: 'not_sent', code: 'focus_unconfirmed' } });
  await h.runner.run(h.request());
  const valid = h.runner.exportCarry();
  const receipt = valid.entries[0].receipt;
  const bad = [
    { steps: [{ ...receipt.steps[0], url: SECRET.url }, receipt.steps[1]] },
    { steps: [receipt.steps[0], { ...receipt.steps[1], code: SECRET.text }] },
    { steps: [{ step: 1, tool: 'click', ok: true }, receipt.steps[1]] },
    { delivery: 'not_sent' }, { delivery: 'unknown' }, { delivery: 'maybe' },
    { steps: undefined }, { delivery: undefined },
    { steps: [receipt.steps[1], receipt.steps[0]] }, { steps: [receipt.steps[0], receipt.steps[0]] },
    { steps: [receipt.steps[0], { ...receipt.steps[1], step: 3 }] }, { steps: 'sent' },
  ].map(patch => { const r = { ...structuredClone(receipt), ...patch }; for (const k of Object.keys(patch)) if (patch[k] === undefined) delete r[k]; return r; });
  for (const [i, tampered] of bad.entries()) {
    const fresh = harness([step0()], async () => { throw new Error('acted'); });
    assert.throws(() => fresh.runner.importCarry({ version: 1, entries: [{ ...valid.entries[0], receipt: tampered }] }), { code: 'invalid_routine_carry' }, `tamper ${i}`);
    assert.throws(() => fresh.runner.status({ nonce: 'nonce-a' }), { code: 'run_not_found' }, `tamper ${i} partially imported`);
    assert.equal(fresh.runner.importCarry(valid), 1, `tamper ${i}: the valid carry no longer imports`);
  }
  evidence.push(`carry-tamper: ${bad.length} tampered receipts rejected atomically`);
});

add('guard', 'old-carry', 'a receipt carried from an older worker (no step facts) still imports, and its views never gain a delivery: not "not_sent", not anything', async () => {
  const h = harness([step0()], async () => ({ ok: true, step: { inputDelivery: 'sent' } }));
  await h.runner.run(h.request());
  const carry = structuredClone(h.runner.exportCarry());
  delete carry.entries[0].receipt.steps; delete carry.entries[0].receipt.delivery;
  const fresh = harness([step0()], async () => { throw new Error('acted'); });
  assert.equal(fresh.runner.importCarry(carry), 1);
  const view = fresh.runner.status({ nonce: 'nonce-a' });
  assert.equal(view.status, 'completed');
  assert.equal('delivery' in view || 'steps' in view, false, JSON.stringify(view));
  assert.equal('delivery' in fresh.runner.exportCarry().entries[0].receipt, false);
});

add('kept', 'existing-fields', 'a completed and a blocked run keep every existing field and value (status, completed, total, step, tab, message, code); the pending-start receipt keeps its delivery not_sent', async () => {
  const done = harness([step0(), step0('click', 1)], async () => ({ ok: true, step: { inputDelivery: 'sent' } }));
  const d = await done.runner.run(done.request());
  assert.deepEqual(Object.keys(d).filter(k => !['delivery', 'steps'].includes(k)).sort(), ['completed', 'message', 'nonce', 'routineId', 'runId', 'status', 'step', 'tab', 'total']);
  assert.deepEqual([d.status, d.completed, d.total, d.step, d.tab, d.message], ['completed', 2, 2, 2, 17, '流程已执行并核对，共 2 步。']);
  const blocked = harness([step0()], async () => ({ ok: false, code: 'delivery_unconfirmed', step: { inputDelivery: 'unknown' } }));
  const b = await blocked.runner.run(blocked.request());
  assert.deepEqual([b.status, b.code, b.completed, b.step, b.message], ['blocked', 'delivery_unconfirmed', 0, 1, '流程未能继续，请让 AI 检查当前页面；不会自动重试。']);
  const pending = createRoutineRunner({ store: { get: async () => { throw Object.assign(new Error('x'), { code: 'routine_not_found' }); } }, adapter: {} });
  await assert.rejects(pending.start({ id: 'x', tab: 1, nonce: 'n1', params: {} }), { code: 'routine_not_found' });
  assert.equal(pending.status({ nonce: 'n1' }).delivery, 'not_sent');
});

/* ------------------------------------------------------------ run */

/* ------------------------------------------------------------ run */

let passed = 0, failed = 0, timedOut = 0;
every: for (const kind of ['new', 'guard', 'kept']) {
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
idx.__resetPanelTaskForTests();
for (const line of evidence) console.log(`  evidence  ${line}`);
console.log(`\nroutine1 tests: ${passed} passed, ${failed} failed${timedOut ? `, ${timedOut} watchdog timeout (exit 124)` : ''}.`);
await rm(tmp, { recursive: true, force: true }).catch(() => {});
process.exit(timedOut ? 124 : failed ? 1 : 0);
