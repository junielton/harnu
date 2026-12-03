# Sessions

A session is one Claude Code conversation, backed by a real `claude` process and its transcript on disk. This page covers starting, resuming, and forking sessions, the terminal pane they run in, splitting your view, and the shortcuts that make moving between them fast.

## New, resume, and fork

There are three ways a session comes into existence, and they behave differently:

- **New session** — **New session** in a checkout's right-click menu (or `Cmd/Ctrl+N`) starts a brand-new `claude` process in that folder with no history. Only one "new session in progress" placeholder is allowed per folder at a time.
- **Resume** — clicking any past session row spawns `claude --resume <id>` in its original working directory, restoring the full conversation from the on-disk transcript. This is what you're doing every time you click a session that already exists.
- **Fork** — right-click a session and choose **Fork** to spawn `claude --resume <id> --fork-session`. This loads the source session's entire history but immediately diverges into a new, independent session id — the original is untouched. Unlike New session, forking doesn't dedupe, so you can stack as many forks off one session as you want. You can't fork a session that hasn't started yet (a still-booting "new session" placeholder).

Every session row carries a status dot so you can tell what's going on without opening it: **green** (pulsing) means Claude is actively working, **amber** means it's waiting on you (a question, or an approval), **red** means it failed or has gone quiet mid-task ("stuck"), **gray** is idle, and a **checkmark** means it finished. A session that's been quiet a while may also get parked to reclaim memory — see "Hibernated sessions" below.

A session whose own turn has ended but whose background **subagent** is still running keeps the green "working" dot until the last subagent finishes (once the Harnu mod's task state switch is on; see [Troubleshooting](troubleshooting.md#a-sessions-dot-stays-working-or-needs-input-after-it-stopped)). Background shell commands and monitors do not hold it.

## Session rows

A session row in the sidebar reads, left to right: its status dot, its title, then at the right edge anything that needs saying.

- **No age, context or branch** on the row: hover it and the preview shows them.
- **Mission chip.** The session leading a mission shows **⚠ n**, the number of things that mission is waiting on you for. Hover the row to read the mission's progress and that count, for example **2/5 · ⚠ 7**, drawn over the end of the title; the tooltip says it in words.
- **Orchestrator crown**, in its own place at the far right.
- **Subagents and teammates.** A count chip appears on hover; click it to list or hide them under the session.

Hover a sidebar row, select a session, or move to a row with the keyboard and its label brightens. A bar on the left marks the row, with an accent colour for selection and a thicker bar for keyboard focus. The row has no highlight box.

**The bar down a checkout** says something is happening in it, even while its sessions are folded. It runs along the left edge of the checkout row and its sessions:

| Bar       | Meaning                                                |
| --------- | ------------------------------------------------------ |
| Dim green | an agent is working there (a stuck session counts too) |
| Amber     | a session there needs you                              |
| Red       | a session there failed                                 |
| none      | everything there is idle or done                       |

Amber wins over red, and red wins over green. Hovering the checkout row of a marked checkout widens the bar and shows its colour at full strength; keyboard focus draws the usual focus bar. A screen reader reads the state with the branch name, and the session count while the checkout is folded. Folder headers have no bar (their ring says it), and a folder that is not a git repository has no checkout row, so no bar either.

## The terminal pane

Each session's terminal is a real xterm.js terminal, not a log viewer — it behaves like the terminal you already know:

- **Scrollback** holds the last 10,000 lines.
- URLs in the output are clickable links.
- Terminal graphics (Sixel / iTerm inline images, e.g. from tools that render charts or screenshots to the terminal) render inline.
- Drag a file or folder from your OS file manager onto the terminal to insert its absolute path at the cursor — handy for pointing Claude at something without typing the path.
- Copy/paste, font size, and line editing have their own shortcuts — see [Terminal shortcuts](#terminal-shortcuts) below.

Switching away from a session doesn't stop it. Claude keeps working, output keeps streaming, and scrollback keeps filling in the background — switching tabs only detaches the view, it never tears down the process. The terminal (and any background process it's running, like a dev server) only actually stops if you explicitly restart or delete the session, or quit Harnu.

### Quitting Harnu

Quitting stops every terminal, so a session that is mid-turn loses that turn. When you close the window (the X button) or quit (Ctrl+Q, the app menu) while at least one session is **working**, Harnu first shows a native prompt like "2 agents are still working". It lists the sessions by name (up to five, then "and N more") and says that quitting interrupts them.

- **Cancel** (the default) keeps Harnu, the window and every terminal exactly as they were.
- **Quit anyway** quits normally.
- **Don't ask again** (a checkbox) stops the prompt from appearing on later quits. Turn it back on in [Settings → General → Quitting](settings.md#quitting).

Only sessions that are actively working count. Idle, parked (hibernated), finished and errored sessions never trigger the prompt, so quitting with nothing running is instant.

**Unsaved files.** If any Markdown pane (a [quick note](notes.md) or any other Markdown file) has unsaved edits, Harnu always asks before quitting, even if you turned confirm-on-quit off. The prompt names the files, then lists any working agents below them, since quitting interrupts those too. Its buttons are **Cancel** (the default) and **Quit without saving**, and it has no **Don't ask again** checkbox: losing work is not a preference. See [Quick notes](notes.md) for how unsaved edits are protected. The prompt also stays out of the way of an update restart ("Restart now") and of a system shutdown or logout. It is a native dialog, so it appears even if Harnu's window has stopped responding.

### Pasted screenshots

When you paste a screenshot into a session, Claude Code saves it into a hidden per-session cache (the system temp folder for current Claude Code versions, `~/.claude/image-cache/` for older ones — Harnu reads both). Harnu surfaces that cache as a small `🖼 N` pill in the footer — it only appears when the session actually has images, and the count updates live, so pasting a screenshot into the session you're looking at makes the pill react without switching away and back. When a new screenshot lands, the pill gives a brief pop so you notice it registered; it stays quiet when you merely switch to a session that already has images, and on the very first image (the pill fading in is signal enough).

Click the pill for a grid of the session's screenshots, newest first. Hovering a thumbnail offers four actions — **Open** (in your OS image viewer), **Reveal in folder**, **Copy** (to the clipboard), and **Re-attach** (writes the image's path back into the running session so Claude picks it up again as an attachment; it needs a live session, so it's greyed out otherwise).

Clicking the thumbnail itself opens the image full size, filling the window. From there you can step through the session's screenshots with the on-screen arrows or the `←` / `→` keys (they wrap around), jump straight to any image from the strip along the bottom, and use those same four actions on whichever image you're looking at. `Esc`, a click on the dark backdrop, the close button, or Re-attach all take you back to the plain footer.

This gallery is **read-only and temporary**: Harnu only shows what's on disk right now and never writes to either cache, so images disappear when Claude Code prunes the session. If you want to keep one, use **Reveal in folder** or **Copy**.

### Links shelf

The links you and Claude trade in a long session — the task, the pull request Claude opened, the Figma frame, the doc you pasted — scroll away inside the conversation. Harnu collects them in a small `🔗 N` pill in the footer, right of the `🖼 N` one. Like the screenshots pill it only appears when the session you're looking at has something to show, and the count follows the conversation: paste a URL (or let Claude mention one) and the pill reacts within a few seconds, without switching away and back.

Click the pill for the list, newest first. Each row is named from the link itself, with no lookup: a GitHub pull request or issue reads `owner/repo #183`, a ClickUp task reads `Task <id>`, a Figma link shows the file name and the frame (`node 812-4410`), and any other page shows its address without the query string. A small chip says who wrote it (**you** or **agent**), and the time sits on the right. Only what is written in the conversation counts — a URL that merely appeared in a command's output, a fetched page or a log is left out, so the list stays about the links you actually exchanged.

Each row always shows the sentence the link came from, on one line under the label. Hover a row, or Tab onto it, to swap the time for three actions (the row never changes size): **Open** (in your default browser), **Copy** (to the clipboard, with a "Link copied" toast), and **Reference** (types the link into the session's prompt so you can build on it — it doesn't press Enter, so you review the line and send it yourself; it needs a running session, so it's greyed out with the reason otherwise).

The **Session · Folder** toggle in the popover header widens the list from this session to every session in the folder, grouped under each session's name, newest session first. `Esc` or a click outside closes it, and opening it closes the other footer popovers (and vice versa).

The shelf is **read-only and derived**: Harnu reads the session's transcript each time you look, keeps nothing of its own, and never opens a link to find out what it is — if a session is deleted, its links go with it.

### Hibernated sessions

Harnu caps how many `claude` processes it keeps alive at once (each one holds real memory). When a session has been idle for a while and you're over that cap, Harnu quietly kills its process to free memory — this is called **hibernating** a session. Nothing is lost: the conversation is intact on disk, and clicking the session's row respawns it exactly like a normal resume. A hibernated session just briefly shows no live status until you reopen it.

A session that is on screen is never hibernated: the one in the main pane and every session in a side pane, even one collapsed under a maximized neighbour.

### Sessions you can see

While Harnu's window has the focus, a session you can see (the main pane's, or one in a side pane, with nothing over it) counts as one you are looking at: it is marked as seen, it sends no notification (not even a toast), it is not read aloud and it is not listed in **Return here**. As soon as something covers it (a takeover such as Cleanup, a maximized or expanded pane) or you switch away from Harnu, it notifies again like any other session.

### Cloud sessions and "Resume anyway"

Some sessions have no conversation on your disk to resume — their transcript lives on claude.ai (a Remote Control / cloud session). Selecting one shows a quiet **"This session lives in the cloud"** panel instead of a terminal, because running `claude --resume` on it would only print "No conversation found".

Harnu only shows that panel when it is sure: the transcript must hold no conversation, be linked to claude.ai, and have been left untouched for over a minute. A session you have just opened in Harnu never lands there — its terminal is alive, and a brand-new transcript that simply hasn't recorded your first prompt yet is treated as a normal session.

If the panel ever shows for a session you want to open, press **Resume anyway**. The terminal opens and runs `claude --resume` regardless, so you see exactly what Claude Code says — including its error, if there is one. The choice lasts until you quit Harnu. If the transcript later gains a conversation, the panel gives way to the terminal on its own.

## Needs attention

When a session needs your input or has failed, it is listed in **Needs attention**, pinned between the sidebar toolbar and the folder list, so it never scrolls away. It collects these from every folder, whatever the list below is showing or the filter says. Sessions waiting for input come first, then failed ones; inside each group the newest session is on top, and activity never moves a row.

Each row is one line: a state ring, the session's name and its folder. Hover it to see why it is there (the pending command, what it was doing, or what failed). Click it to jump to the session; its folder and checkout open. The list shows up to six rows and scrolls beyond that. Click the heading to fold it; Harnu remembers. When nothing needs you the whole block is gone.

A session that is merely stuck (working but quiet) is not listed; its dot in the tree says so.

## The Fleet

The **Fleet** icon (a stack of layers) at the right of the footer shows the state of every session you have running, from every folder. It has no number. Its colour is the most urgent thing happening: **amber** when a session needs you, **red** when one failed or has gone quiet for three minutes ("stuck"), **green** while agents work, gray when only finished sessions or nothing is left. Hover it for the counts in words, for example "Fleet: 2 need you, 1 failed, 8 working".

Click the icon to open the Fleet panel above the footer. It floats over the right end of the window and takes no room from your panes.

- Sessions that **need you**, **failed** or are **stuck** are cards: the name, how long it has been in that state, what it waits on (the whole pending command, the question, or the failure) and its folder. While Harnu holds the session's approval request, **Allow** and **Deny** sit on the card; once the request is answered (here, in the terminal or in Needs you) or times out, the buttons go away.
- **Working** and **done** sessions are one line each. After four lines the rest fold into one line such as "4 more working · 2 done"; click it to see them all.
- Archived and idle sessions are not listed, and the sidebar's filter does not change the list.
- Click a card or a line to open that session; the panel closes.

The arrow button in the panel's header turns the order around (newest first or oldest first), inside each state only: sessions that need you always come first and finished ones last. The filter button lets you hide whole states from the list, with each state's count beside its switch. The filter changes the list only: the icon's colour and its counts still see everything, and if it hides a session that needs you, failed or is stuck, the panel says "1 hidden by the filter" with **Show all**. Harnu remembers the order and the filter, including the choices you made in the old Fleet rail.

The panel also **opens by itself** when a session you cannot see stops: it starts to need you, fails or gets stuck. "Cannot see" means its tab is not on screen, something covers it (Cleanup, the Scheduler or another full-area view), or the Harnu window is not focused. It opens within about two seconds, wherever you are in Harnu, even if the filter hides that state. It does not open for sessions that were already waiting when Harnu started (the icon's colour shows them), and a session that flickers between states opens it only once. A new question, request or failure always opens it, even from a session you just answered and even in the first seconds after Harnu starts. When it opens for a stop, that stop's "Needs your input" or "Failed" toast goes away; the Activity bell keeps the row. Opening by itself never moves your keyboard: what you are typing in a terminal, an editor or a dialog keeps going there.

Over a browser page, the page turns into a still picture while the panel covers it, and keys you type meanwhile are dropped: they never land anywhere else. Click the page to close the panel: the page gets your keyboard back as soon as it is live again, and until then your keys are dropped too. Click anywhere else instead and the keyboard goes where you clicked.

The panel closes with its `x`, with the Fleet icon, with `Esc` while you are in it, when you open a session, or when you click a browser page it covers. A click elsewhere does not close it, and other footer popovers open on top of it. Once you close it, it stays closed until a session stops again; if it opened by itself, it also closes when nothing needs you anymore. While it is open it never gets shorter, so what is under your pointer does not move.

## Return here: sessions waiting on you

**Return here** is a section at the bottom of the sidebar, above **Add folder** and under **Needs you** (see [Approvals](approval-inbox.md)). It shows only when it has something, and it starts folded: one line with the count and how long the oldest has been waiting. Click it to open it. It is global: a question from one project is never hidden while you are working in another. It works the same with Floating panels on or off.

With [Your move](settings.md#your-move) set to **Off** or **Observe**, it lists the sessions you probably forgot: waiting for input and not looked at for about ten minutes. With **Live**, it lists **cards** instead, one for each thing only you can unblock, oldest first. The heading shows how many there are and how long the oldest has been waiting. Open, the section grows to about 380 pixels (or 45% of the window height, whichever is smaller) and the cards scroll inside it; the heading stays in place.

The section shows the first 25 cards. When more are waiting, a **Show 25 more · 1,569 not shown** button at the end of the list adds the next 25, in the same order, and the heading still counts every open card. A card's clock counts seconds during its first minute and minutes after that (`02m`, `1h 02m`, `2d 03h 04m`).

Each card shows its kind (Decide, Go / no-go, Provide, Do or Check), the project and session it comes from, a clock that counts up from the moment it was filed, and what is being asked. Click the card to expand it: you then see the context, what it blocks, and its buttons.

- **Decide** cards have one button per option, the one the session recommended first and marked. **Go / no-go** has Go and No-go. **Do** has Done, and Open link when the card carries a web link. **Check** has Looks right and Something's wrong. **Provide** has only Open session: Harnu never takes a secret through a card.
- **Open session** is on every card and takes you to the session. Opening the session does not close the card.
- Cards that come from a mission also have **Open mission**. A card for a session that stopped on an error, or that Harnu could not check, has only Open session.
- For now the answer buttons take you to the session instead of answering for you. Answering from the card comes in a later release.
- Every card also has two exits that tell the session nothing: **Not for me** (a false alarm) and **Already handled** (it was real, but someone else dealt with it or it no longer matters). Harnu keeps them as separate labels.

There is no × on a card. A card leaves the section when you use one of the exits, or when the thing it was about is resolved: you answered in the session, a mission stopped owing it, or you archived the session or removed its folder. Harnu also closes cards you can no longer act on: older ones replaced once you replied in that session, ones untouched for 7 days, and ones whose folder or session is gone ([when a card closes by itself](settings.md#when-a-card-closes-by-itself)). For now the answer buttons only open the session and never close the card; answering from a card comes in a later release.

Everything a card says was written by a model, so Harnu shows it as plain text and only follows a link that starts with `http://` or `https://`.

## Jump from the transcript to a file

When Claude mentions a file — `src/main/pty.ts`, or `src/main/pty.ts:42` — you
can jump straight to it. Hold **Option** (**Alt** on Windows and Linux) or
**Ctrl** and the paths under your pointer become clickable; click one and Harnu
opens the **Browse files** pane, expands the folders down to that file,
highlights it, and opens it in a viewer pane. Clicking a folder this way reveals
and expands it instead. It works the same in the helper-pane terminals next to a
session. (On a Mac, Ctrl+click is the system right-click, so use Option there.)

Nothing underlines until you hold the modifier, so it stays out of your way while
you read. A path is only clickable when it actually exists inside the project
folder (anything under `.git` excluded). Gitignored paths count: Browse files
lists gitignored files and folders too, drawn faded so you can tell them from
the files git tracks, so a link to `node_modules/...` or a build output still
lands on its row. Links to web addresses behave as before. A bare filename with no folder in it
(just `pty.ts`) isn't clickable, because there's no way to tell which one it
means.

## The right-click menu

Right-click any session row for:

- **Rename**, **Fork**, **Restart session** (kills and respawns the same session in place), **Open in new tab** (resumes this session into a new split next to your current pane, without leaving the one you're on)
- Copy actions: session ID, transcript path, the `claude --resume` command, or a context digest
- Per-session toggles: **No flicker**, **Remote Control** (bridges the session to your phone), **Promote/Demote Orchestrator** (see below)
- **Archive** (reversible, just hides it from the default view) and **Delete** (destructive — asks for confirmation, removes the transcript from disk)

From the keyboard, `Shift+F10` opens the same menu for the row under the sidebar's keyboard cursor (or, with no cursor, the selected session; with no session, the active folder's menu), anchored at that row, with its first item focused — arrow keys and Enter take it from there. On a folder header it opens the folder's menu (with **Rename repo**, **Reset name** and **Clean up** for a repository); those three are also commands you can bind, see [Shortcuts](#shortcuts). On the idle-worktrees row it does nothing. On a Mac keyboard press `Fn+Shift+F10`, unless you set the F-keys to act as standard function keys.

`F2` renames a folder: with the keyboard cursor on a checkout row (or the header of a single folder) it opens **Rename folder** for that folder; with no cursor row, it renames the active folder. On a session row or a repository header it does nothing: rename a session with `Cmd/Ctrl+R`. On most Mac keyboards `F2` is the brightness key, so press `Fn+F2` unless you set the F-keys to act as standard function keys. (VS Code on macOS renames with Enter; in Harnu, Enter opens the cursor row, so rename stays on `F2` on every platform.)

### Promoting a session to Orchestrator

Any session can be promoted to **Orchestrator** from this menu. Promoting arms a guard that blocks the session from editing files directly outside its own memory/scratch area, and gives it a coordinator-focused system prompt — the idea being it plans and delegates work to other sessions or subagents instead of touching your code itself. A promoted session is marked with a badge on its row and a pill in the topbar. You always have to promote it manually from this menu to get the coordinator system prompt — but the guard half can also be armed live, mid-conversation, by a session Harnu spawned for agent work (on itself or on another such session); a session you opened by hand can't arm it on itself.

## Splits

The area to the right of your main terminal can hold a vertical stack of extra panes — a "split" — so you can keep a file, a shell, or another session visible alongside the one you're focused on. Panes you can open:

- A plain **shell** (Topbar's Terminal button)
- A **browser** (Topbar's Browser button, next to the Terminal button) — see [Browser pane](browser-pane.md)
- A **file browser** (Topbar's browse-files button), and clicking a file in it opens that file in a **Markdown viewer** pane. Every code block in that viewer has a hover-revealed copy button, and the pane's toolbar has a "Copy file" button that copies the whole raw file — no more hand-selecting text out of the pane
- A folder's **Project memory** pane (from the folder's right-click menu)
- Another session, resumed as its own pane (a session's **Open in new tab** action). It is the session itself, not a copy: it is parked, woken and messaged like any other, it is re-attached with its scrollback after a window reload, and selecting it in the sidebar moves the same running terminal into the main pane (the side pane stays empty until you select another session). Closing the pane only stops showing it; the session keeps running in the sidebar.

### Side by side or stacked

By default the split sits to the right of your main terminal (**side by side**). In a tall window you can put it **under** the terminal instead (**stacked**): the session is on top, the divider between them is horizontal, and the panes in the split sit left to right with a thin splitter between each pair.

- **Choose it** in Settings → Appearance → **Split layout**: **Auto** (the default), **Side by side** or **Stacked**.
- **Auto** stacks the split once the area is clearly taller than wide (about 5% taller) and goes back to side by side once it is clearly wider than tall. In between it keeps whatever it was doing, so a nearly square window does not flicker.
- **Switch quickly** with the layout button in the Topbar, right after the Browser button (it only shows while the folder has panes in the split). Each click cycles **Auto → Side by side → Stacked**. The icon shows the layout in use; it turns accent-coloured when you have pinned one instead of Auto. You can also bind **Cycle the split layout** to a shortcut in Settings → Keyboard Shortcuts (it has no default key).
- **Each layout keeps its own size** for each folder. Drag the divider in one layout and the other one is untouched; double-click the divider to reset the layout you are in.
- Maximize, close and dragging a pane's header work in both layouts. Stacked, a maximized pane takes the whole width and the others shrink to a thin strip.

Drag a pane's header to resize it. Split panes follow the same rule as the main terminal — a shell running in a split (say, `npm run dev`) keeps running in the background even if you switch to a different worktree or session. Every pane's header also has a maximize button: click it to grow that pane to fill the split while the others collapse to a thin header strip (still running in the background); click it again, or a different pane's maximize button, to restore or switch.

### Expanding a pane to the window

Maximize works inside the split. **Expand to window** goes one step further: the pane takes the whole working area, with only the Topbar and the footer left around it. Click the expand button in any pane's header (right before maximize). To leave, click the same button again, press `Esc`, or press `Cmd/Ctrl+Shift+M`. Inside a terminal `Esc` still belongs to the program running there (Claude Code cancels with it), so from a terminal use the button or `Cmd/Ctrl+Shift+M`.

- **What gets out of the way** is **Settings → Appearance → Layout → Expand hides**. **Everything** (the default) collapses the sidebar and the session. **Session only** collapses just the session and leaves the sidebar where it is. The other panes in the split collapse to nothing while one is expanded. The choice is remembered across restarts (it is saved in `settings.json` as `expandHides`).
- **Nothing restarts.** The pane is not moved or reloaded: a shell keeps its scrollback and its process, and a browser page stays loaded. The session terminal keeps its size while it is hidden, so it does not redraw when you come back.
- **It is not remembered.** Expanded is per folder, and switching to another folder or restarting puts the layout back to normal. Closing the expanded pane also leaves the expanded view. `F6` visits only the expanded pane.
- **The shortcut.** Bind **Expand the focused pane to the window** in Settings → Keyboard Shortcuts to toggle it from the keyboard for any focused pane; it has no default key, because `Cmd/Ctrl+Shift+M` stays maximize (and exits the expanded view).
- **Motion.** Maximize, expand, collapsing the sidebar and switching the split layout now animate for about a fifth of a second instead of snapping; dragging a divider never does. A browser pane shows a still picture of its page while the layout moves and goes live again right after. With **Reduce motion** on in your operating system, everything snaps as before.

### Tucking the session away

Want the whole window for the split, say a guided walk next to a browser pane on a CMS? Drag the divider between the session and the split **past its 40% limit** and the session tucks away.

- **Pull, and it resists.** The divider stops at the 40% limit. Keep pulling about 80 pixels further and it **arms**: the divider turns accent-coloured, the session dims, and a hint says **Release to tuck the session away**, with a dashed line marking where the limit is. Let go while it is armed and the session tucks away; let go earlier and it springs back to the limit. It works the same side by side (you drag left) and stacked (you drag up).
- **The split takes the whole area.** The session keeps running underneath, its terminal is not resized or redrawn, and its scrollback is intact when you bring it back. While the session is tucked the panes of the split sit **side by side**, whichever layout you use; they go back to their usual arrangement when the session returns.
- **A thin strip stays behind.** Where the session was, a narrow strip (on the left edge, or along the top when stacked) shows the session's state dot. Point at it and it widens a little and tells you the session's name, what it is doing and **Click or drag to bring it back**, plus the shortcut. When the session **needs you** (an approval, a question) the strip turns amber, the dot blinks and a **Needs you** tag appears. Harnu never opens the session by itself for that: the strip and **Needs you** carry the message.
- **With Floating panels on** (Settings → Appearance), the strip is its own small panel: a thin 4px rounded bar that keeps the same gap to the sidebar and to the split as every other panel. The bar's colour is the session's state (grey when idle, green while it works, red when it failed) and turns amber and blinks when the session needs you; the **Needs you** tag is left out because it would not fit, so rely on the colour and on the hover note. The bar widens a little when you point at it, and the area you can click is as wide as the classic strip's.
- **Bring it back.** Click the strip, or focus it with `Tab` and press `Enter` or `Space`: the session returns at exactly its 40% size. Or press the strip and drag it out: the session returns and follows your pointer (between 40% and 80%). `Cmd/Ctrl+Shift+J` and **Tuck the session away or bring it back** in the command palette (rebind it in Settings → Keyboard Shortcuts) tuck the session and bring it back from the keyboard. Closing the last pane of the split also brings the session back, so you are never left with an empty window.
- **Per folder, not remembered.** Tucked belongs to the folder you tucked it in: switching to another folder shows that folder's session as usual, and a restart starts with the session shown. It does not get in the way of maximize or expand to window: while a pane is expanded the strip hides with the session, and when you leave the expanded view the session is still tucked. While a pane is expanded the shortcut only leaves the expanded view, like `Cmd/Ctrl+Shift+M`.

### Moving between panes from the keyboard

- `F6` moves focus to the next pane: the main terminal, then each split pane from top to bottom, then back to the main terminal. `Shift+F6` goes the other way. Both work while a terminal has focus, so the program running there no longer receives `F6`. A collapsed split, and the panes hidden behind a maximized one, are skipped; when a view such as the Roadmap covers the main terminal, only the split panes are visited. With a dialog, the command palette or a menu open, they do nothing. On most Mac keyboards press `Fn+F6` and `Fn+Shift+F6`.
- A Markdown, Memory, file-browser or canvas pane brightens its header text while it has focus. Terminal panes don't: their cursor already tells you.
- `Cmd/Ctrl+Shift+M` maximizes the focused split pane, or restores it if it's already maximized. With no split pane focused, it restores whichever pane is maximized.
- **Close the focused pane** has no shortcut out of the box (command id `pane.close`). Once you bind one, it closes the pane that has focus exactly like its header's close button: a Markdown or canvas pane with unsaved changes still asks before discarding them. Focus then moves to the next pane.

### The terminal toggle

**Toggle the terminal pane** (command id `terminal.toggle`) has no shortcut out of the box. Once you bind one, each press does one of three things in the current folder:

1. No shell pane in the split → it opens one.
2. A shell pane exists but doesn't have focus → it shows the split (if you had collapsed it), restores a maximized pane so the shell is visible, and focuses the shell. If a view such as Cleanup or the usage overview covers the screen, it closes that view first; the Roadmap and Review stay open, since the split sits beside them.
3. The shell pane already has focus → it collapses the whole split panel and puts focus back on the main terminal.

It always reuses the first shell pane in the split. Split → **New shell** still adds another shell every time. A terminal an agent opened is never taken by the toggle (you can still reach it with F6): if the only shells in the split belong to agents, the toggle opens a new one for you.

The toggle's chord is taken from every terminal before the program sees it, so it works from inside the shell pane (that's how the third press collapses it). That also means the chord never reaches any program running in a terminal. **Pick a chord no terminal program needs:**

- **Don't bind `Ctrl+J`.** `Ctrl+J` is LF, the line-feed character. In Claude Code it inserts a newline; in bash and zsh it runs the command, like Enter; in vim's insert mode it starts a new line. Bound to the toggle, it stops doing all of that in every terminal. (`Shift+Enter` still sends a newline to Claude Code.) The same goes for `Cmd+J` on Linux and Windows, where `Cmd` means `Ctrl`.
- **``Ctrl+` ``** (Control and the backquote key) is safe on every platform: terminals send nothing for it. Harnu matches the physical key, so on a non-US layout it's the key where the backquote sits on a US keyboard, left of `1`. In `keybindings.json` write it as ``"key": "Ctrl+`"`` — Control, also on a Mac. Don't write ``Cmd+` ``: on macOS, ``⌘` `` moves focus to your next window and never reaches Harnu.
- On macOS, `Cmd+J` is also safe: terminals ignore `⌘J`.

## The command palette

`Cmd/Ctrl+K` opens a spotlight-style search over your recent sessions, folders, and every action Harnu has a command for. It's the fastest way to jump around once you have more than a couple of folders pinned. Empty, it shows your most recent sessions, a short list of everyday actions (new session, add folder, resume your last session, open or fold Needs you, open approvals), then your folders and sessions. As you type it fuzzy-matches folders by name, sessions by their summary or first prompt, and actions by name — every action listed in Settings → Keyboard Shortcuts, including the ones with no shortcut yet (type "rename", "fork", "close the open view"). An action only appears when it can run right now: "Restart the session" needs a selected session, "Close the open view" needs an open view. Each action row shows its shortcut on the right, and follows your rebinds. Choosing an action runs exactly what its shortcut or menu item runs. Most actions work on the selected session or the active folder; a few follow the sidebar's keyboard cursor first, just like their shortcut: "Rename the folder…" renames the folder row the cursor is on, "Open the session to the side" opens the session row the cursor is on, and the repo-group actions ("Rename group", "Reset name (group)", "Cleanup… (repo)") work on the group row the cursor is on. With the cursor on no such row, they fall back to the active folder, the selected session, or the active folder's group. A few actions are never listed: opening the palette itself, the sidebar's arrow-key cursor, the keyboard context menu (`Shift+F10`), the pane actions that act on whichever pane has focus (`F6`, `Shift+F6`, maximize and close the focused pane), since the palette holds focus while it is open, and the app commands the system handles itself (reload, developer tools, quit, full screen). Arrow keys move the selection, Enter activates it, Esc closes it.

## Going back and forward

Harnu remembers the sessions you viewed, like a browser's history. Press the mouse's **back** side button, or `Alt+←` (`Cmd+[` on macOS), to return to the session you were just in; the **forward** side button, or `Alt+→` (`Cmd+]` on macOS), goes the other way after a Back. It works whether or not the terminal has focus, and the side-button clicks never reach the running program. Both keys can be rebound (command ids `nav.back` and `nav.forward`); whatever chord they hold gets the same treatment.

- Opening a session after going back clears the forward history, exactly like following a new link in a browser.
- Only sessions are in the history. If you're on a folder's Folder View or a takeover (Board, PR Stack, Cleanup, Usage Dashboard, System Monitor), the first Back takes you to the session you left.
- Sessions you closed or deleted are skipped. At either end, the key or button simply does nothing.
- A parked (hibernated) session resumes when you land on it, like clicking its row.
- Nothing navigates while a dialog or the command palette is open.
- The history lives in memory: it holds your last 50 sessions and starts empty after a restart.

> **Trade-off:** the Back / Forward chords are taken from the terminal before it sees them, so `Alt+←` / `Alt+→` no longer reach the program running there (where they would jump a word left/right). `Ctrl+←` / `Ctrl+→` usually do the same word jump and are unaffected. Settings → Keyboard Shortcuts says so under the two rows ("Taken from the terminal: …"). On Linux and Windows the Alt release does not open the menu bar.
>
> **Only verified on Linux.** macOS and Windows haven't been tested live yet. On Windows, a mouse driver that sends the side buttons only as system "browser back/forward" commands won't navigate (the keyboard still will); on macOS, a mouse whose side buttons aren't exposed as standard back/forward buttons relies on its vendor tool mapping them to `Cmd+[` / `Cmd+]`.

## Shortcuts

Harnu shows each shortcut in your platform's notation — `⌘⇧P` on macOS,
`Ctrl+Shift+P` on Linux and Windows. `Cmd` and `Ctrl` are the same key here:
a binding written as `Cmd+K` is `⌘K` on a Mac and `Ctrl+K` elsewhere.

| Shortcut           | Action                                                                          |
| ------------------ | ------------------------------------------------------------------------------- |
| `Cmd/Ctrl+N`       | New session                                                                     |
| `Cmd/Ctrl+K`       | Open command palette                                                            |
| `Cmd/Ctrl+O`       | Add folder                                                                      |
| `Cmd/Ctrl+,`       | Open Settings                                                                   |
| `Cmd/Ctrl+Alt+S`   | Open Settings on the Keyboard Shortcuts tab                                     |
| `Esc`              | Close the open view (Roadmap, PR Stack, Cleanup, …) — one layer at a time       |
| `Cmd/Ctrl+R`       | Rename the selected session                                                     |
| `Cmd/Ctrl+Shift+R` | Resume your most-recently-modified session                                      |
| `Cmd/Ctrl+W`       | Close/deselect the current session tab                                          |
| `Cmd/Ctrl+B`       | Toggle the left sidebar                                                         |
| `Cmd/Ctrl+Alt+B`   | Toggle the right split panel                                                    |
| `Cmd/Ctrl+Shift+A` | Open the sidebar's Needs you section; again to fold it                          |
| `Cmd/Ctrl+Shift+D` | Review the active folder's branch                                               |
| `Cmd/Ctrl+Shift+P` | Switch project (currently opens the command palette)                            |
| `Cmd/Ctrl+Shift+F` | Jump to a folder or session (press again to close)                              |
| `Cmd/Ctrl+Enter`   | Open the cursor session (or the selected one) in a split beside the current one |
| `Shift+F10`        | Open the right-click menu for the cursor row (`Fn+Shift+F10` on a Mac)          |
| `F2`               | Rename the cursor folder row, or the active folder (`Fn+F2` on a Mac)           |
| `F6` / `Shift+F6`  | Focus the next / previous pane, even from a terminal (`Fn+F6` on a Mac)         |
| `Cmd/Ctrl+Shift+M` | Maximize or restore the focused split pane (leaves an expanded pane)            |
| _(unbound)_        | Expand the focused split pane to the window (bind it in Keyboard Shortcuts)     |
| _(unbound)_        | Cycle the split layout (bind **Cycle the split layout** in Keyboard Shortcuts)  |
| `Cmd/Ctrl+Shift+J` | Tuck the session away, or bring it back                                         |
| `Alt+←` / `Cmd+[`  | Back to the previous session you viewed                                         |
| `Alt+→` / `Cmd+]`  | Forward again after going back                                                  |
| Arrow keys / Enter | Move and activate the keyboard cursor in the sidebar                            |

The Topbar's folder actions — roadmap board, PR Stack, open in file manager,
open in your [editor](settings.md#editor), pull requests on GitHub, Browse files, and open a terminal —
have no shortcut out of the box, and neither does the usage overview, but you
can give each one a chord (see
[Customizing shortcuts](#customizing-shortcuts)). They're also in the native
**Folder** menu, so a chord you bind works even while the terminal has focus.

Every item of the session right-click menu, closing a folder terminal, the
new-session command for the active folder, and the sidebar header's
buttons (rescan, collapse levels, hidden folders) can be given a
shortcut too; none has one out of the box. Their command ids are
`session.newInFolder`, `session.fork`, `session.restart`, `session.copyId`,
`session.copyTranscriptPath`, `session.copyResumeCommand`,
`session.copyContextDigest`, `session.toggleNoFlicker`, `session.toggleArchived`,
`session.delete`, `session.retryBoot`, `session.dismiss`, `session.closeTerminal`,
`sidebar.rescan`, `sidebar.toggleCollapseAll` and `sidebar.hiddenFolders`. A session action works on the **selected** session and
only when the right-click menu would offer it there (no Fork on a session that is
still starting, for example). Remote Control and Promote to Orchestrator stay
click-only on purpose: they show a disclosure you should read first.

The folder right-click menu works the same way. Its items, including **Show
older** / **Show archived** and the repository entries on a folder header, have
these command ids, all without a shortcut except `folder.rename` (`F2`):
`folder.rename`, `folder.newFolderTerminal`, `folder.toggleBranchAlias`,
`folder.bootOptions`, `folder.projectMemory`, `folder.memoryLocation`,
`folder.newSubfolder`, `folder.openSubfolder`, `folder.newWorktree`,
`folder.worktreeMd`, `folder.askAgentWorktreeMd`, `folder.toggleIntercept`,
`folder.toggleAutoOrganize`, `folder.toggleOrchestratorDefault`,
`folder.toggleHidden`, `folder.removeWorktree`, `folder.toggleOlder`,
`folder.toggleArchived`, `repoGroup.rename`, `repoGroup.resetName` and
`repoGroup.cleanup`. A folder action works on the **active** folder (only
`folder.rename` follows the keyboard cursor first) and only when the menu would
offer it there — New worktree only in a git repo, Remove worktree only on a
linked worktree, which still asks before removing anything. A repository action
works on the header under the keyboard cursor, or else the repository the active
folder belongs to. Blocking agents, letting agents read terminals, **Modes** and the
parent-folder pick stay click-only: the first two change what agents may do, the
others need you to pick from a list.

**Open approvals** and the popovers in the Topbar and the footer can be given a
shortcut as well, again with none out of the box: `inbox.open` (Open approvals —
opens Needs you, expanding the sidebar if it is collapsed), `view.activity` (the
Activity bell), `view.missionProgress` (the mission pill, such as "4/21 · 3 for
you"), `view.pastedImages` (the pasted-images pill), `view.claudeStatus` (the
Claude service status dot) and `view.usagePanel` (the plan-usage meters).
Pressing a popover's shortcut again closes it, and `Esc` closes it exactly as
when you opened it with a click. These shortcuts only work while their button is
on screen — the pasted-images pill shows only once the session has screenshots,
the mission pill only while the session has an open mission, and the plan-usage
meters only while plan usage is available.

Every Settings tab has a command id too: `view.settings.general`,
`view.settings.keybindings`, `view.settings.appearance` and so on, one per tab in
the Settings sidebar ("Open Settings: General" in the shortcut list). Only
Keyboard Shortcuts has one out of the box, `Cmd/Ctrl+Alt+S`, also under
**View → Keyboard Shortcuts…** (on macOS, in the **Harnu** menu right after
**Settings…**). With Settings already open these shortcuts do nothing; switch
tabs from the sidebar. On some Windows keyboard layouts `Ctrl+Alt` acts as
`AltGr` and `Ctrl+Alt+S` types a character instead (a Polish layout types `ś`);
rebind it there if it doesn't open Settings. The footer's views have ids with no
shortcut out of the box: `view.cleanup`, `view.scheduler`, `view.systemMonitor`
and `view.containers`, each opening the view or closing it again, like its
footer button.

#### Closing a view with Esc

`Esc` closes whatever covers the session — the Roadmap board, PR Stack, Review,
Cleanup, the Scheduler, the System Monitor, Containers or the usage overview —
exactly like its **X**, including the review's side pane. It peels **one layer
per press**: a dialog, the command palette, a right-click menu or a footer /
Topbar popover open over the view closes first; then the view's own state —
Cleanup's selection, then its side panel, a PR Stack filter, the Roadmap's
dispatch confirm, a line selection in Review, or a selection on a canvas pane
beside the view; only the next
`Esc` closes the view. `Esc` typed in a text field stays with the field, and in
a terminal pane it goes to the program running there (Claude Code uses it to
cancel), so the view stays open. The command id is `view.closeTakeover`; you can
rebind it like any other.

`Cmd/Ctrl+Shift+F` opens the jump palette even while a terminal has focus, and
shows the sidebar first if you had collapsed it. The terminal sends nothing for a
`Cmd/Ctrl+Shift+letter` chord, so `Cmd/Ctrl+Shift+A`, `+Shift+B` and `+Shift+D`
also fire over it. `Cmd/Ctrl+Enter`, `Shift+F10`, `F2` and the sidebar arrow keys don't
fire while the terminal pane has keyboard focus — the terminal gets those keys. Shortcuts that act on the sidebar or on a
selection also leave a key you type in a text field alone.

The rest are bound in the native menu. On macOS they fire even while a terminal
has focus. On Linux and Windows the menu only gets a key the terminal didn't use,
so a `Ctrl+letter` chord (`Ctrl+N`, `Ctrl+B`, `Ctrl+W`, …) pressed in a terminal
goes to the program running there as a control character instead (`Ctrl+W`
deletes the previous word in a shell); click outside the terminal first, or use
the menu. `Ctrl+Shift+letter` chords are not affected. Back and Forward, `F6` /
`Shift+F6` and the terminal toggle are **shielded**: their chord is taken before
the terminal sees it, on every platform.

On Linux and Windows, if you bind `F6`, `Shift+F6` or the terminal toggle to an
`Alt` chord, the menu bar may appear when you release `Alt`. Back and Forward
don't have this problem: they are native menu items, so their `Alt` chord stays
with the menu.

A shortcut fires only with exactly its modifiers held: `F7` does not fire on
`Shift+F7`, and `Ctrl+K` does not fire on `Ctrl+Shift+K`.

On most Mac keyboards the F-keys (`F2`, `F6`, `Shift+F10`, …) need **Fn** held —
`F2` is brightness, `F6` Do Not Disturb, `F10` mute — unless you set "Use F1, F2, etc. keys as standard
function keys" in System Settings → Keyboard.

### Customizing shortcuts

Harnu reads shortcut overrides from a `keybindings.json` file kept in the same
folder as `settings.json` (Settings → the folder shown under "Settings file").
The file is optional — without it every shortcut uses the built-in default
above.

It's a VS Code-shaped array, one entry per action, merged over the defaults:

```jsonc
// Harnu keybindings — overrides merged over the built-in defaults.
[
  { "key": "Cmd+J", "command": "view.review" },
  { "key": "Cmd+Shift+K", "command": "app.search" },
  { "key": null, "command": "session.resumeLast" }, // unbind a default
  { "key": "Cmd+Shift+M", "command": "view.roadmap" } // bind an action with no default
]
```

The Topbar's folder actions have no default chord. Their command ids are
`view.roadmap`, `view.prStack`, `folder.openInFileManager`,
`folder.openInEditor`, `folder.openGithubPulls`, `folder.browseFiles`, and
`folder.newTerminal`. (`folder.openInEditor` used to be called `folder.openInVSCode`; a
binding saved under the old name still works.) The usage overview is `view.usageDashboard`, and Settings
(`Cmd/Ctrl+,` by default) is `view.settings`.

- `Cmd` means ⌘ on macOS and `Ctrl` on Linux/Windows — one file works on every
  platform. `//` and `/* */` comments are allowed.
- `"key": null` (or a `-` in front of the command) unbinds that action.
- Edits apply on save — no restart. The renderer-level shortcuts, the
  `⌘K`-style hints, and the native menu (File, View, …) all re-bind live. A
  malformed file is ignored with a toast and the defaults stay active, so you
  can't lock yourself out.
- A handful of actions are reserved and can't be rebound: quit, reload,
  toggle DevTools, toggle fullscreen, and "Open keybindings.json"
  (`Cmd/Ctrl+Alt+K`).
- [Back and forward](#going-back-and-forward) are `nav.back` and `nav.forward`.
  Their default depends on the platform — `Alt+Left` / `Alt+Right` on Linux and
  Windows, `Cmd+[` / `Cmd+]` on macOS — and an entry written on one platform
  loads unchanged on the other. A new chord moves both the **Session** menu
  item and the key the terminal no longer sees.
- Prefer not to edit JSON by hand? **Settings → Keyboard Shortcuts** is a
  point-and-click editor for this same file — see
  [Settings → Keyboard Shortcuts](settings.md#keyboard-shortcuts)
  (`Cmd/Ctrl+Alt+S`, or **View → Keyboard Shortcuts…**; on macOS, in the
  **Harnu** menu right after **Settings…**). To jump straight to
  the raw file, use **View → Open keybindings.json** or `Cmd/Ctrl+Alt+K` — it
  opens `keybindings.json` in a split-pane editor.

### Terminal shortcuts

These apply while a terminal pane has focus:

| Shortcut                     | Action                                         |
| ---------------------------- | ---------------------------------------------- |
| `Cmd+C` / `Ctrl+Shift+C`     | Copy selection                                 |
| `Cmd+V` / `Ctrl+Shift+V`     | Paste                                          |
| `Shift+Enter`                | Insert a soft newline without submitting       |
| `Ctrl+Backspace`             | Delete the previous word                       |
| `Cmd/Ctrl` + `=` / `-` / `0` | Increase / decrease / reset terminal font size |

The terminal keeps these chords (and `Shift+Backspace`) for itself. If you give an
app action one of them, it won't fire while a terminal has focus, and Settings →
Keyboard Shortcuts says so under that row ("The terminal keeps …").

> **Not built yet:** `Cmd/Ctrl+Shift+P` is wired to a "Switch project" action, but today it just reopens the plain command palette — a dedicated project-filter mode hasn't shipped yet.
