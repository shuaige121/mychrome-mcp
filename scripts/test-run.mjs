#!/usr/bin/env node
/* Test runner: `node scripts/test-run.mjs [options] node test/a.test.mjs node test/b.test.mjs …`
 *
 * Runs each listed file (relative to the current directory; npm runs scripts from the package root) in order, one at
 * a time, with its own private home and temporary directory, so no test can
 * read or write the real user's files (client configurations, MyChrome's settings, lock, caches, activity log):
 *   HOME and CFFIXED_USER_HOME → <dir>/home   (Node's os.homedir() reads HOME; Foundation's NSHomeDirectory() in the
 *                                              native helpers ignores HOME and reads CFFIXED_USER_HOME)
 *   TMPDIR                     → <dir>/tmp/   (os.tmpdir(), mktemp, swiftc)
 * They are set in the child's environment before it starts, so before any production module loads, and every
 * subprocess that inherits the environment gets them too. Inherited overrides that point MyChrome at a real data
 * path (settings, activity log, lock, tab, routine and catalog stores, agent state, session base, visible-host socket) are
 * dropped, so every default resolves inside the private home. <dir> is created under /tmp (short: macOS limits a Unix
 * socket path to 103 bytes, and <home>/Library/Caches/chrome-bridge-mcp/gui-<pid>.sock under the per-user
 * /var/folders/… directory is longer) and removed when the file ends, pass or fail.
 *
 * The list is written as `node <file>` pairs so package.json keeps one readable list (test/test-registry.test.mjs
 * reads it). Like the old `a && b && …` chain the run stops at the first failing file and exits with its code, and
 * Ctrl-C / SIGTERM stops the whole run: the current file gets the signal, no further file starts (exit 130 / 143).
 * A file that could not be judged keeps that through the exit code, as a shell reports it: 128 + n when signal n
 * ended it, 127 when it could not be started (with --keep-going the first such code wins over the plain 1).
 * Options: --keep-going (run every file, exit 1 if any failed), --root DIR (where the private directories are made),
 * --report FILE (JSON: file, exit code, signal and duration per file; no test output). */
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** Inherited variables that would point a test at a real MyChrome data path instead of the private home's default. */
export const DATA_PATH_VARS = ['CHROME_BRIDGE_SETTINGS', 'CHROME_BRIDGE_ACTIVITY', 'CHROME_BRIDGE_LOCK', 'CHROME_BRIDGE_TAB_DIR',
  'CHROME_BRIDGE_AGENT_STATE', 'CHROME_BRIDGE_ROUTINES_DIR', 'CHROME_BRIDGE_CATALOGS_DIR', 'CHROME_BRIDGE_DEBUG_LOG', 'MYCHROME_SESSION_BASE',
  'MYCHROME_VISIBLE_SOCKET'];

export function parseArgs(argv) {
  const opts = { keepGoing: false, root: '/tmp', report: null, files: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--keep-going') opts.keepGoing = true;
    else if (a === '--root' || a === '--report') {
      const v = argv[++i];
      if (!v || v.startsWith('--')) throw new Error(`${a} needs a value`);
      opts[a.slice(2)] = v;
    } else if (a === 'node') {
      const f = argv[++i];
      if (!f || !/^test\/[\w.-]+\.mjs$/.test(f)) throw new Error(`expected a test/<name>.mjs path after "node", got ${JSON.stringify(f)}`);
      if (opts.files.includes(f)) throw new Error(`listed twice: ${f}`);
      opts.files.push(f);
    } else throw new Error(`unexpected argument ${JSON.stringify(a)} (expected "node test/<name>.mjs" pairs or an option)`);
  }
  if (!opts.files.length) throw new Error('no test files listed');
  return opts;
}

/** The run's exit code for a failed file: its own code, 128 + n when signal n ended it, 127 when it could not start. */
const failCode = r => r.error ? 127 : r.signal ? 128 + (os.constants.signals[r.signal] ?? 0) : (Number.isInteger(r.exit) && r.exit > 0 ? r.exit : 1);

/** The private directories for one file and the environment its process starts with. */
export function isolate(root, env = process.env) {
  const dir = mkdtempSync(path.join(root, 'cbr-'));
  const home = path.join(dir, 'home'), tmp = path.join(dir, 'tmp');
  mkdirSync(home, { mode: 0o700 });
  mkdirSync(tmp, { mode: 0o700 });
  const childEnv = { ...env, HOME: home, CFFIXED_USER_HOME: home, TMPDIR: tmp + '/' };
  for (const name of DATA_PATH_VARS) delete childEnv[name];
  // CHROME_BRIDGE_HABITS is either a switch (off/0/…) or a path; only a path is dropped.
  if (/[/~]/.test(childEnv.CHROME_BRIDGE_HABITS ?? '')) delete childEnv.CHROME_BRIDGE_HABITS;
  return { dir, home, tmp, env: childEnv };
}

function runOne(file, root, cwd) {
  const iso = isolate(root);
  const started = Date.now();
  return new Promise(resolve => {
    const child = spawn(process.execPath, [file], { cwd, env: iso.env, stdio: 'inherit' });
    let interrupted = null;
    const forward = sig => { interrupted ??= sig; try { child.kill(sig); } catch { /* already gone */ } };
    process.on('SIGINT', forward).on('SIGTERM', forward);
    const done = (code, signal, error) => {
      process.off('SIGINT', forward).off('SIGTERM', forward);
      rmSync(iso.dir, { recursive: true, force: true });
      resolve({ file, exit: code, signal: signal ?? null, ms: Date.now() - started, ...(error ? { error: error.message } : {}),
        ...(interrupted ? { interrupted } : {}) });
    };
    child.once('error', e => done(null, null, e));
    child.once('exit', (code, signal) => done(code, signal));
  });
}

export async function main(argv, { cwd = process.cwd(), log = console.log } = {}) {
  let opts;
  try { opts = parseArgs(argv); } catch (e) { log(`test-run: ${e.message}`); return 2; }
  if (!existsSync(opts.root)) { log(`test-run: --root ${opts.root} does not exist`); return 2; }
  const missing = opts.files.filter(f => !existsSync(path.join(cwd, f)));
  if (missing.length) { log(`test-run: not found: ${missing.join(', ')}`); return 2; }
  const results = [];
  const started = Date.now();
  let interrupted = null;
  for (const [i, file] of opts.files.entries()) {
    const r = await runOne(file, opts.root, cwd);
    results.push(r);
    const ok = r.exit === 0;
    log(`test-run: [${i + 1}/${opts.files.length}] ${ok ? 'ok  ' : 'FAIL'} ${(r.ms / 1000).toFixed(1)}s ${file}` +
      (ok ? '' : ` (exit ${r.exit}${r.signal ? `, signal ${r.signal}` : ''}${r.error ? `, ${r.error}` : ''})`));
    if (r.interrupted) { interrupted = r.interrupted; log(`test-run: stopped by ${interrupted}`); break; }
    if (!ok && !opts.keepGoing) break;
  }
  const failed = results.filter(r => r.exit !== 0);
  const total = Date.now() - started;
  if (opts.report) writeFileSync(opts.report, JSON.stringify({ files: results, totalMs: total }, null, 1) + '\n');
  log(`test-run: ${results.length}/${opts.files.length} files run, ${results.length - failed.length} passed, ${failed.length} failed, ` +
    `${(total / 1000).toFixed(0)} s${failed.length ? `; failed: ${failed.map(r => r.file).join(', ')}` : ''}`);
  if (interrupted) return 128 + os.constants.signals[interrupted];
  if (!failed.length) return results.length === opts.files.length ? 0 : 1;
  const unjudged = failed.find(r => r.signal || r.error);
  return opts.keepGoing ? (unjudged ? failCode(unjudged) : 1) : failCode(failed[0]);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = await main(process.argv.slice(2));
}
