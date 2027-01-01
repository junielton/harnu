---
status: approved
tier: large
---

# Memory captures everything worth keeping, and no secret

## Problem

Harnu's memory was compared with ai-memory (v3.8.1, commit `6e63c512`) on 2026-12-29. Five
capture rows are worse. Paths below are under `src/main/mcp/` unless they say otherwise.

| row | today (read in the code at this branch)                                                                                         | ai-memory                                                                  |
| --- | ------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------- |
| R27 | Digests run one narrow mask (`secret-patterns.ts`); only the prompt index adds the wide one (`prompt-mask-core.ts`).            | One sanitizer on everything stored: generic `*_KEY/_TOKEN/_SECRET`, more.  |
| R04 | No commit and under 3 user turns leaves no page (`digest-core.ts:274`); prompts are searchable only while the transcript lives. | One prompt or tool call gets a page.                                       |
| R05 | Typed prompts only, cut at 2,000 characters, dropped with the transcript (`prompt-index.ts:289`); no command output.            | Prompts (16 KiB) and tool excerpts (2,000 bytes), never pruned by default. |
| R07 | Sessions older than 7 days need the **Import older sessions** button.                                                           | The 25 newest, by itself, on the first start in an empty project.          |
| R28 | One per-folder switch, on by default (`src/main/session-digests.ts:99`).                                                        | Also an allowlist mode and ignored paths.                                  |

Measured on 2026-12-29 (counts only, no text read out):

- **Masks, 30 invented secrets.** The digest mask hid 4, the prompt mask 19, the memory write lint
  refused 4. 11 shapes passed both masks.
- **False alarms, 34 clean lines.** The digest mask changed 1, the prompt mask 20 (`max_tokens=4096`,
  `Tests pass: all green`, `auth: add the login screen`). So the wide mask cannot be put on digests
  as it is. On this repo's 2,316 stored digest pages it would still change 20 (28 places).
- **Short sessions, this repo, 889 transcripts.** 240 of 241 sessions with 3 or more user turns have
  a digest. Of 541 with 1 or 2, only 154 do.
- **Raw evidence.** 318 of 1,656 typed prompts are longer than 2,000 characters, none longer than
  16,000. Text kept goes from 1.02 MB to 1.46 MB at the higher cap.
- **Command output.** 49,695 Bash results (copies left by resumed sessions counted once), median
  1,139 bytes, 90th percentile 8,117, 143 MB in all. Command plus a 2,000-byte excerpt of each is
  79 MB over 43 days of this machine's unusually heavy use; 20 MB holds only the newest 164 sessions,
  six days. Subagents' own transcripts hold some 16,000 more calls.

Request atoms:

- R-1 No secret in anything memory keeps (row R27).
- R-2 A short session leaves something (row R04).
- R-3 A typed prompt outlives its transcript (row R05).
- R-4 "What did that command print?" has an answer (row R05).
- R-5 Past sessions arrive without a button (row R07).
- R-6 Capture can be off unless turned on (row R28).
- R-7 Paths can be left out of capture (row R28).
- R-8 A user who deletes on purpose can still make the kept text disappear.
- R-9 The mask raises no false alarm on ordinary prose and code.
- R-10 What Claude answered to a typed prompt can be found again (row R15, the search spec).

### Earlier decisions reopened

| decision                                                                 | why it was made                                             | what changed                                                                    |
| ------------------------------------------------------------------------ | ----------------------------------------------------------- | ------------------------------------------------------------------------------- |
| U1 D-1: 3 user turns make a no-commit session worth a digest             | Same set as the coverage metric M1.                         | 387 short sessions left no page. M1 keeps its 3-turn denominator (D-1).         |
| U1 NG-5 and D-9, lifted on 2026-12-23 for a button only                  | Older history was left to T196; nothing wrote it by itself. | The comparison: a new user's first day is empty (D-7).                          |
| `docs/user/project-memory.md`: deleting a transcript removes its prompts | The index held nothing the transcripts did not.             | Claude Code removes old transcripts by itself; keeping is the point (D-3, D-4). |

### What already exists

| work                               | verdict            | why                                                                                                |
| ---------------------------------- | ------------------ | -------------------------------------------------------------------------------------------------- |
| PR #708 (memory upgrade)           | reused             | It is this branch's head; every line cited is from it.                                             |
| PR #55 (T450 secret scrubber spec) | untouched          | A mod that masks before the transcript is stored. It shares the shape list, no file.               |
| PR #690, #528, #653                | untouched          | No capture file among their files. New records here carry no Claude-only field.                    |
| BUG-312 (rare secret shapes)       | superseded in part | "One pass is enough" moves into S-1. The rest stays on the card.                                   |
| BUG-365, BUG-375, BUG-250, BUG-367 | untouched          | Not needed to close a row. Slash commands are not typed turns, so BUG-367's polls gain no digest.  |
| T857 (redact, do not drop)         | reused             | Already in the code.                                                                               |
| T196 (seed memory from git)        | untouched          | History from the repository, not from sessions.                                                    |
| specs t192, t193                   | untouched          | Search and lifecycle.                                                                              |
| spec t195                          | superseded         | Already marked so; its "commit only" gate is not what the code does.                               |
| spec "memory search by meaning"    | agreed seam        | It owns search; this spec owns every written record: S-3 keeps `reply`, S-4 adds `command-log v1`. |

## Goals

- G-1 Nothing Harnu writes from a session holds a credential of a listed shape.
- G-2 A one-question session can be found again.
- G-3 Past prompts and command output answer a search after the transcript is gone.
- G-4 A new repository starts with its recent sessions in memory.
- G-5 One switch makes capture opt-in; one file leaves paths out.

**Non-goals:**

- NG-1 Pages already on disk are neither rewritten nor masked when `memory_read` or `memory_query`
  returns them (R-1; D-8).
- NG-2 No output of tools other than Bash is kept, and of what Claude wrote only the last reply to
  each typed prompt (S-3) (R-4, R-10; D-5).
- NG-3 No scan for random-looking strings with no name or prefix (R-1, R-9); ai-memory declares the same.
- NG-4 No change to ranking or matching of past text (R-4): the search spec owns it.
- NG-5 Path rules do not filter prose: typed prompts and answers are not path-filtered (R-7).
- NG-6 **Forget** does not remove digest pages; they are files in the repository's memory (R-8).
- NG-7 A session open when its folder is turned on is captured whole, as the folder switch does
  today (R-6).

**Anti-goals:** a `hot.md` whose "Last session" is a one-line question; a mask that eats commit
subjects; kept text of a folder the operator switched off.

## Slices

Order: **S-1 first** (every other slice uses its mask). Then two lanes, **S-2 → S-5** and
**S-3 → S-4**, then **S-6**, **S-7** and **S-8**. Waits across specs are in
`docs/plans/2026-12-29-memory-chapter-6.md`. No slice edits `CHANGELOG.md`, `docs/harnu-features.md`
or `docs/user/`: a slice with something to say there also adds
a fragment file (`C-S-<n>.md`), and the chapter's docs slice writes them. Every
string and `design.md` rule comes from the first-use spec's S-1; a string it could not know is added
by the slice that needs it and said in its report. Both locale
files are then always allowed to it.

### S-1 · One mask on every copy

One exported `maskCapture` (the narrow mask, then the wide one), used at every place that copies
transcript or git text into memory, state, an injected block or a consolidation input. The injected
boot block is rendered by `renderBootBlock` in `handoff-core.ts` (body, prompt rows, branch names),
so `handoff-injection.ts` needs no edit. It raises
`PROMPT_INDEX_SCHEMA` to 5.

- depends-on: —
- substrate: worktree
- files-may-touch: `src/main/mcp/secret-patterns.ts`, `src/main/mcp/prompt-mask-core.ts`, `src/main/mcp/prompt-index-core.ts`, `src/main/mcp/digest-core.ts`, `src/main/mcp/digest-transcript.ts`, `src/main/mcp/digest-engine.ts`, `src/main/mcp/handoff-core.ts`, `src/main/memory-handoff.ts`, `src/main/memory-digest.ts`, `src/main/memory-runner/core.ts`, `tests/capture-mask.test.ts`, `tests/digest-redaction.test.ts`, `tests/secret-patterns.test.ts`, `tests/memory-prompt-mask.test.ts`
- produces: capture-mask
- consumes: —
- acs: AC-1, AC-2, AC-3, AC-4

Shapes that must be hidden (tests build each value at run time, so no credential-shaped text is in
the repository): env-style names ending `_KEY`, `_TOKEN`, `_SECRET`, `_PASSWORD`,
`SECRET_KEY_BASE` (also a 9-character password); a YAML or JSON password or client secret with
symbols; `Authorization` Basic and token, `x-api-key` and `Cookie` headers; Telegram bot tokens
(bare and in an API URL); SendGrid and Hugging Face keys; Slack and Discord webhook URLs; an Azure
`AccountKey`; `.npmrc` `_authToken`; a Docker `auth` entry; a netrc password; `--password`,
`mysql -p` and `curl -u`; a token as URL user; `api_key` and `sig` query values; known vendor
prefixes as today.

Lines that must stay unchanged:

`inputTokens: 5000` · `total tokens: 42,118` · `token: the unit a model reads` ·
`token: refresh flow` · `auth: add the login screen` · `auth: retry on 401` · `pass: 12 of 12` ·
`Tests pass: all green` · `password: string` · `secret: z.string()` · `apiKey = process.env.API_KEY` ·
`API_KEY=${API_KEY}` · `TOKEN_LIMIT=200000` · `max_tokens=4096` · `PASSWORD_MIN_LENGTH=12` ·
`secretName: production-db-credentials` · `SECRET_NAME=my-app-secret` · `TOKEN_FILE=/var/run/token` ·
`const token = await getToken()` · `auth=true` · `useAuth: false` · `token_type: bearer` ·
`primary_key: id` · `sort_key=created_at` · `PUBLIC_KEY=ssh-ed25519` · `KEY_CODE=13`.

The rule, not a list of those lines: `_KEY` counts only in an upper-case env name, never `PUBLIC_KEY`
or `KEY_CODE`, with a value of 8 or more characters holding a letter and a digit. `pass:`, `auth:` or
`token:` followed by a plain word that goes on as a sentence is prose.

`secret-patterns.ts` (so a memory write refuses them too) takes the fixed formats: Telegram,
SendGrid, Hugging Face, Slack and Discord webhooks, Azure `AccountKey`. Rules that need context (a
header, a name, a query) go in the wide mask, which only redacts.

### S-2 · A short session leaves a brief digest

One predicate serves the live edges, the catch-up, the import and Cleanup's orphan digest. A commit
(or, where commits are not read, a git call, as the import does today) or 3 user turns: a digest as
today. Otherwise 1 turn the operator typed (counted as `typedText` does, so no slash command, `!`
line or program prompt) with an assistant answer after it: the same page, its header carrying
`· brief ·`. The newest entry of a page decides its mark. A brief page does not count as "has a
digest", so a session that grows still gets its full page. It never moves `hot.md`. Consolidation
leaves a `brief` or `local only` page out, as it leaves an old page with no signal.

- depends-on: S-1
- substrate: worktree
- files-may-touch: `src/main/mcp/digest-core.ts`, `src/main/mcp/digest-transcript.ts`, `src/main/mcp/digest-engine.ts`, `src/main/mcp/digest-import.ts`, `src/main/mcp/digest-state.ts`, `src/main/gc/gc-orphan-digest.ts`, `src/main/mcp/handoff-core.ts`, `src/main/memory-handoff.ts`, `src/main/memory-runner/runtime.ts`, `tests/mcp-digest-core.test.ts`, `tests/digest-engine.test.ts`, `tests/memory-import.test.ts`, `tests/gc-orphans-digest.test.ts`, `src/main/mcp/digest-io.ts`, `src/main/memory-digest.ts`
- produces: digest-gate
- consumes: capture-mask
- gated-by: D-1, D-2
- acs: AC-5, AC-6, AC-7, AC-8

### S-3 · Prompts outlive their transcript

The index keeps the records of a transcript that is gone, keeps the file of a repository that only
has such records, and answers from them without marking itself stale. The prompt cap goes to 16,000
and `PROMPT_INDEX_SCHEMA` to 6: present transcripts are read again from the start, kept records are
masked again, never dropped. A file that does not parse is set aside, never overwritten. A build only
visits repositories that still list sessions, so the first build after start, and after a switch
changes, also visits every kept file and erases what is off. **Forget** and the count of kept sessions are calls of the prompt index, one repository each
(S-8 puts them on screen); the user guide says which folder to delete for a repository that was moved
or removed.

**The reply.** A kept prompt record gains `reply`: the last main-chain assistant text before the next
typed prompt, masked by `maskCapture` and then cut at 2,000 characters. It is kept, masked again and
erased with its prompt, by the same Forget and the same switch. Nothing reads it here: the search
spec's S-5 does, and its D-4 decides whether it is written at all. In this repo that is 1,852
replies, 1.9 MB beside 1.2 MB of prompts.

- depends-on: S-1
- substrate: worktree
- files-may-touch: `src/main/mcp/prompt-index-core.ts`, `src/main/mcp/prompt-index.ts`, `tests/memory-prompt-index.test.ts`, `tests/memory-kept-forget.test.ts`
- produces: kept-records
- consumes: capture-mask
- gated-by: D-3, D-4
- acs: AC-9, AC-10, AC-20

### S-4 · What a command printed

New `command-log v1`: one JSONL per repository, mode 0600, in a `command-log/` folder beside the
prompt index (so `memory-digest.ts` is not touched). One line per Bash call:
`{ sessionId, folder, toolUseId, at, command, output, failed, cut }`, once per `toolUseId`. It
includes the calls of the session's subagents, under the parent session. Command up to 500
characters, output up to 2,000 bytes (head and tail), both masked **before** the cut. 100 MB per
repository, oldest first out. Its first pass reads every present transcript from the start. It follows
the prompt index's switch, blocked-folder filter, keep rule and **Forget**.

The output is withheld (the command stays) when a word of the command names a secret file (`.env*`,
`*.pem`, `*.key`, `id_*`, `.netrc`, `.npmrc`, `.pypirc`, `.pgpass`, `.git-credentials`,
`credentials*`, `*.tfstate`, `.docker/config.json`, anything under `.ssh/`, `.aws/`, `.kube/`), or a
part of it is `env` or `printenv` alone, `export -p` or `kubectl get secret`. Parts are what `|`,
`;` and `&` separate. The list is the second line of defence; the mask is the first.

`memory_query` gains `commands: [{ sessionId, at, command, output, failed }]`, at most 3, newest
first, none with `prompts: false` or `scope: "global"`, and none for a session that gets no prompt
search (`reader`, `worker` and `verifier` of the every-session spec's S-2). The tool's description belongs to the search
spec's S-1, which writes this spec's sentence, verbatim: "Past shell commands and their output come
back under `commands`."

- depends-on: S-3
- substrate: worktree
- files-may-touch: `src/main/mcp/command-log.ts`, `src/main/mcp/prompt-index.ts`, `src/main/mcp/prompt-index-core.ts`, `src/main/mcp/memory-store.ts`, `src/main/mcp/tool-handlers.ts`, `src/main/memory-ipc.ts`, `tests/command-log.test.ts`, `tests/memory-prompt-index.test.ts`
- produces: command-log
- consumes: kept-records, capture-mask
- gated-by: D-5, D-6
- acs: AC-12, AC-13, AC-14, AC-15

### S-5 · A new repository gets its past sessions

At app start, before the digest engine writes anything, Harnu notes each listed repository whose
memory holds no digest page. For each, once, it imports the 25 newest sessions that pass the gate
through the existing importer, marked `· local only ·`, **without** `requested`, so a session that
ran while its folder was off stays out. No model call, one Activity notice that names the Memory pane. It is a function of the importer
(`digest-import.ts`), so the parity adapter can call it.

- depends-on: S-2
- substrate: worktree
- files-may-touch: `src/main/mcp/digest-import.ts`, `src/main/mcp/digest-engine.ts`, `src/main/mcp/digest-core.ts`, `src/main/mcp/digest-state.ts`, `src/main/memory-digest.ts`, `src/main/memory-import-ipc.ts`, `tests/memory-import.test.ts`
- produces: first-open-import
- consumes: digest-gate
- gated-by: D-7
- acs: AC-16

### S-6 · Capture only where turned on

Settings → Memory gets one switch, **Capture sessions by default** (on). Off: a folder is captured
only when its folder-menu switch is on. The hint says, before the click, that turning it off also
erases the kept text of folders that are not on. Turning it back on records when, as the folder
switch does.

- depends-on: S-4
- substrate: worktree
- files-may-touch: `src/main/session-digests.ts`, `src/main/memory-ipc.ts`, `src/preload/index.ts`, `src/renderer/src/components/MemoryLocationPane.vue`, `tests/session-digests-switch.test.ts`
- produces: —
- consumes: kept-records, command-log
- gated-by: D-9
- acs: AC-17, AC-18

### S-7 · Paths left out

`.harnu/capture-ignore`, one glob per line, relative to the checkout root (a worktree without one
reads the main checkout's). A command that names a matching path is not recorded at all, and matching
paths leave the digest's file list and `hot.md`'s files.

- depends-on: S-4, S-5
- substrate: worktree
- files-may-touch: `src/main/mcp/capture-ignore.ts`, `src/main/mcp/command-log.ts`, `src/main/mcp/digest-core.ts`, `src/main/memory-handoff.ts`, `tests/capture-ignore.test.ts`, `src/main/mcp/digest-engine.ts`
- produces: —
- consumes: command-log, first-open-import
- gated-by: D-10
- acs: AC-19

### S-8 · The kept-sessions row

A component for one row, shown only when something is kept: "{n} deleted sessions are still
searchable · **Forget**", with an inline **Forget / Cancel**, and the two calls behind it (the count,
and S-3's Forget). This slice does not mount it: the first-use spec's S-5 places it in the Memory
pane's foot, below the scroll body, so nothing moves.

- depends-on: S-3
- substrate: worktree
- files-may-touch: `src/main/memory-ipc.ts`, `src/preload/index.ts`, `src/renderer/src/components/MemoryKeptStrip.vue`, `tests/memory-kept-strip.test.ts`
- produces: kept-row
- consumes: kept-records
- acs: AC-11

## Acceptance criteria

| id    | statement                                                                                                                                                                                                                                                                                           | proof                                                                      | refines/inherits | covers    |
| ----- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------- | ---------------- | --------- |
| AC-1  | `maskCapture` leaves no part of the secret value for every shape listed under S-1.                                                                                                                                                                                                                  | test:tests/capture-mask.test.ts::hides every listed shape                  | —                | R-1       |
| AC-2  | With each shape in every copied source (typed prompt, reply, answer, question answer, recap and away summaries, last prompt, open question, title, branch, commit subject, file path, mission, card and decision text), no page, state file, index, injected block or consolidation input holds it. | test:tests/digest-redaction.test.ts::no listed shape survives any write    | AC-1             | R-1       |
| AC-3  | Every line listed under S-1 comes out unchanged by the rule stated there, and the prompt mask's existing untouched table stays green.                                                                                                                                                               | test:tests/capture-mask.test.ts::leaves the listed lines                   | AC-1             | R-9       |
| AC-4  | A memory write holding a new fixed format is refused; one pass hides what two would; 5 MB of near-matches takes under 2 s (0.65 s today); `PROMPT_INDEX_SCHEMA` is at least 5.                                                                                                                      | test:tests/secret-patterns.test.ts::new formats refuse a write             | AC-1             | R-1       |
| AC-5  | A 1-turn answered session with no commit leaves a `brief` page by the end edge, the catch-up, the import and Cleanup's orphan digest; with a commit it leaves a full one; slash commands, `!` lines and program prompts alone leave nothing.                                                        | test:tests/digest-engine.test.ts::a short session leaves a brief page      | —                | R-2       |
| AC-6  | Writing a brief page leaves `hot.md`'s last session and in-flight lines as they were, and consolidation sends neither it nor its transcript.                                                                                                                                                        | test:tests/digest-engine.test.ts::a brief page moves and sends nothing     | AC-5             | R-2       |
| AC-7  | A catch-up pass takes full sessions before brief ones.                                                                                                                                                                                                                                              | test:tests/digest-engine.test.ts::full sessions are caught up first        | AC-5             | R-2       |
| AC-8  | A session with a brief page that grew to 3 turns while Harnu was closed gets its full page, by catch-up and by import.                                                                                                                                                                              | test:tests/digest-engine.test.ts::a brief page does not block the full one | AC-5             | R-2       |
| AC-9  | Starting from a schema-5 index: a long prompt is re-read at 16,000; after the transcript is deleted, two rebuilds and no session left in the repository, a search returns it with no `building` flag; an unparsable file is not overwritten.                                                        | test:tests/memory-prompt-index.test.ts::keeps prompts of a gone file       | —                | R-3       |
| AC-10 | **Forget** removes every record of gone transcripts in that repository and nothing else; switching the folder off removes them too, also when no session of that repository is listed.                                                                                                              | test:tests/memory-kept-forget.test.ts::forget removes only gone sessions   | —                | R-8       |
| AC-11 | The row renders only when something is kept, and **Forget** asks once, inline, before it calls.                                                                                                                                                                                                     | test:tests/memory-kept-strip.test.ts::shows only when something is kept    | AC-10            | R-8       |
| AC-12 | A Bash call, main or subagent, is recorded once, masked before the head-and-tail cut (a secret across each cut leaves no part), also when its result arrives after a pass; over 100 MB the oldest go.                                                                                               | test:tests/command-log.test.ts::records a masked excerpt under the cap     | AC-1             | R-4       |
| AC-13 | `cat app/.env`, `env \| grep X` and `kubectl get secret -o yaml` are recorded with no output; `env X=1 npm test` and `cat README.md` keep theirs.                                                                                                                                                   | test:tests/command-log.test.ts::withholds output for secret sources        | AC-12            | R-1       |
| AC-14 | `memory_query` for a word found only in a command's output returns that command, excerpt and session, also after the transcript is deleted, in under 1 s over a full log (20 MB parses in 48 ms today).                                                                                             | test:tests/memory-prompt-index.test.ts::answers what a command printed     | AC-12            | R-4       |
| AC-15 | A blocked folder's commands are never returned, nor any to a session without prompt search; **Forget** and the folder switch erase command records as they do prompts.                                                                                                                              | test:tests/command-log.test.ts::forget and switches erase the log          | AC-10            | R-8       |
| AC-16 | An empty memory gets its 25 newest passing sessions once, `local only`, with no model call and one notice; a second start, a memory with digests and a folder that is or was off then write nothing of those.                                                                                       | test:tests/memory-import.test.ts::an empty memory fills once               | AC-5             | R-5       |
| AC-17 | With the default off, no digest, prompt or command of a folder not turned on is stored by any route and kept ones are erased; turning it on captures only sessions active after.                                                                                                                    | test:tests/session-digests-switch.test.ts::default off captures nothing    | —                | R-6       |
| AC-18 | Settings → Memory shows the switch and its hint about erasing.                                                                                                                                                                                                                                      | capture:settings/memory@capture-off                                        | AC-17            | R-6       |
| AC-19 | A command naming an ignored path is not recorded, and the path appears in no digest file list and no `hot.md`.                                                                                                                                                                                      | test:tests/capture-ignore.test.ts::an ignored path is left out             | AC-12            | R-7       |
| AC-20 | After the transcript is deleted, the kept record of an answered prompt holds its `reply`, masked before the cut and at most 2,000 characters; Forget and the folder switch erase it.                                                                                                                | test:tests/memory-prompt-index.test.ts::keeps the reply with its prompt    | AC-9             | R-10, R-8 |

## Open decisions

| id   | question                                                                                      | options                                                                                                    | default                              | status                                                                        |
| ---- | --------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- | ------------------------------------ | ----------------------------------------------------------------------------- |
| D-1  | When is a short session worth a page (R-2)?                                                   | 1 typed turn with an answer · only if it changed a file (75 of 193) · keep 3                               | 1 typed turn with an answer          | decided · chosen: 1 typed turn with an answer · operator, 2026-12-29          |
| D-2  | May a brief page move `hot.md` or go to consolidation (R-2)?                                  | neither · `hot.md` only · both                                                                             | neither: nothing new is sent         | decided · chosen: neither · operator, 2026-12-29                              |
| D-3  | How long is text kept after its transcript is gone (R-3)?                                     | until Forget · 365 days · dropped, as today                                                                | until Forget                         | decided · chosen: until Forget · operator, 2026-12-29                         |
| D-4  | How does a deliberate delete take effect (R-8)?                                               | Forget per repository and the folder switch · Forget per session · guess from the file's age · switch only | Forget per repository and the switch | decided · chosen: Forget per repository and the switch · operator, 2026-12-29 |
| D-5  | Which tool output is kept, and how much (R-4)?                                                | every Bash call, 100 MB a repository · 20 MB · failed calls only · every tool · none                       | every Bash call, 100 MB              | decided · chosen: every Bash call, 100 MB · operator, 2026-12-29              |
| D-6  | May `memory_query` hand command excerpts to the asking session, and so to its model provider? | yes, as past prompts today · show them in the app only                                                     | yes                                  | decided · chosen: yes · operator, 2026-12-29                                  |
| D-7  | How do past sessions arrive (R-5)?                                                            | by itself, 25 newest, local only · one offer with a button · button only, as today                         | by itself, local only                | decided · chosen: by itself, local only · operator, 2026-12-29                |
| D-8  | What about secrets in pages already written (R-1)?                                            | leave them as written · mask them in `memory_read` and `memory_query` · a button that rewrites them        | leave them as written                | decided · chosen: leave them as written · operator, 2026-12-29                |
| D-9  | Is a global opt-in mode needed (R-6)?                                                         | a switch in Settings → Memory · none                                                                       | the switch, on by default            | decided · chosen: the switch, on by default · operator, 2026-12-29            |
| D-10 | Are chosen paths left out (R-7)?                                                              | `.harnu/capture-ignore` · only the built-in secret files                                                   | the file                             | decided · chosen: the file · operator, 2026-12-29                             |

## Amendments · Deviations

Append-only after approval.

| date       | kind      | what changed                                                                                                                                                                                                                                                                                                                                     | by     |
| ---------- | --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------ |
| 2026-12-30 | deviation | Found by C-S-3. AC-10: for a session whose transcript is present, Forget also erases the kept prompts and replies that no transcript of it holds any more. The count is the sessions with text only memory holds, of either kind, whatever the switch says. When a transcript cannot be read, that record stays whole and Forget answers `null`. | leader |
| 2026-12-30 | deviation | Found by C-S-8. The row of the kept sessions speaks of deleted text, not of deleted sessions, because a present session that lost a prompt counts too.                                                                                                                                                                                           | leader |
| 2026-12-30 | deviation | Found by C-S-8. After 30 seconds the row says it is still forgetting and can be closed.                                                                                                                                                                                                                                                          | leader |
| 2026-12-30 | deviation | Found by C-S-5. "Local only" belongs to the session until a person asks.                                                                                                                                                                                                                                                                         | leader |
| 2026-12-30 | deviation | Found by C-S-5. A cut fill goes on at the next start, three starts at most, with the sessions chosen first.                                                                                                                                                                                                                                      | leader |
| 2026-12-30 | deviation | Found by C-S-5. Sessions last active before digests were turned back on are left out.                                                                                                                                                                                                                                                            | leader |
| 2026-12-30 | deviation | Found by C-S-4. A command's output is left out when in doubt (19.00% of 147,141 real calls, 19.5% before the check); the command itself stays.                                                                                                                                                                                                   | leader |
| 2026-12-30 | deviation | Found by C-S-4. A variable is believed only when the whole command is made of a few plain forms.                                                                                                                                                                                                                                                 | leader |
| 2026-12-30 | deviation | Found by C-S-4. The texts say that Harnu cannot know every command.                                                                                                                                                                                                                                                                              | leader |
| 2026-12-30 | deviation | Found by C-S-7. `command-withhold.ts` was edited too: its reading of a command is reused, with no second parser.                                                                                                                                                                                                                                 | leader |
| 2026-12-30 | deviation | Found by C-S-7. A list that cannot be applied records nothing until it is fixed.                                                                                                                                                                                                                                                                 | leader |
| 2026-12-30 | deviation | Found by C-S-7. About one real command in a hundred keeps no output because its paths cannot be told.                                                                                                                                                                                                                                            | leader |
| 2026-12-30 | deviation | Found by C-S-6. Files outside the list were edited: `prompt-index.ts`, `command-log.ts`, `memory-digest.ts`, `stores/memory.ts`.                                                                                                                                                                                                                 | leader |
| 2026-12-30 | deviation | Found by C-S-6. While capture is off by default, a command that an on folder's session ran in another folder, one that is there and not on, is not kept.                                                                                                                                                                                         | leader |
| 2026-12-31 | deviation | Found by the QA with the real Claude. Forget also erases what the handoff snapshots, the digest state and the Your move cards and labels hold of this repository’s sessions whose transcript is gone. `hot.md` and the summaries stay, and the question now says they can quote a reply.                                                         | leader |
