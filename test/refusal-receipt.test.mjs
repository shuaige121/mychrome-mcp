#!/usr/bin/env node
/* TRIM1 (problems-20261101, contracts-batch6.md TRIM1): one compact refusal renderer (src/receipt.js), wired into the
 * persist() focus facts, the final catch's appenders, the stale-key ledger, the queue narration and the user notice.
 * Kinds:
 *   new   fails on 5a30ace (src/index.js from 5a30ace, src/receipt.js absent): the compact form and the budgets.
 *   fact  one mandatory fact of a refusal or notice (what stopped, tab, sent / not_sent / unknown, side effects already
 *         done, next step): each is RED under its own targeted mutation in runs/TRIM1/rerun.sh; may pass on 5a30ace.
 *   kept  success receipts unchanged; no page text.
 * Budgets: an ordinary refusal ≤ 600 characters, the composite (focus + popup + stale key + interrupted plan) ≤ 1,000;
 * the notice ≤ 120 zh / 240 en, with a popup action or a stale-key release ≤ 240 / 480. Size alone proves nothing: each
 * fact has its own assertion and mutation.
 * Production callTool with a fake bridge (as test/stuck-key-clear.test.mjs): the real bridge.activateChrome turns the fake
 * helper's activation reply (popup facts included) into the result; the stale-key ledger runs on fake hold replies. The
 * queue case holds the real input lock (src/lock.js) from a child process. Nothing reaches Chrome, the helper or the screen.
 * TRIM1_CASE=<name>[,…] runs those cases; TRIM1_SHOW=1 prints every reply; `size` lines are the report's before/after. */
import './isolate-settings.mjs';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';

const tmp = await mkdtemp(path.join(os.tmpdir(), 'cb-trim1-'));
for (const k of Object.keys(process.env)) if (/^(CLAUDE_CODE_|KITTY_)/.test(k) || k === 'CLAUDECODE') delete process.env[k];
Object.assign(process.env, {
  HOME: path.join(tmp, 'home'), TMPDIR: tmp,
  CHROME_BRIDGE_TAB_DIR: path.join(tmp, 'tabs'), CHROME_BRIDGE_LOCK: path.join(tmp, 'lock', 'input.lock'),
  CHROME_BRIDGE_AGENT_STATE: path.join(tmp, 'agent-window.json'), CHROME_BRIDGE_NOTIFY: '0', CHROME_BRIDGE_AGENT_NAME: 'trim1-test',
  CHROME_BRIDGE_HABITS: 'off', CHROME_BRIDGE_MENUBAR: '0', CHROME_BRIDGE_LANG: 'zh', CHROME_BRIDGE_WARM: '0',
});
for (const k of ['MYCHROME_FOCUS_BACKEND', 'MYCHROME_FOCUS_CARBON_FLAG', 'MYCHROME_FOCUS_RERAISE', 'CHROME_BRIDGE_RETRY_MAX_MS',
  'CHROME_BRIDGE_CALL_BUDGET_MS', 'CHROME_BRIDGE_IDLE_S', 'CHROME_BRIDGE_IDLE_MAX_MS', 'CHROME_BRIDGE_TAKEOVER', 'CHROME_BRIDGE_UI_LANG',
  'CHROME_BRIDGE_TIMING_DETAIL', 'CHROME_BRIDGE_CLICK_DIAGNOSTICS', 'CGEVENT_DRYRUN', 'CGEVENT_BIN']) delete process.env[k];
await mkdir(path.join(tmp, 'lock'));
await mkdir(process.env.HOME);
await writeFile(process.env.CHROME_BRIDGE_AGENT_STATE, JSON.stringify({ byProfile: { Default: { windowId: 7, name: 'Me' } } }));

const idx = await import('../src/index.js');
const bridge = await import('../src/bridge.js');
const T = await import('../src/tabs.js');
const S = await import('../src/settings.js');
// Absent on 5a30ace: the pure cases then fail on their own lines.
let R = null;
try { R = await import('../src/receipt.js'); } catch { R = null; }
const ACTIVITY = process.env.CHROME_BRIDGE_ACTIVITY;
const ONLY = process.env.TRIM1_CASE ? process.env.TRIM1_CASE.split(',') : null;
const SHOW = process.env.TRIM1_SHOW === '1';
const sleep = ms => new Promise(r => setTimeout(r, ms));
idx.__recordForTests(true);
idx.__notifyForTests({ send: () => {}, everyMs: 60_000 });   // no real notification can leave this file

const AGENT_LINE = typeof idx.FOCUS_AGENT_LINE === 'string' ? idx.FOCUS_AGENT_LINE : '\u0000no FOCUS_AGENT_LINE';
const TITLE = 'Private fixture title 7f3a', URL_ = 'https://private-fixture.invalid/secret-path-7f3a';
const sizes = [];
const size = (family, text) => { sizes.push(`size ${family} ${text.length}`); return text.length; };
const count = (t, s) => t.split(s).length - 1;
/** r1 A2: how many times a reply attributes itself to tab 10 (the builder's 「标签 10」 or the renderer's 「tab=10」). */
const tabRefs = t => (t.match(/标签 10(?!\d)|tab=10(?!\d)/g) || []).length;
const oneTab = (t, label) => assert.equal(tabRefs(t), 1, `${label}: the tab is not attributed exactly once: ${t}`);

/* ------------------------------------------------------------ fixture */

const BOUNDS = { left: 0, top: 0, width: 1200, height: 900 };
const SENT = ['activate_tab', 'activate_index', 'activate_main', 'activate_raise', 'activate_app']
  .map((stage, i) => ({ sequence: i + 1, stage, entered: true, delivery: 'sent', acknowledged: true }));
const own = id => ({ epoch: 1, operationId: id, chromePid: 42, windowId: 7, tabId: 10, cgWindow: state.cg, url: state.urls[10], title: TITLE });
const confirmed = (extra = {}) => id => ({ ok: true, inputDelivery: 'sent', stages: SENT, ...own(id), bounds: { ...BOUNDS }, tabActive: true,
  minimized: false, windowIndex: 1, frontmost: 'Google Chrome', frontmostPid: 42, waitedMs: 0, targetOnTop: true, keyWindowIsTarget: true,
  frontmostChanged: false, prevFrontPutBack: false,
  geometry: { mode: 'fit-current', beforeBounds: { ...BOUNDS }, displayId: 1, branch: 'usable', changed: false, possiblyChanged: false }, ...extra });
/** A helper refusal before any write, with no focus sample. */
const refused = code => id => ({ ok: false, error: code, stage: 'activate_tab', inputDelivery: 'not_sent', stages: [], epoch: 1, operationId: id });
const OTHER_APP = { frontmost: 'Terminal', frontmostPid: 555 };
const POPUP = {
  allowed: { popupKind: 'permission', popupAction: 'allow', popupDelivery: 'sent', popupResult: 'cleared', popupWindow: 50 },
  remains: { popupKind: 'permission', popupAction: 'allow', popupDelivery: 'sent', popupResult: 'remains', popupWindow: 50, targetOnTop: false,
    focusBlocker: { owner: 'Google Chrome', pid: 42, layer: 0, width: 320, height: 160 } },
};
const NAMES = { 0: 'A', 1: 'S' };
function reading() {
  const kb = state.kb, now = Date.now();
  const codes = [...kb.stale].sort((a, b) => a - b);
  const keyIdle = Math.max(0, (now - kb.lastAt) / 1000);
  return { ok: true, idle: keyIdle, clickIdle: 100, keyIdle, keyAt: kb.lastAt, held: codes.map(c => NAMES[c]), heldCodes: codes };
}
let state, log, cgN = 300;
const note = e => log.push(e);
const target = id => ({ tabId: id, windowId: 7, chromePid: 42, cgWindow: state.cg, tabActive: true, minimized: false,
  bounds: { ...BOUNDS }, url: state.urls[id], title: TITLE });
function page(kind, vars, tab) {
  const t = target(tab == null ? 10 : Number(tab));
  if (kind === 'locate' && state.locate) return { ...page('locate-default', vars, tab), ...state.locate(t) };
  if (kind === 'locate-default') kind = 'locate';
  if (kind === 'block') return { ok: true, blocked: null, target: t };
  if (kind === 'locate') return { bounds: t.bounds, view: { innerWidth: 1200, innerHeight: 800, outerWidth: 1200, outerHeight: 900 },
    aim: { x: 100, y: 112 }, rect: { x: 10, y: 100, width: 200, height: 24 }, visible: { x: 10, y: 100, width: 200, height: 24 },
    hitOk: true, chain: [], tag: 'button', target: t };
  if (kind === 'ack') return { ok: true, armed: true, target: t };
  if (kind === 'native-select') return { ok: true, nativeSelect: false, hasFocus: true, target: t };
  throw new Error(`unexpected page script ${kind}`);
}
function fakeBridge() {
  const fake = Object.fromEntries(idx.__bridgeKeysForTests().map(k => [k, async () => { throw new Error(`B.${k} reached in trim1 test`); }]));
  return Object.assign(fake, {
    pageDialog: async () => ({ ok: true, open: false }),
    keepAwake: () => () => {},
    ensureScreenAwake: async () => ({ locked: false, displays: 1, woke: false }),
    axInput: async () => ({ ok: true, frontmost: true, windowMatches: true, nodeFound: true, documentToken: 'doc1', focusedDocumentToken: 'doc1',
      menuOpen: false, nativeMenuOpen: false, nativePopup: false }),
    pageScript: async (kind, vars = {}) => `fakePage(${JSON.stringify(kind)}, ${JSON.stringify(vars)})`,
    evalInPage: async (src, tab) => JSON.parse(vm.runInNewContext(src, { fakePage: (k, v) => JSON.stringify(page(k, v, tab)) })),
    pageContentRect: async () => ({ ok: false }),
    chromeInfo: async tab => target(tab == null ? 10 : Number(tab)),
    listTabs: async () => ({ ok: true, frontmost: 'Google Chrome', chromePid: 42, windows: [{ id: 7, index: 1, minimized: false, mode: 'normal',
      tabs: [{ id: 10, url: state.urls[10], title: TITLE, active: true }] }] }),
    openInputSession: async () => {
      let held = false;
      return {
        get interrupted() { return null; },
        request: async req => {
          note(`session ${req.op}`);
          if (req.op === 'hold') {
            if (req.clearStuck) {
              if (state.loseHoldReply) {   // the helper acted, its reply never came (a timeout after a confirmed stop)
                throw Object.assign(new bridge.BridgeError('session_timeout', '❌ 鼠标键盘助手 30 秒没有回应（hold）。已让它停止，并收到了确认。'),
                  { inputDelivery: 'not_sent', helperStop: 'ack' });
              }
              const keys = req.clearStuck.keys.map(k => ({ key: k, posted: true, held: !!state.clearFails }));
              if (state.clearFails) return { ok: false, error: 'input_stuck', stuckKeyClear: 'still_held', stuckKeys: keys };
              state.kb.stale.clear(); state.kb.lastAt = Date.now();
              held = true;
              return { ok: true, epoch: 1, pointer: { x: 10, y: 20 }, heldAt: Date.now(), stuckKeyClear: 'cleared', stuckKeys: keys };
            }
            held = true;
            return { ok: true, epoch: 1, pointer: { x: 10, y: 20 }, heldAt: Date.now() };
          }
          if (req.op === 'recordNativeScene') return { ok: true, epoch: 1, restoreToken: 'r'.repeat(64) };
          if (req.op === 'nativeChrome' && req.intent?.kind === 'activate') {
            state.activations++;
            return state.activation(req.operationId, state.activations);
          }
          if (req.op === 'veil') return { ok: true, held, takeover: { active: held } };
          if (req.op === 'wheel') { state.wheels++; state.inputs.push('wheel'); return { ok: true, epoch: 1, sent: req.notches, postedInput: req.notches }; }
          if (['click', 'key', 'type', 'paste', 'move'].includes(req.op)) state.inputs.push(req.op);
          return { ok: true, epoch: 1, operationId: req.operationId, stages: [], inputDelivery: req.op === 'nativeChrome' ? 'sent' : undefined,
            inputMonitor: true, takeover: { active: held }, ...(req.op === 'warp' ? { verified: true, warped: req.to } : {}) };
        },
        close: async () => { note('session close'); held = false; return { ok: true, takeover: { active: false, swallowedKeys: 0, swallowedPointer: 0 } }; },
      };
    },
    snapshotScene: async () => ({ appPid: 99, chromeWindow: 7, chromeTab: 10 }),
    restoreScene: async (_scene, options) => { await options.native({ kind: 'restoreScene' }, { policy: 'restore' }); return { ok: true, appFrontmost: true }; },
    activateChrome: bridge.activateChrome,
    selectTab: async (id, o) => { await o.native({ kind: 'selectTab', tabId: id, windowId: o.windowId }); return { ok: true, ...target(id), changed: false }; },
    openNavigationObserver: async () => ({ startedAt: Date.now(), untouched: async () => true, close: async () => {} }),
    cgevent: async args => {
      if (args[0] === 'displays') return { displays: [] };
      if (args[0] === 'mousepos') return { x: 10, y: 20 };
      if (args[0] === 'windowsat') return { windows: [] };
      if (args[0] === 'windowstack') return { ok: false };
      if (args[0] !== 'idle') throw new Error(`B.cgevent ${args[0]} reached in trim1 test`);
      return reading();
    },
  });
}
async function world(o = {}) {
  for (const t = Date.now(); idx.__taskHoldForTests() && Date.now() - t < 3000;) await sleep(20);
  idx.__resetPanelTaskForTests(); idx.__resetLedgerForTests(); idx.__resetNativeTargetsForTests(); idx.__resetShotsForTests();
  idx.__setTakeoverForTests(true);
  idx.__setRetryForTests({ maxMs: 20_000, pauseMs: 10 });
  S.writeSettings({ inputMode: 'auto', inputSpeed: 1 });
  const { stale = [], restMs = 100_000, ...rest } = o;
  // A fresh CG window number per case: no geometry verdict of an earlier case carries over.
  state = { urls: { 10: 'https://shop.test/form' }, cg: ++cgN, activations: 0, activation: confirmed(), clearFails: false, loseHoldReply: false,
    locate: null, wheels: 0, inputs: [], kb: { stale: new Set(stale), lastAt: Date.now() - restMs }, ...rest };
  log = [];
  idx.__setBridgeForTests(fakeBridge());
  await T.registerTab(10, state.urls[10], { windowId: 7, agentName: 'trim1-test' });
  await rm(ACTIVITY, { force: true });
}
async function run(name, args, label = name) {
  const r = await idx.callTool({ params: { name, arguments: args } }, {});
  const rows = (await readFile(ACTIVITY, 'utf8').catch(() => '')).split('\n').filter(Boolean).map(l => JSON.parse(l));
  const text = r.content.filter(c => c.type === 'text').map(c => c.text).join('\n');
  if (SHOW) console.log(`--- ${label} [${text.length} chars]\n${text}\nrow: ${JSON.stringify(rows.at(-1) ?? null)}`);
  return { text, isError: !!r.isError, error: r.structuredContent?.error || null, row: rows.at(-1) ?? null, inputs: [...state.inputs] };
}
/** No page text: the planted title and URL never reach a refusal. */
function clean(t, label) {
  assert.equal(t.includes(TITLE), false, `${label}: the page title reached the reply: ${t}`);
  assert.equal(/private-fixture|secret-path/.test(t), false, `${label}: the planted URL reached the reply: ${t}`);
}
/** The NOTICE1 notifications of one run (the stub is the only sender), in the UI language given. */
async function withNotices(lang, fn) {
  const sends = [];
  idx.__notifyForTests({ send: text => sends.push(text), everyMs: 60_000, enabled: true });
  process.env.CHROME_BRIDGE_UI_LANG = lang;
  try { return { r: await fn(), sends }; }
  finally { delete process.env.CHROME_BRIDGE_UI_LANG; idx.__notifyForTests({ send: () => {}, everyMs: 60_000 }); }
}
const below = { aim: { x: 100, y: 2000 }, rect: { x: 10, y: 1988, width: 200, height: 24 }, visible: null, hitOk: false,
  chain: [{ document: true, clip: { x: 0, y: 0, width: 1200, height: 800 }, scrollableY: true, scrollTop: 0, maxTop: 5000, sig: 'doc',
    wheel: { down: { x: 600, y: 400 }, up: { x: 600, y: 400 } } }] };

const cases = [];
const add = (kind, name, label, fn) => cases.push({ kind, name, label, fn });
const evidence = [];
const NOT_SENT = '没有发送点击或按键';
const SCOPE = '回复里说没有发送的，指这次要做的点击或按键。';

/* ------------------------------------------------------------ agent-facing refusals (production callTool) */

add('new', 'focus-not-sent', 'a tagged activation refusal whose sentence names neither the tab nor the front app (the helper refused before any write): the tab, "nothing sent" once, the front app, the failed check, the input state and FOCUS_AGENT_LINE once; ≤ 600', async () => {
  await world({ activation: refused('focus_unconfirmed') });
  const r = await run('press_key', { tab: 10, key: 'enter' });
  const t = r.text, n = size('focus-not-sent', t);
  evidence.push(`focus-not-sent: ${r.error?.code}; ${n} chars`);
  assert.equal(r.error?.code, 'focus_unconfirmed', t);
  assert.deepEqual(r.inputs, []);
  assert.ok(t.includes('tab=10：'), `the tab is not named: ${t}`);
  oneTab(t, 'focus-not-sent');
  assert.equal(count(t, NOT_SENT), 1, `"nothing sent" not exactly once: ${t}`);
  assert.ok(t.includes('最前面的 App：未知（这次检查没有读取前台 App）'), `the front app is not stated: ${t}`);
  assert.ok(t.includes('未通过的检查：无法确定是哪一项。'), `the failed check is not stated: ${t}`);
  assert.equal(count(t, AGENT_LINE), 1, `FOCUS_AGENT_LINE not exactly once: ${t}`);
  assert.ok(n <= 600, `${n} chars`);
  clean(t, 'focus-not-sent');
});

add('new', 'focus-said', 'a tagged refusal whose sentence already names the tab, the front app and "nothing sent" (another app in front): the failed check and the input state in one line, nothing repeated, FOCUS_AGENT_LINE once; ≤ 600', async () => {
  await world({ activation: confirmed(OTHER_APP) });
  const r = await run('press_key', { tab: 10, key: 'enter' });
  const t = r.text, n = size('focus-said', t);
  evidence.push(`focus-said: ${r.error?.code}; ${n} chars`);
  assert.equal(r.error?.code, 'activate_unconfirmed', t);
  assert.deepEqual(r.inputs, []);
  assert.ok(t.includes('\n未通过的检查：另一个 App 在最前面。本次检查未检测到键盘或鼠标输入。\n'), `check and input state not one line: ${t}`);
  assert.equal(count(t, '最前面的 App：'), 1, `the front app repeated: ${t}`);
  assert.equal(count(t, NOT_SENT), 1, `"nothing sent" repeated: ${t}`);
  assert.equal(t.includes('tab=10：'), false, `the tab repeated after the sentence named it: ${t}`);
  oneTab(t, 'focus-said');
  assert.ok(t.indexOf('未通过的检查') < t.indexOf('本次检查未检测到') && t.indexOf('本次检查未检测到') < t.indexOf(AGENT_LINE), `order: ${t}`);
  assert.equal(count(t, AGENT_LINE), 1, `FOCUS_AGENT_LINE not exactly once: ${t}`);
  assert.equal(r.row?.inputDelivery, 'not_sent');
  assert.ok(n <= 600, `${n} chars`);
  clean(t, 'focus-said');
});

add('new', 'focus-partial', 'a tagged refusal after preparation input (one wheel posted): the partial-input sentence in the facts line, never "nothing sent", one agent line only (FOCUS_AGENT_LINE); ≤ 600', async () => {
  await world({ locate: t => (state.wheels ? { bounds: { ...t.bounds, left: 300 } } : below) });
  const r = await run('click', { tab: 10, marker: 1 });
  const t = r.text, n = size('focus-partial', t);
  evidence.push(`focus-partial: ${r.error?.code}; inputs ${r.inputs}; ${n} chars`);
  assert.equal(r.error?.code, 'window_changed', t);
  assert.ok(r.inputs.includes('wheel'), `the wheel was not reached: ${r.inputs}`);
  assert.ok(t.includes(R?.PARTIAL ?? '这次已经发出了部分输入，先 read_page 看页面现状再决定是否重做。'), `the partial-input sentence is missing: ${t}`);
  assert.equal(t.includes(NOT_SENT), false, `claims nothing was sent after a wheel: ${t}`);
  assert.equal(count(t, '给 agent：'), 1, `more than one agent line: ${t}`);
  oneTab(t, 'focus-partial');
  assert.equal(count(t, AGENT_LINE), 1, `FOCUS_AGENT_LINE not exactly once: ${t}`);
  assert.ok(n <= 600, `${n} chars`);
  clean(t, 'focus-partial');
});

add('fact', 'focus-no-cg-window', 'r1 A2 (a regression of TRIM1 r0, not of 5a30ace: the base never added a tab): the activation reports no CG window: the builder\'s sentence names the tab (said false: it names neither the front app nor "nothing sent"), so the tab is attributed exactly once; the front app and "nothing sent" once each; ≤ 600', async () => {
  await world({ activation: confirmed({ cgWindow: null }) });
  const r = await run('press_key', { tab: 10, key: 'enter' });
  const t = r.text, n = size('focus-no-cg-window', t);
  evidence.push(`focus-no-cg-window: ${r.error?.code}; ${n} chars`);
  assert.equal(r.error?.code, 'no_cg_window', t);
  assert.deepEqual(r.inputs, []);
  oneTab(t, 'focus-no-cg-window');
  assert.equal(count(t, '最前面的 App：'), 1, `the front app not exactly once: ${t}`);
  assert.equal(count(t, NOT_SENT), 1, `"nothing sent" not exactly once: ${t}`);
  assert.equal(count(t, AGENT_LINE), 1, t);
  assert.ok(n <= 600, `${n} chars`);
  clean(t, 'focus-no-cg-window');
});

add('new', 'persist-unknown', 'r1 A1, the production persist (src/index.js, in a vm): a tagged activation refusal whose requested-input delivery is unknown (no guard ledger) says so explicitly — never "nothing sent", never the partial sentence — names the tab once, and keeps FOCUS_AGENT_LINE', async () => {
  const SOURCE = await readFile(new URL('../src/index.js', import.meta.url), 'utf8');
  const fn = name => { const a = SOURCE.search(new RegExp(`(?:async )?function ${name}\\(`)); assert.ok(a >= 0, name); return SOURCE.slice(a, SOURCE.indexOf('\n}', a) + 2); };
  const konst = name => { const a = SOURCE.indexOf(`const ${name} =`); assert.ok(a >= 0, name); return SOURCE.slice(a, SOURCE.indexOf(';\n', a) + 1); };
  class BridgeError extends Error { constructor(code, message) { super(message); this.code = code; } }
  const store = { target: 10 };
  const c = vm.createContext({ BridgeError, Error, Object, Array, Set, Number, Math, Date, JSON, Promise, RECEIPT: R,
    process: { env: {} }, CALL: { getStore: () => store }, RETRY: { maxMs: 600_000, few: 3, pauseMs: 1 }, USER_IDLE_MAX_WAIT_MS: 60_000,
    sleep: async () => {}, cancelledError: () => new BridgeError('cancelled', 'cancelled'), userIdleS: () => 0 });
  // TAKE8: persist no longer has idleForAttempt (no hands-off wait to lengthen between attempts).
  vm.runInContext(['RETRY_WAIT', 'RETRY_FEW', 'SECURE_WAIT_MS', 'AGENT_PARTIAL', 'FOCUS_AGENT_LINE'].map(konst).join('\n') +
    '\n' + fn('persist') + '\nglobalThis.persist = persist;', c);
  const e = await c.persist(async () => { throw Object.assign(new BridgeError('activate_failed', '❌ 鼠标键盘助手报错：activate_failed'),
    { activationRefusal: { reason: 'unknown', front: null, key: null, said: false, tab: 10 } }); }).catch(x => x);
  const t = e.message;
  if (SHOW) console.log(`--- persist-unknown [${t.length} chars]\n${t}`);
  size('persist-unknown', t);
  assert.equal(e.code, 'activate_failed', t);
  assert.equal(count(t, R?.UNKNOWN ?? '\u0000no UNKNOWN'), 1, `the unknown delivery is not stated once: ${t}`);
  assert.equal(t.includes('没有发送'), false, `claims nothing was sent with no ledger: ${t}`);
  assert.equal(t.includes(R?.PARTIAL ?? '这次已经发出了部分输入'), false, t);
  oneTab(t, 'persist-unknown');
  assert.equal(count(t, AGENT_LINE), 1, t);
});

add('fact', 'popup-then-focus', 'a Chrome permission prompt answered (Allow, sent), then another app in front: the Allow is stated as executed and not a page input, once; ≤ 600', async () => {
  await world({ activation: confirmed({ ...POPUP.allowed, ...OTHER_APP }) });
  const r = await run('press_key', { tab: 10, key: 'enter' });
  const t = r.text, n = size('popup-then-focus', t);
  evidence.push(`popup-then-focus: ${r.error?.code}; ${n} chars`);
  assert.equal(r.error?.code, 'activate_unconfirmed', t);
  assert.ok(t.includes('\n注意：这次调用已在 Chrome 的网站权限询问里选了「允许」（这一步已执行；它不是网页里的点击或按键）。'), `the executed Allow is not stated: ${t}`);
  assert.equal(count(t, '「允许」'), 1, `the Allow repeated: ${t}`);
  oneTab(t, 'popup-then-focus');
  assert.equal(r.row?.popupDelivery, 'sent'); assert.equal(r.row?.inputDelivery, 'not_sent');
  assert.ok(n <= 600, `${n} chars`);
  clean(t, 'popup-then-focus');
});

add('fact', 'popup-remains', 'Allow sent but a Chrome popup still covers the target (chrome_popup_remains, its own sentence states the Allow): no second statement of it; ≤ 600', async () => {
  await world({ activation: confirmed(POPUP.remains) });
  const r = await run('press_key', { tab: 10, key: 'enter' });
  const t = r.text, n = size('popup-remains', t);
  assert.equal(r.error?.code, 'chrome_popup_remains', t);
  assert.deepEqual(r.inputs, []);
  assert.ok(t.includes('已在 Chrome 的网站权限询问里选了「允许」（这一步已执行'), t);
  assert.equal(count(t, '「允许」'), 1, `the Allow repeated: ${t}`);
  oneTab(t, 'popup-remains');
  assert.ok(n <= 600, `${n} chars`);
});

add('fact', 'stuck-then-focus', 'a stale A released inside the hold, then another app in front: the release (stuckKeyCleared) and the scope of "nothing sent" in one line; ≤ 600', async () => {
  await world({ stale: [0], restMs: 31_000, activation: confirmed(OTHER_APP) });
  const r = await run('press_key', { tab: 10, key: 'enter' });
  const t = r.text, n = size('stuck-then-focus', t);
  evidence.push(`stuck-then-focus: ${r.error?.code}; ${n} chars`);
  assert.equal(r.error?.code, 'activate_unconfirmed', t);
  assert.ok(t.includes('\n注：这次调用里 MyChrome 只替卡住的键 A 各发了一次松开（stuckKeyCleared: A）；'), `the release is not stated: ${t}`);
  assert.ok(t.includes(SCOPE), `"nothing sent" is not scoped to the requested input: ${t}`);
  oneTab(t, 'stuck-then-focus');
  assert.equal(r.row?.stuckKeyCleared, 'A');
  assert.ok(n <= 600, `${n} chars`);
});

add('fact', 'stuck-lost-reply', 'the clearing hold\'s reply is lost: "may have been released (no reply)" and the scope; ≤ 600', async () => {
  await world({ stale: [0], restMs: 31_000, loseHoldReply: true });
  const r = await run('press_key', { tab: 10, key: 'enter' });
  const t = r.text, n = size('stuck-lost-reply', t);
  assert.equal(r.error?.code, 'session_timeout', t);
  assert.deepEqual(r.inputs, []);
  assert.ok(t.includes('\n注：这次调用里 MyChrome 可能已替卡住的键 A 发过一次松开（helper 没有回复，无法确认）；'), `the maybe-release is not stated: ${t}`);
  assert.ok(t.includes(SCOPE), t);
  assert.equal(tabRefs(t), 0, `a keyboard-level refusal (the hold's reply, not a tab) attributed to a tab: ${t}`);
  assert.ok(n <= 600, `${n} chars`);
});

add('fact', 'stuck-clear-fails', 'the key-up did not clear A (input_stuck): the user is asked to press A; the release stays stated in the error line (nothing suppresses it); ≤ 600', async () => {
  await world({ stale: [0], restMs: 31_000, clearFails: true });
  const r = await run('press_key', { tab: 10, key: 'enter' });
  const t = r.text, n = size('stuck-clear-fails', t);
  assert.equal(r.error?.code, 'input_stuck', t);
  assert.deepEqual(r.inputs, []);
  assert.match(t, /请用户按一下这个键再松开（「A」）/);
  assert.ok(t.includes('\n注：这次调用里 MyChrome 只替卡住的键 A 各发了一次松开，其中 A 仍显示按着；'), `the release line is missing: ${t}`);
  assert.equal(tabRefs(t), 0, `a keyboard-level refusal (a stuck key, not a tab) attributed to a tab: ${t}`);
  assert.ok(n <= 600, `${n} chars`);
});

add('new', 'composite', 'the composite refusal (open plan, stale A released, Allow sent, another app in front): every fact once — the stop, "nothing sent" scoped to the requested input, both side effects in one line, FOCUS_AGENT_LINE once, the kept plan and how to continue; ≤ 1,000', async () => {
  await world({ stale: [0], restMs: 31_000, activation: confirmed({ ...POPUP.allowed, ...OTHER_APP }) });
  await run('task_plan', { task: 'fixture job', return_focus: 'current' }, 'composite: task_plan');
  const r = await run('press_key', { tab: 10, key: 'enter' }, 'composite: press_key');
  const t = r.text, n = size('composite', t);
  evidence.push(`composite: ${r.error?.code}; ${n} chars`);
  assert.equal(r.error?.code, 'activate_unconfirmed', t);
  assert.deepEqual(r.inputs, []);
  assert.equal(count(t, NOT_SENT), 1, t);
  assert.ok(t.includes('\n注：这次调用里 MyChrome 已在 Chrome 的网站权限询问里选了「允许」（不是网页里的点击或按键），另外只替卡住的键 A 各发了一次松开（stuckKeyCleared: A）；' + SCOPE),
    `the side effects are not one line: ${t}`);
  assert.equal(t.includes('注意：'), false, `a second side-effect line: ${t}`);
  assert.equal(count(t, AGENT_LINE), 1, t);
  oneTab(t, 'composite');
  assert.ok(t.includes('\n任务「fixture job」尚未完成，计划已保留：这一步没有完成，接管已暂停。确认可继续后重新 task_plan。'), `the plan line: ${t}`);
  assert.equal(r.row?.popupDelivery, 'sent'); assert.equal(r.row?.stuckKeyCleared, 'A'); assert.equal(r.row?.inputDelivery, 'not_sent');
  assert.ok(n <= 1000, `${n} chars`);
  clean(t, 'composite');
});

add('new', 'queue-narration', 'production: a call that queued behind another process\'s hold of the real input lock says how long it waited and what ran before, in the short form (CHROME_BRIDGE_TIMING_DETAIL=1 shows the head on a completed action)', async () => {
  await world();
  const child = spawn(process.execPath, ['--input-type=module', '-e',
    `const L = await import(${JSON.stringify(new URL('../src/lock.js', import.meta.url).href)});
     await L.withInputLock('other job', async () => { process.stdout.write('held\\n'); await new Promise(r => setTimeout(r, 900)); });
     process.exit(0);`], { env: process.env, stdio: ['ignore', 'pipe', 'inherit'] });
  await new Promise((resolve, reject) => { child.stdout.on('data', d => { if (String(d).includes('held')) resolve(); }); child.on('exit', reject); });
  process.env.CHROME_BRIDGE_TIMING_DETAIL = '1';
  let r;
  try { r = await run('click', { tab: 10, marker: 1 }); } finally { delete process.env.CHROME_BRIDGE_TIMING_DETAIL; }
  await new Promise(resolve => (child.exitCode != null ? resolve() : child.on('exit', resolve)));
  const head = r.text.split('\n').find(l => l.startsWith('（排队')) || '';
  size('queue-narration', head);
  evidence.push(`queue-narration: ${head}`);
  assert.equal(r.isError, false, r.text);
  assert.match(head, /^（排队 \d+\.\d 秒后轮到这次，之前是「other job」）$/, `the queue line: ${r.text}`);
});

/* ------------------------------------------------------------ the renderer's other branches (pure) */

add('new', 'pure-focus-unknown', 'r1 A1/A2, focusLines: an unknown (or absent) delivery is said explicitly — never "nothing sent", never partial; each fact the builder\'s sentence already named (tab, front app) is not repeated', async () => {
  assert.ok(R, 'src/receipt.js is missing');
  const t = R.focusLines({ tab: 4, said: false, delivery: 'unknown', front: '「Terminal」', check: '另一个 App 在最前面', seen: [], checked: false, agentLine: 'AGENT' });
  assert.equal(count(t, R.UNKNOWN), 1, `the unknown delivery is not stated once: ${t}`);
  assert.equal(t.includes('没有发送'), false, t);
  assert.equal(t.includes(R.PARTIAL), false, t);
  const absent = R.focusLines({ tab: 4, front: 'x', check: 'c', agentLine: 'AGENT' });
  assert.ok(absent.includes(R.UNKNOWN) && !absent.includes('没有发送'), `an absent delivery is unknown: ${absent}`);
  const named = R.focusLines({ tab: 4, tabNamed: true, said: true, delivery: 'unknown', front: '「Terminal」', check: 'c', agentLine: 'AGENT' });
  assert.equal(named, `\n未通过的检查：c。无法确认期间是否有用户输入。${R.UNKNOWN}\nAGENT`, `a named tab or front app repeated: ${named}`);
  assert.ok(t.includes('tab=4：') && t.includes('最前面的 App：「Terminal」') && t.includes('未通过的检查：另一个 App 在最前面。'), t);
  assert.ok(t.includes('无法确认期间是否有用户输入。') && t.endsWith('\nAGENT'), t);
  const seen = R.focusLines({ tab: 4, tabNamed: true, said: true, delivery: 'not_sent', front: 'x', check: 'c', seen: ['等过用户停手'], checked: true, agentLine: 'AGENT' });
  assert.equal(seen, '\n未通过的检查：c。这次调用期间检测到了键盘或鼠标输入（等过用户停手）。\nAGENT', seen);
});

add('new', 'pure-tail', 'refusalTail: a window creation already sent (window id, list_tabs, never repeat open_tab), the gone-tab note, the popup image, the setup hint, the plan (kept; a user-stopped plan waits for the user\'s explicit resume) — each once, in order', async () => {
  assert.ok(R, 'src/receipt.js is missing');
  const t = R.refusalTail({ creation: { windowId: 9 }, gone: '\nGONE', image: true, setup: '\nSETUP', plan: { task: 'job', reason: 'R', cancelled: false } });
  assert.equal(t, '\n窗口创建已发出（window=9），结果未核实；先 list_tabs 查找原窗口，不要重复 open_tab。\nGONE' +
    '\n附图：挡在目标窗口上方的那个 Chrome 弹层本身（只截了它，没有截网页或地址栏）。\nSETUP\n任务「job」尚未完成，计划已保留：R。确认可继续后重新 task_plan。', t);
  const stopped = R.refusalTail({ plan: { task: 'job', reason: 'R', cancelled: true } });
  assert.equal(stopped, '\n任务「job」尚未完成，计划已保留：R。等用户明确恢复后重新 task_plan，并先 read_page 核对页面。', stopped);
  assert.equal(R.refusalTail({}), '');
  const dismissed = R.refusalTail({ popup: { action: 'dismiss', delivery: 'sent' }, stuck: { noReport: 'S' } });
  assert.equal(dismissed, '\n注：这次调用里 MyChrome 已用 Chrome 翻译提示自己的「关闭」按钮关掉了它（不是网页里的点击或按键），另外可能已替卡住的键 S 发过一次松开' +
    '（helper 的回复没有带松开报告，无法确认）；' + SCOPE, dismissed);
  // r1 (A1's omission in the tail): a press whose delivery is unknown under another code is said as "may have been", never "executed".
  const unsure = R.refusalTail({ popup: { action: 'allow', delivery: 'unknown' } });
  assert.equal(unsure, '\n注意：这次调用可能已在 Chrome 的网站权限询问里选了「允许」（无法确认）（它不是网页里的点击或按键）；' + SCOPE, unsure);
  assert.equal(R.refusalTail({ popup: { action: 'allow', delivery: 'not_sent' } }), '', 'a press not sent is no side effect');
});

add('new', 'pure-queue', 'queueLine: the wait, how many were ahead, what ran before, a takeover inherited directly (scene not put back); nothing under 200 ms unless inherited', async () => {
  assert.ok(R, 'src/receipt.js is missing');
  assert.equal(R.queueLine(1234, 'job A', { ahead: 2, inherited: true }), '（排队 1.2 秒后轮到这次，前面 2 个任务，之前是「job A」；直接接过上一个 agent 的接管，中间没有还原）\n');
  assert.equal(R.queueLine(100, null, { inherited: true }), '（直接接过上一个 agent 的接管，中间没有还原）\n');
  assert.equal(R.queueLine(100, 'x'), '');
});

/* ------------------------------------------------------------ the user notice */

const NAME40 = 'N'.repeat(40);
/** Every notice the production refusalNoticeText can build: reasons × deliveries × the Apple fallback × popup facts × keys. */
function* notices() {
  for (const reason of ['other_app_front', 'covered', 'not_key', 'tab_not_current', 'unknown', 'page_focus'])
    for (const delivery of ['not_sent', 'sent', 'unknown'])
      for (const apple of [false, true])
        for (const [popupAction, popupDelivery] of [[null, null], ['allow', 'sent'], ['dismiss', 'sent'], ['allow', 'unknown'], ['dismiss', 'unknown']])
          for (const [stuckReleased, stuckMaybe] of [[null, null], ['A', null], [null, 'A'], ['key127+key126', 'key125+key124'], ['key127+key126+key125+key124', null]]) {
            const composite = !!popupAction || !!stuckReleased || !!stuckMaybe;
            yield { facts: { reason, front: NAME40, delivery, apple, popupAction, popupDelivery, stuckReleased, stuckMaybe }, composite };
          }
}

add('new', 'notice-budget', 'every notice within budget: ≤ 120 zh / 240 en; with a popup action or a stale-key release ≤ 240 zh / 480 en (40-character front app name, four key names)', async () => {
  const max = { zh: 0, en: 0, czh: 0, cen: 0 };
  for (const { facts, composite } of notices()) {
    for (const en of [false, true]) {
      const t = idx.refusalNoticeText(facts, en), k = (composite ? 'c' : '') + (en ? 'en' : 'zh');
      if (t.length > max[k]) max[k] = t.length;
    }
  }
  sizes.push(`size notice-ordinary-zh-max ${max.zh}`, `size notice-ordinary-en-max ${max.en}`, `size notice-composite-zh-max ${max.czh}`, `size notice-composite-en-max ${max.cen}`);
  evidence.push(`notice-budget: ${JSON.stringify(max)}`);
  assert.ok(max.zh <= 120 && max.en <= 240, `ordinary: ${JSON.stringify(max)}`);
  assert.ok(max.czh <= 240 && max.cen <= 480, `composite: ${JSON.stringify(max)}`);
});

add('fact', 'notice-facts', 'each fact of the notice: the cause per reason and the front app\'s name; the three delivery states (never "nothing sent" unless established); scoped to the requested input with a side effect; the popup press (sent / unknown); the releases (sent / maybe); the request to click only after the Apple Event fallback, otherwise "agent 会收到原因"', async () => {
  const zh = f => idx.refusalNoticeText(f, false), en = f => idx.refusalNoticeText(f, true);
  const base = { reason: 'other_app_front', front: 'Terminal', delivery: 'not_sent', apple: true };
  for (const [reason, cause, causeEn] of [['covered', 'Chrome 窗口被别的窗口挡住', 'the Chrome window is covered by another window'],
    ['not_key', 'Chrome 窗口不是键盘焦点窗口', 'the Chrome window is not the keyboard focus window'], ['tab_not_current', '目标标签不是窗口的当前标签', 'the target tab is not the current tab of its window'],
    ['unknown', '没能确认 Chrome 已在最前面', 'MyChrome could not confirm that Chrome is in front'], ['page_focus', '网页没有键盘焦点', 'the web page does not have keyboard focus']]) {
    assert.ok(zh({ ...base, reason }).includes(cause), `${reason}: ${zh({ ...base, reason })}`);
    assert.ok(en({ ...base, reason }).includes(causeEn), `${reason}: ${en({ ...base, reason })}`);
  }
  assert.ok(zh(base).includes('「Terminal」') && en(base).includes('“Terminal”'), `the front app: ${zh(base)} / ${en(base)}`);
  assert.ok(zh(base).includes('没有发送任何点击或按键。') && en(base).includes('No click or key was sent.'), zh(base));
  for (const f of [{ ...base, delivery: 'sent' }, { ...base, delivery: 'unknown' }, { ...base, delivery: undefined }]) {
    assert.equal(zh(f).includes('没有发送'), false, `nothing-sent claimed for ${f.delivery}: ${zh(f)}`);
    assert.equal(/was not sent|No click/.test(en(f)), false, en(f));
  }
  assert.ok(zh({ ...base, delivery: 'sent' }).includes('已经发出了部分输入，请核对页面。'), zh({ ...base, delivery: 'sent' }));
  assert.ok(en({ ...base, delivery: 'sent' }).includes('Part of the input was sent; check the page.'));
  assert.ok(zh({ ...base, delivery: 'unknown' }).includes('无法确认是否已发出输入，请核对页面。'));
  assert.ok(en({ ...base, delivery: 'unknown' }).includes('It is not certain whether input was sent; check the page.'));
  const allow = { ...base, popupAction: 'allow', popupDelivery: 'sent' };
  assert.ok(zh(allow).includes('已在 Chrome 的网站权限询问里选了「允许」；没有发送这次要做的点击或按键。'), zh(allow));
  assert.ok(en(allow).includes('MyChrome chose Allow in Chrome\'s site permission prompt; the requested click or key was not sent.'), en(allow));
  assert.ok(zh({ ...allow, popupAction: 'dismiss', delivery: 'sent' }).includes('已用 Chrome 翻译提示自己的「关闭」按钮关掉了它；这次要做的输入已发出一部分，请核对页面。'));
  assert.ok(zh({ ...allow, popupDelivery: 'unknown', delivery: 'unknown' }).includes('无法确认是否已按下 Chrome 弹出询问里的按钮；无法确认这次要做的输入是否已发出，请核对页面。'));
  assert.ok(en({ ...allow, popupDelivery: 'unknown', delivery: 'unknown' }).includes('It is not certain whether a button in Chrome\'s prompt was pressed; it is not certain whether the requested input was sent; check the page.'));
  const keys = { ...base, stuckReleased: 'A+S', stuckMaybe: 'D' };
  assert.ok(zh(keys).includes('只替卡住的键 A+S 各发了一次松开；可能已替卡住的键 D 发过一次松开（无法确认）；没有发送这次要做的点击或按键。'), zh(keys));
  assert.ok(en(keys).includes('Only one release each of the stuck keys A+S was sent; a release of the stuck key D may have been sent (not confirmed); the requested click or key was not sent.'), en(keys));
  assert.ok(zh(base).includes('请点一下 Chrome 窗口') && en(base).includes('click the Chrome window once'), zh(base));
  for (const f of [{ ...base, apple: false }, { ...base, reason: 'covered' }]) {
    assert.equal(/点一下/.test(zh(f)), false, zh(f)); assert.equal(/click the Chrome window/.test(en(f)), false, en(f));
    assert.ok(zh(f).includes('agent 会收到原因。') && en(f).includes('The AI has been told why.'), zh(f));
  }
});

add('fact', 'notice-production', 'production: a stale A released, then another app in front: one notice (zh and en) naming the release and that the requested input was not sent, never "nothing was sent"', async () => {
  for (const lang of ['zh', 'en']) {
    await world({ stale: [0], restMs: 31_000, activation: confirmed(OTHER_APP) });
    const { r, sends } = await withNotices(lang, () => run('press_key', { tab: 10, key: 'enter' }));
    evidence.push(`notice-production ${lang}: ${JSON.stringify(sends)}`);
    assert.equal(r.error?.code, 'activate_unconfirmed', r.text);
    assert.equal(sends.length, 1, JSON.stringify(sends));
    size(`notice-production-${lang}`, sends[0]);
    if (lang === 'zh') {
      assert.ok(sends[0].includes('只替卡住的键 A 发了一次松开；没有发送这次要做的点击或按键。'), sends[0]);
      assert.equal(sends[0].includes('没有发送任何点击或按键'), false, sends[0]);
      assert.ok(sends[0].length <= 240, `${sends[0].length}`);
    } else {
      assert.ok(sends[0].includes('Only one release of the stuck key A was sent; the requested click or key was not sent.'), sends[0]);
      assert.equal(sends[0].includes('No click or key was sent'), false, sends[0]);
      assert.ok(sends[0].length <= 480, `${sends[0].length}`);
    }
    clean(sends[0], `notice ${lang}`);
  }
});

/* ------------------------------------------------------------ kept */

add('kept', 'success-unchanged', 'success receipts unchanged: a plain key press; a key press after an Allow and a stale-key release (their success notes)', async () => {
  await world();
  const plain = await run('press_key', { tab: 10, key: 'enter' });
  assert.equal(plain.text, `【tab=10】${TITLE}｜https://shop.test/form\n✅ 已在页面里按了 enter（发给当时有焦点的元素）。`, plain.text);
  await world({ stale: [0], restMs: 31_000, activation: confirmed(POPUP.allowed) });
  const noted = await run('press_key', { tab: 10, key: 'enter' });
  assert.equal(noted.text, `【tab=10】${TITLE}｜https://shop.test/form\n✅ 已在页面里按了 enter（发给当时有焦点的元素）。` +
    '\nChrome 弹出了网站权限询问：已按用户的默认设置在询问里选了「允许」（按的是询问自己的按钮，不是网页里的点击或按键），然后继续。' +
    '\n（接管中替卡住的键 A 各发了一次松开（stuckKeyCleared: A）：只有松开，没有按下任何键。）', noted.text);
});

/* ------------------------------------------------------------ run */

let passed = 0, failed = 0;
for (const kind of ['new', 'fact', 'kept']) {
  for (const c of cases.filter(x => x.kind === kind && (!ONLY || ONLY.includes(x.name)))) {
    try { await c.fn(); passed++; console.log(`  ok    [${kind}] ${c.name}: ${c.label}`); }
    catch (e) { failed++; console.log(`FAIL  [${kind}] ${c.name}: ${c.label}\n${e.stack}`); }
  }
}
assert.ok(passed + failed > 0, `no case named ${ONLY}`);
idx.__resetPanelTaskForTests();
for (const line of sizes) console.log(`  ${line}`);
for (const line of evidence) console.log(`  evidence  ${line}`);
console.log(`\nrefusal-receipt tests: ${passed} passed, ${failed} failed.`);
await rm(tmp, { recursive: true, force: true }).catch(() => {});
process.exit(failed ? 1 : 0);
