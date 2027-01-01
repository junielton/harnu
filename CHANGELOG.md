# Changelog

All notable changes to Harnu are recorded here, newest first. Format follows
[Keep a Changelog](https://keepachangelog.com/); each entry is grouped under a
`## YYYY-MM-DD` date with `### Added` / `### Changed` / `### Fixed` sections.

> **This file is mandatory.** Every feature or fix must add a dated entry here in
> the same change — see the "Changelog is mandatory" contract in `CLAUDE.md`.
>
> Ids such as `T212` or `BUG-64` refer to the maintainer's internal board, and links
> to `docs/specs/…` mockups point to files kept out of the public repository.

## 2027-01-01

### Added

- **Experimental: a Codex session an agent or an automation starts runs in auto mode.** It works in its folder without the network, whatever your Codex settings say, and a model answers when it wants more, so it no longer stops to wait for you. The model can allow something you would not have, and what it refuses stays refused. A saved **Read only** still holds, and there you answer. If no model can answer, you do, and the row and Activity say so: from the first request on when Codex says it as the session starts, otherwise from the next turn on. A conversation you open yourself in such a session asks you, and so does the session once you open it again, also after a restart of Harnu. One you start with a click works in its folder without the network as well, but asks you: a card's **Dispatch** button, or the row of an agent's session that never started. So does one that started only after the agent's request had ended.

### Changed

- **Experimental: Harnu takes far less room in a Codex session.** It added about 43,500 tokens to every request, which filled the conversation and used your plan. Now it adds about 1,200 to 1,700 in a session you start, and less in one an agent starts. Codex gets a short text and reads the rest in topics when it needs them, without asking you; no verb is lost. A conversation from before keeps the long text until Codex compacts it, and a model Codex does not know, such as a local one, still gets the definition of every verb in each request.
- **Experimental: on Windows, Harnu now says that Codex CLI does not run there yet.** A session could never start: it failed after some seconds without a clear reason. Settings → Clients gives the reason and its switch stays off there, an agent or a card that asks for Codex is told the same, and Harnu no longer runs `codex` on Windows at all. macOS and Linux are unchanged.
- **Experimental: the System Monitor names Codex when its work holds Harnu up.** A stall while Harnu handles what Codex sends, reads its session list or prepares a launch now reads `adapter:codex` and the job. Work that goes on after Harnu waited for an answer can still read as a function or have no name.

### Fixed

- **Experimental: a file your Codex permission profile hides stays hidden in every session Harnu opens.** If your Codex settings name a profile that lists what may be read, or hides files with `deny`, a session in Ask or Read only, or one an agent started, could read those files anyway. Now your profile counts in all of them, also in a copy and when you open one again, and it gives them nothing beyond their own limits. With a list, Codex runs nothing in a conversation from `/new` or `/clear` in a Read only session or one an agent started: use **New session**. If Harnu cannot tell what your profile hides, the session does not start and says why. In one rare case a conversation from `/new` or `/clear` has everything your profile allows when you open it again, also one from a Read only session, and so does a `/fork` made in an Ask session or an agent's before you named the profile: when Harnu could not write its note of the limits, for example on a full disk, before you quit it. Activity says when a note could not be written, and hidden files stay hidden.
- **Experimental: a Codex session's row stays in place when Codex refuses a `/fork`.** The row went to the copy Codex had just thrown away.
- **New session no longer hands you a session an agent is starting.** If an agent's session had failed to start, or was still starting, the button opened that one: it ran the agent's prompt and your own choices were lost.
- **Experimental: a Codex session in Ask no longer comes back with full access after a message in a copy.** If you sent a message in a conversation from `/fork`, or in one from `/new` while Harnu had lost its connection, and your Codex settings changed to full access before you opened it again, it opened with full access.
- **A session you started stays yours when a click in a walk or a comment on a page wakes it, also after a restart of Harnu.** Harnu then took it for one an agent had started, so other sessions could message it, and a Codex session could get other verbs. So does a conversation of yours that you open with `/resume` in the terminal of a Codex session an agent started.
- **Experimental: a Codex session you open again keeps its token count after a lost connection.** If Harnu lost its connection to Codex before your first message, the footer showed no count for that turn, though nothing had been missed.
- **Experimental: a Codex edit that also renames a Windows file is readable in Needs you.** The opened row showed `\u{D}` at the end of every line; now it says once that the lines end the Windows way, as for an edit without a rename.
- **Promoting a session no longer drops your other orchestrators when Harnu cannot read its list of them.** If that file was damaged or unreadable, the next promote wrote a new list with only that session in it, and every other orchestrator could edit files again without a word. Now Harnu leaves the file as it is, refuses to promote or demote, and says which file it is and why. A new session in a folder that starts them as Orchestrator still starts, and Activity says that it is not guarded.
- **Experimental: a message waits while a subagent of a Codex session asks for your approval, however often the connection was lost.** After Harnu had lost its connection to Codex twice, it no longer saw the open request and sent the message.
- **Experimental: after a lost connection, a Codex row goes to the conversation that runs.** When Codex could not say at once when that turn began, the row could go to one whose turn was over and stay there.
- **Experimental: Settings → Client config shows two Codex switches as they are.** **Notifications** and **Check for updates** are on in Codex unless you turn them off, and Harnu showed them off.
- **Experimental: the Posture option of Codex says what counts for an agent's session.** Only a saved **Read only** does. The hint named a saved Bypass alone, so a saved Ask looked as if you would be asked there.
- **Experimental: a read-only Codex session says when Harnu can no longer limit it.** After Harnu gave up connecting to it, its row said only that it may have written files before. It now also says that the next conversation in its terminal can.
- **Experimental: the System Monitor names Codex when starting its server holds Harnu up.** Only the last, short step of a launch had the name `adapter:codex.launch`. The start of the server and the message that opens the conversation have it too now.
- **Experimental: a client that does not run on your system has a line above it in the client menu.** It looked like the last entry of **Installed** or **Not installed**.
- **Experimental: an agent that cannot reach a Codex session passes on the right way back.** After `/fork` or `/resume` in its terminal the hint sent you to **Restart session**, which opened the other conversation. It now goes by where the terminal was when you quit.
- **Experimental: a message also waits when a subagent of a Codex session asks for your approval just as Harnu looks at it.** Harnu could take Codex's older answer for the newer one, and the message went out while the request was open.
- **Experimental: a Codex row follows the next turn of a conversation Harnu could not place after a lost connection.** When Codex never said when its running turn began, the row moved only with the second turn after that.

## 2026-12-31

### Added

- **Experimental: Codex sessions have startup options.** Settings → Startup, a folder's **Startup options…** and the New session dialog now offer a model, an effort, a posture (Ask, Read only or Bypass) and **Normal screen**, which keeps the terminal's scrollback. A conversation you open again keeps the model, effort and posture it had, also when you never sent it a message and after a restart of Harnu. An **Ask** session is the exception when your Codex settings name a permission profile of your own or a read-only sandbox: opened again it can then do more, or less, than before. One without a message opens Read only when Harnu does not know what it was started with, and so does any other while Harnu cannot read its notes of them; a notice in Activity says so. If Harnu could not write such a note, the session does not come back with the full access of your Codex settings, and Activity tells you. The New session dialog and the startup options say so in yellow when a session would start with Bypass. Beside Read only they say that a command you once answered with "don't ask again" in Codex still runs outside that limit. A saved Bypass is not used for a session that an agent starts.
- **Experimental: see your Codex settings in Settings → Client config.** Harnu shows 16 keys of Codex's `config.toml`, among them the model, the sandbox and the approval policy, and no other key, because those can hold tokens. The page is read only: Codex's own way of saving can change line endings and remove comments, so Harnu does not use it.
- **Experimental: turn Codex CLI on in Settings → Clients.** Codex is now listed there while it is off, with its installed version and a switch. Once another experimental client is on, it is also in the client menu of the New session dialog. It stays off until you turn it on and restart Harnu.
- **Experimental: an agent, a manifest or a roadmap card can start a Codex session**, also for a mission step. A session for a step gets only that step's verbs and can read the messages sent to it, and Codex asks you in its terminal before it uses one.
- **Experimental: Harnu says why Codex can't run automations.** Creating an automation on Codex CLI, or moving one there, is refused with the reason and nothing is saved: Codex has no exact list of read-only tools, and automations that make changes run on Claude Code only. While Codex is on, the Automations screen says so too.
- **Experimental: a Codex session can be an orchestrator.** Trust Harnu's hook once in Codex (in a session Harnu started: `/hooks`, PreToolUse, the hook whose command has `harnu-hook.sh`, `t`; Settings → Clients says how) and **Promote to orchestrator** appears on its row. A promoted session is stopped before it patches a file outside `.harnu/`, also with approvals off, and when Harnu does not answer. As with a promoted Claude Code session, only its edit tool is held back: shell commands and tools of MCP servers go on, and Codex still asks you about them as before. Until you trust the hook, the menu item stays hidden and an agent that asks is told why. Harnu never trusts it for you, the hook only denies, and your trust stays when Harnu restarts or updates.
- **Experimental: a session can message a Codex session** that an agent started. While Codex is idle, a one-line notice shows in its conversation at once; while it works or waits for your answer, the notice waits. What you are typing in Codex's terminal stays there and is not sent, and a message never answers a request of Codex. Codex reads the text itself with Harnu's `message_read`, and as a rule asks you first. A Codex session an agent started can use that one Harnu verb and no other; one for a mission step has it beside the verbs of its step.

### Fixed

- **Experimental: a Codex orchestrator keeps its guard when two Codex sessions open at once.** One of them could start without it and patch any file. If Harnu cannot write the guard at all, an orchestrator session you open again has its patches denied.
- **Experimental: the key of a Codex session that an agent started ends with the session, also after you opened it again.** Harnu wrote a second key for it then, which Codex never used and which still opened the messages sent to that session after it ended. Harnu writes none for Codex now, and refuses the ones it made.
- **Experimental: a message to a Codex session is refused with the right reason after `/new` in its terminal**, also once you went back with `/resume`: Harnu cannot tell whether Codex still has the tool that reads it. A message that already waited is no longer sent then either. To get messages again, quit Codex; then choose **Restart session** if you had gone back, or open the first conversation from its own row if you had not. If that row still shows the ended terminal, choose **Restart session** there.
- **Experimental: a message no longer reaches a Codex session in the moment a subagent of it asks for your approval.** Until Harnu knew whose subagent it was, the session still counted as idle.
- **Experimental: Activity gives the true reason when a message to a Codex or Copilot session expires.** After `/new` and `/resume` back in Codex's terminal it said the session had never been idle, and for Copilot it could blame text at the prompt from long before. It now says that the terminal went to another conversation, and blames the prompt only when that held the message back after it was sent.
- **Experimental: when a Codex session works on a mission step without Harnu's verbs, Harnu names the real cause.** It always told you to rename an MCP server named `harnu`, also when **Auto-register in new sessions** or the control server was off, or the folder was blocked for agents.
- **Two sessions promoted to orchestrator at the same moment are both held to it.** One of them could lose its guard while its row still showed the crown.
- Experimental Codex, Copilot and Antigravity sessions: a request that waits in **Needs you** keeps its folder and session name when a new session appears in the list, and after `/new` in Codex. The session no longer shows there a second time as "Needs your input".
- **Experimental: a Codex command that asks for more access says so in Needs you.** With Codex's `exec_permission_approvals` feature on (it is off by default), a command can also ask for the network or for folders to read or write. The row looked like any other command, and **Allow** gave that access without a word. Now the row names it ("Also asks for network access", "Also asks to write to /work/out"), and **Allow** appears only after **Show full call**. If Harnu cannot read all of the access a command or a permission request asks for, there is no Allow and the row sends you to Codex's own terminal. A line break or an extra space in a path is written out, so one folder cannot read as another.
- **Experimental: a Codex command in Needs you says when it may run without Codex's sandbox.** Some commands ask to leave the sandbox and, once allowed, can write anywhere you can and use the network. Codex does not tell Harnu which ones, so the row now says "If you allow it, it may run without Codex CLI's sandbox." The line is left out where Harnu knows the command stays in the sandbox. **Allow** and **Deny** are where they were.
- **Experimental: what a Codex or Copilot session starts in Harnu finds its way back to it.** Your clicks in a walk or a live panel went to the session you had selected instead. Its Your move card and its notices did not open it, a terminal or browser pane did not name it, its mission showed in no dropdown or pill, and it could be put to sleep while it led one. Archiving it left its Your move cards open.
- **Experimental: Harnu says when a Codex session works on a mission step without Harnu's verbs.** That happens when your Codex settings already have an MCP server named `harnu`, or cannot be read. The agent that started it waited for a report that could not come. Now `create_session` answers it (`verbsError`), and the mission's Log and a notice say what to do.
- **Experimental: a mission sees when its Codex or Copilot session went quiet.** A step such a session works on was never said to have stalled, and once Harnu had put the session to sleep, agents could not read that it was asleep.
- **Experimental: a Codex request for more permissions names each folder on its row, and where a link leads.** A link that led out of the project read as a folder inside it, and only the full call named it.
- **Experimental: a Codex request for more permissions says how long Allow lasts.** The row now reads "If you allow it, Codex CLI has this access until the end of the turn."; its Allow looked like the one of a single command.
- **Experimental: one row for a Codex conversation from another folder.** When a new Codex session went on with a conversation listed under another folder (`/resume` in its terminal), the sidebar showed it twice until its next refresh. It now shows once, under its own folder.
- **Experimental: a Codex row keeps its colour tag.** When its terminal went on with another conversation, the tag moved to that one, and the row you had tagged lost it.
- **Experimental: `/new` and then quitting Codex no longer hides the conversation you had.** With nothing said in the new conversation, the row opened that empty one again. It now opens the one you came from.
- **Experimental: Codex CLI is found right after you install it.** Harnu kept saying it could not find it until you restarted Harnu.
- **Experimental: no Codex server stays behind after a crash.** When Harnu crashed or was force-quit, the servers of its Codex sessions went on running. Harnu now writes down each server it starts, and stops the ones left the next time it starts, and nothing else.
- **Experimental, a known limit: Harnu does not see a `/resume` in Codex's terminal while `goals` is turned off in your Codex settings.** The row then keeps the state and the approvals of the conversation you left. If you go to a conversation made outside Harnu, a model can answer its requests in your place, and Harnu shows neither a request nor a warning.
- **Experimental: a saved posture counts from the first second.** A Copilot or Antigravity session that started in the first seconds after Harnu opened ignored the posture in your startup options, Plan included, and said nothing. It now waits until Harnu knows what the client can do. If Harnu cannot find that out, the session does not start and the reason is shown.
- The guides say how to go on after Codex quits: **Restart session** in the row's right-click menu. Clicking the row only shows the ended terminal.
- **Experimental: a card whose client refuses to start is no longer marked In progress.** When Codex does not trust the folder, the card stays where it was, the dead row closes, a worktree made for it is removed, and the reason is shown. While the session starts, the card can't be dispatched a second time. A card refused this way from a manifest is not tried again until you submit it again. An agent that starts a session this way now gets the reason at once.
- **Experimental: a client you turned on is no longer listed a second time as Unmanaged** in Settings → Clients and the client menu.
- Quitting Harnu no longer drops a message that waits for a Copilot session without a word. Activity shows it after the next start.
- A message that waits for a Copilot session no longer goes out after you block its folder. Activity tells you.
- A folder you blocked for agents now also refuses messages to the Copilot sessions in it, and an agent can no longer look up such a session by its id. Until now the block missed sessions of any client other than Claude Code there.
- **Experimental: you answer a Codex session's requests, not a model.** Codex can have a model answer them in your place, and with an OpenAI account it does so by itself unless its settings say otherwise. Such a command ran without a row in Needs you. Now every Codex session Harnu starts, resumes or forks asks you, whatever your Codex settings or a trusted project's say. If settings your organization manages still choose the model, Harnu does not open the session and says why. A conversation you open with `/new`, `/clear` or `/resume` in Codex's terminal asks you too, also when Harnu was reconnecting to Codex at that moment. The exception is a `/resume` with `goals` turned off in your Codex settings: in a conversation made outside Harnu a model can then answer, and Harnu shows neither a request nor a warning. Codex saves this with the conversation, so a `codex exec resume` script on it can have commands refused; the guide says how to undo it.
- **Experimental: the row of a Codex session says when a model answers its requests**, for example after "Approve for me" in Codex's terminal: a warning triangle, with the reason when you point at the row. It goes when you answer again. The row also says when a model may have answered while Harnu could not see, and when Harnu lost its connection to the session for good.
- **Experimental: a read-only Codex session stays read-only after `/new`, `/clear` and `/resume`.** The new conversation took the sandbox of your Codex settings and could write. This is also so for a past read-only conversation you open again or fork. A `/resume` with `goals` turned off in your Codex settings still keeps the conversation's own sandbox, with no warning. If the session is in one that can write, the row warns.
- **Experimental: a message to a Codex session no longer goes to a conversation you left.** If you opened another conversation in Codex's terminal while Harnu was reconnecting to it, messages from other sessions went on into the old one, and the sender was told they were delivered. They now wait. They also wait while a subagent's request from before the lost connection is still open. The same holds when Codex cannot say what its terminal has open: the message waits, and Harnu asks again. Once Harnu finds that you opened another conversation, also with a `/new` you never used, the sender is refused with that reason, and the notice of a message that waited says how to get messages again: quit Codex and choose **Restart session**.
- **Experimental: after a lost connection, a Codex conversation asks you even when Codex cannot say what it is.** If its file was damaged, for example, a model could go on answering there for as long as the lookup failed. Harnu now has such a conversation ask you from its next prompt on, and asks Codex again every few seconds until it can say what is open. If Codex refuses to have you answer, the row warns before your next prompt and Harnu keeps trying; until now it gave up after the second refusal.
- **Experimental: a read-only Codex session no longer looks as if it had been read-only all along when it was not.** A prompt sent in a `/new` while Harnu had lost its connection to Codex runs with your own Codex settings, and can write if they let it. The row now says so, also when those settings never ask, and when Harnu lost its connection for good.
- **Experimental: a folder that a Codex request names by the workspace now shows where it really is.** Such a folder read as inside your project, also when a link there, a `..` or a full path led outside it. The row now shows the folder itself, one line for each folder the session works in. When Harnu can't be certain where it is, the row has no **Allow**.
- **Experimental: one question Codex cannot answer no longer stops Harnu from finding your conversations again.** After a lost connection, a failed lookup of any conversation, even an old one, kept Harnu from setting up all of them, so a model could go on answering in your place. Now each one stands alone, and Harnu asks again about the one that failed. From the failed lookup on the row says "A model may have answered this session's requests, not you."
- **Experimental: a read-only Codex session says what it still lets through.** "Don't ask again" in Codex's terminal saves an answer for a command, and it applies to every later Codex session, read-only ones included: that command runs outside the read-only limit. The hover card and the guide say so.

## 2026-12-30

### Added

- **Experimental: past Codex sessions are in the sidebar.** With the Codex client on, your Codex conversations show under their folder, also the ones you started in your own terminal and after you restart Harnu. Click one to go on with its history on screen. One that is open in a plain terminal can be opened about a minute after you quit it there. After `/new` or `/resume` in Codex the row is the conversation on screen, and the one you left gets its own row, which you can open once that Codex has quit.
- **Experimental: fork a Codex session** from its row's right-click menu. You get a copy with the history; the original stays as it was.
- **Experimental: Codex is told that it runs inside Harnu**, with the same description a Claude Code session gets, after your own `developer_instructions`.
- **Experimental: Codex can use Harnu's agent verbs** in a session you start: open a file beside your work, read project memory, lead a mission and more. As a rule Codex asks you in its terminal before a call; with full access and approvals off (Bypass) it runs the call without asking. A session an automation started never gets the verbs. Each session has a key of its own, which stops working when the session ends. While it runs, the key can be read in some places, such as a conversation you open with `/new` in Codex, which has no verbs itself, or a command with full access; see the agent control page.

### Changed

- **Antigravity CLI (experimental): Harnu does less work with a long list of conversations**, both at start and each time it refreshes the list. A conversation outside the newest 1,000 can take a few minutes to show a new time.
- **Experimental: a queued message to a Copilot CLI session says what it waits for.** When the session is idle but its prompt can't take the notice, the sending session is now told whether the prompt holds unsent text, can't be read, or is busy, instead of just "unknown".
- **Experimental: read-only automations on Copilot CLI run in a Copilot home of Harnu's own.** A folder you trusted in Copilot loads that repository's own hooks and MCP servers, commands included, even in a read-only run. Harnu's runs now use a separate Copilot home where no folder is trusted, so none of those load, and the runs no longer show in the sidebar as sessions to resume. Your Copilot sign-in still applies when it is in the system's credential store.
- **Approval rows say once that a file has Windows line endings.** In an opened Copilot or Codex file edit whose lines all end in CRLF, the row says "Windows line endings (CRLF)" above the text. Text with mixed line endings shows each carriage return as `\u{D}`.
- **Experimental: Harnu never makes Codex trust a folder.** Before, a new Codex session in a folder Codex did not know saved it as trusted without a question. Now Harnu starts no session that could write there, and names the folder in which to run `codex` once and answer its question. Once per repository is enough, for all its worktrees too (a bare repository and a submodule need it per worktree). Trusting only a subfolder of a repository is not enough for the folders below it. With `project_root_markers` in your Codex settings the same holds outside git, and where answering `codex` would not help, Harnu names the entry to add to Codex's `config.toml`. If Codex cannot read its own settings or those of a project you trust, Harnu names the file. Read-only sessions, past conversations and forks open without it.

### Fixed

- **Experimental: Copilot and Antigravity sessions show their state on the right row.** The state dot, the Fleet and a held tool call now follow the session's own row from its first event, before and after the row takes the client's id, and `get_fleet`, missions and parking read the same state.
- **Experimental: a held Copilot or Antigravity tool call now notifies you.** It plays the "needs you" sound and raises a notification, under your notification settings, instead of passing unseen while Needs you is folded.
- **Experimental: queued messages are no longer lost or stuck.** A message stays queued when Harnu's window doesn't answer in time, and one waiting behind another is tried again while the session stays idle.
- **Experimental: Harnu leaves Antigravity's hooks file alone on an `agy` older than 1.5.30.** Those versions read Harnu's "no decision" answer as a refusal, which would have blocked every tool call, in sessions Harnu didn't start too. Harnu installs its group only on 1.5.30 or later, and removes it if you go back to an older one.
- **Experimental: Harnu no longer forgets its Antigravity sessions after a read error.** If the file that lists them can't be read, Harnu keeps it instead of replacing it, and a damaged one is set aside.
- **Experimental: a session that is still starting names its real client to agents** and can be archived. An agent whose Antigravity or Copilot session doesn't confirm in time is told to have you check its terminal for a folder-trust question.
- A `/` command typed in a new Antigravity session no longer starts the "no signal" countdown.
- **Settings → Startup** says so when it can't load a client's settings, instead of showing an empty form, and **Claude config** no longer shows the "managed by Harnu" note when the file only has a status line backup.
- **The caret stays put when the tab groups split or fold while you edit a file.** When an agent opened or closed a tab, your caret could jump to the start of the file on a busy computer, and what you typed next went in before the text already there. The caret and any selection now come back exactly where they were.
- **The Usage dashboard chart keeps its scale in view when you scroll.** On ranges of 30 days or more, the y axis labels and the dashed lines moved away with the columns and ended up on top of the bars. The labels now have their own space to the right of the chart, and the lines always cover the part you are looking at. This applies to Cost, Tokens, Rate-limit % and Sessions.
- **The tallest bars in the Usage dashboard chart are drawn at their real height.** They used to shrink to make room for their labels, so a $110 day and a $141 day could look the same. Every bar now starts at zero and lines up with the dashed lines, on every range, and long totals no longer run into the bars.
- **The window no longer stops answering while you type in a file with an agent at work.** Typing fast on a slow or busy computer could pile up work faster than the window drew it, until it froze for tens of seconds and an agent's request timed out. Each key now costs far less, most of all with browser panes open. The text cursor stays solid while you type and blinks again when you pause.
- **A double click on Allow or Deny answers one agent confirm.** Before, its second click could answer the next confirm in **Needs you**, which had moved under the pointer.
- **Approval rows write out one more hidden carriage return**, the one right before "No newline at end of file" in a file edit with Windows line endings.
- Experimental Copilot and Antigravity sessions: **Needs you** names a past session by its own title and folder, and a session that ends before it is listed no longer shows twice.
- Experimental Codex sessions: `/resume` into a conversation whose row has just quit moves the row at once, and its approval requests show at that row. Before, the row could stay on its old conversation and the request reached nobody.
- Experimental Codex sessions: a new session that goes on with a conversation you started a moment ago no longer leaves two rows for it.
- Experimental Copilot and Antigravity sessions: a new session keeps its state in the sidebar when it gets its listed row. Before, that state could stay behind with the row's first id.

## 2026-12-29

### Added

- **A tab an agent opens is easy to spot.** When a session opens a file, a page, a board, a terminal or a session behind the tab you are looking at, a light in your theme's accent colour crosses the new tab twice, and the tab keeps a soft fill until you see it. If it is past one end of a crowded tab strip, that end lights up until you scroll there. The strip never scrolls on its own, and the tabs on screen stay put. With reduced motion there is no shine.
- Experimental: Harnu can start a Codex CLI session, off and hidden by default. After Codex quits, **Restart session** in the row's right-click menu goes on with the conversation Harnu started. Each session runs on a Codex server of its own, which Harnu stops when you close it. The session's dot shows when Codex works, waits for you or is idle, and the footer shows how full the context is and the tokens of the latest turn. Past Codex sessions are not listed yet.
- **Experimental: answer Codex's approval requests from Needs you.** A Codex session that asks to run a command, change files or get more permissions shows a row with **Allow** and **Deny**, and you can still answer in Codex's terminal instead. The row names the folder the command runs in and Codex's reason. Before you open it, a file change names its files and a permission request names what it asks for. Allow appears only once the whole request is on screen, a request of a subagent shows under its session, and a lost connection drops the rows without answering anything.
- **Experimental: a Codex session follows its terminal.** After `/new`, `/clear`, `/fork` or `/resume` in Codex, the row's dot, tokens and approvals are those of the conversation on screen, and **Restart session** in its right-click menu returns to it after Codex quits.

### Changed

- **The dot of a new tab is now to the left of its name,** where a session's status dot is, in place of the tab's icon. Session tabs show it too: an idle session's dot turns accent.
- **Groundwork for agent clients that ask for approvals over their own connection:** a request waits in **Needs you** only while Harnu runs the session that asked. One from a session you closed, or from a start that failed, no longer leaves a row you could still allow. Codex CLI is the first client that asks this way.

### Fixed

- **Approval rows write out hidden characters.** In a Copilot, Antigravity or Codex request, control and invisible formatting characters, spaces other than the plain one, and private-use or unassigned characters are written out (for example `\u{202E}`). Such a request needs **Show full call** before **Allow** appears.
- **A double click on Allow or Deny answers one request.** Before, its second click could answer the next row, which had moved under the pointer.
- A session you close, dismiss or restart while it is still starting no longer keeps running unseen until Harnu quits. Harnu stops it as soon as it has started. This holds for every client.

## 2026-12-28

### Added

- **A starting session's pane is no longer blank.** Clicking a session with no running process used to leave its pane empty until Claude Code drew. A light in your theme's accent colour now runs around the session's tab and terminal, and when the start takes more than a moment grey lines, broken into words and set on the terminal's own rows, are written down the pane with a soft glow going down them. At the first output the light and the lines dissolve into the text. They take no clicks or keys, and with reduced motion you get only still lines.

## 2026-12-27

### Fixed

- Experimental Copilot and Antigravity sessions: **Needs you** no longer offers **Allow** while its row hides part of the call. A row with more than it can show on one line now offers **Show full call** and **Deny**; Allow appears after you open it and see every argument. A call Harnu cannot read offers no Allow at all, and an Antigravity command row now shows the command itself.
- Experimental Copilot and Antigravity sessions: closing or parking a session and reopening it right away no longer lets the old process, as it exits, cancel the new session's pending approvals or cut its link to the row.

## 2026-12-26

### Added

- Experimental: the first piece of Codex CLI support, off and hidden by default. Harnu can find Codex, read its version without touching your Codex settings, and check it against the version it was tested with. It does not start Codex sessions yet.

### Changed

- **Groundwork for agent clients that run their own background server.** Harnu can now start such a server, share it between sessions, and stop it, with everything it started, when the last session using it ends or Harnu quits. Nothing is visible yet: Codex CLI support uses it in a later update.
- **Groundwork for agent clients that ask for approvals over their own connection:** such a request can now wait in **Needs you** until you answer it, the client settles it or the session ends, with no time limit. **Allow** is not offered when Harnu cannot read what the request would run. Nothing is visible yet: no client asks this way until Codex CLI support lands.

## 2026-12-24

### Changed

- **Dragging a shape on a big canvas board is smoother.** While you drag, the shape's arrows follow as straight lines and the board is routed once, when you let go

### Fixed

- **Icons on canvas boxes are easy to see again.** On a box with no tone, or a muted one, the icon was drawn in the faint outline colour and nearly disappeared. It now uses the secondary text colour on a box with no tone, and a quieter text colour on a muted one

## 2026-12-23

### Added

- **Sessions know how to draw a good board.** A new bundled skill, `canvas`, teaches when a drawing beats text, which kind of board fits, one idea per board, one meaning per colour and how to judge the picture that comes back. It is on by default, like `walk`; switch it off in Settings → Skills, for everyone or for one project
- **A session looks at what it drew.** Every drawing call now answers with a picture of the board, made off screen with the canvas's own drawing code, and a list of what is wrong with it: cut labels, boxes or arrows on top of each other, an arrow that reads backwards, and so on. A new read, `view_canvas`, zooms in on part of a large board or looks at one you changed. No pane is opened for it, nothing outside the canvas is in the picture and no image file is written
- **Harnu places what a session draws.** A session now sends boxes and arrows without any positions, and Harnu sizes each box from its text and lays the board out: left to right for a short flow, top to bottom or in rows for a long one, with each framed phase in its own lane. A step added later is slotted in next to what it connects to, and the rest of the board stays where it was
- **Canvas boards can look like a map.** A box can carry an icon and a one-line subtitle, a named dashed frame can group the steps of a phase, shapes and arrows gain blue and purple, and an arrow can move to mark the path in progress (it stands still if your system asks for reduced motion). A session draws these; by hand you can select, rename, recolour and delete a frame

### Changed

- **Arrows find their own way.** They curve between neighbouring steps and go around other shapes and frame names, keep unrelated arrows apart when there is room, and their labels sit in a rounded tag where they cover the least. Boards drawn earlier are re-routed on screen; their files do not change

- **Labels stay inside their shape on the canvas.** A long label in a box, ellipse or diamond now wraps onto several lines. What still does not fit ends in “…”, and hovering the shape shows all of it. Left and right alignment follow the room inside the shape. Only the drawing changes: the board file keeps the label as typed

### Fixed

- **Settings → Skills no longer says every bundled skill is off by default.** Two of them, `walk` and `canvas`, start switched on
- **Fit to view no longer puts shapes under the canvas toolbar.** It leaves a margin below the toolbar and its hint, both when a board first opens and when you press the button
- **A board that opens behind another tab is no longer blank when you switch to it.** It is now fitted to view the first time it is shown
- **Clicking a session in another folder opens that session.** It could open the session the folder had shown last instead, when that one's terminal was still running. Clicking a session that isn't the selected one also gives it the keyboard, including when it sits in another split group.

## 2026-12-22

### Added

- **Antigravity CLI sessions Harnu starts (experimental) now receive a short environment doc** with their first prompt. It is written for Antigravity, not the text Claude Code sessions get: it says the session runs inside Harnu without Harnu's tools, how tool calls wait in Needs you, where project memory is and where to put files you will keep. A resumed Antigravity session does not receive it again. A session that started without it says so when you point at its row.

### Changed

- **Antigravity CLI (experimental) is tested up to 1.6.2.** On that version Settings → Clients and the session's hover no longer say it is untested, and Antigravity's settings can be edited in Harnu again; the setting names themselves were last checked on 1.6.1. A newer version is reported as before.

### Fixed

- **A folder no longer leaves the sidebar while something runs in it.** Before, removing its worktree, a cleanup, deleting the folder or deleting transcript files by hand could take the row away while its sessions or terminals kept running with no way to reach them. It now stays until they end, and `remove_folder` is refused and names them. Everything still starting counts, also several at once. A launch that fails counts as ended, and a tab put back after a restart counts only once it has started.
- **An Antigravity CLI session (experimental) that started without Harnu's approval hook keeps saying so.** Before, turning the hook on again made such a session look covered while Harnu never saw its tool calls. Its hover now keeps "approvals are answered in the client" for as long as it runs. To get the hook, close and resume a session you had resumed, or close a new one and start another.
- **Antigravity CLI (experimental): a long list of conversations no longer holds up the app** each time Harnu refreshes it.
- **Closing or archiving a session while it is still starting now stops it.** Before, its process could start anyway with no row in the sidebar and run until you quit Harnu.
- **Restarting a session of another client (experimental) keeps what Harnu knows about it.** If the old process ended after the new one had started, the new session could lose its status and its approval state, or show the old one's.
- **A program that took Harnu's port can no longer answer for it in an Antigravity CLI session (experimental).** An approval, and the environment doc, now count only with proof made with a secret that Harnu never sends. Without that proof the tool call is denied and no doc is added. A program running as your own user can still read that secret.
- **Antigravity CLI (experimental) has its Windows code**: Harnu finds `agy` in its Windows install folder, and its approval hook runs under PowerShell. On Windows, Harnu first runs the hook once and takes over approvals only if it answers (a new session waits up to 5 seconds for that), and **Settings → Clients** says why when it does not. It has not been checked on a Windows machine yet, and **Settings → Clients** says so there.
- **New sessions start fast again when the temp folder is crowded.** Harnu handed Claude Code its session instructions in a file in the system temp folder, and Claude Code reads through that whole folder before it draws anything. On a Mac with over a million files there, a new session stayed blank for 6 seconds or more. The file now lives in Harnu's own data folder, still readable only by you and still deleted when the session ends. Anything a crash leaves behind is cleared the next time Harnu starts.
- **The boot light goes out on a terminal that started while you were elsewhere.** Coming back to it now ends the light as soon as the screen is painted.
- **One "Update ready" toast, not a pile of them.** Harnu checks for updates every hour, and each check used to add another copy of the same toast. There is now one per update notice: a newer version replaces the text in the toast already on screen. Two identical passing notices also show as one.
- **A stray click no longer restarts the app.** Only **Restart now** restarts and only the X dismisses; the rest of the "Update ready" toast does nothing. If you choose **Restart now** and then cancel, the same toast stays.
- **Toast buttons are lined up and easier to hit.** The action and the X sit on the same line as the toast's title, and both have a larger click area.

## 2026-12-21

### Added

- **Antigravity CLI (experimental) can be picked like Copilot.** It now shows in the New session dialog, the + menu and **Settings → Clients**, with its own launch options (including an **Ask** posture) and a settings tab for the keys Harnu knows. **Settings → Clients** names the hooks file Harnu edits and whether its group is in place. It stays off until you turn it on, and it cannot run an automation. The settings tab is read-only on an Antigravity version Harnu has not tested, also right after Antigravity updates itself.

### Changed

- **Antigravity CLI (experimental): a new version is named.** When Antigravity updates itself to a version Harnu has not tested, Settings → Clients and the session's hover say "tested up to …", Antigravity's settings become read-only in Harnu, and Harnu's hooks keep working.
- **A hook Harnu cannot read is never allowed.** A tool call of an Antigravity session whose hook Harnu cannot read is asked in Antigravity's own prompt instead of the Approval Inbox. The first hook of any kind that Harnu cannot read from a version raises one Activity notice, which names that session's version and the newest one Harnu was tested with.
- **Sessions Harnu starts in Antigravity always run standalone**, never inside Antigravity's shared server.

### Fixed

- **A client's settings tab is read-only while its version is unknown.** If Harnu cannot find Antigravity or Copilot, or cannot read its version, the tab says so and nothing is written.
- **Saving a client's settings changes only the key you edited.** Lists and objects written on one line are no longer spread over several lines, the file keeps its permissions (a `600` file stays `600`, as does its backup) and a symlinked settings file stays a link. Resetting a key keeps the comments around it. A key written twice, or an edit that would not come out as asked, is refused and nothing is written.
- **A long choice list in Client config is fully visible.** Antigravity's color scheme choices wrap under their label instead of covering it.
- **Antigravity: extra arguments that would swallow your first prompt are refused**, with a message naming the argument. A flag Harnu sets itself is left out in every form Antigravity reads, `--p` and `--i` included.

## 2026-12-18

### Changed

- **An automation's own run no longer starts it again.** A **Make changes** run that edits a file its automation watches, moves a card it watches or closes a mission step it watches used to start the same automation again, over and over. Harnu now records what each run writes (its file edits, the files that change while one of its commands runs, and the cards it moves) and skips its own changes. The history shows **Its own run made this change.** for each one, and no notification fires. A change made by someone else, or by another automation, still starts it, unless it is a file that changes while one of the run's commands runs (give or take a second): that counts as the run's own, whoever wrote it. The warning under **When** in the automation dialog is gone.

## 2026-12-17

### Added

- **Signed macOS builds update themselves.** From the release after 0.3.49, Harnu on macOS downloads a new version by itself, macOS checks that it is signed by the same developer, and an "Update ready — Restart now" toast appears, as on the Linux AppImage. It works only when Harnu runs from the Applications folder: run from the dmg or from Downloads, the "Update available" toast tells you to move it there. If an update cannot be downloaded or installed, an "Update failed" toast offers the manual download and your current version keeps working. **If you are on 0.3.49 or older, you need one more manual download** to get a version that can update itself.

- **Paste an image into a Markdown file.** In edit mode, press `Ctrl/Cmd+V` with an image on the clipboard (a screenshot, an image copied from a browser) or drop an image file on the editor. Harnu saves it to an `assets/` folder next to the file and inserts `![image](assets/image-….png)` at the caret. A daily note keeps its images in `.harnu/notes/assets/`, which git never tracks. A file in your project, like `docs/guide.md`, gets `docs/assets/`, so you commit the images with it. Images are limited to 2 MB.
- **The Markdown preview shows images that sit next to the file.** A relative link such as `![](assets/shot.png)` now renders instead of a broken image, for notes and for any Markdown file inside a folder Harnu knows.

### Changed

- **"Restart now" asks first.** When an agent is working or a file has unsaved changes, the update's **Restart now** shows the same question as quitting, worded for a restart, before anything closes. **Cancel** keeps everything open and the update installs the next time you quit. This applies on Linux too.
- **The macOS download is signed and notarized, starting with the next release.** It is signed with a Developer ID certificate, checked and stapled by Apple, for both Intel and Apple Silicon, so macOS no longer blocks it and you no longer need the `xattr` workaround. macOS may still ask you once to confirm that you want to open an app downloaded from the Internet; that prompt is normal. Releases up to and including 0.3.49 are not signed, so those still need it, and Windows is still unsigned. From that release on, macOS updates install themselves (see Added).
- **Harnu reads each repository's pull requests from GitHub once, however many screens and automations watch it.** The PR Stack, Review, missions and every automation with a pull request trigger share one read about once a minute (every two minutes when Harnu follows more than ten repos, every five while your GitHub budget runs low), so adding another automation on the same repo costs no more pull request list reads. Opening the PR Stack, or coming back to its tab, now takes that shared read too while it is fresh; before, it always asked GitHub again. **Refresh**, and a pull request link that opens a card Harnu has not seen yet, still ask at once. Cleanup keeps its own, much rarer read.
- **The PR Stack opens at once.** It draws the pull requests Harnu already knows about, from your last visit, an automation or a mission, and from before a restart, then updates them in place when GitHub answers. Until then the time next to **Refresh** reads **as of 10:42** (with the day when the list is not from today), so an old list never looks current. Review thread counts and how far a branch is behind can appear a moment later, with the fresh list. Only a repository Harnu has never read still waits for GitHub.
- **Reading pull requests from GitHub takes about half as long.** Harnu now asks for the open and the newest pull requests at the same time instead of one after the other, for the PR Stack, missions, Review and automations. It is the same number of list reads.
- **Missions and the board read pull requests through Harnu's shared GitHub reader.** The pull request facts in a mission, and the check that moves a card to Review when its PR opens, now take the read the PR Stack and your automations already made on that repo, from any of its worktrees, so having them open together adds no pull request list reads. What they show is unchanged. CI runs and merge commits are still read separately, and still count as **Missions** in the GitHub budget.
- **Review reads pull requests through Harnu's shared GitHub reader.** Opening a review right after PR Stack or an automation read the same repo, from any of its worktrees, makes no pull request list read of its own. The pull request's state, review decision and checks are now at most about a minute old when you open the pane (five minutes while your GitHub budget runs low), where they could be up to 30 minutes old before. Refresh still reads GitHub afresh. If GitHub does not answer, the pane opens with the last facts it has. Submitting a review checks the pull request's base against the same read, so a base that changed while the pane sat open is refused.

### Fixed

- **F5 can no longer reload the Harnu window.** Pressing F5 — easy to do by accident while a browser pane is focused — reloaded the whole window, which ended every running session and left the app half-broken. The View menu's Reload item and its F5 shortcut are gone, so no key reloads the window any more. The same keys (`F5`, `Ctrl/Cmd+R`, `Ctrl/Cmd+Shift+R`) are also ignored inside the DevTools window you open with `F12` for Harnu itself. This covers keys only; a reload started from a DevTools menu or command is not blocked. A browser pane still reloads its own page with its reload button and `Ctrl/Cmd+R` while the pane is focused. If your `keybindings.json` still has an `app.reload` entry, Harnu ignores it and shows a warning.
- **Automations no longer lose a GitHub event.** A pull request event that Harnu could not save at once, or that came in before Harnu knew your GitHub login, was skipped for good. Harnu now reads it again on the next check. A review request or reply on a pull request Harnu had not read yet waits for that read instead of starting a run with no author. An event that arrives while your automations file is from a newer Harnu stays with GitHub until you can run it.
- **A slow git no longer greys out the GitHub triggers.** In the automation dialog, a project whose `origin` took too long to read was taken for one not on GitHub. Harnu now says a project is not on GitHub only when git answers that it has no GitHub remote.
- **The open condition in Only if stays the one you opened.** Removing a condition before it, or clearing the window of hours, could switch the small form to another condition.
- **A session can no longer give an automation Make changes past the people rule.** `update_worker` setting `mode: 'act'` on an automation that also has a pull request trigger others can set off, with no **From these people**, is now refused `TRIGGER_NEEDS_PEOPLE`, as `update_automation` already was. A card trigger's column must be one of the board's five, and an automation listing a column Harnu has no name for shows it as written.
- **A shelved worktree no longer drops out of the sidebar in two rare cases.** When a worktree was shelved inside another one and the outer one was then removed, by Harnu or in a terminal, the shelved one lost its pin and its rows went with the outer one's. The same could happen to a shelved worktree the sidebar knew through a symlink. Both now stay, and the outer one's own rows still go.
- **A removed worktree's rows no longer come back when you restore a shelved worktree that was inside it.** The restore has to make the outer folder again, and Harnu took that for the old worktree being back. The outer folder shows again if you put something of your own in it or run a session there.
- **A worktree in the middle of a rebase keeps its link to its pull request.** If Cleanup scanned a worktree while a rebase was stopped in it, it forgot which PR the worktree had opened, so the worktree was not cleaned up when that PR merged. The link now goes only when another branch is checked out there.
- **The PR Stack timestamp shows the real age of the pull requests.** When a background refresh took its pull requests from a read Harnu had already made, the time next to **Refresh** started over as if they had just been read, so they could be up to a minute older than it said (two minutes when Harnu follows more than ten repos, five while your GitHub budget runs low). It now counts from the moment GitHub was read.

## 2026-12-16

### Changed

- The Fleet panel now lists every session instead of folding the list after four: it grows to fit, then
  scrolls. To bring the fold back, set **Rows before folding** in the panel's filter popover.
- **Terminals you are not looking at stay out of your typing's way.** While a session's or a side shell's
  terminal is behind another tab or in another folder, Harnu no longer sends its output to the window; it catches
  up when you show it. In a test with ten terminals printing in the background, 95% of keys echoed in under 6 ms.
  A terminal that was resized while hidden, or that printed more than about 1 MB while hidden, comes back
  redrawn, with its text and history, but without inline images. If you had scrolled up, you stay at the lines
  you were reading, or at the same distance from the end when Harnu cannot find them at once. Folder terminals
  are not affected. Set `HARNU_PTY_HIDE=0` to turn this off.
- **Side terminals now draw on the GPU, so typing stays fast with many on screen.** Past 14 terminals drawn
  this way at once, the rest keep the slower drawing until one leaves the screen.

### Fixed

- **Archiving a session no longer empties the screen.** It now behaves like closing its tab: the
  tab goes away, the tab that comes up in its group takes the focus, your other tab groups stay, and
  when the folder has no tab left you land on its Folder View instead of "Ready to start".
- The dot inside the state ring next to each folder name now stays centred at every UI zoom. At 90% and
  110% it sat slightly to one side of the orbiting arc while a session was working.
- **Focus mode: All folders now closes every folder.** The folder you were in no longer stays open, so the next one is a single click away.
- **Focus mode: a folder opens the same way every time.** Its `main` checkout is open and its worktrees are collapsed, whatever you had left open before. The checkout holding the session you picked stays open.
- **Focus mode: one Collapse sessions click closes the worktrees too.** The Worktrees group, the idle worktrees list and the Shelved section close along with the sessions.
- **Focus mode: the collapse button has its three levels.** After folding the sessions, the next click folds the folder down to its header, and the one after opens everything again, as in the full list. Focus mode stays on.
- **Add folder is the same height as Return here.** The box at the bottom of the sidebar was taller than the ones above it; Add folder, Return here and Needs you now share one height.
- **The "Rescan folders" icon now spins until every rescan you asked for has finished.** If you started a second rescan while one was running (another click, or a shortcut you bound to it), the icon could stop as soon as the first one ended, although Harnu was still rescanning.
- The Fleet panel's filter popover no longer runs off the bottom of the window when the panel is short.
- **Dialog button labels are centred.** In dialogs such as Unsaved changes, New worktree and Settings, and in several settings panes, the text of buttons like Save and Cancel sat a few pixels below the middle of the button. Those buttons now use the app's shared button, so some of their colours changed slightly: the Dehydrate confirm button is now solid accent, and the Remove and Sweep confirm buttons are outlined in red.

## 2026-12-15

### Added

- **Three walk modes.** A guided walk is now **Just the steps** (the real flow, one instruction per line, nothing explained until you press Explain more), **Learn it** (a training: what each field means, how to read the result, the common errors and their fix, enough to explain or demo the feature) or **Test it with me** (only what needs your eyes or hands). A clear phrase picks the mode; a bare `/walk` asks once. The end-of-feature offer lists the three plus Not now.
- **Typing can skip the app's main thread.** The window gets a direct channel to the terminal process, so keystrokes and what a terminal prints no longer wait behind whatever Harnu is busy with. Start Harnu with `HARNU_PTY_PORT=0`, or with `HARNU_PTY_HOST=0`, and terminals behave as before. If the channel ever fails to start, Harnu drops it and the terminals keep working the old way.

### Changed

- **Walks put one instruction on each line.** Where a step used to say "click New Map Entry, set make Winnebago, type fixed, value 150,000", the walk now gives a line for each, so you keep your place when you switch screens.
- **A walk no longer hands you what the session can verify itself.** Anything a REPL, a test, a database query, `curl` or `gh` can confirm is run by the session and shown as already verified, in every mode.
- A guided walk check now reads in the order you use it: **Where**, **You should see**, then **Do** and
  **I'll check**. You see where to go and what you are looking for before you start the steps.
- **Terminals now run in their own process, and quitting Harnu leaves no shell behind.** Quitting stops every terminal's processes, including background jobs a shell started, within three seconds, and no helper process is left running. If Harnu itself is killed, the shells still get the hangup; a job that ignores it can survive. Set `HARNU_PTY_HOST=0` to keep terminals inside the main process for one more release.
- **A key's echo no longer waits for the main process.** The direct channel between the window and the terminal process is now on by default, so a keystroke's echo no longer waits behind work Harnu is doing elsewhere. `HARNU_PTY_PORT=0` turns it off.
- **The terminal process now answers what a program asks its terminal.** When a CLI asks for the terminal's size, colours or features, the reply comes from the process that runs it, so it no longer waits for the window to be free. Nothing should look different. Each open terminal uses about 20 MB more memory when its history is full.
- **Busy terminals no longer hold back your typing.** The process that runs your terminals now reads their screens on a thread of its own, so a key's echo no longer waits while it works through a long or fast-printing terminal. Nothing should look different.

## 2026-12-14

### Added

- **Set up event triggers in the automation dialog.** **Add another** now lists every trigger in groups: Time, Sessions, Missions and board, Files and GitHub. A file trigger asks for its path inside the project, a card trigger for the column it moves to, and a check trigger can be narrowed to pull requests you wrote. GitHub triggers are greyed out, with the reason, when a project is not on GitHub. **Only if** offers only the conditions your triggers can answer: From these people, Not a draft, Has a label, Branch matches and Paths match, beside the window of hours. **From these people** lists everyone who can push to the project and also takes a typed login. An automation that makes changes and that other people can set off cannot be saved without it, and the dialog says why. An open run in an automation's history now says which event started it.
- **Terminals can run in their own process (opt-in: start Harnu with `HARNU_PTY_HOST=1`).** If that process crashes, Harnu restarts it, ends the sessions it held the normal way (a Claude session can be resumed, a terminal keeps its text and says the terminal process restarted) and tells you once. After four crashes in a minute it stops and says so instead of looping, and an agent's request for a session or a terminal fails at once. A process that goes quiet while terminals are running is never killed for it. Without the variable, nothing changes

### Changed

- **The PR Stack reads pull requests through Harnu's shared GitHub reader.** The canvas, your automations and the mission facts on the same repo now share one pull request read, made at most once a minute (every five minutes while your GitHub budget runs low), so an open PR Stack next to automations on one repo no longer adds list reads of its own. Opening the canvas and the **Refresh** button still read GitHub afresh. The canvas also shows every open pull request, up to 200, not only those among the newest 100. The canvas of a linked worktree shares the read of its main checkout. The GitHub budget popover and **Settings → GitHub API** show that shared read in a row of its own, **Shared PR read**, and what only automations read in a row called **Automations**, so the rows add up to Harnu's total again. In `github_budget` the shared read is counted as `reader`.
- **The Automations screen no longer says events come later.** Its bottom line now reads "Runs on the clock and on GitHub, session, mission, card and file events. Nothing runs while Harnu is closed."
- **Typing echoes sooner while terminals are busy.** For a tenth of a second after you press a key in a terminal, its output is shown as soon as it arrives instead of waiting for the next 16 ms batch, so what you type no longer lags a frame behind. A paste does not start it, and what may skip the batch is capped (32 KiB and 16 sends each time), so a program flooding the screen or a held key stays within fixed limits

### Fixed

- **Worktrees stay in their repo group when a git lookup fails.** Under load, many worktrees could show up loose in the sidebar, away from their repo, until a later refresh put them back. Harnu now reads which repo a folder belongs to from git's own files, and a lookup that fails no longer erases what it already knows.
- **A card trigger now fires in a project that had no cards yet.** If an automation listened for card moves before the project's board existed, the first card written there was never watched, so no move started a run until Harnu restarted. A card that goes back into the same column later, such as Review, then Ready, then Review again, now starts a new run each time. Before, the second move was taken for the first one.
- **The people picker mentions the PR's author only when it applies.** "The PR's author must be on the list too" now shows only with a review-requested or reply trigger, the two kinds where Harnu checks the author. With an issue or another pull request trigger, the picker no longer shows it.
- **Leaving a terminal no longer freezes the window.** Switching from a terminal to a folder, or to another session tab, could lock the whole app for several seconds, longer the more folders and sessions were on screen.
- **The active tab is fully in view in a crowded tab strip.** When a strip had more tabs than fit, switching to the last tab could leave its end a few pixels clipped, because the tab grows to show its whole title just after it is brought into view. The strip now brings it into view again once it has grown.

## 2026-12-13

### Added

- **Sessions can create automations that start when something happens, and Make changes needs to know whose events count.** `create_automation` and `update_automation` now take pull request, issue, session, mission, card and file triggers, and the people, label, branch, not-draft and paths conditions, each only where its fact exists. A pull request or issue trigger in a project with no GitHub remote is refused, naming the project. An automation that can make changes and that other people can set off is refused `TRIGGER_NEEDS_PEOPLE` until it names whose events count; checks on your own pull requests count as yours. When more than 20 event runs wait in one project, the automation keeps running the 5 newest and asks once, in Needs you and as a Your move card: **Run all**, or **Only the newest 5**. `list_automations` shows the waiting runs and the `Trigger:` line of the last run.
- **Automations read GitHub once per repo, and read every open pull request.** Harnu now has one shared GitHub reader for automations: it reads a repo's pull requests, notifications and issues once however many automations watch them, never faster than GitHub allows, and holds back while the GitHub budget is low or spent. Its calls count as `automations` in `github_budget`. A pull request read is the open list (up to 200) plus the newest 100 of any state, so an old open pull request that 100 newer ones pushed out of the list still reports its checks, and a pull request that dropped out of both lists is read by number, so its merge or close is not missed. Automations start runs from these reads.
- **New session is back on the folder menu.** Right-click a folder, a checkout or a repository header and choose **New session**, the first row: it opens the usual New session dialog for that folder, whatever you are looking at (a repository header starts it in the main checkout). The tab strip's `+` still offers it too. Known issue: when that folder is not the one on screen, the new session is listed but may not open; select any other session, then click the **New session** row.
- **Focus mode follows the folder you select.** Turn it on with the target in the sidebar toolbar to see one folder at a time. Choose **All folders** to browse and pick another folder, or turn Focus mode off to keep the full list. Harnu remembers your choice across restarts. The toolbar target replaces the folder menu action. If a folder was already focused before you upgraded, Focus mode starts on. The shortcut also works from the terminal.
- **Experimental: Antigravity CLI sessions Harnu starts show in the sidebar.** With the Antigravity client turned on, a conversation Harnu started or resumed shows under its folder once Antigravity reports its id, and stays listed after it ends and after Harnu restarts, so you can resume it from the sidebar. Harnu keeps only those conversations' ids and folders, in its own data folder, and drops one whose folder Antigravity has deleted. Conversations you start in your own terminal do not appear: Antigravity keeps their folder only in its own database, which Harnu does not read. A conversation folder Harnu cannot read leaves the rows as they were.
- **Experimental: "no signal" on an Antigravity CLI session counts from your first prompt.** Antigravity says nothing before it, so a session you have not typed in yet no longer shows the crossed-out wifi icon. Its deadline is 10 seconds from that prompt, set from measured Antigravity start times.
- **Experimental: Harnu follows Antigravity CLI sessions it starts.** With the Antigravity client turned on (off by default, and only through `settings.json` or `HARNU_EXPERIMENTAL_CLIENTS` until Settings → Clients offers it), Harnu adds one group named `harnu` to Antigravity's global hooks file, `~/.gemini/config/hooks.json`, and changes nothing else in that file. A session Harnu starts then tells Harnu whether it is working, waiting on you or idle, and its tool calls wait for you in Needs you (see the entry above). If Harnu cannot be reached, the session's next tool call is denied within about 10 seconds, and so is a call whose answer does not come from Harnu: each answer carries proof of the request it answers, so another program that took Harnu's port after it quit cannot let a call through. The hook talks to Harnu directly, never through a proxy your environment sets. The session's sidebar row links to Antigravity's own conversation id at its first prompt, so it can be resumed. An `agy` you start yourself runs Harnu's group too, but the group does nothing there and adds no delay. Turning the client off removes the group, and if you switch the group off yourself (`"enabled": false`), Harnu leaves it off. See [Antigravity CLI sessions](docs/user/approval-inbox.md#antigravity-cli-sessions-experimental).
- **Colour tags in the sidebar.** Right-click a folder, checkout, or session to choose a palette colour or make your own. Tags stay with their rows after you restart Harnu.
- **Automations can now start a run when something happens, not only on the clock.** When a pull request, session, mission step, card or file event matches one of an automation's triggers, Harnu saves it straight away. A restart therefore keeps the run, and so does a run waiting for a free slot. Events on the same pull request, or the same subject, that arrive within 30 seconds become one run. Events on different pull requests are separate runs, two at a time. The run's prompt starts with a one-line `Trigger:` line built only from ids, such as `Trigger: review requested · org/repo#418 · 4be1c02`. The same line is stored in the run's history. An event Harnu already ran is never run again, after a restart either. Conditions about who or what caused the event are checked against that event alone, and a clock run now checks only its hours. Sessions and the automation dialog can both set event triggers.
- **Automations now notice local events.** While an automation listens for them, Harnu watches for a session that stops, fails or needs input, a mission step that is done, a card that moves on the board and a file that changes in the project. The sessions automation runs start never count, whether or not the companion mod is on. Each of these events can start a run. (Automations phase 5, S-2.)
- **Arrange sidebar folders in your own order.** Drag a folder by the grip at its left edge or focus its name and press Alt+Up or Alt+Down. The first move to a new position switches the folder sort to **Manual**. Each move offers **Undo**. Switch between Manual, Recent activity and Name in **Settings → Sidebar**. Harnu remembers your manual order across windows and adds new folders at the end.
- **Cleanup can clean up a worktree as soon as its pull request merges.** When a session opens a PR with `gh pr create`, Harnu remembers which worktree it came from. Once GitHub reports the PR merged at the worktree's own commit, Cleanup releases that worktree at once instead of waiting out the grace period, and the next autopilot cycle cleans it. If the session that opened the PR is the only one there and has sat idle since the merge, it is archived first, once per pull request: restore it and it stays open. Every other cleanup rule still holds (uncommitted or unpushed work, Keep, a running session, a nested worktree). You get one Activity notice per release. It is off by default: turn it on per repo in **Settings → Cleanup → When a PR merges or closes**. It does nothing while the autopilot is off, paused or still in its report-only first cycle.
- **A worktree whose pull request closed without merging is shelved at once** when the same per-repo switch is on, instead of after days idle. Its branch and changes are archived as for any shelve, and it stays in its repo's Shelved section. Shelving's own switch and its report-only first cycle still apply. One Activity notice names the PR, the branch and any session archived, and archiving the session that opened the PR posts its own. Once you restore a worktree, a PR that had already closed or merged no longer acts on it. One that was shelved for being idle while its PR was open keeps the link: restore it, and it is still cleaned up when the PR merges.
- **`list_cleanup` shows the pull request a worktree opened.** Each row with one carries `pr: { number, state }`, so an agent can see that the worktree will release itself when that PR merges.
- **Experimental: approve Copilot CLI and Antigravity CLI tool calls from Needs you.** With either client turned on, a session Harnu starts holds each tool call for a few seconds as a row in **Needs you**: the tool and its main argument, the client, folder and session, and **Allow** / **Deny** under it. Allow runs the call; Deny blocks it with "Denied in Harnu". With no answer within 3.5 seconds, or if anything goes wrong, Harnu answers nothing and the client asks in its own prompt, so Harnu never allows a call you did not allow. The row leaves on your answer, on the timeout and when its session ends, and a click on a row that already left answers nothing. A Copilot call to an MCP tool asks once: Harnu holds it at Copilot's permission question, the only check that can let an MCP call through, so it shows one row instead of an Allow followed by Copilot's own prompt. Claude Code is unchanged: Harnu does not answer its permission prompts, and **Settings → Clients** now says so, showing **In the client** in Claude's Approval Inbox row. See [Copilot and Antigravity tool calls](docs/user/approval-inbox.md#copilot-and-antigravity-tool-calls-experimental).

### Changed

- **Automations check a review request or a reply with GitHub before they run.** A GitHub notification is now only a hint: Harnu reads the pull request once to confirm it, so asking for your review again on the same commit starts a new run, and every new comment or review body is its own event, so a bot's comment after a teammate's reply no longer hides the reply. If GitHub can't be read, Harnu keeps the hint and tries again on the next check for up to 24 hours, so a review request is not lost. With **From these people**, a review request or a reply must come from someone on the list on a pull request written by someone on the list or by you.
- **Folder headers leave more room for names.** Open `+N` on narrow sidebars to see folded signals.
- **Each _Make changes_ run now connects to Harnu with a key of its own.** It can still do everything it could before, but Harnu now knows which sessions, cards and messages a run caused. A session a run starts, directly or through a card it sends to the board, gets no Harnu tools of its own, even when it is resumed later, so it cannot start another. That session, and the turn a run's message causes in another session, never start an automation that listens for sessions. _Make changes_ runs no longer get Claude's own `SendMessage` tool: a run messages another session through Harnu instead. (Automations phase 5, S-12.)
- **Experimental: Harnu can start Antigravity CLI sessions.** With the Antigravity client turned on (it is off by default), an agent's `create_session` with `provider: antigravity` starts `agy` in a Harnu terminal with its first prompt, model, effort and posture (accept edits, auto, plan or bypass). Harnu refuses, before anything starts, a posture or effort the installed `agy` does not list and a first prompt over 24,000 characters. The session links to Antigravity's own id from its first prompt, and you can resume it from its sidebar row. A resume will not take a new prompt (type it in the session instead). With the flag off, nothing changes.

### Fixed

- **Turning off "Allow agents to type into terminals" now stops agent typing at once.** An agent's next keystrokes were refused only after the setting had been saved, so a send already waiting its turn could still type in the meantime.
- **A worktree you remove outside Harnu now leaves the sidebar.** After a `git worktree remove` or an `rm -rf` in a terminal, its folder and session rows stayed in the sidebar until you hid them by hand. Once git no longer lists the worktree and its folder is gone, Harnu un-pins it and hides its rows within a couple of seconds. Transcripts are kept. A worktree with a session or terminal still running in it leaves once that stops. Shelved worktrees, locked worktrees and plain subfolders of the main checkout (or of a submodule, or of a repo inside another one) are left alone, and so are worktrees on an unmounted drive whose folder disappears with it. A worktree inside the main checkout but outside `.claude/worktrees/`, or any worktree of a submodule, that you remove while Harnu is closed stays pinned, so un-pin it by hand.
- **A folder deleted from disk no longer shows among the active folders after Harnu has started.** Harnu already checked this when it read your sessions, but dropped the result, so a recently used folder that was gone kept its rows.
- **Hiding a recently unhidden folder moves Focus to the first listed folder.**
- **A worktree Harnu removed no longer comes back in the sidebar.** After Cleanup, the Reaper or Remove worktree deleted a worktree, its rows (and rows for folders inside it, such as `WT/api`) went away and then reappeared about two seconds later, and again after a restart, because the session transcripts still named the folder. Folders Harnu removed now stay out of the list for as long as they are gone; a shelved worktree keeps its Shelved row, and a new worktree at the same path shows normally.
- **Experimental: a Copilot CLI session Harnu started denies a tool call whose answer did not come from Harnu.** If Harnu quit and another program took its port, that program's reply (a web page, `{}` or any other text) could reach Copilot as Harnu's answer and let the call run. Harnu's answer now carries proof of the request it answers, and only Harnu's own Allow, Deny or "ask in Copilot" passes; anything else denies the call. The hook also never sends its request through a proxy set in `http_proxy` or `ALL_PROXY`, so Harnu's local key is never sent to a proxy.

## 2026-12-12

### Added

- **Experimental: the first piece of Antigravity CLI support, off and hidden by default.** With `HARNU_EXPERIMENTAL_CLIENTS=antigravity` (or `"experimentalClients": ["antigravity"]` in Harnu's `settings.json`), Harnu finds the installed `agy`, reads its version and what it supports, and checks again whenever `agy` updates itself. It cannot start Antigravity sessions yet, and Settings → Clients does not offer it yet. With the flag off, nothing changes.
- **A notice when a card is added to your board.** When an agent creates a card on the open Roadmap board, a notice in the corner names it, shows a small picture of it landing in Backlog, and offers **Open card** and **Open board**. Cards you create yourself show no notice.
- **The Usage Dashboard now shows tokens, not only cost.** A new **Tokens today** card sits next to Cost today; it counts input, output and cache-write tokens, with today's cache reads on its foot line. The main chart has a **Tokens** metric that stacks each day by token type (input, output, cache write) or, one click away, by model; the model chips filter it like Cost. Cache reads stay out of the bars and the range total until you tick **Include cache reads**, because they are about nine tokens in ten and would hide everything else; hovering a bar still shows the day's cache reads. The activity calendar gains a **Tokens** metric and its day summary includes the day's tokens, and **Top models** shows each model's tokens and cached tokens under its bars, with a thin bar of its token mix. Each theme has four new colors for the token types.

### Changed

- Groundwork for agent programs that name their own session ids: Harnu can now link such a session to its sidebar row from the first thing it reports, and an agent that starts one must give it a first prompt. Nothing is visible yet: the only client that works this way, Antigravity, cannot start sessions yet.
- **Folder headers, Needs attention and Fleet use a smaller state ring.** The ring stays centred in the same space.
- **Card notices have a new layout and buttons.** The "card moved" notice now shows the picture above the card's title, id and column, with **Open card** and **Open board** at the bottom.
- **Notices slide in from below and fade out.** When one leaves, the others glide into its place instead of jumping, and each keeps its own width. With reduced motion on, they appear and disappear without moving.
- **The activity calendar's cost follows the model chips.** With a model chip turned off, the calendar's Cost cells and the day summary now count only the visible models, the same as its tokens, and the summary names the top model among those, so the whole line covers the same models.

### Fixed

- **Sidebar teammate rows now show the moon for hibernated sessions and the outlined dot for archived sessions.**
- **The coloured stripe on the left edge of a notice shows again.** It was drawn grey; it now has its kind's colour (information, success, warning or error).

### Removed

- **Harnu no longer answers Claude Code’s permission prompts.** The Interceptor settings, per-folder trust switches, Sentinel command blocking, and preview log are gone. Use Claude Code’s auto mode for automatic tool-call review. Harnu still shows control-server confirmations and sessions waiting for your input in **Needs you**.
- **Floating panels is now the only layout.** If you had Floating panels turned off, your sidebar and tab groups now appear as rounded islands with gaps between them. **Expand to window** always hides the sidebar. Opening Needs you also brings the sidebar back.

## 2026-12-11

### Added

- **Experimental: sessions can message a Copilot CLI session.** A session that calls `message_session` for a Copilot CLI session Harnu started for an agent no longer gets refused. Harnu types a one-line `[harnu-message]` notice at that session's prompt when it is idle, never the message itself, and the session reads the text with a new Harnu tool, `message_read`, that only it can use. A busy, parked or permission-waiting session gets the notice later; messages wait up to an hour, at most 10 per session, and are dropped if Harnu restarts, with an Activity row for any that expire. Harnu reads Copilot's screen before typing it: the notice goes in only when the prompt is empty and the session is idle, and waits while you are typing, have recalled a prompt, or have a picker or a permission dialog open, so your own text is never sent with it. If you press a key just as the notice appears, Harnu leaves your prompt alone and tells the sender the notice may still be there. Messages to Claude Code sessions work exactly as before. A refusal to message a session now says why. See [Sessions talking to each other](docs/user/agent-control.md#sessions-talking-to-each-other).
- **Experimental: Copilot CLI sessions take their own launch options, globally, per folder and per session.** With the Copilot client on, **Settings → Startup** and a folder's **Startup options…** get an **Options for** row to switch between Claude Code's options and Copilot's: model, effort, posture, extra directories, agent, tool allow and deny rules, experimental features, log level and extra arguments. The New session dialog shows the same form for a Copilot session, with your saved Copilot defaults as inherited values. Each client's options are saved separately, and with only Claude Code on, nothing changes. See [Launch options for another client](docs/user/claude-boot.md#launch-options-for-another-client).
- **Experimental: edit Copilot CLI's own settings from Harnu.** With the Copilot client on, the **Claude config** tab becomes **Client config**, with an **Options for** row. Copilot's page edits its `settings.json`: model, effort, default permission mode, theme, notifications and a few more. Harnu rewrites only the value you changed and keeps comments and unknown keys as they were. It stays read-only when Copilot is newer than the version Harnu was tested with. Before Harnu has checked Copilot's version, the page says so and unlocks on its own once the check answers. Switching clients waits until you save or discard your changes, so no edit is lost, and `allow-all` is shown in red, as on the launch form. See [Settings](docs/user/settings.md).
- **Experimental: automations can run on the GitHub Copilot CLI.** With Copilot turned on in Settings → Clients, a session can create a read-only automation that runs on Copilot under its own exact list of read-only tools, or move one there. Its row on the Automations screen ends with a robot icon, and its **Runs on** line names the client. Copilot automations need a Copilot model name, and one moved back to Claude Code needs a Claude one. They run at the model's own reasoning effort and get no Harnu skills, hooks or system prompt; a failed Copilot run shows the CLI's own error. If you turn Copilot off, or it is not installed, their runs are recorded as skipped and never count toward a pause. Existing automations keep running on Claude Code exactly as before. See [Automations on another client](docs/user/automations.md#automations-on-another-client-experimental).

### Fixed

- **Experimental: Harnu no longer re-reads every Copilot CLI session every 30 seconds.** With many Copilot sessions on disk, the listing re-read all of them on each check. At 10,000 sessions that cost about 640 ms of CPU every 30 seconds. Harnu now remembers what it read and looks again only at what changed: about 75 ms per check at that size. The first check after Harnu starts still reads every session once, about a second of CPU at that size, but now in small batches so typing never stutters while it runs: with many sessions, your Copilot sessions fill in over a second or so after Harnu starts. A Copilot session you start while they fill in still shows as soon as they have. An old session you resume outside Harnu can take up to 5 minutes to move to the top of its folder; see [Sessions](docs/user/sessions.md).
- **Experimental: the Copilot CLI client is ready to be checked on Windows.** Harnu now finds Copilot CLI on Windows, including an npm install, whose `copilot.cmd` it maps to Copilot's own program. Copilot sessions get Harnu's approval hook through PowerShell. None of this has run on a Windows machine yet: the Copilot client stays experimental there until the [Windows check](docs/dev/windows-check-T545-copilot.md) passes.
- **Experimental: a Copilot CLI flag Harnu owns can no longer slip in through extra arguments.** Harnu already removed flags such as `--prompt` or `--resume` from a Copilot session's extra arguments; it now also removes them when written with an attached value (`-pfoo`, `-p=foo`) or inside a group of short flags (`-sv`, `-sp foo`).
- **Two quick saves of launch options no longer undo each other.** Saving Startup options (for Claude Code or Copilot CLI, globally or per folder) and saving or deleting an endpoint now happen one after another, so every change is kept.
- **A read-only automation on Copilot never runs on a Copilot CLI Harnu hasn't checked.** Until Harnu has read the installed Copilot's help pages, creating or changing a read-only Copilot automation is refused with `CLIENT_UNCHECKED` and a message that says what to do, and a run starts nothing: it is skipped when Copilot isn't installed, and recorded as an error when Harnu couldn't check it. Before, a failed check fell back to defaults that trusted Copilot's read-only tool list anyway.
- **A change an automation's client can't run is refused with the reason in the Automations dialog, in your language.** Nothing is saved, and the dialog says why instead of closing as if it had been.
- **You are no longer asked to confirm an automation change its client can't run.** When a session asks for an `act` automation, or a system prompt, on Copilot CLI, Harnu refuses it with the reason before showing you a confirm, instead of asking you first and then failing.
- **Two edits of the same automation at once can no longer leave one its client can't run.** An automation edit is now checked against the automation as it is when the change is saved, so a session moving an automation to Copilot CLI while you make it a **Make changes** automation in the dialog is refused, instead of storing an automation whose runs would all be skipped. If other changes keep moving it while you save, the dialog asks you, in your language, to open it again and save.
- **Saving an automation while they are read-only says so first.** With an `automations.json` from a newer Harnu, a change the automation's client would also refuse now shows the read-only message, which is the one you can act on, in the dialog and to a session alike.
- **An automation whose client can no longer run it now tells you.** If a client update drops a flag a run needs, or its CLI goes missing, the skipped runs raise one warning in the Activity bell instead of stopping the automation silently.
- **A new Claude Code session takes its real place in the sidebar again.** The placeholder row of a session you start now turns into its real session once Claude Code writes it, instead of staying as a placeholder beside it.
- **The New session dialog and `Cmd/Ctrl+N` no longer preselect a client Harnu has not checked yet.** Right after Harnu starts, a last-used Copilot CLI that is not installed is no longer picked before its install check answers.
- **Turning a client on in Settings → Clients never wipes your other settings.** If Harnu's `settings.json` can't be read, Harnu leaves it untouched and says it couldn't save, instead of replacing it with only the client list.
- **An agent asking for an experimental client that is off is told to wait for a restart.** The refusal now says the operator turns the client on in Settings → Clients and restarts Harnu.

## 2026-12-10

### Added

- **Experimental: choose the client for a new session, and a Settings → Clients tab.** With the GitHub Copilot CLI turned on, the New session dialog shows a **Run with** row to pick Claude Code or Copilot, with Copilot's own model, effort and posture options and a hover that lists what Copilot cannot do in Harnu. **Settings → Clients** turns Copilot on or off (after a restart) and shows a table of what each client can do. A folder can have a default client for `Cmd/Ctrl+N`, and Copilot sessions carry a small robot icon in the sidebar. With only Claude Code on, nothing changes. See [Choosing a client](docs/user/sessions.md#choosing-a-client).
- **Experimental: agents can start a GitHub Copilot CLI session, and cards can run on Copilot.** With the Copilot client on, a session can ask `create_session` for `provider: copilot`, and a card (or a manifest entry) can name Copilot as its client; the session shows in the sidebar running its first prompt (in a folder Copilot has not trusted yet, after you answer Copilot's own trust question). A Copilot card launches with the model and effort its manifest entry named, else Copilot's own. An unknown client, Copilot turned off, a mission step on Copilot, or a first prompt over 24,000 characters is refused before anything starts, with the reason. With the flag off, nothing changes. See [Starting a session on another client](docs/user/agent-control.md#starting-a-session-on-another-client).
- **Needs you now shows an automation stuck on network or service errors for 24 hours.** Harnu keeps retrying such a run by itself, so for the first 24 hours nothing asks for you; after that the automation gets one row, however many projects it fails in, with **Try again**. It leaves when a run gets through.
- **Needs you now shows a usage limit that resets more than 5 hours from now.** Automations still wait for the reset; one row lists every automation the limit holds and when it resets ("Usage limit reached, so PR review waits until 17:00"). A reset 5 hours away or less shows nothing, and the row leaves once the reset comes that close. Both new rows are also Your move cards.
- **Needs you now shows the old entries Harnu could not move to Automations.** Scheduler entries the update could not read, and automation entries Harnu cannot read, were kept aside where you could not see them. They are now one red row, "{n} old entries could not be moved to Automations": **Show file** opens the folder of the old `schedulers.json`, and **Remove** deletes them from Harnu's list after you confirm, which clears the row. It is also a Your move card. Retired delivery stewards are not listed; Harnu already cleans them up when it starts.
- **An automation whose prompt names a skill that is not found now says so on its row.** The run still starts, as before, but the row reads _Skill not found: /name_ in amber instead of when and where it runs, in each project where the skill was missing at the last run. It clears once the skill is found or the name leaves the prompt.

- **Each automation run now says whether it found something.** Every run is asked to end with `result: nothing` or `result: <one sentence>`; a run that found or did something is a useful run. Harnu removes that line from the result it stores and shows you, so the history reads as before. Runs from before this version are counted as unknown, not as useful.
- **_When it finds something_ now notifies you.** An automation set to it tells you about each useful run and each failure. It used to be accepted and then stay silent.
- **Harnu keeps 14 days of counts for each automation**, per project: useful, found nothing, failed and skipped runs. They are kept in `automation-days.json`, survive a restart and outlive the 200 runs a history keeps; they feed the Automations screen's 14-day bars.
- **An automation that runs every few minutes can now run only on the days you choose.** The Scheduler form shows the same day buttons for it as for days and times, all on by default; turn some off and it runs only on those days, in your computer's time zone (a run belongs to the day it starts). Sessions can set the days too. Automations you already have keep running every day.
- **A paused automation is now one Your move card per problem.** A sign-in that expired, three failures in a row, or a project folder that is gone each give one card, however many automations and projects they stop. The card closes by itself when the problem is gone, and one you close is not filed again for the same problem.

### Changed

- **Experimental: with the Copilot CLI client on, its sessions show in the sidebar, and what Copilot cannot do is hidden for its rows.** Copilot sessions, the ones Harnu started and the ones you ran yourself, list under their folder like any other session, and selecting one resumes it in Copilot. On those rows the right-click menu has no Fork, no Promote to orchestrator and no Remote control, the footer shows no cost or context, and the task dot reads "unknown" until Copilot reports something, instead of a guessed state. Hover a row for what is not available with Copilot. Agents get a clear refusal when they try to arm the orchestrator guard on a Copilot session or message one. With the flag off, nothing changes. See [Sessions of another client](docs/user/sessions.md#sessions-of-another-client).
- **Automations replaces the Scheduler.** The footer's Automations pill and the _Toggle Automations_ shortcut now open the new Automations screen. The old Scheduler screen is gone.
  - _Needs you_ comes first. Each row shows the automation it stops, who and where, and its buttons, the one that fixes it last: _Open_, _Copy command_, _Try again_, _Choose folder_, _Remove it here_, and _Keep them_ or _Review_ for the old delivery watchdogs. A row has no dismiss and leaves when its cause is gone; past four rows the rest wait behind _Show {n} more_, and a screen reader hears each new row once.
  - Then your automations, grouped by project (the default) or by subject, each with its 14-day bars and the time since it last found something, or _Running_, _Paused_ or _Off_. A search filters as you type, a first-use card shows when there is nothing yet, and a notice says so when the settings file cannot be saved or the list cannot be read (with _Try again_).
  - An automation's page shows a strip when it is off or paused, with the one button that fixes it; what it did, a row per run that found something and one "found nothing new" line a day, with a run in progress first and a _Stop_ button; its rule; and its projects. A project's page lists its automations and what happened there in the last 7 days, and _New here_ starts an automation in that project. Going back returns you to where you were.
  - One dialog creates or edits an automation: name, when it runs (every few minutes or on days and times, with day buttons for both), the hours it may run, the prompt, its projects and whether it may make changes, which shows in red with a note. Nothing is saved until you press Save, and Save says under each field what is missing or does not read as a time. Its footer estimates the runs a week. Deleting asks first, stops a run in progress and keeps the projects and their files.
  - The screen is in English and Brazilian Portuguese.
  - Everything Harnu says now uses the new name: notices read _Automations: {name}_, and the confirmations a session asks for say _automation_. Nothing to redo: your automations, their history and their settings carry over. The user guide moved to [Automations](docs/user/automations.md); old links to the Scheduler page still land on the right section.
- **A session cleaning up a gone folder also takes it out of the automations that were paused waiting for it**, and a paused automation's card no longer stops that clean-up.
- **The footer's Scheduler clock is now the Automations pill, and it says what is going on.** It reads _Automations_ when all is quiet, _2 running_ with a green dot while runs are in progress, and _1 needs you_ with an amber dot when something waits on you, which wins over running. A click still opens and closes the screen.
- **Your move cards for a paused automation now fix it in one click.** The card shows the one button that solves the problem (_Copy command_ for an expired sign-in, _Try again_ after three failures, _Choose folder_ for a project folder that is gone) instead of an _Open session_ button with no session behind it.

### Fixed

- **The Usage Dashboard counts a worktree under the project it comes from.** The Projects table, **Top projects** and the project filter used to list every git worktree (and every subfolder a session ran in) as a project of its own, so one repository could take up dozens of rows. Each folder now counts under its repository's main checkout, whether the worktree sits inside the repository or elsewhere, and even after a `.claude/worktrees/` folder was cleaned up. Folders that are gone and whose repository cannot be told from the path are grouped in one **Others** row, always last, which opens to list each folder with its sessions and cost. The Sessions table and the session inspector still show the full folder each session ran in.
- **A change Harnu refuses on the Automations screen now says so.** Flipping an automation's switch, _Run now_, _Stop_, deleting one or a _Needs you_ button used to fail without a word when Harnu could not save it; a red _Not saved._ strip now gives the reason, until you press _Dismiss_.
- **The Automations screen's small sentences read right.** A _Needs you_ row says how long ago it started ("21m ago", not "21m"), and the 14-day bars' description says "1 failure" and "1 useful run" instead of "1 failures" and "1 useful runs".
- **A visible scrollbar no longer squeezes the Automations screen.** On Linux, Windows, or a Mac with a mouse, the scrollbar now sits in the page's right margin, so the columns keep the same width as with the Mac's hidden scrollbars.
- **The Automations screen matches its design.** A paused automation's warning reads on one line, the large 14-day bars on an automation's page leave when the screen is narrow, an open run's result sits in its own tinted box with its details line, and the prompt box of the automation dialog has the design's height and background.
- **The Automations screen works with the keyboard alone.** `/` jumps to the search, ↑ and ↓ move between the automations of the list (and between the runs on an automation's page), and the focus ring is the screen's own: a 2 px accent ring that stands clear of the control.

## 2026-12-09

### Added

- **Other agent CLIs can show as Unmanaged (Settings → General, off by default).** Turn on **Show other agent CLIs as Unmanaged** and a folder terminal running Codex, Aider or another CLI Harnu recognizes says so plainly: its sidebar row reads "Codex · 2" with an **Unmanaged** badge, and the row and its tab show a dashed "state unknown" ring instead of a guessed state. Harnu tracks no state, sends no notifications and handles no approvals for those CLIs, and agents reading the fleet see which CLI runs there, without a state. Harnu sends no telemetry about it. With the setting off, nothing changes
- **Experimental: the first piece of GitHub Copilot CLI support, off by default.** With `"experimentalClients": ["copilot"]` in Harnu's `settings.json` (or `HARNU_EXPERIMENTAL_CLIENTS=copilot`), Harnu reads the installed Copilot CLI's version and what it supports, and agents can name a Copilot session as `copilot:<id>`. With the flag off, nothing changes. See [Settings → Experimental clients](docs/user/settings.md#experimental-clients).
- **Experimental: Harnu can start and resume a GitHub Copilot CLI session in a terminal** (behind the same `experimentalClients` flag, with no button for it yet). Harnu picks the session's id, keeps Copilot from auto-updating, refuses to reuse an existing id, and warns when the repository switches every hook off.
- **Experimental: Harnu follows a GitHub Copilot CLI session it starts** (same `experimentalClients` flag). Harnu's own Copilot plugin tells Harnu whether the session is working, waiting on you or idle; Copilot's permission prompts stay in its own terminal. If Harnu cannot be reached, Copilot refuses the call instead of running it unchecked. See [Approvals → Copilot CLI sessions](docs/user/approval-inbox.md#copilot-cli-sessions-experimental).
- **A new Settings → Sidebar tab with opt-in switches for the sidebar tree, all off by default.** The first one, **Deeper indent**, sits checkouts and the sessions under them 4 px further in, and the tree guide and the selected-session bar move with them, so the tree reads less flat. With it off the sidebar looks exactly as before.
- **Group worktrees under main (Settings → Sidebar, off by default).** `main` stays on top and every other checkout, the idle worktrees row and the Shelved section fold under one **Worktrees · N** row, folded until you open it (remembered per repository, folded by the collapse button, opened when a session inside it is revealed). The chevron lines up with the checkout icons and what is inside is not indented further. A second switch, **Show state on the Worktrees row**, gives that row the bar of the worst session inside it (failed, then needs input, then working), so a folded group still tells you when something needs you. With both off the sidebar is unchanged.

### Changed

- **The sidebar badge for new panes from an agent is now a button that takes you there.** Click it to jump to the newest tab an agent opened in that repo, in the right checkout and with the tab shown; click again for the next one, and the badge goes with the last. Right-click it (or press the context-menu key or Shift+Enter) for a list of all of them, with title, checkout and age. The number on the badge is now exactly the number of tabs wearing the "new" dot, so the two always agree.
- **Harnu now runs on Electron 45, and needs macOS 13 (Ventura) or later on a Mac.** Electron 39, which Harnu used until now, stopped receiving Chromium security fixes in May, so this brings those fixes back. Electron 45 no longer supports macOS 12 (Monterey), so a Mac on Monterey cannot run this version. If a desktop notification fails to show, Harnu now writes the reason to its log instead of failing silently. The folder picker (Add folder, and the folder fields in Settings) now opens in your Downloads folder.

### Fixed

- **Browser panes driven by a session no longer pull Harnu in front of the app you are typing in.** On macOS and Linux, a session opening, switching, hiding or closing tabs in a browser pane (several panes running tests at once made it worse) could bring Harnu's window to the front and take your keyboard from another app. While Harnu is in the background it now moves no keyboard at all. When you come back to it, the keyboard goes where it would have gone had Harnu been in front: to the tab the session brought forward, or to the app if the page that had it is gone. A click you make on the way back still wins
- **The card-move toast now tells you only about moves you did not make, and never stacks.** Dragging a card on the board, Close, the one-click fix on a stale card and the card window's Move no longer pop a "moved" toast over your own action. When an agent or a dispatch moves cards, there is one toast on screen: a second move while it is still showing grows its title ("2 cards moved to Review") instead of adding another toast, however far apart the moves are
- **Sort folders by Name now reads A to Z by the name you see.** A group of worktrees (or folders sharing a parent directory) was placed where one of its members sorted, not where its own name sorts, so a group could sit out of order. Groups now sort by their shown name, like every other row. Most recent first is unchanged
- On macOS you can move the window from the top of the sidebar again, including the corner next to the window buttons and the space between the sidebar's buttons. Before, with the sidebar shown, only the empty part of the tab strip could drag the window
- On macOS a click on the dimmed backdrop of a dialog always closes it, even over the top of the sidebar or the tab strip, instead of moving the window
- A session Harnu starts for one step of a mission, from this version on, keeps its mission verbs when it is resumed: after a usage-limit pause, after you select it once it was parked, or after Harnu restarts. Before, a resumed worker either had no Harnu verbs at all or was asked for a `sessionId` it was told never to pass, so it could not read its mission or record what it checked. A step session started by an earlier version still resumes as before
- **A days-and-times automation can no longer be saved with more than 12 times, a time that is not `HH:MM`, or days that are missing, repeated or outside Sunday to Saturday**, whichever way it is written. Harnu itself now checks this, not only the form and a session's commands.
- **An automation you delete from a session now disappears from the Scheduler right away**, also when the Scheduler was opened before anything had changed. It used to stay on screen until the next 30-second refresh.
- **A session can no longer add projects to an automation without asking you.** Changing an automation's list of projects from a session now always stops to ask, like changing its prompt, so an automation allowed to act or reach the network can't spread to folders you never approved. The question lists the projects it has now and the ones it would run in after the change.
- **The session's worker list now says what it lists.** `list_workers` shows only the automations that run every N minutes, each under its first folder; its description now points to `list_automations` for days-and-times automations and every project.

## 2026-12-08

### Added

- Sessions now say when Harnu cannot see their state instead of guessing. A session Harnu started that has sent nothing within its deadline (30 seconds for Claude Code) shows a crossed-out wifi icon, "no signal", on its sidebar row and its tab, rather than a gray idle dot; it keeps running and the icon goes away with its first event. A session that fails to start never shows it. A session whose agent reports that it cannot tell its state shows a dashed gray ring, "state unknown". Hover either for the explanation
- **A Scheduler worker can run on days and times.** Under **When**, choose _On days and times_, turn on the days and list up to 12 times. **Only if** limits runs to the hours you set, and **If missed** (under **More**) says whether a time that passed while Harnu was closed or your computer slept runs once or is skipped.
- **One worker, up to 20 projects.** Add projects as chips under **In**. The worker shows a row under each of its folders, with that project's own next run, pause and history, and a paused project says why on its chip.
- **Sessions can create automations on days and times, in several projects.** A session can now create, list, edit and delete automations with their days and times, projects, hours and _If missed_ setting. Every project is checked against the folders you blocked for agents, and `act` mode, network access, prompt edits and deletions still ask you first. Creating a worker the old way still works and points the session to the new command.

### Changed

- Agents are no longer limited to 300 board writes per day, so a large archive or regroom finishes in one go
- **Agents can name a session as `claude:<id>`.** The session list an agent reads through Harnu now says which agent program each session belongs to (`provider`), gives its id in that longer form (`qualifiedId`), and says whether Harnu runs it (`owner`). Every command that takes a session id accepts the id with or without the `claude:` prefix, including session links inside a new mission's steps. A mission's session id or session link with a prefix Harnu does not support, a typo such as `claud:` included, is refused rather than saved as a session that never matches. Ids already stored in missions and orchestrator arms keep working unchanged. Nothing in the app looks different; this prepares Harnu for agent programs other than Claude Code.
- Scheduler workers now live in `automations.json`. An older Harnu still reads `schedulers.json`, which keeps your workers as they were before this update.
- A Scheduler run that comes due while two are already going now waits and starts when one ends, instead of being skipped. After the computer sleeps, a missed run happens once: workers you already had still run it, and workers created since this update wait for their next time. A worker whose folder is gone is paused, not switched off, and resumes by itself when the folder is back.

### Fixed

- **A new session can no longer take over another session started in the same folder.** When two sessions began in one folder at about the same time (one from **+ New session**, one from a terminal or another tool), the new row could attach to the wrong conversation. Harnu now gives every session it starts or forks its id up front, so each row waits for its own conversation. A tool approval that was still waiting when its session ended now leaves the Approval Inbox at once, instead of staying until it timed out.

## 2026-12-07

### Added

- **A card that changes column now says so, with a small animation.** When a card on the open Roadmap board moves, by your drag, a Close, or an agent or dispatch, a toast names the card and where it went ("T702 moved to Review", or "moved back"), and a tiny two-column board shows a card sliding from one column to the other. Several cards moving within a second share one toast ("3 cards moved"). It follows your theme, and with reduced motion turned on it shows the still end picture. A drag that trips the In Progress limit shows only the limit warning, as before

### Changed

- Your first folders show sooner on launch. Harnu reads just the start of each recent transcript to list them, then finishes reading those transcripts right after, so the title and details of a recent session that is not open can update a moment after its row appears. Sessions that are running are read in full from the start, so their status is right from the first rows

### Fixed

- **Typing no longer stalls while Harnu refreshes missions.** Every mission refresh (the Mission dropdown, an agent listing its missions, the background check every minute) used to read and parse every card of the Roadmap board again, once per mission. On a large board that froze typing and terminal output for up to a few seconds at a time. Harnu now keeps the cards it has read and reads again only the ones that changed on disk, so a refresh with no card changed reads none.
- **Terminal rows no longer stretch block art; more lines fit.** Every terminal row was drawn 1.55 times as tall as the font, so the Claude Code mascot looked stretched and block characters showed gaps between rows. Rows now match the font's own height: block art joins cleanly, and about half again as many lines fit in the same space (48 rows instead of 32 in a typical window).

## 2026-12-06

### Added

- **Harnu tells you when a mission step stalls or holds commits with no pull request.** While a mission is open, Harnu checks its steps once a minute, with no extra session or watchdog. When a running step's sessions have been quiet for over an hour (a step waiting on one of your blockers, a blocker that clears itself, an approval or a question you have not answered is not flagged), or a step's worktree holds commits on a clean tree and no pull request, you get one Activity notice that opens the mission's leader. Each situation is said once, even after a restart; several found at once in one folder make a single notice that leads with the count. The step also waits on you in the Mission dropdown, right after your blockers (**Step "…" has no PR: dispatch the shipper** or **Step "…" has stalled: look at its session**, with **Open step**), and when it is the next thing the mission owes it is the mission's card in Your move. It leaves by itself once the step moves on or the mission closes, and agents see the same item in the mission's waiting list.

- **Harnu offers, once, to remove the old delivery watchdogs.** Scheduler workers that run `/harnu:delivery-watchdog` are no longer needed now that Harnu watches missions itself, but they keep running until you decide. When you have any and Your move is Live, one card says how many there are. **Keep them** closes it and removes nothing; **Review** opens a dialog over the Scheduler listing each one with its folder, cadence, runs in the last 7 days and whether its folder still has an open mission, all ticked. **Remove {n}** deletes only the ticked ones, with their run history. Either answer is final: the card is not offered again.

- **A dispatched card moves to Review when its PR opens.** Before, a card stayed In progress after its session opened a pull request, and kept its slot under the In progress limit until you dragged it. Now Harnu moves it to Review with the PR number as evidence, right away when a Claude Code session runs `gh pr create`, and, for a card dispatched to its own worktree, within a couple of minutes for a PR opened anywhere else (the browser, Codex, by hand). Draft PRs count, nothing is ever moved to Done, and the In progress chip has a per-repository switch to turn it off.

- **A notice can be said once.** A session's `notify` call can now carry a `key` that names the news. The same key in the same folder stays silent for 7 days, so a Scheduler worker that sees the same thing every five minutes tells you once instead of every time. Notices without a key behave as before.

### Changed

- **A delivery no longer sets up a watchdog worker for itself.** The bundled `orchestrate-delivery` skill stops telling the leader to create a Scheduler worker, since Harnu now raises a stalled or parked step on its own. `delivery-watchdog` is still bundled, for a sweep you ask for by hand.

- **Scheduler workers pause instead of turning themselves off.** A worker that loses the network, hits a GitHub outage or reaches your usage limit no longer counts it as a failure: it tries again after 1, 5, 15, then 60 minutes (or when the limit resets), and tells you once if that lasts a day. When `gh` or Claude is signed out, the worker pauses at once, one notice names the command to sign back in, and it resumes by itself within 5 minutes of you doing so. Three real failures in a row now pause the worker instead of switching it off: its row reads **paused**, with a **Try again** button, and its on/off switch stays yours. A worker an older version switched off stays off.

### Fixed

- **The macOS download opens again.** The `.dmg` on the GitHub release was built without a valid code signature, so macOS called the downloaded app damaged and refused to open it, while a copy built locally worked. Release builds are now ad-hoc signed. They are still not notarized, so the first launch still needs the Gatekeeper step in the install notes.
- **Removing a worktree whose folder is already gone no longer fails.** When a worktree folder had been deleted outside Harnu, **Remove worktree** showed an error saying the folder could not be found. Harnu now takes it out of the sidebar quietly, since there is nothing left to remove.
- **The sidebar starts filling sooner after launch.** Before reading your folders, Harnu puts them in order of recent activity. With many sessions on disk, that step could stall for more than ten seconds behind the rest of startup; it now finishes in under a second, so the first folders appear several seconds earlier.

## 2026-12-05

### Changed

- **The Roadmap board opens with room to breathe.** When the folder is split into several groups, opening the board now fills the main area with its group, so you see every column instead of a narrow slice. Press `Cmd/Ctrl+Shift+M`, or double-click the empty part of its strip, to bring the split back.

## 2026-12-04

### Added

- **Questions are in Needs you.** A session that asks you something now has a row in the sidebar's **Needs you** section, under the agent confirms and tool calls: the question, its folder and session. Click it to open the session and answer. The section's count and age include these rows, and a session never shows twice: while Harnu holds a tool call for it, only that row shows.
- **Preview tabs for files, like VS Code.** A single click on a file in the Explorer now opens it in a preview tab, its name in italics; the next file you click replaces it, so browsing a folder no longer fills the strip with tabs. Double-click the file or its tab, or start editing it, to keep it open. Each group has one preview tab. When the Explorer is the tab on screen, the preview opens in the group beside it (or a new one), so the Explorer stays in view and you can keep clicking through files. Files from the Explorer's search (File…), transcript links and an agent's `open_file` still open normal tabs, so they never replace what you are previewing.

### Changed

- **Plan usage resets show the minutes.** The usage panel now says "resets in 1h 56m" instead of rounding down to "resets in 1h", and "resets in 2d 5h" for the weekly window, so you can tell how close a reset really is.
- **Needs you is the one place you answer a waiting session.** The Fleet panel no longer has Allow and Deny on its cards. A card that needs you keeps its place at the top with an **Open in Needs you** link, which opens Needs you (expanding the sidebar if needed), scrolls to that session's row, flashes it and puts the keyboard there.
- **The Fleet opens by itself only when a session fails or gets stuck.** A session that needs you (a tool call or a question) no longer pops the panel open: you hear of it through Needs you, its sound and system notification, and `Cmd/Ctrl+Shift+A`. The Fleet icon still turns amber, and its "Needs your input" toast stays. A panel that opened by itself closes once nothing has failed or is stuck.
- **The context % in the footer is the context warning.** The percentage next to the model name now turns yellow from 80% and red from 95%, and the separate "near /compact" and ">200k tokens" chips are gone. The percentage counts against the session's real context window, so a 1M-token model (Claude 5 and later, or a `[1m]` model) no longer reads as full at 200k tokens.
- **Hover the Usage icon to see your plan usage.** The bar-chart icon in the footer now opens its panel (the 5h and 7d meters, reset times and cost) when you rest the mouse on it, and closes it when you move away, instead of showing a one-line tooltip. Clicking still opens it, and keeps it open until you click elsewhere or press Esc.
- **Closing a session's tab tells you it is still running.** The first time you close the tab of a session that is still running, a short note says the session keeps running in the background, that its row in the sidebar opens it again, and that "Close terminal" in its menu ends it. It waits while a browser page is on screen, and a note a page took down shows again on a later close. Once read, it never shows again.
- **Tidier menus, one job each.** A tab strip's `+` now also holds **Today's note**, and its dots menu adds **Open in your editor** and **Pull requests on GitHub** (greyed out, with the reason on hover, when the folder isn't on GitHub) under a divider after the views.
- **A shorter folder menu.** Right-clicking a folder now opens with Open in your editor, Open folder, Rename and one **Show hidden sessions** row that shows the older and the archived sessions together. The agent switches moved into **Agent access ▸**, the worktree items into **Worktree ▸** (which can open its own **Set parent folder ▸**), Startup options and memory into **Folder settings ▸**, and New subfolder / Open subfolder into **Subfolder ▸**. New session, New terminal, Today's note, PR Stack, Walks and Pull requests on GitHub left the menu for the strip's `+` and dots, Focus is the button on the folder header, and "Open WORKTREE.md" is gone (open it from the Explorer).
- **A shorter session menu.** The session menu no longer has Roadmap board (use the folder menu or the strip's dots) or No flicker mode (still a command you can give a shortcut). Remote control shows no explanation under it, and Promote to orchestrator shows a one-line hint with the full explanation on hover.
- **Clicking a file's name in the Explorer opens it.** Before, only the eye icon did; the eye still works and opens the same preview tab.

### Fixed

- **Session from a tab strip's `+` menu opens the session.** Choosing **Session** in a strip's `+` menu and pressing Start in the New session dialog created the session but left the previous one on screen, so the new one seemed never to open. It now opens and is selected, as with `Cmd/Ctrl+N`.
- **New session always shows you a session.** When the folder already had a New session you had not typed into yet, pressing New session could do nothing, for example when that session's tab sat in another group. It now brings that session's tab forward, or opens a tab for it if you had closed it.
- **The `+` sits right after the last tab.** A tab with a long, truncated title no longer leaves an empty gap before the strip's `+`. In a narrow group the active tab still fits and shows its icon.
- **The Fleet panel fits its content.** It still keeps its height while your pointer is over it, so nothing jumps under the pointer, but once the pointer leaves it shrinks to the cards it lists instead of keeping a tall, empty space.
- **The footer names Mythos sessions.** A Claude Mythos session now shows as "Mythos 5.2" next to the context %, instead of its raw model id.
- **Turning off agent access on a folder reached through a symlink now ends the agent's typing approval.** For a folder such as `~/code` that links to another disk, turning off "Let agents read terminals I open" or "Let agents read browser panes I open", blocking the folder or removing it could leave an approval you had already given in place. It now ends, as it always did for other folders.
- **Agent calls that name a folder through a symlink are judged where the folder really is.** With "Ask before agent actions" on, a call naming a known folder through a symlink is no longer refused as outside your workspace, a block on the folder covers that spelling too, and a symlink inside a known folder that points somewhere else is refused.
- **A diagram changed the moment it opens shows the change on macOS.** A canvas written by an agent right as its pane opened could miss that write on a Mac, and your next Save could undo it. The pane now picks it up.
- **Cleanup shows folder names in their own case on macOS.** A worktree nested inside another one is listed with its real spelling instead of in lowercase.
- **`Cmd+W` closes what you are working in on macOS, a terminal included.** It used to do nothing while a session or terminal had the keyboard, which is most of the time. Now it closes that tab; a session keeps running in the background. On Linux and Windows a terminal keeps `Ctrl+W` for deleting a word, and `Ctrl+Shift+W` closes the tab from there.

## 2026-12-03

### Added

- **Drag tabs where you want them.** Drag a tab between two tabs, onto another group, or to an edge of a group to split it; a line or shaded box shows where it will land, also over terminals and browser pages. Esc, releasing outside the window or switching windows cancels with nothing changed. A moved tab keeps its shell, page, scroll and unsaved edits.
- **Tab menu, middle click and tab keys.** Right-click a tab for Close, Close others, Split right, Split down and Expand to window. A middle click closes a tab and pastes nothing. `Ctrl+PageDown` / `Ctrl+PageUp` switch tabs, `Cmd/Ctrl+Shift+W` closes one and `Cmd/Ctrl+Shift+T` reopens the last one you closed, from a terminal or a browser page too. A reopened session is shown, never started twice; a closed shell comes back as a new shell, and Harnu says so.
- **Every tab strip has a `+` and a dots menu.** `+`, right after the last tab, makes something new: New session, Terminal, Browser and File… (the file browser opens with its search ready; the file you pick opens as a tab, or the tab that shows it comes forward). The dots at the right end open the folder's views: Roadmap board, PR stack, Review this branch, Walks, Explorer and Today's note. Both act on the group whose strip you used, stay in place when the tabs scroll, and work from the keyboard (arrows, Enter, Esc gives your keys back).
- **A folder's view has the `+` and dots menus too.** With only a folder on screen there are no tabs, so the thin strip above its view now carries the same `+` and dots menus as a tab strip: Browser, File…, Walks, the file browser and Today's note are one click away, and what you open there appears as a tab of that folder.
- **Rename a session from its tab.** Double-click the title of a session's tab to rename it in place: Enter keeps the name, Esc puts the old one back. The Rename menu entry and its shortcut do the same on the tab.
- **Open in your editor, Open folder and Pull requests on GitHub are in the folder's right-click menu.** The GitHub row is always there, so the menu never jumps: it is greyed out until Harnu has read the folder's `origin`, and stays greyed out when that `origin` is not on github.com.
- **The footer follows the session you work in, and its right side is a row of icons.** The bar at the bottom shows the session tab you focused last in the folder on screen, also while a file, a terminal or a browser has the focus. Its right side now holds icons only, each with a tooltip, in a fixed order: Fleet, Claude status, memory, Scheduler, Cleanup, GitHub, Usage, and the Activity bell in the corner (it moved there from the top bar, with a small dot instead of a count). The colour says the state and the tooltip says the rest; every icon is always there, so nothing appears later and pushes the others. The Orchestrator and custom-provider badges moved from the top bar to the footer, right after the model. In a narrow window a detail that does not fit is hidden whole, never cut, the least useful first and the model last. Clicking a file or the strip of another group keeps the footer on the session you were in; it moves only when you show a session's tab or click inside its terminal.
- **A checkout row shows how many tabs its folder has open.** A small tab icon and the number sit at the right of the row ("3 tabs open here" on hover), nothing when there are none. The row keeps its height and nothing else on it moves. An idle worktree, listed under **n idle worktrees**, shows its count the same way.
- **A folder with no git shows its tab count on its own row.** It has no checkout row, so the same icon and number sit right after the folder's name, clear of the Focus button and of the session count.
- **A view comes back as you left it.** After a trip to another folder, or after its tab was hidden behind another, the Roadmap board shows the same filter text, kind chips, grouping and scroll, and a New card you were writing is still in the dialog when you open it again. The PR stack keeps its pan, zoom and open card, and Review its selected lines, folded files and scroll. Closing the tab forgets it. If what you left is gone (the diff moved, a card closed), the view starts from the nearest place that still exists instead of a wrong one.
- **A half-written review survives a close.** The comments you were writing in Review come back when you open Review again on the same branch, after closing it or pointing it at another card and back. Sending the review or Cancel clears them.
- **The Roadmap board, the PR stack and Review are tabs.** Each opens as a tab of the folder you asked from, next to your sessions, so you can split, move and maximize it like any tab, and keep a board beside the session that works on it. Each folder has its own board, PR stack and Review, and switching folders never changes what an open one shows. A Review's fresh-session companion opens beside it and closes with it. A view you are not looking at stops refreshing and makes no GitHub calls until you show it again. In a narrow group the views' headers and filter bars wrap onto another line and their menus and panels stay inside the tab, so nothing they offer is cut off; a review or bounce note you were writing is still there when you come back from another folder.
- **What a session opens never gets in your way.** A file, canvas, terminal, browser, guided walk or session a session opens now goes to the tab group you used last, behind the tab it shows; with a single group, a second one opens on the right; the Folder View you are reading stays on screen, and the folder's badge tells you a tab is waiting. Your keyboard stays where you were typing, in a terminal or on a page, and no group switches what it shows. The tab keeps a small dot until you see it, and gets it back when a session types into that terminal, drives that page or updates that live panel out of your sight.
- **Side panes are tabs.** A shell, a browser, a file, a canvas, a folder's memory, the file browser and a guided walk now open as tabs in the group you are working in, next to your sessions, so you can split, move, resize and maximize them like any session. Moving a tab never restarts what is in it: a shell keeps its process, a browser its page and its own page tabs, a file your unsaved edit. The side panes you had open come back as tabs after the update, and a pane an agent opens shows up as a tab with a small accent dot without taking the screen.
- **Sessions as tabs, in groups you split freely.** The main area now shows the sessions of the folder on screen as tabs. The split button at the end of a strip opens a new group to the right (Shift: below) and moves the tab there; drag the line between two groups to resize them, double-click it to share the space again, and double-click the empty part of a strip (or press `Cmd/Ctrl+Shift+M`) to let one group fill the area. No group gets smaller than 280 by 160 pixels. Only the group you are in marks its active tab with the accent line. Each folder keeps its own layout, also after a restart. Closing a session's tab keeps the session running.
- **The Fleet opens by itself when a session stops.** When a session you cannot see starts to need you, fails or gets stuck, the Fleet panel opens above the footer within about two seconds, wherever you are in Harnu, even over Cleanup, the Scheduler or a browser page. It never moves your keyboard: typing in a terminal, an editor or a dialog carries on. Sessions already waiting when Harnu starts only colour the icon, and a session that flickers opens it once. Every new question, request or failure opens it again, even from a session you just answered, even a second after Harnu starts. When it opens for a stop, that stop's toast goes away, since the panel says the same. Over a browser page, click the page: the panel closes and the page gets your keyboard back as soon as it is live again.

### Changed

- **A session tab's right-click menu is shorter.** It leaves out Open in new tab and Roadmap board (the dots menu has it), and the Remote control and Promote to orchestrator explanations are the tooltips of their rows. The menu always fits the window, and in a short one it scrolls inside itself. The session's menu in the sidebar is unchanged.
- **The top bar is gone.** Its actions moved to the tab strips' `+` and dots menus, the folder's right-click menu, the footer and the sidebar: the button that hides the sidebar sits at the left of the sidebar toolbar, and while the sidebar is hidden the top-left strip starts with the button that shows it again (on macOS it leaves room for the window buttons, and the empty part of the top strips moves the window). The mission pill now sits in the tab of the session you work in, after its title, as `4/21 ⚠ 3`; the tab keeps one width so the pill never pushes the close button, and a session in no mission shows no pill. The Mission dropdown keeps its width and opens under that tab from the pill or its shortcut, with or without a mission, also while a file has the focus. A saved shortcut for an action that no longer exists is ignored quietly.
- **Esc no longer closes the board, the PR stack or Review.** They are tabs now: close one with its tab's close button or `pane.close`. The menus open or focus the tab instead of toggling it; Esc still closes System Monitor, Cleanup, Usage, the Scheduler and Containers, and a dialog or filter inside a view still takes its own Esc. Opening a session from the board, or a worktree from the PR stack, now leaves the view open.
- **The panel on the right is gone.** With side panes as tabs, the Topbar's panel button and its shortcut (`Cmd/Ctrl+Alt+B`) are removed. Expand to window now expands the group you are in, and leaving the folder ends it; `F6` moves between groups and stays inside a maximized or expanded one.
- **The split layout setting and tucking the session away are gone.** Free splits between tab groups replace them: the side panes always sit on the right, Settings → Appearance no longer has **Split layout**, and the Topbar layout button and the tuck shortcut (`Cmd/Ctrl+Shift+J`) are removed.
- **A session opened to the side is a real session.** A session you open next to the one you are on (**Open in new tab**) now runs as that session itself, not as a separate copy: it can be parked and woken like any other, it comes back with its scrollback after a window reload, agents can message it, and selecting it in the sidebar moves the same running terminal into the main pane instead of starting it a second time. Closing its pane only stops showing it; the session keeps running and stays in the sidebar, where you close it as usual. When it ends, the pane shows `[session ended]` like the main pane instead of closing itself.
- **Every session on screen counts as one you are looking at.** Harnu no longer parks a session that is on screen, in the main pane or in a side pane, even under a maximized neighbour. While Harnu's window has the focus, a session you can see (shown with nothing over it) is marked as seen, sends no notification at all (the silent toast it used to get is gone), is not read aloud and is not listed in **Return here**. A session behind a takeover, under a maximized or expanded pane, or not shown still does all of that.

### Fixed

- Pressing Enter or Space on the head of **Needs you** or **Return here** now only opens or folds
  that section; it no longer also opens or folds the folder under the sidebar's keyboard cursor.
- **A terminal shown again comes back at its last line.** A session or terminal tab that was hidden while its group got shorter (a split, a smaller window, maximizing another group and back, another folder) came back scrolled up by the rows it lost, its last lines and prompt out of view until you pressed a key. It now comes back with its last line in view, resized once, without the old screen flashing first; a terminal you had scrolled up stays at the text you were reading, and full-screen programs such as `less` are unchanged.
- **A window too small for your tab groups scrolls with Harnu's own scrollbar.** It used the system bar, a light track in the dark themes; it is now the thin bar the rest of the app uses, shown when you point at the area, in every theme.
- **Settings and messages no longer talk about helper panes.** The **Expand hides** hint says what it does now (expanding a group hides the sidebar, or leaves it where it is), a terminal that cannot start says "Terminal failed to start", and a tab whose session is gone offers **Close tab**.
- **Floating panels: each tab group is its own island.** With Settings → Appearance → Floating panels on, every tab group now has its own border and rounded corners, with the same even gap between groups as around the rest of the window, instead of one box around all the groups with thin lines inside. The gap is the handle: hover it for the grip, drag it, or double-click to reset. With the setting off nothing changes.
- **Letters typed after closing a web page never go to a terminal in another group.** After you clicked a terminal, then typed in a page of another group, closing that page by its `x`, `Ctrl+W` or `Cmd/Ctrl+Shift+W` sent what you typed next to the terminal and made its group the active one. The keyboard now stays with the page's group: the next tab there gets it, and only a click, Tab or a key you press moves it elsewhere.
- **The browser toolbar's tooltips show while you type in the page.** Back, Forward, Reload, Device mode and the zoom buttons opened their tooltip under the page you were typing in, where it could not be seen. A tooltip now opens on the side of its button where there is no page (above the toolbar), and a long tab's tooltip that has no room whole is widened, then ends in an ellipsis inside the room there is.
- **No tooltip during a drag.** A tooltip closes when you start dragging a tab, and none opens while you hold a mouse button or a drag runs.
- **Browser pages stay still while anything moves.** A page shown as a still picture during a divider drag, a layout animation or a tab drag no longer comes back live while another of them is still running, and after a tab drop it comes back only at its new place.
- **`Ctrl+W` no longer quits Harnu on Linux and Windows.** With the keyboard outside a terminal it closed the session tab and then the whole window, because two menu items shared the key. It now closes the tab only, and no two menu items share a key, your own bindings included.
- **F6 reaches browser pages.** `F6` and `Shift+F6` now move the keyboard into a browser page and back out of it, and clicking in a page makes its group the active one.
- **Closing a web page no longer loses your keyboard.** When the page you were typing in closes (by its `x`, a key, a middle click, its menu or `Ctrl+W` inside it) or is hidden, the tab that comes up in front gets the keyboard, so `Ctrl+Shift+T` and typing work at once without a click.
- **Letters typed right after closing a web page reach the next page.** With another page next, the first letters typed within about a tenth of a second of `Ctrl+W` or `Cmd/Ctrl+Shift+W` were lost; they now reach the page that comes up.
- **Settings and the Mission dropdown opened from a web page take your keys.** Opened by their shortcut while you typed in a page, no window had your keyboard and Esc did nothing. Any dialog, menu or list a shortcut opens from a page now takes your keys, and Esc gives them back to the page. A click outside the Mission dropdown on an empty spot also gives the page its keys back.
- **A tooltip no longer takes your keys from a web page.** With the pointer resting on a tab while you typed in a page, a tooltip that reached over the page made every key go nowhere until the pointer moved. The tooltip now draws under the page you are typing in.
- **A web page is never drawn over a menu or dialog that is open.** A page opened while a popover, a toast or the Fleet panel covered its group showed over it for a moment, and a page still loading covered it in white until it had loaded. It now waits behind, with the group's background in its place, and shows when the layer closes.
- **Closing a web page gives the next tab your keyboard, whatever comes next.** When the page you were typing in closed and another page came up in its place, your letters went nowhere unless you had used `Cmd/Ctrl+Shift+W`. Now the x, a middle click, the tab menu, `Ctrl+W` inside the page and a page closed by an agent all hand the keyboard to whatever comes up: a session, a terminal, a file, a view or another page.
- **A shortcut pressed in a web page opens things you can type in.** `Cmd/Ctrl+Shift+F` from a page drew the jump palette's cursor but sent every key, Esc too, to the page. Anything a shortcut opens to type in (the jump palette, the command palette, a rename, a dialog) now takes your keys, and Esc gives them back to the page.
- **The Mission dropdown gives your keyboard back to what had it.** Closed by Esc or by its pill, it left the keyboard on the pill. It now goes back to the terminal, file or page you were in, like every other menu; opened from the pill with the keyboard, it goes back to the pill.
- **A web page no longer stays blank under a popover.** A page that opened just as a popover, the Fleet panel or a toast covered it could show an empty area until that closed. Its picture is now taken again once it has drawn. A page that is still loading when it gets covered stays empty until the layer closes.
- **Esc on a tab's or a session's menu gives your keyboard back** to the terminal, file or web page that had it, instead of leaving it nowhere. The strip menus and the Mission dropdown now really give a web page its keyboard back too.
- **The Roadmap board and Review keep their scroll** when their group splits, moves, resizes or is maximized.
- Updates that arrive while the sidebar is still loading your folders are no longer lost. Worktrees listed by git (including ones with no session yet) and their repo groups now appear on launch instead of staying missing until the next change, and a session running outside Harnu shows its real status right away instead of looking idle. Sessions removed, renamed or updated, subagents, and folders added by an agent during that time are also applied once the list has loaded.
- **A tab strip's menu keeps its keys.** With a `+` or dots menu opened by a click, the arrows, Enter, Space, Home, End and Tab now go to the menu, never to the Claude Code session typing behind it, and the menu closes if a full-screen view covers its strip. When a web page had the keyboard, Esc or the menu's own button gives it back to that page.
- **The Mission dropdown stays with its tab.** It hangs from the right tab when a notice opens it on another session, follows that tab when you pick another session or move the sidebar or a divider, and opens under the top edge when that tab is hidden behind a maximized group or a full-screen view. Esc gives the keyboard back to the file, page or terminal you were in, instead of moving you to the pill's group. Its shortcut, once you bind one, also works while a terminal has the keyboard, and the key never reaches the terminal.
- **Terminals keep their size when a full-screen view or the folder page comes and goes.** The thin strip shown at the top then no longer pushes the sessions underneath, so Claude Code is not redrawn each time.
- **A narrow group shows the start of its active tab.** A tab is never wider than the group's strip, so the mission tab of a 280-pixel group keeps its icon and the start of its title.
- **On macOS, the window buttons get their room in an expanded view,** a strip full of tabs still has a bit of space to drag the window, and a maximized group's tabs are no longer caught by the drag areas of the groups underneath.
- **The tab you work in no longer hides at the end of a crowded strip.** It comes into view when you pick it, when its group gets narrower and after Harnu starts again; a strip you scrolled by hand stays where you put it until one of those happens.
- **A browser page no longer takes your keyboard.** When a session opened a page, sent it to another address, reloaded it, or the page redirected itself or asked for the focus, the page took the keyboard, even out of sight, and most of what you were typing in a terminal, an editor or another page was lost. Keys now go where you type. A page you send somewhere yourself, from its address bar or its back, forward and reload buttons, gets the keyboard as before.
- Closing the last tab a session opened beside yours no longer drops the keyboard from the terminal you were typing in.
- A tab's dot stays until the tab was really drawn on screen: clicking a session while the Folder View held a file a session had opened cleared the file's dot without you ever seeing it.
- A session opening a file it names in another way (`./report.md`, `docs/../report.md`) now goes to the tab already showing it instead of opening a second one.

## 2026-12-02

### Added

- **Your move starts from the moment you switch it on.** Switching **Settings → Your move** from Off to Observe or Live now ignores everything written before that moment: the first check of a session leaves out older entries, a session you last typed in before it is not checked until you type in it again, and the cards filed before it close with the reason "started fresh" (mission cards and questions parked in a session stay open). Going from Observe to Live and back keeps the moment. **Start fresh from now**, under the mode, moves it to now: it says how many cards it will close, asks once in place (Cancel takes the button's spot, so a double click closes nothing), and the closed cards stay in the list for 7 days. If Your move was already on, nothing closes until you press it.
- **The Fleet in the footer.** A Fleet icon at the right of the footer replaces the session count. It has no number: its colour says the most urgent thing happening (amber when a session needs you, red when one failed or is stuck, green while agents work), and hovering it says the counts in words ("Fleet: 2 need you, 1 failed, 8 working"). A click opens the Fleet panel above the footer: sessions that need you, failed or are stuck are cards with what they wait on (the whole pending command, the question or the failure) and their folder, with **Allow** and **Deny** while Harnu holds the request; the others are one line each, folded after four. Click a card or line to open the session. The order button turns the order around inside each state, and the filter hides states from the list only (the icon and the counts still see everything; a hidden urgent session shows "1 hidden by the filter" with **Show all**). Both keep the choices you made in the old Fleet rail. The panel closes with its `x`, the icon or `Esc`, never by itself.

### Changed

- **Return here** in Your move mode Live now shows one row per session instead of one card per
  question: the session's name and folder, the question that has waited longest, how long it has
  waited and how many cards the session has. Cards from automations share one **Automations** row.
  The heading counts rows, and its tooltip says how many sessions and cards. Click a row to open its oldest card; the session's other cards are rows under it and
  open in place. While the section is open its order holds, and a card you deal with stays where it
  is, dimmed, until the pointer and the focus leave, so nothing jumps under your pointer. A card that
  arrives for a session you have open is counted at once and shows up when the pointer and the
  focus leave. An open session has a thin line above and below it. The keyboard walks it as one stop
  with the arrow keys, **Show … more** included, and those keys no longer also move the sidebar's
  cursor. Modes Off and Observe are unchanged.
- A folder you had focused on stays focused while the sidebar fills in at launch: it shows as soon as it arrives, and the focus is only dropped when the scan ends without it, never after a scan that could not read your project folders.

## 2026-12-01

### Added

- **Colored code in view mode.** Opening a code file with the **eye** icon in Browse files (or any file an agent hands over) now shows it with the same syntax colors, line numbers and folding as edit mode, instead of a plain gray block. It is read-only: you can still select, copy and search it (`Ctrl+F`), and the **Edit** button unlocks the same view, colors kept, with all the multi-cursor keys. A `.txt` file and Markdown stay as before (wrapped plain text and rendered prose).
- **Syntax colors in the file editor.** Opening a `.vue`, `.php`, `.ts`, `.js`, `.json`, `.css`, `.scss`, `.html`, `.py`, `.sql`, `.yaml`, `.rs` or Markdown file in edit mode now colors the code, and a `.vue` or `.php` file colors each language inside it (template, script and style; HTML and PHP). Code files also get line numbers and code folding, and the languages above close brackets, quotes and tags for you; Markdown and `.txt` stay plain prose without a gutter. Each language loads the first time you open a file of that kind, so Harnu itself starts no slower. The colors follow your theme, with new `syntax` colors in every built-in theme; themes installed from an extension keep the default theme's syntax colors for now.
- **Edit any file like in VS Code.** Edit mode of the file pane (notes, files opened from Browse files, files an agent hands over) is now a real code editor instead of a plain text box. You get several cursors (`Ctrl+Shift+↓/↑` or `Ctrl+Alt+↓/↑` add one on the next or previous line, `Alt+click` adds one anywhere, `Alt+drag` draws a rectangle, `Esc` goes back to one), `Ctrl+D` to select the next match and `Ctrl+Shift+L` for all of them, `Alt+↑/↓` to move a line, `Shift+Alt+↑/↓` to copy it, `Ctrl+Shift+K` to delete it, `Tab` / `Shift+Tab` to indent, and `Ctrl+F` for find and replace with a regex option. It follows your theme and switches colors with it. Saving, the unsaved-changes prompt and the stale-file banner work as before. Prose files (`.md`, `.txt`) wrap long lines; code files do not. Syntax colors for code files come in a later update.

### Changed

- The sidebar shows your folders while the rest load. On launch with hundreds of project folders, your pinned folders and the ones with the most recent session activity appear within seconds and the others fill in behind them, while the Rescan icon at the top spins (hover it for "Loading folders…"), instead of an empty sidebar until every transcript was read. Folders are added in growing steps, so the window keeps responding while hundreds of them load (no long freeze, even with many repos and worktrees). Nothing you already see moves while it fills in, a session you start meanwhile stays, and Harnu stays responsive while it scans. If Harnu cannot read your Claude projects folder, the folders already shown stay and the sidebar offers a Retry (it no longer shows the "Welcome" screen for that). The welcome screen only appears once the scan has ended with no folders.
- Faster startup with many project folders: on launch, Harnu now reads only the first 64 KB of old transcripts whose project folder no longer exists, instead of every transcript in full. Titles, folders and your recent sessions look the same; the details of those old sessions are filled in quietly in the background, and only while you are not typing.
- Faster startup with many project folders: Harnu no longer runs a `git` check on folders that were deleted from disk, and the remaining checks no longer wait for the slowest one in their group.

## 2026-11-25

### Added

- **Focus on one folder.** A target button on a folder header (shown on hover or keyboard focus, also **Focus this folder** in the folder menu) narrows the sidebar to that folder. The **All folders** row pinned at the top brings the full list back and says how many other folders there are, how many need you and how many failed. Selecting a session of another folder leaves Focus, and the focused folder is remembered across restarts. On a narrow sidebar that row drops its less important words first, so the needs-you and failed counts stay readable; keyboard focus follows you in and out.
- **Needs attention** at the top of the sidebar lists the sessions that need your input or have failed, from every folder, one line each: waiting ones first. Click a row to go to the session. It disappears when nothing needs you.
- **Needs you** and **Return here** now sit at the bottom of the sidebar, above Add folder, folded to a line with the count and the age of the oldest item, and gone while empty. `Cmd/Ctrl+Shift+A`, the **Open approvals** command and a click on the system notification open Needs you (and expand a collapsed sidebar); it never opens by itself. A pending `Bash` approval shows the whole command on its own line, however long (other tools show a path, a first argument or their name), with Allow and Deny under it, at every sidebar width.
- A checkout with something happening in it now has a thin coloured bar down its left edge, covering its row and its sessions: dim green while an agent works there, amber when a session needs you, red when one failed. Idle and finished checkouts show nothing, and neighbouring checkouts never share a bar.

### Fixed

- Worktrees with no session no longer disappear from the sidebar after the window reloads.
- **Your move** no longer piles up hundreds of old cards. A newer turn of a session replaces the cards of its earlier turns once you have typed in it since they were filed (unanswered questions stay until you reply, however long the agent keeps working); a card nothing new happened to for 7 days closes as expired; a mission has one card (its next item), and none once its record has been untouched for 7 days; and a card whose folder or session transcript is gone closes (a stopped session's card only when its folder is gone; a worktree Cleanup shelved does not count as gone). Harnu applies this to the existing queue when it starts. Closed cards stay in **Settings → Your move** for 7 days with the reason.
- Sessions an agent launched (dispatched executors, verifiers, shippers) no longer reach the **Your move** queue until you type in them: the prompt they were launched with was being counted as something you had written. Cards already filed for them close when Harnu starts, for sessions Harnu can still tell were launched by an agent.
- **The bake-off author sandbox keeps skill references out of its working copy.** The mission v4 mockup files and tests that name the skill are excluded from the sandbox archive.
- Opening the Usage Dashboard no longer freezes Harnu when the turn ledger is large. The ledger, which corrects the estimated cost with the totals Claude Code measured, is now read off the main process, so typing and terminal output keep flowing while the dashboard loads. In tests with a large ledger and measured costs in use, the app could previously stop responding for more than a minute. The numbers are the same as before.

### Changed

- **Tooltips now open almost at once.** Hovering a button, option or label with a tooltip shows it after a quarter of a second instead of the system's one-second wait, and moving along a toolbar shows the next one immediately. Every icon-only button now has a tooltip, including the close and navigation buttons that used to have none. Tooltips also appear when you reach a control with the keyboard.
- **Light themes are easier to read in the sidebar.** The working bar of a checkout no longer fades into the guide line beside it; the selected-session bar is blue where the orange one looked like a failure (Light, Catppuccin Latte, Gruvbox Light); and branch names, folder names, counts and the amber needs-you text are darker. Across the whole app in these themes, small grey text is darker, and so is amber (GitHub Light keeps its amber). Dark themes look as before.
- A folder with nothing to commit now reads **clean** in the Folder View and in the folder hover card (it read “no changes”).
- **The Folder View is slimmer.** Clicking a folder header now shows its name, branch, git summary, path, its actions and, when the repo has a board, one roadmap line. The KPI tiles, the worktrees table, the sessions list, "Where we left off", the activity chart, the card the branch owns and the roadmap's card list are gone from it. PR Stack, Open in your editor and Open folder moved under the **…** button.
- Drill-in is gone: the depth button in the sidebar header, its screens and the `sidebar.cycleDrillDepth` shortcut are replaced by **Focus on one folder**. A shortcut you had bound to it is now ignored.
- The Fleet rail on the right is gone, with its minimized strip, divider, state filter, order toggle and mission-grants strip: fleet state is in the sidebar, and grants are listed and revoked in **Settings → MCP**. The `Cmd/Ctrl+Shift+B` shortcut and the commands that only drove the rail are removed. The interceptor still records its preview (shadow) log, but its **Would-have** list and the **Review shadow log** button are gone from the screen for now.
- Hover, selection and keyboard focus in the sidebar now show a bar on the left and brighten the row label, without filling the row or moving its contents.
- The sidebar is now a flat checkout tree. Each repository or folder has one header, with the main checkout first and its worktrees flat below it, and each checkout's sessions under it, joined by a thin guide line. Parent-directory groups and the indented worktree lineage are no longer drawn (**Set parent folder** is still in the menu).
- Worktrees with no listed session fold into one **n idle worktrees** row. The main checkout always keeps its own row, and a worktree that gains a session comes out of the fold on its own.
- A folder header shows a ring for the hottest session inside it, stays on screen while you scroll its checkouts, and opens the folder's view when clicked. Only its chevron collapses it. Clicking a checkout folds or unfolds its sessions.
- Counts and chevrons share one slot at the right edge: you see the count at rest and the chevron on hover or keyboard focus, with nothing moving.
- The mission chip on a session row is now just **⚠ n** (what the mission owes you); hover the row to see the mission's progress with it, as **2/5 · ⚠ 7**. The orchestrator crown has its own place at the right edge, and the subagent count is what opens and closes the subagent rows.
- The collapse button in the sidebar toolbar now steps through three levels (everything open, sessions folded, folders folded), with dots under the icon showing the level. It works the same while a text filter is on, and a folder you close then stays closed until you change the filter.
- **New session**, **Show older** and **Show archived** moved from the folder row's hover icons into the checkout's right-click menu. **Rename repo**, **Reset name** and **Clean up** are in the folder header's right-click menu.

## 2026-11-24

### Added

- A session can now record what it checked on a mission criterion instead of asking you in chat to tick it. On a criterion of yours, or on one it built itself, `mission_settle_ac` stores a claim with the evidence, and the mission's waiting list says how many claims wait for your yes. Nothing is settled until you accept it. A session Harnu started to work on a step can record claims on that step too. The Accept button in the Mission dropdown is not there yet; for now **Mark done** still settles your own criterion.
- **Quick notes.** Press `Cmd/Ctrl+Shift+N` to open today's scratch note for the selected folder, ready to type in the Markdown editor with the cursor at the end. Each day gets its own file, `.harnu/notes/YYYY-MM-DD.md`, in the repo's main checkout, so every worktree of a repo shares the same notes. The first note of a day starts with a `# YYYY-MM-DD Notes` header; opening it again reopens the same file untouched. If the note is already open, the shortcut switches it to edit mode and puts the cursor back in it, keeping any unsaved edits. A folder that is not a git repo keeps its notes in its own `.harnu/notes/`. Also in the Topbar (the notebook button next to Browse files), the folder right-click menu (**Notes → New note for today**), the Folder menu and the command palette. See [Quick notes](docs/user/notes.md).
- **All notes picker.** `Cmd/Ctrl+Alt+N` (or right-click the Topbar notebook button, or **Notes → All notes…** on a folder) lists every note of the repo, newest first, with today always on top. Type to filter by date, use the arrow keys and `Enter` or a click to open a note, `Esc` to close.
- Both note shortcuts show up in **Settings → Keyboard Shortcuts** and can be rebound there.

### Changed

- **The Mission dropdown is easier to read.** It now sizes itself from your window (45% of its width, from 420 up to 760 pixels, and as tall as the window allows), keeps the title, progress bar and next step in place while only the list scrolls, and draws the progress bar as one segment per milestone. A timeline joins milestones, steps and criteria (green where done), titles say when work started, finished or was blocked, and a step's links are folded behind **Links · N**.
- Closing a Markdown pane with unsaved edits now asks **Save**, **Don't save** or **Cancel** instead of just showing a toast, for every Markdown pane and not only notes. If a save fails, the pane stays open. Reload and link navigation keep their toast.
- Quitting Harnu while any Markdown pane has unsaved edits now asks first and names the files, even when confirm-on-quit is off. If agents are working, the same prompt lists them too. Choose **Cancel** to go back or **Quit without saving**; there is no "Don't ask again" for this one.
- Opening a fifth Markdown pane now recycles the oldest pane without unsaved edits instead of dropping a draft.

### Fixed

- **A session dispatched for a mission step now joins the mission by itself.** Cards started by `submit_manifest` or the board's Dispatch button were never attached: the step stayed "to do", the session was refused with `NOT_ATTACHED`, and the card kept a `synthetic-…` session id that nothing could open. Now the session can use its mission tools from its first turn, the step shows it, the card carries the real session id, two cards drained into one folder no longer swap steps, and a board dispatch into a new worktree holds the tools of its step like the other paths. If a session cannot be attached, you get one Activity notice and one "surprise" line in the mission Log that name the card. The card's "dispatched with" note and its session id can no longer overwrite each other. Neither can editing the card's body, or moving it to Review, while its session boots.
- **A verifier can no longer be dispatched as the builder by mistake.** `submit_manifest` accepted a `verifier` role and quietly started a builder. The manifest and the board's Dispatch now refuse it and point at `create_session`.
- Reopening the Usage Dashboard is much faster while sessions are running. A transcript that grew since the last look is now read from where Harnu stopped, not from the beginning; the totals are the same as a full re-read. The first load after this update still reads everything once, to rebuild the saved cost cache.
- Opening the full Usage Dashboard no longer freezes Harnu. Your session transcripts are now read in a background thread, so typing and terminal output keep working while the dashboard loads. The first load still takes as long as before.
- Half-written copies of the usage cost cache, left behind when Harnu quit while saving it, are now deleted.
- A Markdown pane that opened straight in edit mode (a new note, a new file from Browse files, a scaffolded `WORKTREE.md`, the keybindings file) now comes back in view mode after a restart, instead of opening in edit and taking focus from the session terminal.
- **Your move no longer fills with questions from sessions you never typed in.** The queue is now judged only for sessions where you wrote at least one message. Sessions Claude or Harnu started to do work (dispatched executors, verifiers, scheduler and steward runs) get no judge card until you type in them, and the first message you type makes them count from then on. Stopped-session, mission and human-gate cards are unchanged. On the next start, Harnu also closes the open judge cards of sessions you never typed in, so the queue drops to your own sessions.
- **Typing no longer freezes after days of uptime because of Your move.** The store behind Your move copied and re-serialized every card on each read and each write, so with several thousand cards a single hook event could block the app for half a second. Reads now share one read-only snapshot, a write that changes nothing does no work, and a one-card change rewrites the file in about a tenth of the old time (10,000 cards: read 12.6 → 0 ms, one-card write 71 → 10 ms, no-op 30 → 0.2 ms).
- **Closed Your move cards are now kept for 7 days, not 30.** After that they are dropped, now also while the app stays open (hourly), so the stored list is bounded by the cards still open plus the last week's closed ones. Cards older than that are removed the first time you start this version.
- **Settings → Your move no longer freezes while it renders every card.** The list now loads 25 cards at a time from the app, with Previous page / Next page and a range ("26–50 of 7,432"), instead of drawing the whole history at once.
- **Missions no longer re-read every mission file on each poll.** The mission feed, the mission
  list and the hibernation sweep used to read and parse every mission file of every repo (closed
  ones too) each time they ran, which took about a fifth of the app's main thread. A mission file
  is now parsed once and reused until it changes on disk, concurrent mission lists share one read,
  and hibernation no longer reads mission files on the main thread at all (BUG-278).

## 2026-11-23

### Changed

- **Guided walk: a spinner while the session works on your correction.** After you mark a check Failed, the "Waiting for my correction" line now leads with a spinning loader until the session sends its one correction, so you can tell it is working rather than stuck.

## 2026-11-23

### Changed

- **The guided walk pane and the Walks library are easier to read.** The body text (the
  check's steps, where to look, what you should see) is now 14px instead of 12.5px, the
  quieter lines 13px, and the small uppercase labels are no longer under 11.5px. The
  order of importance on screen is unchanged.

### Added

- **A- / A+ text size for guided walks.** The header of the walk pane and of the Walks
  library has two buttons that step the text through four sizes. With the pane focused,
  Ctrl/Cmd `=` makes it larger, Ctrl/Cmd `-` smaller and Ctrl/Cmd `0` goes back to the
  default. The choice is remembered across restarts, is shared by both panes, and
  combines with the Interface scale in Settings.

## 2026-11-21

### Changed

- **Browse files now shows gitignored files.** Files and folders matched by
  `.gitignore` (`node_modules`, build output, `.env` and the like) are now listed in the
  tree, drawn faded so they stand apart from the files git tracks. Only `.git`
  stays hidden. Option/Alt+clicking a gitignored path in a transcript now reveals it
  too. The search box still skips gitignored folders, so a search stays fast.

## 2026-11-20

### Fixed

- **Clicking a link Claude prints in a session opens it again.** Recent Claude Code versions print links as terminal hyperlinks, and clicking one showed a "Do you want to navigate to…? WARNING: This link could potentially be dangerous" prompt that opened nothing, even after OK. Those links now open straight in your browser, like any other link in the terminal, and Option+click on a pull request link still shows it on the PR Stack when that setting is on.

## 2026-11-19

### Changed

- **The agent connection is now one small pulsing icon instead of a text pill, in browser panes and in terminal headers.** Point at it (or Tab to it) and a tip names the session and says what it is doing: "Driving this tab · localhost:8080", "Reading" or "Typing". The unplug button stays next to it, and **Paused** and **Disconnected** keep their text pills. In a pane with tabs, the tab the agent is driving shows an accent dot in place of its page icon, also when the tab is collapsed to its icon.
- **The agent icon's tip now always stays inside its pane**, wrapping instead of being cut off at the left edge in a narrow terminal, and the icon sits 4px from the tab strip with its Disconnect button right beside it.
- **Everything in a browser pane's header now sits on one centre line**, whether the pane has one tab, several, a `+N` overflow button or an agent connected, and its buttons use the same corner radius as the rest of the pane.

### Added

- **A session can now use tabs in the browser panes it opens.** `browser_open` with the id of a pane the session opened adds a tab to it (up to 8, in that pane's own cookie jar, never in a pane you opened or a live panel) and returns the tab's `tabId`; the tab loads in the background so the page you are watching does not jump. The verbs that read, navigate or act on a page take an optional `tabId` and otherwise use the active tab: reading and navigating work on a tab you are not looking at, while a screenshot or any input brings the tab to the front first and tells the session. `browser_list` shows each pane's tabs, and `browser_close` with a `tabId` closes just that tab. Your approval to drive a site belongs to one tab, so a session working in another tab asks again.
- **A new browser tab, and a new browser pane, now open on a start page instead of an empty one.** With the address field ready for you to type in, it lists **Running in this folder** (the published ports of the folder's Docker containers and the ports that programs started in its Harnu terminals are listening on, each named and marked with where it comes from; a server reachable only on your network address shows as `address:port`) and **Recent** (the last 8 sites you opened in the folder's browser panes, newest first, with their title and address). Click a row or a tile and it opens in the same tab. A section with nothing to show is left out. Recent keeps up to 50 sites per folder in a file in Harnu's data folder, without the query or fragment, with long token-like pieces of an address hidden and sign-in or password-reset style addresses never kept; a session's own pane never adds to it. Finding what a terminal started works on Linux and macOS; on Windows only Docker servers show. Documented in `docs/user/browser-pane.md`.

## 2026-11-18

### Added

- **A browser pane now has tabs.** A pane holds up to 8 tabs that share its logins: sign in once and the pane's other tabs are signed in too. With one tab the header looks as before, plus a **+** button; with two or more, a tab strip takes the place of the globe and the title, the tab you are in opens into the address bar with no coloured line, and **+** adds a tab and puts the cursor in its address field (at 8 tabs it is greyed out and says "Tab limit reached (8)"). When the tabs do not fit they shrink in steps, then show only their icons, and the ones that still do not fit move behind a **+4**-style button that lists every tab. **Right-click a tab** for New tab to the right, Reload, Duplicate, Move to a new pane (the tab becomes its own pane below), Close other tabs and Close tab. **Ctrl+T**, **Ctrl+W** (Cmd on macOS), **Ctrl+Tab** and **Ctrl+Shift+Tab** act on the focused browser pane's tabs, before the page sees them, and **Ctrl+W** closes the tab instead of the session while a browser pane is focused. Documented in `docs/user/browser-pane.md`.
- **The Browser button in the Topbar adds a tab instead of one more pane.** With a browser pane already open in the folder it adds a tab to the one you used last and puts the cursor in its address field; with none, or at 8 tabs, it opens a pane as before, and **Shift+click** always opens a pane. A pane a session opened is never picked. "Used last" is the pane you last clicked into (its header, address bar or page).
- **A browser pane that cannot load a page now says why, instead of showing a blank page.** When a page fails to load (a dev server that is not running, a mistyped address, no connection, a bad certificate) the pane shows a short title, one hint line, the error code and **Reload**. On your own machine (a `local` address) there is also **Reload when it is up**: Harnu checks the port every 2 seconds and reloads the page the moment something answers, so you can start the server and just wait; the button reads "Waiting for localhost:8000…" while it checks, and a second click cancels. It stops by itself after 10 minutes and whenever you navigate or close the tab. A page that was merely cancelled (for example by clicking another link) never shows the error. A session reading a pane that is showing this error gets the error code instead of an empty page.
- **A tab with no address shows an empty page with the address field ready to type in.** The start page that fills it with your running servers and recent sites arrives in a later change. A session's browser pane never shows it.
- **Drag the divider past its limit to tuck the session away, and bring it back from a thin edge strip.** Pull the divider between the session and the split about 80 pixels beyond its 40% floor and it arms (accent divider, dimmed session, a hint and a dashed marker at the floor); release and the whole window goes to the split, with its panes side by side, while the session keeps running with its size untouched. Released too early it springs back. A strip stays where the session was, with its state dot: it widens on hover to show the session's name and **Click or drag to bring it back**, and turns amber with a blinking dot and a **Needs you** tag when the session needs you (it never opens by itself). Click it, press `Enter`/`Space` on it, or drag it out to bring the session back; `Cmd/Ctrl+Shift+J` (or **Tuck the session away or bring it back** in the command palette) does it from the keyboard, and closing the last pane of the split brings it back too. It works side by side and stacked, is remembered per folder for the session and cooperates with maximize and expand to window. With **Floating panels** on, the strip is its own thin island: a 4px rounded bar with the same gap to its neighbours as every other panel, whose colour is the session's state (amber and blinking when it needs you), still as easy to grab as before. Documented in `docs/user/sessions.md`.
- **"Test it" in the Mission dropdown now starts a guided walk.** The small **Test it** button appears where you owe a check by hand: on an open step with a criterion of yours still open, on a milestone with a step waiting on you, and, once the mission is ready to close, as **Test the whole mission** in the footer. Press it and the dropdown closes while Harnu asks the mission's leader to write the walk (waking it if it is parked, or starting a session with the mission summary when no leader can be reached); the walk then opens in the side stack. With a walk of that source already running, the button brings its pane back instead of asking again. The request tells the session what to read and the walk contract, so it works even with the `walk` skill switched off.
- **The `walk` skill now ships on by default, so a plain sentence opens a guided walk in any session.** Say "walk me through what we just built" or "test PR #48 with me" in a session that never switched anything on, and it writes you a walk in the walk pane instead of a list in the chat. It is the one bundled skill that starts on; you can still switch it off in **Settings → Skills**, globally or per project, and your choice sticks across updates. It carries the same rules as `step-by-step` (never perform a step, never ask for a secret, never tick a criterion for you) and checks whether a walk already exists for the source before writing another. When a session finishes a feature it may also ask you once, in one line, whether you want a walk: **Walk me through it**, **Test it end to end** or **Not now**; it never starts one on its own and never asks for a trivial change.
- **A mission now opens in a dropdown under the Mission pill in the top bar, not in a pane.** Click the pill (or press the same keyboard shortcut) and the dropdown shows the mission's title, how far it is, the one thing that waits on you, and the steps. It does not take a pane from your session any more. Esc, a click outside or the pill again closes it. The pill gains a small arrow that turns over while it is open. A session in no mission now shows a quiet "No mission" pill that opens the list of the folder's missions to attach to, so that list always has a door. A row in Activity and **Open mission** on a Your move card open the dropdown on the mission they name.
- **A guided walk now opens as a pane beside your session.** When a session writes you a walk (say "walk me through what we just built" or "test PR #48 with me"), it opens in the background in the folder's split stack and takes you through the checks one at a time. It opens on a roadmap of every check with a **Start with 1** button; then you see one check at a time under **Check 3 of 9** and a thin strip with a cell per check. Each check says what to do (with every command ready to copy), where (links that open the PR, the file, the page or the folder), what you should see (with a picture you can enlarge), and what the session will check from its side. You answer with **Done** (`Enter`), **Failed** (`F`: one line, plus a screenshot you can paste, saved with the walk), **Back**, **Skip** or **Explain more**; **I didn't get this step** asks the session to say it more simply. After a failure the session gives one correction and you try the same check again, as often as you need. If the session's own check disagrees with your Done you see what it ran, expected and found, and can try again or follow anyway (unverified). At the end the close-out lists how every check was verified, what is still yours (a mission's criteria are shown with a link to the Mission, never ticked for you) and a summary you can copy. A walk survives closing the pane, a restart and a parked session; if no session can take your answers, the pane says your progress is saved and **Resume the session** sends them again. Documented in `docs/user/guided-test-walk.md`. The list of past walks, re-running one from it and exporting it are not built yet.
- **The Walks library: every guided walk is kept and can be opened, re-run or exported.** Open **Walks** from the library icon in a walk pane, from a folder's menu or from the top bar. It lists the repo's walks, newest run first, with where each came from, the date of its last run and how it ended ("4 of 6 passed", "in progress, check 4 of 9", "not walked yet"). **Open** shows a finished run read-only as it was when it ended (what you wrote, your screenshots, the session's correction and its findings), with a selector for the walk's other runs; on a run in progress it continues it. **Re-run** starts the same checks again with a quiet "last time: passed / failed / skipped" on each one, never touching the earlier runs, and opens the run in progress instead when there is one. **Export markdown** writes the walk, its images and your screenshots into the walk's own folder and opens the file, never overwriting an earlier export. A row's menu has **Delete…**, which asks once and says when a run is in progress.

### Changed

- **A link or script that opens a new window now opens a tab, not a new pane.** The tab opens right of the page that opened it, in the same pane and with the same logins, and you go to it; Ctrl+click (Cmd+click on macOS) opens it in the background. As before it happens only if you clicked, and one click opens one tab. At 8 tabs the window is refused and the pane says "Tab limit reached (8). Close a tab to open more." In a session's pane the new tab belongs to that session's pane.
- **Subagent rows in the sidebar now say what each subagent did, and finished ones fold away.** A session that ran dozens of subagents used to list dozens of identical "subagent / done" lines. Each row now reads the subagent's own description (falling back to a one-line summary of its task), the agent type shows as a small dimmed tag only when it is known, and every finished subagent collapses into a single **N done** row you can open. Running subagents stay listed above it, and the fold starts closed.
- **Closing a guided walk now settles the mission criteria it verified, so you do not tick them twice.** When you finish a walk of a mission (or end it early), each criterion of yours that was checked by two signals, your **Done** and the session's own read-only check agreeing, is settled for you, with the walk, the run and the check named as the reason. Done alone still settles nothing, and neither does any key. A check that had nothing for the session to check from its side, a caveat, a skipped or failed check, a check that names no criterion, a criterion that a second session or another person settles, and one that a pull request or CI settles all stay open. The close-out now says it row by row ("criterion settled by this walk" or "criterion still open: ...") and the **Still yours** card lists only what is left, with the link to the Mission where you tick it. A closed or removed mission is left alone. The `walk` skill now asks the session to name the criterion on every check that answers one.
- **Each kind of notification now has its own sound.** One blip for everything was impossible to trace by ear, so Harnu now plays four: a rising pair of notes when something **asks you** (a session needs input, an approval waits in the Inbox, a mission waits on you), a bright jump up when a session **finishes**, two low muffled thuds when something **breaks** (a session failed, `main` went red) and the soft chime you already know for **just so you know** (a review is waiting, usage reset, the daily budget, a new Claude Code version). A mission that owes you several things in one check plays only the most urgent. The **Sound** switch is now the master for every sound, including the Approval Inbox and mission cues, which used to ignore it, and under it **Settings → General** has one mute per kind. Opening the Close mission dialog no longer plays a chime: you just opened it yourself. Documented in `docs/user/settings.md`.
- **Closing a mission now says it leaves the Topbar**, with the choice titled "How to close it" and the button reading "Close mission" (a discard still reads "Discard"). The optional reason stays.
- The notice for a mission whose leader session is not open here now points you to the Mission pill, not the Mission pane.
- **A session that opens a walk is now told whether the pane really opened.** `walk_open` answers `opened: true` once the app shows the pane (before, it was always false because the pane did not exist), so a session can say the walk is in front of you only when it is.
- **The Mission pane is gone.** A mission now lives only in the dropdown under the Mission pill in the top bar, so nothing opens in the side stack any more, and there is no "Sessions" section or "Continue in a new session…" button to look for. A layout saved by an older version that had the Mission pane open opens without it, with nothing left blank. Sessions still work on a mission as before; they just are not listed for you.
- Messages that used to send you to the Mission pane now name the Mission dropdown: the refusals an agent gets when it tries something that is yours to do, the guides and skills that tell you where to tick or approve something, and the notice for a mission whose session is not open.
- **A walk waiting for a parked session now says "Waking the session…" instead of flashing an error.** The error state used to appear after 6 seconds, but a parked session can take about 40 seconds to wake. The pane now stays on the check with one quiet line and shows "The session is gone" only after about 45 seconds.

### Fixed

- **A state tooltip in the Mission dropdown no longer stays floating after the list scrolls.** Scrolling the list with the wheel used to leave the tooltip of a state dot ("Done") hanging over other rows until you moved the pointer, and a tooltip shown by keyboard focus stayed on screen after its row scrolled out of view. Any scroll now hides it at once, it comes back when you move the pointer onto a dot or move focus to another row with the arrow keys, and it is never drawn for a dot that is scrolled out of sight.
- **A mission no longer keeps "Fix the main branch" after main went green again.** The warning used to look only at the CI of the merge commit of a finished step, so a red merge stayed red for good even when a later commit fixed the branch. Now it asks whether the branch is red right now: when the tip of the base branch (or any commit after the red merge) is green, the item disappears from the waiting list and its Your move card closes. While the branch really is red you get one item per branch, naming the first step merged since the last green commit instead of every merged step. Harnu reads the branch tip once per branch per refresh and respects the GitHub budget.
- **You can now select and copy the text of a guided walk.** In the walk pane and in the Walks library, the check title, each step (a command or a URL to paste), "You should see", the failure hint, the undo line and the past runs' text can be selected with the mouse and copied with Ctrl+C; buttons, the progress strip and the header stay as they were. While text is selected, the single-key shortcuts (`F`, `B`, `S`, `E`, `L`) are paused so a letter never ticks an outcome by accident, and `Esc` clears the selection first. Dragging across a link, a copy button or Done no longer presses it.
- **A guided walk now keeps commands and links out of the prose, so you can copy and click them.** A session writing a walk used to put a whole command, a local address or an undo command inside a sentence, where you had to select it by hand. Now a command to paste lives in its own block with a **Copy** button, an address is a link, and a command in an undo line (the one **Back** leads with) is a copy chip. A walk whose step text, expected result, failure line or undo contains an `http(s)://` address is refused, with a message saying where it belongs, so the session fixes it before you ever see the walk.
- **A pull request waiting for your review no longer drops out of a mission's waiting list between refreshes.** About once a minute GitHub's pull request list was not ready in time, and a mission whose pull request Harnu had not yet recorded (an older mission, or a pull request found only through its worktree) briefly read as having none, so the "Look over the pull request" item vanished and came back on the next refresh, chiming each time. A read that returns nothing now repeats what the last read showed. A pull request with failing checks stays out of the list on every refresh as well, instead of reappearing when the read is missed.
- **The mission chime no longer repeats every few seconds when nothing new waits for you.** A pull request waiting for review that dropped out of the list for a poll and came back used to sound the chime again each time. A waiting item that returns within five minutes is now treated as the same one; it still chimes if it is new or more of them wait.
- **The Ask box in the Mission dropdown is one box, not a box inside a box.** The question field no longer draws its own border inside the box around it; it sits flush, and the box's border turns to the accent colour while you type.
- **Guided walks: four gaps found by the new smoke test are closed.** A link whose file or folder was deleted after the walk was written is no longer drawn. The agent's correction now stays in a past run's notes after you press Try again. A screenshot in a past run's notes opens in the walk's own lightbox instead of the Markdown viewer. On a re-run, the rows the walk author had pre-closed now show their "last time" hint too. Separately, a message sent to a session whose `claude` process died on its own is no longer counted as delivered: it waits and is sent again when the session comes back.
- **The Mission pill keeps its label in a narrow window.** The top bar now reserves room for the pill, so the session name shrinks first (to a short stub) and the buttons on the right move into the `…` menu, before the pill is squeezed. In the very narrowest layout (800 pixels wide with both side panels open) there is still not enough room for the whole label, so close the Fleet panel to see it; nothing spills over the panel next to it any more.
- **The walk's close-out now reads properly for one or many.** Before, it said "1 skipped are listed above"; now it says "1 skipped check is listed above" or "2 skipped checks and 1 unverified check are listed above", in English and Portuguese.
- **The browser pane's address field now shows one focus border, not two.** Reaching it with the keyboard used to draw the global focus ring around its own accent border; now only the accent border marks it.

## 2026-11-17

### Added

- **A session can now write you a guided walk.** Say "walk me through what we just built" or "test PR #48 with me" in any session and it can save a list of checks for you — what to do, where, and what you should see — for a feature, a pull request, a branch, a board card or a mission, with four new always-available verbs (`walk_open`, `walk_extend`, `walk_report`, `walk_get`). A script that breaks a rule is refused whole, with every broken rule named. Your answers (Done, Failed with your own line, Explain more, and so on) come back to the session as short `[harnu-walk]` messages that wake a parked session, and one no session could take is kept with the walk on disk and sent again, even after a restart. The pane you walk it in is not built yet, so for now the walk is saved but not shown.

### Fixed

- An older campaign now reads right in the new Missions right after you upgrade. Before, a campaign with many chapters could show steps under the wrong chapter, vanish from the sidebar and Activity until something was written to it, forget which chapters were waiting on an earlier one, and count a chapter as done when its final check had never passed. Now an old step id (given with its chapter's mission) means the step it always meant, the campaign shows up in the sidebar and in Activity straight away, a chapter that needs something an earlier chapter has not delivered shows what it is waiting for, and each chapter's "Delivered and verified" step is visible and keeps the chapter from counting as done until the chapter is delivered, so the count matches what the old version showed. The first change you make to a campaign now keeps every detail of the old files (check ids and authors, who asked to close, step order); the old files are still never touched.
- An old step id from an older campaign now means the same step in every place it is used, not only when an agent attaches or ends. Marking a criterion done, clearing a blocker, dispatching a step, and an agent's add-criterion, link, log and blocker calls all read the id together with the chapter's mission id, so they act on that chapter's step and never on another chapter's step that happens to have the same number.
- **A mission from an older version no longer hides things it is waiting on you for.** Before, an unticked check or an unsigned human step could go unseen on a step that had not started, either because the pull request's status could not be read yet (offline, `gh` down, rate-limited) or because the step had no pull request, card or start time. Now they show in **Your next step**, on the pill and the chip, in **Your move** and in Activity, whatever state the step is in. An older chapter that was delivered with a close request, but still had unticked checks, keeps those checks open and now also asks you to close the chapter, instead of counting as done and staying silent. A mission you already closed as delivered is unchanged.
- **Every open mission of a repo now gets its sidebar chip and its Activity row.** Before, only the first 20 missions of a repo were read, so a 21st mission got no chip and no alert even when it needed you.
- **A chapter that waits on two or more chapters now says so in the Mission pane.** Before, "Waits for" showed nothing when a chapter needed more than one earlier chapter; now it names each of them (in English and Portuguese).
- **An older campaign no longer asks you to mark a chapter "handed in as delivered" before it is.** Before, every chapter whose work was still going (locked or not) showed a "Mark done" item for a delivery that had not happened; now only what an active chapter really owes is shown, and a delivered chapter shows its own close request.
- **A chapter that was delivered now counts as done in an older campaign's progress, as it did before.** Before, a delivered chapter that still had a close request or an unticked check to answer read "waiting for review", so a finished campaign could show 3 of 5 instead of 5 of 5. The close request and the unticked checks are still on your list.
- **The Mission pill and the "Next step" line are now pinned to always show one thing that waits on you** (a pull request to look over, a check to tick, a close). A pane opened before the pull request's state was read can still show nothing for a moment; it fills in on the next poll.

## 2026-11-16

### Fixed

- Approving or declining a re-scope on a mission from an older version no longer rewrites its old file; the change goes to its new copy.
- A mission an earlier version wrote still tells you everything it was waiting for after the old mission view is gone. A new end an agent proposed and you have not answered still shows in the Mission pane with **Approve** and **Decline**, and now also counts on the pill and the chip, gets a card in **Your move** and a row in Activity, and keeps its place if the mission is copied to the new format before you answer. In **Your next step** that re-scope is one line with one **Review it** button (in English and Portuguese), never repeated and never in the agent's English wording. A mission imported from a goal file whose finish line nobody reviewed asks for that review as a blocker of yours. The other things it owed (a choice nobody made, checks, a human step) already came through as blockers and criteria; tests now pin each of them.

- **In a very narrow Mission pane the opened "N more waiting on you" list is readable again.** At about 110 pixels its rows kept a button column and the text shrank until it stacked one letter per line. Now the button moves under the text.
- **Your next step no longer says "Nothing for you right now" above a new Done when that waits for you.** An older mission with a re-scope waiting, or any mission with a proposed Done when, now says "Approve or decline the new Done when" with a **Review it** button that brings the Approve and Decline box into view.
- An existing campaign shown in the Mission pane now counts its delivered chapters as done milestones. Before, every milestone read not started ("0 of 5 milestones done"), even a chapter whose mission was delivered. A chapter that was discarded no longer counts toward the total, and a side quest stays outside it. Nothing on disk changes: the campaign file and its chapter missions are only read.

## 2026-11-15

### Added

- Agents can now create and work on version 4 missions. Six new commands are available beside the old ones — `mission_add_milestone`, `mission_add_ac`, `mission_link`, `mission_set_done_when`, `mission_settle_ac` and `mission_attach` — and `mission_create`, `mission_get`, `mission_list`, `mission_add_step` and the blocker, log and close-request commands accept both shapes. A mission is in one format at a time: the first version 4 command on a version 3 mission makes a version 4 copy and leaves the version 3 file exactly as it was, and an old command aimed at a mission that has a version 4 copy is refused with the new command to use. The Mission pane now has real missions to show, and the hand-off to a new session can be tried on one.

- A session an agent starts for one step of a version 4 mission now gets **its own key and a small set of commands**, so it can report back. A **worker** can read its mission and, on its own step, link a pull request or a page, write to the log and set a blocker; a **verifier** can also settle a criterion of a step it did not build. Before, such a session held no Harnu commands at all. Which session it is comes from the key, not from what it says, so a verifier that built a step can no longer pass as someone else, and a worker can only write its own step: another step, another mission or another folder is refused, with the way out. It can never lead a mission, attach itself or change the plan. The Scheduler's **observe** workers now run on a folder-bound key too: a tick can read its own folder's missions without being attached, keeps every read command it had, can't touch another folder's missions, panes or terminals, and writes to no mission (it can still create and update cards, notify and update a live panel in its own folder). If Harnu can't write that key, including at startup before agent control is up, the tick gets no Harnu commands instead of your main key.

- Handing a step of a version 4 mission to its own session now gives that step a **board card** and attaches the new session as a **worker**, with nothing for you to approve. When the leading agent starts a session for a step, the reply it reads now names the step's card (created in Backlog, or the one the step already had, marked with the mission, milestone and step and carrying the step's criteria) and the worker it attached; if the bookkeeping failed, the session still runs and the reply says why. A dispatch batch can name the step each card is the work of, and the session the board starts for it is attached once it has booted, holding only that step's commands. A step the leader does itself still gets no card, a verifier is attached but gets no card and is not linked to the step it checks, and a closed mission starts no session. The mission's Log now says `Harnu attached a worker to step "…"`, and the lines for what you do (attaching a session, allowing or denying a request) name the mission by its title instead of a session id. The board's own Dispatch button does the same for a card that is already the work of a step: the session is attached to the step once it has booted, and a card dispatched into its own folder gets only that step's commands (a card cut into a new worktree is attached but keeps the full set).

- An agent that **leads no mission** and starts real work is now **reminded to start one**. When it starts its second session, cuts a worktree or sends a dispatch batch, the reply it reads carries one short sentence telling it to create a mission with its steps. It comes once per session, it never stops or delays what the agent asked for, and Harnu never creates a mission on its own: it is a nudge for the case where the agent forgot. An agent that already leads or works on a mission, and any session Harnu started for a step, never sees it. The three commands also accept an optional `sessionId`, so Harnu can tell who is asking.

### Changed

- **The agents' guide to Harnu now teaches missions in one short section.** What every session reads about itself used to spend about 9,700 words on missions, delivery plans and a background helper that no longer exist. It is now one section of under 2,000 words: the sixteen commands, how a plan is written, who settles a criterion, the commands a session Harnu started for a step is offered, how a dispatched step gets its card, and what you press in the pane. It says plainly that a session's id is only a claim, and that **only you decide a hand-off** to a new session: a session never switches itself, and nobody pastes a resume prompt. The skills text agrees, and nothing sends you to a **Mark verified** button any more: you mark a criterion done in the pane.

- **The user guide describes missions on one page.** The Missions page now has four parts: **The pane**, **Acceptance criteria**, **Hand-off** and **Records from earlier versions**. The last one says what happens to a mission an earlier version wrote: it opens in the pane, the first change writes a copy and the old file is never touched. The agent-control page links to it and no longer carries a campaign, a steward or a popover section, and the roadmap board page now says a card can be a step.

- **Every mission now opens in the Mission pane**, including the ones you started before this version. The pill at the top, the chip beside a session in the sidebar, a row in Activity and **Open mission** on a Your move card all open the pane for the session that leads it, and the old progress popover can no longer be reached. A version 3 mission's pill and chip now read like any other ("2/5 · 1 for you") instead of "Step 4 of 9". Nothing is lost on the way: your Your move cards keep their ids, nothing chimes because of the switch, a waiting item or a reminder is not dropped. Looking at an old mission writes nothing; the first time you use one of its controls (mark a criterion, clear a blocker, close it) Harnu makes a version 4 copy and leaves the old file exactly as it was. An old command aimed at a mission that has a copy is refused with the new command to use.

- **Open mission** on a Your move card or an Activity row now opens the mission it names, even when the session leads several, and the sidebar chip, the Topbar pill and the pane all show the same one: the mission you picked in the pane, else the one that waits on you, else the one written most recently (a draft with nothing waiting no longer hides a mission that does). A mission its agent asked to close now lists "Close the mission" in the pane, as its Your move card already did. Your move no longer closes and re-files the cards of a version 4 mission each time Harnu starts, and a duplicate left by an earlier build closes down to one.

- A session that leads **several missions** (every old leader that started more than one) no longer gets an error in the pane. It shows the mission written most recently and a small list above the title to switch to another. After a compaction, an old leader now gets its mission summary too.

- A mission file Harnu can't read is no longer skipped silently: the Activity bell shows one notice that names the file, and nothing that depended on it is closed because it went missing.

- **Missions no longer have a steward.** New missions get none, Harnu adds nothing to your folder's `.claude/settings.local.json` for one, and no `steward` line is written to a mission's Log. The first time you start Harnu after this change it removes every steward an older version left behind (its Scheduler worker and its three hook entries; your own hooks stay) and posts **one notice** in the Activity bell naming the missions affected. No mission file is touched. The Scheduler loses its **Stewards** block with them.

- `rebase_stack` now answers the session that **leads** a version 4 mission, with no steward in between. It still rebases only the branch that belongs to the step, and it still never pushes: the local branch moves and you publish it yourself. A session that only worked a step, or one that isn't attached, is refused. `rebase_stack` also takes an optional `sessionId`, like the other version 4 commands.

- Adding a step to a version 4 mission after the agent has asked you to close it takes the close request back, so you are not told the mission is ready when a new step is still open.

- **The skills Harnu ships now speak version 4 missions.** `mission`, `status`, `report-back`, `orchestrate-delivery`, `delivery-verifier`, `delivery-watchdog`, `spec`, `one-by-one`, `grill-me`, `step-by-step`, `your-move` and `draft-to-prompt` were rewritten, and they are much shorter. A plan is milestones and steps, and every step carries criteria; a second session settles each criterion from evidence; there is no steward, so the session that leads a mission starts its own verifiers, nudges a stalled session and rebases a stack itself, and `delivery-watchdog` is only the read-only sweep. What is yours stays yours: you tick the criteria that only you can judge, answer a blocker with **Done, continue** in the Mission pane, and decide a hand-off to a fresh session (the leader never switches itself, and there is no prompt to paste). Skills are off until you switch them on in **Settings → Skills**, and the Skills user page says all of this in plain words. A new test now reads every skill Harnu ships and fails on a retired word or a verb Harnu no longer has.

- **Activity and the missions that wait on you.** A row in the Activity entry that names a mission now always lands somewhere: it opens the session that leads the mission and its Mission pane, or, when that session is not open in this window, it shows a notice that names the mission and says why it cannot open from here. The entry lists every mission that is waiting on you, with no "Review all" row and no second list to open. A mission you had paused the steward of before this version no longer shows "The steward is paused" as something you owe, and its card in Your move closes by itself, because there is no steward left to resume; nothing else it was waiting on changes, no sound plays, and the mission's file is not touched.

- A steward an older version left in the Scheduler's list never shows as one of your workers.

- The companion's mission card now shows each step's **executors and pull request badges** for a version 4 mission, as it did for the older ones, and a mission file that the companion, the hibernation check or Your move can't read is named in the Activity bell instead of being skipped quietly.

- **The Mission pane now reads at a glance in a small space.** The first screenful is the mission's title and progress bar, **Your next step**, and anything else that waits on you. **Steps and timeline**, **Sessions** and **N more waiting on you** are one click away, start closed, and stay as you left them, even after a restart. The closed **Steps and timeline** line says where the mission is, and **Open step** opens it for you. Nothing was removed.

### Removed

- **The old mission screens are gone.** The mission and campaign popovers, the step rail, the Missions review and bulk-close dialogs, the steward pause dialog and the **Stewards** block in the Scheduler are removed. Every mission, including the ones you started before this version, opens in the Mission pane, and nothing else lists your missions across a repo except the pane's own picker when a session has no mission.

- **The mission steward is gone for good.** Harnu no longer contains the helper that used to wake on mission events, rebase a stack, start a verifier or nudge a session; the Scheduler keeps only your own **Observe** and **Act** workers. The first start after an upgrade still removes any steward an older version left (its Scheduler worker and its entries in the folder's `.claude/settings.local.json`, never your own hooks) and posts the one Activity notice. A session that was already open when you upgraded may still run the old steward hooks; they now answer with nothing. Closing a mission no longer looks for a steward to remove. The **Pause steward** and **Resume steward** actions are gone too. No mission or campaign file changes: a mission that was paused keeps that line in its file, and nothing reads it.

- **The six campaign commands are gone.** Agents can no longer create, read, list, extend, close or hand over a campaign (`campaign_create`, `campaign_add_chapter`, `campaign_get`, `campaign_list`, `campaign_request_close`, `campaign_transfer_owner`), and `mission_create` refuses a call that names a campaign or a chapter, with a message that points to milestones; nothing is written. A large piece of work is now one mission with milestones. A campaign file an earlier version left in `.harnu/campaigns/` is kept and never changed: the Mission pane opens it as one mission with its chapters as milestones in order, and the chapter missions it names open as before.

- **Six more old mission commands are gone, and the old mission code behind them.** Agents can no longer call `mission_link_child`, `mission_set_end`, `mission_verify_step`, `mission_add_check`, `mission_transfer_owner` or `mission_import_legacy`: a session that still does is told the tool is not found, and nothing changes. Each has a replacement (`mission_link`, `mission_set_done_when`, `mission_settle_ac`, `mission_add_ac`, the hand-off in the Mission pane, and nothing for the goal-file import). The mission commands that stay take only the version 4 shape: `mission_create` refuses an older argument (an end of the old kind, a steward, a chapter, a step's `verification`) and writes nothing. A mission an earlier version wrote still opens, every command reads it, and the first change converts it by copy while the old file stays as it was. `mission_update_step` stays in the list but is not built yet: it is refused and writes nothing, so a session adds to the plan instead.

### Fixed

- The "Return here" header no longer wraps onto two lines in a narrow sidebar: when space runs out the title shortens with an ellipsis while the count, the oldest clock and the collapse chevron stay whole.
- An **older mission whose agent proposed a new end** (a re-scope) can be **approved or declined in the Mission pane** again. The popover that used to hold those buttons is gone, so the proposal was still counted on the mission's Your move card, in Activity and on the pill, with nowhere to answer it. The pane now shows it in the same box a version 4 mission uses for a new Done when, with the agent's reason; **Approve** applies it to the old file as before (same change, same line in the mission's Log), **Decline** drops it, and neither creates a version 4 copy.

- A leader that did a step itself, with no other session linked to it, no longer settles that step's criteria as if it were a second session: its check is recorded as a self-check and the criterion stays open.

- The Mission pane no longer clips anything when it is very narrow. It has no minimum width: below about 240 pixels it tightens its padding, wraps or shortens text (the full text is in a tooltip), wraps its buttons and never scrolls sideways, so a pane 110 pixels wide is still readable.

- The progress bar's marker no longer cuts through the count. The count stays on one line (full text in a tooltip) and the marker is a thin line under it.

- A link in an open step no longer breaks in the middle of a word: a long address wraps at its slashes, dots and dashes.

- With Harnu in Portuguese, the next-step box, its list of more things waiting, the headings of the hand-off summary and the count line of the mission picker are now in Portuguese, not English.

- The sample mission uses the pane's own words, and its strip no longer squeezes its note into a narrow column.

- The session a hand-off starts is now named after the mission in the Sessions row, not after the instruction it received.

- The chooser of the missions a session leads now sits under its label and takes the full width, so its text is no longer cut off at about 290 pixels.

- An Activity row of a mission whose leading session is not open here shows a notice that names the mission, and the user guide now says so (it still said an older review opened).

## 2026-11-14

### Added

- The **Mission pane** can now **close a mission**, shows the **small-task shape** and has a **sample mission**. **Close mission…** sits at the foot of the pane for any open mission, and as the button in **Your next step** when every step is done. It opens one dialog with **Close as delivered** and **Discard**, an optional reason, and a list of what is still open (steps not done, blockers, a Done when waiting for you, sessions waiting to join). Those are warnings: they never stop you or disable the button. Closing as delivered confirms the mission's Done when, and the dialog says which; discarding does not. If the door cannot save, the dialog stays open and tells you what to do. A closed mission leaves the pane, and the session shows "This session has no mission" with the list of open missions. A small task (a mission with no milestones) shows its steps directly on the timeline with the criteria taken from the task, and another person's sign-off shows as "Waiting for the designer" with a **Mark approved** button you press when they approve. Because an agent still cannot create a version 4 mission (those commands arrive in a later release), a session with no mission now ends with **See a sample mission**: it shows every state of the pane with made-up data and a **State** chooser, and nothing you press on it is saved.

- The **Mission pane** now lets you **attach a session to a mission**, **answer a session that asks to join one**, and **ask a milestone a question**. A session with no mission shows the folder's open missions, each with **Attach** and who leads it. Attach asks you to confirm first ("Attach this session to “…”? It will be part of the mission, but it will not lead it."), and nothing is written until you do. **Start a new mission** writes nothing itself: it puts one line into that session's prompt asking it to start a mission, and you press Enter in the session to send it. When a session asks to join a mission, the pane shows **Allow** and **Deny**, both on the pane of the session that asked and on the pane of a session already in the mission; you alone decide, and a session that is allowed works on the mission but never leads it. On an open milestone, **Ask** puts your question into the prompt of the session that **leads** the mission, the way **Reference in session** does it (you press Enter there, and the answer shows in that session, not in the pane); if that session is not running, the pane says so and keeps your question. A pane that cannot read the mission now has a **Retry** button. A version 4 mission cannot be created by an agent yet, so these only have something to show when a version 4 mission already exists on disk. Two things are not here yet: Harnu's attention sound for a request to join (it comes with the readers' move to version 4), and Close mission…

- The **Mission pane** now shows **who worked on the mission** and lets you **continue it in a new session**. At the bottom of the pane a **Sessions** line says how many sessions worked on the mission and which one leads ("4 · led by this session"). Open it to see every session: its name, whether it leads or worked, when it started and stopped, and, for one that stopped, the step it stopped at and what it was waiting for. **Continue in a new session…** shows the summary the new session starts from and asks you to confirm. When you confirm, Harnu starts a normal session in your usual permission mode with that summary, attaches it as the one that leads and releases the old one; the old session stays in the list and is not closed. Starting a session can take up to 90 seconds: the window says so and stays open, and if it fails it tells you what to do next and changes nothing. When the leading session's context is 80 percent full or more the pane offers the same hand-off. **Not now** keeps the offer quiet until the context grows by five more points, and does nothing else; with no context reading there is no offer. Harnu never changes who leads by itself. Agents cannot create a version 4 mission yet (the commands for that arrive in a later update), so the row and the hand-off have something to show only when a version 4 mission file already exists in your repo.
- An **open step** in the Mission pane now shows what you need to act on it. A step opens to three parts: a **blocker**, the **acceptance criteria** and **Links from the session**. A step that is blocked shows what it is waiting for, the exact thing to do and how long it has waited; when the blocker is yours, **Done, continue** clears it. The criteria that are already verified fold into one line ("19 criteria verified") and only the open ones are listed, each saying who settles it: **Checked automatically**, **Checked by a second session**, **You** or **Waiting for {person}**. Your own criteria have **Mark done**, and a criterion that waits for another person has **Mark approved** for when they approve. The pull request number on a step is now a link, and an open step lists the links its session wrote (the pull request, the finished page, reports), taken from the links Harnu already collects for that session and from what the agent added to the mission. When a session proposes a new **Done when**, the pane shows it with **Approve** and **Decline**. If a button comes back refused (for instance because the mission changed under you), the pane says what to do instead of showing a code, and shows the latest. Agents still cannot create a version 4 mission (that arrives in a later update), so this appears only for a version 4 mission file that already exists in your repo.

- The **Mission pane** now shows the mission at a glance. Under the title there is a **progress bar** with the count written inside it ("4 of 21 steps done", or "1 of 10 milestones done"), then **Your next step**: one box with what to do and why, and **N more waiting on you** to open the rest in place. Below it is the **tree** of the mission: milestones, then steps, then criteria, each behind a chevron, with a line joining the milestone dots like a timeline (green behind a finished milestone). Only the current milestone opens by itself. An open milestone says how many steps are running, waiting for review and blocked, lists the steps you owe something on first and then the running ones, and folds the rest behind "N more steps". A milestone that has to wait for one that is not the one just before it says **Waits for "…"**. The next-step button for now only opens the step in the tree; marking a criterion, closing the mission and the other actions arrive in later updates. Agents cannot create this kind of mission yet, so the pane only has something to show once a version 4 mission file already exists in your repo.

- A new **Mission pane** in the helper stack, for the next kind of mission (version 4). The mission pill at the top now toggles it: click the pill to open the pane beside your session and again to close it. The pane follows the session you have selected and shows only that session's mission. For now it shows the mission's title, how many steps (or milestones) are done and whether it is ready to close; the rest of the pane arrives in the next updates. The pill reads like "4/21 · 3 for you" (done out of total, then how many things wait on you), and "21/21 · ready to close" when everything is done. Missions you already have keep their popover exactly as before. Agents cannot create the new kind of mission yet, so the pane only has something to show once one exists; until then it says "This session has no mission."

### Changed

- The **sidebar chip**, the **Activity** entry, **Your move** cards and the **companion mod** now read the same version 4 view of a mission as the pane. A **version 4 mission** shows what the pill shows on its leader's chip ("4/21 · 3 for you") and **Open mission** on its Your move card opens the Mission pane. A mission you already have (a **version 3** one) keeps its own chip and its popover exactly as before: the chip says what that mission's pill says, and **Open mission** opens the popover only: no Mission pane and no error beside it. A **request to join** now makes Harnu's attention sound and a reminder, like a blocker you own: the sound plays when it appears, repeats after 30 minutes, 1 hour, 2 hours and 4 hours, then stops; the same goes for a **mission that is ready to close**, a **red main** and a criterion only you can mark. Fewer things waiting never makes a sound, and removing one blocker never counts the others as new. **Updating Harnu makes no sound by itself:** what a mission already owed you before the update keeps the reminder it had. Your move cards and the Activity rows use one plain sentence per thing a mission waits for (shorter than the old two-part sentence, on the cards a mission already has too), and **a mission you already have keeps the Your move cards it had** (a re-scope, a paused steward, a decision, a mission waiting to be closed and the rest): updating Harnu closes none of them and files none again. A session that **leads an open mission is never put to sleep** to save memory, even when nothing runs under it, and the same holds while the mission is ready to close; a closed mission frees it. Version 4 missions cannot be created by an agent yet (those commands arrive in a later update), so these show a version 4 mission only when one already exists in your repo (a sample or an imported one).

- A decision that waits on you now shows in the sidebar chip, in Activity and in Your move, not only in the mission popover, and it reminds you like the other things a mission is blocked on. It is listed once, as a decision, instead of also as a step to confirm. Activity and the Missions review word what a mission owes the same way the popover does.
- A mission's history — the pull requests, CI results and finished sessions Harnu notices — and the progress a session reads when it lists missions or campaigns now update within about a minute of the event, rather than at the instant something opens the mission. Opening or listing a mission no longer wakes its steward; the steward wakes when Harnu notices the change itself.
- Closing a mission now cites merge times and pull requests, in the outcome and in the memory drafts, from the history Harnu recorded for it, not only from what was written into the mission file.
- The **Campaign map** is gone. The Campaign popover no longer has an **Open map** button; its footer keeps only **End campaign…**. The map's Steward block was never wired, and the Mission pane covers the same ground.

### Removed

- The **Merge {n} in order…** door is gone. Mission and Campaign popovers no longer offer to merge a
  stack of PRs, a mission whose steps have open PRs with green CI shows nothing extra in its **You**
  list, and the "Merge batch" row of the GitHub budget table is removed with it. Merging a stack in
  order will come back as its own engine rather than as a button on the popovers. The steward still
  rebases a branch onto its new base after you merge its parent.

### Fixed

- **Continue in a new session** now works end to end in the real app. Before, Harnu started the new session but never learned that it had begun: it waited 90 seconds, said "Nothing changed" and left the new session running with no mission. Harnu now recognizes the new session from its first message, attaches it as the one that leads and releases the old one. If it still does not take over in time, the window says what is true: the new session was started, the same session still leads, and **Open the new session** takes you to it. The session row for a new leader reads "Took over “…”" with the mission's title instead of the hand-off's opening sentence. Agents cannot create a version 4 mission yet, so this only matters for a version 4 mission file that already exists in your repo.
- A step whose pull request is still a draft now reads "PR #7 · draft" (or "rascunho" in Portuguese) in the mission step rail, instead of printing the raw text `mission.pr.state.isDraft`.

## 2026-11-13

### Added

- The **Return here** box at the bottom of the sidebar can now be resized and collapsed. Drag its top edge (the boundary with the folder list) to give either one more room, double-click the edge to reset it, and click the chevron in its heading to fold it down to the heading alone, with the title, count and clock still visible. The folder list always keeps a minimum height and the dock never moves. The size and the collapsed state are remembered, including when the box disappears because nothing is waiting. It is built as a reusable sidebar section, so future boxes stacked there get the same behavior.

### Fixed

- Holding a key in a session no longer stutters about once a second when a lot of Your move cards are open. The Return here list used to draw every open card (one real queue held 1,594) and rewrite about 800 running clocks every second, which made the browser re-lay-out the sidebar over and over. It now draws the first 25 cards and ends with a **Show 25 more** button that adds the next 25; the heading still counts every open card, and the order, buttons and exits are unchanged. A card's clock counts seconds only during its first minute, then minutes (`02m`, `1h 02m`), so an old queue writes nothing to the page on most seconds.
- A long folder list no longer makes the whole window slower to lay out. The sidebar keeps every
  session row in the page, including the rows of collapsed folders, and the Fleet rail one card per
  live session, so a large workspace is about 15,000 elements, and any change on the page made the
  browser re-walk all of them (100–240 ms a pass while a key was held in a terminal, which delayed
  the keystrokes). Rows and cards that are off-screen are now skipped until they scroll into view,
  and the sidebar is isolated from layout changes elsewhere in the window. Nothing looks or scrolls
  differently: in an isolated instance with 2,400 sessions the screenshots are pixel-identical, and
  the number of layout objects dropped from about 15,000 to about 3,700.
- Harnu no longer leaves a copy of its skills behind for every removed worktree; existing leftovers are cleaned on the next launch. Each folder you open a session in gets its own small copy of the enabled skills, and nothing ever deleted it once the folder was gone, so the pile only grew (950 copies, 125 MB on one machine). Copies that no live or parked session uses are now removed at startup and on every Cleanup cycle; a copy made in the last day, or one a running session needs, is never touched, and the next session in that folder simply gets a fresh one.
- Starting a git, GitHub, Docker or Claude helper process no longer freezes typing for 10 to 370 ms. Every one of those used to be started by the main window process itself, and starting a process copies that whole process first, so each start cost more the bigger Harnu had grown. They now go through one small helper process that does the starting, and the main process only sends it a request (about 0.1 ms). If the helper ever stops, the calls waiting on it fail right away instead of hanging, and it is restarted on the next request. `HARNU_SPAWN_INLINE=1` brings back the old behaviour as an escape hatch.
- Typing into a session no longer waits behind the terminal redrawing itself while Claude streams
  output. The visible terminal used to be drawn as thousands of page elements that the browser had
  to re-lay-out on every burst of output, freezing the window for 100–175 ms at a time. It is now
  drawn on the GPU (WebGL), and falls back to the old drawing automatically if the GPU is
  unavailable or its context is lost. Background sessions keep running without holding a GPU
  context, so a long list of open sessions is unaffected.

- Typing into a session no longer waits on the interface redrawing the whole fleet. Every hook event
  or transcript update from one session used to make the footer's supervision count and the fleet
  rail recompute from every session you have (a profile of four live sessions showed over a hundred
  stalls of 100 ms or more in 90 s). Each session now keeps its own cached status, so an event
  recomputes only the session it came from. The rail's cards find their session directly, the board
  sorts without re-parsing every date, and the command palette no longer re-sorts every session
  while it is closed.
- A performance check in the developer test suite no longer fails at random. It compared a job's cost
  at two fleet sizes, and a run that took only a few milliseconds made a healthy job look many times
  slower. The check now judges a job on the exact number of file and field accesses, which do not
  vary between runs, and only falls back to time for a job with nothing to count.

## 2026-11-12

### Added

- **The System Monitor now has a Responsiveness section that names whatever froze typing.** Everything you type crosses two threads, the Main process and the Renderer; for each of them the section shows how busy it is, how many tasks held it for over 50, 100 and 250 ms in the last hour, and the top offenders by name: an IPC channel, a periodic job, a store action, a component, or, when nothing was labelled, the function a sampled stack was standing in. A stall nobody can name is listed as `unattributed` rather than hidden. Each stall is also kept in a local, bounded log (`stalls.jsonl`, 1 MiB, last 24 hours) so a freeze can be named minutes later, not after an investigation. It costs well under 1% of a thread; `HARNU_STALL_MONITOR=off` turns it off.

### Fixed

- Typing into a session no longer stutters once a minute when Your move is on. Harnu used to
  look for each session's transcript by trying every project folder in turn, for every session,
  every minute; with a few hundred sessions that kept the app's main thread busy for seconds at a
  time. It now lists the project folders once, remembers what it found (and what is missing), and
  uses the transcript path Claude Code already reports. Sessions that have ended are no longer
  checked for parked questions.
- The Your move queue is lighter on the screen: a card finds its folder and session name with one
  lookup instead of scanning every session, the running clock redraws only itself, and an
  unchanged card is no longer redrawn when the queue refreshes.
- Typing hitches that were left even with Your move off. Listing a repo's worktrees no longer starts
  a `git status` for all of them at once (a repo with 56 worktrees froze the app for over a second);
  `git` and `gh` now start a few at a time, with the app free to handle your keystrokes in between.
  Finding which repo a folder belongs to is remembered instead of walking up to `/` on every call,
  and the sidebar no longer re-sorts shelved worktrees on every clock tick or refresh — only when
  the folders or the shelved list actually change.

## 2026-11-09

### Added

- **With Your move on Live, the Return here box in the sidebar now lists a card for everything only you can unblock, with a clock that keeps running.** Each card shows what kind of thing it is (decide, go or no-go, provide, do, check), the project and session, how long it has been waiting, and what it asks; click it to see the context, what it blocks, and a button for each option (the one the session recommended first), plus Open session. Cards from other projects show while the sidebar is drilled into a different one, and the box works with Floating panels on. There is no ×: a card leaves when you pick **Not for me** (a false alarm) or **Already handled** (it was real but went moot), which Harnu records as separate labels, or when its source resolves; opening the session leaves it in the queue. For now the answer buttons open the session. Your move still ships **Off**, and Off and Observe keep the old Return here rows.
- **A session can now hand you a card itself with the new `your_move` verb, and a new bundled skill teaches it when to.** A session that knows the ball is yours mid-turn, a decision, a go or no-go, something only you hold, a manual step or a check, files one card in your Your move list with an ask that makes sense on its own, what it blocks, and options with a recommendation. It can refresh a card it filed (the clock keeps running) but it can never close one, it is capped at 30 calls per session per hour (refreshes count) with the refusal recorded in the audit log, and a blank ask is refused, and it files nothing while Your move is Off, the default. It does not replace the checks Harnu already runs after every turn: those stay the guarantee. The new `harnu:your-move` skill (off until you switch it on in **Settings → Skills**) carries the end-of-turn test, the five kinds and how to write a self-contained card.
- **Your move files a card when a session is parked on a question only you can answer, and closes cards when you archive a session or remove its folder.** A session waiting on an `AskUserQuestion` or an `ExitPlanMode` gets a card that opens the session (a selector cannot be answered by typing); a normal tool permission does not, it stays in the Approval Inbox. The card closes once the question is answered. Archiving a session closes its cards, and so does removing its folder, including a folder that was already gone; hiding a folder does not. Cards of sessions archived while Harnu was closed are closed on the next start.
- **Your move turns what a mission owes you into cards.** Each blocker you own, a re-scope to approve, a close to confirm, a paused steward, due checks, a human step, an imported end to review, and a red main after a merge become a card pointing at the mission's owner session; the card closes by itself when the mission stops owing it (or ends), and it never touches the mission: you still act through the mission's own controls. A child session's approvals and waiting-for-input items file no card, because that child has its own. Cards of an archived session's mission stay closed, and nothing is closed on a guess while a mission file cannot be read.
- **Your move files a card when a session dies on you, or when Harnu cannot check one.** A session that stops on an error (a rate limit, an overload, billing) or whose process ends while it was working or waiting gets one "Session stopped" card with a button to open it; Harnu's own quit, your Ctrl+C, closing the session yourself and parking it are not deaths. A later good turn closes that card. When the check itself fails for a session, one "Could not check this session" card is filed per run of failures, never one per attempt, and it closes when a check succeeds again. Nothing is retried in a loop: the next stop tries again.
- **Your move now checks a session after every turn, not only when you press Inspect.** With the mode on Observe, Harnu waits two seconds after a session stops, reads what it wrote since the last check, and stores a card if something is waiting on you. It never delays the session: the stop hook is answered first. A session Harnu has never seen starts at the end of its transcript, so install judges no history, and Harnu's own background runs (the auto-namer, the usage poller) are never checked. With the mode Off nothing is read. A turn that runs for a long time without ever stopping is looked at too: after five minutes with no check, Harnu reads the new text and stores what it finds in a separate lane that stays hidden for now, and the real check still happens when the turn ends.
- **A new Settings tab, Your move, lets Harnu check whether a session left something only you can unblock.** Choose **Off**, **Observe** or **Live**. It ships **Off**: nothing is read and nothing is spent until you pick a mode. With **Observe**, when a session stops Harnu can read what it wrote since the last check and ask two independent, isolated Claude calls (Haiku, no tools, no project files) whether a question, a decision or a manual step is waiting on you, and a third to write each card clearly; what it finds is stored as a card and listed in the tab, with no sidebar entry and no sound yet. **Live** is saved but behaves like Observe until the queue ships. Each check uses your own Claude quota, about US$ 0.002. **Inspect selected session** runs one check by hand. Switching from Off back to Observe never judges the days you spent Off.

### Changed

- **A session can no longer close one of your Your move cards by archiving a session or removing a folder.** `archive_session` refuses a session, and `remove_folder` refuses a folder, with the reason `OPEN_CARDS` while a card is open for it in your queue; they leave it and its cards where they are, and every other session in the same call is archived as before. Only you can close a card, and archiving or removing from the app's own menus still closes its cards. A card that was only checked in Observe mode shows in no queue, so it never blocks. Nothing changes while Your move is Off.
- **A session's installed hooks now also report API errors, whatever the Your move mode.** The per-session hook set Harnu hands each session it starts now includes the error stop (`StopFailure`). An install that opted out of the global hooks therefore sees a session that stopped on a rate limit, an overload or a billing error marked as failed, with its badge and notification, even with Your move Off. Installs with the global hooks on already did.

### Fixed

- **Your move no longer loses a question to a long turn.** A session first seen in the middle of a long turn (for example right after you switch Your move on) keeps its first check for the stop at the end of the turn, which now reads the recent part of the transcript instead of nothing. A check that fails is not retried until five minutes have passed, and a stop moves the long-turn reader forward so it never re-reads turns already judged.
- **A parked question keeps its card.** A card for an `AskUserQuestion` or `ExitPlanMode` no longer disappears when the session writes another entry after asking, when the transcript cannot be read, or when the question scrolls out of the part Harnu reads. It closes when you answer or the session next stops, and Harnu now looks for parked questions every minute in any session whose transcript grew, not only on a waiting-for-input signal.
- **A session that shuts down mid-turn files a "Session stopped" card** even when Claude Code first reports it finished. A death with no known folder is logged instead of vanishing, and Harnu's own background runs that fail on an API error no longer file a card that nothing would close.
- **Your move catches a graceful shutdown mid-turn even when it missed the prompt that started the turn.** A turn now counts as running from any event that shows the session working or waiting, tracked whatever the mode (in memory only, nothing is read or spent while Off), so switching Your move on during a turn, or a turn started by a background task, still files "Session stopped" if the session shuts down before it stops. An API-error stop in a session started from an IDE now files a card too (only Harnu's own background runs are skipped), and a compaction can no longer make Harnu skip the text a stop must check.
- **Switching a folder off for Your move no longer closes its mission cards,** and removing a folder closes only that folder's cards, not those of a folder nested under it.

## 2026-11-07

### Added

- **A new bundled skill, `spec`, sizes up every piece of work before it starts, and writes a spec only when the work needs one.** Switch it on in **Settings → Skills** (off by default, like every bundled skill). Its first answer is one message naming the door you came in by and how big the work is: most entries (a one-line bug, a PR comment, a red CI, a question) end right there as Small, with their first step and nothing written. Medium-and-up work gets a spec at `docs/specs/YYYY-MM-DD-<slug>/spec.md`: the skill looks up what the repo already knows, splits your request into numbered requirements and asks the decisions that remain one at a time (one you don't answer stays open with its default, never guessed). A Complex spec travels with its PRD, an ADR when it records an architectural decision, and a mockup folder when there is UI. As soon as the work leaves Small it opens a Harnu mission whose end is the delivery itself, with one step, "Approve spec", that only you can mark; its scope lists the spec, and for Complex work the PRD and, when it records an architectural decision, the ADR. Fresh reviewers then read the spec cold (two for Medium, three for Large, five for Complex): read-only personas, each on a different model from the author's when one is available and handed nothing but file paths, and every finding gets one written answer in `critics.md`. Once nothing outside the spec bundle has changed, it opens the spec in a pane beside the session and asks one question, "Approve this spec?". On a yes it marks the spec approved and you click the mission pill → **Mark verified** on the step, because the skill never ticks it for you; if nobody answers, it raises a blocker in your name so Harnu chimes and reminds you. Once a slice has a card, the spec is frozen and changes go only into its Amendments table. `/harnu:spec check` lints a spec, and the reviewers' answers in `critics.md`, in any repo; with `--cards` it also checks the board cards against the spec.

### Changed

- **`orchestrate-delivery` picks up the mission a spec started.** When the delivery comes from a spec written by the `spec` skill, the orchestrating session adopts that mission instead of opening a second one, adds one step per slice, makes the cards with the skill's own planner, and turns each open decision into a decision step that holds back only the slices it gates. The other slices are dispatched as usual. With the `spec` skill switched off it derives the cards by hand, as before, and says so.

### Fixed

- **Small gaps in the spec skill's guards and in `orchestrate-delivery`, found while verifying it.** The test that keeps the triage section free of delivery steps now rejects every memory verb except `memory_query` (it only caught `memory_append`), and the check that the changelog introduces the skill exactly once now counts a duplicate however it is worded. `orchestrate-delivery` now warns that editing a card that was already approved for dispatch voids that approval, so it needs a fresh manifest.

- **A cold start now reads as "loading", not "empty", even on a remembered drill-in screen.** With drill-in on and a remembered folder or repo screen, the sidebar used to show only the Back row over a blank list while your folders were still loading, and the main pane showed "Welcome to Harnu" as if you had no folders. Now the "Loading folders…" spinner appears right under the Back row, so you keep your place, and the main pane stays on its ready screen until folders load; then your remembered screen comes back exactly as before. The "nothing yet" and "no matches" messages show under the Back row too, instead of a blank body. The welcome screen still appears when loading finishes with no folders.
- **Session cards in the Fleet rail now sit centred.** The gap between a card and the rail's right border was wider than the gap on the left, because room for the scrollbar was always reserved on the right even when nothing scrolled. The same room is now reserved on the left too, so both gaps match with or without a visible scrollbar, and cards still don't change width when the scrollbar appears.

- **The spec skill now works in a repo that has no spec template.** The skill used to expect `docs/specs/TEMPLATE.md` to exist in the repo, so writing a spec outside Harnu's own repo meant copying the template in by hand. The template now travels with the skill, and the skill uses the repo's own template when there is one and its own copy otherwise.

## 2026-11-06

### Added

- **Agents can hide and show sidebar folders.** A new `hide_folder` verb does what a folder's **Hide** / **Unhide** menu action does, for 1 to 100 folders at a time (add `unhide: true` to show them again). Hidden folders move to the hidden-folders view; nothing is deleted or moved on disk, and the folder stays pinned. It runs without asking, is safe to repeat, updates an open sidebar live, and tells the agent what happened to each path (a blocked folder, a folder with a working session or a waiting approval, or a path Harnu has never seen is reported instead of hidden).

### Changed

- **Floating panels are tighter and more joined.** The gap between islands (and around the window edge) is now 4px instead of 6px, and island corners are 4px; buttons, inputs and popovers keep their usual rounding. Dragging the dividers works as before. The sidebar toolbar now sits on top of the folder list as one box, and the Fleet rail header does the same with the session list. **Return here** moved to the bottom of the sidebar, between the folder list and the Add folder / Settings dock, in both layouts. Its height is capped and it scrolls inside, so a long list never pushes the dock off-screen.

### Fixed

- **The Links popover no longer jumps in size when you move the pointer over it.** Hovering or tabbing to a row used to swap the time for the Open / Copy / Reference buttons and add the quoted sentence and the "Session isn't running" note, so the row grew taller and the whole popover resized under the pointer. Now every row keeps the same size at rest, on hover and on keyboard focus: the time and the buttons share one fixed slot and simply fade into each other, the quoted sentence is always shown, and the "can't reference" reason is printed once under the list instead of on each hovered row.
- **`archive_session` now always reports what was really saved.** When an agent sent several calls on the same session at once (for example restore, restore, archive), each call was judged against the same out-of-date picture, so the answers could contradict each other and one of them could say `alreadyArchived` for a session that ended up restored. Every call is now decided inside the archive's own save queue, so simultaneous calls read as if they ran one after another (`restored`, then `alreadyActive`, then `archived`), and what the answer says is what the archive file holds. If the file cannot be written the verb answers `ARCHIVE_WRITE_FAILED` and changes nothing.

### Changed

- **No more accent outline around the focused pane.** Clicking or tabbing into a helper pane (Markdown, Memory, Explorer, Diagram, shell, browser) no longer draws an accent-coloured border around it. A focused document pane now shows it by brightening its header text; terminal panes keep their blinking cursor.

## 2026-11-05

### Added

- **Cleanup now watches Docker's free network slots and acts the moment they run low.** Docker hands out a limited number of bridge-network address slots; a machine with many compose stacks can run out and every `compose up` then fails. A capacity watcher (native Linux engines) reads the free slots whenever a network is created or destroyed, and at least every 30 seconds. At **3 free slots or fewer** (the low-water mark) it acts at once instead of waiting for the hourly pass: first the empty networks and orphan stacks, then the longest-idle stacks, one at a time, re-reading the slots after each, until more than 3 are free. The same limits apply as for the hourly pass: the Docker switch, the first-report acknowledgement, the global pause, the per-pass cap, the three-failures kill switch, one Harnu at a time on Docker, and at most 6 pauses an hour. On Docker Desktop, rootless and remote engines the slots cannot be counted, so the watcher does nothing there and says why.

- **You are told when Cleanup has nothing left to free.** When the free slots are at or below the mark and nothing is left that Cleanup may free, one Activity entry says so (and a remote push, when you have one set up); at zero free slots there is one more. Neither repeats until the free slots have been above the mark again, and a notice raised while Harnu is still starting is shown as soon as the window opens. While capacity stays at the mark with nothing to free, the watcher re-reads the free slots every 30 seconds but re-plans only when something changes (a network event, the free slots, a setting) or every 10 minutes. The heads-up also fires while the Docker switch is off or Pause all autonomous cleanup is on (Cleanup then does nothing, and the entry says automatic cleanup is off or paused, so nothing will be freed on its own).

- **The first Docker report now lists what it would do.** Before you press **Acknowledge first report** in Settings → Cleanup → _Docker: pausing and garbage_, the section lists each network, orphan stack and idle stack the first pass would remove or pause, with the reason, instead of only a count.

- **Agents can archive and restore sessions.** A new `archive_session` verb does what a session's **Archive** menu action does, for 1 to 100 sessions at a time (add `unarchive: true` to restore them). Archived sessions move under their folder's **Show N archived** row with their terminal closed; their conversations and worktrees are never touched. It runs without asking, is safe to repeat, and tells the agent what happened to each session. Sessions in a folder you blocked, sessions that are working right now and sessions waiting on an approval are refused and left alone.

- **Expand a helper pane to the whole window.** Every pane has a new expand button in its header, right before maximize. Click it and the pane takes the whole working area, leaving only the Topbar and the footer; click it again, press `Esc` or press `Cmd/Ctrl+Shift+M` to come back. Nothing restarts: a shell keeps its scrollback and process, a browser keeps its page, and the session terminal keeps its size while hidden. **Settings → Appearance → Layout → Expand hides** picks what gets out of the way: **Everything** (the default: sidebar, session and Fleet rail) or **Session only**. A new **Expand the focused pane to the window** shortcut (no default key) works on any focused pane.

- **Layout changes animate.** Maximizing or restoring a pane, expanding it to the window, minimizing or restoring the Fleet rail, collapsing or reopening the sidebar and switching the split layout now ease over about a fifth of a second instead of snapping. Dragging a divider still follows the pointer with no easing. Terminals refit once when the motion ends rather than on every frame, a browser pane shows a still picture of its page while the layout moves and is live again right after, and with **Reduce motion** on in your system everything snaps as before.

- **Floating panels: an optional island layout.** Settings → Appearance has a new **Floating panels** switch (off by default). Turned on, every pane becomes its own rounded island on a darker background, with an even 6px gap between them and around the window edge. The sidebar toolbar, Topbar and Fleet rail header line up as one row; Return here, the folder list and a dock with Add folder and Settings are separate islands in the sidebar, and the Fleet rail's list, Needs you and Would-have are separate islands too. Dividers draw no line at rest, and show a short grip when you hover the gap between two islands. The footer stays flat and full width. The gap survives a minimized Fleet rail, a collapsed sidebar and a closed helper stack. With the switch off, nothing changes.

- **A session can hand a mission or a campaign to a new owner session.** When the owner of a mission dies, the app is closed, or a successor session is started to resume the delivery, the new session used to be invisible to the topbar pill and the You line, and you couldn't tell which session to return to. The new `mission_transfer_owner` and `campaign_transfer_owner` actions move the owner (a campaign's chapter missions follow only when asked): the pill, the You line and the sidebar mark show on the new session within one refresh and leave the old one. Every transfer needs a reason and is recorded in the log and in the mission's ledger. The mission's steward can't use it.

- **The helper panes can sit under the session instead of beside it.** Settings → Appearance has a new **Split layout** choice: **Auto** (the default), **Side by side** and **Stacked**. Stacked puts the session on top and the helper panes underneath, laid out left to right, which suits a tall window. Auto stacks them by itself once the window is clearly taller than wide, and goes back to side by side when it is clearly wider than tall; in between it keeps whatever it was doing, so a nearly square window does not flip back and forth. The new button next to Browser in the Topbar (only shown while the folder has helper panes) switches layouts with one click, cycling Auto, Side by side, Stacked, and its icon always shows the layout in use. There is also a **Cycle the split layout** shortcut you can bind in Settings → Keyboard Shortcuts. The two layouts remember their own split size for each folder, so changing layout never resizes the other one, and double-clicking the divider resets only the layout you are in.

- **Cleanup can now shelve idle worktrees whose branch is not proven merged.** A worktree whose branch has no merge proof, with no session in it, nothing running from it, no Keep mark, and nothing touched (transcript, commit, or edited file) for 3 days used to sit in Needs review forever, holding its disk. Shelving saves everything git does not already hold (uncommitted and untracked files, stash entries, gitignored files outside the dependency folders the repo's own `WORKTREE.md` lists, at any depth), checks that it can bring the worktree back byte for byte, and only then deletes the folder to free the disk. The branch, every archive ref and the session list stay; a shelved worktree is not treated as removed, so its Claude transcripts are never offered as orphans. It has its own switch and its own report-only first cycle, independent of the autopilot: the first cycle lists what it would shelve and does nothing until acknowledged, a cycle shelves at most 3, and it switches itself off after 3 failures in a row. Each shelve writes a journal line and an Activity entry ("Shelved `feat/x` — idle 9 d, branch kept"). It never touches a worktree with a rebase, bisect or `git am` in progress, a lock, a nested checkout, a running stack, or a repo whose `WORKTREE.md` sets `create:`/`remove:`. `list_cleanup` now also lists `shelved` worktrees and the `shelving` state.

- **A shelved worktree comes back by itself.** Resume a session that ran in it, open a new session or a terminal in it (from the app, or an agent's `create_session` / `spawn_terminal`), and Harnu restores the folder first: same path, same branch, your uncommitted, untracked and gitignored files back as they were, and the session opens there with its history. The Scheduler never restores one. If the restore fails (the repo is busy, the archive no longer checks out), a Claude session shows a clear notice and a terminal reports the reason, and nothing is ever started in another folder. A folder already standing at that path is moved aside to `<path>.leftover-<time>`, never deleted. Cleanup has a new **Shelved** card listing every shelved worktree with a one-click **Restore**; when a restore cannot work, the row says what to do next and can copy the command that makes a fresh worktree on the kept branch.

- **Shelved worktrees live in a "Shelved" section of their repo group.** A worktree Cleanup shelved no longer shows as a folder row (or a ghost); it waits in a collapsed **Shelved · N** row at the end of its repo group ("Guardadas" in pt-BR), as one compact, dimmed line with its branch and how long ago it was shelved. Click one of its sessions and Harnu restores the worktree, then resumes the session in its own folder, showing **restoring…** meanwhile; **Restore worktree** and **Open in Cleanup** are in its right-click menu. A repo with one live worktree and a shelved one still gets its group header.

- **Settings → Cleanup has a Shelving section.** A switch, and an **Acknowledge first report** button that lets shelving start for real after its report-only first pass.

- **Cleanup gets a Docker switch of its own, and a "Pause all autonomous cleanup" button.** Settings → Cleanup has a new **Docker: pausing and garbage** section for what Cleanup will soon do to Docker by itself: **Pause** stacks that have sat idle (brought down, never deleted, volumes always kept; "Pausada" in pt-BR) and clear empty compose networks and the stacks of removed worktrees. It is on by default and, like shelving, **only records what it would do until you press Acknowledge first report**; it has its own acknowledgement, apart from the autopilot's and shelving's, and it switches itself off, saying why, after 3 failures in a row. **This release lays the foundation only: nothing in Docker is removed yet, and pausing idle stacks is described below.** The same section holds **Pause all autonomous cleanup**, which stops shelving, Docker cleanup and the autopilot's cleaning at once; cleaning by hand keeps working.

- **Cleanup now clears Docker garbage on its own: empty compose networks and the stacks of folders that no longer exist.** Once you have acknowledged the first Docker report (Settings → Cleanup → _Docker: pausing and garbage_), a network that belongs to a compose project, has no container attached and is not declared `external` by any stack is removed (`compose up` recreates it), and so are the containers of a stack whose folder is gone (a running one is stopped normally first, never killed). A stack whose worktree was shelved is left alone, and if the list of shelved worktrees cannot be read nothing is removed. **No volume is ever removed**: the journal line for an orphan names the volumes it kept and says they belonged to a worktree that is gone. Each removal writes one Containers journal line with its reason, as `autopilot`, and re-checks the machine right before acting, skipping the item with "changed since decided" if anything moved. The report-only first cycle, the global pause, the per-cycle cap and the three-failures kill switch all apply.

- **The Containers journal tells automatic actions apart.** An entry written by Cleanup on its own now carries the actor `autopilot`, next to `operator` and `agent`, in the journal and in the agent's `list_containers` `recent`.

- **Cleanup can pause a Docker stack, and records exactly how to bring it back.** A paused stack is brought down with `docker compose down`: its containers and network go, and Cleanup never removes its volumes. Harnu records the host ports it held, the compose files, profiles and env file it ran with, and whether a service builds, and writes the command that brings it back: `docker compose -p … --project-directory … -f … up -d` (with `--build` when a service builds). Run it from any terminal and the stack returns on the same ports with its data. Before it pauses anything Harnu looks at the stack again and refuses with "changed since decided" if it is not exactly what it decided on, and a stack with an anonymous volume, or a database (Postgres, MySQL, MariaDB, MongoDB, Redis, Elasticsearch, OpenSearch, RabbitMQ) with no volume on its data path, is never paused on its own. A paused stack has no containers, so it is not a zombie or an orphan: Containers has a new **Paused** section ("Pausada" in pt-BR) with who paused it, when, the ports it held and the command, with a copy button. Pauses are remembered across restarts through the Containers journal, and the agent's `list_containers` gains a `paused` list with a `restoreCommand` for each.

- **Cleanup now pauses idle Docker stacks by itself.** A compose stack that belongs to a worktree and has sat idle for 2 hours is brought down with `docker compose down` (volumes kept) and shows up under Paused in Containers. A stack is left running when any of these is true: a session in its worktree is working or waiting for you; the worktree has a Keep mark or is on your never-clean list (an open pull request does **not** protect a stack); its containers are busy (CPU or disk and network traffic above the idle floor, or a container restarted); one of your Harnu browser panes is open on one of its ports (`localhost:PORT`); something on this machine is connected to one of its published ports; it was started less than 30 minutes ago (so a stack you just brought back by hand is never paused again at once); or Harnu could not read one of these facts. Idle time counts from the newest of the last session activity in the folder and the last container start or stop. Cleanup pauses at most 6 stacks an hour (counted from the journal, so a restart does not reset it), longest idle first, and at most 5 in one pass. It follows the Docker switch: the first pass only lists what it would pause, with the reason, in a notification, and nothing is paused until you press **Acknowledge first report**; the global **Pause all autonomous cleanup** stops it too. Each pause sends one notification: "Paused `proj` — idle 3 h · bring back: `docker compose … up -d`", and the same sentence is stored as the `reason` of its journal entry (an agent's `list_containers` shows it under `recent`, with paths replaced by names). A worktree whose only stacks are Paused no longer counts as "has a stack running", so a later shelving pass can shelve it.

### Changed

- **The orchestrator shows you the whole plan and waits for your go before dispatching.** `orchestrate-delivery` now writes a delivery map first (chapters in order, the cards of the chapter that starts now with their dependencies, the points where you have to merge, build or decide, an estimate of how many sessions it will use, and which campaign each chapter belongs to) and opens it in the viewer. No card is dispatched until you answer with a clear go. An objective too large for one campaign is split into sequential campaigns, with the boundary marked on the map; each next campaign starts only when you start it. If the orchestrating session is lost, it leaves the mission current and raises a blocker for you saying ownership has to be moved through Harnu's owner transfer, instead of ever asking you to paste a prompt.

- **Orchestrating sessions no longer outgrow their context or ask you to paste a resume prompt.** The `orchestrate-delivery` and `mission` skills now run every coordination tick, every verification and every child report in a fresh helper subagent that returns a short summary, so the owning session never reads the big mission dumps itself and its context stays flat for the whole delivery. The old "stand down around 400k tokens and hand the operator a prompt to paste into a new session" rule is gone: a new session was never the mission's owner, and an overnight run stalled at the first handoff. A wave that ends at a pause only you can resolve, like a merge, now raises a blocker for you instead of ending the session.

- **The Scheduler's Stewards block now folds away.** With a dozen missions the block used to fill the whole worker list column and squeeze the workers down to two rows. It now has Up next's header: click **Stewards** to open or close it, and it starts closed and remembers your choice. The closed header shows a one-line summary such as `13 · 1 running · 10 awaiting close` (a part with nothing in it is left out). Open, the steward rows scroll inside a capped area so the worker list keeps the rest of the column. A steward whose mission is delivered now says **Awaiting close**, with a hint to close the mission to retire the steward.

- **The "undo" command of a compose stack is now the full compose command.** After a stop or a removal, the Containers journal used to offer `docker start <ids>`, which fails once a stack has been brought down. A compose stack now gets `docker compose -p … --project-directory … up -d`, with the compose files, profiles, env file and `--build` it needs, never `docker start`; a standalone container you only stopped keeps `docker start`. A stack whose folder is gone has no command. An agent's `list_containers` shows these commands with every folder and file path replaced by its name.

- **Archived sessions are now kept by Harnu itself, not the window.** The list used to live in the app window only, so nothing could archive a session while the window was closed. It is now saved in Harnu's own data folder, the sidebar behaves exactly as before, and it updates live when an agent archives or restores something. Sessions you had already archived are carried over once, automatically, and the old copy is left in place.

- **Shelving is on by default, and still only reports first.** A settings file that never mentioned shelving now reads as on; one that explicitly turned it off stays off. Until you acknowledge the first report in Settings → Cleanup it removes nothing: it lists what it would shelve in Activity.

- **The Archives card no longer lets you delete the archive of a shelved worktree.** That archive is what restores it. The row's Delete is disabled with "Shelved worktree — restore it first" and a **Restore first** button next to it; a stale screen that still sends the delete is refused by Harnu as well.

- **Browser has its own button in the Topbar.** The globe button sits right next to Terminal and opens a browser pane in one click, where before it was hidden one step deeper in the small arrow beside the Split button. That arrow is gone, since Terminal was the only other thing in it.

- **Cleanup shows which transcripts were digested.** A row in "Other leftovers" for the transcripts of a folder that is gone now has a green **Digested** chip when every session that counts has a digest in project memory, and an amber **N not digested** chip when some do not. The confirm lists how many sessions have no digest and where digests are kept, and **Move to trash** stays off until you tick **Trash without a digest**; Cancel keeps the folder. This is the way forward for the projects that Cleanup would otherwise refuse. If a project is still refused after you confirm (a session lost its digest meanwhile, or a folder turned out to be only missing), the notice now says why and what to do instead of a generic failure.

- **Session digests no longer need a commit.** A session with at least three of your messages now leaves a digest in project memory even when it committed nothing, marked "none in this session" under Evidence. Each digest also quotes what the session asked you and what you answered, the questions its last message left open, and the last message itself. Your messages are counted over the whole transcript, so a long session's early turns count too.

- **A session is digested when it compacts.** Harnu now listens for Claude Code's compaction hook, so a session that compacts leaves a digest before its context is summarized, alongside the existing digests on end and after 5 idle minutes. The hook is added to your Claude Code settings at the next launch.

- **Folders outside git get session digests.** A session in a folder that isn't a git repository is now digested like any other, into that folder's `.harnu/memory/` (or your central memory folder when its settings say so), marked `evidence: no-git`. Harnu never writes a digest into your home folder, the root of the disk, or `~/.claude` and `~/.harnu`; a session started in one of those is skipped.

- **A session digest lists only the commits that session made.** Two sessions on one checkout used to each claim the other's commits. A commit now counts as a session's only when it was made during one of that session's own `git` commands, its subagents' included; the other commits that landed on the checkout while it ran are counted on one line at the end of Evidence, and the files line covers the session's own commits only.

- **Digests survive a restart, and sessions Harnu missed are caught up.** What each session's last digest saw is kept in `memory-digest-state.json` in Harnu's data folder, so restarting Harnu no longer writes the same digest again or rereads a transcript from its first line. A minute after Harnu starts, and every 30 minutes after that, it digests sessions from the last 7 days that no hook reached (they ran while Harnu was closed, after a crash, or with the hook bridge off), at most 10 at a time, marked `caught up`.

- **Sessions of a removed worktree are digested before Cleanup can trash their transcripts.** When Cleanup lists the transcripts of folders that are gone, Harnu now writes a digest of each session with at least three of your messages into the memory of the repo the worktree belonged to (`sessions/`, marked `evidence: orphan`, at most 20 per scan, oldest first), unless it already has one. A project that still has sessions without a digest (no repo could be found, or a write failed) is not trashed by the ordinary confirm: it needs an explicit "Trash without a digest" choice, so nothing is lost without you choosing it.

- **`hot.md` no longer loses another branch's snapshot.** The session that digested last used to replace `hot.md` whole, so two sessions on two branches overwrote each other. A digest now replaces the snapshot only when it is the same branch's (or there is none), and even then it keeps the other branches' **Parallel:** lines; otherwise the snapshot stays and the new session is added as a line of a **Parallel:** list at its end (newest first, at most 5, trimmed to keep `hot.md` under its 500 words). **Next** now lists the questions the session left open, and shows the last prompt only under a "Last prompt (verbatim):" label; whatever came from the transcript is quoted and never translated, and Harnu's own labels in `hot.md` are English.

- **The Memory pane tells you how a digest was written.** In the Timeline tab, a digest written without a commit shows a **No commits** badge, one from a folder outside git shows **No git**, and one recovered from a removed worktree's transcript shows **Recovered**. A digest backed by commits, and any written before this, shows no badge.

- **You are told when a session digest cannot be written.** If project memory refuses or fails a digest, the Activity bell shows one **Memory digest failed** notice with the folder and the reason, at most once an hour per folder. A session that is simply too short, or has nothing new, stays silent.

### Fixed

- **The first Docker report's notification says what Cleanup really does.** It used to say "stacks paused, never removed with their volumes"; it now says it would remove empty networks and orphan stacks and pause idle stacks, and that no volume is ever removed.

- **The Docker cycle counts everything it did not get to.** When the three-failures kill switch stopped a Docker pass, the actions it had been going to run were missing from the cycle's record; they now count as deferred, so what was found always adds up.

- **The pane dividers read as one edge again.** Between the sidebar and the session, and between the session and the Fleet rail, the resize handle drew its thin line in the middle of a 6px gap, which left a sliver of background on each side and made the boundary look like a double bar. The line now sits flush against the panel it belongs to. The grab area is just as wide as before. Double-clicking the divider between the session and the helper stack now resets the split, like the other two dividers already did.

- **The drill-in "Back" row stays put while the list scrolls.** In the sidebar's drill-in mode the Back row used to scroll away with the list, so in a long worktree group you had to scroll all the way up to go back. It is now pinned above the list: it spans the full sidebar width, the scrollbar starts below it, and rows sliding under its edge fade out instead of showing half-cut.

- **A narrow Topbar no longer draws the title over its buttons.** The title now shortens with an ellipsis (down to a minimum width), and when the buttons still do not fit they leave the bar one at a time, the least important first, into a new **More actions** (`…`) menu at the end of the bar. They come back as the bar gets wider. Nothing was removed: each action in the menu keeps its icon, name, keyboard shortcut and highlight, and the menu works from the keyboard (arrows, Enter, Esc). With enough room the Topbar looks exactly as before, with Floating panels on or off.

- **A session digest never recreates a removed worktree's folder.** A digest for a session whose folder no longer exists (a worktree removed after the session ended, say) used to write into `<folder>/.harnu/memory/` and bring the folder back. Harnu now skips it; the digest of a removed worktree's sessions is written into its repo's memory instead, when Cleanup lists their transcripts.

- **The memory benchmark's orphan loss ignores very short sessions.** `npm run memory:bench` counted a removed folder's one-message session as a lost orphan even though no digest is meant to exist for it. `orphan_loss` and `orphan_transcripts` now count only sessions with at least three of your messages, the same rule as capture coverage.

- **The memory benchmark no longer counts a pasted image on its own as one of your messages.** `npm run memory:bench` counted an image-only message as an operator turn, which put sessions with two typed messages and one screenshot into the capture-coverage count.

## 2026-11-04

### Added

- **`doc-reader`: let a small model read large docs for you (Settings → Skills, off by default).** Turn it on and a session that tries to read a whole documentation file (Markdown, text, specs) longer than the folder's threshold — 350 lines unless you change it — is told no, and asks a Haiku `doc-reader` agent its question instead, so only the answer lands in the main model's context. Reading just a section (`limit` at most the threshold) still works, a subagent's reads are never stopped, and code files are left alone. In our measurements it cut cost by 63% with no quality loss. The threshold is set per project under the project scope of the same panel. It needs Harnu running: in a session outside Harnu, or with Harnu closed, reads go ahead as before. Never added to a read-only Scheduler worker or a steward.
- **Memory benchmark.** `npm run memory:bench -- --repo <folder>` scores how well a repo's project memory works, from the files on disk. It reports how many sessions left a digest, how many decisions are recorded per working day, whether a search finds the right note, how big the default `memory_read` answer is, how fresh `hot.md` is, and how many transcripts of deleted worktrees were never summarized. It works on plain folders as well as git repos. It only reads, and two runs on the same files print the same output. The first baseline for this repo is in `docs/reports/2026-11-04-memory-bench-baseline.md`.

### Fixed

- The offline voice no longer risks a silent first start after an update: the one-time rewrite of the installed voice files could run twice at once (at app start and during an install) and briefly leave the entry file empty. It now runs once at a time (BUG-239).
- **Cleanup now recognizes a worktree as merged when its pull request was squash-merged after more commits were pushed from elsewhere.** A worktree whose latest commit is already inside the merged pull request, and whose changes reached the default branch (straight in, or through a merged base pull request), used to wait in Needs review as "merged, but the local tip differs from the PR head". It is now Ready to clean, and the automatic cleanup can take it. Nothing changes when the pull request's last commit is not in your clone (Harnu never downloads it for this), when the worktree has commits the pull request lacks, or when it has uncommitted changes: those still wait in Needs review.

- **The footer's effort level and other live figures come back after a test or verify Harnu instance crashed.** When a second Harnu (a dev or verify copy with its own data folder) took over the `statusLine` setting and then died without cleaning up, the real Harnu left the setting pointing at a script that no longer existed, so the effort chip and the other statusLine-only figures stayed blank until you restarted it. Harnu now notices that the script is gone, takes the setting back within a minute, and posts the usual Activity notice that sessions started before the repair need a restart. A second Harnu that is still running, and any statusLine of your own, are left alone.

## 2026-11-03

### Added

- **A Links shelf in the footer collects the links of a session.** A new `🔗 N` pill, right of the pasted-images pill, appears when the session you're looking at has links, and its count follows the conversation — paste a URL (or let the agent mention one) and it shows up within a few seconds. Click it for a list, newest first, of every link the operator or the agent wrote in the conversation: the task, the pull request the agent opened, the Figma frame, the doc. Each row is named from the URL alone — `owner/repo #183` for a GitHub PR or issue, `Task <id>` for ClickUp, the file name and node for Figma, `host/path` for anything else — with who said it (**you** or **agent**) and when; hover a row to see the sentence it came from. **Open** sends the link to your browser, **Copy** puts it on the clipboard, and **Reference** types it into the session's prompt without submitting it (greyed out, with the reason, when the session isn't running). The **Folder** toggle widens the list to every session in the folder, grouped by session. Nothing is saved and no page is ever fetched: the list is read from the transcript each time, and links that only appear in tool output (fetched pages, logs) are left out.

### Fixed

- **A browser pane showing a phone or tablet no longer spills past its device frame on macOS.** With a device picked, a blank area could be drawn to the right of and below the device frame, over the rest of the window, until you clicked the pane or resized it. Harnu now re-fits the view to the frame each time the device is applied.

## 2026-11-02

### Added

- **Sessions can read the GitHub budget.** A new read-only `github_budget` verb returns the REST and GraphQL buckets (remaining, reset time, pace), which one is tighter, whether Harnu is slowing down, and how many of the calls in the window were Harnu's own per feature versus everything else on your login. Sessions are told to check it before polling `gh` in a loop, to back off when it reads `low`, and to wait out a GitHub secondary-limit pause when the answer carries `pausedUntil`; read-only Scheduler workers can call it too.
- **A GitHub pill in the footer and a Settings → GitHub API tab show where your GitHub budget goes.**
  The footer now has a **GitHub** pill, left of the Cleanup pill, that shows how many calls are left in
  the tighter of the REST and GraphQL buckets, amber while Harnu is slowing down and red once the limit
  is spent (with the time to the reset). Click it for the two meters and **Who spent it · this hour**:
  Harnu against everything outside Harnu, and one row per feature (missions, PR Stack, Review,
  Cleanup, the steward). **Settings → GitHub API** adds the pace over the last 10 minutes, the last hour
  in 5-minute columns, how often each feature checks (with the old cadence struck through while Harnu
  is slowing down), and the controls: check delivered missions, slow down below 10 / 15 / 25 %, pause
  PR Stack auto-refresh, and **Tell me when it happens** — one toast when Harnu starts slowing down and
  one system notification when the limit is reached, each at most once per GitHub window.

- **Harnu now watches its own GitHub API budget and slows down near the limit.** Every `gh` call
  Harnu makes spends the same personal GitHub quota your sessions and scripts use (5,000 REST
  requests and 5,000 GraphQL points an hour), and on a busy day it could run dry with Harnu still
  polling and showing nothing. Harnu now reads the budget once a minute (`gh api rate_limit`, which
  is free), counts its own calls per feature (missions, PR Stack, Review, Cleanup, the steward, the
  merge batch) so it can tell its share from everything else on your token, and follows whichever of
  the two buckets is tighter. When that bucket drops to 15 % (10, 15 or 25 % in the prefs file) Harnu
  stretches the mission PR and main-CI caches from 1 minute to 5 and pauses PR Stack's background
  refresh; when it reaches zero it stops reading GitHub, shows the last values it knew, and resumes
  by itself after the reset. A "rate limit exceeded" message from `gh` is no longer mistaken for a
  network failure: Harnu checks the real budget right away, and if you still have calls left (GitHub's
  secondary limit) it only pauses its reads for a minute, or for the wait GitHub names, instead of
  stopping until the reset. Your own actions — a review, a merge, marking a file viewed — are never
  held back. The footer pill and the Settings pane that show all of this arrive next.

- **Closing a mission or campaign now drafts what to remember.** When a session asks you to close a
  mission or campaign, Harnu reads the record (the steps, the Log, the ledger and the pull requests and
  commits linked to them, never a session's transcript) and prepares two things: an **outcome**
  (what was declared, what landed, what changed on the way, what was never independently verified) and
  **memory drafts** — decisions, lessons and a refreshed "where we left off" that stays within its size
  cap. Every draft cites the step, PR or commit it came from, a candidate with nothing to cite is
  dropped, and a close with nothing worth keeping says "nothing notable" instead of padding. Nothing is
  written to your project memory by this: the drafts wait for your tick (the "Also record" panel in the
  end dialog is the next piece).
- **The end dialog asks what to record.** When you close a mission as delivered, an **Also record**
  panel lists the memory drafts Harnu prepared — each with its kind, its text, the step, PR or commit it
  cites and, for a decision that replaces an older one, which one — all unticked. Closing writes only
  the ones you ticked, through the same path as a session's `memory_append` (so the replaced decision is
  marked as superseded), and logs which ones landed. A close with nothing worth keeping says "Nothing
  notable to record." Discard writes nothing. If memory refuses a ticked draft the mission still
  closes, a warning names the draft, and it stays in the mission file.
- **A verifier now leaves its evidence.** The `delivery-verifier` skill re-runs the named checks at the
  pull request's head in a clean worktree and stores the test output, screenshots and console under
  `.harnu/evidence/<mission>/<step>/`, linked on the step.

- **A new mission or campaign recalls what you already decided.** `mission_create` and `campaign_create`
  now list, in their reply as `recall`, the decisions in project memory that watch the paths in the new
  scope or the words in its title and chapter titles, and the steward's Mission Brief after a
  compaction repeats them. A decision that has been replaced is never recalled; its replacement is.
- **Decisions can replace each other.** `memory_append` on the `decisions` page gives every entry an id
  and a start date, and accepts `supersedes` (the id of the entry it replaces), `watches` (the paths and
  topics the entry is about) and `mission` (stamped into the entry's provenance). The old entry is
  marked as superseded, and `memory_query` shows a match inside it together with the entry that
  replaced it.
- **Pause a mission's steward.** The mission popover now has a steward line (its last action, how long ago, and what wakes it next) with **Pause steward…** beside it. Pausing asks for a reason, writes a `steward` line in the mission Log and stops the steward waking — on events and on its 20-minute beat — until you press **Resume steward**. While it is paused the Topbar pill turns warning and the You list says "Steward paused 2h 0m: CI is flaky today". It is your door only: no agent verb can pause or resume a steward.
- **Merge batch.** When two or more of a mission's PRs are open with green CI, the You list offers "Merge 3 in order…" (in the chapter popover and in the Campaign popover). Confirm and Harnu merges the first PR, lets the steward rebase the rest and re-check their gates, and only then merges the next. It stops on any red — failing checks, a PR that was closed, a merge GitHub refuses, checks that never settle — says why, and asks you again for the rest. Only the mission's own PRs can be merged this way, and it uses the merge method the repository allows (squash first). Nothing about it is available to agents.
- **A "Stewards" section in the Scheduler.** Mission stewards no longer mix with your own workers: they are listed under their own heading at the bottom of the list, read-only (no switch, no delete, no prompt editing), each with its mission, when it last woke and what it last did. A paused steward says so, with the reason.
- **`delivery-watchdog` is now the steward's tick.** Woken as a mission's steward, the skill reads the mission's gates and ledger, starts a verifier session for a PR that is ready, nudges a stalled child, rebases a stack after a merge and logs each action as `steward`. Without a steward it stays the read-only sweep it was.

### Fixed

- **Harnu no longer stutters while missions are open.** With many missions on the go, the progress
  poll started hundreds of `git` and `gh` processes every 20 seconds, which froze scrolling, typing
  and terminal output in bursts and made held keys repeat too slowly. A poll now reuses what it
  already knows: a worktree's branch, head and commit count are read from the repository's own files
  and refreshed the moment you commit, switch branch or fetch; links that point to a file or to a
  folder that is not a repository cost nothing; and the CI result of a merged pull request is
  re-checked at most every 10 minutes (every minute while it is still running) instead of every
  minute forever. What a mission reports is unchanged.
- **The GitHub popover tells GitHub's secondary limit apart from an empty budget.** When GitHub slows
  requests while both buckets still have calls, the popover shows _GitHub is slowing requests. Harnu
  resumes at 14:00._ in place of the low or limit-reached note, and the footer pill keeps the real
  number of calls left, so "Limit reached" now only appears for a bucket that is really empty.
- The GitHub budget store now retries its first read if the app was not ready for it, instead of staying
  empty until the next restart.
- **PR Stack no longer refreshes in the background while the GitHub budget is low.** Only the canvas's
  timed refresh is skipped; opening the canvas and pressing Refresh always read GitHub. When GitHub's
  limit is the reason a refresh failed, the canvas now says _GitHub API limit reached, resets at 14:00_
  and keeps the last read, instead of calling it a network problem.
- Decisions recorded at the same moment can no longer overwrite each other or lose a "replaced by"
  mark, two identical decisions on the same day now get distinct ids, and a close-out draft is always
  small enough to be written (an oversized Log entry is clipped, a Log line that imitates a provenance
  stamp is escaped, and the "where we left off" note keeps a single heading).
- **Merge batch is stricter about what it merges.** Each PR is re-read right before its own merge and merged only at the commit whose checks were read (a push in between makes GitHub refuse the merge instead of landing unchecked code). A PR with merge conflicts, or one that does not target the default branch, is no longer merged — a stacked PR must be retargeted first. The batch now also stops when the steward's turn between merges did not run (paused, absent or timed out), when the mission is closed or its steward paused mid-batch, and treats a PR whose checks have not reported yet as still pending instead of "not ready". Only one batch can run on a mission at a time, and the "Stopped at…" panel stays open while the mission popover refreshes.

### Changed

- **A new verifier sign-off reads "done" until its evidence is linked.** The verifier gate (the
  fourth dot on a step) now needs the step's evidence bundle as well as the verdict, so a
  verifier-level step verified from now on with no bundle linked, or whose folder is gone, shows an
  amber dot and counts as done rather than verified. Steps verified before this change are not
  affected and keep reading as they did.
- **Delivered missions are no longer checked on GitHub.** Once a mission is delivered it keeps the
  pull-request, CI and main-CI state it last had instead of being asked about on every poll. The
  `Check delivered missions` preference (off by default, in `github-budget-prefs.json` until the
  Settings pane lands) brings the old behaviour back.

- `mission_request_close` and `campaign_request_close` now also report `consolidation` (how many drafts
  were prepared, or that nothing was notable).

## 2026-10-31

### Added

- **Every mission now has a steward.** A mission gets a Harnu-owned helper that wakes when something
  happens on it (a PR opens or merges, CI changes, a child session goes idle, a blocker is cleared, or
  every 20 minutes) and does the routine moves for you: rebase a stack after a parent lands, start a
  verifier session when a PR is ready, nudge a stalled child. It can only do that: it never merges,
  closes, chooses a decision or ticks a check, and it works on its own mission alone. It is created
  with the mission and deleted when you end it, it cannot be edited or deleted on its own, and it stops
  when agent control is off or its folder is blocked. Every action it takes is a `steward` line in the
  mission Log. Pass `steward: false` to `mission_create` to opt out.
- **`rebase_stack`.** A new verb that rebases a step's own branch onto a new base in its worktree. It
  never pushes, aborts and leaves the tree untouched on a conflict, and flags the step with a blocker.
- **Mission Brief after a compaction.** When a mission has a steward, Harnu adds three hooks to the
  folder's `.claude/settings.local.json` (and removes them when the mission ends, leaving your own
  hooks alone): after a context compaction the owner session gets a short brief of the mission, the
  compaction is recorded in the mission ledger, and a child session stopping wakes the steward.
- `mission_log` takes a `kind` (`note`, `decision`, `surprise`, `steward`), shown in the Log heading.
- The steward only rebases a step's own branch: a worktree you opened yourself, or one that another
  step or mission also uses, is refused (`NOT_STEP_WORKTREE`) and never rewritten. A pile of blockers
  can no longer crowd the Mission Brief's step table out, and a steward is no longer missed at startup
  when the hook bridge finishes booting before the Scheduler.

- **Sessions can now keep a Campaign: an ordered list of chapters, each of them its own mission.** Five new actions (`campaign_create`, `campaign_add_chapter`, `campaign_get`, `campaign_list`, `campaign_request_close`) store it in your repo's main checkout under `.harnu/campaigns/`, shared by every worktree. A chapter that needs something no earlier chapter produces is refused before anything is written; a mission can now be created as a chapter (`campaignId` and `chapterId` on `mission_create`). Harnu counts chapters done, in review, running and locked from the missions themselves, so nobody can mark a chapter done by saying so. No session can end a campaign: `campaign_request_close` only asks you. The campaign screens come in a later release; today sessions read it through these actions.
- **Specs get a template and a CI gate.** `docs/specs/TEMPLATE.md` fixes the shape of a spec (problem and request atoms, goals, slices with the files each may touch, an acceptance-criteria table with one typed proof per row, open decisions, and an append-only amendments and deviations section), with a `status: draft|approved` and `tier: medium|large|complex` header. A new spec gate, run by CI and by `/local-ci`, lints every approved spec: duplicate AC ids, a slice citing an AC that does not exist, an AC without proof, a `prd`/`adr`/`mockup` path that is not tracked, any gitignored `.harnu/out` path, and any section the tier does not allow. Drafts and older specs are skipped.
- **The campaign now has a full-screen map.** In the campaign popover, **Open map** (no longer switched off) opens every chapter as a tile on a board, joined by arrows that follow what each chapter needs and produces (a chapter nothing depends on follows the plan's order), with the chapter you are on marked "▼ You are here", locked chapters dashed with a padlock, and each side quest hanging under the chapter it was found in. The strip above the board shows the campaign's finish line and, when a chapter repeats one template many times, how far along it is. The right column lists everything you owe with how long each has been waiting (its **Open** button jumps to that chapter), the Steward feed (it says "No steward yet" until the steward lands) and the side quests; click a tile to see that chapter's steps with their four gate dots, **Back** to return. Esc or the ✕ closes it. Every number is the one Harnu computed.
- **The campaign pill now draws a margin rail and the radiant counter.** After "Ch. 9/12 · Step 2/4" a row of thin ticks shows every chapter at a glance (green done, paler green in review, the chapter you are on wider and in the accent colour — amber while something waits on you — and locked ones faint), and a campaign with a repeated-template chapter ends the pill with how far along it is, such as "48/88".
- **A session that is part of a campaign now shows it in the top bar.** The pill reads "Ch. 2/3 · Step 8/9" (chapter, then step), adds "· 3 for you" in amber when something waits on you, and turns green with "Ch. 3/3 ✓" when the campaign is delivered; click it for the new campaign popover: Main quest, Side quests and Locked chapters on the left, the selected chapter's steps with their four gate dots on the right, and everything the campaign owes you underneath. Sessions that are not part of a campaign keep the pill they had. "End campaign…" and "Open map" are shown disabled for now.
- **A mission's popover now lists what you owe as rows, with how long each has been waiting, and shows the last five things Harnu recorded for it.** The old "+N more" fold is gone: the first item stays in the box and every other item is its own row, with a risk dot and an age wherever the record holds a time. A decision waiting for you appears as a "Decide: …" row, and a **Ledger** section lists the last five recorded events (dispatches, pull requests, CI, verdicts), newest first. Opened from a campaign, the popover has a "‹ Campaign · Chapter N of M" link back.
- **Three conversation skills now ship with Harnu and leave a record: `one-by-one`, `grill-me` and `step-by-step`.** Switch them on in **Settings → Skills** (off by default, like every bundled skill). `one-by-one` asks the open decisions of your spec one at a time and writes each answer into the spec's Open decisions table and the project memory; `grill-me` stress-tests a spec or plan and places everything you raise as an open decision, an amendment or a non-goal, then lists what it could not place; `step-by-step` walks you through manual actions and adds each one as a check on the Mission step it belongs to. None of them decides for you or ticks a check on your behalf — a Mission decision is still made with **Choose…**, and checks are still ticked by you.

### Changed

- **The delivery skills now plan and report in campaigns.** `orchestrate-delivery` declares one campaign for an objective with more than one chapter, spells out what each chapter produces and consumes, and details only the next chapter to steps; if Harnu refuses the order it re-orders the chapters instead of forcing the plan. A detour found on the way becomes a side step with a known origin. The `mission` tick now reads each step's gates and the ledger from the mission itself instead of asking GitHub, opens a side step when a gate turns red, and tells you about it with an age and the risk. `status` shows the campaign headline ("Ch. 2/5 · Step 2/4") and `report-back` reads the ledger and links the campaign. Switch the skills on in **Settings → Skills**; single-chapter work behaves as before.
- **A step now reads "verified" only while the facts back it up.** A step a verifying session signed off shows as done, not verified, while its pull request is still open, its checks are running or failing, or `main` is red after the merge, and turns verified again on its own once those are green. Nothing stored is changed, and a step with no pull request is unaffected.
- **Repeated "session completed" notices for the same piece of work now share one Activity row.** When a session working on a mission step or a roadmap card finishes (or asks for you) again within 10 minutes, the Activity bell keeps a single row — it moves to the newest time and reads "already reported · ×N" — instead of adding one row per transition. A different step or card, a different kind of notice, or a repeat after more than 10 minutes still gets its own row.
- **Delivery packets copy their acceptance criteria from the spec instead of retyping them.** `orchestrate-delivery` now writes each AC with the spec's id verbatim plus a short content hash (`AC-3 #a1b2`), forbids inventing an id the spec lacks, and pastes the slice's `files-may-touch` as the scope boundary. Before dispatching it names the entry door and the sizing rule (small work gets card ACs only, no spec), refuses to start while the spec or mockup sits in `.harnu/out/`, and treats landing the spec bundle as a named first unit with an owner. A resolved open decision is recorded as one structured line in project memory. `delivery-verifier` now also appends a deviation row per AC to the spec and flags any edit to a test an AC names as proof as a visible "proof changed" finding.
- **The orchestration skills now hand workers fixed role prompts instead of re-written ones.** `orchestrate-delivery` carries a boot template per role (executor, shipper, lander, reviewer) that cites the right skill by name (`ship`, `land-prs`, `review-peer`) rather than restating its steps, and no longer suggests a plain `gh pr create` when no ship pipeline exists. Every done condition it writes — and the `mission` skill's dispatch packets — must be checkable by the worker alone (commits pushed, tree clean, a report file written); "a message was delivered to another session" is now ruled out, after one worker was re-prompted 578 times by a Stop hook waiting on it.
- **The orchestrator now closes a delivery that ends "on main" by dispatching a lander session**, sizes small fixes without a spec, names the Figma or mockup implementation and QA skills in a UI unit's packet, and hands a long delivery to a fresh owner session at each wave boundary (about 400k tokens of context, or a human merge-and-build pause) with a ready-made resume prompt.
- **The `status` skill now also fires on Portuguese phrasings** such as "como estamos", "onde estamos", "qual o estado" and "tem PR?".

### Fixed

- **The mission ledger now dates a pull request by when it happened.** A "PR opened" or "PR merged" row carries the time GitHub reports for it, not the moment Harnu first noticed it, so the ledger reads in the order things actually occurred. When GitHub gives no time, the row falls back to when Harnu saw it and is marked "observed".
- **A signed-off step's verifier dot no longer stays amber.** When an independent verifier signs a step off but leaves a human part, the verifier gate turns green and only the checks gate waits on the human; a self-verified or merely claimed step still waits on a verifier.
- **A merged unit no longer reads as ten commits of unfinished work.** A worktree whose pull request merged now reports 0 commits in the step's links and pulse, however the PR was merged (squash included); open PRs and branches without a PR count as before.

## 2026-10-30

### Added

- **A mission step is now proven by facts, with four dots to show it.** Each step in the Mission popover ends its label with four dots — PR merged, CI green on the PR, `main` green after the merge, and the verifier's verdict. Hover one for its name and state; the dots keep the last known values (and say so) when GitHub can't be reached. If `main` goes red after a merge, the step keeps its place and a "main is red after #N" line appears under **You**.
- **Side steps, locked steps and decision nodes in the Mission popover.** A detour a session finds along the way can now be tracked as a _side step_ that keeps a known origin ("discovered from B") instead of moving the headline: it sits in a collapsible **Side steps** bucket under the rail, is never counted as left behind, and does not change "Step N of M". A step that depends on another unfinished step, or on an open decision, shows a lock and never takes the current-step marker. A decision node lists its options and what it blocks; you pick one and press **Choose…**, which records the choice in the mission's Log and unlocks the steps it held back. Sessions can declare all of this (`mission_add_step` / `mission_update_step`) but can never make the choice for you. Each main step also shows its rail letter (A, B, C…).
- **Missions keep a ledger Harnu writes itself.** Dispatches, worktree cuts, pull requests opening and merging, CI changes, verifier verdicts, a linked session ending and compactions are recorded as they happen. Sessions can read the latest 20 rows with `mission_get` (and the row count in `mission_list`) but can't write them, so a coordinating session no longer has to re-derive what it already dispatched.

### Fixed

- **Hovering a Scheduler row no longer makes the list jump.** The row's state label and its Run now / Delete buttons now share a fixed-height line, so swapping them on hover or keyboard focus moves nothing.
- **The Scheduler search field no longer shows a box inside a box when focused.** Only the field's own border lights up; the Collapse all button keeps its keyboard focus ring.
- **Scheduler folder groups are now separated by a 1px line.** Collapsed folder headers no longer touch and read as one block; the line holds expanded too, and nothing is drawn under the last group.

### Changed

- **The System Monitor is redesigned.** A Harnu sidebar on the left shows the main-process heap (with its 70% and 85% marks), every Electron process with a bar, and the Harnu-plus-sessions total. A KPI strip on top of the right side gives total RAM (split between Harnu and sessions), CPU, and how many sessions are live and parked with the RAM that parking reclaimed. Sessions are now cards by default — each wearing its folder's colour, with a 60-second sparkline and a bar showing where its memory goes — or a table through the new Cards / Table toggle, which remembers your choice. Expanding a session still lists its own memory and its child processes, and Park now, Close and Test Harnu mod channel work as before. When the heap warns or goes critical, the sidebar gauge, its number and the header gauge turn amber or red with a warning icon.
- **Scheduler folders and rows keep a steady order.** Folders stay alphabetical whatever is running or failing, and inside a folder the workers that are on sit above the ones that are off (pinned first within each), so nothing reshuffles under your pointer.

## 2026-10-29

### Added

- **The Scheduler's worker list is grouped by folder.** Instead of one flat Pinned / Enabled / Off list, each folder gets a tinted header with its initial, worker count, git branch, how many workers are on and off, when the next run is due, **failing** / **running** pills and a small health bar — in a fixed alphabetical order that never reshuffles while workers run or fail. Click a header to fold a folder; a button next to the new search field folds or opens them all, and Harnu remembers what you folded. The search matches worker names, folders and prompts, and the **Running · Failing · Waiting · Off** chips show live counts (click the active chip to clear it). An **Up next** strip lists the next four runs across every folder and folds to a one-line summary.
- **Each Scheduler row shows how the worker has been doing.** A row is two lines on one right edge: the worker's name and state, then `every 30m · haiku · observe` (an `act` worker in amber) with a tick for each of its last ten runs — green ok, red failed, amber timed out, pulsing green running. The history now loads for every worker, not only the selected one.

### Changed

- A pinned Scheduler worker now sorts first inside its folder's on or off group instead of living in a separate **Pinned** group; inside a folder, workers that are on are listed above workers that are off, and running, waiting or failing never moves a row, and the pin is one button in front of the worker's name (accent when pinned, dim otherwise; the hover actions are just **Run now** / **Stop** and **Delete**). The **Enabled** and **Off** groups are gone (use the **Off** chip), the old last-result line is not on the row, and the selected row is marked by its background alone — the thin accent line on its left edge is gone from this list.

### Fixed

- The terminal's right edge is no longer cut off. Harnu sized the terminal grid to the full pane width, so a box's right border and the last one or two characters of wrapped lines slid under the scrollbar; the grid now leaves the scrollbar's width free, in the main pane and in split panes alike. The old scrollbar styling rules that matched nothing in the current terminal were removed.
- The terminal's last column no longer renders half-cut. The terminal drew every character slightly wider than the grid it was sized for (the gap grew with each resize or font-size change), so the final character of a full-width line was clipped at the edge, more so in wider panes. Harnu now stops the terminal's width measurement from feeding back on itself, sizes the grid by the width each character really takes, and keeps one character of margin at the right edge (so a tight fit gives up one column), in the main pane and in split panes alike.

## 2026-10-28

### Added

- **Messages from agents take one line, and a loop tick becomes a live mission card.** In a session with the Harnu mod on, what you did not type no longer floods the transcript. A report from another session is one line: who sent it, the mission and step when it is a `Report for session … · mission … · step …` report, and its first sentence. A finished background task is one line too (`✓ bg task … · exit 0`), and a teammate's idle notice reads `◌ name idle 07:14 · «what they said»`. A `/loop` tick over a mission (its prompt starts with `/harnu:mission tick · <mission id>`) is drawn as a card: the mission's title, a progress bar with "Step 3 of 5 · 1 verified", what is running now and for how long, what it waits on, and what you owe. The card comes from the mission's real state, which Harnu sends to the session, not from the prompt text. A tick that finds nothing new is one dim line, "no change since #14"; one that finds something shows what changed ("stp-3 verified · PR #269 merged"). What you type is never touched, and Ctrl+O shows every row as written. Turn it off with **Draw agent messages compactly** in Settings → General → Harnu mod; sessions already running keep their setting until they restart.
- **Status and report-back replies are drawn as a card.** When a session's reply contains a `status` glance card or a `report-back` final report, the Harnu mod draws it in the terminal as a card: a bordered box with the title, a progress bar and the ledger, a separate yellow box for what needs you, the checklist with aligned labels and coloured `✓ ! ✗ -` marks, and PR numbers and URLs as links. The card border and its progress bar are green when the front is finished (a full bar, "Step 5 of 5 ✓" or 100%, or every step succeeded and no bar is unfinished), red when one step failed, otherwise the accent colour. On a narrow terminal only a checklist row is cut short; what is owed to you and every link wrap. Anything that is not a complete report (a half-streamed block, a `tree` listing, a bare link) is shown exactly as before, and the message itself never changes: Ctrl+O shows it as written. It works in any language, because it reads the report's shape, not its labels. Turn it off with **Draw reports as cards** in Settings → General → Harnu mod; sessions already running keep their setting until they restart.

### Changed

- **Loop tick prompts name their mission on a fixed first line.** The `mission` and `orchestrate-delivery` skills now tell an orchestrator to start every `/loop` or wakeup prompt it arms with `/harnu:mission tick · <missionId>`, so Harnu can recognise which mission a tick belongs to.
- **Orchestration reports use the same format as every other final report.** When an orchestrated delivery finishes, its wrap-up is now the `report-back` rail (`✓` / `-` / `!` / `✗` rows with topology, heartbeat, one row per unit with its PR and `ACs n/m met`, review findings and the delivery report) under the status card, with what you owe in the `you` line and links at the bottom. The emoji checklist (`✅` / `⚠️`) it used to print is gone.

## 2026-10-27

### Added

- **Harnu asks before quitting while agents are mid-turn.** Closing the window (the X button) or quitting with Ctrl+Q or the app menu now shows a native prompt — "2 agents are still working" — listing the sessions by name (up to five, then "and N more") when any session is actively working. **Cancel** keeps the app, the window and every terminal alive; **Quit anyway** quits exactly as before. Idle, parked, finished and errored sessions never trigger it, and it never gets in the way of an update restart or a system shutdown. Tick **Don't ask again** to stop it, and turn it back on from Settings → General → Quitting.
- **Choose which editor "Open in…" launches.** Settings → General → **Editor** now offers VS Code (the default), Cursor, Zed, Sublime Text, JetBrains (IntelliJ IDEA or WebStorm), Neovim and Helix, plus **Custom…** for any other command. The Topbar button (and the one on a folder's page) shows that editor's own mark and reads "Open in Cursor", "Open in Neovim" and so on; nothing changes until you pick something else.
- **Terminal editors open in a Harnu terminal pane.** Neovim, Helix, or a custom command with **Runs in a terminal** switched on start inside a shell pane in the folder's split (or as a folder terminal when no session is selected), in that folder, instead of as a detached process.
- **Custom editor commands.** Write the command with a `{path}` placeholder, for example `nvim {path}` or `code --reuse-window {path}`. It is split into arguments without a shell, and the folder is always passed as one argument, so spaces and odd characters in a path are safe; without `{path}`, the folder is added at the end.

### Changed

- **A missing editor now tells you what to do.** If the editor's command isn't found, the toast names the command and points at Settings → General → Editor; VS Code keeps its "Install 'code' command in PATH" hint.
- The `folder.openInVSCode` shortcut is now `folder.openInEditor`. A chord you already saved in `keybindings.json` under the old name keeps working.
- The Topbar's **Pull requests on GitHub** button now shows the GitHub logo instead of a pull-request arrow, so it no longer looks like the PR Stack Canvas button next to it and makes clear it opens GitHub in your browser.

## 2026-10-26

### Added

- **Colour and dash the arrows on a canvas.** Select an arrow (or arrows together with shapes) and the Properties panel offers **Color** (default, green, amber, red, muted) and **Stroke** (solid, dashed, dotted). The arrowhead follows the line colour, one pick is one undo step, and colours follow the theme. Arrows have no Accent choice because accent is already how an arrow looks by default. Heads up: Harnu 0.3.46 and earlier drops all of an arrow's extra data (its colour and line style, and anything else stored on the arrow) whenever it writes the board, both when you press Save and when a session running in that version draws on it. Shapes, shape styles, text, labels, routes and ids survive; the first release with this feature keeps arrow styles.
- **Sessions can style the arrows they draw.** `draw_canvas` accepts a `style` field (a colour and a line pattern) when adding or updating an arrow, merged into what is there: a session that changes an arrow's label or colour keeps the line pattern you set from the panel, and the other way round.

### Changed

- **Rename folder and Rename repo use the shared dialog shell.** Their corners are 1px rounder, and the card can grow to 84% of the window height (it was 80%) before its body scrolls; Esc, clicking outside and Tab behave as before.

## 2026-10-20

### Added

- The mission popover now shows movement **inside** the current step — for example **21 commits · active 2m ago** — so a long step no longer looks like a stuck one. It counts the commits on the step's linked worktree beyond the branch it was cut from (its pull request's base, or your default branch) and the time of the newest sign of life (a commit, the helper session, or its subagents). After 15 minutes without any, the line turns amber: **no activity for 45m**. "Step N of M" is unchanged; the pill's tooltip repeats the line.
- A step that links a pull request now lists it with its CI state in the popover: **PR #7 · open · CI running**.

### Changed

- A helper session that is idle only because its own subagents are still working now reads **working · helpers** instead of idle, and counts as working for the step and the stalled-mission check. A commit landing on a linked worktree also counts as activity for the stalled-mission check.
- `mission_get` reports the new signals: `derived.steps[].pulse`, `commits` on worktree links, and `helperActivityAt` / `waitingOnHelpers` on children.

### Fixed

- **The daily budget is no longer wrong the day after a weekly reset.** When your weekly window reset during the previous day, "Today" in the Plan usage panel measured spending against the old week's peak, so it showed too small an allowance and 0% spent (for example 0% of 8% instead of 4% of 15%). It now starts from where the new week stood after the reset. A reset that happens while Harnu is open also refreshes the budget straight away instead of waiting until midnight.

## 2026-10-23

### Changed

- **The footer keeps its live figures when the statusLine goes quiet.** Model, context %, cost and the plan-usage
  windows now come from Harnu's companion mod in every session it is loaded in, with the statusLine as the fallback
  (CLI older than 2.1.287, sessions started outside Harnu, the mod switched off, or a session the mod could not
  join). Previously the companion only recorded these figures, so a session went silent as soon as Harnu's
  statusLine entry was lost from `~/.claude/settings.json`.
- **"Not reporting — restart session" appears only when neither source is reporting.** A session the companion keeps
  updating no longer shows the hint just because the statusLine is missing.

### Fixed

- **The footer's model chip follows `/model` without a restart.** After switching the model the chip used to keep the
  old name until the next turn finished (or forever, with the statusLine gone); it now updates within about ten
  seconds.

## 2026-10-22

### Added

- **Browser panes are paused when nobody looks at them, and come back after a restart.** A pane hidden for ten
  minutes lets go of its page (a few hundred megabytes) and shows "Paused to save memory" with a **Click to reload**
  button; a session that needs the page reloads it first and is told so. It is never paused while a session is
  working in it, recording its network, or while a download or your own click is in progress. When you quit and
  reopen Harnu the panes return in their folders, not loaded yet, at the same address, with their zoom, device, network
  switch, scroll position and unsent comment drafts, and load as soon as you look at them. A session's permission to
  drive a pane, a network recording and the "opened by agent" badge do not survive a restart.
- **A session's fifth browser pane is refused up front.** The limit of four panes per folder a session may open is now
  decided before any permission prompt, and the answer lists the panes to reuse; the panes you open yourself never
  count. `browser_list` shows a paused pane as `discarded`, and `browser_snapshot` can now return a live panel's saved
  data.
- **Sessions can drive a browser page — with your permission where it matters.** Five new session verbs act on a
  page: `browser_eval` (run a script and get the result back), `browser_click`, `browser_type`, `browser_fill`
  (up to 20 fields at once) and `browser_press` (Enter, Tab, arrows, `Ctrl+A`…). They aim at elements by the
  names a snapshot gives, wait up to five seconds for the element to be visible and not covered, and say what they
  hit. On a dev server on your own machine a session drives freely. On any other site, and on any pane **you**
  opened, the first attempt asks you: the prompt names the pane, who opened it, the site and the first thing it
  would do. **Allow does nothing by itself** — it only lets the session drive that pane for the next ten idle
  minutes, and the session is told to look at the page and try again. **Deny** blocks that pane for five minutes
  without asking again. Closing the pane, **Disconnect**, blocking the folder or switching agent browser control
  off ends it at once, and so does the pane moving to another site: an Allow given for `localhost:3000` never covers a bank or mail page it later opens. What a session types or runs there acts as you on that page, and the prompt says so.
  Writes to one pane run one at a time (more than 60 a minute is refused), and every call is audited with the
  script or text scrubbed and cut to 200 characters. A pane does not pass clicks or key presses to the first page
  it loads, to a page it reached from a blank page or another site, or after a page redirects itself, so those are refused up front (`PANE_INPUT_NOT_READY`, "reload the pane once") instead of reporting a
  success that did nothing; filling, plain typing and scripts are unaffected.
- **Folder menu: let sessions read the browser panes you open, and name your dev hosts.** Right-click a folder and
  choose **Let agents read browser panes I open** (off by default, this folder only — never its worktrees) so a
  session can look at a page you opened; acting on it still asks you, once per pane. **Trusted dev hosts…** lists
  the names that count as your own dev servers (`app.test`, `*.test`, a docker service name) so a session can
  drive them without asking; only exact names and short wildcards like `*.test` are accepted, and only you can edit
  the list. A pane you opened now shows "An agent can read here" or "An agent can drive here" in its header once a
  session may do so.
- **Zoom in the browser pane.** `−`, the percentage and `+` sit at the right of the address bar; click the percentage to go back to 100%. Cmd/Ctrl `+`, `−` and `0` work while the pane has focus. The zoom is remembered per site, so it is still there next time you open that site, and a session's `browser_emulate({ zoom })` sets the same remembered value.
- **Device mode in the browser pane.** The new phone icon next to the zoom opens seven device classes (`phone-s`, `phone-m`, `phone-l`, `tablet`, `tablet-landscape`, `laptop`, `desktop`) and a custom size. The page really thinks it is on that device — its size, pixel ratio, touch events and, for phones and tablets, a mobile browser identity — and is drawn inside a device frame, scaled down to fit without the page ever seeing the scaling. A second row has Rotate, light/dark, reduced motion and Reset device. Zoom is off while a device is on.
- **`browser_emulate`, `browser_upload` and `browser_download` for sessions.** A session can zoom a pane, show it as a device (the pane's picker shows the same setting), attach files from the folder to a page's file field (inside the folder only, never secrets, up to 10 files of 50 MB) and download a file into `.harnu/out/downloads/`. Free on a pane the session opened; a lease on one you opened, and for uploads on any site that is not your own machine. `browser_open` also takes a `device`.
- **A prompt for downloads you click.** Clicking a download in a browser pane now asks "Save _name_ to `.harnu/out/downloads/`?" instead of silently cancelling. Nothing a download produces is ever opened or run, and downloads a page starts by itself are still cancelled.

### Changed

- **One check decides whether a session's input made a page event or a comment pick.** The page-event gate, the comment
  pick and the registry check had three copies; they now share one. It follows the moment of your own click: a session's
  click that overlapped it, or was still running, makes the event or pick ignored, and the pane now says so ("Ignored — a
  session just acted on this page"). Your own click a moment after a session's goes through.
- **`browser_patch` on a pane you opened needs the same permission as reading it.** It can run script and tells a session
  what matched, so it now asks for **Let agents read browser panes I open** like every other verb; `browser_set_data`
  stays free.
- **Only folders Harnu knows and you have not blocked get their browser panes back after a restart**, an agent's pane
  always keeps the agent's own cookie jar, and a pane's saved address no longer includes its query string.
- **Point-and-comment, tightened.** A browser pane you paused still takes comments (pausing stops the session
  driving the page, not you writing to it); one you disconnected the session from does not, and the comment
  button and composer now say so up front instead of failing after you typed. A comment stays a draft until its
  message has really gone into the terminal, so a session that closed while Harnu waited for you to stop typing
  loses nothing, and moving the mouse over a terminal no longer counts as typing. Text a page hides in
  invisible characters (the Unicode "tag" block, word joiners, soft hyphens) or fakes with look-alike dashes and
  backticks is cleaned out of what the session reads. Pins sit at the top-right corner of their element, the
  hint reads "Click an element to comment · Esc to exit", one Esc closes an empty composer and ends picking,
  the bar shows just "N sent" when nothing waits, the Activity row names the session, and the button's tooltip
  shows your current shortcut. The overlay can no longer be hidden or moved by the page's own CSS, ignores touch
  input while picking, and no longer marks the page's element while it looks up its source file.
- **Recording the network of another site now asks, instead of being refused.** `browser_network` on a page that isn't
  on your own machine used to be unavailable; it now uses the same ask-once permission as driving a page, and
  ending the recording is always allowed. A pane you opened is now refused until you let agents read browser panes
  in its folder, instead of being unavailable to sessions altogether.
- A hidden browser pane in device mode now screenshots the right element: the crop accounts for the device's own size instead of the pane's.
- Browser panes that were never put in a device mode no longer lose their client hints (`Sec-CH-UA`): Harnu used to restore the browser's user agent on every page load, which dropped them. Resetting a device now puts the real hints back, and a pane opened in a device sends its first request as that device.
- A session's `browser_download` by clicking an element now needs the same permission as clicking, on a site that is not your own machine: it was a way to click without asking.
- Uploads refuse more secrets: anything in `.harnu`, `.env*`, `.git-credentials`, `.npmrc`, `.netrc` and `.pypirc` as well as keys, and a path that leaves the folder is refused before you are ever asked.
- A download in a browser pane that a session gives up on (timeout, closed pane) is stopped and leaves nothing in your folder; denying a download you started shows "Download cancelled" instead of a failure; names are cut by bytes and cleaned of direction-changing characters; leftovers of an interrupted save are swept at the next start.
- A session's clicks on a page that emulates touch are now taps, like a finger's: a mouse press never completes while touch is emulated, so the click used to hang.

### Fixed

- **No more "write EPIPE" error dialog when checking for updates.** If Harnu was started from a terminal or
  launcher that has since closed, a routine log line from the update check could pop up an "unexpected error" box.
  Those broken-pipe log writes are now ignored.
- **New sessions start again on Linux.** Every new or resumed Claude session failed at once with
  "execvp(3) failed.: Argument list too long" once Harnu's built-in guide for sessions grew past what Linux
  allows in a single launch argument. Harnu now hands a large system prompt to Claude through a temporary file,
  removed when the session ends, and the guide itself is shorter.
- **Disconnecting a session from a browser pane now lasts across a restart.** It used to come back connected. Panes a
  session has been disconnected from no longer count toward its four-panes-per-folder limit, so they cannot lock it
  out of opening new ones.
- **Restoring browser panes at launch no longer delays the window.** Nothing is read when no browser pane is saved, and
  with some only the pinned projects and each pane's own folder are checked.
- **A browser pane's saved state could stop being written.** Adding a second pane to a folder left the first one's
  saved details in a form the file write refused, so the file silently stopped updating; it now writes plain data.

## 2026-10-21

### Added

- **Point-and-comment on a page.** In a browser pane, click the new comment button in the header (or press
  `Ctrl/Cmd+Shift+C` while the pane has focus), hover any element to see its outline and size, and click it. A
  numbered pin appears on the element and a composer docks under the page: the page gets shorter to make room, and
  nothing is ever drawn over it. Type what should change and press **Enter** to send it to your session now, or
  **Shift+Enter** to keep it as a draft and carry on; **Send N comments** in the bar below sends every draft as
  one message. Pick the session in the **Send to** menu (a session's own pane sends to that session, any other
  pane to the one you are looking at); with no session at all the comment is copied to your clipboard. The
  session gets your words plus a cropped picture of the element, its HTML, a short list of its styles and its
  source file when the page says (Vue, React, Svelte). Whatever the page itself wrote is fenced and marked
  untrusted, so a page cannot pose as you. The composer lives in Harnu, outside the page, so the page cannot
  see what you type, and a page cannot fake a click on a pin. Pins stay on the page, find their element again
  after a reload, sit dashed where they were when it is gone, and go solid and faded once sent. A comment waits
  while you are typing in that session's terminal, and a parked session is woken in the background first.

- **Live panels in the browser pane.** A session can now open one of your project's `.html` files — or write a
  small panel for you from inline HTML — in a browser pane (`browser_open` with `path`, or `html` and `name`),
  and keep it fresh with `browser_set_data` (the panel's state, saved next to your project and re-read on every
  reload) and `browser_patch` (change one number or row right now). Edit the file yourself and the pane reloads
  where you were scrolling; delete it and the pane says "File removed" until it comes back. Buttons in the panel
  can send an event to the session (`harnu.emit`), but only when you really click or press a key: a session that
  clicks its own panel cannot approve itself. Panels are **offline by default**: a panel can't load anything from
  the network, and its own script, links and popups can't take it to another address (only its own folder's files);
  a per-pane **Offline / Network on** switch in the address bar, yours alone, lets a panel that needs a CDN script,
  a web font or an outside link through, and your own address bar can always leave. Only your own files are
  ever served, never anything under `.git` or `.harnu/memory`, and only to the panel itself: a web page in another
  pane, or a background worker it starts, can't read them (a worker started inside a panel can't either).

- **Browser pane — open a real browser beside your session.** The Split button in the Topbar now has a small
  arrow beside it: choose **Browser** and a Chromium page opens in the split stack, with back, forward and
  reload, an address bar (type a URL and press Enter, or `Cmd/Ctrl+L` to jump to it), a title, and the same
  maximize and close buttons as every other pane. Sessions can open one too — `browser_open` for your dev server
  on localhost or any site, then `browser_navigate`, `browser_list` and `browser_close`. A site a session opens
  shows an amber "opened by agent" badge, a local dev server gets a green `local` badge, and the pane menu
  (the ⋯ button) has **Pause agent for 10 min** and **Open DevTools**. Panes a session opened show who is
  connected and can be cut off for good with the unplug button, or paused for ten minutes with a countdown and
  a Resume button. **Allow agents to drive browser panes** in Settings → Control server turns every agent
  write (open, navigate) off at once. When a menu, dialog, toast or palette opens over a page, the page freezes
  to a still image so nothing is ever drawn underneath it, and it comes back when the layer closes. Pages run
  in their own cookie jar, away from Harnu itself: only `http`, `https` and `about:blank` open, popups open as
  a new pane only after you click, downloads and permission prompts are refused, and a page can't reach Harnu's
  own windows or files. Panes you opened can't be driven by an agent yet, and the pane does not reopen after a
  restart — both arrive in later releases, along with opening local `.html` files, reading and acting on the
  page, and point-and-comment.
- **Sessions can read a browser pane.** Five new session verbs let a session see a page it opened:
  `browser_snapshot` (the page as its accessibility tree, with stable names for each element), `browser_screenshot`
  (the whole viewport, the whole page or one element, optionally saved under `.harnu/out/browser/shots/`),
  `browser_console` (everything the page logged since the pane opened), `browser_wait_for` (wait for an element or
  text to appear or go away, the address to change, or the network to go quiet), and `browser_network`. Network
  capture is **off until a session asks for it**: while it runs a red **Network 4:12** counter shows in the pane
  header counting down to when it stops by itself (10 minutes by default, 30 at most), and it also stops when the
  pane closes, when you disconnect the session, or when you switch agent browser control off. It records addresses
  with every query value hidden, never records cookies or sign-in headers, and records response text only if the
  session asked for it. While a session is paused it can still read and stop a recording but not start one. Reading keeps working while a session is paused or agent control is off, never works on a
  pane you opened yourself yet, and stops for good when you disconnect the session. Scheduler `observe` workers can
  read panes too (not capture traffic).
- **The review companion now sees what you have selected, without you doing anything.** While a companion is open, every change of the selection in the Review diff — a click, a range, a drag, a whole file — is shared with it half a second after you stop, as a hidden note. It is never a message and never a turn: nothing is typed into the conversation and the companion says nothing until you start the conversation yourself. While it is answering a question, updates wait and only the latest is sent when the answer is done. There is no send button; the bar keeps **Copy as text** and **Clear selection**.
- **A one-line chip says whether the companion sees the selection on screen** — _Updating…_ or _Companion sees this_ — and never whether it was asked or answered: that describes the conversation, not your selection, and a "reviewed"-style badge would claim more than Harnu knows. When something does not work it says so in one plain sentence with what to do next: **Try again**, **Open Mods settings**, or — when the companion was started before the Harnu mod was on and so can never receive a selection — close it and open a fresh one. Open Mods settings is offered only when the mod is actually off.
- **Copy as text** copies exactly the text the companion would have been sent, so you can paste it into any session. It works with no companion and no mod, and is unavailable only after the head or base moved.
- **A range that spans both sides of a change is sent as the diff rows between its two ends,** exactly as the pane shows them, and the bar no longer carries a note about lines not being included.
- With no companion open nothing is sent, and the bar says so quietly: _Open "Ask a fresh session" first_.

### Fixed

- **Saving a canvas twice in quick succession no longer redraws it and drops your selection.** The second Save made the first Save's delayed file-change echo look like an outside edit, so the pane reloaded the whole board and cleared what you had just selected. The echo of the Save before one that is still landing is now recognised as your own, and a second pane on the same file is told which pane's Save it was. A real outside change, including one that restores the earlier Save's exact content, still reaches the pane.
- **A session's change to a canvas that is just opening is no longer lost.** If a session drew on a board in the instant its pane was opening, the pane could end up showing the old drawing as if nothing had changed, and your next Save wrote that old drawing over the session's change. The pane now waits until Harnu is watching the file before it reads it, so a change in that moment is either in what it shows or arrives as an update. If the watch takes longer than about 3 seconds to start, the pane opens anyway and checks the file again once the watch is ready; [Canvas](docs/user/canvas.md) lists the cases this fallback does not cover.
- **Saving a canvas that is open in two panes no longer gets silently undone.** When the same board was open twice (for example in two worktree panes), the pane you saved from was told to ignore the change, but so was the other pane, which kept showing the old drawing, and its next Save wrote that old state over yours. The other pane now redraws to your Save when it has no unsaved edits, with its view where it was, and shows the "This canvas changed on disk" strip when it does. This holds even if you close the pane right after saving. The pane you saved from still doesn't reload or flag its own Save. Two exceptions remain, both last-writer-wins: saving the other pane over its warning strip writes its version over yours, and two Saves in different panes within roughly 100–250 ms of each other keep only the later one.
- **Clearing the selection now tells the review companion.** Clear selection, Esc, collapsing the file or a refresh that moves the head used to leave the last selection in the companion's context, so it kept answering about lines you were no longer looking at. It is now told that nothing is selected in the review right now, through the same hidden note, after the same half-second pause. Nothing is sent if the companion never had a selection to replace.
- **The line above the companion's prompt no longer disappears after the first answer.** It said which selection the companion has, then vanished once the companion answered while the note was still in its context. It now stays for as long as the selection is the companion's current one, and goes away only when you clear it, run `/clear` in the companion, or close it.
- **A selection made after `/clear` in the companion now reaches it.** Running `/clear` gave the conversation a new id, and Harnu kept addressing the old one, so every later selection failed with _Not connected to the Harnu mod_ and the only way out was a fresh companion. Harnu now follows the companion through `/clear` and a resume.
- **The line above the companion's prompt now actually appears.** After Harnu or the mod restarted, the mod kept counting from the old session and silently ignored every new line, and it never asked the screen to redraw when a line was set or cleared. It now starts over on a new session, tells the truth when it refuses a line, and redraws at once — and a line you replace by selecting something else no longer goes blank while the new one is on its way. In a pane under 40 columns it shrinks to the range alone (`⧉ L21–24`) instead of vanishing.
- **Updates now wait for every answer, not only the first.** A second question about the same selection, followed by a change of selection, used to send the update straight into the answer being written. It now waits until that answer is done, like the first one.

## 2026-10-20

### Added

- **Settings → Keyboard Shortcuts is searchable, grouped and filterable.** Type words to find an action by name, chord or id, or type a key combo (`Ctrl+K`, `F6`, `⌘K`) to see exactly what is on it; a single key name like `delete` matches both ways. Rows are grouped under Sessions, Sidebar, Folders, Views, Panes, Takeovers and App, and the Unbound, Conflicts and Customized chips (each with its total count) narrow the list further.
- **Keyboard access to sessions and the sidebar.** `Cmd/Ctrl+Shift+F` opens the sidebar's jump palette (and closes it again), even from a focused terminal and with the sidebar collapsed. `Cmd/Ctrl+Enter` opens the session under the sidebar's keyboard cursor in a split beside the current one. `Shift+F10` opens the right-click menu for that row, anchored to it.
- Every item of the session right-click menu, closing a folder terminal, starting a new session in the active folder and the sidebar header's buttons can now be given a shortcut in Settings → Keyboard Shortcuts. They ship without one.
- **`F2` renames a folder.** With the sidebar's keyboard cursor on a folder row, `F2` opens Rename folder for it; with no cursor row, it renames the active folder. On a session or repo-group row it does nothing. On most Mac keyboards press `Fn+F2`.
- Every item of the folder right-click menu (except block agents, letting agents read terminals, Modes and the parent-folder pick), the folder row's show older / show archived toggles, and the repo-group menu (rename, reset name, clean up) can now be given a shortcut in Settings → Keyboard Shortcuts. They ship without one and act on the active folder, or for a group on the cursor's group row, else the active folder's group.
- The Fleet rail's header buttons (open approvals, flip the order, filter states, show all) and the popovers in the Topbar and footer (Activity, mission progress, pasted images, Claude service status, plan usage) can now be given a shortcut in Settings → Keyboard Shortcuts. They ship without one; a popover's shortcut works while its button is on screen, and pressing it again or `Esc` closes the popover.
- **`Esc` closes the open view** — the Roadmap board, PR Stack, Review, Cleanup, the Scheduler, the System Monitor, Containers or the usage overview — exactly like its close button, one layer at a time: a dialog, menu or popover on top closes first, then the view's own selection or filter (Cleanup's checked blocks and side panel, a PR Stack filter, the Roadmap's dispatch confirm, a line selection in Review, a canvas beside the view backing out of a shape in progress, a drawing tool or its selection), and only the next `Esc` closes the view. `Esc` in a text field or a terminal still goes there. It can be rebound in Settings → Keyboard Shortcuts.
- **`Cmd/Ctrl+Alt+S` opens Settings on the Keyboard Shortcuts tab**, also as **View → Keyboard Shortcuts…** (on macOS, right after Settings… in the Harnu menu). Every other Settings tab, and the Cleanup, Scheduler, System Monitor and Containers views, can now be given a shortcut too; they ship without one.
- The shortcut recorder now refuses a combo that could never fire for that action — Shift plus punctuation, or Option plus a letter on macOS, on actions with no menu item — keeps the old one and says why under the row.
- **Back and Forward can be rebound.** They are listed in Settings → Keyboard Shortcuts (`nav.back` / `nav.forward` in `keybindings.json`) with their per-platform defaults, `Alt+←` / `Alt+→` on Linux and Windows and `⌘[` / `⌘]` on macOS. A new chord updates the Session menu and still works while a terminal has focus, without opening the menu bar on the Alt release.
- Settings → Keyboard Shortcuts now says when a terminal and a shortcut compete for a key: "Taken from the terminal" under an action whose chord never reaches the program running there, and "The terminal keeps …" under an action bound to a combo the terminal uses itself (copy, paste, `Shift+Enter`, font size…), which won't fire while a terminal has focus.
- **`F6` / `Shift+F6` move focus between panes** — the main terminal, then each split pane top to bottom, wrapping around — even while a terminal has focus (the program there no longer gets `F6`). A collapsed split and the panes behind a maximized one are skipped. On most Mac keyboards press `Fn+F6`. A focused Markdown, Memory, file-browser or canvas pane now shows a thin accent outline.
- **`Cmd/Ctrl+Shift+M` maximizes or restores the focused split pane**; with no split pane focused it restores the maximized one. **Close the focused pane** can be given a shortcut too; a pane with unsaved changes still asks first.
- **A terminal toggle you can bind** (`terminal.toggle`, no shortcut out of the box): it opens a shell pane if the folder has none, otherwise shows and focuses the existing one, and collapses the split when that shell already has focus. It reuses your shell instead of adding a new one each time, and never takes over a terminal an agent opened. Bind it to ``Ctrl+` ``, not `Ctrl+J`: the toggle's chord never reaches a terminal, and `Ctrl+J` is the newline / Enter key there.
- **The command palette lists every action.** `Cmd/Ctrl+K` now finds any action from Settings → Keyboard Shortcuts by name — including the ones with no shortcut, like Rename the folder…, Fork the session or Close the open view — whenever it can run right now, and shows each action's shortcut, updated when you rebind it. Empty, it still shows only a short list of everyday actions.
- **Tooltips show the shortcut.** Hovering a Topbar, sidebar, footer, Fleet rail, view close or split-pane button now reads like "Hide sidebar (Ctrl+B)" (`⌘B` on macOS), following your rebinds; a button whose action has no shortcut keeps its plain tooltip. The session and folder right-click menus show each item's shortcut too, once it has one (Rename folder shows `F2`).
- **Select lines in the Review diff.** Click a line number to select that row, shift-click or drag across the line numbers to select a range, or use the new select-file button in a file's header to select the whole file — including binary and deleted files. A selection stays inside one hunk (past its edge it stops there and says so), shows an accent bar and tint over the diff's own add/remove colours, and works from the keyboard too: arrow keys move, Shift+arrow extends, Enter or Space selects, Esc clears. A bar at the bottom of the review names what is selected and clears it. The selection clears when its file is collapsed, and when a refresh moves the head or the base (the bar says `The head moved (a1b2c3d → e4f5a6b)`). Sending a selection to the review companion is not part of this release.
- **Layer controls in the canvas Properties panel.** Select one or more shapes and use **Send to back**, **Send backward**, **Bring forward** and **Bring to front** at the bottom of the panel. Forward and backward step past the next shape that overlaps the selection, arrows always stay under shapes, and each move is one undo step. Stacking values are written to the file only after you restack, or when you add a shape to a board that already has them; a board without any that you only move, resize, rename or restyle is saved with no new keys.
- **Sessions can set stacking on the canvas.** `draw_canvas` accepts a `zIndex` (a whole number from 1) when adding or updating a node, so an agent can put one shape in front of another.

### Changed

- The menu item and shortcut that open the raw shortcuts file now read **Open keybindings.json** (they used to say "Keyboard Shortcuts…", a name that now opens the Settings tab).
- **The canvas panel is now called Properties, and it shows for every shape.** A card on its own, **Ctrl/⌘ + A**, or a box together with a card now show the Layers buttons instead of no panel at all.

### Fixed

- **Settings → Keyboard Shortcuts shows action names again** instead of raw keys like `keybindings.actions.session.new`, in English and Portuguese, including the conflict badges and the screen-reader labels.
- Pressing `Esc` while recording a shortcut now cancels just the recording; it no longer closes Settings.
- A shortcut now fires only when exactly its modifiers are held: a shortcut on `F7` no longer also fires on `Shift+F7`, nor one on `Ctrl+K` on `Ctrl+Shift+K`.
- The command palette's **Resume last session** no longer picks a folder terminal; it resumes your most recent Claude session, like `Cmd/Ctrl+Shift+R`.
- **A session's drawing on an open canvas no longer disappears the next time you Save.** When a session changed a board that was already open in a pane, the pane never heard about it: it kept showing the old drawing, and your next Save wrote that old state back over the session's change (an arrow it added, a label it renamed) without any warning. The pane now redraws to the session's version straight away when you have no unsaved edits, with your view where you left it, and shows the "This canvas changed on disk" strip when you do. Your own Save still doesn't refresh the pane that made it, and a session's write that lands in the same fraction of a second as your Save is now noticed too. One narrow case remains: if you press Save in the fraction of a second (roughly 100–250 ms) before the pane has heard about a session's write, your Save wins, as it does when you Save over the strip.
- An arrow you delete, save and then bring back with undo is now saved with its label, routing and extra data, instead of losing them.
- An arrow you draw in the canvas pane now stays under the shapes it connects, instead of painting over them until the board was reopened.

## 2026-10-19

### Added

- **Style canvas shapes from a new Style panel.** Select one or more shapes in Select and a panel appears at the left edge of the board with six kinds of control: **Color** (default, accent, green, amber, red, muted), **Stroke** style and **width**, **Corners** (boxes only), **Text size** and **Align**, and **Opacity**. The panel only offers what every selected shape accepts, each pick is a single undo step, colours follow the theme, and in a narrow pane the panel folds into a **palette** button.
- **Sessions can style the shapes they draw.** `draw_canvas` accepts a `style` field on a node (a tone, a dashed or dotted outline, a stroke weight, a font size, an alignment, an opacity). A value Harnu does not know is refused, and styles you set from the panel survive when a session later edits the same shape.
- **Diamond and Ellipse tools on the canvas toolbar.** Two new buttons sit between Rectangle and Arrow. **Diamond** (**D** or **3**) and **Ellipse** (**O** or **4**) work like Rectangle: click to place a standard-size shape, or drag to draw one to the size you want, then type its name. They are handy for decisions and start/end points in a flow. Arrows connect to them like any other shape.
- **Sessions can draw ellipses and diamonds on a canvas.** When an agent draws a diagram with `draw_canvas`, it can now use ellipse and diamond shapes alongside boxes, text, cards and images, and you can move, resize and rename them like anything you drew yourself.
- **Saving a canvas keeps the extra data stored inside an arrow's `props`.** If a board's arrows carry such details (styling, for example), opening the board, editing and saving now writes them back untouched instead of dropping them. Extra data kept anywhere else on an arrow is still not preserved.
- **The canvas has a toolbar.** A small bar floats at the top of the board: **Hand** (drag to move the board), **Select**, **Rectangle** (click to place a box, or drag to size one), **Arrow** (drag from one shape to another), **Text** (click anywhere and type) and **Eraser** (drag across boxes and arrows to delete them all in a single undo step; **Esc** cancels the stroke). Each has a letter shortcut (**H V R A T E**), and most also have a number shortcut; both are shown on the button and in its tooltip, and a short hint underneath explains the active tool until you have used it once. After you create something the canvas goes back to Select.
- **Lock keeps a tool active.** The padlock at the left of the toolbar (or **Q**) stops the canvas returning to Select after each shape, so you can place several boxes or labels in a row.
- **Hold Space to pan from any tool,** and let go to carry on with the tool you had. Right-drag still pans in every tool, and **Ctrl/⌘ + scroll** still zooms.
- **Double-click empty board in Select to place a text label** and start typing.
- **The toolbar wraps in narrow panes.** In a pane too narrow for one row, the buttons wrap onto extra rows instead of running off the edge or covering the zoom controls.

### Changed

- **A click or drag on an empty canvas no longer draws a box.** Select is now the default tool, so a drag on empty board draws a selection rectangle; pick Rectangle (or press **R**) to draw a box.
- **Selecting several things no longer needs Shift.** Dragging on empty board in Select selects everything inside the rectangle; hold **Shift** to add to the current selection.
- **Shift-click or Ctrl/⌘-click toggles a box** in or out of the selection.
- **Renaming moved to the non-drawing tools.** Double-click a box in Select, Hand or Arrow to rename it. In Rectangle and Text the first click already places a shape, so a double-click there places and edits a new shape instead.

### Fixed

- Hovering a canvas shape no longer adds undo steps or empties the redo stack.
- Switching theme with a canvas open now keeps your selection and its resize handles, instead of clearing them.
- The footer no longer goes silently blank when a session has no live statusLine telemetry. It now shows the session's last known model, context and cost, dimmed, with how long ago they were seen on hover and a short reason beside them ("telemetry expired" or "no live telemetry"). Sessions Harnu has never heard from still show their model and context, read from the transcript. Stale values are never presented as live.
- A session that keeps answering but stops sending statusLine telemetry is now flagged in the footer with "Not reporting — restart session"; clicking it restarts the session (the conversation is kept) and the hint clears on the next telemetry.
- When Harnu finds the `statusLine` setting removed from `~/.claude/settings.json` it re-installs it as before, and now also records what it found (time, the file's last-change time, the running `claude` processes) in `heal-log.ndjson` next to the telemetry cache, and posts one Activity notice naming the sessions that started before the repair and need a restart.
- **A brand-new session is no longer swapped for "This session lives in the cloud" a couple of seconds after you open it.** Claude Code creates a session's transcript file a moment before it records your first prompt, and Harnu was reading that empty file as a cloud-only session — hiding the live terminal and leaving no way back, even after a restart. A session whose terminal is running is now never treated that way, and a transcript only counts as cloud-only when it is linked to claude.ai and has sat untouched for over a minute.
- **The cloud panel is no longer a dead end.** It now has a **Resume anyway** button that opens the terminal for that session regardless, so you can see what Claude Code actually says instead of being stuck on a panel. If the transcript later gains a conversation, the terminal comes back on its own.
- **The In Progress limit now counts live work only, and says so when it pauses your batch.** A card whose session died used to keep its slot forever, so a stamped batch could sit undispatched behind four dead cards with no hint why. Now only cards with a live session (running, parked, active in the last week, or still starting) count toward the limit. A card that doesn't qualify gets a **Stale** badge with one-click **Move to Review** / **Move to Backlog** buttons. When the limit does hold approved cards back, you get one Activity notice naming the limit, the used slots and the cards holding them (no repeats for the same pause), and the board's chip turns to `Paused`. The limit is also configurable now: click the chip to change it per repository (1–10, default 5).

## 2026-10-14

### Added

- **A terminal a session is connected to now shows who, and lets you cut it off.** The pane header gets a small pill — "Connected to ‹session›" — that jumps to that session when clicked, shows "(parked)" if the session is at rest and "a closed session" if it is gone, and adds **reading** or **typing** (with a pulsing dot, or just the word under reduced motion) while the session works. The new **Disconnect** button next to it cuts the session off at once, with no confirmation and a short notice; the pill disappears and the shell stays yours (if the Disconnect cannot be applied, the pill stays and an error notice says the session still has access). On a terminal you opened yourself the pill shows only while a session can type in it or is reading it.

- **A session can wait for what a command prints, instead of guessing how long to sleep.** When a session types into a terminal it can now say what it is waiting for: a piece of text the program should print (say `passed|failed` after `npm test`), a quiet period, or a time limit. The call returns as soon as the first of those happens — or when the terminal ends or you disconnect it — and brings back everything printed since the send, so a test run comes back with its summary line in one call. The text is matched against what the _program_ prints; Harnu skips the shell's echo of what the session typed (right-hand prompts and autosuggestions on that line included), so `grep failed log` is not mistaken for a failure. The matched text is hidden the way the rest of the output is when it looks like a secret. A wait never runs longer than its limit (at most 90 seconds), and running out of time is reported plainly, not as an error. A pattern that is too long, doesn't parse, or would match nothing at all is refused before anything is typed, and one that takes too long to evaluate is switched off for that call so it can never freeze Harnu.

- **One switch turns off agent typing everywhere, and Disconnect cuts a terminal off for good.** **Settings → Control server → "Allow agents to type into terminals"** is on by default. Turn it off and every attempt by a session to type into a terminal is refused at once — before any approval prompt, whatever the mode, on your terminals and the ones a session opened — and any typing permission you had granted ends. Reading, the terminal list and Disconnect keep working, and a send already under way finishes. **Disconnect** is permanent for that terminal and stops a session from reading it as well as typing in it; the shell keeps running for you, a session's wait for its output ends immediately with what the screen showed at that moment, and a send cut off between its pieces says it was only partly typed. The Disconnect button sits on the pane's connection chip, and a terminal you disconnect stays disconnected even after a window reload.
- A terminal you opened that a session has permission to type into now shows as freely writable in the terminal list instead of "asks first".

- **Sessions can ask to type into the terminals you open — and you decide, once per terminal.** For a folder where you let agents read your terminals, an agent's first attempt to type into one of them now stops and asks you. The question names the terminal, its working directory, the folder and exactly what would be typed, and never shows the title a program set on the terminal. **Allow doesn't type anything**: it lets agents type into that terminal — the permission belongs to the terminal, not to the one agent that asked — and tells the asking agent to look at the screen and send again, so a request that waited unanswered can never type old keystrokes into whatever is on screen later. After that, sends to that terminal run without asking until it has had no typing for 10 minutes, it ends (a pane reopened under the same name is a new shell and asks again), you block the folder, you turn the read switch off, or you quit Harnu. **Deny** refuses the send and every further one for five minutes without asking again. With "Ask before agent actions" on, the same ask-once rule now covers terminals a session opened itself. A question left unanswered for 30 minutes is denied.

- **Sessions can now type into the terminals they open.** A new `send_terminal` verb types text and presses named keys — Enter, Tab, Esc, the arrows, `Ctrl+C`, `Ctrl+D` and so on — in a terminal a session opened itself, then hands back what the screen shows from that point (scrubbed like every terminal read). Each send goes to the terminal as one write, so your own keystrokes can't land in the middle of it; the one exception is `Esc` followed by more input, which goes out as two writes 50 ms apart. Several sends to one terminal run one at a time, a send that waits more than 10 seconds behind others gives up, and a terminal accepts at most 60 sends a minute. The reply says if you typed in the pane during the call or another session wrote to it. Control characters hidden in text, over-long lines and unknown key names are refused up front, and every send is written to the audit log with the terminal, the owner, the (scrubbed) text and the keys. Typing into terminals you open yourself comes with the approval step described above, and a scheduled read-only worker can never type. The "Allow agents to type into terminals" switch that turns all of this off is described in the entry above about the switch.
- **You can let sessions read the terminals you open yourself — one folder at a time.** Right-click a folder and choose **"Let agents read terminals I open"** (it is off by default, and a worktree of an opted-in folder does not inherit it). Until you turn it on, a session that asks to read one of your terminals is refused and told why; the terminal still shows up in its list, marked as not readable, but with its title, last-output time and exit code left out. Turning it back off closes the door again at once.
- **Everything a session reads from a terminal is scrubbed of secrets first.** Your home folder becomes `~`, and AWS key ids, `Bearer` tokens, `Authorization` values, the password in a `scheme://user:password@host` address, secret-looking `NAME=value` pairs and private-key blocks become `<redacted>`, in the screen text and in the terminal's title, on terminals a session opened as well as on yours. It is a best-effort filter, not a guarantee: a secret in a shape it doesn't recognise can still get through, and a value that merely looks like a secret may be hidden even if the session printed it itself. Scheduled read-only workers can now list and read terminals too, under the same rules.
- **Pin the Scheduler workers you use every day.** Hover a worker's row and click the pin, or use the pin button next to **Run now** in the worker's detail: it moves into a **Pinned** group at the top of the list, whether it is on or off, in the order you pinned them. A pinned worker that is off keeps its dimmed "off" look, so your daily workers read at a glance. Unpin it and it returns to **Enabled** or **Off**. The **Pinned** header only appears once something is pinned, and the pin survives a restart. Sessions can't pin or unpin workers, and editing a pinned worker through an agent keeps its pin.
- **Collapse the Off group.** Click the **Off** header to fold away the workers that are switched off; Harnu remembers it the next time you open the Scheduler. Collapsing never changes which worker you have selected, and opening the Scheduler now lands on the first worker in the list (the first pinned one when you have any).

### Fixed

- **Sends to one terminal now go out in the order they were made.** Two sessions typing into the same terminal at the same moment could swap places depending on whose prefs read finished first; each send now takes its place the instant it arrives.
- **A send no longer types into a terminal that stopped being yours while it waited.** Whether the terminal ended, you disconnected it or you blocked its folder, it is checked again right before every write — and if an `Esc` send is cut short between its two writes, the result says exactly which keys went out instead of claiming all of them.
- **The audit line for a send can't be forged by what was typed, and key names are bounded.** Quotes, text-direction overrides, zero-width characters and line separators in the typed text are escaped, the owner id is escaped and cut, a key name is at most 16 characters, and an unknown key is shown escaped instead of passed through.
- **A send no longer uses up two of a session's read cursors.** It used to evict the oldest cursor a session was still holding.

## 2026-10-13

### Added

- **Sessions can now read the terminals they open.** A new `read_terminal` verb returns the terminal as you would see it — a progress bar that redraws on one line comes back as its last state, colours are plain text, a wrapped line is one line — as the last few lines, just the visible screen (for a prompt, `vim` or `htop`), or everything since an earlier point. Harnu keeps the last 2,000 lines of each terminal for this, and a read never types anything. Terminals you opened yourself can't be read yet. While nobody has the pane open, Harnu answers the questions programs like `nvim` and `fzf` ask their terminal so they don't hang, and hands that job to the pane once you open it; a flood of output slows the program down instead of starving the app.
- **Sessions can now keep track of the terminals they open.** `spawn_terminal` returns a `terminalId`, tells you which session the terminal is connected to, and starts the shell straight away — even in a folder you aren't looking at. A new `list_terminals` verb lists every terminal with its owner, state and size (paths are shortened, and a terminal in a folder you blocked is left out), and `get_session` lists the terminals a session owns. Each folder holds at most four live agent terminals. Two identical `spawn_terminal` calls now open two terminals instead of returning the first one's answer again. Reading and typing into a terminal come in a later release.

### Changed

- **A terminal a session opens now lives with the app, not with the pane.** The shell is started when the session asks for it and the pane picks it up when you first look at that folder, so nothing is started twice. Closing the pane (or the folder going away) always ends that shell and frees its slot, even if you never opened the pane. A shell that quits on its own after a couple of seconds closes its pane, whether or not you were looking; one that dies straight away stays, with what it printed and a note that it ended. Reloading the window keeps the terminals you could see running, and the panes come back on their own. Terminals a session opened are never saved across a restart, so a pane never comes back showing a different shell.

### Fixed

- **A collapsed helper panel now opens when you add a pane.** Collapsing the right panel and then choosing Split → new terminal (or opening a session in a new tab, the file explorer, a markdown viewer or a canvas) used to add the pane out of sight when the folder already had panes. Any pane opened in the folder you are looking at now reveals the panel, including re-opening one that was already there. Panes opened in a folder you aren't viewing still don't pop the panel open, and collapsing it by hand sticks until the next pane is opened.
- **Reloading the window no longer wipes the helper panes you had saved for a folder.** If a session had a terminal open in that folder, the pane list could be saved as empty before your own saved panes were read back. Saved panes are now always read first and kept alongside the live ones.

## 2026-10-12

### Added

- **Cleanup never leaves you at a dead end.** When **Remove** is unavailable, the selection bar now says why in plain text, grouped by cause with counts ("3 can't be removed: 2 locked in git · 1 session open", "Removes 3 · 4 can't: …"), and each cause links to the action that clears it. The same actions are in the item's panel and its Needs review row: **Unlock and remove…** (shows the lock reason git recorded), **Close session and remove…** (parks only an idle Harnu session, never a working one), **Choose what to do with the stack…** (stop a Docker stack other folders share, or remove the worktree and leave it running when it doesn't use the folder; volumes are always kept), **Show how to fix it…** for a folder Harnu can't read (the exact path, its owner and a command to copy, then **Check again**), and a Docker-wasn't-running prompt with **Scan again**. When the refused items carry installed dependencies, **Dehydrate** now says what it frees: "Dehydrate frees 11.70 GB and keeps the code". Each action is one confirm and one background job, removes through the usual guarded steps, shows a spinner while it runs and ends in a toast with the bytes freed or the reason it stopped.
- **Cleanup now cleans its own leftovers: archives and the trash.** Every removal Harnu makes keeps the branch tip and your working state in git as `refs/archive/…` refs, and moves the folder to the system trash. Neither ever went away. A new **Archives** card on the Cleanup screen lists them per repo (**"3 archives · ≈ 2 MB"**, the size being what only those refs keep alive, so always an estimate), and each one shows where it came from (the removed folder or branch, or "detached"), when, its tip, whether a working state was kept, and a button that copies the command to restore it, and its own **Delete…**. A new **In the trash** strip says how much of your trash is Harnu's.
- **Archive retention.** Settings → Cleanup has **Keep archives for N days** (30 by default). Cleanup offers **Delete N older than 30 days…** on each repo, with a confirm that lists exactly what will go. The autopilot only deletes expired archives if you also turn on **Expire archives automatically** (off by default). Deleting archives never runs `git gc`: git frees the space on its next gc, or you can use **Run git gc now…**, which has its own confirm.
- **Empty what Harnu moved to the trash.** A button that permanently deletes only the exact trash entries Harnu itself created: it records each one at the moment it moves the folder, and deletes it only while it is still exactly that entry. A folder you restored and trashed again yourself is never touched, even at the same path. The confirm lists the folders and deletes exactly those, so anything trashed while it is open stays. It always asks first and the autopilot never does it. It works with the Linux (freedesktop) trash; on macOS Harnu checks the entry but leaves that trash alone, and what it can't check is shown as "moved to the trash by Harnu (can't check what's still there)", never as space still in the trash.
- **`list_cleanup` reports archives and the trash.** New `archives` (per repo: count, estimated bytes, how many are past retention), `lastCycle` (`freedNowBytes` / `trashedBytes`) and `totals.archives`, `archiveBytes`, `inTrashBytes`, `inTrashCount`, `trashUnverifiedBytes`, `trashUnverifiedCount`.
- **Cleanup now cleans what its own removals leave behind.** Removing a worktree used to leave things only a terminal could clear; each now has an in-app path, behind a confirm, and nothing alive is ever touched.
  - **Claude transcripts of folders that are gone.** **Other leftovers** lists the `~/.claude/projects` folders whose every transcript names a folder that no longer exists, grouped by repo with their size, sessions and when they were last used. **Delete** (or **Delete all** for a repo) asks first and moves them to the system trash, so you can bring them back. A project whose folder still exists, one that holds a running or parked session, one written in the last 24 hours (a session still writing from another terminal) or one Harnu cannot read is never listed. A folder counts as gone only when that is proven (Harnu removed it, git lists it as prunable, or it sat under a known worktrees folder); a folder that is merely missing, such as a project on a drive or share that is not connected, is listed apart under **Folder not found** with its full path, and moving it to the trash needs a stronger confirm ("I checked: this folder is really gone, not on a drive that's unplugged"). A folder that also holds Claude's memory notes says so.
  - **Containers and networks of a stack whose worktree Harnu removed.** The Docker card has a **Left by removed worktrees** block with the stopped containers and the networks (`docker rm` used to leave the network behind) and a **Clean up** button with its own confirm. Anything running, or a project whose folder came back, is left alone. Volumes are listed apart with **Remove volumes…** behind a stronger confirm (they cannot be restored) and are never removed with the stack or automatically.
  - **"Also delete the branch on the remote"** in the remove confirm, off by default. It appears only when a merged pull request records the merge (an ancestor of `main` with no PR, like `staging` or `release/x`, never qualifies), no open pull request uses the branch as head or base, GitHub does not protect it, and the remote tip is your tip or older. It deletes on the branch's own upstream remote, never an assumed `origin`, with `git push --delete`. The answers are asked when the dialog opens (never on a scan), shared and kept for ten minutes, and asked again when you confirm. If `gh` or the remote cannot be asked, the box is not shown. If the remote refuses, the toast says so and the local clean still stands. The autopilot never does it, and the Settings → Cleanup switch that forbids remote deletes is honoured.
  - **A dehydrated worktree says what is left.** In Needs review its row reads "Dehydrated · 6 MB left" and keeps the normal **Remove**. Dehydrating never changed its verdict: a merged one still becomes ready after the grace period, like a hydrated one.
- **Shortcuts for the Topbar's folder actions.** Settings → Keyboard Shortcuts
  now lists the roadmap board, PR Stack, open in file manager, open in VS Code,
  pull requests on GitHub, Browse files, and open a terminal. They ship with no
  chord — give them one in the pane or in `keybindings.json`. A new native
  **Folder** menu carries the same actions, so a chord you bind fires even while
  the terminal has focus.
- **`Cmd/Ctrl+,` opens Settings.** It's also in the menu (Harnu → Settings… on
  macOS, File → Settings… elsewhere) and can be rebound like any other shortcut.
- **A shortcut slot for the usage overview.** The Usage Dashboard is now listed
  in Settings → Keyboard Shortcuts and in the View menu. It has no chord until
  you give it one.

### Changed

- **Never clean now protects archives too.** A repo on the never-clean list keeps its archives: the autopilot's expiry skips it and deleting them by hand is refused.
- **Never clean holds for archives of a folder too, also by hand.** Deleting an archive whose removed folder stood under a never-clean path is refused (and "Delete older…" leaves it out), even in a repo that is not on the list; the toast names every reason something was left alone.
- **Emptying the trash is safer and clearer.** Harnu re-checks every directory between the trash folder and the entry right before each delete, so a link swapped in at the last moment redirects nothing. A trash entry that is no longer exactly what Harnu moved stays listed as "can't check" instead of being forgotten (a remounted disk no longer makes real entries vanish), and the first trash onto a new disk is recorded too. Toasts say when nothing was emptied, and why a folder was left (disk not mounted, changed, or no exact record). The agent's `list_cleanup` no longer touches the trash ledger at all.
- **Archive sizes ignore what a reflog or the index also keeps, and archives without a time stamp never expire on their own.** The autopilot's notice always mentions the archives it deleted, and the toast counts archives (a tip and its working state are one), not refs.
- **"Freed" no longer counts what is still sitting in the trash.** A clean moves the checkout to the system trash, so its disk space only comes back when the trash is emptied. The progress chip, the success toast, the "Last cycle" line and the autopilot's notification now all say **"400 MB freed now · 2.00 GB in the trash"** (just the first part when nothing was trashed). Removing items from Needs review no longer reports "Freed 0 B · 3 ready items cleaned": it counts the trashed checkouts and says "3 items removed".

### Fixed

- **Deleting leftover Claude transcripts is now honest about the trash.** Moving the transcripts of a folder that is gone to the system trash used to report the whole size as "freed", and Harnu forgot the move, so the **In the trash** strip never counted it and **Empty what Harnu moved to the trash** could not empty it. It now says **"0 B freed now · 4 MB in the trash"**, records the exact trash entry like a removed worktree, and the strip and the empty button include it. A folder you restored and trashed again yourself is still never touched.
- **A detached worktree you removed is one archive, with a date.** Its tip, working state, earlier working states and reflog commits used to appear as a pile of separate "age unknown" archives that never expired. New removals are dated (`refs/archive/detached/<time>/<folder>-<sha>/…`) and shown as one row with its tip, **has working state** and **N reflog commits**; the retention, **Delete N older…** and **Delete…** all act on the row as a whole. Archives an older Harnu wrote are grouped the same way and keep **age unknown**. The copy-restore buttons are unchanged; the commands in the docs use the new `<time>/` path.
- **Retrying a removal no longer piles up archives, and nothing is overwritten.** A detached removal that stopped partway and is retried within a day writes into the same archive instead of opening a new one. Working states kept beside the current one get unique names, so three removals in the same second can't replace each other's only copy. Only refs shaped like Harnu's own (the folder name ends in the first 12 characters of the tip's commit, and the tip is that commit) are grouped and can expire: a hand-made `refs/archive/detached/…` ref is listed as itself and never expires on its own. Deleting an archive deletes exactly the refs, at exactly the commits, that the confirm listed.
- **"Close session and remove" no longer parks a session for a removal that cannot happen.** A detached worktree whose history holds more than 500 separate lines of commits that no branch reaches is refused with `reflog-limit` at the preview, before the session is closed, instead of only when the removal itself runs.
- **The changelog's example of why Remove is unavailable is true again.** It named detached worktrees, which can be removed from Needs review; it now shows real causes (locked, session open).

- **Interrupted-clean notices are safer to answer.** **Start again** is only offered while the worktree and every folder the stack mounts still exist (otherwise Docker would recreate them empty), and says why when it isn't. **Lock again** checks who the worktree is at that moment; if it still isn't clearly the same one, it names the mismatch and the button becomes **Lock this worktree anyway**. A creation time the filesystem could not report no longer counts as a match, and a lock that failed on the same worktree says the lock failed. A mount that is exactly a worktree git lists is that worktree's, not the main checkout's. A step that throws after the unlock or the stack stop is rolled back like any other, and a failure while clearing Harnu's note after a successful removal no longer turns the removal into a failure.

- **Cleanup's guided actions: no dead end in Harnu's own layout, and a cautious boot.** **Stop stack and remove** no longer calls a stack "the main checkout's" just because its mounts are worktrees Harnu keeps inside the main checkout (`.claude/worktrees/*`, or any worktree git lists); only the main checkout's own tree counts. A step that fails with an unexpected error is rolled back and recorded for that item, and the rest of the job goes on. If Harnu quits in the middle of an unlock or a stack stop, the next start puts the lock back only on the very same worktree and never starts containers by itself: an interrupted stop is a notice at the top of Cleanup with **Start again** and **Leave stopped**, a lock that was not put back offers **Lock again** or **Dismiss**, each stays until you answer it, and each is announced in Activity once (and not lost if the window was not up yet). A lock reason's leading and trailing spaces are kept exactly. Fixed a duplicate-key warning in the selection bar when a plain lock and a lock plus shared stack are selected together.

- **Cleanup's guided actions: stacked causes, safer rollbacks.** A worktree refused for several reasons at once (say a shared Docker stack and a lock) now gets **one** combined action ("Unlock, stop stack and remove…") with a single confirm listing every step; when a cause can't be fixed by a step, that one is shown first. A lock reason that git quotes (accents, quotes) is now put back exactly as it was. A rollback only happens while the folder still exists: after the folder is trashed Harnu says a stopped stack was left stopped instead of re-locking or restarting things whose folder is gone. A failed restart after a partial stop names the containers left stopped. If Harnu quits in the middle of an unlock or a stack stop, the next start puts the lock or the containers back and reports it in Activity. **Stop stack** also refuses a stack that a live or parked session holds a mount of. The dry run is now exact (it still asks git whether the registration is ambiguous, and checks the archive is possible before anything is parked). **Scan again** and removing a Keep mark show they are working, and the unmark has an **Undo**.

- **Cleanup's guided "…and remove" no longer changes things for a removal that was going to fail.** The unlock, the session close and the stack stop now run last, after a dry run of everything else (work that changed or could not be read, nested or foreign checkouts, an unreadable folder, a blind scan, protections); if anything else would refuse, nothing is touched. When the removal still refuses after the step, it is put back: the worktree is locked again with its original reason and the containers Harnu stopped are started again. **Stop stack and remove** now only stops (it never removes a container), lists the containers by name, and is refused for the main checkout's own stack and for a stack another folder uses while it has a live or parked session. **Close session and remove** treats only an explicit idle, completed or stopped session as idle (an unknown state counts as busy), warns that parking closes its terminal and says when you opened the session yourself; a session in a nested worktree is no longer counted for its parent. Also: a stack that could not be fully stopped says it was started again, an unreadable folder's owner shows as a user name instead of a number, the **Dehydrate frees …** button now dehydrates exactly the items it counts, and Unlock only goes to the rows git still lists as locked.

- **A detached worktree can now be removed from Cleanup.** These were most of what Needs review held on disk, and every Remove of one was refused, which sent people to `rm -rf` and skipped every safety net. Remove now works on them from Needs review, after you confirm in the red dialog. Harnu first saves the commit and any uncommitted or untracked work under `refs/archive/detached/<time>/<folder>-<short sha>/` (so a commit that no branch holds stays recoverable), then trashes the folder and unregisters it from git. If the refs cannot be written, nothing is removed. A detached worktree is still never part of the hero button or the autopilot, and the old "run `git worktree remove`" hint is gone. How to get one back is in the Cleanup page of the user docs.
- **Removing a detached worktree is safer and clearer.** Commits made while detached and then left behind (only the folder's own history reached them) are saved too, under `…/reflog/`. A worktree with a rebase or bisect still running is not offered for removal, and the panel names the command that ends it. The confirm now lists the untracked files by name and shows the same 12-character commit id the archive ref uses. If you remove the same folder at the same commit twice, the earlier uncommitted-work ref is kept under a dated `wip-…` sibling instead of being overwritten. A halted removal of a detached worktree is now reported as archived.
- **Detached removal no longer drops commits on a long history, and notices `git am`.** Commits only the worktree's own HEAD history reaches are now filtered first and archived in bulk; if more than 500 separate lines of commits (tips) would need archiving, the removal is refused with a clear reason, before any archive ref is written, instead of keeping some. Nothing about what is reachable is remembered between passes, so a tag deleted in between can no longer hide a commit. A `git am` in progress (on any worktree, branch ones included) now refuses removal like a rebase or bisect and names `git am --abort`, and that refusal is remembered. The confirm lists at most 10 untracked files per row, then "and N more", with a total for the dialog.
- **A removed worktree's subfolders no longer linger as ghost rows in the sidebar.** A session started in a subfolder (`api/`, a nested `.claude/worktrees/…`) is its own folder in the sidebar; removing the worktree, from Cleanup or with the sidebar's own **Remove**, used to drop only the worktree's own row. Every gone folder under it, pinned, hidden or known only from its transcripts, is now dropped too.
- **"Folder not found" is stricter about what counts as proof.** A transcript folder is proven gone only while the worktree's own folder is missing: a dangling symlink or an empty mount point where it was (its drive is not mounted), or a folder that exists again, proves nothing. Harnu notes a removal as its own only when the folder was really there and is gone afterwards, and git's "prunable" counts only for its "directory is gone" reason. On Windows the worktree folder is worked out with Windows path rules (drive letters, network shares, case-insensitive), and when it cannot be worked out reliably nothing is proven. No stack leftovers are offered while a compose name could not be resolved, remote facts with any unknown answer are asked again instead of cached, and a view of Docker or the transcripts older than ten seconds is renewed before the next removal in a big batch.
- **A compose project a live folder owns is never offered as a leftover.** A remembered project whose name the main checkout or any existing worktree pins (`myapp`), or runs as by default, keeps its containers and networks out of "Left by removed worktrees".
- **A symlinked worktree no longer keeps subfolder ghost rows.** Rows are matched under both the real and the as-given spelling, and the folder list is read once per cleanup instead of once per row.
- **Cleaning many leftovers at once costs one scan, not one per item.** Volumes, transcript folders and stack leftovers in one request share a single fresh look.
- **A worktree removed from the sidebar now leaves its Docker leftovers visible too.** Its compose stack's containers and network are offered under "Left by removed worktrees" in Cleanup, as for one Cleanup removed.
- **You can select and copy text in files opened in the side pane.** Markdown, plain-text
  files and lessons opened in a helper pane now let you highlight any part of the file and
  copy it with the usual shortcut; before, selection was blocked across the whole pane.
- **The bulk-clean confirm no longer grows past the window.** With many worktrees selected, or a long
  "Harnu cannot remove it yet" list, the dialog used to run off the screen and push its title and the
  Cancel / Remove buttons out of reach. It now stops at 84% of the window height: the title and the
  buttons stay in place and the list and the refused section scroll together in between. The
  Containers remove confirm gets the same cap.

## 2026-10-09

### Changed

- **The Fleet rail no longer jumps around.** Cards used to reshuffle every time a session wrote
  anything, so with a few sessions running the list never stayed put. Inside each state group
  (needs input, errored, stuck, working, done) cards now stay in the order the sessions were
  created, newest on top, and activity never moves them. The groups keep their usual order, and
  the minimized strip follows the same order. A new button in the rail header (next to the
  state filter) flips it to oldest first; Harnu remembers your choice.

### Added

- **Review every mission that needs you, and close the finished ones in one go.** **Review all** on the Activity entry (or a row whose owner session isn't open) now opens **Missions that need you**: your whole pile in three groups — ready to close (the session asked; pre-selected), finished but never verified (listed with the same warnings as the End dialog, not pre-selected) and waiting on you for something else (each has an **Open** button). **Close N as delivered…** opens a confirmation listing each mission and its warnings, with one optional reason; confirming closes them as delivered, one after another, and each mission's log records it as a `bulk close`. If some can't be closed you're told how many, and the review stays open on them. There is no bulk discard, and no session can do this — it only asks for the close.

### Fixed

- **A mission no longer appears twice when two clones of a repo hold the same mission files.** Missions are now listed once by id, in the app and for the agent's `mission_list`: the newest copy wins, and a mission you closed stays closed even if an older clone still says it is active. This also stops the "N missions need you" notice from counting and naming the same mission twice.
- **One mission entry in the Activity bell, with a clickable row per mission.** A mission that needs you used to add a new line to the bell on every reminder, and a line that named several missions could not be clicked at all. Now the bell keeps a single mission entry that lists each mission as its own row (up to five, then **Review all**); it is updated in place and shrinks on its own as you handle missions, and it comes back only when something new needs you. Clicking a row opens that mission's session and its progress popover, without clearing the entry. If the mission's session isn't open in this window, the row is dimmed and the click opens the review of that mission instead.
- **Missions no longer nag.** The sound, taskbar nudge and Activity entry for a mission that needs you used to repeat every 30 minutes for everything, and replayed your whole backlog each time Harnu started. Now a to-do nobody is blocked on (a delivered mission waiting for your close, due checks, an imported finish line to review) rings once and is never repeated, while things an agent is waiting on (a blocker, a re-scope, a step to confirm) are repeated after 30 minutes, 1 hour, 2 hours and 4 hours and then stop. Harnu now remembers what it already told you, so opening it again only rings for what became waiting while it was closed.
- **Removing a worktree of an Electron project no longer stops at "drop deps".** Inside the app, Node's file layer treats any `.asar` file as a folder, so deleting `node_modules` left `electron/dist/resources/default_app.asar` behind and the clean halted before the git step, leaving the checkout and branch in place. Dependency folders (and a worktree's git admin folder) are now deleted with Electron's plain file layer, so the clean finishes.
- **The autopilot's first cycle really only reports.** "Not now" on the first-cycle banner no longer counts as agreeing: it just hides the banner until Harnu restarts. Turning the autopilot on, from the banner or from Settings, always starts with a cycle that only reports. The banner now says what the next cycle may clean (the cap per cycle and today's count) ("the next cycle, in 40 min, will clean the ready items it finds then, up to 20 per cycle. Right now that is 2 items, 944 MB"), plus the Docker prune the acknowledgement also turns on, and when you turned the autopilot on in Settings it offers **Allow cleaning** once it has reported.
- **Retrying a clean that stopped half way keeps the safety checks.** A ready worktree whose clean halted showed up in Needs review, and Retry used the red force path (no dirty or unpushed checks, force-delete of the branch). Retry now runs the same guarded path the autopilot uses, with the ordinary green confirm.
- **Removing a worktree you picked yourself no longer takes edits you made after looking.** In the red Needs review flow, a file edited after the last scan used to go to the trash along with everything else. Harnu now compares the uncommitted work with what you were shown and, if it changed, leaves the worktree alone and asks you to scan again and review it.
- **The first-cycle banner is more honest.** It also names the Docker prune that allowing cleaning turns on (build cache older than N days and dangling images) when Docker cleaning is on and Docker answered, and it describes the worktree part as a cap plus today's count rather than an exact list. The summary line ("autopilot on · …") now agrees with the badge: off, report only, paused or on.
- **An edit made while a forced removal runs is caught too.** The work check now repeats before the dependency folders are deleted and before the checkout is trashed. If Harnu could not read a worktree's uncommitted work when it scanned, it refuses to remove it unseen and says to scan again.
- **The autopilot badge no longer says "on" when nothing will be cleaned.** It reads "Autopilot on · report only" until you allow cleaning, and "Autopilot paused — background scan is off" when the automatic scan is off.
- **A clean no longer leaves "Needs review" ghosts behind.** After every successful clean (the big button, **Remove**, **Clean now**, **Retry**, even the last item before "All clean") the cleaned worktrees used to come straight back as hatched Needs review items saying "Another worktree lives inside this one", with a raw `ENOENT … scandir` error in the panel, while the totals stayed inflated. Only **Scan now** fixed it. Cleaned items now leave the screen the moment the clean ends, the totals match, and the screen reaches "All clean" on its own. A worktree whose folder no longer exists is simply absent, never reviewed.
- **A cleanup that stops partway no longer disappears.** When a clean trashed a worktree's folder but then stopped at the git steps (pruning the registration or deleting the branch, for example because of a git lock), the item used to vanish from the screen while the toast still said "1 needs review". It now stays in Needs review as "Cleanup stopped at …" with the step and the folder, until it is dealt with. Retry cannot finish those git steps when the folder is already gone, so for such an item Cleanup hides Retry, Remove and Dehydrate and shows, in the panel and the list, the step it stopped at and the exact commands to finish by hand (`git -C <repo> worktree prune`, plus `git -C <repo> branch -D <branch>` when the branch is still there and its commit is archived, or the safer `branch -d` with a warning when it is not). The archive refs keep the commit recoverable once the archive step had run. A folder you deleted by hand gets the same note. A real resume is planned.
- **Cleaned items stay gone even if another refresh was already running.** A refresh that started before a clean (Keep, or opening Cleanup) could finish afterwards and bring the cleaned items back. Refreshes that began before a clean ended are now discarded.
- **A broken symlink is no longer treated as a cleaned folder.** A worktree whose folder is a link to somewhere that no longer exists lands in Needs review instead of vanishing.
- **Halted items no longer show raw errors.** A "Cleanup stopped at …" reason shows the step and the folder only; the engine's own error text goes to the log. Remove on an item Harnu could not look inside no longer claims another worktree lives inside it, and the bulk Remove dialog now shows the translated reason for every code.
- **"Harnu could not look inside" has its own reason.** When Harnu cannot read a worktree's folder to check for other checkouts (a root-owned folder, say), the item now says so in plain words and names the folder, instead of claiming another worktree lives inside it. The raw error text is no longer shown, and Remove stays unavailable for that item with a sentence that says why. `list_cleanup` reports the new `check-failed` reason code for it.
- **Removing detached worktrees in Cleanup no longer seems to do nothing.** Picking worktrees with a detached HEAD and confirming **Remove N worktrees** closed the dialog, then Harnu refused every one ("cannot clean this kind of folder yet") and left them all in place, with at most a brief toast. Harnu still can't remove a worktree that has no branch, so it now says so when you click **Remove**: those worktrees are left out of the dialog, which lists only what it can actually remove, and a toast tells you to remove the rest with `git worktree remove`.
- **Cleanup no longer offers a Remove that Harnu is going to refuse.** Locked worktrees, worktrees that hold another worktree or a foreign checkout, a stack shared with another folder, a session still open in the worktree, a commit Harnu could not read, a path it could not resolve and detached worktrees all ended in a red confirm dialog and then "0 cleaned · N need review". Harnu now judges all of them from what it already knows, before you click: the panel shows no Remove button (and **R** does nothing) and says why, with the command that fixes it (`git worktree unlock <path>`); a row in Needs review shows a dimmed trash icon with the reason; **Select all in repo** and **Remove the N marked safe** skip them; a Keep mark or a never-clean path added since the scan (a symlinked path included, read on real paths as Harnu does when it cleans) hides Remove at once, and **Clean now** follows the same rules as **Remove**; **Remove selected** is disabled when none of what you ticked can be removed. A mixed selection still opens one dialog, with a separate **Won't be removed** section that lists each refused item with its reason and the command to fix it, and is left out of the count and out of the request.
- **A locked worktree keeps saying it is locked.** After a refused clean it used to read "couldn't match this worktree to a single git registration", which is not why.
- **An item Harnu keeps refusing no longer sits in "Clean N ready" forever.** When the last check refused a ready item (git cannot unregister it, its commit is unknown, a path does not resolve…), every click ended in "0 cleaned" and the automatic cycle spent its per-cycle limit on the same item every hour. The refusal is now remembered for a few hours: the item leaves the count and the automatic cycle skips it, its panel says "The last clean was refused" and why, and **Retry** tries again. The count of identical refusals outlives that pause, so after two it moves to Needs review with that reason, where Remove and Retry are no longer offered and the panel names the real cause. If the cause is fixed outside Harnu (a registration repaired, a stack stopped), **Check again** on the item's panel forgets the refusal and looks once more: a fixed item is ready again, a still-broken one stays in Needs review with its reason.
- **A stopped Docker daemon no longer pretends to be cleanable.** With Docker installed but not running, every clean was refused with "Docker did not answer" while the button still offered "Clean 19 ready". Harnu never reads a Docker it could not see as "no stacks": with Docker stopped, nothing cleans, by hand or by the automatic cycle, until you start Docker and press **Scan now** (a clean you start by hand looks at Docker again when you click, so it is refused too). The button says **Start Docker to clean these** until then. With no Docker installed at all, worktrees clean as before.
- **Cleanup no longer warns about hidden orphan volumes when none could be hidden.** The Docker card said "Orphan volumes: hidden" with a list of folders even when every volume belonged to a running stack. The warning now shows only when some volume is used by no container and a compose project name could not be resolved; otherwise the card reads "No orphan volumes". The card also says plainly that it counts only build cache older than N days and dangling images, never images in use or the volumes of live stacks.

## 2026-10-08

### Added

- **Ask for an opinion on Needs review items.** In Cleanup, **Ask for an opinion** (in the
  selection bar, the panel, or "on all" above the Needs review list) now works. It starts a
  read-only model session that looks at each item you picked (the diff against the default
  branch, the uncommitted files, the pull request, the reason it needs review and the last
  chat in that folder) and answers **safe**, **keep** or **unsure**, with a reason and the
  evidence behind it. The answer shows as a chip on the row, with the reason and evidence on
  hover and in the panel. **Remove the N marked safe** then selects exactly those items and
  opens the usual remove dialog, where you still confirm each one. The opinion is advice
  only: it never removes anything and never runs by itself. The session reads files in the repository
  folder with `Read`, `Grep` and `Glob` only: no shell, no tool that writes a file, no web tool
  and none of Harnu's own tools. The Claude CLI's own check keeps it to that folder, but the CLI
  may still allow a few of its own working folders, so Harnu explicitly blocks Claude's data
  folder (`~/.claude` and `CLAUDE_CONFIG_DIR`) and Claude's temp folder, and switches auto memory
  off, so a repository's `MEMORY.md` is not added to what it sees (auto memory is off). On Windows, where there is no per-user temp folder name to block, only `~/.claude` (and `CLAUDE_CONFIG_DIR`) are explicitly blocked. If a blocked folder's path could not be written into a rule, Harnu does not run the advisor and answers unsure. Inside the
  repository folder any file can be opened, ignored files such as `.env` included (a hard link
  there to a file elsewhere reads as a file inside it). What it opens is sent to the model like
  any Claude request. If git fails to produce a fact for an item, Harnu says so and answers unsure
  itself. Right before the dialog opens, Harnu re-checks the marked items and leaves out any it
  can no longer confirm as safe. Each question uses model tokens (it runs as the cheap "scout"
  tier of the folder's model routing table, Haiku at low effort by default). Answers are kept
  until the item changes (a new commit, different uncommitted files, a different pull request
  state), so asking again costs nothing, and the chips come back by themselves after you reload
  the window.
- Scheduler workers have a **Network access** switch (Settings → Permission, `observe` workers only). It is off by default. Turning it on gives that worker `WebFetch` and shows a red warning, because a worker that can read any file and also reach the internet can be talked into sending a file out by anything malicious it reads. Workers you already had start with it off, and one Activity entry lists the ones whose prompt mentions a URL or `WebFetch`, so you can switch it back on. When a Claude session asks to turn it on through `create_worker` or `update_worker`, Harnu now asks you first.
- **Rebind Harnu's keyboard shortcuts.** Drop a `keybindings.json` next to your
  `settings.json` — a VS Code-shaped array of `{ "key", "command" }` entries —
  and Harnu merges it over the built-in defaults. `Cmd` maps to ⌘ on macOS and
  `Ctrl` elsewhere, so one file works everywhere; `"key": null` unbinds an
  action; `//` comments are fine. Edits apply on save with no restart — the
  in-app shortcuts, the `⌘K`-style hints, and the native menu (File, View, …)
  all re-bind live. A broken file falls back to the defaults with a toast, and a
  few actions (quit, reload, DevTools, fullscreen) stay reserved.
- **Settings → Keyboard Shortcuts.** A new Settings tab lists every rebindable
  action with its current chord. Click a shortcut and press the keys you want —
  Esc cancels, Backspace clears it. Each row has Reset (back to the default) and
  Unbind, there's a Reset all, and any two actions that land on the same chord
  both get a conflict badge. Renderer-only actions are marked "not in terminal".
  It writes the same `keybindings.json`, so hand-edits and the pane stay in sync.
- **Open keybindings.json in one step.** A new **View → "Keyboard Shortcuts…"**
  menu item and a `Cmd/Ctrl+Alt+K` shortcut (plus an "Open keybindings.json"
  button in the Settings pane) open the raw file in a split-pane editor for when
  you'd rather edit the JSON directly. That chord is reserved, like quit and
  reload.

### Changed

- **Cleanup polish.** Docker bytes now get their own "Docker (cleaned each cycle)" segment in the split bar, so "Ready to clean" agrees with the big button. While a clean runs, the line under the bar reads "Cleaning now · N left". The selection bar's Remove, Dehydrate and Keep have icons. The dialog and the side panel use the same `proj/www` repo label as the map, so two repos called `www` stay apart. Portuguese now calls the review group "Precisa de revisão" everywhere in Cleanup.
- **Cleanup now matches the approved mockup more closely.** Every map region shows its repo as a monospace `proj/www`-style label (the full path on hover), a legend row under the split bar names the three groups and says what a block's area means, Map / List and Scan now have icons, and the Docker card has a "runs each cycle" subtitle, a split bar of cache, images and orphan volumes, and draws orphan volumes in the amber review colour. The confirm dialog gained a close button, icons on the chips and the confirm button, monospace row titles, a one-line breakdown ("3 stacks stopped · 12 dependency folders removed · 12 worktrees trashed") and a "12 ready · 6.44 GB" footer.
- **One unit everywhere in Cleanup.** Sizes use the app's decimal GB/MB on every surface; the docs examples follow.
- **Keyboard-shortcut hints now match your platform.** Every `⌘K`-style hint —
  the empty-state card, the session right-click menu, the shortcut reference —
  is now derived from one source of truth and rendered for the OS you're on:
  `⌘⇧P` on macOS, `Ctrl+Shift+P` on Linux and Windows, instead of always
  showing Mac symbols. Groundwork for rebindable shortcuts.
- The keybindings core's chord/scope comparison key uses a visible separator
  instead of an embedded NUL byte, and the resolved table's `byId` map is typed
  `Partial` to match reality (the reserved actions aren't in it).

### Fixed

- **Cleanup map is readable with many repos.** Repo regions now wrap onto several rows (never narrower than 340 px, with a gap between them) and the map grows downward instead of squeezing every repo into one row. Repo names and bucket headers are no longer cut off, a repo name that is too long ends in an ellipsis with the full path on hover, and a worktree block shows its name and its whole size or folds into "N smaller" — a size is never cut off mid-number.
- **Cleanup no longer says "All clean" before the first scan.** Until Harnu has scanned your worktrees the screen reads "Scanning your worktrees…" and the clean button is disabled; a failed first scan is reported instead of looking clean.
- **Cleanup tooltips tell the truth about In use blocks.** Hovering an In use block now says why it is in use (a session is working there, its pull request is open, it is inside the grace period, the main checkout, or you marked it Keep) instead of the Ready-to-clean sentence.
- **Cleanup's orphan-volume hint is two lines.** A hidden orphan-volume list now reads "Orphan volumes hidden: a compose project name couldn't be resolved in N folders" with a "Show folders" link, instead of a wall of folder names; the Docker cards are as tall as their own content, and the split bar's Docker segment no longer truncates its caption.
- **Cleanup can start a clean and enable the autopilot again.** "Clean N ready" failed at once with "An object could not be cloned", and "Enable autopilot" acknowledged the report but never turned the autopilot on. Both sent live view state across to the main process in a form it rejects; Cleanup, the Reaper and the Settings panes now send plain copies. The first-cycle banner also disables its buttons while it works and shows an error toast, instead of staying silent, when a click fails.
- **No raw codes in Cleanup.** Items stopped because they became dirty, hold another repository's checkout, or could not be unregistered from git now say so in a sentence; any other reason reads "Harnu stopped this item for a safety check", with the raw text only behind Copy error. Every pipeline step has a label.
- **No Remove on an item that holds another worktree or that git has locked.** It could never succeed, so the button and its R shortcut are gone, with a line saying why.
- **The Docker card says when orphan volumes are hidden.** If a compose project name could not be resolved (or the compose scan hit its limit), the volumes block now reads "hidden" with a note naming the folders, instead of a misleading "0 volumes".
- **Cleanup no longer invents a history of what ran.** After a failed clean the panel says what happened ("Nothing was changed", or "Stopped at <step>: <reason>") instead of ticking steps that never ran, and Docker volumes never show up as removed.
- **Retry works for every failed item.** A failed ready item reopens the ready confirmation; a review item opens the review one.
- **The confirmation can no longer drift under you.** If a scan or a running job changes what the dialog showed, it says "This changed since you opened it — review again" and Confirm stays off until you reopen it; what is sent is what you saw when it opened, including the worktree's folder.
- **Every refusal has a plain sentence** in English and Portuguese (grace period not elapsed, protected now, another worktree inside it, and the rest), the needs-review counter ignores items you chose to keep, Keep skips orphan volumes, a failed Remove or Keep shows an error toast, and R / D / K / A work as the panel's shortcuts.
- **Toast copy:** "1 cleaned · 1 needs review" / "… · 2 need review", and the success toast offers "View journal".
- Scheduler `observe` workers can no longer be made to run shell commands through a skill. A skill's `hooks:` header runs commands on its own, outside the tool allowlist, and a repo could ship a skill with the same name as one of Harnu's (for example `delivery-watchdog`) to get it staged. An `observe` worker now always resolves a name Harnu ships to Harnu's own skill (in any letter case), and only loads a personal or project skill it can read as plain text: a header that mentions `hooks`, hides a key with YAML tricks or does not parse is refused, and so is a skill folder holding a symbolic link, a `hooks` folder or other unexpected files. A header whose opening or closing `---` line has anything extra on it (a trailing space, an invisible character, text in front) is refused as well, since Claude Code reads those as valid. The skill is read once and exactly what was checked is what is loaded. Refusals show in the Runs tab as `rejected skill`, and `create_worker`/`update_worker` warn about them. `act` workers are unchanged.
- `observe` workers now see only the Harnu tools they are allowed to use. Tools such as `update_worker`, `delete_worker`, `plan_mission`, `open_file` and `speak` used to appear in their tool list (they were refused only when called); every Harnu tool that is not on the allowed list is now denied by name, and a tool added in a future version is denied by default.
- The one-time notice about workers losing network access is now reliably delivered. It used to be sent while Harnu was still starting, when nothing could show it, and was then lost for good; it is now kept until it has actually been delivered, and refers to the **Network access** switch by name.
- Scheduler `observe` workers no longer have a shell. Their allowlist used to include `git log`, `git diff`, `git show`, `git status` and a few `gh` commands, and a "read-only" `git` command can still write a file: `git log --output=<path>` overwrites any path, so text from a commit message could land in `.git/config` and run as a command on the next `git status`. `Bash` is now denied outright in `observe` mode; the delivery watchdog reads worktrees and PRs through Harnu's own tools instead. The **Extra read commands** field is gone from worker settings, and any saved rules are ignored and listed as `rejected rule` in the Runs tab. `act` workers are unchanged.
- Closed the rest of the same hole for `observe` workers: Harnu now starts each tick with `--tools Read,Grep,Glob,Skill` (plus `WebFetch` only for a worker you opted in to Network access), so the CLI loads no other built-in tool. Before this, `Monitor` (which runs commands), `EnterWorktree` (which runs `git worktree add` and any `post-checkout` hook), the scheduled-task, workflow and `SendMessage` tools and `ToolSearch` were still loaded and callable even with `Bash` denied. They are also denied by name as a second layer, and so are the Harnu tools an `observe` worker may not call, so they no longer appear in its tool list at all.
- **Saving the Containers settings can no longer come back as the defaults.** If the settings were still loading in the background when you saved (a slow disk, a busy machine), the save was written correctly but the window briefly showed the default values instead of what you had just saved. The saved values now always stand.
- **Custom shortcuts recorded on Linux/Windows now behave like the defaults.**
  A chord recorded in Settings → Keyboard Shortcuts off macOS came out as
  `Ctrl+…` while every built-in default is written `Cmd+…`, so re-recording a
  row's own default never returned it to "default", two bindings that share a
  physical key (`Ctrl+B` vs `Cmd+B`) weren't flagged as conflicting, and a
  recorded `Ctrl+Q` slipped past the reserved-chord guard. `Ctrl` now folds onto
  `Cmd` at capture time and in conflict / reserved-chord detection on those
  platforms; a hand-edited `Ctrl+Q` is likewise caught.
- **A rejected rebind no longer lingers in `keybindings.json`.** Binding an
  action to a reserved chord (or a chord the native menu can't express) is
  ignored by the resolver — but the Settings pane used to still write it to the
  file, so every reconcile re-raised the "some shortcuts were ignored" toast.
  The pane now persists only what the resolver accepted, and surfaces the
  warning immediately instead of a file-watch round-trip later.
- **Two actions on the same chord fire once, not twice.** Per the spec the
  first-registered action wins; the renderer was wiring a watcher per binding,
  so a shared chord ran both handlers (e.g. two toggles cancelling out). This
  now also covers the off-macOS case where a hand-edited `Ctrl+B` and a default
  `Cmd+B` are the same physical key.
- **`keybindings.json` writes are atomic** (temp file + rename) and the Settings
  pane serializes its saves, so two quick edits can't interleave into a
  truncated or out-of-order file. A `keybindings.json` symlinked into a dotfiles
  repo is followed to its target rather than replaced with a plain file.
- **A chord whose key is `-` (e.g. `Cmd+-`) works as a renderer shortcut**
  instead of silently doing nothing, including with Shift held.
- **Symlinks are refused at the `keybindings.json` editor path.** The exact-path
  exception the editor pane uses skipped the known-folders check; a symlink
  planted there could have redirected a read or write outside Harnu's folders.
- Recording capture no longer stays armed after you click away without pressing
  a key (it could rebind the next character you typed elsewhere in Settings).
- The in-app shortcut hints show a dash for an unbound action rather than a
  blank gap, and the "recording" label / a couple of doc lines now match the
  design spec.

## 2026-10-07

### Added

- **Sessions can read the cleanup list and release a finished worktree.** Two new agent
  verbs: `list_cleanup` shows the same Ready to clean / Needs review / In use picture the Cleanup
  surface uses (reasons, sizes, orphan volumes, whether the automatic cleanup is on, when the next
  cycle runs; worktrees shown by name, never by path) and is open to read-only Scheduler workers, so a
  worker can report how many worktrees are ready to clean. `release_worktree` lets a session say its merged
  worktree is done, which skips the grace period so it becomes ready to clean at the next scan.
  A release never overrides a safety rule (uncommitted work, an open session, a shared
  Docker stack, a worktree nested inside it, a worktree git has locked, Keep, never-clean, an unresolved path all still hold it back) and it deletes nothing: neither
  verb removes anything, and no agent can clean a worktree. A release belongs to the commit it was made at, and a
  session can name the worktree by its folder or by the name the list gave it. See [Agent control](docs/user/agent-control.md).

- **Automatic cleanup of merged worktrees and their Docker stacks.** Harnu can now clear
  worktrees whose branch is proven merged, together with the Docker stack running from
  each one, on the same hourly timer as the Cleanup scan. It cleans only worktrees it can
  prove are finished: merged for real (the pull request's last commit is the worktree's
  commit, or git itself shows the work is in main), clean, past a grace period, and with no
  Harnu session running in them. It is off by default, and the first run only reports what
  it found ("Found N ready to clean, X GB - enable automatic cleanup?") and deletes nothing. A
  stack's containers, the code (kept as `refs/archive/…` refs), the dependencies, the folder
  and the local branch go in a fixed order, one worktree at a time, and a failure stops that
  worktree only. **Docker volumes are never removed with a worktree**, by the automatic cleanup
  or by hand: they stay, and show up afterwards as orphan volumes for you to review. A cycle that cleaned something posts one
  notification. The Containers view now marks a stack from a merged worktree as a zombie as
  soon as the branch is merged instead of waiting for the idle clock. For now there is no
  settings screen for it: the options live in `gc-prefs.json` in Harnu's settings folder and
  the screen arrives with the next Cleanup update (see [Cleanup](docs/user/cleanup.md)).
  A worktree whose
  cleanup stopped partway shows as needing review, not as ready to clean, everywhere in Harnu.
- **Automatic cleanup is stricter about what is still in use.** Time since the last activity
  now counts any terminal under the worktree, including `claude` runs started outside Harnu and
  sessions parked a while ago, and sessions reached through a symlink. A worktree, or a clone of another repository, inside
  another worktree needs review, and so does one Harnu could not look inside (the reason names
  the folder and the error). A Docker Compose project name written in a subfolder (`docker/compose.yml`,
  an `.env` there, `${VAR}` read from the `.env` beside it) keeps its volumes out of the orphan
  list, and a name that cannot be resolved keeps every volume out. Pressing Keep is remembered
  against the item's state at that moment, a partial settings write no longer resets other
  settings, and cleaning a worktree now unregisters only that worktree from git instead of
  pruning every stale entry in the repository.
- **Automatic cleanup counts every kind of session, and a Keep protects at once.** Headless
  runs (`claude -p`, including Harnu's own scheduled workers) and a stale legacy session index
  now count as activity for the grace period. Pressing **Keep** protects the worktree
  immediately instead of after Harnu has re-checked it, even while a cleaning cycle is already
  running. If Harnu cannot read every compose file it needs to (a scan limit, or a project name
  it cannot resolve), it lists no orphan volumes and says why. Cleanup notifications use the
  same decimal units (`GB`) as the screens.
- **A clean never deletes anything permanently.** If Harnu cannot match a worktree to its own
  registration in git (even through a symlinked path), it leaves the worktree untouched and
  reports why, instead of asking git to remove it for good. Pressing **Keep** again on an item
  that is already kept never drops its mark. If Harnu cannot read Claude's transcripts folder,
  or cannot tell which folder a transcript belongs to, it counts the activity as possibly
  belonging to the worktree and keeps it out of the ready list.
- **Locked worktrees are left alone, and Harnu says so up front.** A worktree you locked in git
  (`git worktree lock`) now shows in Needs review with "This worktree is locked in git", and
  Harnu checks again before it stops any container: if git cannot unregister a worktree, nothing
  is stopped or removed. A lock also counts when a stale duplicate registration points at the
  same folder. If Claude's folder exists but its transcripts folder is missing, Harnu treats
  recent activity as unknown and cleans nothing automatically.
- **Docker housekeeping in the same cycle.** When automatic cleanup is on, each cycle also
  clears Docker build cache older than a week and dangling images, and reports how much it
  freed. It never touches images a stack uses and never removes a volume: volumes nobody uses
  any more, including the ones a cleaned worktree left behind, are listed with their size for
  you to remove one by one, each after its own confirmation, and **a removed volume cannot be
  restored**.
- **Cleaning in the background.** Removing worktrees by hand no longer holds the window: it
  starts a job, reports progress item by item, survives a reload of the window, and a second
  request waits for the first instead of running beside it. Worktrees that Cleanup is not
  sure about (an unmerged or dirty branch, say) can be removed on purpose after an explicit
  confirmation; their code and uncommitted work are archived to `refs/archive/…` first. The confirmation is for what you were
  looking at: if the worktree changed after you clicked (a new commit, a Docker stack that
  started), Harnu refuses it and you look again.

- **The Harnu mod.** Harnu now loads a small mod into the `claude` sessions it starts, so
  it can read what a session is doing from the inside instead of guessing from hooks and
  files. For now it only watches: your sessions behave exactly as before, and every fact
  Harnu already read the old way is still read that way. The mod runs unsandboxed inside
  the `claude` process and talks only to Harnu on this machine. A one-time notice
  explains this the first time you open Harnu after the update; sessions you started
  before you saw it keep running without the mod. For now the
  commands Harnu can send through the mod are housekeeping only (a channel check),
  nothing that steers or approves a session.
- **A switch for it.** Settings → General → Integrations has a new **Harnu mod** switch.
  Off stops Harnu from using the mod right away, switches it off in running sessions and
  keeps it out of new ones; on again reaches new sessions only. Off means the hooks and
  polling Harnu used before.
- **Harnu mod outside Harnu (opt-in).** Settings → Mods → Advanced has a new switch that lets
  `claude` sessions you start in your own terminal load the Harnu mod too, so Harnu can show
  their real state instead of guessing. It is off by default and asks first: turning it on adds
  one folder to `CLAUDE_CODE_PLUGIN_DIRS` in `~/.claude/settings.json`, and turning it off
  removes exactly that entry. Harnu shows an outside session only once its own watchers confirm
  it, never starts prompts in it, never writes into its terminal and does not hold its
  approvals. On a machine with managed settings the switch refuses and writes nothing.
- **The state of the mod, per session.** The hover preview shows one quiet line (`Harnu
mod: live`, `off`, or `legacy` with the reason), and the System Monitor shows the same
  state next to each live session. `legacy` is not an error: it means the session runs
  on hooks and polling, for example because it was started before the notice, because the
  installed Claude Code is older than 2.1.287, or because mods are turned off by a
  setting or by your organization's policy. Harnu only names a cause it actually saw.
- **Test Harnu mod channel.** In the System Monitor, a session whose Harnu mod is `live`
  has a new button on hover, **Test Harnu mod channel**. It sends that session a quick
  check through the mod and tells you how long the round trip took, and the session shows
  a short `Harnu mod channel check` line in its own terminal. Nothing else in the session
  changes, and Harnu has no abort or compact button: the channel behind this one only
  carries the check for now.

- **One Cleanup screen for worktrees, Docker stacks and Docker housekeeping.** Cleanup is
  now a disk-first map: every worktree is a block sized by what it takes on disk, grouped by
  repository and colored by what Harnu thinks of it - ready to clean (proven merged),
  needs review, or in use. A summary line shows what could be reclaimed, whether autopilot is
  on and when the next cycle runs. **Clean N ready** cleans every proven-ready item behind one
  confirmation that lists each one and says plainly that Docker volumes are kept. Click a
  block for its reason, size and what removing it takes with it, then Remove, Dehydrate or
  Keep; Shift+click, or **Select all in repo**, picks several at once. Cleaning runs in the
  background: the button turns into a progress chip, cleaned blocks fade out and the map
  re-flows, you can keep working (or close and reopen the screen), and a toast reports how
  much was freed - or which items still need review. A Docker card and a ranked "Needs review" list
  sit under the map (showing how much build cache and how many dangling images Docker could
  reclaim right now), and the first autopilot run offers to turn it on. "Ask for an opinion"
  is visible but not available yet. See [Cleanup](docs/user/cleanup.md).
- **Cleanup settings for everything automatic.** Settings -> Cleanup now holds every
  autopilot option: on/off, how often it runs, the grace period, the per-cycle cap, which
  categories it cleans, the build-cache age and a never-clean list, and it says plainly that
  Docker volumes are always kept (a removed volume cannot be restored).

### Changed

- **One footer pill instead of two.** The separate Cleanup and Containers pills in the footer
  are now one recycle pill showing how much can be reclaimed; it reads "Cleaning 3/12" while a
  clean runs and "1 needs review" when an item could not be cleaned. Click it to open Cleanup.
- **The Containers view sends cleaning to Cleanup.** Containers stays the place to inspect and
  start or stop stacks; its clean-up button now opens Cleanup, so there is one place to clean.
  Its settings keep only the stack scan options and the idle clock for stacks that belong to no
  worktree. Containers now opens from the **Inspect stacks** link in the Cleanup screen's Docker
  card.
- **Branches and folders that are not worktrees** (local and remote branches, hidden folders)
  now appear under "Other leftovers" on the Cleanup screen instead of in the old row list.

### Fixed

- **A question no longer stays green because a background agent is running.** When a
  session opened a question or approval dialog while a background agent kept working, the
  agent's own tool calls turned the session back to working, so the row stayed green
  instead of orange "needs you". The agent's activity now never clears a dialog the main
  conversation opened; answering it does. A plain turn that ended while agents still run
  keeps showing as working.

- **Files an agent saves in `.harnu/` are now reachable.** The `.harnu/` folder is
  usually gitignored, so Browse files hid it and a path like
  `.harnu/out/roteiro.md` printed in the transcript never became a link. `.harnu/`
  and everything in it now shows in the file tree, turns up when you search, and
  opens from the transcript. Every other gitignored folder (`node_modules`, build
  output) stays hidden.
- **Ctrl+click opens a path from the transcript**, the same as Option/Alt+click: a
  file opens in the viewer pane and a folder is revealed in Browse files. Holding
  either key underlines the paths under the pointer, in the main terminal and in
  helper-pane terminals. Links to web addresses behave as before. (On a Mac,
  Ctrl+click is the system right-click — keep using Option there.)

## 2026-10-06

### Added

- **Back and forward between sessions.** The mouse's back / forward side buttons, and
  `Alt+←` / `Alt+→` (`⌘[` / `⌘]` on macOS), now walk the sessions you viewed, like a
  browser: Back returns to the session you were just in, Forward undoes it, and opening
  a new session clears the forward history. From Folder View or a takeover (Board, PR
  Stack, Cleanup, …), the first Back returns to the session you left. Closed sessions
  are skipped, and the history is kept in memory only, so it starts empty after a
  restart. `Alt+←` / `Alt+→` no longer reach the terminal (use `Ctrl+←` / `Ctrl+→` to
  jump words there). Verified live on Linux only; macOS and Windows are untested.

## 2026-10-05

### Added

- **Settings → Mods lists the mods your sessions can load and what each one can do.** It is
  read-only: each mod shows neutral "can …" chips (runs processes, reads every prompt,
  decides permissions, …) from a static read of its source, plus its hooks and calls on
  expand, and points at where that mod is switched on or off. It never enables, disables
  or installs anything, and it states what it cannot show (destinations, arguments,
  paths, what a session actually loaded). The Harnu mod is always its first row, and a
  banner tells you when Claude Code has mods turned off here or remotely.
- **Third-party notices ship with the app.** Every build now carries `LICENSE` and a
  generated `THIRD-PARTY-NOTICES.md` with the license text of each bundled package and
  of the terminal font (JetBrains Mono under the SIL Open Font License, plus the Nerd
  Fonts glyph sets).
- **Non-affiliation line on the welcome screen.** The onboarding hero now says that
  Harnu is an independent project, not affiliated with or endorsed by Anthropic.

### Changed

- **Voice uses your OS's own speech by default.** A fresh install now speaks through
  `say` on macOS and `spd-say -w` on Linux, instead of a command most machines do
  not have. Windows has no default yet, so set one in Settings → Voice. A command you
  already saved is kept. The read-aloud skill falls back to the same voices when it
  runs outside Harnu.
- **Notification chime is now generated in the repo.** The sound is rebuilt from two
  sine tones by `scripts/gen-notify-sound.py`, so its origin is on record. It sounds the
  same as before.

## 2026-10-03

### Changed

- **Captions, metadata and the danger red are easier to read on the dark theme.** The
  two dimmest text shades now meet the 4.5:1 contrast bar on the app and card
  backgrounds, so hints, eyebrows and file paths no longer fade into the sidebar. The
  red used for stuck sessions, destructive menu items and removed diff lines is a
  touch lighter and leans rose, so it stands out more and no longer reads as orange.
  Disabled controls stay deliberately dim.
- **Two agent-facing refusal codes were respelled for the rename.** A message to a session Harnu does not own is now refused with `RECIPIENT_NOT_HARNU_SPAWNED` (was `RECIPIENT_NOT_CAPY_SPAWNED`), and arming a guard on such a session with `TARGET_NOT_HARNU_SPAWNED` (was `TARGET_NOT_CAPY_SPAWNED`). They are status codes an agent reads, not saved settings, so there is no alias; the self-awareness doc and the user guide use the new spelling.
- **The final rename sweep.** Remaining internal names, temp-file suffixes, dev scripts and the mission eval harness now say Harnu; the old names are kept only where an existing install needs them (the `capy:` skill prefix, `mcp__capy__` rules, `capy://` addresses, `capy-voice`, the `.capy/` legacy folder, the `capycanvas` file format, and `~/.claude/capy-extensions/`).
- A Scheduler worker's saved system prompt now gets the same `/capy:<skill>` → `/harnu:<skill>` rewrite its prompt already did, so an old worker keeps resolving its bundled skills.
- The review pane's local PR refs are now `refs/harnu/pr/<n>` and the Reaper's archive commits start with `harnu-archive:`; nothing reads the old ones back, so leftovers are harmless.

- **The visible name is now Harnu everywhere.** The window title, settings, dialogs, notifications, generated memory files, the README, the user guide and the design guide all say Harnu instead of Capy. The default theme is labelled "Harnu" (your saved theme choice is unaffected), and `harnu .` opens a folder from the terminal. The logo is unchanged for now.
- **Each project's data folder moves from `.capy/` to `.harnu/`.** Memory, the roadmap board, missions and canvases now live in `.harnu/`. On first launch Harnu copies every known repo's `.capy/` into `.harnu/` automatically (a repo you add later, or one that only shows up under "Active elsewhere", is copied the first time Harnu opens it), and the old `.capy/` folder is kept until you delete it. New canvases are saved as `*.harnucanvas.json`; boards saved under the old name still open.
- **The per-repo data folder is now kept out of git automatically.** The first time Capy writes memory, roadmap cards, missions or canvases in a repo, it adds the folder to that repo's `.git/info/exclude` (shared by every worktree), so it never shows up as untracked and your own `.gitignore` is never touched.
- The in-app docs that tell a session about its environment are renamed to Harnu (`docs/harnu-features.md`, `harnu-orchestrator.md`, `harnu-teacher.md`), and lesson results now report to the session as `[harnu-lesson]` instead of `[capy-lesson]` (the teacher still grades old `[capy-lesson]` results). Your self-awareness on/off choice carries over from the old `capy-features.json` file.
- Bundled skills now live under the `harnu:` prefix — `harnu:mission`, `harnu:status`, `harnu:orchestrate-delivery` and the rest — and their texts speak Harnu and call the `harnu` server's tools. The old `capy:` prefix still works as an alias, so a Scheduler worker whose saved prompt says `/capy:mission` keeps staging and running the skill. The read-aloud skill reads `HARNU_TTS_COMMAND` first and falls back to `CAPY_TTS_COMMAND`.
- The agent control server is now named `harnu`: a session sees its tools as `mcp__harnu__<verb>` (was `mcp__capy__<verb>`), its resources as `harnu://…`, and its setup text speaks as Harnu. "Always allow" choices you already saved under the old `mcp__capy__<verb>` name keep working, so nothing re-prompts, new ones are saved under the new name, and Scheduler workers in read-only mode stay locked down under both names. The `capy://` resource address and the `CAPY_POSIX_SHELL` variable are still understood (`HARNU_POSIX_SHELL` takes precedence), and **Copy config** now registers the server under the `harnu` key.
- **The app is now named Harnu.** The package, installer, desktop entry, window class and
  update source all use the new name, and releases publish to `junielton/harnu`. On first
  launch Harnu copies your settings, folders, scheduler workers, skills and voice data from
  your old Capy data directory automatically, so nothing needs re-entering. Existing Capy
  installs do not update in place: install Harnu by hand, then remove Capy.
- **Hooks, statusline and orchestrator-guard entries from Capy are migrated to Harnu
  automatically.** On launch, Harnu replaces the old Capy observer hooks and statusline in
  `~/.claude/settings.json` with its own (your other hooks and a custom statusline are left
  alone), rewrites the orchestrator guard in any folder that still has an armed session so it
  points at the new data directory. A skill you installed outside the app keeps its old
  Capy stamp until you next re-install or toggle it in Settings → Skills; Harnu recognizes
  that stamp as its own and replaces it then.

### Fixed

- The one-time settings copy from an old Capy install no longer carries the stale `capy.mcp.json` (a dead port and token) into the new data directory, and Harnu now deletes the dead `skills/<hash>/capy/` staging folders that copy brought across.
- Opening a canvas board that still sits in a repo's legacy `.capy/` folder no longer reports "not found" while the first-use copy is still running.

## 2026-10-02

### Added

- **The sidebar always lists the git worktrees of the repos it shows.** That includes
  worktrees created outside Capy with no session yet, and ones whose sessions are all
  old. A `git worktree add` or `git worktree remove` on a repo in your sidebar shows up
  within a couple of seconds, with no Rescan.

### Changed

- **The live green pulse is now drawn without repainting the window every frame**, cutting idle renderer and GPU CPU while a session is working. It looks the same; the halo now grows from a ring that the compositor animates, and non-6px dots (footer, mission steps, containers) keep their size and position.

- **Append-only transcript activity refreshes the fleet model at most every 2 s per
  project.** A session that is busy writing no longer rescans its project several
  times a second; new and removed sessions still show up within about a quarter of
  a second.

- **A session's name now reads the same everywhere** — sidebar, top bar, approval inbox, triage
  queue, jump palette, footer and notifications all use the auto-generated title when a session
  has not been renamed, instead of some of them falling back to the first prompt. The sidebar
  filter finds a session by the name it shows.

### Fixed

- **Lower main-process CPU while sessions and subagents are writing.** Transcript
  headers are now read incrementally and subagent headers are cached, so a busy session
  no longer makes Capy re-read every transcript and subagent file in its folder on each
  new line.

- **New sessions and folders show up on their own.** A `claude` started outside
  Capy, or a new project folder, now appears in the sidebar within about a second
  instead of waiting for an unrelated refresh, and Rescan does a single scan instead
  of two. A new session that has not been fully picked up yet no longer briefly
  disappears from the sidebar when something unrelated refreshes it.
- **Busy sessions cost less CPU.** Session updates no longer replay whole
  transcripts to the window (one measured pair carried 27 MB): the first update
  after launch reads at most the last 256 KB of a transcript, and rapid updates to
  one session are batched. A `claude -p` probe can no longer leak an update into
  the sidebar.

- **Renaming a session more than once now updates its sidebar name** — before, the sidebar kept
  showing the session's first name while the top bar showed the new one.

## 2026-10-01

### Added

- **Option+click a pull request link to see it on the PR Stack.** Turn on
  "Open PR links in the PR Stack" in Settings → PR Stack, then Option+click a link
  to an open pull request of the session's repo in the transcript: the PR Stack
  canvas opens, pans to that card and rings it for a moment. Links to other repos,
  merged or closed PRs, or any click while `gh` is unavailable open in your browser
  as before, and a plain click always does.
- **Filter the PR Stack canvas.** A search bar now floats next to the refresh and zoom controls.
  Type GitHub-style qualifiers — `review:approved ci:passing`, `-is:draft`, `author:alice`,
  `label:bug`, `chain:#412` — or just words from a title or branch, and the canvas shows only what
  matches. Four menus (Author, Review, Checks, Labels) do the same with checkboxes and live counts,
  and the two always agree: checking a box writes the token, deleting the token unchecks the box.
  Press `/` to jump to the field, `Esc` to leave it and `Esc` again to clear.
- **Dim or Hide.** Non-matching PRs fade out by default (**Dim**), so you keep the whole picture.
  **Hide** removes them and re-arranges what is left; where a match's ancestors were hidden, a dashed
  "N hidden · #a #b" pill keeps its path to the base, and clicking it shows that stack in context.
  Your own card positions are ignored while Hide is on and come back when you turn it off.
- **The header counts are filters.** Click `ready to merge`, `with unresolved threads` or `needs
retarget` to apply it as a filter; click it again to clear. A count of zero is plain text.

### Changed

- **Capy's delivery skills speak the pill's language.** The bundled `status`, `mission`,
  `orchestrate-delivery`, `delivery-verifier` and `delivery-watchdog` skills now report a mission
  exactly as the topbar does — "Step 4 of 5 · 2 verified" — instead of counting proven steps on
  their own, and the status card prints each of its lines once. Orchestrators declare the whole
  plan when they create the mission (one step per pull request), turn sign-offs like "the
  designer approves the section" into checks on the step instead of extra steps, stop asking you
  to approve a mission, and stop their loop as soon as you end one. A verifier that needs a person
  to confirm something adds it as a check you can tick, and the watchdog no longer skips old
  draft missions. The `mission` skill no longer keeps a copy of each mission in an old-style notes
  file under `.capy/goals/` — the mission is the only record.
- **The mission pill says where the work is: "Step 8 of 9".** The topbar pill, the progress
  popover and the sidebar chip now show the step the work is on — "Steps 4–7 of 9" when several
  run at once, and "Step 9 of 9 ✓" only when every step is done — using the numbers Capy computes
  once for every surface, so they can never disagree. An older mission's "Scope confirmed" step is
  no longer counted; its documents show as scope links in the popover header. The sidebar chip
  wears the same color as the pill (it no longer turns amber on its own) and stays visible while
  the mission needs you.
- **The progress popover answers done, running, waiting, left behind and blocked at a glance.**
  Each step shows one of seven marks — verified, done but not verified, running, waiting,
  blocked, still to do, and left behind — and the header reads "6 done · 6 verified · 1 left
  behind". A helper session appears once, on the step it's working on, with "+1 session" on the
  other steps it touches; its new go-to button opens it inside Capy, and tells you when the
  session isn't loaded yet instead of doing nothing.
- **Tick, add and delete checks right on the step.** Checks waiting for your sign-off show on the
  step that produced the work, marked "due" once that step is reached. Tick or untick them, add
  one with "+ check", or delete one — a label the step already has isn't added twice.
- **End a mission from one dialog, and it leaves at once.** "End mission…" is always in the
  popover: choose **Close as delivered** or **Discard**, add an optional reason, and see what's
  still open listed as warnings that never block you. The mission disappears from the topbar and
  the sidebar the moment Capy confirms — no more waiting for the dialog to close — and if
  something goes wrong you get a message instead of a stuck dialog. The warnings name steps by
  their titles and count properly ("2 steps left behind"), not by internal ids. There is no
  "Approve mission" anywhere any more.
- **A mission reminds you only when it starts needing more from you.** The chime now follows the
  full list of what a mission needs from you: it rings when something new appears or a count
  grows (one due check becoming two), never when you tick something off. A dead old draft never
  rings.
- **Missions start active; the end you agree in chat is the agreement.** There is no draft and
  no "Approve mission" step any more: a session creates a mission already active, declares its
  plan (one step per deliverable) in the same call, and records the finish line it agreed with you
  in chat. Old missions still saved as drafts now read as active — a dead one shows up as stale
  instead of waiting forever for an approval. Planning steps need no reason; once work has
  started, every new step still needs one.
- **Scope is an attachment, not a step.** The spec, PRD and ADR a session names are attached to
  the mission instead of becoming a "Scope confirmed" first step that almost never got proven.
  Missions created before this keep their old first step on disk, and nothing counts it any more.
- **Mission progress is worked out once, by position.** Capy now computes where a mission stands
  — which step it's on, what's done, what's verified, what was left behind — in one place, and
  every session reads those same numbers instead of counting on its own. What a
  mission needs from you is now a full list on Capy's side (approvals, a close, your blockers,
  checks to tick, steps to confirm, an imported finish line to review), not just the first thing.
- **End any mission yourself: close it as delivered, or discard it.** One operator door now
  ends any mission that isn't closed — with an optional reason — whether or not a session asked.
  Unverified work, steps left behind, unticked checks, blockers and a pending new finish line are
  shown as warnings, never as a reason you can't. The choice and the reason are written to the
  mission's log, and the session that owned it can no longer change it.
- **Human checks on mission steps.** A sign-off that belongs to a piece of work — a design check,
  "validated visually", a designer's approval — is now a check on that step instead of a step of
  its own. Sessions add them, and a verifier that finds everything met except the part only a
  person can judge marks the step done and leaves you a check. Only you can tick or delete a
  check.
- **Mission files keep fields a newer Capy writes.** An older Capy reading a mission file no
  longer strips fields it doesn't know about when it saves it back.

### Fixed

- **The pasted-images gallery and screenshot attach work again with newer Claude Code.**
  Newer Claude Code versions save pasted screenshots under the system temp folder
  (`<tmp>/claude-<uid>/…/<session>/images/`) instead of `~/.claude/image-cache/`, so the footer
  `🖼 N` pill vanished and sessions couldn't attach new screenshots to cards or boards. Capy now
  reads both locations, merged per session, and only ever accepts the exact pasted-image files
  there — never the rest of that temp folder.
- **A slow GitHub no longer empties the PR Stack canvas.** A timed-out or failed `gh` call used
  to replace a populated canvas with an empty one that claimed "GitHub CLI is unavailable". Now
  the last good picture stays, the age beside **Refresh** turns amber with a hover explanation
  (timed out, couldn't reach GitHub, answer too large) and a click retries. If the very first
  read fails, the canvas says the refresh failed and offers **Retry** instead. "GitHub CLI is
  unavailable" is now reserved for a missing, signed-out or non-GitHub `gh`. The PR list also
  gets a two-minute budget (the same one the Cleanup scan uses) instead of 15 seconds, so large
  repos stop timing out in the first place.
- **Option+click in a session no longer reaches Claude Code.** When Claude Code
  was tracking the mouse, an Option+click on a link was also passed to it, so it
  opened the link in your browser a second time. Option+click now stays in Capy.
- **A GitHub hiccup no longer un-proves a mission step.** Once a linked pull request has been seen
  open or merged, a read that can't reach GitHub — or no longer finds that pull request among the
  recent ones — keeps the last known state instead of flipping the step back to waiting. A worktree
  cleaned up after its pull request merged still counts as proof. Only a real change, like a pull
  request closed without merging, takes the proof away. Reading a mission never rewrites its file.
- **The mission popover and Close respond quickly.** Open missions are now worked out several at a
  time, and their GitHub lookups are shared — one per repo per minute instead of one per mission —
  so a refresh that took tens of seconds now takes a few.

## 2026-09-29

### Added

- **"Scope confirmed" can prove itself.** A session that starts a mission can now name the
  documents that fix its scope — the spec, the PRD, the ADR — and Capy links them to the first
  step, "Scope confirmed", and marks it proven as soon as they exist in the repo. Paths that would
  prove it without saying anything about the scope are refused, and re-checked every time the
  mission is read: anything outside the repo (symlinks included), the repo root itself, Git's and
  Capy's own folders (`.git`, `.capy`), and worktree checkouts (a linked worktree, a nested clone,
  or anything under `.claude/worktrees`).
- **Know ahead of time whether a mission can close.** Reading a mission now says whether a close
  request would be accepted right now, and if not, why — so a session no longer has to ask and be
  turned down to find out.
- **When a mission is waiting on you — a merge, a key, a decision, an approval of its end or its
  close — Capy plays the confirm chime, asks for your attention and reminds you every 30 minutes
  until it is handled.** Each new wait also leaves one entry in the Activity bell. Opening Capy with
  several missions already waiting gives one combined reminder, not one per mission. Pending
  approvals and a session waiting on your answer are not repeated here — they already ring.

### Changed

- **The bundled delivery skills now agree the finish line with you before any work goes out, and
  tell you when they're waiting on you.** An orchestrating session creates its mission before the
  first dispatch, proposes the end and asks you to confirm it in one question, and links the spec
  it works from. Whenever its turn ends waiting on you — a merge, a key, a decision — it raises a
  blocker in your name, which is what makes Capy chime and re-nudge. When you change how the
  delivery ends (say, stacked PRs you merge yourself), it proposes the new end on the spot.
  Stacked PRs are retargeted to the default branch before you're asked to merge them, and once
  every unit is verified the session verifies the end itself and asks you to close.
- **The mission pill counts finished steps ("3 of 10 done") and keeps counting while the mission
  awaits approval; the approval callout shows the end you are agreeing to.** Before, the pill
  showed the first unfinished step, so one early step left open — often "Scope confirmed" — kept
  it at "Step 1" through a whole delivery, and a draft always read zero. The popover header and the
  sidebar chip use the same count. The draft copy no longer claims that nothing runs before you
  approve: sessions may already be working, and approving agrees the finish line.
- **Missions can now be closed after a normal orchestration.** The coordinating session's
  verification of the final step now counts when it built none of the steps itself — the sessions
  that did the work are linked to their steps, so Capy can tell them apart. Before, the final step
  always came out "self-verified" and the mission could never be closed. A mission whose steps have
  no linked sessions at all still can't be closed this way.
- **A close request is refused while a new finish line is waiting for your approval**, the same
  way your Close button already was — the request and the button now always agree.
- **Pull requests on a mission show the branch they merge into**, so a stacked PR that still
  targets a stack branch instead of the default branch is visible to the coordinating session.

### Fixed

- **The mission progress popover no longer shows a bright native scrollbar.** When a mission had
  enough steps to scroll, the popover drew the browser's wide white scrollbar; it now uses the same
  thin, hover-revealed scrollbar as the rest of the app.

## 2026-09-28

### Added

- **See a mission's progress in the app, and approve or close it yourself.** When the selected
  session owns a Mission, the topbar shows a **Step N of M** pill next to its title. Its color says
  whether it's worth a glance — gray while it's still a draft, blue while it's moving, amber when
  something is blocked, stalled, waiting on you or proposing a new finish line, green once it's
  delivered. Click it for the full progress: every step with how it's proven, what's blocking it,
  the sessions working on it, the finish line, and a "You" line saying what the mission needs from
  you. That's also where your decisions live: **Approve mission** starts a draft, **Approve
  re-scope** accepts a new finish line, **Mark verified** confirms a step that's yours to confirm,
  and **Close mission** closes a delivered one. The sidebar shows the same **N/M** on the session's
  row — amber and always visible when you need to act. A step a session verified on its own work
  never shows as proven.

- **Closing a mission asks first.** Closing is the one mission decision you can't undo, so **Close
  mission** now opens a short confirmation — with a sound and a taskbar/dock nudge, like every other
  confirmation in Capy — and the mission only closes when you confirm there. Cancel, Esc or a click
  outside leaves it open. Approving a mission, a re-scope or a step stays one click.

- **Two more bundled skills: `report-back` and `draft-to-prompt`.** `report-back` is the
  final-report format every multi-step run ends with — one line per step with its real outcome,
  what you owe (always printed, even when it's nothing), the links worth opening, and at most three
  lines of summary. `draft-to-prompt` turns a rough idea into a finished prompt for a Claude model,
  including a boot prompt for a new session, with the model and any long-running setup spelled out.
  Both are off until you switch them on in **Settings → Skills**.

- **Capy's delivery skills now run on Missions.** The bundled `mission`, `status`,
  `orchestrate-delivery`, `delivery-watchdog` and `delivery-verifier` skills read and record a
  coordinated delivery through the mission actions instead of hand-parsing a notes file: a tick is
  one read, the stall flag and what you owe come straight from the mission, and a step is only
  proven when a session other than its author verified it. `delivery-verifier` now grades code, UI,
  research and decision work each against its own rubric — and when a session has no browser tools
  it hands visual checks to you instead of passing them. For one release the `mission` skill still
  also writes the old goal file alongside the mission, and a checker confirms the two agree before
  the old format is retired.

- **A scheduled read-only watchdog can now read missions.** An `observe` Scheduler worker may read
  a mission's progress (never change it), so `delivery-watchdog` can notice a stalled delivery on
  its own. Turn on "carry last result" for that worker and it will not repeat a finding it already
  told you about.

- **Old goal files can become Missions without losing a byte.** A session can now import one of
  the free-form `.capy/goals/*.md` notes files coordinating sessions used to keep, as a new draft
  mission: the goal, what "done" looks like, the listed helpers or units, pending gates, open
  questions and the log are picked out where Capy recognizes them, and the whole original file is
  kept inside the mission byte for byte — even when it uses headings Capy doesn't know. The old
  file is only read, never changed or deleted. When it never said what "done" means, the mission's
  finish line is marked as needing review so the session proposes a real one for you to approve.

- **Missions now show how their linked work is actually doing, and flag when it stalls.** Reading a
  mission works out, fresh each time, the live state of every session, worktree, card and pull
  request linked to its steps — whether each helper session is working, idle or parked, whether it
  is waiting on an approval from you, what's committed and which pull requests are open — and
  checks automatically whether the steps Capy proves on its own really are proven. A running
  mission with no new activity for over an hour and no linked session working is flagged
  **stalled**, by a fixed rule rather than a model's guess; the flag is worked out on every read
  and clears as soon as anything moves. Pull-request details need the GitHub CLI; without it they are simply left out.

- **Sessions can track a larger piece of work as a Mission.** A session coordinating
  work that spans several sessions can now keep one structured record of it — what
  "done" means (declared up front, or the mission is refused), the steps in between,
  what each step is linked to, and a running log — instead of a loose notes file. Seven
  new agent actions cover creating, reading, listing and updating missions; approving
  a draft and closing a finished mission stay yours. Missions live in your repo's
  `.capy/missions/`, shared by every worktree, and never leave your machine. Not to be
  confused with a mission grant, the batch approval — they only share a word.
- **Missions can now be blocked, re-scoped, verified and handed back to you to close.**
  A session can flag what a mission (or one of its steps) is stuck on and whose move it
  is, propose a new finish line that only takes effect once you approve it (and that
  resets the final step's proof, since it was about the old goal), record a step's
  verification — labelled "self-verified", never proven, when the session checked its
  own work — and ask you to close a mission once its final step is independently
  verified and nothing is blocked. Closing stays yours.

### Changed

- **An orchestrator waiting on its dispatched work is no longer parked.** Automatic
  hibernation now skips any session that owns an active mission while at least one
  session linked to that mission is still running, however long the owner itself has
  been idle — so a child's report no longer lands on a parked process. The exemption
  lifts on its own once every linked session has finished or been parked, so a
  forgotten mission can't pin its owner's memory forever.

### Fixed

- **A mission can no longer be closed on stale proof.** Closing re-checks the mission at that
  moment: if its finish line was found unmet after the close was requested, a blocker was raised,
  or a new finish line is waiting for your approval, the close is refused and the progress popover
  says why instead of offering the button.

## 2026-09-23

### Added

- **Jump to a repo's pull requests on GitHub from the Topbar.** When the selected
  folder's `origin` is on github.com, a new pull-request button in the Topbar's right
  cluster opens that repo's Pull requests page in your browser. HTTPS and SSH remotes
  both work. The button stays hidden for folders with no `origin` or one hosted
  somewhere else.

## 2026-09-22

### Added

- **Make a folder default every new session to Orchestrator.** The folder
  context menu has a new toggle, "New sessions start as Orchestrator" (off by
  default): turn it on and every plain session you start there — "+ New
  session", the New session dialog, the keyboard shortcut — boots already
  promoted, with the coordinator contract in its preamble and the structural
  guard armed from its very first turn, no "Promote to orchestrator" click
  needed. The folder row picks up a small crown to show the default is on. The
  toggle is per exact folder — turning it on for a repo never turns it on for
  its worktrees, so an orchestrator can still dispatch executors into its own
  worktrees without them being blocked from editing code. A session the
  default armed keeps its role through a park (hibernate) and resume; an
  explicit demote still always wins. Sessions an agent starts (MCP, a
  board/manifest dispatch, a Scheduler tick, a read-only review companion) are
  never armed by this default.

### Fixed

- **The selected session row keeps one clean highlight behind its chips.** The
  fade behind the right-side chips (count, crown) used the plain sidebar color,
  so on a selected or hovered row it cut a dark block into the highlight. It now
  matches the row's own background.

### Changed

- **Toolbar buttons finally look like one system.** Containers, Cleanup, Usage
  Dashboard, PR Stack, Roadmap, Review, Scheduler and System Monitor each grew
  their own "Scan now"/"Sweep"/"New card" button by hand over time, and it
  showed: four-plus different paddings, radii and font sizes answering to the
  same design. They now all render through one shared `Button` component
  (`components/ui/Button.vue`), so every header and toolbar action across the
  app shares the same height, radius, icon size, gap and 5-variant color
  system (Primary/Soft/Ghost/Danger, plus a new Success tone for reclaim-type
  actions like "Stop running" and "Sweep"). Per-row inline actions inside dense
  lists (a Roadmap card's own pills, a Cleanup row's action cluster) keep their
  smaller, established look — this pass covers header/toolbar-level buttons
  only.

## 2026-09-20

### Added

- **You choose which stacks a clean-up takes.** Every row under "Needs you" now
  has a checkbox, and they all start ticked — so **Clean up N stacks** is still
  one click over everything, and unticking a row is how you leave a stack out.
  The button counts what you ticked and greys out at zero (it stays where you
  left it rather than vanishing), and the dialog lists only the stacks it is
  about to take, with their containers, their total, and their volumes. Leaving a
  stack out protects its data too: a volume it still uses is kept and named
  before you confirm, exactly like one an in-use stack holds. "Needs you" also
  has a select-all / none control that shows a mixed state while you are picking.
  The selection follows the stacks themselves, so a background scan never moves
  it; a stack that appears after you have unticked something arrives **unticked**,
  so nothing is ever removed on the strength of a box you never saw. Capy still
  decides what a clean-up is _allowed_ to touch — your picks can only ever take a
  stack out of one, never add one Capy refuses.
- **Clearing out every dead container is one action now.** Containers gained a
  **sweep**: it stops and then removes every stack under "Needs you" — every
  zombie and every orphan, running or already exited — in one go, instead of one
  Remove dialog per stack. Capy picks what a sweep touches; a stack a session is
  working in, one from a repo's main checkout, one that is not a zombie yet, and
  one Capy cannot attribute to a folder are never swept. A running stack is
  stopped first and only then removed, so Capy still never forces a removal, and
  a stack that fails to stop is reported and left alone. Removing volumes stays
  opt-in and happens only after every container is gone, so a volume two swept
  stacks shared is reclaimed once both are, while one anything else still uses is
  kept. The whole sweep is one entry in Recent. Sweeping is yours alone: agents
  still stop and remove stacks one at a time.
- **"Clean up N stacks"** sits next to "Stop N running" at the top of Containers
  and is how you run that sweep. It appears whenever at least one stack is a
  zombie or an orphan, and unlike the stop button it never acts on the click: it
  opens one dialog that names every stack it would take, its containers, and the
  total — "Clean up 12 stacks? 47 containers will be removed." Volumes stay
  opt-in behind a box that always opens unchecked, now totalled across the whole
  sweep in one line, with any volume that survives it named underneath. While the
  sweep runs the button counts the stacks it has cleared, and a sweep that did
  not finish keeps the dialog open, says how many stacks it did clean, and names
  each one it could not with docker's own reason.

### Fixed

- **The clean-up dialog is binding: what it lists is what gets removed.** Capy
  re-checks the machine the moment you confirm, so a stack that crossed its
  zombie threshold — or lost its worktree — while the dialog sat open used to be
  swept along with the rest, volumes included, without ever having appeared in
  the list you read. The confirm now carries the list it showed you, and if the
  machine moved in between the whole clean-up is refused: **nothing is deleted**.
  The dialog stays open, says so, refreshes to the current list, and waits for
  you to confirm again.
- **The clean-up list no longer moves while you are reading it.** The dialog used
  to be a live view of the latest background scan, so a scan landing while it sat
  open rewrote both the list on screen and the list your confirm would carry —
  together, and without a word. Capy had nothing to refuse, because the two still
  agreed; you simply confirmed a list you had not read. The dialog now reads the
  clean-up once, when it opens, and a scan that changes what it would take
  refreshes it **and tells you**, re-ticking the volume box off, so the next
  confirm is one you made on the list in front of you. While a clean-up is
  actually running the list holds still: stacks leaving the scan then are the
  clean-up working, not the machine moving.
- **The clean-up now runs.** Every confirm failed outright — "The action didn't
  run — the request failed", with _An object could not be cloned_ underneath —
  and nothing was ever removed. The dialog was handing its volume list to Capy
  exactly as the screen held it, and that internal form cannot cross between
  Capy's windowed and background halves, so the request died on the way out
  instead of reaching the part that does the work. Every container action now
  leaves the screen as plain data.

## 2026-09-18

### Removed

- **The experimental "Host agent teams in Capy" toggle is gone.** It let a
  session's context menu relaunch that session as a team lead hosting its
  agent-teams teammates as native Capy panes, by impersonating iTerm2's `it2`
  CLI. Teammates still run exactly as before through Claude Code's own tmux
  backend, and still group under their lead in the sidebar — only the
  experimental native-pane hosting path is removed.
- **The footer's "N waiting on you" teammates indicator is gone**, along with
  the agent-team board observer that fed it (the disk watcher over
  `~/.claude/teams` + `~/.claude/tasks`, and the `TaskCreated`/`TaskCompleted`/
  `TeammateIdle` observer hooks). The sidebar's Team board view this fed was
  already removed in an earlier release, leaving the footer pill as its last
  consumer. The sidebar's teammate grouping (nesting a team's members under
  their lead session) is unaffected — it reads transcript metadata, not this
  observer.

## 2026-09-11

### Added

- **Agents can stop, start and remove your Docker containers.** Three new verbs,
  `stop_containers`, `start_containers` and `remove_containers`, run the same
  Stop, Start and Remove as the Containers view, with the same safety rules.
  Stopping and starting run without asking because both can be undone. Stopping a
  stack a session is working in, or one from a repo's main checkout, needs an
  explicit force, and a forced stop always asks you first. Removing always asks,
  whatever your settings, handles one stack at a time, and deletes volumes only
  when asked, after the containers, never one another stack shares. Containers
  Capy can't tie to one of your folders, and containers in a folder you blocked,
  are never touched. Every action shows up in the Containers history marked as an
  agent's. Read-only Scheduler workers can't use these verbs.

- **Agents can list your Docker containers.** A new `list_containers` verb gives
  a session the same facts as the Containers view: every compose project or
  standalone container, the folder it belongs to, Capy's verdict on it (zombie,
  orphan, active, protected, pending or unknown), the memory, ports and volumes it
  holds, and the recent stop/start/remove history with who did each one. A
  session can ask about one repo and its worktrees, or everything. Paths are
  shortened like every other fleet read, containers in a folder you blocked are
  listed but marked off-limits, and a missing or stopped Docker is reported as
  such, never as an empty list. Read-only Scheduler workers may use it, so a
  worker can watch for zombie containers.

### Fixed

- **A restore command no longer leaks a folder path with a quote in its name.**
  When a container's folder name held a single quote, the "how to recreate it"
  hint in an agent's container history showed the full path instead of the
  folder's short name.
- **Containers: find the docker stacks your worktrees left running, and clean
  them up.** A new **Containers** view (open it from the footer pill, which
  counts the stacks that need you) lists every docker stack on the machine and
  traces each one back to the worktree it came from. Stacks nobody has used for
  two days are **zombies**, stacks whose worktree was deleted are **orphans**,
  and everything else — a stack a session is working in, your main checkout's
  stack, one Capy can't place — is listed under **Leave alone**. The top of the
  view says how much RAM and how many ports stopping the zombies would free.
  **Stop N running** stops every running zombie and orphan in one click;
  **Remove…** only works on a stopped stack and always asks first, keeping its
  volume unless you tick it. Every action lands in **Recent** with the command
  that undoes it.
- **Containers settings, and a heads-up when a stack turns zombie.** A new
  **Settings → Containers** tab lets you turn the background scan off, choose
  how often it runs (every 30 minutes up to once a day), and decide how many
  days unused make a stack a zombie — the rows re-sort as soon as you change
  it. With **Notify me about new zombies** on (the default), the first time a
  stack becomes a zombie Capy adds one entry to the Activity bell, and clicking
  it opens Containers. Each stack is announced once, even across restarts.

### Fixed

- **Containers: a stack Capy restarted, then someone stopped outside Capy, no
  longer misreads as "stopped by Capy".** The master list only reads a stack's
  own most recent action now, instead of matching any past stop in its history.

## 2026-09-10

### Added

- **PR Stack — the card now says when a human asked for changes.** A PR whose
  review verdict is _changes requested_ used to render the same neutral grey
  `review` chip as a PR nobody had opened, which are the two most different
  states a PR can be in. It now gets its own red chip, ranked below `conflicts`
  and `retarget` and above `approved`.
- **PR Stack — drafts are marked on the card.** A `draft` badge sits on the
  identity row beside the PR number, so it stays visible when you zoom out past
  70% and the chip row is gone. GitHub already told us; the card just never drew
  it.
- **PR Stack — the card now says who a review is waiting on.** A PR with a
  pending reviewer request shows a grey `waiting @dberri` chip beside `review`
  (`+2` when more are pending, teams included), and the expanded card lists all
  of them. A PR with no reviewer pending — nobody asked yet, or a reviewer who
  already left comments without a verdict — keeps the lone `review` chip, so
  _no one pending_ and _asked, no answer_ — which call for different next steps —
  no longer look identical. The chip only appears while there is no verdict:
  once a PR is approved or has changes requested, a leftover request is noise.
- **PR Stack — every card says how big the PR is.** A grey `+412 −38 · 9 files`
  chip closes the card's chip row, so a 12-line fix no longer looks exactly like
  a 900-line refactor when you are choosing what to review next. Thousands are
  shortened (`1.2k`, always rounded down) and the expanded card lists the exact
  numbers. It is deliberately grey rather than GitHub's green and red — size is
  not a verdict — and a PR whose size GitHub did not report shows no chip at
  all, never `+0 −0`.
- **PR Stack — a card shows when auto-merge is armed.** A PR that GitHub will
  merge by itself once its checks and reviews clear used to look exactly like
  one waiting on you. It now carries a small timer icon beside its age,
  still visible when you zoom out, and its drawer names the merge method and who
  armed it — for example `squash, armed by @you`.
- **PR Stack — unresolved review threads on the card.** An amber `3 unresolved`
  chip now sits next to the status chip, because a PR can read _approved_ and
  still carry open threads. It counts only threads on code that still exists;
  threads on rewritten code are listed separately as _outdated_ in the card's
  drawer. The header gains a `N with unresolved threads` count. If GitHub could
  not be asked, the card shows nothing rather than a false `0`. This costs one
  extra GitHub API call per refresh (one rate-limit point for the whole repo),
  run alongside the existing one so refreshing is no slower.
- **PR Stack — GitHub labels on the card, if you want them.** Turn on **Settings
  → PR Stack → Show labels on cards** and each card shows up to two of its PR's
  labels, with a `+N` count when there are more; expand the card to see them
  all. It is off by default, because labels only help in a repo that uses them
  sparingly and would bury the chips that matter in one that labels everything.
  Labels are drawn in the same neutral grey as other informational chips, never
  in GitHub's label colours, and they drop off when you zoom out past 70%.
- **PR Stack — a `blocked` chip when a branch rule refuses the merge.** When
  GitHub reports a PR as blocked by branch protection even though nobody asked
  for changes — an approved PR that still lacks a required check, say — the
  status chip now reads `blocked` instead of `approved`. It stays out of the way
  where something else already explains the block: a draft keeps its `draft`
  badge, a PR still waiting on a required review keeps `review`, and a PR whose
  checks are still running keeps its usual chip instead of flashing `blocked` on
  every CI run — the `running` chip already says what it is waiting on. The expanded
  card also gains a `merge` row that names the block, and that says so when a
  check that is not required is failing.
- **Dehydrate: reclaim a worktree's dependency space without touching its
  work.** On one real repo, `vendor/` and `node_modules/` were 93% of the disk
  its worktrees used — and almost none of it was reachable, because every other
  Cleanup action needs a merged, clean worktree. Dehydrate removes a worktree's
  installed dependencies and keeps everything else: the checkout, the branch,
  every uncommitted edit and untracked file. It works on **blocked** rows and on
  detached-HEAD worktrees too. A folder is removed only if the repo's
  `WORKTREE.md` lists it as ephemeral (by default `node_modules`, `vendor`,
  `.venv`, `venv`), git ignores it, git tracks no file inside it, and no session
  is running in the worktree — a project that commits `vendor/` keeps it, and
  the confirm dialog says why. Folders are deleted outright, not trashed
  (trashing would free nothing), and the dialog says that too. **Rehydrate**
  re-runs the manifest's `setup`; if the install rewrites a tracked file such as
  a lockfile, the row names it. A worktree whose manifest has no `setup` can
  still be dehydrated, but Cleanup tells you before and after that it cannot
  bring the folders back. Each repo group offers **Dehydrate N idle** for
  worktrees untouched for a week or more.
- **`ephemeral:` in `WORKTREE.md`** lists the directories Cleanup may dehydrate.
  Build outputs (`dist`, `target`, `.next`, …) are deliberately not in the
  default — `setup` installs, it does not build — so a project opts them in.

### Fixed

- **Spoken notifications no longer read branch slugs and session ids letter by
  letter.** A card worktree's directory name (`card-BUG-117-kokoro-synthesis-…`)
  used to be read aloud dash by dash, and a session with no summary yet had its
  raw UUID spelled out one character at a time. Both `{folder}` and `{session}`
  are now normalized into speakable words before the spoken phrase is built: a
  slug becomes plain words, a path is trimmed to its last segment, and a bare
  UUID, `synthetic-<uuid>` id, or git SHA is dropped entirely rather than
  spoken — the sentence degrades gracefully to the parts that still make sense.
  The toast/OS notification text is unchanged; only what gets spoken changed.
- **PR Stack — "not behind" and "never checked" no longer look the same.** The
  `N behind` chip was counted by the local git checkout only, so a PR whose
  branch had never been fetched on this machine showed no chip at all — exactly
  like a PR that was up to date. The chip now also listens to GitHub, which
  knows whether a PR is behind without anything being fetched: such a PR shows a
  plain `behind` chip, and `5 behind` when the branch is also local. The
  expanded card always has a `vs base` row, which now says one of
  `5 behind its base`, `behind its base, per GitHub`, `up to date locally` or
  `could not measure locally`. The local count is kept, not replaced: GitHub only reports
  "behind" on branches whose rules require them to be up to date, which a PR
  stacked on another PR never has. The count is also taken against the branch
  the PR really merges into: a PR into `develop` or a `release/*` branch used to
  be counted against the default branch, so it could read up to date while far
  behind its real base.
- **Cleanup now recognizes squash merges.** `git merge-base --is-ancestor`, the
  only git-side "is this branch in main?" check Cleanup had, is false by
  construction on a repo that squash-merges: on one real repo it was true for 2
  of 141 branches. That left the GitHub CLI as the sole compensation, so an
  absent, unauthenticated, rate-limited or non-GitHub `gh` left Cleanup with no
  containment evidence at all and every merged worktree stuck at **insufficient
  signal**. Cleanup now also compares a branch's net diff against the default
  branch by patch id, which recognizes the squash commit that collapsed it — 19
  branches on that same repo. The probe is read-only (it writes no git objects,
  so an hourly background scan never mutates a repo), only positive evidence
  counts (no match is never read as "not merged"), and an empty diff is never
  mistaken for containment. A branch it cannot prove now says **containment not
  proven** instead of leaving the row blank.
- **Sweeping a squash-merged branch no longer fails at the delete step.** A
  squash-merged branch is exactly the case `git branch -d` refuses as "not fully
  merged", and which merge signals may force past that refusal is now derived
  from the signal list itself rather than restated in the sweep — the mismatch
  that broke this once before cannot silently recur.
- **A PR found through a shared upstream no longer merges the wrong branch.**
  Branch off an already-pushed branch and never re-push, and two local branches
  track one upstream. Cleanup can now follow that upstream to find a PR, but only
  credits it to a branch whose tip is actually the PR's head, or whose content is
  provably in the default branch — otherwise the sibling would inherit a merge
  verdict while carrying commits nobody has merged. That guard covers the
  closed-PR path as well as the merged one: a branch that was never pushed has no
  remote head to have been _deleted_, so "the remote went away after the PR
  closed" is not evidence of a cleanup for the sibling of a shared upstream.
- **The worktree status probe no longer drops an untracked file that follows an
  unstaged rename.** An unstaged rename (the new path staged with intent-to-add,
  its old path not yet staged) was read from only one of the two status columns,
  so its leftover source path could be misread as its own record and swallow the
  file after it. Cleanup's sweep confirm dialog could therefore list fewer
  untracked files than the worktree actually held.
- **A shared-upstream PR no longer shows as this branch's own on the Cleanup
  timeline.** The guard above kept such a PR out of the verdict, but the row's
  timeline still read it bare: the sibling of a merged branch showed "PR #59",
  Review, CI and Merged as solid green checkpoints, telling you a PR merged that
  has nothing to do with the branch. Those checkpoints now render hollow, the
  PR step reads **PR · upstream**, and hovering any of them says the fact comes
  from a shared upstream, not the branch's own PR. The **In main** step no longer
  turns red "not merged" on the strength of that PR either — it reads
  **containment not proven**, exactly as it would with no PR at all. Nothing
  about which rows are safe to sweep changes, and a PR found by the branch's own
  name looks exactly as before.

### Changed

- **Cleanup rows say why they are blocked.** The padlock that hid a row's
  blockers in a tooltip is gone; a reason line under the verdict now reads
  "uncommitted changes" (plus "+1 more" when there are others), and an
  insufficient-signal row names what went unanswered instead of staying blank.
  Every row button now has a proper accessible name.
- **Every folder row shows its size**, not just harvestable ones, measured with
  a cache and a larger time budget so a cold scan no longer blanks the figure.
- **PR Stack — `ready to merge` no longer counts PRs with auto-merge armed.**
  The number in the canvas header is a to-do count, and a PR that merges itself
  is not something you have to do. So for the same set of PRs it can now read
  lower than before — `0 ready to merge` while a card still says **merge next**
  means that PR is armed and will land on its own.
- A branch whose PR was closed without merging now reads **abandoned — PR closed
  unmerged** on its blocker chip, which describes the branch rather than sounding
  like Cleanup is withholding permission.

- **Cleanup stopped reading a truncated PR list as "there never was a PR".**
  Cleanup asked GitHub for the 100 most recent pull requests and treated
  anything missing from that answer as proof no PR ever existed — so on a repo
  with 169 PRs, a worktree whose PR merged long ago showed every PR checkpoint
  as "not applicable" and never became harvestable. On one real repo the window
  covered 11 of 143 local branches. Cleanup now asks for the full list, and when
  the list still comes back capped it says so instead of guessing: branches it
  has no answer for read **unknown**, with "PR list was capped" as the reason,
  and Cleanup looks each one up individually — a few per scan, remembering both
  the PRs it finds and the branches that genuinely have none, so the same
  fruitless lookups are not repeated on every background scan.
- **Cleanup no longer treats an untracked file as uncommitted work.** A merged
  worktree whose tracked files were pristine still rendered `blocked` with
  "uncommitted changes" — and could not be swept — because a single untracked
  file (a stray note, a build artifact git was never asked to track) made
  `git status --porcelain` non-empty. Only tracked modifications turn the
  **Local clean** checkpoint red now. Untracked paths are still reported: the
  checkpoint's tooltip counts them, and the sweep confirm names every one of
  them, grouped by worktree and never truncated, before anything is deleted.
  They are preserved to the sweep's `wip` archive ref along with the branch tip,
  so nothing that lived in no commit is lost — except paths matched by
  `.gitignore`, which are deliberately never archived.
- **Removing a worktree by hand is unchanged.** The **Remove worktree** dialog
  still refuses on any uncommitted change, untracked files included — Cleanup's
  split probe is a second, separate probe rather than a loosening of that gate.

## 2026-09-09

### Added

- **Option+click a file path in a session to open it in Browse files.** Hold
  Option and any path in the transcript that exists in the project lights up;
  clicking it opens the Browse files pane, expands the folders down to it,
  highlights the row, and opens the file in a viewer. Folders are revealed and
  expanded. Paths outside the project or ignored by `.gitignore` aren't
  clickable, because the file tree can't show them either.
- **A session can now fix a Scheduler worker it already made, or remove one.**
  `create_worker` was write-once for agents — the only way to correct a typo or
  a wrong prompt was to hand the operator a corrected string and ask them to
  retype it into the Scheduler UI. Two new verbs close that gap:
  `update_worker` edits any subset of an existing worker's fields and runs
  freely unless the edit itself raises the risk (flipping to `act`, or
  touching either prompt — the worker's instructions or its system prompt —
  always a confirm, since the verb can't see the worker's current mode to tell
  a safe prompt edit from a risky one);
  `delete_worker` removes a worker and its run history for good and always
  confirms, the same as deleting a roadmap card. `create_worker` also now
  accepts `timeoutSeconds` at mint time, for a tick whose own command chain
  needs longer than the 5-minute default.

### Changed

- **A worker a session creates now starts at the same `Silent` notify setting as one
  you create by hand.** The agent verbs that mint Scheduler workers and the per-worker
  "Notify me" control were built in parallel, so this is the first release where they
  meet: a worker created by a session inherits the same default as the New worker
  button, and a session can't quietly sign you up for a notification on every tick.
  Turning it up is still yours to do, in the Scheduler. The agent docs also now
  describe listing existing workers, not just creating them.

### Fixed

- **Two agent verbs your sessions were told did not exist.** The paragraph Capy
  prepends to every session's system prompt lists the verbs a session can call,
  and `draw_canvas` (draw a diagram on a canvas) and `speak` (say one line out
  loud) had been left out of it — even though the same document explains both in
  full further down. A session that read the list and stopped there concluded the
  verb was unavailable, and at least one told its operator exactly that. Both are
  listed now, and a test asserts the list can never fall behind the verbs again.

- **A session can no longer wipe out your Scheduler workers by creating one too
  early.** The verb that mints a worker for a session wrote the whole
  `schedulers.json` file from an in-memory list, and that list was empty until the
  app had finished reading the file at boot. Nothing in the code said the boot order
  was load-bearing, so a worker created in that window would have replaced every
  worker you own with just the new one — no error, nothing to restore from. The
  store now knows the difference between "not read yet" and "you have no workers",
  and refuses to write in the first case with a plain error instead of overwriting.
  A fresh install with zero workers still creates its first one, and deleting a
  worker still works. The boot order itself is now pinned by a test.
- **Scheduler: one header, not two.** The Scheduler takeover shipped before the
  shared takeover chrome existed and was the one view never migrated onto it, so
  it drew its own 40px header underneath the shared one — two titles, two close
  buttons, stacked. Its icon, the `{n} workers · {m} running` counter and the
  **New worker** button now render in the shared header like every other
  takeover, and the view keeps only what sits below it. Its root is also sized
  as the flex child it actually is (`flex-1`, not `h-full`) — a tidy-up rather
  than a visible fix: nothing was overflowing, but the old declaration asked for
  a whole pane's height from one header lower down and was waiting to.
- **Scheduler: one bar at the bottom of the window, not two.** The Scheduler's
  own "Checks every 30s…" line carried the status footer's exact treatment —
  same background, same top border, same type size — and sat flush on it, so the
  two read as a single doubled bar. It is now a plain caption on the view's own
  background; the status footer keeps the only real boundary down there.

- **Scheduler: a run's result reads like the report it is.** A worker's result is
  whatever the model wrote, and for a real triage worker that is a document —
  headings, bold, a wide table. Both places that showed it got it wrong, in
  opposite ways: the **Last result** card collapsed every line break into one
  run-on paragraph, and the expanded run row kept the line breaks but printed
  `##`, `**` and table pipes on screen. Both now render through the same markdown
  view the memory pane and roadmap cards already use, so the two agree — and the
  block is height-bounded and scrolls, on both axes, so a long report no longer
  pushes the rest of the Runs tab off screen and a wide table scrolls inside the
  block instead of stretching the panel. A result that is a stack trace or a JSON
  blob keeps its line breaks; a run that produced nothing still says so in words
  instead of showing a bare dash. Bullet lists in a result get their bullets back,
  and a wide table keeps its columns readable instead of breaking its own headers
  mid-word.
- **Markdown lists have their bullets and numbers back, everywhere.** Every
  surface that renders markdown — project memory pages, roadmap card bodies,
  review notes, lessons, folder previews, the Markdown viewer and a scheduler
  run's result — shared one set of prose styles that never restored the list
  markers the CSS reset strips. A `- item` showed up as an unlabelled indented
  line, which is less legible than the raw dash it replaced, and lists are the
  most common structure in all of those. Markers are back, and each nesting level
  gets a different one so a nested list no longer reads as one flat list.
- **A wide markdown table scrolls on its own, without dragging the text around
  it.** Scrolling right to read the last column of a wide table used to scroll the
  whole block, so the paragraphs above and below the table slid out of view and
  the reader lost the sentence that said what the table was. Each table now
  scrolls inside its own box, keeps its columns at their real width instead of
  compressing until it breaks its own header words mid-word, and the prose around
  it stays put.
- **Two blocks showing the same document no longer collide.** Rendering the same
  markdown twice on one page — a card body beside a memory page, a scheduler
  result shown in a card and in a row disclosure — gave both copies the same
  heading identifiers. Invalid HTML, and anything reading the page as a whole
  (including a screen reader's heading list) could only ever find the first copy.
  Repeated headings within a document are now numbered, and each block's headings
  are its own. In-document `#anchor` links are unaffected.
- **Folder View: the main checkout's view no longer collapses on a big repo.** On a repo with
  102 worktrees and 128 cards, the fan-out table and the rail's card list had no height of
  their own — they simply ran until they ran out of rows, and everything under them (the rail,
  the activity chart, the Sessions block) ended up several screens down. The only scroll in the
  view was the page's own, so you paid for the length of the longest list with the visibility
  of every block below it. **Worktrees in flight** now caps its body and scrolls inside itself,
  with the column header staying put while the rows move under it; the rail's **Roadmap** and
  **Worktrees** lists cap the same way. A repo with four worktrees still draws a four-row table
  at its natural height — the cap is a ceiling, not a frame, and a list that fits shows no
  scrollbar at all.
- **Folder View: `Activity · 14d` moved to the top of the rail.** It is a 44px chart with two
  labels — the most glanceable thing in the view — and it was rendering underneath both long
  text lists, which on a big repo meant scrolling past some 230 rows to reach it. It now sits
  directly under "Where we left off", above the roadmap and worktree lists.
- **Folder View: clicking a row in the fan-out no longer navigates away.** It used to switch the
  whole view to that worktree, with no way back to the row you were reading — in a 102-row table
  that is one click from losing your place. A row now **expands in place**: a detail row opens
  underneath it — scrolled into view, since the table is now a capped window — showing
  what the collapsed row had to truncate — the full branch name, the card's
  full title, ahead/behind spelled out, the pull request's own title, and the worktree's absolute
  path. One row is open at a time, and it stays open while Capy's git and PR reads land underneath
  it. Switching to that worktree is still one click, but now it is the **Open this worktree**
  button that does it, not the act of reading the row.

## 2026-09-08

### Added

- **Scheduler: click a run to read it.** Every run's full result, the reason it ended, and
  anything it was refused have always been stored — 200 runs deep, per worker — but only the
  newest one was ever on screen. The other 199 were on disk with no way to reach them, which
  made the Runs table a scoreboard you could not ask a question of: the 3am tick cost four
  times the others and there was no way to see what it did. Any row in the table now opens in
  place, under itself, showing that run's own result, its terminal reason and its own denial
  chips. One row at a time, inside the Runs column — no dialog over the takeover. A run that
  produced no text — one you stopped by hand, say — opens to a plain "This run produced no
  result" instead of a blank panel. A tick that was skipped, because its own previous tick was
  still going or because both concurrency slots were taken, never becomes a row at all: nothing
  ran, so nothing is recorded, and the worker simply comes due again on the next check.
- **Scheduler: a per-worker "Notify me" setting, with three states.** `Silent` (the default),
  `On failure`, and `Every run`. `Silent` is not "no notifications" — a worker that disables
  itself after three failures, or because its folder disappeared, still tells you, in every
  state; what the setting controls is what happens per tick. `On failure` adds every individual
  failed tick (`error`, `timeout`); stopping a run by hand is an operator action, not a failure,
  and never fires. `Every run` adds the completed ones too — worth remembering that a 5-minute
  worker on that setting is 288 notifications a day. Existing workers, and every worker created
  from now on, start at `Silent`, so nothing about what you hear today changes. The reasoning
  is in the hint under the control: a worker's own prompt can already call Capy's notify tool,
  and it is the only thing that knows whether _this_ run found something worth interrupting you
  for — leave the scheduler `Silent` and you won't hear the same finding twice.
- **An agent can arm its own orchestrator drift-brake, live, without a human clicking "Promote to orchestrator."**
  Promoting a session to Orchestrator is two separable things: a doc injected into the system prompt at spawn, and a
  guard hook that blocks `Edit`/`Write`/`NotebookEdit` for that session until disarmed. Only the second half can be
  flipped mid-session, and until now it had no verb behind it, so a session told to orchestrate mid-conversation
  (the orchestration skill's own trigger) had no way to arm its own brake. `orchestrator_arm`/`orchestrator_disarm`
  fill that gap: a session names a target session id (its own, or one it dispatched) and the guard is armed or
  disarmed for it live, the next matching tool call onward. The target is scoped exactly like `message_session`'s
  recipient — only a session Capy itself spawned for an agent, in a folder that isn't blocked — so the verb can never
  reach into a session the operator opened by hand. See `docs/adr/0013-orchestrator-arm-addressing.md` for the
  addressing decision.
- **Scheduler: type `/` in a worker's prompt to name a skill, and the tick actually gets it.**
  A tick runs with the user and project setting sources switched off — that is what keeps your
  hooks from firing unattended at 3am — but it is also where Claude Code finds the skills in
  `~/.claude/skills/` and in a repo's own `.claude/skills/`. Measured on 2026-09-08, a tick
  could see 13 skills where a session saw 88, and a prompt naming one of the other 75 quietly
  did nothing. Typing `/` in the Prompt field now opens a list of everything that folder could
  stage — Capy's bundled skills, your personal ones, and the repo's own — each row tagged with
  where it comes from, and picking one drops its plain name into the prompt. Capy reads the
  names back out of the prompt text itself, in the form and again when the tick fires, so
  deleting a name unstages the skill and typing one by hand stages it. Under the field, one
  chip per name: `land-prs · personal` when it resolves, an amber **not found** when nothing on
  this machine answers to it. Ticks still run with the setting sources off — only the skills you
  name come along. Two lines of copy that were true before and are not any more went with it: the
  hint under the Prompt field no longer claims a tick "resolves a skill like any session", and the
  folder warning no longer says a prompt naming a skill "will fail silently" — it now says what
  actually happens, which is that only the skills you name are staged.
- **A watchdog that finds delivery work which finished and then sat there.** The new
  bundled skill `delivery-watchdog` runs as a Scheduler worker in `observe` mode and
  sweeps a repo's missions for units that are parked rather than progressing — commits
  pushed with no PR and no live session, a board card whose column disagrees with its
  worktree, an executor that vanished, a heartbeat that lapsed. It writes the finding
  onto the card and sends one notification naming the exact next action. Read-only by
  allowlist: it reports a stall, it cannot resolve one. Turn it on in Settings → Skills.

### Changed

- **The two cross-session channels are now told apart in the self-awareness doc.**
  `docs/capy-features.md` described `message_session`'s limits without mentioning
  that Claude Code ships its own native `SendMessage`, which reads as "a dispatched
  session cannot reach you at all" — false, and it cost a real delivery about 15
  hours. The doc now carries a comparison table and the short rule: a live peer goes
  over native `SendMessage`, a parked peer or an auditable flow goes over
  `message_session`, which is the only one of the two that can wake a hibernated
  session.
- **Dispatched work now reports home over Claude Code's own cross-session channel.**
  A session Capy dispatches holds none of Capy's MCP verbs, but `SendMessage` is
  native and unaffected — so the delegation packet now carries a real return address
  (read from `ListAgents`, which states the session's own name; a session id is not
  an address and never resolves) plus a `.capy/REPORT.md` fallback. The orchestrator
  also subscribes to each executor with `notify_when_idle` at dispatch, so a unit
  that finishes wakes it immediately instead of waiting for the next timed tick.
- **`orchestrate-delivery` no longer assumes its own loop survives.** The heartbeat is
  now explicitly two layers — the in-session loop that does the work, plus a
  `delivery-watchdog` worker that outlives the session and can at least make a stall
  loud — and the skill records the arrangement in the mission file so a lapse is
  visible. A new "Resume" step makes every turn in an orchestrating session re-derive
  state from git and the board, do the work the missed ticks would have done, and
  re-arm the loop before answering: previously, answering an operator's question
  mid-delivery could leave the heartbeat dead.
- **Acceptance criteria the orchestrator wrote itself are now marked `provisional`.**
  When an objective arrives without acceptance criteria, the orchestrator still writes
  them and still dispatches immediately, but it tags them, notifies once with the list,
  and carries the tag into the delivery report — so a criterion that was met reads as
  "met the bar we proposed" rather than "met the spec".
- **Delegation packets now carry the repo's delivery method as steps.** A packet states
  what TDD or spec-first actually requires of the executor (the failing test as the
  first commit, the red→green transition reported as evidence) instead of naming the
  method and hoping.
- **A delivery now ends with a short retro on the pipeline itself** — where a unit
  waited on nothing, what a packet instructed that could not be done — written to
  project memory so the next orchestration in that repo starts knowing it.

### Removed

- **Scheduler: the Provider picker is gone (BUG-114).** It was drawn, it was saved with the
  worker, and nothing on the way to spawning a tick ever read it — every tick ran against the
  Anthropic default regardless of what was selected, while the hint under the control promised
  "a local endpoint keeps ticks off the Anthropic bill". A control that cannot change the
  outcome is worse than a missing one. Removed rather than left inert; an existing worker that
  had one saved loses the dead field the next time Capy reads its definitions, and nothing
  about how it runs changes, because the setting never changed it.
- **Scheduler: the transcript option is gone (BUG-115).** `keepTranscript` was documented as
  "capture the turn-by-turn stream to Capy's own userData". Nothing wrote a transcript
  anywhere. All it actually did was switch the tick to a streaming output format, which the
  code that reads a finished tick then parsed as if it were a single document — a path with no
  test coverage that could only ever make the reader wrong. Every tick now asks for one JSON
  document, always.

- **A session can create a Scheduler worker on its own.** Two new agent verbs,
  `create_worker` and `list_workers`, let a session mint and enumerate the one
  heartbeat that outlives it — the backstop an orchestrating session needs to set
  up so its own coordination survives past when it ends. An `observe` worker (the
  default) is created directly, no confirmation, the same class as a session
  starting another session; an `act` worker runs with permissions bypassed and
  never stops at the Approval Inbox, so minting one always faces you as a
  confirmation naming the folder, cadence, and prompt before it's created — the
  same standing as a mission grant. Either verb is off-limits to an `observe`
  worker's own tick, so a read-only heartbeat can never mint or enumerate other
  heartbeats. A worker made this way arrives already switched on, unlike the
  Scheduler UI's create-then-arm form.

### Fixed

- **The `create_worker` warning now describes what actually triggers it.** The ACK
  string, the tool description and the docs said the warning fired when a prompt
  named a skill "not enabled for that folder." It never did: naming a bundled
  skill that's merely switched off stages it anyway — that's deliberate, the same
  behavior a Scheduler tick already honors. The warning only ever fires when a
  mention resolves to nothing on this machine at all (a typo, an unknown name, a
  plugin skill a tick can't load). Wording only; the worker was always created
  either way.

- **Jumping to a folder from the sidebar search now opens it.** Picking a folder in the
  jump palette — from Folders, from "Unhide & go" or from Recently visited — only
  highlighted its row in the tree; the main pane kept showing whatever was there before.
  It now opens the folder's Folder View, exactly like clicking the folder row, and closes
  any takeover (Roadmap board, PR Stack, Usage dashboard…) that would otherwise hide it.

- **The Scheduler's "extra read commands" field now checks the command, not just its shape.**
  In `observe` mode this field let you widen a worker's read-only allowlist, but it only
  verified that what you typed _looked_ like `Bash(something)` — never what was inside. A
  rule like `Bash(rm -rf /)` or `Bash(git push --force)` was accepted exactly like
  `Bash(git status)`, which handed write access to the one mode whose entire promise is
  that it cannot write. Capy now validates the invoked verb against an explicit read-only
  list, and refuses anything chained (`&&`, `;`, `|`), substituted (`$(…)`, backticks),
  redirecting (`>`, `>>`), prefixed by `env`/`sudo`, or carrying a writing flag in any of
  the forms a shell accepts it — `-o file`, `-ofile` and `-lo` are all caught. Verbs whose
  subcommands are not all read-only — `git`, `gh`, `jj` — are only accepted together with a
  subcommand, so `Bash(git status)` passes and `Bash(git push)` does not, and a `:*` wildcard
  is refused for a verb an argument could make write (`Bash(git diff:*)`), since the wildcard
  authorizes arguments the check never sees. `sort`, `uniq` and `tree` are not accepted at
  all: each writes with an ordinary argument (`uniq IN OUT` writes its second positional), so
  no flag check makes them read-only. A refused rule now appears in that worker's **Runs**
  tab as `rejected rule: …` instead of being dropped in silence. One rule that used to work
  no longer does: `Bash(npm run lint:*)` runs whatever your `package.json` says, so it is
  refused along with `node` and `xargs`.
- **The `act` mode warning no longer promises a protection Capy does not provide.** It said
  "Capy still blocks catastrophic shell commands", and that was false: a Scheduler tick
  launches with your settings dropped, so the hook that carries that guard was never loaded
  for either mode. Capy now does inject its own hooks into every tick, so a tick's progress
  is visible to the app in both modes — but those hooks observe state, they do not inspect
  the commands the tick runs. The warning now says that plainly, and the Scheduler docs and
  spec were corrected to match.

- **Scheduler: a screen reader now hears a run row as a row.** Each row in the Runs table was
  itself the disclosure control — it carried `role="button"`, which replaces a row's semantics
  outright: assistive tech announced a button instead of "row 3 of 12", and the cells lost the
  row ancestor that makes the Time/Status/Turns/Cost/Duration headers mean anything. The row is
  a row again, and the control is a real button on the timestamp inside it, announcing whether
  it is expanded and naming the panel it opens. Clicking anywhere on the row still opens it, as
  before.

- **Scheduler: a chatty worker can no longer grow its history without limit.** A failed tick
  always capped what it stored at 4000 characters; a successful one did not, and the result
  comes straight off the model. Both paths now use the same cap.

- **A new Scheduler worker no longer starts running before you have finished creating it.**
  Workers were created already switched on, and a worker that has never run is due on the
  very next beat — so within thirty seconds Capy fired a tick against the empty prompt the
  form opens with, that tick failed, and three failures switched the worker off again. You
  could watch a worker you were still naming go from new to `failed · 1 in a row` to
  disabled without ever having told it what to do. Two things changed: **a new worker is
  now created switched off**, so filling in the form and arming it are separate acts; and
  **a worker with an empty prompt is never due**, even if it is switched on. A worker you
  arm still runs on the next beat rather than waiting out a full cadence — that part was
  deliberate and is unchanged. (The user guide already promised "nothing fires until you
  save a folder and a prompt"; the code now keeps that promise.)

- **The Scheduler's detail pane no longer shows a stray platform scrollbar.** The Runs and
  Settings columns scrolled with the operating system's own scrollbar — wider, opaque, with
  stepper arrows — instead of the thin hover-revealed one every other scrolling surface in
  Capy uses, so it read as a bar sitting outside the panel.

- **A dispatched agent's session no longer silently stalls when a takeover is open with
  nothing selected (BUG-103).** The main-pane terminal only drained its background boot
  queue while it was actually mounted, and every takeover (Roadmap board, PR Stack, Usage
  Dashboard, System Monitor, Cleanup, Review, Scheduler) outranked it — so an MCP
  `create_session` landing while the operator had a takeover open and no session selected
  queued its boot and then never ran it, eventually failing itself as `boot timeout`. The
  terminal now renders continuously behind whichever view is on screen instead of being
  unmounted by it, so a queued boot always drains. The terminal a takeover now covers is
  also excluded from Tab/keyboard focus and the accessibility tree (`inert`), matching what
  unmounting used to guarantee for free.

- **The Roadmap filter bar's Group control no longer explodes into three stacked rows.**
  The `epic` / `kind` / `none` buttons rendered one per line instead of side by side —
  `epic` bled up over the board header's card count, `none` bled below the filter bar. The
  control's wrapping `<div>` is itself a `flex-wrap` container, and a `flex-wrap` container's
  automatic minimum width is only its single widest child, not the sum of all of them — so
  once the filter bar ran short on room, that wrapper shrank down to one button's width and
  every button wrapped onto its own line. The Group label and control now sit in their own
  `shrink-0` group so they always get their full one-row width; the filter bar itself scrolls
  horizontally instead when the window is too narrow to fit everything.

### Fixed

- **Kokoro voice synthesis no longer freezes the whole app on every utterance (BUG-117).**
  Every spoken line ran `kokoro-js`'s ONNX inference synchronously on the renderer's own UI
  thread — the single thread that draws every session's terminal, not just the one
  speaking — so the whole window locked up for the duration of each utterance, reported by
  the operator as "any session freezes, not just the one talking." Synthesis now runs
  inside a dedicated Web Worker instead: the renderer hands it text and gets back an audio
  buffer, and model loading plus `generate()` never touch the UI thread again. (An
  onnxruntime-web `proxy: true` flag looked like a one-line fix and was tried first, but
  measured broken against a real install: its own internal proxy worker reloads a different
  file than the one this install actually downloads, failing outright for every voice
  already on an operator's disk — see the `applyKokoroEnv` doc comment in
  `speech-kokoro-env.ts` for the measured failure.)

## 2026-09-07

### Added

- **The sidebar's search button now takes you somewhere instead of hiding half your
  tree.** Clicking it opens a jump palette under the header: type, and you get a list of
  targets grouped as Folders, Hidden and Sessions — press ↵ and Capy expands whatever the
  target lives behind, scrolls to it, selects it if it is a session, and flashes the row
  so you can see where you landed. The tree itself is never filtered, so closing the
  palette leaves you exactly where you were. It searches more than the old filter did: a
  folder's name, its git branch **and its path**, plus a session's summary and its first
  prompt — so pasting a PR number or a ticket key finds the session that worked on it.
  **Folders you have hidden are searchable here too**, with an "Unhide & go" chip that
  unhides and jumps in one keystroke, instead of opening the Hidden list and scanning it.
  Open it with nothing typed and you get your history: your last 8 searches (with how
  many hits each found) and the last 5 folders you visited. `↑↓` moves, `↵` jumps, `⇥`
  falls back to the old behaviour and filters the tree with what you typed, `Esc` closes.
  `⌘K` is unchanged — it still opens the command palette.

- **Drill-in rows are no longer dead ends.** At drill depth 1–2 the header row and the
  chooser rows below it were plain buttons: right-clicking did nothing, and renaming,
  hiding, or cutting a worktree meant leaving drill-in first. Every row now carries the
  same menu its twin in the classic tree has — right-click anywhere on it, or use the new
  trailing **⋯**. A folder row (and the folder screen's header) opens the usual folder
  menu; a repo/group row opens Rename group / Reset name / Cleanup. On the header the ⋯
  sits after the **+** and stays visible; on the chooser rows it appears on hover, like
  every other stat on a sidebar row.

- **The Hidden-folders popover is searchable, grouped, and can restore a whole batch.**
  Hiding folders you are not working on is cheap, so the list grows — 43 of them in one
  install — and finding one again meant scrolling a flat column of names. The popover now
  opens on a search box, already focused, that filters by folder name, branch and path
  (whichever you happen to remember), with an "N of M" counter next to it. What is left is
  grouped under its repo, using the same label the sidebar's repo header shows, and every
  row says how many sessions live in that folder. `↑`/`↓` move through the results and `↵`
  restores the selected one; the popover stays open, so bringing several back is one visit,
  not several. And when a search narrows things to two or more folders, the footer offers
  "Unhide all N" to restore exactly that filtered set.

- **Design tokens: the green/red/warning "line" and "soft" grammar is complete.**
  `--color-green-line`, `--color-red-line`, `--color-warning-soft`, and
  `--color-warning-line` now exist across every theme, each derived from that
  theme's own hue — the badge-token contract already used by `--accent` is now
  symmetric across green/red/warning too. An extension theme that predates
  these four tokens keeps working: Capy alpha-blends them from the theme's
  declared base color instead of leaving a badge transparent.

- **Scheduler workers: persistence, the tick runner, and the IPC surface
  (groundwork — not yet reachable from the UI).** Worker definitions now
  survive a restart (`schedulers.json`) and every tick's outcome is kept as
  an append-only run history, capped at the newest 200 runs per worker. A
  single 30-second check spawns a due worker as a headless `claude -p`
  process in its own folder, kills it if it runs past its timeout, and
  disables it — with a notification naming the reason — after three
  failures in a row or if its folder has been deleted. Still invisible:
  the takeover that lets a person actually create a worker lands in a
  follow-up change.

- **FolderCombobox primitive (groundwork — not yet wired to any dialog).** A
  new searchable single-select over the folders Capy already knows, sibling
  to the existing branch picker: a trigger reading "alias · branch", a
  filterable dropdown that groups a repo's worktrees under one header, a
  synthetic label so a folder Capy has lost track of (a deleted worktree, a
  moved directory) never reads as "nothing selected", and a trailing "Choose
  another folder…" row. Built for the upcoming Scheduler worker form (T291),
  which is what will actually put it on screen.

- **Scheduler takeover: the Scheduler is now something you can actually open.**
  A new footer pill (quiet when nothing runs, a live green count when a tick
  is in flight) opens a full takeover: a worker list with its five states
  (waiting, running, failed, disabled, off), a detail pane with Runs (last
  result, run history, and what a worker got denied trying) and Settings
  (schedule, model/effort/provider, and the permission mode — `act` is the
  only place in the app where a selected control turns red instead of accent,
  because the selection itself is the warning). Creating, editing, running,
  stopping, and deleting a worker all work from here now — deleting always
  asks for confirmation first, whether from the worker list's hover icon or
  the Settings tab.

- **Scheduler: a user guide, and the two facts about it worth reading before
  you turn one on.** The new [Scheduler](docs/user/scheduler.md) page covers
  creating a worker and what each field does, but its real job is spelling
  out the sharp edges plainly: an `act` worker does not stop at the Approval
  Inbox — there's nobody there to click Allow or Deny — and a tight cadence
  is a real, recurring model-call cost, visible in a worker's own run
  history (a 5-minute worker fires 288 times a day). It also names the three
  honest limits (Capy has to be open, your own hooks don't run inside a
  tick, at most two workers run at once) and flags that the `observe`
  mode's extra-read-commands field currently checks a command's shape, not
  its safety (BUG-108) — so a command like `Bash(git push --force)` is
  accepted as readily as a real read-only one.

### Changed

- **The sidebar header and its toolbar merged into one row, giving the tree back ~34px.**
  Rescan, drill-in depth, collapse-all, the hidden-folder count and search now sit on a
  single 42px line, right-aligned with search last, and the folder tree starts directly
  underneath. Nothing moved out of reach — the same buttons do the same things, and the
  inline filter input is still there behind the palette's `⇥`.

- **Drill-in remembers where you were.** Reopening Capy used to drop you back at the root
  screen even if you had spent the session inside one worktree. The drill position is now
  saved and restored. If anything it pointed at is gone — the folder was removed, you hid
  it, the repo group no longer groups — it falls back to the root screen rather than
  stranding you on a screen with nothing in it, or reopening on a folder you dismissed.

- **The six main-pane takeovers (Roadmap board, PR Stack, Cleanup, Usage Dashboard,
  System Monitor, Review) now come from one internal registry instead of six
  hand-tracked flags.** No visible change — same dismissal behavior, same toggle
  buttons, same Esc handling — but a future seventh view can no longer be wired
  incompletely and silently reintroduce the bug where a fresh session stayed hidden
  behind an open takeover (BUG-102). Purely internal (`stores/ui.ts`, `App.vue`).
- **The six takeovers now share one header instead of six hand-rolled copies.**
  Nearly all pixel-identical to before, with two small, deliberate exceptions: the
  Review pane and PR Stack Canvas headers gain a hover tooltip on the close button
  (every other takeover already had one) and both now carry an accessible name on
  the takeover region (`aria-label`), which they were previously missing.

### Fixed

- The FIRST takeover a session opened after launch (whichever it was) could render
  its header with no icon: the icon and the shared header it teleports into mounted
  in the same render pass, so Vue sometimes resolved the Teleport target before that
  header existed. Every subsequent takeover you opened in the same session was
  unaffected. Fixed by deferring target resolution (`<Teleport defer>`) on all six
  views.

## 2026-09-07

### Fixed

- **A dispatched unit no longer parks silently between "pushed" and "PR open".**
  The `orchestrate-delivery` packet told the executor to hand its branch to a
  fresh shipper session by calling `create_session` — a verb that session does
  not have: Capy spawns agent-dispatched sessions `agentControlled`, withholding
  its `--mcp-config` so they hold no `mcp__capy__*` verbs at all (that is what
  stops a recursive conductor). The instruction could only fail, quietly: the
  executor pushed, found no verb, and stood down with no PR and no way to say
  so. The ship handoff is now the orchestrator's own step, stated as such in
  both `orchestrate-delivery` and the `mission` tick — commits on the branch, a
  clean tree and no PR means dispatch the shipper now — and the monitoring loop
  must stay armed until every unit reaches Review, because the operator noticing
  a stalled unit days later is the failure the loop exists to prevent.

## 2026-09-06

### Changed

- **"Browse files" now lands your cursor in the search field.** Opening the
  Explorer pane from the Topbar or the Folder View focuses (and selects) its
  file search, so you can type a filename straight away instead of clicking the
  field first. Clicking "Browse files" again with the pane already open
  re-focuses the search rather than doing nothing visible.

### Fixed

- Dispatching or generating from a long roadmap card no longer spawns a session
  with an empty composer and a "Prompt not delivered" badge. Two causes: the boot
  prompt's body cap and the reliable argv delivery limit were the same number, so
  any card whose body reached the cap overflowed by exactly its own framing and
  fell onto the older paste-after-boot path; and that path then gave up on the
  prompt after the first half-second lull in the boot banner. Long cards now
  deliver whole — including interview answers, which sit at the end of the card
  and used to be the first thing truncated — and the paste path waits a realistic
  cold-boot window for the composer, handing the prompt back for a retry instead
  of dropping it.

## 2026-09-04

### Fixed

- **Settings → Voice: the Test button now tells you what happened.** Pressing it used
  to change nothing on screen, which was the worst possible place for that — its entire
  output is audio, the one output you cannot see. A muted machine, a first Kokoro run
  loading the offline voice, an utterance Capy dropped on purpose and a backend that
  simply failed all looked identical: nothing. Now the click is acknowledged straight
  away, the wait is visible while it lasts, and the result is spelled out — spoken;
  nothing was spoken _because_ voice is off, or muted, or the phrase is empty; stopped;
  or a failure that names what failed (a command that is not on your PATH, a voice that
  was never downloaded). Only the line that says it _did_ speak mentions your volume,
  because that is the only case where your speakers are the remaining explanation.
  Pressing Test again while one is playing does nothing on purpose — the engine plays
  utterances one after another, so a second press would only buy you a second sentence.

### Changed

- **The voices list is a short scrolling list instead of a wall of 28 rows.** It used to
  push "What it says", "Sessions" and the disk row far below the fold, so the settings
  you actually change were the hardest to reach. The voice in use is now named just
  above the list and stays on screen wherever you have scrolled, and opening the tab
  scrolls straight to it. The "English only" note about Portuguese sits under the list,
  where it is still read.
- **Picking a voice now plays it.** The button always carried a play icon; it now
  actually speaks the phrase in the voice you picked, and reports the outcome the same
  way Test does. The voice already in use gets a Preview button so you can hear it again
  without changing anything.

- **`read-aloud` now speaks through Capy's own voice, not a shell command.** The skill
  shipped talking to a text-to-speech program on your `PATH`, because Capy had no way for
  a session to ask to be heard yet. It does now, so inside the app the skill uses it —
  which means reading something aloud obeys the switches in Settings → Voice like
  everything else, and still leaves nothing behind in your Activity history. Outside Capy
  — the same skill in a plain terminal, where there are no Capy verbs — it falls back to
  `CAPY_TTS_COMMAND` (or `speak-notify`) exactly as before, so it does not become an
  app-only feature. What it will not do is fall back to the shell after Capy _refused_:
  a refusal is your own switch answering, and a folder you muted on purpose stays muted
  rather than being talked around.

## 2026-09-03

### Added

- **Settings → Voice — the switch the whole thing was missing.** Voice existed but had
  nowhere to be turned on. Now there is a Voice tab: pick the engine (your own TTS command,
  or the built-in offline one), download the offline voice with an explicit button that
  shows progress and can be cancelled, choose which of the 28 voices speaks, and see what
  the download is costing you on disk with a Remove that reclaims it. There is also a
  **Voice** toggle in General → Notifications, right under **Sound**, because voice is a
  notification channel — it turns speech on and nothing else, and it never starts a
  download. See [Voice](docs/user/voice.md).
- **It names the session and what happened, not just "done".** The Voice tab carries a
  phrase template — `{folder}`, `{session}`, `{event}` — with a live preview and a Test
  button, so a spoken notification says "capy — feat t216 is waiting for you" rather than
  a word that tells you less than the chime already did. It rides the same three
  notification events (Needs input / Completed / Failed) rather than adding a second set
  to keep in sync, and if speech fails it quietly falls back to the chime while the
  **reason** stays readable in the pane — never mute with no explanation. And because
  voice rides the same decision the notifications make, the pane says so plainly when
  the OS-notifications master switch is off, instead of leaving you to work it out from
  the silence.
- **Which sessions may speak, made auditable.** The Voice tab shows the `speak` gate as it
  actually resolves: a global switch, plus a list of only the folders that carry a
  deliberate exception. A folder that inherits is labelled and styled differently from one
  that was explicitly set, so a mute you made weeks ago is findable; "Clear exceptions"
  returns every folder to inheritance without touching the global; and a folder you have
  blocked for agents shows as silent-and-locked whatever the global says. Flipping the
  global still writes nothing into any folder.

- **A good offline voice, if you want it — downloaded, never bundled.** Capy can now
  speak with Kokoro, a neural text-to-speech model that runs locally and works with the
  network off. It is not in the installer: you opt in once, Capy fetches ~119 MB into its
  own data directory, and from then on it speaks without touching the network. Nothing
  downloads behind your back — turning voice on doesn't start a fetch, and selecting the
  offline engine doesn't either; only pressing the button does, after a screen stating the
  size, the contents, the destination and the licence terms. A cancel leaves nothing
  behind; a crash mid-download resumes instead of re-fetching 92 MB of weights; removing
  it reclaims the disk and returns Capy to where it was. It speaks **English only** — 28
  American and British voices — and Portuguese is shown as unavailable with the reason,
  because the library hardcodes every voice to `en-us`/`en-gb`. See
  [Voice](docs/user/voice.md).
- **The download includes the engine code, not just the model — on purpose.** `kokoro-js`
  and the weights are Apache-2.0, but its `phonemizer` dependency ships a compiled
  espeak-ng, which is GPLv3. Bundling the library and downloading only the model would
  look tidier and would quietly relicense every Capy release as GPLv3. So Capy ships none
  of it, and a CI gate fails the build if `kokoro-js` or `phonemizer` ever appears in the
  packaged artifact.
- **A session can say something out loud.** With voice turned on, a session can
  speak one short line through your speakers — "the migration finished, zero
  conflicts" — for when you're away from the screen. It's heard once and gone:
  no Activity row, no toast, nothing to come back to (a session that wants you
  to find the message later posts a "Session says" notice instead). Voice starts
  OFF; you turn it on in Settings → Voice, globally or for one folder. The global
  switch covers every folder you have and every worktree you'll ever make, and
  turning it on never writes anything into your folders — so a folder you muted
  on purpose stays muted. A folder you've blocked for agents is silent whatever
  the voice settings say. Speech is capped at a headline's length (longer text is
  trimmed, never refused), stays quiet for the session you're actually looking at,
  and is rate-limited per session so one looping agent can't hold the speakers.
  See [Agent control](docs/user/agent-control.md).
  The Settings → Voice panel that exposes the switches is the next piece of the
  voice work and isn't in the app yet — until it lands, every folder stays silent.
- **PR Stack — the card now says when a human asked for changes.** A PR whose
  review verdict is _changes requested_ used to render the same neutral grey
  `review` chip as a PR nobody had opened, which are the two most different
  states a PR can be in. It now gets its own red chip, ranked below `conflicts`
  and `retarget` and above `approved`.
- **PR Stack — drafts are marked on the card.** A `draft` badge sits on the
  identity row beside the PR number, so it stays visible when you zoom out past
  70% and the chip row is gone. GitHub already told us; the card just never drew
  it.

### Changed

- **The espeak-ng licence question is decided.**
  [`docs/adr/0012`](docs/adr/0012-espeak-ng-gpl-exposure-in-a-bundled-kokoro-backend.md)
  moves from Proposed to **Accepted — option C (runtime opt-in download)**, recording the
  reasoning: the default Linux TTS sounds bad enough that shipping it as the experience
  would make being read to seem useless for the wrong reason. If you want a good voice,
  you download it — and Capy's binary stays MIT.
- The bundled `status` skill now renders its glance card in the same visual
  system as the `report-back` final report: no emoji anywhere (the header dots,
  the stale-executor hourglass and the flag are gone), `▰`/`▱` progress bars
  instead of `█`/`░`, and the frozen narrow-glyph gutter (`✓` shipped, `!` needs
  attention, `✗` finished and failed, `-` not started, `⚑` something is owed,
  `?` open question) — every marker exactly one column wide on every font, so the
  label column never shifts and a card pasted into a file, commit message or PR
  body still lines up.
- The `status` card now states success explicitly instead of implying it. A front
  that is finished and proven ends its header with a `· all green` verdict — only
  when the bar is full, nothing is owed, and the evidence is named (merged PR,
  green checks, release tag); a front that stopped takes `· stopped at <what>`.
  The "nothing is owed" line is spelled out as `— nothing, you're clear` rather
  than a bare dash, so an empty ledger reads as "I checked, you are free" instead
  of "nobody looked".
- The `status` card gained a links block: after the last card, every PR, CI run,
  board card, task or generated report worth opening, written as
  `<why open it> → <url or path>`. Full URLs now live there and only there — a
  card body carries the bare `#224`.
- **PR Stack — the card's status is now one chip, not four competing ones.** The
  status slot is picked by a single precedence rule (conflicts → retarget →
  changes requested → approved → review) instead of a chain of overlapping
  conditions, so the card can gain new signals without the row growing
  unreadable. The expand chevron also stays put now: a long chip row is clipped
  from its trailing edge rather than pushing the chevron off the card.
- **The PR Stack canvas now reads every remaining signal GitHub already offers,
  in the same call it was already making.** `gh pr list` is asked for
  `mergeStateStatus`, `additions`, `deletions`, `changedFiles`, `reviewRequests`,
  `labels` and `autoMergeRequest` alongside the fields it already fetched — no
  extra round trip, no extra rate-limit cost. **Nothing on the canvas looks
  different yet**: this is groundwork so the card units that draw these signals
  can land without each one re-editing the query. Absent data stays absent —
  a diff size the app could not read parses as "unknown", never as `+0 −0`, and
  a label's GitHub hex colour is deliberately dropped rather than carried into
  the renderer.

### Fixed

- **A new session now wins the main pane no matter what was covering it (BUG-102).**
  The 2026-08-31 fix only cleared the folder selection when minting a session — it
  never closed an open takeover. Starting a session (or forking one, or opening a
  folder terminal) while the Roadmap board, PR Stack Canvas, Cleanup, Usage
  Dashboard, System Monitor, or Review pane was open left the new terminal invisible
  behind it. Every session-focus action now routes through the same primitive that
  already clears the folder selection, so it dismisses whatever is on screen too.
  `⌘N` / the palette's "New session" also now mints into the currently selected
  folder instead of always falling back to the first one. Retrying a boot-failed
  synthetic's session (SessionMenu's "Retry boot") when nothing was selected now
  closes an open takeover too, for the same reason — otherwise the takeover kept
  the retried session's terminal from ever mounting to drive its boot.

- **A folder's session rows now show what each session is doing.** Every row in the
  Folder View carries the same status dot the sidebar paints — green for working,
  amber when it is waiting on you, muted when it is idle — plus the session's
  message count. The dot is resolved by the sidebar's own rule, not a second
  opinion, so a session can never read `working` in one place and `idle` in the
  other.
- **A repo's main checkout now shows the whole fan-out at a glance.** Open the main
  checkout of a repo with more than one worktree and the Folder View leads with
  **Worktrees in flight**: one row per worktree, with its branch and status dot, the
  roadmap card that branch is executing, how many sessions it holds and how many are
  live, how far ahead or behind it is, and its pull request as a pill you can click
  through to GitHub. Above it, a KPI strip answers what needs you, how many worktrees
  are in flight, what the board holds, and how many sessions are running in the
  checkout itself; a 14-day activity chart in the rail shows how the fortnight
  actually went. Every one of those reads degrades on its own — no `gh`, no network,
  or a repo with no pull requests leaves the PR column empty instead of showing an
  error, and a branch no card owns shows an em-dash rather than a guess. The one thing
  that never degrades silently is the "needs you" tile: when it cannot read pull
  request state it says so, rather than counting those signals as zero. A repo with a
  single worktree shows no fan-out at all.
- **The Folder View can now ask which card a branch is executing.** The read-only
  board peek takes an optional branch and answers with the card whose `executedIn`
  names it — the "what is this branch FOR" hero block of the new worktree Folder
  View. It looks across all five columns, not just the two it names today, so a
  branch whose card has already been closed still gets an answer; when more than
  one card names the same branch the live one wins (in progress, then review, then
  ready, then backlog, then done), falling back to the board's own within-column
  order rather than whatever the directory listed first. Callers that ask without a
  branch get exactly the summary they got before.
- **A worktree's Folder View now leads with the card that branch owns.** The hero
  names the card whose `executedIn` is this branch — id, title, board status and a
  pill with its pull request's state — above a four-step rail: dispatched →
  commits → PR → merge, with the real evidence on each (how long ago it was
  dispatched, the commit count and latest short SHA, the PR number). The **PR**
  step shows the number and nothing else — it does **not** show how many review
  threads are still open, because Capy does not read a thread count for a pull
  request today. Exactly one
  step is highlighted at a time: the one the work is standing on. The final
  **merge** step does not light up yet — Capy only reads open pull requests, so a
  landed PR drops out of view rather than completing the rail; it under-reports
  instead of claiming a merge it cannot see. Everything it
  shows comes from reads that already existed — no new probe, and nothing on the
  PR Stack was touched. **A step Capy cannot verify shows as "not yet", never as
  done**: with no `gh` or no upstream the rail stops where the evidence stops
  rather than guessing, and "no PR" and "could not check for a PR" are never
  conflated. A worktree whose branch owns no card shows **no hero at all** — the
  normal state for a worktree you cut by hand — rather than an empty placeholder.
- **Sibling worktree rows carry their session state.** Each worktree in the
  Folder View's worktree list now shows the sidebar's own status dot, so a branch
  you are stacked on that is waiting on you is visible without leaving the folder
  you are standing in. The worst case wins: amber if any of its sessions needs
  you, green if any is working, muted otherwise.

### Changed

- **The Folder View is scope-aware, and it uses the whole pane.** Half of what the
  view showed was never about the folder you clicked: project memory, the roadmap
  counts and the worktree list all collapse onto the repo's main checkout, so a
  worktree was printing main's snapshot and main's board as if they described the
  branch. Every block now carries a **`this folder`** or **`repo`** tag saying what
  it is actually about, read from a single scope table rather than typed per
  header, so a tag can never drift from the read behind it. The 880px column cap is
  gone — content is a main column plus a 320px context rail, folding to one column
  (rail two-up) at 1100px and stacking at 760px.
- **The view now has two shapes.** A repo's **main checkout** gets the orchestration
  home (its lead block is the repo's fan-out); a **worktree** gets one feature's
  cockpit (its lead block is the card that branch owns) with the repo-wide blocks in
  a labelled rail, and its worktree list titled _Sibling worktrees_. A plain pinned
  folder with no repo keeps the main shape. Both hero blocks are still being built —
  until they land their slot is empty rather than filled with a placeholder, and
  every section the view showed before is still there.

### Fixed

- **Folder View: a card in the folded rail is no longer stretched to three screens
  tall.** In a narrow pane the context rail folds into two columns, and each card
  was being made as tall as the tallest card beside it — so on a real repo, a
  roadmap card listing 88 cards in review dragged its neighbour to roughly 3000px
  and left a 44px activity chart floating at the top of a mostly empty bordered
  box. Cards are now sized by their own content in both layouts.

## 2026-09-02

### Fixed

- **The bundled-skills catalog no longer ships a committed merge conflict.**
  `resources/skills/CATALOG.md` had carried ` since v0.3.29, left by a bad stash-pop resolution. Prettier rendered the closing
marker as a blockquote, so the formatter passed and nothing flagged it. The
version marker is resolved to a single line and bumped to`v6`, which is the
honest value: four `SKILL.md`files changed after`v5` was written without the
  catalog moving with them, so staged copies were never told to refresh.
- **A goal file's frontmatter is now stated as mandatory, not just shown.**
  `mission` displayed the `session:` block in its template but never said it was
  required, and goal files were being written without it — the filename prefix kept
  them from colliding, but the front read as unowned. `status` now also falls back
  to the filename prefix for attribution, so the files already written without
  frontmatter still name their orchestrator.
- **"GitHub CLI is unavailable here" on a Dock-launched macOS build (BUG-34).**
  PR Stack, Review, the Cleanup scan and PR viewed-state all spawned `gh` with
  whatever `PATH` the app was launched with. On macOS an app opened from the
  Dock or Finder inherits launchd's minimal `PATH`
  (`/usr/bin:/bin:/usr/sbin:/sbin`), which does not include Homebrew's
  `/opt/homebrew/bin` — so every call died with `ENOENT` and those panes
  reported the CLI as missing to users whose `gh auth status` was green in a
  terminal. All four now spawn with the login-shell `PATH` Capy already
  captures for PTY sessions and worktree setup, so `gh` (and `git`/`du` on the
  same paths) resolve the same way they do in your shell.

## 2026-08-31

### Fixed

- **Starting a session from the folder screen now actually shows that session.**
  Clicking **+ New session** (or forking one, or dispatching a card by hand)
  minted the session and selected it in the sidebar, but the folder's index
  screen stayed on top of the main pane — so the new terminal was invisible
  until you clicked the row a second time. Minting a session now drops the
  folder selection, the same way clicking a session row always has.

## 2026-08-28

### Added

- **Cleanup lists detached worktrees instead of hiding them (BUG-95).** A
  worktree checked out at a bare commit rather than a branch produced no row at
  all — on one real repo that was 15 of 48 worktrees holding 7 GiB, a third of
  the checkout disk, entirely invisible. Each one now gets its own **detached
  worktree** row carrying the folder, the age of the commit it sits on and the
  folder's size — the shortest thing that identifies it, never a truncated
  absolute path. Because there is no branch there is no PR, ancestry or
  remote to check, so every branch checkpoint reads "not applicable" rather than
  borrowing an answer from a branch that happens to point at the same commit. A
  detached worktree is **blocked** with "detached HEAD — no branch" as the stated
  reason, and can never be swept — not on its own, not inside a bulk sweep.
  Cleanup is reporting the disk, not offering to delete it. As with every other
  folder, one with a live Capy session in it stays hidden until the session ends.
- **Cleanup preserves your work before it deletes anything (T254).** Before a
  sweep trashes a worktree or deletes a branch, Capy writes two git refs that
  outlive it: `refs/archive/<branch>/<timestamp>/tip` for the commits, and
  `.../wip` for the working state the tip does not hold — modified files _and_
  untracked ones, captured from the worktree exactly as it stood. Files matched
  by `.gitignore` are skipped, so archiving costs megabytes, not gigabytes. If
  the archive cannot be written, that item is abandoned with the reason shown
  instead of deleted. Both ref names are recorded in the cleanup journal beside
  the existing restore command, and `docs/user/cleanup.md` explains how to get
  anything back. Your `git stash` stack is never touched.
- **Review pane: approve, request changes, or comment on a pull request without
  leaving Capy (T244).** When the branch you are reading has a pull request, the
  evidence header offers **Submit review**. Write what you found, pick one of
  the three verdicts, confirm, and it goes to GitHub under your own account — it
  runs `gh pr review`, so Capy never holds a token of its own and can never
  reach further than you can. The three verdicts sit side by side, styled
  identically, none pre-selected, and all three ask for the same body: a surface
  where approving is one click and objecting is three teaches people to approve.
  Nothing recommends a verdict — Approve is neither disabled by red checks nor
  encouraged by green ones. **No agent, session or skill can reach this**; the
  only trigger is your click. And you can only approve what you actually read:
  Capy pins the commit the diff was built from and re-checks it at the moment
  you submit, so an amend, a push or another session moving the branch under you
  is refused with the reason, rather than approved on your behalf. A submission
  that fails says so verbatim and keeps your text — the pane never shows a
  submitted state it did not confirm.
- **The review companion now knows that it is blind (T247).** Reviewing a PR no
  longer costs a worktree, so the folder can sit on `main` while you read a
  branch far away from it — and asked what it was reviewing, the fresh session
  ran `git status` and answered confidently about the folder. It was right about
  where it stood and wrong about what you were reading. Before its first turn it
  is now handed a short orientation: the folder's `HEAD` is unrelated to the
  diff, the exact `git diff <base>...<head>` that _is_ the diff, that it cannot
  write, and the PR number when there is one. Nothing else — no CI or PR state,
  no counts, no file list, no diff. Capy still never sends a message: the
  orientation is a system-prompt fragment, so it never appears as a turn in the
  conversation and never becomes the session's name in the sidebar.
- **Review companion: "What this session was told".** A scroll icon in the
  companion pane's header opens the orientation verbatim. It is invisible by
  design, and a reviewer who cannot check what its reader was primed with is
  trusting a black box.

- **Review pane: mark a file as read, synced with GitHub's own viewed state
  (T243).** Each file header carries a checkbox. Click it and the file collapses
  and stays marked — reopen the pane a day later and it is still where you left
  off. When the branch has a pull request, the mark is GitHub's own per-file
  `Viewed` state, read and written through the API, so a review started in Capy
  and finished in the browser keeps its place, and one started in the browser
  arrives here already marked. GitHub wins whenever a pull request is known: a
  local mark is a write waiting to be pushed, never a competing opinion.
  `DISMISSED` — GitHub clearing the mark because the file changed after you read
  it — renders as its own state (`changed since you read it`), never as merely
  unread. With no PR, no remote or no `gh`, the mark is local and works exactly
  the same, and it invalidates **per file** on that file's content changing, so
  a commit elsewhere in the branch costs you nothing. A mark that could not
  reach GitHub says so and shows as unsynced rather than silently claiming to
  have synced. A sensitive file is never collapsed or dimmed by having been
  read, and there is deliberately no "all files viewed" badge or `n/m` count.

- **Review pane: "Ask a fresh session".** A button in the review pane's header
  opens a Claude session in the split beside the diff, so "what breaks if this
  ships?" is a question you can ask without leaving the review. It is always a
  fresh session, never the one that wrote the branch — a session reviewing its
  own code finds fewer bugs, and when you are reviewing someone else's PR an
  author session does not exist at all. The session starts read-only (plan mode,
  with the file-editing tools denied) so a mid-review "fix that for me" cannot
  change the code under the diff you are reading; **Promote** in the pane header
  hands the same conversation to a full working session and closes the review in
  the same gesture (greyed out until you have actually asked the session
  something — before that there is no conversation to hand over). Capy never sends it an opening message — no summary, no
  verdict — and nothing it says renders as evidence. The pane closes with the
  review and never reappears on a later app start.

- **Review someone else's PR without checking it out (T246).** `Review branch`
  on a PR Stack card now works for every PR in the canvas, not only for the ones
  already checked out in a worktree. When nothing local holds the branch, Capy
  reads the pull request's own head from GitHub (`refs/pull/<number>/head`,
  which exists for fork and same-repo PRs alike) and diffs it read-only — no
  worktree, no checkout, no dependencies. Reading someone's PR should not cost
  you a working tree.
- **A `head` receipt that says whether you are reading the current head.**
  `current` or `moved`, compared against the PR's own head SHA — a boolean, not
  an age, because "this commit is 3 days old" describes the code rather than
  your copy of it. When there is no head SHA to compare against, the strip falls
  back to `fetched 3h`, and says plainly when it knows neither. There is no
  green "up to date" badge.
- **Three explicit states for "there is no diff, and here is why":** the head
  has not been fetched yet (with a one-click `Fetch this head`), the fetch
  failed, and the PR's base does not exist in this clone. Previously all three
  would have rendered as `0 commits` — indistinguishable from a branch with
  nothing on it, which is how an unread PR gets closed as empty.

### Changed

- **The review pane takes the base from the pull request**, not from the repo's
  default branch, whenever a PR is known for the branch under review. A stacked
  PR diffed against `main` shows its parent branch's commits as its own. When
  the PR's base cannot be resolved locally the pane now refuses to draw a diff
  and says why, rather than quietly falling back.
- **Opening the review pane still performs no network call.** Fetching happens
  only on the explicit refresh gesture (or the `Fetch this head` button), which
  now also forces past the GitHub CLI cache.

### Fixed

- **The review pane's diff now scrolls sideways as one column instead of one
  line at a time (BUG-92).** Every long line used to be its own independent
  horizontal scroller, so scrolling one line left its neighbours behind — a long
  line could never be read beside its context, and a scrollbar would appear in
  the middle of a file attached to a single row. Each file box now has one
  shared horizontal scroller, and the line-number gutter stays pinned on the
  left while the code slides under it.
- **The review pane's scrollbars follow the theme.** Its diff body, the diff's
  horizontal scroller, the intent rail and the bounce note were the last
  surfaces in the app still drawing the operating system's default scrollbar.
- **"Ask a fresh session" no longer goes silently inert once a companion is
  already running (BUG-94).** Clicking it a second time used to do nothing at
  all — no new pane, no reveal, no toast, no error — because the companion is
  deliberately one per worktree and the click's return value was discarded. It
  now brings the running companion into focus instead.
- **The button is disabled while the branch is still loading or failed to
  load, with a hover reason (BUG-94).** Clicking it in that window used to
  spawn a companion with no review context at all, which started running
  `git status` on its own — the exact defect this pane exists to not have,
  reachable purely by timing.
- **Removed `reviewFolderPath` from the review companion pane (BUG-94).** The
  field was read by no code anywhere and its doc comment claimed a
  capability — telling one review's companion apart from another's — that the
  rest of the design makes structurally unreachable. `cwd` already carries the
  value that mattered.
- **Sidebar search field overlapped the macOS window controls.** With the
  `hiddenInset` title bar the renderer paints behind the traffic lights, and
  activating the sidebar filter expanded the input full-width into that corner —
  the typed text sat under the buttons. Whichever header reaches the top-left
  corner (the sidebar header always, the topbar header while the sidebar is
  collapsed) now reserves a 78px left inset on macOS so its content clears the
  window controls.

## 2026-08-26

### Added

- **Capy can speak.** A voice engine turns a string into audio through a text-to-speech
  command you already have on your machine (`speak-notify` by default, configurable).
  Utterances are queued rather than mixed, so two sessions asking to be heard at the same
  time take turns instead of talking over each other, and a single mute silences what is
  playing and drops everything waiting behind it. If the command is missing the engine says
  so through its own state and stays quiet — it never breaks the turn that asked for it.
  Speech is a third notification channel, next to the chime and the OS notification, not a
  replacement for either, and it is off until you turn it on. It inherits the "only speak
  what you cannot see" rule: a session speaking on its own initiative stays quiet for the
  session you are already looking at, while anything you asked to have read to you is read
  regardless. The Voice settings pane and the `speak` verb that let you reach it land next.

### Changed

- **The espeak-ng licence question now has a written answer to decide from.**
  [`docs/adr/0012`](docs/adr/0012-espeak-ng-gpl-exposure-in-a-bundled-kokoro-backend.md)
  records what a bundled offline voice would cost: `kokoro-js` is Apache-2.0, but it pulls
  in a phonemizer that ships GPLv3 espeak-ng inside an Apache-2.0 wrapper. The ADR lays out
  the options and recommends one; the call is the operator's, and the shipped
  system-command engine is unaffected either way.
- **A mission's goal file is now tied to the orchestrator session, not to the
  folder.** `mission` used to keep one `.capy/GOAL.md` per repo, so two
  orchestrations started from the same checkout — the normal case for a mother
  folder that fans work out into worktrees — silently overwrote each other's
  thread. The state now lives at `.capy/goals/<session>-<slug>.md`, one file per
  orchestrator session: a session resolves its own id, writes only its own file,
  and is told in as many words never to edit another orchestrator's. `status`
  reads every file in the directory and renders one front per mission instead of
  one contradictory card. A pre-existing `.capy/GOAL.md` still counts as a front
  and can be adopted, so nothing in flight is lost.

### Fixed

- **Enter on a folder row now opens the folder's view.** Clicking a folder opened
  it, but pressing Enter on one via the sidebar's arrow-key navigation only
  expanded or collapsed the row — so the Folder View was unreachable without a
  mouse. Enter now does exactly what a click does: it selects the folder and
  expands it, and a second Enter collapses it while keeping the view open.
- **Folder actions no longer require a selected session.** Roadmap board, PR
  Stack, Browse files, Open in VS Code, Open folder and the folder terminal all
  act on a folder, but the Topbar only offered them while a session was
  selected — so a folder with no sessions was a dead end and you had to start a
  session just to open its board. They now act on whichever folder you have
  selected. The Roadmap and PR Stack buttons also light up correctly for a
  selected folder, not only for a selected session.
- **Topbar couldn't be used to move the window or double-click-to-zoom on
  macOS.** The window uses a `hiddenInset` title bar, which draws no native
  drag strip of its own — the renderer has to opt a region in via
  `-webkit-app-region: drag`, and nothing did. The Topbar is now a drag
  region, restoring both window-drag and double-click-to-zoom from the top
  bar; only the interactive controls inside it (the sidebar toggle, the
  editable session-title text itself, the right-side action buttons) are
  carved out as `no-drag` so they stay clickable — the rest of the Topbar,
  including the empty space around the title, remains a usable drag surface.

## 2026-08-25

### Changed

- **A dispatched session no longer reviews and ships its own work.**
  `orchestrate-delivery`'s delegation packet now ends the executor's run once its
  commits are pushed and the tree is clean, and forbids it from running the PR
  pipeline in its own session: it spawns a fresh session in the same worktree to
  run review → PR → reviewers, so the review reads the diff cold instead of
  re-reading the implementer's own justifications. The monitoring tick gained a
  backstop that dispatches the shipper itself when a unit has pushed commits and
  no PR.

- **Dispatched sessions must now look at what they rendered.** A unit that changes
  rendered UI carries a visual-proof step in its delegation packet: start the app,
  open every affected route with the Chrome tools, and attach the capture to the
  card before reporting done. `delivery-verifier` enforces the other half — an
  acceptance criterion about something visible can no longer be graded `met` from a
  code-reading argument; with no screenshot in evidence the verdict is `unmet`
  ("nobody looked"). This is the class of defect where the diff reads correctly, the
  build and tests are green, and the page is visibly broken.

- **The `status` glance card was redesigned for readability and color.** The six
  markers became a three-column layout — a blank gutter, a left-aligned label
  column (`Running`, `Done`, `Next`, `Needs you`, `Open`), then the value — and
  progress bars are now blocks in brackets (`[██░░░] 2/5`). Color lives only in
  the gutter, which is empty by default: 🟢 / 🔵 / 🟡 / 🔴 on the front header for
  its state, ⏳ on `Running` when the executor goes stale, and a red 🚩 on
  `Needs you` only when something is actually owed. A healthy front with nothing
  owed shows exactly one emoji. Identifiers — PR numbers, card ids, session ids,
  branches, flags — are written as code spans so the terminal renders them in the
  accent color. The gutter is droppable: written to a file or a commit message
  without emoji, the card still reads.

### Fixed

- **A dispatched session that finishes booting no longer lingers as a phantom
  spawn in the fleet.** `get_fleet`/`get_session` could keep listing a
  `create_session` dispatch as still-in-flight for up to an hour after it
  actually materialized — the eviction only fired as a side effect of a later
  fleet read, so a session nobody happened to re-poll for stayed a ghost entry
  until the 60-minute backstop caught up. The in-flight registry now evicts the
  entry (and releases its reservation) the instant the session reports it has
  materialized, including the case where the original `create_session` call had
  already timed out.

- **Fleet rail no longer accumulates label-less "Untitled session" ghost rows.**
  When a synthetic placeholder migrated to its real session in place (a
  "+ New session" landing, or an MCP `create_session`), the row kept its
  blank disk identity — no path, summary, first prompt, or message count —
  until some later, unrelated reload happened to fix it, and could stay
  permanently "Untitled" and stuck at the top of the rail if that reload
  never placed it correctly. The row now backfills its real name the moment
  it migrates, and a migration the reader can never place on disk is dropped
  instead of resurrected on every reload.

- **"Open in VS Code" (Topbar) silently did nothing on macOS.** The button
  spawned the `code` CLI relying on plain `PATH` lookup, but a macOS app
  launched from Finder/Dock/Spotlight doesn't inherit PATH additions a user
  only made in their shell profile — and a `code` that "works" in a terminal
  is sometimes just a shell alias, invisible to a non-shell spawn. Capy now
  also tries the well-known install locations (`/usr/local/bin/code`,
  `/opt/homebrew/bin/code`, the VS Code / VS Code Insiders `.app` bundle's own
  CLI script) before giving up, and shows a toast with next steps if VS Code
  still can't be found, instead of failing silently.

- **Cleanup: the Sweep button no longer disappears after the first sweep.** Reopening
  the sweep confirm dialog showed it already finished — every item pre-ticked green and
  only a **Close** button — because it read the previous run's per-item progress, which
  outlives the dialog. Each dialog now starts armed regardless of what the last sweep
  left behind.

## 2026-08-24

### Added

- **A session's deliverable now lands _on_ the board, not next to it.** A
  generated PNG or SVG becomes a real image node you can drag, and the
  `capy/mockup-card` shape draws as a live **card** — a titled panel with an
  optional subtitle, a status pill and a body paragraph, in Capy's own type and
  colours. It is drawn by Capy rather than pasted in as a picture, so it
  recolours with the app when you switch theme, and you can move, resize,
  connect, rename, delete and undo it like any other node. Capy tints the status
  pill for words it recognises (green for _done_/_ready_/_shipped_/_ok_/_passed_,
  amber for _wip_/_in progress_/_review_/_pending_, red for
  _blocked_/_failed_/_error_) and shows anything else plainly rather than
  dropping it. A session writes a shape **name** and plain text fields — never
  markup — so a card can only ever be a card, whatever the text inside it says.
  See [Canvas pane](docs/user/canvas.md#when-the-agent-draws).

- **Paste a screenshot straight onto a canvas.** Paste (**Ctrl/⌘ + V**) or drag
  an image file onto a canvas pane and it becomes an image node. The picture
  itself is copied into an `assets/` folder next to the canvas and the board
  keeps only a short pointer to it — so a board with three screenshots on it is
  still a few kilobytes of file, and saving does not rewrite megabytes every
  time. Capy names the copies, so a second paste never lands on top of the
  first, and an over-size or non-image paste is refused whole rather than
  half-written.

- **A session can draw you a diagram, and you can draw back.** New agent
  capability `draw_canvas`: a session builds a picture — an architecture map, a
  flow, a dependency graph, a plan in boxes — on a canvas that opens in a pane
  beside it, where you move, rename, connect and delete shapes and hit Save. The
  board records who drew each element, so a session's "redraw my diagram" only
  clears its own work and leaves your boxes and notes intact, and after you edit
  and save it can read the board back and tell exactly what you changed. It
  cannot claim your work as its own — supplying an operator stamp is refused
  outright. Drawing lands all-or-nothing: if one edit in a batch is wrong the
  file is left byte-identical, so you never open a half-drawn board. Deleting a
  box also removes the arrows attached to it. By default it draws on the
  worktree's own gitignored board and opens the pane for you; a session can ask
  for `docs/canvas/` instead when the diagram is a deliverable that should travel
  with the branch. Screenshots go beside the canvas in an `assets/` folder rather
  than inside it, so a board with images on it stays small. See
  [Agent control](docs/user/agent-control.md).

- **An agent handing you a canvas now opens the canvas.** When a session opens a
  `*.capycanvas.json` with `open_file`, it lands in the canvas pane instead of
  the text viewer — in the background, badged as unseen, exactly like any other
  file an agent opens. The routing is on the whole `.capycanvas.json` ending, so
  every ordinary `.json` file (`package.json`, `tsconfig.json`) keeps opening as
  plain text; a board that is broken still opens **in the canvas pane** and says
  what is wrong with it rather than quietly falling back to raw JSON. See
  [Canvas pane](docs/user/canvas.md).

- **Manual update fallback for macOS/Windows.** Unsigned macOS and Windows
  builds can't have an update applied silently by the OS (Gatekeeper /
  Squirrel refuse it), so those platforms previously gave zero in-app signal
  that a new version existed. Capy now shows a sticky "Update available"
  toast with a "Download update" action that opens the version-specific
  GitHub release page in your browser — one click to the right download
  instead of hunting for it manually. Linux AppImage's existing silent
  auto-update-and-restart flow is unchanged.

### Fixed

- An image node that does not state its own size now draws at an image's
  footprint (240x160) instead of a box's (132x52), so a board written by hand —
  or by an older build — no longer letterboxes its pictures. A session's images
  were already sized correctly.

### Changed

- **Clicking a folder now opens its view.** A folder click used to only expand
  the row — which looked like nothing at all for a folder with no sessions.
  Clicking one now opens the folder's home screen in the main pane: git status,
  where you left off, its sessions (with Older and Archived as expandable
  sections instead of hover-only peek icons), a roadmap summary naming what's in
  progress and in review, this repo's other worktrees, and a New session button.
  The first click still expands the row; a second one only collapses it, and the
  view stays open. Selecting a folder never stops a running session.
- **`orchestrate-delivery` is stricter about dispatching instead of asking.** The
  bundled skill now states that authorization to orchestrate is authorization to
  dispatch: a unit whose dependencies are satisfied is dispatched on the tick that
  discovers it, units born mid-delivery (splits, deferred fixes, reviewer
  follow-ups) go through the same card → packet → manifest pipeline as planned
  ones, and a report that hands the operator work the orchestrator could have
  started itself is treated as a defect. It also arms its own monitoring loop over
  `mission` rather than waiting to be asked how things are going.

### Fixed

- **Folder actions no longer require a selected session.** Roadmap board, PR
  Stack, Browse files, Open in VS Code, Open folder and the folder terminal all
  act on a folder, but the Topbar only offered them while a session was
  selected — so a folder with no sessions was a dead end and you had to start a
  session just to open its board. They now act on whichever folder you have
  selected. The Roadmap and PR Stack buttons also light up correctly for a
  selected folder, not only for a selected session.

- An image node that does not state its own size now draws at an image's
  footprint (240x160) instead of a box's (132x52), so a board written by hand —
  or by an older build — no longer letterboxes its pictures. A session's images
  were already sized correctly.

## 2026-08-23

### Added

- **You can draw on a canvas now, and save it.** The canvas pane became an
  editor: **drag** on empty board to draw a box (it opens with its name field
  ready — just type), **double-click** to rename, **hover a box and drag from
  one of its dots** to connect it to another with an arrow that stays attached
  and routes itself around whatever is in the way. **Shift-drag** selects a
  group, handles resize, **Delete** removes, **Ctrl/⌘ + Z** undoes and
  **Ctrl/⌘ + D** duplicates. Panning moved to a **right-drag** so the plain drag
  could draw. Nothing touches the file until you press **Save** (or
  **Ctrl/⌘ + S**) — an accent dot next to the filename shows when you have
  unsaved work, closing a dirty canvas asks before discarding it, and if the
  file changes on disk while you are mid-edit the pane refuses to clobber you:
  it raises a _changed on disk_ strip and lets you choose. A save that is
  refused leaves the file exactly as it was. Everything you draw is recorded as
  yours rather than the agent's — including a copy you make of one of its boxes.
  See [Canvas pane](docs/user/canvas.md).

- **Canvas pane — a whiteboard that lives in your worktree, and Capy now draws
  it.** A `*.capycanvas.json` file opens in a new pane beside the terminal
  instead of as raw JSON: click the **eye** icon on its row in **Browse files**.
  The board renders its boxes, text annotations, images and routed arrows in
  your current theme, with a dotted grid, drag-to-pan, ⌘/Ctrl-scroll zoom and a
  floating Fit / zoom cluster. It follows the file — edit the canvas on disk and
  the pane redraws immediately **without moving your view** — and it recolours
  live when you switch theme, with no reload. A canvas that is malformed, too
  large, or written by a newer Capy is refused with a readable reason rather
  than half-drawn. No agent can draw on one yet. See
  [Canvas pane](docs/user/canvas.md).

- **Canvas files (groundwork — no UI yet).** Capy now understands a new kind of
  file inside a worktree: a canvas document named `<name>.capycanvas.json`,
  defaulting to `.capy/out/canvas/board.capycanvas.json`. It is a per-worktree,
  gitignored scratch board rather than a repo-wide one, it is plain JSON with a
  stable key order (so re-saving an unchanged board produces an empty diff), and
  every node and edge in it records whether you or the agent created it. **The
  pane that draws and edits these files is not built yet** — this change ships
  only the file format and the reader, writer and on-disk watcher behind it, so
  a `.capycanvas.json` still opens as ordinary text for now. See
  [Folders and worktrees](docs/user/folders-and-worktrees.md).

- **Sessions can message each other, through a door Capy records.** A session can
  now send a short message straight into another Capy session's Claude Code
  inbox: Capy resolves the session id to the exact process, so there is no name
  guessing, and the message waits for the recipient to finish its turn instead of
  interrupting it. Every message sent **through Capy** lands in the audit log and
  posts a row in your Activity history — Capy cannot see traffic that does not go
  through it (sessions can always reach each other directly), so this is one
  recorded door, not the only door. The reachable set is deliberately narrow:
  only sessions Capy started **for an agent**, in a folder you have not blocked.
  A session **you** opened, a `claude` in your own terminal, a teammate pane and
  a cold transcript are all refused — an agent cannot put words in front of you
  in your own session. A **parked** recipient is woken first, in the background,
  without moving your view, and that wake is recorded as agent-driven rather than
  as one of your clicks; if the resume does not land in time the message is not
  sent rather than quietly dropped, and Capy never starts a process to force a
  delivery. The sender is told the message was **queued**, never "delivered" —
  Capy has no way to hear back what the recipient did with it, and says so.

- **`get_fleet` / `get_session` now report a session's peer address.** A session
  with a running Capy-owned process reports the process id and the socket it is
  listening on, which makes "which session is which process" answerable instead
  of a guess. Its absence means "not reachable right now", not "that session is
  dead".

- **`status` bundled skill.** A fifth skill in **Settings → Skills**: renders a
  fixed six-line "glance card" — progress bars, what's running now, what's done,
  what's next, what needs you, and open questions — built from the board, the
  mission file and open PRs, never from memory. It's also the mandatory header
  of `mission`'s tick report, `orchestrate-delivery`'s final output, and
  `delivery-verifier`'s Delivery Report. Off by default, like every other
  bundled skill — nothing reaches your sessions until you turn it on.

## 2026-08-22

### Added

- **Daily budget.** The usage popover in the footer has a new **Today** row — `9% / 17%` —
  that splits what is left of your weekly (7-day) allowance across the working days you
  still have before it resets. It is worked out once, from where the 7-day figure stood
  when the day began, and then held fixed for the rest of the day, so the bar can actually
  reach 100% instead of quietly stretching to fit whatever you spend. Nothing is ever
  blocked: going over simply means the days after today inherit a smaller share, and the
  row says so — `over · next 3 days drop to 12%/day`. On a day off it shows what you spent
  with no bar and no budget attached.

- **Working days (Settings → Usage history).** A seven-button Mon–Sun row picks which days
  the allowance is split across — **Mon–Sat** by default — with a live readout of what the
  current selection buys you today. Untick every day and the feature switches off: the
  Today row disappears from the popover.

- **Daily budget alerts (Settings → General).** A notification at 80% of the day's budget,
  while it is still correctable, and another at 100%. At most twice a day, on by default,
  and remembered across restarts so relaunching Capy mid-afternoon does not replay an
  alert you already saw.

- **Bundled skills.** Capy now ships its own skills and gives each one an on/off
  switch in **Settings → Skills**: `orchestrate-delivery` (break an objective into
  board cards, dispatch a session per unit, hand back a delivery report),
  `delivery-verifier` (grade a finished unit's acceptance criteria from repo
  evidence), `mission` (one coordination tick over dispatched work) and `conductor`
  (drive the fleet through the `capy` MCP verbs). Every skill is **off on a fresh
  install** — nothing reaches your sessions until you turn it on. A skill that is on
  is handed to the next session Capy starts in that folder; a skill that is off is
  never copied, so it is genuinely absent from the session's list rather than just
  discouraged.

- **Per-project skill overrides.** The Skills panel has a Global / this-project scope
  switch. A project's explicit On or Off beats the global setting in both directions,
  and **nothing is written into your repository** to express it — no config file, no
  gitignored file, no `.claude/` directory; `git status` stays clean.

- **Coexistence with your own skills.** Capy's skills arrive namespaced (`capy:mission`
  alongside your own `mission`), so a personal skill of the same name is never
  shadowed, renamed or removed. The panel flags a row when the name collides so the
  duplicate is not a surprise.

- **"Also outside Capy" (opt-in, per skill).** An Advanced switch installs a bundled
  skill into `~/.claude/skills/` so your own terminal sessions see it too. Default off,
  and it refuses to overwrite a skill folder Capy did not create.

### Fixed

- **A brand-new session could not use the bundled skills you had switched on.** Any
  session Capy started fresh in a folder with a pre-prompt silently launched without
  its `capy:` skills — invoking one answered `Unknown skill: capy:mission` even though
  the panel showed it on and the files were staged correctly. Resuming a session in
  the same folder worked, which is what made it look like the feature worked at all.
  The launch command put the skills directory (and Capy's per-session notification
  settings) _after_ the marker that ends the option list, so the CLI read both as
  extra prompt text instead of as settings. Every option is now emitted before that
  marker, on every launch path.

- **Freshly started sessions rang their own notifications.** The same swallowed
  settings carried the "let Capy own notifications" preference, so a new session fell
  back to notifying you itself — a second alert alongside Capy's. Fixed by the same
  change. Fleet state was unaffected: the observer hooks Capy installs system-wide
  were still delivering those events.

## 2026-08-12

### Added

- **PR Stack cards now jump straight to the branch's worktree.** When Capy
  manages a worktree checked out on a PR's branch, a small house button appears
  on the card's branch line — one click reveals that folder in the sidebar, no
  need to expand the card first. A pulsing green dot on the button means a
  session is live in it. The card drawer's `worktree` row and `Open worktree`
  button now fill in too; until now they never appeared at all.

### Changed

- **Clicking a PR Stack card's branch name now opens the pull request**, not the
  branch's tree page on GitHub. The card is a PR, so its one link goes to the PR;
  the branch name itself is still one click away through the copy button beside
  it.

### Fixed

- **Every button on a PR Stack card was dead.** Opening the branch on GitHub,
  copying the branch name, expanding the card, `Open on GitHub` and the
  `gh pr edit` copy button all did nothing: the card-drag handler captured the
  pointer, which made the browser fire the click on the canvas instead of on the
  button. Card controls now get their clicks; cards are still draggable by their
  body.

## 2026-08-11

### Changed

- **The buttons that open a full-pane view now close it too.** The Topbar's
  **Roadmap board** and **PR Stack** buttons, the footer's **Cleanup** pill, and
  the footer's **heap gauge** are toggles: click once to open the view, click the
  same button again to go back to your session — no hunting for the header `X`.
  While a view is open its button is highlighted in accent, so you can see which
  one you're in. Clicking the button for a _different_ repo still switches repos
  rather than closing.

- **Clicking a session closes whatever view is open.** Picking a session — from
  the sidebar, the command palette, an approval row, or a board card — now means
  "show me that session": the Roadmap board, PR Stack, Cleanup, Usage Dashboard,
  or System Monitor gets out of the way instead of staying on top of it.

### Fixed

- **Esc now closes the PR Stack Canvas.** It closed every other full-pane view
  but that one, which had to be dismissed from its header `X`.

## 2026-08-05

### Added

- **Paste a ticket title into the New worktree dialog and get a branch name.**
  Type or paste something like `ACME-10996 Report Export Date Range Filter` in
  the Branch field and a strip appears under it suggesting
  `acme-10996-report-export-date-range-filter` — click **Apply** and the field
  is rewritten. The strip only shows up when the name would actually change, and
  disappears once you apply it. Open its **options** to set a **prefix** (`feature/`),
  choose whether that prefix is slugified too (`feature/acme-…` vs `feature-acme-…`),
  and whether the original capitalization is preserved
  (`ACME-10996-Report-Export-…`). The three settings are remembered between
  worktrees.

## 2026-08-03

### Added

- **The branch name on a PR Stack card is now a link.** Click it to open that
  branch on GitHub (`/tree/<branch>`); hover the line and a copy button appears
  at its right edge that copies the raw branch name for a local `git checkout`,
  confirming with a toast. The URL is derived from the pull request Capy already
  holds — no extra GitHub call — and on an unrecognizable URL the name simply
  stays plain text instead of becoming a link that 404s.

- **Roadmap board and PR Stack are one click away in the topbar.** Both per-repo
  views used to need a right-click on the correct sidebar folder first; they now
  also have buttons in the topbar's right-hand row (kanban and pull-request
  icons), acting on the selected session's repo.

- **PR Stack refresh is now yours to set** (Settings → PR Stack). While the
  canvas is open it re-reads GitHub on its own clock — separate from the hourly
  background scan, because readiness rots faster than debris does. Choose 30s,
  90s (default), 5min or 10min, or switch it off entirely and keep the Refresh
  button as the only way to fetch. Each tick is one `gh` call per open repo, so
  the choice is a real trade-off rather than a hidden constant. Changing it
  takes effect on the canvas behind the dialog immediately.

- **PR Stack — see which pull request merges into which.** A new main-pane view
  (folder menu → **PR Stack**) draws the merge chain of a repo's open PRs on an
  infinite canvas, so you stop opening PRs one at a time just to read the base
  branch out of the header. Each chain is a column, bottom-aligned and growing
  upward, so stack depth reads as column height. Two markers answer the
  questions GitHub answers nowhere: **staging tip** (the leaf of a chain, with a
  `carries N` count — deploy that branch and you test the whole stack at once)
  and **merge next** (the base-most PR that is green, approved and already
  targeting the default branch). They are opposite ends of the same chain.

- **The silent-retarget hazard is now visible.** When a PR's base branch is
  merged and deleted, GitHub quietly retargets the PR onto the default branch
  and the diff you review afterwards is not the diff you reviewed before. Those
  PRs are flagged amber, and the expanded card hands you the exact
  `gh pr edit N --base <branch>` command to copy. PR Stack never writes to
  GitHub itself.

- **Cards drag freely, and zoom sheds detail instead of pixels.** Move any card
  anywhere — edges stay anchored, so the arrow carries the chain and the graph
  can not be made to lie. Your arrangement is remembered per repo, untouched
  cards keep flowing with the automatic layout, and **Re-layout** puts
  everything back. Zooming out past 70% drops the branch line and chips, and
  past 45% collapses a card to a pill with its number and carry count, so a
  crowded canvas stays readable.

- **Finished worktrees leave the graph.** A worktree whose PR already merged is
  not part of any merge chain, so it drops into a harvest tray on the canvas
  floor with its size and a jump into Cleanup, which is where deleting still
  happens. Worktrees with no PR yet stay on the canvas as live work.

## 2026-08-02

### Fixed

- **`update_card`'s `replaceBody` now actually works (BUG-79).** The MCP verb
  advertised a `replaceBody` field for rewriting a card's whole body, but every
  call using only that field was rejected with a misleading "at least one of
  set/appendBody/replaceBody is required" error — the field WAS supplied, but
  the request-shaping layer between the tool call and the write handler
  silently dropped it before validation ever saw it. `appendBody`-only and
  `set`-only calls were unaffected; only `replaceBody`-only calls failed. The
  card-detail modal's own Edit mode (the human counterpart) was never affected
  — it writes through a separate IPC path that doesn't go through the same
  translation step.

## 2026-08-01

### Added

- **Pasted screenshots: the footer pill reacts, and the thumbnails open full
  size.** The `🖼 N` pill in the footer now gives a short pop (a ~300ms nudge
  with an accent flash) when a new screenshot actually lands in the session
  you're looking at — so a paste registers instead of the counter silently
  ticking up. It stays quiet where it would be noise: switching sessions never
  pops it, and neither does the first image, which already fades the pill in.
  Clicking a thumbnail in the popover now opens it in a full-window viewer
  instead of doing nothing: prev/next (wrapping in both directions, or the
  `←` / `→` keys), a thumbnail strip to jump straight to any image, and the
  same Open / Reveal in folder / Copy / Re-attach actions the grid already had,
  acting on whichever image you're looking at. Esc, a click outside, the close
  button, or Re-attach all take you straight back to the plain footer.

## 2026-07-31

### Added

- **Worktree lineage in the sidebar.** A repo with a fan-out history no longer
  shows a flat, unrelated-looking list of worktrees: a folder whose session cut
  other worktrees now shows a small fork badge with the live count, and those
  worktrees render indented one level beneath it with a guide line, so "3
  orchestrators, each with its own wave" reads at a glance instead of "12
  unrelated branches." The badge stays clickable to collapse/expand the group
  (the count never disappears, even collapsed), and the lineage is recorded
  automatically the moment an agent or the manifest dispatcher cuts a new
  worktree from an existing one. For worktrees that already exist, the folder's
  right-click menu gained "Set parent folder" (pick a sibling worktree of the
  same repo) and "Clear parent folder" to fix up the lineage by hand.

- **Roadmap board cards now show which worktree they came from and which one
  is executing them.** A card carries two distinct facts: where it was
  **born** (the origin branch, unchanged — already tracked) and where it is
  **executed** (the owner branch, new — stamped the moment a dispatch spawns,
  by both the per-card confirm and the manifest auto-drain, and never cleared
  by a later move to Review or Done). The board card face shows one branch
  chip with a clear precedence — the stamped owner (solid), else a
  best-effort guess from a matching local branch name (dashed, never saved),
  else the origin (solid) — and the card detail modal shows both as separate
  "Born in"/"Executed in" rows. A new **Worktree** dropdown in the filter bar
  scopes the board to cards born on a branch OR executed on it; opening the
  board from a worktree (not the main checkout) pre-selects that branch, one
  click away from "All worktrees". The scope is never persisted — it always
  resets on the next board open.

- Extensions can now contribute session **modes** (`contributes.modes`) — a
  distributable session contract the same way `Modes ▸ Learning` works,
  hot-reloaded with no app restart. Extension-contributed modes show a
  puzzle-piece origin badge in `Modes ▸` and in the session hover preview, so
  they're never mistaken for a built-in mode. A mode's Markdown doc is text
  only — it can never change permission flags or any other launch argument.

- The Fleet rail's **minimized strip now shows the whole fleet**. Instead of just an icon and a counter, the 44px strip stacks one minicard per active session, each carrying the same state ring as the full card and in the same priority order. Hover for the usual session preview, click to jump to it, right-click for its menu — so you can reclaim the width without losing the glance.

### Changed

- **Session state is now a ring badge on the card, not the card's border.** Each card carries a small ring on its left: a bright edge orbiting a faint circle while working, a breathing amber ring when it needs you, a broken red ring (two arcs with gaps) when it's stuck, a solid still red ring when it's errored, and a quiet green ring when it's done. It reads the same on hover, when selected, and in every theme — the old border ring's inner mask made it depend on the card's background color.

- **The rail no longer forces itself open when something arrives.** That behavior existed because minimizing used to hide the entire fleet; now that the strip keeps showing it, an automatic pop-open is just an interruption. If you put the rail away, it stays away until you bring it back. The sound, the system notification and the counter are unchanged — and clicking the notification still opens the rail, because that's you asking.

## 2026-07-30

### Changed

- **Sessions now hand you copyable output in a viewer pane instead of dumping it
  into the terminal.** When a session produces something you'd copy or keep — a
  drafted message, a PR description, a command to paste elsewhere, a longer code
  snippet, a report — it writes it to a file and opens it in a read-only pane,
  where every code block has a copy button and the toolbar has "Copy file".
  Explanations, answers, and status updates stay in the terminal as before, so
  the conversation doesn't get scattered into panes.

### Fixed

- Sessions were told the viewer pane only accepted `.md`, `.markdown` and `.txt`
  files — a leftover from before the pane learned to open any text file. A
  session that wanted to show you a `.json`, a `.sql`, a `.py` or a shell script
  would fall back to pasting it into the terminal instead. The description they
  read now matches what the pane actually does.

## 2026-07-29

### Changed

- The sidebar's drill-in button is now a three-level depth control instead of an on/off toggle. Click it once to drill into a repo group and then work inside it with the folders expanded inline, exactly like the classic tree; click again for the full one-screen-at-a-time navigation; a third click returns to the classic tree. If you already had drill-in on, you keep the behavior you had. Collapse all is available again at the first level.

## 2026-07-28

### Changed

- **Folders now group under their direct parent directory, not under whatever
  pinned folder happens to sit above them.** Two or more folders living directly
  inside the same directory collapse under one group header named after that
  directory — even when the directory itself isn't pinned. Pin `~/work/api` and
  `~/work/web` and they gather under a `work` header, the same way a repo's
  worktrees already gathered under a repo header. Repo grouping is unchanged.

- **Pinning a broad folder no longer swallows the whole sidebar.** The old rule
  nested a folder under its _shallowest_ visible ancestor, so pinning something
  like your home directory pulled every non-repo folder beneath it — at any
  depth — into one flat pile under a single row. Grouping now only ever uses the
  direct parent, so a broad pin gathers its immediate children and nothing else.
  The list is still capped at one level deep; a group never contains a group.

- **Non-git folder groups are reachable in drill-in mode.** Previously a folder
  nested under another pinned folder was listed nowhere in the drill-in
  navigator — only the classic tree showed it. Sibling groups now drill exactly
  like repo groups do.

- **Group headers read "Rename group" instead of "Rename repo".** The rename and
  reset actions work on both kinds of group; **Cleanup…** stays repo-only, since
  a parent-directory group has no shared git history to sweep. Collapse state and
  custom group names you'd already set are carried over.

### Fixed

- **Waking a parked session no longer re-runs the prompt it was started with.**
  A session dispatched with a starting prompt kept that prompt attached to it
  forever, so every time it was relaunched — woken from hibernation, or just
  closed and reopened — Claude received the original instruction again on top of
  the conversation it had already had, and started the whole task over. The
  starting prompt is now delivered once, at launch; a resumed session picks up
  its conversation exactly like any other.

- **Terminal rows now line up under their folder instead of hanging to the
  left.** A folder's terminals were missing the leading slot every session row
  reserves, so their names started further left than the sessions right above
  them — in Compact density they even sat left of the folder names, reading as
  siblings of the folder rather than as something inside it. Terminal rows and
  the `TERMINALS` label now share the same label column as the folder's
  sessions.

- **Cleanup rows no longer identify a folder by a cut-off absolute path.**
  Hidden-folder candidates that live next to their repo instead of inside it
  (`~/w/org/proj-231` beside the repo `~/w/org/www` — the usual worktree layout)
  were labelled with their full path, which the identity column truncated to an
  unreadable `/home/user/Workspace/org/pr…`, identical for every row. They now
  show the folder's own name, and hovering any row in Cleanup or in the sweep
  confirm dialog reveals the complete path in a tooltip.

## 2026-07-27

### Fixed

- **Capy's own background checks no longer show up as sessions — or hijack the
  one you're in.** To read your plan usage and name new sessions, Capy runs the
  Claude CLI in the background from your home folder. Each of those runs leaves a
  transcript behind, and the sidebar was treating them as real sessions: rows
  kept appearing every ~90 seconds titled `<local-command-caveat>Caveat: The
messages below were generated…`. Worse, if one landed in the moment between
  starting a new session and that session's first line hitting disk, it could
  take over the new session's row — your conversation kept running but under a
  row with that name, while the correctly-titled row sat next to it looking dead.
  Background runs are now recognized and ignored, so neither can happen.

- **A session that starts with a slash command gets a real name again.** Its
  sidebar label used to be the "Caveat: The messages below were generated…"
  boilerplate; it now falls through to the actual first prompt, matching what
  every other session shows.

## 2026-07-23

### Added

- **A busy session going in circles now shows as `stuck`, not just a silent one.**
  Fleet cards used to only classify `stuck` from filesystem silence, so a
  session repeating the same failing command (or re-reading the same file)
  over and over stayed invisible — it kept touching its transcript on every
  retry, so the quiet timer never fired. A new zero-cost detector (no process
  spawn, no LLM call, no network) watches for tool calls whose targets it has
  already seen recently, with no edit between them, and folds that verdict
  into the same `stuck` state. A flagged card's second line now names what's
  repeating and how many times (e.g. "repeating Bash: npm test ×10"), and the
  hover preview shows the full tally (calls, distinct targets, top repeat)
  even for a session that isn't (yet) flagged.

- **Maximize/restore a helper-stack pane.** Every split pane's header (shell,
  Claude, teammate, markdown, memory, and explorer panes alike) now has a
  maximize button: click it to grow that pane to fill the split while the
  others collapse to a thin header-only strip (they keep running in the
  background — nothing stops). Click it again, or a different pane's
  maximize button, to restore the normal split or switch which pane is
  maximized.

- **Sidebar density preset (Settings → SIDEBAR → Density).** A new
  **Comfortable** / **Compact** toggle scales the sidebar's own row heights,
  the session-row gap, and the left indent of session rows — so you can trade
  breathing room for more sessions on screen and wider labels. Comfortable is
  the default; the choice persists across restarts. Nothing outside the
  sidebar changes.

### Changed

- **The "Live session pulse" toggle is gone from Settings.** It used to spawn a
  Haiku process per session, on every turn end and every 15s of work, to render
  a one-line "doing now" guess — but the guess went stale exactly when a
  session stopped, which is when you're actually looking at the card. The new
  stagnation detector (see above) took over that line with zero-cost,
  content-derived evidence instead, so the Haiku-generated pulse — the
  Settings toggle, the fleet card / hover-preview text, and the per-folder
  pause — has been removed. Session auto-naming, which shares the same
  Haiku substrate, is unaffected.

- **Dispatching a batch of Ready cards no longer waits on a confirm.** With
  "Ask before agent actions" off (the default) and the folder not blocked, an
  agent's `submit_manifest` call now stamps the named cards `approved` and
  lets them drain unattended, same as every other agent action — closing the
  one step where an overnight batch used to stall on a modal nobody was
  there to click. A shadow-log entry and a notification still mark every
  self-approved batch, so it stays visible after the fact. Turning "Ask
  before agent actions" ON still parks the full checklist confirm with
  partial-go, unchanged.

- **Session rows waste far less empty space on the left.** The indent that
  nests a session under its folder now aligns to the folder **icon** instead of
  the folder **label**, reclaiming ~20px of dead column for the session name.
  In drill-in mode the indent is smaller still (the back-row header already
  names the folder). Trailing count chips (subagents, teammates) no longer
  reserve a fixed column either — they overlay the end of the label on hover,
  so labels get the full row width instead of being crushed.

### Fixed

- **The status icon column in the sidebar no longer drifts row-to-row.** A
  6px status dot and an 11px icon (check / cloud / moon) were rendered without
  a fixed-width box, so a session's name started at a slightly different
  position depending on its status. Both now sit in a fixed, centered slot, so
  every label lines up. Teammate rows got the same fix.

- **The "Needs you" section of the Fleet rail now starts collapsed.** It used
  to default to open, competing for space with the Fleet bucket cards above
  it every time the rail was opened. It still never auto-collapses once you
  expand it, and still never hides while something is actually pending.

- **"Restart session" now appears for sessions that have already ended, not
  only ones still running.** Previously, once a session's process exited the
  menu item disappeared — even though reselecting the session's row does NOT
  actually respawn it (its terminal is reattached in a frozen, "[session
  ended]" state, not recreated). The only workaround was toggling "Enable
  remote control" to force a respawn. "Restart session" now shows for any
  real (non-synthetic) session that has ended, and spawns a fresh
  `claude --resume` in place.

- **Sidebar loading spinner now actually centers in the tree area.** The
  spinner added for the cold-boot folder scan (T180, 2026-07-22) was pinned
  near the top instead of vertically centered — its `flex-1` sizing class
  only works inside a flex container, and its parent (the scrollable tree
  area) isn't one. Switched to `h-full`, which sizes against the parent's
  real height regardless.

## 2026-07-22

### Added

- **Sidebar loading spinner on cold boot.** While Capy scans
  `~/.claude/projects/` for the first time — which can take a while on
  installs with many project folders — the sidebar now shows a spinner and
  "Loading folders…" instead of looking like there are simply no folders
  added yet.

- **Stagnation detector core (internal, not yet user-visible).** A new pure,
  LLM-free fold (`src/main/stall-detect.ts`) detects a session repeating the
  same tool targets with no mutation between them — the "noisy stall" the
  existing filesystem-silence-only `stuck` rule can't see — and is now
  computed as part of `deriveTranscriptTruth()`. Nothing renders from this
  yet; the Fleet board surface work lands in a follow-up card.

- **Extension SDK Phase 1 — themes and board templates from `~/.claude/capy-extensions/`.**
  Drop a `manifest.json` under `~/.claude/capy-extensions/<id>/` to install a pure-data
  extension — zero code execution, hot-reloaded within about a second, no app restart.
  This first phase covers two contribution kinds: `contributes.themes` (the full
  36-token contract — 20 UI colors + the 16-color terminal ANSI palette — validated
  strictly, so a broken theme is dropped rather than silently patched) shows up in
  Settings → Appearance in the same grid as the built-in themes, marked with a small
  puzzle-piece origin badge; uninstalling falls the active selection back to the
  default theme automatically. `contributes.boardTemplates` lets an extension override
  the delegation-packet template a new Roadmap card seeds from, for a given kind,
  falling back to Capy's bundled template if the extension's file goes missing. See
  [Extensions](docs/user/extensions.md).

### Fixed

- **Parking a session no longer reports it as completed or raises a
  notification.** Both the automatic hibernation sweep and the System
  Monitor's "Park now" killed the session's process without telling `pty:exit`
  that a park — not a real finish — was underway, so the exit was folded as a
  natural completion: a native "session completed" notification, a chime, and
  a title/dock badge, all for memory Capy reclaimed on the operator's behalf.
  Clicking that notification then resurrected the exact session it had just
  freed, with no trace a park had ever happened. `pty:exit` now carries the
  real reason (`'park'` vs `'natural'`); a park skips the completion state and
  the `[session ended]` scrollback line entirely, while every other consumer
  of that event (the pre-prompt injection gate, the prompt submitter) still
  gets its cancel signal exactly as before.

- **Parking a session from the System Monitor now frees its terminal and
  scrollback, like the automatic sweep.** The manual "Park now" action only
  flagged the session as parked without ever broadcasting it, so the
  renderer's xterm instance (and its full scrollback) was never disposed —
  Capy killed the process but kept the memory it was trying to free. Manual
  park now converges onto the exact same kill-flag-broadcast transaction the
  automatic sweep uses, so both paths leave byte-identical state.

- **A parked session can no longer be re-animated by a hook event that lands
  after the kill.** A `Stop`/`SessionEnd` POST in flight when a session was
  parked could arrive moments later and both re-notify and re-flip the row
  back to a "working"/"completed" state. Main now drops any hook event for a
  session it has already parked.

- **Drill-in sidebar mode no longer hides the "show older / archived
  sessions" actions.** The folder screen's back row only carried over the
  trailing `+` (new session) from the classic tree's folder row, dropping
  the `clock`/`archive` peek buttons — so a folder with older or archived
  sessions had no way to reveal them while drill-in was on. Both now sit
  next to the `+`, same as the classic tree.

## 2026-07-21

### Added

- **"Roadmap board" in the session context menu.** Right-clicking any session
  row now shows a "Roadmap board" entry (previously only available from the
  folder's right-click menu), opening the board scoped to that specific
  session's own folder — even when right-clicking a session that isn't the
  currently active one.

### Fixed

- **A session started fresh (or forked) is no longer immortal — hibernation now
  actually reclaims it.** `pty:rekey`, fired when a new/forked session's
  synthetic id migrates to its real transcript uuid, updated the session index
  but left the PTY record's own `sessionKey` and `kind` frozen at their
  spawn-time values. Every place that decides what's parkable, and every place
  the System Monitor reads a session's identity from, reads those two fields —
  so a migrated session stayed permanently mislabeled (`kind: 'claude-new'`,
  which hibernation treats as un-resumable) and permanently addressed by a
  session key nothing else recognized anymore. In practice this meant the vast
  majority of sessions — anything not opened cold from disk — never parked no
  matter how long they sat idle, the System Monitor showed them as
  `synthetic-<uuid>` forever with no "Park now" button, and their ✕ button did
  nothing. `pty:rekey` now promotes the record's `kind` to `claude-resume`
  (the transcript is on disk by the time this event fires) and moves its
  `sessionKey` in the same step the index moves.

- **A stuck agent session no longer reports `active` forever.** Live validation
  of a fan-out dispatch caught a session that booted cleanly, sat on a ready
  and empty composer, and never received its pre-prompt — `get_session`/
  `get_fleet` reported it as a healthy `active` session for the entire time it
  sat there, because that escalation only ever updated the app's own UI state
  and never reached the agent-facing side. A stuck session's failure now
  reaches there too, the same way a genuinely Claude-reported failure already
  does, so an orchestrator polling on a dispatch it just made can actually
  learn it needs to intervene instead of waiting on a session that will never
  finish.

- **An agent's pre-prompt is no longer pasted into an unknown idling prompt.**
  The safety check that decided "the terminal has gone quiet, it's safe to
  paste now" could not tell a genuinely ready chat composer apart from some
  other prompt idling for a keypress (a first-run trust dialog, a login
  screen) — both go quiet the same way. For a session where Capy's hook wiring
  is active, only a real "composer is ready" signal from Claude Code may
  trigger the paste now; if that signal never arrives, the prompt is held back
  and the session is flagged as failed to deliver, rather than risking the
  prompt landing somewhere it was never meant to go. A healthy session is
  unaffected — it still gets its prompt with no added delay. Sessions with
  Capy's hook wiring turned off keep today's behavior unchanged, since they
  have no such signal to wait for.

- `create_session` (and the roadmap board's manifest-drain dispatch) now
  deliver a starting prompt of ~8000 characters or fewer as a deterministic
  argument at launch, instead of pasting it into the terminal after boot. This
  removes the race condition behind a whole family of prior fixes
  (BUG-57/58/59/60/61/62/63/64/66/67, T172) for the common case: a session no
  longer needs to detect "is the composer ready yet?" to receive its prompt,
  because the prompt launches WITH it. Longer prompts still use the previous
  paste-based delivery, unchanged.

## 2026-07-20

### Added

- **`create_worktree` warns before you collide with your own earlier attempt.**
  The ACK now carries a non-blocking `existingWork` list when a local branch or
  worktree already embeds the same task's slug (e.g. a stale attempt from an
  earlier dispatch) — a heads-up, never a refusal, so a fresh attempt is still
  always possible.

### Changed

- **The agent pre-prompt injection path now records what actually happened to
  it.** Previously nothing recorded whether a queued pre-prompt was ever
  resolved, dequeued, or actually pasted into a session's terminal — a blind
  spot that made the 2026-07-20 orphaned-spawn incident's trigger undiagnosable
  after the fact. Each decision point (target resolved/failed, prompt
  dequeued, which of the three composer-readiness inputs fired the paste, the
  paste and submit writes, and a cancel on `pty:exit`) now lands in a
  renderer-side ledger keyed by session id, distinguishing a merely dequeued
  prompt from one that was truly injected, and surviving the synthetic→real id
  migration. Internal-only — no new UI, at no cost to a normal (promptless)
  session (T172, see `docs/adr/0007-injection-trail-is-an-in-memory-renderer-ledger.md`).

- **Orphaned teammate groups no longer render under a synthetic header.**
  When a team's lead session can't be found anywhere in the folder, its
  teammates used to show up under a synthetic "Team session-…" header row
  that had no context menu (no Archive, no Delete) and whose displayed count
  only reflected the sidebar's display window, not the group's real size on
  disk. The group is now hidden entirely, except a teammate that is the
  sidebar's currently selected session, which stays visible as a flat row so
  an open terminal never loses its sidebar row. A hidden-but-active orphan
  still surfaces through the Fleet rail, an independent read path (T168,
  supersedes T99 decision #1).

### Fixed

- **A failed `create_session` (or any mutating verb) no longer poisons its own
  retries for 10 minutes.** The idempotency registry that dedupes a retry of a
  timed-out mutating call treated a `failed` outcome the same as an `applied`
  one — cached and replayed for the full 10-minute idempotency window. An
  agent retrying a genuinely failed `create_session` with identical args got
  the same cached failure back every time, in a few milliseconds, without the
  server dispatching anything: the retry contract `docs/capy-features.md`
  advertises ("a real failure, safe to retry into the SAME folder") was false.
  Only `applied` (and still-`in-flight`) now dedupes; a `failed` entry lets an
  identical retry re-actuate for real, and the audit log now tells a genuine
  re-actuation (`re-actuate-after-failure`) apart from a cache hit
  (`duplicate-replay`).

- **The background manifest drain no longer leaves an orphan worktree when a
  spawn fails.** Dispatching a stamped `worktree`-substrate card through the
  background drain (not the roadmap board itself) used to cut the worktree,
  then — if the session spawn afterward failed — silently move on to the next
  card: the worktree stayed on disk, the failure reason was destroyed in a
  bare `catch { return null }`, and the card sat at `status: ready` forever
  with no toast, no log, no signal of any kind. The drain now rolls the
  worktree back with the same helper the board's own dispatch path uses
  (`rollbackWorktree`), keeps the real failure reason all the way out to the
  drain's result, and surfaces it in a dedicated toast so a stamped card that
  failed to dispatch is never silent. One failing card still never blocks the
  rest of the batch.

- **The background manifest drain no longer fails a `worktree`-substrate
  card's spawn on the first attempt.** The drain dispatches a session into a
  just-created worktree in the same tick `create_worktree` returns, but the
  renderer only learns about that folder through a fire-and-forget push
  debounced 250ms — so the dispatch's own folder lookup missed it on
  (effectively) every attempt, the exact race the manual board dispatch was
  fixed for earlier. The drain's spawn command now carries the worktree's
  adoption payload and the renderer registers it synchronously before
  dispatching, closing the same race for the background path.

- **The pre-prompt injection watchdog can now actually see the failure it
  exists to catch.** It used to treat "no longer in the queue" and "no live
  PTY" as proof of delivery — but the prompt is dequeued _before_ it's pasted,
  and the paste can still be held for up to 2.5s or dropped entirely if the
  session exits first. Two orphaned sessions from the 2026-07-20 incident sat
  blank forever while this watchdog reported them delivered. It now reads
  T172's injection ledger for the real "was it actually pasted?" signal
  instead of guessing from queue/PTY membership, so a consumed-but-never-
  pasted prompt escalates to a visible failure and a PTY that dies before
  injecting no longer reads as a false "delivered" — while a session that
  finishes its work normally still disarms cleanly, with no new false alarms.

- **The dead-synthetic reaper no longer goes blind the instant a PTY comes up
  live.** It used to treat a live PTY as unconditional proof a synthetic booted
  fine, so a session that spawned a perfectly live REPL but never got its
  queued pre-prompt delivered sat `working` forever — invisible both to this
  120s reaper and, whenever the injection watchdog above never got the chance
  to arm, to any other guard. The reaper now reads the same delivery signal
  (T172's injection ledger) as that watchdog on its live-PTY branch, and
  surfaces the genuinely-stuck case as a visible `prompt_undelivered` failure
  with the injection-retry recovery already built for it — reusing the
  escalation path that existed but was unreachable, not building a new one. A
  session with nothing queued (the common, promptless case) or one whose
  prompt was actually delivered is never touched.

- **Dispatching a card as a new worktree no longer fails on the first attempt,
  then poisons every retry.** Dispatching from the roadmap board used to check
  whether the freshly-created worktree's folder was known to Capy before the
  250ms background reload that actually registers it had a chance to run — a
  guaranteed miss, not a rare race — so the dispatch failed with a generic
  "Couldn't spawn the session." toast on the very first try. Because the
  worktree's path is deterministic per card, every retry after that collided
  with the orphaned worktree left behind and failed again with "Couldn't
  create the worktree for this card." The board now registers the folder
  directly from the worktree-creation response instead of waiting on that
  background reload, so the first attempt succeeds. A failure after the
  worktree is fully seeded now also rolls it back instead of leaving an
  orphan, and both the worktree-creation and session-dispatch failure paths
  now surface their real cause in the toast instead of a bare generic message.

- **Sidebar drill-in polish.** The back row at the top of a drilled-into
  screen was only clickable on its small back-arrow icon — the whole row is
  now the back button, matching every other sidebar row. A folder screen
  also had no way to start a new session (drill-in hides the classic tree's
  hover-revealed "+" for that reason) — a `+` action now sits on the back
  row itself. The toolbar's Collapse-all button showed the same static icon
  regardless of state; it now shows the icon for the action a click would
  actually perform (collapse vs. expand), and the Rescan button's icon now
  spins while a scan is in flight instead of giving no feedback at all. The
  Collapse-all button itself is now hidden while drill-in mode is on, since
  expand/collapse state is a classic-tree concept it has no effect on there.

- **macOS app icon now matches the Dock.** The macOS icon (`.icns`) was
  rendered full-bleed, so Capy looked noticeably larger than neighboring apps.
  It now follows the Apple icon grid — the rounded-square artwork occupies
  824×824 of the 1024×1024 canvas — and bakes in the template drop shadow that
  every other Mac icon carries (macOS doesn't add one at render time), so it
  reads the same size and depth as its neighbors. Linux and Windows icons stay
  full-bleed, per their conventions.

- **Usage Dashboard shows dashed/underscored project names correctly.** "Top
  projects" (and the project filter / explorer paths) derived the project name
  by decoding Claude's project-directory slug, which turns every `-` into `/` —
  so `expense-categorizer` showed up as just "categorizer". The cost engine now
  recovers the real path from each transcript's own `cwd` field and only falls
  back to the slug decode when a file carries none.

- **`create_session` no longer reports a healthy session as failed.** The
  synth→real correlation that lets `create_session`'s ACK confirm
  materialization was armed at dispatch time, while agent boots drain a
  serial queue — so under a fan-out the window routinely lapsed before a
  queued session even started booting, and its ACK timed out with
  `SPAWN_NOT_MATERIALIZED` even though the session came up fine (one
  incident case wrote its transcript 11 seconds before the deadline and
  still failed). The correlation now arms at the moment the PTY actually
  spawns, so queue depth ahead of a session no longer erodes its reporting
  window. The fallback migrate path also reports materialization now, so the
  signal no longer depends solely on the correlation surviving.

- **A `create_session` materialization timeout no longer leaves an orphaned,
  unattributed session running.** On a timeout, the spawned session used to
  be reported as a failure while its process, PTY, and sidebar row all kept
  running — so an agent's retry (with nothing else stopping it) could land a
  second process in the same working tree, exactly the collision the
  single-occupancy guard exists to prevent. The session is no longer torn
  down (a late materialization is healthy — the field has observed a
  ~14-minute tail), the ACK now carries the `syntheticId` so the caller can
  adopt or poll it, and the folder's reservation stays held until that spawn
  resolves — a retry into the same folder while it's unresolved is refused
  with `SESSION_ALREADY_IN_FLIGHT` instead of racing a second spawn in.

## 2026-07-19

### Added

- **Manual rescan.** A "Rescan folders" button in the sidebar toolbar forces
  a fresh disk scan and reconciles the sidebar — an escape hatch for the rare
  case where the background watcher misses something, without needing a full
  app restart.

- **`remove_folder` MCP verb.** Cleans up a "ghost" folder — one whose
  directory is already gone from disk but whose sidebar entry (and its now-broken
  session) lingers — by unpinning it and dropping it from the sidebar without an
  app restart. It only ever touches Capy's own bookkeeping: refuses with
  `DIRECTORY_STILL_EXISTS` if the directory is actually still there, and with
  `FOLDER_UNKNOWN` if the path isn't pinned, hidden, or known via session
  history. Never deletes a worktree, branch, or file.

- **Sidebar drill-in navigation (optional).** A new two-state icon in the
  sidebar toolbar switches between the classic always-expanded tree and a
  drill-in mode that navigates one screen at a time — root, then a repo's
  worktrees, then a folder's sessions — mobile-menu style. Off by default.
  Selecting a session anywhere (a notification, the command palette, the
  roadmap board) while drill-in is on automatically navigates to that
  session's screen.

- **The sidebar always reflects the selected session.** Previously only a
  handful of "jump to session" affordances (OS-notification clicks, the
  toast "Open" action) reliably expanded the right folder and repo-group and
  scrolled the row into view — selecting a session any other way could leave
  its row collapsed or off-screen. Now every selection path does this.

### Changed

- **The `stuck` fleet-card ring no longer marches — it holds still.** Direct
  operator feedback on the just-shipped ring rework: the slowly-marching red
  dashes read as messy rather than as "movement that goes nowhere". The ring
  now stays a static, broken red line — same dash pattern, animation removed
  — while `errored`'s ring stays a continuous, unbroken line, so the two red
  states remain distinguishable from the ring alone (BUG-51).

- **Sidebar toolbar.** The hidden `⋯` menu (Rescan folders +
  Expand/Collapse-all + Hidden folders) is replaced by four always-visible
  icon buttons in the same position: Rescan, the new drill-mode toggle,
  Collapse-all, and Hidden (with a folder-count badge).

### Fixed

- **Adopted folders no longer vanish under concurrent writes.** Two folder
  adoptions, renames, or setting toggles landing close together could race
  inside `projects.json`'s read-modify-write cycle — the second write would
  silently overwrite the first's change with no error anywhere, occasionally
  dropping a just-adopted worktree from the sidebar entirely. Every mutator
  now serializes through an in-process queue, so concurrent writes to the
  same file can no longer clobber each other.

- **A parked agent confirm now promotes to the modal the moment you come back.**
  Previously, a confirm that arrived while the window was unfocused stayed
  parked in the Approval Inbox forever, even after you returned and were
  looking right at the app — nothing routed it to the confirm modal, so the
  dispatched agent work stayed frozen until you happened to open the Inbox
  yourself. Now, on window focus regain, every still-pending parked confirm
  surfaces as the modal over whatever screen is active. The overlay also
  gains a **Dismiss** ("not now") button, distinct from Deny: it defers the
  confirm back to the Inbox without answering it — the confirm stays pending
  and its timeout is untouched — and won't re-promote on the very next focus
  event, only after you look away and back again.

- **A session moved into a worktree via `EnterWorktree` now follows in the
  sidebar instead of staying stuck under the old folder.** Claude Code
  natively re-homes a live session's transcript to a new project directory
  when the session enters a worktree; the sidebar previously kept showing it
  under the original folder (a ghost) while the worktree folder stayed empty,
  with no way to fix it short of restarting Capy. The session now re-homes to
  the new folder within one watcher tick, keeping its selection state and
  live terminal attached.

- **Fleet model: a quiet folder's branch is refreshed on every full rescan.**
  A folder with no session activity now gets its `gitBranch`/`repoId`
  metadata re-probed on every watcher `ready`/degraded rescan, the same as a
  folder whose sessions changed — so `get_fleet` and other MCP consumers no
  longer report a stale branch after a switch that happened in a folder with
  no new session writes (BUG-34). Guaranteed going forward by a new
  regression test at both the pure-core and shell level; no new watcher
  subscription or polling interval was added.

- **`get_session`/`get_fleet` can now see a session an agent just created.**
  Previously a session minted by `create_session` was invisible to both reads
  until it produced a real disk transcript — which could be minutes away, or
  never happen for a session nobody opened a window for. A just-created
  session is now readable in the same turn, flagged `inflight: true` until its
  real transcript lands (or a 60-minute backstop passes), so a create→read
  round trip is observable end-to-end.

- **`create_session`'s `ok:true` now means the session actually launched.**
  Previously the ACK reported success the instant Capy accepted the request,
  before anything had actually started — five field incidents showed this as a
  phantom session (nothing ever launched, but a mission's approval budget was
  still spent), a batch that materialized minutes late all at once (risking
  several processes racing in the same folder), and a process that came up but
  was never wired into Capy's own session bookkeeping. `create_session` now
  waits (up to ~60s) to confirm a real process and its on-disk transcript
  before reporting success; a launch that doesn't come up in time reports
  `ok:false` with a clear reason and refunds any mission-grant budget it had
  reserved. A second `create_session` into a folder that already has one in
  flight is refused rather than risking a duplicate. `get_session` on a launch
  that's still in progress now reports it as pending instead of "not found".

- **Fleet rail no longer floods with phantom `stuck` cards after a restart.**
  The classifier now requires proof that a session's process is actually alive
  (a live terminal, a PID-registry entry, or a hook event received this run)
  before it will assign a `working`/`stuck`/`needs-you` state. Previously, a
  session that died mid-turn — quit while Capy was waiting on it — kept its
  transcript's last-known "working" or "asking for input" tail forever, which
  the 3-minute stuck timer then promoted to a permanent false alarm. Dead
  sessions now read as idle instead; a genuinely stalled live session is
  unaffected and still surfaces as `stuck`.

- **Reaper's sweep and manual "Remove worktree" left a dead folder in the
  sidebar.** Both already deleted the right things on disk, but neither made
  the sidebar agree the folder was gone — a swept worktree's folder and its
  broken session ("original directory no longer exists") kept showing up
  until a full app restart. Both call sites now reconcile the sidebar
  themselves, and the folder model itself no longer classifies a
  confirmed-gone, non-pinned directory as "active", so a ghost can't resurface
  after a restart re-scans your sessions either.

- **Manual "Remove worktree" failed outright when the directory was already
  gone** (e.g. deleted by Reaper, or by hand outside Capy) instead of pruning
  the stale registration — its pre-flight dirty-check tried to run `git
status` against a path that no longer existed. It now detects the missing
  directory up front and falls back to a forced removal.

- **A mutating tool call that trips the 120s server-side deadline can no
  longer silently duplicate its action on retry.** Node can't cancel a
  handler that's merely slow rather than hung, so it kept running invisibly
  after the caller already got `TOOL_TIMEOUT` and retried — a duplicate
  `create_session`, `create_worktree`, `submit_manifest`, or board write, with
  no audit trail linking the two. Every mutating call now derives a stable
  call id (the verb, folder, and its arguments); a retry that lands while the
  original is still running gets `CALL_IN_FLIGHT` instead of running a second
  time, and a retry that lands after the original already finished replays
  the SAME result instead of duplicating the action. The synthetic timeout
  audit record and the handler's eventual late-completion record now share
  that call id, so the audit trail reads as one intent instead of two
  unrelated actions, and a timed-out mission-grant action writes a distinct
  `timeout` shadow entry instead of a false success. `create_session`,
  `create_worktree`, `submit_manifest`, and the board writers additionally
  check whether the deadline already fired right before their commit step and
  abort instead of applying.

- **A session created via "+ New session" or a roadmap-card dispatch whose
  boot silently drops no longer lingers in the WORKING bucket forever.** The
  boot-timeout reaper (BUG-23) was only armed for MCP-created sessions; it is
  now armed from every creation path, so a dropped boot on any of them
  surfaces as a visible failed state (with Retry/Dismiss) instead of staying
  stuck as "working" indefinitely.

- **Creating a worktree was broken on Windows for any repo whose `WORKTREE.md`
  declared a `setup` step or a `copy` seed** — the normal case — failing with
  a bare `spawn sh ENOENT` and rolling back the freshly-created branch. Manifest
  `setup`/`create`/`remove` commands are POSIX-shell strings on every platform;
  on Windows, Capy now resolves a real POSIX shell (Git Bash, or the
  `CAPY_POSIX_SHELL` override) and runs the command through it, or fails
  loudly before anything is created if none is found. The seed's `copy` step
  no longer depends on a `cp` binary at all — it uses Node's `fs.cp`, with
  `cp --reflink=auto` kept as a fast path on Linux.

- **Restarting the control server no longer breaks already-running sessions'
  Capy tool calls.** The bearer token and the loopback port used to be
  regenerated from scratch on every server start, so toggling the control
  server off and on — or any restart of it — left every in-flight session
  holding a credential and endpoint the server no longer recognized: its Capy
  verbs failed (403, or `ECONNREFUSED` once the old port stopped existing)
  for the rest of that session's life, with no way to recover short of
  resuming it. The token is now persisted (`<userData>/mcp-token.json`, mode
  `0600`) and reused across restarts, and the server re-binds the
  previously-used port before falling back to a fresh one. If the stored
  port happens to be taken, Capy still starts on a new port and logs the
  fallback rather than failing or breaking silently — sessions spawned
  before that restart still need to be resumed in that case, same as before.

- **Failed and finished sessions no longer vanish on restart.** The rail's
  `errored`/`done` tiers used to exist only in memory — quitting Capy dropped
  every failure badge, rate-limit countdown, and collectable finished session,
  and some dirty-tailed ones came back mislabeled `stuck`. A small persisted
  ledger now records each failed/completed edge as it happens and restores it
  on the next launch, with correct badges and countdowns; a session that's
  resumed and shows any sign of life sheds a stale entry immediately.

- **A worktree `setup`/seed failure only ever showed the raw, bare `stderr`**
  (e.g. `sh: 1: npm: not found`), which hid two things: whether the tool was
  merely missing vs. actually failing, and that the checkout + branch had
  already been silently rolled back. The error now names the failing stage and
  exact command, distinguishes "binary not found" (naming it, plus the PATH
  Capy's setup shell used) from "the command ran and failed" (its exit code +
  verbatim output), and states plainly that the worktree was created and
  rolled back — same wording on the New-worktree dialog and the MCP
  `create_worktree` ACK, so an agent never has to probe `list_worktrees` to
  learn whether a failed create left anything behind.

- **Checkpoint timeline dots are now genuinely solid.** The green/red
  checkpoint dots in the Cleanup view's timeline (PR, Review, CI, Merged...)
  now fill with an opaque color instead of a translucent tint — the earlier
  fix only stopped the connector line from bleeding through, but the dots
  still read as faint/washed-out rather than solid.

## 2026-07-18

### Added

- **Fleet rail state filter.** A filter icon in the rail's header opens a
  popover listing the five states a card can be in (needs input, errored,
  stuck, working, done) — each with a live count and a toggle to show or hide
  it, so a wall of finished cards no longer has to push down the ones you're
  actually watching. It doubles as a legend for the dot/ring language the
  rail already uses. The setting persists across restarts. For safety, the
  header's attention badge always counts every needs-input/errored/stuck
  session regardless of the filter, and a one-click "N hidden" warning
  appears whenever the active filter is hiding one of those — filtering can
  narrow what you see, but it can never make an urgent session disappear
  without telling you.

- **Clickable view-targeted notifications in the Activity bell.** Rows that
  point at an in-app view instead of a session — the Reaper's "reclaimable
  space" alert, the manifest "needs a per-card confirm" toast — are no longer
  dead ends: clicking one now opens that view (Cleanup, the roadmap board) and
  dismisses the row, exactly like session-targeted rows already did.

- **Scoped sweeps in Cleanup.** "Sweep all green" no longer has to be
  all-or-nothing: each repo group in the Cleanup takeover now has its own
  "Sweep {n}" button that cleans only that repo's harvestable items, and
  harvestable rows carry a hover-reveal checkbox (in the existing kind-icon
  slot) for hand-picking a selection across repos, confirmed via a "Sweep {n}
  selected" bar. All three entry points — global, per-repo, per-selection —
  share the same confirm dialog, so nothing sweeps without it.

- **Copy affordance in the Markdown viewer.** Every fenced code block now has a
  hover-revealed copy button (top-right, also reachable by keyboard focus) that
  copies the block's exact source text to the clipboard, with a brief "copied"
  confirmation. The Markdown pane's toolbar also gained a "Copy file" action that
  copies the whole raw file (including unsaved edits) as markdown text.

- **Activity moved from the Fleet rail into a Topbar notification bell.** The
  notification history is global now, not per-worktree — a bell in the
  Topbar's right cluster (with a count badge) opens an anchored popover
  listing every notification, reachable even with no session selected. Rows
  keep the same anatomy (colored kind bar, "Session says" eyebrow for a
  session's own notices) with two changes: long text that clamps to 2 lines
  now always offers an expand chevron, so nothing is ever silently
  truncated, and optional per-row action buttons render from the
  notification's own payload. Clicking a row now correctly reveals and
  scrolls to its session in the sidebar before switching to it, fixing a bug
  where the old "Go to session" button changed the active tab without
  bringing it into view.

### Changed

- **Orphaned teammate groups are now hidden from the sidebar instead of
  showing a "Team session-…" header.** When a team's lead session can't be
  found anywhere in the folder, its teammates no longer render under a
  synthetic collapsible header — that row had no way to remove it (no
  Archive, no Delete) and its count only reflected the sidebar's own display
  window, not the group's real size on disk. The one exception: a teammate
  that is the sidebar's currently selected session still renders normally, so
  an open terminal never loses its row.

- **Notifications: dismiss and Clear all replace read/unread.** Being in the
  Activity list is now itself the "not yet handled" signal — there's no more
  unread dot to track. Hovering a row swaps its timestamp for a dismiss ×,
  and the popover header has a Clear all button. The Fleet rail no longer
  shows an Activity section at all — it moved into the new Topbar bell above.

- **Sidebar drop-to-pin now shows an unmistakable affordance.** Dragging a
  folder from the OS file manager over the sidebar (or the empty-state hero)
  used to draw only a barely-visible border. It now dims the sidebar's own
  content behind a pulsing dashed drop-target box with a centered icon and a
  "Drop to add folder" label, so the drop target is obvious at a glance.

### Fixed

- **Fleet rail cards now fill the rail's width.** The card `<button>` had no
  `width` set, so a short title shrank the whole card to fit its text and a
  long title overflowed the rail uncontained instead of ellipsising. Restored
  the approved mockup's `width: calc(100% - 16px)` — every card is now the
  same width regardless of title length, and long titles truncate correctly.

- **Fleet rail's `working`/`stuck` ring no longer travels at wildly uneven
  speed.** The border glint was a rotating `conic-gradient`, which sweeps at
  constant angular velocity around the box's centre — on a wide, short card
  that meant the glint crawled across long edges and then whipped through
  corners up to ~22x faster. Both rings now travel the border via an SVG
  `stroke-dashoffset` animation instead, which moves at constant speed by
  path length regardless of the card's aspect ratio. The `working` ring now
  shows two lights 180° apart instead of one.

- **`needs-input` ring's breathing opacity narrowed (0.3–0.85 → 0.55–0.8).**
  The old range made a needs-input card's own perceived weight swing more
  than the difference between any two other states, which read as "some
  cards have a thicker border" rather than as a state signal. The narrower
  range keeps the "waiting on you" pulse legible without the flicker.

- **Stamped manifest cards now actually auto-dispatch when "Ask before agent
  actions" is off.** The operator's manifest Allow is sufficient authorization,
  and a mission grant is only required while the ask toggle is on. Previously
  every stamped card silently fell back to a per-card confirm that only
  existed behind the board's Dispatch button (BUG-43, three field repros).

- **Minting a mission grant now wakes the manifest drain**, so an
  Allow-then-grant ordering no longer strands stamped cards.

- **The drain's fallback toast now names the folder, the cards, and the
  reason** (manifest-stale, no-manifest, …), and a drain paused at the WIP
  ceiling says so instead of staying silent.

- **Activity bell: rows no longer reflow on hover, clicking navigates, and
  action labels are translated.** Hovering a row swapped a ~40px timestamp
  for a 16px dismiss button without reserving column width, so body text
  visibly re-wrapped under the cursor — the right column now reserves a
  fixed `min-width`. Clicking a "Session completed" / "Needs your input" row
  silently dismissed it without navigating, because the session id never made
  it from the notification into the persisted history row — it's threaded
  through now, and a row with genuinely nothing to navigate to no longer
  dismisses itself on click. The per-row action button also rendered a raw
  `toast.actions.*` key instead of its translation; it now resolves the same
  way `Toast.vue` does, and reads "Go to session" for the session-navigate
  action.

- **Cleanup checkpoint timeline: connector line no longer bleeds through the
  dots, and the strip now fills its column.** The dot's `bg-*-soft` fill is
  genuinely translucent, so the 1.5px connector bar underneath was visible
  through and at the edge of every checkpoint dot; each dot now paints on an
  opaque backing plate that tracks the row's own background (rest vs.
  hover) instead. Separately, the 7-checkpoint strip was a fixed-width
  `flex` row (532px) that never grew to fill its `1fr` grid column, leaving
  a large dead gap before the verdict chip on wide windows — it's now a
  `w-full` 7-column grid, with each connector spanning its own (now
  dynamic, equal-width) column instead of a hardcoded 76px.

### Removed

- **The sidebar's folders/board segmented toggle.** The sidebar is
  folders-only now — the header no longer has a `list`/`layout-grid` mode
  switch, and the by-state "Fleet status board" it used to swap in is gone.
  `Cmd/Ctrl+Shift+B` now toggles the Fleet rail (same as `Cmd/Ctrl+Shift+A`),
  which already answers "which session needs me right now?" via its Fleet
  bucket cards.

## 2026-07-17

### Added

- **The right rail is now the Fleet rail.** The 4th column (formerly the
  Approval Inbox) now shows the whole fleet's live state as its scrolling
  body, not just the pending approval queue: every session that's needs
  input, errored, stuck, or working — plus recently done — one glance, no
  click required. Idle sessions stay hidden. No more state-label text: each
  card's dot and a new animated border ring (a travelling glint while
  working, a breathing amber ring on needs-input, slow marching red dashes
  when stuck, a still red ring when errored, a still green ring when done)
  carry the state instead, and a newly-arriving card fades and slides in
  from the right. Cards render in a strict priority order — a session that
  just started working can never bump something that's still waiting on
  you — and within the attention states, the longest-waiting session sorts
  to the top. "Needs you" and "Would-have" are now collapsible sections
  pinned below the fleet, with Needs-you open by default and Would-have
  closed.

- **Searchable branch picker in the New worktree dialog.** The Base ref and
  Branch-to-check-out fields used to be plain native `<select>`s — fine for a
  handful of branches, painful to scroll through on a repo with dozens. Both
  now open into a small filterable panel: start typing to narrow the
  Local/Remote list, arrow keys to move, Enter to pick.

- **Roadmap board: Archive and Delete a card.** The card detail modal now has
  Archive and Delete icon buttons next to Edit. Archive pulls a card off the
  board reversibly (a toast with Undo restores it); Delete removes the card's
  file for good, behind a confirmation. Both are disabled while a card is In
  Progress — move it to Review first. A Claude session with agent control
  enabled can do the same two things via new `archive_card`/`delete_card` MCP
  verbs — archiving runs directly like the board's other organizing verbs,
  but deleting always asks you first, since there's no undo.

- **Cleanup view.** A new guarded-deletion takeover for merged worktrees, orphan
  local branches, archived hidden folders, and stale remote branches. Each
  candidate shows a 7-checkpoint timeline (PR → Review → CI → Merged → In main
  → Remote gone → Local clean) explaining exactly why it's harvestable, blocked,
  or still insufficient signal — nothing gets offered for deletion without a
  provable merge signal. Deleting always goes through one sweep-confirm dialog
  (single item or a bulk sweep): folders go to the OS trash, local branches stay
  recoverable via `git reflog` for ~30 days, remote-branch deletion is opt-in and
  off by default with an explicit warning, and every action lands in a cleanup
  journal with a one-click restore-command copy. Open it from the new footer
  pill (visible once something's harvestable) or a repo group's right-click
  **Cleanup…** menu entry.

- **Cleanup: background scan + Settings tab.** Cleanup now scans quietly on its
  own timer (1 hour by default) instead of only when you open the view, and
  logs a notification-center entry whenever something new becomes harvestable
  — no toast, no sound, no OS alert, just a quiet record you can act on later.
  A new **Settings → Cleanup** tab controls it: turn the background scan off,
  pick the interval (30m/1h/6h/daily), add extra protected branches, require a
  minimum age before flagging a branch, and a **kill switch** that stops remote
  branches from ever being deleted — enforced by Capy itself, not just hidden
  from the sweep dialog.

- **System Monitor: an "own memory" row and a RAM-column hint.** Expanding a live
  session used to show only its child processes, whose RAM never added up to the
  row's total — the session's own process was included in the total but never got
  its own line. It now appears as a muted, distinctly-marked "own memory" row so
  the numbers reconcile. A small info glyph next to the "RAM" header explains that
  the column sums per-process RSS, which can read higher than OS-level tools (KDE
  System Monitor, `htop`) that deduplicate memory shared across processes. Both are
  pure client-side additions over numbers already sampled — no extra `/proc` reads.

- **Cleanup: collapsible repo groups.** A repo's group header in the Cleanup view
  is now a click-to-collapse toggle, with a chevron that rotates on expand and a
  worktrees/branches/folders count that stays visible while collapsed — useful on
  a fleet with hundreds of harvestable items spread across many repos. Groups
  start expanded; the collapsed state is session-local and not persisted.

- **Cleanup: filter by verdict + search by branch name.** With hundreds of items
  and dozens of repos, finding one specific branch or narrowing to just the
  harvestable ones meant scrolling through everything. The toolbar now has a
  live search (matches branch or folder name) and an All/Harvestable/Blocked/
  Unknown verdict filter; both compose, a repo group with zero matching rows
  hides itself entirely, and the KPI strip narrows to reflect what's shown.

### Fixed

- **Cleanup: sweep no longer fails on squash-merged branches.** A branch
  classified harvestable via GitHub's PR-merged verdict (or a closed PR whose
  remote branch vanished) could still fail deletion with "not fully merged" —
  `git branch -d` runs its own ancestry check, which squash merges defeat even
  though the PR-merged signal is authoritative. The branch-delete step now
  retries with `-D` only for those two proven-merged signals, on that exact
  refusal; branches justified purely by local ancestry (or with no signal)
  still only ever use `-d`.

- **Release builds silently shipped with no downloadable assets.** The
  `release.yml` workflow built the Linux/macOS/Windows installers successfully
  every time, but electron-builder was silently skipping the GitHub upload
  whenever the tag's release was already published (non-draft) before the CI
  build finished — v0.3.3 and v0.3.5 both went out with only GitHub's
  auto-generated source zip/tar.gz, no actual installers. `electron-builder.yml`
  now sets `releaseType: release` so uploads target the already-published
  release instead of silently bailing.

## 2026-07-16

### Fixed

- **Inbox rail: Activity row anatomy matches the approved BUG-36 mockup.**
  The kind color (info/success/warning/danger) was rendering as a colored
  border wrapped around the whole row — combined with the neutral row
  divider, this read as a colored frame around each row rather than the
  approved design. It's now an inner 2px rounded bar, a dedicated element
  inside the row, matching the mockup exactly; row dividers stay a plain
  neutral hairline.

- **Escape inside the branch picker no longer discards the New worktree
  dialog.** The dialog's own Escape handler ran in the capture phase on
  `window`, so it always fired before the branch combobox's own Escape
  handling could close just the dropdown — closing the entire dialog (and
  whatever branch/base the operator had typed) instead. Escape now closes only
  the open combobox panel when it's focused; the dialog stays open otherwise.

## 2026-07-15

### Added

- **Footer heap gauge.** The System Monitor now has a one-click entry point: a
  small `heap NN%` gauge in the footer, next to the plan-usage summary. Fed by a
  cheap 30-second heartbeat that keeps running even with the monitor pane closed,
  it turns amber at 70% heap used and red at 85% — the early-warning signal that
  would have caught the 2026-07-14 OOM incident without any pane open. Click it to
  open the full System Monitor.

- **System Monitor: per-row Park now / Close, and a hibernation-policy Settings tab.**
  Hovering a live session row in the System Monitor now reveals **Park now**
  (parks it immediately, same as an automatic hibernation sweep) and **Close**
  (closes the session, same as from the sidebar). A new **Hibernation policy**
  Settings tab exposes the three T119 hibernation knobs — max concurrent
  sessions, and the two idle thresholds for the cap and the periodic sweep —
  previously hardcoded and only changeable by editing source and rebuilding.
  Edits persist and take effect on the very next hibernation check, no restart.

### Changed

- **Sidebar: one flat folder list.** The classic sidebar's FOLDERS /
  ACTIVE ELSEWHERE split is gone — every visible folder (pinned or merely
  active) now renders in a single list, with no section headers, no divider,
  and no visual distinction between a pinned and a discovered folder. This
  also fixes a bug where a repo with worktrees split across the two zones
  rendered its repo-group header twice.

### Fixed

- **Agent-dispatched sessions no longer boot blank when the initial prompt can't
  be delivered on the first try.** A session started with an initial prompt (from
  `create_session`, or a dispatched roadmap card) queues that prompt for delivery
  once its REPL is up. The delivery step used to _consume_ the one-shot prompt
  before it had resolved where to type it — so if the terminal wasn't reachable at
  that instant (for example, during a brief Control-server reconnect), the prompt
  was thrown away and the session opened empty. It now resolves the target first
  and only consumes the prompt once it has somewhere to send it; a failed attempt
  leaves the prompt queued to be delivered on the next readiness signal. That
  resolve is now retried a few times on a short backoff instead of giving up
  after a single miss, so a target that only becomes reachable a moment later
  (the reconnect settles mid-attempt) still gets the prompt delivered instead of
  leaving it queued indefinitely.

- **A stuck initial-prompt delivery is now visible and retryable, instead of
  leaving a session silently blank forever.** Even with the fix above, a
  dispatched session's REPL could come up perfectly live while its initial
  prompt still never got typed in (the same brief Control-server hiccup, just
  timed slightly differently) — and nothing noticed, since the session already
  looked "running". Capy now keeps checking for a few seconds after the REPL
  comes up, retrying delivery a handful of times; if it still doesn't land, the
  session shows a clear **"Prompt not delivered"** failure with a **Retry**
  action right in its context menu.

- **Packaged builds showed a broken-image icon in the window's menu-bar corner
  (Linux) and in OS notifications / the changelog and Claude-status alerts.**
  `resources/icon.png` is loaded at runtime via an `?asset` import for those
  four spots, but `electron-builder.yml`'s `files` allowlist never actually
  included it — only `out/**/*` and `package.json` shipped inside the asar, so
  the icon file simply didn't exist in installed builds. Added
  `resources/icon.png` to `files` so it's packaged where the code expects it.

- **Hiding a pinned folder no longer loses its pin.** Hide used to also unpin
  a folder, so a pin → hide → unhide round-trip brought it back merely
  "active" (or dropped it entirely once it went quiet). Hide now only hides —
  a pinned folder you hide stays pinned underneath, and unhiding it restores
  it as pinned.

- **Weekly-reset rate-limit chart: the "after reset" number was wrong, now it's
  right.** On a day when your 7-day cap reset mid-day, the Dashboard's rate-limit
  chart was reporting the _old_ window's peak as the after-reset amount (e.g. a
  day showing 100% "after reset" when you'd only used ~20% of the fresh week) —
  because the account API keeps echoing the closed window's high reading for a
  while after the reset, and the chart was picking that up. It now tracks only
  the new window, so the after-reset bar shows what you've actually used since
  the reset. The reset day also renders more clearly: two stacked segments —
  the closed week at the base, the new week on top — each with its own %
  labelled inside it and colored by its own threshold, no confusing combined
  total.

- **System Monitor: the expand/collapse chevron on a session row now actually
  hides its child processes.** Child process rows were rendered with `v-show`,
  but `SystemMonitorRow` has two possible root `<tr>`s (the main row plus a
  conditional "parked" explain row), so Vue treats it as a multi-root
  component and silently drops attribute/directive fallthrough — the
  `v-show` toggle never reached the DOM, so clicking the chevron did nothing.
  Switched to `v-if`, which isn't subject to that fallthrough limitation.

- **System Monitor: session state pips (`live`/`parked`) no longer drift
  out of alignment between rows.** The Park now button only renders for
  parkable sessions, so its 22px slot was missing entirely on non-parkable
  rows — since the whole state column is right-justified, that shifted the
  state pip sideways by a button-width depending on the row. The Park slot
  now always reserves its 22px (an invisible placeholder when absent), so
  every session row's pip lands at the same x position.

### Removed

- **Bento and drill-in sidebar layouts.** Classic is now the only sidebar
  layout — the "Sidebar layout" picker in Settings → General → SIDEBAR is
  gone. Both alternate layouts (bento's repo cards + idle compression, T90;
  drill-in's one-domain-at-a-time navigation, T119) shipped as opt-in
  experiments that never became the default and are being retired ahead of a
  future sidebar redesign.

## 2026-07-14

### Added

- **System Monitor takeover.** A new Chrome-task-manager-style pane showing every
  Capy process and every session's live RAM/CPU, built after the 2026-07-14 heap OOM
  incident left zero visibility while it was forming. Two groups — Capy processes
  (with a heap gauge on the `main` row) and Sessions (expandable into their
  `/proc` children) — sorted by RAM used. A parked session shows a dash for its
  cost instead of a false zero, plus why it was parked and roughly how much RAM
  that freed. Detailed sampling only runs while the pane is open and the window is
  focused; a lightweight heap heartbeat keeps running in the background regardless.
  Observe-only for now — per-row park/close actions and an in-app hibernation-policy
  editor are a follow-up.

- **Card detail modal: edit engine + actions footer.** Opening a card now offers a
  real Edit mode — the whole spec swaps for one raw-markdown textarea (Save/Cancel
  right below it), a full replace that writes atomically without ever touching the
  card's frontmatter. Editing an already-approved (manifest-stamped) card warns you
  first that the stamp will be voided; you can still save anyway. Closing a dirty
  editor (Esc, clicking outside, or Cancel) now asks before discarding instead of
  silently losing the draft.
  - Acceptance-criteria checkboxes in the read view are now **live** — click one to
    flip it, written straight to the card.
  - The card's title is click-to-edit right in the modal (hover to see the
    affordance), no need to open Edit mode just to rename something.
  - A new **copy-link** button in the header copies the card's file path.
  - A sticky actions footer: **Edit**, a **Backlog/Ready/Review** move control
    (never Done — that's still your call from the board), a readiness hint that
    turns green when the card has no gaps or amber with what's missing, and a
    **Dispatch** button when the card is eligible.
  - Agent-side: `update_card` gained a `replaceBody` capability so a session can do
    the same full-spec rewrite the Edit button does, with the same stamp-void
    warning on the response.

- **Roadmap board: a filter bar, group-by, and a collapsible Done rail.** A new bar
  under the board header lets you search cards by id/title, filter by kind (bug,
  feature, chore, scout, review — dim the ones you don't want), group the columns by
  epic or by kind instead of one flat list, and hide Done. Your kind/group/hide-done
  picks are remembered per repo; the search box always starts empty. Hiding Done
  collapses that column into a slim vertical rail showing its count — click it to
  expand back to a normal column any time (dragging a card onto Done, rail or
  expanded, is still blocked — that's still Close-only). The board header now also
  shows "N cards · M working" at a glance. Compact cards got a couple of small
  upgrades to match: the kind chip is colored (bug red, feature accent) instead of
  plain grey, and a card bound to a session shows a short mono session-id chip.

- **Create a card straight from the board.** A new **`+ New card`** button on the
  filter bar opens the card detail modal in create mode: pick a kind and a
  complexity, type a title, and the body starts pre-filled with that kind's
  delegation-packet template (the same one an agent's `create_card` seeds) — edit
  it to taste, or leave it as scaffolding. The card is always born in Backlog; on
  Create it opens straight into its own detail view so you can see exactly what got
  written. Cancel, Esc, or clicking outside discards without writing anything
  (asks first if you've already typed a title or changed the body).

- **Cards now track a PRD and an ADR alongside the spec.** Cards can carry optional
  `prd:`/`adr:` fields (same convention as `spec:`), settable by hand or through
  `update_card`. A `standard` card is expected to have a spec, a `complex` card a spec
  and a PRD, and any card that declares an architectural decision (an `adr:` field, or
  an `## Architectural decision` heading in the body) is expected to have an ADR —
  whether that's tier-appropriate or not. Compact cards on the board now show a badge
  per required artifact (green `spec ✓` when it's there, a dashed amber `prd` when
  it's missing) instead of one anonymous gap count; the card detail modal's Docs
  section always shows all three rows (present, missing, or "not required for this
  tier"), and a required-but-missing row hints at a matching `docs/prds/`/`docs/adr/`
  file if one already exists on disk, even though only the field itself makes it
  official. Linked cards in the modal now also say WHY they're linked — `← blocked-by`
  when a dependency isn't done yet, `→ blocks` when another card is waiting on this
  one, `· done` once a blocker lands.

- **Answer a card's open questions right in the modal, and generate its missing
  docs.** The "Open questions" section is now interactive: an answered question
  shows who answered it and when, next to the answer itself; an open one gets a text
  box and a **Send** button — typing an answer and sending it saves straight to the
  card and the question flips to answered on the spot. A badge on the section header
  counts how many are still open, and the same count now shows as a small `? N` chip
  on the compact board card. When a card is missing a doc its complexity tier
  requires, its Docs row now offers a **Generate** button — it goes through the exact
  same launch disclosure as dispatching the card itself (same model/effort, same
  "where it runs", same boot prompt shown verbatim), just without rebinding the
  card's own session. What the launched session does depends on the card's tier: a
  standard card gets a complete draft immediately with its assumptions spelled out
  and a few follow-up questions parked for later; a complex card asks its questions
  first and holds off drafting until they're answered.

- **System Monitor — main-process core (T127 S1, no UI yet).** The engine room for
  an upcoming Chrome-task-manager-style view of the fleet: an always-on 30s heap
  heartbeat (`v8.getHeapStatistics()`, negligible cost) and a 1–2s full sampler that
  reads `app.getAppMetrics()` for Capy's own processes plus a `/proc` walk for each
  live session's process subtree — never a folder scan, a transcript read, or a git
  probe. The hibernation policy (T119) gained an `explainFleet` sibling that reports
  _why_ a session is live or parked and who's next to be swept, on top of which the
  existing eviction logic is now built (its behavior is unchanged). Nothing user-
  visible ships yet — the takeover pane, footer gauge, and Settings tab land in
  follow-up slices.

### Changed

- **Agents are now free by default — this is a security-posture reversal, and it
  applies to your existing folders too.** Read this one.
  - **Agent control is ON for every folder**, including every folder you already
    had. There is no longer a per-folder allowlist to opt in to, and nothing is
    migrated — a folder you had previously left disallowed (or never enabled) is
    now agent-reachable on upgrade.
  - **Agent actions no longer ask for confirmation.** Creating a session, a
    worktree, or a terminal, pinning a folder, and writing to project memory all
    run immediately. Previously each one stopped at a human confirm.
  - **The control server is on out of the box** (it used to ship off).
  - Why: the old fail-closed default silently stranded work. An agent would create
    a session, get an id back, then be refused when it tried to read that same
    session — and the machine sat idle until a human came back and flipped a
    switch. The gate was buying little: pinning a folder at all was already the
    trust decision, and an agent could pin folders itself.
  - **Everything agents do is still recorded** in the audit log
    (Settings → Control server). With actions running unattended, that log is now
    the record of what happened.
  - **Three ways to opt out**, in increasing severity:
    1. **Ask before agent actions** (Settings → Control server, off by default) —
       puts the confirmation back in front of every agent action, everywhere.
    2. **Block agent control** on a folder (right-click a folder, or the list in
       Settings → Control server) — refuses agents in that folder _and everything
       under it_, absolutely: no mission grant or "always allow" can reach into a
       blocked folder. Blocked folders show a crossed-out-bot marker in the sidebar.
    3. **Turn the control server off** — the master kill switch; nothing gets
       through, not even reads.
  - **`submit_manifest` still always asks you.** Dispatching a batch of roadmap
    cards as running sessions remains an explicit door you open, in both modes.
  - The per-folder toggle in the folder menu is now **"Block agent control"**
    (it used to read "Allow agent control"), and the sidebar's bot badge now marks
    a _blocked_ folder rather than an allowed one. The "Worktrees inherit agent
    control" setting is gone — with no allowlist, there is nothing to inherit.

- **Learning mode now delivers lessons instead of waiting to be asked.** The
  tutor contract (`docs/capy-teacher.md`, now v5) makes authoring and delivering
  a lesson one act: the moment a lesson file is written — the first one, the
  next one, or a retry after a failed exam — the tutor calls `open_file` on it
  immediately, never waiting for "abre ela pra mim". Lesson files also get an
  explicit, fixed home (`<folder>/.capy/learning/lessons/`) so they always land
  somewhere `open_file` can actually reach, instead of a scratchpad path it
  structurally can't open.

- **Learning mode now delivers lessons instead of waiting to be asked.** The
  tutor contract (`docs/capy-teacher.md`, now v5) makes authoring and delivering
  a lesson one act: the moment a lesson file is written — the first one, the
  next one, or a retry after a failed exam — the tutor calls `open_file` on it
  immediately, never waiting for "abre ela pra mim". Lesson files also get an
  explicit, fixed home (`<folder>/.capy/learning/lessons/`) so they always land
  somewhere `open_file` can actually reach, instead of a scratchpad path it
  structurally can't open.

### Fixed

- **Approval Inbox rows (Needs-you, Would-have, Activity) no longer read as
  permanently cut-off text.** Titles and descriptions now wrap to 2 lines
  instead of truncating single-line mid-word, so realistic session titles and
  tool summaries are legible instead of always ending in an ellipsis; the
  Allow/Deny buttons on Needs-you rows no longer crowd against clipped text.
  The Activity list (unbounded, every session event appends) is now
  virtualized — only the rows in view are rendered, keeping the rail smooth
  past hundreds of entries. Supersedes and closes out the earlier
  Activity-only version of this fix.

- **An agent pane opened into the folder you're already looking at no longer
  lands silently if the helper panel is collapsed.** Previously the reveal
  only fired when the panel went from empty to non-empty; a pane added to a
  stack that already had panes crossed no such edge, so a collapsed panel
  stayed collapsed with zero signal — no reveal, no badge. It now reveals
  itself the moment the pane lands. Off-screen folders are unaffected: they
  still get the unseen-pane badge + coalesced notification without stealing
  focus or switching folders.

- Clicking a link printed in any terminal (main pane or a helper split) now
  opens it in your default browser. Previously the click did nothing — xterm's
  link addon called `window.open()` with no URL, which the app's popup
  allowlist always denied, so the click silently no-opped.

- **`sanitizeSpawnEnv` now cleans the AppImage-runtime pollution out of every
  spawned child's environment under AppImageLauncher, not just a plain
  AppImage run.** It used to trust `$APPDIR` as the squashfs mount
  unconditionally; under AppImageLauncher `$APPDIR` points at the launcher's
  own directory instead, so the sanitizer silently stripped nothing and
  mount-rooted `PATH`/`LD_LIBRARY_PATH` entries leaked into every terminal
  session and worktree setup shell. The mount is now also detected from the
  running binary's path and from the mount-shaped entries already present in
  `PATH`/`LD_LIBRARY_PATH`, so the cleanup works regardless of how the
  AppImage was launched.

- **`create_worktree` could not stack one branch on top of another — it always
  forked the new branch from `origin/main`, with no way to say otherwise.** A
  new optional `base` parameter lets a session name an explicit ref (another
  feature branch, a tag, a commit) to fork from instead — the new worktree's
  HEAD lands exactly on that ref's tip. With no `base`, behavior is unchanged
  (still `origin/main`). A `base` that doesn't exist is refused with a clear
  `BAD_BASE` error rather than silently falling back to main; an explicit local
  base that's behind its own remote counterpart gets a warning, not a refusal.
  This also resolves the sibling report that `folder` looked like it meant
  "base the new branch here" when it never did — `folder` still only ever
  means which repo, never which base.

- Clicking a link printed in any terminal (main pane or a helper split) now
  opens it in your default browser. Previously the click did nothing — xterm's
  link addon called `window.open()` with no URL, which the app's popup
  allowlist always denied, so the click silently no-opped.

- **`sanitizeSpawnEnv` now cleans the AppImage-runtime pollution out of every
  spawned child's environment under AppImageLauncher, not just a plain
  AppImage run.** It used to trust `$APPDIR` as the squashfs mount
  unconditionally; under AppImageLauncher `$APPDIR` points at the launcher's
  own directory instead, so the sanitizer silently stripped nothing and
  mount-rooted `PATH`/`LD_LIBRARY_PATH` entries leaked into every terminal
  session and worktree setup shell. The mount is now also detected from the
  running binary's path and from the mount-shaped entries already present in
  `PATH`/`LD_LIBRARY_PATH`, so the cleanup works regardless of how the
  AppImage was launched.

- **`create_worktree` could not stack one branch on top of another — it always
  forked the new branch from `origin/main`, with no way to say otherwise.** A
  new optional `base` parameter lets a session name an explicit ref (another
  feature branch, a tag, a commit) to fork from instead — the new worktree's
  HEAD lands exactly on that ref's tip. With no `base`, behavior is unchanged
  (still `origin/main`). A `base` that doesn't exist is refused with a clear
  `BAD_BASE` error rather than silently falling back to main; an explicit local
  base that's behind its own remote counterpart gets a warning, not a refusal.
  This also resolves the sibling report that `folder` looked like it meant
  "base the new branch here" when it never did — `folder` still only ever
  means which repo, never which base.

- **Capy no longer re-scans your entire session history for every agent action.**
  Capy now keeps one shared, watcher-fed in-memory index of your fleet; agent
  calls and the sidebar read it instead of re-scanning `~/.claude/projects/` —
  previously, concurrent agent calls each ran their own full scan, which could
  freeze the UI and crash the app with an out-of-memory error under load.

- **`create_session` no longer dead-ends in a folder Capy hasn't seen yet.** The
  free-by-default reversal above killed the permission gate that used to block
  this, but a second, separate check — the renderer's own "do I know this
  folder" existence check — still refused the exact same call with
  `FOLDER_NOT_FOUND`. A folder created outside Capy (a plain `git worktree add`)
  or one an agent had just pinned itself hit this every time. `create_session`
  now adopts the folder and waits for it to actually register before finishing,
  instead of refusing outright.

- **A failed `create_session` no longer reports success.** The ACK could read
  `{"ok":true, ...}` while nesting a real failure inside — an agent trusting the
  top-level flag believed the call had worked. `ok` now reflects the true
  outcome.

- The "not agent-allowed" hint an agent got when a folder was blocked was
  stale — it described a per-folder grant that no longer exists. It now says
  plainly that the operator blocked the folder on purpose.

- **A hung MCP tool call can no longer pile up in-flight handlers indefinitely.**
  Every tool call now carries a server-side 120-second deadline; a handler that
  exceeds it returns a structured `TOOL_TIMEOUT` error instead of leaving the
  caller waiting, and the timeout is recorded in the audit log
  (Settings → Control server). This closes the failure pattern from the
  2026-07-14 incident, where handlers outlived the client's own 300-second
  timeout and each stuck call retained memory until the main process ran out
  of heap.

- Sessions no longer die at boot with "MCP config file not found" when the
  control server is toggled off and on. A `claude` session that spawns or
  resumes while the server is off (or in the brief gap right after a restart)
  now simply boots without the capy connector, instead of being pointed at a
  config file that doesn't exist yet. The config file itself is also now
  written atomically, so a session can never read it half-written mid-restart.

## 2026-07-13

### Added

- **`create_card`/`update_card` can now attach a pasted screenshot to a board
  card.** Both verbs accept an `images` list of source paths (e.g. one of the
  paths from the footer's pasted-images gallery); the server copies the bytes
  into the board's `assets/` directory and embeds them in the card body as a
  relative markdown image — an agent never writes a filesystem path into the
  card itself. A source must live under `~/.claude/image-cache/` or inside the
  repo folder whose board is being written; anything else is refused, as is a
  non-image file or one over 2 MB. This closes the one board-verb capability
  gap that was pushing agents to hand-write card files with an `assets:`
  frontmatter key no verb could write and the board never read.

### Changed

- **The default theme is now "Capy," built from the brand's own palette.** What
  was "Default Dark" (terracotta accent) is now Capy: a warm Ink-based
  neutral scale with a Dusk-blue accent, matching the brand palette instead
  of a generic dark theme. Existing users keep their setting automatically —
  only the display label changed, not the underlying theme id.

- **The app/taskbar icon now uses the Capy theme's own colors.** The Prompt
  Tile icon (window, taskbar/dock, `.ico`/`.icns`) is now a dark Ink tile
  with a Dusk-blue chevron, replacing the old terracotta tile with a dark
  chevron. `scripts/gen-icons.py` regenerates every format (`resources/icon.png`,
  `build/icon.png`, `.ico`, `.icns`, `iconset/`) from the same two constants.

### Fixed

- **Clicking an OS notification (or any other "jump to session" affordance) now
  fully focuses that session in the sidebar, not just in the terminal pane.**
  Previously only the selection moved — the keyboard-navigation outline stayed
  on whatever row you'd last reached with arrow keys, so two rows could look
  focused at once, and the target row could be off screen, inside a collapsed
  teammate group, or hidden behind bento's "+ N idle" compression. The shared
  `activateSession()` path now moves the keyboard cursor, scrolls the row into
  view, expands a collapsed teammate group, and reveals a compressed idle row
  — so exactly one row reads as focused, and it's always on screen.

- **A parked agent-action confirm (e.g. `plan_mission`, `create_session`) could
  vanish from the Approval Inbox and the confirm overlay alike, expiring
  unanswered 30 minutes later even while you were actively using the app.**
  The main process only ever announced a parked confirm once, at the moment
  it parked; if the window reloaded afterward (a dev reload, a crash
  recovery, a fresh window) there was no way for it to learn the confirm
  still existed. Capy now re-hydrates every still-pending confirm into the
  Approval Inbox as soon as the app (re)starts, so it can't go unseen again.

- **An agent-opened pane (`open_file`, `spawn_terminal`, a hosted teammate) now
  always lands in the folder that asked for it — never wherever you happen to
  be looking when the tool actually fires.** Previously, switching to a
  session in a different folder while an agent was still working could cause
  its pane to open in the wrong place. A folder Capy no longer recognizes (a
  stale or misspelled path) now gets an explicit refusal instead of silently
  appending to a stack nobody sees.

- **A small badge now marks a sidebar folder holding agent-opened panes you
  haven't looked at yet**, distinct from the session status dots — and if
  that folder isn't currently visible, Capy also raises a native
  notification (coalesced, so a burst of panes is one notification, not
  several). Clicking it jumps to the folder's most recently active session;
  opening the folder yourself clears the badge.

- **The Inbox rail now keeps a scrollable "Activity" history of every
  notification.** A new stacked section between "Needs you" and "Would-have"
  shows a durable, most-recent-first log of every toast Capy has shown you —
  session finished, an update is ready, a config copy failed — so stepping
  away no longer means losing track of what happened while you weren't
  looking. It's read-only for now (ack, dismiss, and filtering land in later
  updates) and keeps up to 200 entries or 7 days, whichever is smaller.

- **Roadmap board cards with a legacy Portuguese priority (`alta`/`media`/
  `baixa`) now sort correctly instead of falling to the bottom of their
  column.** The board's priority sort only recognized `high`/`medium`/`low`
  tokens; anything else — including the Portuguese tokens the agent-facing
  `create_card`/`update_card` docs used to suggest — ranked as "no priority"
  and sorted dead last. The sort now treats `alta`/`media`/`baixa` as
  equivalent to `high`/`medium`/`low`, and the `create_card`/`update_card`
  tool docs now only offer the English tokens.

- **A session can now post a notice any window can see ("Session says").** A
  new `notify` agent-control verb appends a short, persisted notice into the
  Activity history — visible from whichever session/window you're actually
  looking at, not just the one that sent it. Each notice tracks read/unread and,
  when the sending session included its own id, offers a **Go to session**
  button — a deep-link you can follow, never a switch that happens on its own.
  Silent-allowed in an agent-enabled folder, same gate as `open_file`.

- **`create_card` no longer mints a truncated-title id.** A card's id is now
  auto-numbered server-side — `T<n>` for most cards, `BUG-<n>` for bug-kind
  cards — the same convention already used for hand-written cards, instead of
  a raw slugified title cut off mid-word at 64 characters (e.g.
  `...capy-dispatches-work-but-never-observes-i`). The filename becomes
  `<ID>-<short-slug>.md`; the short slug is still readable (cut on a word
  boundary now, not mid-word) but no longer has to be unique on its own since
  the id carries uniqueness. Existing long-slug cards are untouched — they
  keep resolving under their own id and are never renamed or renumbered.

## 2026-07-12

### Added

- **The user guide now covers every feature, not just getting started.** Ten new
  pages under `docs/user/` document sessions, folders and worktrees, the
  Approval Inbox (including the hook interceptor), agent control, project
  memory, the roadmap board, Claude Boot, usage, settings, and troubleshooting
  — each verified against the shipped code, not the spec that originally
  proposed it.

### Changed

- **The footer's 5h/7d fleet chips now show the countdown, not the window
  size.** The window size (5h, 7d) is a constant — what you actually need to
  know is how much of it is left. The chips now read `5h·3h 7%` / `7d·2d 41%`:
  the window id stays (quiet, just for identity), followed by the time
  remaining until reset, then the % used. Hover a chip for the full detail
  ("5h window · 7% used · resets in 3h").

- **The design contract and project docs are now English, ahead of going open
  source.** `design.md` — the visual-system source of truth — was written in
  Portuguese; it's now the English source of truth (token names, CSS variables,
  and component names are unchanged). `CLAUDE.md` and `CONTRIBUTING.md` now state
  a Language policy: English for all code, comments, docs, and commit/PR content,
  with `pt-BR.json` and i18n test fixtures as the only exception.

### Fixed

- **New worktrees are now cut from `origin/<branch>`, not from whatever the shared
  checkout happened to be sitting on.** Creating a worktree resolved its base from the
  main checkout's local branch tip — which nobody fast-forwards during a long session,
  so new work routinely started 6+ commits behind `origin/main` and hit avoidable
  rebase conflicts at PR time. Worse, because it read that shared directory's live
  `HEAD`, a second session working in the same folder at that exact moment could hand
  the new worktree the tip of a **completely unrelated branch**. Capy now fetches the
  base branch and cuts from the remote-tracking ref, so the starting commit no longer
  depends on what another session is doing. Two behaviors are deliberately unchanged:
  picking an explicit base (checking out an existing PR branch) still means exactly
  what you asked for, and branching from a specific worktree's own tip (stacking work
  on work) still starts from that worktree's commit. If the remote can't be reached,
  the worktree is still created from the local ref and the create reports a warning
  instead of failing.

- **Teammate sessions no longer pile up as loose top-level rows in the sidebar.**
  A team's lead session normally nests its teammates underneath it, like
  subagents — but the lead typically goes idle the moment it dispatches its
  team, which could age it out of the sidebar's session window. Once that
  happened, the teammates fell back to a standalone "Team session-XXXXXXXX · N"
  row instead of nesting. The lead lookup now searches the whole folder, not
  just the currently visible window, so the lead's row reappears (with its
  teammates nested underneath, chevron and all) whenever it's still on disk —
  the standalone header is now reserved for the rare case where no session in
  the folder matches the team's lead at all.

- **The divider between the helper panel and the Approval Inbox no longer renders as
  two lines, and its header no longer sits a few pixels off from the topbar.** The
  Inbox rail carried its own left border on top of the shared drag handle, so the
  boundary looked like a doubled, broken line instead of the single hairline used
  everywhere else in the app (sidebar, terminal↔helper-panel). Its header row was
  also 4px shorter than the topbar, so the two borders stair-stepped instead of
  lining up — both now match.

- **Removed the redundant Approval Inbox icon from the topbar.** Now that the
  Inbox rail is a permanent, always-visible panel rather than something you open,
  a dedicated topbar button to "open" it was pointless clutter. ⌘⇧A and the "Open
  approvals" command in the palette still expand it.

- **A memory-update notification no longer yanks a minimized Approval Inbox open.**
  Low-priority, informational notices (like a proposed memory update) used to
  force-expand the panel exactly like a real approval request, interrupting
  whatever you were doing for something that needed no decision. They now only
  make the minimized panel's icon glow — no forced reopen, no sound. Genuine
  approval requests still force-open the panel with sound and OS attention,
  unchanged.

## 2026-07-11

### Added

- **A real user guide, finally.** `docs/user/` now documents how to actually use
  Capy — starting with install and your first session — instead of the
  engineering-only docs that existed before. Linked from a new Features section
  in the README. Landing a new user-visible screen or capability without
  updating `docs/user/` now fails CI (see the "User docs are mandatory" contract
  in `CLAUDE.md`).

- **Interactive lessons in the file viewer (Capy Learn).** A `.md` file with ` ```quiz `
  blocks now opens as a lesson instead of a wall of text: the alternatives become real
  radio buttons or checkboxes (or a text box, for open questions), and **Submit answers**
  grades you instantly against the answer key embedded in the file and reveals the
  explanations. The result — your score, what you got wrong, and your written answers
  verbatim — is sent straight back to the session teaching you, which can then explain the
  mistakes and plan the next lesson. If no session is live, you still get your grade
  locally. A malformed quiz block simply renders as a normal code block, so a typo never
  breaks a lesson.

- **Checkpoints — practice questions that grade themselves, mid-lesson.** A quiz block
  can now carry `mode: check` to become a checkpoint: it gets its own **Check** button, and
  pressing it grades only that question, reveals its explanation, and reports the result to
  the teaching session right away — while the rest of the lesson stays open and editable.
  The lesson's own **Submit answers** bar counts only the exam questions, so checkpoints
  never affect your score; a lesson made entirely of checkpoints (pure practice) shows no
  submit bar at all, since there's nothing to hand in.

- **Modes ▸ Learning — open a session that's already a teacher.** A new option in a
  folder's context menu boots Claude straight into teaching mode: it asks you _why_
  you want to learn the topic, researches how the subject is actually taught, maps
  the domain's learning path — and says plainly what it can't teach you — before
  writing the first lesson. There's no skill to install or prompt to paste: the
  teaching method ships inside Capy itself.

- **Sessions now go to sleep instead of piling up.** Every session you open holds a live
  `claude` process worth around 420 MB, and until now nothing ever released one — a day of
  hopping between sessions could quietly cost several GB of memory. Capy now keeps at most
  5 sessions running and puts the ones that have gone cold to sleep, freeing their memory.
  **Nothing is lost:** the conversation lives on disk, and clicking a sleeping session picks
  it up exactly where it was. A session that is actively working is never put to sleep, and
  neither is the one you have open.

- **Drill-in sidebar layout — a third option next to Classic and Bento.**
  Instead of an always-expanded tree, navigate one domain at a time: Spaces
  (repos/folders) → worktrees → sessions, sliding between panels. Sessions
  that need you or are stuck show a compact card that reveals its full reason
  plus an Open action on hover; running sessions get a live context %. Switch
  it in Settings → General → Sidebar → "Sidebar layout".

- **The rate-limit chart now shows both sides of a weekly reset.** When your
  7-day cap resets partway through a day, the Dashboard's stacked bar used to
  show only whichever number was higher — usually the pre-reset peak, silently
  hiding how much of the fresh window you'd already used. That day's bar now
  splits into two segments (post-reset on top, pre-reset below in a muted
  tone, with a thin divider), and is allowed to rise past the 100% line since
  the two segments are different quota windows, not one fill.

### Changed

- **The Approval Inbox is no longer a pop-up — it's a permanent panel on the right.**
  It used to be a modal, which meant a click just to find out whether anything was
  waiting on you; a confirm parked behind a closed modal was, in practice, an
  invisible confirm. Now the queue lives in its own column beside the helper panel,
  so "is something blocked?" is answered by a glance. Approvals and the shadow log
  are stacked sections rather than tabs, so the allow/deny queue can never hide
  behind an unselected tab.

- **The panel calls for you when something needs a decision.** If a new approval
  arrives while the panel is minimized or hidden, it opens itself — but it never
  steals your keyboard: no dimmed backdrop, no Esc-to-close, and the cursor stays
  in the terminal, so you can keep typing mid-sentence while the queue appears
  beside you.

- **`hot.md` memory updates no longer wait for your approval.** Every session that
  finishes or goes idle after committing work used to propose a "where we left off"
  update as its own row in the Approval Inbox — with several sessions running at once,
  these piled up faster than they could be reviewed. They now apply immediately; you
  can still audit every one after the fact in the Approval Inbox's "Would-have" section.

- **Minimize keeps the badge.** Collapsing the panel leaves a slim strip that still
  shows how many items are waiting, so minimizing costs you screen space, never the
  warning. Drag its edge to resize (double-click to reset), and ⌘⇧A / the Topbar
  inbox button expand or minimize it — they never hide the queue.

- **Sidebar stat icons now appear on hover instead of permanently.** The counts
  and actions on the right edge of folder and session rows (older/archived
  peeks, "+", agent badges, context %) no longer stack into a wall of numbers —
  they fade in when you hover a row or focus it with the keyboard. Anything
  carrying a live signal stays visible: an active peek, a context % near
  /compact, failure badges, and collapsed group/section counts.

- **Removed the duplicate context % and relative-time chips from session rows.**
  Both already showed in the hover preview card, so the row no longer repeats
  them — same reasoning as the branch chip, which already lived only in the
  footer. The hover preview's context % now carries the same color banding
  (quiet below 80%, warm near /compact) that the row chip used to have.

- **The hover preview card now also shows the subagent count.** The row's
  agent chip is a control (it expands the nested agent list), so it stays —
  but the plain count wasn't visible anywhere without opening the row. The
  hover card's footer now reads "N messages · N agents" when the session has
  subagents.

### Fixed

- **Creating a worktree no longer fails with "npm: not found".** A worktree's setup
  commands (from the project's `WORKTREE.md` — typically `npm ci`) ran in a shell that
  never saw your real toolchain: an app opened from the desktop/Dock doesn't inherit the
  PATH your terminal has, so a Node installed through mise, nvm, asdf, or Homebrew was
  simply invisible. The setup then died, and because the create is transactional, the
  worktree was rolled back — leaving you with an error and nothing to show for it. Setup
  now runs with the same environment your terminal would give it, which is what the
  sessions Capy spawns already did.

- **Approved dispatch batches now run without the Roadmap board open.** The
  manifest drain — what actually launches the cards you approved in a dispatch
  manifest — used to live inside the board view, so closing the board silently
  stopped all dispatching (approved cards could sit undrained for as long as the
  board stayed closed). The drain now runs in the background in the main process:
  once you Allow a manifest, its cards dispatch in order with Capy open on any
  view, pausing at the WIP ceiling and resuming as cards leave In Progress.
  Sessions spawned by the background drain never steal your focus, and a batch
  summary toast tells you when some cards still need a manual confirm.

- **The file browser now previews images instead of refusing them as binary.**
  Opening a `.png`/`.jpg`/`.jpeg`/`.gif`/`.svg`/`.webp`/`.bmp`/`.ico` from the
  Explorer (or via an agent's `open_file`) renders it inline in the viewer pane —
  centered, never wider than the pane. Non-image binaries (archives, executables,
  fonts) and files over 2 MB keep the existing refusal.

- **A "New session" that died before its first turn (e.g. Ctrl+C in the
  terminal) no longer gets stuck as an unrecoverable zombie.** Right-clicking it
  now offers Retry/Dismiss the same way a session that failed to boot already
  did, and "+ New session" mints a genuinely fresh session instead of endlessly
  re-selecting the dead one — previously this could trap the sidebar in a loop
  where no new session could ever be opened.

- **Click a roadmap card to open its dossier.** A read-only detail modal shows
  everything the board row hides: the card's Goal, Acceptance criteria (checkboxes
  reflect the markdown), Open questions, full Context, its `spec:` doc (opens in the
  markdown pane), linked cards (click to jump), and the whole trail — how it was
  dispatched, the bound session with its live state, evidence, and every
  provenance-stamped append. Esc, the backdrop, or ✕ close it; nothing is written.

- **The Approval Inbox rail now reaches the bottom of the window.** Its panel
  was sizing to its own content (header + Needs you + Would-have) instead of
  stretching to fill the column, leaving a tall blank gap between the last
  entry and the footer — worse the more the rail's content shrank (e.g. when
  minimized/collapsed).

- **Terminal image rendering (Sixel/iTerm inline images) no longer fails
  silently on every session.** The CSP didn't allow WebAssembly, which xterm's
  image addon needs to decode inline images — every terminal spawn threw an
  uncaught `CompileError` in the console and image output never rendered.
  `script-src` now allows `'wasm-unsafe-eval'` (WebAssembly only, not general
  `eval`).

- **A checkpoint result no longer looks like a passed exam to the teaching
  session.** A mid-lesson checkpoint (`mode: check`) used to send back
  `[capy-lesson] file — 1/1`, byte-identical to a one-question exam, so the
  teaching session could mistake a single practice question for finished
  assessment and record mastery off it. Checkpoint results now arrive marked
  `[capy-lesson] file — checkpoint` and never carry a score (an open checkpoint
  no longer shows a misleading `0/0`); the exam wire format is unchanged.

## 2026-07-10

### Added

- **Closing a roadmap card now writes a dated memory trace and auto-archives
  its bound session — zero typing.** The human Close (Review → Done, still
  human-only) appends a mechanical "Closed \<date\> · evidence" line directly
  onto the card (a durable, dated project-memory entry, with no model call —
  the record is plain fact, never a summary); when the closing card is an
  epic (other cards declare it as their `parent`), a companion entry lands in
  `decisions.md`. The card's bound session, if any, is auto-archived
  (reversible any time via Unarchive or the toast's Undo) — no confirm dialog,
  matching the epic's zero-friction principle.

- **Per-repo model routing policy: dispatch now resolves model + effort from a
  human-owned routing table, never from the agent.** A new folder-scoped table
  (edited in the folder's Startup dialog, alongside a per-kind routing table:
  `scout`, `bug`, `feature`, `review`, `chore`, plus a fallback row) maps each
  card kind to a `{ model, effort }` pair, with operator-approved hardcoded
  defaults (`scout`=haiku·low, `bug`/`feature`/`chore`=sonnet·high,
  `review`=opus·high) when a row is left on "Inherit". Both dispatch paths —
  the per-card confirm and the manifest drain — resolve the SAME table before
  spawning; the confirm additionally shows the resolved model·effort with an
  inline picker to override it for that one dispatch. Whichever value actually
  launches is recorded on the card as a `dispatched-with: model·effort` audit
  line. The table lives in its own `routing-policy.json`, and no MCP verb can
  read or write it — an agent's `submit_manifest` model/effort hint is
  disclosure-only and never controls what actually runs.

- **Dispatch manifest: a new `submit_manifest` verb declares one dispatch batch
  for the operator to review as a single go.** An agent-authored card can now
  auto-dispatch under a live mission grant — but only after it has gone
  through a manifest. The agent lists Ready cards (in drain order,
  optionally overriding substrate/model/effort); the server builds the
  disclosure entirely from disk (title, kind/complexity, readiness gaps, the
  exact boot prompt, a body fingerprint) and parks it in the Approval Inbox as
  a checklist — every card starts checked, and unchecking one before Allow
  leaves it exactly as it was (partial-go, never a denial). The verb itself is
  never silently allowed and never covered by a grant: it always asks. On
  Allow, checked cards are stamped `approved` + a fingerprint of their
  title/spec/body — fields no verb can ever write directly. Cards then drain
  automatically in the declared order, pausing at the WIP ceiling and
  resuming as cards leave In Progress. Editing a stamped card's title/spec/body
  afterward still succeeds (zero friction) but voids the stamp — the fingerprint
  is recomputed from disk at dispatch time, so a changed card falls back to a
  per-card confirm (with a summary of what changed) instead of dispatching on
  stale content. The board shows a discreet "manifest ✓" badge on approved
  cards and a drain counter on the mission-grant strip.

- **The orchestrator contract is now a real doc, and Capy manages its own
  drift-brake guard — zero setup required.** `docs/capy-orchestrator.md`
  spells out what a promoted Orchestrator session may and may not touch
  directly. Backing it, Capy now installs and refreshes a small hook script
  per app boot; when a session is armed (the toggle itself lands in a
  follow-up release), an Edit/Write/NotebookEdit outside that session's
  `.capy/` folder, scratchpad, or project memory is steered back to
  delegation instead of silently landing. The guard fails open by design —
  if it ever breaks, the session just behaves like a normal one, never a
  stuck Claude Code — and coexists cleanly with an operator's own
  hand-rolled hook if they already have one.

- **The orchestrator toggle itself: "Promote to orchestrator" in a session's
  context menu.** Flipping it arms the guard from the entry above for that
  session's real id + folder and injects the orchestrator contract into its
  boot preamble on restart — no more manual flag-file editing. The role is
  now visible state, not a hidden file: an Orchestrator badge on the session
  row, a topbar pill for the selected session, and an `orchestrator` marker
  in `get_fleet`/`get_session`. Demoting (or closing an armed session) disarms
  it and drops the contract on the next boot.

- **Per-repo "Auto-organize conversation into draft cards" toggle** (folder
  context menu, default ON). Every worktree of a repo inherits the setting
  from its main checkout — no re-asking on a pipeline-created worktree.
  There's no enforcement behind it; a session reads its current value as a
  runtime line in its boot preamble and honors the conservative task-smell
  contract in `docs/capy-orchestrator.md` accordingly.

- **Dispatch substrate now actually decides WHERE a card runs — session,
  worktree, teammate, or internal.** A card's `substrate:` field (default
  `session`, agent-proposable via `create_card`) is resolved at dispatch time
  on both paths (the per-card confirm and the manifest drain): `session`
  spawns in the same folder as before; `worktree` cuts a fresh `create_worktree`
  with one branch per card and — fixing a live-dogfood finding — is born
  inheriting the parent repo's agent control (not just grant scope), so an
  orchestrator can read back its own worker's session over MCP; `teammate`
  spawns the same as `session` and records the authoring session as a
  `teammate-of:` audit line; `internal` never spawns a Capy session at all —
  the card stays with the orchestrator, which resolves it with its own
  subagents and advances it via `propose_move`/`move_card` (clicking Dispatch
  on one just shows an informational note, and it's excluded from the
  auto-drain queue so it can never silently consume a grant unit). Both the
  per-card dispatch confirm and the `submit_manifest` checklist gained a
  substrate picker so the operator can override it for that one dispatch —
  the manifest override is written onto the card alongside the `approved`
  stamp, before the drain ever runs.

- **Search your whole project from the file browser.** Type in the panel's new
  search bar to find any file by path — a recursive, project-wide finder that
  respects `.gitignore` (so `node_modules` and build output never show up) — then
  open a match or add it to the chat with one click. Faster than expanding the
  tree folder by folder when you already know part of the name.

- **A file browser panel, built into Capy.** Click "Browse files" in the toolbar
  to open a panel with your project's file tree — confined to the project root and
  respecting `.gitignore`. Expand folders as you go, and add any file or folder to
  the chat with one click, so you can drop a plan or PRD into your prompt without
  leaving Capy or fighting the native file dialog.

- **Drag a file straight onto a session to attach it.** Drag a plan, a PRD,
  anything from your file manager onto a terminal pane and its path drops into
  that session's prompt, ready to send — the same move you'd make in your editor.
  The pane highlights with a "Drop to attach to chat" hint while you drag, so the
  shortcut is easy to find. Works on the main terminal and on every split/helper
  pane; drop several files and each path lands in turn.

### Changed

- **Opening and creating files now uses the in-app file browser instead of the
  native OS dialog.** On Linux the native dialog ignored the project folder and
  opened somewhere random (your home or the last-visited directory). Now click the
  eye icon next to any file in the "Browse files" panel to open it, and use the
  panel's new-file button to create one at the project root — both confined to
  the project, no OS dialog. The separate "Open markdown file…" / "New markdown"
  toolbar buttons are gone; the file browser covers both.

- **The file browser can now open and edit any text file, not just markdown.**
  `.ts`, `.json`, `.yml`, and anything else readable as text opens and edits like
  before; `.md`/`.markdown` still render as formatted prose, everything else shows
  as plain text. Binary files (images, archives, executables) are refused with a
  message instead of corrupting the editor. Clicking a file's name no longer opens
  it — use the new eye icon next to the row (folders still expand on click).

## 2026-07-09

### Added

- **The roadmap board is now agent-owned: `create_card`, `update_card`, and
  `move_card` let a session organize its own board directly, with no per-call
  confirm, in any agent-enabled folder.** A new card is always born in
  `backlog` — status is never an argument. `move_card` can only target
  `backlog`/`ready`/`review`: `done` (the operator's Close, after Review) and
  `in-progress` (only reachable via a real dispatch bind) are impossible to
  request by schema, not merely refused. `update_card` refuses controlled
  fields (`status`/`session`/`evidence`/`provenance`/`approved`) with a clear
  steer naming the right channel, and locks `substrate` once a session is
  bound. Every write is provenance-stamped server-side and capped against a
  runaway loop (a high per-board daily write ceiling). Moving a card to
  `ready` still never starts any work by itself — dispatch keeps going
  through the existing operator confirm/manifest gate.

- **Cards gained a schema v2: `kind` (scout/bug/feature/review/chore),
  `complexity` (trivial/simple/standard/complex), `parent` (one level of
  nesting), and `substrate`.** Creating a card with a `kind` and an empty/short
  body seeds a per-kind delegation-packet template (Objective/Acceptance
  criteria/Out of scope/Evidence to return, plus Repro for bugs, Verdict for
  reviews, Findings for scouts). A new non-blocking readiness lint flags gaps
  like a `standard`+ card missing its Acceptance criteria — surfaced as a
  small badge on the card, never a refusal. The board now shows `kind` and
  `complexity` chips and a `↑ parent` chip on cards that declare them.

- **Notify when your Claude 5-hour usage limit resets.** Opt-in (Settings →
  Notifications → "Usage limit reset"), off by default. When enabled, Capy
  sends a native system notification (or an in-app toast if the window is
  focused) the moment your current 5-hour rate-limit window rolls over.

## 2026-07-08

### Added

- **Usage history's Cost/day chart now shows your REAL spend, computed from
  the Claude Code transcripts already on disk.** A new local, zero-network
  cost engine reads `~/.claude/projects/**/*.jsonl`, dedupes the block-split
  API responses, and prices every request against the published per-model
  rates — replacing the old "notional" figure (which double-counted live
  sessions' accumulated cost) as the primary Cost/day number once real data is
  available. The old notional reading stays visible as a secondary "live"
  figure (it's still the only intraday signal). The Sessions/day chart gains
  the same treatment: "sessions worked" counts distinct sessions with at least
  one priced request that day, alongside the existing peak-live-sessions
  figure. A new "Top models (cost)" list breaks down spend by model, with an
  honest `estimated` flag on any model whose pricing isn't in our table yet
  (priced on a default tier rather than guessed silently). First scan of a
  large history may take a few seconds; every scan after that is instant
  thanks to a per-file cache that only re-reads changed transcripts. The
  "Ask about your usage" chat now sees the same real per-day/model/project/
  session breakdown, so it can answer "what did I spend on X" or "which
  model cost the most" with actual figures instead of only the notional
  daily total.

- **The cost engine prices Fable 5 / Mythos 5, Opus 4.7/4.8, and Sonnet 5 at
  their published rates instead of estimating.** These models previously fell
  to the estimated default tier; they now price exactly (Fable/Mythos 5 at
  $10/$50 per Mtok in/out, Opus 4.7/4.8 at $5/$25, Sonnet 5 at the $3/$15
  sticker rate). Only Opus 4.7/4.8 in fast mode stays flagged as estimated —
  its premium multiplier isn't published yet. Cache writes are also now
  priced by their TTL, matching the CLI exactly: 5-minute cache writes at
  1.25× the input rate, 1-hour cache writes at 2× (older transcripts without
  the breakdown keep the flat 1.25× rate — tokens are never dropped).

- **The real cost engine now understands sessions, not just days/models —
  laying the groundwork for the upcoming Usage BI dashboard.** For every
  session, Capy now computes its full "anatomy" from the transcripts: how
  long it ran, how many real turns/requests/subagents it had, its token
  breakdown and cost per model, its peak context-window usage, and a display
  title reusing the same rename/auto-title/first-message cascade the sidebar
  uses. Closed 5h/7d rate-limit windows are also enriched with which sessions
  and models actually burned that window's spend. Backend-only in this slice
  (a dedicated Usage dashboard screen to browse this data lands next) — no
  new UI yet, just the data layer behind a new `usageBi:snapshot` capability.

- **A full-screen Usage Dashboard — the deep-dive view for "who's spending,
  when, and why".** Open it from the footer's fleet pill ("Open full
  dashboard"): a range/model/project filter bar; five glance KPIs (5h/7d
  window, cost today, sessions today, projected-at-reset); the live 5h
  strip; a cost-by-model trajectory chart (also switchable to rate-limit %
  or sessions); an activity calendar; the existing weekday×hour heatmap;
  ranked Top models/projects/sessions; a **session anatomy** bubble chart
  (duration × cost × tokens × dominant model, subagent count badge) with a
  docked inspector and a deterministic burn-rate insight line; and an
  explorer table that regroups by Days/Sessions/Models/Projects with
  sortable columns. Everything reuses the real cost + session-anatomy engine
  (T47 P5/P6 S1) — no new data collection, one `usageBi:snapshot` call per
  range change, with model/project filters applied instantly client-side.

- **Usage history's 7-day rate-limit chart marks weekly resets, and the 5h
  chart can show individual windows.** A dashed vertical line now appears on
  the 7d chart wherever a weekly window actually closed. The 5h chart gets a
  "By day / By window" toggle — by window renders one bar per closed 5-hour
  window in chronological order, so a 95% window shows beside its 30–40%
  same-day siblings instead of hiding behind the day's peak. Partial windows
  (app was closed during part of them) render as hollow/dimmed bars with a
  note that their recorded peak may undercount.

- **Agent-teams teammates group under their team lead in the sidebar.**
  Sessions spawned as agent-teams teammates no longer show up as flat sessions
  with a raw internal label — they nest under their team lead's row (with a
  teammate-count chip to expand/collapse), or under a collapsible "Team
  session-XXXXXXXX" header when the lead isn't open in that folder. Selecting a
  teammate that's currently being driven by its lead now asks for confirmation
  first, since resuming it locally could conflict with the lead's writes.

### Changed

- **The plan-usage popover now shows everything it knows — and how fresh it is.**
  Each 5h/7d meter is fed by the freshest of its two sources (the statusLine
  cockpit vs the `/usage` poll) instead of a frozen cockpit shadowing fresh
  polls; a window past its reset moment no longer competes. The per-model weekly
  buckets are always listed, and an "updated X ago" line tells you the age of
  what you're reading.

- **Usage history trajectory charts read at a glance on the 7-day view.** Every
  day now gets both an axis label and a value label instead of skipping to 4
  ticks with only the peak and latest called out; 30-day-and-wider charts get
  weekly-spaced axis ticks instead of an arbitrary even split, so the x-axis
  lines up with actual weeks.

- **Usage history chart names and ranges are more honest.** "Sessions / day" is
  renamed to "Live sessions (peak)" — it was never "sessions I ran that day",
  it's the busiest moment's count of sessions with fresh telemetry. Cost/day
  (peak) now carries a subtitle spelling out it's notional cumulative cost, not
  daily spend. The trajectory range picker gains 60d/90d/all, matching the
  plan-fit calculator's ranges.

### Fixed

- **Session telemetry no longer dies silently when a second Capy quits.** The
  exit cleanup now removes the `statusLine` key from `~/.claude/settings.json`
  only when it is exactly this instance's — a dev or verify instance closing
  used to strip the production instance's statusLine, freezing every usage
  number and blanking new sessions' footer HUD until the next restart. A
  periodic self-heal also re-installs the key if anything else removes it.

- **The footer HUD survives a restart.** Per-session telemetry (model, context %,
  cost, lines) is now persisted and restored on launch, so a session that has
  been idle since Capy started shows its last-known numbers instead of only its
  name.

- **Usage history "now" strip no longer reads the 80% mark as a projection.**
  The legend chip is now explicitly labeled `80% mark`, and the projection tick
  on the meter shows its own `~N%` value so it visibly agrees with the "at your
  current pace" text above it — the two used to be the same number in two
  places with nothing tying them together.

## 2026-07-07

### Added

- **The Roadmap board dispatches, tracks, and paces your agents.** Dropping a
  human-authored card into **Ready** now spawns its agent automatically when an
  active mission grant already covers that folder — no per-card confirm — while
  cards outside a grant still ask first. Each card linked to a running session
  shows that session's live state dot, and when a card's work lands on `main` the
  board suggests the move to **Review** for you to approve (an agent still can
  never move a card itself, least of all to Done). The In-Progress column warns
  when you cross the 4–5 simultaneous-supervision ceiling.

- **Project memory now writes its own session digests.** When a session that did
  real work (at least one commit) ends or goes idle, Capy writes an
  evidence-linked digest — commits, files touched, tests — into the project's
  `sessions/` memory, and proposes an updated "where we left off" note in the
  Approval Inbox for you to accept. Your resume cue is never overwritten silently.

- **Capy's agent verbs now work in new sessions with zero setup.** When the MCP
  control server is on, every Claude session Capy launches is auto-wired to it —
  Capy injects the server descriptor plus a server-level allow rule, so the capy
  verbs (fleet board, project memory, mission planning, …) are available from the
  first turn without a per-verb “allow this tool?” prompt. It's purely additive:
  your own MCP servers are untouched, and Capy never restricts them. A new
  **Settings → Control server → “Auto-register in new sessions”** toggle (on by
  default) opts out if you'd rather wire the server up yourself.

- **The core agent verbs are visible from the first turn.** The fleet board,
  project-memory reads, mission planning, and report delivery (`get_fleet`,
  `get_session`, `memory_read`, `memory_query`, `plan_mission`, `open_file`) now
  load immediately in a Capy session instead of hiding behind a tool search — so an
  agent picks up “where we left off” and can plan a fan-out without first hunting for
  the tools.

- **Agents learn what Capy is over the MCP connection itself.** The control server
  now serves a compact self-awareness primer as its MCP instructions — so even a
  session you started outside Capy (one where you added Capy's server to your own
  `claude` config) knows the capy verbs, the “read memory first / plan a mission for
  fan-out” habits, and writes project memory in your app language.

- **“Approve + always allow this verb here.”** Agent-action approvals now carry an
  “always allow this verb in this folder” checkbox. Tick it and that verb (create a
  session, open a report, append to memory, …) runs without a confirm in that folder
  from then on — the rule is written to the folder's `.claude/settings.local.json`
  (Claude Code's own permission file, so it survives restarts and your other settings
  are left intact), and Capy honors it on the next call. The riskier verbs
  (`create_worktree`, `spawn_terminal`) offer it too but leave the box unchecked, and
  mission planning (`plan_mission`) never offers it.

### Changed

- **Session status dots, the Fleet board, and the triage queue now read the
  transcript's own turn markers.** Capy used to guess whether a session was working,
  waiting, or blocked mostly from how recently its file changed — which mislabelled a
  long-running tool as "stuck" and a session paused on a question as "working." It now
  reads Claude Code's own end-of-turn markers and the last thing the assistant did:
  a finished turn reads idle, a running tool reads working, and a session paused on an
  AskUserQuestion / plan approval reads "needs you" — even for sessions running outside
  Capy with no hooks. Live sessions with hooks still trust the hook first; the change
  only sharpens everything else.

- **Better session titles and "what's happening now."** Names now come from Claude
  Code's own title entries — your `/rename` always wins over the auto-generated title,
  and it's picked up even in very long transcripts. The hover preview's summary line
  now shows the latest instruction (the current task or last prompt) instead of the
  first message you ever sent.

- **Context % works without a live tab.** The context-window percentage on session
  rows, board cards, and the hover preview is now computed straight from the
  transcript, so it shows up for every session (and resets correctly after a
  `/compact`), instead of only for sessions with a reporting status line.

- **Hover previews are now hoverable and scrollable.** Moving the mouse into a
  session or folder hover card no longer makes it vanish — the row and the card are
  one hover zone with a short grace delay, so you can move onto the card and scroll
  its contents (for folders, the full "where we left off" memory cue). The wheel
  scrolls the card without dragging the sidebar underneath it.

- **Agents can show you a report without asking every time.** When an agent opens a
  Markdown report in Capy's read-only viewer (the `open_file` action) inside a folder
  you've already allowed for agents, it no longer stops for a per-file approval — the
  same folder already lets agents do more powerful things like starting sessions, so
  asking permission just to _show_ you a file was needless friction. Folders you
  haven't allowed still block it, and the viewer still opens quietly in the background
  without stealing focus. The action is recorded in the agent activity log either way.

- **Project memory is now written in your app language.** Notes agents save to a
  project's memory (the "where we left off" snapshot, decisions, summaries) now follow
  the language set in **Settings → Interface**, instead of whatever language the chat
  happened to be in. Set the app to English and your memory reads in English; set it
  to Português and it reads in Português. Your conversation language is unaffected —
  this only governs what gets written to the project's shared memory.

- **The bento sidebar has more air when a repo card is expanded.** Worktree capsules
  no longer sit right up against the card header or crowd each other — there's a
  touch more breathing room around and inside each capsule, so an expanded card with
  several worktrees no longer reads as "crushed." Long branch names now truncate
  reliably instead of squeezing the rest of the row; hover the capsule for the full
  name. Hovering or selecting a row inside a capsule now highlights an inset "pill"
  instead of a flush, edge-to-edge block, so adjacent rows keep a sliver of
  breathing room between them — and that highlight is now a single uniform color
  instead of showing two tones (a lighter strip around a darker fill). A standalone
  pinned folder (one that isn't part of a repo card) now gets the same outer margin
  a repo card does, instead of stretching edge-to-edge to the sidebar's border while
  cards stayed inset. A repo card's header and its worktree rows (and standalone
  folders) now share one height and width and sit on one even 4px rhythm — between
  cards, inside cards, everywhere — instead of the header standing taller and wider
  than the rows beneath it. Session, terminal, and "+ N idle" rows now step in
  slightly from their folder row, so what belongs to a folder visibly derives from
  it; and the "+ N idle" toggle is now plain text instead of another pill, so it no
  longer masquerades as a session row.

- **Pinned folders that merely live inside another pinned folder no longer look like
  a repo.** A folder like `~` that path-contains several of your other pins (docs,
  sandbox, …) used to render every one of those as a worktree-style capsule, making
  it balloon into one dominating card and read as if it were a git repo. Those pinned
  children now show as a collapsed "N folders" hint under their parent — expand it on
  demand — with a plain indented look that's clearly distinct from a repo's worktree
  capsules.

### Fixed

- **Long session names no longer run off the edge inside a repo card.** A session
  with a very long title (or a pasted command caveat) used to blow the row out past
  the sidebar and get hard-clipped with no ellipsis, because the card's row grid grew
  to fit the text. Those rows now stay within the sidebar and truncate with an
  ellipsis like everywhere else.

- **Agent-created sessions dispatched in a burst all start now.** When an agent (or a
  mission) fired several `create_session` calls back-to-back, only one of them
  actually booted — the others returned "ok" but never became a running session
  (no terminal, no transcript), because starting a session was tied to which row was
  _selected_, and a rapid burst kept overwriting that single selection. Each new
  session now boots on its own background queue, independent of selection, so every
  dispatched session reliably starts. A background session no longer steals your
  current view either — it starts quietly while you keep working.

- **Dead "New session" rows no longer linger as "working" forever.** A session whose
  boot never produced a terminal within ~2 minutes now flips to a visible **Failed to
  start** state (red dot + badge) and drops out of the Fleet board's WORKING section,
  instead of sitting there pretending to work. Right-click the row for **Retry boot**
  (start it again) or **Dismiss** (remove it).

- **The safety downgrade now writes a permission mode current Claude Code
  advertises.** When Capy's safe mode strips `bypassPermissions` from an agent
  boot, it now rewrites it to `manual` (the mode's canonical name since Claude
  Code 2.1.x) instead of the old `default`, which today survives only as a
  hidden alias and could disappear in any release — an invalid mode makes the
  session fail to launch entirely.

- **The sidebar-collapse shortcuts now work reliably on Linux.** **Ctrl+B**
  (collapse the left sidebar) and **Ctrl+Alt+B** (collapse the right panel) were
  firing twice per press — once from the OS menu accelerator and once from the
  in-app fallback — so a toggle just flickered back to where it started. The two
  are now coalesced into a single toggle. Separately, **Ctrl+Shift+B** (switch the
  sidebar to the Fleet board) no longer also collapses the sidebar: shortcuts now
  match their modifiers exactly instead of treating a plainer chord as a match.

- **The markdown pane no longer loses an unsaved draft when the view changes.**
  Typing into a new `untitled.md` and then opening the Roadmap board (or switching
  worktrees) used to discard everything you'd typed — the pane reloaded from disk
  and a never-saved file came back empty. The edit buffer now survives any such
  unmount/remount, so your draft is right where you left it. Closing a pane with
  unsaved edits now warns first (a non-blocking prompt) instead of dropping them
  silently. Saving is still explicit — nothing is auto-written to disk.

- **An agent's "open this file" now lands in the split you're looking at.** When an
  agent opened a markdown report for you (the `open_file` verb) while you had a
  different worktree selected, the pane was created off-screen in the target
  folder's stack — it existed, but you never saw it. The viewer now attaches to the
  **currently selected worktree's** split, so the offer is visible immediately. It
  still opens in the background without stealing your keyboard focus.

- **The session/folder hover preview no longer renders off-screen.** When neither
  side of the hovered row had a full card's width of room (a narrower window), the
  preview could flip to the wrong side and render mostly outside the window, with
  no visible padding. Its position is now always clamped inside the window.

## 2026-07-06

### Added

- **Collapse the sidebars for a full-screen terminal.** Both side columns can now
  be hidden to give the whole width to the terminal. Toggle the left folder/session
  sidebar with **⌘B** (Ctrl+B on Linux/Windows) and the right helper panel with
  **⌘⌥B** (Ctrl+Alt+B), matching VS Code's primary/secondary side-bar shortcuts —
  or click the panel-toggle buttons that live in the top bar. The left toggle is
  always there; the right one appears whenever the session has split panes and
  stays put while collapsed, so a hidden panel is always one click away. Collapsing
  the right panel hides it even when panes are open, and opening a fresh pane brings
  the panel back automatically. Your choice is remembered across restarts.

- **Markdown pane now edits, creates, and can be opened by an agent.** The in-app
  markdown viewer (open a `.md`/`.markdown`/`.txt` from the topbar) grew an
  **editor**: toggle a pane between preview and edit, make your changes, and save
  explicitly with the **Save** button or **⌘/Ctrl-S** (a dot marks unsaved edits;
  a non-blocking prompt guards against discarding them on reload or navigation).
  A new **"New markdown file…"** topbar button creates a file and drops you
  straight into editing it. And agents can now **offer you a report** through the
  `open_file` MCP verb — it opens the file in a read-only viewer **in the
  background without stealing your focus**, behind a light confirm that shows the
  path (or covered by a mission grant). Reads and writes stay confined to your
  known Capy folders, only markdown files, with a size cap — nothing outside the
  known roots can be opened or written.

- **Roadmap board — a kanban over your project memory, where grooming _is_
  dispatch.** Right-click a folder → **Roadmap board** to open a wide, per-repo
  board that reads the cards in `.capy/memory/roadmap/` (1 card = 1 `.md` file) and
  lays them out in five lifecycle columns: **Backlog · Ready · In Progress · Review ·
  Done**. Drag a card between columns and Capy rewrites its `status` on disk (atomic,
  preserving every other field); a `blocked` card shows a badge, not a column. Drop a
  card into **Ready** (or hit **Dispatch**) and Capy offers to spawn an agent for it —
  showing you the generated boot prompt **verbatim** before anything launches, then
  injecting it into a fresh session and linking the card to it. The In-Progress column
  carries a WIP hint (the 4–5 simultaneous-supervision ceiling as a board rule). Two
  safety rails are baked in: an agent never has a channel to move a card (least of all
  to **Done** — that's a human-only Close after Review), and the boot prompt is
  secret-linted + capped server-side before it can be built. Auto-dispatch under a
  grant is a later slice; this one is 100% human-confirmed.

- **Remote push notifications — reach your phone.** A new **Settings → Remote
  notifications** tab lets you register push channels: an **ntfy** topic (install
  the free ntfy app, subscribe to a secret topic, paste its URL) or a **generic
  webhook** (Slack and Discord incoming webhooks work out of the box). When the
  Capy window is unfocused, the same events that fire an OS notification —
  a session needing your input, finishing, or failing — are also delivered to
  every enabled channel, including parked agent-action confirms. Comes with a
  master switch, a pause control (30 min / 1 h / 8 h), per-channel on/off,
  per-event opt-ins, and a "Send test" button. Channel tokens are stored
  locally in an owner-only file and all delivery happens from the main process.

- **Project memory (`.capy/memory/`) with MCP verbs.** A repo can now keep a shared,
  markdown project memory that every session, worktree, and branch of that repo sees —
  no more re-discovering the project from scratch or pointing boot prompts at absolute
  paths. Agents get three tools: `memory_read` (reads `hot.md` — "where we left off" —
  plus the index; gated by the same folder allowlist as `get_session`), `memory_query`
  (a server-side grep for "why did we choose X?"), and `memory_append` (records a dated
  decision or refreshes the snapshot, behind a confirm or a mission grant). Writes are
  body-only (never a card's frontmatter/status), serialized through Capy, and stamped
  with visible provenance (who/when/branch) that Capy derives — never taken from the
  agent. A worktree with no copy of the memory resolves to its main checkout
  automatically; obvious secrets are refused before anything is written. The layout
  scaffolds itself on first write and the index regenerates deterministically, so your
  files stay yours — editing or deleting them by hand never corrupts anything.

- **See a project's memory without leaving Capy.** Two new surfaces bring the memory to
  you. **Hovering a folder** in the sidebar now shows a "Where we left off" cue — the top
  of that repo's `hot.md` — so you can re-orient in about a second without a click. And a
  new **Project memory** pane (open it from a folder's right-click menu) shows the repo's
  memory in a split, with tabs for **hot**, **decisions**, and a **timeline** of session
  digests (newest first, each with its author/branch provenance). When a digest names its
  originating session, clicking it reveals and selects that session in the sidebar; if that
  session isn't loaded, it says so instead of jumping nowhere. Both read the same
  repo-shared memory (a worktree resolves to its main checkout), are cached off the sidebar
  hot path, and the pane reopens on boot like an editor tab. The timeline is empty until
  automatic session digests land — it shows an honest empty state until then.

- **Agent-control inheritance is now discovered at the friction, not hidden in Settings.**
  When an agent tries to act in a worktree of a repo you already allow (the canonical
  `.claude/worktrees/*` layout), instead of a dead-end "folder not allowed" you now get a
  contextual approval — **Always**, **Only this**, or **Deny**. _Only this_ lets agents
  work in that worktree for the rest of the app session (covering a whole fan-out without
  re-asking) and is forgotten on restart; _Always_ turns on the "Worktrees inherit agent
  control" setting and marks that worktree, so its repo's worktrees inherit from then on
  (revoke the repo to revoke them all in one go). Nothing is granted unless you click, an
  unanswered prompt still denies, and a prompt shown without the picker (e.g. one parked
  in the Approval Inbox while you were away) can only ever grant "Only this" — never the
  global setting.

- **Read markdown files in a viewer pane, without leaving Capy.** A new
  **Open markdown file…** button in the topbar (next to Split) opens a `.md`
  right in the split — rendered with the app's own typography instead of raw
  text, so an agent's report or a repo doc no longer forces a trip out to your
  editor. Headings, code blocks, tables, blockquotes and links all render;
  external links open in your browser, in-document `#anchors` scroll in place,
  and relative `.md` links browse within the pane. The pane reopens on the next
  launch, and only files inside your known Capy folders can be opened. Markdown
  is sanitized on the way in (no scripts, no inline event handlers, no remote
  images), so opening an untrusted report is safe.

- **New worktree dialog can now check out an existing branch.** A **Mode** toggle
  lets you pick **New branch** (the previous behavior — name a branch and pick a
  base) or **Existing branch**, which checks out an existing local or remote branch
  into a fresh worktree — the natural way to review a pull request. The worktree is
  named after the branch, the live preview shows the real mode (including a detached
  checkout when the branch is already open in another worktree), and setup/seed still
  run as usual. (The agent MCP verb already supported this; the UI just never did.)

- **New `stuck` session state.** A session that's working but has produced no output
  for more than 3 minutes (with no live sub-agent explaining the silence) now shows a
  distinct **hollow red dot** in the sidebar and its own **Stuck** section on the Fleet
  board — instead of silently going grey as if idle. Hover it for "Working but no output
  for a while — may need a look."

- **Supervision-load counter in the footer.** A discreet `● N` in the footer shows how
  many live sessions are working or waiting on you right now. It hides at zero; the
  tooltip notes that comfortable supervision tops out around 4–5 concurrent agents.

### Changed

- **"Open subfolder" is now a lazy tree instead of a flat dump.** Opening a
  folder's subfolder picker used to list every subfolder up to four levels deep
  at once — unusable in a real repository. It now shows only the top level,
  collapsed; click a chevron to expand a folder and load just that level on
  demand. Start typing and it switches back to the familiar flat search across
  all levels. Arrow keys walk the tree (→ expands / steps in, ← collapses /
  steps out).

- **Agents are told to batch fan-out through one approval.** The in-session Capy
  guide now explains that for a batch of actions (several worktrees and sessions at
  once), an agent should call `plan_mission` first — one approval grants the whole
  batch — instead of triggering an approval prompt per action.

- **Actions under a mission grant now report the budget left.** When an agent action
  auto-runs under a mission grant, its success acknowledgement now echoes the grant's
  remaining budget (and its id) — so a fan-out knows how many actions the mission has
  left without a separate check, and stops guessing when it's about to run out.

- **The in-session guide that tells agents what Capy can do is now kept accurate by
  contract.** Sessions run with a short doc describing Capy's capabilities (the
  Approval Inbox, MCP verbs, worktrees, and so on). A change to the agent-facing MCP
  surface must now update that doc in the same change — enforced by a CI gate, the way
  the changelog already is — so an agent won't be left unaware of a capability it
  should be using or offering you. As the first pass, agents are now told to read the
  remaining grant budget from action acknowledgements and to offer opening Markdown
  reports in Capy's viewer.

### Fixed

- **Pinned folders that live inside each other now nest in the sidebar.** If you
  pinned a folder and then pinned one of its subfolders (e.g. `~/x` and `~/x/y`)
  without them being git worktrees, both used to sit loose in a flat list. The
  child now tucks under its containing parent, one indent level in. Deeper chains
  flatten to a single level on purpose — pinning `~/x`, `~/x/y`, and `~/x/y/z`
  puts `y` and `z` both directly under `x`, never a three-deep staircase. Git
  worktrees of one repo keep grouping flat under their repo header, unchanged.

- **`capy .` now reveals the folder it opens.** Opening a folder from the terminal
  (`capy .` / `capy <path>`) pinned it to the sidebar but didn't bring it into view,
  so on a long list — or a nested subfolder — it looked like nothing happened. Capy
  now expands that folder and scrolls it into view. This happens only for the CLI
  flow; an agent pinning a folder over MCP still never moves your selection.

- **Agent-launched sessions submit their first prompt reliably.** When an agent
  created a session with an initial prompt, the prompt was pasted the instant the
  process spawned — before Claude's startup banner finished printing — so on a
  fan-out you'd sometimes see paste-escape gibberish smeared across the banner, or
  a prompt left sitting in the composer waiting for you to press Enter. Capy now
  holds the prompt until the composer is actually ready (Claude's own start signal,
  or the banner going quiet), then pastes and submits it cleanly.

- **Agent model choice is now honored at launch, not just echoed.** Asking an
  agent-created session to run a specific model (e.g. `haiku`) was acknowledged
  with that model but the session still launched on your global default — the
  requested model was dropped on the way to the spawn. The choice now reaches the
  launched session, and the acknowledgement is derived from what's actually sent so
  it can't claim a model the session didn't start with.

- **Claude config editor no longer writes values Claude Code rejects.** The
  **Terminal UI mode** setting offered "Fullscreen" and "Inline", but current
  Claude Code only accepts `default` and `fullscreen` — picking "Inline" wrote a
  value that `/doctor` flagged as invalid. The options are now **Default** and
  **Fullscreen**. Sweeping the rest of the catalog against the installed
  `claude` turned up two more stale entries, also fixed: **Default permission
  mode** dropped the removed `bypassPermissions` and gained `dontAsk`, and
  **Chat retention (days)** no longer lets you enter `0` (Claude Code requires a
  positive number).

- **Startup options: the launch `--permission-mode` choices match your installed
  Claude Code.** The Startup options form (Settings and per-folder) offered a stale
  `default` mode and was missing `manual`. It now lists exactly what `claude --help`
  accepts — **acceptEdits · auto · bypassPermissions · manual · dontAsk · plan** — so
  a launch can no longer be built with a mode Claude Code rejects. (The neutral
  "Default" pill still means "pass no flag and use Claude's own default".)

- **The sidebar dot and the Fleet board now always agree.** The same session used to
  show green **Working** on the board while its sidebar dot went grey (idle) mid-tool-call
  — two surfaces guessing activity from the same signals with opposite rules. Both now
  read one shared classifier, so a long, quiet tool call reads **Working** (not a grey
  lie), and only crosses into **Stuck** once the silence is genuinely glance-worthy.

- **An orchestrator with live sub-agents no longer looks idle.** A session whose main
  transcript is quiet while its spawned sub-agents keep working (e.g. multi-agent
  red-teaming) was listed as **Idle** on the board. A session with any live sub-agent now
  correctly counts as **Working**.

## 2026-07-05

### Fixed

- **Mission grants work now: `plan_mission` no longer rejects every call.** The
  one-approval fan-out flow (grant a bounded scope once, then create N worktrees
  and N sessions with no per-action prompts) was dead on arrival: the server
  dropped the tool's arguments before validating them, so every `plan_mission`
  call failed with `BAD_ARGS … received undefined` and the approval never
  appeared. The grant arguments now reach the gate intact, and a new seam test
  guards every MCP verb against this class of silent argument drop.

## 2026-07-04

### Added

- **Folder identity: rename, auto-label by branch, and a hover card.** Right-click
  a sidebar folder to **Rename…** its label (clear the field to reset to the folder
  name), or toggle **Use branch as name** so a worktree whose directory name differs
  from its branch shows the branch instead (a custom name always wins). Hovering a
  folder now opens a card — like the session preview — showing its branch, whether
  it's the main worktree or a linked one, its path, session count, last activity,
  and (for a git folder) its uncommitted-change count and how far it's ahead/behind
  its upstream.

- **Agent-control badge on the sidebar.** A folder you've granted MCP agent
  control now shows a small robot icon on its row (hover it for a reminder), so
  you can see at a glance where an agent is allowed to act without opening the
  right-click menu.

- **Create or open a subfolder from the folder menu.** Right-click a folder in the
  sidebar for two new actions: **New folder…** creates a subfolder inside it and
  pins it (already organized under the right repo), and **Open subfolder…** opens
  a searchable picker of the folder's subfolders (scanned a few levels deep,
  skipping `node_modules`/`.git`/`vendor`/`dist`/`target`) so you can pin a nested
  folder in two clicks instead of leaving Capy to run `capy .`.

- **Worktrees can inherit agent control (opt-in).** A new Settings → Control server
  toggle ("Worktrees inherit agent control", off by default) lets a worktree created
  in a repo you already allow — via an agent's `create_worktree` or the New worktree
  dialog, in the canonical `.claude/worktrees` layout — inherit that control instead
  of asking you to grant it again. Every create still discloses it with an opt-out
  checkbox, and revoking a repo's agent control revokes its inherited worktrees in
  one step. Off by default, it changes nothing; fail-closed as ever.

- **Sessions can know they run inside Capy.** A new Settings → General toggle
  ("Make sessions aware of Capy", on by default) injects a short, versioned
  environment doc into every Claude session's `--append-system-prompt`, so the
  session knows about the MCP verbs it can call, the footer image gallery, the
  Approval Inbox, and worktrees — and can guide you through the UI. It composes
  with (never replaces) your own append system prompt and never touches Claude's
  default system prompt. Turn it off anytime; the hint is honest about the small
  token cost (cached as system prompt).

- **Interface scale.** A new control in Settings → General zooms the whole UI —
  typography and icons together — from 80% to 150%, for comfort and
  accessibility. It applies instantly and is saved to `settings.json` (as
  `uiZoom`, next to the terminal font size), so it sticks across restarts. The
  terminal scales along with everything else; the existing Terminal → Font size
  still fine-tunes the terminal on top of that.

- **Language selector in Settings.** Settings → General now has an Interface
  section where you can pick the app language — System default, English, or
  Português (Brasil). "System default" follows your OS language; a specific choice
  is applied instantly and remembered across restarts. Find it by searching
  "language", "locale", "idioma", or "língua".

### Changed

- **Removed the Team view from the sidebar.** The sidebar's view switch is back to
  two modes — folder tree and Fleet status board. Agent-team hook plumbing (the
  footer's "N waiting for you" indicator) is untouched.

- **Contribution gates in CI.** Pull requests now fail fast on the contract slips
  that used to slip past review: a change under `src/` without a `CHANGELOG.md`
  entry (bypass with the `no-changelog` label for pure refactor/test/docs), an
  `en.json` ↔ `pt-BR.json` translation-key mismatch (reported by key name and
  file, no more cryptic type error), and unformatted code (`prettier --check`).
  CI also cancels superseded runs, caches the Electron download, and uploads the
  Playwright trace/screenshots when an e2e fails. See `CONTRIBUTING.md`.

### Fixed

- **A newly pinned worktree now groups under its repo right away.** Pinning a
  folder that's a worktree of an already-listed repo used to leave it as a loose
  top-level row until Claude wrote a session under it; the sidebar now reads its
  git branch and repo at pin time (and backfills folders pinned before this
  change on next load), so it collapses under the shared repo group immediately.

- **Startup options now stack instead of silently dropping.** When both a global
  and a per-folder (or per-session) **Append system prompt** or **Pre-prompt** were
  set, the lower scope used to overwrite the higher one — your global instructions
  vanished the moment a folder set its own. They now **accumulate** (global text
  kept, the more specific text added after it), and the **Extra directories**,
  **Allowed/Disallowed tools**, and **MCP config** lists **merge** across scopes
  instead of replacing. Scalar options (model, effort, permission mode, flags) still
  override as before. The Startup form shows a note on these fields so the additive
  behaviour is clear.

- **"(inherited)" hints stay correct and live.** The Startup dialogs now read the
  inherited values from a single source (the main process) so the per-folder and
  per-session dialogs can't drift apart, and the hints update on the spot when the
  underlying config changes while a dialog is open.

- **New worktree dialog no longer jumps around.** The Target/Base/Mode preview
  box is now always visible (with neutral placeholders before you type), so
  typing the branch no longer materializes the box and pushes the footer down.

- **Base ref is now a picker, not free text.** The New worktree dialog lists the
  repo's local and remote branches in a dropdown (grouped Local/Remote), so you
  can pick the base to branch from instead of typing its name from memory.

- **Settings no longer resizes when you switch tabs or search.** The dialog now
  has a fixed size derived from the window, so moving between General, Usage
  history, and Interceptor — or searching with no results — keeps it steady
  instead of collapsing or growing mid-screen.

- **Switching theme now repaints split and helper terminals too.** An already-open
  terminal in the right-side split kept its old palette when you changed theme;
  now every live terminal recolours on the spot, and one that was off-screen
  during the switch picks up the new palette when you return to it.

- **The footer now fills in right away for a new session.** Starting a fresh
  session left the footer blank until the first turn; it now shows the model,
  context, and cost within seconds of launch by matching the session to its
  telemetry by folder, before the session is written to disk.

- **Clicking a repo group header now collapses the whole group.** For a repo with
  several worktrees, clicking the group header used to expand or collapse each
  inner folder's session list instead of hiding the group; it now folds the whole
  group away behind its header, leaving each folder's own expanded/collapsed state
  untouched for when you reopen it.

- **Agent-launched sessions now honour the requested model.** When an agent starts
  a session through the control server and asks for a specific model or effort,
  Capy applies it — including when the request arrives as a JSON string — and the
  reply now echoes which model and effort will actually launch, so the agent can
  confirm it took instead of silently getting your global default. A malformed
  override (wrong shape or a disallowed field) is now refused with a clear,
  actionable error rather than being dropped in silence.

- **An agent's initial prompt now submits on its own.** A session launched by an
  agent with an initial prompt used to type the prompt into Claude's input box
  but wait for a human to press Enter — with several worktrees, that was one Enter
  each, defeating the hands-off flow. Capy now waits for the pasted prompt to
  settle and submits it automatically (with a safety retry), so large multi-line
  prompts go through even on a busy machine.

- **New worktrees now branch from the folder you point at.** Creating a worktree
  through the control server used to branch from the main checkout's HEAD even
  when you pointed it at a different worktree, so stacking a new branch on top of
  in-progress work silently started from the wrong commit. It now cuts from the
  passed folder's own tip, and the reply echoes the base and branch it created so
  an agent can confirm where the worktree came from.

## 2026-07-03

### Added

- **Open a folder from the terminal.** `capy .` (or `capy <path>`) opens and pins
  that folder in the sidebar, like `code .`. If Capy is already running it pins
  into the existing window and focuses it instead of launching a second one.

- **Usage history was rebuilt to read at a glance.** The tab now opens with four
  headline numbers (last 30 days) — times near the 5h cap, peak 5h (+7d), your
  busiest time of week, and peak cost/day — followed by a live "right now" strip,
  the trajectory charts, the plan-fit calculator, a "when you use it" heatmap, and
  the chat.

- **A live "right now" strip.** Bridges the footer telemetry into the history:
  your current 5h window, when it resets, and — at your current pace — roughly
  where it lands by reset.

- **The 24h trajectory is a live line, not bars.** The 5h/7d charts draw the
  sawtooth of each reset as a filled area; daily views stay as bars.

- **Plan-fit shows the distribution, not just percentiles.** Every 5h window's
  peak is a dot — one row as observed, one projected onto the compared plan —
  against an 80%/100% axis, so "how many would blow past the limit" is something
  you see, not read out of a table.

- **A "when you use it" heatmap.** Weekday × hour of your average 5h usage over
  the last four weeks — spot your heavy blocks and schedule around resets.

- **Suggested questions in the usage chat.** One-tap chips ("When do I use it
  most?", "Would Max 5× be enough?") instead of a blank field.

- **The trajectory charts are now readable without a legend.** Each shows its
  current value in the title ("today 66%"), labels the peak and latest bars with
  their value, draws reference lines at 80% and 100% on the rate-limit charts,
  gives every bar a hover tooltip (day · value), and labels the day axis — so you
  can tell which bar is which day and what it's worth.

- **The plan-fit calculator now answers in plain words.** Under the verdict, a
  one-sentence read reports the number people actually ask about — "N of your M
  5h windows would have blown past the limit" — plus the projected p95, and the
  table gains an **exceed** column. A new **"Smallest plan that fits"**
  recommendation scans every tier deterministically and names the cheapest one
  your observed peaks fit into.

- **The calculator has a recency scope** (30d / 60d / 90d / all, default 60d) —
  months-old usage no longer weighs the same as last week's when judging whether
  a plan fits you today.

- **Reuse a session's context elsewhere without hunting the JSONL.** The session
  right-click menu has a new **Copy context digest** — it copies a portable
  markdown block (folder · branch · summary · first prompt · the last few turns)
  you can paste straight into a fresh session, a doc, or an issue.

- **Capy surfaces sessions you forgot.** A session that's waiting on you and you
  haven't looked at in ~10 minutes rises into a "Return here" zone at the top of
  the sidebar — click to jump back, or dismiss to clear it. The zone stays
  invisible until there's actually something to return to.

- **Capy auto-blocks obviously-catastrophic commands (Sentinel).** In an
  intercepted folder (hook responder active), a small, conservative set of
  clearly-destructive shell commands — `rm -rf /` or `~`, `dd` onto a raw disk,
  `mkfs`/`wipefs`, a fork bomb, `chmod 777 /`, force-push to `main`/`master`,
  `curl … | sh` — are auto-denied before they run. When it blocks one, a red
  toast + OS attention tells you what was stopped and why (never silent), and it's
  logged in the Approval Inbox's **Would-have** tab. It's deny-only and
  deliberately conservative: it never allows anything, and a false positive just
  costs a retry, never data loss (in shadow mode it only previews what it would
  have blocked).

- **Agents can choose the model for a session they start.** The `create_session`
  MCP tool now takes an optional `model` / `effort` (capacity knobs only — never a
  permission flag), so a mission can spawn, say, a cheap Haiku session in a fresh
  worktree. The choice is shown in the approval disclosure you already see (which
  previously named a model the tool couldn't actually accept).

- **Grant an agent a bounded "mission" — approve once, not every action.** With a
  single approval an agent can now run a set of actions (create worktrees, start
  sessions, spawn terminals) in named folders without asking you each time — capped
  by a budget (a max number of actions) and a timer (a TTL), with every action still
  logged. See every running mission in Settings → Control server (MCP) → **Active
  missions** (goal, folders, verbs, a budget meter, and the minutes left) and, at a
  glance, in a compact strip atop the Approval Inbox. Revoke any mission in one click
  from either place; it dims to `expired`/`revoked` the moment its budget or timer
  runs out. Anything outside the mission's folders or verbs still parks in the
  Approval Inbox for a per-action Allow/Deny.

- **Turn the Approval Inbox on for trusted folders, one at a time.** The
  interceptor can now actually hold tool calls for you — but only where you say so.
  Flip the hook responder to **active** in Settings and a trust ramp appears: switch
  on the folders you trust one at a time (or flip **Trust all folders** for the whole
  fleet), and every other folder keeps quietly logging instead of blocking. Before
  you commit, open the Approval Inbox's new **Would-have** tab (or right-click a
  folder → **Intercept tool calls here**) to preview, in a shadow log, exactly what
  it would have held — so going live is a calm, reversible step, never an
  all-or-nothing switch.

- **Agent confirms no longer die on a 30-second timeout.** A privileged MCP
  action that needs your sign-off used to auto-deny after 30s — so anything you
  weren't watching failed silently. Now, if you're away, the request waits (up to
  30 min) and the agent gets a pending handle it can poll via the new
  `get_approval` tool; the action runs only when you actually Allow. Still fails
  closed on a genuine no-answer (quit / no window).

- **Approve an agent's action from the Approval Inbox when you get back.** When
  you're away, an agent's confirm no longer flashes a modal you'll miss — it parks
  in the Approval Inbox with a chime and an OS notification (clicking it opens the
  Inbox), and it counts toward the inbox badge and the window title. Each parked row
  is quiet by default; expand it to review the full disclosure — the prompt, the
  requested flags, and the exact `sh -c` commands — and only then Allow or Deny. So
  you always see the commands before approving, and the request waits for you instead
  of dying on a timer. (The security chime and attention always fire, even if you've
  muted session notifications.)

- **`list_worktrees` now reflects real git, not a stale registry.** The MCP read
  is derived live from `git worktree list` per known repo — each worktree's branch,
  short HEAD, whether it's agent-controllable, and whether it has uncommitted
  changes — optionally scoped to one folder, instead of echoing the fleet board.

- **`get_fleet` returns a bounded, filterable board.** Agents no longer get the
  whole fleet as one giant blob — the snapshot is capped to the most-recent
  sessions by default (and says when it truncated), with optional `activeOnly`,
  `sinceMinutes`, and `limit` filters to focus on what matters.

- **`create_worktree` can check out an existing branch (not just create one).** The
  MCP verb takes an optional `ref` — an existing local or remote branch (or
  commit-ish) to check out into the new worktree, instead of always branching from
  `from:`. If that branch is already checked out in another worktree, it detaches
  at its commit instead of failing. This unblocks per-PR fan-out (one worktree per
  existing PR branch); the operator's confirm shows exactly which ref is checked out.

- **Control-server denials now tell the agent how to proceed.** When an MCP tool
  call is refused (folder not agent-allowed, path outside known repos, server
  off), the error now carries a plain-language explanation and concrete next
  steps instead of a bare code — so an agent stops retrying blindly and asks you
  for exactly the right grant.

- **The footer tells you when a teammate is waiting on you.** When a team session
  has blocked teammates, a small amber "N waiting on you" indicator appears in the
  status bar, so the team view answers "who needs me?" at a glance instead of only
  showing structure.

- **Create a git worktree from the folder menu.** Right-clicking a git folder now
  offers a **New worktree…** action that opens a dialog where you name the branch
  and (optionally) a base ref. Before anything runs, Capy previews the exact plan —
  the target folder, resolved base, whether it's a new branch or a delegated
  create, which files get seeded, and the setup commands that will run — with live
  per-stage progress while it builds. If it can't proceed (branch already checked
  out, target exists, no commits yet…) it tells you up front instead of failing
  halfway.

- **Remove a git worktree from the folder menu.** Right-clicking a linked
  worktree folder now offers a red **Remove worktree** action that opens a confirm
  dialog. You can optionally delete its branch too. If the worktree has
  uncommitted changes or unpushed commits, removal is blocked until you turn on a
  **Force** toggle that spells out that the work will be discarded — so nothing is
  thrown away by accident. The main worktree (the repo itself) is never offered
  for removal.

### Changed

- **Settings has a searchable side nav.** The Settings tabs moved from a row
  across the top to a vertical list down the left, with a search box on top that
  filters the list as you type — search by a tab's name or by what it holds
  ("sound", "font", "theme", "model", "endpoint"…) to jump straight to it.

- **Settings search finds individual settings, not just tabs.** Type "font",
  "sound", "trust", or "theme" and the search now lists the actual setting (with
  the tab it lives on); clicking it opens that tab, scrolls the setting into
  view, and briefly highlights it.

- **The hook responder (interceptor) has its own Settings tab.** The
  off/shadow/active mode selector and the per-folder trust ramp moved out of the
  crowded General tab into a dedicated **Interceptor** tab. The Session-state
  hooks switch stays under General → Integrations.

- **The cost chart is labeled "Cost / day (peak)"** — it reports the day's peak
  running fleet total (real per-day spend is coming with the JSONL cost engine).

- **The scary "N windows were only partly observed" warning is gone**, replaced
  by a compact coverage note inside the calculator ("X of Y windows in scope
  fully observed") that no longer grows forever.

### Fixed

- **"Reveal in folder" in the Pasted-images gallery** now reveals the actual image
  file in its cache folder — it previously opened Capy's settings folder instead.

- **Usage-history charts show their real colors again.** The trajectory bars were
  silently rendering black — the threshold palette (green under 80%, amber
  80–95%, red at 95%+) never applied because SVG bars ignore background-color
  classes. They now paint via SVG fills.

- **The "24h" trajectory really is the last 24 hours.** It used to show the last
  600 samples regardless of age, which could stretch over weeks of sparse usage.

- **Days in usage history follow your local timezone.** Daily rollups were cut at
  UTC midnight, so evening work (UTC−3) leaked into the next day's bar.

## 2026-07-02

### Added

- **Agents can pin an existing folder into your sidebar.** With the MCP control
  server enabled, an agent can call `adopt_folder` to bring an existing directory
  into Capy (so its sessions show up) — it needs your one-click approval like any
  other agent action, creates/changes nothing on disk, and the folder still isn't
  agent-actionable until you grant it separately.

### Changed

- **The control server's safety model is now solely "every agent action asks
  you."** The MCP tool-call gate carried never-enforced per-resource concurrency
  limits and a rate cap that never actually ran (the server fed them empty state),
  so they bounded nothing. They've been removed; the real bound is unchanged —
  every agent mutation (create a session, spawn a terminal, create a worktree)
  still requires your explicit confirmation, and the separate teammate-spawn cap
  (the one path that runs without a per-action prompt) is untouched.

- **The "create worktree" approval now shows the exact setup commands that will
  run.** When an agent asks to create a git worktree, the repo's `WORKTREE.md` can
  run setup commands in a shell. The Allow/Deny confirm now discloses those
  commands verbatim (with a warning that they run with your full access), so you're
  approving what you can actually see — not a blank "create a worktree". The
  security policy documents this as a trust boundary.

- **The iTerm2/teammate bridge only hosts the `claude` CLI now.** When you let a
  session host agent-teams as native panes, the bridge would run whatever binary
  the incoming request named. It now accepts only the `claude` launcher (or its
  versioned binary) and requires a well-formed teammate argument list, so a
  malformed or hostile request can't get an arbitrary program to run on your
  machine. Legitimate teammate hosting is unaffected.

- **Hardened a few more security boundaries (mostly invisible).** Endpoint auth
  tokens are now written owner-only (`0600`) instead of world-readable; the two
  local helper servers (hook bridge, iTerm2/teammate bridge) now use the same
  constant-time token check and loopback Origin/Host guard as the control
  server; and the plan-usage poller resolves the `claude` binary explicitly and
  scrubs its environment (fixing a "usage unavailable" case on macOS Dock
  launch). Worktree setup commands from a `WORKTREE.md` now shell-quote the repo
  name and base ref so an oddly-named directory can't inject a command.

### Fixed

- **Your settings carry over from the pre-rebrand build.** The app's config
  directory moved when it was renamed from its old identity to Capy, which would
  have silently reset your theme, pinned folders, sort, and other preferences on
  first launch. Capy now migrates the old config into the new location once, on
  first boot — only into a fresh install, never overwriting anything, and never
  for throwaway/isolated instances.

- **The control server writes its audit log far less aggressively.** It used to
  rewrite the entire audit file on every single agent tool call; it now coalesces
  bursts into one write (with a final flush when the server stops), so a chatty
  agent no longer thrashes the disk on the request path.

- **Hosting Claude teammates as native panes no longer jams after a while.** When
  you let a session host agent-teams as panes, the teammate limit counted every
  pane ever opened instead of the ones still open — so after enough came and went
  it would refuse new teammates permanently. The limit now tracks only live panes
  and frees a slot as soon as a pane closes.

- **The selected session row uses your theme's accent color.** It was hardcoded
  to the default terracotta, so on other themes the highlight was the wrong color;
  it now follows the active theme.

- **Keyboard nav in the command palette and dialogs no longer leaks to the
  sidebar.** Arrow keys and Enter in the ⌘K palette (or an open dialog/menu) used
  to also move the hidden sidebar cursor — so Enter could select a background
  session and swap the terminal underneath you. Overlays now capture the keyboard
  exclusively, and arrow/Enter no longer drive the sidebar while you're typing in
  a text field or renaming a session inline.

- **The live one-line "pulse" describes the work, not the transcript.** The
  summary prompt now explicitly forbids meta-narration ("I see a message…", "the
  transcript shows…", mentioning the log or its language) and asks for a concrete
  present-continuous action, so the pulse reads like "refactoring the auth guard"
  instead of commentary about the text it was given.

- **A split/helper pane opened right as you switch folders no longer disappears.**
  A rare race where loading a folder's saved pane layout could overwrite a pane
  that was just created is closed.

- **Plan-usage history honors your opt-out reliably at startup.** A boot-time race
  could let a sample get written (and a rate-limit window reconcile against empty
  state) before the setting finished loading; the load is now single-flight and
  its on-disk state is written atomically.

- **Creating a New session no longer leaves a duplicate row in more cases.** The
  earlier fix covered the common dash-folder case; this closes the structural
  remainder — when the folder can't be matched by its slug (path drift, an
  adopted worktree, a not-yet-loaded folder), the placeholder is now reliably
  collapsed into the real session by its id instead of surviving next to it. One
  session = one row.

- **A session's status no longer briefly reverts when the sidebar refreshes.** If
  a session changed state (e.g. finished working, got a new one-line pulse, or
  auto-named itself) at the same moment a background sidebar rescan was in flight,
  the rescan could overwrite it with the older value. The rescan now reads the
  current live state, so the newest status sticks.

- **Session activity is read more reliably from disk.** Rapid writes could make
  the file watcher emit the same transcript lines twice (double-triggering
  auto-name / live-pulse and inflating counts); per-file reads are now serialized
  so each line is seen exactly once. And after a `/compact` rewrites a session's
  history, the watcher no longer replays the entire transcript as if it were new
  activity — it re-syncs quietly and only surfaces genuinely new lines afterward.

- **Opening and closing sessions repeatedly no longer slowly leaks memory.**
  Clearing the terminal view and coming back (⌘W then reselecting, or switching
  between a cloud and a local session) used to leave an orphaned terminal and a
  duplicate output subscription behind each time, which compounded over a long
  session. The terminal cache is now a true singleton, so returning re-attaches
  the exact same live terminal — no orphans, no double-rendering, scrollback
  intact, and the session's process is never disturbed.

- **A closed or finished session no longer reports "working" forever.** The live
  status shared with an agent fleet (and the sidebar dot) is now reconciled with
  whether the session's process is actually alive: when you close or a session
  exits, its state is cleared, so the fleet stops showing a dead session as busy.
  And a just-started session now shows its real state the moment it lands on disk,
  instead of staying blank until its next action — including raising the "needs
  you" ping if it blocked while starting up. (No time-based guessing: a genuinely
  long build still reads as working, and a 20-minute blocked session stays blocked.)

- **The welcome screen's "Add folder" button now works, and you can drop a
  folder onto it.** On first run (no folders yet) the primary button was inert
  and the "drag a folder here" hint did nothing. The button now opens the
  Add-folder dialog, and dropping a directory anywhere on the welcome screen
  pins it — the same as dropping onto the sidebar.

- **Rename from a session's right-click menu now works.** Choosing **Rename**
  in a session's context menu now selects that session and focuses its title
  for inline editing — the same thing the rename shortcut does. Previously the
  menu item did nothing.

## 2026-06-30

### Added

- **Pasted-images gallery — see (and reuse) the screenshots you pasted into a
  session.** When a session has pasted images, a new `🖼` pill appears in the
  footer; click it for a grid of those screenshots, newest first. Each one has
  **Open** (system viewer), **Reveal in folder**, **Copy** (to the clipboard),
  and **Re-attach** — which drops the image's path back into the running session
  so Claude picks it up as `[Image #N]` again, no re-screenshotting. It's a
  read-only window over Claude Code's live image cache: the pill hides when a
  session has none, appears as you paste (no tab switch needed), and nothing is
  copied or kept (the cache is cleared when the session is pruned).

## 2026-06-29

### Added

- **Live status for any terminal agent, not just Claude Code.** Run `codex`,
  `aider`, or another CLI agent in a folder terminal and Capy now lights the same
  status dots you already get for Claude sessions — **amber when it needs you**
  (a `(y/N)`-style approval prompt), **green while it's working**, idle
  otherwise. Capy reads the bottom of the terminal and matches it against a
  per-agent manifest, so a glance at the sidebar tells you which agents are
  blocked on you — across any agent, not only the ones that support hooks.

- **Tunable detectors.** The built-in agent manifests (codex, aider) can be
  overridden or extended by dropping a `<agent>.json` file in
  `~/.claude/detectors/`; it hot-reloads with no restart. Claude Code sessions
  are unchanged — they stay hook-driven and are never screen-scraped, so their
  state remains exactly as precise as before.

- **Terminal agents in the fleet.** If you turn on the Control server (MCP),
  your folder terminals running a recognized agent now appear in the fleet an
  agent can see — with their live state, the same redaction (folder alias only,
  never a transcript), and the same per-folder allowlist gating as your Claude
  sessions. So "wait until something needs me" works across any agent, not just
  Claude.

## 2026-06-26

### Added

- **Capy control server (MCP) — let a Claude agent see and drive your fleet.**
  A new **Control server (MCP)** tab in Settings turns on a local server that an
  agent (a Claude session, today; the cloud later) can connect to over the
  loopback only. With it on, the agent can **see** your fleet (sessions,
  worktrees — paths and transcripts redacted) and **act**: create a new session,
  spawn a split terminal, or create a git worktree that shows up in your sidebar
  on its own, grouped under its repo. **Off by default**, and designed so an
  agent can never act behind your back — see the two entries below. This is the
  foundation for "Claude managing Claudes": the agent's tool calls become real
  Capy actions instead of fragile keystrokes.

- **Per-folder agent control — a folder is off-limits to an agent until you opt
  it in.** A new **Allow agent control** toggle in a folder's right-click menu
  is the gate: an agent's create/spawn tools are refused for any folder you
  haven't explicitly allowed, and reading a folder's transcript is gated the
  same way. Nothing is allowed by default. The same opt-in is also editable as a
  per-folder allowlist in the new Settings tab.

- **Agent action confirms — every agent action is held for your Allow/Deny and
  shows you exactly what it will do.** When an allowed agent asks to create a
  session, spawn a terminal, or create a worktree, Capy holds it in a fleet-wide
  confirm that **discloses the effective prompt (verbatim), the permission mode,
  and any non-default flags** before you decide — approving something you can't
  see isn't a control. It **auto-denies** if you don't respond, so an agent can
  never act by waiting you out, and there is no "skip confirm" mode. Agent-spawned
  sessions also can't inherit a skip-permissions posture or recursively spawn
  their own agents. Every gated call is recorded in a read-only audit log.

- **Conductor skill — turn a session into a fleet orchestrator.** With the control
  server on, any Capy session already has the `capy` tools; the bundled
  **capy-conductor** skill gives it the playbook to read your fleet and set up work
  across folders/worktrees on your behalf (each action still held for your Allow).
  "Claude managing Claudes," gated by the same per-folder + per-action consent.

- **Team board — see a Claude agent-team at a glance.** A third sidebar view
  (next to Folders and Board) groups the fleet by **agent-team**: each team's
  members shown as cards with a live state dot (working / idle / blocked), the
  agent type and model, and a task rollup. It's **observe-only** — read straight
  from `~/.claude/teams` on disk (paths and prompts redacted), so it works for
  any team whether or not Capy hosts it.

- **Remote control — reach a session from your phone.** A **Remote control**
  toggle in a session's right-click menu relaunches it with Claude Code's
  Remote Control bridge (the phone/QR pairing). Before it turns on, Capy
  discloses the trust model plainly: the chat and tool results can be pulled
  off your device, but **actions still need the Allow at your desk** — Capy's
  control server never leaves your machine.

- **Host agent teams in Capy — teammates as native split panes (experimental).**
  Claude Code's agent-teams can spawn "teammates," but the split-pane view only
  works in iTerm2 or tmux. A new **Host agent teams in Capy** toggle in a
  session's right-click menu lets Capy host them itself, cross-platform: flip it
  on, and when that lead spawns teammates they dock as **native Capy panes** —
  full-width horizontal split strips, no iTerm2, no tmux. Per-session opt-in;
  hosted teammates run gated (no
  Capy control server, permission-downgraded) and can't recursively host their
  own. Capy fills the cross-platform gap by speaking iTerm2's pane protocol.

### Changed

- **"Capy" everywhere in the UI.** The last user-visible "om2tab" mentions — the
  statusline-conflict warning and the Hook responder description/hint — now read
  **Capy**.

- **Hardened the app's security boundary.** Mostly invisible changes that reduce
  risk: the "this folder no longer exists" terminal notice no longer runs your
  folder path through a shell (closing a command-injection vector when you open a
  session whose directory was renamed or deleted); Capy's own settings are
  written only inside its data directory; links you click in the terminal open
  only with `http`/`https`/`mailto`; and the main window can no longer be
  navigated away from the app UI.

### Fixed

- **Hosting a teammate could fail with "An object could not be cloned."** When a
  lead spawned a teammate, the pane sometimes never started. The spawn now sends
  a plain snapshot of the teammate's launch spec across the process boundary, so
  hosted teammates start reliably.

- **Split panes no longer render blank after you switch away and back.** A
  helper/teammate pane that was detached and re-attached (switching sessions, or
  a hot reload) could come back blank; it now forces a repaint on re-attach.

- **"Host agent teams" and "Remote control" no longer get silently turned off.**
  Toggling either flag could be undone when the folder was rescanned in the
  background; the per-session flags now survive a rescan.

- **A hosted lead keeps its full PATH.** Hosting teammates no longer strips
  shared system directories (e.g. `/usr/bin`) from the lead's PATH, so ordinary
  commands inside that session keep working.

- **No more truncated `~/.claude/settings.json`.** When Capy removes its own hook
  and statusLine entries on exit, it now writes atomically and keeps a backup, so
  force-quitting mid-write can't corrupt the file it shares with Claude Code.

- **The app survives an unexpected background error.** An uncaught exception no
  longer takes down every running session — it's logged and the window stays up.

## 2026-06-25

### Added

- **Restart session — pick up a new skill, MCP server, or settings change
  without losing the conversation.** A new **Restart session** item in a
  session's right-click menu kills its running `claude` and relaunches it with
  `claude --resume`, so it re-reads everything Claude only loads at startup (a
  skill you just installed, an edited `settings.json`, a new MCP server). The
  conversation is preserved — it resumes from the transcript on disk — so it's
  safe and needs no confirmation; a toast confirms it took effect. The item only
  shows for sessions that are actually running (nothing to restart otherwise).

- **Approval Inbox — allow or deny a tool call from one place, without hunting
  for the tab.** When the **Hook responder** is set to **Active**, a tool call
  Claude is about to run is held briefly and surfaced in a fleet-wide **"Needs
  you"** overlay (a new `inbox` button in the Topbar — with a count badge when
  something's waiting — plus **⌘⇧A** and a command-palette action). Each row
  shows the exact call (`Bash(rm -rf build)`, `Edit(.env)`, an MCP tool…), its
  folder, and the session; **Allow** / **Deny** answer it and Claude continues —
  no tab switch. Click the row body instead to jump to that session. It's a
  fast-path while you're watching: an approval you don't answer within a few
  seconds falls through and Claude prompts in its own terminal as usual, so a
  session is never blocked. Answering in the terminal (or the session moving on)
  clears the row automatically. Requires the session-state hooks to be on and the
  responder in Active (both default off/observe) — the empirically-verified
  foundation for the upcoming per-folder firewall and auto-approve rules.

- **Hook responder — the groundwork for Capy answering Claude Code hooks.** Until
  now the session-state hooks were a strict observer: Capy could _see_ a tool call
  or a permission prompt but never act on it. A new **Settings → Integrations →
  "Hook responder"** control adds an **off / shadow / active** mode (it's disabled
  until the session-state hooks are on, since there's nothing to answer otherwise).
  **Shadow** (the default) computes and logs what Capy _would_ decide but never
  changes the session — a safe preview. **Active** lets Capy answer a hook with a
  decision (allow/deny a tool call, inject context). It's built to fail safe: a
  hard internal deadline well under Claude Code's hook timeout means a slow or
  buggy rule can never freeze a session — it just falls through to "no decision."
  On its own this control does nothing yet (no rules ship with it); it's the
  foundation upcoming features (an approval inbox, a per-folder firewall,
  auto-approve trust rules) build on.

- **Open a plain terminal on any folder.** Right-click a folder and pick "New
  terminal" to launch a shell bound to that folder's directory — for git, builds,
  creating worktrees, or anything else — separate from Claude sessions. Terminals
  appear in a "Terminals" group under the folder (you can open several), each with
  a close (✕) button, and they keep running in the background when you switch away
  just like sessions do. They're reachable by the sidebar's arrow-key navigation
  (↑/↓ to land on one, Enter to open it), not just the mouse.

- **Copy a session's identifiers from the right-click menu.** Right-click any
  session and pick "Copy session ID", "Copy transcript path", or "Copy --resume
  command" to put its session ID, its transcript path on disk, or a ready-to-paste
  `claude --resume <id>` command on your clipboard.

- **The terminal can now display inline images.** Tools that emit iTerm2 imgcat
  (OSC 1337 `File=`) or Sixel graphics — a generated diff, plot, chart, or
  diagram — render as a real image inline instead of a wall of escape codes, in
  both the main session terminal and split helper panes.

### Changed

- **Older / archived / new-session actions moved onto the folder row.** Instead of
  three rows at the bottom of an expanded folder ("Show N older sessions", "Show N
  archived", "+ New session"), the folder row now carries a compact inline cluster
  on its right — a clock + count to peek older sessions, an archive box + count for
  archived, and a + for a new session — so the actions are reachable without
  expanding the folder. Each has a tooltip, and the count you're currently peeking
  is highlighted. This replaces the folder's plain session-count number.

- **Toasts with an action are clickable anywhere on the card.** A toast that
  offers an action (like "Session completed → Open") is now one big hit target
  instead of just the small link, and keyboard users can focus the card and press
  Enter or Space. Toasts without an action stay passive.

- **Settings → Claude config: Save and Discard moved into the dialog footer**
  next to Close, so unsaved edits are obvious and the actions are where you
  expect them, instead of buried below the advanced raw editor.

- **Settings controls are consistent and legible in every theme.** Every on/off
  setting is now the same **switch** (a filled track when on, empty when off), so
  the state reads at a glance without depending on a subtle colour difference —
  previously some screens used a faint outlined "Enabled/Disabled" pill that all
  but vanished in low-contrast themes, and one screen used a different switch
  entirely. "Pick one of N" settings (sort order, model, effort, permission mode,
  retention…) are now one shared button group, and the plain HTML dropdowns on the
  Claude config tab (permission mode, terminal UI mode) and elsewhere became those
  same buttons. The description text under each setting moved up one step on the
  contrast scale across the **whole** app, fixing help copy that was nearly
  unreadable in themes like Tokyo Night and Dracula. Under the hood these are now
  three shared components, so the look can never drift between screens again.

- **Session notifications now follow your focus.** When the Capy window is
  focused you get a quiet in-app **toast** (bottom-right) when a session needs
  you, finishes a turn, or fails — with an **Open** button that jumps straight to
  that session. When the window is **not** focused, you get a native **OS
  notification** instead, to pull you back. Previously the notification for the
  session you had selected while focused was simply swallowed — so a turn ending
  right in front of you gave no signal at all.

- **The chime no longer beeps for the session you're staring at.** The
  attention sound still plays for background sessions (and whenever the window is
  unfocused), but the session that's selected _and_ in front of you gets a silent
  toast — no beep on every turn. Background sessions, which is what you actually
  need to be pulled toward, still chime.

### Fixed

- **Shift+Enter inside the terminal no longer steals focus to another session.**
  Pressing Shift+Enter to insert a soft newline while composing a multi-line
  prompt could jump focus out of the chat and switch to whatever session the
  sidebar's keyboard cursor was on. The keystroke was leaking past the terminal
  to the app-wide Enter shortcut; it's now fully consumed by the terminal, so
  Shift+Enter only adds a newline.

- **Creating a New session no longer leaves a duplicate, stuck "New session"
  placeholder.** In a brand-new folder whose path contains a dash (for example a
  `TASK-0240-build-footer` worktree), the placeholder now correctly becomes the
  real session once it lands on disk, instead of sticking around next to it as a
  second row wired to the same conversation (so `/clear` no longer hit both). As
  a side effect, the stuck placeholder no longer blocks clicking "New session"
  again. A background refresh can also no longer briefly resurrect a placeholder
  you just closed.

- **Switching sessions no longer leaves the terminal blank or half-rendered.**
  Re-attaching a cached terminal now forces a full repaint on attach instead of
  waiting for your next keystroke, so the transcript shows immediately.

- **Split terminal / shell sessions failed to spawn on Windows.** The shell PTY
  fell back to `/bin/bash`, which doesn't exist on Windows (`File not found`). It
  now uses the platform's shell (`%ComSpec%`, else PowerShell) on Windows and
  `$SHELL`/bash elsewhere.

- **Claude sessions on Windows dropped you into `cmd.exe` instead of Claude.**
  The CLI was resolved to the npm `claude.cmd`/extension-less shim; launching a
  shim through ConPTY lands in an interactive `cmd.exe`, so the session rendered
  but wouldn't take input. Resolution now targets the real `claude.exe` shipped
  in the package's `bin/` (and probes Windows install locations), so sessions
  spawn the actual Claude TUI.

- **The "original directory is gone" notice is now cross-platform.** It hard-coded
  `/bin/sh` + `printf`; on Windows it now renders via PowerShell.

- **Worktree grouping no longer breaks on Windows.** The slug-based `repoId`
  fallback used `path.join`, which rewrites paths to `\` on Windows and so didn't
  match the forward-slash `repoId`s used elsewhere; it now preserves the path
  convention and matches either separator.

## 2026-06-23

### Added

- **Open the active session's folder straight from the Topbar.** Two new icon
  buttons next to the split/Terminal button reveal the selected session's folder
  in your OS file manager ("Open folder") or open it in VS Code ("Open in VS
  Code"). If the `code` CLI isn't on your PATH, the VS Code button is a quiet
  no-op rather than an error.

- **New "Fleet status board" view groups every session by what it's doing, not
  by folder.** Toggle it from the new button in the sidebar header (or ⌘⇧B, or
  the command palette) to see your whole fleet sorted into urgency buckets —
  **Needs input**, **Errored**, **Working**, **Idle**, **Done** — so "what needs
  me right now?" is one glance instead of a hunt across folders. Each card shows
  the session, its folder, a live one-line summary (the Haiku pulse or the last
  terminal line), and per-state detail: the failure reason with reset countdown
  for errored sessions, how long a session has been blocked, or its context %.
  The folder view stays the default and is unchanged; the plan-usage panel and
  footer remain in both views.

- **A new Settings → Claude config tab edits `~/.claude/settings.json` from a
  form.** Known options (model, chat retention, the co-authored-by trailer,
  default permission mode, TUI mode) render as toggles, selects, and inputs with
  a "Set vs. default" marker and a docs link, instead of hand-editing JSON. Keys
  Capy doesn't recognise — and the `hooks`/`statusLine` it manages — are shown
  read-only and preserved untouched when you save. Edits target the global file
  only. Saving writes a one-key diff, never a whole-file reserialize.

- **Run a session against a local model as an Anthropic-API fallback.** A new
  **Settings → Endpoints** tab lets you register custom Anthropic-compatible
  endpoints (e.g. a local model in LM Studio at `http://127.0.0.1:1234`). Pick one
  as the **Provider** in the global Startup options, a folder's startup dialog, or
  a New session dialog — the cascade is the same global → folder → session as every
  other launch option. A session pointed at a custom endpoint doesn't touch the
  Anthropic API at all, which makes it a real fallback when the API is down. When a
  provider other than Anthropic is active, the Model field becomes free-text (the
  opus/sonnet/haiku aliases don't map to a local id) and the Topbar shows a badge
  with the endpoint name so there's no silent quality downgrade — a local model is
  a resilience play, not a match for Opus.

- **Capy now shows the Claude service status, so you can tell "is it me or
  Anthropic?" at a glance.** A calm health dot sits in the footer (green when
  operational, amber when degraded, red on an outage, grey when offline). Click
  it for a panel with per-component health, any active incidents, scheduled
  maintenance, and a link to the full status history. You also get a native OS
  notification when an incident opens, worsens, or resolves — even while Capy is
  in the background — with a toggle in **Settings → Integrations** to mute them.

- **Usage history + BI: a new "Usage history" tab in Settings.** Capy now
  durably captures the quota telemetry that used to vanish on quit (cost,
  context, 5h/7d rate-limit) — reusing the per-turn statusLine data, so it costs
  nothing extra. The tab shows **trajectory charts** (5h / 7d / cost per day /
  sessions per day, over 24h / 7d / 30d), a **plan-fit calculator** that
  deterministically projects your observed rate-limit peaks onto another plan
  tier (with a verdict, a manual ratio override, and a "quotas as of …"
  disclaimer), and an on-demand **chat over the aggregated data** (default
  Haiku, configurable). The account-wide 5h/7d percentages are kept distinct
  from local-only cost/session counts, partial windows (app was closed) are
  flagged and excluded from the calculator, and capture is opt-out with a
  configurable retention window. Storage is daily-rotated JSONL under
  `~/.claude/om2tab/usage-history/`.

- **The sidebar sections now collapse like VS Code's Source Control panel.**
  Click the **FOLDERS** or **ACTIVE ELSEWHERE** header (or the chevron on its
  left) to fully fold that section away, hiding its folder list while the
  header — with its count — stays put. Each section's collapsed state is
  remembered across restarts. A text filter temporarily reopens both sections so
  search results are never hidden behind a collapsed header.

### Changed

- **Theme picker moved to its own Settings → Appearance tab.** The theme grid
  now lives in a dedicated **Appearance** tab (right after General) instead of
  being stacked at the top of the General tab, so General is shorter and the
  theme picker is easier to find.

- **The "Add folder" dialog is now just folder + name.** The "other worktrees"
  multi-select is gone — Capy is folder-first, so adding a project pins exactly
  the folder you pick and any sibling git worktrees show up on their own as you
  use them. One less step to add a project.

- **The sidebar header no longer shows the Capy logo and wordmark.** The header
  is now reserved for navigation — the folders/board view switch and search — and
  the brand appears only on the onboarding, empty-state, and Settings surfaces.

### Fixed

- **The app could fail to open (and once froze the machine) on large session
  histories.** On launch the folder scan read and parsed every transcript in
  `~/.claude/projects/` at once — with hundreds of un-indexed sessions that meant
  opening hundreds of files simultaneously, stalling startup. The scan now reads
  at most a handful of files at a time, so the window appears promptly regardless
  of how many sessions you have.

- **Auto-update no longer breaks startup on a malformed version.** An invalid
  version string disabled the updater with an unhandled error during boot; the
  version is corrected and the updater now fails safe (logs and skips) instead.

- **The footer's `/compact` warning now says why it lit up.** The bare warning
  triangle in the status bar had a hover-only tooltip and fired for two different
  reasons — leaving you guessing why it appeared at, say, 53% context. It now
  shows a visible micro-label next to the icon: "near /compact" (red) when
  context is ≥95% and full, or ">200k tokens" (accent) when the session crossed
  the 200k-token tier on a large context window. The tooltip is condition-specific
  too.

- **Startup options are actually saved now.** Setting a global or per-folder
  startup option (model, effort, …) silently did nothing — the config never
  reached disk, so a new session never inherited it and a per-folder override
  reverted to the global value when you reopened the dialog. Two causes: the save
  passed a reactive object the IPC couldn't serialize (so it was dropped before
  ever being written), and the per-folder key was derived non-deterministically
  (a symlinked or transiently-unreadable path could make the save key differ from
  the load key). Both are fixed: saves now persist reliably, and a folder override
  round-trips and is inherited by new sessions in that folder.

- **Writes to `~/.claude/settings.json` can no longer clobber the file.** Every
  edit Capy makes (hooks, statusLine, and the new Claude config tab) now goes
  through a hardened write layer: the new contents are written to a temp file and
  atomically renamed into place, concurrent writes are serialised per-file, the
  prior contents are backed up first, and a settings file that exists but fails
  to parse aborts the write instead of overwriting it — closing the regression
  that once shrank this file from 9 KB to 162 bytes.

## 2026-06-22

### Added

- **You can now sort folders by name instead of recent activity.**
  **Settings → Sidebar → "Sort folders by"** adds a `Recent activity` / `Name`
  toggle. The default (`Recent activity`) is the old behavior — the most-recently
  active folder floats to the top. Switch to `Name` and the folder order is fixed
  alphabetically, so a folder **stops jumping to the top** every time one of its
  background sessions emits output. The choice is per-machine and persists across
  restarts.

- **You're now pinged when a background session finishes.** When Claude wraps up
  a turn in a session you're **not** looking at, Capy raises a native OS
  notification ("Session completed") with the same sound as the "needs input"
  ping — so you can leave the window and still be pulled back when a long task is
  done. It never fires for the session you're currently staring at, and is muted
  by the existing **Completed** toggle in **Settings → Integrations**. Clicking
  the notification now also **expands the session's folder** in the sidebar, not
  just selects it, so a session inside a collapsed folder is actually visible.

- **Archive now works.** Right-clicking a session and choosing **Archive** puts it
  away: the row leaves the normal sidebar flow, its live terminal is stopped, and
  it stops counting toward the folder's session count and the attention badge.
  Unlike **Delete**, the transcript on disk is untouched — archiving is fully
  reversible. Archived sessions reappear under a **"Show N archived"** row inside
  their folder; right-click one and choose **Unarchive** to bring it back. The
  archived state persists across restarts.

- **Open in new tab now works.** Right-clicking a session and choosing **Open in
  new tab** resumes it in a new split pane beside the session you're viewing, so
  you can watch two sessions at once. It opens in the current session's split
  stack with the target session's own folder as the working directory. Hidden for
  synthetic and cloud/bridge sessions (nothing to resume); if the same session is
  already the main pane or already open in the split, it's left as-is rather than
  starting a second conflicting `claude --resume`.

### Changed

- **Resize dividers are thinner.** The draggable bars between the sidebar and the
  content, and between the terminal and the helper-stack, now show only a 1px
  hairline instead of a full 6px colored bar — while the 6px drag target (and its
  terracota hover) stays exactly as wide as before, so dragging feels the same.

- **Topbar is leaner.** The Fullscreen, More, and Close buttons were removed from
  the top-right of the session header — the More button was a disabled placeholder,
  and fullscreen is still a press of **F11** away.

- **Startup options now show what they inherit.** When you open a folder's or a
  session's startup options, inherited values are surfaced as the effective config
  — for choices (model, effort, …) the inherited option itself is highlighted, and
  free-text fields show it as a `(inherited)` hint — so a session also reflects the
  folder's settings on top of the global. Inheritance is live: only the fields you
  actually change are saved at that level, editing a level never writes upward, and
  changing the global later updates everything that didn't override it.

- **Split panes close themselves when the session ends.** Typing `exit` (or
  `Ctrl-D`, or quitting Claude) in a split-stack terminal now removes that pane
  automatically instead of leaving it parked on a dead `[session ended]` line.
  An exit in the first couple of seconds — the signature of a broken
  `claude --resume` — still keeps the pane and shows the "stale session" toast so
  you can read what happened.

- **Split panes now have a title bar.** Each terminal in a split stack gets a thin
  header at the top — like the bottom status bar — showing a type icon (shell,
  Claude, or fork), the folder name, and a clearer **close** button. It replaces
  the faint floating `X` in the corner, which was easy to miss against the
  terminal content. The header also doubles as the **resize handle** — drag it to
  resize the pane against the one above — so the separate divider line and the
  empty gap above the stack are gone.

- **Split button spawns a terminal on click.** The topbar `>` button now opens a
  new shell pane in the active session's split immediately — no dropdown. It used
  to open a "New shell" / "Fork current session" menu; forking moved to the
  sidebar right-click (**Fork session**), leaving "new shell" as the button's only
  job, so it just does it.

### Fixed

- **The 5h / 7d usage percentages in the footer are no longer dimmed.** They sat
  in a darker, harder-to-read tone than the labels next to them; now the whole
  fleet summary (labels, percentages, and cost) reads at the same bright HUD tone,
  with the percentage only changing color as a signal near your rate-limit cap.

- **The app no longer freezes when you create a session or run several at once.**
  Starting a **+ New session** (or a fork) used to trigger a full re-scan of every
  transcript on disk in the background, which could hang the whole window —
  terminal included — for a noticeable beat, and also reshuffled the sidebar.
  Creating a session now updates the row in place with no re-scan, bursts of file
  changes are coalesced instead of each forcing a scan, and the scan itself now
  re-reads only the handful of files that actually changed since last time
  (everything else is cached). Busy multi-session days stay smooth.

### Removed

- **The "Claude is typing…" pill no longer clutters the topbar.** The active
  session already shows a green pulse dot on its sidebar row, so the duplicate
  pill next to the title has been removed.

- **The animated sidebar mascot is gone.** The pixel-art character that sat
  between the folder tree and the footer, along with its **Settings → Sidebar →
  Mascot** show/hide toggle, has been removed.

- **The redundant "Resume" item is gone from the session right-click menu.**
  Clicking a session in the sidebar already resumes it, so the menu entry — which
  did nothing — only added noise.

## 2026-06-19

### Added

- **Customize how Claude starts (Claude Boot).** A new **Settings → Startup** tab
  lets you set default `claude` launch flags — model, effort, permission mode,
  Claude-in-Chrome, system / append / pre-prompt, allowed/disallowed tools, extra
  directories, MCP config, and more — plus a free-form "extra arguments" escape
  hatch. The same form is available **per folder** via the folder right-click menu
  ("Startup options…"), where empty fields inherit the global config and any field
  can override it (e.g. always launch one project with `--chrome`, or seed it with
  a pre-prompt). Session-breaking flags (`--resume`, `--print`, …) are blocked.
  Applies to new sessions.

- **Configure a session before it starts.** Clicking "+ New session" now opens a
  small launch dialog (Cancel / Start) instead of spawning immediately. An
  **Advanced** disclosure expands it to the full launch-options form, applied as a
  one-shot override **just for that session** — layered on top of the global and
  per-folder config (session wins). Start is focused, so Enter launches right away.

- **Theme picker with 9 new themes.** Settings → Appearance now has a visual theme
  picker (a grid of live mini-previews) — before this there was no way to switch
  theme from the UI at all. Added Catppuccin Mocha & Latte, One Dark, GitHub Dark
  & Light, Gruvbox Dark & Light, Nord, and Monospace, alongside the existing
  Default Dark, Light, Tokyo Night, and Dracula.

- **Terminal follows the theme.** Each theme now defines the full 16-colour ANSI
  palette, so Claude/bash output in the terminal recolours to match the active
  theme instead of always using xterm's built-in colours.

- **Footer status bar.** A persistent full-width bottom bar (VS Code style) shows
  the active session's model · context% · branch · effort · cost · ±lines (plus a
  near-`/compact` warning) on the left, and plan usage / rate-limit (5h · 7d ·
  total cost · tabs) on the right — click it for the full meters. It updates live
  as you switch sessions and as a turn runs. Replaces the sidebar Plan usage panel.

### Changed

- **Footer status bar is easier to read.** The session telemetry chips (context,
  branch, effort, cost, ±lines) now sit at the brighter model-label tone instead
  of the dim quaternary gray — the footer reads as a HUD. Context still turns
  accent/red as it nears `/compact`.

- **Sidebar no longer shows git branches.** The per-folder branch badge and the
  per-session branch chip were removed now that the active session's branch lives
  in the footer — the sidebar stays focused on session identity without the
  duplicate, noisy branch labels.

### Fixed

- **No more spurious "Update failed" toast.** A benign background update-check
  failure (first-run 404 when no release is published yet, or simply being
  offline) no longer surfaces a red error toast dumping raw HTTP headers. Errors
  are now only shown once an update was actually found and is downloading.

## 2026-06-18

### Added

- **Sound on OS notifications.** Notifications (a session needing input / finishing /
  failing, and a new Claude Code version) now play a short sound, with a **Sound**
  toggle in Settings → Notifications (on by default).

- **Live session pulse (Haiku).** Opt-in (Settings → Intelligence, default off): each
  session gets a one-line "doing now" generated by Haiku from its latest turn, shown
  in the hover preview. Cheap and bounded (one call per turn-end, content-hash cached
  ~15s, `--model haiku`). The sidebar-row subtitle + per-folder pause follow.

- **Out-of-window attention signal.** The number of sessions waiting on you
  (`needs-input`) now appears in the window title — "(3) Capy" — and on the
  OS dock/taskbar badge, so the fleet signals you even when the window is hidden.
  Degrades gracefully where the OS has no badge (the title is universal).

- **StopFailure reason badges.** When a session stops because of a rate-limit,
  overload, or billing error (not just "needs you"), the sidebar row shows _why_ —
  "Rate-limited · resets in 12m", "Overloaded", or "Billing" — instead of a bare red
  dot. Read from the Claude Code StopFailure hook (observer-only).

- **Auto-name new sessions (Haiku).** Opt-in (Settings → Intelligence, default off):
  a "+ New session" gets a short title + one-line summary generated by Haiku from its
  first prompt, replacing "New session" in the sidebar and topbar. Cheap and bounded
  (one call per session, content-hash cached, `--model haiku`); a `/rename` always
  wins. Built on a reusable headless Haiku service.

- **statusLine telemetry UI.** A per-session context-% chip on each sidebar row
  (quiet by default, turning amber/red as the context window fills), a
  cost / context / lines block with `thinking` / `effort` / `near /compact` badges in
  the hover preview, and a Settings → Integrations opt-out toggle for the telemetry.

- **Settings → Changelog tab.** The Settings dialog is now tabbed (`General` |
  `Changelog`); the Changelog tab renders this file in-app.

- **Changelog contract.** `CLAUDE.md` now requires every feature/fix to add a
  dated entry to `CHANGELOG.md` in the same change.

- Claude Code update awareness: a dot on the Settings gear + an OS notification when a new Claude Code version ships, with the full changelog in a new **Settings → Claude Code** tab (links out to the official changelog).

### Changed

- **Renamed to Capy.** The app is now **Capy** (`capy.run`). The visible name
  ("Claude Sessions") and the internal app identity have been rebranded — "Claude"
  now appears only as a descriptor ("session manager for Claude Code"), never as the
  product name. This includes the window title, native menu, onboarding, README, and
  design system.

- **Heads-up — this rebrand changes the app's identity and is a deliberate, pre-public
  break.** The application id (`dev.capy.app`), Windows AppUserModelId (`com.capy`),
  packaged product name (`Capy`, so artifacts become `Capy-x.y.z.AppImage`), and the
  GitHub release repo (`capy`) all changed. As a result, **existing installs will not
  auto-update to the renamed build** (the updater feed and app id no longer match), and
  because the product name moves the OS app-data directory, **local app data (theme,
  sidebar width, locale, and other preferences) resets** on the rename. Old hook and
  statusLine markers are still recognized for cleanup, so no stale config is left in
  `~/.claude/settings.json`.

### Fixed

- **Sidebar no longer stutters when a session is active.** Each Claude turn made
  the file watcher fire a burst of events that each launched its own concurrent,
  full re-scan of every session transcript on disk, ending in a wholesale rebuild
  of the entire sidebar — the periodic freeze/lag right before the list visibly
  reordered. Reloads are now single-flight (a burst coalesces into one scan
  instead of several overlapping ones), and the sidebar is reconciled in place:
  folders and sessions that didn't change keep their identity, so only what
  actually changed re-renders.

## 2026-06-17

### Added

- **statusLine telemetry substrate.** Installs a Claude Code `statusLine` that
  dumps the per-turn JSON blob to `<userData>/statusline/inbox/`; om2tab tails it
  for zero-token per-session cost / context-window telemetry and a fleet-wide
  rate-limit cockpit (5h / 7d), retiring the frequent `claude -p /usage` poll.
  Non-destructive install (never clobbers a user's own statusLine), opt-out, and
  exit-cleanup.

- **Feature exploration v2** — a 40-feature menu across 6 themes
  (`docs/superpowers/specs/2026-06-17-feature-exploration-v2.md`) plus 7
  implementation-ready, TDD-structured design specs (statusLine telemetry, Haiku
  service + auto-name, Clawd quick-wins, StopFailure badges, attention badge,
  session trash, remote-control toggle).

### Fixed

- Corrected the stale `CLAUDE.md` note claiming `pt-BR.json` was unpopulated — it
  is at full parity with `en.json`, and the `vue-tsc` schema breaks if a key is
  added to only one locale.
