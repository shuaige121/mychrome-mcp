#!/usr/bin/env node
/* TIER1 (owner 2026-11-29: 「agent 应该打开网页都是通过mychrome来操作，然后mychrome根据白名单来执行打开网页，根据情况是无头，还是
 * 打开加载，还是全接管」「在prompt层面应该就是 网页用mychome 执行启动，就完了，agent不需要知道那么多」).
 *   openTier   src/site-route.js: the tier of a key (takeover | loaded | headless), a closed reason, first match wins; every
 *              branch, each `why` against listed / user rule / evidence fresh, stale and none, local hosts, own properties only;
 *   router     createSiteRouter().tier: the sources (rules, saved scripts, the evidence file), a failure is takeover/route_failed;
 *   open_tab   through the real MCP server: `why` optional, the tier decided before the open and never a refusal, the row's
 *              tier / tierReason / tierServed / openWhy (closed sets, no URL); site_flow's own open records it on its row;
 *   tabTier    the tab's tier, re-decided when the tab reaches another site key;
 *   surface    site_route no longer listed; an older prompt's call gets the retired reply (zero bridge calls, one row);
 *              the instructions carry the one open_tab line and none of ROUTE9's routing lines.
 * Production path: the real server over the SDK's InMemoryTransport, a fake bridge whose every call is counted. No Chrome, no
 * input, no network, no real settings. Kinds: new (each FAILs on bc8d047), kept. TIER1_CASE=<name>[,…] runs those cases. */
import './isolate-settings.mjs';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';

const tmp = mkdtempSync(path.join(os.tmpdir(), 'tier1-'));
for (const k of Object.keys(process.env)) if (/^(CLAUDE_CODE_|KITTY_)/.test(k) || k === 'CLAUDECODE') delete process.env[k];
Object.assign(process.env, {
  HOME: path.join(tmp, 'home'), TMPDIR: tmp + '/',
  CHROME_BRIDGE_TAB_DIR: path.join(tmp, 'tabs'), CHROME_BRIDGE_LOCK: path.join(tmp, 'lock', 'input.lock'),
  CHROME_BRIDGE_AGENT_STATE: path.join(tmp, 'agent-window.json'), CHROME_BRIDGE_NOTIFY: '0', CHROME_BRIDGE_AGENT_NAME: 'tier1-test',
  CHROME_BRIDGE_HABITS: 'off', CHROME_BRIDGE_MENUBAR: '0', CHROME_BRIDGE_LANG: 'zh', CHROME_BRIDGE_WARM: '0',
  CHROME_BRIDGE_SWEEP: '0', CHROME_BRIDGE_RETRY_MAX_MS: '200', CHROME_BRIDGE_CALL_BUDGET_MS: '4000',
});
for (const k of ['MYCHROME_FOCUS_BACKEND', 'MYCHROME_FOCUS_CARBON_FLAG', 'MYCHROME_FOCUS_RERAISE', 'CHROME_BRIDGE_SECURE_WAIT_MS',
  'CHROME_BRIDGE_IDLE_S', 'CHROME_BRIDGE_IDLE_MAX_MS', 'CHROME_BRIDGE_TAKEOVER', 'CGEVENT_DRYRUN', 'CGEVENT_BIN',
  'CHROME_BRIDGE_CLICK_DIAGNOSTICS', 'CHROME_BRIDGE_TIMING_DETAIL', 'CHROME_BRIDGE_LAUNCHER_PID', 'CHROME_BRIDGE_WORKER',
  'CHROME_BRIDGE_CLIENT_PID']) delete process.env[k];
mkdirSync(path.join(tmp, 'lock'), { recursive: true });
mkdirSync(process.env.HOME, { recursive: true });
writeFileSync(process.env.CHROME_BRIDGE_AGENT_STATE, JSON.stringify({ byProfile: { Default: { windowId: 7, name: 'Me' } } }));

const idx = await import('../src/index.js');
const S = await import('../src/settings.js');
const P = await import('../src/peers.js');
const T = await import('../src/tabs.js');
const SR = await import('../src/site-route.js');
const { BridgeError } = await import('../src/bridge.js');
const { Client } = await import('@modelcontextprotocol/sdk/client/index.js');
const { InMemoryTransport } = await import('@modelcontextprotocol/sdk/inMemory.js');
const { CallToolResultSchema } = await import('@modelcontextprotocol/sdk/types.js');
const ONLY = process.env.TIER1_CASE ? process.env.TIER1_CASE.split(',') : null;
idx.__recordForTests(true);
idx.__notifyForTests({ send: () => {}, everyMs: 60_000 });

const SECRET = 'T1SECRET';
const DAY = 86_400_000, MIN = 60_000;
const NOW = Date.UTC(2026, 10, 29, 12, 0, 0);
const WHYS = [null, 'site_restricts_automation', 'needs_user_login', 'same_page_with_user', 'user_asked', 'other_tool_failed'];
const OPEN_LINE = 'Open web pages with open_tab; MyChrome picks headless, a loaded tab or full takeover by itself.';

/* ------------------------------------------------------------ harness */

const cases = [];
const add = (kind, name, label, fn) => cases.push({ kind, name, label, fn });
const evidence = [];
class WatchdogTimeout extends Error {}
async function within(promise, ms, label) {
  const TIMED_OUT = Symbol('timed_out');
  let timer;
  const r = await Promise.race([promise, new Promise(res => { timer = setTimeout(res, ms, TIMED_OUT); })]);
  clearTimeout(timer);
  if (r === TIMED_OUT) throw new WatchdogTimeout(`${label}: still running after ${ms} ms (watchdog)`);
  return r;
}

const bridgeCalls = [];
function refusingBridge(code = 'chrome_not_running') {
  const fake = {};
  for (const key of idx.__bridgeKeysForTests()) {
    fake[key] = key === 'keepAwake' ? (() => { bridgeCalls.push(key); return () => {}; })
      : key === 'disposePagePromptObserver' ? async () => { bridgeCalls.push(key); }
        : async () => { bridgeCalls.push(key); throw new BridgeError(code, 'tier1 fake bridge'); };
  }
  return fake;
}
idx.__setBridgeForTests(refusingBridge());
const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
await idx.__connectForTests(serverSide);
const client = new Client({ name: 'tier1-test', version: '1' }, { capabilities: {} });
await client.connect(clientSide);
const call = (name, args, ms = 30_000) => within(client.request({ method: 'tools/call', params: { name, arguments: args } },
  CallToolResultSchema, { timeout: 60_000 }), ms, `tools/call ${name}`);
const text = r => (r.content ?? []).map(c => c.text ?? '').join('\n');
const ACTIVITY = process.env.CHROME_BRIDGE_ACTIVITY;
const rows = () => (existsSync(ACTIVITY) ? readFileSync(ACTIVITY, 'utf8') : '').split('\n').filter(Boolean).map(l => JSON.parse(l));
const evidenceFile = () => SR.evidencePath(S.settingsPath());
const preset = recs => { mkdirSync(path.dirname(evidenceFile()), { recursive: true }); writeFileSync(evidenceFile(), JSON.stringify({ version: 1, sites: recs }), { mode: 0o600 }); };
function world({ now = NOW, scripts, scriptsMs, rules, recs } = {}) {
  rmSync(evidenceFile(), { force: true });
  if (recs) preset(recs);
  S.writeSettings({ siteRoutes: rules ?? [] });
  return idx.__siteRouteForTests({ now: () => now, ...(scripts ? { scripts } : {}), ...(scriptsMs ? { scriptsMs } : {}) });
}

/** A full open_tab (agentDisplay off) whose new tab `id` lands on `landing`; tab 10 is the user's page. As
 * test/site-route.test.mjs openTabBridge, with the page check clear unless `blocked`. */
function openTabBridge(landing, { id = 77, blocked = false } = {}) {
  let held = false;
  const fake = Object.fromEntries(idx.__bridgeKeysForTests().map(k => [k, async () => { bridgeCalls.push(k); throw new BridgeError('chrome_not_running', `B.${k}`); }]));
  const urls = { 10: 'https://user-page.example.net/home' };
  const target = tab => { const t = tab == null ? 10 : Number(tab);
    return { tabId: t, windowId: 7, chromePid: 42, cgWindow: 107, tabActive: true, minimized: false,
      bounds: { left: 20, top: 30, width: 1000, height: 800 }, url: urls[t] ?? 'about:blank', title: `t${t}` }; };
  const page = (kind, tab) => {
    const t = target(tab);
    if (kind === 'block') return { ok: true, blocked: blocked && t.tabId === id ? { kind: 'captcha', vendor: '', evidence: 'fixture check' } : null, target: t };
    if (kind === 'read') return { ok: true, text: '=== 这一屏\n[1] 按钮', count: 1, hint: '', opaque: 0, outline: [], target: t };
    if (kind === 'opener') return { ok: true, referrer: '', opener: false, target: t };
    throw new Error(`unexpected page script ${kind}`);
  };
  return Object.assign(fake, {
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
        if (req.op === 'recordNativeScene') return { ok: true, epoch: 1, restoreToken: 'r'.repeat(64) };
        if (req.op === 'revokeNative') return { ok: true, epoch: 1 };
        if (req.op === 'nativeChrome') return { ok: true, epoch: 1, operationId: req.operationId, inputDelivery: 'sent', stages: [], appFrontmost: true };
        if (['prime', 'panel'].includes(req.op)) return { ok: true };
        throw new Error(`unexpected synthetic session op ${req.op}`);
      },
      close: async () => { held = false; return { ok: true, epoch: 1, takeover: { active: false } }; }
    }),
    snapshotScene: async () => ({ appPid: 9, chromeWindow: 7, chromeTab: 10 }),
    restoreScene: async (_scene, { native }) => native({ kind: 'restoreScene' }, { policy: 'restore' }),
    listTabs: async () => ({ ok: true, frontmost: 'WeChat', chromePid: 42, windows: [{ id: 7, index: 1, minimized: false, mode: 'normal',
      tabs: Object.keys(urls).map(t => ({ id: Number(t), url: urls[t], title: `t${t}`, active: Number(t) === 10 })) }] }),
    pageScript: async kind => `fakePage(${JSON.stringify(kind)})`,
    pageDialog: async () => ({ ok: true, open: false }),
    ensureScreenAwake: async () => ({ woke: false, displays: 1, locked: false }),
    openNavigationObserver: async () => ({ startedAt: Date.now(), untouched: async () => true, close: async () => {} }),
    evalInPage: async (src, tab) => { bridgeCalls.push('evalInPage');
      return { ...JSON.parse(vm.runInNewContext(src, { fakePage: k => JSON.stringify(page(k, tab)) })), bounds: target(tab).bounds, target: target(tab) }; },
    chromeInfo: async tab => { bridgeCalls.push('chromeInfo'); return { ok: true, ...target(tab) }; },
    keepAwake: () => () => {}, disposePagePromptObserver: async () => {},
    selectTab: async () => ({ ok: true }),
    activateChrome: async tab => ({ ok: true, ...target(tab), targetOnTop: true, keyWindowIsTarget: true,
      geometry: { mode: 'fit-current', beforeBounds: { ...target(tab).bounds }, displayId: 1, branch: 'usable', changed: false, possiblyChanged: false } }),
    openTab: async asked => { bridgeCalls.push('openTab'); urls[id] = landing ?? asked; return { ok: true, tabId: id, windowId: 7 }; },
    cgevent: async args => {
      if (args[0] === 'idle') return { ok: true, idle: 100, keyIdle: 100, clickIdle: 100, held: [] };
      if (args[0] === 'mousepos') return { ok: true, x: 10, y: 20 };
      if (args[0] === 'displays') return { ok: true, locked: false, displaysAsleep: false, mouse: { x: 10, y: 20 },
        displays: [{ id: 1, isMain: true, boundsPoints: { x: 0, y: 0, w: 1920, h: 1080 } }] };
      if (args[0] === 'trust') return { ok: true, responsible: { name: 'kitty' } };
      throw new Error(`B.cgevent ${args[0]}`);
    },
    __urls: urls,
  });
}
/** One open_tab through the real server with the open fixture; returns the reply and the row it wrote. */
async function openVia(url, why, opts = {}) {
  idx.__resetPanelTaskForTests(); idx.__resetLedgerForTests();
  S.writeSettings({ agentDisplay: 'off' });
  const fake = openTabBridge(opts.landing ?? url, opts);
  idx.__setBridgeForTests(fake);
  const before = rows().length;
  try {
    const r = await call('open_tab', { url, ...(why ? { why } : {}) }, 60_000);
    const added = rows().slice(before).filter(x => x.tool === 'open_tab');
    assert.equal(added.length, 1, `open_tab rows: ${JSON.stringify(rows().slice(before))}`);
    return { r, row: added[0], fake };
  } finally {
    idx.__setBridgeForTests(refusingBridge()); idx.__resetPanelTaskForTests(); idx.__resetLedgerForTests();
    S.writeSettings({ agentDisplay: 'away' });
    await idx.taskPlanTool({ done: true }).catch(() => {});
    await T.forgetTab?.(opts.id ?? 77).catch?.(() => {});
  }
}
/** The fields every TIER1 open row may carry, beyond the common ones; nothing else may appear. */
const ROW_ALLOWED = new Set(['t', 'pid', 'who', 'color', 'tool', 'host', 'ok', 'code', 'ms', 'stage', 'inputDelivery', 'queueMs',
  'idleWaitMs', 'focusDriver', 'focusFallback', 'focusChild', 'tSpawnMs', 'tKeyMs', 'keyWindowIsTarget', 'axWindowMissing',
  'focusAppleActivate', 'tier', 'tierReason', 'tierServed', 'openWhy', 'firstErrorCode', 'firstErrorStage', 'blocker',
  'flowAction', 'flowRoute', 'flowRows', 'flowSiteCount', 'flowPages', 'flowComplete', 'flowStale', 'flowSteps',
  // HEADLESS2 (batch 22): why an open did not go headless (escalation: closed words, e.g. 'off' with the setting off).
  'escalation', 'tierFrom', 'browserStartMs']);
function rowPrivate(row, ...secrets) {
  const s = JSON.stringify(row);
  for (const bad of [SECRET, '/', '?', '#', 'https', ...secrets]) assert.ok(!s.includes(bad), `the row holds ${bad}: ${s}`);
  for (const k of Object.keys(row)) assert.ok(ROW_ALLOWED.has(k), `an unexpected row field ${k}: ${s}`);
}

/* ============================================================ openTier (pure) */

const fresh = { at: NOW - 2 * DAY, count: 1 }, stale = { at: NOW - 31 * DAY, count: 1 }, edge = { at: NOW - 30 * DAY, count: 1 };
const t = (tier, reason) => ({ tier, reason });
const tierOf = o => SR.openTier({ now: NOW, ...o });
/** The expected answer of a condition for each why: [no / other hint, needs_user_login, user page hint]. */
const MATRIX = [
  ['listed (BOT_HOSTILE)', { key: 'linkedin.com' }, [t('takeover', 'bot_hostile'), t('takeover', 'bot_hostile'), t('takeover', 'bot_hostile')]],
  ['user rule mychrome', { key: 'a.example', rule: { use: 'mychrome' } }, [t('takeover', 'user_rule'), t('takeover', 'user_rule'), t('takeover', 'user_rule')]],
  ['user rule headless', { key: 'a.example', rule: { use: 'headless' } }, [t('headless', 'user_rule'), t('loaded', 'login_needed'), t('loaded', 'user_page')]],
  ['user rule fetch', { key: 'a.example', rule: { use: 'fetch' } }, [t('headless', 'user_rule'), t('loaded', 'login_needed'), t('loaded', 'user_page')]],
  ['user rule headless on a listed key', { key: 'linkedin.com', rule: { use: 'headless' } }, [t('takeover', 'bot_hostile'), t('takeover', 'bot_hostile'), t('takeover', 'bot_hostile')]],
  ['user rule fetch with a fresh block', { key: 'a.example', rule: { use: 'fetch' }, evidence: { blocked: fresh } }, [t('takeover', 'blocked_seen'), t('takeover', 'blocked_seen'), t('takeover', 'blocked_seen')]],
  ['user rule headless with a fresh login', { key: 'a.example', rule: { use: 'headless' }, evidence: { login_required: fresh } }, [t('loaded', 'login_seen'), t('loaded', 'login_needed'), t('loaded', 'user_page')]],
  ['blocked fresh', { key: 'a.example', evidence: { blocked: fresh } }, [t('takeover', 'blocked_seen'), t('takeover', 'blocked_seen'), t('takeover', 'blocked_seen')]],
  ['blocked 30 days exactly', { key: 'a.example', evidence: { blocked: edge } }, [t('takeover', 'blocked_seen'), t('takeover', 'blocked_seen'), t('takeover', 'blocked_seen')]],
  ['blocked older than 30 days', { key: 'a.example', evidence: { blocked: stale } }, [t('headless', 'default_headless'), t('loaded', 'login_needed'), t('loaded', 'user_page')]],
  ['blocked from the future (> 1 day)', { key: 'a.example', evidence: { blocked: { at: NOW + 2 * DAY, count: 1 } } }, [t('headless', 'default_headless'), t('loaded', 'login_needed'), t('loaded', 'user_page')]],
  ['login_required fresh', { key: 'a.example', evidence: { login_required: fresh } }, [t('loaded', 'login_seen'), t('loaded', 'login_needed'), t('loaded', 'user_page')]],
  ['login_required stale', { key: 'a.example', evidence: { login_required: stale } }, [t('headless', 'default_headless'), t('loaded', 'login_needed'), t('loaded', 'user_page')]],
  ['saved script', { key: 'a.example', scripts: ['s1'] }, [t('loaded', 'saved_script'), t('loaded', 'login_needed'), t('loaded', 'user_page')]],
  ['no saved script (empty list)', { key: 'a.example', scripts: [] }, [t('headless', 'default_headless'), t('loaded', 'login_needed'), t('loaded', 'user_page')]],
  ['local host', { key: '127.0.0.1' }, [t('loaded', 'local'), t('loaded', 'login_needed'), t('loaded', 'user_page')]],
  ['worked_headless fresh', { key: 'a.example', evidence: { worked_headless: fresh } }, [t('headless', 'headless_worked'), t('loaded', 'login_needed'), t('loaded', 'user_page')]],
  ['worked_headless stale', { key: 'a.example', evidence: { worked_headless: stale } }, [t('headless', 'default_headless'), t('loaded', 'login_needed'), t('loaded', 'user_page')]],
  ['blocked fresh beside worked_headless', { key: 'a.example', evidence: { blocked: fresh, worked_headless: fresh } }, [t('takeover', 'blocked_seen'), t('takeover', 'blocked_seen'), t('takeover', 'blocked_seen')]],
  ['no evidence', { key: 'a.example' }, [t('headless', 'default_headless'), t('loaded', 'login_needed'), t('loaded', 'user_page')]],
];
const column = why => why === 'needs_user_login' ? 1 : SR.USER_PAGE_HINTS.includes(why) ? 2 : 0;

add('new', 'matrix', 'openTier: each why (none and the five) × listed, user rule (mychrome / headless / fetch, on a listed key, beside evidence), blocked (fresh, 30 d, stale, future), login (fresh, stale), saved script, local, worked_headless, none: the documented tier and reason; a list key never below takeover', async () => {
  assert.equal(typeof SR.openTier, 'function', 'no openTier in src/site-route.js');
  let n = 0;
  for (const [label, cond, want] of MATRIX) for (const why of WHYS) {
    const got = tierOf({ ...cond, hint: why });
    assert.deepEqual(got, want[column(why)], `${label} / why ${why}`);
    assert.ok(SR.TIERS.includes(got.tier) && SR.TIER_REASONS.includes(got.reason), `${label}: outside the closed sets`);
    n++;
  }
  for (const key of SR.BOT_HOSTILE) for (const why of WHYS) for (const use of ['headless', 'fetch', 'mychrome'])
    assert.equal(tierOf({ key, hint: why, rule: { use } }).tier, 'takeover', `${key} / ${why} / ${use}`);
  assert.deepEqual([...SR.TIERS], ['takeover', 'loaded', 'headless']);
  assert.deepEqual([...SR.USER_PAGE_HINTS], ['same_page_with_user', 'user_asked']);
  evidence.push(`matrix: ${n} cells + ${SR.BOT_HOSTILE.length * WHYS.length * 3} listed × rule cells`);
});

add('new', 'local-hosts', 'isLocalKey: localhost and *.localhost, 127/8, 10/8, 172.16/12, 192.168/16, 169.254/16, 0.0.0.0, [::1], fc00::/7, fe80::/10 are local (loaded); neighbours are not; keys come from the real hostKey', async () => {
  const yes = ['http://localhost:5173/', 'http://app.localhost/', 'http://127.0.0.1:3000/', 'http://127.255.0.9/', 'http://10.0.0.1/',
    'http://172.16.0.1/', 'http://172.31.255.255/', 'http://192.168.1.20/', 'http://169.254.1.1/', 'http://0.0.0.0/', 'http://[::1]:8080/',
    'http://[fc00::1]/', 'http://[fd12:3456::1]/', 'http://[fe80::1]/', 'http://[febf::1]/'];
  const no = ['http://172.15.0.1/', 'http://172.32.0.1/', 'http://192.169.1.1/', 'http://11.0.0.1/', 'http://169.255.0.1/', 'http://[2001:db8::1]/',
    'http://[fec0::1]/', 'http://[::2]/', 'https://localhost.example.com/', 'http://localhost.intranet/', 'http://notlocalhost/', 'http://intranet/', 'http://printer.local/', 'https://example.com/'];
  for (const u of yes) {
    const key = SR.keyOfUrl(u);
    assert.equal(SR.isLocalKey(key), true, `${u} (${key})`);
    assert.deepEqual(tierOf({ key }), t('loaded', 'local'), u);
  }
  for (const u of no) {
    const key = SR.keyOfUrl(u);
    assert.equal(SR.isLocalKey(key), false, `${u} (${key})`);
    assert.notEqual(tierOf({ key }).reason, 'local', u);
  }
  for (const k of [null, undefined, 5, '', '127.0.0', '1270.0.0.1']) assert.equal(SR.isLocalKey(k), false, String(k));
});

add('new', 'proto-keys', '__proto__ / constructor / prototype as a key, and inherited evidence, rule or script fields: only own properties count; nothing on Object.prototype changes', async () => {
  const before = Object.getOwnPropertyNames(Object.prototype).sort().join(',');
  for (const key of ['__proto__', 'constructor', 'prototype', 'hasOwnProperty']) {
    assert.deepEqual(tierOf({ key }), t('headless', 'default_headless'), key);
    assert.deepEqual(tierOf({ key, evidence: Object.create({ blocked: fresh, login_required: fresh }) }), t('headless', 'default_headless'), `${key}: inherited evidence`);
    assert.deepEqual(tierOf({ key, rule: Object.create({ use: 'mychrome' }) }), t('headless', 'default_headless'), `${key}: an inherited rule use`);
    const ev = Object.create(null); ev.blocked = fresh;
    assert.deepEqual(tierOf({ key, evidence: ev }), t('takeover', 'blocked_seen'), `${key}: own evidence`);
  }
  // Through the router and the evidence file: such keys are recorded and read as their own entries.
  const router = world({ recs: JSON.parse('{"__proto__":{"blocked":{"at":' + (NOW - DAY) + ',"count":1}},"constructor":{"login_required":{"at":' + (NOW - DAY) + ',"count":1}}}') });
  assert.deepEqual(await router.tier('http://__proto__/x'), { tier: 'takeover', reason: 'blocked_seen', key: '__proto__' });
  assert.deepEqual(await router.tier('http://constructor/'), { tier: 'loaded', reason: 'login_seen', key: 'constructor' });
  assert.deepEqual(await router.tier('http://prototype/'), { tier: 'headless', reason: 'default_headless', key: 'prototype' });
  S.writeSettings({ siteRoutes: [{ domain: '__proto__', use: 'mychrome' }] });
  assert.deepEqual(await router.tier('http://__proto__/'), { tier: 'takeover', reason: 'user_rule', key: '__proto__' });
  assert.deepEqual(await router.tier('http://constructor/'), { tier: 'loaded', reason: 'login_seen', key: 'constructor' });
  assert.equal(Object.getOwnPropertyNames(Object.prototype).sort().join(','), before);
  world();
});

/* ============================================================ the router (sources, failure) */

add('new', 'router-sources', 'router.tier reads the user\'s rules, the saved scripts for the origin and the evidence file at the router\'s clock; any URL length (key only); a failing or slow source, a throwing rule list or evidence read, or no key is takeover / route_failed', async () => {
  let r = world({ scripts: async o => (o === 'https://s-site.com' ? ['x'] : []), rules: [{ domain: 'm-site.com', use: 'mychrome' }, { domain: 'h-site.com', use: 'headless' }],
    recs: { 'b-site.com': { blocked: { at: NOW - DAY, count: 1 } }, 'old-site.com': { blocked: { at: NOW - 31 * DAY, count: 1 } }, 'l-site.com': { login_required: { at: NOW - DAY, count: 1 } } } });
  const got = async (u, h = null) => { const x = await r.tier(u, h); return [x.tier, x.reason]; };
  assert.deepEqual(await got('https://www.m-site.com/a'), ['takeover', 'user_rule']);
  assert.deepEqual(await got('https://h-site.com/'), ['headless', 'user_rule']);
  assert.deepEqual(await got('https://s-site.com/'), ['loaded', 'saved_script']);
  assert.deepEqual(await got('https://other.s-site.com/'), ['headless', 'default_headless'], 'another origin of the key has no script');
  assert.deepEqual(await got('https://b-site.com/'), ['takeover', 'blocked_seen']);
  assert.deepEqual(await got('https://old-site.com/'), ['headless', 'default_headless']);
  assert.deepEqual(await got('https://l-site.com/'), ['loaded', 'login_seen']);
  assert.deepEqual(await got('https://q.example/', 'user_asked'), ['loaded', 'user_page']);
  assert.deepEqual(await got(`https://www.linkedin.com/in/${'x'.repeat(3000)}`), ['takeover', 'bot_hostile'], 'a URL past 2,048 characters still keys');
  assert.equal((await r.tier(`https://www.q-site.com/${SECRET}?t=${SECRET}`)).key, 'q-site.com');
  // Failures: takeover, route_failed (never a refusal, never a throw).
  for (const u of ['http://a..b/', 'ftp://a.example/', 'not a url', '', null, 5]) assert.deepEqual(await r.tier(u), { tier: 'takeover', reason: 'route_failed', key: null }, String(u));
  r = world({ scripts: async () => { throw new Error(SECRET); } });
  assert.deepEqual(await got('https://q.example/'), ['takeover', 'route_failed'], 'a throwing script store');
  r = world({ scripts: () => new Promise(() => {}), scriptsMs: 30 });
  const t0 = Date.now();
  assert.deepEqual(await got('https://q.example/'), ['takeover', 'route_failed'], 'a script store that never answers');
  assert.ok(Date.now() - t0 < 2000, 'waited past scriptsMs');
  r = idx.__siteRouteForTests({ now: () => NOW, rules: () => { throw new Error(SECRET); } });
  assert.deepEqual(await got('https://q.example/'), ['takeover', 'route_failed'], 'a throwing rule list');
  r = idx.__siteRouteForTests({ now: () => NOW, store: { get: () => { throw new Error(SECRET); }, record: () => false } });
  assert.deepEqual(await got('https://q.example/'), ['takeover', 'route_failed'], 'a throwing evidence read');
  world();
});

/* ============================================================ open_tab through the server */

add('new', 'open-no-why', 'open_tab without why passes admission and opens (the tier decided, never a refusal): an unlisted site is decided headless and served takeover; the row carries tier, tierReason, tierServed and no openWhy; no URL part in the row', async () => {
  world({ now: Date.now() });
  const { r, row } = await openVia(`https://www.plain-site.example.org/a/${SECRET}?q=${SECRET}`, null);
  assert.notEqual(r.isError, true, text(r).slice(0, 300));
  assert.match(text(r), /新开标签 tab=77/);
  assert.ok(bridgeCalls.includes('openTab'));
  assert.deepEqual([row.ok, row.tier, row.tierReason, row.tierServed, 'openWhy' in row], [true, 'headless', 'default_headless', 'takeover', false]);
  rowPrivate(row);   // host is the hostname (the existing row contract); no path, query or scheme
  assert.ok(!JSON.stringify(r).includes('route_headless'));
});

add('new', 'open-each-why', 'open_tab for each why on a listed site (takeover, bot_hostile), an unlisted one (by the why), a site with a fresh block (takeover) and a local page (loaded): every open succeeds; the row\'s openWhy is the why', async () => {
  const seen = [];
  for (const why of WHYS) {
    for (const [url, recs, want] of [
      ['https://www.linkedin.com/feed/', null, ['takeover', 'bot_hostile']],
      ['https://docs.unlisted.example.org/', null, why === 'needs_user_login' ? ['loaded', 'login_needed'] : SR.USER_PAGE_HINTS.includes(why) ? ['loaded', 'user_page'] : ['headless', 'default_headless']],
      ['https://shop.blocked.example.net/', { 'example.net': { blocked: { at: Date.now() - DAY, count: 1 } } }, ['takeover', 'blocked_seen']],
      ['http://127.0.0.1:8080/', null, SR.USER_PAGE_HINTS.includes(why) ? ['loaded', 'user_page'] : why === 'needs_user_login' ? ['loaded', 'login_needed'] : ['loaded', 'local']]]) {
      world({ now: Date.now(), recs: recs ?? undefined });
      const { r, row } = await openVia(url, why);
      assert.notEqual(r.isError, true, `${url} ${why}: ${text(r).slice(0, 200)}`);
      assert.deepEqual([row.tier, row.tierReason, row.tierServed], [...want, 'takeover'], `${url} ${why}`);
      assert.equal(row.openWhy, why ?? undefined, `${url} ${why}`);
      rowPrivate(row, 'linkedin.com/feed');
      seen.push(`${row.tier}/${row.tierReason}`);
    }
  }
  world();
  evidence.push(`open-each-why: ${seen.length} opens; ${[...new Set(seen)].join(', ')}`);
});

add('new', 'open-route-failed', 'a router that throws never bricks open_tab: the open goes ahead, the row says takeover / route_failed', async () => {
  idx.__siteRouteForTests({ rules: () => { throw new Error(SECRET); } });
  const { r, row } = await openVia('https://any.example.com/', 'other_tool_failed');
  assert.notEqual(r.isError, true, text(r).slice(0, 200));
  assert.deepEqual([row.tier, row.tierReason, row.tierServed, row.openWhy], ['takeover', 'route_failed', 'takeover', 'other_tool_failed']);
  world();
});

/* ============================================================ tabTier */

add('new', 'tab-tier', 'tabTier: the opened tab keeps its tier on the same site key and is re-decided (with its hint) on another key; a tab this process did not open is decided as the user\'s page; an unreadable tab keeps its record or is route_failed; no URL read when one is given', async () => {
  assert.equal(typeof idx.tabTier, 'function', 'no tabTier export');
  world({ now: Date.now() });
  await openVia('https://www.plain-two.example.org/', 'other_tool_failed', { id: 78 });
  const opened = await idx.tabTier(78, { url: 'https://other.example.org/page' });
  assert.deepEqual([opened.tier, opened.reason, opened.key, opened.hint, opened.served], ['headless', 'default_headless', 'example.org', 'other_tool_failed', 'takeover']);
  const moved = await idx.tabTier(78, { url: 'https://www.linkedin.com/jobs' });
  assert.deepEqual([moved.tier, moved.reason, moved.key, moved.hint], ['takeover', 'bot_hostile', 'linkedin.com', 'other_tool_failed']);
  assert.deepEqual((await idx.tabTier(78, { url: 'https://www.linkedin.com/x' })).reason, 'bot_hostile', 'the new record is kept');
  const back = await idx.tabTier(78, { url: 'https://example.org/' });
  assert.deepEqual([back.tier, back.reason], ['headless', 'default_headless']);
  // A user-asked open carries its hint to the next site.
  await openVia('https://asked.example.com/', 'user_asked', { id: 79 });
  assert.deepEqual([(await idx.tabTier(79, { url: 'https://another.example.net/' })).reason, (await idx.tabTier(79, { url: 'https://another.example.net/' })).hint], ['user_page', 'user_asked']);
  // A tab this process never opened: the user's page.
  const users = await idx.tabTier(4242, { url: 'https://user-own.example.com/' });
  assert.deepEqual([users.tier, users.reason, users.hint], ['loaded', 'user_page', 'same_page_with_user']);
  assert.deepEqual([(await idx.tabTier(4243, { url: 'https://www.facebook.com/' })).tier], ['takeover']);
  // No url: chromeInfo is asked once; a refusing bridge leaves an opened tab its record and an unknown one route_failed.
  idx.__setBridgeForTests(refusingBridge());
  const before = bridgeCalls.length;
  assert.equal((await idx.tabTier(78)).reason, 'default_headless');
  assert.equal(bridgeCalls.slice(before).filter(k => k === 'chromeInfo').length, 1);
  const lost = await idx.tabTier(9999);
  assert.deepEqual([lost.tier, lost.reason], ['takeover', 'route_failed']);
  const n = bridgeCalls.length;
  await idx.tabTier(4242, { url: 'https://user-own.example.com/b' });
  assert.equal(bridgeCalls.length, n, 'a given URL still read the tab');
  for (const bad of [null, 'x', NaN, 1.5, 0, -1, true, [5], '', ' 7']) assert.deepEqual((await idx.tabTier(bad, { url: 'https://a.example/' })).reason, 'route_failed', String(bad));
  // Navigation through chromeInfo: the fixture's tab moves to another key.
  const fake = openTabBridge('https://www.instagram.com/p/1', { id: 78 });
  fake.__urls[78] = 'https://www.instagram.com/p/1';
  idx.__setBridgeForTests(fake);
  try { assert.deepEqual([(await idx.tabTier(78)).reason], ['bot_hostile']); } finally { idx.__setBridgeForTests(refusingBridge()); }
  const map = idx.__tabTiersForTests();
  assert.ok(map.size <= 256);
  for (const v of map.values()) assert.ok(SR.TIERS.includes(v.tier) && SR.TIER_REASONS.includes(v.reason));
  world();
});

/* ============================================================ site_flow's own open */

add('new', 'site-flow-open', 'site_flow apply opens through open_tab\'s own path (the production adapter open): the tier is decided there and lands on the site_flow row (headless for an unlisted site, loaded with a fresh login, takeover with a fresh block); no separate open_tab row', async () => {
  const { openRentals } = await import('./rentals-site.mjs');
  const { seed } = await import('./site-flow-harness.mjs');
  const { createCatalogStore } = await import('../src/catalog-store.js');
  const store = createCatalogStore({ dir: path.join(path.dirname(S.settingsPath()), 'catalogs') });
  await seed(store);
  const START = 'https://rentals.test/property-for-rent';
  const out = [];
  for (const [recs, want] of [[null, ['headless', 'default_headless']], [{ 'rentals.test': { login_required: { at: Date.now() - DAY, count: 1 } } }, ['loaded', 'login_seen']],
    [{ 'rentals.test': { blocked: { at: Date.now() - 17 * MIN, count: 1 } } }, ['takeover', 'blocked_seen']]]) {
    world({ now: Date.now(), recs: recs ?? undefined });
    await seed(store);
    idx.__siteFlowForTests(null);   // the production adapter: its open is openTabRun
    const fake = openTabBridge(null, { id: 81 }), pages = new Map();
    const pageAt = url => { if (!pages.has(url)) pages.set(url, openRentals(url, { settle: false })); return pages.get(url); };
    idx.__siteFlowForTests({
      catalogs: store, cooling: () => 0, owns: async () => true, admit: async () => {}, check() {}, finish: async () => {},
      read: async (tab, request) => { const p = await pageAt(fake.__urls[tab]); const x = p.run(request); if (!x.ok) throw new Error(x.error); return x; },
      close: async () => true, wait: async () => { await new Promise(r => setTimeout(r, 5)); } });
    idx.__resetPanelTaskForTests(); idx.__resetLedgerForTests();
    S.writeSettings({ agentDisplay: 'off' });
    idx.__setBridgeForTests(fake);
    const before = rows().length, opened = bridgeCalls.filter(k => k === 'openTab').length;
    try {
      const r = await call('site_flow', { action: 'apply', url: START, nonce: `tier1-${out.length}`, choices: { property_type: 'landed' } }, 60_000);
      assert.equal(bridgeCalls.filter(k => k === 'openTab').length, opened + 1, `the production open did not run: ${text(r).slice(0, 300)}`);
      const added = rows().slice(before);
      const flowRow = added.find(x => x.tool === 'site_flow');
      assert.ok(flowRow, JSON.stringify(added));
      assert.equal(added.filter(x => x.tool === 'open_tab').length, 0, 'the flow\'s open wrote its own open_tab row');
      assert.deepEqual([flowRow.tier, flowRow.tierReason, flowRow.tierServed, 'openWhy' in flowRow], [...want, 'takeover', false]);
      rowPrivate(flowRow, 'rentals.test/property');
      out.push(`${flowRow.tier}/${flowRow.tierReason}`);
    } finally {
      for (const p of pages.values()) (await p).close?.();
      idx.__setBridgeForTests(refusingBridge()); idx.__siteFlowForTests(null);
      idx.__resetPanelTaskForTests(); idx.__resetLedgerForTests(); S.writeSettings({ agentDisplay: 'away' });
      await idx.taskPlanTool({ done: true }).catch(() => {});
      await T.forgetTab?.(81).catch?.(() => {});
    }
  }
  world();
  evidence.push(`site-flow-open: ${out.join(', ')}`);
});

/* ============================================================ the activity row (closed sets) */

add('new', 'row-closed-sets', 'activityRecord keeps tier, tierReason, tierServed only together, all three from the closed sets, only on open_tab / site_flow rows; openWhy only on open_tab and only one of the five; anything else is dropped', async () => {
  const base = { tool: 'open_tab', ok: true, ms: 1, who: 'x', t: 1, pid: 1 };
  const rec = o => S.activityRecord({ ...base, ...o });
  const pick = r => ['tier', 'tierReason', 'tierServed', 'openWhy'].filter(k => k in r).map(k => `${k}=${r[k]}`).join(' ');
  assert.equal(pick(rec({ tier: 'loaded', tierReason: 'login_seen', tierServed: 'takeover', openWhy: 'user_asked' })), 'tier=loaded tierReason=login_seen tierServed=takeover openWhy=user_asked');
  assert.equal(pick(rec({ tool: 'site_flow', tier: 'headless', tierReason: 'default_headless', tierServed: 'takeover', openWhy: 'user_asked' })), 'tier=headless tierReason=default_headless tierServed=takeover');
  for (const tool of ['click', 'read_page', 'close_tab', 'site_route', 'auto_release'])
    assert.equal(pick(rec({ tool, tier: 'loaded', tierReason: 'local', tierServed: 'takeover', openWhy: 'user_asked' })), '', tool);
  for (const bad of [{ tier: 'fast' }, { tier: 'Takeover' }, { tierReason: 'route_headless' }, { tierReason: `https://${SECRET}` }, { tierServed: 'script' },
    { tierServed: undefined }, { tierReason: '__proto__' }, { tier: ['loaded'] }])
    assert.equal(pick(rec({ tier: 'loaded', tierReason: 'local', tierServed: 'takeover', ...bad })), '', JSON.stringify(bad));
  for (const why of ['because', 'site_route', `https://${SECRET}/`, 5, null, '__proto__']) assert.equal('openWhy' in rec({ openWhy: why }), false, String(why));
  for (const why of SR.OPEN_WHY) assert.equal(rec({ openWhy: why }).openWhy, why);
  for (const tier of SR.TIERS) for (const reason of SR.TIER_REASONS) assert.equal(rec({ tier, tierReason: reason, tierServed: tier }).tier, tier);
});

/* ============================================================ the agent-facing surface */

add('new', 'retired', 'site_route is not listed; a call from an older prompt (any arguments) gets the finite retired reply: not_sent, open_tab named, nothing echoed or recorded, zero bridge calls and page-event preempts; one row each (site_route, retired, no host); other site_route rows are never written', async () => {
  world();
  const listed = (await client.listTools()).tools.map(x => x.name);
  assert.equal(listed.includes('site_route'), false, 'site_route is still listed');
  assert.equal(idx.__toolsForTests().some(x => x.name === 'site_route'), false);
  const pe = idx.__pageEventsForTests().events, preempt = pe.preempt; let preempts = 0;
  pe.preempt = (...a) => { preempts++; return preempt.apply(pe, a); };
  const before = bridgeCalls.length, rowsBefore = rows().length;
  const ARGS = [{ url: 'https://www.linkedin.com/' }, { url: `https://a.example/${SECRET}`, report: 'blocked' }, { url: 'https://a.example/', need: 'login' }, {}, { url: 5 }, { [SECRET]: 1 }];
  try {
    for (const args of ARGS) {
      const r = await call('site_route', args);
      assert.equal(r.isError, true);
      assert.deepEqual(r.structuredContent?.error, { code: 'retired', inputDelivery: 'not_sent' });
      assert.match(text(r), /retired/); assert.match(text(r), /下一步：直接用 open_tab 打开网页/);
      assert.ok(!JSON.stringify(r).includes(SECRET) && !JSON.stringify(r).includes('example'), text(r));
    }
  } finally { pe.preempt = preempt; }
  assert.equal(bridgeCalls.length, before, 'a retired call reached the bridge');
  assert.equal(preempts, 0, 'a retired call preempted page events');
  assert.ok(!existsSync(evidenceFile()), 'a retired call recorded evidence');
  const added = rows().slice(rowsBefore);
  assert.equal(added.length, ARGS.length);
  for (const x of added) assert.deepEqual(Object.keys(x).sort(), ['code', 'color', 'host', 'inputDelivery', 'ms', 'ok', 'pid', 't', 'tool', 'who']);
  for (const x of added) assert.deepEqual([x.tool, x.code, x.ok, x.host, x.inputDelivery, x.ms], ['site_route', 'retired', false, null, 'not_sent', 0]);
  // settings.logActivity: a site_route row other than the retired one is never written.
  const n = rows().length;
  assert.equal(S.logActivity({ tool: 'site_route', ok: true, code: null, host: 'a.example' }), false);
  assert.equal(S.logActivity({ tool: 'site_route', ok: false, code: 'route_failed' }), false);
  assert.equal(rows().length, n);
});

add('new', 'schema-and-text', 'open_tab: why optional (still the five when given), one plain sentence without "Fallback only; say `why`"; the instructions carry the one open_tab line after the visible-page clause and none of ROUTE9\'s routing lines, in every peer combination and as served', async () => {
  const open = idx.__toolsForTests().find(x => x.name === 'open_tab');
  assert.deepEqual(open.inputSchema.required, ['url']);
  assert.deepEqual(open.inputSchema.properties.why.enum, [...SR.OPEN_WHY]);
  assert.doesNotMatch(open.description, /Fallback only|say `why`|site_route|route_headless/);
  assert.equal(open.description.split(/[.!?](?:\s|$)/).filter(Boolean).length, 1, `not one sentence: ${open.description}`);
  const FIELDS = [['playwrightMcp', [], ['Claude Code']], ['playwrightExtension', false, true], ['devtoolsMcp', [], ['Cursor']],
    ['playwrightLib', false, true], ['claudeInChrome', false, true], ['codexExtension', false, true]];
  for (let m = 0; m < 64; m++) {
    const p = Object.fromEntries(FIELDS.map(([k, off, on], i) => [k, (m >> i) & 1 ? on : off]));
    const r = P.routingInstructions(p);
    assert.equal(r.split(OPEN_LINE).length - 1, 1, `combination ${m}`);
    assert.ok(r.indexOf('use MyChrome on that exact tab') < r.indexOf(OPEN_LINE), `combination ${m}: the clause comes after the open_tab line`);
    for (const old of ['Which tool a site gets', 'site_route', '`use`: ', 'fetch → ', 'report "blocked"', 'take the next tool in its fallback list'])
      assert.ok(!r.includes(old), `combination ${m}: ${old}`);
  }
  const served = idx.serverInstructions({ home: path.join(tmp, 'no-peers'), execPath: '/nonexistent/node' });
  assert.equal(served.split(OPEN_LINE).length - 1, 1);
  assert.doesNotMatch(served, /site_route/);
  // validateOpenTabArgs: a why given must still be one of the five; the refusal names no other tool.
  await assert.rejects(idx.openTabTool({ url: 'https://a.example/', why: 'because' }), e => e.code === 'why_required' && /可以不填/.test(e.message) && !/WebFetch|Playwright|headless/.test(e.message));
});

/* ------------------------------------------------------------ run */

let passed = 0, failed = 0, timedOut = 0;
every: for (const kind of ['new', 'kept']) {
  for (const c of cases.filter(x => x.kind === kind && (!ONLY || ONLY.includes(x.name)))) {
    try { await within(c.fn(), 180_000, c.name); passed++; console.log(`  ok    [${kind}] ${c.name}: ${c.label}`); }
    catch (e) {
      if (e instanceof WatchdogTimeout) { timedOut++; console.log(`TIMEOUT  [${kind}] ${c.name}: ${c.label}\n  ${e.message}`); break every; }
      failed++; console.log(`FAIL  [${kind}] ${c.name}: ${c.label}\n${e.stack}`);
    }
  }
}
assert.ok(passed + failed + timedOut > 0, `no case named ${ONLY}`);
for (const line of evidence) console.log(`  evidence  ${line}`);
console.log(`\ntier1 tests: ${passed} passed, ${failed} failed${timedOut ? `, ${timedOut} watchdog timeout (exit 124)` : ''}.`);
await client.close().catch(() => {});
rmSync(tmp, { recursive: true, force: true });
process.exit(timedOut ? 124 : failed ? 1 : 0);
