# A-S-6 · Text for the files this slice does not edit

## CHANGELOG.md

### Added

- After a compaction, a session is now told what it was doing in the part that was dropped: its last replies, the files it edited and the commands that failed or were refused.

## docs/user/project-memory.md

Add after "What a new session is given":

### After a compaction

A compaction replaces the older part of a conversation with a summary. Right after it, the session is also given what it was doing in that part, newest first, in at most 8,000 characters:

- its last replies,
- the files it edited,
- the commands that failed or were refused.

Harnu reads this from the session's own transcript. No model writes it, secrets are masked, and nothing you typed is in it: your first and latest prompts come with the handoff. Sessions an agent started get it too; sessions of an automation or a read-only companion do not. The folder setting that stops the handoff stops this as well. On a very long transcript, what cannot be read in half a second is left out. The newest of these replies may still be in the session's context word for word.
