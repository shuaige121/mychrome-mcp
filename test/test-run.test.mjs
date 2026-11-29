#!/usr/bin/env node
/* scripts/test-run.mjs (HOUSE1): every test file runs with its own private HOME, CFFIXED_USER_HOME and TMPDIR, set
 * before the file starts (so before any production module loads) and inherited by its subprocesses; a sentinel in
 * the "real" home is never seen or touched; the private directories are removed; the run stops at the first failing
 * file with its exit code, like the old `a && b` chain; and package.json's `test` / `test:fast` go through it.
 *
 * The runner is driven as a real subprocess over probe fixtures that load production modules (src/peers.js reads
 * the home's client configurations, src/settings.js derives its support directory from it) and spawn a node, a sh
 * and a native (Foundation NSHomeDirectory) grandchild. By default the "real" home is synthetic (a temporary
 * directory holding the sentinel and a .claude.json that names a Playwright MCP server). With
 * TEST_RUN_REAL_HOME_SENTINEL=1 (HOUSE1 rerun.sh only, run outside the runner) the sentinel goes into the actual home
 * under a unique name and is removed afterwards; in that mode the probes read nothing there but the sentinel path.
 *
 * A fixture failure is not a verdict on the runner, at any layer: a nested runner that times out, is ended by a signal
 * (also one it handles: exit 130 / 143) or cannot be spawned; a probe file it could not start (127) or that a signal
 * ended (128 + n); a probe's own child (node, sh, native) that a signal ended or that could not run (the probe then
 * reports it and exits 124); a native probe that cannot be built. The file then prints one TIMEOUT / SIGNAL / SPAWN
 * line, never a FAIL line, and exits 124. TEST_RUN_NESTED_TIMEOUT_MS, TEST_RUN_SWIFTC and the probe's PROBE_*_FAULT /
 * PROBE_SIGNAL_RUNNER variables exist only to prove that. */
import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from '../scripts/test-run.mjs';
import { detectPeers } from '../src/peers.js';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const RUNNER = path.join(ROOT, 'scripts/test-run.mjs');
const REAL = process.env.TEST_RUN_REAL_HOME_SENTINEL === '1';
const T = fs.mkdtempSync(path.join(os.tmpdir(), 'cb-test-run-'));
const realHome = REAL ? os.homedir() : path.join(T, 'real-home');
const SENTINEL = `.mychrome-test-run-sentinel-${process.pid}-${crypto.randomBytes(4).toString('hex')}`;
const sentinelDir = path.join(realHome, SENTINEL);
const repo = path.join(T, 'repo'), out = path.join(T, 'out'), rootDir = path.join(T, 'root');
// NSHomeDirectory() standardizes /private/tmp to /tmp; compare paths without that prefix.
const norm = p => String(p).replace(/^\/private(?=\/(?:tmp|var)\/)/, '');
const sha = f => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');

const NESTED_TIMEOUT_MS = Number(process.env.TEST_RUN_NESTED_TIMEOUT_MS) || 300_000;
const SWIFTC = process.env.TEST_RUN_SWIFTC || '/usr/bin/swiftc';
/** The fixture machinery failed (timeout, signal, spawn): no check may report a verdict from it. */
class NestedFault extends Error {}
const results = [];
function check(name, fn) {
  try { fn(); results.push(true); console.log(`ok - ${name}`); }
  catch (e) { if (e instanceof NestedFault) throw e; results.push(false); console.log(`FAIL  ${name}: ${e.message.split('\n')[0]}`); }
}
const signalName = n => Object.entries(os.constants.signals).find(([, v]) => v === n)?.[0] ?? `signal ${n}`;
/** A probe's own report of a failed child of its own (written before it exits 124). */
const probeFault = () => {
  for (const f of fs.existsSync(out) ? fs.readdirSync(out) : []) {
    try { const r = JSON.parse(fs.readFileSync(path.join(out, f), 'utf8')); if (r?.fault) return r.fault; } catch { /* not a report */ }
  }
  return null;
};
/** A nested runner result that is not a judged exit becomes a NestedFault, never an assertion: a timeout, a signal, a
 * spawn failure, and the runner's own codes for a file it could not judge (124 a probe's child failed, 127 a file could
 * not start, 128 + n a signal ended the file or the runner, 130 / 143 included). */
function nested(label, r) {
  if (r.error?.code === 'ETIMEDOUT') throw new NestedFault(`TIMEOUT  nested runner (${label}) did not finish within ${NESTED_TIMEOUT_MS} ms; no verdict`);
  if (r.error) throw new NestedFault(`SPAWN  nested runner (${label}) could not run: ${r.error.code ?? r.error.message}; no verdict`);
  if (r.signal != null || typeof r.status !== 'number') throw new NestedFault(`SIGNAL  nested runner (${label}) ended by ${r.signal ?? 'no exit status'}; no verdict`);
  if (r.status === 124) throw new NestedFault(probeFault() ?? `SPAWN  nested runner (${label}) exited 124 without a probe report; no verdict`);
  if (r.status === 127) throw new NestedFault(`SPAWN  nested runner (${label}): a test file could not be started (exit 127); no verdict`);
  if (r.status >= 128) throw new NestedFault(`SIGNAL  nested runner (${label}) exited ${r.status}: ${signalName(r.status - 128)}` +
    `${[130, 143].includes(r.status) ? ', handled by the runner' : ' ended a test file'}; no verdict`);
  return r;
}

const PROBE = `
const prod = process.env.PROBE_PEERS_URL
  ? { detectPeers: (await import(process.env.PROBE_PEERS_URL)).detectPeers, support: (await import(process.env.PROBE_SETTINGS_URL)).SUPPORT_DIR }
  : null;
const fs = await import('node:fs'), os = await import('node:os'), path = await import('node:path');
const { execFileSync } = await import('node:child_process');
const name = path.basename(process.argv[1], '.test.mjs');
// Fault knobs (proofs only): signal the runner, die by a signal, or have a child of this probe fail.
if (process.env.PROBE_SIGNAL_RUNNER) { process.kill(process.ppid, process.env.PROBE_SIGNAL_RUNNER); await new Promise(r => setTimeout(r, 3000)); }
if (process.env.PROBE_SELF_KILL === '1') process.kill(process.pid, 'SIGKILL');
/** A child of this probe that a signal ended or that could not run is a fixture failure: report it, exit 124. */
const kid = (label, f) => {
  try { return f(); } catch (e) {
    const fault = (e.signal ? 'SIGNAL' : 'SPAWN') + '  probe child (' + name + ', ' + label + ') ' +
      (e.signal ? 'ended by ' + e.signal : typeof e.code === 'string' ? 'could not run: ' + e.code : 'exited ' + e.status) + '; no verdict';
    fs.writeFileSync(path.join(process.env.PROBE_OUT, name + '.json'), JSON.stringify({ name, fault }));
    console.log(fault); process.exit(124);
  }
};
if (process.env.PROBE_CHILD_FAULT === 'signal') kid('sh', () => execFileSync('/bin/sh', ['-c', 'kill -KILL $$']));
if (process.env.PROBE_CHILD_FAULT === 'spawn') kid('missing', () => execFileSync('/nonexistent/probe-child'));
const sentinel = path.join(os.homedir(), process.env.PROBE_SENTINEL);
const saw = fs.existsSync(sentinel);
if (saw) fs.writeFileSync(path.join(sentinel, 'touched-' + name), name);   // what a careless test would do
const node = JSON.parse(kid('node', () => execFileSync(process.execPath, ['-e', 'const fs=require("fs"),os=require("os"),path=require("path");' +
  'process.stdout.write(JSON.stringify({ home: os.homedir(), tmp: os.tmpdir(), saw: fs.existsSync(path.join(os.homedir(), process.env.PROBE_SENTINEL)) }))'], { encoding: 'utf8' })));
const sh = kid('sh', () => execFileSync('/bin/sh', ['-c', 'printf "%s\\\\n%s" "$HOME" "$TMPDIR"'], { encoding: 'utf8' })).split('\\n');
const nativeHome = kid('native', () => execFileSync(process.env.PROBE_NATIVE, { encoding: 'utf8' })).trim();
let markers = null;
if (prod) { markers = fs.readdirSync(os.homedir()).filter(f => f.startsWith('marker-')); fs.writeFileSync(path.join(os.homedir(), 'marker-' + name), name); }
fs.writeFileSync(path.join(process.env.PROBE_OUT, name + '.json'), JSON.stringify({ name, home: os.homedir(), tmp: os.tmpdir(),
  env: { HOME: process.env.HOME, CFFIXED_USER_HOME: process.env.CFFIXED_USER_HOME ?? null, TMPDIR: process.env.TMPDIR ?? null,
    lock: process.env.CHROME_BRIDGE_LOCK ?? null, habits: process.env.CHROME_BRIDGE_HABITS ?? null },
  saw, node, sh, nativeHome, markers, peers: prod ? prod.detectPeers() : null, support: prod ? prod.support : null }));
`;

let native = null, fault = null;
try { try {
  for (const d of [repo, path.join(repo, 'test'), out, rootDir, sentinelDir]) fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(sentinelDir, 'sentinel.txt'), `synthetic sentinel ${SENTINEL}\n`);
  const sentinelSha = sha(path.join(sentinelDir, 'sentinel.txt'));
  if (!REAL) fs.writeFileSync(path.join(realHome, '.claude.json'),
    JSON.stringify({ mcpServers: { playwright: { command: 'npx', args: ['@playwright/mcp@latest'] } } }));
  for (const n of ['probe-a', 'probe-b']) fs.writeFileSync(path.join(repo, 'test', `${n}.test.mjs`), PROBE);
  fs.writeFileSync(path.join(repo, 'test', 'fail.test.mjs'), 'process.exit(3);\n');
  fs.writeFileSync(path.join(repo, 'test', 'after.test.mjs'),
    "import fs from 'node:fs'; fs.writeFileSync(process.env.PROBE_OUT + '/after.json', JSON.stringify({ habits: process.env.CHROME_BRIDGE_HABITS ?? null }));\n");
  fs.writeFileSync(path.join(repo, 'test', 'slow.test.mjs'),
    "import fs from 'node:fs'; fs.writeFileSync(process.env.PROBE_OUT + '/slow.started', String(process.pid)); setTimeout(() => {}, 60_000);\n");
  fs.writeFileSync(path.join(repo, 'test', 'die.test.mjs'), "process.kill(process.pid, 'SIGKILL');\n");
  fs.writeFileSync(path.join(repo, 'test', 'after-signal.test.mjs'),
    "import fs from 'node:fs'; fs.writeFileSync(process.env.PROBE_OUT + '/after-signal.json', '{}');\n");
  try {
    fs.writeFileSync(path.join(T, 'nshome.swift'), 'import Foundation\nprint(NSHomeDirectory())\n');
    execFileSync(SWIFTC, ['-o', path.join(T, 'nshome'), path.join(T, 'nshome.swift')], { stdio: 'pipe', timeout: 180_000 });
    native = path.join(T, 'nshome');
  } catch (e) { throw new NestedFault(`SPAWN  native probe could not be built with ${SWIFTC}: ${e.code ?? e.message.split('\n')[0]}; no verdict`); }

  const runnerEnv = (extra = {}) => {
    const env = { ...process.env, HOME: realHome, PROBE_OUT: out, PROBE_SENTINEL: SENTINEL, PROBE_NATIVE: native,
      CHROME_BRIDGE_LOCK: path.join(sentinelDir, 'input.lock'), CHROME_BRIDGE_HABITS: 'off', ...extra };
    if (!REAL) Object.assign(env, { PROBE_PEERS_URL: pathToFileURL(path.join(ROOT, 'src/peers.js')).href,
      PROBE_SETTINGS_URL: pathToFileURL(path.join(ROOT, 'src/settings.js')).href });
    delete env.CFFIXED_USER_HOME;   // as in a login shell: only the runner may set it
    return env;
  };
  const runner = (label, args, extra = {}) => nested(label, spawnSync(process.execPath, [RUNNER, '--root', rootDir, ...args],
    { cwd: repo, env: runnerEnv(extra), encoding: 'utf8', timeout: NESTED_TIMEOUT_MS }));
  const read = n => JSON.parse(fs.readFileSync(path.join(out, `${n}.json`), 'utf8'));

  // ---- one run of two probes
  const run = runner('two probes', ['node', 'test/probe-a.test.mjs', 'node', 'test/probe-b.test.mjs']);
  const left = fs.readdirSync(rootDir);
  const reports = ['probe-a', 'probe-b'].map(n => { try { return read(n); } catch { return null; } });
  const both = fn => { assert.equal(run.status, 0, `runner exit ${run.status}: ${(run.stdout + run.stderr).slice(-400)}`);
    for (const r of reports) { assert.ok(r, 'a probe wrote no report'); fn(r); } };

  check('sentinel: the real home\'s sentinel is never seen or touched (probe, node, sh and native grandchildren)', () => {
    assert.deepEqual(fs.readdirSync(sentinelDir), ['sentinel.txt'], 'something was written into the sentinel directory');
    assert.equal(sha(path.join(sentinelDir, 'sentinel.txt')), sentinelSha, 'the sentinel changed');
    both(r => { assert.equal(r.saw, false, `${r.name} saw the sentinel`); assert.equal(r.node.saw, false, `${r.name}'s node child saw it`); });
  });
  check('home: HOME and CFFIXED_USER_HOME are one private directory per file, not the real home', () => both(r => {
    assert.notEqual(norm(r.home), norm(realHome), `${r.name} ran in the real home`);
    assert.equal(r.env.HOME, r.home);
    assert.equal(r.env.CFFIXED_USER_HOME, r.home, `${r.name}: CFFIXED_USER_HOME ${r.env.CFFIXED_USER_HOME}`);
    assert.equal(path.basename(r.home), 'home');
    assert.ok(path.dirname(r.home).startsWith(path.join(rootDir, 'cbr-')), `${r.name}: ${r.home} is not under --root`);
  }));
  check('tmpdir: TMPDIR is the same private directory\'s tmp/', () => both(r => {
    assert.equal(r.tmp, path.join(path.dirname(r.home), 'tmp'), `${r.name}: os.tmpdir() ${r.tmp}`);
    assert.equal(r.env.TMPDIR, r.tmp + '/');
    assert.notEqual(r.tmp, os.tmpdir());
  }));
  if (!REAL) check('production: modules loaded first see the private home (settings support dir; peers ignore the real .claude.json)', () => {
    assert.deepEqual(detectPeers({ home: realHome }).playwrightMcp, ['Claude Code'], 'fixture: the real home names Playwright MCP');
    both(r => {
      assert.equal(r.support, path.join(r.home, 'Library', 'Application Support', 'chrome-bridge-mcp'), `${r.name}: SUPPORT_DIR ${r.support}`);
      assert.deepEqual(r.peers.playwrightMcp, [], `${r.name} read the real home's client configuration`);
    });
  });
  check('subprocess: node, sh and native (NSHomeDirectory) grandchildren inherit the private home and tmp', () => both(r => {
    assert.deepEqual([r.node.home, r.node.tmp], [r.home, r.tmp], `${r.name}: node child ${JSON.stringify(r.node)}`);
    assert.deepEqual(r.sh, [r.home, r.tmp + '/'], `${r.name}: sh child ${JSON.stringify(r.sh)}`);
    assert.equal(norm(r.nativeHome), norm(r.home), `${r.name}: native child home ${r.nativeHome}`);
  }));
  check('per-file: each file gets its own directories', () => {
    both(() => {});
    const [a, b] = reports;
    assert.notEqual(path.dirname(a.home), path.dirname(b.home), 'two files shared one private directory');
    if (!REAL) { assert.deepEqual(a.markers, []); assert.deepEqual(b.markers, [], 'probe-b saw probe-a\'s file'); }
  });
  check('data-overrides: an inherited path override (CHROME_BRIDGE_LOCK) is dropped; a switch (CHROME_BRIDGE_HABITS=off) is kept', () => both(r => {
    assert.equal(r.env.lock, null, `${r.name} inherited CHROME_BRIDGE_LOCK ${r.env.lock}`);
    assert.equal(r.env.habits, 'off');
  }));
  check('cleanup: every private directory is removed when its file ends', () => {
    assert.equal(run.status, 0);
    assert.deepEqual(left, [], `left behind under --root: ${left.join(', ')}`);
  });

  // ---- a failing file: stop there with its exit code, or run on with --keep-going
  const habitsPath = path.join(sentinelDir, 'habits.json');
  const stop = runner('fail, after', ['node', 'test/fail.test.mjs', 'node', 'test/after.test.mjs'], { CHROME_BRIDGE_HABITS: habitsPath });
  const ranAfterStop = fs.existsSync(path.join(out, 'after.json'));
  const going = runner('--keep-going fail, after', ['--keep-going', 'node', 'test/fail.test.mjs', 'node', 'test/after.test.mjs'], { CHROME_BRIDGE_HABITS: habitsPath });
  const after = (() => { try { return read('after'); } catch { return null; } })();
  check('stop-on-failure: the first failing file ends the run with its own exit code; --keep-going runs on and exits 1', () => {
    assert.equal(stop.status, 3, `exit ${stop.status}`);
    assert.equal(ranAfterStop, false, 'a file after the failing one ran');
    assert.match(stop.stdout, /test-run: 1\/2 files run, 0 passed, 1 failed, \d+ s; failed: test\/fail\.test\.mjs/);
    assert.equal(going.status, 1, `--keep-going exit ${going.status}`);
    assert.ok(after, '--keep-going did not run the next file');
    assert.deepEqual(fs.readdirSync(rootDir), [], 'a failing file left its directory');
  });
  check('data-overrides: a path-valued CHROME_BRIDGE_HABITS is dropped', () => {
    assert.ok(after, 'after.test.mjs did not run');
    assert.equal(after.habits, null, `inherited ${after.habits}`);
  });

  // ---- SIGTERM to the runner (Ctrl-C sends SIGINT the same way): stop, even with --keep-going
  const sig = await (async () => {
    const child = spawn(process.execPath, [RUNNER, '--root', rootDir, '--keep-going', 'node', 'test/slow.test.mjs', 'node', 'test/after-signal.test.mjs'],
      { cwd: repo, env: runnerEnv(), stdio: 'ignore' });
    const exited = new Promise(res => { child.once('exit', (code, signal) => res({ code, signal })); child.once('error', e => res({ error: e })); });
    const wait = Math.min(NESTED_TIMEOUT_MS, 30_000), t0 = Date.now();
    while (!fs.existsSync(path.join(out, 'slow.started')) && Date.now() - t0 < wait) await new Promise(r => setTimeout(r, 50));
    if (!fs.existsSync(path.join(out, 'slow.started'))) {
      child.kill('SIGKILL'); await exited;
      throw new NestedFault(`TIMEOUT  nested runner (signal) did not start its first file within ${wait} ms; no verdict`);
    }
    child.kill('SIGTERM');
    const timer = setTimeout(() => child.kill('SIGKILL'), wait);
    const r = await exited; clearTimeout(timer);
    if (r.error) throw new NestedFault(`SPAWN  nested runner (signal) could not run: ${r.error.code ?? r.error.message}; no verdict`);
    if (r.signal === 'SIGKILL') throw new NestedFault(`TIMEOUT  nested runner (signal) did not end within ${wait} ms of SIGTERM; no verdict`);
    return { ...r, after: fs.existsSync(path.join(out, 'after-signal.json')), left: fs.readdirSync(rootDir) };
  })();
  check('signal: SIGTERM stops the whole run: the current file gets it, no further file starts (even --keep-going), exit 143, directory removed', () => {
    assert.equal(sig.after, false, 'a file started after SIGTERM');
    assert.deepEqual([sig.code, sig.signal], [143, null], `runner ended with ${JSON.stringify(sig)}`);
    assert.deepEqual(sig.left, [], `left behind under --root: ${sig.left.join(', ')}`);
  });

  // ---- a file ended by a signal keeps that in the run's exit code (128 + n), also with --keep-going after a plain failure.
  // Raw spawnSync, not runner(): this status is the verdict here, so only a timeout or a signal of the runner is a fault.
  const raw = (label, args) => {
    const r = spawnSync(process.execPath, [RUNNER, '--root', rootDir, ...args], { cwd: repo, env: runnerEnv(), encoding: 'utf8', timeout: NESTED_TIMEOUT_MS });
    if (r.error?.code === 'ETIMEDOUT') throw new NestedFault(`TIMEOUT  nested runner (${label}) did not finish within ${NESTED_TIMEOUT_MS} ms; no verdict`);
    if (r.error || r.signal != null) throw new NestedFault(`SIGNAL  nested runner (${label}) ended by ${r.signal ?? r.error.code}; no verdict`);
    return r;
  };
  const killed = raw('die', ['node', 'test/die.test.mjs', 'node', 'test/after-signal.test.mjs']);
  const killedGoing = raw('--keep-going fail, die', ['--keep-going', 'node', 'test/fail.test.mjs', 'node', 'test/die.test.mjs']);
  check('exit-codes: a file a signal ended makes the run exit 128 + n (137 for SIGKILL), with --keep-going too; nothing after it runs', () => {
    assert.equal(killed.status, 137, `exit ${killed.status}`);
    assert.equal(fs.existsSync(path.join(out, 'after-signal.json')), false, 'a file after the killed one ran');
    assert.equal(killedGoing.status, 137, `--keep-going: exit ${killedGoing.status}`);
    assert.deepEqual(fs.readdirSync(rootDir), [], 'a killed file left its directory');
  });

  // ---- arguments and package.json
  check('args: only "node test/<name>.mjs" pairs and the three options; bad lists exit 2', () => {
    for (const bad of [[], ['node'], ['node', 'src/index.js'], ['test/a.test.mjs'], ['--bogus', 'node', 'test/a.test.mjs'],
      ['node', 'test/a.test.mjs', 'node', 'test/a.test.mjs'], ['--root'], ['node', 'test/a.test.mjs', '--report']]) {
      assert.throws(() => parseArgs(bad), Error, JSON.stringify(bad));
    }
    assert.deepEqual(parseArgs(['node', 'test/a.test.mjs', '--keep-going']), { keepGoing: true, root: '/tmp', report: null, files: ['test/a.test.mjs'] });
    const r = runner('--bogus', ['--bogus', 'node', 'test/probe-a.test.mjs']);
    assert.equal(r.status, 2, `exit ${r.status}`);
    const missing = runner('absent file', ['node', 'test/absent.test.mjs']);
    assert.equal(missing.status, 2, `missing file: exit ${missing.status}`);
  });
  check('package-list: npm test and test:fast run every listed file through the runner', () => {
    const scripts = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).scripts;
    const lists = {};
    for (const name of ['test', 'test:fast']) {
      const s = scripts[name] ?? '';
      assert.ok(s.startsWith('node scripts/test-run.mjs '), `${name} does not start with the runner: ${s.slice(0, 80)}`);
      assert.doesNotMatch(s, /&&|;|\|/, `${name} chains commands outside the runner`);
      lists[name] = parseArgs(s.split(/\s+/).slice(2)).files;
      for (const f of lists[name]) assert.ok(fs.existsSync(path.join(ROOT, f)), `${name}: ${f} does not exist`);
    }
    assert.ok(lists.test.includes('test/test-run.test.mjs'), 'npm test does not run this file');
    assert.ok(lists.test.length > 100, `npm test lists ${lists.test.length} files`);
    const extra = lists['test:fast'].filter(f => !lists.test.includes(f));
    assert.deepEqual(extra, [], 'test:fast runs a file npm test does not');
  });
} finally {
  fs.rmSync(T, { recursive: true, force: true });
  if (path.basename(sentinelDir) === SENTINEL && path.dirname(sentinelDir) === realHome) fs.rmSync(sentinelDir, { recursive: true, force: true });
} } catch (e) { if (e instanceof NestedFault) fault = e; else throw e; }

const failed = results.filter(x => !x).length;
if (REAL) console.log(`sentinel ~/${SENTINEL} removed: ${!fs.existsSync(sentinelDir)}`);
if (fault) {
  console.log(fault.message);
  console.log(`test-run tests: stopped by a fixture failure after ${results.length} checks; exit 124 (not a test verdict)`);
  process.exitCode = 124;
} else {
  console.log(`test-run tests (${REAL ? 'sentinel in the real home' : 'synthetic real home'}): ${results.length - failed} passed, ${failed} failed`);
  process.exitCode = failed ? 1 : 0;
}
