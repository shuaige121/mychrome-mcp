/* CATALOG1 (docs/catalog1-design.md §2, §3.3, §4, §5): the site catalog's read-only page modes. Never a DOM write, a focus
 * change, an event, a field value or an action; nothing from the request becomes a selector, a RegExp or code.
 *   state     the page's origin and path, title, open dialog, headings
 *   find      the one element whose accessible name is `via` (role + name kept; never id, href or coordinates)
 *   inventory the controls of a dialog, the page or one anchored group, grouped by their nearest group title, with state
 *   probe     facts for the runner's waits (ready, busy, text hash, dialog, result count, first card link)
 *   results   the result count, the listing cards read into rows by fixed recognisers, the pager, the applied filters
 *   urlstate  the current URL's parameters (the catalog's keys only; or, observing, at most 16 plain pairs)
 * Excluded everywhere: editable content, credential areas (PAGE8 credentialAreas) and containers whose title is in a
 * closed list of private words (recent, saved, history, account, profile, …), e.g. a "Recent Searches" dropdown.
 * Result rows carry the listing agent's publicly shown name, agency and contact (phone, WhatsApp link) when the card
 * shows them (owner 2026-11-23); those fields come from fixed recognisers and are exempt from the digit rule, rows are
 * never written to disk by the caller. The two blocks between the "shared" lines are verbatim copies (test/catalog-page.test.mjs
 * pins them): v1 from src/page/routine.js, PAGE8 from fix/b8-page8 src/page/routine.js (22fe6ae), not merged. */
(function () {
  var request = typeof __CATALOG__ === 'undefined' ? null : __CATALOG__;
  var MAX_NAME = 160, MAX_PATH = 512;
  // -- shared (routine.js v1) begin
  var sensitiveWords = /(?:password|passcode|one[\s_-]*time|\botp\b|verification[\s_-]*code|security[\s_-]*code|\bcvv\b|\bcvc\b|credit[\s_-]*card|card[\s_-]*(?:number|num)|验证码|密码|信用卡|银行卡)/i;
  var secretKey = /^(?:token|access[-_]?token|refresh[-_]?token|secret|password|passcode|otp|code|auth|authorization|session|sessionid|reset|reset[-_]?password)$/i;
  function attr(el, key) { return el.getAttribute(key) || ''; }
  function normalize(value) { return String(value || '').replace(/\s+/g, ' ').trim(); }
  function hasSecret(value) {
    return /[\w.+-]+@[\w.-]+\.[a-z]{2,}/i.test(value) || /\d{6,}/.test(value) ||
      /\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)?\b/.test(value) ||
      /(?:token|secret|password|authorization|otp|code)\s*[:=]\s*\S+/i.test(value) ||
      /\b(?=[A-Za-z0-9_-]{24,}\b)(?=[A-Za-z0-9_-]*[0-9])[A-Za-z0-9_-]+\b/.test(value);
  }
  function cleanText(value) {
    var raw = String(value || ''), text = normalize(raw);
    var unsafe = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060-\u206f]/.test(raw) || hasSecret(text);
    // Do not return a secret-bearing label, even for a non-replayable capture.
    if (unsafe) return { text: '', unsafe: true };
    if (text.length > MAX_NAME) return { text: text.slice(0, MAX_NAME), unsafe: true };
    return { text: text, unsafe: false };
  }
  function inContext(el) {
    return !!el && el instanceof window.Element && el.ownerDocument === document && el.getRootNode() === document;
  }
  function visible(el) {
    if (!el || !el.isConnected) return false;
    try {
      for (var node = el; node && node.nodeType === 1; node = node.parentElement) {
        var style = window.getComputedStyle(node);
        if (node.hidden || attr(node, 'aria-hidden') === 'true' || style.display === 'none' ||
            style.visibility === 'hidden' || style.visibility === 'collapse' ||
            style.contentVisibility === 'hidden' || parseFloat(style.opacity) === 0) return false;
      }
      var rect = el.getBoundingClientRect();
      return !!rect && rect.width > 0 && rect.height > 0 && el.getClientRects().length > 0;
    } catch (e) { return false; }
  }
  function disabled(el) {
    try {
      if (el.disabled === true || el.matches(':disabled') || el.closest('[aria-disabled="true"],[inert]')) return true;
      if (el.tagName === 'LABEL' && el.control) return disabled(el.control);
    } catch (e) { return true; }
    return false;
  }
  function editable(el) {
    return /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName) || el.isContentEditable ||
      (el.hasAttribute('contenteditable') && attr(el, 'contenteditable') !== 'false') ||
      /^(textbox|searchbox|combobox)$/.test(attr(el, 'role').toLowerCase());
  }
  function privateField(el) {
    var p = window.__chromeBridgePrivate;
    if (!p) return false;
    try {
      if (p.set && p.set.has(el)) return true;
      if (p.forms && el.form && p.forms.has(el.form)) return true;
      return Array.isArray(p.like) && p.like.some(function (item) {
        return item && el.tagName === item.tag && attr(el, 'type').toLowerCase() === item.type &&
          ((item.id && el.id === item.id) || (item.name && attr(el, 'name') === item.name));
      });
    } catch (e) { return true; }
  }
  function sensitive(el) {
    if (el.tagName === 'LABEL' && el.control) return sensitive(el.control);
    if (!editable(el)) return false;
    if (privateField(el) || attr(el, 'type').toLowerCase() === 'password') return true;
    var autocomplete = attr(el, 'autocomplete').toLowerCase().split(/\s+/);
    if (autocomplete.some(function (part) { return /^(?:current-password|new-password|one-time-code|cc-.+)$/.test(part); })) return true;
    var hints = ['id', 'name', 'aria-label', 'placeholder', 'title'].map(function (key) { return attr(el, key); }).join(' ') + ' ' + label(el, false).text;
    return sensitiveWords.test(hints.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[_-]/g, ' '));
  }
  function staticText(root, visibleOnly) {
    var text = '', visited = 0, truncated = false;
    function walk(node) {
      if (++visited > 200 || text.length > 1024) { truncated = true; return; }
      if (node.nodeType === 3) { text += node.nodeValue || ''; return; }
      if (node.nodeType !== 1 || /^(SCRIPT|STYLE|NOSCRIPT|TEMPLATE)$/.test(node.tagName) || editable(node)) return;
      if (visibleOnly && node !== root) {
        var style = window.getComputedStyle(node);
        if (node.hidden || attr(node, 'aria-hidden') === 'true' || style.display === 'none' || style.visibility === 'hidden' ||
            style.visibility === 'collapse' || style.contentVisibility === 'hidden' || parseFloat(style.opacity) === 0) return;
      }
      for (var i = 0; i < node.childNodes.length; i++) walk(node.childNodes[i]);
    }
    walk(root);
    return { text: text, truncated: truncated };
  }
  function label(el, explicitOnly) {
    var refs = normalize(attr(el, 'aria-labelledby')).split(' ').filter(Boolean), parts = [], truncated = false;
    if (refs.length > 12) return { text: '', unsafe: true };
    refs.forEach(function (id) {
      var ref = document.getElementById(id);
      if (ref) { var text = staticText(ref); parts.push(text.text); truncated = truncated || text.truncated; }
    });
    var text = normalize(parts.join(' ')) || attr(el, 'aria-label');
    if (!text && !explicitOnly && el.labels) {
      Array.from(el.labels).slice(0, 12).forEach(function (node) {
        var item = staticText(node); parts.push(item.text); truncated = truncated || item.truncated;
      });
      text = normalize(parts.join(' '));
    }
    if (!text && !explicitOnly) text = attr(el, 'placeholder') || attr(el, 'title') || attr(el, 'alt');
    if (!text && !explicitOnly && !editable(el)) {
      var content = staticText(el); text = content.text; truncated = truncated || content.truncated;
    }
    var result = cleanText(text);
    result.unsafe = result.unsafe || truncated;
    return result;
  }
  function role(el) {
    var explicit = normalize(attr(el, 'role')).toLowerCase().split(' ')[0];
    if (/^[a-z][a-z-]{0,39}$/.test(explicit)) return explicit;
    var roles = { A: 'link', BUTTON: 'button', SELECT: 'combobox', TEXTAREA: 'textbox', SUMMARY: 'button', LABEL: 'label' };
    if (el.tagName === 'INPUT') {
      var type = el.type;
      return /^(checkbox|radio)$/.test(type) ? type : /^(button|submit|reset|image)$/.test(type) ? 'button' : type === 'number' ? 'spinbutton' : 'textbox';
    }
    return roles[el.tagName] || (editable(el) ? 'textbox' : 'generic');
  }
  function identifier(value) { return /^[A-Za-z0-9_.:-]{1,80}$/.test(value) && !hasSecret(value); }
  // -- shared (routine.js v1) end
  // -- shared (PAGE8 22fe6ae) begin
  function testIdOf(el) { return attr(el, 'data-testid') || attr(el, 'data-test-id') || attr(el, 'data-test') || attr(el, 'data-qa'); }
  function insideEditable(el) {
    for (var node = el; node && node.nodeType === 1; node = node.parentElement) if (node.tagName !== 'SELECT' && editable(node)) return true;
    return false;
  }
  function opaque(el) {
    try { return (/^(IFRAME|FRAME|FRAMESET|OBJECT|EMBED|PORTAL|FENCEDFRAME)$/i.test(el.tagName) || !!el.shadowRoot) && visible(el); } catch (e) { return true; }
  }
  function opaqueWithin(root) {
    if (opaque(root)) return true;
    var all = root.getElementsByTagName('*');
    for (var i = 0; i < all.length; i++) if (opaque(all[i])) return true;
    return false;
  }
  function shadowAncestor(el) {
    try { for (var node = el.parentElement; node; node = node.parentElement) if (node.shadowRoot) return true; } catch (e) { return true; }
    return false;
  }
  function unreadable(el) { return opaqueWithin(el) || shadowAncestor(el); }
  function labelRefs(el) {
    var out = [], refs = normalize(attr(el, 'aria-labelledby')).split(' ').filter(Boolean);
    for (var i = 0; i < refs.length && i < 12; i++) { var ref = document.getElementById(refs[i]); if (ref) out.push(ref); }
    return out;
  }
  function touches(roots, el) { return roots.some(function (a) { return a === el || a.contains(el) || el.contains(a); }); }
  function sourceConcealed(ref) {
    try {
      if (shadowAncestor(ref)) return true;
      var nodes = [ref].concat(Array.prototype.slice.call(ref.getElementsByTagName('*')));
      return nodes.some(function (n) { return !!n.shadowRoot || /^(IFRAME|FRAME|FRAMESET|OBJECT|EMBED|PORTAL|FENCEDFRAME)$/i.test(n.tagName); });
    } catch (e) { return true; }
  }
  function nameConcealed(el) {
    if (unreadable(el)) return true;
    var refs = labelRefs(el);
    try { if (el.labels) for (var i = 0; i < el.labels.length && i < 12; i++) refs.push(el.labels[i]); } catch (e) { return true; }
    return refs.some(sourceConcealed);
  }
  function credentialAreas() {
    var out = [], all = document.getElementsByTagName('*');
    for (var i = 0; i < all.length; i++) {
      var el = all[i];
      if (!editable(el) || !(sensitive(el) || nameConcealed(el))) continue;
      var form = el.form && el.form.nodeType === 1 && el.form.ownerDocument === document ? el.form : el.closest('form');
      var area = form || el.closest('fieldset') || el.parentElement;
      if (!area || area === document.body || area === document.documentElement) area = el;
      out.push(area);
      if (el.labels) for (var j = 0; j < el.labels.length && j < 12; j++) out.push(el.labels[j]);
    }
    return out;
  }
  // -- shared (PAGE8 22fe6ae) end
  /* ---------------------------------------------------------------- CATALOG1 */
  var MAX_CONTROLS = 400, MAX_GROUPS = 64, MAX_ELEMENTS = 60000, MAX_CARDS = 500, TEXT_ROW = 300, REGION_TEXT = 6000;
  var PRIVATE_WORDS = /\b(?:recent|recently|saved|history|account|profile|favou?rites?|shortlist(?:ed)?|my searches)\b|最近|历史|已保存|收藏|账户|个人资料/i;
  var CONTROL_ROLES = /^(?:button|checkbox|radio|switch|option|tab|textbox|searchbox|combobox|spinbutton|menuitem|menuitemcheckbox|menuitemradio|link|slider)$/;
  var COUNT_WORDS = ['results', 'result', 'properties', 'property', 'listings', 'listing', 'homes', 'units', 'rentals', '套', '条', '个结果', '个房源'];
  function lower(s) { return normalize(s).toLowerCase(); }
  function short(s, n) { s = normalize(s); return s.length > n ? s.slice(0, n) : s; }
  function elements(root) { return Array.prototype.slice.call((root || document).getElementsByTagName('*'), 0, MAX_ELEMENTS); }
  var url = (function () { try { var u = new URL(location.href); return /^https?:$/.test(u.protocol) ? u : null; } catch (e) { return null; } })();
  var page = url ? { origin: url.origin, path: url.pathname } : null;
  // Private containers: a heading-like element whose text is a private word marks its parent; a labelled container too.
  var privateRoots = null, credentialSet = null;
  function headingLike(el) {
    return /^(H[1-6]|LEGEND|SUMMARY|DT)$/.test(el.tagName) || attr(el, 'role').toLowerCase() === 'heading';
  }
  function computePrivate() {
    privateRoots = [];
    elements().forEach(function (el) {
      if (headingLike(el) || /title|heading|header/i.test(attr(el, 'class'))) {
        var t = staticText(el).text;
        if (t.length <= 60 && PRIVATE_WORDS.test(t) && el.parentElement && el.parentElement !== document.body) privateRoots.push(el.parentElement);
      }
      var named = attr(el, 'aria-label') || attr(el, 'title');
      if (named && named.length <= 60 && PRIVATE_WORDS.test(named) && !CONTROL_ROLES.test(role(el)) && el !== document.body) privateRoots.push(el);
    });
    credentialSet = credentialAreas();
  }
  // Inside a field (the element itself may be one: a control is listed by its name, never its content), in a credential
  // area, or in a private container.
  function privateArea(el) {
    if (!privateRoots) computePrivate();
    return (!!el.parentElement && insideEditable(el.parentElement)) || touches(credentialSet, el) ||
      privateRoots.some(function (r) { return r === el || r.contains(el); });
  }
  var COMMIT_WORDS = /^(?:apply|apply filters?|clear|clear all|reset|search|show(?: \d[\d,]*)? (?:results?|properties|listings)|done|cancel|save search|save|contact(?: agent)?|enquire|submit|send|book|buy|pay)$/i;
  // A dialog by its accessible name (label(dialog, true), as view() names it); the open ones, last (top-most) first.
  function openDialogs() {
    var out = [], nodes = document.querySelectorAll('dialog[open],[role="dialog"],[role="alertdialog"]');
    for (var i = nodes.length - 1; i >= 0; i--) if (visible(nodes[i])) out.push(nodes[i]);
    return out;
  }
  function dialogName(el) { var n = label(el, true); return n.unsafe ? '' : n.text; }
  function dialogNamed(name) {
    var found = openDialogs().filter(function (d) { return dialogName(d) === name; });
    return found.length === 1 ? found[0] : null;
  }
  function topDialog() { var d = openDialogs()[0]; return d ? dialogName(d) || null : null; }
  function headingsView() {
    var out = [], nodes = document.querySelectorAll('h1,h2');
    for (var i = 0; i < nodes.length && out.length < 6; i++) {
      if (!visible(nodes[i]) || privateArea(nodes[i])) continue;
      var h = cleanText(staticText(nodes[i], true).text);
      if (h.text && !h.unsafe) out.push(h.text);
    }
    return out;
  }
  function base() {
    return { ok: true, page: page, title: short(document.title, 300), dialog: topDialog(), headings: headingsView(), ready: document.readyState === 'complete' };
  }
  function fail(reason) { return JSON.stringify({ ok: false, error: reason, reason: reason, page: page }); }
  // The control's selection state, by the attribute that carries it (aria-pressed added to the v1 state() words).
  function controlState(el) {
    var out = {};
    [['aria-checked', 'checked'], ['aria-pressed', 'pressed'], ['aria-selected', 'selected'], ['aria-expanded', 'expanded']].forEach(function (p) {
      var v = attr(el, p[0]);
      if (v === 'true' || v === 'false' || v === 'mixed') out[p[1]] = v === 'true';
    });
    if (el.tagName === 'INPUT' && /^(checkbox|radio)$/.test(el.type)) out.checked = el.checked === true;
    if (el.tagName === 'OPTION') out.selected = el.selected === true;
    return out;
  }
  function stateWord(st) { return 'checked' in st ? 'checked' : 'pressed' in st ? 'pressed' : 'selected' in st ? 'selected' : null; }
  // A stable identity subset: role + name (tag only for a generic role). Never id/testId here (they need two loads to
  // be shown stable, §2.2), never href, marker or coordinates.
  function identity(el) {
    if (sensitive(el)) return null;
    var n = label(el, false);
    if (n.unsafe || !n.text) return null;
    var r = role(el), out = { role: r, name: n.text };
    if (r === 'generic') out.tag = el.tagName.toLowerCase();
    return out;
  }
  function controlLike(el) {
    var r = role(el);
    return CONTROL_ROLES.test(r) || el.tagName === 'SELECT' || (el.tagName === 'LABEL' && !!el.control);
  }
  // The anchor of a group (§2.2): the deepest visible element whose static text equals the title, not inside a control
  // unless it is one (an accordion header); exactly one, else none (ambiguous / missing).
  function anchorElement(text, root) {
    var want = lower(text), found = [];
    elements(root).forEach(function (el) {
      if (!visible(el) || editable(el) || privateArea(el) || /^(SCRIPT|STYLE)$/.test(el.tagName)) return;
      var t = staticText(el, true);
      if (t.truncated || lower(t.text) !== want) return;
      for (var c = el.firstElementChild; c; c = c.nextElementSibling) if (lower(staticText(c, true).text) === want) return;
      found.push(el);
    });
    return found.length === 1 ? { el: found[0] } : { reason: found.length ? 'anchor_ambiguous' : 'scope_missing' };
  }
  function groupRoot(anchorEl, root) {
    for (var a = anchorEl.parentElement; a && a !== root.parentElement; a = a.parentElement) {
      var all = elements(a);
      for (var i = 0; i < all.length; i++) if (all[i] !== anchorEl && !anchorEl.contains(all[i]) && controlLike(all[i])) return a;
      if (a === root) break;
    }
    return null;
  }
  function scopeRoot(req) {
    var root = document.body;
    if (req.within != null) {
      if (typeof req.within !== 'string') return { reason: 'bad_request' };
      root = dialogNamed(req.within);
      if (!root) return { reason: 'within_missing' };
    }
    if (req.anchor != null) {
      if (typeof req.anchor !== 'string' || !req.anchor) return { reason: 'bad_request' };
      var a = anchorElement(req.anchor, root);
      if (!a.el) return { reason: a.reason };
      var g = groupRoot(a.el, root);
      if (!g) return { reason: 'scope_missing' };
      return { el: g, anchor: a.el };
    }
    return { el: root };
  }
  /* find: the one element named `via` (opener, commit or option capture) */
  function findMode() {
    if (typeof request.via !== 'string' || !request.via || request.via.length > MAX_NAME) return fail('bad_request');
    var scope = scopeRoot(request);
    if (!scope.el) return fail(scope.reason);
    var want = normalize(request.via), exact = [], loose = [], hidden = [];
    elements(scope.el).forEach(function (el) {
      if (!controlLike(el) || privateArea(el) || !inContext(el)) return;
      var n = label(el, false);
      if (n.unsafe || !n.text) return;
      var hit = n.text === want ? exact : n.text.toLowerCase() === want.toLowerCase() ? loose : null;
      if (!hit) return;
      if (visible(el)) hit.push(el); else if (request.include_hidden === true) hidden.push(el);
    });
    var list = exact.length ? exact : loose.length ? loose : hidden;
    if (!list.length) return fail('target_missing');
    if (list.length > 1) return fail('target_ambiguous');
    var el = list[0], id = identity(el);
    if (!id) return fail('sensitive_target');
    var st = controlState(el), effect = {}, top = topDialog();
    if (top && !(dialogNamed(top) && dialogNamed(top).contains(el))) effect.dialog = top;
    if (st.expanded === true) effect.expanded = true;
    var out = base();
    out.target = id; out.state = st; out.hidden = !visible(el); out.effect = effect; out.disabled = disabled(el);
    return JSON.stringify(out);
  }
  /* inventory: the controls of a scope grouped by their nearest preceding group title */
  // An accordion / popup header: a control that opens or expands something (an opener candidate, §2.1 step 5).
  function openerLike(el) { return attr(el, 'aria-expanded') !== '' || /^(?:dialog|menu|listbox|true)$/.test(attr(el, 'aria-haspopup')); }
  function groupTitle(el, root) {
    // Walk back in document order for the nearest heading-like title of the same scope (an accordion header counts).
    var all = elements(root), at = all.indexOf(el);
    for (var i = at - 1; i >= 0; i--) {
      var t = all[i];
      if (t.contains(el) || privateArea(t)) continue;
      if (controlLike(t)) {
        if (!openerLike(t)) continue;
        var named = label(t, false);
        if (named.text && !named.unsafe && named.text.length <= 60) return named.text;
        continue;
      }
      var inControl = false;
      for (var p = t.parentElement; p && p !== root; p = p.parentElement) if (controlLike(p)) { inControl = true; break; }
      if (inControl) continue;
      if (!(headingLike(t) || (/^(LABEL|STRONG|B)$/.test(t.tagName) && !t.control) || /(?:^|[\s_-])(?:title|heading|header)(?:$|[\s_-])/i.test(attr(t, 'class')))) continue;
      var txt = cleanText(staticText(t, true).text);
      if (txt.text && !txt.unsafe && txt.text.length <= 60) return txt.text;
    }
    return null;
  }
  function inventoryMode() {
    var scope = scopeRoot(request);
    if (!scope.el) return fail(scope.reason);
    var hiddenToo = request.include_hidden === true, groups = [], byName = {}, skipped = { private: 0, sensitive: 0, unnamed: 0, hidden: 0, results: 0 }, total = 0;
    var openers = [], commits = [];
    var anchorText = scope.anchor ? cleanText(staticText(scope.anchor, true).text).text : null;
    // The page's own inventory leaves out the listing cards (results capture reads those).
    var cards = request.within == null && request.anchor == null ? cardGroup(document.body, null) : null;
    var nodes = elements(scope.el);
    for (var i = 0; i < nodes.length; i++) {
      var el = nodes[i];
      if (!controlLike(el) || el.tagName === 'LABEL' || !inContext(el)) continue;
      if (el.tagName === 'OPTION') continue;
      if (cards && cards.cards.some(function (c) { return c.contains(el); })) { skipped.results++; continue; }
      if (privateArea(el)) { skipped.private++; continue; }
      if (!visible(el) && !(hiddenToo && el.isConnected)) { skipped.hidden++; continue; }
      if (sensitive(el)) { skipped.sensitive++; continue; }
      var id = identity(el);
      if (!id) { skipped.unnamed++; continue; }
      if (scope.anchor && el === scope.anchor) continue;
      if (openerLike(el) && !/^(?:checkbox|radio|option|textbox|searchbox|spinbutton)$/.test(id.role)) {
        if (openers.length < MAX_GROUPS) openers.push({ role: id.role, name: id.name, expanded: attr(el, 'aria-expanded') === 'true' });
        continue;
      }
      if (/^(?:button|link)$/.test(id.role) && COMMIT_WORDS.test(id.name)) { if (commits.length < MAX_GROUPS) commits.push({ role: id.role, name: id.name }); continue; }
      var title = anchorText || groupTitle(el, scope.el) || '';
      if (!Object.prototype.hasOwnProperty.call(byName, title)) {
        if (groups.length >= MAX_GROUPS) return fail('result_too_large');
        byName[title] = { anchor: title || null, controls: [] };
        groups.push(byName[title]);
      }
      if (++total > MAX_CONTROLS) return fail('result_too_large');
      var st = controlState(el), c = { role: id.role, name: id.name, state: stateWord(st) };
      if (id.tag) c.tag = id.tag;
      if (c.state) c.on = st[c.state];
      if ('expanded' in st) c.expanded = st.expanded;
      if (!visible(el)) c.hidden = true;
      if (disabled(el)) c.disabled = true;
      if (el.tagName === 'SELECT') {
        c.options = Array.prototype.slice.call(el.options, 0, 200).map(function (o) {
          var t = cleanText(o.text), v = String(o.value || '');
          return { label: t.unsafe ? '' : t.text, value: v.length <= 64 && !hasSecret(v) ? v : null };
        }).filter(function (o) { return o.label; });
      }
      byName[title].controls.push(c);
    }
    var out = base();
    out.groups = groups; out.openers = openers; out.commits = commits; out.skipped = skipped;
    out.scope = { within: request.within || null, anchor: anchorText };
    return JSON.stringify(out);
  }
  /* results: count, cards, pager, applied filters */
  function numberAt(s) { var n = Number(String(s).replace(/,/g, '')); return Number.isSafeInteger(n) ? n : null; }
  // The number a count word follows (≤ 24 characters after it, or "word:" before it); string search only, no RegExp
  // from the catalog's words.
  function countIn(text, words) {
    var t = lower(text), re = /(\d{1,3}(?:,\d{3})+|\d+)/g, m;
    while ((m = re.exec(t))) {
      var after = t.slice(m.index + m[0].length, m.index + m[0].length + 40), before = t.slice(Math.max(0, m.index - 24), m.index);
      for (var w = 0; w < words.length; w++) {
        var word = String(words[w]).toLowerCase();
        if (!word) continue;
        var at = after.indexOf(word);
        if ((at >= 0 && at <= 24) || before.indexOf(word + ':') >= 0) { lastWord = words[w]; return numberAt(m[0]); }
      }
    }
    return null;
  }
  var lastWord = null;
  function siteCount(spec) {
    var words = spec && Array.isArray(spec.words) && spec.words.length ? spec.words.filter(function (w) { return typeof w === 'string' && w.length <= MAX_NAME; }) : COUNT_WORDS;
    var where = spec && spec.in ? spec.in : null, found = null;
    function scan(list) {
      for (var i = 0; i < list.length; i++) {
        var el = list[i];
        if (!visible(el) || privateArea(el)) continue;
        var t = staticText(el, true);
        if (t.truncated || t.text.length > 160) continue;
        var n = countIn(t.text, words);
        if (n !== null) return { count: n, el: el, text: short(t.text, 120), word: lastWord };
      }
      return null;
    }
    if (!where || where === 'headings') { found = scan(document.querySelectorAll('h1,h2,h3,h4,[role="heading"]')); if (found) found.in = 'headings'; }
    if (!found && (where === 'title' || !where)) {
      var n = countIn(document.title, words);
      if (n !== null) found = { count: n, el: null, text: short(document.title, 120), word: lastWord, in: 'title' };
    }
    if (!found && (where === 'text' || !where)) {
      found = scan(elements().filter(function (el) {
        for (var c = el.firstChild; c; c = c.nextSibling) if (c.nodeType === 3 && /\d/.test(c.nodeValue || '')) return !el.children.length || el.children.length <= 3;
        return false;
      }));
      if (found) found.in = 'text';
    }
    return found;
  }
  var PRICE = /(?:S\$|SGD|\$)\s?(\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?(?!\s*(?:psf|\/\s*sq|per\s+sq))(\s*\/\s*(?:mo|month)\b)?/i;
  function sameOriginLink(a) {
    try { var u = new URL(attr(a, 'href'), document.baseURI); return u.origin === page.origin && /^https?:$/.test(u.protocol) ? u : null; } catch (e) { return null; }
  }
  // A result link: origin + path only; digits are allowed (listing ids), anything that looks like a credential is not.
  function resultLink(u) {
    if (!u || u.username || u.password) return null;
    var parts = u.pathname.split('/'), previous = false;
    for (var i = 0; i < parts.length; i++) {
      var d;
      try { d = decodeURIComponent(parts[i]); } catch (e) { return null; }
      if (previous || /[\w.+-]+@[\w.-]+\.[a-z]{2,}/i.test(d) || /\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/.test(d) || /[=\\\s]/.test(d)) return null;
      previous = secretKey.test(d);
    }
    var href = u.origin + u.pathname;
    return href.length <= 512 ? href : null;
  }
  function isCard(el) {
    var links = el.tagName === 'A' ? [el] : el.getElementsByTagName('a'), ok = false;
    for (var i = 0; i < links.length && !ok; i++) if (sameOriginLink(links[i])) ok = true;
    return ok && PRICE.test(el.textContent || '');
  }
  function cardGroup(region, item) {
    var best = null, nodes = [region].concat(elements(region));
    for (var i = 0; i < nodes.length; i++) {
      var p = nodes[i];
      if (p.children.length < 3 || privateArea(p)) continue;
      var buckets = {};
      for (var c = p.firstElementChild; c; c = c.nextElementSibling) {
        var key = c.tagName.toLowerCase() + '|' + role(c);
        if (item && ((item.tag && item.tag !== c.tagName.toLowerCase()) || (item.role && item.role !== role(c)))) continue;
        (buckets[key] = buckets[key] || []).push(c);
      }
      for (var k in buckets) {
        if (buckets[k].length < 3) continue;
        var cards = buckets[k].filter(function (x) { return visible(x) && !privateArea(x) && isCard(x); });
        if (cards.length >= 3 && (!best || cards.length > best.cards.length)) best = { cards: cards, tag: k.split('|')[0], role: k.split('|')[1] };
      }
    }
    return best;
  }
  function maskSecrets(s) {
    return s.replace(/[\w.+-]+@[\w.-]+\.[a-z]{2,}/gi, '[email]').replace(/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)?\b/g, '[token]')
      .replace(/(?:token|secret|password|authorization|otp|code)\s*[:=]\s*\S+/gi, '[secret]')
      .replace(/\b(?=[A-Za-z0-9_-]{24,}\b)(?=[A-Za-z0-9_-]*[0-9])(?=[A-Za-z0-9_-]*[A-Za-z])[A-Za-z0-9_-]+\b/g, '[token]');
  }
  // The card's visible text without editable content or a credential area (staticText skips editables).
  function cardText(el) {
    var out = '';
    (function walk(node) {
      if (out.length > 4000) return;
      if (node.nodeType === 3) { out += ' ' + (node.nodeValue || ''); return; }
      if (node.nodeType !== 1 || /^(SCRIPT|STYLE|NOSCRIPT|TEMPLATE)$/.test(node.tagName) || editable(node) || (node !== el && privateArea(node))) return;
      if (node !== el && !visible(node) && node.getClientRects && node.children.length === 0) return;
      for (var i = 0; i < node.childNodes.length; i++) walk(node.childNodes[i]);
    })(el);
    return normalize(out);
  }
  function lines(el) {
    var out = [];
    elements(el).forEach(function (n) {
      if (n.children.length || editable(n)) return;
      var t = normalize(n.textContent);
      if (t && t.length <= 160) out.push({ el: n, text: t });
    });
    return out;
  }
  function attrHints(el) { return [attr(el, 'aria-label'), attr(el, 'title'), attr(el, 'alt')].join(' '); }
  function rooms(el, text, word) {
    var re = word === 'bed' ? /(\d{1,2})\s*(?:beds?|bedrooms?|br|bd)\b/i : /(\d{1,2})\s*(?:baths?|bathrooms?|ba)\b/i;
    var nodes = elements(el);
    for (var i = 0; i < nodes.length; i++) {
      var h = attrHints(nodes[i]);
      if (h.toLowerCase().indexOf(word) === -1) continue;
      var m = /(\d{1,2})/.exec(h) || /(\d{1,2})/.exec(normalize(nodes[i].textContent));
      if (m) return Number(m[1]);
      if (word === 'bed' && /studio/i.test(h)) return 'studio';
    }
    var t = re.exec(text);
    if (t) return Number(t[1]);
    if (word === 'bed' && /\bstudio\b/i.test(text)) return 'studio';
    return null;
  }
  function classHint(el, re) { return re.test(attr(el, 'class') + ' ' + testIdOf(el) + ' ' + attr(el, 'itemprop') + ' ' + attr(el, 'data-automation-id')); }
  function agentFields(el, text) {
    var out = {}, nodes = elements(el), contact = {};
    for (var i = 0; i < nodes.length; i++) {
      var n = nodes[i];
      if (editable(n) || privateArea(n)) continue;
      var t = normalize(staticText(n, true).text);
      if (!out.agency && t && t.length <= 80 && classHint(n, /agency|company|brokerage|realty/i)) out.agency = t;
      else if (!out.agent_name && t && t.length <= 80 && !/\d{3}/.test(t) && classHint(n, /agent[-_ ]?(?:name|info|details|card)?|lister|seller|salesperson/i) && !classHint(n, /agency/i) && !n.children.length) out.agent_name = t;
      if (n.tagName === 'A') {
        var href = attr(n, 'href'), m;
        if ((m = /^tel:\s*(\+?[\d\s()-]{8,20})$/i.exec(href)) && !contact.phone) contact.phone = normalize(m[1]);
        if ((m = /^https?:\/\/(?:wa\.me|api\.whatsapp\.com\/send|web\.whatsapp\.com\/send)\/?(?:\?phone=)?\+?(\d{8,15})/i.exec(href)) && !contact.whatsapp) contact.whatsapp = 'https://wa.me/' + m[1];
        if ((m = /[?&]phone=\+?(\d{8,15})/i.exec(href)) && /whatsapp/i.test(href) && !contact.whatsapp) contact.whatsapp = 'https://wa.me/' + m[1];
      }
    }
    if (!out.agent_name) { var by = /\b(?:listed by|agent:)\s*([A-Z][A-Za-z.'-]+(?:\s+[A-Z][A-Za-z.'-]+){0,4})/i.exec(text); if (by) out.agent_name = by[1]; }
    if (!out.agency) {
      var ls = lines(el);
      for (var j = 0; j < ls.length; j++) if (ls[j].text.length <= 80 && /\b(?:Pte\.?\s*Ltd\.?|Realty|Realtors?|Real Estate|Property Network|Properties)\b/.test(ls[j].text) && !PRICE.test(ls[j].text)) { out.agency = ls[j].text; break; }
    }
    if (!contact.phone) { var ph = /(?:\+65[\s-]?)?\b[689]\d{3}[\s-]?\d{4}\b/.exec(text); if (ph) contact.phone = normalize(ph[0]); }
    if (contact.phone || contact.whatsapp) out.contact = contact;
    return out;
  }
  function cardRow(el, typeWords) {
    var text = cardText(el), row = {}, m;
    var links = el.tagName === 'A' ? [el] : Array.prototype.slice.call(el.getElementsByTagName('a')), main = null;
    for (var i = 0; i < links.length && !main; i++) {
      var u = sameOriginLink(links[i]);
      if (u && u.pathname !== page.path && normalize(links[i].textContent || attr(links[i], 'aria-label'))) main = { a: links[i], u: u };
    }
    if (!main) for (var k = 0; k < links.length && !main; k++) { var u2 = sameOriginLink(links[k]); if (u2) main = { a: links[k], u: u2 }; }
    var heading = el.querySelector('h1,h2,h3,h4,h5,[role="heading"]');
    var title = heading ? normalize(staticText(heading, true).text) : main ? normalize(main.a.textContent) : '';
    if (title) row.title = short(maskSecrets(title), 160);
    if ((m = PRICE.exec(text))) { row.price_text = normalize(m[0]); row.price = numberAt(m[1]); }
    if ((m = /(\d{1,3}(?:,\d{3})+|\d+)\s*(?:sq\.?\s?ft|sqft|ft²|ft2|square feet)/i.exec(text))) row.size_sqft = numberAt(m[1]);
    if ((m = /(?:S\$|\$)\s?(\d{1,3}(?:,\d{3})*(?:\.\d+)?)\s*psf/i.exec(text))) row.psf = Number(m[1].replace(/,/g, ''));
    var beds = rooms(el, text, 'bed'), baths = rooms(el, text, 'bath');
    if (beds !== null) row.bedrooms = beds;
    if (baths !== null) row.bathrooms = baths;
    var ls = lines(el);
    for (var j = 0; j < ls.length; j++) {
      if (!/\b(?:MRT|LRT)\b|\b[A-Z]{2}\d{1,2}\b/.test(ls[j].text) || PRICE.test(ls[j].text)) continue;
      row.mrt = short(maskSecrets(ls[j].text), 100);
      var d = /(\d+(?:\.\d+)?)\s*(km|m)\b/i.exec(ls[j].text);
      if (d) row.mrt_m = Math.round(Number(d[1]) * (d[2].toLowerCase() === 'km' ? 1000 : 1));
      break;
    }
    var lt = text.toLowerCase(), bestType = null;
    (typeWords || []).forEach(function (w) {
      if (typeof w !== 'string' || !w || w.length > MAX_NAME) return;
      if (lt.indexOf(w.toLowerCase()) !== -1 && (!bestType || w.length > bestType.length)) bestType = w;
    });
    if (bestType) row.property_type = bestType;
    var agent = agentFields(el, text);
    if (agent.agent_name) row.agent_name = agent.agent_name;
    if (agent.agency) row.agency = agent.agency;
    if (agent.contact) row.contact = agent.contact;
    var link = main ? resultLink(main.u) : null;
    if (link) row.link = link;
    row.text = short(maskSecrets(text), TEXT_ROW);
    return row;
  }
  function pagerState(spec) {
    var nodes = elements(), want = spec && spec.next ? spec.next : null, found = null;
    for (var i = 0; i < nodes.length && !found; i++) {
      var el = nodes[i], r = role(el);
      if (!/^(link|button)$/.test(r) || privateArea(el)) continue;
      var n = label(el, false), name = n.unsafe ? '' : n.text;
      // The catalog's next control by its name (a last page often shows it as a disabled button, other pages as a link).
      var hit = (want && typeof want.name === 'string' && name.toLowerCase() === want.name.toLowerCase()) ||
        /^(?:next|next page|›|»|>|下一页|下页)$/i.test(name) || /\bnext\b/i.test(attr(el, 'aria-label'));
      if (hit && visible(el)) found = el;
    }
    if (!found) return { next: 'absent' };
    var off = disabled(found) || /(?:^|\s)disabled(?:\s|$)/.test(attr(found, 'class'));
    return { next: off ? 'disabled' : 'present', target: identity(found) };
  }
  function appliedView(region) {
    var chips = [], h1 = document.querySelector('h1');
    elements().forEach(function (el) {
      if (chips.length >= 30 || !visible(el) || privateArea(el) || (region && region.contains(el))) return;
      var r = role(el);
      if (!(classHint(el, /chip|pill|(?:^|[\s_-])tag(?:$|[\s_-])|filter-?item|applied|selected-?filter/i) || (r === 'button' && /remove|clear/i.test(attr(el, 'aria-label'))))) return;
      var t = cleanText(staticText(el, true).text);
      if (t.text && !t.unsafe && t.text.length <= 80) chips.push(t.text);
    });
    return { title: short(document.title, 300), h1: h1 && visible(h1) ? short(staticText(h1, true).text, 300) : '', chips: chips };
  }
  function resultsMode() {
    var spec = request, found = siteCount(spec.count || null);
    var region = document.body;
    var listSpec = spec.list && typeof spec.list === 'object' ? spec.list : {};
    var item = listSpec.item && typeof listSpec.item === 'object' ? listSpec.item : null;
    var group = null;
    if (listSpec.anchor === 'count' && found && found.el) {
      for (var a = found.el.parentElement; a && !group; a = a.parentElement) { group = cardGroup(a, item); if (a === document.body) break; }
    }
    if (!group) group = cardGroup(document.body, item);
    var out = base();
    out.site_count = found ? found.count : null;
    out.count_text = found ? found.text : null;
    if (found) { out.count_in = found.in; out.count_word = typeof found.word === 'string' ? found.word : null; }
    out.pager = pagerState(spec.pager || null);
    if (!group) {
      out.rows = null; out.why = 'cards_not_found';
      var main = document.querySelector('main') || document.body;
      out.region_text = short(maskSecrets(cardText(main)), REGION_TEXT);
      out.applied = appliedView(null);
      return JSON.stringify(out);
    }
    if (group.cards.length > MAX_CARDS) return fail('result_too_large');
    var max = Number.isSafeInteger(spec.max_rows) && spec.max_rows >= 0 ? spec.max_rows : 200;
    out.cards = group.cards.length;
    out.item = { tag: group.tag, role: group.role };
    out.rows = group.cards.slice(0, max).map(function (c) { return cardRow(c, spec.type_words); });
    out.more = group.cards.length > max;
    out.first_link = out.rows.length ? out.rows[0].link || null : null;
    out.applied = appliedView(group.cards[0].parentElement);
    return JSON.stringify(out);
  }
  /* probe: the runner's wait facts (it decides; two equal readings in a row count) */
  function hashText(s) { var h = 2166136261; for (var i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return (h >>> 0).toString(16); }
  function probeMode() {
    var out = base(), busy = false;
    elements().forEach(function (el) { if (!busy && visible(el) && (attr(el, 'aria-busy') === 'true' || role(el) === 'progressbar')) busy = true; });
    var text = normalize(document.body ? document.body.textContent : '');
    out.busy = busy; out.hash = hashText(text.slice(0, 50000)) + ':' + text.length;
    var found = siteCount(request.count || null);
    out.site_count = found ? found.count : null;
    var group = cardGroup(document.body, request.list && request.list.item ? request.list.item : null);
    out.cards = group ? group.cards.length : 0;
    var first = group ? group.cards[0] : null, link = null;
    if (first) { var as = first.tagName === 'A' ? [first] : first.getElementsByTagName('a'); for (var i = 0; i < as.length && !link; i++) link = resultLink(sameOriginLink(as[i])); }
    out.first_link = link;
    return JSON.stringify(out);
  }
  /* urlstate: the current URL's parameters */
  var SECRET_PARAM = /token|password|passwd|passcode|otp|auth|session|secret|csrf|xsrf|credential|api[-_]?key|cookie|jwt|bearer/i;
  function urlstateMode() {
    var params = [], omitted = 0, keys = Array.isArray(request.keys) ? request.keys.filter(function (k) { return typeof k === 'string' && k.length <= 64; }) : null;
    if (url.search.length > 8192) return fail('unsafe_page');
    new URLSearchParams(url.search).forEach(function (value, key) {
      if (keys && keys.indexOf(key) === -1) return;
      if (!keys && params.length >= 16) { omitted++; return; }
      if (!/^[A-Za-z][A-Za-z0-9_.[\]-]{0,63}$/.test(key) || secretKey.test(key) || SECRET_PARAM.test(key) || sensitiveWords.test(key)) { omitted++; return; }
      if (value.length > 64 || hasSecret(value) || /[\u0000-\u001f]/.test(value)) { params.push([key, null]); return; }
      params.push([key, value]);
    });
    var out = base();
    out.params = params; out.omitted = omitted;
    return JSON.stringify(out);
  }
  if (!request || typeof request !== 'object' || Array.isArray(request)) return fail('bad_request');
  if (!page) return fail('unsupported_page');
  try {
    switch (request.mode) {
      case 'state': return JSON.stringify(base());
      case 'find': return findMode();
      case 'inventory': return inventoryMode();
      case 'probe': return probeMode();
      case 'results': return resultsMode();
      case 'urlstate': return urlstateMode();
      default: return fail('bad_request');
    }
  } catch (e) { return fail('page_error'); }
})();
