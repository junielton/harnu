# A-S-5 · What a session that died was doing

## CHANGELOG.md

### Added

- When a session of yours dies before it can be written up (a crash, a `kill`, a power cut), the next
  session you start in the same repository and branch is told what it was doing: your last prompts,
  its last reply, the files it edited and its last command. It is never a session that is still
  running, that ended, or that an agent started, and recognised secrets are masked.

## docs/user/project-memory.md

### When a session dies mid-work

If a session stopped without ending and the handoff was not rewritten after it, the next session you
start in the same repository and branch gets a short recap of it: your last three prompts, its last
reply, up to ten edited files and its last command with how it ended. It goes to the new session's
model provider, like the handoff. The folder's handoff switch turns it off too.

Harnu gives none when it cannot be sure. It looks only at sessions it saw start, from the last seven
days, started in a terminal in this folder or one above it, and only when the CLI's list of running sessions can be
read. With Harnu's per-session hooks off, a session you closed normally can still be recapped if the
CLI left no closing line.
