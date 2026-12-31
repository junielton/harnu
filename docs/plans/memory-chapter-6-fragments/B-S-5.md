# B-S-5: past sessions, answers and command output

## CHANGELOG.md

### Changed

- A memory search now finds what Claude answered in past sessions, not only what you asked: the quote carries the part of the reply that holds your words. Past prompts and past commands are ranked by how rare the words they hold are, so a result no longer needs most of your words, and one that only shares everyday words is left out. Commands come best match first (before: newest first), and both use the other ways of asking that a session sends with a search.

## docs/harnu-features.md

In **It also searches what was asked**, replace the sentence that gives the shape of `prompts` with:
`prompts` (beside `pages`, at most 5, one a session; absent when nothing is close) is
`{ sessionId, at, text, reply?, missing? }`: `text` quotes a prompt from a past session of this
repository (main checkout and worktrees) and `reply`, when it holds a word you searched for, quotes
what Claude answered to it, each at most 240 characters, common secret shapes masked (not every
secret: never repeat a value from a quote as if it were safe).

Replace "A prompt is answered only when it lacks at most half of the words that count or holds the
query as written, and the same text once (from the older session)." with:
A prompt that holds the query leads; every other follows by how rare the words are that the prompt
and its reply hold, the newest first among equals. It does not need every word: half of them are
enough unless they are all common ones, and fewer when they are rare. The same text is quoted once,
with the newest reply to it that holds a word you searched for, looking at the 200 newest times you
asked it. A folder that is blocked or switched
off changes nothing in what the others answer.
A word of 4 letters or more is also found at the start of a longer one (`install` in `installed`).

Replace "Pasted text, commands, tool results, replies and later messages from other sessions are not
searched" with: Pasted text, tool results and later messages from other sessions are not searched as
prompts.

For `commands`: at most 3, **best match first** then newest, ranked by the same rule over the command
and its output as one text. `also` searches them too, merged as pages are.

## docs/user/project-memory.md

In **What you asked in past sessions**, replace "Only a prompt close to the search is quoted: it
lacks at most half of the words that count, or holds what was searched as written." with:
Harnu searches what you typed and what Claude answered to it. A prompt that holds your words comes
first; the others follow by how rare the words are that they hold, so a rare word such as a name
counts for much more than an everyday one. A result does not need all your words, and one that only
shares everyday words with them is left out. A word of four letters or more is also found at the
start of a longer one. When the reply holds one of your words, the quote shows that part of it too,
at most 240 characters.

Where the page says commands are listed newest first, say: best match first, then newest, at most
three, by the same rule.

In **What is kept**, "it is kept but not yet searched or quoted" becomes "it is searched and quoted
with your prompt".

## docs/user/agent-control.md

In "Searching memory", change "up to 5 short quotes from past sessions of the repository (what a
person typed, and the prompt a session was started with, also when another session wrote it)" to:
up to 5 short quotes from past sessions of the repository (what a person typed, the prompt a session
was started with, also when another session wrote it, and what Claude answered to it)

## docs/specs/2026-12-29-memory-search-by-meaning/spec.md

Add under "Amendments · Deviations":

**Past sessions rank instead of refusing (B-S-5).** S-5 searched prompt and reply as one text under
the old rule (half of the words), which reaches about 4 of the 21 answers the comparison missed.
Built instead, for prompts and commands alike: a word weighs `ln(1 + (N - df + 0.5) / (df + 0.5))`
over the records searched; a record answers when it holds every word; or half of them with at least
15% of the weight of the words some record holds; or fewer with at least 50% of the weight of all the
words. No length norm, the newest first among equals. A word of 4 letters or more also matches the
start of a longer one; commands used to match it anywhere inside a word.

A prompt that holds every word, or the query as written, keeps the place today's prompt rule gives
it, above every reply match. `reply` is taken from the query's words, or, when the reply holds none,
from a phrasing of `also`. `missing` names the words in neither the prompt nor the reply.

**A word index in memory replaces reading the log (B-S-5).** Reading a full 100 MB log at each
query was measured and is three times over AC-12's 500 ms. Built instead: for each piece of about
half a megabyte of the log, its words once, sorted, folded and split as the reading search finds
them, with the lines that hold each; a test asks both the same queries, also with folders that may
not be seen and over a damaged log. The log's pieces are built in the background after a search asks
for past sessions, one build at a time; the log is read for what they do not cover: everything until
the first build is done, lines appended since, a query with a word over 32 bytes, and the oldest
lines when there is no room. The prompts' pieces, one set a session, are built inside the search that
asks, which waits for them. All of it lives under AC-5's 200 MB with the pages, taking what they
leave up to 35 MB, and pages are never dropped for it. It is kept in memory only, each repository's
released after 30 idle minutes, and dropped when what it was made of is erased or written anew (a
query that reads no past session, `prompts: false`, lets it go too); a
record is quoted only when it still stands where it was found, and a prompt only when the kept file
still holds it at the end of the search.

**What the first search lacks (B-S-5).** With no index yet, the log is read from its end back for
1.2 s (it was 1.5 s), so what there is no time for is the oldest commands, not the last days'. What
was found by then is answered, and putting it into the answer may take until 1.7 s after the search
of past sessions began: then the commands are given up, so that waiting for them never costs the
prompts. `memory_query` waits
2 s for past sessions: a search that takes longer answers with none of them, whatever was read first
(3.2 s for a first search at 8,100 pages on a busy process). Either way `promptIndex` says the answer
is in part. This window is the first search after the app starts, after 30 minutes without a search of
past sessions, and after the log is rewritten (Forget, a switch change, the size trim, which on a
full log comes once per 10 MB of new commands).

**AC-12 at 8,100 pages is a known limit, not a pass (B-S-5).** At 3,600 pages five phrasings add at
most 163 ms (limit 500, met); at 8,100 they add about 600 to 715 ms, over the 500 the spec asks for,
which names no page count. The pages leave the word index 10.8 MB there, so each query reads most of
the log.

**Limits left (B-S-5).** The reply quoted for a prompt asked over and over is looked for among its
200 newest askings, so a word only an older reply holds brings the prompt without that reply. A
command log that names thousands of folders, or a session-summaries switch just turned off and on
again, adds up to 300 ms to the first query, with no stall. In a Windows path, a backslash before
`n` or `t` reads as an escape: `C:\notes` is also found by `otes`.
