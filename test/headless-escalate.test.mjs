#!/usr/bin/env node
/* HEADLESS2 HL3 (docs/headless2-design.md §8 "HL3 验收"): what a headless page turns out to need, decided by the server.
 * Blocks (403, 429, a Cloudflare title) → blocked evidence, the site's 16-minute cool-down (FASTPATH2's store, via
 * headless), the tab closed, site_cooling; after 16 minutes the site opens with real input (takeover); real input blocked
 * too → the stop sentence. Logins (401, a redirect to /login, a short page with a password box) → the requested URL in
 * the user's Chrome (loaded) in the same call, login_required on the requested site only. After an action: the URL the
 * page was going to, the fields not carried over, nothing replayed. A link to a listed site is stopped before it is sent
 * and opened there; a cooling target is not. A long article with a 登录 link is not a login. HLESC_CASE=<name>[,…]. */
import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, readFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { page, BASE, idx, S, IL, call, text, rows, tabOf, bridgeCalls, realCalls, tierCalls, engine, runner, hits, hitsOf, evidence,
  cooldownFile, peek, refusingBridge } from './headless-harness.mjs';

page('/403', ({ html }) => html('<!doctype html><title>Forbidden</title><h1>Access denied</h1>' + '<p>long text </p>'.repeat(400), 403));
page('/429', ({ html }) => html('<!doctype html><title>Too Many Requests</title><h1>Slow down</h1>', 429));
page('/cf', ({ html }) => html('<!doctype html><title>Just a moment...</title><p>Checking your browser before accessing.</p>'));
page('/ok', ({ html }) => html('<!doctype html><title>Fine</title><h1>Fine page</h1><p>content</p>'));
page('/401', ({ html }) => html('<!doctype html><title>Unauthorized</title><p>log in first</p>', 401));
page('/needlogin', ({ res }) => { res.writeHead(302, { location: '/login?next=%2Fa' }); res.end(); });
page('/login', ({ html }) => html('<!doctype html><title>Sign in</title><form><input name="u"><input type="password" name="p"><button>Sign in</button></form>'));
page('/shortpw', ({ html }) => html('<!doctype html><title>Members</title><p>Members area</p><form><input type="password" name="p"><button>Go</button></form>'));
page('/article', ({ html }) => html('<!doctype html><title>A long article</title><header><a href="/login">登录</a></header><h1>Story</h1>' +
  '<p>Lorem ipsum dolor sit amet, consectetur adipiscing elit, sed do eiusmod tempor incididunt ut labore. </p>'.repeat(80)));
page('/form', ({ html }) => html(`<!doctype html><title>Order form</title><h1>Order</h1>
  <form method="post" action="/submit"><label>Name <input name="name"></label> <label>City <input name="city"></label>
  <button type="submit">Send order</button></form>`));
page('/submit', ({ res }) => { res.writeHead(302, { location: '/login?next=%2Fsubmit' }); res.end(); });
page('/linkpage', ({ html }) => html(`<!doctype html><title>Links</title><h1>Links</h1><p><a id="go" href="/listed">to the listed site</a></p>`));
page('/redir-listed', ({ res }) => { res.writeHead(302, { location: '/listed' }); res.end(); });
page('/later-cf', ({ html }) => html('<!doctype html><title>Fine at first</title><h1>Fine at first</h1><script>setTimeout(function () { document.title = "Just a moment..."; document.body.innerHTML = "<p>Checking your browser before accessing.</p>"; }, 1200);</script>'));
page('/listed', ({ html }) => html('<!doctype html><title>Listed</title><p>should never be fetched by the headless browser</p>'));

const { add, run } = runner('headless-escalate (HL3)', 'HLESC_CASE');
const MIN = 60_000;
const keyOf = () => '127.0.0.1';
const coolRec = () => { try { return JSON.parse(readFileSync(cooldownFile(), 'utf8')).sites[keyOf()]; } catch { return null; } };

for (const [name, p, want] of [['b1-403', '/403', /HTTP 403/], ['b1-429', '/429', /HTTP 429/], ['b1-cf', '/cf', /Cloudflare|人机|检查/]]) {
  add(name, `${p}: site_cooling, blocked evidence, the cool-down via headless (16 minutes), the tab closed, no real-Chrome open, B never called`, async () => {
    const before = rows().length;
    const r = await call('open_tab', { url: `${BASE}${p}` });
    const t = text(r);
    assert.ok(r.isError, t);
    assert.equal(r.structuredContent?.error?.code, 'site_cooling', t);
    assert.equal(r.structuredContent?.error?.inputDelivery, 'not_sent');
    assert.match(t, want);
    assert.match(t, /16 分钟/); assert.match(t, /后台标签已关闭/);
    assert.ok(evidence()[keyOf()]?.blocked, JSON.stringify(evidence()));
    const rec = coolRec();
    assert.equal(rec?.via, 'headless'); assert.equal(rec.until - rec.at, 16 * MIN);
    assert.equal((await engine()).tabIds().length, 0, 'the headless tab is closed');
    assert.deepEqual(realCalls, []); assert.deepEqual(bridgeCalls, []);
    const row = rows().slice(before).find(x => x.tool === 'open_tab');
    assert.deepEqual([row.ok, row.code, row.escalation, row.tierServed], [false, 'site_cooling', 'blocked', 'headless']);
  });
}

add('b2-cooling-then-takeover', 'while cooling, open_tab of the site: site_cooling, not_sent, the minutes left; at +16 minutes the tier sees blocked evidence and the takeover stand-in opens it once; real input blocked then: the stop sentence', async () => {
  let now = Date.now();
  idx.__inputLaneForTests({ now: () => now });
  await call('open_tab', { url: `${BASE}/403` });
  now += 5 * MIN;
  const r = await call('open_tab', { url: `${BASE}/ok` });
  assert.ok(r.isError); assert.equal(r.structuredContent?.error?.code, 'site_cooling', text(r));
  assert.equal(r.structuredContent?.error?.inputDelivery, 'not_sent');
  assert.match(text(r), /约 11 分钟/, text(r));
  assert.deepEqual(realCalls, []);
  now += 11 * MIN + 1000;
  tierCalls.length = 0;
  const r2 = await call('open_tab', { url: `${BASE}/ok` });
  assert.ok(!r2.isError, text(r2));
  assert.ok(tierCalls.some(c => c.evidence?.blocked), JSON.stringify(tierCalls));
  assert.deepEqual(realCalls.map(c => c.tier), ['takeover']);
  assert.equal((await engine()).tabIds().length, 0, 'no headless tab for a blocked site');
  // Real input blocked there too: a read of a real Chrome tab on the site meets a human check (siteGate's stop): the usual
  // site_blocked words, then the stop sentence; noted once in the store (realBlockedAt).
  const { BridgeError } = await import('../src/bridge.js');
  const real = { tabId: 55, windowId: 7, chromePid: 42, url: `${BASE}/ok`, title: 'Fine', tabActive: true, minimized: false, bounds: { left: 0, top: 0, width: 800, height: 600 } };
  const fake = refusingBridge();
  Object.assign(fake, { pageDialog: async () => ({ ok: true, known: true, open: false }),
    pageScript: async n => `/*${n}*/0`,
    evalInPage: async () => ({ ok: true, gate: { blocked: { kind: 'captcha', vendor: '', evidence: 'fixture check' } }, gateOnly: false, target: real, bounds: real.bounds }) });
  idx.__setBridgeForTests(fake);
  try {
    const g = await call('read_page', { tab: 55 });
    assert.equal(g.structuredContent?.error?.code, 'site_blocked', text(g));
    assert.match(text(g), /后台和真实键鼠下都被拦了：停下，告诉用户；不要换工具/);
  } finally { idx.__setBridgeForTests(refusingBridge()); idx.__blocksForTests().clear(); }
  assert.ok(Number.isSafeInteger(JSON.parse(readFileSync(cooldownFile(), 'utf8')).sites[keyOf()].realBlockedAt));
});

add('b2-takeover-block-no-cooling', 'a block met in takeover (blocked evidence, no headless cool-down): the next open of the site is not refused (the cool-down is read from the headless record, never from blocked.at)', async () => {
  const store = (await import('../src/site-route.js')).createEvidenceStore({ file: () => (S.settingsPath && path.join(path.dirname(S.settingsPath()), 'site-evidence.json')) });
  assert.equal(store.record(keyOf(), 'blocked'), true);
  const r = await call('open_tab', { url: `${BASE}/ok` });
  assert.ok(!r.isError, text(r));
  assert.deepEqual(realCalls.map(c => c.tier), ['takeover']);
  assert.equal(__hlStop(), '', 'no stop sentence without a headless block');
});
const __hlStop = () => idx.__hlStopLineForTests(`${BASE}/ok`);

add('b3-evidence-unwritable', 'the settings folder cannot be written: the block is still refused for 16 minutes by the in-memory cool-down', async () => {
  const dir = path.dirname(S.settingsPath());
  mkdirSync(dir, { recursive: true });
  chmodSync(dir, 0o500);
  try {
    const r = await call('open_tab', { url: `${BASE}/403` });
    assert.equal(r.structuredContent?.error?.code, 'site_cooling', text(r));
    assert.equal(existsSync(cooldownFile()), false);
    const r2 = await call('open_tab', { url: `${BASE}/ok` });
    assert.equal(r2.structuredContent?.error?.code, 'site_cooling', text(r2));
    assert.deepEqual(realCalls, []);
  } finally { chmodSync(dir, 0o700); }
});

for (const [name, p] of [['b4-401', '/401'], ['b4-redirect', '/needlogin'], ['b4-password', '/shortpw']]) {
  add(name, `${p}: the loaded stand-in opens the REQUESTED URL once, the receipt names the new tab and the closed headless tab, login_required on the requested site only, the row says loaded from headless`, async () => {
    const before = rows().length;
    const r = await call('open_tab', { url: `${BASE}${p}` });
    const t = text(r);
    assert.ok(!r.isError, t);
    assert.deepEqual(realCalls.map(c => [c.tier, c.url]), [['loaded', `${BASE}${p}`]]);
    assert.match(t, new RegExp(`tab=${realCalls[0].tabId}`)); assert.match(t, /后台标签 tab=20\d{8} 已关闭/); assert.match(t, /要登录/);
    assert.deepEqual(Object.keys(evidence()), [keyOf()]);
    assert.ok(evidence()[keyOf()].login_required && !evidence()[keyOf()].blocked);
    assert.equal((await engine()).tabIds().length, 0);
    const row = rows().slice(before).find(x => x.tool === 'open_tab');
    assert.deepEqual([row.escalation, row.tierFrom, row.tier], ['login', 'headless', 'headless']);
    assert.deepEqual(bridgeCalls, []);
    // The old id now says where it went.
    const old = Number(/后台标签 tab=(20\d{8})/.exec(t)[1]);
    const g = await call('read_page', { tab: old });
    assert.equal(g.structuredContent?.error?.code, 'tab_gone'); assert.match(text(g), new RegExp(`已由 tab=${realCalls[0].tabId} 代替`));
  });
}

add('b5-after-action-login', 'two fields typed, then a submit that redirects to /login: the loaded stand-in opens the URL before the redirect (/submit); the receipt says 2 fields were not carried over; the server saw exactly one POST', async () => {
  const tab = tabOf(await call('open_tab', { url: `${BASE}/form` }));
  const read = text(await call('read_page', { tab, full: true }));
  const marker = label => Number(new RegExp(`\\[(\\d+)\\][^\\n]*${label}`).exec(read)?.[1]);
  const name = marker('Name'), city = marker('City'), send = marker('Send order');
  assert.ok(name && city && send, read);
  assert.ok(!(await call('type_text', { tab, marker: name, text: 'Ada' })).isError);
  assert.ok(!(await call('type_text', { tab, marker: city, text: 'Paris' })).isError);
  const r = await call('click', { tab, marker: send });
  const t = text(r);
  assert.ok(!r.isError, t);
  assert.deepEqual(realCalls.map(c => [c.tier, c.url]), [['loaded', `${BASE}/submit`]]);
  assert.match(t, /2 个字段没有带过去/, t);
  assert.match(t, /要求登录/);
  assert.equal(hitsOf('/submit', 'POST'), 1);
  assert.equal(hitsOf('/submit', 'GET'), 0, 'no GET replay by the headless browser');
  assert.deepEqual(Object.keys(evidence()), [keyOf()]);
  assert.deepEqual(bridgeCalls, []);
});

add('b6-policy-link', 'a link to a listed site: the request is stopped before it is sent (the server never sees /listed), the page stays, the takeover stand-in opens the target; with the target cooling: no open, site_cooling words', async () => {
  const tab = tabOf(await call('open_tab', { url: `${BASE}/linkpage` }));
  const read = text(await call('read_page', { tab, full: true }));
  const go = Number(/\[(\d+)\][^\n]*listed/.exec(read)?.[1]);
  const before = rows().length;
  const t0 = Date.now();
  const r = await call('click', { tab, marker: go });
  const t = text(r);
  assert.ok(!r.isError, t);
  assert.ok(Date.now() - t0 < 8000, `the stopped link took ${Date.now() - t0} ms (a stopped navigation must not wait for a load)`);
  assert.equal(hitsOf('/listed'), 0, 'the listed URL reached the server');
  assert.deepEqual(realCalls.map(c => [c.tier, c.url]), [['takeover', `${BASE}/listed`]]);
  assert.match(t, /仍停在原页面/);
  assert.equal((await peek(tab, 'return { ok: true, href: location.href };')).href, `${BASE}/linkpage`);
  assert.equal(rows().slice(before).find(x => x.tool === 'click')?.escalation, 'policy');
  // The target cooling: nothing opened.
  realCalls.length = 0;
  (await import('../src/index.js')).__inputLaneForTests({}).cooldown.start(keyOf(), 1, { via: 'headless' });
  const r2 = await call('click', { tab, marker: go });
  assert.ok(!r2.isError, text(r2));
  assert.match(text(r2), /冷却中（site_cooling）/);
  assert.deepEqual(realCalls, []);
  assert.equal(hitsOf('/listed'), 0);
  assert.deepEqual(bridgeCalls, []);
});

add('b6b-policy-redirect-at-open', 'open_tab whose page redirects to a listed site: the redirect is stopped before it is sent, the headless tab closes, the takeover stand-in opens the listed URL', async () => {
  const r = await call('open_tab', { url: `${BASE}/redir-listed` });
  assert.ok(!r.isError, text(r));
  assert.equal(hitsOf('/listed'), 0);
  assert.deepEqual(realCalls.map(c => [c.tier, c.url]), [['takeover', `${BASE}/listed`]]);
  assert.equal((await engine()).tabIds().length, 0);
  assert.deepEqual(bridgeCalls, []);
});

add('b10-challenge-later', 'a page that turns into a human check after it loaded: read_page answers site_cooling, closes the tab, records no BLOCKS entry and calls no B', async () => {
  const tab = tabOf(await call('open_tab', { url: `${BASE}/later-cf` }));
  assert.ok(tab);
  await new Promise(r => setTimeout(r, 1800));
  const r = await call('read_page', { tab });
  assert.equal(r.structuredContent?.error?.code, 'site_cooling', text(r));
  assert.equal((await engine()).owns(tab), false);
  assert.equal(idx.__blocksForTests().size, 0);
  assert.equal(coolRec()?.via, 'headless');
  assert.deepEqual(bridgeCalls, []);
});

add('b7-article-not-login', 'a long article with a 登录 link and no password box: served headless, no escalation, no evidence', async () => {
  const r = await call('open_tab', { url: `${BASE}/article` });
  assert.ok(!r.isError, text(r));
  assert.match(text(r), /已在后台打开 tab=20/);
  assert.deepEqual(realCalls, []);
  assert.deepEqual(evidence(), {});
});

add('b8-private-dns', 'a public name that answers from a private address (DNS pointing inside): the tab closes, navigation_blocked, nothing opened', async () => {
  await idx.__headlessForTests({ engineOpts: { profileRoot: (await idx.__headlessForTests({})).HL.engineOpts.profileRoot, privateHost: h => h === '127.0.0.1' } });
  const r = await call('open_tab', { url: `${BASE.replace('127.0.0.1', 'localhost')}/ok` });
  assert.equal(r.structuredContent?.error?.code, 'navigation_blocked', text(r));
  assert.equal((await engine()).tabIds().length, 0);
  assert.deepEqual(realCalls, []);
});

add('b9-cooling-not-repeat-blocked', 'site_cooling is never counted by the repeat breaker: four headless blocks in a row (each a new cool-down, as four different sites would be) all answer site_cooling, and refused opens during a cool-down too (never repeat_blocked)', async () => {
  const fs = await import('node:fs');
  for (let i = 0; i < 4; i++) {
    fs.rmSync(cooldownFile(), { force: true });   // as a different site: no cool-down and no evidence yet
    fs.rmSync((await import('./headless-harness.mjs')).evidenceFile(), { force: true });
    const r = await call('open_tab', { url: `${BASE}/403` });
    assert.equal(r.structuredContent?.error?.code, 'site_cooling', `block ${i}: ${text(r)}`);
    assert.match(text(r), /拒绝了后台访问/, `block ${i}`);
  }
  for (let i = 0; i < 4; i++) {
    const r = await call('open_tab', { url: `${BASE}/ok` });
    assert.equal(r.structuredContent?.error?.code, 'site_cooling', `${i}: ${text(r)}`);
  }
});

await run();
