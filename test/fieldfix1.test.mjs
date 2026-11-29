#!/usr/bin/env node
/* FIELDFIX1 (batch 18): four field problems of the 2026-11-24 live run (installed build 0e073a5; base of this branch 5aaf980).
 *
 *  P1 strip    A link's status bubble refused every call with dialog_probe_unknown at native_attribute_read (no candidate facts
 *              on the row). An extra Chrome window some AX reads of which fail is not a dialog when it reads as AXWindow /
 *              AXHelpTag, AXModal, AXFocused, AXMain each a CFBoolean false, and is under 48 pt tall (the unreadable-strip rule,
 *              native-chrome.swift axPageDialog: case "subrole" when its AXSubrole read fails, case "walk" when its walk does).
 *              The refusal row now says which read failed (dialogReadAt / dialogReadStatus / dialogReadDepth) and why the rule
 *              did not pass the window (dialogQuietFail); a call that went on past such a window says so (dialogQuiet).
 *  P3 scroll   The first click on a freshly opened list ran out of wheel bursts (12) far from its target; the same call then
 *              succeeded from there. Past 12, a burst is still sent while the last one brought the aim a notch closer, up to 24.
 *              A target_offscreen row says why the loop stopped (scrollReason, scrollBursts, scrollNotches).
 *  P4 held     input_held ("L") at a takeover's start, nobody at the keyboard; cause not established. The refusal now carries the
 *              readings that would settle it (helper heldDiag → row heldKeys, heldCombined, heldHidDownMs, heldCombinedDownMs,
 *              heldOwnMs, heldSeen, heldGapMs, heldClear) and the end reply says which key codes the session posted when.
 *  P2 (agent-navigated tabs marked taken_over) is tested in test/close-own-tab.test.mjs (FIELDFIX1 cases).
 *
 * P1 compiles the real src/native-chrome.swift with synthetic AX (test/tooltip2.test.mjs's doubles); the JS hops run in
 * production code (bridge.js functions in a vm, settings.activityRecord, index.js callTool with a fake bridge). P3 runs the
 * production scrollToTarget in a vm over a simulated page. P4 runs the production bin/cgevent in dry-run sessions and the
 * production noteHeldDiag in a vm. Nothing reaches Chrome, AX, the input helper's real mode or the screen.
 * Run against another checkout's sources (the base, to show these cases fail there) by copying this file into it.
 * FIELDFIX1_CASE=<name>[,…] runs those cases. */
import './isolate-settings.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import readline from 'node:readline';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const tmp = await mkdtemp(path.join(os.tmpdir(), 'cb-fieldfix1-'));
for (const k of Object.keys(process.env)) if (/^(CLAUDE_CODE_|KITTY_)/.test(k) || k === 'CLAUDECODE') delete process.env[k];
Object.assign(process.env, {
  HOME: path.join(tmp, 'home'), TMPDIR: tmp,
  CHROME_BRIDGE_TAB_DIR: path.join(tmp, 'tabs'), CHROME_BRIDGE_LOCK: path.join(tmp, 'lock', 'input.lock'),
  CHROME_BRIDGE_AGENT_STATE: path.join(tmp, 'agent-window.json'), CHROME_BRIDGE_NOTIFY: '0', CHROME_BRIDGE_AGENT_NAME: 'fieldfix1-test',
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
const G = await import('../src/guard.js');
const ACTIVITY = process.env.CHROME_BRIDGE_ACTIVITY;
const TAB_DIR = process.env.CHROME_BRIDGE_TAB_DIR;
const LOCK = process.env.CHROME_BRIDGE_LOCK;
const ONLY = process.env.FIELDFIX1_CASE ? process.env.FIELDFIX1_CASE.split(',') : null;
const sleep = ms => new Promise(r => setTimeout(r, ms));
idx.__recordForTests(true);
idx.__notifyForTests({ send: () => {}, everyMs: 60_000 });   // no real notification can leave this file

const cases = [];
const add = (problem, name, label, fn) => cases.push({ problem, name, label, fn });
const evidence = [];

/* ============================================================ P1: the real Swift, compiled with synthetic AX */

/** Planted text that must never reach a native reply's facts, a row or a structured receipt. */
const SECRET = { title: 'FF1SECRETTITLE', text: 'FF1SECRETTEXT', label: 'FF1SECRETLABEL', url: 'ff1-secret-path' };
function program(source) {
  const flat = source.replaceAll('static func ', 'func ');
  const fn = name => {
    const a = flat.indexOf(`\nfunc ${name}(`); assert.ok(a >= 0, name);
    return flat.slice(a + 1, flat.indexOf('\n}', a + 1) + 2);
  };
  const member = anchor => {
    const a = source.indexOf('\n' + anchor); assert.ok(a >= 0 && source.indexOf('\n' + anchor, a + 1) < 0, anchor);
    return source.slice(a + 1, source.indexOf('\n    }', a + 1) + 6);
  };
  const model = flat.slice(flat.indexOf('struct DialogFailure:'), flat.indexOf('\nstruct ChromeWin'));
  assert.ok(model.includes('struct PageDialog') && model.includes('struct DialogParent'), 'the dialog model block');
  const run = String.raw`
    do {
        if let d = try Probe().inspect(pid: 7, target: nil) { output = ["ok": true, "open": true, "bound": d.identity != nil, "dialog": d.window.name] }
        else { output = noDialogReply(["ok": true, "known": true, "open": false]) }
    } catch let e as DialogFailure { output = e.json }
    catch is Halt { output = ["error": "terminated"] }
    catch { output = ["error": "other"] }`;
  const directRun = String.raw`
if fixture["direct"] as? Bool == true {
    var why: DialogFailure.Candidate.PassiveFail? = nil
    let w = wins[0]
    let passive = Probe().axIsPassiveChromeWindow(w, subrole: w.attrs[kAXSubroleAttribute] as? String ?? "", until: Date().addingTimeInterval(4), failing: &why)
    output = ["passive": passive, "why": why.map { $0.rawValue as Any } ?? NSNull()]
} else {${run}
}`;
  return String.raw`import Foundation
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
// The passive rule's names, with the SDK's values (HIServices AXRoleConstants.h / AXAttributeConstants.h).
let kAXWindowRole = "AXWindow", kAXUnknownSubrole = "AXUnknown", kAXHelpTagRole = "AXHelpTag"
let kAXModalAttribute = "AXModal", kAXFocusedAttribute = "AXFocused", kAXMainAttribute = "AXMain"
let kAXCheckBoxRole = "AXCheckBox", kAXRadioButtonRole = "AXRadioButton", kAXPopUpButtonRole = "AXPopUpButton"
let kAXMenuButtonRole = "AXMenuButton", kAXComboBoxRole = "AXComboBox", kAXSliderRole = "AXSlider", kAXMenuItemRole = "AXMenuItem"
let kAXIncrementorRole = "AXIncrementor", kAXDisclosureTriangleRole = "AXDisclosureTriangle", kAXColorWellRole = "AXColorWell"
let kAXDateFieldRole = "AXDateField", kAXTimeFieldRole = "AXTimeField", kAXMenuBarItemRole = "AXMenuBarItem"
let kAXListRole = "AXList", kAXTableRole = "AXTable", kAXOutlineRole = "AXOutline", kAXBrowserRole = "AXBrowser"
let kAXRowRole = "AXRow", kAXCellRole = "AXCell"
let fixture = try! JSONSerialization.jsonObject(with: Data(CommandLine.arguments[1].utf8)) as! [String: Any]
// The scan's clock (its 4 s deadline): fixture "clockAt" (element:attribute) moves it past the deadline at that read.
var clock = 0.0
struct Date: Comparable {
    let value: Double
    init() { value = clock }
    init(_ value: Double) { self.value = value }
    func addingTimeInterval(_ seconds: Double) -> Date { Date(value + seconds) }
    static func < (a: Date, b: Date) -> Bool { a.value < b.value }
}
// The Probe's own clock (its budget): fixture "uptimeAt" moves it past the budget at that read.
var uptime = 0.0
struct ProcessInfo { static let processInfo = ProcessInfo(); var systemUptime: Double { uptime } }
// A Stop: fixture "stopAt" makes every later checkpoint throw.
enum Halt: Error { case terminated }
var stopped = false
enum AXValueType { case cgPoint, cgSize }
final class AXValue { let size: CGSize, type: AXValueType; init(_ size: CGSize, _ type: AXValueType) { self.size = size; self.type = type } }
func AXValueGetTypeID() -> Int { 4 }
func AXValueGetType(_ v: AXValue) -> AXValueType { v.type }
func AXValueGetValue(_ v: AXValue, _ type: AXValueType, _ out: UnsafeMutableRawPointer) -> Bool {
    guard type == .cgSize, v.type == .cgSize else { return false }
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
        if let s = row["size"] as? [Double] { attrs[kAXSizeAttribute] = AXValue(CGSize(width: s[0], height: s[1]), .cgSize) }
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
// A read not immediately preceded by setting this element's messaging timeout (always the Probe's 25 ms) is "unbounded".
var bounded: String? = nil, unbounded = 0
let statuses = fixture["status"] as? [String: Int] ?? [:]
// "statusOnce": that status for the first read of element:attribute only (a transient AX miss that clears).
var once = fixture["statusOnce"] as? [String: Int] ?? [:]
enum ApplicationServices {
    static func AXUIElementSetMessagingTimeout(_ e: AXUIElement, _ seconds: Float) -> AXError {
        precondition(seconds == 0.025); bounded = e.name; return .success
    }
    static func AXUIElementCopyAttributeValue(_ e: AXUIElement, _ key: String, _ out: UnsafeMutablePointer<CFTypeRef?>) -> AXError {
        let at = e.name + ":" + key
        reads.append(at)
        if bounded != e.name { unbounded += 1 }
        bounded = nil
        if fixture["clockAt"] as? String == at { clock = 5 }
        if fixture["uptimeAt"] as? String == at { uptime = 5 }
        if fixture["stopAt"] as? String == at { stopped = true }
        if let code = once.removeValue(forKey: at) { return AXError(rawValue: Int32(code))! }
        if let code = statuses[at] { return AXError(rawValue: Int32(code))! }
        guard let value = e.attrs[key] else { return .noValue }
        out.pointee = value; return .success
    }
}
var wins = (fixture["windows"] as? [[String: Any]] ?? []).map { AXUIElement($0) }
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
${flat.includes('\nfunc noDialogReply(') ? fn('noDialogReply') : 'func noDialogReply(_ r: [String: Any]) -> [String: Any] { r }'}
${fn('sameRect')}
${fn('bindDialog')}
final class Probe {
    let deadline: Double = 4, axMessagingTimeout: Float = 0.025
    var firstFailure: Error? = nil, axRetries = 0, axLastError: Int? = nil
    let checkpoint: () throws -> Void = { if stopped { throw Halt.terminated } }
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
    // The four benign kinds are exercised by their own tests (none of the captured windows is one of them).
    func axIsWindowSharingIndicator(_ e: AXUIElement) -> Bool { false }
    func axIsInputSourceIndicator(_ e: AXUIElement, pid: pid_t) -> Bool { false }
    func axIsChromeTranslationBubble(_ e: AXUIElement) -> Bool { false }
    func axIsChromePermissionPrompt(_ e: AXUIElement, pid: pid_t) -> Bool { false }
    func axRetryPause(until deadline: Date) {}
${fn('axPageDialog')}
${fn('axIsPassiveChromeWindow')}
${fn('axDialogCandidateLook')}
${fn('dialogAX')}
${fn('inspectBoundDialog')}
}
var output: [String: Any] = [:]
do {${run}
}
// FIELDFIX1: "windows2": a second scan in the same process (the helper's Owner keeps one), its reply in place of the first's.
if let second = fixture["windows2"] as? [[String: Any]] {
    wins = second.map { AXUIElement($0) }
    let first = output
    do {${run}
}
    output["first"] = first
}
output["reads"] = reads
output["unbounded"] = unbounded
print(String(data: try! JSONSerialization.data(withJSONObject: output, options: [.sortedKeys]), encoding: .utf8)!)
`;
}

function compile(label, code) {
  const dir = path.join(tmp, label); fs.mkdirSync(dir);
  const file = path.join(dir, 'main.swift'), binary = path.join(dir, 'probe');
  fs.writeFileSync(file, code);
  return new Promise((resolve, reject) => {
    const child = spawn('/usr/bin/swiftc', ['-module-cache-path', path.join(dir, 'cache'), file, '-o', binary], { stdio: ['ignore', 'ignore', 'pipe'] });
    let stderr = '';
    child.stderr.on('data', d => { stderr += d; });
    child.on('error', reject);
    child.on('close', code => code === 0 ? resolve(binary) : reject(new Error(`swiftc ${label} exited ${code}: ${stderr}`)));
  });
}
const source = fs.readFileSync(new URL('../src/native-chrome.swift', import.meta.url), 'utf8');
const currentBin = await compile('current', program(source));
const runBin = world => {
  const r = spawnSync(currentBin, [JSON.stringify(world)], { encoding: 'utf8', timeout: 30_000 });
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(r.stdout);
};
const behaviour = o => { const { reads, unbounded, message, inputDelivery, ...rest } = o; return rest; };

const st = (name, kids = []) => ({ name, AXRole: 'AXStaticText', AXValue: `${SECRET.text} ${name}`, children: kids });
/** A static text whose AXValue cannot be read (noValue): what a status bubble's label may answer. */
const mute = (name, kids = []) => ({ name, AXRole: 'AXStaticText', children: kids });
const grp = (name, kids = []) => ({ name, AXRole: 'AXGroup', children: kids });
const el = (name, role, kids = [], o = {}) => ({ name, AXRole: role, children: kids, ...o });
const button = (name, title = SECRET.label) => el(name, 'AXButton', [], { AXTitle: title });
const FLAGS = { AXModal: false, AXFocused: false, AXMain: false };
/** The status bubble as the rule needs it: AXWindow, not modal / focused / main, 480 × 26 pt, a label in a group; no AXSubrole
 * (its read answers noValue). */
const bubble = (o = {}) => ({ name: 'bubble', num: 61, AXRole: 'AXWindow', ...FLAGS, size: [480, 26], rect: [0, 874, 480, 26],
  children: [grp('b1', [st('b2')])], ...o });
/** The bubble expanded to a long URL (wider than the passive rule's 600 pt), AXUnknown, its label's AXValue unreadable. */
const wide = (o = {}) => bubble({ AXSubrole: 'AXUnknown', size: [1100, 26], rect: [0, 874, 1100, 26], children: [grp('b1', [mute('b2')])], ...o });
const standard = (num = 11, rect = [0, 0, 800, 600], o = {}) => ({ name: `std${num}`, num, AXRole: 'AXWindow', AXSubrole: 'AXStandardWindow',
  AXMinimized: false, AXTitle: SECRET.title, rect, ...o });
const realDialog = (o = {}) => ({ name: 'cand', num: 21, AXRole: 'AXWindow', AXSubrole: 'AXDialog', AXTitle: SECRET.title,
  rect: [100, 100, 300, 140], size: [300, 140], children: [st('dtext'), button('dbutton', 'OK')], ...o });
const bindable = (cand = realDialog(), ...extra) => ({ windows: [standard(), cand, ...extra], chrome: [{ id: 1, tabId: 9, rect: [0, 0, 800, 600], minimized: false }],
  cg: [{ num: cand.num, rect: cand.rect, layer: 3 }, { num: 11, rect: [0, 0, 800, 600], layer: 0 }] });
const READ_STOP = point => ({ ok: false, error: 'dialog_probe_unknown', stage: 'dialog_inspect', dialogProbePoint: point });
/** The field row's native reply (2026-11-24 03:16 – 12:10): the point, nothing else. */
const FIELD = READ_STOP('native_attribute_read');

add('P1', 'strip-subrole', 'the status bubble, its AXSubrole unreadable: no dialog (case subrole), the read named; at the base the field row (native_attribute_read, no other fact)', () => {
  const r = runBin({ windows: [standard(), bubble()] });
  evidence.push(`strip-subrole: ${JSON.stringify(behaviour(r))}; reads ${r.reads.length}`);
  assert.deepEqual(behaviour(r), { ok: true, known: true, open: false, dialogQuiet: 'subrole', dialogReadAt: 'subrole', dialogReadStatus: 'no_value', dialogReadDepth: 0 },
    `field row reproduced? ${JSON.stringify(behaviour(r))}`);
  assert.equal(r.unbounded, 0, 'a read without the messaging timeout');
  assert.ok(r.reads.includes('bubble:AXModal') && r.reads.includes('bubble:AXFocused') && r.reads.includes('bubble:AXMain'), 'the flags were read');
  // An unsupported AXSubrole (the other "not there" status) is the same.
  const u = runBin({ windows: [bubble()], status: { 'bubble:AXSubrole': -25205 } });
  assert.deepEqual(behaviour(u), { ok: true, known: true, open: false, dialogQuiet: 'subrole', dialogReadAt: 'subrole', dialogReadStatus: 'unsupported', dialogReadDepth: 0 });
});

add('P1', 'strip-walk', 'the bubble expanded past 600 pt (AXUnknown), its label\'s AXValue unreadable, or a children read failing: no dialog (case walk), the read named', () => {
  const r = runBin({ windows: [standard(), wide()] });
  evidence.push(`strip-walk: ${JSON.stringify(behaviour(r))}`);
  assert.deepEqual(behaviour(r), { ok: true, known: true, open: false, dialogQuiet: 'walk', dialogReadAt: 'value', dialogReadStatus: 'no_value', dialogReadDepth: 2 });
  const c = runBin({ windows: [bubble({ AXSubrole: 'AXUnknown', size: [300, 26] })], status: { 'b1:AXChildren': -25200 } });
  assert.deepEqual(behaviour(c), { ok: true, known: true, open: false, dialogQuiet: 'walk', dialogReadAt: 'children', dialogReadStatus: 'failure', dialogReadDepth: 1 });
  const role = runBin({ windows: [wide({ children: [grp('b1', [{ name: 'norole', children: [] }])] })] });
  assert.deepEqual(behaviour(role), { ok: true, known: true, open: false, dialogQuiet: 'walk', dialogReadAt: 'role', dialogReadStatus: 'no_value', dialogReadDepth: 2 });
});

add('P1', 'strip-beside-dialog', 'a real page dialog beside the bubble is never passed: found at inspect, then refused at binding (the binding cannot read the bubble\'s AXSubrole: a residual, the base refused it at inspect); beside the wide bubble: dialog_ambiguous as before; without the bubble it binds', () => {
  const r = runBin(bindable(realDialog(), bubble()));
  evidence.push(`strip-beside-dialog: ${JSON.stringify({ error: r.error, stage: r.stage })}`);
  assert.equal(r.error, 'dialog_probe_unknown', JSON.stringify(behaviour(r))); assert.equal(r.stage, 'dialog_binding');
  assert.ok(r.reads.includes('cand:AXTitle'), 'the dialog was found by the scan');
  const w = runBin(bindable(realDialog(), wide()));
  assert.equal(w.error, 'dialog_ambiguous', `two candidates stay ambiguous as before: ${JSON.stringify(behaviour(w))}`);
  const d = runBin(bindable(realDialog()));
  assert.equal(d.open, true); assert.equal(d.bound, true);
});

add('P1', 'strip-refused', 'not a strip, so the old refusal stands, now saying why: 60 pt tall, modal / focused / main, not a window or help tag, an answering role, a sheet, another subrole, no size, a button seen before the failed read', () => {
  const words = [];
  const refused = (label, world, point, fail, extra = {}) => {
    const r = runBin(world);
    const want = { ...READ_STOP(point), ...extra, dialogQuietFail: fail };
    const got = Object.fromEntries(Object.entries(behaviour(r)).filter(([k]) => k in want));
    assert.deepEqual(got, want, `${label}: ${JSON.stringify(behaviour(r))}`);
    words.push(`${label}→${fail}`);
  };
  refused('tall', { windows: [bubble({ size: [480, 60] })] }, 'native_attribute_read', 'height', { dialogReadAt: 'subrole' });
  refused('tall walk', { windows: [wide({ size: [1100, 60] })] }, 'native_attribute_read', 'height', { dialogReadAt: 'value' });
  refused('modal', { windows: [bubble({ AXModal: true })] }, 'native_attribute_read', 'modal');
  refused('focused', { windows: [bubble({ AXFocused: true })] }, 'native_attribute_read', 'focused');
  refused('main', { windows: [bubble({ AXMain: true })] }, 'native_attribute_read', 'main');
  refused('modal absent', { windows: [bubble({ AXModal: undefined })] }, 'native_attribute_read', 'modal');
  refused('modal a number', { windows: [bubble({ AXModal: 0 })] }, 'native_attribute_read', 'modal');
  refused('role sheet', { windows: [bubble({ AXRole: 'AXSheet' })] }, 'native_attribute_read', 'role');
  refused('button', { windows: [bubble({ children: [grp('b1', [st('b2'), button('bb')])] })] }, 'native_attribute_read', 'answer_role');
  refused('size absent', { windows: [bubble({ size: undefined })] }, 'native_attribute_read', 'height');
  refused('zero height', { windows: [bubble({ size: [480, 0] })] }, 'native_attribute_read', 'height');
  // A JS-dialog-like and a permission-like window whose AXSubrole cannot be read: buttons (and their height) keep them refused.
  refused('js-like', { windows: [bubble({ size: [420, 150], children: [st('msg'), button('ok', 'OK')] })] }, 'native_attribute_read', 'answer_role');
  refused('perm-like', { windows: [bubble({ size: [320, 160], children: [st('msg'), button('allow', 'Allow'), button('block', 'Block')] })] },
    'native_attribute_read', 'answer_role');
  refused('dialog subrole', { windows: [wide({ AXSubrole: 'AXDialog' })] }, 'native_attribute_read', 'subrole');
  // The walk case takes the passive rule's word: a modal, focused or main wide window, or one that is not a window or help tag.
  refused('walk modal', { windows: [wide({ AXModal: true })] }, 'native_attribute_read', 'modal', { dialogReadAt: 'value' });
  refused('walk focused', { windows: [wide({ AXFocused: true })] }, 'native_attribute_read', 'focused');
  refused('walk main', { windows: [wide({ AXMain: true })] }, 'native_attribute_read', 'main');
  refused('walk role', { windows: [wide({ AXRole: 'AXGroup' })] }, 'native_attribute_read', 'role');
  refused('button first', { windows: [wide({ children: [grp('b1', [button('bb'), mute('b2')])] })] }, 'native_attribute_read', 'answer_role');
  refused('unlabelled button', { windows: [wide({ children: [grp('b1', [el('bb', 'AXButton', [], { AXTitle: '' })])] })] }, 'native_attribute_read',
    'answer_role', { dialogReadAt: 'description' });
  refused('sheet', { windows: [standard(11, [0, 0, 800, 600], { AXSheets: [{ name: 'sheet', num: 71, AXRole: 'AXSheet', size: [300, 20],
    rect: [10, 10, 300, 20], children: [mute('sh1')] }] })] }, 'native_attribute_read', 'sheet');
  evidence.push(`strip-refused: ${words.join(', ')}`);
});

add('P1', 'strip-kept', 'unchanged: a transient AXSubrole status still rescans and refuses with its retries (no strip facts); a tip still passes silently; a real dialog still binds with identical reads', () => {
  const t = runBin({ windows: [bubble()], status: { 'bubble:AXSubrole': -25204 } });
  assert.equal(t.dialogProbePoint, 'native_attribute_read'); assert.equal(t.axRetries, 4);
  for (const k of ['dialogQuiet', 'dialogReadAt', 'dialogQuietFail']) assert.equal(k in t, false, `${k}: ${JSON.stringify(t)}`);
  const tip = runBin({ windows: [bubble({ AXSubrole: 'AXUnknown', AXRole: 'AXHelpTag', size: [223, 22] })] });
  assert.deepEqual(behaviour(tip), { ok: true, known: true, open: false }, 'a readable tip is TOOLTIP2\'s pass: no strip facts');
  const d = runBin(bindable());
  assert.equal(d.open, true); assert.equal(d.bound, true);
  assert.equal(d.reads.some(x => x.startsWith('bubble')), false);
});

add('P1', 'strip-once', 'a pass is said only for the scan that made it: the next scan in the same process (the helper keeps one) without the strip answers plain "no dialog"', () => {
  const r = runBin({ windows: [bubble()], windows2: [standard()] });
  assert.equal(r.first?.dialogQuiet, 'subrole', JSON.stringify(r.first));
  assert.deepEqual(behaviour(r), { ok: true, known: true, open: false, first: r.first });
});

add('P1', 'strip-privacy', 'no planted title, text or label reaches a strip reply or refusal', () => {
  for (const world of [{ windows: [bubble()] }, { windows: [wide()] }, { windows: [bubble({ size: [480, 60] })] }]) {
    const r = JSON.stringify(behaviour(runBin(world)));
    for (const s of Object.values(SECRET)) assert.equal(r.includes(s), false, `${s} in ${r}`);
  }
});

/* ------------------------------------------------------------ P1 hops: bridge, index row, settings */

const bridgeSource = await readFile(new URL('../src/bridge.js', import.meta.url), 'utf8');
const bridgeFn = name => {
  const start = bridgeSource.search(new RegExp(`(?:async )?function ${name}\\(`));
  assert.ok(start >= 0, name);
  return bridgeSource.slice(start, bridgeSource.indexOf('\n}', start) + 2);
};
/** The production bridge.pageDialog (runDriver's parse included) for this chromectl reply: { value } or { error }. */
async function viaBridge(reply) {
  const ctx = vm.createContext({
    BridgeError: bridge.BridgeError, humanMessage: bridge.humanMessage, WARM_ON: false, CHROMECTL: '/synthetic/chromectl',
    process: { env: {}, stderr: { write() {} } }, takeWarm: () => null, beforeReadRetry() {}, chromeWindowsOf: bridge.chromeWindowsOf,
    runWarm: async () => { throw new Error('no warm process in fieldfix1 test'); },
    execFileP: async () => ({ stdout: JSON.stringify(reply), stderr: '' }),
  });
  vm.runInContext(['driverFailureFacts', 'runDriver', 'dialogTarget', 'pageDialog'].map(bridgeFn).join('\n'), ctx);
  try { return { value: await ctx.pageDialog() }; } catch (error) { return { error }; }
}
const READ_KEYS = ['dialogQuiet', 'dialogReadAt', 'dialogReadStatus', 'dialogReadDepth', 'dialogQuietFail'];
const readFacts = o => Object.fromEntries(READ_KEYS.filter(k => o && Object.hasOwn(o, k)).map(k => [k, o[k]]));

add('P1', 'hop-bridge', 'bridge.js: a pass keeps its closed facts only beside "no page dialog"; a refusal keeps the read facts only at the two read points; every other value is dropped', async () => {
  const pass = { ok: true, known: true, open: false, inputDelivery: 'not_sent', dialogQuiet: 'walk', dialogReadAt: 'value', dialogReadStatus: 'no_value', dialogReadDepth: 2 };
  assert.deepEqual(readFacts((await viaBridge(pass)).value), { dialogQuiet: 'walk', dialogReadAt: 'value', dialogReadStatus: 'no_value', dialogReadDepth: 2 });
  for (const bad of [{ dialogQuiet: 'other' }, { dialogQuiet: SECRET.text }, { dialogQuiet: undefined }]) {
    assert.deepEqual(readFacts((await viaBridge({ ...pass, ...bad })).value), {}, JSON.stringify(bad));
  }
  assert.deepEqual(readFacts((await viaBridge({ ...pass, dialogReadAt: SECRET.text, dialogReadDepth: 13, dialogReadStatus: 'x' })).value), { dialogQuiet: 'walk' });
  const open = { ok: true, known: true, open: true, inputDelivery: 'not_sent', title: 't', texts: [], buttons: ['OK'], hasField: false,
    identity: { version: 1, chromePid: 42, tabId: 10, windowId: 7, cgWindow: 70, dialogCgWindow: 71, token: 'd'.repeat(64) },
    blocker: 'page_js_dialog', dialogQuiet: 'walk', dialogReadAt: 'value', dialogReadStatus: 'no_value', dialogReadDepth: 2, dialogQuietFail: 'height' };
  const opened = await viaBridge(open);
  assert.equal(opened.value?.open, true, `an open dialog reply: ${opened.error?.code} ${opened.error?.dialogProbePoint}`);
  assert.deepEqual(readFacts(opened.value), {}, 'no strip fact beside an open dialog');
  const refusal = { ...READ_STOP('native_attribute_read'), inputDelivery: 'not_sent', dialogReadAt: 'subrole', dialogReadStatus: 'no_value',
    dialogReadDepth: 0, dialogQuietFail: 'height', dialogQuiet: 'walk' };
  const e = (await viaBridge(refusal)).error;
  assert.equal(e.code, 'dialog_probe_unknown');
  assert.deepEqual(readFacts(e), { dialogReadAt: 'subrole', dialogReadStatus: 'no_value', dialogReadDepth: 0, dialogQuietFail: 'height' });
  assert.deepEqual(readFacts((await viaBridge({ ...refusal, dialogProbePoint: 'native_dialog_final' })).error), {}, 'another point');
  assert.deepEqual(readFacts((await viaBridge({ ...refusal, dialogQuietFail: SECRET.label, dialogReadAt: 7 })).error),
    { dialogReadStatus: 'no_value', dialogReadDepth: 0 });
});

add('P1', 'hop-row', 'settings.activityRecord: read facts on a read-stopped refusal (with dialogQuietFail) or beside dialogQuiet on any row; nowhere else', () => {
  const row = o => readFacts(S.activityRecord({ tool: 'read_page', ok: false, ...o }));
  const stop = { code: 'dialog_probe_unknown', stage: 'dialog_inspect', dialogProbePoint: 'native_attribute_read',
    dialogReadAt: 'role', dialogReadStatus: 'failure', dialogReadDepth: 3, dialogQuietFail: 'height' };
  assert.deepEqual(row(stop), { dialogReadAt: 'role', dialogReadStatus: 'failure', dialogReadDepth: 3, dialogQuietFail: 'height' });
  assert.deepEqual(row({ ...stop, code: 'system_dialog', systemDialogFrom: 'dialog_probe_unknown' }), row(stop));
  assert.deepEqual(row({ ...stop, dialogProbePoint: 'native_children_read' }), row(stop));
  assert.deepEqual(row({ ...stop, dialogProbePoint: 'native_dialog_final' }), {});
  assert.deepEqual(row({ ...stop, code: 'page_dialog' }), {});
  const quiet = readFacts(S.activityRecord({ tool: 'read_page', ok: true, dialogQuiet: 'subrole', dialogReadAt: 'subrole', dialogReadStatus: 'no_value',
    dialogReadDepth: 0, dialogQuietFail: 'height' }));
  assert.deepEqual(quiet, { dialogQuiet: 'subrole', dialogReadAt: 'subrole', dialogReadStatus: 'no_value', dialogReadDepth: 0 });
  assert.deepEqual(readFacts(S.activityRecord({ tool: 'read_page', ok: true, dialogReadAt: 'subrole' })), {}, 'no read fact without its scope');
  assert.deepEqual(readFacts(S.activityRecord({ tool: 'read_page', ok: true, dialogQuiet: SECRET.text, dialogReadAt: 'subrole' })), {});
});

/* production callTool → the activity row (read_page with a fake bridge) */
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
  const fake = Object.fromEntries(idx.__bridgeKeysForTests().map(k => [k, async () => { throw new Error(`B.${k} reached in fieldfix1 test`); }]));
  return Object.assign(fake, {
    systemDialogProbe: async () => null,
    pageDialog: async () => { note('dialog probe'); const d = state.dialog; if (d instanceof Error) throw d; return d ?? { ok: true, known: true, open: false }; },
    axMenuState: async () => ({ ok: true, known: false }),
    keepAwake: () => () => {},
    ensureScreenAwake: async () => ({ locked: false, displays: 1, woke: false }),
    pageScript: async (kind, vars = {}) => `fakePage(${JSON.stringify(kind)}, ${JSON.stringify(vars)})`,
    evalInPage: async (src, tab) => {
      note('eval');
      return JSON.parse(vm.runInNewContext(src, { fakePage: (k, v) => JSON.stringify(page(k, v, tab)) }));
    },
    pageContentRect: async () => ({ ok: false }),
    chromeInfo: async tab => target(tab == null ? 10 : Number(tab)),
    listTabs: async () => ({ ok: true, frontmost: 'Google Chrome', chromePid: 42, windows: [{ id: 7, index: 1, minimized: false, mode: 'normal',
      tabs: [10].map(id => ({ id, url: target(id).url, title: `t${id}`, active: true })) }] }),
    cgevent: async args => {
      if (args[0] === 'displays') return { ok: true, displays: [{ id: 1, x: 0, y: 0, w: 1920, h: 1080, main: true }], locked: false, displaysAsleep: false };
      throw new Error(`B.cgevent ${args[0]} reached in fieldfix1 test`);
    },
  });
}
async function world(o = {}) {
  idx.__resetPanelTaskForTests(); idx.__resetLedgerForTests(); idx.__resetNativeTargetsForTests(); idx.__resetShotsForTests();
  idx.__setCallBudgetForTests(100_000);
  S.writeSettings({ inputMode: 'auto', inputSpeed: 3 });
  state = { ...o };
  log = [];
  idx.__setBridgeForTests(fakeBridge());
  await rm(TAB_DIR, { recursive: true, force: true });
  await rm(LOCK, { recursive: true, force: true });
  await T.registerTab(10, target(10).url, { windowId: 7, agentName: 'fieldfix1-test' });
  await rm(ACTIVITY, { force: true });
}
async function run(name, args) {
  const r = await idx.callTool({ params: { name, arguments: args } }, {});
  const rows = (await readFile(ACTIVITY, 'utf8').catch(() => '')).split('\n').filter(Boolean).map(l => JSON.parse(l));
  return { text: r.content.filter(c => c.type === 'text').map(c => c.text).join('\n'), isError: !!r.isError,
    error: r.structuredContent?.error || null, row: rows.at(-1) ?? null, rows };
}

add('P1', 'hop-call', 'production callTool: read_page past an unreadable strip reads the page, its ok row says dialogQuiet and the read; refused by a non-strip, its row says the read and dialogQuietFail; the agent text and receipt carry none of it', async () => {
  const pass = (await viaBridge(runBin({ windows: [standard(), bubble()] }))).value;
  await world({ dialog: pass });
  const ok = await run('read_page', { tab: 10 });
  evidence.push(`hop-call pass: ${ok.isError ? ok.error?.code : 'ok'}; row ${JSON.stringify(readFacts(ok.row))}`);
  assert.equal(ok.isError, false, ok.text);
  assert.match(ok.text, /Readable/);
  assert.deepEqual(readFacts(ok.row), { dialogQuiet: 'subrole', dialogReadAt: 'subrole', dialogReadStatus: 'no_value', dialogReadDepth: 0 });
  for (const k of READ_KEYS) assert.equal(ok.text.includes(k), false, `${k} in the agent text`);
  const native = runBin({ windows: [bubble({ size: [480, 60] })] });
  const refusal = (await viaBridge(native)).error;
  await world({ dialog: refusal });
  const no = await run('read_page', { tab: 10 });
  evidence.push(`hop-call refusal: ${no.error?.code}; row ${JSON.stringify(readFacts(no.row))}`);
  assert.equal(no.error?.code, 'dialog_probe_unknown');
  assert.equal(no.row?.dialogProbePoint, 'native_attribute_read');
  assert.deepEqual(readFacts(no.row), { dialogReadAt: 'subrole', dialogReadStatus: 'no_value', dialogReadDepth: 0, dialogQuietFail: 'height' });
  for (const k of READ_KEYS) assert.equal(k in (no.error || {}), false, `the receipt grew ${k}`);
  const all = JSON.stringify(ok.rows) + JSON.stringify(no.rows) + JSON.stringify(no.error);
  for (const s of Object.values(SECRET)) assert.equal(all.includes(s), false, `${s} leaked`);
});

/* ============================================================ P3: the production scrollToTarget over a simulated page */

const indexSource = await readFile(new URL('../src/index.js', import.meta.url), 'utf8');
const indexFn = name => {
  const start = indexSource.search(new RegExp(`(?:async )?function ${name}\\(`));
  assert.ok(start >= 0, name);
  return indexSource.slice(start, indexSource.indexOf('\n}', start) + 2);
};
/** A document `docH` px tall, a viewport `H` px, a 40 px button at `targetY` (document px); one notch scrolls `px` CSS px.
 * `recedeFrom`: from that burst on, content loading above the target pushes it down as far as the burst scrolled. */
function scrollWorld({ targetY, docH = 40_000, H = 900, px = 40, recedeFrom = Infinity }) {
  let top = 0, ty = targetY;
  const wheels = [];
  const loc = () => {
    const y = ty - top, vis = y > 0 && y + 40 < H ? { x: 100, y, width: 300, height: 40 } : null;
    return { aim: { x: 250, y: y + 20 }, rect: { x: 100, y, width: 300, height: 40 }, visible: vis, hitOk: !!vis, view: { innerHeight: H },
      chain: [{ sig: 'document', document: true, clip: { x: 0, y: 0, width: 1200, height: H }, scrollableY: true, scrollTop: top,
        maxTop: docH - H, wheel: { down: { x: 600, y: 400 }, up: { x: 600, y: 400 } } }] };
  };
  const session = { request: async req => {
    if (req.op === 'status') return {};
    assert.equal(req.op, 'wheel');
    wheels.push(req.notches);
    const before = top;
    top = Math.max(0, Math.min(docH - H, top + (req.dir === 'down' ? 1 : -1) * Math.min(30, req.notches) * px));
    if (wheels.length >= recedeFrom) ty += Math.max(0, top - before - 20);   // only 20 px closer per burst
    return { sent: Math.min(30, req.notches) };
  } };
  const context = vm.createContext({ Map, Set, Math,
    planScrollStep: G.planScrollStep, chainDelta: G.chainDelta, aimClickable: G.aimClickable, MAX_SCROLL_BURSTS: G.MAX_SCROLL_BURSTS,
    MAX_SCROLL_BURSTS_PROGRESS: G.MAX_SCROLL_BURSTS_PROGRESS, scrollProgressed: G.scrollProgressed,
    S: { setting: () => ({ value: 1 }) }, CALL: { getStore: () => null }, conversationInputCheck() {},
    pointerTo: async () => {}, originFor: () => ({}), between: () => 300, sleep: async () => {}, locateTarget: async () => loc() });
  vm.runInContext(['inputSpeedNow', 'settlePause', 'post', 'postedNothing', 'scrollToTarget'].map(indexFn).join('\n'), context);
  const ctx = { step() {}, sent() {}, unsent() {} };
  return { go: () => context.scrollToTarget(session, ctx, 1, 10, loc(), true), wheels };
}

add('P3', 'scroll-far', 'a target ~10 000 px down a freshly opened list (the field\'s shape): reached in one call (more than 12 bursts, each one closer); at the base the loop stops at 12 bursts, too_many', async () => {
  // planScrollStep's burst sizes are random (as in production): 20 runs per distance. 12 bursts reach at most 320 + 11 × 960 px,
  // so every run at 12 000 px needs more than 12.
  const fails = [], bursts = { 8000: [], 10000: [], 12000: [] };
  for (const targetY of [8_000, 10_000, 12_000]) {
    for (let i = 0; i < 20; i++) {
      const w = scrollWorld({ targetY });
      const r = await w.go();
      bursts[targetY].push(r.bursts);
      if (!r.done) fails.push(`${targetY}: ${r.reason} after ${r.bursts}`);
      else assert.ok(r.bursts <= 24, `${targetY}: ${r.bursts} bursts`);
    }
  }
  const range = a => `${Math.min(...a)}–${Math.max(...a)}`;
  evidence.push(`scroll-far: 60 runs, ${fails.length} short; bursts 8000 px ${range(bursts[8000])}, 10000 px ${range(bursts[10000])}, 12000 px ${range(bursts[12000])}`);
  assert.deepEqual(fails, [], `stopped short: ${fails.slice(0, 5).join('; ')}`);
  assert.ok(bursts[12000].every(n => n > 12), `12000 px in 12 bursts or fewer: ${bursts[12000]}`);
});

add('P3', 'scroll-bounds', 'bounded: never more than 24 bursts (a target 39 000 px down), and past 12 a burst that brought it less than a notch closer (content loading above it) ends the loop at once', async () => {
  const cap = await scrollWorld({ targetY: 39_000 }).go();
  assert.equal(cap.done, false); assert.equal(cap.reason, 'too_many'); assert.equal(cap.bursts, 24, `${cap.bursts} bursts`);
  // 14 000 px: 12 bursts reach at most 320 + 11 × 960 px, so the target is still below the viewport when the 13th burst goes
  // (planScrollStep's burst sizes are random; a nearer target could already be clickable at 12 and end the loop there).
  const recede = scrollWorld({ targetY: 14_000, recedeFrom: 13 });
  const r = await recede.go();
  evidence.push(`scroll-bounds: cap ${cap.bursts} bursts; receding from burst 13: ${r.reason} after ${r.bursts}`);
  assert.equal(r.done, false); assert.equal(r.reason, 'too_many'); assert.equal(r.bursts, 13, `${r.bursts} bursts`);
});

add('P3', 'scroll-near-same', 'unchanged within 12 bursts: a target three screens down is reached exactly as before (same bursts as the base loop)', async () => {
  for (const targetY of [400, 2_500, 4_000]) {
    const r = await scrollWorld({ targetY }).go();
    assert.equal(r.done, true, `${targetY}: ${r.reason}`); assert.ok(r.bursts <= 12, `${targetY}: ${r.bursts}`);
  }
  assert.equal(G.MAX_SCROLL_BURSTS, 12, 'the first budget is unchanged');
});

add('P3', 'scroll-row', 'a target_offscreen row says why the loop stopped and what it sent (closed words, bounded counts); nowhere else', () => {
  const context = vm.createContext({ CALL: { store: {}, getStore() { return this.store; } } });
  vm.runInContext(['noteScrollFacts'].map(indexFn).join('\n') + `\nconst SCROLL_REASONS = ${JSON.stringify(S.SCROLL_REASONS.filter(w => w !== 'none'))};`, context);
  context.noteScrollFacts({ reason: 'too_many', bursts: 24, notches: 410, done: false });
  assert.deepEqual({ ...context.CALL.store }, { scrollReason: 'too_many', scrollBursts: 24, scrollNotches: 410 });
  context.noteScrollFacts({ reason: null, bursts: 0, notches: 0, done: true });
  assert.equal(context.CALL.store.scrollReason, 'none');
  const row = o => { const r = S.activityRecord({ tool: 'click', ok: false, code: 'target_offscreen', ...o });
    return Object.fromEntries(['scrollReason', 'scrollBursts', 'scrollNotches'].filter(k => k in r).map(k => [k, r[k]])); };
  assert.deepEqual(row({ scrollReason: 'too_many', scrollBursts: 24, scrollNotches: 410 }), { scrollReason: 'too_many', scrollBursts: 24, scrollNotches: 410 });
  assert.deepEqual(row({ scrollReason: 'x', scrollBursts: 24 }), {});
  assert.deepEqual(row({ scrollReason: 'at_limit', scrollBursts: 99, scrollNotches: -1 }), { scrollReason: 'at_limit' });
  const other = S.activityRecord({ tool: 'click', ok: false, code: 'target_covered', scrollReason: 'too_many', scrollBursts: 2 });
  assert.equal('scrollReason' in other, false);
});

add('P3', 'scroll-row-click', 'clickDeliver: a target still offscreen after the wheel loop records the loop\'s facts on the call (the row\'s source) and refuses as before', async () => {
  const docLoc = y => ({ aim: { x: 300, y }, rect: { x: 280, y: y - 20, width: 40, height: 40 }, view: { innerWidth: 1200, innerHeight: 800 },
    chain: [{ sig: 'document', document: true, clip: { x: 0, y: 0, width: 1200, height: 800 }, scrollableY: false, scrollTop: 0, maxTop: 0,
      wheel: { down: { x: 300, y: 400 }, up: { x: 300, y: 400 } } }] });
  const loc = docLoc(700);
  loc.tag = 'button'; loc.text = 'nested target'; loc.visible = null; loc.hitOk = false;
  loc.chain.unshift({ sig: 'nested', clip: { x: 100, y: 100, width: 400, height: 400 }, scrollableY: true, scrollTop: 0, maxTop: 5000,
    wheel: { down: { x: 300, y: 300 } } });
  const store = {};
  const context = vm.createContext({ Map, Set, Math, Date, BridgeError: bridge.BridgeError,
    planScrollStep: G.planScrollStep, chainDelta: G.chainDelta, aimClickable: G.aimClickable, MAX_SCROLL_BURSTS: G.MAX_SCROLL_BURSTS,
    MAX_SCROLL_BURSTS_PROGRESS: G.MAX_SCROLL_BURSTS_PROGRESS, scrollProgressed: G.scrollProgressed, S: { setting: () => ({ value: 1 }) },
    CALL: { getStore: () => store }, conversationInputCheck() {}, B: { listTabs: async () => null },
    originFor: () => ({}), pointerTo: async () => {}, between: () => 0, sleep: async () => {},
    locateTarget: async () => loc, locateForInput: async () => loc, guardNativeSelect: async () => {}, PRE_LOC_FRESH_MS: 1500 });
  vm.runInContext(['inputSpeedNow', 'settlePause', 'postedNothing', 'post', 'scrollToTarget', 'noteScrollFacts', 'clickDeliver'].map(indexFn).join('\n') +
    `\nconst SCROLL_REASONS = ${JSON.stringify(S.SCROLL_REASONS.filter(w => w !== 'none'))};`, context);
  const session = { request: async req => ({ ok: true, sent: req.notches || 0 }) };
  const ctx = { step() {}, mark() {}, sent() {}, unsent() {} };
  await assert.rejects(context.clickDeliver(session, { target: { tabId: 1 } }, ctx, { marker: 1 }), e => e.code === 'target_offscreen');
  evidence.push(`scroll-row-click: ${JSON.stringify({ scrollReason: store.scrollReason, scrollBursts: store.scrollBursts, scrollNotches: store.scrollNotches })}`);
  assert.equal(store.scrollReason, 'no_progress'); assert.equal(store.scrollBursts, 1); assert.ok(store.scrollNotches > 0);
});

/* ============================================================ P4: input_held diagnostics */

const BIN = path.join(HERE, '..', 'bin', 'cgevent');
let pbN = 0;
const dryEnv = () => ({ ...process.env, CGEVENT_DRYRUN: '1', CGEVENT_DRYRUN_PASTEBOARD: `com.chromebridge.dryrun.fieldfix1.${process.pid}.${++pbN}` });
async function helperRun(reqs) {
  const child = spawn(BIN, ['session'], { env: dryEnv(), stdio: ['pipe', 'pipe', 'inherit'] });
  const waiting = new Map();
  readline.createInterface({ input: child.stdout }).on('line', line => {
    let d; try { d = JSON.parse(line); } catch { return; }
    waiting.get(d.id)?.(d);
  });
  const exited = new Promise(r => child.on('exit', r));
  const replies = [];
  try {
    for (const [i, q] of [...reqs, { op: 'end' }].entries()) {
      const id = i + 1;
      replies.push(await Promise.race([
        new Promise(r => { waiting.set(id, r); child.stdin.write(JSON.stringify({ ...q, id }) + '\n'); }),
        sleep(15_000).then(() => { throw new Error(`helper: no reply to ${q.op}`); })]));
    }
  } finally {
    child.stdin.end();
    await Promise.race([exited, sleep(5000).then(() => child.kill('SIGKILL'))]);
  }
  return replies;
}
const FAKE = o => ({ op: '_fake', layoutUnreadable: true, ...o });

add('P4', 'held-helper', 'the hold\'s input_held carries its readings: the codes the HID table reads down (L = 37), whether the combined-session table agrees, ms since the last keyDown in each, when; codes only', async () => {
  const before = Date.now();
  const [, h] = await helperRun([FAKE({ heldKeys: [37], combinedHeldKeys: [], hidKeyDownAgo: 0.05, combinedKeyDownAgo: 30 }), { op: 'hold' }]);
  evidence.push(`held-helper: ${h.error}; heldDiag ${JSON.stringify(h.heldDiag && { ...h.heldDiag, at: typeof h.heldDiag.at })}`);
  assert.equal(h.ok, false); assert.equal(h.error, 'input_held', JSON.stringify(h));
  const { at, ...d } = h.heldDiag || {};
  assert.deepEqual(d, { codes: [37], combined: [false], buttons: 0, hidKeyDownAgoMs: 50, combinedKeyDownAgoMs: 30_000 });
  assert.ok(at >= before && at <= Date.now() + 1, `at ${at}`);
  const [, both] = await helperRun([FAKE({ heldKeys: [37, 0], combinedHeldKeys: [37], hidKeyDownAgo: 200_000 }), { op: 'hold' }]);
  assert.deepEqual(both.heldDiag.combined, [true, false]);
  assert.equal(both.heldDiag.hidKeyDownAgoMs, 86_400_000, 'clamped to a day');
});

add('P4', 'held-posted-keys', 'the session\'s end reply says which key codes it posted and when (here the stale-key release of A = 0); nothing for a session that posted no key', async () => {
  const t0 = Date.now();
  const [, h, end] = await helperRun([FAKE({ heldKeys: [0], stuckClears: true, keyIdle: 5 }), { op: 'hold', clearStuck: { keys: [0], quietS: 3 } }]);
  assert.equal(h.stuckKeyClear, 'cleared', JSON.stringify(h));
  assert.deepEqual(Object.keys(end.postedKeys || {}), ['0'], JSON.stringify(end));
  assert.ok(end.postedKeys['0'] >= t0 && end.postedKeys['0'] <= Date.now() + 1);
  const [, , quiet] = await helperRun([FAKE({}), { op: 'status' }]);
  assert.deepEqual(quiet.postedKeys, {}, JSON.stringify(quiet));
});

add('P4', 'held-row', 'the bridge turns the refusal into the row\'s closed facts: key names, combined word, bounded ms, own last post of that key, what the hands-off reading saw and how long before; activityRecord keeps them on input_held only', () => {
  const store = {};
  const context = vm.createContext({ S, CALL: { getStore: () => store }, OWN_KEY_AT: new Map([[37, 1_000_000], [0, 999_000]]), Date, Math, Number, Array });
  vm.runInContext(indexFn('noteHeldDiag'), context);
  const reply = { ok: false, error: 'input_held', message: 'held: L', stuckKeyClear: 'skipped',
    heldDiag: { codes: [37], combined: [false], buttons: 0, hidKeyDownAgoMs: 50, combinedKeyDownAgoMs: 30_000, at: 1_004_000 } };
  context.noteHeldDiag(reply, { lastReading: { at: 1_003_960, codes: [] } });
  assert.deepEqual({ ...store }, { heldKeys: 'L', heldCombined: 'up', heldButtons: 0, heldHidDownMs: 50, heldCombinedDownMs: 30_000,
    heldOwnMs: 4_000, heldSeen: 'none', heldGapMs: 40, heldClear: 'skipped' });
  for (const k of Object.keys(store)) delete store[k];
  context.noteHeldDiag({ ...reply, heldDiag: { ...reply.heldDiag, codes: [37, 999, 'x'], combined: [true] } }, { lastReading: { at: 1_003_000, codes: [37] } });
  assert.equal(store.heldKeys, 'L'); assert.equal(store.heldCombined, 'down'); assert.equal(store.heldSeen, 'same');
  for (const k of Object.keys(store)) delete store[k];
  context.noteHeldDiag(reply, { lastReading: { at: 1_003_000, codes: [0] } });
  assert.equal(store.heldSeen, 'other', 'the reading saw another key');
  for (const k of Object.keys(store)) delete store[k];
  context.noteHeldDiag(reply, null);
  assert.equal(store.heldSeen, 'unknown'); assert.equal(store.heldGapMs, undefined);
  for (const k of Object.keys(store)) delete store[k];
  context.noteHeldDiag({ ok: false, error: 'input_stuck', heldDiag: reply.heldDiag }, null);
  assert.deepEqual({ ...store }, {}, 'another refusal records nothing');
  const keys = ['heldKeys', 'heldCombined', 'heldButtons', 'heldHidDownMs', 'heldCombinedDownMs', 'heldOwnMs', 'heldSeen', 'heldGapMs', 'heldClear'];
  const facts = { heldKeys: 'L', heldCombined: 'up', heldButtons: 0, heldHidDownMs: 50, heldCombinedDownMs: 30_000, heldOwnMs: 4_000, heldSeen: 'none',
    heldGapMs: 40, heldClear: 'skipped' };
  const row = o => { const r = S.activityRecord({ tool: 'open_tab', ok: false, ...o }); return Object.fromEntries(keys.filter(k => k in r).map(k => [k, r[k]])); };
  assert.deepEqual(row({ code: 'input_held', ...facts }), facts);
  assert.deepEqual(row({ code: 'input_stuck', ...facts }), {});
  assert.deepEqual(row({ code: 'input_held', heldKeys: 'held: L', heldCombined: 'x', heldHidDownMs: -1, heldSeen: 'maybe', heldOwnMs: 1.5 }), {});
});

/* ============================================================ P2: the held anchor (production functions in a vm) */
/* The production chain (plan, press_key, other tab, close_tab) is in test/close-own-tab.test.mjs (ff1-* cases). Here: every
 * condition of rememberHeldTab / rememberOpenedTab / reconcileHeldTab on its own. */
const URL_A = 'https://shop.test/a', URL_B = 'https://shop.test/b';
function heldWorld() {
  const st = { status: { ok: true, interrupted: null, takeover: { active: true, aborted: false, abortedBy: null, releasedBy: null,
    tapDiagnostic: null, swallowedKeys: 0, swallowedPointer: 0 } }, statusCalls: 0, onStatus: null, statusError: false, paused: false,
    live: { tabId: 10, windowId: 7, chromePid: 42, cgWindow: 70, url: URL_B, tabActive: false }, notes: [] };
  const session = { interrupted: null, request: async req => {
    assert.equal(req.op, 'status');
    st.statusCalls++; st.onStatus?.(st.statusCalls);
    if (st.statusError) throw new Error('fixture: status unreadable');
    return JSON.parse(JSON.stringify(st.status));
  } };
  const plan = { task: 'job' }, hold = { task: 'job', kept: { session } };
  st.rec = { tabId: 10, ownerPid: 1, windowId: 7, expectedUrl: URL_A, takenOver: false };
  const ctx = vm.createContext({ TASK_HOLD: hold, PLAN: plan, TASK_CANCELLED: null, YIELDING: null, HOLD_ENDING: 0,
    S: { get: k => k === 'paused' && st.paused }, getTab: async () => st.rec && { ...st.rec }, isMine: r => !!r && r.ownerPid === 1,
    noteAgentNavigation: async (id, url) => { st.notes.push(url); st.rec = { ...st.rec, expectedUrl: url }; },
    NATIVE_TARGETS: new Map(), ledgerNavigated() {}, B: { chromeInfo: async () => ({ ...st.live }) }, process: { env: {} }, debugLog() {},
    Number, Object, Map, JSON });
  vm.runInContext(['heldNavigationDebug', 'heldNavigationStatusFacts', 'rememberHeldTab', 'rememberOpenedTab', 'reconcileHeldTab']
    .map(indexFn).join('\n'), ctx);
  const anchor = (o = {}) => ctx.rememberHeldTab({ session, plan, tabId: 10, windowId: 7, chromePid: 42, cgWindow: 70, expectedUrl: URL_A, ...o });
  const reconcile = (o = {}) => ctx.reconcileHeldTab({ tabId: 10, windowId: 7, url: URL_B, ...o });
  return { st, ctx, session, plan, hold, anchor, reconcile };
}

add('P2', 'held-anchor', 'an anchored tab whose URL moved inside the same healthy hold is attributed without being in front (two status reads around one tab read); the anchor follows; a second move is attributed too; no change, no read', async () => {
  const w = heldWorld();
  assert.equal(w.anchor(), true);
  assert.equal(await w.reconcile(), true);
  assert.deepEqual(w.st.notes, [URL_B]); assert.equal(w.st.statusCalls, 2);
  assert.equal(w.hold.heldTabs.get(10).expectedUrl, URL_B);
  w.st.live.url = 'https://shop.test/c';
  assert.equal(await w.reconcile({ url: 'https://shop.test/c' }), true);
  assert.deepEqual(w.st.notes, [URL_B, 'https://shop.test/c']);
  const calls = w.st.statusCalls;
  assert.equal(await w.reconcile({ url: 'https://shop.test/c' }), false, 'nothing moved');
  assert.equal(w.st.statusCalls, calls, 'no status read when nothing moved');
  // Another attributed path already moved the registry to what the tab shows: followed, nothing noted.
  const f = heldWorld(); f.anchor(); f.st.rec.expectedUrl = URL_B;
  assert.equal(await f.reconcile(), false); assert.deepEqual(f.st.notes, []); assert.equal(f.hold.heldTabs.get(10).expectedUrl, URL_B);
});

add('P2', 'held-anchor-refused', 'not attributed (and no flag cleared) for each missing proof: user input swallowed, unknown or unhealthy status, a status that changes between the reads, a replaced or ending hold / session / plan, Stop, cancel, another window / Chrome / CG window, a URL other than the one checked, a registry that is not the anchor\'s', async () => {
  const cases = {
    'keys swallowed': w => { w.st.status.takeover.swallowedKeys = 1; },
    'pointer swallowed': w => { w.st.status.takeover.swallowedPointer = 1; },
    'counters unknown': w => { delete w.st.status.takeover.swallowedKeys; },
    'interrupted': w => { w.st.status.interrupted = { kind: 'key' }; },
    'session interrupted': w => { w.session.interrupted = { kind: 'key' }; },
    'aborted': w => { w.st.status.takeover.aborted = true; },
    'abortedBy': w => { w.st.status.takeover.abortedBy = 'esc'; },
    'releasedBy': w => { w.st.status.takeover.releasedBy = 'idle'; },
    'tap diagnostic': w => { w.st.status.takeover.tapDiagnostic = 'disabled'; },
    'not active': w => { w.st.status.takeover.active = false; },
    'not ok': w => { w.st.status.ok = false; },
    'status unreadable': w => { w.st.statusError = true; },
    'input after the tab read': w => { w.st.onStatus = n => { if (n === 2) w.st.status.takeover.swallowedPointer = 1; }; },
    'hold replaced': w => { w.ctx.TASK_HOLD = { ...w.hold }; },
    'hold ended': w => { w.ctx.TASK_HOLD = null; },
    'session replaced': w => { w.hold.kept = { session: { request: w.session.request } }; },
    'plan replaced': w => { w.ctx.PLAN = { ...w.plan }; },
    'plan interrupted': w => { w.plan.interrupted = { code: 'stopped' }; },
    'cancelled': w => { w.ctx.TASK_CANCELLED = 'job'; },
    'paused': w => { w.st.paused = true; },
    'yielding': w => { w.ctx.YIELDING = {}; },
    'hold ending': w => { w.ctx.HOLD_ENDING = 1; },
    'tab in another window': w => { w.st.live.windowId = 8; w.st.checkWindow = 8; },
    'checked in another window': w => { w.st.checkWindow = 8; },
    'another Chrome': w => { w.st.live.chromePid = 43; },
    'another CG window': w => { w.st.live.cgWindow = 71; },
    'URL moved again': w => { w.st.live.url = 'https://shop.test/other'; },
    'taken over': w => { w.st.rec.takenOver = true; },
    'uncertain': w => { w.st.rec.ownershipUncertain = true; },
    'not mine': w => { w.st.rec.ownerPid = 2; },
    'record window': w => { w.st.rec.windowId = 8; },
    'record moved elsewhere': w => { w.st.rec.expectedUrl = 'https://shop.test/x'; },
    'no record': w => { w.st.rec = null; },
  };
  for (const [name, mutate] of Object.entries(cases)) {
    const w = heldWorld();
    assert.equal(w.anchor(), true, name);
    mutate(w);
    const r = await w.reconcile(w.st.checkWindow ? { windowId: w.st.checkWindow } : {});
    assert.equal(r, false, `${name}: attributed`);
    assert.deepEqual(w.st.notes, [], `${name}: noted`);
    if (w.st.rec) assert.equal(w.st.rec.expectedUrl === URL_B, false, `${name}: registry moved`);
  }
  evidence.push(`held-anchor-refused: ${Object.keys(cases).length} conditions, none attributed`);
});

add('P2', 'held-anchor-store', 'rememberHeldTab stores only for the current explicit task\'s hold and a complete target; rememberOpenedTab only for a verified, unflagged record of this process in the created window', async () => {
  const w = heldWorld();
  for (const [name, o] of Object.entries({ 'no session': { session: null }, 'other session': { session: {} }, 'no plan': { plan: null },
    'other plan': { plan: { task: 'job' } }, 'no url': { expectedUrl: '' }, 'no pid': { chromePid: 0 }, 'no cg': { cgWindow: null },
    'no tab': { tabId: null } })) {
    assert.equal(w.anchor(o), false, name);
  }
  w.plan.interrupted = { code: 'x' }; assert.equal(w.anchor(), false, 'interrupted plan'); delete w.plan.interrupted;
  w.ctx.TASK_CANCELLED = 'job'; assert.equal(w.anchor(), false, 'cancelled'); w.ctx.TASK_CANCELLED = null;
  assert.equal(w.hold.heldTabs, undefined, 'nothing stored');
  const r = { tabId: 10, windowId: 7, navigationVerified: true, takenOver: false };
  const native = { chromePid: 42, cgWindow: 70, windowId: 7 };
  const opened = async (rr = r, rec = {}, nat = native, session = w.session) => {
    w.st.rec = { tabId: 10, ownerPid: 1, windowId: 7, expectedUrl: URL_A, takenOver: false, ...rec };
    w.hold.heldTabs = undefined;
    return w.ctx.rememberOpenedTab(rr, session, w.plan, nat);
  };
  assert.equal(await opened(), true);
  assert.equal(w.hold.heldTabs.get(10).expectedUrl, URL_A);
  for (const [name, args] of Object.entries({
    'taken over at open': [{ ...r, takenOver: true }], 'unverified': [{ ...r, navigationVerified: false }],
    'record flagged': [r, { takenOver: true }], 'record uncertain': [r, { ownershipUncertain: true }], 'protected': [r, { protected: true }],
    'popup': [r, { popup: true }], 'not mine': [r, { ownerPid: 2 }], 'record window': [r, { windowId: 8 }],
    'native window': [r, {}, { ...native, windowId: 8 }], 'no native': [r, {}, null], 'no session': [r, {}, native, null],
    'other session': [r, {}, native, {}] })) {
    assert.equal(await opened(...args), false, name);
  }
});

/* ------------------------------------------------------------ runner */

let passed = 0, failed = 0;
for (const c of cases) {
  if (ONLY && !ONLY.includes(c.name)) continue;
  try { await c.fn(); passed++; console.log(`  ok    [${c.problem}] ${c.name}: ${c.label}`); }
  catch (e) { failed++; console.log(`FAIL  [${c.problem}] ${c.name}: ${c.label}\n${e.stack || e}`); }
}
for (const e of evidence) console.log(`  evidence  ${e}`);
await rm(tmp, { recursive: true, force: true });
console.log(`fieldfix1 tests: ${passed} passed, ${failed} failed.`);
process.exit(failed ? 1 : 0);
