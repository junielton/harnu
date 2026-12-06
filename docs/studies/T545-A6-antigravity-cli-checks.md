# T545 A6: Antigravity CLI pre-checks

**Date:** 2026-12-06. **Antigravity CLI:** `agy` 1.5.25 (macOS, arm64, signed in with a Google account). **Spec:** [T545 agent adapter layer](../specs/T545-agent-adapter-layer.md), §4 and §8, unit A6.
**Result: Antigravity CLI is hook-shaped and fits the existing hook bridge.** Its `PreToolUse` hook can grant a
prompt as well as deny one, which is the property Gemini CLI lacked. It differs from Copilot in one way that matters:
Harnu cannot mint its session id, so it takes the returned-id path of §5.5. An environment variable set at spawn makes
that binding exact.

## The question

Gemini CLI left the plan because its hooks can deny a tool call but cannot grant one (§4). Its consumer tiers moved
to Antigravity CLI on 2026-06-18, and the RFC listed Antigravity as "not evaluated". This unit answers, on an installed
and signed-in CLI:

1. Which shape is it, hook-shaped or server-shaped (§4, takeaway 1)?
2. Can a hook answer an approval both ways, before the call runs?
3. Can Harnu bind its row id to the native id without guessing from directory and time (§6.3)?
4. Does Codex's hook-trust problem (§6.1) apply?
5. How do Harnu's MCP server and the features doc reach a session that has no per-launch flags for them?

## How it was run

- **An isolated scratch folder** outside any repository, with a workspace `.agents/hooks.json` registering one shell
  script for `SessionStart`, `PreToolUse` and `Stop`. The script logs its stdin and two probe environment variables,
  posts the event name to a local HTTP listener with `curl`, and answers: `injectSteps` for `SessionStart`, a
  `decision` for `PreToolUse` (`auto_approve` unless told otherwise).
- **A stub stdio MCP server** (one tool returning a fixed token) for the MCP checks.
- **Print mode** (`agy -p --output-format json`) for most checks, and **one interactive TUI run** in a Harnu terminal
  pane, driven with `send_terminal`.
- **A real model** (Gemini 4 Hydrogen, high effort). Every turn was a one-line prompt.
- The user's global Antigravity config (`~/.gemini/config/`) was not touched. The one entry the TUI's trust prompt
  added to `~/.gemini/antigravity-cli/settings.json` was removed afterwards.

## Results

| #   | Check                                                | Result                                                                                                                                                                                                                                                                                                                       |
| --- | ---------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | Hook processes inherit `agy`'s environment           | **Pass.** A variable set when launching `agy` reached `SessionStart`, `PreToolUse` and `Stop`, in print mode and in the TUI.                                                                                                                                                                                                 |
| 2   | The first hook carries the native id                 | **Pass.** `SessionStart` stdin has `conversationId`, `transcriptPath`, `cwd`, `workspacePaths`, `modelName`, `artifactDirectoryPath` and `lastUserInput`.                                                                                                                                                                    |
| 3   | `curl` from a command hook to `127.0.0.1`            | **Pass.**                                                                                                                                                                                                                                                                                                                    |
| 4   | A changed port in the hook command needs no re-trust | **Pass.** Changing the port embedded in the command between runs kept the hook firing, with no prompt. No per-command hash, unlike Codex.                                                                                                                                                                                    |
| 5   | `auto_approve` grants a call the policy refuses      | **Pass.** With `agentMode: accept-edits` and `toolPermission: request-review`, an `rm` outside the workspace was auto-denied with no hook (`denied_actions: [{ action: "command" }]`, "headless mode cannot prompt"), and ran with the hook answering `auto_approve`. In the TUI the same call ran with no prompt on screen. |
| 6   | `deny` blocks before execution                       | **Pass.** The model reported "tool call denied by pre-tool hook" and the target file was untouched.                                                                                                                                                                                                                          |
| 7   | `auto_approve` against an explicit `ask` rule        | **Differs from the docs.** With `permissions.ask: ["command(rm*)"]`, `auto_approve` still ran the call in print mode. The hooks page says `auto_approve` honours explicit user rules.                                                                                                                                        |
| 8   | `injectSteps` from `SessionStart`                    | **Pass.** The model used the injected text. `transcript.jsonl` records it as a `SYSTEM_MESSAGE` step labelled "injected by a SessionStart hook", after the first user turn.                                                                                                                                                  |
| 9   | `--settings` carries hooks or MCP servers            | **No.** The flag is strictly validated: `unknown setting "hooks"`, `unknown setting "mcpServers"`. It does carry `agentMode`, `toolPermission` and `permissions`.                                                                                                                                                            |
| 10  | Workspace `.agents/mcp_config.json`                  | **Pass.** The stub server registered there was called, in a folder the CLI did not trust.                                                                                                                                                                                                                                    |
| 11  | Folder trust                                         | Print mode loaded workspace hooks in an untrusted folder. The TUI asks "Do you trust the contents of this project?" before the first prompt and stores the answer in `trustedWorkspaces`.                                                                                                                                    |
| 12  | When `SessionStart` fires                            | **On the first prompt**, not when the TUI opens. A freshly opened, idle session has sent no hook.                                                                                                                                                                                                                            |

Also observed:

- **`agy -p` defaults to `agentMode: auto`.** That mode ran an out-of-workspace `rm` with no prompt. `default` is not
  a valid mode in 1.5.25: `--mode` and `agentMode` accept only `accept-edits`, `auto` and `plan`.
- **The hook process runs in `<workspace>/.agents/`**, not the workspace root.
- **`transcript.jsonl`** records the model id and per-step input, output and cache-read tokens.
- **On exit the TUI prints** `agy --conversation=<id>` to resume.

From the vendor docs and changelog, not probed here:

- **Hooks are `command` only**, with a 30 s default timeout.
- **Since 1.5.25, user and workspace `PreToolUse` hooks fail open on error.**
- **There is no exact tool allowlist flag.**
- **Remote Control** relays approvals through Google's cloud with no local API.
- **`agy acp`** is a native ACP server.

## What it means for the design

- **Shape.** Antigravity is hook-shaped: a full-screen TUI in a PTY and synchronous hooks that answer approvals. It
  rides the existing hook bridge, like Copilot. It needs no server client and no ACP.
- **Identity (§5.5).** This is the first planned adapter on the returned-id path. Harnu sets its row id in an
  environment variable at spawn, and the `SessionStart` hook posts it with `conversationId`, so `identity.bound` is
  exact even with several sessions in one directory.
  - The binding arrives on the first prompt, not at spawn, so the identity deadline (§5.7) starts at the first prompt
    for this provider.
- **Delivering hooks and MCP.** There is no per-launch flag for either. Two options:
  - **Global files, gated by the env var (preferred).** Write `~/.gemini/config/hooks.json` and `mcp_config.json`
    once, with hooks that exit at once when Harnu's variable is absent. This touches no repository. Whether the global
    file is also subject to the TUI's folder trust is unverified.
  - **Workspace files.** Write `.agents/hooks.json` and `.agents/mcp_config.json` in the folder. Both work, but this
    writes into the user's repository.

  `--settings` stays useful for the permission preset and mode.

- **The features doc** goes in through `SessionStart` `injectSteps` and lands as a system message.
- **The guard and Sentinel.** `deny` blocks before execution, but the vendor fails open on a hook error, and
  `auto_approve` overrode an explicit `ask` rule (check 7). Harnu's answer is final in both directions. The manifest
  must not claim that Antigravity's own rules back Harnu up.
- **Scheduler (§5.9).** There is no exact allowlist, so `observe` workers are refused on Antigravity. `plan` mode is
  not a substitute until it is shown to be read-only.
- **Drift (§5.11).** Antigravity is closed source and released nearly every day in late 2026; the hook output changed
  within 1.5.x. It needs its own `providers/antigravity/contract/` from day one.

## Recommendation

Antigravity CLI is a viable adapter after Copilot (D1), on the same hook bridge. Being the first adapter to exercise
the returned-id path, it also de-risks Codex. Whether and when it ships stays a demand decision (T544), like every
provider after the first.
