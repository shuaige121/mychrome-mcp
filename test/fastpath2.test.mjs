#!/usr/bin/env node
/* FASTPATH2 (docs/fastpath2-design.md; docs/fastpath/plan.md step 2): the input lane of select_option and type_text.
 *   lane     inputLane() (src/input-lane.js): every BOT_HOSTILE key → real; every reason reachable; setting real → always real;
 *            a user rule never yields script; `__proto__` / `constructor` keys.
 *   page     src/page/act.js through src/script-lane.js in jsdom (the real scripts, block.js gate included): a native select
 *            and a React-style controlled input (its value tracker reverts a plain `el.value =` write) with two read-backs;
 *            password / OTP / private / file / submit / temporal / custom / shadow / iframe / disabled targets refused before
 *            any write; a late framework revert is delivered-but-unverified; a human-check page stops before the write.
 *   call     production callTool with a fake bridge (as test/breaker1.test.mjs) whose page evals run in jsdom: the script
 *            lane takes no input session, lock or activation; an undelivered script action continues on the real lane in the
 *            same call (exactly one hold); a delivered one is never re-sent; 403 on the script lane → evidence + 16-minute
 *            cool-down (refused at 15 min without the bridge, allowed at 17 min on a new tab with real input; real blocked
 *            too → stop); pause / user stop / hand-off still refuse; the row's lane fields are closed words.
 * FASTPATH2_CASE=<name>[,…] runs those cases. Nothing reaches Chrome, the helper or the screen. */
import './isolate-settings.mjs';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, rm, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { JSDOM } from 'jsdom';

const tmp = await mkdtemp(path.join(os.tmpdir(), 'cb-fastpath2-'));
for (const k of Object.keys(process.env)) if (/^(CLAUDE_CODE_|KITTY_)/.test(k) || k === 'CLAUDECODE') delete process.env[k];
Object.assign(process.env, {
  HOME: path.join(tmp, 'home'), TMPDIR: tmp,
  CHROME_BRIDGE_TAB_DIR: path.join(tmp, 'tabs'), CHROME_BRIDGE_LOCK: path.join(tmp, 'lock', 'input.lock'),
  CHROME_BRIDGE_AGENT_STATE: path.join(tmp, 'agent-window.json'), CHROME_BRIDGE_NOTIFY: '0', CHROME_BRIDGE_AGENT_NAME: 'fastpath2-test',
  CHROME_BRIDGE_HABITS: 'off', CHROME_BRIDGE_MENUBAR: '0', CHROME_BRIDGE_LANG: 'zh', CHROME_BRIDGE_WARM: '0', CHROME_BRIDGE_SWEEP: '0',
});
for (const k of ['MYCHROME_FOCUS_BACKEND', 'MYCHROME_FOCUS_CARBON_FLAG', 'MYCHROME_FOCUS_RERAISE', 'CHROME_BRIDGE_RETRY_MAX_MS',
  'CHROME_BRIDGE_CALL_BUDGET_MS', 'CHROME_BRIDGE_IDLE_S', 'CHROME_BRIDGE_IDLE_MAX_MS', 'CHROME_BRIDGE_TAKEOVER', 'CHROME_BRIDGE_UI_LANG',
  'CHROME_BRIDGE_TIMING_DETAIL', 'CHROME_BRIDGE_CLICK_DIAGNOSTICS', 'CGEVENT_DRYRUN', 'CGEVENT_BIN', 'CHROME_BRIDGE_INPUT_LANE']) delete process.env[k];
await mkdir(path.join(tmp, 'lock'));
await mkdir(process.env.HOME);
await writeFile(process.env.CHROME_BRIDGE_AGENT_STATE, JSON.stringify({ byProfile: { Default: { windowId: 7, name: 'Me' } } }));

const idx = await import('../src/index.js');
const bridge = await import('../src/bridge.js');
const T = await import('../src/tabs.js');
const S = await import('../src/settings.js');
const L = await import('../src/input-lane.js');
const SL = await import('../src/script-lane.js');
const SR = await import('../src/site-route.js');
const ACTIVITY = process.env.CHROME_BRIDGE_ACTIVITY;
const SETTINGS_DIR = path.dirname(process.env.CHROME_BRIDGE_SETTINGS);
const ONLY = process.env.FASTPATH2_CASE ? process.env.FASTPATH2_CASE.split(',') : null;
const sleep = ms => new Promise(r => setTimeout(r, ms));
idx.__recordForTests(true);
idx.__notifyForTests({ send: () => {}, everyMs: 60_000, enabled: true });

let passed = 0, failed = 0;
const evidence = [];
async function add(name, fn) {
  if (ONLY && !ONLY.includes(name)) return;
  const t0 = Date.now();
  try { await fn(); passed++; console.log(`  ok  ${name} (${Date.now() - t0} ms)`); }
  catch (e) { failed++; console.error(`  FAIL ${name}\n${e.stack}`); }
}

/* ------------------------------------------------------------ lane: pure */

const NOW = 1_800_000_000_000;
const auto = o => L.inputLane({ setting: 'auto', tool: 'select_option', key: 'shop.test', now: NOW, ...o });

await add('lane-bot-hostile-always-real', async () => {
  assert.ok(SR.BOT_HOSTILE.length >= 42, `the list has ${SR.BOT_HOSTILE.length} keys`);
  for (const key of SR.BOT_HOSTILE) for (const tool of L.SCRIPT_TOOLS) {
    for (const extra of [{}, { target: 'ok' }, { rule: { use: 'headless' } }, { rule: { input: 'script' } }, { rule: { use: 'mychrome', input: 'auto' } }]) {
      assert.deepEqual(L.inputLane({ setting: 'auto', tool, key, now: NOW, ...extra }), { lane: 'real', reason: 'bot_hostile' }, `${key} ${tool} ${JSON.stringify(extra)}`);
    }
  }
  evidence.push(`BOT_HOSTILE: ${SR.BOT_HOSTILE.length} keys × 2 tools × 5 variants → real`);
});

await add('lane-every-reason', async () => {
  const seen = new Set();
  const cases = [
    [{ setting: 'real', target: 'ok' }, 'real', 'setting_real'],
    [{ asked: 'real', target: 'ok' }, 'real', 'asked_real'],
    [{ tool: 'hover' }, 'real', 'tool_not_scriptable'],
    [{ tool: 'press_key' }, 'real', 'tool_not_scriptable'],
    [{ key: null }, 'real', 'no_site'],
    [{ key: 'linkedin.com' }, 'real', 'bot_hostile'],
    [{ rule: { use: 'mychrome', input: 'real' } }, 'real', 'user_rule'],
    [{ cooldown: { at: NOW - 60_000, until: NOW + 60_000, tabs: [] } }, 'real', 'script_blocked'],
    [{ evidence: { blocked: { at: NOW - 29 * 86_400_000, count: 1 } } }, 'real', 'blocked_seen'],
    ...L.TARGET_REASONS.map(t => [{ target: t }, 'real', t]),
    [{ target: 'bogus_word' }, 'real', 'target_unknown'],
    [{ target: 'ok' }, 'script', 'eligible'],
    [{}, 'script', 'site_ok'],
  ];
  for (const [o, lane, reason] of cases) {
    const d = auto(o);
    assert.deepEqual(d, { lane, reason }, JSON.stringify(o));
    seen.add(d.reason);
  }
  assert.deepEqual([...seen].sort(), [...L.LANE_REASONS].sort(), 'every closed reason is reachable, and only those');
  // Old evidence (31 days) no longer keeps the site on the real lane.
  assert.deepEqual(auto({ evidence: { blocked: { at: NOW - 31 * 86_400_000, count: 1 } } }), { lane: 'script', reason: 'site_ok' });
});

await add('lane-setting-real-always-real', async () => {
  for (const setting of ['real', undefined, 'AUTO', 'script', null, 1]) {
    for (const target of [null, 'ok']) for (const key of ['shop.test', 'linkedin.com', null]) {
      assert.deepEqual(L.inputLane({ setting, tool: 'type_text', key, target, now: NOW }), { lane: 'real', reason: 'setting_real' }, `${setting} ${key} ${target}`);
    }
  }
  assert.equal(S.inputLaneSetting({ CHROME_BRIDGE_SETTINGS: path.join(tmp, 'none.json') }).value, 'real', 'the default is real');
  assert.deepEqual(S.inputLaneSetting({ CHROME_BRIDGE_SETTINGS: path.join(tmp, 'none.json'), CHROME_BRIDGE_INPUT_LANE: 'auto' }), { value: 'auto', source: 'env' });
  assert.deepEqual(S.inputLaneSetting({ CHROME_BRIDGE_SETTINGS: path.join(tmp, 'none.json'), CHROME_BRIDGE_INPUT_LANE: 'script' }), { value: 'real', source: 'default' });
  await writeFile(path.join(tmp, 'lane-settings.json'), JSON.stringify({ inputLane: 'auto' }));
  assert.deepEqual(S.inputLaneSetting({ CHROME_BRIDGE_SETTINGS: path.join(tmp, 'lane-settings.json') }), { value: 'auto', source: 'file' });
  assert.deepEqual(S.inputLaneSetting({ CHROME_BRIDGE_SETTINGS: path.join(tmp, 'lane-settings.json'), CHROME_BRIDGE_INPUT_LANE: 'real' }), { value: 'real', source: 'env' });
});

await add('lane-user-rule-never-script', async () => {
  for (const rule of [{ use: 'headless' }, { use: 'fetch' }, { use: 'mychrome' }, { input: 'script' }, { input: 'auto' }, null]) {
    for (const key of SR.BOT_HOSTILE) assert.equal(auto({ key, rule, target: 'ok' }).lane, 'real');
  }
  assert.deepEqual(auto({ rule: { use: 'mychrome', input: 'real' }, target: 'ok' }), { lane: 'real', reason: 'user_rule' }, 'a rule moves a site into real input');
  assert.deepEqual(auto({ rule: { use: 'headless' }, target: 'ok' }), { lane: 'script', reason: 'eligible' }, 'a rule without input changes nothing');
  // An inherited input field is not the rule's.
  assert.equal(auto({ rule: Object.create({ input: 'real' }), target: 'ok' }).lane, 'script');
});

await add('lane-proto-keys', async () => {
  for (const key of ['__proto__', 'constructor', 'prototype']) {
    assert.deepEqual(auto({ key, target: 'ok' }), { lane: 'script', reason: 'eligible' }, key);
    assert.equal(auto({ key, evidence: Object.create({ blocked: { at: NOW, count: 1 } }), target: 'ok' }).lane, 'script', `${key}: inherited evidence`);
  }
  const file = path.join(tmp, 'proto', 'site-cooldown.json');
  const c = { t: NOW };
  const store = L.createCooldownStore({ file, now: () => c.t });
  assert.equal(store.start('__proto__', 5), true);
  assert.equal(store.start('constructor', 6), true);
  assert.deepEqual(store.get('__proto__'), { at: NOW, until: NOW + L.COOLDOWN_MS, tabs: [5] });
  assert.equal(store.get('toString'), null, 'nothing inherited');
  assert.deepEqual(store.forTab(6), { key: 'constructor', rec: { at: NOW, until: NOW + L.COOLDOWN_MS, tabs: [6] } });
  assert.equal(({}).polluted, undefined);
  // Another process (a new store on the same file) sees the same cool-down; the file is 0600.
  const other = L.createCooldownStore({ file, now: () => c.t });
  assert.equal(L.cooldownState(other.get('__proto__'), NOW + 15 * 60_000), 'cooling');
  assert.equal(L.cooldownState(other.get('__proto__'), NOW + 17 * 60_000), 'over');
  assert.equal((await stat(file)).mode & 0o777, 0o600);
  const text = await readFile(file, 'utf8');
  assert.doesNotMatch(text, /https?:|\/form/, 'no URL in the file');
  // A malformed file is dropped, never repaired; a tampered record longer than the cool-down is dropped.
  await writeFile(file, JSON.stringify({ version: 1, sites: { 'a.test': { at: NOW, until: NOW + 99 * 60_000, tabs: [1] }, 'b.test': 'x' } }));
  assert.equal(other.get('a.test'), null);
  assert.equal(other.get('b.test'), null);
});

/* ------------------------------------------------------------ page: act.js in jsdom through script-lane.js */

function dom(html, { url = 'https://shop.test/form', title = 'Form' } = {}) {
  const d = new JSDOM(`<!doctype html><html><head><title>${title}</title></head><body>${html}</body></html>`,
    { url, runScripts: 'outside-only', pretendToBeVisual: true });
  const w = d.window;
  w.__chromeBridge = { markers: {} };
  return w;
}
const mark = (w, n, el) => { w.__chromeBridge.markers[n] = el; return el; };
/** A React-style controlled input: an instance `value` accessor that records what a plain write set (the value tracker);
 * on `input`, a change is seen only when the field differs from the tracker; then the field is rendered from the state
 * (a write the tracker already saw is reverted to the state). `late`: a framework writes the old value back after 50 ms. */
function controlled(w, el, { late = false } = {}) {
  const V = Object.getOwnPropertyDescriptor(w.HTMLInputElement.prototype, 'value');
  const log = { state: V.get.call(el), changes: 0, initial: V.get.call(el) };
  let tracker = log.state;
  Object.defineProperty(el, 'value', { configurable: true, get() { return V.get.call(this); }, set(v) { tracker = String(v); V.set.call(this, v); } });
  w.document.addEventListener('input', e => {
    if (e.target !== el) return;
    const now = V.get.call(el);
    if (now !== tracker) { tracker = now; log.state = now; log.changes++; }
    V.set.call(el, log.state); tracker = log.state;
    if (late) setTimeout(() => { V.set.call(el, log.initial); tracker = log.initial; log.state = log.initial; }, 50);
  }, true);
  return log;
}
function evaluatorFor(w, counts = { act: 0, read: 0 }) {
  return {
    counts,
    script: (name, vars) => bridge.pageScript(name, vars),
    evaluate: async source => {
      if (/"mode":"act"/.test(source)) counts.act++; else if (/"mode":"read"/.test(source)) counts.read++;
      const r = JSON.parse(w.eval(source));
      return { ...r, target: { url: w.location.href } };
    },
  };
}
const act = (w, tool, request, o = {}) => SL.runScriptAction({ tool, request: { host: 'shop.test', ...request }, evaluator: evaluatorFor(w, o.counts), readGapMs: o.gap ?? 150 });

await add('page-native-select-two-readbacks', async () => {
  const w = dom('<select id="s"><option>小号</option><option>中号</option><option>大号</option></select>');
  const sel = mark(w, 3, w.document.querySelector('#s'));
  let changes = 0, inputs = 0;
  sel.addEventListener('change', () => changes++);
  sel.addEventListener('input', () => inputs++);
  const counts = { act: 0, read: 0 };
  const r = await act(w, 'select_option', { marker: 3, option: '大号' }, { counts });
  assert.equal(r.outcome, 'done'); assert.equal(r.verified, true);
  assert.equal(sel.selectedIndex, 2); assert.equal(changes, 1); assert.equal(inputs, 1);
  assert.equal(r.first.matches, true); assert.equal(r.second.matches, true); assert.equal(r.second.index, 2);
  assert.deepEqual(counts, { act: 1, read: 1 }, 'one write, one separate read-back');
  assert.equal(r.urlBefore, r.urlAfter);
  const again = await act(w, 'select_option', { marker: 3, option: '大号' });
  assert.equal(again.outcome, 'already'); assert.equal(changes, 1, 'already chosen: nothing written');
  for (const [html, word] of [['<select multiple><option>a</option></select>', 'target_multiple'],
    ['<select disabled><option>a</option><option>b</option></select>', 'target_disabled'],
    ['<select><option>a</option></select>', 'target_no_option'], ['<div role="listbox">a</div>', 'target_custom']]) {
    const v = dom(html);
    mark(v, 1, v.document.body.firstElementChild);
    assert.deepEqual(await act(v, 'select_option', { marker: 1, option: word === 'target_no_option' ? 'zz' : 'b' }),
      { outcome: 'not_delivered', target: word, url: 'https://shop.test/form' }, word);
  }
});

await add('page-react-controlled-input', async () => {
  // The fixture is faithful: a plain `el.value = x` + input event is reverted by the controlled component.
  const p = dom('<input id="q" value="ab">');
  const plain = p.document.querySelector('#q'), plog = controlled(p, plain);
  plain.value = 'abXY';
  plain.dispatchEvent(new p.Event('input', { bubbles: true }));
  assert.equal(plain.value, 'ab', 'a plain write is reverted (React tracker semantics)');
  assert.equal(plog.changes, 0);
  // The script lane's write (native setter + input) is seen as a change, kept, and read back twice.
  const w = dom('<input id="q" value="ab">');
  const el = mark(w, 4, w.document.querySelector('#q')), log = controlled(w, el);
  const counts = { act: 0, read: 0 };
  const r = await act(w, 'type_text', { marker: 4, text: 'XY', replace: false }, { counts });
  assert.equal(r.outcome, 'done', JSON.stringify(r));
  assert.equal(r.verified, true);
  assert.equal(el.value, 'abXY'); assert.equal(log.state, 'abXY'); assert.equal(log.changes, 1);
  assert.equal(r.first.read, 'abXY'); assert.equal(r.second.read, 'abXY');
  assert.deepEqual(counts, { act: 1, read: 1 });
  const rep = await act(w, 'type_text', { marker: 4, text: '新的', replace: true });
  assert.equal(rep.verified, true); assert.equal(el.value, '新的'); assert.equal(log.changes, 2);
  // A textarea keeps line breaks.
  const t = dom('<textarea id="t"></textarea>');
  mark(t, 1, t.document.querySelector('#t'));
  assert.equal((await act(t, 'type_text', { marker: 1, text: 'a\r\nb', replace: true })).verified, true);
  assert.equal(t.document.querySelector('#t').value, 'a\nb');
});

await add('page-late-revert-is-unverified', async () => {
  const w = dom('<input id="q" value="">');
  const el = mark(w, 4, w.document.querySelector('#q'));
  controlled(w, el, { late: true });
  const counts = { act: 0, read: 0 };
  const r = await act(w, 'type_text', { marker: 4, text: 'hello', replace: true }, { counts });
  assert.equal(r.outcome, 'done'); assert.equal(r.first.matches, true, 'first read holds it');
  assert.equal(r.second.matches, false, 'the second read sees the revert'); assert.equal(r.verified, false);
  assert.deepEqual(counts, { act: 1, read: 1 }, 'never written again');
});

await add('page-refused-targets-before-any-write', async () => {
  const cases = [
    ['<input type="password">', 'target_password'], ['<input name="user_password">', 'target_password'],
    ['<input autocomplete="current-password">', 'target_password'],
    ['<input autocomplete="one-time-code">', 'target_otp'], ['<input name="otp">', 'target_otp'], ['<input placeholder="短信验证码">', 'target_otp'],
    ['<input name="captcha">', 'target_otp'],
    ['<input autocomplete="cc-number">', 'target_private'], ['<input name="cvv">', 'target_private'],
    ['<input type="file">', 'target_file'],
    ['<input type="submit" value="Pay">', 'target_submit'], ['<button>Send</button>', 'target_submit'],
    ['<input type="date">', 'target_temporal'], ['<input type="checkbox">', 'target_custom'], ['<input type="number">', 'target_custom'],
    ['<div>plain</div>', 'target_custom'], ['<input disabled>', 'target_disabled'], ['<input readonly>', 'target_disabled'],
    ['<input maxlength="2">', 'target_maxlength'],
  ];
  for (const [html, word] of cases) {
    const w = dom(html);
    const el = mark(w, 1, w.document.body.firstElementChild);
    let events = 0;
    for (const k of ['input', 'change', 'focus']) el.addEventListener(k, () => events++);
    const before = el.value;
    const r = await act(w, 'type_text', { marker: 1, text: 'abc', replace: false });
    assert.deepEqual(r, { outcome: 'not_delivered', target: word, url: 'https://shop.test/form' }, html);
    assert.equal(events, 0, `${html}: no event`); assert.equal(el.value, before, `${html}: no write`);
  }
  // A private field (read.js registry), a line break in a one-line input (a Return there: submit), shadow DOM, an iframe,
  // a stale marker, another host, contenteditable without an insert command (jsdom: page_refused).
  const p = dom('<form><input id="a"></form>');
  p.__chromeBridgePrivate = { set: new Set([p.document.querySelector('#a')]), like: [] };
  mark(p, 1, p.document.querySelector('#a'));
  assert.equal((await act(p, 'type_text', { marker: 1, text: 'x' })).target, 'target_private');
  const n = dom('<input id="a">'); mark(n, 1, n.document.querySelector('#a'));
  assert.equal((await act(n, 'type_text', { marker: 1, text: 'x\ny' })).target, 'submit_requested');
  assert.equal((await act(n, 'type_text', { marker: 1, text: 'x', host: 'other.test' })).target, 'host_changed');
  assert.equal((await act(n, 'type_text', { marker: 9, text: 'x' })).target, 'target_stale');
  const s = dom('<div id="h"></div>');
  const root = s.document.querySelector('#h').attachShadow({ mode: 'open' });
  root.innerHTML = '<input>';
  mark(s, 1, root.querySelector('input'));
  assert.equal((await act(s, 'type_text', { marker: 1, text: 'x' })).target, 'target_shadow');
  const f = dom('<iframe></iframe>');
  const inner = f.document.querySelector('iframe').contentDocument;
  inner.body.innerHTML = '<input>';
  mark(f, 1, inner.querySelector('input'));
  assert.equal((await act(f, 'type_text', { marker: 1, text: 'x' })).target, 'target_iframe');
  const c = dom('<div contenteditable="true">old</div>');
  const ce = mark(c, 1, c.document.querySelector('div'));
  Object.defineProperty(ce, 'isContentEditable', { value: true });
  assert.equal((await act(c, 'type_text', { marker: 1, text: 'x' })).target, 'page_refused');
  assert.equal(ce.textContent, 'old');
});

await add('page-human-check-stops-before-write', async () => {
  for (const title of ['403 Forbidden', 'Just a moment...', '429 Too Many Requests']) {
    const w = dom('<select id="s"><option>a</option><option>b</option></select>', { title });
    const sel = mark(w, 1, w.document.querySelector('#s'));
    const r = await act(w, 'select_option', { marker: 1, option: 'b' });
    assert.equal(r.outcome, 'blocked', title); assert.equal(r.delivered, false); assert.ok(r.gate.blocked.kind);
    assert.equal(sel.selectedIndex, 0, `${title}: nothing written`);
  }
  // A failed acting evaluation is delivery unknown (no read, no second write).
  const w = dom('<input id="a">'); mark(w, 1, w.document.querySelector('#a'));
  const counts = { act: 0, read: 0 };
  const ev = evaluatorFor(w, counts);
  const r = await SL.runScriptAction({ tool: 'type_text', request: { marker: 1, text: 'x', host: 'shop.test' },
    evaluator: { ...ev, evaluate: async s => { await ev.evaluate(s); throw new Error('no answer'); } } });
  assert.equal(r.outcome, 'unknown'); assert.deepEqual(counts, { act: 1, read: 0 });
});

/* ------------------------------------------------------------ call: production callTool, fake bridge, jsdom pages */

const BOUNDS = { left: 0, top: 0, width: 1200, height: 900 };
const SENT = ['activate_tab', 'activate_index', 'activate_main', 'activate_raise', 'activate_app']
  .map((stage, i) => ({ sequence: i + 1, stage, entered: true, delivery: 'sent', acknowledged: true }));
let state, cgN = 700;
const target = id => ({ tabId: id, windowId: 7, chromePid: 42, cgWindow: state.cg, tabActive: true, minimized: false,
  bounds: { ...BOUNDS }, url: state.pages.get(id)?.location.href ?? 'https://shop.test/form', title: 't' });
const confirmed = (id, tab = 10) => ({ ok: true, inputDelivery: 'sent', stages: SENT, epoch: 1, operationId: id, ...target(tab),
  tabActive: true, windowIndex: 1, frontmost: 'Google Chrome', frontmostPid: 42, waitedMs: 0, targetOnTop: true, keyWindowIsTarget: true,
  frontmostChanged: false, prevFrontPutBack: false,
  geometry: { mode: 'fit-current', beforeBounds: { ...BOUNDS }, displayId: 1, branch: 'usable', changed: false, possiblyChanged: false } });
function fakePage(kind, tab) {
  const t = target(tab);
  if (kind === 'read') return { ok: true, text: 'Fixture page text', target: t };
  if (kind === 'locate') return { bounds: t.bounds, view: { innerWidth: 1200, innerHeight: 800, outerWidth: 1200, outerHeight: 900 },
    aim: { x: 100, y: 112 }, rect: { x: 10, y: 100, width: 200, height: 24 }, visible: { x: 10, y: 100, width: 200, height: 24 },
    hitOk: true, chain: [], tag: 'select', target: t };
  if (kind === 'native-select') return { ok: true, nativeSelect: false, hasFocus: true, control: 'ordinary', target: t };
  throw new Error(`unexpected page script ${kind}`);
}
/** Every bridge entry point counts (state.calls); the hold (the real lane's input session) fails input_stuck. */
function fakeBridge() {
  const fake = Object.fromEntries(idx.__bridgeKeysForTests().map(k => [k, async () => { throw new Error(`B.${k} reached in fastpath2 test`); }]));
  Object.assign(fake, {
    pageDialog: async () => ({ ok: true, open: false }),
    keepAwake: () => () => {},
    ensureScreenAwake: async () => ({ locked: false, displays: 1, woke: false }),
    axInput: async () => ({ ok: true, frontmost: true, windowMatches: true, nodeFound: true, documentToken: 'doc1', focusedDocumentToken: 'doc1',
      menuOpen: false, nativeMenuOpen: false, nativePopup: false }),
    pageScript: async (kind, vars = {}) => ['act', 'block'].includes(kind) ? bridge.pageScript(kind, vars) : `fakePage(${JSON.stringify(kind)})`,
    evalInPage: async (src, tab) => {
      const w = state.pages.get(Number(tab));
      if (/"mode":"act"/.test(src)) {
        state.acts++;
        if (state.evalFault === 'act') { w.eval(src); throw Object.assign(new Error('Chrome did not answer'), { code: 'chrome_error' }); }
      } else if (/"mode":"read"/.test(src)) state.reads++;
      w.fakePage = k => JSON.stringify(fakePage(k, Number(tab)));
      const r = JSON.parse(w.eval(src));
      return { ...r, target: target(Number(tab)) };
    },
    pageContentRect: async () => ({ ok: false }),
    chromeInfo: async tab => target(tab == null ? 10 : Number(tab)),
    listTabs: async () => ({ ok: true, frontmost: 'Google Chrome', chromePid: 42, windows: [{ id: 7, index: 1, minimized: false, mode: 'normal',
      tabs: [...state.pages.keys()].map(id => ({ id, url: target(id).url, title: 't', active: id === 10 })) }] }),
    openInputSession: async () => ({
      get interrupted() { return null; },
      request: async req => {
        if (req.op === 'hold') {
          state.holds++;
          const keys = (req.clearStuck?.keys || []).map(k => ({ key: k, posted: true, held: true }));
          return { ok: false, error: 'input_stuck', stuckKeyClear: 'still_held', stuckKeys: keys };
        }
        if (req.op === 'nativeChrome' && req.intent?.kind === 'activate') return confirmed(req.operationId);
        return { ok: true, epoch: 1, operationId: req.operationId, stages: [], inputMonitor: true, takeover: { active: true } };
      },
      close: async () => ({ ok: true, takeover: { active: false, swallowedKeys: 0, swallowedPointer: 0 } }),
    }),
    snapshotScene: async () => ({ appPid: 99, chromeWindow: 7, chromeTab: 10 }),
    restoreScene: async () => ({ ok: true, appFrontmost: true }),
    activateChrome: async () => { throw new Error('activateChrome reached'); },
    openNavigationObserver: async () => ({ startedAt: Date.now(), untouched: async () => true, close: async () => {} }),
    cgevent: async args => {
      if (args[0] === 'displays') return { ok: true, locked: false, displaysAsleep: false, displays: [{ id: 1 }] };
      if (args[0] === 'mousepos') return { x: 10, y: 20 };
      if (args[0] === 'windowsat') return { windows: [] };
      if (args[0] === 'windowstack') return { ok: false };
      if (args[0] !== 'idle') throw new Error(`B.cgevent ${args[0]} reached in fastpath2 test`);
      return { ok: true, idle: 31, clickIdle: 100, keyIdle: 31, keyAt: Date.now() - 31_000, held: ['A'], heldCodes: [0] };
    },
  });
  return Object.fromEntries(Object.entries(fake).map(([k, f]) => [k, (...a) => { state.calls.push(k); return f(...a); }]));
}
const FORM = '<select id="s"><option>小号</option><option>中号</option><option>大号</option></select><input id="q" value="ab"><input id="p" type="password">';
function formPage(o = {}) {
  const w = dom(FORM, o);
  mark(w, 3, w.document.querySelector('#s'));
  const q = mark(w, 4, w.document.querySelector('#q'));
  mark(w, 5, w.document.querySelector('#p'));
  w.react = controlled(w, q, o);
  return w;
}
const CLOCK = { t: Date.now() };
async function world({ lane = 'auto', pages = { 10: formPage() } } = {}) {
  for (const t = Date.now(); idx.__taskHoldForTests() && Date.now() - t < 3000;) await sleep(20);
  idx.__resetPanelTaskForTests(); idx.__resetLedgerForTests(); idx.__resetNativeTargetsForTests(); idx.__resetShotsForTests();
  idx.__repeatBreakerForTests().clear();
  idx.__setTakeoverForTests(true);
  idx.__setRetryForTests({ maxMs: 20_000, pauseMs: 10 });
  idx.__inputLaneForTests().reset();
  CLOCK.t = Date.now();
  idx.__inputLaneForTests({ now: () => CLOCK.t });
  S.writeSettings({ inputMode: 'auto', inputSpeed: 1, paused: false });
  if (lane) process.env.CHROME_BRIDGE_INPUT_LANE = lane; else delete process.env.CHROME_BRIDGE_INPUT_LANE;
  for (const f of ['site-evidence.json', 'site-cooldown.json']) await rm(path.join(SETTINGS_DIR, f), { force: true });
  state = { cg: ++cgN, pages: new Map(Object.entries(pages).map(([k, v]) => [Number(k), v])), holds: 0, acts: 0, reads: 0, calls: [], evalFault: null };
  idx.__setBridgeForTests(fakeBridge());
  for (const id of state.pages.keys()) await T.registerTab(id, target(id).url, { windowId: 7, agentName: 'fastpath2-test' });
  await rm(ACTIVITY, { force: true });
}
async function rows() { return (await readFile(ACTIVITY, 'utf8').catch(() => '')).split('\n').filter(Boolean).map(l => JSON.parse(l)); }
async function run(name, args) {
  const n = state.calls.length;
  const r = await idx.callTool({ params: { name, arguments: args } }, {});
  return { text: r.content.filter(c => c.type === 'text').map(c => c.text).join('\n'), isError: !!r.isError,
    error: r.structuredContent?.error || null, calls: state.calls.slice(n) };
}
const TAKEOVER = ['openInputSession', 'activateChrome', 'snapshotScene', 'restoreScene', 'selectTab', 'openNavigationObserver', 'cgevent'];
const noTakeover = (r, where) => { for (const k of TAKEOVER) assert.ok(!r.calls.includes(k), `${where}: ${k} reached on the script lane (${r.calls})`); };

await add('call-script-select-no-lock-no-activation', async () => {
  await world();
  const r = await run('select_option', { tab: 10, marker: 3, option: '中号' });
  assert.equal(r.isError, false, r.text);
  assert.match(r.text, /✅ 下拉框 \[3\] 已选「中号」（页面脚本选中，没有接管键鼠；两次读回一致；页面地址没有变化）/);
  assert.equal(state.pages.get(10).document.querySelector('#s').selectedIndex, 1);
  assert.equal(state.holds, 0); assert.equal(state.acts, 1); assert.equal(state.reads, 1);
  noTakeover(r, 'select');
  const row = (await rows()).at(-1);
  assert.deepEqual([row.tool, row.ok, row.lane, row.laneReason, row.inputDelivery, row.host], ['select_option', true, 'script', 'site_ok', 'sent', 'shop.test']);
  assert.doesNotMatch(JSON.stringify(row), /中号|\/form|#s|marker/, 'no option, URL path or selector in the row');
  evidence.push(`script select: bridge calls ${r.calls.join(',')}`);
});

await add('call-script-type-react', async () => {
  await world();
  const r = await run('type_text', { tab: 10, marker: 4, text: 'XY' });
  assert.equal(r.isError, false, r.text);
  assert.match(r.text, /✅ 已输入并在输入框里确认：页面脚本写入 2 个字符/);
  const w = state.pages.get(10);
  assert.equal(w.document.querySelector('#q').value, 'abXY'); assert.equal(w.react.changes, 1);
  assert.equal(state.holds, 0); assert.deepEqual([state.acts, state.reads], [1, 1]);
  noTakeover(r, 'type');
  const row = (await rows()).at(-1);
  assert.deepEqual([row.lane, row.laneReason, row.ok], ['script', 'site_ok', true]);
  assert.doesNotMatch(JSON.stringify(row), /XY|abXY/, 'no text in the row');
});

await add('call-undelivered-continues-real-once', async () => {
  await world();
  const r = await run('type_text', { tab: 10, marker: 5, text: 'secret' });
  assert.equal(r.error?.code, 'input_stuck', r.text);
  assert.equal(state.acts, 1, 'one script attempt'); assert.equal(state.reads, 0);
  assert.equal(state.holds, 1, 'exactly one real-input attempt in the same call');
  assert.equal(state.pages.get(10).document.querySelector('#p').value, '', 'the password field was never written');
  const row = (await rows()).at(-1);
  assert.deepEqual([row.lane, row.laneReason], ['real', 'target_password']);
  // One real attempt = the real lane's entry checks once: as many dialog checks as the same call on the real lane alone.
  const dialogs = r.calls.filter(k => k === 'pageDialog').length;
  await world({ lane: null });
  const alone = await run('type_text', { tab: 10, marker: 5, text: 'secret' });
  assert.equal(alone.error?.code, 'input_stuck');
  assert.ok(dialogs >= 1);
  assert.equal(dialogs, alone.calls.filter(k => k === 'pageDialog').length, 'the fallback ran the real lane exactly once');
  // Submit-type requests never try the script lane at all.
  await world();
  const s = await run('type_text', { tab: 10, marker: 4, text: 'x', submit: true });
  assert.equal(s.error?.code, 'input_stuck'); assert.equal(state.acts, 0); assert.equal(state.holds, 1);
  assert.equal((await rows()).at(-1).laneReason, 'submit_requested');
});

await add('call-delivered-never-resent', async () => {
  await world({ pages: { 10: formPage({ late: true }) } });
  const r = await run('type_text', { tab: 10, marker: 4, text: 'XY' });
  assert.equal(r.error?.code, 'input_unconfirmed', r.text);
  assert.equal(r.error.inputDelivery, 'sent'); assert.equal(r.error.typeFailReason, 'text_mismatch');
  assert.match(r.text, /已用页面脚本写入一次[\s\S]*不会重发/);
  assert.deepEqual([state.acts, state.reads, state.holds], [1, 1, 0], 'no second write on either lane');
  // A failed acting evaluation: delivery unknown, no read, no real attempt.
  await world();
  state.evalFault = 'act';
  const u = await run('select_option', { tab: 10, marker: 3, option: '大号' });
  assert.equal(u.error?.code, 'select_failed', u.text); assert.equal(u.error.inputDelivery, 'unknown');
  assert.deepEqual([state.acts, state.reads, state.holds], [1, 0, 0]);
  // The breaker does not turn it into retries either: the agent's own repeat goes through the lane again (no automatic one).
});

await add('call-bot-hostile-and-setting-real', async () => {
  await world({ pages: { 10: formPage({ url: 'https://www.linkedin.com/jobs' }) } });
  const r = await run('select_option', { tab: 10, marker: 3, option: '中号' });
  assert.equal(r.error?.code, 'input_stuck'); assert.equal(state.acts, 0); assert.equal(state.holds, 1);
  assert.deepEqual([(await rows()).at(-1).lane, (await rows()).at(-1).laneReason], ['real', 'bot_hostile']);
  await world({ lane: null });
  const d = await run('select_option', { tab: 10, marker: 3, option: '中号' });
  assert.equal(d.error?.code, 'input_stuck'); assert.equal(state.acts, 0); assert.equal(state.holds, 1);
  assert.deepEqual([(await rows()).at(-1).lane, (await rows()).at(-1).laneReason], ['real', 'setting_real']);
});

await add('call-403-cooldown-new-tab-real-then-stop', async () => {
  await world({ pages: { 10: formPage({ title: '403 Forbidden' }), 11: formPage() } });
  const r = await run('select_option', { tab: 10, marker: 3, option: '中号' });
  assert.equal(r.error?.code, 'script_cooldown', r.text);
  assert.equal(r.error.inputDelivery, 'not_sent');
  assert.match(r.text, /16 分钟冷却/); assert.match(r.text, /\n下一步：[^\n]+ ｜ 不要：[^\n]+$/);
  assert.deepEqual([state.acts, state.reads, state.holds], [1, 0, 0]);
  assert.equal(state.pages.get(10).document.querySelector('#s').selectedIndex, 0);
  const ev = SR.createEvidenceStore({ file: path.join(SETTINGS_DIR, 'site-evidence.json') }).get('shop.test');
  assert.ok(ev.blocked?.count >= 1, 'blocked evidence recorded for the key');
  const cool = JSON.parse(await readFile(path.join(SETTINGS_DIR, 'site-cooldown.json'), 'utf8').catch(() => 'null'));
  assert.ok(cool, 'the cool-down file was written');
  assert.deepEqual(Object.keys(cool.sites), ['shop.test']); assert.deepEqual(cool.sites['shop.test'].tabs, [10]);
  // 15 minutes later: refused before the queue, nothing reaches the bridge (tab 10, open_tab to the site, a read).
  CLOCK.t += 15 * 60_000;
  for (const [name, args] of [['select_option', { tab: 10, marker: 3, option: '中号' }], ['read_page', { tab: 10 }],
    ['type_text', { tab: 10, marker: 4, text: 'x' }], ['open_tab', { url: 'https://shop.test/other', why: 'needs_user_login' }]]) {
    const c = await run(name, args);
    assert.equal(c.error?.code, 'script_cooldown', `${name}: ${c.text}`);
    assert.deepEqual(c.calls, [], `${name}: the bridge was reached`);
    assert.match(c.text, /约 1 分钟后结束/);
  }
  // Another tab of the site still cooling: refused after the read-only URL lookup, before any input.
  const other = await run('select_option', { tab: 11, marker: 3, option: '中号' });
  assert.equal(other.error?.code, 'script_cooldown'); assert.deepEqual([state.acts, state.holds], [1, 0]);
  assert.ok(other.calls.every(k => k === 'chromeInfo'), other.calls.join(','));
  // Repeated, it stays the cool-down's own refusal (never counted by the repeat breaker).
  for (let i = 0; i < 4; i++) assert.equal((await run('select_option', { tab: 11, marker: 3, option: '中号' })).error?.code, 'script_cooldown', `repeat ${i}`);
  // 17 minutes: open_tab is no longer refused by the cool-down; the old tab stays retired; a new tab goes real.
  CLOCK.t += 2 * 60_000;
  const open = await run('open_tab', { url: 'https://shop.test/other', why: 'needs_user_login' });
  assert.notEqual(open.error?.code, 'script_cooldown', open.text);
  const old = await run('select_option', { tab: 10, marker: 3, option: '中号' });
  assert.equal(old.error?.code, 'script_cooldown'); assert.match(old.text, /已停用/); assert.deepEqual(old.calls, []);
  const holds = state.holds;
  const fresh = await run('select_option', { tab: 11, marker: 3, option: '中号' });
  assert.equal(fresh.error?.code, 'input_stuck', fresh.text);
  assert.deepEqual([state.acts, state.holds - holds], [1, 1], 'the new tab: real input, no script attempt');
  assert.deepEqual([(await rows()).at(-1).lane, (await rows()).at(-1).laneReason], ['real', 'script_blocked']);
  // The real lane is blocked too: stop, say so, no other lane.
  state.pages.set(11, formPage({ title: '403 Forbidden' }));
  const stop = await run('select_option', { tab: 11, marker: 3, option: '中号' });
  assert.equal(stop.error?.code, 'site_blocked', stop.text);
  assert.match(stop.text, /冷却后改用真实键鼠仍被拦：停下，在对话里告诉用户；不要再换输入方式或工具/);
  assert.deepEqual([state.acts, state.holds - holds], [1, 1], 'no script attempt and no input');
  const after = JSON.parse(await readFile(path.join(SETTINGS_DIR, 'site-cooldown.json'), 'utf8'));
  assert.ok(Number.isSafeInteger(after.sites['shop.test'].realBlockedAt));
  evidence.push('403: script_cooldown at 0 and 15 min (bridge untouched), retired tab and real on a new tab at 17 min, stop on the real block');
});

await add('call-block-at-readback-is-sent', async () => {
  const w = formPage();
  w.document.querySelector('#s').addEventListener('change', () => { w.document.title = '429 Too Many Requests'; });
  await world({ pages: { 10: w } });
  const r = await run('select_option', { tab: 10, marker: 3, option: '大号' });
  assert.equal(r.error?.code, 'script_cooldown', r.text);
  assert.equal(r.error.inputDelivery, 'sent'); assert.match(r.text, /这一步已写入一次，不会重发/);
  assert.deepEqual([state.acts, state.reads, state.holds], [1, 1, 0]);
});

await add('call-gates-still-refuse-on-script-lane', async () => {
  await world();
  S.writeSettings({ paused: true });
  const p = await run('select_option', { tab: 10, marker: 3, option: '中号' });
  assert.equal(p.error?.code, 'paused_by_user', p.text);
  S.writeSettings({ paused: false });
  idx.__setTaskCancelledForTests('t-stop');
  const c = await run('select_option', { tab: 10, marker: 3, option: '中号', task: 't-stop' });
  assert.equal(c.error?.code, 'user_cancelled', c.text);
  idx.__resetPanelTaskForTests();
  idx.__handoffsForTests().set(10, { ended: false, token: 'tok-1', timer: null, watch: null });
  const h = await run('type_text', { tab: 10, marker: 4, text: 'x' });
  assert.equal(h.error?.code, 'handoff_pending', h.text);
  idx.__handoffsForTests().clear();
  assert.deepEqual([state.acts, state.reads, state.holds], [0, 0, 0], 'nothing written, no input');
  assert.equal(state.pages.get(10).document.querySelector('#s').selectedIndex, 0);
});

await add('row-lane-fields-closed', async () => {
  const base = { tool: 'type_text', ok: true };
  assert.deepEqual(['lane', 'laneReason'].map(k => S.activityRecord({ ...base, lane: 'script', laneReason: 'eligible' })[k]), ['script', 'eligible']);
  for (const bad of [{ lane: 'fast', laneReason: 'eligible' }, { lane: 'script', laneReason: 'https://x.test/a' }, { lane: 'real' },
    { lane: 'real', laneReason: 'shop.test' }]) {
    const row = S.activityRecord({ ...base, ...bad });
    assert.equal(row.lane, undefined, JSON.stringify(bad)); assert.equal(row.laneReason, undefined);
  }
  assert.equal(S.activityRecord({ tool: 'click', ok: true, lane: 'real', laneReason: 'setting_real' }).lane, undefined, 'only the two tools');
});

idx.__resetPanelTaskForTests();
delete process.env.CHROME_BRIDGE_INPUT_LANE;
for (const line of evidence) console.log(`  evidence  ${line}`);
console.log(`\nfastpath2 tests: ${passed} passed, ${failed} failed.`);
await rm(tmp, { recursive: true, force: true }).catch(() => {});
process.exit(failed ? 1 : 0);
