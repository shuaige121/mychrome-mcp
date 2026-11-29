#!/usr/bin/env node
/* CLOSE1 (problems-20261101, contracts-batch5.md): the agent can close its own tab.
 *   Goal 1  a close_tab refusal as taken_over carries a finite `takeoverWhy` (settings.js TAKEOVER_WHY) on its activity row
 *           and its receipt (structuredContent.error); any other value is dropped.
 *   Goal 2  a navigation that the task's own input started and that lands after that action's observation is reconciled
 *           with the retained hold's proof (reconcileHeldNavigation) before close_tab discards it: the close succeeds once.
 *           An unhealthy or interrupted hold, user input, a moved tab, a stale proof and a sticky takeover stay refused.
 *   Goal 3  reproduce-first: does a mouse-down in another app turn the agent's own front tab into a sticky user_viewing?
 *           (repro cases pin what the current rule does; no fix: it would need the clicked window's pid.)
 * Production callTool with a fake bridge (as test/notice-refusal.test.mjs, test/stuck-key-clear.test.mjs): real index.js,
 * guard.js, tabs.js, lock.js and settings.js; the helper session, Chrome listings and `cgevent idle` are fakes. No Chrome,
 * no helper process, no input. The tab registry, lock, activity log and settings live in a private temp dir.
 * Kinds: new (the fix), guard (a protection that must stay: refused, nothing sent), kept (existing behaviour), repro (goal 3:
 * what the current rule does). New and guard cases are RED under their targeted mutations in runs/CLOSE1/rerun.sh.
 * CLOSE1_CASE=<name>[,…] runs those cases. */
import './isolate-settings.mjs';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, mkdir, writeFile, readFile, readdir, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';

Error.stackTraceLimit = 50;
const tmp = await mkdtemp(path.join(os.tmpdir(), 'cb-close1-'));
for (const k of Object.keys(process.env)) if (/^(CLAUDE_CODE_|KITTY_)/.test(k) || k === 'CLAUDECODE') delete process.env[k];
Object.assign(process.env, {
  HOME: path.join(tmp, 'home'), TMPDIR: tmp,
  CHROME_BRIDGE_TAB_DIR: path.join(tmp, 'tabs'), CHROME_BRIDGE_LOCK: path.join(tmp, 'lock', 'input.lock'),
  CHROME_BRIDGE_AGENT_STATE: path.join(tmp, 'agent-window.json'), CHROME_BRIDGE_NOTIFY: '0', CHROME_BRIDGE_AGENT_NAME: 'close1-test',
  CHROME_BRIDGE_HABITS: 'off', CHROME_BRIDGE_MENUBAR: '0', CHROME_BRIDGE_LANG: 'zh', CHROME_BRIDGE_WARM: '0', CHROME_BRIDGE_SWEEP: '0',
});
for (const k of ['MYCHROME_FOCUS_BACKEND', 'MYCHROME_FOCUS_CARBON_FLAG', 'MYCHROME_FOCUS_RERAISE', 'CHROME_BRIDGE_RETRY_MAX_MS',
  'CHROME_BRIDGE_CALL_BUDGET_MS', 'CHROME_BRIDGE_IDLE_S', 'CHROME_BRIDGE_IDLE_MAX_MS', 'CHROME_BRIDGE_TAKEOVER',
  'CHROME_BRIDGE_LAUNCHER_PID', 'CGEVENT_DRYRUN', 'CGEVENT_BIN']) delete process.env[k];
await mkdir(path.join(tmp, 'lock'));
await mkdir(process.env.HOME);
await writeFile(process.env.CHROME_BRIDGE_AGENT_STATE, JSON.stringify({ byProfile: { Default: { windowId: 7, name: 'Me' } } }));

const idx = await import('../src/index.js');
const bridge = await import('../src/bridge.js');
const T = await import('../src/tabs.js');
const S = await import('../src/settings.js');
const ACTIVITY = process.env.CHROME_BRIDGE_ACTIVITY;
const ONLY = process.env.CLOSE1_CASE ? process.env.CLOSE1_CASE.split(',') : null;
const sleep = ms => new Promise(r => setTimeout(r, ms));
idx.__recordForTests(true);
idx.__notifyForTests({ send: () => {}, everyMs: 60_000 });   // no real notification can leave this file

/* ------------------------------------------------------------ fixture */

const A = 'https://shop.test/form', B_URL = 'https://shop.test/result';
const BOUNDS = { left: 0, top: 0, width: 1200, height: 900 };
const SENT = ['activate_tab', 'activate_index', 'activate_main', 'activate_raise', 'activate_app']
  .map((stage, i) => ({ sequence: i + 1, stage, entered: true, delivery: 'sent', acknowledged: true }));
const CG = { 7: 70, 8: 71 };
/** Called (synchronously) from that src/index.js function: the fake's hooks act only on the reads it makes. */
const calledFrom = name => new Error().stack.includes(`at ${name} `) || new Error().stack.includes(`at async ${name} `);

let state, log;
const note = e => log.push(e);
const winOf = id => state.win[id] ?? 7;
const target = id => {
  if (!(id in state.urls)) throw new bridge.BridgeError('no_such_tab', `fixture: tab ${id} is gone`);
  const w = winOf(id);
  return { tabId: id, windowId: w, chromePid: 42, cgWindow: CG[w], tabActive: state.activeIn[w] === id, minimized: false,
    bounds: { ...BOUNDS }, url: state.urls[id], title: `t${id}` };
};
/** What `chromectl list` would answer: Chrome's windows (window 7 in front), the front app. */
function listing() {
  const wins = [...new Set([7, ...Object.keys(state.urls).map(id => winOf(Number(id)))])];
  const chrome = state.front === 'chrome';
  return { ok: true, chromePid: 42, frontmost: chrome ? 'Google Chrome' : 'Terminal', frontmostPid: chrome ? 42 : 555,
    windows: wins.map((w, i) => ({ id: w, index: i + 1, minimized: false, mode: 'normal',
      tabs: Object.keys(state.urls).map(Number).filter(id => winOf(id) === w)
        .map(id => ({ id, url: state.urls[id], title: `t${id}`, active: state.activeIn[w] === id })) })) };
}
/** `cgevent idle`: no keys, no motion; clickIdle from the last mouse-down the fixture modelled (any app: the helper cannot tell). */
function idleReply() {
  const clickIdle = state.clickAt == null ? 1000 : Math.max(0, (Date.now() - state.clickAt) / 1000);
  return { ok: true, idle: 100, keyIdle: 100, held: [], clickIdle };
}
function page(kind, vars, tab) {
  const t = target(tab == null ? 10 : Number(tab));
  if (kind === 'block') return { ok: true, blocked: null, target: t };
  if (kind === 'native-select') return { ok: true, nativeSelect: false, hasFocus: true, target: t };
  throw new Error(`unexpected page script ${kind}`);
}
function activation(intent, id) {
  const t = target(intent.tabId);
  state.front = 'chrome'; state.activeIn[t.windowId] = t.tabId;   // the activation fronts Chrome and selects the tab
  return { ok: true, inputDelivery: 'sent', stages: SENT, epoch: 1, operationId: id, ...t, tabActive: true, windowIndex: 1,
    frontmost: 'Google Chrome', frontmostPid: 42, waitedMs: 0, targetOnTop: true, keyWindowIsTarget: true, frontmostChanged: false,
    prevFrontPutBack: false, geometry: { mode: 'fit-current', beforeBounds: { ...BOUNDS }, displayId: 1, branch: 'usable', changed: false, possiblyChanged: false } };
}
/** The helper's `status` while held: healthy, unless the case changed a fact (all of them read by reconcileHeldNavigation). */
function statusReply(held) {
  // FIELDFIX1: reconcileHeldTab's status reads count (and fail) as reconcileHeldNavigation's do.
  const fromReconcile = calledFrom('reconcileHeldNavigation') || calledFrom('reconcileHeldTab');
  if (fromReconcile) {
    state.reconcileStatus++;
    note(`reconcile status ${state.reconcileStatus}`);
    if (state.reconcileStatusFails === state.reconcileStatus || state.reconcileStatusFails === 'all') throw new Error('fixture: status read failed');
  }
  return { ok: true, epoch: 1, interrupted: state.interrupted ?? null, inputMonitor: true,
    takeover: { active: held, aborted: false, abortedBy: null, releasedBy: null,
      swallowedKeys: state.swallowedKeys, swallowedPointer: state.swallowedPointer } };
}
function fakeBridge() {
  const fake = Object.fromEntries(idx.__bridgeKeysForTests().map(k => [k, async () => { throw new Error(`B.${k} reached in close1 test`); }]));
  return Object.assign(fake, {
    pageDialog: async () => ({ ok: true, open: false }),
    keepAwake: () => () => {},
    ensureScreenAwake: async () => ({ locked: false, displays: 1, woke: false }),
    axInput: async (o = {}) => {
      const fromReconcile = calledFrom('reconcileHeldNavigation');
      if (fromReconcile) { note('reconcile focus'); await state.onReconcileFocus?.(); }
      return { ok: true, frontmost: state.front === 'chrome', windowMatches: true, nodeFound: true, documentToken: 'doc1',
        focusedDocumentToken: 'doc1', menuOpen: false, nativeMenuOpen: false, nativePopup: false, pid: 42,
        expectedWindow: o.window ?? null, focusedWindow: fromReconcile && state.focusedWindow != null ? state.focusedWindow : (o.window ?? null) };
    },
    pageScript: async (kind, vars = {}) => `fakePage(${JSON.stringify(kind)}, ${JSON.stringify(vars)})`,
    evalInPage: async (src, tab) => JSON.parse(vm.runInNewContext(src, { fakePage: (k, v) => JSON.stringify(page(k, v, tab)) })),
    pageContentRect: async () => ({ ok: false }),
    chromeInfo: async tab => {
      state.infos++;
      await state.onInfo?.(state.infos);
      return target(tab == null ? 10 : Number(tab));
    },
    listTabs: async () => { const l = listing(); state.lastListing = l; return l; },
    openInputSession: async () => {
      let held = false;
      return {
        get interrupted() { return null; },
        request: async req => {
          note(`session ${req.op}${req.op === 'nativeChrome' ? ' ' + req.intent?.kind : ''}`);
          if (req.op === 'hold') { held = true; return { ok: true, epoch: 1, pointer: { x: 10, y: 20 }, heldAt: Date.now() }; }
          if (req.op === 'status') return statusReply(held);
          if (req.op === 'recordNativeScene') return { ok: true, epoch: 1, restoreToken: 'r'.repeat(64) };
          if (req.op === 'nativeChrome' && req.intent?.kind === 'activate') return activation(req.intent, req.operationId);
          if (req.op === 'nativeChrome' && req.intent?.kind === 'closeTab') {
            const id = req.intent.tabId;
            state.closes.push(id);
            delete state.urls[id];
            return { ok: true, epoch: 1, operationId: req.operationId, inputDelivery: 'sent', closed: true, leavePrompt: false,
              stage: 'close_postcheck', stages: [{ sequence: 1, stage: 'close_tab', entered: true, delivery: 'sent', acknowledged: true }] };
          }
          if (req.op === 'veil') return { ok: true, held, takeover: { active: held } };
          if (['click', 'key', 'type', 'paste', 'wheel', 'move'].includes(req.op)) state.inputs.push(req.op);
          return { ok: true, epoch: 1, operationId: req.operationId, stages: [], inputDelivery: req.op === 'nativeChrome' ? 'sent' : undefined,
            inputMonitor: true, takeover: { active: held }, ...(req.op === 'warp' ? { verified: true, warped: req.to } : {}) };
        },
        close: async () => {
          note('session close'); held = false;
          return { ok: true, takeover: { active: false, swallowedKeys: 0, swallowedPointer: 0 } };
        },
      };
    },
    snapshotScene: async () => ({ appPid: 99, chromeWindow: 7, chromeTab: 10 }),
    // The user's scene comes back: their app in front again (Chrome keeps its windows and active tabs).
    restoreScene: async (_scene, options) => {
      await options.native({ kind: 'restoreScene' }, { policy: 'restore' });
      state.front = state.userFront; return { ok: true, appFrontmost: true };
    },
    activateChrome: bridge.activateChrome,
    closeTab: bridge.closeTab,   // production: the guarded native close (nativeWrite through the held session)
    selectTab: async (id, o) => { await o.native({ kind: 'selectTab', tabId: id, windowId: o.windowId }); return { ok: true, ...target(id), changed: false }; },
    openNavigationObserver: async () => ({ startedAt: Date.now(), untouched: async () => true, close: async () => {} }),
    cgevent: async args => {
      if (args[0] === 'displays') return { displays: [] };
      if (args[0] === 'mousepos') return { x: 10, y: 20 };
      if (args[0] === 'windowsat') return { windows: [] };
      if (args[0] !== 'idle') throw new Error(`B.cgevent ${args[0]} reached in close1 test`);
      const r = idleReply(); state.lastIdle = r; return r;
    },
  });
}
/** src/tabs.js sweeps read Chrome through their own bridge seam: the same fake world, never the real chromectl. */
const tabsBridge = () => ({ listTabs: async () => { const l = listing(); state.lastListing = l; return l; },
  closeTab: async () => { throw new Error('a sweep tried to close a tab in close1 test'); },
  cgevent: async args => { if (args[0] !== 'idle') throw new Error(`tabs cgevent ${args[0]}`); const r = idleReply(); state.lastIdle = r; return r; } });
T.__setBridgeForTests(tabsBridge());

async function world(o = {}) {
  for (const t = Date.now(); idx.__taskHoldForTests() && Date.now() - t < 3000;) await sleep(20);
  assert.equal(idx.__taskHoldForTests(), null, 'a job hold leaked from the previous case');
  idx.__resetPanelTaskForTests(); idx.__resetLedgerForTests(); idx.__resetNativeTargetsForTests(); idx.__resetShotsForTests();
  idx.__setTakeoverForTests(true);
  S.writeSettings({ inputMode: 'auto', inputSpeed: 1 });
  await rm(process.env.CHROME_BRIDGE_TAB_DIR, { recursive: true, force: true });
  state = { urls: { 10: A }, win: {}, activeIn: { 7: 10 }, front: 'terminal', userFront: 'terminal', clickAt: null,
    swallowedKeys: 0, swallowedPointer: 0, interrupted: null, focusedWindow: null, reconcileStatus: 0, reconcileStatusFails: null,
    onReconcileFocus: null, onInfo: null, infos: 0, closes: [], inputs: [], lastListing: null, lastIdle: null, ...o };
  log = [];
  idx.__setBridgeForTests(fakeBridge());
  T.__setBridgeForTests(tabsBridge());
  await T.registerTab(10, A, { windowId: 7, agentName: 'close1-test' });
  await rm(ACTIVITY, { force: true });
}
async function run(name, args) {
  const r = await idx.callTool({ params: { name, arguments: args } }, {});
  const rows = (await readFile(ACTIVITY, 'utf8').catch(() => '')).split('\n').filter(Boolean).map(l => JSON.parse(l));
  return { text: r.content.filter(c => c.type === 'text').map(c => c.text).join('\n'), isError: !!r.isError,
    error: r.structuredContent?.error || null, row: rows.at(-1) ?? null };
}
const said = r => `${r.isError ? r.error?.code : 'ok'}; receipt takeoverWhy ${r.error?.takeoverWhy ?? '-'}; row ${JSON.stringify(r.row &&
  { tool: r.row.tool, ok: r.row.ok, code: r.row.code, takeoverWhy: r.row.takeoverWhy, inputDelivery: r.row.inputDelivery })}; closes ${JSON.stringify(state.closes)}`;
/** A plan, one agent press_key (Return) on tab 10 inside it: the retained hold keeps that input's navigation proof. */
async function planAndKey() {
  const plan = await idx.callTool({ params: { name: 'task_plan', arguments: { task: 'close1 job' } } }, {});
  assert.ok(!plan.isError, JSON.stringify(plan.content));
  const key = await run('press_key', { tab: 10, key: 'enter' });
  assert.equal(key.isError, false, key.text);
  const p = idx.__taskHoldForTests()?.pendingNavigation;
  assert.ok(p, 'precondition: the retained hold keeps the pending navigation proof (rememberHeldNavigation)');
  assert.equal(Number(p.tabId), 10); assert.equal(p.expectedUrl, A);
  return p;
}
async function endPlan() { await idx.callTool({ params: { name: 'task_plan', arguments: { done: true } } }, {}); }
/** The page navigates after the input's own observation ended (a delayed response, Codex r2 §1 steps 1–3). */
const navigationLands = (id = 10, url = B_URL) => { state.urls[id] = url; };
/** The delayed URL was not adopted before the close checked it: the close itself saw a URL the agent never recorded and
 * marked the tab sticky url_changed (the guard's own end-of-action URL note may move expectedUrl afterwards; the flag stays). */
async function notAttributed(r, label) {
  assert.equal(r.error?.code, 'taken_over', `${label}: ${said(r)}`);
  assert.equal(r.error?.takeoverWhy ?? (await T.getTab(10)).takenOverWhy, 'url_changed', `${label}: ${said(r)}`);
  const rec = await T.getTab(10);
  assert.equal(rec.takenOver, true, `${label}: not marked`); assert.equal(rec.takenOverWhy, 'url_changed', label);
}
async function refusedNothingSent(r, label) {
  assert.equal(r.isError, true, `${label}: closed: ${r.text}`);
  assert.deepEqual(state.closes, [], `${label}: a close was sent`);
  assert.ok(await T.getTab(10), `${label}: the record was forgotten`);
  assert.equal(r.error?.inputDelivery, 'not_sent', `${label}: ${said(r)}`);
}

const cases = [];
const add = (kind, name, label, fn) => cases.push({ kind, name, label, fn });
const evidence = [];

/* ------------------------------------------------------------ goal 2: delayed navigation, then a direct close */

add('new', 'delayed-nav', 'plan: press_key Return, the page navigates after its observation, then close_tab directly: the held proof is reconciled first and the tab is closed, exactly one close request', async () => {
  await world();
  try {
    await planAndKey();
    navigationLands();
    const r = await run('close_tab', { tab: 10 });
    evidence.push(`delayed-nav: ${said(r)}; ${r.text.split('\n')[0]}`);
    assert.equal(r.isError, false, said(r) + ' ' + r.text);
    assert.match(r.text, /✅ 已关闭 agent 标签 10/);
    assert.deepEqual(state.closes, [10], 'exactly one close request');
    assert.equal(await T.getTab(10), null, 'the record is forgotten once the tab is gone');
    assert.equal(r.row?.ok, true); assert.equal(r.row?.takeoverWhy, undefined);
    assert.ok(log.indexOf('reconcile status 2') < log.indexOf('session nativeChrome closeTab'), log.join(' > '));
    assert.equal(idx.__taskHoldForTests()?.pendingNavigation, undefined, 'the proof is consumed');
    const again = await run('close_tab', { tab: 10 });
    assert.equal(again.isError, true, said(again));
    assert.deepEqual(state.closes, [10], 'this close succeeds once: no second close request');
  } finally { await endPlan(); }
});

add('guard', 'user-pointer', 'the hold swallowed a user click during the navigation (status counts it): not attributed, url_changed refusal, nothing sent', async () => {
  await world();
  try {
    await planAndKey();
    navigationLands(); state.swallowedPointer = 1;
    const r = await run('close_tab', { tab: 10 });
    evidence.push(`user-pointer: ${said(r)}`);
    await refusedNothingSent(r, 'user-pointer');
    await notAttributed(r, 'user-pointer');
  } finally { await endPlan(); }
});

add('guard', 'keyboard', 'keyboard control: no mouse-down since the agent action, but the hold counted user keys: not attributed (mouse-idle evidence is not proof), refused, nothing sent', async () => {
  await world();
  try {
    await planAndKey();
    navigationLands(); state.swallowedKeys = 1; state.clickAt = null;
    const r = await run('close_tab', { tab: 10 });
    evidence.push(`keyboard: ${said(r)}`);
    await refusedNothingSent(r, 'keyboard');
    await notAttributed(r, 'keyboard');
  } finally { await endPlan(); }
});

add('guard', 'input-between-reads', 'healthy before the target/focus reads, user input counted after them (status_after): not attributed, refused, nothing sent', async () => {
  await world({ onReconcileFocus: () => { state.swallowedPointer = 1; } });
  try {
    await planAndKey();
    navigationLands();
    const r = await run('close_tab', { tab: 10 });
    evidence.push(`input-between-reads: ${said(r)}; ${log.filter(e => e.startsWith('reconcile')).join(', ')}`);
    assert.ok(log.includes('reconcile status 2'), 'the second status read happened');
    await refusedNothingSent(r, 'input-between-reads');
    await notAttributed(r, 'input-between-reads');
  } finally { await endPlan(); }
});

// FIELDFIX1: one failed status read is now followed by reconcileHeldTab's own two complete reads (healthy: proof); the guard is
// about a status nobody can read, so every reconciliation status read fails here.
add('guard', 'status-fails', 'failed reconciliation: the hold status cannot be read (by either reconciliation): unknown is not proof, refused, nothing sent', async () => {
  await world({ reconcileStatusFails: 'all' });
  try {
    await planAndKey();
    navigationLands();
    const r = await run('close_tab', { tab: 10 });
    evidence.push(`status-fails: ${said(r)}`);
    assert.ok(log.includes('reconcile status 1'), 'the reconciliation read the status');
    await refusedNothingSent(r, 'status-fails');
    await notAttributed(r, 'status-fails');
  } finally { await endPlan(); }
});

// FIELDFIX1 (deliberate change): reconcileHeldNavigation still refuses a hold whose focused window is elsewhere, but the tab's
// held anchor (reconcileHeldTab) needs no focus: the healthy hold swallowed nothing, so no user input reached Chrome.
add('new', 'focus-elsewhere', 'the focused native window is not the held target window: reconcileHeldNavigation does not attribute; FIELDFIX1\'s held anchor does (healthy hold, nothing swallowed): closed, one close request', async () => {
  await world({ focusedWindow: 71 });
  try {
    await planAndKey();
    navigationLands();
    const r = await run('close_tab', { tab: 10 });
    evidence.push(`focus-elsewhere: ${said(r)}`);
    assert.ok(log.includes('reconcile focus'), 'reconcileHeldNavigation read the focus');
    assert.ok(log.includes('reconcile status 3'), `reconcileHeldTab read the status twice more: ${log.filter(e => e.startsWith('reconcile')).join(', ')}`);
    assert.equal(r.isError, false, said(r) + ' ' + r.text);
    assert.deepEqual(state.closes, [10]);
  } finally { await endPlan(); }
});

add('guard', 'interrupted', 'interrupted hold (status reports an interruption): not attributed; the close refuses, nothing sent', async () => {
  await world();
  try {
    await planAndKey();
    navigationLands(); state.interrupted = { kind: 'key' };
    const r = await run('close_tab', { tab: 10 });
    evidence.push(`interrupted: ${said(r)}`);
    await refusedNothingSent(r, 'interrupted');
  } finally { await endPlan(); }
});

add('guard', 'moved', 'the tab was moved to another window after the input: not attributed, refused, nothing sent', async () => {
  await world();
  try {
    await planAndKey();
    navigationLands(); state.win[10] = 8; state.activeIn[8] = 10;
    const r = await run('close_tab', { tab: 10 });
    evidence.push(`moved: ${said(r)}`);
    await refusedNothingSent(r, 'moved');
  } finally { await endPlan(); }
});

add('guard', 'sticky', 'a genuine sticky takeover (a sweep saw the user on it) stays: the proof never clears it, refused user_viewing, nothing sent', async () => {
  await world();
  try {
    await planAndKey();
    navigationLands();
    await T.markTakenOver(10, 'user_viewing');
    const r = await run('close_tab', { tab: 10 });
    evidence.push(`sticky: ${said(r)}`);
    await refusedNothingSent(r, 'sticky');
    assert.equal(r.error?.code, 'taken_over');
    const rec = await T.getTab(10);
    assert.equal(rec.takenOver, true); assert.equal(rec.takenOverWhy, 'user_viewing');
  } finally { await endPlan(); }
});

add('guard', 'other-tab', 'stale proof: the pending navigation is tab 10\'s; tab 11 (also ours) changed URL: no reconciliation for it, refused url_changed', async () => {
  await world();
  try {
    await T.registerTab(11, 'https://shop.test/other', { windowId: 7, agentName: 'close1-test' });
    state.urls[11] = 'https://shop.test/other';
    await planAndKey();
    navigationLands(11, 'https://shop.test/elsewhere');
    const r = await run('close_tab', { tab: 11 });
    evidence.push(`other-tab: ${said(r)}`);
    assert.equal(r.error?.code, 'taken_over', said(r));
    assert.deepEqual(state.closes, []);
    assert.equal((await T.getTab(11)).takenOverWhy, 'url_changed');
    assert.equal(log.some(e => e.startsWith('reconcile')), false, 'reconciled a proof that is not this tab\'s');
  } finally { await endPlan(); }
});

add('guard', 'hold-ended', 'stale proof: the plan (and its hold) ended before close_tab: nothing to reconcile, refused url_changed', async () => {
  await world();
  await planAndKey();
  await endPlan();
  assert.equal(idx.__taskHoldForTests(), null);
  navigationLands();
  const r = await run('close_tab', { tab: 10 });
  evidence.push(`hold-ended: ${said(r)}`);
  await refusedNothingSent(r, 'hold-ended');
  assert.equal((await T.getTab(10)).takenOverWhy, 'url_changed');
});

add('kept', 'fast-nav', 'kept: a navigation already noted by the action (URL unchanged since): close_tab closes it, one close request', async () => {
  await world();
  try {
    await planAndKey();
    const r = await run('close_tab', { tab: 10 });
    assert.equal(r.isError, false, said(r) + r.text);
    assert.deepEqual(state.closes, [10]);
  } finally { await endPlan(); }
});

/* ------------------------------------------------------------ goal 1: takeoverWhy on the refusal row and receipt */

const why = (r, value, label) => {
  assert.equal(r.error?.code, 'taken_over', `${label}: ${said(r)}`);
  assert.equal(r.row?.code, 'taken_over', `${label}: ${said(r)}`);
  assert.equal(r.error?.takeoverWhy, value, `${label}: receipt: ${said(r)}`);
  assert.equal(r.row?.takeoverWhy, value, `${label}: row: ${said(r)}`);
};

add('new', 'why-url-changed', 'no plan, the user navigated the agent tab: refusal row and receipt say takeoverWhy url_changed', async () => {
  await world();
  navigationLands();
  const r = await run('close_tab', { tab: 10 });
  evidence.push(`why-url-changed: ${said(r)}`);
  why(r, 'url_changed', 'url_changed');
  assert.deepEqual(state.closes, []);
});

add('new', 'why-moved-window', 'no plan, the agent tab was dragged to another window: takeoverWhy moved_window', async () => {
  await world();
  state.win[10] = 8; state.activeIn[8] = 10; state.activeIn[7] = null;
  const r = await run('close_tab', { tab: 10 });
  evidence.push(`why-moved-window: ${said(r)}`);
  why(r, 'moved_window', 'moved_window');
  assert.deepEqual(state.closes, []);
});

add('new', 'why-sticky-flags', 'sticky reasons from the takeover flag: user_viewing (marked by a production list_tabs observation), user_interrupted, navigation_unverified (older builds)', async () => {
  for (const reason of ['user_viewing', 'user_interrupted', 'navigation_unverified']) {
    await world();
    if (reason === 'user_viewing') {
      state.front = 'chrome'; state.clickAt = Date.now() + 5;   // the user clicked the tab Chrome shows in front
      await sleep(10);
      const list = await run('list_tabs', {});
      assert.equal(list.isError, false, list.text);
      assert.equal((await T.getTab(10))?.takenOverWhy, 'user_viewing', 'list_tabs did not mark it');
    } else await T.markTakenOver(10, reason);
    const r = await run('close_tab', { tab: 10 });
    evidence.push(`why-sticky-flags ${reason}: ${said(r)}`);
    why(r, reason, reason);
    assert.deepEqual(state.closes, []);
  }
});

add('new', 'why-transient', 'transient front-tab refusal (an exited agent\'s tab, active in the front window): takeoverWhy user_viewing on row and receipt, the transient text', async () => {
  await world();
  const dead = spawnSync('/usr/bin/true').pid;
  await T.registerTab(12, 'https://shop.test/orphan', { windowId: 7, ownerPid: dead, agentName: 'gone' });
  state.urls[12] = 'https://shop.test/orphan'; state.activeIn[7] = 12; state.front = 'chrome';
  const r = await run('close_tab', { tab: 12 });
  evidence.push(`why-transient: ${said(r)}`);
  why(r, 'user_viewing', 'transient');
  assert.match(r.text, /现在正显示在最前面/);
  assert.deepEqual(state.closes, []);
  assert.equal((await T.getTab(12)).takenOver, false, 'a transient refusal is not sticky');
});

add('new', 'why-viewing-unverified', 'transient viewing_unverified: the production closeAgentTab returns it when the click probe is unknown on a quiet lock; the row keeps it', async () => {
  await world();
  await T.registerTab(13, 'https://shop.test/x', { windowId: 7, agentName: 'close1-test' });
  state.urls[13] = 'https://shop.test/x'; state.activeIn[7] = 13; state.front = 'chrome';
  let closes = 0;
  const r = await T.closeAgentTab(13, { listTabs: async () => listing(), closeTab: async () => { closes++; return { ok: true }; },
    clickedSince: async () => null, lockDir: path.join(tmp, 'quiet-lock', 'input.lock') });
  evidence.push(`why-viewing-unverified: ${JSON.stringify(r)}`);
  assert.deepEqual({ reason: r.reason, why: r.why, transient: r.transient }, { reason: 'taken_over', why: 'viewing_unverified', transient: true });
  assert.equal(closes, 0);
  assert.equal(S.activityRecord({ tool: 'close_tab', ok: false, code: 'taken_over', takeoverWhy: r.why }).takeoverWhy, 'viewing_unverified');
});

add('new', 'why-boundary', 'a flag written between the take-over check and the send (another observer): the send-boundary refusal carries the flag\'s reason', async () => {
  await world();
  // chromeInfo #1: the action's prepare; #2: the fresh prepare at the send boundary, after closeAgentTab checked.
  state.onInfo = async n => { if (n === 2) await T.markTakenOver(10, 'user_interrupted'); };
  const r = await run('close_tab', { tab: 10 });
  evidence.push(`why-boundary: ${said(r)}`);
  why(r, 'user_interrupted', 'boundary');
  assert.deepEqual(state.closes, []);
});

add('guard', 'why-unknown-dropped', 'a flag with a reason outside the set (corrupt or future): still refused, but no takeoverWhy on row or receipt; nothing on other outcomes', async () => {
  for (const raw of ['bogus_reason', 'https://shop.test/secret', 'x'.repeat(80)]) {
    await world();
    await mkdir(process.env.CHROME_BRIDGE_TAB_DIR, { recursive: true });
    await writeFile(path.join(process.env.CHROME_BRIDGE_TAB_DIR, '10.taken.json'), JSON.stringify({ why: raw, at: Date.now() }));
    const r = await run('close_tab', { tab: 10 });
    evidence.push(`why-unknown-dropped ${raw.slice(0, 20)}: ${said(r)}`);
    assert.equal(r.error?.code, 'taken_over', said(r));
    assert.equal(r.row?.code, 'taken_over');
    assert.equal('takeoverWhy' in (r.error || {}), false, `receipt kept ${raw}`);
    assert.equal('takeoverWhy' in (r.row || {}), false, `row kept ${raw}`);
    assert.doesNotMatch(JSON.stringify([r.row, r.error]), /secret|bogus|xxxxxxxx/);
  }
  await world();
  const ok = await run('close_tab', { tab: 10 });
  assert.equal(ok.isError, false, said(ok));
  assert.equal(ok.row?.takeoverWhy, undefined);
  state.urls[99] = 'https://user.test/';   // a tab the user opened: never in the registry
  const user = await run('close_tab', { tab: 99 });
  assert.equal(user.error?.code, 'not_agent_tab');
  assert.equal(user.error?.takeoverWhy, undefined); assert.equal(user.row?.takeoverWhy, undefined);
});

add('new', 'why-enum', 'the set is the real one: every reason src/tabs.js and src/index.js write or return is in S.TAKEOVER_WHY; the row validator keeps exactly those', async () => {
  const src = (await Promise.all(['tabs.js', 'index.js'].map(f => readFile(new URL(`../src/${f}`, import.meta.url), 'utf8')))).join('\n');
  const found = new Set([
    ...[...src.matchAll(/taken\('([a-z_]+)'\)/g)].map(m => m[1]),
    ...[...src.matchAll(/markTakenOver\([^;\n]*?'([a-z_]+)'\)/g)].map(m => m[1]),
    ...[...src.matchAll(/why: viewingUnknown \? '([a-z_]+)' : '([a-z_]+)'/g)].flatMap(m => [m[1], m[2]]),
  ]);
  assert.ok(found.size >= 5, [...found].join(','));
  for (const w of found) assert.ok(S.TAKEOVER_WHY.includes(w), `${w} is missing from S.TAKEOVER_WHY`);
  for (const w of S.TAKEOVER_WHY) assert.equal(S.activityRecord({ tool: 'close_tab', ok: false, code: 'taken_over', takeoverWhy: w }).takeoverWhy, w);
  for (const w of ['moved', 'taken_over', 'USER_VIEWING', '', null, 1, { w: 'url_changed' }, ['url_changed']]) {
    assert.equal('takeoverWhy' in S.activityRecord({ tool: 'close_tab', ok: false, code: 'taken_over', takeoverWhy: w }), false, String(w));
  }
});

/* ------------------------------------------------------------ goal 3: a mouse-down in another app (reproduce first) */

/** The agent worked on its tab (production press_key, no plan: the scene is restored, the terminal in front again). */
async function agentWorked() {
  const key = await run('press_key', { tab: 10, key: 'enter' });
  assert.equal(key.isError, false, key.text);
  assert.equal(state.front, 'terminal', 'the user\'s app was not restored');
  await sleep(5);
}
const facts = () => ({ frontmost: state.lastListing?.frontmost, frontmostPid: state.lastListing?.frontmostPid,
  frontActive: T.frontActiveTabId(state.lastListing), clickedAfterAgent: state.lastIdle ? state.lastIdle.clickIdle * 1000 <= Date.now() - state.agentDoneAt : null });

add('kept', 'terminal-click-only', 'the user clicks in the terminal and the terminal stays in front: list_tabs and a sweep mark nothing; the agent closes its tab', async () => {
  await world();
  await agentWorked();
  state.clickAt = Date.now();   // a mouse-down in Terminal, after the agent's action
  assert.equal((await run('list_tabs', {})).isError, false);
  await T.sweepTabs({});
  assert.equal((await T.getTab(10)).takenOver, false, 'a terminal click alone marked the tab');
  const r = await run('close_tab', { tab: 10 });
  evidence.push(`terminal-click-only: ${said(r)}`);
  assert.equal(r.isError, false, said(r));
  assert.deepEqual(state.closes, [10]);
});

for (const via of ['list_tabs', 'sweep']) {
  add('repro', `cmd-tab-${via}`, `reproduced: click in the terminal, then Cmd-Tab back to Chrome (no click in Chrome) with the agent tab active in the front window; ${via === 'sweep' ? 'a timer sweep' : 'list_tabs'} marks it sticky user_viewing and the owner's close_tab is refused`, async () => {
    await world();
    await agentWorked();
    state.agentDoneAt = (await T.getTab(10)).agentDoneAt;
    state.clickAt = Date.now();   // the mouse-down lands in Terminal
    assert.equal((await run('list_tabs', {})).isError, false);
    assert.equal((await T.getTab(10)).takenOver, false, 'marked while the terminal was in front');
    state.front = 'chrome';       // Cmd-Tab: a key event, no mouse-down
    if (via === 'sweep') await T.sweepTabs({}); else assert.equal((await run('list_tabs', {})).isError, false);
    const seen = facts();
    state.reproFacts = seen;
    const rec = await T.getTab(10);
    evidence.push(`cmd-tab-${via}: facts ${JSON.stringify(seen)}; record takenOver ${rec.takenOver} why ${rec.takenOverWhy}`);
    assert.equal(rec.takenOver, true, 'not reproduced: the tab was not marked');
    assert.equal(rec.takenOverWhy, 'user_viewing');
    const r = await run('close_tab', { tab: 10 });
    evidence.push(`cmd-tab-${via} close: ${said(r)}`);
    assert.equal(r.error?.code, 'taken_over', said(r));
    assert.match(r.text, /可能已被你接手（你当时正在看它）/);
    assert.deepEqual(state.closes, []);
  });
}

add('kept', 'chrome-click', 'protection kept: the user really clicked in Chrome on the agent tab: marked user_viewing, close refused; the facts the decision reads are the same as the Cmd-Tab case', async () => {
  await world();
  await agentWorked();
  state.agentDoneAt = (await T.getTab(10)).agentDoneAt;
  state.front = 'chrome'; state.clickAt = Date.now();   // a mouse-down in Chrome, on the tab it shows
  assert.equal((await run('list_tabs', {})).isError, false);
  const seen = facts();
  const rec = await T.getTab(10);
  evidence.push(`chrome-click: facts ${JSON.stringify(seen)}; record takenOver ${rec.takenOver} why ${rec.takenOverWhy}`);
  assert.equal(rec.takenOverWhy, 'user_viewing');
  assert.deepEqual(seen, { frontmost: 'Google Chrome', frontmostPid: 42, frontActive: 10, clickedAfterAgent: true });
  const r = await run('close_tab', { tab: 10 });
  assert.equal(r.error?.code, 'taken_over', said(r));
  assert.deepEqual(state.closes, []);
});

/* ------------------------------------------------------------ run */

/* ------------------------------------------------------------ FIELDFIX1 (problem 2): agent tabs marked taken_over */
/* Field 2026-11-24: the agent clicked links in its own tabs, used other tabs, then close_tab refused the first ones as taken_over
 * (url_changed). The pending proof is one slot that the next action drops, and its reconciliation needs the tab in front. Each
 * tab the held task's input anchored now keeps its anchor for the hold (rememberHeldTab), reconciled without "in front". */

/** Tab 11 (ours, window 7) beside tab 10. */
async function secondTab() {
  await T.registerTab(11, 'https://shop.test/other', { windowId: 7, agentName: 'close1-test' });
  state.urls[11] = 'https://shop.test/other';
}

add('new', 'ff1-after-other-tab', 'FIELDFIX1 field shape: plan, Return on tab 10, its page navigates after the observation, the agent then works on tab 11 (tab 10 no longer in front, the single pending proof gone), close_tab 10: attributed by the held anchor, closed once', async () => {
  await world();
  try {
    await secondTab();
    await planAndKey();
    navigationLands();
    const other = await run('press_key', { tab: 11, key: 'enter' });
    assert.equal(other.isError, false, other.text);
    assert.equal(state.activeIn[7], 11, 'tab 11 is in front now');
    assert.notEqual(Number(idx.__taskHoldForTests()?.pendingNavigation?.tabId), 10, 'the single pending proof is no longer tab 10\'s');
    const r = await run('close_tab', { tab: 10 });
    evidence.push(`ff1-after-other-tab: ${said(r)}`);
    assert.equal(r.isError, false, said(r) + ' ' + r.text);
    assert.deepEqual(state.closes, [10]);
    assert.equal(r.row?.takeoverWhy, undefined);
  } finally { await endPlan(); }
});

add('new', 'ff1-redirect-later', 'FIELDFIX1: the site redirects tab 10 again later (no input at all), after work on tab 11: both moves are attributed (still one hold, nothing swallowed), close_tab closes', async () => {
  await world();
  try {
    await secondTab();
    await planAndKey();
    navigationLands();
    assert.equal((await run('press_key', { tab: 11, key: 'enter' })).isError, false);
    navigationLands(10, 'https://shop.test/result?step=2');
    const rec = await T.getTab(10);
    assert.equal(rec.takenOver, false);
    const r = await run('close_tab', { tab: 10 });
    evidence.push(`ff1-redirect-later: ${said(r)}`);
    assert.equal(r.isError, false, said(r) + ' ' + r.text);
    assert.deepEqual(state.closes, [10]);
  } finally { await endPlan(); }
});

add('guard', 'ff1-user-input', 'FIELDFIX1 guard: same shape, but the hold swallowed a user click (or key): the anchor proves nothing, refused url_changed, nothing sent', async () => {
  for (const key of ['swallowedPointer', 'swallowedKeys']) {
    await world();
    try {
      await secondTab();
      await planAndKey();
      navigationLands();
      assert.equal((await run('press_key', { tab: 11, key: 'enter' })).isError, false);
      state[key] = 1;
      const r = await run('close_tab', { tab: 10 });
      evidence.push(`ff1-user-input ${key}: ${said(r)}`);
      await refusedNothingSent(r, `ff1-user-input ${key}`);
      await notAttributed(r, `ff1-user-input ${key}`);
    } finally { await endPlan(); }
  }
});

add('guard', 'ff1-hold-ended', 'FIELDFIX1 guard: the plan ended (hold released) between the navigation and the close: the anchor went with the hold, refused url_changed', async () => {
  await world();
  await secondTab();
  await planAndKey();
  assert.equal((await run('press_key', { tab: 11, key: 'enter' })).isError, false);
  await endPlan();
  navigationLands();
  const r = await run('close_tab', { tab: 10 });
  evidence.push(`ff1-hold-ended: ${said(r)}`);
  await refusedNothingSent(r, 'ff1-hold-ended');
  assert.equal((await T.getTab(10)).takenOverWhy, 'url_changed');
});

add('guard', 'ff1-moved', 'FIELDFIX1 guard: tab 10 was dragged to another window after the work on tab 11: not attributed (expectedUrl unchanged), refused, nothing sent', async () => {
  await world();
  try {
    await secondTab();
    await planAndKey();
    assert.equal((await run('press_key', { tab: 11, key: 'enter' })).isError, false);
    navigationLands(); state.win[10] = 8; state.activeIn[8] = 10;
    const r = await run('close_tab', { tab: 10 });
    evidence.push(`ff1-moved: ${said(r)}`);
    await refusedNothingSent(r, 'ff1-moved');
    assert.equal((await T.getTab(10)).expectedUrl, A, 'the moved tab\'s new URL was adopted');
  } finally { await endPlan(); }
});

let passed = 0, failed = 0;
for (const kind of ['new', 'guard', 'kept', 'repro']) {
  for (const c of cases.filter(x => x.kind === kind && (!ONLY || ONLY.includes(x.name)))) {
    try { await c.fn(); passed++; console.log(`  ok    [${kind}] ${c.name}: ${c.label}`); }
    catch (e) { failed++; console.log(`FAIL  [${kind}] ${c.name}: ${c.label}\n${e.stack}`); }
  }
}
assert.ok(passed + failed > 0, `no case named ${ONLY}`);
idx.__resetPanelTaskForTests();
for (const line of evidence) console.log(`  evidence  ${line}`);
console.log(`\nclose-own-tab tests: ${passed} passed, ${failed} failed.`);
await rm(tmp, { recursive: true, force: true }).catch(() => {});
process.exit(failed ? 1 : 0);
