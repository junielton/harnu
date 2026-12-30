# F-S-2 · Project memory is two clicks away

## CHANGELOG.md

### Added

- **Project memory** is in the dots (`…`) menu of a tab strip, right after **Roadmap board**.
- At the first start with a folder in the sidebar, one notice says that Harnu keeps a memory of each
  project, with **Open memory**. It stays until you close it or open the memory, and shows once.

### Changed

- In the folder's right-click menu, **Project memory** moved out of **Folder settings** to the top
  level, next to **Roadmap board**.

### Fixed

- Opening Project memory with no session selected now always shows the pane.

## docs/user/project-memory.md

Under "The memory pane", replace "Right-click a folder and choose **Folder settings ▸ Project
memory**" with:

Choose **Project memory** in the dots (`…`) menu at the right end of a tab strip, or right-click a
folder and choose **Project memory**, to open a read-only pane (...)

Add after that paragraph:

The first time Harnu starts with a folder in the sidebar, a notice says that it keeps a memory of each
project. **Open memory** shows the pane of the selected folder, else of your first pinned one. The
notice goes away when you close it or open the memory any other way. It steps aside while a full-screen
view or a dialog is open. It shows once and is not kept in Activity.

## docs/user/sessions.md

In the list of what the dots (`…`) open, add **Project memory** after **Roadmap board**.

## docs/user/folders-and-worktrees.md

In "Folder actions don't need a session", add **Project memory** next to Roadmap board in what the
folder's right-click menu acts on.

## docs/harnu-features.md

In the first section, the list of the folder's views that the dots open becomes "(Roadmap board,
Project memory, PR stack, Review, Walks, Explorer)", and add: "**Project memory** is also a top-level
row of the folder's right-click menu." Bump the version marker once for the chapter.
