# Scheduler

A worker is a prompt that runs itself on a schedule, in one or more of your projects, without you opening a session. Point it at a repo and tell it what to do — "check if there's a new PR and review it," "look for anything stale in the roadmap" — and it fires every few minutes or hours, or on the days and times you pick, unattended, for as long as Harnu is running.

## What a worker actually is

Every time a worker is due, Harnu starts a brand-new, invisible `claude -p` process: it reads the worker's prompt, does its work, prints a result, and exits. It is **not** a session — it never shows up in your sidebar, in the fleet, or in the Approval Inbox, and you cannot open it mid-run to see what it's typing. Harnu only keeps the process's own stdout and turns it into a run record afterward.

Nothing carries over from one run to the next. A worker has no memory of its previous tick unless you turn on **Remember last run** (below), or the prompt itself is written to check something persistent, like the repo or the roadmap board.

## Opening it

Click the **Scheduler** icon (a clock) in the footer. It is grey when nothing is running and turns green the moment a tick is in flight; its tooltip says how many ("Scheduler: 2 running"). Click it from either state to open the takeover. The × in the header, or selecting a session in the sidebar, closes it again.

Inside: a worker list on the left, **grouped by folder**, and the selected worker's detail on the right, with **Runs** and **Settings** tabs.

### Reading the list

With a few dozen workers across several repos, the list is built to answer "which folder, and is anything wrong?" at a glance. Top to bottom:

- **Search and chips.** The search field ("Filter workers or folders") matches a worker's name, its folder and its prompt. Under it, the chips **Running · Failing · Waiting · Off** each show a live count and filter the list; click one to filter, click it again to clear. **Failing** covers a worker whose last run failed, a worker Harnu has **paused** (see "When a worker fails" below), and one an older Harnu switched off after repeated failures; **Off** is only the workers you switched off. Folders with nothing left to show disappear while a filter is on. If nothing matches, the list says so and offers **Clear filter**.
- **Collapse all / Expand all.** The small button to the right of the search folds every folder to its header, or opens them all again.
- **One row per project.** A worker that runs in three projects shows one row under each of the three folders. Each row has that project's own next run, pause and run history; the name, pin, switch, model and mode are the worker's, so changing one changes all three rows. Selecting any of them opens the same worker. Deleting it removes it from every project, and the confirmation says so.
- **Up next.** The next four runs due across all your folders — how soon, the worker, and its folder in the folder's colour. A worker that is running shows **now** in green. Click the **Up next** header to fold it to a single line with the very next run. It steps aside while a search or chip is active.
- **Folders.** Each folder gets a tinted header with its initial, name, how many workers it holds, and a second line with its git branch (when it is a repo), how many workers are on and off, and when the next run is due (or **running now**, or **nothing scheduled**). A red **failing** pill and/or a green **running** pill appear when they apply, and a small bar shows the folder's mix of running, failing, waiting and off workers. Folders always stay in alphabetical order, so the list never reshuffles while workers run or fail — the pills tell you what is happening. Click a header to fold or open that folder. Each folder's colour is picked from your theme's terminal palette and stays the same for that folder.
- **Rows.** A row is two lines. The first has the pin, the worker's name and its state on the right (`next in 10m`, `running · 5s`, `failed · 2 in a row`…); long names are shortened, the state never is. The second has `every 30m · haiku · observe`, or for days and times something like `weekdays 08:30 · haiku · observe` (`+2` means two more times), with **act** in amber for an `act` worker, and, on the right, one small bar for each of its last ten runs: green for ok, red for failed, amber for timed out, a pulsing green one for a run in flight, grey for a gap. The selected row is shown by its background alone. Hover a row and the state gives way to **Run now** (or **Stop**) and a delete button. Run now and Stop on a row act on that project only; the **Run now** in the detail header runs the worker in all of its projects. A run that was skipped never becomes a row's state: skips show only in the **Runs** tab.

- **No stewards.** Missions no longer have a steward, so the Scheduler has no **Stewards** block. The first time you start Harnu after this change it removes every steward an older version left behind (along with its three entries in the folder's `.claude/settings.local.json`; your own hooks stay) and posts one notice in the Activity bell naming the missions affected. No mission file is changed. The routine moves a steward made, such as rebasing a stack after a parent lands, now belong to the session that leads the mission.

Harnu remembers which folders you folded and whether **Up next** is folded. Folding never changes which worker is selected, and the detail pane keeps showing the selected worker even when its row is hidden. When you open the Scheduler with nothing selected, it lands on the first worker of the first folder (alphabetically), which is an enabled one when the folder has any.

### Pinning your own workers

A Scheduler that agents also write into fills up with workers you didn't make by hand. Pin the ones you use every day so they sit on top of their folder:

- Click the small pin in front of a worker's name (it is always there, dim until the worker is pinned and a touch brighter when you hover the row), or click the pin button in the worker's detail header, next to **Run now**. The pin turns accent-coloured and the worker moves to the top of its group in the folder, in the order you pinned them. Inside a folder, workers that are on are listed above workers that are off, and pins sort first within each of those two groups; whether a worker is running, waiting or failing never moves its row. A pinned worker that is off keeps its dimmed "off" look.
- Click the pin again to unpin it: it goes back to its place among the on (or off) workers of the folder.
- Pins survive a restart. Pinning is only your choice of order — it never changes whether, when or how a worker runs. A session can't pin or unpin a worker, and an edit a session makes to a pinned worker leaves it pinned.

## Creating a worker

**New worker** adds one with safe defaults — `observe` mode, haiku, low effort, every 30 minutes, no run-on-boot, in the project of the session you have selected — and drops you straight into Settings with the Name field focused. If Harnu knows no folder yet, it asks you for one first.

**A new worker is created switched off.** Creating one and arming one are two separate acts: fill in the projects and the prompt at your own pace, then flip the toggle in the detail header when you actually want it running. Nothing fires before that, and a worker with an empty prompt never fires even if it is switched on.

Once you do arm it, a worker that runs every few minutes or hours starts on the **next beat** rather than waiting out a full cadence — so a worker you enable at 14:02 with a 30-minute schedule ticks within about thirty seconds, not at 14:32. A worker on **days and times** waits for its next time: switching it on, or saving a change to its schedule, never fires a time that has already passed today.

### The fields

**Identity**

- **Name** — whatever helps you tell workers apart in the list.
- **Prompt** — free text, and the only place the worker's job lives. There's no separate "attach a skill" field: type `/` and name the skill inline — see "Naming a skill in the prompt" below.

**Schedule**

- **When** — one of two, each with its own day buttons (at least one day stays on; you get "Pick at least one day." if you try to turn off the last):
  - **Every few minutes or hours** — type the number of minutes. All seven days are on by default; turn some off to run only on those days, in your computer's time zone (a run belongs to the day it starts, so one that begins at 23:50 on Friday is a Friday run). See "What a cadence actually costs" below before you set this aggressively.
  - **On days and times** — turn on the days and list 1 to 12 times as `HH:MM`, 24-hour, in your computer's time zone. **Add time** adds a line; the × beside a time removes it. A value that is not a time is marked and not saved.
- **Only if** — turn on **Only between these hours** and set **from** and **to**. A run that comes due outside the window does not start and is listed as `skipped` in **Runs**. The start time is inside the window and the end time is not; a window like 22:00 to 06:00 crosses midnight. **Run now** ignores it.
- **In** — the projects it runs in, 1 to 20, shown as chips. **Add a project…** picks from the same folder list the sidebar uses, or "Choose another folder…" to browse for one Harnu doesn't know about yet. Each project is the working directory of its own runs, and decides which skills those runs can be given: Harnu's own bundled ones (whatever that folder has enabled) plus the repo's own `.claude/skills/`. Each keeps its own last run, last result and failure count, so one broken project never stops the others; a paused one says why on its chip (**signed out**, **3 failures**, **retrying**, **folder missing**). The warning about bundled skills and the `/` skill list are for the project of the row you opened.
- **Remember last run** — off by default. When on, the next tick's prompt gets the previous run's result prepended: `Last run: <previous result>`. It costs a few extra tokens and is the cheapest way to stop a worker from repeating itself, short of writing state-checking logic into the prompt.
- **Notify me** — `Silent` (the default), `On failure`, or `Every run`. See "Deciding how much you want to hear" below; the short version is that `Silent` is not "no notifications", it's "nothing per tick".

**Execution**

- **Model** / **Effort** — the usual choices (opus/sonnet/haiku/fable; low through max).
- **Timeout** — seconds before Harnu kills a tick that's still running. Default 300 (5 minutes). A killed tick is recorded as `timeout`, not `error`.

There is no **Provider** picker here, and there is no transcript toggle. Both used to exist; neither did anything. The Provider selector was saved with the worker and then never read on the way to spawning the process, so every tick ran against the Anthropic default no matter what it said — a control promising a bill it could not move. The transcript toggle only switched the process's output format, and nothing anywhere wrote a transcript down. Every tick runs against the Anthropic default and records one result. If you had either of them set on an existing worker, the setting is dropped the next time Harnu reads its definitions; nothing about how your worker runs changes, because neither one ever changed it.

**Permission** — see the next section; this is the one to actually read.

**More** (folded unless you use something in it)

- **If missed** — what happens to a time that passed while Harnu was closed or your computer slept: **Run once when Harnu opens**, or **Skip it**. Days and times start on _run once_ and intervals on _skip_; whatever you pick is kept. However many times were missed, at most one run happens.
- **Run on boot** — fires once when Harnu starts, in addition to its regular schedule. If several workers have this on, Harnu staggers their first runs a few seconds apart rather than firing them all in the same instant.
- **System prompt** — replaces Harnu's default system prompt entirely. Leave this alone unless you specifically want a leaner, less capable tick; the default prompt is what teaches the model to use its tools well.

Changes save as you make them. If Harnu cannot save one, a red strip says why and the field goes back to what is stored.

**Delete worker** removes the worker's definition and its stored run history, in all of its projects. Nothing else is touched — no board card, no session, no file in your repo changes because a worker was deleted.

## Naming a skill in the prompt

A tick is not a session, and this is the one place that difference bites. A session loads your settings, and with them every skill you have — the ones in `~/.claude/skills/`, the ones in the repo's `.claude/skills/`, the ones your plugins bring. **A tick loads none of that on purpose**, so that your hooks never fire unattended at 3am. The only skills it can see are the ones Harnu copies in for it.

So you tell it which ones. **Type `/` in the Prompt field** and a list drops down of everything this folder could stage, each row tagged with where it comes from:

- **bundled** — one of Harnu's own skills (Settings → Skills).
- **personal** — one of yours, from `~/.claude/skills/`.
- **project** — one the repo ships, from `<folder>/.claude/skills/`.

Pick one and its name goes into the prompt as plain text — `/land-prs`, exactly what you'd type in a session. Nothing is stored anywhere else: **the skill list is read back out of the prompt text every time**, in the form and again when the tick actually fires. Delete the name and the skill stops being staged. Type a name by hand, without touching the list, and it gets staged just the same.

Typing `/` only opens the list at the start of a word. A slash inside a path — `src/main/`, `docs/user/` — is left alone, so a prompt full of file paths stays comfortable to write.

**Under the field, one chip per name you used.** A chip that resolves reads `land-prs · personal`. A chip for a name nothing on this machine answers to turns amber and reads **not found** — that is the whole point of the row. A misspelled skill name used to look perfectly fine and quietly do nothing at 3am; now the form says so while you're still looking at it. It never blocks saving: you may be about to write that skill.

A few details worth knowing:

- If you have a personal skill with the same name as one of Harnu's, the personal one wins in an `act` worker. Write `/harnu:mission` to insist on the bundled one. A saved prompt that still says `/capy:mission` keeps working. **An `observe` worker always gets Harnu's own skill** for a name Harnu ships (such as `/delivery-watchdog`), whatever a repo or your personal folder has under that name: a repo you clone can carry a skill with that name, and an `observe` worker is promised to be read-only.
- **An `observe` worker only loads a skill it can read as plain text.** A skill can carry `hooks:` in the header of its `SKILL.md`; those are shell commands the skill runs on its own, outside everything the worker is allowed to do. Rather than trying to tell safe hooks from unsafe ones, Harnu refuses to load a personal or project skill into an `observe` worker when its header mentions `hooks` anywhere (even in its description), uses YAML tricks that can hide a key (`?` keys, `!` tags, `&` anchors and `*` aliases, `<<` merges, backslash escapes), or does not parse cleanly. It also refuses a header whose opening or closing line is not exactly `---` (a trailing space, an invisible character or anything in front of it): Claude Code is more forgiving about those than a strict reader, so a header Harnu could not read the same way as Claude Code is not trusted. It also refuses one whose folder contains a symbolic link, a `hooks` folder or `hooks.json`, anything that is not a plain file, or more than a few megabytes. Dot-files and dot-folders (such as `.claude-plugin/` or `.mcp.json`) are simply left behind, not copied. The worker still runs without the skill, and the refusal shows in its **Runs** tab as `rejected skill: /name (declares hooks)`, `(unsafe frontmatter)` or `(unsafe files)`. Refusals can be false alarms (a skill that only talks about git hooks in its description is refused too); re-word it, or make the worker `act`, where none of this applies. Harnu's own skills are not checked this way.
  Names also match Harnu's skills without regard to letter case in an `observe` worker, so `/Status` cannot reach a repo folder named `Status` either.
- A skill that belongs to an installed **plugin** (`/dtk:review`) can't be staged — plugins come from the settings a tick deliberately doesn't load — so it shows as **not found**.
- Naming a bundled skill stages it even if it's switched off for this folder in Settings → Skills. Naming it in a prompt is an explicit request, so it's honoured.
- Skills reach the tick namespaced, the same way they do in a session started by Harnu: `/land-prs` arrives as `harnu:land-prs`. The model resolves it either way — you write the plain name.

## Agents can create workers too

A Claude session working inside Harnu can mint a worker itself, the same way it can already start another session or cut a worktree without asking you first — this is the third layer of the heartbeat an [orchestrating session](agent-control.md#promoting-a-session-to-orchestrator) is expected to set up on its own, instead of relying on you to remember to build one by hand. A worker made this way arrives fully formed and switched **on** in one call, rather than the New worker button's create-then-arm sequence above, because the session already supplied every field at once.

The same `observe`/`act` split below governs what a session can do without stopping to ask you. An `observe` worker — the default — is created directly, no prompt, the same as a session starting another session. An `act` worker is not: minting one unattended would hand the session a second, permanently unsupervised body, so it always stops and asks you first, naming the folder, the cadence and the prompt, before it's created — the same class of ask as a few other especially consequential actions (see [Agent control](agent-control.md)). Either way, once it exists it shows up in this same Scheduler list, indistinguishable from one you built by hand: the same Runs tab, the same three-strikes pause, the same Delete button.

If the prompt names a skill that resolves to nothing on this machine — a typo, an unknown name, a plugin skill a tick can't load — the session is told so in its own result, and you'll see that skill's chip read **not found** the first time you open it here; the worker still gets created either way. Naming a bundled skill that's merely switched off for the folder is not this case: as above, naming it is an explicit request, so it stages just fine and draws no warning.

## `observe` vs `act` — read this before you flip the switch

**`observe`** is read-only, and the read-only-ness is enforced by an explicit allowlist, not by the prompt being polite. A worker in this mode can use `Read`, `Grep`, `Glob` and `Skill` — and **no shell at all**. It has **no network access either**, unless you turn on **Network access** for that worker (see below). Harnu starts the tick with exactly those built-in tools and nothing else, so tools that can run commands or change things never load: not `Bash`, and not `Monitor`, the worktree tools, scheduled-task and workflow tools, `SendMessage` or `ToolSearch` either. `Edit`, `Write`, `NotebookEdit` and dispatching a subagent are denied by name on top of that. There used to be a short list of `git` and `gh` commands here; it was removed because a command that looks read-only can still write a file (`git log --output=<path>` overwrites whatever path you give it, and a planted `.git/config` can then run code on the next `git status`), and a rule cannot say "this command, but never with that flag". An `observe` worker gets its git and pull-request facts from Harnu's own read tools instead — the worktree listing, the fleet, and a mission's progress. Only a handful of Harnu's own tools are reachable — reading memory, the fleet or a mission's progress, creating or updating a roadmap card, and sending a notification — every tool that would let it spawn a session, open a worktree, or dispatch a manifest is refused by name. An `observe` worker that decides something needs doing can raise a board card and notify you about it; it cannot act on that conclusion itself.

**`act` is full, unattended write access.** It runs with permissions bypassed and the entire Harnu toolset available — editing files, committing, pushing, dispatching sessions, anything a normal session with every permission pre-approved could do.

**The one fact to actually remember: an `act` worker does not stop at the Approval Inbox.** The Inbox exists to intercept a tool call and wait for you to click Allow or Deny — bypassing permissions is precisely what skips that mechanism. There is no human in the loop for an `act` tick. If the prompt is ambiguous, or the model has a bad turn, whatever it decides to do happens, including committing something you didn't want, with nobody there to say no.

It's also worth knowing plainly that every tick — `observe` or `act` — launches with your own `settings.json` dropped entirely, so any hooks you've configured do not run inside a tick. Harnu now re-adds its own hooks to every tick, in both modes, but those only report what the tick is doing (it started, it finished, it's waiting) — they do not inspect the commands it runs. Harnu's automatic guard against an obviously catastrophic shell command still does not see inside a tick. Treat `act` as having no safety net beyond whatever the prompt itself is careful about.

## What a cadence actually costs

Every tick is a real model call, not a cheap poll. A worker set to run "every 5 minutes" fires **288 times a day**, whether or not anything actually changed. Before setting an aggressive cadence, open that worker's **Runs** tab: every run's cost in dollars, its token usage, and how many turns it took are all recorded there. Look at what one run already costs, then multiply by how many times a day it'll fire.

## The three real limits

- **Harnu has to be open.** A worker only runs while the app itself is running. Quit Harnu, or let the machine sleep, and nothing fires until it's open again — there's no cloud fallback that keeps ticking in the background. What happens to a time that was missed is the worker's **If missed** setting (under **More**). Workers you had before the automations update are set to run once; workers on an interval created since wait for their next time.
- **Your own hooks do not run inside a tick**, and Harnu's own hooks only observe it — nothing screens the commands a tick runs, in either mode (see above).
- **At most two workers run at once.** If a third worker comes due while two ticks are already in flight, it waits and starts as soon as one of them ends. Only one run per worker waits: if its next time comes while it is still waiting, that one is dropped and recorded as `skipped`. A worker whose own previous tick hasn't finished yet is due again when it ends; it never overlaps itself. Workers with **Run on boot** are the exception: they all start with the app, a few seconds apart.

A project whose folder no longer exists is **paused** and tells you why (`paused · folder missing`), rather than spawning into a directory that isn't there anymore. The worker stays switched on, its other projects keep running, and that one resumes by itself once the folder is back.

## When a worker fails: Paused is not Off

Not every failure is the worker's fault, so Harnu sorts each failed run into one of three kinds:

- **Network, GitHub or a usage limit.** No connection, GitHub answering with a 5xx, the API overloaded, your plan's usage limit reached. Nothing is wrong with the worker, so these never count as failures. The worker tries again after 1 minute, then 5, then 15, then every hour (or at the time a usage limit says it resets). Its row reads **retrying in …**. If it is still failing this way after 24 hours, you get one notice.
- **Signed out.** `gh` or Claude is signed out. Retrying cannot help, so the worker pauses at once and you get one notice naming the command to run (`gh auth login` or `claude auth login`). Every 5 minutes Harnu checks, for free (no model call, no GitHub request), whether you have signed back in, and the worker resumes by itself. Its row reads **paused · signed out**.
- **The run itself failed.** It ended with an error, or ran past its time limit. These count. The third in a row pauses the worker, with one notice. Its row reads **paused**.

These pauses and counts belong to one project: a worker in three projects can be paused in one and running in the others.

**Harnu never turns a worker off.** The on/off switch is yours. A paused worker stays on, and Harnu is waiting for something before it runs again. Off means you decided it should not run. Every paused row has a **Try again** button (also in the row's hover actions): it lifts the pause, clears the failure count and runs the worker right away. A run that succeeds lifts a pause too.

Stopping a run by hand (the Stop button, next to a running worker) never counts as a failure: the run is recorded as `stopped`, and nothing about the worker changes.

**Workers an older Harnu turned off.** Before this, three failures in a row switched a worker off. A worker that was switched off that way stays off and still reads **disabled · 3 failures**; turn it back on when you are ready.

**A file from a newer Harnu.** If `automations.json` was written by a newer version, the Scheduler still lists your automations, nothing runs, and a strip at the top says they are read-only and why.

**Going back to an older Harnu.** Your workers now live in `automations.json`. The first time this version starts, it copies them there from `schedulers.json` and never writes `schedulers.json` again. An older version reads only `schedulers.json`, so it shows your workers as they were before the update: anything you added, changed or deleted since is not there, and a worker that was on then runs again.

## Network access is opt-in

An `observe` worker can read any file you can read. If it could also reach the internet, a malicious line in anything it reads — a README, a commit message, a pull-request body — could tell it to put the contents of a file such as `.env` into a web address and fetch it, which sends the file to whoever runs that site. So a worker starts with no network tool at all (`WebFetch` is not even loaded), and you turn it on per worker.

To allow it, open the worker's **Settings** tab, and under **Permission** switch on **Network access**. Harnu shows a red notice while it is on: _"Lets this worker send data from files it reads to the internet."_ Only turn it on for a worker whose job really needs the web, and consider keeping its folder free of secrets. Network access is not offered for an `act` worker, which has no allowlist to begin with.

If an agent (a Claude session using Harnu's tools) tries to switch it on for a worker, in `create_worker` or `update_worker`, Harnu stops and asks you first: a confirmation window appears in front of Harnu, naming the worker and spelling out the network risk. If Harnu is not the window you are looking at, the request waits in the Approval Inbox instead, and comes back as the window the next time you return. Switching it **off** never asks.

**Workers you already had.** Every worker saved before this change starts with Network access off. Harnu posts one entry in your Activity bell, _"Scheduler: network access is now opt-in"_, listing the `observe` workers whose prompt mentions a URL or `WebFetch` — those are the ones that may have been using it. Switch it back on for any that should. The entry names the **Network access** switch as the place to turn it back on. It is delivered once: if Harnu cannot show it right away (it is still starting), it is kept and delivered as soon as it can be, even on the next launch, and then never again.

## Extra read commands are retired

Older versions of Harnu let an `observe` worker carry **Extra read commands** — your own `Bash(...)` rules added on top of the built-in set. Since `observe` has no shell any more, that field is gone from the worker's settings and grants nothing. A worker saved with some still has them on disk; every one is ignored when the worker runs, and it shows up in that worker's **Runs** tab next to the tick's permission denials as `rejected rule: Bash(…)`, so you can see it was refused rather than wondering why nothing changed.

If a worker genuinely needs a shell — to run `jj`, or a project script — it is no longer an `observe` job. Make it an `act` worker, and read the section above first: `act` has no allowlist and no safety net.

## Reading a worker's history

The **Runs** tab shows the last result in full, a table of recent runs (time, status, turns, cost, duration), and — when a run got refused something — exactly what it tried and couldn't do (`Edit ×9`, `Bash ×3`). A worker that keeps showing up there is telling you something: either its prompt is asking for more than `observe` allows, or it genuinely needs to be `act`. Harnu keeps the most recent 200 runs per worker; older ones roll off on their own.

**Click any row in that table to read that run.** It expands in place, under the row, and shows what that particular run said, why it ended, and anything it was refused. All 200 stored runs have always carried that — until now only the newest one was readable, which made the table a scoreboard you could not ask a question of ("the 3am tick cost four times the others — what did it _do_?"). One row is open at a time; clicking it again closes it. A run that produced no text — one you stopped by hand, for instance — opens to a plain "This run produced no result", which is the honest answer rather than a blank panel.

**A run that is waiting leaves no row.** While a worker waits for one of the two slots, nothing is recorded. A row marked `skipped` means a time was dropped without starting Claude: another run of the same worker was already waiting, or a condition on it did not hold, such as **Only between these hours**.

**Every run is asked to end with a result line.** Harnu adds one instruction to each run: finish with `result: nothing` when it found nothing new and did nothing, or `result: <one sentence>` saying what it found or did. That line is how Harnu tells a **useful run** from a quiet one. Harnu removes the line from the result it stores and notifies, so the history and **Carry the last result** read the same as before. A run that leaves the line out still counts as useful when it finished `ok` with something to say, so nothing is hidden. Runs from before this version were never asked, so they count as neither. The instruction is added after the worker's own system prompt, if it has one, and replaces nothing.

**Harnu keeps a count of each day.** For each worker and project, Harnu keeps 14 days of how many runs were useful, found nothing, failed or were skipped, in `automation-days.json` next to the run history. The run history keeps only 200 runs, which a frequent worker fills in hours, so these counts are kept on their own and survive a restart. If that file is missing, Harnu rebuilds it from the run history it has; if it can't be read, Harnu moves it aside as `automation-days.json.corrupt` and rebuilds it the same way. Deleting a worker deletes its counts too. These counts feed the new Automations screen, which comes in a later version.

One thing that is deliberately capped: a run's stored result is truncated at 4000 characters. A worker that writes an essay every five minutes would otherwise grow its history file without limit, 200 records deep.

## Old delivery watchdogs: review and remove them

Before Harnu watched missions by itself, a common setup was a worker whose prompt starts with `/harnu:delivery-watchdog` (or the older `/capy:delivery-watchdog`), checking a folder's deliveries every so often. Harnu's mission observer now raises a stalled step or a step with commits and no pull request on its own, without starting Claude, so those workers spend a Claude run on every tick for nothing.

**They keep running after the update.** Harnu never pauses, edits or removes one on its own.

**You are asked once.** If you have at least one and Your move is set to **Live**, one card appears in the Return here queue: "{n} old delivery watchdogs are no longer needed". It has two buttons:

- **Keep them** closes the card. Nothing is removed, and the card is not offered again.
- **Review** opens the Scheduler with a dialog over it. Each old watchdog is one row: its name, its folder, how often it runs, how many runs it made in the last 7 days, and whether its folder still has an open mission ("all missions closed" when it does not). **Every row starts ticked.** Untick the ones you want to keep, then press **Remove {n}**: only the ticked workers are deleted, each with its run history, exactly as if you had deleted it from its detail panel. **Keep them** in the dialog removes nothing. Either button answers the offer for good. Closing the dialog with Esc or ✕ answers nothing, and the card stays.

The watchdog is recognised by its prompt alone: a worker whose prompt starts with the skill, whatever its mode or who created it. A prompt that only mentions the skill further down is not one. The `delivery-watchdog` skill itself stays available for a sweep you ask for by hand.

A card nobody answers for 7 days expires like any other card, and it is not filed again. You can still delete any watchdog from its own detail panel at any time.

## Deciding how much you want to hear

Harnu's scheduler sends you a notification about **itself** in a few cases, always, in every setting: a worker paused after three failed runs, a worker paused because `gh` or Claude is signed out, a worker that has been failing on network or service errors for 24 hours, and a worker paused because its folder disappeared. Those are the machinery telling you it broke, and they are not optional. Each pause notice is said once: the same notice about the same worker stays silent for 7 days, even if the worker pauses again.

Everything else is the **Notify me** setting on the worker. Each state tells you everything the one before it does:

- **Silent** — the default. Nothing per tick. You still get the cases above.
- **On failure** — additionally, every individual failed tick (`error` or `timeout`), except network, GitHub, usage-limit and sign-in failures, which are not the worker failing. Stopping a run by hand doesn't count — that's your own action, not the worker misbehaving. A skipped run doesn't either: nothing ran, so there is nothing to report.
- **When it finds something** — additionally, every useful run (one whose result line says it found or did something). An agent can choose this one when it creates or edits an automation; this form still shows three choices, shows such a worker as **Silent**, and leaves the setting as it is when you save.
- **Every run** — additionally, every tick that completed, including the successful ones. Bear in mind what a cadence costs in attention as well as money: a 5-minute worker on this setting is 288 notifications a day.

**Why the default is Silent, and why you probably want to leave it there.** A worker's own prompt can already notify you — `notify` is one of the Harnu tools an `observe` tick is allowed to call, and an `act` tick has everything. That is the better channel for anything interesting, because the prompt is the only thing that knows whether _this_ run found something worth interrupting you for. If you both write a prompt that reports its findings and set the worker to **Every run**, you get told twice about the same tick, once with content and once without.

When a prompt reports a finding with `notify`, have it pass a `key` that names the finding (see [Agent control](agent-control.md)): the same key in the same folder is silent for 7 days, so a worker that sees the same open pull request every five minutes says so once.

So the split is: **the prompt owns "tell me when something is interesting"; the scheduler owns "tell me the machinery broke."** Turn this up when you're debugging a worker or watching a new one settle in, and turn it back down once you trust it.

(A related idea was considered and rejected: "notify only when the result changed". A model almost never writes the same sentence twice, so that filter would have fired on nearly every tick while looking like it was filtering.)
