# T545 — Agent adapter layer: making Harnu agent-agnostic

**Status:** RFC — open for comment
**Date:** 2026-10-19, revised 2026-10-27 after the first review round, revised 2026-11-12 to add runtime cost rules, revised 2026-11-22 after the third review round (identity and lifecycle, settings parity, choosing a client, cross-client messaging), revised 2026-12-04 to re-verify every code citation against `origin/main` at `2c2f0ebd`, revised 2026-12-06 to correct the OpenCode 2 cells of §4 from the T543 spike (the interface itself is settled in [ADR-0028](../adr/0028-agent-adapter-seam.md)), and to evaluate Antigravity CLI (A6), revised 2026-12-09 with the Copilot CLI pre-checks (A4), which answer §10 items 5 and 11
**Author:** agent (T545), for the maintainer
**Scope of this document:** design only. No code changes. Merging the PR that carries it records the design; it does not commit to building it.
**Related work:** golden corpus (T542), OpenCode 2 spike (T543), demand probe and terminal-only tier (T544), the adapter layer itself (T545), and the performance plan it must respect: BUG-261, BUG-262, the services host (T696), the stall monitor (T697) and the performance contract (T698). See [§8 Plan](#8-plan) and [§5.12](#512-runtime-cost).

---

## 1. Summary

1. **What.** Harnu today drives exactly one agent, Claude Code, and the two are fused. This RFC proposes a small seam: Harnu owns a vocabulary of events and commands, and one adapter per agent CLI translates into it.
2. **Why.** Claude Code changes its own file and hook formats between releases, and other agent CLIs (Copilot, Codex, OpenCode) are in wide use. A seam makes both cheaper to handle: a format change breaks one adapter, not the app.
3. **How, in one line.** Draw the interface with two real _shapes_ in hand, never from Claude alone: Claude Code (PTY plus hooks plus transcript) and OpenCode 2 (one shared server that any client can drive). Ship Copilot CLI first, because it fits the machinery Harnu already has (PTY, hooks, a caller-chosen session id).
4. **What is committed.** Three cheap spikes (a test corpus, an OpenCode 2 prototype, a demand probe that doubles as a terminal-only tier) and five consolidation refactors that pay off for Claude alone (Track B in [§8](#breakdown)). Nothing that commits to a second provider. After them come two separate decisions, not one: whether the interface holds (the OpenCode 2 prototype) and when a second provider ships (the demand probe). See [The gate](#the-gate).
5. **What we ask of you.** Poke holes in the design, tell us which CLI you would run in Harnu and why, and send scrubbed session captures from your installed CLI version so we can test against more than one machine. See [§11](#11-how-to-contribute).

---

## 2. Problem

Harnu is a desktop session manager for Claude Code. It shows every session in a sidebar, tracks whether each is working, waiting for you or idle, parks and resumes them, routes approval prompts into one inbox, and exposes an MCP server so an agent can open worktrees, sessions and terminals. All of that knowledge currently comes from Claude Code's own files, hooks and command line.

The coupling is measured, not guessed:

| Fact                                                                                | Where                                                                                                                                                                                                                                                                                                                                                                                              | Number        |
| ----------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------- |
| The `~/.claude/projects` root is built independently, with no shared helper         | `DEFAULT_ROOT` in `fleet-model.ts` and in `claude-watcher.ts`, `scanFoldersStreamed` in `claude-reader.ts`, `PROJECTS_ROOT` in `session-ops.ts` and in `statusline-fallback.ts`, `scanRoots` in `usage-cost.ts`, `companion/host.ts`, `sweepOnBoot` in `orchestrator-guard.ts`, `your-move/ipc.ts`, `gc/gc-orphan-transcripts.ts`, `gc/gc-transcripts.ts`, `gc/gc-ipc.ts`, `gc/gc-orphan-shell.ts` | 13 files      |
| The "slug" rule (cwd with every non-alphanumeric turned into `-`) is re-implemented | `encodePathToSlug` in `renderer/src/lib/folder-slug.ts`, `slugOfCwd` in `companion/external-corroboration.ts`, `slugOfPath` in `gc/gc-transcripts.ts`, `pathToSlug` in `claude-reader.ts`                                                                                                                                                                                                          | 4 places      |
| Session records carry no provider field                                             | `SessionEntry` in `claude-reader.ts`, renderer `Session` in `stores/sessions.ts`                                                                                                                                                                                                                                                                                                                   | 0 fields      |
| The spawn kind is Claude-only                                                       | `'shell' \| 'claude-new' \| 'claude-resume' \| 'claude-fork'` as `PtyKind` in `pty.ts` and in `preload/index.ts`, `FleetKind` in `fleet-policy.ts`, an inline literal in `shouldArmAtSpawn` (`orchestrator-guard.ts`), `SpawnKind` in `renderer/src/components/spawn-spec.ts`, `HelperPtyKind` in `renderer/src/lib/pane-registry.ts`                                                              | 6 copies      |
| A bare-UUID check gates a session id                                                | `SESSION_UUID_RE` in `mcp/tool-handlers.ts` (the caller's own id, in `declaredCaller` and `actorOf`), `SESSION_UUID` in `mcp/scope.ts`, `REAL_SESSION_ID` in `missions/handoff.ts`, a second `SESSION_UUID_RE` in `pty.ts` (`createPty`), `companion/external-binding.ts`, `browser/restore-plan.ts`, `claude-tmp-images-core.ts`, `companion/review-selection-ipc.ts`                             | 8 definitions |
| Source files that mention Claude                                                    | `src/` (`.ts` and `.vue`)                                                                                                                                                                                                                                                                                                                                                                          | 267 of 1086   |

There is no place to put a second agent without touching a hundred files.

_The table was re-measured on 2026-12-04 against `origin/main` at `2c2f0ebd`, after the performance fixes it was waiting for (BUG-261, BUG-262, T697) had landed. It cites symbols, not line numbers, because the lines moved in every file between the first draft and this one. What changed since 2026-10-19: the slug rule gained a fourth copy (`pathToSlug`, added 2026-12-01), the projects root went from 10 files to 13, and the share of files that mention Claude fell from about a third (about 230 of 691) to about a quarter while the absolute count rose. Notes that the table does not carry:_

- _Two more places are Claude-shaped without being a copy of the union: `companion/identity-adapter.ts` compares a plain string to `'claude-fork'` and `'claude-resume'`, and `HelperPaneType` in `helpers-store.ts` names a pane type `'claude'`._
- _The MCP verbs that take **another** session's id do not check for a UUID: `orchestrator_arm` and `message_session` accept any id the fleet knows, and a mission `session` link accepts `[A-Za-z0-9._:-]`, colon included. The strict checks sit on the caller's own id and on the internal paths in the table ([§5.5](#55-identity))._
- _Encoding a path into a slug is many-to-one, not only the decoding: a real `-` and a path separator become the same character, so two different directories can share a slug._
- _The screen manifests in `src/main/detect/` are TypeScript literals (`CODEX` and `AIDER` in `manifest-registry.ts`); only the user overrides are JSON files, under `~/.claude/detectors/`, which is one more Claude path built on its own._
- _About 55 to 60 test files build session JSONL inline and 132 mention `.jsonl`. `tests/fixtures/` now holds 14 `.jsonl` files (`eval-bakeoff/`, `memory-bench/`), all hand-written. None is a captured transcript._

**Why this matters even if Harnu only ever supports Claude Code.** Claude Code is not a stable API. Hook event names, transcript line shapes and CLI flags have moved between releases, and Harnu reads all three. Today a change shows up as a bug report. With a seam, it shows up as a failing adapter test against a captured corpus, in one directory. The seam, plus a golden corpus to test it, is worth having for Claude alone.

---

## 3. Goals and non-goals

### Goals

- Define a Harnu-owned vocabulary (events in, commands out) that everything above the line depends on: fleet model, Approval Inbox, missions, the roadmap board, memory, cleanup, hibernation, the MCP verbs and the UI.
- Move Claude Code behind that vocabulary with **byte-identical user-visible behaviour**, proven by a golden corpus captured before the refactor.
- Add Copilot CLI as the first non-Claude adapter, behind a flag, on the existing hook bridge.
- Prove the interface against a server-shaped provider (OpenCode 2) in a spike, so the vocabulary is not drawn from Claude's shape alone.
- Make every feature above the line behave honestly when a provider lacks a capability: hide it, or show "unknown". Never show a confident wrong answer.
- Publish a capability checklist so someone outside the project can propose an adapter for another CLI.
- Give every adapter the same settings, session-start and messaging surfaces through generic renderers driven by the manifest ([§5.13](#513-settings-parity), [§5.14](#514-ux-starting-a-session-with-a-chosen-client), [§5.15](#515-messaging-across-clients)).

### Non-goals

- **Porting Claude-only subsystems.** The companion mod (a plugin inside the `claude` process), the cross-session messaging socket, per-model usage history and plan cockpit, bundled skills and the mods audit stay Claude-only and are hidden for other providers.
- **An ACP chat pane.** Rendering the conversation ourselves is a different product surface. Decided: not now ([§10](#10-open-questions)). No provider in the plan needs it.
- **Renaming IPC channels before the second consumer.** The `claude:*` channels keep their names until a second consumer justifies the churn. The Copilot adapter is that consumer: the rename, or an alias layer, is decided in the ADR and lands with it, not before and not for Claude alone.
- **Replacing the slug.** It stays as the partition key; other adapters synthesize it from the working directory.
- **Gemini CLI.** Out of plan; see [Out of plan: Gemini CLI](#out-of-plan-gemini-cli).
- **Codex, OpenCode and Antigravity adapters.** Follow-up decisions after the gate, not part of this plan. Antigravity has been checked (A6) and fits the hook bridge; see [Antigravity CLI](#antigravity-cli-checked-2026-12-06).
- **The agent forum.** A message board between sessions is a follow-up that builds on `deliverMessage` ([§5.15](#515-messaging-across-clients)).

---

## 4. Landscape

Four CLIs, as a session manager sees them. Versions are the ones we checked; "checked on 2026-10-19" applies to every cell unless it says otherwise, and the Copilot and OpenCode cells were re-checked on 2026-10-27 after review. Where we could, we probed the installed binary and its session store on a real machine; the rest comes from vendor docs, changelogs and source (links in [§12](#12-references)). Cells marked "undocumented" describe formats we observed but the vendor does not promise; cells marked "unverified" are reported by a reviewer and not yet checked by us.

| Capability                          | Claude Code 2.1.303                      | Copilot CLI 1.0.98                                                                                                                                                                | Codex CLI 0.163                                                     | OpenCode (1.19 probed; 2.4.5 probed by the T543 spike)                                                                                                                                                                                                                                                                       |
| ----------------------------------- | ---------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Open source                         | no                                       | **no** (npm binary)                                                                                                                                                               | yes (Rust)                                                          | yes                                                                                                                                                                                                                                                                                                                          |
| Release cadence                     | weekly-ish                               | near-daily stable                                                                                                                                                                 | 1–2 stable per week, daily alphas                                   | several per week; v2 is about six weeks old                                                                                                                                                                                                                                                                                  |
| Sessions on disk                    | `~/.claude/projects/<slug>/<uuid>.jsonl` | `~/.copilot/session-state/<id>/events.jsonl` plus `workspace.yaml`, undocumented but plain JSON                                                                                   | `~/.codex/sessions/Y/M/D/rollout-*.jsonl` plus SQLite, undocumented | v1: SQLite `opencode.db`, readable via `opencode export`; v2: SQLite `opencode.db` under the data directory, shared by every server that uses it                                                                                                                                                                             |
| Caller-minted session id            | `--session-id`                           | `--session-id=<uuid>` (changelog: "starts new sessions with a specific UUID")                                                                                                     | **no**                                                              | v2: **yes**, `POST /api/session { id }` with an id starting `ses` (T543)                                                                                                                                                                                                                                                     |
| Resume / fork                       | `--resume` / `--fork-session`            | `--resume` / TUI only                                                                                                                                                             | `resume` / `fork`                                                   | `-s` / `--fork` (v1)                                                                                                                                                                                                                                                                                                         |
| Inject system-prompt text           | `--append-system-prompt`                 | env var pointing at an instructions directory                                                                                                                                     | `-c developer_instructions=…`                                       | `instructions` config, `OPENCODE_CONFIG_CONTENT` (v1)                                                                                                                                                                                                                                                                        |
| Hooks can answer permission prompts | yes (`http`, synchronous)                | yes: `preToolUse` can allow, deny or modify; `permissionRequest` can allow or deny. `command` and `http` handlers; `http` rules in [§9](#9-risks)                                 | yes (`command` and `mcp_tool`), **hash-pinned trust**               | v1: **no**, the `permission.ask` plugin hook has no call sites in v1.19.4, so it never fires; v2: replaced by `ctx.permission.hook("evaluate")`, not yet tested                                                                                                                                                              |
| Per-launch MCP server               | `--mcp-config`                           | `--additional-mcp-config` (inline JSON or `@file`)                                                                                                                                | `-c mcp_servers.<name>.url=…`                                       | three ways (v1)                                                                                                                                                                                                                                                                                                              |
| Read-only / tool limits             | `--tools`                                | `--available-tools` / `--excluded-tools`                                                                                                                                          | `--sandbox read-only`                                               | `permission` config (v1); v2 uses one ordered `permissions` array                                                                                                                                                                                                                                                            |
| Headless JSON                       | `-p --output-format json`                | `-p --output-format json`                                                                                                                                                         | `exec --json`                                                       | `run --format json` (v1)                                                                                                                                                                                                                                                                                                     |
| **Control protocol**                | none (private socket)                    | a `--server` / `--headless` session for the SDK, and `--acp`. The exact server-mode spelling is not in the reference table (a reviewer reports `--headless --port N`, unverified) | **`app-server` JSON-RPC; `codex --remote` attaches the TUI to it**  | **`opencode serve` (HTTP, SSE)**. v2 (T543): HTTP and SSE under `/api/*` with HTTP Basic auth, a per-user background service plus `opencode serve` for a separate server, any client answers `permission.asked`, the TUI drops its prompt on `permission.replied`; `attach` is gone, a client connects with `--server <url>` |
| Native ACP                          | adapter only                             | yes                                                                                                                                                                               | adapter only                                                        | yes                                                                                                                                                                                                                                                                                                                          |

ACP is the [Agent Client Protocol](https://agentclientprotocol.com/protocol/v1/overview): JSON-RPC over stdio between an editor (the client) and an agent. Under ACP the client renders the conversation; the agent runs headless.

### Three takeaways

1. **There are two shapes, not one.** Claude Code and Copilot CLI are _hook-shaped_: a real TUI in a PTY, hooks that can answer permission prompts, a session id the caller chooses, a session file on disk. Codex and OpenCode are _server-shaped_: the agent lives behind a server, and the TUI is one client of it. An interface drawn from one shape will not fit the other.
2. **Copilot fits the machinery Harnu already has.** Hooks that answer permission prompts, a caller-chosen `--session-id`, per-launch MCP (`--additional-mcp-config`) and a tool allowlist (`--available-tools`), none of it behind an experimental flag. Its seam is PTY plus hooks plus `events.jsonl`, the shape [Superset](https://docs.superset.sh/add-agent-support) and Emdash already ship, and it reuses Harnu's hook bridge. ACP is not needed. The open check is whether an `http` hook to `127.0.0.1` works for the two permission events ([§9](#9-risks)).
3. **OpenCode 2 is the honest second shape.** One shared server per user, and any client, not only the TUI, can answer a permission request. That is exactly the property a server-shaped adapter needs and the one the earlier Codex plan still had to prove. v2 is young and some endpoints live under `/experimental/`, so it is a spike now and an adapter later. (OpenCode 1 was a weaker candidate than this RFC first said: its `permission.ask` plugin hook never fires.)

### Out of plan: Gemini CLI

Gemini CLI was in the first draft. It leaves the plan, for three reasons:

- **The consumer CLI is gone.** On 2026-06-18 Gemini CLI stopped serving Google AI Pro and Ultra and free individual users, who moved to Antigravity CLI ([Google's announcement](https://developers.googleblog.com/an-important-update-transitioning-gemini-cli-to-antigravity-cli/)). It stays only for Gemini Code Assist Standard and Enterprise licences and paid API keys. This also answers the first draft's open question about a "sunset": the claim was right.
- **Usage fell with it, then partly recovered.** npm downloads of `@google/gemini-cli` averaged about 720k a week in May 2026 (3.19M in the month; the reviewer measured 831k for one May week), were 289k for the week of 2026-10-20, and 530k for the week of 2026-11-29 to 2026-12-05. It is still published (0.72 stable, nightlies) for paid keys and enterprise licences, so the drop is not a sunset; the reason it stays out is the next one.
- **It would need a chat pane just for Gemini.** Its hooks are not observe-only, as the first draft said: a `BeforeTool` hook can deny a tool call (`decision: "deny"`, or exit code 2). But it cannot grant one, so an Approval Inbox that answers "allow" would need ACP and a Harnu-rendered conversation, which we decided not to build ([§10](#10-open-questions)).

### Antigravity CLI (checked 2026-12-06)

Antigravity CLI (`agy`, closed source, written in Go, released nearly daily) took over Gemini CLI's consumer tiers. It does not share Gemini CLI's hook model: its `PreToolUse` hook **can grant** (`decision: "auto_approve"`) as well as deny, so the reason Gemini CLI left the plan does not apply. Unit A6 probed `agy` 1.5.25 on a signed-in machine; the write-up is [`docs/studies/T545-A6-antigravity-cli-checks.md`](../studies/T545-A6-antigravity-cli-checks.md).

| Capability                          | Antigravity CLI 1.5.25                                                                                                                                                                  |
| ----------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Open source                         | **no** (installer script, `agy update`; no npm package)                                                                                                                                 |
| Sessions on disk                    | global under `~/.gemini/antigravity-cli/`; per conversation `brain/<id>/.system_generated/logs/transcript.jsonl` (handed to hooks as `transcriptPath`), plus SQLite                     |
| Caller-minted session id            | **no**: `conversationId` is returned (first hook, `--output-format json`, status line)                                                                                                  |
| Resume / fork                       | `--conversation <id>` (`-r`, `--resume`), `-c`; fork only in the TUI (`/fork`) or over ACP                                                                                              |
| Inject system-prompt text           | no flag; `injectSteps` returned by a `SessionStart` hook lands as a system message (probed)                                                                                             |
| Hooks can answer permission prompts | **yes** (probed): `PreToolUse` returns `auto_approve`, `deny`, `ask`, `allow` and more; `command` handlers only, synchronous, 30 s default; user and workspace hooks fail open on error |
| Hook trust                          | no per-command hash: a changed port in the command kept firing (probed); the TUI asks for folder trust once                                                                             |
| Per-launch MCP server               | **no**: `--settings` rejects `mcpServers` and `hooks` (probed); `~/.gemini/config/` or workspace `.agents/` files only                                                                  |
| Read-only / tool limits             | `--mode accept-edits\|auto\|plan`, `--sandbox`, `permissions` rules; **no exact allowlist**                                                                                             |
| Headless JSON                       | `-p --output-format json\|stream-json`, with `conversation_id` and `usage`                                                                                                              |
| Control protocol                    | none local; Remote Control relays through Google's cloud with no local API                                                                                                              |
| Native ACP                          | yes (`agy acp`)                                                                                                                                                                         |

It is **hook-shaped**, with one difference from Claude and Copilot: Harnu cannot mint its id. The returned-id path of [§5.5](#55-identity) covers it, and an environment variable set at spawn makes the binding exact (hook processes inherit `agy`'s environment, probed). Google's desktop app and Remote Control overlap with what Harnu does; that is the same objection [§7(d)](#d-do-nothing-and-stay-claude-only) records for vendor apps.

---

## 5. Design: the seam

### 5.1 The line

```
 ABOVE THE LINE (provider-agnostic, speaks only Harnu's vocabulary)
 ┌─────────────────────────────────────────────────────────────────┐
 │  Fleet model · Approval Inbox · Missions · Board · Memory       │
 │  Cleanup · Hibernation · MCP verbs · Sidebar · Folder view      │
 └───────────────▲───────────────────────────────┬─────────────────┘
                 │ events in                     │ commands out
                 │ session.started               │ launch · resume · fork
                 │ identity.bound                │ stop · interrupt · park
                 │ state.changed                 │ wake · archive
                 │ approval.requested            │ answerApproval
                 │ approval.resolved             │ injectInstructions
                 │ turn.completed                │ registerMcpServer
                 │ provider.error                │ runHeadless · listSessions
                 │ session.ended                 │ restrictTools
                 │                               │ deliverMessage
 ┌───────────────┴───────────────────────────────▼─────────────────┐
 │  AgentAdapter interface  +  capability manifest per adapter     │
 └──────┬──────────────┬──────────────┬─────────────┬──────────────┘
        │              │              │             │
   ┌────┴───┐     ┌────┴────┐    ┌────┴─────┐  ┌────┴─────────┐
   │ Claude │     │ Copilot │    │OpenCode 2│  │ Codex        │
   │ Code   │     │ CLI     │    │ (spike)  │  │ (follow-up)  │
   └────────┘     └─────────┘    └──────────┘  └──────────────┘
   BELOW THE LINE: one adapter per provider
```

A format change in a vendor CLI should break that adapter's tests and nothing else.

### 5.2 Events in

Every adapter emits these, in Harnu's words, regardless of how it learns them:

| Event                | Payload                                                                       | Notes                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| -------------------- | ----------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `session.started`    | `{ provider, harnuSessionId, cwd, nativeId? }`                                | The row exists and the adapter has launched it. `nativeId` is present when Harnu minted it (Claude and Copilot) and absent until the protocol reports it (a server-shaped provider). It confirms identity only: for a minted id it is emitted at spawn, so it says nothing about whether hooks or protocol events are flowing ([§5.7](#57-the-liveness-rule)).                                                                                                         |
| `identity.bound`     | `{ harnuSessionId, nativeId }`                                                | The native id is now known. For a minted id it follows `session.started` at once. For a server-shaped provider it arrives with the handshake. It generalizes today's synthetic-to-real migration ([§5.5](#55-identity)).                                                                                                                                                                                                                                               |
| `state.changed`      | `working \| needs-input \| idle \| completed \| failed \| stopped \| unknown` | `unknown` is new. See below.                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `approval.requested` | `{ id, tool, input, options }`                                                | Feeds the Approval Inbox. `options` carries what the provider can actually answer (allow once, allow always, deny).                                                                                                                                                                                                                                                                                                                                                    |
| `approval.resolved`  | `{ id, by }`                                                                  | The request is no longer pending, whoever settled it. `by` is `harnu` (answered in the Inbox), `provider-ui` (answered in the vendor's own TUI), `timeout`, `superseded` or `cancelled` (the session or turn ended). The Inbox removes the request on it. Today `ApprovalResolvedReason` in `approval-parse.ts` is `decided \| timeout \| superseded` and `approval-resolver.ts` sends it as `hook:approval:resolved`; `decided` splits in two and `cancelled` is new. |
| `turn.completed`     | `{ usage? }`                                                                  | Usage is optional; many providers report it, some do not.                                                                                                                                                                                                                                                                                                                                                                                                              |
| `provider.error`     | `{ kind }`                                                                    | The provider failed in a way the user should see: `rate_limit`, `overloaded`, `billing`, `auth` or `disconnected`. Today `classifyFailure` in `hook-state.ts` maps a `StopFailure` hook's `error_type` to `rate_limit`, `overloaded`, `billing_error` or `unknown`. `boot_timeout` and `prompt_undelivered` are Harnu's own failures and stay above the line.                                                                                                          |
| `session.ended`      | `{ reason, exitCode?, signal? }`                                              | Process gone or the provider said so. `reason` is `natural`, `park`, `archived`, `failed` or `completed`. `natural` and `park` exist today as `PtyExitReason` in `pty.ts`; `archived` comes from the session archive core (`mcp/archive-session-core.ts`).                                                                                                                                                                                                             |

**`unknown` is a first-class state.** Today a session with no hook yet has a task state of `null` (`FleetTaskState` in `fleet-policy.ts`), which the UI cannot tell apart from "nothing to report". A provider with no transcript truth must be able to say "I do not know", and the sidebar must render that honestly instead of guessing.

### 5.3 Commands out

Harnu calls these on an adapter. An adapter implements the ones it can and declares the rest absent:

| Command              | Meaning                                                                                                                                                                                          |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `launch`             | Start a new session in a directory with Harnu's options (model, effort, permission posture).                                                                                                     |
| `resume`             | Re-open a session by native id.                                                                                                                                                                  |
| `fork`               | Start a new session from an existing one.                                                                                                                                                        |
| `answerApproval`     | Reply to an `approval.requested`. Returns `allowed`, `denied`, `expired` (the deadline passed first) or `already-settled` (someone else answered; the Inbox clears through `approval.resolved`). |
| `injectInstructions` | Deliver Harnu's environment text (the doc that tells the agent what Harnu can do).                                                                                                               |
| `registerMcpServer`  | Make Harnu's MCP server available to this session.                                                                                                                                               |
| `runHeadless`        | One-shot, non-interactive run returning structured output (scheduled ticks, auto-naming).                                                                                                        |
| `listSessions`       | Enumerate past sessions for a directory.                                                                                                                                                         |
| `restrictTools`      | Limit the session to a read-only or allow-listed tool set.                                                                                                                                       |
| `interrupt`          | Cancel the current turn and keep the session.                                                                                                                                                    |
| `stop`               | End the session's process for good.                                                                                                                                                              |
| `park`               | Release a session's live resources and keep it resumable (hibernation).                                                                                                                          |
| `wake`               | Bring a parked session back. It is `resume` with the parked history.                                                                                                                             |
| `archive`            | Put a session away: release anything live and stop treating it as running. An adapter with nothing live to release implements it as a no-op.                                                     |
| `deliverMessage`     | Deliver a bounded envelope to a session ([§5.15](#515-messaging-across-clients)).                                                                                                                |

**Lifecycle and end reasons.** `stop`, `interrupt`, `park`, `wake` and `archive` are the lifecycle Harnu already runs on Claude sessions, named so every adapter answers them. Their ends are reported as `session.ended`: a process that exits on its own is `natural`, a park is `park`, an archive is `archived`, a crash or fatal provider error is `failed`, and a dispatched run that finished its task is `completed`. The existing evidence is `PtyExitReason` in `pty.ts`, the hibernation policy in `hibernation.ts` and the session archive core.

**Server lifetime.** A command that ends a session never ends a server other sessions use. `park`, `stop` and `archive` close only that session's PTY and client. Harnu stops a shared server only when no live session and no external client is attached to it, even if Harnu spawned it. The T543 spike tests this directly ([§8](#8-plan)).

### 5.4 The capability manifest

Each adapter ships a manifest. Everything above the line reads it; nothing above the line asks "is this Claude?".

| Flag                        | Values                        | What reads it                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| --------------------------- | ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `mintsSessionId`            | bool                          | Whether the caller can choose the native id at launch. Decides how a fresh session is bound to its row ([§6](#6-what-we-found-in-our-own-code), item 3).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `fork`                      | bool                          | Fork menu item.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `transcriptTruth`           | bool                          | Whether idle/working can be derived from durable records or only from live events.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `usage`                     | none / live / history         | Usage panels. Per-model history stays Claude-only.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `toolRestriction`           | none / allowlist / sandbox    | Read-only scheduled workers ([§5.9](#59-scheduler-workers)).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `instructionInjection`      | `append` / `replace` / `none` | How Harnu's environment doc is delivered. We propose treating `replace` as `none` by default, because it would drop the vendor's own prompt.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `hooksAnswerPermissions`    | bool                          | Whether an approval can be answered out of band.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `denyBeforeExecution`       | bool                          | Whether Harnu sees, and can deny, **every** tool call before it runs, including calls the provider has already authorized (an allow rule, an always-allow, a permissive mode). Being able to deny a permission prompt is not enough: a provider that forwards only the calls needing approval lets a pre-authorized `Edit` through. The orchestrator guard (`guard.mjs`) intercepts every `PreToolUse`, whatever the provider would have allowed, and Sentinel's auto-deny needs the same reach; when false, `orchestrator_arm` and Sentinel are hidden for that provider. The name is a working one: the flag is about interception, not denial, so the ADR may rename it (for example `interceptsEveryToolCall`). |
| `discoversExternalSessions` | bool                          | Whether sessions started outside Harnu show up in "Active elsewhere". Claude does today (any session under `~/.claude/projects`), and Copilot can (`~/.copilot/session-state`). A protocol-only adapter sees only the sessions on the server Harnu spawned, so a run in the user's own terminal never appears.                                                                                                                                                                                                                                                                                                                                                                                                      |
| `receivesMessages`          | bool                          | Whether another session's message can be delivered here through `deliverMessage` ([§5.15](#515-messaging-across-clients)). False unless the adapter has a delivery path and the recipient can read a message body through Harnu's MCP.                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |

The ADR that follows this RFC may add flags (resume, per-launch MCP registration, headless). The list is deliberately small: a flag earns its place when a feature above the line needs to branch on it.

### 5.5 Identity

A session has two names. The **Harnu row id** (`harnuSessionId`) is required on every event, minted and owned by Harnu when it creates the row, and never reused. The **native id** (`nativeId`) is the provider's own and is nullable until known. Claude and Copilot take the id Harnu mints, so for them both are known together (for Copilot, `--session-id` sets it and every hook payload carries it, A4). A server-shaped provider returns its id from the protocol, so its `nativeId` stays empty until `identity.bound { harnuSessionId, nativeId }`.

Antigravity CLI is the first planned adapter on the returned-id path. Its hook processes inherit `agy`'s environment, so Harnu sets the row id in an environment variable at spawn and the `SessionStart` hook posts it together with `conversationId`: the binding is exact, never directory-plus-time. `SessionStart` fires on the first prompt, not when the TUI opens, so for Antigravity the identity deadline ([§5.7](#57-the-liveness-rule)) counts from the first prompt (A6).

This is the shape the code already has. The row id is two-phase today: a `synthetic-<uuid>` is migrated to the real id once the transcript is seen (`pty-session-index.ts`, and the synthetic-to-real migration in `stores/sessions.ts`). `identity.bound` generalizes that migration instead of adding a second scheme. Once bound, a session is addressed as `provider:nativeId`, for example `claude:3f2a…` or `copilot:<uuid>`; that is the form the MCP verbs, mission links and the fleet index accept and return. A bare UUID still means `claude:`.

**Events before binding.** An event that names a native id the router has not bound yet (the first approval of a fresh server-shaped session can arrive before the handshake finishes) is held in a small bounded buffer and replayed in order on `identity.bound`. The buffer is per provider, capped in size and age, and holds plain serializable data ([§5.12](#512-runtime-cost)). On overflow or expiry the event is dropped and counted, and the row shows "no signal" ([§5.7](#57-the-liveness-rule)). Matching on directory plus time stays forbidden for dispatched sessions ([§6](#6-what-we-found-in-our-own-code) item 3).

The Claude **slug** stays as the partition key the renderer and IPC already use. Adapters with no per-directory folder on disk (Copilot keeps one folder per session, Codex shards by date) synthesize a slug from the working directory. Encoding a path into a slug is deterministic (`encodePathToSlug` in `folder-slug.ts`) but many-to-one: a real `-` and a path separator both become `-`, so two different directories can share a slug, and decoding is lossy for the same reason. The folder model is keyed by the real working directory, which stays the truth, so a synthesized slug is safe as a partition key in the renderer as long as the provider is part of the key.

**The main process is not there yet.** `mergeSlugSessions` derives a session's slug from where its transcript file sits (`slugOfPath(rootDir, fullPath)` in `fleet-model-core.ts`). A file outside `~/.claude/projects`, such as a Copilot `events.jsonl` or a date-sharded Codex rollout, resolves to the wrong slug or to `''`, so the incremental refresh would drop or misfile it. The fleet model needs a provider-aware key (provider plus the adapter's synthesized slug) before a second adapter lands.

**Where the key lands.** BUG-261 has landed an id-to-transcript index, so that resolving a session by id stops probing every project directory ([§5.12](#512-runtime-cost)). It is `createTranscriptLocator` in `your-move/locate.ts`: one listing of every slug builds an id-to-slug index, and found and missing ids are remembered. It is keyed by bare id, has one instance (in the Your move module) and is not part of the fleet model, which still has no id-to-transcript map. The seam promotes that locator to the fleet index and gives it the provider-aware key, so every lookup accepts `provider:nativeId`. A bare id reads as `claude:`. Doing it when the locator moves means each lookup is touched once, not twice.

The MCP verbs that take a session id (`orchestrator_arm`, `message_session`, mission `session` links, the `create_session` acknowledgement) must accept and round-trip the qualified form. The verbs that name **another** session already let it through: `orchestrator_arm` and `message_session` take any non-empty string and resolve it against the fleet (`resolveAgentTarget` in `mcp/target-scope.ts`, `sessionKnown`), and `checkLink` in `missions/verbs-plan.ts` accepts a colon in a `session` link. For those the work is resolution, not validation: the fleet must know the session under its qualified id. The strict checks are on the **caller's own** id and on internal paths. `SESSION_UUID_RE` in `mcp/tool-handlers.ts` rejects anything but a bare UUID in `declaredCaller` and in `actorOf` (which the mission verbs go through), `mcp/scope.ts` and `missions/handoff.ts` carry their own bare-UUID checks, `createPty` in `pty.ts` validates a resume id the same way, and four more definitions gate a session id elsewhere in the main process ([§2](#2-problem)). Existing mission files store bare ids. So **a bare UUID keeps meaning `claude:`**: each check widens to accept `provider:nativeId` as well, and no mission file is migrated. The MCP transport has no per-session identity by design ([ADR-0013](../adr/0013-orchestrator-arm-addressing.md)), so this is naming, not authentication.

### 5.6 The degradation rule

> Every feature above the line must behave honestly when a capability is missing.

If `fork` is false the menu item is absent. If `transcriptTruth` is false and no live event has arrived, the state is `unknown`. If `usage` is `none`, the usage panel does not appear for that session. A feature may degrade; it may not lie.

### 5.7 The liveness rule

The rule has two deadlines, because identity and the event channel fail separately:

- **Identity.** An adapter must emit `session.started` within N seconds of `launch`. For Claude and Copilot this is met at spawn, since Harnu mints the id, so it proves nothing about the hooks.
- **Event channel.** The adapter must deliver its first adapter event (the first hook call for a hook-shaped provider, the first protocol event for a server-shaped one) within M seconds of `launch`. When that deadline lapses, the row shows **"no signal"** instead of a silent `null`, even though `session.started` arrived.

The second deadline is what closes the gap in [§6](#6-what-we-found-in-our-own-code) item 2: a pane whose hooks never fire is caught by it, not by `session.started`. N and M are for the ADR to decide, tuned per adapter.

### 5.8 Per-provider seam

The seam is not one mechanism. It is the cheapest honest mechanism per provider, behind one interface.

| Provider        | Seam                                                                                                                                                                                       | What Harnu keeps                                                                                                                                                                                                   | Status                                          |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------- |
| Claude Code     | PTY + JSONL transcript + hooks + companion mod (as today)                                                                                                                                  | Everything                                                                                                                                                                                                         | Moves behind the adapter, behaviour unchanged   |
| Copilot CLI     | PTY running `copilot --session-id <uuid>`, hooks (`preToolUse`, `permissionRequest`) on the existing bridge, `events.jsonl` for listing                                                    | Terminal pane, inbox, missions, MCP verbs, the orchestrator guard and Sentinel (hooks deny before execution), external sessions. Not the companion mod or usage history                                            | First non-Claude adapter, behind a flag         |
| OpenCode 2      | PTY running the TUI as one client of a shared `opencode serve`; Harnu is a second client over HTTP/SSE                                                                                     | Terminal pane, inbox, missions, MCP verbs. Guard, Sentinel and external sessions depend on what the spike finds                                                                                                    | Spike now (T543), adapter later when v2 settles |
| Codex CLI       | PTY running `codex --remote`, plus `codex app-server` JSON-RPC                                                                                                                             | Same as OpenCode 2. Drops hooks entirely, so the guard and Sentinel need `app-server` to deny before execution, which is unverified                                                                                | Follow-up decision after the gate               |
| Antigravity CLI | PTY running `agy`, `command` hooks (`SessionStart`, `PreToolUse`, `Stop`) on the existing bridge from env-gated global hook files, `transcript.jsonl` for listing, identity by returned id | Terminal pane, inbox, missions, MCP verbs, the orchestrator guard and Sentinel (hooks deny before execution, but fail open on error), external sessions. Not `observe` workers, the companion mod or usage history | Checked (A6); candidate after Copilot           |
| Gemini CLI      | None                                                                                                                                                                                       |                                                                                                                                                                                                                    | Out of plan ([§4](#out-of-plan-gemini-cli))     |
| Any other CLI   | Terminal-only tier: a PTY, no adapter                                                                                                                                                      | A terminal pane with an "Unmanaged: no state, no approvals" badge and an `unknown` dot, never idle                                                                                                                 | Ships with T544                                 |

### 5.9 Scheduler workers

Scheduler workers are headless runs, so they go through `runHeadless`, and they need rules of their own.

**Today.** Each worker stores its own `model` and `effort` (`newWorker` in `scheduler-core.ts` defaults them to `haiku` and `low`, and `scheduler-store.ts` applies the same fallback when it reads the store). `tickArgv` builds `claude -p --model <m> --effort <e>`. An `observe` worker is restricted with `--tools Read,Grep,Glob,Skill` (`OBSERVE_TOOLS`, applied in `tickArgv`).

**After the seam.**

- **No behaviour change for existing workers.** The Scheduler calls the adapter's `runHeadless`; the Claude adapter builds exactly today's command line.
- **One headless entry point.** There is none today. Six callers each build their own `claude -p` argv and hand it to the shared spawn runner: the Scheduler (`scheduler-shell.ts`), the Your move judge (`your-move/judge.ts`), the `/usage` poll (`usage.ts`), the usage chat (`usage-history.ts`), the auto-namer (`haiku.ts`) and the cleanup advisor (`gc/opinion-shell.ts`, which reuses `tickArgv`). `runHeadless` becomes that entry point: the Claude adapter owns the argv, and the six callers move to it one at a time, each with unchanged output.
- **A `provider` field, no migration.** Workers gain `provider`. Every existing worker, and any worker stored without the field, reads as `claude`, so `schedulers.json` is not migrated. **Shipped in D6:** a Copilot worker runs `observe` only, with no Harnu skills, companion mod, hooks or system prompt, and a tick whose client is off or lost its exact allowlist is recorded `skipped`.
- **`model` is a per-provider string.** The provider's adapter validates it: `haiku` means nothing to Copilot. A worker whose model the adapter does not recognise is refused at create and update, never silently remapped.
- **`observe` needs an exact allowlist.** An `observe` worker is allowed only on a provider whose manifest declares `toolRestriction: allowlist` _and_ whose allowlist has been verified to be exact. Today that is Claude alone. Copilot's `--available-tools` is exact too ([A4](../studies/T545-A4-copilot-cli-checks.md)): with a stub MCP server registered, the tool list the model received held only the listed built-in and MCP tools, under `--yolo`, and an unknown name granted nothing. So Copilot can run `observe` workers, with `OBSERVE_TOOLS` mapped to `view,grep,glob,skill` and MCP tools named `<server>-<tool>`. A provider with only `sandbox` or `none` refuses `observe` workers. Antigravity CLI has no allowlist flag (only `permissions` rules and modes), so it refuses `observe` workers.
- **Terminal-only providers run no workers.** They have no `runHeadless`.
- **`act` workers on a non-Claude provider** are a separate, later decision ([§10](#10-open-questions)).

For scale, the maintainer's machine on 2026-10-27 had 43 workers: 33 `haiku`·`low`·`observe`, 7 `haiku`·`low`·`act`, 1 `haiku`·`high`·`act`, 1 `sonnet`·`medium`·`act` and 1 `opus`·`high`·`act`. All are Claude today, and all keep running unchanged.

### 5.10 The governing principle

> **The interface is drawn with two real shapes, Claude and OpenCode 2, never from Claude alone.**

An interface designed from Claude's shape would read "discover session files, watch them, derive state". Copilot fits that shape too, so shipping it alone would not test the interface. A server-shaped provider does not fit: it learns the session id from the server, gets approvals as events that any client may answer, and may never touch a transcript. Drawing the line with OpenCode 2 in view keeps the vocabulary event-shaped instead of file-shaped. It is also why the adapter layer is gated on the OpenCode 2 prototype ([§8](#8-plan)).

### 5.11 Provider drift

> **A provider adding, removing or renaming a flag, hook or config key must never break Harnu.** At worst a feature disappears for that provider, under the degradation rule ([§5.6](#56-the-degradation-rule)). Automated issues are the alert, not the protection.

Three layers carry this, from the running app out to the repository.

**1. Runtime, in the app.**

- **Probed manifest.** The capability manifest ([§5.4](#54-the-capability-manifest)) is resolved by probes when the adapter starts (installed version, `--help` output, config schema), not hard-coded as bools. A flag the installed provider no longer lists turns its capability off for that session.
- **Tolerant reader.** Unknown fields, events and hook names are ignored, never fatal.
- **Owned config writes only.** When an adapter writes a provider's config, it patches only Harnu-owned, marker-tagged keys and preserves everything else byte for byte.
- **Out-of-range versions go read-only.** When the installed version is outside the tested range, config writes stop and the UI says "<provider> X, tested up to Y". Reads and the terminal keep working.

The seed exists today: `src/main/claude-cli.ts` already reads the installed Claude version, `claude-policy-probe.ts` re-probes once per CLI version, and the screen manifests in `src/main/detect/` are TypeScript literals (`manifest-registry.ts`) with user overrides loaded from JSON files, so adding a screen shape does not mean editing detector code.

**2. An in-repo contract per provider.** Each provider gets `providers/<id>/contract/`, holding:

- the tested version;
- a surface snapshot: help output, config schema, hook and event names;
- the **declared usage** list: the part of that surface the adapter actually depends on;
- the provider's golden corpus (T542 is the first one, for Claude).

CI runs the adapter against its contract on every PR. A CODEOWNERS entry per provider directory lets another maintainer own one provider.

**3. A drift watcher.** A scheduled GitHub Actions workflow runs daily. For each provider it installs the latest release, extracts the surface, diffs it against the snapshot and opens a deduplicated issue, one per provider and version:

| Diff                                           | Result                                |
| ---------------------------------------------- | ------------------------------------- |
| Something in declared usage removed or renamed | `provider-break` issue, high priority |
| Something added                                | `provider-new-capability` issue       |
| A change outside declared usage                | Nothing                               |

Optionally, a purely additive diff also opens a PR that refreshes the snapshot. The watcher is an in-repo workflow, not a separate service: no infrastructure to run, issues land where the code is, and the contract is versioned with the adapter. Out-of-tree adapter plugins are a later option; this contract would become their SDK.

**The limit.** A surface diff catches a removed flag, key or hook. It does not catch a behaviour change, such as a hook that still exists but sends a different payload. Only the golden corpus catches that, and capturing a fresh corpus in CI needs a logged-in provider CLI, which costs money and credentials. For a closed-source provider such as Copilot, the snapshot is observation only: the provider promises none of it.

### 5.12 Runtime cost

> **Every adapter adds background work to a process that also carries the keystrokes.** Adding a provider must not make typing in any session slower.

A keystroke and its echo cross two JavaScript threads: the renderer thread and the Electron main thread. Anything that occupies either one freezes typing in every session. This has shipped three times (BUG-117, BUG-240, BUG-261), each time from a feature that was correct, tested and reviewed, and whose cost showed only at real scale. In BUG-261 a background reader resolved each session's transcript by probing every project directory in turn (879 of them on the reporting machine). It pinned the main thread for about 20 s of every minute, and typing froze with it. An adapter brings its own discovery, watchers, capability probes, hook traffic and protocol clients, and each provider multiplies them. So the performance contract (T698) binds every adapter from the first line of code:

- **Budget.** No task over 50 ms on the Electron main thread or on the renderer thread.
- **No synchronous I/O after boot.** No synchronous fs call and no synchronous child-process call outside boot and quit.
- **One spawn runner.** Every child process goes through the shared spawn runner (`spawn-runner.ts`: `runFile` and `spawnChild`, with a concurrency limit per lane) and never around it. An adapter never imports `child_process` for itself; `tests/spawn-runner-no-direct-spawn.test.ts` already fails the build when a file under `src/main` does.
- **Probes are cached per CLI version.** A capability probe ([§5.11](#511-provider-drift)) runs once per installed CLI version, never per session and never per tick.
- **Incremental discovery.** `listSessions` and external-session discovery are incremental, never a scan of the whole session store on each call.
- **Lookups go through the fleet index.** Resolving a session by id uses the fleet index and its id-to-transcript map ([§5.5](#55-identity)), never a directory probe.
- **Measured before the flag is lifted.** Each adapter is measured on the reference fleet (T697) first: its task times, how often it runs, and what its cost scales with. The Claude adapter must match today's numbers.

**Where the performance plan stands (2026-12-04).** BUG-261, BUG-262 and the stall monitor (T697, `src/main/monitor/`) have landed, and so has the spawn runner. The performance contract (T698) exists only as rule numbers cited in the stall monitor's code; no document states it, so the rules above are its only written form and the ADR should say where it lives. The services host (T696) is not built and no accepted spec schedules it.

**Ready to leave the main thread.** The services host (T696) would move watchers, scanners and adapters out of the Electron main thread, and PTYs into a process of their own. That must not change the interface. So adapter events and commands are plain serializable data: no functions, streams or live handles cross the line. `launch`, `resume` and `fork` return a process spec (command, arguments, environment, working directory) and do not own the PTY. The PTY host spawns it. An adapter that held the PTY itself would have to be rewritten when the PTY moves.

When a task does exceed the budget, the stall monitor (T697) names the responsible adapter, so the cost is found in minutes and not in an investigation ([§9](#9-risks)).

### 5.13 Settings parity

> **A setting that exists for Claude Code exists, in the same shape, for every adapter that can honour it, and is absent for the ones that cannot.** One generic renderer, one descriptor per adapter.

Both settings screens are already data-driven, but the data is Claude-only. The Startup dialog is the `SECTIONS` list in `ClaudeBootForm.vue`. The Claude config tab is `claude-config-catalog.ts` (`SETTINGS_CATALOG`): typed rows, a raw block that preserves keys the catalog does not know, and Harnu-owned keys such as hooks and the status line shown read-only. Neither screen needs a second implementation. The work is to move their data behind the adapter and render it generically.

**Normalized launch fields.** Every adapter maps these to its own flags.

| Field               | How it is filled                                                                                                                                                                                              |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Model               | The list comes from the adapter (a catalog or a probe), never hard-coded in the renderer.                                                                                                                     |
| Effort              | Shown only when the adapter declares it.                                                                                                                                                                      |
| Permission posture  | A small Harnu set: ask, accept edits, auto, read-only or plan, bypass. The adapter declares the subset it supports and the rest is hidden. A posture is never silently mapped to the nearest one the CLI has. |
| Instructions        | Follows `instructionInjection` ([§5.4](#54-the-capability-manifest)).                                                                                                                                         |
| MCP                 | Follows `registerMcpServer` ([§5.3](#53-commands-out)).                                                                                                                                                       |
| Tool allow and deny | Follows `toolRestriction`, and is hidden when it is `none`.                                                                                                                                                   |
| Extra arguments     | Appended verbatim after Harnu's own. Harnu does not parse them.                                                                                                                                               |

A field the adapter does not declare is hidden, not shown disabled. A control that suggests it will work later is a small lie.

**Provider-specific launch options.** Options only one client has (Claude's Chrome and IDE integrations are the example) come from a per-adapter launch catalog, in the same typed-row form as today's sections, and render generically under "<client> options". Nothing outside the catalog needs to know they exist.

**Per-adapter config descriptor.** Each adapter ships a descriptor for its own config: file path or paths, format (JSON, TOML or YAML), a catalog of known keys, and the Harnu-owned keys. The same generic renderer shows it. Unknown keys are preserved byte for byte, under the owned-writes rule of [§5.11](#511-provider-drift). The known-keys catalog is also the "declared usage" the drift watcher checks, so one artifact does two jobs and cannot drift from itself.

**Telemetry must not depend on a status line.** Claude's status line is one source (`statusline-parse.ts`), not the model. Each adapter feeds telemetry from what it has (hooks, protocol events, session files), and `usage: none` hides the panels. Whether the other CLIs expose a status line Harnu could read is **unverified**. Copilot's command reference lists `/statusline` and `/usage` (per-model token totals) as interactive commands, which says the data exists, not that a launcher can read it. This RFC assumes it cannot, and the Copilot adapter and the spike will check.

**A capability matrix in the app.** Settings → Clients shows, per provider, what the user gains and loses: approvals in the Inbox, fork, usage, scheduled workers, messaging, the orchestrator guard. It is generated from the manifest, so it cannot disagree with the behaviour, and it is the same data as the published matrix ([§9](#9-risks)).

**Cost ([§5.12](#512-runtime-cost)).** Catalogs and descriptors are static data, read once. A model-list probe runs once per CLI version and is cached. A provider's config file is read and written asynchronously, and only while its pane is open. Nothing watches a provider's config in the background.

### 5.14 UX: starting a session with a chosen client

> **Choosing a client is one extra row in a dialog people already know, shown only when there is a choice.**

**Today.** There is no topbar. The tab strip "+" menu and Folder View "New session" open the New session dialog (`openNewSession` in the UI store). The folder context menu also has the entry until the menu cleanup (T4, [#447](https://github.com/junielton/harnu/pull/447)) moves it to the strip "+" alone. Two keybinding actions exist: `session.new` (`Cmd+N`, shown as `Ctrl+N` on Linux and Windows) starts a session directly in the current context with no dialog, and `session.newInFolder` opens the dialog and is unbound by default. The folder menu's modes submenu also starts a session directly.

**The picker.** The dialog gains a row labelled "Run with" (not "agent", which already names agent control): `[Claude Code] [Copilot CLI] [+]`. It appears only when two or more clients are enabled. With one, the dialog is unchanged. It is preselected with the folder's last-used client, or its default.

**Keyboard.** `session.new` keeps starting a session immediately, now with the folder's default client. `session.newInFolder` opens the dialog with the picker; it needs no new action. It stays unbound by default: `Cmd/Ctrl+Shift+N`, the obvious chord, already opens Today's note (`notes.openToday`). Both are ordinary keybinding actions and can be rebound. The per-folder default client lives in the folder's Startup dialog (`ClaudeBootDialog.vue`, reached from the folder menu).

**The "+" menu.** It lists three groups:

1. **Installed and supported.** One action: Add.
2. **Supported but not installed.** A copyable install command. Harnu never runs a global install itself.
3. **Detected but unsupported.** Listed as **Unmanaged**, the terminal-only tier ([§7c](#c-a-terminal-only-tier-for-the-long-tail)).

The same management lives in Settings → Clients.

**Badges.** Each client chip carries "experimental" or "Unmanaged". Hovering lists what is missing (no Approval Inbox, no usage), read from the manifest.

**Launch options.** "Advanced — launch options" follows the chosen client's launch catalog ([§5.13](#513-settings-parity)).

**Sidebar.** Only non-Claude sessions get a client icon. Claude rows look as they do today.

**Several clients in one folder** are allowed. The risk is the one two Claude sessions in one worktree already carry; no new guard is added.

**From an agent.** MCP `create_session` and card dispatch gain a `provider` parameter, defaulting to `claude`, so a session of one client can start a session of another, provided the caller has Harnu's MCP registered. A disabled or unsupported provider is refused, never substituted. This changes the agent-facing surface, so the PR that lands it also updates the verb catalog and the agent features doc.

**Cost ([§5.12](#512-runtime-cost)).** "Installed" comes from the cached per-version probe ([§5.11](#511-provider-drift)), refreshed on demand through the shared spawn runner. Opening the dialog runs no process and no synchronous I/O.

### 5.15 Messaging across clients

> **A message to a session is delivered by the session's own adapter, and what travels is a bounded envelope, never free text.**

**Today.** `message_session` writes into Claude Code's own cross-session socket, and Claude's native `SendMessage` is Claude-only. A non-Claude session can receive neither.

**The command.** `deliverMessage` joins the adapter vocabulary ([§5.3](#53-commands-out)). It takes a recipient row id and an envelope, and answers `delivered`, `queued` or `refused` with a reason. Each shape delivers in its own way:

| Shape                   | Delivery                                                                                                                                       |
| ----------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| Claude Code             | The cross-session socket, as today.                                                                                                            |
| Server-shaped provider  | Its own protocol (a message or prompt call on the shared server). Unverified for OpenCode 2; the spike may test it.                            |
| Terminal-only or no API | A guarded paste into the PTY, only while the session is idle at its prompt. A busy or `unknown` session queues the message instead of pasting. |

The manifest gains `receivesMessages` ([§5.4](#54-the-capability-manifest)). It is false unless the adapter has a delivery path _and_ the recipient can read the body through Harnu's MCP (below). `message_session` refuses a recipient whose manifest says false, with a reason that names why. Its existing reach rules (sessions Harnu spawned for an agent, in an unblocked folder, never the operator's own) are unchanged.

**Security.** The envelope rule of the AI forum design ([§5](2026-08-01-ai-forum-design.md#5-security-constraint-drives-7-and-8) there) applies as written. What is injected into another session is a bounded envelope: a kind, a single-line title, an origin alias and an id, plus an instruction to read the body with a tool call. The body is served only as a tool result, the channel where a model already treats text as data. Across vendors this matters more, not less: the receiving model has different injection resistance, and the receiving session may hold wider permissions than the sender. So an adapter accepts the validated fields and builds the line itself. It never accepts a pre-formatted string.

**Shipped in D7** (plan `docs/plans/2026-12-11-T545-D7-cross-client-messaging.md`). Claude keeps the socket; Copilot CLI gets the guarded paste and reads the body with `message_read` through a per-session `recipient` credential. Two consequences of D-6 and D-7: "idle" means a hook said so, so a Copilot session that has not finished a turn since it started or resumed holds its messages until it does; and a parked Copilot recipient is queued, never woken.

**Follow-up, out of scope.** The agent forum itself is not part of T545. It builds on `deliverMessage` and on the parts of its design that survived the earlier review, collision claims and the envelope. The board card is T197.

**Cost ([§5.12](#512-runtime-cost)).** An envelope is a few hundred bytes of plain serializable data. Delivery is event-driven and polls nothing. A queued message is held in memory with a cap and an expiry.

---

## 6. What we found in our own code

Reading the code against the proposed seam turned up six blockers. None are in the original effort estimate. Each was confirmed against source.

1. **Codex hook trust collides with Harnu's per-boot hook URL.** Codex records trust against a hash of the hook command. Harnu's command embeds an ephemeral port and a per-boot token: the token is minted with `randomUUID()` when the bridge starts (`hook-bridge.ts`), and `makeHandler` in `hook-installer.ts` builds the command with port and token baked in (its `curl` transport posts to `http://127.0.0.1:<port>/hook/<token>/…`). A Codex user would re-approve the hook after every restart. The fix is a constant command that reads port and token from a file, a small change to the existing transport, not a signing problem. Codex is now a follow-up ([§8](#8-plan)), but the same constant command is the fallback if Copilot's `http` hooks cannot reach `127.0.0.1` ([§9](#9-risks)).

2. **When hooks go dark, nothing notices.** Screen scraping runs only on folder shell panes; the code says "a hooked agent is never screen-scraped" (the header comment of `detect/detect-orchestrate-core.ts`). A Copilot pane whose hooks never fire (a missing environment variable, a rejected URL) would get no fleet dot and no inbox entry, and `get_fleet` would report nothing wrong. Its `session.started` would still arrive on time, because Harnu minted the id. Hence the liveness rule's first-event deadline ([§5.7](#57-the-liveness-rule)).

3. **Approval-to-session mapping has no provider-neutral key.** The hook bridge keys on `body.session_id` (`hook-bridge.ts`), which for Claude is the id Harnu minted with `--session-id`. Copilot can be handed one (`--session-id`), so it keys the same way. A server-shaped provider (OpenCode, Codex) cannot, so the first approval of a fresh session can arrive before Harnu knows which row owns it. Matching on directory plus time is what Claude does only _before_ its transcript appears, and Claude's critical paths (arming at spawn, the `create_session` correlation in ADR-0003) bypass it with the minted id. A mission fan-out puts several sessions in one directory, so directory-plus-time is not acceptable for dispatched sessions. The fix is `identity.bound { harnuSessionId, nativeId }` ([§5.2](#52-events-in), [§5.5](#55-identity)): every event carries the Harnu row id, the adapter binds it to the native id at the handshake, and events that name a still-unbound native id are buffered until then.

4. **No `unknown` fleet state.** `FleetTaskState` in `fleet-policy.ts` is `working | needs-input | idle | completed | failed | stopped | null`. `null` means "no hook yet", not "I cannot know".

5. **The orchestrator-guard boot sweep assumes Claude's layout.** `sweepOnBoot` in `orchestrator-guard.ts` scans `~/.claude/projects` (its default `root`) for `<id>.jsonl` files (`listExistingSessionIds`) and drops armed entries it does not find. A non-Claude id is never found there, so its arm would be dropped at every boot. The sweep must ask the owning adapter whether a session still exists.

6. **No golden fixtures.** `tests/fixtures/` holds 14 session `.jsonl` files (under `eval-bakeoff/` and `memory-bench/`), all hand-written with made-up ids. About 55 to 60 tests build JSONL lines inline, and none uses a captured transcript (see the note under [§2](#2-problem)). "Claude behaves identically after the refactor" cannot be verified without a captured corpus first.

---

## 7. Alternatives considered

### (a) Per-CLI transcript parsers and hook maps

**What it is.** An internal effort estimate priced making Harnu run Codex and Copilot as 5 to 7 months of one senior engineer: a provider-neutral refactor first (6 to 8 weeks), then a transcript reader, hook map and launcher per CLI (5 to 7 weeks for Codex, 4 to 6 for Copilot), with 15 to 21 weeks for core parity before optional work.

**Why we rejected it.**

- It builds the Claude shape N times: every provider gets "discover files, tail them, derive state".
- The formats it depends on are undocumented and churn, and Codex and Copilot ship every one to seven days. Each parser is a permanent maintenance line for one maintainer.
- Its assumptions fail for Codex: hook trust breaks Harnu's design (§6.1), Codex cannot be minted a session id (§6.3), and the "silent fallback to screen scraping" does not happen today (§6.2).
- Codex and OpenCode steer integrators toward a protocol. The estimate mentioned `app-server` only as a footnote.

What survives from it is the Copilot half, in a smaller form: Copilot gets hooks and a launcher, but its state comes from hooks, and its session files are read only to list sessions.

- Once documentation contracts, Windows, hook-trust UX and the large renderer-store regression were costed, two independent reviews put the plan at 25 to 35 weeks.

We do not fall back to it if the OpenCode 2 prototype fails ([§8](#8-plan)).

### (b) ACP as the single seam, with a Harnu chat pane

**What it is.** Render every non-Claude agent in a Harnu-owned chat pane over [ACP](https://agentclientprotocol.com/protocol/v1/overview). One client covers Codex (via an adapter), Copilot, OpenCode and dozens more in the [registry](https://agentclientprotocol.com/get-started/registry).

**What it gains.** One code path for many agents. A rich approval model: ACP permission requests carry options, tool-call detail and locations, which map directly to the Approval Inbox. Standard MCP registration, session listing and resume. And it is the only route to granting approvals for CLIs whose hooks cannot grant, such as Gemini.

**What it loses.**

- **The real terminal UI.** The agent runs headless and the client draws the chat.
- **Terminal verbs and detection.** `read_terminal` and `send_terminal` work on a PTY ([ADR-0020](../adr/0020-agent-terminals-headless-screen-model.md)), and screen-based detection needs a screen.
- **A system-prompt field.** ACP has none; a client-provided system prompt proposal moved to Draft on 2026-10-12. Delivering Harnu's environment doc stays best-effort per agent.
- **Per-model usage history.** ACP reports context fill and cost, not a per-model ledger.
- **Stability.** A v2 draft with breaking changes was published on 2026-07-20. We would pin to v1 and plan a migration.
- **A new product surface.** A conversation renderer is a large, permanent UI to design and maintain.

**Our position.** ACP suits only providers that offer nothing better, and only if Harnu has a chat pane, which we decided against for now. It is the wrong seam for Copilot (hooks grant approvals while the real TUI runs) and for Codex and OpenCode (the real TUI plus a native protocol). Hence a per-provider seam, not a single one.

### (c) A terminal-only tier for the long tail

For any CLI without an adapter, offer a plain terminal pane: no fleet state, no inbox, an honest badge, optionally a table of resume arguments. It costs almost nothing, other terminal-first managers ship it, and it makes Harnu a launcher for any CLI on day one. The screen manifests for `codex` and `aider` already exist in `src/main/detect/`, so the same work doubles as the T544 demand probe. The risk is that it looks like support. **Decided: yes.** The badge reads "Unmanaged: no state, no approvals", and under the degradation rule the dot renders `unknown`, never idle.

### (d) Do nothing and stay Claude-only

Stated fairly, with the strongest counterpoints:

- **The vendors ship their own apps.** OpenAI's Codex desktop app already offers threads per project, worktree isolation and parallel agents; Copilot has agent management in an editor. Harnu's durable edge is depth on Claude Code, which is exactly the part that does not port.
- **There is no demand evidence.** The repository has two issues, none about other agents.
- **Opportunity cost.** Fifteen to twenty-one senior weeks solo, more with the repo's documentation contracts, is most of a year of calendar time for a feature nobody has asked for.
- **Second-class experience.** A Copilot user would lack the companion mod, messaging, usage cockpit, skills and config editor. Shipping that without saying so would be dishonest.
- **Maintenance trap.** Several undocumented formats, one maintainer, vendors that rename fields between releases.

**What holds.** The first three hold for the plan as originally written. A flag-gated Copilot adapter on the existing hook bridge is a smaller bet: no new transport, no experimental flags. The maintenance objection stays strongest for Copilot, which is closed source and ships near-daily; it is limited because state comes from documented hooks and the undocumented `events.jsonl` is read only to list sessions. For server-shaped adapters it mostly dissolves (`app-server` has a stable-versus-experimental split; `opencode serve` publishes a generated API). The seam also pays for itself with Claude alone, through the golden corpus.

**This is why nothing beyond the spikes is committed.** If the prototype fails, the interface is redrawn before anything ships. If the demand probe shows nothing, the second provider waits, and stopping at the seam for Claude alone is a legitimate outcome ([The gate](#the-gate)).

---

## 8. Plan

Four pieces of work. The first three are small and cheap; the fourth is gated.

| Card                                       | Work                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | Rough effort                                                                                                                                                                                                                                      | Depends on                         |
| ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------- |
| **T542** Golden corpus                     | Capture a scrubbed real Claude Code corpus (sidechains, subagents, resume, fork, a hook-event trace with a permission request, an idle notification and a session end) and snapshot three pure derivations: `scanFoldersUncached`, `deriveTranscriptTruth`, `reduceTaskState`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | about 1 week                                                                                                                                                                                                                                      | none                               |
| **T543** OpenCode 2 spike                  | Behind a flag, no renderer refactor. Run one shared `opencode serve`, the vendor TUI as one client in a Harnu PTY, and Harnu as a second client. Pass/fail on each: (1) `identity.bound` fires for the row, and an event that arrived before it is replayed in order; (2) **a permission request raised while the TUI is attached reaches Harnu, Harnu answers it, and the TUI drops its prompt**; the reverse also holds: an approval answered in the vendor TUI while it is shown in Harnu's Inbox is withdrawn from the Inbox (`approval.resolved`, `by: provider-ui`); (3) turn events drive the task-state fold; (4) usage reaches the telemetry store; (5) **park and resume**: parking kills only the parked session's PTY and client, never a server other sessions use; the server is stopped only when no live session or external client is attached to it, even if Harnu spawned it. With two sessions live on one server, park one: the other keeps working and an external client on the same server is unaffected; the parked one resumes onto the same session with its history; (6) a session started outside Harnu on the same server shows up (`discoversExternalSessions`); (7) **every** tool call can be denied before it runs, including pre-authorized ones (`denyBeforeExecution`): in an armed session whose provider config pre-authorizes writes, attempt a write; Harnu must still deny it. Denying a permission prompt alone does not pass. Write up the endpoints used, which live under `/experimental/`, and the measured approval round-trip. | 1 to 2 weeks                                                                                                                                                                                                                                      | none (parallel to T542)            |
| **T544** Demand probe + terminal-only tier | Ship the terminal-only tier ([§7c](#c-a-terminal-only-tier-for-the-long-tail)) for the CLIs Harnu already detects in folder terminals (`codex` and `aider` have screen manifests in `src/main/detect/`), behind a setting, with the "Unmanaged: no state, no approvals" badge, and link a public discussion. No telemetry is sent, so **activity on that public discussion is the metric**; nothing local is read by us. _2026-12-09: the discussion was dropped; the maintainers' stated demand (Codex, Copilot, Antigravity) replaced the probe._                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | about 3 days                                                                                                                                                                                                                                      | none (parallel)                    |
| **T545** Adapter layer                     | An ADR, the `AgentAdapter` interface and a fake adapter for tests, Claude moved behind it, a provider-aware fleet key ([§5.5](#55-identity)), the Copilot adapter behind a flag (PTY, hooks on the existing bridge, `events.jsonl` for listing), provider fields on session records, `unknown` and "no signal" in the UI, provider-qualified ids in the MCP verbs, the provider-drift layers ([§5.11](#511-provider-drift)): probed manifest, `providers/<id>/contract/` for Claude and Copilot, and the drift watcher, and the lifecycle commands with `identity.bound` ([§5.2](#52-events-in) to [§5.5](#55-identity)). Settings parity, the client picker and `deliverMessage` ([§5.13](#513-settings-parity) to [§5.15](#515-messaging-across-clients)) land as later PRs of the same card, each behind the flag.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | roughly 2 weeks for the minimal seam, 2 to 3 for the Copilot adapter (it reuses the hook bridge; an estimate, not measured), 1 to 2 for qualified ids, 1 for docs and contracts; settings parity, the picker and messaging are not estimated here | T542, T543, T698 (T697 has landed) |

### Breakdown

The table above is four cards; in practice it is about twenty pull requests, one unit each, in four tracks. Track A is the spikes. Track B can start now, because it fixes no part of the interface. Track C is the seam for Claude alone, and Track D is the second provider, after the gate.

**Track A: spikes and pre-checks.** All parallel.

| Unit | Work                                                                                                                                                                                                                                                                                                                                                                                                                                                   | Depends on |
| ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------- |
| A1   | T542 golden corpus, as above.                                                                                                                                                                                                                                                                                                                                                                                                                          | none       |
| A2   | T543 OpenCode 2 spike, as above. Answers "does the interface hold".                                                                                                                                                                                                                                                                                                                                                                                    | none       |
| A3   | T544 demand probe and terminal-only tier, done 2026-12-09 (spec `docs/specs/2026-12-09-t544-terminal-only-tier/`), as above. Answers "when does a second provider ship". The probe was dropped: the maintainers, Harnu's main users, stated the demand (Codex, Copilot, Antigravity).                                                                                                                                                                  | none       |
| A4   | Copilot pre-checks, done 2026-12-09 on Copilot CLI 1.0.124 ([write-up](../studies/T545-A4-copilot-cli-checks.md)): an `http` hook to `127.0.0.1` answers `preToolUse` and `permissionRequest` both ways with `COPILOT_HOOK_ALLOW_LOCALHOST=1`, and is dropped silently without it; `--available-tools` is exact, MCP tools included; `preToolUse` fires and denies under `--allow-tool` and `--yolo`. Closed [§10](#10-open-questions) items 5 and 11. | none       |
| A5   | Write the performance contract (T698) down as a document. Today it exists only as rule numbers cited in the stall monitor's code ([§5.12](#512-runtime-cost)).                                                                                                                                                                                                                                                                                         | none       |
| A6   | Antigravity CLI pre-checks, done 2026-12-06 on `agy` 1.5.25 ([write-up](../studies/T545-A6-antigravity-cli-checks.md)): hook-shaped; `PreToolUse` `auto_approve` grants and `deny` blocks; hooks inherit the environment, so identity binds through an env var; no per-command hook trust; `--settings` cannot carry hooks or MCP. Optional, like A4.                                                                                                  | none       |

**Track B: consolidation.** Five refactors, each with unchanged behaviour, each removing a duplicate counted in [§2](#2-problem). They are worth doing for Claude alone, and none of them fixes the shape of the interface, so they do not wait for the gate. Each carries its own characterization test; B1 and B2 touch the fleet reader, so if T542 lands first they also keep its snapshots green.

| Unit | Work                                                                                                                                                                                                             | Removes                     |
| ---- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------- |
| B1   | One helper returns the Claude projects root; every main-process caller uses it.                                                                                                                                  | 13 independent builds       |
| B2   | One slug function shared by the main process and the renderer. Every caller keeps today's output, including the trailing-separator strip in `gc/gc-transcripts.ts`.                                              | 4 copies                    |
| B3   | One spawn-kind type in `src/shared`, imported by main, preload and renderer. No member added.                                                                                                                    | 6 copies of the union       |
| B4   | One session-id parser that every bare-UUID check calls. It understands `provider:nativeId` and reads a bare UUID as `claude:`, but no call site accepts or rejects a different input than today; widening is C3. | 8 regex definitions         |
| B5   | One headless entry point that builds the `claude -p` argument list. The six callers move to it with an unchanged command line; it becomes `runHeadless` in C2.                                                   | 6 hand-built argument lists |

**Track C: the seam, for Claude alone.** After A1; the ADR after A2.

| Unit | Work                                                                                                                                                                               | Depends on     |
| ---- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------- |
| C1   | The ADR: interface, manifest and flag names, the liveness deadlines N and M, the IPC rename or alias layer, and the items listed under "For the ADR" in [§10](#10-open-questions). | A2             |
| C2   | The `AgentAdapter` interface and a fake adapter for tests. The Claude adapter's `launch`, `resume` and `fork` return a process spec; `runHeadless` is B5's entry point.            | C1, B3, B5     |
| C3   | `provider` on session records; the provider-aware fleet key; the transcript locator promoted into the fleet index; MCP verbs accept and return `provider:nativeId`.                | C2, B1, B2, B4 |
| C4   | Events through the adapter: `approval.resolved` with `by`, `provider.error`, `session.ended` reasons, and `identity.bound` replacing the synthetic-to-real migration.              | C2             |
| C5   | `unknown` and "no signal" in the UI, `design.md` first.                                                                                                                            | C4             |
| C6   | The orchestrator guard's boot sweep asks the owning adapter whether a session exists.                                                                                              | C3             |
| C7   | Probed manifest, `providers/claude/contract/` and the drift watcher workflow.                                                                                                      | C2, A1         |

**Track D: Copilot, behind a flag.** After the gate: A2 says the interface holds, A3 sets the timing.

**Branching plan for Track D** (operator rule, 2026-12-09): every Track D unit PR targets the integration branch `integration/T545-track-d`, which has a draft PR against `main`. It merges to `main` only when the golden corpus snapshots, the full suite, typecheck, lint, build and e2e are green on it and the operator judges it stable enough to release. The gate's timing question was settled without the public probe: the maintainers, Harnu's main users, want Copilot, Antigravity and Codex.

| Unit | Work                                                                                                                                                         | Depends on   |
| ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------ |
| D1   | The Copilot adapter: launch, Harnu-owned hook config, approvals on the existing bridge, `events.jsonl` for listing, and its contract directory.              | C4, C7, A4   |
| D2   | Capability-driven hiding and the feature-to-capability table.                                                                                                | D1           |
| D3   | `provider` on `create_session` and on card dispatch, with the agent features doc and the user docs.                                                          | C3, D1       |
| D4   | The client picker in the New session dialog, Settings → Clients and the in-app capability matrix ([§5.14](#514-ux-starting-a-session-with-a-chosen-client)). | D2           |
| D5   | Settings parity: the generic launch form and the per-adapter config descriptor ([§5.13](#513-settings-parity)).                                              | D2           |
| D6   | The Scheduler's `provider` field ([§5.9](#59-scheduler-workers)).                                                                                            | B5, D1       |
| D7   | `deliverMessage` and `receivesMessages` ([§5.15](#515-messaging-across-clients)).                                                                            | D1           |
| D8   | The reference-fleet measurement, the Windows check, and lifting the flag.                                                                                    | D1 to D7, A5 |

Cards are created when a unit is dispatched, so the unit labels here are the stable names.

### The gate

After the spikes there are two decisions, and they answer different questions.

- **Does the interface hold? (T543)** Yes, if the spike shows the vocabulary holds a server-shaped provider: a second client sees and answers approvals while the vendor TUI is attached, park and resume work without touching a shared server, and every tool call can be denied before it runs. No: redraw the interface before any second adapter ships, because shipping Copilot alone would freeze a Claude-shaped interface. T542 is worth having either way. We do not fall back to the per-CLI parser plan.
- **When does a second provider ship? (T544)** The demand probe decides timing, not the seam. If it shows interest, ship Copilot as an experimental provider with a published capability matrix. If it is silent, the seam is still worth building: it pays for itself with Claude alone, through the T542 corpus and the provider-drift layers, and building it stays a maintainer decision. Only the second provider waits, and the question is asked again when demand appears.

**Nothing beyond the spikes and Track B is committed.** Track B was approved on 2026-12-04 to start before the gate, because it removes duplicates whatever the gate decides. Follow-up decisions, each separate: an OpenCode 2 adapter once v2 settles, a Codex adapter (`app-server` plus `--remote`), and an evaluation of Antigravity CLI.

T545 also depends on the performance plan. The stall monitor (T697) has landed. The performance contract (T698) must be written down before the first adapter is measured against it ([§5.12](#512-runtime-cost)). T542 runs before any change to how the fleet reader derives state, because it is the characterization test that change needs. Track B moves constants and types without changing what is derived, so it does not wait for T542.

T545 lands as several PRs, each keeping the T542 snapshots green. From the first adapter on, each provider ships with its contract directory and a slot in the drift watcher ([§5.11](#511-provider-drift)).

---

## 9. Risks

| Risk                                                                    | Detail                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | Mitigation                                                                                                                                                                                                                                                                                                |
| ----------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Format and protocol churn**                                           | Claude Code releases roughly weekly; Copilot near-daily; Codex 1 to 2 stable builds a week plus daily alphas; OpenCode several per week, and v2 is a new major; Antigravity CLI nearly daily, closed source, with hook output that changed within 1.5.x.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | Protocol or documented hooks over transcripts. A probed manifest, a per-provider contract run in CI, and a daily drift watcher ([§5.11](#511-provider-drift)).                                                                                                                                            |
| **Experimental protocol surface**                                       | Some OpenCode 2 endpoints live under `/experimental/`; Codex `app-server` gates some methods (rate limits among them) behind `experimentalApi`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | The spike records exactly which endpoints it used. An adapter declares a capability absent (for example `usage: none`) when its endpoint is experimental or missing.                                                                                                                                      |
| **Copilot is closed source and its entry points are thinly documented** | Everything we know of `events.jsonl` is observation. The server-mode spelling is not in the CLI reference table: the changelog mentions `--server` and `--headless` sessions, and a reviewer reports `copilot --headless --port N` (unverified). [copilot-cli #1606](https://github.com/github/copilot-cli/issues/1606) first reported `--headless --stdio` removed without notice, then the reporter retracted it: auto-update had silently run a newer binary than the one installed.                                                                                                                                                                                                                                                                                                                                                                    | The Copilot adapter does not need server mode: it is PTY plus hooks. Pin the tested version and disable auto-update for Harnu's launches (`COPILOT_AUTO_UPDATE=false`). Read `events.jsonl` only to list sessions, never to derive state.                                                                 |
| **Hook trust and localhost rules**                                      | Codex pins trust to a command hash. Copilot's `http` hooks are https-only; `http://localhost`, `http://127.*` and `http://[::1]` are allowed only with `COPILOT_HOOK_ALLOW_LOCALHOST=1`, and the docs also say the URL for `preToolUse` and `permissionRequest` "must use `https://`" because the response can grant permissions. A4 settled it: with the variable set, an `http` hook to `127.0.0.1` fires and answers both events; without it, the two approval hooks are dropped at load and calls run unguarded, and with it an unreachable listener denies every call ([A4](../studies/T545-A4-copilot-cli-checks.md)). Antigravity CLI has no per-command trust (a changed port kept firing, A6), but its user and workspace hooks fail open on error, and `auto_approve` overrode an explicit `ask` rule in A6, so Harnu's answer is the only gate. | A4 recommends a `command` hook running a constant command that reads port and token from a file ([§6](#6-what-we-found-in-our-own-code) item 1), gated on an environment variable Harnu sets at spawn: it needs no localhost exception, cannot lose its gate silently, and also keeps Codex viable later. |
| **Windows**                                                             | Named pipes and npm shim resolution are Claude-specific today. A shared server needs a local transport that works on Windows.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | Linux and macOS are the bar for the first Copilot adapter. Verify Windows before lifting the flag.                                                                                                                                                                                                        |
| **MCP session identity**                                                | The transport has no per-session identity ([ADR-0013](../adr/0013-orchestrator-arm-addressing.md)). A caller can claim any `provider:nativeId`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | Provider-qualified ids are naming, not authentication, and the docs say so.                                                                                                                                                                                                                               |
| **Provider count multiplies main-thread load**                          | Each adapter adds discovery, watchers, probes, hook traffic and protocol clients. One background reader of the fleet already froze typing for about 20 s a minute (BUG-261); several adapters could repeat that at a larger scale.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | The runtime-cost rules ([§5.12](#512-runtime-cost)), a reference-fleet measurement per adapter before its flag is lifted (T697), and the stall monitor naming the adapter responsible.                                                                                                                    |
| **Cross-vendor message injection**                                      | A message from one client's session lands in another vendor's session, which may hold wider permissions and resists injection differently ([§5.15](#515-messaging-across-clients)).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | The envelope rule: a bounded envelope built by the adapter from validated fields, the body read through a tool call, `receivesMessages` false when that is not possible.                                                                                                                                  |
| **Documentation contracts**                                             | The agent-facing features doc, user docs, changelog and i18n parity gates apply in the same PRs as the code.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | Budgeted in T545 (about a week).                                                                                                                                                                                                                                                                          |
| **Second-class experience**                                             | Other providers lack Claude-only features.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | Publish the capability matrix, ship as "experimental", never list a provider as supported without it.                                                                                                                                                                                                     |

---

## 10. Open questions

### Shipped

1. **Terminal-only tier: yes.** It shipped with T544 on 2026-12-09 (A3), behind Settings → General → "Show other agent CLIs as Unmanaged", off by default. Badge: "Unmanaged", with "Unmanaged: no state, no approvals" in its tooltip; the dot renders `unknown`, never idle.

### Decided in review (2026-10-27)

2. **Chat pane: not now.** Copilot does not need it (its hooks answer approvals while the real TUI runs), and Gemini, the only provider that would, is out of plan.
3. **First non-Claude adapter: Copilot CLI.** It is the only candidate with a caller-chosen id, approvals from hooks, per-launch MCP and a tool allowlist, none of it experimental, and it reuses the hook bridge. Because it is Claude-shaped, the T543 spike moves from Codex to OpenCode 2 to keep the interface honest.
4. **Gemini CLI: out of plan** ([§4](#out-of-plan-gemini-cli)). The consumer tiers moved to Antigravity CLI on 2026-06-18.

### Answered by the Copilot pre-checks (A4, 2026-12-09)

5. **Do Copilot `http` hooks to `127.0.0.1` work for `preToolUse` and `permissionRequest`** with `COPILOT_HOOK_ALLOW_LOCALHOST=1`? **Yes.** Both fire and their answers allow or deny; the https rule does not win, and `COPILOT_HOOK_ALLOW_HTTP_AUTH_HOOKS` is not needed. Without the variable the two hooks are dropped at load and calls run unguarded; with it, an unreachable listener denies every call, which the vendor page contradicts. A `command` hook that `curl`s localhost works too ([write-up](../studies/T545-A4-copilot-cli-checks.md), [§9](#9-risks)).

<!-- Item numbers are kept: the ADR cites them. -->

11. **Is Copilot's `--available-tools` an exact allowlist?** **Yes**, MCP tools included: under `--yolo` the model received only the listed built-in and MCP tools, and an unknown name granted nothing. Copilot can run `observe` Scheduler workers ([write-up](../studies/T545-A4-copilot-cli-checks.md), [§5.9](#59-scheduler-workers)).

### Still open

6. **Can a server-shaped provider deny every tool call before it runs, including ones it has already authorized?** If OpenCode 2 or Codex cannot, `orchestrator_arm` and Sentinel's auto-deny are hidden for that provider (`denyBeforeExecution: false`). T543 answers it for OpenCode 2.
7. **Which promises should read `unknown` for Copilot and OpenCode 2?** The spike and the Copilot adapter will list the Harnu promises (fork, usage history, state after a restart) each cannot meet. What should the UI say for each?
8. **How should the two liveness deadlines be set?** The `session.started` deadline and the first-event deadline ([§5.7](#57-the-liveness-rule)): one number each for all adapters, or one per adapter? What is your CLI's cold-start time?
9. **Per-model usage history for non-Claude agents.** The design says no (Claude-only). Tell us if that is wrong for you.
10. **Antigravity CLI.** Worth an adapter? We have not checked its session store, flags or hooks.

<!-- Items 5 and 11 moved to "Answered by the Copilot pre-checks" above. -->

12. **`act` Scheduler workers on a non-Claude provider.** They run with permissions bypassed and the full toolset; allowing them on another provider is a separate decision, not part of this plan.
13. **What have we missed?** A CLI we did not list, a failure mode of a shared server with several clients, a reason the event vocabulary is too small.

### For the ADR (named here, not designed)

These are known gaps. The RFC names them so the ADR cannot forget them, and does not design them.

- **Subagent topology.** How a provider's subagents and sidechains appear: children of one row, separate rows, or invisible.
- **`telemetry.updated`.** Context percentage, cost, effort and rate limits as one event, so no feature reads a status line directly ([§5.13](#513-settings-parity)).
- **`session.metadata.updated`.** Title, branch and model as an event, instead of each feature reading them from the transcript.
- **Session ownership and lease.** Who may drive a session (Harnu, the companion mod, an external client) and what each may do to it.
- **A feature-to-capability table.** Every above-the-line feature against the manifest flags it reads. It is the missing half of [§5.4](#54-the-capability-manifest).
- **A wider T542 corpus.** Extend it from the three derivations to launch argv, the hook-to-approval mapping, usage and detection.
- **The name of `denyBeforeExecution`.** It describes interception, not denial.

---

## 11. How to contribute

**Comment on the PR.** Line comments on this file work best. Disagreement is welcome, and disagreement with a reason is more welcome.

### Send fixtures from your installed CLI

We test against real captures, and one machine is a small sample. If you run Claude Code, Copilot, OpenCode or Codex, a short scrubbed capture from your version helps.

1. **Record the version** (`claude --version`, `codex --version`, and so on).
2. **Use a throwaway session.** A new empty directory, a trivial prompt, one tool call, one permission prompt answered, then exit. Never capture a real work session, and never one from a client or employer repository.
3. **Copy the smallest session file** that shows the behaviour, from the locations in [§4](#4-landscape).
4. **Scrub it.** Replace your home directory with `/home/user`, real repo and organization names with `org/proj/www`, ticket keys with `PROJ-231`, and your name, email and hostname with `user`, `user@example.com`, `host`. Search for `Bearer`, `token`, `key`, `secret`, `password` and long base64-looking strings, and delete the whole value.
5. **Read the scrubbed file once, by eye.** A scrub is a net, not a guarantee. If unsure about a line, delete it.
6. **Attach it** to a PR comment or discussion reply with the version string and one sentence on what the session did. If you would rather not post publicly, say so.

### Tell us which CLI you would use with Harnu, and why

One line is enough. "Codex, because my team standardises on it" is useful. "None, I only use Claude Code" is also useful.

### Propose an adapter for another CLI

Fill in this checklist. If you can answer all of it from documentation or experiment, an adapter is feasible; if you cannot, the unanswered lines are the work.

1. Can the caller choose the session id at launch? Where do sessions live on disk, in what format, and is that format documented?
2. Can past sessions be listed without reading files (a command or protocol call)?
3. What are the commands for new, resume and fork? Which exist? How do you set model, effort and directory?
4. Is there a control protocol or server (JSON-RPC, HTTP, SSE, ACP)? Can the vendor's own terminal UI attach to it, and can a second client answer approvals while it is attached?
5. If it has hooks: which events and handler types, and can a hook answer a permission request?
6. How is a tool-call approval surfaced and answered? How do you know a turn ended, or the session ended?
7. Does it report token usage or rate limits, and how?
8. How can Harnu add instructions (append, replace, none), and does that replace the vendor's own prompt?
9. How can a per-launch MCP server be registered, and does it need a settings file? Can the tool set be restricted for a read-only run?
10. Is there a non-interactive mode with structured output?
11. Is the CLI open source? What is its release cadence? Has it removed a flag or changed a format without notice in the last six months?
12. Does it pin hook trust in a way that Harnu's per-boot hook URL would collide with?
13. Does all of this hold on Windows?

Answer in a PR comment or a discussion and we will turn it into a capability manifest entry.

---

## 12. References

### Vendor documentation

- Copilot CLI hooks configuration: <https://docs.github.com/en/copilot/reference/hooks-configuration> (`http` handlers, `preToolUse` and `permissionRequest` decisions, `COPILOT_HOOK_ALLOW_LOCALHOST`)
- Copilot CLI command reference: <https://docs.github.com/en/copilot/reference/cli-command-reference>, programmatic reference: <https://docs.github.com/en/copilot/reference/copilot-cli-reference/cli-programmatic-reference> (`--available-tools`, `--excluded-tools`, `COPILOT_AUTO_UPDATE`)
- Copilot CLI changelog: <https://github.com/github/copilot-cli/blob/main/changelog.md> (`--session-id=<id>`, `--additional-mcp-config`, `--server` / `--headless` sessions, `--acp`)
- Copilot CLI issue on `--headless --stdio`, reported removed and later retracted: <https://github.com/github/copilot-cli/issues/1606>
- Copilot CLI ACP support in public preview: <https://github.blog/changelog/2026-01-28-acp-support-in-copilot-cli-is-now-in-public-preview/>
- OpenCode 2 migration guide: <https://opencode.ai/v2/docs/migrate-v1>; plugin hook mapping (`permission.ask` to `ctx.permission.hook("evaluate")`) in the OpenCode repository at `services/www/src/docs/content/build/plugins/migrate-v1.mdx`
- OpenCode ACP: <https://opencode.ai/docs/acp/>
- Codex hooks: <https://developers.openai.com/codex/hooks> (hook types `command` and `mcp_tool`, trust model)
- Codex app-server: <https://developers.openai.com/codex/app-server> (JSON-RPC protocol, `experimentalApi`, `codex --remote`)
- Codex configuration reference, under <https://developers.openai.com/codex> (`developer_instructions`, `additional_developer_instructions`, `model_instructions_file`, `mcp_servers`)
- Gemini CLI to Antigravity CLI transition: <https://developers.googleblog.com/an-important-update-transitioning-gemini-cli-to-antigravity-cli/>
- Gemini CLI hooks reference: <https://geminicli.com/docs/hooks/reference/> (`BeforeTool` `decision: "deny"`, exit code 2)
- npm download counts: <https://api.npmjs.org/downloads/range/2026-05-01:2026-05-31/@google/gemini-cli>, last week: <https://api.npmjs.org/downloads/point/last-week/@google/gemini-cli>
- Antigravity CLI repository (README, changelog, issues; no source): <https://github.com/google-antigravity/antigravity-cli>, changelog: <https://github.com/google-antigravity/antigravity-cli/blob/main/CHANGELOG.md>
- Antigravity hooks: <https://antigravity.google/docs/hooks> (events, `PreToolUse` decisions including `auto_approve`, `injectSteps`, load locations)
- Antigravity CLI reference and headless mode: <https://antigravity.google/docs/cli/reference/>, <https://antigravity.google/docs/cli/headless>
- Antigravity permissions, MCP and ACP: <https://antigravity.google/docs/permissions/>, <https://antigravity.google/docs/mcp/>, <https://antigravity.google/docs/cli/acp/>
- Antigravity Remote Control: <https://antigravity.google/docs/remote-control/>

The OpenCode 1 facts in §4 come from probing the installed binary and reading the v1.19.4 source. The OpenCode 2 server, client and permission-event behaviour comes from a reviewer and the migration guide; only the `permission.asked` event was confirmed in v2 source. T543 verifies the rest. If you spot a wrong cell, tell us in a comment and link the source.

### Agent Client Protocol

- v1 overview: <https://agentclientprotocol.com/protocol/v1/overview>
- v1 schema: <https://agentclientprotocol.com/protocol/v1/schema>
- Session setup: <https://agentclientprotocol.com/protocol/v1/session-setup>
- Prompt turn: <https://agentclientprotocol.com/protocol/v1/prompt-turn>
- Tool calls and permission requests: <https://agentclientprotocol.com/protocol/v1/tool-calls#requesting-permission>
- Session config options: <https://agentclientprotocol.com/protocol/v1/session-config-options>
- v2 draft: <https://agentclientprotocol.com/protocol/v2/overview> and migration notes <https://agentclientprotocol.com/protocol/v2/migration>
- v2 draft announcement: <https://agentclientprotocol.com/announcements/acp-v2-draft>
- Client-provided system prompt proposal (Draft): <https://agentclientprotocol.com/rfds/client-system-prompt>
- Agent registry: <https://agentclientprotocol.com/get-started/registry> and <https://cdn.agentclientprotocol.com/registry/v1/latest/registry.json>
- Agents and clients lists: <https://agentclientprotocol.com/get-started/agents>, <https://agentclientprotocol.com/get-started/clients>
- Codex adapter (spawns `codex app-server`): <https://github.com/agentclientprotocol/codex-acp>
- Claude adapter (wraps the Agent SDK, not the TUI): <https://github.com/agentclientprotocol/claude-agent-acp>

### Prior art in multi-agent session managers

- Vibe Kanban (Codex via `app-server`, Copilot via ACP): <https://github.com/BloopAI/vibe-kanban>
- HAPI (mixed per agent; matrix at <https://github.com/tiann/hapi/blob/main/docs/guide/agents.md>): <https://github.com/tiann/hapi>
- Superset (PTY plus hooks): <https://github.com/superset-sh/superset>, <https://docs.superset.sh/add-agent-support>
- Emdash (PTY plus marker-tagged hooks): <https://github.com/generalaction/emdash>

### In this repository

- [ADR-0003](../adr/0003-create-session-ack-means-materialized.md): `create_session` acknowledgement means the session materialized.
- [ADR-0013](../adr/0013-orchestrator-arm-addressing.md): `orchestrator_arm` addressing and the lack of per-session identity in the MCP transport.
- [ADR-0020](../adr/0020-agent-terminals-headless-screen-model.md): agent terminals and the headless screen model.
- [AI forum design](2026-08-01-ai-forum-design.md): the envelope rule (§5 and §8.1) that [§5.15](#515-messaging-across-clients) reuses. Board card T197 carries it as its `spec`.
- [T474 agent terminals spec](T474-agent-terminals/spec.md): house style for specs.
