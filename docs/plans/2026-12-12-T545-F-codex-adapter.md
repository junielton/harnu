# T545 F: Codex CLI as a managed client — Plan

> **Plan only.** No product code lands with this document. Each unit below becomes its own PR and mission step
> when the leader dispatches it. Workers implementing a unit use superpowers:subagent-driven-development or
> superpowers:executing-plans, as the D-track plans say.

**Goal:** Harnu can run Codex CLI as a managed client, up to the bar the D track set for Copilot CLI: an adapter
behind the `experimentalClients` flag, capability hiding, launch from an agent, a card and the "Run with" picker,
settings parity, Scheduler workers where the manifest allows them, cross-client messages, and a reference-fleet
measurement plus a Windows check before the flag is lifted.

**The shape, in one paragraph:** Codex is **server-shaped** (spec §4, "There are two shapes, not one"). The agent
lives behind `codex app-server` (JSON-RPC), and the TUI is one client of it (`codex --remote <addr>`). Harnu runs
the app-server itself, connects to it as a second client, creates the thread itself so it learns the native id
before the TUI exists, and launches the TUI in a PTY attached to that thread. State, approvals, usage and messages
come over the protocol. Hooks are used for one thing only, the orchestrator guard's per-call deny, because the
protocol forwards only the calls that need approval. Every load-bearing part of that paragraph is **unverified**
until the spike (F1) runs; the probes below show only that the surface exists.

**Spec:** `docs/specs/T545-agent-adapter-layer.md` (§4, §5.2 to §5.9, §5.12 to §5.15, §6 items 1 and 3, §8, §9,
§10 items 6, 7, 12), `docs/adr/0028-agent-adapter-seam.md` (§1 to §10). **How the Copilot track was planned:**
`docs/plans/2026-12-09-T545-D1-copilot-adapter.md`, `2026-12-10-T545-D2-D4-client-choice.md`,
`2026-12-10-T545-D5-settings-parity.md`, `2026-12-10-T545-D6-scheduler-provider.md`,
`2026-12-11-T545-D7-cross-client-messaging.md`, `2026-12-11-T545-D8-measure-windows-flag.md`.

**Mission:** `mnt-c26088be` ("Run Copilot, Antigravity and Codex in Harnu"), step `stp-11` ("Plan the Codex
adapter"). The units below become steps the leader adds.

---

## 1. Evidence

Everything this plan states about Codex comes from one of three places, named on each claim: a **probe** run for
this plan, a **doc** read for it, or the spec. Anything else is marked **unverified**.

### 1.1 Probes (Codex CLI 0.174.0, macOS arm64, 2026-12-12)

All probes ran with `HOME` and `CODEX_HOME` pointed at empty directories under the session scratchpad. Nothing was
signed in, no model turn ran, and `~/.codex` was neither read nor written. The CLI is the one on `PATH` (npm
install under nvm).

| #   | Command                                                                                                                                                                                                   | What it showed                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| --- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| P1  | `codex --version`                                                                                                                                                                                         | `codex-cli 0.174.0`. The spec's §4 row was written against 0.163.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| P2  | `codex --help`                                                                                                                                                                                            | `app-server` is listed as **`[experimental]`**. TUI flags: `--remote <ADDR>` (`ws://`, `wss://`, `unix://`, `unix://PATH`), `--remote-auth-token-env`, `-s/--sandbox` (`read-only`, `workspace-write`, `danger-full-access`), `-a/--ask-for-approval` (`on-request`, `never`), `--approve-for-me`, `--dangerously-bypass-approvals-and-sandbox`, **`--dangerously-bypass-hook-trust`**, `--no-daemon` ("Run without the shared background server, even if it is already running"), `-m`, `-C`, `--add-dir`, `-c key=value`. Commands include `resume`, `fork`, `queue`, `archive`, `exec`.                                                                                                                                                                                                                                                                                                                                                                                                 |
| P3  | `codex app-server --help`, `codex help app-server daemon`, `codex remote-control --help`                                                                                                                  | `--listen <URL>`: `stdio://` (default), `unix://`, `unix://PATH`, `ws://IP:PORT`, `off`. WebSocket auth flags (`--ws-auth capability-token\|signed-bearer-token`, `--ws-token-file`). A `daemon` subcommand (`start`, `stop`, `restart`, `version`, …) manages a **local per-user app-server daemon**.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| P4  | `codex features list`                                                                                                                                                                                     | 234 feature flags. Relevant: `hooks` stable/true, **`daemon_auto_start` stable/true**, `tui_app_server` removed/true (the TUI always runs on an app-server), `sqlite` removed/true, `tui_extensions_statusline` experimental/false, `plugin_hooks` removed/false.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| P5  | `codex exec --help`, `codex resume --help`, `codex fork --help`, `codex queue --help`, `codex mcp --help`                                                                                                 | `exec`: `--json`, `--output-schema`, `-o`, `--ephemeral`, `--ignore-user-config`, `--ignore-rules`, `--sandbox`, no tool allowlist flag. `resume` / `fork` take `[SESSION_ID]` and `--remote`. `queue --thread <id> --message <text> [--resume]` queues a message for an existing session.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| P6  | `codex app-server generate-json-schema --out <dir>` and the same with `--experimental`                                                                                                                    | The protocol, as JSON Schema: 39 files stable, 45 with experimental. Stable client requests include `initialize`, `thread/start`, `thread/resume`, `thread/fork`, `thread/list`, `thread/loaded/list`, `thread/read`, `thread/unsubscribe`, `thread/archive`, `turn/start`, `turn/steer`, `turn/interrupt`, `hooks/list`, `model/list`, `config/value/write`, `config/batchWrite`, `account/rateLimits/read`. Stable server requests: `item/commandExecution/requestApproval`, `item/fileChange/requestApproval`, `item/permissions/requestApproval`, `item/tool/requestUserInput`, `mcpServer/elicitation/request` (plus legacy `execCommandApproval`, `applyPatchApproval`). Stable notifications include `thread/started`, `thread/status/changed`, `turn/started`, `turn/completed`, `hook/started`, `hook/completed`, `thread/tokenUsage/updated`, `account/rateLimits/updated`, **`serverRequest/resolved`** (`{ requestId, threadId }`), `error`. `thread/queue/*` is experimental. |
| P7  | Read from the schema bundle                                                                                                                                                                               | `ThreadStartParams` has **no id field** (stable or experimental): `cwd`, `model`, `approvalPolicy`, `approvalsReviewer`, `sandbox`, `developerInstructions`, `baseInstructions`, `config`, `ephemeral`, … `ThreadStatus` is `notLoaded \| idle \| systemError \| active { activeFlags: waitingOnApproval \| waitingOnUserInput }`. A command approval's decision is `accept`, `acceptForSession`, `acceptWithExecpolicyAmendment`, `applyNetworkPolicyAmendment`, `decline` ("The agent will continue the turn") or `cancel` ("The turn will also be immediately interrupted"). Hook events: `preModelRequest`, `postModelRequest`, `preToolUse`, `permissionRequest`, `postToolUse`, `preCompact`, `postCompact`, `sessionStart`, `sessionEnd`, `userPromptSubmit`, `subagentStart`, `subagentStop`, `stop`, `interrupt`. Hook sources include `sessionFlags` and `plugin`; trust status is `managed \| untrusted \| trusted \| modified`.                                                |
| P8  | A stdio JSON-RPC client (Node, `spawn('codex', ['app-server','--listen','stdio://', …])`): `initialize`, `initialized`, `hooks/list`, `thread/start { cwd }`, `thread/list { cwd }`, `thread/loaded/list` | `initialize` answered in **216 ms**, signed out. `thread/start` returned a thread at once, signed out: `id` `01a26b3c-0025-7d63-…` (a UUID; `sessionId` equals `id`), `status: idle`, `path: $CODEX_HOME/sessions/2026/12/12/rollout-2026-12-12T14-10-24-<id>.jsonl`. A `thread/started` notification carried the same thread. **The rollout file was not written** (no turn yet), and `thread/list { cwd }` returned no row for it, while `thread/loaded/list` did. The server also tried to reach the network on its own (a failed Responses WebSocket connect, a plugins clone under `$CODEX_HOME/.tmp`) and created `state_5.sqlite`, `logs_2.sqlite`, `memories_1.sqlite`, `goals_1.sqlite`, `queue_1.sqlite` and `thread-writer-locks/` in `CODEX_HOME`.                                                                                                                                                                                                                             |
| P9  | The same client with `-c 'hooks.PreToolUse=[{matcher="*",hooks=[{type="command",command="/bin/echo A"}]}]'` and variations, then `hooks/list`                                                             | A hook passed with `-c` is accepted, listed with `source: sessionFlags`, and **`trustStatus: untrusted`**. Its `currentHash` is a `sha256:` hash over **the whole entry**: the same command with a different `timeout`, or a different `matcher`, hashes differently; a different command hashes differently. The hash is **deterministic**: the same entry in another order, another folder or another process hashes the same. Default `timeoutSec` is 600. `codex app-server` does not accept `--dangerously-bypass-hook-trust` (it is a TUI and `exec` flag).                                                                                                                                                                                                                                                                                                                                                                                                                          |

The probe scripts and raw outputs stay in the planner's scratchpad; F1 reruns them and commits what it needs.

### 1.2 Docs read for this plan

The two vendor pages the spec cites now redirect (HTTP 308) to the same paths on a new host. Both were read through
the redirect, and both came back partly as a model summary rather than verbatim text, so every point below is a
paraphrase to re-check against the page when the unit that depends on it starts.

- **Codex app-server** (<https://developers.openai.com/codex/app-server> → `learn.chatgpt.com/docs/app-server`) and
  the repository README (<https://github.com/openai/codex/blob/main/codex-rs/app-server/README.md>): the WebSocket
  transport is "experimental and unsupported"; experimental methods need `capabilities.experimentalApi` in
  `initialize`; `thread/list` filters on an exact cwd; `thread/loaded/list` lists threads loaded in memory;
  `thread/unsubscribe` stops a connection's turn and item events; a thread whose last subscriber leaves is unloaded
  after an idle grace period (60 s by default); `codex --remote` attaches the TUI to an app-server. **Not stated:**
  which connections receive an approval request when several are subscribed, what `serverRequest/resolved` means,
  whether a client can choose the thread id, and what the daemon is.
- **Codex hooks** (<https://developers.openai.com/codex/hooks> → `learn.chatgpt.com/docs/hooks`): trust is
  recorded "against the hook's current hash"; new or changed hooks are skipped until trusted, and the user trusts
  them in the TUI's `/hooks`; managed hooks are trusted by policy; `--dangerously-bypass-hook-trust` skips trust
  for one invocation. Handlers `command` and `mcp_tool` run (`prompt` and `agent` are parsed and skipped).
  `PreToolUse` can deny (`hookSpecificOutput.permissionDecision: "deny"`, the legacy `decision: "block"`, or exit
  code 2); `"ask"` is unsupported. `PermissionRequest` can allow or deny
  (`hookSpecificOutput.decision.behavior`) and "doesn't run for commands that don't need approval". Hook input
  carries `session_id`, `transcript_path`, `cwd`, `hook_event_name`, `model`, `tool_name`, `tool_input`.
  **Not stated:** where trust is stored, whether `PreToolUse` fires under `approval_policy = never` or the bypass
  flag, whether a hook inherits Codex's environment, and what a hook that times out or fails does to the call.
- **Codex config reference** (<https://developers.openai.com/codex/config-reference> →
  `learn.chatgpt.com/docs/config-file/config-reference`): `developer_instructions`, `model_instructions_file`
  (replaces the built-in instructions), `mcp_servers.<id>` with `url`, `bearer_token_env_var`, `http_headers`,
  `enabled_tools`, `disabled_tools`; `approval_policy`, `sandbox_mode`, `sqlite_home`, `log_dir`. **Not stated:**
  the rollout directory.

### 1.3 What changed since the spec's Codex row (0.163 → 0.174)

| Spec §4 says (0.163)                                   | 0.174 shows                                                                                                                                                                                                                                                                                                                                                                                                          |
| ------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `app-server` JSON-RPC with a stable/experimental split | Still split per method (P6), but the `app-server` command as a whole is now labelled `[experimental]` in `--help` (P2).                                                                                                                                                                                                                                                                                              |
| `~/.codex/sessions/Y/M/D/rollout-*.jsonl` plus SQLite  | Confirmed (P8): `sessions/<Y>/<M>/<D>/rollout-<timestamp>-<thread id>.jsonl`, written lazily (not before the first turn), and five SQLite files at the root of `CODEX_HOME` (`state_5.sqlite` among them). Both undocumented.                                                                                                                                                                                        |
| No caller-minted session id                            | Confirmed (P7): `thread/start` takes no id. The id is returned by `thread/start` at once, before any turn (P8).                                                                                                                                                                                                                                                                                                      |
| Hook trust is hash-pinned                              | Confirmed and sharpened (P9): the hash covers the whole hook entry, it is deterministic, and hooks passed with `-c` are untrusted like any other.                                                                                                                                                                                                                                                                    |
| (not in the spec)                                      | A per-user **daemon** (`codex app-server daemon`, `daemon_auto_start` on by default, and the TUI's `--no-daemon` "Run without the shared background server, even if it is already running", P2–P4). Read from the flag names, not observed: a plain `codex` in the operator's terminal most likely talks to that shared server, the same situation as OpenCode 2's background service (ADR-0028 §7). F1 confirms it. |

---

## 2. What the seam was only ever exercised by hook-shaped clients

Claude and Copilot both mint their id, answer approvals synchronously in the hook's HTTP reply, and need no
long-lived connection. ADR-0028 drew the interface with OpenCode 2 in view, but the OpenCode adapter was never
built (T543 was a standalone harness), so the server-shaped half of the interface has **types and no caller**.
Read on the integration branch at `927cbdf6`:

| Part of the seam                                                     | State today                                                                                                                                                                                                                                                             | What Codex needs                                                                                                                                                                                                                        |
| -------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `AgentAdapter.answerApproval`                                        | No adapter implements it; nothing calls it. Claude's and Copilot's approvals are answered in the hook reply (`hook-bridge.ts` → `runResolvers` → the HTTP body).                                                                                                        | The Inbox's answer must reach `answerApproval`, asynchronously, and become a JSON-RPC response to the server's request.                                                                                                                 |
| `approval.requested` / `approval.resolved` events                    | Declared in `src/shared/agent-adapter.ts`; **no main-process consumer**. The Inbox is fed only by the hook bridge's responder path. `by: 'provider-ui'` and `by: 'cancelled'` are never emitted by a real adapter.                                                      | A router sink that opens an Inbox row from `approval.requested`, closes it on `approval.resolved`, and maps a late answer to `already-settled`. This is new plumbing in `approval-resolver.ts` / the responder chain, not adapter code. |
| The returned-id path: `router.noteLaunch` and the pre-binding buffer | `noteLaunch` has **no caller** outside tests. Every launch so far mints. `mintsSessionId` defaults to `true` for a provider whose probe has not landed (`adapter-router.ts`), so a returned-id provider launched in the first seconds after boot would skip the buffer. | `agent-launch.ts` calls `noteLaunch` when the manifest says `mintsSessionId: false`; the default for an unprobed provider comes from its static manifest defaults, not `true`.                                                          |
| `AdapterContext`                                                     | `emit`, `dataDir`, `log`, `runFile` (one-shot) and D7's `prompt` port. ADR-0028 §4 says it carries "`runFile`/`spawnChild` for probes"; only `runFile` is there.                                                                                                        | A long-lived child (the app-server) that the spawn runner owns (P11: no adapter imports `child_process`), and a duplex connection to its socket.                                                                                        |
| `launch` returning one `ProcessSpec`                                 | Fits a CLI that is the whole session.                                                                                                                                                                                                                                   | A launch is two-phase: start or reuse the server, create the thread, then return the TUI's spec. The server's own spec has nowhere to go: `LaunchResult` gains a sidecar, or the context gains a server port (D-3).                     |
| `interrupt`, `applyToolPolicy`                                       | Declared, never implemented, never called.                                                                                                                                                                                                                              | `interrupt` maps to `turn/interrupt` (stable). `applyToolPolicy` has no protocol home on Codex (no per-thread rule set like OpenCode's); the guard goes through a hook instead (§5.2).                                                  |
| `release(ref, why)`                                                  | Claude's does nothing; Copilot's only ends its boot watch. "Never stops a server" (ADR §6) was never tested.                                                                                                                                                            | Real work: unsubscribe, and stop the server only if Harnu started it and no other session uses it (D-3).                                                                                                                                |
| `listSessions` / `sessionExists`                                     | Copilot reads `session-state/` from disk.                                                                                                                                                                                                                               | `thread/list` and `thread/read` over the protocol need a running server; a protocol-less fallback would read undocumented rollouts and SQLite (§5.4).                                                                                   |
| Liveness M                                                           | Hook-shaped: from launch to the first hook. Copilot's first event is a lock file.                                                                                                                                                                                       | The first event is `thread/started` on Harnu's own connection, which Harnu itself causes; it proves the server, not the TUI. A second signal is needed for "the TUI is attached" (F5).                                                  |
| `deliverMessage`                                                     | Claude: a socket. Copilot: a guarded paste through a headless screen model (D7), with its composer reader and operator-typing guards.                                                                                                                                   | A protocol call (`turn/start` or `turn/steer`) on Harnu's own connection. No paste and no screen model, if F1 shows the TUI renders a turn another client started.                                                                      |

None of this is a reason to redraw the interface: every row is an implementation the ADR already names. It is the
reason F2 and F3 exist as their own units, and the reason they must be built against a **fake server-shaped
adapter** first, so the plumbing is proven before Codex depends on it.

---

## 3. What reuses the Copilot work as is

- **The flag and the registry:** `experimentalClients` (`experimental-clients.ts`), `adapter-registry.ts`,
  `clients:list` / `ClientInfo`, Settings → Clients turning a client on after a restart (D1 D-1, D2–D4 D-6).
- **Capability hiding:** `capabilityGates()`, `ALL_OFF_MANIFEST`, every reader in the feature-to-capability table,
  and `tests/capability-table-consumers.test.ts`. Codex adds a manifest, not a reader.
- **Dispatch:** `provider` on `create_session`, `submit_manifest` and cards, `CLIENT_DISABLED` /
  `UNKNOWN_PROVIDER` / `CLIENT_NO_MCP` refusals (D3).
- **The picker and the matrix:** "Run with", the "+" client menu, the sidebar glyph, the per-folder default (D4).
  Codex already appears in the menu's "Detected but unsupported" group (D-7 there); it moves to the other groups.
- **The generic settings renderers:** `ClientLaunchForm.vue`, `ClientConfigPane.vue`, `src/shared/client-settings.ts`,
  `stripReserved`, the posture-option shape (D5 D-3). Codex supplies a launch catalog and a config descriptor.
- **The Scheduler's neutral tick:** `TickPlan`, `runHeadless` / `parseHeadlessOutput`, `validateModel`, the refusal
  list (D6).
- **Messaging:** `message_session` → `message-delivery.ts` → `deliverMessage(ref, envelope, body)`, the envelope,
  `message_read` and the `recipient` credential role (D7).
- **The hook endpoint file and the fail-closed constant script:** `hook-endpoint-file.ts` and the bridge's provider
  route `/agent/<provider>/<token>/<event>` (D1 Tasks 7–8), plus the PowerShell twin (D8 D-9). This is exactly the
  "constant command that reads port and token from a file" the spec's §6 item 1 asks for Codex.
- **Measurement and Windows:** the perf suite's provider dimension, `adapterOwner(provider, job)` (P9), the
  Windows CI job and the operator checklist format (D8).
- **The contract and the drift watcher:** `providers/<id>/contract/`, the `provider-drift.yml` job pattern. For
  Codex the surface snapshot is better than a parsed help page: `codex app-server generate-json-schema` is the
  vendor's own machine-readable surface (P6).

---

## 4. What is new for Codex

1. **A JSON-RPC client** over a Unix socket (F1: WebSocket over the socket, not newline-delimited JSON; F2–F4 planning, 2026-12-21: through the `ws` package), with request ids, server
   requests answered later, reconnect, and a filter so streaming deltas (`item/agentMessage/delta`,
   `item/commandExecution/outputDelta`, reasoning deltas) are dropped at the socket and never reach the main
   thread's event fan-out (ADR-0028 §10, the OpenCode stream-filter rule). Codex has no server-side filter that the
   probes found, so the filter is Harnu's, and its cost is measured in F11.
2. **A server Harnu starts and owns** (`codex app-server --listen unix://<userData>/codex/<n>.sock`), never the
   operator's daemon unless they opt in (D-5).
3. **A two-phase launch** (§5.1).
4. **Approvals answered over the protocol** (§5.3), which needs F2's Inbox plumbing.
5. **A hook used only for the guard**, with its trust handled once (§5.2).
6. **A TOML config file** for the config descriptor (`$CODEX_HOME/config.toml`). D5's writer is a JSON span editor.
7. **No exact tool allowlist**, so no `observe` workers (§6, D-9).

---

## 5. The four known problems, head on

### 5.1 Identity: exact binding without a minted id

Codex cannot be minted an id (P7), and directory-plus-time is not acceptable for dispatched sessions (spec §6 item
3). The plan makes Harnu **create the thread itself**:

1. `noteLaunch(codex, harnuSessionId)` (F3), so anything that names a not-yet-bound thread is buffered.
2. `thread/start { cwd, model, approvalPolicy, sandbox, developerInstructions, config }` on Harnu's connection.
   The response carries `thread.id` (P8) → `identity.bound { harnuSessionId, nativeId: thread.id }`. The binding
   comes from Harnu's own request id, one request per row, so two sessions launched in one folder in the same
   second cannot be confused.
3. The TUI's spec is `codex --remote unix://<sock> resume <thread.id>` (P5 shows `resume [SESSION_ID]` takes
   `--remote`).
4. `thread/started` and the hooks' `session_id` (doc: the thread id for a root thread) name the same id, so the
   hook route and the protocol agree on the address `codex:<thread id>`.

**Unverified, and the spike's first check:** that `codex --remote … resume <id>` attaches to a thread that is
**loaded but has no rollout yet** (P8: the rollout is written only at the first turn, and `thread/list` does not
show the thread). If it refuses, the fallbacks in order are: start the thread `ephemeral: false` and send the
operator's first prompt through `turn/start` from Harnu (the TUI resumes after); or let the TUI create the thread
and bind it by a tag Harnu sets at spawn. The tag route needs a field Codex echoes back on `thread/started`:
`serviceName` and `threadSource` on `ThreadStartParams` are candidates, but the TUI would have to pass them, and no
flag for that exists in P2. Directory-plus-time is never a fallback.

The pre-binding buffer (512 events / 30 s) covers notifications that race the `thread/start` response on the same
socket. F3 makes sure it is armed before the request goes out.

### 5.2 Hook trust: a constant entry, trusted once

The spec's §6 item 1 fix holds, with one correction from P9: the hash covers the **whole hook entry**, not only the
command. So "constant" must mean the entry: the event, the matcher, the timeout and the command string are all
fixed values Harnu ships, and nothing per boot, per session or per folder goes into them. The D1 constant script
already reads the bridge's port and token from the endpoint file; for Codex its path comes from an environment
variable the app-server's spec sets (`HARNU_CODEX_ENDPOINT`), and the command string is fixed, for example
`"<userData>/codex/harnu-hook.sh" preToolUse`. `<userData>` is stable per install, so the hash is stable per
install.

How the entry reaches Codex: `-c hooks.PreToolUse=[…]` on the app-server Harnu starts (P9: accepted, listed as
`sessionFlags`). Nothing is written to `~/.codex/config.toml` or `hooks.json`, so the operator's own `codex` never
runs Harnu's hook.

What trust still costs: P9 shows a session-flag hook is `untrusted` until the operator trusts it, once, in the
TUI's `/hooks`. After that, the hash never changes, so no re-approval after a restart, which is the problem the
spec named. **Unverified:** where Codex stores the trust record (presumably under `CODEX_HOME`), and whether a
trusted session-flag entry stays trusted across processes. F1 checks both in a scratch home.

What Harnu will not do (D-6): write the trust record itself (it would be editing `~/.codex` and taking a security
decision for the operator), or pass `--dangerously-bypass-hook-trust` (it would also run any untrusted hook a
repository ships in `.codex/hooks.json`). Until the entry is trusted, the guard is "not enforced" for Codex rows
and `toolCallGate` reads `none` for them; Settings → Clients says "Trust Harnu's hook once in Codex's /hooks".

Only `PreToolUse` is installed, and only for the guard. Approvals do not use `PermissionRequest` (§5.3).

**As built (F6, 0.180.0):** the entry goes in each thread's `config`, not on the command line; its command is
`/bin/sh '<userData>/codex/harnu-hook.sh' preToolUse`; the script denies by exit code 2. The matcher is `apply_patch`: a
promoted Codex session gets the access a promoted Claude session has, whose guard sees only the edit tools (the
operator's decision, 2026-12-31). Shell commands and MCP tools are not judged, so the hook does not run for them. Both
unverified points above hold, but for `write_stdin`, which runs no hook. See `docs/studies/T545-F6-codex-guard.md`.

**Also unverified, and blocking `toolCallGate: per-call`:** that `PreToolUse` fires for every call (shell,
`apply_patch`, MCP) under `approval_policy = never` and `danger-full-access`, and what Codex does when the hook
times out or exits non-zero. Copilot let a timed-out hook's call run (D1 Global Constraints); Codex's default hook
timeout is 600 s (P9). If a failing hook does not deny, the script's own 10 s curl limit plus an explicit deny
output on failure is the guard, as for Copilot.

### 5.3 Approvals: over the app-server, not hooks

| Criterion                                 | Answer over the app-server                                                                                                                                      | Answer through `PermissionRequest` hooks                                                                       |
| ----------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| Trust prompt                              | None: Harnu is a protocol client.                                                                                                                               | One more hook entry to trust (P9).                                                                             |
| What Harnu can answer                     | `accept`, `acceptForSession`, `decline` (turn goes on), `cancel` (turn interrupted) (P7). Maps to `allow-once`, `allow-always`, `deny`; `cancel` is never sent. | `allow` / `deny` only (doc).                                                                                   |
| Answered in the TUI while in the Inbox    | `serverRequest/resolved { requestId, threadId }` exists (P6), so `approval.resolved { by: 'provider-ui' }` is possible. Its exact meaning is not documented.    | The hook is synchronous; the TUI's own prompt does not show while the hook decides. No race, no shared prompt. |
| Covers file edits and permission requests | `item/fileChange/requestApproval` and `item/permissions/requestApproval` are separate server requests (P6).                                                     | `PermissionRequest` covers what needs approval (doc).                                                          |
| Covers every call (guard)                 | No: only calls the policy sends for approval.                                                                                                                   | No: `PermissionRequest` "doesn't run for commands that don't need approval" (doc). `PreToolUse` is the guard.  |
| Load-bearing unknown                      | **Whether Harnu's connection receives a request raised by a turn the TUI started.** Not stated in the docs (§1.2).                                              | Whether a hook inherits Codex's environment (not stated), needed for the endpoint path.                        |

**Recommendation (D-4):** answer approvals over the app-server, because it needs no trust, carries richer answers
and is the honest server shape. It is conditional on one fact, F1 check S3: a request raised by a TUI-started turn
reaches Harnu's connection, Harnu's answer settles it, and the TUI drops its prompt. Codex is open source, so the
spike reads the routing code in `codex-rs/app-server` before it runs the check, and cites the file. If S3 fails,
approvals move to a `PermissionRequest` hook on the same constant-entry rule as §5.2, `answersApprovals` keeps
meaning "out of band", and F2's Inbox plumbing is still needed for `provider-ui` resolutions only if any remain.

### 5.4 Sessions on disk

The rollouts (`sessions/Y/M/D/rollout-*.jsonl`) and the SQLite files are undocumented (P8, §1.2). The adapter
**never reads them**. Listing goes through `thread/list { cwd, cursor, limit }` (stable, cwd filter documented),
and existence through `thread/read`. Both need a running server, so the adapter keeps one connection for listing
even when no Codex session is live (D-3 decides whether that is a long-lived server or one started per listing
pass). The cost rule (§5.12) still binds: listing is incremental by `cursor`, on the same 30 s timer as Copilot.

Two consequences, both named in the docs the unit writes: a thread with no turn yet is not listed (P8), so a
freshly launched Codex row comes from the binding, not from the listing; and sessions the operator runs in their
own terminal live on their daemon (P4), so their **history** shows in "Active elsewhere" (same `CODEX_HOME`) but
their **live state** reads `unknown` (D-7).

---

## 6. Capability map

### 6.1 The manifest (ADR-0028 §9)

"Gate" means the flag starts off and a later unit or a check turns it on.

| Flag                    | Codex declares                                   | Basis                                                                                                                                                                                                        |
| ----------------------- | ------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `mintsSessionId`        | `false`                                          | P7: no id on `thread/start`. Binding is exact through Harnu's own `thread/start` (§5.1).                                                                                                                     |
| `resume`                | `true` after F5                                  | `thread/resume` stable (P6), `codex resume <id> --remote` (P5). TUI attach to a Harnu-created thread **unverified** (F1 S1).                                                                                 |
| `fork`                  | gate: `false` until F5 tests it                  | `thread/fork` stable (P6), `codex fork [SESSION_ID]` (P5). Never exercised.                                                                                                                                  |
| `transcriptTruth`       | `false`                                          | `thread/read` gives `notLoaded` for a thread not in memory (P7), so state after a restart is not known; rollouts are undocumented (§5.4).                                                                    |
| `usage`                 | `live` after F5                                  | `thread/tokenUsage/updated` stable (P6). Scope (`turn` or `session`) **unverified**; needs a signed-in turn.                                                                                                 |
| `toolRestriction`       | `sandbox`                                        | `--sandbox read-only` (P2), `sandbox` on `thread/start` (P7). `enabled_tools` exists only per MCP server (doc). No built-in tool allowlist found.                                                            |
| `toolRestrictionExact`  | `false`                                          | Follows from the row above.                                                                                                                                                                                  |
| `toolCallGate`          | `none`; `per-call` after F6 if F1 S5 passes      | Through `PreToolUse` (doc: can deny). Whether it fires for every call under every policy is **unverified** (§5.2). The protocol has no rule set to make it `rules`.                                          |
| `instructionInjection`  | `append` after F5                                | `developerInstructions` on `thread/start` (P7), `developer_instructions` config (doc). `baseInstructions` and `model_instructions_file` replace the vendor prompt and are not used. Effect **unverified**.   |
| `mcpRegistration`       | `launch` after F5                                | `mcp_servers.<id>.url` + `bearer_token_env_var` (doc), passed with `-c` on Harnu's server. Per-session scoping depends on D-3 (F1 S6).                                                                       |
| `headless`              | `true` (F9)                                      | `codex exec --json` (P5), read by `headless-output.ts`. No path starts a run.                                                                                                                                |
| `answersApprovals`      | `true` after F5 if F1 S3 passes                  | §5.3.                                                                                                                                                                                                        |
| `externalSessions`      | `all` (history) — see D-7                        | `thread/list` on the operator's `CODEX_HOME` lists every materialized thread (P8, doc). Live events only for threads on Harnu's server.                                                                      |
| `receivesMessages`      | `false`; `true` after F10                        | `turn/start` / `turn/steer` (P6) plus `message_read` through Harnu's MCP. TUI rendering of a turn another client started **unverified** (F1 S9).                                                             |
| `subagents`             | `none` until checked                             | `parentThreadId` on a thread (P8) and `subagentStart` / `subagentStop` hook events (P7) suggest `children`; not exercised.                                                                                   |
| `liveness.firstEventMs` | 5 000, measured in F5 (was 10 000)               | The first event is the answer to Harnu's own `thread/start` or `thread/resume`; `initialize` took 216 ms signed out (P8). Measured in F5: three times the slowest of ten launches, rounded up (ADR-0028 §5). |
| `launch.models`         | `free-text` with `validateModel`; a list is D-10 | `model/list` is stable (P6) but probably needs sign-in (**unverified**), which a per-version probe cannot assume.                                                                                            |
| `launch.effort`         | `true`                                           | `reasoningEffort` on the thread (P8 response).                                                                                                                                                               |
| `launch.postures`       | `ask`, `read-only`, `bypass`; `auto` is D-11     | `ask` = `on-request` + `workspace-write`; `read-only` = sandbox `read-only`; `bypass` = `never` + `danger-full-access` (P2, P7). No `accept-edits` or `plan` equivalent found.                               |
| `extensions`            | `[]`                                             | The companion mod, bundled skills and mods audit are Claude-only; Codex's status-line extension is experimental and off (P4).                                                                                |

**F1 (2026-12-14), what the spike changed in the rows above:** `resume`: the TUI attaches to a Harnu-created thread only after `thread/name/set` (S1, pass with a fix). `usage`: `thread/tokenUsage/updated` arrives once per model response; `last` is that response and `total` is cumulative for the thread (S7). `toolCallGate`: `PreToolUse` fired and denied shell, `apply_patch` and MCP calls under `never` + `danger-full-access` (S5), so `per-call` after F6 holds. `answersApprovals`: S3 passed; a request goes to every subscribed connection and the first answer wins. `receivesMessages`: a `turn/start` from Harnu renders in the attached TUI (S9).

**F2–F4 planning, 2026-12-21:** F4 ships these defaults with every gated capability off, including `toolRestriction: 'none'`, `externalSessions: 'none'`, `launch.effort: false` and `launch.postures: []`, because the manifest claims nothing that is not wired (the D1 rule). F5 turns on what it wires.

### 6.2 The feature-to-capability table (ADR-0028 §8)

| Feature                                                | For Codex                                 | Evidence                                                                                                                         |
| ------------------------------------------------------ | ----------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| Fork menu item, fork from a card                       | Hidden until F5 proves `thread/fork`      | P5, P6; unverified.                                                                                                              |
| Hibernation (park and wake), resume after restart      | Resume supported after F5; parking hidden | Resume: P5/P6. Parking, as for Copilot (D2–D4 D-3), waits for a measured wake path; F5 measures it but does not turn parking on. |
| Task-state dot after a restart, before any live event  | `unknown`                                 | `transcriptTruth: false` (§6.1).                                                                                                 |
| "No signal" deadline                                   | Supported                                 | `liveness.firstEventMs`, plus F5's "TUI attached" signal.                                                                        |
| Approval Inbox                                         | Supported after F2 + F5, if F1 S3 passes  | §5.3.                                                                                                                            |
| `orchestrator_arm`, the orchestrator guard             | Hidden until F6 and the operator's trust  | §5.2; `toolCallGate` `none` until then.                                                                                          |
| Sentinel auto-deny                                     | Hidden until F6 (needs `per-call`)        | §5.2.                                                                                                                            |
| `observe` Scheduler worker                             | **Not possible** (refused)                | No exact allowlist (§6.1). D-9.                                                                                                  |
| `act` Scheduler worker                                 | Refused                                   | Spec §10 item 12: Claude only.                                                                                                   |
| Usage panels, footer cost and context                  | Supported after F5                        | `thread/tokenUsage/updated` (P6); rate limits from `account/rateLimits/updated` into `telemetry.updated`.                        |
| Per-model usage history, plan cockpit                  | Hidden                                    | `usage: live`, never `history`, for every non-Claude client.                                                                     |
| "Active elsewhere" zone                                | Supported (history; live state `unknown`) | §5.4, D-7.                                                                                                                       |
| `message_session`, `deliverMessage`                    | Refused with the reason until F10         | §6.1 `receivesMessages`.                                                                                                         |
| Harnu's environment doc in the session                 | Supported after F5                        | `developerInstructions` (P7).                                                                                                    |
| Harnu's MCP verbs inside the session                   | Supported after F5                        | `mcp_servers` (doc); scoping per D-3.                                                                                            |
| Subagent children under a row                          | Hidden                                    | `subagents: none` until checked.                                                                                                 |
| Model and effort fields in the launch form             | Supported (model free text, effort shown) | §6.1.                                                                                                                            |
| Permission posture field                               | `ask`, `read-only`, `bypass` shown        | §6.1; D-11 for `auto`.                                                                                                           |
| Companion mod, bundled skills, mods audit, status line | Hidden                                    | `extensions: []`.                                                                                                                |
| Config tab                                             | Supported after F8, read-only until D-8   | `config.toml` (doc), `config/value/write` (P6).                                                                                  |

---

## 7. Units

1 unit = 1 PR = 1 mission step. Sizes are estimates for one worker, not measurements, and assume the D-track code
as it stands at `927cbdf6`.

### F1 — Spike: app-server approvals, identity binding and hook trust (no adapter code)

**Do I agree it comes first? Yes, with a wider scope.** The plan rests on four facts nobody has observed: the TUI
attaches to a thread Harnu created (S1), Harnu's connection receives approvals from a TUI-started turn (S3), a
constant hook entry stays trusted across restarts (S4) and fires for every call (S5), and per-session MCP and hooks
can be scoped (S6). Each one flips a design choice, and S6 decides whether there is one server or one per session,
which shapes F3. Building F2 to F5 first would build on guesses. The brief asks for approvals and identity; the
spike must also settle S4 to S6, or F3 and F6 inherit the same uncertainty.

Shape: as T543 did, a standalone harness under `evals/t545-codex/` (Node, async I/O only), not main-process code,
with an isolated `CODEX_HOME` and `HOME`, the vendor TUI in a `tmux` PTY, and Harnu played by the harness as a
second client on a Unix socket. Model access per D-1. Write-up: `docs/studies/T545-F1-codex-app-server-spike.md`.

Checks, pass/fail each, with the endpoints and payloads used:

- **S1** `thread/start` from the harness, then `codex --remote unix://… resume <id>` attaches to that thread before
  any turn; the TUI's first prompt runs on that thread id.
- **S2** Identity: `identity.bound` from the `thread/start` response; a notification that arrives before the
  response is buffered and replayed; a hook's `session_id` equals the thread id.
- **S3** A command approval raised by a turn the TUI started reaches the harness; the harness answers `accept` →
  the command runs and the TUI drops its prompt; `decline` → the turn goes on without it; answered in the TUI
  instead → the harness sees `serverRequest/resolved` and maps it to `by: 'provider-ui'`, and a late answer is
  rejected (mapped to `already-settled`). The same for `item/fileChange/requestApproval`. The routing code is read
  and cited first.
- **S4** A session-flag `PreToolUse` entry, trusted once in `/hooks`, is still `trusted` after the app-server and
  the TUI restart; where the trust record is written (file and key) is recorded.
- **S5** That hook fires and its deny blocks a shell call, an `apply_patch` edit and an MCP call under
  `approvalPolicy: never` with `danger-full-access`; a hook that exits non-zero, prints nothing or outlives its
  `timeoutSec` either blocks the call or lets it run, recorded per case.
- **S6** `thread/start`'s `config` field (or `-c` per process) scopes `mcp_servers` and `hooks` to one thread; two
  threads on one server with different MCP credentials each see only their own.
- **S7** Turn events drive a task-state fold (`turn/started`, `thread/status/changed`, `turn/completed`,
  `waitingOnApproval`); `thread/tokenUsage/updated` scope (turn or session) is recorded.
- **S8** Park and resume: stop the TUI (and the server, if per session), start again, `thread/resume` restores
  history; a second thread on a shared server is unaffected.
- **S9** A `turn/start` the harness sends on an idle thread shows in the attached TUI as a user turn.
- **S10** Cost: server cold start to `initialize`, RSS of one idle server, notifications per second while a turn
  streams, and how many of them survive the delta filter.

**Acceptance criteria:**

- The study names a pass or fail for each of S1 to S10, with the payload or log line that shows it.
- The study states which design branch each failed check forces (D-3, D-4, §5.1 fallbacks, §5.2).
- No file under the operator's `~/.codex` changed during the spike (mtime check, as A4 did).

**Size:** 1 to 1.5 weeks. **Depends on:** D-1. **Parallel with:** nothing; it gates F2 to F11.

### F2 — The Inbox from adapter events

Provider-neutral, tested against a fake server-shaped adapter. A router sink opens an Inbox row from
`approval.requested` (with `options`), closes it on `approval.resolved` (every `by`), routes the operator's answer
to `answerApproval`, and maps `already-settled` and `expired`. F2–F4 planning, 2026-12-21: the sentence saying Shadow mode, the
responder ramp and Sentinel see these rows is dropped, because none of the three is in the merged code. Event rows
have no Harnu timeout and offer Allow and Deny only. Detailed plan:
[`2026-12-21-T545-F2-inbox-adapter-events.md`](2026-12-21-T545-F2-inbox-adapter-events.md). Claude and Copilot keep their hook path untouched.

**Acceptance criteria:**

- A fake adapter's `approval.requested` shows an Inbox row, and the operator's Allow reaches its `answerApproval`
  with `allow-once`.
- `approval.resolved { by: 'provider-ui' }` removes the row; a late answer returns `already-settled` and no error.
- `session.ended` or `approval.resolved { by: 'cancelled' }` clears every pending row of that session.
- The Claude and Copilot bridge tests and the golden corpus snapshots pass unchanged.

**Size:** about 1 week. **Depends on:** F1 (S3 decides whether it is needed in full; F1: S3 passed, so it is). **Parallel with:** F3, F4.

### F3 — The returned-id launch and a server port on the seam

Provider-neutral, against the same fake. `AdapterContext` gains a server port owned by the spawn runner (start a
long-lived child, connect to its Unix socket, close), in the form D-3 picks. `agent-launch.ts` calls `noteLaunch`
before a returned-id launch; the router's default for an unprobed provider comes from its static manifest. `release`
stops a server only under ADR §6's rules. ADR-0028 §4 is amended in the same PR (the port, the two-phase launch). F2–F4 planning, 2026-12-21: the `noteLaunch`
and static-manifest parts already merged with E1 (Antigravity), so F3 keeps one regression test for them. D-3 stays
(a) after F1 (82 MB idle per server). The server child runs outside the spawn runner's lanes (`spawnChild`), so the
port keeps its own count of live servers (`servers()`) in place of lane accounting. Detailed plan:
[`2026-12-21-T545-F3-server-port.md`](2026-12-21-T545-F3-server-port.md).

**Acceptance criteria:**

- A fake returned-id launch emits `identity.bound` from its own handshake, and an event that raced it is replayed in
  order, with zero drops.
- With no probe landed yet, a provider whose static manifest says `mintsSessionId: false` is buffered, not routed
  bare.
- No file under `src/main/providers/` imports `child_process` (the existing test), and the server child shows in the
  server port's count of live servers (F2–F4 planning, 2026-12-21: not lane accounting).
- `release(ref, 'park')` on one of two sessions sharing a fake server leaves the server running.

**Size:** 1 to 1.5 weeks. **Depends on:** F1 (S6, D-3). **Parallel with:** F2, F4.

### F4 — Codex contract, probe and protocol client

`src/main/providers/codex/`: provider id, `codexHome()` (path arithmetic only), the CLI probe (version, help,
cached per version), the contract directory with the **generated JSON Schema (stable only) as the surface
snapshot**, declared usage (the methods, notifications, server requests, flags and hook events the adapter uses),
a `provider-drift.yml` job for `@openai/codex@latest`, and the JSON-RPC client (framing, ids, server requests,
reconnect, delta filter) tested against recorded F1 transcripts. Static manifest defaults per §6.1, all gated
capabilities off. Registered behind the flag; launches nothing. F1: the app-server speaks WebSocket over the Unix
socket. F2–F4 planning, 2026-12-21: the client uses the `ws` package, and its tests add a hand-written delta fixture,
because the F1 transcripts hold no delta. Detailed plan:
[`2026-12-21-T545-F4-codex-contract-client.md`](2026-12-21-T545-F4-codex-contract-client.md).

**Acceptance criteria:**

- The contract test fails when a declared method, notification or server request is removed from the schema
  snapshot.
- The probe runs the CLI at most once per installed version, and a version outside the tested range reads
  `withinTestedRange: false`.
- The client parses every message of the committed F1 transcripts, and delta notifications never reach the event
  callback.
- With the flag off, the registry builds no Codex adapter and nothing is spawned.

**Size:** about 1 week. **Depends on:** F1. **Parallel with:** F2, F3.

### F5 — Launch, identity, state, approvals and listing

The adapter proper: the two-phase launch (§5.1), `resume`, `fork` (if S1/S8 allow), the state fold from
notifications, usage and rate limits as `turn.completed` / `telemetry.updated`, `answerApproval` (§5.3),
`interrupt` (`turn/interrupt`), `listSessions` (`thread/list`) and `sessionExists` (`thread/read`), `release`,
`developerInstructions` and Harnu's MCP server. The "TUI attached" liveness signal. Liveness M measured (ten cold
launches, ADR-0028 §5 rule). Live end-to-end check in an isolated instance, as D1 Task 10 did.

**Acceptance criteria:**

- A Codex session started from Harnu shows one row bound to its thread id, and two sessions started in one folder
  within one second each bind to their own thread.
- An approval from that session shows in the Inbox; Allow runs the command, Deny does not, and an answer given in
  the TUI clears the Inbox row.
- The task-state dot moves working → needs-input → idle across one turn, and the footer shows the turn's tokens.
- Nothing under the operator's `CODEX_HOME` is written by a test, and the live check used a scratch one.

**Requirements added by the checks of F2, F4 and BUG-24** (2026-12-27; the operator approved moving the first two here when
F2 merged with "Ending or cancelling a session clears its pending rows" not fully met). Nothing but the operator's
click may ever allow a request.

- **Late request** (closed by F5 pull request 1). A request the old process raises after its row was bound to another
  session, before or after that process exits, leaves no row that Allow can answer. #706 (BUG-24) had already closed it
  before the exit for a request that names the old session's native id; after the exit, every way of naming the session
  still left a row.
- **Lost cancel** (closed by F5 pull request 1). After a re-key, a cancel (or a new request) reaches the Inbox even
  while another session of the same client is starting. The router held events that name only a native id, then dropped
  them after 30 s (`shouldBuffer`, `src/main/adapter-router.ts`). It now routes at once every event of a session Harnu
  already knew.
- **Failed resume during an exit** (closed by F5 pull request 1). When a process exits while a resume of the same
  session is in flight, and that resume then fails, no old Inbox row stays that Allow can answer. Two rare orders left
  one (R2-2 in the second check of BUG-24). Neither was found reachable through the app.
- An open approval is dropped when the connection to the Codex server is lost or reconnects.
- The caller can tell when the client dropped an answer as stale; today it cannot.
- The launch does not rely on `-c` / `--config` without checking it: Codex 0.180.0's help marks it Deprecated.
- **Failed launch** (closed by F5 pull request 1). A failed launch's own early request leaves no Inbox row that Allow
  can answer, also with a shared server.
- **Two launches of one row in flight** (closed by F5 pull request 1). When one fails after it got its id, the row
  stays bound to the running session, which keeps its pending rows.

**F5 planning, 2026-12-29:** four pull requests, in order. Harnu's settings go through `thread/start`'s `config`, not
`-c`. Detailed plan: [`2026-12-29-T545-F5-codex-sessions.md`](2026-12-29-T545-F5-codex-sessions.md).

**Size:** 2 to 3 weeks. **Depends on:** F2, F3, F4.

### F6 — The guard on Codex: a trusted constant hook

Harnu's `PreToolUse` entry on its app-server (§5.2), the Codex variant of the constant script reading the endpoint
file, the bridge's provider route for `codex`, trust detection through `hooks/list` (`trustStatus`), and
`toolCallGate` turning `per-call` per session only while the entry is `trusted`. Settings → Clients and the row's
limits line say "Trust Harnu's hook once in Codex's /hooks" while it is not. Conditional on F1 S5; if S5 fails,
this unit ships only the "not enforced" state and the guard stays hidden.

**Acceptance criteria:**

- With the entry trusted, an armed Codex session's write outside `.harnu/` is denied before it runs, under
  `approvalPolicy: never`.
- With the entry untrusted, `orchestrator_arm` on a Codex session is refused with the reason, and the menu item is
  hidden.
- Restarting Harnu and Codex does not turn a trusted entry back to untrusted (the entry's hash is unchanged).
- With Harnu's bridge down, a gated call is denied within the script's limit, never allowed.

**Size:** about 1 week. **Depends on:** F5. **Parallel with:** F7, F9, F10.

### F7 — Codex in hiding, dispatch and the picker

Data, mostly: `ClientStatics` (display name, install command, resume template `codex resume {id}`), the manifest
reaching the renderer, Codex moving from "Detected but unsupported" to the supported groups of the "+" menu, the
"Run with" chip, `provider: 'codex'` through `create_session`, `submit_manifest` and cards, and the matrix row.
`docs/harnu-features.md` names `codex:<id>` and bumps its marker; `docs/user/` gets the Codex section.

**Acceptance criteria:**

- `create_session({ provider: 'codex' })` with the flag off is refused `CLIENT_DISABLED` and starts nothing.
- A Codex row offers no "Promote to orchestrator" (until F6) and no subagents, and its dot reads `unknown`
  after a restart. (This said "no fork" too. F5 built fork, so the row keeps it.)
- Settings → Clients' matrix row for Codex matches its manifest, cell for cell (generated, as for Copilot).

**Size:** 3 to 5 days. **Depends on:** F5. **Parallel with:** F6, F9, F10.

### F8 — Settings parity for Codex

A launch catalog ("Codex CLI options": `--add-dir`, `--search`, `-p/--profile`, `--no-alt-screen`, `-c` as a
key/value list; every flag added to the contract's declared usage) and reserved flags (`--remote`,
`--remote-auth-token-env`, `resume`, `fork`, `--dangerously-bypass-hook-trust`, `--no-daemon`, `-C/--cd`,
`--help`, `--version`). A config descriptor for `$CODEX_HOME/config.toml` with known keys (`model`,
`model_reasoning_effort`, `approval_policy`, `sandbox_mode`, `developer_instructions`, `history.persistence`, …;
names checked against the config reference when the unit starts). The writer per D-8.

**Acceptance criteria:**

- A Claude-only and a Claude-plus-Copilot install render every touched screen byte for byte as before (D5's
  characterization tests pass unedited).
- A saved Codex launch option the catalog no longer lists never reaches argv.
- A config edit changes only the edited key's bytes in `config.toml`, comments included, or the pane is read-only
  with the reason.

**Size:** about 1 week. **Depends on:** F7. **Parallel with:** F6, F9, F10.

### F9 — Codex in the Scheduler (refusals and headless)

`runHeadless` (`codex exec --json --ephemeral …`) and `parseHeadlessOutput`, written to a captured fixture, so the
seam is complete; `validateModel` for Codex. Every worker mode is refused for Codex today: `observe` with
`OBSERVE_NOT_SUPPORTED` (no exact allowlist), `act` with `ACT_NOT_SUPPORTED`. The Automations screen and
`docs/user/scheduler.md` say why.

**Acceptance criteria:**

- `create_worker({ provider: 'codex', mode: 'observe' })` is refused `OBSERVE_NOT_SUPPORTED`, and the store is
  unchanged.
- The headless parser reads the committed `exec --json` fixture into a `HeadlessResult` with its turns and usage.

**As built, 2026-12-31:** the refusals also cover `create_automation` and `update_automation`, which came after
this plan, and the guide is `docs/user/automations.md` (`scheduler.md` only points there). Without its git check a
run needs `--skip-git-repo-check`. `--sandbox read-only` alone is not read-only: an `allow` rule of the operator
runs its command outside the sandbox, so a run also gets `--ignore-rules` and `--approvals-reviewer user`
(`evals/t545-codex/headless.mjs`, H4). 0.180.0 prints the same events and fields as the 0.174.0 recording.

**Size:** 2 to 3 days. **Depends on:** F5, and a signed-in fixture capture (D-1). **Parallel with:** F6, F7, F10.

### F10 — Messages to a Codex session

`deliverMessage` sends the envelope line (D7's text, built by the adapter) with `turn/start` on an idle thread, and
queues it otherwise through D7's queue; the body is read with `message_read` through the session's `recipient`
credential (D7 D-3), which needs F5's MCP registration. No paste and no screen model, if F1 S9 passed; otherwise
this unit reuses D7's guarded paste and D-12 decides.

**Acceptance criteria:**

- `message_session` to an idle Codex session Harnu spawned answers `delivered`, and the TUI shows the envelope line
  as a user turn.
- A busy Codex recipient answers `queued` with `waitingFor`, and the line is sent on its next `idle`.
- The body's bytes never appear in what is sent to the thread (the existing D7 test, run for Codex).

**Size:** 3 to 5 days. **Depends on:** F5 (and F1 S9). **Parallel with:** F6, F7, F9.

### F11 — Measurement, Windows, and lifting the flag

As D8: the perf suite gains a Codex dimension (sessions listed through a fake server, events per second through
the delta filter); `adapter:codex.*` owners; a live run with five Codex sessions; the Windows reading (CLI lookup,
the socket transport on Windows, the PowerShell script for the hook) and an operator checklist; the flag lifted in
a separate PR on the operator's decision.

**Acceptance criteria:**

- The committed report shows zero stalls of 50 ms or more owned by `adapter:codex.*` in the live run.
- Claude's perf counters are equal to the baseline with Codex on.
- The Windows checklist names the transport that was verified on a real Windows machine, or Codex keeps its
  Experimental badge on Windows.

**Size:** 1 to 1.5 weeks. **Depends on:** F5 to F10.

---

## 8. Order and parallelism

```
F1 spike ──┬── F2 Inbox from events ──┐
           ├── F3 returned-id + port ─┼── F5 adapter ──┬── F6 guard
           └── F4 contract + client ──┘                ├── F7 hiding/dispatch/picker ── F8 settings
                                                       ├── F9 scheduler
                                                       └── F10 messages
                                                                   all ── F11 measure, Windows, flag
```

- F2, F3 and F4 run in parallel after F1. F2 and F3 are provider-neutral and could serve a future OpenCode adapter.
- F6, F7, F9 and F10 run in parallel after F5. F8 follows F7.
- Rough total: 9 to 13 worker-weeks, about 5 to 7 calendar weeks with three workers in parallel. Not measured.

---

## 9. Risks

| Risk                                         | Detail                                                                                                                                      | Mitigation                                                                                                                                                     |
| -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `app-server` is labelled experimental (P2)   | The whole command, not only some methods, is marked `[experimental]` in 0.174; the WebSocket transport is "unsupported" (doc).              | Use only stable methods (the schema without `--experimental`) and the Unix socket. Pin the tested version; the drift watcher diffs the generated schema daily. |
| Release cadence                              | 1 to 2 stable releases a week plus daily alphas (spec §9).                                                                                  | Probed manifest, contract test on the schema, read-only out of range (§5.11).                                                                                  |
| Two servers on one `CODEX_HOME`              | The operator's daemon and Harnu's server would share the SQLite files (P8). `thread-writer-locks/` suggests this is expected; not verified. | F1 runs both at once in a scratch home and records any lock error. D-5 keeps the operator's daemon untouched.                                                  |
| Approval fan-out is undocumented             | If only the turn's starter gets approvals, the protocol route fails (§5.3).                                                                 | F1 S3 reads the source and tests it; the hook route is the planned fallback.                                                                                   |
| Hook timeout or failure may let the call run | Default `timeoutSec` 600 (P9); failure behaviour unknown (§1.2).                                                                            | F1 S5; the script's own short limit and an explicit deny on failure.                                                                                           |
| Event volume on the main thread              | A streaming turn sends many deltas per second, and Codex has no server-side filter that the probes found.                                   | Filter at the socket (F4), measure in F1 S10 and F11 against P1.                                                                                               |
| Server memory per session                    | If D-3 picks one server per session, 15 live sessions mean 15 servers.                                                                      | F1 S10 measures RSS; D-3 weighs it.                                                                                                                            |
| The server reaches the network by itself     | P8: a Responses WebSocket connect and a plugins clone on `thread/start`, signed out.                                                        | Named in the user docs; nothing Harnu adds. Counted in F11's live run.                                                                                         |
| A fresh thread is invisible to `thread/list` | No rollout before the first turn (P8).                                                                                                      | The row comes from the binding (§5.4); F5 tests a session that never gets a prompt.                                                                            |
| Windows                                      | Unix sockets on Windows and the Codex binary lookup are unverified.                                                                         | F11, D-12. The flag stays on Windows until the checklist passes (D8 D-14 pattern).                                                                             |

---

## 10. Open decisions

**Resolved.** The operator approved the plan on 2026-12-12 and accepted every recommendation below (D-1 to D-13). The units are written to them. A decision that depends on a spike check (D-3, D-4, D-8) takes its fallback if that check fails.

**F1 (2026-12-14):** every spike check passed (S10 was a measurement), so no fallback was taken: D-3 stays (a) at 82 MB idle per server, D-4 stays (a), and D-8 is tested in F8. **F2–F4 planning, 2026-12-21, the operator's answers:** F2 is event-fed Inbox rows with Allow and Deny only; F3 builds the server port and drops the returned-id work E1 already merged; F4 adds the `ws` package; this plan is edited in the same PR as the three unit plans.

| #    | Decision                                               | Options                                                                                                                                                                                                                                                                   | Recommendation                                                                                                                                                                                                                                                                                       |
| ---- | ------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| D-1  | How the spike and the fixture captures get model turns | (a) The operator signs a scratch `CODEX_HOME` in (`codex login`), and the spike runs real turns on their account. (b) A local mock model through a custom `model_providers` entry, as T543 did. (c) Both.                                                                 | **(c).** A mock for S1 to S6 and S8 to S10, which need no real model and cost nothing; one signed-in session, run or supervised by the operator, for S7's usage scope and F9's `exec --json` fixture. Whether Codex accepts a mock provider for the Responses API is itself unverified; if not, (a). |
| D-2  | Spike first                                            | (a) Spike, then seam work. (b) Start F2 to F4 in parallel with the spike.                                                                                                                                                                                                 | **(a)**, with the wider scope in F1. F4's protocol client could start alongside, but it needs F1's transcripts as fixtures.                                                                                                                                                                          |
| D-3  | One app-server per Codex session, or one per Harnu     | (a) Per session: `release` stops it (Harnu started it, only that session uses it), per-session MCP credentials and hook env through the process. (b) One shared: one process, but MCP and hooks must be scoped per thread (`thread/start.config`), and listing reuses it. | **(a)**, unless F1 S6 shows per-thread scoping works and S10 shows a server costs more than about 100 MB idle. Listing then uses a short-lived server per pass, or reuses any live one.                                                                                                              |
| D-4  | Approvals over the app-server or hooks                 | (a) App-server. (b) `PermissionRequest` hook.                                                                                                                                                                                                                             | **(a)** if F1 S3 passes (§5.3); (b) otherwise.                                                                                                                                                                                                                                                       |
| D-5  | Harnu's server or the operator's daemon                | (a) Harnu's own servers only. (b) Connect to the operator's daemon (`daemon_auto_start`) under an opt-in, like OpenCode's background service (ADR-0028 §7).                                                                                                               | **(a)** now. (b) is a later opt-in in Settings → Clients; it would give live state for sessions started in the operator's terminal.                                                                                                                                                                  |
| D-6  | Hook trust                                             | (a) Constant entry, trusted once by the operator in `/hooks`. (b) Harnu writes the trust record. (c) `--dangerously-bypass-hook-trust` on Harnu's launches.                                                                                                               | **(a).** (b) edits `~/.codex` and decides security for the operator; (c) also runs any untrusted repository hook, and the app-server does not accept the flag (P9).                                                                                                                                  |
| D-7  | `externalSessions` for Codex                           | (a) `all`: list history from `thread/list`, live state `unknown` for threads not on Harnu's server. (b) `own-server`: show only Harnu's sessions.                                                                                                                         | **(a)**, with the row's tooltip saying the live state is unknown. ADR-0028's scope has no value for "history yes, live no"; if a gate needs to tell them apart, the ADR gains one in F5.                                                                                                             |
| D-8  | Writing `config.toml`                                  | (a) `config/value/write` / `config/batchWrite` over the app-server (the vendor writes its own file). (b) A span-preserving TOML editor (a new dependency). (c) Read-only.                                                                                                 | **(a)** if a test shows it changes only the edited key's bytes, comments included; otherwise **(c)** for F8 and a follow-up card for (b).                                                                                                                                                            |
| D-9  | `observe` workers on Codex                             | (a) Refused: no exact allowlist. (b) Chase one (`-c` tool switches, `--sandbox read-only` plus `enabled_tools`).                                                                                                                                                          | **(a).** A sandbox is not an allowlist (spec §5.9). Revisit if Codex ships one; the drift watcher reports new flags.                                                                                                                                                                                 |
| D-10 | The model field                                        | (a) Free text with `validateModel`. (b) A list from `model/list`.                                                                                                                                                                                                         | **(a)** now. (b) when F5 shows `model/list` answers without a signed-in session, cached per CLI version.                                                                                                                                                                                             |
| D-11 | The `auto` posture                                     | (a) Not offered. (b) `--approve-for-me` / `approvalsReviewer: auto_review` (a model reviews approvals).                                                                                                                                                                   | **(a).** A model approving on the operator's behalf is a different thing from Harnu's `auto`, and Harnu would no longer see those approvals.                                                                                                                                                         |
| D-12 | Windows transport                                      | (a) Unix socket on Windows, if Codex supports it there. (b) `ws://127.0.0.1` with a capability token (the WebSocket transport is "unsupported").                                                                                                                          | **(a)**, verified in F11; if it fails, Codex stays experimental on Windows rather than ride an unsupported transport.                                                                                                                                                                                |
| D-13 | Where the F units' PRs go                              | (a) `integration/T545-track-d`, as the D track. (b) A new `integration/T545-track-f`, cut when F2 starts.                                                                                                                                                                 | **(b)**, so the Copilot track can go to `main` without waiting for Codex. The operator owns integration branches.                                                                                                                                                                                    |

---

## 11. Out of scope

`act` workers on Codex (spec §10 item 12), the operator's daemon (D-5 (b)), Codex Cloud (`--cloud`, `codex cloud`),
the desktop app (`codex app`), remote control (`codex remote-control`), the experimental `thread/queue/*` methods,
`approvalsReviewer: auto_review`, per-model usage history, an OpenCode 2 adapter (F2 and F3 make it cheaper, but it
is not planned here), and any ACP route.
