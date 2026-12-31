# BUG-37: what Codex's experimental mode changes for Harnu

Codex CLI 0.180.0, 2026-12-31. Harnu now says `experimentalApi: true` in every `initialize`
(`src/main/providers/codex/rpc-client.ts`). This page lists what that changes and why each point is harmless.

## Why

With `[features] exec_permission_approvals = true` (off by default, "under development") a command can ask for the
network, or for folders to read or write. Its Allow gives that access. The app-server says so in
`additionalPermissions` of `item/commandExecution/requestApproval`, and removes that field for a client that did not
ask for the experimental mode. Harnu did not, so its row looked like a plain command.

## How it was compared

1. **The schema.** `codex app-server generate-json-schema`, with and without `--experimental`, for every method in the
   declared usage (`src/main/providers/codex/contract/contract.ts`).
2. **The source** of the release (`rust-v0.180.0`): every place where the app-server reads a connection's mode.
3. **Live.** `evals/t545-codex/modes.mjs`: two clients of one server, one in each mode, ask the same things with the
   parameters Harnu sends and hear the same turns. 20 checks, all passed
   (`evals/t545-codex/results/0.180.0/2026-12-31-modes.json`).

## What Harnu is sent

| Difference                                                                                                                                                                                                                                                                                                                                                                                | Seen live                                     | Why it is harmless, or how it is handled                                                                                                  |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| `item/commandExecution/requestApproval`: `additionalPermissions`                                                                                                                                                                                                                                                                                                                          | yes, only in the experimental mode            | **The reason for the change.** Read all or nothing (`access.ts`), named on the row                                                        |
| `item/commandExecution/requestApproval`: `availableDecisions`                                                                                                                                                                                                                                                                                                                             | the same in both modes                        | Marked experimental in the schema, sent in both. Never shown; read only for the sign below                                                |
| Notification `thread/readState/changed`                                                                                                                                                                                                                                                                                                                                                   | yes, only in the experimental mode            | No handler: `thread-events.ts`, `thread-follow.ts`, `session.ts` and `session-approvals.ts` act on the methods they name                  |
| Notifications `thread/prediction/updated`, `thread/queue/changed`, `project/changed`, `thread/project/updated`, `thread/environment/connected`, `thread/environment/disconnected`, `thread/settings/updated`, `thread/search/partial`, `autoApprovalReview/strictReviewRequired`, `process/exited`, `mcpServer/event/stream/notification`, `turn/moderationMetadata`, `thread/realtime/*` | no, from the source                           | The same: no handler                                                                                                                      |
| Notifications `thread/sample/textDelta`, `process/outputDelta` and the `thread/realtime` deltas                                                                                                                                                                                                                                                                                           | no, from the source                           | Dropped at the socket with the other deltas (`CODEX_DELTA_METHODS`)                                                                       |
| `thread/start`, `thread/resume`, `thread/fork` answers: `activePermissionProfile`, `runtimeWorkspaceRoots`, `multiAgentMode`, and `isolatedDynamicTools` (start), `initialTurnsPage` (resume)                                                                                                                                                                                             | the same keys in both modes                   | Harnu reads `thread.id` and `thread.status` of them; the trust check reads `sandbox` and `approvalPolicy`, which are in the stable schema |
| A thread, in those answers, `thread/read`, `thread/list` and `thread/started`: `attachedToThreadId`, `canAcceptDirectInput`, `daybreakEnabled`, `daybreakProgramPropagationEnrolled`, `environments`, `extra`                                                                                                                                                                             | the same keys in both modes                   | Not read                                                                                                                                  |
| `thread/read`: `readState`. `thread/list`: `readStates`. `config/read`: `config.apps`                                                                                                                                                                                                                                                                                                     | the same keys in both modes                   | Not read                                                                                                                                  |
| `thread/turns/list`: `imageRef` of an item, `metadata` of a turn; pictures of a summary are filled in another way                                                                                                                                                                                                                                                                         | the same keys in both modes, without pictures | Harnu reads the `id` of the last turn                                                                                                     |
| `mcpServer/elicitation/request`: the mode `openai/userVerification`                                                                                                                                                                                                                                                                                                                       | no                                            | Codex sends it only to its own terminal and desktop app. Harnu opens no row for this method and never answers it                          |

The other declared answers, requests and notifications have the same schema in both modes: `initialize`,
`thread/name/set`, `thread/loaded/list`, `thread/unsubscribe`, `turn/start`, `turn/interrupt`, the file change and permission
requests, and every other declared notification.

## What Harnu may send

The mode also lets a client use experimental methods and fields, which Codex refuses otherwise. The declared parameters
gain optional fields only, and Harnu sends none of them, so Codex behaves as before. The rule stays: no experimental
method, and a new one is declared in the contract first.

## The sign that Codex left something out

In the stable mode a command that asks for more access still differs from a plain one: Codex proposes a rule
(`proposedExecpolicyAmendment`) and offers no decision that applies it. A plain command with a proposed rule always
offers one. Harnu keeps that as a second guard: such a request without `additionalPermissions` has no Allow. It
does not catch a command for which Codex proposes no rule, so it is a guard and not a replacement for the mode.

## When Codex changes

The pin `experimental-adds-only` in the contract covers this page. Run `modes.mjs` and `approvals.mjs` against the new
version before the tested range is raised.
