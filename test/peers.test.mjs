/* src/peers.js: which browser tools the user already has, read from local files only; and the routing instructions
 * built from them (MyChrome last, except the user's visible page or own Chrome: MyChrome first, ROUTE1). A fake home
 * directory per case. Groups are tagged [new] (ROUTE1: fail with src/peers.js at 3acd761) or [kept]; a failed group
 * prints `FAIL  [tag] name`, the rest still run, and the exit code is 1.
 * ROUTE9 (contracts-batch9.md): the numbered ladder became code (site_route, src/site-route.js; test/site-route.test.mjs);
 * the text keeps one routing sentence and names what each `use` is with the detected tools. The groups below check the
 * same facts on that text: the visible-page clause first, what was detected and that it is not verified connected. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { detectPeers, routingInstructions, CLAUDE_IN_CHROME_ID, CHATGPT_EXTENSION_ID } from '../src/peers.js';
/** TIER1 (owner 2026-11-29): the one routing line, verbatim, in the place of ROUTE9's site_route sentence, its preamble and
 * the `use` line (the agent opens every page with open_tab; MyChrome picks the tier: test/tier1.test.mjs). */
const OPEN_TAB_SENTENCE = 'Open web pages with open_tab; MyChrome picks headless, a loaded tab or full takeover by itself.';

let passed = 0, failed = 0;
const run = (tag, name, fn) => {
  try { fn(); passed++; console.log(`  ok    [${tag}] ${name}`); }
  catch (e) { failed++; console.log(`  FAIL  [${tag}] ${name}\n        ${String(e.message).split('\n').slice(0, 6).join('\n        ')}`); }
};
const t = (name, fn) => run('kept', name, fn);
const tNew = (name, fn) => run('new', name, fn);
const home = () => fs.mkdtempSync(path.join(os.tmpdir(), 'peers-'));
const put = (h, rel, content) => { const p = path.join(h, rel); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, content); };
const ext = (h, prof, id, name) => put(h, `Library/Application Support/Google/Chrome/${prof}/Extensions/${id}/1.0_0/manifest.json`, JSON.stringify({ name }));
const noExec = '/nonexistent/bin/node';

console.log('src/peers.js');

t('nothing installed: no tool claimed, the routing still puts MyChrome last and keeps the CAPTCHA rule', () => {
  const p = detectPeers({ home: home(), execPath: noExec });
  assert.deepEqual(p, { playwrightMcp: [], playwrightExtension: false, devtoolsMcp: [], playwrightLib: false, claudeInChrome: false, codexExtension: false });
  const r = routingInstructions(p);
  assert.doesNotMatch(r, /installed here|configured in/);
  // TIER1: ROUTE9's routing lines ("Which tool a site gets…", the site_route sentence, the `use` line naming Playwright
  // headless, the "blocked" report) became the one open_tab line.
  assert.ok(r.includes(OPEN_TAB_SENTENCE), r);
  assert.doesNotMatch(r, /site_route|headless → |if you do not have that tool in this session/);
  assert.match(r, /Never solve it or switch tools to get around it/);
});

t('Playwright MCP in Claude Code (global or per project) and Codex, DevTools MCP, the Playwright install', () => {
  const h = home();
  put(h, '.claude.json', JSON.stringify({ mcpServers: { pw: { command: 'npx', args: ['@playwright/mcp@latest'] } },
    projects: { '/x': { mcpServers: { devtools: { command: 'npx', args: ['chrome-devtools-mcp@latest'] } } } } }));
  put(h, '.codex/config.toml', '[mcp_servers.playwright]\ncommand = "npx"\nargs = ["@playwright/mcp"]\n\n[mcp_servers.other]\ncommand = "x"\n');
  fs.mkdirSync(path.join(h, 'Library/Caches/ms-playwright'), { recursive: true });
  const p = detectPeers({ home: h, execPath: noExec });
  assert.deepEqual(p.playwrightMcp, ['Claude Code', 'Codex']);
  assert.deepEqual(p.devtoolsMcp, ['Claude Code']);
  assert.equal(p.playwrightLib, true);
  const r = routingInstructions(p);
  assert.doesNotMatch(r, /Playwright MCP \(configured in/);   // TIER1: the agent is not told which headless tool (was matched)
  assert.match(r, /Chrome DevTools MCP \(configured in Claude Code\)/);
});

t('extensions in any Chrome profile: Claude in Chrome by id, the ChatGPT/Codex extension by id or name; named on the "Also here" line (ROUTE9: was step 3)', () => {
  const h = home();
  ext(h, 'Profile 3', CLAUDE_IN_CHROME_ID, 'Claude');
  ext(h, 'Default', CHATGPT_EXTENSION_ID, 'ChatGPT');
  ext(h, 'Default', 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', '__MSG_appName__');
  const p = detectPeers({ home: h, execPath: noExec });
  assert.deepEqual([p.claudeInChrome, p.codexExtension], [true, true]);
  const r = routingInstructions(p);
  // WORDING1 (batch 15): shorter again for the instruction budget ("the ChatGPT/Codex extension", "not verified connected",
  // "the user's front window"); the same three facts.
  assert.ok(r.includes('Also here: Claude in Chrome or the ChatGPT/Codex extension ' +
    '(extension files on this Mac; not verified connected; they act in their own browser context, ' +
    'not necessarily the user\'s front window).'), r);
  assert.doesNotMatch(r, /^\d+\. /m, 'ROUTE9: no numbered route is left');
  // an unrelated extension whose name is a message key resolved from _locales
  const h2 = home();
  put(h2, `Library/Application Support/Google/Chrome/Default/Extensions/bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb/2.0/manifest.json`, JSON.stringify({ name: '__MSG_n__', default_locale: 'en' }));
  put(h2, `Library/Application Support/Google/Chrome/Default/Extensions/bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb/2.0/_locales/en/messages.json`, JSON.stringify({ n: { message: 'Codex helper' } }));
  assert.equal(detectPeers({ home: h2, execPath: noExec }).codexExtension, true);
});

t('Claude Desktop, Cursor and VS Code configs are read too', () => {
  const h = home();
  put(h, 'Library/Application Support/Claude/claude_desktop_config.json', JSON.stringify({ mcpServers: { browser: { command: 'npx', args: ['@playwright/mcp'] } } }));
  put(h, '.cursor/mcp.json', JSON.stringify({ mcpServers: { dt: { command: 'npx', args: ['chrome-devtools-mcp'] } } }));
  put(h, 'Library/Application Support/Code/User/mcp.json', JSON.stringify({ servers: { pw: { type: 'stdio', command: 'npx', args: ['@playwright/mcp@latest'] } } }));
  const p = detectPeers({ home: h, execPath: noExec });
  assert.deepEqual(p.playwrightMcp, ['Claude Desktop', 'VS Code']);
  assert.deepEqual(p.devtoolsMcp, ['Cursor']);
});

t('Playwright MCP with --extension is listed with the logged-in-browser tools; without it, it is not', () => {
  const h = home();
  put(h, '.claude.json', JSON.stringify({ mcpServers: { pw: { command: 'npx', args: ['@playwright/mcp@latest', '--extension'] } } }));
  const p = detectPeers({ home: h, execPath: noExec });
  assert.equal(p.playwrightExtension, true);
  assert.ok(routingInstructions(p).includes('Also here: Playwright MCP in extension mode ' +
    "(--extension in an MCP config; not verified connected;"), routingInstructions(p));   // WORDING1 wording
  const h2 = home();
  put(h2, '.claude.json', JSON.stringify({ mcpServers: { pw: { command: 'npx', args: ['@playwright/mcp@latest', '--headless'] } } }));
  assert.equal(detectPeers({ home: h2, execPath: noExec }).playwrightExtension, false);
});

t('broken or odd files never throw: a bad .claude.json, an empty config, an extension without a manifest', () => {
  const h = home();
  put(h, '.claude.json', '{ not json');
  put(h, '.codex/config.toml', '');
  fs.mkdirSync(path.join(h, 'Library/Application Support/Google/Chrome/Default/Extensions/cccccccccccccccccccccccccccccccc'), { recursive: true });
  const p = detectPeers({ home: h, execPath: noExec });
  assert.deepEqual([p.playwrightMcp, p.claudeInChrome], [[], false]);
});

/* ── ROUTE1 (contracts-batch4.md, inv-batch4/final.md ruling 9): the user's visible page goes to MyChrome ──
 * Every peer combination detectPeers can report (each field absent or present: 2^6 = 64 fixtures). These prove the
 * text's structure and consistency, not that a model obeys it. */
const CLAUSE = 'If the user asks you to work on a page they already have open, to collaborate on their visible page, or to use their own Chrome, ' +
  'use MyChrome on that exact tab. This takes precedence over every route below.';
// TRIM2 (batch 6) shortened both sentences; the facts are the same (requirement kept, blocker reported, click_at only for an
// unnumbered element, no tool switch around a focus refusal / user stop / challenge; not verified connected; own context).
// WORDING1 (batch 15, owner 2026-11-22): the computer-use clause goes on — a blocking window outside Chrome (a macOS system
// dialog, another app) is computer use's to screenshot and click, then back to MyChrome; LIMITS drops "in this session".
const BLOCKER = 'If MyChrome cannot act on the page the user needs, keep that page requirement and report the blocker; screenshot + click_at is only for an element ' +
  'with no number. Never switch browser tools to get around a focus refusal, a user stop or a site challenge;';
const COMPUTER_USE = 'computer use cannot click in browsers but may screenshot and click a blocking non-Chrome window (macOS system dialog, ' +
  'other app), then return to MyChrome.';
const LIMITS = '; not verified connected; they act in their own browser context, not necessarily the user\'s front window).';
const FIELDS = [['playwrightMcp', [], ['Claude Code', 'Codex']], ['playwrightExtension', false, true], ['devtoolsMcp', [], ['Cursor']],
  ['playwrightLib', false, true], ['claudeInChrome', false, true], ['codexExtension', false, true]];
const FIXTURES = Array.from({ length: 1 << FIELDS.length }, (_, n) => {
  const p = Object.fromEntries(FIELDS.map(([k, off, on], i) => [k, (n >> i) & 1 ? on : off]));
  const name = FIELDS.filter((f, i) => (n >> i) & 1).map(([k]) => k).join('+') || 'zero-peer';
  return { p, name, r: routingInstructions(p) };
});
const hasExt = p => p.claudeInChrome || p.codexExtension || p.playwrightExtension;
/** Each route in the text, with the requests it covers. A request goes to the first covering route in text order; a
 * route missing from the text covers nothing. ROUTE9: every page the user is not watching goes to site_route (code decides
 * fetch / headless / mychrome there: test/site-route.test.mjs); the clause still comes first. */
const ROUTES = [
  { find: CLAUSE, to: 'MyChrome, exact tab', covers: q => !!(q.visible || q.ownChrome) },
  { find: OPEN_TAB_SENTENCE, to: 'open_tab', covers: () => true },   // TIER1: was the site_route sentence
];
const route = (r, q) => ROUTES.map(x => ({ ...x, at: typeof x.find === 'string' ? r.indexOf(x.find) : r.search(x.find) }))
  .filter(x => x.at >= 0).sort((a, b) => a.at - b.at).find(x => x.covers(q))?.to ?? 'none';
const SCENARIOS = [
  ['visible page, public', { visible: true, kind: 'public' }, () => 'MyChrome, exact tab'],
  ['visible page, JavaScript only', { visible: true, kind: 'js' }, () => 'MyChrome, exact tab'],
  ['visible page, needs login (an extension would be fine)', { visible: true, kind: 'login', extensionFine: true }, () => 'MyChrome, exact tab'],
  ['user asks for their own Chrome, public page', { ownChrome: true, kind: 'public' }, () => 'MyChrome, exact tab'],
  ['unwatched page, public', { kind: 'public' }, () => 'open_tab'],
  ['unwatched page, JavaScript only', { kind: 'js' }, () => 'open_tab'],
  ['unwatched page, needs login, an extension is fine', { kind: 'login', extensionFine: true }, () => 'open_tab'],
  ['unwatched page, needs login, no extension', { kind: 'login' }, () => 'open_tab'],
  ['unwatched site that blocks automation', { kind: 'blocked' }, () => 'open_tab'],
];

t('the fixtures match detection: an empty home is combination 0, a home with everything is combination 63', () => {
  const h = home();
  put(h, '.claude.json', JSON.stringify({ mcpServers: { pw: { command: 'npx', args: ['@playwright/mcp@latest', '--extension'] } } }));
  put(h, '.codex/config.toml', '[mcp_servers.playwright]\ncommand = "npx"\nargs = ["@playwright/mcp"]\n');
  put(h, '.cursor/mcp.json', JSON.stringify({ mcpServers: { dt: { command: 'npx', args: ['chrome-devtools-mcp'] } } }));
  fs.mkdirSync(path.join(h, 'Library/Caches/ms-playwright'), { recursive: true });
  ext(h, 'Default', CLAUDE_IN_CHROME_ID, 'Claude');
  ext(h, 'Profile 1', CHATGPT_EXTENSION_ID, 'ChatGPT');
  assert.deepEqual(detectPeers({ home: home(), execPath: noExec }), FIXTURES[0].p);
  assert.deepEqual(detectPeers({ home: h, execPath: noExec }), FIXTURES[63].p);
  assert.equal(new Set(FIXTURES.map(f => f.r)).size > 1, true);
});

tNew('precedence-clause-first: in all 64 peer combinations the visible-page clause appears once, before the routing sentence and every numbered route; the fallback sentence is limited to pages the user is not watching', () => {
  for (const { name, r } of FIXTURES) {
    assert.equal(r.split(CLAUSE).length - 1, 1, `${name}: the precedence clause is not there exactly once\n${r}`);
    const at = r.indexOf(CLAUSE);
    assert.equal(r.split(OPEN_TAB_SENTENCE).length - 1, 1, `${name}: the routing line is not there exactly once`);   // TIER1
    assert.ok(at < r.indexOf(OPEN_TAB_SENTENCE), `${name}: the clause comes after the routing line`);
    for (const m of r.matchAll(/^\d+\. /gm)) assert.ok(m.index > at, `${name}: route "${r.slice(m.index, m.index + 30)}" comes before the clause`);
    assert.ok(!r.includes('Which tool a site gets'), `${name}: ROUTE9's preamble is left`);   // TIER1: was required
  }
});

tNew('visible-page-routing-matrix: a visible page that is public, JavaScript-only or needs login, or a request for the user\'s own Chrome, goes to MyChrome on that exact tab in every combination; unwatched pages keep their routes', () => {
  const bad = [], counts = new Map();
  for (const { p, name, r } of FIXTURES) {
    for (const [sid, q, want] of SCENARIOS) {
      const got = route(r, q);
      const k = `${sid} → ${got}`; counts.set(k, (counts.get(k) || 0) + 1);
      if (got !== want(p)) bad.push(`${name} / ${sid}: ${got}, expected ${want(p)}`);
    }
  }
  console.log(`        routing matrix: ${FIXTURES.length} fixtures × ${SCENARIOS.length} requests = ${FIXTURES.length * SCENARIOS.length} cells, ${bad.length} wrong`);
  for (const [k, n] of counts) console.log(`          ${k} ×${n}`);
  assert.deepEqual(bad.slice(0, 8), [], `${bad.length} cells routed wrongly`);
});

tNew('no-switch-after-mychrome-blocker: every combination keeps the page requirement and reports the blocker; no line sends a MyChrome failure to another browser tool; an extension is named only when detected', () => {
  for (const { p, name, r } of FIXTURES) {
    assert.ok(r.includes(`${BLOCKER} ${COMPUTER_USE}`), `${name}: the blocker sentence is missing\n${r}`);
    assert.doesNotMatch(r, /Claude in Chrome is the next step|does not queue with MyChrome|MyChrome itself cannot reach/, name);
    for (const line of r.split('\n').filter(l => /MyChrome (?:itself )?cannot|cannot (?:act|reach)/.test(l)))
      assert.doesNotMatch(line, /Claude in Chrome|ChatGPT|Codex|Playwright|DevTools|WebFetch|curl/, `${name}: ${line}`);
    if (!p.claudeInChrome) assert.doesNotMatch(r, /Claude in Chrome/, `${name}: names Claude in Chrome without detecting it`);
    if (!p.codexExtension) assert.doesNotMatch(r, /ChatGPT|Codex Chrome extension/, `${name}: names the ChatGPT/Codex extension without detecting it`);
    if (!p.playwrightExtension) assert.doesNotMatch(r, /extension mode/, `${name}: names Playwright extension mode without detecting it`);
  }
});

tNew('detection-is-not-connectivity: no combination says "installed here"; the extension route says what was found and that it is not verified connected nor bound to the window in front of the user', () => {
  for (const { p, name, r } of FIXTURES) {
    assert.doesNotMatch(r, /installed here|configured here/, name);
    const rule3 = r.split('\n').find(l => l.startsWith('Also here: '));   // ROUTE9: was route 3
    assert.equal(!!rule3, hasExt(p), `${name}: rule 3 present ${!!rule3}`);
    if (rule3) {
      assert.ok(rule3.endsWith(LIMITS), `${name}: ${rule3}`);
      assert.equal(rule3.includes('(extension files on this Mac'), p.claudeInChrome || p.codexExtension, `${name}: ${rule3}`);
      assert.equal(rule3.includes('--extension in an MCP config'), p.playwrightExtension, `${name}: ${rule3}`);
    }
    assert.ok(!r.includes('headless → '), name);   // TIER1: no `use` line names a headless tool (was: the detected Playwright)
  }
});

t('pinned sentences in every combination: CAPTCHA, wait_for_user field, ownership, Esc, computer use, doctor once; TIER1: the open_tab line, no `use` line', () => {
  for (const { p, name, r } of FIXTURES) {
    for (const s of [OPEN_TAB_SENTENCE,   // TIER1: in the place of ROUTE9's preamble and fallback sentence
      'A CAPTCHA or bot check is the user\'s: MyChrome stops (site_blocked); call wait_for_user. Never solve it or switch tools to get around it.',
      'instead of asking in chat, call wait_for_user', 'screenshot + click_at is only for an element with no number.',
      'you may read another agent\'s tabs, but not close or modify them without a handoff.',
      'Esc pressed twice returns user_cancelled: ask the user, do not retry.', COMPUTER_USE,
      'one-time setup: ask the user to run `mychrome-mcp doctor` in a terminal'])
      assert.ok(r.includes(s), `${name}: missing "${s}"`);
    assert.equal(r.split('\n').filter(l => /mychrome-mcp doctor/.test(l)).length, 1, name);
    // ROUTE9: no numbered ladder. TIER1: and no `use` line (the agent is told no route; was one line, ladder order).
    assert.deepEqual([...r.matchAll(/^(\d+)\. /gm)], [], name);
    assert.equal(r.split('\n').filter(l => l.startsWith('`use`: ')).length, 0, name);
  }
});

console.log(`\n${passed} test groups passed${failed ? `, ${failed} FAILED` : ''}.`);
if (failed) process.exit(1);
