# T545 F6: the orchestrator guard on Codex, checked on 0.180.0

What Codex CLI 0.180.0 does with Harnu's one `PreToolUse` hook, and what Harnu relies on. F1 checked trust and
denial on 0.174.0 (`T545-F1-codex-app-server-spike.md`, S4 and S5); this repeats both on the tested version with
Harnu's own adapter, hook bridge and script.

Run on 2026-12-31 on macOS with `evals/t545-codex/guard.mjs`: scratch `HOME` and `CODEX_HOME`, the fake model,
`approvalPolicy: "never"` and no sandbox, a profile file that prints text before every command, and the trust given
in the terminal's `/hooks`. 66 checks, all passed: `evals/t545-codex/results/0.180.0/2026-12-31-guard.json`. Rows
marked _probe_ were seen in single runs by hand against the same version and are not in that file.

## Trust

| Question                                                    | Seen                                                                                                                                                  |
| ----------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| The entry in a thread's `config` (`hooks.PreToolUse`)       | listed with source `sessionFlags`; the same on start, resume and fork, and as with `-c` (_probe_)                                                     |
| Before the operator trusts it                               | `untrusted`, never run, and Codex shows no review question for it                                                                                     |
| After `t` in `/hooks`                                       | `trusted` at once in that thread and in threads started later; a thread already open stays `untrusted`, also after a turn, until `t` is pressed there |
| Harnu and Codex restarted, the script's content changed     | still `trusted`, still denies                                                                                                                         |
| Switched off with Space in one session                      | `enabled: false` there; another running session still denied                                                                                          |
| `/new` in the terminal                                      | that thread has no hook; its row is told, and the badge and the menu item go                                                                          |
| Two Harnu data folders on one Codex home (_probe_)          | they share one place in Codex's list, so each reads the other's trust as `modified`                                                                   |
| Whether Codex tells anyone that the trust changed (_probe_) | no. `hooks/list` costs 0.13 ms, so Harnu asks at each turn and when the row's menu opens                                                              |

The trust is kept by the entry's place and a hash of the matcher, the command string and the timeout. The script is
not in the hash. So the entry may never change, and `tests/codex-guard-hook.test.ts` pins its bytes.

## Each kind of call

The guard judges `apply_patch` alone, as Claude's judges only `Edit`, `Write` and `NotebookEdit` (the operator's
decision, 2026-12-31). The entry's matcher is `apply_patch`, so for any other call Codex does not run the hook at all,
and neither a stopped Harnu nor a missing script holds one back.

| In an armed session                                                   | Seen                                                                         |
| --------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| `apply_patch`, also with a path that leaves `.harnu/`                 | denied before it runs                                                        |
| `apply_patch` or `applypatch` with a here-document in a shell command | denied: Codex reports it as an `apply_patch` call too, after the `Bash` one  |
| The same after `cd <folder> &&`                                       | judged by that folder, which Codex gives as the call's `cwd`                 |
| A patch in a script of code mode (`tool_mode: code_mode_only`)        | denied before it runs                                                        |
| A patch under `.harnu/`, in each of these ways                        | runs                                                                         |
| A subagent's patch, v1 and v2 (`multi_agent_version`)                 | runs: its call has the parent's `session_id` and an `agent_id`               |
| The v2 subagent tools (`spawn_agent`, `followup_task` and four more)  | go on, the hook does not run                                                 |
| A shell command, a tool of an MCP server, with Harnu up or down       | go on, the hook does not run                                                 |
| A patch piped into `apply_patch`, quoted, or after another command    | runs: to Codex it is a shell command (piped in the file; the others _probe_) |
| A shell command that needs the operator's yes, in a session that asks | still asks, and a no holds                                                   |

The first version judged every call and kept a list of harmless tools. With code mode and v2 subagents, which most
models of Codex's catalog use, that list denied the subagent tools, so a promoted session could not delegate. Nothing
of it is left.

An operator's own trusted hook that answers "allow" ran beside Harnu's and did not undo the deny. The script denies by
exiting 2 with the reason on stderr. A deny printed as JSON is lost when a profile file prints something first, and the
call then runs (_probe_).

## What a patch names

The guard reads a patch as Codex 0.180.0 does (`apply-patch/src/streaming_parser.rs` of that tag). Read otherwise, a
path can look allowed and be written elsewhere:

- Only a line feed ends a line. A carriage return or U+2028 in a path is part of it: `.harnu/k<CR>/../../a` is `a`.
- The path is all that follows `File: `. With a second space it starts with a space, so `/tmp/claude-…` after it is a
  folder of the repo.
- White space around a header is trimmed, but while a file is updated only after it. There a line that starts with a
  space is the file's text, so a file under `.harnu/` may quote a patch.

## What the guard does not see

- **A file written by a shell command** or by a tool of an MCP server, as with Claude.
- **`write_stdin`**, which types into a command that still runs: Codex runs no hook for it.
- **A command the operator runs with `!`** (_probe_).
- **A link inside `.harnu/` that points outside it.** The path is judged as it is written, as in Claude's guard.

## When the hook fails

| Case                                         | The call           | Turn   |
| -------------------------------------------- | ------------------ | ------ |
| Harnu's bridge is down                       | denied             | 0.8 s  |
| The bridge accepts and never answers         | denied             | 5.8 s  |
| Another program has its port                 | denied             | 0.8 s  |
| The script exits 1, is killed, or is missing | blocked            |        |
| The script passes the 30 s of the entry      | blocked            | 30.8 s |
| **The script prints nothing and exits 0**    | **the patch runs** |        |

The last one is Codex's meaning of "no objection", and there is no setting that changes it. Harnu's script ends that
way in two cases only: the session is not armed, or Harnu answered, with its proof, that it has no objection.

Two more cases are denied with a reason of their own (`tests/codex-guard-hook.test.ts` and
`tests/codex-guard-decision.test.ts`): Harnu's list of armed sessions cannot be read, which holds back the patches of
every session until the file is deleted; and a patch of more than 8 MB in an armed session. The script calls
`curl -q`, so a `~/.curlrc` changes nothing. curl gets the address, which holds the bridge's token, from a pipe and not
as an argument, so `ps` does not show it.

A subagent's patch is held back in none of these cases: the script lets it through before it asks. It reads `agent_id`
only from the fields Codex writes before `tool_input`, where the model has no text. The rows for a script that fails or
is missing are the exception: there Codex blocks every patch, a subagent's too.

## macOS holds the first run of a new file

The entry first ran the script as a program. One full run then waited more than 19 s in a hook that only did `exit 0`.
Measured on a loaded machine, a new script file run by its path took 22.5 s (median of 3, 25.7 s at most); the same
file read by `/bin/sh` took 12 ms, and a second run by path 15 ms. Harnu writes the script at each start, so the first
patches of every session could have passed the limit, and Codex would have blocked them, armed or not. The entry is
therefore `/bin/sh '<path>' preToolUse` and the file is not executable. The first call after a start with a new script
now takes 0.8 s, the whole turn included.

What the hook costs a session that is not armed: 11 to 25 ms a patch, and nothing for any other call.
