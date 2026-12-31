# Automations, workers and bots: the Scheduler grows up

**Status:** PRD v2, decisions resolved (2026-12-04; bots amended 2026-12-22) · **Card:** none yet · **Spec:** none yet, one per phase · **Mockup:** `docs/design/automations/` (draft, 6 screens, 32 states) · **Code read at:** `main` 622a3cc3

How to read it: sections 1 to 4 are the decision (ten minutes). Section 5 is the behaviour. Section 7 is the pixel contract, and Appendix A is the same contract as a table that a script checks against the HTML. Section 14 records the decisions taken with the operator; the body already follows them.

---

## 1. Summary

Today the Scheduler has one object, a "worker": a prompt that runs every N minutes forever. People use it for three different jobs, and it is the wrong shape for two of them.

This PRD splits it by one question: **when does it end?**

|                | Ends                         | Remembers                   | Example                                 |
| -------------- | ---------------------------- | --------------------------- | --------------------------------------- |
| **Automation** | Never, until you turn it off | No, each run starts fresh   | Review every PR I am asked to review    |
| **Worker**     | When its goal is met         | Yes, it is one conversation | Take PR #412 to merge                   |
| **Bot**        | Never                        | Yes, in its own notes       | Ada plans my day, and I can talk to her |

Two more changes make the split useful:

- **Things start because something happened**, not because 30 minutes passed. Harnu's own code watches GitHub, sessions, missions, files and the clock, with no model. Claude starts only when there is work.
- **Harnu suggests** an automation or a worker when it sees you doing the same thing by hand.

The screen becomes cards: what needs you first, then bots, workers, automations and ideas.

## 2. Problem and evidence

Measured on one real install: 32 workers, 2026-11-24 to 2026-12-03, 5,410 stored runs. "Cost" is the price the CLI reports per run, which is notional on a subscription, so use it only to compare.

| What                                                       | Measured                                                                        |
| ---------------------------------------------------------- | ------------------------------------------------------------------------------- |
| Runs a day at full uptime                                  | **1,256** (816 from workers that sessions created, 440 from the operator's own) |
| Operator's own workers: runs that found nothing to do      | **96.2%** of 2,000                                                              |
| Session-made watchdogs: notices sent, real actions taken   | **1,496 notices, 1 action** over 3,410 runs                                     |
| Watchdogs still checking a mission that was already closed | **10**, about 480 runs a day                                                    |
| Personal-assistant worker that runs every 30 minutes       | 57% of its spend went to runs that only said "skip"                             |

Why it happens:

1. **The clock is the only trigger.** A PR review worker asks "is there anything?" 48 times a day. The answer is almost always no, and each no costs a Claude process.
2. **Nothing has an end.** A watchdog for a mission keeps running after the mission closes, because a worker has no goal and no subject.
3. **Nobody knows who made it.** A worker has no origin field, so the 22 that sessions created sit in the same list as the operator's 10.
4. **The same news is repeated.** In one worker, all 181 notices were about the same finding, because a run does not know what the last one said.
5. **A bad network kills it.** Three failures in a row turn a worker off, even when the cause was the connection and not the worker.
6. **Missed runs vanish.** If the computer sleeps at 08:30, the morning plan does not happen.
7. **The screen shows everything at once.** It is a list by folder, where a healthy job, a dead one and one that needs an answer have the same weight.

Expected effect, from the same data: about 89 runs a day instead of 1,256 (-93%) with event triggers and native mission watching, for the same useful work.

## 3. Concepts

### 3.1 Glossary

| Word                  | Meaning                                                                                                                                       | Is it a thing in the list?                  |
| --------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------- |
| **Automation**        | A rule: when X, only if Y, do Z, in these projects. Stays on. Each run is a new, short Claude process that forgets everything.                | Yes                                         |
| **Worker**            | One job with an owner and a finish line. Inside it is a normal Claude session plus **the deal**: goal, ends when, wakes when, gives up after. | Yes                                         |
| **Bot**               | A helper with a name, a folder of notes and routines. You can talk to it.                                                                     | Yes                                         |
| **Trigger** (watcher) | The "when" of an automation, or the "wakes when" of a worker. It is Harnu code, uses no model, and disappears with its owner.                 | No, it is a part                            |
| **Condition**         | The "only if". Checked by Harnu code before Claude starts.                                                                                    | No                                          |
| **Routine**           | An automation that belongs to a bot.                                                                                                          | Shows as an automation with the bot's badge |
| **Idea**              | A suggestion from Harnu. Accepting it creates an automation or a worker.                                                                      | Only until you answer                       |
| **Run**               | One execution of an automation.                                                                                                               | In its history                              |
| **Wake**              | One time a worker was woken up.                                                                                                               | In its history                              |

### 3.2 A worker is a concept of its own

It is not "a session that Harnu keeps alive", and it is not an automation with a counter.

|                        | Session                 | Automation run         | Worker                                                     |
| ---------------------- | ----------------------- | ---------------------- | ---------------------------------------------------------- |
| Who drives it          | You, message by message | A rule                 | Its goal                                                   |
| Who decides it is over | You                     | The run ends by itself | **Harnu checks a fact**                                    |
| Between turns          | Waits for you           | Does not exist         | Asleep: the conversation is on disk, no process, no tokens |
| Continues with context | Yes                     | No                     | Yes                                                        |

The session that does a step of a mission is the same concept: goal = the step, ends when = the step is done. So missions get workers for free, and a worker started from a mission shows the mission step as its subtitle.

### 3.3 The example that defines it

You finish a login form in a session and open PR #412.

1. You right-click the session and choose **Hand off to a worker…**. The form is already filled in: goal "Take #412 to merge", ends when "PR merges".
2. The worker reads a short brief, has nothing to do, and goes to sleep. Nothing runs.
3. A check turns red. Harnu sees it (no Claude) and wakes the worker with one line: `[harnu-wake] check failed · PR #412 · unit`. It fixes the test, pushes, and sleeps.
4. Sam asks for a change. It wakes, fixes, replies, sleeps.
5. Sam approves. Nothing to do, so it is **not** woken.
6. The PR merges. Harnu sees it and ends the worker.

Three short wakes in two days, and you never opened the terminal. With an automation every 30 minutes, the same two days would be 96 runs with no memory of each other.

### 3.4 Which one do I need?

- "Every time…", "every Monday…" → **automation**.
- "Until it is merged", "until the test is stable" → **worker**.
- "Keep track of my day, and I want to ask it things" → **bot**.

An automation may start a worker instead of doing a quick run ("when a check turns red on my PR, start a worker that ends when it is green").

## 4. Users and stories

One person: a developer with several projects open in Harnu, on one computer.

| Id    | Story                                                                                                              |
| ----- | ------------------------------------------------------------------------------------------------------------------ |
| US-1  | When I open the screen, I want to see first what is stuck waiting for me, so that I can unblock it with one click. |
| US-2  | I want to hand a PR to someone who takes it to merge, so that I stop checking it.                                  |
| US-3  | I want reviews to start when I am asked for one, so that they are fast and nothing runs in between.                |
| US-4  | I want to know why something ran, so that I trust it.                                                              |
| US-5  | I want a job to stop by itself when its reason is gone.                                                            |
| US-6  | I want my morning plan even if the computer was asleep at 08:30.                                                   |
| US-7  | I want to see all that happens in one project.                                                                     |
| US-8  | I want Harnu to tell me what I should automate, with evidence, and never to do it by itself.                       |
| US-9  | As a session, I want to delegate a job with a finish line, so that I do not leave a timer behind.                  |
| US-10 | I want to talk to my assistant, and have it remember, without opening a terminal in its folder.                    |

## 5. Behaviour

### 5.1 Automations

Six parts, in the order of the form:

| Part           | Field                                                                                                          | Rules                                                                                                                                                                         |
| -------------- | -------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **When**       | 1 to 5 triggers; any one of them starts it                                                                     | See section 6                                                                                                                                                                 |
| **Only if**    | 0 to 8 conditions; all must hold                                                                               | Evaluated by Harnu, no model. Not a draft · from these people · branch matches · label is / is not · failed N times in a row · changed these paths · only between these hours |
| **Do**         | A prompt (skills by `/name`), or **start a worker** with a goal built from the event                           | The form warns when a `/name` resolves to nothing                                                                                                                             |
| **In**         | 1 to 20 projects                                                                                               | One automation, one history, N projects. Each project keeps its own "last run" and its own failures                                                                           |
| **Allowed to** | Read only (`observe`) or Make changes (`act`)                                                                  | Same meaning as today. See 5.10                                                                                                                                               |
| **More**       | Subject, model and effort, time limit, if missed, tells you, start from its last result, read pages on the web | Folded by default                                                                                                                                                             |

**Subject** decides the group on the main screen: Pull requests, Upkeep, Alerts, Personal. Default: any PR trigger → Pull requests; owned by a bot → Personal; issue, file or failed-session trigger → Alerts; everything else → Upkeep. You can change it in More.

**What starts a run**

1. A trigger fires. Harnu builds a dedupe key, such as `pr:org/repo#418:review-requested:<head-sha>`.
2. A key already used by this automation in this project is dropped.
3. Events for the same automation and project within **30 seconds** become one run. The latest event names it; the others are listed in the run.
4. Conditions are checked. If one fails, nothing starts, and the day's "found nothing" counter goes up by one.
5. If 2 automation runs are already going, the run waits in a queue. Today it is skipped; an event must not be lost. A queue holds at most 1 pending run per automation and project.
6. The run starts with one extra line before the prompt, made of ids and enum values only: `Trigger: review requested · org/repo#418 · 4be1c02`.

**Time triggers**

- _Every few minutes or hours_: 5 minutes to 24 hours, with optional days. It takes the same day buttons as _On days and times_; a trigger with no days runs every day, and that is the default (operator decision, 2026-12-09). The summary reads "Every 30 minutes" on every day, and "Weekdays, every 30 minutes" with Monday to Friday chosen.
- _On days and times_: any days of the week, up to 12 times a day, in the computer's time zone. On a clock change, a time that does not exist runs at the next minute that does, and a time that happens twice runs once.
- **If missed** has two options. _Run once when Harnu opens_ runs the most recent missed time, once, if it is less than 12 hours late or its next time has not come yet. _Skip it_ does nothing. Default: run once for days and times, skip for intervals.

**When it goes wrong**

| Class         | Examples                                            | What happens                                                                                                            | Counts toward the three failures? |
| ------------- | --------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- | --------------------------------- |
| **Transient** | No network, GitHub 5xx, usage limit reached         | Try again after 1, 5, 15 and 60 minutes, or at the reset time when the limit gives one. After 24 hours: Needs you       | No                                |
| **Sign-in**   | `gh` or Claude signed out                           | **Paused** at once, in Needs you, with the command to run. Resumes by itself when a free check passes (every 5 minutes) | No                                |
| **Real**      | The run ends with an error or passes its time limit | Third one in a row in the same project: **Paused** in that project, in Needs you                                        | Yes                               |

Harnu never flips your switch. _Paused_ is Harnu waiting for something, and it can resume. _Off_ is your decision.

**Notices** (Tells you): Never · Only when it cannot work (default) · When it finds something · Every run. The same news is announced once (D-10): a run passes an optional `key` to the `notify` verb, and the same key in the same folder is silent for 7 days. The scope is the folder, not the automation, because a run's MCP calls cannot be traced to the automation that started it (read-only runs share one credential per folder); a prompt or skill that wants its own silence picks a distinct key. A notice with no key behaves as today. Harnu's own notices (failures, pauses) carry a key that Harnu builds itself.

**Useful run** means a run that did or found something. A run reports it itself on its last line (`result: nothing` or `result: <one sentence>`), which Harnu adds to the system prompt. A run that reports nothing is counted but gets no line of its own in the history.

### 5.2 Workers

**The deal**

| Part           | Choices                                                                                              | Default                                          |
| -------------- | ---------------------------------------------------------------------------------------------------- | ------------------------------------------------ |
| **Goal**       | One line, 60 characters                                                                              | Filled from the session, PR or card              |
| **Ends when**  | PR merges (or closes) · Checks pass (N times in a row) · Step is done · Card is done · **I confirm** | PR merges if the branch has a PR, else I confirm |
| **Wakes when** | Check turns red · review or comment · conflict with the base · a time of day · step changes          | The first three for a PR                         |
| **Gives up**   | After N days or M wakes, whichever comes first                                                       | 7 days or 10 wakes                               |
| **Brief**      | What it needs to know, up to 4,000 characters                                                        | Summary of the session that hands it off         |
| **Allowed to** | Same permission mode as a new session in that project                                                | Startup setting of the folder                    |

**Harnu decides the end, not the worker.** The first four finish kinds are facts that Harnu reads. Only "I confirm" depends on a person: the worker says it is done, and a Needs-you row asks "Is it done?" with **Yes, end it** and **Not yet**.

**States**

| State     | Pill               | What is running                                                                                   | How it leaves                                |
| --------- | ------------------ | ------------------------------------------------------------------------------------------------- | -------------------------------------------- |
| Working   | green, pulsing dot | A Claude session                                                                                  | Its turn ends → Asleep, Needs you or Stopped |
| Asleep    | neutral, moon      | Nothing                                                                                           | A wake event, Wake now, or the finish fact   |
| Needs you | amber              | Nothing, except while a permission prompt or a question waits: stopping the process would lose it | You answer, approve or extend the limit      |
| Stopped   | red                | Nothing                                                                                           | Try again, or End it                         |
| Finished  | neutral, check     | Nothing                                                                                           | Final. Its session stays readable            |

```
start ─▶ Working ─▶ Asleep ──event──▶ Working
            │          │
            │          ├── limit reached ─▶ Needs you ── give it more ─▶ Asleep
            ├── asks or needs approval ──▶ Needs you ── answer ────────▶ Working
            └── real error ──────────────▶ Stopped ──── try again ─────▶ Working
   any state ── finish fact true, or End it ──▶ Finished
```

**The wake message** is one line of ids and enum values, never text that someone else wrote:

```
[harnu-wake] check failed · PR #412 · unit · 4be1c02
[harnu-wake] changes requested · PR #412 · by sam · review 91827
[harnu-wake] 3 events while Harnu was closed · PR #412 · check failed, comment, conflict
```

The worker then reads the details itself, with its own permissions.

**Rules**

- Events for the same worker within 30 seconds become one wake (D-24).
- An approval with no comment does not wake a worker whose only missing step is the merge.
- A worker's own push or comment never wakes it. It uses your GitHub sign-in, so nothing under your login wakes it, your own comments included (D-21). You steer it from its session or with Wake now.
- A review or comment wakes it only when its author is a collaborator with push access (D-20). Red checks and conflicts always do.
- **It shares its folder.** It runs in a new session in the folder of the session that handed it off, and waits while another session is working there. When it finds uncommitted changes that are not its own, it messages that session to settle them, and never commits, stashes or discards them itself. With no answer in 15 minutes it works around them, and asks you only when its fix needs those same files (D-23).
- The brief and the summary for a long conversation come from one small-model call over the transcript, with plain facts when it fails (D-25).
- If an event arrives while it is working, it is delivered after the turn ends, as one wake.
- At most **2 workers awake at once**. Others show "Waiting for its turn" and keep the order of their events.
- **Long conversations.** When the session has used more than 60% of its context, the next wake starts a new session from a summary (goal, what was done, what is open, the deal). The worker keeps its identity, history and limits. The old session stays readable from the history.
- **End it** stops the process if there is one and marks the worker Finished with "Ended by you". It never closes a PR, deletes a branch or removes a worktree.
- **Harnu closed:** nothing wakes. When it opens, Harnu compares each worker's last known facts with the current ones and sends at most one wake per worker.
- Finished workers stay under "Finished this week" for 7 days and then leave the main screen. They stay in the project's screen for 90 days.
- **In the sidebar** (D-2), a worker's session sits under its folder but is folded away by default, like teammates and archived sessions: a "Show {n} workers" row reveals them, each with a worker badge. A worker that needs you does not unfold that row; it reaches you through Needs you and Your move.

**How one starts**

| From                 | How                                                                                                                  |
| -------------------- | -------------------------------------------------------------------------------------------------------------------- |
| You                  | New → Worker                                                                                                         |
| A session you are in | Right-click it → **Hand off to a worker…**. The form opens already filled. The session itself is not moved or closed |
| A session, by itself | `start_worker` with `goal` and `finish` (section 8.5)                                                                |
| A mission            | A step dispatched to its own session is a worker, with the step as its finish. After phase 6 (D-22)                  |
| An automation        | Do → Start a worker. After phase 6 (D-22)                                                                            |
| A bot or an idea     | With your acceptance                                                                                                 |

### 5.3 Bots

A bot is a folder plus routines. It lives in one of two places (D-8): a **general bot**, tied to no repo, in `~/Harnu/bots/<slug>/`; a **repo bot** in `<folder>/.harnu/bots/<slug>/`. `.harnu/` is usually gitignored, so a repo bot's notes are versioned only if you choose to track that folder.

```
~/Harnu/bots/<slug>/  or  <folder>/.harnu/bots/<slug>/
  bot.md          who it is, how it speaks, what it may do. You edit it, the bot does not.
  memory/*.md     what it learned. One fact per file. The bot writes, you can edit or delete.
  journal/YYYY-MM-DD.md   what it did each day.
  proposals/*.json  changes it suggests. Nothing here is in force.
```

- **Routines** are automations with `ownerBot`. A run starts fresh, but `bot.md`, the memory index and today's journal are read in. Turning off the bot's last routine does not delete the bot.
- **Talk** opens a normal session in the bot's folder with the same files read in. It is an ordinary session in the sidebar. What it learns goes to the same memory.
- **What it may do** (D-15). A bot can do any kind of work, code and commands included. A routine keeps the automation's choice between read only and make changes, and in either one the bot can write its own `memory/`, `journal/` and `proposals/`. The phase 8 spec picks the default.
- **The gate** (D-15, D-16). A bot never edits `bot.md` or its own routines, and Harnu enforces it instead of asking the model to comply. The gate holds in routines and in Talk, for the file tools, for shell commands and for Harnu's own verbs. You can edit both at any time.
- **Suggested changes.** The bot writes a proposal with its reason, and you press Accept or No; a change you ask for in Talk arrives the same way. Accept applies exactly the stored change; if the target changed since, Harnu says so and asks again.
- **What a suggestion can target** (D-17). The text of `bot.md`, and an existing routine's times, prompt and on/off switch. Never a routine's mode, network access, folders or connectors, and never adding or deleting a routine: those are yours to change.
- A "No" is remembered, and the same suggestion does not return for 30 days.
- The day track on its card shows today's routine times: done, next, later.
- **Connectors.** Today a run has no connectors at all. A bot can be given named ones, read only, ticked one by one in its form (for example, calendar). Its routines and Talk get only those. The default is none. They ship as the last step of phase 8, only once their security review is done (D-9, D-18). The screens are drawn and approved (2026-12-22, 7.13). A bot with a connector ticked cannot run commands, in its routines or in Talk (D-19).
- Not in this PRD: phone or chat-app channels, voice, several bots talking to each other.

### 5.4 Needs you

The first section, and the only one that interrupts. It exists only when it has at least one row.

| Comes from                                  | Row                                              | Buttons                                                             |
| ------------------------------------------- | ------------------------------------------------ | ------------------------------------------------------------------- |
| Sign-in expired                             | "GitHub sign-in expired, so PR review is paused" | Open · **Copy command**                                             |
| Automation paused by 3 failures             | "PR review failed 3 times in portal"             | Open · **Try again**                                                |
| Worker asks a question                      | The question itself                              | Open · **Answer** (opens its session with the cursor in the prompt) |
| Worker needs an approval                    | "Wants to run `npm publish`"                     | Open · **Review** (the Approval Inbox row)                          |
| Worker hit its limit                        | "Used its 10 wakes, #412 is still open"          | Open · **Give it 5 more wakes**                                     |
| Worker stopped                              | "Could not push to feature/login-form"           | Open · **Try again**                                                |
| Worker could not start or wake for 24 hours | "Every start and wake has failed for 24 hours"   | Open · **Try again**                                                |
| "I confirm" worker says it is done          | "Is it done? …"                                  | **Yes, end it** · Not yet                                           |
| Bot proposals                               | "Ada suggests 2 changes to your routine"         | **Review**                                                          |
| Old watchdogs, once after the update        | "18 old delivery watchdogs are no longer needed" | Keep them · **Review**                                              |

- Order: red first, then oldest first. At most 4 rows, then "Show {n} more".
- One problem is one row, even when it stops 4 projects.
- Each row is also a card in the global **Your move** queue, with the source `automations`. Dealing with one clears the other. With Your move off, the section still works.
- A row leaves when its cause is gone. There is no dismiss: a row you can dismiss is a row that should not exist.

### 5.5 Ideas

Harnu looks at its own records once a day and after a worker finishes. No model.

| Detector               | Fires when                                                                              | Suggests                     |
| ---------------------- | --------------------------------------------------------------------------------------- | ---------------------------- |
| The same fix by hand   | A check turned red on your PR and you pushed the fix, 4 or more times in 14 days        | Automation: CI doctor        |
| A PR left behind       | Your PR has a red check or an unanswered review, and no session touched it for 18 hours | Worker: take it to merge     |
| The same first message | 3 or more sessions in 14 days start with the same normalised first message              | Automation on days and times |
| Mostly nothing         | An interval automation found nothing in 95% or more of at least 40 runs                 | Change its trigger           |
| Runs too often         | A timed automation had 1 useful run or fewer in 14                                      | Run it less                  |

- At most 3 at a time, most evidence first. An idea expires after 14 days. "Not now" hides that detector for that subject for 30 days.
- Every card says the evidence in numbers and what it would cost.
- **Set it up** opens the normal form, filled in. Nothing is ever created without that form being saved.
- Detectors read counts and ids from Harnu's own files. The text of your messages is compared as a hash and is not stored.

### 5.6 Missions watched by Harnu

The existing mission observer (every 60 seconds, no model) gets three rules. They replace the delivery watchdog.

| Finding         | Rule                                                                   | Key (one notice each)                    |
| --------------- | ---------------------------------------------------------------------- | ---------------------------------------- |
| Stalled         | A running step whose sessions are all quiet for over 1 hour            | `<mission>/<step>:stalled@<last change>` |
| Pushed, no PR   | The step's branch has commits, a clean tree, no PR, and nobody working | `<mission>/<step>:no-pr@<sha>`           |
| Waiting for you | An operator blocker older than 2 hours                                 | `<mission>/<blocker>:waiting`            |

The check stops when the mission closes. The notice goes to Your move and to the mission's own next-step card. The bundled `delivery-watchdog` skill stays for other uses, but `orchestrate-delivery` stops creating a worker for it.

### 5.7 What happens to today's workers

- Every current worker becomes an **automation** with the same id, name, prompt, projects, cadence, mode, model, limits, notices, history and on/off state. No behaviour changes on the day of the update.
- `schedulers.json` is copied, not rewritten. A previous Harnu version can still open its own file.
- **Old watchdogs** are found by their prompt starting with `/harnu:delivery-watchdog` (or `/capy:`). They keep running until you decide. One Needs-you row offers to review them; the dialog lists each one with its mission and whether it is closed, all ticked. **Nothing is removed without your click.**
- Workers with the same normalised prompt in different projects are offered as one automation in N projects, in the same dialog, in a later release (D-6).

### 5.8 Names

- The feature and the takeover are called **Automations** (D-1). The footer pill, keyboard action, Settings strings and user docs follow.
- "Scheduler" disappears from visible copy. The word "worker" changes meaning, so the docs page gets a two-line note for people who knew the old one.
- Internal ids stay: view id `scheduler`, `scheduler:*` IPC channels, `schedulers.json`, keybinding id `view_scheduler`. This is the same policy as the earlier product renames. Visible copy is about 20 to 25 files and one day; a full rename is 100 to 150 files and leaves permanent alias debt.
- Not used, and why: _Routines_ (Claude Code's former name for its cloud tasks), _Autopilot_ (Cleanup already has one), _Agents_ (already means a session that controls Harnu), _Bots_ for the whole feature (only one of the three things is a bot).

### 5.9 Lessons kept from a real assistant

One install ran a homemade assistant as two timed workers for over five weeks. What it taught, as mechanisms:

| Seen                                                                                                | Kept as                                                         |
| --------------------------------------------------------------------------------------------------- | --------------------------------------------------------------- |
| It checked the time itself and answered "skip" in most runs                                         | Days and times are a trigger, not a line in the prompt          |
| One worker carried seven routines, with a timetable written in the prompt, to avoid more empty runs | A bot owns several routines, each with its own time and history |
| Its state was plain files: one per day, plus a log that it searched before repeating itself         | Journal and memory are files you can read                       |
| It missed whole mornings and Sundays because the computer was off                                   | "Run once when Harnu opens"                                     |
| It wrote proposals with evidence, but five sat for weeks because nothing showed them                | Suggested changes go to Needs you and have Accept and No        |
| Three network errors turned it off, and it stayed off until someone noticed                         | The failure classes in 5.1                                      |
| A run has no connectors, so it started a second Claude just to read a calendar                      | Connectors per bot (5.3)                                        |

### 5.10 Safety

1. **Text from strangers never reaches a prompt.** Only ids, enum values, shas, and logins that match GitHub's login pattern do. The run reads the PR or issue itself, under its own permissions.
2. **Make changes + a trigger that strangers can cause** needs a "from these people" condition. The form does not save without it. "Your team" means the repo's collaborators with push access (D-12): one `repos/{owner}/{repo}/collaborators?permission=push` read per repo, cached for a day, listed by name and editable.
3. The same rule holds in `create_automation`, which returns `TRIGGER_NEEDS_PEOPLE`.
4. Read only stays what it is today: an allowlist of read tools, no shell, web off unless turned on.
5. A worker is never more powerful than a new session in the same project, and its permission requests come to you. One exception: it may message a session you opened, only in its own folder (D-23). That message is input to the other session, never permission.
6. Runs and wakes are excluded from session triggers. Without this, "a session stops" would fire on itself.
7. A blocked folder cannot be a project of an automation created by an agent.
8. **A bot cannot change its own rules** (5.3). Matching the text of a shell command is not enough, because a script can write the file, so the phase 8 spec must choose a gate that also holds against the shell on every platform Harnu ships, and prove it with tests. If a platform cannot enforce it, a bot there gets no shell.
9. **A connector and commands never go together** (D-19), because a command could send out what the connector reads. The form does not save a bot that has a connector and a routine set to make changes, Harnu checks it again when a run or Talk starts, and Talk gets no shell while a connector is ticked. Only the connectors' security review can loosen this. It must also settle web access, which can send data out the same way.

## 6. Where events come from

All of it is Harnu code in the main process, so it works with the window closed or unfocused. "Who writes it" decides rule 2 of section 5.10.

| Trigger                             | Source                                                 | Delay       | Cost                            | Who writes it                     |
| ----------------------------------- | ------------------------------------------------------ | ----------- | ------------------------------- | --------------------------------- |
| Every few minutes or hours          | Clock, 30 s beat                                       | 30 s        | none                            | you                               |
| On days and times                   | Clock, 30 s beat                                       | 30 s        | none                            | you                               |
| A review is requested from you      | GitHub notifications, conditional request              | 60 s        | free when nothing changed (304) | **others**                        |
| New commits on a PR you reviewed    | Shared PR read of the repo                             | 60 to 120 s | one read per repo, shared       | **others**                        |
| Someone replies to you on a PR      | GitHub notifications, then the thread                  | 60 s        | free when nothing changed       | **others**                        |
| A PR is opened                      | Shared PR read                                         | 60 to 120 s | shared                          | **others**                        |
| A check turns red / green           | Shared PR read, only for open PRs that someone watches | 60 to 120 s | shared                          | **others** for other people's PRs |
| A PR merges                         | Shared PR read                                         | 60 to 120 s | shared                          | repo members                      |
| An issue is opened                  | Conditional request per repo                           | 60 s        | free when nothing changed       | **others**                        |
| A session stops / needs you / fails | Hook Bridge, `addTaskEventObserver`                    | under 1 s   | none                            | you                               |
| A mission step is done              | Mission observer                                       | 60 s        | none                            | you                               |
| A card moves                        | Board file watcher, extended to more than one folder   | 1 s         | none                            | you                               |
| A file changes                      | File watcher on the named path only, 2 s debounce      | 2 s         | none                            | you                               |

Rules for GitHub:

- **One reader for the app** (D-11). Automations, workers, missions, the PR stack and the review pane all read through it, and phase 5 moves the existing readers (`pr-stack.ts`, `review-ipc.ts`, the mission link facts) onto it. Ten automations on one repo are still one read. It spawns `gh` only through `gh-runner.ts`.
- It obeys the GitHub budget: at `low` it slows to 5 minutes, at `exhausted` or during `pausedUntil` it stops. The caption at the bottom of the screen then says so.
- It starts only for repos that a live trigger names.
- `gh event listen` (a preview that pushes events for one PR) may shorten the delay later. Nothing depends on it.
- Webhooks are out: a desktop app has no public address.

## 7. Screens, to the pixel

### 7.1 Conventions

- Measures are CSS pixels at 100% zoom. "W" is the width of the takeover itself, not of the window; the width steps use a container query on it.
- Reference frame: W 1232, height 860. Also drawn at 880 and 640.
- Colours are tokens from `themes.css`. The HTML uses the `catppuccin-mocha` values; every theme must work with the same token names.
- Spacing sits on the 2 px half-step of the 4 px grid that the System Monitor cards already use.
- **Folder colour** is the existing function of the path (`lib/folder-hue.ts`): solid for the stripe, 18% for the avatar, 7% for a tinted header.
- Every icon is Lucide, stroke 1.7 unless said otherwise.

### 7.2 Type roles

| Role         | Size / line / weight               | Colour           | Used for                      |
| ------------ | ---------------------------------- | ---------------- | ----------------------------- |
| Title        | 20 / 28 / 500, -0.015em            | `--color-text`   | The name on a detail screen   |
| Figure       | 22 / 28 / 600 mono, -0.02em        | `--color-text`   | "11" useful runs              |
| Dialog title | 13.5 / 20 / 600                    | `--color-text`   | Dialog header                 |
| Name         | 13 / 18 / 600                      | `--color-text`   | Section, card and group names |
| Header title | 13 / 18 / 500                      | `--color-text`   | The 40 px bar                 |
| Body         | 12.5 / 18 / 450                    | `--color-text-2` | Sentences                     |
| Row name     | 12.5 / 18 / 500                    | `--color-text`   | Automation rows, questions    |
| Small button | 11.5 / 18 / 500                    | `--color-text-2` | 24 px buttons                 |
| Caption      | 11 / 16 / 450                      | `--color-text-3` | Second lines, meta            |
| Number       | 11 / 16 / 400 mono, tabular        | `--color-text-4` | Counts and times inside cards |
| Eyebrow      | 10.5 / 14 / 500, +0.07em, capitals | `--color-text-4` | Today, Yesterday              |

### 7.3 State vocabulary

One word, one colour, one shape, everywhere (card, row, strip, footer).

| Word              | Colour            | Mark                       | Applies to          |
| ----------------- | ----------------- | -------------------------- | ------------------- |
| Working / Running | `--color-green`   | 6 px dot with a 14 px halo | Worker / automation |
| Needs you         | `--color-warning` | 6 px dot                   | Worker, footer      |
| Stopped / Paused  | `--color-red`     | 6 px dot                   | Worker / automation |
| Asleep            | `--color-text-3`  | moon 11                    | Worker              |
| Finished          | `--color-text-3`  | check 11, stroke 2         | Worker              |
| Off               | `--color-text-4`  | none, row at 55%           | Automation          |

A healthy automation shows no state, only when it last ran. The accent colour is not a state: it marks the one main action of a screen.

**Shape tells the concept:** a bot is a round avatar, a worker has a path with a finish, an automation is a row inside a group.

### 7.4 Frame

| Part                      | Spec                                                                                                                           |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| Header                    | `TakeoverShell`: 40 high, padding 0 12, gap 8, `--color-surface`, 1 px `--color-border` below                                  |
| Header, main screen       | `workflow` 15 in accent · "Automations" · summary (caption) · spacer · Find 220 × 26 · **New** 24 high, accent · close 22 × 22 |
| Header, detail screens    | Back crumb 24 high ("Automations", `chevron-left` 13) · "/" · name · spacer · actions 24 high · close                          |
| Summary                   | "{n} working · {n} need you". A zero part is left out. Both zero: "All quiet". Hidden when nothing exists                      |
| Body                      | Scrolls. Padding 18 / 18 / 12. Gap between sections 28 (main), 16 (details)                                                    |
| Bottom caption            | 30 high, padding 0 18, `radio` 12, caption in `--color-text-3`, one line, cut with an ellipsis (tooltip has it all)            |
| Section header            | 24 high, gap 8: icon 14 · name · count · definition (caption) · spacer · control                                               |
| Section header to content | 10                                                                                                                             |

Order of the main screen: **Needs you → Bots → Workers → Automations → Ideas.** What is missing leaves no gap, except Workers (7.7).

**Width steps**

| W              | What changes                                                                                                                                                                                                                                    |
| -------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| over 1000      | As drawn at 1232                                                                                                                                                                                                                                |
| 1000 and under | The bot's day track moves to its own line. Detail screens become one column                                                                                                                                                                     |
| 760 and under  | Section definitions and the header summary hide. Needs-you buttons go to a second line, aligned with the text. Columns marked "wide" hide: project name in the run list, big figure and 14-day bars on the detail header. First-use cards stack |

Grids fill by themselves: workers min 340, automation groups min 400, ideas min 300, gap 12.

### 7.5 Needs you

One card, rows inside it. Screen `overview`, every state except `quiet`, `empty`, `search`.

| Part             | Spec                                                                   |
| ---------------- | ---------------------------------------------------------------------- |
| Card             | `--color-sidebar`, 1 px `--color-border`, radius 10                    |
| Row              | Min height 52, padding 8 / 12 / 8 / 14, gap 12, 1 px line between rows |
| Order in the row | dot 6 · avatar 24 · question over source · buttons                     |
| Question         | 12.5 / 18 / 500, one line, ellipsis                                    |
| Source           | Caption: who, where, since when                                        |
| Buttons          | 24 high, gap 6. The one that solves it is last and filled (`soft`)     |

It has no accent button: New is the only accent of the screen, and the position already says "first".

### 7.6 Bots

One full-width card per bot, gap 12. The whole card opens the bot; Talk does not.

| Part      | Spec                                                                                                                      |
| --------- | ------------------------------------------------------------------------------------------------------------------------- |
| Card      | Grid 44 · 1fr · 360 · auto, column gap 16, padding 14 / 16, 82 high                                                       |
| Avatar    | 44 round, letter 18 / 700, folder colour                                                                                  |
| Text      | Name · last thing it did · "{folder} · next at {time}"                                                                    |
| Day track | 360 wide, 1 to 5 points. Node 10, line 2 thick. Done: filled. Next: ring. Later: grey ring. Label caption, time 10.5 mono |
| Talk      | 28 high, `soft`, `message-circle` 13                                                                                      |

More than 5 times a day: the 2 before and the 2 after the next one, and "+{n}".

### 7.7 Workers

Card 192 high at every width, so a row of cards stays level.

| Part        | Spec                                                                                                                                                                                    |
| ----------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Card        | Padding 14 / 14 / 10, gap 12, a 3 px stripe on top in the folder's colour                                                                                                               |
| Border      | `--color-border`; `--color-warning-line` when it needs you; `--color-red-line` when stopped                                                                                             |
| Head        | Avatar 30 with the finish icon · goal over "{project} · {branch or step}" · state pill 20 high                                                                                          |
| Finish icon | PR `git-pull-request` · checks `flask-conical` · step `milestone` · card `square-kanban` · I confirm `flag`                                                                             |
| Path        | 4 points. Node 10, border 2, line 2. Label caption, 6 below. Passed: filled in the folder's colour. Current: ring with an 18% fill, label 500. Needs you: amber ring. Stopped: red ring |
| Now         | 2 lines always reserved (36). What it waits for, or what it asks                                                                                                                        |
| Footer      | 28 high, 1 px line above, caption: "Woke 3 times · 4 days left" · spacer · `corner-down-right` 11 and who started it                                                                    |

**Points of the path**

| Ends when    | Points                                                                   |
| ------------ | ------------------------------------------------------------------------ |
| PR merges    | Opened · Checks · Review · Merged                                        |
| Checks pass  | Started · Green 1 · Green 2 · Green 3 (N = 1: Started · Running · Green) |
| Step is done | Started · PR open · Checked · Done                                       |
| Card is done | Started · PR open · Review · Done                                        |
| I confirm    | Started · Says done · You confirm                                        |

A point can go back. If checks turn red after the review started, Checks becomes current again.

- Order: needs you, stopped, working, asleep; then latest activity. Cards do not reorder while the pointer is over the grid.
- Over 6 cards: "Show all {n}".
- **None:** a dashed line 56 high: "No job in progress. A session can hand one off, or you can start one." and **New worker**. It stays because this is the concept people do not know yet.
- **Finished this week**: fold row 32 high. Open, it is a card with rows 40 high: result icon 13 · avatar 18 · goal · "{result} · {n} wakes" · day.

### 7.8 Automations

Control in the section header: **By project | By subject**, 24 high, remembered per install. **By project is the default** (D-7). The mockup's `overview:default` draws By project; `overview:by-subject` draws By subject.

**By subject**: one card per subject with at least one automation.

| Part           | Spec                                                                                                                                                                |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Group header   | 44 high, padding 0 14, gap 10: icon 14 in the group's colour · name · spacer · "{n} useful runs this week"                                                          |
| Row            | 48 high, padding 0 14, gap 10, 1 px line between. The whole row opens the automation                                                                                |
| Row content    | Avatar 24 with its icon · name over "{when} · {where}" · 14-day bars · 58 px slot on the right                                                                      |
| Where          | One project: its name. More: "{n} projects"                                                                                                                         |
| 14-day bars    | 68 × 16: 14 bars of 3 with gaps of 2. Height = useful runs that day, at least 6 px when there was one. A day with nothing: a 2 px grey mark. A day that failed: red |
| Right slot     | Time since the last useful run ("3h", "4d"). Replaced by a word only when it is not normal: Running, Paused, Off                                                    |
| Owned by a bot | The bot's round 18 px avatar after the name, tooltip "Owned by {bot}"                                                                                               |
| Off            | Everything except the word at 55%, at the end of its group                                                                                                          |

Group colours and icons: Pull requests blue `git-pull-request` · Upkeep cyan `wrench` · Alerts yellow `radar` · Personal magenta `notebook-pen`.

**By project:** one card per project, in alphabetical order. The header is tinted (7%), has a 3 px stripe at its left, shows avatar 24 · name · chip "{n} worker" · "{n} on" · `chevron-right` 13, and opens the project. An automation in 4 projects shows in 4 cards.

### 7.9 Ideas

| Part    | Spec                                                                                |
| ------- | ----------------------------------------------------------------------------------- |
| Card    | Dashed 1 px border, no fill, padding 12 / 14, gap 8                                 |
| Content | `lightbulb` 14 and what it would do · evidence, max 2 lines · cost or end (caption) |
| Buttons | 24 high, right: Not now · **Set it up** (`soft`)                                    |

### 7.10 First use, quiet, search

| State    | What shows                                                                                                                                                                                 |
| -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `empty`  | Nothing exists. Centred, max width 860: `workflow` 26, "Nothing automated yet", one line, 3 cards of 16 padding with their own button. No search, no bottom caption                        |
| `quiet`  | No Needs you, no Ideas, no worker. Summary "All quiet"                                                                                                                                     |
| `search` | Filters as you type, 80 ms after the last key. Searches name, project, branch, prompt, goal. Only Workers, Automations and Bots with hits show. Esc clears first, then closes the takeover |
| No hits  | The dashed 56 line: "Nothing matches “{text}”." and **Clear**                                                                                                                              |

### 7.11 Automation

Screen `automation`. States: `default`, `run-open`, `failing`, `off`, `edit`, `edit-trigger`, `edit-more`, `delete`.

Phase 4 draws the edit dialog as `p4-edit-trigger` (the trigger list, Time group only), `p4-edit-more`, and the two When modes open under the trigger row: `p4-edit-interval` (the minutes field and the day buttons, every day on by default) and `p4-edit-times` (the day buttons and the list of times). Both modes show the same seven day buttons (`Mon` to `Sun`, 28 high); on an interval, no day chosen is not a state: at least one stays on, and every day on is stored as no `days` at all.

| Part                            | Spec                                                                                                                                 |
| ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| Header actions                  | Run now · Edit · delete (22, `trash-2` 13) · switch 34 × 20 · close. 8 between                                                       |
| Strip (only when paused or off) | Min 44, radius 7, padding 7 / 8 / 7 / 14: icon 14 · bold fact and what to do · one button                                            |
| Title block                     | Avatar 44, radius 10 · name 20 / 28 · what it does, one line · figure and caption · bars 109 × 32                                    |
| Columns                         | 1fr and 340, gap 16, aligned to the top                                                                                              |
| **What it did**                 | Days (eyebrow), rows 34 high: time 40 wide · avatar 18 · project 84 wide · what it did · chevron                                     |
| Last line of each day           | "Checked GitHub {n} times, found nothing new. No Claude used." One line, however many checks there were                              |
| Open row                        | Block 50 px from the left, radius 7, `--color-surface`, padding 10 / 12: result, then why it ran, model and time. One open at a time |
| **The rule**                    | Pairs of icon 14, caption and sentence, 8 above and below, 1 px line: When · Only if · Do · Allowed to · Tells you · Runs on         |
| **In {n} projects**             | Rows 34: avatar 18 · name · "{n} this week" (or Paused in red)                                                                       |

A run in progress is the first row: the running dot in place of the time, what it is doing, and **Stop**.

### 7.12 Worker

Screen `worker`. States: `default` (asleep), `working`, `needs-you`, `limit`, `stopped`, `done`.

| Part              | Spec                                                                                                                                                                                                                          |
| ----------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Header actions    | Open session · Wake now (only while asleep) · End it (red outline, asks once) · close                                                                                                                                         |
| Strip             | Working: green, why it woke, **Stop**. Needs you: amber, the question, up to 2 ready answers and **Answer in session**. Limit: amber, **Give it 5 more wakes**. Stopped: red, **Try again**. Finished: neutral, **Open #412** |
| Title block       | Avatar 44 · goal · "{project} · {branch} · handed off by the session “{name}”" · pill                                                                                                                                         |
| Progress          | Card 90 high, padding 18 / 14 / 14. Node 14, line 2, label 12.5 / 18, caption below                                                                                                                                           |
| **What happened** | Days, rows 34: time 40 · icon 14 · sentence. Wakes are amber `zap`, the end is green, "Went back to sleep" is grey                                                                                                            |
| **The deal**      | Ends when · Wakes when · Gives up after (meter 4 high) · Allowed to                                                                                                                                                           |
| **Its session**   | Asleep or running, context meter, and the 60% rule in one line                                                                                                                                                                |

Ready answers come from the worker's own question when it uses a structured question with options. Otherwise only "Answer in session" shows.

### 7.13 Bot and project

**Bot**, states `default` and `first-day`. Accent action: **Talk**.

- **Today**: rows 48, time · icon · routine over its one-line result · **Read** (opens the stored result under the row).
- **Suggested changes**: only when there are some. Amber border. Rows 56: the change over its reason · No · **Accept**. A row opens to the old and the new value, written by Harnu; Accept applies only from an open row.
- **Routines**: rows 44 with a switch. **Memory**: `bot.md`, number of notes, journal, and **Open folder**.
- **Connectors** (card, last on the right): the ticked ones under "Read only", or "None", and **Choose**, which opens the form. State `proposal-open` draws an open suggestion. States `connectors`, `connectors-tools`, `connectors-code`, `connectors-none`, `connector-expired`.
- **Connectors in the form** (New and Edit): tick rows 34, name · "reads with {n} of {total} tools". The chevron opens the tools the bot can use, as chips, over the ones it never gets. A connector whose sign-in expired shows **Sign in**; one that does not say which tools only read cannot be ticked. With a connector ticked and a routine set to make changes, a red note says why and **Save** is off (D-19).
- **Sign-in expired**: amber strip under the title, **Sign in**. The bot keeps running without that connector.

**Project**, one state. Title block, its workers, its automations in one card, and on the right "What happened here" for all of them, last 7 days. **New here** opens the same menu with the project already filled in.

### 7.14 Menu, dialogs, footer

| Part             | Spec                                                                                                                                                                                                                                                      |
| ---------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **New menu**     | 300 wide, padding 4, radius 7, `--shadow-pop`, 2 under the button, right edges aligned. 3 items of 48: icon 16 · name over definition                                                                                                                     |
| **Dialog**       | The shared `ui/Dialog`. `lg` 720 for automation, worker and watchdogs; `md` 560 for bot and confirmations. Max height 84vh, only the body scrolls                                                                                                         |
| Field            | Label 92 wide, gap 12, control fills. 16 between fields. Hint: caption, 6 below                                                                                                                                                                           |
| Inputs           | 32 high, radius 5, `--color-bg`, 1 px `--color-border-2`. Text area 84 (66 in the worker's brief)                                                                                                                                                         |
| Choices          | Pills 28 high, gap 4, accent when chosen. "Make changes" is red when chosen, as today                                                                                                                                                                     |
| Tick rows        | 34 high, box 14                                                                                                                                                                                                                                           |
| Trigger row      | Min 32: `zap` 14 · sentence · edit 22 · remove 22                                                                                                                                                                                                         |
| **Trigger list** | Opens over the form, aligned with the fields, under "Add another". Two columns, items 28, groups: Time, Sessions, Missions and board, Files / GitHub. Picking one that needs a detail (a path, a time, a repo) turns the row into its small form in place |
| Red note         | Radius 5, padding 9 / 10, 11.5 / 17. Shows only with "Make changes"                                                                                                                                                                                       |
| More             | Fold 24 high. Open, the dialog grows to its maximum and scrolls                                                                                                                                                                                           |
| Footer           | Estimated runs a week (caption) · Cancel · main button                                                                                                                                                                                                    |
| Delete           | `md`. Says what stops and what is kept. Focus starts on Cancel                                                                                                                                                                                            |
| **Footer pill**  | In the app's status bar, 20 high, 11 px. Quiet: `workflow` 11 and "Automations". Working: green dot and "{n} working". Needs you wins over working: amber dot and "{n} need you". It toggles the takeover                                                 |

Saving is not allowed, with the reason under the field, when: there is no name, no trigger, no prompt, no project, an `act` trigger without people, or a worker without a finish target.

### 7.15 Copy deck

English is the source. Keys live under `automations.*` (and the footer pill's under `footer.automations.*`) in both locale files. "Drawn" says whether the string is in the HTML; the script checks those. "Phase" is the delivery phase that adds the key: a key is added to the locale files with the first phase that draws it, and phase 4 adds every phase 4 row at once (slice S-1), so the screens built after it find their copy in place. A plural message is stored as "singular | plural"; the deck shows the plural.

| Key                                     | English                                                                                                                                               | Drawn | Phase |
| --------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- | ----- | ----- |
| `automations.title`                     | Automations                                                                                                                                           | yes   | 4     |
| `automations.close`                     | Close Automations                                                                                                                                     | no    | 4     |
| `automations.readOnly`                  | Automations are read-only.                                                                                                                            | no    | 4     |
| `automations.notSaved`                  | Not saved.                                                                                                                                            | no    | 4     |
| `automations.loadFailed`                | Could not load your automations.                                                                                                                      | no    | 4     |
| `automations.dismiss`                   | Dismiss                                                                                                                                               | no    | 4     |
| `automations.ago`                       | {n} ago                                                                                                                                               | no    | 4     |
| `automations.summary.running`           | {n} running                                                                                                                                           | yes   | 4     |
| `automations.summary.working`           | {n} working                                                                                                                                           | yes   | 6     |
| `automations.summary.needYou`           | {n} need you                                                                                                                                          | yes   | 4     |
| `automations.summary.quiet`             | All quiet                                                                                                                                             | yes   | 4     |
| `automations.find`                      | Find by name, project or text                                                                                                                         | yes   | 4     |
| `automations.findLabel`                 | Find                                                                                                                                                  | yes   | 4     |
| `automations.new`                       | New                                                                                                                                                   | yes   | 4     |
| `automations.newHere`                   | New here                                                                                                                                              | yes   | 4     |
| `automations.menu.automation`           | A rule that runs again and again                                                                                                                      | yes   | 6     |
| `automations.menu.worker`               | One job that ends when its goal is met                                                                                                                | yes   | 6     |
| `automations.menu.bot`                  | A helper with a memory and routines                                                                                                                   | yes   | 8     |
| `automations.needs.title`               | Needs you                                                                                                                                             | yes   | 4     |
| `automations.needs.signIn`              | {service} sign-in expired, so {name} is paused                                                                                                        | yes   | 4     |
| `automations.needs.signInMany`          | {service} sign-in expired, so {n} automations are paused                                                                                              | no    | 4     |
| `automations.needs.failures`            | {name} failed 3 times in {project}                                                                                                                    | yes   | 4     |
| `automations.needs.failuresMany`        | {name} failed 3 times in {n} projects                                                                                                                 | no    | 4     |
| `automations.needs.folderGone`          | {project} was not found                                                                                                                               | no    | 4     |
| `automations.needs.folderGoneLast`      | {project} was not found, and it is the only project of {name}. Delete {name} or choose a folder.                                                      | no    | 4     |
| `automations.needs.transient`           | {name} has hit network or service errors for 24 hours in {project}                                                                                    | no    | 4     |
| `automations.needs.transientMany`       | {name} has hit network or service errors for 24 hours in {n} projects                                                                                 | no    | 4     |
| `automations.needs.usageLimit`          | Usage limit reached, so {name} waits until {time}                                                                                                     | no    | 4     |
| `automations.needs.usageLimitMany`      | Usage limit reached, so {n} automations wait until {time}                                                                                             | no    | 4     |
| `automations.needs.usageLimitWorker`    | Usage limit reached, so the worker “{name}” waits until {time}                                                                                        | no    | 6     |
| `automations.needs.usageLimitWorkers`   | Usage limit reached, so {n} workers wait until {time}                                                                                                 | no    | 6     |
| `automations.needs.usageLimitBoth`      | Usage limit reached, so {n} automations and workers wait until {time}                                                                                 | no    | 6     |
| `automations.needs.workerTransient`     | Every start and wake has failed for 24 hours                                                                                                          | no    | 6     |
| `automations.needs.sourceWorkers`       | In {n} projects · {ago}                                                                                                                               | no    | 6     |
| `automations.needs.unmigrated`          | {n} old entries could not be moved to Automations                                                                                                     | no    | 4     |
| `automations.needs.unmigratedWhy`       | Kept as they were; nothing runs from them                                                                                                             | no    | 4     |
| `automations.needs.showFile`            | Show file                                                                                                                                             | no    | 4     |
| `automations.needs.remove`              | Remove                                                                                                                                                | no    | 4     |
| `automations.unmigrated.title`          | Remove {n} old entries?                                                                                                                               | no    | 4     |
| `automations.unmigrated.body`           | They are deleted from Harnu's list for good. The old file they came from is not changed, so you can still read them.                                  | no    | 4     |
| `automations.needs.source`              | Automation in {n} projects · {ago}                                                                                                                    | yes   | 4     |
| `automations.needs.more`                | Show {n} more                                                                                                                                         | yes   | 4     |
| `automations.needs.open`                | Open                                                                                                                                                  | yes   | 4     |
| `automations.needs.copyCommand`         | Copy command                                                                                                                                          | yes   | 4     |
| `automations.needs.tryAgain`            | Try again                                                                                                                                             | yes   | 4     |
| `automations.needs.chooseFolder`        | Choose folder                                                                                                                                         | no    | 4     |
| `automations.needs.removeHere`          | Remove it here                                                                                                                                        | no    | 4     |
| `automations.needs.review`              | Review                                                                                                                                                | no    | 4     |
| `automations.needs.answer`              | Answer                                                                                                                                                | yes   | 6     |
| `automations.needs.proposals`           | {bot} suggests {n} changes                                                                                                                            | yes   | 8     |
| `automations.needs.confirmEnd`          | Is it done?                                                                                                                                           | no    | 6     |
| `automations.needs.confirmYes`          | Yes, end it                                                                                                                                           | no    | 6     |
| `automations.needs.confirmNo`           | Not yet                                                                                                                                               | no    | 6     |
| `automations.bots.def`                  | Keep a memory and own routines                                                                                                                        | yes   | 8     |
| `automations.bots.talk`                 | Talk                                                                                                                                                  | yes   | 8     |
| `automations.bots.title`                | Bots                                                                                                                                                  | yes   | 8     |
| `automations.bots.one`                  | Bot                                                                                                                                                   | yes   | 8     |
| `automations.bots.nextAt`               | next at {time}                                                                                                                                        | yes   | 8     |
| `automations.bots.done`                 | Done                                                                                                                                                  | no    | 8     |
| `automations.bots.failed`               | Failed                                                                                                                                                | no    | 8     |
| `automations.bots.next`                 | Next                                                                                                                                                  | no    | 8     |
| `automations.bots.later`                | Later                                                                                                                                                 | no    | 8     |
| `automations.bots.earlier`              | {n} earlier today                                                                                                                                     | no    | 8     |
| `automations.bots.more`                 | {n} more today                                                                                                                                        | no    | 8     |
| `automations.workers.def`               | One job each, gone when the goal is met                                                                                                               | yes   | 6     |
| `automations.workers.none`              | No job in progress. A session can hand one off, or you can start one.                                                                                 | yes   | 6     |
| `automations.workers.finished`          | Finished this week                                                                                                                                    | yes   | 6     |
| `automations.workers.wokeTimes`         | Woke {n} times · {d} days left                                                                                                                        | yes   | 6     |
| `automations.workers.queued`            | Waiting for its turn                                                                                                                                  | no    | 6     |
| `automations.state.asleep`              | Asleep                                                                                                                                                | yes   | 6     |
| `automations.state.working`             | Working                                                                                                                                               | yes   | 6     |
| `automations.state.needsYou`            | Needs you                                                                                                                                             | yes   | 6     |
| `automations.state.stopped`             | Stopped                                                                                                                                               | yes   | 6     |
| `automations.state.finished`            | Finished                                                                                                                                              | yes   | 6     |
| `automations.state.running`             | Running                                                                                                                                               | yes   | 4     |
| `automations.state.paused`              | Paused                                                                                                                                                | yes   | 4     |
| `automations.state.off`                 | Off                                                                                                                                                   | yes   | 4     |
| `automations.list.def`                  | Always on, each run starts fresh                                                                                                                      | yes   | 4     |
| `automations.list.group`                | Group automations                                                                                                                                     | yes   | 4     |
| `automations.list.bySubject`            | By subject                                                                                                                                            | yes   | 4     |
| `automations.list.byProject`            | By project                                                                                                                                            | yes   | 4     |
| `automations.list.useful`               | {n} useful runs this week                                                                                                                             | yes   | 4     |
| `automations.list.on`                   | {n} on                                                                                                                                                | yes   | 4     |
| `automations.list.allOff`               | off                                                                                                                                                   | yes   | 4     |
| `automations.list.projects`             | {n} projects                                                                                                                                          | yes   | 4     |
| `automations.list.skillNotFound`        | Skill not found: {name}                                                                                                                               | no    | 4     |
| `automations.bars.label`                | Last 14 days: {n} useful runs, {f} failures                                                                                                           | no    | 4     |
| `automations.bars.labelOneFailure`      | Last 14 days: {n} useful runs, 1 failure                                                                                                              | no    | 4     |
| `automations.subject.prs`               | Pull requests                                                                                                                                         | yes   | 4     |
| `automations.subject.upkeep`            | Upkeep                                                                                                                                                | yes   | 4     |
| `automations.subject.alerts`            | Alerts                                                                                                                                                | yes   | 4     |
| `automations.subject.personal`          | Personal                                                                                                                                              | yes   | 4     |
| `automations.ownedBy`                   | Owned by {bot}                                                                                                                                        | yes   | 8     |
| `automations.ideas.def`                 | From what you keep doing by hand                                                                                                                      | yes   | 7     |
| `automations.ideas.notNow`              | Not now                                                                                                                                               | yes   | 7     |
| `automations.ideas.setUp`               | Set it up                                                                                                                                             | yes   | 7     |
| `automations.caption`                   | Runs on the clock and on GitHub, session, mission, card and file events. Nothing runs while Harnu is closed.                                          | yes   | 4     |
| `automations.captionSlow`               | GitHub's hourly limit is almost used, so checks are slower until {time}.                                                                              | no    | 5     |
| `automations.empty.title`               | Nothing automated yet                                                                                                                                 | yes   | 4     |
| `automations.empty.line`                | Run a prompt on the clock, in the projects you choose.                                                                                                | yes   | 4     |
| `automations.empty.cardTitle`           | Automation                                                                                                                                            | yes   | 4     |
| `automations.empty.cardLine`            | A prompt that runs on the clock, like checking your PRs every 30 minutes. It stays on until you turn it off.                                          | yes   | 4     |
| `automations.empty.create`              | Create an automation                                                                                                                                  | yes   | 4     |
| `automations.search.none`               | Nothing matches “{text}”.                                                                                                                             | no    | 4     |
| `automations.search.clear`              | Clear                                                                                                                                                 | yes   | 4     |
| `automations.detail.didTitle`           | What it did                                                                                                                                           | yes   | 4     |
| `automations.detail.today`              | Today                                                                                                                                                 | yes   | 4     |
| `automations.detail.yesterday`          | Yesterday                                                                                                                                             | yes   | 4     |
| `automations.detail.quiet`              | Checked {n} times, found nothing new.                                                                                                                 | yes   | 4     |
| `automations.detail.ranOnClock`         | Ran on the clock at {time}                                                                                                                            | yes   | 4     |
| `automations.detail.rule`               | The rule                                                                                                                                              | yes   | 4     |
| `automations.detail.runsOn`             | Runs on                                                                                                                                               | yes   | 4     |
| `automations.detail.runNow`             | Run now                                                                                                                                               | yes   | 4     |
| `automations.detail.edit`               | Edit                                                                                                                                                  | yes   | 4     |
| `automations.detail.delete`             | Delete                                                                                                                                                | yes   | 4     |
| `automations.detail.enabled`            | On                                                                                                                                                    | yes   | 4     |
| `automations.detail.stop`               | Stop                                                                                                                                                  | no    | 4     |
| `automations.detail.usefulWeek`         | useful runs this week                                                                                                                                 | yes   | 4     |
| `automations.detail.offSince`           | Off since {date}. It does not run.                                                                                                                    | yes   | 4     |
| `automations.detail.turnOn`             | Turn on                                                                                                                                               | yes   | 4     |
| `automations.detail.signInStrip`        | {service} sign-in expired, so this is paused.                                                                                                         | yes   | 4     |
| `automations.detail.signInStripHint`    | Run the command in a terminal. It resumes by itself.                                                                                                  | yes   | 4     |
| `automations.detail.inProjects`         | In {n} projects                                                                                                                                       | yes   | 4     |
| `automations.detail.thisWeek`           | {n} this week                                                                                                                                         | yes   | 4     |
| `automations.project.count`             | {n} automations                                                                                                                                       | no    | 4     |
| `automations.project.happened`          | What happened here                                                                                                                                    | yes   | 4     |
| `automations.form.newTitle`             | New automation                                                                                                                                        | yes   | 4     |
| `automations.form.editTitle`            | Edit {name}                                                                                                                                           | yes   | 4     |
| `automations.form.name`                 | Name                                                                                                                                                  | yes   | 4     |
| `automations.form.when`                 | When                                                                                                                                                  | yes   | 4     |
| `automations.form.whenHint`             | Each run starts a fresh session in every project it is in.                                                                                            | yes   | 4     |
| `automations.form.addTrigger`           | Add another                                                                                                                                           | yes   | 4     |
| `automations.form.editTrigger`          | Edit                                                                                                                                                  | yes   | 4     |
| `automations.form.removeTrigger`        | Remove                                                                                                                                                | yes   | 4     |
| `automations.form.onlyIf`               | Only if                                                                                                                                               | yes   | 4     |
| `automations.form.addCondition`         | Add a condition                                                                                                                                       | yes   | 4     |
| `automations.form.do`                   | Do                                                                                                                                                    | yes   | 4     |
| `automations.form.promptHint`           | Type / to name a skill.                                                                                                                               | yes   | 4     |
| `automations.form.in`                   | In                                                                                                                                                    | yes   | 4     |
| `automations.form.addProject`           | Add project                                                                                                                                           | yes   | 4     |
| `automations.form.removeProject`        | Remove {name}                                                                                                                                         | yes   | 4     |
| `automations.form.allowed`              | Allowed to                                                                                                                                            | yes   | 4     |
| `automations.form.readOnly`             | Read only                                                                                                                                             | yes   | 4     |
| `automations.form.act`                  | Make changes                                                                                                                                          | yes   | 4     |
| `automations.form.actWarnLead`          | It acts without asking you.                                                                                                                           | yes   | 4     |
| `automations.form.actWarn`              | It can write, commit and post.                                                                                                                        | yes   | 4     |
| `automations.form.more`                 | More: subject, model, time limit, missed runs, notices                                                                                                | yes   | 4     |
| `automations.form.subject`              | Subject                                                                                                                                               | yes   | 4     |
| `automations.form.subjectHint`          | The group it sits in on the main screen.                                                                                                              | yes   | 4     |
| `automations.form.model`                | Model                                                                                                                                                 | yes   | 4     |
| `automations.form.effort`               | Effort                                                                                                                                                | yes   | 4     |
| `automations.form.effortLow`            | Low                                                                                                                                                   | yes   | 4     |
| `automations.form.effortMedium`         | Medium                                                                                                                                                | yes   | 4     |
| `automations.form.effortHigh`           | High                                                                                                                                                  | yes   | 4     |
| `automations.form.effortXhigh`          | Extra high                                                                                                                                            | yes   | 4     |
| `automations.form.effortMax`            | Max                                                                                                                                                   | yes   | 4     |
| `automations.form.timeLimit`            | Time limit                                                                                                                                            | yes   | 4     |
| `automations.form.minutes`              | Minutes                                                                                                                                               | yes   | 4     |
| `automations.form.minutesRun`           | minutes a run                                                                                                                                         | yes   | 4     |
| `automations.form.ifMissed`             | If missed                                                                                                                                             | yes   | 4     |
| `automations.form.missedRun`            | Run once when Harnu opens                                                                                                                             | yes   | 4     |
| `automations.form.missedSkip`           | Skip it                                                                                                                                               | yes   | 4     |
| `automations.form.tells`                | Tells you                                                                                                                                             | yes   | 4     |
| `automations.form.tellNever`            | Never                                                                                                                                                 | yes   | 4     |
| `automations.form.tellFailure`          | Only when it cannot work                                                                                                                              | yes   | 4     |
| `automations.form.tellFound`            | When it finds something                                                                                                                               | yes   | 4     |
| `automations.form.tellEvery`            | Every run                                                                                                                                             | yes   | 4     |
| `automations.form.extras`               | Extras                                                                                                                                                | yes   | 4     |
| `automations.form.carry`                | Start from its last result                                                                                                                            | yes   | 4     |
| `automations.form.network`              | Read pages on the web                                                                                                                                 | yes   | 4     |
| `automations.form.estimate`             | About {n} runs a week                                                                                                                                 | yes   | 4     |
| `automations.form.cancel`               | Cancel                                                                                                                                                | yes   | 4     |
| `automations.form.create`               | Create automation                                                                                                                                     | yes   | 4     |
| `automations.form.save`                 | Save                                                                                                                                                  | yes   | 4     |
| `automations.form.needName`             | Give it a name.                                                                                                                                       | yes   | 4     |
| `automations.form.needTrigger`          | Pick what starts it.                                                                                                                                  | yes   | 4     |
| `automations.form.needPrompt`           | Write what it should do.                                                                                                                              | yes   | 4     |
| `automations.form.needProject`          | Pick at least one project.                                                                                                                            | yes   | 4     |
| `automations.trigger.label`             | Pick what starts it                                                                                                                                   | yes   | 4     |
| `automations.trigger.time`              | Time                                                                                                                                                  | yes   | 4     |
| `automations.trigger.interval`          | Every few minutes or hours                                                                                                                            | yes   | 4     |
| `automations.trigger.times`             | On days and times                                                                                                                                     | yes   | 4     |
| `automations.rule.row`                  | {when} · {where}                                                                                                                                      | yes   | 4     |
| `automations.rule.list`                 | {items} and {last}                                                                                                                                    | yes   | 4     |
| `automations.rule.listItem`             | {items}, {next}                                                                                                                                       | yes   | 4     |
| `automations.rule.day.0`                | Sundays                                                                                                                                               | yes   | 4     |
| `automations.rule.day.1`                | Mondays                                                                                                                                               | yes   | 4     |
| `automations.rule.day.2`                | Tuesdays                                                                                                                                              | yes   | 4     |
| `automations.rule.day.3`                | Wednesdays                                                                                                                                            | yes   | 4     |
| `automations.rule.day.4`                | Thursdays                                                                                                                                             | yes   | 4     |
| `automations.rule.day.5`                | Fridays                                                                                                                                               | yes   | 4     |
| `automations.rule.day.6`                | Saturdays                                                                                                                                             | yes   | 4     |
| `automations.rule.dayLead.0`            | Sundays                                                                                                                                               | yes   | 4     |
| `automations.rule.dayLead.1`            | Mondays                                                                                                                                               | yes   | 4     |
| `automations.rule.dayLead.2`            | Tuesdays                                                                                                                                              | yes   | 4     |
| `automations.rule.dayLead.3`            | Wednesdays                                                                                                                                            | yes   | 4     |
| `automations.rule.dayLead.4`            | Thursdays                                                                                                                                             | yes   | 4     |
| `automations.rule.dayLead.5`            | Fridays                                                                                                                                               | yes   | 4     |
| `automations.rule.dayLead.6`            | Saturdays                                                                                                                                             | yes   | 4     |
| `automations.rule.lead.everyDay`        | Every day                                                                                                                                             | yes   | 4     |
| `automations.rule.lead.weekdays`        | Weekdays                                                                                                                                              | yes   | 4     |
| `automations.rule.lead.weekends`        | Weekends                                                                                                                                              | yes   | 4     |
| `automations.rule.lead.days`            | {days}                                                                                                                                                | yes   | 4     |
| `automations.rule.on.weekdays`          | on weekdays                                                                                                                                           | yes   | 4     |
| `automations.rule.on.weekends`          | on weekends                                                                                                                                           | yes   | 4     |
| `automations.rule.on.days`              | on {days}                                                                                                                                             | yes   | 4     |
| `automations.rule.everyMinutes`         | Every {n} minutes                                                                                                                                     | yes   | 4     |
| `automations.rule.everyHours`           | Every {n} hours                                                                                                                                       | yes   | 4     |
| `automations.rule.everyMinutesOn`       | Every {n} minutes, {on}                                                                                                                               | yes   | 4     |
| `automations.rule.everyHoursOn`         | Every {n} hours, {on}                                                                                                                                 | yes   | 4     |
| `automations.rule.leadMinutes`          | {lead}, every {n} minutes                                                                                                                             | yes   | 4     |
| `automations.rule.leadHours`            | {lead}, every {n} hours                                                                                                                               | yes   | 4     |
| `automations.rule.at`                   | {lead} at {times}                                                                                                                                     | yes   | 4     |
| `automations.rule.timesADay`            | {lead}, {n} times a day                                                                                                                               | yes   | 4     |
| `automations.rule.timesADayAll`         | {n} times a day                                                                                                                                       | yes   | 4     |
| `automations.rule.between`              | Between {from} and {to}                                                                                                                               | yes   | 4     |
| `automations.rule.runsOn`               | {model}, {effort} effort, up to {n} minutes                                                                                                           | yes   | 4     |
| `automations.rule.effort.low`           | low                                                                                                                                                   | yes   | 4     |
| `automations.rule.effort.medium`        | medium                                                                                                                                                | yes   | 4     |
| `automations.rule.effort.high`          | high                                                                                                                                                  | yes   | 4     |
| `automations.rule.effort.xhigh`         | extra high                                                                                                                                            | yes   | 4     |
| `automations.rule.effort.max`           | max                                                                                                                                                   | yes   | 4     |
| `automations.rule.act`                  | Make changes without asking you                                                                                                                       | yes   | 4     |
| `automations.delete.title`              | Delete {name}?                                                                                                                                        | yes   | 4     |
| `automations.delete.body`               | It stops now and never runs again. Its run history and day counts are deleted. Its projects, their files and any session it started are kept.         | yes   | 4     |
| `automations.delete.cancel`             | Cancel                                                                                                                                                | yes   | 4     |
| `automations.delete.confirm`            | Delete                                                                                                                                                | yes   | 4     |
| `automations.worker.endsWhen`           | Ends when                                                                                                                                             | yes   | 6     |
| `automations.worker.endsHint`           | Harnu checks this by itself. The worker cannot decide that it is done.                                                                                | yes   | 6     |
| `automations.worker.wakesWhen`          | Wakes when                                                                                                                                            | yes   | 6     |
| `automations.worker.givesUp`            | wakes, then asks you                                                                                                                                  | yes   | 6     |
| `automations.worker.start`              | Start worker                                                                                                                                          | yes   | 6     |
| `automations.worker.deal`               | The deal                                                                                                                                              | yes   | 6     |
| `automations.worker.wakeNow`            | Wake now                                                                                                                                              | yes   | 6     |
| `automations.worker.end`                | End it                                                                                                                                                | yes   | 6     |
| `automations.worker.more`               | Give it 5 more wakes                                                                                                                                  | yes   | 6     |
| `automations.worker.tryAgain`           | Try again                                                                                                                                             | yes   | 6     |
| `automations.worker.openSession`        | Open session                                                                                                                                          | yes   | 6     |
| `automations.worker.caption`            | Asleep costs nothing: no process and no tokens. It wakes only for the events in the deal.                                                             | yes   | 6     |
| `automations.worker.handOff`            | Hand off to a worker…                                                                                                                                 | no    | 6     |
| `automations.bot.suggested`             | Suggested changes                                                                                                                                     | yes   | 8     |
| `automations.bot.nothingChanges`        | Nothing changes until you accept.                                                                                                                     | yes   | 8     |
| `automations.bot.accept`                | Accept                                                                                                                                                | yes   | 8     |
| `automations.bot.caption`               | A bot never edits its own rules. It suggests, and you accept.                                                                                         | yes   | 8     |
| `automations.bot.changeRules`           | Change bot.md                                                                                                                                         | no    | 8     |
| `automations.bot.changeRoutine`         | Change {routine}                                                                                                                                      | no    | 8     |
| `automations.bot.before`                | Now                                                                                                                                                   | no    | 8     |
| `automations.bot.after`                 | Suggested                                                                                                                                             | no    | 8     |
| `automations.bot.moved`                 | This changed since {bot} suggested it. Here it is against what is there now.                                                                          | no    | 8     |
| `automations.bot.unfit`                 | This no longer fits what is there now.                                                                                                                | no    | 8     |
| `automations.bot.ignoredOne`            | 1 suggestion could not be read.                                                                                                                       | no    | 8     |
| `automations.bot.ignoredMany`           | {n} suggestions could not be read.                                                                                                                    | no    | 8     |
| `automations.bot.noSandbox`             | {routine} is paused: this computer cannot protect the rules of {bot} while it runs commands                                                           | no    | 8     |
| `automations.bot.noSandboxLinux`        | Install what is missing: {command}                                                                                                                    | no    | 8     |
| `automations.bot.talkReadOnly`          | {bot} is read only here, because this computer cannot protect its rules while it runs commands.                                                       | no    | 8     |
| `automations.bot.noResume`              | Sessions here cannot be resumed: a session record of {bot} cannot be read or is gone, so Harnu cannot tell which are its own. Start a new one.        | no    | 8     |
| `automations.bot.recordLost`            | This session was {bot}'s, and Harnu's record of it cannot be read or is gone, so it cannot open with the bot's rules protected. Start a new one.      | no    | 8     |
| `automations.bot.tooManyHomes`          | {path} has too many folders that are no bot's, so {bot} does not run. Delete the ones you do not need.                                                | no    | 8     |
| `automations.bot.tooManyFiles`          | {path} has more than 10,000 files directly in it, and the link {link} leads there, so {bot} does not run. Remove the link, or delete files there.     | no    | 8     |
| `automations.bot.tooBig`                | {bot} does not run: Harnu must close {count} places to it, more than Claude Code takes. Delete worktrees and bot folders you do not need.             | no    | 8     |
| `automations.bot.tooLong`               | {bot} did not start: its instructions, its memory or the prompt is longer than this computer takes. Make them shorter.                                | no    | 8     |
| `automations.bot.startFailed`           | {bot} did not start: this computer did not let Claude Code start ({reason}). Close what you do not need, or restart Harnu, and try again.             | no    | 8     |
| `automations.bot.gone`                  | Its bot was removed, so it does not run.                                                                                                              | no    | 8     |
| `automations.bot.remove`                | Remove bot                                                                                                                                            | no    | 8     |
| `automations.bot.removeTitle`           | Remove {bot}?                                                                                                                                         | no    | 8     |
| `automations.bot.removeBody`            | Its routines turn off and it leaves this list. Its folder and notes stay on disk.                                                                     | no    | 8     |
| `automations.bot.new`                   | New bot                                                                                                                                               | yes   | 8     |
| `automations.bot.edit`                  | Edit bot                                                                                                                                              | no    | 8     |
| `automations.bot.create`                | Create bot                                                                                                                                            | yes   | 8     |
| `automations.bot.save`                  | Save                                                                                                                                                  | no    | 8     |
| `automations.bot.cancel`                | Cancel                                                                                                                                                | yes   | 8     |
| `automations.bot.name`                  | Name                                                                                                                                                  | yes   | 8     |
| `automations.bot.livesIn`               | Lives in                                                                                                                                              | yes   | 8     |
| `automations.bot.livesInHint`           | The bot reads and writes its notes here. You can open and edit them like any file.                                                                    | yes   | 8     |
| `automations.bot.general`               | General, in {path}                                                                                                                                    | no    | 8     |
| `automations.bot.who`                   | Who it is                                                                                                                                             | yes   | 8     |
| `automations.bot.whoHint`               | Plans my day from my notes. Short sentences. Warns me about what is late, once.                                                                       | no    | 8     |
| `automations.bot.routines`              | Routines                                                                                                                                              | yes   | 8     |
| `automations.bot.routinesHint`          | Each routine is an automation that belongs to this bot.                                                                                               | yes   | 8     |
| `automations.bot.addRoutine`            | Add                                                                                                                                                   | no    | 8     |
| `automations.bot.needName`              | Give it a name.                                                                                                                                       | no    | 8     |
| `automations.bot.needWho`               | Say who it is.                                                                                                                                        | no    | 8     |
| `automations.bot.nameTaken`             | There is already a bot with this name here.                                                                                                           | no    | 8     |
| `automations.bot.homeTaken`             | There is already a folder with this name, and it is not empty.                                                                                        | no    | 8     |
| `automations.bot.cannotStart`           | bubblewrap is installed, but this system does not let the sandbox start. On Ubuntu, see "Bots on Ubuntu" in the Harnu user guide.                     | no    | 8     |
| `automations.bot.badHome`               | {path} is a link to another place, so {bot} does not run.                                                                                             | no    | 8     |
| `automations.bot.homeGone`              | {path} is missing, so {bot} does not run. Save its instructions to create it again.                                                                   | no    | 8     |
| `automations.bot.homeFailed`            | Harnu cannot read or create {path}, so {bot} does not run.                                                                                            | no    | 8     |
| `automations.bot.linkedFolder`          | {path} is not the folder you chose any more: it leads to {real} now. So {bot} does not run. Put the folder back, or choose it again in the form.      | no    | 8     |
| `automations.bot.linkedChoice`          | {path} goes through the link {link}. A bot can have made it, or it leads to a folder with your SSH keys. Choose a folder with no link on the way.     | no    | 8     |
| `automations.bot.chooseAgain`           | Choose the folder it leads to now                                                                                                                     | no    | 8     |
| `automations.bot.choosesAgain`          | When you save, {bot} works in {path}.                                                                                                                 | no    | 8     |
| `automations.bot.linkedAsk`             | This folder is a link to {real}.                                                                                                                      | no    | 8     |
| `automations.bot.linkedYes`             | Yes, save                                                                                                                                             | no    | 8     |
| `automations.form.linkedAsk`            | {name}: this folder is a link to {path}.                                                                                                              | no    | 8     |
| `automations.form.movedProject`         | {path} is not the folder you chose any more: it leads to {real} now. Put the folder back, or remove it here and add it again.                         | no    | 8     |
| `automations.bot.storeUnread`           | Harnu could not read its automations, so bots do not start.                                                                                           | no    | 8     |
| `automations.bot.gateLost`              | {bot} did not start, because the protection of its rules was not in place. Restart Harnu, and report it if it happens again.                          | no    | 8     |
| `automations.bot.missed`                | Did not run                                                                                                                                           | no    | 8     |
| `automations.bot.waitsForWorker`        | Waiting for the worker “{worker}”                                                                                                                     | no    | 8     |
| `automations.bot.waitsForYou`           | Waiting until you answer the worker “{worker}” in Needs you                                                                                           | no    | 8     |
| `automations.bot.nothingToday`          | Nothing planned today.                                                                                                                                | no    | 8     |
| `automations.bot.no`                    | No                                                                                                                                                    | yes   | 8     |
| `automations.bot.read`                  | Read                                                                                                                                                  | yes   | 8     |
| `automations.bot.memory`                | Memory                                                                                                                                                | yes   | 8     |
| `automations.bot.openFolder`            | Open folder                                                                                                                                           | yes   | 8     |
| `automations.bot.learned`               | What it learned                                                                                                                                       | yes   | 8     |
| `automations.bot.notesOne`              | 1 note                                                                                                                                                | yes   | 8     |
| `automations.bot.notesMany`             | {n} notes                                                                                                                                             | yes   | 8     |
| `automations.bot.nothingYet`            | Nothing yet                                                                                                                                           | yes   | 8     |
| `automations.bot.journal`               | Journal                                                                                                                                               | yes   | 8     |
| `automations.bot.journalDays`           | One file a day, {n} so far                                                                                                                            | yes   | 8     |
| `automations.bot.journalStarts`         | Starts today                                                                                                                                          | yes   | 8     |
| `automations.bot.livesInPlace`          | Lives in {place}.                                                                                                                                     | yes   | 8     |
| `automations.bot.inMinute`              | in 1 minute                                                                                                                                           | yes   | 8     |
| `automations.bot.inMinutes`             | in {n} minutes                                                                                                                                        | yes   | 8     |
| `automations.bot.inHour`                | in 1 hour                                                                                                                                             | yes   | 8     |
| `automations.bot.inHours`               | in {n} hours                                                                                                                                          | yes   | 8     |
| `automations.bot.firstTime`             | {when}, its first time                                                                                                                                | yes   | 8     |
| `automations.bot.lastUseful`            | Last useful {ago}: {line}                                                                                                                             | no    | 8     |
| `automations.bot.nothingLeft`           | Nothing                                                                                                                                               | no    | 8     |
| `automations.bot.onOff`                 | On or off                                                                                                                                             | no    | 8     |
| `automations.bot.hidden`                | Hidden character {code}                                                                                                                               | no    | 8     |
| `automations.bot.left`                  | {left} of {n} parts still to see. Accept goes to the next one.                                                                                        | no    | 8     |
| `automations.bot.allShown`              | All {n} parts were on the screen. Accept applies the change.                                                                                          | no    | 8     |
| `automations.bot.tooSmall`              | The text is too small to read at this zoom. Zoom in to accept.                                                                                        | no    | 8     |
| `automations.bot.lookAlike`             | Letter of another alphabet, {code}                                                                                                                    | no    | 8     |
| `automations.bot.openNotes`             | Open the folder of its notes                                                                                                                          | no    | 8     |
| `automations.bot.openJournal`           | Open its latest page                                                                                                                                  | no    | 8     |
| `automations.bot.openFailed`            | Harnu could not open {path}.                                                                                                                          | no    | 8     |
| `automations.bot.talkWith`              | Talk with {bot}                                                                                                                                       | no    | 8     |
| `automations.bot.suggestionGone`        | This suggestion is not there any more.                                                                                                                | no    | 8     |
| `automations.bot.connectors.field`      | Connectors                                                                                                                                            | yes   | 8     |
| `automations.bot.connectors.none`       | None                                                                                                                                                  | yes   | 8     |
| `automations.bot.connectors.choose`     | Choose                                                                                                                                                | yes   | 8     |
| `automations.bot.connectors.reads`      | reads with {n} of {total} tools                                                                                                                       | yes   | 8     |
| `automations.bot.connectors.expired`    | sign-in expired                                                                                                                                       | yes   | 8     |
| `automations.bot.connectors.unknown`    | does not say which tools only read                                                                                                                    | yes   | 8     |
| `automations.bot.connectors.canUse`     | {bot} can use                                                                                                                                         | yes   | 8     |
| `automations.bot.connectors.never`      | Never given to a bot, because they change something                                                                                                   | yes   | 8     |
| `automations.bot.connectors.hint`       | From your Claude Code setup. A bot gets only the ones you tick, and only the tools that read. With one ticked it cannot run commands, in Talk either. | yes   | 8     |
| `automations.bot.connectors.blocked`    | {routine} can run commands, so {bot} cannot use a connector.                                                                                          | yes   | 8     |
| `automations.bot.connectors.blockedWhy` | A command could send out what it reads. To save, untick {connector} or set {routine} to read only.                                                    | yes   | 8     |
| `automations.bot.connectors.empty`      | No connectors in Claude Code yet.                                                                                                                     | yes   | 8     |
| `automations.bot.connectors.emptyHint`  | Add one there and it shows here. {bot} works without any: it reads its notes and its project.                                                         | yes   | 8     |
| `automations.bot.connectors.readOnly`   | Read only                                                                                                                                             | yes   | 8     |
| `automations.bot.connectors.noneWhy`    | Reads only its notes and its project                                                                                                                  | yes   | 8     |
| `automations.bot.connectors.signIn`     | Sign in                                                                                                                                               | yes   | 8     |
| `automations.bot.connectors.strip`      | {connector} sign-in expired.                                                                                                                          | yes   | 8     |
| `automations.bot.connectors.stripWhy`   | {bot} keeps running and plans from its notes only.                                                                                                    | yes   | 8     |
| `automations.update.row`                | {n} old delivery watchdogs are no longer needed                                                                                                       | yes   | 4     |
| `automations.update.why`                | Harnu now watches missions by itself, without using Claude                                                                                            | yes   | 4     |
| `automations.update.keep`               | Keep them                                                                                                                                             | yes   | 4     |
| `automations.update.remove`             | Remove {n}                                                                                                                                            | yes   | 4     |
| `footer.automations.open`               | Open Automations                                                                                                                                      | yes   | 4     |
| `footer.automations.openState`          | Open Automations, {state}                                                                                                                             | no    | 4     |
| `footer.automations.running`            | {n} running                                                                                                                                           | yes   | 4     |
| `footer.automations.working`            | {n} working                                                                                                                                           | yes   | 6     |
| `footer.automations.needYou`            | {n} need you                                                                                                                                          | yes   | 4     |

Phase 4 draws the screen as it ships before events exist (phase 4 spec, "Phase 4 copy"), so five rows hold the phase 4 wording, and their later phase rewrites them:

| Key                           | Phase 4 (above)                                            | Rewritten by                 | Then                                                                                                         |
| ----------------------------- | ---------------------------------------------------------- | ---------------------------- | ------------------------------------------------------------------------------------------------------------ |
| `automations.caption`         | Runs on the clock. Events come later.                      | Phase 5 (shipped 2026-12-14) | Runs on the clock and on GitHub, session, mission, card and file events. Nothing runs while Harnu is closed. |
| `automations.detail.quiet`    | Checked {n} times, found nothing new.                      | Phase 5                      | Checked GitHub {n} times, found nothing new. No Claude used.                                                 |
| `automations.detail.offSince` | Off since {date}. It does not run.                         | Phase 5                      | Off since {date}. It is not watching GitHub.                                                                 |
| `automations.form.whenHint`   | Each run starts a fresh session in every project it is in. | Phase 5                      | Harnu watches for this by itself. Claude only starts when it happens.                                        |
| `automations.empty.line`      | Run a prompt on the clock, in the projects you choose.     | Phase 6                      | Three kinds of help, told apart by when they end. (with the three first-use cards)                           |

Phase 4 counts automation runs, so its summary and pill say "running" (PRD §7.3); phase 6 adds "{n} working" for workers. The slow-checks caption is `automations.captionSlow`: a JSON key cannot be both a message (`automations.caption`) and the parent of another. The sentences that describe an automation's rule ("Every 30 minutes, on weekdays", "Mondays at 09:00") come from one function, `describeAutomation`, built only from the `automations.rule.*` pieces above; design.md ("Rule sentences") maps each sentence shape to its key.

Words not to use in this feature: cron, tick, payload, precheck, dedupe, spawn, idle, hibernated, agent.

### 7.16 Motion

| What                    | How                                                                                   |
| ----------------------- | ------------------------------------------------------------------------------------- |
| Running dot             | Halo from 6 to 14 px and fading, 1.8 s. The existing pulse                            |
| Needs-you dot           | Opacity 1 to 0.45, 1.2 s. The existing needs-input blink                              |
| Hover on card or button | 140 ms / 100 ms, `--ease`                                                             |
| Takeover, dialog, menu  | The existing `anim-fade-in`, `anim-fade-in-scale`, `anim-overlay-fade`                |
| A card changes state    | Colour changes in 220 ms. The card does not move or pulse                             |
| A worker finishes       | The last point fills in 220 ms, the card stays 5 s, then goes to "Finished this week" |
| Reduced motion          | No loops, no transitions                                                              |

No control appears on hover in a place that was empty, so nothing moves under the pointer.

### 7.17 Keyboard and accessibility

- Tab order is the reading order. Cards and rows are one stop each, then the buttons inside them.
- Enter opens a card or row. ↑ and ↓ move between rows of a list, ← and → between points of the By subject control.
- `/` or the Find shortcut focuses the search. Esc closes one layer: menu, trigger list, dialog, search text, detail screen (back to main), takeover.
- Focus ring: 2 px accent, offset 2.
- Going back from a detail returns the scroll position and the focus to the card that opened it.
- Sections are named regions. Needs you is a polite live region: a new row is announced once.
- The path is an ordered list; the current point has `aria-current="step"`. State is always written as a word next to its colour.
- Bars are one image with a label: "Last 14 days: 11 useful runs, 1 failure".
- Every icon-only button has a tooltip and an `aria-label`.
- Contrast in the drawn theme: text 12.1, text-2 9.9, text-3 6.2, text-4 4.8 on a card; text-3 5.8 on the background. Text-4 is only used inside cards and on disabled or placeholder text.
- Nothing needs a pointer smaller than 22 × 22.

### 7.18 Changes to `design.md` first

| Section                   | Change                                                                                                                         |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| §5                        | `workflow` (the feature), `target` (worker), `repeat` (automation), `user-round` (bot), `hand` (needs you), `flag` (I confirm) |
| §6 "Scheduler (takeover)" | Replaced by "Automations (takeover)" with the content of 7.4 to 7.14                                                           |
| §6 "Button"               | Records 24 and 28 as the sizes used in takeovers; `ui/Button` has no such sizes today                                          |
| §6, new                   | "Path": the line of points, sizes `md` (node 10) and `lg` (node 14), also used by the bot's day                                |
| §6 "Footer"               | The pill of 7.14                                                                                                               |
| §7                        | The finish motion                                                                                                              |
| §8                        | The word list of 7.15                                                                                                          |

No new colour token.

## 8. Technical approach

### 8.1 Data

```ts
type Subject = 'prs' | 'upkeep' | 'alerts' | 'personal'
type Trust = 'self' | 'others' // derived from the trigger kind, never stored

type Trigger =
  | { kind: 'interval'; everyMinutes: number; days?: number[] } // 0..6; absent = every day
  | { kind: 'times'; days: number[]; at: string[] } // 0..6, "08:30", local time
  | {
      kind: 'pr'
      on:
        | 'review-requested'
        | 'updated-after-review'
        | 'reply'
        | 'opened'
        | 'check-red'
        | 'check-green'
        | 'merged'
      mine?: boolean
    }
  | { kind: 'issue'; on: 'opened' }
  | { kind: 'session'; on: 'stopped' | 'needs-input' | 'failed' }
  | { kind: 'mission'; on: 'step-done' }
  | { kind: 'card'; on: 'moved'; to?: string }
  | { kind: 'file'; path: string } // inside the project

type Condition =
  | { kind: 'not-draft' }
  | { kind: 'people'; logins: string[] }
  | { kind: 'branch'; glob: string }
  | { kind: 'label'; name: string; has: boolean }
  | { kind: 'paths'; globs: string[] }
  | { kind: 'failed-times'; n: number }
  | { kind: 'hours'; from: string; to: string }

type Origin =
  | { by: 'operator' }
  | { by: 'session'; sessionId?: string } // self-reported
  | { by: 'automation' | 'bot' | 'idea'; id: string }
  | { by: 'migrated' }

interface Automation {
  id: string
  name: string
  enabled: boolean
  subject: Subject
  origin: Origin
  triggers: Trigger[]
  conditions: Condition[]
  do:
    | { kind: 'prompt'; prompt: string }
    | { kind: 'worker'; goal: string; brief: string; finish: FinishKind; limits: Limits }
  folders: string[]
  mode: 'observe' | 'act'
  model: string
  effort: Effort
  timeoutSeconds: number
  carryLastResult: boolean
  allowNetwork?: boolean
  systemPrompt?: string
  ifMissed: 'run-once' | 'skip'
  notifyOn: 'silent' | 'failure' | 'found' | 'every' // 'found' is new
  ownerBot?: string
  pinnedAt?: number
  perFolder: Record<
    string,
    {
      lastRunAt?: number
      failureStreak: number
      paused?: { why: 'sign-in' | 'failures' | 'transient'; since: number; retryAt?: number }
      pending?: { key: string; line: string; at: number } // at most one
      seenKeys: string[] // last 200
    }
  >
}

type FinishKind = 'pr' | 'checks' | 'step' | 'card' | 'confirm'
type Finish =
  | { kind: 'pr'; repo: string; number: number }
  | { kind: 'checks'; repo: string; branch: string; times: number }
  | { kind: 'step'; missionId: string; stepId: string }
  | { kind: 'card'; folder: string; slug: string }
  | { kind: 'confirm' }
interface Limits {
  days: number
  wakes: number
}

interface WorkerJob {
  // "Worker" is taken in code by the old type
  id: string
  goal: string
  brief: string
  folder: string
  branch?: string
  origin: Origin
  finish: Finish
  wakes: Trigger[]
  limits: Limits
  state: 'working' | 'asleep' | 'needs-you' | 'stopped' | 'finished'
  ask?: { kind: 'question' | 'approval' | 'limit' | 'confirm'; text: string; options?: string[] }
  sessions: { id: string; startedAt: number; endedAt?: number }[] // last one is current
  facts: { pr?: string; checks?: string; reviewId?: string; baseSha?: string; at: number }
  events: { at: number; kind: string; text: string }[] // last 200
  wakeCount: number
  startedAt: number
  ended?: { at: number; how: 'fact' | 'you' | 'closed-unmerged' }
}

interface Bot {
  id: string
  name: string
  home: 'general' | 'repo'
  folder: string
  slug: string
  hue?: string
  connectors: string[]
}
// general: folder = ~/Harnu/bots/<slug>; repo: the project folder

interface Run {
  /* today's fields */ trigger?: { key: string; line: string; also?: string[] }
  folder?: string
  useful?: boolean
  failureClass?: 'transient' | 'sign-in' | 'real'
}
```

### 8.2 Files on disk

| File                                   | Content                                                                                                                                                  |
| -------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `<userData>/automations.json`          | `{ version: 1, automations, bots }`                                                                                                                      |
| `<userData>/workers.json`              | `{ version: 1, jobs }`. Separate, because it changes often                                                                                               |
| `<userData>/scheduler-runs/<id>.jsonl` | Unchanged place and format; new optional fields                                                                                                          |
| `<userData>/automation-days.json`      | `{ version: 1, automations }`: per automation and project, 14 local days of `{ useful, nothing, failed, skipped, unknown }` and `lastUsefulAt` (phase 4) |
| `<userData>/schedulers.json`           | Read once to migrate, never written again                                                                                                                |

Writes use the existing queued, atomic writer. An unknown `version` opens read-only, with a message.

**Day counts.** Run files keep only the last 200 runs of an automation across its projects, which a
frequent automation fills in hours, so `automation-days.json` keeps the counts the bars need on its
own. It is written at most once a minute and at quit, and rebuilt from the run files only when it is
missing; a file that is present but unreadable is moved aside as `automation-days.json.corrupt` and
rebuilt the same way. A run from before phase 4 was never asked for its `result:` line, so it counts
as `unknown`. Deleting an automation removes its counts; **Choose folder** moves a project's counts to
the picked folder (summed with any it has); **Remove it here** drops them.

**Migration.** It runs on the first boot without `automations.json`: copy each worker, map `everyMinutes` to an interval trigger, `folder` to `folders`, `failureStreak` to `perFolder`, set `origin: migrated` and guess the subject. It is idempotent. If one entry fails to parse, the rest migrate, and the failed one is kept in `unmigrated` and shown in Needs you. The row is red, "{n} old entries could not be moved to Automations", one for every such entry and every entry `automations.json` could not read; its buttons are **Show file** (the old `schedulers.json` in the file manager) and **Remove**, which after a confirm deletes those entries from `unmigrated`, and that clears the row (operator decision, 2026-12-09). A retired steward kept there is no row: boot removes what it left and says so in one notice. A worker that three network failures had turned off stays off.

### 8.3 Engine

```
sources (clock, github reader, hooks, missions, files)
   └─▶ event { kind, key, line, trust, folder }
         ├─▶ automations: match → dedupe → 30 s join → conditions → queue (2 at once) → claude -p
         └─▶ workers: match → 30 s join → finish check → wake (2 at once) → session turn
```

| Module (new, in `src/main/automations/`) | Job                                             | Tests                      |
| ---------------------------------------- | ----------------------------------------------- | -------------------------- |
| `events-core.ts`                         | Pure: match, key, join, conditions              | unit                       |
| `times-core.ts`                          | Pure: next time, missed time, clock changes     | unit                       |
| `failure-core.ts`                        | Pure: class of a failure, back-off              | unit                       |
| `github-reader.ts`                       | One read per repo, conditional requests, budget | unit with recorded answers |
| `jobs-core.ts`                           | Pure: worker state machine, limits, finish      | unit                       |
| `jobs-shell.ts`                          | Start, wake, park, hand over to a fresh session | integration                |
| `ideas-core.ts`                          | Pure: detectors                                 | unit                       |
| `store.ts`, `migrate.ts`                 | Files above                                     | unit                       |
| `ipc.ts`                                 | `automations:*` channels                        |                            |

What is reused:

- `scheduler-shell.ts` keeps running ticks. `dueWorkers` gains "or has a pending event". Its 30 s beat and cap of 2 stay.
- `addTaskEventObserver` for session events, with tick and wake sessions left out by their spawn owner.
- Waking uses `deliverUserTurn` and `session.wake` (they already wake a parked session without moving the operator's view), with a new `WakeGesture`: `worker-event`. Today this path goes through the renderer, so a wake needs an open window. Until that changes, wakes wait in the queue.
- A worker session is parked as soon as its turn ends and it has nothing pending.
- The mission observer runs the three rules of 5.6 in the pass it already makes.
- GitHub reads go through the budget tracker with a new consumer, `automations`.

### 8.4 Window to main

Request: `automations:list`, `:get`, `:save`, `:delete`, `:setEnabled`, `:runNow`, `:stopRun`, `:runs`; `jobs:list`, `:start`, `:wake`, `:stop`, `:end`, `:extend`, `:answer`, `:confirm`; `bots:list`, `:save`, `:talk`, `:proposal`; `ideas:list`, `:dismiss`. Push: `automations:changed`, `jobs:changed`, `ideas:changed`, at most one every 250 ms, with the changed items only.

Existing `scheduler:*` channels stay until the old screen is removed in phase 4.

### 8.5 For sessions (MCP)

| Verb                                                         | Change                                                                                                                                                |
| ------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| `create_automation`                                          | New. Triggers, conditions, prompt, folders, mode. `act` and network always ask the operator                                                           |
| `list_automations`, `update_automation`, `delete_automation` | New, with the gates of today's worker verbs                                                                                                           |
| `start_worker`                                               | New (D-14). Starts a real worker: `goal`, `finish`, optional `wakes`, `limits`, `brief`, `folder`                                                     |
| `create_worker`                                              | Unchanged meaning: it makes an automation, as today, and its answer gains a `deprecated` line that names `create_automation`. It never makes a worker |
| `notify`                                                     | Gains an optional `key` (D-10): the same key in the same folder is silent for 7 days; the answer says `deduped: true` when it was                     |
| `list_workers`                                               | Each row gains `kind: 'worker' \| 'automation'`, so old callers still find theirs                                                                     |
| `update_worker`, `delete_worker`                             | Work on both kinds by id                                                                                                                              |
| `finish_worker`                                              | New. Only for a worker that ends with "I confirm", only from its own session: it asks you, it does not end it                                         |
| `message_session`                                            | A worker may also reach a session you opened, only in its own folder (D-23)                                                                           |

Limits for sessions: 5 live workers for each session that starts them, 20 in all; more is `WORKER_LIMIT`. A worker cannot start a worker.

Docs in the same change: `docs/harnu-features.md` (with its version marker), `docs/user/automations.md` (replaces `scheduler.md`, with a redirect line), `docs/user/agent-control.md`, `CHANGELOG.md`, and the bundled skills that tell a session to make a watchdog.

### 8.6 Renderer

| File                                                                                                                   | Fate                              |
| ---------------------------------------------------------------------------------------------------------------------- | --------------------------------- |
| `AutomationsView.vue`                                                                                                  | New, replaces `SchedulerView.vue` |
| `AutomationsNeedsYou.vue`, `BotCard.vue`, `WorkerCard.vue`, `AutomationGroup.vue`, `AutomationRow.vue`, `IdeaCard.vue` | New, one per section              |
| `AutomationDetail.vue`, `WorkerDetail.vue`, `BotDetail.vue`, `AutomationsProject.vue`                                  | New                               |
| `AutomationDialog.vue`, `WorkerDialog.vue`, `BotDialog.vue`, `TriggerPicker.vue`, `OldWatchdogsDialog.vue`             | New, on `ui/Dialog`               |
| `ui/FinishPath.vue`, `ui/DayBars.vue`                                                                                  | New, shared                       |
| `stores/automations.ts`                                                                                                | Replaces `stores/scheduler.ts`    |
| `SchedulerPromptField.vue`                                                                                             | Kept, used in the dialog          |
| `StatusFooter.vue`, `SessionMenu.vue`                                                                                  | Pill, "Hand off to a worker…"     |

The detail screens are part of the takeover's own state (`{ view: 'worker', id }`), not new takeovers.

### 8.7 Cost of the screen

- Opening it reads only memory: under 50 ms with 50 automations and 20 workers.
- Run history is read when a detail opens, last 14 days first.
- The 14-day bars come from a small daily count kept in memory, not from the run files. The count is
  persisted in `automation-days.json` (§8.2), so it survives a restart and outlives the 200 runs a
  run file keeps; `automations:list` returns `days`, `lastUsefulAt` and `usefulThisWeek` from it, and
  `automations:changed` fires once at local midnight so the bars move to the new day.

## 9. Acceptance criteria

Each is checked by a session that did not build it.

**Fixes to what exists (phase 1)**

- [ ] AC-1 With the network off, an automation fails 5 times in a row and stays on. With the network back, it runs within its next back-off and its streak is 0.
- [ ] AC-2 With `gh` signed out, the first failure pauses it and one Needs-you row shows the command. After signing in, it resumes within 5 minutes with no click.
- [ ] AC-3 Three real failures in one project pause that project only.
- [ ] AC-4 A run that reports the same notice key as the last one sends no notice.

**Missions (phase 2)**

- [ ] AC-5 A step quiet for 61 minutes raises exactly one notice, with no `claude` process started.
- [ ] AC-6 Closing the mission stops its checks at the next pass.
- [ ] AC-7 After the update, the old watchdogs still exist and still run. Only the dialog's button removes them, and only the ticked ones.

**Automations (phase 3)**

- [ ] AC-8 Every stored worker appears as an automation with equal id, name, prompt, cadence, mode, history and on/off state, and `schedulers.json` is byte-identical.
- [ ] AC-9 An automation for weekdays at 08:30 with the computer asleep until 10:00 runs once at 10:00. With it asleep until the next day's 08:31, it runs once, not twice.
- [ ] AC-10 An automation whose condition fails starts no process, and the day's line counts it.
- [ ] AC-11 The form cannot save "Make changes" with a trigger that others can cause and no people. The MCP verb refuses the same thing with `TRIGGER_NEEDS_PEOPLE`.

**Screen (phase 4)**

- [ ] AC-12 Every measurement of Appendix A holds in the running app at the three widths, within 1 px.
- [ ] AC-13 Every drawn string of 7.15 is in both locale files.
- [ ] AC-14 In a 5-second look at `overview`, three people who did not see it before name what needs them. With `quiet`, they say "nothing".
- [ ] AC-15 The whole screen works with the keyboard only, as in 7.17.
- [ ] AC-16 No element moves when the pointer enters a card, row or button.

**Events (phase 5)**

- [ ] AC-17 A review request starts PR review within 2 minutes, and the run says why it ran.
- [ ] AC-18 Three events within 30 seconds start one run.
- [ ] AC-19 Ten automations on one repo make the same number of GitHub reads as one.
- [ ] AC-20 A run never triggers an automation that listens to sessions.
- [ ] AC-21 A PR title that contains instructions never appears in a prompt or wake message (test with a fixed hostile title).
- [ ] AC-22 An event that arrives while 2 runs are going still runs after them.

**Workers (phase 6)**

- [ ] AC-23 "Hand off to a worker…" on a session whose branch has a PR opens the form with goal, PR and brief filled in.
- [ ] AC-24 An asleep worker has no process and spends no tokens for 24 hours.
- [ ] AC-25 A red check wakes it with exactly one line, within 2 minutes at the default 60 s poll with a slot and its folder free.
- [ ] AC-26 Its own push does not wake it.
- [ ] AC-27 The merge ends it with no model running, also when it happened while Harnu was closed.
- [ ] AC-28 The 10th wake with the PR still open gives Needs you and no 11th wake. "Give it 5 more wakes" allows it.
- [ ] AC-29 Past 60% of context, the next wake is a new session, and it can state the goal, what was done and what is open.
- [ ] AC-30 "End it" changes nothing on GitHub or in git.

**Ideas and bots (phases 7 and 8)**

- [ ] AC-31 Each detector fires on a recorded case and is silent on its near miss. Nothing is created without the form being saved.
- [ ] AC-32 "Not now" hides an idea for 30 days, also after a restart.
- [ ] AC-33 A bot cannot change `bot.md` or its own routines, from a routine or from Talk, with a file tool, a shell command or a Harnu verb. A proposal accepted changes exactly what it showed.
- [ ] AC-34 What you tell a bot in Talk is known to its next routine.
- [ ] AC-35 A routine set to make changes can edit code and run commands in its project, with the gate of AC-33 still holding.
- [ ] AC-36 A proposal that targets a routine's mode, network access, folders or connectors, or that adds or deletes a routine, is refused and never offers Accept.
- [ ] AC-37 A bot with no connector ticked has none. With one ticked, its routines and Talk get only that one, read only. Not built before the drawing and the security review are done.
- [ ] AC-38 A bot with a connector ticked cannot run a command from a routine or from Talk, and the form does not save it with a routine set to make changes.

## 10. Edge cases

| Case                                                      | Behaviour                                                                                                                               |
| --------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| A project folder is deleted or moved                      | The automation is paused there, in Needs you: "{project} was not found" · Remove it here · Choose folder                                |
| A worktree is cleaned up while its worker sleeps          | Cleanup treats a live worker as in use. If the folder is gone anyway: Stopped, with "Its folder is gone"                                |
| The worker's branch is force-pushed by someone else       | No wake by itself: the PR read does not say who pushed. A red check or conflict it causes wakes the worker, which fetches at every wake |
| The PR is closed without merging                          | Finished, "Closed, not merged", neutral icon                                                                                            |
| The PR is reopened later                                  | Nothing. A finished worker stays finished; the PR can be handed off again                                                               |
| Two workers for the same PR                               | The second is refused, and the form links to the first                                                                                  |
| You type in the worker's session                          | It is your session too. The worker stays Working; your turn is not counted as a wake                                                    |
| You archive or delete its session                         | Refused while the worker is not finished, with the way to End it                                                                        |
| Harnu quits while a worker works, or waits on your answer | On boot: one wake, "Harnu was closed while you were working"                                                                            |
| The usage limit is reached                                | Workers and automations wait until the reset time. One Needs-you row only if it is more than 5 hours away                               |
| GitHub budget exhausted                                   | Reads stop, the bottom caption says until when, nothing is marked as failed                                                             |
| Laptop sleeps and wakes                                   | The clock trigger uses wall time; missed times follow "if missed"                                                                       |
| The computer's clock jumps back                           | A time that already ran today does not run again                                                                                        |
| A repo without GitHub                                     | PR triggers are disabled in the form with the reason                                                                                    |
| Two GitHub accounts                                       | Reads use the account `gh` picks for that repo; "you" is that login                                                                     |
| The trigger's file does not exist yet                     | It is watched through its parent folder; creation counts as a change                                                                    |
| 50 events at once (a bot updates 50 PRs)                  | One run per PR key, 2 at once; over 20 pending in one automation: Needs you, "50 PRs at once. Run all, or only the newest 5?"           |
| A prompt names a skill that is gone                       | The run starts and the row says "Skill not found: /name"                                                                                |
| An automation is deleted during a run                     | The dialog says one is running. Deleting stops it                                                                                       |
| The operator turns the Control server off                 | Workers keep waking; sessions cannot create new ones                                                                                    |
| Very long names                                           | One line with an ellipsis, and the full name in the tooltip                                                                             |
| A theme with a light background                           | Same tokens. Avatar and header tints are mixed from the theme's own colours                                                             |

## 11. Delivery

One card per phase, stacked. Each ships something useful alone.

| #   | Phase                                                                  | What you notice                                                      | Size | Needs |
| --- | ---------------------------------------------------------------------- | -------------------------------------------------------------------- | ---- | ----- |
| 1   | Failures and repeated notices                                          | Workers stop dying from a bad network, and stop repeating themselves | S    | —     |
| 2   | Missions watched by Harnu                                              | Watchdogs can go: 816 fewer runs a day in the measured install       | M    | —     |
| 3   | Automations: data, days and times, conditions, N projects, missed runs | Same screen, better rules                                            | M    | 1     |
| 4   | The new screen and the name                                            | Cards, Needs you, details, dialogs                                   | L    | 3     |
| 5   | Events, and one GitHub reader for the app (D-11)                       | Things start when something happens                                  | L    | 3     |
| 6   | Workers                                                                | Hand off a PR and forget it                                          | L    | 4, 5  |
| 7   | Ideas                                                                  | Harnu suggests                                                       | S    | 5, 6  |
| 8   | Bots, with connectors as the gated last step (D-18)                    | Ada                                                                  | L    | 4     |

Phases 1 and 2 can start before the screen is approved: they change no layout. Phase 4 shows the Workers and Bots sections only when phases 6 and 8 have shipped.

## 12. How we know it worked

Measured on the same install, 14 days after phase 6, from the run files only (Harnu sends nothing out).

| Measure                                                         | Now                           | Target                        |
| --------------------------------------------------------------- | ----------------------------- | ----------------------------- |
| Runs a day                                                      | 1,256                         | under 120                     |
| Runs that found nothing                                         | 96% (own), 53% (session-made) | under 30%                     |
| Notices that repeat                                             | almost all of 1,496           | 0                             |
| Automations turned off by network failures                      | happens                       | 0                             |
| Things still running after their reason is gone                 | 10                            | 0                             |
| Time from review request to review started                      | up to 30 min                  | under 2 min                   |
| PRs taken to merge by a worker with 2 operator actions or fewer | —                             | over half of those handed off |

It failed, even if it works, if: you need to open the screen every day to check it; workers ask more than they solve; or you cannot say which of the three things to create.

## 13. Out of scope

- Running while Harnu is closed, or in the cloud.
- Webhooks, a relay server, or any public address.
- Slack, email, trackers, and calendar as triggers. The trigger type allows them later.
- Talking to a bot from a phone or chat app.
- A visual editor with boxes and arrows, or rules that branch. An automation has one "do".
- Workers that start workers, and teams of bots.
- Sharing automations between people. (A file in the repo is the likely shape; not now.)
- Merging a PR by itself. A worker takes it to "ready to merge"; a person merges, unless the project's own rules let a session do it.

## 14. Decisions

D-1 to D-14 were resolved with the operator on 2026-12-04, D-15 to D-19 on 2026-12-22 (phase 8, card T96) and D-20 to D-25 on 2026-12-22 (phase 6, card T27). Where the answer differs from the PRD's first draft, the "Changes" column names the sections that were rewritten to match.

| Id   | Question                                                    | Decided                                                                                                                                                                                                                                                           | Sections changed                                                                                                                             | Phase   |
| ---- | ----------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- | ------- |
| D-1  | The name of the feature                                     | **Automations**                                                                                                                                                                                                                                                   | —                                                                                                                                            | 4       |
| D-2  | Do worker sessions also show in the sidebar?                | **Yes, but folded away by default**, like teammates and archived sessions: a "Show {n} workers" row under the folder reveals them, with a worker badge on each row. A worker that needs you is not unfolded by it; it reaches you through Needs you and Your move | 5.2, 7.7; the edge case "You type in the worker's session" applies once the row is shown                                                     | 6       |
| D-3  | Limits of a worker                                          | **7 days or 10 wakes**                                                                                                                                                                                                                                            | —                                                                                                                                            | 6       |
| D-4  | Workers awake at once                                       | **2**, a pool separate from the 2 automation runs                                                                                                                                                                                                                 | —                                                                                                                                            | 6       |
| D-5  | Do "Finished" workers send a notice?                        | **Yes, one**, unless you merged the PR yourself                                                                                                                                                                                                                   | —                                                                                                                                            | 6       |
| D-6  | Merge equal workers of several projects into one automation | **Offer it later**, in the update dialog, after phase 4                                                                                                                                                                                                           | —                                                                                                                                            | after 4 |
| D-7  | Default view                                                | **By project** (the PRD recommended By subject)                                                                                                                                                                                                                   | 7.8; the mockup's `overview:default` state and Appendix A M-064..M-078 were drawn By subject and must be redrawn                             | 4       |
| D-8  | Where a bot lives                                           | **Both**: general bots in `~/Harnu/bots/<slug>/`, repo bots in `<folder>/.harnu/bots/<slug>/`                                                                                                                                                                     | 5.3, 8.1 (`Bot.folder` may be outside any project). `.harnu/` is usually gitignored, so a repo bot is versioned only if the operator chooses | 8       |
| D-9  | Connectors for bots                                         | **Ticked one by one, read only**, default none; needs its own security review                                                                                                                                                                                     | —                                                                                                                                            | 8       |
| D-10 | Where the "same news once" key comes from (AC-4)            | **An optional `key` on the `notify` verb.** The same key in the same folder is silent for 7 days; no key = today's behaviour. Scoped by folder, not automation: a run's MCP calls cannot be traced to its automation                                              | 5.1 Notices; agent-facing (`docs/harnu-features.md`)                                                                                         | 1       |
| D-11 | How far the shared GitHub reader goes                       | **Migrate everything in phase 5**: automations, workers, missions, PR stack and review read through it                                                                                                                                                            | 6, 11 (phase 5 grows from M to L)                                                                                                            | 5       |
| D-12 | What "your team" means in the `act` + strangers rule        | **Collaborators with push**: one `collaborators?permission=push` call per repo, cached for a day, listed by name and editable                                                                                                                                     | 5.10 rule 2                                                                                                                                  | 3, 5    |
| D-13 | Waking a worker with no window (macOS, app in the dock)     | **Queue until a window opens**; the card says "Waiting for Harnu's window"                                                                                                                                                                                        | 8.3, 15 (as drafted)                                                                                                                         | 6       |
| D-14 | How a session starts a real worker                          | **A new `start_worker` verb.** `create_worker` keeps meaning "automation" and answers with a deprecated line naming `create_automation`                                                                                                                           | 8.5 (drop the overload by shape)                                                                                                             | 6       |
| D-15 | What a bot's routine may do                                 | **Any kind of work, code included**, with a hard gate so it cannot edit `bot.md`                                                                                                                                                                                  | 5.3, 5.10 rule 8, AC-33, AC-35                                                                                                               | 8       |
| D-16 | Does the gate also hold in Talk?                            | **Yes, the same gate.** A change asked for in Talk becomes a suggested change                                                                                                                                                                                     | 5.3, AC-33                                                                                                                                   | 8       |
| D-17 | What a suggested change can target                          | **`bot.md` text, and an existing routine's times, prompt and on/off switch**                                                                                                                                                                                      | 5.3, AC-36                                                                                                                                   | 8       |
| D-18 | When connectors for bots ship                               | **In phase 8, as its last step**, after the drawing and the security review                                                                                                                                                                                       | 5.3, 5.10 rule 9, 11 (phase 8 grows from M to L), AC-37                                                                                      | 8       |
| D-19 | A bot with a connector that can also run commands           | **Blocked, not only warned about**, until the security review is done                                                                                                                                                                                             | 5.3, 5.10 rule 9, AC-38                                                                                                                      | 8       |
| D-20 | Whose reviews and comments wake a worker                    | **Collaborators with push access, nobody else**: no extra list, no review bots (2026-12-22)                                                                                                                                                                       | 5.2                                                                                                                                          | 6       |
| D-21 | How a worker's comments are told from yours                 | **They are not.** Everything under your login counts as yours, and none of it wakes the worker (2026-12-22)                                                                                                                                                       | 5.2                                                                                                                                          | 6       |
| D-22 | Which ways to start a worker ship first                     | **New → Worker, "Hand off to a worker…" and `start_worker`.** Mission steps and an automation's Do come later (2026-12-22)                                                                                                                                        | 5.2                                                                                                                                          | 6       |
| D-23 | Where a handed-off worker runs                              | **In the same folder, taking turns.** It settles uncommitted changes with the other session by message, not by asking you (2026-12-22)                                                                                                                            | 5.2, 5.10                                                                                                                                    | 6       |
| D-24 | How long a worker's events join                             | **30 seconds**, so a red check still wakes it within 2 minutes (2026-12-22)                                                                                                                                                                                       | 5.2, 8.3                                                                                                                                     | 6       |
| D-25 | Who writes the brief and the summary                        | **A small-model call**, with plain facts as the fallback (2026-12-22)                                                                                                                                                                                             | 5.2                                                                                                                                          | 6       |

## 15. Risks

| Risk                                                     | Answer                                                                                                                                                         |
| -------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| "Worker" changes meaning for people who know the old one | Old ones are called automations from day one, the docs have a note, and `create_worker` keeps its old meaning while a worker gets its own verb, `start_worker` |
| Waking a session without a window fails silently         | Wakes stay in a queue on disk until a window confirms; the card says "Waiting for Harnu's window"                                                              |
| GitHub reads grow                                        | One shared reader, conditional requests, the budget gate, AC-19                                                                                                |
| A worker loops (wakes, fails, wakes)                     | The wake limit, "its own push never wakes it", and 3 real failures in a row stop it                                                                            |
| The screen shows three ideas at once to a new user       | `empty` teaches them in one sentence each, and sections appear only when they have content                                                                     |
| Too big to land                                          | Eight phases, and 1, 2 and 3 are useful even if the rest never ships                                                                                           |

## 16. References

- Mockup: `docs/design/automations/` (`index.html`, `screens/*.html`, `mockup.css`, `tokens.css`). The build and measurement scripts it was made with (`_build/build.mjs`, `_build/verify.mjs`) were not kept; `scripts/design/verify-automations.mjs` replaces the checker (phase 4, slice S-0), and `docs/design/automations/app-map.json` carries Appendix A to the app.
- Code read: `src/main/scheduler-core.ts`, `scheduler-shell.ts`, `scheduler-store.ts`, `detect/task-state-hub.ts`, `missions/observer.ts`, `missions/doors.ts`, `browser/page-delivery.ts`, `hibernation.ts`, `github-budget*.ts`, `roadmap-watcher.ts`, `your-move/`.
- `design.md` §2 (folder colour), §6 (System Monitor cards, Scheduler, Dialog, Footer), §7, §8.
- GitHub: [conditional requests](https://docs.github.com/en/rest/using-the-rest-api/best-practices-for-using-the-rest-api#use-conditional-requests-if-appropriate), [notifications](https://docs.github.com/en/rest/activity/notifications).

---

## Appendix A. Measurements

Read by `scripts/design/verify-automations.mjs`, which opens each screen in Electron's Chromium and compares within 1 px; tokens resolve through `themes.css` (catppuccin-mocha). With `--app` it measures the built app instead, through `docs/design/automations/app-map.json` (each selector's app selector, and the fixture and navigation that reach each state), and only the rows of phase 4: it skips the others and says how many. `at` is `screen:state@width`. **Phase** is the phase that builds the part a row measures: 4 the screen, 6 workers and the New menu, 7 ideas, 8 bots. A phase 4 row names a state the phase 4 app can reach: the `p4` states (`overview:p4`, `p4-empty`, `p4-quiet`, `p4-search`, `p4-new-automation`, `automation:p4-edit-trigger`, `p4-edit-more`, `p4-edit-interval`, `p4-edit-times`), `overview:by-subject`, the other `automation:*` states, `footer-pill:*` and `overview:after-update*`, all drawn as phase 4 ships them. Rows of later phases stay on the full drawings. `x`, `y`, `right` are distances from the frame's edges. A value that starts with `--` is a token. The first visible match of the selector is measured. Widths that depend on the length of a text are not listed.

| Id    | Phase | at                                  | Selector                                           | Property               | Expected               |
| ----- | ----- | ----------------------------------- | -------------------------------------------------- | ---------------------- | ---------------------- |
| M-001 | 4     | `overview:p4@1232`                  | `.top`                                             | height                 | `40px`                 |
| M-002 | 4     | `overview:p4@1232`                  | `.top`                                             | background-color       | `--color-surface`      |
| M-003 | 4     | `overview:p4@1232`                  | `.top`                                             | padding-left           | `12px`                 |
| M-004 | 4     | `overview:p4@1232`                  | `.top`                                             | column-gap             | `8px`                  |
| M-005 | 4     | `overview:p4@1232`                  | `.top .tt`                                         | font-size              | `13px`                 |
| M-006 | 4     | `overview:p4@1232`                  | `.top .sum`                                        | color                  | `--color-text-3`       |
| M-007 | 4     | `overview:p4@1232`                  | `.find`                                            | width                  | `220px`                |
| M-008 | 4     | `overview:p4@1232`                  | `.find`                                            | height                 | `26px`                 |
| M-009 | 4     | `overview:p4@1232`                  | `[data-dsqa-part=new-button]`                      | height                 | `24px`                 |
| M-010 | 4     | `overview:p4@1232`                  | `[data-dsqa-part=new-button]`                      | background-color       | `--color-accent`       |
| M-011 | 4     | `overview:p4@1232`                  | `.top > .ib`                                       | width                  | `22px`                 |
| M-012 | 4     | `overview:p4@1232`                  | `.body`                                            | padding-top            | `18px`                 |
| M-013 | 4     | `overview:p4@1232`                  | `.body`                                            | padding-left           | `18px`                 |
| M-014 | 4     | `overview:p4@1232`                  | `.body`                                            | padding-bottom         | `12px`                 |
| M-015 | 4     | `overview:p4@1232`                  | `.body`                                            | row-gap                | `28px`                 |
| M-016 | 4     | `overview:p4@1232`                  | `.sec`                                             | row-gap                | `10px`                 |
| M-017 | 4     | `overview:p4@1232`                  | `.sh`                                              | height                 | `24px`                 |
| M-018 | 4     | `overview:p4@1232`                  | `.sh h2`                                           | font-size              | `13px`                 |
| M-019 | 4     | `overview:p4@1232`                  | `.sh h2`                                           | font-weight            | `600`                  |
| M-020 | 4     | `overview:p4@1232`                  | `.sh .cnt`                                         | color                  | `--color-text-3`       |
| M-021 | 4     | `overview:p4@1232`                  | `[data-dsqa-part=needs-row]`                       | count                  | `2`                    |
| M-022 | 4     | `overview:p4@1232`                  | `.nyr`                                             | height                 | `52px`                 |
| M-023 | 4     | `overview:p4@1232`                  | `.nyr`                                             | column-gap             | `12px`                 |
| M-024 | 4     | `overview:p4@1232`                  | `.nyr`                                             | padding-left           | `14px`                 |
| M-025 | 4     | `overview:p4@1232`                  | `.nyr .dot`                                        | width                  | `6px`                  |
| M-026 | 4     | `overview:p4@1232`                  | `.nyr .dot`                                        | background-color       | `--color-red`          |
| M-027 | 4     | `overview:p4@1232`                  | `.nyr .av`                                         | width                  | `24px`                 |
| M-028 | 4     | `overview:p4@1232`                  | `.nyr .q`                                          | font-size              | `12.5px`               |
| M-029 | 4     | `overview:p4@1232`                  | `.nyr .q`                                          | font-weight            | `500`                  |
| M-030 | 4     | `overview:p4@1232`                  | `.nyr .act`                                        | column-gap             | `6px`                  |
| M-031 | 4     | `overview:p4@1232`                  | `.nyr .act .btn`                                   | height                 | `24px`                 |
| M-032 | 4     | `overview:p4@1232`                  | `.card`                                            | background-color       | `--color-sidebar`      |
| M-033 | 4     | `overview:p4@1232`                  | `.card`                                            | border-top-left-radius | `10px`                 |
| M-034 | 4     | `overview:p4@1232`                  | `.card`                                            | border-top-color       | `--color-border`       |
| M-035 | 8     | `overview:default@1232`             | `[data-dsqa-part=bot-card]`                        | height                 | `82px`                 |
| M-036 | 8     | `overview:default@1232`             | `[data-dsqa-part=bot-card]`                        | column-gap             | `16px`                 |
| M-037 | 8     | `overview:default@1232`             | `[data-dsqa-part=bot-card] .av`                    | width                  | `44px`                 |
| M-038 | 8     | `overview:default@1232`             | `[data-dsqa-part=bot-card] .av`                    | border-top-left-radius | `999px`                |
| M-039 | 8     | `overview:default@1232`             | `.day`                                             | width                  | `360px`                |
| M-040 | 8     | `overview:default@1232`             | `.day .nd`                                         | width                  | `10px`                 |
| M-041 | 8     | `overview:default@1232`             | `.day .tm`                                         | font-size              | `10.5px`               |
| M-042 | 8     | `overview:default@1232`             | `[data-dsqa-part=bot-card] .btn`                   | height                 | `28px`                 |
| M-043 | 6     | `overview:default@1232`             | `[data-dsqa-part=worker-card]`                     | count                  | `3`                    |
| M-044 | 6     | `overview:default@1232`             | `[data-dsqa-part=worker-card]`                     | height                 | `192px`                |
| M-045 | 6     | `overview:default@1232`             | `[data-dsqa-part=worker-card]`                     | padding-top            | `14px`                 |
| M-046 | 6     | `overview:default@1232`             | `[data-dsqa-part=worker-card]`                     | padding-bottom         | `10px`                 |
| M-047 | 6     | `overview:default@1232`             | `[data-dsqa-part=worker-card].warn`                | border-top-color       | `--color-warning-line` |
| M-048 | 6     | `overview:default@1232`             | `.wk .av`                                          | width                  | `30px`                 |
| M-049 | 6     | `overview:default@1232`             | `.wk .pill`                                        | height                 | `20px`                 |
| M-050 | 6     | `overview:default@1232`             | `.wk .pill.run`                                    | color                  | `--color-green`        |
| M-051 | 6     | `overview:default@1232`             | `.wk .pill.you`                                    | color                  | `--color-warning`      |
| M-052 | 6     | `overview:default@1232`             | `.path .nd`                                        | width                  | `10px`                 |
| M-053 | 6     | `overview:default@1232`             | `.path .nd`                                        | border-top-width       | `2px`                  |
| M-054 | 6     | `overview:default@1232`             | `.path li`                                         | font-size              | `11px`                 |
| M-055 | 6     | `overview:default@1232`             | `.path li`                                         | row-gap                | `6px`                  |
| M-056 | 6     | `overview:default@1232`             | `.path .ask .nd`                                   | border-top-color       | `--color-warning`      |
| M-057 | 6     | `overview:default@1232`             | `.now-l`                                           | height                 | `36px`                 |
| M-058 | 6     | `overview:default@1232`             | `.ft`                                              | height                 | `28px`                 |
| M-059 | 6     | `overview:default@1232`             | `.ft`                                              | border-top-width       | `1px`                  |
| M-060 | 6     | `overview:default@1232`             | `.grid.w`                                          | column-gap             | `12px`                 |
| M-061 | 6     | `overview:default@1232`             | `.fold`                                            | height                 | `32px`                 |
| M-062 | 4     | `overview:p4@1232`                  | `.seg`                                             | height                 | `24px`                 |
| M-063 | 4     | `overview:p4@1232`                  | `.seg button`                                      | font-size              | `11px`                 |
| M-064 | 4     | `overview:by-subject@1232`          | `.gh`                                              | height                 | `44px`                 |
| M-065 | 4     | `overview:by-subject@1232`          | `.gh`                                              | padding-left           | `14px`                 |
| M-066 | 4     | `overview:by-subject@1232`          | `[data-dsqa-part=automation-row]`                  | count                  | `11`                   |
| M-067 | 4     | `overview:by-subject@1232`          | `[data-dsqa-part=automation-row]`                  | height                 | `48px`                 |
| M-068 | 4     | `overview:by-subject@1232`          | `[data-dsqa-part=automation-row]`                  | column-gap             | `10px`                 |
| M-069 | 4     | `overview:by-subject@1232`          | `.ar .av`                                          | width                  | `24px`                 |
| M-070 | 8     | `overview:by-subject@1232`          | `.ar .av.xs`                                       | width                  | `18px`                 |
| M-071 | 4     | `overview:by-subject@1232`          | `.ar .n`                                           | font-size              | `12.5px`               |
| M-072 | 4     | `overview:by-subject@1232`          | `.bars`                                            | width                  | `68px`                 |
| M-073 | 4     | `overview:by-subject@1232`          | `.bars`                                            | height                 | `16px`                 |
| M-074 | 4     | `overview:by-subject@1232`          | `.bars i`                                          | width                  | `3px`                  |
| M-075 | 4     | `overview:by-subject@1232`          | `.bars i`                                          | count                  | `154`                  |
| M-076 | 4     | `overview:by-subject@1232`          | `.ar .st`                                          | width                  | `58px`                 |
| M-077 | 4     | `overview:by-subject@1232`          | `.ar .st.red`                                      | color                  | `--color-red`          |
| M-078 | 4     | `overview:by-subject@1232`          | `.ar.off > .bars`                                  | opacity                | `0.55`                 |
| M-079 | 7     | `overview:default@1232`             | `[data-dsqa-part=idea]`                            | count                  | `3`                    |
| M-080 | 7     | `overview:default@1232`             | `[data-dsqa-part=idea]`                            | border-top-style       | `dashed`               |
| M-081 | 7     | `overview:default@1232`             | `[data-dsqa-part=idea]`                            | row-gap                | `8px`                  |
| M-082 | 7     | `overview:default@1232`             | `[data-dsqa-part=idea] .btn`                       | height                 | `24px`                 |
| M-083 | 4     | `overview:p4@1232`                  | `.capfoot`                                         | height                 | `30px`                 |
| M-084 | 4     | `overview:p4@1232`                  | `.capfoot`                                         | color                  | `--color-text-3`       |
| M-085 | 8     | `overview:default@880`              | `[data-dsqa-part=bot-card]`                        | height                 | `142px`                |
| M-086 | 8     | `overview:default@880`              | `.day`                                             | width                  | `810px`                |
| M-087 | 6     | `overview:default@880`              | `[data-dsqa-part=worker-card]`                     | width                  | `416px`                |
| M-088 | 6     | `overview:default@880`              | `[data-dsqa-part=worker-card]`                     | height                 | `192px`                |
| M-089 | 4     | `overview:p4@880`                   | `.nyr`                                             | height                 | `52px`                 |
| M-090 | 4     | `overview:p4@880`                   | `.sh .def`                                         | count                  | `1`                    |
| M-091 | 4     | `overview:p4@640`                   | `.sh .def`                                         | count                  | `0`                    |
| M-092 | 4     | `overview:p4@640`                   | `.top .sum`                                        | count                  | `0`                    |
| M-093 | 4     | `overview:p4@640`                   | `.nyr`                                             | height                 | `86px`                 |
| M-094 | 4     | `overview:p4@640`                   | `.nyr .act`                                        | x                      | `87px`                 |
| M-095 | 4     | `overview:p4@640`                   | `.nyr .q`                                          | x                      | `87px`                 |
| M-096 | 6     | `overview:default@640`              | `[data-dsqa-part=worker-card]`                     | width                  | `604px`                |
| M-097 | 6     | `overview:default@640`              | `[data-dsqa-part=worker-card]`                     | height                 | `192px`                |
| M-098 | 4     | `overview:p4@1232`                  | `[data-dsqa-part=project-header]`                  | count                  | `9`                    |
| M-099 | 4     | `overview:p4@1232`                  | `[data-dsqa-part=project-header]`                  | height                 | `44px`                 |
| M-100 | 6     | `overview:default@1232`             | `.gh .chip`                                        | height                 | `20px`                 |
| M-101 | 6     | `overview:finished@1232`            | `.fold + .card .ar`                                | height                 | `40px`                 |
| M-102 | 6     | `overview:finished@1232`            | `.fold + .card .ar`                                | count                  | `5`                    |
| M-103 | 4     | `overview:p4-quiet@1232`            | `[data-dsqa-part=needs-row]`                       | count                  | `0`                    |
| M-104 | 7     | `overview:quiet@1232`               | `[data-dsqa-part=idea]`                            | count                  | `0`                    |
| M-105 | 6     | `overview:quiet@1232`               | `[data-dsqa-part=workers-empty]`                   | height                 | `56px`                 |
| M-106 | 6     | `overview:quiet@1232`               | `[data-dsqa-part=workers-empty]`                   | border-top-style       | `dashed`               |
| M-107 | 4     | `overview:p4-empty@1232`            | `.first`                                           | width                  | `860px`                |
| M-108 | 4     | `overview:p4-empty@1232`            | `.first .card`                                     | count                  | `1`                    |
| M-109 | 4     | `overview:p4-empty@1232`            | `.first .card`                                     | padding-top            | `16px`                 |
| M-110 | 4     | `overview:p4-empty@1232`            | `.find`                                            | count                  | `0`                    |
| M-111 | 4     | `overview:p4-empty@1232`            | `.capfoot`                                         | count                  | `0`                    |
| M-112 | 4     | `overview:p4-search@1232`           | `[data-dsqa-part=automation-row]`                  | count                  | `2`                    |
| M-113 | 6     | `overview:search@1232`              | `[data-dsqa-part=worker-card]`                     | count                  | `1`                    |
| M-114 | 6     | `overview:new-menu@1232`            | `[data-dsqa-part=new-menu]`                        | width                  | `300px`                |
| M-115 | 6     | `overview:new-menu@1232`            | `[data-dsqa-part=new-menu]`                        | y                      | `38px`                 |
| M-116 | 6     | `overview:new-menu@1232`            | `[data-dsqa-part=new-menu]`                        | right                  | `42px`                 |
| M-117 | 4     | `overview:p4-new-automation@1232`   | `[data-dsqa-part=new-button]`                      | right                  | `42px`                 |
| M-118 | 6     | `overview:new-menu@1232`            | `[data-dsqa-part=new-menu]`                        | border-top-left-radius | `7px`                  |
| M-119 | 6     | `overview:new-menu@1232`            | `.menu button`                                     | height                 | `48px`                 |
| M-120 | 6     | `overview:new-menu@1232`            | `.menu button`                                     | count                  | `3`                    |
| M-121 | 4     | `overview:p4-new-automation@1232`   | `.dlg`                                             | width                  | `720px`                |
| M-122 | 4     | `overview:p4-new-automation@1232`   | `.dlg`                                             | background-color       | `--color-surface`      |
| M-123 | 4     | `overview:p4-new-automation@1232`   | `.dlg > header`                                    | font-size              | `13.5px`               |
| M-124 | 4     | `overview:p4-new-automation@1232`   | `.dlg > header .ib`                                | width                  | `24px`                 |
| M-125 | 4     | `overview:p4-new-automation@1232`   | `.dlg .fl`                                         | row-gap                | `12px`                 |
| M-126 | 4     | `overview:p4-new-automation@1232`   | `.dbi`                                             | row-gap                | `16px`                 |
| M-127 | 4     | `overview:p4-new-automation@1232`   | `.dlg .in`                                         | height                 | `32px`                 |
| M-128 | 4     | `overview:p4-new-automation@1232`   | `.dlg .in`                                         | background-color       | `--color-bg`           |
| M-129 | 4     | `overview:p4-new-automation@1232`   | `.dlg textarea`                                    | height                 | `84px`                 |
| M-130 | 4     | `overview:p4-new-automation@1232`   | `.trig`                                            | height                 | `32px`                 |
| M-131 | 4     | `overview:p4-new-automation@1232`   | `.pills [role=radio]`                              | height                 | `28px`                 |
| M-132 | 4     | `overview:p4-new-automation@1232`   | `.pills .act`                                      | color                  | `--color-red`          |
| M-133 | 4     | `overview:p4-new-automation@1232`   | `.callout`                                         | font-size              | `11.5px`               |
| M-134 | 4     | `overview:p4-new-automation@1232`   | `.callout`                                         | line-height            | `17px`                 |
| M-135 | 4     | `overview:p4-new-automation@1232`   | `.dlg > footer .btn`                               | height                 | `28px`                 |
| M-136 | 6     | `overview:new-worker@1232`          | `.dlg`                                             | width                  | `720px`                |
| M-137 | 6     | `overview:new-worker@1232`          | `.ck`                                              | height                 | `34px`                 |
| M-138 | 6     | `overview:new-worker@1232`          | `.box`                                             | width                  | `14px`                 |
| M-139 | 6     | `overview:new-worker@1232`          | `.dlg textarea`                                    | height                 | `66px`                 |
| M-140 | 6     | `overview:new-worker@1232`          | `.in.n`                                            | width                  | `64px`                 |
| M-141 | 8     | `overview:new-bot@1232`             | `.dlg`                                             | width                  | `560px`                |
| M-142 | 4     | `overview:after-update-review@1232` | `.dlg`                                             | width                  | `560px`                |
| M-143 | 4     | `overview:after-update-review@1232` | `.dlg .ck`                                         | count                  | `6`                    |
| M-144 | 4     | `automation:failing@1232`           | `.strip`                                           | height                 | `44px`                 |
| M-145 | 4     | `automation:failing@1232`           | `.strip`                                           | border-top-color       | `--color-red-line`     |
| M-146 | 4     | `automation:failing@1232`           | `.strip`                                           | border-top-left-radius | `7px`                  |
| M-147 | 4     | `automation:failing@1232`           | `.dh .av`                                          | width                  | `44px`                 |
| M-148 | 4     | `automation:failing@1232`           | `.dh .av`                                          | border-top-left-radius | `10px`                 |
| M-149 | 4     | `automation:failing@1232`           | `.ttl20`                                           | font-size              | `20px`                 |
| M-150 | 4     | `automation:failing@1232`           | `.ttl20`                                           | line-height            | `28px`                 |
| M-151 | 4     | `automation:failing@1232`           | `.fig`                                             | font-size              | `22px`                 |
| M-152 | 4     | `automation:failing@1232`           | `.bars.lg`                                         | width                  | `109px`                |
| M-153 | 4     | `automation:failing@1232`           | `.bars.lg`                                         | height                 | `32px`                 |
| M-154 | 4     | `automation:failing@1232`           | `.two`                                             | column-gap             | `16px`                 |
| M-155 | 4     | `automation:failing@1232`           | `aside`                                            | width                  | `340px`                |
| M-156 | 4     | `automation:failing@1232`           | `[data-dsqa-part=runs] .tl`                        | height                 | `34px`                 |
| M-157 | 4     | `automation:failing@1232`           | `[data-dsqa-part=runs] .tl .tm`                    | width                  | `40px`                 |
| M-158 | 4     | `automation:failing@1232`           | `[data-dsqa-part=runs] .tl .wide`                  | width                  | `84px`                 |
| M-159 | 4     | `automation:failing@1232`           | `[data-dsqa-part=rule] .kv`                        | count                  | `6`                    |
| M-160 | 4     | `automation:failing@1232`           | `.sw`                                              | width                  | `34px`                 |
| M-161 | 4     | `automation:failing@1232`           | `.sw`                                              | height                 | `20px`                 |
| M-162 | 4     | `automation:failing@1232`           | `.body`                                            | row-gap                | `16px`                 |
| M-163 | 4     | `automation:default@880`            | `aside`                                            | width                  | `844px`                |
| M-164 | 4     | `automation:default@640`            | `.bars.lg`                                         | count                  | `0`                    |
| M-165 | 4     | `automation:default@640`            | `.fig`                                             | count                  | `0`                    |
| M-166 | 4     | `automation:run-open@1232`          | `.res`                                             | count                  | `1`                    |
| M-167 | 4     | `automation:run-open@1232`          | `.res`                                             | x                      | `83px`                 |
| M-168 | 4     | `automation:run-open@1232`          | `.res`                                             | background-color       | `--color-surface`      |
| M-169 | 4     | `automation:off@1232`               | `.sw`                                              | background-color       | `--color-surface-2`    |
| M-170 | 4     | `automation:p4-edit-trigger@1232`   | `[data-dsqa-part=trigger-picker]`                  | width                  | `578px`                |
| M-171 | 4     | `automation:p4-edit-trigger@1232`   | `[data-dsqa-part=trigger-picker] button`           | count                  | `2`                    |
| M-172 | 4     | `automation:p4-edit-trigger@1232`   | `[data-dsqa-part=trigger-picker] button`           | height                 | `28px`                 |
| M-173 | 4     | `automation:p4-edit-more@1232`      | `.dlg`                                             | height                 | `722px`                |
| M-174 | 4     | `automation:delete@1232`            | `.dlg`                                             | width                  | `560px`                |
| M-175 | 6     | `worker:default@1232`               | `.strip`                                           | count                  | `0`                    |
| M-176 | 6     | `worker:default@1232`               | `[data-dsqa-part=progress]`                        | height                 | `90px`                 |
| M-177 | 6     | `worker:default@1232`               | `.path.lg .nd`                                     | width                  | `14px`                 |
| M-178 | 6     | `worker:default@1232`               | `.path.lg li`                                      | font-size              | `12.5px`               |
| M-179 | 6     | `worker:default@1232`               | `[data-dsqa-part=contract] .kv`                    | count                  | `4`                    |
| M-180 | 6     | `worker:default@1232`               | `.meter`                                           | height                 | `4px`                  |
| M-181 | 6     | `worker:default@1232`               | `.pill`                                            | height                 | `20px`                 |
| M-182 | 6     | `worker:working@1232`               | `.strip`                                           | border-top-color       | `--color-green-line`   |
| M-183 | 6     | `worker:needs-you@1232`             | `.strip`                                           | border-top-color       | `--color-warning-line` |
| M-184 | 6     | `worker:needs-you@1232`             | `.path.lg .ask .nd`                                | border-top-color       | `--color-warning`      |
| M-185 | 6     | `worker:stopped@1232`               | `.strip`                                           | border-top-color       | `--color-red-line`     |
| M-186 | 6     | `worker:stopped@1232`               | `.path.lg .err .nd`                                | border-top-color       | `--color-red`          |
| M-187 | 6     | `worker:done@1232`                  | `.path.lg .ok`                                     | count                  | `4`                    |
| M-188 | 8     | `bot:default@1232`                  | `[data-dsqa-part=today] .tl`                       | height                 | `48px`                 |
| M-189 | 8     | `bot:default@1232`                  | `[data-dsqa-part=proposals] .tl`                   | height                 | `56px`                 |
| M-190 | 8     | `bot:default@1232`                  | `[data-dsqa-part=routines] .tl`                    | height                 | `44px`                 |
| M-191 | 8     | `bot:default@1232`                  | `[data-dsqa-part=proposals]`                       | border-top-color       | `--color-warning-line` |
| M-192 | 8     | `bot:first-day@1232`                | `[data-dsqa-part=proposals]`                       | count                  | `0`                    |
| M-193 | 4     | `footer-pill:needs-you@1232`        | `.fbar`                                            | height                 | `24px`                 |
| M-194 | 4     | `footer-pill:needs-you@1232`        | `.fp`                                              | height                 | `20px`                 |
| M-195 | 4     | `footer-pill:needs-you@1232`        | `.fp`                                              | font-size              | `11px`                 |
| M-196 | 4     | `footer-pill:needs-you@1232`        | `.fp`                                              | color                  | `--color-warning`      |
| M-197 | 4     | `automation:p4-edit-interval@1232`  | `[data-dsqa-part=when-editor] .seg button`         | count                  | `2`                    |
| M-198 | 4     | `automation:p4-edit-interval@1232`  | `[data-dsqa-part=minutes-field] .in`               | width                  | `64px`                 |
| M-199 | 4     | `automation:p4-edit-interval@1232`  | `[data-dsqa-part=day-buttons] button`              | count                  | `7`                    |
| M-200 | 4     | `automation:p4-edit-interval@1232`  | `[data-dsqa-part=day-buttons] button`              | height                 | `28px`                 |
| M-201 | 4     | `automation:p4-edit-interval@1232`  | `[data-dsqa-part=day-buttons] [aria-pressed=true]` | count                  | `7`                    |
| M-202 | 4     | `automation:p4-edit-interval@640`   | `[data-dsqa-part=day-buttons] button`              | count                  | `7`                    |
| M-203 | 4     | `automation:p4-edit-times@1232`     | `[data-dsqa-part=day-buttons] [aria-pressed=true]` | count                  | `5`                    |
| M-204 | 4     | `automation:p4-edit-times@1232`     | `[data-dsqa-part=day-buttons] [aria-pressed=true]` | background-color       | `--color-accent-soft`  |
| M-205 | 4     | `automation:p4-edit-times@1232`     | `[data-dsqa-part=time-field]`                      | count                  | `2`                    |
| M-206 | 4     | `automation:p4-edit-times@1232`     | `[data-dsqa-part=time-field] .in`                  | width                  | `64px`                 |
| M-207 | 4     | `automation:p4-edit-times@880`      | `[data-dsqa-part=day-buttons] button`              | count                  | `7`                    |
| M-208 | 8     | `bot:connectors@1232`               | `[data-dsqa-part=connectors-field] .ck`            | count                  | `4`                    |
| M-209 | 8     | `bot:connectors@1232`               | `[data-dsqa-part=connectors-field] .box.on`        | count                  | `1`                    |
| M-210 | 8     | `bot:connectors-tools@1232`         | `[data-dsqa-part=connector-tools] .chip`           | count                  | `5`                    |
| M-211 | 8     | `bot:connectors-code@1232`          | `[data-dsqa-part=connector-warning]`               | border-top-color       | `--color-red-line`     |
| M-212 | 8     | `bot:connectors-code@1232`          | `.dlg .btn.pri:disabled`                           | count                  | `1`                    |
| M-213 | 8     | `bot:connectors-none@1232`          | `[data-dsqa-part=connectors-field] .ck`            | count                  | `0`                    |
| M-214 | 8     | `bot:connector-expired@1232`        | `[data-dsqa-part=connector-strip]`                 | height                 | `44px`                 |
| M-215 | 8     | `overview:new-bot@1232`             | `[data-dsqa-part=connectors-field] .ck`            | count                  | `4`                    |
| M-216 | 8     | `bot:proposal-open@1232`            | `[data-dsqa-part=proposal-change] dd`              | count                  | `2`                    |
