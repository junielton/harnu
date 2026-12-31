# B-S-4c · other forms of the same word, first half

## CHANGELOG.md, docs/harnu-features.md, docs/user/

Nothing: the module is not used by any search yet.

## For the second half

`formKeys(word)` in `src/main/mcp/word-forms-core.ts`: two words are forms of one word when their
keys meet. Pass a word as it was written, so capitals and `camelCase` keep it to itself; a folded
word is accepted, and then that protection is the caller's.

Proposal, not decided and its cost not measured:

1. Expand the query, not the pages: a table from base key to written forms, built with the kept pages.
2. A form counts half an exact word in a page; the word's rarity counts pages holding it or a form.
3. A word met by a form is not `missing`, and the answer names the form that met it.
4. "Holds all the words" accepts forms; among those pages, all-exact comes first.
5. A page named by the query, identifiers and `camelCase` parts: exact words only.
6. Two-word rule: forms of one query word are one word, as are two query words that share a key.
7. Cost: about 0.15 s and 8 to 20 MB once for 150,000 words; per query a few more lookups a page.
