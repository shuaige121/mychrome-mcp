#!/usr/bin/env node
/* SYSDLG7 (problems-20261101, contracts-batch7.md amendment r2): name the macOS system dialog that blocks every read.
 * Field 2026-11-08: a SecurityAgent authorization dialog (layer 1000) made the Accessibility API report 0 windows for every
 * app; every read, input and close then refused with dialog_probe_unknown and a generic text.
 *   1. `chromectl sysdialog`: one bounded CGWindowList read of the on-screen windows, owner name / layer / on-screen flag
 *      only, against a finite allowlist; finite reply; any doubt is unknown (never "no dialog"). Here the normal command
 *      runs with its window-list read answered from a file (MYCHROME_SYSDIALOG_TEST_ROWS): nothing is read from the screen.
 *      A chromectl that times out, cannot start, dies by a signal or exits non-zero is an infrastructure failure: a
 *      TIMEOUT / SPAWN / SIGNAL / INFRA line (exit 124 / 125), never a FAIL.
 *   2. A call about to refuse with dialog_probe_unknown (any stage or point) or native_read_unknown that provably sent
 *      nothing runs the check once; an allowlisted owner → `system_dialog` (not_sent, no further eval or input), row field
 *      systemDialogOwner. No / unknown / throw / timeout / another owner → the original code and text unchanged.
 *   3. The receipt's words (≤ 600 chars) and the original's finite diagnostics (r2 A1); one user notification per episode
 *      (≤ 120 zh / 240 en), owner-free fixed words; an episode ends only on evidence the prompt is gone (r2 A2); no stuck
 *      note for these refusals (r2 B2).
 * Production callTool with a fake bridge (as test/diag1.test.mjs); dialog-probe and native-read failures are made by the real
 * bridge.js parse of a synthetic chromectl reply. The real window-list read never runs here: child_process.execFile is
 * intercepted before src/ loads, and a `chromectl sysdialog` call (exactly that argument) is answered here, recorded, and
 * never started. Kinds: new (each FAILs with src/ at fd936bc), guard (a limit of the new code). SYSDLG7_CASE=<name>[,…]
 * runs those cases; SYSDLG7_WATCHDOG_MS shortens every watchdog (a watchdog prints TIMEOUT, never FAIL, and exits 124);
 * SYSDLG7_CHROMECTL points the native case at another chromectl binary (base removal, mutants); SYSDLG7_NATIVE_TIMEOUT_MS and
 * SYSDLG7_NATIVE_DELAY_MS (every injected window list answers that late) exist for the infrastructure proofs. */
import './isolate-settings.mjs';
import assert from 'node:assert/strict';
import cp from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import { promisify } from 'node:util';
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import { readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

/* ------------------------------------------------------------ the real window-list read is never started */

/** Every `chromectl sysdialog` (the screen read) this file's code reaches: answered here with a SecurityAgent reply (so a
 * path that should never read the real list shows up as a mapping), recorded, never run. */
const REAL_READS = [];
const INTERCEPT_REPLY = JSON.stringify({ ok: true, systemDialog: true, owner: 'SecurityAgent' });
const screenRead = args => Array.isArray(args) && args.length === 1 && args[0] === 'sysdialog';
const originalExecFile = cp.execFile;
function interceptedExecFile(file, args, ...rest) {
  if (screenRead(args)) throw new Error('SYSDLG7 test: the real window-list read is never started');
  return originalExecFile.call(this, file, args, ...rest);
}
interceptedExecFile[promisify.custom] = function (file, args, options) {
  if (screenRead(args)) {
    REAL_READS.push({ file: String(file), args: [...args], timeout: options?.timeout, killSignal: options?.killSignal });
    return Promise.resolve({ stdout: INTERCEPT_REPLY + '\n', stderr: '' });
  }
  return originalExecFile[promisify.custom].call(this, file, args, options);
};
cp.execFile = interceptedExecFile;
syncBuiltinESMExports();

const tmp = await mkdtemp(path.join(os.tmpdir(), 'cb-sysdlg7-'));
for (const k of Object.keys(process.env)) if (/^(CLAUDE_CODE_|KITTY_)/.test(k) || k === 'CLAUDECODE') delete process.env[k];
Object.assign(process.env, {
  HOME: path.join(tmp, 'home'), TMPDIR: tmp,
  CHROME_BRIDGE_TAB_DIR: path.join(tmp, 'tabs'), CHROME_BRIDGE_LOCK: path.join(tmp, 'lock', 'input.lock'),
  CHROME_BRIDGE_AGENT_STATE: path.join(tmp, 'agent-window.json'), CHROME_BRIDGE_NOTIFY: '0', CHROME_BRIDGE_AGENT_NAME: 'sysdlg7-test',
  CHROME_BRIDGE_HABITS: 'off', CHROME_BRIDGE_MENUBAR: '0', CHROME_BRIDGE_LANG: 'zh', CHROME_BRIDGE_WARM: '0',
});
for (const k of ['MYCHROME_FOCUS_BACKEND', 'MYCHROME_FOCUS_CARBON_FLAG', 'MYCHROME_FOCUS_RERAISE', 'CHROME_BRIDGE_RETRY_MAX_MS',
  'CHROME_BRIDGE_CALL_BUDGET_MS', 'CHROME_BRIDGE_SECURE_WAIT_MS', 'CHROME_BRIDGE_IDLE_S', 'CHROME_BRIDGE_IDLE_MAX_MS',
  'CHROME_BRIDGE_TAKEOVER', 'CGEVENT_DRYRUN', 'CGEVENT_BIN', 'CHROME_BRIDGE_CLICK_DIAGNOSTICS', 'CHROME_BRIDGE_TIMING_DETAIL',
  'CHROME_BRIDGE_UI_LANG']) delete process.env[k];
await mkdir(path.join(tmp, 'lock'));
await mkdir(process.env.HOME);
await writeFile(process.env.CHROME_BRIDGE_AGENT_STATE, JSON.stringify({ byProfile: { Default: { windowId: 7, name: 'Me' } } }));

const idx = await import('../src/index.js');
const bridge = await import('../src/bridge.js');
const T = await import('../src/tabs.js');
const S = await import('../src/settings.js');
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ACTIVITY = process.env.CHROME_BRIDGE_ACTIVITY;
const TAB_DIR = process.env.CHROME_BRIDGE_TAB_DIR;
const LOCK = process.env.CHROME_BRIDGE_LOCK;
const ONLY = process.env.SYSDLG7_CASE ? process.env.SYSDLG7_CASE.split(',') : null;
const CHROMECTL_BIN = process.env.SYSDLG7_CHROMECTL || path.join(ROOT, 'bin', 'chromectl');
const NATIVE_TIMEOUT_MS = Number(process.env.SYSDLG7_NATIVE_TIMEOUT_MS) > 0 ? Number(process.env.SYSDLG7_NATIVE_TIMEOUT_MS) : 10_000;
const NATIVE_DELAY_MS = Number(process.env.SYSDLG7_NATIVE_DELAY_MS) > 0 ? Number(process.env.SYSDLG7_NATIVE_DELAY_MS) : 0;
const sleep = ms => new Promise(r => setTimeout(r, ms));
idx.__recordForTests(true);
/** Every notification this file's calls dispatch (no real one can leave it). */
let NOTES = [];
const notify = (o = {}) => idx.__notifyForTests({ send: text => NOTES.push(String(text)), everyMs: 0, ...o });
notify();

/** The contract's words, written out here (not imported) so this file also runs against the base. */
const OWNERS = ['SecurityAgent', 'coreautha', 'universalAccessAuthWarn'];
const RECEIPT_ZH = 'macOS 正在显示系统对话框（授权或密码），此时读不到任何窗口。请用户先处理该对话框；处理前不要重试。';
const AGENT_LINE = 'Ask the user to answer the macOS system dialog; retry once after they confirm it is gone.';
const NOTICE_ZH = 'MyChrome 暂停：macOS 正在显示系统对话框，请先处理它';
const GENERIC = '无法完整确认指定原生对话框；请检查当前状态，不要重复发送。';
/** Planted text that must never reach a row, a structured receipt, a receipt or a notification. */
const SECRET = { dialog: 'SYSDLG7SECRETDIALOG', title: 'SYSDLG7SECRETTITLE', url: 'sysdlg7-secret-path', owner: 'SYSDLG7PlantedOwner' };

/* ------------------------------------------------------------ the real bridge parse of a synthetic chromectl reply */

const bridgeSource = await readFile(new URL('../src/bridge.js', import.meta.url), 'utf8');
const bridgeFn = name => {
  const start = bridgeSource.search(new RegExp(`(?:async )?function ${name}\\(`));
  assert.ok(start >= 0, name);
  return bridgeSource.slice(start, bridgeSource.indexOf('\n}', start) + 2);
};
/** The error production bridge.js (runDriver's reply parsing included) throws from `fn` for this chromectl outcome. */
async function bridgeError(fn, reply) {
  const ctx = vm.createContext({
    BridgeError: bridge.BridgeError, humanMessage: bridge.humanMessage, WARM_ON: false, CHROMECTL: '/synthetic/chromectl',
    process: { env: {}, stderr: { write() {} } }, takeWarm: () => null, beforeReadRetry() {},
    runWarm: async () => { throw new Error('no warm process in sysdlg7 test'); },
    execFileP: async () => {
      if (reply.transport) throw Object.assign(new Error('synthetic transport failure'), { stdout: '', stderr: '' });
      return { stdout: JSON.stringify(reply), stderr: '' };
    },
  });
  vm.runInContext(['driverFailureFacts', 'runDriver', 'dialogTarget', 'pageDialog', 'chromeInfo'].map(bridgeFn).join('\n'), ctx);
  try { await ctx[fn](); } catch (e) { return e; }
  throw new Error('the synthetic reply did not fail');
}
const NATIVE = (dialogProbePoint, extra = {}) => ({ ok: false, error: 'dialog_probe_unknown', stage: 'dialog_inspect', inputDelivery: 'not_sent',
  message: `${GENERIC}${SECRET.dialog}`, dialogProbePoint, ...extra });
/** The field reply (REL-T4 smoke, 2026-11-08 00:52): AX reads failing for every app. */
const FIELD = () => bridgeError('pageDialog', NATIVE('native_attribute_read', { axRetries: 4, axError: -25204 }));
const READ_UNKNOWN = () => bridgeError('chromeInfo', { ok: false, error: 'native_read_unknown', stage: 'native_read',
  nativeReadPoint: 'windows', nativeReadReason: 'nil_or_type' });

/* ------------------------------------------------------------ fixture */

const BOUNDS = { left: 0, top: 0, width: 1200, height: 900 };
let state, log;
const note = e => log.push(e);
const target = id => ({ tabId: id, windowId: 7, chromePid: 42, cgWindow: 70, tabActive: true, minimized: false,
  bounds: { ...BOUNDS }, url: `https://shop.test/${SECRET.url}/t${id}`, title: `${SECRET.title} t${id}` });
function page(kind, vars, tab) {
  const t = target(tab == null ? 10 : Number(tab));
  if (kind === 'block') return { ok: true, blocked: null, target: t };
  if (kind === 'read') return { ok: true, target: t, text: 'Readable', hint: '', count: 1, opaque: 0, visibility: 'visible', outline: [] };
  if (kind === 'after') return { ok: true, hasFocus: true, activeEditable: true, activeIsTarget: true, fieldSensitive: false, href: t.url,
    bound: !!vars.BIND?.set, bindingMatches: !!vars.BIND?.check, selectionStable: true, selectionAll: false, focusMoved: false,
    changed: null, fieldHasText: false, confirmedChars: 0, target: t };
  if (kind === 'temporal') return { ok: true, fail: 'not_temporal', target: t };
  if (kind === 'ack') return { ok: true, armed: true, met: false, keyup: 0, target: t };
  throw new Error(`unexpected page script ${kind}`);
}
/** The system-prompt check as the test world sets it: a value, a function, or 'hang' (never settles). */
function probeAnswer() {
  note('system probe'); state.probes++;
  const p = state.probe;
  if (p === 'hang') return new Promise(() => {});
  if (typeof p === 'function') return p();
  return Promise.resolve(p);
}
function fakeBridge() {
  const fake = Object.fromEntries(idx.__bridgeKeysForTests().map(k => [k, async () => { throw new Error(`B.${k} reached in sysdlg7 test`); }]));
  return Object.assign(fake, {
    systemDialogProbe: probeAnswer,
    pageDialog: async () => {
      note('dialog probe');
      const d = typeof state.dialog === 'function' ? state.dialog() : state.dialog;
      if (d instanceof Error) throw d;
      return d ?? { ok: true, known: true, open: false };
    },
    axMenuState: async () => { note('menu state'); return { ok: true, known: false }; },
    keepAwake: () => () => {},
    ensureScreenAwake: async () => ({ locked: false, displays: 1, woke: false }),
    axInput: async () => ({ ok: true, pid: 42, expectedWindow: 70, frontmost: true, windowMatches: true, nodeFound: true, hitWindow: 70,
      focusedWindow: 70, documentToken: 'doc1', focusedDocumentToken: 'doc1', menuOpen: false, menuState: 'closed', nativeMenuOpen: false,
      nativePopup: false, blocker: null }),
    pageScript: async (kind, vars = {}) => `fakePage(${JSON.stringify(kind)}, ${JSON.stringify(vars)})`,
    evalInPage: async (src, tab) => {
      const kinds = [...src.matchAll(/fakePage\("([\w-]+)"/g)].map(m => m[1]);
      note(`eval ${kinds.join('+')}`);
      return JSON.parse(vm.runInNewContext(src, { fakePage: (k, v) => JSON.stringify(page(k, v, tab)) }));
    },
    pageContentRect: async () => ({ ok: false }),
    chromeInfo: async tab => {
      note('chrome info');
      if (state.info instanceof Error) throw state.info;
      return target(tab == null ? 10 : Number(tab));
    },
    listTabs: async () => {
      note('list tabs');
      if (state.list instanceof Error) throw state.list;
      return { ok: true, frontmost: 'Google Chrome', chromePid: 42, windows: [{ id: 7, index: 1, minimized: false, mode: 'normal',
        tabs: [10, 11].map(id => ({ id, url: target(id).url, title: `t${id}`, active: id === 10 })) }] };
    },
    openInputSession: async () => {
      note('open session');
      let held = false;
      return {
        request: async req => {
          note(`session ${req.op}${req.name ? ' ' + req.name : ''}`);
          if (req.op === 'hold') { held = true; return { ok: true, epoch: 1, pointer: { x: 10, y: 20 }, heldAt: Date.now() }; }
          if (req.op === 'recordNativeScene') return { ok: true, epoch: 1, restoreToken: 'r'.repeat(64) };
          if (req.op === 'routed') return { ok: true, allToChrome: true, ms: 1 };
          if (req.op === 'veil') return { ok: true, held, takeover: { active: held } };
          if (req.op === 'type') return { ok: true, epoch: 1, typed: [...req.text].length, postedInput: req.text.length };
          if (req.op === 'key') return { ok: true, epoch: 1, postedInput: 1 };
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
    capturePageContent: async () => { note('capture'); throw new Error('capture reached in sysdlg7 test'); },
    cgevent: async args => {
      if (args[0] === 'displays') return { ok: true, displays: [{ id: 1, x: 0, y: 0, w: 1920, h: 1080, main: true }], locked: false, displaysAsleep: false };
      if (args[0] === 'mousepos') return { x: 10, y: 20 };
      if (args[0] === 'windowsat') return { windows: [{ id: 70, pid: 42, owner: 'Google Chrome', layer: 0, bounds: { x: 0, y: 0, w: 1200, h: 900 } }] };
      if (args[0] !== 'idle') throw new Error(`B.cgevent ${args[0]} reached in sysdlg7 test`);
      return { ok: true, idle: 100, keyIdle: 100, held: [], clickIdle: 100 };
    },
  });
}
const PRESENT = { systemDialog: true, owner: 'SecurityAgent' };
async function world(o = {}, { bridgeOverrides = {}, newEpisode = true } = {}) {
  for (const t = Date.now(); idx.__taskHoldForTests() && Date.now() - t < 3000;) await sleep(20);
  assert.equal(idx.__taskHoldForTests(), null, 'a job hold leaked from the previous case');
  idx.__resetPanelTaskForTests(); idx.__resetLedgerForTests(); idx.__resetNativeTargetsForTests(); idx.__resetShotsForTests(); idx.__resetTypedForTests?.();
  idx.__setCallBudgetForTests(100_000);
  idx.__setRetryForTests({ maxMs: 20_000, pauseMs: 50 });
  if (newEpisode) { const sd = idx.__systemDialogForTests?.(); if (sd) Object.assign(sd, { episode: false, noticed: false }); }
  S.writeSettings({ inputMode: 'auto', inputSpeed: 3 });
  state = { probe: PRESENT, probes: 0, ...o };
  log = [];
  NOTES = [];
  notify();
  idx.__setBridgeForTests({ ...fakeBridge(), ...bridgeOverrides });
  await rm(TAB_DIR, { recursive: true, force: true });
  await rm(LOCK, { recursive: true, force: true });
  await T.registerTab(10, target(10).url, { windowId: 7, agentName: 'sysdlg7-test' });
  await rm(ACTIVITY, { force: true });
}
class WatchdogTimeout extends Error {}
/** r2 A3: the built chromectl did not run to its end (timeout, spawn failure, signal, non-zero exit): no verdict. */
class InfraFailure extends Error { constructor(kind, message) { super(message); this.kind = kind; } }
let nativeSeq = 0;
/** The normal `chromectl sysdialog` command, its window-list read answered from a file (MYCHROME_SYSDIALOG_TEST_ROWS) instead of
 * the window server. Infrastructure is classified before any behavioural assertion can see the reply. */
function chromectlSysdialog(rows, { delayMs = NATIVE_DELAY_MS } = {}) {
  const file = path.join(tmp, `sysdialog-rows-${++nativeSeq}.json`);
  writeFileSync(file, JSON.stringify({ rows, ...(delayMs > 0 ? { delayMs } : {}) }));
  const r = cp.spawnSync(CHROMECTL_BIN, ['sysdialog'], { encoding: 'utf8', timeout: NATIVE_TIMEOUT_MS, killSignal: 'SIGKILL',
    stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, MYCHROME_SYSDIALOG_TEST_ROWS: file } });
  if (r.error?.code === 'ETIMEDOUT') throw new InfraFailure('TIMEOUT', `chromectl sysdialog did not finish within ${NATIVE_TIMEOUT_MS} ms`);
  if (r.error) throw new InfraFailure('SPAWN', `chromectl sysdialog could not start: ${r.error.code || r.error.message}`);
  if (r.signal) throw new InfraFailure('SIGNAL', `chromectl sysdialog ended by ${r.signal}`);
  if (r.status !== 0) throw new InfraFailure('INFRA', `chromectl sysdialog exit ${r.status}`);
  return JSON.parse(r.stdout);
}
const WATCHDOG_MS = Number(process.env.SYSDLG7_WATCHDOG_MS) > 0 ? Number(process.env.SYSDLG7_WATCHDOG_MS) : null;
async function within(promise, ms, label) {
  const limit = WATCHDOG_MS ?? ms, TIMED_OUT = Symbol('timed_out');
  let timer;
  const r = await Promise.race([promise, new Promise(res => { timer = setTimeout(res, limit, TIMED_OUT); })]);
  clearTimeout(timer);
  if (r === TIMED_OUT) throw new WatchdogTimeout(`${label}: still running after ${limit} ms (watchdog)`);
  return r;
}
/** Input requests and native writes: the hold, any key/click/typing, an activation. */
const INPUT = /^(session (hold|click|key|type|paste|wheel|move|nativeChrome)|native activate)/;
/** One production callTool: what the agent read, the structured receipt, the activity row, and what reached the fake bridge. */
async function run(name, args, limit = 20_000) {
  const mark = log.length, started = Date.now(), probesBefore = state.probes;
  const r = await within(idx.callTool({ params: { name, arguments: args } }, {}), limit, `${name}`);
  const rows = (await readFile(ACTIVITY, 'utf8').catch(() => '')).split('\n').filter(Boolean).map(l => JSON.parse(l));
  const calls = log.slice(mark);
  return { text: r.content.filter(c => c.type === 'text').map(c => c.text).join('\n'), isError: !!r.isError, raw: r,
    error: r.structuredContent?.error || null, ms: Date.now() - started, row: rows.at(-1) ?? null, rows, calls,
    evals: calls.filter(e => e.startsWith('eval ')).length, inputs: calls.filter(e => INPUT.test(e)), probes: state.probes - probesBefore };
}
const said = r => `${r.isError ? r.error?.code : 'ok'} (${r.ms} ms, ${r.text.length} chars); receipt ${JSON.stringify(r.error)}; row ${JSON.stringify(r.row &&
  Object.fromEntries(['code', 'stage', 'inputDelivery', 'systemDialogOwner', 'dialogProbePoint', 'axRetries', 'nativeReadPoint'].filter(k => k in r.row)
    .map(k => [k, r.row[k]])))}; ${r.evals} eval(s); input [${r.inputs}]; probes ${r.probes}`;
/** Nothing planted reaches a row, the structured receipt, the receipt text or a notification. */
function clean(r, label, { text = true } = {}) {
  const all = JSON.stringify(r.rows) + JSON.stringify(r.error) + (text ? r.text : '') + NOTES.join('\n');
  for (const s of Object.values(SECRET)) assert.equal(all.includes(s), false, `${label}: "${s}" leaked`);
}
/** The mapped refusal, as the contract states it. */
function systemDialog(r, label, { stage = null } = {}) {
  assert.equal(r.isError, true, `${label}: ${r.text}`);
  assert.equal(r.error?.code, 'system_dialog', `${label}: ${said(r)}\n${r.text}`);
  assert.equal(r.error?.inputDelivery, 'not_sent', `${label}: receipt ${JSON.stringify(r.error)}`);
  assert.ok(r.text.includes(RECEIPT_ZH), `${label}: the zh sentence is missing: ${r.text}`);
  assert.ok(r.text.includes(AGENT_LINE), `${label}: the agent line is missing: ${r.text}`);
  assert.equal(r.text.includes(GENERIC), false, `${label}: the generic text is still there: ${r.text}`);
  assert.ok(r.text.length <= 600, `${label}: receipt ${r.text.length} chars (> 600)`);
  assert.deepEqual(r.inputs, [], `${label}: input reached the helper: ${r.inputs}`);
  assert.equal(r.probes, 1, `${label}: the system-prompt check ran ${r.probes} times`);
  assert.equal(r.row?.code, 'system_dialog', `${label}: row ${JSON.stringify(r.row)}`);
  assert.equal(r.row?.systemDialogOwner, 'SecurityAgent', `${label}: row ${JSON.stringify(r.row)}`);
  assert.equal(r.row?.inputDelivery, 'not_sent', `${label}: row ${JSON.stringify(r.row)}`);
  if (stage) assert.equal(r.row?.stage, stage, `${label}: row ${JSON.stringify(r.row)}`);
}
/** Exactly the same refusal as `base` (the same call with no system-prompt check at all). */
function unchanged(r, base, label) {
  assert.equal(r.error?.code, base.error?.code, `${label}: ${said(r)} vs ${said(base)}`);
  assert.equal(r.text, base.text, `${label}: the receipt changed`);
  assert.deepEqual(r.error, base.error, `${label}: the structured receipt changed`);
  const facts = row => row && Object.fromEntries(Object.entries(row).filter(([k]) => !['t', 'ms', 'pid', 'queueMs', 'idleWaitMs'].includes(k)));
  assert.deepEqual(facts(r.row), facts(base.row), `${label}: the row changed`);
  assert.equal('systemDialogOwner' in (r.row || {}), false, `${label}: row ${JSON.stringify(r.row)}`);
  assert.equal(r.evals, base.evals, `${label}: evals ${r.evals} vs ${base.evals}`);
  assert.deepEqual(r.inputs, base.inputs, `${label}: input ${r.inputs} vs ${base.inputs}`);
}
/** The same call with no check in the bridge at all: the original refusal, for comparison. */
async function baseline(o, name, args) {
  await world(o, { bridgeOverrides: { systemDialogProbe: undefined } });
  return run(name, args);
}

const cases = [];
const add = (kind, name, label, fn) => cases.push({ kind, name, label, fn });
const evidence = [];

/* ------------------------------------------------------------ 2. the mapping on the production path */

add('new', 'sd-reads', 'SecurityAgent present: read_page and screenshot refused with the field\'s dialog_probe_unknown (real bridge parse of native_attribute_read) become system_dialog: not_sent, the contract\'s words, one check, 0 page evals, row systemDialogOwner; screenshot\'s native_read_unknown (chromeInfo) too', async () => {
  for (const [tool, args] of [['read_page', { tab: 10 }], ['screenshot', { tab: 10 }]]) {
    await world({ dialog: await FIELD() });
    const r = await run(tool, args);
    evidence.push(`sd-reads (${tool}, dialog_probe_unknown): ${said(r)}`);
    systemDialog(r, tool, { stage: 'dialog_inspect' });
    assert.equal(r.evals, 0, `${tool}: a page eval after the unknown probe`);
    clean(r, tool);
  }
  await world({ info: await READ_UNKNOWN() });
  const s = await run('screenshot', { tab: 10 });
  evidence.push(`sd-reads (screenshot, native_read_unknown): ${said(s)}`);
  systemDialog(s, 'screenshot native_read_unknown', { stage: 'native_read' });
  assert.equal(s.evals, 0);
  clean(s, 'screenshot native_read_unknown');
  evidence.push(`sd-reads receipt: ${JSON.stringify(s.text.split('\n').slice(0, 2).join(' / '))}`);
});

add('new', 'sd-inputs', 'SecurityAgent present: click, type_text, press_key and close_tab refused before any input with dialog_probe_unknown become system_dialog with zero input sent and zero page evals', async () => {
  for (const [tool, args] of [['click', { tab: 10, marker: 1 }], ['type_text', { tab: 10, text: 'hello' }],
    ['press_key', { tab: 10, key: 'enter' }], ['close_tab', { tab: 10 }]]) {
    await world({ dialog: await FIELD() });
    const r = await run(tool, args);
    evidence.push(`sd-inputs (${tool}): ${said(r)}`);
    systemDialog(r, tool, { stage: 'dialog_inspect' });
    assert.equal(r.evals, 0, `${tool}: a page eval after the unknown probe`);
    clean(r, tool);
  }
});

add('new', 'sd-any-stage', 'any stage or point of dialog_probe_unknown (dialog_binding with rescans, native_read_deadline, dialog_identity, the three bridge-made points), read_page\'s bare one, and native_read_unknown on an input tool (claimed not_sent, or only the guard\'s empty ledger, which the receipt states as not_sent) become system_dialog, keeping the stage and the original\'s side-effect facts', async () => {
  const replies = [
    [{ ok: false, error: 'dialog_probe_unknown', stage: 'dialog_binding', inputDelivery: 'not_sent', axRetries: 1, axError: -25202 }, 'dialog_binding'],
    [{ ok: false, error: 'dialog_probe_unknown', stage: 'native_read_deadline', inputDelivery: 'not_sent' }, 'native_read_deadline'],
    [{ ok: false, error: 'dialog_probe_unknown', stage: 'dialog_identity', inputDelivery: 'not_sent' }, 'dialog_identity'],
    [{ transport: true }, 'dialog_inspect'], [{ ok: true, known: false, open: false }, 'dialog_inspect'],
    [NATIVE('native_children_read'), 'dialog_inspect']];
  for (const [reply, stage] of replies) {
    await world({ dialog: await bridgeError('pageDialog', reply) });
    const r = await run('read_page', { tab: 10 });
    systemDialog(r, `${reply.stage || reply.transport && 'transport' || 'reply'}`, { stage });
  }
  // A read-only tool's bare error (no delivery claim at all): a read never sends input.
  await world({ dialog: Object.assign(new bridge.BridgeError('dialog_probe_unknown', SECRET.dialog), { stage: 'dialog_inspect' }) });
  systemDialog(await run('read_page', { tab: 10 }), 'read_page bare', { stage: 'dialog_inspect' });
  evidence.push(`sd-any-stage: ${replies.length + 1} dialog_probe_unknown variants → system_dialog`);
  // native_read_unknown inside an input call: claimed not_sent (as the native session's own failures do), or with only the
  // guard's empty ledger (the original receipt already says not_sent).
  for (const [label, info] of [['claimed', Object.assign(await READ_UNKNOWN(), { inputDelivery: 'not_sent' })], ['ledger', await READ_UNKNOWN()]]) {
    await world({ info });
    const base = await baseline({ info }, 'click', { tab: 10, marker: 1 });
    assert.equal(base.error?.inputDelivery, 'not_sent', `${label}: the original receipt ${JSON.stringify(base.error)}`);
    await world({ info });
    const c = await run('click', { tab: 10, marker: 1 });
    evidence.push(`sd-any-stage (click, native_read_unknown ${label}): ${said(c)}`);
    systemDialog(c, `click native_read_unknown ${label}`, { stage: 'native_read' });
  }
  // The original's other facts stay: a native write it already executed (an activation) is still on the receipt.
  const wrote = Object.assign(await FIELD(), { stages: [{ stage: 'activate_raise', entered: true, delivery: 'sent' }] });
  const before = await baseline({ dialog: wrote }, 'read_page', { tab: 10 });
  assert.deepEqual([before.error?.lastWriteStage, before.error?.lastWriteDelivery], ['activate_raise', 'sent'], JSON.stringify(before.error));
  await world({ dialog: wrote });
  const w = await run('read_page', { tab: 10 });
  systemDialog(w, 'with an executed write', { stage: 'dialog_inspect' });
  assert.deepEqual([w.error?.lastWriteStage, w.error?.lastWriteDelivery], ['activate_raise', 'sent'], `the executed write was lost: ${JSON.stringify(w.error)}`);
  assert.equal(w.row?.lastWriteStage, 'activate_raise', `row ${JSON.stringify(w.row)}`);
});

add('new', 'sd-notice-episode', 'one user notification per episode: the contract\'s fixed zh words (≤ 120; en ≤ 240), never the owner or dialog text; three refusals → one; a successful list_tabs (no Accessibility path) does not end the episode; a native dialog probe that answered (a successful read_page) ends it; a check that sees no prompt ends it; a notice that could not be dispatched (notifications off) is not counted', async () => {
  await world({ dialog: await FIELD() });
  for (const [tool, args] of [['read_page', { tab: 10 }], ['click', { tab: 10, marker: 1 }], ['screenshot', { tab: 10 }]]) {
    const r = await run(tool, args);
    assert.equal(r.error?.code, 'system_dialog', `${tool}: ${said(r)}`);
  }
  assert.deepEqual(NOTES, [NOTICE_ZH], `three refusals in one episode: ${JSON.stringify(NOTES)}`);
  // r2 A2: a call that does not touch the Accessibility API is no evidence the prompt is gone.
  const ok = await run('list_tabs', {});
  assert.equal(ok.isError, false, ok.text);
  assert.equal((await run('read_page', { tab: 10 })).error?.code, 'system_dialog');
  assert.deepEqual(NOTES, [NOTICE_ZH], `refusal → list_tabs ok → refusal: ${JSON.stringify(NOTES)}`);
  // A native dialog probe that answered (AX reads Chrome's windows again): a successful read_page ends the episode.
  state.dialog = undefined;
  const read = await run('read_page', { tab: 10 });
  assert.equal(read.isError, false, read.text);
  state.dialog = await FIELD();
  NOTES = [];
  assert.equal((await run('read_page', { tab: 10 })).error?.code, 'system_dialog');
  assert.deepEqual(NOTES, [NOTICE_ZH], `after an answered dialog probe: ${JSON.stringify(NOTES)}`);
  // A check that sees no prompt ends it (the refusal stays the original), then a prompt again notifies once more.
  NOTES = [];
  state.probe = { systemDialog: false };
  const gone = await run('read_page', { tab: 10 });
  assert.equal(gone.error?.code, 'dialog_probe_unknown', said(gone));
  state.probe = PRESENT;
  assert.equal((await run('read_page', { tab: 10 })).error?.code, 'system_dialog');
  assert.deepEqual(NOTES, [NOTICE_ZH], `after a check saw no prompt: ${JSON.stringify(NOTES)}`);
  evidence.push('sd-notice-episode: 3 refusals → 1 notice; + list_tabs ok + refusal → still 1; answered probe → +1; check saw none → +1');
  // Notifications off for the first refusal of an episode: nothing dispatched, so the next one in it still notifies.
  await world({ dialog: await FIELD() });
  notify({ enabled: false });
  assert.equal((await run('read_page', { tab: 10 })).error?.code, 'system_dialog');
  assert.deepEqual(NOTES, [], 'dispatched while notifications are off');
  notify();
  assert.equal((await run('read_page', { tab: 10 })).error?.code, 'system_dialog');
  assert.deepEqual(NOTES, [NOTICE_ZH], `the undispatched notice was counted: ${JSON.stringify(NOTES)}`);
  // The words: zh exactly the contract's; en within its budget; neither names the owner or any dialog text.
  const en = idx.refusalNoticeText({ reason: 'system_dialog', front: SECRET.title, delivery: 'not_sent' }, true);
  const zh = idx.refusalNoticeText({ reason: 'system_dialog', front: SECRET.title, delivery: 'not_sent' }, false);
  assert.equal(zh, NOTICE_ZH);
  assert.ok([...zh].length <= 120 && en.length <= 240 && /system dialog/i.test(en), `notice lengths ${[...zh].length} / ${en.length}: ${en}`);
  for (const w of [...OWNERS, SECRET.title]) assert.equal(zh.includes(w) || en.includes(w), false, `the notice names ${w}`);
  evidence.push(`sd-notice-episode: zh ${[...zh].length} chars, en ${en.length} chars: ${JSON.stringify(en)}`);
});

add('new', 'sd-stuck-exempt', 'r2 B2: system_dialog refusals never add the 「AI 好像卡住了」 stuck note (told already, like site_blocked): four in a row → only the one system-dialog notice and no stuck count; the same four refusals unmapped (no prompt seen) still give the stuck note', async () => {
  await world({ dialog: await FIELD(), probe: { systemDialog: false } });
  // BREAKER1: the control repeats one failing read on purpose (noteOutcome's count, not the repeat breaker's).
  for (let i = 0; i < 4; i++) { idx.__repeatBreakerForTests().clear(); assert.equal((await run('read_page', { tab: 10 })).error?.code, 'dialog_probe_unknown'); }
  const control = NOTES.filter(n => n.startsWith('AI 好像卡住了'));
  assert.equal(control.length, 1, `control: the stuck note did not come for 4 unmapped refusals: ${JSON.stringify(NOTES)}`);
  await world({ dialog: await FIELD() });
  for (let i = 0; i < 4; i++) assert.equal((await run('read_page', { tab: 10 })).error?.code, 'system_dialog');
  assert.deepEqual(NOTES, [NOTICE_ZH], `notes for 4 system_dialog refusals: ${JSON.stringify(NOTES)}`);
  assert.equal(idx.__stuckForTests().n, 0, `stuck count ${idx.__stuckForTests().n}`);
  evidence.push(`sd-stuck-exempt: 4 unmapped refusals → stuck note ${control.length}; 4 system_dialog refusals → notes ${JSON.stringify(NOTES.map(n => n.slice(0, 12)))}, stuck count 0`);
});

add('new', 'sd-diagnostics-kept', 'r2 A1: a mapped refusal keeps every finite diagnostic the original carried, on the structured receipt and on the row, with the same values (dialogProbePoint, axRetries, axError, the CLI catch\'s native read pair and exceptionName, native_read_unknown\'s read pair, an executed write), and the row names the original code (systemDialogFrom)', async () => {
  const DIAG = ['dialogProbePoint', 'axRetries', 'axError', 'nativeReadPoint', 'nativeReadReason', 'exceptionName', 'lastWriteStage', 'lastWriteDelivery'];
  const pick = o => Object.fromEntries(DIAG.filter(k => o && k in o).map(k => [k, o[k]]));
  const variants = [
    ['field', { dialog: await FIELD() }, 'read_page'],
    ['binding', { dialog: await bridgeError('pageDialog', { ok: false, error: 'dialog_probe_unknown', stage: 'dialog_binding', inputDelivery: 'not_sent', axRetries: 1, axError: -25202 }) }, 'read_page'],
    ['cli-catch', { dialog: await bridgeError('pageDialog', NATIVE('cli_inspect_catch', { nativeReadPoint: 'windows', nativeReadReason: 'objc_exception', exceptionName: 'NSUnknownKeyException' })) }, 'click'],
    ['native-read', { info: await READ_UNKNOWN() }, 'screenshot'],
    ['executed-write', { dialog: Object.assign(await FIELD(), { stages: [{ stage: 'activate_raise', entered: true, delivery: 'sent' }] }) }, 'read_page'],
  ];
  for (const [label, o, tool] of variants) {
    const args = tool === 'click' ? { tab: 10, marker: 1 } : { tab: 10 };
    const base = await baseline(o, tool, args);
    const before = { receipt: pick(base.error), row: pick(base.row) };
    assert.ok(Object.keys(before.receipt).length + Object.keys(before.row).length > 0, `${label}: the original carries no diagnostic`);
    await world(o);
    const r = await run(tool, args);
    assert.equal(r.error?.code, 'system_dialog', `${label}: ${said(r)}`);
    assert.deepEqual({ receipt: pick(r.error), row: pick(r.row) }, before, `${label}: diagnostics changed`);
    assert.equal(r.row?.systemDialogFrom, base.error.code, `${label}: row ${JSON.stringify(r.row)}`);
    evidence.push(`sd-diagnostics-kept (${label}): ${JSON.stringify(before)} kept; row systemDialogFrom ${r.row?.systemDialogFrom}`);
  }
});

add('new', 'sd-settings-field', 'settings.activityRecord keeps systemDialogOwner only on a system_dialog row and only from the allowlist', async () => {
  const rec = o => S.activityRecord({ tool: 'read_page', ok: false, code: 'system_dialog', ...o });
  for (const owner of OWNERS) assert.equal(rec({ systemDialogOwner: owner }).systemDialogOwner, owner, owner);
  for (const bad of [SECRET.owner, 'securityagent', 'SecurityAgent ', '', null, 3, ['SecurityAgent'], { owner: 'SecurityAgent' }]) {
    assert.equal('systemDialogOwner' in rec({ systemDialogOwner: bad }), false, JSON.stringify(bad));
  }
  assert.equal('systemDialogOwner' in rec({ code: 'dialog_probe_unknown', systemDialogOwner: 'SecurityAgent' }), false, 'kept on another code');
  // r2: the replaced code, finite, on system_dialog rows only.
  for (const from of ['dialog_probe_unknown', 'native_read_unknown']) assert.equal(rec({ systemDialogFrom: from }).systemDialogFrom, from, from);
  for (const bad of ['page_dialog', 'native_read_timeout', SECRET.dialog, '', null, 1]) assert.equal('systemDialogFrom' in rec({ systemDialogFrom: bad }), false, JSON.stringify(bad));
  assert.equal('systemDialogFrom' in rec({ code: 'dialog_probe_unknown', systemDialogFrom: 'dialog_probe_unknown' }), false, 'kept on another code');
});

add('new', 'sd-bridge-wrapper', 'bridge.systemDialogProbe: `chromectl sysdialog` (argv exactly that, 300 ms, SIGKILL) on the repository helper; only the two exact finite replies count; anything else — a planted owner, extra or missing keys, ok:false, malformed output, a failure, a reply after the bound — is unknown, and it never throws', async () => {
  REAL_READS.length = 0;
  assert.deepEqual(await bridge.systemDialogProbe(), PRESENT, 'the default wiring');
  assert.deepEqual(REAL_READS, [{ file: path.join(ROOT, 'bin', 'chromectl'), args: ['sysdialog'], timeout: 300, killSignal: 'SIGKILL' }]);
  REAL_READS.length = 0;
  const reply = out => bridge.systemDialogProbe({ exec: async (file, argv) => { assert.deepEqual(argv, ['sysdialog']); return { stdout: out, stderr: '' }; } });
  assert.deepEqual(await reply('{"ok":true,"systemDialog":false}\n'), { systemDialog: false });
  for (const owner of OWNERS) assert.deepEqual(await reply(JSON.stringify({ ok: true, systemDialog: true, owner })), { systemDialog: true, owner });
  const UNKNOWN = { systemDialog: 'unknown' };
  for (const out of [JSON.stringify({ ok: true, systemDialog: true, owner: SECRET.owner }), JSON.stringify({ ok: true, systemDialog: true }),
    JSON.stringify({ ok: true, systemDialog: false, owner: 'SecurityAgent' }), JSON.stringify({ ok: true, systemDialog: true, owner: 'SecurityAgent', title: SECRET.title }),
    JSON.stringify({ ok: false, error: 'system_dialog_unknown', reason: 'row_shape' }), JSON.stringify({ ok: true, systemDialog: 'yes' }),
    JSON.stringify([true]), 'null', 'not json', '']) {
    const got = await reply(out);
    assert.deepEqual(got, UNKNOWN, `${out} → ${JSON.stringify(got)}`);
    assert.equal(JSON.stringify(got).includes(SECRET.owner) || JSON.stringify(got).includes(SECRET.title), false);
  }
  assert.deepEqual(await bridge.systemDialogProbe({ exec: async () => { throw Object.assign(new Error('spawn ENOENT'), { code: 'ENOENT' }); } }), UNKNOWN);
  // A reply after the bound is unknown (first: an unbounded wrapper fails here, before the hung child below).
  assert.deepEqual(await bridge.systemDialogProbe({ exec: () => sleep(400).then(() => ({ stdout: INTERCEPT_REPLY, stderr: '' })), timeoutMs: 120 }), UNKNOWN);
  const t0 = Date.now();
  assert.deepEqual(await bridge.systemDialogProbe({ exec: () => new Promise(() => {}), timeoutMs: 120 }), UNKNOWN);
  const late = Date.now() - t0;
  assert.ok(late >= 100 && late < 1000, `a hung child returned after ${late} ms`);
  assert.deepEqual(bridge.SYSTEM_DIALOG_OWNERS, OWNERS);
  evidence.push(`sd-bridge-wrapper: default argv ${JSON.stringify(['sysdialog'])}, 300 ms, SIGKILL; 10 malformed replies unknown; hung child unknown after ${late} ms`);
});

add('new', 'sd-native-decision', 'the normal `chromectl sysdialog` command (r2 A4: its window-list read answered from a file, only for the production arguments; nothing read from the screen): an allowlisted owner on screen above layer 0 → true; another owner, a planted near-name, layer 0, off screen → false; a malformed row of an allowlisted owner, no list, too many rows, a read that took past the deadline → unknown; the reply has only finite keys and never a title or planted name', async () => {
  const W = (owner, layer, onScreen, extra = {}) => ({ kCGWindowOwnerName: owner, kCGWindowLayer: layer, kCGWindowIsOnscreen: onScreen,
    kCGWindowName: SECRET.title, kCGWindowOwnerPID: 123, kCGWindowNumber: 456, ...extra });
  // Run gate (not a pass criterion): a chromectl without the injectable subcommand would read the real screen, and the base's
  // sends an unknown command to its tab branch (Apple Events to Chrome). Such a binary is never started here.
  let binary;
  try { binary = readFileSync(CHROMECTL_BIN); } catch (e) { throw new InfraFailure('SPAWN', `cannot read ${CHROMECTL_BIN}: ${e.code}`); }
  assert.ok(binary.includes(Buffer.from('MYCHROME_SYSDIALOG_TEST_ROWS')), `${CHROMECTL_BIN} has no injectable sysdialog subcommand: not run`);
  const T_ = owner => ({ ok: true, systemDialog: true, owner }), F = { ok: true, systemDialog: false };
  const U = reason => ({ ok: false, error: 'system_dialog_unknown', reason });
  const table = [
    [[W('Finder', 0, true), W('SecurityAgent', 1000, true)], T_('SecurityAgent')],
    [[W('coreautha', 25, true)], T_('coreautha')],
    [[W('universalAccessAuthWarn', 8, true)], T_('universalAccessAuthWarn')],
    [[W('Finder', 0, true), W('Google Chrome', 0, true), W('Window Server', 25, true)], F],
    [[W('SecurityAgent ', 1000, true), W('securityagent', 1000, true), W(SECRET.owner, 1000, true), W('SecurityAgentX', 1000, true)], F],
    [[W('SecurityAgent', 0, true)], F],
    [[W('SecurityAgent', 1000, false)], F],
    [[], F],
    [[W('SecurityAgent', '1000', true)], U('row_shape')],
    [[W('SecurityAgent', 1000, 1)], U('row_shape')],
    [[W('SecurityAgent', 1000.5, true)], U('row_shape')],
    [[W('coreautha', 1000, true, { kCGWindowIsOnscreen: undefined })], U('row_shape')],
    [null, U('window_list_unavailable')],
    [Array.from({ length: 4097 }, () => W('Finder', 0, true)), U('too_many_windows')],
  ];
  for (const [rows, want] of table) {
    const got = chromectlSysdialog(rows);
    assert.deepEqual(got, want, `${JSON.stringify(rows)?.slice(0, 160)} → ${JSON.stringify(got)}`);
    const out = JSON.stringify(got);
    assert.equal(out.includes(SECRET.title) || out.includes(SECRET.owner), false, `the reply carries a title or planted name: ${out}`);
  }
  // The deadline is measured by the command around its own read: a window list that answers after 300 ms is unknown.
  assert.deepEqual(chromectlSysdialog([W('SecurityAgent', 1000, true)], { delayMs: 300 }), U('deadline'), 'a read past the 250 ms deadline');
  evidence.push(`sd-native-decision: ${table.length + 1} window lists decided by the normal command of ${path.relative(ROOT, CHROMECTL_BIN) || CHROMECTL_BIN}`);
});

/* ------------------------------------------------------------ guards: unchanged unless a check names an allowlisted owner */

add('guard', 'sd-absent', 'no prompt on screen (the check answers false): the original dialog_probe_unknown / native_read_unknown refusal unchanged — code, text, structured receipt, row (DIAG1\'s facts kept), evals, input; the check ran once', async () => {
  for (const [o, tool, args] of [[{ dialog: await FIELD() }, 'read_page', { tab: 10 }], [{ dialog: await FIELD() }, 'click', { tab: 10, marker: 1 }],
    [{ info: await READ_UNKNOWN() }, 'screenshot', { tab: 10 }]]) {
    const base = await baseline(o, tool, args);
    assert.ok(['dialog_probe_unknown', 'native_read_unknown'].includes(base.error?.code), said(base));
    await world({ ...o, probe: { systemDialog: false } });
    const r = await run(tool, args);
    unchanged(r, base, `${tool} absent`);
    assert.equal(r.probes, 1, `${tool}: the check ran ${r.probes} times`);
    if (tool === 'read_page') assert.equal(r.row?.dialogProbePoint, 'native_attribute_read', `DIAG1 facts lost: ${JSON.stringify(r.row)}`);
    evidence.push(`sd-absent (${tool}): ${said(r)}`);
  }
});

add('guard', 'sd-check-fails', 'the check throws, never settles (bounded by 300 ms), or answers garbage (unknown, no owner, a planted owner, not an object): the original refusal unchanged, the planted owner never echoed', async () => {
  const o = { dialog: await FIELD() };
  const base = await baseline(o, 'read_page', { tab: 10 });
  const answers = [['throws', () => Promise.reject(new Error(SECRET.dialog))], ['sync-throw', () => { throw new Error(SECRET.dialog); }],
    ['unknown', { systemDialog: 'unknown' }], ['no-owner', { systemDialog: true }], ['planted', { systemDialog: true, owner: SECRET.owner }],
    ['near-name', { systemDialog: true, owner: 'SecurityAgent ' }], ['owner-object', { systemDialog: true, owner: { toString: () => 'SecurityAgent' } }],
    ['truthy', { systemDialog: 1, owner: 'SecurityAgent' }], ['null', null], ['string', 'SecurityAgent']];
  for (const [label, probe] of answers) {
    await world({ ...o, probe });
    const r = await run('read_page', { tab: 10 });
    unchanged(r, base, label);
    assert.equal(r.probes, 1, `${label}: the check ran ${r.probes} times`);
    clean(r, label, { text: false });
    assert.equal(r.text.includes(SECRET.owner), false, `${label}: the planted owner reached the receipt`);
  }
  // A check that answers "present" only after the bound counts as no answer (first: an unbounded wait fails here).
  await world({ ...o, probe: () => sleep(1500).then(() => PRESENT) });
  const slow = await run('read_page', { tab: 10 });
  unchanged(slow, base, 'slow');
  assert.ok(slow.ms - base.ms < 1200, `a slow check was waited for: ${slow.ms} ms`);
  await world({ ...o, probe: 'hang' });
  const hung = await run('read_page', { tab: 10 });
  unchanged(hung, base, 'hang');
  const extra = hung.ms - base.ms;
  assert.ok(extra >= 250 && extra < 1500, `a check that never settles cost ${extra} ms (bound 300 ms)`);
  evidence.push(`sd-check-fails: ${answers.length} bad answers unchanged; a 1.5 s check cost +${slow.ms - base.ms} ms, a hung one +${extra} ms (base ${base.ms} ms)`);
});

add('guard', 'sd-unproven-delivery', 'an error whose delivery is not proven not_sent is never mapped and the check never runs: an input tool\'s bare dialog_probe_unknown (no claim, no ledger), a dialog_probe_unknown claiming unknown or sent delivery, a non-BridgeError carrying the code', async () => {
  const variants = [
    [{ dialog: Object.assign(new bridge.BridgeError('dialog_probe_unknown', 'bare'), { stage: 'dialog_inspect' }) }, 'click', { tab: 10, marker: 1 }, 'no claim'],
    [{ dialog: Object.assign(await FIELD(), { inputDelivery: 'unknown' }) }, 'click', { tab: 10, marker: 1 }, 'unknown (input)'],
    [{ dialog: Object.assign(await FIELD(), { inputDelivery: 'unknown' }) }, 'read_page', { tab: 10 }, 'unknown'],
    [{ dialog: Object.assign(await FIELD(), { inputDelivery: 'sent' }) }, 'click', { tab: 10, marker: 1 }, 'sent'],
    // Inside the action (the guard's empty ledger) but claiming unknown: the claim wins, as in the receipt.
    [{ info: Object.assign(await READ_UNKNOWN(), { inputDelivery: 'unknown' }) }, 'click', { tab: 10, marker: 1 }, 'unknown + ledger'],
    [{ info: Object.assign(new Error('plain'), { code: 'native_read_unknown', stage: 'native_read', inputDelivery: 'not_sent' }) }, 'screenshot', { tab: 10 }, 'plain Error'],
  ];
  for (const [o, tool, args, label] of variants) {
    const base = await baseline(o, tool, args);
    await world(o);
    const r = await run(tool, args);
    unchanged(r, base, label);
    assert.equal(r.probes, 0, `${label}: the check ran`);
    evidence.push(`sd-unproven-delivery (${label}, ${tool}): ${said(r)}`);
  }
});

add('guard', 'sd-list-tabs', 'list_tabs needs no AX and keeps its behaviour with a prompt on screen: it succeeds unchanged, and its own native_read_unknown keeps its code; the check never runs for it', async () => {
  await world({});
  const ok = await run('list_tabs', {});
  assert.equal(ok.isError, false, ok.text);
  assert.equal(ok.probes, 0);
  const o = { list: Object.assign(await bridgeError('chromeInfo', { ok: false, error: 'native_read_unknown', stage: 'native_read' }), { inputDelivery: 'not_sent' }) };
  const base = await baseline(o, 'list_tabs', {});
  await world(o);
  const r = await run('list_tabs', {});
  evidence.push(`sd-list-tabs: ok ${ok.text.length} chars, probes 0; failing: ${said(r)}`);
  assert.ok(r.isError, r.text);
  unchanged(r, base, 'list_tabs failing');
  assert.equal(r.probes, 0, 'the check ran for list_tabs');
});

add('guard', 'sd-test-world', 'a test world (any bridge entry replaced) with the real check left in place never reaches the real window list: the original refusal, no `chromectl sysdialog` call', async () => {
  const o = { dialog: await FIELD() };
  const base = await baseline(o, 'read_page', { tab: 10 });
  await world(o, { bridgeOverrides: { systemDialogProbe: bridge.systemDialogProbe } });
  REAL_READS.length = 0;
  const r = await run('read_page', { tab: 10 });
  assert.deepEqual(REAL_READS, [], `the real window-list read was reached: ${JSON.stringify(REAL_READS)}`);
  unchanged(r, base, 'test world');
  evidence.push(`sd-test-world: ${said(r)}; real reads ${REAL_READS.length}`);
});

add('guard', 'sd-allowlists-agree', 'one allowlist: chromectl.swift SystemDialogProbe.owners = bridge.js SYSTEM_DIALOG_OWNERS = settings.js SYSTEM_DIALOG_OWNERS = the contract\'s three', async () => {
  const swift = readFileSync(path.join(ROOT, 'src', 'chromectl.swift'), 'utf8');
  const m = /enum SystemDialogProbe \{[\s\S]*?static let owners = \[([^\]]*)\]/.exec(swift);
  assert.ok(m, 'SystemDialogProbe.owners not found');
  assert.deepEqual([...m[1].matchAll(/"([^"]+)"/g)].map(x => x[1]), OWNERS);
  assert.deepEqual(bridge.SYSTEM_DIALOG_OWNERS, OWNERS);
  assert.deepEqual(S.SYSTEM_DIALOG_OWNERS, OWNERS);
});

add('guard', 'sd-privacy', 'no planted text (the dialog\'s words from the native reply, a title, a URL path, a planted owner, extra fields of the check\'s answer) in any receipt, row, structured receipt or notification of the mapped paths', async () => {
  const runs = [];
  await world({ dialog: await FIELD(), probe: { systemDialog: true, owner: 'SecurityAgent', title: SECRET.title, text: SECRET.dialog } });
  runs.push(await run('read_page', { tab: 10 }));
  runs.push(await run('click', { tab: 10, marker: 1 }));
  await world({ info: await READ_UNKNOWN() });
  runs.push(await run('screenshot', { tab: 10 }));
  for (const [i, r] of runs.entries()) { assert.equal(r.error?.code, 'system_dialog', `run ${i}: ${said(r)}`); clean(r, `run ${i}`); }
  const keys = [...new Set(runs.flatMap(r => r.rows.flatMap(row => Object.keys(row))))].sort();
  evidence.push(`sd-privacy: ${runs.length} calls, ${runs.reduce((n, r) => n + r.rows.length, 0)} rows; row keys ${keys.join(',')}`);
});

/* ------------------------------------------------------------ run */

let passed = 0, failed = 0, timedOut = 0, infra = null;
every: for (const kind of ['new', 'guard']) {
  for (const c of cases.filter(x => x.kind === kind && (!ONLY || ONLY.includes(x.name)))) {
    try { await c.fn(); passed++; console.log(`  ok    [${kind}] ${c.name}: ${c.label}`); }
    catch (e) {
      if (e instanceof WatchdogTimeout || e instanceof InfraFailure) {
        const line = e instanceof WatchdogTimeout ? 'TIMEOUT' : e.kind;
        if (line === 'TIMEOUT') timedOut++; else infra = line;
        console.log(`${line}  [${kind}] ${c.name}: ${c.label}\n  ${e.message}; no verdict, no further case run`);
        break every;
      }
      failed++; console.log(`FAIL  [${kind}] ${c.name}: ${c.label}\n${e.stack}`);
    }
  }
}
assert.ok(passed + failed + timedOut > 0 || infra, `no case named ${ONLY}`);
idx.__resetPanelTaskForTests();
for (const line of evidence) console.log(`  evidence  ${line}`);
console.log(`  evidence  real window-list reads reached outside sd-bridge-wrapper: ${REAL_READS.length}`);
console.log(`\nsysdlg7 tests: ${passed} passed, ${failed} failed${timedOut ? `, ${timedOut} timeout (exit 124)` : ''}${infra ? `, infrastructure ${infra} (exit 125)` : ''}.`);
await rm(tmp, { recursive: true, force: true }).catch(() => {});
process.exit(timedOut ? 124 : infra ? 125 : failed ? 1 : 0);
