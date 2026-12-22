# Windows check: Antigravity CLI in Harnu (T545 E10)

This checklist checks, on a real Windows machine, that an Antigravity CLI (`agy`) session works in
Harnu end to end. It is the evidence for the main plan's criterion "An Antigravity session works end
to end on Windows" (`docs/plans/2026-12-12-T545-E-antigravity-adapter.md`, D-13). Until it passes,
Harnu's docs and its Settings → Clients row say Antigravity has not been checked on Windows.

**Run it only once the T545 E10 work has merged** into `integration/T545-track-d` or `main`
(`docs/plans/2026-12-21-T545-E10-antigravity-measure-windows.md`): it checks the Windows code that
unit adds.

You do not need to know how the Windows support was built. Run the items in order, tick each box, and
send back what each item asks for. An item that does not behave as written is a finding, not a
mistake on your side: write down what you saw, and carry on with the next item when you can.

## What is unverified until this checklist runs

The Windows support was written on macOS by reading the code and the vendor's documentation. Nothing
below has run on Windows yet, except what the `windows` CI job runs (the unit tests, and the
PowerShell hook against a local server).

1. **Finding `agy`.** Harnu looks for `agy.exe` on `PATH`, then in `%LOCALAPPDATA%\agy\bin`, the
   folder the vendor's installer uses. Item W-2 records where it really is.
2. **Antigravity's folder.** Harnu expects `agy` to keep its data in `%USERPROFILE%\.gemini`, even
   when `HOME` is set (Git Bash sets it). Item W-4 checks it.
3. **The hook.** On Windows, `agy` runs a hook command through `cmd.exe`, and `cmd.exe` cannot run
   the `.sh` script Harnu uses elsewhere. So Harnu's group runs
   `C:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "…\harnu-hook.ps1" <Event>`
   (under your `%SystemRoot%`; never a bare `powershell`, which `cmd.exe` would look for in the current
   folder first).
   Several things are unverified:
   - that `agy` on Windows loads the global `hooks.json` at all;
   - that it passes the event JSON to that command's stdin;
   - that PowerShell reaches `127.0.0.1` with no proxy in the way;
   - in which folder `agy` starts a hook (on macOS it is the folder of `hooks.json`).

   Items W-5 to W-8 check them.

4. **Text that is not ASCII.** Windows PowerShell reads stdin as text in the console's code page
   unless told otherwise. The script passes the event and the reply through as bytes, never as
   console text. Items W-8 and W-9 check it.
5. **Folder matching.** Harnu compares a conversation's folder ignoring case and slash direction on
   Windows. Item W-5 uses a folder with a space in its path.
6. **Who can read the proof key.** Harnu writes the secret behind each approval's proof to
   `hook-proof-key` in its data folder. On macOS and Linux only you can read that file. Windows has no
   such file mode: the file gets its folder's permissions, and Harnu does not change them. Item W-4
   records them.
7. **A `%` in your user folder's name.** `cmd.exe` cannot pass such a path, so Harnu writes no hook
   group at all, and Settings → Clients shows the group as missing.

## This check touches your real Antigravity folder

`agy` keeps everything in `%USERPROFILE%\.gemini`, and nothing can point it elsewhere: its
sign-in, its settings and the global `hooks.json` that Harnu edits are all there. So this check
backs those files up first and restores them at the end (W-12). Harnu itself writes only one key,
`harnu`, in `config\hooks.json`, and removes it when you turn the client off.

## Before you start

- [ ] A Windows 10 or 11 machine (x64 or Arm64), with an account you can install software in.
- [ ] Git for Windows, Node.js 22 (the version in `.nvmrc`), and the Visual Studio Build Tools with
      the "Desktop development with C++" workload. `npm ci` rebuilds the terminal module, node-pty,
      for Electron, and that needs a C++ compiler and Python.
- [ ] A Google account that can sign in to Antigravity CLI.
- [ ] Open PowerShell and back up Antigravity's files. The folder may not exist yet; that is fine.

  ```powershell
  $G = "$env:USERPROFILE\.gemini"
  $B = "$env:TEMP\gemini-before"
  New-Item -ItemType Directory -Force $B | Out-Null
  foreach ($f in 'config\hooks.json', 'antigravity-cli\settings.json') {
    if (Test-Path "$G\$f") {
      New-Item -ItemType Directory -Force (Split-Path "$B\$f") | Out-Null
      Copy-Item "$G\$f" "$B\$f"
      Get-FileHash "$G\$f" | Select-Object Path, Hash | Out-File -Append "$B\hashes.txt"
    }
  }
  Get-ChildItem -Recurse -Force $G -ErrorAction SilentlyContinue |
    Select-Object FullName, Length, LastWriteTime | Out-File "$B\listing.txt"
  ```

Keep this PowerShell window open for the whole check. Every command below runs in it.

## W-1 Build Harnu

```powershell
git clone https://github.com/junielton/harnu.git
cd harnu
git checkout integration/T545-track-d   # or main, once the whole track has merged there
npm ci
npm run build:unpack
```

- [ ] `npm ci` and `npm run build:unpack` finish without an error.
- [ ] `dist\win-unpacked\Harnu.exe` exists.

Send back: the last 20 lines of each command if one failed.

## W-2 Install Antigravity CLI and record where it is

```powershell
irm https://antigravity.google/cli/install.ps1 | iex
where.exe agy
Get-ChildItem "$env:LOCALAPPDATA\agy\bin" -ErrorAction SilentlyContinue | Select-Object FullName
agy --version
```

- [ ] `agy --version` prints a version.
- [ ] Sign in: run `agy login` and follow its prompt. `agy login --status` then exits 0
      (`$LASTEXITCODE` is `0`).

Send back: the output of `where.exe agy`, of the `Get-ChildItem` line and of `agy --version`. This
records unverified item 1.

## W-3 Turn the Antigravity client on

Start Harnu with its own scratch data, so your usual Harnu (if any) is not touched:

```powershell
& .\dist\win-unpacked\Harnu.exe --user-data-dir="$env:TEMP\harnu-win-check"
```

- [ ] Open **Settings → Clients**. The **Antigravity CLI** row shows the version from W-2, not
      **Not installed**, and the line "Not yet checked on this system. It may not work here."
      If it says Not installed, Harnu did not find the binary: send the W-2 output.
- [ ] Turn the Antigravity CLI switch on. Quit Harnu and start it again the same way.
- [ ] Settings → Clients still shows Antigravity CLI on, with the line "Harnu keeps one hook group,
      harnu, in ~\.gemini\config\hooks.json." For a few seconds after the start it may read
      "Checking that Harnu's hook runs." If it settles on any other line, send its exact text. The
      normal line means Harnu ran its script once with Windows PowerShell and got `{}` back. It does
      not test `agy`, `cmd.exe` or the connection to Harnu: W-5 to W-7 do.

## W-4 Harnu's hook group is in Antigravity's file

```powershell
Get-Content "$env:USERPROFILE\.gemini\config\hooks.json"
```

- [ ] The file has a `"harnu"` key. Each command in it starts with the full path of Windows
      PowerShell, `C:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe` (the file shows each
      backslash twice), followed by `-NoProfile -NonInteractive -ExecutionPolicy Bypass -File`, the
      path of `harnu-hook.ps1` in quotes, and an event name such as `PreToolUse`.

- [ ] Run `icacls "$env:TEMP\harnu-win-check\hook-proof-key"`. It names your account, `SYSTEM` and
      `Administrators`, and no other account or group. (An installed Harnu keeps the file in
      `%APPDATA%` instead; this check uses its own data folder, set in W-3.)

Send back: the `"harnu"` part of the file and the `icacls` output. This checks unverified items 2, 3
and 6. **Never send the key file itself or print what is in it.**

## W-5 Start an Antigravity session

```powershell
New-Item -ItemType Directory -Force "$env:TEMP\agy check folder" | Out-Null
```

- [ ] Add the folder `%TEMP%\agy check folder` in Harnu (sidebar, **Add folder**).
- [ ] Before you start the session, so that `agy` reads it, record the folder a hook starts in. These lines add a second, temporary
      group to `hooks.json`, next to Harnu's, and keep a copy of the file:

  ```powershell
  $hooks = "$env:USERPROFILE\.gemini\config\hooks.json"
  Copy-Item $hooks "$env:TEMP\harnu-win-check\hooks.before-cwd.json"
  $json = [System.IO.File]::ReadAllText($hooks) | ConvertFrom-Json
  $probe = @{ type = 'command'; command = 'cd > "%TEMP%\harnu-hook-cwd.txt" & echo {}'; timeout = 10 }
  $json | Add-Member -NotePropertyName cwdprobe -NotePropertyValue @{ PreInvocation = @($probe) }
  [System.IO.File]::WriteAllText($hooks, ($json | ConvertTo-Json -Depth 10))
  ```

- [ ] On its tab strip, **+** → **New session**, and pick **Antigravity CLI** in the client picker.
- [ ] Antigravity asks whether to trust the folder; answer yes.
- [ ] Type the first prompt, `Say hello and nothing else.` Within about 10 seconds of pressing
      Enter, the row's dot in the sidebar turns to working and then idle. It is not dashed ("no
      signal").

- [ ] Read the folder the hook started in, then put the file back:

  ```powershell
  Get-Content "$env:TEMP\harnu-hook-cwd.txt"
  Copy-Item "$env:TEMP\harnu-win-check\hooks.before-cwd.json" $hooks -Force
  ```

Send back: a screenshot of the sidebar row, and the line from `harnu-hook-cwd.txt` (expected:
`…\.gemini\config`; if it is the session's folder, say so).

## W-6 Approvals reach the Inbox; allow and deny

- [ ] Ask: `Run the shell command: echo allowed > allowed.txt`.
- [ ] The call appears in **Needs you** at the bottom of the sidebar.
- [ ] Click **Allow**. Antigravity runs it, and `allowed.txt` exists in the folder.
- [ ] Ask: `Run the shell command: echo denied > denied.txt`. It appears in Needs you again.
- [ ] Click **Deny**. Antigravity says the call was denied, with the reason "Denied in Harnu", and
      `denied.txt` does not exist.

Send back: a screenshot of each Inbox row, and of Antigravity's answer to the deny.

## W-7 Harnu gone means denied, not allowed

- [ ] Ask: `Run the shell command: echo late > late.txt`. While it waits in Needs you, end
      **Harnu** in Task Manager (all its processes).
- [ ] Within about 15 seconds, Antigravity reports the call as denied: "Harnu could not answer this
      approval, so the call is denied." `late.txt` does not exist.
- [ ] Start Harnu again the same way as in W-3.

## W-8 Text that is not ASCII

- [ ] In the same session (resume it from the sidebar if it closed), ask:
      `Run the shell command: echo ok > naïve.txt`.
- [ ] The Needs you row shows `naïve.txt`, with the `ï` intact (not garbled or a `?`). Click **Allow**,
      and the file is created with that name.

## W-9 The environment doc

- [ ] Start a new Antigravity session in the same folder. As its first prompt, send:
      `Without using any tool, quote the first sentence of the section titled "You are running inside Harnu" in your instructions.`
- [ ] The answer quotes a sentence that starts "This session runs inside Harnu".

## W-10 An `agy` Harnu did not start is left alone

- [ ] Open a second PowerShell window, `cd` into `%TEMP%\agy check folder`, run `agy`, and ask:
      `Run the shell command: echo outside > outside.txt`.
- [ ] Antigravity asks in its own prompt, as it would without Harnu. Nothing appears in Harnu's
      Needs you. Answer it however you like, then leave `agy` with `/exit`.

## W-11 Claude Code still works

- [ ] A Claude Code session in the test folder starts. A shell command it asks for appears in Needs
      you, and runs when allowed.

## W-12 Turn it off, and restore Antigravity's files

- [ ] In **Settings → Clients**, turn Antigravity CLI off, then quit Harnu.
- [ ] Run:

  ```powershell
  $G = "$env:USERPROFILE\.gemini"
  $B = "$env:TEMP\gemini-before"
  Select-String -Path "$G\config\hooks.json" -Pattern '"harnu"' -ErrorAction SilentlyContinue
  if (Test-Path "$B\antigravity-cli\settings.json") {
    Copy-Item "$B\antigravity-cli\settings.json" "$G\antigravity-cli\settings.json"
  }
  foreach ($f in 'config\hooks.json', 'antigravity-cli\settings.json') {
    if (Test-Path "$G\$f") { Get-FileHash "$G\$f" | Select-Object Path, Hash }
  }
  Get-Content "$B\hashes.txt"
  ```

- [ ] `Select-String` prints nothing: Harnu's group is gone.
- [ ] Each file's hash equals the one in `hashes.txt`. A file that did not exist before may now exist,
      only if `agy` created it; say which.
- [ ] Delete the test folder and Harnu's scratch data:
      `Remove-Item -Recurse "$env:TEMP\agy check folder", "$env:TEMP\harnu-win-check"`.

The conversations this check created stay in Antigravity's history; delete them with
`agy conversations` if you want to.

## Sending the results

Put the screenshots and outputs in one folder. Note:

- the Windows version (`winver`);
- the architecture (`$env:PROCESSOR_ARCHITECTURE`);
- the `agy` version;
- the Harnu commit (`git rev-parse HEAD`).

Give them to the maintainer. Every item that failed goes with what you saw. One line per item is
enough: `W-6 pass` or `W-6 fail: the call never reached Needs you`.

When every item passes, the maintainer removes `'win32'` from `ANTIGRAVITY_CLIENT_STATICS.unverifiedPlatforms`
and the "not checked on Windows" sentence from `docs/user/settings.md`, in one small pull request.
