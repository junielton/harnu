# T545 A4: Copilot CLI pre-checks

**Date:** 2026-12-09. **Copilot CLI:** 1.0.124 (npm `@github/copilot`, macOS, arm64, signed in). **Spec:** [T545 agent adapter layer](../specs/T545-agent-adapter-layer.md), §8, unit A4.
**Result: all three checks pass, so the Copilot adapter (D1) can stay on the hook bridge as planned.** An `http` hook to
`127.0.0.1` fires and answers both ways for `preToolUse` and `permissionRequest` once `COPILOT_HOOK_ALLOW_LOCALHOST=1`
is set; the https rule does not win. `--available-tools` is an exact allowlist, MCP tools included, so Copilot can run
`observe` Scheduler workers. `preToolUse` fires for a call an allow rule (or `--yolo`) already authorized, and its deny
still blocks it. Two behaviours differ from the vendor docs, and D1 must design for both: without the environment
variable the http approval hook is silently dropped and calls run unguarded, and with it an unreachable listener denies
every call.

## The question

The spec left three things to an installed, signed-in CLI (§8 row A4):

1. Does an `http` hook pointing at `127.0.0.1` fire, and can its answer allow or deny, for `preToolUse` and
   `permissionRequest` with `COPILOT_HOOK_ALLOW_LOCALHOST=1` set, or does the https-only rule for those two events win?
   (§10 item 5.) If http is refused, does a command hook that `curl`s localhost work instead?
2. Is `--available-tools` an exact allowlist once MCP tools are registered? (§10 item 11, which decides `observe`
   workers, §5.9.)
3. Does `preToolUse` fire for a call an allow rule already authorized, and does its deny still block it? (What
   `orchestrator_arm` and Sentinel's auto-deny depend on.)

And, cheaply, for §5.5: can Harnu pick the session id at launch, and do hooks inherit the launch environment?

## How it was run

- **Installed with npm**, the method GitHub documents (`npm install -g @github/copilot@1.0.124`, the `latest` tag that
  day). The account was already signed in from an earlier install (credentials in the macOS keychain), so no login was
  needed.
- **An isolated `COPILOT_HOME`** in a scratch folder outside any repository, so the user's `~/.copilot/` (and the MCP
  server registered in its `mcp-config.json`) was never read or written. A file-by-file check afterwards found nothing
  in `~/.copilot/` newer than the test run. The CLI did refresh its own `~/Library/Caches/copilot/copilot-user-cache.json`,
  which `COPILOT_HOME` does not move. `COPILOT_AUTO_UPDATE=false` on every run.
- **Hooks in `$COPILOT_HOME/hooks/a4.json`** (user-level, so no folder-trust prompt), rewritten before each run. Two
  kinds: `http` hooks pointing at a tiny Node listener on `127.0.0.1:47811`, which logs every POST and answers from the
  URL path (`permissionDecision: deny`, `permissionDecision: allow`, `behavior: allow`, `behavior: deny`, or `{}`); and a
  `command` hook, a shell script that logs its stdin and a probe environment variable, `curl`s the same listener and
  prints its answer.
- **A stub stdio MCP server** with two tools (`stub_ping`, `stub_secret`), each returning a fixed token, registered per
  launch with `--additional-mcp-config @file`.
- **Print mode only** (`copilot -p … --no-ask-user`), one-line prompts, model `claude-haiku-4.5`. In print mode a call
  that needs approval is refused ("Denied, no one to approve"), which makes a hook's `allow` observable.
- **The tool list the model received** read from the `session.tool_baseline` event in
  `session-state/<id>/events.jsonl`, not inferred from the model's reply.

## Results

| #   | Check                                                                       | Result                                                                                                                                                                                                                                                                                                                                                |
| --- | --------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | `http` `preToolUse` to `127.0.0.1`, `COPILOT_HOOK_ALLOW_LOCALHOST=1`        | **Pass.** The hook fired and its `deny` blocked a `touch` that `--allow-tool 'shell(touch)'` had allowed ("Denied by preToolUse hook: A4 probe deny"). Adding `COPILOT_HOOK_ALLOW_HTTP_AUTH_HOOKS=1` changed nothing.                                                                                                                                 |
| 2   | `http` `permissionRequest` to `127.0.0.1`, `COPILOT_HOOK_ALLOW_LOCALHOST=1` | **Pass.** `behavior: allow` ran a `touch` that print mode otherwise refuses. `behavior: deny` blocked one that `--allow-tool` had allowed ("Permission denied by a PermissionRequest hook").                                                                                                                                                          |
| 3   | The same two hooks with no environment variable                             | **Dropped at load, fail-open.** The log says "Authorization-affecting HTTP hooks (preToolUse, preMcpToolCall, permissionRequest) must use https://". The entry is skipped, the rest of the file loads, and the call runs as if no hook existed (the `touch` ran; the `permissionRequest` allow did not grant). Nothing is shown in the session.       |
| 4   | `http` `preToolUse` with only `COPILOT_HOOK_ALLOW_HTTP_AUTH_HOOKS=1`        | **Fail-closed.** The hook loads, then the loopback block hits at call time ("resolves to blocked address 127.0.0.1") and the call is denied ("hook errored").                                                                                                                                                                                         |
| 5   | `http` hooks with the variable set but nothing listening                    | **Fail-closed, unlike the docs.** `ECONNREFUSED` denied the call for both events, even one `--allow-tool` had allowed. The vendor page says an http `preToolUse` hook fails open on a network error.                                                                                                                                                  |
| 6   | `command` hook that `curl`s `127.0.0.1` (the fallback)                      | **Pass.** It fired for `sessionStart`, `preToolUse`, `permissionRequest` and `postToolUse`, and its printed `deny` / `allow` took effect the same way. Needs no environment variable.                                                                                                                                                                 |
| 7   | `--available-tools view grep glob stub-stub_ping`, under `--yolo`           | **Pass, exact.** `session.tool_baseline` held exactly those four tools. `bash`, `task`, `skill`, `web_fetch`, the built-in GitHub MCP tools and the unlisted `stub-stub_secret` were all removed ("Disabled tools: …"). Asked to use them, the model reported them unavailable; no shell command ran and no MCP call other than `stub_ping` was made. |
| 8   | `--available-tools` with a name it does not know (`stub(stub_ping)`)        | **Pass, fails closed.** A warning ("Unknown tool name in the tool allowlist") and the unknown entry grants nothing: the baseline was `view,grep,glob`. MCP tools are named `<server>-<tool>` here, not with the `server(tool)` permission syntax.                                                                                                     |
| 9   | `preToolUse` for a call `--allow-tool 'shell(touch)'` authorized            | **Pass.** The hook fired and its `deny` blocked the call (command hook and http hook alike).                                                                                                                                                                                                                                                          |
| 10  | `preToolUse` under `--yolo`                                                 | **Pass.** The hook fired and its `deny` blocked the call.                                                                                                                                                                                                                                                                                             |
| 11  | `preToolUse` `allow` for a call print mode would refuse                     | **Pass, grants.** The call ran and `permissionRequest` did not fire.                                                                                                                                                                                                                                                                                  |
| 12  | `--session-id <uuid>` on a new session                                      | **Pass.** The session directory and the `sessionId` in every hook payload used the minted id.                                                                                                                                                                                                                                                         |
| 13  | Hook processes inherit `copilot`'s environment                              | **Pass.** A variable set when launching `copilot` reached the `sessionStart`, `preToolUse` and `permissionRequest` command hooks.                                                                                                                                                                                                                     |

Also observed:

- **Order of events.** `preToolUse` runs first; `permissionRequest` follows only when the call still needs approval.
  `permissionRequest` fired even with `--allow-tool` (check 2) and for an MCP call under `--yolo`, matching the docs'
  "fires before the permission service runs".
- **Payloads.** `sessionStart`: `sessionId`, `timestamp`, `cwd`, `source: "new"`, `initialPrompt`. `preToolUse`: adds
  `toolCallId`, `toolName`, `toolArgs`. `permissionRequest`: `hookName`, `sessionId`, `timestamp`, `cwd`, `toolName`,
  `toolInput`, `permissionSuggestions`.
- **Tool names differ between the two approval events.** The stub tool is `stub-stub_ping` in `preToolUse` and in
  `--available-tools`, but `stub/stub_ping` in `permissionRequest`. The shell tool is `bash` in both.
- **http hooks on other events are blocked for loopback too** without the variable (`sessionStart` logged "resolves to
  blocked address"); the session carries on.
- **`events.jsonl`** records hook starts and ends, permission requests and results, and per-turn usage
  (`session.usage_record`). Usage was not examined further.
- **Harnu's own Claude hooks do not fire in Copilot.** Copilot reads hooks from a repository's `.claude/settings.json`,
  but not from `~/.claude/settings.json`, where Harnu installs them (`hook-installer.ts`).

From the CLI's help, not probed here:

- **`--session-id` also resumes.** "Resume an existing session or task by ID, or set the UUID for a new session": a
  reused id resumes that session instead of failing, so Harnu must never reuse one.
- **The agent's shell commands get `COPILOT_AGENT_SESSION_ID`**, and hooks get `COPILOT_CLI=1` and
  `COPILOT_PROJECT_DIR`.
- **A command `preToolUse` hook that fails denies the call; one that times out lets it run** (default 30 s,
  `timeoutSec`).
- **Memory belongs to the GitHub account**, so a separate `COPILOT_HOME` does not isolate it. Print mode starts with
  memory off.

### Addendum (2026-12-11): how the command line is parsed

Probed on 1.0.124 for T545 D5 (stripping reserved flags from extra arguments), with a scratch `COPILOT_HOME`, using
only flags that exit before a session starts (`-v`, `-h`, an invalid `--output-format`). The parser behaves like
clap:

- A long flag takes its value as `--flag value` or `--flag=value`. `--version=1` is refused for a flag with no value.
- A long flag is never matched by a prefix: `--resu`, `--versio` and `--outp=json` are all "unexpected argument".
- A short flag takes its value as `-p value`, `-pvalue` or `-p=value`.
- Short flags cluster: `-sv` and `-vs` print the version, `-sh` prints help.
- A short flag that takes a value reads the rest of its cluster as that value: `-nsv` names the session `sv` and does
  not print the version, and `-sn` alone is refused for a missing value. The short flags that take a value are `-C`
  (hidden from `--help`), `-i`, `-n`, `-p` and `-r` (optional value).

## What it means for the design

- **Approvals (§10 item 5).** The https rule does not win: `COPILOT_HOOK_ALLOW_LOCALHOST=1` is enough for both
  approval events, and `COPILOT_HOOK_ALLOW_HTTP_AUTH_HOOKS` is not needed. `answersApprovals: true` and
  `toolCallGate: per-call` are confirmed for Copilot.
- **Which handler D1 uses.** Both work. The difference is how each fails:
  - **`http`**, with Harnu setting `COPILOT_HOOK_ALLOW_LOCALHOST=1` at spawn. If the variable is missing (a user's own
    `copilot` reading the same hook file), the approval hooks are dropped and calls run unguarded: harmless outside
    Harnu, but a launch path that forgets the variable gets no gate and no error. If Harnu is down, every call is
    denied.
  - **`command`**, a constant command that reads port and token from a file (§6 item 1). It needs no variable, runs
    with the launch environment (so it can carry the row id), and fails closed when it exits non-zero, open on a
    timeout. It costs a process per tool call.

  Either way, Harnu's hook file must exit fast and allow (or answer nothing) for a session Harnu did not launch: gate
  it on an environment variable set at spawn, the way A6 does for Antigravity. A fail-closed hook in a user-level file
  would otherwise block the user's own sessions whenever Harnu is not running.

- **Guard and Sentinel.** `preToolUse` runs for calls an allow rule, `--allow-tool` or `--yolo` already authorized,
  and its deny is final. `orchestrator_arm` and auto-deny can be offered on Copilot.
- **Scheduler (§10 item 11, §5.9).** `--available-tools` is exact, built-in and MCP tools alike, and an unknown name
  fails closed. Copilot can declare `toolRestriction: allowlist`, exact, and run `observe` workers. The Copilot
  adapter maps `OBSERVE_TOOLS` (`Read,Grep,Glob,Skill`) to `view,grep,glob,skill` and names MCP tools as
  `<server>-<tool>`. `skill` was not part of this run's list. `act` workers stay a separate decision (§10 item 12).
- **Identity (§5.5).** Confirmed on the minted path: `--session-id` sets the id, and every hook carries it. Hooks also
  inherit the launch environment, so the row id is available to a hook without a handshake.
- **Tool names.** The adapter's hook mapping must normalize `server-tool` (`preToolUse`) and `server/tool`
  (`permissionRequest`) to one name before it reaches the approval bridge.
- **Drift (§5.11).** Two results contradict the vendor page (check 5, and the silent drop in check 3 is not documented
  either). `providers/copilot/contract/` should pin both, so a release that changes either fails CI instead of
  changing whether calls are gated.

## Recommendation

Proceed with D1 on the hook bridge, as planned. Prefer the `command` handler, gated on Harnu's own environment
variable, for the approval events: it fails closed when Harnu's side errors, needs no localhost exception, and does not
silently lose its gate when a variable is missing. `http` stays a measured alternative if per-call process cost turns
out to matter in the reference-fleet measurement (D8).
