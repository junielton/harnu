# Plan of the judged runs, written before any of them

- Code: `87a802732` (this branch adds only tests' fixtures and reports under `docs/`).
- One judged run per tool: set `public`, questions `holdout-final`, 3,600 pages, both tracks, two CPUs,
  `nice`. The holdout is asked once per tool. Order: Harnu, then ai-memory (`--history by-hand`).
- A run is thrown away only for: the runner stopping with an error, less than 4,000 MB of memory
  available while it runs, or the computer restarting. Never for its numbers.
- Speed: `ms.p50` of the judged runs is what the verdict command reads for 3,600 pages (one result file
  per tool and size). The separate speed runs on `public`, made last with the load below 6, are reported
  beside it. If the two disagree on whether N4 is `worse`, it is written `worse`.
- No run at 8,100 pages: `N4` at that size is `unknown`.
