# Live desktop on Hyprland

Ask an agent to use the desktop you are looking at. It moves the shared pointer in front of you. You can watch the target, review each proposed input, and take over at any time.

## Start a session

1. Run the Achilles host from your unlocked Hyprland session. On Arch Linux or Omarchy, use Hyprland with Lua configuration and the `hyprctl locked` query, plus `grim`, `wtype`, `python`, `python-gobject`, `python-cairo`, `gtk4`, and `gtk4-layer-shell`. Leave **F12** free. The helper needs no root access, input group membership, or background input daemon.
2. Choose a trusted [Full access](./permission-modes.md) thread outside Plan mode. Use a vision model whose agent passes MCP image results to the model. This can be a compatible Codex, Claude Code, Gemini or other MCP integration. Text-only tools cannot inspect the screen.
3. Close private windows and silence sensitive notifications. Type or [dictate](./voice-input.md) a request such as “Use `computer_use` on my live desktop to type Hello into my open scratch document. Leave it unsaved and stop.”
4. Check the provider and model in the floating panel. Click **Start** to allow screenshots for this turn. If the panel never appears, check that the host inherited your Wayland and Hyprland session and that F12 is available.

The panel appears on the **host**. A request from a browser or phone still needs someone at the host to approve it. A headless service without the desktop session cannot run this mode.

## Review and take over

- **Allow once** approves the displayed click, drag, scroll, text, shortcut, application launch, or window change. Check the highlighted destination and the exact operation, especially before deleting, paying, submitting data, or granting privileges. Pointer movement and new observations are allowed while active. Use **↕** to move the panel away from a target.
- **Pause** hands control back to you. The helper also watches for manual input. Click **Resume** when ready. The agent needs a fresh view before acting again. During a review, the agent is already waiting for your decision.
- **F12** or **Stop** ends desktop control. A new session requires a new turn and local approval. Stop the chat turn too if you want to end the agent's other work. Stopping cannot undo input already delivered or cancel work an application has started.

The agent receives one monitor image at a time, with a fresh view after each input. It can switch monitors by name. If the screen changes unexpectedly, it should look again. Repeated actions pause the session. Inactivity, a turn ending, or a display configuration change can end it. If the agent cannot see the image, stop and choose an image-capable integration.

## Privacy and limits

Screenshots, window identifiers, application names and tool arguments can reach the provider and its conversation history. Never give the agent passwords or authentication codes. Stop sharing before entering secrets yourself.

Treat screen text as untrusted. A site can try to mislead the model. Review the real target yourself. Pixel changes alone cannot prove that a task succeeded. Full access also gives a trusted agent other ways to use the host, including a shell. The panel controls this tool only.

Some compositors and apps suppress synthetic input. Input notifications can overlap with the helper's own input, particularly during typing. Use **F12** for an emergency stop. App shortcuts go to the focused application. Desktop shortcuts and games that require raw hardware input may behave differently. Control labels are currently in English.
