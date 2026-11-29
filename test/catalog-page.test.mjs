/* CATALOG1 (docs/catalog1-design.md §2.2, §3.3, §5, §9.5): the real injected page script (src/page/catalog.js) on the
 * rentals fixture in jsdom (test/rentals-site.mjs: geometry stubbed only). find / inventory / probe / results / urlstate:
 * same-name "3" of Bedroom and Bathroom told apart by the group anchor; hidden options; aria-pressed; Recent Searches, the
 * account area and credential fields left out; listing cards and every field (the agent's name, agency and contact kept);
 * the count parsed; query keys and values that look secret left out; the two shared blocks verbatim. No browser. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { openRentals, START, CATALOG_SOURCE } from './rentals-site.mjs';

const ROUTINE = await readFile(new URL('../src/page/routine.js', import.meta.url), 'utf8');
const HTML = await readFile(new URL('./fixtures/rentals.html', import.meta.url), 'utf8');
/** A function's whole text at two-space indentation (one line, or up to its closing "  }"). */
function fn(src, name) {
  const start = src.indexOf(`  function ${name}(`);
  assert.ok(start >= 0, name);
  const first = src.slice(start, src.indexOf('\n', start));
  let depth = 0; for (const ch of first) { if (ch === '{') depth++; if (ch === '}') depth--; }
  return depth === 0 ? first : src.slice(start, src.indexOf('\n  }\n', start) + 4);
}
const block = (src, label) => src.slice(src.indexOf(`// -- shared (${label}) begin`), src.indexOf(`// -- shared (${label}) end`));
async function on(url, fnc) { const p = await openRentals(url); try { return await fnc(p); } finally { p.close(); } }

test('the shared blocks are verbatim: v1 helpers equal src/page/routine.js; PAGE8 helpers equal fix/b8-page8 (22fe6ae) by hash', () => {
  const v1 = block(CATALOG_SOURCE, 'routine.js v1');
  for (const name of ['attr', 'normalize', 'hasSecret', 'cleanText', 'inContext', 'visible', 'disabled', 'editable', 'privateField', 'sensitive', 'staticText', 'label', 'role', 'identifier']) {
    assert.ok(v1.includes(fn(ROUTINE, name)), `${name} differs from src/page/routine.js`);
  }
  for (const line of ROUTINE.split('\n').slice(7, 9)) assert.ok(v1.includes(line), `the v1 word lists differ: ${line.slice(0, 60)}`);
  const p8 = block(CATALOG_SOURCE, 'PAGE8 22fe6ae');
  const names = ['testIdOf', 'insideEditable', 'opaque', 'opaqueWithin', 'shadowAncestor', 'unreadable', 'labelRefs', 'touches', 'sourceConcealed', 'nameConcealed', 'credentialAreas'];
  assert.equal(createHash('sha256').update(names.map(n => fn(p8, n)).join('\n')).digest('hex'), '171a0c5740da7006a615dd9bb162c5a101c5cdcccbfb90a89852f4245ca60cfe');
});

test('find: the Bathroom "3" and the Bedroom "3" are told apart only by their group anchor; the opener records the dialog it opened', () => on(`${START}?open=filters`, p => {
  assert.equal(p.run({ mode: 'find', via: '3', within: 'Filters' }).error, 'target_ambiguous');
  const bath = p.run({ mode: 'find', via: '3', within: 'Filters', anchor: 'Bathroom' });
  assert.deepEqual(bath.target, { role: 'button', name: '3' }); assert.deepEqual(bath.state, { pressed: false });
  assert.equal(p.run({ mode: 'find', via: '3', within: 'Filters', anchor: 'Bedroom' }).ok, true);
  assert.equal(p.run({ mode: 'find', via: '3', within: 'Filters', anchor: 'No such group' }).error, 'scope_missing');
  const opener = p.run({ mode: 'find', via: 'Filters', include_hidden: true });
  assert.deepEqual([opener.target, opener.effect], [{ role: 'button', name: 'Filters' }, { dialog: 'Filters' }]);
  assert.equal(p.run({ mode: 'find', via: 'Filters', within: 'Search by MRT/LRT' }).error, 'within_missing');
  assert.doesNotMatch(JSON.stringify(opener), /marker|"x"|"y"|left|top|href|"id"/);
}));

test('inventory: groups by their title, aria-pressed state, accordion openers and apply/clear apart; a collapsed group\'s hidden options with include_hidden only', () => on(`${START}?open=filters`, p => {
  p.w.document.querySelector('#filters fieldset button:nth-of-type(3)').setAttribute('aria-pressed', 'true');
  const inv = p.run({ mode: 'inventory', within: 'Filters' });
  const byAnchor = Object.fromEntries(inv.groups.map(g => [g.anchor, g.controls]));
  assert.deepEqual(Object.keys(byAnchor), ['Property type', 'Price', 'Floor size', 'Bedroom', 'Bathroom', 'Rental type']);
  assert.deepEqual(byAnchor['Property type'].map(c => [c.name, c.state, c.on]), [['Condo', 'pressed', false], ['HDB', 'pressed', false], ['Landed', 'pressed', true]]);
  assert.deepEqual(byAnchor.Price.map(c => [c.role, c.name]), [['textbox', 'Min'], ['textbox', 'Max']]);
  assert.deepEqual(inv.openers, [{ role: 'button', name: 'Distance to MRT', expanded: false }]);
  assert.deepEqual(inv.commits.map(c => c.name), ['Clear', 'Apply']);
  assert.equal(inv.skipped.hidden, 3);
  const hidden = p.run({ mode: 'inventory', within: 'Filters', anchor: 'Distance to MRT', include_hidden: true });
  assert.deepEqual(hidden.groups[0].controls.map(c => [c.name, c.hidden]), [['< 250 m', true], ['< 500 m', true], ['< 1 km', true]]);
  assert.equal(p.run({ mode: 'inventory', within: 'Filters', anchor: 'Distance to MRT' }).groups.length, 0);
  assert.doesNotMatch(JSON.stringify(inv), /private-note-value|value="/);
}));

test('privacy: Recent Searches, the account area, a password field and a "Recently viewed" list are never read; a field\'s typed content never leaves the page', () => on(START, p => {
  const page = p.run({ mode: 'inventory' });
  const names = page.groups.flatMap(g => g.controls.map(c => c.name));
  for (const leak of ['Landed S$ 7,654 - 8,765 · 2,345 sqft', 'Condo near DT3 Hillview', 'Profile', 'Password']) assert.equal(names.includes(leak), false, leak);
  assert.ok(page.skipped.private >= 3, JSON.stringify(page.skipped));
  assert.equal(p.run({ mode: 'find', via: 'Profile' }).error, 'target_missing');
  assert.equal(p.run({ mode: 'find', via: 'Landed S$ 7,654 - 8,765 · 2,345 sqft' }).error, 'target_missing');
  const r = p.run({ mode: 'results', list: { anchor: 'count' }, type_words: [] });
  const all = JSON.stringify(r);
  for (const leak of ['Old viewed home', '11112222', 'owner.fixture@example.test', 'private-note-value', '7,654', 'Recent Searches']) assert.equal(all.includes(leak), false, leak);
}));

test('results: 20 cards of the first page with every field read; the agent\'s name, agency, phone and WhatsApp link kept (digits too); links lose their query; the count and the pager', () => on(`${START}?propertyTypeGroup=L&minPrice=6000&maxPrice=8000`, p => {
  const r = p.run({ mode: 'results', list: { anchor: 'count' }, type_words: ['Condo', 'Landed', 'Semi-Detached House'], max_rows: 200 });
  assert.equal(r.site_count, 21); assert.equal(r.count_in, 'headings'); assert.equal(r.count_word, 'properties');
  assert.equal(r.cards, 20); assert.equal(r.rows.length, 20); assert.equal(r.more, false);
  assert.deepEqual(r.pager, { next: 'present', target: { role: 'link', name: 'Next' } });
  const row = r.rows[0];
  assert.deepEqual({ ...row, text: undefined }, { title: 'Semi-Detached House near Hillview #0', price_text: 'S$ 6,100 /mo', price: 6100, size_sqft: 2000,
    psf: 3.05, bedrooms: 2, bathrooms: 1, mrt: 'DT3 Hillview MRT · 250 m', mrt_m: 250, property_type: 'Semi-Detached House',
    agent_name: 'Alice Tan', agency: 'Acme Realty Pte Ltd', contact: { whatsapp: 'https://wa.me/6591230001', phone: '+6591230001' },
    link: 'https://rentals.test/listing/for-rent-landed-dt3-25000000', text: undefined });
  assert.match(row.text, /\+65 9123 0001/, 'the shown phone number stays in the card text');
  for (const k of ['price', 'size_sqft', 'bedrooms', 'bathrooms', 'mrt', 'agent_name', 'agency', 'contact', 'link']) assert.equal(r.rows.filter(x => x[k] !== undefined).length, 20, k);
  assert.ok(r.rows.every(x => !x.link.includes('?')), 'a link kept its query');
  assert.deepEqual(r.applied.chips, ['Landed', 'S$ 6,000 - 8,000']);
  assert.match(r.applied.title, /^Landed, S\$ 6,000 - 8,000/);
}));

test('results: the count with thousands separators, in a title or in text; no cards: rows null with the region text; probe facts before and after the delayed render', async () => {
  const many = HTML.replace("fmt(hit.length) + ' Properties for Rent'", "'1,234 Properties for Rent'");
  const p = await openRentals(START, { html: many });
  try { assert.equal(p.run({ mode: 'results', list: { anchor: 'count' } }).site_count, 1234); } finally { p.close(); }
  const none = await openRentals(`${START}?roomType=ENTIRE`);
  try {
    const r = none.run({ mode: 'results', list: { anchor: 'count' } });
    assert.equal(r.site_count, 0); assert.equal(r.rows, null); assert.equal(r.why, 'cards_not_found'); assert.match(r.region_text, /0 Properties for Rent/);
  } finally { none.close(); }
  const early = await openRentals(START, { settle: false });
  try {
    const before = early.run({ mode: 'probe' });
    assert.deepEqual([before.busy, before.site_count, before.cards], [true, null, 0]);
    await new Promise(r => setTimeout(r, 80));
    const after = early.run({ mode: 'probe' });
    assert.deepEqual([after.busy, after.site_count, after.cards, after.ready], [false, 44, 20, true]);
    assert.equal(after.first_link, 'https://rentals.test/listing/for-rent-landed-dt3-25000000');
    assert.equal(early.run({ mode: 'probe' }).hash, after.hash, 'a settled page reads the same twice');
  } finally { early.close(); }
});

test('urlstate: only the catalog\'s keys (or, observing, at most 16 plain pairs); a secret-looking key is left out and a secret-looking value is null', () => on(`${START}?propertyTypeGroup=L&session_token=abcdef&minPrice=6000&email=a%40b.example&mrtStations=DT3&mrtStations=DT5`, p => {
  const keys = p.run({ mode: 'urlstate', keys: ['propertyTypeGroup', 'mrtStations'] });
  assert.deepEqual(keys.params, [['propertyTypeGroup', 'L'], ['mrtStations', 'DT3'], ['mrtStations', 'DT5']]);
  const all = p.run({ mode: 'urlstate' });
  assert.deepEqual(all.params, [['propertyTypeGroup', 'L'], ['minPrice', '6000'], ['email', null], ['mrtStations', 'DT3'], ['mrtStations', 'DT5']]);
  assert.equal(all.omitted, 1);
  assert.doesNotMatch(JSON.stringify(all), /abcdef|a@b/);
}));

test('the fixture\'s bot check is the gate\'s (block.js); the fixture drops a `beds` parameter from its own URL', async () => {
  await on(`${START}?challenge=1`, p => { assert.equal(p.block().blocked?.kind, 'forbidden'); });
  await on(`${START}?beds=3&propertyTypeGroup=L`, p => {
    assert.equal(p.url(), `${START}?propertyTypeGroup=L`);
    assert.deepEqual(p.run({ mode: 'urlstate', keys: ['beds', 'propertyTypeGroup'] }).params, [['propertyTypeGroup', 'L']]);
  });
});
