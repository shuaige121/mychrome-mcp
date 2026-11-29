#!/usr/bin/env node
/* ROUTE9 (problems-20261101/contracts-batch9.md ROUTE9 + "Plan-review amendments r1" 2–6): `site_route {url, need?, report?}`
 * says which tool an agent uses for a site, decided by code (src/site-route.js), answered by the real server right after
 * admission (src/index.js siteRouteCall) with zero page-event, native or Chrome calls.
 *   key       the registrable domain under a root of the built-in PSL snapshot (the PSL's own answer there), a zone or a
 *             host under no root by its full hostname (never merged), IPs and localhost as themselves;
 *   decision  0 need user_page → mychrome; 1 user rule; 2 saved site script (STORE8 store, optional) → mychrome; 3 blocked
 *             ≤ 30 days → mychrome; 4 need login or login_required ≤ 30 days → mychrome; 5 worked_headless ≤ 30 days →
 *             headless; 1b BOT_HOSTILE → mychrome; 6 headless by default; `fallback` in ladder order;
 *   evidence  site-evidence.json next to the settings file: finite records (key, kind, at, count), 0600, ≤ 2000 keys,
 *             90 days; no URL, path, query or title; MyChrome's own finalised site_blocked refusal records "blocked" (B3);
 *   panel     the menu-bar section 「网站用哪个工具」 (src/menubar.swift): the same rule checks as src/settings.js, add/remove
 *             through the production views' own Button actions (`cbmenu --site-routes-sim`), zh and en.
 * Production path: the real server over the SDK's InMemoryTransport and Client, raw tools/call requests, a fake bridge whose
 * every call is counted. No Chrome, no input, no network, no real settings: a private HOME and settings file.
 * Kinds: new (each FAILs on 4baafcf: src/site-route.js absent, the other files at the base), guard (a limit of the new
 * code), kept (behaviour that passes on the base too). ROUTE9_CASE=<name>[,…] runs those cases; ROUTE9_WATCHDOG_MS shortens
 * every watchdog (a watchdog prints TIMEOUT, never FAIL, and the file exits 124); a child (bin/cbmenu) that cannot start,
 * ends by a signal, times out or exits with a reserved status is classified first (SPAWN / SIGNAL / TIMEOUT / INFRA line,
 * exit 125; TIMEOUT 124), and so is a missing dev dependency (tldts, the PSL oracle); ROUTE9_SELF_SIGNAL=1 ends this
 * process by SIGKILL at start (rerun.sh's signal proof). Every process this file starts goes through child()
 * (runs/ROUTE9/spawn-gate.py checks it statically); a cbmenu without the seam's mark (an older build, which would start a
 * panel on an unknown flag) is never started. */
import './isolate-settings.mjs';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';   // used only inside child() (runs/ROUTE9/spawn-gate.py)
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

if (process.env.ROUTE9_SELF_SIGNAL === '1') process.kill(process.pid, 'SIGKILL');
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CBMENU = process.env.CBMENU_BIN || path.join(ROOT, 'bin', 'cbmenu');
const tmp = mkdtempSync(path.join(os.tmpdir(), 'route9-'));
for (const k of Object.keys(process.env)) if (/^(CLAUDE_CODE_|KITTY_)/.test(k) || k === 'CLAUDECODE') delete process.env[k];
Object.assign(process.env, {
  HOME: path.join(tmp, 'home'), TMPDIR: tmp + '/',
  CHROME_BRIDGE_TAB_DIR: path.join(tmp, 'tabs'), CHROME_BRIDGE_LOCK: path.join(tmp, 'lock', 'input.lock'),
  CHROME_BRIDGE_AGENT_STATE: path.join(tmp, 'agent-window.json'), CHROME_BRIDGE_NOTIFY: '0', CHROME_BRIDGE_AGENT_NAME: 'route9-test',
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
const V = await import('../src/validate.js');
const T = await import('../src/tabs.js');
const SR = await import('../src/site-route.js').catch(() => null);   // 4baafcf has no such module: each new case FAILs
const { BridgeError } = await import('../src/bridge.js');
const { LOCK_DIR } = await import('../src/lock.js');
const { Client } = await import('@modelcontextprotocol/sdk/client/index.js');
const { InMemoryTransport } = await import('@modelcontextprotocol/sdk/inMemory.js');
const { CallToolResultSchema } = await import('@modelcontextprotocol/sdk/types.js');
const ONLY = process.env.ROUTE9_CASE ? process.env.ROUTE9_CASE.split(',') : null;
const sleep = ms => new Promise(r => setTimeout(r, ms));
idx.__recordForTests(true);
idx.__notifyForTests({ send: () => {}, everyMs: 60_000 });   // no real notification can leave this file

const SECRET = 'R9SECRET';
const DAY = 86_400_000;
const NOW = Date.UTC(2026, 10, 8, 12, 0, 0);
const TOOLS = idx.__toolsForTests();
/** The published definitions of the 19 tools before ROUTE9 (test/schema7.test.mjs), byte for byte, as of the last deliberate change. */
// integration 7+9: the 19 after TEXT7 (prose + annotations) were 'ac06e3778af4acd1c3044968b51703711e9d5c63b9b3daf6e6fe0c38d09deb34';
// WORDING1 (batch 15): description prose of the 19 changed (wait_for_user, task_plan, shorter wording); schemas unchanged (schemas-19):
// 'a7c1ff84d898ea64f6f13ed705a7dcbb3eeda719a59f10a1cd052b9036594ed8'. CATALOG1: site_flow in routines' place (2nd); the 18 others
// unchanged (KEPT18_SHA256, measured at 1644fea).
// TIER1: open_tab's description, its why description and why optional; site_route no longer served. Was
// 'b36360e6bc9c03f1a9f29b6df5ed140adf4ad6c9f04521359f786094bfc8b2d1' (the 19) and KEPT18 '2260ed99…0388fe5'. The 17 others
// (no site_flow, no open_tab) are byte-identical to bc8d047 (KEPT17_SHA256, measured on both).
const TOOLS19_SHA256 = 'befa925914a0258b70d0a550ae9b83bd922c6f72bfa01e815a0e8435e80afdf1';
const KEPT17_SHA256 = 'df9f69698bf6a54e9616a830d9ee983d60bce7709aa078559e6549ffdfe528cf';
const NAMES19 = ['page_event_ack', 'site_flow', 'list_tabs', 'open_tab', 'close_tab', 'read_page', 'click', 'type_text', 'screenshot',
  'click_at', 'press_key', 'hover', 'wake_screen', 'wait_for_user', 'answer_dialog', 'task_plan', 'select_option', 'upload_file', 'scroll'];

/* ------------------------------------------------------------ harness */

const cases = [];
const add = (kind, name, label, fn) => cases.push({ kind, name, label, fn });
const evidence = [];
class WatchdogTimeout extends Error {}
/** The test's own machinery failed (a child, a missing dev dependency): no verdict. SPAWN / SIGNAL / INFRA line, exit 125. */
class InfraFailure extends Error { constructor(kind, message) { super(message); this.kind = kind; } }
const WATCHDOG_MS = Number(process.env.ROUTE9_WATCHDOG_MS) > 0 ? Number(process.env.ROUTE9_WATCHDOG_MS) : null;
async function within(promise, ms, label) {
  const limit = WATCHDOG_MS ?? ms, TIMED_OUT = Symbol('timed_out');
  let timer;
  const r = await Promise.race([promise, new Promise(res => { timer = setTimeout(res, limit, TIMED_OUT); })]);
  clearTimeout(timer);
  if (r === TIMED_OUT) throw new WatchdogTimeout(`${label}: still running after ${limit} ms (watchdog)`);
  return r;
}
/** Every process this file starts. A timeout, a signal, a spawn failure or a reserved status (124, 125, ≥ 128) is a harness
 * line, never a verdict; any other non-zero exit is the child's own answer (returned with allowExit, else thrown). */
function child(file, args, opts, { allowExit = false } = {}) {
  const timeout = WATCHDOG_MS ?? opts.timeout;
  const r = spawnSync(file, args, { ...opts, timeout, killSignal: 'SIGKILL', encoding: 'utf8' });
  const what = `${path.basename(file)} ${args[0] ?? ''}`.trim();
  if (r.error?.code === 'ETIMEDOUT') throw new WatchdogTimeout(`${what} ran past ${timeout} ms`);
  if (r.error) throw new InfraFailure('SPAWN', `${what} could not start (${r.error.code ?? r.error.message})`);
  if (r.signal || r.status == null) throw new InfraFailure('SIGNAL', `${what} ended by ${r.signal ?? 'no exit status'}`);
  if (r.status === 124) throw new WatchdogTimeout(`${what} exited 124 (a timeout status)`);
  if (r.status === 125) throw new InfraFailure('INFRA', `${what} exited 125 (an infrastructure status)`);
  if (r.status >= 128) throw new InfraFailure('SIGNAL', `${what} exited ${r.status} (a signal status)`);
  if (r.status !== 0 && !allowExit) throw new Error(`${what} exited ${r.status}: ${String(r.stdout).slice(0, 300)} ${String(r.stderr).slice(0, 300)}`);
  return r;
}
/** The installed tldts (a dev dependency): the PSL oracle. Missing → INFRA (no verdict about the product);
 * ROUTE9_NO_PSL=1 makes it missing (rerun.sh's INFRA proof). */
async function psl() {
  try {
    if (process.env.ROUTE9_NO_PSL === '1') throw Object.assign(new Error('ROUTE9_NO_PSL'), { code: 'ERR_MODULE_NOT_FOUND' });
    const trie = await import('tldts/dist/cjs/src/data/trie.js');
    return { tldts: await import('tldts'), trie: trie.default ?? trie,
      version: (await import('tldts/package.json', { with: { type: 'json' } })).default.version };
  } catch (e) { throw new InfraFailure('INFRA', `the PSL oracle (dev dependency tldts) is not installed: ${e.code ?? e.message}`); }
}

/* ------------------------------------------------------------ fixture: fake bridge, spies, the transport */

const bridgeCalls = [];
/** Every bridge entry refuses (counted), as in test/schema7.test.mjs; `page` (below) answers a page check instead. */
function refusingBridge(code = 'chrome_not_running') {
  const fake = {};
  for (const key of idx.__bridgeKeysForTests()) {
    fake[key] = key === 'keepAwake' ? (() => { bridgeCalls.push(key); return () => {}; })
      : key === 'disposePagePromptObserver' ? async () => { bridgeCalls.push(key); }
        : async () => { bridgeCalls.push(key); throw new BridgeError(code, 'route9 fake bridge'); };
  }
  return fake;
}
idx.__setBridgeForTests(refusingBridge());
const preempts = [];
const pageEvents = idx.__pageEventsForTests().events;
const preempt = pageEvents.preempt;
pageEvents.preempt = (...a) => { preempts.push(a[0]); return preempt.apply(pageEvents, a); };
const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
await idx.__connectForTests(serverSide);
const client = new Client({ name: 'route9-test', version: '1' }, { capabilities: {} });
await client.connect(clientSide);

const call = (name, args, ms = 20_000) => within(client.request({ method: 'tools/call', params: { name, arguments: args } },
  CallToolResultSchema, { timeout: 60_000 }), ms, `tools/call ${name}`);
const text = r => (r.content ?? []).map(c => c.text ?? '').join('\n');
/** TIER1: site_route is no longer an MCP tool; the router (src/index.js siteRouteCall, its route_failed catch included)
 * still answers inside the server (open_tab's tier reads the same sources), so these cases call it directly. */
const routeCall = args => within(idx.__siteRouteCallForTests(args), 20_000, 'site router');
async function route(args) {
  const r = await routeCall(args);
  assert.notEqual(r.isError, true, `site_route refused: ${text(r).slice(0, 300)}`);
  const result = r.structuredContent?.result;
  assert.ok(result && typeof result === 'object', `no result: ${text(r).slice(0, 300)}`);
  assert.deepEqual(JSON.parse(text(r)), result, 'the text is the result');
  return result;
}
const ACTIVITY = process.env.CHROME_BRIDGE_ACTIVITY;
const rows = () => (existsSync(ACTIVITY) ? readFileSync(ACTIVITY, 'utf8') : '').split('\n').filter(Boolean).map(l => JSON.parse(l));
function tree(dir, out = []) {
  let names = [];
  try { names = readdirSync(dir).sort(); } catch { return out; }
  for (const n of names) {
    const p = path.join(dir, n), s = statSync(p, { throwIfNoEntry: false });
    if (s?.isDirectory()) tree(p, out); else if (s) out.push([path.relative(LOCK_DIR, p), readFileSync(p, 'utf8')]);
  }
  return out;
}
/** What any dispatched call changes: bridge calls, page-event preempts, presence/lock/task files, plan/hold, ledger, rows. */
function observe() {
  const ledger = idx.__ledgerForTests();
  const read = f => (existsSync(f) ? readFileSync(f, 'utf8') : null);
  const presence = JSON.parse(read(path.join(S.serversDir(LOCK_DIR), `${process.pid}.json`)) ?? '{}');
  return { bridge: bridgeCalls.length, preempt: preempts.length, lock: JSON.stringify(tree(LOCK_DIR)),
    task: read(path.join(path.dirname(LOCK_DIR), 'tasks', `${process.pid}.json`)), presence: JSON.stringify([presence.busy, presence.lastActionAt]),
    handover: idx.__handoverRefusalForTests(), hold: idx.__taskHoldForTests() === null,
    ledger: JSON.stringify([...ledger.tabs]) + ledger.seq, rows: rows().length };
}

/** r1 A1: the store's dictionaries have no prototype; compare their plain JSON form. */
const plain = o => JSON.parse(JSON.stringify(o));
const needSR = () => { assert.ok(typeof SR?.siteOf === 'function', 'src/site-route.js is missing (or exports nothing)'); return SR; };
const evidenceFile = () => needSR().evidencePath(S.settingsPath());
const evidenceText = () => (existsSync(evidenceFile()) ? readFileSync(evidenceFile(), 'utf8') : '');
const sites = () => (evidenceText() ? JSON.parse(evidenceText()).sites : {});
function world({ now = NOW, scripts, scriptsMs, rules } = {}) {
  assert.equal(typeof idx.__siteRouteForTests, 'function', 'no site_route router in src/index.js');
  rmSync(evidenceFile(), { force: true });
  S.writeSettings({ siteRoutes: rules ?? [] });
  return idx.__siteRouteForTests({ now: () => now, ...(scripts ? { scripts } : {}), ...(scriptsMs ? { scriptsMs } : {}) });
}
/** A preset evidence file (records as given: the file format, written as the store writes it). */
const preset = (recs) => { mkdirSync(path.dirname(evidenceFile()), { recursive: true }); writeFileSync(evidenceFile(), JSON.stringify({ version: 1, sites: recs }), { mode: 0o600 }); };

/* ============================================================ new: the key */

const KEYS = [
  ['https://www.google.com/search?q=x', 'google.com'], ['https://mail.google.com/', 'google.com'],
  ['https://www.bbc.co.uk/news', 'bbc.co.uk'], ['https://bbc.co.uk/', 'bbc.co.uk'], ['https://co.uk/', 'co.uk'],
  ['https://shop.example.com.sg/', 'example.com.sg'], ['https://www.example.com.cn/', 'example.com.cn'],
  ['https://www.example.co.jp/', 'example.co.jp'], ['https://www.example.com.au/', 'example.com.au'],
  ['https://alice.github.io/x', 'alice.github.io'], ['https://bob.github.io/', 'bob.github.io'], ['https://github.io/', 'github.io'],
  ['https://www.github.com/', 'github.com'], ['https://a.b.vercel.app/', 'b.vercel.app'], ['https://x.netlify.app/', 'x.netlify.app'],
  ['https://x.pages.dev/', 'x.pages.dev'], ['https://a.x.workers.dev/', 'x.workers.dev'], ['https://x.gitlab.io/', 'x.gitlab.io'],
  ['https://foo.herokuapp.com/', 'foo.herokuapp.com'], ['https://x.blogspot.com/', 'x.blogspot.com'], ['https://a.b.web.app/', 'b.web.app'],
  ['https://x.firebaseapp.com/', 'x.firebaseapp.com'], ['https://x.azurewebsites.net/', 'x.azurewebsites.net'],
  ['https://d111.cloudfront.net/', 'd111.cloudfront.net'], ['https://bucket.s3.amazonaws.com/k', 'bucket.s3.amazonaws.com'],
  ['https://x.y.s3.us-west-2.amazonaws.com/', 'x.y.s3.us-west-2.amazonaws.com'], ['https://alice.myshopify.com/', 'alice.myshopify.com'],
  ['https://x.y.z.appspot.com/', 'z.appspot.com'],
  ['https://www.example.jp/', 'www.example.jp'], ['https://www.example.ru/', 'www.example.ru'],
  ['http://127.0.0.1:3000/x', '127.0.0.1'], ['http://10.0.0.1/', '10.0.0.1'], ['http://[::1]:8080/', '[::1]'], ['http://[2001:db8::1]/', '[2001:db8::1]'],
  ['http://localhost:5173/', 'localhost'], ['http://app.localhost/', 'app.localhost'], ['http://intranet/', 'intranet'],
  ['https://WWW.Example.COM./a', 'example.com'], ['https://例子.中国/', 'xn--fsqu00a.xn--fiqs8s'],
  [`https://user:${SECRET}@www.example.com:8443/acct/${SECRET}?token=${SECRET}#${SECRET}`, 'example.com'],
];
const BAD_URLS = ['ftp://example.com/', 'file:///etc/passwd', 'javascript:alert(1)', 'not a url', '', 'http://', 'https://exa mple.com/',
  'http://a..b/', `https://example.com/${'a'.repeat(2100)}`, 5, null];

add('new', 'key-classes', 'keys: eTLD+1 under the roots (co.uk, com.sg, com.cn, co.jp, com.au), private suffixes keep tenants apart (github.io, vercel.app, …), a zone or a host under no root is its full hostname, IPs and localhost are themselves; no path, port or user part', async () => {
  const { siteOf, hostKey } = needSR();
  for (const [url, key] of KEYS) assert.equal(siteOf(url)?.key, key, url);
  for (const url of BAD_URLS) assert.equal(siteOf(url), null, String(url).slice(0, 60));
  assert.equal(hostKey('a..b'), null); assert.equal(hostKey('-a.com'), null); assert.equal(hostKey(5), null);
  assert.equal(siteOf('https://shop.example.co.uk:444/x').origin, 'https://shop.example.co.uk:444', 'the origin keeps scheme, host and port (saved scripts)');
  // the same, through the production server (the reply's site)
  world();
  for (const [url, key] of KEYS.slice(0, 12)) assert.equal((await route({ url })).site, key, url);
  evidence.push(`key-classes: ${KEYS.length} URLs keyed, ${BAD_URLS.length} refused`);
});

add('guard', 'psl-oracle', 'the built-in snapshot is the installed PSL (tldts): every root a rule, every rule under each root (outside zones) listed and nothing else, no exception rule there; each zone holds many rules and is no rule itself; for every rule\'s probes the key is the PSL\'s registrable domain, or the full hostname in a zone (finer, never coarser)', async () => {
  const { hostKey, ROOTS, ZONES } = needSR();
  const { tldts, trie, version } = await psl();
  const { nodeFlags, edgeStart, edgeLength, edgeChild, labelText, rulesRoot, exceptionsRoot } = trie;
  const off = new Uint32Array(edgeLength.length);
  for (let n = 0, o = 0; n < nodeFlags.length; n++) for (let e = edgeStart[n]; e < edgeStart[n + 1]; e++) { off[e] = o; o += edgeLength[e]; }
  const rulesOf = root => { const out = []; (function dfs(node, labels) { for (let e = edgeStart[node]; e < edgeStart[node + 1]; e++) {
    const ls = [labelText.slice(off[e], off[e] + edgeLength[e]), ...labels]; if (nodeFlags[edgeChild[e]]) out.push(ls.join('.')); dfs(edgeChild[e], ls); } })(root, []); return out; };
  const ascii = s => /^[\x21-\x7e]+$/.test(s);
  const all = rulesOf(rulesRoot).filter(ascii), exceptions = rulesOf(exceptionsRoot);
  const under = (s, r) => s.endsWith(`.${r}`);
  const rootOf = s => ROOTS.filter(r => under(s, r)).sort((a, b) => b.length - a.length)[0];
  for (const r of ROOTS) assert.ok(all.includes(r), `root ${r} is not a PSL rule`);
  assert.deepEqual(exceptions.filter(rootOf), [], 'exception rules under the roots');
  const inZone = s => ZONES.some(z => s === z || under(s, z));
  const expected = all.filter(s => rootOf(s) && !inZone(s));
  // The snapshot as the module holds it, read back from its own source (each rule relative to its root).
  const src = readFileSync(path.join(ROOT, 'src', 'site-route.js'), 'utf8');
  const block = src.slice(src.indexOf('const PSL_SNAPSHOT = `') + 22, src.indexOf('`;', src.indexOf('const PSL_SNAPSHOT = `')));
  const listed = block.split('\n').flatMap(l => { const m = l.match(/^([a-z0-9.-]+):(.*)$/); return m ? m[2].split(' ').filter(Boolean).map(x => `${x}.${m[1]}`) : []; });
  const missing = expected.filter(s => !listed.includes(s)), extra = listed.filter(s => !expected.includes(s));
  if (missing.length || extra.length) {
    const byRoot = new Map(ROOTS.map(r => [r, []]));
    for (const s of expected) byRoot.get(rootOf(s)).push(s.slice(0, -(rootOf(s).length + 1)));
    console.log(`        regenerated snapshot (tldts ${version}):\n` + [...byRoot].map(([r, l]) => `${r}: ${l.sort().join(' ')}`).join('\n'));
  }
  assert.deepEqual([missing.slice(0, 10), extra.slice(0, 10)], [[], []], `snapshot differs from tldts ${version}: ${missing.length} missing, ${extra.length} extra`);
  for (const z of ZONES) {
    assert.ok(rootOf(z) && !all.includes(z), `zone ${z}`);
    assert.ok(all.filter(s => under(s, z)).length >= 6, `zone ${z} holds few rules`);
  }
  let probes = 0, finer = 0;
  const domain = h => tldts.getDomain(h, { allowPrivateDomains: true });
  for (const r of all.filter(rootOf)) {
    const base = r.replace(/^\*\./, 'w.');
    for (const host of [base, `a.${base}`, `b.a.${base}`]) {
      probes++;
      const key = hostKey(host), d = domain(host);
      if (inZone(host)) {
        assert.equal(key, host, host); finer++;
        assert.ok(d === null || host === d || host.endsWith(`.${d}`), `${host}: the PSL domain ${d} is not a suffix`);
      } else assert.equal(key, d ?? host, host);
    }
  }
  for (const host of ['www.example.jp', 'a.b.example.ru', 'x.y.example.us']) { assert.equal(hostKey(host), host); probes++; }
  evidence.push(`psl-oracle: tldts ${version}; ${ROOTS.length} roots, ${listed.length} rules, ${ZONES.length} zones; ${probes} probes (${finer} in zones: full hostname)`);
});

/* ============================================================ new: the decision */

add('new', 'decide-precedence', 'precedence (first match wins): user_page > user rule > BOT_HOSTILE > saved script > blocked ≤ 30 d > need login | login_required ≤ 30 d > worked_headless ≤ 30 d > headless by default; fallback in ladder order; since from the record', async () => {
  const { decide, RULE_TEXT, LADDER, BOT_HOSTILE } = needSR();
  const at = d => ({ at: NOW - d * DAY, count: 1 });
  const rule = u => ({ domain: 'example.com', use: u });
  const D = o => decide({ key: 'example.com', now: NOW, ...o });
  const H = o => decide({ key: 'linkedin.com', now: NOW, ...o });
  const cases = [
    // [what, input, use, reason]
    ['user_page beats a fetch rule and blocks', { need: 'user_page', rule: rule('fetch'), evidence: { blocked: at(1) } }, 'mychrome', 'user_page'],
    ['a user rule beats scripts and evidence', { rule: rule('headless'), scripts: ['s'], evidence: { blocked: at(1), login_required: at(1) } }, 'headless', 'user_rule'],
    ['a user rule beats a login need', { need: 'login', rule: rule('fetch') }, 'fetch', 'user_rule'],
    ['a saved script beats blocks and worked_headless (amendment 4)', { scripts: ['login-flow'], evidence: { blocked: at(1), worked_headless: at(0) } }, 'mychrome', 'saved_script'],
    ['blocked beats a newer worked_headless', { evidence: { blocked: at(10), worked_headless: at(1) } }, 'mychrome', 'blocked_seen'],
    ['blocked beats a login need', { need: 'login', evidence: { blocked: at(2) } }, 'mychrome', 'blocked_seen'],
    ['a login need beats worked_headless', { need: 'login', evidence: { worked_headless: at(1) } }, 'mychrome', 'login_needed'],
    ['login_required beats worked_headless', { evidence: { login_required: at(20), worked_headless: at(1) } }, 'mychrome', 'login_seen'],
    ['worked_headless alone', { evidence: { worked_headless: at(29) } }, 'headless', 'headless_worked'],
    ['need public, nothing known', { need: 'public' }, 'headless', 'default_headless'],
    ['nothing known', {}, 'headless', 'default_headless'],
    ['an empty script list is no script', { scripts: [] }, 'headless', 'default_headless'],
    ['a rule with mychrome', { rule: rule('mychrome') }, 'mychrome', 'user_rule'],
  ];
  for (const [what, input, use, reason] of cases) {
    const r = D(input);
    assert.deepEqual([r.use, r.reason], [use, reason], what);
    assert.equal(r.site, 'example.com', what);
    assert.deepEqual(r.fallback, LADDER.slice(LADDER.indexOf(use) + 1), what);
  }
  // 1b: a bot-hostile site goes to MyChrome over scripts, evidence and needs; only user_page and the user's own rule come first
  assert.deepEqual([H({}).use, H({}).reason], ['mychrome', 'bot_hostile']);
  assert.deepEqual(H({}).fallback, []);
  assert.equal(H({ evidence: { worked_headless: at(0) } }).reason, 'bot_hostile', 'worked_headless never overrides the list');
  assert.equal(H({ need: 'public' }).reason, 'bot_hostile', 'need public never overrides the list');
  assert.equal(H({ scripts: ['s'] }).reason, 'bot_hostile');
  assert.deepEqual([H({ rule: { domain: 'linkedin.com', use: 'headless' } }).use, H({ rule: { domain: 'linkedin.com', use: 'headless' } }).reason], ['headless', 'user_rule'], "the user's rule overrides the list");
  assert.equal(H({ need: 'user_page' }).reason, 'user_page');
  for (const k of ['linkedin.com', 'propertyguru.com.sg', 'commercialguru.com.sg', 'facebook.com', 'instagram.com']) assert.ok(BOT_HOSTILE.includes(k), k);
  assert.deepEqual(LADDER, ['fetch', 'headless', 'mychrome']);
  assert.deepEqual(D({ rule: rule('fetch') }).fallback, ['headless', 'mychrome']);
  assert.deepEqual(D({ rule: rule('mychrome') }).fallback, []);
  assert.equal(D({ rule: { ...rule('headless'), profile: 'robin@example.test' } }).profileHint, 'robin@example.test');
  assert.equal('profileHint' in D({ rule: rule('headless') }), false);
  assert.deepEqual(D({ scripts: ['a', 'b'] }).script, ['a', 'b']);
  const ask = D({});
  assert.deepEqual([ask.use, ask.reason], ['headless', 'default_headless']); assert.equal('rule' in ask, false);
  assert.ok(RULE_TEXT.length <= 200, `${RULE_TEXT.length}`);
  for (const w of ['fetch', 'headless', 'mychrome', 'login', '403/429']) assert.ok(RULE_TEXT.includes(w), w);
  assert.equal(D({ evidence: { blocked: at(3) } }).since, new Date(NOW - 3 * DAY).toISOString());
  assert.equal(D({ evidence: { login_required: at(4) } }).since, new Date(NOW - 4 * DAY).toISOString());
  assert.equal(D({ evidence: { worked_headless: at(5) } }).since, new Date(NOW - 5 * DAY).toISOString());
  for (const r of [D({ need: 'user_page' }), D({ rule: rule('fetch') }), D({ scripts: ['s'] }), D({ need: 'login' }), ask]) assert.equal('since' in r, false);
  for (const r of cases.map(c => D(c[1]))) assert.deepEqual(Object.keys(r).filter(k => !['use', 'reason', 'site', 'fallback', 'since', 'script', 'profileHint', 'rule'].includes(k)), []);
});

add('new', 'expiry', 'evidence decides for 30 days (30 d exactly still counts, 30 d + 1 ms not); a record from the future (> 1 day) is ignored; the file keeps 90 days', async () => {
  const { decide, cleanEvidence } = needSR();
  for (const [kind, use] of [['blocked', 'mychrome'], ['login_required', 'mychrome'], ['worked_headless', 'headless']]) {
    assert.equal(decide({ key: 'x', now: NOW, evidence: { [kind]: { at: NOW - 30 * DAY, count: 1 } } }).use, use, `${kind} at 30 days`);
    assert.equal(decide({ key: 'x', now: NOW, evidence: { [kind]: { at: NOW - 30 * DAY - 1, count: 1 } } }).reason, 'default_headless', `${kind} past 30 days`);
    assert.equal(decide({ key: 'x', now: NOW, evidence: { [kind]: { at: NOW + DAY, count: 1 } } }).use, use, `${kind} a day ahead (clock skew)`);
    assert.equal(decide({ key: 'x', now: NOW, evidence: { [kind]: { at: NOW + DAY + 1, count: 1 } } }).reason, 'default_headless', `${kind} from the future`);
  }
  const clean = cleanEvidence({ version: 1, sites: { 'a.com': { blocked: { at: NOW - 90 * DAY, count: 2 }, worked_headless: { at: NOW - 90 * DAY - 1, count: 1 } },
    'b.com': { login_required: { at: NOW + DAY + 1, count: 1 } } } }, NOW);
  assert.deepEqual(plain(clean), { 'a.com': { blocked: { at: NOW - 90 * DAY, count: 2 } } });
  // through the server: an old blocked record no longer routes; a write drops records past 90 days
  world();
  preset({ 'old.example': { blocked: { at: NOW - 31 * DAY, count: 4 } }, 'gone.example': { blocked: { at: NOW - 91 * DAY, count: 1 } } });
  assert.equal((await route({ url: 'https://old.example/' })).use, 'headless');
  await route({ url: 'https://new.example/', report: 'blocked' });
  assert.deepEqual(Object.keys(sites()).sort(), ['new.example', 'old.example']);
});

add('new', 'report-recording', 'report records one finite sighting (recorded: true) and the next answer follows it: worked_headless → headless, blocked → mychrome over it, login_required → mychrome; counts grow; the file holds only {version, sites: {key: {kind: {at, count}}}}, 0600', async () => {
  world();
  const url = 'https://app.example.org/dash';
  let r = await route({ url, report: 'worked_headless' });
  assert.deepEqual([r.use, r.reason, r.recorded, r.since], ['headless', 'headless_worked', true, new Date(NOW).toISOString()]);
  r = await route({ url: 'https://www.example.org/' });
  assert.deepEqual([r.use, r.reason, 'recorded' in r], ['headless', 'headless_worked', false], 'the same key, no report');
  await route({ url, report: 'worked_headless' });
  assert.equal(sites()['example.org'].worked_headless.count, 2);
  r = await route({ url, report: 'blocked' });
  assert.deepEqual([r.use, r.reason, r.recorded], ['mychrome', 'blocked_seen', true]);
  r = await route({ url: 'https://other.example.net/', report: 'login_required' });
  assert.deepEqual([r.use, r.reason], ['mychrome', 'login_seen']);
  assert.deepEqual(sites(), { 'example.org': { worked_headless: { at: NOW, count: 2 }, blocked: { at: NOW, count: 1 } },
    'example.net': { login_required: { at: NOW, count: 1 } } });
  assert.deepEqual(Object.keys(JSON.parse(evidenceText())), ['version', 'sites']);
  assert.equal(statSync(evidenceFile()).mode & 0o777, 0o600);
  // a report on a URL the router cannot key records nothing
  const bad = await routeCall({ url: 'https://exa mple.com/', report: 'blocked' });
  assert.equal(bad.structuredContent?.error?.code, 'bad_url');
  assert.deepEqual(Object.keys(sites()).sort(), ['example.net', 'example.org']);
});

add('new', 'bounds', 'the store keeps at most 2000 keys (the least recently seen go), counts are capped, invalid records are dropped (a URL-like key, an unknown kind, a non-integer time, a zero count); record() refuses a bad key or kind', async () => {
  const { createEvidenceStore, EVIDENCE_MAX_KEYS } = needSR();
  assert.equal(EVIDENCE_MAX_KEYS, 2000);
  const file = path.join(tmp, 'bounds', 'site-evidence.json');
  mkdirSync(path.dirname(file), { recursive: true });
  const recs = {};
  for (let i = 0; i < 2000; i++) recs[`s${i}.example`] = { blocked: { at: NOW - DAY - i * 1000, count: 1 } };
  recs['https://x.example/a?b'] = { blocked: { at: NOW, count: 1 } };
  recs['ok.example'] = { blocked: { at: NOW, count: 1 }, visited: { at: NOW, count: 1 }, login_required: { at: 1.5, count: 1 }, worked_headless: { at: NOW, count: 0 } };
  writeFileSync(file, JSON.stringify({ version: 1, sites: recs }));
  const store = createEvidenceStore({ file, now: () => NOW });
  assert.deepEqual(plain(store.get('https://x.example/a?b')), {});
  assert.deepEqual(plain(store.get('ok.example')), { blocked: { at: NOW, count: 1 } });
  assert.equal(store.record('fresh.example', 'blocked'), true);
  const kept = JSON.parse(readFileSync(file, 'utf8')).sites;
  assert.equal(Object.keys(kept).length, 2000);
  assert.ok(kept['fresh.example'] && kept['ok.example'] && kept['s0.example'], 'the newest are kept');
  assert.ok(!kept['s1999.example'] && !kept['s1998.example'], 'the least recently seen went first');
  assert.equal(Object.keys(kept).some(k => /[/?:#@ ]/.test(k)), false);
  for (const [key, kind] of [['a/b', 'blocked'], ['x.example', 'visited'], ['', 'blocked'], [`${'a'.repeat(256)}`, 'blocked']]) assert.equal(store.record(key, kind), false, key);
  writeFileSync(file, JSON.stringify({ version: 1, sites: { 'c.example': { blocked: { at: NOW, count: 1_000_000 } } } }));
  store.record('c.example', 'blocked');
  assert.equal(JSON.parse(readFileSync(file, 'utf8')).sites['c.example'].blocked.count, 1_000_000, 'capped');
  writeFileSync(file, '{ not json');
  assert.deepEqual(plain(store.get('c.example')), {}); assert.equal(store.record('c.example', 'blocked'), true, 'a broken file is our cache: replaced');
});

add('new', 'store-files', 'the evidence file is replaced atomically (a new file renamed over it: a new inode each write, no temp file left), never read through a symlink, and written by one writer at a time: a live writer\'s lock makes record() give up (false, nothing written), a dead writer\'s lock is reclaimed', async () => {
  const { createEvidenceStore } = needSR();
  const dir = path.join(tmp, 'store-files'); mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'site-evidence.json'), store = createEvidenceStore({ file, now: () => NOW });
  assert.equal(store.record('a.example', 'blocked'), true);
  const ino = statSync(file).ino;
  assert.equal(store.record('a.example', 'blocked'), true);
  assert.notEqual(statSync(file).ino, ino, 'written in place, not renamed over');
  assert.deepEqual(readdirSync(dir).sort(), ['site-evidence.json']);
  // a symlink in its place is not followed
  const other = path.join(dir, 'other.json');
  writeFileSync(other, JSON.stringify({ version: 1, sites: { 'linked.example': { blocked: { at: NOW, count: 1 } } } }));
  rmSync(file); symlinkSync(other, file);
  assert.deepEqual(plain(store.get('linked.example')), {}, 'read through a symlink');
  rmSync(file);
  // a live writer's lock (this process): record gives up within its wait, writes nothing, leaves the lock
  symlinkSync(`${process.pid}:held`, `${file}.lock`);
  const t0 = Date.now();
  assert.equal(store.record('b.example', 'blocked'), false, 'wrote past a live lock');
  assert.ok(Date.now() - t0 >= 400 && Date.now() - t0 < 3000, `${Date.now() - t0} ms`);
  assert.equal(existsSync(file), false);
  assert.equal(readlinkSync(`${file}.lock`), `${process.pid}:held`);
  rmSync(`${file}.lock`);
  // a dead writer's lock is reclaimed
  const dead = child('/usr/bin/true', [], { timeout: 10_000 }).pid;
  symlinkSync(`${dead}:gone`, `${file}.lock`);
  assert.equal(store.record('c.example', 'blocked'), true, 'a dead writer\'s lock was not reclaimed');
  assert.equal(lstatSync(`${file}.lock`, { throwIfNoEntry: false }), undefined, 'the lock is released');
  assert.deepEqual(Object.keys(JSON.parse(readFileSync(file, 'utf8')).sites), ['c.example']);
});

add('new', 'privacy', 'no URL part but the key is ever stored or answered: the evidence file and the reply hold no path, query, fragment, port or user part; site_route writes no activity row', async () => {
  world();
  const url = `https://user:${SECRET}@login.Bank-x.co.uk:8443/acct/${SECRET}?token=${SECRET}#${SECRET}`;
  const before = rows().length;
  const r = await routeCall({ url, report: 'blocked' });
  assert.ok(!JSON.stringify(r).includes(SECRET), 'the reply echoed a URL part');
  assert.equal(r.structuredContent.result.site, 'bank-x.co.uk');
  const file = evidenceText();
  for (const bad of [SECRET, 'acct', 'token', '8443', 'login.', 'user', '/', '?', '#', 'https']) assert.ok(!file.includes(bad), `the file holds ${bad}`);
  assert.equal(rows().length, before, 'an activity row was written');
  assert.equal(rows().some(x => x.tool === 'site_route'), false);
});

add('new', 'scripts-source', 'saved scripts (STORE8, optional): the store\'s list for the origin gives sorted usable names (≤ 5, corrupt/unreadable skipped) → mychrome + script; no store on this branch, a failing load, a failing or hanging list → skipped', async () => {
  const { storeScripts } = needSR();
  const asked = [];
  const fakeStore = list => ({ createSiteScriptStore: () => ({ list: async q => { asked.push(q); return list; } }) });
  const names = await storeScripts({ load: async () => fakeStore([{ name: 'zeta' }, { name: 'alpha', status: 'corrupt' }, { name: 'beta' },
    { name: 'c' }, { name: 'd' }, { name: 'e' }, { name: 'f' }, { notName: 1 }]) })('https://shop.example.com');
  assert.deepEqual(names, ['beta', 'c', 'd', 'e', 'f']);
  assert.deepEqual(asked, [{ site: 'https://shop.example.com' }]);
  assert.equal(await storeScripts()('https://shop.example.com'), null, 'this branch has no src/site-scripts.js: the source is absent');
  assert.equal(await storeScripts({ load: async () => { throw new Error('boom'); } })('https://a.example'), null);
  assert.equal(await storeScripts({ load: async () => ({}) })('https://a.example'), null);
  // through the server: a fake source, the origin it is asked for, and the decision
  const seen = [];
  world({ scripts: async origin => { seen.push(origin); return origin === 'https://shop.example.com:8443' ? ['checkout'] : []; } });
  let r = await route({ url: 'https://shop.example.com:8443/cart?x=1' });
  assert.deepEqual([r.use, r.reason, r.script], ['mychrome', 'saved_script', ['checkout']]);
  assert.deepEqual(seen, ['https://shop.example.com:8443']);
  assert.equal((await route({ url: 'https://shop.example.com/' })).use, 'headless', 'another origin of the key has no script');
  world({ scripts: async () => { throw new Error('store broke'); } });
  assert.equal((await route({ url: 'https://shop.example.com/', report: 'worked_headless' })).use, 'headless', 'a failing store is skipped');
  world({ scripts: () => new Promise(() => {}), scriptsMs: 50 });
  // A bounded assertion (not a watchdog): an answer held by the hanging store FAILs here.
  const t0 = Date.now(), answer = route({ url: 'https://shop.example.com/' }), late = Symbol('late');
  answer.catch(() => {});
  let timer;
  const first = await Promise.race([answer, new Promise(res => { timer = setTimeout(res, 3000, late); })]);
  clearTimeout(timer);
  assert.notEqual(first, late, 'a hanging store held the answer');
  assert.equal(first.use, 'headless', 'a hanging store is skipped');
  assert.ok(Date.now() - t0 < 2000, `${Date.now() - t0} ms`);
  world();   // the production default source (absent here)
  assert.equal((await route({ url: 'https://shop.example.com/' })).use, 'headless');
});

add('new', 'user-rules', 'user rules (settings siteRoutes): matched by key (www.github.com covers gist.github.com; alice.github.io never bob.github.io), the rule\'s profile as profileHint, first rule of a key wins; an invalid list is ignored whole; the list starts empty (no seeded rules)', async () => {
  assert.deepEqual(S.SETTINGS.siteRoutes?.def, [], 'the default list is empty');
  assert.deepEqual(S.get('siteRoutes', { CHROME_BRIDGE_SETTINGS: path.join(tmp, 'none', 'settings.json') }), []);
  world({ rules: [{ domain: 'www.github.com', use: 'headless', profile: 'Robin' }, { domain: 'github.com', use: 'fetch' },
    { domain: 'alice.github.io', use: 'fetch' }, { domain: '127.0.0.1', use: 'mychrome' }] });
  let r = await route({ url: 'https://gist.github.com/x' });
  assert.deepEqual([r.use, r.reason, r.profileHint, r.fallback], ['headless', 'user_rule', 'Robin', ['mychrome']]);
  assert.equal((await route({ url: 'https://alice.github.io/' })).use, 'fetch');
  assert.equal((await route({ url: 'https://bob.github.io/' })).use, 'headless', 'a tenant rule never covers another tenant');
  assert.equal((await route({ url: 'http://127.0.0.1:9000/' })).use, 'mychrome');
  r = await route({ url: 'https://gist.github.com/', need: 'user_page' });
  assert.deepEqual([r.use, r.reason], ['mychrome', 'user_page'], 'the user\'s own page beats a rule');
  writeFileSync(S.settingsPath(), JSON.stringify({ siteRoutes: [{ domain: 'github.com', use: 'headless' }, { domain: 'BAD DOMAIN', use: 'fetch' }] }));
  assert.equal((await route({ url: 'https://github.com/' })).reason, 'default_headless', 'an invalid list is not half-applied');
});

/* ============================================================ new: the production boundary */

add('new', 'zero-calls', 'B4: every site_route answer (each source, a report, a bad URL, while paused) comes from its own branch: zero bridge (Chrome/native) calls, zero page-event preempts, no presence/lock/task file, plan, hold, ledger or row change; a read_page on the same fixture does reach the bridge and preempt (the spies work)', async () => {
  world({ scripts: async o => (o === 'https://s.example' ? ['x'] : []), rules: [{ domain: 'r.example', use: 'fetch' }] });
  preset({ 'b.example': { blocked: { at: NOW, count: 1 } } });
  const before = observe();
  const answers = [];
  for (const args of [{ url: 'https://r.example/' }, { url: 'https://s.example/' }, { url: 'https://b.example/' }, { url: 'https://n.example/', need: 'login' },
    { url: 'https://h.example/', report: 'worked_headless' }, { url: 'https://u.example/', need: 'user_page' }, { url: 'https://q.example/' }])
    answers.push((await route(args)).reason);
  assert.deepEqual(answers, ['user_rule', 'saved_script', 'blocked_seen', 'login_needed', 'headless_worked', 'user_page', 'default_headless']);
  assert.equal((await routeCall({ url: 'http://' })).structuredContent?.error?.code, 'bad_url');
  S.writeSettings({ paused: true });
  try { assert.equal((await route({ url: 'https://q.example/' })).use, 'headless', 'answers while paused (no Chrome involved)'); }
  finally { S.writeSettings({ paused: false }); }
  const after = observe();
  for (const k of ['bridge', 'preempt', 'lock', 'task', 'presence', 'handover', 'hold', 'ledger', 'rows']) assert.deepEqual(after[k], before[k], `${k} changed`);
  const r = await call('read_page', { tab: 5 });
  assert.ok(bridgeCalls.length > after.bridge && preempts.length > after.preempt, `the spies: ${text(r).slice(0, 120)}`);
  evidence.push(`zero-calls: ${answers.length + 2} site_route calls; bridge +0, preempt +0; a read_page: bridge +${bridgeCalls.length - after.bridge}`);
});

add('new', 'admission', 'TIER1: site_route is retired: every call (valid or not under the old schema) gets the finite retired reply before admission (not_sent, nothing echoed, nothing recorded), zero bridge calls, one activity row each (tool site_route, code retired, no host)', async () => {
  world();
  const before = bridgeCalls.length, rowsBefore = rows().length;
  const ARGS = [{}, { url: `ftp://${SECRET}.example/` }, { url: `javascript:${SECRET}` }, { url: `https://a.example/${SECRET.repeat(300)}` },
    { url: 5 }, { url: 'https://a.example/', need: SECRET }, { url: 'https://a.example/', report: 'visited' },
    { url: 'https://a.example/', [SECRET]: 1 }, { url: `https://b.example/${SECRET}`, report: 'blocked' }, { url: 'https://a.example/', need: 'login' }];
  for (const args of ARGS) {
    const r = await call('site_route', args);
    assert.equal(r.isError, true, JSON.stringify(args).slice(0, 80));
    assert.deepEqual(r.structuredContent?.error, { code: 'retired', inputDelivery: 'not_sent' });
    assert.match(text(r), /open_tab/);
    assert.ok(!JSON.stringify(r).includes(SECRET), 'echoed');
  }
  assert.equal(bridgeCalls.length, before);
  assert.equal(evidenceText(), '', 'a retired call recorded evidence');
  const added = rows().slice(rowsBefore);
  assert.equal(added.length, ARGS.length);
  for (const x of added) {
    assert.deepEqual([x.tool, x.ok, x.code, x.host, x.inputDelivery], ['site_route', false, 'retired', null, 'not_sent']);
    assert.ok(!JSON.stringify(x).includes(SECRET) && !JSON.stringify(x).includes('example'), JSON.stringify(x));
  }
  assert.equal(V.createToolAdmission(TOOLS).check('site_route', { url: 'https://a.example/' })?.code, 'unknown_tool', 'site_route is still admitted');
});

add('new', 'bad-url', 'a URL that passes admission but has no host the router keys (no host, a space, an empty label) is refused bad_url, finite, never echoed; route_failed when a source throws unexpectedly', async () => {
  world();
  for (const url of ['http://', `https://exa mple.com/${SECRET}`, `http://a..b/${SECRET}`, 'https://[zz]/']) {
    const r = await routeCall({ url, report: 'blocked' });
    assert.equal(r.isError, true, url);
    assert.deepEqual(r.structuredContent?.error, { code: 'bad_url', inputDelivery: 'not_sent' }, url);
    assert.ok(!JSON.stringify(r).includes(SECRET));
  }
  assert.equal(evidenceText(), '', 'nothing recorded');
  idx.__siteRouteForTests({ rules: () => { throw new Error(SECRET); } });
  const r = await routeCall({ url: 'https://a.example/' });
  assert.deepEqual(r.structuredContent?.error, { code: 'route_failed', inputDelivery: 'not_sent' });
  assert.ok(!JSON.stringify(r).includes(SECRET)); assert.match(text(r), /fetch/);
});

/* ------------------------------------------------------------ B3: the learning hook (a production site_blocked) */

/** A page fake (as test/cont7-core.test.mjs): tab 10 on `url`, whose page check finds a CAPTCHA. */
function pageBridge(url) {
  const fake = Object.fromEntries(idx.__bridgeKeysForTests().map(k => [k, async () => { bridgeCalls.push(k); throw new BridgeError('chrome_not_running', `B.${k}`); }]));
  const target = id => ({ tabId: id, windowId: 7, chromePid: 42, cgWindow: 70, tabActive: true, minimized: false,
    bounds: { left: 0, top: 0, width: 1200, height: 900 }, url, title: `t${id}` });
  const page = (kind, tab) => {
    const t = target(tab == null ? 10 : Number(tab));
    if (kind === 'block') return { ok: true, blocked: { kind: 'captcha', vendor: '', evidence: 'fixture check' }, target: t };
    if (kind === 'read') return { ok: true, text: '=== 这一屏\n[1] 按钮', count: 1, hint: '', opaque: 0, outline: [], target: t };
    throw new Error(`unexpected page script ${kind}`);
  };
  return Object.assign(fake, {
    pageDialog: async () => ({ ok: true, open: false }),
    ensureScreenAwake: async () => ({ locked: false, displays: 1, woke: false }),
    pageScript: async (kind, vars = {}) => `fakePage(${JSON.stringify(kind)}, ${JSON.stringify(vars)})`,
    // As bridge.js evalInPage: the script's payload plus the tab's target (its URL among it).
    evalInPage: async (src, tab) => { bridgeCalls.push('evalInPage');
      const t = target(tab == null ? 10 : Number(tab));
      return { ...JSON.parse(vm.runInNewContext(src, { fakePage: k => JSON.stringify(page(k, tab)) })), bounds: t.bounds, target: t }; },
    chromeInfo: async tab => target(tab == null ? 10 : Number(tab)),
    listTabs: async () => ({ ok: true, frontmost: 'WeChat', chromePid: 42, windows: [{ id: 7, index: 1, minimized: false, mode: 'normal',
      tabs: [{ id: 10, url, title: 't10', active: true }] }] }),
    keepAwake: () => () => {}, disposePagePromptObserver: async () => {},
    cgevent: async args => {
      if (args[0] === 'displays') return { locked: false, displaysAsleep: false, displays: [{ id: 1 }] };
      if (args[0] === 'mousepos') return { x: 10, y: 20 };
      if (args[0] === 'idle') return { ok: true, idle: 100, keyIdle: 100, held: [], clickIdle: 100 };
      throw new Error(`B.cgevent ${args[0]}`);
    },
  });
}
add('new', 'learn-blocked', 'B3: a read_page that meets a CAPTCHA ends in site_blocked through the production path, and its site is learned ("blocked", key only, no path or query); site_route then says mychrome. r1 A2: a site_blocked refusal that saw no page (an early refusal of open_tab) learns nothing, never the requested URL; another refusal (chrome_not_running) learns nothing', async () => {
  world({ now: Date.now() });
  idx.__resetPanelTaskForTests(); idx.__resetLedgerForTests();
  const url = `https://login.example-shop.co.uk/acct/${SECRET}?token=${SECRET}`;
  await T.registerTab(10, url, { windowId: 7, agentName: 'route9-test' });
  idx.__setBridgeForTests(pageBridge(url));
  try {
    const r = await call('read_page', { tab: 10 });
    assert.equal(r.isError, true, text(r).slice(0, 200));
    assert.equal(r.structuredContent?.error?.code, 'site_blocked', text(r).slice(0, 200));
    assert.deepEqual(Object.keys(sites()), ['example-shop.co.uk']);
    assert.equal(sites()['example-shop.co.uk'].blocked.count, 1);
    assert.ok(!evidenceText().includes(SECRET) && !evidenceText().includes('acct') && !evidenceText().includes('login.'), evidenceText());
    const next = await route({ url: 'https://www.example-shop.co.uk/' });
    assert.deepEqual([next.use, next.reason], ['mychrome', 'blocked_seen']);
  } finally {
    idx.__setBridgeForTests(refusingBridge()); idx.__resetPanelTaskForTests(); idx.__resetLedgerForTests();
    await T.forgetTab?.(10).catch?.(() => {});
  }
  idx.__setBridgeForTests(refusingBridge('chrome_not_running'));
  await call('open_tab', { url: `https://quiet.example.org/${SECRET}`, why: 'user_asked' });
  assert.equal(sites()['example.org'], undefined, 'chrome_not_running is no block');
  idx.__setBridgeForTests(refusingBridge('site_blocked'));
  try {
    const o = await call('open_tab', { url: `https://www.requested-site.example.org/${SECRET}?q=${SECRET}`, why: 'site_restricts_automation' });
    assert.equal(o.structuredContent?.error?.code, 'site_blocked', text(o).slice(0, 200));
  } finally { idx.__setBridgeForTests(refusingBridge()); idx.__resetPanelTaskForTests(); }
  assert.deepEqual(Object.keys(sites()), ['example-shop.co.uk'], 'a refusal that observed no page learned the requested URL');
  assert.ok(!evidenceText().includes(SECRET));
  evidence.push(`learn-blocked: ${JSON.stringify(Object.fromEntries(Object.entries(sites()).map(([k, v]) => [k, Object.keys(v)])))}`);
});

/** r1 A2: a full open_tab (agentDisplay off) whose new tab 77 lands on `landing` (a redirect from the URL asked for), where
 * the attached read finds a CAPTCHA; tab 10 is the user's page (clear). As test/settings.test.mjs's open_tab fixture. */
function openTabBridge(landing) {
  let held = false;
  const fake = Object.fromEntries(idx.__bridgeKeysForTests().map(k => [k, async () => { bridgeCalls.push(k); throw new BridgeError('chrome_not_running', `B.${k}`); }]));
  const urls = { 10: 'https://user-page.example.net/home' };
  const target = tab => { const id = tab == null ? 10 : Number(tab);
    return { tabId: id, windowId: 7, chromePid: 42, cgWindow: 107, tabActive: true, minimized: false,
      bounds: { left: 20, top: 30, width: 1000, height: 800 }, url: urls[id] ?? 'about:blank', title: `t${id}` }; };
  const page = (kind, tab) => {
    const t = target(tab), blocked = t.tabId === 77;
    if (kind === 'block') return { ok: true, blocked: blocked ? { kind: 'captcha', vendor: '', evidence: 'fixture check' } : null, target: t };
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
      tabs: Object.keys(urls).map(id => ({ id: Number(id), url: urls[id], title: `t${id}`, active: Number(id) === 10 })) }] }),
    pageScript: async kind => `fakePage(${JSON.stringify(kind)})`,
    pageDialog: async () => ({ ok: true, open: false }),
    ensureScreenAwake: async () => ({ woke: false, displays: 1, locked: false }),
    openNavigationObserver: async () => ({ startedAt: Date.now(), untouched: async () => true, close: async () => {} }),
    // As bridge.js evalInPage: the payload plus the tab's target (its URL: where the tab is now).
    evalInPage: async (src, tab) => { bridgeCalls.push('evalInPage');
      return { ...JSON.parse(vm.runInNewContext(src, { fakePage: k => JSON.stringify(page(k, tab)) })), bounds: target(tab).bounds, target: target(tab) }; },
    chromeInfo: async tab => ({ ok: true, ...target(tab) }),
    keepAwake: () => () => {}, disposePagePromptObserver: async () => {},
    selectTab: async () => ({ ok: true }),
    activateChrome: async tab => ({ ok: true, ...target(tab), targetOnTop: true, keyWindowIsTarget: true,
      geometry: { mode: 'fit-current', beforeBounds: { ...target(tab).bounds }, displayId: 1, branch: 'usable', changed: false, possiblyChanged: false } }),
    // The new tab is created at the URL asked for and lands, by a redirect, on `landing`.
    openTab: async () => { bridgeCalls.push('openTab'); urls[77] = landing; return { ok: true, tabId: 77, windowId: 7 }; },
    cgevent: async args => {
      if (args[0] === 'idle') return { ok: true, idle: 100, keyIdle: 100, clickIdle: 100, held: [] };
      if (args[0] === 'mousepos') return { ok: true, x: 10, y: 20 };
      if (args[0] === 'displays') return { ok: true, locked: false, displaysAsleep: false, mouse: { x: 10, y: 20 },
        displays: [{ id: 1, isMain: true, boundsPoints: { x: 0, y: 0, w: 1920, h: 1080 } }] };
      if (args[0] === 'trust') return { ok: true, responsible: { name: 'kitty' } };
      throw new Error(`B.cgevent ${args[0]}`);
    }
  });
}
add('new', 'redirect-blocked', 'r1 A2: open_tab of site A whose tab lands (a redirect) on site B\'s CAPTCHA, through the real open_tab and its attached read: the refusal is site_blocked and B is learned, never A; site_route then says mychrome for B and still asks for A; a later site_blocked refusal on that tab that observes nothing new (Esc while it waits for the user) does not count it again', async () => {
  world({ now: Date.now() });
  idx.__resetPanelTaskForTests(); idx.__resetLedgerForTests();
  S.writeSettings({ agentDisplay: 'off' });
  const asked = `https://www.asked-site.example.com/start/${SECRET}`, landing = `https://challenge.landing-site.example.net/verify?from=${SECRET}`;
  idx.__setBridgeForTests(openTabBridge(landing));
  try {
    const o = await call('open_tab', { url: asked, why: 'user_asked' }, 60_000);
    assert.equal(o.structuredContent?.error?.code, 'site_blocked', text(o).slice(0, 300));
    assert.ok(bridgeCalls.includes('openTab'), 'the tab was not opened');
    assert.deepEqual(Object.keys(sites()), ['example.net'], `learned ${JSON.stringify(sites())}`);
    assert.equal(sites()['example.net'].blocked.count, 1);
    assert.ok(!evidenceText().includes(SECRET) && !evidenceText().includes('asked-site'), evidenceText());
    const b = await route({ url: 'https://landing-site.example.net/' });
    assert.equal(b.site, 'example.net'); assert.deepEqual([b.use, b.reason], ['mychrome', 'blocked_seen']);
    const a = await route({ url: 'https://asked-site.example.com/' });
    assert.deepEqual([a.use, a.reason], ['headless', 'default_headless'], 'the URL asked for was learned');
    const esc = await call('press_key', { tab: 77, key: 'escape' });
    assert.equal(esc.structuredContent?.error?.code, 'site_blocked', text(esc).slice(0, 200));
    assert.equal(sites()['example.net'].blocked.count, 1, 'a refusal that observed nothing new counted again');
  } finally {
    idx.__setBridgeForTests(refusingBridge()); idx.__resetPanelTaskForTests(); idx.__resetLedgerForTests();
    S.writeSettings({ agentDisplay: 'away' });
    await T.forgetTab?.(77).catch?.(() => {});
  }
});

/* ------------------------------------------------------------ r1 A1: host names that are Object.prototype's own names */

const PROTO_HOSTS = ['__proto__', 'constructor', 'prototype', 'hasOwnProperty'];
const protoState = () => [Object.prototype, Object, Function.prototype, Object.prototype.hasOwnProperty]
  .map(o => Object.getOwnPropertyNames(o).sort().join(','));
add('new', 'proto-hosts', 'r1 A1: report "blocked" for the hosts __proto__, constructor, prototype and hasOwnProperty (twice each) records an own entry each and changes no prototype; then an ordinary site_route still asks, ordinary tool calls pass admission and reach their tool, and rules for such domains apply only to them', async () => {
  world();
  const before = protoState();
  for (const round of [1, 2]) for (const h of PROTO_HOSTS) {
    const r = await route({ url: `http://${h}/`, report: 'blocked' });
    assert.deepEqual([r.use, r.reason, r.site, r.recorded], ['mychrome', 'blocked_seen', h.toLowerCase(), true], `${h} (round ${round})`);
  }
  assert.deepEqual(protoState(), before, 'a prototype changed');
  assert.equal(({}).blocked, undefined); assert.equal(Object.getPrototypeOf({}), Object.prototype);
  const file = JSON.parse(evidenceText()).sites;
  for (const h of PROTO_HOSTS) {
    assert.ok(Object.hasOwn(file, h.toLowerCase()), `no own record for ${h}`);
    assert.equal(file[h.toLowerCase()].blocked.count, 2, h);
  }
  for (const h of PROTO_HOSTS) assert.deepEqual(Object.keys(needSR().createEvidenceStore({ file: evidenceFile(), now: () => NOW }).get(h.toLowerCase())), ['blocked']);
  // ordinary calls afterwards: a site with no record, admission of other tools, a tool that reaches its own path
  const r = await route({ url: 'https://fresh.example/' });
  assert.deepEqual([r.use, r.reason], ['headless', 'default_headless']);
  const p0 = preempts.length;
  for (const [name, args] of [['read_page', { tab: 5 }], ['click', { marker: 1 }], ['list_tabs', {}]]) {
    const t = await call(name, args);
    assert.notEqual(t.structuredContent?.error?.code, 'invalid_arguments', `${name}: ${text(t).slice(0, 200)}`);
  }
  assert.ok(preempts.length >= p0 + 3, 'ordinary tool calls did not reach their tools');
  // rules whose domain is such a name
  world({ rules: [{ domain: '__proto__', use: 'fetch' }, { domain: 'constructor', use: 'headless', profile: 'P' }] });
  assert.deepEqual(Object.values(await route({ url: 'http://__proto__/' })).slice(0, 2), ['fetch', 'user_rule']);
  const c = await route({ url: 'http://constructor/' });
  assert.deepEqual([c.use, c.reason, c.profileHint], ['headless', 'user_rule', 'P']);
  assert.deepEqual(Object.values(await route({ url: 'http://prototype/' })).slice(0, 2), ['headless', 'default_headless']);
  assert.deepEqual(protoState(), before, 'a prototype changed');
});

add('new', 'own-props', 'r1 A1: only own properties count: inherited evidence kinds, file fields, rule fields, a rule\'s profile, site_route arguments and a saved script\'s status are ignored', async () => {
  const { decide, cleanEvidence, createSiteRouter, createEvidenceStore, storeScripts } = needSR();
  const rec = { at: NOW, count: 1 };
  assert.equal(decide({ key: 'x', now: NOW, evidence: Object.create({ blocked: rec, worked_headless: rec }) }).use, 'headless');
  const rule = Object.create({ profile: 'inherited' }, { domain: { value: 'x.com', enumerable: true }, use: { value: 'fetch', enumerable: true } });
  assert.equal('profileHint' in decide({ key: 'x.com', now: NOW, rule }), false, 'an inherited profile became a hint');
  assert.equal(decide({ key: 'x.com', now: NOW, rule: Object.create({ use: 'headless' }) }).use, undefined, 'an inherited use was taken');
  assert.deepEqual(Object.keys(cleanEvidence(Object.create({ version: 1, sites: { 'a.example': { blocked: rec } } }), NOW)), []);
  assert.deepEqual(Object.keys(cleanEvidence({ version: 1, sites: { 'a.example': { blocked: Object.create(rec) } } }, NOW)), []);
  assert.equal(S.siteRoutesValue([Object.create({ use: 'fetch' }, { domain: { value: 'a.com', enumerable: true } })]), undefined, 'an inherited use passed');
  assert.equal(S.siteRoutesValue([Object.create({ domain: 'a.com' }, { use: { value: 'fetch', enumerable: true } })]), undefined, 'an inherited domain passed');
  const file = path.join(tmp, 'own-props', 'site-evidence.json');
  const router = createSiteRouter({ store: createEvidenceStore({ file, now: () => NOW }), now: () => NOW });
  const out = (await router.route(Object.create({ report: 'blocked', need: 'user_page' }, { url: { value: 'https://own.example/', enumerable: true } }))).structuredContent.result;
  assert.deepEqual([out.use, out.reason, 'recorded' in out], ['headless', 'default_headless', false], 'inherited arguments were used');
  assert.equal(existsSync(file), false, 'an inherited report was recorded');
  assert.equal((await router.route(Object.create({ url: 'https://own.example/' }))).structuredContent?.error?.code, 'bad_url', 'an inherited url was used');
  const ruled = createSiteRouter({ store: createEvidenceStore({ file, now: () => NOW }), now: () => NOW,
    rules: () => [Object.create({ domain: 'own.example' }, { use: { value: 'fetch', enumerable: true } })] });
  assert.equal((await ruled.route({ url: 'https://own.example/' })).structuredContent.result.use, 'headless', 'a rule\'s inherited domain matched');
  const names = await storeScripts({ load: async () => ({ createSiteScriptStore: () => ({ list: async () => [
    Object.create({ status: 'corrupt' }, { name: { value: 'kept', enumerable: true } }), Object.create({ name: 'inherited' })] }) }) })('https://a.example');
  assert.deepEqual(names, ['kept']);
});

/* ============================================================ new: instructions, tool definition */

const FIELDS = [['playwrightMcp', [], ['Claude Code', 'Codex']], ['playwrightExtension', false, true], ['devtoolsMcp', [], ['Cursor']],
  ['playwrightLib', false, true], ['claudeInChrome', false, true], ['codexExtension', false, true]];
const COMBOS = Array.from({ length: 1 << FIELDS.length }, (_, n) => Object.fromEntries(FIELDS.map(([k, off, on], i) => [k, (n >> i) & 1 ? on : off])));
const SENTENCE = 'Before using any browser tool on a site, call site_route(url, need) and follow `use`; if you do not have that tool in this session, take the next tool in its fallback list.';
const OPEN_LINE = 'Open web pages with open_tab; MyChrome picks headless, a loaded tab or full takeover by itself.';   // TIER1
const CLAUSE = 'If the user asks you to work on a page they already have open, to collaborate on their visible page, or to use their own Chrome, use MyChrome on that exact tab. This takes precedence over every route below.';
add('new', 'instructions', 'TIER1: every peer combination: the one open_tab line verbatim once, right after the visible-page clause; none of ROUTE9\'s routing lines (the site_route sentence, its preamble, the `use` line, the blocked report); no numbered ladder; the served instructions carry it too', async () => {
  for (const p of COMBOS) {
    const r = P.routingInstructions(p);
    assert.equal(r.split(OPEN_LINE).length - 1, 1, r);
    assert.ok(r.indexOf(CLAUSE) === 0 && r.indexOf(OPEN_LINE) > 0, 'the visible-page clause first, then the open_tab line');
    assert.ok(!r.includes(SENTENCE), 'the site_route sentence is left');
    assert.doesNotMatch(r, /site_route|Which tool a site gets|^`use`: |fetch → |report "blocked"/m, r);
    assert.doesNotMatch(r, /^\d+\. /m, 'a numbered route is left');
    assert.doesNotMatch(r, /Route each page to the first tool that fits/);
  }
  assert.equal(P.OPEN_TAB_SENTENCE, OPEN_LINE);
  assert.equal(P.SITE_ROUTE_SENTENCE, undefined);
  const served = idx.serverInstructions({ home: path.join(tmp, 'no-peers'), execPath: '/nonexistent/node' });
  assert.equal(served.split(OPEN_LINE).length - 1, 1);
  assert.doesNotMatch(served, /site_route/);
});

add('new', 'tool-schema', 'TIER1: site_route is no longer served: the 19 tools in order (no site_route), compiled by the admission, ≤ 14,000 characters; open_tab\'s why optional; the tool list as served is TOOLS', async () => {
  assert.deepEqual(TOOLS.map(t => t.name), NAMES19);
  assert.equal(TOOLS.some(t => t.name === 'site_route'), false);
  const open = TOOLS.find(t => t.name === 'open_tab');
  assert.deepEqual(open.inputSchema.required, ['url']);
  const size = JSON.stringify(TOOLS).length;
  assert.ok(size <= 14_000, `${size}`);
  assert.equal(createHash('sha256').update(JSON.stringify(TOOLS.slice(0, 19))).digest('hex'), TOOLS19_SHA256);
  assert.equal(createHash('sha256').update(JSON.stringify(TOOLS.slice(0, 19).filter(x => x.name !== 'site_flow' && x.name !== 'open_tab'))).digest('hex'), KEPT17_SHA256);
  assert.deepEqual(V.createToolAdmission(TOOLS).names, TOOLS.map(x => x.name));
  const listed = await client.listTools();
  assert.deepEqual(JSON.parse(JSON.stringify(listed.tools)), JSON.parse(JSON.stringify(TOOLS)));
  evidence.push(`tool-schema: ${TOOLS.length} tools, ${size} characters`);
});

/* ============================================================ new: settings and the panel section */

/** Shared vectors: src/settings.js siteRoutesValue and the panel's SiteRoutesState must agree. */
const P64 = '😀'.repeat(64);
const VECTORS = [
  ['empty', [], true], ['one', [{ domain: 'github.com', use: 'headless' }], true],
  ['profile', [{ domain: 'a.b.co.uk', use: 'fetch', profile: 'Robin' }], true], ['ipv4', [{ domain: '127.0.0.1', use: 'mychrome' }], true],
  ['ipv6', [{ domain: '[::1]', use: 'fetch' }], true], ['localhost', [{ domain: 'localhost', use: 'headless' }], true],
  ['cjk-profile', [{ domain: 'x.cn', use: 'mychrome', profile: '工作 🧪 robin@example.test' }], true], ['64-astral', [{ domain: 'x.io', use: 'fetch', profile: P64 }], true],
  ['200', Array.from({ length: 200 }, (_, i) => ({ domain: `s${i}.example`, use: 'fetch' })), true],
  ['object', {}, false], ['string', 'x', false], ['null', null, false], ['201', Array.from({ length: 201 }, (_, i) => ({ domain: `s${i}.example`, use: 'fetch' })), false],
  ['entry-null', [null], false], ['entry-array', [['github.com']], false], ['extra-key', [{ domain: 'a.com', use: 'fetch', note: 'x' }], false],
  ['uppercase', [{ domain: 'GitHub.com', use: 'fetch' }], false], ['space', [{ domain: 'a b.com', use: 'fetch' }], false],
  ['port', [{ domain: 'a.com:80', use: 'fetch' }], false], ['path', [{ domain: 'a.com/x', use: 'fetch' }], false],
  ['scheme', [{ domain: 'https://a.com', use: 'fetch' }], false], ['empty-domain', [{ domain: '', use: 'fetch' }], false],
  ['label-64', [{ domain: `${'a'.repeat(64)}.com`, use: 'fetch' }], false], ['newline', [{ domain: 'a.com\n', use: 'fetch' }], false],
  ['dots', [{ domain: 'a..com', use: 'fetch' }], false], ['dash', [{ domain: '-a.com', use: 'fetch' }], false],
  ['use', [{ domain: 'a.com', use: 'chrome' }], false], ['no-use', [{ domain: 'a.com' }], false], ['empty-profile', [{ domain: 'a.com', use: 'fetch', profile: '' }], false],
  ['65-astral', [{ domain: 'a.com', use: 'fetch', profile: P64 + '😀' }], false], ['profile-newline', [{ domain: 'a.com', use: 'fetch', profile: 'a\nb' }], false],
  ['profile-c1', [{ domain: 'a.com', use: 'fetch', profile: 'a\u0085b' }], false], ['profile-number', [{ domain: 'a.com', use: 'fetch', profile: 7 }], false],
  ['profile-null', [{ domain: 'a.com', use: 'fetch', profile: null }], false], ['duplicate', [{ domain: 'a.com', use: 'fetch' }, { domain: 'a.com', use: 'headless' }], false],
  ['domain-number', [{ domain: 5, use: 'fetch' }], false], ['254', [{ domain: `${'a.'.repeat(126)}ab`, use: 'fetch' }], false],
];
add('new', 'settings-validator', 'src/settings.js siteRoutes: valid lists read back exactly, an invalid list (any bad entry) is ignored whole (the empty default); writeSettings refuses one; unrelated settings unchanged', async () => {
  assert.equal(typeof S.siteRoutesValue, 'function', 'no siteRoutes validator');
  for (const [name, raw, valid] of VECTORS) {
    const v = S.siteRoutesValue(raw);
    assert.equal(v !== undefined, valid, name);
    if (valid) assert.deepEqual(v, raw, name);
    const file = path.join(tmp, 'vec', `${name}.json`); mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, JSON.stringify({ siteRoutes: raw, notify: false }));
    const env = { CHROME_BRIDGE_SETTINGS: file };
    assert.deepEqual(S.get('siteRoutes', env), valid ? raw : [], name);
    assert.equal(S.get('notify', env), false, name);
    if (!valid && raw !== null) assert.throws(() => S.writeSettings({ siteRoutes: raw }, env), /bad value for siteRoutes/, name);
  }
});

const MARK = 'site-routes-sim needs CHROME_BRIDGE_SETTINGS';
let marked = null;
/** The seams exist in this cbmenu (looked up in its bytes, never by starting it: an older build starts a panel). */
function requireSeams() {
  marked ??= existsSync(CBMENU) && readFileSync(CBMENU).includes(Buffer.from(MARK));
  assert.ok(marked, `${CBMENU} has no site-routes seams (an older build); not started`);
}
let dirN = 0;
function cbmenu(args, { lang = 'en', file } = {}) {
  requireSeams();
  const dir = path.join(tmp, `cb-${++dirN}`); mkdirSync(path.join(dir, 'home'), { recursive: true });
  const env = { PATH: '/usr/bin:/bin', HOME: path.join(dir, 'home'), CFFIXED_USER_HOME: path.join(dir, 'home'), TMPDIR: dir + '/',
    CHROME_BRIDGE_LOCK: path.join(dir, 'cache', 'input.lock'), CHROME_BRIDGE_SETTINGS: file ?? path.join(dir, 'settings.json'),
    CHROME_BRIDGE_ACTIVITY: path.join(dir, 'activity.jsonl'), CHROME_BRIDGE_HABITS: 'off', CHROME_BRIDGE_UI_LANG: lang };
  return child(CBMENU, args, { env, timeout: 30_000 }, { allowExit: true });
}
add('new', 'panel-parity', 'the panel reads site rules as src/settings.js does: every shared vector gives the same valid/invalid answer and the same rules (bin/cbmenu --site-routes-validate)', async () => {
  for (const [name, raw, valid] of VECTORS) {
    const r = cbmenu(['--site-routes-validate', JSON.stringify({ siteRoutes: raw })]);
    assert.equal(r.status, 0, `${name}: ${r.stdout}`);
    const out = JSON.parse(r.stdout).result;
    assert.deepEqual(out, { valid, rules: valid ? raw : [] }, name);
    assert.equal(S.siteRoutesValue(raw) !== undefined, out.valid, name);
  }
  assert.deepEqual(JSON.parse(cbmenu(['--site-routes-validate', '{}']).stdout).result, { valid: true, rules: [] }, 'absent: the empty default');
});

function sim(steps, { lang = 'en', before } = {}) {
  const dir = path.join(tmp, `sim-${++dirN}`); mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'settings.json');
  if (before !== undefined) writeFileSync(file, before);
  writeFileSync(path.join(dir, 'scenario.json'), JSON.stringify({ steps }));
  const r = cbmenu(['--site-routes-sim', path.join(dir, 'scenario.json')], { lang, file });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  return { ...JSON.parse(r.stdout), file, text: existsSync(file) ? readFileSync(file, 'utf8') : null };
}
add('new', 'panel-section', 'the panel section through its production views: Add (the add view\'s own Button) saves a pasted address as its host with the tool and profile, Remove (the row\'s own Button) deletes it; a duplicate or bad entry is refused with a message and changes nothing; an invalid list is never replaced; unrelated settings are kept; zh and en words', async () => {
  const r = sim([{ op: 'type', domain: '  HTTPS://WWW.GitHub.com/x?q=1 ', use: 'headless', profile: ' Robin ' }, { op: 'pressAdd' },
    { op: 'type', domain: 'www.github.com', use: 'fetch' }, { op: 'pressAdd' },
    { op: 'type', domain: 'bad domain', use: 'fetch' }, { op: 'pressAdd' },
    { op: 'type', domain: 'alice.github.io', use: 'mychrome' }, { op: 'pressAdd' },
    { op: 'pressRemove', domain: 'www.github.com' }], { before: JSON.stringify({ notify: false, future: { keep: [1, null] } }) });
  const [added, dup, bad, second, removed] = [r.states[1], r.states[3], r.states[5], r.states[7], r.states[8]];
  assert.equal(added.buttons, 1, 'the add view has one button');
  assert.deepEqual(added.rules, [{ domain: 'www.github.com', use: 'headless', profile: 'Robin' }]);
  assert.deepEqual([added.error, added.domainField], [null, ''], 'the form clears after a save');
  assert.deepEqual([dup.rules, dup.error], [added.rules, r.labels.notSaved]);
  assert.deepEqual([bad.rules, bad.error], [added.rules, r.labels.badInput]);
  assert.deepEqual(second.rules.map(x => x.domain), ['www.github.com', 'alice.github.io']);
  assert.equal(removed.buttons, 1, 'a row has one button');
  assert.deepEqual(removed.rules, [{ domain: 'alice.github.io', use: 'mychrome' }]);
  const saved = JSON.parse(r.text);
  assert.deepEqual([saved.notify, saved.future], [false, { keep: [1, null] }], 'unrelated settings kept');
  assert.deepEqual(S.siteRoutesValue(saved.siteRoutes), saved.siteRoutes, 'what the panel saves, src/settings.js accepts');
  const invalid = JSON.stringify({ siteRoutes: [{ domain: 'BAD', use: 'fetch' }], notify: true });
  const k = sim([{ op: 'type', domain: 'ok.example', use: 'fetch' }, { op: 'pressAdd' }], { before: invalid });
  assert.equal(k.text, invalid, 'an invalid list is never replaced');
  assert.deepEqual([k.states[1].valid, k.states[1].error], [false, k.labels.notSaved]);
  const zh = sim([], { lang: 'zh' }).labels, en = sim([], { lang: 'en' }).labels;
  assert.deepEqual(Object.keys(zh).sort(), Object.keys(en).sort());
  for (const key of Object.keys(zh)) {
    assert.ok(zh[key] && en[key] && zh[key] !== en[key], key);
    assert.match(zh[key], /[一-鿿]/, `zh ${key}`); assert.doesNotMatch(en[key], /[一-鿿]/, `en ${key}`);
  }
  assert.equal(zh.title, '网站用哪个工具'); assert.equal(en.title, 'Which tool for each site');
  const m = cbmenu(['--site-routes-mutation', JSON.stringify({ op: 'remove', domain: 'none.example' })]);
  assert.equal(m.status, 2, 'removing a missing rule is refused');
});

add('new', 'panel-wired', 'the settings page shows the section (one line in settingsPage): its row opens the editor, whose rows and add view are the ones the sim pressed', async () => {
  const src = readFileSync(path.join(ROOT, 'src', 'menubar.swift'), 'utf8');
  const page = src.slice(src.indexOf('@ViewBuilder var settingsPage: some View {'), src.indexOf('// MARK: 记录'));
  assert.equal(page.split('section(SiteRouteText.title) { SiteRoutesSettingsView(model: model) }').length - 1, 1);
  const row = src.slice(src.indexOf('struct SiteRoutesSettingsView: View {'), src.indexOf('struct SiteRoutesEditor: View {'));
  assert.match(row, /Button \{ editing = true \}/);
  assert.match(row, /\.sheet\(isPresented: \$editing\) \{ SiteRoutesEditor\(model: model, draft: draft\) \{ editing = false \} \}/);
  const editor = src.slice(src.indexOf('struct SiteRoutesEditor: View {'), src.indexOf('enum SiteRoutesSim {'));
  assert.match(editor, /ForEach\(state\.rules\) \{ SiteRouteRowView\(rule: \$0, draft: draft\) \}/);
  assert.match(editor, /SiteRouteAddView\(draft: draft, disabled: /);
});

/* ============================================================ kept */

add('new', 'hostile1', 'owner 2026-11-19: the researched automation-hostile sites route to MyChrome; each key is its own hostKey; the list has no duplicates; a neighbour not on the list stays headless', async () => {
  world();
  const { BOT_HOSTILE, hostKey } = needSR();
  const added = ['chatgpt.com', 'claude.ai', 'dianping.com', 'discord.com', 'douyin.com', 'etsy.com', 'glassdoor.com', 'indeed.com',
    'jd.com', 'kuaishou.com', 'lazada.sg', 'midjourney.com', 'perplexity.ai', 'pinduoduo.com', 'reddit.com', 'shopee.sg',
    'skyscanner.com.sg', 'skyscanner.net', 'suno.com', 'taobao.com', 'temu.com', 'tmall.com', 'tripadvisor.com',
    'tripadvisor.com.sg', 'weibo.com', 'whatsapp.com', 'yangkeduo.com', 'yelp.com', 'zhihu.com', 'zhipin.com', 'zillow.com'];
  assert.equal(added.length, 31);
  assert.equal(new Set(BOT_HOSTILE).size, BOT_HOSTILE.length, 'no duplicate key');
  assert.equal(BOT_HOSTILE.length, 42);
  for (const k of added) {
    assert.ok(BOT_HOSTILE.includes(k), k);
    assert.equal(hostKey(`www.${k}`), k, `hostKey of www.${k}`);
    const a = await route({ url: `https://www.${k}/some/page` });
    assert.deepEqual([a.use, a.reason], ['mychrome', 'bot_hostile'], k);
  }
  for (const u of ['https://web.whatsapp.com/', 'https://mobile.yangkeduo.com/goods.html', 'https://old.reddit.com/r/x', 'https://item.jd.com/1.html']) {
    assert.equal((await route({ url: u })).reason, 'bot_hostile', u);
  }
  for (const u of ['https://developers.google.com/', 'https://github.com/a/b', 'https://www.youtube.com/watch']) {
    assert.equal((await route({ url: u })).reason, 'default_headless', u);
  }
});

add('new', 'bot-hostile', 'owner 2026-11-10: sites that block automation (LinkedIn, PropertyGuru, CommercialGuru, Facebook, Instagram, …) route to MyChrome through the server; every other site is headless by default; the user\'s own rule still wins; a headless block on an unlisted site moves it to MyChrome', async () => {
  world();
  for (const u of ['https://www.linkedin.com/in/someone', 'https://sg.linkedin.com/jobs', 'https://www.propertyguru.com.sg/property-for-sale',
    'https://www.commercialguru.com.sg/', 'https://m.facebook.com/', 'https://www.instagram.com/p/x/', 'https://x.com/a',
    'https://twitter.com/a', 'https://www.threads.net/@a', 'https://www.threads.com/@a', 'https://www.tiktok.com/@a',
    'https://www.xiaohongshu.com/explore']) {
    const a = await route({ url: u });
    assert.deepEqual([a.use, a.reason], ['mychrome', 'bot_hostile'], u);
  }
  const plainSite = await route({ url: 'https://docs.example.org/guide' });
  assert.deepEqual([plainSite.use, plainSite.reason, plainSite.fallback], ['headless', 'default_headless', ['mychrome']]);
  assert.equal((await route({ url: 'https://docs.example.org/guide', need: 'login' })).use, 'mychrome', 'a login need still goes to MyChrome');
  await route({ url: 'https://shop.example.net/', report: 'blocked' });
  assert.deepEqual([(await route({ url: 'https://shop.example.net/' })).reason], ['blocked_seen'], 'a block learned on an unlisted site');
  world({ rules: [{ domain: 'linkedin.com', use: 'headless' }] });
  assert.deepEqual([(await route({ url: 'https://www.linkedin.com/' })).use, (await route({ url: 'https://www.linkedin.com/' })).reason], ['headless', 'user_rule'], "the user's rule overrides the built-in list");
});

add('kept', 'schemas-19', 'the 19 tools before ROUTE9 keep their input schemas (fd936bc; description prose removed — TEXT7 changed only prose and annotations), in order, first; CATALOG1: site_flow in routines\' place, the 18 others unchanged', async () => {
  assert.deepEqual(TOOLS.slice(0, 19).map(t => t.name), NAMES19);
  const strip = v => Array.isArray(v) ? v.map(strip) : v && typeof v === 'object'
    ? Object.fromEntries(Object.entries(v).filter(([k, x]) => !(k === 'description' && typeof x === 'string')).map(([k, x]) => [k, strip(x)])) : v;
  const hash = list => createHash('sha256').update(JSON.stringify(list.map(t => [t.name, strip(t.inputSchema)]))).digest('hex');
  // TIER1: open_tab's why is optional (required ['url']); was cd3c85bf…9042d (18) and bf29e94e…d38739 (19). The 17 others as at bc8d047.
  assert.equal(hash(TOOLS.slice(0, 19).filter(t => t.name !== 'site_flow' && t.name !== 'open_tab')), '7d872c0a5264a0665cf797fbee8478659b6547f3bca3917ac434f4801d42f76b');
  assert.equal(hash(TOOLS.slice(0, 19).filter(t => t.name !== 'site_flow')), '8ff37830f7d0871348bd3170181fb0a97b54f69e04982af04f45908cc9613db5');
  assert.equal(hash(TOOLS.slice(0, 19)), '939eacf19b2deef2c0bba85f57faa0a1c779107cd0dcb1ee881515cf851f0532');
  void TOOLS19_SHA256;
});
add('kept', 'instructions-pins', 'the visible-page clause, the CAPTCHA rule, the blocker sentence and the doctor line stay in every peer combination', async () => {
  for (const p of COMBOS) {
    const r = P.routingInstructions(p);
    assert.equal(r.split(CLAUSE).length - 1, 1);
    assert.ok(r.includes(OPEN_LINE));   // TIER1: in the place of ROUTE9's preamble
    assert.ok(r.includes('A CAPTCHA or bot check is the user\'s: MyChrome stops (site_blocked); call wait_for_user. Never solve it or switch tools to get around it.'));
    assert.ok(r.includes('If MyChrome cannot act on the page the user needs, keep that page requirement and report the blocker;'));
    assert.equal(r.split('\n').filter(l => /mychrome-mcp doctor/.test(l)).length, 1);
  }
});
add('kept', 'settings-unchanged', 'the other settings read as before: defaults, a file value, an invalid value ignored', async () => {
  const file = path.join(tmp, 'kept', 'settings.json'); mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify({ notify: false, tabIdleMinutes: 'x', inputSpeed: 2 }));
  const env = { CHROME_BRIDGE_SETTINGS: file };
  assert.deepEqual([S.get('notify', env), S.get('tabIdleMinutes', env), S.get('inputSpeed', env), S.get('agentDisplay', env)], [false, 10, 2, 'away']);
});

/* ------------------------------------------------------------ run */

let passed = 0, failed = 0, timedOut = 0, infra = 0;
every: for (const kind of ['new', 'guard', 'kept']) {
  for (const c of cases.filter(x => x.kind === kind && (!ONLY || ONLY.includes(x.name)))) {
    try { await within(c.fn(), 120_000, c.name); passed++; console.log(`  ok    [${kind}] ${c.name}: ${c.label}`); }
    catch (e) {
      if (e instanceof WatchdogTimeout) { timedOut++; console.log(`TIMEOUT  [${kind}] ${c.name}: ${c.label}\n  ${e.message}; no verdict, no further case run`); break every; }
      if (e instanceof InfraFailure) { infra++; console.log(`${e.kind}  [${kind}] ${c.name}: ${c.label}\n  ${e.message}; no verdict, no further case run`); break every; }
      failed++; console.log(`FAIL  [${kind}] ${c.name}: ${c.label}\n${e.stack}`);
    }
  }
}
assert.ok(passed + failed + timedOut + infra > 0, `no case named ${ONLY}`);
for (const line of evidence) console.log(`  evidence  ${line}`);
console.log(`\nsite-route tests: ${passed} passed, ${failed} failed${timedOut ? `, ${timedOut} watchdog timeout (exit 124)` : ''}${infra ? `, ${infra} infrastructure failure (exit 125)` : ''}.`);
await client.close().catch(() => {});
rmSync(tmp, { recursive: true, force: true });
process.exit(timedOut ? 124 : infra ? 125 : failed ? 1 : 0);
