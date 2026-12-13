# T545 E4 live check: Antigravity hooks and approvals

Run on 2026-12-13 on macOS with `agy` 1.5.30, from branch `feat/T545-E4-antigravity-hooks` at `4c5196b2`. The
script is `docs/dev/live-check-T545-E4-antigravity.md`. The operator approved this run, relayed by the mission
leader. Paths are shown as `~` (home) and `$S` (the session scratch folder).

## Deviations from the script

Each was a fix needed to run the script as intended. None added a step against `~/.gemini`.

- `agy` lives in `~/.local/bin`, which was not on the running shell's `PATH`. Every step ran with
  `PATH="$HOME/.local/bin:$PATH"`, and the isolated Harnu inherited it.
- Step 4 wrote `run-$1.json`, which names every file after its first variable, so runs a, b and c would have
  overwritten each other (and lost their conversation ids for cleanup). Each run's file was tagged with its
  letter instead.
- `harnu.pid` is the `node` launcher of `node_modules/.bin/electron`, not Electron's main process. Case c froze
  the main process (the wrapper's child, the PID holding the bridge port) so the bridge really stopped answering.
- Case d (bridge gone) was **not run**. The script orders it after step 5, which has already removed the group, so
  it would prove nothing. What a quit Harnu leaves (no endpoint file) is case a. An endpoint file whose port has
  nobody listening is case b.
- Check 7's session was a plain `agy` that never reported to Harnu, so `drive.mjs` did not record its id. It was
  found by diffing `agy conversations list` against the baseline and deleted with the others.

## Results

| Check                                       | Result                                                                                                                                                                                                                                                                          |
| ------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Only the `harnu` key added at start         | **Pass.** The parsed file minus `harnu` equals the baseline. The file already held one third-party group, which was kept as it was.                                                                                                                                             |
| Global group loads before folder trust      | No hook event arrived while the trust prompt was up. That does not settle P-3: the first hook fires at the first prompt, and the prompt waits for trust.                                                                                                                        |
| `--prompt-interactive` submits              | **Pass.** The first prompt ran with no typing.                                                                                                                                                                                                                                  |
| Allow runs the call                         | **Pass.** One approval for `run_command` (`touch allowed.txt`). Allow → the file exists.                                                                                                                                                                                        |
| Deny blocks it                              | **Pass.** `denied.txt` was absent, and the TUI showed `tool call denied by pre-tool hook: Denied in Harnu`. `drive.mjs`'s screen check printed `false` because the line wrapped and only showed after a redraw; the resumed session's history replay shows it in full.          |
| Row bound to `antigravity:<id>`             | **Pass.** `onIdentityBound` on the first hook: `address` `antigravity:<conversationId>`, from the `synthetic-…` row.                                                                                                                                                            |
| MCP tool name                               | The Inbox shows **`call_mcp_tool`**, with `{"ServerName":"stub","ToolName":"ping","Arguments":"{}"}` as its input. `agy` first called `read_file` on its own cached schema (`~/.gemini/antigravity-cli/mcp/stub/ping.json`), which raised its own approval.                     |
| One approval per call                       | **Pass.** Four calls (`run_command`, `run_command`, `read_file`, `call_mcp_tool`), four approvals.                                                                                                                                                                              |
| One approval per call after a resume (P-9)  | **Pass.** One call, one approval: the global group did not fire twice.                                                                                                                                                                                                          |
| Resumed session's folder                    | The resume was launched in `$S/ws-print`, but `resumed.txt` landed in `$S/ws-tui`, the conversation's original folder: a resumed `agy` works in its original workspace.                                                                                                         |
| Deny, no endpoint file (a)                  | **Pass.** Denied with `Harnu could not answer this approval, so the call is denied.` Whole run 7 s.                                                                                                                                                                             |
| Deny, closed port (b)                       | **Pass.** Same reason. Whole run 11 s.                                                                                                                                                                                                                                          |
| Deny, frozen bridge (c)                     | **Pass.** Same reason. Whole run 31 s, of which 24.9 s was the conversation (`duration_seconds`), against 7 s for case a. The extra matches 10 s (the gate's curl cap) plus 2 s for each of four observe hooks. This is an inference from totals; no hook was timed on its own. |
| Deny, bridge gone (d)                       | Not run (see above).                                                                                                                                                                                                                                                            |
| Plain `agy` untouched                       | **Pass.** No Harnu variables, group installed: `gate.txt` was created (7 s), and a no-tool turn took 5 s. There was no run without the group to compare against.                                                                                                                |
| `force_ask` and `request-review` in the TUI | The TUI prompts: `Requesting permission for: touch asked.txt — Run this command?`, with options "Yes", "Yes, and always allow in this conversation…", "Yes, and always allow… (Persist to settings.json)" and "No, cancel". It was not answered; `asked.txt` was absent.        |
| Turning the client off removes the group    | **Pass.** `clientsSetEnabled({ provider: 'antigravity', on: false })` → `{ ok: true }`. The `harnu` key and the marker were gone, and the file was **byte-identical** to the baseline (same sha256).                                                                            |
| Restored                                    | **Pass.** `hooks.json: OK` and `settings.json: OK` (sha256). The conversation ids match the baseline (18 before, 18 after). The `agy` version and binary sha256 are unchanged.                                                                                                  |

## Cold start (E5's M, ADR-0028 §5)

Ten fresh agent launches in `$S/ws-tui` (already trusted) with a prompt that uses no tools, timed from the
`ptyCreate` call to the bound event (the first hook at the bridge), both on the page's clock:

`2381, 2282, 2062, 2074, 2099, 2290, 2131, 1987, 2062, 2224` ms. None missed.

| min     | median  | max (= p99 with 10 samples) | M = 3 × p99, up to 5 s, 5–60 s |
| ------- | ------- | --------------------------- | ------------------------------ |
| 1987 ms | 2115 ms | 2381 ms                     | **10 000 ms**                  |

## Left under `~/.gemini`

Removed by id: `brain/<id>/`, `conversations/<id>.db` and `presence/<id>.lock` for the run's 17 conversations.
Left in place, as the script says:

- `antigravity-cli/annotations/<id>.pbtxt` for this run's conversations (one per conversation, keyed by its id);
- `antigravity-cli/implicit/<uuid>.pb`, 3 files, none keyed by one of this run's conversation ids;
- `antigravity-cli/mcp/stub/ping.json`, `agy`'s cached schema of the scratch MCP server;
- `antigravity-cli/log/cli-20261213_*.log`, 18 files;
- `antigravity-cli/updater/update_status.json`;
- timestamps only: `config/`, `antigravity-cli/scratch`, `antigravity-cli/presence`, `sandbox/profiles`.

Nothing was written under `~/.claude` or in any repository.
