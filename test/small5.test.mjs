#!/usr/bin/env node
/* SMALL5 (problems-20261101, contracts-batch5.md): four small receipt/instruction fixes.
 *   1. press_key Escape with a page dialog open: the page-dialog state is read first (D's read-only probe), before both
 *      branches of the native-menu recovery (the cold menu probe and TASK_HOLD) and before its lock; an open dialog gets D's
 *      owner-aware page_dialog refusal (own / another agent's / the user's / unknown owner), with 0 keys and 0 page evals.
 *      A real native menu with no page dialog, or a failed dialog probe: recovery unchanged.
 *   2. The server instructions: input calls one at a time, each receipt read before the next; read-only calls in parallel.
 *   3. A locked screen: the screen refusals say inputDelivery not_sent (receipt and row); locked for ever, the call still
 *      ends within its budget, not_sent, with no input.
 *   4. select_failed carries a finite selectFailReason (no_focus | typeahead_unsupported | readback_mismatch | other) on the
 *      row and the error receipt; an unknown value is dropped by each.
 * Production callTool with a fake bridge (as test/input-budget.test.mjs, test/notice-refusal.test.mjs); nothing reaches
 * Chrome, the input helper or the screen. Kinds: new (the fix itself: each FAILs with src/ at 9706ffe), guard (a limit of
 * the new code), kept (existing behaviour the contract asks to pin). Each targeted mutation in runs/SMALL5/rerun.sh is RED on
 * its case. SMALL5_CASE=<name>[,…] runs those cases. */
import './isolate-settings.mjs';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';

const tmp = await mkdtemp(path.join(os.tmpdir(), 'cb-small5-'));
for (const k of Object.keys(process.env)) if (/^(CLAUDE_CODE_|KITTY_)/.test(k) || k === 'CLAUDECODE') delete process.env[k];
Object.assign(process.env, {
  HOME: path.join(tmp, 'home'), TMPDIR: tmp,
  CHROME_BRIDGE_TAB_DIR: path.join(tmp, 'tabs'), CHROME_BRIDGE_LOCK: path.join(tmp, 'lock', 'input.lock'),
  CHROME_BRIDGE_AGENT_STATE: path.join(tmp, 'agent-window.json'), CHROME_BRIDGE_NOTIFY: '0', CHROME_BRIDGE_AGENT_NAME: 'small5-test',
  CHROME_BRIDGE_HABITS: 'off', CHROME_BRIDGE_MENUBAR: '0', CHROME_BRIDGE_LANG: 'zh', CHROME_BRIDGE_WARM: '0',
});
for (const k of ['MYCHROME_FOCUS_BACKEND', 'MYCHROME_FOCUS_CARBON_FLAG', 'MYCHROME_FOCUS_RERAISE', 'CHROME_BRIDGE_RETRY_MAX_MS',
  'CHROME_BRIDGE_CALL_BUDGET_MS', 'CHROME_BRIDGE_SECURE_WAIT_MS', 'CHROME_BRIDGE_IDLE_S', 'CHROME_BRIDGE_IDLE_MAX_MS',
  'CHROME_BRIDGE_TAKEOVER', 'CGEVENT_DRYRUN', 'CGEVENT_BIN']) delete process.env[k];
await mkdir(path.join(tmp, 'lock'));
await mkdir(process.env.HOME);
await writeFile(process.env.CHROME_BRIDGE_AGENT_STATE, JSON.stringify({ byProfile: { Default: { windowId: 7, name: 'Me' } } }));

const idx = await import('../src/index.js');
const bridge = await import('../src/bridge.js');
const T = await import('../src/tabs.js');
const S = await import('../src/settings.js');
const P = await import('../src/peers.js');
const ACTIVITY = process.env.CHROME_BRIDGE_ACTIVITY;
const TAB_DIR = process.env.CHROME_BRIDGE_TAB_DIR;
const LOCK = process.env.CHROME_BRIDGE_LOCK;
const ONLY = process.env.SMALL5_CASE ? process.env.SMALL5_CASE.split(',') : null;
const sleep = ms => new Promise(r => setTimeout(r, ms));
idx.__recordForTests(true);
idx.__notifyForTests({ send: () => {}, everyMs: 60_000 });   // no real notification can leave this file
/** The contract's finite words, written out here (not imported) so this file also runs against the base. */
const REASONS = ['no_focus', 'typeahead_unsupported', 'readback_mismatch', 'other'];

/* ------------------------------------------------------------ fixture */

const BOUNDS = { left: 0, top: 0, width: 1200, height: 900 };
let state, log;
const note = e => log.push(e);
const target = id => ({ tabId: id, windowId: 7, chromePid: 42, cgWindow: 70, tabActive: true, minimized: false,
  bounds: { ...BOUNDS }, url: `https://shop.test/t${id}`, title: `t${id}` });
/** A page dialog as the bridge reports it (D's native binding: identity.tabId). */
const DIALOG = (tabId, extra = {}) => ({ ok: true, known: true, open: true, surface: 'js_dialog', attached: true,
  title: 'Fixture page says', texts: ['Fixture alert'], buttons: ['OK'], hasField: false, complete: true, origin: null,
  identity: { version: 1, tabId, windowId: 7, chromePid: 42, cgWindow: 70, dialogCgWindow: 90, token: 'd'.repeat(64) },
  inputDelivery: 'not_sent', stage: 'dialog_inspect', ...extra });
const UNKNOWN_MENU = { ok: true, known: false };   // e.g. Chrome not frontmost (chromectl.swift's no-cache probe)
function page(kind, vars, tab) {
  const t = target(tab == null ? 10 : Number(tab));
  if (kind === 'block') return { ok: true, blocked: null, target: t };
  if (kind === 'locate') return { bounds: t.bounds, view: { innerWidth: 1200, innerHeight: 800, outerWidth: 1200, outerHeight: 900 },
    aim: { x: 100, y: 112 }, rect: { x: 10, y: 100, width: 200, height: 24 }, visible: { x: 10, y: 100, width: 200, height: 24 },
    hitOk: true, chain: [], tag: 'select', target: t };
  if (kind === 'ack') return { ok: true, armed: true, target: t };
  if (kind === 'native-select') return { ok: true, nativeSelect: false, hasFocus: true, target: t };
  if (kind === 'read') return { ok: true, target: t, text: `Readable fixture ${t.tabId}`, hint: '', count: 1, opaque: 0, visibility: 'visible', outline: [] };
  if (kind === 'select') {
    const s = state.select;
    if (vars.MODE === 'plan') return { ok: true, index: 1, text: 'B', value: 'b', current: 0, total: 2,
      typeahead: s.typeahead ?? 'b', focused: s.focused ?? true, hasFocus: s.hasFocus ?? true };
    if (vars.MODE === 'check') return s.checkFail ? { ok: true, fail: s.checkFail } : { ok: true, index: 1, text: 'B', value: 'b',
      current: s.selected ? 1 : 0, total: 2, selected: !!s.selected, focused: true };
  }
  throw new Error(`unexpected page script ${kind}`);
}
function fakeBridge() {
  const fake = Object.fromEntries(idx.__bridgeKeysForTests().map(k => [k, async () => { throw new Error(`B.${k} reached in small5 test`); }]));
  return Object.assign(fake, {
    pageDialog: async () => {
      note('dialog probe');
      if (state.dialogError) throw Object.assign(new bridge.BridgeError(state.dialogError, '❌ fixture: dialog state unknown'),
        { stage: 'dialog_inspect', inputDelivery: 'not_sent' });
      return state.dialog ?? { ok: true, known: true, open: false };
    },
    axMenuState: async () => { note('menu state'); return state.menu ?? { ok: true, known: true, menuOpen: false }; },
    keepAwake: () => () => {},
    ensureScreenAwake: async () => { note('screen check'); return state.screen ? state.screen() : { locked: false, displays: 1, woke: false }; },
    axInput: async ({ point } = {}) => {
      note(point === undefined ? 'ax probe (menu)' : 'ax probe');
      // A native popup blocks Chrome's Apple Events, so window reads fail from here on (as live; test/input-budget.test.mjs).
      if (state.nativePopup) state.infoThrows = true;
      return { ok: true, pid: 42, expectedWindow: 70, frontmost: true, windowMatches: true, nodeFound: true, documentToken: 'doc1',
        focusedDocumentToken: 'doc1', menuOpen: !!state.menuOpen, menuState: state.menuOpen ? 'open' : 'closed',
        nativeMenuOpen: !!state.menuOpen, nativePopup: !!state.nativePopup, blocker: null };
    },
    pageScript: async (kind, vars = {}) => `fakePage(${JSON.stringify(kind)}, ${JSON.stringify(vars)})`,
    evalInPage: async (src, tab) => {
      const kinds = [...src.matchAll(/fakePage\("([\w-]+)"/g)].map(m => m[1]);
      note(`eval ${kinds.join('+')}`);
      if (kinds.includes('select') && state.selectThrows) {
        throw Object.assign(new bridge.BridgeError('select_failed', '❌ fixture select error'), { selectFailReason: state.selectThrows });
      }
      return JSON.parse(vm.runInNewContext(src, { fakePage: (k, v) => JSON.stringify(page(k, v, tab)) }));
    },
    pageContentRect: async () => ({ ok: false }),
    chromeInfo: async tab => {
      if (state.infoThrows) throw Object.assign(new Error('chromectl: no window (fixture)'), { code: 'chrome_error' });
      return target(tab == null ? 10 : Number(tab));
    },
    listTabs: async () => ({ ok: true, frontmost: 'Google Chrome', chromePid: 42, windows: [{ id: 7, index: 1, minimized: false, mode: 'normal',
      tabs: [10, 11].map(id => ({ id, url: target(id).url, title: `t${id}`, active: id === 10 })) }] }),
    openInputSession: async () => {
      note('open session');
      let held = false;
      return {
        request: async req => {
          note(`session ${req.op}`);
          // TAKE8: a hold refused by a retried-in-place code (the user_busy wait it stood for is gone).
          if (req.op === 'hold' && state.holdError) return { ok: false, ...state.holdError };
          if (req.op === 'hold') { held = true; return { ok: true, epoch: 1, pointer: { x: 10, y: 20 }, heldAt: Date.now() }; }
          if (req.op === 'recordNativeScene') return { ok: true, epoch: 1, restoreToken: 'r'.repeat(64) };
          if (req.op === 'routed') return { ok: true, allToChrome: true, ms: 1 };
          if (req.op === 'veil') return { ok: true, held, takeover: { active: held } };
          if (req.op === 'type') return { ok: true, epoch: 1, typed: [...req.text].length, postedInput: req.text.length };
          return { ok: true, epoch: 1, operationId: req.operationId, stages: [], inputDelivery: req.op === 'nativeChrome' ? 'sent' : undefined,
            inputMonitor: true, takeover: { active: held }, ...(req.op === 'warp' ? { verified: true, warped: req.to } : {}) };
        },
        close: async () => { note('session close'); held = false; return { ok: true, takeover: { active: false, swallowedKeys: 0, swallowedPointer: 0 } }; },
      };
    },
    snapshotScene: async () => ({ appPid: 99, chromeWindow: 7, chromeTab: 10 }),
    restoreScene: async (_scene, options) => { await options.native({ kind: 'restoreScene' }, { policy: 'restore' }); return { ok: true, appFrontmost: true }; },
    activateChrome: async (id, hint, opts) => {
      note(`native activate ${id}`);
      await opts.native({ kind: 'activate', tabId: id, windowId: hint?.windowId ?? 7 });
      return { ok: true, targetOnTop: true, ...target(id), frontmostPid: 42, keyWindowIsTarget: true,
        geometry: { mode: 'fit-current', beforeBounds: { ...BOUNDS }, displayId: 1, branch: 'usable', changed: false, possiblyChanged: false } };
    },
    selectTab: async (id, o) => { await o.native({ kind: 'selectTab', tabId: id, windowId: o.windowId }); return { ok: true, ...target(id), changed: false }; },
    openNavigationObserver: async () => ({ startedAt: Date.now(), untouched: async () => true, close: async () => {} }),
    capturePageContent: async () => { note('capture'); return { data: 'iVBORw0KGgo=', width: 1000, height: 800, fullWidth: 1000, fullHeight: 800,
      fullPath: '/fixture/no-real-image.png', rect: { x: 100, y: 60, w: 1000, h: 800 }, dispose: async () => {} }; },
    cgevent: async args => {
      if (args[0] === 'displays') return { ok: true, displays: state.displays, locked: false, displaysAsleep: false };
      if (args[0] === 'mousepos') return { x: 10, y: 20 };
      if (args[0] === 'windowsat') return { windows: [] };
      if (args[0] === 'escape-menu') { note('escape-menu'); state.menuOpen = false; return { ok: true }; }
      if (args[0] !== 'idle') throw new Error(`B.cgevent ${args[0]} reached in small5 test`);
      note('idle');
      return state.busy ? { ok: true, idle: 0, keyIdle: 0, held: [] } : { ok: true, idle: 100, keyIdle: 100, held: [], clickIdle: 100 };
    },
  });
}
async function world(o = {}) {
  for (const t = Date.now(); idx.__taskHoldForTests() && Date.now() - t < 3000;) await sleep(20);
  assert.equal(idx.__taskHoldForTests(), null, 'a job hold leaked from the previous case');
  idx.__resetPanelTaskForTests(); idx.__resetLedgerForTests(); idx.__resetNativeTargetsForTests(); idx.__resetShotsForTests();
  idx.__setCallBudgetForTests(100_000);
  idx.__setRetryForTests({ maxMs: 20_000, pauseMs: 50 });
  S.writeSettings({ inputMode: 'auto', inputSpeed: 1 });
  state = { menuOpen: false, nativePopup: false, displays: [], busy: false, select: {}, ...o };
  log = [];
  idx.__setBridgeForTests(fakeBridge());
  await rm(TAB_DIR, { recursive: true, force: true });
  await rm(LOCK, { recursive: true, force: true });
  await T.registerTab(10, target(10).url, { windowId: 7, agentName: 'small5-test' });
  await rm(ACTIVITY, { force: true });
}
/** r1 (Codex QA A1): the watchdog is a hang guard, never a verdict. A call still running at its limit throws
 * WatchdogTimeout; the runner prints `TIMEOUT  [kind] name:` (never a FAIL line), runs no further case and exits 124, which
 * runs/SMALL5/rerun.sh does not accept as RED. SMALL5_WATCHDOG_MS=<ms> shortens every watchdog (rerun.sh's proof that it fires). */
class WatchdogTimeout extends Error {}
const WATCHDOG_MS = Number(process.env.SMALL5_WATCHDOG_MS) > 0 ? Number(process.env.SMALL5_WATCHDOG_MS) : null;
async function within(promise, ms, label) {
  const limit = WATCHDOG_MS ?? ms, TIMED_OUT = Symbol('timed_out');
  let timer;
  const r = await Promise.race([promise, new Promise(res => { timer = setTimeout(res, limit, TIMED_OUT); })]);
  clearTimeout(timer);
  if (r === TIMED_OUT) throw new WatchdogTimeout(`${label}: still running after ${limit} ms (watchdog)`);
  return r;
}
/** Input requests and native writes: the hold, any key/click/typing, an activation, the menu Esc. */
const INPUT = /^(session (hold|click|key|type|paste|wheel|move|nativeChrome)|native activate|escape-menu)/;
/** One production callTool: what the agent read, the receipt, the activity row, and what reached the fake bridge. */
async function run(name, args, limit = 20_000) {
  const mark = log.length, started = Date.now();
  const r = await within(idx.callTool({ params: { name, arguments: args } }, {}), limit, `${name} ${JSON.stringify(args)}`);
  const at = Date.now();
  const rows = (await readFile(ACTIVITY, 'utf8').catch(() => '')).split('\n').filter(Boolean).map(l => JSON.parse(l));
  const calls = log.slice(mark);
  return { text: r.content.filter(c => c.type === 'text').map(c => c.text).join('\n'), isError: !!r.isError,
    error: r.structuredContent?.error || null, ms: at - started, at, row: rows.at(-1) ?? null, rows: rows.length, calls,
    evals: calls.filter(e => e.startsWith('eval ')).length, inputs: calls.filter(e => INPUT.test(e)), image: r.content.some(c => c.type === 'image') };
}
const said = r => `${r.isError ? r.error?.code : 'ok'} after ${r.ms} ms; receipt ${JSON.stringify(r.error)}; row ${JSON.stringify(r.row &&
  { code: r.row.code, inputDelivery: r.row.inputDelivery, selectFailReason: r.row.selectFailReason })}; ${r.evals} eval(s); inputs [${r.inputs}]`;
/** No key, no lock work, no page eval; the dialog read came first and the menu was never probed. */
function noTouch(r, label) {
  assert.equal(r.evals, 0, `${label}: page evals: ${r.calls}`);
  assert.deepEqual(r.inputs, [], `${label}: input or native writes: ${r.calls}`);
  assert.equal(r.calls.includes('open session'), false, `${label}: an input session was opened: ${r.calls}`);
  assert.equal(r.calls[0], 'dialog probe', `${label}: the dialog state was not read first: ${r.calls}`);
  assert.equal(r.calls.some(e => e === 'menu state' || e === 'ax probe (menu)'), false, `${label}: the menu was probed: ${r.calls}`);
}
/** A fresh native identity for tab 10 (a key refused because a native popup is open caches it, as test/input-budget.test.mjs). */
async function cacheNativeTarget() {
  state.nativePopup = true;
  const first = await run('press_key', { tab: 10, key: 'enter' });
  assert.equal(first.error?.code, 'use_select_option', first.text);
  Object.assign(state, { nativePopup: false, infoThrows: false });
}
const holdLockElsewhere = async () => {
  await mkdir(LOCK, { recursive: true });
  await writeFile(path.join(LOCK, 'owner.json'), JSON.stringify({ pid: process.ppid, since: Date.now(), label: 'other agent', token: 'other-token' }));
};

const cases = [];
const add = (kind, name, label, fn) => cases.push({ kind, name, label, fn });
const evidence = [];

/* ------------------------------------------------------------ 1. press_key Escape with a page dialog open */

add('new', 'esc-dialog-own', 'a dialog on this agent\'s own tab, menu state unknown (with and without a tab): D\'s page_dialog naming the tab and answer_dialog(tab=10); 0 keys, 0 evals, no menu probe', async () => {
  await world({ dialog: DIALOG(10), menu: UNKNOWN_MENU });
  const r = await run('press_key', { tab: 10, key: 'escape' });
  evidence.push(`esc-dialog-own: ${said(r)}`);
  assert.equal(r.error?.code, 'page_dialog', r.text);
  assert.match(r.text, /标签 10 开着对话框/);
  assert.match(r.text, /answer_dialog（tab=10，/);
  assert.doesNotMatch(r.text, /系统菜单|按 Esc/, 'menu-recovery advice with a page dialog open');
  noTouch(r, 'own');
  assert.equal(r.row?.code, 'page_dialog');
  // No tab given: Chrome's current tab (10, an agent tab of this session) is the call's target, as in D.
  await world({ dialog: DIALOG(10), menu: UNKNOWN_MENU });
  const n = await run('press_key', { key: 'escape' });
  assert.equal(n.error?.code, 'page_dialog', n.text);
  assert.match(n.text, /answer_dialog（tab=10，/);
  noTouch(n, 'own, no tab');
});

add('new', 'esc-dialog-other-agent', 'a dialog on another agent\'s tab: page_dialog says it is another agent\'s tab and never advises answering it; 0 keys, 0 evals', async () => {
  await world({ dialog: DIALOG(11), menu: UNKNOWN_MENU });
  await T.registerTab(11, target(11).url, { windowId: 7, ownerPid: process.ppid, agentName: 'another agent' });
  const r = await run('press_key', { tab: 10, key: 'escape' });
  evidence.push(`esc-dialog-other-agent: ${said(r)}`);
  assert.equal(r.error?.code, 'page_dialog', r.text);
  assert.match(r.text, /对话框在标签 11（另一个 agent 的标签），不是你的标签/);
  assert.match(r.text, /不要替它按按钮/);
  assert.doesNotMatch(r.text, /answer_dialog/, 'advised answering another agent\'s dialog');
  noTouch(r, 'another agent');
});

add('new', 'esc-dialog-user', 'a dialog on the user\'s tab (taken over, or no record and not the target): page_dialog says it is the user\'s and never advises answering it; 0 keys, 0 evals', async () => {
  for (const kind of ['taken-over', 'no-record']) {
    await world({ dialog: DIALOG(12), menu: UNKNOWN_MENU });
    if (kind === 'taken-over') { await T.registerTab(12, target(12).url, { windowId: 7, agentName: 'small5-test' }); await T.markTakenOver(12, 'user_viewing'); }
    const r = await run('press_key', { tab: 10, key: 'escape' });
    evidence.push(`esc-dialog-user (${kind}): ${said(r)}`);
    assert.equal(r.error?.code, 'page_dialog', `${kind}: ${r.text}`);
    assert.match(r.text, /对话框在标签 12（用户的标签），不是你的标签/, kind);
    assert.doesNotMatch(r.text, /answer_dialog/, `${kind}: advised answering the user's dialog`);
    noTouch(r, kind);
  }
});

add('new', 'esc-dialog-unknown-owner', 'a dialog whose owner cannot be read (unreadable record; no tab and Chrome\'s current tab unknown): D\'s generic page_dialog, no tab named; 0 keys, 0 evals', async () => {
  await world({ dialog: DIALOG(14), menu: UNKNOWN_MENU });
  await mkdir(TAB_DIR, { recursive: true });
  await writeFile(path.join(TAB_DIR, '14.json'), '{ not json');
  const r = await run('press_key', { tab: 10, key: 'escape' });
  evidence.push(`esc-dialog-unknown-owner (record): ${said(r)}`);
  assert.equal(r.error?.code, 'page_dialog', r.text);
  assert.match(r.text, /对话框开着时网页读不了也点不了；用 answer_dialog（button 写按钮上的字）选一个/);
  assert.doesNotMatch(r.text, /标签 14|answer_dialog（tab=/);
  noTouch(r, 'unknown record');
  await world({ dialog: DIALOG(15), menu: UNKNOWN_MENU, infoThrows: true });
  const n = await run('press_key', { key: 'escape' });
  evidence.push(`esc-dialog-unknown-owner (no tab): ${said(n)}`);
  assert.equal(n.error?.code, 'page_dialog', n.text);
  assert.doesNotMatch(n.text, /标签 15|answer_dialog（tab=/);
  noTouch(n, 'unknown current tab');
});

add('new', 'esc-dialog-task-hold', 'a task_plan keeps its hold (TASK_HOLD branch), a dialog on the own tab, menu state unknown: page_dialog, not 「任务仍持有键盘鼠标」; 0 keys, 0 evals', async () => {
  await world({});
  try {
    const plan = await idx.callTool({ params: { name: 'task_plan', arguments: { task: 'small5 job' } } }, {});
    assert.ok(!plan.isError, JSON.stringify(plan.content));
    const ok = await run('press_key', { tab: 10, key: 'enter' });
    assert.equal(ok.isError, false, ok.text);
    assert.notEqual(idx.__taskHoldForTests(), null, 'the plan did not keep its hold');
    Object.assign(state, { dialog: DIALOG(10), menu: UNKNOWN_MENU });
    const r = await run('press_key', { tab: 10, key: 'escape' });
    evidence.push(`esc-dialog-task-hold: ${said(r)}`);
    assert.equal(r.error?.code, 'page_dialog', r.text);
    assert.match(r.text, /answer_dialog（tab=10，/);
    assert.doesNotMatch(r.text, /任务仍持有键盘鼠标/);
    noTouch(r, 'task hold');
  } finally {
    state.dialog = null;
    await idx.callTool({ params: { name: 'task_plan', arguments: { done: true } } }, {});
  }
});

add('new', 'esc-dialog-cached', 'a fresh native identity and an open native menu, with a dialog on the own tab: page_dialog before the lock; no menu Esc', async () => {
  await world({});
  await cacheNativeTarget();
  Object.assign(state, { menuOpen: true, dialog: DIALOG(10) });
  const r = await run('press_key', { tab: 10, key: 'escape' });
  evidence.push(`esc-dialog-cached: ${said(r)}`);
  assert.equal(r.error?.code, 'page_dialog', r.text);
  assert.equal(r.calls.includes('escape-menu'), false, 'an Esc was sent with a page dialog open');
  noTouch(r, 'cached');
});

add('new', 'esc-chrome-popup', 'an unclassified Chrome popup above the page (PERM1 surface browser): chrome_popup_unknown as on the ordinary path, not_sent; 0 keys, 0 evals', async () => {
  await world({ dialog: DIALOG(10, { surface: 'browser', attached: false }), menu: UNKNOWN_MENU });
  const r = await run('press_key', { tab: 10, key: 'escape' });
  evidence.push(`esc-chrome-popup: ${said(r)}`);
  assert.equal(r.error?.code, 'chrome_popup_unknown', r.text);
  assert.equal(r.error?.inputDelivery, 'not_sent');
  assert.match(r.text, /不要用 Esc 或回车去关它/);
  noTouch(r, 'popup');
});

add('guard', 'esc-probe-failure-unchanged', 'a failed dialog probe proves nothing: with a fresh identity and a real native menu the recovery still sends its one Esc', async () => {
  await world({});
  await cacheNativeTarget();
  Object.assign(state, { menuOpen: true, dialogError: 'dialog_probe_unknown' });
  const r = await run('press_key', { tab: 10, key: 'escape' });
  evidence.push(`esc-probe-failure-unchanged: ${said(r)}`);
  assert.equal(r.isError, false, r.text);
  assert.match(r.text, /已发送一次 Esc，并确认原生菜单关闭/);
  assert.equal(r.calls[0], 'dialog probe');
  assert.equal(r.calls.filter(e => e === 'escape-menu').length, 1);
  assert.equal(r.evals, 0);
});

add('kept', 'esc-no-dialog-unchanged', 'no page dialog: menu state unknown → native_recovery_unavailable; a real native menu → one Esc; a failed dialog probe on the ordinary path still fails closed (0 evals)', async () => {
  await world({ menu: UNKNOWN_MENU });
  const a = await run('press_key', { tab: 10, key: 'escape' });
  evidence.push(`esc-no-dialog-unchanged (unknown menu): ${said(a)}`);
  assert.equal(a.error?.code, 'native_recovery_unavailable', a.text);
  assert.deepEqual(a.inputs, []); assert.equal(a.evals, 0);
  await world({});
  await cacheNativeTarget();
  state.menuOpen = true;
  const b = await run('press_key', { tab: 10, key: 'escape' });
  evidence.push(`esc-no-dialog-unchanged (real menu): ${said(b)}`);
  assert.match(b.text, /已发送一次 Esc，并确认原生菜单关闭/);
  assert.equal(b.calls.filter(e => e === 'escape-menu').length, 1);
  await world({ dialogError: 'dialog_probe_unknown' });
  const c = await run('press_key', { tab: 10, key: 'escape' });
  evidence.push(`esc-no-dialog-unchanged (probe unknown, menu closed): ${said(c)}`);
  assert.equal(c.error?.code, 'dialog_probe_unknown', c.text);
  assert.equal(c.evals, 0); assert.deepEqual(c.inputs, []);
});

/* ------------------------------------------------------------ 2. the server instructions */

// TEXT7 (contracts-batch7.md "TEXT7 scope" item 4): upload_file is named too (the sentence is src/peers.js INPUT_TOOL_NAMES).
// CATALOG1 (§8.1): and site_flow, the twelfth.
const ONE_AT_A_TIME = 'Send input calls (click, click_at, type_text, press_key, select_option, scroll, hover, upload_file, open_tab, close_tab, answer_dialog, site_flow) ' +
  'one at a time and read each receipt before the next; read-only calls (list_tabs, read_page, screenshot) may run in parallel.';
const ROUTE1 = 'If the user asks you to work on a page they already have open, to collaborate on their visible page, or to use their own Chrome, ' +
  'use MyChrome on that exact tab. This takes precedence over every route below.';
add('new', 'instruction-one-input', 'every peer combination: the one-input-at-a-time sentence once, naming the twelve input tools (TEXT7: upload_file; CATALOG1: site_flow) and the three read-only tools; ROUTE1\'s clause still first; the lock sentence kept', async () => {
  const FIELDS = [['playwrightMcp', [], ['Claude Code', 'Codex']], ['playwrightExtension', false, true], ['devtoolsMcp', [], ['Cursor']],
    ['playwrightLib', false, true], ['claudeInChrome', false, true], ['codexExtension', false, true]];
  let n = 0;
  for (let i = 0; i < 1 << FIELDS.length; i++) {
    const r = P.routingInstructions(Object.fromEntries(FIELDS.map(([k, off, on], j) => [k, (i >> j) & 1 ? on : off])));
    assert.equal(r.split(ONE_AT_A_TIME).length - 1, 1, `combination ${i}: the sentence is not there exactly once\n${r}`);
    assert.ok(r.indexOf(ROUTE1) >= 0 && r.indexOf(ROUTE1) < r.indexOf(ONE_AT_A_TIME), `combination ${i}: ROUTE1's clause moved`);
    assert.ok(r.includes('read-only calls (list_tabs, read_page, screenshot) may run in parallel. No input lock:'), `combination ${i}`);   // WORDING1 wording (TRIM2: "They take no input lock:")
    n++;
  }
  const s = idx.serverInstructions({ home: path.join(tmp, 'no-peers'), execPath: '/nonexistent/node' });
  assert.equal(s.split(ONE_AT_A_TIME).length - 1, 1, 'serverInstructions');
  // Every tool the sentence names exists, and the read-only three are not the ones that queue (src/index.js ORDINARY_WRITES).
  const names = new Set(idx.__toolsForTests().map(t => t.name));
  for (const t of ['click', 'click_at', 'type_text', 'press_key', 'select_option', 'scroll', 'hover', 'upload_file', 'open_tab', 'close_tab', 'answer_dialog',
    'list_tabs', 'read_page', 'screenshot']) assert.ok(names.has(t), t);
  evidence.push(`instruction-one-input: ${n} combinations; instructions ${s.length} characters`);
});

add('kept', 'read-tools-no-lock', 'the input lock held by another process: list_tabs, read_page and screenshot complete at once (no lock wait); control: press_key waits and refuses at its budget', async () => {
  await world({ displays: [{ id: 1 }] });
  idx.__setCallBudgetForTests(3000);
  await holdLockElsewhere();
  try {
    for (const [name, args] of [['list_tabs', {}], ['read_page', { tab: 10 }], ['screenshot', { tab: 10, image: true, ocr: false }]]) {
      const r = await run(name, args, 3000);
      evidence.push(`read-tools-no-lock ${name}: ${r.isError ? r.error?.code : 'ok'} after ${r.ms} ms`);
      assert.equal(r.isError, false, `${name}: ${r.text}`);
      assert.ok(r.ms < 1000, `${name}: took ${r.ms} ms with the lock held elsewhere`);
      assert.deepEqual(r.inputs, [], name);
    }
    const k = await run('press_key', { tab: 10, key: 'enter' }, 6000);
    evidence.push(`read-tools-no-lock press_key control: ${said(k)}`);
    assert.equal(k.error?.code, 'call_deadline', k.text);
    assert.ok(k.ms >= 1500, `press_key did not wait for the lock: ${k.ms} ms`);
  } finally { await rm(LOCK, { recursive: true, force: true }); }
});

/* ------------------------------------------------------------ 3. a locked screen */

const LOCKED = () => ({ locked: true, displays: 1, woke: false });
add('new', 'screen-locked-refusal', 'a locked screen past the Secure Input / lock retry window: screen_locked with inputDelivery not_sent on the receipt and the row, no input; open_tab too', async () => {
  await world({ screen: LOCKED });
  idx.__setRetryForTests({ maxMs: 300, pauseMs: 20 });   // the retry window min(SECURE_WAIT_MS, maxMs) ends first
  const r = await run('press_key', { tab: 10, key: 'enter' });
  evidence.push(`screen-locked-refusal press_key: ${said(r)}; ${r.calls.filter(e => e === 'screen check').length} screen checks`);
  assert.equal(r.error?.code, 'screen_locked', r.text);
  assert.match(r.text, /此前已自动重试 \d+ 次/, 'the exhaustion is the retried error itself');
  assert.equal(r.error?.inputDelivery, 'not_sent', 'receipt');
  assert.equal(r.row?.inputDelivery, 'not_sent', 'row');
  assert.ok(r.calls.filter(e => e === 'screen check').length >= 2, 'not retried');
  assert.deepEqual(r.inputs, []); assert.equal(r.evals, 0);
  await world({ screen: LOCKED });
  const o = await run('open_tab', { url: 'https://shop.test/new', why: 'user_asked' });
  evidence.push(`screen-locked-refusal open_tab: ${said(o)}`);
  assert.equal(o.error?.code, 'screen_locked', o.text);
  assert.equal(o.error?.inputDelivery, 'not_sent'); assert.equal(o.row?.inputDelivery, 'not_sent');
  assert.deepEqual(o.inputs, []);
});

add('new', 'screen-unknown-asleep', 'displays that stay dark, an unreadable or malformed screen state: displays_asleep / screen_state_unknown with not_sent on the receipt and the row, no input', async () => {
  for (const [label, screen, code] of [
    ['asleep', () => ({ locked: false, displays: 0, woke: false }), 'displays_asleep'],
    ['unreadable', () => { throw new Error('display probe unavailable (fixture)'); }, 'screen_state_unknown'],
    ['malformed', () => ({ displays: 1 }), 'screen_state_unknown']]) {
    await world({ screen });
    const r = await run('press_key', { tab: 10, key: 'enter' });
    evidence.push(`screen-unknown-asleep (${label}): ${said(r)}`);
    assert.equal(r.error?.code, code, `${label}: ${r.text}`);
    assert.equal(r.error?.inputDelivery, 'not_sent', `${label}: receipt`);
    assert.equal(r.row?.inputDelivery, 'not_sent', `${label}: row`);
    assert.deepEqual(r.inputs, [], label); assert.equal(r.evals, 0, label);
  }
});

add('kept', 'screen-locked-budget', 'HI1: a screen locked for the whole lock-wait window (finite here: 6 s, longer than the 4 s budget) ends within the call budget: call_deadline, not_sent on the receipt and the row, no input, nothing after the return', async () => {
  // r1 (Codex QA A1): the lock wait's retry window, min(SECURE_WAIT_MS, RETRY.maxMs), is finite and outlasts the budget, so
  // without the budget gate the call still settles on its own (screen_locked after WINDOW) and the finite assertions below
  // fail; the watchdog (WINDOW + 4 s) only guards against a hang and can never produce this case's FAIL line.
  const BUDGET = 4000, WINDOW = 6000;
  assert.ok(WINDOW > BUDGET, 'fixture: the retry window must outlast the budget');
  await world({ screen: LOCKED });
  idx.__setCallBudgetForTests(BUDGET);
  idx.__setRetryForTests({ maxMs: WINDOW, pauseMs: 50 });
  const r = await run('press_key', { tab: 10, key: 'enter' }, WINDOW + 4000);
  const checks = r.calls.filter(e => e === 'screen check').length;
  evidence.push(`screen-locked-budget: ${said(r)}; ${checks} screen checks`);
  assert.equal(r.error?.code, 'call_deadline', `ended with ${r.error?.code} after ${r.ms} ms, not the budget's call_deadline: ${r.text}`);
  assert.ok(r.ms < BUDGET, `returned after ${r.ms} ms (budget ${BUDGET})`);
  assert.match(r.text, /锁屏结束/);
  assert.equal(r.error?.inputDelivery, 'not_sent'); assert.equal(r.row?.inputDelivery, 'not_sent');
  assert.ok(checks >= 2, 'the lock was not waited for');
  assert.deepEqual(r.inputs, []); assert.equal(r.evals, 0);
  const n = log.length;
  await sleep(500);
  assert.deepEqual(log.slice(n), [], 'the call ran on after it returned');
});

add('kept', 'retry-replacement', 'the retry-exhaustion replacement error (index.js persist: a retried wait past RETRY.maxMs) keeps not_sent on the receipt and the row', async () => {
  // TAKE8: user_busy (the hands-off wait) is gone; a hold the input guard refuses (guard_not_frontmost, retried in place)
  // stands in for a retried wait past RETRY.maxMs.
  await world({ holdError: { error: 'guard', why: 'not_frontmost' } });
  idx.__setRetryForTests({ maxMs: 300, pauseMs: 20 });
  const r = await run('press_key', { tab: 10, key: 'enter' });
  evidence.push(`retry-replacement: ${said(r)}`);
  assert.equal(r.error?.code, 'guard_not_frontmost', r.text);
  assert.match(r.text, /重试等待 \d+ 秒后仍未发送输入/);
  assert.equal(r.error?.inputDelivery, 'not_sent'); assert.equal(r.row?.inputDelivery, 'not_sent');
  assert.deepEqual(r.inputs.filter(e => e !== 'session hold'), []);   // the refused holds took nothing over
});

/* ------------------------------------------------------------ 4. select_failed's reason */

add('new', 'select-reasons', 'each real branch of select_option\'s keyboard path that ends in select_failed: its selectFailReason on the receipt and the row; the message and the keys sent unchanged', async () => {
  for (const [reason, select, typed] of [
    ['no_focus', { focused: false }, 0],
    ['typeahead_unsupported', { typeahead: '中文' }, 0],
    ['readback_mismatch', { selected: false }, 1],
    ['other', { checkFail: 'stale_marker' }, 1]]) {
    await world({ select });
    const r = await run('select_option', { tab: 10, marker: 1, option: 'B' });
    evidence.push(`select-reasons (${reason}): ${said(r)}`);
    assert.equal(r.error?.code, 'select_failed', `${reason}: ${r.text}`);
    assert.match(r.text, /键盘未确认把下拉框 \[1\] 选成「B」，没有改用网页脚本/, reason);
    assert.equal(r.error?.selectFailReason, reason, `${reason}: receipt ${JSON.stringify(r.error)}`);
    assert.equal(r.row?.selectFailReason, reason, `${reason}: row ${JSON.stringify(r.row)}`);
    assert.equal(r.calls.filter(e => e === 'session type').length, typed, `${reason}: keys typed ${r.calls}`);
  }
  // The success path and another refusal carry no reason.
  await world({ select: { selected: true } });
  const ok = await run('select_option', { tab: 10, marker: 1, option: 'B' });
  assert.equal(ok.isError, false, ok.text);
  assert.equal('selectFailReason' in (ok.row || {}), false);
});

add('guard', 'select-unknown-dropped', 'an unknown selectFailReason never reaches the receipt or the row (activityRecord and the receipt each keep only the finite words)', async () => {
  for (const bad of ['Fixture page words', 'no_focus ', 'NO_FOCUS', 'other\n']) {
    await world({ selectThrows: bad });
    const r = await run('select_option', { tab: 10, marker: 1, option: 'B' });
    assert.equal(r.error?.code, 'select_failed', r.text);
    assert.equal('selectFailReason' in (r.error || {}), false, `receipt kept ${JSON.stringify(bad)}: ${JSON.stringify(r.error)}`);
    assert.equal('selectFailReason' in (r.row || {}), false, `row kept ${JSON.stringify(bad)}: ${JSON.stringify(r.row)}`);
    assert.equal(JSON.stringify(r.row).includes('Fixture page words'), false);
  }
  for (const v of REASONS) assert.equal(S.activityRecord({ tool: 'select_option', ok: false, code: 'select_failed', selectFailReason: v }).selectFailReason, v);
  for (const bad of ['bogus', '', null, 1, true, ['no_focus'], { no_focus: 1 }, 'readback_mismatch2']) {
    assert.equal('selectFailReason' in S.activityRecord({ tool: 'select_option', ok: false, code: 'select_failed', selectFailReason: bad }), false, JSON.stringify(bad));
  }
  evidence.push('select-unknown-dropped: 4 production-path unknown values and 8 direct values dropped; the 4 finite words kept');
});

/* ------------------------------------------------------------ run */

let passed = 0, failed = 0, timedOut = 0;
every: for (const kind of ['new', 'guard', 'kept']) {
  for (const c of cases.filter(x => x.kind === kind && (!ONLY || ONLY.includes(x.name)))) {
    try { await c.fn(); passed++; console.log(`  ok    [${kind}] ${c.name}: ${c.label}`); }
    catch (e) {
      if (e instanceof WatchdogTimeout) {
        // A call is still running: no verdict for this case, and the next cases would share its state, so stop here.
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
console.log(`\nsmall5 tests: ${passed} passed, ${failed} failed${timedOut ? `, ${timedOut} watchdog timeout (exit 124)` : ''}.`);
await rm(tmp, { recursive: true, force: true }).catch(() => {});
process.exit(timedOut ? 124 : failed ? 1 : 0);
