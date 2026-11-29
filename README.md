# MyChrome

**Keep browsing. Bring in AI when you need a hand.**

MyChrome is a local MCP server with a native macOS app. It lets Codex, Claude Code and other local stdio MCP clients work in the Google Chrome you already use, with your existing tabs, signed-in accounts and, by default, the real mouse and keyboard.

[Website](https://shuaige121.github.io/mychrome-mcp/) · [Source installation and permissions](https://shuaige121.github.io/mychrome-mcp/getting-started.html) · [MyChrome FAQ](https://shuaige121.github.io/mychrome-mcp/faq.html) · [中文](README.zh-CN.md)

<p align="center">
  <img src="site/assets/takeover-card-en.gif" width="400" height="441" alt="MyChrome's takeover card titled 'AI is using your computer'. It shows the agent 'Claude · demo', the sample task 'Reply to the supplier', step 3 of 7, a checklist that advances from 'Hold keyboard and mouse' to 'Type 54 characters' and 'Done', the time left, speed controls and 'Press Esc twice to stop'.">
</p>
<p align="center"><sub>The takeover card MyChrome shows while your assistant uses the mouse and keyboard.<br>Rendered from MyChrome's own code with a sample task; not a screen recording.</sub></p>


## How your assistant opens pages

- **Opening pages.** MyChrome’s instructions tell your assistant to open web pages with `open_tab`, and MyChrome decides how each page opens. With the default settings, every page opens in your Chrome with a brief takeover.
- **Optional background browser.** Off by default. When you turn it on, pages that are not on MyChrome’s site list can open in a separate headless copy of the Google Chrome installed on your Mac, without using your screen, mouse or keyboard and without your Chrome profile, cookies or logins. It has not been verified on real websites.
- **Your own Chrome, login or shared page.** When you ask your assistant to work on a page you already have open or in your own Chrome, MyChrome’s instructions direct it to that exact tab.
- **Sites that block automation.** Website compatibility depends on the site, account permissions and current page. At a CAPTCHA or bot check, MyChrome stops and hands over; it does not solve it. On access denial or rate limits, the assistant should stop and report.

## How it works

1. Browse as usual with your tabs and signed-in accounts.
2. In your existing AI conversation, name the page (title or URL) and the outcome. The assistant reads it first, works within your authorization and checks the result.
3. Take over for passwords, verification codes or other personal steps.
4. Click Continue in MyChrome, or accept your AI client’s continue dialog if it shows one. Until then MyChrome refuses input on that tab; a reply in the chat alone does not count. The assistant rereads the page before resuming.

## Example requests

These are example requests, not verified case studies:

- Update my LinkedIn page with the details I provide.
- Check my Facebook notifications and messages for people trying to reach me.
- Publish the article I wrote to the Facebook, Xiaohongshu, Reddit or LinkedIn accounts I specify.

Compatibility depends on the site, account permissions and current page; no workflow is guaranteed.

## You stay in control

Press Esc twice within 0.8 seconds to stop the current agent and regain the mouse and keyboard. A new instruction is needed before another takeover. Stopping does not undo actions already sent. The pause control blocks further input from every connection. During takeover, ordinary physical input is intercepted; the takeover card shows the agent, task, checklist, time left and speed. Physical actions from several agents queue for one pointer and keyboard; page reads can run together.

No. At a CAPTCHA or bot check, MyChrome stops and hands over. On access denial or rate limits, the assistant should stop and report the restriction, without retrying or switching tools to get around it.

## At your pace

Choose follow-task, key-by-key or paste input, with typing, pointer and scrolling speed from 0.5× to 3×. Use paste for Chinese or other text key-by-key input cannot type. Optional personal input habit sampling is experimental: a 3-minute sample supplies timing statistics for later input; values without enough samples keep defaults. You can turn it off, resample or delete it. Only a local statistical summary is stored: no keys, typed text, screen coordinates, window or app names, or screenshots; raw events are never written to disk. It is not a behavioural clone and does not guarantee a site will accept automation.

## Works with your assistant

Yes. New conversation (⌘N) starts a separate conversation with an installed, signed-in CLI, a model from that CLI, a supported reasoning effort and a working folder; the first task is optional. These choices do not rewrite client configuration. App-created conversations show live text, follow-up replies and supported questions or approval requests. Stop generation interrupts them. Closing the app leaves them running; reopening rejoins them while the backend process is alive, with no automatic recovery after it exits. An existing Codex conversation needs a supported local integration and an associated thread.

MyChrome runs on the Mac whose Chrome it controls. Your AI client supplies model access under its own account; its charges or subscription may apply.

## New in 0.16.0

- **Pages open with `open_tab` alone.** Your assistant opens pages with just a URL; the reason argument is now optional. The separate `site_route` tool is gone, and older prompts that call it get a short reply pointing to `open_tab`.

- **Optional background browser, off by default.** With `CHROME_BRIDGE_HEADLESS=1` in the MCP server’s environment, or `"headless": true` in MyChrome’s settings file, pages that are not on MyChrome’s site list can open in its own background browser, a separate headless copy of the Google Chrome already installed on your Mac, instead of in your Chrome window. Background pages never use your screen, mouse or keyboard, and never see your Chrome profile, cookies or logins. Pressing Esc twice does not stop work in a background page; the pause control does. The background browser is not disguised, so some sites refuse it at first. Not yet verified on real websites.

- **Optional script input, off by default.** With `CHROME_BRIDGE_INPUT_LANE=auto`, dropdowns and text fields on sites outside the anti-automation list are filled by page script, without taking over your mouse and keyboard. Listed sites, submit steps and private fields keep real input. A 403 or human check pauses the site for 16 minutes and moves it to real input. Not yet tried in real Chrome.

- **Continue in MyChrome after a hand-off.** After your assistant hands a page to you, MyChrome refuses input on that tab until you click Continue in MyChrome or accept your AI client’s continue dialog; a reply in the chat alone does not count. The assistant then rereads the page before going on.

- **Takeover gives itself back.** If your assistant makes no MyChrome call for 2 minutes, or a takeover has lasted 30 minutes, MyChrome returns your mouse and keyboard. The task is kept and continues on the next step.

- **Fewer stuck sessions.** A call that keeps failing the same way is refused after three tries, and failed replies say what to do next. If Chrome stops answering, a page read returns within seconds with a picture of the page or a clear stop.

- **Clearer handling of what is in the way.** Tooltips, suggestion lists and Chrome’s own small windows no longer stop page reads. When another app’s window or a macOS prompt blocks a step, MyChrome hands input back and names what is in the way, without its text.

- **Site catalogs.** The new `site_flow` tool keeps a local list of a site’s filters and applies verified URL filters in one call, reporting how many results the site shows and how many were read. It replaces the MCP `routines` tool; the Website routines page is unchanged.

After updating an existing checkout, rebuild the native helpers with `npm run build`. Full notes: [release notes](docs/release/CHANGELOG.md).

## Get started

Codex and Claude Code can use the browser tools; other local stdio MCP clients can connect with the printed paths. You need an Apple Silicon Mac with macOS 13+, Google Chrome in `/Applications`, native arm64 Node.js 24+ recommended (20.19+ and 22.13+ also supported), Git and Xcode Command Line Tools. Intel Macs, Rosetta Node, Windows, Linux and other browsers are not supported. MyChrome runs on the Mac whose Chrome it controls.

```bash
git clone https://github.com/shuaige121/mychrome-mcp.git
cd mychrome-mcp
bash scripts/setup.sh
```

Setup checks prerequisites, installs dependencies, builds native helpers, installs the app in `~/Applications` and checks permissions. It does not change your AI client’s configuration or grant macOS permissions. Keep the checkout in place. MyChrome is installed from source and is not published to npm.

Run `bash scripts/setup.sh --instructions` for the client connection commands. Use `node src/index.js doctor` to check permissions. No extension, debugging port or separate browser profile is needed; page reading uses Chrome’s “Allow JavaScript from Apple Events” setting.

In 0.15.0, MyChrome’s windows and notifications follow your Mac’s language (English or Chinese), with a Language setting under Settings in the menu bar panel. You can also set `CHROME_BRIDGE_UI_LANG=en|zh`. Agent-facing tool text does not change.

## Data and privacy

MyChrome runs locally, and screenshots and text recognition run on the Mac using Apple Vision. Page content returned through MCP goes to your AI client and is handled under that client’s settings. Website routine recording of local action metadata is on by default and can be turned off. Typed and selected values are not saved as replay defaults. Local records and routine metadata may reveal which sites you use; keep runtime records private.

Saved sequences replay with fresh values on a tab you select, without model calls between steps. They stop when the page or target no longer matches. Routine completion is not proof of a business outcome.

## Learn more

- [Source installation and permissions](https://shuaige121.github.io/mychrome-mcp/getting-started.html)
- [MyChrome FAQ](https://shuaige121.github.io/mychrome-mcp/faq.html)
- [AI agent guide](docs/ai-guide.md)
- [Conversation center](docs/conversation-center.md) and [website routines](docs/routines.md) (both in Chinese)
- [Release notes](docs/release/CHANGELOG.md) · [Contributing](CONTRIBUTING.md) · [Support](SUPPORT.md) · [Security](SECURITY.md)

[MIT License](LICENSE) · Copyright Leonard Chow. MyChrome is an independent project, not affiliated with or endorsed by Google. Chrome is a trademark of Google LLC.
