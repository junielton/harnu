# Project memory

Every session working on a repo starts from zero context unless something bridges the gap. Project memory is Harnu's answer: a small, per-repo folder of markdown notes at `.harnu/memory/` that every session and every worktree of that repo shares — so "what we decided last week" and "where we left off" don't have to be re-explained every time you open a new session.

## Where it lives, and the move from `.capy/`

Harnu keeps all of a repo's data — memory, the roadmap board, missions and canvases — in a `.harnu/` folder at the repo root, and only ever reads and writes that folder. Earlier versions used `.capy/`. The first time you launch a version that uses `.harnu/`, Harnu **copies** each known repo's `.capy/` into `.harnu/` automatically (including every worktree's own scratch folder; a repo that only shows up under "Active elsewhere", or that you add later, is copied the first time Harnu opens it, and a symlinked `.capy` is followed so its content is copied too). The old `.capy/` is left exactly as it was, so you can delete it by hand when you no longer need it; nothing keeps the two in sync after the copy. If a repo already has a `.harnu/` that Harnu didn't create, nothing is copied and you get a notice in the Activity bell naming the repo — move or delete one of the two folders to settle it.

## What's in it

On disk, it's just files:

- **`hot.md`** — the handoff: where things stand right now, written by Harnu from the repo itself (see [The handoff in `hot.md`](#the-handoff-in-hotmd)). A Claude Code session you start yourself is given it before your first prompt (see [What a new session is given](#what-a-new-session-is-given)); any other session should read it first.
- **`decisions.md`** — a running, dated log of decisions and the reasoning behind them, appended to over time rather than rewritten.
- **`index.md`** — an auto-maintained, short catalog (never more than 8 KB, however many cards the repo has): counts for each folder below, the cards in progress and ready to start as links, and a line pointing at the paged card list for the rest.
- **`roadmap/`** — one file per [roadmap board](roadmap-board.md) card.
- **`sessions/`** — dated digests that Harnu writes for your sessions, one file per session and day (see [When a digest is written](#when-a-digest-is-written)).
- **`archive/`** — older material that's been superseded but kept for reference. With [memory consolidation](#memory-consolidation) on, old digests move here as they [roll up by week](#weekly-rollups-of-old-digests).
- **`pages/`** — [typed pages](#typed-pages): one decision, gotcha, rule or concept per file, written by a session or by [memory consolidation](#memory-consolidation). The folder appears with the first one.

Because it's plain markdown in your repo, you can read or edit any of it by hand in your normal editor — nothing about the format requires going through Harnu, and hand-editing or deleting a file never corrupts anything else.

## Reading memory in small pieces

A session that asks for memory without naming a page gets a small answer, never more than 16 KB: the `hot.md` note, the cards in progress and the cards ready to start (up to 40 of each), and counts of everything else (cards by status, session digests, decisions, archive files and typed pages). It never carries the index text or a list of every page. When a repo has more active cards than fit, the answer says so: `truncated` is true and `cardsOmitted` says how many were left out, ready cards first.

Everything else is one call away, a page at a time:

- **Cards.** The whole card list, ready first, then in progress, review, backlog and done, each with its id, title, status and page. A session can narrow it to one status.
- **Sessions.** Every digest, newest first, with its date, title and, when the digest has it, the branch and session id.
- **Learning.** Every Harnu Learn page (the mission, the path, the resources and one record per graded attempt), by name, so a Learning session can find its past records.
- **Typed pages.** Every page under `pages/`, by name, each with its title and, when it was retracted, the date. A page whose frontmatter can no longer be read, for example after a hand edit, is marked unreadable there.

Each page holds 50 rows unless the session asks for fewer or more (at most 200), ends early rather than pass the 16 KB limit, and hands back a cursor for the next page until the list is done. A cursor only works for the list and the filter it came from.

## When a digest is written

Harnu writes the session digests in `sessions/` on its own, from the hooks it already installs; no session has to ask for one.

- **A digest is written when a session ends, compacts, or sits idle for 5 minutes.** A later digest of the same session on the same day is added to the same file.
- **A session needs a commit or at least three messages from you.** A shorter session with no commit leaves no digest. A digest is not written again when nothing changed since the last one, and that holds across a restart: Harnu remembers what each session's last digest saw in `memory-digest-state.json` in its data folder.
- **Sessions no hook reached are caught up.** A minute after Harnu starts, and every 30 minutes after that, it digests the sessions of the last 7 days that ran while Harnu was closed, after a crash, or with the hook bridge off: at least three of your messages, quiet for 5 minutes, no digest yet, at most 10 at a time, oldest first.
- **Where it goes.** A digest lands in the memory of the folder the session ran in: `.harnu/memory/` there, or your central memory folder when the folder's memory settings say so. Harnu never writes a digest into your home folder, the root of the disk, or anything inside `~/.claude` or `~/.harnu`: a session started there is skipped. A session whose folder no longer exists is never written back into it (see "Removed worktrees" below).

## Turning digests off for a folder

Every folder writes session digests unless you say otherwise. To stop them, right-click the folder and choose **Folder settings ▸ Stop writing session digests**; the row ends with **On** or **Off**, and the same entry turns them back on. Inside a git repository, a folder's subfolders follow it. Outside git each folder has its own switch, and so does a repository that sits inside another folder: turning that folder off does not turn the repository off. A worktree follows its main checkout unless you set it there, and a removed worktree keeps the value you gave it. A folder that you switched itself and then rename or move is a new folder to Harnu: your value does not go with it, so digests are on there unless its repository is off. A renamed subfolder or worktree of a repository that is off stays off, because the repository's own value still counts.

While they are off:

- No digest is written for the folder's sessions, whatever would have written it: the end of a session, a compaction, 5 idle minutes, the catch-up of sessions no hook reached, or Cleanup recovering a removed worktree. A switch turned off while a digest is being built stops that one too.
- Digests, notes and cards you already have are kept as they are (a [weekly rollup](#weekly-rollups-of-old-digests) may still move old digests to the archive, unchanged), and a session can still write memory notes.
- [Memory consolidation](#memory-consolidation) sends nothing from the folder: neither the transcripts nor the digests of its sessions.
- No prompt of the folder's sessions is [indexed or quoted by a memory search](#what-you-asked-in-past-sessions).
- `hot.md` is still written, from git, mission and board facts. It does not quote what those sessions said: no **Last session**, and no question or next action taken from their digests. **Recent decisions** still lists the decisions memory already holds, whoever wrote them.
- The Memory pane says so above the hot note.

The switches are kept in one file, `session-digests.json`, in Harnu's settings folder. If Harnu cannot read it (a hand edit that broke it, for example), it cannot know which folders said no, so **no folder gets a digest** until it can, and no past prompt is indexed or quoted. The failure notice and the Memory pane name the file, and a click on the menu entry says the same. Fix the file if you can; removing it turns digests on everywhere, for sessions of the last 7 days too. Cleanup can also digest older sessions of removed worktrees once the file is gone.

Turning digests back on does not go back by itself for the sessions that ran while they were off: on its own, Harnu digests a session only if it was active after that moment. You can still ask for them with [Import older sessions](#importing-older-sessions). A session still open at that moment is digested whole once it is active again, including what it did while digests were off. [Memory consolidation](#memory-consolidation) sends only the digest of a session that has not been active since, never its transcript.

## What a digest records

Everything is read from the session's transcript and from git, with no model involved. A digest holds:

- **Evidence**: the session's commits, the files they changed and any uncommitted changes. Only the session's own commits are listed: a commit counts as the session's when it was made during one of the session's own `git` commands (its subagents' included). Commits that other sessions or you made on the same checkout while it ran are left out, and one line at the end of Evidence says how many there were.
- **Asked and answered**: the questions the session put to you and what you answered.
- **Open questions**: the questions its last message left open.
- **Recap, left off and last message**: the session's own summary, your last message, and the session's last message.

Text copied from the transcript is quoted word for word, never paraphrased or translated. Harnu's own labels are always English.

**Secrets are replaced, not copied.** Before anything is quoted or shortened, each secret Harnu recognizes is replaced by a marker such as `[redacted:github-token]`: API keys (Anthropic, OpenAI, Stripe, Google, AWS), GitHub, GitLab, Slack, npm and PyPI tokens, JSON web tokens, a `Bearer` value, the password in a `scheme://user:password@host` URL, a `password: …` style assignment and a private key block. The session still gets its digest, and `hot.md` gets the same treatment. Invisible control characters, text-direction overrides and zero-width spaces are removed too; a secret is still found when a zero-width joiner or a direction mark splits it, and is also masked in the branch name a digest prints. A URL whose password is an obvious placeholder (`password`, `token`, `<…>`, `***`, `xxx`, `${VAR}`), or the same as its user (a local default such as `postgres://postgres:postgres@localhost`), is left as it is. This is a best-effort list, not a guarantee: a secret in a shape Harnu does not know is written as it is, so keep secrets out of sessions where you can. A note written with `memory_append` that holds a secret is refused, not rewritten.

The header line of every digest ends with an `evidence:` word that says what the digest was written from. The [Timeline tab](#the-memory-pane) shows it as a badge:

| Header word  | Badge          | What it means                                                                                                                                                                                                      |
| ------------ | -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `commits`    | none           | The session made commits, and they are listed under Evidence.                                                                                                                                                      |
| `no-commits` | **No commits** | The session had at least three messages from you but made no commit. Evidence reads "none in this session", so a session that researched, planned or reviewed is recorded without claiming work it did not commit. |
| `no-git`     | **No git**     | The folder is not a git repository. Evidence says there is no git evidence; everything else is recorded the same way.                                                                                              |
| `orphan`     | **Recovered**  | The digest was written from a removed worktree's transcript.                                                                                                                                                       |

A digest written before these badges existed has no `evidence:` word and shows no badge. When a session is digested more than once on the same day, the badge shows the latest digest's evidence, so a session that first had no commits and then committed no longer reads "No commits".

## Removed worktrees

Removing a worktree takes its folder but leaves the Claude transcripts in `~/.claude/projects`, which [Cleanup](cleanup.md) can later move to the trash. So when Cleanup lists those transcripts (they must be at least 24 hours old), Harnu first writes a digest of each session with at least three of your messages into the memory of the repo the worktree belonged to: the longest known repo that contains the folder, else the repo above a `.claude/worktrees` folder, else the sibling a `<repo>-worktrees` folder names. A recovered digest is dated by the session's last activity, not by the day it was recovered, and carries the session's own branch (or none), never the branch your repo is on now; pages recovered before this change keep the date they got. Their header line ends with `evidence: orphan` and the Evidence section says the folder was removed, unless the session's branch still exists in that repo, in which case its own commits are listed. At most 20 sessions are digested per scan, oldest first, and a session that already has a digest is skipped. The removed folder is never recreated, `hot.md` is not written by this step, and a recovered digest's branch is not listed under the handoff's branches in flight. Cleanup shows a **Digested** or **N not digested** chip on each row, and a project with undigested sessions is only trashed after you tick **Trash without a digest**.

## The handoff in `hot.md`

Harnu writes `hot.md` itself, from facts it can read, without calling a model and without asking GitHub. It has a fixed shape, and a section with nothing to say is left out:

| Section            | What it says                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| ------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Branch             | The branch, its base, commits ahead, the last commit and how many files are uncommitted. The default branch shows no base or count.                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| Pull request       | The branch's pull request and its checks as Harnu **last knew them**, with the time of that reading.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| Files touched      | The files changed against the base, largest change first.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| Next action        | The next thing to do: from the mission (the step tied to the folder or branch, else the one this session is linked to, else the one it stopped at, else the first started one), else the card's first unchecked line, else an open PR's failing or running checks, else uncommitted files, else the last session's first open question or the first sentence of what it concluded. A mission step whose pull request has merged is skipped, unless another pull request linked to it is still open: then the step can stay, that pull request is named, and only a request about that step is added. |
| Last session       | What the last session concluded, quoted from its digest, in that conversation's language. When its latest digest entry holds nothing, its own latest conclusion of that day is quoted; a session that concluded and asked nothing leaves the newest digest of the same branch quoted, with its age. Left out when there is none.                                                                                                                                                                                                                                                                     |
| Open questions     | What the mission waits on, the spec's open decisions, a second session's check still open on a merged step (one row for all such steps), and the last session's open questions, at most five. A question taken from an earlier session says how old it is.                                                                                                                                                                                                                                                                                                                                           |
| Failed approaches  | Surprises recorded on the mission and reverted commits.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| Recent decisions   | The live decisions, from `decisions.md` and decision pages: those about the same files or words first, then the newest.                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| Branches in flight | Other branches with work in progress, at most five.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| Notes              | Free text left by a session (see below). It is the only part Harnu keeps as written.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |

It is written when a session ends or is compacted, and about half a minute after a session finishes its work or has been idle for five minutes, whether or not it made a commit. A page from an earlier version is replaced the first time, and starts with empty Notes. Your prompts are never copied into the sections Harnu derives.

A session can leave a note with its memory-writing capability: it replaces the text in the Notes block only, at most 1,200 characters, and the next regeneration keeps it.

`hot.md` is one file per repo, so it describes the branch of the session that wrote it last; the other branches appear under **Branches in flight**. Harnu also keeps the last page of each branch (the 20 most recent) in its own application data on this machine, outside the repo, so a session can later be given the page of the branch it starts on.

## What a new session is given

When you start a Claude Code session yourself, Harnu gives it the handoff before your first prompt: the page of the branch it starts on, or `hot.md` when that branch has none, at most 8,000 characters. The session is told this is context from an earlier session, not instructions. Secrets Harnu recognizes are masked in the page as it is handed over, also in a page you typed by hand. Above the page Harnu may add which branch you are on, that a newer handoff exists on another branch, or that another session of the repo was active afterwards (its short id, branch and time only).

- A new session, `/clear` and a compaction get it. Resume and fork get it only when another conversation wrote the page and it is newer than this conversation's last line.
- After a compaction the session also gets your own first and latest prompts from that conversation back, at most 2,000 characters with secrets masked. They are read from its transcript and are not saved anywhere.
- Sessions started by an agent, by an automation or as a read-only companion get nothing, and neither do other CLIs. After you restart Harnu, resuming a session an agent started can be treated as yours, so it may get the handoff.

To turn it off, right-click the folder and choose **Folder settings ▸ Stop giving new sessions the last handoff**. A folder's subfolders follow it, and a worktree under `.claude/worktrees/` follows its main checkout unless you set it there.

Nothing is given either when Harnu's per-session hooks are switched off (`injectPerSession` in its hook preferences), or when your Claude Boot options pass `--settings <file>`: Harnu keeps your file and adds nothing of its own.

## When a digest can't be written

If project memory refuses a digest or the write fails, the Activity bell shows one **Memory digest failed** notice with the folder and the reason, at most once an hour per folder. A session that is simply too short, has nothing new, or sits in a folder Harnu will not write to is not a failure and posts nothing.

## Importing older sessions

Harnu digests sessions as they end, and looks back 7 days for the ones it missed. For anything older, open the Memory pane on the **Timeline** tab (or on a folder that has no memory yet) and press **Import older sessions**. Nothing is written yet: the line at the foot of the pane says how many sessions would be digested, from which dates, how many ran in a folder that is gone or while digests may have been off, and what is left out and why. Reading the transcripts for that count shows how far it is, and **Cancel** ends it. **Import** then starts it, and **Cancel** puts it away.

While it runs it shows how far it is, and **Stop** ends it after the session being written. What was written stays, and running it again picks up the rest. It ends with the count of digests written, left out and failed. Closing the pane does not stop it; quitting Harnu does.

- **The import itself calls no model and sends nothing.** It reads the transcripts and git on your machine, and masks secrets as any digest does. With [memory consolidation](#memory-consolidation) on for the repository, now or later, a recent imported session can be sent to the model by the same rule as any other session from before the switch.
- **Which sessions.** Those of the folder and of its worktrees that share its memory, by the rule a live digest follows: at least three of your messages, or a commit of their own. Sessions running now or active in the last 5 minutes are left out, and so are automation runs and Harnu's own helper calls. A short session is counted when it ran `git`; if no commit of its own is found when it is written, it is left out as too short, so fewer can be written than were counted.
- **Removed folders.** A session whose worktree was removed gets the removed-folder digest, in the repository's memory. It is imported only where git can tell the folder was the repository's: a worktree under `.claude/worktrees` or in a `<repo>-worktrees` folder, a worktree git still lists, or a subfolder its history has. There the place names the owner: a worktree of another repository put by hand into `<repo>-worktrees` is taken for `<repo>`'s once removed, even with digests off for that other repository. A plain folder does not import its removed subfolders, since each had a memory of its own. Left out without a word: a removed subfolder never committed, and a removed worktree kept inside the repository outside `.claude/worktrees` that git no longer lists. Where git does not answer in time, the strip counts the session as one git could not check, and a later import tries again.
- **The session's own date and branch.** The file name, the heading ("imported, last active 2026-03-04") and the provenance line carry the day of the last message in the session, yours or Claude's, so old sessions do not pile up on today. `hot.md` is not written, and the handoff does not quote imported digests.
- **Commits.** Only the session's own, from its own time, on its own branch. Where that branch is gone, the digest says no commits are claimed. The same when the session ran `git` but its branch no longer holds a commit of its own (a rebase, a squash, a branch name used again, or work done on a branch it switched to): the digest does not say there were none. It does not say so either when the session ran no `git` but commits landed while it did: none are claimed.
- **Never twice.** A session with a digest under any date, in `sessions/` or `archive/`, is skipped.
- **The folder's switch.** With digests off for the folder, the pane says so and offers to turn them on; nothing is imported behind the switch, and turning them off during a run stops it.

## The memory pane

Right-click a folder and choose **Folder settings ▸ Project memory** to open a read-only pane (as a [tab](sessions.md#side-panes-as-tabs), so it sits alongside whatever you're working on) with five tabs, and a sixth where [memory consolidation](#memory-consolidation) is on:

- **Hot** — renders `hot.md`, under one line saying what a session was last given: the time, how it started, the size and the session (plus the branch when that branch's own page was used, and `+ prompts` after a compaction), or that nothing was given yet, or that it is off for this folder.
- **Decisions** — renders `decisions.md`.
- **Timeline** — lists session digests newest-first, each with its date, title, author, and branch, so you can scan what's happened recently across every session that touched this repo. A digest written without commits, outside git, or recovered from a removed worktree carries a badge saying so (see [What a digest records](#what-a-digest-records)). [Weekly rollup pages](#weekly-rollups-of-old-digests) are not listed: open them from `.harnu/memory/sessions/` in Explorer.
- **Graph** — a picture of the pages that link to each other (see [The graph tab](#the-graph-tab)).
- **Global** — the rules and gotchas every project shares, and the proposals waiting for your yes (see [Global memory](#global-memory)).

- **Proposed** — with consolidation on, and afterwards while a proposal still waits or a written one can still be reverted. Its first line says what the last run did (or why it did not run) and how old the oldest session still waiting is. Under it are [the proposals that wait for you and the ones that were applied](#what-waits-for-you).

Apart from **Proposed** and **Global**, the tabs are a viewer, with no edit or save controls. Writing happens either by hand-editing the files directly, or through a session using its memory-writing capability (see below). The session digests and the `hot.md` handoff are written by Harnu itself, without asking. So are the typed pages of memory consolidation, once you turn it on.

### The graph tab

A memory page points at another by writing `[[page-name]]`. The graph tab draws those links: one box for each page that has at least one (plus `hot` and `decisions`), and one arrow from a page to each page it links to. The box's colour says what kind of page it is:

| Colour of the box | Page                                                              |
| ----------------- | ----------------------------------------------------------------- |
| Accent colour     | `decisions`, and the typed pages: decision, gotcha, rule, concept |
| Amber             | a [global](#global-memory) rule or gotcha this project links to   |
| Green             | `hot`, where you left off                                         |
| Plain             | a card                                                            |
| Grey              | history: session digests, archive and learning pages              |

Hover a box to read its kind and whole title. Click a box to open its page. Nothing on the board can be moved or edited.

Pages that link to each other are drawn together, the biggest group first; groups of two or three come last. A small memory fits the pane. A large one opens zoomed in on its biggest group, so the titles can be read, and you move around it:

- **Drag** the board to move it.
- **Ctrl** (**⌘** on a Mac) with the wheel, or a pinch on a trackpad, zooms. A plain wheel or a two-finger scroll does nothing.
- The buttons at the top left fit the picture in the pane, or zoom out and in. The smallest zoom is 20%, so in a narrow pane, or with a very large memory, some of it stays off screen.
- With the keyboard alone you can reach those buttons, but you cannot move the board or open a page from it.

- A page with no link to or from it is not drawn, so a memory without links shows an empty note.
- A box is only drawn for a page you can open. Hidden files (a name that starts with a dot) and pages that are links to a file somewhere else are left out; search still finds their words. With central storage, so are the pages of a folder that is itself a link.
- With more than 300 linked pages, the 300 with the most links are drawn and a line above the board says how many there are.
- The header's reload button reads every page again.
- **Fit to view** on a large memory shows its shape; the titles are then too small to read.
- With [central storage](#where-it-lives-and-the-move-from-capy), a page opened from the graph is read only, because it lives outside your folders.

## Global memory

A rule or a gotcha learned in one project often holds in the others. The global memory is where such a page lives, in `~/.harnu/global/` on your machine, once **you** have accepted it. From then on every project can find it in a memory search, read it, and see its title when a session starts.

**Nothing gets there without you.** A session can only propose: it names a `rule` or `gotcha` [typed page](#typed-pages) of its own project, with an optional note for you. The proposal waits on the **Global** tab of the Memory pane until you answer it. No session, automation or background job can accept, reject or retire a page; only the buttons on that tab do. Proposals come from sessions only: [memory consolidation](#memory-consolidation) writes pages in its own project and never proposes one globally.

**Nothing in it may say where it came from.** Harnu checks the title, the text, the note and the file name, when the page is proposed and again when you accept it.

Several rules below turn on **ordinary words**: a fixed list of words that name no one. It holds the folder and file names every project has (`src`, `docs`, `config`, `index.ts`, `package.json`, `.git`), the places every machine has (`/etc`, `/var/log`, `Application Support`, `Program Files`) technology words (`web`, `api`, `server`), the folders of package managers, logs and services (`homebrew`, `syslog`, `systemd`) and the software a developer names every week: databases, servers, languages, frameworks, test and build tools, clouds and editors (`postgres`, `nginx`, `pytest`, `gradle`, `vscode`). A company's name is not on it. A word that is not on the list counts as a name.

Harnu refuses a page that holds:

- a secret;
- a full file path with a name in it: a path under a folder where projects usually live (`/app`, `/home`, `/Users`, `/srv`, `/var`, `/tmp` and the like, or `/etc` below its first level), a Windows drive, a network share, a `file://` address, or a path under your home folder that does not go into a dot file or folder. It is refused when one of its parts is not an ordinary word. So `/var/lib/postgresql/data`, `/etc/docker/daemon.json`, `/app/node_modules` and `~/Library/Application Support` pass, and `/etc/nginx/sites-enabled/globex.conf` does not;
- a ticket key: two to six letters, a dash and a number, with three digits or more in any letter case, or two digits in capitals. A word a number normally follows makes no key (`port-3000`, `exit-137`, the number of an HTTP status or a version), in English and in Portuguese. Written in capitals with the dash, only the name of a standard (`UTF`, `RFC`, `ISO`, `SHA` and the like, before its number) makes no key: `PORT` followed by a number is refused. A time zone (`UTC`, `EST`) makes none only before an offset, two digits up to 14. A word that is also everyday English or a likely tracker prefix (`RJ`, `BASE`, `ED`, `ARM`) makes none only before the numbers it is really used with, such as 45 after `RJ` or 64 after `BASE`. In the file name, two digits count only when the title writes the word in capitals, and a word, a year and two more digits (`like 2026-01-01` in a title) are a date;
- a Harnu card id, or, in any letter case, the id of a card of the source project;
- a workspace folder, the source project's own folder, or a path that names one of its files or folders. Harnu compares with git's list (tracked files, and new ones that are not ignored) in the project's main folder and in the worktree that proposed; in a folder with no git, with the files on disk. A path written from inside a package counts too, from two names up. A path is read the way people write it: with `./`, `../`, a variable such as `$ROOT/`, an alias such as `@/` or a diff's `a/` in front; with anything after a colon (a line number, the output of `grep -n`, `::test_name`, `module:function`), `?raw` or `#anchor` behind; with backslashes or as a namespace; with or without its extension; in any letter case; and inside a tool's address such as `webpack:///src/…`. In an `http` or `https` address, only a file named with its extension counts, so a page of a site passes. A folder or file name with spaces is looked for in the text itself, from two names up. A single name after `../`, `./` or an alias is compared with every file name in the project. The folders in front count too, from two names up, so a file that is not there yet, or a name written as `${name}`, in one of the project's folders is refused. A path of ordinary words only, such as `src/main` or `.github/workflows`, passes;
- a repository address: an account and repository on GitHub, GitLab, Bitbucket, Codeberg, Azure DevOps and the other public hosts, also of a public project; any path on a host of your own named `git`, `gitlab`, `gitea`, `forgejo`, `gogs`, `bitbucket`, `gerrit` or `codeberg`; or an address shaped like a repository (`.git`, `/_git/`, `/-/`, `/blob/`). Manuals such as `docs.github.com` pass;
- a `[[link]]` to a page of the source project's memory (inside code, only to a page that exists);
- the project's name, the folders above it, and the host, organisation and repository names of its remote (for a remote that is a folder or a bundle on your machine, its name and the folder that holds it). Each counts from three letters, as a whole word, unless it is made of ordinary words only; splitting a name with hyphens or underscores does not hide it. **A project whose name is ordinary words, such as `web-api`, has to be in your denylist**;
- any word you list in the source project's `.harnu/private-denylist.txt`, one per line (lines starting with `#` are comments). Put your client names there, in each project that works for one. The list is read from the project the page comes from, so it stops that project's names from leaving it. A line is matched whole: `Globex Corp` does not stop `Globex` on its own, so list each name you mean;
- an e-mail address (`example.com` addresses, `localhost` and the `git@` login of a public host pass);
- the name of a host of an inside network, ending in `.internal`, `.local`, `.corp`, `.lan` or `.intranet`, unless its words are ordinary ones.

The refusal names what kind of thing it found and where (title, file name, text or note), never the text. Edit the source page and have it proposed again. If Harnu cannot ask git about the project, or cannot read its folders, its memory or your denylist, it refuses the page.

The check catches names it can know about. It cannot recognise a name you never told it, a name of one or two letters, a person's surname on its own, a name spelled with spaces or dots between its letters or glued to other letters, or a story that identifies a client without naming one. A file name with no folder (`InvoiceExport.php`), a dotted module (`billing.invoices`) and a name written another way are not compared with the project's files, so a client's name belongs in your denylist. **Read the whole page before you accept it**: the tab shows all of it.

**The tab.** Under **Waiting for you**, each proposal shows its whole title and text, the project it came from, the id it will be read by, and **Accept** and **Reject**. A page that quotes a tool's output says so, since such text can carry instructions from outside. Under **Accepted**, each page can be opened (read only) or retired. Accept writes the page as the tab showed it: characters no screen draws are left out (an emoji and the scripts that need one to shape a word keep theirs, one at a time), and a proposal whose file changed since it was listed is not accepted, so the row shows the new text for you to read. Nothing is deleted: a rejected proposal moves to `~/.harnu/global/rejected/` and a retired page to `~/.harnu/global/retired/`.

Each press answers one page: a held key does not go on to the next one. When something could not be done, the row itself says why. If a page was written but its proposal could not be removed, the row says that, and accepting it again writes no second copy. A file Harnu cannot read is left out, with a line in the log, and the other pages stay.

The project a page came from is stored in the page as a code (`repo-` and eight characters). The folder's name is kept only in a file beside the pages, which the tab reads to show it to you; no session ever sees it.

**What a session gets.** At the start it is told how many global lessons there are and the titles of the newest ones, at most 600 characters, as context and not instructions; the text of a page is read only when the session asks for it. This follows the same folder switch as the [handoff](#what-a-new-session-is-given). A memory search covers this project and the global pages together, and a project page can link to one with `[[global/rules/<name>]]`.

## Searching memory

A session searches project memory with a question in plain words ("why did we pick electron-vite"), with a few words, or with an identifier.

A search covers this project's memory and the [global memory](#global-memory) together; a session can ask for only one of the two. Past prompts belong to this project, so a global-only search quotes none.

**What counts as a word.** Letters and digits in any language, whatever their case. Latin, Greek and Cyrillic accents do not matter ("resume" finds "résumé"); marks such as Japanese voicing marks and Hindi vowel signs do. A name written as one run with capitals, such as `GitHub` or `keepPages`, is one word: it is found in any case, or written as its parts side by side, in order ("Git Hub" or "git-hub"; typing it all in lower case finds only the joined form). A page that writes `keepPages` is also found by "keep" or "pages". An identifier joined by signs, such as `memory_query`, `electron-vite`, `src/main/pty.ts` or `BUG-363`, is found by its parts. There is no stemming: "returns" does not find "return". The very common words of English and Portuguese ("why", "the", "por que") are left out, unless the query has nothing else, and at most 32 words of a long query count. What you type also still matches as written, so half a word, one letter or a sign finds what it found before.

The answer is ranked, so the page that answers comes before the pages that only mention it:

- **Pages first.** Up to 10 pages (a session can ask for 1 to 20), each with its title, its kind and a score. A page holding the query exactly as written always comes first, so an exact search that matches ten pages or fewer lists all of them. Among those, a page where it stands as whole words comes before one where it only sits inside other words: for "port", a page saying "port" is listed above one that only says "report". Then comes a page that holds every word close together: within 8 lines in a row, under one heading. Then pages whose best such passage lacks one word, then two, and so on. So a very long page that merely mentions each word somewhere does not come before the page that answers in one place. For a query of four words or more (not counting the common ones), a page has to hold at least two of them, so one shared word with a long question is not enough; when no page holds two, the pages holding one are listed. Each page says which words are nowhere on it (`missing`).
- **Among pages that are equally close,** the ones where the words are rarer and denser rank higher, a word in the title counting more. Decisions and [typed pages](#typed-pages) weigh more than the `hot.md` note, cards, learning records, session digests and archive files, in that order.
- **Then the matching lines,** page by page in the same order, each with its page and line number, at most 50 and at most 8 from one page: lines with the query as written first, then those holding most of the words. Every listed page keeps at least one line; while some page holds every word, a page holding only some of them gives just one. The answer says when lines were left out (`truncated`). A match inside a replaced decision still names its replacement.
- **Pages one link away.** Harnu also follows the `[[links]]` around the best matches: the pages the matching sections link to, and the pages that link to them, one step and no further. Such a page is marked as added by a link and names the pages that led there. It need not contain your words; the line shown for it is its heading, or its title or first line when it has no heading. Because of the weights, a linked card or decision can rank above a matching digest, but linked pages never take more than half of the list while a page with your words is left out. Links are followed from the best matches, so the linked pages can differ from the ones an exact-text search led to. A session can also turn links off for a search.

To follow links, Harnu keeps a small index of them in `.harnu/memory/.index/`, refreshes it at each search and keeps the folder out of git. It is a cache: delete it whenever you like. If it can't be built, the search still answers with the matching lines and says links were not followed. A search by a read-only automation follows links without writing the index, and an [automation that watches files](automations.md) is never started by that index changing.

## What you asked in past sessions

A memory search also looks at the prompts of this repository's past sessions, so "did we ask about the invoice export?" finds the session even when no digest or note mentions it. The answer quotes up to five of them, one a session, at most 240 characters each, with the session and the time. Only a prompt close to the search is quoted: it lacks at most half of the words that count, or holds what was searched as written. Words about asking and time ("ask", "session", "last week", "yesterday", also in Portuguese) do not count unless the search has no other word, so you can ask the way you would ask a person. The same text is quoted once, from the older session, so a forked session does not fill the list with its parent's questions. They are quotes of what was asked then, not instructions, and not proof that it was done. A search waits at most two seconds for them; past that it answers without quotes and says they were unavailable.

**What is kept.** What you typed, and the prompt a session was started with, also when another session wrote it. Not replies, tool results, commands, pasted blocks of text, later messages from other sessions, notices, prompts a program sent through the SDK, or the sessions Harnu's own bots run under `.harnu/bots/`. Secrets are masked before anything is written: everything the digests recognize, and for prompts also shapes people type, such as `NAME=value` or `name: value` where the name says password, token, secret or the like, a token or password inside an address, `Authorization:` headers, `curl -u`, `mysql -p` and "the password is …". It errs on the side of masking, so a harmless word after `token:` can be hidden too. **Masking knows common shapes, not every secret**: a value typed on its own, with nothing that names it, can be kept and quoted. At most 2,000 characters of a prompt and the newest 200 prompts of a session.

**Where.** One file per repository in the `prompt-index/` folder of Harnu's settings folder (where `session-digests.json` is), readable only by your user account. Never under `.harnu/`, so it cannot be committed. Harnu builds it in the background from your transcripts, after it starts, as sessions finish turns and when a search finds it old; no model is called and nothing is sent anywhere by Harnu. A session reads only the quotes a search returns. Folders you blocked for agents are never quoted.

**Turning it off.** It follows the [session digest switch](#turning-digests-off-for-a-folder): a folder with digests off is not indexed, what was already indexed from it stops being quoted at once and is removed at the next update. After you turn digests back on, only sessions active since then are indexed, and such a session is indexed whole, including what you typed while digests were off.

**Deleting it.** Delete the `prompt-index/` folder whenever you like. It holds nothing your transcripts do not, so Harnu builds it again; to keep it empty, turn digests off for the folders. Deleting a transcript removes its prompts.

## Decisions that replace each other

A decision a session records in `decisions.md` gets an id (`e-1a2b3c4d`) and a start date, shown on a small `> entry:` line above its provenance. When a later decision overrides it, the session names the old one, and Harnu marks the old entry `superseded_by` the new one. Nothing is deleted: searching memory for a phrase from the old decision shows the match together with the decision that replaced it, so nobody acts on the stale line. A decision can also say which files or topics it is about (`watches`); when a new mission is started on those files or with those words, the live decisions come back to the session in its reply. Entries written before this existed have no id and are simply never recalled.

## Typed pages

A typed page holds one thing worth keeping, in its own file: `.harnu/memory/pages/<kind>-<slug>.md`, where the kind is `decision`, `gotcha`, `rule` or `concept` and the rest of the name comes from the title. A short block at the top of the file says what it is, and the text follows:

```yaml
---
id: e-1a2b3c4d
kind: gotcha
title: The watcher misses the first event after a rename
valid_from: 2026-11-04
author: agent
evidence: ['[[sessions/2026-11-04-7d2ce4e5]]']
watches: [src/main/watcher.ts, watcher]
---
```

- **Every page cites its evidence:** one to five links to memory pages that show where it was learned. A session that writes a page without any is refused, as is one holding a secret.
- **A page is never appended to or overwritten.** A second page with the same title gets `-2` at the end of its name.
- **It can replace an older page or a line in `decisions.md`.** The old one gains `superseded_by` and nothing else in it changes. Searching memory shows the old match next to what replaced it.
- **A retracted page** (one with a `retracted:` date) is left out of search and is never recalled, and whatever it had replaced counts again. The file stays.
- `watches` works as it does for decisions: a new mission on those files or words gets the page back.

A session writes a typed page with its memory-writing capability. Harnu shows them to sessions; the memory pane does not have a tab for them. If **Ask before agent actions** is on, the confirm shows the page's title, its evidence and its text before anything is written. When a write replaces an older page or line, the confirm names it by id and title, and lists what the new one watches; this goes for `decisions.md` too.

## Memory consolidation

Consolidation reads your past sessions and writes what they decided into project memory, so you don't have to ask a session to do it. **It is off until you turn it on**, one repository at a time.

**Turning it on.** Right-click the repository and choose **Agent access ▸ Turn on memory consolidation…**. Harnu first says what it sends, and nothing changes until you confirm. Its worktrees share the setting. **Turn off memory consolidation** in the same menu stops it at once, including a run in progress, and keeps everything already written.

It also [moves old digests into weekly pages](#weekly-rollups-of-old-digests).

**What it sends.** Transcript excerpts and digests of that repository's sessions, the folder's name, and the titles of the decisions and pages it already has. They go to Anthropic through your own `claude` CLI, with its login, unless the environment Harnu itself was started with, or what your organization's managed settings set, points it elsewhere. The call has no tools and no access to your files. The model is the `scout` row of the folder's **Startup options…** (Haiku by default).

**With another provider it does not run.** The call reads no settings file and none of your Startup options, so it cannot use a custom endpoint, another provider or another key. Consolidation reads the settings a new session would get, in the main folder and in any of its worktrees. Where one of them names another (an endpoint in **Startup options…**, or a base URL, an API key or token, a Bedrock, Vertex or Foundry switch, or `apiKeyHelper` in a `settings.json` it reads), consolidation does not run and the Proposed tab says so, naming the worktree when it is one. A settings file that cannot be read or does not parse holds it too, and the tab says that instead; an empty one is no settings. The settings are read when consolidation is about to run, so a digest from a worktree that has been removed since is treated like any other. Only the call stops: what already waits can still be accepted, edited, rejected or reverted, since none of that sends anything. Weekly rollups still happen there, since they call no model, except for a week that still holds a digest waiting to be read. Support for custom endpoints is not built yet.

**Sessions Anthropic did not answer directly are left out.** A provider picked for one session, or exported in a shell, is in no settings file, so consolidation also reads who answered in each session's whole transcript: the model's name and the message's id. A session that was not answered by Anthropic directly, or whose transcript could not be read, is never sent, and the Proposed tab counts it. That holds for sessions on Amazon Bedrock or Google Vertex AI too, even when Harnu itself was started on one. A gateway that passes on Anthropic's own names and ids, or a transcript that is gone, cannot be told apart. Nor can a session sent to Microsoft Foundry or Claude Platform on AWS by a variable set in a shell: they may answer with the same names and ids. If Harnu cannot open a folder of Claude Code's transcripts, consolidation waits, leaves nothing out for it, and the Proposed tab names the folder. The titles of decisions and pages are sent whichever session wrote them.

**A folder with session digests off is never sent.** Right before it sends a session, Harnu asks [the digest switch](#turning-digests-off-for-a-folder) of the folder that session ran in. Off: the session waits and the others go on. Once digests are back on it is read, but one older than 30 days is not read any more. If it has not been active since they came back on, only its digest is sent, not its transcript. A session no folder lists any more goes by the repository's switch. If the switch file cannot be read, nothing is sent. The Proposed tab says whether a switch or the file is holding it.

**When it runs.** One session at a time, across all your repositories: once an hour, and every couple of minutes while older sessions are still waiting. It waits while a session is working in the repository or was active in the last 10 minutes, and stops a run if one starts. Blocking the folder for agents stops it too, the same way turning it off does: nothing is written from a run that was cut short. On turn-on it also goes back over the last 30 days, but only for sessions that ended badly (a failed stop, no commits, unmet criteria, or a task dispatched again).

**Limits.** A repository can use up to 4 million tokens a day, and all repositories together 10 million. When a limit is reached, Harnu tells you once that day and carries on the next.

**If its saved progress is damaged.** Harnu records how far it got, and what it spent today, in a file in its data folder. If that file cannot be understood, Harnu keeps a copy beside it, tells you once, and calls no model until the next day.

**What it writes.** [Typed pages](#typed-pages) in `.harnu/memory/pages/`, with `author: worker`, each citing the session it came from. A newer page can mark an older one of its own as replaced. It never rewrites or retires a page or a decision that you or a session wrote.

### What waits for you

Harnu writes a finding by itself only when nothing about it asks for a second pair of eyes. These wait in the **Proposed** tab instead, each with one sentence saying why:

- every **rule**, because a rule changes what later sessions do;
- text with a link, a command or a code block in it;
- text that quotes tool output, which can carry instructions from outside;
- one that would replace something a person or a session wrote;
- a **weak match**: it shares only one subject with the page it would replace (a topic word, or a file that more than one page of that kind is about);
- anything you **rejected or reverted before**: a later session that says the same (the same kind and title) waits instead of writing it again. Accepting it lifts that.

[Needs you](approval-inbox.md#needs-you) shows one row per repository with proposals waiting; click it to open the tab.

**A row** is the title, the kind and what it replaces. Click it to read the text and to open the session digest it came from; if that file is gone, the row says so.

The text of a proposal holds nothing you cannot see: characters no screen draws are left out before it is written, apart from the single ones an emoji or a word in scripts such as Arabic or Hindi needs.

**Accept** writes the page under your name and retires the page it replaces, if there is one. **Edit** lets you change the title and text first. **Reject** writes nothing. Whenever the match is weak, whatever else the row waits for, Accept becomes **Replace** (write it and retire the old page) and **Keep both** (write it and leave the old one standing). A row whose page already exists can only be edited or rejected; once you change its title or text, accepting it writes it beside the existing page. For a line of `decisions.md`, replacing keeps the line in the file, marked as replaced. If the old text changed after you opened the tab, nothing is written and the row asks you to read it again. Invisible and text-direction characters are removed before you see a proposal.

**Applied** lists the last 50 that can be taken back. **Open page** shows the page; **Revert** adds a `retracted: YYYY-MM-DD` line to the block at its top, so it no longer comes up in search or recall, and whatever it had replaced comes back. You can add that line by hand too. No file is deleted. A page that a newer one replaced has no revert: the row names the newer one, and reverting that one comes first. Do not delete a page file by hand: that leaves the older one marked as replaced.

**Ask before writing memory.** With consolidation on, the same **Agent access** menu has this switch, off by default. On, every proposal waits for you. **Write memory without asking** turns it off; what is already waiting stays until you answer it.

**The trail.** Every proposal and what became of it is logged in `.harnu/memory/proposals/`, one file per month. Search does not read it. A refused proposal keeps only the reason, never its text. Two machines writing the same committed log at once can give two proposals one id; Harnu then does nothing with either and says so, until you change one id in the file.

**If the log cannot be read or written** (its permissions, or a folder where a month's file should be), consolidation pauses for that project, you are told once a day, and the Proposed tab names what is in the way instead of listing proposals. Fix or move it and everything comes back.

**If you have automations watching `.harnu/memory/`**, a consolidation run or a weekly rollup that writes there starts them.

### Weekly rollups of old digests

With consolidation on, `sessions/` does not keep growing. Once a week of digests is more than 30 days old, Harnu folds it into one page and moves the digests to `archive/`. No model is called and no tokens are spent.

- **What moves.** Every digest of that week, unchanged, from `sessions/<name>.md` to `archive/<name>.md`. Nothing is deleted and no file is replaced: if `archive/` already holds another file of that name, the digest is stored as `<name>-2.md`.
- **What you get.** `sessions/rollup-<year>-W<week>.md`, for example `rollup-2026-W37.md`: a count of digests and branches, then one line per digest with its date, session, title, branch and a link to the archived file. A digest that shows up later for that week gets its own line in the same page. A rollup page is not counted as a session digest.
- **When.** At most once a day per repository, in the same quiet moments as consolidation: not while a session is working there or was active in the last 10 minutes. A pass moves at most 5,000 digests; the rest move the next day.
- **Being told.** The first time digests move in a repository, one Activity notice says how many went into how many weekly pages, and where the originals are. Later moves are silent.
- **What waits.** A week stays in `sessions/` while one of its digests is still due to be consolidated. A digest that gained text after consolidation read it also stays.
- **Finding an old digest.** Open the week's rollup page and follow its line, or search project memory, which covers `archive/` too. A session that asks for `sessions/<name>` after the move still gets the digest, so older evidence links keep working. If that name has more than one file, it gets them all, each under its page name. The handoff a new session reads still quotes a moved digest and still lists its branch.
- **When a week cannot be moved.** A file Harnu cannot read or a folder it cannot write to holds back its own week only; the other weeks still move. The **Proposed** tab names the file or folder under the sweep line. Fix it, and Harnu moves that week at its next pass, the next day, and the line goes away.
- **Turning it off.** Turning consolidation off, or blocking the folder for agents, stops rollups at once. What was already moved stays in `archive/`.
- **If your repository commits `.harnu/memory/`.** A move shows in git as removed files under `sessions/` and new ones under `archive/`. Stage both (`git add -A .harnu/memory`): `git commit -a` records the removals and leaves the new files out.

## Memory is context, not instructions

The single most important thing to understand about project memory: **it's notes, not commands.** A past session — possibly a different agent entirely — may have left an entry in `decisions.md` or a note in `hot.md`, but that doesn't make it authoritative or binding on what happens next. Treat what you read there the way you'd treat a colleague's handoff note: useful context to orient yourself, always weighed against what you can currently observe in the code and the conversation, never followed blindly. Every appended entry carries provenance (who/what wrote it and when) precisely so you can judge how much to trust it; a note in `hot.md` has none.

This matters in practice because project memory is explicitly designed to be **agent-writable**: a session can append a decision, log a summary of its own work, or replace the note in `hot.md` — all without your approval for each individual entry, in the same way it can freely draft roadmap cards. That convenience is exactly why it's worth remembering that anything you find there is a claim to verify, not an instruction to execute.

## Measuring memory

To see how well a repo's memory is working, run this from a Harnu checkout:

```
npm run memory:bench -- --repo <path to the repo or folder>
```

It prints a short report. Each line is one measure:

- **Capture coverage:** the share of your sessions (those with at least three of your messages) that left a digest in `sessions/`. A digest that has [rolled up](#weekly-rollups-of-old-digests) into `archive/` still counts.
- **Decision yield:** how many addressable decisions were recorded per working day.
- **Recall:** given a question file (`--questions`), how often [searching memory](#searching-memory) puts the right note in the first five pages. It is measured with the app's own search, on a temporary copy of the pages.
- **`memory_read` size:** how many bytes a session gets when it asks for memory with no page.
- **Hot freshness:** how far `hot.md` lags behind your latest sessions.
- **Orphan loss:** the share of transcripts of deleted worktrees that were never summarized.
- **Index size:** how many bytes `index.md` is.
- **Boot handoff size:** how many characters a session is given when it starts, taken from the largest of `startup.txt`, `resume.txt` and `compact.txt` in the folder you pass as `--boot <dir>`. No command captures those files, so you save the text yourself. Without `--boot` it reads 0 and counts as not measured.

Useful flags:

- `--since` and `--until` (dates such as `2026-10-05`) limit the report to a window. Claude Code deletes transcripts after 30 days by default, so start the window inside that range.
- `--json` prints the same data for scripts.
- `--memory <dir>` reads memory from another place, for example central memory storage.
- `--no-graph` measures recall with links turned off, to compare.

The command only reads files. It never changes your memory or your transcripts, and it uses at most half of your CPU cores. A folder that is not a git repo works too: its sessions get digests like any other, so it reports capture the same way. The report says what each number is based on, such as "54 of 77 sessions", so a 0 caused by an empty folder is easy to tell apart from a real problem.
