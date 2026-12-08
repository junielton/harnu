# Golden corpus: Claude Code (T542)

A scrubbed, real Claude Code capture and the snapshots of three pure derivations over it. It
is the characterization test the T545 adapter layer needs before it touches how the fleet
reader derives state ([spec §8](../../../../../../docs/specs/T545-agent-adapter-layer.md#8-plan),
unit A1). Since T545 C7 it is the corpus inside Claude's contract directory
(`src/main/providers/claude/contract/`, [spec §5.11](../../../../../../docs/specs/T545-agent-adapter-layer.md#511-provider-drift)),
moved from `tests/fixtures/golden-corpus/claude-code/` with every snapshot byte for byte.

The test is [`tests/golden-corpus.test.ts`](../../../../../../tests/golden-corpus.test.ts). A snapshot that
moves is a behaviour change: say why in the PR that moves it.

## What it holds

| Captured with      | Value                                                    |
| ------------------ | -------------------------------------------------------- |
| Claude Code        | 2.1.337 (macOS, `~/.local/bin/claude`)                   |
| Model              | Haiku (`--model haiku`), to keep a capture cheap         |
| Working directory  | a worktree of this repo, renamed to `/work/harnu/.claude/worktrees/golden-corpus` |
| Captured on        | 2026-12-06; timestamps rebased to start at 2026-01-01T09:00:00Z |

Four sessions, all from one conversation. Ids are the scrubbed fakes.

| Session                                | How it was made                                  | What it covers                                                                                                     |
| -------------------------------------- | ------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------ |
| `…0016`                                | interactive `claude`, then `claude --resume`     | a Bash call behind a permission request, an `idle_prompt` notification, a background subagent, `/exit`; then a resume with a second permission request and its `permission_prompt` notification, `/exit` again. Records the CLI appended after the last exit (a late `queue-operation` and a `system` notice) are kept. |
| `…0016/subagents/agent-a…0001`         | the subagent launched by `…0016`                 | a sidechain transcript (`isSidechain: true`) and its `.meta.json`                                                  |
| `…0001`                                | interactive `claude --resume …0016 --fork-session` | a fork: a new session id carrying the parent's history                                                           |
| `…006d`                                | `claude -p --resume …0016 --fork-session`        | a headless fork (`entrypoint: sdk-cli`), which the fleet scan filters out by design                                |

`hooks.ndjson` is every hook body the four sessions fired, in the order they fired:
`SessionStart` (`startup`, `resume`, `fork`), `UserPromptSubmit`, `PreToolUse`,
`PermissionRequest`, `PostToolUse`, `Notification` (`idle_prompt`, `permission_prompt`),
`Stop`, `SubagentStart`, `SubagentStop` (some from the CLI's own side agents, which leave no
transcript), and `SessionEnd` (`prompt_input_exit`, `other`). Subagent events carry `agent_id`.
It holds more events than Harnu's installer subscribes to (no `PostToolUse` or `Subagent*`
there); the reducer is pure over any event, so all of them are folded.

### Measured sizes

| File                                                     | Bytes  | Lines |
| -------------------------------------------------------- | -----: | ----: |
| `hooks.ndjson`                                           | 30,775 |    39 |
| `projects/…/…0016.jsonl`                                 | 81,468 |   133 |
| `projects/…/…0016/subagents/agent-a…0001.jsonl`          | 41,975 |    30 |
| `projects/…/…0016/subagents/agent-a…0001.meta.json`      |    342 |     1 |
| `projects/…/…0001.jsonl`                                 | 76,692 |   106 |
| `projects/…/…006d.jsonl`                                 | 76,350 |   111 |
| `snapshots/` (7 files)                                   | 65,847 | 2,505 |

About 390 KB on disk in all. The test runs in about 50 ms.

## What the test snapshots

| Snapshot                         | Derivation                                                                                                                    |
| -------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| `scan-folders-tiered.json`       | `scanFoldersUncached` as production runs it: the tiered scrape, where an old transcript in a gone folder is read head-only   |
| `scan-folders-full.json`         | `scanFoldersUncached` with `fullScrape: true`                                                                                 |
| `transcript-truth.<id>.json`     | `deriveTranscriptTruth` over every prefix of each transcript, recorded where the result changes                              |
| `task-state.json`                | `reduceTaskState` (and the production `TaskStateRegistry` fold) over `hooks.ndjson`, normalized the way `hook-bridge.ts` does |
| `hook-fanout.json`               | Every `hooks.ndjson` body POSTed to the real hook server, then through the task-state hub: what the renderer's `claude:hook` and the in-main observers receive (T545 C4, [`golden-corpus-events.test.ts`](../../../golden-corpus-events.test.ts)) |
| `telemetry.json`                 | Every `statusline.ndjson` blob through `parseStatusLineBlob`, and the fleet fold over the blobs seen so far (T545 C4)         |
| `adapter-events.json`            | The same run as `hook-fanout.json`, read at the router: the `AdapterEvent`s the Claude adapter emitted for each admitted hook, and the address each was routed by (T545 C4) |

Determinism: the test copies `projects/` to a temp root and pins each file's mtime to its last
`timestamp`, so nothing reads the clock. It replaces the temp root with `<root>` and masks
`created`, a file's birth time, which a test cannot set. The capture's folder does not exist on
any machine, so the scan's existence and git probes always answer the same.

To accept an intended change: `npx vitest run tests/golden-corpus.test.ts -u`, then review the
snapshot diff.

## How it was made

1. **Capture.** From a worktree of this repo, with
   [`scripts/golden-corpus/capture/drive-claude.py`](../../../../../../scripts/golden-corpus/capture/drive-claude.py)
   and its `hook-dump-settings.json` (a command hook on every event that appends the body to
   `$T542_HOOK_LOG`, and an `ask` rule so `echo` always raises a permission request):

   ```bash
   D=scripts/golden-corpus/capture
   python3 $D/drive-claude.py startup "$PWD" /tmp/t542/hooks.ndjson
   python3 $D/drive-claude.py resume  "$PWD" /tmp/t542/hooks.ndjson <session-id>
   T542_HOOK_LOG=/tmp/t542/hooks.ndjson claude --model haiku --settings $D/hook-dump-settings.json \
     --resume <session-id> --fork-session -p "Reply with the single word: forked"
   python3 $D/drive-claude.py fork    "$PWD" /tmp/t542/hooks.ndjson <session-id>
   ```

   The startup leg waits about a minute on purpose, for the `idle_prompt` notification. The
   resume leg waits for `permission_prompt` before approving; it fires a few seconds after the
   `PermissionRequest` hook. Copy the four transcripts and the session's `subagents/` folder out
   of `~/.claude/projects/<slug>/` once every leg has exited.

2. **Scrub.** [`scripts/golden-corpus/scrub-claude-corpus.mjs`](../../../../../../scripts/golden-corpus/scrub-claude-corpus.mjs):

   ```bash
   node scripts/golden-corpus/scrub-claude-corpus.mjs --src <copied slug folder> \
     --hooks /tmp/t542/hooks.ndjson --src-cwd "$PWD" --src-branch "$(git branch --show-current)" \
     --out src/main/providers/claude/contract/corpus
   ```

   It renames every UUID, `toolu_`/`msg_`/`req_` id and agent id to a sequential fake, the
   same fake everywhere; rewrites the capture folder, the home directory and the temp
   directory to neutral paths; rebases timestamps; keeps conversation text (this repo's own
   prompts, the model's replies, this repo's `package.json`) but blanks `<system-reminder>`
   blocks, meta messages, thinking and signatures; and keeps only the structural fields of
   every other record (attachments, API request shapes, account and cost records), whose
   other strings become `redacted` and whose lists keep their first three items. It refuses
   to write a file that still holds the home path, the user name, the host name, an e-mail
   address, a real UUID or a token-looking string. Re-running it over the same input writes
   byte-identical output.

3. **Snapshot.** Delete `snapshots/` and run the test once.

### The status-line capture (T545 C4)

`statusline.ndjson` is a separate capture: one interactive session (the startup leg above) with
a status-line command that appends each blob Claude Code hands it, wrapped as
`{ "at": <epoch seconds>, "blob": … }`. Captured on 2026-12-06 with Claude Code 2.1.337 and Haiku,
in a fresh, trusted scratch folder holding only a `package.json` (Claude Code asks whether to trust
a new folder once; answer yes before the capture). Nine blobs: two before the first turn
(`used_percentage` still `null`, no rate limits), then one per redraw as cost, context and the
rate-limit windows arrive. Its ids are fakes local to that file.

```bash
D=scripts/golden-corpus/capture
T542_SETTINGS=$D/statusline-dump-settings.json T542_STATUSLINE_LOG=/tmp/t542/statusline.ndjson \
  python3 $D/drive-claude.py startup <scratch folder> /tmp/t542/sl-hooks.ndjson
node scripts/golden-corpus/scrub-claude-corpus.mjs --statusline /tmp/t542/statusline.ndjson \
  --src-cwd <scratch folder> --src-branch <its branch> --out src/main/providers/claude/contract/corpus
```

The status-line mode rewrites every string like the rest of the corpus, rebases `at` to epoch ms
from the corpus base time, moves each `resets_at` by the same offset, and keeps every number.

## Known gaps

No `StopFailure` (so `provider.error` is covered by unit tests, not by the corpus), no
`telemetry.updated` (the Claude adapter does not map the status line to adapter events yet, so
`telemetry.json` pins the parser and the fleet fold only), no compaction (`PreCompact`, `compact_boundary`), no `AskUserQuestion` or
`ExitPlanMode` wait, no `/rename`, no team or teammate session. A wider corpus is a later
item ([spec §10](../../../../../../docs/specs/T545-agent-adapter-layer.md#10-open-questions)).
