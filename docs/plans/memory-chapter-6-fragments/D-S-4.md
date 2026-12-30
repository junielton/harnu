# D-S-4: the history in the Memory pane

## CHANGELOG.md

### Added

- The Memory pane has a **History** button beside reload. It lists what changed, day by day, with **Restore previous** on every change that has an earlier version, for this project or for the global memory. One press brings a page back; Harnu asks first for an older version of a page, before undoing a restore, or when the history may be another project's.
- When pages disappear or are emptied, the button turns warning-coloured and History offers **Restore memory** and **Accept removal**, which says how many pages. An empty pane says what the history can give back: how many pages it holds and when they were saved, with **Restore memory** right there, or, when nothing is held but pages were removed, one line with **Open history**. A memory that still shows pages says nothing about removed ones.

## docs/harnu-features.md

Nothing to say: no verb, answer or affordance changes for a session.

## docs/user/

On the project memory page, in the "History" section, before what D-S-2 and D-S-3 say:

- Open it with the clock button beside reload in the Memory pane. **Back** returns to the tab you were on. It is not a tab.
- Each row is one change to one page: when, which page, and whether it was added, changed, removed or restored. Click a page name to see only its changes. The list shows 100 rows at a time, with **Show older changes** under them.
- **Restore previous** writes the page as it was before that change. A page that a row added, and a change a link was part of, have no button. The restore gets a row of its own, marked restored; pressing its button asks before it undoes the restore. A second click of a double-click does nothing, and for two seconds after a restore neither does another click on the same spot.
- **This project** and **Every project** switch between this project's history and the global memory's.
- The line at the top says when the history was last saved, or why it could not be saved and what to do, and names the files that are not kept, with the reason.
- While pages are held back or a save failed, the History button is warning-coloured; its tooltip says why. Pages held in the global memory colour it too.
- **Accept removal** says how many pages it accepts; if more went meanwhile, it accepts nothing and shows the new number.
- **Restore memory** brings back what is held. When the pane is empty, nothing is held but a page was removed, it says so and offers **Open history**. Accepting records that the pages are gone; their older versions stay in the list.
- What a restore did is said at the foot of the pane: the pages written, how many entries came back to each, and any page left as it was, with the reason and what to do.
- History is off without `git`. The memory stays inside its project; a tracked link is not followed.
