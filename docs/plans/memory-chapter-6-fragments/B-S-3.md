# B-S-3: the pages are kept in memory between searches

## CHANGELOG.md

### Changed

- Searching a large memory is much faster after the first time: Harnu keeps the pages in memory between searches and reads again only the ones that changed, whoever changed them. It uses up to about 200 MB for this, only while memories are being searched, and lets it go after 30 minutes without a search.

## docs/harnu-features.md

No change: a session has nothing new to call or to read.

## docs/user/project-memory.md

Add as a new paragraph at the end of "Searching memory":

**Speed and memory.** The first search of a memory reads all of its pages. Harnu then keeps them in memory, so the next searches take a small part of that time, and reads again only a page that changed, also when another program or a `git checkout` changed it. A memory of 3,600 pages takes about 70 MB this way. All memories together stay under about 200 MB: the one searched longest ago goes first, and each is let go after 30 minutes without a search. Nothing extra is written to disk.
