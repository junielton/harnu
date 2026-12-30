# D-S-5: backup file and Clear history

## CHANGELOG.md

### Added

- **Save backup…** at the foot of History writes the memory and every kept version of it to one file, for another computer. It names what history leaves out (files over 20 MB, files it cannot read, links).
- **Restore from backup…**, there and in an empty Memory pane, adds the file's history beside the one you have and writes only the pages that are missing. No page is overwritten and no version is removed. A backup of another memory asks first.
- **Clear history…** removes every earlier version, after saying how many there are and since when. Today's pages stay. Use it when something that must not be kept is in an old version.

## docs/harnu-features.md

In the project memory section, one line:

Removing a secret from a memory page does not remove it from history: tell the user. **Clear history…** (Memory pane → History) removes the earlier versions; a backup file saved before still holds them.

## docs/user/

On the project memory page, in the "History" section, after the D-S-4 lines:

- **Save backup…**, **Restore from backup…** and **Clear history…** are at the foot of History and act on the list shown: this project, or what every project shares.
- **Save backup…** writes one file (a git bundle) where you choose, outside the memory. It holds every kept version, so text you removed from a page is still in it: keep it somewhere you trust. Files that history leaves out are named after saving. A memory too large to be loaded back (over 1 GB in its pages, or in the whole file) is not saved, and the pane says what to do.
- **Restore from backup…** also sits in an empty Memory pane, so a new computer can start from the file. Harnu checks the whole file first. It writes the pages that are missing, adds the file's history beside yours, and names each page it left because other text stands there; move that page away and load the file again to get the saved one. A page that holds only its starting text counts as missing. A backup of another memory asks first.
- A file that is not a backup, is cut or damaged, is over 1 GB (the file, or its pages together), was made with another git format than this history, or was saved by a newer Harnu loads nothing, and the pane says which. So does a disk without room for the pages and a tenth more.
- **Clear history…** removes every earlier version of this memory and saves today's pages as the only one. It is off while pages are held back or the folder is missing, because history then has the only copy. It does not reach backup files you saved, nor a history Harnu set aside because another project stood at the same path; the question then says where that one is. It also says how many pages cannot be read at that moment: those will not be in the new history.
