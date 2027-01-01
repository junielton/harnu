# Settings

Settings is organized into tabs. Most are covered in depth on their own pages — this page is the map, plus the tabs that don't have a home elsewhere.

- **General** — app-wide preferences that don't fit a more specific tab, including the [editor](#editor) that **Open in {editor}** launches and [Show other agent CLIs as Unmanaged](#other-agent-clis).
- **Keyboard Shortcuts** — covered below.
- **Appearance** — pick a theme. Harnu ships 13 themes: nine dark (including Tokyo Night, Dracula, Catppuccin Mocha, One Dark, GitHub Dark, Gruvbox Dark, Nord) and four light (Light, Catppuccin Latte, GitHub Light, Gruvbox Light), plus a Monospace theme. Your choice is remembered across restarts. A theme installed via an [extension](extensions.md) shows up in the same grid, marked with a small puzzle-piece badge. See [Floating panels](#floating-panels) for how the window is laid out.
- **Startup** — your global [Claude Boot](claude-boot.md) defaults (model, effort, flags) applied to every session unless a folder or session overrides them.
- **Claude config** — a focused editor for your global `~/.claude/settings.json`: the handful of settings Harnu understands (model, cleanup period, permission defaults, and a few others) get real form controls with Set/Default indicators; anything else already in the file is still shown, just read-only, so an unfamiliar or newer setting is never silently dropped or overwritten. With an experimental client on as well, the tab is called **Client config** and opens with an **Options for** row: pick **Copilot CLI** to edit `~/.copilot/settings.json` (or the one under `$COPILOT_HOME`). Its controls cover model, reasoning effort, default permission mode, the Co-authored-by trailer, memory, auto update, theme, banner, Markdown rendering, beep and notifications. Harnu changes only the value you edited: comments, spacing and every key it doesn't know stay exactly as they were, and `hooks` is shown read-only. If the installed Copilot is newer than the version Harnu was tested with, the pane says so and stays read-only. Until Harnu has checked Copilot's version it also stays read-only, says it is checking, and unlocks by itself once the check answers. Pick **Antigravity CLI** to edit `~/.gemini/antigravity-cli/settings.json`. Its controls cover eleven keys: model, agent mode, tool permission, files outside the workspace, terminal sandbox, notifications, show thinking, verbosity, color scheme, editor mode and history size. Harnu changes only the value you edited and keeps everything else in the file; `permissions` and `trustedWorkspaces` are shown read-only and never written. It too stays read-only while the installed Antigravity is newer than the version Harnu was tested with. For either client, the page is also read-only while Harnu cannot find the client or read its version, and says which. A save keeps the file's permissions (a new file is readable by you only, and the `.backup` is never more open than the file), and a settings file that is a symlink stays one: Harnu writes to the file it points at, and refuses a link whose target is missing. Resetting a key keeps the comments around it. If the key is written twice in the file, Harnu asks you to remove one by hand, and it writes nothing whenever an edit would not come out exactly as asked. A list too long to sit beside its label, such as the color scheme, moves under it. Pick **Codex CLI** to see 16 keys of its `config.toml`, read only (see [below](#experimental-clients)). While a page has unsaved changes, the **Options for** row won't switch clients: save or discard first.
- **Endpoints** — the registry of custom Claude-compatible endpoints, covered in [Claude Boot](claude-boot.md#custom-endpoints).
- **Remote notifications** — push channels for session events (needs input, finished, failed): either an [ntfy](https://ntfy.sh) topic to your phone, or a generic webhook (which also happens to work directly with Slack/Discord incoming webhooks). You can pause notifications for a set period, and there's a "send test" button per channel so you're not guessing whether it's wired up correctly. This is separate from the OS notifications Harnu also shows locally.
- **MCP** — the agent [control server](agent-control.md), which is **on by default**. This is where the three ways to rein it in live: the server's master kill switch, the global **Ask before agent actions** toggle (off by default — agents act without confirmations), and the per-folder list where you can block agents in a specific folder. It also shows the audit log of everything agents have done.
- **Skills** — the skills Harnu ships and a per-skill on/off switch, globally or per project. Most are off until you turn them on; `walk` and `canvas` start on. See [Bundled skills](bundled-skills.md).
- **Mods** — a read-only list of the mods (Claude Code plugins with a hooks module) your sessions can load, and what each can do. It never switches anyone's mod; see [Mods](mods.md).
- **Memory** — where [project memory](project-memory.md) behavior is configured.
- **Hibernation policy** — covered below.
- **Your move** — whether Harnu checks sessions for something only you can unblock; covered [below](#your-move).
- **Usage history** — covered in [Usage](usage.md#usage-history-settings-tab); the working-days control for the daily budget is [below](#daily-budget).
- **Changelog** — renders this repo's `CHANGELOG.md` in-app, so you can see what shipped without leaving Harnu.
- **Cleanup** — the autopilot, what it cleans, the never-clean list and the background scan behind the [Cleanup](cleanup.md) screen; covered [below](#cleanup).
- **Containers** — the inspector's own background scan, its idle clock and the new-zombie notification behind the [Containers](containers.md#settings) view.
- **Claude Code** — renders Claude Code's own official changelog (fetched from Anthropic, separate from Harnu's own Changelog tab above). Claude's live service status (incidents, scheduled maintenance) is shown in the footer popover alongside your [usage](usage.md#the-footer-popover), not here.

## Notification sounds

**Settings → General → Notifications → Sound** turns Harnu's sounds on or off. It is the master for every sound in the app: with it off, nothing plays, including a session that asks for approval and a mission that waits on you. Harnu still flashes the window, shows the notification and adds the Activity entry; only the sound goes.

Each kind of event has its own sound, so you can tell what happened by ear:

| Sound                | Plays when                                                                                                                                                                                                               | Sounds like                          |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------ |
| **Asks you**         | a session needs your input, an approval is waiting in the Inbox, a mission waits on you (a blocker of yours, a request to join, ready to close, a criterion only you can mark, a re-scope, a decision, steps to confirm) | two notes rising                     |
| **Finished**         | a session finished its turn                                                                                                                                                                                              | a bright two-note jump up            |
| **Broke**            | a session failed, or `main` went red                                                                                                                                                                                     | two low, muffled thuds               |
| **Just so you know** | a pull request waits for review, a mission has checks due, your 5-hour usage window reset, the daily budget crossed 80% or 100%, a new Claude Code version                                                               | the soft chime Harnu has always used |

Under the **Sound** switch there is one more switch per kind. Turning off **Broke**, say, silences only the failure sound; the others keep playing. All four are on by default. If several things wait on you in one check, a mission plays only the most urgent sound once: **Broke**, then **Asks you**, then **Just so you know**.

Opening the **Close mission** dialog plays nothing: you just opened it yourself.

## Floating panels

The sidebar and tab groups sit in rounded islands with a 4px gap between them and around
the window edge. Every theme supplies a backdrop for the islands.

- The sidebar toolbar heads the sidebar as one bar at the top of the window.
- The sidebar is a stack of islands: the folder list with its toolbar (and **Needs attention**) joined on top as one box, then **Needs you** and **Return here** (each its own island, only while something is waiting), and a **dock** at the bottom with Add folder and Settings.
- Every tab group is its own island, with the same gap between two groups, side by side or one above the other, as between the sidebar and the groups. A tab strip is the top of its group's island.
- The Folder View, a full-area view such as Cleanup, and a group you maximized are one island across the whole area.
- A browser page stops just above the rounded bottom corners of its group, so the corners stay visible.
- Dividers draw no line at rest, between tab groups too. The gap itself is the drag handle: hover it and a short grip appears, then drag to resize or double-click to reset, within each group’s minimum size.
- The footer at the bottom stays a flat full-width bar; it is not an island.
- Collapsing the sidebar never closes the gap.

## Harnu mod

**Settings → General → Integrations → Harnu mod** is the switch for the small mod Harnu loads into the `claude` sessions it starts. It runs unsandboxed inside the `claude` process and talks only to Harnu on this machine; today it only observes, and Harnu still reads every fact the old way (hooks, the transcript, polling) as well.

- **On (default).** New sessions carry the mod once Harnu has shown you the one-time notice. A session you started before you saw it runs without the mod and says so in its state line.
- **Off.** Harnu stops using the mod at once: every running mod is switched off, and new sessions start without it. Turning the switch back on reaches new sessions only; running ones stay off until they restart. Off means hooks and polling, as before.

Under the switch you may see the folder the mod is loaded from (with a **Reveal folder** button) and at most one plain status line, for example that your Claude Code is older than 2.1.287 or newer than the last version Harnu tested (the mod then only observes), or that mods are turned off by a setting or by your organization's policy. None of these is a warning.

**The statusLine switch.** The mod can supply a session's cost, context and plan limits, but not eight figures: lines added and removed, thinking on or off, output style, the pull request, the model's display name, the session duration and the effort level. **Settings → General → Session telemetry (statusLine)** is still where those come from, so turning it off blanks them. The details are under [Where the figures come from](usage.md#where-the-figures-come-from).

The per-session state is in the hover preview and in the [System Monitor](system-monitor.md#what-you-see). If a session says `legacy` and you want to know why, see [Troubleshooting](troubleshooting.md#harnu-mod-legacy).

## Editor

A folder's right-click menu in the sidebar has **Open in {editor}** (and the folder's page has the same action in its **…** menu), which opens that folder in your editor. By default it launches VS Code with the `code` command. **Settings → General → Editor** changes that:

- **Presets** — VS Code, Cursor, Zed, Sublime Text, JetBrains (IntelliJ IDEA or WebStorm, whichever launcher Harnu finds), Neovim and Helix. The entry reads "Open in Cursor", "Open in Neovim" and so on, and on the folder's page it shows that editor's own icon. The row's hint names the command a preset runs (`cursor`, `nvim`, …).
- **GUI editors** (VS Code, Cursor, Zed, Sublime Text, JetBrains) start as a separate process, so they keep running when you close Harnu.
- **Terminal editors** (Neovim, Helix) open inside Harnu: a terminal pane in the selected session's split, running the editor in that folder. With only a folder selected and no session, it opens as a terminal for that folder instead. Quit the editor as you normally would; the pane stays open until you close it.
- **Custom…** — type a command with a `{path}` placeholder, for example `nvim {path}` or `code --reuse-window {path}`. Harnu splits it into arguments itself, with no shell involved: quotes group words, `{path}` becomes the folder as exactly one argument (so spaces or symbols in a folder name are safe), and a command without `{path}` gets the folder added at the end. `|`, `;`, `&&` and `$VARIABLE` have no special meaning. Switch on **Runs in a terminal** for a terminal editor; leave it off for a GUI one. A custom editor uses the generic `<>` icon and reads "Open in editor".

Harnu only looks for the command on your `PATH` (plus the usual install locations on macOS); it does not scan for installed editors. If it can't find the command, a toast names it and points back to this setting. For VS Code, install the shell command from VS Code's Command Palette ("Shell Command: Install 'code' command in PATH").

The choice is saved in `settings.json` and applies on the next click, no restart. The action also has a [shortcut](sessions.md#customizing-shortcuts) you can bind: `folder.openInEditor`.

## Other agent CLIs

**Settings → General → Show other agent CLIs as Unmanaged** is off by default. Turn it on and a folder terminal running Codex, Aider or another CLI Harnu recognizes on its screen is shown as **Unmanaged**: Harnu has no full support for that CLI, so it shows no state for it, sends no notifications about it and handles no approvals for it. See [Other agent CLIs in a folder terminal](sessions.md#other-agent-clis-in-a-folder-terminal) for what it looks like.

Harnu sends no telemetry about which CLIs you run. The choice is saved on this machine and applies at once.

## Keyboard Shortcuts

**Settings → Keyboard Shortcuts** is a point-and-click editor for the same `keybindings.json` covered in [Sessions → Customizing shortcuts](sessions.md#customizing-shortcuts) — you never have to open the file by hand. Open it straight on this tab with `Cmd/Ctrl+Alt+S` or **View → Keyboard Shortcuts…** (on macOS, **Harnu → Keyboard Shortcuts…**, right after Settings…).

- One row per rebindable action, showing its current chord. The folder actions (roadmap board, PR Stack, open in file manager, open in VS Code, pull requests on GitHub, Browse files, open a terminal) are listed too, along with the usage overview; they ship with no chord and read **Set a shortcut…** until you give them one. The two [Quick notes](notes.md) actions ship with chords: **New note for today** with `Cmd/Ctrl+Shift+N` and **All notes…** with `Cmd/Ctrl+Alt+N`. Settings itself opens with `Cmd/Ctrl+,`, which you can rebind here too. **Click the chord, then press the keys you want.** `Esc` cancels the recording (Settings stays open), `Backspace` unbinds the action.
- **Find a shortcut fast.** The search box at the top takes either words or a key combo. Words match an action's name (in your app language), its chord or its id: `session`, `palette`, `sidebar`. A combo — anything with a `+` or a modifier, an F-key, `Esc`, or a Mac symbol like `⌘K` — lists exactly the actions on that chord, so `Ctrl+K` answers "what is on Ctrl+K?" (on Linux and Windows `Ctrl` and `Cmd` count as the same key). A single key name such as `delete` or `left` does both: it lists actions on that key _and_ actions whose name contains the word.
- Rows are grouped under **Sessions, Sidebar, Folders, Views, Panes, Takeovers** and **App**; a group with nothing to show is hidden.
- The **Unbound**, **Conflicts** and **Customized** chips under the search narrow the list to actions with no chord, actions sharing a chord with another one, or actions you changed. Each chip shows how many such actions exist in total; turn on several and they combine with each other and with the search. When nothing matches you'll see **No shortcut matches.**
- Some combos can never fire for an action that has no native menu item: Shift plus a punctuation key (Harnu sees the shifted character instead, e.g. `<` for `Ctrl+Shift+,`), and on macOS Option plus a letter. The recorder refuses those, keeps the old chord, and says so under the row. A combo typed by hand into `keybindings.json` still loads.
- **Reset** on a row drops your override and restores the built-in default; **Unbind** clears the chord entirely. A row already at its default hides **Reset** (nothing to reset) but still offers **Unbind** — unless it has no chord at all.
- **Reset all** (top right) clears every override at once.
- If two actions end up on the same chord, both get a **conflict** badge naming the other. The chord still fires once — the first-registered action wins and the other stays inert — so nothing breaks silently, but you'll want to rebind one.
- Actions marked **not in terminal** have no native menu item, so a custom chord for them won't fire while the terminal pane has keyboard focus.
- Four actions — quit, toggle DevTools, fullscreen, and "Open keybindings.json" (`Cmd/Ctrl+Alt+K`) — are reserved and aren't listed. Session back/forward isn't listed either; it can't be rebound yet.
- **Open keybindings.json** (top right, or **View → Open keybindings.json**, or `Cmd/Ctrl+Alt+K`) opens the raw file in a split-pane editor when you'd rather edit the JSON directly. It needs an active folder to open the pane in.

Every edit writes `keybindings.json` immediately and applies live, so this pane and a hand-edited file always agree.

## Sidebar

The **General** tab has a SIDEBAR section that controls how the folder/session list looks and behaves:

- **Density** — **Comfortable** (default) or **Compact**. Compact tightens the sidebar's row heights, the session-row gap, and the left indent of session rows, so you fit more sessions on screen and give long names more room. It only affects the sidebar — nothing else in the app changes. Your choice is remembered across restarts.
- **Sort sessions by** — Attention, Recent activity, or Name.
- **Show sessions within** — hide sessions older than a window (All / 24h / 48h / 7d) inside each folder; the selected and live sessions are never hidden.
- **Active-elsewhere window** — how recently a non-pinned folder must have been active to show up in the "Active elsewhere" zone.

## Sidebar tab

**Settings → Sidebar** (right after Appearance) holds folder sorting and the sidebar tree switches. The switches are off by default. Your choices are remembered across restarts and apply to every folder.

- **Sort folders by** — Recent activity, Name or Manual. See [Arrange folders manually](folders-and-worktrees.md#arrange-folders-manually).
- **Deeper indent** — checkouts and the sessions under them sit 4 px further in, and the tree guide and the selected-session bar move with them. Works in both densities.
- **Group worktrees under main** — `main` stays on top, and every other checkout, the idle worktrees row and the Shelved section fold under one **Worktrees · N** row (N counts the other checkouts, the idle worktrees and the shelved ones). It starts folded; click it to open it, and Harnu remembers that per repository. See [Worktrees group](folders-and-worktrees.md#worktrees-group).
- **Show state on the Worktrees row** — greyed out until the first switch is on. The Worktrees row then takes the coloured bar of the worst session inside it: failed, then needs input, then working, and none when everything is idle, so a folded group still tells you when something needs you.

## Clients

**Settings → Clients** lists the agent CLIs Harnu can run sessions with. Each row shows the client's name, the installed CLI version or **Not installed** (with the install command to copy), and an **Experimental** badge where it applies. Claude Code is always on. An experimental client, today the GitHub Copilot CLI, Antigravity CLI and Codex CLI, has a switch: turning it on or off saves your choice, and a line under the list says **Applies after you restart Harnu.** until you do. The switch shows what you saved; the running app keeps what it started with, so an agent that asks for a client you just turned on is told it is off until you restart Harnu. If Harnu's own `settings.json` isn't valid JSON or can't be read, Harnu leaves it untouched and says it couldn't save. A client you install while Harnu is open shows its version the next time you open this tab.

While "Show other agent CLIs as Unmanaged" is on, a second list names the CLIs Harnu recognizes in a terminal but does not run (Codex, Aider). A client you turned on is only in the first list.

Below them, **What each client can do** is a table with one row per Harnu feature and one column per client. A check means the feature works with that client. Otherwise the cell says what Harnu does instead: **Hidden**, **Refused**, **Not delivered**, **Not registered**, or **Unknown** while Harnu has not read the client's capabilities yet. **Once its hook is trusted**, for Codex CLI's Orchestrator guard, means it works in a session after you trusted Harnu's hook in Codex; while Codex is on, a line under its row says [how to do that](sessions.md#a-codex-session-as-orchestrator). Every cell comes from what the installed client reports, the same data the rest of the app reads, so the table never disagrees with what you see elsewhere. The **Approval Inbox** row reads **In the client** for Claude Code, whose permission prompts Harnu never answers, and a check for Copilot CLI, Antigravity CLI and Codex CLI, whose requests wait for you in Needs you.

## Experimental clients

Harnu is learning to run agent CLIs other than Claude Code. The first is GitHub Copilot CLI, and it
is **off by default and not finished**. Turning it on lets Harnu read the installed Copilot CLI's
version and capabilities, lets agents name a Copilot session as `copilot:<id>`, and lets Harnu start
or resume a Copilot session in a terminal. Harnu follows whether a session it starts is working,
waiting on you or idle, and holds each of its tool calls for your Allow or Deny in Needs you for a few
seconds, after which Copilot asks in its own terminal (see
[Copilot CLI sessions](approval-inbox.md#copilot-cli-sessions-experimental)). You can start
one from the New session dialog's client picker (see [Choosing a client](sessions.md#choosing-a-client)),
and your Copilot sessions show in the sidebar.

When Harnu starts Copilot, it picks the session's id itself, keeps Copilot on the version you
installed (no auto-update), and never reuses an id Copilot already has. If the repository's
`.github/copilot/settings.json`, `.github/copilot/settings.local.json` or `.claude/settings.json`
sets `disableAllHooks: true`, Harnu logs a warning: Copilot then runs none of Harnu's hooks in that
folder, so Harnu cannot follow its sessions there.

**On Windows** the Copilot client is not checked yet. Harnu finds Copilot CLI there, including an
npm install, and runs its approval hook through Windows PowerShell, but nobody has run a Copilot
session on a Windows machine with it so far. If you try it, the
[Windows check](../dev/windows-check-T545-copilot.md) lists what to look at.

Harnu's hooks come in a small Copilot plugin that Harnu writes to its own user-data folder and passes
to the sessions it starts. The plugin finds Harnu through a file only your user can read, which
Harnu removes when it quits.

Turn it on in [Settings → Clients](#clients) and restart Harnu. The switch writes this key to
Harnu's own `settings.json` (in Harnu's user-data folder, not `~/.claude/settings.json`), which you
can also add by hand:

```json
{ "experimentalClients": ["copilot"] }
```

Or start Harnu with `HARNU_EXPERIMENTAL_CLIENTS=copilot` in its environment. Harnu reads the flag
once at startup. A value it does not understand is ignored and leaves the client off. Remove the key
and restart to turn it off again. Harnu never writes to Copilot's own folder (`~/.copilot`).

**Antigravity CLI** (`antigravity`) is the second experimental client, and it is further from
finished. It has its own row and switch in [Settings → Clients](#clients) (or set
`"experimentalClients": ["antigravity"]` or `HARNU_EXPERIMENTAL_CLIENTS=antigravity`, then restart).
While it is on you can pick it in the New session dialog and the **+** client menu, set its
[launch options](claude-boot.md#launch-options-for-another-client) and edit its settings file. While
it is off, Harnu only checks the installed version with `agy --version`. If `agy` is not installed,
the row says **Not installed** and gives the command to copy:

- macOS and Linux: `curl -fsSL https://antigravity.google/cli/install.sh | bash`
- Windows (PowerShell): `irm https://antigravity.google/cli/install.ps1 | iex`

**Antigravity CLI has not been checked on Windows yet.** Harnu has the Windows code, but nobody has
run it on a Windows machine, so it may not work there; on Windows, the client's row says so. There,
Harnu also cannot make the file that holds the secret behind its proof (`hook-proof-key`, in Harnu's
data folder) readable by you alone: it gets that folder's Windows permissions, which by default let
your account, administrators and the system read it, and so can any program that runs as you.

Unlike Copilot, it **does write to Antigravity's own folder**. While it is on, Harnu keeps one group
named `harnu` in `~/.gemini/config/hooks.json`, so Harnu can follow the sessions it starts and hold
their tool calls for your Allow or Deny in Needs you (see
[Antigravity CLI sessions](approval-inbox.md#antigravity-cli-sessions-experimental)). Harnu changes
nothing else in that file. It removes the group when you turn the client off, or at the next start
after you remove the key by hand, but only if Harnu wrote it there.

**On Windows, Harnu also runs the hook once** before it takes over approvals, because a PowerShell
policy (or no PowerShell) can stop the script while the group looks fine, and Antigravity then
ignores the hook and follows its own rules. The run gets 5 seconds, and a new session waits for it if
it is still going. It proves that Windows PowerShell runs Harnu's script and gets a reply out of it.
It does not go through Antigravity or `cmd.exe`, and it does not reach Harnu, so it is no proof that
an approval will arrive. Harnu runs it again after a failure at your next Antigravity session or
restart, or a few minutes later.

A line under the Antigravity switch names that file and says how the group is:

- **In place**: "Harnu keeps one hook group, harnu, in …".
- **Switched off**: you set the group to `"enabled": false`. Harnu leaves it that way.
- **Missing** or **edited**: Harnu writes it again at its next start.
- **Too old**: your `agy` is older than 1.5.30, so Harnu writes no group. Update it.
- **Unreadable**: the file is not readable JSON, so Harnu leaves it alone. Fix it, then restart.
- **On Windows only**: the line can instead say that Harnu is checking the hook, that the hook did not
  run, or why Harnu will not write its group (a `%` or `"` in the path of its script, or no usable path
  to Windows PowerShell). Approvals stay in Antigravity in each case.

In every state but the first, approvals stay in Antigravity's own terminal, and a new session gets no
[environment doc](sessions.md#sessions-of-another-client).

**A session keeps what it started with.** One started without Harnu's hook (the group off, or the
check failed) keeps its approvals in Antigravity, and its hover keeps saying so, even after this line
is normal again. To get the hook, close and resume a session that was resumed. A new session that
started without it never tells Harnu which conversation it is, so there is nothing to resume: close
it and start another one.

Antigravity updates itself. When the installed version is one Harnu has not tested, Settings → Clients
and the session's hover say "tested up to …" with the last
tested version, and Antigravity's settings are read-only in Harnu. The `harnu` group stays in place and
its hooks keep working. Sessions Harnu starts run standalone, never inside Antigravity's shared server.

**Codex CLI** (`codex`) is the third. Turn it on in Settings → Clients, or with
`"experimentalClients": ["codex"]` or `HARNU_EXPERIMENTAL_CLIENTS=codex`, and restart Harnu. To have more than one
client on in the file, name them together, as in `["copilot", "codex"]`. While it is off, Harnu only checks which version
is installed, in a folder of its own, when you open Settings → Clients or the New session dialog. Once it is on, Harnu starts Codex sessions, answers their
requests from Needs you and lists your past Codex conversations; see
[Codex CLI sessions](sessions.md#codex-cli-sessions-experimental) for what works and what does not yet. Each session runs
on a Codex server that Harnu starts and stops. It uses your own Codex sign-in and settings, and Harnu itself changes no
Codex settings file. **Client config** shows what is in it (the model, the sandbox, the approval policy, the folders a
command may write to and more), read each time you open the page, and changes nothing: Codex's own way of saving can
switch line endings and remove comments. Edit the file yourself, or use Codex. If the file sets a permission profile (`default_permissions`), that one counts and not the sandbox keys, and the page says so. A key the page does not list is not shown,
because it can hold a token, and neither is what a project's own `.codex` adds. Your own `developer_instructions` stay, with Harnu's text after them. **Harnu never makes
Codex trust a folder.** Codex would save a folder it does not know as trusted, without a question, when Harnu starts a
session there that can write, and the settings in its `.codex` could then run code. So before such a start Harnu asks
Codex which folders you trust, and starts nothing where Codex would save another one. (A folder with neither git nor a
`.codex` starts at once, for Codex saves nothing there. If your Codex settings have `project_root_markers`, that is so
only without one of those markers in the folder or above it.) It tells you to run `codex` there once and answer its
question, or names the entry to add to Codex's `config.toml` where that question would not help: in a folder below such
a marker, and where only a part of a project's `.codex` folders is trusted. **One exception:** a folder that you
trust yourself is refused too while a `.codex` above it, up to the repository or the folder with the marker, is not trusted. Codex would save
nothing there, but Harnu starts nothing until you add the entry it names. If Codex cannot read its own settings, or those of a
project you trust, Harnu names the file and starts nothing that can write. **In a git repository your answer counts for the whole repository**, with all its folders and worktrees
([one exception](sessions.md#codex-cli-sessions-experimental)). The check takes less than a fifth of a second. It runs a second Codex for that moment, in a folder of Harnu's own, without your
sign-in and without a request to a model. If you take the trust away in the few milliseconds between the check and the
start, Harnu does not notice. The conversations are saved where Codex always saves them.
Codex cannot run an [automation](automations.md#automations-on-another-client-experimental), and the Automations screen says why.

**Codex CLI does not run on Windows yet.** Harnu has no way to reach Codex's server there. On Windows its row says so and
its switch stays off and grey, Harnu never runs `codex`, and a start that an agent or a roadmap card asks for is refused
with that reason. If you turned Codex on in `settings.json` or with `HARNU_EXPERIMENTAL_CLIENTS`, it stays off there; Harnu
keeps your choice in the file. You can still run `codex` yourself in a folder terminal. macOS and Linux are not affected.

## Quitting

The **General** tab has a QUITTING section with one switch, **Confirm before quitting while agents are working** (on by default). While it is on, closing the window or quitting (Ctrl+Q, the app menu) shows a native prompt if any session is actively working at that moment, so you don't kill a turn by accident. See [Quitting Harnu](sessions.md#quitting-harnu) for what the prompt shows. The prompt's own **Don't ask again** checkbox turns this switch off; come back here to turn it on again. Unsaved Markdown files always prompt before quitting, whatever this switch says, and that prompt lists any working agents too. The choice survives restarts.

## Daily budget

**Settings → Usage history** has a **Daily budget** group that drives the `Today` row in the footer's usage popover — what that row actually means is explained under [Usage](usage.md#today--your-daily-budget).

- **Working days** — seven buttons, Mon through Sun. The days you tick are the ones your weekly allowance is split across; the default is **Mon–Sat**. Untick a day and it becomes a day off: the row still reports what you spent, it just stops measuring it against a budget.
- **Unticking every day switches the feature off.** That is a supported state, not an error — the readout drops to zero and the `Today` row disappears from the popover entirely.
- Below the buttons, a live readout — `5 working days → today's budget 12%` — pairs how many days you have ticked with what today's budget works out to, so the effect of ticking Sunday is visible without opening the footer. It previews the split as it stands right now, rather than the start-of-day figure the popover freezes, so once you have spent something today it reads a little lower than the popover. The popover is the number of record.

The alert lives in the other tab: **Settings → General**, in the **OS notifications** group, as **Daily budget alerts**. It is **on by default** and fires at most twice a day — once when you cross 80% of the day's budget, while it is still correctable, and once when you cross 100%. It does not repeat: the crossing is remembered across restarts, so relaunching Harnu mid-afternoon will not replay an alert you already saw, and a new day re-arms both steps. Turning the master **OS notifications** switch off silences it along with everything else.

## GitHub API budget

Harnu asks GitHub (through your `gh` login) about pull requests, CI and reviews, and every one of those requests spends **your** quota: 5,000 REST requests and 5,000 GraphQL points an hour, shared with every other session, script and monitor using the same account. Harnu keeps an eye on that budget so it never spends you dry.

- **It reads the budget once a minute** with `gh api rate_limit`, which GitHub does not charge for. If `gh` is missing or not signed in, Harnu treats the budget as unavailable and only looks again every ten minutes. It follows whichever of the two buckets (REST or GraphQL) has the smaller share left.
- **It counts its own calls** per feature — missions, PR Stack, Review, the shared pull request read, Automations, Cleanup, and (until older versions' stewards are gone) the mission steward — so it can tell what it spent from what the rest of your account spent. "Outside Harnu" is GitHub's figure minus Harnu's count, so treat it as an estimate. **Shared PR read** is the one pull request list that PR Stack, Review, your missions and your automations share on each repo, so it has a row of its own; **Review** is what only Review does, your read marks and the reviews you submit; **Automations** is what only automations read, such as notifications and issues.
- **Near the limit it slows down.** When the tighter bucket drops to **15 %** or less (10, 15 or 25 %), Harnu keeps mission PR and main-CI results for five minutes instead of one and pauses PR Stack's background refresh (pressing Refresh still reads GitHub, and opening the canvas takes the shared read while it is fresh). At zero it stops reading GitHub altogether, shows the last values it knew, and starts again by itself after the reset. If `gh` ever prints "rate limit exceeded", Harnu checks the budget at once: when a bucket really is empty it stops as above, but when you still have calls left (GitHub's separate "secondary" limit, which can hit with budget to spare) it only pauses its reads for a minute, or for the wait GitHub asks for, and carries on.
- **Your own actions are never held back.** Posting a review, merging, and marking a file viewed always go through.
- **Delivered missions are not checked on GitHub.** A mission that has been delivered keeps the pull-request and CI state it last had. A `Check delivered missions` switch (off by default) turns the checking back on.

### The footer icon

A **GitHub** icon sits in the footer, right of the Cleanup icon. Its tooltip says how many calls are left in the tighter bucket ("GitHub API budget: 4,112 calls left"). It turns amber while Harnu is slowing down and red once the limit is spent (the tooltip then says when it resets). While the budget is unavailable — `gh` missing, not signed in, or no answer yet — it stays grey, says so, and a click opens this pane.

Click it for the popover: the **REST** and **GraphQL** meters (they turn accent from 80 % used and red from 95 %, like the Plan usage meters), and **Who spent it · this hour** — a split bar of Harnu against everything outside Harnu, and one row per Harnu feature, which together add up to Harnu's number (short of one call at most: the lookup of your `gh` login has no row). While Harnu is slowing down the Missions row says _slowed_; once the limit is spent every Harnu row says _paused_, and a note explains what Harnu changed and when it resumes. **Details ↗** opens the Settings pane. When GitHub itself slows Harnu down while your buckets still have calls (its secondary limit), the note says _GitHub is slowing requests. Harnu resumes at 14:00._ and the icon's tooltip keeps the real number of calls left — it is not the same as running out. Esc or a click outside closes the popover.

### Settings → GitHub API

The tab shows the whole picture and holds the slow-down rules:

- **Tiles** — REST and GraphQL left (and when each resets), and the **pace** over the last 10 minutes: calls per minute, whether the budget lasts past the reset or runs out first, and how that splits between Harnu and everything else.
- **Last 60 minutes** — twelve 5-minute columns for the tighter bucket: Harnu, Harnu while slowed, and outside Harnu.
- **Who spends it · this hour** — each Harnu feature with its calls, its share and how often it checks (`1 min`, `on open`, `on event`, …). While Harnu is slowing down the old cadence is struck through next to the new one; delivered missions show as _not checked_.
- **Check delivered missions** — off by default.
- **Slow down below** — 10, 15 or 25 % of the tighter bucket.
- **Pause PR Stack auto-refresh** — on by default; the canvas then refreshes when you open it, not in the background, while Harnu is slowing down.
- **Tell me when it happens** — on by default: one toast when Harnu starts slowing down and one system notification when the limit is reached, each at most once per GitHub window.

Every control saves as you change it (to `github-budget-prefs.json` in Harnu's data folder; a missing or damaged file just means the defaults). The numbers for Harnu's own share are counts of its calls, and "Outside Harnu" is GitHub's total minus that, so it is an estimate. When the limit is spent, PR Stack says _GitHub API limit reached, resets at 14:00_ and keeps showing the last read.

## Cleanup

**Settings → Cleanup** is the one place that controls how Harnu cleans up after finished work. Every change saves as you make it, and the numbers you type are applied about half a second after you stop typing. If you type a value outside the allowed range, Harnu keeps the nearest allowed one and the field shows what it kept. The tab is the settings behind the [Cleanup](cleanup.md) screen, in five groups.

**Autopilot**

| Setting                             | Default | Range                      | What it does                                                                                                                                                     |
| ----------------------------------- | ------- | -------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Clean ready worktrees automatically | off     | on / off                   | Turns automatic cleaning on. The first cycle after turning it on only reports; automatic cleaning starts once you acknowledge that report on the Cleanup screen. |
| Run every                           | 1 hour  | 30 min / 1 h / 6 h / daily | How often the cycle runs. It is the same timer as the background scan, so this is the one interval setting for both.                                             |
| Grace period                        | 2 days  | 0 - 30 days                | How long a worktree must be quiet (no session activity, no container start or stop that Harnu did not cause) before it can count as ready to clean.              |
| Per-cycle cap                       | 20      | 1 - 200 worktrees          | The most worktrees one automatic cycle cleans. The rest wait for the next cycle. Cleaning by hand is not limited by it.                                          |

The autopilot rides the background scan, so it needs **Automatic background scan** (in the Scan group below) to stay on.

**What it cleans** (these switches govern the autopilot; cleaning by hand always asks first)

| Setting                                | Default | What it does                                                                           |
| -------------------------------------- | ------- | -------------------------------------------------------------------------------------- |
| Worktrees                              | on      | Off: the autopilot cleans no worktrees.                                                |
| Docker build cache and dangling images | on      | Off: no build-cache or dangling-image pruning. It never removes an image a stack uses. |
| Build cache max age                    | 7 days  | Build cache older than this is pruned (1 - 365 days).                                  |

**Docker volumes are always kept.** There is no switch for this: cleaning a worktree, by hand or automatically, never removes its volumes. Once the worktree is gone they appear in Needs review as orphan volumes, with their size and compose project, and you remove each one yourself. A removed volume and its data cannot be restored.

**Archives** (what every removal leaves behind in git; see [Archives and the trash](cleanup.md#archives-and-the-trash--cleanup-cleans-its-own-leftovers))

| Setting                       | Default | What it does                                                                                                                                                                                       |
| ----------------------------- | ------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Keep archives for             | 30 days | Archive refs older than this are offered for deletion on the Cleanup screen, after you confirm the list (1 - 3650 days).                                                                           |
| Expire archives automatically | off     | On: the autopilot itself deletes the archive refs older than the setting above. A deleted archive cannot be restored, and git frees the space on its next gc (Harnu never runs `git gc` for this). |

**Never clean**

A list of absolute paths (a repo or a single worktree) that Cleanup never touches, automatically or by hand. Type a path and press Enter or **Add**; click **Remove** beside a path to take it off. A relative path is refused, because it would protect nothing, and a path already on the list is ignored.

**Scan** (the settings of the older background scan, which also cover leftover branches and folders)

- **Automatic background scan** — on by default. Turning it off also stops the autopilot.
- **Notify when items become harvestable** — a quiet entry in the notification center.
- **Never delete remote branches** — a kill switch; Harnu refuses any remote deletion while it is on.
- **Protected branches** — extra branch names, comma-separated, that are never scanned.
- **Minimum age** — days to wait after a branch becomes harvestable before it is flagged.

The marks you set with **Keep**, and whether you have acknowledged the first report, are not settings: they are set from the Cleanup screen. Behind this tab is one file, `gc-prefs.json` in Harnu's settings folder (next to `reaper-prefs.json`); you do not need to edit it. The first time Harnu starts without it, it takes your earlier Cleanup interval and the Containers zombie threshold (which becomes the grace period) so nothing you configured is lost, and it never turns the autopilot on by itself.

## Containers

**Settings → Containers** now holds only what the [Containers](containers.md#settings) inspector needs for itself: its own background scan, the idle clock for stacks that do not run from a worktree, and the new-zombie notification. A stack that runs from a worktree is judged by Cleanup, so there is no setting for it here. A note at the top of the tab says so and has an **Open Cleanup settings** link.

## Your move

**Settings → Your move** is where you choose whether Harnu reads your sessions to tell when the ball is yours: a question left unanswered, a decision, a step only you can do. It is built in stages, and this first one is a way to watch it work before it ever interrupts you.

The mode has three values:

- **Off** — the default. Nothing is read and nothing is spent.
- **Observe** — when a session stops, Harnu reads what it wrote since the last check and asks two independent, isolated Claude calls whether anything is waiting on you, then one more call to write each card clearly (a short context, what it blocks, the options and a recommendation when the session gave one). If either detection call fails, Harnu uses the other; if the writing call fails or returns nothing, the cards are filed as the detection found them, and a card it leaves out is filed as found, never dropped. Two detections of the same item are merged into one card. What it finds is stored as a card and listed at the bottom of the tab. Nothing shows in the sidebar and nothing makes a sound.
- **Live** — Harnu checks sessions the same way, and lists what it finds in the **Return here** box at the bottom of the sidebar: one row per session, the one that has waited longest first, each with how long its oldest card has waited and how many cards it has. Click a row to open its cards. See [Return here: sessions waiting on you](sessions.md#return-here-sessions-waiting-on-you). For now the answer buttons on a card open the session instead of answering for you.

Each check uses your own Claude quota: about US$ 0.002 and several seconds across those calls, run in the background at low priority and never more than half your CPU cores at once. The calls are isolated: it has no tools, no settings and no project files, and it never answers or changes a session.

**Inspect selected session** runs one check on the session you have selected, so you can see a card appear without waiting for a stop. The result sits beside the button: checked, nothing new, skipped (the mode is Off, the folder is blocked for agents, or the session is archived) or failed, with the reason.

The list shows the cards Harnu stored, 25 at a time: open ones first and then the newest closed ones, with **Previous page** and **Next page** under it and the range you are looking at ("26–50 of 7,432"). Closed cards are kept for 7 days and then dropped, so the list never holds more than the cards still open plus the last week's closed ones. A card carries a kind (Decide, Go / no-go, Provide, Do or Check), the folder and session it came from, and the one-line ask, shown exactly as the model wrote it. The list is read-only: no card can be answered or dismissed yet.

### What files a card

With **Observe** or **Live**, a card is filed for each of these, with no button to press:

- **A finished turn.** Two seconds after a session stops, Harnu reads what it wrote and asks whether anything is waiting on you. This never delays the session: Harnu answers the stop first. Only sessions you have typed in are checked: one that an agent launched is left alone until you write in it, and the prompt it was launched with does not count.
- **A long turn that never stops.** A session that has been working for five minutes without a check is looked at again; what it finds is kept in a separate lane that stays hidden for now, and the real check still happens when the turn ends and reads everything from the last stop on. A check that fails is not retried for five minutes.
- **A session that died or could not be checked.** A stop on an error (rate limit, overload, billing) or a process that ended while a turn was still running files "Session stopped", even when the session shut down gracefully and Claude Code reported it finished first; a session Harnu failed to check files one "Could not check this session" for the whole run of failures. Your own Ctrl+C, closing the session and parking it are not deaths. A later good turn closes these cards.
- **A mission.** One card per mission, for the next thing it owes you: a red main after a merge, a blocker of yours, a re-scope to approve, a criterion only you can mark, pull requests to look over, a close to confirm or a session asking to join. When that is done the same card changes to the next one; the Mission dropdown still lists them all. A mission whose record has not changed in 7 days, or whose owner session no longer has a transcript, has no card. The card points at the mission's owner session and closes when the mission owes you nothing; it never changes the mission, and a child session's approvals and waiting-for-input items file nothing.
- **A question parked in a session.** A session waiting on `AskUserQuestion` or `ExitPlanMode` files a card that opens the session, whatever else the session wrote after asking. The card closes when the question is answered or the session next stops, and never because Harnu could not read the transcript. A normal tool permission does not file one: it stays in the Approval Inbox.

### When a card closes by itself

The queue is meant to hold only what you can still act on, so Harnu also closes cards without you:

- **A turn you typed in replaces the older ones.** When Harnu checks a finished turn of a session and you had written in the session since its earlier cards were filed, those cards close, including when the new turn needs nothing from you. A card the new turn repeats stays. While you have not replied, they stay: an agent working on, a subagent or a scheduled tick never closes a question you have not answered. A look at a turn that is still running closes nothing.
- **Seven days of nothing.** A card nobody added anything to for 7 days closes as **expired**. Harnu re-reading the same thing does not count. A mission card follows the mission's own record instead.
- **Nothing left to open.** A card whose folder no longer exists closes, and so does a card whose session transcript no longer exists. A "Session stopped" card is the exception: it stays while its folder exists, so a session that died is not lost with its transcript. A worktree that Cleanup shelved does not count as gone, since resuming one of its sessions brings it back. If Harnu cannot tell, the card stays.

Closed cards stay in the list for 7 days with the reason. The same rules run once when Harnu starts and the last two again every hour.

**Paused automations are cards too.** When an automation is paused because a sign-in (`gh` or `claude`) expired, because it failed 3 times in a row, or because one of its project folders was not found, that problem is one card, however many automations and projects it stops: a GitHub sign-in that pauses five automations is one card, and so is one folder missing from three. The card is closed by its cause, not by you: once Harnu's free sign-in check sees you signed in again, once you press **Try again** on the automation or turn it off, or once the folder is back or its automations no longer list it. None of the rules above closes it, and if you close it yourself it is not filed again for the same problem; if the problem comes back later, that is a new card. It is labelled with the first affected project, alphabetically, that has Your move on, and nothing is filed when every affected project has it off. Old delivery watchdogs keep their own single card. The card shows the one button that fixes it (**Copy command**, **Try again** or **Choose folder**), the same one the **Needs you** section of the [Automations](automations.md#needs-you) screen offers.

Archiving a session closes its cards, and so does removing its folder from the sidebar: only the cards of that exact folder, not those of a folder nested under it. Hiding a folder does not, and switching a folder off for Your move leaves its mission cards where they are. Harnu's own background runs (the auto-namer, the usage poller) are never checked, and with the mode **Off** nothing is read at all.

### Starting from the moment you switch it on

When you switch from Off to Observe or Live, Your move starts from that moment:

- Nothing written in a session before it is checked. The first stop of a session reads the most recent part of its transcript (up to 256 KiB), but leaves out every entry from before the moment you switched it on. An entry that says no time is kept, so nothing is lost on a guess.
- A session you last typed in before that moment is not checked at all, until you type in it again. From that message on it is checked as usual.
- The cards filed before that moment close, with the reason **started fresh**: a session's questions, the cards an agent filed with `your_move`, **Session stopped** and **Could not check this session**. Mission cards and questions parked in a session stay open, because they say what is owed right now and come back from their source anyway.

Going from Observe to Live or back does not move that moment. If Your move was already on when this shipped, it has no such moment and nothing was closed: use **Start fresh from now**.

**Start fresh from now** sits under the mode and moves the moment to now, with the same effect. It says how many cards it will close before you click. The click turns it into **Cancel** (in the same place, so a double click closes nothing) beside **Close N cards**, which says the number again; Esc cancels only this, not the whole Settings window. It is off while the mode is **Off**. The closed cards stay in the list below for 7 days with the reason **started fresh**, and a session that asks again gets a new card. If Harnu quits between saving the moment and closing the cards, it closes them the next time it starts.

## Hibernation policy

Harnu automatically parks (hibernates) idle sessions to keep memory use in check — see [System Monitor](system-monitor.md) for what a parked session looks like and how to park one on demand. This tab controls the policy behind that:

- **Max concurrent sessions** — how many sessions can stay live before the coldest one is parked to make room for a new one.
- **Idle threshold (cap)** — how long a session can sit unfocused before it's eligible for that eviction.
- **Idle threshold (sweep)** — how long a session can sit idle before a periodic sweep parks it regardless of how many sessions are open.

Edits save automatically and take effect on the very next hibernation check — no restart required.
