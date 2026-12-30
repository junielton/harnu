# D-S-2: memory history engine

## CHANGELOG.md

### Added

- Every project memory, and the global memory, now has a history on this computer, in `~/.harnu/history/`, outside the memory folder and outside your project's git. Harnu takes a snapshot when it first opens a memory, a moment after it writes to it, every 10 minutes and when you quit, so a bad edit, a `git clean -xdf` or a deleted folder no longer loses what was there. Needs `git`.

## docs/harnu-features.md

Nothing to say: no verb, answer or affordance changes.

## docs/user/

On the project memory page, a section "History": where it is kept (`~/.harnu/history/`, one per project, one for the global memory; all worktrees share the project's, and moving the memory between in-project and central storage keeps it); when a snapshot is taken (hand edits within 10 minutes); it needs `git`; your project's repository is never touched; it is on the same disk as the memory, so it does not cover a dead disk. Not kept: `index.md`, `.index/`, temporary files, files over 20 MB, repositories nested inside the memory folder, and the content a symbolic link points at (only the link). Removals are held back (not recorded) when the folder is found missing, when more than half of the pages go at once, or when `hot.md` or `decisions.md` is emptied. The history keeps what it holds even after the page is gone; a secret written to a page stays in it. Renaming the project's folder starts a new history; the old one stays on disk.
