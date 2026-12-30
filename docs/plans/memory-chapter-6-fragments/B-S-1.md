## CHANGELOG.md

### Changed

- Agents now ask project memory again with other words, and in the other language, when a search finds
  nothing: `memory_query`'s description and the server's instructions both say so.

## docs/harnu-features.md

Add after "**Searching memory takes a plain question.**", as the second sentence of that paragraph:

**When nothing answers, ask again with other words, and in the other language**: search matches words,
so a note written with different words, or in another language, is not found by your first ones.

## docs/user/project-memory.md

Add as a new paragraph under "Searching memory", after its first paragraph:

Search matches words, not meaning, so a question can miss a note that says the same thing in other
words or in another language. Sessions are told to ask again that way when a search finds nothing.
