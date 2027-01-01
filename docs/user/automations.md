# Automations

An automation is a prompt that runs itself on the clock, in one or more of your projects, without you opening a session. Point it at a repo and tell it what to do ("check if there's a new PR and review it", "look for anything stale in the roadmap") and it runs every few minutes or hours, or on the days and times you pick, for as long as Harnu is open.

> **Knew the Scheduler?** This screen replaces it, and what it called a _worker_ is now an **automation**: same prompt, same schedule, same history, nothing to redo. A [worker](agent-control.md#handing-work-to-a-worker) is now something else (a session that sleeps until something happens to its goal), so this page doesn't use the word for automations.

## What an automation actually is

Every time an automation is due, Harnu starts a brand-new, invisible `claude -p` process in each of its projects: it reads the prompt, does its work, prints a result, and exits. It is **not** a session. It never shows up in your sidebar, in the fleet, or in the Approval Inbox, and you cannot open it mid-run to see what it is typing. Harnu keeps the process's own output and turns it into a run record afterward.

Nothing carries over from one run to the next. An automation has no memory of its previous run unless you tick **Start from its last result** (below), or the prompt itself checks something that lasts, like the repo or the roadmap board.

## Opening it

The footer pill on the right says **Automations** when nothing is happening, **{n} running** in green while runs are in progress, **{n} working** in green while a [worker](#workers) is working (that one wins over running), and **{n} need you** in amber when something needs you (that one wins over both). Click it from any state to open the screen, and click it again to close it. The shortcut is listed under **Toggle Automations** in Settings → Keyboard Shortcuts. The × in the header, Esc, or selecting a session in the sidebar closes it too.

The header has the screen's name, a short summary ("2 running · 1 working · 1 needs you", or "All quiet"), a **Find** field and **New**. Under it are up to four sections: **Needs you** and **Bots**, each shown only when it has something in it, then **Workers**, then **Automations**. **New** asks what to make: an **Automation**, a [**Worker**](#workers) or a **Bot** (no bots on Windows). The line at the bottom reminds you that these run on the clock. **Find** looks through names, projects, branches, prompts, briefs and goals, and shows only the sections with a hit.

**The whole screen works from the keyboard.** `/` jumps to the Find field. Tab stops once on each worker card, card header and automation row, then on the buttons. ↑ and ↓ move between the rows of a list, and ← and → switch between **By project** and **By subject**. Enter opens what has the focus. Esc steps back one layer at a time: the search text, then an automation's page (back to the list, with the focus on the row you opened), then the screen itself.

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
| A worker asks a question               | Open · **Answer**                  |
| A worker waits for your approval       | Open · **Review**                  |
| A worker reached its limit             | Open · **Give it 5 more wakes**    |
| A worker stopped                       | Open · **Try again**               |
| A worker says its goal is met          | Not yet · **Yes, end it**          |

For a worker's row, **Open** shows the worker's page, and **Answer** and **Review** open its session, where you give the answer. Each of these rows is also one card in Your move. Solving the row closes the card, and closing the card leaves the row.

There is no dismiss button: a row leaves by itself when its cause is gone. A new row is read out once by a screen reader.

**Old entries that could not be moved.** When Harnu moved your Scheduler workers to Automations, an entry it could not read was kept aside instead of being dropped, and so is an automation entry Harnu cannot read later on. Nothing runs from them. They show as one red row, "{n} old entries could not be moved to Automations". **Show file** opens the folder of the old `schedulers.json`, so you can see what they held (Harnu never changes that file). **Remove** asks you to confirm, then deletes them from Harnu's list, and the row goes away. Old delivery stewards, which Harnu retired and cleaned up when it started, are not part of this row.

**Network or service errors for 24 hours.** A run that fails on the network, a GitHub 5xx or an overloaded API is retried by Harnu on its own, so it is no row at first. After 24 hours of it, the automation gets a row ("has hit network or service errors for 24 hours in {project}"); **Try again** runs it right away. The row leaves as soon as a run gets through. A worker that could not be started or woken for 24 hours gets a row of its own in the same way ("Every start and wake has failed for 24 hours").

**A usage limit far from its reset.** When a usage limit says when it resets, automations wait until then. Most resets are a few hours away, so a reset 5 hours away or less shows nothing. A further one (a weekly limit, say) gives one row for everything it holds, automations and workers: "Usage limit reached, so {name} waits until 17:00", with the date when the reset is more than a day away. The row leaves once the reset is less than 5 hours away. **Try again** runs them now, which helps only if your limit has already been raised.

### Your automations

Your automations in cards, **By project** (the default) or **By subject**; the switch at the right of the section remembers your choice.

- **By project.** One card per project, in alphabetical order, with the project's colour, its name and how many of its automations are on. Click the card's header to open the project. An automation that runs in four projects shows in all four cards.
- **By subject.** One card per subject that has an automation: **Pull requests**, **Upkeep**, **Alerts** and **Personal**, each with how many useful runs it had this week. You pick an automation's subject in its dialog, under **More**.

Each row is one automation: its name, when it runs ("Weekdays at 08:30", "Every 30 minutes"), and in By subject where it runs, then 14 small bars for the last 14 days (today last; the taller the bar, the more useful runs that day; a red bar is a day with a failure) and on the right how long ago it last did something useful ("3h", "4d"). That last slot becomes a word only when something is not normal: **Running** (green dot), **Paused** (red) or **Off**. Automations that are off sit last in their card, dimmed. Click a row, or press Enter on it, to open the automation.

An automation that belongs to a bot carries the bot's initial in a small circle; point at it to read "Owned by" and the name.

**Find** filters as you type, by name, project and prompt text; for a bot, by its name, its place and the last thing it did. The first Esc clears the text; the next one closes the screen.

With nothing automated yet, the screen shows one card with **Create an automation** instead.

### An automation's details

The header gets a **‹ Automations** crumb to go back, and the actions **Run now**, **Edit**, delete, and the on/off switch. **Run now** runs it in every one of its projects at once.

- A strip under the header appears only when the automation is paused or off, saying why, with the one button that fixes it (**Copy command**, **Try again**, **Choose folder**, or **Turn on**).
- The title block shows what it does, how many useful runs it had this week, and its 14 days.
- **What it did** lists its runs by day (Today, Yesterday, then the date): the time, the project and what it did. Runs that found nothing are folded into one line per day ("Checked 9 times, found nothing new."). Click a run to read its full result, why it ran, the model and how long it took; one opens at a time. A run in progress is the first row, with **Stop**.
- **The rule** says, in sentences, when it runs, the only-if window, what it does, whether it may make changes, when it tells you, and what it runs on.
- **In {n} projects** lists each project with its runs this week, or **Paused**.

Clicking a project's card header opens that **project**: its automations in one card, what happened there in the last 7 days, and **New here**, which offers an automation or a bot with that project already filled in. Going back returns you to where you were.

## Workers

A [worker](agent-control.md#handing-work-to-a-worker) is one job: a session that works toward a goal, sleeps between events and goes away when the goal is met. You can start one, or a session can hand one off.

**Starting one.** Two ways, both opening the **New worker** form:

- Right-click a session and choose **Hand off to a worker…**. The form is already filled in: the goal ("Take #412 to merge" when the branch has a pull request, else the session's title), the project, how it ends and, a little later, a brief written from the session by Claude Haiku. You can press **Start worker** without waiting for the brief; Harnu then writes one when the worker first starts. Whatever you type is never replaced. The session you hand off stays open. The entry is missing on a terminal, on a session with nothing on disk yet, on a worker's own session and in a folder where agents are blocked. **A bot's session cannot be handed off**: a worker runs without the bot's rules, so the form says so and **Start worker** stays off. For a separate job, use **New → Worker**.
- **New → Worker** in this screen's header, or **New worker** on the empty Workers line.

The form asks for:

- **Goal** (one line) and **Project**.
- **Ends when**: the pull request merges or closes, its branch's checks pass a number of times in a row (or its pull request merges or closes first), a mission step is done, a card is done, or you confirm it. All but the last need a target, picked under it.
- **Wakes when**: a check turns red, someone reviews or comments, the branch has a conflict (these three need a pull request or a checks finish), a mission step is done, or every morning at 09:00.
- **Gives up**: after 7 days or 10 wakes unless you change it.
- **Brief**: what it needs to know. If you clear it, none is written for you.
- **Allowed to**: the same permission mode as your own sessions in that project: the one Harnu is set to launch with, else the default in your Claude Code settings, counting the project's own settings and, in a worktree or a subfolder, the main checkout's local ones (`bypassPermissions` and `auto` are not taken from a project's files, as Claude Code ignores them there). The form names it and says what runs without asking. It says so in red when permission checks are off, when Claude Code decides by itself, or when the mode could not be read or told for sure: Harnu launches with an agent, `--bare` or `--safe-mode`, or a settings file names an agent, which can bring a mode of its own. When nothing sets a mode, Claude Code starts in auto, and the form says so in red. A policy your organization pushes from a server or a device manager is not read. While the mode is being read, the row says **Checking…**.

While Harnu looks for the branch's pull request, **Ends when** has nothing selected and **Start worker** waits. You can choose a finish yourself at any moment. If the pull request cannot be read, the form says so and you pick what ends the worker. If a pull request Harnu already knew turns out to be closed or merged, the form says so and takes it back out. A brief you have not edited follows the pull request you pick.

**Start worker** with a field missing moves you to the first one. Esc closes the open target list first, then the form.

A pull request that already has a worker cannot get a second one: the form says so and links to it, and keeps what you typed. **Start worker** opens the new worker's page.

**In the sidebar**, a worker's sessions are folded under **Show {n} workers** below the folder's other sessions, each with a **Worker** badge when shown. They do not age out into the older sessions, and the sidebar filter shows one that matches. An archived one appears with the other archived sessions. A worker that needs you does not unfold them: it reaches you through Needs you and Your move.

**The cards.** Each worker has a card with its goal, its project and branch, its state (**Asleep**, **Working**, **Needs you**, **Stopped**), how far it is, what it is waiting for, how often it woke and who started it. The progress line depends on what ends the job: for a pull request it reads **Opened · Checks · Review · Merged**, and it can go back a step when a check turns red. Cards that need you come first, then stopped, working and asleep ones; they keep their places while your pointer is over them. Past six cards, **Show all** opens the rest.

**When it cannot start or wake.** The card and the page say what failed and when Harnu tries again ("Could not wake it. Tries again at 14:05."): after 1 minute, then 5, then 15, then every hour, or when the usage limit resets. **Wake now** on its page tries at once. After 24 hours without one that worked you get a Needs you row.

**Finished this week.** A job that finishes stays among the cards for a few seconds, then moves to this fold under them, with how it ended ("Merged · 2 wakes", "Closed, not merged · 3 wakes").

**A worker's page.** Click a card to open it. The strip at the top says what is going on and offers the one thing to do: **Stop** while it works, **Answer in session**, **Give it 5 more wakes**, **Try again**, or **Open #412** once it is done. A question's ready answers are listed there, but you answer in the session. Below are its progress, **What happened**, **The deal** (what ends it, what wakes it, when it gives up, and the permission mode its sessions start with now, in the same words as the form) and **Its session**, with how much of its context is used. The header has **Open session**, **Wake now** (while it sleeps) and **End it**, which asks first. In a narrow window these three become icons; hover one to see its name. Ending a worker changes nothing on GitHub or in git, and its session stays.

**In a blocked folder.** If you block a folder for agents while a worker is there, its next start or wake is held: nothing is lost, and nothing counts toward its wakes. Its card and page say so, and it goes on within half a minute of unblocking. A turn already running is not cut off (use **Stop** for that), the pull request can still end the job, and its days keep counting. A new worker cannot be started in a blocked folder.

A project's page lists its workers above its automations, with the jobs finished in the last 90 days, and its card on the main screen says how many are in progress.

## Creating an automation

**New ▸ Automation** opens the automation dialog. **Create automation** stays refused, with the reason under the field, until it has a name, at least one trigger, a prompt and at least one project. When Harnu cannot save a change, it says **Not saved.** and why; a save never fails in silence. If the list itself cannot be read, the screen says **Could not load your automations.** and why, with **Try again**.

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

## Bots

A bot is a helper with a name, instructions of its own, a memory, and routines. A plain automation starts from nothing every time; a bot reads its notes first and can write new ones.

### Making one

**New ▸ Bot** opens the form:

- **Name**: up to 40 characters.
- **Lives in**: where its files are. Choose one of your projects, or **General**, which is `~/Harnu/bots`. You cannot change this later.
- **Who it is**: its instructions, in your words: what it does, how it writes, what to warn you about. Harnu saves them in a file called `bot.md`.
- **Routines**: **Add** opens the automation dialog. A routine is an automation that belongs to the bot, and it runs where the bot lives. You can add more later, or have none and only talk to it.

In a project, a bot's folder is `.harnu/bots/<name>`, also when the project is a worktree: Cleanup then leaves [that worktree](cleanup.md#worktrees-a-bot-lives-in) to you; a general bot's is `~/Harnu/bots/<name>`. Inside are `bot.md`, a `memory` folder with its notes and a `journal` folder with a page for each day. They are plain files: open and edit them like any other.

### Its card

Each bot has a card with the last useful thing it did (and how long ago, when that was not today), where it lives and when it runs next. The line of points is its day: a full point ran, a full red point with **Failed** ran and failed, a pulsing ring with **Running** runs now, the ring in the bot's colour is next, a grey ring is later, and a red ring with **Did not run** did not run at its time. At most five points show. **+3** at the end means three more to come today; **+3** at the start means three earlier ones. A bot with nothing planned says so.

- **Talk** opens a session with the bot where it lives. The first time in a new folder, Claude Code asks whether you trust it. If your computer has no sandbox, or does not let it start, the bot can only read there, and Harnu tells you. In the sidebar the session is called "Talk with" and the bot's name, until your first message gives it a name of its own.
- **Click the card** to open the bot's own screen.

### Its screen

**Edit** and **Talk** are at the top. Below are four parts:

- **Today**: each routine of the day, with its time and what came of it. **Read** opens the whole result of a run, under the row. A run that failed says why, one that did not run says so, and one still to come says in how long.
- **Suggested changes**: what the bot would like to change in its instructions or its routines. It is there only when there is something to answer. See below.
- **Routines**: a switch for each, which saves at once. Click a routine to open it. **Add** makes a new one for this bot.
- **Memory**: **Who it is** opens `bot.md`, **What it learned** opens the folder of its notes, and **Journal** opens the latest page. **Open folder** shows the bot's folder in your file manager.

**Edit** opens the form, to change its name, who it is or its routines. In the form, switching a routine on or off, or editing one that exists, saves at once; the rest saves with **Save**. **Remove bot**, in the same form, turns its routines off and takes it off the list. Its folder and notes stay on disk. If it lived in a worktree, Cleanup can take that worktree from then on, notes included.

### When a bot suggests a change

A bot cannot change its own instructions or routines. It can suggest a change, and nothing happens until you accept. **Needs you** says so, and **Review** there takes you to the suggestions.

- **Click a suggestion** to see what would change: the text as it is now, and as it would be. Harnu works this out itself from the files, so read it rather than the title, which the bot wrote.
- **Accept** on a closed suggestion opens it first. Press it again to apply the change.
- **Go by the line under the title, not by the title.** The bot writes the title. Harnu writes the line under it: which routine changes, by its real name, and what in it, or `bot.md`. It stays beside **Accept** while you read.
- **All of a change must have been on your screen before Accept applies it.** Harnu cuts the change into small parts, and each one has to stay in view for a second. While some are left, **Accept** takes you to the next one, and a line says how many there are still to see. You can scroll through it yourself instead. A very long change takes long to accept; there is no way around that. If the text is too small to read, Harnu asks you to zoom in. Harnu knows what was on the screen, not whether you read it.
- **A press right after something changed does nothing.** Holding a key or a double click cannot answer a suggestion you did not see. Wait a moment and press again.
- **No** removes the suggestion and changes nothing. If the bot makes the same suggestion again in the next 30 days, Harnu ignores it.
- **Signs in the text.** `·` is a space, `→` a tab and `↵` a line end, where the change adds or removes them. A code such as `U+0430` stands for a hidden character, or for a letter of another alphabet inside an English word, which can look the same as an English one. A word written wholly in another alphabet gets no code, so read unusual words with care.
- **Characters you could not see** appear as a code, such as `U+200B`. They can make a text look different from what it is.
- **If the text or the routine changed after the bot suggested it**, Harnu does not apply it. It says so and shows the change against what is there now, and you can accept that. If the suggestion no longer fits at all, only **No** is left.
- **"2 suggestions could not be read"** counts the files Harnu refused, for example because they are damaged or hold hidden characters. They are in the `proposals` folder of the bot.

### When a bot does not run

The card says why, in amber, in place of the last thing it did.

- **Its files are missing.** Click the card, then **Edit**, write **Who it is** again and press **Save**. Harnu makes the missing files again. Without those instructions there is nothing to save.
- **Its folder is a link to another place, or cannot be read.** Harnu does not touch it. Put the folder right on disk; until then the form lets you remove the bot but not save it.
- **Its folder is not the one you chose any more.** Harnu keeps where a folder really is when you choose it for a bot or its routine. If a link leads somewhere else later, nothing runs there: another bot, or a commit you pulled, could have put it there. The message names the folder and where it leads now. Put the folder back, and routines go on by themselves. If you moved it yourself, choose it again: for the bot's own project, open the bot, click **Edit**, then **Choose the folder it leads to now** and **Save**; for a routine of a bot with its own folder, edit the routine, remove the project and add it again. Your own links work when you choose a folder through them: Harnu first shows where the link leads, and saves when you click **Yes, save**. In **Needs you**, **Choose folder** takes no link; choose the real folder there. A link inside a project where a bot has worked is refused, and so is one to a folder that holds your `~/.ssh`.
- **Look at where a link leads before you say yes.** The bot can work in that folder from then on. If you keep SSH keys outside `~/.ssh` and link to them, do not choose a folder that such a key, or a link on the way to it, lies in. When the key lies deeper in a folder that `~/.ssh` links to, that bot can read it. When a second link of yours inside the chosen folder leads to the key, every bot can read it, and that stays so after you take the project out of the routine.
- **A folder has too many folders that are no bot's.** The bots folder of a project may hold 200 besides your bots. The message names it; delete the ones you do not need, and the bot's routines go on by themselves. Bots of other projects still run.
- **A routine that makes changes is paused because there is no sandbox, or it cannot start.** When something is missing on Linux, **Needs you** shows the command that installs it. When everything is installed, it can say "bubblewrap is installed, but this system does not let the sandbox start.": see [Bots on Ubuntu](#bots-on-ubuntu).

Sometimes a bot is fine and one start fails. A routine then has a failed run in its history with the reason, and a Talk shows it in its terminal:

- **Harnu must close more places to it than Claude Code takes.** Harnu closes each worktree of the project and each folder with bots by name. It takes about a thousand projects with bots, or, on Linux, about 270 worktrees. Delete worktrees and bot folders you do not need.
- **Its instructions, its memory or the prompt is too long.** Make them shorter. This is a limit of Linux.
- **The computer did not let Claude Code start**, for example because the program is gone, may not run, or there is too little memory. The message gives the reason. Close what you do not need, or restart Harnu, and try again. On a Mac there are rare cases Harnu cannot see: the session then only says that it ended.

**A folder that a bot closed is opened again.** If a folder in a bot's project may not be opened, Harnu opens it before a bot in it, or in a project inside it, starts. That also undoes it when you closed the folder yourself. The folder's other rights stay. On a Mac, a list of rights (ACL) that hides itself is removed whole when the folder cannot be opened, when a session is to work in it or below it, or when it keeps Harnu from reading the bot's files.

**Two cases are left.** A bot can leave a program running after its session has ended. If that program keeps closing the folder, the other bots of that project, and of projects inside it, may not start, and the message says which folder Harnu could not read. End that program (Activity Monitor on a Mac shows it), and they start again. On a Mac, a bot's program can also give a folder a list of rights that hides itself and then lock the folder. Harnu cannot undo that; the message names the folder. Bots of other projects are not affected.

What a bot may and may not do is in [Agent control](agent-control.md#what-a-bots-session-may-do). The short version: it can never change its own instructions, and neither can anything it starts. Bots do not run on Windows yet.

### What bots need on Linux

Install these with your system's package manager, for example `sudo apt-get install bubblewrap socat curl`:

- **`bubblewrap` and `socat`**, the parts of the sandbox. Without them a routine that makes changes is paused, and a Talk opens read only.
- **`curl`**, in `/usr/bin` or `/bin` (on NixOS, installed for the whole system). It tells Harnu what a bot that runs commands is doing. Without it the bot still works and its rules hold, but its dot does not change, its questions do not come up in **Needs you**, and no notice says it has finished. **Needs you** on the Automations screen says so when such a bot starts, with the command that installs it. After you install it, press **Try again**; sessions that are already open and run commands show their state too. A bot that only reads does not need it.

macOS has all it needs. On Ubuntu there can be one more step:

### Bots on Ubuntu

On Ubuntu 26.04 a bot cannot run commands until one system rule changes. Ubuntu has an AppArmor rule for bubblewrap, `bwrap-userns-restrict`. Under it, the programs that bubblewrap starts hold no capability. Claude Code's sandbox needs one inside bubblewrap, so every command of a bot ends with `apply-seccomp: write /proc/self/setgroups (nested userns is capability-restricted; caller must provide CAP_SYS_ADMIN)`.

Harnu checks for this before a bot starts. A routine that makes changes is paused, and **Needs you** says "bubblewrap is installed, but this system does not let the sandbox start." A Talk opens read only.

To see whether your computer has this, run:

```bash
bwrap --ro-bind / / --dev /dev --proc /proc --unshare-user --unshare-pid --unshare-net unshare --user --map-root-user --pid --fork true
```

It prints nothing when the sandbox can start, and `unshare failed: Operation not permitted` when the rule stops it.

To let bots run commands, turn that rule off, then press **Try again**:

```bash
sudo ln -s /etc/apparmor.d/bwrap-userns-restrict /etc/apparmor.d/disable/
sudo apparmor_parser -R /etc/apparmor.d/bwrap-userns-restrict
```

This changes your whole system, not only Harnu: the programs that bubblewrap starts, such as Flatpak apps, are no longer held by that rule. It was measured on one computer, where Ubuntu's other limit on user namespaces was already off (`sysctl kernel.apparmor_restrict_unprivileged_userns` prints `0`). Where it prints `1`, this has not been measured. To put the rule back:

```bash
sudo rm /etc/apparmor.d/disable/bwrap-userns-restrict
sudo apparmor_parser -r /etc/apparmor.d/bwrap-userns-restrict
```

### What a bot can and cannot read

A bot can never open these, from its first start, whether it is a routine, a Talk or a session it started:

- **The notes and instructions of your other bots**, also of bots you removed.
- **Claude Code's private files**: your sign-in, also when it is a key in an environment variable such as `ANTHROPIC_API_KEY`, your settings (they can hold keys), the saved sessions of all your projects, your prompt history, pasted text, plans and tasks.
- **Your SSH keys** in `~/.ssh`. A bot's commands can still read your list of known servers and your public keys, which hold no secret.
- **Your macOS keychain**, with every password in it, because Claude Code keeps your sign-in there.
- **Harnu's own data**, except the skills Harnu gives to bots.

Harnu looks up where these are each time a bot's session starts, resumes or is forked. If it cannot, the session does not start, and Harnu says which place it could not read.

**It can still read your other files**, on the whole computer: documents, and keys such as the ones in `~/.netrc`. A private key somewhere else than `~/.ssh` is one of them, unless a link in `~/.ssh` leads to it or to its folder ([more on links](#links-in-your-ssh-folder)). A hard link that you made elsewhere to a key of `~/.ssh` can be read too. So give a bot only work you would trust it with, above all one that reads web pages. Some of what stays readable is easy to miss:

- **Images you pasted into a session.** Claude Code keeps them in its temporary folder, which a bot can read.
- **The rest of `~/.claude`**: your `CLAUDE.md`, rules, skills, agents, commands and plugins, and `shell-snapshots`, a copy of your shell's setup.
- **Notes of another bot that you committed to git.** They can be read from the project's history.
- **Other keys in environment variables**, such as `NPM_TOKEN`. A bot's commands see them, because your project may need them.
- **Notes of a bot you removed, after you move its project** to a place Harnu does not know. Add the project to Harnu again, or delete the notes.
- **A bot you make while another bot's session is open.** That session may read the new bot's notes until it ends.

**On a Mac, a bot cannot push over HTTPS with a password from your keychain**, which is where Git on a Mac usually keeps it. It can push over SSH instead.

### Pushing over SSH

**On a Mac, a bot that may run commands can push over SSH with a key your SSH agent holds.** The SSH agent is the program that keeps your keys ready after you add them with `ssh-add`. It works when all of this is true:

- the project's remote is an SSH address, such as `git@github.com:you/project.git`;
- `ssh-add -l` lists the key;
- you have connected to that server from this Mac before, so it is in your list of known servers, `~/.ssh/known_hosts`. That must be a plain file: when it is a link to another place, a bot cannot read it, and the push stops with "Host key verification failed". Your public keys must be plain files too if a bot should sign its commits with a key from the agent;
- Harnu uses the same agent as your terminal, and the agent's socket is not inside a folder that Harnu knows as a project (see below);
- no network proxy is set. With one (`HTTPS_PROXY` and similar, common in company networks) the agent stays closed to bots, and **a push over SSH fails**. Push the bot's branch yourself then.

A bot cannot read your `~/.ssh/config`, so a short server name you made up there does not work for it. **On Linux, bots cannot use the SSH agent**, because the protection there can only open every such connection or none.

**If a push fails, ask the bot in a Talk to run `ssh-add -l`** and look at the answer:

- **It lists your key:** the agent works, and the reason is one of the others above.
- **"The agent has no identities":** Harnu uses another agent than your terminal, or an empty one. That can happen when you open Harnu from the Dock and your terminal sets up its own agent. Run `echo $SSH_AUTH_SOCK` in your terminal, and have the bot run it too. If you set `SSH_AUTH_SOCK` in `~/.zshenv`, this comparison does not help: the bot's shell reads that file and shows your terminal's agent, while Harnu may use another. If the answers differ, or you set it there, quit Harnu and start it from that terminal with `/Applications/Harnu.app/Contents/MacOS/Harnu`.
- **"Could not open a connection to your authentication agent":** Harnu has no agent at all. Start Harnu from a terminal where `ssh-add -l` lists your key, as above.
- **"Error connecting to agent":** the agent is closed to bots. If you set `SSH_AUTH_SOCK` in `~/.zshenv`, start Harnu from a terminal first, as above. Otherwise, either a network proxy is set, or the agent's socket, the path that `echo $SSH_AUTH_SOCK` shows, lies inside a folder Harnu knows as a project. Harnu keeps it closed there because a bot could put something else in its place. This happens most when your home folder is one of the projects, because some password managers keep their socket under it. Removing the folder from the sidebar is not enough if it ever had a Claude Code session, so use an agent whose socket is elsewhere, such as the one macOS starts by itself.

**What a bot can do with your keys.** It cannot read or copy a key. But while its session runs it can use **every** key the agent holds, for anything that key opens: push to any of your repositories, or sign in to your servers and run commands there. It can also lend the keys to a server it signs in to, for as long as it is connected, and it can add keys to the agent, lock it, or remove your keys from it. Then you have to unlock it or add your keys again.

**To limit that:**

- Keep only the keys a bot may use in the agent. `ssh-add -d` with the path of a key takes that one out, and `ssh-add -D` takes out all. With no key in the agent, bots have none.
- Limit a key to one server when you add it, for example `ssh-add -h github.com ~/.ssh/id_ed25519`. The agent then refuses to use it anywhere else. Some password managers have an agent of their own that may not support this.
- Protect the branches that matter on GitHub, so that a push there needs a review.
- Do not start your agent with `ssh-agent -P '*'`. A bot could then run a program outside its protection.

**A bot's commands cannot reach your own computer**: no program that listens on it, and no signing in to it over SSH. There are gaps you should know about:

- **On Linux, a bot can still reach programs that listen on every address** of the computer (`0.0.0.0` or `[::]`), as many development servers and published Docker ports do, through `127.0.0.2` and similar addresses. Claude Code's protection takes exact addresses, and Linux answers on all of `127.x.x.x` (measured on Ubuntu 26.04). Harnu found no setting that closes only these. A program that listens only on `127.0.0.1` is not reached, so have your development servers and databases listen there only. Bots cannot use the SSH agent on Linux, so no key in your agent reaches an SSH server on your computer this way. A private key a bot can read as a file still could: see [What a bot can and cannot read](#what-a-bot-can-and-cannot-read).
- If Harnu cannot read all addresses of your computer, which is rare, a bot still starts, without the SSH agent. It can then reach programs through an address Harnu does not know.
- An address your computer gets while a session is open, for example on another Wi-Fi, is not blocked until that bot's next session.
- A bot could sign in to another computer, and from there back to your computer, if both accept a key from your agent.
- With a network proxy set, a bot's commands can reach programs on your computer through a name that the proxy leads back to it.
- `WebFetch`, the tool a bot reads web pages with, can open an encrypted (TLS) connection to a program on your computer. Plain HTTP does not get through. A local HTTPS service with a certificate that Claude Code trusts might be readable; that was not tested.

On a Mac, to close the ways back over SSH, keep **Remote Login** off (System Settings → General → Sharing), or do not accept the agent's keys on your Mac: leave them out of `~/.ssh/authorized_keys`.

### Links in your SSH folder

Harnu follows the links in `~/.ssh` and in the folders inside it, and closes what they lead to: a file, or a whole folder with everything in it.

- **A linked folder is closed for everything, not only for keys.** If you link your dotfiles folder and your real `.gitconfig` is in it too, a bot's commits fail with "unable to access '.gitconfig'". That is so too when your `~/.gitconfig` is a link into that folder. Link the key files one by one, or keep the keys in a folder of their own and link that.
- **A folder the bot needs stays open.** That is a folder that is, or holds, its project, its notes, your home folder, Claude Code's settings or its temporary files in `/tmp`. Only the private keys directly in it are closed. A key in a folder inside it, or one that another link in it leads to, can be read. So can a key that is not a text file, such as a `.p12`, or that comes after the first 64 KB of a file.
- **Such a folder with more than 10,000 files directly in it stops the bot.** The message names the folder and the link in `~/.ssh` that leads to it. A bot can cause this too, by making that many files, but only where a link of yours leads: in a project, it stops all bots of that project and of projects inside it; in Claude Code's temporary folder in `/tmp`, all bots. Remove the link from `~/.ssh`, or delete the files.
- **A second link on the way is not followed when it lies where a bot can write**: in a project where a bot has worked, in a bot's folder, or in the temporary files in `/tmp`. A bot could have made it. If a bot has worked in your home folder itself, that is every link in it. The key it leads to can then be read. Link straight to where the key really is.
- **A link to something that is not there yet**, such as a USB stick you plug in later, closes it only from the bot's next session.
- **Do not let a link in `~/.ssh` lead to something missing in a project.** A bot of that project can put a folder there and swap it while another bot works. The other bot can then lose its programs, such as `cat`, until its next session.
- **Keep `~/.ssh` itself out of your projects.** If it is a link to a folder in a project that is not there, a bot that was already running when you made the link can fill that place.

### Other effects

**If the folders of your bots are committed in a project**, `git status` and commits work for a bot, with warnings about the folders it cannot open. Commands that rewrite those files, such as `git stash`, can fail.

Because of this, a bot cannot look up its own earlier sessions. What it should remember belongs in its notes.

### Limits to know about

- **A bot that runs commands can change files that git ignores, and no review shows them.** This is about files in the project it works in. Two kinds matter most: commit hooks that a tool such as Husky keeps in `.husky/_`, and packages in `node_modules`. They run without the bot's protection when you, or a session that is not the bot's, commit, start or test the project in that folder. Harnu does not block this, because a bot could then not install packages. To lower the risk:
  - **Give the bot a worktree of its own.** Make the worktree first, then choose it under **Lives in** when you make the bot. The bot's commands cannot write in your main checkout or in your other worktrees then. A bot that lives in the main checkout can write in the worktrees inside it.
  - **Review the bot's work from another worktree, and commit, start and test it there.** Ask the bot to commit first, since uncommitted changes don't show there, then run `git switch --detach <the bot's branch>`. Install the packages there yourself.
  - **This is not a wall.** A bot can ask Harnu to start a session in any worktree of the project, your main checkout too, and that session can change such files there. To rule that out, review and run the work in a separate clone, outside the project's folder.
- **A repository inside a project where a bot has worked shows no branch, status or diff in Harnu.** That is a clone, a bare repository or a submodule inside the project, not the project's own repository or its worktrees. It stays that way after you delete the bot. Git in your own terminal is not affected.
- **In a project where a bot has worked, Harnu shows plain changes.** It does not start a diff program that your git config names (`diff.external`, `textconv`). Cleanup also does not delete a branch on a remote that is a folder inside such a project.
- **A bot that works in a submodule, or in a project whose git folder you keep elsewhere (`git init --separate-git-dir`), cannot commit.** It can edit files and read the history. For the project that holds the submodule, Harnu does not show changes inside its submodules that are not committed, and Cleanup cannot save its uncommitted work.
- **If Harnu's record of a bot's session is gone, that old session loses its protection.** Harnu keeps a small record of each session a bot had, and that is how it knows to protect the session when you resume it. While Harnu runs, it refuses to resume a session whose record disappeared. After a restart it no longer knows the session was a bot's, and resumes it like any other.
- **If a record is damaged but still there, old sessions cannot be resumed**, in one project or in all of them, because Harnu cannot tell which were the bot's. New sessions and new Talks work, unless the record is of a bot Harnu no longer knows: then no bot starts, because Harnu cannot tell where that bot's notes are, and the message names the record's folder. This lasts until you delete the damaged files by hand:
  1. Quit Harnu.
  2. Open Harnu's data folder: `~/Library/Application Support/harnu` on macOS, `~/.config/harnu` on Linux. Inside it, open `bot-sessions`.
  3. There is one folder for each bot. In it, each record is up to three files with the same name, ending in `.json`, `.starts` and `.turns`. A record is damaged when its `.json` or its `.starts` is missing, empty, cut short or cannot be opened; a missing `.turns` is normal. A bot's folder with no record in it counts as damaged too.
  4. Delete all the files with that name. If nothing else is left in the bot's folder, delete the folder too. Leave the other records alone.
  5. Start Harnu again. The sessions of the record you deleted can then be resumed, without the protection.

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
- **At most two runs at once.** A third that comes due waits and starts when one ends. Only one run per automation waits: if its next time comes while it is still waiting, that one is recorded as `skipped`. An automation never overlaps itself. A bot's routine also waits while a worker works in the same folder, unless you press **Run now**. Its row, its page and its bot say which worker it waits for. A worker that has just started and stands at a question such as "Trust this folder?" holds the routine too, with no time limit: it is in **Needs you**, the routine says so, and it runs once you answer the worker or end it. Those with **Run on boot** are the exception: they all start with the app, a few seconds apart.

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
