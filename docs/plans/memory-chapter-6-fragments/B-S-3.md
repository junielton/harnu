# B-S-3: the pages are kept in memory between searches

## CHANGELOG.md

### Changed

- Searching a large memory is much faster after the first time: Harnu keeps the pages in memory between searches and reads again only the ones that changed, whoever changed them. It uses up to about 200 MB for this, only while memories are being searched, and lets it go after 30 minutes without a search.

## docs/harnu-features.md

No change: a session has nothing new to call or to read.

## docs/user/project-memory.md

Add as a new paragraph at the end of "Searching memory":

**Speed and memory.** The first search of a memory reads all of its pages. Harnu then keeps them in memory, so the next searches take a small part of that time, and reads again only a page that changed, also when another program or a `git checkout` changed it. A memory of 3,600 pages takes from about 65 MB to about 100 MB this way, more the more links its pages hold; past 100 MB because of links, the rest is read again at each search. All memories together stay under about 200 MB: the one searched longest ago goes first, and each is let go after 30 minutes without a search. Text you erase from a page stays in Harnu's memory until the next search of that memory, or for 30 minutes at most after the last one. Nothing extra is written to disk. A memory whose pages hold very many links (30 or more each) takes longer to search: at 3,600 pages about 0.15 s with 30 links a page and 0.4 s with 100, against under 0.1 s with one.

## docs/specs/2026-12-29-memory-search-by-meaning/spec.md

Add under "Amendments · Deviations":

**AC-4, limits by kind of query (B-S-3, decided by the leader).** AC-4's limits (100 ms at 3,600 pages, 150 ms at 8,100) are for a query of up to five words. A single very common word may take 125 ms and 200 ms. A longer query, an identifier or a path may take 250 ms and 500 ms. `scripts/memory-query-speed.mjs --check` measures the three groups and judges each kind, and the longest stall, by its median over five rounds. Warm times over six runs started below a load of 9 on a shared machine (invented pages of 13 KB, one link each):

| Kind of query                  | 3,600: typical (worst), ms | 8,100: typical (worst), ms | Limit, ms |
| ------------------------------ | -------------------------- | -------------------------- | --------- |
| up to five words               | 60 (101)                   | 146 (194)                  | 100 / 150 |
| one very common word (`the`)   | 77 (83)                    | 182 (264)                  | 125 / 200 |
| no word of it on any page      | 15 (25)                    | 36 (64)                    | 100 / 150 |
| longer, a title, a question    | 60 (92)                    | 145 (210)                  | 250 / 500 |
| identifiers and paths          | 101 (160)                  | 247 (356)                  | 250 / 500 |
| 30 words, English / Portuguese | 220 (231)                  | 492 (551)                  | 250 / 500 |

At 3,600 pages every limit held in all six runs. At 8,100 pages the queries of up to five words, the very common word and the 30 words leave little room, typically 2 to 10% under their limits, and the load rose past 9 during most runs.

On the joined branch the search is not slower than the slice alone: run in turn, twice each, at 8,100 pages a warm query of up to five words took 172 and 197 ms against 180 and 204 ms, on a machine at load 10 to 16.
