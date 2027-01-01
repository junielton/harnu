# Windows check: Codex CLI in Harnu (T545 F11)

For a real Windows 10 or 11 machine. About 30 minutes, most of it the build. It costs no model use: nobody signs in
to Codex and no model is asked. Codex stays experimental on Windows until this has run and a session works there
(plan `docs/plans/2026-12-12-T545-F-codex-adapter.md`, D-12).

**Expect Codex sessions to fail.** From the code, Harnu cannot reach Codex on Windows as it is today: why is in
[the study](../studies/T545-F11-codex-measurement.md#windows). The check confirms that, and shows which other way in
works, so that the fix is built on what a machine showed.

## Not verified on Windows

Nothing of the Codex client has run there, in CI either: its `windows` job runs no Codex test.

1. That Harnu finds Codex. An npm install is expected to read **Not installed**.
2. That `codex app-server` listens on a Unix socket, and that it refuses the folder Harnu makes for it.
3. That Node cannot connect to that socket.
4. That Codex's relay (`app-server proxy`) or a loopback port with a token works instead.
5. What the operator sees when a session cannot start, and whether a `codex.exe` is left running.
6. Everything after the connection: the terminal, approvals, messages, Codex's Windows sandbox.
7. The orchestrator guard. Its script is for `/bin/sh`, so on Windows Harnu sends no hook and offers no
   **Promote to orchestrator** on a Codex session.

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

**W-4 See whether Harnu finds an npm install.**

```powershell
$env:PATH = "$env:TEMP\hcx-npm\node_modules\.bin;$env:PATH"; where.exe codex
.\dist\win-unpacked\Harnu.exe --user-data-dir="$env:TEMP\hcx-data"
```

- [ ] Open **Settings → Clients**. Expected: **Codex CLI** says **Not installed**. Send a screenshot.
- [ ] Quit Harnu.

**W-5 Give it the `.exe`, and turn Codex on.**

```powershell
$env:PATH = "$(Split-Path $codex);$env:PATH"
.\dist\win-unpacked\Harnu.exe --user-data-dir="$env:TEMP\hcx-data"
```

- [ ] In **Settings → Clients**, **Codex CLI** shows `0.180.0` and **Experimental**.
- [ ] Turn its switch on, quit Harnu, and start it again with the last command.

**W-6 Start a session.**

- [ ] Add the folder `hcx-src` in Harnu, press **+**, **New session**, pick **Codex CLI**, and start it.
- [ ] Expected: no session starts. Write down what Harnu says and after how many seconds. Send a screenshot.
- [ ] If Codex's terminal does open, stop here and say so: that is better than expected.

**W-7 Look for what is left.** Leave Harnu open for two minutes, then quit it.

```powershell
Get-Process codex -ErrorAction SilentlyContinue | Select-Object Id, StartTime, Path
```

- [ ] You see nothing. If there are rows whose path is in `hcx-npm`, send them: Harnu left them running.

**W-8 Claude Code still works.** Start Harnu once more.

- [ ] A Claude Code session in the same folder starts and answers (this one uses your Claude account). Quit Harnu.

## Undo

- [ ] End each `codex.exe` that W-7 listed, by its id: `Stop-Process -Id <id>`.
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
