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

| Difference                                                                                                                                                                                                                                                                                                                                                                                | Seen live                                     | Why it is harmless, or how it is handled                                                                                                                                          |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `item/commandExecution/requestApproval`: `additionalPermissions`                                                                                                                                                                                                                                                                                                                          | yes, only in the experimental mode            | **The reason for the change.** Read all or nothing (`access.ts`), named on the row                                                                                                |
| `item/commandExecution/requestApproval`: `availableDecisions`                                                                                                                                                                                                                                                                                                                             | the same in both modes                        | Marked experimental in the schema, sent in both. Never shown; read only for the sign below                                                                                        |
| Notification `thread/readState/changed`                                                                                                                                                                                                                                                                                                                                                   | yes, only in the experimental mode            | No handler: `thread-events.ts`, `thread-follow.ts`, `session.ts` and `session-approvals.ts` act on the methods they name                                                          |
| Notifications `thread/prediction/updated`, `thread/queue/changed`, `project/changed`, `thread/project/updated`, `thread/environment/connected`, `thread/environment/disconnected`, `thread/settings/updated`, `thread/search/partial`, `autoApprovalReview/strictReviewRequired`, `process/exited`, `mcpServer/event/stream/notification`, `turn/moderationMetadata`, `thread/realtime/*` | no, from the source                           | The same: no handler                                                                                                                                                              |
| Notifications `thread/sample/textDelta`, `process/outputDelta` and the `thread/realtime` deltas                                                                                                                                                                                                                                                                                           | no, from the source                           | Dropped at the socket with the other deltas (`CODEX_DELTA_METHODS`)                                                                                                               |
| `thread/start`, `thread/resume`, `thread/fork` answers: `activePermissionProfile`, `runtimeWorkspaceRoots`, `multiAgentMode`, and `isolatedDynamicTools` (start), `initialTurnsPage` (resume)                                                                                                                                                                                             | the same keys in both modes                   | Harnu reads `thread.id`, `thread.status` and, since stp-10, `runtimeWorkspaceRoots` of them; the trust check reads `sandbox` and `approvalPolicy`, which are in the stable schema |
| A thread, in those answers, `thread/read`, `thread/list` and `thread/started`: `attachedToThreadId`, `canAcceptDirectInput`, `daybreakEnabled`, `daybreakProgramPropagationEnrolled`, `environments`, `extra`                                                                                                                                                                             | the same keys in both modes                   | Not read                                                                                                                                                                          |
| `thread/read`: `readState`. `thread/list`: `readStates`. `config/read`: `config.apps`                                                                                                                                                                                                                                                                                                     | the same keys in both modes                   | Not read                                                                                                                                                                          |
| `thread/turns/list`: `imageRef` of an item, `metadata` of a turn; pictures of a summary are filled in another way                                                                                                                                                                                                                                                                         | the same keys in both modes, without pictures | Harnu reads the `id` of the last turn                                                                                                                                             |
| `mcpServer/elicitation/request`: the mode `openai/userVerification`                                                                                                                                                                                                                                                                                                                       | no                                            | Codex sends it only to its own terminal and desktop app. Harnu opens no row for this method and never answers it                                                                  |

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

## A folder named by the workspace

A model can ask for `{ kind: "project_roots", subpath }`. Codex sends that entry on as it is, in a command's request and
in a request for more permissions, and an Allow gives the folder under every workspace root of the turn. Live on
0.180.0, in a session with the roots `proj` and `second`; the answer to `request_permissions` names what was given:

| `subpath`               | What Codex gives                                        |
| ----------------------- | ------------------------------------------------------- |
| `docs`                  | `proj/docs` and `second/docs`                           |
| `link`, a link outwards | `proj/link` and `second/link`: Codex does not follow it |
| `docs/../../outside`    | `outside`, beside the root (with one root)              |
| `/private/etc`          | `/private/etc`                                          |
| `new/sub`, not there    | `proj/new/sub`, as if it were there                     |

What an allowed one can then write differs. After a request for more permissions a command of the turn wrote to the folder
of a full path. With the same entry in its own request (`additionalPermissions`) a command could not write there, nor
above the root with `..`. Codex starts no command that would write to a folder with a link in its path, so a link did not
lead a write outside. The row does not count on these limits.

The answer to `thread/resume` during the turn names the turn's roots (`runtimeWorkspaceRoots`), and an
update of them during the turn changed neither that answer nor what Codex gave. So Harnu names such a folder by where
it is in each root, and gives no Allow when that is not certain.

## Which allowed commands run without the sandbox

The request does not say. From the source of 0.180.0 (`core/src/tools/sandboxing.rs`, `orchestrator.rs`,
`exec_policy.rs`), and live with `approvals.mjs` (`sandbox`), where every command tried to write outside the session's
folders:

| Request                                                                            | After Allow                                                    | Seen live       | Harnu's line |
| ---------------------------------------------------------------------------------- | -------------------------------------------------------------- | --------------- | ------------ |
| The command asked to leave the sandbox (`require_escalated`)                       | no sandbox                                                     | yes             | yes          |
| The same in a read-only session                                                    | no sandbox                                                     | yes             | yes          |
| A rule with `decision = "prompt"`, or a command Codex calls dangerous              | the sandbox stays                                              | the rule        | yes          |
| Codex asks a second time, after the sandbox stopped the command (granular policy)  | no sandbox                                                     | yes             | yes          |
| Text for an open terminal (`kind: writeStdin`)                                     | the terminal runs as it was started, maybe without the sandbox | no, from source | yes          |
| The command asks for more access (`additionalPermissions`)                         | the sandbox stays, with that access                            | yes             | no           |
| One network host (`networkApprovalContext`): no `command`, `cwd`, `commandActions` | that host opens                                                | no, from source | no Allow     |

The first four look the same: Codex's reason can differ, but a command that a rule asks about may also have asked to
leave the sandbox, and then has the rule's reason. So the row says "may" on all of them. With reads denied in the
permission profile, Codex keeps a sandbox for the denied reads also after Allow; Harnu is not told that either.
`approval_policy = "untrusted"` no longer exists: 0.180.0 does not start with it.

## When Codex changes

The pins `experimental-adds-only`, `left-out-access-shows`, `more-access-keeps-sandbox` and
`workspace-folder-in-every-root` in the contract cover this page. Run `modes.mjs` and `approvals.mjs` against the new
version before the tested range is raised.
