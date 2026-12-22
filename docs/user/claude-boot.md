# Claude Boot

"Claude Boot" is Harnu's name for the launch options that control how a `claude` process actually gets started — which model, how much effort, which permission mode, which flags. The same form is reused at three levels that layer on top of each other, most specific wins:

- **Global** (Settings → Startup) — your defaults for every session.
- **Folder** (right-click a folder → **Folder settings ▸ Startup options…**) — overrides for everything launched in that folder.
- **Session** (the New Session dialog's **Advanced** section) — a one-shot override for just the session you're about to start; it's never saved anywhere, it only applies to that launch.

## What you can configure

The form covers: model (Opus, Sonnet, Haiku, Fable) and effort/reasoning level; permission mode; integrations like Chrome and IDE hooks; context options (a system-prompt append, a pre-prompt, extra directories); allowed/disallowed tools; MCP config; session identity (agent name, resuming from a PR); and a handful of advanced flags (verbose output, a "bare" launch, safe mode). There's also a free-text field for any raw CLI flag not otherwise exposed, with a live warning if something you type there would actually get stripped before launch. A separate danger-zone toggle exists for `--dangerously-skip-permissions` — off by default, and worth leaving off unless you specifically know why you need it.

Each field is tri-state (inherit the level above / explicit on / explicit off) so a folder-level override only needs to specify what's actually different from your global defaults, not repeat the whole form.

Per-folder launch settings are also where you configure the model-routing table used when dispatching [roadmap board](roadmap-board.md#model-routing) cards.

## Launch options for another client

When a second client is on (today the GitHub Copilot CLI or Antigravity CLI, turned on in [Settings → Clients](settings.md#clients)), **Settings → Startup** and a folder's **Startup options…** start with an **Options for** row: one chip per client, Claude Code first. Pick **Copilot CLI** and the form below becomes **Copilot CLI options**, Copilot's own launch options at that level. Each client's options are saved separately, so Copilot's never change what Claude Code starts with, and the reverse. In a folder's dialog this row is separate from the **Default client** row above it: one chooses which client `Cmd/Ctrl+N` starts there, the other whose options you are editing.

Copilot's form has:

- **Model** (free text, empty means Copilot's own default), **Effort** and **Posture** (Ask, Plan or Bypass).
- **Extra directories** (`--add-dir`, one per line, added to the ones inherited from the level above), **Agent** (`--agent`) and **Skip custom instructions** (`--no-custom-instructions`).
- **Allowed tools** and **Denied tools** (`--allow-tool` and `--deny-tool` rules, one per line, like `shell(npm:*)`) and **No built-in MCP servers** (`--disable-builtin-mcps`).
- **Experimental features** (on, off or inherit), **Log level** and **Extra arguments**.

Only what Copilot supports is shown: no Chrome, IDE, endpoint or permission-mode row. If an installed Copilot stops offering a posture you saved, the session starts with Copilot's default posture rather than a different one. Flags Harnu manages itself (`--resume`, `--session-id`, `--prompt`, `--plugin-dir` and a few more) are dropped from **Extra arguments**. Copilot checks model names and effort levels itself.

Antigravity's form has:

- **Model** (free text, empty means Antigravity's own default), **Effort** (`--effort`: none, low, medium, high, xhigh or max) and **Posture**: Ask, Accept edits, Auto, Plan or Bypass. **Ask** reviews each tool call; it is passed with `--settings` for that session only, so your `settings.json` is not changed.
- **Extra directories** (`--add-dir`, one per line), **Agent** (`--agent`), **Sandbox** (`--sandbox`) and **Extra arguments**.

It has no tool allow or deny list. Flags Harnu manages itself (`--conversation`, `--prompt-interactive`, `--settings`, `--print` and a few more, in their one-dash form too) are dropped from **Extra arguments**.

Antigravity takes nothing after a stray word, and a flag that needs a value and is left last would take
your first prompt as that value. Harnu does not start the session in those cases: it shows a message
naming the argument. Write values as `--flag=value`, and remove `--`, `-` and words no flag takes.

With only Claude Code on, these screens look exactly as before.

## Custom endpoints

If you want a session to talk to a different Claude-compatible endpoint instead of Anthropic's API directly (a local model, a proxy, an alternate provider), register it under **Settings → Endpoints**: a name, the model it serves, a base URL, and an auth token. Once registered, you can pick it from the provider selector in any Claude Boot form — picking a non-default provider switches the model field to free text, since the routing table doesn't know that provider's model names.

**Auth tokens for custom endpoints are stored in plaintext** in a `claude-boot.json` file inside Harnu's app data directory — they are not encrypted at rest. Treat that file as sensitive, and be aware the Endpoints screen itself doesn't currently warn you about this in the UI; this is the one place documenting it clearly.

There's no "test connection" button yet — adding an endpoint doesn't verify it actually works until you launch a session against it.
