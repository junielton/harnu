# A-S-5 · What a session that died was doing

## CHANGELOG.md

### Added

- When a session of yours dies before it can be written up (a crash, a `kill`, a power cut), the next
  session you start in the same repository and branch is told what it was doing: your last prompts
  (and whether the last ones went unanswered), its last reply, the files it edited and its last
  command. It is never a session that is still running, that ended, or that an agent started, and
  recognised secrets are masked.

## docs/user/project-memory.md

### When a session dies mid-work

If a session stopped without ending and the handoff was not rewritten after it, the next session you
start in the same repository and branch gets a short recap of it: your last three prompts (and, when
all three are only a few words, the longer one before them), its last reply, up to ten edited files
and its last command with how it ended. What you typed after that last reply is marked as not
answered, including a message that was still waiting to be delivered when the session died. It goes to the new session's model provider, like the handoff. The folder's handoff switch
turns it off too.

A session with nothing to tell (only reads, and slash commands with fewer than three words after them)
is passed over for the one before it.

Harnu gives none when it cannot be sure. It looks only at sessions it saw start, from the last seven
days, started in a terminal in this folder or one above it, and only when the CLI's list of running
sessions can be read. A session you closed normally while Harnu's per-session hooks were off can
still be recapped once they are on again, if the CLI left no closing line.

## Leader notes (not for the user docs)

- A repository made later at the same path as another is told the old one's session: the session
  record holds nothing about the repository to compare.
- A queue line does not say who wrote the message. A plain message that another program sent into a
  busy session, and that never arrived, is quoted as typed. Messages in tags and turns Harnu typed
  are left out.
- A reply the session was still writing when it died is not in the transcript, so it is not shown.
- A session whose folder was removed is not recapped.
