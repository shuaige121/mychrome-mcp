#!/usr/bin/env node
/* PROF9 (problems-20261101/contracts-batch9.md "PROF9" and "Plan-review amendments r1" items 1 and 5; user 2026-11-08:
 * 「agent在看当前比如有3个正在使用的chrome，最好也展示给agent under哪个账号」): list_tabs names each Chrome window's profile
 * and account (「用户资料「Robin」· robin@…」, or 「用户资料：不确定」 — never guessed), the open_tab receipt names the profile of
 * the window actually used, and a profile name or account given to open_tab resolves only when exactly one profile has it.
 *
 * Production path: callTool with a fake bridge (as test/ledger.test.mjs). B.windowProfiles is the production
 * bridge.windowProfiles running the built chromectl (PROF9_CHROMECTL, default bin/chromectl) in its test mode: the AX window
 * titles come from a fixture file (MYCHROME_WINDOWPROFILES_TEST_AX) and Local State from a fixture folder
 * (CHROME_BRIDGE_CHROME_DIR), so nothing is read from Chrome or the screen. Every chromectl run goes through child() below
 * with `windowprofiles --pid <this test process>`: a helper without the command binds its Chrome discovery to that pid,
 * which is never a Chrome, so no build can reach the real Chrome from here.
 * Kinds: new (FAILs with src/index.js, src/bridge.js and chromectl at 4baafcf), kept (passes there too).
 * PROF9_CASE=<name>[,…] runs those cases. PROF9_WATCHDOG_MS bounds each case (default 30000): past it a case prints
 * "TIMEOUT  [kind] name:" (exit 124), never a FAIL line. A helper run that cannot start, ends by a signal, outlives its
 * limit or exits non-zero is classified before any assertion — "SPAWN|SIGNAL|TIMEOUT|INFRA  [kind] name:" (exit 125), never
 * FAIL; PROF9_CHILD_FAULT=spawn|signal|timeout|exit forces each. PROF9_SELF_SIGNAL=1 ends this process by SIGKILL before
 * any case (the runner's signal path). Exit 1: a FAIL line. */
import './isolate-settings.mjs';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, mkdir, writeFile, readFile, readdir, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

if (process.env.PROF9_SELF_SIGNAL === '1') process.kill(process.pid, 'SIGKILL');
const HERE = path.dirname(fileURLToPath(import.meta.url));
const CHROMECTL = process.env.PROF9_CHROMECTL || path.join(HERE, '..', 'bin', 'chromectl');
const FAULT = process.env.PROF9_CHILD_FAULT || '';
const WATCHDOG_MS = Number(process.env.PROF9_WATCHDOG_MS) > 0 ? Number(process.env.PROF9_WATCHDOG_MS) : 30_000;
const ONLY = process.env.PROF9_CASE ? process.env.PROF9_CASE.split(',') : null;
const tmp = await mkdtemp(path.join(os.tmpdir(), 'cb-prof9-'));
for (const k of ['CHROME_BRIDGE_AGENT_DISPLAY', 'CHROME_BRIDGE_PROFILE', 'CHROME_BRIDGE_CHROME_DIR', 'MYCHROME_WINDOWPROFILES_TEST_AX',
  'CHROME_BRIDGE_PID', 'CHROME_BRIDGE_CALL_BUDGET_MS', 'CHROME_BRIDGE_TAKEOVER']) delete process.env[k];
Object.assign(process.env, {
  HOME: path.join(tmp, 'home'), TMPDIR: tmp + '/',
  CHROME_BRIDGE_TAB_DIR: path.join(tmp, 'tabs'), CHROME_BRIDGE_LOCK: path.join(tmp, 'lock', 'input.lock'),
  CHROME_BRIDGE_AGENT_STATE: path.join(tmp, 'agent-window.json'), CHROME_BRIDGE_DEBUG_LOG: path.join(tmp, 'debug.jsonl'),
  CHROME_BRIDGE_NOTIFY: '0', CHROME_BRIDGE_AGENT_NAME: 'prof9-test', CHROME_BRIDGE_HABITS: 'off', CHROME_BRIDGE_MENUBAR: '0',
  CHROME_BRIDGE_LANG: 'zh', CHROME_BRIDGE_WARM: '0',
});
await mkdir(path.join(tmp, 'lock'), { recursive: true });
await mkdir(process.env.HOME, { recursive: true });

const idx = await import('../src/index.js');
const bridge = await import('../src/bridge.js');
const T = await import('../src/tabs.js');
const S = await import('../src/settings.js');
const ACTIVITY = process.env.CHROME_BRIDGE_ACTIVITY;
const DEBUG_LOG = process.env.CHROME_BRIDGE_DEBUG_LOG;
const sleep = ms => new Promise(r => setTimeout(r, ms));
idx.__notifyForTests({ send: () => {}, everyMs: 60_000 });   // no real notification can leave this file
idx.__recordForTests(true);   // activity rows, as a running server writes them (the privacy case reads them)

/* ------------------------------------------------------------ the helper, classified */

/** An infrastructure failure of a helper run (not a behavioural result): the case prints its kind, never FAIL. */
class Infra extends Error { constructor(kind, message) { super(message); this.infra = kind; } }
let current = null;   // the running case: helper runs report infrastructure failures to it
const runs = [];      // every helper run of the current case: {args, stdout}
/** Classification of a synchronous child result (also unit-tested by the harness-classifier case). */
function classifyChild(r, limitMs) {
  if (r.error?.code === 'ETIMEDOUT') return ['TIMEOUT', `helper outlived its ${limitMs} ms limit`];
  if (r.error) return ['SPAWN', `helper could not be started: ${r.error.code || r.error.message}`];
  if (r.signal) return ['SIGNAL', `helper ended by ${r.signal}`];
  if (r.status !== 0) return ['INFRA', `helper exited ${r.status}`];
  return null;
}
/** The only process launch in this file: one chromectl run (the faults replace it with a run that fails that way). Its
 * argv must be `windowprofiles --pid <this process>` — never another pid, never a warm mode. */
function child(file, args, { env = {}, limitMs = 10_000 } = {}) {
  const c = current;
  const note = (kind, message) => { const e = new Infra(kind, message); if (c && !c.infra) c.infra = { kind, message }; return e; };
  if (file !== CHROMECTL || args.length !== 3 || args[0] !== 'windowprofiles' || args[1] !== '--pid' || args[2] !== String(process.pid)) {
    throw note('INFRA', `refused helper argv ${JSON.stringify(args.slice(0, 3))}`);
  }
  const [f, a, limit] = FAULT === 'spawn' ? [path.join(tmp, 'no-such-chromectl'), args, limitMs]
    : FAULT === 'signal' ? ['/bin/sh', ['-c', 'kill -KILL $$'], limitMs]
      : FAULT === 'timeout' ? ['/bin/sleep', ['5'], 200]
        : FAULT === 'exit' ? ['/bin/sh', ['-c', 'exit 3'], limitMs] : [file, args, limitMs];
  const started = Date.now();
  const r = spawnSync(f, a, { env: { PATH: '/usr/bin:/bin', HOME: process.env.HOME, CFFIXED_USER_HOME: process.env.HOME, TMPDIR: tmp + '/', ...env },
    encoding: 'utf8', timeout: limit, killSignal: 'SIGKILL', maxBuffer: 1024 * 1024 });
  const bad = classifyChild(r, limit);
  if (bad) throw note(...bad);
  runs.push({ args, stdout: r.stdout, ms: Date.now() - started });
  return r;
}

/* ------------------------------------------------------------ fixtures */

const PROFILES = {
  Default: { name: 'Lee', user: 'lee@example.com' },
  'Profile 1': { name: 'Robin', user: 'robin@example.com' },
  'Profile 2': { name: 'Work - Robin', user: 'work@example.com' },
  'Profile 5': { name: 'Guest-ish', user: '' },
};
const tab = (id, url, title, active = false) => ({ id, url, title, active });
/** Windows front to back; `ax`: the AX title of each window (by CG number) — Chrome's "<page> - Google Chrome - <profile>". */
const win = (id, index, tabs, o = {}) => ({ id, index, minimized: false, mode: o.mode || 'normal', cgWindow: o.cg === undefined ? 100 + id : o.cg, tabs });
let state, log;
const titled = (id, title) => { state.ax.push({ num: 100 + id, title }); };

async function writeFixtures() {
  const dir = path.join(tmp, 'chrome');
  await mkdir(dir, { recursive: true });
  if (state.localState === null) await rm(path.join(dir, 'Local State'), { force: true });
  else await writeFile(path.join(dir, 'Local State'), JSON.stringify({ profile: { last_used: state.lastUsed,
    info_cache: Object.fromEntries(Object.entries(state.localState).map(([d, p]) => [d, { name: p.name, user_name: p.user }])) } }));
  if (state.ax === null) await rm(path.join(tmp, 'ax.json'), { force: true });
  else await writeFile(path.join(tmp, 'ax.json'), JSON.stringify(state.ax));
}
/** B.windowProfiles: the production wrapper running the built helper (test mode) through child(). */
async function helperRead(pid) {
  log.push('windowProfiles');
  await writeFixtures();
  return bridge.windowProfiles(pid, { helper: CHROMECTL, exec: async (file, args) => {
    const r = child(file, args, { env: { MYCHROME_WINDOWPROFILES_TEST_AX: path.join(tmp, 'ax.json'), CHROME_BRIDGE_CHROME_DIR: path.join(tmp, 'chrome') } });
    return { stdout: r.stdout, stderr: r.stderr };
  } });
}

function targetOf(tabId) {
  const id = tabId == null ? state.front : Number(tabId);
  for (const w of state.windows) {
    const t = w.tabs.find(x => x.id === id);
    if (t) return { tabId: id, windowId: w.id, url: t.url, title: t.title, chromePid: process.pid, cgWindow: w.cgWindow ?? 100 + w.id,
      tabActive: t.active, windowIndex: w.index, minimized: false, bounds: { left: 20, top: 30, width: 1000, height: 800 } };
  }
  throw Object.assign(new Error('找不到标签（可能已关闭或被移到别的窗口）。请重新调用 list_tabs。'), { code: 'no_such_tab' });
}
function fakePage(kind, tabId, BridgeError) {
  let t;
  try { t = targetOf(tabId); } catch (e) { throw new BridgeError(e.code, e.message); }
  // state.blocked: a site challenge on that tab (as test/ledger.test.mjs), seen by the attached read's site check.
  if (kind === 'block') return { ok: true, blocked: state.blocked?.[t.tabId] || null, target: t };
  if (kind === 'read') return { ok: true, text: `=== 这一屏\n[1] 链接 ${t.title}`, count: 1, hint: '', opaque: 0, outline: [], target: t };
  if (kind === 'opener') return { ok: true, referrer: '', opener: false, target: t };
  throw new Error(`unexpected page script ${kind}`);
}
function fakeBridge() {
  let held = false;
  const fake = Object.fromEntries(idx.__bridgeKeysForTests().map(k => [k, async () => { throw new Error(`B.${k} reached in prof9 test`); }]));
  return Object.assign(fake, {
    windowProfiles: helperRead,
    profiles: async () => { log.push('profiles'); return { ok: true, default: state.defaultDir,
      profiles: Object.entries(state.localState || {}).map(([dir, p]) => ({ dir, name: p.name, user: p.user, appleEventsJS: true })) }; },
    listTabs: async () => { log.push('listTabs'); return { ok: true, frontmost: 'Google Chrome', chromePid: process.pid, windows: structuredClone(state.windows) }; },
    chromeInfo: async tabId => ({ ok: true, ...targetOf(tabId) }),
    openInputSession: async () => ({
      request: async req => {
        if (req.op === 'hold') { held = true; return { ok: true, epoch: 1, pointer: { x: 10, y: 20 }, heldAt: Date.now() }; }
        if (req.op === 'status') return { ok: true, epoch: 1, takeover: { active: held }, interrupted: null };
        if (req.op === 'veil') return { ok: true, epoch: 1, held, takeover: { active: held } };
        if (req.op === 'begin') return { ok: true, epoch: 1, inputMonitor: true, takeover: { active: held } };
        if (req.op === 'warp') return { ok: true, verified: true, warped: req.to };
        if (req.op === 'handBack') return { ok: true, appFrontmost: true };
        if (req.op === 'inspectDialog') return { ok: true, epoch: 1, known: true, open: false };
        if (req.op === 'bindNativeTarget') return { ok: true, epoch: 1 };
        if (req.op === 'recordNativeScene') return { ok: true, epoch: 1, restoreToken: 'fixture-restore' };
        if (req.op === 'revokeNative') return { ok: true, epoch: 1 };
        if (req.op === 'nativeChrome' && req.intent?.kind === 'restoreScene') return { ok: true, epoch: 1, operationId: req.operationId, inputDelivery: 'sent', stages: [], appFrontmost: true };
        if (['prime', 'panel'].includes(req.op)) return { ok: true };
        throw new Error(`unexpected synthetic session op ${req.op}`);
      },
      close: async () => { held = false; return { ok: true, epoch: 1, takeover: { active: false } }; }
    }),
    snapshotScene: async () => ({ appPid: 9, chromeWindow: state.windows[0]?.id ?? 1, chromeTab: state.front }),
    restoreScene: async (_scene, { native }) => native({ kind: 'restoreScene' }, { policy: 'restore' }),
    ensureScreenAwake: async () => ({ woke: false, displays: 1, locked: false }),
    openNavigationObserver: async () => ({ startedAt: Date.now(), untouched: async () => true, close: async () => {} }),
    openTab: async (url, windowId) => {
      log.push(`openTab ${windowId}`);
      const w = state.windows.find(x => x.id === Number(windowId));
      w.tabs.push(tab(50, url, 'New page'));
      return { ok: true, tabId: 50, windowId: Number(windowId), selected: false };
    },
    // A new agent window for profile `dir` (window 8, tab 60): its AX title names the profile Chrome opened it in
    // (state.newWindowProfile, default `dir`).
    newWindow: async (url, _bounds, dir) => {
      log.push(`newWindow ${dir}`);
      state.windows.push(win(8, state.windows.length + 1, [tab(60, url, 'New page', true)]));
      if (state.ax) state.ax.push({ num: 108, title: `New page - Google Chrome - ${state.localState[state.newWindowProfile || dir].name}` });
      // state.newWindowDrift: the reply's bounds differ from the window's own afterwards (creation_unknown after the tab is registered).
      const t = targetOf(60), bounds = state.newWindowDrift ? { ...t.bounds, width: t.bounds.width - 50 } : t.bounds;
      return { ok: true, ...t, bounds, geometry: { mode: 'placement', beforeBounds: { ...bounds }, displayId: 1, branch: 'usable', changed: false, possiblyChanged: false } };
    },
    pageScript: async kind => `fakePage(${JSON.stringify(kind)})`,
    pageDialog: async () => ({ ok: true, open: false }),
    evalInPage: async (src, tabId) => {
      try { targetOf(tabId); } catch (e) { throw new bridge.BridgeError(e.code, e.message); }
      return JSON.parse(vm.runInNewContext(src, { fakePage: kind => JSON.stringify(fakePage(kind, tabId, bridge.BridgeError)) }));
    },
    cgevent: async args => {
      if (args[0] === 'idle') return { ok: true, idle: 100, keyIdle: 100, clickIdle: 100, held: [] };
      if (args[0] === 'mousepos') return { ok: true, x: 10, y: 20 };
      if (args[0] === 'displays') return { ok: true, displays: [{ id: 1, isMain: true, boundsPoints: { x: 0, y: 0, w: 1920, h: 1080 } }], mouse: { x: 10, y: 20 } };
      throw new Error(`unexpected cgevent ${args[0]}`);
    },
  });
}

/** The default world: three user windows (Lee ×1, Robin ×2, the facts of 2026-11-08) and Robin's agent window 7. */
async function world(o = {}) {
  idx.__resetPanelTaskForTests(); idx.__resetLedgerForTests(); idx.__resetNativeTargetsForTests(); idx.__resetShotsForTests();
  for (const n of await readdir(T.TAB_DIR).catch(() => [])) await rm(path.join(T.TAB_DIR, n), { force: true });
  S.writeSettings({ agentDisplay: 'away', ...(o.settings || {}) });
  state = {
    front: 1, defaultDir: 'Default', lastUsed: 'Default', localState: structuredClone(PROFILES), ax: [],
    windows: [
      win(1, 1, [tab(1, 'https://mail.test/', 'Mail', true), tab(2, 'https://docs.test/', 'Docs')]),
      win(2, 2, [tab(3, 'https://shop.test/', 'Shop', true)]),
      win(3, 3, [tab(4, 'https://news.test/', 'News', true)]),
      win(7, 4, [tab(10, 'https://agent.test/', 'Agent page', true)]),
    ],
    agentState: { byProfile: { 'Profile 1': { windowId: 7, name: 'Robin' } } },
    ...o.state,
  };
  if (!(o.state && 'ax' in o.state)) {
    titled(1, 'Mail - Google Chrome - Lee'); titled(2, 'Shop - Google Chrome - Robin'); titled(3, 'News - Google Chrome - Robin');
    titled(7, 'Agent page - Google Chrome - Robin');
  }
  if (state.agentState === null) await rm(process.env.CHROME_BRIDGE_AGENT_STATE, { force: true });
  else await writeFile(process.env.CHROME_BRIDGE_AGENT_STATE, JSON.stringify(state.agentState));
  log = [];
  runs.length = 0;
  idx.__setBridgeForTests(fakeBridge());
  await rm(ACTIVITY, { force: true });
  await rm(DEBUG_LOG, { force: true });
}
async function run(name, args) {
  const r = await idx.callTool({ params: { name, arguments: args } }, {});
  return { text: r.content.filter(c => c.type === 'text').map(c => c.text).join('\n'), isError: !!r.isError, error: r.structuredContent?.error || null };
}
/** list_tabs' label of window `id` (the text after its header's 「）· 」). */
function labelOf(text, id) {
  const m = text.match(new RegExp(`^窗口 ${id}（[^\\n]*?）· (.*)$`, 'm'));
  return m ? m[1] : `(no label line for window ${id})`;
}
const ROBIN = '用户资料「Robin」· robin@example.com', LEE = '用户资料「Lee」· lee@example.com', UNKNOWN = '用户资料：不确定';
const ACCOUNT_NOTE = '用户资料后面的账号是该窗口所用 Chrome 用户资料登录的账号，不一定是网站上当前登录的账号。';
const NOT_SITE = '——这是该 Chrome 用户资料登录的账号，不一定是网站上当前登录的账号。';

const cases = [];
const add = (kind, name, label, fn) => cases.push({ kind, name, label, fn });
const evidence = [];

/* ---- 1. list_tabs: each window's profile and account */

add('new', 'list-three-windows', 'the facts of 2026-11-08 (Lee ×1, Robin ×2, Robin\'s agent window): every window is labelled with its profile and account in full, once; the account note is said; ★ marks the user\'s current page as before', async () => {
  await world();
  const r = await run('list_tabs', {});
  assert.equal(r.isError, false, r.text);
  assert.equal(labelOf(r.text, 1), LEE);
  assert.equal(labelOf(r.text, 2), ROBIN);
  assert.equal(labelOf(r.text, 3), ROBIN);
  assert.equal(labelOf(r.text, 7), ROBIN);
  assert.match(r.text, /^窗口 7（第 4 层，agent 专用窗口）· 用户资料「Robin」· robin@example\.com$/m);
  assert.ok(r.text.includes(ACCOUNT_NOTE), r.text);
  assert.equal((r.text.match(/★ 你现在的页面 tab=/g) || []).length, 1, r.text);
  assert.match(r.text, /▶ 屏幕上 ★ 你现在的页面 tab=1 /);
  assert.equal(log.filter(e => e === 'windowProfiles').length, 1, `helper reads: ${log}`);
  evidence.push(`list-three-windows: ${['1', '2', '3', '7'].map(id => `${id}=${labelOf(r.text, id)}`).join('; ')}`);
});

add('new', 'list-dash-names', 'names containing " - ": "Work - Robin" and "Robin" both exist; a page title that itself ends with " - Google Chrome - Robin" in Lee\'s window: each window gets exactly its own profile', async () => {
  await world({ state: { ax: [] } });
  titled(1, 'How to use Google Chrome - Robin - Google Chrome - Lee');
  titled(2, 'Inbox - Google Chrome - Work - Robin');
  titled(3, 'News - Google Chrome - Robin');
  titled(7, 'Agent page - Google Chrome - Robin');
  const r = await run('list_tabs', {});
  assert.equal(labelOf(r.text, 1), LEE);
  assert.equal(labelOf(r.text, 2), '用户资料「Work - Robin」· work@example.com');
  assert.equal(labelOf(r.text, 3), ROBIN);
});

add('new', 'list-longest', 'a profile name that ends with another profile\'s name after "Google Chrome - " ("A - Google Chrome - B" and "B"): the longest name that ends the title counts (item 1)', async () => {
  await world({ state: { ax: [], localState: { Default: PROFILES.Default, 'Profile 3': { name: 'B', user: 'b@example.com' },
    'Profile 4': { name: 'A - Google Chrome - B', user: 'ab@example.com' } }, agentState: { byProfile: {} } } });
  titled(1, 'P - Google Chrome - A - Google Chrome - B');
  titled(2, 'Q - Google Chrome - B');
  titled(3, 'R - Google Chrome - Lee');
  const r = await run('list_tabs', {});
  assert.equal(labelOf(r.text, 1), '用户资料「A - Google Chrome - B」· ab@example.com');
  assert.equal(labelOf(r.text, 2), '用户资料「B」· b@example.com');
  assert.equal(labelOf(r.text, 3), LEE);
});

add('new', 'list-same-name', 'r1 A1: two profiles named "Robin" (Profile 1, Profile 3): their windows are 「用户资料：不确定」, never the first match; Lee\'s stays known', async () => {
  await world({ state: { localState: { ...structuredClone(PROFILES), 'Profile 3': { name: 'Robin', user: 'robin2@example.com' } }, agentState: { byProfile: {} } } });
  const r = await run('list_tabs', {});
  assert.equal(labelOf(r.text, 1), LEE);
  assert.equal(labelOf(r.text, 2), UNKNOWN);
  assert.equal(labelOf(r.text, 3), UNKNOWN);
  assert.doesNotMatch(r.text, /robin2?@example\.com/);
  evidence.push(`list-same-name: 2=${labelOf(r.text, 2)}; 3=${labelOf(r.text, 3)}`);
});

add('new', 'list-renamed', 'a profile renamed while running ("Robin Work" → "Work" in Local State; the window title still says "Robin Work"): unknown, never the profile whose new name is a tail of the old one', async () => {
  await world({ state: { ax: [], localState: { Default: PROFILES.Default, 'Profile 6': { name: 'Work', user: 'w@example.com' } }, agentState: { byProfile: {} } } });
  titled(1, 'Mail - Google Chrome - Lee');
  titled(2, 'Shop - Google Chrome - Robin Work');
  titled(3, 'News - Google Chrome - Work');
  const r = await run('list_tabs', {});
  assert.equal(labelOf(r.text, 2), UNKNOWN);
  assert.equal(labelOf(r.text, 3), '用户资料「Work」· w@example.com');
});

add('new', 'list-single-profile', 'one profile in Local State: a title without a profile name ("… - Google Chrome") is that profile; a title naming another one ("Guest") is not; two or more profiles and no profile name: unknown', async () => {
  await world({ state: { ax: [], localState: { Default: PROFILES.Default }, agentState: { byProfile: {} } } });
  titled(1, 'Mail - Google Chrome');
  titled(2, 'Shop - Google Chrome - Guest');
  titled(3, 'Google Chrome');
  const one = await run('list_tabs', {});
  assert.equal(labelOf(one.text, 1), LEE);
  assert.equal(labelOf(one.text, 2), UNKNOWN);
  assert.equal(labelOf(one.text, 3), LEE);
  await world({ state: { ax: [], agentState: { byProfile: {} } } });
  titled(1, 'Mail - Google Chrome');
  titled(2, 'Shop - Google Chrome - Robin');
  const several = await run('list_tabs', {});
  assert.equal(labelOf(several.text, 1), UNKNOWN);
  assert.equal(labelOf(several.text, 2), ROBIN);
});

add('new', 'list-agent-windows', 'agent windows: the profile MyChrome created them for (byProfile), also when their title cannot be read; a profile gone from Local State, a title naming another profile, or two profiles claiming one window: unknown; the label uses Local State\'s current name, not the one stored at creation', async () => {
  await world({ state: { ax: [],
    windows: [win(1, 1, [tab(1, 'https://mail.test/', 'Mail', true)]), win(7, 2, [tab(10, 'https://a.test/', 'A', true)], { cg: null }),
      win(8, 3, [tab(11, 'https://b.test/', 'B', true)], { cg: null }), win(9, 4, [tab(12, 'https://c.test/', 'C', true)]),
      win(6, 5, [tab(13, 'https://d.test/', 'D', true)], { cg: null }), win(5, 6, [tab(14, 'https://e.test/', 'E', true)])],
    localState: { ...structuredClone(PROFILES), 'Profile 1': { name: 'Robin (renamed)', user: 'robin@example.com' } },
    agentState: { byProfile: { 'Profile 1': { windowId: 7, name: 'Robin' }, 'Profile 9': { windowId: 8, name: 'Gone' },
      'Profile 2': { windowId: 9, name: 'Work - Robin' }, Default: { windowId: 6, name: 'Lee' }, 'Profile 5': { windowId: 6, name: 'Guest-ish' },
      _legacy: { windowId: 5 } } } } });
  titled(1, 'Mail - Google Chrome - Lee');
  titled(9, 'C - Google Chrome - Lee');   // windows 8 and 6 have no readable title: only their agent record decides
  titled(5, 'E - Google Chrome - Work - Robin');
  const r = await run('list_tabs', {});
  assert.equal(labelOf(r.text, 7), '用户资料「Robin (renamed)」· robin@example.com', 'agent window, title unreadable');
  assert.equal(labelOf(r.text, 8), UNKNOWN, 'agent window of a profile Local State no longer has (title unreadable)');
  assert.equal(labelOf(r.text, 9), UNKNOWN, 'agent window whose title names another profile');
  assert.equal(labelOf(r.text, 6), UNKNOWN, 'one window claimed by two profiles (title unreadable)');
  assert.equal(labelOf(r.text, 5), '用户资料「Work - Robin」· work@example.com', 'legacy agent state: by its title');
  assert.doesNotMatch(r.text, /用户资料「Robin」/, 'the name stored at creation');
});

add('new', 'list-incognito', 'an incognito window is 「用户资料：不确定」 even when its title names a profile (no profile account is in force there)', async () => {
  await world({ state: { windows: [win(1, 1, [tab(1, 'https://mail.test/', 'Mail', true)]), win(2, 2, [tab(3, 'https://p.test/', 'P', true)], { mode: 'incognito' })],
    agentState: { byProfile: {} } } });
  const r = await run('list_tabs', {});
  assert.equal(labelOf(r.text, 1), LEE);
  assert.equal(labelOf(r.text, 2), UNKNOWN);
  assert.match(r.text, /^窗口 2（第 2 层，无痕）· 用户资料：不确定$/m);
});

add('new', 'list-unreadable', 'the helper\'s read fails (no Local State; AX rows unreadable) or the listing has no CG number for a window: those windows are 「用户资料：不确定」, list_tabs still answers, no account note', async () => {
  await world({ state: { localState: null } });
  const noState = await run('list_tabs', {});
  assert.equal(noState.isError, false, noState.text);
  for (const id of [1, 2, 3, 7]) assert.equal(labelOf(noState.text, id), UNKNOWN, `no Local State: window ${id}`);
  assert.ok(!noState.text.includes(ACCOUNT_NOTE));
  await world({ state: { ax: null, agentState: { byProfile: {} } } });
  const noAx = await run('list_tabs', {});
  for (const id of [1, 2, 3, 7]) assert.equal(labelOf(noAx.text, id), UNKNOWN, `AX rows unreadable: window ${id}`);
  await world({ state: { windows: [win(1, 1, [tab(1, 'https://mail.test/', 'Mail', true)], { cg: null })], agentState: { byProfile: {} } } });
  const noCg = await run('list_tabs', {});
  assert.equal(labelOf(noCg.text, 1), UNKNOWN);
  await world({ state: { ax: [], agentState: { byProfile: {} } } });
  titled(1, 'Mail - Google Chrome - Lee'); titled(1, 'Other - Google Chrome - Robin'); titled(2, 'Shop - Google Chrome - Robin');
  const twice = await run('list_tabs', {});
  assert.equal(labelOf(twice.text, 1), UNKNOWN, 'two AX windows with one CG number');
  assert.equal(labelOf(twice.text, 2), ROBIN);
});

add('new', 'list-no-chrome', 'Chrome has no window: list_tabs answers without a helper run; a listing without a Chrome pid reads nothing either', async () => {
  await world({ state: { windows: [], agentState: null } });
  const r = await run('list_tabs', {});
  assert.equal(r.isError, false, r.text);
  assert.match(r.text, /Chrome 共 0 个窗口、0 个标签/);
  assert.equal(runs.length, 0, 'helper runs');
  let reached = 0;
  for (const pid of [undefined, 0, -1, 2.5, 2 ** 31]) {
    assert.equal(await bridge.windowProfiles(pid, { exec: async () => { reached++; throw new Error('reached'); } }), null, String(pid));
  }
  assert.equal(reached, 0, 'an invalid Chrome pid reached the helper');
});

/* ---- 2. open_tab: the receipt names the profile of the window actually used; ambiguous names refused */

add('new', 'open-receipt-agent', 'open_tab profile=Robin into Robin\'s agent window: the receipt names 「Chrome 用户资料「Robin」（账号 robin@…）」 and says it is the Chrome profile account, not necessarily the site\'s login', async () => {
  await world();
  const r = await run('open_tab', { url: 'https://new.test/', why: 'user_asked', profile: 'Robin' });
  assert.equal(r.isError, false, r.text);
  assert.ok(log.includes('openTab 7'), log.join(','));
  assert.match(r.text, /^✅ 已在窗口 7 新开标签 tab=50（后台打开，未替换原标签）。\nChrome 用户资料「Robin」（账号 robin@example\.com）——这是该 Chrome 用户资料登录的账号，不一定是网站上当前登录的账号。\n/);
  evidence.push(`open-receipt-agent: ${r.text.split('\n')[1]}`);
});

add('new', 'open-receipt-off', 'r1 B1: agentDisplay off, profile=Robin asked, but the tab opens in the user\'s front window, which is Lee\'s: the receipt names Lee (the window actually used), never the profile asked for', async () => {
  await world({ settings: { agentDisplay: 'off' } });
  const r = await run('open_tab', { url: 'https://new.test/', why: 'user_asked', profile: 'Robin' });
  assert.equal(r.isError, false, r.text);
  assert.ok(log.includes('openTab 1'), log.join(','));
  assert.match(r.text, /\nChrome 用户资料「Lee」（账号 lee@example\.com）——/);
  assert.doesNotMatch(r.text, /用户资料「Robin」/);
});

add('new', 'open-receipt-unknown', 'r1 B1: the window used cannot be told (an incognito front window with agentDisplay off; a helper that cannot read): the receipt says 「Chrome 用户资料：不确定」', async () => {
  await world({ settings: { agentDisplay: 'off' }, state: { windows: [win(1, 1, [tab(1, 'https://p.test/', 'P', true)], { mode: 'incognito' })], agentState: { byProfile: {} } } });
  const inc = await run('open_tab', { url: 'https://new.test/', why: 'user_asked' });
  assert.equal(inc.isError, false, inc.text);
  assert.match(inc.text, /^✅ 已在窗口 1 新开标签 tab=50（后台打开，未替换原标签）。\nChrome 用户资料：不确定（无法确认这个窗口属于哪个用户资料）。\n/);
  await world({ state: { localState: { ...structuredClone(PROFILES) }, ax: null } });
  const unread = await run('open_tab', { url: 'https://new.test/', why: 'user_asked', profile: 'Robin' });
  assert.equal(unread.isError, false, unread.text);
  assert.match(unread.text, /\nChrome 用户资料：不确定（无法确认这个窗口属于哪个用户资料）。\n/);
});

add('new', 'open-receipt-empty-email', 'r1 B1: a profile not signed in to Chrome (empty account): the receipt names it and says it has no Chrome account', async () => {
  await world({ state: { agentState: { byProfile: { 'Profile 5': { windowId: 7, name: 'Guest-ish' } } }, ax: [] } });
  titled(1, 'Mail - Google Chrome - Lee');
  titled(7, 'Agent page - Google Chrome - Guest-ish');
  const r = await run('open_tab', { url: 'https://new.test/', why: 'user_asked', profile: 'Guest-ish' });
  assert.equal(r.isError, false, r.text);
  assert.match(r.text, /\nChrome 用户资料「Guest-ish」（这个用户资料没有登录 Chrome 账号）。\n/);
  const l = await run('list_tabs', {});
  assert.equal(labelOf(l.text, 7), '用户资料「Guest-ish」· 未登录 Chrome 账号');
});

add('new', 'open-receipt-legacy', 'r1 B1: legacy agent state ({windowId} only, no profile recorded): the default profile reuses that window; the receipt names the profile its title shows (no profile recorded: never assumed)', async () => {
  await world({ state: { agentState: { windowId: 7 }, ax: [] } });
  titled(1, 'Mail - Google Chrome - Lee');
  titled(7, 'Agent page - Google Chrome - Robin');
  const r = await run('open_tab', { url: 'https://new.test/', why: 'user_asked' });
  assert.equal(r.isError, false, r.text);
  assert.ok(log.includes('openTab 7'), log.join(','));
  assert.match(r.text, /\nChrome 用户资料「Robin」（账号 robin@example\.com）——/);
});

add('new', 'open-receipt-new-window', 'r1 B1: open_tab profile="Work - Robin" (no agent window yet) creates one: the receipt names that profile from the window now recorded for it; when the created window\'s title names another profile, unknown', async () => {
  await world();
  const r = await run('open_tab', { url: 'https://new.test/', why: 'user_asked', profile: 'Work - Robin' });
  assert.equal(r.isError, false, r.text);
  assert.ok(log.includes('newWindow Profile 2'), log.join(','));
  assert.match(r.text, /^✅ 已在窗口 8 新开标签 tab=60（后台打开，未替换原标签）。\nChrome 用户资料「Work - Robin」（账号 work@example\.com）——/);
  assert.match(r.text, /为用户资料「Work - Robin」创建 agent 专用窗口 8/);
  await world({ state: { newWindowProfile: 'Default' } });
  const other = await run('open_tab', { url: 'https://new.test/', why: 'user_asked', profile: 'Work - Robin' });
  assert.equal(other.isError, false, other.text);
  assert.match(other.text, /^✅ 已在窗口 8 新开标签 tab=60（后台打开，未替换原标签）。\nChrome 用户资料：不确定/);
});

add('new', 'open-receipt-challenge', 'PROF9 ruling r1 (Codex A1): open_tab into Robin\'s agent window whose attached read meets a site challenge: the site_blocked reply\'s 「标签已打开」 note names 「Chrome 用户资料「Robin」（账号 robin@…）」 as the receipt would', async () => {
  await world({ state: { blocked: { 50: { kind: 'captcha', vendor: 'test', evidence: '验证码' } } } });
  const r = await run('open_tab', { url: 'https://new.test/', why: 'user_asked', profile: 'Robin' });
  assert.equal(r.isError, true, r.text);
  assert.equal(r.error?.code, 'site_blocked', r.text);
  assert.ok(log.includes('openTab 7'), log.join(','));
  assert.ok(r.text.includes('\n标签已打开：已在窗口 7 新开标签 tab=50（后台打开，未替换原标签）。\n' +
    `Chrome 用户资料「Robin」（账号 robin@example.com）${NOT_SITE}\n页面内容没有读取；不要重复 open_tab。`), r.text);
  evidence.push(`open-receipt-challenge: ${r.text.split('\n').filter(l => /^标签已打开|^Chrome 用户资料/.test(l)).join(' / ')}`);
});

add('new', 'open-receipt-after-error', 'PROF9 ruling r1 (every receipt path): a new agent window whose geometry changed after the tab was registered (creation_unknown, sent): the report of the created tab names the profile of its window', async () => {
  await world({ state: { newWindowDrift: true } });
  const r = await run('open_tab', { url: 'https://new.test/', why: 'user_asked', profile: 'Work - Robin' });
  assert.equal(r.isError, true, r.text);
  assert.equal(r.error?.code, 'creation_unknown', r.text);
  assert.ok(log.includes('newWindow Profile 2'), log.join(','));
  assert.ok(r.text.includes('本次已在窗口 8 创建标签 tab=60；不会重试创建或自动关闭。\n' +
    `Chrome 用户资料「Work - Robin」（账号 work@example.com）${NOT_SITE}\n`), r.text);
});

add('new', 'open-ambiguous-name', 'r1 A1: open_tab profile=Robin while two profiles are named Robin: refused (no_such_profile, not_sent), naming both directories; nothing opened', async () => {
  await world({ state: { localState: { ...structuredClone(PROFILES), 'Profile 3': { name: 'Robin', user: 'robin2@example.com' } } } });
  const r = await run('open_tab', { url: 'https://new.test/', why: 'user_asked', profile: 'Robin' });
  assert.equal(r.isError, true, r.text);
  assert.equal(r.error?.code, 'no_such_profile', r.text);
  assert.match(r.text, /「Profile 1」/);
  assert.match(r.text, /「Profile 3」/);
  assert.match(r.text, /无法确定是哪一个/);
  assert.equal(log.some(e => e.startsWith('openTab')), false, log.join(','));
  evidence.push(`open-ambiguous-name: ${r.text.split('\n')[0]}`);
});

add('new', 'open-ambiguous-email', 'r1 A1: open_tab profile=<an account two profiles share>: refused naming both directories; nothing opened', async () => {
  await world({ state: { localState: { ...structuredClone(PROFILES), 'Profile 3': { name: 'Robin 2', user: 'robin@example.com' } } } });
  const r = await run('open_tab', { url: 'https://new.test/', why: 'user_asked', profile: 'robin@example.com' });
  assert.equal(r.error?.code, 'no_such_profile', r.text);
  assert.match(r.text, /「Profile 1」/);
  assert.match(r.text, /「Profile 3」/);
  assert.equal(log.some(e => e.startsWith('openTab')), false, log.join(','));
});

add('new', 'open-directory-wins', 'r1 A1: a directory names one profile even when another profile\'s name is that same text (Profile 4 named "Profile 1"): profile="Profile 1" opens in Profile 1\'s window', async () => {
  await world({ state: { localState: { 'Profile 0': { name: 'Profile 1', user: 'p0@example.com' }, ...structuredClone(PROFILES) } } });
  const r = await run('open_tab', { url: 'https://new.test/', why: 'user_asked', profile: 'Profile 1' });
  assert.equal(r.isError, false, r.text);
  assert.ok(log.includes('openTab 7'), log.join(','));
  assert.match(r.text, /\nChrome 用户资料「Robin」（账号 robin@example\.com）——/);
});

/* ---- 3. privacy: no name, account or window title in rows or logs; no title leaves the helper */

add('new', 'privacy-rows-logs', 'after list_tabs and open_tab: the activity rows and the debug log carry no profile name, account or AX window title; the replies carry no AX window title; the helper\'s own output carries no title', async () => {
  await world({ state: { ax: [] } });
  titled(1, 'Mail Secret Subject - Google Chrome - Lee');
  titled(2, 'Shop - Google Chrome - Robin');
  titled(3, 'News - Google Chrome - Robin');
  titled(7, 'Agent page - Google Chrome - Robin');
  const l = await run('list_tabs', {});
  const o = await run('open_tab', { url: 'https://new.test/', why: 'user_asked', profile: 'Robin' });
  assert.equal(o.isError, false, o.text);
  assert.equal(labelOf(l.text, 1), LEE);
  const rows = await readFile(ACTIVITY, 'utf8').catch(() => '');
  const debug = await readFile(DEBUG_LOG, 'utf8').catch(() => '');
  assert.ok(rows.split('\n').filter(Boolean).length >= 2, `activity rows: ${rows}`);
  for (const [what, text] of [['activity rows', rows], ['debug log', debug]]) {
    for (const s of ['Lee', 'Robin', 'lee@example.com', 'robin@example.com', 'Google Chrome - ', 'Secret Subject']) {
      assert.ok(!text.includes(s), `${what} carry ${JSON.stringify(s)}`);
    }
  }
  for (const s of state.ax.map(a => a.title)) assert.ok(!(l.text + o.text).includes(s), `a reply carries the AX title ${JSON.stringify(s)}`);
  assert.ok(runs.length >= 2, `helper runs: ${runs.length}`);
  for (const h of runs) for (const s of ['Secret Subject', 'Mail', 'Shop', 'Google Chrome']) assert.ok(!h.stdout.includes(s), `helper output carries ${s}`);
  evidence.push(`privacy-rows-logs: ${rows.split('\n').filter(Boolean).length} rows, debug ${debug.length} bytes, ${runs.length} helper runs, none with a name/account/title`);
});

add('new', 'helper-reply-shape', 'bridge.windowProfiles: a reply of exactly {ok, profiles, windows} is taken; one with any other field (a title), a row naming an unknown profile, a duplicate profile, garbage, an error reply, a thrown or late exec — null, never a throw, never output in a message', async () => {
  const good = { ok: true, profiles: [{ dir: 'Default', name: 'Me', user: 'me@example.com' }], windows: [{ cgWindow: 5, dirs: ['Default'], plain: false }] };
  const via = (reply, o = {}) => bridge.windowProfiles(4242, { exec: async (_f, args) => {
    assert.deepEqual(args, ['windowprofiles', '--pid', '4242']);
    if (reply instanceof Error) throw reply;
    return { stdout: typeof reply === 'string' ? reply : JSON.stringify(reply) };
  }, ...o });
  assert.deepEqual(await via(good), { profiles: good.profiles, windows: good.windows });
  for (const [label, bad] of [
    ['extra top-level field', { ...good, title: 'Mail - Google Chrome - Me' }],
    ['extra window field', { ...good, windows: [{ ...good.windows[0], title: 'Mail - Google Chrome - Me' }] }],
    ['extra profile field', { ...good, profiles: [{ ...good.profiles[0], path: '/x' }] }],
    ['unknown profile in a row', { ...good, windows: [{ cgWindow: 5, dirs: ['Profile 9'], plain: false }] }],
    ['duplicate profile', { ...good, profiles: [good.profiles[0], good.profiles[0]] }],
    ['no CG number', { ...good, windows: [{ cgWindow: 0, dirs: [], plain: true }] }],
    ['plain not boolean', { ...good, windows: [{ cgWindow: 5, dirs: [], plain: 'yes' }] }],
    ['error reply', { ok: false, error: 'wrong_app', message: 'x' }],
    ['garbage', 'Mail - Google Chrome - Me'],
    ['thrown', Object.assign(new Error('Mail - Google Chrome - Me'), { stdout: 'Mail - Google Chrome - Me' })]]) {
    assert.equal(await via(bad), null, label);
  }
  const late = await bridge.windowProfiles(4242, { timeoutMs: 30, exec: () => new Promise(r => setTimeout(r, 300, { stdout: JSON.stringify(good) })) });
  assert.equal(late, null, 'a reply after the limit');
});

add('new', 'helper-titles-stay', 'the built helper (test mode: fixture AX titles and Local State): its reply is the profiles and, per CG window, the matching directories and `plain` only — no title text; a missing --pid is refused', async () => {
  await world({ state: { ax: [] } });
  titled(1, 'Quarterly Secret - Google Chrome - Lee');
  titled(2, 'Inbox - Google Chrome - Work - Robin');
  titled(3, 'Docs - Google Chrome');
  const r = await helperRead(process.pid);
  assert.deepEqual(r?.windows, [{ cgWindow: 101, dirs: ['Default'], plain: false }, { cgWindow: 102, dirs: ['Profile 2'], plain: false },
    { cgWindow: 103, dirs: [], plain: true }]);
  assert.deepEqual(r.profiles.map(p => p.dir), ['Default', 'Profile 1', 'Profile 2', 'Profile 5']);
  assert.equal(runs.length, 1);
  assert.deepEqual(Object.keys(JSON.parse(runs[0].stdout)).sort(), ['ok', 'profiles', 'windows']);
  for (const s of ['Quarterly', 'Secret', 'Inbox', 'Docs', 'Google Chrome']) assert.ok(!runs[0].stdout.includes(s), `helper output carries ${s}`);
  evidence.push(`helper-titles-stay: one helper run ${runs[0].ms} ms (fixture mode: process start, 3 titles, Local State), ${runs[0].stdout.length} bytes`);
});

add('new', 'helper-wrong-app', 'the built helper outside test mode, given this test\'s own pid (not a Chrome): refused wrong_app before anything is read (no profiles, no windows in the reply)', async () => {
  await world();
  // An empty Chrome folder: even a helper that skipped its identity check could read no real Local State here.
  const r = child(CHROMECTL, ['windowprofiles', '--pid', String(process.pid)], { env: { CHROME_BRIDGE_CHROME_DIR: path.join(tmp, 'no-chrome-here') } });
  const j = JSON.parse(r.stdout);
  assert.equal(j.ok, false, r.stdout);
  assert.equal(j.error, 'wrong_app', r.stdout);
  assert.equal('profiles' in j || 'windows' in j, false, r.stdout);
});

/* ---- kept: what PROF9 must not change */

add('kept', 'open-unique', 'open_tab profile=<a unique name> opens in that profile\'s agent window; an unknown profile is refused no_such_profile listing the profiles; nothing opened then', async () => {
  await world();
  const r = await run('open_tab', { url: 'https://new.test/', why: 'user_asked', profile: 'Robin' });
  assert.equal(r.isError, false, r.text);
  assert.ok(log.includes('openTab 7'), log.join(','));
  assert.match(r.text, /^✅ 已在窗口 7 新开标签 tab=50（后台打开，未替换原标签）。\n/);
  await world();
  const n = await run('open_tab', { url: 'https://new.test/', why: 'user_asked', profile: 'Nobody' });
  assert.equal(n.error?.code, 'no_such_profile', n.text);
  assert.match(n.text, /找不到 Chrome 用户资料「Nobody」/);
  assert.equal(log.some(e => e.startsWith('openTab')), false, log.join(','));
});

add('kept', 'list-star', 'TAKE8\'s marker is unchanged: the user\'s current page (front non-agent window\'s active tab) is starred once, the agent window\'s tab never; the closing line says omitted-tab calls use it', async () => {
  await world({ state: { windows: [win(7, 1, [tab(10, 'https://agent.test/', 'Agent page', true)]), win(2, 2, [tab(3, 'https://shop.test/', 'Shop', true), tab(5, 'https://x.test/', 'X')])] } });
  const r = await run('list_tabs', {});
  assert.equal(r.isError, false, r.text);
  assert.equal((r.text.match(/★ 你现在的页面 tab=/g) || []).length, 1, r.text);
  assert.match(r.text, /● 窗口当前 ★ 你现在的页面 tab=3 /);
  assert.doesNotMatch(r.text, /★[^\n]*tab=10 /);
  assert.match(r.text, /不传 tab 时用「★ 你现在的页面」。/);
});

add('kept', 'harness-classifier', 'a helper run that fails is classified, never a behavioural result: could not start → SPAWN, our limit → TIMEOUT, a signal → SIGNAL, a non-zero exit → INFRA, a clean exit → none', async () => {
  for (const [r, kind] of [[{ error: Object.assign(new Error('x'), { code: 'ENOENT' }) }, 'SPAWN'], [{ error: Object.assign(new Error('x'), { code: 'EAGAIN' }) }, 'SPAWN'],
    [{ error: Object.assign(new Error('x'), { code: 'ETIMEDOUT' }), signal: 'SIGKILL' }, 'TIMEOUT'], [{ signal: 'SIGKILL', status: null }, 'SIGNAL'],
    [{ status: 3, signal: null }, 'INFRA'], [{ status: 0, signal: null }, null]]) {
    assert.equal(classifyChild(r, 1)?.[0] ?? null, kind, JSON.stringify(r));
  }
});

/* ------------------------------------------------------------ run */

let passed = 0, failed = 0, infra = 0, timedOut = 0;
for (const kind of ['new', 'kept']) {
  for (const c of cases.filter(x => x.kind === kind && (!ONLY || ONLY.includes(x.name)))) {
    const ctx = { infra: null };
    current = ctx;
    let timer;
    const outcome = await Promise.race([
      Promise.resolve().then(() => c.fn()).then(() => ({ ok: true }), error => ({ ok: false, error })),
      new Promise(r => { timer = setTimeout(() => r({ timeout: true }), WATCHDOG_MS); })]);
    clearTimeout(timer);
    current = null;
    // Classification first: a watchdog or a helper run's failure is never a behavioural result.
    if (outcome.timeout) { timedOut++; console.log(`TIMEOUT  [${kind}] ${c.name}: past ${WATCHDOG_MS} ms; no verdict, no further case run`); break; }
    if (ctx.infra || outcome.error?.infra) {
      infra++;
      const f = ctx.infra || { kind: outcome.error.infra, message: outcome.error.message };
      console.log(`${f.kind}  [${kind}] ${c.name}: ${f.message}`);
      continue;
    }
    if (outcome.ok) { passed++; console.log(`  ok    [${kind}] ${c.name}: ${c.label}`); }
    else { failed++; console.log(`FAIL  [${kind}] ${c.name}: ${c.label}\n${outcome.error?.stack || outcome.error}`); }
  }
  if (timedOut) break;
}
assert.ok(passed + failed + infra + timedOut > 0, `no case named ${ONLY}`);
idx.__resetPanelTaskForTests();
for (const line of evidence) console.log(`  evidence  ${line}`);
console.log(`\nprof9 tests: ${passed} passed, ${failed} failed, ${infra} infrastructure, ${timedOut} timed out.`);
if (!timedOut) await rm(tmp, { recursive: true, force: true }).catch(() => {});
process.exit(timedOut ? 124 : infra ? 125 : failed ? 1 : 0);
