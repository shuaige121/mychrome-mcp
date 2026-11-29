#!/usr/bin/env node
/* TOOLTIP2 (batch 14, follow-up to TOOLTIP1 3e48012). After TOOLTIP1 was installed, read_page and press_key were still
 * refused on 2026-11-22 (15:46, four times) with dialog_probe_unknown / dialog_inspect / native_dialog_final, no_buttons,
 * AXUnknown, small, b0t1f0e4, and once (16:25, after open_tab on a sign-in page) with b0t14f0e25. A read-only AX watcher
 * on the real Chrome (verification/tooltip1/axwatch.swift, axwatch-live.txt in the main checkout) showed the windows:
 *   (A) AXRole AXHelpTag (not AXWindow), AXSubrole AXUnknown, 223×22 / 522×22 / 390×22 / 387×22 / 396×22 / 393×22, AXModal,
 *       AXFocused and AXMain read 0, tree AXHelpTag > AXGroup > AXGroup > AXStaticText (4 elements): b0t1f0e4. TOOLTIP1
 *       accepted only AXRole AXWindow, and its fixture's tip was an AXWindow, so its tests passed while the field failed.
 *   (B) AXWindow / AXUnknown, 277×379, flags 0, 25 elements: AXGroup > AXList > AXGroup > AXScrollArea > groups of
 *       AXStaticText (12), an AXSplitter, more groups and 2 static texts: b0t14f0e25. TOOLTIP1 refused it for the AXList.
 *   (C) AXWindow / AXUnknown, 1172×458 (and 1172×178), with an AXWebArea and AXButtons: out of scope, stays a candidate.
 * TOOLTIP2: AXRole AXHelpTag is accepted beside AXWindow; AXList left the answering set (a container: what it holds is
 * judged by its own role); every other TOOLTIP1 condition is unchanged. A not-passive AXUnknown candidate's refusal row
 * now says why: dialogPassiveFail role | modal | focused | main | size | answer_role | walk_read | walk_limit | deadline
 * (the rule's first failed condition), and every candidate's row says its AXRole: dialogCandRole AXWindow | AXHelpTag |
 * other. Closed words only, through native-chrome.swift → bridge.js → index.js → settings.activityRecord, each hop
 * checking again, on the same refusals as DIALOGDIAG1's candidate facts; the agent's text and receipt are unchanged.
 *
 * The real Swift is compiled from src/native-chrome.swift with synthetic AX: "current" (as it is), "control" (the one
 * TOOLTIP1 line in axPageDialog removed: the same code without the rule), and with TOOLTIP2_PREV_REF=<ref> (e.g. 3e48012)
 * that commit's source ("prev": TOOLTIP1 as installed). The JS hops run in production code (bridge.js runDriver +
 * pageDialog in a vm, index.js callTool with a fake bridge, the activity file). Nothing reaches Chrome, AX, the input
 * helper or the screen. TOOLTIP2_CASE=<name>[,…] runs those cases. */
import './isolate-settings.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { execFileSync, spawn, spawnSync } from 'node:child_process';

const tmp = await mkdtemp(path.join(os.tmpdir(), 'cb-tooltip2-'));
for (const k of Object.keys(process.env)) if (/^(CLAUDE_CODE_|KITTY_)/.test(k) || k === 'CLAUDECODE') delete process.env[k];
Object.assign(process.env, {
  HOME: path.join(tmp, 'home'), TMPDIR: tmp,
  CHROME_BRIDGE_TAB_DIR: path.join(tmp, 'tabs'), CHROME_BRIDGE_LOCK: path.join(tmp, 'lock', 'input.lock'),
  CHROME_BRIDGE_AGENT_STATE: path.join(tmp, 'agent-window.json'), CHROME_BRIDGE_NOTIFY: '0', CHROME_BRIDGE_AGENT_NAME: 'tooltip2-test',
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
const ONLY = process.env.TOOLTIP2_CASE ? process.env.TOOLTIP2_CASE.split(',') : null;
const PREV_REF = process.env.TOOLTIP2_PREV_REF || null;
idx.__recordForTests(true);
idx.__notifyForTests({ send: () => {}, everyMs: 60_000 });   // no real notification can leave this file

/** The contract's words, written out here (not imported) so a change to any hop's set is caught. */
const NEW_KEYS = ['dialogCandRole', 'dialogPassiveFail'];
const ROLE_WORDS = ['AXWindow', 'AXHelpTag', 'other'];
const FAIL_WORDS = ['role', 'modal', 'focused', 'main', 'size', 'answer_role', 'walk_read', 'walk_limit', 'deadline'];
/** DIALOGDIAG1's keys, which ride beside the new ones. */
const DIAG_KEYS = ['dialogFinalReason', 'dialogCandSubrole', 'dialogCandSize', 'dialogCandRoles', 'dialogAmbiguity', 'dialogCounts'];
/** The 22 roles that still disqualify a passive window (TOOLTIP1's 23 without AXList), written out here. */
const ANSWER_ROLES = ['AXButton', 'AXTextField', 'AXTextArea', 'AXCheckBox', 'AXRadioButton', 'AXPopUpButton', 'AXMenuButton',
  'AXComboBox', 'AXLink', 'AXSlider', 'AXMenuItem', 'AXIncrementor', 'AXDisclosureTriangle', 'AXColorWell', 'AXDateField',
  'AXTimeField', 'AXMenuBarItem', 'AXTable', 'AXOutline', 'AXBrowser', 'AXRow', 'AXCell'];
/** Planted text that must never reach a native reply's facts, a row or a structured receipt. */
const SECRET = { title: 'TT2SECRETTITLE', text: 'TT2SECRETTEXT', label: 'TT2SECRETLABEL', role: 'AXTT2SECRETROLE', url: 'tt2-secret-path' };

/* ------------------------------------------------------------ hop 1: the real Swift, compiled with synthetic AX */

/** FIELDFIX1: the control's inert passive rule (as test/dialogdiag1.test.mjs's): never passive, no word. */
const CONTROL_RULE = 'func axIsPassiveChromeWindow(_ w: AXUIElement, subrole: String, until scanDeadline: Date, failing why: inout DialogFailure.Candidate.PassiveFail?) -> Bool { false }';
/** The Swift program for one native-chrome.swift text. `passive`: the real axIsPassiveChromeWindow is included (else the
 * control, whose axPageDialog has no call to it). `direct`: a fixture with "direct" calls the rule itself on its first
 * window and prints whether it is passive and the word it set (current source only: the signature is TOOLTIP2's). */
function program(source, { passive, direct }) {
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
        else { output = ["ok": true, "open": false] }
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
${passive ? fn('axIsPassiveChromeWindow') : CONTROL_RULE}
${fn('axDialogCandidateLook')}
${fn('dialogAX')}
${fn('inspectBoundDialog')}
}
var output: [String: Any] = [:]
${direct ? directRun : `do {${run}\n}`}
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

/** The one call in axPageDialog's candidate loop (the control removes exactly this line). */
const SKIP_LINE = '        if axIsPassiveChromeWindow(w, subrole: subrole, until: deadline, failing: &passiveFail) { continue }   // TOOLTIP1: a tip, nothing to answer\n';
const source = fs.readFileSync(new URL('../src/native-chrome.swift', import.meta.url), 'utf8');
assert.equal(source.split(SKIP_LINE).length, 2, 'axPageDialog calls axIsPassiveChromeWindow exactly once, on the TOOLTIP1 line');
const controlSource = source.replace(SKIP_LINE, () => '');
// FIELDFIX1: the control keeps one other call, the unreadable-subrole case's (FIELDFIX1_CALL); it gets an inert rule (no word).
const FIELDFIX1_CALL = 'axIsPassiveChromeWindow(w, subrole: "AXUnknown", until: deadline, failing: &passiveFail)';
assert.equal(controlSource.split('axIsPassiveChromeWindow(w').length, 2, 'the control has no other call but FIELDFIX1\'s');
assert.equal(controlSource.split(FIELDFIX1_CALL).length, 2, 'that one is FIELDFIX1\'s');
const prevSource = PREV_REF
  ? execFileSync('git', ['show', `${PREV_REF}:src/native-chrome.swift`], { cwd: new URL('..', import.meta.url), encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
  : null;
const [currentBin, controlBin, prevBin] = await Promise.all([
  compile('current', program(source, { passive: true, direct: true })),
  compile('control', program(controlSource, { passive: false, direct: false })),
  prevSource ? compile('prev', program(prevSource, { passive: true, direct: false })) : null]);

const runBin = (binary, world) => {
  const r = spawnSync(binary, [JSON.stringify(world)], { encoding: 'utf8', timeout: 30_000 });
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(r.stdout);
};
const nativeReply = world => runBin(currentBin, world);
/** The rule itself on the world's first window: { passive, why, reads, unbounded }. */
const direct = window => runBin(currentBin, { direct: true, windows: [window] });
let prevCompared = 0;
/** The scan of this synthetic Chrome by the current code, the control and (TOOLTIP2_PREV_REF) TOOLTIP1 as installed. */
function scan(world) {
  const current = runBin(currentBin, world), control = runBin(controlBin, world);
  const prev = prevBin ? runBin(prevBin, world) : null;
  if (prev) prevCompared++;
  return { current, control, prev };
}
const behaviour = o => { const { reads, unbounded, ...rest } = o; return rest; };
const without = (o, keys) => Object.fromEntries(Object.entries(o).filter(([k]) => !keys.includes(k)));
const facts = o => Object.fromEntries(['error', 'stage', 'dialogProbePoint', ...DIAG_KEYS, ...NEW_KEYS, 'axRetries', 'axError', 'ok', 'open', 'bound', 'dialog']
  .filter(k => k in o && !(k === 'ok' && 'error' in o)).map(k => [k, o[k]]));

/* ------------------------------------------------------------ synthetic Chrome: the captured shapes, as captured */

/** A static text; `kids` its children (the capture's leaves answered their children read with success: an empty list). */
const st = (name, kids = []) => ({ name, AXRole: 'AXStaticText', AXValue: `${SECRET.text} ${name}`, children: kids });
const grp = (name, kids = []) => ({ name, AXRole: 'AXGroup', children: kids });
const el = (name, role, kids = [], o = {}) => ({ name, AXRole: role, children: kids, ...o });
const FLAGS = { AXSubrole: 'AXUnknown', AXModal: false, AXFocused: false, AXMain: false };
/** (A) as captured: AXHelpTag > AXGroup > AXGroup > AXStaticText, not modal / focused / main. */
const shapeA = (w = 223, o = {}) => ({ name: 'tip', num: 31, AXRole: 'AXHelpTag', ...FLAGS, size: [w, 22], rect: [300, 200, w, 22],
  children: [grp('tg1', [grp('tg2', [st('tt')])])], ...o });
const A_SIZES = [223, 522, 390, 387, 396, 393];
/** (A)'s 13 reads: the loop's subrole, then the rule's role, three flags, size and the walk (role, children). */
const A_READS = ['tip:AXSubrole', 'tip:AXRole', 'tip:AXModal', 'tip:AXFocused', 'tip:AXMain', 'tip:AXSize', 'tip:AXChildren',
  'tg1:AXRole', 'tg1:AXChildren', 'tg2:AXRole', 'tg2:AXChildren', 'tt:AXRole', 'tt:AXChildren'];
/** (B)'s six options: each a static text holding a static text. */
const options = (n = 6, extra = () => []) => Array.from({ length: n }, (_, i) => st(`opt${i}`, [st(`opt${i}l`), ...extra(i)]));
/** (B) as captured (25 elements): AXWindow > AXGroup > AXList > AXGroup > [AXScrollArea > [AXGroup > AXGroup > 6 options,
 * AXGroup], AXSplitter > AXGroup, AXGroup > AXStaticText > AXStaticText]. */
const shapeB = (o = {}, listKids = null) => ({ name: 'sugg', num: 41, AXRole: 'AXWindow', ...FLAGS, size: [277, 379], rect: [400, 300, 277, 379],
  children: [grp('b1', [el('blist', 'AXList', listKids ?? [grp('b3', [
    el('bscroll', 'AXScrollArea', [grp('b5', [grp('b6', options())]), grp('b7')]),
    el('bsplit', 'AXSplitter', [grp('b8')]),
    grp('b9', [st('foot', [st('footl')])])])])])], ...o });
const button = (name, title = SECRET.label) => el(name, 'AXButton', [], { AXTitle: title });
/** (C) as captured (37 elements): an AXWebArea in a scroll area, a list of 8 static texts (the first holding a button), and a
 * last button. 1172 wide. */
const shapeC = (o = {}) => ({ name: 'wide', num: 51, AXRole: 'AXWindow', ...FLAGS, AXTitle: 7, size: [1172, 458], rect: [100, 100, 1172, 458],
  children: [grp('c1', [grp('c2', [grp('c3', [grp('c4'), grp('c5', [el('cs', 'AXScrollArea', [el('cw', 'AXWebArea', [grp('c6', [
    el('cl', 'AXList', Array.from({ length: 8 }, (_, i) => st(`ci${i}`, [grp(`ci${i}g`, [grp(`ci${i}gg`), ...(i === 0 ? [button('cib')] : [])])]))),
    grp('c7', [button('cb')])])])])])])])])], ...o });
/** (C)'s smallest capture (11 elements): the same frame with one button. */
const shapeC11 = (o = {}) => ({ name: 'wide', num: 51, AXRole: 'AXWindow', ...FLAGS, AXTitle: 7, size: [1172, 458], rect: [100, 100, 1172, 458],
  children: [grp('c1', [grp('c2', [grp('c3', [grp('c4'), grp('c5', [el('cs', 'AXScrollArea', [el('cw', 'AXWebArea', [grp('c6', [
    grp('c7', [button('cb')])])])])])])])])], ...o });
const standard = (num = 11, rect = [0, 0, 800, 600], o = {}) => ({ name: `std${num}`, num, AXRole: 'AXWindow', AXSubrole: 'AXStandardWindow',
  AXMinimized: false, AXTitle: SECRET.title, rect, ...o });
const realDialog = (o = {}) => ({ name: 'cand', num: 21, AXRole: 'AXWindow', AXSubrole: 'AXDialog', AXTitle: SECRET.title,
  rect: [100, 100, 300, 80], size: [300, 80], children: [st('dtext'), button('dbutton', 'OK')], ...o });
const chromeRow = (id = 1, tabId = 9, rect = [0, 0, 800, 600]) => ({ id, tabId, rect, minimized: false });
/** A bindable world: one standard window (11) with its Chrome row, the candidate (21) inside it. */
const bindable = (cand = realDialog(), ...extra) => ({ windows: [standard(), cand, ...extra], chrome: [chromeRow()],
  cg: [{ num: cand.num, rect: cand.rect, layer: 3 }, { num: 11, rect: [0, 0, 800, 600], layer: 0 }] });
const FINAL = { error: 'dialog_probe_unknown', stage: 'dialog_inspect', dialogProbePoint: 'native_dialog_final' };
/** The field rows: (A) at 15:46, (B) at 16:25 (its size bucket is the capture's, 277×379). */
const FIELD_A = { ...FINAL, dialogFinalReason: 'no_buttons', dialogCandSubrole: 'AXUnknown', dialogCandSize: 'small', dialogCandRoles: 'b0t1f0e4' };
const FIELD_B = { ...FINAL, dialogFinalReason: 'no_buttons', dialogCandSubrole: 'AXUnknown', dialogCandSize: 'small', dialogCandRoles: 'b0t14f0e25' };

/* ------------------------------------------------------------ hop 2: the real bridge parse of a reply */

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
    runWarm: async () => { throw new Error('no warm process in tooltip2 test'); },
    execFileP: async () => ({ stdout: JSON.stringify(reply), stderr: '' }),
  });
  vm.runInContext(['driverFailureFacts', 'runDriver', 'dialogTarget', 'pageDialog'].map(bridgeFn).join('\n'), ctx);
  try { await ctx.pageDialog(); } catch (e) { return e; }
  throw new Error('the reply did not fail');
}
const ownNew = e => Object.fromEntries(NEW_KEYS.filter(k => Object.hasOwn(e, k)).map(k => [k, e[k]]));

/* ------------------------------------------------------------ hop 3 alone: index.js's CALL record from an error */

const indexSource = await readFile(new URL('../src/index.js', import.meta.url), 'utf8');
const nested = name => {
  const a = indexSource.indexOf(`\n  function ${name}(`); assert.ok(a >= 0, name);
  return indexSource.slice(a + 1, indexSource.indexOf('\n  }\n', a + 1) + 4);
};
const callRecord = vm.runInNewContext(`${['optionalNativeErrorFacts', 'dialogProbeRowFacts', 'captureNativeErrorFacts'].map(nested).join('\n')}
  ((...errors) => { const record = {}; for (const e of errors) captureNativeErrorFacts(record, e); return JSON.stringify(record); })`);
const recordNew = (...errors) => ownNew(JSON.parse(callRecord(...errors)));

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
  const fake = Object.fromEntries(idx.__bridgeKeysForTests().map(k => [k, async () => { throw new Error(`B.${k} reached in tooltip2 test`); }]));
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
    capturePageContent: async () => { note('capture'); throw new Error('capture reached in tooltip2 test'); },
    cgevent: async args => {
      if (args[0] === 'displays') return { ok: true, displays: [{ id: 1, x: 0, y: 0, w: 1920, h: 1080, main: true }], locked: false, displaysAsleep: false };
      if (args[0] === 'mousepos') return { x: 10, y: 20 };
      if (args[0] === 'windowsat') return { windows: [{ id: 70, pid: 42, owner: 'Google Chrome', layer: 0, bounds: { x: 0, y: 0, w: 1200, h: 900 } }] };
      if (args[0] !== 'idle') throw new Error(`B.cgevent ${args[0]} reached in tooltip2 test`);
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
  await T.registerTab(10, target(10).url, { windowId: 7, agentName: 'tooltip2-test' });
  await rm(ACTIVITY, { force: true });
}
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
const rowNew = row => Object.fromEntries(NEW_KEYS.filter(k => row && k in row).map(k => [k, row[k]]));
const rowDiag = row => Object.fromEntries(DIAG_KEYS.filter(k => row && k in row).map(k => [k, row[k]]));
function clean(r, label, reply = null) {
  const all = JSON.stringify(r.rows) + JSON.stringify(r.error) + (reply ? JSON.stringify({ ...reply, reads: undefined, message: undefined }) : '');
  for (const s of Object.values(SECRET)) assert.equal(all.includes(s), false, `${label}: "${s}" leaked`);
}
/** Refused as before: code, stage, not_sent, no page eval, and the structured receipt has none of the new keys. */
function refused(r, code, stage, label) {
  assert.equal(r.isError, true, `${label}: ${r.text}`);
  assert.equal(r.error?.code, code, `${label}: ${JSON.stringify(r.error)}`);
  assert.equal(r.row?.code, code); assert.equal(r.row?.stage, stage, `${label}: row ${JSON.stringify(r.row)}`);
  assert.equal(r.row?.inputDelivery, 'not_sent'); assert.equal(r.evals, 0, `${label}: a page eval after the refusal`);
  for (const k of NEW_KEYS) assert.equal(k in r.error, false, `${label}: the receipt grew ${k}: ${JSON.stringify(r.error)}`);
}

const cases = [];
const add = (kind, name, label, fn) => cases.push({ kind, name, label, fn });
const evidence = [];

/* ------------------------------------------------------------ 1. the captured shapes */

add('new', 'shape-a', '(A) as captured (AXHelpTag, AXUnknown, six captured sizes ×22, flags false, AXHelpTag > AXGroup > AXGroup > AXStaticText) is no dialog; the code without the rule refuses it exactly as the 15:46 field rows did (no_buttons, AXUnknown, small, b0t1f0e4); 13 bounded reads; TOOLTIP2_PREV_REF: TOOLTIP1 as installed refuses it the same way', () => {
  for (const w of A_SIZES) {
    const { current, control, prev } = scan({ windows: [shapeA(w)] });
    assert.deepEqual(behaviour(current), { ok: true, open: false }, `${w}×22: current ${JSON.stringify(current)}`);
    assert.deepEqual(current.reads, ['app:AXWindows', ...A_READS], `${w}×22: reads ${current.reads}`);
    assert.equal(current.unbounded, 0, `${w}×22: a read without the Probe's messaging timeout`);
    assert.deepEqual(facts(control), { ...FIELD_A, dialogCandRole: 'AXHelpTag' }, `${w}×22: control ${JSON.stringify(control)}`);
    if (prev) assert.deepEqual(facts(prev), FIELD_A, `${w}×22: ${PREV_REF} ${JSON.stringify(prev)}`);
  }
  // The rule on its own: passive, nothing to say.
  assert.deepEqual(behaviour(direct(shapeA())), { passive: true, why: null });
  evidence.push(`shape-a: ${A_SIZES.length} captured sizes: current no dialog (13 bounded reads); control ${JSON.stringify(facts(runBin(controlBin, { windows: [shapeA()] })))}` +
    (prevBin ? `; ${PREV_REF}: field row reproduced` : ''));
});

add('new', 'shape-b', '(B) as captured (AXWindow, AXUnknown, 277×379, flags false, 25 elements: a list of static-text options, a splitter, a footer) is no dialog; the code without the rule refuses it as the 16:25 field row did (b0t14f0e25); TOOLTIP2_PREV_REF: TOOLTIP1 refuses it the same way', () => {
  const { current, control, prev } = scan({ windows: [shapeB()] });
  assert.deepEqual(behaviour(current), { ok: true, open: false }, `current ${JSON.stringify(current)}`);
  assert.equal(current.unbounded, 0, 'a read without the Probe\'s messaging timeout');
  assert.equal(current.reads.filter(r => r.endsWith(':AXChildren')).length, 25, 'every element\'s children read once');
  assert.deepEqual(facts(control), { ...FIELD_B, dialogCandRole: 'AXWindow' }, `control ${JSON.stringify(control)}`);
  if (prev) assert.deepEqual(facts(prev), FIELD_B, `${PREV_REF} ${JSON.stringify(prev)}`);
  assert.deepEqual(behaviour(direct(shapeB())), { passive: true, why: null });
  // (A) and (B) together: no dialog (the control: two candidates).
  const both = scan({ windows: [shapeA(), shapeB()] });
  assert.deepEqual(behaviour(both.current), { ok: true, open: false });
  assert.equal(both.control.dialogAmbiguity, 'candidates');
  evidence.push(`shape-b: current no dialog; control ${JSON.stringify(facts(control))}${prevBin ? `; ${PREV_REF}: field row reproduced` : ''}`);
});

add('new', 'shape-c', '(C) as captured (1172 wide, an AXWebArea, buttons; 37 and 11 elements) stays a candidate: the same refusal as the code without the rule (no_title here: its title is not text), now saying dialogPassiveFail size; resized to 500×400 it still stays (answer_role: its buttons); beside (A) and (B) it is the one candidate (the control: dialog_ambiguous)', () => {
  for (const [label, win, roles] of [['37 elements', shapeC(), 'b2t8f0e37'], ['11 elements', shapeC11(), 'b1t0f0e11']]) {
    const { current, control, prev } = scan({ windows: [win] });
    const expected = { ...FINAL, dialogFinalReason: 'no_title', dialogCandSubrole: 'AXUnknown', dialogCandSize: 'medium', dialogCandRoles: roles, dialogCandRole: 'AXWindow' };
    assert.deepEqual(without(behaviour(current), ['dialogPassiveFail']), behaviour(control), `${label}: current ${JSON.stringify(current)} vs control ${JSON.stringify(control)}`);
    assert.deepEqual(facts(current), { ...expected, dialogPassiveFail: 'size' }, `${label}: ${JSON.stringify(current)}`);
    if (prev) assert.deepEqual(without(facts(prev), NEW_KEYS), without(expected, NEW_KEYS), `${label}: ${PREV_REF}`);
    const small = scan({ windows: [{ ...win, size: [500, 400] }] });
    assert.deepEqual(facts(small.current), { ...expected, dialogCandSize: 'medium', dialogPassiveFail: 'answer_role' }, `${label} 500×400: ${JSON.stringify(small.current)}`);
    assert.deepEqual(without(behaviour(small.current), ['dialogPassiveFail']), behaviour(small.control), `${label} 500×400`);
    evidence.push(`shape-c (${label}): ${JSON.stringify(facts(current))}; at 500×400 dialogPassiveFail ${small.current.dialogPassiveFail}`);
  }
  const mixed = scan({ windows: [shapeA(), shapeC(), shapeB()] });
  assert.deepEqual(facts(mixed.current), { ...FINAL, dialogFinalReason: 'no_title', dialogCandSubrole: 'AXUnknown', dialogCandSize: 'medium',
    dialogCandRoles: 'b2t8f0e37', dialogCandRole: 'AXWindow', dialogPassiveFail: 'size' }, JSON.stringify(mixed.current));
  assert.deepEqual(facts(mixed.control), { error: 'dialog_ambiguous', stage: 'dialog_inspect', dialogAmbiguity: 'candidates' });
});

add('kept', 'existing-shapes', 'every other dialog shape is still a candidate with exactly the old outcome and reads: a page dialog (AXDialog, title, OK) is bound; a JS dialog sheet with text only refuses no_buttons; a sheet with OK binds; a permission-like AXUnknown window (Allow / Block) and a modal or focused AXHelpTag stay candidates', () => {
  kept('page dialog', bindable(), { ok: true, open: true, bound: true, dialog: 'cand' }, true);
  const sheet = (kids, o = {}) => ({ name: 'cand', num: 22, AXRole: 'AXSheet', AXTitle: SECRET.title, rect: [100, 100, 300, 80], size: [300, 80], children: kids, ...o });
  kept('sheet, text only', { windows: [standard(11, [0, 0, 800, 600], { AXSheets: [sheet([st('s1')])] })] },
    { ...FINAL, dialogFinalReason: 'no_buttons', dialogCandSubrole: 'none', dialogCandSize: 'small', dialogCandRoles: 'b0t1f0e2', dialogCandRole: 'other' }, true);
  const sheetWorld = { windows: [standard(11, [0, 0, 800, 600], { AXSheets: [sheet([st('s1'), button('ok', 'OK')])] })], chrome: [chromeRow()],
    cg: [{ num: 22, rect: [100, 100, 300, 80], layer: 3 }, { num: 11, rect: [0, 0, 800, 600], layer: 0 }] };
  kept('sheet with OK', sheetWorld, { ok: true, open: true, bound: true, dialog: 'cand' }, true);
  const perm = { name: 'perm', num: 61, AXRole: 'AXWindow', ...FLAGS, AXTitle: 7, size: [320, 160], rect: [10, 10, 320, 160],
    children: [grp('pg', [st('ptext'), button('allow', 'Allow'), button('block', 'Block')])] };
  const p = kept('permission-like', { windows: [perm] }, { ...FINAL, dialogFinalReason: 'no_title', dialogCandSubrole: 'AXUnknown', dialogCandSize: 'small',
    dialogCandRoles: 'b2t1f0e5', dialogCandRole: 'AXWindow', dialogPassiveFail: 'answer_role' });
  for (const flag of ['AXModal', 'AXFocused']) {
    kept(`AXHelpTag ${flag}`, { windows: [shapeA(223, { [flag]: true })] }, { ...FIELD_A, dialogCandRole: 'AXHelpTag',
      dialogPassiveFail: flag === 'AXModal' ? 'modal' : 'focused' });
  }
  evidence.push(`existing-shapes: page dialog and sheet bound with identical reads; text-only sheet no_buttons (role other); permission-like ${p.current.dialogPassiveFail}`);
});
/** Not skipped: the current code does what the control does (all but the read log and its own dialogPassiveFail). */
function kept(label, world, expected, sameReads = false) {
  const { current, control, prev } = scan(world);
  assert.deepEqual(without(behaviour(current), ['dialogPassiveFail']), behaviour(control), `${label}: current ${JSON.stringify(current)} vs control ${JSON.stringify(control)}`);
  assert.deepEqual(facts(current), expected, `${label}: ${JSON.stringify(behaviour(current))}`);
  if (sameReads) assert.deepEqual(current.reads, control.reads, `${label}: reads beyond the control's`);
  if (prev) assert.deepEqual(without(behaviour(prev), NEW_KEYS), without(behaviour(control), NEW_KEYS), `${label}: ${PREV_REF} differs`);
  return { current, control };
}

/* ------------------------------------------------------------ 2. the list rule, narrow */

add('new', 'list-rule', 'AXList is a container: (B) with any of the 22 answering roles inside an option, or a list holding one, stays a candidate (answer_role); a list of static texts alone, an empty list and nested lists are passive; a list too large (65 elements) or unreadable stays a candidate', () => {
  for (const role of ANSWER_ROLES) {
    const inner = el('answer', role, [], role === 'AXButton' ? { AXTitle: 'Synthetic' } : {});
    const fields = ['AXTextField', 'AXTextArea'].includes(role) ? 1 : 0;
    // inside the third option (beside its label), and directly in the list
    const inOption = shapeB({ AXTitle: 7 }, [grp('b3', [el('bscroll', 'AXScrollArea', [grp('b5', [grp('b6', options(6, i => i === 2 ? [inner] : []))])])])]);
    const inList = shapeB({ AXTitle: 7 }, [inner, ...options(2)]);
    for (const [where, win, elements] of [['in an option', inOption, 20], ['in the list', inList, 8]]) {
      const reason = role === 'AXButton' ? 'no_title' : 'no_buttons';
      const texts = where === 'in an option' ? 12 : 4;
      kept(`${role} ${where}`, { windows: [win] }, { ...FINAL, dialogFinalReason: reason, dialogCandSubrole: 'AXUnknown', dialogCandSize: 'small',
        dialogCandRoles: `b${role === 'AXButton' ? 1 : 0}t${texts}f${fields}e${elements}`, dialogCandRole: 'AXWindow', dialogPassiveFail: 'answer_role' });
      assert.deepEqual(behaviour(direct(win)), { passive: false, why: 'answer_role' }, `${role} ${where}: direct`);
    }
  }
  const leafList = shapeB(); delete leafList.children[0].children[0].children;   // the list answers its children read with noValue
  for (const [label, win] of [['texts only', shapeB({}, options(3))], ['empty list (noValue)', leafList],
    ['empty list ([])', shapeB({}, [])], ['nested lists', shapeB({}, [el('inner', 'AXList', options(2)), el('inner2', 'AXList')])],
    ['list at the window', { ...shapeB(), children: [el('top', 'AXList', options(4))] }]]) {
    assert.deepEqual(behaviour(scan({ windows: [win] }).current), { ok: true, open: false }, `${label} not passive`);
  }
  kept('65 elements', { windows: [shapeB({}, Array.from({ length: 62 }, (_, i) => st(`many${i}`)))] }, { ...FIELD_B, dialogCandRoles: 'b0t62f0e65',
    dialogCandRole: 'AXWindow', dialogPassiveFail: 'walk_limit' });
  assert.deepEqual(behaviour(direct({ ...shapeB(), name: 'sugg' })), { passive: true, why: null });
  assert.deepEqual(behaviour(runBin(currentBin, { direct: true, windows: [shapeB()], status: { 'blist:AXChildren': -25200 } })), { passive: false, why: 'walk_read' });
  evidence.push(`list-rule: ${ANSWER_ROLES.length} roles × 2 places in (B) not passive (answer_role); texts-only / empty / nested lists passive; 65 elements walk_limit`);
});

/* ------------------------------------------------------------ 3. dialogPassiveFail: each word, from the rule itself */

add('new', 'passive-fail-words', 'the rule names the first condition an AXUnknown window failed: role, modal, focused, main, size, answer_role, walk_read, walk_limit, deadline (a read refused past the scan deadline); nil when passive or not AXUnknown (and then no read at all)', () => {
  const W = o => shapeA(223, o);
  let deep = st('deep'); for (let i = 12; i >= 1; i--) deep = grp(`d${i}`, [deep]);
  const table = [
    ['role AXWindow passes', W({ AXRole: 'AXWindow' }), null],
    ['role AXHelpTag passes', W(), null],
    ['role AXSheet', W({ AXRole: 'AXSheet' }), 'role'], ['role AXDialog', W({ AXRole: 'AXDialog' }), 'role'],
    ['role "AXHelpTag "', W({ AXRole: 'AXHelpTag ' }), 'role'], ['role "axhelptag"', W({ AXRole: 'axhelptag' }), 'role'],
    ['role absent', W({ AXRole: undefined }), 'role'], ['role a number', W({ AXRole: 7 }), 'role'],
    ['role read fails', { ...W(), _status: { 'tip:AXRole': -25200 } }, 'role'],
    ['modal true', W({ AXModal: true }), 'modal'], ['modal absent', W({ AXModal: undefined }), 'modal'], ['modal 0', W({ AXModal: 0 }), 'modal'],
    ['focused true', W({ AXFocused: true }), 'focused'], ['focused "false"', W({ AXFocused: 'false' }), 'focused'],
    ['main true', W({ AXMain: true }), 'main'], ['main read unsupported', { ...W(), _status: { 'tip:AXMain': -25205 } }, 'main'],
    ['600 wide', W({ size: [600, 22] }), 'size'], ['no size', W({ size: undefined }), 'size'],
    ['a button', W({ children: [grp('tg1', [button('tb')])] }), 'answer_role'],
    ['a row in a list', W({ children: [el('l', 'AXList', [el('r', 'AXRow')])] }), 'answer_role'],
    ['a menu item', W({ children: [el('m', 'AXMenuItem')] }), 'answer_role'], ['a link', W({ children: [el('k', 'AXLink')] }), 'answer_role'],
    ['children read fails', { ...W(), _status: { 'tg1:AXChildren': -25200 } }, 'walk_read'],
    ['children transient', { ...W(), _status: { 'tg2:AXChildren': -25204 } }, 'walk_read'],
    ['children not a list', W({ children: undefined, AXChildren: 'PRIVATE' }), 'walk_read'],
    ['a child role absent', W({ children: [{ name: 'norole' }] }), 'walk_read'],
    ['65 elements', W({ children: [grp('tg1', Array.from({ length: 63 }, (_, i) => st(`t${i}`)))] }), 'walk_limit'],
    ['depth 13', W({ children: [deep] }), 'walk_limit'],
    // First failure wins: modal before size, size before the walk, role before everything.
    ['modal and 600 wide', W({ AXModal: true, size: [600, 22] }), 'modal'], ['600 wide and a button', W({ size: [600, 22], children: [button('tb')] }), 'size'],
    ['AXSheet and modal', W({ AXRole: 'AXSheet', AXModal: true }), 'role'],
  ];
  for (const [label, win, why] of table) {
    const { _status, ...w } = win;
    const r = runBin(currentBin, { direct: true, windows: [w], ...(_status ? { status: _status } : {}) });
    assert.deepEqual(behaviour(r), { passive: why === null, why }, `${label}: ${JSON.stringify(behaviour(r))}`);
    assert.equal(r.unbounded, 0, `${label}: an unbounded read`);
  }
  // deadline: the scan's clock passes its deadline at a read; the next read is refused, the word is deadline wherever it was.
  for (const at of ['tip:AXRole', 'tip:AXModal', 'tip:AXMain', 'tip:AXSize', 'tg1:AXChildren', 'tt:AXRole']) {
    const r = runBin(currentBin, { direct: true, windows: [W()], clockAt: at });
    assert.deepEqual(behaviour(r), { passive: false, why: 'deadline' }, `deadline at ${at}: ${JSON.stringify(r)}`);
    assert.equal(r.reads.at(-1), at, `deadline at ${at}: a read after the deadline (${r.reads})`);
  }
  // Not AXUnknown: no word and not one read.
  for (const subrole of ['AXDialog', 'AXSystemDialog', 'AXFloatingWindow', 'AXunknown', '']) {
    const r = runBin(currentBin, { direct: true, windows: [W({ AXSubrole: subrole })] });
    assert.deepEqual(behaviour(r), { passive: false, why: null }, subrole);
    assert.deepEqual(r.reads, [], `${subrole}: reads ${r.reads}`);
  }
  evidence.push(`passive-fail-words: ${table.length} windows, 6 deadline points, 5 other subroles: each the expected word (or none)`);
});

/* ------------------------------------------------------------ 4. the words on the row */

add('new', 'row-words', 'real Swift → bridge → read_page / screenshot row: dialogPassiveFail for each word a refusal can carry (role and walk_read after a one-off AX miss the scan\'s own read does not repeat; modal, focused, main, size, answer_role, walk_limit) and dialogCandRole AXWindow / AXHelpTag / other; a candidate that is not AXUnknown carries no dialogPassiveFail; a binding ambiguity carries both', async () => {
  const W = o => shapeA(223, o);
  const worlds = [
    ['role', { windows: [W()], statusOnce: { 'tip:AXRole': -25204 } }, { dialogCandRole: 'AXHelpTag', dialogPassiveFail: 'role' }, FIELD_A],
    ['role other', { windows: [W({ AXRole: 'AXGroup' })] }, { dialogCandRole: 'other', dialogPassiveFail: 'role' }, FIELD_A],
    ['modal', { windows: [W({ AXModal: true })] }, { dialogCandRole: 'AXHelpTag', dialogPassiveFail: 'modal' }, FIELD_A],
    ['focused', { windows: [shapeB({ AXFocused: true })] }, { dialogCandRole: 'AXWindow', dialogPassiveFail: 'focused' }, FIELD_B],
    ['main', { windows: [W({ AXMain: 1 })] }, { dialogCandRole: 'AXHelpTag', dialogPassiveFail: 'main' }, FIELD_A],
    ['size', { windows: [shapeB({ size: [600, 100] })] }, { dialogCandRole: 'AXWindow', dialogPassiveFail: 'size' }, FIELD_B],
    ['answer_role', { windows: [shapeB({}, [el('row', 'AXRow', options(6)), grp('b9', [st('foot', [st('footl')])])])] },
      { dialogCandRole: 'AXWindow', dialogPassiveFail: 'answer_role' }, { ...FIELD_B, dialogCandRoles: 'b0t14f0e19' }],
    ['walk_read', { windows: [shapeB()], statusOnce: { 'bscroll:AXChildren': -25200 } }, { dialogCandRole: 'AXWindow', dialogPassiveFail: 'walk_read' }, FIELD_B],
    ['walk_limit', { windows: [W({ children: [grp('tg1', Array.from({ length: 63 }, (_, i) => st(`t${i}`)))] })] },
      { dialogCandRole: 'AXHelpTag', dialogPassiveFail: 'walk_limit' }, { ...FIELD_A, dialogCandRoles: 'b0t63f0e65' }],
    ['not AXUnknown', { windows: [W({ AXSubrole: 'AXFloatingWindow' })] }, { dialogCandRole: 'AXHelpTag' }, { ...FIELD_A, dialogCandSubrole: 'AXFloatingWindow' }],
  ];
  let n = 0;
  for (const [label, w, words, diag] of worlds) {
    const reply = nativeReply(w);
    assert.deepEqual(facts(reply), { ...diag, ...words }, `${label}: native ${JSON.stringify(behaviour(reply))}`);
    const r = await chain(reply, n++ % 2 ? 'screenshot' : 'read_page');
    assert.deepEqual(ownNew(r.bridgeError), words, `${label}: bridge`);
    refused(r, 'dialog_probe_unknown', 'dialog_inspect', label);
    assert.deepEqual(rowNew(r.row), words, `${label}: row ${JSON.stringify(r.row)}`);
    assert.deepEqual(rowDiag(r.row), without(diag, ['error', 'stage', 'dialogProbePoint']), `${label}: DIALOGDIAG1 facts changed`);
    clean(r, label, reply);
    evidence.push(`row-words (${label}): row ${JSON.stringify({ ...rowDiag(r.row), ...rowNew(r.row) })}`);
  }
  // A binding ambiguity: an AXUnknown would-be dialog (title, OK) whose rect has two Chrome rows.
  const bound = { name: 'cand', num: 21, AXRole: 'AXWindow', ...FLAGS, AXTitle: SECRET.title, rect: [100, 100, 300, 80], size: [300, 80],
    children: [st('dtext'), button('dbutton', 'OK')] };
  const reply = nativeReply({ ...bindable(bound), chrome: [chromeRow(), chromeRow(2, 10)] });
  assert.deepEqual(facts(reply), { error: 'dialog_ambiguous', stage: 'dialog_binding', dialogAmbiguity: 'rect_many_chrome_rows', dialogCounts: 'c1s1r2',
    dialogCandSubrole: 'AXUnknown', dialogCandSize: 'small', dialogCandRoles: 'b1t1f0e3', dialogCandRole: 'AXWindow', dialogPassiveFail: 'answer_role' }, JSON.stringify(behaviour(reply)));
  const r = await chain(reply);
  refused(r, 'dialog_ambiguous', 'dialog_binding', 'binding');
  assert.deepEqual(rowNew(r.row), { dialogCandRole: 'AXWindow', dialogPassiveFail: 'answer_role' }, JSON.stringify(r.row));
  clean(r, 'binding', reply);
  // Nowhere else: no dialog, a bound dialog, inspect ambiguity, another failure site.
  for (const [label, w] of [['no dialog', { windows: [shapeA()] }], ['bound', bindable()], ['two candidates', { windows: [W({ AXModal: true }), shapeC()] }],
    ['walk guard', { windows: [W({ AXModal: true, children: [el('x', 'AXGroup', [], { AXRole: 7 })] })] }]]) {
    assert.deepEqual(ownNew(nativeReply(w)), {}, label);
  }
});

add('new', 'system-dialog-keeps', 'a native_dialog_final refusal turned into system_dialog (a macOS prompt) keeps the new words on its row, as it keeps the DIALOGDIAG1 facts', async () => {
  const error = await bridgeError(nativeReply({ windows: [shapeA(223, { AXFocused: true })] }));
  await world({ dialog: error, systemDialog: { systemDialog: true, owner: 'SecurityAgent' } });
  const r = await run('read_page', { tab: 10 });
  assert.equal(r.error?.code, 'system_dialog', r.text);
  assert.equal(r.row?.systemDialogFrom, 'dialog_probe_unknown');
  assert.deepEqual(rowNew(r.row), { dialogCandRole: 'AXHelpTag', dialogPassiveFail: 'focused' }, JSON.stringify(r.row));
  for (const k of NEW_KEYS) assert.equal(k in r.error, false, `receipt grew ${k}`);
});

/* ------------------------------------------------------------ 5. drops, at every hop */

const FINAL_REPLY = (extra = {}) => ({ ok: false, error: 'dialog_probe_unknown', stage: 'dialog_inspect', inputDelivery: 'not_sent', message: 'x',
  dialogProbePoint: 'native_dialog_final', ...extra });
const BIND_REPLY = (extra = {}) => ({ ok: false, error: 'dialog_ambiguous', stage: 'dialog_binding', inputDelivery: 'not_sent', message: 'x', ...extra });
const GOOD_FINAL = { dialogFinalReason: 'no_buttons', dialogCandSubrole: 'AXUnknown', dialogCandSize: 'small', dialogCandRoles: 'b0t14f0e25',
  dialogCandRole: 'AXWindow', dialogPassiveFail: 'answer_role' };
const GOOD_BIND = { dialogAmbiguity: 'rect_many_chrome_rows', dialogCounts: 'c1s1r2', dialogCandSubrole: 'AXUnknown', dialogCandSize: 'small',
  dialogCandRoles: 'b1t1f0e3', dialogCandRole: 'AXHelpTag', dialogPassiveFail: 'focused' };
const BAD = {
  dialogCandRole: ['axwindow', 'AXWindow ', 'AXSheet', 'AXDialog', 'Other', SECRET.role, SECRET.title, '', 0, null, ['AXWindow'], { AXWindow: 1 }],
  dialogPassiveFail: ['Role', 'size ', 'answer', 'stop', 'terminated', 'walk-read', SECRET.text, '', 1, null, ['role'], { role: 1 }],
};
/** Good words where they do not belong: another point, stage or code, inspect ambiguity, or dialogPassiveFail beside a
 * subrole that is not (a kept) AXUnknown. */
const OUT_OF_SCOPE = [
  ['another probe point', FINAL_REPLY({ ...GOOD_FINAL, dialogProbePoint: 'native_walk_guard' }), {}],
  ['final facts at dialog_binding', { ...FINAL_REPLY(GOOD_FINAL), stage: 'dialog_binding' }, {}],
  ['inspect ambiguity', { ...BIND_REPLY(GOOD_BIND), stage: 'dialog_inspect', dialogAmbiguity: 'candidates' }, {}],
  ['another code', { ...FINAL_REPLY(GOOD_FINAL), error: 'dialog_identity_mismatch' }, {}],
  ['passive fail beside AXDialog', FINAL_REPLY({ ...GOOD_FINAL, dialogCandSubrole: 'AXDialog' }), { dialogCandRole: 'AXWindow' }],
  ['passive fail beside other', BIND_REPLY({ ...GOOD_BIND, dialogCandSubrole: 'other' }), { dialogCandRole: 'AXHelpTag' }],
  ['passive fail with no subrole', FINAL_REPLY({ ...GOOD_FINAL, dialogCandSubrole: undefined }), { dialogCandRole: 'AXWindow' }],
  ['passive fail beside a malformed subrole', FINAL_REPLY({ ...GOOD_FINAL, dialogCandSubrole: 'AXUnknown ' }), { dialogCandRole: 'AXWindow' }],
];

add('guard', 'bridge-drops', 'bridge.js keeps dialogCandRole / dialogPassiveFail only from their closed sets, only on native_dialog_final or a binding ambiguity, and dialogPassiveFail only beside the kept subrole AXUnknown; every word of both sets is kept', async () => {
  for (const w of ROLE_WORDS) assert.equal((await bridgeError(FINAL_REPLY({ ...GOOD_FINAL, dialogCandRole: w }))).dialogCandRole, w);
  for (const w of FAIL_WORDS) {
    assert.equal((await bridgeError(FINAL_REPLY({ ...GOOD_FINAL, dialogPassiveFail: w }))).dialogPassiveFail, w);
    assert.equal((await bridgeError(BIND_REPLY({ ...GOOD_BIND, dialogPassiveFail: w }))).dialogPassiveFail, w);
  }
  assert.deepEqual(ownNew(await bridgeError(BIND_REPLY(GOOD_BIND))), { dialogCandRole: 'AXHelpTag', dialogPassiveFail: 'focused' });
  let n = 0;
  for (const [key, bads] of Object.entries(BAD)) for (const bad of bads) {
    for (const reply of [FINAL_REPLY({ ...GOOD_FINAL, [key]: bad }), BIND_REPLY({ ...GOOD_BIND, [key]: bad })]) {
      const e = await bridgeError(reply);
      assert.equal(Object.hasOwn(e, key), false, `${key} ${JSON.stringify(bad)} kept by the bridge`); n++;
    }
  }
  for (const [label, reply, keep] of OUT_OF_SCOPE) assert.deepEqual(ownNew(await bridgeError(reply)), keep, label);
  evidence.push(`bridge-drops: every word kept; ${n} malformed values and ${OUT_OF_SCOPE.length} out-of-scope replies dropped`);
});

add('guard', 'index-drops', 'index.js on its own (production captureNativeErrorFacts → the CALL record) keeps each word from its set on its code, stage and point, dialogPassiveFail only beside a kept AXUnknown; drops malformed values, values only on error.reply, getters, and a later error\'s record has none of an earlier one\'s', () => {
  const planted = (code, stage, f) => Object.assign(new bridge.BridgeError(code, 'x'), { stage, inputDelivery: 'not_sent', ...f });
  const finalError = f => planted('dialog_probe_unknown', 'dialog_inspect', { dialogProbePoint: 'native_dialog_final', ...f });
  const bindError = f => planted('dialog_ambiguous', 'dialog_binding', f);
  assert.deepEqual(recordNew(finalError(GOOD_FINAL)), { dialogCandRole: 'AXWindow', dialogPassiveFail: 'answer_role' });
  assert.deepEqual(recordNew(bindError(GOOD_BIND)), { dialogCandRole: 'AXHelpTag', dialogPassiveFail: 'focused' });
  assert.deepEqual(recordNew(Object.assign(finalError(GOOD_FINAL), { code: 'system_dialog', systemDialogFrom: 'dialog_probe_unknown' })),
    { dialogCandRole: 'AXWindow', dialogPassiveFail: 'answer_role' });
  for (const w of ROLE_WORDS) assert.equal(recordNew(bindError({ ...GOOD_BIND, dialogCandRole: w })).dialogCandRole, w);
  for (const w of FAIL_WORDS) assert.equal(recordNew(finalError({ ...GOOD_FINAL, dialogPassiveFail: w })).dialogPassiveFail, w);
  let n = 0;
  for (const [key, bads] of Object.entries(BAD)) for (const bad of bads) {
    assert.equal(key in recordNew(finalError({ ...GOOD_FINAL, [key]: bad })), false, `${key} ${JSON.stringify(bad)} kept`);
    assert.equal(key in recordNew(bindError({ ...GOOD_BIND, [key]: bad })), false, `${key} ${JSON.stringify(bad)} kept`); n += 2;
  }
  const scoped = [
    ['another point', planted('dialog_probe_unknown', 'dialog_inspect', { dialogProbePoint: 'native_children_read', ...GOOD_FINAL }), {}],
    ['final facts at binding', planted('dialog_probe_unknown', 'dialog_binding', { dialogProbePoint: 'native_dialog_final', ...GOOD_FINAL }), {}],
    ['another code', planted('dialog_identity_mismatch', 'dialog_binding', { dialogProbePoint: 'native_dialog_final', ...GOOD_FINAL }), {}],
    ['system_dialog from native_read_unknown', Object.assign(finalError(GOOD_FINAL), { code: 'system_dialog', systemDialogFrom: 'native_read_unknown' }), {}],
    ['inspect ambiguity', planted('dialog_ambiguous', 'dialog_inspect', { ...GOOD_BIND, dialogAmbiguity: 'candidates' }), {}],
    ['beside AXDialog', finalError({ ...GOOD_FINAL, dialogCandSubrole: 'AXDialog' }), { dialogCandRole: 'AXWindow' }],
    ['beside no subrole', bindError({ ...GOOD_BIND, dialogCandSubrole: undefined }), { dialogCandRole: 'AXHelpTag' }],
    ['beside a malformed subrole', finalError({ ...GOOD_FINAL, dialogCandSubrole: 'AXUNKNOWN' }), { dialogCandRole: 'AXWindow' }],
    ['only on error.reply', Object.assign(finalError({ dialogCandSubrole: 'AXUnknown' }), { reply: { dialogCandRole: 'AXWindow', dialogPassiveFail: 'size' } }), {}]];
  for (const [label, e, keep] of scoped) assert.deepEqual(recordNew(e), keep, `${label}: ${JSON.stringify(recordNew(e))}`);
  let ran = false;
  const sneaky = finalError({ dialogCandSubrole: 'AXUnknown' });
  Object.defineProperty(sneaky, 'dialogPassiveFail', { get() { ran = true; return 'size'; }, enumerable: true });
  Object.defineProperty(sneaky, 'dialogCandRole', { get() { ran = true; return 'AXWindow'; }, enumerable: true });
  assert.deepEqual(recordNew(sneaky), {}); assert.equal(ran, false, 'index.js ran a getter');
  assert.deepEqual(recordNew(finalError(GOOD_FINAL), planted('dialog_probe_unknown', 'dialog_inspect', { dialogProbePoint: 'native_walk_guard' })), {}, 'stale words kept');
  assert.deepEqual(recordNew(bindError(GOOD_BIND), finalError({ ...GOOD_FINAL, dialogPassiveFail: undefined })), { dialogCandRole: 'AXWindow' }, 'stale word kept');
  evidence.push(`index-drops: every word kept; ${n} malformed and ${scoped.length} out-of-scope errors, two getters dropped; no stale word`);
});

add('guard', 'row-drops', 'settings.activityRecord on its own and the production row: each word kept in scope, dialogPassiveFail only beside AXUnknown; malformed or out-of-scope values never reach the row', async () => {
  const rec = o => S.activityRecord({ tool: 'read_page', ok: false, ...o });
  const final = o => rec({ code: 'dialog_probe_unknown', stage: 'dialog_inspect', dialogProbePoint: 'native_dialog_final', dialogCandSubrole: 'AXUnknown', ...o });
  const bind = o => rec({ code: 'dialog_ambiguous', stage: 'dialog_binding', dialogCandSubrole: 'AXUnknown', ...o });
  for (const w of ROLE_WORDS) { assert.equal(final({ dialogCandRole: w }).dialogCandRole, w); assert.equal(bind({ dialogCandRole: w }).dialogCandRole, w); }
  for (const w of FAIL_WORDS) { assert.equal(final({ dialogPassiveFail: w }).dialogPassiveFail, w); assert.equal(bind({ dialogPassiveFail: w }).dialogPassiveFail, w); }
  assert.equal(rec({ code: 'system_dialog', systemDialogFrom: 'dialog_probe_unknown', stage: 'dialog_inspect', dialogProbePoint: 'native_dialog_final',
    dialogCandSubrole: 'AXUnknown', dialogPassiveFail: 'main' }).dialogPassiveFail, 'main');
  let n = 0;
  for (const [key, bads] of Object.entries(BAD)) for (const bad of bads) {
    assert.equal(key in final({ [key]: bad }), false, `${key} ${JSON.stringify(bad)}`);
    assert.equal(key in bind({ [key]: bad }), false, `${key} ${JSON.stringify(bad)}`); n += 2;
  }
  const scoped = [
    rec({ code: 'dialog_probe_unknown', stage: 'dialog_inspect', dialogProbePoint: 'native_text_value', dialogCandSubrole: 'AXUnknown', dialogCandRole: 'AXWindow', dialogPassiveFail: 'size' }),
    rec({ code: 'dialog_probe_unknown', stage: 'dialog_binding', dialogProbePoint: 'native_dialog_final', dialogCandSubrole: 'AXUnknown', dialogCandRole: 'AXWindow', dialogPassiveFail: 'size' }),
    rec({ code: 'page_dialog', stage: 'dialog_inspect', dialogProbePoint: 'native_dialog_final', dialogCandSubrole: 'AXUnknown', dialogCandRole: 'AXWindow', dialogPassiveFail: 'size' }),
    rec({ code: 'system_dialog', systemDialogFrom: 'native_read_unknown', stage: 'dialog_inspect', dialogProbePoint: 'native_dialog_final', dialogCandSubrole: 'AXUnknown', dialogCandRole: 'AXWindow', dialogPassiveFail: 'size' }),
    rec({ code: 'dialog_ambiguous', stage: 'dialog_inspect', dialogAmbiguity: 'candidates', dialogCandSubrole: 'AXUnknown', dialogCandRole: 'AXWindow', dialogPassiveFail: 'size' }),
    rec({ code: 'dialog_ambiguous', stage: 'dialog_identity', dialogCandSubrole: 'AXUnknown', dialogCandRole: 'AXWindow', dialogPassiveFail: 'size' })];
  for (const [i, out] of scoped.entries()) assert.deepEqual(rowNew(out), {}, `scope ${i}: ${JSON.stringify(rowNew(out))}`);
  for (const sub of ['AXDialog', 'other', 'none', undefined, 'AXUnknown ']) {
    assert.equal('dialogPassiveFail' in final({ dialogCandSubrole: sub, dialogPassiveFail: 'size' }), false, `beside ${sub}`);
  }
  // The production path: hostile values set on an error after the bridge never reach the row; a getter never runs.
  const planted = f => Object.assign(new bridge.BridgeError('dialog_probe_unknown', 'x'), { stage: 'dialog_inspect', inputDelivery: 'not_sent',
    dialogProbePoint: 'native_dialog_final', dialogCandSubrole: 'AXUnknown', ...f });
  for (const [label, error, keep] of [['hostile', planted({ dialogCandRole: SECRET.role, dialogPassiveFail: SECRET.text }), {}],
    ['good', planted({ dialogCandRole: 'other', dialogPassiveFail: 'walk_limit' }), { dialogCandRole: 'other', dialogPassiveFail: 'walk_limit' }],
    ['beside AXDialog', planted({ dialogCandSubrole: 'AXDialog', dialogCandRole: 'AXWindow', dialogPassiveFail: 'size' }), { dialogCandRole: 'AXWindow' }]]) {
    await world({ dialog: error });
    const r = await run('read_page', { tab: 10 });
    assert.deepEqual(rowNew(r.row), keep, `${label}: row ${JSON.stringify(r.row)}`);
    clean(r, label);
  }
  let ran = false;
  const sneaky = planted({});
  Object.defineProperty(sneaky, 'dialogPassiveFail', { get() { ran = true; return 'size'; }, enumerable: true });
  await world({ dialog: sneaky });
  const g = await run('read_page', { tab: 10 });
  assert.equal('dialogPassiveFail' in g.row, false, JSON.stringify(g.row)); assert.equal(ran, false, 'a getter ran');
  evidence.push(`row-drops: every word kept in scope; ${n} malformed values, ${scoped.length} out-of-scope records and 5 other subroles dropped; production path re-checked`);
});

add('guard', 'privacy', 'no title, text, label, role string or URL from the synthetic Chrome reaches a native reply\'s facts, a bridge error\'s new facts, a row or a receipt', async () => {
  const worlds = [{ windows: [shapeA(223, { AXRole: SECRET.role })] }, { windows: [shapeB({ AXModal: true })] }, { windows: [shapeC()] },
    { ...bindable({ name: 'cand', num: 21, AXRole: 'AXWindow', ...FLAGS, AXTitle: SECRET.title, rect: [100, 100, 300, 80], size: [300, 80],
      children: [st('dtext'), button('dbutton')] }), chrome: [chromeRow(), chromeRow(2, 10)] }];
  for (const w of worlds) {
    const reply = nativeReply(w);
    const r = await chain(reply);
    assert.ok(r.isError); clean(r, JSON.stringify(ownNew(reply)), reply);
    for (const v of Object.values(ownNew(r.bridgeError))) assert.ok([...ROLE_WORDS, ...FAIL_WORDS].includes(v), v);
  }
  assert.equal(nativeReply(worlds[0]).dialogCandRole, 'other', 'a private role string is reported as other');
});

add('guard', 'answer-set', 'the source\'s answering set is exactly the 22 reviewed roles (AXList not among them), and the window roles the rule accepts are exactly AXWindow and AXHelpTag', () => {
  const body = source.slice(source.indexOf('\nfunc axIsPassiveChromeWindow('), source.indexOf('\nfunc axPageDialog('));
  const at = body.indexOf('let answers: Set<String> = [');
  const literal = body.slice(at, body.indexOf(']', at));
  const named = [...literal.matchAll(/kAX(\w+)Role|"(AX\w+)"/g)].map(m => m[1] ? `AX${m[1]}` : m[2]);
  assert.deepEqual([...named].sort(), [...ANSWER_ROLES].sort(), literal);
  assert.equal(named.includes('AXList'), false);
  const guard = body.slice(body.indexOf('guard let role = read(w, kAXRoleAttribute)'), body.indexOf('else { return fail(.role) }'));
  assert.deepEqual([...guard.matchAll(/kAX(\w+)Role/g)].map(m => m[1]).sort(), ['HelpTag', 'Window'], guard);
  evidence.push(`answer-set: ${named.length} roles; accepted window roles AXWindow, AXHelpTag`);
});

add('kept', 'refusal-unchanged', 'the refusal the agent reads is the same with and without the new words: text, structuredContent.error, bridge calls and every other row field (native_dialog_final on read_page and screenshot; a binding ambiguity)', async () => {
  const strip = e => { const c = Object.assign(new bridge.BridgeError(e.code, e.message), e); for (const k of NEW_KEYS) delete c[k]; return c; };
  const bound = { name: 'cand', num: 21, AXRole: 'AXWindow', ...FLAGS, AXTitle: SECRET.title, rect: [100, 100, 300, 80], size: [300, 80],
    children: [st('dtext'), button('dbutton', 'OK')] };
  const replies = [nativeReply({ windows: [shapeA(223, { AXFocused: true })] }), nativeReply({ ...bindable(bound), chrome: [chromeRow(), chromeRow(2, 10)] })];
  for (const reply of replies) for (const tool of ['read_page', 'screenshot']) {
    const error = await bridgeError(reply);
    assert.notDeepEqual(ownNew(error), {}, 'the error carries new words');
    await world({ dialog: error }); const withWords = await run(tool, { tab: 10 });
    await world({ dialog: strip(error) }); const plain = await run(tool, { tab: 10 });
    assert.equal(withWords.text, plain.text, `${tool}: the agent's text changed`);
    assert.deepEqual(withWords.error, plain.error, `${tool}: structuredContent.error changed`);
    assert.deepEqual(withWords.calls, plain.calls, `${tool}: different bridge calls`);
    const base = row => { const o = { ...row }; for (const k of Object.keys(o)) if ([...NEW_KEYS, 't', 'ms', 'pid'].includes(k) || /Ms$/.test(k)) delete o[k]; return o; };
    assert.deepEqual(base(withWords.row), base(plain.row), `${tool}: other row fields changed`);
    assert.deepEqual(rowNew(plain.row), {});
  }
  evidence.push(`refusal-unchanged: ${replies.length} replies × 2 tools: same text, receipt, calls and row apart from the new words`);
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
if (prevBin) console.log(`  prev  ${PREV_REF}: compiled and run on ${prevCompared} scans`);
console.log(`\ntooltip2 tests: ${passed} passed, ${failed} failed.`);
await rm(tmp, { recursive: true, force: true }).catch(() => {});
process.exit(failed ? 1 : 0);
