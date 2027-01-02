# Windows check: Codex CLI in Harnu (T545 F11)

For a real Windows 10 or 11 machine. About 30 minutes, most of it the build. It costs no model use: nobody signs in
to Codex and no model is asked.

**Harnu refuses Codex on Windows** (BUG-43): it says so, starts nothing and never runs `codex` there, because from the
code it cannot reach Codex's server ([the study](../studies/T545-F11-codex-measurement.md#windows)). So the check has
two parts, and neither starts a Codex session:

- **The way in** (W-2 and W-3): which connection to Codex works on Windows. It does not need Harnu, and the support that
  comes later (T144) is built on its answer.
- **The refusal** (W-4 to W-7): that Harnu says it, and really leaves `codex` alone.

Only the way in, in about 5 minutes and without Python or the Build Tools: in W-1, run
`git checkout integration/T545-track-f; npm.cmd ci --ignore-scripts` in place of the last line, skip the build, do W-2 and W-3, then the undo.

## Not verified on Windows

No Codex session and no `codex` has run there. CI's `windows` job runs one Codex test on a real Windows,
`tests/codex-windows.test.ts`: that Harnu refuses Codex and does not run it. Nobody has seen it in the app there.

This check answers:

1. That `codex app-server` listens on a Unix socket, and that it refuses a folder made the way Harnu makes it.
2. That Node cannot connect to that socket.
3. That Codex's relay (`app-server proxy`) or a loopback port with a token works instead.
4. What the operator sees, and that Harnu runs no `codex`.

It cannot answer these while Harnu refuses Codex there. They belong to the check of T144, which lifts the refusal:

5. That Harnu finds Codex. An npm install is expected to read **Not installed**, for Harnu takes only an `.exe` on `PATH`.
6. A session: the terminal, approvals, messages, Codex's Windows sandbox, and whether a `codex.exe` is left running after it.
7. The orchestrator guard. Its script is for `/bin/sh`, so it needs one for PowerShell first.

## Before you start

- [ ] Install Git for Windows, Node.js 22, Python 3 and the Visual Studio Build Tools with "Desktop development with C++"
      (`npm.cmd ci` builds the terminal module, which needs Python and a C++ compiler).
- [ ] Open one PowerShell window and use it for every command below. They say `npm.cmd` because PowerShell can refuse
      plain `npm`, which is a script there.
- [ ] If you use Codex on this machine, quit it. Your own `.codex` folder is not used: W-2 points Codex elsewhere.

## The check

**W-1 Build Harnu** (20 minutes, about 3 GB of disk).

```powershell
cd $env:TEMP; git clone https://github.com/junielton/harnu.git hcx-src; cd hcx-src
git checkout integration/T545-track-f; npm.cmd ci; npm.cmd run build:unpack
```

- [ ] You see `dist\win-unpacked\Harnu.exe`.

**W-2 Get Codex 0.180.0 in a folder of its own** (about 300 MB; your global npm packages stay as they are).

```powershell
npm.cmd install --prefix "$env:TEMP\hcx-npm" @openai/codex@0.180.0
$env:CODEX_HOME = "$env:TEMP\hcx-home"; mkdir $env:CODEX_HOME
$codex = (Get-ChildItem "$env:TEMP\hcx-npm" -Recurse -Filter codex.exe | Select-Object -First 1).FullName; $codex
```

- [ ] You see one path that ends in `\bin\codex.exe`. Send it.

**W-3 Try the ways in** (1 minute). The script starts Codex three times, connects, and stops it.

```powershell
node evals\t545-codex\windows-probe.mjs --codex $codex
```

- [ ] You see one JSON object. Send all of it.
- [ ] Expected: `socketInFolderMadeByNode.listens` is `false` and says the path is not private to the current user.
- [ ] Expected: `nodeConnectsToSocket.works` is `false`.
- [ ] Hoped for: `relayOverStdio.works` and `portWithToken.works` are `true`, and `portWithoutToken.works` is `false`.
- [ ] Expected: `stillRunning` is empty.

**W-4 Harnu says that Codex does not run here.** Both ways to install Codex are on `PATH`, so it could be found.

```powershell
$env:PATH = "$(Split-Path $codex);$env:TEMP\hcx-npm\node_modules\.bin;$env:PATH"; where.exe codex
.\dist\win-unpacked\Harnu.exe --user-data-dir="$env:TEMP\hcx-data"
```

- [ ] Open **Settings → Clients**. Expected: **Codex CLI** says **Codex CLI does not run on Windows yet.**, with no version
      and no install command. Send a screenshot.
- [ ] Its switch is off and grey, and a click does nothing.
- [ ] **What each client can do** has no column for Codex. Quit Harnu.

**W-5 Turning it on another way changes nothing.**

```powershell
$env:HARNU_EXPERIMENTAL_CLIENTS = "codex"
.\dist\win-unpacked\Harnu.exe --user-data-dir="$env:TEMP\hcx-data"
```

- [ ] **Settings → Clients** looks as in W-4, and nothing says **Applies after you restart Harnu.**

**W-6 No session is offered.**

- [ ] Add the folder `hcx-src` in Harnu, press **+**, **New session**. Expected: no **Run with** row, so Claude Code is the
      only client. If you can pick **Codex CLI** anywhere, send a screenshot.

**W-7 Harnu left `codex` alone.** Leave Harnu open for one minute more, then quit it.

```powershell
Get-Process codex -ErrorAction SilentlyContinue | Select-Object Id, StartTime, Path
Test-Path "$env:TEMP\hcx-data\codex"
```

- [ ] You see only `False`. A row whose path is in `hcx-npm`, or `True`, means that Harnu ran Codex: send it.

**W-8 Claude Code still works.** Start Harnu once more.

- [ ] A Claude Code session in the same folder starts and answers (this one uses your Claude account). Quit Harnu.

## Undo

- [ ] End each `codex.exe` from `hcx-npm` that W-3 or W-7 listed, by its id: `Stop-Process -Id <id>`.
- [ ] Delete what the check made:

```powershell
cd $env:TEMP; Remove-Item -Recurse -Force hcx-src, hcx-npm, hcx-home, hcx-data
```

- [ ] Close the PowerShell window: the variables it set go with it.
- [ ] Harnu adds its hooks to Claude Code's `settings.json` when it runs. If you do not use Harnu on this machine,
      take the entries that name `harnu` out of `%USERPROFILE%\.claude\settings.json`.
- [ ] In the same file, look for a `statusLine` entry with a path in `hcx-data\statusline`, and take it out. Harnu removes it
      when it quits; it stays only after a crash.

## Send back

The Windows version (`winver`), `$env:PROCESSOR_ARCHITECTURE`, the commit (`git rev-parse HEAD`, before the undo), the
outputs and screenshots above, and for anything that went another way, what you saw.
