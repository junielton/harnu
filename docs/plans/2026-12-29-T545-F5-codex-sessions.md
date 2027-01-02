# T545 F5: Codex sessions in Harnu — Implementation Plan

**Builder: Opus.** This unit starts a real client and decides which of its calls run: an Inbox answer lets a command
through. An Opus worker builds each pull request, and a second session checks it.

**Status:** outline and its five choices approved by the operator, 2026-12-29. Pull request 1 is built in the branch
that adds this file. Pull requests 2 to 4 are planned at the depth the code supports today; the table in
"What the 0.180 recheck can change" marks what is not settled.

> **For agentic workers:** REQUIRED SUB-SKILL: use superpowers:executing-plans to implement one pull request at a time,
> task by task. Steps use checkbox (`- [ ]`) syntax for tracking. In pull requests 2 to 4 a task names its files,
> interfaces and tests; write the failing tests first, run them red, implement, run them green, commit.

**Goal:** With the experimental Codex client on, the operator starts a Codex session from Harnu, sees its state and
tokens, answers its approvals in the Inbox, and resumes it.

**Architecture:** One Codex app-server per session, run through the server port (F3). The adapter creates the thread
over its own JSON-RPC connection (F4), binds the row from the answer, names the thread, and returns the terminal's
spec: `codex --remote unix://<socket> resume <thread id>`. Notifications become adapter events; approval requests
become Inbox event rows (F2). The Inbox opens and keeps such a row only for a session Harnu runs (pull request 1).

**Tech stack:** TypeScript (Electron main and renderer), Vue 3, vitest, `ws`, Codex CLI 0.180.0.

**Sources:** the approved outline (mission `mnt-a6a529f6`); main plan
[`2026-12-12-T545-F-codex-adapter.md`](2026-12-12-T545-F-codex-adapter.md) §5, §6 and F5; F1 study
[`T545-F1-codex-app-server-spike.md`](../studies/T545-F1-codex-app-server-spike.md); ADR-0028 §2 to §8; the F2, F3 and
F4 unit plans of 2026-12-21; the 0.180.0 protocol schema in `tests/fixtures/codex/0.180.0/schema/`; card T114.

**Base:** `integration/T545-track-f`, never `main`. **Depends on:** F2, F3, F4, BUG-24, BUG-25 (all merged there).
**Order:** 1, 2, 3, 4. Each starts from the merged one before it.

## The operator's choices (2026-12-29)

1. **Folder on a command row:** always shown. In the session's own folder, Allow stays one click. In any other folder,
   Show full call comes first.
2. **File changes:** the row shows the changes Codex sent just before the request, under the same item id. If they are
   missing, there is no Allow.
3. **Anything else that changes what is allowed** (network access, extra permissions, a wider write folder) counts as
   hidden until the call is opened. "Allow always" is not offered.
4. **No `-c` flags.** Harnu's settings go in the `config` field of `thread/start`. Codex marks `-c` deprecated.
5. **Sign-in:** builders use a fake model and a scratch Codex home, never `~/.codex`. A check with the operator's real
   account is optional, and the operator runs it.
6. **Read-only posture:** offered, with the approval policy `on-request` (2.2).
7. **The session list is reused for up to 10 minutes** while no Codex session runs (4.1).

## What the code does not do today

Found while planning. The outline assumes each of these, so each has a task below.

| Missing                                                                                                                                                                                                  | Task |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---- |
| A `state.changed` an adapter emits over its own connection never reaches the state dot. Only the hook bridge feeds the task-state hub (`src/main/detect/task-state-hub.ts`).                             | 2.4  |
| Nothing reads `turn.completed` or `telemetry.updated`. The telemetry store takes Claude's status line and companion only, and `SessionTelemetry` has a context percentage but no token count.            | 2.5  |
| Nothing calls `AgentAdapter.interrupt`. F5 implements and tests the command and adds no button; the operator still interrupts with Esc in the terminal.                                                  | 2.6  |
| Harnu never parks another client's session (ADR-0028 §8, "an agent PTY is never parked"). F5 proves that `release(ref, 'park')` stops the server and that resume restores history. It leaves the policy. | 2.6  |
| The connection client says `reconnected` and `gave-up`, but not that the connection was just lost, and `respond` does not say when it dropped a late answer.                                             | 3.1  |
| `resolveAgentLaunch` passes no `instructions` and no `mcp`, for any client.                                                                                                                              | 4.3  |
| The shared launch code has no fork: `AgentLaunchOptions` can only start or resume.                                                                                                                       | 4.2  |

## Global constraints

- **Nothing but the operator's click may ever allow a request.** A teardown, a lost connection, an error or a timeout
  answers nothing.
- **Harnu never answers a server request it does not understand**, not even with an error: the first answer wins (F1
  S3), so an error would settle a prompt that belongs to the operator in the terminal.
- **No test or check touches `~/.codex`.** Every Codex process, `codex --version` included, runs with `HOME` and
  `CODEX_HOME` under a scratch folder. Unit tests start no Codex at all.
- **No experimental method.** Amended 2026-12-31 (BUG-37): Harnu connects with `experimentalApi: true`, because
  without it Codex drops `additionalPermissions` from an approval request and a row cannot say what its Allow gives.
  What else that mode changes is in `docs/studies/T545-BUG37-codex-experimental-mode.md`. No method outside the declared usage
  (`src/main/providers/codex/contract/contract.ts`). A new method is declared there first.
- **Provider-neutral.** No file outside `src/main/providers/` compares a provider id to a literal
  (`tests/agent-adapter-seam.test.ts`), and no adapter imports `child_process`.
- **The Claude, Copilot and Antigravity bridge tests, corpus snapshots and fixtures do not change.**
- A frame's text, a prompt and a secret are never logged.
- UI work reads `design.md` first and edits it in the same change; new copy goes into `en.json` and `pt-BR.json`.

## Review focus

Inputs the outline implies but does not name. Each has its test in the task shown.

1. **A user-data path with a space or a long name.** macOS caps a Unix socket path at 104 bytes and Harnu's folder is
   under `Application Support`. The socket name stays short, and a path over the limit fails with a clear error (2.2).
2. **Codex's terminal resumes with its own saved settings.** The posture Harnu started the thread with must still hold
   after the terminal attaches (recheck item R4; 2.1).
3. **A request Harnu does not handle** (`item/tool/requestUserInput`, an MCP question, a new kind). Harnu sends nothing,
   and the terminal's prompt still works (2.3, 3.2).
4. **A field a later Codex adds to an approval request.** It counts as hidden, so Allow waits for the full call (3.2).
5. **The server dies while the terminal is open.** Open rows go, the dot reads `unknown`, and closing the session
   leaves nothing running (2.6, 3.4).

---

# Pull request 1: close the leftover Inbox gaps

Provider-neutral, against a fake server-shaped client. No Codex process is launched. **Built in this branch.**

**Files:** `src/main/provider-approvals.ts`, `src/main/provider-approvals-core.ts`, `src/main/adapter-router.ts`,
`src/main/pty.ts`; test `tests/provider-approvals-session-holds.test.ts` (new), which drives the real PTY handlers,
router and Inbox with a fake `node-pty`.

**Interfaces it adds** (the later pull requests rely on the behaviour, not on the names):

```ts
// provider-approvals.ts
export interface SessionHolds {
  runs(address: string): boolean
  resumes(address: string): boolean
  row(harnuSessionId: string): 'starting' | 'bound' | 'unbound' | 'none'
  starts(provider: ProviderId): boolean
}
export function setSessionHolds(h: SessionHolds): void // installed once, by pty.ts
export function noteStraySession(provider: ProviderId, row: string): void
export function reviewApprovals(): void // a launch settled, or a process ended
// adapter-router.ts
export const noteKnownSession: (provider: ProviderId, nativeId: string) => void
```

- [x] **1.1** Write the failing orders for criteria 1 to 5 and commit them red at `20609f2df`.
- [x] **1.2** The router never holds an event of a session Harnu bound before or is resuming.
- [x] **1.3** The Inbox judges a request against what the PTY host runs: open, keep, or refuse. It judges again when a
      launch settles or a process ends, and drops event rows of sessions nobody runs.
- [x] **1.4** After a launch settles or a process ends, the PTY host binds the row again to the session that runs.
- [x] **1.5** ADR-0028 §2, §3 and §4 and the F5 section of the main plan say the same.

**What it asks of the Codex adapter** (ADR-0028 §3): name the thread id in every approval event; name both ids in the
events of a launch or resume; emit nothing more for a row once its launch has thrown.

**Side effect to know about:** after any launch of a client fails, a request for a session Harnu never knew opens no
row until Harnu restarts. One server per session (D-3) does not rule such a request out: a Codex subagent is a thread of
its own on the same server (`Thread.parentThreadId` in the 0.180 schema), and every approval request carries a
`threadId`. Which id a subagent's request carries is not known yet: R8 in task 2.1 finds out, and task 3.5 addresses it
to the parent session.

**Known limits.** The second session's checks of pull request 1 found all but L-5; its names are in brackets. None is
reachable today, because no shipped client raises approvals as events. They are not fixed. Pull request 2 must keep clear of
L-1 to L-4 with one launch in flight per row, one row per thread, and `identity.bound` emitted once per launch. It must keep
clear of L-5 and L-6 by returning the thread id from `launch`. Task 2.3 has the steps and tests for all of it.

| Limit                                                                                                                                                                                                                          | What would make it reachable                                                          |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------- |
| **L-1 (D-3).** Two launches of one row are in flight; one runs and moves to a new id, then the other fails. The row goes back to the old id, and the running session's requests are refused.                                   | A duplicate launch of a row, and a client that moves a session to a new id during it. |
| **L-2 (D-4).** Three launches of one row: two run, the third fails. Both processes end up with one id, and the first loses its requests.                                                                                       | Three overlapping launches of one row.                                                |
| **L-3 (D-5).** A session still starting loses its early request when another row's resume of the same id fails meanwhile.                                                                                                      | Two rows on one session id, during a launch.                                          |
| **L-4 (D-6).** A process ends while another row is resuming the same session. A request the starting one already raised is dropped.                                                                                            | Two rows on one session id, one ending while the other resumes.                       |
| **L-5.** Two launches of one row overlap. One runs with no id yet, the other binds the row and fails. A request of the failed one can still open a row that Allow answers. The running session can also lose its own requests. | A client that returns no id from `launch`, and a duplicate launch of a row.           |
| **L-6 (D-7).** A process learns its id while another row's resume of that same id is in flight, and its row moves to another id before that resume fails. The process's requests stay refused.                                 | A client that returns no id from `launch`, and two rows on one session id.            |

**Acceptance criteria:**

1. A request the old process raises after its row was bound to another session, before or after that process exits,
   leaves no row that Allow can answer.
2. After a re-key, a cancel or a new request reaches the Inbox while another session of the client is starting.
   Nothing is held and dropped after 30 s for a session Harnu already knew.
3. A failed launch's own early request leaves no row that Allow can answer, also with a shared server still running.
4. Two launches of one row in flight, one failing after it got its id: the row stays bound to the running session,
   which keeps its pending rows.
5. Both R2-2 orders of the BUG-24 report leave no old row that Allow can answer.
6. Every order the earlier reports tried still passes. A running session never loses its own row or a held hook call.
7. The three text fixes are in, and the ADR matches the behaviour.
8. The Claude, Copilot and Antigravity bridge tests, corpus snapshots and fixtures have no diff and pass.

---

# Pull request 2: start, resume and show a session

**Files**

| File                                                                                     | Responsibility                                                           |
| ---------------------------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| `src/main/providers/codex/server-spec.ts` (new)                                          | The socket path and the `ServerSpec` of one session's app-server.        |
| `src/main/providers/codex/thread-params.ts` (new)                                        | `LaunchRequest` → `thread/start` and `thread/resume` params. Pure.       |
| `src/main/providers/codex/thread-events.ts` (new)                                        | Notifications → adapter events. Pure fold, one per thread.               |
| `src/main/providers/codex/session.ts` (new)                                              | One live session: lease, connection, thread id, active turn, close.      |
| `src/main/providers/codex/adapter.ts`                                                    | `launch`, `resume`, `interrupt`, `release`; the manifest flags it wires. |
| `src/main/providers/codex/contract/contract.ts`                                          | Declared usage: drop `-c`; add what the recheck confirms.                |
| `src/main/detect/task-state-hub.ts`, `src/main/adapter-router-ipc.ts`                    | State events from a client without hooks reach the hub.                  |
| `src/main/telemetry-store.ts`, `src/main/statusline-parse.ts`, `StatusFooter.vue`        | An adapter's telemetry and token count reach the footer.                 |
| `evals/t545-codex/`, `docs/studies/T545-F5-codex-0.180-recheck.md` (new)                 | The recheck and its result.                                              |
| `tests/fakes/codex-server.ts` (new), `tests/codex-session.test.ts` (new), one per module | A scripted app-server behind the `openSocket` seam of `rpc-client.ts`.   |

### Task 2.1: Recheck the spike on 0.180, before any adapter code

- [x] Run `evals/t545-codex/run.sh` against Codex 0.180.0 in a scratch home, S1 to S10 as they stand.
- [x] Add and run the checks below. Write each result, with its payload, in the new study.
- [x] **If one of S1 to S9 fails, stop, set a blocker on the step and report.** Do not take a fallback silently.

**Done 2026-12-29: every check passes** ([study](../studies/T545-F5-codex-0.180-recheck.md)). No fallback is taken. The
steps below that name a check (R2, R3, R6, R8) were changed by it.

| Id  | New check                                                                                                                                                           |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| R1  | `codex --remote unix://<path>` accepts a socket path that holds a space.                                                                                            |
| R2  | `config: { model_reasoning_effort }` on `thread/start` sets the effort (`ThreadStartParams` has no effort field).                                                   |
| R3  | `codex --remote … resume <id> "<prompt>"` runs the prompt once on that thread.                                                                                      |
| R4  | After the terminal attaches, `approvalPolicy` and `sandbox` are still the ones Harnu set.                                                                           |
| R5  | The answer shape of `item/permissions/requestApproval` (the committed schema holds requests only), for allow and for deny.                                          |
| R6  | What `serverRequest/resolved` looks like after a turn change, and whether a pending request is sent again after a reconnect.                                        |
| R7  | `item/started` with the file changes always arrives before `item/fileChange/requestApproval`, and what `item/fileChange/patchUpdated` changes.                      |
| R8  | Which `threadId` a subagent's approval request carries, the child's or the parent's, and what links the child to its parent before that request (`parentThreadId`). |

### Task 2.2: The server and the thread parameters

**Produces:**

```ts
// server-spec.ts
export function codexSocketPath(dataDir: string, token: string): string // <dataDir>/codex/<8 hex>.sock
export function codexServerSpec(o: {
  bin: string
  key: string
  cwd: string
  socketPath: string
}): ServerSpec
// thread-params.ts
export function threadStartParams(req: LaunchRequest): Record<string, unknown>
export function threadResumeParams(
  req: LaunchRequest & { nativeId: string }
): Record<string, unknown>
export function threadName(req: LaunchRequest): string
```

- [x] Tests, `codex-server-spec`: the argv is exactly `['app-server', '--listen', 'unix://<path>']`, with no `-c`; the
      key is `codex:<row id>`; a socket path over 100 bytes throws an error that names the folder.
- [x] Tests, `codex-thread-params`: postures map as in the table; no posture sends neither field, so Codex's own
      settings decide; model and effort are sent only when set; a posture the manifest does not list throws.
- [x] `threadName` is the first line of the first prompt, cut to 60 characters, else the folder's name.
- [x] Extra arguments go to the terminal's argv after Harnu's own, as for the other clients.
- [x] `thread/resume` also sends `excludeTurns: true`: Harnu does not read the history, and Codex marks sending it whole as
      deprecated (recheck, R6).

| Posture     | `approvalPolicy` | `sandbox`            |
| ----------- | ---------------- | -------------------- |
| `ask`       | `on-request`     | `workspace-write`    |
| `read-only` | `on-request`     | `read-only`          |
| `bypass`    | `never`          | `danger-full-access` |

The main plan leaves the approval policy of `read-only` open; the operator chose `on-request`. Codex then asks before it
runs a command outside the sandbox. A plain file write still fails in the sandbox with nobody asked, under `on-request` as
under `never` (recheck, R4).

### Task 2.3: Launch and resume

**Consumes:** `ServerPort.acquire`, `createCodexRpcClient`, Task 2.2. **Produces:** `openCodexSession(…)` in
`session.ts`, with `ready` (the thread's id), `interrupt()` and `close()`.

Order inside `launch`: probe → `servers.acquire(spec, row id)` → connect (`initialize`, `initialized`) →
`thread/start` → `thread/name/set` → emit `session.started` and `identity.bound` with both ids, then what Codex said
meanwhile → return the terminal's spec and `nativeId`. `resume` does the same with `thread/resume` and no name.

**Changed while building:** the plan emitted `identity.bound` before `thread/name/set`. Harnu now tells nothing until the
terminal can open the thread, so a launch that fails at any step leaves no event behind: no "no signal" row and no
session bound to a thread nobody can open. `session-registry.ts` holds which row runs which thread. A resume of a thread
another row still runs waits up to 2 s for that row to close, because a restart closes and reopens at once, then rejects.

- [x] Two launches in one folder at once each bind to the id in their own answer, in either order of answers.
- [x] A notification that arrives before the `thread/start` answer is replayed to the right row.
- [x] A failure at each step (server, handshake, `thread/start`, `thread/name/set`) rejects with a sentence a person can
      act on, closes the connection, and emits nothing afterwards, even when an answer arrives late.
- [x] The host's `release(row, 'stop')` after a failed launch stops the server.
- [x] **One launch in flight per row** (keeps clear of L-1, L-2 and L-5). Test: a second `launch` or `resume` of a row
      whose first has not settled rejects at once, starts no server, sends no frame and emits nothing; the first one still
      binds and returns. Once the first has settled, either way, and was released, the row can launch again. The host calls
      `release` for a launch that threw: test that the refused call's release does not stop the first one's server.
- [x] **One row per thread** (L-3, L-4 and L-6). Test: `resume` of a thread another row holds, whether that row is live or
      still starting, rejects with a sentence that says it is already open, and leaves the other row's server, connection
      and events alone. After that row is released, the same resume works. Two resumes of one thread in the same tick: one
      wins.
- [x] **`identity.bound` once per launch.** Test: `launch` and `resume` each emit it exactly once, with both ids, also when
      `thread/started` for the same thread arrives before or after the answer, and never again for the life of the session,
      a reconnect included.
- [x] **The thread id comes back from `launch` and `resume`** as `LaunchResult.nativeId` (L-5 and L-6). Test: it equals the
      id in the `thread/start` answer; an answer with no id rejects; an answer to `thread/resume` that names another thread
      rejects, and binds nothing.
- [x] `item/tool/requestUserInput`, `mcpServer/elicitation/request` and an unknown request get no frame back.
- [x] The terminal's argv is `['--remote', 'unix://<path>', 'resume', <id>]`, then extra arguments, then `--` and the
      prompt. Without `--` a prompt that starts with a dash is read as a flag (recheck, R3).
- [x] The manifest turns on `resume`, `launch.effort`, the postures `ask`, `read-only` and `bypass`, `usage: 'live'`
      and `toolRestriction: 'sandbox'`. `answersApprovals` stays off until pull request 3. No screen offers Codex's postures
      yet: the launch form shows what the client's settings descriptor declares, and Codex gets its own in F8.

### Task 2.4: State, and its way to the dot

**Produces:** `createThreadFold()` in `thread-events.ts`: `fold(n: CodexNotification)` and `status(threadStatus)` give
`AdapterEvent[]`, and `activeTurn()` the running turn's id; and `observeRouted(routed, getWindow, keyOf)` in the hub,
added as a router sink.

| Notification                                              | State                           |
| --------------------------------------------------------- | ------------------------------- |
| `thread/status/changed` `active`, no flags                | `working`                       |
| `active` with `waitingOnApproval` or `waitingOnUserInput` | `needs-input`                   |
| `idle`                                                    | `idle`                          |
| `systemError`, or `turn/completed` with `failed`          | `failed`, with `provider.error` |
| `notLoaded`, or the connection is lost                    | `unknown`                       |

A failed turn says `systemError` first and its reason after, in `error` and `turn/completed` (seen on 0.180.0, 5 of 5). So
inside a turn `failed` waits for the reason, and is told once.

- [x] The recorded S3 transcript folds to working, needs-input, working, idle, with no repeated state.
- [x] The `thread/resume` answer's `thread.status` goes through the same fold, after a resume and after a reconnect: a
      client that joins a running thread gets no `thread/status/changed` (recheck, R6).
- [x] A notification of another thread, a subagent's, changes nothing here: only the session's own thread sets its state.
- [x] `usageLimitExceeded` and `rateLimitExceeded` map to `rate_limit`, `serverOverloaded` to `overloaded`,
      `unauthorized` to `auth`, the spend limits to `billing`, any other to `unknown`.
- [x] The hub stores and forwards the state of a client that has no hook source, once. A client with hooks still goes
      through `ingestHook` only: `tests/golden-corpus-events.test.ts` passes unedited.

### Task 2.5: Tokens in the footer

`thread/tokenUsage/updated` arrives once per model response: `last` is that response and `total` the whole thread (F1
S7).

- [x] `turn.completed` carries `total` as `usage` with `scope: 'session'`.
- [x] `telemetry.updated` carries the context window and `last.totalTokens / modelContextWindow` as the percentage; with
      no window it sends no percentage, never a guess.
- [x] The telemetry store gains `ingestAdapter(key, event)`, by the key the row has now. Codex's rate limits never mix with Claude's in the
      fleet figure: they are account-wide per client (ADR-0028 §8).
- [x] After a resume, Codex sends `thread/tokenUsage/updated` at once with the thread's `total` so far (recheck, S8). It
      is the count the next turn starts from, never tokens of a turn.
- [x] The footer shows the tokens of the turn: `total` now minus `total` when the turn started, computed above the
      adapter line (ADR-0028 §3), never by adding up `last`. `SessionTelemetry` and the footer have no token field today: write the chip
      in `design.md` §6 first, then both locale files.

### Task 2.6: Interrupt, release and a server that dies

- [x] `interrupt` sends `turn/interrupt { threadId, turnId }` for the active turn, and nothing when none runs.
- [x] `release(ref, why)` closes the connection and lets go of the server, for `stop` and `park`; `servers()` is empty
      after it, and a second call does nothing.
- [x] After `release(ref, 'park')`, `resume` starts a new server and the same thread id is bound.
- [x] A server that exits on its own emits `provider.error { kind: 'disconnected' }` and `unknown`, once.
- [x] A live pass in a scratch home with the mock model (extend `evals/t545-codex/`): start two sessions together, run a
      turn, close, resume with history, and count the processes left (zero).
- [x] From the final review: a server starts with the login shell's PATH; a new row whose Codex quit is opened again on
      the same thread, without its first prompt; a turn that ended or failed while the connection was down is told; a
      connection that drops again while it joins the thread is not given up at once; a tool policy is refused.

- [x] From the second session's check:
  - A row that goes away while it starts (closed, dismissed, restarted) leaves no server and no terminal. The fault was
    in the shared host, so the fix holds for every client. A folder that is removed meanwhile stays listed until nothing
    runs or starts in it (BUG-13), so the start goes on.
  - An ended row is opened again from what the row itself knows, never from a client probe that may be missing. When
    nobody can tell whether the first prompt ran, it is not sent again. A launch whose terminal never opened sent
    nothing, so the next one carries the prompt.
  - The New session dialog starts a second Codex session in a folder that has one.
  - After a lost connection, `thread/turns/list` says which turn is the last one. A turn whose start was missed shows no
    count, also after a second loss. Codex does not send the total again when Harnu joins between turns, so when tokens
    were used unheard, the next turn has no count either, and the one after it does.

**Known limits:**

- `/new` typed in Codex's terminal moves the terminal to another thread, and Harnu stays on the first (seen on 0.180.0).
  The dot then says idle while Codex works or waits, the footer keeps the old numbers, and opening the row again goes
  back to the first thread. Because of that idle, quitting Harnu or "Restart now" can end a working Codex turn without
  asking (read in the code, not tried). `/resume` in the terminal was not tried and should behave the same. Task 3.6
  fixes it.
- **D5 of the second session's check:** the footer shows no context or tokens until Harnu has probed Codex: up to about 15 s after
  Harnu starts, or for as long as the probe fails. A session started from the dialog's client menu does not meet it.
- **D6 of the same check:** if the window's page reloads (a crash; there is no menu item for it), the Codex row disappears
  while its server and terminal run on until Harnu quits.

**Acceptance criteria** (mission step 2):

1. The spike's checks pass on Codex 0.180.
2. Two sessions started together each keep their own thread.
3. The dot goes working, needs input, idle over one turn.
4. The footer shows the tokens of the turn.
5. A closed or parked session leaves no server running, and a parked session resumes with its history. "Parked" here
   means released for a park; Harnu does not park Codex sessions by itself (see the table above).
6. No test wrote anything under the user's Codex home (names and times compared before and after).
7. CI is green.

---

# Pull request 3: approvals

**Files:** `src/main/providers/codex/approvals.ts` (new, pure mapping), `session.ts`, `rpc-client.ts`, `adapter.ts`;
`src/shared/agent-adapter.ts`, `src/main/approval-parse.ts`, `ApprovalRow.vue`, `design.md` §6, both locale files;
`docs/user/approval-inbox.md`.

### Task 3.1: The connection says when it is lost and when an answer was dropped

**Produces:** `onState?: (s: 'lost' | 'reconnected' | 'gave-up' | 'closed') => void`, with `lost` fired when a ready
connection closes, before any retry; `respond(request, result): 'sent' | 'stale'`, and the same for `respondError`.

- [x] `lost` fires once per loss and never after `close()`. An answer to a request of an earlier connection, or a second
      answer to one request, returns `stale` and sends nothing. The existing `codex-rpc-client` cases stay unedited.

### Task 3.2: Three requests become rows

**Produces:** `approvalEvent(r: CodexServerRequest, items: ItemChanges): ApprovalRequested | null`. The event's
`requestId` is the request's `token`, which no other request of that client ever reuses. `options` is always
`['allow-once', 'deny']`.

| Request                                 | Tool                  | What the row must show before Allow                                                                                                  |
| --------------------------------------- | --------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| `item/commandExecution/requestApproval` | `shell`               | The command and its folder. No command: no Allow.                                                                                    |
| `item/fileChange/requestApproval`       | `apply_patch`         | Each file, its kind and its diff, from the item with the same id, plus `grantRoot` when set. No changes, or an empty list: no Allow. |
| `item/permissions/requestApproval`      | `request_permissions` | The folder and every permission asked for. Always needs Show full call.                                                              |

- [x] A command request passes on, as arguments that count as hidden: a `kind` other than `command` (`writeStdin` sends
      input to a terminal that is already open), `networkApprovalContext`, an `environmentId` other than `local`, and
      **every key this plan does not name**.
- [x] These are dropped, because plain Allow does not apply them: `commandActions`, `availableDecisions`,
      `proposedExecpolicyAmendment`, `proposedNetworkPolicyAmendments`. `reason` is shown and does not count as hidden.
- [x] Changes are kept per item from `item/started` (and `patchUpdated`, after R7) and forgotten at `item/completed` and
      at the end of the turn. A diff is never cut. Changes over 256 KiB count as unreadable: no Allow.
- [x] Every other server request returns `null`, opens no row and gets no answer.

### Task 3.3: The folder on a command row

**Produces:** an optional `sessionCwd?: string` on `approval.requested`, and `cwd` always on the row.

- [x] `callView` counts `cwd` as shown when it is the session's own folder, and as hidden for any other folder, a
      missing one or an empty one. The adapter resolves links in both paths first, so `/tmp` and `/private/tmp` match.
- [x] The row shows the folder for every command, in one place whether the call is open or closed. `design.md` first.
- [x] A client that sends no `sessionCwd` behaves as today: `tests/approval-call-view.test.ts` and
      `tests/approval-row-full-call.test.ts` pass unedited.

### Task 3.4: Answers, answers given in Codex, and a lost connection

- [x] `allow-once` answers `{ decision: 'accept' }` and `deny` answers `{ decision: 'decline' }`. Permission requests use
      the shape R5 found, for this turn only: `{ permissions: <the requested ones>, scope: 'turn' }` allows, and
      `{ permissions: {}, scope: 'turn' }` denies. There is no `decision` field.
- [x] `answerApproval` returns `already-settled` when `serverRequest/resolved` came first, `expired` when `respond` says
      `stale`, and `allowed` or `denied` only when the answer was sent.
- [x] `serverRequest/resolved` closes the row: `provider-ui` while the turn runs, `cancelled` once it has ended. Codex sends
      it after `turn/completed` when Harnu interrupts the turn, and before it when the operator presses Esc in the terminal
      (R6), so both orders need a test.
- [x] On `lost`, every open row of the session goes before any retry. After a reconnect the adapter subscribes to the
      thread again; a request Codex sends again opens a new row under a new token.
- [x] `answersApprovals` turns on. It turns off again when the probe misses a declared method (F4's gate).
- [x] Live, with the mock model: Allow creates the file, Deny does not, and an answer in the terminal clears the row.

### Task 3.5: A subagent's approval belongs to its parent session

A row stands only for a session Harnu runs, and Harnu runs the parent. Under the child's own id, a request opens a row
that stays after the session ends, or opens none once any launch of the client has failed.

**Produces:** `sessionThread(threadId: string): string | null` in `session.ts`: the session's own thread id for that
thread and for every thread below it, else `null`.

- [x] Test first: a request under a child's `threadId` is emitted with the parent's thread id as its native id and opens
      a row at the parent session. Allow and Deny answer the child's request, by its token.
- [x] Test first: that row leaves when the parent session ends, is closed, or loses its connection, and when the child's
      request is resolved. The same holds after another launch of the client has failed.
- [x] A child of a child resolves to the same session. A thread with no known link to the session opens no row and gets
      no answer; the terminal's prompt still asks. A thread opened with `/new` in the terminal is not one of these: it
      becomes the session's own (task 3.6).
- [x] R8 found that Codex sends the child's id. The link comes in an item of the parent thread, before the request:
      `item/completed` of a `collabAgentToolCall` (`senderThreadId`, `receiverThreadIds`), or `item/started` of a
      `subAgentActivity` (`agentThreadId`) when `multi_agent_v2` is on. Codex sends no `thread/started` for a subagent. For
      a request whose link was missed, `thread/read` on its thread gives `parentThreadId`: ask before giving up.
- [x] While a subagent waits, the session's own thread can be `idle` (R8). The dot must still say `needs-input` while a
      row of the session is open. Test first.

### Task 3.6: The row follows its terminal to another thread

`/new` in Codex's terminal opens another thread on the same server. A request of that thread is one the operator must
see, so the row has to be on it before any approval row can be right.

- [x] First, live on the pinned version: record what the server tells Harnu's connection when the terminal runs `/new`,
      and when it runs `/resume`, and how that differs from a subagent's thread. If nothing tells them apart, stop and
      report: a row must never follow a subagent.
- [x] Test first: after `/new` the row is bound to the new thread, with one `identity.bound` and no second row. The dot
      and the footer are the new thread's, and its first turn counts from zero.
- [x] Test first: a request of the new thread opens a row at this session, and Allow and Deny answer it. An open request
      of the thread that was left is dropped, and a late answer to it is refused.
- [x] Test first: closing the row and opening it again resumes the new thread. The first prompt is not sent.
- [x] Test first: while the new thread works, quitting Harnu and "Restart now" ask first, as for any working session.
- [x] Test first: a subagent's thread, and a thread of another session, never move the row.
- [x] The host binds a running row to a new native id for this. Today it does not, so the ADR (§4) says when it may, and
      the known limits L-1 to L-6 are checked again for it.

**A limit to state in the pull request:** Codex says nothing when an answer loses a race (F1 S3). If the operator
answers in the terminal and in the Inbox within the same instant, Harnu can report the Inbox's answer although the
terminal's won. Both are the operator's own clicks.

**Acceptance criteria** (mission step 3):

1. Allow runs the command and Deny does not.
2. An answer given in Codex clears the Inbox row.
3. A lost connection drops every open row.
4. A command in another folder needs the full call opened first.
5. A file change row shows the changes, or offers no Allow.
6. The client reports when an answer was too late.
7. A subagent's request shows at its parent session, and its row leaves with that session.
8. After `/new` in Codex's terminal, the row shows the new thread's state, tokens and approvals, and opening it again
   returns to that thread.
9. CI is green.

---

# Pull request 4: listing, Harnu's own settings, and proof

### Task 4.1: Past sessions

**Files:** `src/main/providers/codex/listing.ts` (new), `adapter.ts`; `externalSessions: 'all'` (D-7).

- [ ] `listSessions` calls `thread/list` with `sourceKinds: ['cli', 'vscode', 'appServer']` and `modelProviders: []`, so
      neither filter hides a session, and maps `id`, `cwd`, `name` or `preview`, `gitInfo.branch` and `updatedAt`.
      `sessionExists` uses `thread/read`: `'unknown'` when no server answers, never `false`.
- [ ] It reuses any live session's server. With none, it starts one for the listing and lets it go afterwards. The host
      asks every 30 s, so with no live session the adapter answers from its last result for 10 minutes; a Rescan or a new
      binding asks again. The operator approved the 10 minutes: a start costs about 50 ms and 80 MB (F1 S10), and a
      fresh Codex home fetches its plugin list.
- [ ] A session with no turn yet keeps its row, which comes from the binding.
- [ ] Once Codex is listed, a running row is re-keyed to its thread id. Move its task state in the hub and its record in
      the telemetry store to the new key in `pty:rekey`, before the renderer asks `hooks:stateFor`. Until then no Codex row
      is ever re-keyed. Test: the dot and the token chip stay through the move.

### Task 4.2: Fork, only if a test proves it

- [ ] Prove it first in `evals/t545-codex/`: `thread/fork` on a thread with history, name it, attach, run a turn, and
      check the source thread is unchanged.
- [ ] **If it holds:** `AgentLaunchOptions` gains `forkFromNativeId`, `resolveAgentLaunch` calls `adapter.fork`, and the
      manifest says `fork: true`. **If not:** the flag stays off, the menu item stays hidden, and the study says why.

### Task 4.3: Harnu's instructions and MCP server

> **Decided by the operator on 2026-12-30:** the token is hidden from the commands Codex runs, and each session gets its
> own, which stops working when the session ends. A conversation opened in Codex's terminal can still show it while the
> session runs; the user docs say so. Nothing is allowed in advance.

The part most likely to grow: no client gets either through the shared launch code today.

**Produces:** `resolveAgentLaunch` fills `LaunchRequest.instructions` when the manifest says
`instructionInjection: 'append'`, and `LaunchRequest.mcp` when it says `mcpRegistration: 'launch'`.

- [ ] Instructions go to `developerInstructions` on `thread/start` and `thread/resume`; never `baseInstructions`, which
      replaces Codex's own. (Found in review: `developerInstructions` replaces the operator's `developer_instructions`,
      so Harnu reads those first with `config/read` and sends them before its own.)
- [ ] The MCP server goes in `config['mcp_servers.harnu']` with its URL and `bearer_token_env_var`. The token is in the
      server's environment, named in `secretEnv`: never in the config, argv or a log.
- [ ] A session gets the MCP server only where a Claude session would: one started by an agent, or in a blocked folder,
      gets none, and a resume is judged again.
- [ ] Copilot and Antigravity launch byte for byte as before (their manifests say `none`).
- [ ] The environment doc is written for Claude Code. Read it for claims that are false in a Codex session, and follow
      the harnu-awareness skill: an agent-facing change edits `docs/harnu-features.md` and bumps its marker.

### Task 4.4: The start deadline, user docs and the live check

- [ ] Ten timed cold launches, from the PTY request to the first event. `liveness.firstEventMs` is three times the p99,
      rounded up to 5 s (ADR-0028 §5). Record the numbers in the study and the ADR's table.
- [ ] `docs/user/sessions.md`, `approval-inbox.md` and `settings.md`: how to turn the client on, what works, and what
      does not yet (no guard, no dispatch, no automatic parking). `CHANGELOG.md`, `### Added`.
- [ ] A live run in a separate Harnu window (`docs/dev/live-verify-second-instance.md`), scratch home, mock model:
      start, approve, deny, answer in the terminal, close, resume, list. Compare `~/.codex` names and times around it.

**Acceptance criteria** (mission step 4):

1. Past Codex sessions show in Harnu and can be resumed.
2. A Codex session gets Harnu's instructions and MCP server.
3. The start deadline comes from ten timed cold launches.
4. Fork is offered only if a test proves it.
5. The user docs cover Codex sessions.
6. A live run in a separate Harnu window works from start to resume.
7. CI is green.

---

## What the 0.180 recheck can change

| If the recheck finds                              | Then                                                                                                                      |
| ------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| S1 fails: the terminal cannot attach after a name | Stop and report. The main plan's §5.1 fallback sends the first prompt over the protocol; it changes how a session starts. |
| R1 fails                                          | The socket moves to a short folder without spaces, readable only by the user (2.2).                                       |
| R2 fails                                          | `launch.effort` stays off; the effort field is hidden (2.2, 2.3).                                                         |
| R3 fails                                          | The first prompt goes through `turn/start` after the terminal attaches (2.3).                                             |
| R4 fails                                          | Stop and report: a session could run under a looser policy than the operator chose.                                       |
| R5 finds no shape that grants for one turn        | Permission rows offer Deny only (3.2, 3.4).                                                                               |
| R6 shows no resend after a reconnect              | After a loss the operator answers in the terminal; the row does not come back (3.4).                                      |
| R7 shows a request can come before its changes    | That row has no Allow, as choice 2 says (3.2).                                                                            |
| R8 shows no link from a child to its parent       | Stop and report: a subagent's request could not be placed, and would be answered in the terminal only (3.5).              |
| S6 fails: `config` does not scope MCP to a thread | One server per session still isolates it, but the way in is open again: stop and report, since `-c` was ruled out (4.3).  |

## Not in F5

The tool-call guard (F6), the "Run with" picker and dispatch (F7), settings (F8), the Scheduler (F9), messages (F10),
measurement and Windows (F11), "Allow always", automatic parking of Codex sessions, and the operator's own daemon.
