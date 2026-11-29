/* HEADLESS2 HL3 (docs/headless2-design.md §5.2): does this page ask for a login? Read-only, no page text leaves it.
   passwordVisible  a visible password input (not hidden, non-zero box, not display:none / visibility:hidden)
   pathLooksLogin   the path looks like a login page (the same rule as src/headless-tools.js LOGIN_PATH)
   shortPage        the body's text is under 3000 characters
   The server escalates to the user's Chrome when passwordVisible and (pathLooksLogin or shortPage); a long article with a
   「登录」 link and no password box is not a login page. */
(function () {
  var LOGIN = /(^|\/)(log-?in|sign-?in|signin|auth|sso|oauth|session\/new|accounts?\/(log-?in|sign-?in))(\/|$)/i;
  var visible = function (el) {
    try {
      var r = el.getBoundingClientRect();
      if (!(r.width > 0 && r.height > 0)) return false;
      var s = window.getComputedStyle(el);
      return s.display !== 'none' && s.visibility !== 'hidden' && Number(s.opacity) !== 0;
    } catch (e) { return false; }
  };
  var pw = false;
  try {
    var list = document.querySelectorAll('input[type=password]');
    for (var i = 0; i < list.length && !pw; i++) if (visible(list[i])) pw = true;
  } catch (e) {}
  var text = '';
  try { text = String((document.body && document.body.innerText) || ''); } catch (e) {}
  return JSON.stringify({ ok: true, passwordVisible: pw, pathLooksLogin: LOGIN.test(location.pathname), shortPage: text.length < 3000 });
})()
