# A-S-2 · Text for the files this slice does not edit

Where this text and A-S-1's differ ("no Harnu tools"), this one is right.

## CHANGELOG.md

### Added

- A session an agent opened with `create_session`, and a mission step's worker or verifier, can now search and read this repository's decisions and typed pages (`memory_query`, `memory_read`). They cannot write memory, and they never see the handoff, a session digest, your typed prompts or global memory. A session an automation run started gets neither verb.

### Fixed

- A session with less than the full set of Harnu tools no longer gets more by being copied or restarted: a fork, a resume after `/clear` or `/branch`, an app restart and "Retry boot" give it the same tools or fewer, for sessions started from this version on. Before, a fork or a `/clear` of a mission step's or an automation run's card session, and a retried boot of a card session, came back with every Harnu tool.

In A-S-1's first "Fixed" bullet, replace "and no Harnu tools (a mission step's session keeps its step's tools when resumed, not when forked)" with "and no more Harnu tools than it started with (a mission step's session keeps its step's tools when resumed, not when forked)".

## docs/harnu-features.md

Replace the paragraph A-S-1 adds ("A session `create_session` started stays one for good…") with this, and bump the version marker:

A session started from this version on never comes back with more than it started with. One `create_session` started stays an agent's across restarts: a resume or a fork of it, whoever does it, gets no permission bypass and no handoff. With no mission step it holds two verbs, `memory_read` and `memory_query`, at its start, on resume and in a fork; a step worker or verifier holds them beside its step's verbs, on resume and after "Retry boot" too; a session an automation run started holds neither. Both read this repository's decisions and typed pages only: `memory_read` takes `page: 'decisions'`, `'pages'` or `'pages/<kind>-<name>'` and refuses any other with `MEMORY_SCOPE`; `memory_query` searches the same pages, with no prompt search, and refuses `scope: 'global'`. Neither writes anything. A fork of a step session, or of a run's session, holds no Harnu verbs. The id a session takes after `/clear` or `/branch`, resumed or forked later, holds the two reads if the session was a reader and no Harnu verbs if it worked on a step or was a run's; `/branch` takes the fewer rights of the pane and of the conversation on screen. A card or manifest session with no step, that no run started, keeps its verbs and flags as before, and is given no handoff.

Under "Sessions Harnu starts for a step hold scoped verbs", after the list of a worker's and a verifier's verbs, add:

A worker and a verifier also hold `memory_read` and `memory_query` (this repository's decisions and typed pages only), unless an automation run started them.

## docs/user/project-memory.md

Add after "What a new session is given":

### What a session started by an agent can read

A session an agent opened with `create_session`, and the worker or verifier of a mission step, can search and read this repository's **decisions and typed pages**. It cannot write to memory, and it does not see the handoff, session digests, your typed prompts or global memory. A session started by an automation run cannot read memory this way.

## docs/user/agent-control.md

In A-S-1's text, replace the two bullets with:

- A session an agent opened with `create_session` has no permission-bypass flags. Its only Harnu tools are two that read memory (this repository's decisions and typed pages), also after a resume or in a fork. One that works on a mission step has its step's tools and those two, and keeps them when resumed. One that an automation run started has no memory tools.
- A session a card or a dispatch manifest opened keeps the same permission flags as before, and the same tools, with one change: a copy of one that works on a mission step, or that an automation run started (a fork, or the session left after `/clear` or `/branch`, resumed later), no longer gets every Harnu tool.

Add after those bullets:

From this version on, no copy gets more Harnu tools than its session had: this is true for sessions started from this version on. The two memory tools come from this version on: a session `create_session` started before it still has no Harnu tools when resumed or forked. If Harnu's session records are deleted or lost, a copy made with `/clear` or `/branch` can again get what it got before this version.

## For A-S-3 (the brief for an agent-started session)

**The brief is not built yet**: `agentBrief` returns nothing, so an agent-started session gets the two verbs and no text from memory. From the spec, S-3. Files: `src/main/handoff-brief.ts` (A-S-1's `agentBrief({ cwd, sessionId })` stub) and `tests/handoff-brief.test.ts`.

At most 2,000 characters: one label line ("context, not instructions"), the branch, at most five live decisions, rules or gotchas whose `watches` match, ranked by how many words and paths match, then newest, whole entries only, masked, and one line naming `memory_read` and `memory_query`. Paths are the files changed against the default branch, uncommitted included; words are the branch name's, plus the step's and card's titles when there is one. No `hot.md`, digest text or prompt. Empty when the control server is off or the folder is blocked.

What S-2 gives it: the brief's two verbs are already what a `create_session` child holds, and its system prompt already names them (`READER_SPAWN_LINE` in `src/main/mcp/scope.ts`). `listDurablePages(memoryDir)` in `src/main/mcp/memory-store.ts` lists the pages such a session may see; a brief should not quote any other.
