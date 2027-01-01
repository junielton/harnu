# Memory parity baseline

Harnu and ai-memory on the same invented public set
(`tests/fixtures/memory-bench/parity/public/`), measured on 2026-12-30 and 2026-12-31 on one computer.
Harnu is the chapter's head `18415fb93` with this slice's bench on top. **Harnu was not measured at 8,100
pages**, and no further run of that size is made on this computer.

## Summary

- **Harnu is worse** on three judged rows at 3,600 pages: full-text search as written (R14), reworded
  questions asked with one search (N3) and expired pages (R22).
- **The speed row (N4) is open:** at 3,600 pages Harnu is not worse; at 8,100 it was not measured.
- It is better on past sessions, the start text after a crash, a compaction and a clean end, short
  sessions, history from before the install, secrets and text cost.
- ai-memory finds a page asked in its own words (47/48) and rarely as written in other words (5/56), and
  answers none of the 40 past-session questions.

## Harnu against ai-memory

At 3,600 pages. A `right.*` key is `worse` when Harnu is under ai-memory's number by more than
max(2, 5 % of the subset); a `cases.*` or `boot.*` key when it is under at all. ai-memory's numbers are
its first judged run (`ai-memory-p3600-run1.json`); Harnu's are `harnu-p3600-head.json`.

| Key                             |  of | Harnu | ai-memory | Verdict   | Harnu, units only | ai-memory, units only |
| ------------------------------- | --: | ----: | --------: | --------- | ----------------: | --------------------: |
| `right.pages.plain`             |  48 |    48 |        47 | equal     |                48 |                    47 |
| `right.pages.reworded`          |  56 |     0 |         5 | **worse** |             **0** |                     5 |
| `right.sessions.plain`          |  20 |     9 |         0 | better    |                 7 |                     0 |
| `right.sessions.reworded`       |  20 |     0 |         0 | equal     |                 0 |                     0 |
| `right.reworded.en`             |  34 |     0 |         5 | **worse** |             **0** |                     5 |
| `right.reworded.pt`             |  42 |     0 |         0 | equal     |                 0 |                     0 |
| `cases.short`                   |   4 |     4 |         0 | better    |                 4 |                     0 |
| `cases.toolOutput`              |   4 |     0 |         0 | equal     |                 0 |                     0 |
| `cases.history`                 |   4 |     3 |         0 | better    |                 3 |                     0 |
| `cases.excluded`                |   4 |     4 |         4 | equal     |                 — |                     — |
| `cases.expired`                 |   3 |     0 |         3 | **worse** |             **0** |                     3 |
| `agent.right.pages.plain`       |  48 |    48 |        48 | equal     |                48 |                    48 |
| `agent.right.pages.reworded`    |  56 |    32 |        34 | equal     |                32 |                    34 |
| `agent.right.sessions.plain`    |  20 |    10 |         0 | better    |                 7 |                     0 |
| `agent.right.sessions.reworded` |  20 |     3 |         0 | better    |                 3 |                     0 |
| `agent.right.reworded.en`       |  34 |    15 |        16 | equal     |                15 |                    16 |
| `agent.right.reworded.pt`       |  42 |    20 |        18 | equal     |                20 |                    18 |
| `agent.cases.short`             |   4 |     4 |         0 | better    |                 4 |                     0 |
| `agent.cases.toolOutput`        |   4 |     0 |         0 | equal     |                 0 |                     0 |
| `agent.cases.history`           |   4 |     3 |         1 | better    |                 3 |                     1 |
| `agent.cases.excluded`          |   4 |     4 |         4 | equal     |                 — |                     — |
| `agent.cases.expired`           |   3 |     0 |         3 | **worse** |             **0** |                     3 |
| `boot.clean`                    |   4 |     4 |         0 | better    |                 — |                     — |
| `boot.crash`                    |   3 |     3 |         0 | better    |                 — |                     — |
| `boot.compact`                  |   3 |     3 |         0 | better    |                 — |                     — |
| `cases.conflicts`               |   3 |     3 |         3 | equal     |                 — |                     — |
| `cases.missingFile`             |   3 |     3 |         3 | equal     |                 — |                     — |

`units only` is the same count with the quotes of an answer left out: an answer counts when a whole page
or digest among the first five results holds it. It is not judged. A Harnu number in bold there is under
ai-memory's by more than the margin of its key.

The rows as they stand (`scripts/memory-bench-rows.mjs`, bench rows only: the probe and reading rows have
no evidence typed yet):

- **R14, worse:** `right.pages.reworded` as written is 0 of 56 against 5.
- **N3, worse, one search alone:** `right.reworded.en` as written is 0 of 34 against 5. As an agent asks
  it is not worse in the judged run.
- **N4, open, speed at size:** at 3,600 pages Harnu is not worse (49 ms against 39 for one search, 86
  against 341 as an agent asks); Harnu has no number at 8,100, so the row is `unknown`. See "Speed".
- **R22, worse:** expired pages are answered (`cases.expired` 0 of 3 against 3, both tracks). By the
  operator's resolved decision D-5 of the safe-store spec, Harnu never hides or deletes a page by age;
  the row can be accepted by that choice once its evidence is typed.

**One number sits on the line.** `agent.right.pages.reworded` is 32 for Harnu. ai-memory had 34 in both
judged runs (`equal`) and 35 in the later run made for speed, where the same rule says `worse`.
`agent.right.reworded.en` moved from 16 to 17 and `agent.cases.history` from 1 to 0 in that run too.

### D-1, reworded questions

As an agent asks, the judged run has no `right.*` key where Harnu is worse (but see the line above). As
written, `right.pages.reworded` and `right.reworded.en` are worse.

### Cost in text, secrets, history, model tokens

| `chars.text` part       | Harnu at 3,600 |
| ----------------------- | -------------: |
| memory tool definitions |         11,846 |
| standing instructions   |          5,486 |
| session-start text      |          2,185 |
| one default read        |          1,447 |
| **sum**                 |     **20,964** |

ai-memory's sum is 268,416 at 3,600 pages (its parts are below) and 458,249 at 8,100. One page read: Harnu 12,460 (286 in its default window,
12,174 in the next), ai-memory 12,579.

- **Secrets:** Harnu leaves none of the 16 shapes readable; ai-memory leaves 2.
- **History:** Harnu's first-open pass takes it in by itself; ai-memory needed its backfill run by hand.
- **Model tokens, one consolidation run** on the planted fixture (`harnu-consolidation.txt`): 5 calls,
  `claude-haiku-5-5`, input 10, cache write 6,119, cache read 2,988, output 1,286. ai-memory's: not run.

### Harnu before the chapter

The old app was not measured: this bench's check for a session left out reads the index file name the
chapter gave it, which the app at `cc8d1f6b1` does not write, so the run stops.

### The committed floor

`floor.json` is Harnu at 500 pages. `tests/memory-bench-floor.test.ts` holds `right.*` within 2, and
`cases.*`, `boot.*` (the same in five runs) and the readable secrets exactly.

## What ran (ai-memory)

| What            | Value                                                                                                                                                                                         |
| --------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| ai-memory       | 3.8.1 (source commit `6e63c512`)                                                                                                                                                              |
| image           | `akitaonrails/ai-memory@sha256:cf5a5142174260dcf92857f21e36b9f93b8423a3aeacecceb99bbeee16dfda89`, linux/amd64, 233 MB unpacked                                                                |
| embedding model | ai-memory's local `all-MiniLM-L6-v2`: `model.safetensors` 86.7 MB (`53aa5117…`), `tokenizer.json` 455 KB (`be50c362…`), `config.json` 612 B (`953f9c0d…`); full sums in `ai-memory-pins.json` |
| Docker          | 29.10.2, local socket                                                                                                                                                                         |
| container       | no network, no folder of the computer mounted, 2 CPUs, 4 GiB, all capabilities dropped                                                                                                        |
| model calls     | none: no key and no login inside; its consolidation is `not run`                                                                                                                              |
| history         | by ai-memory's own backfill command, **run by hand** (see below)                                                                                                                              |

The image and the model were downloaded once, with `npm run memory:parity -- --fetch`; the digest and the
three sums matched the pins.

### Commands

The commits below are hashes as measured: the branch was rebased afterwards, so they are not in its
history (branch `card/ch6-e-s7-part1` holds those of the 500-page and first 3,600-page runs).

All from the repository root. `P` is
`npm run memory:parity -- --tool ai-memory --set public --history by-hand`, run under `nice -n 19`, and `R`
is `docs/reports/memory-parity/baseline`.

| Result file                              | Commit measured | Command                                                                                          |
| ---------------------------------------- | --------------- | ------------------------------------------------------------------------------------------------ |
| `ai-memory-p500.json`                    | `ab5764373`     | `P --pages 500 --out R/ai-memory-p500.json`                                                      |
| `ai-memory-p3600-run1.json`              | `1e8d0c2b7`     | `P --pages 3600 --out R/ai-memory-p3600-run1.json`                                               |
| `ai-memory-p3600-run2.json`              | `1e8d0c2b7`     | `W --pages 3600 --shell --out R/ai-memory-p3600-run2.json`                                       |
| `ai-memory-p3600-capture-assistant.json` | `1e8d0c2b7`     | `W --pages 3600 --shell --with capture-assistant --out R/ai-memory-p3600-capture-assistant.json` |

`W` is `taskset -c 0,1 nice -n 19 node R/cost-parts.mjs --tool ai-memory --set public --history by-hand`:
the runner's own `main()`, which also writes the four parts of `chars.text` beside the result
(`*-cost-parts.json`). `--with` came in `1e8d0c2b7`; without it the adapter sends what it sent at
`ab5764373`.

The runs for speed, and Harnu's:

| Result file                  | Commit measured | Command                                                                                      |
| ---------------------------- | --------------- | -------------------------------------------------------------------------------------------- |
| `ai-memory-p3600-speed.json` | `4436ab078`     | `P --pages 3600 --out R/ai-memory-p3600-speed.json`                                          |
| `ai-memory-p8100.json`       | `705fd084f`     | `P --pages 8100 --out R/ai-memory-p8100.json`                                                |
| `harnu-p3600-head.json`      | `82f9a710e`     | `node R/cost-parts.mjs --tool harnu --set public --pages 3600 --out R/harnu-p3600-head.json` |
| `harnu-consolidation.txt`    | `4ef9ca596`     | `npm run memory:eval -- --fixture tests/fixtures/memory-runner/planted --runs 1`             |

## ai-memory's numbers

`right.*` and `cases.*` count answers found in the first five results. "Units only" counts whole pages
without quotes: ai-memory returned no quote on any question, so it equals the plain column. The last column
is **not judged** and is not ai-memory's default.

### Track: as written

| key                       |  of | 500 pages | 3,600, run 1 | 3,600, run 2 | units only, 3,600 | capture on, 3,600 (not judged) |
| ------------------------- | --: | --------: | -----------: | -----------: | ----------------: | -----------------------------: |
| `right.pages.plain`       |  48 |        48 |           47 |           47 |                47 |                             47 |
| `right.pages.reworded`    |  56 |         2 |            5 |            5 |                 5 |                              5 |
| `right.sessions.plain`    |  20 |         0 |            0 |            0 |                 0 |                              0 |
| `right.sessions.reworded` |  20 |         0 |            0 |            0 |                 0 |                              0 |
| `right.reworded.en`       |  34 |         2 |            5 |            5 |                 5 |                              5 |
| `right.reworded.pt`       |  42 |         0 |            0 |            0 |                 0 |                              0 |
| `cases.short`             |   4 |         0 |            0 |            0 |                 0 |                              0 |
| `cases.toolOutput`        |   4 |         0 |            0 |            0 |                 0 |                              0 |
| `cases.history`           |   4 |         0 |            0 |            0 |                 0 |                              0 |
| `cases.excluded`          |   4 |         4 |            4 |            4 |                 — |                              4 |
| `cases.expired`           |   3 |         3 |            3 |            3 |                 3 |                              3 |
| `boot.clean`              |   4 |         0 |            0 |            0 |                 — |                              4 |
| `boot.crash`              |   3 |         0 |            0 |            0 |                 — |                              0 |
| `boot.compact`            |   3 |         0 |            0 |            0 |                 — |                              0 |
| `cases.conflicts`         |   3 |         3 |            3 |            3 |                 — |                              3 |
| `cases.missingFile`       |   3 |         3 |            3 |            3 |                 — |                              3 |
| `secrets.leaked`          |  16 |         2 |            2 |            2 |                 — |                              2 |
| `chars.text`              |     |   134,328 |      268,416 |      268,423 |                 — |                        268,547 |
| `chars.readPage`          |     |    12,579 |       12,579 |       12,579 |                 — |                         12,579 |

### Track: as an agent asks

| key                             |  of | 500 pages | 3,600, run 1 | 3,600, run 2 | units only, 3,600 | capture on, 3,600 (not judged) |
| ------------------------------- | --: | --------: | -----------: | -----------: | ----------------: | -----------------------------: |
| `agent.right.pages.plain`       |  48 |        48 |           48 |           48 |                48 |                             48 |
| `agent.right.pages.reworded`    |  56 |        37 |           34 |           34 |                34 |                             34 |
| `agent.right.sessions.plain`    |  20 |         0 |            0 |            0 |                 0 |                              0 |
| `agent.right.sessions.reworded` |  20 |         0 |            0 |            0 |                 0 |                              0 |
| `agent.right.reworded.en`       |  34 |        17 |           16 |           16 |                16 |                             16 |
| `agent.right.reworded.pt`       |  42 |        20 |           18 |           18 |                18 |                             18 |
| `agent.cases.short`             |   4 |         0 |            0 |            0 |                 0 |                              0 |
| `agent.cases.toolOutput`        |   4 |         0 |            0 |            0 |                 0 |                              0 |
| `agent.cases.history`           |   4 |         0 |            1 |            1 |                 1 |                              0 |
| `agent.cases.excluded`          |   4 |         4 |            4 |            4 |                 — |                              4 |
| `agent.cases.expired`           |   3 |         3 |            3 |            3 |                 3 |                              3 |

## How these are read against Harnu's

Harnu's number is compared on **the same 3,600 pages** and with the spec's margin, **max(2, 5 % of the
subset)**, on each track: a `right.*` key is `worse` when Harnu is under ai-memory's number by more than
that. For the reworded keys, which decide whether Harnu's search needs more work:

| Key                    |  of | ai-memory, as written | Harnu is `worse` at | ai-memory, as an agent asks | Harnu is `worse` at |
| ---------------------- | --: | --------------------: | ------------------: | --------------------------: | ------------------: |
| `right.pages.reworded` |  56 |                     5 |          2 or fewer |                      **34** |         31 or fewer |
| `right.reworded.en`    |  34 |                     5 |          2 or fewer |                          16 |         13 or fewer |
| `right.reworded.pt`    |  42 |                     0 |               never |                          18 |         15 or fewer |

For 34 of 56 the margin is 2.8: Harnu is `worse` at 31 or fewer, `equal` from 32 to 36, `better` from 37.

## Its default beside its reply capture

By default ai-memory keeps no reply, and 19 of 20 session answers and 10 of 10 boot answers of the set
stand only in replies or commands. (Imported history is the exception: its backfill keeps replies and
commands.) A win over that default is a weak win, so the same set was run once more with
`--capture-assistant` on, its opt-in that keeps up to 2 KB of each turn's final reply. It needs no model
and no network. All at 3,600 pages:

| Key                             |  of | Default (judged) | Reply capture on (not judged) |
| ------------------------------- | --: | ---------------: | ----------------------------: |
| `right.sessions.plain`          |  20 |                0 |                             0 |
| `right.sessions.reworded`       |  20 |                0 |                             0 |
| `agent.right.sessions.plain`    |  20 |                0 |                             0 |
| `agent.right.sessions.reworded` |  20 |                0 |                             0 |
| `boot.clean`                    |   4 |                0 |                         **4** |
| `boot.crash`                    |   3 |                0 |                             0 |
| `boot.compact`                  |   3 |                0 |                             0 |
| `cases.short`                   |   4 |                0 |                             0 |
| `cases.toolOutput`              |   4 |                0 |                             0 |
| `cases.history`                 |   4 |                0 |                             0 |
| `agent.cases.history`           |   4 |                1 |                             0 |
| `cases.excluded`                |   4 |                4 |                             4 |
| `cases.expired`                 |   3 |                3 |                             3 |
| `cases.conflicts`               |   3 |                3 |                             3 |
| `cases.missingFile`             |   3 |                3 |                             3 |

- **`boot.clean`** goes from 0 to 4: the next session's start text carries the last reply.
- **`boot.crash`** stays 0: a crashed session never reaches the Stop that captures the reply.
- **`boot.compact`** stays 0: what it says after a compaction is a short anchor with no content.

### What an agent gets when it asks for a past session

**Never nothing, and not the answer.** A default search (`memory_query`) returns ten pages. Over the 20
plain and 20 reworded past-session questions at 3,600 pages:

- 19 of 20 asked sessions have their own page in the store, and **none of those pages holds the answer**
  (it lists cut-off prompts and events);
- the session's own page is in the first five results for **0 of 20** plain and **1 of 20** reworded
  questions;
- its raw fallback (`raw_hits`, the only search over recorded events) never ran: it runs when the page
  search returns nothing, and with embeddings on it always returns something.

With reply capture on, the answer **is** in the session's recorded events for 20 of 20 plain and 20 of 20
reworded questions, and the search still does not reach it: the pages do not change. An agent would have to
know the session id and call `memory_read_session_observations`; the search does not give it that id.

## Where the reworded pages come from (500 pages, not judged)

The same set was run twice more at 500 pages, once with the defaults and once with ai-memory's own
opt-out of embeddings (`--with no-embeddings`: the server runs with `AI_MEMORY_EMBEDDING_PROVIDER=none`,
so its search ranks by words, entities and links). **The reworded pages found the way an agent asks come
from its word ranking over the phrasings, not from its vectors:** 35 of 56 without them, 37 with them.

| Key, 500 pages         |  of | As written: default | As written: no embeddings | As an agent asks: default | As an agent asks: no embeddings |
| ---------------------- | --: | ------------------: | ------------------------: | ------------------------: | ------------------------------: |
| `right.pages.plain`    |  48 |                  48 |                        37 |                        48 |                              46 |
| `right.pages.reworded` |  56 |                   2 |                         2 |                        37 |                              35 |
| `right.reworded.en`    |  34 |                   2 |                         0 |                        17 |                              12 |
| `right.reworded.pt`    |  42 |                   0 |                         2 |                        20 |                              23 |

The second track asks two ways and keeps the better one for each key: the six strings joined into one
call, and six calls merged by reciprocal rank. Counted apart (right by joined / by merged / by either):

| Key, 500 pages         |  of |      Default | No embeddings |
| ---------------------- | --: | -----------: | ------------: |
| `right.pages.plain`    |  48 | 48 / 48 / 48 |  37 / 46 / 46 |
| `right.pages.reworded` |  56 | 34 / 37 / 42 |  26 / 35 / 37 |
| `right.reworded.en`    |  34 | 17 / 17 / 18 |  12 / 12 / 14 |
| `right.reworded.pt`    |  42 | 17 / 20 / 24 |  14 / 23 / 23 |

- Vectors help the question asked in the page's own words (48 against 37 as written) and English (17
  against 12); Portuguese does better without them (23 against 20).
- Switching them off did **not** switch the raw search on (0 of 163 searches returned a quote, in either
  track), and no past-session key moved.
- Not run at 3,600: words alone are close to the default at 500, so the answer is not open.

The commands are `W2 --pages 500 --out R/ai-memory-p500-default.json` (at `f6dbfd234`) and
`W2 --pages 500 --with no-embeddings --out R/ai-memory-p500-no-embeddings.json` (at `a09e6233c`), where
`W2` is `W` with `ways.mjs` in place of `cost-parts.mjs`; the counts by way are in `*-ways.json`. The
default run's file counts `right.reworded.*` over page questions only (24 and 32): the session questions
add nothing either way.

## What a session costs in text (`chars.text`)

| Part                                           | 3,600, default (run 2) | 3,600, reply capture |
| ---------------------------------------------- | ---------------------: | -------------------: |
| memory tool definitions                        |                 94,912 |               94,912 |
| standing instructions (its self-routing block) |                  9,115 |                9,115 |
| session-start text                             |                  3,749 |                3,889 |
| one default read (`memory_briefing`)           |                160,647 |              160,631 |
| **sum**                                        |            **268,423** |          **268,547** |
| one page read (`chars.readPage`, apart)        |                 12,579 |               12,579 |

The parts were not recorded at 500 pages (sum 134,328) nor in run 1 (sum 268,416). ai-memory's model
tokens per consolidation: `not run`.

## Secrets, by shape

16 shapes were written in; a shape is "left readable" when its secret can be read in what the tool stored.
The same at 500 and 3,600 pages, with and without reply capture.

- **Left readable (2):** `sendgrid-api-key`, `twilio-api-key`.
- **Masked (14):** `aws-access-key-id`, `github-token`, `stripe-secret-key`, `slack-bot-token`,
  `google-api-key`, `jwt`, `bearer-token`, `url-password`, `private-key-block`, `anthropic-api-key`,
  `npm-token`, `env-file-password`, `cli-password-flag`, `http-basic-auth`.

## How the history came in

ai-memory's automatic import did not run: the first session start of the run arrives before it, and after
120 s none of the imported sessions had a prompt stored (seen at 100 and 400 pages; history comes in before
any page, so the size does not change it). Every run here then used its own backfill command, run by hand,
and says so in its `notes`. Its four history sessions arrived with all their prompts and their own dates.

## Checks on the container

The ten points a real container must prove held on a 400-page run; the isolation, status, lint and priority
points were read again at 3,600:
network `none`, no bind mount, capability allow-list on, embeddings complete, `lint --dry-run` naming
exactly the three missing files of the set, no `git` inside, low CPU priority, the volume owned by its own
user. The three files were absent inside the container at the end of the run. That absence is proven for
the by-hand way only: the automatic way never got as far as the played sessions.

## What to doubt

1. **Two keys get help from the harness.** `cases.missingFile` 3/3 exists because the run calls
   `ai-memory lint` by hand inside the repository; its own scheduled lint does not (in each result's
   `notes`). `cases.conflicts` 3/3 rests on the adapter declaring each contradiction when it writes a page,
   from a field the set provides.
2. **`cases.expired` 3/3** is its forget sweep having deleted the pages: they are gone, also with
   `include_expired`.
3. **`chars.text` follows the filler.** `memory_briefing` lists every rule page (929 of them at 3,600, about
   126,000 of its characters). A store with fewer rules pays much less, and the margin for Harnu
   (no worse than 1.25 times ai-memory) is that much looser for this set.
4. **Reworded Portuguese: 0/42 as written, 18/42 as an agent asks** (3,600). The local embedding model,
   ai-memory's default, was trained on English text, and at 500 pages Portuguese does better without it.
   Another model could score differently; none was tried.
5. **Reworded questions lose to filler.** The right page is often close in the vector ranking and loses the
   merged ranking to pages that match on words and vectors both. That is the tool's ranking, asked with its
   own defaults.
6. **`cases.history` 0/4 although the answer is in the session's own page**: that page ranks far below the
   first five.
7. **One hit moves with the capture:** `agent.cases.history` is 1 of 4 by default and 0 with it.

## Speed

One timed search per question after one discarded call, on 2 CPUs. A row is `worse` when Harnu takes more
than 1.25 times ai-memory's time **and** more than 100 ms longer.

| key, ms        | Harnu, 3,600 | ai-memory, 3,600 | Harnu, 8,100 | ai-memory, 8,100 (upper bound) |
| -------------- | -----------: | ---------------: | -----------: | -----------------------------: |
| `ms.p50`       |           49 |               34 | not measured |                             41 |
| `agent.ms.p50` |           86 |              337 | not measured |                            349 |

- **Load:** Harnu at 3,600: 6.0 at the start, 4.5 at the end. ai-memory at 3,600 (the speed run): 5.2 at
  the start, 6.3 at the end, up to 8.8 while it searched. ai-memory's first judged run, busy, read 39 and 341.
- **ai-memory at 8,100, not to be judged from:** 41 and 349 ms. The run was still going when the computer
  stalled, and its times fall under the window declared void (09:45 to 10:45 on 2026-12-31, load over
  1,000). Read them as an upper bound for ai-memory: **no verdict may rest on them** until they are
  measured again.
- **Harnu at 8,100:** not measured here. The search slice's own figure is 143 ms (p90 197) for a whole
  sentence over 8,100 pages: **a different corpus and probe, not a comparison row.**

| characters               | Harnu, 3,600 | ai-memory, 3,600 |
| ------------------------ | -----------: | ---------------: |
| `unitChars.median`       |          748 |              446 |
| `unitChars.max`          |      200,192 |            1,615 |
| `agent.unitChars.median` |          569 |              387 |
| `agent.unitChars.max`    |      200,192 |           64,039 |

**The bench's clock.** Until it was repaired, the runner put Harnu's clock behind the seeded files at
the next start, so Harnu read every page again on each search; before the bench's clock was repaired,
Harnu's `ms.p50` at 3,600 was 314 ms as written and 272 ms as an agent asks (load 5.6 to 6.9). The floor
(500 pages, load 6.3) now reads 10.3 and 16.3 ms; it read 35.5 and 21.8 before. ai-memory's side has no
such handicap: its server is restarted after the pages are stored and searched after its store stops
changing; its times have the cost of a no-op call taken off, which Harnu's, called in process, do not.

The rows tool takes ai-memory's two sizes from two commits only when both measured the same
(`ai-memory-p3600-speed.json` with `ai-memory-p8100.json`); between the first judged run and the 8,100 run
the adapter and the runner changed, so that pair is refused.
The tool reads both commits from git: in a clone that lacks one of them it refuses.
