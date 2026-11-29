#!/usr/bin/env node
/* BREAKER1 (docs/fastpath/plan.md step 1): a repeat breaker for every tool and a 下一步 line on failed replies.
 * Field log: one session called read_page 92 times in a row (cannot_check) and select_option 396 times in about two hours
 * (input_stuck, first error input_held); nothing stopped the agent repeating the same failing call.
 *   Goal 1  the same (tool, tab, code) failing REPEAT_MAX times in a row within REPEAT_WINDOW_MS refuses the next call with
 *           repeat_blocked before the queue: no native entry point, not_sent, a normal error reply; a refusal never counts.
 *   Goal 2  release: (a) a success on that tab ("none": any success), (b) an untried target (marker / option / text_id /
 *           x,y / key / url; never note / step / task) once, (c) REPEAT_COOLDOWN_MS after the last failure, (d) Continue,
 *           a pause. A task_plan never releases (the field loop alternated task_plan and select_option).
 *   Goal 3  a failed reply ends with one 下一步 line for the listed codes unless its own text gives that step already.
 *   Goal 4  exempt codes never count; task_plan / site_route / page_event_ack / wait_for_user are never refused.
 *   Goal 5  the refused call's activity row: ok false, repeat_blocked, not_sent, repeatedCode (settings.activityRecord).
 *   Goal 6  replay: 396 select_option failing input_stuck → the hold (the faked native entry point) runs 3 times, calls
 *           4–396 refused in milliseconds touching nothing; 92 screenshot failing tab_hidden the same.
 *   Goal 7  noteOutcome's user notice unchanged; a refusal is not a failure for it either.
 *   Goal 8  the server instructions say it once.
 * Production callTool with a fake bridge (as test/refusal-receipt.test.mjs); the pure cases drive src/repeat-breaker.js
 * with a fake clock. Nothing reaches Chrome, the helper or the screen. BREAKER1_CASE=<name>[,…] runs those cases;
 * BREAKER1_SHOW=1 prints the first select_option reply and the first refusal. */
import './isolate-settings.mjs';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';

const tmp = await mkdtemp(path.join(os.tmpdir(), 'cb-breaker1-'));
for (const k of Object.keys(process.env)) if (/^(CLAUDE_CODE_|KITTY_)/.test(k) || k === 'CLAUDECODE') delete process.env[k];
Object.assign(process.env, {
  HOME: path.join(tmp, 'home'), TMPDIR: tmp,
  CHROME_BRIDGE_TAB_DIR: path.join(tmp, 'tabs'), CHROME_BRIDGE_LOCK: path.join(tmp, 'lock', 'input.lock'),
  CHROME_BRIDGE_AGENT_STATE: path.join(tmp, 'agent-window.json'), CHROME_BRIDGE_NOTIFY: '0', CHROME_BRIDGE_AGENT_NAME: 'breaker1-test',
  CHROME_BRIDGE_HABITS: 'off', CHROME_BRIDGE_MENUBAR: '0', CHROME_BRIDGE_LANG: 'zh', CHROME_BRIDGE_WARM: '0', CHROME_BRIDGE_SWEEP: '0',
});
for (const k of ['MYCHROME_FOCUS_BACKEND', 'MYCHROME_FOCUS_CARBON_FLAG', 'MYCHROME_FOCUS_RERAISE', 'CHROME_BRIDGE_RETRY_MAX_MS',
  'CHROME_BRIDGE_CALL_BUDGET_MS', 'CHROME_BRIDGE_IDLE_S', 'CHROME_BRIDGE_IDLE_MAX_MS', 'CHROME_BRIDGE_TAKEOVER', 'CHROME_BRIDGE_UI_LANG',
  'CHROME_BRIDGE_TIMING_DETAIL', 'CHROME_BRIDGE_CLICK_DIAGNOSTICS', 'CGEVENT_DRYRUN', 'CGEVENT_BIN']) delete process.env[k];
await mkdir(path.join(tmp, 'lock'));
await mkdir(process.env.HOME);
await writeFile(process.env.CHROME_BRIDGE_AGENT_STATE, JSON.stringify({ byProfile: { Default: { windowId: 7, name: 'Me' } } }));

const idx = await import('../src/index.js');
const bridge = await import('../src/bridge.js');
const T = await import('../src/tabs.js');
const S = await import('../src/settings.js');
const RB = await import('../src/repeat-breaker.js');
const R = await import('../src/receipt.js');
const { routingInstructions } = await import('../src/peers.js');
const ACTIVITY = process.env.CHROME_BRIDGE_ACTIVITY;
const ONLY = process.env.BREAKER1_CASE ? process.env.BREAKER1_CASE.split(',') : null;
const sleep = ms => new Promise(r => setTimeout(r, ms));
idx.__recordForTests(true);
const NOTICES = [];
idx.__notifyForTests({ send: text => NOTICES.push(text), everyMs: 60_000, enabled: true });   // the stub is the only sender

let passed = 0, failed = 0;
const evidence = [];
async function add(name, fn) {
  if (ONLY && !ONLY.includes(name)) return;
  const t0 = Date.now();
  try { await fn(); passed++; console.log(`  ok  ${name} (${Date.now() - t0} ms)`); }
  catch (e) { failed++; console.error(`  FAIL ${name}\n${e.stack}`); }
}
const NEXT = /\n下一步：[^\n]+ ｜ 不要：[^\n]+$/;
const nextLines = t => (t.match(/(^|\n)下一步：/g) || []).length;

/* ------------------------------------------------------------ pure: src/repeat-breaker.js with a fake clock */

function clocked(o = {}) { const c = { t: 1_000_000 }; return { c, b: RB.createRepeatBreaker({ now: () => c.t, ...o }) }; }
const fail = (b, tool, args, code, facts) => b.record(tool, args, { ok: false, code, facts });

await add('g1-three-in-a-row-block-the-next', async () => {
  const { c, b } = clocked();
  const args = { tab: 10, marker: 3, option: '中号' };
  assert.equal(RB.REPEAT_MAX, 3); assert.equal(RB.REPEAT_WINDOW_MS, 600_000); assert.equal(RB.REPEAT_COOLDOWN_MS, 300_000);
  for (let i = 0; i < 2; i++) { fail(b, 'select_option', args, 'input_stuck'); c.t += 1000; }
  assert.equal(b.check('select_option', args), null, 'two failures do not block');
  fail(b, 'select_option', args, 'input_stuck');
  const hit = b.check('select_option', args);
  assert.deepEqual({ ...hit, facts: undefined }, { tool: 'select_option', tab: '10', code: 'input_stuck', n: 3, facts: undefined, cooldownMs: 300_000 });
  // The key is (tool, tab): another tool or another tab is not refused.
  assert.equal(b.check('click', { tab: 10, marker: 3 }), null);
  assert.equal(b.check('select_option', { ...args, tab: 11 }), null);
  assert.equal(b.check('select_option', { marker: 3, option: '中号' }), null, 'no tab: key "none", not tab 10');
});

await add('g1-in-a-row-and-window', async () => {
  const { c, b } = clocked();
  const args = { tab: 10, marker: 3, option: 'x' };
  fail(b, 'select_option', args, 'input_stuck'); fail(b, 'select_option', args, 'input_stuck');
  fail(b, 'select_option', args, 'no_such_tab');   // another code breaks the row
  fail(b, 'select_option', args, 'input_stuck');
  assert.equal(b.check('select_option', args), null, 'not three in a row');
  // Three in a row, but more than REPEAT_WINDOW_MS apart: no block.
  const w = clocked();
  fail(w.b, 'read_page', { tab: 5 }, 'cannot_check'); w.c.t += 6 * 60_000;
  fail(w.b, 'read_page', { tab: 5 }, 'cannot_check'); w.c.t += 5 * 60_000;
  fail(w.b, 'read_page', { tab: 5 }, 'cannot_check');
  assert.equal(w.b.check('read_page', { tab: 5 }), null, 'spread over 11 minutes');
  fail(w.b, 'read_page', { tab: 5 }, 'cannot_check');
  assert.ok(w.b.check('read_page', { tab: 5 }), 'the last three within the window');
});

await add('g1-refusals-never-count-or-extend', async () => {
  const { c, b } = clocked();
  const args = { tab: 10 };
  for (let i = 0; i < 3; i++) fail(b, 'screenshot', args, 'tab_hidden');
  for (let i = 0; i < 200; i++) { assert.ok(b.check('screenshot', args)); c.t += 1000; }   // 200 s of refusals
  c.t += 100_000;   // 300 s after the last failure
  assert.equal(b.check('screenshot', args), null, 'refusals did not extend the block');
  // A repeat_blocked outcome is never a failure either.
  const d = clocked();
  for (let i = 0; i < 5; i++) fail(d.b, 'screenshot', args, 'repeat_blocked');
  assert.equal(d.b.size(), 0);
});

await add('g2a-success-on-the-tab-releases', async () => {
  const { b } = clocked();
  const block = (tool, args) => { for (let i = 0; i < 3; i++) fail(b, tool, args, 'input_stuck'); assert.ok(b.check(tool, args)); };
  block('select_option', { tab: 10, marker: 3, option: 'x' });
  block('click', { tab: 11, marker: 4 });
  block('press_key', { key: 'enter' });   // tab "none"
  b.record('read_page', { tab: 11 }, { ok: true });
  assert.ok(b.check('select_option', { tab: 10, marker: 3, option: 'x' }), 'a success on tab 11 leaves tab 10 blocked');
  assert.equal(b.check('click', { tab: 11, marker: 4 }), null, 'a read on tab 11 released it');
  assert.equal(b.check('press_key', { key: 'enter' }), null, '"none": any success releases');
  block('press_key', { key: 'enter' });
  b.record('list_tabs', {}, { ok: true });
  assert.equal(b.check('press_key', { key: 'enter' }), null, 'a success with no tab releases "none"');
  // A success without `tab` that acted on tab 10 (the call's resolved page) releases tab 10.
  b.record('read_page', {}, { ok: true, tab: 10 });
  assert.equal(b.check('select_option', { tab: 10, marker: 3, option: 'x' }), null);
});

await add('g2b-untried-target-once', async () => {
  const { b } = clocked();
  const args = { tab: 10, marker: 3, option: 'x', note: 'a', step: 1, task: 't' };
  for (let i = 0; i < 3; i++) fail(b, 'select_option', args, 'input_stuck');
  for (const k of ['note', 'step', 'task']) assert.ok(b.check('select_option', { ...args, [k]: 'changed' }), `${k} is documented as ignored`);
  const changed = { ...args, option: 'y' };
  assert.equal(b.check('select_option', changed), null, 'a new option goes through once');
  assert.ok(b.check('select_option', changed), 'the same changed call again waits for its outcome');
  fail(b, 'select_option', changed, 'input_stuck');
  assert.ok(b.check('select_option', changed), 'it failed the same way: blocked again at once');
  assert.ok(b.check('select_option', args), 'alternating back to a tried target does not pass');
  const third = { ...args, marker: 9 };
  assert.equal(b.check('select_option', third), null);
  fail(b, 'select_option', third, 'no_such_marker');   // another code: a new run, the old block is gone
  assert.equal(b.check('select_option', args), null);
  // The arguments that name a target, per tool; read tools have none.
  const sig = RB.targetSignature;
  assert.notEqual(sig('click_at', { x: 1, y: 2 }), sig('click_at', { x: 1, y: 3 }));
  assert.notEqual(sig('click_at', { text_id: 't1' }), sig('click_at', { text_id: 't2' }));
  assert.notEqual(sig('press_key', { key: 'a' }), sig('press_key', { key: 'b' }));
  assert.notEqual(sig('open_tab', { url: 'https://a.test/' }), sig('open_tab', { url: 'https://b.test/' }));
  assert.equal(sig('read_page', { tab: 1, query: 'a' }), sig('read_page', { tab: 1, query: 'b' }));
  assert.equal(sig('type_text', { marker: 1, text: 'a', note: 'x' }), sig('type_text', { marker: 1, text: 'b', note: 'y' }));
  // Bounded: at most REPEAT_TARGETS_MAX targets per run.
  const m = clocked();
  for (let i = 0; i < 3; i++) fail(m.b, 'click', { tab: 1, marker: 1 }, 'target_covered');
  let through = 0;
  for (let k = 2; k < 40; k++) if (m.b.check('click', { tab: 1, marker: k }) === null) { through++; fail(m.b, 'click', { tab: 1, marker: k }, 'target_covered'); }
  assert.equal(through, RB.REPEAT_TARGETS_MAX - 1);
});

await add('g2c-cooldown', async () => {
  const { c, b } = clocked();
  for (let i = 0; i < 3; i++) fail(b, 'scroll', { tab: 3 }, 'tab_hidden');
  c.t += RB.REPEAT_COOLDOWN_MS - 1;
  assert.ok(b.check('scroll', { tab: 3 }));
  c.t += 1;
  assert.equal(b.check('scroll', { tab: 3 }), null, 'lifted 5 minutes after the last failure');
  fail(b, 'scroll', { tab: 3 }, 'tab_hidden');
  assert.ok(b.check('scroll', { tab: 3 }), 'the same failure within the window blocks again');
});

await add('g2d-clear', async () => {
  const { b } = clocked();
  for (let i = 0; i < 3; i++) fail(b, 'click', { tab: 1, marker: 1 }, 'target_covered');
  b.clear();
  assert.equal(b.check('click', { tab: 1, marker: 1 }), null);
  // A successful task_plan releases nothing (neither a tab's run nor a "none" run); another tool's success does.
  for (let i = 0; i < 3; i++) { fail(b, 'click', { tab: 1, marker: 1 }, 'target_covered'); fail(b, 'scroll', {}, 'tab_hidden'); }
  b.record('task_plan', {}, { ok: true });
  b.record('task_plan', {}, { ok: true, tab: 1 });
  assert.ok(b.check('click', { tab: 1, marker: 1 }));
  assert.ok(b.check('scroll', {}));
  b.record('list_tabs', {}, { ok: true });
  assert.equal(b.check('scroll', {}), null);
});

await add('g4-exempt-codes-and-tools', async () => {
  const { b } = clocked();
  for (const code of ['site_blocked', 'system_dialog', 'paused_by_user', 'user_cancelled', 'cancelled', 'task_interrupted', 'handoff_pending',
    'continuation_required', 'continuation_read_required', 'handoff_ended', 'takeover_expired', 'invalid_arguments', 'bad_args',
    'tab_required', 'empty_option', 'repeat_blocked']) {
    for (let i = 0; i < 5; i++) fail(b, 'click', { tab: 1, marker: 1 }, code);
    assert.equal(b.check('click', { tab: 1, marker: 1 }), null, code);
    assert.ok(RB.NEVER_COUNTED.has(code), code);
  }
  assert.equal(b.size(), 0);
  for (const tool of ['task_plan', 'site_route', 'page_event_ack', 'wait_for_user']) {
    for (let i = 0; i < 5; i++) fail(b, tool, { tab: 1 }, 'chromectl_failed');
    assert.equal(b.check(tool, { tab: 1 }), null, tool);
  }
  // Not a finite word: never counted.
  for (let i = 0; i < 5; i++) fail(b, 'click', { tab: 1 }, 'Not A Code');
  assert.equal(b.size(), 0);
});

await add('bounded-keys', async () => {
  const { b } = clocked();
  for (let t = 1; t <= 200; t++) fail(b, 'read_page', { tab: t }, 'cannot_check');
  assert.equal(b.size(), RB.REPEAT_KEYS_MAX);
  for (let i = 0; i < 2; i++) fail(b, 'read_page', { tab: 200 }, 'cannot_check');
  assert.ok(b.check('read_page', { tab: 200 }), 'the newest key is kept');
  fail(b, 'read_page', { tab: 1 }, 'cannot_check'); fail(b, 'read_page', { tab: 1 }, 'cannot_check');
  assert.equal(b.check('read_page', { tab: 1 }), null, 'the oldest key was dropped (its first failure is gone)');
});

/* ------------------------------------------------------------ pure: the 下一步 line (src/receipt.js) */

await add('g3-next-step-lines', async () => {
  const line = o => R.nextStepLine(o);
  // Appended when the reply's own text has no next step.
  const appended = [
    { code: 'input_held', text: '⏸ 用户正按着某个键或鼠标键，这时接管会吞掉它的松开，所以先没有操作。' },
    { code: 'input_stuck', text: '⏸ 有键松不开…\n给 agent：请用户按一下这个键再松开（「A」），然后重试；' },
    { code: 'select_failed', selectFailReason: 'typeahead_unsupported', text: '❌ 键盘未确认把下拉框 [3] 选成「中号」，没有改用网页脚本。请重新读取当前选项。' },
    { code: 'no_such_marker', text: '没有编号为 [9] 的元素，可用范围 1..5' },
    { code: 'dialog_probe_unknown', text: '❌ 无法完整确认原生对话框状态，请手动检查。' },
    { code: 'dialog_ambiguous', text: '❌ 出错了：dialog_ambiguous' },
    { code: 'no_such_tab', text: '❌ 找不到标签 99' },
    { code: 'target_covered', text: '❌ 悬停目标没有可确认的落点，没有移动。' },
    { code: 'native_target_changed', text: '人工交接前原接管或目标已变化。' },
  ];
  for (const o of appended) {
    const l = line({ tool: 'click', ...o });
    assert.match(l, /^\n下一步：[^\n]+ ｜ 不要：[^\n]+$/, `${o.code}: ${l}`);
    assert.equal(nextLines(l), 1);
  }
  assert.match(line(appended[2]), /wait_for_user（reason[^）]*不带 field）/, 'a <select> is no text field: wait_for_user without field');
  assert.match(line(appended[1]), /等用户回复已按过再试一次/, 'input_stuck: complements its own "然后重试"');
  // Not appended: the text already gives the step, or the branch / tool does not match, or the code has its own words.
  const none = [
    { code: 'use_select_option', text: '❌ [3]是下拉框（<select>）…改用 select_option（marker + option）。' },
    { code: 'stale', text: '编号 [3] 的元素已经从页面上消失，请重新调用 read_page' },
    { code: 'stale_marker', text: '❌ 编号 [3] 已经失效（页面变了），请重新 read_page。' },
    { code: 'stale_marker', text: 'Synthetic stale_marker without the usual words' },   // its own texts always say read_page
    { code: 'tab_hidden', tool: 'screenshot', text: '这个标签在后台：read_page 可以读，screenshot 不会切换标签' },
    { code: 'tab_hidden', tool: 'scroll', text: '❌ 标签 3 没有显示在它的窗口里，滚轮送不到它，没有滚动。' },
    { code: 'select_failed', selectFailReason: 'readback_mismatch', text: '❌ 键盘未确认…请重新读取当前选项。' },
    { code: 'target_covered', targetCoveredSource: 'native_point_blocker', text: '请直接在聊天里告诉用户把「Notes」窗口移开或关掉' },
    { code: 'target_covered', targetCoveredSource: 'dom_hit_test', text: '用 read_page 找到它并点掉' },
    { code: 'native_target_changed', text: '❌ Chrome 的原生菜单开着，没有输入。先用 press_key escape 关闭菜单，再重新 read_page。' },
    { code: 'no_such_tab', text: '没有发送任何输入。先 list_tabs，再带上 tab 重试。' },
    ...['site_blocked', 'paused_by_user', 'user_cancelled', 'cancelled', 'task_interrupted', 'handoff_pending', 'continuation_required',
      'continuation_read_required', 'system_dialog', 'cannot_check', 'chromectl_failed', undefined].map(code => ({ code, text: 'x' })),
  ];
  for (const o of none) assert.equal(line({ tool: 'click', ...o }), '', `${o.code} ${o.tool ?? ''}: ${line(o)}`);
  // refusalTail puts it last, once; the gone-tab note counts as the reply's own text.
  const tail = R.refusalTail({ plan: { task: 'job', reason: '用户停止了', cancelled: false }, next: { code: 'no_such_marker', tool: 'click', text: 'x' } });
  assert.match(tail, NEXT); assert.equal(nextLines(tail), 1);
  assert.equal(R.refusalTail({ gone: '\n先 list_tabs 查找', next: { code: 'no_such_tab', tool: 'click', text: 'x' } }), '\n先 list_tabs 查找');
  assert.equal(R.refusalTail({}), '', 'no next: unchanged');
});

await add('g3-repeat-refusal-text', async () => {
  const t = R.repeatBlockedText({ tool: 'select_option', tab: '10', code: 'input_stuck', n: 3, facts: {}, cooldownMs: 300_000 });
  assert.match(t, /select_option（tab=10） 已连续 3 次失败，错误都是 input_stuck/);
  assert.match(t, /没有发送任何输入（repeat_blocked）/);
  assert.match(t, /会自己解除/); assert.match(t, /满 5 分钟/);
  assert.match(t, NEXT); assert.equal(nextLines(t), 1);
  assert.ok(t.endsWith(R.nextStepLine({ code: 'input_held', text: '' }).replace('有键或鼠标键', '有键')), `the input_stuck step, self-contained: ${t}`);
  const s = R.repeatBlockedText({ tool: 'select_option', tab: 'none', code: 'select_failed', n: 4, facts: { selectFailReason: 'typeahead_unsupported' }, cooldownMs: 300_000 });
  assert.ok(!s.includes('tab='), s);
  assert.match(s, /wait_for_user/);
  const g = R.repeatBlockedText({ tool: 'read_page', tab: '5', code: 'cannot_check', n: 92, facts: {}, cooldownMs: 300_000 });
  assert.match(g, /\n下一步：换一种做法[^\n]+ ｜ 不要：原样重试同一调用$/, 'a code without an entry: the generic step');
});

/* ------------------------------------------------------------ production fixture (as test/refusal-receipt.test.mjs) */

const BOUNDS = { left: 0, top: 0, width: 1200, height: 900 };
const SENT = ['activate_tab', 'activate_index', 'activate_main', 'activate_raise', 'activate_app']
  .map((stage, i) => ({ sequence: i + 1, stage, entered: true, delivery: 'sent', acknowledged: true }));
const own = id => ({ epoch: 1, operationId: id, chromePid: 42, windowId: 7, tabId: 10, cgWindow: state.cg, url: state.url, title: 't' });
const confirmed = id => ({ ok: true, inputDelivery: 'sent', stages: SENT, ...own(id), bounds: { ...BOUNDS }, tabActive: true,
  minimized: false, windowIndex: 1, frontmost: 'Google Chrome', frontmostPid: 42, waitedMs: 0, targetOnTop: true, keyWindowIsTarget: true,
  frontmostChanged: false, prevFrontPutBack: false,
  geometry: { mode: 'fit-current', beforeBounds: { ...BOUNDS }, displayId: 1, branch: 'usable', changed: false, possiblyChanged: false } });
let state, cgN = 500;
const target = id => ({ tabId: id, windowId: 7, chromePid: 42, cgWindow: state.cg, tabActive: state.tabActive, minimized: false,
  bounds: { ...BOUNDS }, url: state.url, title: 't' });
function page(kind, tab) {
  const t = target(tab == null ? 10 : Number(tab));
  if (kind === 'block') return { ok: true, blocked: null, target: t };
  if (kind === 'read') return { ok: true, text: 'Fixture page text', target: t };
  if (kind === 'locate') return { bounds: t.bounds, view: { innerWidth: 1200, innerHeight: 800, outerWidth: 1200, outerHeight: 900 },
    aim: { x: 100, y: 112 }, rect: { x: 10, y: 100, width: 200, height: 24 }, visible: { x: 10, y: 100, width: 200, height: 24 },
    hitOk: true, chain: [], tag: 'select', target: t };
  if (kind === 'native-select') return { ok: true, nativeSelect: false, hasFocus: true, target: t };
  throw new Error(`unexpected page script ${kind}`);
}
/** Every bridge entry point counts (state.native); the hold (the helper session's first input step) fails input_stuck. */
function fakeBridge() {
  const fake = Object.fromEntries(idx.__bridgeKeysForTests().map(k => [k, async () => { throw new Error(`B.${k} reached in breaker1 test`); }]));
  Object.assign(fake, {
    pageDialog: async () => ({ ok: true, open: false }),
    keepAwake: () => () => {},
    ensureScreenAwake: async () => ({ locked: false, displays: 1, woke: false }),
    axInput: async () => ({ ok: true, frontmost: true, windowMatches: true, nodeFound: true, documentToken: 'doc1', focusedDocumentToken: 'doc1',
      menuOpen: false, nativeMenuOpen: false, nativePopup: false }),
    pageScript: async (kind, vars = {}) => `fakePage(${JSON.stringify(kind)}, ${JSON.stringify(vars)})`,
    evalInPage: async (src, tab) => JSON.parse(vm.runInNewContext(src, { fakePage: k => JSON.stringify(page(k, tab)) })),
    pageContentRect: async () => ({ ok: false }),
    chromeInfo: async tab => target(tab == null ? 10 : Number(tab)),
    listTabs: async () => ({ ok: true, frontmost: 'Google Chrome', chromePid: 42, windows: [{ id: 7, index: 1, minimized: false, mode: 'normal',
      tabs: [{ id: 10, url: state.url, title: 't', active: true }] }] }),
    openInputSession: async () => ({
      get interrupted() { return null; },
      request: async req => {
        if (req.op === 'hold') {
          state.holds++;
          if (state.stuck) {
            const keys = (req.clearStuck?.keys || []).map(k => ({ key: k, posted: true, held: true }));
            return { ok: false, error: 'input_stuck', stuckKeyClear: 'still_held', stuckKeys: keys };
          }
          return { ok: true, epoch: 1, pointer: { x: 10, y: 20 }, heldAt: Date.now() };
        }
        if (req.op === 'recordNativeScene') return { ok: true, epoch: 1, restoreToken: 'r'.repeat(64) };
        if (req.op === 'nativeChrome' && req.intent?.kind === 'activate') return confirmed(req.operationId);
        if (['click', 'key', 'type', 'paste', 'move', 'wheel'].includes(req.op)) state.inputs.push(req.op);
        return { ok: true, epoch: 1, operationId: req.operationId, stages: [], inputDelivery: req.op === 'nativeChrome' ? 'sent' : undefined,
          inputMonitor: true, takeover: { active: true } };
      },
      close: async () => ({ ok: true, takeover: { active: false, swallowedKeys: 0, swallowedPointer: 0 } }),
    }),
    snapshotScene: async () => ({ appPid: 99, chromeWindow: 7, chromeTab: 10 }),
    restoreScene: async (_scene, options) => { await options.native({ kind: 'restoreScene' }, { policy: 'restore' }); return { ok: true, appFrontmost: true }; },
    activateChrome: bridge.activateChrome,
    selectTab: async (id, o) => { await o.native({ kind: 'selectTab', tabId: id, windowId: o.windowId }); return { ok: true, ...target(id), changed: false }; },
    openNavigationObserver: async () => ({ startedAt: Date.now(), untouched: async () => true, close: async () => {} }),
    cgevent: async args => {
      if (args[0] === 'displays') return { ok: true, locked: false, displaysAsleep: false, displays: [{ id: 1 }] };
      if (args[0] === 'mousepos') return { x: 10, y: 20 };
      if (args[0] === 'windowsat') return { windows: [] };
      if (args[0] === 'windowstack') return { ok: false };
      if (args[0] !== 'idle') throw new Error(`B.cgevent ${args[0]} reached in breaker1 test`);
      // Key A (code 0) read as held, no key event for 31 s: the hold is asked to release it (STUCK1) and still reads it held.
      return state.stuck ? { ok: true, idle: 31, clickIdle: 100, keyIdle: 31, keyAt: Date.now() - 31_000, held: ['A'], heldCodes: [0] }
        : { ok: true, idle: 100, clickIdle: 100, keyIdle: 100, keyAt: Date.now() - 100_000, held: [], heldCodes: [] };
    },
  });
  // Count every entry into the bridge, the faked native entry points.
  return Object.fromEntries(Object.entries(fake).map(([k, f]) => [k, (...a) => { state.native++; state.calls.push(k); return f(...a); }]));
}
async function world(o = {}) {
  for (const t = Date.now(); idx.__taskHoldForTests() && Date.now() - t < 3000;) await sleep(20);
  idx.__resetPanelTaskForTests(); idx.__resetLedgerForTests(); idx.__resetNativeTargetsForTests(); idx.__resetShotsForTests();
  idx.__repeatBreakerForTests().clear();
  idx.__setTakeoverForTests(true);
  idx.__setRetryForTests({ maxMs: 20_000, pauseMs: 10 });
  S.writeSettings({ inputMode: 'auto', inputSpeed: 1, paused: false });
  state = { url: 'https://shop.test/form', cg: ++cgN, tabActive: true, stuck: true, holds: 0, native: 0, calls: [], inputs: [], ...o };
  idx.__setBridgeForTests(fakeBridge());
  await T.registerTab(10, state.url, { windowId: 7, agentName: 'breaker1-test' });
  await rm(ACTIVITY, { force: true });
  NOTICES.length = 0;
}
async function rows() { return (await readFile(ACTIVITY, 'utf8').catch(() => '')).split('\n').filter(Boolean).map(l => JSON.parse(l)); }
async function run(name, args) {
  const t0 = Date.now();
  const r = await idx.callTool({ params: { name, arguments: args } }, {});
  return { text: r.content.filter(c => c.type === 'text').map(c => c.text).join('\n'), isError: !!r.isError,
    error: r.structuredContent?.error || null, ms: Date.now() - t0 };
}
T.__setBridgeForTests({ listTabs: async () => ({ ok: true, chromePid: 42, windows: [] }),
  closeTab: async () => { throw new Error('a sweep tried to close a tab'); }, cgevent: async () => ({ ok: true, idle: 100, keyIdle: 100, held: [], clickIdle: 100 }) });

/* ------------------------------------------------------------ goal 6: the field replays */

await add('g6-replay-select-option-396', async () => {
  await world();
  const args = { tab: 10, marker: 3, option: '中号' };
  const out = [];
  let nativeAfter3 = null, slowest = 0;
  for (let i = 1; i <= 396; i++) {
    const r = await run('select_option', args);
    out.push(r);
    if (i === 3) nativeAfter3 = state.native;
    if (i > 3) slowest = Math.max(slowest, r.ms);
  }
  if (process.env.BREAKER1_SHOW === '1') console.log(`--- call 1 [${out[0].text.length}]\n${out[0].text}\n--- call 4 [${out[3].text.length}]\n${out[3].text}`);
  for (const [i, r] of out.slice(0, 3).entries()) {
    assert.equal(r.error?.code, 'input_stuck', `call ${i + 1}: ${r.text}`);
    // Goal 3 in production: the failed reply carries one 下一步 line, after the refusal's own text.
    assert.equal(nextLines(r.text), 1, r.text);
    assert.match(r.text, /请用户按一下这个键再松开[\s\S]*\n下一步：先在对话里告诉用户/);
  }
  assert.equal(state.holds, 3, `the hold (native entry point) ran ${state.holds} times`);
  assert.equal(state.native, nativeAfter3, `calls 4–396 reached the bridge: ${state.calls.slice(-5)}`);
  for (const [i, r] of out.slice(3).entries()) {
    assert.equal(r.isError, true);
    assert.deepEqual(r.error, { code: 'repeat_blocked', stage: 'unobserved', inputDelivery: 'not_sent' }, `call ${i + 4}`);
    assert.match(r.text, /select_option（tab=10） 已连续 3 次失败，错误都是 input_stuck/);
    assert.match(r.text, NEXT);
  }
  assert.ok(slowest < 50, `a refusal took ${slowest} ms`);
  assert.deepEqual(state.inputs, []);
  // Goal 5: each refused call has its row.
  const all = await rows(), refused = all.filter(x => x.code === 'repeat_blocked');
  assert.equal(all.length, 396); assert.equal(refused.length, 393);
  for (const row of refused) {
    assert.equal(row.tool, 'select_option'); assert.equal(row.ok, false);
    assert.equal(row.inputDelivery, 'not_sent'); assert.equal(row.repeatedCode, 'input_stuck');
  }
  assert.equal(all[0].code, 'input_stuck'); assert.equal(all[0].repeatedCode, undefined);
  evidence.push(`select_option replay: holds ${state.holds}; slowest refusal ${slowest} ms; rows ${all.length} (${refused.length} repeat_blocked)`);
});

await add('g6-replay-screenshot-92', async () => {
  await world({ tabActive: false, stuck: false });
  const out = [];
  let nativeAfter3 = null, slowest = 0;
  for (let i = 1; i <= 92; i++) {
    const r = await run('screenshot', { tab: 10 });
    out.push(r);
    if (i === 3) nativeAfter3 = state.native;
    if (i > 3) slowest = Math.max(slowest, r.ms);
  }
  const infos = state.calls.filter(k => k === 'chromeInfo').length;
  for (const r of out.slice(0, 3)) {
    assert.equal(r.error?.code, 'tab_hidden', r.text);
    assert.equal(nextLines(r.text), 0, `screenshot's own text already says read_page: no line: ${r.text}`);
  }
  assert.equal(infos, 3, `chromeInfo (the screenshot's native entry point) ran ${infos} times`);
  assert.equal(state.native, nativeAfter3);
  for (const r of out.slice(3)) {
    assert.equal(r.error?.code, 'repeat_blocked');
    assert.match(r.text, /\n下一步：改用 read_page，它能读后台标签 ｜ 不要：反复 screenshot 等这个标签自己显示$/);
  }
  assert.ok(slowest < 50, `a refusal took ${slowest} ms`);
  evidence.push(`screenshot replay: chromeInfo ${infos}; slowest refusal ${slowest} ms`);
});

/* ------------------------------------------------------------ goals 2 and 4 in production */

async function blockSelect() {
  const args = { tab: 10, marker: 3, option: '中号' };
  for (let i = 0; i < 3; i++) await run('select_option', args);
  assert.equal((await run('select_option', args)).error?.code, 'repeat_blocked', 'fixture: blocked');
  return args;
}

await add('g2a-production-read-success-releases', async () => {
  await world();
  const args = await blockSelect();
  const read = await run('read_page', { tab: 10 });
  assert.equal(read.isError, false, read.text);
  const holds = state.holds;
  const r = await run('select_option', args);
  assert.equal(r.error?.code, 'input_stuck', 'let through after the read');
  assert.equal(state.holds, holds + 1);
});

await add('g2b-production-other-option-once', async () => {
  await world();
  const args = await blockSelect();
  const holds = state.holds;
  assert.equal((await run('select_option', { ...args, note: 'try again' })).error?.code, 'repeat_blocked', 'a note is not a new target');
  assert.equal((await run('select_option', { ...args, option: '大号' })).error?.code, 'input_stuck', 'a new option goes through');
  assert.equal(state.holds, holds + 1);
  assert.equal((await run('select_option', { ...args, option: '大号' })).error?.code, 'repeat_blocked', 'and failed the same way');
});

await add('g2d-production-pause-continue-task-plan', async () => {
  await world();
  let args = await blockSelect();
  // A pause: paused_by_user answers (its own words), the blocks end; after the resume the call goes through.
  S.writeSettings({ paused: true });
  const p = await run('select_option', args);
  assert.equal(p.error?.code, 'paused_by_user', p.text);
  assert.equal(nextLines(p.text), 0, 'the pause text is unchanged');
  S.writeSettings({ paused: false });
  let holds = state.holds;
  assert.equal((await run('select_option', args)).error?.code, 'input_stuck');
  assert.equal(state.holds, holds + 1);
  // A Continue from the panel.
  await world();
  args = await blockSelect();
  const { store, requestDir } = idx.__continuationForTests();
  const e = store.begin({ tabId: 77, token: 'tok-breaker1' });
  await mkdir(requestDir, { recursive: true });
  await writeFile(path.join(requestDir, `${process.pid}-${e.handoffId}.json`), JSON.stringify({ handoffId: e.handoffId, generation: 1, at: Date.now() }));
  store.refresh();
  assert.equal(store.forTab(77).state, 'continued', 'fixture: the Continue was taken');
  store.abandon('test');
  holds = state.holds;
  assert.equal((await run('select_option', args)).error?.code, 'input_stuck', 'released by the Continue');
  assert.equal(state.holds, holds + 1);
  // A new task_plan (never refused itself).
  await world();
  args = await blockSelect();
  const plan = await run('task_plan', { task: 'breaker1 job', return_focus: 'current' });
  assert.equal(plan.isError, false, plan.text);
  holds = state.holds;
  assert.equal((await run('select_option', args)).error?.code, 'repeat_blocked', 'a new plan does not release');
  assert.equal(state.holds, holds);
  await run('task_plan', { done: true });
});

// The field loop as logged on 2026-11-19: task_plan (ok) → select_option (input_stuck), 393 times in a row.
await add('g6-replay-task-plan-between', async () => {
  await world();
  const args = { tab: 10, marker: 3, option: '中号' }, codes = [];
  for (let i = 1; i <= 40; i++) {
    const plan = await run('task_plan', { task: `breaker1 retry ${i}`, return_focus: 'current' });
    assert.equal(plan.isError, false, plan.text);
    codes.push((await run('select_option', args)).error?.code);
  }
  await run('task_plan', { done: true });
  assert.deepEqual(codes.slice(0, 3), ['input_stuck', 'input_stuck', 'input_stuck']);
  assert.ok(codes.slice(3).every(c => c === 'repeat_blocked'), `after 3: ${[...new Set(codes.slice(3))]}`);
  assert.equal(state.holds, 3, `the hold ran ${state.holds} times`);
  assert.deepEqual(state.inputs, []);
  // Without a tab argument the run keys as "none"; a successful task_plan must not end it either.
  await world();
  const bare = { marker: 3, option: '中号' }, codes2 = [];
  for (let i = 1; i <= 8; i++) {
    await run('task_plan', { task: `breaker1 retry bare ${i}`, return_focus: 'current' });
    codes2.push((await run('select_option', bare)).error?.code);
  }
  await run('task_plan', { done: true });
  if (codes2[0] === 'input_stuck') assert.ok(codes2.slice(3).every(c => c === 'repeat_blocked'), `no tab, after 3: ${codes2}`);
  else evidence.push(`task-plan-between: select_option without tab fails as ${codes2[0]} in this fixture`);
});

await add('g4-production-never-refused', async () => {
  await world();
  await blockSelect();
  const rb = idx.__repeatBreakerForTests();
  for (const tool of ['task_plan', 'wait_for_user', 'page_event_ack', 'site_route']) {
    for (let i = 0; i < 4; i++) rb.record(tool, { tab: 10 }, { ok: false, code: 'chromectl_failed' });
  }
  const ack = await run('page_event_ack', { event_id: 'e1', task_generation: 1, delivery_token: 'x' });
  assert.notEqual(ack.error?.code, 'repeat_blocked', ack.text);
  const plan = await run('task_plan', { task: 'breaker1 job 2', return_focus: 'current' });
  assert.notEqual(plan.error?.code, 'repeat_blocked', plan.text);
  await run('task_plan', { done: true });
});

/* ------------------------------------------------------------ goals 5, 7, 8 */

await add('g5-activity-record', async () => {
  const base = { tool: 'select_option', ok: false, code: 'repeat_blocked', inputDelivery: 'not_sent' };
  assert.equal(S.activityRecord({ ...base, repeatedCode: 'input_stuck' }).repeatedCode, 'input_stuck');
  for (const bad of ['Input Stuck', 'x'.repeat(65), 'input-stuck', 42, null, '<script>'])
    assert.equal('repeatedCode' in S.activityRecord({ ...base, repeatedCode: bad }), false, String(bad));
  assert.equal('repeatedCode' in S.activityRecord({ ...base, code: 'input_stuck', repeatedCode: 'input_stuck' }), false, 'on repeat_blocked rows only');
});

await add('g7-note-outcome-unchanged', async () => {
  await world();
  const stuck = idx.__stuckForTests();
  await blockSelect();
  assert.equal(stuck.n, 3, 'three failures counted by noteOutcome');
  assert.equal(NOTICES.length, 1, `the user was told once: ${NOTICES}`);
  assert.match(NOTICES[0], /AI 好像卡住了：连续 3 次没做成/);
  for (let i = 0; i < 10; i++) await run('select_option', { tab: 10, marker: 3, option: '中号' });
  assert.equal(stuck.n, 3, 'a refusal is not a failure for noteOutcome');
  assert.equal(NOTICES.length, 1);
  // A success resets both (noteOutcome as before; the breaker by goal 2a).
  await run('read_page', { tab: 10 });
  assert.equal(stuck.n, 0);
});

await add('g8-instructions', async () => {
  const s = idx.serverInstructions({ home: path.join(tmp, 'no-home'), execPath: '/nonexistent/node' });
  assert.equal(s.split('Follow the 下一步 line of a failed reply; the same call failing the same way 3 times is refused (repeat_blocked).').length, 2);
  assert.ok(routingInstructions({ playwrightMcp: [], playwrightExtension: false, devtoolsMcp: [], playwrightLib: false, claudeInChrome: false, codexExtension: false })
    .includes('repeat_blocked'));
});

/* ------------------------------------------------------------ concurrency: one process, parallel calls */

await add('concurrent-reads-stay-consistent', async () => {
  await world({ tabActive: false, stuck: false });
  const rs = await Promise.all(Array.from({ length: 8 }, () => run('screenshot', { tab: 10 })));
  assert.ok(rs.every(r => r.error?.code === 'tab_hidden'), 'all eight were checked before any failed');
  const native = state.native;
  const again = await Promise.all(Array.from({ length: 8 }, () => run('screenshot', { tab: 10 })));
  assert.ok(again.every(r => r.error?.code === 'repeat_blocked'));
  assert.equal(state.native, native);
  assert.match(again[0].text, /已连续 8 次失败/);
});

idx.__resetPanelTaskForTests();
for (const line of evidence) console.log(`  evidence  ${line}`);
console.log(`\nbreaker1 tests: ${passed} passed, ${failed} failed.`);
await rm(tmp, { recursive: true, force: true }).catch(() => {});
process.exit(failed ? 1 : 0);
