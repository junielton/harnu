# Quick notes

Quick notes are a scratch note for today, one shortcut away. Press a key, start typing, press `Cmd/Ctrl+S`. No file dialog, no deciding where it goes, and no more notes saved to the Desktop or left unsaved in another editor.

A note is a plain Markdown file that opens in the same editor pane Harnu uses for any `.md` file, in edit mode with the cursor at the end, so you can type right away.

## Editing in the pane

Edit mode is a code editor with the keys you know from VS Code, for every text file the pane opens, not only notes:

| Keys                                        | What they do                                                                          |
| ------------------------------------------- | ------------------------------------------------------------------------------------- |
| `Ctrl+Shift+↓` / `↑`, or `Ctrl+Alt+↓` / `↑` | Add a cursor on the line below or above (`Cmd+Alt+↓` / `↑` on macOS).                 |
| `Alt+click`                                 | Add a cursor where you click.                                                         |
| `Alt+drag`                                  | Select a rectangle of text.                                                           |
| `Esc`                                       | Go back to a single cursor.                                                           |
| `Ctrl+D`                                    | Select the next occurrence of the selected text.                                      |
| `Ctrl+Shift+L`                              | Select every occurrence.                                                              |
| `Alt+↑` / `↓`                               | Move the line up or down.                                                             |
| `Shift+Alt+↑` / `↓`                         | Copy the line up or down.                                                             |
| `Ctrl+Shift+K`                              | Delete the line.                                                                      |
| `Tab` / `Shift+Tab`                         | Indent or outdent.                                                                    |
| `Ctrl+F`                                    | Find and replace. The panel has **Match case**, **Regex** and **Whole word** toggles. |
| `Ctrl+Z` / `Ctrl+Y`                         | Undo and redo.                                                                        |
| `Cmd/Ctrl+S`                                | Save.                                                                                 |

Text you type goes to every cursor at once. `Tab` indents inside the editor, so use `F6` to move focus to the next pane. Markdown and `.txt` files wrap long lines; other files scroll sideways. On Linux your desktop may use `Ctrl+Alt+↓` / `↑` to switch workspaces; `Ctrl+Shift+↓` / `↑` does the same job in the editor.

### Pasting images

In edit mode, an image on the clipboard pastes into a Markdown file, and an image file dropped on the editor lands where you drop it. Harnu saves the image in an `assets/` folder next to the file and writes the link at the cursor:

```
![image](assets/image-20261217-143005.png)
```

- Copy a screenshot or an image from a browser, then press `Cmd/Ctrl+V`. A toast tells you where the file went.
- The folder follows the file. A daily note keeps its images in `.harnu/notes/assets/`, next to the notes, so git never sees them. A file in your project, such as `docs/guide.md`, gets `docs/assets/`, which shows up in `git status` like any new file, so you can commit the images with the document.
- If the clipboard also holds text (copying a range in a spreadsheet does), Harnu pastes the text and leaves the image alone.
- Only Markdown files take images, and only in edit mode. Pasting into any other file, or in the preview, works as before.
- An image can be up to 2 MB. A larger one is refused with a message and nothing is saved.
- The preview shows the image. If you move a file, move its `assets/` folder with it, because the link is relative.

### Colors and code files

The editor colors a file by its extension: Markdown, JavaScript and TypeScript (including JSX and TSX), Vue, PHP, JSON, CSS and SCSS, HTML, Python, SQL, YAML and Rust. A Vue file colors its template, script and style each in their own language, and a PHP file colors both the HTML and the PHP. Any other extension opens as plain text, and every editing key still works. The colors come from your theme and change with it.

Code files (everything except Markdown and `.txt`) also show line numbers and a fold marker beside each block. In the languages above they also close brackets, quotes and tags for you; a file with another extension has the numbers and fold marker but no auto-close:

| Keys                         | What they do                                                         |
| ---------------------------- | -------------------------------------------------------------------- |
| `Ctrl+Shift+[` / `]`         | Fold or unfold the block at the cursor (`Cmd+Alt+[` / `]` on macOS). |
| `Ctrl+Alt+[` / `]`           | Fold or unfold every block (not on macOS).                           |
| `Backspace` on an empty pair | Deletes both characters of `()`, `[]`, `{}` or a pair of quotes.     |

## Today's note

Press `Cmd+Shift+N` (`Ctrl+Shift+N` on Linux and Windows) to open today's note for the folder you have selected. You can also:

- choose **Today's note** in the `+` menu of a tab strip;
- pick **New note for today** from the command palette, or **New Note for Today** from the **Folder** menu.

The shortcut works even while a terminal has focus.

What happens:

- There is **one file per day**, named for your **local** date: `YYYY-MM-DD.md`.
- The first time you open a day, Harnu creates the file with the header `# YYYY-MM-DD Notes` and a blank line, and puts the cursor under it.
- Opening it again later the same day reopens the same file. Nothing you wrote is touched.
- If the note is already open, the shortcut switches its pane to edit mode and puts the cursor back in it, at the end, so you can type even if you had clicked into the terminal. Unsaved edits stay as they are. A pane maximized over it is restored first.
- With no folder selected, you get a warning toast asking you to select one first.

## Where notes live

Notes are stored with the rest of the repo's Harnu data, under `.harnu/notes/` in the repo's **main checkout**:

```
<main checkout>/.harnu/notes/2026-11-24.md
```

Every worktree of a repo shares that one folder, so a note you start in one worktree is there from every other worktree, and it does not vanish when a worktree is cleaned up. A folder that is not a git repository keeps its notes in its own `.harnu/notes/`.

Harnu adds its data folder to the repo's `.git/info/exclude`, so notes do not show up as untracked files in `git status`. Harnu does not edit your `.gitignore`.

## All notes

Press `Cmd+Alt+N` (`Ctrl+Alt+N`) to open the notes picker. It is also in the folder right-click menu as **All notes…**, in the **Folder** menu as **All Notes…** and in the command palette as **All notes…**.

- The list shows every note of the repo, newest first. **Today** is always the first row, even before its file exists; choosing it creates it, exactly like the shortcut above.
- The search box is focused when the picker opens. Typing filters by date: `11-2`, `2026-11` and `24` all work. It does not search inside notes.
- `Up` and `Down` move the selection, `Enter` or a click opens the note, and `Esc` closes the picker.
- Opening a note opens it as a tab in the group you are working in, in edit mode. Picking a note that is already open switches it to edit mode and focuses it instead of opening a second copy.

## Changing the shortcuts

Both actions appear in **Settings → Keyboard Shortcuts** as **New note for today** and **All notes…**, so you can rebind or unbind them like any other action (see [Settings](settings.md#keyboard-shortcuts)). The menus always show your current binding.

## Explorer cannot reach your notes from a worktree

The **Explorer** only shows the folder you are in. From a linked worktree, it cannot reach the main checkout's `.harnu/notes/`. Use the picker instead: it finds the notes of the whole repo from any worktree.

## Unsaved changes are never dropped silently

Saving is explicit: `Cmd/Ctrl+S`. There is no autosave. To make sure nothing is lost:

- **Closing a Markdown pane with unsaved edits** asks first. This applies to every Markdown pane, not only notes. The dialog offers **Save**, **Don't save** and **Cancel**. If the save fails, the pane stays open with your text. Reloading the file or following a link inside it keeps its existing non-blocking toast instead of a dialog.
- **Quitting Harnu** while any Markdown pane in any folder has unsaved edits shows a native prompt that names the files. Its buttons are **Cancel** and **Quit without saving**. It appears even if you turned off the confirm-on-quit setting, and it has no "Don't ask again" checkbox, because losing work is not a preference. If agents are also working, the same prompt lists them below the files, even with confirm-on-quit off, because quitting interrupts them too. See [Quitting Harnu](sessions.md#quitting-harnu).
- **Opening a fifth Markdown pane** recycles the oldest pane that has no unsaved edits. A pane with unsaved edits is never recycled; a new tab opens instead.

## What is not there yet

- No autosave.
- No search inside notes, only by date.
- No delete or rename from the picker.
- No notes shared across repos.
- Agents have no dedicated notes command. A session can open a note like any other file once its folder is one Harnu knows.
