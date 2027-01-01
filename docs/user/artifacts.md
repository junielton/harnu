# Artifacts: who opened what

A session can put things on your screen for you to read or answer: a doc, an image, a canvas, a browser page, a guided walk. Harnu shows which session each one belongs to, so you never answer the wrong one.

A tab you opened yourself shows none of this.

## The icon in the pane's bar

Every doc, image, canvas, browser and walk that a session opened has one small icon at the right end of its bar. Its colour and shape say how it relates to the session you have selected:

| Icon                         | It means                                     |
| ---------------------------- | -------------------------------------------- |
| Layers, in the accent colour | It belongs to the session you have selected  |
| Layers, on a filled square   | It belongs to another session                |
| Question mark, grey          | An agent opened it, but Harnu cannot say who |

Hover it to read the session's name and state. Click it (or press `Enter` on it) to go to that session: a resting session wakes, and a closed one is opened again. When a session with nothing running, resting or closed, cannot be resumed, Harnu says so and starts nothing.

In a browser pane this is also the icon that shows the agent is connected, and **Disconnect** stays beside it.

## The seal on the terminal

A small seal floats at the top right of a session's terminal. The number is how many artifacts that session has open, across all your folders. When the session has none open but the project has recorded some, the seal stays without a number. It is not there when neither has any. The seal never changes the size of the terminal, and it lets the pointer through while you select text.

While another session's artifact is on screen, the seal of the session you have selected turns to the warning colour, and the list it opens has a **Go to** row for that session. The owner's tab gets the same mark.

## The index: everything your sessions showed you

Click the seal to open the index. `Tab` stays inside it while it is open, and `Esc` closes it and hands the keyboard back to the terminal.

- **Session** lists what this session delivered: **Open** first, one row for each tab the seal counts, then **Earlier**. The index always opens here.
- **Project** lists what every session of the project delivered, grouped by session or by day. A session's name in a group header takes you to it. Anything with no known session is under **Origin unknown**.
- The search matches names and file names. The kind buttons (Docs, Pages, Canvas, Walks, Images) narrow either list. If the session has no match, the index offers the same search in the project.

The dot at the start of a row says how it stands:

| Dot    | It means                      |
| ------ | ----------------------------- |
| Accent | New: you have not seen it yet |
| Green  | Open in a tab, and seen       |
| None   | Closed, and seen              |

Click a row, or press `Enter` on it, to open it. An open artifact comes to the front; a closed one opens again beside the terminal, owned by the same session, so an answer you give in it goes where it would have gone before. Harnu opens the original file while it exists, and the kept copy once the file or its worktree is gone. A row with a box icon is one whose worktree was removed. An external site is listed only while its tab is open.

The `⋮` button on a row (or a right-click) has:

- **Show in files** and **Copy path**, for the file that would open.
- **Remove**, which moves Harnu's kept copy and record to the system trash and closes the tab. Your original file and a walk's history stay where they are. If the tab has unsaved edits, Harnu asks first.

Arrows move through the rows, typing goes to the search, and `→` reaches a row's `⋮` button.

A file a session saves that is too large for a tab to show (over 2 MB, or 8 MB for an HTML page) is listed without opening one, and **Show in files** on its row takes you to it.

## The preview

The button at the top right of the index, or `Alt+P`, shows a preview of the row you point at or move to with the arrows, without opening it. It is off until you turn it on, and Harnu remembers your choice. `Alt+P` works only while the index has the keyboard.

The preview sits to the left of the list. When there is not enough room there (a terminal near the left edge of a narrow window), it docks under the list and the list gets shorter.

| Kind   | What it shows                                                 |
| ------ | ------------------------------------------------------------- |
| Doc    | The start of the document, formatted if it is Markdown        |
| Image  | The image                                                     |
| Canvas | A still picture of the board, drawn when it was last recorded |
| Page   | A still picture, not the live page                            |
| Walk   | How many checks are done, and the checks                      |

An empty document, or a picture that cannot be read, says there is no preview. In a document, a picture that is remote or missing shows its description instead.

A page gets its picture when a tab has loaded it. Until then, and for an external site, the preview says there is none; open the row to see it. A preview never marks anything as seen.

## Where artifacts are kept

Each repository has one store, `.harnu/artifacts/` in its main checkout. All its worktrees share it, git ignores it, and it stays on your machine. Every artifact has its own folder there with a small record (title, kind, the session it belongs to, how many times it was saved) and, when Harnu keeps a copy, the files.

An artifact gets there when a session saves it with `save_artifact`, draws a canvas, opens a walk or a page panel, or opens a file from a data folder (`.harnu/…`). The copy survives your deleting the original file or removing the worktree. **Remove** in the index moves that artifact's folder to the system trash; your own file stays. Deleting the repository, or its `.harnu/` folder, deletes the store with it.

See [what a session can keep](agent-control.md#saving-something-as-an-artifact) for the limits and what is never copied.

## Keep artifacts local

Harnu's artifacts are saved on your machine. Your agent's own client may also be able to publish a page to its cloud: Claude Code can, to claude.ai. To stop that for a project, right-click its folder and choose **Agent access ▸ Keep artifacts local**. The row then reads **Stop keeping artifacts local**.

It applies to the whole repository: the main checkout, every worktree that exists, and every worktree Harnu creates afterwards. A shelved worktree gets it too when Harnu brings it back. Outside git it applies to that folder. Harnu writes into `.claude/settings.local.json` in each of them:

- `"enableArtifact": false`, which turns the built-in publishing tool off;
- the deny rule `Artifact`, for an older Claude Code that does not know that setting;
- the deny rule `mcp__claude-artifacts`, the whole `claude-artifacts` server.

**One exception:** in a repository made with `git --separate-git-dir`, Harnu may not find the main checkout from a worktree, so the option is not reliable there. Turn it on and off from the main checkout, and check each worktree's own `.claude/settings.local.json`.

**What it stops.** Publishing through those two, and, as the price of denying the whole server, reading a claude.ai artifact through it while the option is on.

**What it does not stop.** Another connector, a browser or a shell command can still send a file out. This is not a network block.

**Your settings are kept.** Every other key and rule stays, in order. Turning it off removes exactly those three values, so an identical rule you wrote by hand goes with them. If any of those files does not parse, or is a link that leads somewhere else, nothing is written anywhere and a message names the file. If a write fails partway, the message names the checkouts it did not reach.

**When the row reads off again.** The state is read from the files each time you open the menu, and it is "on" only while every checkout has all three. A worktree made outside Harnu starts without them: turn the option on again to complete it. A bare repository with no worktree yet has no checkout to protect: nothing is written. If Harnu cannot write them into a new worktree, the worktree is still created, with a warning.

**Git stays quiet.** If your repository neither ignores nor tracks `.claude/settings.local.json`, Harnu adds it to the repository's local exclude file (`.git/info/exclude`) before writing it, so no worktree looks changed because of it. Your `.gitignore` is never touched, and turning the option off leaves that line. If your repository tracks the file, the option shows as a change to commit or discard.

## Where your answer goes

An answer you give in an artifact (a lesson's result, a page's button, a comment, a walk answer) goes to the session that owns it, waking it if it is resting. A lesson that names a session at the top of its file goes to that one.

If that session is gone or cannot be resumed, your answer is **not** sent to another one:

- a lesson keeps your grade on the page and offers **Copy result**;
- a comment is copied to your clipboard;
- a walk answer waits in the walk until a session can take it;
- a page's button shows a notice that the event was not delivered.

Only a tab with no known owner sends its answer to the selected session.
