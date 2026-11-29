/* CATALOG1 (docs/catalog1-design.md §1, §6, §9.5): the catalog store. Schema and limits; 0700 / 0600, symlink and foreign
 * modes refused; corrupt and oversized files; entry-level merge under the lock; base_rev conflicts; a stale mark never over a
 * newer verification (and retirement); the .prev copy; and no chosen value or result row ever on disk (a real apply and
 * verify over the rentals fixture, then the whole catalog directory scanned). Private directories only; no browser. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync, writeFileSync, readFileSync, readdirSync, statSync, symlinkSync, chmodSync, mkdirSync, lstatSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createCatalogStore, validateCatalog, catalogKey, stampVerified, stampStale, checkBase, secretName, literalSecret, CATALOG_LIMITS } from '../src/catalog-store.js';
import { harness, seededCatalog, seed } from './site-flow-harness.mjs';

const fresh = () => mkdtempSync(path.join(os.tmpdir(), 'cb-catalog-store-'));
const code = async (p, expected) => { await assert.rejects(p, e => { assert.equal(e.code, expected, e.stack); return true; }); };
const START = 'https://rentals.test/property-for-rent';

test('the seeded catalog validates; every structural and secret rule refuses (catalog_corrupt), a newer format is catalog_format_newer', () => {
  const ok = seededCatalog();
  assert.equal(validateCatalog(structuredClone(ok), 'rentals.test').site, 'rentals.test');
  const bad = mutate => { const c = structuredClone(ok); mutate(c, c.surfaces.rent_search); return () => validateCatalog(c, 'rentals.test'); };
  const corrupt = f => assert.throws(f, e => e.code === 'catalog_corrupt');
  corrupt(bad(c => { c.extra = 1; }));                                                       // closed schema
  corrupt(bad((c, s) => { s.entries.price.chosen = 6137; }));                                // no value key exists
  corrupt(bad((c, s) => { s.entries.property_type.options.landed.label = 'owner@example.test'; }));   // a literal secret
  corrupt(bad((c, s) => { s.entries.price.url.min.param = 'sessionToken'; }));               // a secret parameter name
  corrupt(bad((c, s) => { s.entries.property_type.options.landed.url_value = '12345678'; })); // a long number as a code
  corrupt(bad((c, s) => { s.start_url = 'https://evil.test/property-for-rent'; }));          // start_url off the surface's origin
  corrupt(bad((c, s) => { s.start_url = `${START}?minPrice=6137`; }));                        // a query in start_url
  corrupt(bad((c, s) => { s.match.path = '/property-for-rent?x=1'; }));
  corrupt(bad((c, s) => { s.match.origin = 'https://other.example'; }));                     // not this site's key
  corrupt(bad((c, s) => { s.entries.price.path = ['nowhere']; }));                            // an opener that does not exist
  corrupt(bad((c, s) => { s.entries.price.url = { param: 'minPrice', status: 'verified', checks: [] }; }));   // range needs min/max
  corrupt(bad((c, s) => { s.entries.price.url.min.checks = Array(4).fill({ at: '2026-11-23T03:00:00.000Z', result: 'matched' }); }));
  corrupt(bad((c, s) => { s.entries['Bad Id'] = s.entries.price; }));
  corrupt(bad((c, s) => { for (let i = 0; i < CATALOG_LIMITS.entries + 1; i++) s.entries[`e${i}`] = { label: 'x', kind: 'text' }; }));
  corrupt(bad((c, s) => { const g = s.entries.mrt_stations.groups.dt_downtown_line.options; for (let i = 0; i < 401; i++) g[`s${i}`] = { label: `S${i}` }; }));
  corrupt(bad((c, s) => { s.entries.price.label = 'x'.repeat(161); }));
  corrupt(bad(c => { c.site = 'other.test'; }));
  assert.throws(bad(c => { c.format = 2; }), e => e.code === 'catalog_format_newer');
  assert.equal(secretName('minPrice'), false); assert.equal(secretName('auth_token'), true); assert.equal(secretName('csrf'), true);
  assert.equal(literalSecret('DT3'), false); assert.equal(literalSecret('a.b@c.de'), true);
  assert.equal(catalogKey('https://www.propertyguru.com.sg/property-for-rent'), 'propertyguru.com.sg');
  assert.equal(catalogKey('https://[::1]/'), null, 'an IPv6 host makes no file');
});

test('directory 0700 and file 0600, a .prev copy of the version before; a symlinked or group-readable file, a foreign-mode directory, corrupt JSON and an oversized file are refused', async () => {
  const dir = fresh(), store = createCatalogStore({ dir: path.join(dir, 'catalogs') });
  await seed(store);
  const file = store.fileOf('rentals.test');
  assert.equal(statSync(store.dir).mode & 0o777, 0o700);
  assert.equal(statSync(file).mode & 0o777, 0o600);
  await store.transaction('rentals.test', c => { c.surfaces.rent_search.label = 'Second'; return {}; });
  const prev = JSON.parse(readFileSync(`${file}.prev`, 'utf8'));
  assert.equal(prev.rev, 1); assert.equal((await store.read('rentals.test')).rev, 2);
  assert.equal(statSync(`${file}.prev`).mode & 0o777, 0o600);
  // A symlink in place of the file.
  const other = createCatalogStore({ dir: path.join(dir, 'c2') });
  await seed(other);
  const target = other.fileOf('rentals.test');
  writeFileSync(path.join(dir, 'elsewhere.json'), readFileSync(target));
  const linked = path.join(other.dir, 'linked.test.json');
  symlinkSync(path.join(dir, 'elsewhere.json'), linked);
  await code(other.read('linked.test'), 'catalog_unsafe');
  chmodSync(target, 0o640);
  await code(other.read('rentals.test'), 'catalog_unsafe');
  chmodSync(target, 0o600);
  writeFileSync(target, '{ not json', { mode: 0o600 });
  await code(other.read('rentals.test'), 'catalog_corrupt');
  writeFileSync(target, `${JSON.stringify(seededCatalog())}${' '.repeat(CATALOG_LIMITS.bytes)}`, { mode: 0o600 });
  await code(other.read('rentals.test'), 'catalog_corrupt');
  const loose = path.join(dir, 'loose');
  mkdirSync(loose, { mode: 0o755 }); chmodSync(loose, 0o755);
  await code(createCatalogStore({ dir: loose }).read('rentals.test'), 'catalog_unsafe');
});

test('reads create nothing: no catalogs directory means no catalog (site_route\'s summary is no write); the first write creates it 0700', async () => {
  const dir = path.join(fresh(), 'not-yet'), store = createCatalogStore({ dir });
  assert.equal(await store.read('rentals.test'), null);
  assert.equal(await store.summary('rentals.test'), null);
  assert.deepEqual(await store.list(), []);
  assert.throws(() => statSync(dir), e => e.code === 'ENOENT');
  await seed(store);
  assert.equal(statSync(dir).mode & 0o777, 0o700);
  assert.deepEqual(await store.summary('rentals.test'), { surfaces: ['rent_search'], rev: 1 });
});

test('every write holds the site lock (a PID-verified symlink) while it reads and writes; a write never leaves temporary files', async () => {
  const dir = fresh(), store = createCatalogStore({ dir });
  await seed(store);
  let held = null;
  await store.transaction('rentals.test', c => { held = lstatSync(path.join(dir, '.rentals.test.lock')).isSymbolicLink(); c.surfaces.rent_search.label = 'Locked'; return {}; });
  assert.equal(held, true, 'no lock during the write');
  assert.deepEqual(readdirSync(dir).filter(n => n.endsWith('.tmp') || n.endsWith('.lock')), []);
});

test('entry-level merge: two stores on one directory change different entries at once and both changes stay; the write re-reads inside the lock', async () => {
  const dir = fresh(), a = createCatalogStore({ dir }), b = createCatalogStore({ dir });
  await seed(a);
  await Promise.all([
    ...Array.from({ length: 6 }, (_, i) => a.transaction('rentals.test', c => { c.surfaces.rent_search.entries[`a${i}`] = { label: `A${i}`, kind: 'text' }; return {}; })),
    ...Array.from({ length: 6 }, (_, i) => b.transaction('rentals.test', c => { c.surfaces.rent_search.entries[`b${i}`] = { label: `B${i}`, kind: 'text' }; return {}; })),
  ]);
  const ids = Object.keys((await a.read('rentals.test')).surfaces.rent_search.entries);
  for (let i = 0; i < 6; i++) { assert.ok(ids.includes(`a${i}`), `a${i} lost`); assert.ok(ids.includes(`b${i}`), `b${i} lost`); }
  assert.equal((await a.read('rentals.test')).rev, 13);
});

test('base_rev: replacing an entry someone changed after the caller read it is catalog_conflict; an unchanged one goes through', async () => {
  const dir = fresh(), store = createCatalogStore({ dir });
  const c1 = await seed(store);
  await store.transaction('rentals.test', (c, { rev }) => { c.surfaces.rent_search.entries.price.label = 'Monthly rent'; c.surfaces.rent_search.entries.price.updated_rev = rev; return {}; });
  await code(store.transaction('rentals.test', c => { checkBase(c.surfaces.rent_search.entries.price, c1.rev); return {}; }), 'catalog_conflict');
  await store.transaction('rentals.test', c => { checkBase(c.surfaces.rent_search.entries.bedroom, c1.rev); return {}; });
  // capture with base_rev over the fixture: the same conflict through the tool.
  const h = harness({ dir });
  const tab = await h.pageTab(`${START}?open=filters`);
  await code(h.flow.handle({ action: 'capture', tab, entry: { surface: 'rent_search', base_rev: c1.rev, group: { entry: 'price', anchor: 'Price', within: 'filters_panel' } } }), 'catalog_conflict');
});

test('a stale mark never overrides a newer verification; a verification clears an older stale mark; three marks retire an entry', async () => {
  const node = { verified_at: '2026-11-23T03:10:00.000Z', verified_by: 'url' };
  assert.equal(stampStale(node, '2026-11-23T03:05:00.000Z', 'target_missing'), false);
  assert.equal(node.stale_at, undefined);
  assert.equal(stampStale(node, '2026-11-23T03:20:00.000Z', 'target_missing'), true);
  assert.equal(node.stale_code, 'target_missing');
  assert.equal(stampVerified(node, '2026-11-23T03:30:00.000Z', 'click'), true);
  assert.equal(node.stale_at, undefined); assert.equal(node.verified_by, 'click');
  const n2 = {};
  for (const t of ['04', '05', '06']) stampStale(n2, `2026-11-23T${t}:00:00.000Z`, 'target_ambiguous');
  assert.equal(n2.retired, true); assert.equal(n2.stale_count, 3);
  const n3 = {};
  stampStale(n3, '2026-10-01T00:00:00.000Z', 'scope_missing'); stampStale(n3, '2026-11-02T00:00:00.000Z', 'scope_missing');
  assert.equal(n3.retired, true, 'stale for 30 days retires');
  const dir = fresh(), store = createCatalogStore({ dir });
  await seed(store);
  const r = await store.markStale('rentals.test', 'rent_search', ['bedroom.3', 'nope', 'opener:filters_panel'], 'marked');
  assert.deepEqual(r.marked, ['bedroom.3', 'opener:filters_panel']); assert.deepEqual(r.ignored, ['nope']);
  const c = await store.read('rentals.test');
  assert.equal(c.surfaces.rent_search.entries.bedroom.options['3'].stale_code, 'marked');
});

test('at most 200 site files: a new site past it is catalog_capacity', async () => {
  const dir = fresh(), store = createCatalogStore({ dir });
  await seed(store);
  for (let i = 0; i < 199; i++) writeFileSync(path.join(dir, `filler${i}.test.json`), '{}', { mode: 0o600 });
  await code(store.transaction('newsite.test', c => { c.surfaces = {}; return {}; }), 'catalog_capacity');
  await store.transaction('rentals.test', c => { c.surfaces.rent_search.label = 'still writable'; return {}; });
});

test('no chosen value, verify value, result row or agent contact ever reaches the catalog directory (a real verify and apply over the fixture)', async () => {
  const dir = fresh(), h = harness({ dir });
  await seed(h.catalogs);
  const v = await h.flow.handle({ action: 'verify', url: START, entry: { id: 'price', max: 7013 } });
  assert.equal(v.status, 'completed', JSON.stringify(v));
  const a = await h.flow.handle({ action: 'apply', url: START, nonce: 'store-scan', pages: 3,
    choices: { property_type: 'landed', price: { min: 6137, max: 8291 }, floor_size: { min: 2061 }, mrt_stations: ['dt3'] } });
  assert.equal(a.results.rows_extracted, a.results.site_count, JSON.stringify(a.results).slice(0, 300));
  assert.ok(a.results.rows.length > 0 && a.results.rows.every(r => r.contact?.whatsapp && r.agent_name), 'rows carry the agent and contact');
  const disk = readdirSync(dir).map(n => readFileSync(path.join(dir, n), 'utf8')).join('\n');
  for (const value of ['6137', '8291', '2061', '7013', 'wa.me', '659123', 'Alice Tan', 'Acme Realty', '/listing/', 'S$ 6,', 'Hillview #']) {
    assert.equal(disk.includes(value), false, `"${value}" was written to the catalog directory`);
  }
  assert.deepEqual(readdirSync(dir).sort(), ['rentals.test.json', 'rentals.test.json.prev']);
});
