# Sessions

A session is one Claude Code conversation, backed by a real `claude` process and its transcript on disk. This page covers starting, resuming, and forking sessions, the terminal pane they run in, splitting your view, and the shortcuts that make moving between them fast.

## New, resume, and fork

There are three ways a session comes into existence, and they behave differently:

- **New session** — **New session** in a checkout's right-click menu (or `Cmd/Ctrl+N`) starts a brand-new `claude` process in that folder with no history. Only one "new session in progress" placeholder is allowed per folder at a time.
- **Resume** — clicking any past session row spawns `claude --resume <id>` in its original working directory, restoring the full conversation from the on-disk transcript. This is what you're doing every time you click a session that already exists.
- **Fork** — right-click a session and choose **Fork** to spawn `claude --resume <id> --fork-session`. This loads the source session's entire history but immediately diverges into a new, independent session id — the original is untouched. Unlike New session, forking doesn't dedupe, so you can stack as many forks off one session as you want. You can't fork a session that hasn't started yet (a still-booting "new session" placeholder).

Every session row carries a status dot so you can tell what's going on without opening it: **green** (pulsing) means Claude is actively working, **amber** means it's waiting on you (a question, or an approval), **red** means it failed or has gone quiet mid-task ("stuck"), **gray** is idle, and a **checkmark** means it finished. A session that's been quiet a while may also get parked to reclaim memory — see "Hibernated sessions" below.

Two more marks say that Harnu does not know, instead of guessing. A **crossed-out wifi icon** ("no signal") means Harnu started the session but has heard nothing from it within its deadline (30 seconds for Claude Code; for Antigravity CLI, 10 seconds from your first prompt, since it sends nothing before): the session keeps running and nothing is stopped, and the mark goes away with the first event it sends. If it stays, the hooks Harnu installs are probably not reaching it; see [Troubleshooting](troubleshooting.md#a-session-shows-no-signal). A **dashed gray ring** ("state unknown") means the agent itself cannot tell what the session is doing right now; it clears as soon as the agent reports a state it knows. Neither one ever shows as idle. Hover either mark (or the session's tab) for the explanation.

A session whose own turn has ended but whose background **subagent** is still running keeps the green "working" dot until the last subagent finishes (once the Harnu mod's task state switch is on; see [Troubleshooting](troubleshooting.md#a-sessions-dot-stays-working-or-needs-input-after-it-stopped)). Background shell commands and monitors do not hold it.

## Session rows

A session row in the sidebar reads, left to right: its status dot, its title, then at the right edge anything that needs saying.

- **No age, context or branch** on the row: hover it and the preview shows them.
- **Mission chip.** The session leading a mission shows **⚠ n**, the number of things that mission is waiting on you for. Hover the row to read the mission's progress and that count, for example **2/5 · ⚠ 7**, drawn over the end of the title; the tooltip says it in words.
- **Orchestrator crown**, in its own place at the far right. A [Codex session](#codex-cli-sessions-experimental) can show a warning triangle there: point at it to read what it warns about.
- **Subagents and teammates.** A count chip appears on hover. Click it to list or hide them under the session. Teammate sessions use the same status marks as other session rows, including the moon for hibernation and the outlined dot for archived sessions.

Hover a sidebar row, select a session, or move to a row with the keyboard and its label brightens. A bar on the left marks the row, with an accent colour for selection and a thicker bar for keyboard focus. The row has no highlight box.

**The bar down a checkout** says something is happening in it, even while its sessions are folded. It runs along the left edge of the checkout row and its sessions:

| Bar       | Meaning                                                |
| --------- | ------------------------------------------------------ |
| Dim green | an agent is working there (a stuck session counts too) |
| Amber     | a session there needs you                              |
| Red       | a session there failed                                 |
| none      | everything there is idle or done                       |

Amber wins over red, and red wins over green. Hovering the checkout row of a marked checkout widens the bar and shows its colour at full strength; keyboard focus draws the usual focus bar. A screen reader reads the state with the branch name, and the session count while the checkout is folded. Folder headers have no bar (their ring says it), and a folder that is not a git repository has no checkout row, so no bar either.

## Other agent CLIs in a folder terminal

Harnu fully supports Claude Code. When you run another agent CLI, such as Codex or Aider, in a folder terminal, Harnu can recognize it from the screen, but it has no full support for it: it cannot tell for sure whether it is working or waiting for you, and it cannot see its approval prompts.

With **Settings → General → Show other agent CLIs as Unmanaged** on (it is off by default), such a terminal says so:

- In the sidebar, the terminal's row shows a dashed gray ring instead of the terminal icon, reads "Codex · 2" instead of "Terminal 2", and carries an **Unmanaged** badge. Point at the badge for "Unmanaged: no state, no approvals".
- Its tab shows the same ring and name, and its tooltip says "Unmanaged: no state, no approvals".
- Harnu shows no state for it, never "idle", sends no notification about it and never counts it as needing you. Agents reading the fleet see which CLI runs there and no state.

Harnu recognizes the CLI from what is on screen, so the terminal stays Unmanaged after the CLI exits until its banner scrolls off or you clear the screen. It also stops being Unmanaged when you close the terminal or turn the setting off. With the setting off, Harnu keeps its best guess from the screen, as before. A `claude` you start inside a folder terminal is never shown as Unmanaged.

### Choosing a client

While two or more clients are on (Claude Code, plus the GitHub Copilot CLI or Antigravity CLI once you turn one on in [Settings → Clients](settings.md#clients)), the New session dialog starts with a **Run with** row: one chip per client, with an **Experimental** badge on Copilot and Antigravity. Point at a chip to see what that client cannot do in Harnu. The dialog picks the client you last used in that folder, then the folder's default client, then Claude Code. With only Claude Code on, the dialog looks exactly as before.

The launch options follow the client. Claude Code keeps its usual form. Copilot shows its own launch options: **Model** (free text, empty means Copilot's own default), **Effort**, **Posture** (Ask, Plan or Bypass), extra directories, tool rules and the rest of [Copilot's options](claude-boot.md#launch-options-for-another-client), with the folder's and your global Copilot defaults shown as inherited. What you set here applies to this session only. Copilot checks the model name and effort level itself and says so in its own pane if it does not take one. Antigravity shows [its own options](claude-boot.md#launch-options-for-another-client) the same way.

The **+** at the end of the chips opens the client menu. It lists the clients you can run with their CLI version, the supported clients with no CLI on this machine with their install command to copy (Harnu never runs it), and, while "Show other agent CLIs as Unmanaged" is on, the CLIs Harnu only recognizes in a terminal. A client Harnu hasn't checked yet shows as "Checking…" for a moment.

`Cmd/Ctrl+N` starts a session on the folder's default client, which you set in the folder's **Startup options…** (the **Default client** row, shown while two or more clients are on).

A session on another client has a small robot icon at the right end of its row, with the tooltip "Copilot CLI · Experimental". When you promote it to orchestrator, the crown takes that place.

## Sessions of another client

With an experimental client on (today the GitHub Copilot CLI, see [Settings → Experimental clients](settings.md#experimental-clients)), that client's sessions show in the sidebar under their folder, next to your Claude Code sessions. That includes a Copilot session you started yourself in your own terminal, unless Copilot reports no outside sessions. Harnu checks for new ones every 30 seconds and whenever you rescan. It looks again at your newest 1,000 Copilot sessions on every check and at the older ones a tenth at a time, so an old session you pick up again outside Harnu can take up to 5 minutes to move to the top. A session you start or resume from Harnu shows at once. Right after Harnu starts, with thousands of Copilot sessions on disk, they can take a second or so to appear: Harnu reads them in small batches so typing never stutters meanwhile. Selecting a row resumes it in Copilot, not in Claude Code.

Copilot cannot do everything Claude Code does, so Harnu hides what would not work on its rows instead of showing something wrong:

- The right-click menu has no **Fork**, no **Promote to orchestrator** and no **Remote control** (a Codex session has the first, and [the second once you trust Harnu's hook](#a-codex-session-as-orchestrator)). **Open to side**, **Delete**, the transcript copies and the context digest are hidden too when Harnu cannot read that client's transcript, as with Copilot. **Restart** stays on a running Copilot session, since Copilot can resume its own sessions. **Copy resume command** copies the client's own command (`copilot --resume …`).
- The task dot reads **unknown** (a dashed ring) until the session reports something live, because Harnu cannot read Copilot's history to tell whether it finished or is waiting. It never shows a guessed "idle". A Copilot session you never sent a prompt to has nothing to resume: selecting it shows **Nothing to resume yet**, not a cloud session.
- The footer shows no cost and no context for the row, and no "no data yet" note, since Copilot sends none.
- No subagents are listed under the row.
- Point at the row: the preview lists what is not available with that client. For Copilot that is Harnu's environment doc and Harnu's MCP verbs. A Copilot or Antigravity session whose tool calls cannot reach Needs you (for example, Antigravity with Harnu's hook group switched off) lists "approvals are answered in the client" there too. Claude Code sessions never list it: their prompts are always asked in Claude's own terminal. An Antigravity session that started that way keeps the line for as long as it runs, even when the client's approvals are on again: close and resume it if it was resumed, or close it and start another one if it was new.

What is hidden comes from what the installed client says it supports, so a newer client can gain features without a Harnu update.

**Antigravity CLI (experimental) gets a short environment doc of its own with its first prompt.** A new Antigravity session that Harnu starts receives it as a system message. It is not the text Claude Code sessions get: most of that describes things Antigravity does not have. It is a few thousand characters and says that the session runs inside Harnu, that it has no Harnu tools, how its tool calls wait in **Needs you**, where project memory is and which language to write it in, and where to put files you will keep. It arrives when you send the first prompt, not at launch, because Antigravity reports nothing before that. A resumed conversation does not get it again. It needs Harnu's hook group in place ([Settings → Clients](settings.md#clients)); without it the row's preview says "no environment doc". **Make sessions aware of Harnu** is read when the session is launched, so turning it off afterwards changes the next launch, not this one. Harnu keeps the text in memory until the first prompt and writes it nowhere itself; it holds it for at most 32 sessions that are still waiting (a session you close stops counting), and the oldest of those starts without it. When a session starts without the doc for that reason, or because the hook group was off or Harnu's hook bridge was not listening at launch, pointing at its row says **Started without Harnu's environment doc**, until the session ends or Harnu restarts. Harnu cannot see whether a doc it handed to the hook reached the conversation, so no line is not proof that it did.

**Antigravity's hook accepts answers only from Harnu.** An approval or the environment doc counts only when it carries proof made with a secret that Harnu keeps in a file of its own and never sends. On macOS and Linux only your user can read that file; on Windows your account, administrators and the system can. Another program on your machine that takes Harnu's port cannot fake the proof (one that can read the file, such as any program running as your own user, can). On macOS and Linux the hook needs `openssl`, `sha256sum` or `shasum`, which they normally have; on Windows it needs none of them. Without what it needs, or without the file, it denies the tool call and adds no environment doc.

**Antigravity CLI (experimental) lists only the sessions Harnu started.** Antigravity keeps the folder a conversation belongs to only in its own database, which Harnu does not read, so an `agy` conversation you started in your own terminal does not appear in the sidebar. A conversation Harnu started or resumed shows under the folder Harnu started it in as soon as Antigravity reports its id, at its first prompt. It stays listed after it ends and after Harnu restarts, so you can resume it from the sidebar: Harnu keeps a short list of these conversations (their ids and folders only) in `own-sessions.json` in its own data folder. When Harnu starts, it drops a conversation whose folder Antigravity has deleted (`~/.gemini/antigravity-cli/brain/<id>`). If Harnu cannot read Antigravity's conversation folder, it keeps the rows as they are instead of removing them.

### Codex CLI sessions (experimental)

On macOS and Linux (Codex [does not run on Windows yet](settings.md#clients)), turn Codex CLI on in [Settings → Clients](settings.md#clients) and restart Harnu. Then pick it under **Run with** in the New session dialog. An agent can start one too, and so can a [roadmap card](roadmap-board.md#a-cards-client).

**A folder Codex does not trust yet.** Plain `codex` asks whether you trust a folder; started by Harnu it would trust it without a question. So Harnu starts no new session that could write there. It says which folder it is: open a terminal in it, run `codex` once and answer, then start the session again, with **+ New session** or from the row that is already there. You do not have to restart Harnu. Once per repository is enough: every worktree of it, wherever it is, starts from then on. An exception is a repository that git does not keep in a folder named `.git` (a bare repository, a submodule, one made with `--separate-git-dir`): there Codex wants an answer for each worktree. If your Codex settings mark the folder as untrusted, Harnu says that instead. In two cases answering `codex` does not help, and Harnu names the entry to add to Codex's `config.toml`, such as `[projects."/work/example/notes"]` with `trust_level = "trusted"`: where Codex trusts only a part of a project's `.codex` folders, and outside git below a folder that has one of your `project_root_markers`. There Codex asks about the folder with the marker, and then trusts only that one. One exception to know: a folder that you do trust is still refused while a `.codex` above it, up to the repository or the folder with the marker, is not trusted; Harnu then names the entry for that one. If Codex cannot read its own settings, or those of a project you trust, Harnu names the file to check. A read-only session, a past conversation and a fork open without this.

**Past sessions are in the sidebar.** Your Codex conversations show under their folder, also the ones you started in your own terminal. Click one to open it again with its history on screen. A conversation that is open in a plain terminal cannot be opened in Harnu at the same time, nor for about a minute after you quit it there: Codex keeps it that long. **Fork session** works meanwhile. A conversation appears once it has its first turn; one you made with `codex exec` does not appear. While a Codex session runs in Harnu, the list is checked every 30 seconds. While none runs, Harnu asks Codex again after 10 minutes, or at once when you rescan, because each question starts a Codex server for a moment. Listing never changes a conversation.

**The row follows Codex's terminal.** When you open another conversation there, with `/new`, `/clear`, `/fork` or `/resume`, the row becomes that conversation: the dot, the footer and the approvals are those of what is on screen, and after Codex quits, **Restart session** in the row's right-click menu returns to it. The conversation you left gets a row of its own once Codex lists it. While that Codex still runs, clicking the row it left says that the session is already open: go back to it with `/resume` in the same terminal, or quit that Codex first. Harnu names a conversation you open with `/new` (after the folder, then after its first prompt), so that it can open it again. Two cases it misses, and the row then stays on the conversation it had until you open another:

- a `/resume` while Codex's `goals` feature is switched off in your Codex settings. In a conversation made outside Harnu, [a model can then answer in your place](approval-inbox.md#who-answers), and Harnu shows neither a request nor a warning;
- a `/resume` back to a conversation the row had shown before, in the few seconds in which Harnu reconnects to Codex. Any other conversation you open in those seconds gets the row when Codex starts to work in it.

**Fork session**, in the row's right-click menu, makes a copy of the conversation in a new row and opens it. If the session you came from stays on screen, click the new row: the copy is made when it opens. The original stays as it was. The copy has the same name as the original until you rename it.

**Codex is told that it runs inside Harnu**, with a [short text of its own](agent-control.md#harnus-verbs-in-a-codex-session-experimental); it reads the rest from Harnu when it needs it. The text comes after your own `developer_instructions`, from your Codex settings or from those of a project you trust. If Harnu cannot tell which of yours count, it leaves its own text out: when your Codex settings cannot be read, or when the folder has `developer_instructions` of its own and Codex does not trust it yet. A conversation you started outside Harnu, or with `/new` in the terminal, keeps the instructions it began with, and so does a fork. Once you have opened its row, it gets Harnu's text when Codex next compacts it.

**Codex can use Harnu's verbs**, such as opening a file beside your work or reading project memory. As a rule it asks you in its terminal first; with full access and no approvals (**Bypass**) it does not. See [Harnu's verbs in a Codex session](agent-control.md#harnus-verbs-in-a-codex-session-experimental) for that, for when a session has none, and for what a command can see.

**Approvals.** Answer Codex's requests in **Needs you** or in its terminal, whichever you like; see [Codex requests](approval-inbox.md#codex-requests-experimental). They come to you, not to the model Codex can have answer them, unless you choose that in Codex's terminal; the row then [shows a warning](approval-inbox.md#who-answers). In a session an agent started [a model answers](approval-inbox.md#when-a-model-answers-for-an-agents-session) until you open that session again, and its row says so without a warning. If you start it with a click, for example after it failed to start, or with a card's **Dispatch** button, you answer. A command you once answered with "don't ask again" in Codex's terminal is not asked about anymore, [in a read-only session either](approval-inbox.md#dont-ask-again-in-codexs-terminal).

**When Codex quits**, its ended terminal stays on screen, and clicking the row only shows it again. To go on, right-click the row and choose **Restart session**: the conversation opens with its history, and your first prompt is not sent a second time. If you had typed `/new` and quit before you said anything, the row opens the conversation you came from. After you restart Harnu, a click on the row is enough. The footer shows how full the context is and, next to a coins icon, the tokens of the latest turn.

**If Harnu crashes or you force it to quit**, the server Codex ran in the background can stay behind and even finish its turn. Harnu stops it, with the commands it runs, the next time it starts with Codex on. It writes down each server it starts and stops only those, never a Codex of your own or any other program. A server it cannot be sure about goes on, and so does a command that detached itself from the server.

**Startup options.** The New session dialog, a folder's **Startup options…** and Settings → Startup offer four for Codex. What you leave empty is what your own Codex settings say, except [who answers its requests](approval-inbox.md#who-answers).

- **Model** and **Effort**: any that your Codex offers.
- **Posture**: **Ask** works in the folder and asks before it leaves the sandbox. **Read only** changes no file unless you allow it; a command you once answered with "don't ask again" [still runs outside that limit](approval-inbox.md#dont-ask-again-in-codexs-terminal), and the form says so. **Bypass** runs everything without a sandbox and without a question. A posture saved on a repository does not reach its worktrees: an agent's session there [runs in auto mode](approval-inbox.md#when-a-model-answers-for-an-agents-session) even if the repository has **Read only** saved. Save **Read only** for all folders, in Settings → Startup, to hold those too. Claude Code's saved options work the same way.
- **Normal screen**: Codex writes into the terminal's normal screen, so you can scroll back. If the installed Codex no longer has this option, Harnu leaves it out.

Model, effort and posture are for new sessions. A conversation you open again keeps the ones it had. A copy keeps the posture; its model and effort are the ones in your Codex settings. That holds before its first message and after a restart of Harnu, too, and what you change in the terminal with `/permissions` counts from then on. If a conversation has no message yet and Harnu does not know what it was started with, for example because you started it in your own terminal, Harnu opens it **Read only** and says so once in Activity; change that with `/permissions`. Harnu does the same with every Codex conversation while it cannot read its own notes of what they may do; it leaves that file as it is.

**An Ask session is not always the same when you open it again.** Codex forgets the sandbox of a session started with **Ask** and uses the one in your Codex settings. Where that would be full access, Harnu gives the session its sandbox back; if Codex does not take it, Harnu does not open the session and says why. If Harnu could not write down what a session may do, for example on a full disk, Activity says so at once. Should such a session come back with full access while it still asks you, Harnu lets it work in its folder only, without the network, and Activity says that too. That also holds for a session an agent started and for a conversation from outside Harnu. In two other cases it stays as Codex opens it. If your settings name a permission profile of your own that hides no file, the session has what that profile allows, which can be more folders or the network; one that [hides files](#files-your-codex-permission-profile-hides) keeps its limits, except in [one rare case](#when-harnu-could-not-write-its-note). If they say read-only, it is Read only. Choose **Ask** in the terminal with `/permissions` and Codex remembers it.

A choice you saved counts from the moment Harnu opens. A session you start in the first seconds waits until Harnu has checked Codex. If Codex is not installed, or Harnu cannot check it at all, the session does not start and says why. If Codex only gives no usable answer to the check, the session starts all the same, with the posture you chose and without **Normal screen**. While a session would start with **Bypass**, the New session dialog says so in yellow, also with **Advanced** closed. The posture is for sessions you start yourself. A session an agent starts works in its folder, and [a model answers its requests](approval-inbox.md#when-a-model-answers-for-an-agents-session); only a saved **Read only** holds there too, and then you answer. There is no field for other arguments: in a session Harnu started, Codex's terminal ignores the rest or quits.

What does not work yet:

- A session an agent or an automation started, and a conversation you open with `/new`, `/clear`, `/fork` or `/resume` in Codex's terminal, has no [Harnu verbs](agent-control.md#harnus-verbs-in-a-codex-session-experimental); one an agent or an automation started can only read the [messages other sessions send it](agent-control.md#sessions-talking-to-each-other). One started for a mission step can also use the verbs of that step.
- An automation cannot run on Codex. A roadmap card can, when an agent names Codex as [its client](roadmap-board.md#a-cards-client), also one that is a mission step.
- Harnu never parks a Codex session to save memory, and the System Monitor offers no **Park now** for one. Only **Close session and remove…** in [Cleanup](cleanup.md) parks it, to remove its folder. Closing its tab leaves it running, too: it ends when you quit Codex in its terminal, close the session in the System Monitor, or quit Harnu. A session closed in the System Monitor leaves the sidebar until you rescan.
- The rows show no cost, no subagents and no transcript copy.

#### Files your Codex permission profile hides

If your Codex settings name a permission profile (`default_permissions`) that keeps files from Codex, every session Harnu opens keeps them from it too: with **Ask**, **Read only**, when an agent or an automation starts it, in a copy, and when you open it again. It works for both kinds of profile, one that lists what may be read and one that reads everything and hides some files with `deny`, in your own settings or in those of a project you trust. Your profile takes nothing from the session's own limits, and it gets nothing beyond them, except in [one rare case](#when-harnu-could-not-write-its-note). With **Bypass** the profile does not count, though beside a `deny` Codex itself puts such a session in your profile when it is opened again; with no posture, Codex uses your profile as it is.

- **With a list, `/new` and `/clear` run nothing** in a **Read only** session and in one an agent or an automation started. Codex cannot keep a list in a conversation its terminal opens there. You can type, but Codex runs no command and reads no file in it, and Activity says so once. Use **New session** in Harnu instead. The same goes for a `/resume` in a **Read only** session, and for a `/resume` of a **Read only** conversation in any other session. In one an agent or an automation started, a `/resume` of any other conversation runs as that conversation does elsewhere. Opened again from its row, such a conversation works, with its limits if Harnu [could write them down](#when-harnu-could-not-write-its-note). With a `deny`, none of this happens.
- **`/fork` in the terminal can be refused.** Codex then says "Failed to fork current session", and the conversation goes on. **Fork session** in the row's menu makes the copy.
- **A command that is allowed runs outside the sandbox.** With a list, it can then read a hidden file. In a session an agent or an automation started, [a model allows it](approval-inbox.md#when-a-model-answers-for-an-agents-session), not you. The same goes for a command that one of your Codex rules allows, with nobody asked. A file hidden with `deny` stays hidden even then.
- **A `deny` on a folder can be lifted for one file in it** when you turned on Codex's `features.exec_permission_approvals` or `features.request_permissions_tool`. Both are off by default. Codex can then ask to read such a file, and reads it once that is allowed. Put the `deny` on the file itself to keep it hidden.
- **Outside Harnu your own settings count.** If you open a **Read only** conversation with `codex resume` in a terminal of your own, it has your profile as it is, and can write what that allows.
- **Another profile picked with `/permissions` is your choice** and replaces this one in that conversation.
- **When Harnu cannot tell, it does not start the session** and says why: the profile does not exist or builds on itself, Codex does not say what its settings are, Codex would give the session more than it may have, or Harnu cannot write down what it may do. That last one does not stop a conversation you open in the terminal, [see below](#when-harnu-could-not-write-its-note). With no posture a session you start yourself is left to Codex.

A **Read only** conversation from before you had such a list opens **Read only**, also if you had allowed it more in its terminal.

##### When Harnu could not write its note

A conversation you open with `/new` or `/clear` in the terminal of a session with limits can lose those limits. So can a copy you made with `/fork` in an **Ask** session, or in one an agent started, before your settings named the profile. Harnu keeps them in a note of its own. If it cannot write that note, for example on a full disk, and you quit Harnu before it can write any, the conversation has everything your profile allows when you open it again. That is so for a `/new` or `/clear` in a **Read only** session with a list, too: it can then write files and use the network where your profile allows that. Files your profile hides stay hidden.

Activity says when Harnu could not write a note. Free some disk space, then start a new Codex session before you quit Harnu: that writes the missing notes too. Or leave that conversation and use **New session** with the same limits, which does not start without its note.

#### A Codex session as orchestrator

Harnu holds a Codex session to the [Orchestrator](agent-control.md#promoting-a-session-to-orchestrator) role through a hook that Codex runs only after you trusted it, once:

1. In a Codex session you started in Harnu, type `/hooks` and open **PreToolUse**.
2. Select the hook whose command has `harnu-hook.sh`. Codex shows its whole command.
3. Press `t`. Then right-click the session's row: **Promote to orchestrator** is there, once the session has had its first turn.

The hook runs only when Codex is about to patch files, and it only ever denies; what Codex asks you about, it still asks you. In a session that is not an orchestrator it does nothing. Your trust stays when Harnu or Codex restarts and when Harnu updates. It does not reach a Codex session that was already open: press `t` there too, or restart that session. Harnu never gives it for you and does not write to Codex's settings. To take it back, switch the hook off in the same screen with Space. The crown can stay on the row until the session's next turn.

A promoted Codex session has the access a promoted Claude Code session has. A patch to a file outside `.harnu/` is denied before it runs, and Codex is told to delegate the work; Claude's own memory folders and `/tmp/claude-…` are open too. Its subagents are not held back. If Harnu does not answer, the patch is denied after at most 5 seconds; nothing else waits for Harnu. If Harnu could not write its hook to disk, every patch of a promoted session you open again can be denied: free some disk space or check the permissions of Harnu's data folder, then restart the session.

**What the guard does not cover.** It keeps the session to its role; it is not a security boundary:

- **Shell commands.** A command that writes a file runs, as in a promoted Claude Code session. So do the tools of your MCP servers. A patch that Codex runs from a shell is denied when Codex itself recognizes it as one; written another way it is a shell command like any other.
- **Text typed into a command that is already running.** Codex asks nobody about it.

Codex's own sandbox and questions still apply to all of these.

Good to know:

- Promoting restarts the session, as for Claude Code: the conversation goes on, and commands it left running end. When an agent arms the guard on a session it started, nothing restarts.
- A conversation opened with `/new` in the terminal does not have the hook. Its row shows no crown and no **Promote to orchestrator** until you quit Codex and open the row again.
- The guard works at once. The orchestrator instructions reach an existing conversation when Codex next compacts it.
- A promoted Codex session stays promoted, also after it ends. To turn that off, open the session again and use the same menu.
- With two copies of Harnu that keep separate data folders, Codex keeps the trust of only one of them.

## The terminal pane

Each session's terminal is a real xterm.js terminal, not a log viewer — it behaves like the terminal you already know:

- **Scrollback** holds the last 10,000 lines.
- URLs in the output are clickable links.
- Terminal graphics (Sixel / iTerm inline images, e.g. from tools that render charts or screenshots to the terminal) render inline.
- Drag a file or folder from your OS file manager onto the terminal to insert its absolute path at the cursor — handy for pointing Claude at something without typing the path.
- Copy/paste, font size, and line editing have their own shortcuts — see [Terminal shortcuts](#terminal-shortcuts) below.

**While a session starts**, a light in your theme's accent colour runs around its tab and terminal. If the start takes more than a moment, grey lines are also written down the pane, one on each row of the terminal and broken into words, with a soft glow in the same colour going down them until the session is ready. The lines are decoration, not a preview of your conversation. It means Harnu is starting Claude Code (a new session, a resumed one or a fork) and nothing has been printed yet. At the first output the light and the lines fade out together: after the lines, over a little more than half a second, so they dissolve into the text, and quickly when the start was too short to show them. It takes no clicks or keys: the terminal under it is already there, and what you type while it fades reaches the session. With two groups side by side, only the one that is starting lights up. A process that prints nothing keeps the light until it prints or exits. You won't see it on a plain terminal, on a session that is already running, or on one that kept running through a window reload. With your system's reduced motion setting on, there is no light and nothing moves: still lines, which go without a fade.

Switching away from a session doesn't stop it. Claude keeps working, output keeps streaming, and scrollback keeps filling in the background — switching tabs only detaches the view, it never tears down the process. The terminal (and any background process it's running, like a dev server) only actually stops if you explicitly restart or delete the session, or quit Harnu.

### Running terminals in their own process

Every terminal runs in a separate process from the rest of the app. Set the environment variable `HARNU_PTY_HOST=0` before starting Harnu to keep them inside the app instead (that switch is going away).

If that process crashes, Harnu starts it again and tells you, once, how many sessions ended. Each of them ends the way a finished process does: a Claude session shows as ended and can be resumed, and a terminal or a side pane stays open with the line "The terminal process restarted". Hibernated sessions are not touched.

If it keeps crashing (four times within a minute), Harnu stops restarting it and says so. Opening a session or a terminal then fails at once. Wait a minute and try again, which makes one more restart, or restart Harnu. If the process stops answering while terminals are running, Harnu leaves it alone, because killing it would end them, and tells you.

### Quitting Harnu

Quitting stops every terminal, and anything a terminal started in the background, within about three seconds, so a session that is mid-turn loses that turn. If Harnu is killed instead of quit, the shells get the hangup too, but a program that ignores the hangup can keep running. When you close the window (the X button) or quit (Ctrl+Q, the app menu) while at least one session is **working**, Harnu first shows a native prompt like "2 agents are still working". It lists the sessions by name (up to five, then "and N more") and says that quitting interrupts them.

- **Cancel** (the default) keeps Harnu, the window and every terminal exactly as they were.
- **Quit anyway** quits normally.
- **Don't ask again** (a checkbox) stops the prompt from appearing on later quits. Turn it back on in [Settings → General → Quitting](settings.md#quitting).

Only sessions that are actively working count. Idle, parked (hibernated), finished and errored sessions never trigger the prompt, so quitting with nothing running is instant.

**Unsaved files.** If any Markdown pane (a [quick note](notes.md) or any other Markdown file) has unsaved edits, Harnu always asks before quitting, even if you turned confirm-on-quit off. The prompt names the files, then lists any working agents below them, since quitting interrupts those too. Its buttons are **Cancel** (the default) and **Quit without saving**, and it has no **Don't ask again** checkbox: losing work is not a preference. See [Quick notes](notes.md) for how unsaved edits are protected. **Restart now** on an "Update ready" toast asks the same question before anything closes, worded for a restart (**Restart anyway**, **Restart without saving**). **Cancel** keeps everything open and keeps the toast; the update then installs the next time you quit. After a yes, Harnu restarts without asking again. A system shutdown or logout never asks. It is a native dialog, so it appears even if Harnu's window has stopped responding.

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

### Tab groups

The main area shows your sessions as **tabs**. Each folder has its own layout of **tab groups**: a group is a row of tabs (the strip) with the session of its active tab under it. Opening a session from the sidebar focuses its tab, or adds one to the group you used last. Each folder keeps its own layout, and Harnu brings it back after a restart (a session resumes only when you first show it). Removing a folder from Harnu forgets its layout; a worktree that Cleanup shelved keeps it for when it comes back.

- **Tabs.** Click a tab to show its session. The group you are working in marks its active tab with a thin accent line along the top; the active tab of every other group keeps its lighter background without the line, so you can tell at a glance where your keys go. From the keyboard, `Tab` reaches the active tab of a strip, the left and right arrow keys move to the other tabs, and `Home` and `End` jump to the first and the last; the keys stay on the strip until you press `Enter`, which sends them to the session, and they never also move the sidebar's keyboard cursor. A click on a tab sends your keys straight to its session, so you can type at once. The small `x` closes the tab: the session **keeps running**, and its row in the sidebar opens it again (`Cmd/Ctrl+W` closes the active tab the same way). The first time you close the tab of a running session, a short note reminds you of this (it waits while a browser page is on screen, and comes back on a later close if a page covered it before you read it); to end a session, use **Close terminal** in its right-click menu. The `x` is always there on the active tab and appears on the others when you point at them; nothing in the strip moves when you do.
- **Split.** The split button at the right end of a strip opens a new group **to the right** and moves the active tab there; hold **Shift** to open it **below**. With a single tab the new group opens empty. A group never gets smaller than 280 by 160 pixels: a split that would break that is refused with a short notice, a divider stops there, and a window too small for all your groups scrolls instead of squeezing one of them.
- **Resize.** Drag the gap between two groups to resize them. Double-click the gap to share the space half and half again.
- **Maximize.** Double-click the empty part of a strip, or press `Cmd/Ctrl+Shift+M`, to let that group fill the main area (on macOS the empty part of a top strip is the window's title bar, so there use the shortcut; see below). Do it again to bring the others back; opening a session whose tab is in another group brings them back too.
- **Many tabs.** Tabs shrink to a minimum width, then the strip scrolls sideways (the mouse wheel scrolls it too) and brings the active tab into view when you pick it, when its group gets narrower, when Harnu starts again and when the active tab grows to show its whole title; if you scroll the strip by hand, it stays where you put it until then. `+`, the split button and the dots never scroll away.
- **Rename.** Double-click a session tab's title to rename the session in place: type, then press `Enter` (or click elsewhere) to keep it, or `Esc` to put the old name back. **Rename** in the session's right-click menu in the sidebar and the `session.rename` shortcut do the same on the tab. A terminal's title can't be renamed.

#### `+` and the dots

There is no bar above the tabs any more: every strip carries its folder's actions, and each acts on **the group whose strip you used**, even when another group was the one you were working in.

- **`+`**, right after the last tab, makes something new: **New session** (the usual New session dialog), **Terminal**, **Browser** (adds a page to the browser you used last; **Shift**+click always opens a new browser) and **File…** (opens the file browser with its search field ready; the file you pick opens as a tab, or the tab that already shows it comes forward) and **Today's note**.
- **The dots** (`…`), at the right end of the strip, open the folder's views: **Roadmap board**, **PR stack**, **Review this branch**, **Walks** and **Explorer**; then, under a divider, the ways out of Harnu: **Open in your editor** (named after the editor you chose in Settings) and **Pull requests on GitHub** (greyed out, with the reason on hover, for a folder whose `origin` is not on GitHub).
- **From the keyboard.** Press `Enter`, `Space` or the down arrow on `+` or the dots to open the menu; move with the arrow keys, `Enter` picks, `Esc` closes it and gives your keys back where they were. A row with a shortcut shows it at its right edge.
- **Elsewhere.** **Open in your editor** (again), **Open folder** and **All notes** are in the folder's right-click menu in the sidebar. Each menu has one job: `+` makes things, the dots open views and leave Harnu, the folder's right-click menu holds the folder's broader options, and a session's right-click menu acts on that session.
- **The mission pill.** When the session you are working in leads a [mission](missions.md), its tab shows a small pill after the title, such as `4/21 ⚠ 3`: steps done, steps in all, and how many things wait for you (a check when it is ready to close). Point at it for the full label; click it to open the Mission dropdown under it. The tab keeps one width so the pill never pushes the close button; a long title is shortened instead.
- **Hiding the sidebar.** The button at the left end of the sidebar toolbar hides the sidebar (`Cmd/Ctrl+B` too). While it is hidden, the top-left strip starts with the button that shows it again. On macOS that strip leaves room for the window buttons, and the empty part of the top strips moves the window when you drag it. It acts as the window's title bar: a double click there does what your Mac does for a title bar (zoom or minimize, as set in System Settings → Desktop & Dock), not a maximize of the group. A strip full of tabs keeps a little empty space for this. When no strip is on screen (no folder open, the folder page, a full-screen view such as Cleanup), a thin strip at the top keeps both.

#### Moving tabs and tab keys

- **Drag a tab** to move it: drop it between two tabs of any strip, on the middle of a group to add it there, or near an edge of a group to split that group and give the tab the new half. A line or a shaded box shows where it will land, over terminals and browser pages too. Press **Esc**, release it outside the window or switch to another window to cancel: nothing changes. A moved tab keeps everything: its shell, its page, its scroll and its unsaved edits.
- **Middle-click** a tab to close it (nothing gets pasted).
- **Right-click** a tab for **Close**, **Close others**, **Split right**, **Split down** and **Expand to window**. On a session's tab the session's own actions follow, except **Open in new tab** (it is in a tab already); point at **Promote to orchestrator** to read what it does. The menu always fits the window and scrolls inside itself when the window is short.
- **Keys**, from anywhere (a terminal and a browser page included): `Ctrl+PageDown` / `Ctrl+PageUp` show the next / previous tab of the group you are in, `Cmd/Ctrl+Shift+W` closes the tab in front, and `Cmd/Ctrl+Shift+T` reopens the last tab you closed in this folder, in its group and place. A session is never started twice: if its tab is already open, it is shown. A closed shell comes back as a new shell in the same folder, and Harnu tells you so. **Split right**, **Split down** and **New tab menu** have no keys by default; set them in Settings → Keyboard Shortcuts.
- `Cmd/Ctrl+W` closes the tab you are working in, whatever it shows: a session, a terminal, a file (which asks first when it has unsaved changes) or a view. Closing a session's tab does not stop it: Claude keeps running and the session stays in the sidebar. On macOS `Cmd+W` works from inside a terminal too. On Linux and Windows a terminal keeps `Ctrl+W` for the program running in it (it deletes the previous word), so use `Ctrl+Shift+W` there. In a browser page it closes the page. It never closes Harnu's window; use the window's own button or Quit for that.
- `F6` and `Shift+F6` move the keyboard between groups, into a browser page and back out of it. Clicking in a page makes its group the one you are working in.
- When the web page you were typing in closes or is hidden, your keys go to the tab that comes up in front (a session, a terminal, a file, a view or another web page), however the page was closed, so you can keep typing without a click. `Esc` on a tab's menu, a session's menu in the sidebar or the Mission dropdown, or a click on the mission pill that closes the dropdown, puts your keyboard back where it was, a web page included.
- A shortcut works from a web page too. When it opens something you type in or a dialog or menu, such as the jump palette (`Cmd/Ctrl+Shift+F`), the command palette, Settings (`Cmd/Ctrl+,`) or the Mission dropdown, your keys go there, and `Esc` gives them back to the page.
- A tooltip never takes your keys: while you type in a web page, a tooltip that reaches over it draws under the page. A page opened while a menu or dialog is open waits behind it and shows when it closes.

Side panes are tabs too (next section). The **Split layout** setting (side by side or stacked) and **tucking the session away** are gone: free splits replace them.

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

## The footer

The bar at the bottom of the window follows the **focused session**: the session tab you focused last in the folder on screen. It keeps following it while you work in a file, a terminal, a browser or a view of the same folder, even when another group shows a different session. Its left side shows that session's model, context, branch, effort, cost and lines, then your pasted images and links, and the restart notice when a session stopped reporting. An **Orchestrator** badge and the name of a custom provider sit right after the model, only when they apply (they used to be in the top bar).

Its right side is a row of icons, in this order: **Fleet**, **Claude status** (the coloured dot), **memory**, **Automations**, **Cleanup**, **GitHub**, **Usage**, and the **Activity** bell in the corner. Only **Automations** writes its state in words ("2 running", "1 need you"); the others show no number or word: the colour says the state (amber or red when something needs a look) and the tooltip says the rest, such as the reclaimable size, the calls left or the plan windows. Every icon is always there, so nothing appears later and pushes the others; one with nothing to report stays grey and says so in its tooltip.

## The Fleet

The **Fleet** icon (a stack of layers) at the right of the footer shows the state of every session you have running, from every folder. It has no number. Its colour is the most urgent thing happening: **amber** when a session needs you, **red** when one failed or has gone quiet for three minutes ("stuck"), **green** while agents work, gray when only finished sessions or nothing is left. Hover it for the counts in words, for example "Fleet: 2 need you, 1 failed, 8 working".

Click the icon to open the Fleet panel above the footer. It floats over the right end of the window and takes no room from your panes.

- Sessions that **need you**, **failed** or are **stuck** are cards: the name, how long it has been in that state, what it waits on (the whole pending command, the question, or the failure) and its folder. A card that needs you has an **Open in Needs you** link: it opens the sidebar's Needs you section on that session's row, where you allow, deny or open the session to answer. The panel itself never answers anything. Click the rest of the card to open the session.
- **Working** and **done** sessions are one line each, and all of them are listed: the panel grows to fit, then scrolls. If you prefer a shorter list, set **Rows before folding** in the filter popover (1 to 20, or **All**, the default): the rows past that number fold into one line such as "4 more working · 2 done"; click it to see them all. Cards never fold.
- Archived and idle sessions are not listed, and the sidebar's filter does not change the list.
- Click a card or a line to open that session; the panel closes.

The arrow button in the panel's header turns the order around (newest first or oldest first), inside each state only: sessions that need you always come first and finished ones last. The filter button lets you hide whole states from the list, with each state's count beside its switch; **Rows before folding** is under them. The filter changes the list only: the icon's colour and its counts still see everything, and if it hides a session that needs you, failed or is stuck, the panel says "1 hidden by the filter" with **Show all**. Harnu remembers the order, the filter and the fold count, including the choices you made in the old Fleet rail.

The panel also **opens by itself** when a session you cannot see fails or gets stuck. A session that needs you (a tool call to allow or a question) never opens it: it lands in **Needs you**, with its sound and system notification, and `Cmd/Ctrl+Shift+A` takes you there. "Cannot see" means its tab is not on screen, something covers it (Cleanup, Automations or another full-area view), or the Harnu window is not focused. It opens within about two seconds, wherever you are in Harnu, even if the filter hides that state. It does not open for sessions that were already waiting when Harnu started (the icon's colour shows them), and a session that flickers between states opens it only once. A new failure always opens it, even from a session you just looked at and even in the first seconds after Harnu starts. When it opens for a failure, that failure's "Failed" toast goes away; the Activity bell keeps the row. Opening by itself never moves your keyboard: what you are typing in a terminal, an editor or a dialog keeps going there.

Over a browser page, the page turns into a still picture while the panel covers it, and keys you type meanwhile are dropped: they never land anywhere else. Click the page to close the panel: the page gets your keyboard back as soon as it is live again, and until then your keys are dropped too. Click anywhere else instead and the keyboard goes where you clicked.

The panel closes with its `x`, with the Fleet icon, with `Esc` while you are in it, when you open a session, or when you click a browser page it covers. A click elsewhere does not close it, and other footer popovers open on top of it. Once you close it, it stays closed until a session fails or gets stuck again; if it opened by itself, it also closes when nothing has failed or is stuck anymore. While your pointer is over it, it never gets shorter, so what is under your pointer does not move.

## Return here: sessions waiting on you

**Return here** is a section at the bottom of the sidebar, above **Add folder** and under **Needs you** (see [Approvals](approval-inbox.md)). It shows only when it has something, and it starts folded: one line with the count and how long the oldest has been waiting. Click it to open it. It is global: a question from one project is never hidden while you are working in another.

With [Your move](settings.md#your-move) set to **Off** or **Observe**, it lists the sessions you probably forgot: waiting for input and not looked at for about ten minutes.

With **Live**, it lists **one row per session** that has something only you can unblock, the session that has waited longest first. The heading counts rows; hover it to see how many sessions and cards that is (`3 sessions, 5 cards waiting`). Open, the section is about 380 pixels tall (or 45% of the window height, whichever is smaller) and the rows scroll inside it; the heading stays in place.

Each row shows the session's name and folder, then the question that has waited longest, with how long it has waited (`47m`, `3h`, `8d`; hover the row for the exact clock) and, when the session has more than one card, how many. Click a row to open it: you see that oldest card in full, and the session's other cards as one-line rows under it. Click one of those to open it in place; nothing else closes. Click the row again to close it.

Cards from your [automations](automations.md) belong to no session, so they share one row named **Automations**. It opens like any other row, and each card in it keeps its own buttons.

The order holds while the section is open: a card that arrives meanwhile goes at the end, and the rows are sorted again the next time you open the section. When you deal with a card while the pointer or the keyboard is in the section, it stays where it is, dimmed, with what closed it in place of its buttons (**Already handled**, **Not for me**), so nothing under your pointer moves. It leaves a moment after the pointer and the focus leave the section. For the same reason, a card that arrives for a session you have open is not drawn while you are in the section: the session's count and the heading's tooltip count it right away, and it shows up at the end of that session when the pointer and the focus leave (or when you close and open that session again).

The section shows the first 50 sessions, and an open session its first 25 cards; a **Show … more** button at the end adds the next ones. With the keyboard the section is one stop: **Up**, **Down**, **Home** and **End** move between rows and the **Show … more** buttons, **Enter** or **Right** opens a row (Right again goes into its buttons), **Left** or **Esc** goes back. **Enter** on **Show … more** adds the next ones and moves the focus to the first of them. After you deal with a card, the focus moves to the session's next card, then to the next session, then to the heading. These keys stay in the section: they don't also move the sidebar's cursor. Shortcuts with **Ctrl**, **Cmd** or **Alt** still work from inside it.

An open card shows its context, then its kind (Decide, Go / no-go, Provide, Do or Check) and what it blocks, then its buttons.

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
and expands it instead. It works the same in a terminal tab next to a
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
- Per-session toggles: **Remote Control** (bridges the session to your phone) and **Promote to orchestrator** (a one-line hint; point at it for the full explanation, see below). **No flicker** mode left the menu: it is still a command you can give a shortcut (`session.toggleNoFlicker`, under Sessions in the keybindings settings). The Roadmap board is in the folder's right-click menu and the strip's dots.
- **Archive** (reversible, just hides it from the default view) and **Delete** (destructive — asks for confirmation, removes the transcript from disk)

From the keyboard, `Shift+F10` opens the same menu for the row under the sidebar's keyboard cursor (or, with no cursor, the selected session; with no session, the active folder's menu), anchored at that row, with its first item focused — arrow keys and Enter take it from there. On a folder header it opens the folder's menu (with **Rename repo**, **Reset name** and **Clean up** for a repository); those three are also commands you can bind, see [Shortcuts](#shortcuts). On the idle-worktrees row it does nothing. On a Mac keyboard press `Fn+Shift+F10`, unless you set the F-keys to act as standard function keys.

`F2` renames a folder: with the keyboard cursor on a checkout row (or the header of a single folder) it opens **Rename folder** for that folder; with no cursor row, it renames the active folder. On a session row or a repository header it does nothing: rename a session with `Cmd/Ctrl+R`. On most Mac keyboards `F2` is the brightness key, so press `Fn+F2` unless you set the F-keys to act as standard function keys. (VS Code on macOS renames with Enter; in Harnu, Enter opens the cursor row, so rename stays on `F2` on every platform.)

### Promoting a session to Orchestrator

Any Claude Code session can be promoted to **Orchestrator** from this menu, and a [Codex session once you trust Harnu's hook](#a-codex-session-as-orchestrator). Promoting arms a guard that blocks the session from editing files directly outside its own memory/scratch area, and gives it a coordinator-focused system prompt — the idea being it plans and delegates work to other sessions or subagents instead of touching your code itself. A promoted session is marked with a badge on its row and a badge in the footer. You always have to promote it manually from this menu to get the coordinator system prompt — but the guard half can also be armed live, mid-conversation, by a session Harnu spawned for agent work (on itself or on another such session); a session you opened by hand can't arm it on itself.

## Side panes as tabs

A shell, a browser, a file, a canvas, a folder's memory, the file browser and a guided walk each open as a **tab** in the group you are working in, next to your sessions. There is no separate panel on the right any more: split, move, resize and maximize them like any other tab.

- **Opening.** Terminal, Browser and File… in a strip's `+`, Explorer in its dots, and a note, open their tab in the active group and show it. A file or a browser page that is already open is shown again, not opened twice. **Open in new tab** on a session, a fork and the review companion open beside the group you are in, as a new group on the right. A session opened this way is the session itself, not a copy, and closing its tab leaves it running in the sidebar.
- **What the tab shows.** An icon for the kind of pane and a title: "Terminal" (numbered once a folder has more than one), the page title of a browser, the name of a file. Point at a tab to see the full path or address. A terminal an agent can reach shows the agent connection chip on its tab, with its Disconnect button.
- **Moving is safe.** A tab can be moved to another group, split or maximized without restarting what is in it: a shell keeps its scrollback and its process, a browser keeps its page and its own page tabs, a file keeps your unsaved edit.
- **Closing.** A pane tab's `x` closes the pane, as its old close button did: a file or a canvas with unsaved changes asks first, and a shell ends.
- **From an agent.** A pane an agent opens lands in the group you are in **without taking the screen**: the tab you are looking at stays shown, and the new tab carries a small accent dot until you open it.
- **After the update.** The first time Harnu starts with tabs, the side panes each folder had open come back as tabs of its active group, in the same order. Harnu only reads its old record of them and never deletes it. Terminals an agent opened are not brought back after a restart.
- **The Review's companion.** **Ask a fresh session** in a Review opens its companion as a tab beside the Review's group; closing the Review closes it.

### The board, the PR stack and Review as tabs

The [Roadmap board](roadmap-board.md), the [PR stack](pr-stack.md) and the [Review](review-pane.md) also open as tabs of the folder you open them from, focused in the group you are in. Each folder has one of each: opening one again (from a strip's dots, a menu, a link or a notification) brings its tab forward instead of opening a second, and switching folders never changes what an open one shows. Close one with its tab's `x`; `Esc` no longer closes them. A view whose tab is hidden stops refreshing and makes no GitHub calls until you show it again. System Monitor, Cleanup, Usage, Automations and Containers still take the whole working area, and `Esc` still closes them.

### Expanding a group to the window

**Expand to window** gives the group you are in the whole working area, with only the footer left around it. Bind **Expand the focused pane to the window** in Settings → Keyboard Shortcuts (it has no default key). To leave, press it again, press `Esc`, or press `Cmd/Ctrl+Shift+M`. Inside a terminal `Esc` still belongs to the program running there (Claude Code cancels with it), so from a terminal use the shortcut.

- **The sidebar hides** while the group is expanded. Open **Needs you** with `Cmd/Ctrl+Shift+A` to bring the sidebar back and exit the expanded view.
- **Nothing restarts.** The other groups stay where they are, covered; a shell keeps its process and a browser page stays loaded.
- **It is not remembered.** Expanded is per folder: leaving the folder or restarting puts the layout back to normal, and so does closing the last tab of the expanded group. `F6` visits only the expanded group.
- **Motion.** Maximize, expand and collapsing the sidebar animate for about a fifth of a second; dragging a divider never does. A browser page shows a still picture of itself while the layout moves. With **Reduce motion** on in your operating system, everything snaps.

### Moving between panes from the keyboard

- `F6` moves focus to the next group, in the order they sit on screen, and into what its active tab shows (a session or a pane). `Shift+F6` goes the other way. Both work while a terminal has focus, so the program running there no longer receives `F6`. While a group is maximized or expanded, only that group is visited. With a dialog, the command palette or a menu open, they do nothing. On most Mac keyboards press `Fn+F6` and `Fn+Shift+F6`.
- A Markdown, Memory, file-browser or canvas pane brightens its header text while it has focus. Terminal panes don't: their cursor already tells you.
- `Cmd/Ctrl+Shift+M` maximizes the group holding the focused pane, or restores it if it's already maximized.
- **Close the focused pane** has no shortcut out of the box (command id `pane.close`). Once you bind one, it closes the pane that has focus exactly like its tab's `x`: a Markdown or canvas pane with unsaved changes still asks before discarding them. Focus then moves to the next pane.

### The terminal toggle

**Toggle the terminal pane** (command id `terminal.toggle`) has no shortcut out of the box. Once you bind one, each press does one of three things in the current folder:

1. No terminal tab in the folder → it opens one.
2. A terminal tab exists but doesn't have focus → it shows that tab, restores a maximized group so the terminal is visible, and focuses it. If a view such as Cleanup or the usage overview covers the screen, it closes that view first.
3. The terminal already has focus → it goes back to the tab you were on before in that group.

It always reuses your first terminal tab; Terminal in a strip's `+` still adds another one every time. A terminal an agent opened is never taken by the toggle: if the only terminals belong to agents, the toggle opens a new one for you.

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
| `Cmd/Ctrl+W`       | Close the tab you are in; on Linux/Windows a terminal keeps `Ctrl+W`            |
| `Cmd/Ctrl+B`       | Toggle the left sidebar                                                         |
| `Cmd/Ctrl+Shift+A` | Open the sidebar's Needs you section; again to fold it                          |
| `Cmd/Ctrl+Shift+D` | Review the active folder's branch                                               |
| `Cmd/Ctrl+Shift+P` | Switch project (currently opens the command palette)                            |
| `Cmd/Ctrl+Shift+F` | Jump to a folder or session (press again to close)                              |
| `Cmd/Ctrl+Enter`   | Open the cursor session (or the selected one) in a split beside the current one |
| `Shift+F10`        | Open the right-click menu for the cursor row (`Fn+Shift+F10` on a Mac)          |
| `F2`               | Rename the cursor folder row, or the active folder (`Fn+F2` on a Mac)           |
| `F6` / `Shift+F6`  | Focus the next / previous pane, even from a terminal (`Fn+F6` on a Mac)         |
| `Cmd/Ctrl+Shift+M` | Maximize or restore the focused tab group                                       |
| _(unbound)_        | Expand the focused tab group to the window (bind it in Keyboard Shortcuts)      |
| `Alt+←` / `Cmd+[`  | Back to the previous session you viewed                                         |
| `Alt+→` / `Cmd+]`  | Forward again after going back                                                  |
| Arrow keys / Enter | Move and activate the keyboard cursor in the sidebar                            |

The folder actions — roadmap board, PR Stack, open in file manager,
open in your [editor](settings.md#editor), pull requests on GitHub, the file browser, and open a terminal —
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
click-only: neither has a command id.

The folder right-click menu works the same way. Its actions, including the two
groups behind **Show hidden sessions** (`folder.toggleOlder` shows or hides the
older sessions, `folder.toggleArchived` the archived ones) and the repository
entries on a folder header, have these command ids, all without a shortcut except `folder.rename` (`F2`):
`folder.rename`, `folder.newFolderTerminal`, `folder.toggleBranchAlias`,
`folder.bootOptions`, `folder.projectMemory`, `folder.memoryLocation`,
`folder.newSubfolder`, `folder.openSubfolder`, `folder.newWorktree`,
`folder.worktreeMd`, `folder.askAgentWorktreeMd`,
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

**Open approvals**, the footer's popovers and the Mission dropdown can be given a
shortcut as well, again with none out of the box: `inbox.open` (Open approvals —
opens Needs you, expanding the sidebar if it is collapsed), `view.activity` (the
Activity bell), `view.missionProgress` (the Mission dropdown, which opens under the tab of the
session you are working in, with or without a mission pill, also while its terminal has the keyboard), `view.pastedImages` (the pasted-images pill), `view.claudeStatus` (the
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
Cleanup, Automations, the System Monitor, Containers or the usage overview —
exactly like its **X**, including the review's side pane. It peels **one layer
per press**: a dialog, the command palette, a right-click menu, a footer popover or
the Mission dropdown open over the view closes first; then the view's own state —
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

The folder actions have no default chord. Their command ids are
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
- A handful of actions are reserved and can't be rebound: quit,
  toggle DevTools, toggle fullscreen, and "Open keybindings.json"
  (`Cmd/Ctrl+Alt+K`). There is no shortcut that reloads the Harnu window
  (`F5`, `Ctrl/Cmd+R` and `Ctrl/Cmd+Shift+R` never reload it, inside the DevTools
  window you open with `F12` included): a reload would end every running session. An old `app.reload` entry in `keybindings.json` is
  ignored with a warning.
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
