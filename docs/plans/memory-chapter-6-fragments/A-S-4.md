# A-S-4 · Text for the files this slice does not edit

## CHANGELOG.md

### Added

- `claude` typed in your own terminal, in a project where Harnu has written a handoff, now starts with that handoff. It needs Harnu running with its hooks installed (not on Windows yet), and follows the folder's **Stop giving new sessions the last handoff** switch. This also covers your own `claude -p` scripts, so the handoff reaches whatever model provider that `claude` uses.

## docs/harnu-features.md

Add to the project-memory paragraph, after what A-S-1 adds there, and bump the version marker:

A `claude` the operator starts outside Harnu (their own terminal) is given the handoff too, through two `SessionStart` hooks in `~/.claude/settings.json`; you do nothing to get it. It is this machine's snapshot of the page (the branch's, else the repository's newest), never the repo's `hot.md`, and with the operator's Notes only when `hot.md` was never committed or staged, or the memory is in central storage outside the project. Not on Windows. The operator turns it off with the same folder switch.

## docs/user/project-memory.md

In "What a new session is given", add after the first paragraph:

This also works for `claude` started outside Harnu, such as in your own terminal or one of your scripts, while Harnu is running. Harnu adds two `SessionStart` hooks to `~/.claude/settings.json` for it; they do nothing inside a session Harnu already gives the handoff to, or one an agent opened. There are some differences:

- Only what this machine has written is given. Harnu keeps its own copy of the handoff for each branch and gives that one: the branch's, or else the newest of the repository. The `hot.md` file in the repository is never read for these sessions.
- Your **Notes** are in that copy when the memory is in central storage, in a folder outside the project, which no clone of the project can fill. With the memory inside the project, they are in it only when git confirmed, as Harnu wrote it, that `hot.md` is in no commit of any branch or other ref and is not staged, whatever the case of the file name. Otherwise they are left out: a page that was ever committed or pulled, a project that is not a git repository, or a git that did not answer within two seconds.
- With Harnu closed, the session starts as usual. It waits at most one second for a Harnu that does not answer.
- A session an agent started gets nothing here either, also when you reopen it in your terminal.
- If Harnu ends without closing and another program takes its port, that program's answer is read at the start of a session when it says it succeeded (a `2xx` status), until Harnu starts again.
- A second running copy of Harnu that takes more than a second to answer while another one starts loses these two hooks until it restarts.

Harnu does not add these two hooks on Windows yet.

The handoff goes to the model provider that `claude` uses. The folder switch below turns it off.

Also in that section, where A-S-1 replaces the last paragraph before "When a digest can't be written", use this text instead of A-S-1's:

Nothing is given either when Harnu's per-session hooks are switched off (`injectPerSession` in its hook preferences). When your Claude Boot options pass `--settings <file>`, Harnu keeps your file and adds nothing of its own to that session; with the hooks installed, the session is given the handoff the way a `claude` in your own terminal is.

## Spec deviation

On Windows the two global `SessionStart` entries are not written for now: the line is a POSIX shell line, and one that fails at every start is worse than no handoff.
