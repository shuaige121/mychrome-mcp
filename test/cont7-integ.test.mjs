#!/usr/bin/env node
/* CONT7-INTEG (problems-20261101, contracts-batch7.md "Integration state and CONT7-INTEG scope", r1 items 7, 8, 12;
 * CONT7-PANEL ruling r1 A1): no input path bypasses the continuation gate CONT7-CORE built.
 *   1. One resolved target: a call without tab resolves once (TAKE8's defaultTarget); the gate, the read proof and the
 *      input use that identity (tab, window, Chrome process).
 *   2. Every path consults the gate after its queue: close_tab and open_tab (the window tab it binds), the field
 *      hand-off's own setup, answer_dialog's named tab, routine runs (MCP and the GUI's entry point: the runner's admit
 *      hook, each step's input), task_plan's kept hold, page-event auto actions; goto stays ungated and never continues.
 *   3. Hot swap: the hand-offs are carried (a click already written is taken first); a worker with a client dialog open
 *      does not hand over.
 *   4. A hand-off (or a renewed generation) with no panel heartbeat starts `cbmenu --open-handoff <pid> <id>` through
 *      the injected launcher (a fake here: this file starts no process).
 * Production path: callTool / an MCP SDK client over an in-memory transport, a fake bridge (as test/cont7-core.test.mjs),
 * the panel's request written to the production request path; page-event auto through its unchanged production
 * functions in this realm (as test/page-event-auto.test.mjs) with the real continuation store.
 * Kinds: new (each FAILs with src/index.js + src/routine-runner.js at 4baafcf), kept (passes there too: pinned paths,
 * proven by fault-injection mutations in runs/CONT7-INTEG/mutate.py).
 * CONT7I_CASE=<name>[,…] runs those cases; CONT7I_WATCHDOG_MS shortens every watchdog (TIMEOUT, never FAIL, exit 124);
 * CONT7I_SELF_SIGNAL=1 ends this process by SIGKILL before any case (the runner's signal path, for rerun.sh). */
import './isolate-settings.mjs';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, readdir, rm } from 'node:fs/promises';
import { existsSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';

if (process.env.CONT7I_SELF_SIGNAL === '1') process.kill(process.pid, 'SIGKILL');
const BUDGET = 4000;   // CHROME_BRIDGE_CALL_BUDGET_MS (100 s in production); reserve 10 %
const tmp = await mkdtemp(path.join(os.tmpdir(), 'c7i-'));
const AGENT_STATE = path.join(tmp, 'agent-window.json');
Object.assign(process.env, {
  HOME: path.join(tmp, 'home'), CHROME_BRIDGE_TAB_DIR: path.join(tmp, 'tabs'), CHROME_BRIDGE_LOCK: path.join(tmp, 'lock', 'input.lock'),
  CHROME_BRIDGE_AGENT_STATE: AGENT_STATE, CHROME_BRIDGE_NOTIFY: '0', CHROME_BRIDGE_AGENT_NAME: 'cont7i-test',
  CHROME_BRIDGE_HABITS: 'off', CHROME_BRIDGE_MENUBAR: '0', CHROME_BRIDGE_LANG: 'zh', CHROME_BRIDGE_WARM: '0',
  CHROME_BRIDGE_CALL_BUDGET_MS: String(BUDGET),
});
for (const k of ['CHROME_BRIDGE_LAUNCHER_PID', 'CHROME_BRIDGE_WORKER', 'CHROME_BRIDGE_CLIENT_PID', 'CHROME_BRIDGE_RETRY_MAX_MS',
  'CHROME_BRIDGE_TAKEOVER', 'CGEVENT_DRYRUN', 'CGEVENT_BIN', 'CHROME_BRIDGE_TIMING_DETAIL']) delete process.env[k];
await mkdir(path.join(tmp, 'lock'), { recursive: true });
await mkdir(process.env.HOME, { recursive: true });
const AGENT_WINDOW = JSON.stringify({ byProfile: { Default: { windowId: 7, name: 'Me' } } });
await writeFile(AGENT_STATE, AGENT_WINDOW);

const C = await import('../src/continuation.js');
const idx = await import('../src/index.js');
const T = await import('../src/tabs.js');
const { Client } = await import('@modelcontextprotocol/sdk/client/index.js');
const { InMemoryTransport } = await import('@modelcontextprotocol/sdk/inMemory.js');
const { ElicitRequestSchema } = await import('@modelcontextprotocol/sdk/types.js');
const ONLY = process.env.CONT7I_CASE ? process.env.CONT7I_CASE.split(',') : null;
const WATCHDOG_MS = Number(process.env.CONT7I_WATCHDOG_MS) > 0 ? Number(process.env.CONT7I_WATCHDOG_MS) : null;
const sleep = ms => new Promise(r => setTimeout(r, ms));
const evidence = [];
idx.__notifyForTests({ send: () => {}, everyMs: 60_000 });
const CORE = idx.__continuationForTests();
const STORE = CORE.store;
const BASE_DIR = path.dirname(path.dirname(CORE.taskStateFile));   // next to the input lock: tasks/, menubar-state.json
const HEARTBEAT = path.join(BASE_DIR, 'menubar-state.json');
const setLauncher = fn => { assert.equal(typeof idx.__setPanelLauncherForTests, 'function', 'no injectable panel launcher'); idx.__setPanelLauncherForTests(fn); };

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

/* ======================================================= the production path (index.js), fake bridge */

const SITE = 'https://shop.test';
let state, log, sessions, bridge;
const url = id => state.urls[id];
const target = id => ({ tabId: id, windowId: 7, chromePid: state.chromePid, cgWindow: 70, tabActive: id === state.front, minimized: false,
  bounds: { left: 0, top: 0, width: 1200, height: 900 }, url: url(id), title: `t${id}` });
function page(kind, vars, tab) {
  const id = tab == null ? state.front : Number(tab);
  const t = target(id);
  state.onEval?.(kind, id);
  if (kind === 'block') return { ok: true, blocked: state.blocked[id] || null, target: t };
  // Marker 2 is a password field; any other marker is a button (locate.js: no `field`).
  if (kind === 'locate') state.onLocate?.(Number(vars.MARKER));
  if (kind === 'locate') return { bounds: t.bounds, focusToken: 'native-focus', view: { innerWidth: 1200, innerHeight: 800, outerWidth: 1200, outerHeight: 900 },
    aim: { x: 100, y: 112 }, rect: { x: 10, y: 100, width: 200, height: 24 }, visible: { x: 10, y: 100, width: 200, height: 24 }, hitOk: true, chain: [], target: t,
    field: Number(vars.MARKER) === 2 ? { type: state.field2 ?? 'password', autocomplete: 'current-password', name: 'pw' } : null };
  if (kind === 'ask') {
    const a = vars.ASK || {};
    if (a.arm) { state.armed = a.arm; return { ok: true, armed: true, kind: 'single', password: true, filled: false, target: t }; }
    if (a.read) return { ok: true, armed: state.armed === a.read, connected: true, target: t };
    if (a.disarm) { if (state.armed === a.disarm) state.armed = null; return { ok: true, armed: false, target: t }; }
  }
  if (kind === 'read') return { ok: true, text: '=== 这一屏\n[1] 按钮', count: 1, hint: '', opaque: 0, outline: [], target: t };
  if (kind === 'native-select') return { ok: true, nativeSelect: false, hasFocus: true, target: t };   // press_key's focus fact
  // A routine's page state (routine-runner.js routinePage): the recorded start page, no target.
  if (kind === 'routine') return { ok: true, page: { origin: SITE, path: '/login', queryHash: null }, view: [], replayable: true, target: t };
  throw new Error(`unexpected page script ${kind}`);
}
function fakeBridge() {
  const fake = Object.fromEntries(idx.__bridgeKeysForTests().map(k => [k, async () => { throw new Error(`B.${k} reached in cont7i test`); }]));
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
    profiles: async () => ({ default: 'Default', profiles: [{ dir: 'Default', name: 'Me', user: '', appleEventsJS: true }] }),
    // press_key's key-recipient facts (as test/close-own-tab.test.mjs): Chrome in front, the target window focused.
    axInput: async (o = {}) => ({ ok: true, frontmost: true, windowMatches: true, nodeFound: true, documentToken: 'doc1', focusedDocumentToken: 'doc1',
      menuOpen: !!state.menu, nativeMenuOpen: !!state.menu, nativePopup: false, pid: state.chromePid, expectedWindow: o.window ?? null, focusedWindow: o.window ?? null }),
    pageContentRect: async () => ({ ok: false }),
    // screenshot's capture (readOnlyCapture): a 1200×800 page image; its AX probe then caches the tab's native identity.
    capturePageContent: async () => ({ ok: true, width: 1200, height: 800, rect: { x: 0, y: 100, w: 1200, h: 800 }, data: 'iVBORw0KGgo=', mimeType: 'image/png' }),
    openTab: async (_url, windowId) => { log.push(`native openTab ${windowId}`); throw Object.assign(new Error('fake openTab: stopped here'), { code: 'fake_stop' }); },
    closeTab: async (id) => { log.push(`native closeTab ${id}`); throw Object.assign(new Error('fake closeTab: stopped here'), { code: 'fake_stop' }); },
    openInputSession: async () => {
      sessions++;
      state.onSession?.();
      let held = false;
      return {
        request: async req => {
          log.push(`session ${req.op}`);
          if (req.op === 'hold') { held = true; return { ok: true, epoch: 1, pointer: { x: 10, y: 20 }, heldAt: Date.now() }; }
          if (req.op === 'recordNativeScene') return { ok: true, epoch: 1, restoreToken: 'r'.repeat(64) };
          if (req.op === 'inspectDialog') return { ok: true, known: true, open: false };
          if (req.op === 'veil') return { ok: true, epoch: 1, held };   // a kept hold still held (taskRun's reuse)
          return { ok: true, epoch: 1, operationId: req.operationId, stages: [], inputDelivery: req.op === 'nativeChrome' ? 'sent' : undefined,
            inputMonitor: true, takeover: { active: held }, ...(req.op === 'warp' ? { verified: true, warped: req.to } : {}) };
        },
        close: async () => { log.push('session close'); held = false; return { ok: true, takeover: { active: false } }; },
      };
    },
    snapshotScene: async () => ({ appPid: 99, chromeWindow: 7, chromeTab: 10 }),
    restoreScene: async (_scene, options) => { await options.native({ kind: 'restoreScene' }, { policy: 'restore' }); return { ok: true, appFrontmost: true }; },
    selectTab: async (id, opts) => { log.push(`native selectTab ${id}`); await opts.native({ kind: 'selectTab', tabId: id, windowId: opts.windowId }); return { ok: true }; },
    activateChrome: async (id, hint, opts) => { log.push(`native activate ${id}`); state.onActivate?.(id); await opts.native({ kind: 'activate', tabId: id, windowId: hint.windowId });
      return { ok: true, targetOnTop: true, ...target(id), frontmostPid: state.chromePid, keyWindowIsTarget: true,
        geometry: { mode: 'fit-current', beforeBounds: { ...target(id).bounds }, displayId: 1, branch: 'usable', changed: false, possiblyChanged: false } }; },
    keepAwake: () => () => {},
    openNavigationObserver: async ({ maxMs } = {}) => ({ maxMs, startedAt: Date.now(), untouched: async () => true, close: async () => {} }),
    disposePagePromptObserver: async () => {},
    cgevent: async (args) => {
      if (args[0] === 'displays') return state.screenOk ? { locked: false, displaysAsleep: false, displays: [{ id: 1 }] } : { displays: [] };
      if (args[0] === 'mousepos') return { x: 10, y: 20 };
      if (args[0] === 'idle') return { ok: true, idle: 100, keyIdle: 100, held: [], clickIdle: 100 };
      if (args[0] === 'escape-menu') { log.push(`native escape-menu ${args[1]}`); return { ok: true }; }   // the menu Esc (recoverNativeMenu)
      throw new Error(`B.cgevent ${args[0]} reached in cont7i test`);
    },
  });
}
async function world() {
  idx.__resetPanelTaskForTests();
  idx.__gotoForTests().writeTask();
  idx.__resetLedgerForTests();
  idx.__setPanelLauncherForTests?.(null);
  rmSync(HEARTBEAT, { force: true });
  await writeFile(AGENT_STATE, AGENT_WINDOW);
  for (const n of await readdir(T.TAB_DIR).catch(() => [])) await rm(path.join(T.TAB_DIR, n), { force: true });
  state = { urls: { 10: `${SITE}/login`, 11: 'https://bank.test/home', 12: 'https://mail.test/inbox' }, front: 10, blocked: {}, chromePid: 42 };
  log = []; sessions = 0;
  bridge = fakeBridge();
  idx.__setBridgeForTests(bridge);
  idx.__setWaitPollForTests(20, 15, 200);
  await T.registerTab(10, url(10), { windowId: 7, agentName: 'cont7i-test' });
}
const call = async (name, args = {}, extra = {}) => {
  const started = Date.now();
  const r = await idx.callTool({ params: { name, arguments: args } }, extra);
  return { text: r.content.filter(c => c.type === 'text').map(c => c.text).join('\n'), isError: !!r.isError,
    error: r.structuredContent?.error || null, result: r.structuredContent?.result ?? null, ms: Date.now() - started };
};
const readTaskFile = async () => JSON.parse(await readFile(CORE.taskStateFile, 'utf8').catch(() => 'null'));
const tokenOf = text => (text.match(/resume="([^"]+)"/) || [])[1] || null;
/** The panel's Continue for the hand-off on `tab`, written where cbmenu writes it (the production request path). */
function panelClick(tab = 10) {
  const e = STORE.forTab(tab);
  assert.ok(e, `no pending hand-off on tab ${tab}`);
  mkdirSync(CORE.requestDir, { recursive: true });
  writeFileSync(path.join(CORE.requestDir, `${process.pid}-${e.handoffId}.json`),
    JSON.stringify({ handoffId: e.handoffId, generation: e.generation, at: Date.now() }));
  return e;
}
let moves = 0;
/** A hand-off on `tab` whose page the user moves on (the observation ends) — the hand-off is still pending. */
async function handedBack(tab = 10) {
  setTimeout(() => { state.urls[tab] = `${state.urls[tab].split('#')[0]}#done${++moves}`; }, 60);
  const r = await within(call('wait_for_user', { tab, reason: '在这个页面登录', minutes: 0.2 }), BUDGET + 2000, 'wait_for_user');
  assert.match(r.text, /^✅ 页面已经变了/, r.text);
  const e = STORE.forTab(tab);
  assert.ok(e && e.state === 'pending', `the hand-off on tab ${tab} is not pending after its observation`);
  return { e, token: tokenOf(r.text), text: r.text };
}
/** A hand-off whose observation is parked (wait_for_user returned at its budget, the window still open). */
async function parked(tab = 10) {
  const r = await within(call('wait_for_user', { tab, reason: '在这个页面登录', minutes: 0.5 }), BUDGET + 2000, 'wait_for_user');
  assert.match(r.text, /^⏳ 用户还没处理完/, r.text);
  return { token: tokenOf(r.text) };
}
/** Continue clicked, then a successful read of the tab: the next input on it is admitted. */
async function ready(tab = 10) {
  panelClick(tab);
  const rp = await call('read_page', { tab });
  assert.equal(rp.isError, false, rp.text);
  assert.equal(STORE.forTab(tab)?.readProof, true, 'no read proof after the click and a successful read');
}
const INPUT_OP = /^session (key|type|click|wheel|paste)\b/;
/** Refused by the gate before any input session, page eval or native call: not_sent. */
async function refused(name, args, code = 'continuation_required', { sessionsAllowed = false } = {}) {
  const before = { sessions, log: log.length };
  const x = await within(call(name, args), BUDGET + 2000, name);
  assert.equal(x.isError, true, `${name}: ${x.text}`);
  assert.equal(x.error?.code, code, `${name}: ${x.text}`);
  assert.equal(x.error?.inputDelivery, 'not_sent', `${name}: ${x.text}`);
  if (!sessionsAllowed) assert.equal(sessions, before.sessions, `${name}: an input session was opened`);
  assert.deepEqual(log.slice(before.log).filter(e => /^native/.test(e) || INPUT_OP.test(e)), [], `${name}: native work or input`);
  return x;
}
/** Past the gate: not refused by it, and its input session opened. */
async function passed(name, args) {
  const before = sessions;
  const x = await within(call(name, args), BUDGET + 2000, name);
  assert.ok(!['continuation_required', 'continuation_read_required', 'handoff_pending'].includes(x.error?.code), `${name} refused by the gate: ${x.text}`);
  assert.ok(sessions > before, `${name} did not reach its input session: ${x.error?.code} ${x.text}`);
  return x;
}
/** TAKE8's inputs for a call without tab: window 7 is the user's front window (no agent window recorded). */
async function asUserWindow(fn) {
  await writeFile(AGENT_STATE, JSON.stringify({ byProfile: {} }));
  try { return await fn(); } finally { await writeFile(AGENT_STATE, AGENT_WINDOW); }
}
/** Every target the store's gate and read proof are asked about (the store object index.js itself calls). */
function spyStore() {
  const seen = { check: [], consume: [], readDone: [] };
  const orig = { check: STORE.check, consume: STORE.consume, readDone: STORE.readDone };
  STORE.check = function (t) { seen.check.push({ ...t }); return orig.check.call(this, t); };
  STORE.consume = function (t) { seen.consume.push({ ...t }); return orig.consume.call(this, t); };
  STORE.readDone = function (snap, t) { seen.readDone.push(t ? { ...t } : t); return orig.readDone.call(this, snap, t); };
  return { seen, restore() { Object.assign(STORE, orig); } };
}
const ident = t => ({ tabId: t.tabId, windowId: t.windowId ?? null, chromePid: t.chromePid ?? null });

const cases = [];
const add = (kind, name, label, fn) => cases.push({ kind, name, label, fn });

/* ---------------------------------------------------------------- 1. one resolved target */

add('new', 'one-target', 'item 1 (r1 item 12): a call without tab resolves once; the gate, the read proof and the input use that identity (tab, window, Chrome process); a switched front tab is gated on its own identity', async () => {
  await world();
  await handedBack();
  const spy = spyStore();
  try {
    await asUserWindow(async () => {
      panelClick(10);
      const rp = await call('read_page', {});
      assert.equal(rp.isError, false, rp.text);
      assert.equal(STORE.forTab(10)?.readProof, true, 'the omitted-tab read was no proof for the resolved tab');
      const expected = { tabId: 10, windowId: 7, chromePid: 42 };
      assert.deepEqual(ident(spy.seen.readDone.at(-1)), expected, 'the read proof was recorded for another identity');
      // The user moves to tab 11: the next call without tab is that page, gated on its own identity; tab 10 keeps its proof.
      state.front = 11;
      spy.seen.check.length = 0; spy.seen.consume.length = 0;
      await passed('press_key', { key: 'enter' });
      assert.deepEqual(ident(spy.seen.check[0]), { tabId: 11, windowId: 7, chromePid: 42 }, 'the admission gate checked another target');
      assert.ok(spy.seen.consume.every(t => t.tabId === 11), 'an input on tab 11 consumed another tab');
      assert.equal(STORE.forTab(10)?.readProof, true, 'an input on another tab used up tab 10\'s read proof');
      // Back on tab 10: admission, the final boundary and the actual input are the same identity; the hand-off resumes.
      state.front = 10;
      spy.seen.check.length = 0; spy.seen.consume.length = 0;
      const at = log.length;
      await passed('press_key', { key: 'enter' });
      assert.deepEqual(ident(spy.seen.check[0]), expected, `the admission gate's target: ${JSON.stringify(spy.seen.check[0])}`);
      assert.deepEqual(spy.seen.consume.map(ident), [expected], 'the final boundary consumed another identity');
      assert.ok(log.slice(at).some(e => e === 'native selectTab 10' || e === 'native activate 10'), `the input went elsewhere: ${log.slice(at)}`);
      assert.equal(STORE.forTab(10), null, 'the admitted input did not resume the hand-off');
    });
  } finally { spy.restore(); }
});

/* ---------------------------------------------------------------- 2. every input path */

add('new', 'close-tab', 'r1 item 8: close_tab of a handed-off tab is input on it: observed → handoff_pending; pending → continuation_required; continued → continuation_read_required (nothing closed, no session); after the read it passes and resumes', async () => {
  await world();
  await parked();
  await refused('close_tab', { tab: 10 }, 'handoff_pending');
  await world();
  await handedBack();
  await refused('close_tab', { tab: 10 });
  panelClick(10);
  await refused('close_tab', { tab: 10 }, 'continuation_read_required');
  assert.ok(await T.getTab(10), 'the refused close removed the tab\'s record');
  assert.equal(log.some(e => /^native closeTab/.test(e)), false, 'a close was requested');
  assert.equal((await call('read_page', { tab: 10 })).isError, false);
  await passed('close_tab', { tab: 10 });
  assert.equal(STORE.forTab(10), null, 'the admitted close did not resume the hand-off at its final boundary');
});

add('kept', 'open-tab', 'r1 item 8: open_tab\'s only input target is the new tab; the window tab it binds (here a hand-off waiting for the user) gets no page input: the tab is created, and the hand-off is neither gated nor resumed or continued by it', async () => {
  await world();
  const { e } = await handedBack();   // tab 10: the active tab of agent window 7
  const x = await within(call('open_tab', { url: 'https://other.test/', why: 'needs_user_login' }), BUDGET + 2000, 'open_tab');
  assert.ok(!/^continuation_|^handoff_pending$/.test(x.error?.code || ''), `open_tab refused by the gate: ${x.text}`);
  assert.ok(log.includes('native openTab 7'), `open_tab did not reach its creation: ${log}`);
  const now = STORE.forTab(10);
  assert.deepEqual([now?.handoffId, now?.generation, now?.state, now?.source], [e.handoffId, 1, 'pending', null], 'open_tab changed the hand-off');
  await refused('press_key', { tab: 10, key: 'enter' });
});

const SCROLL_OR_CLICK = /^session (click|wheel)\b/;
add('new', 'field-setup', 'r1 item 8: a new field hand-off on a tab whose hand-off waits for the user (observed, pending, continued and not read) may only focus a text field there: any other marker is refused before the queue (no session, no scroll or click); a text field re-hands it over (a new pending hand-off that continues nothing); renewed while its hold opens: refused after the queue', async () => {
  const field = (marker, minutes = 0.05) => ({ tab: 10, field: marker, reason: '短信验证码', minutes });
  await world();
  await parked();
  await refused('wait_for_user', field(1), 'handoff_pending');
  await world();
  const { e } = await handedBack();
  await refused('wait_for_user', field(1), 'continuation_required');
  panelClick(10);
  await refused('wait_for_user', field(1), 'continuation_read_required');
  assert.equal(log.some(x => SCROLL_OR_CLICK.test(x)), false, `a waiting tab was scrolled or clicked: ${log}`);
  // A text field on that waiting tab: the hand-off is given again (focus click), as a new pending hand-off.
  const w = await within(call('wait_for_user', field(2, 0.03)), BUDGET + 2000, 'field wait');
  assert.ok(log.includes('session click'), `the text field was not focused for the user: ${w.text}`);
  const now = STORE.forTab(10);
  assert.ok(now && now.handoffId !== e.handoffId && now.generation === 1 && now.state === 'pending', 'the new hand-off did not start pending');
  await refused('press_key', { tab: 10, key: 'enter' });
  // Ready (continued and read) before the queue, renewed (a challenge) while its hold opens: refused after the queue, no click.
  await world();
  await handedBack();
  await ready(10);
  let fired = false;
  state.onSession = () => { if (!fired) { fired = true; STORE.challenged(10); } };
  const at = log.length;
  await refused('wait_for_user', field(1), 'continuation_required', { sessionsAllowed: true });
  state.onSession = null;
  assert.ok(fired, 'the setup opened no hold');
  assert.equal(log.slice(at).some(x => SCROLL_OR_CLICK.test(x)), false, 'a renewed tab was scrolled or clicked');
});

add('new', 'answer-dialog-tab', 'r1 item 8 / item 1: answer_dialog with a tab named is gated on that tab (its label does not name it), not on Chrome\'s front tab: no session, no dialog probe', async () => {
  await world();
  await handedBack();
  state.front = 11;
  await refused('answer_dialog', { button: 'OK', tab: 10 });
  panelClick(10);
  await refused('answer_dialog', { button: 'OK', tab: 10 }, 'continuation_read_required');
});

const ROUTINE = { id: 'cont7i-routine', name: 'cont7i routine', site: SITE, parameters: [],
  steps: [{ tool: 'scroll', before: { origin: SITE, path: '/login' }, after: { origin: SITE, path: '/login' }, args: { direction: 'down', amount: 1 } }] };
function routineStore() {
  const R = idx.__routinesForTests();
  R.store.get = async id => id === ROUTINE.id ? structuredClone(ROUTINE) : null;
  R.store.recordRun = async () => {};
  return R;
}
const MESSAGES = {
  continuation_required: '这个页面已交给用户处理，用户还没有在 MyChrome 点「继续」（或在对话框里选继续）；流程已停下，没有发送输入。',
  continuation_read_required: '用户已确认继续，但之后还没有用 read_page 核对过这个页面；流程已停下，没有发送输入。',
  handoff_pending: '这个页面正交给用户处理，流程已停下，没有发送输入。',
};
let nonceN = 0;
/** A routine run on tab 10 from the GUI's entry point (gui-ipc 'routine' → ROUTINES.query). CATALOG1: the MCP routines tool
 * is gone (site_flow took its place); the GUI entry is the only one, and the MCP name is unknown_tool now. */
async function runRoutine() {
  const R = routineStore();
  const payload = { action: 'run', id: ROUTINE.id, tab: 10, nonce: `n${++nonceN}`, params: {} };
  return within(R.query(payload), BUDGET + 2000, 'gui routine');
}
function assertRoutineStopped(r, code, before) {
  assert.equal(r.status, 'blocked', JSON.stringify(r));
  assert.equal(r.code, code, JSON.stringify(r));
  assert.equal(r.message, MESSAGES[code], 'the routine\'s message does not say what is missing');
  assert.equal(r.delivery, 'not_sent', JSON.stringify(r));
  assert.equal(sessions, before.sessions, 'the routine opened an input session');
  assert.deepEqual(log.slice(before.log), [], 'the routine read the page or did native work before stopping');
}

add('new', 'routine-admit', 'routines (the GUI\'s entry point; CATALOG1: no MCP routines tool): the runner\'s admit hook stops a run on a handed-off tab before any read, task or takeover, with a finite code and a message saying what is missing', async () => {
  await world();
  await parked();
  let before = { sessions, log: log.length };
  assertRoutineStopped(await runRoutine(), 'handoff_pending', before);
  await world();
  await handedBack();
  for (let i = 0; i < 2; i++) {
    before = { sessions, log: log.length };
    assertRoutineStopped(await runRoutine(), 'continuation_required', before);
  }
  panelClick(10);
  for (let i = 0; i < 2; i++) {
    before = { sessions, log: log.length };
    assertRoutineStopped(await runRoutine(), 'continuation_read_required', before);
  }
  assert.equal(STORE.forTab(10)?.readProof, false, 'a routine produced the read proof');
});

add('new', 'routine-step', 'routines: a run admitted on a ready tab whose hand-off is renewed (a challenge) before its step\'s input: the step is refused after the queue (not_sent), the run stops with the routine\'s continuation message', async () => {
  await world();
  await handedBack();
  await ready();
  let fired = false;
  state.onSession = () => { if (!fired) { fired = true; STORE.challenged(10); } };
  const at = log.length;
  const r = await runRoutine();
  state.onSession = null;
  assert.ok(fired, 'the step never opened its input session');
  assert.equal(r.status, 'blocked', JSON.stringify(r));
  assert.equal(r.code, 'continuation_required', JSON.stringify(r));
  assert.equal(r.message, MESSAGES.continuation_required);
  assert.equal(r.steps?.[0]?.inputDelivery, 'not_sent', JSON.stringify(r));
  assert.deepEqual(log.slice(at).filter(e => /^native/.test(e) || INPUT_OP.test(e)), [], 'native work or input for a renewed hand-off');
  assert.equal(STORE.forTab(10)?.state, 'pending');
});

/* ---------------------------------------------------------------- r2 (Codex QA r1, CONT7-INTEG ruling r1) */

add('new', 'escape-menu', 'r2 A1: the native-menu Escape (press_key escape with a cached native identity, a menu open) on a tab whose hand-off waits for the user is refused like any input: no Escape sent; ready: it is sent', async () => {
  await world();
  await handedBack(10);
  // A screenshot caches tab 10's native identity (its AX probe), as for a later menu-Escape recovery; then a menu opens.
  state.screenOk = true;
  await call('screenshot', { tab: 10 });
  state.menu = true;
  await refused('press_key', { tab: 10, key: 'escape' });
  panelClick(10);
  await refused('press_key', { tab: 10, key: 'escape' }, 'continuation_read_required');
  assert.equal(log.some(x => /^native escape-menu/.test(x)), false, 'the menu Escape was sent on a handed-off tab');
  assert.equal((await call('read_page', { tab: 10 })).isError, false);
  state.menu = false;
  await passed('press_key', { tab: 10, key: 'enter' });   // ready: the hand-off resumes
  assert.equal(STORE.forTab(10), null);
  await call('screenshot', { tab: 10 });   // the identity cached again
  state.menu = true;
  const x = await within(call('press_key', { tab: 10, key: 'escape' }), BUDGET + 2000, 'escape');
  assert.ok(log.some(l => /^native escape-menu/.test(l)), `the menu Escape was not sent once nothing waits: ${x.text}`);
});

add('new', 'field-changes', 'r2 A2: on a tab whose hand-off waits, a text-field marker that becomes a submit button during activation, or only at the final locate, is refused before any scroll or click', async () => {
  const field = { tab: 10, field: 2, reason: '短信验证码', minutes: 0.05 };
  const locates = () => log.filter(x => /^eval block\+locate/.test(x)).length;
  // (a) a button from the activation on: refused at the setup's first locate (before its scroll)
  await world();
  await handedBack();
  state.onActivate = () => { state.field2 = 'submit'; };
  let at = log.length, before = locates();
  let x = await within(call('wait_for_user', field), BUDGET + 2000, 'field wait');
  assert.equal(x.error?.code, 'continuation_required', x.text);
  assert.equal(log.slice(at).some(l => /^session (click|wheel)/.test(l)), false, 'clicked or scrolled a button on a waiting tab');
  assert.equal(locates() - before, 3, 'not refused at the first locate after the activation (before the scroll)');
  // (b) a button only at the final locate (after the scroll): refused before the click
  await world();
  await handedBack();
  let n = 0;
  state.onLocate = marker => { if (marker === 2 && ++n === 4) state.field2 = 'submit'; };   // pre-check, prepare, scroll, final
  at = log.length;
  x = await within(call('wait_for_user', field), BUDGET + 2000, 'field wait 2');
  assert.equal(n >= 4, true, `the final locate did not run (${n} locates)`);
  assert.equal(x.error?.code, 'continuation_required', x.text);
  assert.equal(log.slice(at).some(l => /^session click/.test(l)), false, 'clicked a button at the final locate');
  assert.equal(STORE.forTab(10)?.state, 'pending');
});

add('new', 'carry-sweep-guard', 'r2 A3: from the hand-over until the replacement imports the carry the pending hand-offs still count as owner activity (no sweep closes them in between); after the import they count as usual', async () => {
  await world();
  await within(call('wait_for_user', { tab: 10, reason: '在这个页面登录', minutes: 0.01 }), BUDGET + 2000, 'wait_for_user');
  state.front = 11;
  const carry = JSON.parse(JSON.stringify(idx.handoverCarry()));
  delete carry.routines;   // as in carry
  idx.__handoverReleaseForTests(carry);   // the old worker's side (the main block's hand-over)
  assert.equal(STORE.any(), false, 'the old worker kept its entries');
  assert.equal(T.ownerActivity(T.OWNER_PID), 'active', 'the hand-over published idle activity before the import');
  assert.deepEqual(await sweepOnce([]), [], 'a sweep closed the tab between the hand-over and the import');
  idx.applyCarry(carry);   // the replacement imports
  assert.equal(STORE.forTab(10)?.state, 'pending');
  assert.deepEqual(await sweepOnce([]), [], 'the imported pending hand-off is not kept');
  panelClick(10);
  STORE.refresh();
  assert.deepEqual(await sweepOnce([]), [10], 'the guard outlived the import');
});

add('new', 'restart-in-queue', 'r2 A4: a call without tab resolved tab 10 of Chrome 42; Chrome restarts (43, the same tab id) while it waits for its turn: refused before any native preparation, nothing sent', async () => {
  await world();
  await asUserWindow(async () => {
    state.onSession = () => { state.chromePid = 43; };   // after the queue, before the preparation's first native step
    const at = log.length;
    const x = await within(call('press_key', { key: 'enter' }), BUDGET + 2000, 'press_key');
    state.onSession = null;
    assert.equal(x.error?.code, 'window_changed', x.text);
    assert.equal(x.error?.inputDelivery, 'not_sent', x.text);
    assert.deepEqual(log.slice(at).filter(l => /^native/.test(l) || INPUT_OP.test(l)), [], 'native work or input on the restarted Chrome');
  });
});

/* ---------------------------------------------------------------- 3. hot swap */

add('new', 'carry', 'item 3: a hot swap carries every hand-off as it is (a Continue click already written is taken first); the next worker gates, publishes and continues them; a carried resume token still waits', async () => {
  await world();
  await handedBack(10);
  await handedBack(11);
  const p12 = await handedBack(12);
  panelClick(11);
  STORE.check({ tabId: 11 });
  panelClick(10);   // written just before the swap: no poll has run yet
  const carry = JSON.parse(JSON.stringify(idx.handoverCarry()));
  delete carry.routines;   // this process's runner keeps earlier cases' runs; a new worker's is empty (not this case's subject)
  assert.ok(Array.isArray(carry.continuations) && carry.continuations.length === 3, `carried: ${JSON.stringify(carry.continuations)}`);
  for (const c of carry.continuations) {
    assert.deepEqual(Object.keys(c).sort(), ['agent', 'chromePid', 'continuedAt', 'generation', 'generationAt', 'handoffId', 'readProof', 'since',
      'source', 'state', 'tabId', 'task', 'token', 'windowId'], 'a carried hand-off holds other fields');
    assert.doesNotMatch(JSON.stringify(c), /https?:|shop\.test|bank\.test/, 'a URL was carried');
  }
  const was = Object.fromEntries([10, 11, 12].map(t => [t, { ...STORE.forTab(t) }]));
  // The next worker: empty memory, then the carry (src/index.js applyCarry).
  idx.__resetPanelTaskForTests();
  assert.equal(STORE.any(), false);
  idx.applyCarry(carry);
  for (const t of [10, 11, 12]) {
    const e = STORE.forTab(t);
    assert.ok(e, `tab ${t}'s hand-off was lost in the swap`);
    assert.deepEqual([e.handoffId, e.generation, e.token], [was[t].handoffId, was[t].generation, was[t].token], `tab ${t}'s hand-off changed identity`);
  }
  assert.equal(STORE.forTab(10).state, 'continued', 'the click written before the swap was dropped');
  assert.equal(STORE.forTab(11).state, 'continued');
  assert.equal(STORE.forTab(12).state, 'pending');
  assert.ok((await readTaskFile())?.handoff, 'the next worker does not publish the carried hand-off');
  await refused('press_key', { tab: 12, key: 'enter' });
  await refused('press_key', { tab: 11, key: 'enter' }, 'continuation_read_required');
  await refused('press_key', { tab: 10, key: 'enter' }, 'continuation_read_required');
  // The carried resume token waits for Continue in the next worker; the click there continues it.
  setTimeout(() => panelClick(12), 150);
  const w = await within(call('wait_for_user', { tab: 12, resume: p12.token }), BUDGET + 2000, 'resume');
  assert.match(w.text, /^▶️ 用户已确认继续/, w.text);
  assert.equal((await call('read_page', { tab: 10 })).isError, false);
  await passed('press_key', { tab: 10, key: 'enter' });
  assert.equal(STORE.forTab(10), null);
});

add('new', 'carry-stop-order', 'item 3: a Stop carried with the swap that was in force before the hand-offs began does not abandon them in the next worker; a new Stop still does', async () => {
  await world();
  await handedBack(10);
  const carry = JSON.parse(JSON.stringify(idx.handoverCarry()));
  delete carry.routines;   // as in carry
  assert.equal(carry.continuations?.length, 1);
  carry.taskCancelled = 'an earlier job';
  idx.__resetPanelTaskForTests();
  idx.applyCarry(carry);
  STORE.refresh();
  assert.equal(STORE.forTab(10)?.state, 'pending', 'the carried Stop abandoned a hand-off it did not concern');
  assert.equal(STORE.check({ tabId: 10 }).admit, false, 'the carried hand-off no longer gates its tab');
  idx.__setTaskCancelledForTests('a new stop');
  assert.equal(STORE.forTab(10), null, 'a new Stop after the swap did not abandon the hand-off');
});

const DIALOG = { count: 0, pending: [] };
let CLIENT = null;
async function connectClient() {
  if (CLIENT) { await CLIENT.close().catch(() => {}); CLIENT = null; await sleep(20); }
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await idx.__connectForTests(serverSide);
  const client = new Client({ name: 'cont7i-dialog-client', version: '1' }, { capabilities: { elicitation: { form: {} } } });
  client.setRequestHandler(ElicitRequestSchema, (_req, extra) => {
    DIALOG.count++;
    return new Promise((resolve, reject) => {
      DIALOG.pending.push(resolve);
      extra.signal.addEventListener('abort', () => reject(new Error('cancelled by the server')), { once: true });
    });
  });
  await client.connect(clientSide);
  CLIENT = client;
}
async function mcpCall(name, args) {
  const r = await CLIENT.callTool({ name, arguments: args });
  return { text: r.content.filter(c => c.type === 'text').map(c => c.text).join('\n'), error: r.structuredContent?.error || null };
}

add('new', 'handover-dialog', 'item 3: while a client dialog for a hand-off is open (its late answer is this worker\'s) the worker does not hand over; once answered it may', async () => {
  await world();
  await connectClient();
  Object.assign(DIALOG, { count: 0, pending: [] });
  setTimeout(() => { state.urls[10] = `${state.urls[10]}#moved`; }, 60);
  const w = await within(mcpCall('wait_for_user', { tab: 10, reason: '在这个页面登录', minutes: 0.2 }), BUDGET + 2000, 'wait_for_user');
  assert.match(w.text, /^✅ 页面已经变了/, w.text);
  await until(() => DIALOG.count === 1, 1000, 'dialog shown');
  assert.equal(STORE.elicitationOpen(), true);
  assert.equal(idx.__handoverRefusalForTests(), 'dialog', 'a worker with an open dialog would hand over');
  DIALOG.pending[0]({ action: 'accept', content: { continue: true } });
  await until(() => STORE.forTab(10)?.state === 'continued', 1000, 'accept recorded');
  assert.equal(idx.__handoverRefusalForTests(), null);
  await CLIENT.close().catch(() => {}); CLIENT = null;
});

/* ---------------------------------------------------------------- 4. the panel for a hand-off nobody can see */

const writeHeartbeat = (patch = {}) => writeFileSync(HEARTBEAT, JSON.stringify({ pid: 999999, mode: 'off', holding: false, tasks: 0, at: Date.now(), handoffGUI: true, ...patch }));

add('new', 'panel-launch', 'item 4: a hand-off with no panel heartbeat starts `cbmenu --open-handoff <pid> <id>` once (fixed argv, through the injected launcher); a launcher that fails changes nothing; a second hand-off within the gap starts none', async () => {
  await world();
  const launched = [];
  setLauncher(argv => { launched.push(argv); });
  const { e } = await handedBack(10);
  assert.deepEqual(launched, [['--open-handoff', String(process.pid), e.handoffId]], 'the panel start for the hand-off');
  await handedBack(11);
  assert.equal(launched.length, 1, 'a second start within the gap');
  await world();
  setLauncher(() => { throw new Error('cbmenu missing'); });
  const again = await handedBack(10);
  assert.equal(again.e.state, 'pending', 'a failed panel start broke the hand-off');
  await refused('press_key', { tab: 10, key: 'enter' });
});

add('new', 'panel-heartbeat', 'item 4: a fresh panel heartbeat starts nothing; a stale, future, quit or non-hand-off-GUI heartbeat counts as no panel', async () => {
  for (const [hb, starts] of [[{}, 0], [{ at: Date.now() - 6000 }, 1], [{ at: Date.now() + 60_000 }, 1], [{ quit: true }, 1], [{ handoffGUI: false }, 1]]) {
    await world();
    const launched = [];
    setLauncher(argv => { launched.push(argv); });
    writeHeartbeat(hb);
    await handedBack(10);
    assert.equal(launched.length, starts, `heartbeat ${JSON.stringify(hb)}: ${launched.length} starts`);
  }
});

add('new', 'panel-renewal', 'item 4: a renewed generation (a challenge after Continue) with no panel heartbeat starts the panel at that hand-off again', async () => {
  await world();
  await handedBack(10);
  await ready(10);
  const launched = [];
  setLauncher(argv => { launched.push(argv); });
  state.blocked[10] = { kind: 'captcha', vendor: 'Example' };
  await call('read_page', { tab: 10 });
  const e = STORE.forTab(10);
  assert.equal(e?.generation, 2, 'the challenge did not renew the hand-off');
  assert.deepEqual(launched, [['--open-handoff', String(process.pid), e.handoffId]], 'no panel start for the renewed generation');
});

/* ---------------------------------------------------------------- r1b: sweeps while a hand-off waits for Continue */

/** One sweep through the production sweepTabs (index.js sweep → tabs.js), with this file's fake Chrome; its close transport
 * only records which tab the sweep chose to close (nothing is closed). `now`: 11 minutes on (past the hand-off file's
 * 10-minute grace), TTL 1 minute. */
async function sweepOnce(swept, extra = {}) {
  await idx.__sweepForTests({ now: Date.now() + 11 * 60_000, ttlMs: 60_000, listTabs: bridge.listTabs, closeTab: bridge.closeTab,
    clickedSince: async () => false, ...extra,
    sweepClose: async target => { swept.push(target.tabId); throw Object.assign(new Error('fake sweep close: stopped here'), { code: 'fake_stop', inputDelivery: 'not_sent' }); } });
  return swept;
}
add('new', 'sweep-pending', 'r1b (coordinator ruling (2)): an agent tab whose hand-off waits for Continue (observation over, 11 min idle) is kept by the idle sweep and by the session-end sweep; once continued, or abandoned by a Stop, it is swept as before', async () => {
  await world();
  const w = await within(call('wait_for_user', { tab: 10, reason: '在这个页面登录', minutes: 0.01 }), BUDGET + 2000, 'wait_for_user');
  assert.match(w.text, /^⏳ 等了/, w.text);
  assert.equal(STORE.forTab(10)?.state, 'pending');
  state.front = 11;   // the user is on another tab: tab 10 is not on screen
  assert.deepEqual(await sweepOnce([]), [], 'the idle sweep closed a tab whose hand-off waits for Continue');
  assert.deepEqual(await sweepOnce([], { exitingPid: T.OWNER_PID }), [], 'the session-end sweep closed a tab whose hand-off waits for Continue');
  panelClick(10);
  STORE.refresh();
  assert.equal(STORE.forTab(10)?.state, 'continued');
  assert.deepEqual(await sweepOnce([]), [10], 'a continued hand-off\'s idle tab was not swept as before');
  // Abandoned (a Stop): swept as before too.
  await world();
  await within(call('wait_for_user', { tab: 10, reason: '在这个页面登录', minutes: 0.01 }), BUDGET + 2000, 'wait_for_user 2');
  state.front = 11;
  assert.deepEqual(await sweepOnce([]), []);
  idx.__setTaskCancelledForTests('a stop');
  assert.equal(STORE.forTab(10), null, 'the Stop did not abandon the hand-off');
  assert.deepEqual(await sweepOnce([]), [10], 'an abandoned hand-off\'s idle tab was not swept as before');
});

/* ---------------------------------------------------------------- kept: paths already behind the gate (pinned) */

add('kept', 'other-tools', 'click_at, upload_file and answer_dialog without tab (Chrome\'s front tab) on a handed-off tab: continuation_required, not_sent, no session', async () => {
  await world();
  await handedBack();
  idx.applyCarry({ shots: [[10, { at: Date.now(), width: 1200, height: 800, rect: { x: 0, y: 100, w: 1200, h: 800 },
    baseline: { chromePid: 42, cgWindow: 70, windowId: 7, tabId: 10, bounds: { left: 0, top: 0, width: 1200, height: 900 } }, texts: [] }]] });
  await refused('click_at', { tab: 10, x: 20, y: 20 });
  const file = path.join(tmp, 'upload.txt');
  writeFileSync(file, 'x');
  await refused('upload_file', { tab: 10, marker: 1, path: file });
  await refused('answer_dialog', { button: 'OK' });
});

add('kept', 'task-kept-hold', 'task_plan: an input of the task through its kept hold (taskRun reuse) on a ready tab renewed during its preparation is refused at the final boundary; no input', async () => {
  await world();
  assert.equal((await call('task_plan', { task: 'job', steps: ['a', 'b'], return_focus: 'current' })).isError, false);
  await handedBack(10);
  await ready(10);
  const first = await passed('press_key', { tab: 11, key: 'enter', task: 'job' });   // the task's hold, kept, on tab 11 (window 7)
  assert.equal(first.isError, false, first.text);
  const sessionsBefore = sessions, at = log.length;
  let n = 0;
  state.onInfo = tab => { if (Number(tab) === 10 && ++n === 1) STORE.challenged(10); };
  const x = await within(call('press_key', { tab: 10, key: 'enter', task: 'job' }), BUDGET + 2000, 'press_key');
  state.onInfo = null;
  assert.ok(n >= 1, `the preparation did not read tab 10: ${x.error?.code} ${x.text} ${log.slice(at)}`);
  assert.equal(sessions, sessionsBefore, 'the kept hold was not reused (a new session opened)');
  assert.equal(x.error?.code, 'continuation_required', x.text);
  assert.equal(x.error?.inputDelivery, 'not_sent');
  assert.deepEqual(log.slice(at).filter(e => INPUT_OP.test(e)), [], 'input for a renewed hand-off');
  await call('task_plan', { done: true });
});

add('kept', 'goto', 'r1 item 7: 「带我去」 (goto) reveals a handed-off tab while its hand-off waits: allowed, no page input, and it continues nothing — input stays refused', async () => {
  await world();
  const { token } = await parked(10);
  const g = idx.__gotoForTests();
  writeFileSync(g.file, JSON.stringify({ id: 'goto-1', tab: 10, at: Date.now(), ...g.identity(10) }));
  const at = log.length;
  const status = await within(g.run(), BUDGET + 2000, 'goto');
  assert.equal(status, 'shown', `goto: ${status} ${readFileSync(g.resultFile, 'utf8')}`);
  assert.ok(log.slice(at).includes('native activate 10'), `goto did not bring the tab forward: ${log.slice(at)}`);
  assert.deepEqual(log.slice(at).filter(e => INPUT_OP.test(e)), [], 'goto sent page input');
  const e = STORE.forTab(10);
  assert.deepEqual([e?.state, e?.generation, e?.source], ['pending', 1, null], 'goto continued the hand-off');
  await refused('press_key', { tab: 10, key: 'enter' }, 'handoff_pending');
  state.urls[10] += '#moved';   // the user handled it: the observation ends, the hand-off still waits for Continue
  const r = await within(call('wait_for_user', { tab: 10, resume: token }), BUDGET + 2000, 'resume');
  assert.match(r.text, /^✅ 页面已经变了/, r.text);
  await refused('press_key', { tab: 10, key: 'enter' });
});

/* ---- page-event auto: its unchanged production functions in this realm (test/page-event-auto.test.mjs), real store */

const { runInputAction, normalizeReturnFocus } = await import('../src/guard.js');
const { BridgeError } = await import('../src/bridge.js');
const { createPageEvents, PAGE_PROMPT_CATALOG, matchPromptRule, normalizePromptText } = await import('../src/page-events.js');
const PE = await import('./page-event-fixtures.mjs');
const { displayOffStubs } = await import('./page-event-test-stubs.mjs');
function production(name, text) {
  const start = text.search(new RegExp(`^(?:async )?function ${name}\\(`, 'm'));
  assert.ok(start >= 0, name); const end = text.indexOf('\n}', start);
  assert.ok(end > start, name); return text.slice(start, end + 2);
}
const AUTO_NAMES = ['actionReturnFocus', 'focusReturnNote', 'latchTerminalTaskInterruption', 'enterOrdinaryQueue', 'pageAutoError', 'checkPagePromptAuto',
  'nativeAutoTextSafe', 'pageNativeMatches', 'pagePromptDOMValidation', 'tryPageEventAuto', 'interruptTaskPlan', 'interruptPagePromptTask', 'preemptPageEvents',
  'ensurePageEventTask', 'pinPageEventTarget', 'rebindPageEventSource', 'inputBoundaryCheck', 'inputAction', 'inputActionRun', 'taskRun', 'post',
  'postedNothing', 'nativeMutation', 'continuationAdmit', 'continuationGate', 'continuationRefusal'];
function autoHarness(store) {
  const { source, target: tgt, template, rule, settings, observation } = PE;
  const effects = [], st = { settings: structuredClone(settings), epoch: 1, writes: 0 };
  const forbidden = name => () => { effects.push(name); throw Error(`forbidden ${name}`); };
  const session = { request: async request => {
    effects.push(request.op);
    if (request.op === 'status') return { ok: true, epoch: st.epoch, takeover: { active: true, aborted: false, abortedBy: null } };
    if (request.op === 'veil') return { ok: true, epoch: st.epoch, held: true };
    if (request.op === 'inspectDialog') return { known: true, open: false };
    if (request.op === 'click') { st.writes++; return { ok: true, epoch: st.epoch, operationId: request.operationId, stages: [], inputDelivery: 'sent' }; }
    if (request.op === 'revokeNative' || request.op === 'panel') return { ok: true };
    throw Error(`unexpected native operation ${request.op}`);
  }, close: async () => { effects.push('close'); return { ok: true }; } };
  const kept = { returnFocus: { mode: 'origin', source: 'legacy_default' }, session, nativeState: { epoch: 1, target: { ...tgt }, sequence: 0 }, cgWindow: tgt.cgWindow, chromePid: tgt.chromePid, scene: {}, pointer: {} };
  const hold = { kept, task: 'fixture', lease: { release: async () => { effects.push('release'); } } };
  const events = createPageEvents(); events.bind(source);
  const event = events.ingest(observation({ observedAt: Date.now() }));
  assert.ok(event?.eventId);
  const deps = { normalizeReturnFocus, BridgeError, runInputAction, PAGE_PROMPT_CATALOG, matchPromptRule, normalizePromptText,
    samePageTarget: (a, b) => !!a && !!b && Object.keys(tgt).every(k => a[k] === b[k]),
    S: { get: () => false, readPagePromptSettings: () => ({ value: st.settings, valid: true }) },
    CALL: { getStore: () => null }, ROUTINES: { runner: { busy: () => false, hasPending: () => false } },
    pausedCheck: () => {}, conversationInputCheck: () => {},
    taskCancelledError: () => new BridgeError('user_cancelled', 'stop'), taskInterruptedError: () => new BridgeError('task_interrupted', 'stop'),
    cancelledError: () => new BridgeError('cancelled', 'cancel'),
    B: { pageScript: async () => 'fixed-script',
      evalInPage: async () => ({ ok: true, point: { x: 30, y: 40 }, rect: { x: 20, y: 30, w: 50, h: 20 }, view: {}, bounds: {},
        target: { ...tgt, tabActive: true, minimized: false }, instance: { documentToken: 'document', nodeToken: 'node' } }),
      snapshotScene: forbidden('snapshotScene'), cgevent: forbidden('cgevent'), restoreScene: forbidden('restoreScene'), restoreApp: forbidden('restoreApp'),
      chromeInfo: forbidden('chromeInfo') },
    guardNativeTarget: async () => { effects.push('geometry'); },
    originFor: () => ({}), toScreen: x => x, rectToScreenRect: x => x,
    acquireLease: async () => { effects.push('acquireLease'); throw Object.assign(Error('inert lease boundary reached'), { code: 'fixture_acquire_reached' }); },
    lockInfo: () => ({}), openOwnSession: forbidden('openOwnSession'), waitForUserIdle: forbidden('idle'), waitForHandsOff: forbidden('handsOff'),
    userActedSince: forbidden('userActedSince'), userClickedSince: forbidden('userClickedSince'),
    startGap: () => {}, debugLog: () => {}, publishPageEventStatus: () => {}, resumePageObservation: () => {},
    closeTaskFeed: () => {}, writeTaskState: () => {}, taskInterruptionReason: x => x, HANDOFFS: new Map(), ...displayOffStubs,
    CONTINUATION: store, CONTINUED_BY: {}, ASKED: {}, CONTINUE_LINE: 'the user must click Continue in MyChrome (or answer the dialog)' };
  const text = readFileSync(new URL('../src/index.js', import.meta.url), 'utf8');
  const build = new Function('h', 'd', `const {${Object.keys(deps).join(',')}}=d;
    let PAGE_EVENTS=h.events, PAGE_SOURCE=h.source, PAGE_TASK={task:'fixture',generation:h.source.taskGeneration,provider:h.source.provider},
      PAGE_EVENT_ENDING=false,PAGE_EVENT_SUSPENDED=false,PLAN={task:'fixture'},TASK_HOLD=h.hold,
      TASK_CANCELLED=null,YIELDING=null,ORDINARY_INPUTS=0,INFLIGHT=0,ORDINARY_TAIL=Promise.resolve(),LAST_CALL_END=0,USER_POINTER=null;
    const TAKEOVER=true,TAKEOVER_LIMITS={},TASK_LIMITS={},GUI_SERVICE=null,
      PAGE_INIT={connectionId:h.source.connectionId},PAGE_EVENT_WORKER=h.source.workerGeneration,
      PAGE_TARGET_KEYS=['chromePid','windowId','tabId','cgWindow'];
    ${AUTO_NAMES.map(name => production(name, text)).join('\n')}
    return { run: () => tryPageEventAuto(h.event.eventId) };`);
  return { ...build({ events, source, hold, event }, deps), st, effects, auto: () => events.getEvent(event.eventId).auto, target: tgt };
}

add('kept', 'page-auto', 'a page-event auto action on a handed-off tab (its task hold\'s target) passes the gate: pending → not_sent (continuation_required), zero writes; ready → one click, and that input resumes the hand-off', async () => {
  const dir = path.join(tmp, 'auto-requests');
  mkdirSync(dir, { recursive: true });
  const store = C.createContinuations({ requestDir: dir, requestPrefix: 'auto-' });
  const tgt = PE.target;
  const e = store.begin({ tabId: tgt.tabId, chromePid: tgt.chromePid, windowId: tgt.windowId, token: 'auto-token', task: 'fixture' });
  const h = autoHarness(store);
  await within(h.run(), 5000, 'page auto');
  assert.equal(h.auto()?.state, 'not_sent', JSON.stringify(h.auto()));
  assert.equal(h.auto()?.reason, 'continuation_required', JSON.stringify(h.auto()));
  assert.equal(h.st.writes, 0, 'the auto action clicked a handed-off page');
  writeFileSync(path.join(dir, `auto-${e.handoffId}.json`), JSON.stringify({ handoffId: e.handoffId, generation: 1, at: Date.now() }));
  store.check({ tabId: tgt.tabId });
  assert.equal(store.readDone(store.readStart(tgt.tabId), { tabId: tgt.tabId, chromePid: tgt.chromePid }), true);
  const h2 = autoHarness(store);
  await within(h2.run(), 5000, 'page auto 2');
  assert.equal(h2.auto()?.state, 'sent', JSON.stringify(h2.auto()));
  assert.equal(h2.st.writes, 1);
  assert.equal(store.forTab(tgt.tabId), null, 'the admitted auto input did not resume the hand-off');
  store.reset();
});

/* ------------------------------------------------------------ run */

let passedN = 0, failed = 0, timedOut = 0;
every: for (const kind of ['new', 'kept']) {
  for (const c of cases.filter(x => x.kind === kind && (!ONLY || ONLY.includes(x.name)))) {
    try { await c.fn(); passedN++; console.log(`  ok    [${kind}] ${c.name}: ${c.label}`); }
    catch (e) {
      if (e instanceof WatchdogTimeout) {
        timedOut++; console.log(`TIMEOUT  [${kind}] ${c.name}: ${c.label}\n  ${e.message}; no verdict, no further case run`);
        break every;
      }
      failed++; console.log(`FAIL  [${kind}] ${c.name}: ${c.label}\n${e.stack}`);
    } finally { state && (state.onInfo = state.onSession = null); idx.__setPanelLauncherForTests?.(null); }
  }
}
assert.ok(passedN + failed + timedOut > 0, `no case named ${ONLY}`);
await CLIENT?.close().catch(() => {});
idx.__resetPanelTaskForTests();
for (const line of evidence) console.log(`  evidence  ${line}`);
console.log(`\ncont7-integ tests: ${passedN} passed, ${failed} failed${timedOut ? `, ${timedOut} watchdog timeout (exit 124)` : ''}.`);
await rm(tmp, { recursive: true, force: true }).catch(() => {});
process.exit(timedOut ? 124 : failed ? 1 : 0);
