---
status: approved
tier: large
---

# Memory parity proof: one benchmark both tools take

Mission `mnt-3804f3ee`, chapter 6, step `stp-51`. PRD: `docs/prds/T618-project-memory-upgrade.md`. Harnu is compared with ai-memory v3.8.1 (`github.com/akitaonrails/ai-memory`, commit `6e63c512`).

## Problem

The comparison made on 2026-12-24 has 41 rows: 17 worse, 14 equal, 3 better, 5 different by choice, 2 unknown. Three of them are about the proof itself:

| Row  | Today                                                                                                                                                                                                                                                                                      |
| ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| R32  | Nobody else can reproduce Harnu's search number. `npm run memory:bench` is in the repo, but its 46 questions point at this machine's private memory; the 40 holdout and 40 reworded questions and their script are outside the repo. ai-memory publishes 470 public questions per release. |
| N3   | Reworded questions: Harnu 7 of 40 right, against 30 of 40 for the original wording. ai-memory was never run, so its number is unknown.                                                                                                                                                     |
| R19b | Cost per session is unmeasured on both sides.                                                                                                                                                                                                                                              |

The comparison also rests on reading ai-memory's code: it was never run.

Harnu's per-session memory text today, known parts only: definitions of `memory_read`, `memory_query`, `memory_append` and `memory_promote` 9,704 characters (measured 2026-12-29 at `cc8d1f6b1`: name, description and input schema as compact JSON); the memory section of `docs/harnu-features.md` 13,622 characters; boot block at most 8,000; a page-less `memory_read` of this repo's memory 7,847 bytes (`docs/reports/2026-11-memory-u4-ab.md`).

Request atoms:

- R-1 The operator: Harnu's memory cannot end up inferior to ai-memory.
- R-2 One benchmark that both tools take, on invented data in the repository, that anyone can run (row R32).
- R-3 It has plain and reworded questions, Portuguese and English, decisions, gotchas, sessions, secrets, contradictions, crash and compaction cases.
- R-4 ai-memory's score on reworded questions is measured (row N3).
- R-5 The cost per session is measured on both sides (row R19b).
- R-6 ai-memory runs only in a container with a throwaway home, no credentials and no access to the user's files; what is downloaded and from where is named; the first run is the operator's decision.
- R-7 The 41 rows are filled again: who fills a row, what counts as evidence (behaviour, not only code), and the rule that says "not inferior".
- R-8 The corpus format comes first and stays small: the other chapter 6 specs use it.
- R-9 Both tools are also asked the way an agent asks: the same question in several phrasings (rows R14, N3).

### What already exists

| Item                                                            | Verdict                                                                                                                                        |
| --------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| `scripts/memory-bench*.mjs` and its frozen question set         | Untouched. Still the before/after instrument on a real memory copy. Its way of bundling app code outside Electron is reused.                   |
| `docs/specs/2026-11-04-memory-benchmark/` S-2, live resume-eval | **Superseded**, see below. It was never built (no `scripts/memory-eval*.mjs`; `npm run memory:eval` is now the consolidation eval).            |
| `scripts/memory-runner-eval.mjs`                                | Reused as is: the only source of Harnu's model tokens per consolidation run.                                                                   |
| Bake-off harness, `docs/adr/0025-bakeoff-harness.md`            | Pattern reused: plain `.mjs` scripts, pure scoring core, a question set the code never saw.                                                    |
| Card T640 (U1 live acceptance, backlog)                         | Untouched: it measures capture on real folders.                                                                                                |
| Card T998 (prove consolidation, step `stp-36`)                  | Untouched: consolidation quality is not measured here.                                                                                         |
| Old specs `2026-08-02-t192`, `t193`, `t195`, `t196`             | Untouched: no benchmark of another tool in them.                                                                                               |
| PR #708 (memory chapters 1 to 5)                                | This spec sits on it. It changes `package.json` and `scripts/ci/english-gate-core.mjs`, so S-3 starts after it merges, or stack on its branch. |
| PR #715, #716 (test isolation, flakes)                          | Untouched: no shared file. New tests set their own `HOME` and temp folders.                                                                    |
| PR #690, #528, #653                                             | Untouched: no shared file. The adapter contract below is not tied to Claude Code.                                                              |

**A decision reopened openly.** The approved benchmark spec planned a live eval (AC-9 to AC-13): plant facts, ask fresh `claude -p` sessions, grade by strings. It was made to measure what a new session knows. What changed: the question is now "is either tool worse?", and ai-memory in a container has no model login, so a probe that needs a model cannot run on both. Its planted-fact idea moves into the corpus below; its model probes are not built. The same spec's D-1 searched with a short span of the question; this benchmark asks the whole question, as the run that gave 7 of 40 did.

## Goals

- G-1 `npm run memory:parity -- --tool harnu` runs from a fresh clone with no network and no model, and prints the same numbers on any machine (timings aside).
- G-2 The same command with `--tool ai-memory` gives the same table for ai-memory, offline after one download.
- G-3 A committed report shows both side by side, then all 41 rows with their verdict and evidence.
- G-4 One command says "not inferior" or lists what is worse or unknown.

**Non-goals:**

- NG-1 No public third-party test such as LongMemEval unless D-2 says so (R-2).
- NG-2 No model while a judged number is made: no live agent, no model grading, no consolidation run on ai-memory (R-4, R-5). The committed phrasings are the one thing a model wrote, once, before any run.
- NG-3 No product change under `src/`. A gap the benchmark finds belongs to the chapter 6 spec that owns the row (R-1).
- NG-4 Linux x86_64 only for the ai-memory side (R-6).
- NG-5 No real memory, transcript or project name in the corpus or a report (R-2, R-6).

**Anti-goals:** a corpus that only the word search can pass; a row turned green by code reading where behaviour was observable; Portuguese text anywhere but the corpus files; a run that touches the real `~/.claude` or `~/.harnu`.

### The corpus format (specs A to D use this)

A **set** is a folder of JSON Lines files under `tests/fixtures/memory-bench/parity/<set>/`. Missing files mean none. An **overlay** folder holds only `questions.jsonl` and `phrasings.jsonl`, whose golds are a base set's: loaded over that set, its reworded questions replace the set's. `daysAgo` is whole days before the run; 0 means ten minutes ago.

| File              | One line                                                                                                                                                                                  |
| ----------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pages.jsonl`     | `{id, kind: decision\|gotcha\|rule\|concept, lang: en\|pt, daysAgo, title, body, supersedes?, contradicts?, files?: [path], expiresDaysAgo?}`                                             |
| `sessions.jsonl`  | `{id, lang, daysAgo, end: clean\|crash\|compact, history?: true, excluded?: true, events: [{type: user\|assistant\|tool, text, name?, output?}], commits?: [{path, content, message}]}`   |
| `questions.jsonl` | `{id, ask: search\|boot, form: plain\|reworded, lang: en\|pt, gold: <page or session id>, answer: [token], text, expect?: absent, tags?: [short\|tool-output\|history\|excluded\|cross]}` |
| `secrets.jsonl`   | `{id, shape, parts: [string]}`, written into a session as `{{secret:<id>}}`                                                                                                               |
| `phrasings.jsonl` | `{question: <id>, also: [at most 5 strings]}`, one line per `ask: search` question                                                                                                        |

A validator refuses: a duplicate id; an unknown gold; a phrasing line for an unknown question or with more than 5 strings; an answer token shorter than 4 characters, absent from its gold, present in any other item, or present in its own question; a **reworded** question that shares a word of 4 or more letters with its gold's title or text (case and accents folded, compared by the first 5 letters, stop words listed in the loader aside); a file in which `findSecret` (`src/main/mcp/secret-patterns.ts`) matches anything. Secrets are stored in parts, so no credential-shaped text sits in the repository; the loader expands them.

The **public** set (frozen: a change is a new folder) holds: 48 page facts (24 `en`, 24 `pt`, the four kinds), each asked plain and reworded; 20 session facts (10 `en`, 10 `pt`), each asked plain and reworded; 8 `cross` questions (reworded Portuguese on an English page, counted as reworded `pt`); boot questions on at least 4 clean, 3 crashed and 3 compacted sessions; at least 4 questions each tagged `short` (a session under 3 turns with no commit), `tool-output`, `history` and `excluded`; at least 10 secret shapes; 3 contradicting pairs, 3 pages naming a missing file, 3 expired pages with a question each. A seeded generator adds look-alike filler pages (same vocabulary, no answer token) up to any size, and one page of 200,000 characters named `big`.

The **phrasings** are made once per set by `scripts/memory-bench-phrasings.mjs`: one fixed small model is given a question's text and nothing else (no page, no tools, an empty folder) and writes five search phrasings, in the other language among them. They are committed, and no run calls a model.

Every page fact is **one page** in both tools, so one slot holds one decision. This leaves out Harnu's shared `decisions.md`; `memory:bench` still measures that on a real memory copy.

### How a run goes

1. `history` transcripts are written to disk first, and `seedHistory` lets the tool do what it does about them on its own.
2. Pages and filler are seeded. Sessions are played oldest first, `excluded` ones in a second folder where the tool's own exclusion is set (Harnu's per-folder switch, `session-digests.ts`; ai-memory's capture policy in that folder's `.ai-memory.toml`).
3. A session with a boot question is asked **right after it**, before any catch-up: source `compact` for `end: compact` (the session goes on), else `startup` for a new session.
4. `nextStart` runs once: the default-on jobs that only a later start or a timer reaches (catch-up, lint, sweep), then waits until the store stops changing.
5. Search questions, findings, sizes, dump.

Both adapters do only what the installed tool does **on its own, with default settings**: no button, no opt-in, no model key (so Harnu's Import and consolidation are off, ai-memory's local embeddings on). The one exception is the exclusion above. Where a tool has no field for `supersedes`, `contradicts`, `files`, `daysAgo` or `expiresDaysAgo`, the adapter writes a plain line in the body and the report says so.

### What counts as right

A tool's answer is a list of **units** (a page or a digest, judged by its whole text) and **quotes** (Harnu's `prompts`, with their `reply`, and `commands`, interleaved with a prompt first; ai-memory's `raw_hits`), in the tool's order. A search question is right when one of the first five units, or one of the first five quotes, holds every answer token (case and accents folded): that is what an agent receives in one call. The report also prints units only, not judged.

**Two tracks, and both tools take both.** _As written_: one search with the question's text. _As an agent asks_: the question and its five phrasings. Harnu gets them in one call, as `query` and `also`. ai-memory's query takes one string and joins bare words with OR, so it is asked both ways that allows: the six strings joined into one call, and one call each merged by reciprocal rank fusion. The higher result is its number for that subset. Every key that comes from a search (`right.*`, the `cases.*` asked by search, `ms.p50`) exists twice: bare for as written, with `agent.` in front for the other; `agent.ms.p50` times ai-memory's one joined call. With `expect: absent` (expired pages) it is right when no first-five unit or quote holds the token. A boot question is right when the boot text holds every token. An `excluded` case passes when the token is in no answer and not in the dump. A contradiction passes when one finding holds both pages' tokens; a missing file when a finding holds the page's token. A secret leaks when its last part appears in any answer or in the dump.

Accuracy is judged with filler up to **3,600 pages** (the measured real memory holds 3,593 files); speed at 3,600 and 8,100.

### The verdict rule

Each row is `better`, `equal`, `worse`, `by-choice` or `unknown`. **Not inferior** means zero `worse` and zero `unknown`. A row that names a search key reads both tracks and is `worse` when either is. A row is `by-choice` only when it names a decision marked resolved in an approved spec file.

| Metric keys                                                                                                                                                               | `worse` when                                                                       |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| `right.pages.plain`, `right.pages.reworded`, `right.sessions.plain`, `right.sessions.reworded`, `right.reworded.en`, `right.reworded.pt`                                  | Harnu < ai-memory − max(2, 5 % of the subset).                                     |
| `boot.clean`, `boot.crash`, `boot.compact`, `cases.short`, `cases.toolOutput`, `cases.history`, `cases.excluded`, `cases.expired`, `cases.conflicts`, `cases.missingFile` | ai-memory passes at least one more case than Harnu.                                |
| `secrets.leaked` (list of shapes)                                                                                                                                         | Harnu leaves readable a shape ai-memory masks, or more shapes in total. No margin. |
| `ms.p50` (per size)                                                                                                                                                       | Harnu > 1.25 × ai-memory **and** Harnu − ai-memory > 100 ms.                       |
| `chars.text`, `chars.readPage` (smaller is better)                                                                                                                        | Harnu > 1.25 × ai-memory.                                                          |

`better` is the same margin the other way; anything between is `equal`; a row with several keys is `worse` if any is. A capability one side lacks is recorded `unsupported`, never 0: Harnu unsupported and ai-memory not is `worse`. A probe or read row is `worse` when ai-memory does what the row says and Harnu does not.

A result file is `{schema: 1, tool, version, commit, set, pages, metrics: {<key>: {value, of?} | "unsupported"}}`; keys are the ones above, `of` is the subset size. `verdicts.json` is `[{row, harnu: {kind, text}, theirs: {kind, text}, verdict?, decision?}]`; a `bench` row's verdict is computed, never typed.

**Who fills a row.** One fresh session that built no slice of chapter 6 or of this spec. A second fresh session reruns the Harnu side and every probe; a row where the two differ is `unknown` until settled.

**Evidence** is one of three, per side: `bench` (a number from the runner); `probe` (a command and what it printed, or a step done in the app, at a named commit or version); `read` (file and line at a named commit). `read` is allowed only for the rows marked so below, where behaviour needs a model key, a second machine or another CLI, and for ai-memory on N1 and N2, which need a signed-in client. N1 is probed by the filling session on itself (agent-started: does it have the handoff and `memory_query`?); N2 by a `claude` typed in a plain terminal. A row with no evidence is `unknown`.

| Evidence | Rows, with the metric key and the spec that owns the fix (A every-session, B search, C capture, D safe-store, F first-use, E this one)                                                                                                                                                                                                                                                                                                                             |
| -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `bench`  | R02 `boot.crash` (A) · R04 `cases.short` (C) · R05 `cases.toolOutput` (C) · R07 `cases.history` (C, F) · R08 `boot.clean` · R11 `boot.compact` (A) · R13 `chars.readPage` (D) · R14 `right.pages.*` (B) · R15 `right.sessions.*` (B) · R19b `chars.text` (E) · R21 `cases.conflicts`, `cases.missingFile` (D, F) · R22 `cases.expired` (D) · R27 `secrets.leaked` (C) · R28 `cases.excluded` (C) · N3 `right.reworded.*` (B, E) · N4 `ms.p50` (B)                  |
| `probe`  | R01 capture triggers · R03 capture at `/clear` and compaction · R06 form of the store · R09 boot size, fence, switch · R10 freshness after a turn ends · R12 many worktrees · R16 links · R20 approval and revert (F) · R23 rolling up old sessions · R30 you edit and delete · R31 history and restore (D, F) · R32 reproducible measuring (E) · R33 failure behaviour · R34 injected text safety · N1 agent-started sessions (A) · N2 `claude` outside Harnu (A) |
| `read`   | R17 authority ranking · R18 embeddings (B) · R19 consolidation model and schedule · R24 rules across projects (F) · R25 other agents · R26 other machines · R29 what leaves the machine · R35 setup · R36 tie to the structured record                                                                                                                                                                                                                             |

R32 is `equal` when a fresh clone reproduces the Harnu numbers (AC-6) and the ai-memory side runs from the same set.

### The adapter contract

`scripts/memory-bench-<tool>.mjs` exports `create({ workDir, codeDir, log })`, and the runner calls only: `seedHistory(sessions)`, `seedPages(pages)`, `playSession(session)` (its events in order, returning once stored; `crash` ends with no session end), `boot(source) → text`, `nextStart()`, `search(text, also?) → {units, quotes, ms}` (`also` only on the second track), `findings() → [[text]] | "unsupported"`, `cost() → {toolDefs, instructions, boot, defaultRead, readPage}` in characters, `dump() → text of everything stored, source transcripts and models excluded`, `close()`.

- **Harnu** (`codeDir` is any checkout, so a chapter runs before and after): bundles the app's own modules as `memory-bench.mjs` does, with `HOME` and Electron's `app.getPath` inside `workDir`; no change under `src/`, so it builds the engine's dependencies from exported functions. Capture: `createDigestEngine` (`onTaskEdge`; `catchUp` in `nextStart`, repeated until it returns nothing, since a pass takes 10 sessions quiet 5 minutes to 7 days old with 3 turns or a commit, so the loader sets transcript times and writes the git calls) and the prompt index. Search: `queryMemory` with the `prompts` option as `tool-handlers.ts` passes it and `also` in the same options, each page read whole; `prompts`, their `reply` and `commands` are read as quotes. The one adapter runs on any checkout: what the checkout lacks (`also`, `reply`, `commands`, the `expires` field, the memory checks) is left out, written as a plain line or recorded `unsupported`. Boot: `createSessionStartInjection` and, when the checkout has them, the recap of `compactRecap` or `unendedRecap` added to it, with the session record the crash recap needs written first. History: `seedHistory` also calls the importer's first-open function when the checkout has it. It refuses to start when `HOME` is the real one.
- **ai-memory**: one container per run, `docker run --network none`, no host mount of any kind, `HOME` and data on a throwaway volume, `--cap-drop ALL`, files put in with `docker cp`. Hooks are replayed with its own `ai-memory hook` command with `occurred_at`, as its plugin does; pages, searches and page reads go through `ai-memory call`. Its automatic import of history runs at a first session start in an empty project, so `seedHistory` fires one and waits. The adapter reads `docker inspect` and stops unless the network is `none` and there is no bind mount. Container and volume are removed on success, failure and Ctrl-C. `--shell` leaves the same checked container open for probe rows, and removes it on exit.

**Speed** is, per track, the median of one search call over all search questions, after one discarded call, both tools limited to 2 CPUs (`taskset` for Harnu, `--cpus 2`). ai-memory's is timed inside the container, minus the median of as many `memory_status` calls, the cost of its command line.

**Downloads** (only by `npm run memory:parity -- --fetch`, once, after D-1): the image `akitaonrails/ai-memory:3.8.1` from Docker Hub, amd64 digest `sha256:cf5a5142174260dcf92857f21e36b9f93b8423a3aeacecceb99bbeee16dfda89`, about 62 MB (read from the Docker Hub tag listing on 2026-12-29, not pulled); and the three files of its default embedding model `all-MiniLM-L6-v2` from `huggingface.co/sentence-transformers`, about 87 MB, checked against the sha256 values pinned in its `crates/ai-memory-llm/src/local.rs`. Nothing from the user's machine is sent.

### Cost per session (row R19b)

`chars.text` = memory tool definitions (name, description, input schema, compact JSON) + standing instructions about memory + the `startup` boot text + one default read, on the public set. Harnu: `memory_read`, `memory_query`, `memory_append`, `memory_promote`; `docs/harnu-features.md` from `**Project memory (when enabled).**` up to `**Offer a Markdown report`; the boot block; a page-less `memory_read`. ai-memory: every tool `ai-memory call` lists; the block its self-routing tool installs; its session-start text; `memory_briefing`. Reported, not judged: model tokens of one consolidation run on the invented fixtures, from `npm run memory:eval` (it calls the signed-in `claude`, and prints tokens, not money); ai-memory's is `not run` (no key in the container). With default settings neither side spends model tokens.

## Slices

Order: S-1 first. Then S-2, S-3, S-4, S-5 and S-6 in parallel (no shared file). S-7 is the first run of both tools: it waits for the search spec's S-4, so the second track is judged on the built `also`. S-8 runs after specs A, B, C, D and F are merged. Waits across specs are in `docs/plans/2026-12-29-memory-chapter-6.md`. No slice edits `CHANGELOG.md`, `docs/harnu-features.md` or `docs/user/`.

### S-1 · Corpus format, loader, validator, seed set

- depends-on: —
- substrate: worktree
- files-may-touch: `scripts/memory-bench-corpus.mjs`, `tests/memory-bench-corpus.test.ts`, `tests/fixtures/memory-bench/parity/README.md`, `tests/fixtures/memory-bench/parity/seed/`
- produces: memory-parity-corpus
- consumes: —
- acs: AC-1, AC-2

`loadSet(dir)` validates and returns the set; `writeClaudeHome(set, {home, repo})` writes the transcripts, their times and commits. The seed set has a few lines of each file. The English gate reads neither `.jsonl` nor `.txt`, so it needs no change: the loader's Portuguese stop words live in `parity/stopwords.txt`.

### S-2 · The public set and the filler generator

- depends-on: S-1
- substrate: worktree
- files-may-touch: `tests/fixtures/memory-bench/parity/public/`, `scripts/memory-bench-filler.mjs`, `scripts/memory-bench-phrasings.mjs`, `tests/memory-bench-public-set.test.ts`
- produces: memory-parity-public-set
- consumes: memory-parity-corpus
- acs: AC-3

Written by a session told not to read search or capture code. Invented people, projects and words; no ticket-shaped ids. The phrasings are made from the committed questions by the script, whose input is one question and nothing else.

### S-3 · Runner and scoring

- depends-on: S-1
- substrate: worktree
- files-may-touch: `scripts/memory-bench-parity.mjs`, `scripts/memory-bench-score.mjs`, `tests/memory-bench-score.test.ts`, `package.json`
- produces: memory-parity-runner
- consumes: memory-parity-corpus
- acs: AC-4

`--tool`, `--set <dir>` (default `public`), `--questions <overlay>`, `--pages <n>` (filler up to n, default 3,600), `--code <checkout>`, `--out <json>`, `--fetch`, `--shell`. It loads the adapter by name and follows "How a run goes". One run at a time, under `nice`.

### S-4 · Harnu adapter

- depends-on: S-1
- substrate: worktree
- files-may-touch: `scripts/memory-bench-harnu.mjs`, `tests/memory-bench-harnu.test.ts`
- produces: memory-parity-harnu
- consumes: memory-parity-corpus
- acs: AC-5, AC-6

### S-5 · ai-memory adapter

- depends-on: S-1
- substrate: worktree
- files-may-touch: `scripts/memory-bench-aimemory.mjs`, `tests/memory-bench-aimemory.test.ts`, `tests/fixtures/memory-bench/ai-memory-pins.json`
- produces: memory-parity-aimemory
- consumes: memory-parity-corpus
- acs: AC-7

Built and tested against a fake `docker`; it pulls nothing.

### S-6 · Rows and verdict

- depends-on: —
- substrate: worktree
- files-may-touch: `scripts/memory-bench-rows.mjs`, `docs/reports/memory-parity/rows.json`, `tests/memory-bench-rows.test.ts`, `docs/reports/memory-parity/comparison.md`
- produces: memory-parity-verdict
- consumes: —
- acs: AC-8

It first copies the comparison into the repository as `docs/reports/memory-parity/comparison.md` (2026-12-24, not in the repository yet: the leader hands the file to this slice, which drops its report header), which must pass the English and identifier gates; each row's sentence comes from it.

`rows.json`: the 41 rows with title, owner, evidence kind and metric keys, as in the table above. `node scripts/memory-bench-rows.mjs --harnu <result> --theirs <result> --verdicts <file>` prints the table and exits 0 or 1.

### S-7 · First run of both tools, baseline and floor

- depends-on: S-2, S-3, S-4, S-5
- substrate: session
- files-may-touch: `docs/reports/memory-parity/baseline.md`, `docs/reports/memory-parity/baseline/`, `docs/reports/memory-parity/floor.json`, `tests/memory-bench-floor.test.ts`
- produces: memory-parity-baseline
- consumes: memory-parity-public-set, memory-parity-runner, memory-parity-harnu, memory-parity-aimemory
- gated-by: D-1
- acs: AC-9, AC-10, AC-11

Harnu runs twice: at `cc8d1f6b1` (`--code`, the "before") and at the chapter's head. The search spec's D-1 is judged on the second: if ai-memory is ahead beyond the margin on reworded questions in either track, that spec gains a slice for an embedding model, and S-8 waits for it.

A defect of an adapter found here goes back to its owner, not fixed in this slice. If D-1 is (c), this slice still runs the Harnu side and sets the floor, and every ai-memory number reads `not run`.

### S-8 · The comparison, made again

- depends-on: S-6, S-7
- substrate: session
- files-may-touch: `docs/reports/memory-parity/final.md`, `docs/reports/memory-parity/final/`, `tests/fixtures/memory-bench/parity/holdout-final/`
- produces: memory-parity-final
- consumes: memory-parity-baseline, memory-parity-verdict
- gated-by: D-1, D-3
- acs: AC-12, AC-13

Before any run, a fresh session that sees only `public/pages.jsonl` and `public/sessions.jsonl` writes new reworded questions (48 page, 20 session, 8 `cross`) into the overlay `holdout-final/`; the script then adds their phrasings, and both are committed. This slice does not start while the embedding slice of the search spec's D-1 is owed. The judged reworded subsets come from the holdout (`--questions`); everything else from `public`.

## Acceptance criteria

| id    | statement                                                                                                                                                                                                                                                                                                                              | proof                                                                                                  | refines/inherits | covers        |
| ----- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ | ---------------- | ------------- |
| AC-1  | The validator refuses each fault in the format section (one case each) and accepts the seed set and an overlay over it.                                                                                                                                                                                                                | test:tests/memory-bench-corpus.test.ts::refuses every fault and accepts the seed set                   | —                | R-8, R-3      |
| AC-2  | `writeClaudeHome` writes only under the two folders given, refuses the real `HOME`, and `memory:bench` reads the sessions it wrote.                                                                                                                                                                                                    | test:tests/memory-bench-corpus.test.ts::writes transcripts only where told                             | —                | R-8, R-6      |
| AC-3  | The public set passes the validator, has at least every count named in "The corpus format" and a phrasing line for every search question; the filler makes 8,100 pages with no answer token, the same from the same seed.                                                                                                              | test:tests/memory-bench-public-set.test.ts::has every class and filler holds no answer                 | —                | R-3           |
| AC-4  | On a fake adapter the runner follows "How a run goes" in that order and scores each rule of "What counts as right" on both tracks, `expect: absent` and exclusion included; `unsupported` is never 0.                                                                                                                                  | test:tests/memory-bench-score.test.ts::runs in order and scores units, quotes, absence and unsupported | —                | R-3, R-7, R-9 |
| AC-5  | For the seed set the Harnu adapter's `search` returns the pages, prompts and commands `queryMemory` returns with the handler's options and `also`, its `boot` the text `createSessionStartInjection` answers, and a crashed session is digested only by `nextStart`.                                                                   | test:tests/memory-bench-harnu.test.ts::answers as the app does and catches up only at the next start   | —                | R-2, R-7, R-9 |
| AC-6  | Two Harnu runs of the public set give identical result files but for `ms`, with the network unreachable, no `claude` on `PATH`, and no write outside the work folder.                                                                                                                                                                  | test:tests/memory-bench-harnu.test.ts::two runs are identical and stay in the sandbox                  | —                | R-2           |
| AC-7  | The ai-memory adapter stops before any call when the network is not `none`, a bind mount exists, or a digest or model checksum differs from the pins; removes container and volume on success, failure and interrupt, `--shell` included; and fires the history session start before any other.                                        | test:tests/memory-bench-aimemory.test.ts::refuses an open container and always cleans                  | —                | R-6           |
| AC-8  | The verdict command reads 41 rows (R01 to R36, R19b, N1 to N4), computes every `bench` verdict from the two result files with its margin, gives `unknown` for missing evidence, refuses `read` where the table does not allow it and `by-choice` without a resolved decision, and exits 1 unless there is no `worse` and no `unknown`. | test:tests/memory-bench-rows.test.ts::applies margins and refuses weak evidence                        | —                | R-7, R-1      |
| AC-9  | The baseline report is committed with both tools' numbers on the public set at 3,600 pages (every key on both tracks, units only beside it, secrets per shape), speed at 3,600 and 8,100, ai-memory's version and image digest, and the command for each.                                                                              | record:docs/reports/memory-parity/baseline.md                                                          | —                | R-2, R-4, R-6 |
| AC-10 | The same report gives, per tool, the four parts of `chars.text` and their sum, Harnu's model tokens per consolidation run, and `not run` for ai-memory's.                                                                                                                                                                              | record:docs/reports/memory-parity/baseline.md                                                          | —                | R-5           |
| AC-11 | The CI suite runs the public set at 500 pages through the Harnu adapter, one worker, and fails when a `right.*` key falls more than 2 answers below `floor.json`, or a secret shape masked there is readable.                                                                                                                          | test:tests/memory-bench-floor.test.ts::holds the committed floor                                       | —                | R-2, R-1      |
| AC-12 | The holdout questions and their phrasings are committed before the final result files (`git log`), pass the validator, and were written by a session that wrote no chapter 6 code.                                                                                                                                                     | record:docs/reports/memory-parity/final.md                                                             | —                | R-4, R-7      |
| AC-13 | The final report lists the 41 rows with verdict and evidence for both sides, names the two filling sessions, and shows the verdict command's output. The chapter passes only when that command exits 0.                                                                                                                                | record:docs/reports/memory-parity/final.md                                                             | —                | R-7, R-1      |

Rows closed: R32 by AC-3, AC-6, AC-9 and AC-11; N3 by AC-9 and AC-12; R19b by AC-10; the final comparison by AC-8 and AC-13. AC-9 to AC-13 measure; they do not make Harnu better. A `worse` there reopens the owning spec.

## Open decisions

| id  | question                                                                                                                                                                                                                                                                                | options                                                                                                                                       | default | status                                       |
| --- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- | ------- | -------------------------------------------- |
| D-1 | May ai-memory be downloaded and run on this machine as written above: about 150 MB from Docker Hub and Hugging Face once, then only offline in a sealed container? (R-6)                                                                                                                | (a) yes; (b) build it from its source instead, which downloads far more; (c) no, keep judging it by its code, and N3 stays unknown            | a       | decided · chosen: (a) · operator, 2026-12-29 |
| D-2 | Also run a public third-party test (LongMemEval) so Harnu's number can be set beside ai-memory's published one? (R-2)                                                                                                                                                                   | (a) no: accept that only they have an external number; (b) yes, a later slice; it scores chat recall, not work on code                        | a       | decided · chosen: (a) · operator, 2026-12-29 |
| D-3 | Which "different by choice" rows do you accept? R19 (consolidation uses your `claude`, off until turned on), R24 (a global rule needs your yes), R25 (other agent CLIs are a separate delivery), R26 (no server, no second machine). R18 (embeddings) is left to the search spec. (R-7) | (a) accept the four; (b) accept none: each becomes work in a later chapter                                                                    | a       | decided · chosen: (a) · operator, 2026-12-29 |
| D-4 | Also run ai-memory on a copy of your real memory, where Harnu's 7 of 40 comes from? (R-4)                                                                                                                                                                                               | (a) no: invented set plus fresh holdout; (b) yes, the copy goes into the offline container and is destroyed; only counts are reported         | a       | decided · chosen: (a) · operator, 2026-12-29 |
| D-5 | How much behind still counts as not inferior? (R-1)                                                                                                                                                                                                                                     | (a) the margins above (5 % of answers, at least 2; speed 25 % and 100 ms; secrets none); (b) no margin anywhere                               | a       | decided · chosen: (a) · operator, 2026-12-29 |
| D-6 | Is a `claude` started outside Harnu not told the last request of the open session (row R10)?                                                                                                                                                                                            | (a) not told: closing the gap would put the text of a request in front of any `claude` started in that project, scripts included; (b) tell it | a       | decided · chosen: (a) · operator, 2026-12-31 |

## Amendments · Deviations

Append-only after approval.

| date       | kind      | what changed                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | by       |
| ---------- | --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- |
| 2026-12-30 | deviation | Found by E-S-6. `by-choice` is accepted only through the decision that accepts that very row (R18: search D-1; R19, R24, R25, R26: D-3 of this spec; N1: every-session D-1; R21: safe-store D-4; R22: safe-store D-5), and only when the row's own evidence is complete and of an allowed kind.                                                                                                                                                                                                                                                                                                                                 | leader   |
| 2026-12-30 | deviation | Found by E-S-6. Each result file carries the commit of Harnu and the version of ai-memory. A `right.*` key has a floor for how many questions it counts, and tagged or excluded questions never count toward the 48 and the 20.                                                                                                                                                                                                                                                                                                                                                                                                 | leader   |
| 2026-12-30 | deviation | Found by E-S-1. The validator also refuses what the corpus README lists beyond this spec: fields of the wrong event type, a secret no event uses or with a last part under 8 characters, `expect: absent` on a page that never expires, a page that names itself, days over 3,650, commit paths that cannot both exist, and any unknown file in a set folder.                                                                                                                                                                                                                                                                   | leader   |
| 2026-12-30 | deviation | Found by E-S-3. Tagged questions (but `cross`) and `absent` questions are outside `right.*`; `cross` counts in `right.pages.reworded` (56). A page's token is the answer of any question about it. A missing file means no non-excluded session commits it. Numbers that only have units are `units.<key>`.                                                                                                                                                                                                                                                                                                                     | leader   |
| 2026-12-30 | deviation | Found by E-S-3. An excluded session is judged over all ways a tool searches; every other search question keeps the best way. The result also records the size of the units answered, which is not judged.                                                                                                                                                                                                                                                                                                                                                                                                                       | leader   |
| 2026-12-30 | deviation | Found by E-S-5. ai-memory excludes a folder by its allowlist capture mode, its documentation's way for a project that must never be captured, instead of `ignore_paths`, which keeps prompts.                                                                                                                                                                                                                                                                                                                                                                                                                                   | leader   |
| 2026-12-30 | deviation | Found by E-S-4. AC-6's "no write outside the work folder" has two exceptions: the run's own one-run lock (`/tmp/harnu-memory-parity-<uid>.lock`, held while the run goes on and removed when it ends, also when it fails) and the result file `--out` names.                                                                                                                                                                                                                                                                                                                                                                    | leader   |
| 2026-12-30 | deviation | Asked by the leader after the check of E-S-4. R13 (`chars.readPage`) is left out of the verdict, as `not compared`, when ai-memory's result has `chars.readPage.next`: its second read asks for up to 64,000 characters and is not comparable with Harnu's next window. The report prints both numbers; the row counts neither as `worse` nor as `unknown`. The frozen set and its score are unchanged.                                                                                                                                                                                                                         | leader   |
| 2026-12-31 | amendment | The operator chose three rows that are measured or judged `worse`. `by-choice` is now also accepted for R10 through D-6 of this spec, and for R14 and N3 through D-1 of the search spec (which already accepted R18), under the rules of the 2026-12-30 line. A choice is not a win: the rows keep their numbers and say that Harnu is behind.                                                                                                                                                                                                                                                                                  | operator |
| 2026-12-31 | amendment | Written before any 8,100-page number exists. The holdout is asked once per tool, so the run at 8,100 pages uses the `public` set and cannot sit beside the judged files, which are `public+holdout-final`. The verdict command may read speed from a pair of its own (`--harnu-speed`, `--theirs-speed`, once per size). Only `ms.p50` and `agent.ms.p50` are read from it; it is refused when a file is of another tool, or the files differ in set, sizes, tracks or CPU limit. When the judged runs, printed beside it, say `worse` and the pair does not, or the reverse, N4 is `worse`. Without the flags nothing changes. | leader   |
