#!/usr/bin/env node
/* HEADLESS2 HL2 (docs/headless2-design.md §8 "HL2 验收"): open / read / list / close in MyChrome's own headless browser,
 * idle close, hot-swap refusal and carry, the setting off, a headless id that is not there. Through the real MCP server;
 * B throws on every call and is counted (test/headless-harness.mjs). HLOPEN_CASE=<name>[,…] runs those cases. */
import assert from 'node:assert/strict';
import { page, BASE, idx, S, call, text, rows, tabOf, bridgeCalls, realCalls, listingBridge, refusingBridge, registryEmpty, engine,
  browserPids, runner, hits, hitsOf, resetHeadless } from './headless-harness.mjs';

page('/page', ({ html }) => html(`<!doctype html><title>HL Open Fixture</title><h1>Fixture heading</h1>
  <p>Some text for the read.</p><a href="/page2">next page</a> <button id="b">Press</button>`));
page('/page2', ({ html }) => html('<!doctype html><title>Page Two</title><p>two</p>'));
page('/leave', ({ html }) => html(`<!doctype html><title>Leave Fixture</title><p>unsaved</p>
  <script>addEventListener('beforeunload', function (e) { e.preventDefault(); e.returnValue = 'x'; return 'x'; });
  document.addEventListener('keydown', function () {}); </script>`));

const { add, run } = runner('headless-open (HL2)', 'HLOPEN_CASE');
const HL_RANGE = /tab=20\d{8}/;

add('a1-open', 'open_tab of a headless page (setting on, the tier headless): the receipt names a 2000000000+ tab and carries its read; the row says headless; B is never called', async () => {
  const before = rows().length;
  const r = await call('open_tab', { url: `${BASE}/page` });
  const t = text(r);
  assert.ok(!r.isError, t);
  assert.match(t, HL_RANGE, t);
  assert.match(t, /Fixture heading/, 'the attached read is in the receipt');
  assert.deepEqual(bridgeCalls, [], `B was called: ${bridgeCalls.join(', ')}`);
  assert.deepEqual(realCalls, [], 'no real-Chrome open');
  const row = rows().slice(before).find(x => x.tool === 'open_tab');
  assert.equal(row.tierServed, 'headless'); assert.equal(row.tier, 'headless'); assert.equal(row.ok, true);
  assert.ok(Number.isSafeInteger(row.browserStartMs) && row.browserStartMs >= 0, JSON.stringify(row));
  assert.ok(!JSON.stringify(row).includes('/page'), 'no path in the row');
  assert.ok(registryEmpty(), 'nothing in the shared tab registry');
  // HL5: the panel's presence record says how many headless tabs this session has (numbers and a boolean only).
  const { LOCK_DIR } = await import('../src/lock.js');
  const fs = await import('node:fs');
  const pres = JSON.parse(fs.readFileSync(`${S.serversDir(LOCK_DIR)}/${process.pid}.json`, 'utf8'));
  assert.deepEqual(pres.headless, { tabs: 1, running: true });
});

add('a2-list-read', 'list_tabs lists the tab under 你的标签 with 后台无头; read_page twice: the second answers with no change (PAGE_FEEDBACK); only list_tabs used B (its listing)', async () => {
  const tab = tabOf(await call('open_tab', { url: `${BASE}/page` }));
  idx.__setBridgeForTests(listingBridge());
  const l = text(await call('list_tabs', {}));
  idx.__setBridgeForTests(refusingBridge());
  const line = l.split('\n').find(x => x.includes(`tab=${tab}`));
  assert.ok(line && /后台无头/.test(line) && /ready/.test(line), l);
  assert.ok(l.indexOf(`tab=${tab}`) < l.indexOf('Chrome 共'), 'listed in the session section, not among Chrome windows');
  bridgeCalls.length = 0;
  const r1 = await call('read_page', { tab, refresh: true });
  assert.ok(!r1.isError, text(r1)); assert.match(text(r1), /Fixture heading/);
  const r2 = await call('read_page', { tab });
  assert.ok(!r2.isError, text(r2));
  assert.match(text(r2), /unchanged|无变化|没有变化/i, `second read: ${text(r2)}`);
  assert.deepEqual(bridgeCalls, [], `B was called: ${bridgeCalls.join(', ')}`);
  const row = rows().filter(x => x.tool === 'read_page').at(-1);
  assert.equal(row.tierServed, 'headless');
  assert.ok(registryEmpty(), 'a call on the headless tab wrote the shared tab registry');
});

add('a3-close', 'close_tab: the ledger says closed and the browser target is gone; a read of that id is tab_gone; a page with beforeunload closes without a dialog', async () => {
  const tab = tabOf(await call('open_tab', { url: `${BASE}/page` }));
  const out = await idx.closeTabTool({ tab });   // directly: the reply's ledger tail would drop the closed entry
  assert.match(out, /已关闭后台标签/);
  assert.equal(idx.__ledgerForTests().get(tab)?.state, 'closed');
  assert.equal((await engine()).owns(tab), false);
  const r = await call('read_page', { tab });
  assert.ok(r.isError); assert.equal(r.structuredContent?.error?.code, 'tab_gone', text(r));
  const leave = tabOf(await call('open_tab', { url: `${BASE}/leave` }));
  await call('click', { tab: leave, marker: 1 }).catch(() => null);   // a user gesture so beforeunload may apply
  const t0 = Date.now();
  const c = await call('close_tab', { tab: leave });
  assert.ok(!c.isError, text(c));
  assert.ok(Date.now() - t0 < 5000, 'closed promptly');
  assert.equal((await engine()).owns(leave), false);
  assert.deepEqual(bridgeCalls, [], `B was called: ${bridgeCalls.join(', ')}`);
});

add('a4-idle', 'idle close (tabIdleMinutes 1, the clock moved on): the tab closes, the ledger says gone, one auto_close row with tierServed headless, code idle and the host only; paused: nothing closes', async () => {
  S.writeSettings({ tabIdleMinutes: 1 });
  try {
    const tab = tabOf(await call('open_tab', { url: `${BASE}/page` }));
    const before = rows().length;
    assert.deepEqual(await idx.__headlessSweepForTests(Date.now() + 30_000), [], 'not idle yet');
    S.writeSettings({ paused: true });
    assert.deepEqual(await idx.__headlessSweepForTests(Date.now() + 61_000), [], 'paused: nothing closes');
    S.writeSettings({ paused: false });
    assert.deepEqual(await idx.__headlessSweepForTests(Date.now() + 61_000), [tab]);
    assert.equal((await engine()).owns(tab), false);
    assert.equal(idx.__ledgerForTests().get(tab)?.state, 'gone');
    const added = rows().slice(before);
    assert.equal(added.length, 1, JSON.stringify(added));
    const row = added[0];
    assert.deepEqual([row.tool, row.ok, row.code, row.tierServed, row.host], ['auto_close', true, 'idle', 'headless', '127.0.0.1']);
    assert.ok(!JSON.stringify(row).includes('/page'));
  } finally { S.writeSettings({ tabIdleMinutes: 10, paused: false }); }
});

add('a5-handover', 'hot swap: with a headless tab the refusal is headless; closed, none; the carry holds headlessSeq and a worker that imports it gives new ids above every old one', async () => {
  const t1 = tabOf(await call('open_tab', { url: `${BASE}/page` }));
  assert.equal(idx.__handoverRefusalForTests(), 'headless');
  await call('close_tab', { tab: t1 });
  assert.equal(idx.__handoverRefusalForTests(), null);
  const carry = idx.handoverCarry();
  assert.ok(Number.isSafeInteger(carry.headlessSeq) && carry.headlessSeq + 2_000_000_000 > t1, JSON.stringify(carry.headlessSeq));
  // A new engine from scratch (as a new worker) with the carried sequence.
  await idx.__headlessForTests({ engineOpts: (await idx.__headlessForTests({})).HL.engineOpts });
  idx.applyCarry({ ledger: {}, headlessSeq: carry.headlessSeq });
  const t2 = tabOf(await call('open_tab', { url: `${BASE}/page` }));
  assert.equal(t2, 2_000_000_000 + carry.headlessSeq, `${t2} after ${t1}`);
  assert.ok(t2 > t1);
});

add('a6-off', 'the setting off: the same open_tab goes to the user\'s Chrome (the loaded stand-in) once, no browser starts, the row says escalation off', async () => {
  process.env.CHROME_BRIDGE_HEADLESS = '0';
  const before = rows().length;
  const pids = browserPids().length;
  const r = await call('open_tab', { url: `${BASE}/page` });
  assert.ok(!r.isError, text(r));
  assert.deepEqual(realCalls.map(x => [x.tier, x.url]), [['loaded', `${BASE}/page`]]);
  assert.equal((await engine()).state().running, false);
  assert.equal(browserPids().length, pids);
  const row = rows().slice(before).find(x => x.tool === 'open_tab');
  assert.equal(row.escalation, 'off'); assert.equal(row.tier, 'headless'); assert.equal(row.tierServed, 'takeover');
});

add('a6b-served-loaded', 'the setting off with the input lane on auto: the real open of a loaded page is served loaded (its later select/type may take the script lane); lane real: takeover', async () => {
  process.env.CHROME_BRIDGE_HEADLESS = '0';
  process.env.CHROME_BRIDGE_INPUT_LANE = 'auto';
  try {
    const before = rows().length;
    assert.ok(!(await call('open_tab', { url: `${BASE}/page` })).isError);
    assert.equal(rows().slice(before).find(x => x.tool === 'open_tab').tierServed, 'loaded');
  } finally { delete process.env.CHROME_BRIDGE_INPUT_LANE; }
});

add('a6c-full', 'the headless cap (CHROME_BRIDGE_HEADLESS_MAX_TABS=1): the second open goes to the user\'s Chrome (loaded stand-in), escalation full; the first headless tab stays', async () => {
  process.env.CHROME_BRIDGE_HEADLESS_MAX_TABS = '1';
  try {
    const t1 = tabOf(await call('open_tab', { url: `${BASE}/page` }));
    assert.ok(t1);
    const before = rows().length;
    const r = await call('open_tab', { url: `${BASE}/page2` });
    assert.ok(!r.isError, text(r));
    assert.deepEqual(realCalls.map(x => [x.tier, x.url]), [['loaded', `${BASE}/page2`]]);
    assert.equal(rows().slice(before).find(x => x.tool === 'open_tab').escalation, 'full');
    assert.equal((await engine()).owns(t1), true);
  } finally { delete process.env.CHROME_BRIDGE_HEADLESS_MAX_TABS; }
});

add('a6d-unavailable', 'no usable browser (CHROME_BRIDGE_HEADLESS_BIN names nothing): the open goes to the user\'s Chrome (loaded stand-in), escalation unavailable, no process started', async () => {
  process.env.CHROME_BRIDGE_HEADLESS_BIN = '/nonexistent/chrome';
  try {
    const pids = browserPids().length;
    const before = rows().length;
    assert.ok(!(await call('open_tab', { url: `${BASE}/page` })).isError);
    assert.deepEqual(realCalls.map(x => x.tier), ['loaded']);
    assert.equal(rows().slice(before).find(x => x.tool === 'open_tab').escalation, 'unavailable');
    assert.equal(browserPids().length, pids);
  } finally { delete process.env.CHROME_BRIDGE_HEADLESS_BIN; }
});

add('a7-gone-id', 'a headless-range id not open here (never opened, or closed): read_page / click / close_tab answer tab_gone, not_sent; B is never called', async () => {
  for (const [name, args] of [['read_page', { tab: 2_000_000_123 }], ['click', { tab: 2_000_000_123, marker: 1 }], ['close_tab', { tab: 2_000_000_124 }],
    ['screenshot', { tab: 2_000_000_125 }]]) {
    const r = await call(name, args);
    assert.ok(r.isError, `${name}: ${text(r)}`);
    assert.equal(r.structuredContent?.error?.code, 'tab_gone', `${name}: ${text(r)}`);
    assert.equal(r.structuredContent?.error?.inputDelivery, 'not_sent');
  }
  assert.deepEqual(bridgeCalls, [], `B was called: ${bridgeCalls.join(', ')}`);
});

add('a8-session-end', 'the session ends (the engine shut down): the browser processes and the profile are gone', async () => {
  const tab = tabOf(await call('open_tab', { url: `${BASE}/page` }));
  assert.ok(tab);
  const e = await engine();
  const dir = e.state().profileDir;
  assert.ok(dir && browserPids().length > 0);
  await e.shutdown('session_end');
  assert.equal(browserPids().length, 0);
  const fs = await import('node:fs');
  assert.equal(fs.existsSync(dir), false);
});

add('a9-manifest', 'the release manifest lists every src/ module src/index.js imports (transitively) and every page script the headless tools load', async () => {
  const fs = await import('node:fs');
  const files = new Set(JSON.parse(fs.readFileSync(new URL('../docs/release/release-manifest.json', import.meta.url), 'utf8')).files);
  const seen = new Set(), todo = ['src/index.js'];
  while (todo.length) {
    const f = todo.pop();
    if (seen.has(f)) continue;
    seen.add(f);
    const src = fs.readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');
    for (const m of src.matchAll(/^\s*import\b[^'"]*['"](\.\/[\w./-]+\.js)['"]/gm)) todo.push(`src/${m[1].slice(2)}`);
  }
  for (const f of seen) assert.ok(files.has(f), `not in the release manifest: ${f}`);
  for (const f of ['src/headless.js', 'src/headless-tools.js', 'src/page/login.js', 'src/page/locate.js', 'src/page/select.js', 'src/page/act.js', 'src/page/block.js', 'src/page/read.js'])
    assert.ok(files.has(f), `not in the release manifest: ${f}`);
});

await run();
