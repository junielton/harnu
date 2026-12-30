# C-S-2 — a short session leaves a brief digest

## CHANGELOG.md

### Added

- A short session where you asked something and got an answer now leaves a brief digest, marked
  `brief`, so you can find that question later. It shows in the Memory pane's Timeline like any
  other digest. It never changes `hot.md` and is never sent to memory consolidation. Ask something more and the
  same digest is updated. Once the
  session has a commit or three messages from you, its next digest is a full one.

### Changed

- Cleanup also digests the short sessions of a removed worktree, after the longer ones.
- `!` shell lines no longer count as messages of yours, so a session of only `!` commands and no
  commit leaves no digest.

## docs/user/project-memory.md

Under **When a digest is written**, replace the bullet **A session needs a commit or at least three
messages from you** with:

- **A session with a commit, or at least three messages from you, gets a digest.** A shorter one
  gets a **brief** digest when you typed a message and it was answered: the same page, with `brief`
  in its header line. A slash command and a `!` line are not messages, and automation runs get
  neither. A brief page holds one entry that tells the session as it is now: a new message or answer
  rewrites it, on the page where it already is, even on a later day, so
  that page stays under its first day. Harnu does not rewrite a page
  that holds a full digest, and if you edited the entry by hand it keeps yours and adds the new one
  below. A brief page is not the session's digest: once the session has a commit or three messages,
  its next digest is a full one. It never changes `hot.md`, is not quoted
  in the handoff and is never sent to memory consolidation. A session an agent started with a prompt
  can leave one too. A digest is not written again when nothing changed since the last one, and that
  holds across a restart: Harnu remembers what each session's last digest saw in
  `memory-digest-state.json` in its data folder.

In the bullet **Sessions no hook reached are caught up**, replace "at least three of your messages,
quiet for 5 minutes, no digest yet, at most 10 at a time, oldest first" with:

sessions that would get a digest or a brief one and do not have it, quiet for 5 minutes, at most 10
at a time, the full ones first

In the `no-commits` row of **What a digest records**, replace "The session had at least three
messages from you but made no commit." with:

The session made no commit.

Under **Removed worktrees**, replace "a digest of each session with at least three of your messages"
with:

a digest of each session that has a commit or at least three of your messages, and a brief one of
each shorter session with an answered message,

In the same section, replace "At most 20 sessions are digested per scan, oldest first, and a session
that already has a digest is skipped." with:

At most 20 sessions are digested per scan, the full ones first, then oldest first. A session that
already has the digest it is due is skipped: a brief page does not stand for a full one. Where the
session's branch is gone, a session that ran a git command that changes history gets a full digest,
since Harnu cannot tell whether it committed.

Under **Importing older sessions**, in **Which sessions**, replace "at least three of your messages,
or a commit of their own" with:

at least three of your messages, or a commit of their own, or else a brief digest for a message you
typed that was answered

In the same bullet, replace "A short session is counted when it ran `git`; if no commit of its own
is found when it is written, it is left out as too short, so fewer can be written than were
counted." with:

A short session is counted when it ran `git`. If its branch holds no commit of its own when it is
written, it gets a brief digest or none, so fewer can be written than were counted. If the branch is
gone, it gets a full one.

## docs/harnu-features.md

Add to the paragraph **Older sessions have no digest until the operator imports them** (bump the
marker):

A short session in which a typed message was answered leaves a **brief** page (`· brief ·` in its
header): read it as a question and its last message, not as a summary of work. It is in
`memory_read page: 'sessions'` and in search, never in `hot.md` or the injected note.
