# How do passwords, verification and access restrictions work?

When a password, verification code or site challenge needs you, the assistant can use `wait_for_user` to hand the page back. Complete the site's normal step yourself, then click Continue in MyChrome or accept your AI client's continue dialog. Until then MyChrome refuses input on that tab; a reply in the chat alone does not count. The assistant reads the current page again, checks what changed and picks up the original task.

MyChrome stops when it detects a CAPTCHA, bot check or access restriction. A 403 response, denied access or rate limit means the assistant should stop and report what happened. It must not retry or switch tools to get around the restriction. In the optional background browser, which is off by default, a 403 or 429 response or a human check closes that page instead; the site can be opened again after 16 minutes, then in your Chrome with real input. Personal input timing is not a guarantee against detection or blocking.

Detection cannot recognize every challenge. You can stop the active agent by pressing Esc twice quickly. See [your controls](../getting-started.md#your-controls).
