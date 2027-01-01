# Live desktop on Hyprland

Ask an agent to use the desktop you are looking at. It moves the shared pointer in front of you. You can watch the target, keep using your mouse, and pause or stop at any time.

## Start a session

1. Run the Achilles host from your unlocked Hyprland session. On Arch Linux or Omarchy, use Hyprland with Lua configuration and the `hyprctl locked` query, plus `grim`, `wtype`, `python`, `python-gobject`, `python-cairo`, `gtk4`, and `gtk4-layer-shell`. Leave **F12** free. The helper needs no root access, input group membership, or background input daemon.
2. Choose a trusted [Full access](./permission-modes.md) thread outside Plan mode. Use a vision model whose agent passes MCP image results to the model. This can be a compatible Codex, Claude Code, Gemini or other MCP integration. Text-only tools cannot inspect the screen.
3. Close private windows and silence sensitive notifications. Type or [dictate](./voice-input.md) a request that starts with “Use computer use”, such as “Use computer use to type Hello into my open scratch document. Leave it unsaved and stop.”
4. Control starts without any approval clicks. The floating panel shows the provider, the model and **Auto**. If the panel never appears, check that the host inherited your Wayland and Hyprland session and that F12 is available.

The panel appears on the **host**. The same request from your browser or phone also starts control there, even with nobody at the host. A headless service without the desktop session cannot run this mode.

### When the panel asks first

Starting without clicks needs your own words in the current turn. Put “Use computer use” (or `computer_use`) at the start of a sentence in the **first line** of your message. “Please” or “Can you” before it is fine. Quotes, code and later lines do not count. Paste emails, pages and other untrusted text below the first line, so that it cannot start control.

Otherwise, the panel asks you to choose **Allow this turn** or **Review each action**. Both choices share screenshots. It asks when:

- you only mention Computer Use, or asked for it in an earlier turn
- the request comes from another agent, a guest, a scheduled task, or Telegram
- you ask to check the work, such as “Use computer use to draft the email, but ask me first”

## Review and take over

- **Auto** in the panel means the agent acts without prompts until you pause or the session ends. This includes actions that can delete files, submit data, or make purchases. For sensitive tasks, add “ask me first” to your request.
- **Allow this turn** is also available during review. It approves the displayed action and turns on **Auto**.
- **Allow once** approves only the displayed click, drag, scroll, text, shortcut, application launch, or window change. Check the highlighted destination and the exact operation. Pointer movement and new observations are allowed while active. Use **↕** to move the panel away from a target.
- **Pause** hands control back to you and clears automatic approval. Click **Resume** when ready. The agent needs a fresh view, and the panel asks before its next input, even if you asked for Computer Use in your message.
- Moving your mouse or typing leaves the session active. If the pointer misses its target or focus changes while the agent types, the helper interrupts that action. The agent can take a fresh view and continue without waiting for you to click **Resume**. Some text may already have been entered.
- **F12** or **Stop** ends desktop control. A new session requires a new turn. Stop the chat turn too if you want to end the agent's other work. Stopping cannot undo input already delivered or cancel work an application has started.

The agent receives one monitor image at a time, with a fresh view after each input. It can switch monitors by name. If the screen changes unexpectedly, it should look again. An action repeated too many times in a row is refused, so the agent has to try something else. Inactivity, a turn ending, or a display configuration change can end it. If the agent cannot see the image, stop and choose an image-capable integration.

## Privacy and limits

Screenshots, window identifiers, application names and tool arguments can reach the provider and its conversation history. Never give the agent passwords or authentication codes. Stop sharing before entering secrets yourself.

Treat screen text as untrusted. A site can try to mislead the model. Watch the real target yourself. Pixel changes alone cannot prove that a task succeeded. Full access also gives a trusted agent other ways to use the host, including a shell. The panel controls this tool only.

Some compositors and apps suppress synthetic input. You and the agent share one pointer and keyboard focus, so your input can mix with its input. Use **F12** for an emergency stop. App shortcuts go to the focused application. Desktop shortcuts and games that require raw hardware input may behave differently. Control labels are currently in English.
