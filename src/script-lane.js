/**
 * FASTPATH2: one script-lane action (select_option / type_text) through an injected evaluator, behind the human-check
 * gate (src/page/block.js) in the same evaluation, then a second read-back `readGapMs` later. Backend-agnostic: nothing
 * here knows Apple Events, a window or a JavaScript world (docs/fastpath2-design.md §3).
 *
 * The evaluator contract:
 *   script(name, vars) → Promise<string>   the source of src/page/<name>.js with __VAR__ placeholders filled with
 *                                          JSON literals (bridge.js pageScript does exactly this).
 *   evaluate(source)   → Promise<object>   runs the source (one expression returning a JSON string) in the tab and
 *                                          resolves the parsed object; it may add `target: {url}` (the tab's URL as the
 *                                          backend sees it). It rejects on anything else (no answer within its own
 *                                          deadline, the tab gone, a non-JSON result). A rejection of the acting
 *                                          evaluation means delivery unknown: never re-sent; of a building step: not sent.
 *
 * Outcomes (the caller maps them; nothing here retries):
 *   not_delivered {target}         the page script refused the target before any write (or could not be built)
 *   gate_unknown                   block.js gave no valid verdict: nothing read, nothing written
 *   blocked {gate, delivered}      a human check / 403 / 429 page: before the write (delivered false) or at the read-back
 *   unknown {error}                the acting evaluation failed: it may or may not have written
 *   already {text, index}          select: the option was already chosen; nothing written
 *   done {verified, first, second, urlBefore, urlAfter, …}   written; verified = both read-backs hold the written value
 */
export const READ_GAP_MS = 150;

/** read_page's strict gate (index.js gatedPageScript), as a string: block.js first; only a valid "no human needed" runs inner. */
export function gateWrap(block, inner) {
  return `(function () {\nvar gate = null;\ntry { gate = JSON.parse(${block}); } catch (e) {}\n` +
    'if (!gate || typeof gate !== \'object\' || gate.error || gate.blocked === undefined || typeof gate.blocked !== \'object\') ' +
    'return JSON.stringify({ ok: true, gateOnly: true, gate: null });\n' +
    'if (gate.blocked) return JSON.stringify({ ok: true, gateOnly: true, gate: gate });\n' +
    `return (${inner});\n})()`;
}

const urlOf = r => (r && typeof r === 'object' && r.target && typeof r.target.url === 'string' ? r.target.url
  : r && typeof r.href === 'string' ? r.href : null);

export async function runScriptAction({ tool, request, evaluator, sleep = ms => new Promise(r => setTimeout(r, ms)), readGapMs = READ_GAP_MS }) {
  const expr = async (name, vars) => String(await evaluator.script(name, vars)).trim().replace(/;$/, '');
  const build = async (mode, extra = {}) => gateWrap(await expr('block'), await expr('act', { ACT: { ...request, ...extra, tool, mode } }));
  let source;
  try { source = await build('act'); } catch (error) { return { outcome: 'not_delivered', target: 'script_unavailable', error }; }
  let first;
  try { first = await evaluator.evaluate(source); } catch (error) { return { outcome: 'unknown', error }; }
  if (!first || typeof first !== 'object') return { outcome: 'unknown', error: null };
  const urlBefore = urlOf(first);
  if (first.gateOnly === true) {
    return first.gate && typeof first.gate === 'object' && first.gate.blocked
      ? { outcome: 'blocked', gate: first.gate, delivered: false, url: urlBefore } : { outcome: 'gate_unknown', url: urlBefore };
  }
  if (first.acted !== true) {
    if (first.already === true) return { outcome: 'already', text: first.text, index: first.index, url: urlBefore };
    return { outcome: 'not_delivered', target: typeof first.refuse === 'string' ? first.refuse : 'target_unknown', url: urlBefore };
  }
  // Written. From here on nothing is ever sent again: only reads.
  if (first.unread === true) return { outcome: 'done', verified: false, first, second: null, urlBefore, urlAfter: null };
  await sleep(readGapMs);
  let second = null;
  try {
    second = await evaluator.evaluate(await build('read', { index: first.index ?? null, expect: first.expect ?? null }));
  } catch { second = null; }
  if (second && second.gateOnly === true && second.gate && typeof second.gate === 'object' && second.gate.blocked) {
    return { outcome: 'blocked', gate: second.gate, delivered: true, url: urlOf(second) || urlBefore, first };
  }
  const valid = second && typeof second === 'object' && second.gateOnly !== true && second.acted === true;
  return { outcome: 'done', verified: first.matches === true && !!valid && second.matches === true, first, second: valid ? second : null,
    urlBefore, urlAfter: valid ? urlOf(second) : null };
}
