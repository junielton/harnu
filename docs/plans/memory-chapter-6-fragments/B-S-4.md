# B-S-4: other words in one search

## CHANGELOG.md

### Added

- A memory search can carry up to five other ways of asking in the same call (`also`). The session writes them, with other words and in the other language, so a question finds a page that answers it in different words. Harnu searches each one over the same pages and merges the answers: up to three pages that hold the question itself still come first.

### Changed

- Memory search orders its pages better. A page named by what you typed comes first; below the pages with your words as written and those holding all of them, a rare word counts for more than a common one and a long page is weighed for its length. A decision that was replaced or has expired comes after the one that holds.

### Fixed

- A project memory too large to be held whole in Harnu's cache is searched much faster.

## docs/harnu-features.md

In "Searching memory takes a plain question", change the call to `memory_query({ folder, query, also?, graph?, limit?, prompts? })` and add after its first sentence:

On a question in plain words send `also` in the same call: up to 5 more searches (200 characters each) with other words than the question's, some in the other language. Each is ranked as `query` is, over one read; up to 3 pages fully matching `query` (or named by it) lead, the rest follow by the best place any search gives them, then by their places in all. A page's `matches` take the best line of each search in turn, `missing` stays about `query`, and `prompts` ignores `also`. A sixth phrasing or one over 200 characters is `BAD_ARGS`; blanks and repeats are ignored.

Where the same section says how pages are ordered, replace it with: a page whose title or path is the query, then pages holding it as written, then pages lacking none of its words, then the rest; within a group rarer words weigh more and length is weighed, and a replaced or expired decision page comes after the one that holds.

## docs/user/project-memory.md

In "Searching memory", replace the two bullets "Pages first." and "Among pages that are equally close," with:

- **Pages first.** Up to 10 pages (a session can ask for 1 to 20), each with its title, its kind and a score. A page whose title or path is what was asked comes first. Then pages holding the query exactly as written, so an exact search that matches ten pages or fewer lists all of them; a page where it stands as whole words comes before one where it only sits inside other words: for "port", a page saying "port" is listed above one that only says "report". Then pages holding every word of the query, then the rest. For a query of four words or more (not counting the common ones), a page has to hold at least two of them; when no page holds two, the pages holding one are listed. Each page says which words are nowhere on it (`missing`).
- **Within each of those groups,** rarer words count for more, a word in the title counting more still, and a long page is weighed for its length. A very long page, over four times the average, is also weighed by its best passage (up to 8 lines under one heading) and takes the better of the two. A page that is one decision that was replaced or has expired comes after the pages that still hold. Decisions and [typed pages](#typed-pages) weigh more than the `hot.md` note, cards, learning records, session digests and archive files, in that order.

Add as a new paragraph in the same section, before "What counts as a word":

**Other words in the same search.** A search finds words, not meanings. So a session that asks a question in plain words also sends up to five more searches in the same call: other words for the same thing, some in the other language. Harnu searches all of them over the same pages and merges the answers. Up to three pages that hold what was asked come first; then each search's best pages, near the top, and then the rest.

## docs/user/agent-control.md

In "Searching memory", add after the first sentence:

A session can send up to five more phrasings in `also`, and gets one merged answer.

## docs/specs/2026-12-29-memory-search-by-meaning/spec.md

Add under "Amendments · Deviations":

**The rules differ from S-4 as written (B-S-4, Delta 1, leader's decision).** The page matcher (`memory-words-core.ts`) and the page cache were opened to this slice. S-4's merge did not reach AC-7 (36%).

- **Order of one search.** A page named by the query (title or path), then pages with the query as written, then pages lacking none of its words, then the rest. Within a group, rarer words weigh more and length is evened; how close the words stand no longer decides. A replaced or expired decision page follows the one that holds. This also changes the order of a search without `also`; AC-2's recorded answers were recorded again for order alone.
- **Very long pages.** A page longer than four times the average is weighed as the better of the whole page and its best passage read as a page of its own. The factor 4 was picked, not swept. It is a step: a page just under it is weighed whole. Past-prompt search is unchanged.
- **Merge.** At most 3 full matches lead; every other page is ordered by the best place any search gives it, fused ranks settling equals.
- **Known cost.** With one word of the query found on no page, a page holding all the other words, longer than average but under four times it, can stand below a short page holding fewer: for "alpha bravo charlie delta echo", with "echo" nowhere, a page with the other four can follow a short page with two.
- **How the order rule was chosen.** On half of an invented set, with 11 candidates, not the 5 agreed: 5 were dropped for breaking committed tests, 4 for breaking tests and scoring below the old order, 1 (not counting a word found nowhere) for scoring below the chosen rule, and 1 was chosen. The other half and a seed set confirmed it. The very long page rule was added after, from 6 variants.

**AC-8 is not met.** Warm time with five phrasings at 8,100 pages is over 300 ms. Median wall / CPU time in ms, longest stall in ms; `scripts/memory-query-speed.mjs --sets`, 7 runs, shared machine:

| pages, set                                   | load | one query                   | with five phrasings               |
| -------------------------------------------- | ---- | --------------------------- | --------------------------------- |
| 3,600, every page holds every search's words | 9.7  | 42–92 / 64–123, stall 32    | 233–482 / 376–686, stall 16       |
| 3,600, words spread as in writing            | 9.3  | 25–35 / 34–93, stall 30     | 74–98 / 127–157, stall 8          |
| 8,100, every page holds every search's words | 12.0 | 148–229 / 186–301, stall 59 | 723–1,288 / 1,223–1,866, stall 48 |
| 8,100, words spread as in writing            | 14.9 | 168–190 / 214–272, stall 69 | 350–576 / 461–770, stall 34       |

Why: five phrasings are six searches. Each page is read once, but at 8,100 pages each search still looks its words up in every page, builds and sorts its own list, and the merge joins six lists. A word index was not built: where every page holds a word of every search it saves nothing. No stall passed 80 ms.

**AC-5, one figure not met.** After five-phrasing queries at 3,600 pages the memory kept is unchanged (heap and buffers +74 MB, limit 100) but the process's real memory (RSS) over one query of the old search was +84 to +139 MB in nine runs, median 122, over the 100 MB limit. It was there before the speed work (median 132).

**The speed script.** `--check` still compares answers byte for byte with the search before S-3 (`cc8d1f6b1`), so it reports "answers differ" since the order rule.
