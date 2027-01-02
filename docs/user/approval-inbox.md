# Approvals

When a Claude session (or any agent acting through Harnu's [control server](agent-control.md)) wants to do something that changes state — start a session, create a worktree, write to project memory, move a roadmap card into dispatch — and that action needs your approval, it waits for you in **Needs you**, at the bottom of the sidebar: one place for every pending decision, instead of prompts scattered across whichever terminal happens to be open.

## Needs you

**Needs you** sits above **Add folder**. It shows only while something is waiting, and it starts folded: one line with the number of pending items and how long the oldest has been waiting. Click it to open the list; the list scrolls inside its own box when it is long. An agent confirm shows its prompt in up to two lines; expand it to read the whole request and to Allow or Deny it ([what it discloses](#reviewing-a-pending-item)). A double click on Allow or Deny answers that confirm only, never the one that takes its place. A tool call a Copilot CLI or Antigravity CLI session holds for you is a row too (see [Copilot and Antigravity tool calls](#copilot-and-antigravity-tool-calls-experimental)), and so is a request a Codex CLI session waits on (see [Codex requests](#codex-requests-experimental)). A session that asks you a question is a row too: the question, its folder and session, and a click opens the session so you can answer there. Agent confirms come first, then held tool calls and requests (Copilot's and Antigravity's expire in seconds), then sessions that need input. It never opens by itself. A new request plays its sound and raises a system notification and the number goes up, but nothing on screen moves until you ask.

Three things open it, and each one also expands the sidebar if you had collapsed it:

- clicking the system notification,
- `Cmd/Ctrl+Shift+A` (press it again to fold the section),
- **Open approvals** in the command palette.

With the sidebar collapsed there is nothing new on the screen besides the Activity bell, the system notification and the count in the window title.

## What else tells you about the fleet

There is no separate status column. The sidebar tree says it: a ring on each folder, a dot on each session and a coloured bar beside a working checkout (see [Folders and worktrees](folders-and-worktrees.md)). Sessions that need your input or have failed are also gathered in **Needs attention**, pinned above the folder list (see [Sessions](sessions.md#needs-attention)). The **Fleet** icon in the footer opens a panel with every running session. A session that waits on you is listed there as a card too, but you answer it in Needs you: the card's **Open in Needs you** link opens this section on that session's row (see [Sessions](sessions.md#the-fleet)).

## Reviewing a pending item

A confirm that's been parked from a live session (because you weren't looking at its window when it needed you) expands into more detail: the exact prompt, any shell command it wants to run, its permission mode, and any non-default flags — reviewed before you decide, not after. This kind of row can also carry:

- An **"always allow this verb here"** checkbox. Checking it makes that specific verb (e.g. `create_worktree`) run without asking again, for that folder only, from then on — persisted so it survives a restart. It's unchecked by default for the more consequential verbs.
- A **dispatch checklist**, when a session has proposed a batch of roadmap cards to run (a "manifest"). Every card starts checked; you can uncheck individual ones before approving — unchecked cards are simply left alone, not denied — and adjust where each one runs (a plain session, a fresh worktree, etc.) before you commit to the batch.

If a session's window is focused when it needs a decision, you'll see the same information in a blocking dialog instead of Needs you — it can't be dismissed by clicking away or pressing Escape; only Allow, Deny, or letting its deadline lapse (which auto-denies it) closes it.

## Activity bell

The notification history lives in a bell icon in the **bottom-right corner of the footer** — reachable even when you don't have a session selected, since the history isn't tied to any one folder. The bell shows a small amber dot when there's anything in the list, and its tooltip says how many (for example "Activity — 3 unhandled"); clicking it opens a popover upward with every notification, newest first. It draws over the Fleet panel without closing it.

Each row shows a short title (and sometimes a longer description) with a colored bar on the left marking its kind — success, warning, danger, or a plain info notice. If a session posted the notice itself, it's marked "Session says." Short text always shows in full; if it's long enough to need clamping, you'll always see an expand arrow rather than text quietly getting cut off.

When the same piece of work reports again, the bell doesn't pile up rows. If a session tied to a mission step or a roadmap card finishes, or needs you, a second time within 10 minutes of the last notice of that kind, Harnu keeps the one row, moves it to the newest time and adds a small "already reported · ×N" line under it. A different step or card, a different kind of notice (finished versus needs your input), or a repeat after more than 10 minutes gets its own row, and a session that isn't linked to any step or card is never folded. Dismissing a folded row removes it entirely; the next notice starts a fresh one. The toast and the OS notification still appear each time — only the history is tidied.

Clicking a row jumps to the session it's about — revealing and scrolling to it in the sidebar, not just switching tabs — and removes it from the list. Hovering a row swaps its timestamp for a small × so you can clear it without navigating anywhere, and "Clear all" empties the whole list from the popover's header. There's no read/unread state to track — being in the list is the only signal; once you've dealt with a notice (or just don't need it anymore), dismissing it is the only action.

## Mission grants

Rather than approving a fan-out one call at a time (say, a session creating five worktrees in a row), a session can ask for a **mission grant**: a single approval that covers a specific goal, a set of folders, a specific list of verbs, a budget (how many actions it covers), and a time limit. Approve it once, and every matching action within that scope runs without a further prompt until the budget or the timer runs out — anything outside that scope still asks normally. Live grants are listed in **Settings → MCP**, each with its goal, how much of the budget is left, the minutes remaining and a **Revoke** button if you want to cut it short early.

## Claude Code permission prompts

Claude Code handles its own permission prompts in the session's terminal. Harnu never answers them, so a Claude Code session never gets an Allow / Deny row in Needs you. To have Claude Code review tool calls automatically, use its auto mode. This applies to sessions started inside or outside Harnu. Settings → Clients shows this as **In the client** in Claude's Approval Inbox row.

## Copilot and Antigravity tool calls (experimental)

A Copilot CLI or Antigravity CLI session Harnu starts sends each tool call to Harnu before it runs, and Harnu holds it in **Needs you** for a few seconds. The row shows the tool and its main argument in full (for example `bash(npm run migrate -- --step 3)`, or the file an edit writes to), and under it the client, the folder and the session, then its buttons. A new row plays the "needs you" sound and raises a notification, under your notification settings, unless the session was already waiting for you:

- **Allow** runs the call.
- **Deny** blocks it, and the client shows "Denied in Harnu" beside it.
- **No answer within 3.5 seconds** (or anything going wrong on Harnu's side): Harnu answers nothing and the client asks you in its own prompt, as it would without Harnu. Harnu never allows a call you did not allow.

**Allow appears only once the whole call is on screen.**

- **The line shows everything** (one command, or one file path): the row has **Allow** and **Deny** at once.
- **The call has more than the line shows** (a second argument, a file edit's old and new text): the row has **Show full call** and **Deny**. Opening it lists every argument by name with its whole value, and then **Allow** appears. It appears after **Deny**, so the opened row reads **Deny**, **Allow**: Allow never takes the spot where Deny was. Opening answers nothing and does not open the session. For example, `github-delete_repo(reason=tidy)` opens to `reason: tidy` and `repo: org/www`.
- **Harnu cannot read the call** (its arguments are not in a form it understands, or no tool is named): the row says so and offers **Deny** only. To allow it, let the row time out and answer in the client's own prompt.

- **The call has a hidden character**: Harnu writes it out, so a character that reverses the text shows as
  `\u{202E}`, and the row has **Show full call** and **Deny** first. Harnu writes out marks that change the direction of
  the text, zero-width and control characters, spaces that are not plain spaces, and characters that have no agreed
  picture (private-use ones, such as the icons of a terminal font, and unassigned ones). Accents, right-to-left scripts
  and emoji show as usual. A few languages, such as Persian and Hindi, use some of these marks in ordinary words: they
  are written out too, and cost you one more click.

Some things can still mislead you, so read a command you did not expect with care:

- **Look-alike letters are not marked.** A Cyrillic "а" looks like a Latin "a", and the row shows it as it is.
- **Text around right-to-left letters can be drawn in another order** than the one it runs in.
- **A rare letter your font has no picture for** can look like a blank.

**Line endings.** When you open a file edit whose lines all end the Windows way, the row says "Windows line endings (CRLF)"
once above that text. If only some lines do, it shows each carriage return as `\u{D}` instead. An edit that changes only the
line endings therefore looks different before and after. Codex is the exception: it sends such a patch without its changes,
so its row says "empty". In a command, a carriage return is always written out. An
Antigravity edit shows `\u{D}` at every such line end, unless Harnu knows the tool by name as a file tool.

A double click answers one row only, never the row that takes its place.

A few arguments that change nothing about what runs do not count: Antigravity's `WaitMsBeforeAsync` and `toolSummary` on a command. The opened row lists them too.

The 3.5 seconds include the time you spend reading an opened call. If they run out, the client asks you itself.

The row leaves Needs you when you answer, when its 3.5 seconds run out, and when its session ends. Clicking a row that already left does nothing except say "That request already timed out. The client asked in its own prompt." Clicking the call itself opens the session. Needs you is the fast path while you're watching, not a queue to come back to later.

This works only while the client is turned on (see [Settings → Experimental clients](settings.md#experimental-clients)) and the client reports that it can gate every tool call.

A Copilot call to an MCP server's tool (named `server-tool`, for example `github-create_issue`) waits at a later point than a built-in tool such as `bash`: Copilot checks it once more before it runs, and only that check can let it through. So Harnu holds an MCP call there, as one row, and your Allow or Deny answers Copilot's own permission question. You see one row per call, never two, with the same 3.5 seconds and the same fallback to Copilot's own prompt.

## Copilot CLI sessions (experimental)

With the experimental Copilot client on ([Settings → Experimental clients](settings.md#experimental-clients)),
a Copilot CLI session Harnu starts runs Harnu's own Copilot plugin, so Harnu follows whether the
session is working, waiting on you or idle, and holds each tool call for you in Needs you (see
[Copilot and Antigravity tool calls](#copilot-and-antigravity-tool-calls-experimental)). When you do
not answer in time, Copilot asks you itself, in its own terminal.

- **If Harnu cannot be reached, Copilot denies the call.** With Harnu quit, frozen or crashed, a
  Copilot session Harnu started refuses its next tool call ("hook exited with code 2") instead of
  running it unchecked, within about 10 seconds. So is a call whose answer does not come from
  Harnu: each answer carries proof of the request it answers, so another program that took Harnu's
  port after it quit cannot let a call through. The proof guards against that kind of mistake, not
  against a program of yours that sets out to imitate Harnu. Restart Harnu, or start the session
  again outside Harnu.

A Copilot session you start yourself, outside Harnu, never loads Harnu's plugin.

## Antigravity CLI sessions (experimental)

With the experimental Antigravity client on ([Settings → Experimental clients](settings.md#experimental-clients)),
Harnu follows whether an Antigravity CLI (`agy`) session it starts is working, waiting on you or idle,
and holds each tool call for you in Needs you (see
[Copilot and Antigravity tool calls](#copilot-and-antigravity-tool-calls-experimental)). Allow runs the
call even where your own Antigravity rules would ask; Deny blocks it. When you do not answer in time,
Antigravity's own rules apply, as if Harnu were not there.

Antigravity updates itself, and a new version may send a tool call in a shape Harnu cannot read. Harnu
never allows such a call: Antigravity asks you about it in its own prompt, and it never appears in Needs
you. Until a call it can read arrives again, the session's hover says "approvals are answered in the
client" and Settings → Clients shows **In the client** for Approval Inbox.

The first time Harnu cannot read a hook from a version, a tool call or any other, it posts one notice in
Activity. The notice names the version of the session that sent the hook, or says the version is
unknown, and the newest version Harnu was tested with.

Antigravity has no way to give hooks to one session only, so Harnu adds **one group, named `harnu`, to
Antigravity's global hooks file**, `~/.gemini/config/hooks.json`. Harnu edits only that group: other
groups, comments and spacing stay as they were, and Harnu never touches a file it cannot read as JSON.
It adds the group when Harnu starts with the client on, and removes it when you turn the client off.
This needs `agy` 1.5.30 or later. An older one reads Harnu's "no decision" as a refusal, so there Harnu
adds no group (and removes its own), and Antigravity answers approvals in its own terminal.
The group runs in every `agy` on your machine, but in one Harnu did not start it does nothing at once:
no question, no delay.

- **If Harnu cannot be reached, the call is denied.** With Harnu quit, frozen or crashed, the session's
  next tool call is refused within about 10 seconds instead of running unchecked. So is a call
  whose answer does not come from Harnu: each answer carries proof of the request it answers, so
  another program that took Harnu's port after it quit cannot let a call through. The proof guards against
  that kind of mistake, not against a program of yours that sets out to imitate Harnu.
- **Switching the group off is yours.** Set `"enabled": false` on the `harnu` group and Harnu leaves
  it off; Antigravity then answers its approvals in its own terminal and Needs you shows none.
- **Hooks in a repository still run.** A folder's own `.agents/hooks.json` runs beside Harnu's group,
  and a resumed conversation also runs the hooks of the folder it started in.

## Codex requests (experimental)

With the experimental Codex client on ([Settings → Experimental clients](settings.md#experimental-clients)),
a request of a Codex CLI session Harnu started shows in **Needs you** and in Codex's own terminal at the same
time. Answer it in either place. It waits as long as you need: there is no time limit.

- **Allow** lets this one request through; one for more permissions lasts until the end of the turn. **Deny** refuses it, and Codex goes on without it. To allow a kind of
  command for good, answer in Codex's terminal, which has that choice; see [below](#dont-ask-again-in-codexs-terminal).
- **Answered in the terminal, the row leaves.** A click that comes too late does nothing, and Harnu says so.
- **The row names the folder the command runs in**, and Codex's reason for asking when it gives one.

As for the other clients, **Allow appears only once you can see the whole request**: all that Codex tells Harnu
about it. A hidden character is written out here too, in the request, its folder and Codex's reason, and such a
request needs **Show full call** first:

| Request                                                                                             | What the row offers                                                                                                                                                                                      |
| --------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A command in the session's own folder                                                               | **Allow** and **Deny** at once.                                                                                                                                                                          |
| A command in another folder, or with anything more to it (such as text for a terminal that is open) | **Show full call** and **Deny**. Allow appears after you open it.                                                                                                                                        |
| A request for one network host                                                                      | **Deny** only, because Codex does not tell Harnu which command wants it. Its reason names the host. To let it through, answer in Codex's terminal.                                                       |
| A change to files                                                                                   | The line names the files. **Show full call** opens every file with its whole change. If Harnu cannot show the changes, **Deny** only.                                                                    |
| More permissions for the rest of the turn                                                           | The line names what is asked for, such as `network`, and the row names each part of it, as below. **Show full call** shows the details. Allow gives them until the end of the turn, and the row says so. |

**"If you allow it, it may run without Codex CLI's sandbox."** Without the sandbox a command can write to any folder
you can and use the network, also when the session is read-only. Codex asks about some commands because they want to
leave the sandbox. It asks about others because a rule in your Codex settings says so, or because it calls them
dangerous, such as `rm -rf`; those can stay in it. It does not tell Harnu why it asks, so the line is on all of them.
A command that asks for more access, below, keeps the sandbox with that access added, so its row does not have the line.

**A command can ask for more access than the session has**, when you turned on Codex's `exec_permission_approvals`
feature (it is off by default, and Codex calls it under development). Allow gives the command that access too, so the
row names each part of it on a line of its own:

- "Also asks for network access"
- "Also asks to write to /work/out", or "Also asks to read …". `/` is the whole disk,
  and a name that starts with a colon, such as `:tmpdir`, is Codex's own name for a folder. `:workspace_roots` is every
  folder the session works in.
- "Blocks reading …": a path the command is kept from.

A line break, a tab, two spaces in a row or a space at the end of such a path is written out, so `/work/a\u{20}` is a
folder whose name ends in a space. The folder line and the names of changed files do the same.

A request for more permissions has the same lines.

Harnu follows the links in these paths when the row appears and shows where they lead. It shows the path as Codex
gave it when a link leads to something that does not exist yet. The full call always shows it as Codex gave it.

Codex can also name a folder inside every folder the session works in. The row then shows where that is in each of
them, with links followed. When that is not certain, there is no Allow, as below: the path goes up with `..`, a link
leads to something that does not exist, Codex does not say which folders the session works in, or a subagent asks.

**If Harnu cannot read all of the access**, because Codex names a permission or a folder Harnu does not know or
cannot place, or because Codex left out what it asks for, the row says so and has no Allow, also after you open it. Answer it in Codex's own
terminal, or click Deny. The same goes for a request for more permissions.

- **In the first seconds after Harnu starts** a request can show as "Needs your input" only. Its buttons come once Harnu
  has checked which Codex version you have.
- **A subagent's request** shows under the session that started it, and leaves with that session.
- **If Harnu loses its connection to Codex**, its rows leave and nothing is answered; Codex's terminal still asks.
  Once connected again, a request that still waits comes back as a new row. One of a subagent does not: answer it
  in the terminal.
- **Only the conversation on screen asks here.** After `/new` or `/resume` in the terminal, a request of the
  conversation you left has no row until you return to it. Neither has one from a `/side` chat.
- **Other questions stay in the terminal.** When Codex asks you to choose something, asks before it calls a tool of an
  MCP server (Harnu's own verbs too; [with some permissions it does not ask](agent-control.md#harnus-verbs-in-a-codex-session-experimental)), or an MCP server asks for input, the row says the session needs your input, and a click opens it.

If you click in Needs you and answer in the terminal at the very same instant, Codex takes the first answer and does
not tell Harnu which one that was.

### Who answers

Codex can have a model answer its requests in your place ("Approve for me", or `approvals_reviewer = "auto_review"` in
its settings). With an OpenAI account it does so by itself when nothing in the settings says otherwise. **In a session you start,
resume or fork in Harnu, you answer**, whatever your Codex settings or those of a project you trust say. If settings your
organization manages still choose the model, Harnu does not open the session and says why.

A conversation you open with `/new`, `/clear` or `/resume` in Codex's terminal asks you as well, and so does one you open with
`/fork` from a conversation that did.

**One case does not ask you: a `/resume` with `goals` turned off in your Codex settings** (it is on unless you turned it off).
Codex then does not tell Harnu about the `/resume`. In a conversation made outside Harnu, a model can answer if that conversation or
your Codex settings have it do so. Harnu shows neither a request nor a warning. Open such a conversation from Harnu's sidebar instead.

**In a session an agent or an automation starts, a model answers**, because you may not be there. A session you start
with a click asks you, also one for a card. See [below](#when-a-model-answers-for-an-agents-session).

**Codex saves who answers with the conversation**, also with one you made outside Harnu and opened here with `/resume`. A script that goes
on with it (`codex exec resume`) has nobody to ask: Codex refuses the command, and the script still ends with exit code 0. To
have the model answer there again, choose "Approve for me" in that conversation, or add
`-c 'approvals_reviewer="auto_review"'` to the script's command: `codex exec -c 'approvals_reviewer="auto_review"' resume <id> "…"`.

What you choose in that terminal counts, and Harnu does not set it back:

- **Approve for me** in `/permissions` has the model answer in that conversation, with no row in Needs you. You get the
  requests back with **Ask for approval** in the same list, with `/new` or `/clear`, with `/resume` (not with `goals` turned off), or when you open the session again in Harnu.
- **Full Access** in `/permissions` has Codex ask nobody. Commands run without a question and without a row.

**When a model answers, the session's row says so**: a warning triangle at its right end, and the line "A model answers
this session's requests, not you." when you point at the row. Harnu looks when a conversation opens and each time Codex starts to
work, so a choice you just made in `/permissions` shows from the next prompt. A change counts from the next prompt too: the
warning stays until the turn a model answers for has ended. It is missing where the row
[does not follow Codex's terminal](sessions.md#codex-cli-sessions-experimental).

#### When a model may still answer

These cases matter only if your own Codex settings let a model answer, or, in a read-only session, let Codex write files. Without a
setting, an OpenAI account does let a model answer.

- **You send a message in a new conversation before Harnu has set it up**, because Harnu had lost its connection to Codex or you were
  faster. A model may answer that message's requests. Harnu connects again within seconds and then has the conversations it
  missed ask you, from the next prompt on.
- **Codex does not list what is open after a lost connection, or does not take Harnu's setting**, also after an ordinary `/new`. A model may
  answer your first message there, more of them while that lasts, and usually one more after it ends. After a lost connection Harnu tries again
  every few seconds, and with each prompt once you work in that conversation. After an ordinary `/new` it tries with each prompt.
- **Harnu cannot connect again at all.** This then holds for every conversation you open there. The conversation on screen still asks
  in its terminal. Quit that Codex and open the session again to go on with Harnu.

In a read-only session, such a message [can also write files](#what-a-read-only-session-keeps). What ran cannot be undone.

The session's row warns you. In the first case it does so only while the message runs, or after it ended if that was before Harnu connected
again. In the other two it is usually before the message, but sometimes only while it runs, for example when Codex gives no answer and
you send the message within 5 seconds. The row says one or more of these:

- "A model may have answered this session's requests, not you."
- "A model answers this session's requests, not you.", when Codex says that a model reviews them.
- "Harnu lost its connection to this session and no longer sees its requests.", when Harnu cannot connect again.
- In a read-only session, also where no model answers: "Started read-only, but it may have written files before Harnu could limit it.",
  or "Started read-only, but this conversation can write files." [What a read-only session keeps](#what-a-read-only-session-keeps) says
  when.

If Codex lists a conversation but cannot say what it is, for example because its file is damaged, Harnu still has it ask you, from its
next prompt on. Until Codex can say more, the row does not go there, so answer its requests in the terminal. In a read-only session
whose Codex settings never ask, such a conversation does not ask: a command that needs more is refused.

Two things of your own can still answer for you, and Harnu shows neither:

- **A hook of yours for `PermissionRequest`**, once you have trusted it in Codex. It can allow a command with no row in
  Needs you, in a read-only session too.
- **An app connected to your ChatGPT account** can have a reviewer of its own in your Codex settings
  (`approvals_reviewer` under `[apps]`). Harnu does not change that one.

### When a model answers for an agent's session

A Codex session that an agent or an automation starts, also for a roadmap card in a batch an agent submitted, runs in **auto
mode**: it works in its folder without the network, and when it wants more, Codex has a model decide (Codex calls this "Approve for me"). Nothing waits in Needs you.
Your Codex settings, and those of a project you trust, change none of this, neither to allow more nor less, except that a
[file your permission profile hides](sessions.md#files-your-codex-permission-profile-hides) stays hidden. Point at the row and it
says "A model answers this session's requests." There is no warning triangle, as this is how such a session is meant to run.

**The model can allow something you would not have.** What it refuses stays refused: Codex goes on without it and you are not asked.
It judges by your own `auto_review.policy` if your Codex settings have one, never by a project's. What it allows runs outside the
sandbox, so if your permission profile lists what Codex may read, that command can read a file outside the list. A file hidden with
`deny` stays hidden.

- **A saved Read only stays Read only.** If you saved that posture for the folder, or for all folders with no other one for this folder, the
  session changes no files, and you answer its requests, not a model. If the folder has **Bypass** saved and all folders have Read only, it is
  Read only too.
- **A Read only saved on a repository does not reach its worktrees.** What you save counts for that exact folder, and a worktree is another
  one, also one Harnu just made for a card. So an agent's session there starts in auto mode, and can write in the worktree. To keep agents'
  sessions read-only there too, save **Read only** for all folders, in Settings → Startup. Claude Code's saved options work the same way.
- **If no model can answer**, for example without an OpenAI account or because your organization does not allow it, the session asks you.
  Sometimes Codex says so as the session starts: you answer from its first request on, and the row says "No model can answer this session's
  requests, so you answer them." Often Harnu learns it only when the model fails for the first time: Codex refuses that one request, you
  answer from the next turn on, and the row says "No model could answer this session's requests, so you answer them from its next turn on."
  Either way Harnu tells you once in Activity. Harnu starts no turn for it, so if the session stopped over the refused request, tell it to go on. A
  subagent that was already running keeps the model until its turn ends.
- **When you start it, you answer.** That is so with a card's **Dispatch** button, and with a click on the row of an agent's session
  that never started, for example because Codex did not trust its folder. The session still works in its folder without the network,
  whatever your Codex settings say, until you open it again or open another conversation in its terminal. **New session** always gives you a session of your own, never the one an agent is starting.
- **A start that waits too long asks you as well.** If an agent's session is still waiting to start when the agent's request has ended
  (after about a minute or less), it can start later by itself. Then you answer, and it works in its folder without the network as above.
- **When you open the session again, you answer.** The model answers from the start the agent asked for until that Codex ends. After you
  restarted Harnu, a click on its row, **Done** in a walk or a comment on a page opens it; after Codex quit, **Restart session** in the
  row's right-click menu does. Its requests then come to you. It then uses the network and more folders if your Codex settings allow that. A message from another session
  opens no Codex session: it waits until you do.
- **You also answer in a conversation you open in its terminal** with `/new`, `/clear`, `/fork` or `/resume`. In a session an
  agent started, until you open it again, one of `/new` or `/clear` works in the folder without the network, plus any folders that
  `writable_roots` in your Codex settings names. In one you started, it has what your Codex settings say, or Read only if you chose that. `/fork` and `/resume` keep the sandbox
  the conversation had. What you send before Harnu has set a new conversation up follows your own Codex settings, and so does all you open
  there once Harnu [cannot connect again](#when-a-model-may-still-answer). The conversation is yours: other sessions cannot message it.
- **A saved "don't ask again" answer still counts**, see below: such a command runs outside the folder with no question, not even to the
  model. The hover card says so. So does a command that a hook you trusted allows.

To answer yourself in such a session, choose **Ask for approval** in `/permissions` in its terminal.

### "Don't ask again" in Codex's terminal

For a command, "Yes, and don't ask again" saves a rule in Codex's `rules` folder. **It applies to every later Codex session, in Harnu and
outside it, not only to the one you answered in.** A command that matches runs outside the sandbox, with no question and no
row in Needs you. A project you trust can bring such rules too, in its `.codex/rules`.

**A read-only session obeys these rules as well**: a saved answer lets that command run outside the read-only limits, so it can
change files. The session's hover card says so. To take an answer
back, delete its line from `~/.codex/rules/default.rules`. Rules that forbid a command, or have Codex ask first, apply in
every session too.

For a file change, "don't ask again for these files" saves no rule: it holds in that session, and a later one asks again.

### What a read-only session keeps

Read-only is a limit with exceptions: commands you saved "don't ask again" for, and those a trusted hook allows, run outside it,
without a warning.

A conversation you open with `/new`, `/clear` or `/resume` in the terminal of a read-only session is read-only as well,
except after a `/resume` with `goals` turned off: that conversation keeps the sandbox it had, with no warning. Codex saves read-only
with the conversation: one you made elsewhere stays read-only when you open it outside Harnu, until you change it there in
`/permissions`. `/permissions` can change it in the session too. When a session started read-only is in a conversation that can write, its
row shows the warning triangle and "Started read-only, but this conversation can write files."

This is also so for a past conversation that Codex kept as read-only, when you open it from the sidebar or fork it.

**What runs in such a conversation before Harnu has set it follows your own Codex settings**, or for `/resume` what the
conversation was saved with, so it can write if they let it. That is so for a prompt you send while Harnu has lost its
connection to Codex, one that is faster than Harnu, or one for which Codex did not take Harnu's setting. Harnu cannot prevent this. The row then says "Started read-only, but it
may have written files before Harnu could limit it." until you open another conversation there. From the next prompt on the
conversation is read-only, unless Codex still does not take the setting. If Harnu cannot connect again at all, every conversation you open
there follows your own Codex settings, and the row says "Started read-only, but Harnu can no longer limit it: it may have written files, and the next conversation there can too." until you open the session again. To rule it out for `/new` and `/clear`, make read-only the default in your own Codex settings.

In any other session, `/new` and `/clear` start with the sandbox and the approvals of your own Codex settings, and `/resume` keeps
those the conversation was saved with, as in a terminal outside Harnu.

## Where this fits together

The Approval Inbox is the human side of the gate described in more detail in [Agent control](agent-control.md) — that page explains what a session can actually do and why each action is or isn't gated; this page is about how you act on what it's asking for.
