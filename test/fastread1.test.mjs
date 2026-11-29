#!/usr/bin/env node
/* FASTREAD1 (2026-11-19): read_page when Chrome does not answer Apple Events (a page menu, a system dialog or a password
 * field holding it). Field report: 92 read_page calls in 85 minutes, each ~50 s (25 s combined eval + 25 s site check on
 * its own), all cannot_check 「稍后可再 read_page」.
 *   Goal 1  fast: plain read_page's read eval waits READ_EVAL_MS (8 s; env CHROME_BRIDGE_READ_EVAL_MS), passed down
 *           evalInPage → runDriver → warm and cold; runDriver flags a parent-timer end `chromeNoAnswer`; other callers 25 s.
 *   Goal 2  no second wait (plain read_page only, r2 A5): a no-answer combined eval never runs the site check on its own;
 *           a routine's read keeps the G1 sequence and recovers when Chrome answers again.
 *   Goal 3  screen read: the page area of the window this session last proved the tab in (READ_IDENT, from a successful
 *           chromeInfo), through the production capturePageContent path (AX rect before/after, crop, no popup; r2 A3),
 *           without any Apple Event; OCR text and the image; no ledger read, no SHOTS ids, no hand-off proof; refused on a
 *           pending hand-off or continuation, before the capture and again before the reply (r2 A1).
 *   Goal 4  no fallback possible: cannot_check at once, not_sent, names the cause; the advice calls no tool that waits on
 *           Chrome again (r2 A4); "no usable result", not "nothing read" (r2 B8).
 *   Goal 5  breaker: after a no-answer, plain reads within 60 s wait READ_PROBE_MS (4 s, r2); only a result object from a
 *           read begun after the arming disarms it; a stale no-answer never arms it (r2 B7).
 *   Goal 6  the activity row of a served screen read: ok true, readTier screen_no_answer (closed set).
 *   r2 A2/B6 the record follows the tab: a listing or eval showing it elsewhere or gone, no_such_tab, a done close drop it.
 * Production index.js / bridge.js / settings.js with a fake bridge (as test/close-own-tab.test.mjs); the bridge cases load
 * runDriver/runWarm/evalInPage from src/bridge.js into a vm with a real child process (a shell `sleep`) or a fake warm
 * child; screencapture is a shell stand-in copying src/ocr-warm.png. No Chrome, no helper, no screen capture, no input. FASTREAD1_CASE=<name>[,…] runs those cases. */
import './isolate-settings.mjs';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, mkdir, writeFile, readFile, rm, chmod } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';

const tmp = await mkdtemp(path.join(os.tmpdir(), 'cb-fastread1-'));
for (const k of Object.keys(process.env)) if (/^(CLAUDE_CODE_|KITTY_)/.test(k) || k === 'CLAUDECODE') delete process.env[k];
Object.assign(process.env, {
  HOME: path.join(tmp, 'home'), TMPDIR: tmp,
  CHROME_BRIDGE_TAB_DIR: path.join(tmp, 'tabs'), CHROME_BRIDGE_LOCK: path.join(tmp, 'lock', 'input.lock'),
  CHROME_BRIDGE_AGENT_STATE: path.join(tmp, 'agent-window.json'), CHROME_BRIDGE_NOTIFY: '0', CHROME_BRIDGE_AGENT_NAME: 'fastread1-test',
  CHROME_BRIDGE_HABITS: 'off', CHROME_BRIDGE_MENUBAR: '0', CHROME_BRIDGE_LANG: 'zh', CHROME_BRIDGE_WARM: '0', CHROME_BRIDGE_SWEEP: '0',
});
for (const k of ['CHROME_BRIDGE_READ_EVAL_MS', 'CHROME_BRIDGE_READ_PROBE_MS', 'CHROME_BRIDGE_CALL_BUDGET_MS', 'CGEVENT_DRYRUN', 'CGEVENT_BIN',
  'CHROME_BRIDGE_LAUNCHER_PID']) delete process.env[k];
await mkdir(path.join(tmp, 'lock'));
await mkdir(process.env.HOME);
await writeFile(process.env.CHROME_BRIDGE_AGENT_STATE, JSON.stringify({ byProfile: { Default: { windowId: 7, name: 'Me' } } }));

const idx = await import('../src/index.js');
const bridge = await import('../src/bridge.js');
const T = await import('../src/tabs.js');
const S = await import('../src/settings.js');
const ACTIVITY = process.env.CHROME_BRIDGE_ACTIVITY;
const ONLY = process.env.FASTREAD1_CASE ? process.env.FASTREAD1_CASE.split(',') : null;
const sleep = ms => new Promise(r => setTimeout(r, ms));
idx.__recordForTests(true);
idx.__notifyForTests({ send: () => {}, everyMs: 60_000 });

let passed = 0, failed = 0;
async function add(name, fn) {
  if (ONLY && !ONLY.includes(name)) return;
  const t0 = Date.now();
  try { await fn(); passed++; console.log(`  ok  ${name} (${Date.now() - t0} ms)`); }
  catch (e) { failed++; console.error(`  FAIL ${name}\n${e.stack}`); }
}

/* ------------------------------------------------------------ fixture */

const URL_A = 'https://shop.test/form';
const BOUNDS = { left: 100, top: 50, width: 1200, height: 900 };
let state, log;
const target = id => ({ tabId: id, windowId: state?.winOf?.[id] ?? 7, chromePid: 42, cgWindow: 70, tabActive: true, minimized: false,
  bounds: { ...BOUNDS }, url: URL_A, title: `t${id}` });
/** r2 (A3): the production capturePageContent → captureWindow path, its back ends faked: the AX page probe, `cgevent`
 * (windowstack / crop / compose) and a `screencapture` stand-in that copies a real PNG (src/ocr-warm.png) and logs its id. */
const WIN_RECT = { x: 100, y: 50, w: 1200, h: 900 }, PAGE_RECT = { x: 100, y: 130, w: 1200, h: 820 };
const SC_LOG = path.join(tmp, 'screencapture.log'), FAKE_SC = path.join(tmp, 'fake-screencapture.sh');
await writeFile(FAKE_SC, `#!/bin/sh\nfor last; do :; done\necho "$*" >> '${SC_LOG}'\ncp '${path.resolve('src/ocr-warm.png')}' "$last"\n`);
await chmod(FAKE_SC, 0o755);
async function fakeCg(args) {
  state.cg.push(args[0]);
  if (args[0] === 'windowstack') {
    // A small same-pid window above the target (another profile's window: one Chrome pid): ownPopups would compose it.
    return { ok: true, id: Number(args[1]), pid: 42, layer: 0, onScreen: true, bounds: { ...WIN_RECT },
      above: [{ id: 99, pid: 42, layer: 0, alpha: 1, bounds: { x: 300, y: 300, w: 300, h: 200 } }] };
  }
  const out = args[args.indexOf('--out') + 1], base = args[args.indexOf('--base') + 1];
  await writeFile(out, await readFile(base));
  if (args[0] === 'crop') return { ok: true, rect: { ...PAGE_RECT } };
  return { ok: true };
}
async function productionCapture(t) {
  return bridge.capturePageContent(t, { screencapture: FAKE_SC, cg: fakeCg, screenCheck: null, contentProbe: async p => {
    state.probes.push(p);
    if (state.axFails) throw state.axFails;
    return { ok: true, pid: p.chromePid, cgWindow: p.cgWindow, source: 'ax-web-area', rect: { ...PAGE_RECT }, windowBounds: { ...WIN_RECT } };
  } });
}
function page(kind, tab) {
  const t = target(tab == null ? 10 : Number(tab));
  if (kind === 'block') return { ok: true, blocked: null, target: t };
  if (kind === 'read') return { ok: true, text: 'Fixture page text', target: t };
  throw new Error(`unexpected page script ${kind}`);
}
/** chromectl's eval as the production runDriver ends a call its own timer stopped: chromectl_failed + chromeNoAnswer. */
const noAnswer = ms => Object.assign(new bridge.BridgeError('chromectl_failed', '❌ 调用 Chrome 失败：'), { chromeNoAnswer: true, deadlineMs: ms ?? 25000 });
function fakeBridge() {
  const fake = Object.fromEntries(idx.__bridgeKeysForTests().map(k => [k, async () => { throw new Error(`B.${k} reached in fastread1 test`); }]));
  return Object.assign(fake, {
    pageDialog: async () => { log.push('dialog'); return { ok: true, open: false }; },
    keepAwake: () => () => {},
    ensureScreenAwake: async () => ({ locked: false, displays: 1, woke: false }),
    pageScript: async (kind, vars = {}) => `fakePage(${JSON.stringify(kind)}, ${JSON.stringify(vars)})`,
    evalInPage: async (src, tab, o) => {
      const read = src.includes('fakePage("read"');
      log.push(read ? `eval read ${o?.deadlineMs ?? '-'}` : `eval check ${o?.deadlineMs ?? '-'}`);
      if (state.evalHook) { const r = await state.evalHook(o); if (r) throw r; }
      if (state.silent || state.silentOnce) {
        state.silentOnce = false;
        // Chrome holds every Apple Event: the call ends when its own deadline (or runDriver's 25 s, shortened here) runs out.
        await sleep(Math.min(o?.deadlineMs ?? 25000, state.capMs));
        throw noAnswer(o?.deadlineMs);
      }
      return JSON.parse(vm.runInNewContext(src, { fakePage: (k) => JSON.stringify(page(k, tab)) }));
    },
    chromeInfo: async tab => {
      log.push('info');
      if (state.silent) { await sleep(state.capMs); throw noAnswer(); }
      return target(tab == null ? 10 : Number(tab));
    },
    capturePageContent: async t => {
      if (state.proving) throw new bridge.BridgeError('page_content_unavailable', 'fixture: no page crop');
      log.push(`capture ${t.cgWindow}`);
      state.captures.push(t);
      const shot = await productionCapture(t);
      const dispose = shot.dispose;
      shot.dispose = async () => { state.disposed++; await dispose(); };
      state.shots.push(shot);
      return shot;
    },
    // The production whole-window capture on the same fake back ends: a fallback to it would show (screencapture log, cg).
    captureWindow: (w, o = {}) => bridge.captureWindow(w, { ...o, screencapture: FAKE_SC, cg: fakeCg, screenCheck: null }),
    listTabs: async () => state.listing ?? { ok: true, chromePid: 42, windows: [{ id: 7, index: 1, minimized: false, mode: 'normal',
      tabs: [{ id: 10, url: URL_A, title: 't10', active: true }] }] },
    cgevent: async args => {
      log.push(`cgevent ${args[0]}`);
      if (args[0] === 'displays') { state.onDisplays?.(); return state.displays; }
      throw new Error(`B.cgevent ${args[0]} reached in fastread1 test`);
    },
    ocrImage: async () => {
      log.push('ocr');
      await state.onOcr?.();
      if (state.ocr === 'pending') return { pending: 'timeout' };
      return { width: 1600, height: 1200, elapsedMs: 5, lines: [
        { text: 'Choose a size', x: 100, y: 100, w: 300, h: 30, conf: 0.9 },
        { text: 'Medium', x: 120, y: 160, w: 200, h: 30, conf: 0.9 }] };
    },
  });
}
T.__setBridgeForTests({ listTabs: async () => ({ ok: true, chromePid: 42, windows: [] }),
  closeTab: async () => { throw new Error('a sweep tried to close a tab'); }, cgevent: async () => ({ ok: true, idle: 100, keyIdle: 100, held: [], clickIdle: 100 }) });

async function world(o = {}) {
  idx.__resetPanelTaskForTests(); idx.__resetLedgerForTests(); idx.__resetNativeTargetsForTests(); idx.__resetShotsForTests();
  idx.__readIdentForTests().clear();
  Object.assign(idx.__readBreakerForTests(), { at: 0, armedSeq: 0, answeredSeq: 0 });
  idx.__continuationForTests().store.abandon('test');
  await rm(SC_LOG, { force: true });
  idx.__blocksForTests().clear();
  delete process.env.CHROME_BRIDGE_READ_EVAL_MS; delete process.env.CHROME_BRIDGE_READ_PROBE_MS;
  S.writeSettings({ inputMode: 'auto', inputSpeed: 1, paused: false });
  state = { silent: false, capMs: 3000, displays: { ok: true, locked: false, displaysAsleep: false, displays: [{ id: 1 }] },
    captures: [], shots: [], probes: [], cg: [], disposed: 0, ocr: 'ok', ...o };
  log = [];
  idx.__setBridgeForTests(fakeBridge());
  await rm(ACTIVITY, { force: true });
}
async function run(name, args, extra = {}) {
  const t0 = Date.now();
  const r = await idx.callTool({ params: { name, arguments: args } }, extra);
  const rows = (await readFile(ACTIVITY, 'utf8').catch(() => '')).split('\n').filter(Boolean).map(l => JSON.parse(l));
  return { text: r.content.filter(c => c.type === 'text').map(c => c.text).join('\n'), image: r.content.find(c => c.type === 'image') || null,
    isError: !!r.isError, error: r.structuredContent?.error || null, row: rows.at(-1) ?? null, ms: Date.now() - t0 };
}
/** A screenshot that proves the tab's window (B.chromeInfo answers) and then fails at the page crop: READ_IDENT has tab 10. */
async function proveWindow() {
  const silent = state.silent;
  state.silent = false; state.proving = true;   // Chrome still answered then
  const r = await run('screenshot', { tab: 10 });
  state.silent = silent; state.proving = false;
  assert.equal(r.isError, true, 'fixture: the screenshot stops at the page crop');
  assert.ok(idx.__readIdentForTests().get(10), 'precondition: a successful chromeInfo recorded tab 10\'s window');
  log = [];
}
const evals = () => log.filter(e => e.startsWith('eval'));

/* ------------------------------------------------------------ goal 1 (bridge: the deadline reaches warm and cold) */

const bridgeSrc = await readFile(new URL('../src/bridge.js', import.meta.url), 'utf8');
function bridgeFn(name) {
  const start = bridgeSrc.search(new RegExp(`(?:export )?(?:async )?function ${name}\\(`));
  assert.ok(start >= 0, name);
  return bridgeSrc.slice(start, bridgeSrc.indexOf('\n}', start) + 2).replace(/^export /, '');
}
const errorClass = (() => { const at = bridgeSrc.indexOf('export class BridgeError'); return bridgeSrc.slice(at, bridgeSrc.indexOf('\n}', at) + 2).replace(/^export /, ''); })();
/** runDriver (and evalInPage) from src/bridge.js; CHROMECTL is a script that never answers (`sleep 30`), run by the real
 * execFile: the cold path's own timeout ends it. `warm`: a pre-warmed child whose command never answers either. */
async function driver({ warm = false } = {}) {
  const helper = path.join(tmp, 'silent-chromectl.sh');
  await writeFile(helper, '#!/bin/sh\nexec sleep 30\n');
  await chmod(helper, 0o755);
  const kills = [];
  const ctx = vm.createContext({ console, JSON, String, Number, Object, Array, Error, Promise, Math, Date, setTimeout, clearTimeout,
    performance, process, BridgeError: null, humanMessage: (c, m) => m || c, CHROMECTL: helper, WARM_ON: warm, WARM_CALL_MS: 25000,
    execFileP: promisify(execFile), beforeReadRetry: () => {}, warmIdle: { busy: 0, lastUse: 0 }, warmPool: [], kills,
    path, os, crypto: { randomBytes: () => ({ toString: () => Math.random().toString(16).slice(2) }) },
    writeFile: async () => {}, unlink: async () => {}, dialogTarget: () => {},
    takeWarm: () => {
      if (!warm) return null;
      let exit;
      const w = { dead: false, err: '', out: '', done: new Promise(r => { exit = r; }) };
      w.child = { stdin: { end() {} }, kill(sig) { kills.push(sig); w.dead = true; exit(); } };
      return w;
    } });
  vm.runInContext(`${errorClass}\nBridgeError = BridgeError;\n${['driverFailureFacts', 'runWarm', 'runDriver', 'evalInPage'].map(bridgeFn).join('\n')}`, ctx);
  return ctx;
}

await add('goal1-cold-deadline', async () => {
  const d = await driver();
  const t0 = Date.now();
  await assert.rejects(d.evalInPage('1', 10, { deadlineMs: 400 }), e => e.code === 'chromectl_failed' && e.chromeNoAnswer === true && e.deadlineMs === 400);
  const ms = Date.now() - t0;
  assert.ok(ms >= 350 && ms < 2500, `the cold eval waited ${ms} ms for a 400 ms deadline`);
});

await add('goal1-warm-deadline', async () => {
  const d = await driver({ warm: true });
  const t0 = Date.now();
  await assert.rejects(d.runDriver(['eval', '/x.js'], 10, { retryEmptyOutput: false, deadlineMs: 300 }),
    e => e.code === 'chromectl_failed' && e.chromeNoAnswer === true && e.deadlineMs === 300);
  const ms = Date.now() - t0;
  assert.ok(ms >= 250 && ms < 1500, `the warm eval waited ${ms} ms for a 300 ms deadline`);
  assert.deepEqual(d.kills, ['SIGKILL'], 'the parent timer killed the warm child');
});

await add('goal1-other-callers-keep-25s', async () => {
  // Without deadlineMs the cold exec gets execFile's 25 s, as before (a fake execFileP records the option only).
  const d = await driver();
  const seen = [];
  d.execFileP = async (_f, _a, o) => { seen.push(o.timeout); return { stdout: JSON.stringify({ ok: true, result: '{"ok":true}', tabId: 10 }) }; };
  await d.evalInPage('1', 10);
  await d.runDriver(['info'], 10);
  await d.evalInPage('1', 10, { deadlineMs: 8000 });
  assert.deepEqual(seen, [25000, 25000, 8000]);
  // A failure that is not this parent timer (the child crashed, or printed nothing on its own) is no "no answer".
  d.execFileP = async () => { throw Object.assign(new Error('crashed'), { code: 1, signal: null, killed: false, stdout: '' }); };
  await assert.rejects(d.evalInPage('1', 10, { deadlineMs: 8000 }), e => e.code === 'chromectl_failed' && e.chromeNoAnswer === undefined);
});

/* ------------------------------------------------------------ goals 1–3 through the production read_page */

await add('goal1-read-page-passes-8s', async () => {
  await world();
  const r = await run('read_page', { tab: 10, full: true });
  assert.equal(r.isError, false, r.text);
  assert.match(r.text, /Fixture page text/);
  assert.deepEqual(evals(), ['eval read 8000'], 'plain read_page asks its read eval for 8 s, nothing else');
  // Not the tool call (a routine's refresh read, the smoke scripts): runDriver's own 25 s.
  log = [];
  await idx.readPage({ tab: 10, full: true });
  assert.deepEqual(evals(), ['eval read -']);
});

await add('goal1-2-no-answer-ends-at-deadline', async () => {
  await world({ silent: true });
  await proveWindow();
  process.env.CHROME_BRIDGE_READ_EVAL_MS = '400';
  const r = await run('read_page', { tab: 10 });
  assert.equal(r.isError, false, r.text);
  assert.deepEqual(evals(), ['eval read 400'], 'one eval only: no site check on its own after a no-answer (goal 2)');
  assert.equal(log.filter(e => e === 'dialog').length, 1, 'one dialog probe');
  assert.ok(r.ms < 1500, `read_page took ${r.ms} ms for a 400 ms deadline`);
});

await add('a5-routine-read-keeps-its-recovery', async () => {
  // r2 (A5): a routine's read (not plain) keeps the G1 sequence: its combined eval goes unanswered (25 s), the user closes
  // the menu meanwhile, the site check on its own answers and the read follows: the routine reads its page.
  await world({ silentOnce: true, capMs: 50 });
  const out = await idx.readPage({ tab: 10, full: true });
  assert.match(out, /Fixture page text/);
  assert.deepEqual(evals(), ['eval read -', 'eval check -', 'eval read -']);
  // Still silent: the old stop (unknown verdict), never the plain read's no-answer stop or a screen read.
  await world({ silent: true, capMs: 50 });
  await proveWindow();
  await assert.rejects(idx.readPage({ tab: 10, full: true }), e => e.code === 'cannot_check' && e.chromeNoAnswer === undefined);
  assert.deepEqual(evals(), ['eval read -', 'eval check -']);
  assert.equal(state.captures.length, 0);
});

const NEXT = /不要再调用读取或输入工具。请在聊天里告诉用户：Chrome 暂时没有响应，请手动关闭菜单或处理对话框；用户确认后再 read_page 一次。/;
const NO_TOOL_ADVICE = /screenshot|press_key|wait_for_user|Escape|稍后可再/;

await add('goal3-screen-read', async () => {
  await world({ silent: true, capMs: 50 });
  await proveWindow();
  const ledger = idx.__ledgerForTests();
  const applied = [];
  const apply = ledger.apply;
  ledger.apply = function (tab, ev, o) { applied.push(ev?.type); return apply.call(this, tab, ev, o); };
  const cont = idx.__continuationForTests().store;
  const readDone = cont.readDone;
  let proofs = 0;
  cont.readDone = function (...a) { proofs++; return readDone.apply(this, a); };
  try {
    const r = await run('read_page', { tab: 10 });
    assert.equal(r.isError, false, r.text);
    assert.match(r.text, /^⚠️ Chrome 8 秒内没有回应（可能有网页下拉菜单\/弹出菜单、系统对话框或密码框占住了它），未取得可用的页面读取结果。/);
    assert.match(r.text, /本会话上次确认标签 10 所在的那个窗口此刻的网页区域（不含标签栏和书签栏；Chrome 弹出的菜单是单独的窗口，不在图里）/);
    assert.match(r.text, /标签可能已移走或已切换/);
    assert.match(r.text, /没有元素编号/);
    assert.match(r.text, NEXT);
    assert.doesNotMatch(r.text, NO_TOOL_ADVICE, 'no advice to call a tool that waits on Chrome again');
    assert.doesNotMatch(r.text, /没有读取页面内容|整个窗口/);
    assert.match(r.text, /Choose a size[\s\S]*Medium/, 'the recognised text');
    assert.doesNotMatch(r.text, /\bt1\b|\(\d+,\d+\)/, 'no text ids or coordinates');
    assert.ok(r.image && r.image.data.length > 20, 'the image is attached');
    // r2 (A3): the production page-content path: the AX page rect before and after, one window capture, cropped, no popup.
    assert.equal(state.captures.length, 1);
    assert.deepEqual(state.captures[0], { cgWindow: 70, chromePid: 42 });
    assert.equal(state.probes.length, 2, 'the AX page rect before and after the capture');
    assert.deepEqual(state.cg, ['windowstack', 'crop'], 'cropped to the page, nothing composed');
    assert.equal(state.shots[0].how, 'page-content');
    assert.equal(state.shots[0].popups, 0, 'the same-pid window above (another profile) is not composed in');
    const sc = (await readFile(SC_LOG, 'utf8')).trim().split('\n');
    assert.equal(sc.length, 1, 'one screencapture, of the target window only');
    assert.match(sc[0], /-l 70 /);
    assert.ok(!log.includes('info'), `no chromeInfo (Apple Event) after the no-answer: ${log.join(', ')}`);
    assert.equal(state.disposed, 1, 'the capture folder is released');
    // Not a page read for bookkeeping.
    assert.equal(idx.__shotsForTests().has(10), false, 'no SHOTS record or text ids for click_at');
    assert.ok(!applied.includes('read'), `the ledger saw a read: ${applied.join(', ')}`);
    assert.equal(proofs, 0, 'a screen read is no hand-off read proof');
    // Goal 6: the activity row.
    assert.equal(r.row.tool, 'read_page');
    assert.equal(r.row.ok, true);
    assert.equal(r.row.readTier, 'screen_no_answer');
  } finally { ledger.apply = apply; cont.readDone = readDone; }
});

await add('goal3-ocr-not-ready', async () => {
  await world({ silent: true, capMs: 50, ocr: 'pending' });
  await proveWindow();
  const r = await run('read_page', { tab: 10 });
  assert.equal(r.isError, false, r.text);
  assert.match(r.text, /本地识字 8 秒内没有完成，这次没有文字结果。/);
  assert.doesNotMatch(r.text, /click_at/, 'no click_at promise: there is no screenshot record');
  assert.ok(r.image);
});

/* ------------------------------------------------------------ goal 4: no fallback possible */

function assertStop(r, cause) {
  assert.equal(r.isError, true, r.text);
  assert.equal(r.error?.code, 'cannot_check');
  assert.equal(r.error?.inputDelivery, 'not_sent');
  assert.match(r.text, /Chrome \d+(\.\d)? 秒内没有回应/);
  assert.match(r.text, /未取得可用的页面读取结果/);
  assert.match(r.text, cause);
  assert.match(r.text, NEXT);
  assert.doesNotMatch(r.text, NO_TOOL_ADVICE);
  assert.equal(r.row.ok, false); assert.equal(r.row.readTier, undefined);
  assert.equal(r.image, null);
}

await add('goal4-no-known-window', async () => {
  await world({ silent: true, capMs: 50 });
  const r = await run('read_page', { tab: 10 });
  assertStop(r, /没有这个标签仍然有效的窗口记录/);
  assert.equal(state.captures.length, 0);
  assert.equal(evals().length, 1);
});

await add('goal4-screen-locked', async () => {
  await world({ silent: true, capMs: 50 });
  await proveWindow();
  state.displays = { ok: true, locked: true, displaysAsleep: false, displays: [{ id: 1 }] };
  assertStop(await run('read_page', { tab: 10 }), /屏幕锁着/);
  assert.equal(state.captures.length, 0);
});

await add('goal4-displays-asleep-not-woken', async () => {
  await world({ silent: true, capMs: 50 });
  await proveWindow();
  state.displays = { ok: true, locked: false, displaysAsleep: true, displays: [] };
  assertStop(await run('read_page', { tab: 10 }), /显示器未亮/);
  assert.equal(state.captures.length, 0);
  assert.ok(!log.some(e => /wake|awake/.test(e)), log.join(', '));
});

await add('a3-no-page-rect-no-whole-window', async () => {
  // r2 (A3): the AX page rect cannot be proven: the stop, and nothing is captured (no whole-window fallback).
  await world({ silent: true, capMs: 50, axFails: new bridge.BridgeError('ax_probe_failed', '❌ 无法及时确认原生控件状态') });
  await proveWindow();
  assertStop(await run('read_page', { tab: 10 }), /无法确认网页内容区域或截图失败（ax_probe_failed）/);
  assert.deepEqual(state.cg, [], 'no window stack read, no capture');
  assert.equal(await readFile(SC_LOG, 'utf8').catch(() => ''), '', 'screencapture never ran');
});

await add('goal4-blocked-tab-keeps-its-stop', async () => {
  await world({ silent: true, capMs: 50 });
  await proveWindow();
  idx.__blocksForTests().set(10, { kind: 'challenge', site: 'shop.test', url: URL_A, since: Date.now(), toldAt: Date.now() });
  assertStop(await run('read_page', { tab: 10 }), /人机检查或交接/);
  assert.equal(state.captures.length, 0, 'no fallback for a tab with a recorded human check');
});

await add('a1-pending-continuation-no-fallback', async () => {
  // r2 (A1): wait_for_user's observation ended (HANDOFFS and its BLOCKS gone) but the user has not clicked Continue.
  await world({ silent: true, capMs: 50 });
  await proveWindow();
  idx.__continuationForTests().store.begin({ tabId: 10, token: 'fastread1-a1' });
  assertStop(await run('read_page', { tab: 10 }), /人机检查或交接/);
  assert.equal(state.captures.length, 0);
});

await add('a1-handoff-begun-during-capture', async () => {
  // r2 (A1): a hand-off begun while the picture was taken or read: checked again before the reply; the image is dropped.
  await world({ silent: true, capMs: 50 });
  await proveWindow();
  state.onOcr = () => { idx.__continuationForTests().store.begin({ tabId: 10, token: 'fastread1-a1b' }); };
  assertStop(await run('read_page', { tab: 10 }), /人机检查或交接/);
  assert.equal(state.captures.length, 1);
  assert.equal(state.disposed, 1, 'the capture is released');
});

await add('a2-record-dropped-during-capture', async () => {
  // A listing (or a close) drops the record while the picture is read: the image is dropped, the stop says why.
  await world({ silent: true, capMs: 50 });
  await proveWindow();
  state.onOcr = () => { idx.__readIdentForTests().delete(10); };
  assertStop(await run('read_page', { tab: 10 }), /截图期间这个标签的窗口记录已失效/);
  assert.equal(state.disposed, 1);
});

await add('goal3-cancel-stops', async () => {
  await world({ silent: true, capMs: 50 });
  await proveWindow();
  const ac = new AbortController();
  state.onDisplays = () => ac.abort();   // the user stops the call while the screen state is read, before the capture
  const r = await run('read_page', { tab: 10 }, { signal: ac.signal });
  assert.equal(r.isError, true, r.text);
  assert.equal(r.error?.code, 'cancelled');
  assert.equal(state.captures.length, 0, 'a cancelled call captures nothing');
});

/* ------------------------------------------------------------ A2 / B6: the identity follows the tab */

const ident = () => idx.__readIdentForTests().get(10);
await add('a2-listing-shows-tab-moved', async () => {
  await world();
  await proveWindow();
  state.listing = { ok: true, chromePid: 42, windows: [
    { id: 7, index: 1, minimized: false, mode: 'normal', tabs: [{ id: 11, url: URL_A, title: 't11', active: true }] },
    { id: 8, index: 2, minimized: false, mode: 'normal', tabs: [{ id: 10, url: URL_A, title: 't10', active: true }] }] };
  const l = await run('list_tabs', {});
  assert.equal(l.isError, false, l.text);
  assert.equal(ident(), undefined, 'the tab is in window 8 now: the window-7 record is gone');
  state.silent = true; state.capMs = 50;
  assertStop(await run('read_page', { tab: 10 }), /没有这个标签仍然有效的窗口记录/);
  assert.equal(state.captures.length, 0);
});

await add('a2-listing-shows-tab-gone-or-other-chrome', async () => {
  await world();
  await proveWindow();
  state.listing = { ok: true, chromePid: 42, windows: [{ id: 7, index: 1, minimized: false, mode: 'normal', tabs: [{ id: 11, url: URL_A, title: 't11', active: true }] }] };
  await run('list_tabs', {});
  assert.equal(ident(), undefined, 'a tab missing from a complete listing loses its record');
  await world();
  await proveWindow();
  state.listing = { ok: true, chromePid: 43, windows: [{ id: 7, index: 1, minimized: false, mode: 'normal', tabs: [{ id: 10, url: URL_A, title: 't10', active: true }] }] };
  await run('list_tabs', {});
  assert.equal(ident(), undefined, 'another Chrome process: the record is gone');
  await world();
  await proveWindow();
  await run('list_tabs', {});
  assert.ok(ident(), 'the same tab in the same window keeps its record');
});

await add('a2-read-shows-tab-moved', async () => {
  // A successful page eval reporting the tab in another window drops the record (the eval observer).
  await world();
  await proveWindow();
  state.winOf = { 10: 8 };
  await idx.readPage({ tab: 10, full: true });
  assert.equal(ident(), undefined);
});

await add('b6-gone-tab-cleanup', async () => {
  // no_such_tab from a page eval, outside any tool call (the observer alone, no goneTabNote).
  await world();
  await proveWindow();
  state.evalHook = () => new bridge.BridgeError('no_such_tab', 'fixture: tab 10 is gone');
  await assert.rejects(idx.readPage({ tab: 10, full: true }), e => e.code === 'no_such_tab');
  assert.equal(ident(), undefined, 'the eval observer dropped it');
  // A tool call whose no_such_tab comes from an entry that is not observed (the dialog probe): goneTabNote drops it.
  await world();
  await proveWindow();
  idx.__setBridgeForTests({ pageDialog: async () => { throw new bridge.BridgeError('no_such_tab', 'fixture: tab 10 is gone'); } });
  const r = await run('read_page', { tab: 10 });
  assert.equal(r.error?.code, 'no_such_tab', r.text);
  assert.equal(ident(), undefined, 'goneTabNote dropped it');
});

await add('b6-refused-close-keeps-window', async () => {
  await world();
  await proveWindow();
  // close_tab of a tab that is not this agent's is refused: the tab is still there, so is its record.
  const r = await run('close_tab', { tab: 10 });
  assert.equal(r.isError, true, r.text);
  assert.ok(ident(), 'a refused close keeps the record');
  // Bounded: at most 32 tabs remembered, the least recently proven dropped first.
  for (let id = 100; id < 140; id++) await run('screenshot', { tab: id });
  const ids = [...idx.__readIdentForTests().keys()];
  assert.equal(ids.length, 32);
  assert.deepEqual([ids[0], ids.at(-1)], [108, 139]);
});

/* ------------------------------------------------------------ goal 5: breaker */

await add('goal5-breaker', async () => {
  await world({ silent: true, capMs: 0 });
  await proveWindow();
  const r1 = await run('read_page', { tab: 10 });
  assert.equal(r1.row.readTier, 'screen_no_answer');
  const r2 = await run('read_page', { tab: 10 });
  assert.equal(r2.row.readTier, 'screen_no_answer');
  state.silent = false;
  const r3 = await run('read_page', { tab: 10, full: true });
  assert.equal(r3.isError, false, r3.text);
  const r4 = await run('read_page', { tab: 10, full: true });
  assert.equal(r4.isError, false, r4.text);
  assert.deepEqual(evals(), ['eval read 8000', 'eval read 4000', 'eval read 4000', 'eval read 8000'],
    'after a no-answer the next reads probe for 4 s; the first answered eval resets it');
  // The window lasts 60 s.
  idx.__readBreakerForTests().at = Date.now() - 61_000;
  log = [];
  await run('read_page', { tab: 10, full: true });
  assert.deepEqual(evals(), ['eval read 8000']);
});

await add('b7-crash-is-no-answer-evidence', async () => {
  // r2 (B7): armed, then the helper crashes (chromectl_failed, not the parent timer): not Chrome's answer, still armed.
  await world({ silent: true, capMs: 0 });
  await proveWindow();
  await run('read_page', { tab: 10 });
  state.silent = false;
  state.evalHook = () => Object.assign(new bridge.BridgeError('chromectl_failed', 'fixture: helper crashed'), { exitCode: 1 });
  await run('read_page', { tab: 10, full: true });
  state.evalHook = null;
  log = [];
  await run('read_page', { tab: 10, full: true });
  assert.deepEqual(evals(), ['eval read 4000'], 'a crash did not disarm the breaker');
});

await add('b7-older-answer-does-not-disarm', async () => {
  // Read A starts (slow, will answer), read B starts later and gets no answer (arms); A's late answer must not disarm.
  await world({ capMs: 0 });
  await proveWindow();
  let n = 0;
  state.evalHook = async () => {
    const k = ++n;
    if (k === 1) { await sleep(150); return null; }   // A: answers after B's no-answer
    if (k === 2) return noAnswer(8000);               // B
    return null;
  };
  const a = run('read_page', { tab: 10, full: true });
  await sleep(20);
  const b = await run('read_page', { tab: 10 });
  assert.equal(b.row.readTier, 'screen_no_answer');
  assert.equal((await a).isError, false);
  state.evalHook = null;
  log = [];
  await run('read_page', { tab: 10, full: true });
  assert.deepEqual(evals(), ['eval read 4000'], 'the older read\'s late answer left the breaker armed');
});

await add('b7-older-no-answer-does-not-arm', async () => {
  // Read A starts and gets no answer late; read B started after it answered first: A's stale silence must not arm.
  await world({ capMs: 0 });
  await proveWindow();
  let n = 0;
  state.evalHook = async () => {
    const k = ++n;
    if (k === 1) { await sleep(150); return noAnswer(8000); }   // A: silent, reported after B's answer
    return null;                                                 // B: answers at once
  };
  const a = run('read_page', { tab: 10 });
  await sleep(20);
  assert.equal((await run('read_page', { tab: 10, full: true })).isError, false);
  await a;
  state.evalHook = null;
  log = [];
  await run('read_page', { tab: 10, full: true });
  assert.deepEqual(evals(), ['eval read 8000'], 'a stale no-answer armed the breaker');
});

await add('goal5-probe-env-and-wall-time', async () => {
  await world({ silent: true });
  await proveWindow();
  process.env.CHROME_BRIDGE_READ_EVAL_MS = '600';
  process.env.CHROME_BRIDGE_READ_PROBE_MS = '100';
  await run('read_page', { tab: 10 });
  const t0 = Date.now();
  for (let i = 0; i < 3; i++) await run('read_page', { tab: 10 });
  const ms = Date.now() - t0;
  assert.deepEqual(evals(), ['eval read 600', 'eval read 100', 'eval read 100', 'eval read 100']);
  assert.ok(ms < 1500, `three looped reads took ${ms} ms with a 100 ms probe`);
});

/* ------------------------------------------------------------ goal 6: the row field is a closed set */

await add('goal6-row-field-closed', async () => {
  const base = { tool: 'read_page', ok: true };
  assert.equal(S.activityRecord({ ...base, readTier: 'screen_no_answer' }).readTier, 'screen_no_answer');
  assert.equal('readTier' in S.activityRecord({ ...base, readTier: 'screen' }), false);
  assert.equal('readTier' in S.activityRecord({ ...base, readTier: 'https://shop.test/secret' }), false);
  assert.equal('readTier' in S.activityRecord({ ...base, ok: false, readTier: 'screen_no_answer' }), false, 'only a served read');
});

await rm(tmp, { recursive: true, force: true });
console.log(`\n${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
process.exit(0);
