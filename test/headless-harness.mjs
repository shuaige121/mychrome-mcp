/* HEADLESS2 HL2–HL4: the shared offline harness of test/headless-{open,escalate,input}.test.mjs.
 *
 * The real MCP server (src/index.js) over the SDK's InMemoryTransport, with
 *   - B replaced by a bridge whose EVERY call is counted and throws (design §8): a headless path that reaches the user's
 *     Chrome fails the case; list_tabs gets a listing-only bridge where a case needs one;
 *   - this worker's headless engine on the locally installed Google Chrome (--headless=new) with a temporary profile root
 *     under this file's temporary directory, private-address rule off for 127.0.0.1 fixtures (each case says when it is on);
 *   - the tier decision replaced by openTier on a fixed public key (hl.example) with the real evidence file (paths ending in
 *     /listed are takeover: a site on the list);
 *   - the real-Chrome opens (loaded / takeover) and wait_for_user's continuation replaced by recorders.
 * Local fixture pages are served on 127.0.0.1 by this file. Nothing else leaves the machine; bin/chromectl, bin/cgevent,
 * osascript and the screen are never used (screenshot OCR is a recorder computing lines from the page's own layout).
 * Every browser process is found by its --user-data-dir under this file's temporary root and must be gone at the end. */
import './isolate-settings.mjs';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

export const tmp = mkdtempSync(path.join(os.tmpdir(), 'cb-hlwire-'));
for (const k of Object.keys(process.env)) if (/^(CLAUDE_CODE_|KITTY_)/.test(k) || k === 'CLAUDECODE') delete process.env[k];
Object.assign(process.env, {
  HOME: path.join(tmp, 'home'), TMPDIR: tmp + '/',
  CHROME_BRIDGE_TAB_DIR: path.join(tmp, 'tabs'), CHROME_BRIDGE_LOCK: path.join(tmp, 'lock', 'input.lock'),
  CHROME_BRIDGE_AGENT_STATE: path.join(tmp, 'agent-window.json'), CHROME_BRIDGE_NOTIFY: '0', CHROME_BRIDGE_AGENT_NAME: 'hlwire-test',
  CHROME_BRIDGE_HABITS: 'off', CHROME_BRIDGE_MENUBAR: '0', CHROME_BRIDGE_LANG: 'zh', CHROME_BRIDGE_WARM: '0',
  CHROME_BRIDGE_SWEEP: '0', CHROME_BRIDGE_RETRY_MAX_MS: '200', CHROME_BRIDGE_CALL_BUDGET_MS: '20000', CHROME_BRIDGE_HEADLESS: '1',
});
for (const k of ['MYCHROME_FOCUS_BACKEND', 'CHROME_BRIDGE_IDLE_S', 'CHROME_BRIDGE_TAKEOVER', 'CGEVENT_DRYRUN', 'CGEVENT_BIN',
  'CHROME_BRIDGE_LAUNCHER_PID', 'CHROME_BRIDGE_WORKER', 'CHROME_BRIDGE_CLIENT_PID', 'CHROME_BRIDGE_HEADLESS_BIN',
  'CHROME_BRIDGE_HEADLESS_IDLE_MS', 'CHROME_BRIDGE_HEADLESS_MAX_TABS']) delete process.env[k];
mkdirSync(path.join(tmp, 'lock'), { recursive: true });
mkdirSync(process.env.HOME, { recursive: true });
writeFileSync(process.env.CHROME_BRIDGE_AGENT_STATE, JSON.stringify({ byProfile: { Default: { windowId: 7, name: 'Me' } } }));
export const PROFILES = path.join(tmp, 'hl-profiles');
mkdirSync(PROFILES, { recursive: true, mode: 0o700 });

export const idx = await import('../src/index.js');
export const S = await import('../src/settings.js');
export const SR = await import('../src/site-route.js');
export const IL = await import('../src/input-lane.js');
export const H = await import('../src/headless.js');
const { BridgeError } = await import('../src/bridge.js');
const { Client } = await import('@modelcontextprotocol/sdk/client/index.js');
const { InMemoryTransport } = await import('@modelcontextprotocol/sdk/inMemory.js');
const { CallToolResultSchema } = await import('@modelcontextprotocol/sdk/types.js');
idx.__recordForTests(true);
idx.__notifyForTests({ send: () => {}, everyMs: 60_000 });

/* ------------------------------------------------------------ the bridge that must never be called */
export const bridgeCalls = [];
export function refusingBridge() {
  const fake = {};
  for (const key of idx.__bridgeKeysForTests()) {
    fake[key] = key === 'keepAwake' ? (() => { bridgeCalls.push(key); return () => {}; })
      : key === 'disposePagePromptObserver' ? async () => { bridgeCalls.push(key); }
        : async () => { bridgeCalls.push(key); throw new BridgeError('chrome_not_running', `hlwire refusing bridge: B.${key}`); };
  }
  return fake;
}
/** list_tabs only: one Chrome window with the user's tab 10; every other entry still refuses (and is counted). */
export function listingBridge() {
  return Object.assign(refusingBridge(), {
    listTabs: async () => ({ ok: true, frontmost: 'WeChat', chromePid: 42, windows: [{ id: 7, index: 1, minimized: false, mode: 'normal',
      tabs: [{ id: 10, url: 'https://user-page.example.net/home', title: 'user', active: true }] }] }),
    windowProfiles: async () => null, profiles: async () => [],
  });
}
idx.__setBridgeForTests(refusingBridge());

/* ------------------------------------------------------------ fixture pages */
export const hits = [];
export let BASE = '';
const pages = new Map();
export const page = (p, fn) => pages.set(p, fn);
const server = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x');
  let body = '';
  req.on('data', d => { body += d; });
  req.on('end', () => {
    hits.push({ method: req.method, path: u.pathname, search: u.search, body });
    const html = (b, status = 200, head = {}) => { res.writeHead(status, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', ...head }); res.end(b); };
    const fn = pages.get(u.pathname);
    if (fn) return fn({ req, res, u, html, body });
    html('<!doctype html><title>missing</title><p>missing</p>', 404);
  });
});
await new Promise(r => server.listen(0, '127.0.0.1', r));
BASE = `http://127.0.0.1:${server.address().port}`;
export const hitsOf = (p, method = null) => hits.filter(h => h.path === p && (!method || h.method === method)).length;

/* ------------------------------------------------------------ the tier, the real-Chrome opens, OCR */
export const NOW0 = Date.now();
export const realCalls = [];
let realSeq = 900;
export const realHooks = {
  loaded: async ({ url }) => { const tabId = ++realSeq; realCalls.push({ tier: 'loaded', url, tabId }); return { tabId, text: `（loaded 替身）tab=${tabId}` }; },
  takeover: async ({ url }) => { const tabId = ++realSeq; realCalls.push({ tier: 'takeover', url, tabId }); return { tabId, text: `（takeover 替身）tab=${tabId}` }; },
  wait: async (args) => { realCalls.push({ tier: 'wait', tab: args.tab, field: args.field ?? null }); return `（wait 替身）tab=${args.tab}`; },
};
export const tierCalls = [];
export function tier(url, hint, ctx) {
  tierCalls.push({ url, hint, evidence: ctx?.evidence ? { ...ctx.evidence } : null });
  if (/\/listed(\?|$)/.test(String(url))) return { tier: 'takeover', reason: 'bot_hostile' };
  return SR.openTier({ key: 'hl.example', evidence: ctx?.evidence ?? null, hint, now: Date.now() });
}
/** The OCR stand-in: one line per element carrying data-ocr, at its box centre, in the picture's pixels. */
export let ocrLines = async () => [];
export function setOcr(fn) { ocrLines = fn; }
export async function resetHeadless(o = {}) {
  await idx.__headlessForTests({ reset: true, engineOpts: { profileRoot: PROFILES, privateHost: () => false, ...(o.engineOpts ?? {}) },
    tier: o.tier === undefined ? tier : o.tier, realHooks, ocr: async () => ({ lines: await ocrLines() }) });
  idx.__resetLedgerForTests();
  idx.__inputLaneForTests({}).reset();
  for (const f of ['site-evidence.json', 'site-cooldown.json']) rmSync(path.join(path.dirname(S.settingsPath()), f), { force: true });
  realCalls.length = 0; tierCalls.length = 0; bridgeCalls.length = 0;
  process.env.CHROME_BRIDGE_HEADLESS = '1';
  idx.__setBridgeForTests(refusingBridge());
}
export const engine = async () => (await idx.__headlessForTests({})).engine();

/* ------------------------------------------------------------ MCP */
const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
await idx.__connectForTests(serverSide);
const client = new Client({ name: 'hlwire-test', version: '1' }, { capabilities: {} });
await client.connect(clientSide);
export class WatchdogTimeout extends Error {}
export async function within(promise, ms, label) {
  const T = Symbol('t');
  let timer;
  const r = await Promise.race([promise, new Promise(res => { timer = setTimeout(res, ms, T); })]);
  clearTimeout(timer);
  if (r === T) throw new WatchdogTimeout(`${label}: still running after ${ms} ms (watchdog)`);
  return r;
}
export const call = (name, args, ms = 60_000) => within(client.request({ method: 'tools/call', params: { name, arguments: args } },
  CallToolResultSchema, { timeout: 120_000 }), ms, `tools/call ${name}`);
export const text = r => (r.content ?? []).map(c => c.text ?? '').join('\n');
export const rows = () => (existsSync(process.env.CHROME_BRIDGE_ACTIVITY) ? readFileSync(process.env.CHROME_BRIDGE_ACTIVITY, 'utf8') : '')
  .split('\n').filter(Boolean).map(l => JSON.parse(l));
export const tabOf = r => { const m = /tab=(20\d{8})/.exec(text(r)); return m ? Number(m[1]) : null; };
export const evidenceFile = () => SR.evidencePath(S.settingsPath());
export const evidence = () => { try { return JSON.parse(readFileSync(evidenceFile(), 'utf8')).sites; } catch { return {}; } };
export const cooldownFile = () => IL.cooldownPath(S.settingsPath());
export const registryEmpty = () => !existsSync(process.env.CHROME_BRIDGE_TAB_DIR) || readdirSync(process.env.CHROME_BRIDGE_TAB_DIR, { recursive: true })
  .every(f => !String(f).endsWith('.json'));
/** An open headless tab's evaluation (the isolated world) — the test's own look at the page, not a tool. */
export async function peek(tab, body) {
  const e = await engine();
  return e.evalInPage(`JSON.stringify((function(){ ${body} })())`, tab);
}
/** The page's main world (a fixture's own counters live there): one Runtime.evaluate on the tab's session. */
export async function mainWorld(tab, expr) {
  const e = await engine();
  const r = await e.cdp(tab, 'Runtime.evaluate', { expression: expr, returnByValue: true });
  return r.result?.value;
}

/* ------------------------------------------------------------ processes */
export function browserPids() {
  const out = execFileSync('ps', ['-axww', '-o', 'pid=,command='], { encoding: 'utf8', maxBuffer: 64 << 20 });
  return out.split('\n').filter(l => l.includes(`--user-data-dir=${tmp}/`)).map(l => Number(l.trim().split(/\s+/)[0]));
}
let cleaned = false;
export async function cleanup() {
  if (cleaned) return;
  cleaned = true;
  await idx.__headlessForTests({ reset: true }).catch(() => {});
  for (let i = 0; i < 30 && browserPids().length; i++) await new Promise(r => setTimeout(r, 100));
  for (const pid of browserPids()) { try { process.kill(pid, 'SIGKILL'); } catch {} }
  await client.close().catch(() => {});
  server.close();
}
process.on('exit', () => {
  for (const pid of browserPids()) { try { process.kill(pid, 'SIGKILL'); } catch {} }
  try { rmSync(tmp, { recursive: true, force: true }); } catch {}
});

/* ------------------------------------------------------------ runner */
export function runner(label, envName) {
  const cases = [];
  const ONLY = process.env[envName] ? process.env[envName].split(',') : null;
  const add = (name, desc, fn) => cases.push({ name, desc, fn });
  const run = async () => {
    let passed = 0, failed = 0, timedOut = 0;
    for (const c of cases.filter(x => !ONLY || ONLY.includes(x.name))) {
      try { await resetHeadless(); await within(c.fn(), 120_000, c.name); passed++; console.log(`  ok    ${c.name}: ${c.desc}`); }
      catch (e) {
        if (e instanceof WatchdogTimeout) { timedOut++; console.log(`TIMEOUT  ${c.name}: ${c.desc}\n  ${e.message}`); break; }
        failed++; console.log(`FAIL  ${c.name}: ${c.desc}\n${e.stack}`);
      }
    }
    assert.ok(passed + failed + timedOut > 0, `no case named ${ONLY}`);
    await cleanup();
    const left = browserPids();
    if (left.length) { failed++; console.log(`FAIL  cleanup: browser processes left under ${tmp}: ${left.join(' ')}`); }
    console.log(`\n${label} tests: ${passed} passed, ${failed} failed${timedOut ? `, ${timedOut} watchdog timeout (exit 124)` : ''}.`);
    process.exit(timedOut ? 124 : failed ? 1 : 0);
  };
  return { add, run };
}
