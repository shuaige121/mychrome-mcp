/**
 * CONT7-CORE r2 (contracts-batch7.md, Amendment r4): the continuation gate, kept simple.
 *
 * A hand-off (wait_for_user) stays PENDING until the user clicks Continue in MyChrome (cbmenu writes
 * <support>/continue-requests/<pid>-<id>.json = {handoffId, generation, at}; accepted only when it names this worker's
 * pending hand-off and its current generation; deleted either way),
 * or answers the client's elicitation dialog `accept` + `continue:true`, or the hand-off is abandoned (Stop/Esc×2, the
 * agent's `done`). Return, navigation, a cleared challenge, the window running out, a pause or a new task_plan end only
 * the observation display. While pending, input on the tab is refused; after Continue the next input needs a complete,
 * successful read_page of the same tab that began after the click; that input resumes the task (the entry is gone).
 * A challenge seen again after Continue opens a new generation (Continue again). State: this worker's memory only
 * (hot-swap carry: CONT7-INTEG). Same-user trust, like every other MyChrome file. Shape: runs/CONT7-CORE/protocol.md.
 */
import { readdirSync, readFileSync, renameSync, rmSync } from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

export const ELICIT_MAX_WAIT_MS = 60_000;     // one call waits at most this long for the dialog
export const ELICIT_MIN_WAIT_MS = 1000;       // less budget left: this call opens no dialog
export const ELICIT_LISTEN_MS = 10 * 60_000;  // an unanswered dialog is still listened to (late accept), then cancelled
export const POLL_MS = 250;                   // how often a waiting call looks for the panel's request file

const posInt = v => Number.isSafeInteger(v) && v > 0;
const isId = v => typeof v === 'string' && /^[A-Za-z0-9-]{8,64}$/.test(v);

/** The panel's request, exactly {handoffId, generation, at} (protocol.md §2), or null. */
export function validRequest(v) {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  const keys = Object.keys(v).sort().join(',');
  if (keys !== 'at,generation,handoffId' || !isId(v.handoffId) || !posInt(v.generation) || !posInt(v.at)) return null;
  return { handoffId: v.handoffId, generation: v.generation, at: v.at };
}

/** The elicitation request: a form with one boolean, no URL or page text. */
export function consentRequest(e, english = false) {
  const message = english
    ? `MyChrome: tab ${e.tabId} was handed to you${e.agent ? ` by ${e.agent}` : ''}. When you are done there, let the AI continue?`
    : `MyChrome：标签 ${e.tabId} 交给你处理${e.agent ? `（${e.agent}）` : ''}。处理完后，让 AI 继续操作这个页面吗？`;
  return { mode: 'form', message, requestedSchema: { type: 'object', properties: { continue: { type: 'boolean',
    title: english ? 'Continue' : '继续', description: english ? 'Let the AI continue on this tab' : '让 AI 继续操作这个标签' } },
    required: ['continue'] } };
}

/**
 * Options: requestDir + requestPrefix (the panel's request files for this worker: `<prefix><handoffId>.json`),
 * onChange() (the worker republishes its task-state file: `published()`), onContinued(entry) (BREAKER1: a Continue was
 * accepted), elicit(params, {signal, timeout}) and
 * supportsElicitation() (the MCP server's), english(), stopToken() (the server's TASK_CANCELLED), now, setTimer (tests).
 */
export function createContinuations(o = {}) {
  const now = o.now || Date.now;
  const setTimer = o.setTimer || setTimeout;   // a waiting call's own timer: kept referenced (the wait is bounded)
  const safe = (f, d) => { try { return f(); } catch { return d; } };
  const entries = new Map();   // tabId → entry
  const ended = new Map();     // resume token → why the hand-off ended (the last 100)
  const stats = { dialogs: 0, requests: 0, accepted: 0 };
  let watch = null;

  const notify = e => { for (const f of e.waiters.splice(0)) f(); };
  const publish = () => { try { o.onChange?.(); } catch { /* the panel shows nothing new; the gate is this memory */ } };
  function arm() {
    // A click lands with no call running. (A Stop is applied where the state is used, and before its mark is cleared.)
    if (entries.size && !watch) { watch = setInterval(() => pollRequest(), POLL_MS); watch.unref?.(); }
    else if (!entries.size && watch) { clearInterval(watch); watch = null; }
  }
  function end(e, why) {
    if (entries.get(e.tabId) !== e) return;
    entries.delete(e.tabId);
    ended.set(e.token, why);
    if (ended.size > 100) ended.delete(ended.keys().next().value);
    if (e.ask?.state === 'open') e.ask.ctl.abort(why);
    e.gone = why;
    notify(e);
    publish();
    arm();
  }
  /** A Stop (TASK_CANCELLED taking a new value) abandons the hand-offs of that task — or of no task — at once. */
  function syncStop() {
    const t = safe(() => o.stopToken?.() ?? null, null);
    for (const e of [...entries.values()]) {
      if (t && t !== e.stopSeen && (!e.task || e.task === t)) end(e, 'stopped');
      else e.stopSeen = t;
    }
  }
  function continueWith(e, source, at) {
    if (!e || e.gone || e.state !== 'pending') return false;
    Object.assign(e, { state: 'continued', source, continuedAt: at, readProof: false });
    if (e.ask?.state === 'open' && source !== 'elicitation') e.ask.ctl.abort('continued');
    safe(() => o.onContinued?.(e));   // BREAKER1: the user resumed (src/index.js ends its repeat blocks)
    notify(e);
    publish();
    return true;
  }
  /** The panel's Continue requests for this worker (each claimed by rename, so applied once, then deleted): accepted
   * only when the file's id, the content's handoffId and a pending hand-off agree and the generation is its current
   * one. Anything else is deleted and ignored. */
  function pollRequest() {
    if (!o.requestDir || !o.requestPrefix) return;
    let names;
    try { names = readdirSync(o.requestDir); } catch { return; }
    for (const name of names) {
      if (!name.startsWith(o.requestPrefix) || !name.endsWith('.json')) continue;
      const file = path.join(o.requestDir, name), claimed = `${file}.${randomUUID()}.claimed`;
      try { renameSync(file, claimed); } catch { continue; }
      let req = null;
      try { req = validRequest(JSON.parse(readFileSync(claimed, 'utf8'))); } catch {}
      finally { rmSync(claimed, { force: true }); }
      if (!req || name !== `${o.requestPrefix}${req.handoffId}.json`) continue;
      stats.requests++;
      const e = [...entries.values()].find(x => x.handoffId === req.handoffId);
      if (e && e.generation === req.generation) continueWith(e, 'panel', req.at);
    }
  }
  const refresh = () => { syncStop(); pollRequest(); };

  /* ---- the client's dialog: one per generation; the call's wait bounded; a late answer still counts */
  function openDialog(e) {
    if (e.ask?.generation === e.generation && e.ask.state !== 'aborted') return e.ask;   // one dialog per generation
    if (typeof o.elicit !== 'function' || !safe(() => o.supportsElicitation?.(), false)) return null;
    const ctl = new AbortController();
    const a = { state: 'open', ctl, generation: e.generation };
    e.ask = a;
    stats.dialogs++;
    a.promise = Promise.resolve()
      .then(() => o.elicit(consentRequest(e, !!safe(() => o.english?.(), false)), { signal: ctl.signal, timeout: ELICIT_LISTEN_MS }))
      .then(res => {
        const yes = res && res.action === 'accept' && res.content && res.content.continue === true;
        a.state = yes ? 'accepted' : res?.action === 'cancel' ? 'cancelled' : res?.action === 'decline' || res?.action === 'accept' ? 'declined' : 'failed';
        // Bound to the generation it asked about: a renewed or ended hand-off is not continued by an old answer.
        if (yes && entries.get(e.tabId) === e && e.generation === a.generation && continueWith(e, 'elicitation', now())) stats.accepted++;
        notify(e);
      }, () => { a.state = ctl.signal.aborted ? 'aborted' : 'failed'; notify(e); });
    return a;
  }
  /** Wait for `e` to be continued or to end, until `until` (epoch ms), `signal`, or `stop()`.
   * → continued | ended | timeout | aborted | stopped */
  async function waitFor(e, { until = Infinity, signal = null, stop = null } = {}) {
    for (;;) {
      refresh();
      if (e.gone) return 'ended';
      if (e.state === 'continued') return 'continued';
      if (signal?.aborted) return 'aborted';
      if (stop?.()) return 'stopped';
      const left = until - now();
      if (!(left > 0)) return 'timeout';
      let timer, onAbort;
      await new Promise(resolve => {
        e.waiters.push(resolve);
        timer = setTimer(resolve, Math.min(POLL_MS, left));
        if (signal) { onAbort = resolve; signal.addEventListener('abort', onAbort, { once: true }); }
      });
      clearTimeout(timer);
      if (signal && onAbort) signal.removeEventListener('abort', onAbort);
    }
  }
  /** Show the dialog (if the client has it) and wait at most min(budget left − reserve, 60 s) for click or answer. */
  async function ask(e, { signal = null, deadline = null, reserve = 0 } = {}) {
    const wait = Number.isFinite(deadline) ? Math.min(deadline - now() - (reserve || 0), ELICIT_MAX_WAIT_MS) : NaN;
    if (!(wait >= ELICIT_MIN_WAIT_MS)) return 'no_time';
    const a = openDialog(e);
    if (!a) return 'unsupported';
    const out = await waitFor(e, { until: now() + wait, signal, stop: () => a.state !== 'open' });
    if (out === 'aborted' && a.state === 'open') a.ctl.abort('call_cancelled');   // the dialog goes with the call
    return out === 'continued' ? 'accepted' : out === 'timeout' ? 'timeout' : out === 'aborted' ? 'aborted' : a.state;
  }

  function lookup(target) {
    refresh();
    const e = target && entries.get(Number(target.tabId));
    if (!e) return null;
    // The tab id under another Chrome process belongs to a new Chrome session: the handed-off page is gone.
    if (posInt(target.chromePid) && e.chromePid != null && target.chromePid !== e.chromePid) { end(e, 'chrome_restarted'); return null; }
    return e;
  }
  const phaseOf = e => e.state === 'pending' ? 'pending' : e.readProof ? 'ready' : 'read_needed';

  return {
    /** A new hand-off on `tabId` (wait_for_user without resume): pending, generation 1; an older one on the tab is replaced. */
    begin({ tabId, chromePid = null, windowId = null, token, task = '', agent = '' }) {
      const old = entries.get(Number(tabId));
      if (old) end(old, 'replaced');
      const t = now();
      const e = { handoffId: randomUUID(), generation: 1, tabId: Number(tabId), chromePid: posInt(chromePid) ? chromePid : null,
        windowId: posInt(windowId) ? windowId : null, token: String(token), task: String(task ?? ''), agent: String(agent ?? '').slice(0, 40),
        since: t, generationAt: t, state: 'pending', source: null, continuedAt: null, readProof: false, ask: null, waiters: [],
        stopSeen: safe(() => o.stopToken?.() ?? null, null), gone: null };
      entries.set(e.tabId, e);
      publish();
      arm();
      return e;
    },
    byToken: token => [...entries.values()].find(e => e.token === String(token)) || null,
    endedWhy: token => ended.get(String(token)) ?? null,
    forTab: tabId => entries.get(Number(tabId)) || null,
    tabs: () => [...entries.keys()],
    any: () => entries.size > 0,
    /** Abandon: Stop/Esc×2 (syncStop), the agent's done (all of this worker's hand-offs). */
    abandon(why = 'done') { for (const e of [...entries.values()]) end(e, why); },
    syncStop,
    /** A challenge seen again on the tab after Continue: a new generation, pending again (Continue again). */
    challenged(tabId) {
      const e = entries.get(Number(tabId));
      if (!e || e.state !== 'continued') return false;
      if (e.ask?.state === 'open') e.ask.ctl.abort('renewed');
      Object.assign(e, { generation: e.generation + 1, generationAt: now(), state: 'pending', source: null, continuedAt: null, readProof: false });
      notify(e);
      publish();
      return true;
    },
    /** The input gate: {admit:true} | {admit:false, phase:'pending'|'read_needed', entry}. */
    check(target) {
      const e = lookup(target);
      if (!e) return { admit: true, entry: null };
      const phase = phaseOf(e);
      return phase === 'ready' ? { admit: true, entry: e } : { admit: false, phase, entry: e };
    },
    /** The final input boundary: as check; an admitted hand-off is resumed (its entry ends here). */
    consume(target) {
      const c = this.check(target);
      if (c.admit && c.entry) end(c.entry, 'resumed');
      return c;
    },
    /** read_page begins: which hand-offs were already continued (tab named: that one; else all). */
    readStart(tabId = null) {
      refresh();
      const snap = new Map();
      for (const e of entries.values()) if (e.state === 'continued' && (tabId == null || e.tabId === Number(tabId))) snap.set(e.handoffId, e.generation);
      return snap;
    },
    /** read_page completed successfully on `target`: the read proof, for a Continue that came before the read began. */
    readDone(snap, target) {
      if (!snap?.size || !target || !posInt(target.tabId)) return false;
      const e = lookup(target);
      if (!e || e.state !== 'continued' || snap.get(e.handoffId) !== e.generation) return false;
      if (e.chromePid == null && posInt(target.chromePid)) e.chromePid = target.chromePid;
      e.readProof = true;
      publish();
      return true;
    },
    ask, waitFor, openDialog, refresh,
    /** For the task-state file: the newest hand-off the user still has to act on — {id, generation, tabId, windowId,
     * since, state: pending | read_needed} — or null (none, or the read proof is in and the agent is about to resume). */
    published() {
      let e = null;
      for (const x of entries.values()) if (phaseOf(x) !== 'ready' && (!e || x.since >= e.since)) e = x;
      return e ? { id: e.handoffId, generation: e.generation, tabId: e.tabId, windowId: e.windowId, since: e.since, state: phaseOf(e) } : null;
    },
    /** The call that was waiting for this hand-off was cancelled: its open dialog goes with it. */
    withdrawDialog(e) { if (e?.ask?.state === 'open') e.ask.ctl.abort('call_cancelled'); },
    /** The observation of this hand-off ended for a reason that ends the hand-off too (a Stop). */
    endEntry(e, why) { if (e) end(e, why); },
    elicitationOpen: () => [...entries.values()].some(e => e.ask?.state === 'open'),
    /** Hot swap (CONT7-INTEG wires these into handoverCarry/applyCarry): plain fields; dialogs are not carried. */
    exportCarry: () => [...entries.values()].map(e => ({ handoffId: e.handoffId, generation: e.generation, tabId: e.tabId, chromePid: e.chromePid,
      windowId: e.windowId, token: e.token, task: e.task, agent: e.agent, since: e.since, generationAt: e.generationAt, state: e.state,
      source: e.source, continuedAt: e.continuedAt, readProof: e.readProof })),
    importCarry(list) {
      let n = 0;
      for (const c of Array.isArray(list) ? list.slice(0, 256) : []) {
        if (!c || !isId(c.handoffId) || !posInt(c.generation) || !posInt(c.tabId) || typeof c.token !== 'string' ||
            !['pending', 'continued'].includes(c.state) || entries.has(c.tabId)) continue;
        const continued = c.state === 'continued' && ['panel', 'elicitation'].includes(c.source) && posInt(c.continuedAt);
        entries.set(c.tabId, { handoffId: c.handoffId, generation: c.generation, tabId: c.tabId, chromePid: posInt(c.chromePid) ? c.chromePid : null,
          windowId: posInt(c.windowId) ? c.windowId : null, token: c.token.slice(0, 64), task: String(c.task ?? '').slice(0, 80),
          agent: String(c.agent ?? '').slice(0, 40), since: posInt(c.since) ? c.since : now(), generationAt: posInt(c.generationAt) ? c.generationAt : now(),
          state: continued ? 'continued' : 'pending', source: continued ? c.source : null, continuedAt: continued ? c.continuedAt : null,
          readProof: continued && c.readProof === true, ask: null, waiters: [], stopSeen: safe(() => o.stopToken?.() ?? null, null), gone: null });
        n++;
      }
      publish(); arm();
      return n;
    },
    stats: () => ({ ...stats }),
    reset() {
      for (const e of [...entries.values()]) if (e.ask?.state === 'open') e.ask.ctl.abort('reset');
      entries.clear(); ended.clear(); Object.assign(stats, { dialogs: 0, requests: 0, accepted: 0 });
      publish(); arm();
    },
  };
}
