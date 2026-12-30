# D-S-2: memory history engine

## CHANGELOG.md

### Added

- Every project memory, and the global memory, now has a history on this computer, in `~/.harnu/history/`, outside the memory folder and outside your project's git. Harnu takes a snapshot when it first opens a memory, a moment after it writes to it, every 10 minutes if something changed and when you quit, so what it has snapshotted stays available after a bad edit, a `git clean -xdf` or a deleted folder. Files over 20 MB and repositories inside the memory folder are not kept. A link inside the memory is kept as a link and never followed, and a memory folder that is a link tracked in your project's git is not followed. Needs `git`.

## docs/harnu-features.md

Nothing to say: no verb, answer or affordance changes.

## docs/user/

On the project memory page, a section "History":

- Where: `~/.harnu/history/`, one history per project and one for the global memory. All worktrees share the project's, and moving the memory between in-project and central storage keeps it. It is on the same disk as the memory, so it does not cover a dead disk.
- When: the first time Harnu opens a memory, when the app starts (pinned folders and the global memory), a moment after Harnu writes, every 10 minutes if something changed (hand edits) and when you quit. A memory that quit could not finish is taken first at the next start.
- It needs `git`. Your project's repository is never written to; Harnu only reads the id of its first commit, to know the project at that path is still the same one, and, when the memory folder is reached by a link, whether git tracks that link.
- No link inside the memory is followed. A link is kept as a link: where it points, not what is there. What it points to inside the memory is kept at its own place. One that leads outside the memory folder, or into a `.git`, is listed as left out, and what is there is not read.
- The memory folder itself, or `.harnu`, may be a link. A link that the project's git tracks is not followed, wherever it leads: no snapshot is taken, the status says why until a snapshot succeeds, and what the history already had stays. The same happens when git cannot say whether it tracks the link. Your own link is followed, except to a folder that holds the history, such as your home folder.
- Not kept: `index.md`, `.index/`, temporary files, files over 20 MB, repositories inside the memory folder, pipes and sockets, a link named `.gitmodules` (git cannot store one), whatever cannot be read, and what a link leads to outside the memory. Harnu lists all but the first three as left out, as it does a link that leads nowhere, and keeps the last version it had of each file.
- A file over 20 MB stops being kept from then on. To have it kept again, make it smaller than 20 MB: move older parts into another page.
- Removals are held back (not recorded) when the folder is found missing; when more than half of at least 3 pages go at once; or when `hot.md` or `decisions.md` is emptied, that is, becomes its starting text, loses more than half its size or, for `decisions.md`, most of what was written in it.
- If another project takes the place of one at the same path, its history starts afresh and the old one stays beside it under a dated name. Without `git`, without a first commit or in a shallow clone Harnu cannot tell the two apart, and says so; two projects that share their first commit count as one.
- Renaming the project's folder starts a new history; the old one stays on disk.
- The history keeps what it holds after the page is gone, so a secret written to a page stays in it.
