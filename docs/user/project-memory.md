# Project memory

Every session working on a repo starts from zero context unless something bridges the gap. Project memory is Harnu's answer: a small, per-repo folder of markdown notes at `.harnu/memory/` that every session and every worktree of that repo shares — so "what we decided last week" and "where we left off" don't have to be re-explained every time you open a new session.

## Start here

Harnu keeps this memory on its own. Open it with **Project memory**, in the dots (`…`) menu of a tab strip or in the folder's right-click menu.

**What happens by itself**

- A session with something to tell leaves a **summary** when it ends, compacts or sits idle for 5 minutes. No model writes it. File names and some fields call a summary a digest.
- `hot.md` says where you left off, and a Claude Code session you start is given it.
- A repository whose memory has no summary yet gets its newest past sessions, once, and they stay on your computer.
- What you typed in past sessions, what Claude answered, and what their commands printed, can be searched.
- History keeps earlier versions of the pages (it needs `git`).

**What Harnu may ask you**

- **Import older sessions**, at the foot of the pane: it counts first and writes only after you press **Import**.
- **Turn on…**, in the **review** tab, for [memory consolidation](#memory-consolidation): it says what it sends before you confirm.
- A yes in **review**: what consolidation may not write by itself, and rules proposed for every project. **Needs you** shows when something waits.

**How to bring a page back**

In the Memory pane, press the clock button beside reload, then **Restore previous** on the change you want undone ([History](#history)).

**To stop it**, right-click the folder and choose **Folder settings ▸ Stop writing session summaries** ([what that erases and what it leaves](#turning-digests-off-for-a-folder)).

## Where it lives, and the move from `.capy/`

Harnu keeps all of a repo's data — memory, the roadmap board, missions and canvases — in a `.harnu/` folder at the repo root, and only ever reads and writes that folder. Earlier versions used `.capy/`. The first time you launch a version that uses `.harnu/`, Harnu **copies** each known repo's `.capy/` into `.harnu/` automatically (including every worktree's own scratch folder; a repo that only shows up under "Active elsewhere", or that you add later, is copied the first time Harnu opens it). The old `.capy/` is left exactly as it was, so you can delete it by hand when you no longer need it; nothing keeps the two in sync after the copy. If a repo already has a `.harnu/` that Harnu didn't create and it has no memory folder of its own, Harnu copies the old memory folder into it and nothing else. If both have a memory, nothing is copied and you get a notice in the Activity bell naming the repo: move or delete one of the two to settle it. A memory that Harnu already copied once is not copied again while its `.harnu/` is there, even if you delete the new memory.

## A memory that is closed

The memory stays inside its project; a tracked link is not followed. When a link that your project's git tracks would take the memory out of the project, Harnu reads and writes nothing of that memory, the roadmap board included. Nothing is deleted or moved.

- The Memory pane, the board and every agent answer name the link, and Activity gets one notice for the project. While the memory is closed, no summary, session note or handoff is written.
- To open it again, replace the link with a real file or folder, or stop tracking it in the repository that holds it. Where Harnu can give the command (`git rm --cached -- <path>`), the message has it. It works at the next try, with no restart, and an open board opens again by itself.
- A link of your own that git does not track works as before, and so does central storage.
- If the link cannot be checked (git missing, broken or too slow, or a folder of the memory that cannot be listed), Harnu says it could not check. It does not show the memory as empty instead.

## What's in it

On disk, it's just files:

- **`hot.md`** — the handoff: where things stand right now, written by Harnu from the repo itself (see [The handoff in `hot.md`](#the-handoff-in-hotmd)). A Claude Code session you start yourself is given it before your first prompt (see [What a new session is given](#what-a-new-session-is-given)); any other session should read it first.
- **`decisions.md`** — a running, dated log of decisions and the reasoning behind them, appended to over time rather than rewritten.
- **`index.md`** — an auto-maintained, short catalog (never more than 8 KB, however many cards the repo has): counts for each folder below, the cards in progress and ready to start as links, and a line pointing at the paged card list for the rest.
- **`roadmap/`** — one file per [roadmap board](roadmap-board.md) card.
- **`sessions/`** — dated summaries that Harnu writes for your sessions, one file per session and day (see [When a summary is written](#when-a-digest-is-written)).
- **`archive/`** — older material that's been superseded but kept for reference. With [memory consolidation](#memory-consolidation) on, old summaries move here as they [roll up by week](#weekly-rollups-of-old-digests).
- **`pages/`** — [typed pages](#typed-pages): one decision, gotcha, rule or concept per file, written by a session or by [memory consolidation](#memory-consolidation). The folder appears with the first one.

Because it's plain markdown in your repo, you can read or edit any of it by hand in your normal editor — nothing about the format requires going through Harnu, and hand-editing or deleting a file never corrupts anything else.

## Reading memory in small pieces

A session that asks for memory without naming a page gets a small answer, never more than 16 KB: the `hot.md` note, the cards in progress and the cards ready to start (up to 40 of each), and counts of everything else (cards by status, session summaries, decisions, archive files and typed pages). It never carries the index text or a list of every page. When a repo has more active cards than fit, the answer says so: `truncated` is true and `cardsOmitted` says how many were left out, ready cards first.

Everything else is one call away, a page at a time:

- **Cards.** The whole card list, ready first, then in progress, review, backlog and done, each with its id, title, status and page. A session can narrow it to one status.
- **Sessions.** Every summary, newest first, with its date, title and, when the summary has it, the branch and session id.
- **Learning.** Every Harnu Learn page (the mission, the path, the resources and one record per graded attempt), by name, so a Learning session can find its past records.
- **Typed pages.** Every page under `pages/`, by name, each with its title and, when it was retracted, the date. A page whose frontmatter can no longer be read, for example after a hand edit, is marked unreadable there.

Each page holds 50 rows unless the session asks for fewer or more (at most 200), ends early rather than pass the 16 KB limit, and hands back a cursor for the next page until the list is done. A cursor only works for the list and the filter it came from.

A single page can also be long: `decisions` grows with every entry. A session that asks for a page by name gets at most 12,000 characters (up to 64,000 if it asks), in whole lines, except for a line too long to fit, which comes in parts. `decisions` opens on the newest entries; every other page opens at the top. The answer says where to continue, forward or back. A card that comes in part says to read it whole before its text is replaced. If a card's fields or a typed page's header change while a session is paging through it, one line can be skipped or shown twice. The Memory pane always shows the whole page.

<a id="when-a-digest-is-written"></a>

## When a summary is written

Harnu writes the session summaries in `sessions/` on its own, from the hooks it already installs; no session has to ask for one.

- **A summary is written when a session ends, compacts, or sits idle for 5 minutes.** A later summary of the same session on the same day is added to the same file.
- **A session with a commit, or at least three messages from you, gets a summary.** A shorter one gets a **brief** summary when you typed a message and it was answered: the same page, with `brief` in its header line. A slash command and a `!` line are not messages, and automation runs get neither. A brief page holds one entry that tells the session as it is now: a new message or answer rewrites it where it already is, even on a later day. Harnu does not rewrite a page that holds a full summary, and if you edited the entry by hand it keeps yours and adds the new one below. Once the session has a commit or three messages, its next summary is a full one. A brief page never changes `hot.md`, is not quoted in the handoff and is never sent to memory consolidation. A session an agent started with a prompt can leave one too.
- **Nothing is written twice.** A summary is not written again when nothing changed since the last one, also after a restart: Harnu remembers what each session's last summary saw in `memory-digest-state.json` in its data folder.
- **Sessions no hook reached are caught up.** A minute after Harnu starts, and every 30 minutes after that, it summarizes the sessions of the last 7 days that ran while Harnu was closed, after a crash, or with the hook bridge off: sessions that would get a summary or a brief one and do not have it, quiet for 5 minutes, at most 10 at a time, the full ones first.
- **Where it goes.** A summary lands in the memory of the folder the session ran in: `.harnu/memory/` there, or your central memory folder when the folder's memory settings say so. Harnu never writes a summary into your home folder, the root of the disk, or anything inside `~/.claude` or `~/.harnu`: a session started there is skipped. A session whose folder no longer exists is never written back into it (see "Removed worktrees" below).

<a id="turning-digests-off-for-a-folder"></a>

## Turning summaries off for a folder

Every folder writes session summaries unless you say otherwise, for one folder here or for all of them in [Settings → Memory](#capturing-only-where-you-turned-it-on). To stop them, right-click the folder and choose **Folder settings ▸ Stop writing session summaries**; the row ends with **On** or **Off**, and the same entry turns them back on. Inside a git repository, a folder's subfolders follow it. Outside git, a subfolder follows the folder above it too. A repository that sits inside such a folder has its own switch: turning that folder off does not turn the repository off. Turning a folder off also erases the prompts, Claude's replies and command output kept from the subfolders that follow it; if you had turned such a folder off with an earlier version, this happens shortly after the update. A worktree follows its main checkout unless you set it there, and a removed worktree keeps the value you gave it. A folder that you switched itself and then rename or move is a new folder to Harnu: your value does not go with it, so summaries are on there unless its repository is off. A renamed subfolder or worktree of a repository that is off stays off, because the repository's own value still counts.

While they are off:

- No summary is written for the folder's sessions, whatever would have written it: the end of a session, a compaction, 5 idle minutes, the catch-up of sessions no hook reached, or Cleanup recovering a removed worktree. A switch turned off while a summary is being built stops that one too.
- Summaries, notes and cards you already have are kept as they are (a [weekly rollup](#weekly-rollups-of-old-digests) may still move old summaries to the archive, unchanged), and a session can still write memory notes.
- [Memory consolidation](#memory-consolidation) sends nothing from the folder: neither the transcripts nor the summaries of its sessions.
- No prompt, reply or command of the folder's sessions is kept for [a memory search](#what-you-asked-in-past-sessions), and what was already kept from the folder is erased. Summaries already written stay.
- `hot.md` is still written, from git, mission and board facts. It does not quote what those sessions said: no **Last session**, and no question or next action taken from their summaries. **Recent decisions** still lists the decisions memory already holds, whoever wrote them.
- The Memory pane says so above the hot note.

The switches are kept in one file, `session-digests.json`, in Harnu's settings folder. If Harnu cannot read it (a hand edit that broke it, for example), it cannot know which folders said no, so **no folder gets a summary** until it can, and no past prompt is indexed or quoted. The failure notice and the Memory pane name the file, and a click on the menu entry says the same. Fix the file if you can; removing it turns summaries on everywhere, for sessions of the last 7 days too. Cleanup can also summarize older sessions of removed worktrees once the file is gone.

Turning summaries back on does not go back by itself for sessions last active before that moment: on its own, Harnu summarizes a session only if it was active after it. You can still ask for the older ones with [Import older sessions](#importing-older-sessions). A session still open at that moment is summarized whole once it is active again, including what it did while summaries were off. [Memory consolidation](#memory-consolidation) sends only the summary of a session that has not been active since, never its transcript.

### Capturing only where you turned it on

**Settings → Memory → Capture sessions by default** says what a folder you never switched does. It is on. Turn it off and Harnu captures only the folders where you chose **Write session summaries**, with their subfolders and worktrees. Every other folder behaves as above, and its menu shows **Off**. A folder you switched keeps your value whichever way the default goes.

Turning it off also **erases** the prompts, Claude's replies and command output already kept from every folder that is not on, including text that no longer says which folder it came from. A folder that is on, by itself or through its main checkout, loses nothing. A command a session ran from inside another folder that is not on is not kept, even when the session's own folder is on. Session summaries already written stay, as do `hot.md`, typed pages, decisions and global memory. While it erases, the switch cannot be pressed. If some text could not be erased, the pane says so and **Erase again** retries; Harnu also tries again at its next start.

A worktree whose main checkout cannot be reached follows the repository Harnu recorded for the session. When nothing says either way, Harnu keeps what it has, takes in nothing new, and asks again the next time it looks. Turning a folder on, or the default back on, records the moment: a session that has not been active since then is not captured on its own. An older Harnu running beside this one cannot read the switches while the default is off, so it writes no summary at all until you turn the default on again.

<a id="what-a-digest-records"></a>

## What a summary records

Everything is read from the session's transcript and from git, with no model involved. A summary holds:

- **Evidence**: the session's commits, the files they changed and any uncommitted changes. Only the session's own commits are listed: a commit counts as the session's when it was made during one of the session's own `git` commands (its subagents' included). Commits that other sessions or you made on the same checkout while it ran are left out, and one line at the end of Evidence says how many there were.
- **Asked and answered**: the questions the session put to you and what you answered.
- **Open questions**: the questions its last message left open.
- **Recap, left off and last message**: the session's own summary, your last message, and the session's last message.

Text copied from the transcript is quoted word for word, never paraphrased or translated. Harnu's own labels are always English.

**Secrets are replaced, not copied.** Before anything is quoted or shortened, each secret Harnu recognizes is replaced by a marker such as `[redacted:github-token]` or `[redacted:credential]`. It is one mask for summaries, `hot.md`, the search of past sessions, what a new session is given and what consolidation reads. It knows:

- API keys and tokens with a shape of their own (Anthropic, OpenAI, Stripe, Google, AWS, Twilio, SendGrid, Hugging Face, Shopify, DigitalOcean, GitHub, GitLab, Slack, npm, PyPI, Telegram and others), Slack and Discord webhook addresses, Azure account keys, JSON web tokens and private key blocks;
- values that only their surroundings give away: `NAME=value` or `name: value` where the name says password, token or secret (or is an env name such as `…_KEY` or `DB_PW`), `Authorization`, `x-api-key` and `Cookie` headers, `.npmrc`, Docker, Kubernetes and netrc entries, SQL passwords, a password inside an address or a connection string, `sig=` in a link and "the password is …";
- a password typed inside a command, for the tools it knows (`curl -u`, `mysql -p`, `htpasswd -b`, `zip -P`, `7z -p`, a value piped into `sudo -S` or `--password-stdin`, `aws configure set` and others), and a default written beside code that reads a secret.

Code that only reads a secret, a placeholder or variable (`${API_KEY}`), a count (`max_tokens=4096`), a line number (`auth.ts:40`) and ordinary sentences stay. **It hides by shape, not with certainty**: a password in a command, a quoted passphrase with spaces, or a value with nothing that names it can be written as it is. So can a password passed in a way it does not know (`mysqladmin password X` or `curl -U`, for example), and a sentence that names a tool and its flag can lose the word after it. Keep secrets out of sessions where you can. Invisible control characters, text-direction overrides and zero-width spaces are removed too. Pages written before are not rewritten. A note written with `memory_append` that holds a key, token or password of a known fixed shape is refused, not rewritten.

The header line of every summary ends with an `evidence:` word that says what the summary was written from. The [sessions tab](#the-memory-pane) shows it as a badge:

| Header word  | Badge          | What it means                                                                                                                                                                                                      |
| ------------ | -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `commits`    | none           | The session made commits, and they are listed under Evidence.                                                                                                                                                      |
| `no-commits` | **No commits** | The session had at least three messages from you but made no commit. Evidence reads "none in this session", so a session that researched, planned or reviewed is recorded without claiming work it did not commit. |
| `no-git`     | **No git**     | The folder is not a git repository. Evidence says there is no git evidence; everything else is recorded the same way.                                                                                              |
| `orphan`     | **Recovered**  | The summary was written from a removed worktree's transcript.                                                                                                                                                      |

A summary written before these badges existed has no `evidence:` word and shows no badge. When a session is summarized more than once on the same day, the badge shows the latest summary's evidence, so a session that first had no commits and then committed no longer reads "No commits".

## Removed worktrees

Removing a worktree takes its folder but leaves the Claude transcripts in `~/.claude/projects`, which [Cleanup](cleanup.md) can later move to the trash. So when Cleanup lists those transcripts (they must be at least 24 hours old), Harnu first writes a summary of each session that has a commit or at least three of your messages, and a brief one of each shorter session with an answered message, into the memory of the repo the worktree belonged to: the longest known repo that contains the folder, else the repo above a `.claude/worktrees` folder, else the sibling a `<repo>-worktrees` folder names. A recovered summary is dated by the session's last activity, not by the day it was recovered, and carries the session's own branch (or none), never the branch your repo is on now; pages recovered before this change keep the date they got. Their header line ends with `evidence: orphan` and the Evidence section says the folder was removed, unless the session's branch still exists in that repo, in which case its own commits are listed. At most 20 sessions are summarized per scan, the full ones first, then oldest first. A session that already has the summary it is due is skipped: a brief page does not stand for a full one. Where the session's branch is gone, a session that ran a git command that changes history gets a full summary, since Harnu cannot tell whether it committed. The removed folder is never recreated, `hot.md` is not written by this step, and a recovered summary's branch is not listed under the handoff's branches in flight. Cleanup shows a **Summarized** or **N not summarized** chip on each row, and a project with sessions that have no summary is only trashed after you tick **Trash without a summary**.

## The handoff in `hot.md`

Harnu writes `hot.md` itself, from facts it can read, without calling a model and without asking GitHub. It has a fixed shape, and a section with nothing to say is left out:

| Section            | What it says                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| ------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Branch             | The branch, its base, commits ahead, the last commit and how many files are uncommitted. The default branch shows no base or count.                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| Pull request       | The branch's pull request and its checks as Harnu **last knew them**, with the time of that reading.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| Files touched      | The files changed against the base, largest change first.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| Next action        | The next thing to do: from the mission (the step tied to the folder or branch, else the one this session is linked to, else the one it stopped at, else the first started one), else the card's first unchecked line, else an open PR's failing or running checks, else uncommitted files, else the last session's first open question or the first sentence of what it concluded. A mission step whose pull request has merged is skipped, unless another pull request linked to it is still open: then the step can stay, that pull request is named, and only a request about that step is added. |
| Last session       | What the last session concluded, quoted from its summary, in that conversation's language. When its latest summary entry holds nothing, its own latest conclusion of that day is quoted; a session that concluded and asked nothing leaves the newest summary of the same branch quoted, with its age. Left out when there is none.                                                                                                                                                                                                                                                                  |
| Open questions     | What the mission waits on, the spec's open decisions, a second session's check still open on a merged step (one row for all such steps), and the last session's open questions, at most five. A question taken from an earlier session says how old it is.                                                                                                                                                                                                                                                                                                                                           |
| Failed approaches  | Surprises recorded on the mission and reverted commits.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| Recent decisions   | The live decisions, from `decisions.md` and decision pages: those about the same files or words first, then the newest.                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| Branches in flight | Other branches with work in progress, at most five.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| Notes              | Free text left by a session (see below). It is the only part Harnu keeps as written.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |

It is written when a session ends or is compacted, and about half a minute after a session finishes its work or has been idle for five minutes, whether or not it made a commit. A page from an earlier version is replaced the first time, and starts with empty Notes. Your prompts are never copied into the sections Harnu derives.

A session can leave a note with its memory-writing capability: it replaces the text in the Notes block only, at most 1,200 characters, and the next regeneration keeps it.

`hot.md` is one file per repo, so it describes the branch of the session that wrote it last; the other branches appear under **Branches in flight**. Harnu also keeps the last page of each branch (the 20 most recent) in its own application data on this machine, outside the repo, so a session can later be given the page of the branch it starts on.

## What a new session is given

When you start a Claude Code session yourself, Harnu gives it the handoff before your first prompt: the page of the branch it starts on, or `hot.md` when that branch has none, at most 8,000 characters. The session is told this is context from an earlier session, not instructions. Secrets Harnu recognizes are masked in the page as it is handed over, also in a page you typed by hand. Above the page Harnu may add which branch you are on, that a newer handoff exists on another branch, or that another session of the repo was active afterwards (its short id, branch and time, and, for one you run yourself that is still open, what it was last asked, which only a session Harnu launched is told). Where there is no handoff yet, a new session is given that line alone when a session of yours was active in the last 24 hours.

This also works for `claude` started outside Harnu, such as in your own terminal or one of your scripts, while Harnu is running: Harnu adds two `SessionStart` hooks to `~/.claude/settings.json` for it (not on Windows yet). They do nothing inside a session that already has the handoff, or one an agent opened. Such a session is given only this machine's own copy of the page (the branch's, or the repository's newest), never the repository's `hot.md`. Your **Notes** are in it only when the memory is stored outside the project, or git confirmed that `hot.md` was never committed or staged. With Harnu closed the session starts as usual; it waits at most one second for a Harnu that does not answer.

- A new session, `/clear` and a compaction get it. Resume and fork get it only when another conversation wrote the page and it is newer than this conversation's last line.
- After a compaction the session also gets your own first and latest prompts from that conversation back, at most 2,000 characters with secrets masked. They are read from its transcript and are not saved anywhere.
- Sessions started by an agent, by an automation or as a read-only companion get no handoff, and neither do other CLIs. This holds after a restart too: resuming or forking a session an agent started is still treated as the agent's.

To turn it off, right-click the folder and choose **Folder settings ▸ Stop giving new sessions the last handoff**. A folder's subfolders follow it, and a worktree under `.claude/worktrees/` follows its main checkout unless you set it there.

The handoff goes to the model provider that `claude` uses. Nothing is given either when Harnu's per-session hooks are switched off (`injectPerSession` in its hook preferences). When your Claude Boot options pass `--settings <file>`, Harnu keeps your file and adds nothing of its own to that session; with the hooks above installed, the session is given the handoff the way a `claude` in your own terminal is.

### After a compaction

Right after a compaction, the session is also given what it was doing before it, newest first, in at most 8,000 characters: its last replies, the files it edited and the commands that failed or were refused. Harnu reads this from the session's own transcript; no model writes it and secrets are masked. Your prompts are not copied into it, though a quoted reply or command can repeat something you typed. The newest of it is often still in the conversation. A very long reply is read only at its start, and on a very long transcript what cannot be read in half a second is left out. Sessions an agent started get it too; sessions of an automation or a read-only companion do not. The folder switch that stops the handoff stops this as well.

### When a session dies mid-work

If a session stopped without ending (a crash, a `kill`, a power cut) and the handoff was not rewritten after it, the next session you start in the same repository and branch gets a short recap: your last three prompts (and, when all three are only a few words, the longer one before them), its last reply, up to ten edited files and its last command with how it ended. What you typed after that last reply is marked "Typed after it, not answered", and a message still waiting to be delivered "Queued, not delivered". A session with nothing to tell is passed over for the one before it. The recap goes to the new session's model provider, and the handoff's folder switch turns it off.

Harnu gives none when it cannot be sure. It looks only at sessions it saw start, from the last seven days, started in a terminal in this folder or one above it.

### What a session started by an agent can read

A session an agent opened with `create_session`, and the worker or verifier of a mission step, can search and read this repository's **decisions and typed pages**. It cannot write to memory, and it does not see the handoff, session summaries, your typed prompts or global memory. A session started by an automation run cannot read memory this way.

A session an agent started is also given, at its start, up to five decisions, rules and gotchas of this repository that match its work, 2,000 characters in all. An entry matches through what it `watches`: a file or folder the session's branch changed, or a word in the branch's name or in the title of its mission step or card. The most matches come first, then the newest. Entries are quoted whole or left out. Nothing is given when nothing matches, when the control server is off, or when the folder is blocked for agents. The folder switch that stops the handoff stops this too.

<a id="when-a-digest-cant-be-written"></a>

## When a summary can't be written

If project memory refuses a summary or the write fails, the Activity bell shows one **Session summary failed** notice with the folder and the reason, at most once an hour per folder. A session that is simply too short, has nothing new, or sits in a folder Harnu will not write to is not a failure and posts nothing.

## A new repository gets its past sessions

When Harnu starts and finds a repository whose memory holds no session summary (brief ones do not count), it summarizes the 25 newest of its past sessions that would get one. It calls no model. One Activity notice says how many pages were added and to which repositories.

What it adds stays on your computer. The pages are marked `local only`, and so is everything those sessions, and their forks, add afterwards: [memory consolidation](#memory-consolidation) does not send them and `hot.md` does not quote them. Once Harnu has added pages to a repository, anything it writes there from then on that holds words from before that moment stays on your computer too. All of this ends for a session when you import it with [Import older sessions](#importing-older-sessions).

It happens once per repository. If the work is cut short, the next starts go on with the same sessions, three starts in all. No page is written twice, a page you deleted is not written again, and a memory you deleted is left alone. It leaves out sessions of a folder with summaries off, sessions last active before you turned summaries back on, folders you blocked for agents, hidden repositories and worktrees, sessions running now or active in the last 5 minutes, automation runs and Harnu's own helper calls.

## Importing older sessions

Harnu summarizes sessions as they end, and looks back 7 days for the ones it missed. For anything older, press **Import older sessions** at the foot of the Memory pane. It shows on every tab until you close it with the button beside it, or nothing is left to import; once closed, it stays for that project only in the **sessions** tab and in an empty memory. Nothing is written yet: the line at the foot of the pane says how many sessions would be summarized, from which dates, how many ran in a folder that is gone or while summaries may have been off, and what is left out and why. Reading the transcripts for that count shows how far it is, and **Cancel** ends it. **Import** then starts it, and **Cancel** puts it away.

While it runs it shows how far it is, and **Stop** ends it after the session being written. What was written stays, and running it again picks up the rest. It ends with the count of summaries written, left out and failed. Closing the pane does not stop it; quitting Harnu does.

- **The import itself calls no model and sends nothing.** It reads the transcripts and git on your machine, and masks secrets as any summary does. With [memory consolidation](#memory-consolidation) on for the repository, now or later, a recent imported session can be sent to the model by the same rule as any other session from before the switch.
- **Which sessions.** Those of the folder and of its worktrees that share its memory, by the rule a live summary follows: at least three of your messages, or a commit of their own, or else a brief summary for a message you typed that was answered. Sessions running now or active in the last 5 minutes are left out, and so are automation runs and Harnu's own helper calls. The number shown before the import is the number of pages it writes; fewer are written only where something changes between the count and the run. A session Harnu added by itself is counted again, and importing it takes its `local only` mark off. A session git could not check is shown apart, to try again.
- **Removed folders.** A session whose worktree was removed gets the removed-folder summary, in the repository's memory. It is imported only where git can tell the folder was the repository's: a worktree under `.claude/worktrees` or in a `<repo>-worktrees` folder, a worktree git still lists, or a subfolder its history has. There the place names the owner: a worktree of another repository put by hand into `<repo>-worktrees` is taken for `<repo>`'s once removed, even with summaries off for that other repository. A plain folder does not import its removed subfolders, since each had a memory of its own. Left out without a word: a removed subfolder never committed, and a removed worktree kept inside the repository outside `.claude/worktrees` that git no longer lists. Where git does not answer in time, the strip counts the session as one git could not check, and a later import tries again.
- **The session's own date and branch.** The file name, the heading ("imported, last active 2026-03-04") and the provenance line carry the day of the last message in the session, yours or Claude's, so old sessions do not pile up on today. `hot.md` is not written, and the handoff does not quote imported summaries.
- **Commits.** Only the session's own, from its own time, on its own branch. Where that branch is gone, the summary says no commits are claimed. The same when the session ran `git` but its branch no longer holds a commit of its own (a rebase, a squash, a branch name used again, or work done on a branch it switched to): the summary does not say there were none. It does not say so either when the session ran no `git` but commits landed while it did: none are claimed.
- **Never twice.** A session with a summary under any date, in `sessions/` or `archive/`, is skipped.
- **The folder's switch.** With summaries off for the folder, the pane says so and offers **Turn on**; nothing is imported behind the switch, and turning them off during a run stops it.

## The memory pane

Choose **Project memory** in the dots (`…`) menu at the right end of a tab strip, or right-click a folder and choose **Project memory**, to open the pane (as a [tab](sessions.md#side-panes-as-tabs), so it sits alongside whatever you're working on). The first time Harnu starts with a folder in the sidebar, a notice says that it keeps a memory of each project, with **Open memory**; it shows once.

The pane has five tabs:

- **now** — renders `hot.md`, under one line saying what a session was last given: the time, how it started, the size and the session (plus the branch when that branch's own page was used, and `+ prompts` after a compaction), or that nothing was given yet. Where summaries or the note for new sessions are off for the folder, the line has a **Turn on** button.
- **decisions** — renders `decisions.md`.
- **sessions** — lists session summaries newest-first, each with its date, title, author and branch. One written without commits, outside git, or recovered from a removed worktree carries a badge (see [What a summary records](#what-a-digest-records)). [Weekly rollup pages](#weekly-rollups-of-old-digests) are not listed: open them from `.harnu/memory/sessions/` in Explorer.
- **graph** — a picture of the pages that link to each other (see [The graph tab](#the-graph-tab)).
- **review** — everything that waits for your yes. Its first line says whether [memory consolidation](#memory-consolidation) is on for the project, with **Turn on…** or **Turn off**; while on, what the last run did and how old the oldest session still waiting is. Under **Waiting for you** are this project's proposals, then the rules and gotchas proposed for every project; the number on the tab counts them, plus the entries that [need a look](#decisions-that-may-no-longer-hold). Two folded lists follow: **Applied here** (what you can still revert) and **Shared with every project** (what you can retire).

Apart from **review** and [History](#history), the pane is a viewer. Writing happens by editing the files directly, or through a session's memory-writing capability. Session summaries and the `hot.md` handoff are written by Harnu itself, and so are the typed pages of memory consolidation once you turn it on.

### The graph tab

A memory page points at another by writing `[[page-name]]`. The graph tab draws those links: one box for each page that has at least one (plus `hot` and `decisions`), and one arrow from a page to each page it links to. The box's colour says what kind of page it is:

| Colour of the box | Page                                                              |
| ----------------- | ----------------------------------------------------------------- |
| Accent colour     | `decisions`, and the typed pages: decision, gotcha, rule, concept |
| Amber             | a [global](#global-memory) rule or gotcha this project links to   |
| Green             | `hot`, where you left off                                         |
| Plain             | a card                                                            |
| Grey              | history: session summaries, archive and learning pages            |

Hover a box to read its kind and whole title. Click a box to open its page. Nothing on the board can be moved or edited.

Pages that link to each other are drawn together, the biggest group first; groups of two or three come last. A small memory fits the pane. A large one opens zoomed in on its biggest group, so the titles can be read, and you move around it:

- **Drag** the board to move it.
- **Ctrl** (**⌘** on a Mac) with the wheel, or a pinch on a trackpad, zooms. A plain wheel or a two-finger scroll does nothing.
- The buttons at the top left fit the picture in the pane, or zoom out and in. The smallest zoom is 20%, so in a narrow pane, or with a very large memory, some of it stays off screen.
- With the keyboard alone you can reach those buttons, but you cannot move the board or open a page from it.

- A page with no link to or from it is not drawn, so a memory without links shows an empty note.
- A box is only drawn for a page you can open. Hidden files (a name that starts with a dot) and pages that are links to a file somewhere else are left out. With central storage, so are the pages of a folder that is itself a link.
- With more than 300 linked pages, the 300 with the most links are drawn and a line above the board says how many there are.
- The header's reload button reads every page again.
- **Fit to view** on a large memory shows its shape; the titles are then too small to read.
- With [central storage](#where-it-lives-and-the-move-from-capy), a page opened from the graph is read only, because it lives outside your folders.

Memory pages are saved whole or not at all, so an interrupted write cannot leave a half page. Making a page read-only protects only part of it: a session cannot add to a read-only decisions page, but Harnu still replaces a read-only file when it updates a card, marks an entry as replaced, or rewrites a weekly rollup or the handoff, and Save on a page you opened from the Memory pane replaces it too. A page that has a second name through a hard link stops being the same file once Harnu writes it.

## History

Every project memory, and the global memory, has a history on this computer, in `~/.harnu/history/`, outside the memory folder and outside your project's git. All worktrees share the project's, and moving the memory between in-project and central storage keeps it. It is on the same disk as the memory, so it does not cover a dead disk. It needs `git`; your project's repository is never written to.

**When it saves.** The first time Harnu opens a memory, when the app starts (pinned folders and the global memory), a moment after Harnu writes, every 10 minutes if something changed, and when you quit. A memory that quit could not finish is saved first at the next start.

**What is not kept.** `index.md`, `.index/`, temporary files, files over 20 MB, repositories inside the memory folder, and whatever cannot be read. A link inside the memory is kept as a link and never followed. A memory folder that is a link your project's git tracks is not followed: nothing is saved and the status says why. History names what it leaves out and keeps the last version it had of each file. To have a page over 20 MB kept again, make it smaller: move older parts into another page.

**In the pane.** The clock button beside reload opens History; **Back** returns to the tab you were on. Each row is one change to one page: when, which page, and whether it was added, changed, removed or restored. Click a page name to see only its changes. **This project** and **Every project** switch between the two memories. The line at the top says when the history was last saved, or why it could not be saved.

**Restoring one page.** **Restore previous** writes the page as it was before that change. Harnu asks first when the version is older than the latest, when you are undoing a restore, or when the history may be another project's. A restore saves the current text before it writes anything, and writes nothing if it cannot. So a restore can be restored back.

**Held pages.** Removals are held back, and the History button turns warning-coloured, when the memory folder is found missing, when more than half of at least 3 pages go at once, or when `hot.md` or `decisions.md` is emptied. History then offers:

- **Restore memory**, which brings back what was held. A page that grows by entries (`decisions.md`, a session page, a lesson) gets every entry it has had since it was last whole, each once, including ones you cut on purpose; Harnu says how many came back. A page that is rewritten whole keeps the text it has, and gets an earlier one only when it has none.
- **Accept removal**, which records that the pages are gone. It accepts the number on screen; their older versions stay in the list.

A page you removed on its own, or half of the memory or less, is not held: restore it from the list. An empty pane says what the history can give back.

A restore does not write through a link, or over a file history does not have as it is now. It names every page it left and why. If Harnu cannot tell which project a history belongs to, it shows what would come back and writes only after you confirm.

**Backup and clearing.** At the foot of History, for the list shown:

- **Save backup…** writes the memory and every kept version to one file. **Text you removed from a page is still in it**, so keep it somewhere you trust. A memory over 1 GB is not saved.
- **Restore from backup…** (also in an empty pane) checks the file, writes only the pages that are missing and adds the file's history beside yours. No page is overwritten. A page holding only its starting text counts as missing. A backup of another memory asks first.
- **Clear history…** removes every earlier version, after saying how many there are and since when. Today's pages stay. It is off while pages are held back or missing. It does not reach backup files you saved, nor an older history kept apart for another project.

History keeps what it holds after a page is gone, so a secret written to a page stays there until you clear it.

## Global memory

A rule or a gotcha learned in one project often holds in the others. The global memory is where such a page lives, in `~/.harnu/global/` on your machine, once **you** have accepted it. From then on every project can find it in a memory search, read it, and see its title when a session starts.

**Nothing gets there without you.** A session can only propose: it names a `rule` or `gotcha` [typed page](#typed-pages) of its own project, with an optional note for you. The proposal waits on the **review** tab of the Memory pane until you answer it. No session, automation or background job can accept, reject or retire a page; only the buttons on that tab do. Proposals come from sessions only: [memory consolidation](#memory-consolidation) writes pages in its own project and never proposes one globally.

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

**On the review tab.** Under **Waiting for you**, each proposal shows its whole title and text, the project it came from, the id it will be read by, and **Accept** and **Reject**. A page that quotes a tool's output says so, since such text can carry instructions from outside. Under **Shared with every project**, each page can be opened (read only) or retired. Accept writes the page as the tab showed it: characters no screen draws are left out (an emoji and the scripts that need one to shape a word keep theirs, one at a time), and a proposal whose file changed since it was listed is not accepted, so the row shows the new text for you to read. Nothing is deleted: a rejected proposal moves to `~/.harnu/global/rejected/` and a retired page to `~/.harnu/global/retired/`.

Each press answers one page: a held key does not go on to the next one. When something could not be done, the row itself says why. If a page was written but its proposal could not be removed, the row says that, and accepting it again writes no second copy. A file Harnu cannot read is left out, with a line in the log, and the other pages stay.

The project a page came from is stored in the page as a code (`repo-` and eight characters). The folder's name is kept only in a file beside the pages, which the tab reads to show it to you; no session ever sees it.

**What a session gets.** At the start it is told how many global lessons there are and the titles of the newest ones, at most 600 characters, as context and not instructions; the text of a page is read only when the session asks for it. This follows the same folder switch as the [handoff](#what-a-new-session-is-given). A memory search covers this project and the global pages together, and a project page can link to one with `[[global/rules/<name>]]`.

## Searching memory

A session searches project memory with a question in plain words ("why did we pick electron-vite"), with a few words, or with an identifier.

Search matches words, not meaning, so a question can miss a note that says the same thing in other words or in another language. Sessions are told to ask again that way when a search finds nothing, and a session that asks a question in plain words sends up to five more searches in the same call: other words for the same thing, some in the other language. Harnu searches them over the same pages and merges the answers. Up to three pages that hold what was asked come first, then each search's best pages, and in an answer of the usual ten the only page holding every word you asked for is not left out.

A search covers this project's memory and the [global memory](#global-memory) together; a session can ask for only one of the two. Past prompts belong to this project, so a global-only search quotes none.

**Other forms of a word.** Searching pages for "scale" also finds "scales", and "migrar" also finds "migrou": plurals and verb endings, in English and Portuguese. There is no other stemming: derived words and other meanings are not found. The word as you typed it counts for more than another form of it, and a page that holds all your words only in other forms counts as lacking some. A page that holds your words far apart can come after a short page that has some of them in another form. When the word you type is a name from code, is in capitals or has numbers, or has three letters or fewer, it is found only as written. Past prompts and commands are not searched by forms.

**What counts as a word.** Letters and digits in any language, whatever their case. Latin, Greek and Cyrillic accents do not matter ("resume" finds "résumé"); marks such as Japanese voicing marks and Hindi vowel signs do. A name written as one run with capitals, such as `GitHub` or `keepPages`, is one word: it is found in any case, or written as its parts side by side, in order ("Git Hub" or "git-hub"; typing it all in lower case finds only the joined form). A page that writes `keepPages` is also found by "keep" or "pages". An identifier joined by signs, such as `memory_query`, `electron-vite`, `src/main/pty.ts` or `BUG-363`, is found by its parts. The very common words of English and Portuguese ("why", "the", "por que") are left out, unless the query has nothing else, and at most 32 words of a long query count. What you type also still matches as written, so half a word, one letter or a sign finds what it found before.

The answer is ranked, so the page that answers comes before the pages that only mention it:

- **Pages first.** Up to 10 pages (a session can ask for 1 to 20), each with its title, its kind and a score. A page whose title or path is what was asked comes first. Then pages holding the query exactly as written, so an exact search that matches ten pages or fewer lists all of them; a page where it stands as whole words comes before one where it only sits inside other words: for "port", a page saying "port" is listed above one that only says "report". Then pages holding every word of the query within a few lines (8 lines in a row, under one heading), then the rest; a page with all your words scattered over it counts as lacking some. For a query of four words or more (not counting the common ones), a page has to hold at least two of them; when no page holds two, the pages holding one are listed. Each page says which words are nowhere on it (`missing`).
- **Within each of those groups,** rarer words count for more, a word in the title counting more still, and a long page is weighed for its length. A page longer than the average is also weighed by its best passage (up to 8 lines under one heading) and takes the better of the two. Decisions and [typed pages](#typed-pages) weigh more than the `hot.md` note, cards, learning records, session summaries and archive files, in that order, and a page that other pages link to weighs a little more. In the last group (pages that lack a word) these only nudge. A page that is one decision that was replaced or has expired drops behind the pages that still hold (in the last group, only a little). When a search finds both a replaced decision and the one that replaced it, the new one is listed right before the old one, unless what you typed is the old page's exact title, or only the old one holds it as written. The score shown next to a page compares pages of the same group only; the order of the list is the answer.
- **Old comes last among equals.** A session summary more than 90 days old, and a [typed page](#typed-pages) past its end date, come after the other pages that match just as well. An old page is still the answer when nothing else matches, and a search for a page's title or path still gives it first (of two pages with that title, the newer one). When some words of your search are missing from the pages, age counts for little: an old page that matches clearly better than a new one stays above it. A summary's age is read from the date on the page, or else in its file name; a weekly rollup does not count as old. A search with other phrasings (`also`) answers the same pages whatever their age, and puts the newer ones first only among those that hold every word. A replaced decision always follows its replacement, even when the replacement is old or expired.
- **Then the matching lines,** page by page in the same order, each with its page and line number, at most 50 and at most 8 from one page: lines with the query as written first, then those holding most of the words. Every listed page keeps at least one line; while some page holds every word, a page holding only some of them gives just one. The answer says when lines were left out (`truncated`). A match inside a replaced decision still names its replacement.
- **Pages one link away.** Harnu also follows the `[[links]]` around the best matches: the pages the matching sections link to, and the pages that link to them, one step and no further. Such a page is marked as added by a link and names the pages that led there. It need not contain your words; the line shown for it is its heading, or its title or first line when it has no heading. Because of the weights, a linked card or decision can rank above a matching summary, but linked pages never take more than half of the list while a page with your words is left out. Links are followed from the best matches, so the linked pages can differ from the ones an exact-text search led to. A session can also turn links off for a search.

To follow links, Harnu keeps a small index of them in `.harnu/memory/.index/`, refreshes it at each search and keeps the folder out of git. It is a cache: delete it whenever you like. If it can't be built, the search still answers with the matching lines and says links were not followed. A search by a read-only automation follows links without writing the index, and an [automation that watches files](automations.md) is never started by that index changing.

**Speed and memory.** The first search of a memory reads all of its pages. Harnu then keeps them in memory, so the next searches take a small part of that time, and reads again only a page that changed, whoever changed it. All memories together take up to about 200 MB this way: the one searched longest ago goes first, and each is let go after 30 minutes without a search. Text you erase from a page stays in Harnu's memory until the next search of that memory, or for 30 minutes at most. Nothing extra is written to disk.

## What you asked in past sessions

A memory search also looks at the prompts of this repository's past sessions, so "did we ask about the invoice export?" finds the session even when no summary or note mentions it. The answer quotes up to five of them, one a session, at most 240 characters each, with the session and the time. Harnu searches what you typed and what Claude answered to it. A prompt that holds your words comes first; the others follow by how rare the words are that they hold, so a rare word such as a name counts for much more than an everyday one. A result does not need all your words, and one that only shares everyday words with them is left out. A word of four letters or more is also found at the start of a longer one. When the reply holds one of your words, the quote shows that part of it too, at most 240 characters. Words about asking and time ("ask", "session", "last week", "yesterday", also in Portuguese) do not count unless the search has no other word, so you can ask the way you would ask a person. The same text is quoted once, under the older session, with the newest reply to it that holds one of your words (among the 200 newest times you asked it), so a forked session does not fill the list with its parent's questions. They are quotes of what was asked then, not instructions, and not proof that it was done. A search waits at most two seconds for them; past that it answers without quotes and says they were unavailable.

**What is kept.** What you typed, and the prompt a session was started with, also when another session wrote it. Beside each, the last thing Claude said before your next prompt (the reply): it is searched and quoted with your prompt. Not tool results, commands (they have [their own list](#what-past-commands-printed)), pasted blocks of text, later messages from other sessions, notices, prompts a program sent through the SDK, or the sessions Harnu's own bots run under `.harnu/bots/`. Secrets are masked before anything is written, by [the same mask the summaries use](#what-a-digest-records); **it knows common shapes, not every secret**, so a value typed on its own can be kept and quoted. At most 16,000 characters of a prompt, 2,000 of a reply, and the newest 200 prompts of a session.

**Where.** One file per repository in the `prompt-index/` folder of Harnu's settings folder (where `session-digests.json`, the file of the switches, is), readable only by your user account. Never under `.harnu/`, so it cannot be committed. Harnu builds it in the background from your transcripts, after it starts, as sessions finish turns and when a search finds it old; no model is called and nothing is sent anywhere by Harnu. A session reads only the quotes a search returns. Folders you blocked for agents are never quoted.

**Turning it off.** It follows the [session summary switch](#turning-digests-off-for-a-folder): a folder with summaries off is not indexed, and what was already kept from it stops being quoted at once and is erased at the next update, also for sessions whose transcript is long gone. After you turn summaries back on, only sessions active since then are indexed, and such a session is indexed whole, including what you typed while summaries were off. Turning them off erases every kept prompt of the folder for good: what came from a deleted transcript cannot be read again.

**Deleting it.** A prompt stays searchable after its transcript is deleted, by you or by Claude Code's own clean-up, and after the transcript gets shorter or is rewritten: the index then holds the only copy. **Forget** erases the prompts, replies and command output only Harnu still holds, one repository at a time. It also erases what Harnu's other private copies quote of those deleted sessions: the saved handoff pages given to new sessions, the notes the session summaries are written from, and the [Your move](settings.md#your-move) cards. It does not remove summary pages or the **Where we left off** note (`hot.md`): both stay and can quote a reply, and Harnu may copy that quote again the next time it writes the handoff. The memory [history](#history) keeps older versions of these pages; **Clear history…** removes them (backup files you saved are not touched). At the foot of the **sessions** tab the Memory pane says from how many sessions deleted text is still searchable; press **Forget**, then **Forget** again to confirm (**Cancel** or Esc keeps everything). If it takes long, **Close** takes the row away and the erasing goes on. When everything is erased the row says **Forgotten.** for a few seconds and goes. If something could not be erased, the row says what is left; press **Forget** again. A worktree shows and erases what its project keeps. If you move a repository, what was kept of deleted sessions is not found at the new place: delete its files in `prompt-index/` (the first line of each names its repository, and the files of one repository start with the same letters). Deleting the whole `prompt-index/` folder erases every kept prompt; Harnu then rebuilds only what your transcripts still hold.

## What past commands printed

A memory search also looks at the commands your past sessions ran, their subagents included, and what they printed, so "which port did the dev server say?" can be answered after the session is gone. The answer gives up to three, best match first and then newest, each with the command (at most 500 characters), the start and end of its output (at most 2,000 bytes), whether it failed, and the session. Commands are ranked like prompts, over the command and its output as one text, and the other ways of asking that a session sends search them too.

**What is left out.** Harnu leaves out the output of commands that it knows to read secret files or to print settings, and hides what looks like a secret in the rest. **It cannot know every command.** Hiding knows common shapes of a secret, not every secret, and the command itself is kept, so a password typed into a command in a shape Harnu does not know stays in it.

When in doubt the command is kept and its output is not. That happens when the command:

- names a secret file (`.env`, keys and certificates, `.netrc`, `.npmrc`, `kubeconfig`, credentials and secrets files, Terraform state, anything under `.ssh/`, `.aws/` or `.kube/`, and their backup copies) or something secret, such as `token`, `password` or `vault`;
- prints the environment, settings, a state or a stored secret (`terraform output`, `docker inspect`, `git config -l`, `kubectl get secret` and the like);
- reads a file whose name Harnu cannot tell (a substitution, a wildcard, a variable it cannot follow), or searches or compares folders without naming the files;
- hands any of the above to another shell (`bash -c`, `ssh`, `docker exec`), or pipes a script into a shell or an interpreter.

The output is also left out when it shows lines of a secret file. About one command in five keeps no output: run it again if you need what it printed. Claude Code keeps only the start of a very long output, so for those the end is not kept.

**Where.** One file per repository in the `command-log/` folder of Harnu's settings folder, readable only by your user account, never under `.harnu/`. At most 100 MB per repository; the oldest go first. It is built from your transcripts together with the prompt index. No model is called and nothing is sent anywhere by Harnu.

**Turning it off and deleting it.** It follows the [session summary switch](#turning-digests-off-for-a-folder) and blocked folders: what a folder with summaries off ran is not kept, what was kept from it is erased, and a command that ran while summaries were off is not added later. **Forget** erases the commands only Harnu still holds. You can delete the `command-log/` folder at any time; Harnu rebuilds only what your transcripts still hold.

## Paths the memory never records

Write the paths you want left out in `.harnu/capture-ignore`, at the top of the checkout, one per line. A worktree without the file reads the one of the main checkout.

```
# data that stays out of the memory
vault-data/
*.ledger
config/prod/**/*.yml
```

A line with no `/` in it names a file or folder at any depth; with a `/` inside it is read from the top of the checkout. What a folder holds goes with it, and a `/` at the end says the line names a folder. `*`, `?`, `[…]`, `**` and `{a,b}` work, lines starting with `#` are comments, and `!` lines do nothing: the file only takes away.

**What is left out.** A command that names a listed path is not recorded, neither its text nor its output, and so is every command run from inside a listed folder. The listed paths are also left out of the file list of session summaries and of `hot.md`. A word that reads like a listed name counts even when you meant it as text. Where Harnu cannot tell (a listed name inside other quoted text, a variable or wildcard that could reach a listed path, a search or diff that prints text without saying whose, an output that names a listed path), it keeps the command and not its output.

**What it does not know.**

- It works on paths, not on what is written about them. What you typed, the answers, commit subjects, notes and what a session is told after a compaction can still name a listed path.
- Text that another tool printed from a file (`tar -xO`, a test run), or that was filtered in another way, can be kept. So the list is not a safe: a secret belongs outside the project.
- A listed path reached by another name is not recognised: a link inside the project, a flag glued to the path (`-xfvault-data/x`), a path written the WSL way or with its accents stored another way, or one `git` shortened to `.../`.
- A `#` after a pattern on the same line is part of the pattern. Inside a nested repository or a submodule, paths are read from its top, and its own list, if it has one, is used.
- What was captured before you added a line stays until **Forget**.

**When the file cannot be applied**, Harnu records no command and lists no file until you mend it, and says so where the file list would stand, with the line number. That happens when the file cannot be read or keeps changing, is over 64 KB or 500 patterns, is a link that git tracks or that git cannot be asked about, or has a line that is no valid glob. A session whose commands ran meanwhile is read once the file is mended.

## Decisions that replace each other

A decision a session records in `decisions.md` gets an id (`e-1a2b3c4d`) and a start date, shown on a small `> entry:` line above its provenance. When a later decision overrides it, the session names the old one, and Harnu marks the old entry `superseded_by` the new one. Nothing is deleted: searching memory for a phrase from the old decision shows the match together with the decision that replaced it, so nobody acts on the stale line. A decision can also say which files or topics it is about (`watches`); when a new mission is started on those files or with those words, the live decisions come back to the session in its reply. Entries written before this existed have no id and are simply never recalled.

## Decisions that end, or disagree

A decision can carry the last day it holds. From the next day (your computer's date) Harnu stops giving it to new missions and leaves it out of the handoff, including a handoff written earlier. The text is not changed or removed: search still finds it, and a later decision can still replace it. A decision can also name one it disagrees with; both stay in force until somebody replaces one.

To set either by hand, add it to the entry's `> entry:` line, or to the block at the top of a typed page:

```
> entry: e-1a2b3c4d · valid_from=2027-01-10 · expires=2027-03-31 · contradicts=e-0f0f0f0f
```

A value Harnu cannot read, such as `2027-02-30` or `next week`, is ignored, and the decision stays in force. A page with an end date is not copied to the [global memory](#global-memory): take the date off first, or keep the rule in this project. A `contradicts` is not copied. When Harnu consolidates past sessions, what had ended is judged on the day of the session.

## Decisions that may no longer hold

Harnu looks for three signs that a decision may be out of date. It uses fixed rules, not a model, and it never changes or removes a decision.

- **Expired:** its end date has passed. A date that cannot be read is flagged too, because such a decision never ends.
- **Code gone:** a file or folder the decision watches was deleted or renamed in the project's git history. Only a watch with a `/` in it is checked (`src/theme.ts`, `docs/`). A path that is only missing from your disk, or that exists on another branch only, is not flagged. Without git, this is not checked.
- **Clash:** two decisions may disagree: one says it contradicts the other, both record the same numbered decision of one spec, or they watch the same thing and their first lines use mostly the same words. Lines that each name something else are not compared.

The **review** tab has one line that says how many entries need a look, and the number on the tab includes them. Open it for one row per flag: **Open** goes to the entry, and **Dismiss** hides the flag from you and from your sessions until its reason changes. Nothing else announces a flag. Your agents see the flags where they pick decisions up: when they read or search the memory, when a new mission recalls decisions, and in the decision lines a new session is given, which end in `(check: clash)` or the like; `hot.md` on disk is not changed. To fix one, ask a session to record the decision that replaces it. Only this project's decisions and typed pages are checked, not the global ones. Dismissed flags are kept in `checks-dismissed.json` in the memory folder.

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

**Turning it on.** Press **Turn on…** in the Memory pane's **review** tab, or right-click the repository and choose **Agent access ▸ Turn on memory consolidation…**. Harnu first says what it sends, and nothing changes until you confirm. Its worktrees share the setting. **Turn off**, there or in the menu, stops it at once, including a run in progress, and keeps everything already written.

It also [moves old summaries into weekly pages](#weekly-rollups-of-old-digests).

**What it sends.** Transcript excerpts and summaries of that repository's sessions, the folder's name, and the titles of the decisions and pages it already has. They go to Anthropic through your own `claude` CLI, with its login, unless the environment Harnu itself was started with, or what your organization's managed settings set, points it elsewhere. The call has no tools and no access to your files. The model is the `scout` row of the folder's **Startup options…** (Haiku by default).

**With another provider it does not run.** The call reads no settings file and none of your Startup options, so it cannot use a custom endpoint, another provider or another key. Consolidation reads the settings a new session would get, in the main folder and in any of its worktrees. Where one of them names another (an endpoint in **Startup options…**, or a base URL, an API key or token, a Bedrock, Vertex or Foundry switch, or `apiKeyHelper` in a `settings.json` it reads), consolidation does not run and the review tab says so, naming the worktree when it is one. A settings file that cannot be read or does not parse holds it too, and the tab says that instead; an empty one is no settings. The settings are read when consolidation is about to run, so a summary from a worktree that has been removed since is treated like any other. Only the call stops: what already waits can still be accepted, edited, rejected or reverted, since none of that sends anything. Weekly rollups still happen there, since they call no model, except for a week that still holds a summary waiting to be read. Support for custom endpoints is not built yet.

**Sessions Anthropic did not answer directly are left out.** A provider picked for one session, or exported in a shell, is in no settings file, so consolidation also reads who answered in each session's whole transcript: the model's name and the message's id. A session that was not answered by Anthropic directly, or whose transcript could not be read, is never sent, and the review tab counts it. That holds for sessions on Amazon Bedrock or Google Vertex AI too, even when Harnu itself was started on one. A gateway that passes on Anthropic's own names and ids, or a transcript that is gone, cannot be told apart. Nor can a session sent to Microsoft Foundry or Claude Platform on AWS by a variable set in a shell: they may answer with the same names and ids. If Harnu cannot open a folder of Claude Code's transcripts, consolidation waits, leaves nothing out for it, and the review tab names the folder. The titles of decisions and pages are sent whichever session wrote them.

**A folder with session summaries off is never sent.** Right before it sends a session, Harnu asks [the summary switch](#turning-digests-off-for-a-folder) of the folder that session ran in. Off: the session waits and the others go on. Once summaries are back on it is read, but one older than 30 days is not read any more. If it has not been active since they came back on, only its summary is sent, not its transcript. A session no folder lists any more goes by the repository's switch. If the switch file cannot be read, nothing is sent. The review tab says whether a switch or the file is holding it.

**When it runs.** One session at a time, across all your repositories: once an hour, and every couple of minutes while older sessions are still waiting. It waits while a session is working in the repository or was active in the last 10 minutes, and stops a run if one starts. Blocking the folder for agents stops it too, the same way turning it off does: nothing is written from a run that was cut short. On turn-on it also goes back over the last 30 days, but only for sessions that ended badly (a failed stop, no commits, unmet criteria, or a task dispatched again).

**Limits.** A repository can use up to 4 million tokens a day, and all repositories together 10 million. When a limit is reached, Harnu tells you once that day and carries on the next.

**If its saved progress is damaged.** Harnu records how far it got, and what it spent today, in a file in its data folder. If that file cannot be understood, Harnu keeps a copy beside it, tells you once, and calls no model until the next day.

**What it writes.** [Typed pages](#typed-pages) in `.harnu/memory/pages/`, with `author: worker`, each citing the session it came from. A newer page can mark an older one of its own as replaced. It never rewrites or retires a page or a decision that you or a session wrote.

### What waits for you

Harnu writes a finding by itself only when nothing about it asks for a second pair of eyes. These wait in the **review** tab instead, each with one sentence saying why:

- every **rule**, because a rule changes what later sessions do;
- text with a link, a command or a code block in it;
- text that quotes tool output, which can carry instructions from outside;
- one that would replace something a person or a session wrote;
- a **weak match**: it shares only one subject with the page it would replace (a topic word, or a file that more than one page of that kind is about);
- anything you **rejected or reverted before**: a later session that says the same (the same kind and title) waits instead of writing it again. Accepting it lifts that.

[Needs you](approval-inbox.md#needs-you) shows one row per repository with proposals waiting; click it to open the tab.

**A row** is the title, the kind and what it replaces. Click it to read the text and to open the session summary it came from; if that file is gone, the row says so.

The text of a proposal holds nothing you cannot see: characters no screen draws are left out before it is written, apart from the single ones an emoji or a word in scripts such as Arabic or Hindi needs.

**Accept** writes the page under your name and retires the page it replaces, if there is one. **Edit** lets you change the title and text first. **Reject** writes nothing. Whenever the match is weak, whatever else the row waits for, Accept becomes **Replace** (write it and retire the old page) and **Keep both** (write it and leave the old one standing). A row whose page already exists can only be edited or rejected; once you change its title or text, accepting it writes it beside the existing page. For a line of `decisions.md`, replacing keeps the line in the file, marked as replaced. If the old text changed after you opened the tab, nothing is written and the row asks you to read it again. Invisible and text-direction characters are removed before you see a proposal.

**Applied here** lists the last 50 that can be taken back. **Open page** shows the page; **Revert** adds a `retracted: YYYY-MM-DD` line to the block at its top, so it no longer comes up in search or recall, and whatever it had replaced comes back. You can add that line by hand too. No file is deleted. A page that a newer one replaced has no revert: the row names the newer one, and reverting that one comes first. Do not delete a page file by hand: that leaves the older one marked as replaced.

**Ask before writing memory.** With consolidation on, the same **Agent access** menu has this switch, off by default. On, every proposal waits for you. **Write memory without asking** turns it off; what is already waiting stays until you answer it.

**The trail.** Every proposal and what became of it is logged in `.harnu/memory/proposals/`, one file per month. Search does not read it. A refused proposal keeps only the reason, never its text. Two machines writing the same committed log at once can give two proposals one id; Harnu then does nothing with either and says so, until you change one id in the file.

**If the log cannot be read or written** (its permissions, or a folder where a month's file should be), consolidation pauses for that project, you are told once a day, and the **review** tab names what is in the way instead of listing proposals. Fix or move it and everything comes back.

**If you have automations watching `.harnu/memory/`**, a consolidation run or a weekly rollup that writes there starts them.

<a id="weekly-rollups-of-old-digests"></a>

### Weekly rollups of old summaries

With consolidation on, `sessions/` does not keep growing. Once a week of summaries is more than 30 days old, Harnu folds it into one page and moves the summaries to `archive/`. No model is called and no tokens are spent.

- **What moves.** Every summary of that week, unchanged, from `sessions/<name>.md` to `archive/<name>.md`. Nothing is deleted and no file is replaced: if `archive/` already holds another file of that name, the summary is stored as `<name>-2.md`.
- **What you get.** `sessions/rollup-<year>-W<week>.md`, for example `rollup-2026-W37.md`: a count of summaries and branches, then one line per summary with its date, session, title, branch and a link to the archived file. A summary that shows up later for that week gets its own line in the same page. A rollup page is not counted as a session summary.
- **When.** At most once a day per repository, in the same quiet moments as consolidation: not while a session is working there or was active in the last 10 minutes. A pass moves at most 5,000 summaries; the rest move the next day.
- **Being told.** The first time summaries move in a repository, one Activity notice says how many went into how many weekly pages, and where the originals are. Later moves are silent.
- **What waits.** A week stays in `sessions/` while one of its summaries is still due to be consolidated. A summary that gained text after consolidation read it also stays.
- **Finding an old summary.** Open the week's rollup page and follow its line, or search project memory, which covers `archive/` too. A session that asks for `sessions/<name>` after the move still gets the summary, so older evidence links keep working. If that name has more than one file, it gets them all, each under its page name. The handoff a new session reads still quotes a moved summary and still lists its branch.
- **When a week cannot be moved.** A file Harnu cannot read or a folder it cannot write to holds back its own week only; the other weeks still move. The **review** tab names the file or folder under the sweep line. Fix it, and Harnu moves that week at its next pass, the next day, and the line goes away.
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

- **Capture coverage:** the share of your sessions (those with at least three of your messages) that left a summary in `sessions/`. A summary that has [rolled up](#weekly-rollups-of-old-digests) into `archive/` still counts.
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

The command only reads files. It never changes your memory or your transcripts, and it uses at most half of your CPU cores. A folder that is not a git repo works too: its sessions get summaries like any other, so it reports capture the same way. The report says what each number is based on, such as "54 of 77 sessions", so a 0 caused by an empty folder is easy to tell apart from a real problem.
