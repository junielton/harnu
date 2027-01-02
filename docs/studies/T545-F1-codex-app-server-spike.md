# T545 F1 spike: Codex app-server approvals, identity and hook trust

**Date:** 2026-12-12. **Codex CLI:** 0.174.0 (npm, macOS arm64). **Source read:** `openai/codex` at tag
`rust-v0.174.0` (commit `2d42293d`); every `codex-rs/…` path below is relative to that tree.
**Plan:** [T545 F — Codex adapter](../plans/2026-12-12-T545-F-codex-adapter.md) (PR #572), §7 unit F1, decisions D-1
to D-13. **Mission:** `mnt-c26088be`, step `stp-12`.

**Result.** Seven checks pass: S2, S3, S4, S5, S6, S8 and S9. S1 passes with a fix the plan did not have: one
extra stable call before the TUI attaches. S7 passes, on the mock model and on a signed-in real model
(2026-12-14). S10 is a measurement, recorded below. **No check failed**, so no fallback branch is
forced. Three results change the plan anyway, and §"What each result decides" lists them. **Acceptance criterion 3
is not met as worded:** four `codex --version` calls ran outside the scratch home and touched
`~/.codex/tmp/arg0-macos`. §"The operator's `~/.codex`" gives the details and the fix.

## How it was run

- **Harness:** `evals/t545-codex/` (README there). Node, async I/O only, not main-process code, in the same
  shape as T543's harness. Harnu is played by a JSON-RPC client of an app-server the harness starts:
  `codex app-server --listen unix://<scratch>/<name>.sock`. The vendor TUI runs in a `tmux` PTY
  (`tmux -L t545f1`), attached with `codex --remote unix://<sock> resume <thread id>`, and is driven with
  `send-keys` and read with `capture-pane`.
- **Isolation:** every Codex process has `HOME` and `CODEX_HOME` under the session scratchpad. Each check gets
  its own home, except S4 and S5, which share one so S5 can use S4's trusted hook. The one exception, and the fix
  for it, is described below.
- **Model (D-1 option c):** a scripted Responses-API mock (`mock-llm.mjs`), reached through a custom
  `model_providers.mock` entry with `wire_api = "responses"`. **Codex accepts a mock provider**, so D-1's fallback
  (a) was not needed. Codex POSTs to `<base_url>/responses` with `stream: true` and needs `response.created`, the
  items as `response.output_item.done`, and `response.completed` with an `id`
  (`codex-api/src/sse/responses.rs:400-575`, `:113-120`). `wire_api = "chat"` is refused in 0.174
  (`model-provider-info/src/lib.rs:135-146`).
  A one-entry `model_catalog_json` (`spike-mock`, gpt-5.5's bundled metadata with
  `supports_search_tool = false`) makes Codex offer MCP tools directly. Otherwise they sit behind `tool_search`.
  Codex still runs its real tools, approval engine, hooks, app-server and TUI; only the model's text is fake.
- **Seven full runs.** Runs 1 to 3 came before the fix described in §"The operator's `~/.codex`". Run 4 failed S2
  on a bug in the check, not in Codex: the check needed a buffered event, and whether one arrives before the bind is
  a race. The check now binds after a short wait, so the buffer is exercised on every run. Runs 5, 6 and 7 were all
  green. Run 6 showed that S10's idle sample can catch the plugin sync's `git` children, so S10 now reports the
  server and its children apart. The numbers below are from run 7
  (`evals/t545-codex/results/2026-12-12-run.json`), made by the committed harness. Harnu's side of the protocol for S1, S2, S3, S5, S7 and S8 is in
  `results/transcripts/`, scrubbed of paths, for F4 to test its client against.

## What the protocol is, as observed

- **`unix://PATH` is WebSocket over the Unix socket.** It is not newline-delimited JSON; that framing is stdio's,
  which the plan's P8 used. The acceptor upgrades every connection with `accept_hdr_async_with_config`
  (`app-server-transport/src/transport/unix_socket.rs:148-240`); one JSON-RPC message is one text frame. The repo
  has no `ws` dependency, so the harness carries a 130-line client (`ws-unix.mjs`). F4 needs the same, or a
  dependency.
- A custom socket path rendezvouses through `/tmp/codex-daemon-<uid>/<hash>`. A server still holding a path
  refuses a new one with `app-server control socket is already in use`. This happened once during exploration,
  when a crashed harness left its server behind. Harnu needs a unique socket name per server and must stop the
  servers it starts.
- `initialize` needs no sign-in. `thread/start` returns the thread at once (`id` = `sessionId`, status `idle`).
  Each thread's `thread/started` arrived **after** its own `thread/start` response in every run (S2), but it can still
  arrive before the client has bound the id.
- **The operator's own daemon is live and on another version.** During the spike the operator's managed daemon
  was running: `codex app-server --listen unix:// --managed-daemon` from
  `~/.codex/packages/app-server-daemon/releases/0.177.3-…`. That is **0.177.3**, while the `codex` on `PATH` is
  **0.174.0**. A plain `codex` auto-starts and talks to that daemon (`tui/src/startup_orchestration.rs:602-606`;
  socket `$CODEX_HOME/app-server-control/app-server-control.sock`, `app-server-transport/src/transport/mod.rs:56-73`).
  This is relevant to D-5 and D-7: probing the `PATH` binary does not describe the server the operator's own
  sessions run on.

- **A fresh `CODEX_HOME` makes the server reach the network at start.** It shallow-fetches the curated plugins
  repository, `https://github.com/openai/plugins.git`, with the system `git` into `$CODEX_HOME/.tmp/plugins-clone-*`
  (`core-plugins/src/startup_sync.rs:30, 79-97, 273`), even with a mock model and no sign-in. The `git` children
  outlive a quick sample, and in run 6 they were still running a moment after the harness stopped their server. This
  is one of the network endpoints P8 asked about, for F11 to measure, and Harnu's stop path should take the server's
  process group, not only its pid.

## The ten checks

| #   | Check                                                                         | Result               | Evidence (run 7)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| --- | ----------------------------------------------------------------------------- | -------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| S1  | TUI attaches to a Harnu-created thread before any turn                        | **pass, with a fix** | As the plan wrote it, it fails. `codex --remote … resume <id>` on a fresh thread exits with `thread/resume failed during TUI bootstrap: thread/resume failed: no rollout found for thread id <id> (code -32600)`, and a second client's `thread/resume` gets the same error. **Fix:** `thread/name/set { threadId, name }` (stable) writes the rollout through the live thread (rollout file absent → present). After it, the TUI attaches, and its first prompt runs on that id: `turn/started` and `turn/completed` carry the Harnu-created id, `thread/loaded/list` holds only that thread, and the TUI shows the name in its footer.                                                                                                                                                                                                                                                                    |
| S2  | Identity binding, early events buffered, hook `session_id`                    | **pass**             | Two `thread/start` calls in the same folder, in the same instant, returned two ids. In every run, each thread's `thread/started` always came after its own response, but sometimes before the other thread's response and sometimes after both: arrival relative to the bind is a race. Each was bound from its own response (`identity.bound { harnuSessionId, nativeId }`). Both `thread/started` notifications, which arrived before the bind, were held and replayed to the right row (`replayed: ["thread/started"]` on each), with 0 left over. A later `thread/name/updated` routed directly. The `PreToolUse` hook's `session_id` was the thread id on every call (S5). The hook inherited the app-server's environment: the script found its endpoint through `HARNU_CODEX_ENDPOINT` (`src=env`).                                                                                                  |
| S3  | Approvals from a TUI-started turn, answered by Harnu or the TUI               | **pass**             | Command (`approvalPolicy: untrusted`): the request reached Harnu's connection (`kind: "command"`), and the TUI showed "Would you like to run the following command?". **accept**: file created, the TUI prompt gone, `serverRequest/resolved { threadId, requestId: 0 }`. **decline**: no file; the turn went on and completed, and the model got `Rejected("rejected by user")`. **Answered in the TUI** (`y`): Harnu got `serverRequest/resolved` without having answered, which maps to `by: 'provider-ui'`. Harnu's late answer drew **no reply frame at all**; the server only logged `WARN … could not find callback for Integer(2)`, so the adapter maps it to `already-settled` from the `resolved` it already saw. File change (`apply_patch` outside the workspace): `item/fileChange/requestApproval`; accept writes, decline does not ("patch rejected by user"), and a TUI answer resolves it. |
| S4  | A session-flag hook, trusted once in `/hooks`, survives a restart             | **pass**             | The entry was passed with `-c` on the app-server and listed as `source: sessionFlags`, `trustStatus: untrusted`. On attach the TUI itself raised "Hooks need review · 1 hook is new or changed" → **Review hooks** → `/hooks` → PreToolUse → `t trust`. Then it read `trusted`. After the app-server (new pid) and the TUI restarted with the same entry, the hash was unchanged, the status was still `trusted`, and the TUI no longer asked. **The trust record:** `$CODEX_HOME/config.toml`, `[hooks.state."/<session-flags>/config.toml:pre_tool_use:0:0"] trusted_hash = "sha256:…"`.                                                                                                                                                                                                                                                                                                                  |
| S5  | The hook fires and denies under `never` + `danger-full-access`; failure cases | **pass**             | A deny blocked all three: shell (`tool_name: "Bash"`), `apply_patch`, and MCP (`mcp__echo__whoami`; the MCP server logged no call). The model got "… blocked by PreToolUse hook: Harnu guard: …". **Entry with `onFailure = "block"`:** exit 1, invalid JSON, and a timeout past `timeout = 5` all **block** ("PreToolUse hook failed. This hook is configured to block…"). Exit 2 blocks with stderr as the reason. Exit 0 with no output lets the call run: that is no decision, not a failure. **Default entry (no `onFailure`):** exit 1, invalid JSON, timeout and empty output all **let the call run**.                                                                                                                                                                                                                                                                                              |
| S6  | `thread/start.config` scopes MCP servers and hooks to one thread              | **pass**             | One server, three threads. A: `config: { "mcp_servers.echo": { …, env: { SPIKE_TOKEN: "token-A" } } }`. B: the same with `token-B`. C: no config. A's call answered `token=token-A` and B's `token=token-B`. Two MCP processes started (pid 30126 with A's token, 30182 with B's), each called only from its own thread. C was offered no MCP tool. Hooks: a thread started with `config: { "hooks.PreToolUse": [] }` on the S5 server ran its shell call with **0** hook calls, while the guarded thread beside it was denied (1 call).                                                                                                                                                                                                                                                                                                                                                                    |
| S7  | Turn events drive the task-state fold; usage scope                            | **pass**             | The fold from S3's TUI-started turns repeats `working` (`thread/status/changed active []`) → `needs-input` (`active [waitingOnApproval]`) → `working` → `idle`, and `turn/started` and `turn/completed` agree. **Usage:** `thread/tokenUsage/updated` arrives **once per model response, not per turn**. `last` is that one response and `total` is cumulative for the thread: a two-response turn sent 1,110 then 1,112 as `last`, with `total` going 1,108 → 2,218 → 3,330 (`protocol/src/protocol.rs:2666-2667`). **Real model, 2026-12-14** (`results/2026-12-14-signed-in.json`): the same scope, two one-word turns sent `last` 10,844 then 11,630 with `total` 10,844 then 22,474 (one response per turn, so one notification per turn). See "S7 with a real model" below.                                                                                                                           |
| S8  | Park and resume                                                               | **pass**             | Two threads on one server, each with a TUI. Parking A (its TUI killed, `thread/unsubscribe` → `{ status: "unsubscribed" }`) left the server pid unchanged, and B's next TUI turn completed. A stayed in `thread/loaded/list` until the idle grace. After a server restart: `thread/read` gives A as `notLoaded` with its name, `thread/list { cwd }` lists A and B, `thread/resume` restores A with its turn, the TUI shows "first turn on A", and a new turn completes.                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| S9  | A `turn/start` from Harnu shows in the attached TUI                           | **pass**             | `turn/start` on the idle thread rendered in the TUI as `› HELLO FROM HARNU S9`, then `• ok`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| S10 | Cost                                                                          | **measured**         | Process start to `initialize` answered: 105 ms first, then 53–54 ms (5 runs, warm home). One idle server with one loaded thread: **82 MB RSS** for the server process, the same in all seven runs; 102 MB after a streaming turn. In run 6 the idle sample also caught 26 MB of `git` children: the plugin sync described under "What the protocol is". A 400-delta streaming turn from the mock: 412 notifications in 2.5 s (167/s), **400 of them deltas**. A second connection with the delta filter passed **11 of 411**. The mock emits one delta every 5 ms, so the rate is bounded by the mock, not Codex.                                                                                                                                                                                                                                                                                           |

Also checked: **two app-servers on one `CODEX_HOME` at once** (plan §9). Both completed turns, and neither log
showed a lock, `busy` or `database is locked` line.

### The source behind each check

Read and cited before each check ran, as the plan asks:

- **S1:** `thread/resume` looks up a loaded thread first, but still reads its stored record
  (`app-server/src/request_processors/thread_processor.rs:4831-4843` → `read_stored_thread_for_resume`). An
  untouched live thread has none (`thread-store/src/local/read_thread.rs:120-124`), and the vendor's own test says
  so (`app-server/tests/suite/v2/thread_resume.rs:682`, `thread_resume_rejects_unmaterialized_thread`). The TUI's
  `--remote … resume` sends `thread/resume` over the remote connection (`tui/src/lib.rs:456-471, 811-825`,
  `tui/src/app_server_session/rollout_history.rs:322`). `thread/name/set` goes through the live thread's metadata
  update (`thread_processor.rs:2018-2041` → `core/src/thread_manager.rs:1340-1356` →
  `core/src/codex_thread.rs:1485-1497`). That update persists the thread; this is an implementation effect, not a
  documented contract.
- **S3:** each core event is sent to a fresh snapshot of **every connection subscribed to the thread**
  (`app-server/src/request_processors/thread_lifecycle.rs:588-595`, `app-server/src/outgoing_message.rs:241-251,
600-618`). Approval requests go out that way (`app-server/src/bespoke_event_handling.rs:672, 780, 960`). The
  first answer from any recipient removes the callback (`outgoing_message.rs:800-828`). A later one finds none and
  is only logged (`:730-732`). `serverRequest/resolved { threadId, requestId }` follows every answer
  (`bespoke_event_handling.rs:1983, 2029-2032`) and every turn change: pending requests are cancelled with
  `reason: "turnTransition"` (`:154-167`, `outgoing_message.rs:301-315`). Pending requests are replayed to a
  connection that attaches later (`thread_lifecycle.rs:1369-1376`).
  **One exception:** a `kind: "humanCommand"` approval, from a managed `requirements.toml` rule with
  `decision = "prompt-user"`, goes only to connections that initialized with `experimentalApi` and
  `requiredHumanApproval` (`outgoing_message.rs:526-537, 1195-1197`; `app-server/README.md`). Harnu, on the stable
  API, will not see those; the TUI does (`required_human_approval: true`, `tui/src/lib.rs:456-471`).
- **S4:** trust lives in the user layer's `config.toml` under `hooks.state.<key>` (`config/src/hook_config.rs:22-39`),
  read from the user and session-flag layers only (`hooks/src/config_rules.rs:15-27`). The key is
  `<source path>:<event>:<group>:<handler>` (`hooks/src/lib.rs:126-136`), with the synthetic source
  `/<session-flags>/config.toml` for `-c` hooks (`hooks/src/engine/discovery.rs:475-488`). The hash is a sha256
  over the normalized `{event, matcher, handler}` (`discovery.rs:1053-1070`, `config/src/fingerprint.rs:56-67`).
  The TUI writes trust with `config/batchWrite` on `hooks.state` (`tui/src/hooks_rpc.rs:63-96`); there is no
  `hooks/trust` method.
- **S5:** `PreToolUse` runs in the tool registry before every handler (`core/src/tools/registry.rs:905-925,
1207-1245`): shell (`core/src/tools/handlers/unified_exec/exec_command.rs:347-357`), `apply_patch`
  (`handlers/apply_patch.rs:367-371`) and MCP (`handlers/mcp.rs:614-622`). Neither the approval policy nor the
  sandbox gates it; `never` only sets `permission_mode: "bypassPermissions"` in the hook input
  (`core/src/hook_runtime.rs:1128-1135`). Outcomes are parsed in `hooks/src/events/pre_tool_use.rs:199-322`. A
  failed hook blocks only under `onFailure = "block"` (`hooks/src/events/common.rs:75-89`); the default is
  `Continue` (`protocol/src/hooks.rs:164-167, 215-219`).
- **S6:** `ThreadStartParams.config` takes any dotted `ConfigToml` key (`app-server-protocol/src/protocol/v2/thread.rs:104`)
  and is loaded as that thread's session-flag layer (`thread_processor.rs:1522-1525`,
  `app-server/src/config_manager.rs:721-740`). Hooks are built per session from it (`core/src/session/mod.rs:6568-6599`),
  and so is the MCP server set (`core/src/session/mcp.rs:181-219`). The MCP manager itself is shared
  (`core/src/thread_manager.rs:629`).
- **S7:** `ThreadTokenUsage { total, last, modelContextWindow }`
  (`app-server-protocol/src/protocol/v2/thread.rs:2215-2290`).
- **S10:** the delta methods are named in the `ServerNotification` enum
  (`app-server-protocol/src/protocol/common.rs:2149-2183`).

## What each result decides

No check failed, so none forces a fallback. Each decision that hung on a check:

| Decision                      | Hung on        | Outcome                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| ----------------------------- | -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| §5.1 identity                 | S1, S2         | **Holds, with one more step.** The launch is `thread/start` → **`thread/name/set`** → TUI `--remote … resume <id>`. The name doubles as the row's label. Because the rollout write is an implementation effect, F4 pins it: a contract test that resume works after `name/set`, which the drift watcher reruns. The plan's first fallback (send the operator's first prompt with `turn/start`) stays as the fallback if a release breaks it. Directory-plus-time is never needed. The pre-binding buffer is still needed: in 0.174 `thread/started` follows the response, but any event can race the binding.                                                                                                                                                                                                                                                                                                      |
| D-4 approvals                 | S3             | **(a), over the app-server.** Requests reach every subscribed connection, the first answer wins, and the TUI drops its prompt. Notes for F2 and F5: (1) a late answer gets **no** error frame, so `already-settled` comes from having seen `serverRequest/resolved` first. (2) Pending requests are also resolved at a turn change (`reason: "turnTransition"`), which maps to `by: 'cancelled'`. (3) `availableDecisions` is advisory: for a command under `untrusted` it listed `accept`, `acceptWithExecpolicyAmendment` and `cancel`, without `decline` or `acceptForSession`, but `decline` was still applied (`bespoke_event_handling.rs`, `Decline → ReviewDecision::denied`). "Allow always" therefore maps to `acceptWithExecpolicyAmendment` when it is offered. (4) `humanCommand` checkpoints stay in the TUI.                                                                                         |
| §5.2 hook trust, D-6          | S4, S5         | **Holds, with two amendments.** (1) Harnu's constant entry must carry **`onFailure = "block"`**: without it, a hook that fails, times out or prints invalid JSON lets the call run. The script must still print an explicit deny for its own failures, since an empty answer is "no decision". (2) The trust key is **positional** (`/<session-flags>/config.toml:pre_tool_use:0:0`): any change to the entry (here, removing `onFailure`) reads `modified` and needs trusting again, and every session-flag `PreToolUse` entry at that position shares one key. Fix the entry once and never edit it. The trust prompt costs the operator one keypress: the TUI raises "Hooks need review" by itself on the first attach. **D-6 still binds:** `hooks.state` is read from the session-flag layer too, so Harnu could pass trust in `-c` or a thread's `config`. It must not; that is option (b) by another route. |
| `toolCallGate: per-call` (F6) | S5             | **Possible.** The hook fires for shell, `apply_patch` and MCP under `approvalPolicy: never` + `danger-full-access`, and its deny holds.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| D-3 server per session        | S6, S10        | **(a), one server per session.** S6 passes, so per-thread scoping works. But D-3's rule switches to a shared server only if a server also costs more than about 100 MB idle, and S10 measured **82 MB** for the server process. If F3 or F11 revisit it, the shared shape has a hazard: a thread's `config` can replace `hooks.PreToolUse` and so drop the guard for that thread. Harnu controls every `thread/start`, but the router must never pass caller config through.                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| §5.4 listing, D-7             | S8             | Holds. After a restart `thread/list { cwd }` lists materialized threads with their names, and `thread/read` answers `notLoaded`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `receivesMessages` (F10)      | S9             | **No paste and no screen model:** `turn/start` on Harnu's connection renders in the TUI as a user turn.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| F4 protocol client            | transport, S10 | The socket speaks **WebSocket**, not newline JSON; the client needs WebSocket framing. The delta filter matters: 400 of 412 notifications in a streamed turn were deltas.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| D-5 the operator's daemon     | (observed)     | Unchanged, (a): Harnu's servers only. Note that the operator's daemon ran a newer version (0.177.3) than the `PATH` CLI (0.174.0).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |

## Still open

- **S7 with a real model: done 2026-12-14 (was blocker `blk-4`).** The operator signed a scratch Codex home in and
  ran `signed-in-usage.mjs` (Codex CLI 0.177.4 on `PATH` by then, model `gpt-6-luna`, account type `chatgpt`). Both
  turns completed. `thread/tokenUsage/updated` came once per turn: `last` 10,844 then 11,630 tokens, `total` 10,844
  then 22,474, `modelContextWindow` 258,400. That is the mock's finding with real numbers: `last` is one model
  response, `total` is cumulative for the thread. Two `account/rateLimits/updated` notifications arrived. Results:
  `results/2026-12-14-signed-in.json` (no email or account id; `accountId` appears only as a key name in the
  rate-limit read).

  **F9's fixture** is `results/2026-12-14-exec-json.jsonl`: `thread.started`, `turn.started`, `item.completed`,
  `turn.completed`. The script's own `codex exec` hung: it ran with an open stdin pipe, and `codex exec` reads a
  piped stdin to the end and appends it to the prompt (`codex exec --help`). The operator stopped that one process,
  which let the script write its results with an empty exec list, and recorded the fixture by hand with
  `</dev/null`. **Fixed:** the script now closes the exec's stdin and bounds it with a 180 s timeout.

  **The operator's `~/.codex` changed during this run, by hand, not by the harness.** A plain `codex login` (no
  `HOME`/`CODEX_HOME` prefix) at 09:42 local signed the operator's own Codex in and rewrote `~/.codex/auth.json`
  (the login log under `~/.codex/log` and the shell history agree), a minute before the scratch setup.
  `~/.codex/config.toml` matched the baseline taken before the run. No harness process used `~/.codex`. Only names,
  sizes and mtimes were compared, never contents.

- The real streaming rate (S10 is bounded by the mock) and the network the server reaches by itself (P8) are F11's
  live-run numbers.

## The operator's `~/.codex`

A names-and-mtimes snapshot of `~/.codex` (8,413 entries, never contents) was taken before the spike and again
after run 3, as A4 did. **20 entries differ.** They fall into two groups:

1. **Written by this spike, by mistake.** Four `codex --version` calls ran with the real `HOME`: one orientation
   command at 14:32:38, before the baseline snapshot, and the harness's results footer at the end of runs 1, 2 and 3. Every `codex` start, `--version` included, creates a `codex-arg0*` helper folder under
   `$CODEX_HOME/tmp/arg0-macos` and removes stale ones (`codex-rs/arg0/src/lib.rs:362-367, 471`). Net effect: the
   folder `tmp/arg0-macos/codex-arg0EK7kmO` (a `.lock` and two `apply_patch` links) was created at 14:50:44. The
   folder `codex-arg0vJjOx3`, created by the 14:32 call, was removed, and the parent folder's mtime changed. No file
   was read. The leftover folder was not touched afterwards; Codex removes stale arg0 folders on its next start.
   **Fixed:** the results footer, and `signed-in-usage.mjs`, now run `--version` under a scratch `HOME` and
   `CODEX_HOME`, like every other Codex process in the harness.
2. **Written by the operator's own daemon.** These are `logs_2.sqlite` (+ `-shm`, `-wal`), `models_cache.json` and
   the root folder's mtime. The daemon (`codex app-server --managed-daemon`, 0.177.3, running since 2026-12-11) holds
   `~/.codex` files open, and was the only process doing so during the spike (`lsof`). It refreshes its model
   cache every 4 m 30 s (`app-server/src/models_refresh_worker.rs:10`). No harness process ran with
   `CODEX_HOME=~/.codex`.

**Control snapshots, after the fix.** Each window is bracketed by its own snapshot:

| Window                        | Time (local)        | Spike processes running | Entries changed                                                     |
| ----------------------------- | ------------------- | ----------------------- | ------------------------------------------------------------------- |
| Idle control                  | 14:51:37 → 14:53:46 | none                    | 0                                                                   |
| Run 4 (fixed harness)         | 14:53:46 → 14:54:28 | the full harness        | **0**                                                               |
| Gap between runs 4 and 5      | 14:54:28 → 14:55:04 | none                    | 2: `models_cache.json` at 14:54:58, `logs_2.sqlite-wal` at 14:54:59 |
| Run 5 (fixed harness)         | 14:55:04 → 14:55:47 | the full harness        | **0**                                                               |
| Run 6 (after the lint fixes)  | 15:00:55 → 15:01:38 | the full harness        | **0**                                                               |
| Run 7 (the committed results) | 15:02:23 → 15:03:05 | the full harness        | **0**                                                               |

The gap's change came exactly 270 s after the daemon's previous `models_cache.json` write (14:50:28), at a time when
no spike process existed. That is the daemon's refresh interval, which confirms group 2.

**Acceptance criterion 3 asks that no file under `~/.codex` changed during the spike. Group 1 means it is not met
as worded.** The fixed harness changed nothing over four full runs, and the step's claim states both
facts.
