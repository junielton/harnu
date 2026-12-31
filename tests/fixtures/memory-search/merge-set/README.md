# The merge set of memory search (invented)

The 48 pages of the ranking set (`../rank-set`) and 32 more, its 20 plain questions, and 72 other
reworded questions, asked the way a person asks months later. Half of the 72 are in the other
language than their page. A reworded question shares no content word with its page. The shape is the
parity set's (`scripts/memory-bench-corpus.mjs` loads and checks it), and pages split into two
halves of 36 reworded questions each, by the place of the page in `pages.jsonl`.

The phrasings were written by `claude -p --model sonnet`, one run per question, which saw the
question and nothing else, with the instructions of `scripts/memory-bench-phrasings.mjs`.

It was made to judge how the lists of a search with `also` are merged, and committed before any
candidate rule ran.

## How it is counted

Commit hashes here are named as measured, before the chapter was rebased: a clone may not hold them.

`node scripts/memory-merge-places.mjs <commit> ...` prints parts a and b (the two halves above) and
part c (`../merge-set-c`) for the search of each commit. Each memory holds **3,600 pages**: these 80
and invented filler made from the set's own words. A question is right when **one of the first five
pages** of a search with the usual limit of 10 holds every answer word of the question, whichever
page it is. A memory of only the set's pages (`--pages 80`) gives much higher counts: it is another
measure, and it does not show what a light page among thousands does.

Right with `also`, then alone. a and b have 36 reworded questions each; a has 18 plain ones and b
has 2; c has 36 reworded and 20 plain.

| search                              | a reworded | a plain | b reworded | b plain | c reworded | c plain |
| ----------------------------------- | ---------- | ------- | ---------- | ------- | ---------- | ------- |
| `af0c1b11a`, without other forms    | 20 / 0     | 17 / 15 | 16 / 0     | 1 / 2   | 24 / 0     | 17 / 18 |
| `793685449`, other forms of words   | 21 / 1     | 17 / 15 | 24 / 0     | 1 / 2   | 27 / 0     | 18 / 19 |
| `8ed7b794a`, words as typed first   | 21 / 1     | 17 / 15 | 24 / 0     | 1 / 2   | 27 / 0     | 18 / 19 |
| `49560fcc3`, typed words as a floor | 21 / 1     | 17 / 15 | 24 / 0     | 1 / 2   | 27 / 0     | 18 / 19 |
| `fd58b7359`, the floor taken out    | 21 / 1     | 17 / 15 | 24 / 0     | 1 / 2   | 27 / 0     | 18 / 19 |

One word of one page (`barrel-mosquitoes`, the fish that was tried) was changed to `Minnows` after the measurements
above: the earlier word is on the deny list of `tests/eval-bakeoff-author.test.ts`. No question uses either word.
