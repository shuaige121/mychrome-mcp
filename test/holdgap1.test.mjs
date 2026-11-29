#!/usr/bin/env node
/* HOLDGAP1 (owner 2026-11-22: "several times the agent's keyboard/mouse takeover did not exit by itself"; field log: 17 of 65
 * planned jobs in two weeks ended without a closing task_plan). An explicit plan's hold between steps had no time limit
 * (startGap armed no timer for a plan, the helper got takeoverUntilDone, and the gap poll kept the helper's idle watchdog
 * fed), so an agent that stopped without done:true kept the user's keyboard and mouse until Esc twice.
 *   (a) a plan's hold with no call of the session for PLAN_GAP_MS is given back as a clean end does; the plan stays
 *       (not interrupted, not cancelled); the veil and the panel say why (zh + en); release confirmed.
 *   (b) any call of the session — read-only (list_tabs), task_plan, a call still running — starts the countdown again.
 *   (c) the plan's next input takes a fresh hold, no new task_plan, no Continue; its reply says so once; a call without
 *       tab still means the task's page.
 *   (d) a step running longer than the gap is never cut off (the countdown runs between steps only).
 *   (e) Esc twice in the gap is the user stop it always was (user_cancelled; no auto_release row, no note).
 *   (f) an implicit job keeps TASK_GAP_MS (and the helper's 30-minute cutoff); the plan gap does not apply to it.
 *   (g) a plan's one hold never lasts past PLAN_HOLD_MAX_MS (30 minutes; shortened here), even with calls coming; a step
 *       running at the limit ends first, the hold is given back right after it.
 *   (h) one activity row per release: tool auto_release, code plan_idle | plan_max (closed set in settings.js).
 * Same-restore: the release's native requests equal task_plan done:true's for return_focus origin and current.
 * Call level: production callTool with a fake bridge; the input session is a fake (no helper child, nothing posted, no
 * screen, no Chrome). Two unit cases load production functions into a vm (startGap's keepGapStart, env parsing).
 * HOLDGAP1_CASE=<name>[,…] runs those cases. HOLDGAP1_WATCHDOG_MS bounds each case (default 30000): "TIMEOUT" (exit 124). */
import './isolate-settings.mjs';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const WATCHDOG_MS = Number(process.env.HOLDGAP1_WATCHDOG_MS) > 0 ? Number(process.env.HOLDGAP1_WATCHDOG_MS) : 30_000;
const tmp = await mkdtemp(path.join(os.tmpdir(), 'cb-holdgap1-'));
for (const k of Object.keys(process.env)) if (/^(CLAUDE_CODE_|KITTY_)/.test(k) || k === 'CLAUDECODE') delete process.env[k];
for (const k of ['MYCHROME_FOCUS_BACKEND', 'MYCHROME_FOCUS_CARBON_FLAG', 'MYCHROME_FOCUS_RERAISE', 'CHROME_BRIDGE_RETRY_MAX_MS',
  'CHROME_BRIDGE_CALL_BUDGET_MS', 'CHROME_BRIDGE_IDLE_S', 'CHROME_BRIDGE_TAKEOVER', 'CHROME_BRIDGE_TIMING_DETAIL', 'CHROME_BRIDGE_UI_LANG',
  'CHROME_BRIDGE_CLICK_DIAGNOSTICS', 'CGEVENT_DRYRUN', 'CGEVENT_BIN', 'CHROME_BRIDGE_TASK_GAP_MS', 'CHROME_BRIDGE_PLAN_GAP_MS']) delete process.env[k];
Object.assign(process.env, {
  HOME: path.join(tmp, 'home'), TMPDIR: tmp,
  CHROME_BRIDGE_TAB_DIR: path.join(tmp, 'tabs'), CHROME_BRIDGE_LOCK: path.join(tmp, 'lock', 'input.lock'),
  CHROME_BRIDGE_AGENT_STATE: path.join(tmp, 'agent-window.json'), CHROME_BRIDGE_NOTIFY: '0', CHROME_BRIDGE_AGENT_NAME: 'holdgap1-test',
  CHROME_BRIDGE_HABITS: 'off', CHROME_BRIDGE_MENUBAR: '0', CHROME_BRIDGE_LANG: 'zh', CHROME_BRIDGE_WARM: '0', CHROME_BRIDGE_SWEEP: '0',
  CHROME_BRIDGE_IDLE_MAX_MS: '600',
});
await mkdir(path.join(tmp, 'lock'));
await mkdir(process.env.HOME);
// The agent's own window is 7 (the user's windows are 8 and 9).
await writeFile(process.env.CHROME_BRIDGE_AGENT_STATE, JSON.stringify({ byProfile: { Default: { windowId: 7, name: 'Me' } } }));

const idx = await import('../src/index.js');
const bridge = await import('../src/bridge.js');
const T = await import('../src/tabs.js');
const S = await import('../src/settings.js');
const ACTIVITY = process.env.CHROME_BRIDGE_ACTIVITY;
const TASK_FILE = path.join(tmp, 'lock', 'tasks', `${process.pid}.json`);
const ONLY = process.env.HOLDGAP1_CASE ? process.env.HOLDGAP1_CASE.split(',') : null;
const sleep = ms => new Promise(r => setTimeout(r, ms));
idx.__recordForTests(true);
idx.__notifyForTests({ send: () => {}, everyMs: 60_000 });   // no real notification can leave this file

/** The plan gap in these cases (production: 120 s) and the hold limit (production: 30 minutes). */
const GAP = 600, MAX = 30 * 60_000;

/* ------------------------------------------------------------ the fake bridge and input session */

const BOUNDS = { left: 0, top: 0, width: 1200, height: 900 };
const SENT = ['activate_tab', 'activate_index', 'activate_main', 'activate_raise', 'activate_app']
  .map((stage, i) => ({ sequence: i + 1, stage, entered: true, delivery: 'sent', acknowledged: true }));
/** Tabs: 10 (agent window 7), 22/23 (the user's window 8), 33 (the user's window 9). cgWindow per window. */
const WIN_OF = { 10: 7, 22: 8, 23: 8, 33: 9 };
const CG_OF = { 7: 70, 8: 80, 9: 90 };
const urlOf = id => `https://shop.test/t${id}`;
const target = id => ({ tabId: id, windowId: WIN_OF[id], chromePid: 42, cgWindow: CG_OF[WIN_OF[id]], tabActive: true, minimized: false,
  bounds: { ...BOUNDS }, url: urlOf(id), title: `t${id}` });
const confirmed = (id, tab) => ({ ok: true, inputDelivery: 'sent', stages: SENT, epoch: 1, operationId: id, ...target(tab), bounds: { ...BOUNDS },
  minimized: false, windowIndex: 1, frontmost: 'Google Chrome', frontmostPid: 42, waitedMs: 0, targetOnTop: true, keyWindowIsTarget: true,
  frontmostChanged: false, prevFrontPutBack: false,
  geometry: { mode: 'fit-current', beforeBounds: { ...BOUNDS }, displayId: 1, branch: 'usable', changed: false, possiblyChanged: false } });
/** Chrome's windows in front-to-back order (index 1 first). Default: the agent window in front, the user's window 8 next. */
const WINDOWS = (o = {}) => [
  { id: 7, index: 1, minimized: false, mode: 'normal', tabs: [{ id: 10, url: urlOf(10), title: 't10', active: true }] },
  { id: 8, index: 2, minimized: false, mode: 'normal',
    tabs: [{ id: 22, url: urlOf(22), title: 't22', active: true }, { id: 23, url: urlOf(23), title: 't23', active: false }] },
  ...(o.second ? [{ id: 9, index: 3, minimized: false, mode: 'normal', tabs: [{ id: 33, url: urlOf(33), title: 't33', active: true }] }] : []),
];

let state, log;
const note = e => log.push(e);
function page(kind, vars, tab) {
  const t = target(tab == null ? state.front : Number(tab));
  if (kind === 'block') return { ok: true, blocked: null, target: t };
  if (kind === 'ack') return { ok: true, armed: true, target: t };
  if (kind === 'native-select') return { ok: true, nativeSelect: false, hasFocus: true, target: t };
  throw new Error(`unexpected page script ${kind}`);
}
function fakeBridge() {
  const fake = Object.fromEntries(idx.__bridgeKeysForTests().map(k => [k, async () => { throw new Error(`B.${k} reached in holdgap1 test`); }]));
  return Object.assign(fake, {
    pageDialog: async () => { note('pageDialog'); return { ok: true, open: false }; },
    axMenuState: async () => { note('axMenuState'); return { ok: true, known: true, menuOpen: false }; },
    keepAwake: () => () => {},
    ensureScreenAwake: async () => ({ locked: false, displays: 1, woke: false }),
    axInput: async () => ({ ok: true, frontmost: true, windowMatches: true, nodeFound: true, documentToken: 'doc1', focusedDocumentToken: 'doc1',
      menuOpen: false, menuState: 'closed', nativeMenuOpen: false, nativePopup: false }),
    pageScript: async (kind, vars = {}) => `fakePage(${JSON.stringify(kind)}, ${JSON.stringify(vars)})`,
    evalInPage: async (src, tab) => { note(`eval ${tab ?? 'front'}`); return JSON.parse(vm.runInNewContext(src, { fakePage: (k, v) => JSON.stringify(page(k, v, tab)) })); },
    pageContentRect: async () => ({ ok: false }),
    // The page-prompt observer (the MCP connection of b-site-route starts and ends it): never a real one.
    observePagePrompts: async () => ({ status: 'unavailable', reason: 'fixture_observer_disabled' }), disposePagePromptObserver: async () => {},
    chromeInfo: async tab => { note(`info ${tab ?? 'front'}`); return target(tab == null ? state.front : Number(tab)); },
    listTabs: async () => {
      note('listTabs');
      if (state.listMs) await sleep(state.listMs);
      return { ok: true, frontmost: 'Google Chrome', chromePid: 42, windows: state.windows };
    },
    // The input session: a fake helper. `hold` records its limits; `status` is the hold as the helper would report it
    // (Esc twice: aborted by esc); the input ops are recorded and may take `stepMs`.
    openInputSession: async () => {
      const s = { held: false };
      state.sessions++;
      return {
        get interrupted() { return null; },
        request: async req => {
          note(`session ${req.op}`);
          if (req.op === 'hold') {
            const { op: _op, id: _id, veil: _veil, ...fields } = req;
            state.holds.push({ at: Date.now(), ...fields });
            s.held = true;
            return { ok: true, epoch: 1, pointer: { x: 10, y: 20 }, heldAt: Date.now() };
          }
          if (req.op === 'status') {
            if (state.esc && s.held) return { ok: true, epoch: 1, interrupted: null, takeover: { active: false, aborted: true, abortedBy: 'esc' } };
            return { ok: true, epoch: 1, interrupted: null, takeover: { active: s.held, aborted: false } };
          }
          if (req.op === 'recordNativeScene') return { ok: true, epoch: 1, restoreToken: 'r'.repeat(64) };
          if (req.op === 'nativeChrome' && req.intent?.kind === 'activate') {
            const tab = Number(req.intent.tabId);
            note(`activate ${tab}`);
            state.front = tab;
            return confirmed(req.operationId, tab);
          }
          if (req.op === 'nativeChrome') note(`native ${req.intent?.kind}`);
          if (req.op === 'veil') {
            const label = req.veil?.label ?? null;
            state.veils.push({ at: Date.now(), label });
            // Esc twice pressed just as the hold is being given back (the release's own status then sees it).
            if (state.escOnRelease && typeof label?.zh === 'string' && label.zh.includes('已交还键鼠')) state.esc = true;
            return { ok: true, held: s.held, takeover: { active: s.held } };
          }
          if (['click', 'key', 'type', 'paste', 'wheel', 'move'].includes(req.op)) {
            state.inputs.push({ op: req.op, at: Date.now() });
            if (state.stepMs) await sleep(state.stepMs);
          }
          return { ok: true, epoch: 1, operationId: req.operationId, stages: [], inputDelivery: req.op === 'nativeChrome' ? 'sent' : undefined,
            inputMonitor: true, takeover: { active: s.held }, ...(req.op === 'warp' ? { verified: true, warped: req.to } : {}) };
        },
        close: async () => {
          note('session close');
          const esc = !!state.esc && s.held;
          s.held = false;
          state.closes.push(Date.now());
          return { ok: true, takeover: { active: false, aborted: esc, ...(esc ? { abortedBy: 'esc' } : {}), swallowedKeys: 0, swallowedPointer: 0 } };
        },
      };
    },
    snapshotScene: async () => ({ appPid: 99, chromeWindow: 8, chromeTab: 22 }),
    restoreScene: async (_scene, options) => { note('restoreScene'); await options.native({ kind: 'restoreScene' }, { policy: 'restore' }); return { ok: true, appFrontmost: true }; },
    activateChrome: bridge.activateChrome,
    selectTab: async (id, o) => { await o.native({ kind: 'selectTab', tabId: id, windowId: o.windowId }); return { ok: true, ...target(id), changed: false }; },
    openNavigationObserver: async () => ({ startedAt: Date.now(), untouched: async () => true, close: async () => {} }),
    cgevent: async args => {
      if (args[0] === 'displays') return { displays: [] };
      if (args[0] === 'mousepos') return { x: 10, y: 20 };
      if (args[0] === 'windowsat') return { windows: [] };
      if (args[0] !== 'idle') throw new Error(`B.cgevent ${args[0]} reached in holdgap1 test`);
      return { ok: true, idle: 100, clickIdle: 100, keyIdle: 100, keyAt: Date.now() - 100_000, held: [], heldCodes: [] };
    },
  });
}

async function world(o = {}) {
  for (const t = Date.now(); idx.__taskHoldForTests() && Date.now() - t < 3000;) await sleep(20);
  await idx.taskPlanTool({ done: true }).catch(() => {});
  await idx.endTaskHold().catch(() => {});
  // A release of the last case still putting things back writes its row when it ends: wait for it (not into this case's log).
  for (const t = Date.now(); ['job', 'job_ending'].includes(idx.__handoverRefusalForTests()) && Date.now() - t < 3000;) await sleep(20);
  await sleep(50);
  idx.__resetPanelTaskForTests(); idx.__resetLedgerForTests(); idx.__resetNativeTargetsForTests(); idx.__resetShotsForTests();
  idx.__setTakeoverForTests(true);
  idx.__setRetryForTests({ maxMs: 1500, pauseMs: 10 });
  idx.__setTaskGapForTests(o.taskGap ?? 30_000);
  idx.__setPlanGapForTests(o.gap ?? GAP, o.max ?? MAX);
  Object.assign(idx.__planActivityForTests(), { at: 0, calls: 0 });
  S.writeSettings({ inputMode: 'auto', inputSpeed: 1 });
  state = { front: 10, windows: WINDOWS(o), sessions: 0, holds: [], inputs: [], veils: [], closes: [], esc: false, escOnRelease: false,
    stepMs: 0, listMs: 0, ...o };
  log = [];
  idx.__setBridgeForTests(fakeBridge());
  for (const id of [10, 22, 23, 33]) await T.forgetTab(id).catch(() => {});
  await rm(ACTIVITY, { force: true });
}
async function rows() { return (await readFile(ACTIVITY, 'utf8').catch(() => '')).split('\n').filter(Boolean).map(l => JSON.parse(l)); }
async function run(name, args) {
  const started = Date.now();
  const r = await idx.callTool({ params: { name, arguments: args } }, {});
  return { text: r.content.filter(c => c.type === 'text').map(c => c.text).join('\n'), isError: !!r.isError,
    error: r.structuredContent?.error || null, ms: Date.now() - started, ended: Date.now() };
}
const plan = () => idx.__planForTests();
const held = () => idx.__taskHoldForTests();
const activated = () => log.filter(e => e.startsWith('activate ')).map(e => Number(e.slice(9)));
const releaseRows = async () => (await rows()).filter(r => r.tool === 'auto_release');
const taskFile = () => { try { return JSON.parse(fs.readFileSync(TASK_FILE, 'utf8')); } catch { return null; } };
async function until(f, ms, what) {
  const t0 = Date.now();
  for (;;) { const v = await f(); if (v) return v; if (Date.now() - t0 > ms) throw new Error(`timed out waiting for ${what}`); await sleep(15); }
}
/** The fake helper's veil labels that say the hold was given back. */
const givenBackVeils = () => state.veils.filter(v => typeof v.label?.zh === 'string' && v.label.zh.includes('已交还键鼠'));

const cases = [];
const add = (kind, name, label, fn) => cases.push({ kind, name, label, fn });
const evidence = [];

/* ---- (a) the gap gives the hold back; the plan stays */

add('new', 'a-idle-release', '(a) a plan, one step, then no call for the gap: the hold is given back (session closed, lease let go, release confirmed on the row), the plan kept — not interrupted, not cancelled; the veil and the panel say why in zh + en', async () => {
  await world();
  const p = await run('task_plan', { task: 'Gap job', steps: ['a', 'b'], return_focus: 'current' });
  assert.equal(p.isError, false, p.text);
  const a = await run('press_key', { tab: 22, key: 'enter' });
  assert.equal(a.isError, false, a.text);
  const th = held();
  assert.ok(th, 'no kept hold after the step');
  assert.equal(state.holds[0].takeoverUntilDone, true, 'a plan\'s hold is sent without the helper\'s wall clock (unchanged)');
  await sleep(GAP - 250);
  assert.equal(held(), th, 'given back before the gap');
  assert.equal(state.closes.length, 0);
  await until(() => held() === null, GAP + 1500, 'the hold given back');
  const gone = Date.now() - a.ended;
  assert.ok(gone >= GAP - 30 && gone <= GAP + 900, `given back ${gone} ms after the step (gap ${GAP})`);
  assert.equal(state.closes.length, 1, 'the session was not closed once');
  const lockOwner = path.join(tmp, 'lock', 'input.lock');
  await until(() => !fs.existsSync(lockOwner), 2000, 'the input lock let go');
  const { plan: kept, cancelled } = plan();
  assert.ok(kept, 'the plan was discarded');
  assert.equal(kept.task, 'Gap job');
  assert.equal(kept.interrupted, undefined, `the plan was interrupted: ${JSON.stringify(kept.interrupted)}`);
  assert.equal(cancelled, null, 'the task was marked user-cancelled');
  const v = givenBackVeils();
  assert.equal(v.length, 1, `veil notes: ${JSON.stringify(state.veils.map(x => x.label))}`);
  assert.equal(v[0].label.zh, 'agent 超过 1 秒没有下一步 · 已交还键鼠');
  assert.equal(v[0].label.en, 'No next step from the agent for 1 s · input given back');
  const tf = taskFile();
  assert.equal(tf?.alert, 'agent 超过 1 秒没有下一步 · 已交还键鼠', `panel task file: ${JSON.stringify(tf)}`);
  await until(async () => (await releaseRows()).length === 1, 1000, 'the row');
  const [row] = await releaseRows();
  assert.equal(row?.ok, true, 'the release was not confirmed (inputReleased)');
  evidence.push(`a-idle-release: given back ${gone} ms after the step; veil ${JSON.stringify(v[0].label)}; row ${JSON.stringify(row)}`);
});

add('new', 'a-default-gap', '(a) the default gap is 2 minutes; the panel line then reads「agent 超过 2 分钟没有下一步 · 已交还键鼠」; the task_plan reply and the detailed step note no longer promise an unlimited hold', async () => {
  await world({ gap: 120_000 });
  assert.equal(plan().gapMs, 120_000);
  assert.equal(plan().maxMs, 30 * 60_000);
  const p = await run('task_plan', { task: 'Default gap', steps: ['a'], return_focus: 'current' });
  assert.match(p.text, /2 分钟没有任何调用会先交还键鼠，下一次输入自动重新接管/);
  const before = process.env.CHROME_BRIDGE_TIMING_DETAIL;
  process.env.CHROME_BRIDGE_TIMING_DETAIL = '1';
  let a;
  try { a = await run('press_key', { tab: 22, key: 'enter' }); } finally {
    if (before === undefined) delete process.env.CHROME_BRIDGE_TIMING_DETAIL; else process.env.CHROME_BRIDGE_TIMING_DETAIL = before;
  }
  assert.equal(a.isError, false, a.text);
  assert.match(a.text, /2 分钟内没有任何调用就自动交还键鼠、连续接管最长 30 分钟，下一次输入自动重新接管/);
  assert.doesNotMatch(a.text, /读题、思考和步骤切换期间保持接管/);
  const th = held();
  assert.ok(th);
  const due = th.timer?._idleTimeout;   // Node's Timeout: the delay it was armed with
  assert.ok(due >= 119_000 && due <= 120_000, `the plan gap timer: ${due}`);
  await run('task_plan', { done: true });
});

/* ---- (b) any call of the session starts the countdown again */

add('new', 'b-read-resets', '(b) a read-only call (list_tabs) inside the gap starts the countdown again: no release at the first gap, release one gap after that call', async () => {
  await world();
  await run('task_plan', { task: 'Read job', steps: ['a'], return_focus: 'current' });
  const a = await run('press_key', { tab: 22, key: 'enter' });
  assert.equal(a.isError, false, a.text);
  await sleep(GAP - 250);
  const r = await run('list_tabs', {});
  assert.equal(r.isError, false, r.text);
  await sleep(GAP - 150 - (Date.now() - r.ended));   // past the first gap, inside the second
  assert.ok(Date.now() - a.ended > GAP, 'fixture: past the step\'s gap');
  assert.ok(held(), `given back although list_tabs came ${r.ended - a.ended} ms after the step`);
  await until(() => held() === null, 2000, 'the hold given back');
  const after = Date.now() - r.ended;
  assert.ok(after >= GAP - 30, `given back ${after} ms after list_tabs`);
  evidence.push(`b-read-resets: list_tabs ${r.ended - a.ended} ms after the step; given back ${after} ms after it`);
});

add('new', 'b-plan-resets', '(b) task_plan of the same job (no done) inside the gap keeps the same hold and starts the countdown again', async () => {
  await world();
  await run('task_plan', { task: 'Replan job', steps: ['a'], return_focus: 'current' });
  const a = await run('press_key', { tab: 22, key: 'enter' });
  const th = held();
  await sleep(GAP - 250);
  const p = await run('task_plan', { task: 'Replan job', steps: ['a', 'b'], return_focus: 'current' });
  assert.equal(p.isError, false, p.text);
  assert.equal(held(), th, 'task_plan of the same job changed the hold');
  await sleep(GAP - 150 - (Date.now() - p.ended));
  assert.ok(Date.now() - a.ended > GAP);
  assert.equal(held(), th, 'given back although task_plan came inside the gap');
  await until(() => held() === null, 2000, 'the hold given back');
  assert.ok(Date.now() - p.ended >= GAP - 30);
  assert.equal(plan().plan?.steps.length, 2, 'the plan of the second task_plan is kept');
});

add('new', 'b-call-running', '(b) a call still running past the gap (a slow list_tabs, 2.5 gaps) is activity: no release while it runs; release one gap after it ends', async () => {
  await world();
  await run('task_plan', { task: 'Slow read job', steps: ['a'], return_focus: 'current' });
  await run('press_key', { tab: 22, key: 'enter' });
  const th = held();
  state.listMs = Math.round(GAP * 2.5);
  const r = await run('list_tabs', {});
  state.listMs = 0;
  assert.equal(held(), th, 'given back while list_tabs was running');
  await sleep(GAP - 200);
  assert.equal(held(), th, 'given back less than a gap after the running call ended');
  await until(() => held() === null, 2000, 'the hold given back');
  assert.ok(Date.now() - r.ended >= GAP - 30);
});

/* ---- (c) the next input takes over again */

add('new', 'c-retake', '(c) after the release the plan\'s next input takes a fresh hold — no new task_plan, no Continue — and succeeds; its reply carries one line saying so, once; the panel line goes', async () => {
  await world();
  await run('task_plan', { task: 'Retake job', steps: ['a', 'b', 'c'], return_focus: 'current' });
  await run('press_key', { tab: 22, key: 'enter' });
  await until(() => held() === null, GAP + 1500, 'the hold given back');
  await until(async () => (await releaseRows()).length === 1, 1000, 'the row');
  assert.ok(taskFile()?.alert);
  const b = await run('press_key', { tab: 22, key: 'tab' });
  assert.equal(b.isError, false, b.text);
  assert.equal(state.holds.length, 2, 'no fresh hold');
  assert.ok(held(), 'the fresh hold is not kept for the plan');
  assert.match(b.text, /\n（接管曾因 1 秒没有任何调用自动交还键鼠；这一步已重新接管）/);
  assert.equal((b.text.match(/重新接管/g) || []).length, 1);
  assert.equal(taskFile()?.alert ?? null, null, `the panel line stayed: ${JSON.stringify(taskFile())}`);
  const c = await run('press_key', { tab: 22, key: 'tab' });
  assert.equal(c.isError, false, c.text);
  assert.doesNotMatch(c.text, /重新接管/, 'said twice');
  assert.equal(state.holds.length, 2, 'the third step took another hold');
  assert.equal(plan().plan?.interrupted, undefined);
  // Consumed by the retake: a later plain end of that hold (as a host question does) shows no stale note, and the next
  // fresh hold says nothing about the old release.
  assert.equal(plan().plan?.autoReleased ?? null, null, 'the release is still on the plan after the retake');
  await idx.endTaskHold();
  assert.equal(taskFile()?.alert ?? null, null, `a stale panel line after a plain end: ${JSON.stringify(taskFile())}`);
  const d = await run('press_key', { tab: 22, key: 'tab' });
  assert.equal(d.isError, false, d.text);
  assert.equal(state.holds.length, 3);
  assert.doesNotMatch(d.text, /重新接管/, 'the old release said again on a later fresh hold');
  evidence.push(`c-retake: ${JSON.stringify(b.text.split('\n').filter(l => /接管/.test(l)))}`);
  await run('task_plan', { done: true });
});

add('new', 'c-task-page', '(c) a call without tab after the release still means the task\'s page (22), not the page now in front of the user (33); then the fresh hold binds it again', async () => {
  await world({ second: true });
  await run('task_plan', { task: 'Bound job', steps: ['a', 'b'], return_focus: 'current' });
  const a = await run('press_key', { key: 'enter' });
  assert.equal(a.isError, false, a.text);
  assert.deepEqual(activated(), [22]);
  await until(() => held() === null, GAP + 1500, 'the hold given back');
  // The user's front window is now 9 (tab 33).
  state.windows = [state.windows[0], { ...state.windows[2], index: 2 }, { ...state.windows[1], index: 3 }];
  const b = await run('press_key', { key: 'tab' });
  assert.equal(b.isError, false, b.text);
  assert.deepEqual(activated(), [22, 22], `activated: ${activated()}`);
  assert.match(b.text, /这一步已重新接管/);
  await run('task_plan', { done: true });
});

add('new', 'c-replan-keeps', '(c) the same job planned again after the release (task_plan, no done) keeps the fact: the next step\'s reply still says it, the panel line stays until then', async () => {
  await world();
  await run('task_plan', { task: 'Replan after', steps: ['a'], return_focus: 'current' });
  await run('press_key', { tab: 22, key: 'enter' });
  await until(() => held() === null, GAP + 1500, 'the hold given back');
  await run('task_plan', { task: 'Replan after', steps: ['a', 'b'], return_focus: 'current' });
  assert.ok(taskFile()?.alert, 'the panel line went with the new task_plan');
  const b = await run('press_key', { tab: 22, key: 'tab' });
  assert.equal(b.isError, false, b.text);
  assert.match(b.text, /这一步已重新接管/);
  await run('task_plan', { done: true });
});

/* ---- (d) a step is never cut off */

add('new', 'd-long-step', '(d) a step running 3 gaps (its key op slow) is not cut off: no session closed, no veil note while it runs; the countdown starts when it ends', async () => {
  await world();
  await run('task_plan', { task: 'Long step', steps: ['a', 'b'], return_focus: 'current' });
  await run('press_key', { tab: 22, key: 'enter' });
  const th = held();
  state.stepMs = GAP * 3;
  const b = await run('press_key', { tab: 22, key: 'tab' });
  state.stepMs = 0;
  assert.equal(b.isError, false, b.text);
  assert.ok(b.ms >= GAP * 3, `the step took ${b.ms} ms`);
  assert.equal(held(), th, 'the hold changed during the long step');
  assert.equal(state.closes.length, 0, 'a session closed during the long step');
  assert.equal(givenBackVeils().length, 0);
  assert.equal(state.holds.length, 1);
  await sleep(GAP - 200);
  assert.equal(held(), th, 'given back less than a gap after the long step');
  await until(() => held() === null, 2000, 'the hold given back');
  assert.ok(Date.now() - b.ended >= GAP - 30);
});

add('new', 'd-long-step-direct', '(d) the same with the step run directly (pressKeyTool, no tool call around it, as a step with no call counted): the step\'s own guard (th.busy, its timer cleared) keeps it from being cut off', async () => {
  await world();
  await run('task_plan', { task: 'Long direct', steps: ['a', 'b'], return_focus: 'current' });
  await run('press_key', { tab: 22, key: 'enter' });
  const th = held();
  assert.equal(idx.__planActivityForTests().calls, 0, 'fixture: no call running');
  state.stepMs = GAP * 3;
  const t0 = Date.now();
  const out = await idx.pressKeyTool({ tab: 22, key: 'tab' });
  state.stepMs = 0;
  const ended = Date.now();
  assert.ok(ended - t0 >= GAP * 3, `the step took ${ended - t0} ms`);
  assert.equal(idx.__planActivityForTests().calls, 0, 'fixture: the direct step counted as a call');
  assert.match(String(out), /tab/);
  assert.equal(held(), th, 'the hold changed during the long step');
  assert.equal(state.closes.length, 0, 'a session closed during the long step');
  assert.equal(givenBackVeils().length, 0);
  await until(() => held() === null, GAP + 1500, 'the hold given back after the step');
  assert.ok(Date.now() - ended >= GAP - 30, 'given back less than a gap after the step');
});

/* ---- (e) Esc twice in the gap is the user's stop, as before */

add('kept', 'e-esc-gap', '(e) Esc twice in the gap: the hold ends as a user stop — the plan interrupted (esc), the task cancelled, the next input user_cancelled with no new hold; no auto_release row, no note, even past the gap', async () => {
  await world();
  await run('task_plan', { task: 'Esc job', steps: ['a', 'b'], return_focus: 'current' });
  await run('press_key', { tab: 22, key: 'enter' });
  state.esc = true;
  await until(() => held() === null, 1500, 'the gap poll seeing Esc');
  await sleep(GAP + 200);
  const { plan: p, cancelled } = plan();
  assert.equal(p?.interrupted?.code, 'esc', JSON.stringify(p?.interrupted));
  assert.equal(cancelled, p.task);
  assert.equal(p.autoReleased, undefined);
  assert.deepEqual(await releaseRows(), []);
  assert.equal(givenBackVeils().length, 0);
  state.esc = false;
  const b = await run('press_key', { tab: 22, key: 'tab' });
  assert.equal(b.error?.code, 'user_cancelled', b.text);
  assert.equal(state.holds.length, 1, 'took over again after Esc twice');
  assert.doesNotMatch(b.text, /重新接管/);
});

add('new', 'e-esc-during-release', '(e) Esc twice while the hold is being given back: the stop wins — plan interrupted (esc), cancelled, the note withdrawn (panel shows the stop), the row not ok; the next input is user_cancelled', async () => {
  await world({ escOnRelease: true });
  await run('task_plan', { task: 'Esc release', steps: ['a', 'b'], return_focus: 'current' });
  await run('press_key', { tab: 22, key: 'enter' });
  await until(() => held() === null, GAP + 1500, 'the hold given back');
  await until(async () => (await releaseRows()).length === 1, 1000, 'the row');
  const { plan: p, cancelled } = plan();
  assert.equal(p?.interrupted?.code, 'esc');
  assert.equal(cancelled, p.task);
  assert.equal(p.autoReleased ?? null, null, 'the note stayed after a user stop');
  assert.match(taskFile()?.alert ?? '', /任务未完成，接管已暂停/);
  const [row] = await releaseRows();
  assert.equal(row.ok, false);
  state.esc = false;
  const b = await run('press_key', { tab: 22, key: 'tab' });
  assert.equal(b.error?.code, 'user_cancelled', b.text);
  assert.equal(state.holds.length, 1);
});

/* ---- (f) implicit jobs are unchanged */

add('kept', 'f-implicit-gap', '(f) an implicit job (task, no plan): the hold has the helper\'s 30-minute cutoff (no takeoverUntilDone) and ends after TASK_GAP_MS — not after the plan gap; no auto_release row, no note', async () => {
  await world({ taskGap: GAP * 3, gap: 200 });
  const a = await run('press_key', { tab: 22, key: 'enter', task: 'Implicit job' });
  assert.equal(a.isError, false, a.text);
  assert.ok(held(), 'an implicit job kept no hold');
  assert.equal(state.holds[0].takeoverUntilDone, undefined);
  assert.equal(state.holds[0].takeoverMaxMs, 1_800_000);
  await sleep(GAP * 2);
  assert.ok(held(), 'the implicit hold ended at the plan gap');
  await until(() => held() === null, GAP * 3, 'the implicit gap');
  const gone = Date.now() - a.ended;
  assert.ok(gone >= GAP * 3 - 30, `ended after ${gone} ms (TASK_GAP_MS ${GAP * 3})`);
  assert.deepEqual(await releaseRows(), []);
  assert.equal(givenBackVeils().length, 0);
  assert.equal(plan().plan, null);
});

/* ---- (g) the 30-minute limit (shortened) */

add('new', 'g-max-with-calls', '(g) the hold limit (shortened to 900 ms; the gap 5 s) gives the hold back although read-only calls keep coming; the veil and the panel name the limit; the next step says so', async () => {
  await world({ gap: 5000, max: 900 });
  await run('task_plan', { task: 'Max job', steps: ['a', 'b'], return_focus: 'current' });
  const a = await run('press_key', { tab: 22, key: 'enter' });
  const t0 = state.holds[0].at;
  let calls = 0;
  while (held() && Date.now() - t0 < 3000) { await run('list_tabs', {}); calls++; await sleep(100); }
  const at = state.closes[0];
  assert.equal(held(), null, 'still held past the limit');
  // t0 is the helper's hold op; the limit counts from just before the step's input action (a few ms earlier).
  assert.ok(at - t0 >= 900 - 300 && at - t0 <= 900 + 500, `given back ${at - t0} ms after the hold began (limit 900)`);
  assert.ok(calls >= 3, `fixture: ${calls} calls`);
  assert.equal(givenBackVeils()[0]?.label.zh, '接管已连续 1 秒 · 已交还键鼠');
  assert.equal(givenBackVeils()[0]?.label.en, 'Held for 1 s in a row · input given back');
  assert.equal(taskFile()?.alert, '接管已连续 1 秒 · 已交还键鼠');
  assert.equal(plan().plan?.interrupted, undefined);
  // The row is written after the hold is given back: wait for it (as c-retake does), never read it at once.
  await until(async () => (await releaseRows()).length === 1, 1000, 'the row');
  const [row] = await releaseRows();
  assert.equal(row?.code, 'plan_max');
  const b = await run('press_key', { tab: 22, key: 'tab' });
  assert.equal(b.isError, false, b.text);
  assert.match(b.text, /接管曾连续满 1 秒，已自动交还键鼠；这一步已重新接管/);
  evidence.push(`g-max-with-calls: ${calls} list_tabs; given back ${at - t0} ms after the hold began; first step ${a.ms} ms`);
  await run('task_plan', { done: true });
});

add('new', 'g-max-after-step', '(g) a step running across the limit is not cut off; the hold is given back right after it (plan_max)', async () => {
  await world({ gap: 5000, max: 700 });
  await run('task_plan', { task: 'Max step', steps: ['a'], return_focus: 'current' });
  state.stepMs = 1200;
  const a = await run('press_key', { tab: 22, key: 'enter' });
  state.stepMs = 0;
  assert.equal(a.isError, false, a.text);
  assert.ok(a.ms >= 1200);
  await until(() => held() === null, 1000, 'the hold given back after the step');
  const after = state.closes[0] - a.ended;
  assert.ok(after <= 600, `given back ${after} ms after the step ended`);
  assert.ok(state.closes[0] - state.inputs[0].at >= 1200, 'the session closed while the step ran');
  await until(async () => (await releaseRows()).length === 1, 1000, 'the row');
  assert.equal((await releaseRows())[0]?.code, 'plan_max');
});

/* ---- (h) the activity row */

add('new', 'h-row', '(h) one auto_release row per release: ok, code plan_idle, the idle ms (≥ the gap), the agent\'s name; settings.activityRecord keeps only plan_idle / plan_max as its code', async () => {
  await world();
  await run('task_plan', { task: 'Row job', steps: ['a'], return_focus: 'current' });
  await run('press_key', { tab: 22, key: 'enter' });
  await until(async () => (await releaseRows()).length === 1, GAP + 1500, 'the row');
  const [row] = await releaseRows();
  assert.equal(row.tool, 'auto_release');
  assert.equal(row.ok, true);
  assert.equal(row.code, 'plan_idle');
  assert.ok(row.ms >= GAP - 30 && row.ms < GAP + 1000, `ms ${row.ms}`);
  assert.equal(row.who, 'holdgap1-test');
  assert.equal(row.host, 'shop.test');
  assert.deepEqual(Object.keys(row).sort(), ['code', 'color', 'host', 'ms', 'ok', 'pid', 't', 'tool', 'who']);
  await sleep(GAP + 300);
  assert.equal((await releaseRows()).length, 1, 'more than one row for one release');
  // BLOCKER1 stage 2 adds outside_window (a window outside Chrome in the way; test/blocker1.test.mjs).
  assert.deepEqual(S.AUTO_RELEASE_CODES, ['plan_idle', 'plan_max', 'outside_window']);
  for (const code of ['plan_idle', 'plan_max', 'outside_window']) assert.equal(S.activityRecord({ tool: 'auto_release', ok: true, code }).code, code);
  for (const code of ['agent went quiet at 3pm', 'idle', 'PLAN_IDLE']) assert.equal(S.activityRecord({ tool: 'auto_release', ok: true, code }).code, null, code);
  assert.equal(S.activityRecord({ tool: 'auto_close', ok: true, code: 'idle' }).code, 'idle', 'other rows unchanged');
});

/* ---- same restore as a clean end */

for (const mode of ['origin', 'current']) {
  add('new', `same-restore-${mode}`, `return_focus ${mode}: the release's native requests (veil notes aside) are exactly those of task_plan done:true`, async () => {
    const releaseOps = async (end) => {
      await world();
      await run('task_plan', { task: `Restore ${mode}`, steps: ['a'], return_focus: mode });
      await run('press_key', { tab: 22, key: 'enter' });
      await sleep(50);
      const from = log.length;
      await end();
      await until(() => held() === null && state.closes.length === 1, GAP + 1500, 'the end');
      // Display-only requests (veil labels, the panel's queue/feed, the gap poll's status) run on their own clocks: left out.
      return log.slice(from, log.lastIndexOf('session close') + 1).filter(e => !['session veil', 'session status', 'session panel'].includes(e));
    };
    const auto = await releaseOps(async () => {});
    const done = await releaseOps(() => run('task_plan', { done: true }));
    evidence.push(`same-restore-${mode}: ${JSON.stringify(auto)}`);
    assert.deepEqual(auto, done);
    if (mode === 'origin') assert.ok(auto.includes('restoreScene') && auto.includes('session warp'), `origin restores nothing: ${auto}`);
    else assert.ok(!auto.includes('restoreScene') && !auto.includes('session warp'), `current restored: ${auto}`);
  });
}

/* ---- units: startGap's keepGapStart; CHROME_BRIDGE_PLAN_GAP_MS */

add('new', 'u-auto-step-keeps-countdown', 'a page-event auto step (taskRun with pagePromptAuto) does not start the countdown again: the hold\'s gapAt stays, the timer is due from the agent\'s last call; an agent step starts it again', async () => {
  const source = fs.readFileSync(path.join(HERE, '..', 'src', 'index.js'), 'utf8');
  const fn = name => { const s = source.search(new RegExp(`(?:async )?function ${name}\\(`)); assert.ok(s >= 0, name); return source.slice(s, source.indexOf('\n}', s) + 2); };
  let now = 1_000_000;
  const timers = [];
  const session = { request: async () => ({ ok: true, takeover: { active: true } }) };
  const kept = { session, returnFocus: { mode: 'current', source: 'explicit' }, nativeState: { epoch: 4 } };
  const th = { task: 'Auto job', kept, lease: {}, heldSince: now };
  const c = vm.createContext({ Date: { now: () => now }, Math, Number, Error, setTimeout: (f, ms) => { const t = { f, ms }; timers.push(t); return t; },
    clearTimeout: () => {}, setInterval: () => ({}), clearInterval: () => {}, resumePageObservation: () => {}, PLAN: { task: 'Auto job' },
    TASK_HOLD: th, YIELDING: null, TASK_CANCELLED: null, PLAN_GAP_MS: 120_000, PLAN_HOLD_MAX_MS: 1_800_000, PLAN_ACTIVITY: { at: now, calls: 0 },
    CALL: { getStore: () => null }, ensurePageEventTask: () => {}, conversationInputCheck: () => {}, normalizeReturnFocus: x => x,
    runInputAction: async () => ({ outcome: 'ok', out: 'auto', kept }), displayOffWake: async () => {}, latchTerminalTaskInterruption: () => {},
    pinPageEventTarget: () => {}, writeTaskState: () => {}, GUI_SERVICE: null, TASK_LIMITS: {}, lockInfo: () => ({}) });
  vm.runInContext(['startGap', 'armPlanGap', 'taskRun'].map(fn).join('\n'), c);
  c.startGap(th);
  assert.equal(th.gapAt, now);
  now += 60_000;   // a page event 60 s later, answered by the auto path inside the hold
  const auto = { check() {}, hold: th, kept, session, epoch: 4 };
  await c.taskRun('auto answer', { pagePromptAuto: auto }, async () => 'auto', 'Auto job');
  assert.equal(th.gapAt, now - 60_000, 'the auto step started the countdown again');
  assert.equal(timers.at(-1).ms, 60_000, `the timer is not due 120 s after the agent's last call: ${timers.at(-1).ms}`);
  await c.taskRun('agent step', {}, async () => 'step', 'Auto job');
  assert.equal(th.gapAt, now, 'an agent step did not start the countdown again');
  assert.equal(timers.at(-1).ms, 120_000);
});

add('new', 'u-plan-gone', 'a hold armed as a plan\'s whose plan is gone, interrupted or another task\'s when the timer is due ends plainly (endTaskHold), never kept with no timer and never given back with the plan note', async () => {
  const source = fs.readFileSync(path.join(HERE, '..', 'src', 'index.js'), 'utf8');
  const fn = name => { const s = source.search(new RegExp(`(?:async )?function ${name}\\(`)); assert.ok(s >= 0, name); return source.slice(s, source.indexOf('\n}', s) + 2); };
  for (const planNow of [null, { task: 'Gone job', interrupted: { code: 'tool_error' } }, { task: 'Another job' }]) {
    const calls = [];
    const now = 2_000_000;
    const th = { task: 'Gone job', heldSince: now - 10_000, gapAt: now - 5_000, timer: {} };
    const c = vm.createContext({ Date: { now: () => now }, Math, TASK_HOLD: th, YIELDING: null, PLAN: planNow, PLAN_GAP_MS: 1000,
      PLAN_HOLD_MAX_MS: 1_800_000, PLAN_ACTIVITY: { at: now - 5_000, calls: 0 }, clearTimeout: () => {}, setTimeout: () => ({}),
      endTaskHold: async () => { calls.push('end'); c.TASK_HOLD = null; }, autoReleaseTaskHold: async (_th, why) => { calls.push(`auto ${why}`); } });
    vm.runInContext(['armPlanGap', 'planGapDue'].map(fn).join('\n'), c);
    await c.planGapDue(th);
    assert.deepEqual(calls, ['end'], JSON.stringify(planNow));
    assert.equal(c.TASK_HOLD, null);
  }
});

add('new', 'u-env', 'CHROME_BRIDGE_PLAN_GAP_MS sets the gap at load (4567 → 4567); 0, a negative, text or nothing → the 2-minute default (never "no limit"); the limit stays 30 minutes', async () => {
  const url = pathToFileURL(path.join(HERE, '..', 'src', 'index.js')).href;
  const seen = {};
  for (const v of ['4567', '0', '-5', 'abc', undefined]) {
    const env = { ...process.env };
    if (v === undefined) delete env.CHROME_BRIDGE_PLAN_GAP_MS; else env.CHROME_BRIDGE_PLAN_GAP_MS = v;
    const r = spawnSync(process.execPath, ['--input-type=module', '-e',
      `const i = await import(${JSON.stringify(url)}); const p = i.__planForTests(); process.stdout.write(JSON.stringify({ gap: p.gapMs, max: p.maxMs })); process.exit(0);`],
    { env, encoding: 'utf8', timeout: 60_000 });
    assert.equal(r.status, 0, `${v}: ${r.stderr}`);
    seen[String(v)] = JSON.parse(r.stdout);
  }
  assert.deepEqual(seen, { 4567: { gap: 4567, max: 1_800_000 }, 0: { gap: 120_000, max: 1_800_000 }, '-5': { gap: 120_000, max: 1_800_000 },
    abc: { gap: 120_000, max: 1_800_000 }, undefined: { gap: 120_000, max: 1_800_000 } });
});

/* ---- (b) through the MCP handler: a call answered before callTool (last: the server stays connected afterwards) */

add('last', 'b-site-route', '(b) site_route (answered in the MCP tools/call handler itself, never reaching callTool) inside the gap starts the countdown again', async () => {
  const { Client } = await import('@modelcontextprotocol/sdk/client/index.js');
  const { InMemoryTransport } = await import('@modelcontextprotocol/sdk/inMemory.js');
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await idx.__connectForTests(serverSide);
  const client = new Client({ name: 'holdgap1-test', version: '1' }, { capabilities: {} });
  await client.connect(clientSide);
  try {
    await world();
    await run('task_plan', { task: 'Route job', steps: ['a'], return_focus: 'current' });
    const a = await run('press_key', { tab: 22, key: 'enter' });
    assert.equal(a.isError, false, a.text);
    await sleep(GAP - 250);
    const calls = idx.__planActivityForTests().calls;
    const r = await client.callTool({ name: 'site_route', arguments: { url: 'https://example.com/', need: 'public' } });
    const ended = Date.now();
    // TIER1: site_route is retired; an older prompt's call still gets its (retired) answer in the handler (was a route answer).
    assert.equal(r.structuredContent?.error?.code, 'retired', JSON.stringify(r));
    assert.equal(idx.__planActivityForTests().calls, calls, 'fixture: site_route went through callTool');
    await sleep(GAP - 150 - (Date.now() - ended));
    assert.ok(Date.now() - a.ended > GAP);
    assert.ok(held(), `given back although site_route came ${ended - a.ended} ms after the step`);
    await until(() => held() === null, 2000, 'the hold given back');
  } finally { await client.close().catch(() => {}); }
});

/* ------------------------------------------------------------ run */

let passed = 0, failed = 0, timedOut = 0;
for (const kind of ['new', 'kept', 'last']) {
  for (const c of cases.filter(x => x.kind === kind && (!ONLY || ONLY.includes(x.name)))) {
    let timer;
    const outcome = await Promise.race([
      Promise.resolve().then(() => c.fn()).then(() => ({ ok: true }), error => ({ ok: false, error })),
      new Promise(r => { timer = setTimeout(() => r({ timeout: true }), WATCHDOG_MS); })]);
    clearTimeout(timer);
    if (outcome.timeout) { timedOut++; console.log(`TIMEOUT  [${kind}] ${c.name}: past ${WATCHDOG_MS} ms`); continue; }
    if (outcome.ok) { passed++; console.log(`  ok    [${kind}] ${c.name}: ${c.label}`); }
    else { failed++; console.log(`  FAIL ${c.name} [${kind}]: ${c.label}\n${outcome.error?.stack || outcome.error}`); }
  }
}
assert.ok(passed + failed + timedOut > 0, `no case named ${ONLY}`);
await world().catch(() => {});
idx.__resetPanelTaskForTests();
for (const line of evidence) console.log(`  evidence  ${line}`);
console.log(`\nholdgap1 tests: ${passed} passed, ${failed} failed, ${timedOut} timed out.`);
await rm(tmp, { recursive: true, force: true }).catch(() => {});
process.exit(timedOut ? 124 : failed ? 1 : 0);
