# Automations

An automation is a prompt that runs itself on the clock, in one or more of your projects, without you opening a session. Point it at a repo and tell it what to do ("check if there's a new PR and review it", "look for anything stale in the roadmap") and it runs every few minutes or hours, or on the days and times you pick, for as long as Harnu is open.

> **Knew the Scheduler?** This screen replaces it, and what it called a _worker_ is now an **automation**: same prompt, same schedule, same history, nothing to redo. The word "worker" will mean something else in a later version, so this page avoids it.

## What an automation actually is

Every time an automation is due, Harnu starts a brand-new, invisible `claude -p` process in each of its projects: it reads the prompt, does its work, prints a result, and exits. It is **not** a session. It never shows up in your sidebar, in the fleet, or in the Approval Inbox, and you cannot open it mid-run to see what it is typing. Harnu keeps the process's own output and turns it into a run record afterward.

Nothing carries over from one run to the next. An automation has no memory of its previous run unless you tick **Start from its last result** (below), or the prompt itself checks something that lasts, like the repo or the roadmap board.

## Opening it

The footer pill on the right says **Automations** when nothing is happening, **{n} running** in green while runs are in progress, and **{n} need you** in amber when something needs you (that one wins over running). Click it from any state to open the screen, and click it again to close it. The shortcut is listed under **Toggle Automations** in Settings → Keyboard Shortcuts. The × in the header, Esc, or selecting a session in the sidebar closes it too.

The header has the screen's name, a short summary ("2 running · 1 needs you", or "All quiet"), a **Find** field and **New**. Under it are two sections, each shown only when it has something in it: **Needs you**, then **Automations**. The line at the bottom reminds you that these run on the clock.

**The whole screen works from the keyboard.** `/` jumps to the Find field. Tab stops once on each card header and each automation row, then on the buttons. ↑ and ↓ move between the rows of a list, and ← and → switch between **By project** and **By subject**. Enter opens what has the focus. Esc steps back one layer at a time: the search text, then an automation's page (back to the list, with the focus on the row you opened), then the screen itself.

### Needs you

One row per problem, even when the problem touches several projects or automations, with the red ones (paused) above the amber ones, then oldest first. Up to four rows show; **Show {n} more** opens the rest. Each row says what happened and offers the button that fixes it, last and highlighted:

| What happened                          | Buttons                            |
| -------------------------------------- | ---------------------------------- |
| A sign-in (`gh` or Claude) expired     | Open · **Copy command**            |
| Paused after 3 failed runs             | Open · **Try again**               |
| A project folder was not found         | Remove it here · **Choose folder** |
| Old delivery watchdogs after an update | Keep them · **Review**             |
| Network or service errors for 24 hours | Open · **Try again**               |
| A usage limit that resets in over 5 h  | Open · **Try again**               |
| Old entries that could not be moved    | Show file · **Remove**             |

There is no dismiss button: a row leaves by itself when its cause is gone. A new row is read out once by a screen reader.

**Old entries that could not be moved.** When Harnu moved your Scheduler workers to Automations, an entry it could not read was kept aside instead of being dropped, and so is an automation entry Harnu cannot read later on. Nothing runs from them. They show as one red row, "{n} old entries could not be moved to Automations". **Show file** opens the folder of the old `schedulers.json`, so you can see what they held (Harnu never changes that file). **Remove** asks you to confirm, then deletes them from Harnu's list, and the row goes away. Old delivery stewards, which Harnu retired and cleaned up when it started, are not part of this row.

**Network or service errors for 24 hours.** A run that fails on the network, a GitHub 5xx or an overloaded API is retried by Harnu on its own, so it is no row at first. After 24 hours of it, the automation gets a row ("has hit network or service errors for 24 hours in {project}"); **Try again** runs it right away. The row leaves as soon as a run gets through.

**A usage limit far from its reset.** When a usage limit says when it resets, automations wait until then. Most resets are a few hours away, so a reset 5 hours away or less shows nothing. A further one (a weekly limit, say) gives one row for every automation it holds: "Usage limit reached, so {name} waits until 17:00", with the date when the reset is more than a day away. The row leaves once the reset is less than 5 hours away. **Try again** runs them now, which helps only if your limit has already been raised.

### Your automations

Your automations in cards, **By project** (the default) or **By subject**; the switch at the right of the section remembers your choice.

- **By project.** One card per project, in alphabetical order, with the project's colour, its name and how many of its automations are on. Click the card's header to open the project. An automation that runs in four projects shows in all four cards.
- **By subject.** One card per subject that has an automation: **Pull requests**, **Upkeep**, **Alerts** and **Personal**, each with how many useful runs it had this week. You pick an automation's subject in its dialog, under **More**.

Each row is one automation: its name, when it runs ("Weekdays at 08:30", "Every 30 minutes"), and in By subject where it runs, then 14 small bars for the last 14 days (today last; the taller the bar, the more useful runs that day; a red bar is a day with a failure) and on the right how long ago it last did something useful ("3h", "4d"). That last slot becomes a word only when something is not normal: **Running** (green dot), **Paused** (red) or **Off**. Automations that are off sit last in their card, dimmed. Click a row, or press Enter on it, to open the automation.

**Find** filters as you type, by name, project and prompt text. The first Esc clears the text; the next one closes the screen.

With nothing automated yet, the screen shows one card with **Create an automation** instead.

### An automation's details

The header gets a **‹ Automations** crumb to go back, and the actions **Run now**, **Edit**, delete, and the on/off switch. **Run now** runs it in every one of its projects at once.

- A strip under the header appears only when the automation is paused or off, saying why, with the one button that fixes it (**Copy command**, **Try again**, **Choose folder**, or **Turn on**).
- The title block shows what it does, how many useful runs it had this week, and its 14 days.
- **What it did** lists its runs by day (Today, Yesterday, then the date): the time, the project and what it did. Runs that found nothing are folded into one line per day ("Checked 9 times, found nothing new."). Click a run to read its full result, why it ran, the model and how long it took; one opens at a time. A run in progress is the first row, with **Stop**.
- **The rule** says, in sentences, when it runs, the only-if window, what it does, whether it may make changes, when it tells you, and what it runs on.
- **In {n} projects** lists each project with its runs this week, or **Paused**.

Clicking a project's card header opens that **project**: its automations in one card, what happened there in the last 7 days, and **New here**, which opens the dialog with that project already filled in. Going back returns you to where you were.

## Creating an automation

**New** opens the automation dialog. **Create automation** stays refused, with the reason under the field, until it has a name, at least one trigger, a prompt and at least one project. When Harnu cannot save a change, it says **Not saved.** and why; a save never fails in silence. If the list itself cannot be read, the screen says **Could not load your automations.** and why, with **Try again**.

**A new automation is on as soon as you create it.** An interval starts on its next beat rather than waiting out a whole cadence; an automation on days and times waits for its next time, so creating one, or changing its times, never runs a time that has already passed today.

### The fields

- **Name**: whatever helps you tell them apart.
- **When**: what starts it, 1 to 5 triggers, any one of which starts a run. **Add another** opens the list of triggers in two columns: **Time**, **Sessions** (a session stops, needs you, or fails), **Missions and board** (a mission step is done, a card moves), **Files** (a file changes) and **GitHub** (a review is requested from you, new commits land on a PR you reviewed, someone replies to you on a PR, a PR is opened, a check turns red or green, a PR merges, an issue is opened). GitHub is checked every minute. The edit button on a trigger opens its small form in place; a trigger with nothing to fill in has no edit button.
  - **A file changes**: the path, relative to the project. A folder counts every file under it. A path that is absolute or climbs out of the project is marked and not saved.
  - **A card moves**: the column it moves to, or any column.
  - **A check turns red** or **green**: **Only PRs you wrote** narrows it to your own pull requests. Those checks count as yours, so a _Make changes_ automation on them needs no people (see Only if).
  - **GitHub needs a GitHub project.** If one of the automation's projects is not on GitHub (its `origin` is elsewhere, or there is none), the GitHub triggers are greyed out with that reason, and a GitHub trigger already on the automation cannot be saved until you remove it or that project.
  - With an event trigger the dialog does not estimate runs a week: it runs when the event happens. Harnu watches for it by itself and starts Claude only then.
  - **A run's own changes do not restart its automation.** When a run edits a file its automation watches, moves a card it watches or closes a mission step it watches, Harnu does not start that automation again for it. The history shows one line, **Its own run made this change.**, in place of a run. Harnu knows which changes are the run's because it records what the run writes: its file edits, the files that change while one of its commands runs, and the cards it moves. An edit someone else makes and a change by another automation still start it, with one exception: a file that changes while one of the run's commands runs, give or take a second, counts as the run's own, whoever wrote it. Events that arrive while the run is working wait until it ends, then a few seconds more. One limit: after Harnu restarts it no longer knows what a run that was working wrote, so it may start the automation once more.
  - **Every few minutes or hours**: the number of minutes, and the days it runs on (all seven by default; a run belongs to the day it starts, in your computer's time zone). See "What a cadence actually costs" below before you set this low.
  - **On days and times**: the days, and 1 to 12 times as `HH:MM`, 24-hour, in your computer's time zone. **Add time** adds one; the × beside a time removes it. A value that is not a time is marked and not saved.
  - One day always stays on: if you try to turn off the last, it says "Pick at least one day."
- **Only if**: **Add a condition** lists only the conditions your triggers can answer. All of them must hold.
  - **Only between these hours** limits it to a window of the day (09:00 to 18:00 to start with). A run that comes due outside it does not start and is recorded as `skipped`. The start time is inside the window and the end time is not; a window like 22:00 to 06:00 crosses midnight. **Run now** ignores it.
  - **From these people** (pull request and issue triggers): who must have caused the event. It lists everyone who can push to the projects; click a name to pick it, or type any GitHub login and press **Add**. If Harnu cannot read that list (the project is not on GitHub, `gh` is missing or signed out, reads are paused), it says so and you can still type logins. For a review request or a reply, the pull request's author must be on the list too, except that you always count as the author.
  - **Not a draft**, **Branch matches** (a glob like `release/*`) and **Has a label** (or does not have it): pull request triggers; labels work on issues too.
  - **Paths match** (globs like `src/**`): file triggers only, and not together with a pull request trigger.
  - If you remove the trigger a condition needs, the condition is marked and the automation cannot be saved until you remove it or add such a trigger.
  - **Make changes needs people.** An automation that can make changes and that other people can set off (any GitHub trigger except a merge, and except a check on your own pull requests) cannot be saved without **From these people**, with at least one person on it. The red note under **Make changes** says why.
- **Do**: the prompt, the only place the job lives. Type `/` to name a skill; see "Naming a skill in the prompt" below.
- **In**: the projects it runs in, 1 to 20. **Add project** picks from the folders the sidebar knows, or **Choose another folder…** to browse. Each project is the working directory of its own runs and keeps its own last run, failure count and pause, so one broken project never stops the others.
- **Allowed to**: **Read only** or **Make changes**. Read this section before you pick **Make changes**: "`observe` vs `act`" below.
- **More** (folded):
  - **Subject**: the card it sits in, By subject.
  - **Model** and **Effort**.
  - **Time limit**: minutes before Harnu stops a run that is still going (5 by default). A run stopped this way is recorded as `timeout`.
  - **If missed**: what happens to a time that passed while Harnu was closed or the computer slept: **Run once when Harnu opens** or **Skip it**. However many times were missed, at most one run happens.
  - **Tells you**: **Never**, **Only when it cannot work**, **When it finds something** or **Every run**. See "Deciding how much you want to hear" below.
  - **Extras**: **Start from its last result** gives each run the previous run's result to start from; it costs a few tokens and is the cheapest way to stop an automation repeating itself. **Read pages on the web** turns on network access, for a read-only automation only; see "Network access is opt-in" below.

The footer of the dialog estimates how many runs a week it will make (clock triggers only). **Run on boot** and a custom system prompt are not in this dialog; an automation that has them (an agent can set both) keeps them when you save.

**Delete** asks first, then stops it, removes it from every project and deletes its run history and its day counts. Nothing else is touched: no board card, no session, no file in your repo changes because an automation was deleted.

## Naming a skill in the prompt

A run is not a session, and this is where that bites. A session loads your settings, and with them every skill you have. **A run loads none of that on purpose**, so your hooks never fire unattended at 3am. The only skills it can see are the ones Harnu copies in for it, and you choose them by naming them in the prompt.

**Type `/` in the Do field** and a list drops down of everything the project could stage, each tagged with where it comes from: **bundled** (one of Harnu's own, Settings → Skills), **personal** (yours, from `~/.claude/skills/`) or **project** (the repo's, from `<folder>/.claude/skills/`). Pick one and its name goes into the prompt as plain text, `/land-prs`, exactly what you would type in a session. Nothing is stored anywhere else: the list of skills is read back out of the prompt every time a run starts. Typing `/` opens the list only at the start of a word, so paths like `src/main/` are left alone.

Under the field there is one chip per name you used. A name nothing on this machine answers to turns amber and reads **not found**. It never blocks saving: you may be about to write that skill.

- If a personal skill has the same name as one of Harnu's, the personal one wins in an automation that may make changes. Write `/harnu:mission` to insist on Harnu's. A saved prompt that still says `/capy:mission` keeps working. **A read-only automation always gets Harnu's own skill** for a name Harnu ships, whatever a repo or your personal folder has under that name, and matches it without regard to letter case.
- **A read-only automation only loads a skill it can read as plain text.** Harnu refuses a personal or project skill whose header mentions `hooks` anywhere, uses YAML features that can hide a key (`?` keys, `!` tags, `&` anchors and `*` aliases, `<<` merges, backslash escapes), does not parse cleanly, or whose opening or closing line is not exactly `---`. It also refuses one whose folder holds a symbolic link, a `hooks` folder or `hooks.json`, anything that is not a plain file, or more than a few megabytes; dot-files and dot-folders are left behind. The run goes ahead without it, and the refusal shows on the run as `rejected skill: /name (declares hooks)`, `(unsafe frontmatter)` or `(unsafe files)`. Re-word the skill, or let the automation make changes, where none of this applies.
- A skill that belongs to a **plugin** (`/dtk:review`) cannot be staged, so it shows as **not found**.
- Naming a bundled skill stages it even if it is switched off for that folder in Settings → Skills: naming it is an explicit request.
- Skills reach the run namespaced: `/land-prs` arrives as `harnu:land-prs`. You write the plain name.

## Agents can create automations too

A Claude session working inside Harnu can create an automation itself, without asking you first, the same way it can start another session. It arrives fully formed and on, and shows up on this screen like one you made. A read-only one is created directly; one that may make changes always stops and asks you first, naming the folder, the schedule and the prompt, because it would be a second body acting with nobody watching. If its prompt names a skill that resolves to nothing here, the session is told so, and the chip reads **not found** when you open it. A session can also list, edit and delete automations; [Agent control](agent-control.md#creating-an-automation) has the details.

## Automations on another client (experimental)

With the GitHub Copilot CLI turned on in **Settings → Clients**, a session can create an automation that runs on Copilot instead of Claude Code, or move one there. The dialog has no client choice yet, so today such an automation always comes from a session (see [Agent control](agent-control.md#creating-an-automation)). You can still tell it apart: its row ends with a small robot icon, and its **Runs on** line names the client ("auto on Copilot CLI, up to 5 minutes").

**Antigravity CLI cannot run an automation.** Creating one on it, or moving one there, is refused with **HEADLESS_NOT_SUPPORTED**: "Antigravity CLI cannot run an automation: Harnu has no headless run for it." Nothing is saved.

**Codex CLI cannot run an automation either**, and the Automations screen says so in a line at the bottom while Codex is on. There are two reasons:

- **A read-only automation needs an exact list of tools.** Harnu lets one run with nobody watching only when the client can be started with a list of the read-only tools it may use, and nothing else. Codex has no such list. It has a sandbox, which holds back the commands Codex runs but does not say which tools it has. Creating one on Codex, or moving one there, is refused with **OBSERVE_NOT_SUPPORTED**.
- **An automation that makes changes runs on Claude Code only**, whatever other client is on. On Codex it is refused with **ACT_NOT_SUPPORTED**.

Nothing is saved, and installing or updating Codex does not change the answer. Leave the client out and the automation runs on Claude Code.

What an automation on Copilot can and cannot do:

- **Read only.** Copilot runs it under its own exact list of read-only tools: viewing, searching and listing files, skills, and fetching web pages only if you ticked **Read pages on the web**. It also gets the same Harnu read tools as a Claude automation. One that may make changes is refused on Copilot.
- **Its own model names.** It needs a Copilot model, such as `claude-haiku-4.5` or `auto`. A Claude Code name like `haiku` is refused rather than guessed at. The same holds the other way: a session that moves it back to Claude Code has to give it a Claude model in the same change, so a Copilot name never reaches Claude Code. The effort setting is ignored on Copilot: it runs at the model's own effort, because Copilot refuses to start when a model doesn't take one.
- **None of the repository's own Copilot hooks or MCP servers.** Copilot loads those, commands included, in a folder you have trusted. Harnu runs automations in a separate Copilot home, in Harnu's own data folder, where no folder is trusted, so they never load, and neither do your personal Copilot settings and MCP servers. Your sign-in still applies when Copilot keeps it in the system's credential store (or you set `COPILOT_GITHUB_TOKEN`); if Copilot had to save it in a plain file instead, the run can't use it and fails.
- **No Harnu extras.** Copilot runs get no Harnu skills, no companion mod, no hooks and no system prompt. A prompt that names a skill is saved, but the skill shows as **not found**. Copilot has no flag for the instruction that asks every run to end with a `result:` line, so Harnu adds that instruction to the end of the prompt instead.
- **Only after Harnu has checked the installed Copilot.** Harnu trusts Copilot's read-only tool list only once it has read the installed CLI's help pages and found every flag the run relies on. Until then (Copilot is not installed, or its help pages did not answer), creating a Copilot automation, or changing its client, mode, model or system prompt, is refused with **CLIENT_UNCHECKED**, and the message says what to do: install Copilot, or make sure `copilot --help` runs in a terminal, then try again. Harnu checks again on each attempt. Other changes still save: you can rename a Copilot automation, turn it off or edit its prompt while Copilot is unchecked.
- **If you turn Copilot off, or it is not installed on this computer**, its automations stay on but every run is recorded as **skipped**. A skipped run never counts toward a pause.
- **If Copilot is installed but Harnu cannot check it** (its help pages time out or come back unreadable), a run starts nothing and is recorded as a failure that begins with `CLIENT_UNCHECKED`. Like any failure, it counts toward the pause.
- **If a client stops being able to run an automation on its own** (its CLI is missing, or an update dropped a flag a run relies on), the runs are skipped the same way and the Activity bell gets one warning, at most once a week per automation. Turning a client off yourself sends no warning.

If you change a Copilot automation in the dialog in a way Copilot can't run (for example switching it to **Make changes**, or typing a Claude model name), the save is refused, nothing is written, and the red line at the bottom of the dialog says why.

## `observe` vs `act`: read this before you flip the switch

In the dialog these are **Read only** (`observe`) and **Make changes** (`act`).

**Read only** is enforced by an allowlist, not by the prompt being polite. A run can use `Read`, `Grep`, `Glob` and `Skill`, and **no shell at all**. It has no network either, unless you tick **Read pages on the web**. Harnu starts it with exactly those built-in tools, so tools that run commands or change things never load: not `Bash`, `Monitor`, the worktree tools, scheduled-task and workflow tools, `SendMessage` or `ToolSearch`; `Edit`, `Write`, `NotebookEdit` and subagents are denied by name on top of that. It gets git and pull-request facts from Harnu's own read tools (the worktree list, the fleet, a mission's progress), because a command that looks read-only can still write a file. A handful of Harnu's tools are reachable (reading memory, the fleet or a mission, creating or updating a roadmap card, sending a notification); anything that would start a session, open a worktree or dispatch cards is refused. It can raise a card and tell you; it cannot act on its own conclusion.

**Make changes is full, unattended write access.** It runs with permissions bypassed and every tool but Claude's own `SendMessage`, with the whole Harnu toolset: editing files, committing, pushing, dispatching sessions. The dialog shows a red note while it is chosen.

Each **Make changes** run connects to Harnu with a key of its own, so Harnu knows what the run caused:

- A session the run starts, directly or through a card it sends to the board, gets no Harnu tools (a mission step's session keeps the few its step needs), the first time and every time it is resumed. It can do the work it was given, but it cannot start another session.
- That session never starts an automation that listens for sessions stopping, failing or needing input, even after many later runs or a restart. Neither does the turn a run's message causes in another session, however long that turn runs. A message that has not started a turn within 10 minutes stops counting.
- A run reaches another session through Harnu's `message_session` rather than `SendMessage`, which is why it does not get `SendMessage`.
- A card the run sent stays marked as the run's until someone else sends it to the board again; then it starts like any other card.

**The one fact to remember: an automation that may make changes does not stop at the Approval Inbox.** The Inbox exists to hold a tool call until you click Allow or Deny; bypassing permissions skips it. If the prompt is ambiguous or the model has a bad turn, whatever it decides happens, with nobody there to say no.

Every run, either kind, starts with your own `settings.json` dropped, so your hooks do not run inside it. Harnu adds back its own hooks, which only report what the run is doing; nothing inspects the commands it runs. Treat **Make changes** as having no safety net beyond the prompt.

## What a cadence actually costs

Every run is a real model call, not a cheap poll. An automation every 5 minutes runs **288 times a day** in each project, whether or not anything changed. Before you set an aggressive cadence, open a run in **What it did** and look at what one costs, then multiply.

## The three real limits

- **Harnu has to be open.** Quit it, or let the computer sleep, and nothing runs until it is open again; there is no cloud fallback. What happens to a missed time is the **If missed** setting. Automations you had before this version run once; intervals created since wait for their next time.
- **Your own hooks do not run inside a run**, and Harnu's only observe it (see above).
- **At most two runs at once.** A third that comes due waits and starts when one ends. Only one run per automation waits: if its next time comes while it is still waiting, that one is recorded as `skipped`. An automation never overlaps itself. Those with **Run on boot** are the exception: they all start with the app, a few seconds apart.

**Skill not found.** When a prompt names a skill (`/name`) that Harnu could not find in a project at its last run, the run still starts, and the automation's row says **Skill not found: /name** in amber instead of when and where it runs. Fix the name in the prompt, or add the skill, and the mark goes away: at once if you remove the name from the prompt, at the next run otherwise. A skill that was found but refused (for example, one that declares hooks in a read-only automation) is not listed here; the run's history says why it was left out.

A project whose folder no longer exists is **paused** ("was not found" in Needs you) instead of running in a folder that is gone. The automation stays on, its other projects keep running, and that one resumes by itself once the folder is back, or you **Choose folder** or **Remove it here**.

## When an automation fails: Paused is not Off

Harnu sorts every failed run into one of three kinds:

- **Network, GitHub or a usage limit.** No connection, GitHub answering with a 5xx, the API overloaded, your plan's limit reached. Nothing is wrong with the automation, so these never count. It tries again after 1 minute, then 5, then 15, then every hour (or when a usage limit says it resets). After 24 hours of this you get one notice and a row in Needs you; a usage limit gets its row only when the reset is more than 5 hours away.
- **Signed out.** `gh` or Claude is signed out. It pauses at once, Needs you shows the command to copy (`gh auth login` or `claude auth login`), and every 5 minutes Harnu checks for free whether you have signed back in. It resumes by itself.
- **The run itself failed.** It ended with an error or ran past its time limit. These count: the third in a row pauses it, with one notice, and a row in Needs you.

These belong to one project: an automation in three projects can be paused in one and running in the others.

**Harnu never turns an automation off.** The switch is yours. Paused means Harnu is waiting for something; Off means you decided it should not run. **Try again** (in Needs you and in the details strip) lifts the pause, clears the failure count and runs it right away. A run that succeeds lifts a pause too. Stopping a run by hand is never a failure: it is recorded as `stopped`.

**Ones an older Harnu turned off.** Before this, three failures in a row switched an automation off. One switched off that way stays off; turn it on when you are ready.

**A file from a newer Harnu.** If `automations.json` was written by a newer version, the screen still lists your automations, nothing runs, and a strip under the header says they are read-only and why. New, Edit, Run now, the switch, delete and the Needs you buttons are disabled.

**Going back to an older Harnu.** Your automations live in `automations.json`. The first version with automations copied them there from `schedulers.json` and has not written `schedulers.json` since. An older version reads only `schedulers.json`, so it shows what you had before that update: anything added, changed or deleted since is not there, and one that was on then runs again.

## Network access is opt-in

A read-only automation can read any file you can read. If it could also reach the internet, a malicious line in anything it reads (a README, a commit message, a pull-request body) could tell it to put a file such as `.env` into a web address and fetch it. So it starts with no network tool at all, and you turn it on per automation: **Edit → More → Extras → Read pages on the web**. Only do so for one whose job needs the web, and keep its projects free of secrets. It is not offered for one that may make changes, which has no allowlist to begin with.

If an agent tries to turn it on, Harnu stops and asks you first, spelling out the risk. Turning it off never asks.

**Ones you already had.** Every automation saved before network access became opt-in started with it off, and Harnu posted one entry in your Activity bell, _"Automations: network access is now opt-in"_, listing the read-only ones whose prompt mentions a URL or `WebFetch`. It is delivered once.

## Extra read commands are retired

Older versions let a read-only automation carry **Extra read commands** (your own `Bash(...)` rules). Read only has no shell any more, so they grant nothing. One saved with them still has them on disk; each is ignored and shows on its runs as `rejected rule: Bash(…)`. An automation that really needs a shell is a **Make changes** job.

## Reading an automation's history

**What it did** is the history: every run of every project, grouped by day, newest first. Harnu keeps the most recent 200 runs per automation; older ones roll off. A run's stored result is cut at 4000 characters.

**Every run is asked to end with a result line**: `result: nothing` when it found nothing and did nothing, or `result: <one sentence>` saying what it found or did. That line is how Harnu tells a **useful run** from a quiet one: the bars, "useful runs this week", and the right slot of a row all count useful runs. Harnu removes the line from the result it stores. A run that leaves it out still counts as useful when it finished `ok` with something to say. Runs from before this version were never asked, so they count as neither.

**Open a run to see why it ran.** A run on the clock says "Ran on the clock at" its time. A run an event started says its trigger line instead, such as `Trigger: review requested · org/repo#418 · 4be1c02, at 09:12`, and how many more events on the same subject joined it. The line holds only ids, never a title or a comment.

**A run that is waiting leaves no row.** `skipped` means a time was dropped without starting Claude: another run of the same automation was already waiting, or **Only if** did not hold.

**Harnu keeps a count of each day**, 14 days per automation and project, in `automation-days.json` next to the run history, so the bars survive a restart even for an automation that fills its 200 runs in hours. If the file is missing Harnu rebuilds it from the history; if it cannot be read, Harnu moves it aside as `automation-days.json.corrupt` and rebuilds it.

## Old delivery watchdogs: review and remove them

Before Harnu watched missions by itself, a common setup was an automation whose prompt starts with `/harnu:delivery-watchdog` (or `/capy:delivery-watchdog`). Harnu now raises a stalled step, or a step with commits and no pull request, on its own without starting Claude, so those spend a run for nothing. They keep running after the update; Harnu never pauses, edits or removes one on its own.

**You are asked once**, as a row in Needs you ("{n} old delivery watchdogs are no longer needed") and, if Your move is set to **Live**, as a card in the Return here queue. **Keep them** answers for good and removes nothing. **Review** opens a dialog over this screen: one row per watchdog with its project, how often it runs, its runs in the last 7 days, and whether its folder still has an open mission. **Every row starts ticked**; untick the ones to keep and press **Remove {n}**. Closing the dialog with Esc or ✕ answers nothing. The `delivery-watchdog` skill itself stays available for a sweep you ask for by hand.

## Deciding how much you want to hear

Harnu always tells you when the machinery breaks: an automation paused after three failed runs, paused because a sign-in expired, failing on network or service errors for 24 hours, or paused because a folder disappeared. Each such notice is said once: the same notice about the same automation stays silent for 7 days. These also appear in Needs you for as long as they hold.

Everything else is **Tells you**:

- **Never**: nothing per run. You still get the notices above.
- **Only when it cannot work**: also every failed run (`error` or `timeout`), except network, GitHub, usage-limit and sign-in failures, and except runs you stopped or that were skipped.
- **When it finds something**: also every useful run.
- **Every run**: also every run that completed. A 5-minute automation on this setting is 288 notifications a day per project.

**Why Never is the default.** An automation's own prompt can already notify you (`notify` is one of the tools a read-only run may call), and the prompt is the only thing that knows whether _this_ run found something worth interrupting you for. Have it pass a `key` that names the finding (see [Agent control](agent-control.md)) and the same finding is said once in 7 days. So: **the prompt owns "tell me when something is interesting"; Harnu owns "tell me the machinery broke".**
