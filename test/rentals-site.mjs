/* CATALOG1: the rentals fixture (test/fixtures/rentals.html) in jsdom, with the real page scripts (src/page/catalog.js,
 * src/page/block.js) evaluated in it as Chrome would evaluate them. Geometry only is stubbed (every element 120×24 unless
 * hidden); the fixture's own script runs (runScripts: 'dangerously': our own file). No browser, no network, no input. */
import { readFile } from 'node:fs/promises';
import { JSDOM } from 'jsdom';

export const ORIGIN = 'https://rentals.test';
export const START = `${ORIGIN}/property-for-rent`;
const HTML = await readFile(new URL('./fixtures/rentals.html', import.meta.url), 'utf8');
export const CATALOG_SOURCE = await readFile(new URL('../src/page/catalog.js', import.meta.url), 'utf8');
const BLOCK_SOURCE = await readFile(new URL('../src/page/block.js', import.meta.url), 'utf8');
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

/** One page of the fixture at `url`; `settle` waits for its delayed render. */
export async function openRentals(url = START, { settle = true, html = HTML, source = CATALOG_SOURCE } = {}) {
  const dom = new JSDOM(html, { url, runScripts: 'dangerously', pretendToBeVisual: true });
  const w = dom.window;
  w.Element.prototype.getBoundingClientRect = function () {
    const zero = this.getAttribute('data-zero') === 'yes';
    return { x: 10, y: 10, left: 10, top: 10, width: zero ? 0 : 120, height: zero ? 0 : 24, right: 130, bottom: 34 };
  };
  w.Element.prototype.getClientRects = function () { const r = this.getBoundingClientRect(); return r.width ? [r] : []; };
  if (settle) await sleep(80);
  return {
    w,
    run: request => JSON.parse(w.eval(source.replaceAll('__CATALOG__', () => JSON.stringify(request)))),
    block: () => JSON.parse(w.eval(BLOCK_SOURCE)),
    url: () => w.location.href,
    close: () => w.close(),
  };
}
