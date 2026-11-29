#!/usr/bin/env node
/* DIAG1 (problems-20261101, contracts-batch6.md): finite diagnostics for the two unattributed field failures, and D's
 * pre-send delivery.
 *   1. dialog_probe_unknown: the probe's finite failure site (dialogProbePoint), its AX rescans (axRetries 0-4) and last
 *      AXError code (axError) reach the activity row; where chromectl's dialog catch (cli_inspect_catch) merged the
 *      closed point/reason of the native read that failed, that pair reaches the row too. The receipt is unchanged
 *      (it already carries dialogProbePoint). Unknown still refuses: never "no dialog".
 *   2. type_text input_unconfirmed: a finite typeFailReason (binding_changed | selection_changed | text_mismatch |
 *      readback_unavailable | routing_unconfirmed) on the receipt and the row; never the typed text.
 *   3. D's pre-send page_dialog refusals say inputDelivery not_sent (own / another agent's / the user's / unknown-owner
 *      dialog); a dialog seen after delivered input keeps the guard's unknown.
 * Production callTool with a fake bridge (as test/small5.test.mjs); the dialog probe's failures are made by the real
 * bridge.js pageDialog/runDriver from a synthetic chromectl reply (as test/dialog-bridge.test.mjs); the rich-editor case
 * runs the real src/page/after.js in jsdom. Nothing reaches Chrome, the input helper or the screen. Kinds: new (each FAILs
 * with src/ at 5a30ace), guard (a limit of the new code), kept (existing behaviour pinned). DIAG1_CASE=<name>[,…] runs
 * those cases; DIAG1_WATCHDOG_MS shortens every watchdog (a watchdog prints TIMEOUT, never FAIL, and exits 124). */
import './isolate-settings.mjs';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { JSDOM } from 'jsdom';

const tmp = await mkdtemp(path.join(os.tmpdir(), 'cb-diag1-'));
for (const k of Object.keys(process.env)) if (/^(CLAUDE_CODE_|KITTY_)/.test(k) || k === 'CLAUDECODE') delete process.env[k];
Object.assign(process.env, {
  HOME: path.join(tmp, 'home'), TMPDIR: tmp,
  CHROME_BRIDGE_TAB_DIR: path.join(tmp, 'tabs'), CHROME_BRIDGE_LOCK: path.join(tmp, 'lock', 'input.lock'),
  CHROME_BRIDGE_AGENT_STATE: path.join(tmp, 'agent-window.json'), CHROME_BRIDGE_NOTIFY: '0', CHROME_BRIDGE_AGENT_NAME: 'diag1-test',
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
const ACTIVITY = process.env.CHROME_BRIDGE_ACTIVITY;
const TAB_DIR = process.env.CHROME_BRIDGE_TAB_DIR;
const LOCK = process.env.CHROME_BRIDGE_LOCK;
const ONLY = process.env.DIAG1_CASE ? process.env.DIAG1_CASE.split(',') : null;
const sleep = ms => new Promise(r => setTimeout(r, ms));
idx.__recordForTests(true);
idx.__notifyForTests({ send: () => {}, everyMs: 60_000 });   // no real notification can leave this file
/** The contract's finite words, written out here (not imported) so this file also runs against the base. */
const REASONS = ['binding_changed', 'selection_changed', 'text_mismatch', 'readback_unavailable', 'routing_unconfirmed'];
const POINTS = ['native_attribute_deadline', 'native_attribute_read', 'native_windows_shape', 'native_subrole_shape',
  'native_sheets_shape', 'native_walk_guard', 'native_button_title', 'native_button_label', 'native_text_value',
  'native_children_read', 'native_dialog_final', 'cli_inspect_catch'];
/** Planted text that must never reach a row or a structured receipt (typed text, dialog words, a URL path, a title). */
const SECRET = { typed: 'DIAG1SECRETTYPED', dialog: 'DIAG1SECRETDIALOG', title: 'DIAG1SECRETTITLE', url: 'diag1-secret-path' };

/* ------------------------------------------------------------ the real bridge parse of a synthetic chromectl reply */

const bridgeSource = await readFile(new URL('../src/bridge.js', import.meta.url), 'utf8');
const bridgeFn = name => {
  const start = bridgeSource.search(new RegExp(`(?:async )?function ${name}\\(`));
  assert.ok(start >= 0, name);
  return bridgeSource.slice(start, bridgeSource.indexOf('\n}', start) + 2);
};
/** The error the production bridge.pageDialog (runDriver's reply parsing included) throws for this chromectl outcome. */
async function probeError(reply) {
  const ctx = vm.createContext({
    BridgeError: bridge.BridgeError, humanMessage: bridge.humanMessage, WARM_ON: false, CHROMECTL: '/synthetic/chromectl',
    process: { env: {}, stderr: { write() {} } }, takeWarm: () => null, beforeReadRetry() {},
    runWarm: async () => { throw new Error('no warm process in diag1 test'); },
    execFileP: async () => {
      if (reply.transport) throw Object.assign(new Error('synthetic transport failure'), { stdout: '', stderr: '' });
      return { stdout: reply.malformed ? 'not json' : JSON.stringify(reply), stderr: '' };
    },
  });
  vm.runInContext(['driverFailureFacts', 'runDriver', 'dialogTarget', 'pageDialog'].map(bridgeFn).join('\n'), ctx);
  try { await ctx.pageDialog(); } catch (e) { return e; }
  throw new Error('the synthetic reply did not fail');
}
const NATIVE = (dialogProbePoint, extra = {}) => ({ ok: false, error: 'dialog_probe_unknown', stage: 'dialog_inspect', inputDelivery: 'not_sent',
  message: `无法完整确认指定原生对话框；${SECRET.dialog}`, dialogProbePoint, ...extra });

/* ------------------------------------------------------------ fixture */

const BOUNDS = { left: 0, top: 0, width: 1200, height: 900 };
let state, log;
const note = e => log.push(e);
const target = id => ({ tabId: id, windowId: 7, chromePid: 42, cgWindow: 70, tabActive: true, minimized: false,
  bounds: { ...BOUNDS }, url: `https://shop.test/${SECRET.url}/t${id}`, title: `${SECRET.title} t${id}` });
/** A page dialog as the bridge reports it (D's native binding: identity.tabId). */
const DIALOG = (tabId, extra = {}) => ({ ok: true, known: true, open: true, surface: 'js_dialog', attached: true,
  title: SECRET.title, texts: [SECRET.dialog], buttons: ['OK'], hasField: false, complete: true, origin: null,
  identity: { version: 1, tabId, windowId: 7, chromePid: 42, cgWindow: 70, dialogCgWindow: 90, token: 'd'.repeat(64) },
  inputDelivery: 'not_sent', stage: 'dialog_inspect', ...extra });
/** type_text's readback (src/page/after.js) as Chrome would answer: the bound field, its text and selection. `afterHook`
 * changes one answer ({ expect, bind, typed: type ops so far, since: readbacks since the last type op }); 'throw' = the eval fails. */
function after(vars, t) {
  const expect = vars.EXPECT ?? null, bind = vars.BIND || null, check = !!bind?.check;
  const has = expect != null && state.value === expect;
  const base = { ok: true, hasFocus: true, activeEditable: true, activeIsTarget: true, fieldSensitive: false, href: t.url,
    bound: !!bind?.set, bindingMatches: check, selectionStable: check, selectionAll: false, focusMoved: false,
    changed: check && expect != null ? state.value !== '' : null, fieldHasText: has, confirmedChars: has ? [...expect].length : 0, target: t };
  const o = state.afterHook ? state.afterHook({ expect, bind, typed: state.typed.length, since: state.since }) : null;
  state.since++;
  if (o === 'throw') throw new Error('synthetic readback failure');
  return { ...base, ...o };
}
function page(kind, vars, tab) {
  const t = target(tab == null ? 10 : Number(tab));
  if (kind === 'block') return { ok: true, blocked: null, target: t };
  if (kind === 'temporal') return { ok: true, fail: 'not_temporal', target: t };
  if (kind === 'after') return after(vars, t);
  if (kind === 'ack') return { ok: true, armed: true, met: false, keyup: 0, target: t };
  if (kind === 'read') return state.readFails ? { ok: false } : { ok: true, target: t, text: `Readable ${SECRET.dialog}`, hint: '', count: 1,
    opaque: 0, visibility: 'visible', outline: [] };
  throw new Error(`unexpected page script ${kind}`);
}
function fakeBridge() {
  const fake = Object.fromEntries(idx.__bridgeKeysForTests().map(k => [k, async () => { throw new Error(`B.${k} reached in diag1 test`); }]));
  return Object.assign(fake, {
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
    pageScript: async (kind, vars = {}) => state.dom && kind === 'after' ? bridge.pageScript(kind, vars)
      : `fakePage(${JSON.stringify(kind)}, ${JSON.stringify(vars)})`,
    evalInPage: async (src, tab) => {
      const kinds = [...src.matchAll(/fakePage\("([\w-]+)"/g)].map(m => m[1]);
      note(`eval ${kinds.join('+')}`);
      if (state.dom) {
        state.dom.fakePage = (k, v) => JSON.stringify(page(k, v, tab));
        const out = JSON.parse(state.dom.eval(src));
        return out && typeof out === 'object' && !out.target ? { ...out, target: target(tab == null ? 10 : Number(tab)) } : out;
      }
      return JSON.parse(vm.runInNewContext(src, { fakePage: (k, v) => JSON.stringify(page(k, v, tab)) }));
    },
    pageContentRect: async () => ({ ok: false }),
    chromeInfo: async tab => target(tab == null ? 10 : Number(tab)),
    listTabs: async () => ({ ok: true, frontmost: 'Google Chrome', chromePid: 42, windows: [{ id: 7, index: 1, minimized: false, mode: 'normal',
      tabs: [10, 11].map(id => ({ id, url: target(id).url, title: `t${id}`, active: id === 10 })) }] }),
    openInputSession: async () => {
      note('open session');
      let held = false;
      return {
        request: async req => {
          note(`session ${req.op}${req.name ? ' ' + req.name : ''}`);
          if (req.op === 'hold') { held = true; return { ok: true, epoch: 1, pointer: { x: 10, y: 20 }, heldAt: Date.now() }; }
          if (req.op === 'recordNativeScene') return { ok: true, epoch: 1, restoreToken: 'r'.repeat(64) };
          if (req.op === 'routed') return state.keys.includes('return') && state.enterUnrouted ? {}
            : { ok: true, allToChrome: !state.misrouted, ms: 1 };
          if (req.op === 'veil') return { ok: true, held, takeover: { active: held } };
          if (req.op === 'type') {
            if (state.typeThrows) throw state.typeThrows;
            state.typed.push(req.text); state.since = 0;
            if (state.dom) state.domType(req.text); else state.value += req.text.replace(/\r\n?/g, '\n');
            return { ok: true, epoch: 1, typed: [...req.text].length, postedInput: req.text.length };
          }
          if (req.op === 'key') { state.keys.push(req.name); return { ok: true, epoch: 1, postedInput: 1 }; }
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
      return { ok: true, targetOnTop: true, ...target(id), frontmostPid: 42, keyWindowIsTarget: state.keyWindow !== false,
        geometry: { mode: 'fit-current', beforeBounds: { ...BOUNDS }, displayId: 1, branch: 'usable', changed: false, possiblyChanged: false } };
    },
    selectTab: async (id, o) => { await o.native({ kind: 'selectTab', tabId: id, windowId: o.windowId }); return { ok: true, ...target(id), changed: false }; },
    openNavigationObserver: async () => ({ startedAt: Date.now(), untouched: async () => true, close: async () => {} }),
    capturePageContent: async () => { note('capture'); throw new Error('capture reached in diag1 test'); },
    cgevent: async args => {
      // `screenOn` (screenshot's cases): one awake display, so screenshot reaches its site check.
      if (args[0] === 'displays') return { ok: true, displays: state.screenOn ? [{ id: 1, x: 0, y: 0, w: 1920, h: 1080, main: true }] : [], locked: false, displaysAsleep: false };
      if (args[0] === 'mousepos') return { x: 10, y: 20 };
      if (args[0] === 'windowsat') return { windows: [{ id: 70, pid: 42, owner: 'Google Chrome', layer: 0, bounds: { x: 0, y: 0, w: 1200, h: 900 } }] };
      if (args[0] !== 'idle') throw new Error(`B.cgevent ${args[0]} reached in diag1 test`);
      return { ok: true, idle: 100, keyIdle: 100, held: [], clickIdle: 100 };
    },
  });
}
async function world(o = {}) {
  for (const t = Date.now(); idx.__taskHoldForTests() && Date.now() - t < 3000;) await sleep(20);
  assert.equal(idx.__taskHoldForTests(), null, 'a job hold leaked from the previous case');
  idx.__resetPanelTaskForTests(); idx.__resetLedgerForTests(); idx.__resetNativeTargetsForTests(); idx.__resetShotsForTests(); idx.__resetTypedForTests?.();
  idx.__setCallBudgetForTests(100_000);
  idx.__setRetryForTests({ maxMs: 20_000, pauseMs: 50 });
  S.writeSettings({ inputMode: 'auto', inputSpeed: 3 });
  state = { value: '', typed: [], keys: [], since: 0, ...o };
  log = [];
  idx.__setBridgeForTests(fakeBridge());
  await rm(TAB_DIR, { recursive: true, force: true });
  await rm(LOCK, { recursive: true, force: true });
  await T.registerTab(10, target(10).url, { windowId: 7, agentName: 'diag1-test' });
  await rm(ACTIVITY, { force: true });
}
class WatchdogTimeout extends Error {}
const WATCHDOG_MS = Number(process.env.DIAG1_WATCHDOG_MS) > 0 ? Number(process.env.DIAG1_WATCHDOG_MS) : null;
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
  const mark = log.length, started = Date.now();
  const r = await within(idx.callTool({ params: { name, arguments: args } }, {}), limit, `${name}`);
  const rows = (await readFile(ACTIVITY, 'utf8').catch(() => '')).split('\n').filter(Boolean).map(l => JSON.parse(l));
  const calls = log.slice(mark);
  return { text: r.content.filter(c => c.type === 'text').map(c => c.text).join('\n'), isError: !!r.isError, raw: r,
    error: r.structuredContent?.error || null, ms: Date.now() - started, row: rows.at(-1) ?? null, rows,
    calls, evals: calls.filter(e => e.startsWith('eval ')).length, inputs: calls.filter(e => INPUT.test(e)) };
}
const said = r => `${r.isError ? r.error?.code : 'ok'} (${r.ms} ms); receipt ${JSON.stringify(r.error)}; row ${JSON.stringify(r.row &&
  Object.fromEntries(['code', 'stage', 'inputDelivery', 'dialogProbePoint', 'axRetries', 'axError', 'nativeReadPoint', 'nativeReadReason',
    'exceptionName', 'typeFailReason', 'probeResult'].filter(k => k in r.row).map(k => [k, r.row[k]])))}; ${r.evals} eval(s); input [${r.inputs}]`;
/** Nothing planted reaches the row or the structured receipt. */
function clean(r, label) {
  const all = JSON.stringify(r.rows) + JSON.stringify(r.error);
  for (const s of Object.values(SECRET)) assert.equal(all.includes(s), false, `${label}: "${s}" in a row or the structured receipt`);
}

const cases = [];
const add = (kind, name, label, fn) => cases.push({ kind, name, label, fn });
const evidence = [];

/* ------------------------------------------------------------ 1. dialog_probe_unknown on the row */

add('new', 'probe-row-points', 'each of the 15 failure sites (12 native, made by the real bridge parse from a chromectl reply; 3 bridge-made: child failed, output invalid, reply invalid) reaches the row as dialogProbePoint; the call still refuses with not_sent and 0 page evals; the receipt keeps dialogProbePoint as before and gains no AX field', async () => {
  const replies = [...POINTS.map(p => [p, NATIVE(p)]), ['bridge_child_failed', { transport: true }], ['bridge_output_invalid', { malformed: true }],
    ['bridge_reply_invalid', { ok: true, known: false, open: false }]];
  for (const [point, reply] of replies) {
    await world({ dialog: await probeError(reply) });
    const r = await run('read_page', { tab: 10 });
    if (point === 'native_subrole_shape' || point.startsWith('bridge_')) evidence.push(`probe-row-points (${point}): ${said(r)}`);
    assert.equal(r.error?.code, 'dialog_probe_unknown', `${point}: ${r.text}`);
    assert.equal(r.evals, 0, `${point}: a page eval after an unknown dialog probe`);
    assert.equal(r.row?.dialogProbePoint, point, `${point}: row ${JSON.stringify(r.row)}`);
    assert.equal(r.row?.stage, 'dialog_inspect'); assert.equal(r.row?.inputDelivery, 'not_sent');
    assert.equal(r.error?.dialogProbePoint, point, `${point}: receipt ${JSON.stringify(r.error)}`);
    assert.equal('axRetries' in r.error, false, `${point}: the receipt grew`);
    clean(r, point);
  }
  // An input call refuses the same way before any input (D: unknown is never "no dialog").
  await world({ dialog: await probeError(NATIVE('native_windows_shape')) });
  const c = await run('click', { tab: 10, marker: 1 });
  assert.equal(c.error?.code, 'dialog_probe_unknown', c.text);
  assert.deepEqual(c.inputs, []); assert.equal(c.evals, 0);
  assert.equal(c.row?.dialogProbePoint, 'native_windows_shape', `click row ${JSON.stringify(c.row)}`);
  evidence.push(`probe-row-points: 15 sites on read_page rows; click refused with 0 input: ${said(c)}`);
});

add('new', 'probe-row-retries', 'NAT-RETRY\'s rescans and last AXError code reach the row (dialog_inspect after 4 rescans; dialog_binding after 1; a rescan count of 0 with a deadline), never the receipt', async () => {
  for (const [reply, retries, status] of [
    [NATIVE('native_attribute_read', { axRetries: 4, axError: -25204 }), 4, -25204],
    [{ ok: false, error: 'dialog_probe_unknown', stage: 'dialog_binding', inputDelivery: 'not_sent', axRetries: 1, axError: -25202 }, 1, -25202],
    [NATIVE('native_children_read', { axRetries: 0, axError: -25205 }), 0, -25205]]) {
    await world({ dialog: await probeError(reply), screenOn: true });
    const r = await run('screenshot', { tab: 10 });
    evidence.push(`probe-row-retries (${reply.stage}): ${said(r)}`);
    assert.equal(r.error?.code, 'dialog_probe_unknown', r.text);
    assert.equal(r.row?.axRetries, retries, `row ${JSON.stringify(r.row)}`);
    assert.equal(r.row?.axError, status, `row ${JSON.stringify(r.row)}`);
    assert.equal(r.row?.stage, reply.stage);
    assert.equal('axRetries' in r.error || 'axError' in r.error, false, `the receipt grew: ${JSON.stringify(r.error)}`);
    clean(r, 'retries');
  }
});

add('new', 'probe-cli-read-point', 'cli_inspect_catch: the closed native read pair chromectl\'s dialog catch merged (CRASH1 r2: a ScriptingBridge read that failed while binding the dialog) reaches the row with exceptionName; a catch of anything else adds nothing', async () => {
  for (const [pair, name] of [[{ nativeReadPoint: 'windows', nativeReadReason: 'objc_exception' }, 'NSUnknownKeyException'],
    [{ nativeReadPoint: 'row_shape', nativeReadReason: 'shape' }, null], [{ nativeReadPoint: 'tabs', nativeReadReason: 'before_deadline' }, null]]) {
    await world({ dialog: await probeError(NATIVE('cli_inspect_catch', { ...pair, ...(name ? { exceptionName: name } : {}) })) });
    const r = await run('read_page', { tab: 10 });
    evidence.push(`probe-cli-read-point (${pair.nativeReadPoint}/${pair.nativeReadReason}): ${said(r)}`);
    assert.equal(r.error?.code, 'dialog_probe_unknown', r.text);
    assert.equal(r.row?.dialogProbePoint, 'cli_inspect_catch');
    assert.deepEqual([r.row?.nativeReadPoint, r.row?.nativeReadReason], [pair.nativeReadPoint, pair.nativeReadReason], `row ${JSON.stringify(r.row)}`);
    if (name) assert.equal(r.row?.exceptionName, name);
    assert.equal('nativeReadPoint' in r.error, false, `the receipt grew: ${JSON.stringify(r.error)}`);
  }
  // The pair belongs to the CLI catch only: on another point it is not kept.
  await world({ dialog: await probeError(NATIVE('native_walk_guard', { nativeReadPoint: 'windows', nativeReadReason: 'nil_or_type' })) });
  const other = await run('read_page', { tab: 10 });
  assert.equal(other.row?.dialogProbePoint, 'native_walk_guard');
  assert.equal('nativeReadPoint' in other.row, false, `row ${JSON.stringify(other.row)}`);
});

add('guard', 'probe-unknown-dropped', 'values outside the finite sets never reach the row: production-path hostile errors (a stage without rescans, an out-of-range count, a text AXError, a planted read pair) and direct activityRecord values', async () => {
  const hostile = [
    Object.assign(new bridge.BridgeError('dialog_probe_unknown', 'x'), { stage: 'dialog_identity', inputDelivery: 'not_sent', axRetries: 2, axError: -25204 }),
    Object.assign(new bridge.BridgeError('dialog_probe_unknown', 'x'), { stage: 'dialog_inspect', inputDelivery: 'not_sent', dialogProbePoint: 'native_attribute_read', axRetries: 9, axError: -25204 }),
    Object.assign(new bridge.BridgeError('dialog_probe_unknown', 'x'), { stage: 'dialog_inspect', inputDelivery: 'not_sent', dialogProbePoint: 'cli_inspect_catch',
      nativeReadPoint: SECRET.dialog, nativeReadReason: 'objc_exception' }),
    Object.assign(new bridge.BridgeError('dialog_probe_unknown', 'x'), { stage: 'dialog_inspect', inputDelivery: 'not_sent', dialogProbePoint: 'cli_inspect_catch',
      nativeReadPoint: 'windows', nativeReadReason: 'shape' }),
    // A closed pair on a point other than the CLI catch: not that catch's read, not kept.
    Object.assign(new bridge.BridgeError('dialog_probe_unknown', 'x'), { stage: 'dialog_inspect', inputDelivery: 'not_sent', dialogProbePoint: 'native_walk_guard',
      nativeReadPoint: 'windows', nativeReadReason: 'nil_or_type' })];
  for (const [i, e] of hostile.entries()) {
    await world({ dialog: e });
    const r = await run('read_page', { tab: 10 });
    evidence.push(`probe-unknown-dropped (${i}): ${said(r)}`);
    assert.equal(r.error?.code, 'dialog_probe_unknown', r.text);
    for (const k of ['axRetries', 'axError', 'nativeReadPoint', 'nativeReadReason']) assert.equal(k in r.row, false, `${i}: row kept ${k}: ${JSON.stringify(r.row)}`);
    clean(r, `hostile ${i}`);
  }
  const rec = o => S.activityRecord({ tool: 'read_page', ok: false, code: 'dialog_probe_unknown', ...o });
  for (const p of [...POINTS, 'bridge_child_failed', 'bridge_output_invalid', 'bridge_reply_invalid']) assert.equal(rec({ dialogProbePoint: p }).dialogProbePoint, p);
  for (const bad of ['native', SECRET.dialog, '', null, 3, ['cli_inspect_catch']]) assert.equal('dialogProbePoint' in rec({ dialogProbePoint: bad }), false, JSON.stringify(bad));
  assert.deepEqual([rec({ axRetries: 4, axError: -25212 }).axRetries, rec({ axRetries: 0, axError: -25200 }).axError], [4, -25200]);
  for (const bad of [5, -1, 1.5, '4', null]) assert.equal('axRetries' in rec({ axRetries: bad, axError: -25204 }), false, JSON.stringify(bad));
  for (const bad of [-25213, -25199, 0, '-25204', SECRET.dialog]) assert.equal('axError' in rec({ axRetries: 1, axError: bad }), false, JSON.stringify(bad));
  assert.equal('axError' in rec({ axError: -25204 }), false, 'an AXError code without its rescan count');
  assert.deepEqual(rec({ nativeReadPoint: 'windows', nativeReadReason: 'objc_exception' }).nativeReadPoint, 'windows');
  for (const [p, why] of [['windows', 'shape'], ['row_shape', 'nil_or_type'], ['runner', 'objc_exception'], [SECRET.dialog, 'shape'], ['windows', null]]) {
    const out = rec({ nativeReadPoint: p, nativeReadReason: why });
    assert.equal('nativeReadPoint' in out || 'nativeReadReason' in out, false, `${p}/${why}`);
  }
  evidence.push('probe-unknown-dropped: 5 production-path hostile errors and 24 direct values dropped; every finite value kept');
});

/* ------------------------------------------------------------ 2. type_text input_unconfirmed: which check failed */

const LONG = `${SECRET.typed}${'x'.repeat(24)}`;   // 40 characters: two chunks of 32 and 8
/** The chunk check before the second chunk (`since` 1: after the first chunk's own confirmation). */
const beforeChunk2 = o => ({ typed, since, expect }) => typed === 1 && since === 1 && expect != null ? o : null;
add('new', 'type-chunk-reasons', 'the re-check before each chunk: a lost binding, a changed selection before the first key, the typed text gone from the field, an unreadable field: each its own typeFailReason on the receipt and the row; typing stops there, no Return, no typed text anywhere', async () => {
  for (const [reason, hook, typedOps] of [
    ['binding_changed', beforeChunk2({ bindingMatches: false, focusMoved: true }), 1],
    ['selection_changed', ({ expect, bind }) => bind?.check && expect == null ? { selectionStable: false } : null, 0],
    ['text_mismatch', beforeChunk2({ fieldHasText: false }), 1],
    ['readback_unavailable', beforeChunk2('throw'), 1]]) {
    await world({ afterHook: hook });
    const r = await run('type_text', { tab: 10, text: LONG, submit: true });
    evidence.push(`type-chunk-reasons (${reason}): ${said(r)}`);
    assert.equal(r.error?.code, 'input_unconfirmed', `${reason}: ${r.text}`);
    assert.match(r.text, /输入框的内容、焦点或光标已改变/, reason);
    assert.equal(r.error?.typeFailReason, reason, `${reason}: receipt ${JSON.stringify(r.error)}`);
    assert.equal(r.row?.typeFailReason, reason, `${reason}: row ${JSON.stringify(r.row)}`);
    assert.equal(state.typed.length, typedOps, `${reason}: chunks typed`);
    assert.deepEqual(state.keys, [], `${reason}: Return or another key after the failed check`);
    assert.equal(r.row?.inputDelivery, typedOps ? 'unknown' : 'not_sent', `${reason}: delivery`);
    clean(r, reason);
  }
});

add('new', 'type-final-reasons', 'the confirmation after the keys: keys not all routed to Chrome, focus leaving the field, the field unchanged, the field unreadable for the whole 2 s: each its own typeFailReason; the message and the keys sent unchanged', async () => {
  const afterKeys = o => ({ typed, expect }) => typed >= 1 && expect != null ? o : null;
  for (const [reason, o, words] of [
    ['routing_unconfirmed', { misrouted: true }, /部分按键未确认完整送达/],
    ['binding_changed', { afterHook: afterKeys({ focusMoved: true, bindingMatches: false, fieldHasText: false }) }, /键盘焦点已经离开了刚才输入的那个框/],
    ['text_mismatch', { afterHook: afterKeys({ changed: false, fieldHasText: false }) }, /输入框的内容没有变化/],
    ['readback_unavailable', { afterHook: afterKeys('throw') }, /2 秒内没在输入框里看到新输入的这段文字/]]) {
    await world(o);
    const r = await run('type_text', { tab: 10, text: SECRET.typed, submit: true });
    evidence.push(`type-final-reasons (${reason}): ${said(r)}`);
    assert.equal(r.error?.code, 'input_unconfirmed', `${reason}: ${r.text}`);
    assert.match(r.text, words, reason);
    assert.equal(r.error?.typeFailReason, reason, `${reason}: receipt ${JSON.stringify(r.error)}`);
    assert.equal(r.row?.typeFailReason, reason, `${reason}: row ${JSON.stringify(r.row)}`);
    assert.deepEqual(state.typed, [SECRET.typed], `${reason}: one chunk, never repeated`);
    assert.deepEqual(state.keys, [], `${reason}: Return after an unconfirmed field`);
    assert.notEqual(r.row?.inputDelivery, 'not_sent', `${reason}: typed keys reported as not sent`);
    clean(r, reason);
  }
  // Confirmed typing carries no reason.
  await world({});
  const ok = await run('type_text', { tab: 10, text: SECRET.typed });
  assert.equal(ok.isError, false, ok.text);
  assert.equal('typeFailReason' in (ok.row || {}), false);
});

add('new', 'type-probe-reason', 'PERM1\'s probe (destination uncertain: the AX key window was not the target): the probe characters not seen in the bound field → text_mismatch on the receipt and the row; the rest of the text never sent', async () => {
  await world({ keyWindow: false, afterHook: ({ typed, expect }) => typed >= 1 && expect != null ? { changed: false, fieldHasText: false } : null });
  const r = await run('type_text', { tab: 10, text: SECRET.typed });
  evidence.push(`type-probe-reason: ${said(r)}`);
  assert.equal(r.error?.code, 'input_unconfirmed', r.text);
  assert.match(r.text, /按键的落点曾不确定/);
  assert.equal(r.row?.probeResult, 'not_landed');
  assert.equal(r.error?.typeFailReason, 'text_mismatch', `receipt ${JSON.stringify(r.error)}`);
  assert.equal(r.row?.typeFailReason, 'text_mismatch', `row ${JSON.stringify(r.row)}`);
  assert.deepEqual(state.typed, [SECRET.typed.slice(0, 2)]);
  assert.equal(r.row?.inputDelivery, 'sent');
  clean(r, 'probe');
});

add('new', 'type-rich-editor', 'a rich editor (contenteditable) that re-renders its element after the first chunk, read by the real after.js in jsdom: binding_changed on the receipt and the row; one chunk sent, typing stops, no Return, never replayed', async () => {
  const w = new JSDOM('<div id="ed" contenteditable="true"></div>', { url: 'https://shop.test/editor', runScripts: 'outside-only', pretendToBeVisual: true }).window;
  w.document.hasFocus = () => true;
  w.document.getElementById('ed').focus();
  await world({ dom: w, domType: text => {
    // The editor's own re-render: the typed text lands, then the element is replaced by a fresh one (as frameworks do).
    const old = w.document.getElementById('ed'), next = old.cloneNode(false);
    next.textContent = old.textContent + text;
    old.replaceWith(next); next.focus();
    const range = w.document.createRange(); range.selectNodeContents(next); range.collapse(false);
    const sel = w.getSelection(); sel.removeAllRanges(); sel.addRange(range);
  } });
  const r = await run('type_text', { tab: 10, text: LONG, submit: true });
  evidence.push(`type-rich-editor: ${said(r)}`);
  assert.equal(r.error?.code, 'input_unconfirmed', r.text);
  assert.equal(r.error?.typeFailReason, 'binding_changed', `receipt ${JSON.stringify(r.error)}`);
  assert.equal(r.row?.typeFailReason, 'binding_changed', `row ${JSON.stringify(r.row)}`);
  assert.equal(state.typed.length, 1, 'chunks typed'); assert.deepEqual(state.keys, []);
  assert.equal(w.document.getElementById('ed').textContent, LONG.slice(0, 32), 'the editor got exactly the first chunk');
  clean(r, 'rich editor');
  w.close();
});

add('guard', 'type-unknown-dropped', 'an unknown typeFailReason never reaches the receipt or the row (activityRecord and the receipt each keep only the finite words); another code carries none', async () => {
  for (const bad of [SECRET.typed, 'binding_changed ', 'BINDING_CHANGED', 'text_mismatch\n']) {
    await world({ typeThrows: Object.assign(new bridge.BridgeError('input_unconfirmed', '❌ fixture'), { typeFailReason: bad, inputDelivery: 'unknown' }) });
    const r = await run('type_text', { tab: 10, text: 'hello' });
    assert.equal(r.error?.code, 'input_unconfirmed', r.text);
    assert.equal('typeFailReason' in (r.error || {}), false, `receipt kept ${JSON.stringify(bad)}: ${JSON.stringify(r.error)}`);
    assert.equal('typeFailReason' in (r.row || {}), false, `row kept ${JSON.stringify(bad)}: ${JSON.stringify(r.row)}`);
    clean(r, JSON.stringify(bad));
  }
  await world({ typeThrows: Object.assign(new bridge.BridgeError('native_delivery_unknown', '❌ fixture'), { typeFailReason: 'binding_changed', inputDelivery: 'unknown' }) });
  const other = await run('type_text', { tab: 10, text: 'hello' });
  assert.equal(other.error?.code, 'native_delivery_unknown', other.text);
  assert.equal('typeFailReason' in other.error || 'typeFailReason' in other.row, false, 'a reason on another code');
  for (const v of REASONS) assert.equal(S.activityRecord({ tool: 'type_text', ok: false, code: 'input_unconfirmed', typeFailReason: v }).typeFailReason, v);
  for (const bad of ['bogus', '', null, 1, true, ['text_mismatch'], { text_mismatch: 1 }, SECRET.typed]) {
    assert.equal('typeFailReason' in S.activityRecord({ tool: 'type_text', ok: false, code: 'input_unconfirmed', typeFailReason: bad }), false, JSON.stringify(bad));
  }
  evidence.push('type-unknown-dropped: 5 production-path values dropped (4 unknown words, 1 on another code), 8 direct values dropped; the 5 finite words kept');
});

/* ------------------------------------------------------------ 3. D's pre-send page_dialog: not_sent */

/** No key, no lock work, no page eval; the dialog read came first. */
function noTouch(r, label) {
  assert.equal(r.evals, 0, `${label}: page evals: ${r.calls}`);
  assert.deepEqual(r.inputs, [], `${label}: input or native writes: ${r.calls}`);
  assert.equal(r.calls.includes('open session'), false, `${label}: an input session was opened: ${r.calls}`);
}
function notSent(r, label) {
  assert.equal(r.error?.code, 'page_dialog', `${label}: ${r.text}`);
  assert.equal(r.error?.inputDelivery, 'not_sent', `${label}: receipt ${JSON.stringify(r.error)}`);
  assert.equal(r.row?.inputDelivery, 'not_sent', `${label}: row ${JSON.stringify(r.row)}`);
  clean(r, label);
}
/** The four owners D distinguishes: this agent's tab, another agent's, the user's (taken over), unknown (unreadable record). */
const OWNERS = [
  ['own', 10, async () => {}, /标签 10 开着对话框/],
  ['another agent', 11, () => T.registerTab(11, target(11).url, { windowId: 7, ownerPid: process.ppid, agentName: 'another agent' }), /另一个 agent 的标签/],
  ['user', 12, async () => { await T.registerTab(12, target(12).url, { windowId: 7, agentName: 'diag1-test' }); await T.markTakenOver(12, 'user_viewing'); }, /（用户的标签）/],
  ['unknown owner', 14, async () => { await mkdir(TAB_DIR, { recursive: true }); await writeFile(path.join(TAB_DIR, '14.json'), '{ not json'); },
    /对话框开着时网页读不了也点不了；用 answer_dialog（button 写按钮上的字）选一个/]];

add('new', 'ddel-input-owners', 'an input call (click, type_text) refused by D\'s pre-check: page_dialog with inputDelivery not_sent on the receipt and the row, for a dialog on this agent\'s tab, another agent\'s, the user\'s and an unknown owner\'s; 0 input, 0 evals; D\'s owner wording unchanged', async () => {
  for (const [who, tab, setup, words] of OWNERS) for (const [tool, args] of [['click', { tab: 10, marker: 1 }], ['type_text', { tab: 10, text: SECRET.typed }]]) {
    await world({ dialog: DIALOG(tab) });
    await setup();
    const r = await run(tool, args);
    evidence.push(`ddel-input-owners (${tool}, ${who}): ${said(r)}`);
    notSent(r, `${tool}/${who}`);
    assert.match(r.text, words, `${tool}/${who}`);
    noTouch(r, `${tool}/${who}`);
  }
});

add('new', 'ddel-reads', 'the read paths\' dialog checks (read_page\'s combined check, screenshot\'s site check): page_dialog not_sent on the receipt and the row, own and other owners; 0 evals', async () => {
  for (const [who, tab, setup] of OWNERS) for (const tool of ['read_page', 'screenshot']) {
    await world({ dialog: DIALOG(tab), screenOn: true });
    await setup();
    const r = await run(tool, { tab: 10 });
    evidence.push(`ddel-reads (${tool}, ${who}): ${said(r)}`);
    notSent(r, `${tool}/${who}`);
    noTouch(r, `${tool}/${who}`);
  }
});

add('new', 'ddel-read-alone', 'read_page\'s fallback read (readAlone, after the combined read failed): its fresh dialog check refuses page_dialog not_sent; nothing read', async () => {
  let n = 0;
  await world({ readFails: true, dialog: () => (++n > 1 ? DIALOG(10) : { ok: true, known: true, open: false }) });
  const r = await run('read_page', { tab: 10 });
  evidence.push(`ddel-read-alone: ${said(r)}`);
  notSent(r, 'readAlone');
  assert.equal(n, 2, 'the fallback read checked the dialog again');
  assert.deepEqual(r.inputs, []);
  assert.equal(r.calls.filter(e => e.startsWith('eval ')).length, 1, 'only the failed combined read ran');
});

add('new', 'ddel-escape', 'press_key Escape (SMALL5\'s dialog read before the menu recovery): page_dialog not_sent for each owner; 0 keys, 0 evals', async () => {
  for (const [who, tab, setup] of OWNERS) {
    await world({ dialog: DIALOG(tab) });
    await setup();
    const r = await run('press_key', { tab: 10, key: 'escape' });
    evidence.push(`ddel-escape (${who}): ${said(r)}`);
    notSent(r, `escape/${who}`);
    noTouch(r, `escape/${who}`);
  }
});

add('new', 'ddel-wait', 'wait_for_user\'s first page check (plain, and with a field before the field is clicked): page_dialog not_sent; no click, no hand-off', async () => {
  for (const args of [{ tab: 10, reason: 'log in' }, { tab: 10, field: 2, reason: 'one-time code' }]) {
    await world({ dialog: DIALOG(10) });
    const r = await run('wait_for_user', args);
    evidence.push(`ddel-wait (${args.field ? 'field' : 'plain'}): ${said(r)}`);
    notSent(r, `wait ${args.field ? 'field' : 'plain'}`);
    noTouch(r, 'wait');
    assert.equal(idx.__handoffsForTests().size, 0, 'a hand-off began');
  }
});

add('new', 'ddel-plan-kept', 'consequence of not_sent: with a task_plan open and no hold, a pre-send page_dialog keeps the plan (as every not_sent refusal does, failedWithoutInput) instead of interrupting it', async () => {
  await world({});
  const plan = await run('task_plan', { task: 'diag1 job' });
  assert.equal(plan.isError, false, plan.text);
  assert.equal(idx.__taskHoldForTests(), null, 'the plan took a hold before any action');
  state.dialog = DIALOG(10);
  const r = await run('click', { tab: 10, marker: 1 });
  evidence.push(`ddel-plan-kept: ${said(r)}`);
  notSent(r, 'plan');
  assert.doesNotMatch(r.text, /尚未完成，计划已保留/, 'the plan was interrupted by a refusal that sent nothing');
  await run('task_plan', { task: 'diag1 job', done: true });
});

add('kept', 'ddel-after-input', 'a dialog seen after delivered input (type_text submit: the Return was sent, then the ack read finds a dialog): page_dialog keeps the guard\'s inputDelivery unknown on the receipt and the row, never not_sent; nothing replayed', async () => {
  await world({ enterUnrouted: true, dialog: () => (state.keys.includes('return') ? DIALOG(10) : { ok: true, known: true, open: false }) });
  const r = await run('type_text', { tab: 10, text: SECRET.typed, submit: true });
  evidence.push(`ddel-after-input: ${said(r)}`);
  assert.equal(r.error?.code, 'page_dialog', r.text);
  assert.deepEqual(state.keys, ['return']); assert.deepEqual(state.typed, [SECRET.typed]);
  assert.equal(r.error?.inputDelivery, 'unknown', `receipt ${JSON.stringify(r.error)}`);
  assert.equal(r.row?.inputDelivery, 'unknown', `row ${JSON.stringify(r.row)}`);
  clean(r, 'after input');
});

/* ------------------------------------------------------------ privacy */

add('guard', 'privacy', 'no planted text (typed text, dialog title and words, a URL path, a page title) in any row or structured receipt of the DIAG1 paths, including hostile values from the bridge boundary', async () => {
  const runs = [];
  await world({ dialog: await probeError(NATIVE('cli_inspect_catch', { nativeReadPoint: 'windows', nativeReadReason: 'nil_or_type' })) });
  runs.push(await run('read_page', { tab: 10 }));
  await world({ dialog: Object.assign(new bridge.BridgeError('dialog_probe_unknown', SECRET.dialog), { stage: 'dialog_inspect', inputDelivery: 'not_sent',
    dialogProbePoint: 'cli_inspect_catch', nativeReadPoint: SECRET.url, nativeReadReason: SECRET.title, axRetries: SECRET.dialog }) });
  runs.push(await run('read_page', { tab: 10 }));
  await world({ afterHook: beforeChunk2({ bindingMatches: false }) });
  runs.push(await run('type_text', { tab: 10, text: LONG }));
  await world({ typeThrows: Object.assign(new bridge.BridgeError('input_unconfirmed', '❌ fixture'), { typeFailReason: SECRET.typed, inputDelivery: 'unknown' }) });
  runs.push(await run('type_text', { tab: 10, text: SECRET.typed }));
  await world({ dialog: DIALOG(10) });
  runs.push(await run('click', { tab: 10, marker: 1 }));
  for (const [i, r] of runs.entries()) { assert.ok(r.isError, `run ${i}: ${r.text}`); clean(r, `run ${i}`); }
  evidence.push(`privacy: ${runs.length} calls, ${runs.reduce((n, r) => n + r.rows.length, 0)} rows: no planted text`);
});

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
console.log(`\ndiag1 tests: ${passed} passed, ${failed} failed${timedOut ? `, ${timedOut} watchdog timeout (exit 124)` : ''}.`);
await rm(tmp, { recursive: true, force: true }).catch(() => {});
process.exit(timedOut ? 124 : failed ? 1 : 0);
