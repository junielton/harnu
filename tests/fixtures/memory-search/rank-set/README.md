# The ranking set of memory search (invented)

48 pages about made-up services (ferry, library, theatre, apiary, recycling, climbing gym, museum),
36 in English and 12 in Portuguese, and 60 questions: 20 plain, 14 reworded in English, 16 in
Portuguese about English pages, 10 reworded in Portuguese about Portuguese pages. The shape is the
parity set's (`scripts/memory-bench-corpus.mjs` loads and checks it). A reworded question shares no
word with its page.

The phrasings were written by a fresh agent that was given the questions and nothing else.

The rule that orders a search with `also` was chosen on the questions of every other page
(`--half a`) and confirmed on the rest (`--half b`) and on the parity seed set. This set was
committed before any candidate rule ran.

    node scripts/memory-query-also-check.mjs --set tests/fixtures/memory-search/rank-set --half a
