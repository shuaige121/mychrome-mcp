#!/usr/bin/env node
/* TAKE8 (problems-20261101/contracts-batch7.md amendment r3; user 2026-11-08: 「直接强硬一点强行接管电脑就好了」): an action takes
 * the keyboard and mouse at once — no wait for the user to stop, never user_busy, the idle setting ignored; a key read as held
 * is released by the hold (STUCK1), a modifier is refused after a few quick tries, never waited for; the user's input does not
 * stop or pause the agent (input that slipped past the hold, input while things were put back); Esc twice is the only stop
 * (no shake); a tap the system disables is armed again and the action goes on; a call without `tab` works on the user's
 * current page (the front non-agent window's active tab, read at call time) and refuses tab_required when there is none.
 *
 * Call level: production callTool with a fake bridge (as test/stuck-key-clear.test.mjs); its input session sends `hold` to a
 * dry-run helper (CGEVENT_DRYRUN=1 posts nothing) and fakes the rest; the `cgevent idle` readings come from a keyboard model.
 * Helper level: the dry-run helper alone (TAKE8_CGEVENT, default bin/cgevent), through its `_fake`/`_inject` seams; the
 * system's tap-disable notice goes to the production tap callbacks themselves.
 * Kinds: new (TAKE8 itself; FAILs at fd936bc), guard (a limit of the new code), kept (existing behaviour).
 * TAKE8_CASE=<name>[,…] runs those cases. TAKE8_WATCHDOG_MS bounds each case (default 30000): a case past it prints
 * "TIMEOUT  [kind] name:" (exit 124), never a FAIL line. A helper child that cannot start, ends by a signal or ends without its
 * replies is classified before any assertion — "SPAWN|SIGNAL|INFRA  [kind] name:" (exit 125), never a FAIL line;
 * TAKE8_CHILD_FAULT=spawn|signal|exit forces each (the proof in runs/TAKE8/rerun.sh). Exit 1: a FAIL line. */
import './isolate-settings.mjs';
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import readline from 'node:readline';
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import { mkdirSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const BIN = process.env.TAKE8_CGEVENT || path.join(HERE, '..', 'bin', 'cgevent');
const FAULT = process.env.TAKE8_CHILD_FAULT || '';
const WATCHDOG_MS = Number(process.env.TAKE8_WATCHDOG_MS) > 0 ? Number(process.env.TAKE8_WATCHDOG_MS) : 30_000;
const tmp = await mkdtemp(path.join(os.tmpdir(), 'cb-take8-'));
for (const k of Object.keys(process.env)) if (/^(CLAUDE_CODE_|KITTY_)/.test(k) || k === 'CLAUDECODE') delete process.env[k];
for (const k of ['MYCHROME_FOCUS_BACKEND', 'MYCHROME_FOCUS_CARBON_FLAG', 'MYCHROME_FOCUS_RERAISE', 'CHROME_BRIDGE_RETRY_MAX_MS',
  'CHROME_BRIDGE_CALL_BUDGET_MS', 'CHROME_BRIDGE_IDLE_S', 'CHROME_BRIDGE_TAKEOVER', 'CHROME_BRIDGE_TIMING_DETAIL',
  'CGEVENT_DRYRUN', 'CGEVENT_BIN', 'CHROME_BRIDGE_TASK_GAP_MS']) delete process.env[k];
Object.assign(process.env, {
  HOME: path.join(tmp, 'home'), TMPDIR: tmp,
  CHROME_BRIDGE_TAB_DIR: path.join(tmp, 'tabs'), CHROME_BRIDGE_LOCK: path.join(tmp, 'lock', 'input.lock'),
  CHROME_BRIDGE_AGENT_STATE: path.join(tmp, 'agent-window.json'), CHROME_BRIDGE_NOTIFY: '0', CHROME_BRIDGE_AGENT_NAME: 'take8-test',
  CHROME_BRIDGE_HABITS: 'off', CHROME_BRIDGE_MENUBAR: '0', CHROME_BRIDGE_LANG: 'zh', CHROME_BRIDGE_WARM: '0',
  // fd936bc's hands-off wait gave up after this (a bound, so the base-removal run FAILs instead of waiting a minute).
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
const ONLY = process.env.TAKE8_CASE ? process.env.TAKE8_CASE.split(',') : null;
const sleep = ms => new Promise(r => setTimeout(r, ms));
idx.__recordForTests(true);
idx.__notifyForTests({ send: () => {}, everyMs: 60_000 });   // no real notification can leave this file

/* ------------------------------------------------------------ the dry-run helper, classified */

/** An infrastructure failure of a helper child (not a behavioural result): the case prints its kind, never FAIL. */
class Infra extends Error { constructor(kind, message) { super(message); this.infra = kind; } }
let current = null;   // the running case: helper children report infrastructure failures to it
let pbN = 0;
/** One dry-run helper session (CGEVENT_DRYRUN=1 posts nothing): req(op, fields) → its raw reply. Spawn errors, a signal,
 * an exit before `end` or a reply that never comes are recorded on the case as SPAWN / SIGNAL / INFRA. */
function openHelper() {
  const c = current;
  const note = (kind, message) => { if (c && !c.infra) c.infra = { kind, message }; return new Infra(kind, message); };
  const child = spawn(FAULT === 'spawn' ? path.join(tmp, 'no-such-cgevent') : BIN, ['session'], {
    env: { ...process.env, CGEVENT_DRYRUN: '1', CGEVENT_DRYRUN_PASTEBOARD: `com.chromebridge.dryrun.take8.${process.pid}.${++pbN}` },
    stdio: ['pipe', 'pipe', 'pipe'] });
  const waiting = new Map();
  let dead = null, ending = false, seq = 0, errors = '';
  child.stderr.on('data', d => { errors += d; });
  child.stdin.on('error', () => {});   // a child that is gone: its exit or spawn error classifies the case
  child.on('error', e => { dead = note('SPAWN', `helper could not be started: ${e.code || e.message}`); for (const w of waiting.values()) w.reject(dead); });
  child.on('exit', (code, signal) => {
    if (signal) dead = note('SIGNAL', `helper ended by ${signal}`);
    else if (!ending) dead = note('INFRA', `helper exited (${code}) without its replies ${errors.slice(0, 200)}`);
    else dead = new Infra('INFRA', 'helper ended');
    for (const w of waiting.values()) w.reject(dead);
  });
  const exited = new Promise(r => child.on('exit', r));
  readline.createInterface({ input: child.stdout }).on('line', line => {
    let d; try { d = JSON.parse(line); } catch { return; }
    const w = waiting.get(d.id); if (w) { waiting.delete(d.id); w.resolve(d); }
  });
  if (FAULT === 'signal') child.kill('SIGKILL');
  if (FAULT === 'exit') child.stdin.end();
  const req = (op, fields = {}) => {
    if (dead) return Promise.reject(dead);
    const id = ++seq;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { waiting.delete(id); reject(note('INFRA', `helper: no reply to ${op}`)); }, 10_000);
      waiting.set(id, { resolve: r => { clearTimeout(timer); resolve(r); }, reject: e => { clearTimeout(timer); reject(e); } });
      try { child.stdin.write(JSON.stringify({ ...fields, op, id }) + '\n'); } catch (e) { reject(note('INFRA', `helper stdin: ${e.message}`)); }
    });
  };
  const end = async () => {
    if (dead) return null;
    ending = true;
    const r = await req('end').catch(() => null);
    child.stdin.end();
    await Promise.race([exited, sleep(5000).then(() => child.kill('SIGKILL'))]);
    return r;
  };
  return { req, end, child };
}

/* ------------------------------------------------------------ call level */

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

/* The keyboard behind `cgevent idle` (real clock): `typing` = a key event every 30 ms, never a pause; `stale` codes read as
 * held; `presses` {code, from, to, repeat}; `restMs` since the last key event otherwise. */
const NAMES = { 0: 'A', 1: 'S', 55: '左 ⌘' };
function reading(now = Date.now()) {
  const kb = state.kb;
  if (kb.firstRead == null) { kb.firstRead = now; kb.onFirstRead?.(now); }
  const down = kb.presses.filter(p => p.from <= now && now < p.to);
  const codes = [...new Set([...kb.stale, ...down.map(p => p.code)])].sort((a, b) => a - b);
  let keyAt = kb.typing ? now - 30 : kb.lastAt;
  for (const p of kb.presses) {
    if (p.from <= now) keyAt = Math.max(keyAt, p.from);
    if (p.to <= now) keyAt = Math.max(keyAt, p.to);
    if (p.repeat && p.from <= now) keyAt = Math.max(keyAt, p.from + Math.floor((Math.min(now, p.to) - p.from) / 50) * 50);
  }
  const keyIdle = Math.max(0, (now - keyAt) / 1000);
  return { ok: true, idle: keyIdle, clickIdle: kb.typing ? 0.03 : 100, keyIdle, keyAt, held: codes.map(c => NAMES[c]), heldCodes: codes };
}
const keyboard = ({ stale = [], restMs = 5000, presses = [], typing = false, onFirstRead = null } = {}) => {
  const kb = { stale: new Set(stale), lastAt: Date.now() - restMs, presses: [...presses], typing, firstRead: null, onFirstRead,
    cleared: t => { kb.stale.clear(); kb.lastAt = Math.max(kb.lastAt, t); } };
  return kb;
};
/** Chrome's windows in front-to-back order (index 1 first). Default: the agent window in front, the user's window 8 next. */
const WINDOWS = (o = {}) => [
  { id: 7, index: 1, minimized: false, mode: 'normal', tabs: [{ id: 10, url: urlOf(10), title: 't10', active: true }] },
  { id: 8, index: 2, minimized: !!o.userMinimized, mode: 'normal',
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
  const fake = Object.fromEntries(idx.__bridgeKeysForTests().map(k => [k, async () => { throw new Error(`B.${k} reached in take8 test`); }]));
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
    // chromectl resolves an omitted tab to the front window's (index 1) active tab; activation brings its tab to the front.
    chromeInfo: async tab => { note(`info ${tab ?? 'front'}`); return target(tab == null ? state.front : Number(tab)); },
    listTabs: async () => { note('listTabs'); return { ok: true, frontmost: 'Google Chrome', chromePid: 42, windows: state.windows }; },
    openInputSession: async () => {
      let held = false, real = null;
      return {
        get interrupted() { return null; },
        request: async req => {
          note(`session ${req.op}`);
          if (req.op === 'hold') {
            // The hold goes to the dry-run helper, its fake hardware state taken from the keyboard model right now.
            const k = reading();
            real ||= openHelper();
            await real.req('_fake', { layoutUnreadable: true, heldKeys: k.heldCodes, keyIdle: k.keyIdle, stuckClears: true });
            const { op: _op, id: _id, ...fields } = req;
            const r = await real.req('hold', fields);
            state.holds.push({ clearStuck: req.clearStuck ?? null, reply: r });
            if (r.stuckKeyClear === 'cleared') state.kb.cleared(Date.now());
            if (r.ok === false) return r;
            held = true;
            return { ...r, pointer: { x: 10, y: 20 } };
          }
          if (req.op === 'status') return { ok: true, epoch: 1, interrupted: null, takeover: { active: held, aborted: false } };
          if (req.op === 'recordNativeScene') return { ok: true, epoch: 1, restoreToken: 'r'.repeat(64) };
          if (req.op === 'nativeChrome' && req.intent?.kind === 'activate') {
            const tab = Number(req.intent.tabId);
            note(`activate ${tab}`);
            // Another app stays in front (its writes were sent): activate_unconfirmed, never retried.
            if (state.activationFails) return { ok: false, error: 'activate_unconfirmed', stage: 'activate_verify', inputDelivery: 'sent', noRetry: true,
              stages: SENT, epoch: 1, operationId: req.operationId, ...target(tab), focusSamples: 40, targetOnTop: false, keyWindowIsTarget: false,
              frontmost: 'Terminal', frontmostPid: 555, focusBlocker: null };
            state.front = tab;
            return confirmed(req.operationId, tab);
          }
          if (req.op === 'veil') return { ok: true, held, takeover: { active: held } };
          if (['click', 'key', 'type', 'paste', 'wheel', 'move'].includes(req.op)) state.inputs.push(req.op);
          return { ok: true, epoch: 1, operationId: req.operationId, stages: [], inputDelivery: req.op === 'nativeChrome' ? 'sent' : undefined,
            inputMonitor: true, takeover: { active: held }, ...(req.op === 'warp' ? { verified: true, warped: req.to } : {}) };
        },
        close: async () => {
          note('session close'); held = false;
          if (real) { await real.end(); real = null; }
          // The user's keys or mouse while things were put back (after the hold was released): the end reply records it.
          return { ok: true, takeover: { active: false, aborted: false, swallowedKeys: 0, swallowedPointer: 0 },
            ...(state.closeInterrupted ? { interrupted: { kind: 'key', t: 5, epoch: Date.now() } } : {}) };
        },
      };
    },
    snapshotScene: async () => ({ appPid: 99, chromeWindow: 8, chromeTab: 22 }),
    restoreScene: async (_scene, options) => { await options.native({ kind: 'restoreScene' }, { policy: 'restore' }); return { ok: true, appFrontmost: true }; },
    activateChrome: bridge.activateChrome,
    selectTab: async (id, o) => { await o.native({ kind: 'selectTab', tabId: id, windowId: o.windowId }); return { ok: true, ...target(id), changed: false }; },
    openNavigationObserver: async () => ({ startedAt: Date.now(), untouched: async () => true, close: async () => {} }),
    cgevent: async args => {
      if (args[0] === 'displays') return state.displaysOk
        ? { ok: true, displays: [{ id: 1, isMain: true, boundsPoints: { x: 0, y: 0, w: 1920, h: 1080 } }], locked: false, displaysAsleep: false }
        : { displays: [] };
      if (args[0] === 'mousepos') return { x: 10, y: 20 };
      if (args[0] === 'windowsat') return { windows: [] };
      if (args[0] !== 'idle') throw new Error(`B.cgevent ${args[0]} reached in take8 test`);
      note('idle');
      return reading();
    },
  });
}
async function world(o = {}) {
  for (const t = Date.now(); idx.__taskHoldForTests() && Date.now() - t < 3000;) await sleep(20);
  await idx.taskPlanTool({ done: true }).catch(() => {});
  idx.__resetPanelTaskForTests(); idx.__resetLedgerForTests(); idx.__resetNativeTargetsForTests(); idx.__resetShotsForTests();
  idx.__setTakeoverForTests(true);
  idx.__setRetryForTests({ maxMs: 1500, pauseMs: 10 });
  S.writeSettings({ inputMode: 'auto', inputSpeed: 1, ...(o.settings || {}) });
  state = { front: 10, windows: WINDOWS(o), holds: [], inputs: [], kb: keyboard(), closeInterrupted: false, ...o };
  log = [];
  idx.__setBridgeForTests(fakeBridge());
  for (const id of [10, 22, 23, 33]) await T.forgetTab(id).catch(() => {});
  await rm(ACTIVITY, { force: true });
}
async function run(name, args) {
  const started = Date.now();
  const r = await idx.callTool({ params: { name, arguments: args } }, {});
  const rows = (await readFile(ACTIVITY, 'utf8').catch(() => '')).split('\n').filter(Boolean).map(l => JSON.parse(l));
  const posted = state.holds.flatMap(h => (Array.isArray(h.reply?.posted) ? h.reply.posted : []));
  return { text: r.content.filter(c => c.type === 'text').map(c => c.text).join('\n'), isError: !!r.isError,
    error: r.structuredContent?.error || null, ms: Date.now() - started, row: rows.at(-1) ?? null,
    holds: state.holds.length, asked: state.holds.filter(h => h.clearStuck).map(h => h.clearStuck),
    releases: posted.filter(p => p.stuckClear === true), keyDowns: posted.filter(p => p.type === 'keyDown'),
    inputs: [...state.inputs], reads: log.filter(e => e === 'idle').length };
}
const said = r => `${r.ms} ms; ${r.reads} reading(s); ${r.holds} hold(s), clear asked ${JSON.stringify(r.asked)}; ${r.releases.length} release(s); ` +
  `inputs ${r.inputs}; ${r.isError ? r.error?.code : 'ok'}; row ${JSON.stringify(r.row && { code: r.row.code, inputDelivery: r.row.inputDelivery })}`;
const activated = () => log.filter(e => e.startsWith('activate ')).map(e => Number(e.slice(9)));

const cases = [];
const add = (kind, name, label, fn) => cases.push({ kind, name, label, fn });
const evidence = [];

/* ---- 1. no hands-off wait */

add('new', 'busy-proceeds', 'the user types without a pause (a key event every 30 ms): press_key takes over at once after one reading; no wait, no user_busy, nothing about waiting in the reply', async () => {
  await world({ kb: keyboard({ typing: true }) });
  const r = await run('press_key', { tab: 22, key: 'enter' });
  evidence.push(`busy-proceeds: ${said(r)}`);
  assert.equal(r.isError, false, r.text);
  assert.equal(r.reads, 1, `readings: ${r.reads}`);
  assert.ok(r.ms < 1500, `waited for the user: ${r.ms} ms`);
  assert.deepEqual(r.inputs, ['key']);
  assert.equal(r.holds, 1);
  assert.doesNotMatch(r.text + JSON.stringify(r.row), /user_busy|停手/);
});

add('new', 'idle-setting-ignored', 'the old idleSeconds setting (10 s) with keys last pressed 5 s ago: still one reading and no wait (the setting is read but ignored)', async () => {
  await world({ kb: keyboard({ restMs: 5000 }), settings: { idleSeconds: 10 } });
  assert.equal(S.get('idleSeconds'), 10, 'fixture: the old setting is still readable');
  const r = await run('press_key', { tab: 22, key: 'enter' });
  evidence.push(`idle-setting-ignored: ${said(r)}`);
  assert.equal(r.isError, false, r.text);
  assert.equal(r.reads, 1);
  assert.ok(r.ms < 1500, `waited for the idle setting: ${r.ms} ms`);
  assert.deepEqual(r.inputs, ['key']);
});

add('new', 'held-key-released', 'A really held (repeating) at the reading: not waited out — handed to the hold at once (quietS 0), one key-up for A inside the hold, the key press proceeds; no key-down of the release', async () => {
  await world({ kb: keyboard({ onFirstRead: t => state.kb.presses.push({ code: 0, from: t - 400, to: t + 5000, repeat: true }) }) });
  const r = await run('press_key', { tab: 22, key: 'enter' });
  evidence.push(`held-key-released: ${said(r)}`);
  assert.equal(r.isError, false, r.text);
  assert.deepEqual(r.asked, [{ keys: [0], quietS: 0 }]);
  assert.equal(r.releases.length, 1);
  assert.equal(r.releases[0].holding, true, 'released outside the hold');
  assert.deepEqual(r.keyDowns, []);
  assert.deepEqual(r.inputs, ['key']);
  assert.ok(r.ms < 1500, `waited: ${r.ms} ms`);
});

add('new', 'modifier-held', 'left ⌘ read as held (70 s, no key event): never released, never waited out a round — the hold refuses it after three quick tries (input_held, not_sent, at most four holds)', async () => {
  await world({ kb: keyboard({ stale: [55], restMs: 70_000 }) });
  const r = await run('press_key', { tab: 22, key: 'enter' });
  evidence.push(`modifier-held: ${said(r)}`);
  assert.equal(r.error?.code, 'input_held', r.text);
  assert.equal(r.error?.inputDelivery, 'not_sent');
  assert.deepEqual(r.asked, []);
  assert.equal(r.releases.length, 0);
  assert.ok(r.holds >= 1 && r.holds <= 4, `holds: ${r.holds}`);
  assert.deepEqual(r.inputs, []);
  assert.match(r.text, /「左 ⌘」正被按着/);
});

/* ---- 2. the user's input does not stop or pause the agent */

add('new', 'done-after-user', 'a task whose hold ends with the user\'s keys while things are put back (a confirmed release, no stop): task_plan done says the task finished (✅), never "unfinished: the user interrupted"', async () => {
  await world();
  await run('task_plan', { task: 'Take8 job', steps: ['press'], return_focus: 'origin' });
  const step = await run('press_key', { tab: 22, key: 'enter' });
  assert.equal(step.isError, false, step.text);
  assert.ok(idx.__taskHoldForTests(), 'the job kept no hold');
  state.closeInterrupted = true;
  const done = await run('task_plan', { done: true });
  evidence.push(`done-after-user: ${JSON.stringify(done.text.split('\n')[0].slice(0, 160))}`);
  assert.equal(done.isError, false, done.text);
  assert.match(done.text, /^✅ 任务「Take8 job」结束/);
  assert.doesNotMatch(done.text, /未完成|中断/);
});

add('new', 'late-after-release', 'a standalone action, the user\'s keys while things are put back after it: the result stands, said without "you took over" or "the takeover was interrupted"; the row is a success', async () => {
  await world({ closeInterrupted: true });
  const r = await run('press_key', { tab: 22, key: 'enter' });
  evidence.push(`late-after-release: ${said(r)}; text ${JSON.stringify(r.text.split('\n').filter(l => /还原|输入/.test(l)))}`);
  assert.equal(r.isError, false, r.text);
  assert.match(r.text, /已在页面里按了 enter/);
  assert.match(r.text, /操作结束时有键盘鼠标输入；(原场景已执行恢复|前台 App 已切回)/, 'the restoration done is not said');
  assert.doesNotMatch(r.text, /接管已中断|你动了|你开始操作|检测到用户操作|没有把光标和前台窗口/);
  assert.equal(r.row?.ok, true, JSON.stringify(r.row));
});

add('new', 'step-error-user', 'a task step that fails (another app stays in front) while the user types as things are put back: the plan pauses for the failed step ("这一步没有完成"), never "the user\'s input interrupted the takeover"', async () => {
  await world();
  await run('task_plan', { task: 'Take8 step', steps: ['a', 'b'], return_focus: 'origin' });
  Object.assign(state, { activationFails: true, closeInterrupted: true });
  const a = await run('press_key', { tab: 22, key: 'enter' });
  assert.equal(a.error?.code, 'activate_unconfirmed', a.text);
  Object.assign(state, { activationFails: false, closeInterrupted: false });
  const b = await run('press_key', { tab: 22, key: 'tab' });
  evidence.push(`step-error-user: ${said(a)} | ${said(b)}; ${JSON.stringify(b.text.split('\n')[0].slice(0, 120))}`);
  assert.equal(b.error?.code, 'task_interrupted', b.text);
  assert.match(b.text, /这一步没有完成/);
  assert.doesNotMatch(b.text, /用户操作中断/);
  await run('task_plan', { done: true });
});

add('new', 'gap-typing', 'a task: the user keeps typing between two steps (the gap poll runs): the second step goes on in the same hold, the plan is not interrupted', async () => {
  await world({ kb: keyboard({ typing: true }) });
  await run('task_plan', { task: 'Take8 gap', steps: ['a', 'b'], return_focus: 'origin' });
  const a = await run('press_key', { tab: 22, key: 'enter' });
  await sleep(700);   // one gap poll (500 ms) while the user types
  const b = await run('press_key', { tab: 22, key: 'tab' });
  evidence.push(`gap-typing: ${said(a)} | ${said(b)}`);
  assert.equal(a.isError, false, a.text); assert.equal(b.isError, false, b.text);
  assert.equal(state.holds.length, 1, 'the job took over twice');
  assert.doesNotMatch(b.text, /未完成|暂停|中断/);
  await run('task_plan', { done: true });
});

/* ---- 4. the user's current page */

add('new', 'current-page', 'press_key without tab: the active tab of the user\'s front non-agent window (22), not the agent window in front (10); read from one listing at call time', async () => {
  await world();
  const r = await run('press_key', { key: 'enter' });
  evidence.push(`current-page: ${said(r)}; activated ${activated()}`);
  assert.equal(r.isError, false, r.text);
  assert.deepEqual(activated(), [22], `activated: ${activated()}`);
  assert.equal(log.filter(e => e === 'listTabs').length >= 1, true);
  assert.ok(log.indexOf('listTabs') < log.indexOf('session hold'), `listed after the hold: ${log}`);
});

add('new', 'no-user-window', 'no front user window (only the agent window and a minimized one): press_key and read_page without tab refuse tab_required, not_sent; no hold, no session, no page read', async () => {
  for (const tool of ['press_key', 'read_page']) {
    await world({ userMinimized: true });
    const r = await run(tool, tool === 'press_key' ? { key: 'enter' } : {});
    evidence.push(`no-user-window ${tool}: ${said(r)}; log ${log}`);
    assert.equal(r.error?.code, 'tab_required', `${tool}: ${r.text}`);
    assert.equal(r.error?.inputDelivery, 'not_sent', tool);
    assert.equal(r.row?.code, 'tab_required', tool);
    assert.equal(r.holds, 0, tool);
    assert.equal(log.some(e => /^session |^eval |^activate /.test(e)), false, `${tool}: ${log}`);
    assert.match(r.text, /list_tabs/);
  }
});

add('kept', 'explicit-tab', 'an explicit tab wins: press_key tab 23 works on 23 and lists nothing to resolve a default', async () => {
  await world();
  const r = await run('press_key', { tab: 23, key: 'enter' });
  assert.equal(r.isError, false, r.text);
  assert.deepEqual(activated(), [23]);
  assert.equal(log.includes('listTabs'), false, `listed: ${log}`);
});

add('new', 'task-bound', 'a task binds its page once: the first step without tab takes the user\'s page (22); when the user\'s front window changes later, the next step without tab stays on the task\'s held page (no new listing, no retarget)', async () => {
  await world({ second: true });
  await run('task_plan', { task: 'Take8 bound', steps: ['a', 'b'], return_focus: 'origin' });
  const a = await run('press_key', { key: 'enter' });
  assert.equal(a.isError, false, a.text);
  assert.deepEqual(activated(), [22]);
  // The user's front window is now 9 (tab 33).
  state.windows = [state.windows[0], { ...state.windows[2], index: 2 }, { ...state.windows[1], index: 3 }];
  const listed = log.filter(e => e === 'listTabs').length;
  const b = await run('press_key', { key: 'tab' });
  evidence.push(`task-bound: ${said(a)} | ${said(b)}; activated ${activated()}`);
  assert.equal(b.isError, false, b.text);
  assert.equal(log.filter(e => e === 'listTabs').length, listed, 'listed again to retarget the task');
  assert.equal(activated().includes(33), false, `retargeted: ${activated()}`);
  assert.equal(state.holds.length, 1, 'a second hold');
  await run('task_plan', { done: true });
});

add('new', 'list-marker', 'list_tabs marks the user\'s current page 「★ 你现在的页面」 (tab 22) — once, never the agent window\'s tab', async () => {
  await world();
  const r = await run('list_tabs', {});
  const lines = r.text.split('\n').filter(l => /tab=\d+/.test(l));
  evidence.push(`list-marker: ${JSON.stringify(lines.map(l => l.trim().slice(0, 40)))}`);
  assert.equal((r.text.match(/★ 你现在的页面/g) || []).length, 2, 'the marker and the closing hint');
  assert.match(lines.find(l => /tab=22\b/.test(l)) || '', /★ 你现在的页面/);
  assert.doesNotMatch(lines.find(l => /tab=10\b/.test(l)) || '', /★/);
});

add('guard', 'escape-order', 'press_key escape without tab: the page-dialog probe and the native-menu check run before the listing that resolves the page (no Apple Event before the menu recovery); then the user\'s page (22)', async () => {
  await world();
  const r = await run('press_key', { key: 'escape' });
  evidence.push(`escape-order: ${said(r)}; ${log.filter(e => ['pageDialog', 'axMenuState', 'listTabs'].includes(e))}`);
  assert.equal(r.isError, false, r.text);
  const at = e => log.indexOf(e);
  assert.ok(at('axMenuState') >= 0 && at('listTabs') > at('axMenuState') && at('listTabs') > at('pageDialog'), `order: ${log}`);
  assert.deepEqual(activated(), [22]);
});

/* ---- r2 (Codex QA r1, coordinator ruling r1) */

/** The user (or a page) switches the window's tab: 23 becomes the front and active tab of window 8. */
function switchFrontTab(to) {
  state.front = to;
  state.windows = state.windows.map(w => w.id !== WIN_OF[to] ? w : { ...w, tabs: w.tabs.map(t => ({ ...t, active: t.id === to })) });
}
const tabsUsed = from => log.slice(from).filter(e => /^(info|eval|activate) /.test(e)).map(e => e.split(' ')[1]);
const UPLOAD = path.join(tmp, 'upload-fixture.txt');
const CONSUMERS = [['read_page', {}], ['click', { marker: 1 }], ['type_text', { text: 'x' }], ['screenshot', {}], ['click_at', { x: 5, y: 5 }],
  ['press_key', { key: 'tab' }], ['hover', { marker: 1 }], ['select_option', { marker: 1, option: 'B' }],
  ['upload_file', { marker: 1, path: UPLOAD }], ['scroll', { direction: 'down' }]];

add('new', 'task-bound-tab', 'A1: a task bound to tab 22 by its first step; then the same window\'s front tab becomes 23 (the fake Chrome\'s front and active tab): each of the ten omitted-tab tools still reads, activates or captures tab 22 only — never the front tab, never 23', async () => {
  await writeFile(UPLOAD, 'take8 fixture');
  const per = [];
  for (const [tool, args] of CONSUMERS) {
    await world();
    await run('task_plan', { task: `Take8 bound ${tool}`, steps: ['a', 'b'], return_focus: 'origin' });
    const a = await run('press_key', { key: 'enter' });
    assert.equal(a.isError, false, `${tool} first step: ${a.text}`);
    assert.deepEqual(activated(), [22], `${tool}: the first step did not bind 22`);
    assert.ok(idx.__taskHoldForTests(), `${tool}: no kept hold`);
    switchFrontTab(23);
    if (tool === 'screenshot') state.displaysOk = true;
    const from = log.length;
    const r = await run(tool, args);
    const used = tabsUsed(from);
    per.push(`${tool}: ${used.join(',') || '-'}${r.isError ? ` (${r.error?.code})` : ''}`);
    assert.ok(used.length > 0, `${tool}: no tab-bearing read, activation or capture: ${log.slice(from)} — ${r.text}`);
    assert.deepEqual([...new Set(used)], ['22'], `${tool} followed the switched tab: ${used} — ${r.text}`);
    await run('task_plan', { done: true });
  }
  evidence.push(`task-bound-tab: ${per.join('; ')}`);
});

add('new', 'list-default-target', 'r3 (Codex QA r2 A1): list_tabs states what a call without tab would actually use — a task bound to 22 while the window switched to 23: 22 starred 「★ 当前任务的页面」 and named in the closing line, 23 not starred; after done:true, 23 is 「★ 你现在的页面」; with no user window, no star and "no default"', async () => {
  await world();
  await run('task_plan', { task: 'Take8 list bound', steps: ['a', 'b'], return_focus: 'origin' });
  const a = await run('press_key', { key: 'enter' });
  assert.equal(a.isError, false, a.text);
  switchFrontTab(23);
  const line = (text, id) => text.split('\n').find(l => new RegExp(`tab=${id}\\b`).test(l)) || '';
  const bound = await run('list_tabs', {});
  // What the resolver itself does in the same state (the statement must match it).
  const from = log.length;
  const step = await run('press_key', { key: 'tab' });
  const used = tabsUsed(from);
  evidence.push(`list-default-target bound: ${JSON.stringify([line(bound.text, 22).trim().slice(0, 30), line(bound.text, 23).trim().slice(0, 30)])}; resolver used ${used}`);
  assert.equal(step.isError, false, step.text);
  assert.deepEqual([...new Set(used)], ['22'], 'fixture: the resolver uses the bound tab');
  assert.match(line(bound.text, 22), /★ 当前任务的页面/);
  assert.doesNotMatch(line(bound.text, 23), /★/);
  assert.match(bound.text, /不传 tab 时用「★ 当前任务的页面」（tab=22/);
  assert.doesNotMatch(bound.text, /★ 你现在的页面/);
  await run('task_plan', { done: true });
  const after = await run('list_tabs', {});
  assert.match(line(after.text, 23), /★ 你现在的页面/);
  assert.doesNotMatch(line(after.text, 22), /★/);
  assert.match(after.text, /不传 tab 时用「★ 你现在的页面」/);
  await world({ userMinimized: true });
  const none = await run('list_tabs', {});
  assert.doesNotMatch(none.text, /★ [^ ]+的页面 tab=/);
  assert.match(none.text, /现在没有默认页面（也没有你在用的 Chrome 窗口/);
  assert.doesNotMatch(none.text, /不传 tab 时用/);
});

add('new', 'agent-state-unknown', 'A2: the agent-window record is unreadable, empty, partial (a write under way) or of another shape: a call without tab refuses tab_required (not_sent) — no hold, no activation, no page read — and list_tabs marks no page', async () => {
  const STATE = process.env.CHROME_BRIDGE_AGENT_STATE;
  const good = await readFile(STATE, 'utf8');
  const per = [];
  try {
    for (const [label, write] of [
      ['partial', () => writeFile(STATE, '{"byProfile":{"Default":{"windowId')],
      ['empty', () => writeFile(STATE, '')],
      ['array', () => writeFile(STATE, '[]')],
      ['no windows key', () => writeFile(STATE, '{}')],
      ['bad window id', () => writeFile(STATE, '{"byProfile":{"Default":{"name":"Me"}}}')],
      ['unreadable', async () => { await rm(STATE, { force: true }); await mkdir(STATE); }]]) {
      await world();
      await write();
      try {
        const r = await run('press_key', { key: 'enter' });
        const l = await run('list_tabs', {});
        per.push(`${label}: ${r.error?.code}/${r.error?.inputDelivery}`);
        assert.equal(r.error?.code, 'tab_required', `${label}: ${r.text}`);
        assert.equal(r.error?.inputDelivery, 'not_sent', label);
        assert.match(r.text, /agent 专用窗口的记录现在读不到/, label);
        assert.equal(r.holds, 0, label);
        assert.equal(log.some(e => /^session |^eval |^activate /.test(e)), false, `${label}: ${log}`);
        assert.doesNotMatch(l.text, /★ [^ ]+的页面 tab=/, `${label}: list_tabs marked a page`);
        assert.match(l.text, /现在没有默认页面（agent 专用窗口的记录现在读不到/, `${label}: list_tabs claims a default`);
      } finally { await rm(STATE, { recursive: true, force: true }); await writeFile(STATE, good); }
    }
  } finally { await writeFile(STATE, good); }
  evidence.push(`agent-state-unknown: ${per.join('; ')}`);
});

add('kept', 'agent-state-absent', 'A2: only a missing agent-window record is confirmed absence (no agent window): a call without tab works on the front window\'s active tab', async () => {
  const STATE = process.env.CHROME_BRIDGE_AGENT_STATE;
  const good = await readFile(STATE, 'utf8');
  try {
    await world();
    await rm(STATE, { force: true });
    const r = await run('press_key', { key: 'enter' });
    assert.equal(r.isError, false, r.text);
    assert.deepEqual(activated(), [10]);
  } finally { await writeFile(STATE, good); }
});

add('kept', 'task-gap-held', 'A3 (ruling r1): during a task_plan the takeover stays across the gap between steps — the same kept hold before and after a gap poll, no session closed until done:true', async () => {
  await world();
  await run('task_plan', { task: 'Take8 continuous', steps: ['a', 'b'], return_focus: 'origin' });
  const a = await run('press_key', { tab: 22, key: 'enter' });
  assert.equal(a.isError, false, a.text);
  const held = idx.__taskHoldForTests();
  assert.ok(held, 'no kept hold after the step');
  const closedBefore = log.filter(e => e === 'session close').length;
  await sleep(700);   // one gap poll (500 ms)
  assert.equal(idx.__taskHoldForTests(), held, 'the hold ended or changed in the gap');
  assert.equal(log.filter(e => e === 'session close').length, closedBefore, 'a session closed in the gap');
  await run('task_plan', { done: true });
  assert.equal(idx.__taskHoldForTests(), null);
  assert.ok(log.filter(e => e === 'session close').length > closedBefore, 'done:true did not release');
});

add('kept', 'standalone-released', 'A3 (ruling r1): outside a task, a standalone action releases its takeover when it ends — input between standalone actions is the user\'s (no hold kept)', async () => {
  await world();
  const r = await run('press_key', { tab: 22, key: 'enter' });
  assert.equal(r.isError, false, r.text);
  const key = log.indexOf('session key'), close = log.lastIndexOf('session close');
  assert.ok(key >= 0 && close > key, `not released after the action: ${log}`);
  assert.equal(idx.__taskHoldForTests(), null, 'a hold was kept after a standalone action');
});

/* ------------------------------------------------------------ helper level */

const HOLD = (o = {}) => ['hold', { takeoverUntilDone: true, takeoverIdleMs: 20_000, ...o }];
const BEGIN = ['begin', { chromePid: 42, window: 7, windowBounds: { x: 0, y: 0, w: 1200, h: 900 }, takeover: true }];
const keyDowns = r => (Array.isArray(r?.posted) ? r.posted : []).filter(p => p.type === 'keyDown').length;
async function helperCase(fn) {
  const h = openHelper();
  try { return await fn(h); } finally { await h.end().catch(() => {}); }
}

add('new', 'tap-rearm', 'the system disables the takeover tap (timeout, then user input) and the monitor: each is armed again, the hold stays active and the next key goes out; tapRearms counts them', async () => helperCase(async h => {
  assert.equal((await h.req(...HOLD())).ok, true);
  assert.equal((await h.req(...BEGIN)).ok, true);
  const d1 = await h.req('_inject', { kind: 'tapDisabled' });
  assert.deepEqual([d1.takeover.active, d1.takeover.aborted, d1.takeover.tapDiagnostic, d1.takeover.tapRearms], [true, false, undefined, 1], JSON.stringify(d1.takeover));
  const k1 = await h.req('key', { name: 'space' });
  assert.equal(k1.ok, true, JSON.stringify(k1)); assert.equal(keyDowns(k1), 1);
  const d2 = await h.req('_inject', { kind: 'tapDisabled', reason: 'user_input' });
  assert.deepEqual([d2.takeover.active, d2.takeover.tapRearms], [true, 2]);
  const d3 = await h.req('_inject', { kind: 'monitorDisabled' });
  assert.deepEqual([d3.takeover.active, d3.takeover.aborted, d3.takeover.tapRearms], [true, false, 3]);
  const k2 = await h.req('key', { name: 'space' });
  assert.equal(k2.ok, true, `the monitor was not armed again: ${JSON.stringify(k2)}`);
  const e = await h.end();
  evidence.push(`tap-rearm: ${JSON.stringify(e?.takeover)}`);
  assert.deepEqual([e.takeover.releasedBy, e.takeover.aborted, e.takeover.tapRearms], ['end', false, 3]);
}));

add('guard', 'rearm-fails', 'arming the tap again does not take: the hold is lost exactly as before (tap_disabled, its diagnostic), nothing more is posted; the refusal says the system stopped the takeover (takeover_expired)', async () => helperCase(async h => {
  assert.equal((await h.req(...HOLD())).ok, true);
  assert.equal((await h.req(...BEGIN)).ok, true);
  await h.req('_fake', { rearm: false });
  const d = await h.req('_inject', { kind: 'tapDisabled' });
  assert.deepEqual([d.takeover.active, d.takeover.aborted, d.takeover.abortedBy, d.takeover.tapDiagnostic?.reason, d.takeover.tapRearms],
    [false, true, 'tap_disabled', 'timeout', undefined], JSON.stringify(d.takeover));
  const k = await h.req('key', { name: 'space' });
  assert.equal(k.error, 'aborted'); assert.equal(k.postedInput, 0);
  const e = bridge.sessionError(k);
  assert.equal(e.code, 'takeover_expired');
  assert.match(e.message, /系统中断了输入拦截/);
}));

add('guard', 'rearm-bound', 'a tap the system keeps disabling: armed again three times; the fourth notice loses the hold (tap_disabled)', async () => helperCase(async h => {
  assert.equal((await h.req(...HOLD())).ok, true);
  for (let i = 1; i <= 3; i++) {
    const d = await h.req('_inject', { kind: 'tapDisabled' });
    assert.deepEqual([d.takeover.active, d.takeover.tapRearms], [true, i], `notice ${i}: ${JSON.stringify(d.takeover)}`);
  }
  const d4 = await h.req('_inject', { kind: 'tapDisabled' });
  assert.deepEqual([d4.takeover.active, d4.takeover.abortedBy], [false, 'tap_disabled'], JSON.stringify(d4.takeover));
}));

add('guard', 'rearm-native-inflight', 'a tap disabled while a native write is in flight (dialog answer, at its readback): not armed again — the transaction stays unresolved (unknown, noRetry), as before', async () => helperCase(async h => {
  const tgt = { chromePid: 42, windowId: 1, tabId: 5, cgWindow: 7 };
  const scene = { appPid: 9, chromePid: 42, chromeWindow: 1, chromeTab: 5, cgWindow: 7 };
  const held = await h.req('hold', { takeoverIdleMs: 10_000 }); assert.equal(held.ok, true);
  await h.req('_native', { dialog: { instance: 'A', open: true, buttons: ['OK'], fields: 1 } });
  const probe = await h.req('inspectDialog', { schema: 1, target: tgt });
  assert.equal((await h.req('bindNativeTarget', { schema: 1, epoch: held.epoch ?? 1, target: tgt })).ok, true);
  assert.equal((await h.req('recordNativeScene', { schema: 1, epoch: held.epoch ?? 1, scene })).ok, true);
  const disabled = h.req('_inject', { kind: 'tapDisabled', at: 'dialog_readback' });
  const r = await h.req('nativeChrome', { schema: 1, epoch: held.epoch ?? 1, operationId: 'take8-1',
    intent: { kind: 'dialogAnswer', dialogToken: probe.identity.dialogToken, button: 'OK', text: 'fixture' } });
  await disabled;
  evidence.push(`rearm-native-inflight: ${r.ok}/${r.inputDelivery}/${r.error}`);
  assert.equal(r.ok, false, JSON.stringify(r)); assert.equal(r.inputDelivery, 'unknown'); assert.equal(r.noRetry, true);
  const st = await h.req('status');
  assert.equal(st.takeover?.tapRearms, undefined, 'armed again during a native write');
}));

add('new', 'slipped-input', 'user keys and a click that reach the listen-only tap while the hold is ours (they slipped past a disabled moment): counted, never an interruption — status stays clean and the next key goes out', async () => helperCase(async h => {
  assert.equal((await h.req(...HOLD())).ok, true);
  assert.equal((await h.req(...BEGIN)).ok, true);
  for (const kind of ['key', 'key', 'button']) await h.req('_inject', { kind, via: 'monitor' });
  const st = await h.req('status');
  evidence.push(`slipped-input: interrupted ${JSON.stringify(st.interrupted)}, takeover ${JSON.stringify(st.takeover)}`);
  assert.equal(st.interrupted, null);
  assert.deepEqual([st.takeover.active, st.takeover.aborted, st.takeover.rearmSlipped], [true, false, 3]);
  const k = await h.req('key', { name: 'space' });
  assert.equal(k.ok, true, JSON.stringify(k)); assert.equal(keyDowns(k), 1);
  const e = await h.end();
  assert.equal(e.interrupted, null);
}));

add('guard', 'monitored-slipped', 'outside a hold (monitored mode, CHROME_BRIDGE_TAKEOVER=0) the same event is the user\'s interruption, as before', async () => helperCase(async h => {
  assert.equal((await h.req('begin', { ...BEGIN[1], takeover: false })).ok, true);
  await h.req('_inject', { kind: 'key', via: 'monitor' });
  const st = await h.req('status');
  assert.equal(st.interrupted?.kind, 'key', JSON.stringify(st));
  const k = await h.req('key', { name: 'space' });
  assert.equal(k.ok, false); assert.equal(keyDowns(k), 0);
}));

add('kept', 'shake-ignored', 'a mouse shake while held (twelve alternating 40 pt moves) never stops the takeover; Esc twice still does', async () => helperCase(async h => {
  assert.equal((await h.req(...HOLD())).ok, true);
  for (let i = 0; i < 12; i++) await h.req('_inject', { kind: 'shake', dx: i % 2 ? -40 : 40 });
  const st = await h.req('status');
  assert.deepEqual([st.takeover.active, st.takeover.aborted, st.takeover.abortedBy], [true, false, null], JSON.stringify(st.takeover));
  await h.req('_inject', { kind: 'esc' }); await h.req('_inject', { kind: 'esc' });
  const after = await h.req('status');
  assert.deepEqual([after.takeover.aborted, after.takeover.abortedBy], [true, 'esc']);
}));

add('kept', 'esc-twice', 'Esc pressed twice ends the takeover (abortedBy esc), the next key is refused and the refusal is the user\'s cancel (user_cancelled)', async () => helperCase(async h => {
  assert.equal((await h.req(...HOLD())).ok, true);
  const one = await h.req('_inject', { kind: 'esc' });
  assert.equal(one.takeover?.aborted ?? false, false, 'one Esc stopped it');
  await h.req('_inject', { kind: 'esc' });
  await sleep(600);   // the second Esc's key-up is dropped first (0.4 s)
  const st = await h.req('status');
  assert.deepEqual([st.takeover.active, st.takeover.aborted, st.takeover.abortedBy, st.takeover.releasedBy], [false, true, 'esc', 'esc']);
  const k = await h.req('key', { name: 'space' });
  assert.equal(k.ok, false); assert.equal(keyDowns(k), 0);
  const e = bridge.sessionError(k);
  assert.equal(e.code, 'user_cancelled'); assert.match(e.message, /两次 Esc/);
}));

/* ------------------------------------------------------------ the panel (offscreen snapshot, OCR) */

const CBMENU = process.env.TAKE8_CBMENU || path.join(HERE, '..', 'bin', 'cbmenu');
const OCR_BIN = path.join(HERE, '..', 'bin', 'cgevent');
/** r4 (Codex QA r3 A1, ruling r3): a synchronous child's failure as infrastructure — our own timeout (ETIMEDOUT) TIMEOUT,
 * a kill by a signal → SIGNAL, a launch that never started (any errno: ENOENT, EACCES, EAGAIN, …) SPAWN, a non-zero exit INFRA. */
function classifyChildError(e) {
  if (e?.code === 'ETIMEDOUT') return 'TIMEOUT';
  if (e?.signal) return 'SIGNAL';
  if (typeof e?.code === 'string') return 'SPAWN';
  return 'INFRA';
}
/** One native child run to completion (cbmenu --snapshot draws offscreen: nothing on screen; cgevent ocr reads a file).
 * Every synchronous child launch of this file goes through here (runs/TAKE8/spawn-gate.py checks it): a child that cannot
 * start, is signalled, times out or exits non-zero is classified, never a FAIL. TAKE8_CHILD_FAULT=spawn|signal|exit forces
 * each (a binary that does not exist; a shell that kills itself; /usr/bin/false). */
function nativeRun(bin, args, env) {
  const [file, argv] = FAULT === 'spawn' ? [path.join(tmp, 'no-such-binary'), args] : FAULT === 'signal' ? ['/bin/sh', ['-c', 'kill -KILL $$']]
    : FAULT === 'exit' ? ['/usr/bin/false', []] : [bin, args];
  try { return execFileSync(file, argv, { encoding: 'utf8', timeout: 90_000, env, stdio: ['ignore', 'pipe', 'pipe'] }); }
  catch (e) {
    const kind = classifyChildError(e);
    if (current && !current.infra) current.infra = { kind, message: `${path.basename(bin)} ${args[0]}: ${e.code || e.signal || e.status}` };
    throw new Infra(kind, `${path.basename(bin)} failed`);
  }
}
function panelText(lang) {
  const dir = path.join(tmp, `snap-${lang}-${Date.now()}`);
  const out = path.join(dir, 'settings.png');
  // r4: no child for a directory (Codex QA r3 A1); a failure to make it in our own scratch is infrastructure, never a FAIL.
  try { mkdirSync(path.join(dir, 'cache'), { recursive: true }); }
  catch (e) {
    if (current && !current.infra) current.infra = { kind: 'INFRA', message: `scratch directory: ${e.code || e.message}` };
    throw new Infra('INFRA', 'scratch directory');
  }
  const env = { PATH: '/usr/bin:/bin', HOME: dir, TMPDIR: dir, CHROME_BRIDGE_UI_LANG: lang, CHROME_BRIDGE_SETTINGS: path.join(dir, 'none.json'),
    CHROME_BRIDGE_LOCK: path.join(dir, 'cache', 'input.lock'), CHROME_BRIDGE_ACTIVITY: path.join(dir, 'none.jsonl'),
    CHROME_BRIDGE_DISPLAY_OFF: path.join(dir, 'display-off.json'), CHROME_BRIDGE_ONBOARDING: path.join(dir, 'onboarding.json'), CHROME_BRIDGE_HABITS: 'off' };
  const r = JSON.parse(nativeRun(CBMENU, ['--snapshot', out, '--habits', 'none', '--page', 'settings', '--demo'], env));
  assert.equal(r.w, 360, `${lang}: ${r.w} pt wide`);
  const o = JSON.parse(nativeRun(OCR_BIN, ['ocr', out, '--langs', 'zh-Hans,en-US'], { PATH: '/usr/bin:/bin', HOME: dir, TMPDIR: dir }));
  return o.lines.map(l => l.text).join('\n');
}

add('new', 'panel-line', 'the panel\'s settings page (offscreen snapshot, OCR, zh and en): the one line 「agent 操作时直接接管键盘鼠标，连按两次 Esc 停止」 replaces the idle-wait row and its choices', async () => {
  const zh = panelText('zh'), en = panelText('en');
  evidence.push(`panel-line: zh ${JSON.stringify((zh.match(/[^\n]*接管键盘鼠标[^\n]*/g) || []).slice(0, 3))}; en ${JSON.stringify((en.match(/[^\n]*(keyboard and mouse|Esc twice)[^\n]*/g) || []).slice(0, 3))}`);
  assert.match(zh.replace(/\s+/g, ''), /直接接管键盘鼠标/, zh);
  assert.match(zh.replace(/\s+/g, ''), /连按两次.{1,4}停止/, zh);   // OCR may read the keycap word Esc as ESG
  assert.doesNotMatch(zh, /等你停手/);
  assert.match(en, /at once/i, en);
  assert.match(en, /Esc twice/i, en);
  assert.doesNotMatch(en, /pause before taking over/i);
});

add('kept', 'harness-classifier', 'r4 (Codex QA r3 A1): a synchronous child launch that fails is classified, never a behavioural result — EAGAIN/ENOENT/EACCES at launch → SPAWN, our timeout → TIMEOUT, killed by a signal → SIGNAL, a non-zero exit → INFRA', async () => {
  for (const [e, kind] of [[{ code: 'EAGAIN', errno: -35, syscall: 'spawnSync /bin/mkdir' }, 'SPAWN'], [{ code: 'ENOENT' }, 'SPAWN'], [{ code: 'EACCES' }, 'SPAWN'],
    [{ code: 'ETIMEDOUT', signal: 'SIGTERM', status: null }, 'TIMEOUT'], [{ signal: 'SIGKILL', status: null }, 'SIGNAL'], [{ status: 3 }, 'INFRA']]) {
    assert.equal(classifyChildError(Object.assign(new Error('fixture'), e)), kind, JSON.stringify(e));
  }
});

/* ------------------------------------------------------------ run */

let passed = 0, failed = 0, infra = 0, timedOut = 0;
for (const kind of ['new', 'guard', 'kept']) {
  for (const c of cases.filter(x => x.kind === kind && (!ONLY || ONLY.includes(x.name)))) {
    const ctx = { infra: null };
    current = ctx;
    let timer;
    const outcome = await Promise.race([
      Promise.resolve().then(() => c.fn()).then(() => ({ ok: true }), error => ({ ok: false, error })),
      new Promise(r => { timer = setTimeout(() => r({ timeout: true }), WATCHDOG_MS); })]);
    clearTimeout(timer);
    current = null;
    // Classification first: a watchdog or a helper child's failure is never a behavioural result.
    if (outcome.timeout) { timedOut++; console.log(`TIMEOUT  [${kind}] ${c.name}: past ${WATCHDOG_MS} ms`); continue; }
    if (ctx.infra || outcome.error?.infra) {
      infra++;
      const f = ctx.infra || { kind: outcome.error.infra, message: outcome.error.message };
      console.log(`${f.kind}  [${kind}] ${c.name}: ${f.message}`);
      continue;
    }
    if (outcome.ok) { passed++; console.log(`  ok    [${kind}] ${c.name}: ${c.label}`); }
    else { failed++; console.log(`FAIL  [${kind}] ${c.name}: ${c.label}\n${outcome.error?.stack || outcome.error}`); }
  }
}
assert.ok(passed + failed + infra + timedOut > 0, `no case named ${ONLY}`);
idx.__resetPanelTaskForTests();
for (const line of evidence) console.log(`  evidence  ${line}`);
console.log(`\ntake8 tests: ${passed} passed, ${failed} failed, ${infra} infrastructure, ${timedOut} timed out.`);
await rm(tmp, { recursive: true, force: true }).catch(() => {});
process.exit(timedOut ? 124 : infra ? 125 : failed ? 1 : 0);
