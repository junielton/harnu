# T545 F1: Codex app-server spike (harness)

A standalone harness, not app code. It runs the ten checks of unit F1 of the Codex plan
(`docs/plans/2026-12-12-T545-F-codex-adapter.md`, §7) against Codex CLI's `app-server`, with Harnu played by
the harness as a second JSON-RPC client and the vendor TUI attached in a `tmux` PTY. The write-up is
`docs/studies/T545-F1-codex-app-server-spike.md`.

| File                  | What it is                                                                                                                                                                                                                                                     |
| --------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `scenarios.mjs`       | The checks S1 to S10. Writes `results/<date>-run.json` and the JSON-RPC transcripts of Harnu's connection under `results/transcripts/`, scrubbed of paths.                                                                                                     |
| `recheck.mjs`         | The checks R1 to R9 of T545 F5, against 0.180.0. Each has a home of its own; they run side by side. Writes `<date>-recheck.json`.                                                                                                                              |
| `adapter.mjs`         | Harnu's own Codex adapter and server port (bundled from `src/main/`) against the installed Codex: T545 F5, task 2.6. Writes `<date>-adapter.json`.                                                                                                             |
| `approvals.mjs`       | Codex's requests answered through the same adapter: Inbox, terminal, a command that asks for more access, which allowed commands leave the sandbox, lost connection, subagent, `/new` and `/resume` (T545 F5, pull request 3). Writes `<date>-approvals.json`. |
| `modes.mjs`           | What `experimentalApi: true` changes: two clients of one server, one in each mode, compared (BUG-37). Writes `<date>-modes.json`.                                                                                                                              |
| `listing.mjs`         | The checks L1 to L7 of T545 F5, pull request 4: listing, Harnu's and the operator's instructions, the MCP server, a fork, who can read the MCP token, and who may write a conversation. Writes `<date>-listing.json`.                                          |
| `mcp.mjs`             | Harnu's MCP server in a session of the same adapter: who gets the tools, who can read the token, what it is worth after the end, the question before a call, an own server named `harnu`, `/new` and `/resume` back. Writes `<date>-mcp.json`.                 |
| `reviewer.mjs`        | Who answers Codex's requests while the config has a model do it: each posture started, copied and opened again, the terminal's own changes, a saved "don't ask again", and Codex's default (R10). Writes `<date>-reviewer.json`.                               |
| `moves.mjs`           | What a session keeps when its terminal opens another conversation (`/new`, `/clear`, `/resume`) in ask and read-only, what its row is told, a Codex without `thread/settings/update`, and the copy of a refused fork (R10). Writes `<date>-moves.json`.        |
| `guard.mjs`           | The orchestrator guard with Harnu's adapter, hook bridge and script (T545 F6): trust in `/hooks`, each kind of call, a bridge that is down or hangs, a hook that fails, a restart with a new script, an own hook that allows. Writes `<date>-guard.json`.      |
| `messages.mjs`        | A message from another session, sent by the same adapter: a draft in the composer, a busy session, an open approval, a lost connection, the question before `message_read` (T545 F10). Writes `<date>-messages.json`.                                          |
| `titles.mjs`          | What a sender chooses makes Codex load nothing: skill, plugin, app and file markers as they are, then the same as a title or a folder's name through the adapter (T545 F10). Writes `<date>-titles.json`.                                                      |
| `trust-above.mjs`     | Whether anything above Harnu's data folder, such as a home folder under git, changes the trust check (T1). `trust.mjs` runs its short form; alone it runs in full.                                                                                             |
| `trust.mjs`           | Whether a start makes Codex trust a folder: every git layout, no git, the operator's answer in a terminal, what the check asks of the network and what it costs (T1). Writes `<date>-trust.json`.                                                              |
| `trust-new.mjs`       | Whether `/new` in the terminal makes Codex trust a folder: a read-only start, resumes and a fork, each with three settings of the operator's (T1). Writes `<date>-trust-new.json`.                                                                             |
| `headless.mjs`        | The checks H1 to H6 of T545 F9: the headless command of the same adapter, its output next to the 0.174.0 recording, and what keeps the run read-only. Writes `<date>-exec-json.jsonl` and `<date>-headless.json`.                                              |
| `harnu.mjs`           | What those twelve share: Harnu's code bundled, a connection a check can cut, the events per row.                                                                                                                                                               |
| `lib.mjs`             | An isolated Codex home per check, the app-server Harnu starts, the TUI in `tmux`, process bookkeeping.                                                                                                                                                         |
| `rpc.mjs`             | The JSON-RPC client: request ids, server requests answered later, notifications, a delta counter and the optional delta filter.                                                                                                                                |
| `ws-unix.mjs`         | A dependency-free WebSocket client over a Unix socket. `app-server --listen unix://PATH` speaks WebSocket on the socket, not newline-delimited JSON.                                                                                                           |
| `mock-llm.mjs`        | A scripted Responses-API model (`POST /v1/responses`, SSE). Codex runs its real tools, approvals, hooks, app-server and TUI; only the model is fake.                                                                                                           |
| `model-catalog.json`  | A one-entry model catalog (`model_catalog_json`): gpt-5.5's 0.174.0 metadata as `spike-mock`, with `supports_search_tool = false` so MCP tools are offered directly.                                                                                           |
| `mcp-echo.mjs`        | A stdio MCP server whose one tool answers with the token its process was started with (S5, S6).                                                                                                                                                                |
| `harnu-hook.sh`       | The constant `PreToolUse` hook (plan §5.2), plus spike-only modes that make it fail on purpose.                                                                                                                                                                |
| `hook-listener.mjs`   | Plays Harnu's hook bridge: the endpoint file, the `/agent/codex/<token>/<event>` route, a log of calls.                                                                                                                                                        |
| `signed-in-usage.mjs` | S7's signed-in part, for the operator to run after signing a scratch home in (see the study).                                                                                                                                                                  |
| `run.sh`              | Starts the mock, runs the checks, stops what it started.                                                                                                                                                                                                       |

The recorded transcripts under `results/transcripts/` were made on Codex CLI 0.174.0 and are kept as recorded.
The tested version is now 0.180.0 (T545 F4); every message in them was checked against its protocol schema.

**The 0.180.0 run** (T545 F5) is in `results/0.180.0/`, and its write-up is
`docs/studies/T545-F5-codex-0.180-recheck.md`. To write another one, name its folder with `RESULTS_DIR`. The checks R1 to
R9, `modes.mjs` and `approvals.mjs`, run with `SCENARIOS=recheck.mjs OUTSIDE_DIR=<a folder outside /tmp and $TMPDIR> ./run.sh`: what must be outside the
sandbox goes to `OUTSIDE_DIR`. `MOCK_PORT` and `TMUX_SOCK` let two runs go at once.
`2026-12-30-launches.json` holds ten timed launches made by hand in an isolated Harnu window.

Run it with `SPIKE_DIR=<scratch folder> ./run.sh` (Codex CLI on `PATH`, `tmux`, Node 22+). Every Codex
process, `codex --version` included, runs with `HOME` and `CODEX_HOME` under `$SPIKE_DIR`; nothing reads or writes
the user's `~/.codex`. A hook is trusted only through the TUI's `/hooks` screen inside that scratch home, never by
writing the trust record or by a bypass flag. The harness stops only the processes and the `tmux -L t545f1` server
it started. A full run takes about a minute.
