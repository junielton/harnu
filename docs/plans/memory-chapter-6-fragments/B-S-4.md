# B-S-4: other words in one search

## CHANGELOG.md

### Added

- A memory search can carry up to five other ways of asking in the same call (`also`). The session writes them, with other words and in the other language, so a question finds a page that answers it in different words. Harnu searches each one over the same pages and merges the answers: up to three pages that hold the question itself still come first.

### Changed

- Memory search orders its pages better. A page named by what you typed comes first; below the pages with your words as written and those holding all of them, a rare word counts for more than a common one, and a long page is weighed for its length and also by its best passage, so length alone does not bury it. What kind of page it is, the pages that link to it and whether its decision still holds now only nudge the order. When a search finds both a replaced decision and the one that replaced it, the new one is listed right before the old.

### Fixed

- A project memory too large to be held whole in Harnu's cache is searched much faster.

## docs/harnu-features.md

In "Searching memory takes a plain question", change the call to `memory_query({ folder, query, also?, graph?, limit?, prompts? })` and add after its first sentence:

On a question in plain words send `also` in the same call: up to 5 more searches (200 characters each) with other words than the question's, some in the other language. Each is ranked as `query` is, over one read; up to 3 pages fully matching `query` (or named by it) lead, the rest follow by the best place any search gives them, then by their places in all. A `limit` of 2 or 3 keeps its last place for a phrasing's best page, and the only page holding every word of `query` is given a place when the merge would cut it: the last one, or the one right after the page that replaced it. A page's `matches` take the best line of each search in turn, `missing` stays about `query`, and `prompts` ignores `also`. A sixth phrasing or one over 200 characters is `BAD_ARGS`; blanks and repeats are ignored.

Where the same section says how pages are ordered, replace it with: a page whose title or path is the query, then pages holding it as written, then pages lacking none of its words, then the rest; within a group rarer words weigh more, and a page longer than average is also weighed by its best passage. Among the rest, kind, links and "replaced or expired" move a page by at most 1.25 times; in the other groups they work as before. `score` has two scales (a word weight among the rest, a small fused rank elsewhere), so read the order, not the numbers. The page that replaced a decision comes up to stand directly before it, when both are hits.

## docs/user/project-memory.md

In "Searching memory", replace the two bullets "Pages first." and "Among pages that are equally close," with:

- **Pages first.** Up to 10 pages (a session can ask for 1 to 20), each with its title, its kind and a score. A page whose title or path is what was asked comes first. Then pages holding the query exactly as written, so an exact search that matches ten pages or fewer lists all of them; a page where it stands as whole words comes before one where it only sits inside other words: for "port", a page saying "port" is listed above one that only says "report". Then pages holding every word of the query, then the rest. For a query of four words or more (not counting the common ones), a page has to hold at least two of them; when no page holds two, the pages holding one are listed. Each page says which words are nowhere on it (`missing`).
- **Within each of those groups,** rarer words count for more, a word in the title counting more still, and a long page is weighed for its length. A page longer than the average is also weighed by its best passage (up to 8 lines under one heading) and takes the better of the two, so length alone does not cost it what one passage says. Decisions and [typed pages](#typed-pages) weigh more than the `hot.md` note, cards, learning records, session digests and archive files, in that order, and a page that other pages link to weighs a little more. In the last group (pages that lack a word) these only nudge: none of them puts a page before one whose words weigh a quarter more. A page that is one decision that was replaced or has expired drops behind the pages that still hold (in the last group, only a little). When a search finds both the old decision and the one that replaced it, the new one is listed right before the old one, unless only the old one holds what you typed exactly. The score shown next to a page compares pages of the same group only; the order of the list is the answer.

Add as a new paragraph in the same section, before "What counts as a word":

**Other words in the same search.** A search finds words, not meanings. So a session that asks a question in plain words also sends up to five more searches in the same call: other words for the same thing, some in the other language. Harnu searches all of them over the same pages and merges the answers. Up to three pages that hold what was asked come first; then each search's best pages, near the top, and then the rest. An answer of only two or three pages still leaves one for the best page of another phrasing, and in an answer of the usual ten the only page holding every word you asked for is not left out.

## docs/user/agent-control.md

In "Searching memory", add after the first sentence:

A session can send up to five more phrasings in `also`, and gets one merged answer.

## docs/specs/2026-12-29-memory-search-by-meaning/spec.md

Add under "Amendments · Deviations":

**The rules differ from S-4 as written (B-S-4, Delta 1, leader's decision).** The page matcher (`memory-words-core.ts`) and the page cache were opened to this slice. S-4's merge did not reach AC-7 (36%).

- **Order of one search.** A page named by the query (title or path), then pages with the query as written, then pages lacking none of its words, then the rest. Within a group, rarer words weigh more and length is evened; how close the words stand no longer decides. This also changes the order of a search without `also`; AC-2's recorded answers were recorded again for order alone.
- **Among the rest (pages that lack a word),** the word weight orders, times one factor for kind, links and "replaced or expired" that runs from 1 to 1.25. So none of them puts a page before one whose word weight is more than 1.25 times its own. The groups above keep kind, links and "ended" as before, and there a replaced or expired page follows the current pages of its group. The bound 1.25 was chosen over 1.5 and 2 by a search for lost pages: at 2 some queries lost the only page with all their words.
- **`score` has two scales.** Among the rest it is that word weight times the factor (units, such as 3.2); elsewhere it is the fused rank score (hundredths). Scores compare within one group only.
- **Long pages.** A page longer than the average is weighed as the better of the whole page and its best passage read as a page of its own. Past-prompt search is unchanged.
- **Merge.** At most 3 full matches lead; every other page is ordered by the best place any search gives it, fused ranks settling equals. When the leads would fill a `limit` of 2 or 3, its last place goes to a phrasing's best page; at a limit of 1 the first page stands alone. When exactly one page holds every word of `query` and the merge cut it, it takes the last place, unless that place is a leading page's or a phrasing's. If the page was replaced and its successor is listed, it goes right after the successor, which does not move.
- **A replaced decision and its successor.** When both are hits, the successor comes up to stand directly before the page it replaced; no other page moves, and only a successor's place can push a page past the limit. A chain comes whole, the one that holds first, passing over a replaced page that holds nothing of the query; a loop, or a page replaced by itself, moves nothing. A successor that is no hit is not brought in. A limit of 1 answers the successor. In a merged answer the step is taken once, on the merged order, and a pair counts as two of the 3 leading full matches, so a third full match then follows by its rank.
- **Where the successor does not come up.** A page named exactly by the query keeps what the recorded answers do: it stays first, and its successor is not brought up unless it is named by the query too. The same holds for a page with the query as written when its successor holds it less.
- **Known limit: words in separate sections.** A page of average length holding 3 of a query's 4 words, each in its own section, stands behind one short page holding 2 on one line, and is out of the first ten behind ten such pages. With all 4 words spread this happens from twice the average length. The search before B-S-4 lost the same cases. With `also`, such a page keeps its place if it is the only one with every word; without `also` it is not guaranteed.
- **Known limit: the long-page step.** On half of the invented tuning set, plain questions with phrasings find 15 of 18 in the first five. With the step at twice the average it was 16, but a page 1.5 times the average was then lost, so 15 is kept.
- **How the order rule was chosen.** On half of an invented set, with 11 candidates, not the 5 agreed: 5 were dropped for breaking committed tests, 4 for breaking tests and scoring below the old order, 1 (not counting a word found nowhere) for scoring below the chosen rule, and 1 was chosen. The other half and a seed set confirmed it. A rule for very long pages was added after, from 6 variants. Its step was later moved from four times the average to the average, and kind, links and "ended" were bounded, after the check found pages lost to them: of about 4,300 random queries, 103 lost their best page before that and none after.

**Limits set by the leader (B-S-4).** The spec asked for 300 ms at 8,100 pages with five phrasings, before it was known that five phrasings are six searches. That first limit is not met. The limits now are these, on the median wall time of a warm search with five phrasings; the stall limit of 80 ms is unchanged.

Measured with `scripts/memory-query-speed.mjs --check --rounds 3` on the final code, shared machine, no stretching of the limits (factor 1.00). The set where every page holds every search's words is a worst case that no real memory has.

| warm search, median                                | 3,600: measured / limit | 8,100: measured / limit |
| -------------------------------------------------- | ----------------------- | ----------------------- |
| five phrasings, every page holds every word        | 497 / 500 ms            | 1,114 / 1,500 ms        |
| five phrasings, words spread as in writing         | 93 / 150 ms             | 598 / 600 ms            |
| one query of up to five words (AC-4)               | 64 / 100 ms             | **160** / 150 ms        |
| one query, longer or with identifiers (AC-4)       | 207 / 250 ms            | 462 / 500 ms            |
| one query of a very common word (AC-4)             | 63 / 125 ms             | 156 / 200 ms            |
| longest stall (limit 80 ms), one and five searches | 28 and 11 ms            | 55 and 29 ms            |
| load                                               | 8.2 to 8.5              | 8.1                     |

One line is over: short queries at 8,100 pages, by 7%. The run just before (load 7, one commit earlier, same answers) had 140 ms there, and had two other lines over instead: longer queries 501 ms of 500, and five phrasings with words spread 633 of 600. So several lines at 8,100 sit within a few percent of their limits, and no single run had all of them under. They are to be taken again on a calm machine before shipping.

Why it costs: each page is read once, but each of the six searches looks its words up in every page and builds and sorts its own list. A word index was not built: where every page holds a word of every search it saves nothing.

**Memory (AC-5), limits set by the leader.** The limit of 100 MB at 3,600 pages is on what is kept, heap and buffers: +74 to +83 MB, holds. The process's real memory (RSS) after five-phrasing queries has a limit of its own, 150 MB at 3,600 pages: +84 to +139 MB in nine runs, median 122, holds (+120 and +111 in the last run). The first limit, 100 MB on RSS, was not met, before the speed work either (median 132). The 200 MB over all roots stays.

**The speed script.** `--check` holds these limits on both sets and no longer compares answers with the search before S-3 (`cc8d1f6b1`): the order rule changed them on purpose.
