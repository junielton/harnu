# D-S-3: restore a page or a whole memory

## CHANGELOG.md

Nothing on its own: the restore is reached through the History view (D-S-4). Say it there.

### Changed

- A memory's history is now packed by the size it takes on disk, not only by its number of files, so a large page that is written often no longer leaves hundreds of megabytes behind.

### Fixed

- A `hot.md` or `decisions.md` that still holds only its starting text is no longer reported as emptied when shorter content takes its place.

## docs/harnu-features.md

Nothing to say: no verb, answer or affordance changes.

## docs/user/

On the project memory page, in the "History" section (the words for the buttons are D-S-4's):

- A restore takes a snapshot before it writes anything. If that snapshot cannot be taken (no `git`, a full disk, another Harnu at work), nothing is written.
- Restoring one page writes it as it was before the change you pick. When that change is not the page's latest one, Harnu first says how many lines of the page as it is now would go, and asks.
- Restoring the memory brings back what was held: missing pages are written; a `decisions.md` started again from its starting text becomes the old page followed by the new entries. A page with any other content stays as it is.
- When Harnu cannot tell that the history belongs to the project at this path (no `git`, no first commit, a shallow clone), or another project's history was set aside there, it first shows what would come back and writes only after you confirm.
- A restore never writes through a symbolic link, and never over a file the history does not have as it is now (one over 20 MB, for example). A memory folder that is not followed is not restored either, and Harnu says which link. If Harnu cannot check whether git tracks that link, it restores nothing and says to try again.
- A link is not offered as an earlier version of a page. Restoring the memory brings a link back as a link only when it surely leads inside the memory; any other is left out and named.
- What a restore replaces is in the history, so a restore can be restored back.
