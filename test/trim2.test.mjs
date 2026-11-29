/* TRIM2 (contracts-batch6.md): shorter server instructions and tool descriptions, same rules, same schemas.
 * [new]  budgets: instructions ≤ 3,400 characters for every peer combination; 19 tools ≤ 13,500 characters (fail at 5a30ace);
 *        ROUTE9 (contracts-batch9.md amendment B5): 20 tools (site_route added last) ≤ 13,900 characters, the 19 unchanged.
 * [kept] the schemas are byte-identical to 5a30ace once description prose is removed; each rule the contract names
 *        (visible-page precedence, no challenge bypass, one input call at a time, explicit continuation after a hand-off,
 *        return_focus, nonce recovery, delivery-only click_at, no submit before confirmation) and the delivery / no-replay /
 *        ownership facts are checked by meaning on every surface that carries them, in every peer combination. They pass on
 *        the 5a30ace wording and on the new wording; removing a rule's sentence fails its group (runs/TRIM2/rerun.sh).
 * WORDING1 (batch 15, docs/wording1-report.md): four [new] groups — an asked-for confirm/submit/purchase/payment is the
 *        agent's click (not wait_for_user), wait_for_user's user-only list without "pay", task_plan's 2-minute / 30-minute
 *        give-back, and computer use for a blocking non-Chrome window; fault injection: verification/wording1/faults.mjs.
 * A failed group prints `FAIL  [tag] name`, the rest still run, and the exit code is 1. */
import './isolate-settings.mjs';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { detectPeers, routingInstructions, CLAUDE_IN_CHROME_ID, CHATGPT_EXTENSION_ID, INPUT_TOOL_NAMES, READ_ONLY_TOOL_NAMES } from '../src/peers.js';

const idx = await import('../src/index.js');

let passed = 0, failed = 0;
const run = (tag, name, fn) => {
  try { fn(); passed++; console.log(`  ok    [${tag}] ${name}`); }
  catch (e) { failed++; console.log(`  FAIL  [${tag}] ${name}\n        ${String(e.message).split('\n').slice(0, 6).join('\n        ')}`); }
};
console.log('TRIM2: instruction and tool-description budgets, schemas unchanged, rules kept');

// CATALOG1 (docs/catalog1-design.md §8.1): instructions 3,400 → 3,600 (the site_flow sentence and the twelfth input tool:
// longest 3,397 → 3,518); the tool budgets are unchanged (site_flow takes routines' place).
const INSTRUCTION_BUDGET = 3600, TOOL_BUDGET = 14000;   // integration 7+9: 20 tools (TEXT7's annotations + site_route); 13,500 for the 19 (TIER1: 19 again)
/** sha256 of JSON.stringify(TOOLS) with every string-valued `description` removed (runs/TRIM2/measure.mjs). At 5a30ace the
 * 19 were 940d1ab1…e979 and with site_route (ROUTE9) 684d6ddc…c2fc; CATALOG1 replaced `routines` (2nd) by `site_flow`. The 18
 * other tools stay byte-identical to 5a30ace's (SCHEMA_SHA256_KEPT18: the 5a30ace set without routines, measured at 1644fea). */
/* TIER1: open_tab's why is optional (required ['url']) and site_route is no longer served. Was KEPT18 930015bc…f5e1 (the 20
 * without site_flow), the 19 451b2173…adbe and the 20 512d88e1…67ee. The 17 others (no site_flow, open_tab or site_route) are
 * byte-identical to bc8d047's (SCHEMA_SHA256_KEPT17, measured on both). */
const SCHEMA_SHA256_KEPT17 = 'eb8daa30a1ed928a1763255d287290e25fc7ae730263e5d69dd68ee7e98c3263';
const SCHEMA_SHA256_TIER1_19 = 'ecf267648150c65ff68b19bff2f4feca21f34f8c10c1af3b111a41a420edd683';
const TOOL_NAMES_CATALOG1 = ['page_event_ack', 'site_flow', 'list_tabs', 'open_tab', 'close_tab', 'read_page', 'click', 'type_text', 'screenshot',
  'click_at', 'press_key', 'hover', 'wake_screen', 'wait_for_user', 'answer_dialog', 'task_plan', 'select_option', 'upload_file', 'scroll'];

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'trim2-'));
const put = (h, rel, content) => { const p = path.join(h, rel); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, content); };
const noPeers = { home: path.join(tmp, 'empty-home'), execPath: '/nonexistent/node' };

// Every peer combination: each client subset (in detectPeers' config order) for both MCP lists × the four booleans.
const CLIENTS = ['Claude Code', 'Claude Desktop', 'Cursor', 'VS Code', 'Codex'];
const subsets = Array.from({ length: 1 << CLIENTS.length }, (_, n) => CLIENTS.filter((_, i) => (n >> i) & 1));
const BOOLS = ['playwrightExtension', 'playwrightLib', 'claudeInChrome', 'codexExtension'];
const peersOf = (pw, dt, b) => Object.fromEntries([['playwrightMcp', pw], ['devtoolsMcp', dt], ...BOOLS.map((k, i) => [k, !!((b >> i) & 1)])]);
// The rule checks walk the 64 fixtures of test/peers.test.mjs (each field absent or present) and the same 64 with all five clients.
const FIXTURES = [[['Claude Code', 'Codex'], ['Cursor']], [CLIENTS, CLIENTS]].flatMap(([pw, dt]) =>
  Array.from({ length: 64 }, (_, n) => peersOf(n & 1 ? pw : [], n & 2 ? dt : [], n >> 2)));
const appended = (() => {
  const routing = routingInstructions(detectPeers(noPeers)), full = idx.serverInstructions(noPeers);
  assert.ok(full.startsWith(routing + '\n'), 'serverInstructions() is the routing text plus the appended paragraph');
  return full.slice(routing.length);
})();
const instructionsFor = (p) => routingInstructions(p) + appended;

/** Home with everything detectPeers can find, each MCP server in all five clients: the longest real instructions. */
function fullHome() {
  const h = path.join(tmp, 'full-home');
  const pw = { command: 'npx', args: ['@playwright/mcp@latest', '--extension'] }, dt = { command: 'npx', args: ['chrome-devtools-mcp@latest'] };
  put(h, '.claude.json', JSON.stringify({ mcpServers: { pw, dt } }));
  put(h, 'Library/Application Support/Claude/claude_desktop_config.json', JSON.stringify({ mcpServers: { pw, dt } }));
  put(h, '.cursor/mcp.json', JSON.stringify({ mcpServers: { pw, dt } }));
  put(h, 'Library/Application Support/Code/User/mcp.json', JSON.stringify({ servers: { pw, dt } }));
  put(h, '.codex/config.toml', '[mcp_servers.playwright]\ncommand = "npx"\nargs = ["@playwright/mcp"]\n\n[mcp_servers.devtools]\ncommand = "npx"\nargs = ["chrome-devtools-mcp"]\n');
  fs.mkdirSync(path.join(h, 'Library/Caches/ms-playwright'), { recursive: true });
  for (const [prof, id, name] of [['Default', CLAUDE_IN_CHROME_ID, 'Claude'], ['Profile 1', CHATGPT_EXTENSION_ID, 'ChatGPT']])
    put(h, `Library/Application Support/Google/Chrome/${prof}/Extensions/${id}/1.0_0/manifest.json`, JSON.stringify({ name }));
  return h;
}

const tools = idx.__toolsForTests();
const tool = (n) => tools.find(t => t.name === n);
const lineWith = (text, re) => text.split('\n').find(l => re.test(l)) || '';
const sentenceWith = (text, re) => text.split(/(?<=[.:;])\s+|\n/).find(s => re.test(s)) || '';

/* ------------------------------------------------------------------ budgets */

run('new', 'instructions-budget: every peer combination (32 × 32 client subsets × 16, = 16,384) is at most 3,600 characters (CATALOG1); the real all-peers home too', () => {
  let max = { len: -1 }, n = 0;
  for (const pw of subsets) for (const dt of subsets) for (let b = 0; b < 16; b++) {
    const p = peersOf(pw, dt, b), len = instructionsFor(p).length; n++;
    if (len > max.len) max = { len, p };
  }
  assert.equal(n, 16384);
  console.log(`        ${n} combinations; longest ${max.len} characters; zero-peer ${idx.serverInstructions(noPeers).length}`);
  assert.ok(max.len <= INSTRUCTION_BUDGET, `longest ${max.len} > ${INSTRUCTION_BUDGET}: ${JSON.stringify(max.p)}`);
  const home = fullHome(), detected = detectPeers({ home, execPath: '/nonexistent/node' });
  assert.deepEqual(detected, peersOf(CLIENTS, CLIENTS, 15), 'the full home detects every peer in every client');
  const real = idx.serverInstructions({ home, execPath: '/nonexistent/node' });
  assert.equal(real.length, max.len, 'the full home is the longest combination');
  assert.ok(real.length <= INSTRUCTION_BUDGET, `served instructions ${real.length} > ${INSTRUCTION_BUDGET}`);
});

run('new', 'tool-budget: 19 tools (TIER1: site_route no longer served; was 20), JSON at most 13,500 characters (the 19 before site_route)', () => {
  const size = JSON.stringify(tools).length, before = JSON.stringify(tools.slice(0, 19)).length;
  console.log(`        19 tools ${size} characters (the first 19: ${before})`);
  assert.equal(tools.length, 19);
  assert.ok(size <= TOOL_BUDGET, `tool definitions ${size} > ${TOOL_BUDGET}`);
  assert.ok(before <= 13500, `the 19 tools before site_route grew to ${before}`);
});

run('kept', 'schemas-unchanged: with description prose (and TEXT7\'s annotations) removed, the 18 tools other than site_flow are byte-identical to 5a30ace (names, order, properties, types, enums, defaults, bounds, required); site_flow takes routines\' place (CATALOG1)', () => {
  const strip = (v) => Array.isArray(v) ? v.map(strip) : v && typeof v === 'object'
    ? Object.fromEntries(Object.entries(v).filter(([k, x]) => !(k === 'description' && typeof x === 'string')).map(([k, x]) => [k, strip(x)])) : v;
  const unannotated = tools.map(({ annotations, ...t }) => t);   // TEXT7 (contracts-batch7.md): annotations are not schema
  assert.deepEqual(tools.map(t => t.name), TOOL_NAMES_CATALOG1);   // TIER1: site_route (ROUTE9's 20th) no longer served
  assert.equal(createHash('sha256').update(JSON.stringify(strip(unannotated.filter(t => t.name !== 'site_flow' && t.name !== 'open_tab')))).digest('hex'), SCHEMA_SHA256_KEPT17);
  assert.equal(createHash('sha256').update(JSON.stringify(strip(unannotated))).digest('hex'), SCHEMA_SHA256_TIER1_19);
  assert.deepEqual(tool('open_tab').inputSchema.required, ['url']);   // TIER1: why is an optional hint
  for (const t of tools) assert.equal(typeof t.description, 'string', `${t.name} lost its description`);
});

/* -------------------------------------------------------- rules (by meaning) */

/** Runs `check(text, p)` over every fixture's served instructions. */
const everyCombination = (check) => { for (const p of FIXTURES) check(instructionsFor(p), p); };
const label = (p) => Object.entries(p).filter(([, v]) => v === true || v?.length).map(([k, v]) => Array.isArray(v) ? `${k}:${v.length}` : k).join('+') || 'zero-peer';

run('kept', 'rule-visible-page-precedence (ROUTE1): the user\'s open page, visible page or own Chrome goes to MyChrome on that exact tab, ahead of every numbered route; the fallback is only for pages the user is not watching', () => {
  everyCombination((r, p) => {
    const s = lineWith(r, /MyChrome on that exact tab/);
    assert.ok(s, `${label(p)}: no visible-page clause`);
    assert.match(s, /page they already have open/, label(p)); assert.match(s, /visible page/, label(p)); assert.match(s, /their own Chrome/, label(p));
    assert.match(s, /precedence over every route/, label(p));
    // TIER1: the route below the clause is the one open_tab line (ROUTE9's site_route sentence and preamble are gone).
    const at = r.indexOf(s), first = r.indexOf('Open web pages with open_tab; MyChrome picks headless, a loaded tab or full takeover by itself.'), numbered = r.search(/^\d+\. /m);
    assert.ok(first > at, `${label(p)}: the routing line comes before the precedence clause`);
    assert.ok(numbered === -1 || numbered > at, `${label(p)}: a numbered route comes before the precedence clause`);
    assert.doesNotMatch(r, /site_route/, label(p));
  });
});

run('kept', 'rule-no-challenge-bypass: a CAPTCHA/bot check is the user\'s (wait_for_user, never solved, no tool switch); a site challenge is no reason to switch browser tools; wait_for_user says never solve a CAPTCHA', () => {
  everyCombination((r, p) => {
    const s = lineWith(r, /CAPTCHA|bot check/);
    assert.match(s, /\buser's\b/, label(p)); assert.match(s, /wait_for_user/, label(p));
    assert.match(s, /Never solve it/, label(p)); assert.match(s, /switch tools to get around it/, label(p));
    assert.match(lineWith(r, /Never switch browser tools/), /challenge/, `${label(p)}: no tool switch around a site challenge`);
  });
  assert.match(tool('wait_for_user').description, /CAPTCHA/); assert.match(tool('wait_for_user').description, /Never solve a CAPTCHA/);
});

// TEXT7 (contracts-batch7.md "TEXT7 scope" item 4): upload_file is an input tool too; the sentence is derived from one registry.
// CATALOG1 (§8.1): site_flow is the twelfth (its apply opens tabs through open_tab's path).
const INPUT_TOOLS = ['click', 'click_at', 'type_text', 'press_key', 'select_option', 'scroll', 'hover', 'upload_file', 'open_tab', 'close_tab', 'answer_dialog', 'site_flow'];
const READ_ONLY = ['list_tabs', 'read_page', 'screenshot'];
run('kept', 'rule-one-input-at-a-time: one sentence names exactly the twelve input tools (upload_file and site_flow included), one at a time with each receipt read first, and only the three read-only tools in parallel; both lists are the registry\'s', () => {
  const names = new Set(tools.map(t => t.name));
  assert.deepEqual([...INPUT_TOOL_NAMES].sort(), [...INPUT_TOOLS].sort(), 'the registry\'s input tools');
  assert.deepEqual([...READ_ONLY_TOOL_NAMES].sort(), [...READ_ONLY].sort(), 'the registry\'s read-only tools');
  everyCombination((r, p) => {
    const lines = r.split('\n').filter(l => /one at a time/.test(l));
    assert.equal(lines.length, 1, `${label(p)}: the one-at-a-time sentence is not there exactly once`);
    const m = lines[0].match(/input calls \(([^)]*)\) one at a time and read each receipt before the next; read-only calls \(([^)]*)\) may run in parallel/);
    assert.ok(m, `${label(p)}: ${lines[0]}`);
    const list = (x) => x.split(',').map(s => s.trim()).sort();
    assert.deepEqual(list(m[1]), [...INPUT_TOOLS].sort(), `${label(p)}: input tools`);
    assert.deepEqual(list(m[2]), [...READ_ONLY].sort(), `${label(p)}: read-only tools`);
    for (const t of [...INPUT_TOOLS, ...READ_ONLY]) assert.ok(names.has(t), t);
  });
});

// TEXT7 (CONT7, contracts-batch7.md Amendment r4): the explicit continuation is now a Continue click in MyChrome or the
// client's dialog, and the server refuses input until then; a chat reply, Return, navigation or a cleared challenge is not it.
run('kept', 'rule-explicit-continuation: after a hand-off, input on that tab waits for the user\'s Continue click in MyChrome or the client\'s dialog; a chat reply, Return, navigation or a cleared challenge does not count; read_page the same tab first', () => {
  everyCombination((r, p) => {
    const s = lineWith(r, /After a hand-off/);
    assert.match(s, /^After a hand-off, input on that tab is refused until the user clicks Continue in MyChrome or accepts the client's dialog\b/, label(p));
    assert.match(s, /\bchat reply\b[^.]*\bReturn\b[^.]*\bnavigation\b[^.]*\bcleared challenge does not count\b/, label(p));
    assert.match(s, /Then read_page the same tab before input\./, label(p));
    assert.doesNotMatch(r, /explicitly said "continue"|does not read chat replies|cross-client continuation gate/, label(p));
  });
  const w = tool('wait_for_user');
  assert.match(w.description, /refuses input until the user clicks Continue in MyChrome or accepts the client's dialog/);
  assert.match(w.description, /\(Return or a page change only ends observation\)/);
  assert.match(w.description, /then read_page it first/);
  assert.match(w.inputSchema.properties.field.description, /Return only ends observation/);
});

run('kept', 'rule-return-focus: instructions and task_plan both say always set return_focus; current with the user or when unsure, origin only for borrowed unrelated work', () => {
  everyCombination((r, p) => {
    assert.match(sentenceWith(r, /Always set task_plan\.return_focus/), /^Always set task_plan\.return_focus/, `${label(p)}: no return_focus sentence`);
    assert.match(lineWith(r, /Always set task_plan\.return_focus/), /\bcurrent\b[^.]*\bunsure\b[^.]*\borigin only\b[^.]*\bunrelated\b/, label(p));
  });
  const t = tool('task_plan');
  assert.match(t.description, /Always set return_focus/);
  assert.deepEqual(t.inputSchema.properties.return_focus.enum, ['current', 'origin']);
  assert.match(t.inputSchema.properties.return_focus.description, /current:.*origin:/);
});

// CATALOG1: the nonce rule moved with the tool: site_flow (in routines' place) says one nonce per intent, never a new one.
run('kept', 'rule-nonce-recovery: site_flow apply takes one nonce per intent and is never resent with a new one (status/stop take that nonce)', () => {
  const d = tool('site_flow').description;
  assert.match(d, /One nonce per intent; never resend with a new one\./);
  assert.ok(tool('site_flow').inputSchema.properties.nonce);
  assert.ok(tool('site_flow').inputSchema.properties.action.enum.includes('status') && tool('site_flow').inputSchema.properties.action.enum.includes('stop'));
});

run('kept', 'rule-click-at-delivery-only: click_at reports delivery only; its outcome stays unconfirmed', () => {
  assert.match(tool('click_at').description, /Reports delivery\b[^.]*;\s*(?:the )?outcome stays unconfirmed/);
});

run('kept', 'rule-no-submit-before-confirmation: type_text never submits unconfirmed text; submit presses Return only once the text is confirmed', () => {
  const t = tool('type_text');
  assert.match(t.description, /Unconfirmed text never submits/);
  assert.match(t.inputSchema.properties.submit.description, /Return once the text is confirmed/);
});

run('kept', 'rule-toolsearch-conditional: the ToolSearch advice is said once, as a condition (only a client that has ToolSearch is asked to use it), in every combination', () => {
  everyCombination((r, p) => {
    const lines = r.split('\n').filter(l => /ToolSearch/.test(l));
    assert.equal(lines.length, 1, `${label(p)}: ToolSearch advice is not there exactly once`);
    assert.match(lines[0], /^(?:If|When)\b[^,.;]*\b(?:ToolSearch|supports it)\b[^,.;]*, load all MyChrome tools\b/, `${label(p)}: unconditional: ${lines[0]}`);
  });
});

run('kept', 'kept-facts: no replay of a delivered click; ownership and hand-off; done:true only at the end; double Esc; page events and ACK are receipt only; no auto-retry', () => {
  everyCombination((r, p) => {
    assert.match(r, /another agent's tabs[^.]*not close or modify them without a handoff|do not close or modify its tab without a handoff/, label(p));
    assert.match(r, /task_plan ONCE/, label(p));
    assert.match(r, /done:true only [^.]*(?:ends|finishes) or is abandoned, never between steps/, label(p));
    assert.match(r, /Esc pressed twice returns user_cancelled: ask the user, do not retry/, label(p));
    assert.match(lineWith(r, /untrusted observations/), /page_event_ack/, label(p));
    assert.match(r, /keep that (?:page )?requirement and report the blocker/, label(p));
  });
  assert.match(tool('click').description, /Never repeats a delivered click/i);
  assert.match(tool('page_event_ack').description, /Receipt only: never resumes a task or authorizes input/);
  assert.match(tool('task_plan').description, /Sidebar[^.]*host messages/);
  assert.match(tool('close_tab').description, /no auto-retry/); assert.match(tool('close_tab').description, /Refuses tabs the user may have taken over/);
  assert.match(tool('site_flow').description, /stops at anything unexpected and says where/);   // CATALOG1: routines' no-auto-retry, moved
  assert.match(tool('select_option').description, /(?:no|without a) script fallback/);
  // TIER1: open_tab is how every page opens (was "Fallback only; say `why`"); the kept facts: one call returns the page read.
  assert.match(tool('open_tab').description, /returns tab id plus its read_page output/);
  assert.doesNotMatch(tool('open_tab').description, /Fallback only|say `why`/);
  assert.match(tool('wake_screen').description, /never types the password/);
});

/* ------------------------------------------- WORDING1 (batch 15, owner 2026-11-22; docs/wording1-report.md) */

// Owner: 「我都明确说明我要了」— a confirm/submit/purchase/payment step the user asked for is the agent's own click; only
// secrets and challenges are the user's. The old "pay is user-only" wording is gone from every agent-facing surface.
run('new', 'wording1-asked-step-is-yours: in every combination one sentence says a confirm, submit, purchase or payment the user explicitly asked for is clicked by the agent, not handed to wait_for_user; passwords, one-time codes and private fields stay the user\'s (wait_for_user with `field`), the CAPTCHA line still the user\'s', () => {
  everyCombination((r, p) => {
    const s = sentenceWith(r, /explicitly asked for/);
    assert.match(s, /\bconfirm, submit, purchase or payment\b/, `${label(p)}: ${s}`);
    assert.match(s, /\bclick it yourself, not wait_for_user\b/, `${label(p)}: ${s}`);
    const line = lineWith(r, /explicitly asked for/);
    assert.match(line, /Passwords, one-time codes and private fields stay the user's: instead of asking in chat, call wait_for_user with `field`\./, label(p));
    assert.match(lineWith(r, /CAPTCHA/), /^A CAPTCHA or bot check is the user's/, label(p));
    assert.doesNotMatch(r, /\bpay\b|确认付款|log in, pay/, `${label(p)}: old user-only payment wording`);
  });
});

run('new', 'wording1-wait-for-user-list: wait_for_user is for a CAPTCHA/bot check, a login you lack credentials for, a one-time code, a private `field` or an unrequested payment/confirm; "pay" is no longer listed as the user\'s', () => {
  const d = tool('wait_for_user').description;
  assert.match(d, /^For a CAPTCHA\/bot check \(site_blocked\), a login you lack credentials for, a one-time code, a private `field` or an unrequested payment\/confirm\. /);
  assert.doesNotMatch(d, /\bpay\b|log in, pay|only the user can do/);
});

run('new', 'wording1-plan-hold-gap: task_plan says the hold is given back after 2 min with no call or 30 min held and retaken by the next input (PLAN_GAP_MS / PLAN_HOLD_MAX_MS), not an unlimited hold', () => {
  const d = tool('task_plan').description;
  const { gapMs, maxMs } = idx.__planForTests();
  if (!process.env.CHROME_BRIDGE_PLAN_GAP_MS) assert.equal(gapMs, 120_000);
  assert.equal(maxMs, 1_800_000);
  assert.ok(d.includes(`Hold from first input to done:true/Stop; ${gapMs / 60_000} min with no call or ${maxMs / 60_000} min held gives it back, next input retakes it.`), d);
  assert.doesNotMatch(d, /across reads\/actions to done:true/);
});

run('new', 'wording1-dialog-computer-use: in every combination the blocker line keeps "never switch browser tools" (focus refusal, user stop, site challenge) and "computer use cannot click in browsers", and lets computer use screenshot and click a blocking non-Chrome window (macOS system dialog, other app), then return to MyChrome', () => {
  everyCombination((r, p) => {
    const line = lineWith(r, /Never switch browser tools/);
    assert.match(line, /Never switch browser tools to get around a focus refusal, a user stop or a site challenge; computer use cannot click in browsers but may screenshot and click a blocking non-Chrome window \(macOS system dialog, other app\), then return to MyChrome\.$/, label(p));
    assert.equal(r.split('\n').filter(l => /computer use/.test(l)).length, 1, `${label(p)}: computer use named on more than one line`);
  });
});

fs.rmSync(tmp, { recursive: true, force: true });
console.log(`\n${passed} test groups passed${failed ? `, ${failed} FAILED` : ''}.`);
process.exit(failed ? 1 : 0);
