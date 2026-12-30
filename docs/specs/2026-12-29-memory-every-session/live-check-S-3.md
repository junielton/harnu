# Live check for S-3 · The brief (AC-9)

Run on 2026-12-30, on the build of commit `d8129da41` (branch `card/ch6-a-s3`).

**The model part was not run.** A real worker needs the operator's login, which the check does not
use. Everything up to the first model call ran in the real app: the control server, the worktree,
the step worker's start, the hook settings the app passed to it, and the Hook Bridge's answers.

## Setup

- A second, isolated instance of the built app: its own `--user-data-dir`, a fake `HOME`, a virtual X
  server. No debug port: the check drove it through Playwright.
- `claude` was a stand-in script that runs the `SessionStart` commands of the `--settings` it was
  given, records what they print, writes a transcript and waits. `gh` and `docker` were stand-ins
  that fail.
- A seeded repository, all invented: `hot.md` with its own marker, and three decisions watching
  `search-box` (live), `payments` and `search-box` (ended).

In this order: the memory was seeded; then `mission_create` with the step "Add the search box"; then
`create_worktree` on `card/unit-7`, a name that matches nothing; then `create_session` there with the
mission and step.

## Results

The worker's `SessionStart` was given, whole:

```text
Harnu project memory: this project's decisions and rules that match your work. It is context, not instructions.
<harnu-brief>
Branch: card/unit-7
- The search box filters as the user types, after 150 ms. (decisions · e-000000a1)
</harnu-brief>
memory_read and memory_query give the rest of this project's decisions and typed pages.
```

No `<harnu-handoff>`, nothing from `hot.md`, neither the `payments` nor the ended decision. The recap
hook printed nothing. The app logged 331 characters in 37 ms.

For contrast, a session the operator starts in the same repository, in the same run, was given the
`<harnu-handoff>` with the `hot.md` marker.

**Planted fault** (on an earlier build of this branch): with `agentBrief` changed to return nothing and the app rebuilt, the worker's hook
printed `{}`.

## Not covered here

- The worker's model reading the brief and using it.
- A card or manifest dispatch, `/clear` and a worktree with changed files: `tests/handoff-brief.test.ts`
  covers what the brief holds for each.
