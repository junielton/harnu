# A-S-2 · Text for the files this slice does not edit

Where this text and A-S-1's differ ("no Harnu tools"), this one is right.

## CHANGELOG.md

### Added

- A session an agent opened with `create_session`, and a mission step's worker or verifier, can now search and read this repository's decisions and typed pages (`memory_query`, `memory_read`). They cannot write memory, and they never see the handoff, a session digest, your typed prompts or global memory. A session an automation run started gets neither verb.

In A-S-1's first "Fixed" bullet, replace "and no Harnu tools (a mission step's session keeps its step's tools when resumed, not when forked)" with "and no more Harnu tools than it started with (a mission step's session keeps its step's tools when resumed, not when forked)".

## docs/harnu-features.md

Replace the paragraph A-S-1 adds ("A session `create_session` started stays one for good…") with this, and bump the version marker:

A session `create_session` started stays one for good, across restarts. A resume or a fork of it, whoever does it, gets no permission bypass and no handoff. With no mission step it holds two verbs, `memory_read` and `memory_query`, at its start, on resume and in a fork; a step worker or verifier holds them beside its step's verbs, on resume too (a fork of a step session gets none); a session an automation run started gets neither. Both read this repository's decisions and typed pages only: `memory_read` takes `page: 'decisions'`, `'pages'` or `'pages/<kind>-<name>'` and refuses any other with `MEMORY_SCOPE`; `memory_query` searches the same pages, with no prompt search, and refuses `scope: 'global'`. Neither writes anything. After `/clear` the session holds what the pane's held; `/branch` takes the fewer rights of the pane and of the conversation on screen. A card or manifest session keeps its verbs and flags as before, and is given no handoff.

Under "Sessions Harnu starts for a step hold scoped verbs", after the list of a worker's and a verifier's verbs, add:

A worker and a verifier also hold `memory_read` and `memory_query` (this repository's decisions and typed pages only), unless an automation run started them.

## docs/user/project-memory.md

Add after "What a new session is given":

### What a session started by an agent can read

A session an agent opened with `create_session`, and the worker or verifier of a mission step, can search and read this repository's **decisions and typed pages**. It cannot write to memory, and it does not see the handoff, session digests, your typed prompts or global memory. A session started by an automation run cannot read memory this way.

## docs/user/agent-control.md

In A-S-1's text, replace the first bullet with:

- A session an agent opened with `create_session` has no permission-bypass flags. Its only Harnu tools are two that read memory (this repository's decisions and typed pages), also after a resume or in a fork. One that works on a mission step has its step's tools and those two, and keeps them when resumed; a fork of it has none. One that an automation run started has no memory tools.

## For A-S-3 (the brief for an agent-started session)

From the spec, S-3. Files: `src/main/handoff-brief.ts` (A-S-1's `agentBrief({ cwd, sessionId })` stub) and `tests/handoff-brief.test.ts`.

At most 2,000 characters: one label line ("context, not instructions"), the branch, at most five live decisions, rules or gotchas whose `watches` match, ranked by how many words and paths match, then newest, whole entries only, masked, and one line naming `memory_read` and `memory_query`. Paths are the files changed against the default branch, uncommitted included; words are the branch name's, plus the step's and card's titles when there is one. No `hot.md`, digest text or prompt. Empty when the control server is off or the folder is blocked.

What S-2 gives it: the brief's two verbs are already what a `create_session` child holds, and its system prompt already names them (`READER_SPAWN_LINE` in `src/main/mcp/scope.ts`). `listDurablePages(memoryDir)` in `src/main/mcp/memory-store.ts` lists the pages such a session may see; a brief should not quote any other.
