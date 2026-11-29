#!/usr/bin/env node
/* CONT7-PANEL (problems-20261101, contracts-batch7.md CONT7-PANEL + Amendment r4): the Continue button, offline only.
 * The r4 interface both sides follow:
 *   - a worker publishes each hand-off that waits for the user in tasks/<pid>.json as
 *     `handoff: {id, generation, tabId, windowId, since, state: "pending"|"read_needed"}` (an array is read the same way);
 *   - the panel shows one row per hand-off (agent name, tab id, age — never a URL or title) with 「继续 / Continue」; a click
 *     writes <support>/continue-requests/<pid>-<id>.json = {handoffId, generation, at} (0600, atomic), bound to the pid, id
 *     and generation the worker publishes at that moment; 「已继续 / Continued」 only once the worker's state says read_needed;
 *   - stale rows (worker gone, generation changed, hand-off ended) disappear; the toast shows the same control;
 *   - `cbmenu --open-handoff <pid> <id>` (ruling r1 A1): a running panel shows that row's toast (open-gui.json); with no
 *     panel running it becomes the panel (one instance) and shows it — the cold start is tested through the production
 *     startup code compiled against stand-ins (`cold-start`), never by starting a real panel.
 * Everything runs through `bin/cbmenu --handoff-sim` (the production Model, picture-only, running its real tick() over fake
 * task-state files in a private folder), `--open-handoff` (writes the request only while a panel runs; never starts one),
 * `--snapshot` / `--snapshot-toast` / `--snapshot-gui` (offscreen PNGs read back with bin/cgevent's OCR), and probes that
 * compile production code (Controller.showNewAlert/presentToast; main's startup tail) against stand-ins. The sim's `press`
 * calls the production row view's own Button action (reached through its body), so a dead button is caught. Workers are real pids: this process and
 * its parent (alive), a finished child (gone), and a `sleep` this file starts and stops. No window, status item,
 * notification, Chrome, MCP call or input. A binary without the sim mark (an older build) is never started: an older
 * cbmenu treats an unknown flag as "start the panel" (TODO.md, 2026-10-18).
 * CONT7P_CASE=<name>[,…] runs those cases; CBMENU_BIN picks the binary; CONT7P_SNAP_DIR keeps the pictures. A child that
 * times out, ends by a signal or cannot be started is not an assertion failure: the case prints `TIMEOUT|SIGNAL|SPAWN
 * [kind] name:` (never FAIL) and the file exits 124; a probe that does not compile prints `INFRA  [kind] name:` and the file
 * exits 125 (ruling r1 A4). CONT7P_CHILD_TIMEOUT_MS overrides every child timeout; CONT7P_SWIFTC the compiler (rerun.sh's
 * INFRA proof). The OCR alone is tried a second time after a timeout (it stalls on a busy Mac); a second timeout is still a
 * TIMEOUT line. */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';   // used only inside child() (rerun.sh's static gate)
import { copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CBMENU = process.env.CBMENU_BIN || path.join(ROOT, 'bin', 'cbmenu');
const CGEVENT = path.join(ROOT, 'bin', 'cgevent');
const TMP = mkdtempSync(path.join(os.tmpdir(), 'cont7p-'));
const ONLY = process.env.CONT7P_CASE ? process.env.CONT7P_CASE.split(',') : null;
const SNAP_DIR = process.env.CONT7P_SNAP_DIR || null;

/* ------------------------------------------------------------------ harness */

const cases = [];
const add = (kind, name, label, fn) => cases.push({ kind, name, label, fn });
class HarnessError extends Error { constructor(kind, message) { super(message); this.harness = kind; } }
const CHILD_MS = process.env.CONT7P_CHILD_TIMEOUT_MS ? Number(process.env.CONT7P_CHILD_TIMEOUT_MS) : null;
/** A child's own failure (numeric exit) is returned/thrown as usual; a timeout, signal or spawn failure is a harness line,
 * and so are the reserved exit statuses of any child (124 TIMEOUT, 125 INFRA, ≥ 128 SIGNAL) and any non-zero exit of a
 * compiler (`infra`): a probe that cannot be built is no result about the product. Every process this file starts goes
 * through here (ruling r3; rerun.sh checks it statically). */
const SWIFTC = process.env.CONT7P_SWIFTC || '/usr/bin/swiftc';
function child(file, args, opts, { allowExit = false, infra = false } = {}) {
  const timeout = CHILD_MS ?? opts.timeout;
  const r = spawnSync(file, args, { ...opts, timeout, killSignal: 'SIGKILL' });
  const what = `${path.basename(file)} ${args[0] ?? ''}`.trim();
  if (r.error?.code === 'ETIMEDOUT') throw new HarnessError('TIMEOUT', `${what} ran past ${timeout} ms`);
  if (r.error) throw new HarnessError('SPAWN', `${what} could not start (${r.error.code ?? r.error.message})`);
  if (r.signal || r.status == null) throw new HarnessError('SIGNAL', `${what} ended by ${r.signal ?? 'no exit status'}`);
  // reserved statuses (ruling r2 A2), before allowExit or an ordinary failure: a child's 124 is a timeout, 125 an
  // infrastructure failure, 128 + n a signal — never a result about the product
  if (r.status === 124) throw new HarnessError('TIMEOUT', `${what} exited 124 (a timeout status)`);
  if (r.status === 125) throw new HarnessError('INFRA', `${what} exited 125 (an infrastructure status)`);
  if (r.status >= 128) throw new HarnessError('SIGNAL', `${what} exited ${r.status} (a signal status)`);
  if (r.status !== 0 && infra) throw new HarnessError('INFRA', `${what} exited ${r.status}: ${String(r.stderr ?? '').split('\n').slice(0, 4).join(' | ').slice(0, 400)}`);
  if (r.status !== 0 && !allowExit) throw new Error(`${what} exited ${r.status}: ${String(r.stdout ?? '').slice(0, 300)} ${String(r.stderr ?? '').slice(0, 300)}`);
  return r;
}
/** The sim exists in this binary (looked up in its bytes, never by starting it). */
const SIM_MARK = 'handoff-sim needs CHROME_BRIDGE_LOCK and CFFIXED_USER_HOME';
let simChecked = null;
function requireSim() {
  if (simChecked == null) simChecked = existsSync(CBMENU) && readFileSync(CBMENU).includes(Buffer.from(SIM_MARK));
  assert.ok(simChecked, `${CBMENU} has no --handoff-sim (an older build); not started`);
}
let n = 0;
const fresh = name => { const d = path.join(TMP, `${name}-${++n}`); mkdirSync(path.join(d, 'home'), { recursive: true }); return d; };
function envFor(dir, lang = 'en') {
  return { PATH: '/usr/bin:/bin', HOME: path.join(dir, 'home'), CFFIXED_USER_HOME: path.join(dir, 'home'), TMPDIR: dir + '/',
    CHROME_BRIDGE_LOCK: path.join(dir, 'cache', 'input.lock'), CHROME_BRIDGE_SETTINGS: path.join(dir, 'settings.json'),
    CHROME_BRIDGE_ACTIVITY: path.join(dir, 'activity.jsonl'), CHROME_BRIDGE_DISPLAY_OFF: path.join(dir, 'display-off.json'),
    CHROME_BRIDGE_ONBOARDING: path.join(dir, 'onboarding.json'), CHROME_BRIDGE_HABITS: 'off', CHROME_BRIDGE_UI_LANG: lang };
}
const supportOf = dir => path.join(dir, 'home', 'Library', 'Application Support', 'chrome-bridge-mcp');
const reqDirOf = dir => path.join(supportOf(dir), 'continue-requests');
const taskDirOf = dir => path.join(dir, 'cache', 'tasks');
/** One scenario through the production Model; `dir` keeps files between runs (a fresh one when omitted). */
function sim(steps, { lang = 'en', dir = fresh('sim'), before, watch = [] } = {}) {
  requireSim();
  if (!isAlive(LIVE2)) throw new HarnessError('INFRA', `the parent process ${LIVE2} (a stand-in worker) is gone`);
  before?.(dir);
  writeFileSync(path.join(dir, 'scenario.json'), JSON.stringify({ steps, watch }));
  const r = child(CBMENU, ['--handoff-sim', path.join(dir, 'scenario.json')], { encoding: 'utf8', timeout: 60_000, env: envFor(dir, lang) });
  const out = JSON.parse(r.stdout);
  assert.equal(out.ok, true, r.stdout);
  for (const s of out.states) for (const row of s.rows) {
    assert.deepEqual(Object.keys(row).sort(), ROW_KEYS, 'a row carries the finite fields only');
  }
  return { states: out.states, dir };
}
const ROW_KEYS = ['focused', 'generation', 'handoffId', 'id', 'line', 'note', 'pid', 'shown', 'since', 'state', 'status', 'tabId', 'who', 'windowId'];
const at = (r, label) => { const s = r.states.find(x => x.label === label); assert.ok(s, `no step labelled ${label}`); return s; };
const rowsAt = (r, label) => at(r, label).rows;
const reqText = (s, name) => s.requests.find(q => q.name === name)?.text ?? null;

/* Workers: real pids. */
const LIVE = process.pid, LIVE2 = process.ppid;
let deadSeen = null;
/** A pid that has ended: a finished `/usr/bin/true` (run through child()). */
function deadPid() {
  deadSeen ??= child('/usr/bin/true', [], { timeout: 10_000 }).pid;
  if (isAlive(deadSeen)) throw new HarnessError('INFRA', `pid ${deadSeen} is in use again`);
  return deadSeen;
}
const isAlive = pid => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
const NOW = Date.now();
const H = (id, generation = 1, state = 'pending', extra = {}) => ({ id, generation, tabId: 12, windowId: 3, since: NOW - 3 * 60_000 - 5000, state, ...extra });
const task = (pid, handoff, extra = {}) => ({ op: 'task', pid, json: { pid, sessionGeneration: 'g-1', who: 'Codex · test', color: 1, task: 'AI task', step: '',
  alert: null, alertTab: null, alertToken: null, since: NOW - 600_000, ...(handoff === undefined ? {} : { handoff }), ...extra } });
const ID1 = 'hand0001-aaaa', ID2 = 'hand0002-bbbb', ID3 = 'hand0003-cccc';

/* ------------------------------------------------------------------ 1. rows */

add('new', 'rows', 'a published hand-off → one row (agent name, tab id, age, Waiting) and "needs you"; arrays, two workers; invalid records and files give no row', () => {
  const DEAD = deadPid();
  const bad = [
    { ...H('../../etc/passwd') }, { ...H('short') }, { ...H('hand0009-xxxx\n') }, { ...H('hand0010-xxxx'), generation: 0 },
    { ...H('hand0011-xxxx'), generation: 1.5 }, { ...H('hand0012-xxxx'), generation: true }, { ...H('hand0013-xxxx'), tabId: '12' },
    { ...H('hand0014-xxxx'), state: 'continued' }, (({ since, ...o }) => o)(H('hand0015-xxxx')), { ...H('hand0016-xxxx'), windowId: 'x' },
    'hand0017-xxxx', null, H(ID2, 1, 'pending', { tabId: 30 })];   // the last one repeats ID2: one row only
  const r = sim([task(LIVE, H(ID1)), task(LIVE2, [H(ID2, 1, 'pending', { tabId: 30 }), H(ID3, 2, 'read_needed', { windowId: null }), ...bad]),
    { op: 'task', name: '123', pid: LIVE, json: { pid: LIVE, who: 'x', handoff: H('hand0020-zzzz') } },        // tasks/123.json naming LIVE
    { op: 'task', pid: DEAD, json: { pid: DEAD, who: 'gone', handoff: H('hand0021-zzzz') } },                  // a finished worker
    { op: 'task', name: 'notes', pid: 0, text: '{"pid": 1, "handoff": ' },                                      // unreadable
    { op: 'tick', label: 'one' }]);
  const rows = rowsAt(r, 'one');
  assert.deepEqual(rows.map(x => `${x.pid}:${x.handoffId}:${x.generation}:${x.state}`).sort(),
    [`${LIVE}:${ID1}:1:pending`, `${LIVE2}:${ID2}:1:pending`, `${LIVE2}:${ID3}:2:read_needed`].sort());
  const a = rows.find(x => x.handoffId === ID1), c = rows.find(x => x.handoffId === ID3);
  assert.equal(a.who, 'Codex · test');
  assert.equal(a.tabId, 12);
  assert.equal(a.windowId, 3);
  assert.equal(c.windowId, null);
  assert.equal(a.line, 'Tab 12 · 3 min ago');
  assert.deepEqual([a.shown, a.status, a.note], ['waiting', 'Waiting', null]);
  assert.deepEqual([c.shown, c.status], ['continued', 'Continued']);
  assert.equal(at(r, 'one').needsYou, true, 'a pending hand-off needs the user');
  assert.deepEqual(rows.map(x => x.since), [...rows.map(x => x.since)].sort((x, y) => x - y), 'oldest first');
  assert.equal(existsSync(path.join(taskDirOf(r.dir), `${DEAD}.json`)), false, "the finished worker's file is removed (liveTasks)");
  // only a continued hand-off: nothing needs the user; Chinese words
  const z = sim([task(LIVE, H(ID1, 1, 'read_needed')), { op: 'tick', label: 'zh' }], { lang: 'zh' });
  assert.equal(at(z, 'zh').needsYou, false);
  assert.deepEqual([rowsAt(z, 'zh')[0].line, rowsAt(z, 'zh')[0].status], ['标签 12 · 3 分钟前', '已继续']);
  const w = sim([task(LIVE, H(ID1)), { op: 'tick', label: 'zh' }], { lang: 'zh' });
  assert.equal(rowsAt(w, 'zh')[0].status, '等待中');
  return `3 rows from 2 workers, ${bad.length} invalid records, 3 invalid files ignored`;
});

/* ------------------------------------------------------------------ 2. privacy */

add('new', 'privacy', 'URL, title or text in the record or the task file never reach a row, a request or the panel picture', () => {
  const secret = { url: 'https://secret.example/path?q=SECRETQ', title: 'Secret Page Title', text: 'SECRETTEXT typed' };
  const r = sim([task(LIVE, H(ID1, 1, 'pending', secret), { task: 'SECRETTASK on secret.example', alert: 'SECRETALERT', url: secret.url }),
    { op: 'tick', label: 'shown' }, { op: 'click', pid: LIVE, id: ID1, label: 'clicked' }]);
  const blob = JSON.stringify({ rows: rowsAt(r, 'clicked'), requests: at(r, 'clicked').requests });
  assert.doesNotMatch(blob, /secret|SECRET|Secret/);
  // the panel picture built from the same files (no task cards: rows only)
  requireSim();
  const out = path.join(r.dir, 'privacy.png');
  child(CBMENU, ['--snapshot', out, '--habits', 'none', '--page', 'status', '--handoffs', 'files'], { encoding: 'utf8', timeout: 60_000, env: envFor(r.dir) });
  const text = ocr(out);
  assert.ok(text.includes('Tab 12') && text.includes('Codex') && hasButton(text) >= 2, `the row is not in the picture:\n${text}`);
  assert.doesNotMatch(text, /secret|SECRET|Secret/i, text);
  return 'rows, request and picture clean';
});

/* ------------------------------------------------------------------ 3. the click */

add('new', 'click-writes', 'Continue → <support>/continue-requests/<pid>-<id>.json = exactly {handoffId, generation, at}, 0600 in a 0700 folder, no temporary left; the row says Sent, not Continued', () => {
  const r = sim([task(LIVE, H(ID1, 4)), { op: 'tick' }, { op: 'advance', ms: 1234, label: 'before' }, { op: 'click', pid: LIVE, id: ID1, label: 'clicked' }]);
  const s = at(r, 'clicked');
  assert.deepEqual(s.requests.map(q => q.name), [`${LIVE}-${ID1}.json`], 'one request file, nothing else (no temporary)');
  const q = s.requests[0];
  assert.equal(q.kind, 'file');
  assert.equal(q.mode, 0o600, `mode ${q.mode.toString(8)}`);
  assert.equal(q.text, JSON.stringify({ at: at(r, 'before').clock, generation: 4, handoffId: ID1 }), q.text);
  assert.deepEqual(Object.keys(JSON.parse(q.text)).sort(), ['at', 'generation', 'handoffId']);
  assert.equal(statSync(reqDirOf(r.dir)).mode & 0o777, 0o700, 'the folder is 0700');
  assert.deepEqual(readdirSync(reqDirOf(r.dir)), [`${LIVE}-${ID1}.json`]);
  const row = s.rows[0];
  assert.deepEqual([row.shown, row.status, row.note], ['sending', 'Waiting', 'Sent; waiting for the AI to confirm']);
  assert.equal(s.needsYou, true, 'still waiting for the worker');
  return q.text;
});

add('new', 'continued-after-ack', '"Continued" only once the worker publishes read_needed: not on the click, not while the request waits, not when it is consumed; a continued row takes no click', () => {
  const r = sim([task(LIVE, H(ID1)), { op: 'tick' }, { op: 'click', pid: LIVE, id: ID1 },
    { op: 'tick', label: 't1' }, { op: 'tick', label: 't2' }, { op: 'tick', label: 't3' },
    { op: 'consume', pid: LIVE, id: ID1 }, { op: 'tick', label: 'consumed' },
    task(LIVE, H(ID1, 1, 'read_needed')), { op: 'tick', label: 'acked' },
    { op: 'click', row: { pid: LIVE, id: ID1, generation: 1, state: 'read_needed' }, label: 'click-continued' }]);
  for (const l of ['t1', 't2', 't3', 'consumed']) {
    assert.notEqual(rowsAt(r, l)[0].shown, 'continued', `${l}: Continued before the worker said so`);
    assert.equal(rowsAt(r, l)[0].status, 'Waiting', l);
  }
  const done = rowsAt(r, 'acked')[0];
  assert.deepEqual([done.shown, done.status, done.note], ['continued', 'Continued', 'The AI reads the page again first']);
  assert.equal(at(r, 'acked').needsYou, false);
  assert.deepEqual(at(r, 'click-continued').requests, [], 'a request for a continued hand-off');
  return 'sending ×4 → continued on read_needed';
});

add('new', 'duplicate-click', 'a second click within 10 s writes nothing; unconfirmed after 10 s → "click again", and that click writes a new request', () => {
  const r = sim([task(LIVE, H(ID1)), { op: 'tick' }, { op: 'click', pid: LIVE, id: ID1, label: 'first' },
    { op: 'advance', ms: 2000 }, { op: 'click', pid: LIVE, id: ID1, label: 'second' },
    { op: 'advance', ms: 8500 }, { op: 'tick', advance: 0, label: 'late' },
    { op: 'click', pid: LIVE, id: ID1, label: 'again' }]);
  const name = `${LIVE}-${ID1}.json`;
  const first = reqText(at(r, 'first'), name);
  assert.ok(first);
  assert.equal(reqText(at(r, 'second'), name), first, 'the second click rewrote the request');
  assert.equal(rowsAt(r, 'second')[0].shown, 'sending');
  const late = rowsAt(r, 'late')[0];
  assert.deepEqual([late.shown, late.status, late.note], ['retry', 'Waiting', 'Not confirmed yet; you can click again']);
  const again = JSON.parse(reqText(at(r, 'again'), name));
  assert.equal(again.at, at(r, 'again').clock, 'the repeated click is a new request');
  assert.notEqual(again.at, JSON.parse(first).at);
  assert.equal(rowsAt(r, 'again')[0].shown, 'sending');
  return 'first, ignored, retry, rewritten';
});

add('new', 'button-press', "the production row view's own Continue button (its action closure, reached through the view's body): writes the request; pressed again within 10 s writes nothing; a continued row has no button", () => {
  const r = sim([task(LIVE, H(ID1)), task(LIVE2, H(ID2, 1, 'read_needed')), { op: 'tick' }, { op: 'advance', ms: 700, label: 'before' },
    { op: 'press', pid: LIVE, id: ID1, label: 'pressed' }, { op: 'advance', ms: 3000 }, { op: 'press', pid: LIVE, id: ID1, label: 'again' },
    { op: 'press', pid: LIVE2, id: ID2, label: 'continued' }]);
  const name = `${LIVE}-${ID1}.json`;
  assert.equal(at(r, 'pressed').buttons, 1, 'one button on a pending row');
  assert.equal(reqText(at(r, 'pressed'), name), JSON.stringify({ at: at(r, 'before').clock, generation: 1, handoffId: ID1 }), 'the button wrote no request');
  assert.equal(rowsAt(r, 'pressed').find(x => x.handoffId === ID1).shown, 'sending');
  assert.equal(reqText(at(r, 'again'), name), reqText(at(r, 'pressed'), name), 'a second press rewrote the request');
  assert.equal(at(r, 'continued').buttons, 0, 'a continued row offers Continue');
  assert.deepEqual(at(r, 'continued').requests.map(q => q.name), [name]);
  return 'pressed → request; again → nothing; continued → no button';
});

add('new', 'publish-boundary', 'a request is published only by the rename: just before it the final path does not exist (or still holds the previous request, whole) and the complete request is in a temporary file beside it', () => {
  const r = sim([task(LIVE, H(ID1)), { op: 'tick' }, { op: 'click', pid: LIVE, id: ID1, label: 'first' },
    { op: 'advance', ms: 11_000 }, { op: 'click', pid: LIVE, id: ID1, label: 'second' }]);
  const name = `${LIVE}-${ID1}.json`;
  const first = reqText(at(r, 'first'), name), second = reqText(at(r, 'second'), name);
  assert.ok(first && second && first !== second);
  const b = at(r, 'second').boundary;
  assert.equal(b.length, 2, `${b.length} publications observed for 2 writes`);
  assert.equal(b[0].final, null, 'the request was visible at its final path before the rename');
  assert.equal(b[0].tmp, first, 'the temporary file did not hold the whole request');
  assert.match(b[0].tmpName, new RegExp(`^${name.replace(/[.]/g, '\\.')}\\.[0-9A-F-]{36}\\.tmp$`));
  assert.equal(b[1].final, first, 'the previous request was not intact until the rename');
  assert.equal(b[1].tmp, second);
  assert.deepEqual(at(r, 'second').requests.map(q => q.name), [name], 'a temporary file was left');
  return 'absent → renamed; previous intact → renamed';
});

/* ------------------------------------------------------------------ 4. stale rows */

add('new', 'stale-generation', 'a click on a row whose generation (or id or worker) changed writes nothing and says so; the current row replaces it and its click carries the new generation', () => {
  const r = sim([task(LIVE, H(ID1, 1)), { op: 'tick', label: 'g1' },
    task(LIVE, H(ID1, 2)),                                                   // renewed; the panel still shows generation 1
    { op: 'click', row: { pid: LIVE, id: ID1, generation: 1 }, label: 'stale' },
    { op: 'click', row: { pid: LIVE, id: ID2, generation: 2 }, label: 'other-id' },
    { op: 'click', row: { pid: LIVE2, id: ID1, generation: 2 }, label: 'other-worker' },
    { op: 'click', pid: LIVE, id: ID1, label: 'current' }]);
  assert.equal(rowsAt(r, 'g1')[0].generation, 1);
  for (const l of ['stale', 'other-id', 'other-worker']) assert.deepEqual(at(r, l).requests, [], `${l}: a request was written`);
  assert.match(at(r, 'stale').notes[String(LIVE)] ?? '', /changed/);
  assert.deepEqual(rowsAt(r, 'stale').map(x => [x.generation, x.shown]), [[2, 'waiting']], 'the old row is gone, the new one waits');
  assert.equal(rowsAt(r, 'stale')[0].note, at(r, 'stale').notes[String(LIVE)], 'the note shows on the current row');
  const q = JSON.parse(reqText(at(r, 'current'), `${LIVE}-${ID1}.json`));
  assert.equal(q.generation, 2);
  assert.equal(at(r, 'current').notes[String(LIVE)], undefined, 'the note goes once a click is taken');
  return 'stale ×3 refused, generation 2 sent';
});

add('new', 'worker-gone', "a worker that exits: a click on its row before the next tick writes nothing (its file is still there), the row disappears, its requests are swept; a live worker's request and other files stay", () => {
  // The stand-in worker is a `sleep` that ends by itself (CONT7P_SLEEPER_SECONDS, default 3: rerun.sh's fault injection),
  // started by a shell run through child() and reparented to launchd, which reaps it; nothing here signals it. The sim
  // records after every step whether it is alive: one that ended too early or not at all is INFRA, never a result (ruling r3).
  const DEAD = deadPid();
  const env = process.env.CONT7P_SLEEPER_SECONDS ?? '3';
  const seconds = /^[0-9]{1,2}$/.test(env) ? env : '3';
  const sleeper = Number(child('/bin/sh', ['-c', `sleep ${seconds} </dev/null >/dev/null 2>&1 & echo $!`], { encoding: 'utf8', timeout: 10_000 }).stdout.trim());
  if (!(sleeper > 0)) throw new HarnessError('INFRA', 'the stand-in worker did not start');
  const left = `${sleeper}-hand0098-left.json`;
  const r = sim([task(sleeper, H(ID1)), task(LIVE, H(ID2)), { op: 'tick', label: 'both' }, { op: 'click', pid: LIVE, id: ID2 },
    { op: 'waitDead', pid: sleeper, ms: 8000, label: 'died' },
    { op: 'click', row: { pid: sleeper, id: ID1, generation: 1 }, label: 'dead-click' },   // the row as the panel still shows it
    { op: 'tick', label: 'gone' },
    { op: 'click', row: { pid: sleeper, id: ID1, generation: 1 }, label: 'late-click' }], {
    watch: [sleeper],
    before: dir => {
      mkdirSync(reqDirOf(dir), { recursive: true, mode: 0o700 });
      writeFileSync(path.join(reqDirOf(dir), `${DEAD}-hand0099-dead.json`), '{}');
      writeFileSync(path.join(reqDirOf(dir), `${DEAD}-hand0099-dead.json.0A1B.tmp`), '{');
      writeFileSync(path.join(reqDirOf(dir), left), '{}');            // a request the sleeper has not read yet
      writeFileSync(path.join(reqDirOf(dir), 'README.txt'), 'not a request');
    } });
  // the stand-in's own course first: classified, never a FAIL
  const alive = l => at(r, l).alive[String(sleeper)];
  if (alive('both') !== true) throw new HarnessError('INFRA', `the stand-in worker ${sleeper} ended before the scenario reached it`);
  if (alive('died') !== false) throw new HarnessError('INFRA', `the stand-in worker ${sleeper} did not end within 8 s`);
  const names = l => at(r, l).requests.map(q => q.name).sort();
  assert.deepEqual(rowsAt(r, 'both').map(x => x.pid).sort(), [LIVE, sleeper].sort());
  assert.deepEqual(names('both'), [left, 'README.txt'].sort(), "a gone worker's request and temporary are swept, a live one's kept");
  assert.equal(existsSync(path.join(reqDirOf(r.dir), `${sleeper}-${ID1}.json`)), false, 'a click for a gone worker wrote a request');
  assert.equal(names('dead-click').includes(`${sleeper}-${ID1}.json`), false, 'a click for a gone worker wrote a request');
  assert.deepEqual(rowsAt(r, 'dead-click').map(x => x.pid), [LIVE], 'the gone worker kept its row after the click');
  assert.deepEqual(rowsAt(r, 'gone').map(x => x.pid), [LIVE], 'the gone worker still has a row');
  assert.deepEqual(names('gone'), [`${LIVE}-${ID2}.json`, 'README.txt'].sort(), 'sweep after the worker died');
  assert.deepEqual(names('late-click'), [`${LIVE}-${ID2}.json`, 'README.txt'].sort(), 'a click for a gone worker wrote');
  assert.equal(at(r, 'gone').tasks.includes(sleeper), false);
  return `worker ${sleeper} gone: no request, row, leftover request or task file`;
});

add('new', 'ended', 'the hand-off ends (no `handoff` in the file, or the file gone): the row, its "sent" mark and its focus go; a new hand-off starts fresh', () => {
  const r = sim([task(LIVE, H(ID1)), { op: 'tick' }, { op: 'toastClick', pid: LIVE, id: ID1, label: 'focused' },
    { op: 'click', pid: LIVE, id: ID1 }, task(LIVE, undefined), { op: 'tick', label: 'ended' },
    task(LIVE, H(ID1)), { op: 'tick', label: 'again' }, { op: 'rmTask', pid: LIVE }, { op: 'tick', label: 'nofile' }]);
  assert.equal(at(r, 'focused').focus, `${LIVE}:${ID1}:1`);
  assert.deepEqual(rowsAt(r, 'ended'), []);
  assert.equal(at(r, 'ended').focus, null);
  assert.equal(at(r, 'ended').needsYou, false);
  assert.equal(rowsAt(r, 'again')[0].shown, 'waiting', 'the old click carried over to a new hand-off');
  assert.deepEqual(rowsAt(r, 'nofile'), []);
  return 'ended, fresh, file gone';
});

add('new', 'request-safety', 'the request folder must be a real directory (a link or a file there: nothing written, a note); a link at the request path is replaced, never followed', () => {
  const victim = n => path.join(TMP, `victim-${n}`);
  const linkDir = sim([task(LIVE, H(ID1)), { op: 'tick' }, { op: 'click', pid: LIVE, id: ID1, label: 'c' }], { before: dir => {
    mkdirSync(victim('dir'), { recursive: true }); mkdirSync(supportOf(dir), { recursive: true }); symlinkSync(victim('dir'), reqDirOf(dir));
  } });
  assert.deepEqual(readdirSync(victim('dir')), [], 'written through a linked folder');
  assert.match(at(linkDir, 'c').notes[String(LIVE)] ?? '', /did not reach/);
  assert.equal(rowsAt(linkDir, 'c')[0].shown, 'waiting');
  const fileDir = sim([task(LIVE, H(ID1)), { op: 'tick' }, { op: 'click', pid: LIVE, id: ID1, label: 'c' }], { before: dir => {
    mkdirSync(supportOf(dir), { recursive: true }); writeFileSync(reqDirOf(dir), 'a file');
  } });
  assert.match(at(fileDir, 'c').notes[String(LIVE)] ?? '', /did not reach/);
  assert.equal(readFileSync(reqDirOf(fileDir.dir), 'utf8'), 'a file');
  writeFileSync(victim('file'), 'victim');
  const linkFile = sim([task(LIVE, H(ID1)), { op: 'tick' }, { op: 'click', pid: LIVE, id: ID1, label: 'c' }], { before: dir => {
    mkdirSync(reqDirOf(dir), { recursive: true, mode: 0o700 }); symlinkSync(victim('file'), path.join(reqDirOf(dir), `${LIVE}-${ID1}.json`));
  } });
  assert.equal(readFileSync(victim('file'), 'utf8'), 'victim', 'the link was followed');
  const p = path.join(reqDirOf(linkFile.dir), `${LIVE}-${ID1}.json`);
  assert.ok(lstatSync(p).isFile(), 'the link is still there');
  assert.equal(JSON.parse(readFileSync(p, 'utf8')).handoffId, ID1);
  return 'linked folder, file as folder, linked request';
});

/* ------------------------------------------------------------------ 5. opening the row */

add('new', 'open-request', "open-gui.json {at, pid, handoffId} (`--open-handoff` to a running panel) asks for that row's toast — no window; {at} opens the window; an old or repeated request does nothing; the toast's click opens the window at the row", () => {
  const stale = sim([task(LIVE, H(ID1)), { op: 'open', pid: LIVE, handoffId: ID1, ago: 20_000 }, { op: 'tick', label: 'stale' }]);
  assert.deepEqual([at(stale, 'stale').opened, at(stale, 'stale').handoffOpen], [[], null], 'a request older than 10 s');
  const r = sim([task(LIVE, H(ID1)), task(LIVE2, [H(ID2), H(ID3)]), { op: 'tick' },
    { op: 'open', pid: LIVE2, handoffId: ID3, ago: 900 }, { op: 'tick', label: 'row' }, { op: 'consumeOpen' }, { op: 'tick', label: 'repeat' },
    { op: 'open', ago: 600 }, { op: 'tick', label: 'plain' },
    { op: 'open', pid: LIVE, handoffId: 'bad/id', ago: 300 }, { op: 'tick', label: 'bad-id' }, { op: 'consumeOpen' },
    { op: 'open', pid: 'x', ago: 100 }, { op: 'tick', label: 'bad-pid' },
    { op: 'toastClick', pid: LIVE2, id: ID3, label: 'clicked' }]);
  assert.deepEqual(at(r, 'row').handoffOpen, { pid: LIVE2, handoffId: ID3 });
  assert.deepEqual(at(r, 'row').opened, [], 'a hand-off request opened the window (the toast is non-activating)');
  assert.equal(at(r, 'repeat').handoffOpen, null, 'the same request applied twice');
  assert.deepEqual(at(r, 'plain').opened, [null]);
  assert.deepEqual(at(r, 'bad-id').handoffOpen, { pid: LIVE, handoffId: null }, "an invalid id: the session's row");
  assert.deepEqual([at(r, 'bad-pid').opened, at(r, 'bad-pid').handoffOpen], [[null, null], null], 'an invalid pid: the plain window');
  assert.deepEqual(at(r, 'clicked').opened, [null, null, LIVE2]);
  assert.equal(at(r, 'clicked').focus, `${LIVE2}:${ID3}:1`);
  assert.deepEqual(rowsAt(r, 'clicked').filter(x => x.focused).map(x => x.handoffId), [ID3]);
  return 'row request, plain, invalid id, invalid pid, toast click; stale and repeated ignored';
});

add('new', 'open-handoff-cli', '`cbmenu --open-handoff <pid> <id>` with a panel running (the binary): writes the request the panel turns into that row\'s toast and exits; invalid arguments write nothing; `--gui` keeps its plain request', () => {
  requireSim();
  const dir = fresh('cli');
  // "a panel runs": this live process. Written before any run, so this binary never starts a panel (the cold start, which
  // would, is the `cold-start` probe's).
  mkdirSync(path.join(dir, 'cache'), { recursive: true });
  const pidFile = path.join(dir, 'cache', 'menubar.pid');
  writeFileSync(pidFile, String(LIVE));
  const run = (...a) => child(CBMENU, a, { encoding: 'utf8', timeout: 20_000, env: envFor(dir) }, { allowExit: true });
  const gui = path.join(dir, 'cache', 'open-gui.json');
  for (const bad of [['--open-handoff', String(LIVE), 'bad/id'], ['--open-handoff', '0', ID1], ['--open-handoff', String(LIVE)]]) {
    const b = run(...bad);
    assert.equal(b.status, 2, bad.join(' '));
    assert.match(b.stdout, /usage/);
    assert.equal(existsSync(gui), false, bad.join(' '));
  }
  const ok = run('--open-handoff', String(LIVE2), ID2);
  assert.equal(ok.status, 0, ok.stdout);
  assert.deepEqual(JSON.parse(ok.stdout), { ok: true, panel: LIVE });
  const req = JSON.parse(readFileSync(gui, 'utf8'));
  assert.deepEqual(Object.keys(req).sort(), ['at', 'handoffId', 'pid']);
  assert.deepEqual([req.pid, req.handoffId], [LIVE2, ID2]);
  assert.equal(readFileSync(pidFile, 'utf8'), String(LIVE), 'a second panel took over');
  const r = sim([task(LIVE2, [H(ID1), H(ID2)]), { op: 'tick', label: 'requested' }], { dir });
  assert.deepEqual(at(r, 'requested').handoffOpen, { pid: LIVE2, handoffId: ID2 });
  assert.deepEqual(at(r, 'requested').opened, []);
  const plain = run('--gui');
  assert.equal(plain.status, 0);
  assert.deepEqual(Object.keys(JSON.parse(readFileSync(gui, 'utf8'))), ['at'], '--gui with a panel running');
  return 'invalid ×3 refused; request → that row asked for; --gui unchanged';
});

add('new', 'cold-start', "`--open-handoff` with no panel running: the production startup (main's tail, compiled against stand-ins: no window, no status item) becomes the one panel and shows that row's toast; with one running it only writes the request", () => {
  const src = readFileSync(path.join(ROOT, 'src', 'menubar.swift'), 'utf8');
  const ctl = src.slice(src.indexOf('final class Controller:'));
  const mainFrom = src.indexOf('        // CONT7-PANEL (ruling r1 A1)'), mainTo = src.indexOf('        app.run()\n', mainFrom);
  assert.ok(mainFrom > 0 && mainTo > mainFrom, "production startup section missing: main's --open-handoff and startup");
  const tail = src.slice(mainFrom, mainTo + '        app.run()\n'.length);
  const dir = path.join(TMP, 'cold'); mkdirSync(dir, { recursive: true });
  const swift = path.join(dir, 'probe.swift'), exe = path.join(dir, 'probe');
  writeFileSync(swift, `import Foundation
let dir = CommandLine.arguments[1]
let argv = Array(CommandLine.arguments.dropFirst(2))
let BASE = dir
let PID_FILE = dir + "/menubar.pid"
var events: [String] = []
func nowMs() -> Double { (Date().timeIntervalSince1970 * 1000).rounded() }
${block(src, '\nfunc alive(_ pid: Int32) -> Bool')}
${block(src, 'func writeJSON(_ path: String')}
${block(src, 'func validHandoffId(_ s: String) -> Bool {')}
${block(src, 'func runningPanelPid() -> Int32? {')}
let HANDOFF_OPEN_MS = 10_000.0
struct Settings { var notify = ProcessInfo.processInfo.environment["PROBE_NOTIFY"] != "0" }
struct AgentTask { let id: Int32; var alert: String? = nil; var alertToken: String? = nil }
struct HandoffRow { let id: String; let pid: Int32; let handoffId: String; let state: String }
final class ProbeOnboarding { var shouldAutoPresent = false }
final class Model {
    let onboarding = ProbeOnboarding()
    var attentionTasks: [AgentTask] = []
    var handoffs: [HandoffRow] = []
    var settings = Settings()
    var handoffFocus: String? = nil
    var handoffOpen: (pid: Int32, handoffId: String?, at: Double)? = nil
    var handoffClock: () -> Double = { nowMs() }
    init(live: Bool) {
        events.append("model:\\(live)")
        // what the live model's first tick reads from the workers' task-state files
        if let d = FileManager.default.contents(atPath: dir + "/rows.json"), let a = (try? JSONSerialization.jsonObject(with: d)) as? [[String: Any]] {
            handoffs = a.map { HandoffRow(id: "\\(($0["pid"] as! NSNumber).intValue):\\($0["handoffId"] as! String):1", pid: Int32(($0["pid"] as! NSNumber).intValue),
                                          handoffId: $0["handoffId"] as! String, state: $0["state"] as! String) }
        }
    }
    func prepareForExit() {}
    func toastTask(_ row: HandoffRow) -> AgentTask { AgentTask(id: row.pid) }
    func openHandoff(pid: Int32, handoffId: String? = nil) { events.append("window:\\(pid)") }
}
final class HandoffToast {
    let task: AgentTask
    var isVisible = false
    init(model: Model, task: AgentTask, open: @escaping () -> Void) { self.task = task; events.append("toast:\\(task.id)") }
    func orderOut(_ sender: Any?) { isVisible = false; events.append("close:\\(task.id)") }
    func orderFrontRegardless() { isVisible = true }
}
enum ProbePolicy { case accessory }
final class Controller {
    let model: Model
    var toast: HandoffToast?
    var toastKey: String?
    var seenAlerts = Set<String>()
    init(model: Model) { self.model = model; events.append("controller") }
    func showConversations(_ pid: Int32? = nil) { events.append("conversations") }
    func showOnboarding() { events.append("onboarding") }
${block(ctl, '    func showNewAlert() {')}
${block(ctl, '    private func presentToast(')}
}
var controller: Controller?
var sources: [DispatchSourceSignal] = []
final class ProbeApp {
    var delegate: Controller?
    func setActivationPolicy(_ p: ProbePolicy) { events.append("accessory") }
    func run() -> Never {
        events.append("run")
        controller?.showNewAlert()   // the run loop's first model change (Controller.init's objectWillChange sink)
        let o: [String: Any] = ["events": events, "pidFile": (try? String(contentsOfFile: PID_FILE, encoding: .utf8)) ?? NSNull(),
                                "focus": controller?.model.handoffFocus ?? NSNull(), "waiting": controller?.model.handoffOpen.map { Int($0.pid) } ?? NSNull()]
        print(String(decoding: try! JSONSerialization.data(withJSONObject: o), as: UTF8.self))
        exit(0)
    }
}
let app = ProbeApp()
let openConversations = argv.contains("--gui")
${tail}`);
  child(SWIFTC, ['-o', exe, swift], { timeout: 300_000, encoding: 'utf8', env: { PATH: '/usr/bin:/bin', HOME: dir, TMPDIR: dir + '/' } }, { infra: true });
  let k = 0;
  const scene = ({ rows = [], pidFile = null, args, notify = true }) => {
    const d = path.join(dir, `s${++k}`); mkdirSync(d);
    writeFileSync(path.join(d, 'rows.json'), JSON.stringify(rows));
    if (pidFile != null) writeFileSync(path.join(d, 'menubar.pid'), String(pidFile));
    const r = child(exe, [d, ...args], { encoding: 'utf8', timeout: 20_000, env: { PATH: '/usr/bin:/bin', HOME: d, TMPDIR: d + '/', PROBE_NOTIFY: notify ? '1' : '0' } }, { allowExit: true });
    const gui = path.join(d, 'open-gui.json');
    return { r, out: r.status === 0 && r.stdout.trim().startsWith('{"') ? JSON.parse(r.stdout) : null, gui: existsSync(gui) ? JSON.parse(readFileSync(gui, 'utf8')) : null };
  };
  const ROW = { pid: 4242, handoffId: 'hand4242-aaaa', state: 'pending' };
  const OPEN = ['--open-handoff', '4242', 'hand4242-aaaa'];
  // cold, notifications off: only the explicit request can show the toast
  const c = scene({ rows: [ROW], args: OPEN, notify: false });
  assert.equal(c.r.status, 0, c.r.stdout + c.r.stderr);
  const ev = c.out.events;
  assert.deepEqual(ev.filter(e => /^(model|controller|run|toast)/.test(e)), ['model:true', 'controller', 'run', 'toast:4242'], ev.join(' '));
  assert.equal(c.out.pidFile, String(c.r.pid), 'this process did not become the panel');
  assert.equal(c.out.focus, '4242:hand4242-aaaa:1');
  assert.equal(c.out.waiting, null);
  assert.equal(c.gui, null, 'a cold start wrote a request instead of showing the row');
  // cold, notifications on: one toast (the request does not pop it twice)
  const on = scene({ rows: [ROW], args: OPEN });
  assert.deepEqual(on.out.events.filter(e => e.startsWith('toast:')), ['toast:4242']);
  assert.equal(on.out.focus, '4242:hand4242-aaaa:1');
  // cold, the row not published yet: the panel runs and keeps looking (no toast yet)
  const late = scene({ rows: [], args: OPEN });
  assert.deepEqual(late.out.events.filter(e => e.startsWith('toast:')), []);
  assert.equal(late.out.waiting, 4242);
  // a panel runs: only the request, this process exits before any startup
  const run = scene({ rows: [ROW], pidFile: LIVE, args: OPEN });
  assert.equal(run.r.status, 0);
  assert.deepEqual(JSON.parse(run.r.stdout), { ok: true, panel: LIVE });
  assert.deepEqual([run.gui?.pid, run.gui?.handoffId], [4242, 'hand4242-aaaa']);
  // a plain start and a plain --gui are unchanged; an invalid request starts nothing
  const plain = scene({ rows: [ROW], args: [], notify: false });
  assert.deepEqual([plain.out.events.filter(e => e.startsWith('toast:')), plain.out.focus, plain.out.waiting], [[], null, null]);
  const gui = scene({ rows: [], pidFile: LIVE, args: ['--gui'] });
  assert.deepEqual(Object.keys(gui.gui ?? {}), ['at']);
  const bad = scene({ rows: [ROW], args: ['--open-handoff', '4242', '../x'] });
  assert.equal(bad.r.status, 2);
  assert.equal(existsSync(path.join(dir, `s${k}`, 'menubar.pid')), false, 'an invalid request started the panel');
  return 'cold (notify off/on, row late), running, plain, --gui, invalid';
});

/* ------------------------------------------------------------------ 6. the toast (production Controller code, stand-ins) */

function block(source, marker) {
  const start = source.indexOf(marker);
  assert.ok(start >= 0, `production section missing: ${marker}`);
  assert.equal(source.indexOf(marker, start + 1), -1, `production section not unique: ${marker}`);
  let depth = 0;
  for (let i = source.indexOf('{', start); i < source.length; i++) {
    if (source[i] === '{') depth++;
    if (source[i] === '}' && --depth === 0) return source.slice(start, i + 1);
  }
  throw new Error(`unclosed: ${marker}`);
}
add('new', 'toast', 'the toast: a pending hand-off pops it (also with no page alert), keeps it through Continued, closes it when the hand-off ends; its click opens the row; an --open-handoff request shows that row whatever the notification setting, also after 「稍后」 hid it', () => {
  const src = readFileSync(path.join(ROOT, 'src', 'menubar.swift'), 'utf8');
  const ctl = src.slice(src.indexOf('final class Controller:'));
  const show = block(ctl, '    func showNewAlert() {'), present = block(ctl, '    private func presentToast(');
  const dir = path.join(TMP, 'toast'); mkdirSync(dir, { recursive: true });
  const swift = path.join(dir, 'probe.swift'), exe = path.join(dir, 'probe');
  writeFileSync(swift, `import Foundation
var log: [String] = []
struct Settings { var notify = true }
struct AgentTask { let id: Int32; var alert: String? = nil; var alertToken: String? = nil }
struct HandoffRow { let id: String; let pid: Int32; let handoffId: String; let state: String }
var clock = 1_000_000.0
let HANDOFF_OPEN_MS = 10_000.0
final class Model {
    var attentionTasks: [AgentTask] = []
    var handoffs: [HandoffRow] = []
    var settings = Settings()
    var handoffFocus: String? = nil
    var handoffOpen: (pid: Int32, handoffId: String?, at: Double)? = nil
    var handoffClock: () -> Double = { clock }
    func toastTask(_ row: HandoffRow) -> AgentTask { AgentTask(id: row.pid) }
    func openHandoff(pid: Int32, handoffId: String? = nil) { log.append("open:\\(pid):\\(handoffId ?? "-")") }
}
final class HandoffToast {
    let task: AgentTask, open: () -> Void
    var isVisible = false
    init(model: Model, task: AgentTask, open: @escaping () -> Void) { self.task = task; self.open = open; log.append("show:\\(task.id)") }
    func orderOut(_ sender: Any?) { isVisible = false; log.append("close:\\(task.id)") }
    func orderFrontRegardless() { isVisible = true }
}
final class Controller {
    let model = Model()
    var toast: HandoffToast?
    var toastKey: String?
    var seenAlerts = Set<String>()
    func showConversations(_ pid: Int32? = nil) { log.append("conversations:\\(pid ?? -1)") }
${show}
${present}
}
let steps = try! JSONSerialization.jsonObject(with: FileManager.default.contents(atPath: CommandLine.arguments[1])!) as! [[String: Any]]
let c = Controller()
var out: [[String: Any]] = []
let i32 = { (v: Any?) in Int32((v as! NSNumber).intValue) }
for s in steps {
    log = []
    if let a = s["alerts"] as? [[String: Any]] { c.model.attentionTasks = a.map { AgentTask(id: i32($0["id"]), alert: $0["alert"] as? String, alertToken: $0["token"] as? String) } }
    if let h = s["handoffs"] as? [[String: Any]] {
        c.model.handoffs = h.map { HandoffRow(id: "\\(i32($0["pid"])):\\($0["handoffId"] as! String):\\(($0["generation"] as! NSNumber).intValue)", pid: i32($0["pid"]), handoffId: $0["handoffId"] as! String, state: $0["state"] as! String) }
    }
    if let n = s["notify"] as? Bool { c.model.settings.notify = n }
    if let a = s["advance"] as? NSNumber { clock += a.doubleValue }
    if let o = s["open"] as? [String: Any] { c.model.handoffOpen = (i32(o["pid"]), o["handoffId"] as? String, clock) }   // --open-handoff's request
    if s["dismiss"] as? Bool == true { c.toast?.orderOut(nil) }   // 「稍后 / Later」: HandoffToastView's dismiss hides the panel
    else if s["click"] as? Bool == true { c.toast?.open() } else { c.showNewAlert() }
    out.append(["log": log, "focus": c.model.handoffFocus ?? "-", "waiting": c.model.handoffOpen.map { Int($0.pid) } ?? 0])
}
print(String(decoding: try! JSONSerialization.data(withJSONObject: out), as: UTF8.self))
`);
  child(SWIFTC, ['-o', exe, swift], { timeout: 300_000, encoding: 'utf8', env: { PATH: '/usr/bin:/bin', HOME: dir, TMPDIR: dir + '/' } }, { infra: true });
  const hf = (pid, state = 'pending', generation = 1) => ({ pid, handoffId: `hand00${pid}-aaaa`, generation, state });
  const A = id => ({ id, alert: 'needs you', token: `t${id}` });
  const steps = [
    /* 0 */ { alerts: [A(7)], handoffs: [] }, /* 1 */ {}, /* 2 */ { alerts: [] },
    /* 3 */ { handoffs: [hf(8)] }, /* 4 */ {}, /* 5 */ { handoffs: [hf(8, 'read_needed')] }, /* 6 */ { handoffs: [] },
    /* 7 */ { alerts: [A(9)], handoffs: [hf(9)] }, /* 8 */ { alerts: [] }, /* 9 */ { click: true }, /* 10 */ { handoffs: [] },
    /* 11 */ { handoffs: [hf(10, 'read_needed')] }, /* 12 */ { handoffs: [] },
    /* 13 */ { notify: false, handoffs: [hf(11)] }, /* 14 */ { notify: true }, /* 15 */ { handoffs: [] },
    /* 16 */ { handoffs: [hf(12)] }, /* 17 */ { handoffs: [hf(12, 'pending', 2)] },
    /* 18 */ { alerts: [A(13)], handoffs: [] }, /* 19 */ { click: true },
    // --open-handoff (ruling r1 A1): the requested row's toast and focus, whatever the notification setting; a row published
    // later is shown when it appears; a request older than 10 s lapses
    /* 20 */ { alerts: [], handoffs: [hf(14)] }, /* 21 */ { open: { pid: 14, handoffId: 'hand0014-aaaa' } },
    /* 22 */ { notify: false, handoffs: [hf(14), hf(15)] }, /* 23 */ { open: { pid: 15, handoffId: 'hand0015-aaaa' } },
    /* 24 */ { open: { pid: 16, handoffId: 'hand0016-aaaa' } }, /* 25 */ { handoffs: [hf(14), hf(15), hf(16)] },
    /* 26 */ { open: { pid: 17, handoffId: 'hand0017-aaaa' } }, /* 27 */ { advance: 11_000 }, /* 28 */ { handoffs: [hf(14), hf(15), hf(16), hf(17)] },
    /* 29 */ { click: true },
    // ruling r2 A1: hidden with 「稍后」, then asked for again → shown again; asked for while on screen → left as it is
    /* 30 */ { dismiss: true }, /* 31 */ { open: { pid: 16, handoffId: 'hand0016-aaaa' } }, /* 32 */ { open: { pid: 16, handoffId: 'hand0016-aaaa' } },
    /* 33 */ {}];
  writeFileSync(path.join(dir, 'steps.json'), JSON.stringify(steps));
  const out = JSON.parse(child(exe, [path.join(dir, 'steps.json')], { encoding: 'utf8', timeout: 20_000 }).stdout);
  const got = out.map(x => x.log);
  const want = [['show:7'], [], ['close:7'],
    ['show:8'], [], [], ['close:8'],
    ['show:9', 'close:9', 'show:9'], [], ['open:9:hand009-aaaa'], ['close:9'],
    [], [],
    [], [], [],
    ['show:12'], ['close:12', 'show:12'],
    ['close:12', 'show:13'], ['open:13:-'],
    ['close:13', 'show:14'], [],
    [], ['close:14', 'show:15'],
    [], ['close:15', 'show:16'],
    [], [], [],
    ['open:16:hand0016-aaaa'],
    ['close:16'], ['close:16', 'show:16'], [],
    []];
  assert.deepEqual(got, want);
  const fw = i => `${out[i].focus}|${out[i].waiting}`;
  assert.deepEqual([21, 23, 24, 25, 26, 27, 28].map(fw),
    ['14:hand0014-aaaa:1|0', '15:hand0015-aaaa:1|0', '15:hand0015-aaaa:1|16', '16:hand0016-aaaa:1|0', '16:hand0016-aaaa:1|17',
     '16:hand0016-aaaa:1|0', '16:hand0016-aaaa:1|0']);
  return `${steps.length} steps as expected`;
});

/* ------------------------------------------------------------------ 7. offscreen pictures (zh / en) */

function ocr(png) {
  const run = () => child(CGEVENT, ['ocr', png, '--langs', 'zh-Hans,en-US'], { encoding: 'utf8', timeout: 120_000, env: { PATH: '/usr/bin:/bin', HOME: TMP, TMPDIR: TMP + '/' } });
  let r;
  try { r = run(); }
  catch (e) {
    // The OCR (Vision) can stall while the Mac is busy (TODO.md: OCR occasional timeouts): one more try, said in the log;
    // a second timeout stays a TIMEOUT line (exit 124), never a result.
    if (e?.harness !== 'TIMEOUT') throw e;
    console.log(`  note: cgevent ocr ran past its time on ${path.basename(png)}; tried once more`);
    r = run();
  }
  return JSON.parse(r.stdout).lines.map(l => l.text).join('\n').replace(/\bAl\b/g, 'AI');
}
function shot(kind, name, lang, args) {
  requireSim();
  const dir = fresh('snap');
  const out = path.join(dir, `${name}-${lang}.png`);
  const flag = kind === 'toast' ? '--snapshot-toast' : kind === 'gui' ? '--snapshot-gui' : '--snapshot';
  const extra = kind === 'panel' ? ['--habits', 'none', '--page', 'status'] : [];
  const r = child(CBMENU, [flag, out, ...extra, ...args], { encoding: 'utf8', timeout: 60_000, env: envFor(dir, lang) });
  if (SNAP_DIR) { mkdirSync(SNAP_DIR, { recursive: true }); copyFileSync(out, path.join(SNAP_DIR, `${name}-${lang}.png`)); }
  assert.ok(statSync(out).size > 10_000, `${name}-${lang}: no picture`);
  const info = kind === 'gui' ? null : JSON.parse(r.stdout);
  return { text: ocr(out), info };
}
const flat = t => t.replace(/\s+/g, '');
/** How often the word on the button shows (the panel's hint line says it once more). */
const hasButton = t => (t.match(/\bContinue\b(?!d)/g) ?? []).length;
const hasButtonZh = t => flat(t).replace(/已继续/g, '').split('继续').length - 1;
add('new', 'snapshots', 'the panel row, the toast and the MyChrome window render Continue / Waiting / Continued and the tab in English and Chinese', () => {
  const sizes = [];
  const p = shot('panel', 'panel', 'en', ['--handoffs', 'demo']);
  assert.equal(p.info.w, 360);
  // two pending rows → two buttons, plus the hint line; the continued row has none
  assert.equal(hasButton(p.text), 3, `panel-en: ${hasButton(p.text)} × Continue, want 2 buttons + the hint:\n${p.text}`);
  for (const w of ['Handed to you', 'Waiting', 'Continued', 'Tab 12', 'Tab 31', 'Claude Code', 'Needs your attention', 'waiting for the AI', 'The AI reads the page again first', 'When you are done on the page']) {
    assert.ok(p.text.includes(w), `panel-en lacks "${w}":\n${p.text}`);
  }
  assert.equal(/[一-鿿]/.test(p.text), false, `panel-en shows Chinese:\n${p.text}`);
  const pz = shot('panel', 'panel', 'zh', ['--handoffs', 'demo']);
  assert.equal(pz.info.w, 360);
  // the OCR drops or swaps a Chinese glyph now and then (的, 签 → 笠): titles by their first characters, the tab by its number
  for (const w of ['交给你', '等待中', '已继续', '需要你处理一下', '已发送', '处理完页面后点']) assert.ok(flat(pz.text).includes(w), `panel-zh lacks "${w}":\n${pz.text}`);
  assert.match(flat(pz.text), /标.12/, pz.text);
  assert.ok(hasButtonZh(pz.text) >= 3, `panel-zh lacks the two 继续 buttons:\n${pz.text}`);
  const plain = shot('panel', 'panel-none', 'en', []);
  assert.equal(plain.text.includes('Handed to you'), false, 'a section with no hand-off');
  sizes.push(`panel ${p.info.h}/${pz.info.h}`);
  const t = shot('toast', 'toast', 'en', []);
  assert.equal(t.info.w, 370);
  for (const w of ['needs you', 'Please sign in', 'Tab 10', 'Waiting', 'View session', 'Go handle it']) assert.ok(t.text.includes(w), `toast-en lacks "${w}":\n${t.text}`);
  assert.equal(hasButton(t.text), 1, `toast-en: ${hasButton(t.text)} × Continue, want the one button:\n${t.text}`);
  const tz = shot('toast', 'toast', 'zh', []);
  for (const w of ['需要你', '等待中', '查看会话', '去处理']) assert.ok(flat(tz.text).includes(w), `toast-zh lacks "${w}":\n${tz.text}`);
  assert.match(flat(tz.text), /标.10/, tz.text);
  assert.ok(hasButtonZh(tz.text) >= 1, `toast-zh has no 继续 button:\n${tz.text}`);
  const tc = shot('toast', 'toast-continued', 'en', ['--state', 'continued']);
  assert.ok(tc.text.includes('Continued'), tc.text);
  assert.equal(hasButton(tc.text), 0, `a continued toast still offers Continue:\n${tc.text}`);
  const tn = shot('toast', 'toast-no-alert', 'en', ['--no-alert', '--state', 'sending']);
  for (const w of ['The page is yours', 'waiting for the AI']) assert.ok(tn.text.includes(w), `toast without an alert lacks "${w}":\n${tn.text}`);
  sizes.push(`toast ${t.info.h}`);
  const g = shot('gui', 'window', 'en', ['--handoff']);
  for (const w of ['Tab 10', 'Waiting', 'When you are done on the page', 'Go handle it']) assert.ok(g.text.includes(w), `window lacks "${w}":\n${g.text}`);
  assert.equal(hasButton(g.text), 2, `window: ${hasButton(g.text)} × Continue, want the button + the hint:\n${g.text}`);
  const gz = shot('gui', 'window', 'zh', ['--handoff']);
  for (const w of ['等待中', '处理完页面后点', '去处理']) assert.ok(flat(gz.text).includes(w), `window-zh lacks "${w}":\n${gz.text}`);
  assert.match(flat(gz.text), /标.10/, gz.text);
  assert.ok(hasButtonZh(gz.text) >= 2, `window-zh lacks the 继续 button:\n${gz.text}`);
  assert.equal(/\bContinue\b|Waiting|Go handle it/.test(gz.text), false, `window-zh shows English:\n${gz.text}`);
  return sizes.join(', ');
});

/* ------------------------------------------------------------------ run */

let failed = 0, harness = 0, infra = 0, ran = 0;
for (const c of cases) {
  if (ONLY && !ONLY.includes(c.name)) continue;
  ran++;
  try { const d = c.fn(); console.log(`  ok  [${c.kind}] ${c.name}: ${c.label}${d ? ` (${d})` : ''}`); }
  catch (e) {
    if (e?.harness) { if (e.harness === 'INFRA') infra++; else harness++; console.log(`${e.harness}  [${c.kind}] ${c.name}: ${e.message}`); continue; }
    failed++; console.log(`FAIL  [${c.kind}] ${c.name}: ${c.label}\n${String(e?.stack || e).split('\n').slice(0, 60).join('\n')}`);
  }
}
console.log(`cont7-panel: ${ran - failed - harness - infra}/${ran} passed`);
if (infra) console.log(`cont7-panel: ${infra} case(s) stopped because a probe did not compile (exit 125, not a test result)`);
if (harness) console.log(`cont7-panel: ${harness} case(s) stopped by a child timeout, signal or spawn failure (exit 124, not a test result)`);
process.exit(infra ? 125 : harness ? 124 : failed ? 1 : ran ? 0 : 3);
