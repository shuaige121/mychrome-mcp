/**
 * Which other browser tools this user already has (owner, 2026-10-07: "look for Playwright, Codex in
 * Chrome, Claude in Chrome first, and make yourself the fallback"). Read-only, local files only:
 * the MCP client configs, Chrome's extension folders, Playwright's install. Nothing leaves the Mac.
 * The result shapes the server's instructions (src/index.js): use these first, MyChrome last, except for the page the
 * user has open or their own Chrome (MyChrome first).
 */
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/** Chrome Web Store id of Claude in Chrome (https://chromewebstore.google.com/detail/fcoeoabgfenejglbffodgkkbkcdhcgfn). */
export const CLAUDE_IN_CHROME_ID = 'fcoeoabgfenejglbffodgkkbkcdhcgfn';
/** "ChatGPT — Control your browser with ChatGPT" (OpenAI; what ChatGPT and Codex use to drive Chrome), Web Store id, checked 2026-10-07. */
export const CHATGPT_EXTENSION_ID = 'hehggadaopoacecdllhhajmbjkdcmajg';

/** TEXT7: the one registry of MyChrome tools that send real input and of those that only read. The one-at-a-time sentence
 * below names exactly these; src/index.js gives the read-only ones readOnlyHint (and no tool any other annotation). */
export const INPUT_TOOL_NAMES = Object.freeze(['click', 'click_at', 'type_text', 'press_key', 'select_option', 'scroll', 'hover',
  'upload_file', 'open_tab', 'close_tab', 'answer_dialog', 'site_flow']);
export const READ_ONLY_TOOL_NAMES = Object.freeze(['list_tabs', 'read_page', 'screenshot']);
export const TOOL_REGISTRY = Object.freeze({ input: INPUT_TOOL_NAMES, readOnly: READ_ONLY_TOOL_NAMES });

const read = (p) => { try { return readFileSync(p, 'utf8'); } catch { return ''; } };
const list = (p) => { try { return readdirSync(p); } catch { return []; } };

/** MCP servers named in the MCP clients' configs (Claude Code global and per project, Claude Desktop, Cursor, VS Code, Codex), as text to search. */
function mcpConfigs(home) {
  const found = [];
  const add = (servers, where) => {
    for (const [name, s] of Object.entries(servers || {})) found.push({ where, text: `${name} ${s?.command || ''} ${(Array.isArray(s?.args) ? s.args : []).join(' ')} ${s?.url || ''}` });
  };
  const json = (rel) => { try { return JSON.parse(read(path.join(home, rel)) || 'null'); } catch { return null; } };
  const cc = json('.claude.json');
  if (cc) {
    add(cc.mcpServers, 'Claude Code');
    for (const p of Object.values(cc.projects || {})) add(p?.mcpServers, 'Claude Code');
  }
  add(json('Library/Application Support/Claude/claude_desktop_config.json')?.mcpServers, 'Claude Desktop');
  add(json('.cursor/mcp.json')?.mcpServers, 'Cursor');
  add(json('Library/Application Support/Code/User/mcp.json')?.servers, 'VS Code');
  const codex = read(path.join(home, '.codex', 'config.toml'));
  // [mcp_servers.<name>] blocks, each up to the next table header
  for (const m of codex.matchAll(/^\[mcp_servers\.([^\]]+)\]([\s\S]*?)(?=^\[|$(?![\s\S]))/gm)) found.push({ where: 'Codex', text: `${m[1]} ${m[2]}` });
  return found;
}

/** Extension names in every Chrome profile: [{id, name}] (names resolved from _locales when the manifest uses __MSG_…__). */
function chromeExtensions(home) {
  const root = path.join(home, 'Library', 'Application Support', 'Google', 'Chrome');
  const out = [];
  for (const prof of list(root)) {
    const ext = path.join(root, prof, 'Extensions');
    for (const id of list(ext)) {
      const vers = list(path.join(ext, id)).filter(v => !v.startsWith('.'));
      const dir = vers.length ? path.join(ext, id, vers.sort().at(-1)) : null;
      let name = '';
      if (dir) {
        try {
          const man = JSON.parse(read(path.join(dir, 'manifest.json')) || '{}');
          name = man.name || '';
          const msg = name.match(/^__MSG_(.+)__$/);
          if (msg) {
            const loc = man.default_locale || 'en';
            const msgs = JSON.parse(read(path.join(dir, '_locales', loc, 'messages.json')) || '{}');
            const k = Object.keys(msgs).find(x => x.toLowerCase() === msg[1].toLowerCase());
            name = k ? msgs[k].message : name;
          }
        } catch {}
      }
      out.push({ id, name, profile: prof });
    }
  }
  return out;
}

/**
 * @param {{home?: string, execPath?: string}} o  (tests pass a fake home)
 * @returns {{playwrightMcp: string[], playwrightExtension: boolean, devtoolsMcp: string[], playwrightLib: boolean, claudeInChrome: boolean, codexExtension: boolean}}
 *   the *Mcp arrays name the clients whose config has the server (e.g. ["Claude Code", "Codex"])
 */
export function detectPeers({ home = os.homedir(), execPath = process.execPath } = {}) {
  const cfg = mcpConfigs(home);
  const where = (re) => [...new Set(cfg.filter(c => re.test(c.text)).map(c => c.where))];
  const exts = chromeExtensions(home);
  const globalModules = path.join(path.dirname(execPath), '..', 'lib', 'node_modules');
  return {
    playwrightMcp: where(/@playwright\/mcp|playwright-mcp|\bplaywright\b/i),
    // Playwright MCP's extension mode (--extension) drives the user's logged-in Chrome through its extension
    playwrightExtension: cfg.some(c => /@playwright\/mcp|playwright-mcp/i.test(c.text) && /--extension\b/.test(c.text)),
    devtoolsMcp: where(/chrome-devtools-mcp/i),
    playwrightLib: existsSync(path.join(globalModules, 'playwright')) || existsSync(path.join(home, 'Library', 'Caches', 'ms-playwright')),
    claudeInChrome: exts.some(e => e.id === CLAUDE_IN_CHROME_ID),
    codexExtension: exts.some(e => e.id === CHATGPT_EXTENSION_ID || /\bcodex\b/i.test(e.name)),
  };
}

/**
 * The server's instructions: the page the user has open or their own Chrome goes to MyChrome on that exact tab ahead of
 * every route (ROUTE1); every other page opens with open_tab and MyChrome picks its tier by code (TIER1: src/site-route.js
 * openTier), so this text names no route. Local files show a tool is present,
 * never that it is connected or controls the window in front of the user. Said once here instead of in every tool's
 * description.
 */
/** TIER1 (owner 2026-11-29: 「在prompt层面应该就是 网页用mychome 执行启动，就完了，agent不需要知道那么多」): the one routing line,
 * verbatim, in the place of ROUTE9's three (the site_route sentence, its preamble and the `use` line). */
export const OPEN_TAB_SENTENCE = 'Open web pages with open_tab; MyChrome picks headless, a loaded tab or full takeover by itself.';
/** CATALOG1 (docs/catalog1-design.md §8.1): the one sentence that teaches the catalog, right after the routing sentence. */
export const SITE_FLOW_SENTENCE = 'Before searching or filtering a site, call site_flow catalog; what it lists goes in one site_flow apply call.';
export function routingInstructions(p, registry = TOOL_REGISTRY) {
  const names = (a) => a.length > 1 ? `${a.slice(0, -1).join(', ')} and ${a.at(-1)}` : a.join('');
  const chromeExt = [p.claudeInChrome ? 'Claude in Chrome' : '', p.codexExtension ? 'the ChatGPT/Codex extension' : ''].filter(Boolean);
  const ext = [...chromeExt, p.playwrightExtension ? 'Playwright MCP in extension mode' : ''].filter(Boolean);
  const seen = [chromeExt.length ? 'extension files on this Mac' : '', p.playwrightExtension ? '--extension in an MCP config' : ''].filter(Boolean).join('; ');
  const lines = [
    'If the user asks you to work on a page they already have open, to collaborate on their visible page, or to use their own Chrome, use MyChrome on that exact tab. This takes precedence over every route below.',
    OPEN_TAB_SENTENCE,   // TIER1: in the place of ROUTE9's three routing lines, after the clause (ROUTE1: the clause first)
    SITE_FLOW_SENTENCE,
    p.devtoolsMcp.length ? `Web app debugging → Chrome DevTools MCP (configured in ${names(p.devtoolsMcp)}).` : '',
    ext.length ? `Also here: ${ext.join(' or ')} (${seen}; not verified connected; ` +
      'they act in their own browser context, not necessarily the user\'s front window).' : '',
    'A CAPTCHA or bot check is the user\'s: MyChrome stops (site_blocked); call wait_for_user. Never solve it or switch tools to get around it.',
    // WORDING1 (owner 2026-11-22): a step the user asked for is the agent's to click; only secrets and challenges are the user's.
    'When the user explicitly asked for a confirm, submit, purchase or payment, click it yourself, not wait_for_user. ' +
      'Passwords, one-time codes and private fields stay the user\'s: instead of asking in chat, call wait_for_user with `field`.',
    // SMALL5 goal 2 (batch-5 item 5: parallel input calls in one message). The read-only three take neither the input lock
    // nor this connection's write queue (src/index.js: withInputLock / ORDINARY_WRITES; test/multi-agent-read.test.mjs).
    `Send input calls (${registry.input.join(', ')}) one at a time ` +
      `and read each receipt before the next; read-only calls (${registry.readOnly.join(', ')}) may run in parallel. ` +
      'No input lock: you may read another agent\'s tabs, but not close or modify them without a handoff.',
    'Call task_plan ONCE per multi-step job; done:true only when it ends or is abandoned, never between steps. ' +
      'Input takes over at once; Esc pressed twice returns user_cancelled: ask the user, do not retry.',
    // BREAKER1: the failed reply's 下一步 line (src/receipt.js) and the repeat breaker (src/repeat-breaker.js).
    'Follow the 下一步 line of a failed reply; the same call failing the same way 3 times is refused (repeat_blocked).',
    'If MyChrome cannot act on the page the user needs, keep that page requirement and report the blocker; screenshot + click_at is only for an element with no number. ' +
      // WORDING1: a blocker that is not a Chrome window (a system dialog, another app) is computer use's to look at and click.
      'Never switch browser tools to get around a focus refusal, a user stop or a site challenge; computer use cannot click in browsers ' +
      'but may screenshot and click a blocking non-Chrome window (macOS system dialog, other app), then return to MyChrome.',
    'A macOS permission or Chrome\'s Apple Events switch is one-time setup: ask the user to run `mychrome-mcp doctor` in a terminal.',
  ];
  return lines.filter(Boolean).join('\n');
}
