# C-S-3 — prompts outlive their transcript

## CHANGELOG.md

### Changed

- A memory search still finds what you typed after Claude Code removed the session's transcript,
  or after the transcript got shorter or was rewritten. Turning session digests off for the folder
  erases it.
- The search of past prompts keeps up to 16,000 characters of a prompt (before: 2,000), and keeps
  the reply each prompt got, up to 2,000 characters with secrets masked. Replies are not searched
  or quoted yet. The first update after installing reads your transcripts again.

## docs/user/project-memory.md

In **What you asked in past sessions**, replace the paragraph **What is kept** up to "Secrets are
masked" with:

**What is kept.** What you typed, and the prompt a session was started with, also when another
session wrote it. Beside each, the last thing Claude said before your next prompt (the reply): it
is kept but not yet searched or quoted. Not tool results, commands, pasted blocks of text, later
messages from other sessions, notices, prompts a program sent through the SDK, or the sessions
Harnu's own bots run under `.harnu/bots/`.

and replace its last sentence with: At most 16,000 characters of a prompt, 2,000 of a reply, and the
newest 200 prompts of a session.

Replace **Turning it off** with:

**Turning it off.** It follows the [session digest switch](#turning-digests-off-for-a-folder): a
folder with digests off is not indexed, and what was already kept from it stops being quoted at once
and is erased at the next update, also for sessions whose transcript is long gone. After you turn
digests back on, only sessions active since then are indexed, and such a session is indexed whole,
including what you typed while digests were off. Turning them off erases every kept prompt of the
folder for good, also if you turn them back on right away: what came from a deleted transcript
cannot be read again.

Replace **Deleting it** with:

**Deleting it.** A prompt stays searchable after its transcript is deleted, by you or by Claude
Code's own clean-up, and after the transcript gets shorter or is rewritten: the index then holds the
only copy. **Forget** in the Memory pane erases the prompts and replies only Harnu still holds, one
repository at a time: those of deleted transcripts, and those a transcript which is still there no
longer holds. It does not remove digest pages. Turning digests off for the folder erases every kept
prompt. If you move a repository, what was kept of deleted sessions is not found at the new place.
For a repository you moved or removed, delete its files in `prompt-index/`: the first line of each
names its repository, and the files of one repository start with the same letters, also the ones
Harnu set aside because they were damaged. Deleting the whole `prompt-index/` folder erases every
kept prompt; Harnu then rebuilds only what your transcripts still hold.

(**Forget** is the row C-S-8 builds and F-S-5 places; drop that clause if it did not ship.)

## docs/user/agent-control.md

No change.

## docs/harnu-features.md

In **It also searches what was asked**, add after "not proof that it was done.": A quote can come
from a session whose transcript is gone, so its `sessionId` may not be one you can open or resume.
