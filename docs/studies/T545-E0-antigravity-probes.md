# T545 E0: Antigravity CLI probes (agy 1.5.30)

**Date:** 2026-12-12. **Version:** `agy` 1.5.30, macOS arm64. **For:** the plan
`docs/plans/2026-12-12-T545-E-antigravity-adapter.md` (unit E0, probes P-1 to P-16).

## How it was run

- **Signed out:** a copy of the binary, `env -i`, a scratch `HOME`, stdin closed. Version, every help page,
  `agy changelog`. The help pages are in [`T545-E/agy-1.5.30/`](T545-E/agy-1.5.30/).
- **Signed in, with the operator's go-ahead:** the installed binary, the operator's real `HOME`, print mode
  (`agy -p … --output-format json`), one fresh scratch workspace per run under a temporary folder, with a
  workspace `.agents/hooks.json` registering one logging script for `SessionStart`, `UserPromptSubmit`,
  `PreInvocation`, `PostInvocation`, `PreToolUse` (timeout 5 s), `PostToolUse` and `Stop`. Every prompt asked for
  `touch done.txt` in that workspace and nothing else. The script's answer to `PreToolUse` was set per run through
  an env var, which the hook inherits. One TUI launch with no prompt, stopped after 12 s.
- **Not touched:** the global `~/.gemini/config/` (it already holds another tool's env-gated hook entries) and the
  trusted-folder list. A file listing of `~/.gemini` was taken first; afterwards the 22 conversations the runs
  created (`brain/<id>/`, `conversations/<id>.db`, `presence/<id>.lock`) and their log and `implicit/*.pb` files were
  removed, and `agy conversations list` showed the same 18 conversations as before. Left in place: the files 1.5.30
  unpacks on its first launch (`builtin/`, `plugin_cli_shims/`) and the summaries database's SQLite side files.
- Hook payloads, scrubbed (home folder and scratch paths replaced), are in
  [`T545-E/agy-1.5.30/hooks/`](T545-E/agy-1.5.30/hooks/).

## Results

### P-4 and P-5: what a `PreToolUse` answer does (print mode)

"Default" is the default Agent Mode (`auto`), where `touch` runs with no hook. "Review" is
`--settings '{"agentMode":"accept-edits","toolPermission":"request-review"}'`, where a headless run cannot prompt and
the call is refused with no hook.

| Hook answer                                             | Default | Review  |
| ------------------------------------------------------- | ------- | ------- |
| exit 0, `{"decision":"deny","reason":…}`                | blocked | n/a     |
| exit 1, nothing printed                                 | **ran** | n/a     |
| exit 2, nothing printed                                 | **ran** | blocked |
| exit 2 with `{"decision":"deny"}` printed               | **ran** | n/a     |
| exit 0, nothing printed                                 | **ran** | n/a     |
| exit 0, `not json`                                      | **ran** | blocked |
| exit 0, `{"decision":"bogus"}`                          | **ran** | n/a     |
| sleeps past the hook's own `timeout` (5 s), then `deny` | **ran** | n/a     |
| exit 0, `{}`                                            | ran     | blocked |
| `auto_approve`                                          | ran     | **ran** |
| `allow`                                                 | ran     | blocked |
| `ask`                                                   | ran     | blocked |
| `force_ask`                                             | blocked | blocked |
| `deny_unless_prior_grant`                               | blocked | blocked |

- **Fail-open means "ignore the hook, apply the normal checks".** Every hook error let the call run in the default
  mode and left it refused under review. A non-zero exit discards a valid `deny` on stdout.
- **The hook's `timeout` field is honoured**, in seconds: the call ran 5 s after `PreToolUse` started.
- **Only `auto_approve` grants past `request-review`.** The vendor doc shipped with the CLI
  (`builtin/skills/agy-customizations/docs/hooks.md`) says `allow` "automatically allow[s]"; in this probe it did not.
  `auto_approve` is not in that doc's list.
- `force_ask` blocks in print mode (it cannot prompt). Its TUI behaviour (a one-time prompt, per the changelog) was
  not run.

### P-6: hook payloads

Every event carries `conversationId`, `rootConversationId`, `hookEventName`, `cwd` (the workspace),
`workspacePaths`, `transcriptPath`, `artifactDirectoryPath`, `modelName` and `lastUserInput`.

| Event              | Fired                                                  | Extra fields                                                                                     |
| ------------------ | ------------------------------------------------------ | ------------------------------------------------------------------------------------------------ |
| `SessionStart`     | Once, at the first prompt of a new conversation        | none                                                                                             |
| `PreInvocation`    | Before every model call                                | `invocationNum`, `initialNumSteps`                                                               |
| `PreToolUse`       | Before each tool call                                  | `stepIdx`, `toolCall { id, name, args }` (`run_command`: `CommandLine`)                          |
| `PostToolUse`      | After a tool call that ran; not after a denied one     | `stepIdx`, `toolCall`, `result`, `error`                                                         |
| `PostInvocation`   | After every model call                                 | as `PreInvocation`                                                                               |
| `Stop`             | When the turn ends                                     | `fullyIdle`, `terminationReason` (`NO_TOOL_CALL`), `executionNum`, `continuationActive`, `error` |
| `UserPromptSubmit` | **Never**, from a workspace `hooks.json` in print mode | n/a                                                                                              |

The hook's working directory is the folder that holds `hooks.json` (`<workspace>/.agents/`); the doc says commands run
through `sh -c` (`cmd /c` on Windows) and `~` is expanded.

### P-9: resume

- `--conversation=<the hook's conversationId>` resumes it; the print-mode JSON reports the same `conversation_id`.
- **`SessionStart` does not fire on resume.** The first event is `PreInvocation`, with the same `conversationId`.
- **A resumed conversation runs the hooks of its original workspace as well as the current folder's**: each event
  fired twice, once with each `.agents/` folder as its working directory.
- An unknown id exits 1 with `conversation "<id>" not found`.

### P-2: relocating the config

All of `agy`'s state, sign-in included, follows `$HOME`. With a scratch `HOME`, even print mode started a Google
sign-in in the browser (stopped; nothing was signed in). There is no relocation that keeps the sign-in.

### P-7: what a TUI writes at spawn

Before the first prompt: a log file, `cache/onboarding.json`, `cache/conversation_metadata.json` and the summaries
database. No `brain/<id>/`, no lock. In an untrusted folder the TUI stops at "Do you trust the contents of this
project?" before anything else. A `presence/<id>.lock` (empty) appears per conversation at its first prompt and is
not removed when the process exits, so it is not a liveness signal.

### P-10 and P-11: the conversation on disk

- `brain/<id>/.system_generated/logs/transcript.jsonl` (and `transcript_full.jsonl`, plus `chunks/`) has one line per
  step: `step_index`, `source` (`USER_EXPLICIT`, `MODEL`), `type` (`USER_INPUT`, `PLANNER_RESPONSE`, `GENERIC`),
  `status` (`DONE` in every line seen), `created_at`, and on model steps `model`, `input_tokens`,
  `cache_read_tokens`, `output_tokens`, `tool_calls`.
- **The workspace folder is in no plain file under `brain/<id>/`.** `agy conversations list` shows id, size, modified,
  status (`active`, `idle`) and title, with no folder and no JSON output.
- Whether a step mid-run reads anything but `DONE` was not caught.

### P-13: automatic update

Every launch runs an update check unless the last one was under 15 minutes ago; a newer version is downloaded in the
background and replaces the binary at the same path (`~/.local/bin/agy` was replaced this way at 14:19 on
2026-12-12, 1.5.25 to 1.5.30). The result is in `~/.gemini/antigravity-cli/updater/update_status.json`. No switch to
turn it off was found in the help or the binary's strings.

## Not run

- **P-3, global file:** whether the global `~/.gemini/config/hooks.json` loads in the TUI before folder trust. The
  file holds another tool's entries and was not edited.
- **P-8, P-12 in the TUI:** `--prompt-interactive` and `request-review` prompting in an interactive session.
- **P-14:** a global MCP entry under folder trust (needs the global `mcp_config.json`).
- **P-15:** Windows (no Windows machine).
- **P-16:** subagents (none triggered).
