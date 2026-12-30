# C-S-2 — a short session leaves a brief digest

## CHANGELOG.md

### Added

- A short session where you asked something and got an answer now leaves a brief digest, marked
  `brief`, so you can find that question later. It shows in the Memory pane's Timeline like any
  other digest. It never changes `hot.md`, is never sent to memory consolidation, and gives way to a
  full digest if the session grows.

### Changed

- Cleanup also digests the short sessions of a removed worktree, after the longer ones.

## docs/user/project-memory.md

Under **When a digest is written**, replace the bullet **A session needs a commit or at least three
messages from you** with:

- **A session with a commit, or at least three messages from you, gets a digest.** A shorter one
  gets a **brief** digest when you typed a message and it was answered: the same page, with `brief`
  in its header line. A slash command or a `!` line on its own does not count, and neither do
  automation runs. A brief digest is not the session's digest: if the session grows, it gets the
  full one. It never changes `hot.md`, is not quoted in the handoff and is never sent to memory
  consolidation. A session an agent started with a prompt can leave one too. A digest is not written
  again when nothing changed since the last one, and that holds across a restart: Harnu remembers
  what each session's last digest saw in `memory-digest-state.json` in its data folder.

In the bullet **Sessions no hook reached are caught up**, replace "at least three of your messages,
quiet for 5 minutes, no digest yet, at most 10 at a time, oldest first" with:

sessions that would get a digest or a brief one, quiet for 5 minutes, with none yet, at most 10 at a
time, the full ones first

In the `no-commits` row of **What a digest records**, replace "The session had at least three
messages from you but made no commit." with:

The session made no commit.

Under **Removed worktrees**, replace "a digest of each session with at least three of your messages"
with "a digest (brief for a short one) of each session", and "At most 20 sessions are digested per
scan, oldest first" with "At most 20 sessions are digested per scan, the full ones first, then
oldest first".

Under **Importing older sessions**, in **Which sessions**, replace "at least three of your messages,
or a commit of their own" with:

at least three of your messages, or a commit of their own, or else a brief digest for a message you
typed that was answered

## docs/harnu-features.md

Add to the paragraph **Older sessions have no digest until the operator imports them** (bump the
marker):

A short session the operator asked one answered question in leaves a **brief** page (`· brief ·` in
its header): read it as a question and its last message, not as a summary of work. It is in
`memory_read page: 'sessions'` and in search, never in `hot.md` or the injected note.
