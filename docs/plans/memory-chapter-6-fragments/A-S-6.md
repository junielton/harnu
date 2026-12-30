# A-S-6 · Text for the files this slice does not edit

## CHANGELOG.md

### Added

- After a compaction, a session is now told what it was doing before it: its last replies, the files it edited and the commands that failed or were refused. Your prompts are not copied into it, though a quoted reply or command can repeat something you typed, and the newest of it may still be in the conversation.

## docs/user/project-memory.md

Add after "What a new session is given":

### After a compaction

A compaction replaces the older part of a conversation with a summary. Right after it, the session is also given what it was doing before it, newest first, in at most 8,000 characters:

- its last replies,
- the files it edited,
- the commands that failed or were refused.

Harnu reads this from the session's own transcript. No model writes it and secrets are masked. Your prompts are not copied into it (your first and latest ones come with the handoff), though a quoted reply or command can repeat something you typed.

A compaction keeps the last messages word for word, and Harnu cannot yet tell which ones when it writes this, so the newest replies listed are often still in the conversation. A very long reply is read only at its start. Sessions an agent started get it too; sessions of an automation or a read-only companion do not. The folder setting that stops the handoff stops this as well. On a very long transcript, what cannot be read in half a second is left out.

## Notes for the leader

Not text for a target file.

- **Accepted deviation from "only the dropped window".** The messages a compaction keeps are listed in its boundary, which is written after the hook, so they cannot be cut out. The checker simulated 1,243 real recaps (counts only, its own re-implementation of the window walk): the newest reply is still in context in 96% of them, and 37% of the characters shown were never dropped. The header says so to the model.
- **The window when nothing was said since the last boundary.** That boundary is this compaction's only if it was written in the last minute. Left over: two compactions within a minute with no reply between would tell the window before.
- **`memory_query`** is left out when a session of yours has a handoff page beside it. A `brief` session is still told of it by the recap; once S-2's brief names it too, it will be named twice there.
- **Not shared with the handoff:** the handoff's own fence does not break `</system-reminder>`; only the recap does.
