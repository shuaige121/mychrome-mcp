#!/usr/bin/env node
/* DIALOGDIAG1 (batch 11): read_page / screenshot refused by the native dialog check about 35 times a day since 2026-11-19
 * with rows that did not say why. The next such refusal's row identifies the cause, with closed words and bounded counts
 * only (never a window title, dialog text, button label, URL, window id or coordinate):
 *   1. dialog_probe_unknown at native_dialog_final: dialogFinalReason deadline | no_buttons | no_title.
 *   2. dialogCandSubrole: the candidate window's AXSubrole as AXDialog | AXSystemDialog | AXFloatingWindow |
 *      AXSystemFloatingWindow | AXUnknown | none (absent) | other (on native_dialog_final, and on a binding ambiguity).
 *   3. dialogCandSize: tiny (both sides < 120) | small (area < 400×300) | medium (area < 900×700) | large | unknown.
 *   4. dialogCandRoles: b<buttons>t<static texts>f<text fields>e<elements walked>, 0–99 each, elements 0–600.
 *   5. dialog_ambiguous: dialogAmbiguity candidates (inspect: more than one candidate) | rect_no_chrome_row |
 *      rect_many_chrome_rows | rect_shared_by_windows (binding), and on a binding ambiguity dialogCounts c<candidates>
 *      s<AX standard windows not minimized>r<Chrome rows not minimized>, 0–64 each.
 * Hops: native-chrome.swift (DialogFailure.json, axPageDialog, axDialogCandidateLook, inspectBoundDialog, bindDialog:
 * compiled here from the real source with synthetic AX / CG / Chrome rows) → bridge.js runDriver + pageDialog (the real
 * functions in a vm, fed that JSON) → index.js callTool (the call's CALL record) → settings.activityRecord. Each hop keeps
 * a value only from its closed set / pattern and only for its code (stage, probe point); anything else is dropped. The
 * refusal itself (code, text, structuredContent.error) is unchanged. Nothing reaches Chrome, AX, the input helper or the
 * screen. DIALOGDIAG1_CASE=<name>[,…] runs those cases. */
import './isolate-settings.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { spawnSync } from 'node:child_process';

const tmp = await mkdtemp(path.join(os.tmpdir(), 'cb-dialogdiag1-'));
for (const k of Object.keys(process.env)) if (/^(CLAUDE_CODE_|KITTY_)/.test(k) || k === 'CLAUDECODE') delete process.env[k];
Object.assign(process.env, {
  HOME: path.join(tmp, 'home'), TMPDIR: tmp,
  CHROME_BRIDGE_TAB_DIR: path.join(tmp, 'tabs'), CHROME_BRIDGE_LOCK: path.join(tmp, 'lock', 'input.lock'),
  CHROME_BRIDGE_AGENT_STATE: path.join(tmp, 'agent-window.json'), CHROME_BRIDGE_NOTIFY: '0', CHROME_BRIDGE_AGENT_NAME: 'dialogdiag1-test',
  CHROME_BRIDGE_HABITS: 'off', CHROME_BRIDGE_MENUBAR: '0', CHROME_BRIDGE_LANG: 'zh', CHROME_BRIDGE_WARM: '0',
});
for (const k of ['MYCHROME_FOCUS_BACKEND', 'MYCHROME_FOCUS_CARBON_FLAG', 'MYCHROME_FOCUS_RERAISE', 'CHROME_BRIDGE_RETRY_MAX_MS',
  'CHROME_BRIDGE_CALL_BUDGET_MS', 'CHROME_BRIDGE_SECURE_WAIT_MS', 'CHROME_BRIDGE_IDLE_S', 'CHROME_BRIDGE_IDLE_MAX_MS',
  'CHROME_BRIDGE_TAKEOVER', 'CGEVENT_DRYRUN', 'CGEVENT_BIN', 'CHROME_BRIDGE_CLICK_DIAGNOSTICS', 'CHROME_BRIDGE_TIMING_DETAIL']) delete process.env[k];
await mkdir(path.join(tmp, 'lock'));
await mkdir(process.env.HOME);
await writeFile(process.env.CHROME_BRIDGE_AGENT_STATE, JSON.stringify({ byProfile: { Default: { windowId: 7, name: 'Me' } } }));

const idx = await import('../src/index.js');
const bridge = await import('../src/bridge.js');
const T = await import('../src/tabs.js');
const S = await import('../src/settings.js');
const ACTIVITY = process.env.CHROME_BRIDGE_ACTIVITY;
const TAB_DIR = process.env.CHROME_BRIDGE_TAB_DIR;
const LOCK = process.env.CHROME_BRIDGE_LOCK;
const ONLY = process.env.DIALOGDIAG1_CASE ? process.env.DIALOGDIAG1_CASE.split(',') : null;
const sleep = ms => new Promise(r => setTimeout(r, ms));
idx.__recordForTests(true);
idx.__notifyForTests({ send: () => {}, everyMs: 60_000 });   // no real notification can leave this file

/** The contract's words, written out here (not imported) so a change to any hop's set is caught. */
const NEW_KEYS = ['dialogFinalReason', 'dialogCandSubrole', 'dialogCandSize', 'dialogCandRoles', 'dialogAmbiguity', 'dialogCounts'];
const SUBROLES = ['AXDialog', 'AXSystemDialog', 'AXFloatingWindow', 'AXSystemFloatingWindow', 'AXUnknown'];
/** Planted text that must never reach a native failure reply's facts, a row or a structured receipt. */
const SECRET = { title: 'DDIAG1SECRETTITLE', text: 'DDIAG1SECRETTEXT', label: 'DDIAG1SECRETLABEL', subrole: 'AXDDIAG1SECRETSUBROLE',
  url: 'ddiag1-secret-path' };

/* ------------------------------------------------------------ hop 1: the real Swift, compiled with synthetic AX */

const nativeSource = fs.readFileSync(new URL('../src/native-chrome.swift', import.meta.url), 'utf8');
const flat = nativeSource.replaceAll('static func ', 'func ');
/** A column-0 function of the source, whole (ChromeNative's statics as plain functions, the Probe's own col-0 members). */
const fn = name => {
  const a = flat.indexOf(`\nfunc ${name}(`); assert.ok(a >= 0, name);
  return flat.slice(a + 1, flat.indexOf('\n}', a + 1) + 2);
};
/** A Probe member at 4-space indent, whole; the anchor occurs exactly once. */
const member = anchor => {
  const a = nativeSource.indexOf('\n' + anchor); assert.ok(a >= 0 && nativeSource.indexOf('\n' + anchor, a + 1) < 0, anchor);
  return nativeSource.slice(a + 1, nativeSource.indexOf('\n    }', a + 1) + 6);
};
const model = flat.slice(flat.indexOf('struct DialogFailure:'), flat.indexOf('\nstruct ChromeWin'));
assert.ok(model.includes('struct PageDialog') && model.includes('struct DialogParent'), 'the dialog model block');
const swiftProgram = String.raw`import Foundation
import CoreGraphics
import CryptoKit
// No ApplicationServices import: every AX name below is a local double over the fixture's windows.
typealias CFTypeRef = AnyObject
typealias CFString = String
enum AXError: Int32 { case success = 0, failure = -25200, invalidUIElement = -25202, cannotComplete = -25204, attributeUnsupported = -25205, noValue = -25212 }
let kAXWindowsAttribute = "AXWindows", kAXSubroleAttribute = "AXSubrole", kAXStandardWindowSubrole = "AXStandardWindow"
let kAXRoleAttribute = "AXRole", kAXButtonRole = "AXButton", kAXTitleAttribute = "AXTitle", kAXDescriptionAttribute = "AXDescription"
let kAXStaticTextRole = "AXStaticText", kAXValueAttribute = "AXValue", kAXTextFieldRole = "AXTextField", kAXTextAreaRole = "AXTextArea"
let kAXChildrenAttribute = "AXChildren", kAXSizeAttribute = "AXSize", kAXMinimizedAttribute = "AXMinimized"
let kAXWindowAttribute = "AXWindow", kAXParentAttribute = "AXParent", kAXApplicationRole = "AXApplication"
let fixture = try! JSONSerialization.jsonObject(with: Data(CommandLine.arguments[1].utf8)) as! [String: Any]
// The scan's clock (its 4 s deadline); fixture "clockAt" (element:attribute) moves it past the deadline at that read.
var clock = 0.0
struct Date: Comparable {
    let value: Double
    init() { value = clock }
    init(_ value: Double) { self.value = value }
    func addingTimeInterval(_ seconds: Double) -> Date { Date(value + seconds) }
    static func < (a: Date, b: Date) -> Bool { a.value < b.value }
}
struct ProcessInfo { static let processInfo = ProcessInfo(); var systemUptime: Double { 0 } }
final class AXValue { let size: CGSize; init(_ size: CGSize) { self.size = size } }
enum AXValueType { case cgPoint, cgSize }
func AXValueGetTypeID() -> Int { 4 }
func AXValueGetType(_ v: AXValue) -> AXValueType { .cgSize }
func AXValueGetValue(_ v: AXValue, _ type: AXValueType, _ out: UnsafeMutableRawPointer) -> Bool {
    guard type == .cgSize else { return false }
    out.assumingMemoryBound(to: CGSize.self).pointee = v.size; return true
}
final class AXUIElement {
    let name: String, number: Int, rect: CGRect?
    var attrs: [String: AnyObject] = [:]
    init(_ row: [String: Any]) {
        name = row["name"] as? String ?? "?"; number = row["num"] as? Int ?? 0
        rect = (row["rect"] as? [Double]).map { CGRect(x: $0[0], y: $0[1], width: $0[2], height: $0[3]) }
        for (key, value) in row where key.hasPrefix("AX") && key != "AXSheets" { attrs[key] = value as AnyObject }
        if let children = row["children"] as? [[String: Any]] { attrs[kAXChildrenAttribute] = children.map { AXUIElement($0) } as AnyObject }
        if let sheets = row["AXSheets"] as? [[String: Any]] { attrs["AXSheets"] = sheets.map { AXUIElement($0) } as AnyObject }
        if let s = row["size"] as? [Double] { attrs[kAXSizeAttribute] = AXValue(CGSize(width: s[0], height: s[1])) }
    }
}
func CFGetTypeID(_ value: AnyObject) -> Int {
    value is AXUIElement ? 1 : value is AXValue ? 4 : ((value as? NSNumber).map { String(cString: $0.objCType) == "c" ? 2 : 3 } ?? 0)
}
func CFBooleanGetTypeID() -> Int { 2 }
func AXUIElementGetTypeID() -> Int { 1 }
func CFEqual(_ a: AXUIElement, _ b: AXUIElement) -> Bool { a === b }
func CFHash(_ a: AXUIElement) -> Int { a.number }
var reads: [String] = []
enum ApplicationServices {
    static func AXUIElementSetMessagingTimeout(_ e: AXUIElement, _ seconds: Float) -> AXError { .success }
    static func AXUIElementCopyAttributeValue(_ e: AXUIElement, _ key: String, _ out: UnsafeMutablePointer<CFTypeRef?>) -> AXError {
        reads.append(e.name + ":" + key)
        if fixture["clockAt"] as? String == e.name + ":" + key { clock = 5 }
        guard let value = e.attrs[key] else { return .noValue }
        out.pointee = value; return .success
    }
}
let wins = (fixture["windows"] as? [[String: Any]] ?? []).map { AXUIElement($0) }
let application = AXUIElement(["name": "app"])
func AXUIElementCreateApplication(_ pid: pid_t) -> AXUIElement { application.attrs[kAXWindowsAttribute] = wins as AnyObject; return application }
struct WindowRow { let id: Int, activeTab: Int, bounds: CGRect, minimized: Bool; let tabs: [Int]; let tabURLs: [Int: String] }
struct Failure: Error { var details: [String: Any] = [:] }
let cgRows: [[String: Any]] = (fixture["cg"] as? [[String: Any]] ?? []).map { r in
    let a = r["rect"] as! [Double]
    return [kCGWindowNumber as String: r["num"] as! Int, kCGWindowOwnerPID as String: 7, kCGWindowLayer as String: r["layer"] as? Int ?? 0,
            kCGWindowIsOnscreen as String: true,
            kCGWindowBounds as String: CGRect(x: a[0], y: a[1], width: a[2], height: a[3]).dictionaryRepresentation as NSDictionary]
}
${model}
enum ChromeNative { ${['promptText', 'promptOrigin', 'dialogInt'].map(n => fn(n).replace(`func ${n}(`, `static func ${n}(`)).join('\n')} }
${fn('sameRect')}
${fn('bindDialog')}
final class Probe {
    let deadline: Double = 4, axMessagingTimeout: Float = 0.025
    var firstFailure: Error? = nil, axRetries = 0, axLastError: Int? = nil
    let checkpoint: () throws -> Void = {}
    let snapshot: (pid_t) throws -> [WindowRow] = { _ in
        (fixture["chrome"] as? [[String: Any]] ?? []).map { r in
            let a = r["rect"] as! [Double], tab = r["tabId"] as! Int
            return WindowRow(id: r["id"] as! Int, activeTab: tab, bounds: CGRect(x: a[0], y: a[1], width: a[2], height: a[3]),
                             minimized: r["minimized"] as? Bool ?? false, tabs: [tab], tabURLs: [tab: "https://fixture.invalid/"])
        }
    }
${member('    func check() throws {')}
${member('    func around<T>(')}
${member('    @discardableResult\n    func AXUIElementSetMessagingTimeout(')}
${member('    func AXUIElementCopyAttributeValue(')}
${member('    func inspect(pid: pid_t, target:')}
${member('    func retryFacts(')}
    func axWindowNumber(_ e: AXUIElement) -> Int? { e.number > 0 ? e.number : nil }
    func axRect(_ e: AXUIElement) -> CGRect? { e.rect }
    func CGWindowListCopyWindowInfo(_ options: CGWindowListOption, _ relative: CGWindowID) -> Any? { cgRows }
    func axIsWindowSharingIndicator(_ e: AXUIElement) -> Bool { false }
    func axIsInputSourceIndicator(_ e: AXUIElement, pid: pid_t) -> Bool { false }
    func axIsChromeTranslationBubble(_ e: AXUIElement) -> Bool { false }
    func axIsChromePermissionPrompt(_ e: AXUIElement, pid: pid_t) -> Bool { false }
    // TOOLTIP1: the passive-window exclusion is exercised by test/tooltip1.test.mjs and test/tooltip2.test.mjs; inert here.
    func axIsPassiveChromeWindow(_ w: AXUIElement, subrole: String, until scanDeadline: Date, failing why: inout DialogFailure.Candidate.PassiveFail?) -> Bool { false }
    func axRetryPause(until deadline: Date) {}
${fn('axPageDialog')}
${fn('axDialogCandidateLook')}
${fn('dialogAX')}
${fn('inspectBoundDialog')}
}
var output: [String: Any]
do {
    if let d = try Probe().inspect(pid: 7, target: nil) { output = ["ok": true, "open": true, "bound": d.identity != nil] }
    else { output = ["ok": true, "open": false] }
} catch let e as DialogFailure { output = e.json }
output["reads"] = reads
print(String(data: try! JSONSerialization.data(withJSONObject: output, options: [.sortedKeys]), encoding: .utf8)!)
`;
let swiftBinary = null;
function compileSwift() {
  if (swiftBinary) return swiftBinary;
  const dir = path.join(tmp, 'swift'); fs.mkdirSync(dir);
  const file = path.join(dir, 'main.swift'), binary = path.join(dir, 'dialog');
  fs.writeFileSync(file, swiftProgram);
  const r = spawnSync('/usr/bin/swiftc', ['-module-cache-path', path.join(dir, 'cache'), file, '-o', binary], { encoding: 'utf8', timeout: 240_000 });
  assert.equal(r.status, 0, `swiftc: ${r.stderr}`);
  return (swiftBinary = binary);
}
/** The real native check's reply for this synthetic Chrome (one JSON object, as chromectl's dialog command emits it). */
function nativeReply(world) {
  const r = spawnSync(compileSwift(), [JSON.stringify(world)], { encoding: 'utf8', timeout: 30_000 });
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(r.stdout);
}

/* Synthetic Chrome: a candidate window (the dialog check's "anything not standard and not a known benign kind"). */
const button = (label = SECRET.label) => ({ name: 'button', AXRole: 'AXButton', AXTitle: label });
const text = (n = 0) => ({ name: `text${n}`, AXRole: 'AXStaticText', AXValue: `${SECRET.text} ${n}` });
const field = () => ({ name: 'field', AXRole: 'AXTextField' });
const candidate = (o = {}) => ({ name: 'cand', num: 21, AXRole: 'AXWindow', AXSubrole: 'AXDialog', AXTitle: SECRET.title,
  rect: [100, 100, 300, 80], size: [300, 80], children: [text(1)], ...o });
const standard = (num = 11, rect = [0, 0, 800, 600], o = {}) => ({ name: `std${num}`, num, AXRole: 'AXWindow', AXSubrole: 'AXStandardWindow',
  AXMinimized: false, AXTitle: SECRET.title, rect, ...o });
const chromeRow = (id = 1, tabId = 9, rect = [0, 0, 800, 600]) => ({ id, tabId, rect, minimized: false });
const cgRow = (num, rect, layer = 0) => ({ num, rect, layer });
/** A bindable world: one standard window (11) with its Chrome row, the candidate (21) inside it. */
const bindable = (cand = candidate({ children: [text(1), button()] })) => ({ windows: [standard(), cand],
  chrome: [chromeRow()], cg: [cgRow(21, cand.rect, 3), cgRow(11, [0, 0, 800, 600])] });

/* ------------------------------------------------------------ hop 2: the real bridge parse of that reply */

const bridgeSource = await readFile(new URL('../src/bridge.js', import.meta.url), 'utf8');
const bridgeFn = name => {
  const start = bridgeSource.search(new RegExp(`(?:async )?function ${name}\\(`));
  assert.ok(start >= 0, name);
  return bridgeSource.slice(start, bridgeSource.indexOf('\n}', start) + 2);
};
/** The error the production bridge.pageDialog (runDriver's reply parsing included) throws for this chromectl reply. */
async function bridgeError(reply) {
  const ctx = vm.createContext({
    BridgeError: bridge.BridgeError, humanMessage: bridge.humanMessage, WARM_ON: false, CHROMECTL: '/synthetic/chromectl',
    process: { env: {}, stderr: { write() {} } }, takeWarm: () => null, beforeReadRetry() {},
    runWarm: async () => { throw new Error('no warm process in dialogdiag1 test'); },
    execFileP: async () => ({ stdout: JSON.stringify(reply), stderr: '' }),
  });
  vm.runInContext(['driverFailureFacts', 'runDriver', 'dialogTarget', 'pageDialog'].map(bridgeFn).join('\n'), ctx);
  try { await ctx.pageDialog(); } catch (e) { return e; }
  throw new Error('the reply did not fail');
}
const ownFacts = e => Object.fromEntries(NEW_KEYS.filter(k => Object.hasOwn(e, k)).map(k => [k, e[k]]));

/* ------------------------------------------------------------ hop 3 alone: index.js's CALL record from an error */

const indexSource = await readFile(new URL('../src/index.js', import.meta.url), 'utf8');
/** One of callTool's own nested functions, whole (two-space indent). */
const nested = name => {
  const a = indexSource.indexOf(`\n  function ${name}(`); assert.ok(a >= 0, name);
  return indexSource.slice(a + 1, indexSource.indexOf('\n  }\n', a + 1) + 4);
};
/** The facts production captureNativeErrorFacts writes into one call's CALL record for these errors, in order (JSON values). */
const callRecord = vm.runInNewContext(`${['optionalNativeErrorFacts', 'dialogProbeRowFacts', 'captureNativeErrorFacts'].map(nested).join('\n')}
  ((...errors) => { const record = {}; for (const e of errors) captureNativeErrorFacts(record, e); return JSON.stringify(record); })`);
const recordFacts = (...errors) => ownFacts(JSON.parse(callRecord(...errors)));

/* ------------------------------------------------------------ hop 3 + 4: production callTool → the activity row */

const BOUNDS = { left: 0, top: 0, width: 1200, height: 900 };
let state, log;
const note = e => log.push(e);
const target = id => ({ tabId: id, windowId: 7, chromePid: 42, cgWindow: 70, tabActive: true, minimized: false,
  bounds: { ...BOUNDS }, url: `https://shop.test/${SECRET.url}/t${id}`, title: `${SECRET.title} t${id}` });
function page(kind, vars, tab) {
  const t = target(tab == null ? 10 : Number(tab));
  if (kind === 'block') return { ok: true, blocked: null, target: t };
  if (kind === 'read') return { ok: true, target: t, text: 'Readable', hint: '', count: 1, opaque: 0, visibility: 'visible', outline: [] };
  throw new Error(`unexpected page script ${kind}`);
}
function fakeBridge() {
  const fake = Object.fromEntries(idx.__bridgeKeysForTests().map(k => [k, async () => { throw new Error(`B.${k} reached in dialogdiag1 test`); }]));
  return Object.assign(fake, {
    systemDialogProbe: async () => { note('system probe'); return state.systemDialog ?? null; },
    pageDialog: async () => {
      note('dialog probe');
      const d = typeof state.dialog === 'function' ? state.dialog() : state.dialog;
      if (d instanceof Error) throw d;
      return d ?? { ok: true, known: true, open: false };
    },
    axMenuState: async () => { note('menu state'); return { ok: true, known: false }; },
    keepAwake: () => () => {},
    ensureScreenAwake: async () => ({ locked: false, displays: 1, woke: false }),
    pageScript: async (kind, vars = {}) => `fakePage(${JSON.stringify(kind)}, ${JSON.stringify(vars)})`,
    evalInPage: async (src, tab) => {
      const kinds = [...src.matchAll(/fakePage\("([\w-]+)"/g)].map(m => m[1]);
      note(`eval ${kinds.join('+')}`);
      return JSON.parse(vm.runInNewContext(src, { fakePage: (k, v) => JSON.stringify(page(k, v, tab)) }));
    },
    pageContentRect: async () => ({ ok: false }),
    chromeInfo: async tab => target(tab == null ? 10 : Number(tab)),
    listTabs: async () => ({ ok: true, frontmost: 'Google Chrome', chromePid: 42, windows: [{ id: 7, index: 1, minimized: false, mode: 'normal',
      tabs: [10, 11].map(id => ({ id, url: target(id).url, title: `t${id}`, active: id === 10 })) }] }),
    capturePageContent: async () => { note('capture'); throw new Error('capture reached in dialogdiag1 test'); },
    cgevent: async args => {
      if (args[0] === 'displays') return { ok: true, displays: [{ id: 1, x: 0, y: 0, w: 1920, h: 1080, main: true }], locked: false, displaysAsleep: false };
      if (args[0] === 'mousepos') return { x: 10, y: 20 };
      if (args[0] === 'windowsat') return { windows: [{ id: 70, pid: 42, owner: 'Google Chrome', layer: 0, bounds: { x: 0, y: 0, w: 1200, h: 900 } }] };
      if (args[0] !== 'idle') throw new Error(`B.cgevent ${args[0]} reached in dialogdiag1 test`);
      return { ok: true, idle: 100, keyIdle: 100, held: [], clickIdle: 100 };
    },
  });
}
async function world(o = {}) {
  idx.__resetPanelTaskForTests(); idx.__resetLedgerForTests(); idx.__resetNativeTargetsForTests(); idx.__resetShotsForTests();
  idx.__setCallBudgetForTests(100_000);
  idx.__setRetryForTests({ maxMs: 20_000, pauseMs: 50 });
  const sd = idx.__systemDialogForTests?.(); if (sd) Object.assign(sd, { episode: false, noticed: false });
  S.writeSettings({ inputMode: 'auto', inputSpeed: 3 });
  state = { ...o };
  log = [];
  idx.__setBridgeForTests(fakeBridge());
  await rm(TAB_DIR, { recursive: true, force: true });
  await rm(LOCK, { recursive: true, force: true });
  await T.registerTab(10, target(10).url, { windowId: 7, agentName: 'dialogdiag1-test' });
  await rm(ACTIVITY, { force: true });
}
/** One production callTool: what the agent read, the structured receipt, the activity row, and what reached the fake bridge. */
async function run(name, args) {
  const mark = log.length;
  let timer;
  const r = await Promise.race([idx.callTool({ params: { name, arguments: args } }, {}),
    new Promise((_, no) => { timer = setTimeout(() => no(new Error(`${name}: still running after 20 s`)), 20_000); })]).finally(() => clearTimeout(timer));
  const rows = (await readFile(ACTIVITY, 'utf8').catch(() => '')).split('\n').filter(Boolean).map(l => JSON.parse(l));
  return { text: r.content.filter(c => c.type === 'text').map(c => c.text).join('\n'), isError: !!r.isError,
    error: r.structuredContent?.error || null, row: rows.at(-1) ?? null, rows, calls: log.slice(mark),
    evals: log.slice(mark).filter(e => e.startsWith('eval ')).length };
}
/** The whole chain for one native reply: the bridge's error, then a read_page (or screenshot) refused by it. */
async function chain(reply, tool = 'read_page', extra = {}) {
  const error = await bridgeError(reply);
  await world({ dialog: error, ...extra });
  const r = await run(tool, { tab: 10 });
  return { ...r, bridgeError: error };
}
const rowFacts = row => Object.fromEntries(NEW_KEYS.filter(k => row && k in row).map(k => [k, row[k]]));
/** No planted text in any row, the structured receipt or (when given) a native reply's facts. */
function clean(r, label, reply = null) {
  const all = JSON.stringify(r.rows) + JSON.stringify(r.error) + (reply ? JSON.stringify({ ...reply, reads: undefined, message: undefined }) : '');
  for (const s of Object.values(SECRET)) assert.equal(all.includes(s), false, `${label}: "${s}" leaked`);
}
/** The refusal is what it was: refused, not_sent, no page eval, and the structured receipt gained none of the new keys. */
function refusedAsBefore(r, code, stage, label) {
  assert.equal(r.isError, true, `${label}: ${r.text}`);
  assert.equal(r.error?.code, code, `${label}: ${JSON.stringify(r.error)}`);
  assert.equal(r.row?.code, code); assert.equal(r.row?.stage, stage, `${label}: row ${JSON.stringify(r.row)}`);
  assert.equal(r.row?.inputDelivery, 'not_sent'); assert.equal(r.evals, 0, `${label}: a page eval after the refusal`);
  for (const k of NEW_KEYS) assert.equal(k in r.error, false, `${label}: the receipt grew ${k}: ${JSON.stringify(r.error)}`);
}

const cases = [];
const add = (kind, name, label, fn) => cases.push({ kind, name, label, fn });
const evidence = [];

/* ------------------------------------------------------------ 1. native_dialog_final: why */

add('new', 'final-reasons', 'native_dialog_final names which check stopped it (real Swift scan → bridge → read_page row): no_buttons (a candidate with text only), no_title (buttons, a title that is not text), deadline (the scan deadline passed during the walk); the candidate\'s subrole, size and role counts ride along', async () => {
  for (const [reason, w, expect] of [
    ['no_buttons', { windows: [candidate()] }, { dialogCandSubrole: 'AXDialog', dialogCandSize: 'small', dialogCandRoles: 'b0t1f0e2' }],
    ['no_title', { windows: [candidate({ AXTitle: 7, children: [text(1), button(), field()] })] },
      { dialogCandSubrole: 'AXDialog', dialogCandSize: 'small', dialogCandRoles: 'b1t1f1e4' }],
    // Past the deadline the look at the candidate is skipped (size unknown); the walk's counts and the read subrole stay.
    ['deadline', { windows: [candidate({ children: [text(1), button()] })], clockAt: 'button:AXChildren' },
      { dialogCandSubrole: 'AXDialog', dialogCandSize: 'unknown', dialogCandRoles: 'b1t1f0e3' }]]) {
    const reply = nativeReply(w);
    assert.equal(reply.error, 'dialog_probe_unknown', JSON.stringify(reply)); assert.equal(reply.stage, 'dialog_inspect');
    assert.equal(reply.dialogProbePoint, 'native_dialog_final', reason);
    const facts = { dialogFinalReason: reason, ...expect };
    assert.deepEqual(ownFacts(reply), facts, `${reason}: native reply`);
    assert.equal(reply.reads.filter(x => x === 'cand:AXSize').length, reason === 'deadline' ? 0 : 1, `${reason}: AXSize reads ${reply.reads}`);
    const r = await chain(reply);
    evidence.push(`final-reasons (${reason}): native ${JSON.stringify(ownFacts(reply))} → row ${JSON.stringify(rowFacts(r.row))}`);
    assert.deepEqual(ownFacts(r.bridgeError), facts, `${reason}: bridge error`);
    refusedAsBefore(r, 'dialog_probe_unknown', 'dialog_inspect', reason);
    assert.equal(r.row.dialogProbePoint, 'native_dialog_final');
    assert.deepEqual(rowFacts(r.row), facts, `${reason}: row ${JSON.stringify(r.row)}`);
    clean(r, reason, reply);
  }
});

add('new', 'final-subroles', 'the candidate\'s AXSubrole on the row: each of the five named subroles; another string → other; a sheet (subrole not read by the scan) read once by the look: absent → none, named → itself, a number → other', async () => {
  const sheetWorld = sheet => ({ windows: [standard(11, [0, 0, 800, 600], { AXSheets: [sheet] })] });
  const sheet = (o = {}) => ({ name: 'cand', num: 22, AXRole: 'AXSheet', AXTitle: SECRET.title, size: [400, 200], children: [text(1)], ...o });
  const worlds = [...SUBROLES.map(s => [s, { windows: [candidate({ AXSubrole: s })] }, s]),
    ['private string', { windows: [candidate({ AXSubrole: SECRET.subrole })] }, 'other'],
    ['sheet, absent', sheetWorld(sheet()), 'none'],
    ['sheet, AXDialog', sheetWorld(sheet({ AXSubrole: 'AXDialog' })), 'AXDialog'],
    ['sheet, a number', sheetWorld(sheet({ AXSubrole: 7 })), 'other']];
  for (const [label, w, word] of worlds) {
    const reply = nativeReply(w);
    assert.equal(reply.dialogProbePoint, 'native_dialog_final', `${label}: ${JSON.stringify(reply)}`);
    assert.equal(reply.dialogCandSubrole, word, `${label}: native`);
    assert.equal(reply.reads.filter(x => x === 'cand:AXSubrole').length, 1, `${label}: the candidate's subrole read once (${reply.reads})`);
    const r = await chain(reply);
    assert.equal(r.row?.dialogCandSubrole, word, `${label}: row ${JSON.stringify(r.row)}`);
    refusedAsBefore(r, 'dialog_probe_unknown', 'dialog_inspect', label);
    clean(r, label, reply);
  }
  evidence.push(`final-subroles: ${worlds.length} candidates → ${worlds.map(w => w[2]).join(', ')} on the rows`);
});

add('new', 'final-sizes', 'the candidate\'s AXSize as a bucket on the row: tiny (both sides < 120), small, medium, large at the area limits; no AXSize → unknown', async () => {
  for (const [size, word] of [[[119, 119], 'tiny'], [[120, 40], 'small'], [[399, 300], 'small'], [[400, 300], 'medium'],
    [[899, 700], 'medium'], [[900, 700], 'large'], [[3000, 2000], 'large'], [null, 'unknown']]) {
    const reply = nativeReply({ windows: [candidate(size ? { size } : { size: undefined })] });
    assert.equal(reply.dialogCandSize, word, `${size}: ${JSON.stringify(reply)}`);
    const r = await chain(reply, word === 'large' ? 'screenshot' : 'read_page');
    assert.equal(r.row?.dialogCandSize, word, `${size}: row ${JSON.stringify(r.row)}`);
    refusedAsBefore(r, 'dialog_probe_unknown', 'dialog_inspect', String(size));
    evidence.push(`final-sizes ${JSON.stringify(size)}: ${word}`);
  }
});

add('new', 'final-roles', 'the walk\'s role counts on the row, clamped: 599 static texts and the window = 600 elements → b0t99f0e600; buttons and fields counted', async () => {
  const many = Array.from({ length: 599 }, (_, i) => text(i));
  for (const [label, w, roles] of [
    ['600 elements', { windows: [candidate({ children: many })] }, 'b0t99f0e600'],
    ['fields, no title', { windows: [candidate({ AXTitle: 3, children: [button(), button('Other'), field(), { name: 'area', AXRole: 'AXTextArea' }] })] }, 'b2t0f2e5']]) {
    const reply = nativeReply(w);
    assert.equal(reply.dialogCandRoles, roles, `${label}: ${JSON.stringify({ ...reply, reads: undefined })}`);
    const r = await chain(reply);
    assert.equal(r.row?.dialogCandRoles, roles, `${label}: row ${JSON.stringify(r.row)}`);
    evidence.push(`final-roles (${label}): ${roles}`);
  }
});

/* ------------------------------------------------------------ 2. dialog_ambiguous: which kind */

add('new', 'ambiguity-kinds', 'dialog_ambiguous names its kind (real Swift → bridge → row): candidates (inspect: two candidates; nothing else), and at binding rect_no_chrome_row, rect_many_chrome_rows, rect_shared_by_windows with c/s/r counts and the candidate\'s facts (size from its verified AX rect); bindDialog\'s overlapping parents keep counts and facts with no kind word', async () => {
  const cand = candidate({ children: [text(1), button()] });
  const worlds = [
    ['candidates', { windows: [candidate(), candidate({ name: 'cand2', num: 22 })] }, 'dialog_inspect', { dialogAmbiguity: 'candidates' }],
    ['rect_no_chrome_row', { ...bindable(), chrome: [chromeRow(1, 9, [0, 0, 900, 600])] }, 'dialog_binding',
      { dialogAmbiguity: 'rect_no_chrome_row', dialogCounts: 'c1s1r1' }],
    ['rect_many_chrome_rows', { ...bindable(), chrome: [chromeRow(), chromeRow(2, 10)] }, 'dialog_binding',
      { dialogAmbiguity: 'rect_many_chrome_rows', dialogCounts: 'c1s1r2' }],
    // 65 Chrome rows on the one rect: the row count is clamped to 64.
    ['rect_many_chrome_rows, 65 rows', { ...bindable(), chrome: Array.from({ length: 65 }, (_, i) => chromeRow(i + 1, i + 9)) }, 'dialog_binding',
      { dialogAmbiguity: 'rect_many_chrome_rows', dialogCounts: 'c1s1r64' }],
    ['rect_shared_by_windows', { ...bindable(), windows: [standard(), standard(12), cand], cg: [...bindable().cg, cgRow(12, [0, 0, 800, 600])] },
      'dialog_binding', { dialogAmbiguity: 'rect_shared_by_windows', dialogCounts: 'c1s2r1' }],
    ['overlapping parents (bindDialog)', { windows: [standard(), standard(12, [50, 50, 800, 600]), cand],
      chrome: [chromeRow(), chromeRow(2, 10, [50, 50, 800, 600])], cg: [...bindable().cg, cgRow(12, [50, 50, 800, 600])] },
      'dialog_binding', { dialogCounts: 'c1s2r2' }]];
  for (const [label, w, stage, kind] of worlds) {
    const reply = nativeReply(w);
    assert.equal(reply.error, 'dialog_ambiguous', `${label}: ${JSON.stringify(reply)}`); assert.equal(reply.stage, stage);
    const facts = stage === 'dialog_binding' ? { ...kind, dialogCandSubrole: 'AXDialog', dialogCandSize: 'small', dialogCandRoles: 'b1t1f0e3' } : kind;
    assert.deepEqual(ownFacts(reply), facts, `${label}: native`);
    assert.equal(reply.reads.includes('cand:AXSize'), false, `${label}: an AXSize read outside native_dialog_final`);
    const r = await chain(reply);
    evidence.push(`ambiguity-kinds (${label}): row ${JSON.stringify(rowFacts(r.row))}`);
    assert.deepEqual(ownFacts(r.bridgeError), facts, `${label}: bridge error`);
    refusedAsBefore(r, 'dialog_ambiguous', stage, label);
    assert.deepEqual(rowFacts(r.row), facts, `${label}: row ${JSON.stringify(r.row)}`);
    clean(r, label, reply);
  }
  // A bound dialog in the same world shape is no refusal and carries nothing new.
  const ok = nativeReply(bindable());
  assert.deepEqual([ok.ok, ok.open, ok.bound], [true, true, true], JSON.stringify(ok));
  assert.deepEqual(ownFacts(ok), {});
  assert.equal(ok.reads.includes('cand:AXSize'), false, 'a bound dialog read AXSize');
});

/* ------------------------------------------------------------ 3. what stays as it was */

add('guard', 'native-scope', 'the native reply carries the new facts only where they belong: a healthy scan, no dialog, and other failure sites (walk guard, button label, subrole shape) emit none and read no AXSize', async () => {
  for (const [label, w, expect] of [
    ['no dialog', { windows: [standard()] }, r => assert.deepEqual([r.ok, r.open], [true, false])],
    ['bound dialog', bindable(), r => assert.deepEqual([r.ok, r.open], [true, true])],
    ['walk guard', { windows: [candidate({ children: Array.from({ length: 600 }, (_, i) => text(i)) })] }, r => assert.equal(r.dialogProbePoint, 'native_walk_guard')],
    ['button label', { windows: [candidate({ children: [{ ...button(''), AXDescription: '' }, text(1)] })] }, r => assert.equal(r.dialogProbePoint, 'native_button_label')],
    ['subrole shape', { windows: [candidate({ AXSubrole: 7 })] }, r => assert.equal(r.dialogProbePoint, 'native_subrole_shape')]]) {
    const reply = nativeReply(w);
    expect(reply);
    assert.deepEqual(ownFacts(reply), {}, `${label}: ${JSON.stringify({ ...reply, reads: undefined })}`);
    assert.equal(reply.reads.includes('cand:AXSize'), false, `${label}: AXSize read`);
    assert.equal(JSON.stringify(reply).includes(SECRET.title) || JSON.stringify(reply).includes(SECRET.label), false, label);
  }
});

add('kept', 'refusal-unchanged', 'the refusal the agent reads is the same with and without the new facts: text, structuredContent.error, inputDelivery and the existing row fields (native_dialog_final on read_page and screenshot; dialog_ambiguous at both stages)', async () => {
  const strip = e => { const c = Object.assign(new bridge.BridgeError(e.code, e.message), e); for (const k of NEW_KEYS) delete c[k]; return c; };
  const replies = [nativeReply({ windows: [candidate()] }), nativeReply({ windows: [candidate(), candidate({ name: 'cand2', num: 22 })] }),
    nativeReply({ ...bindable(), chrome: [chromeRow(), chromeRow(2, 10)] })];
  for (const reply of replies) for (const tool of ['read_page', 'screenshot']) {
    const error = await bridgeError(reply);
    assert.notDeepEqual(ownFacts(error), {}, 'the error carries new facts');
    await world({ dialog: error }); const withFacts = await run(tool, { tab: 10 });
    await world({ dialog: strip(error) }); const without = await run(tool, { tab: 10 });
    assert.equal(withFacts.text, without.text, `${tool}: the agent's text changed`);
    assert.deepEqual(withFacts.error, without.error, `${tool}: structuredContent.error changed`);
    assert.deepEqual(withFacts.calls, without.calls, `${tool}: different bridge calls`);
    const base = row => { const o = { ...row }; for (const k of Object.keys(o)) if ([...NEW_KEYS, 't', 'ms', 'pid'].includes(k) || /Ms$/.test(k)) delete o[k]; return o; };
    assert.deepEqual(base(withFacts.row), base(without.row), `${tool}: other row fields changed`);
    assert.deepEqual(rowFacts(without.row), {}, 'a row without facts gained some');
  }
  evidence.push(`refusal-unchanged: ${replies.length} replies × 2 tools: same text, receipt and row apart from the new keys`);
});

add('new', 'system-dialog-keeps', 'a dialog_probe_unknown at native_dialog_final turned into system_dialog (a macOS prompt) keeps the final facts on its row, as it keeps dialogProbePoint', async () => {
  const error = await bridgeError(nativeReply({ windows: [candidate()] }));
  await world({ dialog: error, systemDialog: { systemDialog: true, owner: 'SecurityAgent' } });
  const r = await run('read_page', { tab: 10 });
  assert.equal(r.error?.code, 'system_dialog', r.text);
  assert.equal(r.row?.systemDialogFrom, 'dialog_probe_unknown'); assert.equal(r.row?.dialogProbePoint, 'native_dialog_final');
  assert.deepEqual(rowFacts(r.row), { dialogFinalReason: 'no_buttons', dialogCandSubrole: 'AXDialog', dialogCandSize: 'small', dialogCandRoles: 'b0t1f0e2' },
    `row ${JSON.stringify(r.row)}`);
  for (const k of NEW_KEYS) assert.equal(k in r.error, false, `receipt grew ${k}`);
  evidence.push(`system-dialog-keeps: row ${JSON.stringify(rowFacts(r.row))}`);
});

/* ------------------------------------------------------------ 4. drops, at every hop */

const FINAL = (extra = {}) => ({ ok: false, error: 'dialog_probe_unknown', stage: 'dialog_inspect', inputDelivery: 'not_sent',
  message: 'x', dialogProbePoint: 'native_dialog_final', ...extra });
const AMBIG = (stage, extra = {}) => ({ ok: false, error: 'dialog_ambiguous', stage, inputDelivery: 'not_sent', message: 'x', ...extra });
const GOOD_FINAL = { dialogFinalReason: 'no_buttons', dialogCandSubrole: 'AXUnknown', dialogCandSize: 'tiny', dialogCandRoles: 'b0t1f0e2' };
const GOOD_BIND = { dialogAmbiguity: 'rect_shared_by_windows', dialogCounts: 'c1s2r1', dialogCandSubrole: 'AXFloatingWindow', dialogCandSize: 'medium', dialogCandRoles: 'b2t3f1e9' };
/** Out of each field's vocabulary or pattern (title-like and text-like strings included). */
const BAD = {
  dialogFinalReason: ['No_buttons', 'no_buttons ', 'timeout', SECRET.title, '', 3, null, ['no_buttons'], { no_buttons: 1 }],
  dialogCandSubrole: ['axdialog', 'AXDialog\n', 'AXStandardWindow', SECRET.subrole, SECRET.title, '', 0, ['AXDialog']],
  dialogCandSize: ['Small', 'huge', '300x80', SECRET.text, '', 1, ['tiny']],
  dialogCandRoles: ['b100t0f0e0', 'b1t1f1e601', 'b1t1f1e1000', 'b-1t0f0e0', 'b1t1f1', ' b1t1f1e1', 'b1t1f1e1\n', `b1t1f1e1${SECRET.label}`, 'B1T1F1E1', 7, ['b0t0f0e0']],
  dialogAmbiguity: ['Candidates', 'rect_other', SECRET.title, '', 2, ['candidates']],
  dialogCounts: ['c65s1r1', 'c1s65r1', 'c1s1r65', 'c1s1r100', 'c1s1', 'c1s1r1 ', `c1s1r1${SECRET.url}`, 'C1S1R1', 12, ['c1s1r1']],
};

add('guard', 'bridge-drops', 'bridge.js keeps a fact only from its closed set / pattern and only for its code, stage and point: each malformed value is dropped (row too); good values on another point, stage or code, dialogCounts at inspect, a rect kind at inspect and candidates at binding are dropped', async () => {
  let dropped = 0;
  for (const [key, bads] of Object.entries(BAD)) for (const bad of bads) {
    const reply = ['dialogAmbiguity', 'dialogCounts'].includes(key) ? AMBIG('dialog_binding', { ...GOOD_BIND, [key]: bad }) : FINAL({ ...GOOD_FINAL, [key]: bad });
    const e = await bridgeError(reply);
    assert.equal(Object.hasOwn(e, key), false, `${key} ${JSON.stringify(bad)} kept by the bridge`);
    dropped++;
  }
  // One production chain per field with a hostile value: the row keeps the other facts and drops that one.
  for (const key of NEW_KEYS) {
    const bindingKey = ['dialogAmbiguity', 'dialogCounts'].includes(key);
    const reply = bindingKey ? AMBIG('dialog_binding', { ...GOOD_BIND, [key]: SECRET.title }) : FINAL({ ...GOOD_FINAL, [key]: `${SECRET.title}` });
    const r = await chain(reply);
    assert.equal(key in (r.row || {}), false, `${key}: row ${JSON.stringify(r.row)}`);
    const rest = bindingKey ? GOOD_BIND : GOOD_FINAL;
    for (const k of Object.keys(rest).filter(k => k !== key)) assert.equal(r.row[k], rest[k], `${key}: ${k} lost`);
    clean(r, key);
  }
  // Good values outside their scope.
  for (const [label, reply] of [
    ['final facts on another probe point', FINAL({ ...GOOD_FINAL, dialogProbePoint: 'native_walk_guard' })],
    ['final facts at dialog_binding', { ...FINAL(GOOD_FINAL), stage: 'dialog_binding' }],
    ['final facts on dialog_ambiguous', AMBIG('dialog_inspect', GOOD_FINAL)],
    ['ambiguity facts on dialog_probe_unknown', FINAL({ ...GOOD_BIND, dialogCandSubrole: undefined, dialogCandSize: undefined, dialogCandRoles: undefined })],
    ['ambiguity facts at dialog_identity', AMBIG('dialog_identity', GOOD_BIND)],
    ['a rect kind at inspect, counts at inspect, candidate facts at inspect', AMBIG('dialog_inspect', GOOD_BIND)],
    ['candidates at binding', AMBIG('dialog_binding', { dialogAmbiguity: 'candidates' })]]) {
    const e = await bridgeError(reply);
    assert.deepEqual(ownFacts(e), {}, `${label}: ${JSON.stringify(ownFacts(e))}`);
    dropped++;
  }
  evidence.push(`bridge-drops: ${dropped} malformed or out-of-scope values dropped by bridge.js; 6 hostile chains: only the planted field lost`);
});

add('guard', 'index-drops', 'index.js on its own (production captureNativeErrorFacts → the CALL record): keeps each fact from its set / pattern on its code, stage and point; drops malformed values, values only on error.reply, out-of-scope values and getters', async () => {
  const planted = (code, stage, facts) => Object.assign(new bridge.BridgeError(code, 'x'), { stage, inputDelivery: 'not_sent', ...facts });
  const finalError = facts => planted('dialog_probe_unknown', 'dialog_inspect', { dialogProbePoint: 'native_dialog_final', ...facts });
  const bindError = facts => planted('dialog_ambiguous', 'dialog_binding', facts);
  assert.deepEqual(recordFacts(finalError(GOOD_FINAL)), GOOD_FINAL);
  assert.deepEqual(recordFacts(bindError(GOOD_BIND)), GOOD_BIND);
  assert.deepEqual(recordFacts(planted('dialog_ambiguous', 'dialog_inspect', { dialogAmbiguity: 'candidates' })), { dialogAmbiguity: 'candidates' });
  assert.deepEqual(recordFacts(Object.assign(finalError(GOOD_FINAL), { code: 'system_dialog', systemDialogFrom: 'dialog_probe_unknown' })), GOOD_FINAL);
  for (const w of [...SUBROLES, 'none', 'other']) assert.equal(recordFacts(finalError({ dialogCandSubrole: w })).dialogCandSubrole, w);
  for (const w of ['deadline', 'no_buttons', 'no_title']) assert.equal(recordFacts(finalError({ dialogFinalReason: w })).dialogFinalReason, w);
  for (const w of ['tiny', 'small', 'medium', 'large', 'unknown']) assert.equal(recordFacts(bindError({ dialogCandSize: w })).dialogCandSize, w);
  for (const w of ['rect_no_chrome_row', 'rect_many_chrome_rows']) assert.equal(recordFacts(bindError({ dialogAmbiguity: w })).dialogAmbiguity, w);
  assert.equal(recordFacts(bindError({ dialogCounts: 'c64s64r64' })).dialogCounts, 'c64s64r64');
  assert.equal(recordFacts(finalError({ dialogCandRoles: 'b99t99f99e600' })).dialogCandRoles, 'b99t99f99e600');
  let n = 0;
  for (const [key, bads] of Object.entries(BAD)) for (const bad of bads) {
    const e = ['dialogAmbiguity', 'dialogCounts'].includes(key) ? bindError({ ...GOOD_BIND, [key]: bad }) : finalError({ ...GOOD_FINAL, [key]: bad });
    assert.equal(key in recordFacts(e), false, `${key} ${JSON.stringify(bad)} kept by index.js`); n++;
  }
  const scoped = [
    ['final facts on another point', planted('dialog_probe_unknown', 'dialog_inspect', { dialogProbePoint: 'native_children_read', ...GOOD_FINAL })],
    ['final facts at binding', planted('dialog_probe_unknown', 'dialog_binding', { dialogProbePoint: 'native_dialog_final', ...GOOD_FINAL })],
    ['facts on another code', planted('dialog_identity_mismatch', 'dialog_binding', { dialogProbePoint: 'native_dialog_final', ...GOOD_FINAL, ...GOOD_BIND })],
    ['system_dialog from native_read_unknown', Object.assign(finalError(GOOD_FINAL), { code: 'system_dialog', systemDialogFrom: 'native_read_unknown' })],
    ['binding facts at inspect', planted('dialog_ambiguous', 'dialog_inspect', GOOD_BIND)],
    ['binding facts at dialog_identity', planted('dialog_ambiguous', 'dialog_identity', GOOD_BIND)],
    ['candidates at binding', bindError({ dialogAmbiguity: 'candidates' })],
    ['ambiguity facts on dialog_probe_unknown', finalError({ dialogAmbiguity: 'candidates', dialogCounts: 'c1s1r1' })],
    ['facts only on error.reply', Object.assign(finalError({}), { reply: { ...GOOD_FINAL } })]];
  for (const [label, e] of scoped) assert.deepEqual(recordFacts(e), {}, `${label}: ${JSON.stringify(recordFacts(e))}`);
  let ran = false;
  const sneaky = finalError({});
  Object.defineProperty(sneaky, 'dialogCandSize', { get() { ran = true; return 'tiny'; }, enumerable: true });
  assert.deepEqual(recordFacts(sneaky), {}); assert.equal(ran, false, 'index.js ran a getter');
  // A later error of the same call replaces the earlier one's facts (none left over from it).
  assert.deepEqual(recordFacts(bindError(GOOD_BIND), finalError(GOOD_FINAL)), GOOD_FINAL);
  assert.deepEqual(recordFacts(finalError(GOOD_FINAL), planted('dialog_probe_unknown', 'dialog_inspect', { dialogProbePoint: 'native_walk_guard' })), {});
  evidence.push(`index-drops: every word in its set kept; ${n} malformed and ${scoped.length} out-of-scope errors and a getter dropped by index.js alone`);
});

add('guard', 'row-drops','index.js and settings.activityRecord re-check: hostile values set on the error after the bridge (own data only: a getter never runs), good values on another code, and direct activityRecord values out of set / pattern / scope never reach the row', async () => {
  const planted = (code, stage, facts) => Object.assign(new bridge.BridgeError(code, 'x'), { stage, inputDelivery: 'not_sent', ...facts });
  for (const [label, error, keep] of [
    ['hostile final facts', planted('dialog_probe_unknown', 'dialog_inspect', { dialogProbePoint: 'native_dialog_final',
      dialogFinalReason: SECRET.title, dialogCandSubrole: SECRET.subrole, dialogCandSize: SECRET.text, dialogCandRoles: 'b1t1f1e601' }), {}],
    ['hostile binding facts', planted('dialog_ambiguous', 'dialog_binding', { dialogAmbiguity: SECRET.title, dialogCounts: 'c99s1r1',
      dialogCandSubrole: 'AXStandardWindow', dialogCandSize: 'Small', dialogCandRoles: `b1t1f1e1 ${SECRET.label}` }), {}],
    ['good final facts on another code', planted('dialog_identity_mismatch', 'dialog_binding', { dialogProbePoint: 'native_dialog_final', ...GOOD_FINAL, ...GOOD_BIND }), {}],
    ['good final facts on another point', planted('dialog_probe_unknown', 'dialog_inspect', { dialogProbePoint: 'native_children_read', ...GOOD_FINAL }), {}],
    ['good binding facts at inspect', planted('dialog_ambiguous', 'dialog_inspect', GOOD_BIND), {}],
    ['candidates at inspect only', planted('dialog_ambiguous', 'dialog_inspect', { ...GOOD_BIND, dialogAmbiguity: 'candidates' }), { dialogAmbiguity: 'candidates' }]]) {
    await world({ dialog: error });
    const r = await run('read_page', { tab: 10 });
    assert.deepEqual(rowFacts(r.row), keep, `${label}: row ${JSON.stringify(r.row)}`);
    clean(r, label);
  }
  // A getter on the error is never run, and its value never reaches the row.
  let ran = false;
  const sneaky = planted('dialog_probe_unknown', 'dialog_inspect', { dialogProbePoint: 'native_dialog_final' });
  Object.defineProperty(sneaky, 'dialogFinalReason', { get() { ran = true; return 'no_buttons'; }, enumerable: true });
  await world({ dialog: sneaky });
  const g = await run('read_page', { tab: 10 });
  assert.equal('dialogFinalReason' in g.row, false, `getter value on the row: ${JSON.stringify(g.row)}`);
  assert.equal(ran, false, 'a getter on the error ran');
  // settings.activityRecord on its own: each value in scope kept; out of set, pattern or scope dropped.
  const rec = o => S.activityRecord({ tool: 'read_page', ok: false, ...o });
  const final = o => rec({ code: 'dialog_probe_unknown', stage: 'dialog_inspect', dialogProbePoint: 'native_dialog_final', ...o });
  const bind = o => rec({ code: 'dialog_ambiguous', stage: 'dialog_binding', ...o });
  for (const w of ['deadline', 'no_buttons', 'no_title']) assert.equal(final({ dialogFinalReason: w }).dialogFinalReason, w);
  for (const w of [...SUBROLES, 'none', 'other']) { assert.equal(final({ dialogCandSubrole: w }).dialogCandSubrole, w); assert.equal(bind({ dialogCandSubrole: w }).dialogCandSubrole, w); }
  for (const w of ['tiny', 'small', 'medium', 'large', 'unknown']) assert.equal(final({ dialogCandSize: w }).dialogCandSize, w);
  for (const w of ['b0t0f0e0', 'b99t99f99e600', 'b1t22f3e456']) assert.equal(bind({ dialogCandRoles: w }).dialogCandRoles, w);
  for (const w of ['rect_no_chrome_row', 'rect_many_chrome_rows', 'rect_shared_by_windows']) assert.equal(bind({ dialogAmbiguity: w }).dialogAmbiguity, w);
  assert.equal(rec({ code: 'dialog_ambiguous', stage: 'dialog_inspect', dialogAmbiguity: 'candidates' }).dialogAmbiguity, 'candidates');
  for (const w of ['c0s0r0', 'c64s64r64', 'c1s12r3']) assert.equal(bind({ dialogCounts: w }).dialogCounts, w);
  let n = 0;
  for (const [key, bads] of Object.entries(BAD)) for (const bad of bads) {
    assert.equal(key in final({ [key]: bad }), false, `${key} ${JSON.stringify(bad)}`);
    assert.equal(key in bind({ [key]: bad }), false, `${key} ${JSON.stringify(bad)}`); n += 2;
  }
  const scoped = [
    final({ ...GOOD_BIND, dialogCandSubrole: undefined, dialogCandSize: undefined, dialogCandRoles: undefined }),   // ambiguity facts on dialog_probe_unknown
    rec({ code: 'dialog_probe_unknown', stage: 'dialog_inspect', dialogProbePoint: 'native_text_value', ...GOOD_FINAL }),
    rec({ code: 'dialog_probe_unknown', stage: 'dialog_binding', dialogProbePoint: 'native_dialog_final', ...GOOD_FINAL }),
    rec({ code: 'page_dialog', stage: 'dialog_inspect', dialogProbePoint: 'native_dialog_final', ...GOOD_FINAL, ...GOOD_BIND }),
    rec({ code: 'system_dialog', systemDialogFrom: 'native_read_unknown', stage: 'dialog_inspect', dialogProbePoint: 'native_dialog_final', ...GOOD_FINAL }),
    rec({ code: 'dialog_ambiguous', stage: 'dialog_identity', ...GOOD_BIND }),
    rec({ code: 'dialog_ambiguous', stage: 'dialog_inspect', ...GOOD_BIND, dialogAmbiguity: 'rect_no_chrome_row' }),
    bind({ dialogAmbiguity: 'candidates', dialogFinalReason: 'no_buttons' })];
  for (const [i, out] of scoped.entries()) assert.deepEqual(rowFacts(out), {}, `scope ${i}: ${JSON.stringify(rowFacts(out))}`);
  evidence.push(`row-drops: 6 production-path errors and a getter; activityRecord: ${n} malformed values and ${scoped.length} out-of-scope records dropped, every word in its set kept`);
});

add('guard', 'privacy', 'no window title, dialog text, button label, subrole text or URL from the synthetic Chrome reaches a native reply\'s facts, a bridge error\'s facts, a row or a receipt, on every refusal kind', async () => {
  const worlds = [{ windows: [candidate({ AXSubrole: SECRET.subrole })] },
    { windows: [candidate({ AXTitle: 7, children: [button(), text(1), field()] })] },
    { windows: [candidate(), candidate({ name: 'cand2', num: 22 })] },
    { ...bindable(), chrome: [chromeRow(1, 9, [0, 0, 900, 600])] }];
  let rows = 0;
  for (const w of worlds) {
    const reply = nativeReply(w);
    const r = await chain(reply);
    assert.ok(r.isError); clean(r, JSON.stringify(ownFacts(reply)), reply);
    for (const v of Object.values(ownFacts(r.bridgeError))) assert.match(String(v), /^(?:[a-z_]+|AX[A-Za-z]+|b\d{1,2}t\d{1,2}f\d{1,2}e\d{1,3}|c\d{1,2}s\d{1,2}r\d{1,2})$/);
    rows += r.rows.length;
  }
  evidence.push(`privacy: ${worlds.length} native worlds, ${rows} rows: no planted text`);
});

/* ------------------------------------------------------------ run */

let passed = 0, failed = 0;
for (const kind of ['new', 'guard', 'kept']) {
  for (const c of cases.filter(x => x.kind === kind && (!ONLY || ONLY.includes(x.name)))) {
    try { await c.fn(); passed++; console.log(`  ok    [${kind}] ${c.name}: ${c.label}`); }
    catch (e) { failed++; console.log(`  FAIL ${c.name} [${kind}]: ${c.label}\n${e.stack}`); }
  }
}
assert.ok(passed + failed > 0, `no case named ${ONLY}`);
idx.__resetPanelTaskForTests();
for (const line of evidence) console.log(`  evidence  ${line}`);
console.log(`\ndialogdiag1 tests: ${passed} passed, ${failed} failed.`);
await rm(tmp, { recursive: true, force: true }).catch(() => {});
process.exit(failed ? 1 : 0);
