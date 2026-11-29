/* FASTPATH2 script lane: select_option / type_text done by a page script on a site the server put on the script lane
   (src/input-lane.js). DOM only: no Apple Events, window, focus-of-the-app or JavaScript-world assumption, so the same
   source runs in Chrome's AppleScript world and in a CDP evaluation of a headless tab (src/script-lane.js injects the
   evaluator). It runs behind block.js in the same evaluation (the human-check gate).

   __ACT__ { mode: 'act' | 'read', tool: 'select_option' | 'type_text', marker, host,
             option? (select), text?, replace? (type), index? / expect? (read) }
     act   classify the target; anything but a plain native <select> or a plain text field returns
           { acted: false, refuse: <word> } BEFORE any write (src/input-lane.js TARGET_REASONS). Then one write
           with the element prototype's native setter (bypasses a framework's instance accessor, e.g. React's value
           tracker, in whichever world this runs), `input` + `change` dispatched on the element, and a first read-back.
     read  the second read-back: does the target still hold what act wrote (`matches`).
   The value read back goes only to the server for the comparison (never to the activity row). Always ok:true. */
(function () {
  var A = __ACT__;
  var wrote = false;   // set right before the one write: a throw after it is a delivered-but-unread action
  function out(o) { o.ok = true; o.href = String(location.href); return JSON.stringify(o); }
  function no(word) { return out({ acted: false, refuse: word }); }
  try {
    if (!A || typeof A !== 'object' || (A.mode !== 'act' && A.mode !== 'read')) return no('target_unknown');
    if (typeof A.host === 'string' && A.host && String(location.hostname) !== A.host) return no('host_changed');
    var reg = window.__chromeBridge && window.__chromeBridge.markers;
    var el = reg && reg[A.marker];
    if (!el || !el.isConnected) return no('target_stale');
    if (el.ownerDocument !== document) return no('target_iframe');
    if (el.getRootNode && el.getRootNode() !== document) return no('target_shadow');
    var canon = function (s) { return String(s == null ? '' : s).replace(/\r\n?/g, '\n'); };
    var norm = function (s) { return String(s == null ? '' : s).replace(/\s+/g, ' ').trim().toLowerCase(); };
    var tag = String(el.tagName).toUpperCase();
    var focus = function () { try { el.focus({ preventScroll: true }); } catch (e) { try { el.focus(); } catch (e2) {} } };
    var fire = function (data, kind) {
      var ev;
      try { ev = new InputEvent('input', { bubbles: true, composed: true, inputType: kind, data: data }); }
      catch (e) { ev = new Event('input', { bubbles: true, composed: true }); }
      el.dispatchEvent(ev);
      el.dispatchEvent(new Event('change', { bubbles: true }));
    };

    if (A.tool === 'select_option') {
      if (tag !== 'SELECT') return no('target_custom');
      if (el.multiple) return no('target_multiple');
      var opts = Array.prototype.slice.call(el.options);
      var SI = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'selectedIndex');
      var current = function () { return SI.get.call(el); };
      if (A.mode === 'read') {
        var at = current();
        return out({ acted: true, matches: el.isConnected && at === A.index, index: at,
          text: at >= 0 && opts[at] ? String(opts[at].text).replace(/\s+/g, ' ').trim() : '' });
      }
      var want = norm(A.option), idx = -1, i;
      for (i = 0; i < opts.length && idx < 0; i++) if (norm(opts[i].text) === want) idx = i;
      for (i = 0; i < opts.length && idx < 0; i++) if (norm(opts[i].value) === want) idx = i;
      if (idx < 0 && want) {
        var pre = [];
        for (i = 0; i < opts.length; i++) if (norm(opts[i].text).indexOf(want) === 0) pre.push(i);
        if (pre.length === 1) idx = pre[0];
      }
      if (idx < 0) return no('target_no_option');
      var opt = opts[idx], group = opt.parentElement, off = false;
      try { off = el.disabled || opt.disabled || (group && group.tagName === 'OPTGROUP' && group.disabled) || el.matches(':disabled'); } catch (e) { off = true; }
      if (off) return no('target_disabled');
      var label = String(opt.text).replace(/\s+/g, ' ').trim();
      if (current() === idx) return out({ acted: false, already: true, index: idx, text: label });
      focus();
      wrote = true;
      SI.set.call(el, idx);
      fire(null, 'insertReplacementText');
      var now = current();
      return out({ acted: true, index: idx, text: label, matches: now === idx, read: now });
    }

    if (A.tool !== 'type_text') return no('target_unknown');
    // Which field: a password / one-time-code / payment / private field never gets a script write (after.js rule).
    var type = tag === 'INPUT' ? String(el.getAttribute('type') || 'text').toLowerCase() : '';
    var editable = tag === 'TEXTAREA' || (tag === 'INPUT') || el.isContentEditable === true;
    if (tag === 'BUTTON') return no('target_submit');
    if (!editable) return no('target_custom');
    if (type === 'password') return no('target_password');
    if (type === 'file') return no('target_file');
    if (/^(submit|button|image|reset)$/.test(type)) return no('target_submit');
    if (/^(date|time|datetime-local|month|week)$/.test(type)) return no('target_temporal');
    if (tag === 'INPUT' && !/^(text|search|email|url|tel)$/.test(type)) return no('target_custom');
    var ac = String(el.getAttribute('autocomplete') || '').toLowerCase();
    var named = [el.getAttribute('name'), el.id, el.getAttribute('aria-label'), el.getAttribute('placeholder')].join(' ').toLowerCase();
    var masked = false;
    try { var cs = getComputedStyle(el); masked = !!cs && !!cs.webkitTextSecurity && cs.webkitTextSecurity !== 'none'; } catch (e) {}
    if (masked || /(^|\s)(current-password|new-password)(\s|$)/.test(ac) || /(^|[^a-z])(password|passwd)([^a-z]|$)/.test(named)) return no('target_password');
    if (/(^|\s)one-time-code(\s|$)/.test(ac) || /(^|[^a-z])(otp|one[-_ ]?time|passcode|captcha)([^a-z]|$)|验证码/.test(named)) return no('target_otp');
    if (/(^|\s)cc-[a-z-]+(\s|$)/.test(ac) || /(^|[^a-z])(pin|cvv|cvc|csc)([^a-z]|$)|card[-_ ]?num|cc[-_]?num/.test(named)) return no('target_private');
    var P = window.__chromeBridgePrivate;
    if (P) {
      try {
        if ((P.set && P.set.has(el)) || (P.forms && el.form && P.forms.has(el.form))) return no('target_private');
      } catch (e) { return no('target_private'); }
    }
    if (el.disabled || el.readOnly) return no('target_disabled');
    var text = canon(A.text);
    // A line break in a one-line input would be a Return there: a submit (real lane, v1).
    if (tag === 'INPUT' && /\n/.test(text)) return no('submit_requested');

    if (tag === 'INPUT' || tag === 'TEXTAREA') {
      var V = Object.getOwnPropertyDescriptor(tag === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype, 'value');
      var value = function () { return canon(V.get.call(el)); };
      if (A.mode === 'read') return out({ acted: true, matches: el.isConnected && value() === canon(A.expect), read: value() });
      var before = value();
      var next = A.replace ? text : before + text;
      if (el.maxLength >= 0 && next.length > el.maxLength) return no('target_maxlength');
      focus();
      wrote = true;
      V.set.call(el, next);
      fire(text, A.replace ? 'insertReplacementText' : 'insertText');
      var got = value();
      return out({ acted: true, expect: next, read: got, matches: got === next, changed: got !== before, kind: 'field' });
    }

    // contenteditable: the editor's own insertion command (no value property to set).
    var content = function () { return canon(el.textContent); };
    if (A.mode === 'read') {
      var c = content();
      return out({ acted: true, matches: el.isConnected && (A.replace ? norm(c) === norm(A.expect) : c.length >= String(A.expect).length && c.slice(-text.length) === text), read: c });
    }
    var was = content();
    focus();
    var sel = window.getSelection && window.getSelection(), range = document.createRange && document.createRange();
    if (sel && range) {
      range.selectNodeContents(el);
      if (!A.replace) range.collapse(false);
      sel.removeAllRanges();
      sel.addRange(range);
    }
    var done = false;
    wrote = true;
    try { done = typeof document.execCommand === 'function' && document.execCommand('insertText', false, text) === true; } catch (e) { done = false; }
    var after = content();
    if (!done && after === was) return no('page_refused');
    var expect = A.replace ? text : was + text;
    var ok = A.replace ? norm(after) === norm(text) : after.slice(-text.length) === text && after.length >= expect.length;
    return out({ acted: true, expect: expect, read: after, matches: ok, changed: after !== was, kind: 'editable' });
  } catch (e) {
    // Before the write nothing was written (not delivered); after it the action may have landed: never resent.
    return wrote ? out({ acted: true, matches: false, unread: true }) : no('script_unavailable');
  }
})()
