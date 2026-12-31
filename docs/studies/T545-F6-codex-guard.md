# T545 F6: the orchestrator guard on Codex, checked on 0.180.0

What Codex CLI 0.180.0 does with Harnu's one `PreToolUse` hook, and what Harnu relies on. F1 checked trust and
denial on 0.174.0 (`T545-F1-codex-app-server-spike.md`, S4 and S5); this repeats both on the tested version with
Harnu's own adapter, hook bridge and script.

Run on 2026-12-31 on macOS with `evals/t545-codex/guard.mjs`: scratch `HOME` and `CODEX_HOME`, the fake model,
`approvalPolicy: "never"` and no sandbox, a profile file that prints text before every command, and the trust given
in the terminal's `/hooks`. 38 checks, all passed: `evals/t545-codex/results/0.180.0/2026-12-31-guard.json`. Rows
marked _probe_ were seen in single runs by hand against the same version and are not in that file.

## Trust

| Question                                                    | Seen                                                                                              |
| ----------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| The entry in a thread's `config` (`hooks.PreToolUse`)       | listed with source `sessionFlags`; the same on start, resume and fork, and as with `-c` (_probe_) |
| Before the operator trusts it                               | `untrusted`, never run, and Codex shows no review question for it                                 |
| After `t` in `/hooks`                                       | `trusted`, at once, for the threads that run too                                                  |
| Harnu and Codex restarted, the script's content changed     | still `trusted`, still denies                                                                     |
| Switched off with Space in one session                      | `enabled: false` there; another running session still denied                                      |
| `/new` in the terminal                                      | that thread has no hook; its row is told, and the badge and the menu item go                      |
| Two Harnu data folders on one Codex home (_probe_)          | they share one place in Codex's list, so each reads the other's trust as `modified`               |
| Whether Codex tells anyone that the trust changed (_probe_) | no. `hooks/list` costs 0.13 ms, so Harnu asks at each turn and when the row's menu opens          |

The trust is kept by the entry's place and a hash of the matcher, the command string and the timeout. The script is
not in the hash. So the entry may never change, and `tests/codex-guard-hook.test.ts` pins its bytes.

## Each kind of call

Denied before it ran, in an armed session: a shell command (`Bash`), a read followed by a write, `apply_patch`,
`apply_patch` run in the shell, a patch whose path leaves `.harnu/`, and a tool of an MCP server
(`mcp__<server>__<tool>`). Let through: `git status`, a write under `.harnu/`, `spawn_agent`, and the subagent's own
write, whose call has the parent's `session_id` and an `agent_id`. The hook ran for `view_image`, `send_input`,
`list_agent_models` and `create_goal` too (_probe_). An operator's own trusted hook that answers "allow" ran beside
it and did not undo the deny.

The script denies by exiting 2 with the reason on stderr. A deny printed as JSON is lost when a profile file prints
something first, and the call then runs (_probe_).

## What Codex does not ask about

- **`write_stdin`**, which types into a command that still runs. A shell opened before the session was armed took a
  `touch` afterwards, with no hook call. An armed session cannot open a new one: Harnu does not know a bare shell as
  a command that only reads.
- **A command the operator runs with `!`** (_probe_).

## When the hook fails

| Case                                         | The call          | Turn   |
| -------------------------------------------- | ----------------- | ------ |
| Harnu's bridge is down                       | denied            | 0.8 s  |
| The bridge accepts and never answers         | denied            | 5.8 s  |
| Another program has its port                 | denied            | 0.8 s  |
| The script exits 1, is killed, or is missing | blocked           |        |
| The script passes the 30 s of the entry      | blocked           | 30.8 s |
| **The script prints nothing and exits 0**    | **the call runs** |        |

The last one is Codex's meaning of "no objection", and there is no setting that changes it. Harnu's script ends that
way in two cases only: the session is not armed, or Harnu answered, with its proof, that it has no objection.

## macOS holds the first run of a new file

The entry first ran the script as a program. One full run then waited more than 19 s in a hook that only did `exit 0`.
Measured on a loaded machine, a new script file run by its path took 22.5 s (median of 3, 25.7 s at most); the same
file read by `/bin/sh` took 12 ms, and a second run by path 15 ms. Harnu writes the script at each start, so the first
calls of every session could have passed the limit, and Codex would have blocked them, armed or not. The entry is
therefore `/bin/sh '<path>' preToolUse` and the file is not executable. The first call after a start with a new script
now takes 0.8 s, the whole turn included.

What the hook costs a session that is not armed: 25 ms a call.
