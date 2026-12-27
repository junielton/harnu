# T545 F2: The Approval Inbox from adapter events — Implementation Plan

**Builder: Opus.** This unit decides which tool calls a client runs: an Inbox answer reaches a live session
and lets a command through. It touches the tool-call approval path, so an Opus worker builds it.

**Status:** approved by the operator, 2026-12-21.

> **For agentic workers:** REQUIRED SUB-SKILL: use superpowers:executing-plans to implement this plan task by
> task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A server-shaped client (Codex, F5) can put an approval into the existing Approval Inbox by emitting
`approval.requested`, the operator's Allow or Deny reaches that adapter's `answerApproval`, and the row leaves
when the client says the request is settled (`approval.resolved`) or the session ends. Copilot's and
Antigravity's hook path, and Claude, behave exactly as before.

**Architecture:** The Inbox core (`src/main/provider-approvals-core.ts`, stp-18) gains a second kind of row
beside today's parked hook gate: an **event row**, opened from a routed `approval.requested`, with **no Harnu
timeout** (the client holds the request until someone answers it, F1 S3). The shell
(`src/main/provider-approvals.ts`) feeds event rows from a router sink and answers them through
`adapterFor(provider).answerApproval`. The renderer keeps one queue and one row component; the IPC answer
gains a `reason` so a late click says why it answered nothing.

**Tech stack:** TypeScript (Electron main and renderer), Vue 3, vitest.

**Sources:** main plan [`2026-12-12-T545-F-codex-adapter.md`](2026-12-12-T545-F-codex-adapter.md) §5.3, §7
F2, D-4; F1 study [`T545-F1-codex-app-server-spike.md`](../studies/T545-F1-codex-app-server-spike.md) S3 and
"What each result decides" (D-4 row); ADR-0028 §3 and §4; the stp-18 Inbox
(`provider-approvals-core.ts`, `provider-approvals.ts`, `approval-parse.ts`,
`src/renderer/src/stores/session-approvals.ts`, `ApprovalRow.vue`).

**Base:** `integration/T545-track-f`. **Depends on:** F1 (done). **Parallel with:** F3, F4 (no shared file
except `CHANGELOG.md`; rebase on whichever lands first).

## Amendments (2026-12-26, extended 2026-12-27)

These win where they differ from the text below. They come from the build, the review and the
verification of PR #703. The operator approved amendment 1 and the behaviour of the fixes in 2 to 6; the
mechanism each one describes is the builder's.

1. **The IPC answers hook rows as before (Task 3, Step 3).** `tests/provider-approvals-gate.test.ts` calls
   the handler synchronously and expects exactly `{ ok }`, and it must pass unedited. So `hook:respond`
   returns `inbox.answer(...)` only for an event row, open or recently closed (new `isEventRow(requestId)`);
   a hook row or an unknown id goes through `respond` and answers `{ ok }` with no reason, which the
   renderer reads as `expired`.
2. **A session's end finds its rows after a re-key.** `pty:rekey` releases the router's binding, and the
   PTY host then ends the session naming only its row, so the routed address is the row id. The shell
   keeps each row's bound address from `identity.bound` (at most 4096, oldest dropped first) and reads it
   for an event that names no native id. It applies to **event rows only** (new
   `cancelEventsFor(address)`). A hook row is cancelled by the routed address, as before this amendment:
   otherwise the late exit of a closed, re-keyed session would cancel the held call of the reopened one.
   So a hook call held when its re-keyed session ends waits out its own 3.5 s window; with no click, the
   client gets no decision.
3. **A request that named only its row before its identity was bound** moves to the bound address on
   `identity.bound` (new `rebind(harnuSessionId, address)`): same Inbox id, and
   `hook:approval:pending` is sent again so the renderer replaces the row in place.
4. **A reused request id is not a replay.** `open` returns `null` only when the open row has the same tool,
   the same input (deep equality, key order ignored) and the same buttons. Otherwise the old row closes
   with `by: 'superseded'` and a new row opens, so Allow never approves a call its row did not show.
   The row keeps a copy of the input, so an object the client changes in place is a different call too.
   A client that reuses an id for an identical call reads as a replay; F5 settles its open requests when
   its server is lost.
5. **No Allow for an input the row cannot show.** When `input` is not an object (a string, an array, null),
   `answers` never holds `'allow'`; Deny stays if the client offers it. An input that cannot be copied
   (it holds a function, or throws when read) counts as unreadable and never throws out of the sink.
6. **A row bound to another session drops the old session's event rows.** When `identity.bound` gives a row
   a different address, the event rows under the previous one close with `by: 'cancelled'` and no adapter
   call: a late exit of the old process names only the row, so it could no longer reach them. The same
   bind again closes nothing, and hook rows are left alone. `tests/pty-agent-launch.test.ts` (outside the
   Files table) covers this and amendment 2 through the real PTY handlers.

## The operator's answers that shape this unit (2026-12-21)

- **Scope (F2 planning, question 1):** event-fed rows in the existing Inbox, no Harnu timeout, **Allow and Deny
  only** (`allow-once` and `deny`; no "Allow always" in F2), a new toast for a late click, and the main plan's
  sentence about Shadow mode, the responder ramp and Sentinel dropped: none of the three exist in the merged
  code (native interception was removed; stp-18 restored only the provider Inbox).

## Global constraints

- **Never an allow the operator did not give.** An event row is answered only by the operator's click. A
  teardown, a session end, a client restart or any error answers nothing; the client's own prompt still asks.
- **Hook rows are untouched.** `park`, `respond`, `cancelFor`, `list`, `close` keep their signatures and
  behaviour; the existing `tests/provider-approvals.test.ts`, `tests/provider-approvals-gate.test.ts`,
  `tests/hook-bridge-provider-route.test.ts`, `tests/hook-bridge.test.ts`, `tests/golden-corpus.test.ts` and
  `tests/golden-corpus-events.test.ts` pass **unedited**.
- **Claude never reaches it.** An `approval.requested` routed for the default provider is ignored.
- **The adapter's request id is not the Inbox's id.** The Inbox mints its own `requestId` (a UUID) for every
  row; the adapter's id stays in main and never crosses IPC.
- **Provider-neutral.** No file outside `src/main/providers/` compares a provider id to a literal
  (`tests/agent-adapter-seam.test.ts`). Whether a client gets event rows is read from its adapter and manifest.
- **IPC input is validated before it touches the map** (lesson security/001), as `hook:respond` does today.
- English only. New copy goes into `en.json` and `pt-BR.json` in the same commit.

## Interfaces this unit produces

In `src/main/approval-parse.ts` (the input type lives here so the core can import it without a cycle):

```ts
/** What a routed approval.requested opens (the shell builds it from the RoutedEvent). */
export interface EventApprovalInput {
  provider: string
  /** The routed address (`codex:<thread id>`), the key the sidebar rows and cancelFor use. */
  address: string
  ref: SessionRef
  /** The adapter's own request id (Codex: the JSON-RPC id, as a string). Main-process only. */
  adapterRequestId: string
  tool: string
  input: unknown
  /** ADR-0028 §3 options. Allow is offered only with 'allow-once', Deny only with 'deny'. */
  options: AdapterApprovalAnswer[]
}
```

`PendingApprovalWire` changes:

- `deadlineMs: number | null`: `null` for an event row (no Harnu timeout).
- New optional `answers?: Array<'allow' | 'deny'>`: the buttons the row shows. Absent means both (every hook
  row). An event row sets it from `options`: `'allow'` when `options` has `'allow-once'`, `'deny'` when it has
  `'deny'`, in that order.
- New `parseEventApproval(e: EventApprovalInput, meta: { requestId: string; createdAtMs: number }):
PendingApprovalWire`: `sessionId = e.address`, `provider = e.provider`, `cwd` = `input.cwd` when `input` is an
  object and `cwd` is a string, else `''`; `toolName = e.tool`; `toolInput` through the existing
  `normalizeInput`; `summary` through `toolSummary`; `deadlineMs: null`.

In `src/main/provider-approvals-core.ts`:

```ts
export type EventApproval = EventApprovalInput

export type AnswerOutcome =
  | { ok: true }
  | { ok: false; reason: 'expired' | 'closed' | 'answered-in-client' | 'not-offered' | 'failed' }

export interface ApprovalInboxDeps {
  // existing: send, windowMs, now, newId
  /** Send an event row's answer to its adapter. Absent: event rows cannot be answered ('failed'). */
  answer?: (
    provider: string,
    ref: SessionRef,
    adapterRequestId: string,
    answer: AdapterApprovalAnswer
  ) => Promise<'allowed' | 'denied' | 'expired' | 'already-settled'>
}

export interface ApprovalInbox {
  // existing: park, respond, cancelFor, list, close (signatures unchanged)
  /** Open an event row. Returns its Inbox id, or null when the same (address, adapterRequestId) is open. */
  open(e: EventApproval): string | null
  /** The client settled a request itself. Closes the row; false when none was open. */
  settledByClient(address: string, adapterRequestId: string, by: ApprovalResolvedBy): boolean
  /** The operator's click, for both kinds of row (the IPC calls this, never `respond`). */
  answer(requestId: string, decision: 'allow' | 'deny'): Promise<AnswerOutcome>
}
```

`AdapterApprovalAnswer` is `ApprovalAnswer` from `src/shared/agent-adapter.ts`, imported under that alias
because the core already exports its own `ApprovalAnswer` (`'allow' | 'deny' | null`).

The IPC `hook:respond` answers `{ ok: true } | { ok: false; reason? }`. The renderer treats a missing reason as
`'expired'`.

## Edge cases and refusals

| Case                                                                                                                                                                         | What happens                                                                                                                                                                                                                                                                                                                                                                             |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `approval.requested` from Claude (the default provider), from a provider whose client is off, or from an adapter with no `answerApproval`                                    | Ignored: no row, nothing sent. The client's own prompt asks.                                                                                                                                                                                                                                                                                                                             |
| The client's cached manifest is missing (not probed yet) or says `answersApprovals: false`                                                                                   | Ignored, as above. The sink never starts a probe: it runs synchronously on the router's stack (P1).                                                                                                                                                                                                                                                                                      |
| The same `(address, adapterRequestId)` arrives twice with the same tool, input and buttons (Codex replays pending requests to a connection that attaches again, F1 S3)       | `open` returns `null`; one row.                                                                                                                                                                                                                                                                                                                                                          |
| The same `(address, adapterRequestId)` arrives with a different tool, input or buttons (a reused id)                                                                         | The old row closes (`by: 'superseded'`), a new row opens; a click on the old one is `'closed'` (Amendment 4).                                                                                                                                                                                                                                                                            |
| `input` is not an object                                                                                                                                                     | The row opens without Allow (Amendment 5).                                                                                                                                                                                                                                                                                                                                               |
| `options` holds neither `'allow-once'` nor `'deny'`                                                                                                                          | The row opens with `answers: []`: no Allow, no Deny, only the control that opens the session.                                                                                                                                                                                                                                                                                            |
| The operator clicks a button the row did not offer (a stale renderer)                                                                                                        | `answer` returns `{ ok: false, reason: 'not-offered' }`, calls no adapter, sends nothing, and **keeps the row**. Toast `approvalInbox.notOffered`; the renderer puts the row back.                                                                                                                                                                                                       |
| Allow on an event row                                                                                                                                                        | The row leaves at once (`hook:approval:resolved { by: 'harnu' }`), then `deps.answer(…, 'allow-once')`. `'allowed'` → `{ ok: true }`.                                                                                                                                                                                                                                                    |
| Deny on an event row                                                                                                                                                         | Same, with `'deny'`. `'denied'` → `{ ok: true }`.                                                                                                                                                                                                                                                                                                                                        |
| The adapter answers `'already-settled'` (someone answered in the client first; Codex sends no error frame, so the adapter knows it from the `serverRequest/resolved` it saw) | `{ ok: false, reason: 'answered-in-client' }`. Toast `approvalInbox.answeredInClient`.                                                                                                                                                                                                                                                                                                   |
| The adapter answers `'expired'`                                                                                                                                              | `{ ok: false, reason: 'expired' }`. Toast `approvalInbox.expired` (today's text).                                                                                                                                                                                                                                                                                                        |
| `deps.answer` rejects, throws, or is absent                                                                                                                                  | `{ ok: false, reason: 'failed' }` and one `console.error('[provider-approvals] answer failed', provider, err.message)`: no tool input, no arguments. The row stays gone; the client still asks. Toast `approvalInbox.answerFailed`.                                                                                                                                                      |
| A click on an event row that already closed (the client settled it, the session ended, teardown): an in-flight click                                                         | `{ ok: false, reason: 'closed' }`. Toast `approvalInbox.requestClosed`, **not** `expired`: an event row never times out. The core remembers the last 200 closed event row ids (`closedEvents`, oldest dropped first) to tell this case from an unknown id.                                                                                                                               |
| A click on an id no row holds and `closedEvents` does not name (a hook row that timed out, already answered, unknown)                                                        | `{ ok: false, reason: 'expired' }`, as a late hook click is today.                                                                                                                                                                                                                                                                                                                       |
| `approval.resolved { by }` routed for an open event row, any `by` (`provider-ui`; `cancelled`, which includes Codex's `turnTransition`; `timeout`; `superseded`; `harnu`)    | `settledByClient` closes it and sends `hook:approval:resolved { requestId, by }` with the client's `by`.                                                                                                                                                                                                                                                                                 |
| `approval.resolved` for a request no row holds (already answered from the Inbox, or never opened)                                                                            | Nothing. No error.                                                                                                                                                                                                                                                                                                                                                                       |
| `session.ended` for the session, re-keyed or not                                                                                                                             | The existing `cancelFor(address)` closes event rows too (`by: 'cancelled'`), without calling the adapter. The address is the row's bound one (Amendment 2).                                                                                                                                                                                                                              |
| `close()` (teardown, `hook-bridge.ts` near line 690)                                                                                                                         | Hook rows settle as today (`timeout`). Event rows are dropped with `by: 'cancelled'` and **no** adapter call.                                                                                                                                                                                                                                                                            |
| The renderer reloads with an event row open                                                                                                                                  | `hook:approvals:list` returns it, as any row.                                                                                                                                                                                                                                                                                                                                            |
| A session with an open event row is a hibernation candidate                                                                                                                  | It is not one, but **not** because of the open row: `hasPendingApproval` is wired `false` in `pty.ts` (`fleetSnapshot`) and never reads the renderer's queue. These sessions stay unparked because an agent client launches as `kind: 'shell'`, which the hibernation policy never parks. Whoever turns parking on for agent sessions must wire `hasPendingApproval` first; F2 does not. |

## Copy

New keys under `approvalInbox` (complete sentences with a period, design.md §8). Toasts are an existing component,
so design.md needs no new token or variant, but §6 "Needs you rows" describes the rows and their toasts and gains
the event rows (Task 4, Step 0).

| Key                | `en.json`                                                              |
| ------------------ | ---------------------------------------------------------------------- |
| `answeredInClient` | `That request was already answered in the client.`                     |
| `notOffered`       | `Harnu can't give that answer here. Answer it in the client.`          |
| `answerFailed`     | `Harnu couldn't send your answer. Answer it in the client.`            |
| `requestClosed`    | `That request is closed. The client settled it, or the session ended.` |

`pt-BR.json` gets the same four keys, in the same commit, each holding the Portuguese translation of the English
text above: keep its meaning and its two-sentence shape, say "Harnu" as the other `approvalInbox` strings do, and
end each sentence with a period. (The operator's answer, 2026-12-21: the plan does not spell the Portuguese out,
because the English gate allows Portuguese only in locale files.)

`approvalInbox.expired` keeps its text.

## Files

| File                                                  | Change                                                                                                                                                                                                                                          |
| ----------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/main/approval-parse.ts`                          | `EventApprovalInput`; `deadlineMs: number \| null`; `answers?`; `parseEventApproval`.                                                                                                                                                           |
| `src/main/provider-approvals-core.ts`                 | `EventApproval`, `AnswerOutcome`, `deps.answer`; `open`, `settledByClient`, `answer`; event rows in `cancelFor`, `list`, `close`. A second map, `byAdapter: Map<string, string>`, keyed `` `${address}\u0000${adapterRequestId}` `` → Inbox id. |
| `src/main/provider-approvals.ts`                      | `providerAnswersByEvent(provider)`; the router sink opens and settles event rows; `deps.answer` calls `adapterFor(provider).answerApproval`; `hook:respond` awaits `inbox.answer`.                                                              |
| `src/preload/index.ts`                                | `hookRespond` returns `Promise<{ ok: boolean; reason?: 'expired' \| 'closed' \| 'answered-in-client' \| 'not-offered' \| 'failed' }>`.                                                                                                          |
| `src/renderer/src/stores/session-approvals.ts`        | `resolveApproval` picks the toast by `reason`; on `not-offered` it puts the row back.                                                                                                                                                           |
| `src/renderer/src/components/ApprovalRow.vue`         | Show Allow only when `answers` is absent or has `'allow'`; Deny likewise.                                                                                                                                                                       |
| `src/renderer/src/i18n/en.json`, `pt-BR.json`         | The four keys above.                                                                                                                                                                                                                            |
| `tests/fakes/server-approvals-adapter.ts` (new)       | A fake server-shaped adapter whose `answerApproval` records its calls and returns a scripted outcome.                                                                                                                                           |
| `tests/approval-parse-events.test.ts` (new)           | Task 1.                                                                                                                                                                                                                                         |
| `tests/provider-approvals-events.test.ts` (new)       | Task 2.                                                                                                                                                                                                                                         |
| `tests/provider-approvals-events-shell.test.ts` (new) | Task 3.                                                                                                                                                                                                                                         |
| `tests/session-approvals.test.ts`                     | New cases (existing cases unedited).                                                                                                                                                                                                            |
| `tests/approval-row.test.ts` (new)                    | Task 4.                                                                                                                                                                                                                                         |
| `CHANGELOG.md`                                        | One groundwork line (Task 6).                                                                                                                                                                                                                   |

The fake is named `server-approvals-adapter.ts`, not `server-shaped-adapter.ts`, so F2 and F3 (which builds its
own fake for the server port) never create the same file.

---

### Task 1: The wire carries event rows

**Files:** `src/main/approval-parse.ts`; test `tests/approval-parse-events.test.ts` (new).

- [ ] **Step 1: Write the failing test** `tests/approval-parse-events.test.ts`:
  - `it('an event row keys on the address and has no deadline')`: `parseEventApproval({ provider: 'fake-server',
address: 'fake-server:t-1', ref: { nativeId: 't-1' }, adapterRequestId: '7', tool: 'shell',
input: { command: 'touch x', cwd: '/w' }, options: ['allow-once', 'deny'] }, { requestId: 'r-1',
createdAtMs: 10 })` matches this inline snapshot (write it with `toMatchInlineSnapshot()` and check it reads
    exactly so): `{ requestId: 'r-1', sessionId: 'fake-server:t-1', provider: 'fake-server', cwd: '/w',
toolName: 'shell', toolInput: { command: 'touch x', cwd: '/w' }, summary: 'shell(touch x)', createdAtMs: 10,
deadlineMs: null, answers: ['allow', 'deny'] }`.
  - `it('options map to buttons')`: `['deny']` → `answers: ['deny']`; `['allow-always']` → `answers: []`;
    `[]` → `answers: []`; `['deny', 'allow-once']` → `answers: ['allow', 'deny']`.
  - `it('a non-string cwd and a non-object input are tolerated')`: `input: 'raw'` → `cwd: ''`, `toolInput: {}`,
    `summary: 'shell'`; `input: { cwd: 3 }` → `cwd: ''`.
  - `it('the hook parser is unchanged')`: `parseApprovalBody({ session_id: 'copilot:s', tool_name: 'bash',
tool_input: { command: 'ls' }, cwd: '/w' }, { requestId: 'r', provider: 'copilot', createdAtMs: 1,
deadlineMs: 3501 })` has no `answers` key and `deadlineMs: 3501`.
- [ ] **Step 2: Run** `npx vitest run tests/approval-parse-events.test.ts`. Expected: FAIL (`parseEventApproval`
      is not exported).
- [ ] **Step 3: Implement** in `approval-parse.ts`.
- [ ] **Step 4: Run** the test and `npx vitest run tests/provider-approvals.test.ts tests/needs-you-approvals.test.ts`.
      Expected: PASS. Run `npm run typecheck`: the nullable `deadlineMs` must compile wherever it is read.
- [ ] **Step 5: Commit** `feat(T545 F2): the approval wire carries rows a client raised over its protocol`.

### Task 2: Event rows in the Inbox core

**Files:** `src/main/provider-approvals-core.ts`; test `tests/provider-approvals-events.test.ts` (new).

- [ ] **Step 1: Write the failing tests.** Build the inbox with `createApprovalInbox({ send, answer, newId })`:
      `send` records `[channel, payload]`, `newId` counts `r-1`, `r-2`, …, `answer` is a `vi.fn` returning a scripted
      outcome. `E` is the input of Task 1's first test. Use fake timers. One `it` per line:
  - `opens a row with no timer`: `open(E)` returns `'r-1'`; `send` got `hook:approval:pending` with
    `deadlineMs: null`; after `vi.advanceTimersByTime(60_000)` nothing more was sent and `list()` still has it.
  - `the same client request opens one row`: a second `open(E)` returns `null`; `list()` has one row.
  - `Allow answers allow-once and the row leaves first`: `await answer('r-1', 'allow')` → `{ ok: true }`;
    `deps.answer` was called once with `('fake-server', E.ref, '7', 'allow-once')`; the
    `hook:approval:resolved { requestId: 'r-1', by: 'harnu' }` send came **before** `deps.answer` resolved
    (`deps.answer` returns a deferred promise the test resolves after checking `send`).
  - `Deny answers deny`: `deps.answer` got `'deny'`.
  - `already-settled reads as answered in the client`: scripted `'already-settled'` →
    `{ ok: false, reason: 'answered-in-client' }`.
  - `expired reads as expired`: `'expired'` → `{ ok: false, reason: 'expired' }`.
  - `a failing adapter answers nothing and says so`: `deps.answer` rejects with `new Error('socket closed')` →
    `{ ok: false, reason: 'failed' }`; `console.error` was called once and no argument contains `touch x` or
    `/w`.
  - `no deps.answer: failed`.
  - `a button the row does not offer`: `open({ ...E, options: ['deny'] })`, `answer('r-1', 'allow')` →
    `{ ok: false, reason: 'not-offered' }`; `deps.answer` not called; `list()` still has the row; no
    `resolved` send.
  - `the client settled it`: `settledByClient('fake-server:t-1', '7', 'provider-ui')` → `true`, sends
    `resolved { requestId: 'r-1', by: 'provider-ui' }`; a later `answer('r-1', 'allow')` →
    `{ ok: false, reason: 'closed' }` and calls nothing. The same after `cancelFor` and after `close()`.
  - `an unknown id is expired, not closed`: `answer('nope', 'allow')` → `{ ok: false, reason: 'expired' }`.
  - `closedEvents keeps the last 200`: close 201 event rows; the first one's id now answers `expired`.
  - `cancelled (turnTransition) is forwarded as cancelled`.
  - `settled twice, or never opened`: the second `settledByClient` → `false`, no send.
  - `the session ended`: `cancelFor('fake-server:t-1')` → `1`, `resolved { by: 'cancelled' }`, `deps.answer`
    not called.
  - `teardown drops event rows without answering`: one hook row parked and one event row open; `close()` → the
    hook promise resolves `null` and its `resolved` has `by: 'timeout'` (today's); the event row's has
    `by: 'cancelled'`; `deps.answer` not called.
  - `a hook row through answer() keeps today's meaning`: `park(...)` then `answer(id, 'allow')` → `{ ok: true }`
    and the park promise resolves `'allow'`; a second hook row after `vi.advanceTimersByTime(3500)` →
    `answer` gives `{ ok: false, reason: 'expired' }`.
- [ ] **Step 2: Run** `npx vitest run tests/provider-approvals-events.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.** One `pending` map keeps both kinds: `Parked` gains `kind: 'hook' | 'event'` and, for
      events, `{ provider, ref, adapterRequestId, answers }`. `answer` on a hook row calls the existing `respond` and
      maps `false` to `{ ok: false, reason: 'expired' }` (or `'closed'` when `closedEvents` names the id). Every
      path that closes an event row (`answer`, `settledByClient`, `cancelFor`, `close`) adds its id to
      `closedEvents`. On an event row: check `answers`, delete the row and its
      `byAdapter` key, send `resolved { by: 'harnu' }`, then `await deps.answer(...)` inside `try`, mapping
      `'allowed' | 'denied'` → ok, `'already-settled'` → `answered-in-client`, `'expired'` → `expired`.
- [ ] **Step 4: Run** the new test and every test named in Global constraints. Expected: PASS, the old ones
      unedited.
- [ ] **Step 5: Commit** `feat(T545 F2): the Inbox holds a client's own approval until the client settles it`.

### Task 3: The shell feeds event rows from the router

**Files:** `src/main/provider-approvals.ts`; `tests/fakes/server-approvals-adapter.ts` (new); test
`tests/provider-approvals-events-shell.test.ts` (new).

**The fake.** `createServerApprovalsAdapter()` returns an `AgentAdapter` with id `fake-server`, defaults with
`answersApprovals: true`, `toolCallGate: 'none'`, `mintsSessionId: false` (otherwise `COPILOT_MANIFEST_DEFAULTS`
with `provider: 'fake-server'`), a `launch` that throws `new Error('fake: no launch')`, and an `answerApproval`
backed by a `vi.fn` whose outcome a test sets (`setOutcome('already-settled')`, default `'allowed'`). Its `calls`
array records `[ref, requestId, answer, message]`. Register it with
`registerFactoryForTests('fake-server', { make, defaults })`, as `tests/returned-id-binding.test.ts` registers
its fake.

**`providerAnswersByEvent(provider)`**: `false` for `DEFAULT_SESSION_PROVIDER`, for an id `knownProviders()`
does not list, for an adapter without `answerApproval`, and when the cached `clientInfos()` manifest is missing
or has `answersApprovals !== true`. Synchronous; it never probes.

**The sink** (added in `registerProviderApprovals` beside the `session.ended` one, and removed with it):
`approval.requested` → `inbox.open({ provider, address, ref: event.ref, adapterRequestId: event.requestId, tool,
input, options })` when `providerAnswersByEvent(provider)`; `approval.resolved` →
`inbox.settledByClient(address, event.requestId, event.by)`.

- [ ] **Step 1: Write the failing tests** (the real router through `routeAdapterEvent`, the fake adapter in the
      registry, the manifest made available by `await probeManifest('fake-server')`, a fake `BrowserWindow` whose
      `webContents.send` records, `electron`'s `ipcMain` mocked as `tests/provider-approvals.test.ts` mocks it):
  - `a fake client's request shows a row and Allow reaches answerApproval with allow-once` (acceptance 1): route
    `identity.bound row-1 → t-1`, then `approval.requested { ref: { harnuSessionId: 'row-1', nativeId: 't-1' },
requestId: '7', tool: 'shell', input: { command: 'ls' }, options: ['allow-once', 'deny'] }`. A
    `hook:approval:pending` with `sessionId: 'fake-server:t-1'` was sent. The `hook:respond` handler with
    `{ requestId, decision: 'allow' }` returns `{ ok: true }`; `fake.calls[0]` equals
    `[{ harnuSessionId: 'row-1', nativeId: 't-1' }, '7', 'allow-once', undefined]`.
  - `answered in the client removes the row; a late answer is already-settled and no error` (acceptance 2):
    `approval.resolved { requestId: '7', by: 'provider-ui' }` → `hook:approval:resolved { by: 'provider-ui' }`;
    `hook:respond` then returns `{ ok: false, reason: 'closed' }` and the adapter is not called. Second case:
    the adapter returns `'already-settled'` for a row still open → `{ ok: false, reason: 'answered-in-client' }`.
  - `session.ended or cancelled clears every row of that session` (acceptance 3): two requests open on `t-1`, one
    on `t-2`; `session.ended { ref: { harnuSessionId: 'row-1' } }` closes both `t-1` rows and leaves `t-2`; then
    `approval.resolved { by: 'cancelled' }` for `t-2`'s request closes it.
  - `no row for Claude, an off client, an adapter without answerApproval, or a manifest without answersApprovals`:
    four cases, each asserting no `hook:approval:pending`.
  - `an invalid hook:respond payload changes nothing`: `{ requestId: 3 }` and `{ requestId: 'x', decision: 'yes' }`
    → `{ ok: false }` with no `reason`; the row stays.
- [ ] **Step 2: Run** `npx vitest run tests/provider-approvals-events-shell.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.** `deps.answer` is
      `(provider, ref, id, a) => { const ad = adapterFor(provider); return ad.answerApproval ? ad.answerApproval(ref, id, a) : Promise.reject(new Error('no answerApproval')) }`.
      The `hook:respond` handler keeps its validation, then `return (await inbox?.answer(requestId, decision)) ?? { ok: false }`.
- [ ] **Step 4: Run** the new tests plus `tests/provider-approvals*.test.ts`, `tests/hook-bridge*.test.ts`,
      `tests/golden-corpus*.test.ts`, `tests/agent-adapter-seam.test.ts` and `tests/returned-id-binding.test.ts`.
      Expected: PASS, the old ones unedited (acceptance 4).
- [ ] **Step 5: Commit** `feat(T545 F2): a client's protocol approvals open Inbox rows and its answers come back`.

### Task 4: The renderer names a late click and hides an answer it cannot give

**Files:** `design.md`, `src/preload/index.ts`, `src/renderer/src/stores/session-approvals.ts`,
`src/renderer/src/components/ApprovalRow.vue`, `src/renderer/src/i18n/en.json`, `pt-BR.json`; tests
`tests/session-approvals.test.ts` (new cases) and `tests/approval-row.test.ts` (new).

- [ ] **Step 0: `design.md` first** (CLAUDE.md: the design contract changes in the same change, before the Vue
      file). In §6 "Needs you rows": the approval row is no longer Copilot and Antigravity only; a client that asks
      over its own connection (an **event row**) has **no** 3.5 s window and waits until it is answered, the client
      settles it, or the session ends; a row shows Allow, Deny, one of them or neither, by what the client offers,
      and with neither only the body opens the session; the "Short window" paragraph names the hook rows only; and
      the toasts a click that answers nothing shows: today's "already timed out" (hook rows), plus
      `answeredInClient`, `notOffered`, `answerFailed` and `requestClosed` with their English text. No new token,
      size or variant.
- [ ] **Step 1: Write the failing tests:**
  - `session-approvals`: `window.api.hookRespond` mocked to `{ ok: false, reason: 'answered-in-client' }` → one
    toast titled with `approvalInbox.answeredInClient`'s English text; `'closed'` → `requestClosed`;
    `'failed'` → `answerFailed`;
    `'not-offered'` → `notOffered` **and** the row is back in `pendingApprovals`; `{ ok: false }` with no reason →
    `expired` (today's); `{ ok: true }` → no toast.
  - `ApprovalRow` (mount it as the existing component tests mount rows, with the sessions store stubbed): with
    `answers: ['deny']` there is no element with the Allow aria-label and one with the Deny aria-label; with
    `answers: []` neither button, and the open-session control still renders; with `answers` absent both
    (today's).
- [ ] **Step 2: Run** `npx vitest run tests/session-approvals.test.ts tests/approval-row.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.** In `resolveApproval`, read the wire before the optimistic removal so `not-offered` can
      put it back with `addPendingApproval`. Toasts stay `kind: 'info'`. Add the four keys to both locale files.
- [ ] **Step 4: Run** the tests, `npm run typecheck`, `tests/icon-button-labels.test.ts` and the i18n parity test.
      Expected: PASS.
- [ ] **Step 5: Commit** `feat(T545 F2): a late or impossible Inbox answer says why it did nothing`.

### Task 5: Prove the hook path did not move

- [ ] **Step 1:** Run `npx vitest run tests/provider-approvals.test.ts tests/provider-approvals-gate.test.ts
tests/hook-bridge-provider-route.test.ts tests/hook-bridge.test.ts tests/golden-corpus.test.ts
tests/golden-corpus-events.test.ts tests/needs-you-approvals.test.ts`. Expected: PASS, and
      `git diff --stat origin/integration/T545-track-f -- <those seven files>` prints nothing.
- [ ] **Step 2:** If any of them had to change, stop: that is a behaviour change on the hook path, which this unit
      must not make. Fix the code, not the test.

### Task 6: Docs, local CI, PR

- [ ] `CHANGELOG.md`: under today's `## YYYY-MM-DD` → `### Changed`, one line in the style of E1's groundwork
      entry: "Groundwork for agent clients that ask for approvals over their own connection: such a request can now
      wait in **Needs you** until you answer it or the client settles it, with no time limit. Nothing is visible yet:
      no client asks this way until Codex CLI support lands."
- [ ] `docs/harnu-features.md`: **no change**. Decided with the harnu-awareness skill: no verb, ACK, grant or offer
      changes, and no catalog file is touched, so no label either.
- [ ] `docs/user/`: **no change**. No new component or main-process file, and the Inbox looks the same for every
      client that exists today. F5 documents Codex approvals in `docs/user/approval-inbox.md`.
- [ ] ADR-0028: no change. §3 already defines `approval.requested`, `approval.resolved` and every `by`.
- [ ] Run the **local-ci** skill against `origin/integration/T545-track-f`, after rebasing onto it if it moved
      (never merge it in). Fix every failure in one pass.
- [ ] Push and open the PR against `integration/T545-track-f`, titled
      `feat(T545 F2): Approval Inbox rows from adapter events`. Body: what changed, the hook-path proof from Task 5,
      and "Builder: Opus". Never merge it.

**No live check.** Nothing in this unit reaches a real client. F5's live check runs the path end to end with Codex.

## Acceptance criteria

1. A fake adapter's `approval.requested` shows an Inbox row, and the operator's Allow reaches its `answerApproval`
   with `allow-once` (Task 3).
2. `approval.resolved { by: 'provider-ui' }` removes the row; a late answer that the adapter reports as
   `already-settled` shows "That request was already answered in the client.", not an error (Tasks 2–4).
3. `session.ended` or `approval.resolved { by: 'cancelled' }` clears every pending row of that session (Task 3).
4. The Claude and Copilot bridge tests and the golden corpus snapshots pass unchanged (Task 5).
5. No teardown, session end or error ever calls `answerApproval` (Task 2).

## Not in F2 (named)

- **"Allow always"** (`acceptWithExecpolicyAmendment` / `acceptForSession`): a later card, by the operator's
  answer of 2026-12-21.
- Codex's mapping of its server requests (`item/commandExecution/requestApproval`,
  `item/fileChange/requestApproval`, `item/permissions/requestApproval`) to `approval.requested`, and of
  `serverRequest/resolved` to `approval.resolved`: F5.
- `humanCommand` checkpoints: Harnu does not receive them on the stable API (F1 S3); they stay in the TUI.
