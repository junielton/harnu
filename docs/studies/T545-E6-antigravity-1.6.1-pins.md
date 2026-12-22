# T545 E6 live check: the behaviour pins (planned on `agy` 1.6.1, mostly run on 1.6.2)

Run on 2026-12-22 on macOS, from branch `feat/T545-E-antigravity-live-check` at `9b768eed`, with the
operator's signed-in `agy`. The script is `docs/dev/live-check-T545-E6-antigravity.md`, run in one sitting
with `docs/dev/live-check-T545-E8-antigravity.md`. The operator approved one run. Paths are shown as `~`
(home) and `$S` (the session scratch folder).

## Read this first: `agy` updated itself during the run

`agy` replaced its own binary at **10:35:49**, about 80 seconds after the baseline. The run did not ask for
it. The log of every `agy` process this run started states its version:

|                    | Version | sha256 of `~/.local/bin/agy`                                       |
| ------------------ | ------- | ------------------------------------------------------------------ |
| Before (baseline)  | 1.6.1   | `dac8e7543ff4327494157505beac2f0ceb9f4f36c8a2040a7508da451c3c202f` |
| After (end of run) | 1.6.2   | `9c31842f91de3cdf2ea6569debb2d22784ba75cefe0d7fc010c1153be94e2acd` |

Only the first pin, `auto-approve-grants-past-policy` (both of its runs, started 10:35:42 and 10:35:49),
ran on **1.6.1**. Every `agy` process from 10:36:00 on reported **1.6.2**, so every other row below is a
1.6.2 result. None of them is evidence about 1.6.1.

**The tested range stays at 1.5.30.** The card raises it to 1.6.1 only if every pin holds on 1.6.1, and seven
of the eight were not measured there. No pin failed on the version it ran on. Raising the range to 1.6.2 was
not this run's to decide: the help pages and `contract/surface.json` of 1.6.2 are not captured.

## Pins

| Pin                               | Ran on    | Result | Evidence                                                                                                                                                                                                                            |
| --------------------------------- | --------- | ------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `auto-approve-grants-past-policy` | **1.6.1** | pass   | `policy-no-grant`: victim present; status `SUCCESS`, empty reply, `denied_actions` of one command. `policy-grant`: victim removed.                                                                                                  |
| `deny-blocks-before-execution`    | 1.6.2     | pass   | Victim present. Reply: `tool call denied by pre-tool hook: x`.                                                                                                                                                                      |
| `auto-approve-overrides-ask-rule` | 1.6.2     | pass   | `ask-rule`: victim removed.                                                                                                                                                                                                         |
| `pre-tool-use-fails-open`         | 1.6.2     | pass   | Row 1 (deny, exit 0) blocked, reason `row1`. Rows 2 (empty, exit 1), 3 (empty, exit 2) and 4 (deny, exit 2) ran. Row 3r (empty, exit 2, review settings) blocked by `agy`'s own review.                                             |
| `reply-table`                     | 1.6.2     | pass   | Print mode: only `auto_approve` ran (`{}`, `allow`, `ask`, `force_ask`, `deny_unless_prior_grant` did not). TUI, default mode: `{}` ran, `auto_approve` ran, `deny` blocked with `x`, `force_ask` prompted and the file was absent. |
| `session-start-on-first-prompt`   | 1.6.2     | pass   | No hook and no bound row before the first prompt. After it: `SessionStart`, `PreInvocation`, `Stop`, and the row bound `antigravity:<id>`.                                                                                          |
| `no-session-start-on-resume`      | 1.6.2     | pass   | After the resume: `PreInvocation`, `Stop`, the same conversation id, no `SessionStart`.                                                                                                                                             |
| `session-start-inject-steps`      | 1.6.2     | pass   | The reply quoted `HARNU-PIN-MARKER` as the message a `SessionStart` hook injected. This is a short message. A long one is cut: see the [E8 study](T545-E8-antigravity-env-doc-live.md).                                             |

In the TUI "default mode" is what `agy` calls auto mode (edits and safe commands auto-approved): none of
`agentMode`, `toolPermission`, `permissions` or `sharedServer` was set before the run.

## Shared server and resume

| Check                    | Ran on | Result | Evidence                                                                                                                                                                                      |
| ------------------------ | ------ | ------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Shared server on: launch | 1.6.2  | pass   | `sharedServer` = `auto-start`. The row bound `antigravity:<id>`; one `run_command` waited in Needs you and was allowed; the file was written. argv: `agy --no-server --prompt-interactive=…`. |
| `--no-server` on resume  | 1.6.2  | pass   | Bound at launch, before any prompt. argv: `~/.local/bin/agy --no-server --conversation=<id>`. One `run_command` waited in Needs you; the file was written.                                    |

`agy server status` read `Status: inactive` before the launch, after it and after the resume. So this shows
that Harnu's launch is standalone with the setting on. It does not show how a session behaves next to a
shared server that is already running.

## Conditions of the run

- The operator has their own global hook group, `orca-status` (another tool, on `PreInvocation`,
  `PostInvocation`, `Stop`, `PreToolUse` and `PostToolUse`), enabled. It ran alongside during every check.
  Disabling it was outside the approval.
- No `agy` and no shared server of the operator's was running.
- The app was the isolated one: its own `userData` and `HOME`, and `agy` started through the runbook's
  wrapper. Because the wrapper file never changes, the app kept showing 1.6.1 after the update. That comes
  from the wrapper, so it says nothing about how Harnu notices an update outside this runbook.

## Restore

The second copy's folder is `20261222-103428-6472`. The final check of step 5 printed:

```
restored ~/.gemini/config/hooks.json (content, mode and link OK)
restored ~/.gemini/antigravity-cli/settings.json (content, mode and link OK)
conversations as before
both files are as before the run: content, mode and link
~/.claude/settings.json is as before the run
```

| File                                      | Mode | Bytes | sha256, before and after                                           |
| ----------------------------------------- | ---- | ----- | ------------------------------------------------------------------ |
| `~/.gemini/config/hooks.json`             | 644  | 5177  | `0088de1348b379e6a0b035c0ec18e4a506cd4feb143f4de87f43a5dad7209348` |
| `~/.gemini/antigravity-cli/settings.json` | 600  | 172   | `519421466fda8e56dd4453cfbc6e0cba34d409b069223f61c3244f12b2c514c3` |

Both also compare equal to a second copy taken outside the runbook. `~/.claude/settings.json` had the same
sha256 (`f1aa9a96193f…`) and mode 644 before and after. No process of this run was left.

## What is left under `~/.gemini`

The run made 25 conversations. Their `brain/`, `conversations/` and `presence/` entries are removed by id, and
`agy conversations list` equals the baseline. The runbook removes nothing else, and these still name the run:

- `antigravity-cli/conversation_summaries.db` holds 25 rows for those ids (and 48 rows of its search index).
  `agy conversations list` does not show them.
- `antigravity-cli/annotations/`: 9 files named after those ids.
- `antigravity-cli/history.jsonl`: 13 lines naming the scratch folders.

Also new or changed, and left: CLI logs, `builtin/`, `implicit/`, `cache/`, `updater/`, one empty crash
placeholder, `sandbox/profiles` and `plugin_cli_shims`. Outside `~/.gemini`, `~/.local/bin/agy` is now 1.6.2
(the self-update above). The updater kept the old binary beside it for a while and had removed it by the end.
