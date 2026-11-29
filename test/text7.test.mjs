#!/usr/bin/env node
/* TEXT7 (problems-20261101, contracts-batch7.md "TEXT7 scope"): every agent- and user-facing sentence follows the batch-7
 * code, with fewer words.
 *   1. Continuation (CONT7, Amendment r4): a hand-off waits for the user's Continue click in MyChrome (panel/toast) or the
 *      client's dialog, then a read_page of the same tab before input — in the server instruction, wait_for_user's
 *      description, HANDOFF_NEXT and the other hand-off receipts, the user's notifications and the field highlight; a new
 *      field hand-off on a waiting tab may only highlight a text field (CONT7-INTEG item 8).
 *   2. Forced takeover (TAKE8): no "waits happen inside the call"; the ten current-page tools' `tab` says the task's tab,
 *      else your current page; notMineWarning names list_tabs' ★ page; the two monitored-mode sentences; docs.
 *   3. SCHEMA7: task_plan's "new-plan omission: legacy origin" clause is gone.
 *   4. The one-input sentence comes from one registry (src/peers.js), upload_file included.
 *   5. readOnlyHint on list_tabs, read_page, screenshot only; no other annotation.
 *   6. 19 tools within 13,500 characters with annotations; input schemas byte-identical once description prose is removed.
 * Kinds: new (each FAILs with src/{index,peers,ledger,bridge,guard}.js and docs/usage.zh-CN.md at 9e5e81b), kept (passes
 * there too). The production cases call callTool with a fake bridge (as test/cont7-core.test.mjs); no child process,
 * nothing reaches Chrome, the screen or the network.
 * TEXT7_CASE=<name>[,…] runs those cases; TEXT7_WATCHDOG_MS shortens every watchdog (TIMEOUT, never FAIL, exit 124);
 * TEXT7_SELF_SIGNAL=1 makes this process end by SIGKILL before any case (the runner's signal path, for rerun.sh). */
import './isolate-settings.mjs';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, writeFile, readFile, readdir, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';

if (process.env.TEXT7_SELF_SIGNAL === '1') process.kill(process.pid, 'SIGKILL');
const BUDGET = 3000;   // CHROME_BRIDGE_CALL_BUDGET_MS (100 s in production)
const tmp = await mkdtemp(path.join(os.tmpdir(), 't7-'));
Object.assign(process.env, {
  HOME: path.join(tmp, 'home'), CHROME_BRIDGE_TAB_DIR: path.join(tmp, 'tabs'), CHROME_BRIDGE_LOCK: path.join(tmp, 'lock', 'input.lock'),
  CHROME_BRIDGE_AGENT_STATE: path.join(tmp, 'agent-window.json'), CHROME_BRIDGE_NOTIFY: '0', CHROME_BRIDGE_AGENT_NAME: 'text7-test',
  CHROME_BRIDGE_HABITS: 'off', CHROME_BRIDGE_MENUBAR: '0', CHROME_BRIDGE_LANG: 'zh', CHROME_BRIDGE_WARM: '0',
  CHROME_BRIDGE_CALL_BUDGET_MS: String(BUDGET),
});
for (const k of ['CHROME_BRIDGE_LAUNCHER_PID', 'CHROME_BRIDGE_WORKER', 'CHROME_BRIDGE_CLIENT_PID', 'CHROME_BRIDGE_RETRY_MAX_MS',
  'CHROME_BRIDGE_TAKEOVER', 'CGEVENT_DRYRUN', 'CGEVENT_BIN', 'CHROME_BRIDGE_TIMING_DETAIL', 'CHROME_BRIDGE_UI_LANG']) delete process.env[k];
await mkdir(path.join(tmp, 'lock'), { recursive: true });
await mkdir(process.env.HOME, { recursive: true });
const AGENT_WINDOW = JSON.stringify({ byProfile: { Default: { windowId: 7, name: 'Me' } } });
await writeFile(process.env.CHROME_BRIDGE_AGENT_STATE, AGENT_WINDOW);

const ROOT = path.join(path.dirname(new URL(import.meta.url).pathname), '..');
const P = await import('../src/peers.js');   // namespace import: at 9e5e81b the registry is missing and its cases FAIL
const idx = await import('../src/index.js');
const T = await import('../src/tabs.js');
const LEDGER_JS = await import('../src/ledger.js');
const BRIDGE_JS = await import('../src/bridge.js');
const GUARD_JS = await import('../src/guard.js');
const { Client } = await import('@modelcontextprotocol/sdk/client/index.js');
const { InMemoryTransport } = await import('@modelcontextprotocol/sdk/inMemory.js');
const ONLY = process.env.TEXT7_CASE ? process.env.TEXT7_CASE.split(',') : null;
const WATCHDOG_MS = Number(process.env.TEXT7_WATCHDOG_MS) > 0 ? Number(process.env.TEXT7_WATCHDOG_MS) : null;
const sleep = ms => new Promise(r => setTimeout(r, ms));
const evidence = [];
const SOURCE = await readFile(path.join(ROOT, 'src/index.js'), 'utf8');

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
/** The declaration `const <name> = …;` of src/index.js, evaluated on its own (no other code runs). */
function productionConst(name) {
  const start = SOURCE.indexOf(`const ${name} =`);
  assert.ok(start >= 0, `const ${name} not found`);
  const end = SOURCE.indexOf(';\n', start);
  return vm.runInNewContext(`${SOURCE.slice(start, end + 1)}\n${name}`);
}

const cases = [];
const add = (kind, name, label, fn) => cases.push({ kind, name, label, fn });

const tools = idx.__toolsForTests();
const tool = name => tools.find(t => t.name === name);
const noPeers = { home: path.join(tmp, 'no-peers'), execPath: '/nonexistent/node' };
const CLIENTS = ['Claude Code', 'Claude Desktop', 'Cursor', 'VS Code', 'Codex'];
const BOOLS = ['playwrightExtension', 'playwrightLib', 'claudeInChrome', 'codexExtension'];
/** The 64 structural peer combinations (each field absent/present), with all five clients in the MCP lists. */
const COMBOS = Array.from({ length: 64 }, (_, n) => Object.fromEntries([['playwrightMcp', n & 1 ? CLIENTS : []], ['devtoolsMcp', n & 2 ? CLIENTS : []],
  ...BOOLS.map((k, i) => [k, !!((n >> (i + 2)) & 1)])]));
const appended = idx.serverInstructions(noPeers).slice(P.routingInstructions(P.detectPeers(noPeers)).length);
const everyCombination = check => COMBOS.forEach((p, n) => check(P.routingInstructions(p) + appended, n));
const lineWith = (text, re) => text.split('\n').filter(l => re.test(l));
/** No sentence of the old "say continue" protocol, in any language. */
const OLD_CONTINUE = /说“继续”|say "continue"|said continue|explicitly said "continue"|原对话明确说|does not read chat replies|cross-client continuation gate/;
const CONTINUE_ZH = '用户在 MyChrome 点「继续」（或在对话框里选继续）';

/* ======================================================= A. tool definitions and instructions */

const CURRENT_PAGE = ['read_page', 'click', 'type_text', 'screenshot', 'click_at', 'press_key', 'hover', 'select_option', 'upload_file', 'scroll'];

add('new', 'annotations', 'item 5: readOnlyHint:true on list_tabs, read_page and screenshot (the registry\'s read-only tools) and no other annotation anywhere (no idempotentHint on input tools, none on site_flow — CATALOG1, in the place of routines — or page_event_ack); tools/list serves them so', async () => {
  assert.deepEqual([...P.READ_ONLY_TOOL_NAMES].sort(), ['list_tabs', 'read_page', 'screenshot']);
  for (const t of tools) {
    if (P.READ_ONLY_TOOL_NAMES.includes(t.name)) assert.deepEqual(t.annotations, { readOnlyHint: true }, t.name);
    else assert.equal('annotations' in t, false, `${t.name} carries an annotation`);
  }
  for (const name of [...P.INPUT_TOOL_NAMES, 'site_flow', 'page_event_ack']) assert.equal(tool(name).annotations?.idempotentHint, undefined, name);
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await idx.__connectForTests(serverSide);
  const client = new Client({ name: 'text7-test', version: '1' }, { capabilities: {} });
  await client.connect(clientSide);
  try {
    const listed = (await within(client.listTools(), 5000, 'tools/list')).tools;
    assert.deepEqual(listed.filter(t => t.annotations).map(t => [t.name, t.annotations]),
      [['list_tabs', { readOnlyHint: true }], ['read_page', { readOnlyHint: true }], ['screenshot', { readOnlyHint: true }]]);
  } finally { await client.close().catch(() => {}); }
});

add('new', 'tab-default', 'item 2: the ten current-page tools say "Default: the task\'s tab, else your current page" (TAKE8 CURRENT_PAGE_TOOLS); wait_for_user and answer_dialog keep "Default: front tab"; site_flow\'s tab (CATALOG1: required for capture) has no default; nothing else says "front tab"', async () => {
  assert.deepEqual([...productionConst('CURRENT_PAGE_TOOLS')].sort(), [...CURRENT_PAGE].sort(), 'CURRENT_PAGE_TOOLS changed');
  for (const name of CURRENT_PAGE) assert.equal(tool(name).inputSchema.properties.tab.description, "Default: the task's tab, else your current page", name);
  for (const name of ['wait_for_user', 'answer_dialog']) assert.equal(tool(name).inputSchema.properties.tab.description, 'Default: front tab', name);
  assert.deepEqual(tool('site_flow').inputSchema.properties.tab, { type: 'integer' });
  const front = tools.filter(t => /front tab/.test(JSON.stringify(t))).map(t => t.name).sort();
  assert.deepEqual(front, ['answer_dialog', 'wait_for_user']);
});

add('new', 'wait-for-user-text', 'item 1: wait_for_user names the Continue click in MyChrome or the client\'s dialog, says Return or a page change only ends observation, then read_page first; field: Return only ends observation; minutes: the observation window; the old protocol is gone', async () => {
  const w = tool('wait_for_user'), d = w.description;
  assert.match(d, /The tab refuses input until the user clicks Continue in MyChrome or accepts the client's dialog/);
  assert.match(d, /\(Return or a page change only ends observation\)/);
  assert.match(d, /; then read_page it first\./);
  assert.match(d, /CAPTCHA\/bot check \(site_blocked\)/); assert.match(d, /Never solve a CAPTCHA/);
  assert.match(d, /returns by ~100 s, `resume` keeps waiting/);
  assert.match(w.inputSchema.properties.field.description, /Return only ends observation/);
  assert.equal(w.inputSchema.properties.minutes.description, 'Observation: 3, 10 with field');
  assert.doesNotMatch(JSON.stringify(w), OLD_CONTINUE);
  assert.doesNotMatch(JSON.stringify(w), /Whole handoff|not permission to resume/);
});

add('new', 'task-plan-legacy', 'item 3: task_plan says always set return_focus and no longer "new-plan omission: legacy origin" (SCHEMA7 refuses the omission)', async () => {
  const d = tool('task_plan').description;
  assert.match(d, /Always set return_focus\.$/);
  assert.doesNotMatch(JSON.stringify(tool('task_plan')), /legacy origin|omission/);
});

add('new', 'instructions-continuation', 'item 1: in every peer combination one line says input on a handed-off tab is refused until the user clicks Continue in MyChrome or accepts the client\'s dialog, that a chat reply, Return, navigation or a cleared challenge does not count, and to read_page the same tab first; nothing of the old protocol', async () => {
  everyCombination((r, n) => {
    const lines = lineWith(r, /After a hand-off/);
    assert.equal(lines.length, 1, `combination ${n}`);
    assert.match(lines[0], /^After a hand-off, input on that tab is refused until the user clicks Continue in MyChrome or accepts the client's dialog;/, `combination ${n}`);
    assert.match(lines[0], /a chat reply, Return, navigation or a cleared challenge does not count\./, `combination ${n}`);
    assert.match(lines[0], /Then read_page the same tab before input\.$/, `combination ${n}`);
    assert.doesNotMatch(r, OLD_CONTINUE, `combination ${n}`);
  });
});

add('new', 'instructions-takeover', 'item 2: no "Waits happen inside the call"; input takes over at once; Esc pressed twice is the stop (user_cancelled: ask the user, do not retry)', async () => {
  everyCombination((r, n) => {
    assert.doesNotMatch(r, /Waits happen inside the call|waiting for you to stop|wait for the user to stop/i, `combination ${n}`);
    const l = lineWith(r, /Esc pressed twice/);
    assert.equal(l.length, 1, `combination ${n}`);
    assert.match(l[0], /Input takes over at once; Esc pressed twice returns user_cancelled: ask the user, do not retry\./, `combination ${n}`);
  });
});

add('new', 'one-input-registry', 'item 4: the one-at-a-time sentence names exactly the registry\'s input tools (upload_file included) and read-only tools, in its order, in every combination; the registry\'s read-only tools are index.js READ_ONLY_TOOLS; every name is a served tool', async () => {
  const input = P.INPUT_TOOL_NAMES, readOnly = P.READ_ONLY_TOOL_NAMES;
  assert.ok(Array.isArray(input) && Object.isFrozen(input) && Array.isArray(readOnly) && Object.isFrozen(readOnly), 'no frozen registry');
  // CATALOG1 (§8.1): site_flow is an input tool too (its apply opens tabs).
  assert.deepEqual([...input].sort(), ['answer_dialog', 'click', 'click_at', 'close_tab', 'hover', 'open_tab', 'press_key', 'scroll', 'select_option',
    'site_flow', 'type_text', 'upload_file']);
  assert.equal(input.filter(x => readOnly.includes(x)).length, 0);
  assert.deepEqual([...productionConst('READ_ONLY_TOOLS')].sort(), [...readOnly].sort(), 'index.js READ_ONLY_TOOLS and the registry differ');
  const names = new Set(tools.map(t => t.name));
  for (const x of [...input, ...readOnly]) assert.ok(names.has(x), x);
  const sentence = `Send input calls (${input.join(', ')}) one at a time and read each receipt before the next; read-only calls (${readOnly.join(', ')}) may run in parallel.`;
  // r2 (Codex A3): the sentence follows the registry it is given — a planted test-only name in each list must appear in it,
  // so a hard-coded list (even one naming all eleven tools) fails here.
  const planted = { input: ['planted_input_tool', ...input], readOnly: ['planted_read_tool', ...readOnly] };
  for (const p of COMBOS) {
    const r = P.routingInstructions(p, planted);
    assert.ok(r.includes(`Send input calls (${planted.input.join(', ')}) one at a time`), `the sentence ignores the registry: ${lineWith(r, /one at a time/)[0]}`);
    assert.ok(r.includes(`read-only calls (${planted.readOnly.join(', ')}) may run in parallel`), 'the read-only list ignores the registry');
  }
  assert.deepEqual(P.TOOL_REGISTRY, { input: input, readOnly: readOnly }, 'the default registry is not the exported lists');
  everyCombination((r, n) => {
    assert.equal(r.split(sentence).length - 1, 1, `combination ${n}: the sentence is not the registry's, exactly once`);
    const m = lineWith(r, /one at a time/)[0].match(/input calls \(([^)]*)\)/);
    assert.ok(m && m[1].split(', ').includes('upload_file'), `combination ${n}: upload_file missing`);
  });
});

add('kept', 'tool-budget', 'item 6: the 19 tools, JSON (annotations included) at most 13,500 characters (integration 7+9: site_route is the 20th, 20 ≤ 14,000); instructions at most 3,600 (CATALOG1; 3,400 before) in the 64 combinations', async () => {
  const size = JSON.stringify(tools.slice(0, 19)).length;
  evidence.push(`tool-budget: ${tools.length} tools ${size} characters; instructions zero-peer ${idx.serverInstructions(noPeers).length}`);
  assert.ok(tools.length === 19 || (tools.length === 20 && tools[19].name === 'site_route'), `${tools.length} tools`);
  assert.ok(size <= 13500, `${size} > 13500`);
  assert.ok(JSON.stringify(tools).length <= 14000, `${JSON.stringify(tools).length} > 14000`);
  everyCombination((r, n) => assert.ok(r.length <= 3600, `combination ${n}: ${r.length}`));
});

// CATALOG1: site_flow took routines' place (2nd). The 18 other input schemas stay byte-identical to fd936bc/9e5e81b (their
// hash measured at 1644fea, where the 19 were 497f2c27…cc38); the 19 as published now are pinned too.
add('kept', 'input-schemas-identical', 'item 6: the 18 input schemas other than site_flow, description prose removed, are byte-identical to fd936bc/9e5e81b (names, order, properties, types, enums, defaults, bounds, required); the 19 with site_flow are pinned', async () => {
  const strip = v => Array.isArray(v) ? v.map(strip) : v && typeof v === 'object'
    ? Object.fromEntries(Object.entries(v).filter(([k, x]) => !(k === 'description' && typeof x === 'string')).map(([k, x]) => [k, strip(x)])) : v;
  const hash = list => createHash('sha256').update(JSON.stringify(list.map(t => [t.name, strip(t.inputSchema)]))).digest('hex');
  // TIER1: open_tab's why is optional (required ['url']): was cd3c85bf…9042d (the 18) and bf29e94e…d38739 (the 19); the 17
  // others (no site_flow, no open_tab) measured identical on bc8d047 and here.
  assert.equal(hash(tools.slice(0, 19).filter(t => t.name !== 'site_flow' && t.name !== 'open_tab')), '7d872c0a5264a0665cf797fbee8478659b6547f3bca3917ac434f4801d42f76b');
  assert.equal(hash(tools.slice(0, 19).filter(t => t.name !== 'site_flow')), '8ff37830f7d0871348bd3170181fb0a97b54f69e04982af04f45908cc9613db5');
  assert.equal(hash(tools.slice(0, 19)), '939eacf19b2deef2c0bba85f57faa0a1c779107cd0dcb1ee881515cf851f0532');
});

/* ======================================================= B. receipts and notices on the production path */

let state, log, sessions, notes;
const url = id => state.urls[id];
const target = id => ({ tabId: id, windowId: 7, chromePid: 42, cgWindow: 70, tabActive: id === state.front, minimized: false,
  bounds: { left: 0, top: 0, width: 1200, height: 900 }, url: url(id), title: `t${id}` });
function page(kind, vars, tab) {
  const id = tab == null ? state.front : Number(tab);
  const t = target(id);
  if (kind === 'block') return { ok: true, blocked: state.blocked[id] || null, target: t };
  if (kind === 'locate') return { bounds: t.bounds, focusToken: 'native-focus', view: { innerWidth: 1200, innerHeight: 800, outerWidth: 1200, outerHeight: 900 },
    aim: { x: 100, y: 112 }, rect: { x: 10, y: 100, width: 200, height: 24 }, visible: { x: 10, y: 100, width: 200, height: 24 }, hitOk: true, chain: [], target: t };
  if (kind === 'ask') {
    const a = vars.ASK || {};
    if (a.arm) { state.armed = a.arm; state.askText = a.text; return { ok: true, armed: true, kind: 'single', password: true, filled: false, target: t }; }
    if (a.read) return { ok: true, armed: state.armed === a.read, connected: true, target: t };
    if (a.disarm) { if (state.armed === a.disarm) state.armed = null; return { ok: true, armed: false, target: t }; }
  }
  if (kind === 'read') return { ok: true, text: '=== 这一屏\n[1] 按钮', count: 1, hint: '', opaque: 0, outline: [], target: t };
  throw new Error(`unexpected page script ${kind}`);
}
function fakeBridge() {
  const fake = Object.fromEntries(idx.__bridgeKeysForTests().map(k => [k, async () => { throw new Error(`B.${k} reached in text7 test`); }]));
  return Object.assign(fake, {
    pageDialog: async () => ({ ok: true, open: false }),
    ensureScreenAwake: async () => ({ locked: false, displays: 1, woke: false }),
    pageScript: async (kind, vars = {}) => `fakePage(${JSON.stringify(kind)}, ${JSON.stringify(vars)})`,
    evalInPage: async (src, tab) => {
      log.push(`eval ${[...src.matchAll(/fakePage\("(\w+)"/g)].map(m => m[1]).join('+')}`);
      return JSON.parse(vm.runInNewContext(src, { fakePage: (k, v) => JSON.stringify(page(k, v, tab)) }));
    },
    chromeInfo: async (tab) => target(tab == null ? state.front : Number(tab)),
    listTabs: async () => ({ ok: true, frontmost: 'WeChat', chromePid: 42, windows: [{ id: 7, index: 1, minimized: false, mode: 'normal',
      tabs: Object.keys(state.urls).map(id => ({ id: Number(id), url: state.urls[id], title: `t${id}`, active: Number(id) === state.front })) }] }),
    openInputSession: async () => {
      sessions++;
      let held = false;
      return {
        request: async req => {
          log.push(`session ${req.op}`);
          if (req.op === 'hold') { held = true; return { ok: true, epoch: 1, pointer: { x: 10, y: 20 }, heldAt: Date.now() }; }
          if (req.op === 'recordNativeScene') return { ok: true, epoch: 1, restoreToken: 'r'.repeat(64) };
          return { ok: true, epoch: 1, operationId: req.operationId, stages: [], inputDelivery: req.op === 'nativeChrome' ? 'sent' : undefined,
            inputMonitor: true, takeover: { active: held }, ...(req.op === 'warp' ? { verified: true, warped: req.to } : {}) };
        },
        close: async () => { log.push('session close'); held = false; return { ok: true, takeover: { active: false } }; },
      };
    },
    snapshotScene: async () => ({ appPid: 99, chromeWindow: 7, chromeTab: 10 }),
    restoreScene: async (_scene, options) => { await options.native({ kind: 'restoreScene' }, { policy: 'restore' }); return { ok: true, appFrontmost: true }; },
    selectTab: async (id, opts) => { log.push(`native selectTab ${id}`); await opts.native({ kind: 'selectTab', tabId: id, windowId: opts.windowId }); return { ok: true }; },
    activateChrome: async (id, hint, opts) => { log.push(`native activate ${id}`); await opts.native({ kind: 'activate', tabId: id, windowId: hint.windowId });
      return { ok: true, targetOnTop: true, ...target(id), frontmostPid: 42, keyWindowIsTarget: true,
        geometry: { mode: 'fit-current', beforeBounds: { ...target(id).bounds }, displayId: 1, branch: 'usable', changed: false, possiblyChanged: false } }; },
    keepAwake: () => () => {},
    openNavigationObserver: async ({ maxMs } = {}) => ({ maxMs, startedAt: Date.now(), untouched: async () => true, close: async () => {} }),
    disposePagePromptObserver: async () => {},
    cgevent: async (args) => {
      if (args[0] === 'displays') return { displays: [] };
      if (args[0] === 'mousepos') return { x: 10, y: 20 };
      if (args[0] === 'idle') return { ok: true, idle: 100, keyIdle: 100, held: [], clickIdle: 100 };
      throw new Error(`B.cgevent ${args[0]} reached in text7 test`);
    },
  });
}
async function world({ agentWindow = true } = {}) {
  idx.__resetPanelTaskForTests();
  idx.__gotoForTests().writeTask();
  idx.__resetLedgerForTests();
  for (const n of await readdir(T.TAB_DIR).catch(() => [])) await rm(path.join(T.TAB_DIR, n), { force: true });
  await writeFile(process.env.CHROME_BRIDGE_AGENT_STATE, agentWindow ? AGENT_WINDOW : JSON.stringify({ byProfile: {} }));
  state = { urls: { 10: 'https://shop.test/login', 11: 'https://bank.test/home' }, front: 10, blocked: {}, armed: null, askText: null };
  log = []; sessions = 0; notes = [];
  idx.__setBridgeForTests(fakeBridge());
  idx.__notifyForTests({ send: t => notes.push(t), everyMs: 60_000 });
  idx.__setWaitPollForTests(20, 15, 200);
  await T.registerTab(10, url(10), { windowId: 7, agentName: 'text7-test' });
}
const call = async (name, args = {}, extra = {}) => {
  const started = Date.now();
  const r = await idx.callTool({ params: { name, arguments: args } }, extra);
  return { text: r.content.filter(c => c.type === 'text').map(c => c.text).join('\n'), isError: !!r.isError,
    error: r.structuredContent?.error || null, ms: Date.now() - started };
};
const tokenOf = text => (text.match(/resume="([^"]+)"/) || [])[1] || null;
/** HANDOFF_NEXT (an observation that ended): not a Continue; the Continue click (or the dialog), read_page, then input. */
function observationEnded(text) {
  assert.match(text, new RegExp(`本次观察已结束，这不代表收到继续授权：要等${CONTINUE_ZH.replace(/[()（）]/g, '.')}，再 read_page 同一页面，之后才能输入。不要复述用户输入的内容。`), text);
  assert.doesNotMatch(text, OLD_CONTINUE, text);
}
/** With English UI words (the user's notifications and the page highlight; the agent's receipts stay Chinese). */
async function inEnglish(fn) {
  process.env.CHROME_BRIDGE_UI_LANG = 'en';
  try { return await fn(); } finally { delete process.env.CHROME_BRIDGE_UI_LANG; }
}

add('new', 'observation-end', 'item 1: the page moves on during a plain hand-off: the receipt says once (HANDOFF_NEXT) that this is not the Continue, names the Continue click in MyChrome or the dialog, then read_page, and that the hand-off still waits (resume token, no input); the notification asks for the Continue click (zh and en)', async () => {
  for (const english of [false, true]) {
    await world();
    setTimeout(() => { state.urls[10] = 'https://shop.test/home'; }, 60);
    const go = () => call('wait_for_user', { tab: 10, reason: '在这个页面登录', minutes: 0.5 });
    const r = await within(english ? inEnglish(go) : go(), BUDGET + 2000, 'wait_for_user');
    assert.equal(r.isError, false, r.text);
    assert.match(r.text, /^✅ 页面已经变了（shop\.test）/, r.text);
    observationEnded(r.text);
    assert.match(r.text, new RegExp(`交接仍在等用户确认继续。调用 wait_for_user（tab=10，resume="${tokenOf(r.text)}"）等待确认；确认前不要对这个标签做输入操作。`), r.text);
    assert.equal(r.text.split('Continue').length - 1, 0, `the Continue line is repeated in English: ${r.text}`);
    assert.equal(notes.length, 1, JSON.stringify(notes));
    assert.equal(notes[0], english ? 'Needs you: 在这个页面登录 (shop.test). Handle it yourself, then click Continue in MyChrome.'
      : '需要你处理：在这个页面登录（shop.test）。请自行处理，完成后在 MyChrome 点「继续」。');
    if (!english) evidence.push(`observation-end receipt (${r.text.length} characters): ${r.text.replace(/resume="[^"]+"/, 'resume="…"').replace(/\n/g, ' ⏎ ')}`);
  }
});

add('new', 'still-waiting', 'item 1: a still-waiting reply does not say the observation ended; it says the hand-off ends only on Continue (the agent line), then read_page, no user input repeated, and a new hand-off there may only highlight a text field', async () => {
  await world();
  const r = await within(call('wait_for_user', { tab: 10, reason: '在这个页面登录', minutes: 0.5 }), BUDGET + 2000, 'wait_for_user');
  assert.match(r.text, /^⏳ 用户还没处理完（在这个页面登录）/, r.text);
  assert.match(r.text, /交接没有结束/);
  assert.match(r.text, new RegExp(`调用 wait_for_user（tab=10，resume="${tokenOf(r.text)}"），接着用剩下的时间；不带 resume 是新的交接（field 只能是文本框）。`));
  assert.match(r.text, /\n交接要等用户确认继续才结束（the user must click Continue in MyChrome \(or answer the dialog\)），之后先 read_page 同一页面再输入；不要复述用户输入的内容。$/, r.text);
  assert.doesNotMatch(r.text, /观察已结束/, 'a still-waiting reply says the observation ended');
  assert.doesNotMatch(r.text, OLD_CONTINUE);
  evidence.push(`still-waiting receipt (${r.text.length} characters)`);
});

add('new', 'window-end', 'item 1 (CONT7-INTEG item 8): the window runs out: HANDOFF_NEXT, then "call wait_for_user again" says a new field hand-off there may only highlight a text field; the hand-off still waits', async () => {
  await world();
  const r = await within(call('wait_for_user', { tab: 10, reason: '在这个页面登录', minutes: 0.003 }), BUDGET + 2000, 'wait_for_user');
  assert.match(r.text, /^⏳ 等了 [\d.]+ 分钟，用户还没处理（在这个页面登录）。/, r.text);
  observationEnded(r.text);
  assert.match(r.text, /若用户仍希望等待，可再调用 wait_for_user 观察（交接未结束时 field 只能是文本框），或者结束任务并告诉用户卡在哪里。/);
  assert.match(r.text, /\n交接仍在等用户确认继续。调用 wait_for_user/);
});

add('new', 'field-handoff', 'item 1: a field hand-off: the page highlight (hint and multi-line hint) and the notification ask for Return, then the Continue click in MyChrome (zh and en); its window-end reply names the text-field rule', async () => {
  for (const english of [false, true]) {
    await world();
    const go = () => call('wait_for_user', { tab: 10, field: 1, reason: '短信验证码', minutes: 0.003 });
    const r = await within(english ? inEnglish(go) : go(), BUDGET + 2000, 'field wait');
    assert.ok(state.askText, `the field was not armed: ${r.text}`);
    assert.deepEqual([state.askText.hint, state.askText.hintMulti], english
      ? ['Press Return when done, then click Continue in MyChrome.', 'Press ⌘+Return when done, then click Continue in MyChrome.']
      : ['输入完成后按回车，再在 MyChrome 点「继续」', '输入完成后按 ⌘+回车，再在 MyChrome 点「继续」']);
    assert.equal(notes.length, 1, JSON.stringify(notes));
    assert.equal(notes[0], english ? 'Needs you: type 短信验证码 in the highlighted field (shop.test). Press Return when done, then click Continue in MyChrome.'
      : '需要你输入：短信验证码（shop.test）。在 Chrome 里高亮的框中输入，完成后按回车，再在 MyChrome 点「继续」。');
    assert.match(r.text, /^⏳ 等了 [\d.]+ 分钟，用户还没在 \[1\] 输入完（短信验证码）。高亮已撤掉。/, r.text);
    observationEnded(r.text);
    assert.match(r.text, /若用户仍希望等待，可再调用 wait_for_user 观察（交接未结束时 field 只能是文本框）；不要在对话里索要这项私密内容。/);
  }
});

add('new', 'ended-resume', 'item 1: a resume after the hand-off ended (done abandons it): nothing is pending, so no Continue to wait for; the reply says the end is no permission to resume input', async () => {
  await world();
  const r = await within(call('wait_for_user', { tab: 10, reason: '在这个页面登录', minutes: 0.5 }), BUDGET + 2000, 'wait_for_user');
  const token = tokenOf(r.text);
  assert.ok(token, r.text);
  await call('task_plan', { done: true });
  await until(() => idx.__handoffsForTests().size === 0, 2000, 'the parked observation ended');
  const x = await within(call('wait_for_user', { tab: 10, resume: token }), BUDGET + 2000, 'resume');
  assert.match(x.text, /^⏹ /, x.text);
  assert.match(x.text, /\n交接结束也不代表收到继续授权，不要据此恢复输入；不要复述用户输入的内容。$/, x.text);
  assert.doesNotMatch(x.text, /MyChrome 点「继续」|观察已结束/, 'an ended hand-off told to wait for a Continue');
  assert.doesNotMatch(x.text, OLD_CONTINUE);
});

add('new', 'pending-input', 'item 1: input while the hand-off is observed: handoff_pending, not_sent; "observation end is no permission" (not "hand-off end")', async () => {
  await world();
  const r = await within(call('wait_for_user', { tab: 10, reason: '在这个页面登录', minutes: 0.5 }), BUDGET + 2000, 'wait_for_user');
  const x = await within(call('press_key', { tab: 10, key: 'enter' }), BUDGET + 2000, 'press_key');
  assert.equal(x.error?.code, 'handoff_pending', x.text);
  assert.equal(x.error?.inputDelivery, 'not_sent');
  assert.match(x.text, new RegExp(`要继续观察，调用 wait_for_user（tab=10，resume="${tokenOf(r.text)}"）；观察结束也不代表收到继续授权。`), x.text);
  assert.doesNotMatch(x.text, /交接结束也不代表/);
});

add('new', 'site-blocked', 'item 1: a CAPTCHA stops read_page: no retry or tool switch; call wait_for_user to hand the page over; after the Continue click in MyChrome (or the dialog) read_page first; r2 (Codex A1): the notification (no hand-off yet) promises no Continue button, it says one appears if the AI hands the page over (zh and en)', async () => {
  for (const english of [false, true]) {
    await world();
    state.blocked[10] = { kind: 'captcha', vendor: 'reCAPTCHA', evidence: 'reCAPTCHA' };
    const go = () => call('read_page', { tab: 10 });
    const x = await within(english ? inEnglish(go) : go(), BUDGET + 2000, 'read_page');
    assert.equal(x.error?.code, 'site_blocked', x.text);
    assert.match(x.text, new RegExp(`不要重试，也不要换别的工具去绕过。调用 wait_for_user（tab=10）把页面交给用户：${CONTINUE_ZH.replace(/[()（）]/g, '.')}后，先 read_page 同一页面再恢复原任务；或者结束任务，告诉用户卡在哪里。`), x.text);
    assert.doesNotMatch(x.text, OLD_CONTINUE);
    assert.equal(notes.length, 1, JSON.stringify(notes));
    assert.match(notes[0], english ? /^Needs you: .+ is showing a reCAPTCHA check\. The AI has given the keyboard and mouse back\. Handle it yourself; if the AI hands the page to you, a Continue button appears in MyChrome\.$/
      : /^需要你处理：.+ 出现了reCAPTCHA .*。AI 已交还键盘鼠标。请自行处理；如果 AI 把页面交给你，MyChrome 里会出现「继续」按钮。$/, notes[0]);
    assert.equal(idx.__continuationForTests().store.forTab(10), null, 'a hand-off exists although no wait_for_user ran');
    assert.doesNotMatch(notes[0], /完成后在 MyChrome 点「继续」|then click Continue/, 'the notice promises a button no hand-off created');
  }
});

add('new', 'not-mine-default', 'item 2: a call without tab on a tab that is not this session\'s: read_page (a current-page tool) says it used list_tabs\' ★ page; a field wait_for_user (front tab, unchanged) says the front tab', async () => {
  await world({ agentWindow: false });
  await call('list_tabs');
  state.front = 11;
  const r = await within(call('read_page', {}), BUDGET + 2000, 'read_page');
  assert.equal(r.isError, false, r.text);
  assert.match(r.text, /（tab=11 不是你这个会话开的标签：没传 tab，用的是 list_tabs 标 ★ 的页面。）/, r.text);
  assert.doesNotMatch(r.text, /最前面的标签/);
  await world({ agentWindow: false });
  await call('list_tabs');
  state.front = 11;
  const w = await within(call('wait_for_user', { field: 1, reason: '短信验证码', minutes: 0.003 }), BUDGET + 2000, 'wait_for_user');
  assert.match(w.text, /（tab=11 不是你这个会话开的标签：没传 tab，用的是最前面的标签。）/, w.text);
});

/* ======================================================= C. the other modules' strings and the docs */

add('new', 'ledger-helped', 'item 1 + r2 (Codex A2): list_tabs\' next step for a tab the user handled at the agent\'s request follows its hand-off: Continue outstanding → the Continue click (or the dialog), then read_page, then input; continued → read_page first; continued and read, or over → no Continue asked (the short tag likewise)', async () => {
  const e = { state: 'taken_over', tabId: 7, why: 'url_changed', helped: { since: 1, until: 2 }, url: 'https://site.test/', title: 't' };
  const done = '用户按你的请求（wait_for_user）处理过它';
  assert.equal(LEDGER_JS.nextAction(e, 'pending'), `${done}，这不代表收到继续授权：要等${CONTINUE_ZH}，再 read_page(tab=7) 核对同一页面，之后才能输入；它不会再被自动关闭`);
  assert.equal(LEDGER_JS.nextAction(e, 'read_needed'), `${done}，已确认继续：完整成功地 read_page(tab=7) 一次后才能输入；它不会再被自动关闭`);
  assert.equal(LEDGER_JS.nextAction(e, 'ready'), `${done}，已确认继续，也已核对过页面；它不会再被自动关闭`);
  assert.equal(LEDGER_JS.nextAction(e, null), `${done}，这次交接已结束；它不会再被自动关闭`);
  assert.deepEqual(['pending', 'read_needed', 'ready', null].map(p => LEDGER_JS.shortItem(e, 80, p).replace(/「.*$/, '')),
    ['tab=7 taken_over·用户处理过，等继续后读页', 'tab=7 taken_over·用户已确认继续，先读页', 'tab=7 taken_over·用户处理过', 'tab=7 taken_over·用户处理过']);
  for (const p of ['ready', null]) assert.doesNotMatch(LEDGER_JS.nextAction(e, p) + LEDGER_JS.shortItem(e, 80, p), /点「继续」|等继续/, String(p));
});

add('new', 'helped-after-continue', 'r2 (Codex A2), production: my tab handed off and handled by the user → list_tabs asks for the Continue; after the panel Continue it asks only for read_page; after a successful read_page it asks for nothing more (no Continue demanded once confirmed)', async () => {
  await world();
  await call('list_tabs');
  setTimeout(async () => { await T.markTakenOver(10, 'user_viewing'); state.urls[10] = 'https://shop.test/dashboard'; }, 50);
  const wr = await within(call('wait_for_user', { tab: 10, reason: '在这个页面登录', minutes: 0.2 }), BUDGET + 2000, 'wait_for_user');
  assert.match(wr.text, /^✅ 页面已经变了（shop\.test）/, wr.text);
  const STORE = idx.__continuationForTests().store, line = async () => (await call('list_tabs', { mine: true })).text;
  const before = await line();
  assert.match(before, /tab=10 taken_over .*\n {6}→ 用户按你的请求（wait_for_user）处理过它，这不代表收到继续授权：要等用户在 MyChrome 点「继续」/, before);
  const h = STORE.forTab(10);
  assert.ok(h && h.state === 'pending', 'no pending hand-off');
  // The panel's Continue, written where cbmenu writes it (the production request path; as test/cont7-core.test.mjs panelClick).
  const dir = idx.__continuationForTests().requestDir;
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, `${process.pid}-${h.handoffId}.json`), JSON.stringify({ handoffId: h.handoffId, generation: h.generation, at: Date.now() }));
  await until(() => STORE.forTab(10)?.state === 'continued', 2000, 'the panel Continue was applied');
  const continued = await line();
  assert.match(continued, /tab=10 taken_over .*\n {6}→ 用户按你的请求（wait_for_user）处理过它，已确认继续：完整成功地 read_page\(tab=10\) 一次后才能输入/, continued);
  assert.doesNotMatch(continued, /点「继续」/, 'a confirmed hand-off still asks for Continue');
  const rp = await within(call('read_page', { tab: 10 }), BUDGET + 2000, 'read_page');
  assert.equal(rp.isError, false, rp.text);
  assert.equal(STORE.forTab(10)?.readProof, true, 'the read proof was not recorded');
  const after = await line();
  assert.match(after, /tab=10 taken_over .*\n {6}→ 用户按你的请求（wait_for_user）处理过它，已确认继续，也已核对过页面；它不会再被自动关闭/, after);
  assert.doesNotMatch(after, /点「继续」|才能输入/, `after Continue and read_page the note still demands them: ${after}`);
  // The read_page reply's own note was written before that read completed: it may name the read, never the Continue.
  assert.doesNotMatch(rp.text, /点「继续」|要等用户/, `the read_page reply still asks for the Continue: ${rp.text}`);
  assert.match(LEDGER_JS.shortItem(idx.__ledgerForTests().get(10)), /·用户处理过「/);
});

add('new', 'continue-during-submit', 'r3 (Codex A4): the user submits, then clicks Continue while the observation is still settling: the receipt says the Continue arrived and no longer waits for it (the "do not repeat the user\'s input" line stays); still pending: it keeps waiting; the observation path uses this receipt', async () => {
  const NEXT = idx.__HANDOFF_NEXT_FOR_TESTS, R = idx.__observationReceiptForTests;
  const out = `✅ 用户在 [3] 输入完按了回车，等了 2 秒，页面已经变了（shop.test）。${NEXT}`;
  const done = R(out, { state: 'continued', source: 'panel', tabId: 10, token: 'tok' });
  assert.doesNotMatch(done, /要等用户在 MyChrome 点「继续」|这不代表收到继续授权/, done);
  assert.match(done, /不要复述用户输入的内容。/, done);
  assert.match(done, /▶️ 用户已确认继续（.*），交接结束。先 read_page（tab=10）核对同一页面/, done);
  const waiting = R(out, { state: 'pending', tabId: 10, token: 'tok' });
  assert.ok(waiting.startsWith(out), waiting);
  assert.match(waiting, /交接仍在等用户确认继续。调用 wait_for_user（tab=10，resume="tok"）/, waiting);
  assert.equal(R(out, { state: 'continued', gone: 'stopped', tabId: 10 }), out, 'an ended hand-off adds nothing');
  assert.equal(R(out, null), out);
  assert.ok(SOURCE.includes('    return observationReceipt(out, e);'), 'the hand-off observation path does not use observationReceipt');
});

add('new', 'continue-at-window-end', 'r4 (Codex A4, production): the user clicks Continue during the last page check of a plain hand-off whose window then ends with the page unchanged: the reply is the Continue receipt, never a timeout that still asks for the Continue', async () => {
  await world();
  await call('list_tabs');
  const ST = idx.__continuationForTests(), STORE = ST.store, WINDOW = 0.03 * 60_000, t0 = Date.now();
  let fired = false;
  const real = fakeBridge();
  idx.__setBridgeForTests({ ...real, evalInPage: async (src, tab) => {
    if (!fired && Date.now() - t0 > WINDOW - 600) {
      fired = true;
      const h = STORE.forTab(10);
      await mkdir(ST.requestDir, { recursive: true });
      await writeFile(path.join(ST.requestDir, `${process.pid}-${h.handoffId}.json`), JSON.stringify({ handoffId: h.handoffId, generation: h.generation, at: Date.now() }));
      STORE.check({ tabId: 10 });                                   // the worker picks the click up during this page check
      assert.equal(STORE.forTab(10)?.state, 'continued', 'the Continue was not applied');
      await new Promise(r => setTimeout(r, Math.max(0, WINDOW - (Date.now() - t0)) + 150));   // this check outlasts the window
    }
    return real.evalInPage(src, tab);
  } });
  const wr = await within(call('wait_for_user', { tab: 10, reason: '在这个页面登录', minutes: 0.03 }), BUDGET + 4000, 'wait_for_user');
  assert.ok(fired, 'the last page check never ran');
  assert.doesNotMatch(wr.text, /要等用户在 MyChrome 点「继续」|交接仍在等用户确认继续|这不代表收到继续授权/, wr.text);
  assert.match(wr.text, /▶️ 用户已确认继续（.*），交接结束。先 read_page（tab=10）核对同一页面/, wr.text);
});

add('new', 'continue-during-cleanup', 'r5 (Codex A4, production): a field hand-off whose window ends with nothing entered; the user clicks Continue while the observation is being cleaned up (the highlight is being withdrawn, after the exit check): the reply is still the Continue receipt', async () => {
  await world();
  await call('list_tabs');
  const ST = idx.__continuationForTests(), STORE = ST.store;
  let fired = false;
  const real = fakeBridge();
  idx.__setBridgeForTests({ ...real, evalInPage: async (src, tab) => {
    if (!fired && /"disarm"/.test(src)) {                              // the cleanup withdraws the highlight
      fired = true;
      const h = STORE.forTab(10);
      assert.equal(h?.state, 'pending', 'the Continue arrived before the cleanup');
      await mkdir(ST.requestDir, { recursive: true });
      await writeFile(path.join(ST.requestDir, `${process.pid}-${h.handoffId}.json`), JSON.stringify({ handoffId: h.handoffId, generation: h.generation, at: Date.now() }));
      STORE.check({ tabId: 10 });
      assert.equal(STORE.forTab(10)?.state, 'continued', 'the Continue was not applied');
    }
    return real.evalInPage(src, tab);
  } });
  const wr = await within(call('wait_for_user', { tab: 10, field: 1, reason: '短信验证码', minutes: 0.02 }), BUDGET + 4000, 'wait_for_user');
  assert.ok(fired, 'the cleanup never withdrew the highlight');
  assert.doesNotMatch(wr.text, /要等用户在 MyChrome 点「继续」|交接仍在等用户确认继续|这不代表收到继续授权|⏳ 等了/, wr.text);
  assert.match(wr.text, /▶️ 用户已确认继续（.*），交接结束。先 read_page（tab=10）核对同一页面/, wr.text);
});

add('new', 'continue-at-slice-end', 'r5 (Codex A4, production): a plain hand-off longer than one call; the user clicks Continue during the last page check of the slice (which outlasts it): the reply is the Continue receipt, never "still waiting"', async () => {
  await world();
  await call('list_tabs');
  const ST = idx.__continuationForTests(), STORE = ST.store, t0 = Date.now(), SLICE = BUDGET - 300;   // the slice ends before the reserve
  let fired = false;
  const real = fakeBridge();
  idx.__setBridgeForTests({ ...real, evalInPage: async (src, tab) => {
    if (!fired && Date.now() - t0 > SLICE - 900) {
      fired = true;
      const h = STORE.forTab(10);
      await mkdir(ST.requestDir, { recursive: true });
      await writeFile(path.join(ST.requestDir, `${process.pid}-${h.handoffId}.json`), JSON.stringify({ handoffId: h.handoffId, generation: h.generation, at: Date.now() }));
      STORE.check({ tabId: 10 });
      assert.equal(STORE.forTab(10)?.state, 'continued', 'the Continue was not applied');
      await new Promise(r => setTimeout(r, Math.max(0, SLICE - (Date.now() - t0)) + 200));   // this check outlasts the slice
    }
    return real.evalInPage(src, tab);
  } });
  const wr = await within(call('wait_for_user', { tab: 10, reason: '在这个页面登录', minutes: 0.5 }), BUDGET + 4000, 'wait_for_user');
  assert.ok(fired, 'the last page check never ran');
  assert.doesNotMatch(wr.text, /还在等|still waiting|resume=|交接仍在等用户确认继续|要等用户在 MyChrome 点「继续」/i, wr.text);
  assert.match(wr.text, /▶️ 用户已确认继续（.*），交接结束。先 read_page（tab=10）核对同一页面/, wr.text);
});

add('new', 'monitored-mode', 'item 2: the two monitored-mode (CHROME_BRIDGE_TAKEOVER=0) sentences: the interruption names the mode; the restore line no longer says "after you stop"', async () => {
  assert.equal(new BRIDGE_JS.UserInterrupted({ kind: 'key', t: null }).message, '⏸ 监视模式下检测到你的键盘鼠标输入，已停止。');
  for (const r of [{ appRestored: true, kind: 'key' }, { appRestored: true, kind: 'move' }, {}]) {
    const line = GUARD_JS.stopRestoreLine(r);
    assert.match(line, /需要的话，让 agent 重试。$/, line);
    assert.doesNotMatch(line, /停手/, line);
  }
});

add('new', 'docs', 'items 1–2: docs/usage.zh-CN.md: the omitted tab is your current page (list_tabs ★), the idle row and CHROME_BRIDGE_IDLE_S say there is no wait, and a hand-off ends on the Continue click (or the dialog), not a chat reply', async () => {
  const d = await readFile(path.join(ROOT, 'docs/usage.zh-CN.md'), 'utf8');
  assert.doesNotMatch(d, /最前面的标签|接管前等你停手|默认等待键盘空闲|接管前键盘空闲秒数/);
  assert.match(d, /不指定 tab 时，AI 用你此刻最前面窗口（agent 窗口除外）里的当前标签，一个任务开始后就固定在那个标签/);
  assert.match(d, /\| 键鼠接管 \| agent 操作时直接接管键盘鼠标，连按两次 Esc 停止；没有可调的等待时间。 \|/);
  assert.match(d, /\| `CHROME_BRIDGE_IDLE_S` \| 已停用：接管不再等键盘空闲，设置了也会被忽略。 \|/);
  assert.match(d, /处理完后，在 MyChrome 面板这次交接的那一行（或交接提示）里点「继续」；客户端弹出确认对话框时，在对话框里选继续也可以。在这之前 AI 不能在这个标签输入/);
  assert.match(d, /只在对话里打“继续”不算数。/);
  assert.doesNotMatch(d, /在原 AI 对话里明确说“继续”|没有把“继续”实现成聊天授权的硬性屏障|server 不读取跨客户端的聊天回复/);
});

/* ------------------------------------------------------------ run */

let passed = 0, failed = 0, timedOut = 0;
every: for (const kind of ['new', 'kept']) {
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
console.log(`\ntext7 tests: ${passed} passed, ${failed} failed${timedOut ? `, ${timedOut} watchdog timeout (exit 124)` : ''}.`);
await rm(tmp, { recursive: true, force: true }).catch(() => {});
process.exit(timedOut ? 124 : failed ? 1 : 0);
