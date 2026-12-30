# D-S-3: restore a page or a whole memory

## CHANGELOG.md

Nothing on its own: the restore is reached through the History view (D-S-4). Say it there.

### Changed

- A memory's history is now packed by the size it takes on disk, not only by its number of files, so a large page that is written often no longer leaves hundreds of megabytes behind.

### Fixed

- `hot.md` is no longer reported as emptied for becoming shorter: it is rewritten whole, so only a page with no text left counts.
- A `decisions.md` that still holds only its starting text is no longer reported as emptied when shorter content takes its place.

## docs/harnu-features.md

Nothing to say: no verb, answer or affordance changes.

## docs/user/

On the project memory page, in the "History" section (the words for the buttons are D-S-4's):

- A restore takes a snapshot before it writes anything. If that snapshot cannot be taken (no `git`, a full disk, another Harnu at work), nothing is written.
- Restoring one page writes it as it was before the change you pick. When that change is not the page's latest one, Harnu first says how many lines of the page as it is now would go, and asks.
- Restoring the memory brings back what was held. A page that grows by entries (`decisions.md`, a session page, a lesson) gets every entry it has had since it was last whole, each once, with the newest words and any "replaced by" mark. That includes entries you cut on purpose; Harnu says how many came back.
- Entries are compared by their words, so a page that an editor only reformatted (spacing, line breaks, list marks, emphasis) is the same page: nothing is held for it and nothing comes back twice.
- Text on such a page that belongs to no entry comes from the last whole version and the newest one, not from every version in between.
- After **Accept removal**, nothing from before it comes back by itself, `hot.md` included. An older version can still be restored from the history list.
- A page that is rewritten whole (`hot.md` and the rest) keeps the text it has. When it has none left, it gets the newest earlier version that has some.
- A page you restored to an older, shorter version yourself is not reported as emptied for it.
- A page removed on its own, or half of the memory or less, is your own removal and is not held: restore it from the history list. When no page is left, everything that went is held, even one page (board cards and the index do not count).
- **Accept removal** accepts what was on screen. If more has gone by then, nothing is accepted and the new list is shown.
- A page or folder that cannot be read is named, and the others are restored.
- When Harnu cannot tell that the history belongs to the project at this path (no `git`, no first commit, a shallow clone, or a history that cannot say which project it belongs to), or another project's history was set aside there, it first shows what would come back and writes only after you confirm.
- A restore never writes through a symbolic link, and never over a file the history does not have as it is now (one over 20 MB, for example). A memory folder that is not followed is not restored either, and Harnu says which link. If Harnu cannot check whether git tracks that link, it restores nothing and says to try again.
- A link is not offered as an earlier version of a page. Restoring the memory brings a link back as a link only when it surely leads inside the memory; any other is left out and named.
- What a restore replaces is in the history, so a restore can be restored back.

## Notes for the leader

- A lock of the history (snapshot or restore) is nobody's after 5 minutes: `STALE_LOCK_MS` in `mcp/memory-history-pack.ts`.
- `memoryHistory:acceptRemoval` needs `token` = the status's `heldToken`. Without it, or with another, the answer is `{ ok: false, why: 'confirm', token, would: [{ path, what: 'missing' | 'emptied' }] }`.

- For the spec's Deviations (S-2): "`hot.md` losing half is no longer held. It is rewritten whole, so it is held only when it is gone or has no text left."
- With that, a short rewrite of `hot.md` no longer holds the other removals of the same run. That is right: rewriting it is no sign that anything was lost.
- The history's commit of a restore names the pages it wrote. A restore that only puts back what the history already has makes no commit.

- The spec's "Pages that are neither are left alone" no longer describes a page of entries: it gets its entries back.
- Restore memory answers `written: [{ path, broughtBack? }]`. New `left` reasons: `unreadable`, `too-many-versions` (the page was written from its held version and its newest 500). A `not-followed` refusal may carry `written`.
- Known limit: a change another program makes to a page between the last check and the replacement of that page is replaced.
- Known limit: an entry without an id that was edited by hand comes back both as it was and as it is.
