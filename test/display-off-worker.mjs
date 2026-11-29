/* SCREEN1 fixture: one MyChrome worker (the production src/index.js and its callTool) with a fake bridge and a fake power
 * adapter, over a shared fake display (a JSON file) and a shared append-only event log. Nothing reaches Chrome, the input
 * helper, pmset or caffeinate: every B.* is a fake (keys not faked throw), the power adapter's sleep only flips the fake
 * display, and the module never arms the production service (that happens only in index.js's main block).
 * Imported by test/display-off.test.mjs (worker A, in process); forked as a child it is worker B (IPC commands). The real
 * shared input lease (src/lock.js, CHROME_BRIDGE_LOCK) is the same directory for both. */
import './isolate-settings.mjs';
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

/** Shared paths under the case directory (the parent creates it). */
export function paths(dir) {
  return { lock: path.join(dir, 'lock', 'input.lock'), state: path.join(dir, 'support', 'display-off.json'),
    display: path.join(dir, 'display.json'), events: path.join(dir, 'events.log'), gate: name => path.join(dir, `gate-${name}`) };
}
/** The environment a worker needs before src/index.js loads. */
export function workerEnv(dir, name) {
  const p = paths(dir);
  return { HOME: path.join(dir, `home-${name}`), CHROME_BRIDGE_TAB_DIR: path.join(dir, `tabs-${name}`), CHROME_BRIDGE_LOCK: p.lock,
    CHROME_BRIDGE_AGENT_STATE: path.join(dir, `agent-${name}.json`), CHROME_BRIDGE_DISPLAY_OFF: p.state, CHROME_BRIDGE_NOTIFY: '0',
    CHROME_BRIDGE_AGENT_NAME: `screen1-${name}`, CHROME_BRIDGE_HABITS: 'off', CHROME_BRIDGE_MENUBAR: '0', CHROME_BRIDGE_LANG: 'zh',
    CHROME_BRIDGE_WARM: '0', CHROME_BRIDGE_SWEEP: '0' };
}

const BOUNDS = { left: 0, top: 0, width: 1200, height: 900 };
const target = id => ({ tabId: id, windowId: 7, chromePid: 42, cgWindow: 70, tabActive: true, minimized: false,
  bounds: { ...BOUNDS }, url: `https://shop.test/t${id}`, title: `t${id}` });
function page(kind, tab) {
  const t = target(tab == null ? 10 : Number(tab));
  if (kind === 'block') return { ok: true, blocked: null, target: t };
  if (kind === 'read') return { ok: true, target: t, text: `Readable fixture ${t.tabId}`, hint: '', count: 1, opaque: 0, visibility: 'visible', outline: [] };
  if (kind === 'ack') return { ok: true, armed: true, target: t };
  if (kind === 'native-select') return { ok: true, nativeSelect: false, hasFocus: true, target: t };
  throw new Error(`unexpected page script ${kind}`);
}
const readJson = p => { try { return JSON.parse(readFileSync(p, 'utf8')); } catch { return null; } };
const writeJson = (p, v) => { mkdirSync(path.dirname(p), { recursive: true }); const t = `${p}.${process.pid}.tmp`; writeFileSync(t, JSON.stringify(v)); renameSync(t, p); };
const INPUT_OPS = new Set(['hold', 'click', 'key', 'type', 'paste', 'wheel', 'move', 'nativeChrome', 'begin', 'bindNativeTarget']);
const POSTS = new Set(['click', 'key', 'type', 'paste', 'wheel', 'move']);

/**
 * Boot worker `name` in this process (env must already hold workerEnv). Returns its controls:
 *   state   per-worker fixture knobs: swallowedKeys, abortedBy, infoThrows, onIdle(), onSleep()
 *   run(tool, args)  one production callTool
 *   arm(on)  arm display-off mode with the fake adapter (false: disarm)
 */
export async function boot(name, dir) {
  const p = paths(dir);
  const idx = await import('../src/index.js');
  const T = await import('../src/tabs.js');
  const S = await import('../src/settings.js');
  const { BridgeError } = await import('../src/bridge.js');
  const log = e => appendFileSync(p.events, `${name} ${e}\n`);
  const display = () => readJson(p.display) || { asleep: false, locked: false, lastUserInputAt: 0 };
  const state = { swallowedKeys: 0, abortedBy: null, infoThrows: false, sessionThrows: false, stopAfterKey: null, closed: false,
    onIdle: null, onSleep: null, onKey: null, calls: [],
    // r1: the sleep has no effect; display reads fail or hang (ms); the idle read hangs (ms) once the session closed;
    // the sleep rejects after `afterMs` ({ afterMs, settled }).
    sleepNoEffect: false, displaysRead: 'ok', idleHangClosedMs: 0, sleepReject: null };
  const note = e => state.calls.push(e);
  const lockOwner = () => readJson(path.join(p.lock, 'owner.json'))?.pid ?? null;

  const fake = Object.fromEntries(idx.__bridgeKeysForTests().map(k => [k, async () => { throw new Error(`B.${k} reached in the SCREEN1 fixture`); }]));
  Object.assign(fake, {
    pageDialog: async () => { note('dialog probe'); return { ok: true, known: true, open: false }; },
    axMenuState: async () => ({ ok: true, known: true, menuOpen: false }),
    keepAwake: (o) => { const kind = o?.systemOnly === true ? '-i' : o === undefined ? '-d' : `bad:${JSON.stringify(o)}`; log(`keepawake ${kind}`); note(`keepawake ${kind}`); return () => { log(`keepawake_stop ${kind}`); note(`keepawake_stop ${kind}`); }; },
    ensureScreenAwake: async () => {
      const d = display();
      log(`screen_check lock=${lockOwner() === process.pid ? 'mine' : lockOwner() ? 'other' : 'none'}`);
      note('screen check');
      if (d.asleep) { writeJson(p.display, { ...d, asleep: false }); log('wake'); }
      return { woke: !!d.asleep, displays: 1, locked: !!d.locked };
    },
    axInput: async () => ({ ok: true, pid: 42, expectedWindow: 70, frontmost: true, windowMatches: true, nodeFound: true, documentToken: 'doc1',
      focusedDocumentToken: 'doc1', menuOpen: false, menuState: 'closed', nativeMenuOpen: false, nativePopup: false, blocker: null }),
    pageScript: async (kind, vars = {}) => `fakePage(${JSON.stringify(kind)}, ${JSON.stringify(vars)})`,
    evalInPage: async (src, tab) => {
      const kinds = [...src.matchAll(/fakePage\("([\w-]+)"/g)].map(m => m[1]);
      note(`eval ${kinds.join('+')}`);
      return JSON.parse(vm.runInNewContext(src, { fakePage: (k) => JSON.stringify(page(k, tab)) }));
    },
    pageContentRect: async () => ({ ok: false }),
    chromeInfo: async tab => {
      if (state.infoThrows) throw Object.assign(new Error('chromectl: no window (fixture)'), { code: 'chrome_error' });
      return target(tab == null ? 10 : Number(tab));
    },
    listTabs: async () => ({ ok: true, frontmost: 'Google Chrome', chromePid: 42, windows: [{ id: 7, index: 1, minimized: false, mode: 'normal',
      tabs: [10, 11].map(id => ({ id, url: target(id).url, title: `t${id}`, active: id === 10 })) }] }),
    profiles: async () => ({ default: 'Default', profiles: [{ dir: 'Default', name: 'Me', user: 'me', appleEventsJS: true }] }),
    openInputSession: async () => {
      note('open session');
      if (state.sessionThrows) { log('session_failed'); throw Object.assign(new BridgeError('session_failed', '❌ fixture: the input helper did not start'), { inputDelivery: 'not_sent' }); }
      state.closed = false;
      let held = false, stopped = null;
      return {
        request: async req => {
          if (INPUT_OPS.has(req.op)) {
            const d = display();
            log(`input ${req.op}${d.asleep ? ' while_asleep' : ''}`);
            note(`session ${req.op}`);
            // A posted key or click resets the HID idle clock as the user's own input would (cgevent idle cannot tell them apart).
            if (POSTS.has(req.op)) writeJson(p.display, { ...d, lastPostAt: Date.now() });
          }
          if (req.op === 'key' && state.onKey) await state.onKey();
          if (req.op === 'key' && state.stopAfterKey) stopped = state.stopAfterKey;
          if (req.op === 'status' && stopped) return { ok: true, epoch: 1, takeover: { active: true, aborted: true, abortedBy: stopped } };
          if (req.op === 'hold') { held = true; return { ok: true, epoch: 1, pointer: { x: 10, y: 20 }, heldAt: Date.now() }; }
          if (req.op === 'recordNativeScene') return { ok: true, epoch: 1, restoreToken: 'r'.repeat(64) };
          if (req.op === 'routed') return { ok: true, allToChrome: true, ms: 1 };
          if (req.op === 'veil') return { ok: true, held, takeover: { active: held } };
          return { ok: true, epoch: 1, operationId: req.operationId, stages: [], inputDelivery: req.op === 'nativeChrome' ? 'sent' : undefined,
            inputMonitor: true, takeover: { active: held }, ...(req.op === 'warp' ? { verified: true, warped: req.to } : {}) };
        },
        close: async () => {
          note('session close'); log('session_close');
          held = false; state.closed = true;
          const by = stopped || state.abortedBy, aborted = by ? { aborted: true, abortedBy: by } : {};
          return { ok: true, lastPostedAt: Date.now(), takeover: { active: false, swallowedKeys: state.swallowedKeys, swallowedPointer: 0, ...aborted } };
        },
      };
    },
    snapshotScene: async () => ({ appPid: 99, chromeWindow: 7, chromeTab: 10 }),
    restoreScene: async (_scene, options) => { await options.native({ kind: 'restoreScene' }, { policy: 'restore' }); return { ok: true, appFrontmost: true }; },
    activateChrome: async (id, hint, opts) => {
      await opts.native({ kind: 'activate', tabId: id, windowId: hint?.windowId ?? 7 });
      return { ok: true, targetOnTop: true, ...target(id), frontmostPid: 42, keyWindowIsTarget: true,
        geometry: { mode: 'fit-current', beforeBounds: { ...BOUNDS }, displayId: 1, branch: 'usable', changed: false, possiblyChanged: false } };
    },
    selectTab: async (id, o) => { await o.native({ kind: 'selectTab', tabId: id, windowId: o.windowId }); return { ok: true, ...target(id), changed: false }; },
    openNavigationObserver: async () => ({ startedAt: Date.now(), untouched: async () => true, close: async () => {} }),
    cgevent: async args => {
      const d = display();
      // No display geometry (as test/small5.test.mjs): the agent-window layout keeps the window where it is.
      if (args[0] === 'displays') {
        if (state.displaysRead === 'throw') throw new BridgeError('cgevent_failed', 'fixture: display read failed');
        if (typeof state.displaysRead === 'number') await new Promise(r => setTimeout(r, state.displaysRead));
        return { ok: true, displays: [], locked: !!d.locked, displaysAsleep: !!display().asleep };
      }
      if (args[0] === 'mousepos') return { x: 10, y: 20 };
      if (args[0] === 'windowsat') return { windows: [] };
      if (args[0] !== 'idle') throw new Error(`B.cgevent ${args[0]} reached in the SCREEN1 fixture`);
      note('idle');
      if (state.onIdle) await state.onIdle();
      if (state.closed && state.idleHangClosedMs) await new Promise(r => setTimeout(r, state.idleHangClosedMs));
      const last = Math.max(Number(d.lastUserInputAt) || 0, Number(d.lastPostAt) || 0);
      return { ok: true, idle: last ? Math.max(0, (Date.now() - last) / 1000) : 100, keyIdle: 100, held: [], clickIdle: 100 };
    },
  });

  /** The fake power adapter: plain files in the case directory; the sleep only flips the fake display (gate: paused). */
  const adapter = {
    now: () => Date.now(),
    readFile: f => readFileSync(f, 'utf8'),
    writeFileAtomic: (f, text) => { mkdirSync(path.dirname(f), { recursive: true }); const t = `${f}.${process.pid}.tmp`; writeFileSync(t, text); renameSync(t, f); },
    listDir: d => readdirSync(d),
    removeFile: f => rmSync(f, { force: true }),
    alive: pid => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } },
    endWake: () => log('end_wake'),
    sleepDisplays: async () => {
      log(`sleep_start lock=${lockOwner() === process.pid ? 'mine' : lockOwner() ? 'other' : 'none'}`);
      note('sleep');
      for (const t0 = Date.now(); existsSync(p.gate(name)) && Date.now() - t0 < 15_000;) await new Promise(r => setTimeout(r, 20));
      if (state.onSleep) await state.onSleep();
      if (state.sleepReject) {
        await new Promise(r => setTimeout(r, state.sleepReject.afterMs));
        log(`sleep_rejected settled=${state.sleepReject.settled} lock=${lockOwner() === process.pid ? 'mine' : lockOwner() ? 'other' : 'none'}`);
        throw Object.assign(new Error('fixture sleep'), { code: state.sleepReject.settled ? 'display_sleep_timeout' : 'display_sleep_unconfirmed', settled: state.sleepReject.settled });
      }
      if (!state.sleepNoEffect) writeJson(p.display, { ...display(), asleep: true });
      log(`sleep_done lock=${lockOwner() === process.pid ? 'mine' : lockOwner() ? 'other' : 'none'}`);
    },
  };

  idx.__recordForTests(true);
  idx.__notifyForTests({ send: () => {}, everyMs: 60_000 });
  idx.__setBridgeForTests(fake);
  idx.__setCallBudgetForTests(100_000);
  idx.__setRetryForTests({ maxMs: 20_000, pauseMs: 50 });
  S.writeSettings({ inputMode: 'auto', inputSpeed: 1 });
  await T.registerTab(name === 'A' ? 10 : 11, target(name === 'A' ? 10 : 11).url, { windowId: 7, agentName: `screen1-${name}` });

  return {
    idx, state, paths: p, log, display,
    arm(on = true) {
      if (typeof idx.__setDisplayOffForTests !== 'function') throw new Error('src/index.js has no display-off mode (__setDisplayOffForTests)');
      return idx.__setDisplayOffForTests(on ? adapter : null, { file: p.state });
    },
    async run(tool, args) {
      const started = Date.now();
      const r = await idx.callTool({ params: { name: tool, arguments: args } }, {});
      return { text: r.content.filter(c => c.type === 'text').map(c => c.text).join('\n'), isError: !!r.isError,
        error: r.structuredContent?.error || null, ms: Date.now() - started };
    },
  };
}

/* Forked as worker B: boot, then answer the parent's commands. */
if (process.env.SCREEN1_WORKER && process.send) {
  const w = await boot(process.env.SCREEN1_WORKER, process.env.SCREEN1_DIR).catch(e => ({ bootError: e }));
  const reply = m => { try { process.send(m); } catch {} };
  if (w.bootError) reply({ t: 'ready', error: String(w.bootError.stack || w.bootError) });
  else reply({ t: 'ready', pid: process.pid });
  process.on('message', async m => {
    try {
      if (m.t === 'arm') { await w.arm(m.on); reply({ t: 'done', id: m.id }); }
      else if (m.t === 'state') { Object.assign(w.state, m.patch); reply({ t: 'done', id: m.id }); }
      else if (m.t === 'run') reply({ t: 'done', id: m.id, result: await w.run(m.tool, m.args) });
      else if (m.t === 'hold') reply({ t: 'done', id: m.id, result: !!w.idx.__taskHoldForTests() });
      else if (m.t === 'exit') { reply({ t: 'done', id: m.id }); setTimeout(() => process.exit(0), 20); }
    } catch (e) { reply({ t: 'done', id: m.id, error: String(e.stack || e) }); }
  });
  process.on('disconnect', () => process.exit(0));
}
