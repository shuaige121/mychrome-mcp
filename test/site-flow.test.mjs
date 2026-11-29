/* CATALOG1 (docs/catalog1-design.md §3–§5, §9.5): src/site-flow.js with a fake adapter over the rentals fixture
 * (test/site-flow-harness.mjs: open = a jsdom page at the URL, read = block.js then the real page script; a virtual clock).
 * Route choice; URL safety; the verify outcomes (matched, zero_results, no_effect, param_dropped, effect_only, rejected);
 * the re-check on apply; completeness (count, pages, rows, dedupe, page / row caps, no_progress, no page parameter);
 * the commit gate; cooling; a block on the URL route never switches to clicks; pacing; nonces, stop, status, TTL, carry. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFile } from 'node:fs/promises';
import { harness, seededCatalog, seed } from './site-flow-harness.mjs';
import { buildUrl, planFlow, validateChoices, completeness, nextLine, FLOW_LIMITS, FlowError } from '../src/site-flow.js';

const START = 'https://rentals.test/property-for-rent';
const HTML = await readFile(new URL('./fixtures/rentals.html', import.meta.url), 'utf8');
const code = async (p, expected) => { await assert.rejects(p, e => { assert.equal(e.code, expected, e.stack); return true; }); };
const opens = h => h.log.filter(x => x[0] === 'open');
/** A call that must answer by itself within `ms` (real time): a hang fails here instead of at the runner's watchdog. */
const bounded = (p, ms, label, onTimeout = () => {}) => Promise.race([p, new Promise((_, reject) => setTimeout(() => {
  onTimeout(); reject(Object.assign(new Error(`${label}: still running after ${ms} ms`), { code: 'hung' }));
}, ms).unref())]);
const apply = (h, nonce, choices, extra = {}) => h.flow.handle({ action: 'apply', url: START, nonce, choices, ...extra });
async function seeded(o = {}, catalog = seededCatalog(o.catalog ?? {})) { const h = harness(o); await seed(h.catalogs, catalog); return h; }

test('route: verified URL parameters only; a click-only or unverified choice is not_applied (partial); none at all stops before anything opens', async () => {
  const h = await seeded();
  const a = await apply(h, 'r1', { property_type: 'landed', price: { min: 6000, max: 8000 }, bedroom: '3', rental_type: 'entire_unit', floor_size: { max: 3000 } });
  assert.equal(a.status, 'partial'); assert.equal(a.route, 'url');
  assert.deepEqual(a.applied.map(x => x.entry), ['property_type', 'price']);
  assert.deepEqual(a.not_applied.map(x => [x.entry, x.reason]), [['bedroom', 'click_only'], ['rental_type', 'url_unverified'], ['floor_size', 'url_unverified']]);
  assert.deepEqual(opens(h).map(x => x[1]), [`${START}?propertyTypeGroup=L&minPrice=6000&maxPrice=8000`]);
  assert.ok(!opens(h).some(x => /roomType|maxSize|beds/.test(x[1])), 'an unverified parameter went into the URL');
  assert.match(a.next, /另有 3 项筛选（bedroom、rental_type、floor_size）这一版不能用网址设置/);
  const n = opens(h).length;
  const c = await apply(h, 'r2', { bedroom: '3', rental_type: 'entire_unit' });
  assert.deepEqual([c.status, c.code, c.inputDelivery, c.results.why_incomplete], ['stopped', 'click_route_unavailable', 'not_sent', 'not_started']);
  assert.equal(opens(h).length, n, 'the click-only call opened a page');
  // Several stations need a verified multi style; one station goes through.
  const m = await apply(h, 'r3', { mrt_stations: ['dt3', 'dt5'] });
  assert.deepEqual(m.not_applied.map(x => x.reason), ['multi_unverified']);
  const one = await apply(h, 'r4', { mrt_stations: ['DT5 Beauty World'] });
  assert.equal(one.status, 'completed'); assert.equal(opens(h).at(-1)[1], `${START}?mrtStations=DT5`);
});

test('choices are checked before anything opens: unknown entries and options, bad ranges, too many values or entries, a commit (stage 1 never commits)', async () => {
  const h = await seeded();
  await code(apply(h, 'c1', { no_such: 'x' }), 'unknown_entry');
  await code(apply(h, 'c2', { property_type: 'castle' }), 'bad_choice');
  await code(apply(h, 'c3', { price: { min: 9000, max: 1000 } }), 'bad_choice');
  await code(apply(h, 'c4', { price: { min: 6000.5 } }), 'bad_choice');
  await code(apply(h, 'c5', { mrt_stations: Array.from({ length: 31 }, (_, i) => `x${i}`) }), 'too_many_values');
  await code(apply(h, 'c6', {}), 'bad_choice');
  await code(apply(h, 'c7', { property_type: 'landed' }, { commit: 'save_search' }), 'commit_not_supported');
  await code(apply(h, 'c8', { property_type: 'landed' }, { commit: 'filters_apply' }), 'commit_not_supported');
  await code(h.flow.handle({ action: 'apply', url: 'https://rentals.test/elsewhere', nonce: 'c9', choices: { property_type: 'landed' } }), 'surface_missing');
  await code(h.flow.handle({ action: 'apply', url: 'https://unknown.test/x', nonce: 'c10', choices: { a: 'b' } }), 'catalog_missing');
  assert.equal(opens(h).length, 0, 'a refused call opened a page');
  const s = seededCatalog().surfaces.rent_search;
  assert.throws(() => validateChoices(s, Object.fromEntries(Array.from({ length: 13 }, (_, i) => [`e${i}`, 'x']))), e => e.code === 'too_many_entries');
});

test('buildUrl: same origin only, no secret-looking parameter name or value; the start URL path plus the verified pairs, in catalog order', () => {
  const s = structuredClone(seededCatalog().surfaces.rent_search);
  assert.equal(buildUrl(s, [['propertyTypeGroup', 'L'], ['minPrice', '6000']]), `${START}?propertyTypeGroup=L&minPrice=6000`);
  assert.throws(() => buildUrl(s, [['sessionToken', 'x']]), e => e.code === 'secret_param');
  assert.throws(() => buildUrl(s, [['q', 'owner@example.test']]), e => e.code === 'literal_secret');
  assert.throws(() => buildUrl(s, [['q', '12345678']]), e => e.code === 'literal_secret');
  assert.throws(() => buildUrl({ ...s, start_url: 'https://evil.test/property-for-rent' }, []), e => e.code === 'cross_origin');
  assert.throws(() => buildUrl({ ...s, start_url: 'https://user:pw@rentals.test/property-for-rent' }, []), e => e.code === 'cross_origin');
  assert.throws(() => buildUrl({ ...s, start_url: `${START}?x=1` }, []), e => e.code === 'cross_origin');
  const plan = planFlow(s, validateChoices(s, { price: { max: 8000 }, property_type: 'hdb' }));
  assert.deepEqual(plan.params, [['maxPrice', '8000'], ['propertyTypeGroup', 'H']]);
});

test('verify: matched needs the parameter kept, the choice shown and a count above zero that differs from the baseline; each other outcome stays unverified; 3 drops in a row: rejected', async () => {
  const cat = seededCatalog();
  const s = cat.surfaces.rent_search;
  s.entries.property_type.url.status = 'unverified'; delete s.entries.property_type.options.landed.verified_by;
  s.entries.property_type.options.hdb.label = 'Public housing';               // the page says "HDB": no evidence
  s.entries.bedroom.url = { param: 'beds', status: 'unverified', checks: [] }; // the fixture drops `beds`
  s.entries.bedroom.options['3'].url_value = '3';
  const h = await seeded({}, cat);
  const v = async entry => h.flow.handle({ action: 'verify', url: START, entry });
  const landed = await v({ id: 'property_type', value: 'landed' });
  assert.deepEqual([landed.result, landed.evidence, landed.url_status, landed.site_count, landed.baseline], ['matched', 'title', 'verified', 30, 44]);
  assert.equal((await v({ id: 'rental_type', value: 'entire_unit' })).result, 'zero_results');
  assert.equal((await h.catalogs.read('rentals.test')).surfaces.rent_search.entries.rental_type.url.status, 'unverified', 'zero results verified a parameter');
  assert.equal((await v({ id: 'price', min: 6000 })).result, 'no_effect');
  assert.equal((await v({ id: 'property_type', value: 'hdb' })).result, 'effect_only');
  for (let i = 0; i < 3; i++) assert.equal((await v({ id: 'bedroom', value: '3' })).result, 'param_dropped');
  const c = await h.catalogs.read('rentals.test');
  assert.equal(c.surfaces.rent_search.entries.bedroom.url.status, 'rejected');
  assert.deepEqual(c.surfaces.rent_search.entries.bedroom.url.checks.map(x => x.result), ['param_dropped', 'param_dropped', 'param_dropped']);
  assert.equal(c.surfaces.rent_search.entries.property_type.options.landed.verified_by, 'url');
  assert.equal(c.surfaces.rent_search.results.baseline.count, 44);
  // A verified page parameter: the same count as the baseline and another first card.
  const page = await v({ id: 'page', value: 2 });
  assert.equal(page.result, 'matched');
});

test('apply re-checks every parameter on its one read: one the page no longer shows goes back to unverified (mismatch) and is not_applied', async () => {
  const cat = seededCatalog();
  cat.surfaces.rent_search.entries.property_type.options.condo.label = 'Condominium living';   // the page shows "Condo"
  const h = await seeded({}, cat);
  const a = await apply(h, 'm1', { property_type: 'condo', price: { max: 9000 } });
  assert.equal(a.status, 'partial');
  assert.deepEqual(a.not_applied, [{ entry: 'property_type', value: 'condo', reason: 'url_check_failed' }]);
  assert.deepEqual(a.applied.map(x => [x.entry, x.check]), [['price', 'title']]);
  const c = await h.catalogs.read('rentals.test');
  assert.equal(c.surfaces.rent_search.entries.property_type.url.status, 'unverified');
  assert.equal(c.surfaces.rent_search.entries.property_type.url.checks.at(-1).result, 'mismatch');
  assert.deepEqual(a.catalog.unverified, ['property_type']);
});

test('completeness: site_count, rows_extracted, pages_read, complete and why_incomplete always; complete only when they match; the next line says how many are missing and how to get them', async () => {
  const h = await seeded();
  const one = await apply(h, 'p1', { property_type: 'landed' });
  assert.deepEqual(Object.keys(one.results).slice(0, 5), ['site_count', 'rows_extracted', 'pages_read', 'complete', 'why_incomplete']);
  assert.deepEqual([one.results.site_count, one.results.rows_extracted, one.results.pages_read, one.results.complete, one.results.why_incomplete], [30, 20, 1, false, 'page_cap']);
  assert.match(one.next, /网站显示 30 套，本次读到 20 套（1 页），还差 10 套：到了 pages 的上限；要全部就用 pages=2 再调用一次/);
  const all = await apply(h, 'p2', { property_type: 'landed' }, { pages: 10 });
  assert.deepEqual([all.results.rows_extracted, all.results.pages_read, all.results.complete, all.results.why_incomplete], [30, 2, true, null]);
  assert.equal(new Set(all.results.rows.map(r => r.link)).size, 30);
  assert.match(all.next, /网站显示 30 套，本次全部读到（30 套，2 页）/);
  assert.equal(all.results.fields_found.contact, 30); assert.equal(all.results.fields_found.agent_name, 30);
  // Without a verified page parameter: one page, why no_page_param (owner rule B), never a click on "Next".
  const h2 = await seeded({ catalog: { page: false } });
  const np = await apply(h2, 'p3', { property_type: 'landed' }, { pages: 5 });
  assert.deepEqual([np.results.rows_extracted, np.results.pages_read, np.results.why_incomplete, np.results.complete], [20, 1, 'no_page_param', false]);
  assert.match(np.next, /还差 10 套：翻页参数（page）还没核实/);
  assert.equal(opens(h2).length, 1);
  // A count the rows do not reach is never complete, whatever the pages say.
  const c = completeness({ siteCount: 144, rows: Array(6).fill({}), pagesRead: 1, stop: null });
  assert.deepEqual([c.complete, c.why_incomplete], [false, 'no_next']);
  assert.match(nextLine({ results: c }), /网站显示 144 套，本次读到 6 套（1 页），还差 138 套/);
  assert.deepEqual(completeness({ siteCount: null, rows: [{}], pagesRead: 1 }).why_incomplete, 'count_unknown');
  assert.deepEqual(completeness({ siteCount: 2, rows: [{}, {}, {}], pagesRead: 1 }).why_incomplete, 'extra_rows');
  assert.equal(completeness({ siteCount: 3, rows: [{}, {}, {}], pagesRead: 1 }).complete, true);
});

test('pages: rows deduplicated by link across pages; the page cap and the row cap hold; the same page twice stops (no_progress)', async () => {
  const overlap = HTML.replace('from = (page - 1) * 20', 'from = (page - 1) * 15');
  const h = await seeded({ html: overlap });
  const d = await apply(h, 'd1', { property_type: 'landed' }, { pages: 3 });
  assert.deepEqual([d.results.rows_extracted, d.results.complete], [30, true], JSON.stringify(d.results).slice(0, 200));
  assert.equal(new Set(d.results.rows.map(r => r.link)).size, d.results.rows.length);
  const hc = await seeded({ limits: { ...FLOW_LIMITS, pages: 2 } });
  const capped = await apply(hc, 'd2', {}, {}).catch(e => e);
  assert.equal(capped.code, 'bad_choice');
  const cap = await hc.flow.handle({ action: 'apply', url: START, nonce: 'd3', choices: { price: { min: 0 } }, pages: 50 });
  assert.deepEqual([cap.results.site_count, cap.results.pages_read, cap.results.rows_extracted, cap.results.why_incomplete], [44, 2, 40, 'page_cap']);
  const hr = await seeded({ limits: { ...FLOW_LIMITS, rows: 25 } });
  const rows = await hr.flow.handle({ action: 'apply', url: START, nonce: 'd4', choices: { price: { min: 0 } }, pages: 3 });
  assert.deepEqual([rows.results.rows_extracted, rows.results.why_incomplete], [25, 'row_cap']);
  const stuck = HTML.replace("page = num('page') || 1", 'page = 1');
  const hs = await seeded({ html: stuck });
  const s = await hs.flow.handle({ action: 'apply', url: START, nonce: 'd5', choices: { price: { min: 0 } }, pages: 3 });
  assert.deepEqual([s.results.pages_read, s.results.rows_extracted, s.results.why_incomplete], [2, 20, 'no_progress']);
});

test('a bot check or 403 on the URL route stops there (site_blocked): no click route, no further page, the rows read so far kept, wait_for_user named', async () => {
  let blockAfter = Infinity;
  const h = await seeded({ onOpen: async () => { if (--blockAfter < 0) throw new FlowError('site_blocked'); } });
  const first = await apply(h, 'b0', { property_type: 'landed' });
  assert.equal(first.status, 'completed');
  const hb = await seeded({ html: HTML.replace("if (q.get('challenge') === '1')", "if (true)") });
  const b = await apply(hb, 'b1', { property_type: 'landed' }, { pages: 3 });
  assert.deepEqual([b.status, b.code, b.route, b.inputDelivery], ['stopped', 'site_blocked', 'url', 'sent']);
  assert.equal(opens(hb).length, 1, 'opened again after the block');
  assert.match(b.next, /wait_for_user/); assert.match(b.next, /没有换成点击路线/);
  // Blocked on page 2: page 1's rows stay in the reply.
  const h2 = await seeded();
  let n = 0;
  h2.adapter.open = (open => async url => { if (++n === 2) throw Object.assign(new FlowError('site_blocked'), { inputDelivery: 'not_sent' }); return open(url); })(h2.adapter.open);
  const p2 = await apply(h2, 'b2', { property_type: 'landed' }, { pages: 3 });
  assert.deepEqual([p2.status, p2.code, p2.results.rows_extracted, p2.results.why_incomplete, p2.results.complete], ['stopped', 'site_blocked', 20, 'stopped', false]);
  assert.equal(p2.results.rows.length, 20);
});

test('cooling: within 16 minutes of a blocked sighting apply and verify refuse (site_cooling, nothing opened); pacing keeps opens 5 s apart and verify at 10 per 10 minutes', async () => {
  const h = await seeded({ cooling: 7 * 60_000 });
  await assert.rejects(apply(h, 'k1', { property_type: 'landed' }), e => e.code === 'site_cooling' && e.detail.minutes === 7);
  await code(h.flow.handle({ action: 'verify', url: START, entry: { id: 'price', max: 8000 } }), 'site_cooling');
  assert.equal(opens(h).length, 0);
  const p = await seeded();
  await apply(p, 'k2', { property_type: 'landed' }, { pages: 2 });
  await apply(p, 'k3', { property_type: 'condo' });
  const times = opens(p).map(x => x[2]);
  for (let i = 1; i < times.length; i++) assert.ok(times[i] - times[i - 1] >= 5000, `opens ${i - 1}→${i} ${times[i] - times[i - 1]} ms apart`);
  const q = await seeded();
  // The first verify opens the baseline and its URL; the baseline is then cached (one day): 9 verifies = 10 opens.
  for (let i = 0; i < 9; i++) await q.flow.handle({ action: 'verify', url: START, entry: { id: 'price', max: 7000 + i } });
  assert.equal(opens(q).length, 10);
  const over = await q.flow.handle({ action: 'verify', url: START, entry: { id: 'price', max: 6500 } });
  assert.deepEqual([over.status, over.code, over.inputDelivery], ['stopped', 'verify_quota', 'not_sent']);
  assert.equal(opens(q).length, 10, 'the eleventh verify open happened');
  q.clock.advance(10 * 60_000);
  assert.equal((await q.flow.handle({ action: 'verify', url: START, entry: { id: 'price', max: 6500 } })).status, 'completed');
});

test('nonces: the same intent returns the same run without opening again; another intent under that nonce is nonce_conflict; status by nonce; rows expire after 15 minutes; a busy runner refuses a second flow', async () => {
  const h = await seeded();
  const a = await apply(h, 'n1', { property_type: 'landed' });
  const n = opens(h).length;
  assert.deepEqual(await apply(h, 'n1', { property_type: 'landed' }), a);
  assert.equal(opens(h).length, n);
  await code(apply(h, 'n1', { property_type: 'hdb' }), 'nonce_conflict');
  assert.equal((await h.flow.handle({ action: 'status', nonce: 'n1' })).results.rows.length, 20);
  h.clock.advance(FLOW_LIMITS.resultTtlMs + 1);
  const late = await h.flow.handle({ action: 'status', nonce: 'n1' });
  assert.equal(late.rows_expired, true); assert.equal(late.results.rows, undefined); assert.equal(late.results.rows_extracted, 20);
  await code(h.flow.handle({ action: 'status', nonce: 'never' }), 'run_not_found');
  let release;
  const gate = new Promise(r => { release = r; });
  const hb = await seeded({ onOpen: () => gate });
  const first = apply(hb, 'busy-1', { property_type: 'landed' });
  await new Promise(r => setTimeout(r, 20));
  await code(bounded(apply(hb, 'busy-2', { property_type: 'condo' }), 3000, 'a second flow'), 'flow_busy');
  assert.equal((await hb.flow.handle({ action: 'status', nonce: 'busy-1' })).status, 'running');
  release(); assert.equal((await first).status, 'completed');
});

test('stop: a running apply is cancelled at its next step (cancelled, not a success); a hot-swap carry crosses finite receipts only, never rows', async () => {
  let release;
  const gate = new Promise(r => { release = r; });
  const h = await seeded({ onOpen: () => gate });
  const run = apply(h, 's1', { property_type: 'landed' }, { pages: 3 });
  await new Promise(r => setTimeout(r, 20));
  h.flow.handle({ action: 'stop', nonce: 's1' });
  release();
  const r = await run;
  assert.deepEqual([r.status, r.code], ['cancelled', 'cancelled']);
  const carry = h.flow.runner.exportCarry();
  assert.equal(carry.entries.length, 1);
  assert.doesNotMatch(JSON.stringify(carry), /"rows"|"title"|https?:\/\/|"text"|"next"/);
  const h2 = await seeded();
  assert.equal(h2.flow.runner.importCarry(carry), 1);
  const after = await h2.flow.handle({ action: 'status', nonce: 's1' });
  assert.deepEqual([after.status, after.rows_expired], ['cancelled', true]);
  assert.throws(() => h2.flow.runner.importCarry({ version: 1, entries: [{ nonce: 'x', signature: 'a'.repeat(64), receipt: { status: 'completed', results: { rows: [{}] } } }] }), e => e.code === 'flow_busy' || e.code === 'invalid_request');
  const h3 = await seeded();
  assert.throws(() => h3.flow.runner.importCarry({ version: 1, entries: [{ nonce: 'x', signature: 'a'.repeat(64), receipt: { status: 'completed', results: { site_count: 1, rows_extracted: 1, pages_read: 1, complete: true, why_incomplete: null, rows: [{ title: 'leak' }] } } }] }), e => e.code === 'invalid_request');
});

test('a page that never settles: the wait has one deadline (wait_timeout) and the tab is named; a page that answers but shows no count is read anyway (count_unknown / cards_not_found)', async () => {
  const busy = HTML.replace("document.getElementById('main').setAttribute('aria-busy', 'false');", '');
  const h = await seeded({ html: busy });
  const r = await bounded(apply(h, 't1', { property_type: 'landed' }), 20_000, 'a wait on a page that never settles',
    () => { try { h.flow.handle({ action: 'stop', nonce: 't1' }); } catch {} });
  assert.deepEqual([r.status, r.code], ['stopped', 'wait_timeout']);
  assert.ok(Number.isSafeInteger(r.tab)); assert.match(r.next, /read_page 标签/);
  const nocount = HTML.replace("fmt(hit.length) + ' Properties for Rent'", "'Rental homes'");
  const h2 = await seeded({ html: nocount });
  const r2 = await apply(h2, 't2', { property_type: 'landed' });
  assert.deepEqual([r2.status, r2.results.site_count, r2.results.why_incomplete, r2.results.complete], ['completed', null, 'count_unknown', false]);
  assert.match(r2.next, /总数没有读到/);
});

test('capture builds a catalog from an explore pass over the fixture (openers, entries, commits, URL mapping, results), never from a private area; mark marks stale', async () => {
  const h = harness();
  const t1 = await h.pageTab(`${START}?open=filters`);
  const c1 = await h.flow.handle({ action: 'capture', tab: t1, entry: { surface: 'rent_search', label: 'Rent', opener: { id: 'filters_panel', via: 'Filters' }, inventory: { include_hidden: true } } });
  assert.deepEqual(c1.captured.openers, ['filters_panel', 'grp_distance_to_mrt']);
  assert.deepEqual(c1.captured.commits, ['filters_panel_clear', 'filters_panel_apply']);
  const cat = await h.catalogs.read('rentals.test');
  const s = cat.surfaces.rent_search;
  assert.deepEqual(Object.keys(s.entries), ['property_type', 'price', 'floor_size', 'bedroom', 'bathroom', 'rental_type', 'distance_to_mrt']);
  assert.deepEqual(s.entries.distance_to_mrt.path, ['filters_panel', 'grp_distance_to_mrt']);
  assert.equal(s.entries.price.kind, 'range'); assert.equal(s.entries.bedroom.semantics, 'unknown');
  assert.equal(s.entries.bedroom.scope.anchor, 'Bedroom'); assert.equal(s.entries.bathroom.scope.anchor, 'Bathroom');
  assert.equal(s.openers.filters_panel.effect.dialog, 'Filters');
  assert.equal(s.commits.filters_panel_apply.class, 'apply');
  const t2 = await h.pageTab(`${START}?open=mrt`);
  await h.flow.handle({ action: 'capture', tab: t2, entry: { surface: 'rent_search', opener: { id: 'mrt_modal', via: 'Search by MRT/LRT' }, inventory: { entry: 'mrt_stations', label: 'MRT/LRT stations', include_hidden: true } } });
  const t3 = await h.pageTab(`${START}?propertyTypeGroup=L&mrtStations=DT3&session=abc123`);
  const obs = await h.flow.handle({ action: 'capture', tab: t3, entry: { surface: 'rent_search', url_observe: true, results: true } });
  assert.deepEqual(obs.params, [['propertyTypeGroup', 'L'], ['mrtStations', 'DT3']]);
  assert.equal(obs.results.site_count, 6); assert.equal(obs.results.sample_rows.length, 2);
  await code(h.flow.handle({ action: 'capture', tab: t3, entry: { surface: 'rent_search', url: { property_type: { param: 'auth_token' } } } }), 'secret_param');
  await h.flow.handle({ action: 'capture', tab: t3, entry: { surface: 'rent_search', url: { property_type: { param: 'propertyTypeGroup', values: { landed: 'L' } }, mrt_stations: { param: 'mrtStations', value_rule: 'label_code' }, page: { param: 'page' } } } });
  const c = (await h.catalogs.read('rentals.test')).surfaces.rent_search;
  assert.equal(c.entries.mrt_stations.groups.dt_downtown_line.options.dt3.label, 'DT3 Hillview');
  assert.equal(c.entries.mrt_stations.label, 'MRT/LRT stations');
  assert.equal(c.entries.mrt_stations.groups.dt_downtown_line.select_all.label, 'All Downtown Line Stations');
  assert.equal(c.entries.property_type.url.status, 'unverified'); assert.equal(c.entries.property_type.options.landed.url_value, 'L');
  assert.deepEqual(c.results.count, { in: 'headings', words: ['properties'] }); assert.equal(c.results.pager.url.status, 'unverified');
  const disk = JSON.stringify(await h.catalogs.read('rentals.test'));
  for (const leak of ['Recent Searches', '7,654', 'Profile', 'abc123', 'private-note-value', 'Alice Tan', 'wa.me']) assert.equal(disk.includes(leak), false, leak);
  const m = await h.flow.handle({ action: 'mark', url: START, stale: ['bedroom.3', 'missing.x'] });
  assert.deepEqual([m.marked, m.ignored], [['bedroom.3'], ['missing.x']]);
  await code(h.flow.handle({ action: 'capture', tab: await h.pageTab('https://rentals.test/elsewhere'), entry: { surface: 'rent_search', results: true } }), 'wrong_surface');
  const none = await h.flow.handle({ action: 'catalog', url: 'https://unknown.test/' });
  assert.equal(none.status, 'none'); assert.ok(none.explore.length >= 5);
  const listed = await h.flow.handle({ action: 'catalog', url: START });
  assert.ok(listed.surfaces[0].entries.some(l => l.startsWith('mrt_stations · multi(≤30) · 2 groups, 29 options')));
  assert.equal(listed.usage.length, 6);
});
