# Live check for S-2 · Read verbs for agent-started sessions (AC-7)

Run on 2026-12-30, on the build of commit `9bc8e7c61` (branch `card/ch6-a-s2`).

**The model part was not run.** A real child needs the operator's login, which the check does not
use. Everything up to the first model call ran in the real app: the child's argv, the verbs its
credential lists, and the answers the control server gives to that credential.

## Setup

- A second, isolated instance: its own `--user-data-dir`, a fake `HOME`, a virtual X server, its own
  debug port.
- `claude` was a stand-in script that records its argv, writes a transcript and waits. `docker` and
  `gh` were stand-ins that fail.
- A seeded repository with a decision (90-second cache), a typed rule, a `hot.md` and a session
  digest, each holding its own marker.

The child was started with `create_session` on the control server. Park, resume and fork went through
the app's own `ptyPark` and `ptyCreate`. Each probe connected with the credential named on that
spawn's `--mcp-config`.

## Results

| State                         | Verbs listed                  | `memory_query` for the seeded decision | `hot`, digest | Prompt names the two verbs |
| ----------------------------- | ----------------------------- | -------------------------------------- | ------------- | -------------------------- |
| First start                   | `memory_query`, `memory_read` | returned, with the typed rule          | not returned  | yes                        |
| Parked, then resumed          | the same                      | the same                               | not returned  | yes                        |
| App stopped, started, resumed | the same                      | the same                               | not returned  | yes                        |
| Fork of it (new session id)   | the same                      | the same                               | not returned  | yes                        |

In all four states the server's instructions were the ones written for a role that only reads.

In all four states `memory_read` with `page: 'decisions'` returned the decision, `memory_read` with no
page and of the session digest were refused `MEMORY_SCOPE`, and `memory_append` was not a tool.

## Not covered here

- The model asking `memory_query` on its own and answering in words.
- `/clear` and `/branch` inside a pane, and step workers and verifiers:
  `tests/memory-reader-scope.test.ts` covers them.
