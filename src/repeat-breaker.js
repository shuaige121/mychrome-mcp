/**
 * BREAKER1 (docs/fastpath/plan.md step 1): the repeat breaker for every tool. Field log: one session called read_page 92
 * times in a row (each cannot_check) and select_option 396 times in about two hours (each input_stuck); nothing stopped
 * the agent repeating the same failing call (noteOutcome only tells the user).
 *
 * A run is the consecutive failures of one (tool, tab) with one error code; the tab is the `tab` the agent passed, or
 * "none" (never looked up in Chrome). REPEAT_MAX failures in a row within REPEAT_WINDOW_MS block that (tool, tab): the next
 * call is refused before it is queued (src/index.js callToolRun: repeat_blocked, not_sent). A refusal is not a failure
 * and never extends the block. The block ends when
 *   (a) any call by this process succeeds on that tab (a run with tab "none": any success by this process);
 *   (b) a call changes an argument that names what to act on (TARGET_ARGS: never note / step / task) to a target this
 *       run has not tried: it is let through once, and if it fails with the same code the block holds again at once
 *       (at most REPEAT_TARGETS_MAX targets per run; alternating between tried targets never passes);
 *   (c) REPEAT_COOLDOWN_MS have passed since the run's last failure (one call goes through; the same failure within the
 *       window blocks again);
 *   (d) the user resumes (clear(): a hand-off Continue, a pause). A task_plan never ends a block, neither as a new plan
 *       nor as a success: the field loop was task_plan → select_option 393 times in a row.
 *   (e) BLOCKER1 (docs/blocker1-design.md §4.1): when the run's last failure was blocked by a window outside Chrome or by what
 *       only the user can clear (OUTSIDE_BLOCKERS: another app's window, a macOS system prompt, secure input), REPEAT_OUTSIDE_MS
 *       after it one call goes through (MyChrome cannot see what computer use or the user did meanwhile); the same failure
 *       blocks again at once, as (c). Every other blocker, Chrome's own windows included, keeps (c)'s REPEAT_COOLDOWN_MS.
 * Codes with their own meaning (NEVER_COUNTED) are never counted; NEVER_REFUSED tools are never refused (the agent can
 * always plan, route, acknowledge and hand over). Pure memory, bounded (REPEAT_KEYS_MAX runs, oldest dropped); every
 * change is synchronous, so concurrent calls in one process cannot interleave inside it.
 */
export const REPEAT_MAX = 3;
export const REPEAT_WINDOW_MS = 10 * 60_000;
export const REPEAT_COOLDOWN_MS = 5 * 60_000;
export const REPEAT_KEYS_MAX = 64;
export const REPEAT_TARGETS_MAX = 16;
export const REPEAT_OUTSIDE_MS = 20_000;
/** (e): the blockers outside Chrome's reach (src/settings.js BLOCKERS). */
export const OUTSIDE_BLOCKERS = new Set(['other_app_window', 'system_auth_prompt', 'system_permission_prompt', 'secure_input']);
/** The `blocker` fact a run keeps (the closed vocabulary, written out as settings.js BLOCKERS). */
const BLOCKER_WORDS = new Set(['page_js_dialog', 'chrome_permission_prompt', 'chrome_translate_bubble', 'chrome_bubble',
  'chrome_web_popup', 'chrome_transient', 'chrome_menu', 'ambiguous_windows', 'system_auth_prompt', 'system_permission_prompt',
  'other_app_front', 'other_app_window', 'secure_input', 'screen_locked', 'site_challenge', 'probe_unknown']);

export const NEVER_REFUSED = new Set(['task_plan', 'site_route', 'page_event_ack', 'wait_for_user']);
export const NEVER_COUNTED = new Set([
  // system_dialog: a macOS prompt only the user can answer; told with its own words (as noteOutcome treats it).
  'repeat_blocked', 'site_blocked', 'system_dialog', 'paused_by_user', 'user_cancelled', 'cancelled', 'task_interrupted',
  // FASTPATH2: the script lane's 16-minute cool-down after a block (src/input-lane.js); it has its own end time.
  'script_cooldown',
  // HEADLESS2: a site's 16-minute cool-down after a headless block (one store with the line above); it has its own end time,
  // and open_tab has no tab, so three different cooling sites would otherwise refuse every later open.
  'site_cooling',
  // hand-off / continuation (the user's turn)
  'handoff_pending', 'handoff_ended', 'handoff_lost', 'continuation_required', 'continuation_read_required', 'takeover_expired',
  'conversation_waiting', 'tab_gone',
  // argument errors: the agent fixes its arguments (SCHEMA7's invalid_arguments never reaches a tool)
  'invalid_arguments', 'invalid_request', 'unknown_tool', 'bad_args', 'bad_url', 'bad_sections', 'bad_button', 'bad_plan',
  'bad_return_focus', 'bad_replace', 'bad_input_mode', 'bad_direction', 'empty_text', 'empty_option', 'blank_text',
  'why_required', 'tab_required', 'unsupported_key_text', 'invalid_temporal_value', 'upload_path_invalid', 'upload_path_missing',
]);
/** The arguments that name what a call acts on (release b); anything else (note, step, task, text, …) does not count. */
const TARGET_ARGS = {
  click: ['marker'], hover: ['marker'], type_text: ['marker'], upload_file: ['marker'], select_option: ['marker', 'option'],
  click_at: ['text_id', 'x', 'y'], press_key: ['key'], open_tab: ['url'],
  // CATALOG1 (docs/catalog1-design.md §7): a site_flow run is named by its action, site page and tab.
  site_flow: ['action', 'url', 'tab'],
};
const FACT_WORDS = { selectFailReason: /^[a-z_]{1,32}$/, targetCoveredSource: /^[a-z_]{1,32}$/, blocker: { test: v => BLOCKER_WORDS.has(v) } };

/** The key's tab: the agent's own `tab` argument, else "none". */
export function repeatTab(args) {
  const t = args && typeof args === 'object' ? args.tab : undefined;
  return Number.isSafeInteger(t) && t > 0 ? String(t) : 'none';
}
/** What the call acts on, as one comparable string (release b). */
export function targetSignature(tool, args) {
  const a = args && typeof args === 'object' ? args : {};
  return JSON.stringify((TARGET_ARGS[tool] || []).map(k => ['string', 'number', 'boolean'].includes(typeof a[k]) ? a[k] : null));
}

export function createRepeatBreaker({ now = Date.now, max = REPEAT_MAX, windowMs = REPEAT_WINDOW_MS,
  cooldownMs = REPEAT_COOLDOWN_MS, cap = REPEAT_KEYS_MAX, targets = REPEAT_TARGETS_MAX, outsideMs = REPEAT_OUTSIDE_MS } = {}) {
  const runs = new Map();   // `${tool}\u0000${tab}` → { tool, tab, code, n, times (the last `max`), sigs (tried targets), facts }
  const key = (tool, tab) => `${tool}\u0000${tab}`;
  // (e): the run's own release time, by its last failure's blocker.
  const release = run => OUTSIDE_BLOCKERS.has(run.facts?.blocker) ? Math.min(outsideMs, cooldownMs) : cooldownMs;
  const blocked = (run, t) => run.times.length >= max && run.times.at(-1) - run.times.at(-max) <= windowMs &&
    t - run.times.at(-1) < release(run);
  return {
    /** Before the call: null (go on), or the run that refuses it. */
    check(tool, args) {
      if (NEVER_REFUSED.has(tool)) return null;
      const tab = repeatTab(args), run = runs.get(key(tool, tab));
      if (!run || !blocked(run, now())) return null;
      const sig = targetSignature(tool, args);
      // (b) an untried target goes through once: the run takes it at once, so the same call again waits for its outcome.
      if (!run.sigs.includes(sig) && run.sigs.length < targets) { run.sigs.push(sig); return null; }
      return { tool, tab, code: run.code, n: run.n, facts: { ...run.facts }, cooldownMs: release(run) };
    },
    /** After the call: `ok`, its `code`, `tab` (where a call without one acted, for a success) and finite `facts`. */
    record(tool, args, { ok, code = null, tab = null, facts = {} } = {}) {
      const own = repeatTab(args);
      if (ok) {
        if (tool === 'task_plan') return;   // planning again is not progress on the page
        const at = own !== 'none' ? own : Number.isSafeInteger(tab) && tab > 0 ? String(tab) : 'none';
        for (const [k, run] of runs) if (run.tab === 'none' || run.tab === at) runs.delete(k);
        return;
      }
      if (NEVER_REFUSED.has(tool) || typeof code !== 'string' || !/^[a-z_]{1,64}$/.test(code) || NEVER_COUNTED.has(code)) return;
      const k = key(tool, own), t = now();
      let run = runs.get(k);
      if (!run || run.code !== code || t - run.times.at(-1) > windowMs) run = { tool, tab: own, code, n: 0, times: [], sigs: [] };
      run.n++;
      run.times.push(t);
      if (run.times.length > max) run.times.shift();
      const sig = targetSignature(tool, args);
      if (!run.sigs.includes(sig) && run.sigs.length < targets) run.sigs.push(sig);
      run.facts = Object.fromEntries(Object.entries(FACT_WORDS).filter(([f, re]) => typeof facts?.[f] === 'string' && re.test(facts[f]))
        .map(([f]) => [f, facts[f]]));
      runs.delete(k);
      runs.set(k, run);
      while (runs.size > cap) runs.delete(runs.keys().next().value);
    },
    /** (d) the user resumed (Continue, pause): every block ends. */
    clear() { runs.clear(); },
    size() { return runs.size; },
  };
}
