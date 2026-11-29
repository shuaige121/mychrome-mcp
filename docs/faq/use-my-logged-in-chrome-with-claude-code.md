# Let Claude Code use your logged-in Chrome

MyChrome lets Claude Code help on the Google Chrome page you're already using on your Apple Silicon Mac. Bring it into the task when needed, take over a step yourself, and click Continue in MyChrome afterward. Your pages, website sessions and task conversation stay part of the same workflow.

1. Follow the [getting-started guide](../getting-started.md) to install MyChrome and grant the requested permissions.
2. Run `bash scripts/setup.sh --instructions` inside the checkout.
3. Run the generated Claude Code registration command, which uses your absolute Node and source paths. Review any existing registration before replacing it.
4. After Claude Code loads the connection, return to your task conversation. If a restart is needed, resume that conversation afterward. Ask it to list your Chrome tabs using MyChrome.
5. Give the title or URL of your existing page and the outcome you want. Have it read the actual page, carry out the authorized task and check the result. [Continue with your open page](../getting-started.md#5-continue-with-your-open-page).

Claude Code supports MyChrome's browser tools and page handoff. In 0.15.0, a Claude Code session running in your terminal also appears in MyChrome's conversation view as a read-only live view: your prompts and Claude's replies, from the moment it connects, without thinking, tool calls or tool results. You reply in the terminal. It is on by default; set `CHROME_BRIDGE_CLAUDE_FEED=0` in the MCP server's environment and reconnect the MCP client to turn it off.

You can also start a separate Claude Code conversation in MyChrome: click **New conversation** (top left of the MyChrome window, or ⌘N), select Claude Code, then choose an available model, supported reasoning effort and a working directory. The local Claude Code CLI must already be installed and logged in; model choices come from that CLI. The first task is optional. Conversations created this way support live text and direct replies in MyChrome, without importing an existing Claude Code conversation. [Conversation center](../conversation-center.md) (in Chinese).

For a password or verification code, handle the step yourself, then click Continue in MyChrome or accept the continue dialog if Claude Code shows one. A reply in the chat alone does not count. Claude rereads the page and resumes the same task. Press Esc twice quickly whenever you need to cancel active input.

Use MyChrome's **Operation settings** to choose input mode and pace. Optional experimental habit sampling can adapt later typing and mouse movement to your rhythm. [Input settings](../getting-started.md#your-input-pace).
