#!/usr/bin/env node
/* HEADLESS2 HL4 (docs/headless2-design.md §8 "HL4 验收"): the input tools on a headless tab, through the real MCP server.
 * Every event is the headless browser's own CDP input (trusted); B throws on every call and is counted. Fixture pages are
 * this file's own (the design names test/fixtures pages; equivalent minimal pages here keep the counters in the page's main
 * world, read back with one Runtime.evaluate). HLIN_CASE=<name>[,…] runs those cases. */
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { page, BASE, idx, call, text, rows, tabOf, bridgeCalls, realCalls, engine, runner, hitsOf, mainWorld, peek, setOcr, tmp } from './headless-harness.mjs';

page('/trusted', ({ html }) => html(`<!doctype html><title>Trusted</title><h1>Recorder</h1><button id="b" style="width:200px;height:60px">Record me</button>
  <script>window.__log = []; ['pointerdown','pointerup','mousedown','mouseup','click'].forEach(function (t) {
    document.getElementById('b').addEventListener(t, function (e) { window.__log.push([t, e.isTrusted]); }); });</script>`));
page('/typing', ({ html }) => html(`<!doctype html><title>Typing</title><h1>Search</h1>
  <form action="/typed" method="get"><label>Query <input id="q" name="q"></label></form>`));
page('/short', ({ html }) => html(`<!doctype html><title>Short</title><h1>Short</h1>
  <form action="/typed" method="get"><label>Code <input id="c" name="c" maxlength="3"></label></form>`));
page('/typed', ({ html }) => html('<!doctype html><title>Typed</title><p>got it</p>'));
page('/select', ({ html }) => html(`<!doctype html><title>Select</title><h1>Pick</h1><label>Fruit <select id="s">
  <option>Apple</option><option>Banana</option><option>Cherry</option></select></label>`));
page('/covered', ({ html }) => html(`<!doctype html><title>Covered</title><h1>Covered</h1>
  <button id="under" onclick="window.__n=(window.__n||0)+1">Under the layer</button>
  <div style="position:fixed;inset:0;background:rgba(0,0,0,.4);z-index:10"></div>`));
page('/confirm', ({ html }) => html(`<!doctype html><title>confirm-wait</title><h1>Confirm</h1>
  <button id="c" onclick="document.title = 'confirm-' + confirm('Proceed?')">Ask</button>`));
page('/popup', ({ html }) => html('<!doctype html><title>Opener</title><h1>Opener</h1><a id="p" target="_blank" href="/page2">open new window</a>'));
page('/page2', ({ html }) => html('<!doctype html><title>Page Two</title><p>two</p>'));
page('/upload', ({ html }) => html(`<!doctype html><title>Upload</title><h1>Upload</h1><label>File <input type="file" id="f"></label>
  <input type="file" id="hidden" style="display:none"><button id="pick" onclick="document.getElementById('hidden').click()">Choose a file</button>`));
page('/shot', ({ html }) => html(`<!doctype html><title>Shot</title>
  <button id="big" style="font-size:32px;width:300px;height:80px;margin:40px" onclick="window.__n=(window.__n||0)+1">PRESS ME</button>
  <div style="height:3000px">tall</div>`));
page('/keys', ({ html }) => html(`<!doctype html><title>Keys</title><h1>Keys</h1><input id="k" aria-label="Keys field">
  <a id="h" href="#" onmouseover="window.__hover=(window.__hover||0)+1">hover me</a>
  <script>window.__keys=[]; document.getElementById('k').addEventListener('keydown', function (e) { window.__keys.push([e.key, e.isTrusted]); });</script>`));
page('/wait', ({ html }) => html('<!doctype html><title>Wait page</title><h1>Waiting</h1>'));

const { add, run } = runner('headless-input (HL4)', 'HLIN_CASE');
async function openRead(p) {
  const tab = tabOf(await call('open_tab', { url: `${BASE}${p}` }));
  assert.ok(tab, p);
  const read = text(await call('read_page', { tab, full: true }));
  return { tab, read };
}
const markerOf = (read, label) => { const m = new RegExp(`\\[(\\d+)\\][^\\n]*${label}`).exec(read); assert.ok(m, `no marker for ${label}:\n${read}`); return Number(m[1]); };

add('c1-trusted-click', 'click: the pointer / mouse / click sequence the page records is all isTrusted; B never called; the row says headless', async () => {
  const { tab, read } = await openRead('/trusted');
  const r = await call('click', { tab, marker: markerOf(read, 'Record me') });
  assert.ok(!r.isError, text(r));
  const log = await mainWorld(tab, 'JSON.stringify(window.__log)');
  const got = JSON.parse(log);
  assert.deepEqual(got.map(x => x[0]), ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click'], log);
  assert.ok(got.every(x => x[1] === true), log);
  assert.equal(rows().filter(x => x.tool === 'click').at(-1).tierServed, 'headless');
  assert.deepEqual(bridgeCalls, []);
});

add('c2-type-submit', 'type_text 中英文混合 (with an accent): two read-backs agree, submit sends the form exactly once', async () => {
  const { tab, read } = await openRead('/typing');
  const want = 'héllo 你好 World 42';
  const typed0 = hitsOf('/typed');
  const r = await call('type_text', { tab, marker: markerOf(read, 'Query'), text: want, submit: true });
  assert.ok(!r.isError, text(r));
  assert.match(text(r), /两次读回一致/); assert.match(text(r), /已按 Enter 提交/);
  assert.equal(hitsOf('/typed') - typed0, 1);
  const u = await peek(tab, 'return { ok: true, href: location.href };');
  assert.equal(new URL(u.href).searchParams.get('q'), want);
  assert.deepEqual(bridgeCalls, []);
});

add('c2b-replace', 'type_text replace: the field holds exactly the new text', async () => {
  const { tab, read } = await openRead('/typing');
  const m = markerOf(read, 'Query');
  assert.ok(!(await call('type_text', { tab, marker: m, text: 'first text' })).isError);
  const r = await call('type_text', { tab, marker: m, text: 'second', replace: true });
  assert.ok(!r.isError, text(r));
  assert.equal(await mainWorld(tab, 'document.getElementById("q").value'), 'second');
});

add('c2c-unconfirmed', 'type_text into a field that keeps only 3 characters: input_unconfirmed (sent, never re-sent) and submit is NOT pressed', async () => {
  const { tab, read } = await openRead('/short');
  const typed0 = hitsOf('/typed');
  const r = await call('type_text', { tab, marker: markerOf(read, 'Code'), text: 'abcdef', submit: true });
  assert.ok(r.isError, text(r));
  assert.equal(r.structuredContent?.error?.code, 'input_unconfirmed', text(r));
  assert.equal(r.structuredContent?.error?.inputDelivery, 'sent');
  assert.equal(hitsOf('/typed') - typed0, 0, 'submitted an unconfirmed text');
});

add('c3-select', 'select_option on a native <select>: chosen and checked; no dialog event on the page (no menu in headless)', async () => {
  const { tab, read } = await openRead('/select');
  const r = await call('select_option', { tab, marker: markerOf(read, 'select \\| Apple'), option: 'Banana' });
  assert.ok(!r.isError, text(r));
  assert.match(text(r), /已选「Banana」/);
  assert.match(text(r), /键入选中/, 'chosen by the type-ahead keys, not the script fallback');
  assert.equal(await mainWorld(tab, 'document.getElementById("s").value'), 'Banana');
  assert.equal((await engine()).tabInfo(tab).dialog, null);
  assert.deepEqual(bridgeCalls, []);
});

add('c4-covered', 'a covered target: target_covered, not_sent, the page counter unchanged (no click sent)', async () => {
  const { tab, read } = await openRead('/covered');
  const r = await call('click', { tab, marker: markerOf(read, 'Under the layer') });
  assert.ok(r.isError, text(r));
  assert.equal(r.structuredContent?.error?.code, 'target_covered', text(r));
  assert.equal(r.structuredContent?.error?.inputDelivery, 'not_sent');
  assert.equal(await mainWorld(tab, 'window.__n || 0'), 0);
});

add('c5-confirm', 'a click that opens confirm(): the call answers within 1 s naming the dialog; answer_dialog OK: the page gets true', async () => {
  const { tab, read } = await openRead('/confirm');
  const t0 = Date.now();
  const r = await call('click', { tab, marker: markerOf(read, 'Ask') });
  const ms = Date.now() - t0;
  assert.ok(!r.isError, text(r));
  assert.ok(ms < 1000, `took ${ms} ms`);
  assert.match(text(r), /对话框/); assert.match(text(r), /Proceed\?/);
  const blocked = await call('read_page', { tab });
  assert.equal(blocked.structuredContent?.error?.code, 'page_dialog', text(blocked));
  const a = await call('answer_dialog', { tab, button: 'OK' });
  assert.ok(!a.isError, text(a));
  const title = await mainWorld(tab, 'document.title');
  assert.equal(title, 'confirm-true');
  assert.deepEqual(bridgeCalls, []);
});

add('c6-popup', 'a target=_blank link: the new headless tab is in the ledger (from the clicked tab) and the receipt names its id', async () => {
  const { tab, read } = await openRead('/popup');
  const r = await call('click', { tab, marker: markerOf(read, 'open new window') });
  assert.ok(!r.isError, text(r));
  const m = /新的后台标签 tab=(20\d{8})/.exec(text(r));
  assert.ok(m, text(r));
  const pop = Number(m[1]);
  assert.ok(pop !== tab && (await engine()).owns(pop));
  const e = idx.__ledgerForTests().get(pop);
  assert.equal(e?.from, tab); assert.equal(e?.tier, 'headless');
  const rr = await call('read_page', { tab: pop, full: true });
  assert.match(text(rr), /two/);
});

add('c7-upload', 'upload_file to a file input, and through a button that opens the chooser: the page reads the file name back; no macOS panel', async () => {
  const file = path.join(tmp, 'hl-upload.txt');
  writeFileSync(file, 'hello');
  const { tab, read } = await openRead('/upload');
  const r = await call('upload_file', { tab, marker: markerOf(read, 'File'), path: file });
  assert.ok(!r.isError, text(r));
  assert.match(text(r), /hl-upload\.txt/);
  assert.equal(await mainWorld(tab, 'document.getElementById("f").files[0].name'), 'hl-upload.txt');
  const r2 = await call('upload_file', { tab, marker: markerOf(read, 'Choose a file'), path: file });
  assert.equal(await mainWorld(tab, 'document.getElementById("hidden").files.length'), 1, text(r2));
  assert.deepEqual(bridgeCalls, []);
});

add('c8-screenshot-click-at', 'screenshot (OCR stand-in) then click_at by text id hits the button; after a scroll the same click_at is refused (screenshot_changed)', async () => {
  const { tab } = await openRead('/shot');
  setOcr(async () => {
    const b = await peek(tab, 'var r = document.getElementById("big").getBoundingClientRect(); return { ok: true, x: r.x, y: r.y, w: r.width, h: r.height };');
    return [{ text: 'PRESS ME', x: b.x, y: b.y, w: b.w, h: b.h, conf: 1 }];
  });
  const s = await call('screenshot', { tab });
  assert.ok(!s.isError, text(s));
  assert.match(text(s), /t1 \(\d+,\d+\) PRESS ME/);
  const c = await call('click_at', { tab, text_id: 't1' });
  assert.ok(!c.isError, text(c));
  assert.equal(await mainWorld(tab, 'window.__n || 0'), 1);
  await call('screenshot', { tab });
  const sc = await call('scroll', { tab, direction: 'down' });
  assert.ok(!sc.isError, text(sc)); assert.match(text(sc), /→/);
  const c2 = await call('click_at', { tab, text_id: 't1' });
  assert.equal(c2.structuredContent?.error?.code, 'screenshot_changed', text(c2));
  assert.equal(await mainWorld(tab, 'window.__n || 0'), 1);
  const img = await call('screenshot', { tab, image: true });
  assert.ok((img.content || []).some(x => x.type === 'image' && x.data.length > 100));
  assert.deepEqual(bridgeCalls, []);
});

add('c9-wait-for-user', 'wait_for_user (no field) on a headless tab: the loaded stand-in opens its current URL once and the wait goes on in the new tab; with a field: only the re-open, no wait', async () => {
  const { tab } = await openRead('/wait');
  const r = await call('wait_for_user', { tab, reason: 'please look' });
  assert.ok(!r.isError, text(r));
  assert.deepEqual(realCalls.map(c => [c.tier, c.url ?? c.tab]), [['loaded', `${BASE}/wait`], ['wait', realCalls[0].tabId]]);
  assert.equal((await engine()).owns(tab), false);
  realCalls.length = 0;
  const { tab: t2 } = await openRead('/wait');
  const r2 = await call('wait_for_user', { tab: t2, field: 1, reason: 'type it' });
  assert.ok(!r2.isError, text(r2));
  assert.deepEqual(realCalls.map(c => c.tier), ['loaded']);
  assert.match(text(r2), /先 read_page\(tab=\d+\)/);
  assert.deepEqual(bridgeCalls, []);
});

add('c10-keys-hover', 'press_key sends trusted keys to the focused field; hover moves the pointer onto a marker without clicking', async () => {
  const { tab, read } = await openRead('/keys');
  assert.ok(!(await call('type_text', { tab, marker: markerOf(read, 'Keys field'), text: 'ab' })).isError);
  const k = await call('press_key', { tab, key: 'backspace', times: 2 });
  assert.ok(!k.isError, text(k));
  assert.equal(await mainWorld(tab, 'document.getElementById("k").value'), '');
  const keys = JSON.parse(await mainWorld(tab, 'JSON.stringify(window.__keys)'));
  assert.ok(keys.filter(x => x[0] === 'Backspace').length === 2 && keys.every(x => x[1] === true), JSON.stringify(keys));
  const h = await call('hover', { tab, marker: markerOf(read, 'hover me') });
  assert.ok(!h.isError, text(h));
  assert.ok(await mainWorld(tab, 'window.__hover || 0') >= 1);
  assert.deepEqual(bridgeCalls, []);
});

await run();
