/**
 * HEADLESS2 HL4 (docs/headless2-design.md §4): the input tools on a tab of this worker's own headless browser
 * (src/headless.js). Every event is a CDP Input event the browser itself produces (trusted, isTrusted true); nothing here
 * touches the user's Chrome, screen, mouse or keyboard, takes the input lock or raises a veil. The page scripts are
 * MyChrome's own (src/page/*.js), run in the tab's isolated world ('mychrome'), where read_page left its markers.
 *
 * Each function returns facts; src/index.js turns them into the receipt and checks what the action led to (escalation:
 * a block, a login, a navigation the list sends elsewhere). A JS dialog the input opens answers the call at once
 * ({dialog}); the CDP command it holds finishes after answer_dialog (the dialog race, §4.1).
 */
import { BridgeError } from './bridge.js';

/** The login-looking path of design §5.2 (the same rule as src/page/login.js). */
export const LOGIN_PATH = /(^|\/)(log-?in|sign-?in|signin|auth|sso|oauth|session\/new|accounts?\/(log-?in|sign-?in))(\/|$)/i;
export function urlLooksLogin(url) {
  try { return LOGIN_PATH.test(new URL(url).pathname); } catch { return false; }
}

/** press_key's 13 names → the CDP key fields (key, code, windowsVirtualKeyCode, text for the two that type one). */
export const KEYS = Object.freeze({
  escape: { key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 },
  enter: { key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: '\r' },
  tab: { key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 },
  up: { key: 'ArrowUp', code: 'ArrowUp', windowsVirtualKeyCode: 38 },
  down: { key: 'ArrowDown', code: 'ArrowDown', windowsVirtualKeyCode: 40 },
  left: { key: 'ArrowLeft', code: 'ArrowLeft', windowsVirtualKeyCode: 37 },
  right: { key: 'ArrowRight', code: 'ArrowRight', windowsVirtualKeyCode: 39 },
  home: { key: 'Home', code: 'Home', windowsVirtualKeyCode: 36 },
  end: { key: 'End', code: 'End', windowsVirtualKeyCode: 35 },
  pageup: { key: 'PageUp', code: 'PageUp', windowsVirtualKeyCode: 33 },
  pagedown: { key: 'PageDown', code: 'PageDown', windowsVirtualKeyCode: 34 },
  space: { key: ' ', code: 'Space', windowsVirtualKeyCode: 32, text: ' ' },
  backspace: { key: 'Backspace', code: 'Backspace', windowsVirtualKeyCode: 8 },
});
const keyEvents = k => [{ method: 'Input.dispatchKeyEvent', params: { type: k.text ? 'keyDown' : 'rawKeyDown', ...k } },
  { method: 'Input.dispatchKeyEvent', params: { type: 'keyUp', key: k.key, code: k.code, windowsVirtualKeyCode: k.windowsVirtualKeyCode } }];
const charEvents = ch => [{ method: 'Input.dispatchKeyEvent', params: { type: 'keyDown', key: ch, text: ch, unmodifiedText: ch } },
  { method: 'Input.dispatchKeyEvent', params: { type: 'keyUp', key: ch } }];
const mouse = (type, x, y, extra = {}) => ({ method: 'Input.dispatchMouseEvent', params: { type, x, y, ...extra } });
export const clickEvents = (x, y) => [mouse('mouseMoved', x, y, { button: 'none' }),
  mouse('mousePressed', x, y, { button: 'left', clickCount: 1 }), mouse('mouseReleased', x, y, { button: 'left', clickCount: 1 })];

const js = body => `JSON.stringify((function(){ try { ${body} } catch (e) { return { ok: true, error: String(e && e.message || e).slice(0, 120) }; } })())`;

/** The field scripts (isolated world): the marker's element, scrolled into view; the focused field's text (never a private
 * field's); the file names on a marker's file input. */
const SCRIPTS = {
  intoView: n => js(`var r = window.__chromeBridge, el = r && r.markers && r.markers[${n}];
    if (!el || !el.isConnected) return { ok: true, gone: true };
    el.scrollIntoView({ block: 'center', inline: 'center' }); return { ok: true };`),
  field: n => js(`var r = window.__chromeBridge, el = ${n == null ? 'document.activeElement' : `r && r.markers && r.markers[${n}]`};
    if (el && el.tagName === 'LABEL' && el.control) el = el.control;
    if (!el || !el.isConnected) return { ok: true, gone: true };
    var a = document.activeElement, focused = !!a && (a === el || el.contains(a));
    var type = String(el.type || '').toLowerCase(), ac = String(el.getAttribute && el.getAttribute('autocomplete') || '').toLowerCase();
    var priv = type === 'password' || /password|one-time-code|cc-/.test(ac);
    var editable = /^(INPUT|TEXTAREA)$/.test(el.tagName) || el.isContentEditable;
    var value = priv || !editable ? null : el.isContentEditable ? String(el.innerText) : String(el.value);
    return { ok: true, focused: focused, private: priv, editable: editable, value: value, tag: el.tagName.toLowerCase() };`),
  selectAll: n => js(`var r = window.__chromeBridge, el = ${n == null ? 'document.activeElement' : `r && r.markers && r.markers[${n}]`};
    if (el && typeof el.select === 'function') { el.select(); return { ok: true, selected: true }; } return { ok: true, selected: false };`),
  fileInput: n => `(function(){ var r = window.__chromeBridge, el = r && r.markers && r.markers[${n}];
    if (!el || !el.isConnected) return null;
    var isFile = function (x) { return x && x.tagName === 'INPUT' && String(x.type).toLowerCase() === 'file'; };
    if (isFile(el)) return el; if (el.tagName === 'LABEL' && isFile(el.control)) return el.control;
    var inner = el.querySelectorAll ? el.querySelectorAll('input[type=file]') : []; if (inner.length === 1) return inner[0];
    return null; })()`,
  fileNames: n => js(`var r = window.__chromeBridge, el = r && r.markers && r.markers[${n}];
    var isFile = function (x) { return x && x.tagName === 'INPUT' && String(x.type).toLowerCase() === 'file'; };
    if (el && !isFile(el) && el.tagName === 'LABEL') el = el.control;
    if (el && !isFile(el) && el.querySelectorAll) { var q = el.querySelectorAll('input[type=file]'); el = q.length === 1 ? q[0] : null; }
    if (!isFile(el)) { var all = document.querySelectorAll('input[type=file]'); el = all.length === 1 ? all[0] : null; }
    if (!el) return { ok: true, names: null };
    return { ok: true, names: Array.prototype.map.call(el.files || [], function (f) { return f.name; }) };`),
  scrollPos: () => js('var d = document.scrollingElement || document.documentElement; return { ok: true, x: Math.round(window.scrollX), y: Math.round(window.scrollY), h: window.innerHeight, w: window.innerWidth, max: Math.max(0, d.scrollHeight - window.innerHeight), url: location.href };'),
};
export const __scriptsForTests = SCRIPTS;

const LOCATE_ERRORS = { stale: 'stale_marker', no_such_marker: 'stale_marker', not_visible: 'target_unavailable' };
const notSent = (code, message, extra = {}) => Object.assign(new BridgeError(code, message), { inputDelivery: 'not_sent', ...extra });

/**
 * The tools. `engine()`: the current engine (src/headless.js createHeadless); `pageScript(name, vars)`: src/page/<name>.js.
 */
export function createHeadlessTools({ engine, pageScript }) {
  const evalJson = (tab, source, o) => engine().evalInPage(source, tab, o);
  const inView = (p, v) => p && v && p.x >= v.x && p.x <= v.x + v.width && p.y >= v.y && p.y <= v.y + v.height;

  /** locate.js MODE target (the click marker's box, aim and hit test); scrolled into view once when the aim is outside the
   * visible part. Throws stale_marker / target_unavailable / target_covered (not_sent). */
  async function locate(tab, marker, { scroll = true } = {}) {
    const run = async () => {
      try { return await evalJson(tab, await pageScript('locate', { MARKER: marker, MODE: 'target', DIR: null })); }
      catch (e) {
        if (LOCATE_ERRORS[e?.code]) throw notSent(LOCATE_ERRORS[e.code], `❌ ${e.message}；没有发送输入。`);
        throw e;
      }
    };
    let loc = await run();
    if (!(loc.visible && inView(loc.aim, loc.visible)) && scroll) {
      await evalJson(tab, SCRIPTS.intoView(marker));
      loc = await run();
    }
    if (!(loc.visible && inView(loc.aim, loc.visible))) {
      throw notSent('target_offscreen', `❌ [${marker}] 不在可见区域里，没有点击。先 read_page 再试。`);
    }
    if (!loc.hitOk) {
      throw notSent('target_covered', `❌ [${marker}] 被页面上的其他元素挡住了（${loc.hitBy || '遮挡层'}），没有点击。先处理挡住它的弹窗或横幅（read_page 看看）。`,
        { targetCoveredSource: 'dom_hit_test' });
    }
    return loc;
  }

  /** A trusted click at the marker's aim: {loc, mark, sent, dialog, settled}. */
  async function click(tab, { marker, scroll_into_view = true }) {
    const loc = await locate(tab, marker, { scroll: scroll_into_view !== false });
    const mark = engine().navMark(tab);
    const r = await engine().input(tab, clickEvents(loc.aim.x, loc.aim.y));
    if (r.dialog) return { loc, mark, dialog: r.dialog, settled: null };
    const settled = await engine().settle(tab, { mark: mark.navEvents });
    return { loc, mark, dialog: settled.dialog, settled };
  }

  async function clickPoint(tab, x, y) {
    const mark = engine().navMark(tab);
    const r = await engine().input(tab, clickEvents(x, y));
    if (r.dialog) return { mark, dialog: r.dialog, settled: null };
    const settled = await engine().settle(tab, { mark: mark.navEvents });
    return { mark, dialog: settled.dialog, settled };
  }

  async function hover(tab, { marker }) {
    const loc = await locate(tab, marker);
    const r = await engine().input(tab, [mouse('mouseMoved', loc.aim.x, loc.aim.y, { button: 'none' })]);
    return { loc, dialog: r.dialog };
  }

  async function pressKey(tab, { key, times = 1 }) {
    const k = KEYS[String(key || '').toLowerCase()];
    if (!k) throw notSent('bad_args', `❌ 不认识的键 ${String(key).slice(0, 20)}，没有按键。`);
    const n = Math.max(1, Math.min(20, Number(times) || 1));
    const mark = engine().navMark(tab);
    let sent = 0;
    for (let i = 0; i < n; i++) {
      const r = await engine().input(tab, keyEvents(k));
      sent++;
      if (r.dialog) return { sent, mark, dialog: r.dialog, settled: null };
    }
    const settled = await engine().settle(tab, { mark: mark.navEvents });
    return { sent, mark, dialog: settled.dialog, settled };
  }

  async function readField(tab, marker = null) {
    try { return await evalJson(tab, SCRIPTS.field(marker)); } catch (e) { if (e?.code === 'page_dialog') throw e; return null; }
  }

  /**
   * type_text: focus by a trusted click on `marker` (when given); `replace` selects the field's text first (the selectAll
   * editing command, else the isolated world's el.select()); ASCII printable text as key events, anything else (and
   * input_mode paste) by Input.insertText; then two read-backs; `submit` presses Enter only after a confirmed read-back.
   */
  async function typeText(tab, { text, marker = null, replace = false, submit = false, input_mode = 'keys' }) {
    const s = String(text ?? '');
    if (!s.trim()) throw notSent('blank_text', '❌ text 不能只有空白，没有输入。');
    let clickFacts = null;
    if (marker != null) {
      clickFacts = await click(tab, { marker });
      if (clickFacts.dialog) return { clicked: clickFacts, dialog: clickFacts.dialog, typed: false };
    }
    const before = await readField(tab, null);
    if (!before || before.gone || !before.editable) {
      throw Object.assign(notSent('no_text_field', `❌ ${marker != null ? `点了 [${marker}] 之后` : ''}焦点不在可输入的框里，没有输入文字。先 read_page 找到输入框的编号，再带 marker 调用。`),
        clickFacts ? { inputDelivery: 'sent' } : {});
    }
    if (replace) {
      await engine().input(tab, [{ method: 'Input.dispatchKeyEvent', params: { type: 'rawKeyDown', key: 'a', code: 'KeyA', windowsVirtualKeyCode: 65, modifiers: 4, commands: ['selectAll'] } },
        { method: 'Input.dispatchKeyEvent', params: { type: 'keyUp', key: 'a', code: 'KeyA', windowsVirtualKeyCode: 65, modifiers: 4 } }]);
      const after = await readField(tab, null);
      if (after && after.value != null && after.value !== '') {
        // Whether the command selected the whole text is not readable here; el.select() makes it so (inputs and textareas).
        await evalJson(tab, SCRIPTS.selectAll(null)).catch(() => null);
      }
    }
    const mark = engine().navMark(tab);
    const events = [];
    if (input_mode === 'paste') events.push({ method: 'Input.insertText', params: { text: s } });
    else {
      let run = '';
      const flush = () => { if (run) { events.push({ method: 'Input.insertText', params: { text: run } }); run = ''; } };
      for (const ch of s) {
        if (/^[\x20-\x7e]$/.test(ch)) { flush(); events.push(...charEvents(ch)); }
        else run += ch;
      }
      flush();
    }
    const r = await engine().input(tab, events);
    if (r.dialog) return { clicked: clickFacts, dialog: r.dialog, typed: true, mark };
    const one = await readField(tab, null), two = await readField(tab, null);
    const want = v => v != null && (replace ? v === s : v.includes(s));
    const priv = !!(one && one.private);
    const verified = !priv && !!one && !!two && want(one.value) && want(two.value) && one.value === two.value;
    let settled = null;
    if (submit && verified) {
      const k = await engine().input(tab, keyEvents(KEYS.enter));
      if (k.dialog) return { clicked: clickFacts, dialog: k.dialog, typed: true, verified, submitted: true, mark };
      settled = await engine().settle(tab, { mark: mark.navEvents });
    } else settled = await engine().settle(tab, { mark: mark.navEvents, quietMs: 100 });
    return { clicked: clickFacts, typed: true, verified, private: priv, submitted: !!(submit && verified), chars: [...s].length, mark, settled, dialog: settled?.dialog ?? null };
  }

  /** select_option: select.js plan (focus, the type-ahead text) → key events → select.js check; when the keys did not land,
   * batch 20's act.js chooses it by script once (a native <select> only). No menu opens in a headless page. */
  async function selectOption(tab, { marker, option, host = '' }) {
    const vars = MODE => ({ MARKER: marker, OPTION: String(option), MODE });
    const plan = await evalJson(tab, await pageScript('select', vars('plan')));
    if (plan.fail) {
      throw Object.assign(notSent('select_failed', plan.fail === 'no_option'
        ? `❌ 下拉框 [${marker}] 里没有「${String(option).slice(0, 60)}」，可选：${(plan.options || []).slice(0, 20).join(' / ')}。没有改动。`
        : `❌ 没能选择 [${marker}]（${plan.fail}），没有改动。`), { selectFailReason: plan.fail === 'no_option' ? 'no_option' : plan.fail === 'stale_marker' ? 'stale_marker' : 'other' });
    }
    if (plan.current === plan.index) return { already: true, text: plan.text };
    const events = [];
    for (const ch of String(plan.typeahead || '')) events.push(...charEvents(ch));
    const r = await engine().input(tab, events);
    if (r.dialog) return { dialog: r.dialog, text: plan.text };
    let check = await evalJson(tab, await pageScript('select', vars('check')));
    let via = 'keys';
    if (!check.selected) {
      const act = await evalJson(tab, await pageScript('act', { ACT: { mode: 'act', tool: 'select_option', marker, host, option: String(option) } }));
      if (act.acted) { via = 'script'; check = await evalJson(tab, await pageScript('select', vars('check'))); }
    }
    if (!check.selected) {
      throw Object.assign(new BridgeError('select_failed', `❌ 已在 [${marker}] 上键入，但下拉框没有显示「${plan.text}」；不会重发。先 read_page 看当前值。`),
        { inputDelivery: 'sent', noRetry: true, selectFailReason: 'readback_mismatch' });
    }
    return { text: plan.text, via };
  }

  /** scroll: one wheel event at the viewport's centre, `amount` screens; the position read before and after. */
  async function scroll(tab, { direction, amount = 1 }) {
    const pos0 = await evalJson(tab, SCRIPTS.scrollPos());
    const dy = Math.round((direction === 'up' ? -1 : 1) * Math.max(0.1, Math.min(20, Number(amount) || 1)) * pos0.h * 0.85);
    const r = await engine().input(tab, [mouse('mouseWheel', Math.round(pos0.w / 2), Math.round(pos0.h / 2), { deltaX: 0, deltaY: dy })]);
    if (r.dialog) return { dialog: r.dialog };
    let pos1 = pos0;
    for (let i = 0; i < 10; i++) {
      await new Promise(res => setTimeout(res, 50));
      pos1 = await evalJson(tab, SCRIPTS.scrollPos());
      if (pos1.y !== pos0.y) break;
    }
    return { from: pos0.y, to: pos1.y, max: pos1.max };
  }

  /** upload_file: the marker's own file input (or the one its label controls, or the only one inside it) gets the file
   * by DOM.setFileInputFiles; a button that opens a chooser is clicked with the chooser intercepted. Names read back. */
  async function uploadFile(tab, { marker, path }) {
    const e = engine();
    let objectId = await e.objectFor(tab, SCRIPTS.fileInput(marker));
    let how = 'input';
    if (objectId) await e.cdp(tab, 'DOM.setFileInputFiles', { files: [path], objectId });
    else {
      how = 'chooser';
      e.clearFileChooser(tab);
      await e.cdp(tab, 'Page.setInterceptFileChooserDialog', { enabled: true });
      try {
        const c = await click(tab, { marker });
        if (c.dialog) return { dialog: c.dialog, how };
        const chooser = await e.waitFileChooser(tab, 3000);
        if (!chooser?.backendNodeId) {
          throw Object.assign(new BridgeError('upload_unconfirmed', `❌ 点了 [${marker}]，但页面没有打开文件选择（这个元素不是文件输入框），没有上传。`),
            { inputDelivery: 'sent', noRetry: true });
        }
        await e.cdp(tab, 'DOM.setFileInputFiles', { files: [path], backendNodeId: chooser.backendNodeId });
      } finally {
        e.clearFileChooser(tab);
        await e.cdp(tab, 'Page.setInterceptFileChooserDialog', { enabled: false }).catch(() => {});
      }
    }
    const names = (await evalJson(tab, SCRIPTS.fileNames(marker)).catch(() => ({ names: null }))).names;
    return { how, names };
  }

  return { locate, click, clickPoint, hover, pressKey, typeText, selectOption, scroll, uploadFile, readField };
}
