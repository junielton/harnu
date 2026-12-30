# C-S-5 — a new repository gets its past sessions

## CHANGELOG.md

### Added

- A repository whose memory has no session digest yet gets its past sessions by itself, once: the 25
  newest ones, at start, with no model call. Their pages are marked `local only` and are never sent
  to memory consolidation. One Activity notice says how many were added.

### Fixed

- **Import older sessions** no longer counts a session it then leaves out because its `git` call made
  no commit: the number shown before the import is the number it writes.

## docs/user/project-memory.md

Add a section just above **Importing older sessions**:

## A new repository gets its past sessions

When Harnu starts and finds a repository whose memory holds no session digest (brief ones do not
count), it digests the 25 newest of its past sessions that would get one. It calls no model, and the
pages are marked `local only`: [memory consolidation](#memory-consolidation) never sends them. One
Activity notice says how many pages were added and to which repositories.

It happens once per repository. Deleting the pages does not bring them back, and quitting Harnu in
the middle does not start a repository again; [Import older sessions](#importing-older-sessions)
takes the rest. What has been done is kept in `.harnu/first-import/` in your home folder.

It leaves out: sessions of a folder with digests off, and those that ran before you turned them back
on; folders you blocked for agents; repositories you hid; sessions running now or active in the last
5 minutes; automation runs and Harnu's own helper calls.

Under **Importing older sessions**, in **Which sessions**, replace the two sentences from "A short
session is counted when it ran `git`" to the end of the bullet (C-S-2's wording of them too) with:

The number shown before the import is the number of pages it writes. Fewer are written only where
something changes between the count and the run.

## docs/harnu-features.md

Replace the first sentence of the paragraph **Older sessions have no digest until the operator
imports them** (and its bold title) with (bump the marker):

**Older sessions have no digest, apart from a new repository's newest ones.** Digests start when
capture does. A repository whose memory had none is given its 25 newest past sessions once, at app
start, marked `· local only ·` (never sent to a model).
