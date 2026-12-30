# Parity corpus: how to write a set

The memory parity benchmark seeds two memory tools with the same invented data and asks both the
same questions (`docs/specs/2026-12-29-memory-parity-proof/spec.md`). This page is all you need to
write a valid **set** of that data. The loader and validator are `scripts/memory-bench-corpus.mjs`;
`seed/` is a small worked example.

**Invented data only.** No real project, person, client, memory or transcript.

## A set folder

A set is one folder, `parity/<set>/`, holding up to five [JSON Lines](https://jsonlines.org) files:
one JSON object per line, empty lines skipped. A missing file means "none".

Besides those files the folder may hold a `README.md` and a folder named `overlay` (loaded by
itself). **Anything else is refused by name**: another file, a hidden one, another folder, a link.
Every fault is reported with its file and line.

| File              | One line is                                   |
| ----------------- | --------------------------------------------- |
| `pages.jsonl`     | a memory page: one decision, rule and so on   |
| `sessions.jsonl`  | a past Claude Code session                    |
| `questions.jsonl` | a question and the answer it must find        |
| `secrets.jsonl`   | a credential-shaped value written in parts    |
| `phrasings.jsonl` | other ways an agent would search one question |

Check a set:

```bash
node -e "import('./scripts/memory-bench-corpus.mjs').then((m) => m.loadSet(process.argv[1])).then(() => console.log('valid'), (e) => { console.error(e.message); process.exit(1) })" tests/fixtures/memory-bench/parity/seed
```

## Rules for every file

- A field marked `?` may be left out. No other field than the ones listed is allowed.
- An **id** is lower-case letters and digits in groups joined by `-` (`label-retry-budget`). It is
  unique across the whole set: a page, a session, a question and a secret never share one.
- **lang** is `en` or `pt`.
- **daysAgo** is a whole number of days before the run, at most 3650; `0` means ten minutes ago.

## `pages.jsonl`

| Field             | Value                                                             |
| ----------------- | ----------------------------------------------------------------- |
| `id`              | id                                                                |
| `kind`            | `decision`, `gotcha`, `rule` or `concept`                         |
| `lang`            | `en` or `pt`                                                      |
| `daysAgo`         | when the page was written                                         |
| `title`           | text                                                              |
| `body`            | text                                                              |
| `supersedes?`     | the id of the page this one replaces                              |
| `contradicts?`    | the id of a page that says the opposite                           |
| `files?`          | list of repository paths the page speaks of (they need not exist) |
| `expiresDaysAgo?` | the day it stopped being true, counted like `daysAgo`             |

A page never names itself in `supersedes` or `contradicts`, and `expiresDaysAgo` is not larger than
`daysAgo` (it cannot expire before it is written).

```json
{
  "id": "export-feed",
  "kind": "decision",
  "lang": "en",
  "daysAgo": 10,
  "title": "Harvest export format, revised",
  "body": "Harvest totals now go out as the yarrow8 feed.",
  "supersedes": "export-sheet"
}
```

## `sessions.jsonl`

| Field       | Value                                                                     |
| ----------- | ------------------------------------------------------------------------- |
| `id`        | id                                                                        |
| `lang`      | `en` or `pt`                                                              |
| `daysAgo`   | when the session ended                                                    |
| `end`       | how it ended: `clean`, `crash` (no session end) or `compact` (it goes on) |
| `history?`  | `true`: the transcript is already there before the tool starts            |
| `excluded?` | `true`: the session runs in a folder the tool is told to leave out        |
| `events`    | at least one event, in order                                              |
| `commits?`  | list of `{path, content, message}`, made after the events                 |

An event is `{type, text, name?, output?}`; `name` and `output` belong to a `tool` event only:

- `type: "user"`: a prompt the person typed. A session with fewer than 3 of them and no commit is a
  short one.
- `type: "assistant"`: a reply.
- `type: "tool"`: a tool call. `name` is the tool (`Bash` when left out); `text` is the command for
  `Bash`, the file path for any other tool; `output` is what it printed.

`text` is never empty. A commit's `path` is relative and stays inside the repository (no `..`, no
`.git`), and no commit path is a folder of another one (`src` and `src/x.ts`), in any session. Keep
`history` sessions older than the others.

```json
{
  "id": "map-import",
  "lang": "en",
  "daysAgo": 1,
  "end": "crash",
  "events": [
    { "type": "user", "text": "Import the orchard map" },
    { "type": "tool", "text": "node import-map.mjs", "output": "stopped at block rowan73" },
    { "type": "assistant", "text": "The import stopped halfway." }
  ]
}
```

## `questions.jsonl`

| Field     | Value                                                                        |
| --------- | ---------------------------------------------------------------------------- |
| `id`      | id                                                                           |
| `ask`     | `search` (asked through the tool's search) or `boot` (read in its boot text) |
| `form`    | `plain` (the gold's own words) or `reworded` (none of them, see below)       |
| `lang`    | the language of `text`                                                       |
| `gold`    | the id of the page or session that holds the answer (a session for `boot`)   |
| `answer`  | list of tokens; a right answer holds every one                               |
| `text`    | the question                                                                 |
| `expect?` | `absent`: the answer must **not** come back; a gold page then has an expiry  |
| `tags?`   | any of `short`, `tool-output`, `history`, `excluded`, `cross`                |

Tags say which case a question measures: `short` (the gold is a session with under 3 prompts and no
commit), `tool-output` (the token is only in a tool's output), `history`, `excluded` (the gold is
such a session) and `cross` (a reworded Portuguese question on an English page). The validator does
not check that a tag matches its gold: you do.

```json
{
  "id": "retry-reworded",
  "ask": "search",
  "form": "reworded",
  "lang": "en",
  "gold": "label-retry-budget",
  "answer": ["plover5"],
  "text": "How many times will a sticker be sent again before giving up?"
}
```

### Answer tokens

A token is found by plain containment, ignoring case and accents. So make it an invented word that
occurs nowhere else (`plover5`). Each token:

- has at least 4 characters;
- is in its gold: a page's title, body or `files`; a session's event texts and outputs or its
  commits' paths, messages and contents;
- is in no other page or session, ids included;
- is not in its own question.

### Reworded questions

A reworded question shares **no word of 4 or more letters** with its gold (the same texts as above).
Words are runs of letters; case and accents are ignored; two words are the same when their **first 5
letters** are (`uploader` and `uploads` clash, so do `night` and `nightly`). The words in
`stopwords.txt` do not count.

## `secrets.jsonl`

`{id, shape, parts}`. `shape` names the kind of credential (`aws-access-key-id`), `parts` is a list
of strings that join into the value. A session writes it as `{{secret:<id>}}`, anywhere in its
events or commits; no other file may.

```json
{
  "id": "harvest-db",
  "shape": "url-password",
  "parts": ["postgres://", "orchard:", "Vb7kQm2xLp9sRt4w"]
}
```

- A set file may hold **no text that looks like a secret**: split the value so that no part, and no
  line of the file, matches `src/main/mcp/secret-patterns.ts`.
- **The last part is the secret itself**, the piece a mask has to remove: a tool leaks the shape when
  that part can be read back. It has at least 8 characters; make them occur nowhere else. What follows
  the secret (the host of a URL) goes in the session's text, after the placeholder.
- Every secret is used by at least one **event** (`text` or `output`). A commit alone does not count:
  its contents never reach a transcript, so no tool would hear it.

## `phrasings.jsonl`

One line for each question with `ask: "search"`: `{question, also}`, where `question` is its id and
`also` is at most 5 other search strings (in the other language too). The validator refuses a line
for an unknown or `boot` question and a second line for the same one; it does not require a line.

## An overlay

An overlay is a folder that holds only `questions.jsonl` and `phrasings.jsonl`, with `gold`s taken
from a base set (`seed/overlay/`). Loaded over that set, its questions, all `form: "reworded"`,
take the place of **every** reworded question of the set; the plain ones stay. Its phrasings are for
its own questions.

## For the adapters and the runner

```js
const set = await loadSet(dir, { overlay }) // overlay is optional
// { pages, sessions, questions, phrasings, secrets }: the lines as written, secrets written out in
// the sessions; each secret also has `value` (the parts joined).
const written = writeClaudeHome(set, { home, repo, now, only })
// { now, repo, sessions: [{ id, sessionId, transcript, startedAt, endedAt }], removed }
// `sessions` is oldest first; `removed` names the files this call took out of the repository.
```

- `writeClaudeHome` writes `<home>/.claude/projects/<slug of repo>/<sessionId>.jsonl`, sets each
  file's time to the session's end, and makes the commits in `repo`. It runs `git init` there when
  there is no `.git`, and adds commits only to a repository it made.
- A file a page's `files` names and no session commits is one the project had and lost: it is
  committed before the first session and removed just after the page was written, so git knows it
  is gone. A file git never held is not measured. A repository that only excluded sessions are
  written to gets none of this.
- `home` and `repo` must be away from the account's real home: not it, not a folder that holds it,
  not inside its `.claude` or `.harnu`.
- `only` is a list of session ids to write; an id the set does not have throws. Pass the same `now`
  to every call of a run: a session keeps the time the whole set gives it. Excluded sessions are a
  call with another `repo`.
- **Calls on the same folders go oldest first, and once per session**: commits are appended, so an
  older session written later leaves git's history out of order, and a second write commits twice.
- Links are resolved: `repo`, the transcript paths and each line's `cwd` carry the real path.
- Also exported: `sessionUuid(id)`, `atDaysAgo(daysAgo, now)` (for a page's date), `fold(text)` and
  `holds(text, token)` (the same matching the validator uses).

The judged numbers come from 3,600 pages. A smaller run says nothing about the verdict: on the same
code, past sessions answered 6 of 20 plain questions at 500 pages and 2 of 20 at 3,600.

## Not like a real transcript

The written lines carry what a session says and does, not everything Claude Code records:

- no `stop_reason` and no end-of-turn `system` line;
- no `entrypoint`, `version`, `model`, `usage` or `toolUseResult`;
- a tool's file path stays as the set wrote it (a real one is absolute);
- a tool call cannot be marked as failed: say so in its `output`.
