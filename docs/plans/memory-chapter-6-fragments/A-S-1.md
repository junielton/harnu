# A-S-1 · Text for the files this slice does not edit

## CHANGELOG.md

### Fixed

- A session an agent started stays an agent session after Harnu restarts. Resuming or forking it no longer gives it the full Harnu server, your permission-bypass flags or your memory handoff.

## docs/harnu-features.md

Add after the sentence that ends "**Folder settings ▸ Stop giving new sessions the last handoff**)." in the project-memory paragraph, and bump the version marker:

A session `create_session` started stays one for good, across restarts: a resume or a fork of it has no Harnu verbs (a step session keeps its step's verbs) and no permission bypass, whoever resumes it. A card or manifest session keeps its verbs and flags on a resume, and is given no handoff.

## docs/user/project-memory.md

In "What a new session is given", replace the third bullet with:

- Sessions started by an agent, by an automation or as a read-only companion get no handoff, and neither do other CLIs. This holds after a restart too: resuming or forking a session an agent started is still treated as the agent's.

Replace the last paragraph before "When a digest can't be written" with:

Nothing is given either when Harnu's per-session hooks are switched off (`injectPerSession` in its hook preferences), or when your Claude Boot options pass `--settings <file>`: Harnu keeps your file and adds nothing of its own.

## docs/user/agent-control.md

Add where sessions started by an agent are described:

Harnu remembers which sessions an agent started, in `session-records.json` in its application data. Resuming one later, even after a restart, does not give it more than it had: no full Harnu server and no permission-bypass flags. If that file is damaged or cannot be read, Harnu cannot tell who started a session, so from then on a resume or fork of any session it has no record of gets the reduced rights. A damaged file is kept beside the new one as `session-records.json.damaged`. To go back to treating unknown sessions as yours, quit Harnu and remove the `historyLost` entry from the file (or delete the file, which also forgets which sessions were agents').
