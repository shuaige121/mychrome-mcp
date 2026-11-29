/* CATALOG1 (docs/catalog1-design.md §6.1, §9.5): two processes write different entries of one site's catalog at the same
 * time (each write re-reads under the PID-verified lock and changes only its own entry): every change of both stays. A
 * reader without the lock, polling all the while, never sees half a file (each read parses and validates). Private dir. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { spawn } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createCatalogStore } from '../src/catalog-store.js';
import { seed } from './site-flow-harness.mjs';

const N = 25;
const storeUrl = new URL('../src/catalog-store.js', import.meta.url).href;
function writer(dir, prefix) {
  const source = `const { createCatalogStore } = await import(${JSON.stringify(storeUrl)});
    const store = createCatalogStore({ dir: ${JSON.stringify(dir)} });
    for (let i = 0; i < ${N}; i++) await store.transaction('rentals.test', c => {
      c.surfaces.rent_search.entries['${prefix}' + i] = { label: '${prefix.toUpperCase()} ' + i, kind: 'text' };
      return {};
    });
    process.stdout.write('done');`;
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['--input-type=module', '-e', source], { stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '', err = '';
    child.stdout.on('data', d => { out += d; }); child.stderr.on('data', d => { err += d; });
    child.on('error', reject);
    child.on('exit', code => (code === 0 && out === 'done' ? resolve() : reject(new Error(`writer ${prefix} exit ${code}: ${err.slice(-400)}`))));
  });
}

test('two writer processes, different entries, at once: all 50 entries stay; a lock-free reader never reads half a file', async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'cb-catalog-conc-'));
  const store = createCatalogStore({ dir });
  await seed(store);
  let reads = 0, done = false, readError = null;
  const reader = (async () => {
    while (!done) {
      try { const c = await store.read('rentals.test'); assert.ok(c && c.surfaces.rent_search); reads++; }
      catch (e) { readError = e; return; }
      await new Promise(r => setImmediate(r));
    }
  })();
  try { await Promise.all([writer(dir, 'a'), writer(dir, 'b')]); }
  finally { done = true; await reader; }
  assert.equal(readError, null, `a read failed: ${readError?.code ?? readError}`);
  assert.ok(reads > 5, `only ${reads} reads happened during the writes`);
  const entries = (await store.read('rentals.test')).surfaces.rent_search.entries;
  const missing = [];
  for (const p of ['a', 'b']) for (let i = 0; i < N; i++) if (!entries[`${p}${i}`]) missing.push(`${p}${i}`);
  assert.deepEqual(missing, [], 'entries lost between the two writers');
  assert.equal((await store.read('rentals.test')).rev, 1 + 2 * N);
});
