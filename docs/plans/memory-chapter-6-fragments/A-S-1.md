# A-S-1 · Text for the files this slice does not edit

## CHANGELOG.md

### Fixed

- A session an agent opened with `create_session` stays an agent's session after Harnu restarts. Resuming or forking it no longer gives it your permission-bypass flags or your memory handoff, and no Harnu tools (a mission step's session keeps its step's tools when resumed, not when forked). A session a card or a dispatch manifest opened keeps its tools and permission flags as before, and is no longer given your handoff.
- If Harnu loses, or cannot save, its record of which sessions agents opened, Activity now says so.

## docs/harnu-features.md

Add after the sentence that ends "**Folder settings ▸ Stop giving new sessions the last handoff**)." in the project-memory paragraph, and bump the version marker:

A session `create_session` started stays one for good, across restarts. A resume or a fork of it, whoever does it, gets no permission bypass and no handoff, and no Harnu verbs, except that a resumed step session keeps its step's verbs (a fork of a step session gets none). A card or manifest session keeps its verbs and flags as before, and is given no handoff.

## docs/user/project-memory.md

In "What a new session is given", replace the third bullet with:

- Sessions started by an agent, by an automation or as a read-only companion get no handoff, and neither do other CLIs. This holds after a restart too: resuming or forking a session an agent started is still treated as the agent's.

Replace the last paragraph before "When a digest can't be written" with:

Nothing is given either when Harnu's per-session hooks are switched off (`injectPerSession` in its hook preferences), or when your Claude Boot options pass `--settings <file>`: Harnu keeps your file and adds nothing of its own.

## docs/user/agent-control.md

Add where sessions started by an agent are described:

Harnu remembers which sessions an agent opened, in `session-records.json` in its application data. Resuming or forking one later, even after a restart, does not give it more rights (one exception, at the end of the next paragraph):

- A session an agent opened with `create_session` has no permission-bypass flags and no Harnu tools. One that works on a mission step keeps its step's tools when resumed; a fork of it has none.
- A session a card or a dispatch manifest opened keeps the same tools and permission flags as before.

Harnu writes a second copy of that file (`.prev`) and reads it when the file is damaged, empty or unreadable; a damaged file is also kept as `.damaged`. If neither copy can be read, Harnu cannot tell which older sessions an agent opened: a session it has no record of then resumes without Harnu's tools and without the permission flags, while a new session has everything. The same happens after a restart if Harnu could not save an agent's session, with one exception: when nothing at all can be written there (a read-only data folder, or a disk with no room even for an empty file), that session resumes as yours, with your rights. Activity says so once when the history is lost, and says while Harnu runs that saving keeps failing (within half a minute of the first failure). To treat unknown sessions as yours again, quit Harnu and remove the `historyLost` entry from the file, or delete `session-records.json` with its `.prev` and `.lost` files (which also forgets which sessions were agents').
