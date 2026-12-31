# Cleanup

One screen for everything Harnu can reclaim: worktrees that are finished, the Docker stacks that hang off them, orphan Docker volumes, Docker's build cache, and the leftover branches and folders around them. Disk space is the first thing you see (a map where every worktree's area is its size on disk), one button cleans everything Harnu has proven is ready to clean, and everything it is unsure about is listed with a one-sentence reason under Needs review.

## Why it exists

Working across many worktrees leaves a trail: merged worktrees nobody removed, the `vendor/` and `node_modules/` inside them, Docker stacks still running from folders whose branch shipped weeks ago, build cache that only grows. On one measured repo, 64 worktrees held 29 GiB, and about 17 GiB of it sat in worktrees that were dead or probably dead. Cleanup finds all of it, explains its reasoning for each item, and only ever acts without asking on what it can actually prove is finished.

## Opening it

Cleanup takes over the main pane, the same way the Roadmap board, Usage Dashboard, and System Monitor do. The sidebar and the footer stay put.

- Click the **recycle icon** in the footer (on the right, between the Automations pill and the GitHub icon). It is the only Cleanup entry there is: it replaces the old Cleanup and Containers pills. Its tooltip says how much disk Cleanup could reclaim, for example "Open Cleanup — 17 GB reclaimable". While a clean is running it turns the accent color and its tooltip reads **Cleaning: 3 of 12 done**. If a clean left something that needs review, it turns amber and its tooltip says how many, so you can see it from any screen. With nothing to reclaim it stays grey. The icon is a toggle: it turns accent-colored while Cleanup is open, and clicking it again puts you back in your session (clicking any session does the same). `Esc` closes Cleanup too, one layer at a time: with blocks checked, the first `Esc` clears the selection, the next closes the side panel if one is open, and the next closes Cleanup. You can give Cleanup its own shortcut (`view.cleanup`) in Settings → Keyboard Shortcuts.
- Right-click a repository's folder header in the sidebar and choose **Clean up**. This opens the same view and scrolls to that repo's section.
- In [Containers](containers.md), click **Open Cleanup · N stacks**. Cleanup is the one place stacks are cleaned.
- Click **Review** on a cleanup toast, or open the matching entry in the Activity bell.

## The Cleanup screen

### The summary line

Along the top: `17.2 GB reclaimable · autopilot on · next cycle in 42 min`.

Every size in Cleanup — the summary line, the map, the panel, the dialogs, the Docker card, toasts and the footer pill — uses the same unit as the rest of Harnu: decimal, so `6.44 GB` and `715 MB`. Figures that were measured on real repos before this screen existed are quoted in the unit they were measured in (GiB).

- **Reclaimable** is everything that is not in use: items that are ready to clean, items that need review, orphan volumes, and the build cache and dangling images Docker could reclaim. It is the most you could get back, not what the next automatic cycle will take.
- **Autopilot on / off** is the switch in [Settings → Cleanup](settings.md#cleanup). The summary line and the badge below always agree: "autopilot off", "autopilot report only" until you allow cleaning, "autopilot paused" when the background scan is off, otherwise "autopilot on". When the Reaper's background scan is off there is no timer, so "next cycle" is left out.
- Next to it, a badge repeats the state ("Autopilot on · every 1 h"). It tells the truth about what will happen: **"Autopilot on · report only"** until you allow cleaning (the first cycle only reports), and **"Autopilot paused — background scan is off"** when the automatic scan in Settings is off, because then no cycle runs at all. An **Autopilot settings** button next to it opens Settings → Cleanup.

Under the toolbar, one **split bar** divides everything Cleanup tracks in proportion to its size: **Ready to clean** (worktrees only, so it matches the big button), **Docker (cleaned each cycle)** (build cache and dangling images, shown only when there is something to take), **Needs review** and **In use**. A line below it says what the last cycle did ("Last cycle 12 min ago: cleaned 6, freed 3.1 GB", or "found 12 ready items, 6.0 GB (report only)").

### The three groups

Every worktree is in exactly one group, and the screen shows each group three ways, so it never relies on color alone: a fill pattern, an icon and a word.

| Group              | Look                          | What it means                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | What happens                                                                                   |
| ------------------ | ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| **Ready to clean** | Solid green, a check circle   | The branch is merged for real, nothing in the folder is uncommitted or unpushed, no Harnu session is running in it, and it has been quiet for the grace period (2 days by default).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | The autopilot removes it with the Docker stack running from it. You can also clean it by hand. |
| **Needs review**   | Amber hatching, a help circle | Something is unclear: the branch was closed without merging, the remote branch is gone, the worktree has a detached HEAD, GitHub could not be reached, it has uncommitted or unpushed work, the merge is only inferred, a session is open but idle, another stack shares the folder, a folder tied to the worktree could not be resolved to its real location (a broken link or an unreadable path), another worktree, or a checkout of another repository such as a clone, lives inside it (up to six folders down, not counting `node_modules`, `vendor`, `.venv` and `venv`), Harnu could not look inside it to check for other checkouts (the reason names the folder, for example a root-owned one, and says Harnu could not look; it never shows the raw error), a bot lives in it or has a routine there (see [Worktrees a bot lives in](#worktrees-a-bot-lives-in)), or an earlier cleanup stopped partway. | Nothing is touched. The reason is one sentence. You decide: Remove, Dehydrate or Keep.         |
| **In use**         | Plain grey, a padlock         | The pull request is still open, a session is working or waiting for you, or the worktree is within its grace period. Also: a main checkout, anything on your never-clean list, anything you marked Keep.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | Never touched. (Dehydrate is offered once a worktree has been idle for a week.)                |

"Merged for real", "no session" and the grace period are explained under [Automatic cleanup](#automatic-cleanup-the-autopilot) below.

### The hero button: clean everything that is ready

Right after the summary line sits the screen's one big button: **Clean 12 ready · 6.0 GB**. It cleans proven-ready items only. The count and the size are in the label, so the click is never blind.

Clicking it opens **one** confirm dialog. It lists every ready item: `repo › worktree`, the branch, its size, and small chips for what goes with it (the Docker stack's containers, dependencies, the checkout, the branch). A warning says plainly that **volumes are kept** (they show up in Needs review afterwards) and what can come back and how (see [What you can get back](#what-you-can-get-back)). Esc or **Cancel** closes it; the focus starts on Cancel, never on the confirm button. Confirming closes the dialog at once and the cleaning runs in the background.

An item that Harnu tried to clean and was refused at the last check (for example, git cannot unregister it) leaves the count: it stays on the map as ready, its panel says "The last clean was refused" and why, and the automatic cycle skips it, instead of failing the same way every hour. **Retry** in its panel tries once more. After two identical refusals in a row it moves to Needs review with that reason. The pause lasts a few hours; the count of refusals is remembered for a week, so a worktree that keeps being refused every few hours is demoted instead of being retried forever. It is forgotten as soon as the scan sees the item differently or its commit changes.

If Docker is installed but not running, Harnu cannot see which stacks run from your worktrees, so it does not guess: **with Docker stopped, nothing cleans, by hand or by the automatic cycle, until you start Docker and scan again.** A clean you start by hand looks at Docker again at the moment you click, so it too is refused ("Docker wasn't running when Harnu scanned. Start Docker, then Scan now.") for every item while the daemon is down. The big button reads **Start Docker to clean these** and is disabled, and each worktree's panel says the same. Start Docker and press **Scan now**. With no Docker installed at all there is nothing to stop, so worktrees clean as usual. The one narrow exception is a daemon that stops in the seconds between an automatic cycle's own look at Docker and its clean: a worktree that had no stack still cleans, and one that had a stack is refused with "Start Docker, then Retry".

With nothing to clean, the button is disabled and reads **Nothing to clean**. Before you have acknowledged the first report (see below), it is a quieter button, because **Enable autopilot** is the one big button on that screen. Cleaning by hand still works then.

A manual clean is not limited by the autopilot's per-cycle cap: with 24 ready items, the button says 24.

### The map

Below the split bar, each repo is a region and inside it each worktree is a block whose **area is its size on disk**. Regions wrap onto as many rows as they need (never narrower than 340 px, with a gap between them), so with many repos the map grows downward and the page scrolls instead of squeezing every repo into one row. Inside a region the groups (Ready to clean, Needs review, In use) are stacked at the region's full width, so the area of each group is itself a number you can read. The biggest blocks are the biggest wins.

- A region header has two lines: the repo name (a long name ends in an ellipsis; hover for the full path) with **Select all in repo**, then its worktree count and size and how many are Ready to clean, Needs review and In use. In a narrow region the worktree count drops before the name does.
- Every block you see shows its name (or a ticket id such as `PROJ-0412`, then a number) **and its whole size**. A size is never cut off mid-number. Hover a block for its full name, repo, size, and its bucket with the real reason: why it is Ready to clean, why it needs review, or why it is In use (a session is working there, its pull request is open, it is inside the grace period, you marked it Keep…).
- Worktrees too small to show a name and a size collapse into one **N smaller** block per group (dotted border); click it to see them as a list. A taller map folds fewer of them.
- Click a repo's name to open it on its own, with a breadcrumb back to **All repos** and a filter (All / Ready to clean / Needs review / In use). Use the filter to look only at the 42 items that need review.
- Arrow keys move between blocks; **Enter** opens the panel for the focused block; **Space** selects a Needs review block or opens any other.
- A block that is cleaned fades ("cleaned") and then the map re-draws without it. The map never re-draws under your pointer while you are aiming at a block.

**Scan now** in the toolbar re-reads every repo and Docker straight away instead of waiting for the next scan. The **Map / List** switch changes how the same data is drawn. The list is grouped by bucket and shows each item as a row with a bar. On a system that cannot measure disk sizes (Windows), there is nothing to draw, so the list is the only view and the screen says so.

### The side panel

Click a block to open its panel on the right (on a narrow window it opens over the map instead of beside it). It shows:

- the worktree's name and repo, and its size, split into dependencies and the rest of the checkout (Harnu does not report how big a worktree's volumes are, so volumes are listed by name, with a note that they are kept);
- **Why it is here**: the one-sentence reason (for example "The pull request was closed without being merged.");
- **Takes with it**: exactly what removing it would delete (its Docker stack's containers, dependencies, the checkout, the local branch; its volumes are kept);
- the actions: **Remove**, **Dehydrate** (or **Rehydrate** for one already dehydrated), **Keep**, and **Ask for an opinion**. **Ask for an opinion** asks a read-only advisor about this one item (see "Ask for an opinion" below), and once it has answered, an **Opinion** section appears above the actions with its reason and evidence. A ready item's panel offers **Clean now** instead.

With the panel open, the letters on its buttons work too: **R** Remove, **D** Dehydrate, **K** Keep and **A** Ask for an opinion (each only while its button is shown and enabled).

An orphan Docker volume shows its compose project and "No known worktree uses this volume".

If a clean failed on an item, the panel also shows **What ran**: which steps finished, which one failed, and which never started ("Nothing destructive ran" when it stopped before touching anything), with Docker's own error text and a **Copy error** button. The item comes back as a Needs review block with its own reason.

**Keep** marks an item so Cleanup stops offering it and the autopilot never cleans it, until its situation changes (the branch merges, or goes away).

### Needs review

A ranked list under the map, biggest first: every Needs review item with its one-sentence reason, size and quick actions (Keep, Dehydrate, Remove). Hovering a row outlines its block on the map. A worktree whose dependencies you already dropped says so under its reason (**Dehydrated · 6 MB left**, what the checkout still holds) and keeps **Remove**: dehydrating never changes where a worktree lands, so a merged one still turns ready after the grace period and an unmerged one keeps its ordinary reason. Orphan Docker volumes are listed here too. Each row shows an opinion chip once you have asked for one. The header has **Ask for an opinion on all N**, and, once at least one item is marked safe, **Remove the N marked safe**.

### Selecting several at once

**Shift+click** a Needs review block (or tick a row in Needs review) to select it, and again to deselect. **Select all in repo** selects every Needs review block in that repo that Harnu can remove (one it would refuse, such as a locked worktree, is left unticked; you can still tick it by hand to Keep or Dehydrate it). Only Needs review blocks can be selected: ready items are cleaned by the hero button, and In use blocks are never touched. **Esc** clears the selection.

A selection bar appears under the toolbar: `4 selected · 3.4 GB`, with **Remove selected**, **Dehydrate**, **Keep** and **Ask for an opinion**. **Remove selected** opens the same kind of dialog as the hero button, with differences that matter: each row carries its reason, and a stronger warning says how many of the worktrees you picked hold work that no other branch has. Their code stays recoverable from the archive refs and the system trash. Those items were not proven safe, so the confirm button is red rather than green. Harnu checks every item again at the moment you confirm; one that changed in the meantime is skipped and shown as "Changed since you confirmed — review again." That includes your own edits: if you touch a file in a worktree after the last scan, removing it is refused ("Its uncommitted work changed after you looked, so nothing was removed. Scan again and review it.") instead of sending the new edit to the trash unseen. The same check runs again before the dependency folders are deleted and before the checkout is trashed, so an edit made while the clean is running stops it too. If Harnu could not read a worktree's uncommitted work when it scanned (say git failed), it refuses to remove that worktree unseen and tells you to scan again. That check looks at what git reports as changed or untracked, plus each file's size and modification time: it does not see ignored files, what a symlink points at, or changes inside a dirty submodule, and it stops reading file details after 2,000 changed paths.

The guarded Retry is remembered for 24 hours, and only until Harnu restarts; after that the item goes back to whatever the next scan says it is.

If a clean of a ready worktree stops half way, it shows up in Needs review as "Cleanup stopped at …". **Retry** on it uses the same guarded path the autopilot uses (the dirty and unpushed checks stay on, and the branch is deleted only if it is merged), with the ordinary green confirm, not the red review one.

### Remove only offers what Harnu can do

Some Needs review items can never be removed from here, whatever you confirm. (A detached worktree is not one of them: it is archived by its commit and removed, see [Detached worktrees](#detached-worktrees).) Harnu knows which from the facts it already has, so it does not offer a click that would end in "0 cleaned · N need review":

- a **locked** worktree: `git worktree unlock <path>` first;
- a worktree whose Docker stack is **shared** with another folder;
- a folder that **holds another worktree** or checkout;
- a worktree with a **session still open** in it (even an idle one);
- a worktree whose **commit could not be read**, or whose paths could not be resolved;
- a main checkout, a never-clean path, a worktree you marked **Keep**, and anything in use.

For these, the panel has no **Remove** button and no **R** shortcut and says why ("Remove is unavailable. Git has this worktree locked. Unlock it first."), with the command that clears it. **Remove selected** is disabled when nothing you ticked can be removed, and **Remove the N marked safe** never picks them up. A refusal is never a dead end, though: each one has a way out in Harnu, described next.

### Every refusal has a way out

A disabled button with a tooltip would push you to `rm -rf`, which skips the archive ref, the trash and every check. So wherever Remove is unavailable, Harnu says why in plain text and offers the action that clears the cause.

**In the selection bar.** Under the buttons, a line counts what cannot go and groups it by cause: "11 can't be removed: 11 locked in git", or, for a mix, "Removes 3 · 8 can't: 6 locked in git · 2 session open". Each group is a link to its action. When the items that can't be removed carry installed dependencies, **Dehydrate** says what it frees: "Dehydrate frees 11.70 GB and keeps the code". The panel and the Needs review row offer the same action for the item they show ("Unlock and remove…", "Close session and remove…", and so on).

What each cause offers:

| Cause                                        | The way out                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| -------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Locked** in git                            | **Unlock and remove…** shows the reason git recorded for the lock (or says it recorded none), runs `git worktree unlock`, then removes the worktree the usual way: archived first, then moved to the trash.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| A **session is open**                        | **Close session and remove…** parks the Harnu session open in that folder, then removes. "Idle" is strict: only a session that reported itself idle, completed or stopped counts. One that is working, waiting for you, failed, has reported nothing yet, or owns a mission with a running child is treated as busy and never parked. It cannot close a session Harnu did not start; for those it says why. The confirm warns that parking closes its terminal (background processes it started, like dev servers and shells, stop; the conversation is kept and can be resumed) and says how many of the sessions you opened yourself rather than an agent. A session in a nested worktree is that worktree's, not this one's.                                                                                                                                                                                                                                                                    |
| A **Docker stack shared** with other folders | **Choose what to do with the stack…** names the stack and the other folders that use it. **Stop stack and remove** lists, by name, the containers it will stop, stops them and removes the worktree. It only stops: it never removes a container or a volume (the stopped containers can be cleaned from Cleanup's leftovers, behind their own confirm), and if the worktree is then refused it starts exactly those containers again. It is not offered for the main checkout's own stack (its own tree: the worktrees Harnu keeps inside it, such as `.claude/worktrees/*`, and any worktree git lists, do not count as the main checkout), nor for a stack that a live or parked session holds a mount of (a session inside a bind-mounted folder, or in a folder that contains one, counts); the dialog says which. **Remove the worktree and leave the stack** is offered only when no container of the stack runs from, or mounts, this folder; otherwise it says the stack uses the folder. |
| A folder Harnu **could not read**            | **Show how to fix it…** names the exact path it could not read and who owns it, with a command you can copy (`sudo chown -R $USER <path>`, or `chmod -R u+rwX <path>` when the folder is yours). After you run it, **Check again** scans once more and reads the facts again.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| **Docker wasn't running** when Harnu scanned | **Docker wasn't running — what now?** shows the command that starts Docker where your system has one (`open -a Docker` on macOS, `sudo systemctl start docker` on Linux) and **Scan again**.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| A **detached** worktree outside Needs review | A detached worktree in Needs review is not a refusal: Harnu archives it by its commit and removes it (see [Detached worktrees](#detached-worktrees)). One that is not in Needs review is still turned away, with no command to run by hand, because `git worktree remove` would delete it with nothing archived. **Dehydrate** (drops only the installed dependencies, keeps the code) is promoted with the bytes it frees.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| A **Keep** mark                              | **Remove the Keep mark**.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| A **never-clean** path                       | **Open Settings**, where the list lives.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| A main checkout, or something in use         | No action: the reason is the answer. These are never removed.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |

Each of these that removes something is **one** confirm and **one** background job, and the first step is always the **last** thing standing between the worktree and its removal. Harnu first checks everything else as a dry run that treats the step's own cause (the lock, the idle session, the shared stack) as already fixed: uncommitted work that changed or could not be read, a nested worktree, an unreadable folder, a scan that was blind to Docker, a protection, grace. If anything else would refuse, it refuses with that reason and the step does not run, so nothing is unlocked, parked or stopped for a removal that was going to fail. Only then does it run the step, look at the worktree again from scratch and remove it through the same guarded steps as any other removal. If the removal still refuses after the step, it is put back: a worktree is locked again with the original reason (byte for byte, even with accents or quotes), and the containers it stopped are started again; with several steps they are undone in reverse order. (A parked session cannot be un-parked, which is why that step runs last, only after the dry run passes.) If putting it back fails, the toast says so and names what was left (for example the containers still stopped), and Harnu keeps a note of what it is about to change. If Harnu quits mid-action, the next start looks at that note: it puts a lock back **only** on the very same worktree (same registration, same folder, same commit; a worktree removed and added again at the same path is not the same one), and it **never** starts containers on its own. Anything else shows up as a notice at the top of Cleanup that stays until you answer it: **Start again** or **Leave stopped** for an interrupted stack stop (Start again is offered only while the worktree and every folder the stack mounts still exist: starting it otherwise would make Docker recreate them as empty folders, so then only Leave stopped is left), **Lock again** or **Dismiss** for a lock that was not put back (Lock again checks who the worktree is at that moment; if it still isn't clearly the same one it says why, and only **Lock this worktree anyway** is left: Harnu never locks silently, and a lock that is still the same worktree but fails says so as a failed lock), **Dismiss** when the containers no longer exist. Each notice is announced in Activity once, and kept until that announcement has been acknowledged, so a start that finishes before the window is up loses nothing. Once the folder has been moved to the trash nothing is put back: a lock on a registration that is gone, or containers whose folder is gone, would be wrong, and the toast says a stack was left stopped.

**When causes stack.** A worktree can be refused for more than one reason, for example a shared stack _and_ a lock. When every cause can be fixed by a step, the bar, the panel and the row offer **one** combined action ("Unlock, stop stack and remove…") with a single confirm that lists each step in order; the dry run assumes all of them fixed, and a refusal anywhere rolls back every step that ran. When any cause cannot be fixed by a step (a Keep mark, an unreadable folder, a detached worktree), that cause is shown first, on its own, so nothing misleading is offered. The dialog opens on the facts Harnu read just now and blocks its confirm if they change while it is open. While it runs the button shows a spinner; when it ends you get a toast with what was freed, or the one-sentence reason it stopped. Nothing goes silent.

If you tick a mix, the dialog still opens once and lists what will be removed. A separate **Won't be removed (n)** section lists the rest, each with its reason and the command to fix it. That section is not in the count, the total or the request. If nothing you picked can be removed, no dialog opens and a toast tells you why.

After a refusal, an item keeps its real reason: a locked worktree says it is locked, not "couldn't match a single git registration". An item that Harnu refused twice at the last check is moved to Needs review with Remove and Retry hidden, and its panel names the real cause (for instance, git has no single unlocked registration for it: look at `git worktree list`). **Check again** in its panel forgets that refusal and looks once more, for when you fixed the cause outside Harnu (a repaired registration, a stopped stack): a fixed item is ready again, one that is still refused stays in Needs review with its reason. A Keep mark or a never-clean path you add takes effect at once, without a new scan (a path spelled through a symlink is compared on its real location, the same way Harnu compares it when it cleans), and **Clean now** on a ready item is hidden for the same reasons as **Remove**.

### Also delete the branch on the remote

The remove confirm (the green one for ready items and the red one for Needs review) has an unticked box, **Also delete the branch on the remote**. It appears only when Harnu can show it is safe for at least one listed worktree: a **merged pull request** records the merge (a branch that is merely an ancestor of `main`, like `staging` or `release/x`, never qualifies), **no open pull request** uses the branch as its head or its base, **GitHub does not protect** it (branch protection or a ruleset), it tracks an **upstream remote** whose tip is your tip or older, and it is not on your protected list. It is hidden while **Never delete remote branches** is on in Settings → Cleanup, and whenever `gh` or the remote could not be asked. Harnu asks when the dialog opens (never during a scan): the dialog says _Checking whether the branch can be deleted on GitHub…_ and the box appears only if the answer is yes. Answers are kept for ten minutes and asked again when you confirm. When only some rows qualify it says "Applies to 2 of 5". Ticked, Harnu deletes those branches on their own upstream remote (never an assumed `origin`) with `git push --delete`, after the local clean and only if the remote branch has not moved since Harnu looked. If the remote refuses, the toast says "The branch is still on the remote: …" and the local clean still stands. The autopilot never deletes a remote branch.

### Ask for an opinion

When a Needs review item is a judgement call, you can ask a second pair of eyes. **Ask for an opinion** is in the selection bar (it asks about the items you ticked), in the panel (that one item) and above the Needs review list ("on all N"). Harnu starts a headless Claude session, hands it a short file on each item — the diff against the default branch, the uncommitted files, the pull request, the reason it needs review and the last chat held in that folder — and shows what comes back as a chip on the row:

- **safe**: the advisor found nothing that would be lost, and names the evidence (for example "the 3 changed files are on main at abc123");
- **keep**: it found work that exists nowhere else;
- **unsure**: it could not tell, did not answer, or called something safe without naming evidence. Doubt always lands here.

Hover the chip, or open the panel, to read the reason and the evidence. While it is thinking the chip says **Asking…**.

**Remove the N marked safe** appears above the list once at least one item is marked safe. It only **selects those items and opens the same remove dialog** as Remove selected, where each row shows its chip and evidence and you confirm as usual. Nothing is removed until you confirm there. Two checks stand between a chip and a removal:

- Right before the dialog opens, Harnu asks its own memory of the opinions again for each marked item, with the item as it is: its head and uncommitted files as they are now, its pull request state as of the last scan. Any item it can no longer confirm as safe is left out, with a one-line note, and its chip goes. If it could not ask, nothing is selected. An item Harnu would refuse to remove anyway (a nested worktree, one that holds another worktree, or a locked one that git will not release) keeps its chip but is never counted or pre-selected.
- When the dialog opens, Harnu captures what it shows. When you confirm, it skips any item that differs from what the dialog showed when it opened ("Changed since you confirmed — review it again."). That check is the usual one for every removal; it does not look at the opinion, which is advice shown before the dialog.

What it is, and what it is not:

- **Advice only.** The advisor has no way to remove, edit or run anything. Its session is started with a fixed set of three tools, `Read`, `Grep` and `Glob`: it reads files and nothing else. It has no shell (no command, not even `git`), no tool that writes a file, no web tool and none of Harnu's own tools.

  **Where it reads.** It runs in the repository folder: the main checkout and the worktrees under it. The Claude CLI's own check keeps it to that folder (a file, a search or a listing outside it, and a symlink that leads outside, are refused; checked against the real CLI), but the CLI may still allow a few of its own working folders, and two of those have been found so far. Harnu explicitly blocks Claude's own data folder (`~/.claude`, and wherever `CLAUDE_CONFIG_DIR` points: session transcripts, tool results and memory) and Claude's temp folder (`claude-<uid>` under the temp directory or `CLAUDE_CODE_TMPDIR`, where other sessions' task outputs live), and auto memory is switched off, so a repository's `MEMORY.md` is not added to what it sees. On Windows, where there is no per-user temp folder name to block, only `~/.claude` (and `CLAUDE_CONFIG_DIR`) are explicitly blocked. If the path of a folder Harnu must block holds a comma, a parenthesis or a control character that a rule has no way to express, Harnu does not run the advisor at all and answers every item **unsure** ("Harnu could not express a safety rule for <folder name>"). If the repository folder is your home folder, one of its parents or the filesystem root, Harnu falls back to an empty folder of its own rather than your home folder or the filesystem root. Inside the repository folder it can open any file, ignored files such as `.env` included (a hard link there to a file elsewhere reads as a file inside it). A worktree that lives outside the repository folder is not readable by it; for that one it works from the summary alone. It is started without any setting, skill, plugin or MCP server of yours.

  **Where its summary comes from.** The diff against the default branch, the uncommitted files and the head are read from git at the moment you ask; if git fails or overflows, the summary says "COULD NOT BE COMPUTED", Harnu answers **unsure** itself without asking the model, and nothing is remembered for that item. The diff names the branch it was taken against (`origin/main`, `master`, …) and is never taken against the item's own branch. The pull request state is the one from the last scan, and so is the reason it needs review; if that scan could not tell (the GitHub CLI was missing, the list was capped, or the item was never scanned) the advisor is told it is unknown, never "none".

  **What leaves your machine.** The summary and every file the advisor opens are **sent to the model** like any Claude request, so do not ask about a repository whose files you would not send to Claude. Treat a **safe** as a reason to look closer, not as proof: the advisor can be wrong, and a worktree's contents are untrusted text to it.

- **Only when you ask.** The timer and the autopilot never ask for opinions, and a failed request is not retried on its own. If it could not run, the items read **unsure** and you can ask again.
- **It costs model tokens.** Each question runs a model session. It runs as the cheap "scout" tier of the folder's model routing table (Haiku at low effort unless you changed it in the folder's settings), so a question costs little, but it is not free: one session per repo and at most eight items at a time.
- **Remembered while nothing changes.** An answer is kept until the item changes (a new commit, different uncommitted files, a different pull request state), also if you reload the window. Asking again about an unchanged item costs nothing and shows the same answer.

### Cleaning runs in the background

Nothing blocks. After you confirm, the hero button turns into a **progress chip**: `Cleaning 3/12 · 1.4 GB freed now · 2.1 GB in the trash`, with a thin bar that counts items (not bytes). A clean moves each checkout to the system trash instead of deleting it, so that space is still on your disk until the trash is emptied: **freed now** is what was really deleted (the dependency folders, Docker volumes and cache), **in the trash** is what only moved. The chip, the toast, the "Last cycle" line under the split bar and the autopilot's notification all say it the same way, and leave the second half out when nothing was trashed. The map stays fully usable:

- the block being cleaned is tinted with a dot;
- a finished block fades ("cleaned"), disappears and the map re-flows;
- the footer icon turns the accent color and its tooltip mirrors the chip on every screen.

If you close Cleanup, or reload the window, and come back, the chip is back where it was. There is no Cancel for a clean that is running, because the engine has no way to stop a job once it started: it works through the list (a "Cancel after current" option may come later). An automatic cycle that runs while the screen is open looks exactly the same.

When it ends, the cleaned items leave the map and the lists at once and the totals drop with them; you do not need **Scan now**, and when nothing is left the screen reads "All clean". A toast says **4.1 GB freed now · 1.9 GB in the trash · 12 ready items cleaned**. If something could not be cleaned, it says **11 cleaned · 1 needs review** instead, in amber. The failed item reappears as a Needs review block with its reason ("Cleanup stopped at <step> in <folder>.", never the raw error, which goes to the log). That includes a clean that already trashed the folder and stopped at the git steps: the item stays visible until it is dealt with. Retry cannot finish those git steps once the folder is gone, so for that item Cleanup hides Retry, Remove and Dehydrate and shows, in its panel (and as a hint on its row), the step it stopped at and the commands to run yourself: `git -C <repo> worktree prune`, plus `git -C <repo> branch -D <branch>` while the branch is still there and its commit is archived. If nothing was archived yet it gives `branch -d` instead, which git refuses for commits that are not in your default branch, and says so. The archive refs keep the commit recoverable once the archive step had run. The same note appears when you deleted the folder by hand. Keep is still available. A worktree whose folder is a broken symlink is not treated as cleaned; it shows in Needs review. The footer icon stays amber, with **1 item needs review** in its tooltip, until you deal with it. Every run also lands in the Activity bell and in the journal at the bottom of the screen. If the window is not focused, you get a normal desktop notification instead of a toast.

### The first run only reports (the banner)

Until you acknowledge the first report, the screen shows a banner: **"Found 12 ready items, 6.0 GB — enable autopilot?"** with **Enable autopilot** and **Not now**. Under the title it says what the next cycle may clean (the cap per cycle and today's count): _"Enable it and the next cycle, in 40 min, will clean the ready items it finds then, up to 20 per cycle. Right now that is 12 items, 6.0 GB."_ The count is today's, so it can change before the cycle runs; the cap is the limit (If the background scan is off it says no cycle is scheduled.) Allowing cleaning also turns on the Docker housekeeping, so when Docker cleaning is on and Docker answered, the banner adds: _"It will also prune Docker build cache older than 7 days and dangling images."_ The ready blocks are drawn with a dashed border: planned, not done. **Enable autopilot** turns the autopilot on and acknowledges the report in one step, so you have agreed to exactly what the banner said. **Not now** only hides the banner until Harnu restarts: it does not acknowledge anything, and it does not turn the autopilot on. If you turn the autopilot on in Settings instead, its first cycle only reports, and the banner comes back as **"Autopilot found 12 ready items"** with an **Allow cleaning** button.

### Docker

A strip under the map covers what is not a worktree:

- The card counts only **build cache older than N days** and **dangling images** (untagged images no container uses); images in use and the volumes of live stacks are never counted. It has three blocks: **Build cache**, **Dangling images** and **Orphan volumes**. Build cache and dangling images share one automatic-cleaning switch (the same one as in Settings → Cleanup). Orphan volumes have no switch: they are never removed automatically.
- The build-cache block shows how much Docker could **reclaim right now** and the dangling-image block shows how many images there are and how big. Once an automatic cycle has run, each block also says what the **last cycle reclaimed**. If Docker does not answer for a figure, that block says "Size unavailable — Docker did not answer" rather than show a zero. Both figures count in the reclaimable total at the top while the Docker switch is on.
- **Orphan volumes** show a count and a size, the compose projects they belonged to, and a "Can't be restored" badge. They are never cleaned automatically; they appear in Needs review and are removed only when you select them and confirm each one. When Harnu cannot tell which volumes are orphans — a compose project name in one of your folders could not be resolved, or the scan of compose files hit its limit — and at least one volume is used by no container, the block reads **hidden** instead of a confident zero, with a two-line note — "Orphan volumes hidden: a compose project name couldn't be resolved in 21 folders" — and a **Show folders** link that opens the list of folder names (hover a folder for its full path). It goes away once the name resolves. When every volume belongs to a stack that is running or stopped (or Docker has none), the block simply reads **No orphan volumes**, with no warning. Each Docker block is only as tall as its own content.
- **Left by removed worktrees** appears when a worktree Harnu removed left something in Docker. **Stopped containers and networks** (compose networks survive `docker rm`) are cleaned with **Clean up** and a confirm; they are removed one at a time, never forced, so a container that turned out to be running, or a network still in use, is reported and skipped while the rest go. Only a compose project Harnu itself saw leave with a worktree is listed: one Cleanup removed, or one you removed with the sidebar's **Remove** (Harnu notes the stacks running from the folder just before it goes). It is listed only while none of its folders exists and nothing of it is running. Stacks left by worktrees removed some other way, or before this feature, are not listed. **Volumes** are listed apart ("Can't be restored", "Never removed automatically") with **Remove volumes…**, which has its own, stronger confirm; they are never removed together with the stack.
- **Inspect stacks** in the card header opens the [Containers](containers.md) view, where you can look at each stack and start or stop it.

### Archives and the trash — Cleanup cleans its own leftovers

Every removal Harnu makes leaves two things behind: **archive refs** in git (`refs/archive/<branch>/<time>/tip` for the branch tip, and `…/wip` for the uncommitted and untracked files of the removed folder), and the folder itself in the **system trash**. They are what makes a clean recoverable, and they take space, so Cleanup lists them and lets you clear them. Nothing here deletes anything until you confirm.

**Archives card** (drawn under the Docker card, only when there are archives):

- The header says **how many archives and how much space they hold**, `3 archives · ≈ 2 MB`. The size is what **only** the archive refs keep alive in git (objects a branch also reaches are not counted), measured with `git rev-list --objects --disk-usage` (objects that a reflog or the index also reach are left out, since deleting the archive would not free them). It is an estimate, hence the **≈**, and when your git is too old to say (before 2.31) the size is left out rather than guessed.
- One row per repo. Open it to **browse the archives**, newest first. Each shows where it came from (the removed folder's name when Harnu remembers it, otherwise the branch, or **detached**), when, the tip's SHA, a **has working state** badge when the uncommitted files were kept, and **Copy restore command** (`git branch <name> <sha>`; and **Copy wip command** for the working state, which makes a detached worktree on it). Anything under `refs/archive/` is listed, whoever wrote it. **A detached worktree you removed is ONE row**, however many refs it left (its tip, its working state, an earlier working state kept beside it, and the commits only its history held): the row shows the tip, **has working state** and **N reflog commits**, takes its date from the time Harnu archived it, expires with the retention as a whole, and **Delete…** removes every ref of it. A ref with no time stamp in its name (a hand-made one, another tool's, or a detached archive from before Harnu dated them) shows **age unknown** and is never expired automatically; every archive also has its own **Delete…** button, with the same confirm, so nothing here forces you to a terminal.
- **Retention.** Settings → Cleanup → **Archives** has **Keep archives for** (30 days by default). A repo with archives older than that shows **Delete N older than 30 days…**, which opens a confirm that **lists every archive** that will go. The refs are deleted only if they still point where they did when you looked; one that moved is left alone and you are told. Deleting archives **never runs `git gc`**: the objects go on git's next gc. If you want the space back now, **Run git gc now…** has its own confirm (it prunes unreachable objects older than an hour; don't run it while another git command is writing in that repository).
- **Never clean covers archives too.** A repo on the never-clean list (or inside a path on it) keeps all its archives: the autopilot's expiry skips it, and deleting its archives by hand is refused. An archive of a folder that stood under a never-clean path is skipped as well, even in a repo that is not listed, and by hand too: its **Delete…** is disabled and **Delete older…** leaves it out.
- **Automatic expiry** is a separate switch, **Expire archives automatically**, off by default. Only when it is on does the autopilot delete expired archive refs (after you acknowledged its first report); it never runs `git gc`. Its notification says how many archives it deleted, together with what the cycle cleaned.

**In the trash strip** (only when Harnu has something there): **"2.00 GB in the trash · 2 folders Harnu moved there"** and **Empty what Harnu moved to the trash (2.00 GB)**.

- It permanently deletes **only the exact trash entries Harnu created**. When Harnu moves a folder to the trash it looks at the trash before and after and records that one entry: its name, the time written in its record, and a fingerprint of the folder and of its record. "Empty" deletes an entry only if all of that still matches. It never searches the trash by path and time, so a folder you restored and trashed again yourself, even at the same path and in the same minute, is yours and is left alone. If two things were trashed at the same moment, Harnu records nothing rather than guess, and that folder is never emptied by Harnu.
- **The confirm lists the folders** and the button deletes exactly those. Anything Harnu trashes while the dialog is open (an autopilot cycle, say) is not in the list and stays. If an entry is no longer what Harnu moved, the toast says how many were left in the trash. The autopilot never does this, and the button always asks first.
- This works with the **Linux (freedesktop) trash**, including a per-disk `.Trash-<uid>` on a real mount point (a symlinked trash folder is refused). On **macOS** Harnu records and checks the entry (its name and inode in `~/.Trash`) so the figure is real, but it does not empty that trash for you. On **Windows** it records nothing.
- **A folder that changed stays on the list.** If the entry is no longer exactly what Harnu moved (you restored and trashed it again, or a disk was remounted under another number), it is shown as "can't check" instead of being forgotten, and "Empty" leaves it alone. Before each delete Harnu also checks, one directory at a time, that nothing between the trash folder and the entry has been turned into a link to somewhere else, that the trash folder is still in the same real place, and that the entry is still the one it recorded.
- **What Harnu can't check is said apart**, never counted as space in the trash: **"5 MB moved to the trash by Harnu (can't check what's still there)"**. That covers cleans made before this record existed, a disk that is not mounted right now (it stays listed until the disk is back), and systems whose trash Harnu cannot read. Where Harnu can't empty it, the strip says where the trash is and asks you to empty it there.
- An entry you already emptied or restored yourself (and did not trash again) stops counting. If nothing could be emptied, the toast says so and why: the folders are gone, or their disk is not mounted, or they are no longer what Harnu moved, or Harnu has no exact record of that move. It never says "Emptied 0 B". The first trash onto a disk you had never trashed to is recorded too.

### Shelving idle worktrees

A worktree whose branch is **not** proven merged used to wait in Needs review for ever, holding its disk, because Harnu will not delete a branch it cannot prove is safe. Shelving gives the **disk** back without touching the **work**: the folder goes, the branch stays, and everything that was only in the folder is saved first.

**It is on by default, and it starts by only reporting.** Shelving has its own switch (Settings → Cleanup → _Shelving idle worktrees_), independent of the autopilot. The first pass after you turn it on, or after a fresh install, **only reports** what it would shelve; nothing is removed until you press **Acknowledge first report** in the same section. A settings file that explicitly turned it off stays off.

**A shelved worktree comes back by itself.** Resume a session that ran in it, open a new session or a terminal in it, or have an agent do the same (`create_session`, `spawn_terminal`), and Harnu restores the folder first: same path, same branch, your uncommitted, untracked and gitignored files back as they were, and the session opens there with its history. Dependency folders such as `node_modules` are not saved, so the session's own setup installs them again. Scheduled workers never restore one. You can also press **Restore** on the **Shelved** card in Cleanup (below the Archives card), or click a session of the worktree (or press **Restore worktree**) in the **Shelved** section at the end of its repo group in the [sidebar](folders-and-worktrees.md#shelved-worktrees). If a folder is already standing at that path (a shelve that stopped halfway, or one you made yourself), Harnu **moves it aside** to `<path>.leftover-<time>` and says where, and never deletes it. The one exception is a folder [a bot needs](#worktrees-a-bot-lives-in): that one stays where it is. If the restore cannot work, nothing is started in any other folder: a Claude session shows why, a terminal reports it, and the Shelved row says what to do next (try again in a moment, close the session that is using the folder, or copy the command that makes a fresh worktree on the kept branch).

A worktree is shelved only if **all** of these hold:

- its branch is **not** strongly merged (a merged one is removed the usual way, see above, and leaves no trace);
- nothing has touched it for **3 days** (configurable): no transcript, commit, session activity or edited file;
- no session is open in it, none is working or waiting, and no Docker stack runs from it or shares it;
- no Keep mark (even a stale one), not on the never-clean list, not a repo's main checkout, not locked, no rebase, bisect or `git am` in progress, and no other worktree or checkout inside it;
- no session started elsewhere ever moved into it;
- no bot lives in it, and no routine of a bot is set to run in it;
- it is not on the Shelved list already (a checkout can stand where a shelved one was): shelving it again would give up the first archive;
- its repo's `WORKTREE.md` does not set `create:` or `remove:` (those repos allocate worktrees with their own scripts, and would reuse the slot).

What happens, in this order, and nothing after a step that failed:

1. Harnu saves the uncommitted and untracked files, the stash entries that name the branch, and the **gitignored files outside the dependency folders** (your `.env`, dumps, screenshots) in git's own archive refs (`refs/archive/…`), local only, never pushed, never expiring while the branch exists. Dependency folders are the ones the repo lists as `ephemeral:` in `WORKTREE.md` (`node_modules`, `vendor`, `.venv` and `venv` when it lists none), at any depth, because a setup command can rebuild them. If the saved files add up to more than 256 MiB, the worktree is **not** shelved.
2. It checks that the saved copy can bring the folder back exactly, against the folder as it is right now. If anything changed since the decision, it stops with nothing touched.
3. It deletes the folder for real (the trash would free nothing) and drops that worktree's own entry from git's list. The branch, the archive refs and the session list stay.

Shelving also stops itself: a cycle shelves at most 3 worktrees, a repository is worked on by one Harnu at a time, and after 3 failures in a row it switches itself off and tells you. The first cycle after you turn it on **only reports**: _"Found 4 idle worktrees that would be shelved (branches kept), 3.10 GB."_ Nothing is shelved until you acknowledge it.

Each shelve leaves a line in the journal at the bottom of Cleanup (with the command to recreate the folder) and one entry in the Activity bell: **Shelved `feat/x` — idle 9 d, branch kept**. A shelved worktree is not a removed one: its Claude transcripts are never listed as orphans.

To get a folder back by hand (if you prefer): `git -C <repo> worktree add <path> <branch>`. The files that were only in the folder are in the branch's `refs/archive/…/wip` and `…/shelve/ignored` refs. **The Archives card will not let you delete the archive of a shelved worktree**: it is the only copy of what was in the folder. The row's _Delete_ is disabled with "restore it first", and a **Restore first** button sits next to it. Agents see shelved worktrees in `list_cleanup` as `shelved`.

### Worktrees a bot lives in

A [bot](automations.md#bots) can live in a worktree. Its notes are then in `.harnu/bots/<name>` inside it, a folder most projects have git ignore, so the archive refs do not hold them. Harnu therefore never removes or shelves such a worktree on its own: not the autopilot, not shelving, not a merged or closed pull request, not an agent's `release_worktree`. The same holds for a worktree where one of a bot's routines is set to run, also when the routine is switched off. It waits in **Needs review**, and the reason says so.

- **To let it go, remove the bot first**: Automations, the bot's card, **Edit**, **Remove bot**. Its folder and notes stay on disk, but nothing warns about them any more: from the next scan on the worktree is treated like any other. So copy the notes you want to keep to another folder first.
- **You can also remove it as it is.** The confirm names the bot and says that its notes go to the OS trash with the folder. **Remove worktree** in the sidebar says so too, and there the notes are deleted for good, because it does not use the trash.
- **A worktree you have hidden in the sidebar** is never in Needs review. A sweep leaves it alone while a bot needs it, and says so. Unhide the folder to review it, or copy the notes and use **Remove bot**.
- **Dehydrate** only drops dependency folders and leaves the bot alone.
- **Only bots on your list count.** A removed bot, or a folder that only looks like a bot's, holds nothing back.
- **Harnu asks the list again right before the folder goes.** A bot you make while a cleanup is running, or while a confirm is open, is not taken with it: Cleanup stops at that worktree and says that it changed since you confirmed, and **Remove worktree** in the sidebar shows the bot and waits for another click.
- **Restoring a shelved worktree leaves a bot's folder where it is.** Say you made the worktree again by hand and gave it a bot. What happens depends on what stands there:
  - **A checkout of the same branch.** Sessions, terminals and the bot run in it as it is. If the archive holds nothing but commits that the checkout has too, the worktree counts as restored and leaves the Shelved list. If it holds more, such as changed or new files, a stash or a `.env`, the worktree stays on the list, so its archive cannot be deleted. **Restore** then says that this work is still in the archive. Move the bot's folder away and press **Restore** again to bring all of it back, `.env` too.
  - **A checkout of another branch.** Sessions, terminals and the bot run in it as it is, and the shelved one stays on the list. To restore it, move the folder yourself first.
  - **Anything else.** Nothing starts there, and the Shelved row says why. Move the folder yourself, then press **Restore**.
- **If Harnu cannot read its list of bots**, for example because the file is damaged, it cannot tell, and every finished worktree waits in Needs review until the list can be read. A shelved worktree with a folder in its place is not restored either: nothing starts there, nothing is moved, and it stays on the Shelved list. Try again in a moment, or move the folder yourself.

`git worktree remove` in a terminal knows nothing about bots and deletes the notes for good.

### When a PR merges or closes

Harnu remembers which pull request each worktree opened: when a session in a worktree runs `gh pr create`, the PR is tied to that worktree. With the switch **Settings → Cleanup → When a PR merges or closes** turned on for a repo (it is **off by default**, one switch per repo), Cleanup acts on that PR:

- **When it merges**, the worktree is released for cleanup at once, as if you had skipped the grace period, and the next autopilot cycle cleans it. This needs GitHub to report the PR merged at the worktree's own commit; a commit added after the merge stops it. It only happens while the autopilot is on, past its first report and not paused.
- **When it closes without merging**, the worktree is shelved at once instead of after days idle (see Shelving above). This needs shelving on and past its first report. The worktree stays in its repo's Shelved section and comes back the usual way.
- **The session that opened the PR** is archived first when it is the only session there, is idle and has not been used since the merge or close. Any other session, a session that is working, waiting on an approval or holding a Your move card, keeps the worktree as it would today. Harnu archives it at most once per pull request: if you restore it, it stays open and the worktree waits for you to close it.

Every other rule still applies: uncommitted or unpushed work, a Keep mark, a nested worktree, a bot that lives there and the rest still stop it. Each release or early shelve leaves one line in Activity naming the PR, the branch and any session it archived. When a PR closes without merging, archiving its session leaves a line of its own, because the shelve can come later.

If an idle worktree is shelved while its PR is still open, the PR stays tied to it: restore the worktree and it is still released when the PR merges. A PR that merged or closed before you restored the worktree no longer does anything to it, so a folder you bring back is not shelved or cleaned again for that PR. Agents see the tied PR as `pr` in `list_cleanup`.

### Docker: pausing and garbage

Docker can run out of room long before the disk does: it hands out a limited number of private networks, and a pile of leftover stacks and empty networks uses them up, so the next `compose up` fails. Cleanup is getting its own part in keeping that from happening, with its own switch (Settings → Cleanup → _Docker: pausing and garbage_), separate from the autopilot's and from shelving's.

**What it is for.** A stack that has sat idle for a couple of hours is **Paused**: brought down so it stops holding a network, never deleted, with its volumes kept; you bring it back with the `compose up -d` command Harnu records. Empty compose networks, and the stacks of worktrees that no longer exist, are cleared because they can only be regenerated. A volume is never removed this way.

**Garbage.** Cleanup pauses idle stacks and clears Docker garbage, both only after you have acknowledged the first report. Two kinds of leftover are removed:

- **Empty compose networks**: a network that belongs to a compose project, has no container attached (running or stopped), and that no stack on the machine declares `external`. `compose up` recreates it the next time it is needed. If Harnu cannot read one stack's compose file, it keeps every empty network, because it cannot rule out that this stack needs one.
- **Orphan stacks**: the containers of a stack whose folder no longer exists. A running one is stopped first (a normal stop, never a kill), then its containers are removed. A stack whose worktree was **shelved** is not an orphan: its folder is gone on purpose, and Harnu leaves it alone. If the list of shelved worktrees cannot be read, no stack is removed.

**Volumes are always kept.** Nothing here ever removes a volume, and it never runs `docker volume rm`, `prune` or a forced removal. The volumes of a removed orphan stack stay in Docker, and the journal line names them and says they belonged to a worktree that is gone, so you can find them later.

**Pausing.** Cleanup pauses idle stacks on its own. A pause is `docker compose down`, never with a volume removed, and Harnu records the ports the stack held and the `docker compose … up -d` command that brings it back (see [Paused stacks](containers.md#paused-stacks)). Before it acts it checks the stack again and refuses, saying **changed since decided**, if anything moved. It never pauses on its own a stack with an anonymous volume, or a database with no volume on its data path, because bringing those down would lose data.

**When Cleanup pauses a stack.** All of these must hold:

- the stack belongs to a worktree (never a main checkout, an unknown stack or an orphan) and has been idle for **2 hours**, counted from the newest of the last session activity in its folder and the last time its containers started or stopped;
- it was started at least **30 minutes** ago, so a stack you just brought back by hand is left alone;
- fewer than **6 stacks an hour** have been paused (counted from the journal, so a restart does not reset it), and at most 5 in one pass; the longest idle goes first.

**What protects a stack.** Cleanup leaves it running when:

- a working session: a session in its worktree is working or waiting for you;
- the worktree has a **Keep** mark, or is on your never-clean list. This holds even when Docker is out of room. An open pull request does **not** protect a stack: waiting work is the normal case;
- its containers are busy: CPU or disk and network traffic above the idle floor, or a container restarted while it was being watched;
- one of your Harnu browser panes is open on one of its ports (`localhost:PORT`);
- something on this machine has an open **connection** to one of its published ports;
- Harnu could not read one of these facts (docker busy, no way to list connections on this system): when it cannot tell, it does nothing.

**Pause, then shelve.** A worktree whose only stacks are Paused no longer counts as having a stack running, so the next shelving pass can shelve it when it has also been idle long enough. A worktree with a running stack still cannot be shelved.

**Each pause is told.** One notification: "Paused `proj` — idle 3 h · bring back: `docker compose … up -d`".

**The capacity watcher.** Docker hands out a limited number of network slots, and a machine with many compose stacks can run out: every `compose up` then fails. Harnu counts the free slots (from Docker's default address pools, or the ones in `/etc/docker/daemon.json`) when a network is created or removed and at least every 30 seconds, not only on the hourly pass. At **3 free slots or fewer** (the low-water mark) it acts at once: first the empty networks and orphan stacks, then the stacks idle the longest, one at a time, checking the free slots after each, until more than 3 are free. The rules above still hold under pressure, including the 2-hour idle floor, the 30-minute minimum age, the Keep mark and the limit of 6 pauses an hour, so a squeeze never makes Cleanup pause a stack you are working on. On **Docker Desktop, a rootless engine or a remote one**, Harnu cannot count the slots; it then does nothing about capacity and the Docker card says why, while the hourly pass keeps clearing garbage and pausing idle stacks.

**When there is nothing left to free.** If the free slots are at or below the mark and Cleanup has nothing it may free (everything left is protected, too recent, or over the hourly limit), one **Activity** entry says so right away, and a remote push goes out if you set one up. When no slot is left, there is one more. Neither is repeated until the free slots have been above the mark again. The heads-up is a warning, not an action, so it also fires while the Docker switch is off or **Pause all autonomous cleanup** is on (on engines where the slots can be counted). Cleanup does nothing in that state, so the entry says that automatic cleanup is off or paused and nothing will be freed on its own. The first report works the same: before you acknowledge it, the watcher only records what it would do. If a session of yours reports that `compose up` failed on an address pool or a port, it raises a blocker on its step and waits for you.

**It starts by only reporting, like shelving.** The switch is on by default, but its first pass only records what it would do. Before you do, the section lists each network, orphan stack and idle stack the first pass would handle, with the reason. Nothing changes in Docker until you press **Acknowledge first report** in the same section. Turning the switch off and on again starts a new report-only pass. Its acknowledgement is its own: the one you gave the autopilot or shelving does not carry over.

**It stops itself.** One Docker pass handles at most 5 actions, only one Harnu at a time works on Docker (even if you run two copies), and after 3 failures in a row the switch turns itself off and tells you why, so you can fix the cause and turn it back on.

**Pause all autonomous cleanup.** The last row of the section is a master switch. While it is on, Harnu shelves nothing, does nothing in Docker and the autopilot cleans nothing. You can still clean by hand from the Cleanup screen. Turn it off and everything goes back to what each switch says; no acknowledgement is lost.

Everything Cleanup does to Docker on its own is written to the Containers journal with the actor `autopilot`, so it is easy to tell from what you or an agent did. Each line says why: "Removed empty network `app_default` — no containers", or "Removed orphan stack `app` — worktree gone, volumes kept: app_data". Before each removal Harnu checks again that nothing changed since it decided (a container attached, a verdict that moved, a worktree that was shelved in the meantime); if something did, it skips the item and says "changed since decided" instead of removing it.

### Before the first scan

Right after Harnu starts there is nothing to show until the first scan has run. Until then the screen says **Scanning your worktrees…**, the clean button reads **Scanning…** and is disabled, and nothing claims the workspace is clean. If that first scan fails, the screen says so with the error, and **Scan now** tries again.

### All clean

When a finished scan finds nothing to reclaim, the screen says **All clean** ("Nothing to reclaim. Autopilot checked 4 min ago."). The map is still there, showing only worktrees that are in use, so it still answers "where did my disk go?".

### Other leftovers

Below everything, **Other leftovers** keeps the older list for what is not a worktree: orphan **local branches**, **remote branches** and **hidden (archived) folders**. It also lists **transcripts of folders that are gone**: removing a worktree takes the folder but never the Claude transcripts in `~/.claude/projects`, so Cleanup finds the project folders whose every transcript names a folder that no longer exists, grouped by repo with their size, number of sessions and last use. **Delete** on a row (or **Delete all** on a repo) opens a confirm and moves them to the system trash, so you can restore them. Like a removed worktree, they only moved: the toast says **"0 B freed now · 4 MB in the trash"**, the **In the trash** strip counts them, and **Empty what Harnu moved to the trash** can empty exactly them; if the folder also holds Claude's memory notes the row and the confirm say so. A project whose folder still exists, one with a running or parked session, one written in the last 24 hours (a session may still be writing from another terminal), one whose transcripts do not all name a folder, and anything Harnu cannot read is never listed, and A folder counts as gone only when that is **proven**: Harnu removed it itself, git lists it as a worktree whose folder is gone, or it sat under a known worktrees folder (`.claude/worktrees`, or `<repo>-worktrees` beside a repo). Whichever it is, the worktree's own folder must be missing right now: an empty mount point or a dangling link where it was proves nothing. A folder that is merely missing (a project on a USB disk, an sshfs or network share that is not connected looks exactly the same) is listed apart under **Folder not found**, with its full path, and needs a stronger confirm: you must tick _I checked: this folder is really gone, not on a drive that's unplugged_ before **Move to trash** works. Harnu looks again right before the trash: a session that wrote more in the meantime keeps its folder. Each row has its checkpoint timeline, a verdict and, when it is harvestable, a trash button; **Sweep** cleans every harvestable one. The next sections explain the checkpoints and the sweep dialog.

**Digests of those sessions.** Before a transcripts row is shown, Harnu writes a [digest](project-memory.md#when-a-digest-is-written) of each of its sessions with at least three of your messages into the memory of the repo the worktree belonged to (20 per scan at most, oldest first), so trashing the transcripts does not lose what those sessions did. If a session still has no digest (no repo could be found for the folder, or the write failed), **Move to trash** is refused with "needs-undigested-confirmation" unless you tick the explicit "Trash without a digest" choice in the confirm; Harnu checks again right before the trash, so a digest that landed in the meantime lifts the refusal. Each transcripts row shows the result after the memory chip: a green **Digested** when every session that counts has a digest, an amber **N not digested** when some do not, and nothing when no session is long enough to be digested. The confirm lists how many sessions are not digested and where their digests are kept (the repo folder, or "No repository was found" when there is none). **Move to trash** stays disabled until you tick **Trash without a digest**; **Cancel** keeps the folder, and Harnu tries the digest again on the next scan.

## What "harvestable" means (Other leftovers, and the proof behind the groups)

> The worktrees on the map are sorted into the three groups above. The checkpoint timeline and the **harvestable / blocked / insufficient signal** verdicts below are what **Other leftovers** rows show, and the same proof (is it really merged, is the folder really clean) decides which group a worktree lands in.

Every candidate goes through a 7-checkpoint pipeline, shown as a small timeline on its row: **PR → Review → CI → Merged → In main → Remote gone → Local clean**. A checkpoint is green (proven safe), red (a real blocker), a dashed "?" (unknown — Cleanup won't guess), or dimmed (not applicable to this item's kind).

An item is **harvestable** only when it's provably merged into the default branch — either GitHub confirms the PR merged, or the branch's commits are a direct ancestor of `origin/main` (the merge-commit path, when `gh` isn't available or the branch never had a PR) — **and** its folder (if it has one) is clean: no uncommitted changes to **tracked** files, no unpushed commits. A branch that was squash-merged but whose upstream was later deleted still counts, since "merged into main" outranks the unpushed-commits check once that's proven.

Anything with uncommitted changes, unpushed commits, a still-open PR, failing CI, or no merge signal at all is either **blocked** (a real reason not to touch it) or **insufficient signal** (Cleanup genuinely doesn't know, and never deletes on a guess) — never silently harvestable. The line under the verdict says which: a blocked row names its first blocker ("uncommitted changes", "+1 more" when there are others — hover for all of them), and an insufficient-signal row names what went unanswered, or "no probe reached a verdict".

### Untracked files don't block, and don't disappear either

"Clean" means **tracked** files. A file git was never asked to track — a scratch note, a draft, a stray artifact — no longer makes a merged worktree unremovable.

It used to. Cleanup asked git one question ("does this worktree have any changes?") and got one answer that lumped both cases together, so a merged worktree holding a single untracked file rendered **blocked** with "uncommitted changes", its whole PR chain green and its trash button gone. On one real repo, that one conflation was blocking more worktrees than every gap in Cleanup's merge detection combined.

The two are now separate:

- **Tracked modifications still block, exactly as before.** An edit you haven't committed is unfinished work, and Cleanup will not offer to delete the folder holding it.
- **Untracked files are disclosed, not counted against the item.** The **Local clean** checkpoint stays green and its tooltip says how many untracked paths the folder holds, and the confirm dialog lists every one of them by name — grouped by worktree, never truncated to a count — before you confirm.

Nothing about them is silently discarded: untracked files are captured into the sweep's **wip** archive ref along with everything else that was never committed (see "Nothing is deleted before a copy exists" below). The one exception is anything matched by `.gitignore` — build output and installed dependencies are regenerable and are deliberately never archived, so if a folder's only untracked content is `node_modules`, that content is gone with the folder.

**Removing a worktree by hand is stricter, on purpose.** The **Remove worktree** dialog in the sidebar still refuses on _any_ uncommitted change, untracked files included. That path deletes on your say-so with no archive step behind it, so it keeps the blunter guard.

A worktree with a Harnu session currently running in it never shows up as a candidate — Cleanup won't offer to delete a folder you're actively working in.

## Detached worktrees

A worktree can be checked out at a bare commit rather than a branch — a **detached HEAD**. It happens more often than you would think: a `git checkout <sha>`, an interrupted rebase or bisect, a tool that cut the checkout without a branch.

Cleanup used to leave these out of the list entirely. On one real repo that was 15 of 48 worktrees holding 7 GiB — a third of the checkout disk, invisible. Silence read as "nothing there", which was the opposite of the truth.

They now get a block on the map of their own, in **Needs review**, showing the folder and how much disk it takes, and a panel that says how old the commit it sits on is. (The commit sha itself is recorded but not yet on the row — it needs a slot on the meta line that doesn't exist yet.) Because there is no branch, there is no PR, no ancestry and no remote to check — so every branch checkpoint reads as "not applicable" rather than borrowing an answer from a branch that happens to point at the same commit.

**A detached worktree is never ready to clean, but you can remove it from Needs review.** It is never part of the hero button and the autopilot never touches it: with no branch there is no merge proof to stand on, so Harnu will not decide by itself that it is safe. You decide. Select it and choose **Remove** (or press **R** in its panel). The confirm is the red one, and a detached row in it reads `detached at <short sha>`, with one extra line: _the commit stays under `refs/archive/detached/…`, and `git worktree add` brings it back._

What happens when you confirm, in this order, and nothing after a step that failed:

1. Harnu writes the refs, named after the time of the removal, the folder and the commit it was on (with no branch to name them, the folder and the commit are the key; the short sha is the first 12 characters, the same ones the dialog shows). The time (UTC, `yyyymmddThhmmssZ`) is what dates the archive in Cleanup:

   ```
   refs/archive/detached/<time>/<folder>-<short sha>/tip             # the commit it was on, even if no branch holds it
   refs/archive/detached/<time>/<folder>-<short sha>/wip             # everything uncommitted or untracked, if there was any
   refs/archive/detached/<time>/<folder>-<short sha>/reflog/<sha12>  # one per line of commits only this worktree's HEAD history reaches (its newest commit)
   ```

   Refs an older Harnu wrote have no time (`refs/archive/detached/<folder>-<short sha>/…`); they are listed as one archive of unknown age, and restore the same way.

   The `reflog` refs matter when you committed while detached and then moved on (`git checkout <other>`): that commit is on no branch, and only the worktree's own history of where HEAD has been mentions it, which goes with the folder. Harnu keeps each one reachable.

2. The folder goes to the system trash and is unregistered from git. No branch is deleted, because there was none.

If any ref cannot be written, the removal is refused before anything is touched (`archive-failed`, with the reason) and the folder stays exactly where it was.

Two things stop it before it starts, each with a reason in the panel rather than a silent "0 cleaned":

- **A rebase, bisect or `git am` in progress** (on a detached worktree or on a branch one: `git am` keeps HEAD on its branch). Their unfinished state lives in the folder and would be trashed with it, so Remove is not offered until you finish or abort the operation. The panel names the command: `git -C <path> rebase --abort`, `bisect reset` or `am --abort`. Then **Scan now**. If Harnu refused it more than once, it moves to Needs review and keeps saying so until you do.
- **A session running in it, a lock, a nested checkout**, like any other worktree.

The confirm dialog names the untracked files of each folder (they are in no commit, and the `wip` ref is where they are kept): the first 10 per row, then "and N more" with the whole list on hover, and one total for the dialog. Every path is saved whether it is named or not.

If the history holds more than **500 separate lines of commits** (500 tips: a run of commits on top of one another counts once) that no branch, tag or ref reaches, the removal is refused with `reflog-limit` and nothing is removed, not even the `tip` and `wip` refs, rather than keeping only some of them. Keep the ones you want with `git branch <name> <sha>`, or remove the folder yourself. **Close session and remove…** counts those tips first, before it closes anything, so a worktree over the limit is refused with `reflog-limit` and its session stays open.

A removal that stopped partway and is tried again within a day writes into the archive the first attempt made (same folder, same commit), so its reflog commits and working states stay in one row. Removing a folder with the same name at the same commit days later makes a second, separately dated archive. A `wip` with different files than the one already under the same name (a retry within the same second) does not overwrite it: the earlier one moves to a sibling ref, `…/wip-<yyyymmddhhmmss>` (with `-2`, `-3`… added when that name is already taken, so a sibling is never overwritten), so `git show …/wip` is always a plain diff against the tip and nothing is lost. List every earlier one, in both the dated and the older layout, with `git for-each-ref 'refs/archive/detached/**/wip-*'`.

To get one back (list them with `git for-each-ref refs/archive/detached`; an older archive has no `<time>/` level):

```bash
# the commit, as a worktree again
git worktree add <path> refs/archive/detached/<time>/<folder>-<short sha>/tip

# the uncommitted work too
git worktree add <path> refs/archive/detached/<time>/<folder>-<short sha>/wip

# the commit as a branch you can keep working on, or a commit only the history held
git checkout -b <name> refs/archive/detached/<time>/<folder>-<short sha>/tip
git checkout -b <name> refs/archive/detached/<time>/<folder>-<short sha>/reflog/<sha12>
```

The cleanup journal line for it carries the first command ready to copy. If a removal stops after the folder was trashed, the panel says which step and shows `git worktree prune`; the refs already hold the commit.

It is listed in **Needs review**, with "Detached HEAD, so there is no branch to judge." as the reason — unless a Harnu session is running in that folder, in which case Cleanup hides it while the session is live, exactly as it does for every other folder in use. Most of its disk is usually installed dependencies, and **Dehydrate** reaches detached worktrees like any other (see below) — it needs no branch. If you would rather keep the checkout, attach it to a branch (`git switch -c <name>`) so the normal checkpoints apply.

## Dehydrate: reclaim dependency space without deleting work

On one real repo, the `.git` directory for 141 branches was 78 MiB, and the worktree checkouts were 19.71 GiB — of which `vendor/` and `node_modules/` were **17.48 GiB, 93%**. Deleting branches reclaims essentially nothing; the disk is installed dependencies. And sweeping needs a merged, clean worktree, which almost none of them were.

**Dehydrate** removes a worktree's installed dependencies and leaves everything else exactly as it was: the checkout, the branch, every uncommitted edit, every untracked file. It is the one Cleanup action that works on a **blocked** row, because a dependency folder git ignores is not work. It works on detached-HEAD worktrees too.

### What gets removed — and what never does

A folder is removed only when **all four** of these hold. If Cleanup can't prove one of them, it keeps the folder and tells you why:

1. **It is listed as ephemeral** — in `WORKTREE.md`'s `ephemeral:` list, or by default `node_modules`, `vendor`, `.venv` and `venv` (see [Folders & worktrees](folders-and-worktrees.md)). Build output like `dist`, `target` or `.next` is not in the default: `setup` installs, it doesn't build, and a Rust `target/` can be an hour of compilation. Add those yourself if you want them dehydrated.
2. **Git ignores it** (`git check-ignore`).
3. **Git tracks no file inside it** (`git ls-files`) — checked separately from the ignore rules. A PHP project that commits `vendor/` keeps it, full stop.
4. **No session is running in the worktree** — including one idle at its prompt. This is checked again at the moment you confirm, not just when the list was scanned. Harnu can only see sessions it manages: a plain shell or an IDE terminal open in that folder, outside Harnu, is invisible to this guard.

A symlinked folder (for example a `node_modules` your manifest's `seed.link` shares from the main checkout) is kept too: removing a link frees nothing, and `setup` wouldn't recreate it.

Kept folders are listed in the confirm dialog with their reason ("vendor — tracked by git — never removed"). On the row, hover the second line (the kind · age · size line) to see them.

### Deleted outright — not moved to the trash

Everything else Cleanup deletes goes to the system trash. Dehydrate doesn't, on purpose: the trash is on the same disk, so trashing a dependency folder would free nothing until you emptied it, and the space Cleanup told you it reclaimed would be a fiction. The confirm dialog says so before you click. The way back is the worktree's own install, not the trash.

### Rehydrate

A dehydrated worktree reads **dehydrated** in its panel and offers **Rehydrate** (the package-with-a-plus icon), which re-runs the `setup` commands from the repo's `WORKTREE.md` in that worktree — the same recipe Harnu used to create it. While it runs the row reads **rehydrating…**. If a step fails, the notification names the stage, the exact command, and whether the tool was missing (with the `PATH` Harnu's setup shell searched) or ran and errored — the same report worktree creation gives you.

**Installs can rewrite tracked files.** `npm install` rewrites `package-lock.json`; `composer update` rewrites `composer.lock`. A clean worktree could come back **blocked** — with Cleanup as the cause. So rehydrate compares every tracked file before and after, and if the install changed any, the notification names them and the row says **rehydrate changed package-lock.json** until you commit or revert it. Using `npm ci` / `composer install` in `setup` avoids this.

**No `setup`, no rehydrate.** A worktree whose manifest declares no `setup` can still be dehydrated, but Cleanup can't bring its dependencies back — you'll run your own install. Its Dehydrate button says "Harnu cannot rehydrate it" before you click, the confirm dialog says it again, and afterwards the row reads **dehydrated · no setup** with no Rehydrate button.

### Dehydrating many at once

Select several Needs review blocks and click **Dehydrate** in the selection bar: it opens one confirm dialog listing every worktree, what will be removed from each, and the total. A single worktree is **Dehydrate** in its side panel or in its Needs review row. A worktree that is In use is offered Dehydrate once its last commit is at least a week old. That one-week threshold is the `dehydrateIdleDays` setting in `reaper-prefs.json` in Harnu's settings folder; there's no control for it in **Settings → Cleanup** yet. Dehydration is always something you click; Cleanup never dehydrates on its own.

### How big, and how honest the number is

Every folder row now shows its size, and the Dehydrate button's tooltip says how much it frees. Sizes come from `du`, cached between scans. Three things to know:

- **On Windows there are no sizes.** Cleanup doesn't guess: the button says "Dehydrate" without a figure and the dialog says "size unknown". Deep `node_modules` folders on Windows can also fail to delete (`EPERM`, long paths); when one does, the dialog shows that folder's error and the rest go ahead.
- **pnpm's figure is materially wrong.** pnpm hardlinks packages from a global store, so `du` counts those bytes in full — but removing `node_modules` frees none of them until you prune the store (`pnpm store prune`). For npm and Composer the figure is honest. If you check it against `df`, this is why they disagree.
- **A figure can be up to a few hours stale** for a worktree whose top-level folders haven't changed; a dehydrate or rehydrate always refreshes it.

Each row is labelled with the shortest thing that identifies it: the branch name for branches and worktrees; for an archived folder or a detached worktree — neither of which has a branch — its path relative to the repo when it lives inside the repo, and otherwise the folder's own name. Harnu's own managed worktrees sit at `.claude/worktrees/<name>` inside the repo, so that is the usual shape. Hover the row — in Cleanup or in the confirm dialog — to see the full path on disk in a tooltip.

## Deleting something

Worktrees are cleaned through the hero button, **Clean now**, or **Remove selected**, described above. The leftover branches and folders under **Other leftovers** share one confirm dialog, whether you click the trash icon on a single row or **Sweep** (which bundles every currently-harvestable one). Both paths follow these rules:

- **Folders go to the system trash**, not permanent deletion — recoverable the normal OS way.
- **Local branches stay recoverable via `git reflog`** for about 30 days, git's own default.
- **Remote branches are opt-in and off by default.** If any item in the batch would also delete a branch on `origin`, the dialog shows an amber warning and a toggle you have to turn on explicitly — deleting something on a shared remote never happens silently, even inside a bulk sweep.
- Every action — success or failure — is written to the **cleanup journal** at the bottom of the view, with a one-click "copy restore command" (`git branch <name> <sha>`) for anything that turns out to be needed back.
- If an item fails partway through (say, git refuses the branch delete), the dialog keeps that failure visible with its exact error instead of hiding it behind a generic "something went wrong."

## Nothing is deleted before a copy exists

Before Cleanup trashes a folder or deletes a branch, it writes what would be lost into two git refs that outlive the sweep. If the archive can't be written, that item is abandoned with the reason shown — Cleanup never deletes and then discovers it couldn't preserve.

The two refs live under a namespace of their own, one per branch per sweep:

```
refs/archive/<branch>/<timestamp>/tip   # the branch tip — the commits
refs/archive/<branch>/<timestamp>/wip   # the working state — what the tip does not hold
```

The **wip** ref is the one that matters most. A branch tip preserves commits, and the work people actually lose is the work that was never committed: modified files, and untracked ones — that half-written ADR that existed nowhere else. Cleanup captures both, from the worktree exactly as it stood the moment before deletion.

**Files matched by `.gitignore` are not archived.** That's deliberate: `node_modules`, `dist`, and build output are regenerable, and leaving them out is why archiving every branch in a large repo costs tens of megabytes instead of tens of gigabytes.

Your own `git stash` stack is never touched. The stash is shared across every worktree in a repo, so Cleanup builds its archive commit directly instead — running a sweep can never collide with a stash you or another session pushed.

### Getting something back

List what was preserved, for one repo:

```bash
git for-each-ref --format='%(refname) %(committerdate:short)' refs/archive/
```

The cleanup journal records both ref names on every entry too, so you can go straight to the one you want.

To recover the uncommitted work, check the **wip** ref out into a scratch worktree and copy out what you need:

```bash
git worktree add --detach /tmp/recovered refs/archive/<branch>/<timestamp>/wip
```

To bring the branch itself back, use the tip:

```bash
git branch <branch> refs/archive/<branch>/<timestamp>/tip
```

These refs are permanent until you remove them — `git gc` will not collect them, because they're real refs. When you're sure you don't need one, delete it with `git update-ref -d <refname>` (or drop a whole sweep with `git for-each-ref --format='%(refname)' 'refs/archive/<branch>/**' | xargs -n1 git update-ref -d`).

## Degraded mode without `gh`

Cleanup works without the GitHub CLI installed, just with less certainty: PR/review/CI checkpoints show as "not applicable" instead of green, and the merge decision falls back to git alone. A branch Cleanup cannot prove is merged shows **insufficient signal** and stays locked — Cleanup never invents a merge signal just because `gh` isn't around to contradict it.

Falling back to git used to mean one check — is this branch an ancestor of the default branch? — and on a repo that squash-merges, that check is false for essentially everything. Squashing rewrites the branch's commits into one new commit on `main`, so the branch's own commits are not in `main`'s history and never will be. On one real repo the ancestor check was true for **2 of its 141 branches**. Every other merged worktree read as unmerged, and without `gh` there was nothing to correct it.

So there are now two git-side checks:

- **Is the branch an ancestor of the default branch?** The cheap one. True for ordinary merge commits and fast-forwards.
- **Does the branch's content already exist in the default branch?** Cleanup takes the branch's net diff against where it forked, reduces it to a _patch id_ — a fingerprint of the change itself, independent of commit hashes — and looks for that fingerprint among the default branch's recent commits. A squash commit has exactly that fingerprint, which is how a squash-merged branch is recognized with no PR data at all. On that same repo this recovered **19 branches** the ancestor check missed.

Three things about the second check are deliberate, and worth knowing when you read a row:

- **Only a match counts.** Finding the fingerprint proves the branch's work is in the default branch. _Not_ finding it proves nothing — a merge that resolved conflicts changes the diff, and Cleanup only looks back a bounded stretch of history. A branch it can't prove reads **containment not proven**, never "not merged".
- **An empty branch is not a merged branch.** A branch whose net change is nothing at all — a commit and its revert — has no fingerprint to match, and Cleanup treats that as unproven rather than as containment.
- **It writes nothing.** The check only reads diffs. Scanning is inventory, and a background scan that runs every hour must not leave anything behind in your repos.

### When two branches share one upstream

Branch off a branch you've already pushed, never push the new one, and both local branches track the same remote branch. Cleanup can follow that link to find a PR the second branch would otherwise have no record of — but a PR found that way is only credited when the branch's tip is actually the PR's head commit, or its content is provably in the default branch. Otherwise the sibling branch would inherit "merged" from a PR it has nothing to do with, while still carrying commits nobody has merged. This is headroom rather than a common win: on the repo that motivated it, it recovers nothing, and that is the guard working.

An uncredited PR still shows on the sibling's row, because the relationship is real — if that upstream has an open PR, you want to know. But it is labelled as what it is: the PR step reads **PR · upstream**, and the PR, Review, CI and Merged checkpoints are drawn **hollow** instead of solid. Hover one and it tells you the fact comes from a shared upstream, not the branch's own PR. A solid green or red dot is always a fact about the branch itself. **In main** doesn't read an uncredited PR either: without a PR of its own, a branch whose containment can't be proven shows **containment not proven** rather than "not merged".

### "Not applicable" now means Cleanup actually looked

There are two different reasons Cleanup can have no PR to show you, and it used to render them identically.

It asked GitHub for the 100 most recent pull requests and read anything missing from that answer as _there was never a PR_ — the dimmed "not applicable" checkpoints. On a repo with 169 PRs that inference was wrong for every branch whose PR merged more than 100 PRs ago: `gh` had not been silent, it had been cut off. Those worktrees showed a fully dimmed PR chain and never became harvestable, no matter how cleanly they had merged. On one real repo the 100-PR window covered 11 of its 143 local branches.

Now:

- **Cleanup asks for the whole list**, not the first hundred. On any repo below a thousand PRs that alone ends the problem.
- **When the list still comes back capped, Cleanup says so.** A branch it has no answer for reads **unknown** — the dashed "?" — rather than a confident "not applicable". Hover that PR step and it tells you why: "PR list was capped". A dimmed PR checkpoint now means Cleanup saw the complete list and your branch was not in it.
- **It fills the gaps by asking about individual branches**, a handful per scan, worktrees first. What it learns is remembered between scans — both the PRs it finds and the branches that genuinely never had one — so it doesn't re-ask the same questions on every hourly background scan. Anything it hasn't got to yet stays honestly unknown rather than being asserted either way.

A branch stuck at "PR list was capped" resolves itself on a later scan, or immediately if you hit **Scan now** — which also re-asks about branches it had previously concluded had no PR, in case one has since been opened.

## Automatic cleanup (the autopilot)

The autopilot cleans **Ready to clean** worktrees on a timer, with no click. It is **off** until you turn it on (the **Enable autopilot** banner, or Settings → Cleanup), and it only ever acts on the first group in the table above.

**"Merged for real"** is stricter than a green merged checkpoint. It means git itself shows the branch's work is in the default branch (as an ancestor, or as the same change squashed), or GitHub says the pull request merged **and** that pull request's last commit is the commit the worktree has checked out, or a later commit that still contains everything the worktree has, with the pull request's changes shown to have reached the default branch (merged straight into it, or into a base pull request that itself merged into it). Harnu never downloads anything for this check: if the pull request's last commit is not in your clone, the worktree stays in Needs review. A branch that kept getting commits after its pull request merged therefore lands in Needs review, not Ready to clean. A branch whose remote was deleted after a closed pull request is also Needs review, never Ready to clean.

**"No session"** means no running process. A past conversation in that folder, or a parked session, does not block cleaning. A session that is open but idle moves the worktree to Needs review, because Harnu never ends a process on its own.

### The first run only reports

Turning the autopilot on does not clean anything. The first cycle runs the same checks and stops at the count: _"Found 12 ready items, 6.0 GB — enable autopilot?"_ This is the banner described above. Nothing is deleted until you acknowledge that report. Turning the autopilot off and on again starts over: the first cycle after it is back on only reports. From the next cycle on, it cleans, at most **20 worktrees per cycle** by default (the oldest first; the rest wait for the next cycle). A cycle that cleaned something posts one notification with how much it freed.

The cycle runs on the same timer as the background scan, right after it, so switching the background scan off also stops the autopilot. A cleaning job you started by hand takes priority: a cycle that comes due waits for it, and a manual request made during a cycle waits for the cycle.

### What a worktree cleanup does, in order

For each worktree, one at a time, stopping at the first problem for that worktree only:

1. Check again that nothing changed since the scan (a session started, the branch got a new commit, a container came up, the grace period no longer holds). If it did, the worktree is skipped and shows up again on the next scan.
2. Stop and remove the Docker containers that run only from this worktree. A stack that also runs from somewhere else is never touched, and the worktree moves to Needs review.
3. **Keep the volumes.** Cleaning a worktree, by hand or automatically, never removes a Docker volume: Harnu could not reliably prove that a volume belongs to only one worktree (a compose file in a subfolder, a `name:` in the compose file or a project name shared with the main checkout all fooled the check). Once the worktree is gone its volumes show up under orphan volumes in Needs review, with their size and compose project, for you to remove one by one.
4. Remove installed dependencies.
5. Archive the branch tip and the working state, then move the folder to the system trash, remove that worktree's own registration from git (never a repository-wide prune, which could also drop the entry of a worktree on an unmounted drive) and delete the local branch.

A cleanup never deletes anything permanently: the folder goes to the system trash or stays where it is. If Harnu cannot find this worktree's own registration in git (for example because the registration is ambiguous or locked), the worktree is left untouched and shows up in Needs review with the reason, before anything was moved.

A worktree you locked in git (`git worktree lock`) is listed in Needs review as _"This worktree is locked in git"_ and is never cleaned. Before a cleanup starts, Harnu also checks that git can unregister the worktree; if it cannot, the worktree is refused before any container is stopped or any dependency removed.

If Harnu cannot read Claude's transcripts folder, or cannot tell which folder a transcript belongs to (including a `~/.claude` folder whose `projects` folder is missing), it assumes the activity may be in your worktree: with the folder unreadable nothing is _Ready to clean_ until it can be read, and an unattributable transcript counts for every worktree whose path could have produced it.

Remote branches are never deleted by the autopilot. If a step fails, the worktree appears in Needs review as _"Cleanup stopped at trash: …"_ and the autopilot leaves it alone for a day.

### Docker housekeeping

In the same cycle, when the Docker cache setting is on, Harnu runs `docker builder prune` for build cache older than the max age (7 days by default) and `docker image prune` for dangling images, and adds the bytes they report to the cycle's total. It never runs `-a` variants, so an image a stack uses is never removed.

**Orphan volumes are not cleaned automatically.** A volume that no container uses and whose compose project's folder no longer exists is listed in Needs review with its size, its compose project and the reason "no known worktree". That includes the volumes a worktree cleanup left behind: Harnu remembers which folder each cleaned worktree's project ran from, so they are recognized even though the containers are gone. It is removed only when you ask for it and confirm. Harnu keeps a volume when it cannot tell whether it is orphaned: a folder that still exists pins the compose project name (by its folder name, or by a name written inside it: `COMPOSE_PROJECT_NAME` in any file called `.env`, or the top-level `name:` of any file named `compose*.yml`, `compose*.yaml`, `docker-compose*.yml` or `docker-compose*.yaml`, in the folder or up to three folders below it, skipping `node_modules`, `vendor`, `.git` and `.venv`; a `${VAR}` in a name is read from the `.env` next to that file), a folder it cannot read counts as existing, and a project whose folder it cannot learn is left alone. If a name written in a known folder cannot be resolved (a `${VAR}` with no value beside it), no volume is provably unrelated to it, so Harnu lists no orphan volumes at all until the name can be resolved.

### Removing a Needs review item on purpose

Needs review items are removed only after you confirm, and the confirmation is for what you were looking at: if the worktree changed between your click and the job (a new commit, a Docker stack that started, a different reason it is listed), Harnu refuses it with _changed since you confirmed_ and you look again. Confirming one item never confirms another, and an orphan volume needs its own confirmation. The same check applies to a worktree you remove by hand that Harnu already considers finished. Before anything is stopped or deleted, Harnu writes the branch tip and the working state (tracked and untracked files) to `refs/archive/…`; if that fails, nothing is touched. It still refuses a worktree with a running session, a folder whose Docker stacks changed since the scan, a main checkout, a path on your never-clean list and a detached worktree with a rebase or bisect still in progress (see [Detached worktrees](#detached-worktrees)). A branch is then deleted even though git does not consider it merged, because its tip is archived; a detached worktree has no branch, so its commit is archived under `refs/archive/detached/…` instead and nothing is deleted from git but the registration.

### What you can get back

| What                                        | Restorable? | How                                                                                                                                                                                                                           |
| ------------------------------------------- | ----------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Code, uncommitted work and the local branch | Yes         | The `refs/archive/…` refs and the system trash (`refs/archive/detached/…` for a detached worktree, which has no branch). The cleanup journal line carries the command.                                                        |
| Containers                                  | Yes         | `docker compose -p <project> --project-directory <folder> up -d`, while the folder exists.                                                                                                                                    |
| Dependencies                                | Yes         | Rehydrate, which re-runs the repo's `setup`.                                                                                                                                                                                  |
| **Volumes**                                 | **No**      | A removed volume and its data are gone. This is the only step that cannot be undone, so no cleanup ever does it: a volume is removed only when you confirm that one volume, and Harnu checks it is still what you were shown. |

On Windows, sizes are not measured, so the report shows counts without a byte total. pnpm's hard-linked store means removing `node_modules` frees less than the figure shown until the store is pruned.

## Automatic background scans

Cleanup doesn't need to be open to keep working. By default it re-scans every known repo once an hour and quietly records a notification-center entry — no toast, no sound, no OS alert — whenever the scan finds items that just became harvestable. Open the notification to jump into Cleanup.

Everything about the background scan is tunable in [Settings → Cleanup](settings.md#cleanup):

- **Automatic background scan** — turn it off entirely if you'd rather trigger scans manually with the **Scan now** button. This also stops the autopilot.
- **Run every** — 30 minutes, 1 hour (the default), 6 hours, or daily. One timer drives the scan and the autopilot, so there is one setting for both.
- **Notify when items become harvestable** — turn off the notification-center entry if you'd rather just glance at the footer icon when you feel like it.
- **Minimum age** — wait this many days after a branch becomes harvestable before flagging it, useful if you don't want to be told about something the moment its PR merges.
- **Protected branches** — extra branch names (beyond the repo's default branch) that Cleanup never scans, comma-separated.
- **Never delete remote branches** — a kill switch. Turning this on hides the remote-delete toggle in the sweep dialog everywhere, _and_ Harnu itself refuses any remote deletion while it's on, even if something upstream asks for one — the setting is enforced, not just hidden.

The background scan uses the same classifier as **Scan now** and respects the same live-session guard: a folder with a running Harnu session is never touched, scheduled or not.
