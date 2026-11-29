#!/usr/bin/env node
/* TOOLTIP1 (batch 12): on 2026-11-21 an agent's read_page and screenshot were both refused after a click_at with
 *   dialog_probe_unknown / dialog_inspect / native_dialog_final, dialogFinalReason no_buttons, dialogCandSubrole AXUnknown,
 *   dialogCandSize small, dialogCandRoles b0t1f0e4
 * : a small passive Chrome window (most likely the tip shown while the pointer rests on an element) taken for a dialog.
 * axPageDialog now skips a passive window, like the benign kinds, before the "more than one candidate" check. Passive:
 *   1. AXRole AXWindow (TOOLTIP2: or AXHelpTag), AXSubrole AXUnknown (the loop's own subrole read: any other window costs no
 *      extra read);
 *   2. AXModal, AXFocused, AXMain each read as a boolean false;
 *   3. a complete walk (children read ok or noValue, depth <= 12, <= 64 elements, every role a string) finds no role that
 *      can take an answer (the set below);
 *   4. AXSize readable, both sides < 600 pt.
 * Anything else, or a failed / transient / late read, a Stop or a deadline: not passive, and the scan runs as before.
 *
 * The real Swift (axPageDialog, axIsPassiveChromeWindow, axDialogCandidateLook, inspectBoundDialog, bindDialog, the Probe's
 * check / around / bounded AX reads) is compiled from src/native-chrome.swift with synthetic AX, twice: as it is ("current")
 * and with the one TOOLTIP1 line in axPageDialog removed ("control": the same code without the rule). A case that must not
 * be skipped asserts current == control (everything but the read log) and the exact code / stage / probe point; a window
 * that is not AXUnknown also has the identical read log. TOOLTIP1_BASELINE_REF=<git ref> (e.g. 65c3303) also compiles that
 * commit's native-chrome.swift and asserts control == baseline for every case, read log included. Nothing reaches Chrome,
 * AX, the input helper or the screen. TOOLTIP1_CASE=<name>[,…] runs those cases. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawn, spawnSync } from 'node:child_process';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cb-tooltip1-'));
const ONLY = process.env.TOOLTIP1_CASE ? process.env.TOOLTIP1_CASE.split(',') : null;
const BASELINE_REF = process.env.TOOLTIP1_BASELINE_REF || null;

/** The one call in axPageDialog's candidate loop (the control removes exactly this line). */
const SKIP_LINE = '        if axIsPassiveChromeWindow(w, subrole: subrole, until: deadline, failing: &passiveFail) { continue }   // TOOLTIP1: a tip, nothing to answer\n';
/** The roles that can take an answer, written out here (not read from the source) so a change to the set is caught.
 * TOOLTIP2 (batch 14): AXList left the set (a container; what it holds is judged by its own role): 22 roles. */
const ANSWER_ROLES = ['AXButton', 'AXTextField', 'AXTextArea', 'AXCheckBox', 'AXRadioButton', 'AXPopUpButton', 'AXMenuButton',
  'AXComboBox', 'AXLink', 'AXSlider', 'AXMenuItem', 'AXIncrementor', 'AXDisclosureTriangle', 'AXColorWell', 'AXDateField',
  'AXTimeField', 'AXMenuBarItem', 'AXTable', 'AXOutline', 'AXBrowser', 'AXRow', 'AXCell'];
/** Roles a tip may contain that take no answer (TOOLTIP2: AXList among them). */
const QUIET_ROLES = ['AXGroup', 'AXStaticText', 'AXImage', 'AXHeading', 'AXUnknown', 'AXScrollArea', 'AXProgressIndicator', 'AXHelpTag', 'AXList'];

/* ------------------------------------------------------------ the real Swift, compiled with synthetic AX */

/** FIELDFIX1: the control's inert passive rule (as test/dialogdiag1.test.mjs's): never passive, no word. */
const CONTROL_RULE = 'func axIsPassiveChromeWindow(_ w: AXUIElement, subrole: String, until scanDeadline: Date, failing why: inout DialogFailure.Candidate.PassiveFail?) -> Bool { false }';
/** The Swift program for one native-chrome.swift text; `passive` includes the real axIsPassiveChromeWindow. */
function program(source, { passive }) {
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
// TOOLTIP1: the passive rule's names, with the SDK's values (HIServices AXRoleConstants.h / AXAttributeConstants.h).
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
    let name: String, number: Int, rect: CGRect?, benign: Bool
    var attrs: [String: AnyObject] = [:]
    init(_ row: [String: Any]) {
        name = row["name"] as? String ?? "?"; number = row["num"] as? Int ?? 0; benign = row["benign"] as? Bool ?? false
        rect = (row["rect"] as? [Double]).map { CGRect(x: $0[0], y: $0[1], width: $0[2], height: $0[3]) }
        for (key, value) in row where key.hasPrefix("AX") && key != "AXSheets" { attrs[key] = value as AnyObject }
        if let children = row["children"] as? [[String: Any]] { attrs[kAXChildrenAttribute] = children.map { AXUIElement($0) } as AnyObject }
        if let sheets = row["AXSheets"] as? [[String: Any]] { attrs["AXSheets"] = sheets.map { AXUIElement($0) } as AnyObject }
        // "size": [w, h] (numbers, or "nan" / "inf" / "-inf"); "sizeType": "point" makes it a cgPoint AXValue.
        if let s = row["size"] as? [Any] {
            let side = { (v: Any) -> Double in (v as? Double) ?? Double(v as? String ?? "") ?? 0 }
            attrs[kAXSizeAttribute] = AXValue(CGSize(width: side(s[0]), height: side(s[1])), row["sizeType"] as? String == "point" ? .cgPoint : .cgSize)
        }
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
    // The four benign kinds are exercised by their own tests; here a window marked "benign" stands for one of them.
    func axIsWindowSharingIndicator(_ e: AXUIElement) -> Bool { false }
    func axIsInputSourceIndicator(_ e: AXUIElement, pid: pid_t) -> Bool { false }
    func axIsChromeTranslationBubble(_ e: AXUIElement) -> Bool { e.benign }
    func axIsChromePermissionPrompt(_ e: AXUIElement, pid: pid_t) -> Bool { false }
    func axRetryPause(until deadline: Date) {}
${fn('axPageDialog')}
${passive ? fn('axIsPassiveChromeWindow') : CONTROL_RULE}
${fn('axDialogCandidateLook')}
${fn('dialogAX')}
${fn('inspectBoundDialog')}
}
var output: [String: Any]
do {
    if let d = try Probe().inspect(pid: 7, target: nil) { output = ["ok": true, "open": true, "bound": d.identity != nil, "dialog": d.window.name] }
    else { output = ["ok": true, "open": false] }
} catch let e as DialogFailure { output = e.json }
catch is Halt { output = ["error": "terminated"] }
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
assert.equal(source.split(SKIP_LINE).length, 2, 'axPageDialog calls axIsPassiveChromeWindow exactly once, on the TOOLTIP1 line');
const controlSource = source.replace(SKIP_LINE, () => '');
// FIELDFIX1: the control keeps one other call, the unreadable-subrole case's (FIELDFIX1_CALL); it gets an inert rule (no word).
const FIELDFIX1_CALL = 'axIsPassiveChromeWindow(w, subrole: "AXUnknown", until: deadline, failing: &passiveFail)';
assert.equal(controlSource.split('axIsPassiveChromeWindow(w').length, 2, 'the control has no other call but FIELDFIX1\'s');
assert.equal(controlSource.split(FIELDFIX1_CALL).length, 2, 'that one is FIELDFIX1\'s');
const baselineSource = BASELINE_REF
  ? execFileSync('git', ['show', `${BASELINE_REF}:src/native-chrome.swift`], { cwd: new URL('..', import.meta.url), encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
  : null;
const [currentBin, controlBin, baselineBin] = await Promise.all([
  compile('current', program(source, { passive: true })),
  compile('control', program(controlSource, { passive: false })),
  baselineSource ? compile('baseline', program(baselineSource, { passive: false })) : null]);

const runBin = (binary, world) => {
  const r = spawnSync(binary, [JSON.stringify(world)], { encoding: 'utf8', timeout: 30_000 });
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(r.stdout);
};
let baselineCompared = 0;
/** The scan of this synthetic Chrome by the current code and by the control (and the baseline, when asked). */
function scan(world) {
  const current = runBin(currentBin, world), control = runBin(controlBin, world);
  if (baselineBin) { assert.deepEqual(runBin(baselineBin, world), before2(control), `baseline ${BASELINE_REF} differs from the control`); baselineCompared++; }
  return { current, control };
}
/** TOOLTIP2's row diagnostics: dialogPassiveFail is the current build's alone (the control has no rule to fail), and a
 * baseline from before TOOLTIP2 has neither; test/tooltip2.test.mjs asserts both words. */
const before2 = o => { const { dialogCandRole, dialogPassiveFail, ...rest } = o; return rest; };
// FIELDFIX1: dialogQuietFail names the passive rule's word too (the control's inert rule gives none: 'rule'); its own test
// (test/fieldfix1.test.mjs) asserts it.
const behaviour = o => { const { reads, unbounded, dialogPassiveFail, dialogQuietFail, ...rest } = o; return rest; };
const facts = o => Object.fromEntries(['error', 'stage', 'dialogProbePoint', 'dialogFinalReason', 'dialogCandSubrole', 'dialogCandSize',
  'dialogCandRoles', 'dialogAmbiguity', 'axRetries', 'axError', 'ok', 'open', 'bound', 'dialog'].filter(k => k in o && !(k === 'ok' && 'error' in o))
  .map(k => [k, o[k]]));

/* ------------------------------------------------------------ synthetic Chrome */

const text = (name = 'tiptext') => ({ name, AXRole: 'AXStaticText', AXValue: 'Synthetic tip text' });
const group = (name, children, o = {}) => ({ name, AXRole: 'AXGroup', children, ...o });
/** The field shape: a small AXUnknown window, not modal / focused / main, one static text in a group (4 elements). */
const tip = (o = {}) => ({ name: 'tip', num: 31, AXRole: 'AXWindow', AXSubrole: 'AXUnknown', AXModal: false, AXFocused: false,
  AXMain: false, size: [260, 40], rect: [300, 200, 260, 40], children: [group('tipgroup', [group('tipinner', [text()])])], ...o });
/** FIELDFIX1: the same, 60 pt tall (above DialogFailure.quietStripMaxHeight). */
const tipTall = (o = {}) => tip({ size: [260, 60], rect: [300, 200, 260, 60], ...o });
const tipWithTall = (extra, o = {}) => tipTall({ children: [group('tipgroup', [group('tipinner', [text(), ...extra])])], ...o });
/** The field shape with more elements beside the text. */
const tipWith = (extra, o = {}) => tip({ children: [group('tipgroup', [group('tipinner', [text(), ...extra])])], ...o });
const standard = (num = 11, rect = [0, 0, 800, 600], o = {}) => ({ name: `std${num}`, num, AXRole: 'AXWindow', AXSubrole: 'AXStandardWindow',
  AXMinimized: false, AXTitle: 'Synthetic page', rect, ...o });
const dialog = (o = {}) => ({ name: 'cand', num: 21, AXRole: 'AXWindow', AXSubrole: 'AXDialog', AXTitle: 'Synthetic dialog',
  rect: [100, 100, 300, 80], size: [300, 80], children: [text('dtext'), { name: 'dbutton', AXRole: 'AXButton', AXTitle: 'OK' }], ...o });
/** A bindable world (dialogdiag1's): one standard window (11) with its Chrome row, the real dialog (21) inside it. */
const bindable = (...extra) => ({ windows: [standard(), dialog(), ...extra], chrome: [{ id: 1, tabId: 9, rect: [0, 0, 800, 600], minimized: false }],
  cg: [{ num: 21, rect: [100, 100, 300, 80], layer: 3 }, { num: 11, rect: [0, 0, 800, 600], layer: 0 }] });
const FIELD = { error: 'dialog_probe_unknown', stage: 'dialog_inspect', dialogProbePoint: 'native_dialog_final', dialogFinalReason: 'no_buttons',
  dialogCandSubrole: 'AXUnknown', dialogCandSize: 'small', dialogCandRoles: 'b0t1f0e4' };
/** The field shape's 13 reads: the loop's subrole, then the rule's role, three flags, size and the walk (role, children). */
const PASSIVE_READS = ['tip:AXSubrole', 'tip:AXRole', 'tip:AXModal', 'tip:AXFocused', 'tip:AXMain', 'tip:AXSize', 'tip:AXChildren',
  'tipgroup:AXRole', 'tipgroup:AXChildren', 'tipinner:AXRole', 'tipinner:AXChildren', 'tiptext:AXRole', 'tiptext:AXChildren'];

const cases = [];
const add = (name, label, fn) => cases.push({ name, label, fn });
const evidence = [];

/** Skipped: the current code sees no dialog; the control (the code without the rule) refuses as the field did. */
function skipped(label, world, controlFacts) {
  const { current, control } = scan({ windows: [world] });
  assert.deepEqual(behaviour(current), { ok: true, open: false }, `${label}: current ${JSON.stringify(current)}`);
  assert.equal(current.unbounded, 0, `${label}: a read without the Probe's messaging timeout`);
  assert.deepEqual(facts(control), controlFacts, `${label}: control ${JSON.stringify(control)}`);
  return { current, control };
}
/** Not skipped: the current code does exactly what the control does (all but the read log), with these facts. */
function kept(label, world, expected, { sameReads = false } = {}) {
  const { current, control } = scan(world);
  assert.deepEqual(behaviour(current), behaviour(control), `${label}: current ${JSON.stringify(current)} vs control ${JSON.stringify(control)}`);
  assert.deepEqual(facts(current), expected, `${label}: ${JSON.stringify(behaviour(current))}`);
  if (sameReads) assert.deepEqual(current.reads, control.reads, `${label}: reads beyond the control's`);
  return { current, control };
}
const noButtons = (o = {}) => ({ ...FIELD, ...o });

/* ------------------------------------------------------------ 1. the field shape is not a dialog */

add('field-shape', 'the field\'s window (AXUnknown, not modal / focused / main, 260×40, one static text in two groups, no buttons) is no dialog; the code without the rule refuses it exactly as the field row did (no_buttons, AXUnknown, small, b0t1f0e4); 13 reads, its subrole read once (by the loop)', () => {
  const { current, control } = skipped('field', tip(), FIELD);
  assert.deepEqual(current.reads, ['app:AXWindows', ...PASSIVE_READS], `reads ${current.reads}`);
  evidence.push(`field-shape: current ${JSON.stringify(behaviour(current))}; control ${JSON.stringify(facts(control))}; reads: app:AXWindows + ${current.reads.length - 1} for the window`);
});

add('passive-variants', 'still passive: leaves with an empty children list, quiet roles (group, static text, image, heading, unknown, scroll area, progress indicator, help tag, list since TOOLTIP2), exactly 64 elements, a text at depth 12, 599×599, 0×0', () => {
  const quiet = QUIET_ROLES.map((role, i) => ({ name: `quiet${i}`, AXRole: role, ...(role === 'AXStaticText' ? { AXValue: 'x' } : {}) }));
  let deep = text(); for (let i = 11; i >= 1; i--) deep = group(`g${i}`, [deep]);
  for (const [label, world, control] of [
    ['empty children list on the leaf', tip({ children: [group('tipgroup', [group('tipinner', [{ ...text(), children: [] }])])] }), {}],
    ['quiet roles', tipWith(quiet), { dialogCandRoles: 'b0t2f0e13' }],
    ['64 elements', tip({ children: [group('tipgroup', Array.from({ length: 62 }, (_, i) => text(`t${i}`)))] }), { dialogCandRoles: 'b0t62f0e64' }],
    ['text at depth 12', tip({ children: [deep] }), { dialogCandRoles: 'b0t1f0e13' }],
    ['599×599', tip({ size: [599, 599] }), { dialogCandSize: 'medium' }],
    ['0×0', tip({ size: [0, 0] }), { dialogCandSize: 'tiny' }]]) {
    skipped(label, world, noButtons(control));
    evidence.push(`passive-variants: ${label} skipped`);
  }
});

add('passive-with-dialog', 'the passive window beside one real dialog (buttons, title): the real dialog is returned and bound, not dialog_ambiguous (the control: dialog_ambiguous / candidates), in either order; the dialog\'s own reads are those of the same world without the tip', () => {
  const alone = runBin(currentBin, bindable());
  assert.deepEqual(facts(alone), { ok: true, open: true, bound: true, dialog: 'cand' }, JSON.stringify(alone));
  for (const [label, world] of [['tip after', bindable(tip())], ['tip before', { ...bindable(), windows: [standard(), tip(), dialog()] }]]) {
    const { current, control } = scan(world);
    assert.deepEqual(facts(current), { ok: true, open: true, bound: true, dialog: 'cand' }, `${label}: ${JSON.stringify(current)}`);
    assert.deepEqual(facts(control), { error: 'dialog_ambiguous', stage: 'dialog_inspect', dialogAmbiguity: 'candidates' }, `${label}: control ${JSON.stringify(control)}`);
    assert.deepEqual(current.reads.filter(r => !r.startsWith('tip')), alone.reads, `${label}: the dialog's path changed`);
    evidence.push(`passive-with-dialog (${label}): current ${JSON.stringify(facts(current))}; control ${JSON.stringify(facts(control))}`);
  }
  // Two tips and nothing else: no dialog (the control: dialog_ambiguous).
  const two = scan({ windows: [tip(), tip({ name: 'tip2', num: 32, children: [text('tip2text')] })] });
  assert.deepEqual(behaviour(two.current), { ok: true, open: false }, JSON.stringify(two.current));
  assert.equal(two.control.error, 'dialog_ambiguous');
});

/* ------------------------------------------------------------ 2. each condition negated: not skipped, the old outcome */

add('subrole', 'not AXUnknown (AXDialog, AXSystemDialog, AXFloatingWindow, AXSystemFloatingWindow, and the near misses "AXunknown", "AXUnknown "): not skipped, the old refusal, and not one read beyond the control\'s', () => {
  for (const subrole of ['AXDialog', 'AXSystemDialog', 'AXFloatingWindow', 'AXSystemFloatingWindow', 'AXunknown', 'AXUnknown ']) {
    const named = ['AXDialog', 'AXSystemDialog', 'AXFloatingWindow', 'AXSystemFloatingWindow'].includes(subrole) ? subrole : 'other';
    kept(subrole, { windows: [tip({ AXSubrole: subrole })] }, noButtons({ dialogCandSubrole: named }), { sameReads: true });
  }
  // A real dialog (buttons, title) beside nothing: bound exactly as before, same reads.
  kept('real dialog', bindable(), { ok: true, open: true, bound: true, dialog: 'cand' }, { sameReads: true });
  // A window marked as a benign kind (it stands for the Translate bubble, also AXUnknown) is skipped by that check first: no
  // read of the passive rule.
  const benign = scan({ windows: [tip({ benign: true })] });
  assert.deepEqual(benign.current, benign.control, 'a benign window gained reads');
  assert.deepEqual(behaviour(benign.current), { ok: true, open: false });
  evidence.push('subrole: 6 subroles not skipped with identical reads; a real dialog and a benign window unchanged');
});

add('window-role', 'AXRole not AXWindow (AXSheet, AXUnknown, a number) or absent: not skipped, the old outcome', () => {
  for (const role of ['AXSheet', 'AXUnknown', 'AXGroup']) kept(role, { windows: [tip({ AXRole: role })] }, noButtons());
  kept('role 7', { windows: [tip({ AXRole: 7 })] }, { error: 'dialog_probe_unknown', stage: 'dialog_inspect', dialogProbePoint: 'native_walk_guard' });
  kept('role absent', { windows: [tip({ AXRole: undefined })] }, { error: 'dialog_probe_unknown', stage: 'dialog_inspect', dialogProbePoint: 'native_attribute_read' });
  kept('role read fails', { windows: [tip()], status: { 'tip:AXRole': -25200 } }, { error: 'dialog_probe_unknown', stage: 'dialog_inspect', dialogProbePoint: 'native_attribute_read' });
});

add('flags', 'AXModal, AXFocused, AXMain: each true, absent, a failed read, a number 0 or a string "false": not skipped, no_buttons as before', () => {
  let n = 0;
  for (const key of ['AXModal', 'AXFocused', 'AXMain']) {
    for (const [label, change] of [['true', { [key]: true }], ['absent', { [key]: undefined }], ['number 0', { [key]: 0 }], ['string', { [key]: 'false' }]]) {
      kept(`${key} ${label}`, { windows: [tip(change)] }, noButtons()); n++;
    }
    kept(`${key} read fails`, { windows: [tip()], status: { [`tip:${key}`]: -25200 } }, noButtons()); n++;
    kept(`${key} unsupported`, { windows: [tip()], status: { [`tip:${key}`]: -25205 } }, noButtons()); n++;
  }
  evidence.push(`flags: ${n} negated flag reads, each not skipped`);
});

add('answer-roles', `an element of any answering role (${ANSWER_ROLES.length}: ${ANSWER_ROLES.join(', ')}) or a secure text field anywhere in the walk: not skipped, the old outcome (a button: no_title, the rest: no_buttons)`, () => {
  for (const role of ANSWER_ROLES) {
    const el = { name: 'answer', AXRole: role, ...(role === 'AXButton' ? { AXTitle: 'Close' } : {}) };
    const fields = ['AXTextField', 'AXTextArea'].includes(role) ? 1 : 0;
    const expected = elements => role === 'AXButton'
      ? noButtons({ dialogFinalReason: 'no_title', dialogCandRoles: `b1t1f0e${elements}` })
      : noButtons({ dialogCandRoles: `b0t1f${fields}e${elements}` });
    // AXTitle 7: a window title that is not text, so a candidate with buttons stops at native_dialog_final (no_title).
    kept(role, { windows: [tipWith([el], { AXTitle: 7 })] }, expected(5));
    // The same role as the window's first child, before the text: still found.
    kept(`${role} top`, { windows: [tip({ AXTitle: 7, children: [el, group('tipgroup', [text()])] })] }, expected(4));
  }
  kept('secure text field', { windows: [tipWith([{ name: 'secure', AXRole: 'AXTextField', AXSubrole: 'AXSecureTextField' }])] },
    noButtons({ dialogCandRoles: 'b0t1f1e5' }));
  evidence.push(`answer-roles: ${ANSWER_ROLES.length} roles × 2 places and a secure field: none skipped`);
});

add('walk-reads', 'a children read failing (failure, unsupported, not a list, a persistent transient) or a role read failing (absent, failure, a number) anywhere in the walk: not skipped, the old outcome', () => {
  const P = point => ({ error: 'dialog_probe_unknown', stage: 'dialog_inspect', dialogProbePoint: point });
  // FIELDFIX1: 60 pt tall, above the unreadable-strip bound (48 pt): what TOOLTIP1's rule alone does with an unreadable walk.
  // Under the bound such a window is an unreadable strip (test/fieldfix1.test.mjs).
  const tip = (o = {}) => tipTall(o), tipWith = (extra, o = {}) => tipWithTall(extra, o);
  kept('children failure', { windows: [tip()], status: { 'tipgroup:AXChildren': -25200 } }, P('native_children_read'));
  kept('children unsupported', { windows: [tip()], status: { 'tipinner:AXChildren': -25205 } }, P('native_children_read'));
  kept('window children failure', { windows: [tip()], status: { 'tip:AXChildren': -25200 } }, P('native_children_read'));
  kept('children not a list', { windows: [tip({ children: undefined, AXChildren: 'PRIVATE_CHILDREN' })] }, P('native_children_read'));
  kept('children transient', { windows: [tip()], status: { 'tipgroup:AXChildren': -25204 } }, { ...P('native_children_read'), axRetries: 4, axError: -25204 });
  kept('children vanished', { windows: [tip()], status: { 'tiptext:AXChildren': -25202 } }, { ...P('native_children_read'), axRetries: 4, axError: -25202 });
  kept('role absent', { windows: [tipWith([{ name: 'norole' }])] }, P('native_attribute_read'));
  kept('role failure', { windows: [tip()], status: { 'tiptext:AXRole': -25200 } }, P('native_attribute_read'));
  kept('role transient', { windows: [tip()], status: { 'tipinner:AXRole': -25204 } }, { ...P('native_attribute_read'), axRetries: 4, axError: -25204 });
  kept('role a number', { windows: [tipWith([{ name: 'numrole', AXRole: 7 }])] }, P('native_walk_guard'));
});

add('walk-bounds', 'more than 64 elements, or an element deeper than 12: not skipped, the old outcome (65 elements: no_buttons; depth 13: native_walk_guard)', () => {
  kept('65 elements', { windows: [tip({ children: [group('tipgroup', Array.from({ length: 63 }, (_, i) => text(`t${i}`)))] })] },
    noButtons({ dialogCandRoles: 'b0t63f0e65' }));
  kept('300 elements', { windows: [tip({ children: [group('tipgroup', Array.from({ length: 298 }, (_, i) => text(`t${i}`)))] })] },
    noButtons({ dialogCandRoles: 'b0t99f0e300' }));
  let deep = text(); for (let i = 12; i >= 1; i--) deep = group(`g${i}`, [deep]);
  kept('depth 13', { windows: [tip({ children: [deep] })] }, { error: 'dialog_probe_unknown', stage: 'dialog_inspect', dialogProbePoint: 'native_walk_guard' });
});

add('size', 'a side >= 600, a negative or non-finite side, a size that is not a cgSize AXValue, absent or a failed read: not skipped, no_buttons as before', () => {
  for (const [label, change, size] of [
    ['600 wide', { size: [600, 40] }, 'small'], ['600 high', { size: [40, 600] }, 'small'], ['600×600', { size: [600, 600] }, 'medium'],
    ['4000×40', { size: [4000, 40] }, 'medium'], ['negative width', { size: [-1, 40] }, 'unknown'],
    ['negative height', { size: [40, -1] }, 'unknown'], ['nan', { size: ['nan', 40] }, 'unknown'],
    ['inf', { size: [40, 'inf'] }, 'unknown'], ['cgPoint value', { sizeType: 'point' }, 'unknown'], ['absent', { size: undefined }, 'unknown'],
    ['a number', { size: undefined, AXSize: 7 }, 'unknown']]) {
    kept(label, { windows: [tip(change)] }, noButtons({ dialogCandSize: size }));
  }
  kept('read fails', { windows: [tip()], status: { 'tip:AXSize': -25200 } }, noButtons({ dialogCandSize: 'unknown' }));
});

/* ------------------------------------------------------------ 3. Stop and deadlines */

add('stop-deadlines', 'a Stop, the scan deadline or the probe budget during the rule: no read after it, not skipped, and the scan ends as it does when they come before the walk (terminated / native_attribute_deadline / native_read_deadline)', () => {
  for (const at of ['tip:AXRole', 'tip:AXFocused', 'tip:AXSize', 'tipgroup:AXChildren', 'tiptext:AXRole']) {
    const stop = runBin(currentBin, { windows: [tip()], stopAt: at });
    assert.deepEqual(behaviour(stop), { error: 'terminated' }, `stop at ${at}: ${JSON.stringify(stop)}`);
    assert.equal(stop.reads.at(-1), at, `stop at ${at}: a read after the Stop (${stop.reads})`);
    const late = runBin(currentBin, { windows: [tip()], clockAt: at });
    assert.deepEqual(facts(late), { error: 'dialog_probe_unknown', stage: 'dialog_inspect', dialogProbePoint: 'native_attribute_deadline' }, `deadline at ${at}: ${JSON.stringify(late)}`);
    assert.equal(late.reads.at(-1), at, `deadline at ${at}: a read after the scan deadline (${late.reads})`);
    const budget = runBin(currentBin, { windows: [tip()], uptimeAt: at });
    assert.deepEqual(facts(budget), { error: 'dialog_probe_unknown', stage: 'native_read_deadline' }, `budget at ${at}: ${JSON.stringify(budget)}`);
    assert.equal(budget.reads.at(-1), at, `budget at ${at}: a read after the probe budget (${budget.reads})`);
  }
  // The same three with the trigger on the loop's subrole read (before the rule): the same endings, in both builds.
  for (const [key, expected] of [['stopAt', { error: 'terminated' }],
    ['clockAt', { error: 'dialog_probe_unknown', stage: 'dialog_inspect', dialogProbePoint: 'native_attribute_deadline' }],
    ['uptimeAt', { error: 'dialog_probe_unknown', stage: 'native_read_deadline' }]]) {
    const { current, control } = scan({ windows: [tip()], [key]: 'tip:AXSubrole' });
    assert.deepEqual(facts(current), expected, `${key} at the subrole: ${JSON.stringify(current)}`);
    assert.deepEqual(current, control, `${key} at the subrole: current and control differ`);
  }
  evidence.push('stop-deadlines: Stop, scan deadline and probe budget at 5 points of the rule: no later read, scan ends as before the walk');
});

/* ------------------------------------------------------------ 4. the set, as written */

add('answer-set', 'the source\'s set of answering roles is exactly the reviewed list (written out in this test)', () => {
  const body = source.slice(source.indexOf('\nfunc axIsPassiveChromeWindow('), source.indexOf('\nfunc axPageDialog('));
  const literal = body.slice(body.indexOf('let answers: Set<String> = ['), body.indexOf(']', body.indexOf('let answers: Set<String> = [')));
  const named = [...literal.matchAll(/kAX(\w+)Role|"(AX\w+)"/g)].map(m => m[1] ? `AX${m[1]}` : m[2]);
  assert.deepEqual([...named].sort(), [...ANSWER_ROLES].sort(), literal);
  for (const role of QUIET_ROLES) assert.equal(ANSWER_ROLES.includes(role), false, role);
  evidence.push(`answer-set: ${named.length} roles: ${named.join(', ')}`);
});

/* ------------------------------------------------------------ run */

let passed = 0, failed = 0;
for (const c of cases.filter(x => !ONLY || ONLY.includes(x.name))) {
  try { c.fn(); passed++; console.log(`  ok    ${c.name}: ${c.label}`); }
  catch (e) { failed++; console.log(`  FAIL ${c.name}: ${c.label}\n${e.stack}`); }
}
assert.ok(passed + failed > 0, `no case named ${ONLY}`);
for (const line of evidence) console.log(`  evidence  ${line}`);
if (baselineBin) console.log(`  baseline  ${BASELINE_REF}: ${baselineCompared} scans identical to the control (read log included)`);
console.log(`\ntooltip1 tests: ${passed} passed, ${failed} failed.`);
fs.rmSync(tmp, { recursive: true, force: true });
process.exit(failed ? 1 : 0);
