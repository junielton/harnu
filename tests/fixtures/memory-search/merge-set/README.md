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
