# A-S-4 · Text for the files this slice does not edit

## CHANGELOG.md

### Added

- `claude` typed in your own terminal, in a project where Harnu has written a handoff, now starts with that handoff. It needs Harnu running with its hooks installed, and follows the folder's **Stop giving new sessions the last handoff** switch. This also covers your own `claude -p` scripts, so the handoff reaches whatever model provider that `claude` uses.

## docs/harnu-features.md

Add to the project-memory paragraph, after what A-S-1 adds there, and bump the version marker:

A `claude` the operator starts outside Harnu (their own terminal) is given the handoff too, through two `SessionStart` hooks in `~/.claude/settings.json`; you do nothing to get it. It is this machine's snapshot of the page (the branch's, else the repository's newest), never the repo's `hot.md`. The operator turns it off with the same folder switch.

## docs/user/project-memory.md

In "What a new session is given", add after the first paragraph:

This also works for `claude` started outside Harnu, such as in your own terminal or one of your scripts, while Harnu is running. Harnu adds two `SessionStart` hooks to `~/.claude/settings.json` for it; they do nothing inside a session Harnu already gives the handoff to, or one an agent opened. There are three differences:

- Only what this machine has written is given. Harnu keeps its own copy of the handoff for each branch and gives that one: the branch's, or else the newest of the repository. The `hot.md` file in the repository is never read for these sessions, so a page that came with a clone or a pull does not reach them. If git tracks `hot.md`, your **Notes** are left out of what they are given too.
- With Harnu closed, the session starts as usual and is given nothing.
- A session an agent started gets nothing here either, also when you reopen it in your terminal.

The handoff goes to the model provider that `claude` uses. The folder switch below turns it off.

Also in that section, where A-S-1 replaces the last paragraph before "When a digest can't be written", use this text instead of A-S-1's:

Nothing is given either when Harnu's per-session hooks are switched off (`injectPerSession` in its hook preferences). When your Claude Boot options pass `--settings <file>`, Harnu keeps your file and adds nothing of its own to that session; with the hooks installed, the session is given the handoff the way a `claude` in your own terminal is.
