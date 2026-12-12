# Windows check: Copilot CLI in Harnu (T545 D8)

This checklist verifies, on a real Windows machine, that a GitHub Copilot CLI session works in Harnu
end to end. It is the evidence for mission `mnt-c26088be`, step `stp-9`, criterion "A Copilot session
works end to end on Windows". The Copilot client stays experimental until it passes (plan
`docs/plans/2026-12-11-T545-D8-measure-windows-flag.md`, D-14).

You do not need to know how the Windows support was built. Run the items in order, tick each box, and
send back what each item asks for. An item that does not behave as written is a finding, not a
mistake on your side: write down what you saw and carry on with the next item when you can.

## What is unverified until this checklist runs

The Windows support was written on macOS by reading the code. Nothing below has run on Windows yet,
except what the `windows` CI job runs (the unit tests of these pieces, the PowerShell hook against a
local server).

1. **Finding Copilot.** Harnu maps the npm `copilot.cmd` shim to the native binary of the package
   `@github/copilot-win32-<arch>`, expected to be named `copilot.exe`. The name and the folder
   layout on Windows were not seen. Item W-2 records them.
2. **The hook.** Each hook entry in Harnu's Copilot plugin gains a `powershell` command next to the
   `bash` one. That Copilot 1.0.124 on Windows runs the `powershell` field, which PowerShell it uses,
   and that the event JSON reaches the script's stdin through the extra `powershell.exe -File` hop
   are all unverified. Items W-5 and W-6 check them.
3. **Session locks.** Harnu tells that a Copilot session started from the `inuse.<pid>.lock` file
   Copilot writes in its session folder. Whether Copilot writes it on Windows is unverified. Item W-4
   checks it: without it the session's dot stays dashed ("no signal").
4. **Folder matching.** Harnu now compares a Copilot session's folder ignoring case and slash
   direction on Windows. Item W-7 checks it.
5. **A proxy.** The hook calls `http://127.0.0.1:<port>`. A system or environment proxy that does
   not bypass loopback would make every gate deny. Item W-5 shows it if it happens.

What this checklist does not cover: Claude Code's own Windows gaps that existed before this work
(its compact-summary hook uses `curl`; `message_session` to a Claude session has no named-pipe
transport and answers `PEER_NO_SOCKET`). They are listed at the end.

## Before you start

- [ ] A Windows 10 or 11 machine (x64 or Arm64), with an account you can install software in.
- [ ] Git for Windows, Node.js 22 (the version in `.nvmrc`), and the Visual Studio Build Tools with
      the "Desktop development with C++" workload (`npm ci` rebuilds the terminal module, node-pty,
      for Electron, and that needs a C++ compiler and Python).
- [ ] A GitHub account with Copilot access, to sign in to Copilot CLI.
- [ ] Copilot CLI's real data folder must stay untouched. Before anything else, open PowerShell and
      save a listing of it (it may not exist yet; that is fine):

  ```powershell
  Get-ChildItem -Recurse -Force "$env:USERPROFILE\.copilot" -ErrorAction SilentlyContinue |
    Select-Object FullName, Length, LastWriteTime | Out-File "$env:TEMP\copilot-before.txt"
  ```

Keep one PowerShell window open for the whole check. Every command below runs in it, so the
environment variables you set stay set.

## W-1 Build Harnu

Build the integration branch of the agent-client work (`integration/T545-track-d`). If the pull
request that added this checklist is not merged yet, check out its branch, `feat/T545-D8-windows`,
instead.

```powershell
git clone https://github.com/junielton/harnu.git
cd harnu
git checkout integration/T545-track-d
npm ci
npm run build:unpack
```

- [ ] `npm ci` and `npm run build:unpack` finish without an error.
- [ ] `dist\win-unpacked\Harnu.exe` exists.

Send back: the last 20 lines of each command if one failed.

## W-2 Install Copilot CLI and record where it is

Use a scratch Copilot data folder, so the check never touches your real one:

```powershell
$env:COPILOT_HOME = "$env:TEMP\copilot-check"
$env:COPILOT_AUTO_UPDATE = "false"
npm install -g @github/copilot@1.0.124
where.exe copilot
Get-ChildItem -Recurse "$(npm prefix -g)\node_modules\@github" -Filter "copilot*" -Depth 4 |
  Select-Object FullName
copilot --version
```

- [ ] `copilot --version` prints `1.0.124`.
- [ ] Sign in: run `copilot`, follow its login prompt, then leave it with `/exit`.

Send back: the full output of `where.exe copilot` and of the `Get-ChildItem` line. This pins the
native binary's name and folder (unverified item 1).

If you also have Copilot from winget or a standalone installer, note its path from `where.exe` too.

## W-3 Turn the Copilot client on

Start Harnu from the same window, so it inherits `COPILOT_HOME`:

```powershell
& .\dist\win-unpacked\Harnu.exe
```

- [ ] Open **Settings → Clients**. The **Copilot CLI** row shows version `1.0.124`, not **Not
      installed**. (If it says Not installed, Harnu did not find the binary: send the W-2 output.)
- [ ] Turn the Copilot CLI switch on. Quit Harnu and start it again the same way.
- [ ] Settings → Clients still shows Copilot CLI on.

## W-4 Start a Copilot session

Make a test folder with a space in its name and open it in Harnu:

```powershell
New-Item -ItemType Directory "$env:USERPROFILE\Harnu check\example web" -Force
```

- [ ] Add the folder in Harnu (sidebar, **Add folder**).
- [ ] On the folder's tab strip, **+** → **New session**, pick **Copilot CLI** in the client picker,
      start it.
- [ ] Copilot asks whether to trust the folder; answer yes.
- [ ] Within about 5 seconds the session's row in the sidebar shows a normal idle dot, not a dashed
      ring. (A dashed ring that stays means Harnu never saw Copilot's lock file: unverified item 3.)
- [ ] Run `Get-ChildItem "$env:COPILOT_HOME\session-state\*\inuse.*.lock"` and send the output.

Send back: a screenshot of the sidebar row.

## W-5 Approvals reach the Inbox; allow and deny

In the Copilot session, type:

> Run the shell command `echo allowed > allowed.txt` in this folder.

- [ ] The call appears in **Needs you** (the Approval Inbox at the bottom of the sidebar), naming the
      session as `copilot:<id>`.
- [ ] Click **Allow**. Copilot runs it, and `allowed.txt` exists in the folder.

Then type:

> Run the shell command `echo denied > denied.txt` in this folder.

- [ ] It appears in the Inbox again. Click **Deny**.
- [ ] Copilot says the call was denied, with the reason "Denied in Harnu", and `denied.txt` does not
      exist.

Send back: screenshots of the Inbox row and of Copilot's denial line. If nothing ever reaches the
Inbox and Copilot asks in its own pane instead, the hook did not run (unverified item 2): run
this and send its output with the screenshot:

```powershell
Get-ChildItem -Recurse "$env:APPDATA" -Filter hooks.json -ErrorAction SilentlyContinue |
  Where-Object FullName -like '*harnu-plugin*' | Get-Content
```

If every call is denied at once without reaching the Inbox, check for a proxy
(`netsh winhttp show proxy`, `$env:HTTP_PROXY`) and send that too (unverified item 5).

## W-6 Harnu gone means denied, not allowed

- [ ] Ask Copilot for another shell command (`echo late > late.txt`). While it waits in the Inbox,
      end Harnu from Task Manager (**End task** on Harnu).
- [ ] Within about 10 seconds Copilot reports the call as denied ("Harnu could not answer this
      approval"), and `late.txt` does not exist.
- [ ] Start Harnu again the same way as in W-3.

## W-7 Sessions started outside Harnu are listed

- [ ] Open a second PowerShell window, set the same `$env:COPILOT_HOME`, `cd` into the test folder
      using a different case and slash style than Harnu shows (for example
      `cd "c:/users/<you>/harnu check/example web"`), run `copilot`, send one prompt, then `/exit`.
- [ ] Within 30 seconds that session shows in Harnu's sidebar under the same folder.

## W-8 An agent starts a Copilot session

- [ ] Start a Claude Code session in the test folder and ask it: "Use the Harnu `create_session` tool
      to start a session in this folder with `provider: copilot` and the prompt `say hello`."
- [ ] A Copilot session appears and answers.

## W-9 An automation runs on Copilot

- [ ] In the same Claude session, ask: "Use `create_automation` to make an observe automation on
      provider copilot, model `auto`, every 60 minutes, `runOnBoot: true`, in this folder, with the
      prompt `List the files in this folder.`"
- [ ] Open the Automations screen (footer). Within a few minutes its first run shows `ok`.

## W-10 Messages (filled in after D7 merges)

D7 (messages to a session of any client) is not merged yet. This item is completed when it is.

## W-11 Claude Code still works

- [ ] A Claude Code session in the test folder starts, and a shell command it asks for appears in
      the Inbox and runs when allowed.

## W-12 The real Copilot folder was not touched

```powershell
Get-ChildItem -Recurse -Force "$env:USERPROFILE\.copilot" -ErrorAction SilentlyContinue |
  Select-Object FullName, Length, LastWriteTime | Out-File "$env:TEMP\copilot-after.txt"
Compare-Object (Get-Content "$env:TEMP\copilot-before.txt") (Get-Content "$env:TEMP\copilot-after.txt")
```

- [ ] `Compare-Object` prints nothing.

## Sending the results

Put the screenshots and outputs in one folder, note the Windows version (`winver`), the
architecture (`$env:PROCESSOR_ARCHITECTURE`) and the Harnu commit (`git rev-parse HEAD`), and give
them to the maintainer who runs the mission. Every item that failed goes with what you saw.

## Known Windows gaps outside this check

- Claude Code's compact-summary hook runs `curl … || true` through Claude's shell; it needs `curl` on
  PATH and a shell that reads `||`.
- `message_session` to a Claude Code session has no Windows transport (Claude Code uses a named pipe
  there); Harnu answers `PEER_NO_SOCKET`.
- CI runs only the agent-client unit tests on Windows: not the full suite, not a Windows build per
  pull request, and no Windows end-to-end test.
