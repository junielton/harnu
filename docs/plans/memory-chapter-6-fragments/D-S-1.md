# D-S-1: page writes are atomic

## CHANGELOG.md

### Fixed

- A project or global memory page is now written whole or not at all: a full disk or a crash in the middle of a write leaves the previous page, not an empty or half one. A page that is a symbolic link stays a link, keeps its permissions, and an empty digest left by an earlier interrupted write no longer counts as that session's digest.

## docs/harnu-features.md

Nothing to say: no verb, answer or affordance changes.

## docs/user/

On the project memory page, one paragraph:

"Memory pages are saved whole or not at all, so an interrupted write cannot leave a half page. Making a file read-only protects only some of it: a session cannot add to a read-only decisions page, session page or `hot.md`, nor add anything while `index.md` is read-only. Harnu still replaces a read-only file when it updates a card, marks an entry superseded or retracted, rewrites a weekly rollup or the handoff in `hot.md`, and when you press Save in the Memory pane. A memory folder you cannot write in makes the write fail with an error. A page you linked elsewhere keeps following a symbolic link, not a hard link."
