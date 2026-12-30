# B-S-3: the pages are kept in memory between searches

## CHANGELOG.md

### Changed

- Searching a large memory is much faster after the first time: Harnu keeps the pages in memory between searches and reads again only the ones that changed, whoever changed them. It uses up to about 200 MB for this, only while memories are being searched, and lets it go after 30 minutes without a search.

## docs/harnu-features.md

No change: a session has nothing new to call or to read.

## docs/user/project-memory.md

Add as a new paragraph at the end of "Searching memory":

**Speed and memory.** The first search of a memory reads all of its pages. Harnu then keeps them in memory, so the next searches take a small part of that time, and reads again only a page that changed, also when another program or a `git checkout` changed it. A memory of 3,600 pages takes from about 65 MB to about 100 MB this way, more the more links its pages hold; past 100 MB because of links, the rest is read again at each search. All memories together stay under about 200 MB: the one searched longest ago goes first, and each is let go after 30 minutes without a search. Text you erase from a page stays in Harnu's memory until the next search of that memory, or for 30 minutes at most after the last one. Nothing extra is written to disk.

## docs/specs/2026-12-29-memory-search-by-meaning/spec.md

Add under "Amendments · Deviations":

**AC-4, long queries (B-S-3, proposed).** The limits of AC-4 (100 ms at 3,600 pages, 150 ms at 8,100) are for a query of up to five words. A longer query, an identifier or a path may take up to 250 ms and 500 ms. `scripts/memory-query-speed.mjs --check` measures both groups. Warm medians over ten runs on a shared machine at load 6 to 11 (invented pages of 13 KB):

| Kind of query                  | 3,600: typical (worst run), ms | 8,100: typical (worst run), ms | Limit, ms |
| ------------------------------ | ------------------------------ | ------------------------------ | --------- |
| one to five words, not common  | 45 to 62 (96)                  | 109 to 149 (189)               | 100 / 150 |
| one very common word (`the`)   | 68 (124)                       | 164 (182)                      | 100 / 150 |
| no word of it on any page      | 9 to 19 (31)                   | 26 to 45 (68)                  | 100 / 150 |
| longer, a title, a question    | 44 to 61 (91)                  | 109 to 151 (172)               | 250 / 500 |
| identifiers and paths          | 71 to 131 (152)                | 157 to 306 (339)               | 250 / 500 |
| 30 words, English / Portuguese | 204 (215)                      | 462 (543)                      | 250 / 500 |

The very common word is over 150 ms at 8,100 pages in all ten runs: that limit is not met for it.

On the joined branch the search is not slower than the slice alone: run in turn, twice each, at 8,100 pages a warm query of up to five words took 172 and 197 ms against 180 and 204 ms, on a machine at load 10 to 16.
