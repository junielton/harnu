# C-S-5 — a new repository gets its past sessions

## CHANGELOG.md

### Added

- A repository whose memory has no session digest yet gets its past sessions by itself, once: the 25
  newest ones, at start, with no model call. They stay on your computer: their pages are marked
  `local only`, what those sessions add later and their forks too, and nothing of them is sent to
  memory consolidation until you import them yourself. In a repository where pages were added this
  way, what is written from then on about words from before that moment stays on your computer too.
  One Activity notice says how many were added.

### Fixed

- **Import older sessions** no longer counts a session it then leaves out because its `git` call made
  no commit: the number shown before the import is the number it writes. A session git could not
  check is shown as one to try again, not as too short.

## docs/user/project-memory.md

In the section on turning digests off, replace the first sentence of the paragraph **Turning digests
back on does not go back by itself** (it says "for the sessions that ran while they were off", which
is not what happens; this is for F-S-6 too) with:

Turning digests back on does not go back by itself for sessions last active before that moment: on
its own, Harnu digests a session only if it was active after it.

Add a section just above **Importing older sessions**:

## A new repository gets its past sessions

When Harnu starts and finds a repository whose memory holds no session digest (brief ones do not
count), it digests the 25 newest of its past sessions that would get one. It calls no model. One
Activity notice says how many pages were added and to which repositories.

What it adds stays on your computer. The pages are marked `local only`, and so is everything those
sessions add afterwards: [memory consolidation](#memory-consolidation) does not send them and
`hot.md` does not quote them. The same holds for a fork of one of them. And once Harnu has added
pages to a repository, anything it writes there from then on that holds words from before that moment
stays on your computer too (a session that was running then, say, or one older than the 25); a page
written earlier and not touched since stays as it was. All of this ends for a session when you import
it with [Import older sessions](#importing-older-sessions), which says before you press **Import**
that a model may read what you import when consolidation is on.

It happens once per repository, and the sessions are chosen the first time. If the work is cut short
(you quit, Harnu is stopped, git does not answer, the disk refuses), the next starts go on with the
same sessions, three starts in all, and the notice comes when it is done. No page is written twice,
a page you deleted is not written again, and a memory you deleted is left alone. What has been done
is kept in `.harnu/first-import/` in your home folder.

It leaves out: sessions of a folder with digests off; sessions last active before you turned digests
back on (one you went on with afterwards is written whole, including what it did while digests were
off); folders you blocked for agents; repositories and worktrees you hid; sessions running now or
active in the last 5 minutes; automation runs and Harnu's own helper calls.

Under **Importing older sessions**, in **Which sessions**, replace the two sentences from "A short
session is counted when it ran `git`" to the end of the bullet (C-S-2's wording of them too) with:

The number shown before the import is the number of pages it writes. Fewer are written only where
something changes between the count and the run. A session Harnu added by itself is counted again:
importing it takes its `local only` mark off. A session git could not check is shown apart, to try
again.

## docs/harnu-features.md

Replace the first sentence of the paragraph **Older sessions have no digest until the operator
imports them** (and its bold title) with (bump the marker):

**Older sessions have no digest, apart from a new repository's newest ones.** Digests start when
capture does. A repository whose memory had none is given its 25 newest past sessions once, at app
start, marked `· local only ·`, and so are every later entry of those sessions, their forks and,
where that fill wrote a page, any entry written from then on that holds words from before it:
consolidation never sends them and `hot.md` does not quote them until the operator imports the
session.
