/* CATALOG1: a fake site_flow adapter over the rentals fixture (test/rentals-site.mjs): open = a new jsdom page at the URL,
 * read = block.js then src/page/catalog.js in it (as the gated eval), close = window.close. A virtual clock: waits advance
 * it (and yield a little real time so the fixture's delayed render runs). No browser, no input, no network. */
import { mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openRentals } from './rentals-site.mjs';
import { createCatalogStore } from '../src/catalog-store.js';
import { createSiteFlow, FlowError } from '../src/site-flow.js';

export function harness({ dir = mkdtempSync(path.join(os.tmpdir(), 'cb-flow-')), cooling = 0, html, source, limits, onRead, onOpen, store } = {}) {
  let t = Date.parse('2026-11-23T03:00:00Z'), next = 100;
  const tabs = new Map(), log = [];
  const clock = { now: () => t, advance: ms => { t += ms; } };
  const catalogs = store ?? createCatalogStore({ dir, now: clock.now });
  const adapter = {
    catalogs,
    cooling: () => (typeof cooling === 'function' ? cooling() : cooling),
    admit: async () => {},
    owns: async tab => tabs.has(tab),
    async open(url) {
      log.push(['open', url, t]);
      await onOpen?.(url);
      const tab = next++;
      tabs.set(tab, openRentals(url, { settle: false, ...(html ? { html } : {}), ...(source ? { source } : {}) }));
      return { tab };
    },
    async read(tab, request) {
      const p = await tabs.get(tab);
      if (!p) throw new FlowError('no_such_tab');
      log.push(['read', tab, request.mode]);
      await onRead?.(tab, request, p);
      const gate = p.block();
      if (gate.blocked) throw Object.assign(new FlowError('site_blocked'), { inputDelivery: 'not_sent' });
      const r = p.run(request);
      if (!r.ok) throw new FlowError(r.error);
      return r;
    },
    async close(tab) { log.push(['close', tab]); const p = await tabs.get(tab); p?.close(); tabs.delete(tab); return true; },
    check() {}, finish: async () => { log.push(['finish']); },
  };
  const wait = async ms => { t += ms; await new Promise(r => setTimeout(r, Math.min(ms, 15))); };
  const flow = createSiteFlow({ adapter, now: clock.now, wait, ...(limits ? { limits } : {}) });
  return { flow, adapter, catalogs, clock, log, tabs, dir,
    pageTab: async url => { const tab = next++; tabs.set(tab, openRentals(url)); await tabs.get(tab); return tab; } };
}

/** A catalog for the fixture as an explore pass would leave it (the site's labels and codes only; no chosen value):
 * property_type (propertyTypeGroup, landed/condo/hdb verified), price (minPrice / maxPrice verified), floor_size (minSize
 * verified, maxSize unverified), bedroom (click only), rental_type (roomType unverified: zero results), mrt_stations
 * (mrtStations, label_code, one value verified; several: repeat, unverified), page (verified unless `page: false`). */
export function seededCatalog({ page = true, site = 'rentals.test', origin = 'https://rentals.test', at = '2026-11-23T03:00:00.000Z' } = {}) {
  const opt = (label, extra = {}) => ({ label, target: { role: 'button', name: label }, state: 'pressed', seen_at: at, ...extra });
  const verified = { verified_at: at, verified_by: 'url' };
  const url = (param, status = 'verified', extra = {}) => ({ param, status, checks: status === 'verified' ? [{ at, result: 'matched' }] : [], ...(status === 'verified' ? { evidence: 'title', checked_at: at, verified_at: at } : {}), ...extra });
  const stations = {};
  for (const [id, label] of [['dt3', 'DT3 Hillview'], ['dt5', 'DT5 Beauty World'], ['dt6', 'DT6 King Albert Park'], ['dt9', 'DT9 Botanic Gardens']]) stations[id] = { label, target: { role: 'checkbox', name: label }, state: 'checked', seen_at: at };
  return { format: 1, site, rev: 1, created_at: at, updated_at: at, surfaces: { rent_search: {
    label: 'Property for rent', match: { origin, path: '/property-for-rent' }, start_url: `${origin}/property-for-rent`,
    openers: { filters_panel: { target: { role: 'button', name: 'Filters' }, effect: { dialog: 'Filters' }, seen_at: at },
      mrt_modal: { target: { role: 'button', name: 'Search by MRT/LRT' }, effect: { dialog: 'Search by MRT/LRT' }, seen_at: at } },
    entries: {
      property_type: { label: 'Property type', kind: 'single', path: ['filters_panel'], scope: { anchor: 'Property type', within: 'filters_panel' }, apply: 'filters_apply',
        options: { condo: opt('Condo', { url_value: 'N', ...verified }), hdb: opt('HDB', { url_value: 'H', ...verified }), landed: opt('Landed', { url_value: 'L', ...verified }) },
        url: url('propertyTypeGroup') },
      price: { label: 'Price', kind: 'range', format: 'integer', unit: 'SGD per month', path: ['filters_panel'], scope: { anchor: 'Price' },
        min: { target: { role: 'textbox', name: 'Min' }, input: 'type_replace' }, max: { target: { role: 'textbox', name: 'Max' }, input: 'type_replace' },
        url: { min: url('minPrice'), max: url('maxPrice') } },
      floor_size: { label: 'Floor size', kind: 'range', format: 'integer', unit: 'sqft', path: ['filters_panel'], scope: { anchor: 'Floor size' },
        min: { target: { role: 'textbox', name: 'Min' } }, max: { target: { role: 'textbox', name: 'Max' } },
        url: { min: url('minSize'), max: url('maxSize', 'unverified') } },
      bedroom: { label: 'Bedroom', kind: 'single', semantics: 'unknown', path: ['filters_panel'], scope: { anchor: 'Bedroom' },
        options: { studio: opt('Studio'), 1: opt('1'), 2: opt('2'), 3: opt('3'), 4: opt('4'), '5_plus': opt('5+') }, url: null },
      bathroom: { label: 'Bathroom', kind: 'single', semantics: 'unknown', path: ['filters_panel'], scope: { anchor: 'Bathroom' },
        options: { 1: opt('1'), 2: opt('2'), 3: opt('3') }, url: null },
      rental_type: { label: 'Rental type', kind: 'single', path: ['filters_panel'], scope: { anchor: 'Rental type' },
        options: { any: opt('Any'), entire_unit: opt('Entire Unit', { url_value: 'ENTIRE' }), room_only: opt('Room Only') },
        url: { param: 'roomType', status: 'unverified', checks: [{ at, result: 'zero_results' }] } },
      mrt_stations: { label: 'MRT/LRT stations', kind: 'multi', max_choose: 30, path: ['mrt_modal'], scope: { within: 'mrt_modal' },
        groups: { dt_downtown_line: { label: 'DT Downtown Line', options: stations } },
        url: url('mrtStations', 'verified', { value_rule: 'label_code', multi: 'unverified', multi_style: 'repeat' }) },
    },
    commits: { filters_apply: { within: 'filters_panel', target: { role: 'button', name: 'Apply' }, class: 'apply' },
      save_search: { target: { role: 'button', name: 'Save Search' }, class: 'commit' } },
    results: { count: { in: 'headings', words: ['properties'] }, list: { anchor: 'count', per_page: 20 }, applied: { in: 'title' },
      pager: { next: { role: 'link', name: 'Next' }, ...(page ? { url: url('page') } : {}) } },
  } } };
}
/** Write a catalog into a store as one transaction (the store's own validation applies). */
export async function seed(store, catalog = seededCatalog()) {
  await store.transaction(catalog.site, c => { Object.assign(c, structuredClone({ ...catalog, rev: c.rev })); return {}; });
  return store.read(catalog.site);
}
