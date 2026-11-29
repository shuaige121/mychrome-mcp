# When should I use MyChrome or a headless browser?

Use MyChrome when you want your assistant to join a task in the Chrome you're already using. It can work on the same signed-in page, hand a step back to you and continue the original task after you click Continue in MyChrome. It reads through Chrome Apple Events and, by default, acts through the real pointer and keyboard on your Mac, with configurable input pace and optional habit sampling.

MyChrome's instructions tell your assistant to open web pages with `open_tab`, and MyChrome decides how each page opens. With the default settings, every page opens in your Chrome with a brief takeover. MyChrome also has its own optional background browser, off by default: a separate headless copy of the Google Chrome installed on your Mac that can open pages not on MyChrome's site list without using your screen, mouse or keyboard, and without your Chrome profile, cookies or logins. It has not been verified on real websites.

| Need | Starting point |
|---|---|
| Open a web page for a task | `open_tab`; MyChrome decides how the page opens |
| Continue work in your own signed-in Chrome tab | MyChrome, on that exact tab |
| Hand a step to the user, then continue the same page and task | MyChrome |
| Complete a CAPTCHA or site access check | The user, following the site's normal process |

MyChrome requires Apple Silicon macOS and Google Chrome. It shares one physical pointer and keyboard: reads may run concurrently, while input takes turns. Website compatibility still depends on the actual page and permissions; MyChrome does not guarantee access to a site.
