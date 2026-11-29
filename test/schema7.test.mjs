#!/usr/bin/env node
/* SCHEMA7 (problems-20261101, contracts-batch7.md): every MCP tools/call is checked against its tool's published input
 * schema before anything happens (src/validate.js, the tools/call handler admitToolCall in src/index.js). Invalid
 * arguments and unknown tools are refused with one finite error (`invalid_arguments` + keyword + a declared property, or
 * `unknown_tool`), inputDelivery not_sent, no submitted value or undeclared name echoed, and nothing else happens: no Chrome
 * or helper call, no page-event preempt, no presence write, no plan or hold change. task_plan needs return_focus unless
 * done:true (a done:true call still releases, whatever its values); site_flow (CATALOG1, in routines' place) needs each action's own fields. r2: an own key the
 * SDK's parsing would drop from `arguments` (`__proto__`, at the top level or below) is refused on the raw message the same way. Valid calls of
 * all 19 tools reach their tool unchanged (no coercion, defaults or removal); same-nonce routine dedupe and distinct runs
 * are kept; the published tool definitions are byte-identical to fd936bc.
 * Production path: the real server (src/index.js) over the SDK's InMemoryTransport and Client, raw tools/call requests
 * (no client-side checking), a fake bridge whose every call is counted and refused. Nothing reaches Chrome, the input
 * helper or the screen.
 * Kinds: new (each FAILs with src/index.js at fd936bc), guard (a limit of src/validate.js), kept (behaviour pinned; passes
 * at fd936bc too). SCHEMA7_CASE=<name>[,…] runs those cases; SCHEMA7_WATCHDOG_MS shortens every watchdog (a watchdog prints
 * TIMEOUT, never FAIL, and exits 124). r3: a child process that cannot start, ends by a signal or ends without its summary is
 * classified before any behavioural assertion: an anchored SPAWN / SIGNAL / INFRA line, never FAIL, exit 125;
 * SCHEMA7_CHILD_FAULT=signal|spawn|exit makes the proto-stdio child do each (rerun.sh's proof). */
import './isolate-settings.mjs';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const tmp = await mkdtemp(path.join(os.tmpdir(), 'cb-schema7-'));
for (const k of Object.keys(process.env)) if (/^(CLAUDE_CODE_|KITTY_)/.test(k) || k === 'CLAUDECODE') delete process.env[k];
Object.assign(process.env, {
  HOME: path.join(tmp, 'home'), TMPDIR: tmp,
  CHROME_BRIDGE_TAB_DIR: path.join(tmp, 'tabs'), CHROME_BRIDGE_LOCK: path.join(tmp, 'lock', 'input.lock'),
  CHROME_BRIDGE_AGENT_STATE: path.join(tmp, 'agent-window.json'), CHROME_BRIDGE_NOTIFY: '0', CHROME_BRIDGE_AGENT_NAME: 'schema7-test',
  CHROME_BRIDGE_HABITS: 'off', CHROME_BRIDGE_MENUBAR: '0', CHROME_BRIDGE_LANG: 'zh', CHROME_BRIDGE_WARM: '0',
  CHROME_BRIDGE_SWEEP: '0', CHROME_BRIDGE_RETRY_MAX_MS: '200',
});
for (const k of ['MYCHROME_FOCUS_BACKEND', 'MYCHROME_FOCUS_CARBON_FLAG', 'MYCHROME_FOCUS_RERAISE', 'CHROME_BRIDGE_CALL_BUDGET_MS',
  'CHROME_BRIDGE_SECURE_WAIT_MS', 'CHROME_BRIDGE_IDLE_S', 'CHROME_BRIDGE_IDLE_MAX_MS', 'CHROME_BRIDGE_TAKEOVER', 'CGEVENT_DRYRUN',
  'CGEVENT_BIN', 'CHROME_BRIDGE_CLICK_DIAGNOSTICS', 'CHROME_BRIDGE_TIMING_DETAIL']) delete process.env[k];
await mkdir(path.join(tmp, 'lock'));
await mkdir(process.env.HOME);
await writeFile(process.env.CHROME_BRIDGE_AGENT_STATE, JSON.stringify({ byProfile: { Default: { windowId: 7, name: 'Me' } } }));

const idx = await import('../src/index.js');
const S = await import('../src/settings.js');
const { BridgeError } = await import('../src/bridge.js');
const { LOCK_DIR } = await import('../src/lock.js');
const { Client } = await import('@modelcontextprotocol/sdk/client/index.js');
const { InMemoryTransport } = await import('@modelcontextprotocol/sdk/inMemory.js');
const { CallToolResultSchema } = await import('@modelcontextprotocol/sdk/types.js');
const V = await import('../src/validate.js');
const ACTIVITY = process.env.CHROME_BRIDGE_ACTIVITY;
const ONLY = process.env.SCHEMA7_CASE ? process.env.SCHEMA7_CASE.split(',') : null;
const sleep = ms => new Promise(r => setTimeout(r, ms));
idx.__recordForTests(true);
idx.__notifyForTests({ send: () => {}, everyMs: 60_000 });   // no real notification can leave this file

/** Planted text that must never reach a reply, its structured facts or a row (a submitted value, a hostile property name). */
const SECRET = 'S7SECRET';
const HOSTILE = `https://evil.example/${SECRET}?token=${SECRET}`;
const TOOLS = idx.__toolsForTests();
const NAMES = TOOLS.map(t => t.name);
const DECLARED = Object.fromEntries(TOOLS.map(t => [t.name, new Set(Object.keys(t.inputSchema.properties ?? {}))]));
/** fd936bc's published tool definitions (JSON.stringify of the 19 tools): SCHEMA7 does not change one byte. */
const TOOLS_SHA256_FD936BC = '60548bfbabe74bd5d853791d525704b8875b7b4d96a9a0b780984f0c7c6cfcf7';
/** TEXT7 (contracts-batch7.md "TEXT7 scope" item 6): the published definitions after TEXT7's description and annotation bytes,
 * and fd936bc's 19 input schemas with every string-valued description removed, as [name, schema] pairs — TEXT7 changes no
 * schema byte (names, order, properties, types, enums, defaults, bounds, required, additionalProperties). */
const TOOLS_SHA256_TEXT7 = 'ac06e3778af4acd1c3044968b51703711e9d5c63b9b3daf6e6fe0c38d09deb34';
const INPUT_SCHEMAS_SHA256_FD936BC = '497f2c2740df2ae5bd922aedf87b81244c69d88dc7a3c515d45b3c727795cc38';
const stripProse = (v) => Array.isArray(v) ? v.map(stripProse) : v && typeof v === 'object'
  ? Object.fromEntries(Object.entries(v).filter(([k, x]) => !(k === 'description' && typeof x === 'string')).map(([k, x]) => [k, stripProse(x)])) : v;
/** ROUTE9 + TEXT7 (integration batch 7+9): the 20 tools as published (TEXT7's prose and annotations, then site_route). */
const TOOLS_SHA256_INTEG79 = '075251bf7e697d2d08df68b64709b50270e961f12e04513d3873d1fcf6948fae';
/** WORDING1 (batch 15, docs/wording1-report.md): description prose only — wait_for_user's user-only list (no "pay"), task_plan's
 * 2-minute / 30-minute give-back, and shorter wording elsewhere to stay within 13,500 for the 19; no schema byte changed
 * (INPUT_SCHEMAS_SHA256_FD936BC still holds). The set as published now. */
const TOOLS_SHA256_WORDING1 = 'b5723ab4a6374f1af4dfa2eb37f4a95a919d277d7b76a57bf55b3ba6529688ed';
/** CATALOG1 (docs/catalog1-design.md §8.2): site_flow in the place of routines (2nd); the 18 other tools unchanged
 * (KEPT18_SHA256 / KEPT18_INPUT_SCHEMAS_SHA256, measured at 1644fea, where INPUT_SCHEMAS_SHA256_FD936BC held). The set as published now. */
const TOOLS_SHA256_CATALOG1 = 'bc51f6f35cc7f453c61f1f361cdd129ddfb9b4ef6b45c204032766e622f94bb4';
const INPUT_SCHEMAS_SHA256_CATALOG1 = 'bf29e94e2d4de5c09aa1ba60792e2d42ad3b38181d2e673714b417326cd38739';
const KEPT18_INPUT_SCHEMAS_SHA256 = 'cd3c85bfa2e6983b2c79f6ac95e2bd4019dc395ff787373a8a3206bda289042d';
/** TIER1 (owner 2026-11-29): open_tab's why optional (required ['url']), its description and why's description; site_route no
 * longer served. The 17 other tools' input schemas are byte-identical to bc8d047's (KEPT17, measured on both); was KEPT18 above. */
const KEPT17_INPUT_SCHEMAS_SHA256 = '7d872c0a5264a0665cf797fbee8478659b6547f3bca3917ac434f4801d42f76b';
const INPUT_SCHEMAS_SHA256_TIER1 = '939eacf19b2deef2c0bba85f57faa0a1c779107cd0dcb1ee881515cf851f0532';
const TOOLS_SHA256_TIER1 = 'befa925914a0258b70d0a550ae9b83bd922c6f72bfa01e815a0e8435e80afdf1';
void KEPT18_INPUT_SCHEMAS_SHA256;

/* ------------------------------------------------------------ fixture: a fake bridge, a spy on page events, the transport */

const bridgeCalls = [];
const fake = {};
for (const key of idx.__bridgeKeysForTests()) {
  // keepAwake returns its stopper; disposing the page-prompt observer (transport close) succeeds; everything else refuses.
  fake[key] = key === 'keepAwake' ? (() => { bridgeCalls.push(key); return () => {}; })
    : key === 'disposePagePromptObserver' ? async () => { bridgeCalls.push(key); }
      : async () => { bridgeCalls.push(key); throw new BridgeError('chrome_not_running', 'schema7 fake bridge: no Chrome here'); };
}
idx.__setBridgeForTests(fake);
const preempts = [];
const pageEvents = idx.__pageEventsForTests().events;
const preempt = pageEvents.preempt;
pageEvents.preempt = (...a) => { preempts.push(a[0]); return preempt.apply(pageEvents, a); };

const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
await idx.__connectForTests(serverSide);
const client = new Client({ name: 'schema7-test', version: '1' }, { capabilities: {} });
await client.connect(clientSide);

class WatchdogTimeout extends Error {}
/** r3: the test's own machinery failed (a child that could not start, ended by a signal, or ended without its summary): no
 * verdict on the code under test. Printed as an anchored SPAWN / SIGNAL / INFRA line; the file then exits 125. */
class InfraFailure extends Error { constructor(kind, message) { super(message); this.kind = kind; } }
const WATCHDOG_MS = Number(process.env.SCHEMA7_WATCHDOG_MS) > 0 ? Number(process.env.SCHEMA7_WATCHDOG_MS) : null;
async function within(promise, ms, label) {
  const limit = WATCHDOG_MS ?? ms, TIMED_OUT = Symbol('timed_out');
  let timer;
  const r = await Promise.race([promise, new Promise(res => { timer = setTimeout(res, limit, TIMED_OUT); })]);
  clearTimeout(timer);
  if (r === TIMED_OUT) throw new WatchdogTimeout(`${label}: still running after ${limit} ms (watchdog)`);
  return r;
}
/** r2: a tools/call whose `arguments` is JSON text, parsed as a transport parses a line (JSON.parse keeps an own `__proto__`
 * key), sent on the client's side of the in-memory link and answered by the real server; its reply is taken off the link. */
const rawReplies = new Map();
const clientMessage = clientSide.onmessage;
clientSide.onmessage = (message, extra) => {
  const done = rawReplies.get(message?.id);
  if (!done) return clientMessage?.(message, extra);
  rawReplies.delete(message.id); done(message);
};
let rawSeq = 0;
async function rawCall(name, argumentsJson) {
  const id = `schema7-raw-${++rawSeq}`;
  const message = JSON.parse(`{"jsonrpc":"2.0","id":${JSON.stringify(id)},"method":"tools/call","params":{"name":${JSON.stringify(name)},"arguments":${argumentsJson}}}`);
  const reply = new Promise(resolve => rawReplies.set(id, resolve));
  await clientSide.send(message);
  const m = await reply;
  if (m.error) throw new Error(`JSON-RPC error ${m.error.code}`);
  return CallToolResultSchema.parse(m.result);
}
/** One raw tools/call over the real server (no client-side schema check); `omit` sends no `arguments` at all; `raw` sends
 * the arguments as JSON text (rawCall). */
const call = (name, args, { omit = false, raw = null, ms = 20_000 } = {}) => within(raw !== null ? rawCall(name, raw)
  : client.request({ method: 'tools/call', params: omit ? { name } : { name, arguments: args } }, CallToolResultSchema, { timeout: 60_000 }),
  ms, `tools/call ${String(name).slice(0, 20)}`);
const text = r => (r.content ?? []).map(c => c.text ?? '').join('\n');
const rows = async () => (await readFile(ACTIVITY, 'utf8').catch(() => '')).split('\n').filter(Boolean).map(l => JSON.parse(l));
async function tree(dir, out = []) {
  let names = [];
  try { names = (await readdir(dir)).sort(); } catch { return out; }
  for (const n of names) {
    const p = path.join(dir, n), s = await stat(p).catch(() => null);
    if (s?.isDirectory()) await tree(p, out);
    else if (s) out.push([path.relative(LOCK_DIR, p), await readFile(p, 'utf8').catch(() => '?')]);
  }
  return out;
}
/** What a dispatched call changes: bridge calls, page-event preempts, presence/lock files, plan/hold, ledger, rows. */
async function observe() {
  const ledger = idx.__ledgerForTests();
  return { bridge: bridgeCalls.length, preempt: preempts.length, lock: JSON.stringify(await tree(LOCK_DIR)),
    handover: idx.__handoverRefusalForTests(), hold: idx.__taskHoldForTests() === null,
    ledger: JSON.stringify([...ledger.tabs]) + ledger.seq, rows: (await rows()).length };
}
const paused = on => S.writeSettings({ paused: on });
const ROW_KEYS = ['t', 'pid', 'who', 'color', 'tool', 'host', 'ok', 'code', 'ms', 'stage', 'inputDelivery'];

/** A refused call: the finite reply and row, no submitted value or hostile name anywhere, nothing else changed. */
async function refused(name, args, expected, opts = {}) {
  const before = await observe();
  const r = await call(name, args, opts);
  const after = await observe();
  const where = `${String(name).slice(0, 30)} ${opts.raw ?? JSON.stringify(args)?.slice(0, 80)}`;
  assert.equal(r.isError, true, `${where}: not refused: ${text(r).slice(0, 200)}`);
  const facts = { code: expected.code ?? 'invalid_arguments', stage: 'admission', inputDelivery: 'not_sent',
    ...(expected.keyword ? { keyword: expected.keyword } : {}), ...(expected.path ? { path: expected.path } : {}) };
  assert.deepEqual(r.structuredContent?.error, facts, `${where}: structured facts`);
  const t = text(r);
  assert.ok(t.length <= 600, `${where}: ${t.length} characters`);
  assert.match(t, facts.code === 'unknown_tool' ? /unknown_tool/ : new RegExp(`invalid_arguments: ${facts.keyword}${facts.path ? ` · ${facts.path.replace('|', '\\|')}` : ''}`), where);
  assert.match(t, /not_sent/, where);
  assert.ok(!JSON.stringify(r).includes(SECRET), `${where}: a submitted value or name was echoed: ${t}`);
  if (facts.code === 'unknown_tool') assert.ok(!t.includes(String(name)) || String(name) === '', `${where}: the unknown name was echoed`);
  for (const k of ['bridge', 'preempt', 'lock', 'handover', 'hold', 'ledger']) assert.deepEqual(after[k], before[k], `${where}: ${k} changed`);
  const logged = !['wake_screen'].includes(name);   // TIER1: site_route is no tool now (an unknown name is refused before it)
  assert.equal(after.rows, before.rows + (logged ? 1 : 0), `${where}: rows`);
  if (logged) {
    const row = (await rows()).at(-1);
    assert.deepEqual(Object.keys(row).sort(), [...ROW_KEYS].sort(), `${where}: row fields ${Object.keys(row)}`);
    assert.deepEqual([row.tool, row.ok, row.code, row.stage, row.inputDelivery, row.host, row.ms],
      [facts.code === 'unknown_tool' ? 'unknown' : name, false, facts.code, 'admission', 'not_sent', null, 0], `${where}: row`);
    assert.ok(!JSON.stringify(row).includes(SECRET), `${where}: row echoed a value`);
  }
  return r;
}
/** A call that passed admission: it reached its tool (callToolRun's tool_start preempt), with no admission refusal.
 * ROUTE9: site_route reaches its own branch instead (no preempt, no bridge call: its answer). */
async function admitted(name, args, opts = {}) {
  const before = preempts.length, rowsBefore = (await rows()).length, bridgeBefore = bridgeCalls.length;
  const r = await call(name, args, opts);
  const where = `${name} ${opts.omit ? '(no arguments)' : opts.raw ?? JSON.stringify(args)}`;
  if (name === 'site_route') {
    assert.ok(typeof r.structuredContent?.result?.use === 'string', `${where}: no site_route answer`);
    assert.deepEqual([preempts.length, bridgeCalls.length], [before, bridgeBefore], `${where}: left its own branch`);
  } else assert.ok(preempts.length > before, `${where}: never reached its tool`);
  assert.ok(!['invalid_arguments', 'unknown_tool'].includes(r.structuredContent?.error?.code), `${where}: refused at admission`);
  assert.doesNotMatch(text(r), /invalid_arguments|unknown_tool/, where);
  assert.ok(!(await rows()).slice(rowsBefore).some(row => row.stage === 'admission'), `${where}: an admission row`);
  return r;
}

const cases = [];
const add = (kind, name, label, fn) => cases.push({ kind, name, label, fn });
const evidence = [];

/* ------------------------------------------------------------ new: refusals at the tools/call handler */

/** One invalid call per keyword class and tool (expected keyword and declared property). */
const INVALID = [
  ['task_plan', { task: `${SECRET} task` }, 'required', 'return_focus'],
  ['task_plan', { task: 'x', done: false }, 'required', 'return_focus'],
  ['task_plan', { task: 'x'.repeat(81), return_focus: 'current' }, 'maxLength', 'task'],
  ['click', { marker: SECRET }, 'type', 'marker'],
  ['click', {}, 'required', 'marker'],
  ['click', { marker: 0 }, 'minimum', 'marker'],
  ['type_text', { text: 'x', input_mode: SECRET }, 'enum', 'input_mode'],
  ['type_text', { text: 'x', submit: 'true' }, 'type', 'submit'],
  ['click_at', { text_id: SECRET }, 'pattern', 'text_id'],
  ['read_page', { budget: 20001 }, 'maximum', 'budget'],
  ['read_page', { tab: '5' }, 'type', 'tab'],
  ['read_page', { sections: Array(21).fill('S1') }, 'maxItems', 'sections'],
  ['page_event_ack', { event_id: '', task_generation: 'g', delivery_token: 'a'.repeat(43) }, 'minLength', 'event_id'],
  // CATALOG1: site_flow in the place of routines (its nested values: stale items, the pages bound).
  ['site_flow', { action: 'mark', url: 'https://a.test/', stale: [] , pages: 11 }, 'maximum', 'pages'],
  ['site_flow', {}, 'required', 'action'],
  ['site_flow', { action: SECRET }, 'enum', 'action'],
  ['open_tab', { url: 'https://a.test/', why: SECRET }, 'enum', 'why'],
  ['open_tab', { why: 'user_asked' }, 'required', 'url'],   // TIER1: why is optional (was: { url } refused, required why)
  ['scroll', { direction: 'sideways' }, 'enum', 'direction'],
  ['scroll', { direction: 'down', amount: 21 }, 'maximum', 'amount'],
  ['press_key', { key: 'enter', times: 1.5 }, 'type', 'times'],
  ['hover', { marker: 2, step: SECRET }, 'pattern', 'step'],
  ['screenshot', { image: 'yes' }, 'type', 'image'],
  ['list_tabs', { mine: SECRET }, 'type', 'mine'],
  ['wait_for_user', { minutes: 11 }, 'maximum', 'minutes'],
  ['close_tab', {}, 'required', 'tab'],
  ['answer_dialog', {}, 'required', 'button'],
  ['upload_file', { marker: 1 }, 'required', 'path'],
  ['select_option', { marker: 1, option: 5 }, 'type', 'option'],
  ['wake_screen', { tab: 1 }, 'additionalProperties', null],
];   // TIER1: site_route is no longer a tool (its retired reply: test/site-route.test.mjs admission, test/tier1.test.mjs)
add('new', 'invalid-refused', 'an invalid call of every tool is refused at the handler: invalid_arguments + keyword + declared property, not_sent, finite row, nothing else happens, no value echoed', async () => {
  paused(true);   // at fd936bc these calls reach their tools; the pause keeps them short there (never at admission)
  try {
    for (const [name, args, keyword, p] of INVALID) await refused(name, args, { keyword, path: p });
    assert.deepEqual([...new Set(INVALID.map(x => x[0]))].sort(), [...NAMES].sort(), 'every tool has an invalid case');
    evidence.push(`invalid-refused: ${INVALID.length} invalid calls over ${NAMES.length} tools refused at admission`);
  } finally { paused(false); }
});

add('new', 'invalid-no-native', 'unpaused, invalid read_page / list_tabs calls that would reach the bridge are refused with zero bridge calls', async () => {
  for (const [name, args, keyword, p] of [['read_page', { tab: 5, budget: 5 }, 'minimum', 'budget'], ['read_page', { tab: 5, full: 'yes' }, 'type', 'full'],
    ['list_tabs', { mine: 1 }, 'type', 'mine'], ['list_tabs', { [HOSTILE]: true }, 'additionalProperties', null]]) {
    const before = bridgeCalls.length;
    await refused(name, args, { keyword, path: p });
    assert.equal(bridgeCalls.length, before, `${name}: bridge called`);
  }
  // The same tools, valid, do reach the bridge (so zero above is a refusal, not an idle fake).
  const before = bridgeCalls.length;
  await admitted('read_page', { tab: 5 });
  assert.ok(bridgeCalls.length > before, 'a valid read_page reaches the bridge');
});

add('new', 'unknown-tool', 'an unknown tool (a planted name, toString, constructor, __proto__, empty) is refused as unknown_tool, the name never echoed, row tool `unknown`', async () => {
  for (const name of [`${SECRET}_tool`, 'toString', 'constructor', '__proto__', 'hasOwnProperty', '']) {
    await refused(name, { a: `${SECRET}value` }, { code: 'unknown_tool' });
  }
  await refused(`${SECRET}_noargs`, undefined, { code: 'unknown_tool' }, { omit: true });
});

add('new', 'hostile-names', 'hostile property names (a URL with a token, constructor) at the top level or inside params are never echoed: additionalProperties without a path, params by its declared name only', async () => {
  paused(true);
  try {
    await refused('click', { marker: 1, [HOSTILE]: `${SECRET}value` }, { keyword: 'additionalProperties' });
    await refused('click', { marker: 1, constructor: 1 }, { keyword: 'additionalProperties' });
    await refused('task_plan', { task: 'x', return_focus: 'current', [HOSTILE]: 1 }, { keyword: 'additionalProperties' });
    // CATALOG1: site_flow's nested values (in routines' place): a hostile object inside `stale` is refused by its declared name.
    await refused('site_flow', { action: 'mark', url: 'https://a.test/', stale: [{ [HOSTILE]: 5 }] }, { keyword: 'type', path: 'stale' });
    await refused('site_flow', { action: 'mark', url: 'https://a.test/', stale: ['ok', { [HOSTILE]: { [SECRET]: SECRET } }] }, { keyword: 'type', path: 'stale' });
    await refused('site_flow', { action: 'catalog', url: 'https://a.test/', [HOSTILE]: SECRET }, { keyword: 'additionalProperties' });
  } finally { paused(false); }
});

add('new', 'return-focus-required', 'task_plan without return_focus (done absent or false) is refused and changes nothing: an open plan stays the same, no new plan starts; done:true without it then releases the old plan', async () => {
  await idx.taskPlanTool({ done: true });
  assert.equal(idx.__handoverRefusalForTests(), null);
  const a = await admitted('task_plan', { task: 'S7 plan A', return_focus: 'current' });
  assert.notEqual(a.isError, true, text(a));
  assert.equal(idx.__handoverRefusalForTests(), 'plan');
  await refused('task_plan', { task: 'S7 plan B' }, { keyword: 'required', path: 'return_focus' });
  await refused('task_plan', { task: 'S7 plan B', done: false }, { keyword: 'required', path: 'return_focus' });
  await refused('task_plan', { task: 'S7 plan B', steps: ['one'], estimate_minutes: 1 }, { keyword: 'required', path: 'return_focus' });
  assert.equal(idx.__handoverRefusalForTests(), 'plan');
  const done = await admitted('task_plan', { done: true });
  assert.match(text(done), /任务「S7 plan A」结束/, 'the open plan was not the one the refused call named');
  assert.equal(idx.__handoverRefusalForTests(), null);
  await refused('task_plan', { task: 'S7 plan C' }, { keyword: 'required', path: 'return_focus' });
  assert.equal(idx.__handoverRefusalForTests(), null, 'a refused plan started nothing');
});

add('new', 'done-not-boolean', 'done must be the boolean true to be the release: done:"true" or 1 is checked as an ordinary call and refused (type · done)', async () => {
  await refused('task_plan', { done: 'true' }, { keyword: 'type', path: 'done' });
  await refused('task_plan', { done: 1, task: 'x', return_focus: 'current' }, { keyword: 'type', path: 'done' });
});

// CATALOG1 (docs/catalog1-design.md §3.1): site_flow's rules over its published schema, in the place of routines'.
add('new', 'site-flow-actions', 'site_flow: apply needs nonce, choices and url or tab; status/stop nonce; capture tab and entry; verify url and entry; mark url and stale; catalog url — each missing field refused by its declared name, nothing dispatched', async () => {
  paused(true);
  try {
    for (const [args, keyword, p] of [
      [{ action: 'apply', url: 'https://a.test/', choices: { a: 'b' } }, 'required', 'nonce'],
      [{ action: 'apply', nonce: 'n', url: 'https://a.test/' }, 'required', 'choices'],
      [{ action: 'apply', nonce: 'n', choices: { a: 'b' } }, 'anyOf', 'url|tab'],
      [{ action: 'status' }, 'required', 'nonce'], [{ action: 'stop' }, 'required', 'nonce'],
      [{ action: 'capture', entry: {} }, 'required', 'tab'], [{ action: 'capture', tab: 5 }, 'required', 'entry'],
      [{ action: 'verify', entry: {} }, 'required', 'url'], [{ action: 'verify', url: 'https://a.test/' }, 'required', 'entry'],
      [{ action: 'mark', url: 'https://a.test/' }, 'required', 'stale'], [{ action: 'mark', stale: ['a'] }, 'required', 'url'],
      [{ action: 'catalog' }, 'required', 'url'],
    ]) await refused('site_flow', args, { keyword, path: p });
  } finally { paused(false); }
});

/* ------------------------------------------------------------ new (r2): keys the SDK's parsing would drop */

add('new', 'proto-raw', 'r2: an own __proto__ key in raw tools/call arguments (JSON-parsed, as a transport line is), which the SDK drops before the handler, is refused on the raw message, at the top level and inside params: additionalProperties, not_sent, no echo, one finite row, nothing dispatched; the settings mutation never runs; constructor/prototype stay refused by the schema', async () => {
  // CATALOG1: the mutation that must never run is a site_flow catalog write (mark) instead of routines' settings.
  const catalogs = path.join(path.dirname(S.settingsPath()), 'catalogs');
  const written = async () => (await readdir(catalogs).catch(() => [])).filter(n => n.endsWith('.json')).length;
  const before = await written();
  await refused('site_flow', null, { keyword: 'additionalProperties' }, { raw: '{"action":"mark","url":"https://s7.test/","stale":["x"],"__proto__":{}}' });
  assert.equal(await written(), before, 'the catalog mutation ran');
  await refused('site_flow', null, { keyword: 'additionalProperties' }, { raw: `{"action":"mark","url":"https://s7.test/","stale":["x"],"__proto__":{"${SECRET}":"${SECRET}"}}` });
  assert.equal(await written(), before, 'the catalog mutation ran');
  await refused('site_flow', null, { keyword: 'additionalProperties', path: 'entry' }, { raw: `{"action":"capture","tab":5,"entry":{"surface":"s","__proto__":"${SECRET}"}}` });
  await refused('site_flow', null, { keyword: 'additionalProperties', path: 'choices' }, { raw: `{"action":"apply","url":"https://s7.test/","nonce":"s7-proto-2","choices":{"__proto__":{"${SECRET}":1}}}` });
  await refused('click', null, { keyword: 'additionalProperties' }, { raw: `{"marker":1,"__proto__":{"marker":2,"${SECRET}":1}}` });
  await refused('task_plan', null, { keyword: 'additionalProperties' }, { raw: '{"task":"x","return_focus":"current","__proto__":{"done":true}}' });
  // The ruling covers every call: a done:true with such a key is refused too (the release exemption covers values and ordinary keys).
  await refused('task_plan', null, { keyword: 'additionalProperties' }, { raw: '{"done":true,"__proto__":{}}' });
  // An unknown tool is left to the handler: unknown_tool, as without the key.
  await refused(`${SECRET}_tool`, null, { code: 'unknown_tool' }, { raw: '{"__proto__":{}}' });
  // constructor and prototype survive the SDK's parsing (sdk-key-handling): the schema refuses them at the handler, as before.
  await refused('site_flow', null, { keyword: 'additionalProperties' }, { raw: '{"action":"catalog","url":"https://s7.test/","constructor":1}' });
  await refused('site_flow', null, { keyword: 'additionalProperties' }, { raw: '{"action":"catalog","url":"https://s7.test/","prototype":{}}' });
  // A raw call without such a key goes on through the SDK to its tool, as before.
  await admitted('site_flow', null, { raw: '{"action":"catalog","url":"https://s7.test/"}' });
  assert.equal(await written(), before);
});

add('new', 'proto-stdio', 'r2: the same over the production transport (StdioServerTransport on in-process streams, raw lines, a separate process): settings with an own __proto__ is refused and changes nothing, params with one is refused, zero preempts and bridge calls during them, one finite row each', async () => {
  const { spawn } = await import('node:child_process');
  const url = rel => JSON.stringify(new URL(rel, import.meta.url).href);
  const stdio = JSON.stringify(import.meta.resolve('@modelcontextprotocol/sdk/server/stdio.js'));
  // r3: the proof hook — the child ends by SIGTERM, cannot start, or exits 3 without its summary.
  const fault = ['signal', 'spawn', 'exit'].includes(process.env.SCHEMA7_CHILD_FAULT) ? process.env.SCHEMA7_CHILD_FAULT : null;
  const source = `${fault === 'signal' ? "process.kill(process.pid, 'SIGTERM'); await new Promise(r => setTimeout(r, 5000));" : ''}
    ${fault === 'exit' ? 'process.exit(3);' : ''}
    import ${url('./isolate-settings.mjs')};
    import { PassThrough } from 'node:stream';
    import { readFileSync } from 'node:fs';
    const idx = await import(${url('../src/index.js')});
    const { BridgeError } = await import(${url('../src/bridge.js')});
    const { StdioServerTransport } = await import(${stdio});
    const calls = [], fake = {};
    for (const k of idx.__bridgeKeysForTests()) fake[k] = k === 'keepAwake' ? () => () => {} : k === 'disposePagePromptObserver' ? async () => {}
      : async () => { calls.push(k); throw new BridgeError('chrome_not_running', 'fake'); };
    idx.__setBridgeForTests(fake); idx.__recordForTests(true); idx.__notifyForTests({ send: () => {}, everyMs: 60000 });
    const pe = idx.__pageEventsForTests().events, preempt = pe.preempt; let preempts = 0;
    pe.preempt = (...a) => { preempts++; return preempt.apply(pe, a); };
    const input = new PassThrough(), output = new PassThrough();
    await idx.__connectForTests(new StdioServerTransport(input, output));
    let buffer = ''; const waiting = new Map();
    output.on('data', d => { buffer += d; let n; while ((n = buffer.indexOf('\\n')) >= 0) { const m = JSON.parse(buffer.slice(0, n)); buffer = buffer.slice(n + 1); waiting.get(m.id)?.(m); } });
    const ask = (id, line) => new Promise(resolve => { waiting.set(id, resolve); input.write(line + '\\n'); });
    await ask(1, JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'schema7-stdio', version: '1' } } }));
    input.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\\n');
    const tool = (id, name, args) => ask(id, '{"jsonrpc":"2.0","id":' + id + ',"method":"tools/call","params":{"name":"' + name + '","arguments":' + args + '}}');
    const listed = async id => (await tool(id, 'site_flow', '{"action":"catalog","url":"https://s7.test/"}')).result?.structuredContent?.result?.status;
    const before = await listed(2);
    const p0 = preempts, b0 = calls.length;
    const settings = await tool(3, 'site_flow', '{"action":"mark","url":"https://s7.test/","stale":["x"],"__proto__":{"${SECRET}":"${SECRET}"}}');
    const params = await tool(4, 'site_flow', '{"action":"capture","tab":5,"entry":{"surface":"s","__proto__":"${SECRET}"}}');
    const during = { preempts: preempts - p0, bridge: calls.length - b0 };
    const after = await listed(5);
    const rows = readFileSync(process.env.CHROME_BRIDGE_ACTIVITY, 'utf8').split('\\n').filter(Boolean).map(l => JSON.parse(l)).filter(r => r.stage === 'admission');
    process.stdout.write('S7STDIO ' + JSON.stringify({ before, after, settings: settings.result ?? settings.error, params: params.result ?? params.error, during, rows }) + '\\n');
    process.exit(0);`;
  const program = fault === 'spawn' ? path.join(tmp, 'no-such-node') : process.execPath;
  const child = spawn(program, ['--input-type=module', '-e', source], { env: process.env, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '', err = '', exit;
  child.stdout.on('data', d => { out += d; }); child.stderr.on('data', d => { err += d; });
  try {
    exit = await within(new Promise(resolve => {
      child.once('error', e => resolve({ code: null, signal: null, error: typeof e?.code === 'string' ? e.code : 'error' }));
      child.once('exit', (code, signal) => resolve({ code, signal }));
    }), 60_000, 'stdio child');
  } finally { if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL'); }
  // r3: the child's own failure is classified first; only a child that exited 0 with its summary gets a verdict.
  if (exit.error) throw new InfraFailure('SPAWN', `stdio child could not start (${exit.error})`);
  if (exit.signal) throw new InfraFailure('SIGNAL', `stdio child ended by ${exit.signal}`);
  const line = out.split('\n').find(l => l.startsWith('S7STDIO '));
  if (exit.code !== 0 || !line) throw new InfraFailure('INFRA', `stdio child exit ${exit.code}${line ? '' : ', no summary'}: ${err.slice(-300)}`);
  const r = JSON.parse(line.slice(8));
  assert.equal(r.before, 'none');   // CATALOG1: site_flow's catalog read in the place of routines' list
  assert.equal(r.after, r.before, 'the catalog mutation ran over stdio');
  const facts = path => ({ code: 'invalid_arguments', stage: 'admission', inputDelivery: 'not_sent', keyword: 'additionalProperties', ...(path ? { path } : {}) });
  assert.equal(r.settings?.isError, true, JSON.stringify(r.settings).slice(0, 300));
  assert.deepEqual(r.settings.structuredContent?.error, facts());
  assert.equal(r.params?.isError, true, JSON.stringify(r.params).slice(0, 300));
  assert.deepEqual(r.params.structuredContent?.error, facts('entry'));
  assert.deepEqual(r.during, { preempts: 0, bridge: 0 });
  assert.deepEqual(r.rows.map(x => [x.tool, x.ok, x.code, x.inputDelivery]), [['site_flow', false, 'invalid_arguments', 'not_sent'], ['site_flow', false, 'invalid_arguments', 'not_sent']]);
  assert.ok(!line.includes(SECRET), 'a submitted value was echoed over stdio');
  evidence.push(`proto-stdio: catalog ${r.before} before and after; two refusals; 0 preempts and 0 bridge calls during them`);
});

/* ------------------------------------------------------------ kept: valid calls, release semantics, routine nonces, schemas */

const VALID = [
  ['page_event_ack', { event_id: 'e1', task_generation: 'g1', delivery_token: 'a'.repeat(43) }],
  // CATALOG1: site_flow's actions (in routines' place), minimal and with every optional field.
  ['site_flow', { action: 'catalog', url: 'https://a.test/' }], ['site_flow', { action: 'catalog', url: 'https://a.test/', entry: { id: 'x' } }],
  ['site_flow', { action: 'status', nonce: 'n0' }], ['site_flow', { action: 'stop', nonce: 'n0' }],
  ['site_flow', { action: 'mark', url: 'https://a.test/', stale: ['x'] }], ['site_flow', { action: 'capture', tab: 5, entry: { surface: 's' } }],
  ['site_flow', { action: 'verify', url: 'https://a.test/', entry: { id: 'x', value: 'y' } }],
  ['site_flow', { action: 'apply', url: 'https://a.test/', nonce: 's7-valid-apply', choices: { a: 'b' }, results: 'rows', pages: 10 }],
  ['site_flow', { action: 'apply', tab: 5, nonce: 's7-valid-apply-tab', choices: { a: 'b' }, results: 'count', pages: 1, commit: 'c' }],
  ['list_tabs', null], ['list_tabs', { mine: true }],
  ['open_tab', { url: 'https://example.test/', why: 'user_asked', profile: 'Default' }], ['open_tab', { url: 'https://example.test/' }],   // TIER1: why optional
  ['close_tab', { tab: 99 }],
  ['read_page', null], ['read_page', { tab: 5, budget: 300, refresh: true, sections: ['S1'], query: 'q', full: false }],
  ['click', { marker: 3 }], ['click', { marker: 3, scroll_into_view: false, tab: 5, task: 't', note: 'n', step: '1/2' }],
  ['type_text', { text: 'hello', input_mode: 'keys', submit: false, replace: false, marker: 2, tab: 5, task: 't' }],
  ['screenshot', null], ['screenshot', { image: true, ocr: false, tab: 5 }],
  ['click_at', { text_id: 't3' }], ['click_at', { x: 1.5, y: 2, tab: 5 }],
  ['press_key', { key: 'escape' }], ['press_key', { key: 'tab', times: 3, tab: 5 }],
  ['hover', { marker: 4, tab: 5 }],
  ['wake_screen', null],
  ['wait_for_user', { reason: 'log in', minutes: 0.1, tab: 5 }], ['wait_for_user', { resume: 'tok' }],
  ['answer_dialog', { button: 'OK', text: 'x', tab: 5 }],
  ['task_plan', { task: 'S7 job', return_focus: 'current', steps: ['a'], conversation_id: 'c', estimate_minutes: 1 }],
  ['task_plan', { task: 'S7 job', return_focus: 'origin' }], ['task_plan', { done: true }], ['task_plan', { done: true, return_focus: 'current' }],
  ['select_option', { marker: 2, option: 'A', tab: 5 }],
  ['upload_file', { marker: 2, path: '/tmp/schema7-none.txt', tab: 5, task: 't' }],
  ['scroll', { direction: 'down' }], ['scroll', { direction: 'up', amount: 0.5, tab: 5 }],
];   // TIER1: site_route (ROUTE9's two valid calls) is no longer served
add('kept', 'valid-all-19', 'valid calls of all 19 tools (minimal, with every optional field, and with no arguments at all where none is required) pass admission and reach their tool; ROUTE9: and site_route, on its own branch', async () => {
  paused(true);   // each reaches its tool and stops at the pause (or answers, for the pause-free ones): nothing else runs
  try {
    for (const [name, args] of VALID) await admitted(name, args ?? undefined, { omit: args === null });
    assert.deepEqual([...new Set(VALID.map(x => x[0]))].sort(), [...NAMES].sort(), 'every tool has a valid case');
    evidence.push(`valid-all-19: ${VALID.length} valid calls over ${NAMES.length} tools reached their tool`);
  } finally { paused(false); await idx.taskPlanTool({ done: true }); }
});

add('kept', 'done-true-releases', 'done:true releases with or without return_focus and with malformed other fields (bogus/5/object return_focus, task:37, steps:"malformed"): no value or ordinary key blocks the release (a key the SDK would drop does: proto-raw)', async () => {
  const none = await admitted('task_plan', { done: true });
  assert.notEqual(none.isError, true); assert.match(text(none), /没有进行中的任务计划/);
  for (const value of ['bogus', 5, { mode: 'current' }]) {
    const open = await admitted('task_plan', { task: 'S7 release', return_focus: 'origin' });
    assert.notEqual(open.isError, true, text(open));
    const r = await admitted('task_plan', { done: true, return_focus: value, task: 37, steps: 'malformed' });
    assert.notEqual(r.isError, true, text(r));
    assert.match(text(r), /任务「S7 release」结束/); assert.match(text(r), /已忽略 return_focus/);
    assert.equal(idx.__handoverRefusalForTests(), null);
  }
});

// CATALOG1: the nonce rules moved to site_flow apply with the tool (routines' MCP entry is gone; the GUI keeps its own).
add('kept', 'flow-nonces', 'site_flow apply: the same nonce with the same request returns the same run, with other choices nonce_conflict; a new nonce starts a distinct run (no cross-nonce dedupe); status returns the run by its nonce', async () => {
  const { harness, seed } = await import('./site-flow-harness.mjs');
  const h = harness();
  await seed(h.catalogs);
  idx.__siteFlowForTests({ ...h.adapter, now: h.clock.now, wait: async ms => { h.clock.advance(ms); await sleep(5); } });
  const START = 'https://rentals.test/property-for-rent';
  const apply = async (nonce, choices = { property_type: 'landed' }) => {
    const r = await call('site_flow', { action: 'apply', url: START, nonce, choices });
    return { r, result: r.structuredContent?.result ?? null, code: r.structuredContent?.error?.code ?? null };
  };
  try {
    const first = await apply('s7-nonce-1');
    assert.equal(first.result?.status, 'completed', text(first.r));
    const opens = h.log.filter(x => x[0] === 'open').length;
    const again = await apply('s7-nonce-1');
    assert.deepEqual(again.result, first.result, 'the same nonce and request: the same run');
    assert.equal(h.log.filter(x => x[0] === 'open').length, opens, 'the same nonce opened nothing again');
    const conflict = await apply('s7-nonce-1', { property_type: 'condo' });
    assert.equal(conflict.code, 'nonce_conflict', text(conflict.r));
    const other = await apply('s7-nonce-2');
    assert.equal(other.result?.status, 'completed', text(other.r));
    assert.ok(h.log.filter(x => x[0] === 'open').length > opens, 'a new nonce: a distinct run');
    assert.deepEqual((await call('site_flow', { action: 'status', nonce: 's7-nonce-1' })).structuredContent?.result, first.result);
  } finally { idx.__siteFlowForTests(null); }
});

add('kept', 'published-unchanged', 'tools/list serves the 19 tools exactly as defined; their input schemas byte-identical to fd936bc once description prose is removed (TEXT7 changed only description and annotation bytes; the whole set pinned); no conditional combinator published', async () => {
  const listed = await client.listTools();
  assert.deepEqual(JSON.parse(JSON.stringify(listed.tools)), JSON.parse(JSON.stringify(TOOLS)));
  const schemas = list => createHash('sha256').update(JSON.stringify(list.map(t => [t.name, stripProse(t.inputSchema)]))).digest('hex');
  assert.equal(schemas(TOOLS.slice(0, 19).filter(t => t.name !== 'site_flow' && t.name !== 'open_tab')), KEPT17_INPUT_SCHEMAS_SHA256,
    'an input schema of the 17 kept tools changed (beyond its description prose)');
  assert.equal(schemas(TOOLS.slice(0, 19)), INPUT_SCHEMAS_SHA256_TIER1);
  assert.notEqual(INPUT_SCHEMAS_SHA256_TIER1, INPUT_SCHEMAS_SHA256_CATALOG1);
  assert.notEqual(INPUT_SCHEMAS_SHA256_CATALOG1, INPUT_SCHEMAS_SHA256_FD936BC);
  assert.deepEqual(TOOLS.slice(19).map(t => t.name), []);   // TIER1: site_route (ROUTE9's 20th) no longer served
  assert.deepEqual(TOOLS.find(t => t.name === 'open_tab').inputSchema.required, ['url']);
  assert.equal(createHash('sha256').update(JSON.stringify(TOOLS)).digest('hex'), TOOLS_SHA256_TIER1);
  assert.notEqual(TOOLS_SHA256_TIER1, TOOLS_SHA256_CATALOG1);
  assert.notEqual(TOOLS_SHA256_CATALOG1, TOOLS_SHA256_WORDING1);
  assert.notEqual(TOOLS_SHA256_WORDING1, TOOLS_SHA256_INTEG79);
  assert.notEqual(TOOLS_SHA256_TEXT7, TOOLS_SHA256_FD936BC);
  for (const t of TOOLS) for (const k of ['anyOf', 'allOf', 'oneOf', 'if', 'then', 'else', 'not']) assert.equal(k in t.inputSchema, false, `${t.name}.${k}`);
  evidence.push(`published-unchanged: ${TOOLS.length} tools, ${JSON.stringify(TOOLS).length} characters`);
});

add('kept', 'sdk-key-handling', 'the installed SDK, pinned: a transport line keeps own __proto__ keys in arguments; the tools/call parse drops a top-level own __proto__, keeps constructor and prototype, and passes deeper values through as they are (an own __proto__ in params survives)', async () => {
  const { deserializeMessage } = await import('@modelcontextprotocol/sdk/shared/stdio.js');
  const { CallToolRequestSchema } = await import('@modelcontextprotocol/sdk/types.js');
  const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
  const m = deserializeMessage('{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"routines","arguments":{"action":"settings","enabled":false,"__proto__":{},"constructor":1,"prototype":2,"params":{"__proto__":"v"}}}}');
  assert.ok(own(m.params.arguments, '__proto__'), 'the line parse keeps the top-level key');
  assert.ok(own(m.params.arguments.params, '__proto__'), 'the line parse keeps the nested key');
  const parsed = CallToolRequestSchema.parse(m);
  assert.deepEqual(Object.keys(parsed.params.arguments), ['action', 'enabled', 'constructor', 'prototype', 'params']);
  assert.equal(own(parsed.params.arguments, '__proto__'), false, 'the tools/call parse drops the top-level key');
  assert.equal(Object.getPrototypeOf(parsed.params.arguments), Object.prototype);
  assert.ok(own(parsed.params.arguments.params, '__proto__'), 'the nested key passes through');
});

/* ------------------------------------------------------------ guard: src/validate.js limits */

add('guard', 'compile-all', 'the 19 published schemas (with the two rules) compile once; an unknown keyword, a rule naming an undeclared property or a duplicate tool stops construction', async () => {
  const a = V.createToolAdmission(TOOLS);
  assert.deepEqual(a.names, NAMES);
  const broken = structuredClone(TOOLS); broken[5].inputSchema.properties.tab.minimun = 1;
  assert.throws(() => V.createToolAdmission(broken), /unknown keyword|strict mode/, 'a misspelled keyword must not compile');
  const rules = { ...V.ADMISSION_RULES, scroll: { require: { required: ['S7_undeclared'] } } };
  assert.throws(() => V.createToolAdmission(TOOLS, { rules }), /undeclared property/);
  assert.throws(() => V.createToolAdmission([...TOOLS, TOOLS[0]]), /listed twice/);
});

/** Arguments behind a proxy that records every write the validator could make. */
function watched(args) {
  const writes = [];
  const wrap = v => v && typeof v === 'object' ? new Proxy(v, {
    get: (o, k) => wrap(o[k]),
    set: (o, k) => { writes.push(String(k)); return true; },
    defineProperty: (o, k) => { writes.push(String(k)); return true; },
    deleteProperty: (o, k) => { writes.push(String(k)); return true; },
  }) : v;
  return { proxy: wrap(args), writes };
}
add('guard', 'no-mutation', 'the validator only reads: no default inserted, no coercion, no property removed, for every valid and invalid case', async () => {
  const a = V.createToolAdmission(TOOLS);
  for (const [name, args] of [...VALID, ...INVALID.map(x => [x[0], x[1]])]) {
    if (args === null) continue;
    const copy = structuredClone(args), w = watched(structuredClone(args));
    a.check(name, w.proxy);
    assert.deepEqual(w.writes, [], `${name}: wrote ${w.writes}`);
    assert.deepEqual(args, copy);
  }
  const click = { marker: 1 }; assert.equal(a.check('click', click), null); assert.deepEqual(click, { marker: 1 }, 'no default');
  for (const [name, args] of [['read_page', { tab: '5' }], ['click', { marker: '3' }], ['type_text', { text: 'x', submit: 'true' }],
    ['press_key', { key: 'enter', times: '2' }], ['scroll', { direction: 'down', amount: '1' }]]) {
    const before = structuredClone(args);
    assert.equal(a.check(name, args)?.keyword, 'type', `${name}: coerced`); assert.deepEqual(args, before);
  }
  const extra = { marker: 1, extra: 1 }; assert.equal(a.check('click', extra)?.keyword, 'additionalProperties'); assert.deepEqual(extra, { marker: 1, extra: 1 });
});

add('guard', 'vocabulary', 'every refusal is finite: code, keyword from KEYWORDS, path a declared name (or declared alternatives); an undeclared name, an unknown keyword or a missing error never leaks', async () => {
  const a = V.createToolAdmission(TOOLS);
  for (const [name, args] of INVALID) {
    const f = a.check(name, args);
    assert.equal(f.code, 'invalid_arguments'); assert.ok(V.KEYWORDS.includes(f.keyword), f.keyword);
    if (f.path) for (const p of f.path.split('|')) assert.ok(DECLARED[name].has(p), `${name}: ${p}`);
    assert.ok(V.refusalText(f).length <= 600);
  }
  const declared = new Set(['tab']);
  assert.deepEqual(V.failingFact([{ keyword: 'type', instancePath: `/${SECRET}`, params: {} }], declared), { keyword: 'type' });
  assert.deepEqual(V.failingFact([{ keyword: 'required', instancePath: '', params: { missingProperty: SECRET } }], declared), { keyword: 'required' });
  assert.deepEqual(V.failingFact([{ keyword: 'format', instancePath: '/tab', params: {} }], declared), { keyword: 'schema', path: 'tab' });
  assert.deepEqual(V.failingFact([{ keyword: 'additionalProperties', instancePath: '', params: { additionalProperty: SECRET } }], declared), { keyword: 'additionalProperties' });
  assert.deepEqual(V.failingFact([], declared), { keyword: 'schema' });
  assert.deepEqual(V.failingFact(null, declared), { keyword: 'schema' });
  assert.deepEqual(a.check(`${SECRET}`, {}), { code: 'unknown_tool' });
  const r = V.refusalResult({ code: 'unknown_tool' });
  assert.ok(!JSON.stringify(r).includes(SECRET)); assert.deepEqual(r.structuredContent.error, { code: 'unknown_tool', stage: 'admission', inputDelivery: 'not_sent' });
});

add('guard', 'proto-parsed', 'r2: DROPPED_KEYS is exactly __proto__; below the top level such a key survives the SDK parse and check() refuses it itself (entry / choices, arrays); dropped() leaves unknown tools, constructor/prototype and prototype-setting literals to the handler and the schema', async () => {
  const a = V.createToolAdmission(TOOLS);
  assert.deepEqual([...V.DROPPED_KEYS], ['__proto__']);
  const refusal = (tool, path) => ({ code: 'invalid_arguments', tool, keyword: 'additionalProperties', ...(path ? { path } : {}) });
  // CATALOG1: site_flow's nested object (entry) in the place of routines' params.
  assert.deepEqual(a.check('site_flow', JSON.parse('{"action":"capture","tab":5,"entry":{"q":"a","__proto__":"x"}}')), refusal('site_flow', 'entry'));
  assert.deepEqual(a.check('click', JSON.parse('{"marker":1,"__proto__":{}}')), refusal('click'));
  assert.deepEqual(a.check('read_page', { sections: [JSON.parse('{"__proto__":1}')] }), refusal('read_page', 'sections'));
  assert.deepEqual(a.dropped('click', JSON.parse('{"marker":1,"__proto__":{}}')), refusal('click'));
  assert.deepEqual(a.dropped('site_flow', JSON.parse('{"action":"apply","choices":{"__proto__":"x"}}')), refusal('site_flow', 'choices'));
  assert.deepEqual(a.dropped('click', JSON.parse(`{"marker":1,"${SECRET}":{"__proto__":1}}`)), refusal('click'), 'an undeclared parent is not named');
  assert.equal(a.dropped(`${SECRET}_tool`, JSON.parse('{"__proto__":{}}')), null, 'unknown tools: the handler says unknown_tool');
  assert.equal(a.dropped('click', { marker: 1, constructor: 1, prototype: 2 }), null);
  assert.equal(a.check('click', { marker: 1, constructor: 1 })?.keyword, 'additionalProperties');
  assert.equal(a.dropped('click', { marker: 1 }), null);
  assert.equal(a.dropped('click', { marker: 1, __proto__: { x: 1 } }), null, 'a literal __proto__ sets the prototype: no own key');
  assert.deepEqual(V.droppedKeyFact(JSON.parse('{"params":{"a":[{"__proto__":1}]}}'), new Set(['params'])), { keyword: 'additionalProperties', path: 'params' });
  assert.equal(V.droppedKeyFact(null, new Set()), null);
});

/* ------------------------------------------------------------ run */

let passed = 0, failed = 0, timedOut = 0, infra = 0;
every: for (const kind of ['new', 'guard', 'kept']) {
  for (const c of cases.filter(x => x.kind === kind && (!ONLY || ONLY.includes(x.name)))) {
    // Each case under its own watchdog too (a refusal answers in well under 1 ms, so the per-call one may never fire).
    try { await within(c.fn(), 240_000, c.name); passed++; console.log(`  ok    [${kind}] ${c.name}: ${c.label}`); }
    catch (e) {
      if (e instanceof WatchdogTimeout) {
        timedOut++; console.log(`TIMEOUT  [${kind}] ${c.name}: ${c.label}\n  ${e.message}; no verdict, no further case run`);
        break every;
      }
      if (e instanceof InfraFailure) {
        infra++; console.log(`${e.kind}  [${kind}] ${c.name}: ${c.label}\n  ${e.message}; no verdict, no further case run`);
        break every;
      }
      failed++; console.log(`FAIL  [${kind}] ${c.name}: ${c.label}\n${e.stack}`);
    }
  }
}
assert.ok(passed + failed + timedOut + infra > 0, `no case named ${ONLY}`);
paused(false);
await idx.taskPlanTool({ done: true }).catch(() => {});
idx.__resetPanelTaskForTests();
for (const line of evidence) console.log(`  evidence  ${line}`);
console.log(`\nschema7 tests: ${passed} passed, ${failed} failed${timedOut ? `, ${timedOut} watchdog timeout (exit 124)` : ''}${infra ? `, ${infra} infrastructure failure (exit 125)` : ''}.`);
await client.close().catch(() => {});
await rm(tmp, { recursive: true, force: true }).catch(() => {});
process.exit(timedOut ? 124 : infra ? 125 : failed ? 1 : 0);
