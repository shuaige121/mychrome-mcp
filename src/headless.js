/**
 * HEADLESS2 HL1: the built-in headless engine (docs/headless2-design.md §2, §4.2, §6, §7). Nothing here touches the
 * user's Chrome, screen, keyboard or mouse: each server process (worker) runs at most one browser of its own, the locally
 * installed Google Chrome with `--headless=new`, in a fresh temporary profile, driven over `--remote-debugging-pipe`
 * (fd 3 in, fd 4 out, NUL-separated JSON). No TCP port is opened; only this process holds the pipe, and the browser exits
 * by itself when the pipe closes (this process dying included).
 *
 * Lifecycle: started lazily by the first open(), closed after CHROME_BRIDGE_HEADLESS_IDLE_MS (default 5 min) with no
 * headless tab, at most CHROME_BRIDGE_HEADLESS_MAX_TABS (default 8) tabs; a browser that dies (or speaks something that is
 * not JSON) takes all its tabs with it, nothing is re-sent, and 3 such losses within 10 minutes make usable() 'broken'
 * for the rest of the process. The profile lives under ~/Library/Caches/chrome-bridge-mcp/headless/<pid>-<uuid>/ (0700)
 * and is deleted on shutdown; leftovers of dead workers are deleted when a browser starts.
 *
 * Tabs: ids 2_000_000_000 + seq (seq from a random start, or carried over), held only in this process. Every main-frame
 * document request is paused before it is sent (Fetch) and judged by navVerdict: non-http(s) → aborted ('scheme'),
 * a private address the caller did not give → aborted ('private'), the caller's `navPolicy` → aborted ('policy');
 * subframes only by the first two. Downloads are denied; permission prompts are denied (--deny-permission-prompts).
 * No fingerprint evasion: the default user agent (HeadlessChrome) and navigator.webdriver stay as they are.
 *
 * The evaluator runs MyChrome's page scripts in one named isolated world per document ('mychrome'), with the same
 * result rules and shape as bridge.js evalInPage. While a JavaScript dialog is open on a tab every call on it but
 * answerDialog/close answers page_dialog at once (CDP calls on that page would not answer until the dialog is gone).
 *
 * Tier decisions, LEDGER/receipts, escalation and evidence live in src/index.js (HEADLESS2 HL2–HL3); the input tools in
 * src/headless-tools.js (HL4), which use cdp/input/objectFor/settle below (CDP Input events: trusted, the browser's own).
 */
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { BridgeError } from './bridge.js';
import * as S from './settings.js';

export const HEADLESS_TAB_BASE = 2_000_000_000;
/** 2_000_000_000 + seq stays below 2^31 - 1 (the tab id checks in index.js want a positive safe integer). */
export const HEADLESS_SEQ_LIMIT = 147_483_647;
export const WORLD_NAME = 'mychrome';
export const LIMITS = Object.freeze({
  readMs: 8_000,          // evaluator default (FASTREAD1's plain read)
  navigateMs: 15_000,     // Page.navigate + load
  otherMs: 10_000,        // every other CDP request
  startMs: 20_000,        // first answer of a new browser
  settleMs: 500,          // quiet time after load with no new main-frame navigation
  maxTabs: 8,
  browserIdleMs: 5 * 60_000,
  crashWindowMs: 10 * 60_000,
  crashMax: 3,
  closeWaitMs: 3_000,     // Browser.close → exit
  termWaitMs: 2_000,      // SIGTERM → exit
  tabIdleNeverMin: 60,    // tabIdleMinutes 0 ("never") still closes a headless tab after 60 minutes
  goneKeepMs: 30 * 60_000,
});
const PROFILE_NAME = /^(\d+)-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const DIALOG_BUTTONS = Object.freeze({ alert: ['OK'], confirm: ['OK', 'Cancel'], prompt: ['OK', 'Cancel'], beforeunload: ['Leave', 'Cancel'] });

/* ------------------------------------------------------------------ binary, arguments, profile */

export const defaultBinaries = (home = os.homedir()) => [
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  path.join(home, 'Applications', 'Google Chrome.app', 'Contents', 'MacOS', 'Google Chrome'),
];

/** Why `p` cannot be the browser (null: it can): absolute, a regular file, executable, owned by this user or root. */
export function binaryProblem(p) {
  if (typeof p !== 'string' || !path.isAbsolute(p)) return 'not_absolute';
  let st;
  try { st = fs.statSync(p); } catch { return 'not_found'; }
  if (!st.isFile()) return 'not_file';
  try { fs.accessSync(p, fs.constants.X_OK); } catch { return 'not_executable'; }
  if (st.uid !== process.getuid() && st.uid !== 0) return 'bad_owner';
  return null;
}

/** {ok, bin, source} or {ok:false, why, source}. CHROME_BRIDGE_HEADLESS_BIN overrides (and is never replaced by a default). */
export function findBinary({ env = process.env, home = os.homedir(), candidates = null } = {}) {
  const override = env.CHROME_BRIDGE_HEADLESS_BIN;
  if (override != null && String(override).trim() !== '') {
    const why = binaryProblem(String(override));
    return why ? { ok: false, why, source: 'env' } : { ok: true, bin: String(override), source: 'env' };
  }
  for (const c of candidates ?? defaultBinaries(home)) if (!binaryProblem(c)) return { ok: true, bin: c, source: 'default' };
  return { ok: false, why: 'not_found', source: 'default' };
}

/** The browser's whole command line after the binary. No flag that hides automation, none that changes the user agent. */
export function launchArgs(profileDir) {
  return ['--headless=new', `--user-data-dir=${profileDir}`, '--remote-debugging-pipe', '--no-first-run',
    '--no-default-browser-check', '--disable-sync', '--disable-extensions', '--mute-audio', '--password-store=basic',
    '--use-mock-keychain', '--window-size=1280,900', '--renderer-process-limit=4', '--deny-permission-prompts', 'about:blank'];
}

export const defaultProfileRoot = (home = os.homedir()) => path.join(home, 'Library', 'Caches', 'chrome-bridge-mcp', 'headless');

const ownDir = st => st.isDirectory() && !st.isSymbolicLink() && st.uid === process.getuid();

/** A new 0700 directory <root>/<pid>-<uuid>; the root must be this user's own real directory. */
export function makeProfileDir(root) {
  fs.mkdirSync(root, { recursive: true, mode: 0o700 });
  const st = fs.lstatSync(root);
  if (!ownDir(st)) throw new BridgeError('headless_profile_unsafe', '❌ 后台浏览器的临时目录不安全（不是本用户自己的目录），没有启动。');
  if ((st.mode & 0o077) !== 0) fs.chmodSync(root, 0o700);
  const dir = path.join(root, `${process.pid}-${randomUUID()}`);
  fs.mkdirSync(dir, { mode: 0o700 });   // fails if it exists
  return dir;
}

export function pidAlive(pid) {
  try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; }
}

/** Delete the profiles of workers that are gone: name <pid>-<uuid>, this user's real directory (not a link), pid not
 * running, not this process. Never signals anything (their browsers left with the pipe). */
export function cleanStaleProfiles(root, { alive = pidAlive } = {}) {
  const removed = [], kept = [];
  let names = [];
  try { names = fs.readdirSync(root); } catch { return { removed, kept }; }
  for (const name of names) {
    const m = PROFILE_NAME.exec(name);
    const full = path.join(root, name);
    if (!m) { kept.push(name); continue; }
    let st;
    try { st = fs.lstatSync(full); } catch { continue; }
    const pid = Number(m[1]);
    if (!ownDir(st) || pid === process.pid || alive(pid)) { kept.push(name); continue; }
    try { fs.rmSync(full, { recursive: true, force: true, maxRetries: 3 }); removed.push(name); } catch { kept.push(name); }
  }
  return { removed, kept };
}

/** pids whose command line holds exactly `--user-data-dir=<dir>` (the browser and its helpers). */
export function processesWithProfile(dir) {
  let out = '';
  try { out = execFileSync('ps', ['-axww', '-o', 'pid=,command='], { encoding: 'utf8', maxBuffer: 64 << 20 }); } catch { return []; }
  const flag = `--user-data-dir=${dir}`;
  const pids = [];
  for (const line of out.split('\n')) {
    const m = /^\s*(\d+)\s(.*)$/.exec(line);
    if (!m) continue;
    const at = m[2].indexOf(flag);
    if (at < 0) continue;
    const next = m[2][at + flag.length];
    if (next === undefined || next === ' ') pids.push(Number(m[1]));
  }
  return pids;
}

/* ------------------------------------------------------------------ addresses and the navigation rule */

function v4Private(a, b) {
  return a === 127 || a === 10 || a === 0 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) ||
    (a === 169 && b === 254) || (a === 100 && b >= 64 && b <= 127);
}
/** localhost, *.localhost, *.local, loopback, RFC 1918, link-local, CGNAT/Tailscale (100.64/10), 0/8, ::1, ::, fc00::/7,
 * fe80::/10 and IPv4-mapped forms of those. Takes a URL hostname (canonical: WHATWG URL already turned 0x7f.1 into 127.0.0.1). */
export function isPrivateHost(hostname) {
  let h = String(hostname ?? '').toLowerCase();
  if (h.startsWith('[') && h.endsWith(']')) h = h.slice(1, -1);
  h = h.replace(/\.$/, '');
  if (!h) return true;
  if (h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local')) return true;
  const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(h);
  if (v4) return v4Private(Number(v4[1]), Number(v4[2]));
  if (h.includes(':')) {
    if (h === '::1' || h === '::') return true;
    const mappedDotted = /^::ffff:(\d{1,3})\.(\d{1,3})\.\d{1,3}\.\d{1,3}$/.exec(h);
    if (mappedDotted) return v4Private(Number(mappedDotted[1]), Number(mappedDotted[2]));
    const mappedHex = /^::ffff:([0-9a-f]{1,4}):[0-9a-f]{1,4}$/.exec(h);
    if (mappedHex) { const x = parseInt(mappedHex[1], 16); return v4Private(x >> 8, x & 0xff); }
    const first = parseInt(h.split(':')[0] || '0', 16);
    if ((first & 0xfe00) === 0xfc00 || (first & 0xffc0) === 0xfe80) return true;
  }
  return false;
}

/** URL without its fragment (a navigation request never carries one). */
const plainUrl = u => { try { const x = new URL(u); x.hash = ''; return x.href; } catch { return String(u); } };

/** One paused document request: {allow:true} or {allow:false, why: 'scheme'|'private'|'policy', target?}.
 * `agentGiven`: the main-frame request for the URL the caller itself asked for (not a redirect hop). `policy(info)`
 * (main frame only) answers 'allow' / {allow:true} or anything else to abort; a policy that throws aborts. */
export function navVerdict({ url, isMain, agentGiven = false }, { privateHost = isPrivateHost, policy = null, redirect = false } = {}) {
  let u;
  try { u = new URL(url); } catch { return { allow: false, why: 'scheme' }; }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return { allow: false, why: 'scheme' };
  if (!(isMain && agentGiven) && privateHost(u.hostname)) return { allow: false, why: 'private' };
  if (!isMain || !policy) return { allow: true };
  let r;
  try { r = policy({ url: u.href, host: u.hostname, redirect }); } catch { return { allow: false, why: 'policy' }; }
  if (r === 'allow' || (r && r.allow === true)) return { allow: true };
  return { allow: false, why: 'policy', target: r ?? null };
}

/** How long a headless tab may stay unused: the agent-tab setting in minutes, 0 ("never") meaning 60 minutes. */
export function tabIdleMs(minutes) {
  return Number.isFinite(minutes) && minutes > 0 ? minutes * 60_000 : LIMITS.tabIdleNeverMin * 60_000;
}

const envInt = (v, lo, hi, def) => /^\d+$/.test(String(v ?? '').trim()) && Number(v) >= lo && Number(v) <= hi ? Number(v) : def;

/* ------------------------------------------------------------------ the pipe client */

/**
 * CDP over a pair of streams: send(method, params, {sessionId, timeoutMs}) → result; events to onEvent(method, params,
 * sessionId). A message that is not JSON, or an answer to no request, voids the connection (onBroken('protocol')): every
 * pending request fails and nothing is sent again. A request that times out fails; it is never re-sent.
 */
export function createPipeClient({ writable, readable, onEvent = () => {}, onBroken = () => {} }) {
  let nextId = 1, broken = null;
  const pending = new Map();
  const sent = Object.create(null);
  let parts = [];
  const fail = (why, error) => {
    if (broken) return;
    broken = why;
    for (const p of pending.values()) { clearTimeout(p.timer); p.reject(error ?? new BridgeError('headless_crashed', '❌ 后台浏览器的连接断开了，没有重试任何操作。')); }
    pending.clear();
    parts = [];
    onBroken(why);
  };
  const handle = text => {
    let msg;
    try { msg = JSON.parse(text); } catch { return fail('protocol'); }
    if (!msg || typeof msg !== 'object') return fail('protocol');
    if (Object.hasOwn(msg, 'id')) {
      const p = pending.get(msg.id);
      if (!p) return;   // an answer after its timeout: dropped
      pending.delete(msg.id);
      clearTimeout(p.timer);
      if (msg.error) p.reject(Object.assign(new BridgeError('cdp_error', `❌ 后台浏览器拒绝了 ${p.method}。`),
        { cdpCode: msg.error.code, cdpMessage: String(msg.error.message ?? '').slice(0, 200), method: p.method }));
      else p.resolve(msg.result ?? {});
      return;
    }
    if (typeof msg.method !== 'string') return fail('protocol');
    try { onEvent(msg.method, msg.params ?? {}, msg.sessionId ?? null); } catch { /* an observer's bug never voids the pipe */ }
  };
  const feed = chunk => {
    if (broken) return;
    let start = 0;
    for (;;) {
      const at = chunk.indexOf(0, start);
      if (at < 0) { if (start < chunk.length) parts.push(chunk.subarray(start)); return; }
      parts.push(chunk.subarray(start, at));
      const text = Buffer.concat(parts).toString('utf8');
      parts = [];
      start = at + 1;
      handle(text);
      if (broken) return;
    }
  };
  readable?.on('data', feed);
  const send = (method, params = {}, { sessionId = null, timeoutMs = LIMITS.otherMs } = {}) => new Promise((resolve, reject) => {
    if (broken) return reject(new BridgeError('headless_crashed', '❌ 后台浏览器的连接已断开。'));
    const id = nextId++;
    const timer = setTimeout(() => {
      if (!pending.delete(id)) return;
      reject(Object.assign(new BridgeError('headless_timeout', `❌ 后台浏览器 ${Math.round(timeoutMs / 100) / 10} 秒内没有回应 ${method}；没有重试。`),
        { method, timeoutMs, inputDelivery: 'unknown' }));
    }, timeoutMs);
    timer.unref?.();
    pending.set(id, { resolve, reject, timer, method });
    sent[method] = (sent[method] ?? 0) + 1;
    const msg = { id, method, params };
    if (sessionId) msg.sessionId = sessionId;
    try { writable.write(JSON.stringify(msg) + '\0'); }
    catch { pending.delete(id); clearTimeout(timer); reject(new BridgeError('headless_crashed', '❌ 后台浏览器的连接已断开。')); }
  });
  return { send, feed, fail, get broken() { return broken; }, get pendingCount() { return pending.size; }, sent };
}

/* ------------------------------------------------------------------ the engine */

const sleep = ms => new Promise(r => { const t = setTimeout(r, ms); t.unref?.(); });
const gone = (id, why) => Object.assign(new BridgeError('tab_gone',
  `❌ 后台标签 tab=${id} 已不存在（${why === 'crash' ? '后台浏览器意外退出' : why === 'shutdown' ? 'MyChrome 关闭了后台浏览器' : '已关闭或超时'}）；需要的话重新 open_tab。`),
{ tabId: id, goneWhy: why, inputDelivery: 'not_sent' });

/**
 * One worker's headless browser. Options (all optional): env, home, profileRoot, candidates (binaries to look for),
 * spawnImpl, now, setting() (the 'headless' setting), tabIdleMinutes(), navPolicy(info), privateHost(hostname),
 * onEvent(event), seq (the next id's sequence number, from a hot-swap carry).
 */
export function createHeadless(opts = {}) {
  const env = opts.env ?? process.env;
  const home = opts.home ?? os.homedir();
  const now = opts.now ?? Date.now;
  const spawnImpl = opts.spawnImpl ?? spawn;
  const config = {
    navPolicy: opts.navPolicy ?? null,
    privateHost: opts.privateHost ?? isPrivateHost,
    profileRoot: opts.profileRoot ?? defaultProfileRoot(home),
  };
  const onEvent = ev => { try { opts.onEvent?.(ev); } catch { /* observers never break the engine */ } };
  const setting = opts.setting ?? (() => S.get('headless', env));
  const idleMinutes = opts.tabIdleMinutes ?? (() => S.get('tabIdleMinutes', env));
  const maxTabs = () => envInt(env.CHROME_BRIDGE_HEADLESS_MAX_TABS, 1, 64, LIMITS.maxTabs);
  const browserIdleMs = () => envInt(env.CHROME_BRIDGE_HEADLESS_IDLE_MS, 0, 24 * 3600_000, LIMITS.browserIdleMs);

  let seq = Number.isSafeInteger(opts.seq) && opts.seq >= 1 && opts.seq < HEADLESS_SEQ_LIMIT ? opts.seq : 1 + Math.floor(Math.random() * 1e8);
  let browser = null, starting = null, idleTimer = null, opening = 0, brokenFlag = false;
  const crashes = [];
  const tabs = new Map();          // tabId → tab
  const bySession = new Map();     // sessionId → tab
  const goneIds = new Map();       // tabId → {why, at}
  const unclaimed = new Map();     // targetId → {sessionId, waiting, openerId}
  const claimWaiters = new Map();  // targetId → resolve
  let lastStart = null;            // {ms} or {failed: code}

  const nextId = () => {
    const id = HEADLESS_TAB_BASE + seq;
    seq = seq + 1 >= HEADLESS_SEQ_LIMIT ? 1 : seq + 1;
    return id;
  };
  const markGone = (id, why) => {
    goneIds.set(id, { why, at: now() });
    for (const [k, v] of goneIds) if (now() - v.at > LIMITS.goneKeepMs) goneIds.delete(k);
  };
  const isHeadlessId = id => Number.isSafeInteger(id) && id > HEADLESS_TAB_BASE && id < HEADLESS_TAB_BASE + HEADLESS_SEQ_LIMIT;
  const live = id => {
    const tab = tabs.get(id);
    if (tab) return tab;
    throw gone(id, goneIds.get(id)?.why ?? 'unknown');
  };

  function broken() {
    if (brokenFlag) return true;
    const t = now();
    while (crashes.length && t - crashes[0] > LIMITS.crashWindowMs) crashes.shift();
    if (crashes.length >= LIMITS.crashMax) brokenFlag = true;
    return brokenFlag;
  }
  /** 'ok' | 'unavailable' (no usable binary) | 'broken' (3 losses within 10 minutes; sticky for this process). */
  function usable() {
    if (broken()) return 'broken';
    return findBinary({ env, home, candidates: opts.candidates ?? null }).ok ? 'ok' : 'unavailable';
  }

  function armIdle() {
    clearTimeout(idleTimer); idleTimer = null;
    if (!browser || tabs.size || opening) return;
    idleTimer = setTimeout(() => { idleTimer = null; if (browser && !tabs.size && !opening) shutdown('idle').catch(() => {}); }, browserIdleMs());
    idleTimer.unref?.();
  }

  /* ---- browser process */

  function lost(b, why) {
    if (b.lost || b.ending) return;
    b.lost = true;
    if (browser === b) browser = null;
    b.client.fail(why, new BridgeError('headless_crashed', '❌ 后台浏览器意外退出，后台标签都没了（没有重试任何操作）。'));
    const ids = [...tabs.keys()];
    for (const id of ids) markGone(id, 'crash');
    tabs.clear(); bySession.clear(); unclaimed.clear();
    crashes.push(now());
    broken();
    clearTimeout(idleTimer); idleTimer = null;
    reap(b).catch(() => {});
    onEvent({ type: 'crash', why, tabs: ids });
  }

  /** Make sure the process and its profile are gone (a void connection leaves the process running). */
  async function reap(b, { closeFirst = false } = {}) {
    let how = 'gone';
    if (!b.exitedFlag) {
      if (closeFirst) {
        how = 'close';
        b.client.send('Browser.close', {}, { timeoutMs: LIMITS.closeWaitMs }).catch(() => {});
        await Promise.race([b.exited, sleep(LIMITS.closeWaitMs)]);
      }
      if (!b.exitedFlag) {
        how = 'term';
        try { b.child.kill('SIGTERM'); } catch {}
        await Promise.race([b.exited, sleep(LIMITS.termWaitMs)]);
      }
      if (!b.exitedFlag) {
        how = 'kill';
        try { b.child.kill('SIGKILL'); } catch {}
        await Promise.race([b.exited, sleep(LIMITS.termWaitMs)]);
      }
    }
    // Helpers (renderer, GPU) leave right after the browser; wait for them (by this profile's exact path) before deleting.
    for (let i = 0; i < 20 && processesWithProfile(b.dir).length; i++) await sleep(100);
    for (const pid of processesWithProfile(b.dir)) { try { process.kill(pid, 'SIGKILL'); } catch {} }
    try { fs.rmSync(b.dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); } catch {}
    process.off('exit', b.onProcessExit);
    return how;
  }

  async function start() {
    const u = usable();
    if (u !== 'ok') throw Object.assign(new BridgeError(u === 'broken' ? 'headless_broken' : 'headless_unavailable',
      u === 'broken' ? '❌ 后台浏览器 10 分钟内意外退出了 3 次，本次运行不再使用后台浏览器。' : '❌ 没有找到可用的后台浏览器（Google Chrome）。'),
    { escalation: u, inputDelivery: 'not_sent' });
    const bin = findBinary({ env, home, candidates: opts.candidates ?? null }).bin;
    try { cleanStaleProfiles(config.profileRoot); } catch {}
    const dir = makeProfileDir(config.profileRoot);
    const t0 = now();
    let child;
    try { child = spawnImpl(bin, launchArgs(dir), { stdio: ['ignore', 'ignore', 'pipe', 'pipe', 'pipe'] }); }
    catch { try { fs.rmSync(dir, { recursive: true, force: true }); } catch {} crashes.push(now()); throw startFailed('spawn'); }
    const b = { child, pid: child.pid, dir, exitedFlag: false, lost: false, ending: false, startedAt: t0, stderrTail: '' };
    b.exited = new Promise(resolve => child.once('exit', () => { b.exitedFlag = true; resolve(); }));
    b.onProcessExit = () => { try { child.kill('SIGKILL'); } catch {} try { fs.rmSync(dir, { recursive: true, force: true }); } catch {} };
    process.on('exit', b.onProcessExit);
    child.on('error', () => {});
    child.stdio[2]?.on('data', d => { b.stderrTail = (b.stderrTail + d).slice(-2000); });
    for (const s of [child.stdio[3], child.stdio[4]]) s?.on('error', () => {});
    b.client = createPipeClient({ writable: child.stdio[3], readable: child.stdio[4],
      onEvent: (m, p, sid) => dispatch(b, m, p, sid), onBroken: why => lost(b, why) });
    child.stdio[4]?.on('close', () => lost(b, 'pipe_closed'));
    child.once('exit', () => lost(b, 'exit'));
    try {
      const ver = await b.client.send('Browser.getVersion', {}, { timeoutMs: LIMITS.startMs });
      b.version = String(ver.product ?? '');
      try { os.setPriority(b.pid, 10); } catch {}
      await b.client.send('Browser.setDownloadBehavior', { behavior: 'deny', eventsEnabled: true });
      await b.client.send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: true, flatten: true,
        filter: [{ type: 'page', exclude: false }, { exclude: true }] });
    } catch (e) {
      if (!b.lost) { crashes.push(now()); broken(); b.lost = true; b.client.fail('start'); }
      await reap(b);
      lastStart = { failed: e?.code ?? 'start' };
      throw startFailed(e?.code ?? 'start');
    }
    if (b.lost) { lastStart = { failed: 'exit' }; throw startFailed('exit'); }
    b.startMs = now() - t0;
    lastStart = { ms: b.startMs };
    browser = b;
    onEvent({ type: 'browser_start', ms: b.startMs, pid: b.pid });
    return b;
  }
  const startFailed = why => Object.assign(new BridgeError('headless_start_failed', `❌ 后台浏览器没能启动（${why}）。`),
    { escalation: 'unavailable', startWhy: why, inputDelivery: 'not_sent' });

  /** The running browser, started if needed: {b, startedMs (this call started it) | null}. */
  async function ensure() {
    if (browser && !browser.lost) return { b: browser, startedMs: null };
    if (!starting) starting = start().finally(() => { starting = null; });
    const b = await starting;
    return { b, startedMs: b.startMs };
  }

  /* ---- events */

  function dispatch(b, method, p, sessionId) {
    if (method === 'Target.attachedToTarget') return attached(b, p);
    if (method === 'Target.detachedFromTarget') {
      const tab = bySession.get(p.sessionId);
      if (tab) dropTab(tab, 'target_closed');
      return;
    }
    if (method === 'Browser.downloadWillBegin' || method === 'Page.downloadWillBegin') {
      const tab = sessionId ? bySession.get(sessionId) : [...tabs.values()].find(t => t.mainFrameId === p.frameId);
      if (tab) { tab.downloads++; onEvent({ type: 'download', tabId: tab.tabId }); }
      return;
    }
    const tab = sessionId ? bySession.get(sessionId) : null;
    if (!tab) return;
    switch (method) {
      case 'Fetch.requestPaused': return paused(b, tab, p);
      case 'Page.javascriptDialogOpening':
        tab.dialog = { type: DIALOG_BUTTONS[p.type] ? p.type : 'alert', message: String(p.message ?? '').slice(0, 2000),
          defaultPrompt: String(p.defaultPrompt ?? ''), at: now() };
        for (const w of [...tab.dialogWaiters]) w();
        onEvent({ type: 'dialog', tabId: tab.tabId, dialogType: tab.dialog.type });
        return;
      case 'Page.javascriptDialogClosed': tab.dialog = null; return;
      case 'Page.frameNavigated':
        if (!p.frame?.parentId) { tab.url = p.frame.url + (p.frame.urlFragment ?? ''); tab.mainFrameId = p.frame.id; resetWorld(tab); tab.navEvents++; }
        return;
      case 'Page.frameStartedLoading': if (p.frameId === tab.mainFrameId) tab.navEvents++; return;
      case 'Page.navigatedWithinDocument': if (p.frameId === tab.mainFrameId) tab.url = p.url; return;
      case 'Page.loadEventFired': tab.loads++; for (const w of [...tab.loadWaiters]) w(); return;
      case 'Runtime.executionContextsCleared': resetWorld(tab); return;
      case 'Runtime.executionContextDestroyed': if (p.executionContextId === tab.world) resetWorld(tab); return;
      case 'Network.responseReceived':
        if (p.type === 'Document' && p.frameId === tab.mainFrameId)
          tab.mainResponse = { status: p.response?.status ?? null, url: p.response?.url ?? '', remoteIPAddress: p.response?.remoteIPAddress ?? null };
        return;
      case 'Inspector.targetCrashed': dropTab(tab, 'renderer_crash'); return;
      // HL4: a file chooser the page opened while interception is on (upload_file through a button).
      case 'Page.fileChooserOpened': tab.fileChooser = { backendNodeId: p.backendNodeId ?? null, mode: p.mode ?? null, at: now() };
        for (const w of [...tab.chooserWaiters]) w(); return;
    }
  }

  function resetWorld(tab) { tab.world = null; tab.worldGen++; }

  async function paused(b, tab, p) {
    const isMain = p.frameId === tab.mainFrameId;
    const redirect = !!p.redirectedRequestId;
    const url = p.request?.url ?? '';
    const agentGiven = isMain && !redirect && tab.expecting != null && plainUrl(url) === tab.expecting;
    if (agentGiven) tab.expecting = null;
    if (isMain) tab.navEvents++;
    const v = navVerdict({ url, isMain, agentGiven }, { privateHost: config.privateHost, policy: config.navPolicy, redirect });
    tab.navLog.push({ url, main: isMain, redirect, verdict: v.allow ? 'allow' : v.why, at: now(), seq: ++tab.navSeq });
    if (tab.navLog.length > 50) tab.navLog.shift();
    const s = { sessionId: tab.sessionId };
    if (v.allow) { b.client.send('Fetch.continueRequest', { requestId: p.requestId }, s).catch(() => {}); return; }
    tab.lastBlocked = { why: v.why, url, main: isMain, redirect, target: v.target ?? null, at: now(), seq: tab.navSeq };
    b.client.send('Fetch.failRequest', { requestId: p.requestId, errorReason: 'Aborted' }, s).catch(() => {});
    // HL3: a main-frame navigation stopped here never loads: whoever waits for its load (settle, the post-load quiet time)
    // stops waiting now; the page stays where it was.
    if (isMain) for (const w of [...tab.loadWaiters]) w();
    onEvent({ type: 'nav_blocked', tabId: tab.tabId, why: v.why, main: isMain, redirect });
  }

  function attached(b, p) {
    const info = p.targetInfo ?? {};
    if (info.type !== 'page') return;
    const entry = { sessionId: p.sessionId, waiting: !!p.waitingForDebugger, openerId: info.openerId ?? null };
    const opener = entry.openerId && [...tabs.values()].find(t => t.targetId === entry.openerId);
    if (opener) return popup(b, info.targetId, entry, opener);
    const w = claimWaiters.get(info.targetId);
    if (w) { claimWaiters.delete(info.targetId); w(entry); return; }
    unclaimed.set(info.targetId, entry);
    // A paused page nobody claims (not ours, no known opener) is closed rather than left waiting forever.
    if (entry.waiting) {
      const t = setTimeout(() => {
        if (unclaimed.get(info.targetId) === entry) { unclaimed.delete(info.targetId); b.client.send('Target.closeTarget', { targetId: info.targetId }).catch(() => {}); }
      }, 5_000);
      t.unref?.();
    }
  }

  function claim(targetId) {
    const e = unclaimed.get(targetId);
    if (e) { unclaimed.delete(targetId); return Promise.resolve(e); }
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => { claimWaiters.delete(targetId); reject(new BridgeError('headless_timeout', '❌ 后台浏览器没有接上新标签。')); }, LIMITS.otherMs);
      t.unref?.();
      claimWaiters.set(targetId, e2 => { clearTimeout(t); resolve(e2); });
    });
  }

  function newTab(targetId, sessionId, from = null) {
    const tab = { tabId: nextId(), targetId, sessionId, mainFrameId: targetId, url: 'about:blank', title: '', from,
      createdAt: now(), lastUsed: now(), busy: 0, dialog: null, dialogWaiters: new Set(), loadWaiters: new Set(),
      world: null, worldGen: 0, navEvents: 0, loads: 0, navLog: [], lastBlocked: null, mainResponse: null, downloads: 0, expecting: null,
      fileChooser: null, chooserWaiters: new Set(), navSeq: 0 };
    tabs.set(tab.tabId, tab);
    bySession.set(sessionId, tab);
    clearTimeout(idleTimer); idleTimer = null;
    return tab;
  }

  /** Interception first: on a target that waits for the debugger, only Fetch.enable answers before it runs (a popup has no
   * document yet; Page/Runtime/Network answer once it does). All four are sent before the target is resumed, so no
   * document request can pass unjudged. */
  async function setupSession(b, tab, waiting) {
    const s = { sessionId: tab.sessionId };
    const rest = Promise.all([b.client.send('Page.enable', {}, s), b.client.send('Runtime.enable', {}, s), b.client.send('Network.enable', {}, s)]);
    rest.catch(() => {});
    await b.client.send('Fetch.enable', { patterns: [{ urlPattern: '*', resourceType: 'Document', requestStage: 'Request' }] }, s);
    if (waiting) await b.client.send('Runtime.runIfWaitingForDebugger', {}, s);
    await rest;
    const tree = await b.client.send('Page.getFrameTree', {}, s);
    if (tree?.frameTree?.frame?.id) tab.mainFrameId = tree.frameTree.frame.id;
  }

  async function popup(b, targetId, entry, opener) {
    if (tabs.size + opening >= maxTabs()) {
      b.client.send('Target.closeTarget', { targetId }).catch(() => {});
      onEvent({ type: 'popup_refused', from: opener.tabId, why: 'full' });
      return;
    }
    const tab = newTab(targetId, entry.sessionId, opener.tabId);
    try { await setupSession(b, tab, entry.waiting); onEvent({ type: 'popup', tabId: tab.tabId, from: opener.tabId }); }
    catch { dropTab(tab, 'setup_failed'); b.client.send('Target.closeTarget', { targetId }).catch(() => {}); }
  }

  function dropTab(tab, why) {
    if (tabs.get(tab.tabId) !== tab) return;
    tabs.delete(tab.tabId); bySession.delete(tab.sessionId);
    markGone(tab.tabId, why);
    for (const w of [...tab.dialogWaiters]) w();
    armIdle();
  }

  /* ---- navigation */

  function waitLoad(tab, ms) {
    let done;
    const p = new Promise(resolve => {
      const t = setTimeout(() => finish('timeout'), Math.max(0, ms)); t.unref?.();
      const onLoad = () => finish('load'), onDialog = () => finish('dialog');
      function finish(how) { clearTimeout(t); tab.loadWaiters.delete(onLoad); tab.dialogWaiters.delete(onDialog); resolve(how); }
      done = () => finish('cancel');
      tab.loadWaiters.add(onLoad); tab.dialogWaiters.add(onDialog);
    });
    return { promise: p, cancel: () => done() };
  }

  /** Navigate a tab and wait for load (or the deadline), then 500 ms with no new main-frame navigation.
   * {ok:true, url, title, status, loadTimedOut, dialog} or {ok:false, errorText, blocked:{why,url,...}|null}. */
  async function navigateTab(b, tab, url, timeoutMs = LIMITS.navigateMs) {
    if (tab.dialog) throw dialogError(tab);
    const deadline = now() + timeoutMs;
    tab.expecting = plainUrl(url);
    tab.lastBlocked = null;
    const loads = tab.loads;
    const load = waitLoad(tab, timeoutMs);
    let r;
    try { r = await raceDialog(tab, b.client.send('Page.navigate', { url }, { sessionId: tab.sessionId, timeoutMs })); }
    catch (e) { load.cancel(); tab.expecting = null; if (e?.code === 'page_dialog') return { ok: true, ...meta(tab), dialog: pageDialogOf(tab), loadTimedOut: false }; throw e; }
    if (r.errorText) { load.cancel(); tab.expecting = null; return { ok: false, errorText: String(r.errorText), blocked: tab.lastBlocked, url: tab.url }; }
    let how = tab.loads > loads ? 'load' : r.loaderId ? await load.promise : 'same_document';
    load.cancel();
    let loadTimedOut = how === 'timeout';
    while (how !== 'dialog' && !loadTimedOut && now() < deadline) {
      const mark = tab.navEvents;
      await sleep(Math.min(LIMITS.settleMs, Math.max(0, deadline - now())));
      if (tab.dialog) { how = 'dialog'; break; }
      if (tab.navEvents === mark) break;
      const again = waitLoad(tab, deadline - now());
      how = await again.promise;
      loadTimedOut = how === 'timeout';
    }
    tab.expecting = null;
    if (tab.dialog) return { ok: true, ...meta(tab), dialog: pageDialogOf(tab), loadTimedOut, blocked: tab.lastBlocked };
    await refreshMeta(b, tab);
    return { ok: true, ...meta(tab), loadTimedOut, blocked: tab.lastBlocked };
  }
  const meta = tab => ({ url: tab.url, title: tab.title, status: tab.mainResponse?.status ?? null });

  async function refreshMeta(b, tab) {
    try {
      const ctx = await world(b, tab);
      const r = await raceDialog(tab, b.client.send('Runtime.evaluate', { expression: 'JSON.stringify([location.href, document.title])',
        contextId: ctx, returnByValue: true }, { sessionId: tab.sessionId, timeoutMs: 2_000 }));
      const [u, t] = JSON.parse(r.result.value);
      tab.url = String(u); tab.title = String(t);
    } catch { /* keep what the events said */ }
  }

  /* ---- dialogs */

  function pageDialogOf(tab) {
    const d = tab.dialog;
    if (!d) return { known: true, open: false };
    return { known: true, open: true, kind: 'page_js_dialog', blocker: 'page_js_dialog', type: d.type, title: '网页对话框',
      texts: d.message ? [d.message] : [], buttons: [...DIALOG_BUTTONS[d.type]], ...(d.type === 'prompt' ? { defaultPrompt: d.defaultPrompt } : {}),
      identity: { tabId: tab.tabId }, headless: true };
  }
  function dialogError(tab) {
    return Object.assign(new BridgeError('page_dialog', `⚠️ 后台标签 tab=${tab.tabId} 开着网页对话框（${tab.dialog.type}）；它开着时网页读不了也点不了，先用 answer_dialog 选一个按钮。`),
      { blocker: 'page_js_dialog', inputDelivery: 'not_sent', dialog: pageDialogOf(tab), tabId: tab.tabId });
  }
  /** `promise`, or page_dialog as soon as a dialog opens on the tab (the CDP answer would wait for the dialog). */
  function raceDialog(tab, promise) {
    promise.catch(() => {});
    if (tab.dialog) return Promise.reject(dialogError(tab));
    return new Promise((resolve, reject) => {
      const onDialog = () => { tab.dialogWaiters.delete(onDialog); reject(tab.dialog ? dialogError(tab) : gone(tab.tabId, goneIds.get(tab.tabId)?.why ?? 'unknown')); };
      tab.dialogWaiters.add(onDialog);
      promise.then(v => { tab.dialogWaiters.delete(onDialog); resolve(v); }, e => { tab.dialogWaiters.delete(onDialog); reject(e); });
    });
  }

  /* ---- the evaluator */

  async function world(b, tab) {
    if (tab.world != null) return tab.world;
    const gen = tab.worldGen;
    const r = await raceDialog(tab, b.client.send('Page.createIsolatedWorld', { frameId: tab.mainFrameId, worldName: WORLD_NAME }, { sessionId: tab.sessionId }));
    if (tab.worldGen === gen) tab.world = r.executionContextId;
    return r.executionContextId;
  }

  const badResult = why => new BridgeError('bad_page_result', `❌ 页面脚本返回了无法使用的结果（${why}）。`);

  /** HEADLESS.bridge.evalInPage: `source` (one expression that yields a JSON string, as src/page/*.js) in the tab's
   * isolated world. Same rules as bridge.js evalInPage: ok:false → BridgeError(error, message); not JSON →
   * bad_page_result. Returns {...payload, bounds: null, target: {tabId, windowId: null, url, title, tabActive: true,
   * windowIndex: null, minimized: false}}. Never re-sent, except once when the cached world was already gone before the
   * script ran ("Cannot find context"). */
  async function evalInPage(source, tabId, { timeoutMs = LIMITS.readMs } = {}) {
    const tab = live(tabId);
    const b = browser;
    if (!b) throw gone(tabId, 'crash');
    if (tab.dialog) throw dialogError(tab);
    tab.lastUsed = now(); tab.busy++;
    try {
      let r;
      for (let attempt = 0; ; attempt++) {
        const ctx = await world(b, tab);
        try {
          r = await raceDialog(tab, b.client.send('Runtime.evaluate', { expression: String(source), contextId: ctx, returnByValue: true },
            { sessionId: tab.sessionId, timeoutMs }));
          break;
        } catch (e) {
          if (attempt === 0 && e?.code === 'cdp_error' && /Cannot find context/i.test(e.cdpMessage ?? '')) { resetWorld(tab); continue; }
          if (e?.code === 'cdp_error' && /context was destroyed|Inspected target navigated/i.test(e.cdpMessage ?? '')) {
            resetWorld(tab);
            throw Object.assign(new BridgeError('headless_context_lost', '❌ 页面在脚本运行时跳转了，结果没有拿到。'), { inputDelivery: 'unknown' });
          }
          throw e;
        }
      }
      if (r.exceptionDetails) throw badResult('exception');
      const value = r.result?.value;
      if (typeof value !== 'string') throw badResult('not_string');
      let payload;
      try { payload = JSON.parse(value); } catch { throw badResult('not_json'); }
      if (!payload || typeof payload !== 'object' || Array.isArray(payload)) throw badResult('not_object');
      if (!payload.ok) throw new BridgeError(payload.error || 'page_error', payload.message || '页面脚本执行失败');
      await refreshMeta(b, tab);
      return { ...payload, bounds: null, target: chromeInfoOf(tab) };
    } finally { tab.busy--; tab.lastUsed = now(); }
  }
  const chromeInfoOf = tab => ({ tabId: tab.tabId, windowId: null, url: tab.url, title: tab.title, tabActive: true, windowIndex: null, minimized: false });

  /* ---- public operations */

  /** Open `url` in a new headless tab: {tabId, ok, url, title, status, loadTimedOut, blocked, dialog?, browserStartMs}.
   * A navigation the rule aborted leaves the tab on about:blank with ok:false and `blocked`. Throws headless_full at the
   * cap, headless_unavailable / headless_broken / headless_start_failed when there is no browser. */
  async function open(url, { timeoutMs = LIMITS.navigateMs } = {}) {
    if (tabs.size + opening >= maxTabs()) throw Object.assign(new BridgeError('headless_full', `❌ 后台标签已满（${maxTabs()} 个）。`),
      { escalation: 'full', inputDelivery: 'not_sent' });
    opening++;
    clearTimeout(idleTimer); idleTimer = null;
    let tab = null;
    try {
      const { b, startedMs } = await ensure();
      const created = await b.client.send('Target.createTarget', { url: 'about:blank' });
      const entry = await claim(created.targetId);
      tab = newTab(created.targetId, entry.sessionId);
      await setupSession(b, tab, entry.waiting);
      const nav = await navigateTab(b, tab, url, timeoutMs);
      return { tabId: tab.tabId, ...nav, browserStartMs: startedMs };
    } catch (e) {
      if (tab) await close(tab.tabId).catch(() => {});
      throw e;
    } finally { opening--; armIdle(); }
  }

  async function navigate(tabId, url, { timeoutMs = LIMITS.navigateMs } = {}) {
    const tab = live(tabId);
    const b = browser;
    tab.busy++; tab.lastUsed = now();
    try { return await navigateTab(b, tab, url, timeoutMs); } finally { tab.busy--; tab.lastUsed = now(); }
  }

  async function close(tabId) {
    const tab = tabs.get(tabId);
    if (!tab) return false;
    const b = browser;
    dropTab(tab, 'closed');
    if (b) await b.client.send('Target.closeTarget', { targetId: tab.targetId }).catch(() => {});
    return true;
  }

  function pageDialog(target = null) {
    const id = typeof target === 'object' && target ? target.tabId : target;
    return pageDialogOf(live(id));
  }

  async function answerDialog(tabId, { button, text } = {}) {
    const tab = live(tabId);
    const d = tab.dialog;
    if (!d) throw Object.assign(new BridgeError('no_dialog', `❌ 后台标签 tab=${tabId} 没有开着的对话框。`), { inputDelivery: 'not_sent' });
    const buttons = DIALOG_BUTTONS[d.type];
    if (!buttons.includes(button)) throw Object.assign(new BridgeError('dialog_button_unknown', `❌ 对话框上没有「${String(button).slice(0, 40)}」，可选：${buttons.join(' / ')}。`), { inputDelivery: 'not_sent' });
    const accept = button === 'OK' || button === 'Leave';
    const params = { accept };
    if (d.type === 'prompt' && accept && text != null) params.promptText = String(text);
    await browser.client.send('Page.handleJavaScriptDialog', params, { sessionId: tab.sessionId });
    tab.dialog = null;
    tab.lastUsed = now();
    return { type: d.type, button, accepted: accept };
  }

  function chromeInfo(tabId) { return chromeInfoOf(live(tabId)); }

  /** PNG of the tab's viewport and the geometry to check a later click against: {png, cssW, cssH, scrollX, scrollY, url}. */
  async function screenshot(tabId) {
    const tab = live(tabId);
    const b = browser;
    if (tab.dialog) throw dialogError(tab);
    tab.busy++; tab.lastUsed = now();
    try {
      const s = { sessionId: tab.sessionId };
      const m = await raceDialog(tab, b.client.send('Page.getLayoutMetrics', {}, s));
      const vp = m.cssVisualViewport ?? m.visualViewport ?? {};
      const shot = await raceDialog(tab, b.client.send('Page.captureScreenshot', { format: 'png' }, { ...s, timeoutMs: LIMITS.readMs }));
      return { headless: true, tabId, png: Buffer.from(shot.data, 'base64'), cssW: vp.clientWidth, cssH: vp.clientHeight,
        scrollX: vp.pageX ?? 0, scrollY: vp.pageY ?? 0, url: tab.url };
    } finally { tab.busy--; tab.lastUsed = now(); }
  }

  /** Tabs unused for longer than tabIdleMs(setting), not in a call (HL2 closes them). */
  function idleTabs(at = now()) {
    const limit = tabIdleMs(idleMinutes());
    return [...tabs.values()].filter(t => !t.busy && at - t.lastUsed >= limit).map(t => t.tabId);
  }

  /** Close the browser: Browser.close, 3 s, SIGTERM, 2 s, SIGKILL; then the profile is deleted. {how, ms}. */
  async function shutdown(why = 'shutdown') {
    clearTimeout(idleTimer); idleTimer = null;
    if (starting) await starting.catch(() => {});
    const b = browser;
    if (!b) return { how: 'none', ms: 0 };
    browser = null;
    b.ending = true;
    const ids = [...tabs.keys()];
    for (const id of ids) markGone(id, why === 'idle' ? 'closed' : 'shutdown');
    tabs.clear(); bySession.clear(); unclaimed.clear();
    const t0 = now();
    const how = await reap(b, { closeFirst: true });
    b.client.fail('shutdown');
    onEvent({ type: 'browser_stop', why, ms: now() - t0 });
    return { how, ms: now() - t0 };
  }

  /* ---- HL4: input and page primitives for src/headless-tools.js (trusted CDP events; never the user's mouse or keys) */

  /** One CDP command on a tab's session, answered or page_dialog as soon as a JS dialog opens (the command is left to finish). */
  async function cdp(tabId, method, params = {}, { timeoutMs = LIMITS.otherMs } = {}) {
    const tab = live(tabId);
    const b = browser;
    if (!b) throw gone(tabId, 'crash');
    if (tab.dialog) throw dialogError(tab);
    tab.busy++; tab.lastUsed = now();
    try { return await raceDialog(tab, b.client.send(method, params, { sessionId: tab.sessionId, timeoutMs })); }
    finally { tab.busy--; tab.lastUsed = now(); }
  }

  /** Input events in order (Input.dispatch*). The dialog race (design §4.1): a dialog the events open answers at once with
   * {sent, dialog} (the pending command finishes after the dialog is answered); otherwise {sent, dialog: null}. A command
   * that fails part-way throws with `sent` (the count already delivered) on the error. */
  async function input(tabId, events) {
    const tab = live(tabId);
    const b = browser;
    if (!b) throw gone(tabId, 'crash');
    if (tab.dialog) throw dialogError(tab);
    tab.busy++; tab.lastUsed = now();
    let sent = 0;
    try {
      for (const ev of events) {
        try { await raceDialog(tab, b.client.send(ev.method, ev.params ?? {}, { sessionId: tab.sessionId, timeoutMs: ev.timeoutMs ?? LIMITS.otherMs })); }
        catch (e) {
          if (e?.code === 'page_dialog') return { sent: sent + 1, dialog: pageDialogOf(tab) };
          throw Object.assign(e, { sent });
        }
        sent++;
      }
      return { sent, dialog: tab.dialog ? pageDialogOf(tab) : null };
    } finally { tab.busy--; tab.lastUsed = now(); }
  }

  /** A remote object handle for `expression` evaluated in the tab's isolated world (DOM.setFileInputFiles takes it). */
  async function objectFor(tabId, expression) {
    const tab = live(tabId);
    const b = browser;
    if (!b) throw gone(tabId, 'crash');
    if (tab.dialog) throw dialogError(tab);
    const ctx = await world(b, tab);
    const r = await raceDialog(tab, b.client.send('Runtime.evaluate', { expression, contextId: ctx, returnByValue: false }, { sessionId: tab.sessionId }));
    if (r.exceptionDetails || !r.result?.objectId) return null;
    return r.result.objectId;
  }

  /** After an input: a navigation it started (a new main-frame request, or one already under way) is waited for (load or
   * the deadline, then the 500 ms quiet time, as navigate); none within `quietMs` returns at once. {navigated, dialog, url}. */
  async function settle(tabId, { quietMs = 300, timeoutMs = LIMITS.navigateMs, mark = null } = {}) {
    const tab = live(tabId);
    const start = mark ?? tab.navEvents;
    const startSeq = tab.navSeq;
    const deadline = now() + timeoutMs;
    // The last main-frame request since the input was stopped by the rule (and none went out after it): that navigation
    // never loads, the page stays; nothing to wait for (HL3: a link to a listed site).
    const stopped = () => !!tab.lastBlocked?.main && tab.lastBlocked.seq > startSeq &&
      !tab.navLog.some(x => x.main && x.seq > tab.lastBlocked.seq);
    await sleep(quietMs);
    if (!tabs.has(tabId)) return { navigated: false, dialog: null, gone: true, url: tab.url };
    if (tab.dialog) return { navigated: tab.navEvents !== start, dialog: pageDialogOf(tab), url: tab.url };
    if (tab.navEvents === start || stopped()) return { navigated: false, dialog: null, stopped: stopped(), url: tab.url };
    let how = 'load';
    for (;;) {
      const w = waitLoad(tab, Math.max(0, deadline - now()));
      how = await w.promise;
      if (how !== 'load' || now() >= deadline) break;
      const m = tab.navEvents;
      await sleep(Math.min(LIMITS.settleMs, Math.max(0, deadline - now())));
      if (tab.dialog || tab.navEvents === m) break;
    }
    if (!tabs.has(tabId)) return { navigated: true, dialog: null, gone: true, url: tab.url };
    if (!tab.dialog && browser) await refreshMeta(browser, tab);
    return { navigated: true, dialog: tab.dialog ? pageDialogOf(tab) : null, loadTimedOut: how === 'timeout', url: tab.url };
  }

  /** Wait (≤ ms) for a file chooser the page opens (Page.setInterceptFileChooserDialog on): its backendNodeId, or null. */
  function waitFileChooser(tabId, ms) {
    const tab = live(tabId);
    if (tab.fileChooser) return Promise.resolve(tab.fileChooser);
    return new Promise(resolve => {
      const done = () => { clearTimeout(t); tab.chooserWaiters.delete(done); resolve(tab.fileChooser); };
      const t = setTimeout(done, ms); t.unref?.();
      tab.chooserWaiters.add(done);
    });
  }
  function clearFileChooser(tabId) { const t = tabs.get(tabId); if (t) t.fileChooser = null; }
  /** The navigation state a caller marks before an input (navEvents, the judged-request log's sequence). */
  function navMark(tabId) { const t = live(tabId); return { navEvents: t.navEvents, navSeq: t.navSeq, url: t.url }; }

  const bridge = {
    evalInPage: (source, tab, o = {}) => evalInPage(source, tab, { timeoutMs: o.deadlineMs ?? o.timeoutMs ?? LIMITS.readMs }),
    pageDialog: async target => pageDialog(target),
    chromeInfo: async tab => chromeInfo(tab),
  };
  /** The B-shaped object for one tab (blockCheck/readAlone call pageDialog() with no argument). */
  const bridgeFor = tab => ({
    evalInPage: (source, t = tab, o = {}) => bridge.evalInPage(source, t ?? tab, o),
    pageDialog: async () => pageDialog(tab),
    chromeInfo: async (t = tab) => chromeInfo(t ?? tab),
  });

  return {
    config,
    enabled: () => setting() === true,
    usable, open, navigate, close, evalInPage, pageDialog, answerDialog, chromeInfo, screenshot, idleTabs, shutdown, bridge, bridgeFor,
    cdp, input, objectFor, settle, waitFileChooser, clearFileChooser, navMark,
    maxTabs, browserIdleMs,
    owns: id => tabs.has(id),
    isHeadlessId,
    goneWhy: id => goneIds.get(id)?.why ?? null,
    tabIds: () => [...tabs.keys()],
    tabInfo: id => {
      const t = tabs.get(id);
      return t && { tabId: t.tabId, url: t.url, title: t.title, from: t.from, createdAt: t.createdAt, lastUsed: t.lastUsed,
        dialog: t.dialog ? { type: t.dialog.type } : null, navLog: t.navLog.map(x => ({ ...x })), lastBlocked: t.lastBlocked && { ...t.lastBlocked },
        mainResponse: t.mainResponse && { ...t.mainResponse }, downloads: t.downloads };
    },
    touch: (id, at = now()) => { const t = tabs.get(id); if (t) t.lastUsed = at; return !!t; },
    get seq() { return seq; },
    state: () => ({ running: !!browser, pid: browser?.pid ?? null, profileDir: browser?.dir ?? null, tabs: tabs.size,
      crashes: crashes.length, broken: brokenFlag, lastStart, version: browser?.version ?? null }),
    __feedForTests: buf => browser?.client.feed(Buffer.from(buf)),
    __sentForTests: () => ({ ...(browser?.client.sent ?? {}) }),
    __browserForTests: () => browser && { pid: browser.pid, dir: browser.dir, client: browser.client, child: browser.child },
    /** Tests only (HL4 builds the input tools): one CDP command on a tab's session. */
    __sendForTests: (id, method, params = {}) => browser.client.send(method, params, { sessionId: live(id).sessionId }),
  };
}
