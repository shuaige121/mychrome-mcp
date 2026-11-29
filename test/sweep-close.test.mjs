#!/usr/bin/env node
/* SWEEP1 (problems-20261101, contracts-batch5.md "SWEEP1" + plan-review amendments r1): idle agent tabs are closed by
 * sweeps again, through a monitored, begun, NON-takeover native Session (no hold, no veil, no activation, no input
 * event), one tab at a time under a non-waiting reservation of the input lock, after fresh checks with the monitor
 * running; never a tab that is not provably the same idle agent tab, never a dialog answered, any unknown deferred.
 *
 * Production path: sweepTabs with defaultDeps (a fake bridge whose sweepCloseTab is the real bridge.js sweepCloseTab
 * driven through a recording fake Session and a fake read-only `info`), the real lock.js reservation on a temp lock,
 * the real registry and owner-activity files. 'dry-helper' runs the compiled bin/cgevent as a CGEVENT_DRYRUN=1 Session
 * (posts nothing; dry native rows, no Apple Event). The cross-worker cases run src/index.js (callTool, fake bridge) in
 * this process and the sweep in another node process. Nothing reaches Chrome, the screen, the keyboard or the mouse.
 * SWEEP1_CASE=<name>[,<name>] runs those cases only. */
import './isolate-settings.mjs';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm, readFile } from 'node:fs/promises';
import { existsSync, writeFileSync, mkdirSync, symlinkSync } from 'node:fs';
import { execFile } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

for (const k of Object.keys(process.env)) if (/^(CLAUDE_CODE_|KITTY_)/.test(k) || k === 'CLAUDECODE') delete process.env[k];
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tmp = await mkdtemp(path.join(os.tmpdir(), 'cb-sweep1-'));
Object.assign(process.env, {
  CHROME_BRIDGE_TAB_DIR: path.join(tmp, 'tabs'), CHROME_BRIDGE_LOCK: path.join(tmp, 'lock', 'input.lock'),
  CHROME_BRIDGE_AGENT_STATE: path.join(tmp, 'agent-window.json'), CHROME_BRIDGE_NOTIFY: '0', CHROME_BRIDGE_HABITS: 'off',
  CHROME_BRIDGE_MENUBAR: '0', CHROME_BRIDGE_WARM: '0', CHROME_BRIDGE_AGENT_NAME: 'sweep1-test', CHROME_BRIDGE_LANG: 'zh',
});
delete process.env.CHROME_BRIDGE_LAUNCHER_PID;
await mkdir(path.join(tmp, 'lock'));
await writeFile(process.env.CHROME_BRIDGE_AGENT_STATE, JSON.stringify({ byProfile: { Default: { windowId: 7, name: 'Me' } } }));
const LOCK = process.env.CHROME_BRIDGE_LOCK;
const ACT = `${process.env.CHROME_BRIDGE_TAB_DIR}-activity`;

const T = await import('../src/tabs.js');
const B = await import('../src/bridge.js');
const LK = await import('../src/lock.js');
const { writeSettings } = await import('../src/settings.js');
const idx = await import('../src/index.js');
const ONLY = process.env.SWEEP1_CASE ? process.env.SWEEP1_CASE.split(',') : null;
const sleep = ms => new Promise(r => setTimeout(r, ms));
const HOUR = 3_600_000, TTL = 60_000;
const url = id => `https://shop.test/${id}`;
const DEAD = 2 ** 22 + 12345;   // above macOS's pid range: never alive
const alive = pid => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
assert.equal(alive(DEAD), false);
const LIVE_OTHER = process.ppid;   // alive for the whole run, not this process
const evidence = [];
const FORBIDDEN_OPS = ['hold', 'prime', 'veil', 'click', 'move', 'wheel', 'key', 'type', 'paste', 'warp', 'handBack',
  'recordNativeScene', 'restoreClipboard', 'panel', 'inspectDialog'];

/* ------------------------------------------------------------ world: fake Chrome, fake Session, fake info */

let W;
function world({ tabs = [10], front = null, frontmost = 'WeChat', closeMode = 'closed' } = {}) {
  W = { windows: [{ id: 7, index: 1, minimized: false, mode: 'normal', tabs: tabs.map(id => ({ id, url: url(id), title: `t${id}`, active: id === front })) }],
    frontmost, chromePid: 42, lists: 0, onList: {}, infos: [], sessions: [], ops: [], nativeCalls: 0, closeMode, clock: null,
    infoHook: null, status: null, begin: null, ended: 0 };
  return W;
}
const listing = () => ({ ok: true, frontmost: W.frontmost, chromePid: W.chromePid, windows: structuredClone(W.windows) });
async function fakeList() {
  const n = ++W.lists;
  if (W.onList[n]) await W.onList[n]();
  return listing();
}
const liveTab = id => { for (const w of W.windows) { const t = w.tabs.find(x => x.id === id); if (t) return { ...t, windowId: w.id }; } return null; };
async function fakeInfo(tab, opts) {
  W.infos.push({ tab, opts });
  if (W.infoHook) await W.infoHook();
  const t = liveTab(Number(tab));
  return t && { ok: true, tabId: t.id, windowId: t.windowId, chromePid: W.chromePid, cgWindow: 70, url: t.url,
    bounds: { left: 0, top: 0, width: 1200, height: 900 } };
}
function fakeSession(opts) {
  const s = { opts, ops: [], closed: false, interrupted: null };
  W.sessions.push(s);
  s.request = async (req) => {
    s.ops.push(req); W.ops.push(req);
    if (req.op === 'begin') return W.begin ? W.begin(req) : { ok: true, op: 'begin', epoch: 1, takeover: false, inputMonitor: true, interrupted: null };
    if (req.op === 'bindNativeTarget') return { ok: true, epoch: 1, inputDelivery: 'not_sent', interrupted: null };
    if (req.op === 'status') return W.status ? W.status() : { ok: true, epoch: 1, interrupted: null, nativePaused: false };
    if (req.op === 'nativeChrome') {
      W.nativeCalls++;
      const id = req.intent?.tabId, stages = [{ sequence: 1, stage: 'close_tab', entered: true, delivery: 'sent', acknowledged: true }];
      const gone = () => { for (const w of W.windows) w.tabs = w.tabs.filter(t => t.id !== id); };
      if (W.closeMode === 'closed') { gone(); return { ok: true, closed: true, leavePrompt: false, stage: 'close_postcheck', inputDelivery: 'sent', epoch: 1, operationId: req.operationId, stages }; }
      if (W.closeMode === 'prompt') return { ok: false, error: 'close_prompt_pending', stage: 'close_postcheck', promptPending: true, inputDelivery: 'sent', epoch: 1, operationId: req.operationId, stages };
      if (W.closeMode === 'unknown') { gone(); return { ok: true, epoch: 1 }; }
      // As the helper answers a close refused before its transaction began (revoked epoch): no operationId, no stages.
      if (W.closeMode === 'not_sent') return { ok: false, error: 'native_epoch_stale', inputDelivery: 'not_sent', epoch: 2, interrupted: { kind: 'move' } };
      if (W.closeMode === 'stale_sent') return { ok: false, error: 'native_epoch_stale', inputDelivery: 'not_sent', epoch: 2, operationId: req.operationId,
        stages: [{ sequence: 1, stage: 'close_tab', entered: true, delivery: 'sent', acknowledged: false }] };
    }
    if (req.op === 'end') { W.ended++; return { ok: true }; }
    return { ok: false, error: 'bad_request' };
  };
  s.close = async () => { s.closed = true; s.ops.push({ op: 'end' }); W.ops.push({ op: 'end' }); W.ended++; return { ok: true }; };
  return s;
}
let openSession = fakeSession;
T.__setBridgeForTests({
  listTabs: () => fakeList(), cgevent: async () => ({ ok: true, idle: 100, keyIdle: 100, clickIdle: 100 }),
  closeTab: async () => { throw new Error('a sweep must not use the generic close'); },
  sweepCloseTab: (target, hooks) => B.sweepCloseTab(target, hooks, { openSession: o => openSession(o), info: fakeInfo }),
});

async function freshRegistry() {
  for (const d of [process.env.CHROME_BRIDGE_TAB_DIR, ACT, `${LOCK}.queue`, LOCK]) await rm(d, { recursive: true, force: true });
  await writeSettings({ paused: false, notify: false });
  T.noteOwnerActivity?.({ busy: 0, plan: false, persist: false });   // ?.: the base-removal run has none
  openSession = fakeSession;
}
async function register(id, { owner = T.OWNER_PID, idle = HOUR, ...x } = {}) {
  await T.registerTab(id, url(id), { windowId: 7, now: Date.now() - idle, ownerPid: owner, ...x });
}
/** The production sweep: defaultDeps (cold listing, the monitored close), real liveness unless given. */
const sweep = (o = {}) => T.sweepTabs({ ttlMs: TTL, lockDir: LOCK, ...o });
const ids = list => (list || []).map(r => Number(r.tabId));
const reasons = r => (r.deferred || []).map(d => [d.tabId, d.reason]);
function writeActivity(owner, worker, a) {
  mkdirSync(ACT, { recursive: true });
  writeFileSync(path.join(ACT, `${owner}.${worker}.json`), JSON.stringify({ ownerPid: owner, workerPid: worker, busy: 0, plan: false, at: Date.now(), ...a }));
}
const lockFree = () => !existsSync(LOCK);

const cases = [];
const add = (kind, name, label, fn) => cases.push({ kind, name, label, fn });

/* ------------------------------------------------------------ the close path */

add('new', 'idle-closed', 'an idle, unprotected agent tab is closed: one monitored non-takeover Session (begin without takeover/veil, bind, status, one closeTab), 0 input ops, no hold; registry forgotten; lock released', async () => {
  await freshRegistry(); world();
  await register(10);
  const r = await sweep();
  assert.deepEqual(ids(r.closed), [10], JSON.stringify(r));
  assert.equal(r.closed[0].reason, 'idle');
  assert.deepEqual(W.ops.map(o => o.op), ['begin', 'bindNativeTarget', 'status', 'nativeChrome', 'end']);
  const begin = W.ops[0];
  assert.deepEqual(Object.keys(begin).sort(), ['chromePid', 'op', 'window', 'windowBounds'], 'begin carries no takeover, veil or limits');
  assert.equal(W.ops.some(o => FORBIDDEN_OPS.includes(o.op)), false);
  assert.equal(W.nativeCalls, 1, 'exactly one close request');
  assert.deepEqual(W.ops[3].intent, { kind: 'closeTab', tabId: 10 });
  assert.equal(W.ops[3].policy, 'normal');
  assert.deepEqual(W.ops[1].target, { chromePid: 42, windowId: 7, tabId: 10, cgWindow: 70 });
  assert.deepEqual(W.infos.map(i => i.opts), [{ cold: true }], 'one read-only native identity read, cold');
  assert.equal(W.sessions.length, 1); assert.equal(W.sessions[0].closed, true);
  assert.equal(await T.getTab(10), null);
  assert.ok(lockFree(), 'the reservation is released');
  evidence.push(`idle-closed: ops ${W.ops.map(o => o.op).join(',')}; listings ${W.lists}`);
});

add('new', 'dry-helper', 'the compiled helper (CGEVENT_DRYRUN=1): begin without takeover is monitored (takeover false), the native close goes through with nothing posted; user input after begin revokes the epoch and the helper refuses the close not_sent', async () => {
  const bin = path.join(ROOT, 'bin', 'cgevent');
  const env = { ...process.env, CGEVENT_DRYRUN: '1', CHROME_BRIDGE_HABITS: 'off', CGEVENT_DRYRUN_PASTEBOARD: `com.chromebridge.dryrun.sweep1.${process.pid}` };
  const replies = [];
  const dry = o => {
    const s = B.openInputSession({ ...o, bin, env });
    W.session = s;
    const request = s.request.bind(s);
    return { get interrupted() { return s.interrupted; }, close: () => s.close(),
      request: async (req, opts) => {
        const r = await request(req, opts);
        replies.push([req.op, r]);
        // The dry helper closed the tab in its own rows: the fake Chrome listing follows.
        if (req.op === 'nativeChrome' && r.closed === true) for (const w of W.windows) w.tabs = w.tabs.filter(t => t.id !== req.intent.tabId);
        return r;
      } };
  };
  for (const inject of [false, true]) {
    await freshRegistry(); world(); replies.length = 0;
    await register(10);
    openSession = dry;
    if (inject) W.onList[2] = async () => { await W.session.request({ op: '_inject', kind: 'move' }, { raw: true }); };
    const r = await sweep();
    const begin = replies.find(([op]) => op === 'begin')?.[1];
    assert.equal(begin?.takeover, false, JSON.stringify(begin));
    assert.equal(begin?.inputMonitor, true);
    for (const [op, reply] of replies) assert.deepEqual(reply.posted ?? [], [], `${op} posted input`);
    const close = replies.find(([op]) => op === 'nativeChrome')?.[1];
    if (!inject) {
      assert.deepEqual(ids(r.closed), [10], JSON.stringify(r));
      assert.equal(close.ok, true); assert.equal(close.closed, true); assert.equal(close.inputDelivery, 'sent');
      assert.equal(await T.getTab(10), null);
      evidence.push(`dry-helper: replies ${replies.map(([op]) => op).join(',')}; close stage ${close.stage}`);
    } else {
      assert.deepEqual(ids(r.closed), []);
      const after = replies.slice(replies.findIndex(([op]) => op === 'begin') + 1);   // the input came after begin
      assert.ok(after.length && after.every(([, reply]) => reply.interrupted), `the helper saw the user input: ${JSON.stringify(replies.map(([op, x]) => [op, x.ok, x.error, x.interrupted?.kind ?? null, x.epoch]))}`);
      assert.equal(close, undefined, 'no close request after user input');
      assert.deepEqual(reasons(r), [[10, 'user_input']], JSON.stringify(r));
      assert.ok(await T.getTab(10));
      evidence.push(`dry-helper input: ${after.map(([op, reply]) => `${op} ${reply.error || 'ok'}`).join(', ')}; deferred user_input`);
    }
  }
  // The helper's own check: a close request carrying the revoked epoch is refused with nothing sent.
  const s = B.openInputSession({ bin, env });
  try {
    const b = await s.request({ op: 'begin', chromePid: 42, window: 70, windowBounds: { x: 0, y: 0, w: 1200, h: 900 } }, { raw: true });
    await s.request({ op: 'bindNativeTarget', schema: 1, epoch: b.epoch, target: { chromePid: 42, windowId: 7, tabId: 10, cgWindow: 70 } }, { raw: true });
    await s.request({ op: '_inject', kind: 'key' }, { raw: true });
    const c = await s.request({ op: 'nativeChrome', schema: 1, epoch: b.epoch, operationId: 'x', policy: 'normal', intent: { kind: 'closeTab', tabId: 10 } }, { raw: true });
    assert.equal(c.ok, false); assert.equal(c.inputDelivery, 'not_sent'); assert.deepEqual(c.posted, []);
    evidence.push(`dry-helper native check: ${c.error}, ${c.inputDelivery}`);
  } finally { await s.close(); }
});

add('new', 'lock-held', 'the input lock is held (an input call or a takeover): deferred input_busy, no read, no Session; the next sweep closes', async () => {
  await freshRegistry(); world();
  await register(10);
  await mkdir(LOCK); await writeFile(path.join(LOCK, 'owner.json'), JSON.stringify({ pid: LIVE_OTHER, since: Date.now(), label: 'click', token: 'x' }));
  const r0 = await sweep();   // held across the selection's listing: not quiet, nothing selected
  assert.deepEqual(ids(r0.closed), []);
  assert.equal(W.sessions.length, 0);
  // Held from after the selection to the reservation: the selection saw a quiet lock.
  await rm(LOCK, { recursive: true });
  let taken = false;
  const r = await sweep({ activity: () => { if (!taken) { taken = true; mkdirSync(LOCK); writeFileSync(path.join(LOCK, 'owner.json'), JSON.stringify({ pid: LIVE_OTHER, since: Date.now(), label: 'click', token: 'y' })); } return 'idle'; } });
  assert.deepEqual(ids(r.closed), [], JSON.stringify(r));
  assert.deepEqual(reasons(r), [[10, 'input_busy']]);
  assert.equal(W.sessions.length, 0); assert.equal(W.infos.length, 0);
  assert.ok(existsSync(LOCK), 'another holder\'s lock is never taken or removed');
  await rm(LOCK, { recursive: true });
  const r2 = await sweep();
  assert.deepEqual(ids(r2.closed), [10]);
});

add('new', 'lock-queued', 'an agent waits in the lock queue (live ticket) or this process holds a task lease: deferred input_busy, no Session', async () => {
  await freshRegistry(); world();
  await register(10);
  mkdirSync(`${LOCK}.queue`, { recursive: true });
  const ticket = path.join(`${LOCK}.queue`, `${String(Date.now()).padStart(14, '0')}-0000001-00001.json`);
  writeFileSync(ticket, JSON.stringify({ pid: LIVE_OTHER, label: 'click', beat: Date.now(), since: Date.now() }));
  const r = await sweep();
  assert.deepEqual(reasons(r), [[10, 'input_busy']], JSON.stringify(r));
  assert.equal(W.sessions.length, 0);
  await rm(ticket);
  const lease = await LK.acquireLease('task', { timeoutMs: 2000 });
  try {
    const r2 = await sweep();   // the lease holds the lock: not quiet, and no re-entry either
    assert.deepEqual(ids(r2.closed), []);
    assert.equal(W.sessions.length, 0);
    const res = await LK.tryInputLock('probe', async () => 'ran', { lockDir: LOCK });
    assert.deepEqual(res, { ok: false, busy: 'lease' }, 'no same-process lease re-entry');
  } finally { await lease.release(); }
  const r3 = await sweep();
  assert.deepEqual(ids(r3.closed), [10]);
});

/* ------------------------------------------------------------ protections (each with a control tab that closes) */

const protection = (name, label, setup, { control = 11, keep = 10, opts = {} } = {}) => add('new', name, label, async () => {
  await freshRegistry(); world({ tabs: [keep, control] });
  await register(keep); await register(control);
  const o = await setup();
  const r = await sweep({ ...opts, ...(o || {}) });
  assert.deepEqual(ids(r.closed), [control], `the control tab closes, the protected one stays: ${JSON.stringify(r)}`);
  assert.ok(await T.getTab(keep), 'the protected record stays');
  assert.equal(W.ops.filter(op => op.op === 'nativeChrome').every(op => op.intent.tabId === control), true);
  assert.equal(W.infos.some(i => Number(i.tab) === keep), false, 'not even a native read for the protected tab');
});
protection('protect-handoff', 'a hand-off pending on the tab (wait_for_user): kept', async () => {
  await T.noteHandoff(10, { pending: true, until: Date.now() + 60_000 });
  await T.registerTab(10, url(10), { windowId: 7, now: Date.now() - HOUR });   // idle again: only the hand-off protects
});
protection('protect-taken', 'taken over (sticky): kept', async () => { await T.markTakenOver(10, 'url_changed'); });
protection('protect-blocked', 'closeBlocked: kept, never retried', async () => { await T.markCloseBlocked(10); });
protection('protect-uncertain', 'ownershipUncertain (protected record): kept', async () => {
  await rm(path.join(process.env.CHROME_BRIDGE_TAB_DIR, '10.json'));
  await T.registerTab(10, url(10), { windowId: 7, now: Date.now() - HOUR, uncertainty: { token: 't', since: 1 } });
});
protection('protect-popup', 'a popup an agent click opened: kept', async () => {
  await rm(path.join(process.env.CHROME_BRIDGE_TAB_DIR, '10.json'));
  assert.equal(await T.claimTab(10, url(10), { windowId: 7, now: Date.now() - HOUR, proof: 'source' }), true);
});
protection('protect-front', 'the user\'s front active tab (Chrome frontmost, front window, active): kept', async () => {
  W.frontmost = 'Google Chrome'; W.windows[0].tabs[0].active = true;
  return { clickedSince: async () => false };
});
protection('protect-plan', 'its owner has an open task_plan in another server process: kept', async () => {
  await T.registerTab(10, url(10), { windowId: 7, now: Date.now() - HOUR, ownerPid: LIVE_OTHER });
  writeActivity(LIVE_OTHER, LIVE_OTHER, { plan: true });
  await T.registerTab(11, url(11), { windowId: 7, now: Date.now() - HOUR, ownerPid: DEAD });
});
protection('protect-busy', 'its owner has a call under way in another server process: kept', async () => {
  await T.registerTab(10, url(10), { windowId: 7, now: Date.now() - HOUR, ownerPid: LIVE_OTHER });
  writeActivity(LIVE_OTHER, LIVE_OTHER, { busy: 1 });
  await T.registerTab(11, url(11), { windowId: 7, now: Date.now() - HOUR, ownerPid: DEAD });
});
protection('protect-unknown-activity', 'its owner is alive and its activity cannot be read (no record, or a corrupt one): kept', async () => {
  await T.registerTab(10, url(10), { windowId: 7, now: Date.now() - HOUR, ownerPid: LIVE_OTHER });
  await T.registerTab(11, url(11), { windowId: 7, now: Date.now() - HOUR, ownerPid: DEAD });
  assert.equal(T.ownerActivity(LIVE_OTHER), 'unknown');
  mkdirSync(ACT, { recursive: true }); writeFileSync(path.join(ACT, `${LIVE_OTHER}.${LIVE_OTHER}.json`), '{');
  assert.equal(T.ownerActivity(LIVE_OTHER), 'unknown');
});
add('new', 'protect-paused', '「暂停 AI 操作」: nothing closed while paused, also when the pause comes at the send boundary; closed after the resume', async () => {
  await freshRegistry(); world();
  await register(10);
  await writeSettings({ paused: true, notify: false });
  const r = await sweep();
  assert.equal(r.paused, true); assert.equal(W.sessions.length, 0);
  await writeSettings({ paused: false, notify: false });
  W.onList[2] = async () => { await writeSettings({ paused: true, notify: false }); };
  const r1 = await sweep();
  assert.deepEqual(ids(r1.closed), []); assert.equal(W.nativeCalls, 0);
  assert.deepEqual(reasons(r1), [[10, 'paused_by_user']], JSON.stringify(r1));
  await writeSettings({ paused: false, notify: false }); W.onList = {};
  const r2 = await sweep();
  assert.deepEqual(ids(r2.closed), [10]);
});

/* ------------------------------------------------------------ interleavings after the selection */

const interleave = (name, label, reason, between) => add('new', name, label, async () => {
  await freshRegistry(); world({ tabs: [10, 11] });
  await register(10); await register(11);
  // Listing 1 is the selection; listing 2 is the fresh one under the reservation and the running monitor.
  W.onList[2] = between;
  const r = await sweep();
  assert.deepEqual(reasons(r).filter(([id]) => id === 10), [[10, reason]], JSON.stringify(r));
  assert.ok(!ids(r.closed).includes(10));
  assert.equal(W.ops.filter(o => o.op === 'nativeChrome' && o.intent.tabId === 10).length, 0, 'no close request for it');
  assert.ok(await T.getTab(10));
  assert.equal((await T.getTab(10)).closeBlocked, false, 'deferred, never marked');
});
interleave('foreground-change', 'after the selection the tab comes to the front (Chrome frontmost, front window, active): deferred front_tab', 'front_tab',
  async () => { W.frontmost = 'Google Chrome'; W.windows[0].tabs.forEach(t => { t.active = t.id === 10; }); });
interleave('navigation', 'after the selection the user navigates inside the same tab: deferred url_changed', 'url_changed',
  async () => { W.windows[0].tabs[0].url = 'https://user.test/elsewhere'; });
interleave('tab-moved', 'after the selection the tab is dragged to another window: deferred tab_changed', 'tab_changed',
  async () => { const t = W.windows[0].tabs.shift(); W.windows.push({ id: 8, index: 2, minimized: false, mode: 'normal', tabs: [t] }); });
interleave('chrome-restart', 'after the selection Chrome restarts (another pid): deferred chrome_changed', 'chrome_changed',
  async () => { W.chromePid = 43; });
interleave('record-changed', 'after the selection an agent action ends on the tab (agentDoneAt moves, lastUsed not): deferred ownership_unverified at the send boundary', 'ownership_unverified',
  async () => { await T.noteAgentDone(10); });
interleave('record-touched', 'after the selection an agent uses the tab (lastUsed moves): deferred ownership_unverified at the send boundary', 'ownership_unverified',
  async () => { await T.touchTab(10); });
add('new', 'owner-active-at-send', 'its owner (another server process) was idle at the selection and starts a call before the send: deferred owner_active, no close request', async () => {
  await freshRegistry(); world({ tabs: [10] });
  await T.registerTab(10, url(10), { windowId: 7, now: Date.now() - HOUR, ownerPid: LIVE_OTHER });
  writeActivity(LIVE_OTHER, LIVE_OTHER, { busy: 0 });
  W.onList[2] = async () => { writeActivity(LIVE_OTHER, LIVE_OTHER, { busy: 1 }); };
  const r = await sweep();
  assert.deepEqual(reasons(r), [[10, 'owner_active']], JSON.stringify(r));
  assert.equal(W.nativeCalls, 0);
});
add('new', 'identity-url', 'the read-only native identity shows another URL (a navigation before begin): deferred url_changed, no Session', async () => {
  await freshRegistry(); world({ tabs: [10] });
  await register(10);
  W.infoHook = async () => { W.windows[0].tabs[0].url = 'https://user.test/y'; };
  const r = await sweep();
  assert.deepEqual(reasons(r), [[10, 'url_changed']], JSON.stringify(r));
  assert.equal(W.sessions.length, 0);
});
add('new', 'user-input', 'the user moves the mouse or types after begin (the Session reports interrupted): deferred user_input, no close request', async () => {
  await freshRegistry(); world({ tabs: [10] });
  await register(10);
  W.status = () => ({ ok: true, epoch: 2, interrupted: { kind: 'move', t: 1 }, nativePaused: false });
  const r = await sweep();
  assert.deepEqual(reasons(r), [[10, 'user_input']], JSON.stringify(r));
  assert.equal(W.nativeCalls, 0);
  assert.ok(await T.getTab(10));
});
add('new', 'not-monitored', 'a begin reply that is a takeover or has no input monitor: deferred, no close request', async () => {
  for (const reply of [{ ok: true, epoch: 1, takeover: true, inputMonitor: true }, { ok: true, epoch: 1, takeover: false, inputMonitor: false }]) {
    await freshRegistry(); world({ tabs: [10] });
    await register(10);
    W.begin = () => reply;
    const r = await sweep();
    assert.deepEqual(reasons(r), [[10, 'session_not_monitored']], JSON.stringify(r));
    assert.equal(W.nativeCalls, 0);
  }
});
add('new', 'late-prepare', 'preparation that reaches the close request after its deadline is refused (close_prepare_timeout, not_sent): crossed before begin, or during the monitored preparation (only the gate\'s own clock check can see that one)', async () => {
  let now = 1_000_000;
  const clock = () => now, fakeSleep = async ms => { now += ms; await sleep(0); };
  for (const when of ['info', 'after-begin']) {
    await freshRegistry(); world({ tabs: [10] });
    await register(10);
    if (when === 'info') W.infoHook = async () => { now += T.SWEEP_PREPARE_MS + 1; };
    else W.onList[2] = async () => { now += T.SWEEP_PREPARE_MS + 1; };   // the sweep's wait is asleep meanwhile
    const r = await sweep({ clock, sleep: fakeSleep });
    assert.deepEqual(reasons(r), [[10, 'close_prepare_timeout']], `${when}: ${JSON.stringify(r)}`);
    assert.equal(W.nativeCalls, 0, when);
    assert.ok(await T.getTab(10));
  }
});
add('new', 'sealed-prepare', 'r1 (A4): a preparation still hanging at its deadline is sealed out; resumed while the reservation is still held (lock ours, every other check passing, the clock stepped back), it still never sends: only the seal stops it', async () => {
  await freshRegistry(); world({ tabs: [10] });
  await register(10);
  let now = 1_000_000;
  const clock = () => now, fakeSleep = async ms => { now += ms; await sleep(0); };
  let release, lockHeld = null;
  W.infoHook = () => new Promise(res => { release = res; });
  const r = await sweep({ clock, sleep: fakeSleep, settledForTests: async () => {
    lockHeld = existsSync(LOCK);
    now = 1_000_000;   // a wall-clock step back: the gate's own deadline check no longer stops it
    release();
    for (let i = 0; i < 100 && !W.ops.some(o => o.op === 'end'); i++) await sleep(5);
  } });
  assert.deepEqual(reasons(r), [[10, 'close_prepare_timeout']], JSON.stringify(r));
  assert.equal(lockHeld, true, 'the preparation resumed while the reservation was held');
  assert.deepEqual(W.ops.map(o => o.op), ['begin', 'bindNativeTarget', 'status', 'end'], 'it went as far as the last check');
  assert.equal(W.nativeCalls, 0, 'a sealed preparation never sends');
  assert.ok(lockFree(), 'released afterwards');
  assert.ok(await T.getTab(10));
});
add('new', 'front-unknown', 'r1 (A2): unknown front evidence defers: no frontmost app in the selection listing, or in the fresh listing Chrome frontmost with no identifiable active tab, or a window without an index', async () => {
  await freshRegistry(); world({ tabs: [10], frontmost: '' });
  await register(10);
  let r = await sweep();
  assert.deepEqual(reasons(r), [[10, 'front_unknown']], JSON.stringify(r));
  assert.equal(W.sessions.length, 0);
  for (const fresh of [
    () => { W.frontmost = 'Google Chrome'; W.windows[0].tabs.forEach(t => { t.active = false; }); },
    () => { W.frontmost = 'Google Chrome'; delete W.windows[0].index; },
    () => { W.frontmost = undefined; },
  ]) {
    await freshRegistry(); world({ tabs: [10] });
    await register(10);
    W.onList[2] = async () => fresh();
    r = await sweep();
    assert.deepEqual(reasons(r), [[10, 'front_unknown']], JSON.stringify(r));
    assert.equal(W.nativeCalls, 0);
  }
  assert.deepEqual(T.sweepFrontTab({ frontmost: 'WeChat', windows: [] }), { known: true, tabId: null });
});
protection('activity-vanished', 'r1 (A3): a live worker\'s activity record that is gone after enumeration (a dangling entry: listed, then ENOENT): unknown, kept', async () => {
  await T.registerTab(10, url(10), { windowId: 7, now: Date.now() - HOUR, ownerPid: LIVE_OTHER });
  await T.registerTab(11, url(11), { windowId: 7, now: Date.now() - HOUR, ownerPid: DEAD });
  mkdirSync(ACT, { recursive: true });
  symlinkSync(path.join(ACT, 'gone.json'), path.join(ACT, `${LIVE_OTHER}.${LIVE_OTHER}.json`));
  assert.equal(T.ownerActivity(LIVE_OTHER), 'unknown');
});

/* ------------------------------------------------------------ outcomes */

add('new', 'prompt-blocked', 'a leave-page prompt keeps the tab: closeBlocked, no dialog answered, no success, never retried', async () => {
  await freshRegistry(); world({ tabs: [10], closeMode: 'prompt' });
  await register(10);
  const r = await sweep({ confirmMs: 300, pollMs: 50 });
  assert.deepEqual(ids(r.closed), []); assert.deepEqual(ids(r.blocked), [10], JSON.stringify(r));
  assert.equal((await T.getTab(10)).closeBlocked, true);
  assert.equal(W.ops.some(o => o.op === 'nativeChrome' && o.intent.kind !== 'closeTab'), false, 'no dialog answer');
  assert.equal(W.nativeCalls, 1);
  const r2 = await sweep({ confirmMs: 300, pollMs: 50 });
  assert.deepEqual([ids(r2.closed), ids(r2.blocked), W.nativeCalls], [[], [], 1], 'not retried');
});
add('new', 'unknown-gone', 'an incomplete receipt and the tab gone: unregistered as unconfirmed, never reported closed', async () => {
  await freshRegistry(); world({ tabs: [10], closeMode: 'unknown' });
  await register(10);
  const r = await sweep({ confirmMs: 300, pollMs: 50 });
  assert.deepEqual(ids(r.closed), [], JSON.stringify(r));
  assert.deepEqual(ids(r.unconfirmed), [10]);
  assert.equal(await T.getTab(10), null);
});
add('new', 'refused-not-sent', 'the helper refuses the close (not_sent): deferred with its code, tab kept, not marked; the next sweep may close', async () => {
  await freshRegistry(); world({ tabs: [10], closeMode: 'not_sent' });
  await register(10);
  const r = await sweep();
  assert.deepEqual(reasons(r), [[10, 'native_epoch_stale']], JSON.stringify(r));
  assert.equal((await T.getTab(10)).closeBlocked, false);
  W.closeMode = 'closed';
  assert.deepEqual(ids((await sweep()).closed), [10]);
  // A reply carrying this close's own ledger under another epoch is not trusted as not_sent: never replayed.
  await register(10); W.windows[0].tabs.push({ id: 10, url: url(10), title: 't10', active: false }); W.closeMode = 'stale_sent';
  const r3 = await sweep({ confirmMs: 300, pollMs: 50 });
  assert.deepEqual(ids(r3.blocked), [10], JSON.stringify(r3));
  assert.equal((await T.getTab(10)).closeBlocked, true);
});
add('new', 'session-end-owner-gone', 'the session-end sweep (exitingPid) and another server\'s owner-gone sweep close through the same path', async () => {
  await freshRegistry(); world({ tabs: [10, 11] });
  await register(10, { idle: 0 }); await register(11, { idle: 0, owner: DEAD });
  const r = await sweep({ exitingPid: T.OWNER_PID });
  assert.deepEqual(r.closed.map(x => [Number(x.tabId), x.reason]).sort(), [[10, 'session_end'], [11, 'owner_gone']]);
  assert.equal(W.ops.filter(o => o.op === 'begin').length, 2);
});

/* ------------------------------------------------------------ kept */

add('kept', 'generic-refused', 'a caller without the sweep\'s capability and without a native Session is still refused native_session_required (not_sent)', async () => {
  await freshRegistry(); world({ tabs: [10] });
  await register(10);
  let calls = 0;
  const r = await T.closeAndConfirm([10], { listTabs: fakeList, closeTab: async () => { calls++; }, nativeSessionAvailable: false });
  assert.deepEqual(r.refused, [{ tabId: 10, ok: false, reason: 'native_session_required', inputDelivery: 'not_sent' }]);
  assert.equal(calls, 0);
});
add('kept', 'owner-close-tab', 'the owner\'s close_tab (closeAgentTab) is unchanged: it closes with its own close and opens no sweep Session', async () => {
  await freshRegistry(); world({ tabs: [10] });
  await register(10);
  const calls = [];
  const r = await T.closeAgentTab(10, { listTabs: fakeList, closeTab: async id => { calls.push(id); for (const w of W.windows) w.tabs = w.tabs.filter(t => t.id !== id); return { ok: true }; },
    clickedSince: async () => false, lockDir: LOCK });
  assert.deepEqual(r, { ok: true, closed: true });
  assert.deepEqual(calls, [10]); assert.equal(W.sessions.length, 0);
});

/* ------------------------------------------------------------ cross-worker: index.js here, the sweep in another process */

let IW;
const target = id => ({ tabId: id, windowId: 7, chromePid: 42, cgWindow: 70, tabActive: id === IW.front,
  bounds: { left: 0, top: 0, width: 1200, height: 900 }, url: url(id), title: `t${id}` });
function page(kind, tab) {
  const t = target(tab == null ? IW.front : Number(tab));
  if (kind === 'block') return { ok: true, blocked: null, target: t };
  if (kind === 'read') return { ok: true, text: '=== 这一屏\n[1] 按钮', count: 1, hint: '', opaque: 0, outline: [], target: t };
  throw new Error(`unexpected page script ${kind}`);
}
function indexBridge() {
  const fake = Object.fromEntries(idx.__bridgeKeysForTests().map(k => [k, async () => { throw new Error(`B.${k} reached in sweep1 test`); }]));
  return Object.assign(fake, {
    pageDialog: async () => ({ ok: true, open: false }),
    keepAwake: () => () => {},
    ensureScreenAwake: async () => ({ locked: false, displays: 1, woke: false }),
    pageScript: async (kind, vars = {}) => `fakePage(${JSON.stringify(kind)}, ${JSON.stringify(vars)})`,
    evalInPage: async (src, tab) => {
      if (IW.gate) await IW.gate;
      if (IW.failRead) throw Object.assign(new Error('fixture read failure'), { code: 'chrome_error' });
      return JSON.parse(vm.runInNewContext(src, { fakePage: (k) => JSON.stringify(page(k, tab)) }));
    },
    chromeInfo: async (tab) => target(tab == null ? IW.front : Number(tab)),
    listTabs: async () => ({ ok: true, frontmost: 'WeChat', chromePid: 42, windows: [{ id: 7, index: 1, minimized: false, mode: 'normal',
      tabs: [10, 11].map(id => ({ id, url: url(id), title: `t${id}`, active: id === IW.front })) }] }),
    cgevent: async (args) => args[0] === 'idle' ? { ok: true, idle: 100, keyIdle: 100, held: [], clickIdle: 100 } : { displays: [] },
  });
}
async function indexWorld() {
  await freshRegistry();
  IW = { front: 10, gate: null, failRead: false };
  idx.__setBridgeForTests(indexBridge());
  idx.__resetPanelTaskForTests?.();
  await T.registerTab(10, url(10), { windowId: 7, now: Date.now() - HOUR });
}
const call = (name, args = {}, extra = {}) => idx.callTool({ params: { name, arguments: args } }, extra)
  .then(r => ({ text: r.content.filter(c => c.type === 'text').map(c => c.text).join('\n'), isError: !!r.isError }));
/** Another server's sweep (its own process, real liveness): generic close recording calls; `now`/`ttlMs` given. */
function otherServerSweep({ now, ttlMs }) {
  const script = `
    const T = await import(${JSON.stringify(path.join(ROOT, 'src/tabs.js'))});
    const calls = [];
    const listing = () => ({ ok: true, frontmost: 'WeChat', chromePid: 42, windows: [{ id: 7, index: 1, minimized: false, mode: 'normal',
      tabs: [10, 11].filter(id => !calls.includes(id)).map(id => ({ id, url: 'https://shop.test/' + id, title: 't' + id, active: false })) }] });
    const r = await T.sweepTabs({ now: ${now}, ttlMs: ${ttlMs}, lockDir: ${JSON.stringify(LOCK)}, clickedSince: async () => false,
      listTabs: async () => listing(), closeTab: async id => { calls.push(id); return { ok: true }; }, confirmMs: 300, pollMs: 50 });
    console.log(JSON.stringify({ closed: r.closed.map(x => x.tabId), calls, activity: T.ownerActivity?.(${T.OWNER_PID}) ?? null }));`;
  return new Promise((resolve, reject) => execFile(process.execPath, ['--input-type=module', '-e', script], { env: process.env, encoding: 'utf8', timeout: 20_000 },
    (e, out, err) => e ? reject(new Error(err || e.message)) : resolve(JSON.parse(out.trim().split('\n').pop()))));
}
const lastUsed = async id => (await T.getTab(id))?.lastUsed;

add('new', 'long-call', 'another server sweeps while a long call (no plan) is under way on the tab, its start touch older than the TTL: kept; afterwards a sweep past the TTL from its end closes it', async () => {
  await indexWorld();
  let open; IW.gate = new Promise(r => { open = r; });
  const t0 = Date.now();
  const running = call('read_page', { tab: 10 });
  await sleep(200);
  const started = await lastUsed(10);
  assert.ok(started >= t0, 'the start touch');
  const during = await otherServerSweep({ now: started + 5_000, ttlMs: 1_000 });
  assert.equal(during.activity, 'active', JSON.stringify(during));
  assert.deepEqual(during.calls, [], `closed during a call: ${JSON.stringify(during)}`);
  open(); IW.gate = null;
  const r = await running;
  assert.equal(r.isError, false, r.text);
  const ended = await lastUsed(10);
  const after = await otherServerSweep({ now: ended + 5_000, ttlMs: 1_000 });
  assert.equal(after.activity, 'idle');
  assert.deepEqual(after.calls, [10], 'finite: closed once idle past the TTL');
  evidence.push(`long-call: during activity ${during.activity}; after activity ${after.activity}`);
});
add('new', 'call-end-touch', 'right after a long call ends (start touch older than the TTL, end touch not): kept', async () => {
  await indexWorld();
  let open; IW.gate = new Promise(r => { open = r; });
  const running = call('read_page', { tab: 10 });
  await sleep(200);
  const started = await lastUsed(10);
  await sleep(1_300);
  open(); IW.gate = null;
  await running;
  const ended = await lastUsed(10);
  assert.ok(ended - started >= 1_300, `end touch: ${started} -> ${ended}`);
  const after = await otherServerSweep({ now: ended + 500, ttlMs: 1_000 });
  assert.deepEqual(after.calls, [], `closed right after the call: ${JSON.stringify(after)}`);
});
add('new', 'implicit-target', 'a call without `tab` on the agent tab it resolved: touched at its end, kept right after', async () => {
  await indexWorld();
  // TAKE8: a call without tab resolves to the active tab of the user's front non-agent window, so the agent's tab is
  // in a window of the user's here (agentDisplay off: no agent window recorded).
  const agentState = await readFile(process.env.CHROME_BRIDGE_AGENT_STATE, 'utf8');
  await writeFile(process.env.CHROME_BRIDGE_AGENT_STATE, JSON.stringify({ byProfile: {} }));
  const before = await lastUsed(10);
  let open; IW.gate = new Promise(r => { open = r; });
  const running = call('read_page', {});
  await sleep(200);
  assert.equal(await lastUsed(10), before, 'no start touch without `tab`');
  open(); IW.gate = null;
  const r = await running.finally(() => writeFile(process.env.CHROME_BRIDGE_AGENT_STATE, agentState));
  assert.equal(r.isError, false, r.text);
  const ended = await lastUsed(10);
  assert.ok(ended > before + 1000, 'the resolved tab is touched at the end');
  const after = await otherServerSweep({ now: ended + 500, ttlMs: 1_000 });
  assert.deepEqual(after.calls, [], JSON.stringify(after));
});
add('new', 'open-plan', 'between calls of an open task_plan (nothing under way): kept; after done:true closed', async () => {
  await indexWorld();
  const p = await call('task_plan', { task: 'sweep1 fixture', steps: ['a', 'b'] });
  assert.equal(p.isError, false, p.text);
  const during = await otherServerSweep({ now: Date.now() + HOUR, ttlMs: 1_000 });
  assert.equal(during.activity, 'active', JSON.stringify(during));
  assert.deepEqual(during.calls, []);
  const d = await call('task_plan', { done: true });
  assert.equal(d.isError, false, d.text);
  const after = await otherServerSweep({ now: Date.now() + HOUR, ttlMs: 1_000 });
  assert.equal(after.activity, 'idle');
  assert.deepEqual(after.calls, [10]);
});
add('new', 'error-exit', 'a call that fails: busy cleared and the tab touched at its exit; kept right after, closed once idle past the TTL', async () => {
  await indexWorld();
  let open; IW.gate = new Promise(r => { open = r; }); IW.failRead = true;
  const running = call('read_page', { tab: 10 });
  await sleep(200);
  const started = await lastUsed(10);
  await sleep(1_300);
  open(); IW.gate = null;
  const r = await running;
  assert.equal(r.isError, true, 'the fixture call failed');
  const ended = await lastUsed(10);
  assert.ok(ended - started >= 1_300, 'touched at the error exit');
  const right = await otherServerSweep({ now: ended + 500, ttlMs: 1_000 });
  assert.deepEqual(right.calls, []);
  const later = await otherServerSweep({ now: ended + 5_000, ttlMs: 1_000 });
  assert.equal(later.activity, 'idle', 'busy cleared after the error');
  assert.deepEqual(later.calls, [10]);
});
add('new', 'cancel-exit', 'a call cancelled while it waits for the input lock: busy cleared and the tab touched at its exit; kept right after, closed later', async () => {
  await indexWorld();
  mkdirSync(LOCK); writeFileSync(path.join(LOCK, 'owner.json'), JSON.stringify({ pid: LIVE_OTHER, since: Date.now(), label: 'other agent', token: 'z' }));
  const ac = new AbortController();
  const running = call('click', { tab: 10, element: 1 }, { signal: ac.signal });
  await sleep(300);
  const during = await otherServerSweep({ now: Date.now() + HOUR, ttlMs: 1_000 });
  assert.deepEqual(during.calls, [], 'a held lock: nothing closed');
  ac.abort();
  const r = await running;
  assert.equal(r.isError, true, r.text);
  await rm(LOCK, { recursive: true, force: true });
  const ended = await lastUsed(10);
  const right = await otherServerSweep({ now: ended + 500, ttlMs: 1_000 });
  assert.deepEqual(right.calls, []);
  const later = await otherServerSweep({ now: ended + 5_000, ttlMs: 1_000 });
  assert.equal(later.activity, 'idle', 'busy cleared after the cancellation');
  assert.deepEqual(later.calls, [10]);
  evidence.push(`cancel-exit: ${r.text.split('\n')[0].slice(0, 60)}`);
});

/* ------------------------------------------------------------ r0 (coordinator ruling 2): leave-page prompts */

const inputFlag = id => path.join(process.env.CHROME_BRIDGE_TAB_DIR, `${id}.input.json`);
add('new', 'input-kinds', 'r0 (a): the input kinds that mark a registered agent tab (keys, Return, paste, upload, a field hand-off focus, a click) and those that do not (wheel, native close/answer/select, move); create-only; never an unregistered tab', async () => {
  await freshRegistry();
  for (const kind of ['key', 'enter', 'paste', 'upload', 'field_focus', 'click']) {
    await register(10); await rm(inputFlag(10), { force: true });
    assert.equal(T.markAgentInput(10, kind), true, kind);
    assert.equal(JSON.parse(await readFile(inputFlag(10), 'utf8')).kind, kind);
    assert.equal(T.markAgentInput(10, 'key'), true);
    assert.equal(JSON.parse(await readFile(inputFlag(10), 'utf8')).kind, kind, 'create-only: the first kind stays');
    const rec = await T.getTab(10);
    assert.deepEqual([rec.agentInput, rec.agentInputKind], [true, kind]);
    await T.forgetTab(10);
    assert.equal(existsSync(inputFlag(10)), false, 'forgetTab removes it');
  }
  await register(10);
  for (const kind of ['wheel', 'close_tab', 'answer_dialog', 'select_tab', 'move', undefined]) assert.equal(T.markAgentInput(10, kind), false, String(kind));
  assert.equal(existsSync(inputFlag(10)), false);
  assert.equal(T.markAgentInput(99, 'key'), false, 'not a registered agent tab');
  assert.equal(existsSync(inputFlag(99)), false);
  assert.equal((await T.getTab(10)).inputTracked, true, 'this build tracks agent input on its records');
});
protection('input-kept', 'r0 (a): the agent typed on the tab since its page loaded: kept (no native read for it)', async () => {
  assert.equal(T.markAgentInput(10, 'key'), true);
});
protection('input-untracked', 'r0 (a): a record written without input tracking (an older build): unknown, kept', async () => {
  const f = path.join(process.env.CHROME_BRIDGE_TAB_DIR, '10.json');
  const { inputTracked, ...old } = JSON.parse(await readFile(f, 'utf8'));
  assert.equal(inputTracked, true);
  await writeFile(f, JSON.stringify(old));
});
protection('input-unreadable', 'r0 (a): an input flag that cannot be read: unknown, kept', async () => {
  await mkdir(inputFlag(10));   // a directory: reading it fails (EISDIR)
});
add('new', 'input-cleared', 'r0 (a): the flag stays across the same document (same URL, a fragment) and is cleared by a navigation the agent\'s record follows to another document; then the idle tab is closed', async () => {
  await freshRegistry(); world({ tabs: [10] });
  await register(10);
  assert.equal(T.markAgentInput(10, 'key'), true);
  const later = { now: Date.now() + HOUR };
  await T.noteAgentNavigation(10, url(10));
  await T.noteAgentNavigation(10, `${url(10)}#section`);
  W.windows[0].tabs[0].url = `${url(10)}#section`;
  assert.ok(existsSync(inputFlag(10)), 'same document');
  assert.deepEqual(ids((await sweep(later)).closed), [], 'kept while the same document');
  await T.noteAgentNavigation(10, 'https://shop.test/next');
  W.windows[0].tabs[0].url = 'https://shop.test/next';
  assert.equal(existsSync(inputFlag(10)), false, 'another document');
  assert.deepEqual(ids((await sweep(later)).closed), [10]);
});
interleave('input-at-send', 'r0 (a): the agent types on the tab after the selection: deferred ownership_unverified at the send boundary', 'ownership_unverified',
  async () => { assert.equal(T.markAgentInput(10, 'key'), true); });

/* The input path: press_key and click through callTool (index.js), a synthetic Session and page. */
let IN;
const ICG = 70, IBOUNDS = { left: 0, top: 0, width: 1200, height: 900 };
const iTarget = id => ({ tabId: id, windowId: 7, chromePid: 42, cgWindow: ICG, tabActive: true, minimized: false, bounds: { ...IBOUNDS }, url: url(id), title: `t${id}` });
const ISTAGES = ['activate_tab', 'activate_index', 'activate_main', 'activate_raise', 'activate_app']
  .map((stage, i) => ({ sequence: i + 1, stage, entered: true, delivery: 'sent', acknowledged: true }));
function iPage(kind, vars, tab) {
  const t = iTarget(tab == null ? 10 : Number(tab));
  if (kind === 'block') return { ok: true, blocked: null, target: t };
  if (kind === 'locate') return { ok: true, bounds: t.bounds, view: { innerWidth: 1200, innerHeight: 800, outerWidth: 1200, outerHeight: 900 },
    aim: { x: 100, y: 112 }, rect: { x: 10, y: 100, width: 200, height: 24 }, visible: { x: 10, y: 100, width: 200, height: 24 },
    hitOk: true, chain: [], tag: IN.field ? 'input' : 'button', field: IN.field ? { type: 'checkbox', autocomplete: '', name: '' } : null, url: t.url, target: t };
  if (kind === 'ack') return { ok: true, armed: true, target: t };
  if (kind === 'native-select') return { ok: true, nativeSelect: false, hasFocus: true, target: t };
  return { ok: true, target: t };
}
function inputBridge() {
  const fake = Object.fromEntries(idx.__bridgeKeysForTests().map(k => [k, async () => { throw new Error(`B.${k} reached in sweep1 input test`); }]));
  return Object.assign(fake, {
    pageDialog: async () => ({ ok: true, open: false }),
    keepAwake: () => () => {},
    ensureScreenAwake: async () => ({ locked: false, displays: 1, woke: false }),
    axInput: async () => ({ ok: true, frontmost: true, windowMatches: true, nodeFound: true, documentToken: 'doc1', focusedDocumentToken: 'doc1',
      menuOpen: false, nativeMenuOpen: false, nativePopup: false }),
    pageScript: async (kind, vars = {}) => `fakePage(${JSON.stringify(kind)}, ${JSON.stringify(vars)})`,
    evalInPage: async (src, tab) => JSON.parse(vm.runInNewContext(src, { fakePage: (k, v) => JSON.stringify(iPage(k, v, tab)) })),
    pageContentRect: async () => ({ ok: false }),
    chromeInfo: async tab => iTarget(tab == null ? 10 : Number(tab)),
    listTabs: async () => ({ ok: true, frontmost: 'Google Chrome', chromePid: 42, windows: [{ id: 7, index: 1, minimized: false, mode: 'normal',
      tabs: [{ id: 10, url: url(10), title: 't10', active: true }] }] }),
    openInputSession: async () => {
      let held = false;
      return {
        get interrupted() { return null; },
        request: async req => {
          if (['click', 'key', 'type', 'paste'].includes(req.op)) IN.sends.push({ op: req.op, flagged: existsSync(inputFlag(10)) });
          if (req.op === 'hold') { held = true; return { ok: true, epoch: 1, pointer: { x: 10, y: 20 }, heldAt: Date.now() }; }
          if (req.op === 'recordNativeScene') return { ok: true, epoch: 1, restoreToken: 'r'.repeat(64) };
          if (req.op === 'nativeChrome' && req.intent?.kind === 'activate') return { ok: true, inputDelivery: 'sent', stages: ISTAGES, epoch: 1,
            operationId: req.operationId, ...iTarget(10), windowIndex: 1, frontmost: 'Google Chrome', frontmostPid: 42, waitedMs: 0, targetOnTop: true,
            keyWindowIsTarget: true, frontmostChanged: false, prevFrontPutBack: false,
            geometry: { mode: 'fit-current', beforeBounds: { ...IBOUNDS }, displayId: 1, branch: 'usable', changed: false, possiblyChanged: false } };
          if (req.op === 'veil') return { ok: true, held, takeover: { active: held } };
          return { ok: true, epoch: 1, operationId: req.operationId, stages: [], inputDelivery: req.op === 'nativeChrome' ? 'sent' : undefined,
            inputMonitor: true, takeover: { active: held }, postedInput: 1, ...(req.op === 'warp' ? { verified: true, warped: req.to } : {}) };
        },
        close: async () => { held = false; return { ok: true, takeover: { active: false, swallowedKeys: 0, swallowedPointer: 0 } }; },
      };
    },
    snapshotScene: async () => ({ appPid: 99, chromeWindow: 7, chromeTab: 10 }),
    restoreScene: async (_scene, options) => { await options.native({ kind: 'restoreScene' }, { policy: 'restore' }); return { ok: true, appFrontmost: true }; },
    activateChrome: B.activateChrome,
    selectTab: async (id, o) => { await o.native({ kind: 'selectTab', tabId: id, windowId: o.windowId }); return { ok: true, ...iTarget(id), changed: false }; },
    openNavigationObserver: async () => ({ startedAt: Date.now(), untouched: async () => true, close: async () => {} }),
    cgevent: async args => {
      if (args[0] === 'displays') return { displays: [] };
      if (args[0] === 'mousepos') return { x: 10, y: 20 };
      if (args[0] === 'windowsat') return { windows: [] };
      if (args[0] === 'idle') return { ok: true, idle: 100, keyIdle: 100, clickIdle: 100, held: [], heldCodes: [] };
      throw new Error(`B.cgevent ${args[0]} reached in sweep1 input test`);
    },
  });
}
async function inputWorld(o = {}) {
  await freshRegistry();
  for (const t = Date.now(); idx.__taskHoldForTests() && Date.now() - t < 3000;) await sleep(20);
  idx.__resetPanelTaskForTests(); idx.__resetLedgerForTests(); idx.__resetNativeTargetsForTests?.(); idx.__resetShotsForTests?.();
  idx.__setTakeoverForTests?.(true);
  idx.__setRetryForTests?.({ maxMs: 5_000, pauseMs: 10 });
  await writeSettings({ paused: false, notify: false, inputMode: 'auto', inputSpeed: 1 });
  IN = { field: false, sends: [], ...o };
  idx.__setBridgeForTests(inputBridge());
  await register(10);
}
add('new', 'input-press-key', 'r0 (a): press_key through callTool marks the tab (kind key) before the key is sent; a sweep then keeps it', async () => {
  await inputWorld();
  const r = await call('press_key', { tab: 10, key: 'enter' });
  assert.equal(r.isError, false, r.text);
  assert.deepEqual(IN.sends.map(x => [x.op, x.flagged]), [['key', true]], 'flagged before the key request');
  const rec = await T.getTab(10);
  assert.deepEqual([rec.agentInput, rec.agentInputKind], [true, 'key']);
  world({ tabs: [10] });
  assert.deepEqual(ids((await sweep({ now: Date.now() + HOUR })).closed), []);
});
add('new', 'input-click', 'r0 (a): a click on a form field marks the tab (before the click is sent); a click on a link or button does not', async () => {
  await inputWorld({ field: false });
  const b = await call('click', { tab: 10, marker: 1 });
  assert.equal(b.isError, false, b.text);
  assert.deepEqual(IN.sends.map(x => x.op), ['click']);
  assert.equal(existsSync(inputFlag(10)), false, 'a button click leaves no flag');
  await inputWorld({ field: true });
  const f = await call('click', { tab: 10, marker: 1 });
  assert.equal(f.isError, false, f.text);
  assert.deepEqual(IN.sends.map(x => [x.op, x.flagged]), [['click', true]], 'flagged before the field click');
  assert.equal((await T.getTab(10)).agentInputKind, 'click');
});

/* (b): a prompt that still appears: closeBlocked, never answered, one notification after the sweep (index.js sweep). */
add('new', 'prompt-notice', 'r0 (b): two idle tabs whose closes leave a leave-page prompt: both closeBlocked, nothing answered, exactly one notification after the sweep (zh and en, a count only); none on the next sweep, none for a block without a prompt, none when notifications are off', async () => {
  const sends = [];
  idx.__notifyForTests({ send: t => sends.push(t), everyMs: 60_000 });
  try {
    for (const lang of ['zh', 'en']) {
      process.env.CHROME_BRIDGE_UI_LANG = lang;
      await freshRegistry(); world({ tabs: [10, 11], closeMode: 'prompt' });
      await register(10); await register(11);
      sends.length = 0;
      const r = await idx.__sweepForTests({ ttlMs: TTL, lockDir: LOCK, confirmMs: 300, pollMs: 50 });
      assert.deepEqual(ids(r.blocked).sort(), [10, 11], JSON.stringify(r));
      assert.equal(r.blocked.every(t => t.promptPending === true), true);
      for (const id of [10, 11]) assert.equal((await T.getTab(id)).closeBlocked, true);
      assert.equal(W.ops.filter(o => o.op === 'nativeChrome').every(o => o.intent.kind === 'closeTab'), true, 'no dialog answered');
      assert.equal(sends.length, 1, `exactly one notification: ${JSON.stringify(sends)}`);
      assert.match(sends[0], lang === 'zh' ? /^2 个空闲的 agent 标签在问你是否离开网页/ : /^2 idle AI tabs are asking whether to leave the page/);
      assert.doesNotMatch(sends[0], /shop\.test|https?:|t10|t11/, 'no URL, host or title');
      evidence.push(`prompt-notice ${lang}: ${sends[0]}`);
      sends.length = 0;
      await idx.__sweepForTests({ ttlMs: TTL, lockDir: LOCK, confirmMs: 300, pollMs: 50 });
      assert.equal(sends.length, 0, 'not retried, not told again');
    }
    process.env.CHROME_BRIDGE_UI_LANG = 'zh';
    await freshRegistry(); world({ tabs: [10], closeMode: 'stale_sent' });
    await register(10);
    const r2 = await idx.__sweepForTests({ ttlMs: TTL, lockDir: LOCK, confirmMs: 300, pollMs: 50 });
    assert.deepEqual(ids(r2.blocked), [10]);
    assert.equal(sends.length, 0, 'a block without a prompt is not told as one');
    idx.__notifyForTests({ send: t => sends.push(t), everyMs: 60_000, enabled: false });
    await freshRegistry(); world({ tabs: [10], closeMode: 'prompt' });
    await register(10);
    await idx.__sweepForTests({ ttlMs: TTL, lockDir: LOCK, confirmMs: 300, pollMs: 50 });
    assert.equal(sends.length, 0, 'notifications off');
    assert.equal(idx.leavePromptNotice(1).zh, '一个空闲的 agent 标签在问你是否离开网页（可能有未保存的内容）。MyChrome 没有替你回答，也不会再自动关闭它；请到 Chrome 看一下。');
    assert.equal(idx.leavePromptNotice(1).en, 'An idle AI tab is asking whether to leave the page (there may be unsaved changes). MyChrome did not answer and will not try to close it again; please take a look in Chrome.');
  } finally { idx.__notifyForTests({ send: () => {}, everyMs: 60_000, enabled: false }); delete process.env.CHROME_BRIDGE_UI_LANG; }
});

/* ------------------------------------------------------------ run */

let passed = 0, failed = 0;
try {
  for (const kind of ['new', 'kept']) {
    for (const c of cases.filter(x => x.kind === kind && (!ONLY || ONLY.includes(x.name)))) {
      try { await c.fn(); passed++; console.log(`  ok  [${kind}] ${c.name}: ${c.label}`); }
      catch (e) { failed++; console.log(`FAIL  [${kind}] ${c.name}: ${c.label}\n${e.stack}`); }
    }
  }
  assert.ok(passed + failed > 0, `no case named ${ONLY}`);
} finally {
  T.__setBridgeForTests(null);
  await rm(tmp, { recursive: true, force: true }).catch(() => {});
}
for (const line of evidence) console.log(`  evidence  ${line}`);
console.log(`\nsweep-close: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
