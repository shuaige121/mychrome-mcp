#!/usr/bin/env node
/* HEADLESS2 HL1: the built-in headless engine (src/headless.js; docs/headless2-design.md §2, §4.2, §6, §7, §8 "HL1 验收").
 *
 * The nine acceptance items (a1…a9) and the design's fault-injection cases (f-*) run against the locally installed Google
 * Chrome in `--headless=new`, each case with its own browser, a temporary profile under this file's own temporary root and
 * local fixture pages this file serves on 127.0.0.1 (nothing leaves the machine). Pure cases (p-*) need no browser.
 * Never touches the user's Chrome: every process this file waits for or kills is found by its exact --user-data-dir under
 * this file's temporary root; bin/chromectl, osascript and the screen are not used.
 * No usable Chrome binary: the pure cases run, then this file FAILS loudly (it never passes without the browser cases).
 * Run against another checkout (the base, to show the cases fail there) by copying this file into it.
 * HEADLESS1_CASE=<name>[,…] runs those cases. */
import './isolate-settings.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { PassThrough } from 'node:stream';
import { spawn, spawnSync, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SRC = path.join(HERE, '..', 'src', 'headless.js');
const ONLY = process.env.HEADLESS1_CASE ? process.env.HEADLESS1_CASE.split(',') : null;
for (const k of ['CHROME_BRIDGE_HEADLESS', 'CHROME_BRIDGE_HEADLESS_BIN', 'CHROME_BRIDGE_HEADLESS_IDLE_MS', 'CHROME_BRIDGE_HEADLESS_MAX_TABS']) delete process.env[k];
const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'cb-hl1-'));
const sleep = ms => new Promise(r => setTimeout(r, ms));
const engines = new Set();

/* Every process under this file's temporary root, by its --user-data-dir (never by name). */
function pidsUnder(root = ROOT) {
  const out = execFileSync('ps', ['-axww', '-o', 'pid=,command='], { encoding: 'utf8', maxBuffer: 64 << 20 });
  return out.split('\n').filter(l => l.includes(`--user-data-dir=${root}/`)).map(l => Number(l.trim().split(/\s+/)[0]));
}
function pidsOf(dir) {
  const out = execFileSync('ps', ['-axww', '-o', 'pid=,command='], { encoding: 'utf8', maxBuffer: 64 << 20 });
  return out.split('\n').filter(l => { const i = l.indexOf(`--user-data-dir=${dir}`); return i >= 0 && [undefined, ' '].includes(l[i + `--user-data-dir=${dir}`.length]); })
    .map(l => Number(l.trim().split(/\s+/)[0]));
}
async function until(fn, ms, step = 50) {
  const end = Date.now() + ms;
  for (;;) { const v = await fn(); if (v) return v; if (Date.now() > end) return v; await sleep(step); }
}
function cleanupAll() {
  for (const pid of pidsUnder()) { try { process.kill(pid, 'SIGKILL'); } catch {} }
  try { fs.rmSync(ROOT, { recursive: true, force: true }); } catch {}
}
process.on('exit', cleanupAll);

let H = null, B = null, S = null, loadError = null;
try { H = await import(SRC); B = await import('../src/bridge.js'); S = await import('../src/settings.js'); }
catch (e) { loadError = e; }

/* ---- fixture server */
const hits = [];
const server = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x');
  hits.push(u.pathname);
  const port = server.address().port;
  const html = (body, status = 200, head = {}) => { res.writeHead(status, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', ...head }); res.end(body); };
  switch (u.pathname) {
    case '/page': return html(`<!doctype html><title>HL1 Fixture</title><h1>Fixture heading</h1>
      <a id="f" href="http://localhost:${port}/forbidden">forbidden link</a> <a id="ok" href="/page2">fine link</a>
      <button id="b">Press</button> <input id="i" aria-label="Name">
      <script>setInterval(function(){ document.documentElement.dataset.mainSees = typeof window.__chromeBridge; }, 20);</script>`);
    case '/page2': return html('<!doctype html><title>Page Two</title><p>two</p>');
    case '/jsredir': return html('<!doctype html><title>about to move</title><script>addEventListener("load", function(){ setTimeout(function(){ location.href = "/page2"; }, 150); });</script>');
    case '/403': return html('<!doctype html><title>Forbidden</title><h1>Access denied</h1>', 403);
    case '/r1': res.writeHead(302, { location: '/r2' }); return res.end();
    case '/r2': res.writeHead(302, { location: '/r3' }); return res.end();
    case '/r3': return html('<!doctype html><title>Redirected</title><p>end</p>');
    case '/rlocal': res.writeHead(302, { location: `http://localhost:${port}/x` }); return res.end();
    case '/confirm': return html(`<!doctype html><title>confirm-wait</title><p>c</p>
      <script>setTimeout(function(){ document.title = 'confirm-' + confirm('Proceed?'); }, 300);</script>`);
    case '/dl': res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-disposition': `attachment; filename="${u.searchParams.get('n')}"` });
      return res.end('HL1-DOWNLOAD-PAYLOAD');
    case '/dlpage': return html(`<!doctype html><title>dl</title><a id="d" href="/dl?n=${u.searchParams.get('n')}">get</a>`);
    case '/geo': return html(`<!doctype html><title>geo-wait</title><script>navigator.geolocation.getCurrentPosition(
      function(){ document.title = 'geo-granted'; }, function(e){ document.title = 'geo-denied-' + e.code; });</script>`);
    case '/notif': return html('<!doctype html><title>notif-wait</title><script>Notification.requestPermission().then(function(p){ document.title = "notif-" + p; });</script>');
    case '/popup': return html('<!doctype html><title>Opener</title><a id="p" target="_blank" href="/page2">new window</a>');
    default: return html('<!doctype html><title>other</title>', 404);
  }
});
await new Promise(r => server.listen(0, '127.0.0.1', r));
const BASE = `http://127.0.0.1:${server.address().port}`;

/** A fresh engine with its own profile root; private-address rule off unless a case turns it on (the fixtures are on 127.0.0.1). */
function engine(o = {}) {
  const root = fs.mkdtempSync(path.join(ROOT, 'p-'));
  const events = [];
  const e = H.createHeadless({ profileRoot: root, privateHost: () => false, onEvent: ev => events.push(ev), setting: () => true, ...o,
    env: { ...process.env, ...(o.env ?? {}) } });
  e.events = events; e.root = root;
  engines.add(e);
  return e;
}
const js = body => `JSON.stringify((function(){ ${body} })())`;
const evalv = (e, tab, body, o) => e.evalInPage(js(body), tab, o);
const readScript = async () => B.pageScript('read', { READ: {} });
const walk = dir => { const out = []; const go = d => { for (const n of fs.readdirSync(d, { withFileTypes: true })) { const f = path.join(d, n.name); if (n.isDirectory()) go(f); else if (n.isFile()) out.push(f); } }; try { go(dir); } catch {} return out; };
/** A trusted click (CDP mouse events, as HL4 will send them) at the centre of `selector`. */
async function trustedClick(e, tab, selector) {
  const r = await evalv(e, tab, `var b = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return { ok: true, x: b.x + b.width / 2, y: b.y + b.height / 2 };`);
  for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased'])
    await e.__sendForTests(tab, 'Input.dispatchMouseEvent', { type, x: r.x, y: r.y, button: type === 'mouseMoved' ? 'none' : 'left', clickCount: type === 'mouseMoved' ? 0 : 1 });
}
const MEASURE = [];

const cases = [];
const c = (name, area, label, fn, { browser = true } = {}) => cases.push({ name, area, label, fn, browser });

/* ================================================================ pure */

c('p-binary', 'engine', 'binary: override missing / directory / not executable / relative / foreign owner is unavailable; defaults in order', async () => {
  const dir = fs.mkdtempSync(path.join(ROOT, 'bin-'));
  const exe = path.join(dir, 'chrome'); fs.writeFileSync(exe, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  const plain = path.join(dir, 'plain'); fs.writeFileSync(plain, 'x', { mode: 0o644 });
  const env = v => ({ CHROME_BRIDGE_HEADLESS_BIN: v });
  assert.deepEqual(H.findBinary({ env: env(path.join(dir, 'nope')) }), { ok: false, why: 'not_found', source: 'env' });
  assert.equal(H.findBinary({ env: env(dir) }).why, 'not_file');
  assert.equal(H.findBinary({ env: env(plain) }).why, 'not_executable');
  assert.equal(H.findBinary({ env: env('chrome') }).why, 'not_absolute');
  assert.equal(H.binaryProblem('/bin/sh'), null, 'root-owned is fine');
  assert.deepEqual(H.findBinary({ env: env(exe) }), { ok: true, bin: exe, source: 'env' });
  assert.equal(H.findBinary({ env: env(path.join(dir, 'nope')), candidates: [exe] }).ok, false, 'a bad override is never replaced by a default');
  assert.deepEqual(H.findBinary({ env: {}, candidates: [path.join(dir, 'nope'), exe] }), { ok: true, bin: exe, source: 'default' });
  assert.deepEqual(H.findBinary({ env: {}, candidates: [plain, dir] }), { ok: false, why: 'not_found', source: 'default' });
  assert.deepEqual(H.defaultBinaries('/U').slice(0, 2), ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/U/Applications/Google Chrome.app/Contents/MacOS/Google Chrome']);
  let spawned = 0;
  const e = engine({ env: env(path.join(dir, 'nope')), spawnImpl: (...a) => { spawned++; return spawn(...a); } });
  assert.equal(e.usable(), 'unavailable');
  await assert.rejects(e.open(`${BASE}/page`), err => err.code === 'headless_unavailable' && err.escalation === 'unavailable');
  assert.equal(spawned, 0, 'nothing started');
  // A binary owned by someone else (simulated: stat says uid 12345) is refused.
  const realStat = fs.statSync;
  fs.statSync = (p, ...r) => { const st = realStat(p, ...r); return p === exe ? Object.assign(Object.create(Object.getPrototypeOf(st)), st, { uid: 12345 }) : st; };
  try { assert.equal(H.binaryProblem(exe), 'bad_owner'); } finally { fs.statSync = realStat; }
}, { browser: false });

c('p-args', 'engine', 'launch arguments: pipe, own profile, headless=new, no port, no automation hiding, no UA change', async () => {
  const a = H.launchArgs('/tmp/x');
  for (const f of ['--headless=new', '--user-data-dir=/tmp/x', '--remote-debugging-pipe', '--no-first-run', '--no-default-browser-check',
    '--disable-sync', '--disable-extensions', '--mute-audio', '--password-store=basic', '--use-mock-keychain', '--window-size=1280,900',
    '--renderer-process-limit=4', '--deny-permission-prompts']) assert.ok(a.includes(f), f);
  assert.equal(a.at(-1), 'about:blank');
  for (const bad of ['--remote-debugging-port', 'AutomationControlled', '--user-agent', '--disable-background-networking', '--disable-component-update', '--no-sandbox'])
    assert.ok(!a.some(x => x.includes(bad)), bad);
  assert.equal(H.defaultProfileRoot('/U'), '/U/Library/Caches/chrome-bridge-mcp/headless');
}, { browser: false });

c('p-private', 'engine', 'private addresses: loopback, RFC 1918, link-local, CGNAT, .local/.localhost, IPv6 local and mapped', async () => {
  const yes = ['localhost', 'LOCALHOST', 'a.localhost', 'printer.local', 'nas.local.', '127.0.0.1', '127.9.9.9', '10.1.2.3', '172.16.0.1', '172.31.255.255',
    '192.168.1.1', '169.254.1.1', '100.64.0.1', '100.127.255.255', '0.0.0.0', '[::1]', '::1', '[::]', '[fc00::1]', '[fd12::1]', '[fe80::1]', '[febf::1]',
    '[::ffff:127.0.0.1]', '[::ffff:7f00:1]', '[::ffff:c0a8:101]', ''];
  const no = ['example.com', 'localhost.example.com', 'local.example.com', '8.8.8.8', '172.15.0.1', '172.32.0.1', '192.169.1.1', '100.63.0.1',
    '100.128.0.1', '169.253.1.1', '11.0.0.1', '[2001:db8::1]', '[fec0::1]', '[::ffff:808:808]'];
  for (const h of yes) assert.equal(H.isPrivateHost(h), true, h);
  for (const h of no) assert.equal(H.isPrivateHost(h), false, h);
  assert.equal(H.isPrivateHost(new URL('http://0x7f.1/').hostname), true, 'URL-canonical forms');
}, { browser: false });

c('p-verdict', 'engine', 'navigation rule: scheme, private unless the caller gave it, policy on the main frame only, a throwing policy aborts', async () => {
  const v = (url, o = {}, x = {}) => H.navVerdict({ url, isMain: true, ...o }, x);
  assert.deepEqual(v('file:///etc/hosts'), { allow: false, why: 'scheme' });
  assert.deepEqual(v('chrome://settings'), { allow: false, why: 'scheme' });
  assert.deepEqual(v('data:text/html,x'), { allow: false, why: 'scheme' });
  assert.deepEqual(v('not a url'), { allow: false, why: 'scheme' });
  assert.deepEqual(v('file:///etc/hosts', { isMain: false }), { allow: false, why: 'scheme' });
  assert.deepEqual(v('https://example.com/'), { allow: true });
  assert.deepEqual(v('http://192.168.1.1/'), { allow: false, why: 'private' });
  assert.deepEqual(v('http://192.168.1.1/', { agentGiven: true }), { allow: true });
  assert.deepEqual(v('http://192.168.1.1/', { isMain: false, agentGiven: true }), { allow: false, why: 'private' });
  const policy = ({ host }) => host === 'blocked.test' ? { allow: false, tier: 'takeover' } : 'allow';
  assert.deepEqual(v('https://blocked.test/a', {}, { policy }), { allow: false, why: 'policy', target: { allow: false, tier: 'takeover' } });
  assert.deepEqual(v('https://fine.test/a', {}, { policy }), { allow: true });
  assert.deepEqual(v('https://blocked.test/a', { isMain: false }, { policy }), { allow: true }, 'subframes: scheme and private only');
  assert.deepEqual(v('https://x.test/', {}, { policy: () => { throw new Error('x'); } }), { allow: false, why: 'policy' });
  assert.deepEqual(v('https://x.test/', {}, { policy: () => undefined }), { allow: false, why: 'policy', target: null });
  assert.deepEqual(v('http://10.0.0.1/', {}, { privateHost: () => false }), { allow: true }, 'the classifier is the injected one');
}, { browser: false });

c('p-ids', 'engine', 'tab ids: 2_000_000_000 + seq below 2^31-1, random start, carried seq kept, wrap', async () => {
  const e1 = engine(), e2 = engine();
  for (const e of [e1, e2]) { assert.ok(e.seq >= 1 && e.seq < 1e8 + 1); }
  assert.notEqual(e1.seq, e2.seq, 'two random starts (1 in 1e8 to collide)');
  const e3 = engine({ seq: 417 });
  assert.equal(e3.seq, 417);
  assert.equal(e3.isHeadlessId(2_000_000_417), true);
  assert.equal(e3.isHeadlessId(2_000_000_000), false);
  assert.equal(e3.isHeadlessId(1234), false);
  assert.equal(e3.isHeadlessId(2_000_000_000 + H.HEADLESS_SEQ_LIMIT), false);
  assert.ok(2_000_000_000 + H.HEADLESS_SEQ_LIMIT - 1 <= 2 ** 31 - 1);
  assert.ok(engine({ seq: H.HEADLESS_SEQ_LIMIT }).seq < 1e8 + 1, 'an out-of-range carry is not taken');
  assert.equal(e3.owns(2_000_000_417), false, 'owned means in this process table, not in the range');
  await assert.rejects(e3.evalInPage('1', 2_000_000_417), err => err.code === 'tab_gone' && err.inputDelivery === 'not_sent');
  assert.equal(H.tabIdleMs(0), 60 * 60_000);
  assert.equal(H.tabIdleMs(10), 10 * 60_000);
  assert.equal(H.LIMITS.maxTabs, 8);
  assert.equal(H.LIMITS.browserIdleMs, 5 * 60_000);
}, { browser: false });

function pipePair() {
  const toBrowser = new PassThrough(), fromBrowser = new PassThrough();
  const written = [];
  toBrowser.on('data', d => written.push(...String(d).split('\0').filter(Boolean).map(s => JSON.parse(s))));
  return { toBrowser, fromBrowser, written };
}
c('p-pipe', 'engine', 'pipe client: NUL framing across chunks, events, CDP errors, timeout fails once and is not re-sent, a late answer is dropped', async () => {
  const { toBrowser, fromBrowser, written } = pipePair();
  const events = [];
  let brokenWhy = null;
  const cl = H.createPipeClient({ writable: toBrowser, readable: fromBrowser, onEvent: (m, p, s) => events.push([m, p, s]), onBroken: w => { brokenWhy = w; } });
  const p1 = cl.send('A.one', { x: 1 }, { sessionId: 'S1' });
  await sleep(5);
  assert.deepEqual(written[0], { id: 1, method: 'A.one', params: { x: 1 }, sessionId: 'S1' });
  const answer = JSON.stringify({ id: 1, result: { v: 'é你' } }) + '\0' + JSON.stringify({ method: 'E.ev', params: { k: 2 }, sessionId: 'S1' }) + '\0';
  const buf = Buffer.from(answer);
  for (let i = 0; i < buf.length; i += 7) fromBrowser.write(buf.subarray(i, i + 7));   // split mid-character and mid-message
  assert.deepEqual(await p1, { v: 'é你' });
  await sleep(5);
  assert.deepEqual(events, [['E.ev', { k: 2 }, 'S1']]);
  const p2 = cl.send('A.two');
  fromBrowser.write(JSON.stringify({ id: 2, error: { code: -32000, message: 'Cannot find context with specified id' } }) + '\0');
  await assert.rejects(p2, e => e.code === 'cdp_error' && e.cdpMessage === 'Cannot find context with specified id' && e.method === 'A.two');
  const p3 = cl.send('A.slow', {}, { timeoutMs: 60 });
  await assert.rejects(p3, e => e.code === 'headless_timeout' && e.method === 'A.slow');
  await sleep(100);
  assert.equal(written.filter(m => m.method === 'A.slow').length, 1, 'never re-sent');
  assert.equal(cl.sent['A.slow'], 1);
  fromBrowser.write(JSON.stringify({ id: 3, result: {} }) + '\0');   // late: dropped, not a protocol error
  await sleep(5);
  assert.equal(cl.broken, null);
  assert.equal(cl.pendingCount, 0);
  assert.equal(brokenWhy, null);
}, { browser: false });

c('p-garbage', 'engine', 'pipe client: a message that is not JSON voids the connection, fails pending requests, sends nothing more', async () => {
  const { toBrowser, fromBrowser, written } = pipePair();
  let brokenWhy = null;
  const cl = H.createPipeClient({ writable: toBrowser, readable: fromBrowser, onBroken: w => { brokenWhy = w; } });
  const pending = cl.send('A.wait');
  fromBrowser.write('this is not json\0');
  await assert.rejects(pending, e => e.code === 'headless_crashed');
  assert.equal(brokenWhy, 'protocol');
  assert.equal(cl.broken, 'protocol');
  const before = written.length;
  await assert.rejects(cl.send('A.after'), e => e.code === 'headless_crashed');
  await sleep(5);
  assert.equal(written.length, before, 'nothing written after the void');
  fromBrowser.write(JSON.stringify({ id: 1, result: {} }) + '\0');   // ignored after the void
  const { toBrowser: t2, fromBrowser: f2 } = pipePair();
  let why2 = null;
  H.createPipeClient({ writable: t2, readable: f2, onBroken: w => { why2 = w; } });
  f2.write('{"no":"id or method"}\0');
  await sleep(5);
  assert.equal(why2, 'protocol', 'an object that is neither an answer nor an event voids it too');
}, { browser: false });

c('p-stale', 'engine', 'profile cleanup: a dead worker\'s profile is deleted; a link with a matching name, a live pid, other names and files are kept', async () => {
  const root = fs.mkdtempSync(path.join(ROOT, 'stale-'));
  const elsewhere = fs.mkdtempSync(path.join(ROOT, 'elsewhere-'));
  fs.writeFileSync(path.join(elsewhere, 'precious'), 'keep');
  const sleeper = spawn('sleep', ['30'], { stdio: 'ignore' });
  try {
    const uuid = () => crypto.randomUUID();
    const dead = `99999999-${uuid()}`, live = `${sleeper.pid}-${uuid()}`, link = `99999998-${uuid()}`, odd = `notapid-${uuid()}`, file = `99999997-${uuid()}`;
    const short = '99999996-notauuid';
    fs.mkdirSync(path.join(root, short));
    fs.mkdirSync(path.join(root, dead)); fs.writeFileSync(path.join(root, dead, 'Cookies'), 'x');
    fs.mkdirSync(path.join(root, live));
    fs.symlinkSync(elsewhere, path.join(root, link));
    fs.mkdirSync(path.join(root, odd));
    fs.writeFileSync(path.join(root, file), 'x');
    const r = H.cleanStaleProfiles(root, { alive: pid => pid === sleeper.pid });
    assert.deepEqual(r.removed, [dead]);
    assert.ok(!fs.existsSync(path.join(root, dead)));
    for (const n of [live, link, odd, file, short]) assert.ok(fs.existsSync(path.join(root, n)) || fs.lstatSync(path.join(root, n)), n);
    assert.equal(fs.readFileSync(path.join(elsewhere, 'precious'), 'utf8'), 'keep', 'the link target untouched');
    assert.ok(fs.lstatSync(path.join(root, link)).isSymbolicLink());
    // The real liveness check: the sleeping process is alive, a reaped one is not.
    assert.equal(H.pidAlive(sleeper.pid), true);
    assert.equal(H.pidAlive(1), true, 'EPERM (launchd) is alive');
    // processesWithProfile matches the exact --user-data-dir, not a longer path that starts with it.
    const probe = path.join(root, 'probe');
    const holder = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 30000)', '--', `--user-data-dir=${probe}2`, 'x'], { stdio: 'ignore' });
    try {
      assert.ok(await until(() => H.processesWithProfile(`${probe}2`).includes(holder.pid), 3000), 'found by its own path');
      assert.deepEqual(H.processesWithProfile(probe), [], 'not by a prefix');
    } finally { holder.kill('SIGKILL'); }
    assert.equal(H.cleanStaleProfiles(root).removed.length, 0, 'default check keeps the live pid');
    // makeProfileDir: <pid>-<uuid>, 0700; a root that is a link is refused.
    const made = H.makeProfileDir(path.join(root, 'fresh'));
    assert.match(path.basename(made), new RegExp(`^${process.pid}-[0-9a-f-]{36}$`));
    assert.equal(fs.statSync(made).mode & 0o777, 0o700);
    assert.equal(fs.statSync(path.join(root, 'fresh')).mode & 0o777, 0o700);
    fs.symlinkSync(elsewhere, path.join(root, 'linkroot'));
    assert.throws(() => H.makeProfileDir(path.join(root, 'linkroot')), e => e.code === 'headless_profile_unsafe');
  } finally { sleeper.kill('SIGKILL'); }
}, { browser: false });

c('p-setting', 'engine', 'setting headless: default off; file true/false; CHROME_BRIDGE_HEADLESS 1/0 wins; bad values ignored', async () => {
  const file = process.env.CHROME_BRIDGE_SETTINGS;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  let tick = 0;
  const put = o => { fs.writeFileSync(file, JSON.stringify(o)); const t = new Date(Date.now() + (++tick) * 1000); fs.utimesSync(file, t, t); };
  const env = { ...process.env };
  delete env.CHROME_BRIDGE_HEADLESS;
  put({});
  assert.deepEqual(S.setting('headless', env), { value: false, source: 'default' });
  const e = H.createHeadless({ profileRoot: path.join(ROOT, 'never'), env });
  assert.equal(e.enabled(), false, 'off in the open-source build');
  put({ headless: true });
  assert.deepEqual(S.setting('headless', env), { value: true, source: 'file' });
  assert.equal(e.enabled(), true);
  put({ headless: 1 });
  assert.deepEqual(S.setting('headless', env), { value: false, source: 'default' }, '1 in the file is not true');
  put({ headless: true });
  assert.deepEqual(S.setting('headless', { ...env, CHROME_BRIDGE_HEADLESS: '0' }), { value: false, source: 'env' });
  assert.deepEqual(S.setting('headless', { ...env, CHROME_BRIDGE_HEADLESS: 'yes' }), { value: true, source: 'file' });
  put({});
  assert.deepEqual(S.setting('headless', { ...env, CHROME_BRIDGE_HEADLESS: '1' }), { value: true, source: 'env' });
  assert.deepEqual(S.envLocked({ ...env, CHROME_BRIDGE_HEADLESS: '1' }).headless, true);
  assert.throws(() => S.writeSettings({ headless: 'on' }), /bad value/);
  S.writeSettings({ headless: true });
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).headless, true);
  put({});
}, { browser: false });

/* ================================================================ browser */

c('a1-read', 'accept', 'read.js runs in the isolated world: the title and marker count; the page\'s own world does not see __chromeBridge', async () => {
  const e = engine();
  const o = await e.open(`${BASE}/page`);
  MEASURE.push(`first open (browser start ${o.browserStartMs} ms)`);
  assert.equal(o.ok, true); assert.equal(o.title, 'HL1 Fixture'); assert.equal(o.status, 200);
  assert.ok(e.owns(o.tabId) && o.tabId > 2_000_000_000);
  const r = await e.evalInPage(await readScript(), o.tabId);
  assert.equal(r.ok, true);
  assert.equal(r.title, 'HL1 Fixture');
  assert.equal(r.count, 4, 'two links, a button and a field');
  assert.equal(r.mode, 'screen');
  assert.equal(r.visibility, 'visible');
  assert.match(r.text, /Fixture heading|forbidden link/);
  assert.deepEqual(r.target, { tabId: o.tabId, windowId: null, url: `${BASE}/page`, title: 'HL1 Fixture', tabActive: true, windowIndex: null, minimized: false });
  assert.equal(r.bounds, null);
  const iso = await evalv(e, o.tabId, `return { ok: true, here: typeof window.__chromeBridge, marks: window.__chromeBridge && Object.keys(window.__chromeBridge.markers || window.__chromeBridge).length };`);
  assert.equal(iso.here, 'object', 'the world keeps state between calls');
  await sleep(100);
  const main = await evalv(e, o.tabId, `return { ok: true, main: document.documentElement.dataset.mainSees };`);
  assert.equal(main.main, 'undefined', 'the page\'s own script sees no __chromeBridge');
  // The same rules as bridge.js: ok:false → BridgeError(error), not JSON → bad_page_result, exception → bad_page_result.
  await assert.rejects(e.evalInPage(js(`return { ok: false, error: 'no_such_marker', message: 'm' };`), o.tabId), err => err instanceof B.BridgeError && err.code === 'no_such_marker' && err.message === 'm');
  await assert.rejects(e.evalInPage('"not json"', o.tabId), err => err.code === 'bad_page_result');
  await assert.rejects(e.evalInPage('42', o.tabId), err => err.code === 'bad_page_result');
  await assert.rejects(e.evalInPage('JSON.stringify(null)', o.tabId), err => err.code === 'bad_page_result');
  await assert.rejects(e.evalInPage('(function(){ throw new Error("x"); })()', o.tabId), err => err.code === 'bad_page_result');
  // A navigation resets the world: a new document gets a fresh one.
  const n = await e.navigate(o.tabId, `${BASE}/page2`);
  assert.equal(n.title, 'Page Two');
  const after = await evalv(e, o.tabId, `return { ok: true, here: typeof window.__chromeBridge, href: location.href };`);
  assert.equal(after.here, 'undefined'); assert.equal(after.href, `${BASE}/page2`);
  // block.js as it is, on a 403 page: forbidden; the main document's status is known from the protocol.
  const f = await e.open(`${BASE}/403`);
  assert.equal(f.status, 403);
  assert.equal(e.tabInfo(f.tabId).mainResponse.status, 403);
  const blk = await e.evalInPage(await B.pageScript('block'), f.tabId);
  assert.equal(blk.blocked?.kind, 'forbidden');
  // Shapes HL2 uses: the bridge object and the per-tab one.
  assert.equal((await e.bridgeFor(o.tabId).pageDialog()).open, false);
  assert.equal((await e.bridgeFor(o.tabId).chromeInfo()).tabId, o.tabId);
  assert.equal((await e.bridge.evalInPage(js('return {ok:true, v: 7};'), o.tabId, { deadlineMs: 2000 })).v, 7);
  const ua = await evalv(e, o.tabId, 'return { ok: true, ua: navigator.userAgent, wd: navigator.webdriver };');
  assert.match(ua.ua, /HeadlessChrome\//, 'default UA kept'); assert.equal(ua.wd, true, 'navigator.webdriver kept');
  const shot = await e.screenshot(o.tabId);
  assert.equal(shot.png.subarray(1, 4).toString(), 'PNG'); assert.equal(shot.cssW, 1280); assert.ok(shot.cssH > 700);
});

c('a2-nolisten', 'accept', 'no TCP listening socket in any process of the browser (positive control: this process\'s fixture server)', async () => {
  const e = engine();
  const o = await e.open(`${BASE}/page`);
  await e.open(`${BASE}/page2`);
  const pids = pidsOf(e.state().profileDir);
  assert.ok(pids.length >= 3, `browser and helpers found (${pids.length})`);
  const l = spawnSync('lsof', ['-a', '-p', pids.join(','), '-iTCP', '-sTCP:LISTEN', '-n', '-P'], { encoding: 'utf8' });
  assert.equal(l.stdout.trim(), '', `listening: ${l.stdout}`);
  const control = spawnSync('lsof', ['-a', '-p', String(process.pid), '-iTCP', '-sTCP:LISTEN', '-n', '-P'], { encoding: 'utf8' });
  assert.match(control.stdout, new RegExp(`:${server.address().port} \\(LISTEN\\)`), 'the same lsof sees a listener');
  const any = spawnSync('lsof', ['-a', '-p', pids.join(','), '-iTCP', '-n', '-P'], { encoding: 'utf8' });
  assert.ok(!/LISTEN/.test(any.stdout));
  assert.ok(!fs.existsSync(path.join(e.state().profileDir, 'DevToolsActivePort')), 'no DevToolsActivePort file');
  assert.ok(o.tabId);
});

c('a3-shutdown', 'accept', 'shutdown(): within 5 s no process with the profile path, profile deleted; tabs gone', async () => {
  const e = engine();
  const o = await e.open(`${BASE}/page`);
  const dir = e.state().profileDir;
  assert.ok(pidsOf(dir).length > 0);
  assert.equal(fs.statSync(dir).mode & 0o777, 0o700);
  const t0 = Date.now();
  const s = await e.shutdown();
  const left = await until(() => pidsOf(dir).length === 0, 5000);
  MEASURE.push(`shutdown ${s.how} ${s.ms} ms; processes gone after ${Date.now() - t0} ms`);
  assert.ok(left, `processes left: ${pidsOf(dir)}`);
  assert.ok(Date.now() - t0 <= 5000);
  assert.equal(fs.existsSync(dir), false, 'profile deleted');
  assert.equal(s.how, 'close', 'Browser.close was enough');
  assert.equal(e.state().running, false);
  assert.equal(e.owns(o.tabId), false);
  await assert.rejects(e.evalInPage('1', o.tabId), err => err.code === 'tab_gone' && err.goneWhy === 'shutdown');
  assert.equal(e.state().crashes, 0, 'a planned close is not a crash');
  assert.ok(e.events.some(ev => ev.type === 'browser_stop'));
});

c('a4-parentkill', 'accept', 'a child Node that started the browser is SIGKILLed: the browser and helpers leave within 5 s; the dead worker\'s profile is cleaned next start', async () => {
  const root = fs.mkdtempSync(path.join(ROOT, 'kid-'));
  const code = `const H = await import(${JSON.stringify(SRC)});
    const e = H.createHeadless({ profileRoot: ${JSON.stringify(root)}, privateHost: () => false });
    const o = await e.open(${JSON.stringify(`${BASE}/page`)});
    console.log(JSON.stringify({ pid: e.state().pid, dir: e.state().profileDir, tab: o.tabId }));
    setInterval(() => {}, 1000);`;
  const kid = spawn(process.execPath, ['--input-type=module', '-e', code], { stdio: ['ignore', 'pipe', 'inherit'] });
  let line = '';
  kid.stdout.on('data', d => { line += d; });
  const got = await until(() => { const m = /^\{.*\}$/m.exec(line); return m && JSON.parse(m[0]); }, 20000);
  assert.ok(got, 'child reported its browser');
  assert.ok(pidsOf(got.dir).length >= 2);
  const t0 = Date.now();
  kid.kill('SIGKILL');
  const ok = await until(() => pidsOf(got.dir).length === 0, 5000);
  MEASURE.push(`parent SIGKILL → browser gone in ${Date.now() - t0} ms`);
  assert.ok(ok, `still running: ${pidsOf(got.dir)}`);
  assert.ok(fs.existsSync(got.dir), 'the dead worker could not delete its profile');
  const e = engine({ profileRoot: root });
  await e.open(`${BASE}/page2`);
  assert.equal(fs.existsSync(got.dir), false, 'removed at the next start (pid gone)');
  assert.ok(fs.existsSync(e.state().profileDir), 'own profile kept');
});

c('a5-nav', 'accept', 'navigation rule in the browser: file:// and a forbidden host aborted, the page stays; every redirect hop seen; a redirect to a private address aborted', async () => {
  const e = engine({ navPolicy: ({ host }) => host === 'localhost' ? { allow: false, tier: 'takeover' } : 'allow' });
  const o = await e.open(`${BASE}/page`);
  const f = await e.navigate(o.tabId, 'file:///etc/hosts');
  assert.equal(f.ok, false); assert.match(f.errorText, /ERR_ABORTED/);
  assert.equal(f.blocked?.why, 'scheme');
  let here = await evalv(e, o.tabId, 'return { ok: true, href: location.href, t: document.title };');
  assert.equal(here.href, `${BASE}/page`); assert.equal(here.t, 'HL1 Fixture');
  hits.length = 0;
  await evalv(e, o.tabId, `document.getElementById('f').click(); return { ok: true };`);
  await sleep(800);
  here = await evalv(e, o.tabId, 'return { ok: true, href: location.href };');
  assert.equal(here.href, `${BASE}/page`, 'still on the page after the click');
  assert.ok(!hits.includes('/forbidden'), 'the forbidden request never reached the server');
  const last = e.tabInfo(o.tabId).lastBlocked;
  assert.equal(last.why, 'policy'); assert.deepEqual(last.target, { allow: false, tier: 'takeover' }); assert.equal(last.main, true);
  assert.ok(e.events.some(ev => ev.type === 'nav_blocked' && ev.why === 'policy' && ev.tabId === o.tabId));
  // A link the rule allows still navigates (the interception continues requests).
  await evalv(e, o.tabId, `document.getElementById('ok').click(); return { ok: true };`);
  assert.ok(await until(async () => (await evalv(e, o.tabId, 'return { ok: true, t: document.title };').catch(() => ({}))).t === 'Page Two', 5000));
  // Redirect chain: each hop paused and judged.
  const r = await e.navigate(o.tabId, `${BASE}/r1`);
  assert.equal(r.ok, true); assert.equal(r.url, `${BASE}/r3`); assert.equal(r.title, 'Redirected');
  const hops = e.tabInfo(o.tabId).navLog.filter(x => /\/r[123]$/.test(x.url));
  assert.deepEqual(hops.map(x => [new URL(x.url).pathname, x.redirect, x.verdict]), [['/r1', false, 'allow'], ['/r2', true, 'allow'], ['/r3', true, 'allow']]);
  const moved = await e.navigate(o.tabId, `${BASE}/jsredir`);
  assert.equal(moved.title, 'Page Two', 'a navigation right after load is waited for (500 ms settle)');
  // The real private-address rule: the caller's own 127.0.0.1 URL loads, its redirect to localhost does not.
  e.config.privateHost = H.isPrivateHost;
  e.config.navPolicy = null;
  hits.length = 0;
  const p = await e.navigate(o.tabId, `${BASE}/rlocal`);
  assert.equal(p.ok, false); assert.equal(p.blocked?.why, 'private'); assert.equal(p.blocked?.redirect, true);
  assert.ok(hits.includes('/rlocal') && !hits.includes('/x'));
  here = await evalv(e, o.tabId, 'return { ok: true, href: location.href };');
  assert.equal(here.href, `${BASE}/page2`, 'the page stays where it was');
  const open2 = await e.open('file:///etc/hosts');
  assert.equal(open2.ok, false); assert.equal(open2.blocked?.why, 'scheme');
  const blank = await evalv(e, open2.tabId, 'return { ok: true, href: location.href, body: document.body ? document.body.innerText : "" };');
  assert.equal(blank.href, 'about:blank'); assert.ok(!/localhost/.test(blank.body), 'nothing of /etc/hosts');
});

c('a6-dialog', 'accept', 'confirm(): reads answer page_dialog within 100 ms (not 8 s); answer OK → the page gets true; an eval that opens one returns at once', async () => {
  const e = engine();
  const o = await e.open(`${BASE}/confirm`);
  const d = o.dialog ?? await until(() => { const x = e.pageDialog(o.tabId); return x.open && x; }, 5000);
  assert.ok(d && d.open, 'the dialog is seen');
  assert.deepEqual({ type: d.type, buttons: d.buttons, texts: d.texts, kind: d.kind, blocker: d.blocker }, { type: 'confirm', buttons: ['OK', 'Cancel'], texts: ['Proceed?'], kind: 'page_js_dialog', blocker: 'page_js_dialog' });
  const read = await readScript();
  let t0 = Date.now();
  await assert.rejects(e.evalInPage(read, o.tabId), err => err.code === 'page_dialog' && err.inputDelivery === 'not_sent' && err.blocker === 'page_js_dialog' && err.dialog?.type === 'confirm');
  const took = Date.now() - t0;
  MEASURE.push(`read with a dialog open: page_dialog in ${took} ms`);
  assert.ok(took < 100, `${took} ms`);
  t0 = Date.now();
  await assert.rejects(e.screenshot(o.tabId), err => err.code === 'page_dialog');
  await assert.rejects(e.navigate(o.tabId, `${BASE}/page`), err => err.code === 'page_dialog');
  assert.ok(Date.now() - t0 < 100);
  await assert.rejects(e.answerDialog(o.tabId, { button: 'Maybe' }), err => err.code === 'dialog_button_unknown');
  assert.deepEqual(await e.answerDialog(o.tabId, { button: 'OK' }), { type: 'confirm', button: 'OK', accepted: true });
  assert.equal(e.pageDialog(o.tabId).open, false);
  assert.ok(await until(async () => (await evalv(e, o.tabId, 'return { ok: true, t: document.title };')).t === 'confirm-true', 3000), 'the page got true');
  await assert.rejects(e.answerDialog(o.tabId, { button: 'OK' }), err => err.code === 'no_dialog');
  // An eval that itself opens a dialog: returns page_dialog as soon as the dialog opens, not after the 8 s deadline.
  t0 = Date.now();
  await assert.rejects(evalv(e, o.tabId, `document.title = 'p-' + prompt('Name?', 'x'); return { ok: true };`), err => err.code === 'page_dialog' && err.dialog?.type === 'prompt');
  assert.ok(Date.now() - t0 < 1000, `${Date.now() - t0} ms`);
  assert.equal(e.pageDialog(o.tabId).defaultPrompt, 'x');
  await e.answerDialog(o.tabId, { button: 'OK', text: 'Ann' });
  assert.ok(await until(async () => (await evalv(e, o.tabId, 'return { ok: true, t: document.title };')).t === 'p-Ann', 3000));
  await evalv(e, o.tabId, `setTimeout(function(){ document.title = 'c-' + confirm('again'); }, 0); return { ok: true };`);
  await until(() => e.pageDialog(o.tabId).open, 3000);
  await e.answerDialog(o.tabId, { button: 'Cancel' });
  assert.ok(await until(async () => (await evalv(e, o.tabId, 'return { ok: true, t: document.title };')).t === 'c-false', 3000), 'Cancel → false');
  assert.ok(e.events.some(ev => ev.type === 'dialog' && ev.dialogType === 'confirm'));
});

c('a7-deny', 'accept', 'a download is refused (no file in the profile or ~/Downloads); geolocation is denied within 2 s', async () => {
  const e = engine();
  const name = `hl1-${process.pid}-${Date.now()}.bin`;
  const o = await e.open(`${BASE}/dlpage?n=${name}`);
  const d = await e.navigate(o.tabId, `${BASE}/dl?n=${name}`);
  assert.equal(d.ok, false); assert.match(d.errorText, /ERR_ABORTED/);
  hits.length = 0;
  await evalv(e, o.tabId, `document.getElementById('d').click(); return { ok: true };`);
  await until(() => hits.includes('/dl'), 3000);
  await sleep(800);
  const dir = e.state().profileDir;
  // The response body does sit in Chrome's HTTP cache (Default/Cache/, deleted with the profile); no download was written.
  const files = walk(dir);
  assert.deepEqual(files.filter(f => path.basename(f).includes(name) || /\.crdownload$/.test(f)), [], 'no file by the download\'s name');
  assert.deepEqual(files.filter(f => !f.includes(`${path.sep}Cache${path.sep}`) && fs.lstatSync(f).size < 1 << 20 && fs.readFileSync(f).includes('HL1-DOWNLOAD-PAYLOAD')), [],
    'the payload is nowhere outside the HTTP cache');
  let top = [];
  try { top = fs.readdirSync(path.join(os.homedir(), 'Downloads')); } catch {}
  assert.ok(!top.some(f => f.includes(name)), 'none in ~/Downloads');
  const g = await e.open(`${BASE}/geo`);
  const t0 = Date.now();
  const title = await until(async () => { const t = (await evalv(e, g.tabId, 'return { ok: true, t: document.title };')).t; return t !== 'geo-wait' && t; }, 2000);
  MEASURE.push(`geolocation answered in ${Date.now() - t0} ms: ${title}`);
  assert.equal(title, 'geo-denied-1', 'PERMISSION_DENIED');
  const n = await e.open(`${BASE}/notif`);
  const nt = await until(async () => { const t = (await evalv(e, n.tabId, 'return { ok: true, t: document.title };')).t; return t !== 'notif-wait' && t; }, 2000);
  assert.equal(nt, 'notif-denied', 'notifications denied');
});

c('a8-idle', 'accept', 'browser idle close (CHROME_BRIDGE_HEADLESS_IDLE_MS=500): exits with no tab, profile deleted; the next open starts a new one', async () => {
  const e = engine({ env: { CHROME_BRIDGE_HEADLESS_IDLE_MS: '500' } });
  const o = await e.open(`${BASE}/page`);
  const first = e.state();
  await sleep(900);
  assert.equal(e.state().running, true, 'a tab keeps it running');
  assert.equal(await e.close(o.tabId), true);
  assert.equal(await e.close(o.tabId), false);
  await assert.rejects(e.evalInPage('1', o.tabId), err => err.code === 'tab_gone' && err.goneWhy === 'closed');
  const stopped = await until(() => !e.state().running && pidsOf(first.profileDir).length === 0 && !fs.existsSync(first.profileDir), 6000);
  assert.ok(stopped, 'closed after idle');
  const o2 = await e.open(`${BASE}/page2`);
  assert.ok(Number.isInteger(o2.browserStartMs) && o2.browserStartMs >= 0, 'started again');
  assert.notEqual(e.state().pid, first.pid);
  assert.notEqual(o2.tabId, o.tabId);
  assert.equal(o2.tabId, o.tabId + 1, 'ids keep counting');
  const r = await e.open(`${BASE}/page`);
  assert.equal(r.browserStartMs, null, 'reused');
  assert.equal(e.state().crashes, 0);
});

c('a9-launchservices', 'accept', 'LaunchServices: only the browser\'s main process is registered, BackgroundOnly / activation prohibited, and its command line has --headless (chromectl drops it)', async () => {
  // Design §8 item 9 expected lsappinfo to find nothing. Measured 2026-11-29 (docs/headless1-report.md): Chrome's main process
  // registers itself as a BackgroundOnly app with bundle id com.google.Chrome; the helpers do not. What keeps it away from the
  // user's Chrome is chromectl's --headless exclusion (design appendix B's fallback), asserted here on both ends.
  const e = engine();
  await e.open(`${BASE}/page`);
  const pids = pidsOf(e.state().profileDir);
  const main = e.state().pid;
  assert.ok(pids.includes(main) && pids.length >= 3);
  const cmd = execFileSync('ps', ['-ww', '-o', 'command=', '-p', String(main)], { encoding: 'utf8' });
  assert.ok(cmd.includes('--headless'), 'chromectl.swift excludes processes whose arguments contain --headless');
  await sleep(2500);
  const ls = execFileSync('lsappinfo', ['list'], { encoding: 'utf8', maxBuffer: 64 << 20 });
  const blocks = ls.split(/\n(?=\s*\d+\) )/);
  const listed = new Map(blocks.map(b => [Number(/\bpid = (\d+)/.exec(b)?.[1]), b]).filter(([p]) => p));
  assert.ok(listed.size > 3, 'lsappinfo lists the running apps (positive control)');
  const ours = pids.filter(p => listed.has(p));
  assert.deepEqual(ours, [main], 'only the main process is registered');
  assert.match(listed.get(main), /type="BackgroundOnly"/, 'no Dock icon, never frontmost');
  assert.match(listed.get(main), /bundleID="com\.google\.Chrome"/);
  const control = [...listed.keys()].find(p => !pids.includes(p));
  const swiftDir = fs.mkdtempSync(path.join(ROOT, 'swift-'));
  fs.writeFileSync(path.join(swiftDir, 'm.swift'), `import AppKit
for a in CommandLine.arguments.dropFirst() { let pid = pid_t(a)!
  let app = NSRunningApplication(processIdentifier: pid)
  let byBundle = NSRunningApplication.runningApplications(withBundleIdentifier: "com.google.Chrome").contains { $0.processIdentifier == pid }
  print("\\(pid) \\(app != nil) \\(app?.activationPolicy == .prohibited) \\(byBundle)") }
`);
  const built = spawnSync('swiftc', ['-O', '-o', path.join(swiftDir, 'm'), path.join(swiftDir, 'm.swift')], { encoding: 'utf8', timeout: 240_000 });
  assert.equal(built.status, 0, `swiftc: ${built.stderr}`);
  const out = execFileSync(path.join(swiftDir, 'm'), [String(control), ...pids.map(String)], { encoding: 'utf8' }).trim().split('\n').map(l => l.split(' '));
  assert.equal(out[0][1], 'true', 'positive control: an app lsappinfo lists is an NSRunningApplication');
  const rows = new Map(out.slice(1).map(([pid, ...r]) => [Number(pid), r]));
  assert.deepEqual(rows.get(main), ['true', 'true', 'true'], 'main: an NSRunningApplication, activation prohibited, in runningApplications(withBundleIdentifier:)');
  for (const p of pids.filter(p => p !== main)) assert.deepEqual(rows.get(p), ['false', 'false', 'false'], `helper ${p}`);
  // Every place chromectl lists Chrome by bundle id filters --headless before using a process.
  const ctl = fs.readFileSync(path.join(HERE, '..', 'src', 'chromectl.swift'), 'utf8').split('\n');
  const sites = ctl.map((l, i) => l.includes('runningApplications(withBundleIdentifier: "com.google.Chrome")') ? i : -1).filter(i => i >= 0);
  assert.ok(sites.length >= 3, `enumerations found: ${sites.length}`);
  for (const i of sites) assert.ok(ctl.slice(i, i + 6).join('\n').includes('contains("--headless")'), `chromectl.swift:${i + 1} lists Chrome without the --headless filter`);
  MEASURE.push(`LaunchServices: main pid registered BackgroundOnly (activation prohibited); ${pids.length - 1} helpers not (control pid ${control})`);
});

/* ================================================================ faults (design §8 HL1) and limits */

c('f-instant-exit', 'fault', 'a binary that exits at once: start fails, counts as a crash, profile removed; three within 10 minutes → broken (sticky); spread out → not', async () => {
  const dir = fs.mkdtempSync(path.join(ROOT, 'quit-'));
  const quit = path.join(dir, 'chrome'); fs.writeFileSync(quit, '#!/bin/sh\nexit 3\n', { mode: 0o755 });
  let spawned = 0;
  let t = 1_000_000;
  const e = engine({ env: { CHROME_BRIDGE_HEADLESS_BIN: quit }, now: () => t, spawnImpl: (...a) => { spawned++; return spawn(...a); } });
  for (let i = 1; i <= 3; i++) {
    assert.equal(e.usable(), 'ok');
    await assert.rejects(e.open(`${BASE}/page`), err => err.code === 'headless_start_failed' && err.escalation === 'unavailable');
    assert.equal(e.state().crashes, i);
    assert.deepEqual(fs.readdirSync(e.root), [], 'no profile left behind');
    t += 60_000;
  }
  assert.equal(e.usable(), 'broken');
  await assert.rejects(e.open(`${BASE}/page`), err => err.code === 'headless_broken' && err.escalation === 'broken');
  assert.equal(spawned, 3, 'not started again once broken');
  t += 60 * 60_000;
  assert.equal(e.usable(), 'broken', 'for the rest of the process');
  let t2 = 1_000_000;
  const e2 = engine({ env: { CHROME_BRIDGE_HEADLESS_BIN: quit }, now: () => t2 });
  for (let i = 0; i < 4; i++) { await assert.rejects(e2.open(`${BASE}/page`), err => err.code === 'headless_start_failed'); t2 += 6 * 60_000; }
  assert.equal(e2.usable(), 'ok', 'four crashes 6 minutes apart: never three within 10 minutes');
}, { browser: false });

c('f-timeout', 'fault', 'a CDP request that times out fails the call and is not re-sent; the tab works afterwards', async () => {
  const e = engine();
  const o = await e.open(`${BASE}/page`);
  const before = e.__sentForTests()['Runtime.evaluate'] ?? 0;
  const t0 = Date.now();
  await assert.rejects(evalv(e, o.tabId, 'var end = Date.now() + 1500; while (Date.now() < end) {} return { ok: true };', { timeoutMs: 200 }),
    err => err.code === 'headless_timeout' && err.method === 'Runtime.evaluate');
  assert.ok(Date.now() - t0 < 1000);
  await sleep(1800);
  assert.equal((e.__sentForTests()['Runtime.evaluate'] ?? 0) - before, 1, 'sent once');
  const again = await evalv(e, o.tabId, 'return { ok: true, v: 1 };');
  assert.equal(again.v, 1);
  assert.equal(e.state().crashes, 0, 'a timeout is not a crash');
});

c('f-garbage', 'fault', 'fd 4 says something that is not JSON: connection void, pending call fails, tabs gone, nothing re-sent, browser and profile gone, one crash', async () => {
  const e = engine();
  const o = await e.open(`${BASE}/page`);
  const { pid, dir, client } = e.__browserForTests();
  const pending = evalv(e, o.tabId, 'var end = Date.now() + 700; while (Date.now() < end) {} return { ok: true };');
  await sleep(50);
  const sent = { ...client.sent };
  e.__feedForTests('{"truncated\0');
  const bounded = Promise.race([pending, sleep(3000).then(() => { throw new Error('the pending call was still unsettled 3 s after the void'); })]);
  await assert.rejects(bounded, err => err.code === 'headless_crashed');
  assert.equal(e.owns(o.tabId), false);
  await assert.rejects(e.evalInPage('1', o.tabId), err => err.code === 'tab_gone' && err.goneWhy === 'crash');
  assert.ok(e.events.some(ev => ev.type === 'crash' && ev.why === 'protocol' && ev.tabs.includes(o.tabId)));
  assert.equal(e.state().crashes, 1);
  assert.equal(e.state().running, false);
  assert.equal(client.broken, 'protocol');
  assert.ok(await until(() => pidsOf(dir).length === 0 && !fs.existsSync(dir), 6000), `left: ${pidsOf(dir)} ${pid}`);
  assert.deepEqual({ ...client.sent }, sent, 'nothing sent (or re-sent) after the void');
  const o2 = await e.open(`${BASE}/page2`);
  assert.equal(o2.title, 'Page Two', 'a new browser next time');
});

c('f-crash', 'fault', 'the browser process dies: tabs gone with a crash event, the next open starts a new browser', async () => {
  const e = engine();
  const o = await e.open(`${BASE}/page`), o2 = await e.open(`${BASE}/page2`);
  const { pid, dir } = e.__browserForTests();
  process.kill(pid, 'SIGKILL');
  assert.ok(await until(() => !e.state().running, 3000));
  const ev = e.events.find(x => x.type === 'crash');
  assert.deepEqual(ev.tabs.sort(), [o.tabId, o2.tabId].sort());
  assert.equal(e.goneWhy(o.tabId), 'crash');
  assert.ok(await until(() => pidsOf(dir).length === 0 && !fs.existsSync(dir), 6000));
  const o3 = await e.open(`${BASE}/page`);
  assert.equal(o3.ok, true); assert.ok(o3.browserStartMs >= 0);
});

c('f-cap', 'fault', 'tab cap (CHROME_BRIDGE_HEADLESS_MAX_TABS=2): the third open is headless_full without touching the old tabs; a popup over the cap is refused, under it registered', async () => {
  const e = engine({ env: { CHROME_BRIDGE_HEADLESS_MAX_TABS: '2' } });
  const a = await e.open(`${BASE}/popup`);
  await trustedClick(e, a.tabId, '#p');
  const pop = await until(() => e.events.find(x => x.type === 'popup'), 5000);
  assert.ok(pop, 'popup registered'); assert.equal(pop.from, a.tabId);
  assert.ok(e.owns(pop.tabId)); assert.equal(e.tabInfo(pop.tabId).from, a.tabId);
  assert.ok(await until(async () => (await evalv(e, pop.tabId, 'return { ok: true, t: document.title };').catch(() => ({}))).t === 'Page Two', 5000));
  assert.ok(e.tabInfo(pop.tabId).navLog.some(x => x.main && x.url === `${BASE}/page2` && x.verdict === 'allow'), 'the popup\'s first request went through the rule');
  await assert.rejects(e.open(`${BASE}/page`), err => err.code === 'headless_full' && err.escalation === 'full');
  assert.deepEqual(e.tabIds().sort(), [a.tabId, pop.tabId].sort(), 'old tabs untouched');
  await trustedClick(e, a.tabId, '#p');
  assert.ok(await until(() => e.events.some(x => x.type === 'popup_refused'), 5000), 'over the cap: refused');
  assert.equal(e.tabIds().length, 2);
  await e.close(pop.tabId);
  const b = await e.open(`${BASE}/page2`);
  assert.equal(b.ok, true);
  const def = engine();   // the owner's cap (2026-11-29): 8 per session
  for (let i = 0; i < 8; i++) assert.equal((await def.open(`${BASE}/page2`)).ok, true);
  await assert.rejects(def.open(`${BASE}/page2`), err => err.code === 'headless_full');
});

c('f-idle-tabs', 'fault', 'idleTabs: unused past tabIdleMinutes (0 → 60 min); a tab in a call is not idle', async () => {
  let t = 5_000_000, minutes = 10;
  const e = engine({ now: () => t, tabIdleMinutes: () => minutes });
  const o = await e.open(`${BASE}/page`);
  t += 9 * 60_000; assert.deepEqual(e.idleTabs(), []);
  t += 60_000; assert.deepEqual(e.idleTabs(), [o.tabId]);
  e.touch(o.tabId); assert.deepEqual(e.idleTabs(), []);
  minutes = 0; t += 59 * 60_000; assert.deepEqual(e.idleTabs(), []);
  t += 60_000; assert.deepEqual(e.idleTabs(), [o.tabId]);
  const p = evalv(e, o.tabId, 'var end = Date.now() + 300; while (Date.now() < end) {} return { ok: true };');
  await sleep(50);
  assert.deepEqual(e.idleTabs(t + 1e9), [], 'busy');
  await p;
});

/* ================================================================ run */

if (loadError) {
  for (const k of cases) console.log(`FAIL  [${k.area}] ${k.name}: ${k.label}\n  src/headless.js did not load: ${loadError.message}`);
  server.close(); process.exit(1);
}
const chrome = H.findBinary({});
let passed = 0, failed = 0;
const selected = cases.filter(k => !ONLY || ONLY.includes(k.name));
if (ONLY && selected.length !== ONLY.length) { console.log(`FAIL  [env] case-filter: unknown case in HEADLESS1_CASE=${ONLY}`); process.exit(1); }
for (const k of selected) {
  if (k.browser && !chrome.ok) { failed++; console.log(`FAIL  [${k.area}] ${k.name}: NOT RUN — no usable Chrome binary (${chrome.why})`); continue; }
  try {
    await k.fn();
    passed++; console.log(`  ok  [${k.area}] ${k.name}: ${k.label}`);
  } catch (e) { failed++; console.log(`FAIL  [${k.area}] ${k.name}: ${k.label}\n${e.stack || e}`); }
  finally {
    for (const e of engines) await e.shutdown().catch(() => {});
    engines.clear();
  }
}
if (!chrome.ok) console.log(`FAIL  [env] chrome: no usable Google Chrome (${chrome.why}); the browser cases did not run — this file never passes without them`);
for (const m of MEASURE) console.log(`  measure: ${m}`);
server.close();
const leftover = pidsUnder();
if (leftover.length) { failed++; console.log(`FAIL  [env] cleanup: processes left under the test root: ${leftover}`); }
console.log(`headless-engine: ${passed} passed, ${failed} failed`);
process.exit(failed || !chrome.ok ? 1 : 0);
