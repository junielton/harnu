# T545 F5: the Codex checks again, on 0.180.0

**Date:** 2026-12-29. **Codex CLI:** 0.180.0 (npm, macOS arm64), the version already installed.
**Plan:** [T545 F5](../plans/2026-12-29-T545-F5-codex-sessions.md), task 2.1. **First study:**
[T545-F1](T545-F1-codex-app-server-spike.md), on 0.174.0. **Mission:** `mnt-a6a529f6`, step `stp-2`.

**Result.** S1 to S10 give what they gave on 0.174.0, and R1 to R8 all pass. Nothing forces a fallback. Seven results
change the plan's text; §"What changes in the plan" lists them.

## How it was run

- `evals/t545-codex/run.sh`: S1 to S10 with `scenarios.mjs`, R1 to R9 with the new `recheck.mjs`
  (`SCENARIOS=recheck.mjs OUTSIDE_DIR=<folder outside /tmp> ./run.sh`). The checks S1 to S10 are unchanged. Around them the
  harness can now write its results to a folder of its own, passes no `CODEX_*` or `OPENAI_*` variable on, and stops a
  server's whole process group.
- Every Codex process ran with `HOME` and `CODEX_HOME` in a scratch folder, and with the mock model.
- Results: `evals/t545-codex/results/0.180.0/`. The recorded 0.174.0 run is untouched.
- **Harness faults found and fixed on the way,** none of them Codex's: R4's "tight" home first used
  `approval_policy = "untrusted"`, which 0.180.0 refuses in `config.toml`; R6 pressed Esc in the instant the prompt
  opened, which the terminal ignores; R8 first looked only at `thread/started`.

## S1 to S10

| Check | 0.180.0                                                                                                               |
| ----- | --------------------------------------------------------------------------------------------------------------------- |
| S1    | Pass, with `thread/name/set` before the terminal attaches, as before.                                                 |
| S2    | Pass. Each `thread/started` came after its own answer.                                                                |
| S3    | Pass: accept, decline, an answer in the terminal, and a late answer that draws no frame.                              |
| S4    | Pass: a hook trusted once stays trusted after a restart.                                                              |
| S5    | Pass: the hook's deny holds under `never` and `danger-full-access`.                                                   |
| S6    | Pass: `config` on `thread/start` scopes MCP servers and hooks to one thread.                                          |
| S7    | Pass on the mock model: `last` is one response, `total` the whole thread.                                             |
| S8    | Pass: a parked thread comes back in a new server with its history.                                                    |
| S9    | Pass: a `turn/start` from Harnu shows in the terminal.                                                                |
| S10   | Measured: 54 ms to `initialize`, 85 MB for an idle server, 29 MB more while its `git` children fetch the plugin list. |

## R1 to R8

| Check | Result                                                                                                                                                                                                                                                                                                                                                                                                               |
| ----- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| R1    | **Pass.** The server listens on `…/Application Support/codex/0a1b2c3d.sock`, and the terminal attaches to it and runs a turn. The path goes in as it is, with no escaping.                                                                                                                                                                                                                                           |
| R2    | **Pass.** `config: { model_reasoning_effort: 'high' }` reaches the model request, also for a turn typed in the terminal. A resume keeps it, and `config` on `thread/resume` changes it. The answer names it as `reasoningEffort`.                                                                                                                                                                                    |
| R3    | **Pass.** `resume <id> "<prompt>"` runs the prompt once, on that thread only: one turn and one model request. After `--` the prompt can start with a dash, and hold a line break.                                                                                                                                                                                                                                    |
| R4    | **Pass, 10 of 10.** Two saved configurations (`never` + `danger-full-access`, and `on-request` + `read-only`) against five starts: `ask`, `read-only` with `on-request`, `read-only` with `never`, `bypass`, and no posture. The answers of start, attach, resume and attach again, and every turn's `turn_context` in the rollout, show the posture Harnu sent. With no posture, Codex's own configuration decides. |
| R5    | **Pass.** Allow for one turn: `{ permissions: <the requested ones>, scope: 'turn' }`; the write then runs, and the same write in the next turn fails. Deny: `{ permissions: {}, scope: 'turn' }`; the turn goes on without the permission. There is no `decision` field. The tool behind it, `request_permissions_tool`, is off by default.                                                                          |
| R6    | **Pass.** After a reconnect nothing comes until `thread/resume`; then the pending request is sent again, with the same id and params, and an answer to it works. See the order below.                                                                                                                                                                                                                                |
| R7    | **Pass, 4 of 4.** `item/started` with every file, kind and diff comes before the request. `patchUpdated` never came by default. With `apply_patch_streaming_events` on (off by default) it came twice, before `item/started`, under the same item id. It can also come while the request waits: see below.                                                                                                           |
| R8    | **Pass, 5 of 5.** A subagent's request carries the **subagent's own** thread id. Its link to the parent came first each time, but not in `thread/started`: Codex sends none for a subagent. See below.                                                                                                                                                                                                               |

**R4, what the two choices for `read-only` do.** Under both, a plain write fails in the sandbox and nobody is asked. When
the model asks to run the command outside the sandbox, `on-request` sends an approval request and `never` refuses it.

**R6, the order.** When Harnu interrupts the turn, `serverRequest/resolved` comes **after** `turn/completed`. When the
operator presses Esc in the terminal, it comes **before**. A `turn/start` while a request waits joins the running turn
(same turn id) and resolves nothing.

**R7, changes after the request.** With `apply_patch_streaming_events` on, Codex 0.180.0 can send `patchUpdated` for an item
whose request is already open, when the model uses a call id again. In 12 of 12 live tries it then wrote the original
changes, the ones on the row. Harnu does not update an open row, and relies on this.

**R7, line endings (2026-12-30).** For a file with CRLF endings the `diff` of an `update` keeps them: each line of the
file ends in `\r\n`, also a new line whose patch had a plain `\n`. The lines the diff adds of its own (`@@ -1,3 +1,3 @@`
and `\ No newline at end of file`, with the break before it) end in a plain `\n`. A `delete` carries the file as it is; an
`add` had plain newlines even from a CRLF patch. A patch that changes only the endings came with an empty diff.

**R8, the link.** The parent thread gets an item that names the child:

- by default, `item/completed` of a `collabAgentToolCall` with `senderThreadId` (the parent) and `receiverThreadIds` (the
  child). Its `item/started` has an empty list;
- with `multi_agent_v2` on (off by default), `item/started` of a `subAgentActivity` with `agentThreadId`. It came before
  the subagent's first turn. The mock model cannot make such a subagent ask, because Codex encrypts its task.

A subagent of a subagent is linked the same way, one level at a time. `thread/read` on the child gives
`parentThreadId`, so a request whose link was missed can still be placed. While a subagent waits for an answer, the
parent thread can be `idle`: the subagent's own status is the one that says `waitingOnApproval`.

## R9: what the terminal's `/new` and `/resume` tell Harnu

Added for pull request 3, task 3.6. `ONLY=R9`, results in `2026-12-29-recheck-r9.json`. **Pass:** Codex tells the operator's
thread from a subagent's.

| In the terminal           | What Harnu's connection gets                                                                                      |
| ------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| `/new`, `/clear`, `/fork` | `thread/started`, `threadSource: "user"`, not ephemeral, no parent. `/fork` also names `forkedFromId`.            |
| `/side`                   | `thread/started`, `threadSource: "tui_side_chat"`, ephemeral.                                                     |
| Codex's own title helper  | `thread/started`, `threadSource: "thread_title"`, ephemeral.                                                      |
| A subagent                | No `thread/started` (R8).                                                                                         |
| `/resume`                 | Only `thread/goal/cleared` (or `goal/updated` with no turn) of the thread it opens. Nothing with `goals = false`. |

- The goal notification also follows every `thread/resume`, Harnu's own included, and a subagent opened in the terminal.
  So Harnu asks `thread/read` who a thread is before it follows one.
- A thread left with `/new` while its goal is active works on, and its `goal/updated` always names the turn (839 of 839 in
  a separate run, not kept as a result file), so it does not look like a `/resume`.
- A new thread with no turn cannot be resumed ("no rollout found") until it has a name. After `thread/name/set` it can.
- A `thread/resume` of a thread with a request that waits sends the request again, under the same id, also on a connection
  that is still subscribed. An answer to it works.

## R10: who answers Codex's requests

Added for mission `mnt-507c6272`, step `stp-10`, on 2026-12-31. `reviewer.mjs`, results in `2026-12-31-reviewer.json`: 39 of
39 checks pass; `moves.mjs`, results in `2026-12-31-moves.json`: 52 of 52. The reviewer is the fake model, which allows everything.

| Case                                                                                | Who answers                                                         |
| ----------------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| `approvals_reviewer = "auto_review"` in the operator's config, nothing sent         | The model; the command runs, no request reaches a client            |
| The same line only in the `.codex/config.toml` of a trusted project, nothing sent   | The model, as above                                                 |
| Nothing in the config, the `openai` provider, `on-request` and `workspace-write`    | The model: Codex's own default. With `read-only` it is the operator |
| `approvalsReviewer: "user"` on start, resume or fork: ask, read-only and no posture | The operator, in both configs, also for a subagent's command        |
| `/fork` in the terminal                                                             | As before the fork                                                  |
| "Approve for me", then "Ask for approval", in the terminal's `/permissions`         | The model, then the operator. Codex also saves the choice           |
| `/new`, `/clear` in the terminal, nothing sent                                      | What Codex's own config says; Harnu's choice does not go along      |
| The same, then `thread/settings/update` with `approvalsReviewer: "user"`            | The operator                                                        |
| `turn/start` with `approvalsReviewer`                                               | That reviewer from then on. Harnu sends no turn with that field     |

- The answer to `thread/start`, `thread/resume` and `thread/fork` names the reviewer. Harnu refuses a session whose answer
  names another than the operator, unless its approval policy is `never`. Managed settings can force one
  (`allowed_approvals_reviewers`); that comes from Codex's source and was not run.
- `approvals_reviewer` under `[apps]` is a choice of its own for the apps of a ChatGPT account. It needs a login, so it was not run.
- `/new` was run with `auto_review` in the config. The `turn/start` row was seen in a probe that is not kept as a result file.

**A conversation that is already open.** Codex ignores the settings in a `thread/resume` of a loaded thread.
`thread/settings/update` changes them for the next turns, and saves them with the conversation. It is experimental: the
connection must have said `experimentalApi`, so Harnu sends it over a short connection of its own. With `sandboxPolicy`
`{ "type": "readOnly" }` and `on-request`, a conversation of `/new` or `/clear` in a read-only session writes nothing, where
without it the config's sandbox counts; no folder is named and none is saved as trusted. It took 1 to 2 ms, so a prompt sent
right after `/new` wrote nothing in two tries of each kind; with the update held back 1.5 s, it wrote.

Codex tells no other client of a change in `/permissions`. The answer to a repeated `thread/resume` names the reviewer and
the sandbox of the moment, so Harnu asks again when a turn starts.

**A turn keeps the reviewer it began with.** After an update in the middle of a turn, `thread/resume` names the operator at
once, and the next command of that same turn still went to the model. So the row warns until the turn ends.

**`/resume` into a conversation made outside Harnu** gets the same update, and the operator is asked there (the operator's
decision of 2026-12-31). Codex saves it with the conversation: opened again with nothing named, it says `user`, and
`readOnly` when a read-only session had it open. `codex exec resume <id>` on it then has a command that needs an answer
refused at once, and exits 0. With `-c approvals_reviewer="auto_review"` the model answers again.

**What a client misses while its connection is down.** Nobody tells it later. `thread/loaded/list` (stable) names every thread
the private server has open. `thread/read` tells what each one is:

| Opened by                 | `parentThreadId` | `ephemeral` | `threadSource`                           |
| ------------------------- | ---------------- | ----------- | ---------------------------------------- |
| `/new`, `/clear`, `/fork` | none             | `false`     | `user`; a copy has `forkedFromId` too    |
| `/resume`                 | none             | `false`     | as it was saved; none for one of Harnu's |
| a subagent                | its parent       | `false`     | `subagent`                               |
| Codex, for a title        | none             | `true`      | `thread_title`                           |
| `/side`                   | none             | `true`      | `tui_side_chat`                          |

- Nothing says which one the terminal shows. A turn does: only the terminal starts one there. `thread/turns/list` has its
  `startedAt` in seconds, and `thread/status/changed` reaches a connection that has not joined the thread.
- `createdAt` of a thread without a turn is the moment of the question. Its id is a UUIDv7, which has the real one.
- `moves.mjs` cuts Harnu's connection before, during and after `/new`, with three conversations in one gap, a turn that
  runs, a turn that is over, a subagent and a `/resume`, in ask and in read-only.

**A refused fork.** The copy exists before Harnu can read who reviews it. `thread/delete` (stable) removes it and no other
conversation. Harnu removes only what Codex names as a copy of that session with an id made after the request.

**"Don't ask again".** The answer writes an `allow` rule to `rules/default.rules`. A later session runs that command outside
the sandbox with no request, in `ask` and in `read-only`.

## What changes in the plan

1. **The first prompt goes after `--`** (2.3), so a prompt that starts with a dash is not read as a flag.
2. **`thread/resume` sends `excludeTurns: true`** (2.2). Without it Codex 0.180.0 answers with the whole history, which
   Harnu does not read, and sends a `deprecationNotice`. The live pass in 2.6 checks that the terminal still shows it.
3. **After a resume or a reconnect the state comes from the answer's `thread.status`** (2.4). Codex sent no
   `thread/status/changed` when a client joined a running thread.
4. **`thread/tokenUsage/updated` follows a resume at once** with the thread's `total` so far (2.5). It is the count the
   next turn starts from. This is a thread opened in a new server; a client that joins a running server again between turns
   gets no total (see below).
5. **Permission answers** use the R5 shape (3.4).
6. **`serverRequest/resolved` can come after the turn ended or before** (3.4): R6 above.
7. **The parent link comes from the agent items,** with `thread/read` when it was missed (3.5).

**To know:** 0.180.0 does not start with `approval_policy = "untrusted"` in `config.toml` ("is no longer supported; remove
this setting"). An operator who has it gets a failed launch. The value still works on `thread/start`.

## Harnu's own adapter

`SCENARIOS=adapter.mjs ./run.sh` bundles `src/main/providers/codex/adapter.ts` and `server-port.ts` and drives them as the
app does, 26 of 26: two launches at once keep two threads; the state goes idle, working, needs input, working, idle over a
turn whose approval is answered in the terminal; the turn's tokens are counted, also after a resume; a close and a park
leave no server and no process; the parked thread comes back in a new server with its history in the terminal; `interrupt`
ends a turn; a killed server is told once. Nine of the checks cut Harnu's connection: `thread/turns/list` with `limit: 1`
gives the last turn, also while it runs; a cut within one turn keeps its count; when a turn ends and the next begins during
the cut, the footer shows no count (before the fix it showed 2,046, the two turns together); the turn after that counts
again. When a whole turn passes during the cut, Codex sends no new total on the way back, so the next turn shows no count
(before the fix 2,058 for a turn of 1,030). A second cut in a turn whose start was missed brings no sum back (before the fix
2,070). After both, the following turn counts again. A launch took about 620 ms with two at a time, and a resume 75 ms. The numbers are in
`evals/t545-codex/results/0.180.0/2026-12-29-adapter.json`.

## Harnu's own approvals

`SCENARIOS=approvals.mjs ./run.sh` drives the same adapter with nine sessions side by side, each with its terminal, 40 of
40: Allow creates the file and Deny does not; a file change shows its file and text; an answer in the terminal clears the
row, and a click after it is told as settled; a cut connection and a killed server drop the row, and a click after it
allows nothing; the request comes back as a new row after a cut, and Allow then runs it; a subagent's request is its
session's and Allow runs it; after `/new` the state, the tokens and the requests are the new thread's, a request of the left
thread opens no row, and `/resume` brings the row back to it with its request; a thread closed right after `/new` opens again,
without the first prompt. The numbers are in `evals/t545-codex/results/0.180.0/2026-12-29-approvals.json`.

**Found here:** after a reconnect Codex does not send a **subagent's** waiting request again. Its row is gone, and the
terminal's prompt still answers it.

## L1 to L7: past sessions, Harnu's settings and forks

Added for pull request 4 (2026-12-30). `SCENARIOS=listing.mjs ./run.sh`, results in `2026-12-30-listing.json`. **All pass.**
Like every check here, each ran in a scratch home with the mock model.

| Check | What it asks                                                             | Result                                                                                                                                                                                                                                                 |
| ----- | ------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| L1    | Can a second server list the threads of a running one?                   | **Yes.** `thread/list` gives every thread with a turn, also one started in a plain terminal. A thread with no turn is not listed, and neither is one of `codex exec`. `thread/read` of an unknown id says `thread not loaded: <id>`.                   |
| L2    | Do Harnu's instructions and an HTTP MCP server reach a thread?           | **Yes,** with `developerInstructions` and `config['mcp_servers.harnu']` (`url`, `bearer_token_env_var`). The token is in no file and no argument list. A server started without the token still runs turns.                                            |
| L3    | Does `thread/fork` work from another server, with the source still open? | **Yes.** The copy has an id of its own, the history on screen, and the source's name. The source keeps its file, name, time and turns, and takes its next turn as before. The copy has no token count before its first turn.                           |
| L4    | What does a thread started outside Harnu get when Harnu resumes it?      | **The MCP server at once, the instructions only after a compaction.** Codex writes a thread's instructions into its history once, so a thread that has turns keeps what it began with. A named thread with no turn takes them on its resume.           |
| L5    | Can a command that Codex runs read the MCP token?                        | **Yes, unless told otherwise.** A command gets the server's environment. `config['shell_environment_policy.set.<NAME>'] = ''` empties that one variable and keeps the operator's own rules. **A thread opened with `/new` does not take the setting.** |

- **L6, the operator's own instructions.** `developerInstructions` **replaces** `developer_instructions` of the config; it
  is not added to it. `config/read { cwd, includeLayers: true }` gives the text that counts in that folder: a trusted
  project's own, else the home config's. A project that is not trusted is in `layers` with a `disabledReason`, and its
  text does not count yet. A worktree has the trust of its repository. So Harnu sends the operator's text, a blank
  line, and its own, and sends nothing of its own when it cannot tell (`adapter.mjs`: on a start, a resume and a fork).
- **L6 also found that Codex trusts a folder without asking.** A `thread/start` whose sandbox may write, from the
  request or from the config, saves an unknown folder as `trusted` in `config.toml`, and that project's config counts at
  once. Plain `codex` asks "Trust this folder?" first. A read-only start saves nothing. The operator decided that Harnu
  must not cause it: see T1.
- **L7, one writer for each conversation.** While a plain terminal has a conversation open, `thread/resume` elsewhere
  fails with `thread <id> already has an active writer`. The daemon that a plain `codex` starts keeps it for about a
  minute after the terminal quit (61 s here, 62 s in a second session's run). `thread/fork` works meanwhile.
- A thread opened with `/new` in the terminal gets neither the instructions nor the MCP server, since Codex starts it
  and not Harnu. It gets the MCP server when its row is opened again.
- An MCP tool without `readOnlyHint` makes Codex's terminal ask before each call, under a policy that asks (next section).
- **L5 decided how Harnu gives Codex its MCP server.** The operator chose to hide the token from the commands and to
  give each session one of its own that ends with it. The checks below are of that.
- **L6 leaves out one read.** Once in about 90 runs, the first turn of the very start that trusted the folder still had
  the home config's text. The check no longer reads that turn.

## Harnu's MCP server in a session

`SCENARIOS=mcp.mjs ./run.sh`, results in `2026-12-30-mcp.json`: Harnu's own adapter and its own list of session tokens,
with a server played by the check. **All pass.** The real server's side is in `tests/agent-session-mcp.test.ts`.

| Conversation                                           | Harnu's tools | A command there reads the token |
| ------------------------------------------------------ | ------------- | ------------------------------- |
| The one Harnu starts or resumes, and its subagents     | Yes           | No                              |
| One opened with `/fork`, `/clear`, `/new` or `/resume` | No            | **Yes**, while the session runs |
| Any, when the operator has a server named `harnu`      | Theirs        | No, in the one Harnu starts     |

- **The setting that hides it is per thread,** and Codex gives a thread it opens itself no part of Harnu's `config`. That
  is the accepted gap of the second row. In those threads Codex also writes the token to
  `<CODEX_HOME>/shell_snapshots/<thread>.sh` and removes the file when it stops. After a kill the file stays; the token
  in it is worth nothing by then. The operator's own `notify` program gets the server's environment, so the token too.
- **After the end the token is refused,** and a session opened again has another one.
- **The operator's `shell_environment_policy` holds** beside Harnu's one line: `exclude`, `set` and `include_only`.
- **An operator's `[mcp_servers.harnu]`** with a `url` would be replaced without a word, and one with a `command`, also a
  switched-off one, makes `thread/start` fail. So Harnu reads `config/read` first and leaves its own out.
- **The question before a tool** is `mcpServer/elicitation/request`, which Harnu does not answer. It is no row with
  buttons in the Inbox; the session's state says that it waits. None of Harnu's verbs has a `readOnlyHint`, so
  Codex asks before each of them, where its policy asks at all. A second session measured which do:

| The thread runs with                                                    | A call to one of Harnu's verbs                                 |
| ----------------------------------------------------------------------- | -------------------------------------------------------------- |
| Harnu's Ask or Read only; own `on-request` or `on-failure`, any sandbox | asks                                                           |
| own granular policy with `mcp_elicitations = false`                     | asks                                                           |
| **Harnu's Bypass; own `never` with `danger-full-access`**               | **runs with no question**                                      |
| own `never` with `read-only` or `workspace-write`                       | never runs ("requires approval, but approval policy is never") |

- **More places where the token can be read,** from the same run: a command in a `/side` or `/btw` chat; a command outside
  the sandbox, with `ps eww` on Codex's server (on Linux `/proc/<pid>/environ` should give the same; not tested); a hook of
  the operator's config that they trusted. Not: a plain or login-shell command, `!`, `/compact`, `/plan`, `/init`, `/review`,
  `/rename`, or an MCP server of the operator's own.
- **Harnu's main token is in no Codex process,** but `harnu.mcp.json` in Harnu's data folder has it, and a command can read that
  file in the Ask sandbox too, as with every client. Without a network it cannot use it there.

## T1: whether a folder is trusted, and what a start leaves behind

Added on 2026-12-30. `SCENARIOS=trust.mjs ./run.sh`, results in `2026-12-30-trust.json`: Harnu's own adapter in a home that
trusts nothing. **214 of 214 pass.** The proof is the operator's `config.toml`: no start added an entry, and trusting exactly the
folder a message names was enough for the next start.

- **What Harnu does.** Before a new thread that could write it starts a second Codex, in a home of its own whose config holds
  only the operator's list of projects, and asks it there. `thread/start` with no wishes answers `workspaceWrite` and
  `on-request` in a trusted folder, `workspaceWrite` and `untrusted` in one marked untrusted, and `readOnly` in an unknown one.
  No document says so. Harnu therefore asks about a folder nobody trusts first, and starts nothing that writes when an answer is
  not one of these.
- **That folder must be a repository of its own.** Codex takes a `.git` folder for a repository only with a `HEAD` in it, else it
  goes on up. With an empty `.git` the answer was about whatever lies above Harnu's data folder: a home folder under git, a
  worktree, a marker. Then every session that writes was refused. So the folder has a `HEAD`, and the question goes without
  the operator's markers. The second Codex also runs in it: started below a trusted repository whose settings turn plugins
  on, it asked the network for them. Checked against a real Codex (`trust-above.mjs`): eleven kinds of home folder, each
  trusted, marked untrusted or neither, also with a data folder that is a link or a repository itself.
- **Which folder has to be trusted is Codex's answer too:** the repository for a worktree, wherever it is, and the folder itself
  without git. **One answer does not cover every worktree** where git keeps the repository in a folder not named `.git`: a bare
  repository such as `store.bare`, one made with `--separate-git-dir`, a submodule. There Codex names the worktree itself, and a
  second worktree needs an answer of its own. Checked: worktrees inside and outside the repository, detached, through a link, with settings of
  their own, of a bare repository, of one with `--separate-git-dir` and of a submodule; no git, with and without a `.codex`; the
  home folder.
- **A folder without git and without a `.codex` is never saved,** so it starts at once, unless `project_root_markers` (below)
  says otherwise. A read-only start, a resume and a fork save nothing.
- **`/new` in the terminal saves nothing either** (added on 2026-12-31, `trust-new.mjs`, `2026-12-31-trust-new.json`). Codex
  saves a folder only when `thread/start` names it, and the terminal sends `cwd: null`, read on the wire. Tried in folders
  nobody trusts: a read-only start, and a session resumed or forked with each posture, with no sandbox, `workspace-write` and
  full access in the operator's config. The same start with the folder named does save it.
- **A `.codex` and a start go by different trust.** Codex loads the settings of a `.codex` by the entry of the folder it is in,
  then of the checkout, then of the repository. What a start saves goes by the start folder's own entry, then the
  repository's. So in `Q/a/c`, with only `Q/a` trusted, Codex loads `Q/a/.codex` and saves `Q` as trusted; the same below a
  worktree that has an entry of its own. Harnu took "every `.codex` here is trusted" for enough, and now asks about the
  start folder too. That question may not load the settings, so the list goes in without any trust: each `trusted` as
  `untrusted`, every other entry without a level, which still hides the one above it. "Untrusted" then means trusted.
- **`project_root_markers`, outside git.** With a marker in the start folder or above it, a start that may write saves the
  **start folder**, also when the folder with the marker is trusted or marked untrusted. Its trust is not handed down. With
  no marker nothing is saved, and with an empty list only a folder that has a `.codex` itself. Plain `codex` below a marker
  asks about the folder **with the marker**, or nothing at all once that is trusted, so there only an entry in `config.toml`
  helps. In a repository the setting changes nothing about what is saved. A `.git` folder without a `HEAD`, as a failed clone
  leaves it, is no repository: there the markers count. `config/read` shows the setting of a trusted project
  too, but Codex ignores it for this: Harnu takes the highest layer that is not a project's. A value of the wrong type makes
  `config/read` and every start fail. So does a trusted project's own `config.toml` that Codex cannot read, and only for
  folders in that project; Codex names the file only when it is no TOML.
- **Codex's own home is no project's `.codex`** to the operator's Codex, but it is to the second one. Without a marker or git
  Codex saves nothing in the folder that holds it; with one it does.
- **What the second Codex needs besides the list.** With an empty config it fetched plugins, read the login shell's
  profile and opened a connection to its model. Five settings turn that off: with them no request left the machine,
  without them it asked `api.github.com`, `api.openai.com`, `chatgpt.com` and `github.com`.
- **Cost,** ten starts each: 209 to 278 ms with the check, 75 to 137 ms without, 131 ms more at the median. In a
  repository with a `.codex` of its own, 134 ms more (264 to 280 ms).
- **What is left:** the few milliseconds between the answer and the start. A computer whose `/etc/codex` settings set a sandbox
  gives other answers; there Harnu starts no session that writes, and says so.

## Ten cold launches

The start deadline (`liveness.firstEventMs`), measured in an isolated Harnu window on 2026-12-30, one launch at a time,
from `ptyCreate` to `identity.bound` in the window: 492, 240, 175, 294, 342, 292, 258, 270, 284 and 256 ms. The machine
was busy (load average 65 to 83), and the first launch was the first ever in that Codex home. The slowest is taken as
p99: 3 × 492 ms, rounded up to 5 s as for Antigravity, is **5 s**. Results: `2026-12-30-launches.json`. The clock starts
when the adapter tells `session.started`, which is after Codex answered, so a hang at the start shows as a launch error
and not as "no signal" (ADR-0028 §5).

## The operator's `~/.codex`

Names, sizes and times only, 8,443 entries, before and after. No entry changed during S1 to S10. Over the R runs two did,
`models_cache.json` and `logs_2.sqlite-wal`. The first changed exactly 270 s after its last change, which is the refresh
interval of the operator's own daemon (F1 found the same); that daemon was running, and no harness process has that folder
as its home. The same two files changed over the later runs with the lost connection, and no other.

## In Harnu's window

A second, isolated Harnu with a scratch home, the mock model and only the system's PATH, as when it is opened from the
Dock. The login shell of the scratch home knows where `node` and `codex` are.

| Step                                | Seen                                                                                      |
| ----------------------------------- | ----------------------------------------------------------------------------------------- |
| New session                         | idle, one server                                                                          |
| A turn that asks for a command      | working, needs input (also in Needs attention), working, idle                             |
| Footer                              | `0%` of the context and the tokens of the latest turn                                     |
| `/quit` before any turn, open again | no server while closed; the same thread after                                             |
| The first turn, after that reopen   | no token count: Codex sends no total for a thread with no turn, so the start is not known |
| `/quit` after a turn, open again    | the same thread, its history on screen, the prompt sent once                              |
| `/new` in the terminal, then a turn | **the dot stays idle**: Harnu does not follow the terminal (pull request 3 changes this)  |
| Close the row                       | no server and no process left                                                             |
| Open an ended row before any probe  | the same thread; its first prompt ran once                                                |
| A second new session in the folder  | a new row, a thread and a server of its own                                               |
| Close a row that is still starting  | its server and terminal go; the other sessions stay                                       |

**On 2026-12-30** (pull request 4), again with a scratch `HOME` and `CODEX_HOME`, read back from the environment of the
app's process:

| Step                                       | Seen                                                                                                  |
| ------------------------------------------ | ----------------------------------------------------------------------------------------------------- |
| New session and a first turn               | the model is given Harnu's text once, beside Codex's base text                                        |
| Allow, Deny, and an answer in the terminal | the file appears only after Allow or a yes in the terminal; the row leaves each time                  |
| `/new`, then a turn                        | the row is the new conversation, and the one before has a row of its own; no conversation shows twice |
| Harnu quits and starts again               | every conversation is listed; opening one shows its history                                           |
| `/quit`                                    | the row stays and its server is gone                                                                  |
| Fork session                               | the copy opens with the history and takes a turn                                                      |
| A Codex started in a plain terminal        | its row shows by itself, about 25 s after its turn, while another Codex session ran in Harnu          |

**Found here, not Codex's:** choosing **Fork session** while a terminal has the focus makes the row but leaves the old
session on screen; click the new row to start it. Closing the menu hands the focus back to the terminal, which selects
its tab again. The code is shared by every client and was there before.
