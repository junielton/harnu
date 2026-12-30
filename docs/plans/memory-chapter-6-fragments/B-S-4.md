# B-S-4: other words in one search

## CHANGELOG.md

### Added

- A memory search can carry up to five other ways of asking in the same call (`also`). The session writes them, with other words and in the other language, so a question finds a page that answers it in different words. Harnu searches each one over the same pages and merges the answers: up to three pages that hold the question itself still come first.

## docs/harnu-features.md

In "Searching memory takes a plain question", change the call to `memory_query({ folder, query, also?, graph?, limit?, prompts? })` and add after its first sentence:

On a question in plain words send `also` in the same call: up to 5 more searches (200 characters each) with other words than the question's, some in the other language. Each is ranked as `query` is, over one read; up to 3 pages fully matching `query` lead, the rest follow by their ranks in all the lists. A page's `matches` take the best line of each search in turn, `missing` stays about `query`, and `prompts` ignores `also`. A sixth phrasing or one over 200 characters is `BAD_ARGS`; blanks and repeats are ignored.

## docs/user/project-memory.md

Add as a new paragraph in "Searching memory", before "What counts as a word":

**Other words in the same search.** A search finds words, not meanings. So a session that asks a question in plain words also sends up to five more searches in the same call: other words for the same thing, some in the other language. Harnu searches all of them over the same pages and merges the answers. Up to three pages that hold what was asked come first; then the pages that rank well across the searches. A page only one of the searches found can rank below pages that several of them found.

## docs/user/agent-control.md

In "Searching memory", add after the first sentence:

A session can send up to five more phrasings in `also`, and gets one merged answer.

## docs/specs/2026-12-29-memory-search-by-meaning/spec.md

Add under "Amendments · Deviations" once the leader has decided on the two numbers in B-S-4's report:

**AC-7 and AC-8 (B-S-4).** Reworded page questions right in the first five: 36% (20 of 56), under the 40% bar. Warm time with five phrasings at 8,100 pages: 0.8 to 1.5 s, over the 300 ms limit, and 5.0 to 6.1 times the same query without `also` in the same run (load 11 to 13, shared machine). The merge rule is built as S-4 states it.
