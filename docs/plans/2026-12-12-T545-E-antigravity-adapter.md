# T545 E: the Antigravity CLI adapter, behind a flag — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan unit by unit. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Harnu can launch and resume an Antigravity CLI (`agy`) session in a PTY, bind it to its row from the first hook, route its tool calls through the existing hook bridge to the Approval Inbox (deny when Harnu's side fails), fold its hooks into a task state, list its conversations, offer it in the client picker with its own settings, refuse what it cannot do (observe workers, fork, messages until Harnu's MCP reaches it), survive a CLI that changes every few days, and leave the `experimentalClients` flag only after the same measurement and Windows check Copilot had (D8). All of it is off by default.

**Architecture:** A third adapter in `src/main/providers/antigravity/`, reached only through `adapter-registry.ts`, on the same hook bridge as Copilot. Two things are new to the seam and land as provider-neutral code first: the **returned-id launch path** (ADR-0028 §2: Harnu cannot mint `agy`'s id, so the row is bound when the first hook posts `conversationId` with the row id Harnu put in the environment), and **runtime version drift handling** (a CLI released nearly daily). Everything else reuses what the D track built for Copilot, and says where it differs.

**Tech Stack:** TypeScript (Electron main), Vue 3 only through the existing data-driven screens, vitest, bash (the hook script; PowerShell if Windows qualifies), Antigravity CLI 1.5.25 as checked in A6 (the version E0 records replaces it).

**Spec:** `docs/specs/T545-agent-adapter-layer.md` (§4 "Antigravity CLI (checked 2026-12-06)", §5.5, §5.7, §5.8, §5.9, §5.11, §5.12, §5.13, §5.15, §9, §10 item 10), `docs/adr/0028-agent-adapter-seam.md` (§2, §5, §8 the feature-to-capability table, §9 the Antigravity column, §10), `docs/studies/T545-A6-antigravity-cli-checks.md` (binding). The D-track plans this one mirrors: D1 (`2026-12-09-T545-D1-copilot-adapter.md`), D2–D4, D5, D6, D7, D8.

**Mission:** `mnt-c26088be`, milestone `mls-3` ("Antigravity runs as a managed client"). This plan is step `stp-10`; each unit below becomes one step of `mls-3` once the operator approves the plan.

## What is known, and what is not

`agy` is **not installed on the machine this plan was written on**, and nothing was installed or run for it. Every fact below is one of three kinds, and the plan says which:

- **Probed (A6):** observed by unit A6 on `agy` 1.5.25, macOS arm64, signed in, 2026-12-06.
- **Vendor docs:** stated on the vendor pages A6 and the spec cite (§12 of the spec), not probed.
- **Unverified:** neither. Each one is either a probe in **E0** (the first unit) or an open decision below. No flag, file name or payload field marked unverified may be written into code before E0 records it.

What A6 established, in one place:

| Fact                                                                                                                                                                      | Kind                                       |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------ |
| Hook processes inherit `agy`'s environment (print mode and TUI)                                                                                                           | Probed (check 1)                           |
| `SessionStart` stdin carries `conversationId`, `transcriptPath`, `cwd`, `workspacePaths`, `modelName`, `artifactDirectoryPath`, `lastUserInput`                           | Probed (check 2)                           |
| A `command` hook can `curl` `127.0.0.1`; a changed port in the command needs no re-trust                                                                                  | Probed (checks 3, 4)                       |
| `PreToolUse` `auto_approve` grants a call the policy refuses; `deny` blocks before execution                                                                              | Probed (checks 5, 6)                       |
| `auto_approve` overrode an explicit `permissions.ask` rule (contradicts the hooks page)                                                                                   | Probed (check 7)                           |
| `SessionStart` `injectSteps` reaches the model as a system message, after the first user turn                                                                             | Probed (check 8)                           |
| `--settings` rejects `hooks` and `mcpServers`; it carries `agentMode`, `toolPermission`, `permissions`                                                                    | Probed (check 9)                           |
| A workspace `.agents/mcp_config.json` server is called, even in an untrusted folder                                                                                       | Probed (check 10)                          |
| Print mode loads workspace hooks in an untrusted folder; the TUI asks for folder trust once and stores it in `trustedWorkspaces`                                          | Probed (check 11)                          |
| `SessionStart` fires on the **first prompt**, not when the TUI opens                                                                                                      | Probed (check 12)                          |
| `--mode` / `agentMode` accept only `accept-edits`, `auto`, `plan` in 1.5.25; `-p` defaults to `auto`, which ran an out-of-workspace `rm` unprompted                       | Probed                                     |
| The hook process runs in `<workspace>/.agents/`                                                                                                                           | Probed                                     |
| `transcript.jsonl` records the model id and per-step tokens; the TUI prints `agy --conversation=<id>` on exit                                                             | Probed                                     |
| Hooks are `command` only, 30 s default timeout; user and workspace `PreToolUse` hooks **fail open on error** since 1.5.25; no exact tool allowlist flag; `agy acp` exists | Vendor docs                                |
| Sessions live under `~/.gemini/antigravity-cli/` (`brain/<id>/.system_generated/logs/transcript.jsonl`, plus SQLite); global config under `~/.gemini/config/`             | Probed (paths seen), layout not documented |

What A6 did **not** establish, and this plan needs: the `PreToolUse` and `Stop` payload fields, the exact `hooks.json` schema, what a hook exit code or a malformed reply does, whether a global `hooks.json` loads in the TUI before folder trust, what `agy` writes at spawn before the first prompt, whether an interactive launch takes a first prompt, model and effort flags, auto-update behaviour, the `--version` format, how `brain/<id>/` names its folder without the SQLite, and anything on Windows. E0 lists them as P-1 to P-16.

## What reuses the Copilot work as is

| Piece (D unit)                                                                                                                                                                      | Used for Antigravity                                                            |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| `experimental-clients.ts` flag and Settings → Clients toggle (D1, D4)                                                                                                               | `antigravity` is one more id; the flag parser already accepts any provider id   |
| `adapter-registry.ts` factory with `experimental`, `statics`, `defaults`, `installedVersion` (D1–D4)                                                                                | One more factory entry                                                          |
| `hook-endpoint-file.ts`: `{ port, token }` at `0600`, removed on close (D1)                                                                                                         | Same file; the Antigravity hook reads it through its own env var                |
| Bridge provider route `/agent/<provider>/<token>/<event>`, resolver chain, Inbox, `HookSource.normalizeHook` / `serializeDecision` (D1)                                             | Unchanged; the adapter supplies the translators                                 |
| `adapter-router.ts` pre-binding buffer (512 events / 30 s), `identity.bound` (C-track)                                                                                              | **First real use.** Built and unit-tested, never exercised by a shipped adapter |
| `providers/contract/surface-core.ts`, `drift-report-core.ts`, `provider-drift.yml` report job (D1)                                                                                  | A third `probe-*` job and contract directory                                    |
| `probe-store.ts` (probe once per CLI version, P12)                                                                                                                                  | Same, plus a cheaper version-change trigger (E2)                                |
| `capability-gates.ts` and every D2 reader (fork, park, dot, Inbox, guard, Sentinel, workers, usage, Active elsewhere, messages, env doc, MCP, subagents, launch fields, extensions) | No new reader expected: the manifest drives them                                |
| `create_session` / `submit_manifest` / Dispatch `provider` (D3), picker, matrix, sidebar glyph (D4)                                                                                 | Data only                                                                       |
| D5 generic launch form, config pane, `client-config-writer.ts` span edits (`jsonc-parser`)                                                                                          | A launch catalog and a config descriptor                                        |
| D6 `workerClientRefusal`                                                                                                                                                            | Refuses `observe` and `act` on Antigravity with no new code                     |
| D7 message queue, envelope, `message_read`, composer-screen worker                                                                                                                  | Only if E9 runs (see D-2)                                                       |
| D8 perf harness, `adapterOwner(provider, job)`, scale fixture, Windows CI job, checklist format                                                                                     | A second client in the same harness                                             |

## What is new for this client, and where it differs from Copilot

1. **No minted id.** `agent-launch.ts` calls `randomUUID()` for every launch and the PTY record, the fleet row and `create_session`'s "materialized" all assume the native id is known at spawn. For `agy` it is known only when the first hook posts it, on the first prompt. A fresh session without a prompt has no native id at all (A6 check 12). This is unit **E1**, built against a fake returned-id adapter so it does not wait for `agy`.
2. **No per-launch hook or MCP flag.** Copilot gets Harnu's hooks with `--plugin-dir` on Harnu's own launches only, and D1 promised "nothing is ever written under `~/.copilot`". `agy` has no such flag (A6 check 9): hooks come from `~/.gemini/config/hooks.json` or a workspace `.agents/hooks.json`. Harnu must write one of them, or a config directory an override points at, if one exists (P-2). This is **D-1**, the decision the whole plan turns on.
3. **Fail-closed is inverted.** Copilot denies when a gate hook exits non-zero, so D1's script exits 2 when Harnu is unreachable. `agy`'s user and workspace `PreToolUse` hooks **fail open on error** (vendor docs, 1.5.25): an exit 2 would let the call run. The Antigravity script must instead print an explicit `deny` reply and exit 0 when Harnu cannot answer, and must answer well inside the hook timeout (30 s default; whether the timeout is set per hook is unverified, P-4). Which outcomes count as an "error" (non-zero exit, empty or malformed stdout, timeout) is P-4.
4. **The row id travels with the hook.** The hook reads two variables Harnu sets at spawn: the endpoint file path and the row id. It wraps stdin in `{"harnuRow": "<row id>", "event": <stdin>}` before posting, so the bridge route needs no new parameter and `normalizeHook` reads both ids. The row id is not a secret; the token still never leaves the endpoint file.
5. **A grant is a different word.** Copilot's Allow is `permissionDecision: allow`. For `agy`, the Inbox's Allow is `auto_approve` (the decision A6 proved grants), and that decision **overrides the operator's own `ask` rules** (check 7). Harnu's answer is final in both directions, so the manifest and the docs never claim that `agy`'s rules back Harnu up. Which reply hands a call back to `agy`'s own prompt (for "no decision") is P-5.
6. **Liveness starts at the first prompt.** ADR-0028 §5 already counts M from the first prompt for Antigravity. Copilot found a spawn-time file (its session lock) to serve as a boot signal; whether `agy` has one is P-7. Without one, Harnu marks the first prompt itself (D-4).
7. **Closed source, Go binary, installer script, released nearly daily**, with hook output that changed within 1.5.x (spec §4, §9). Copilot's drift watcher installs `@github/copilot@latest` from npm; `agy` has no npm package. See "Release cadence" and **E6**.
8. **The hook's working directory is `<workspace>/.agents/`**, not the workspace root (A6). The script uses absolute paths only. What happens in a folder with no `.agents/` is unverified (P-3).

## Release cadence: how the adapter meets an unknown version

`agy` ships nearly every day, closed source, and A6 saw its hook output change within 1.5.x. Copilot's rule ("outside the tested range: config writes stop, the UI says tested up to Y", spec §5.11) would put Antigravity outside its range most days, and for Antigravity a config write is the hook file itself. Stopping it would not make a session safer: `agy` then runs with no Harnu hook, ungated. So the adapter degrades by layer instead (D-8 holds the policy choice):

1. **Detect the version cheaply.** The probe is keyed by the binary's resolved path, size and mtime (one async `stat` at each launch, no process). A change re-runs `agy --version` and the help pages through `spawn-runner.ts`, once per version (P12). `agy update` replacing the binary in place is what this catches; whether `agy` updates itself at launch, and whether that can be turned off for Harnu's launches, is P-13.
2. **Surface drift (help).** A declared flag or subcommand missing from the installed help turns its capability off, exactly as for Copilot (`resume` without `--conversation`, postures without `--mode`). The tested range's `max` is the last version whose surface matched; a newer one reads "Antigravity X, tested up to Y" in Settings → Clients and the row's hover, and the config tab goes read-only. **The hook file is not removed.**
3. **Payload drift (hooks), at runtime.** Every hook body is checked against the pinned shape before it is used (`conversationId` plus the declared fields per event). A `PreToolUse` body Harnu cannot read is never allowed and never passed to the resolver chain: it is answered with the reply that hands the call back to `agy`'s own prompt (P-5), or `deny` if no such reply exists, and the session's Inbox gate reads "approvals in the client" until the next body that parses. A non-gate event Harnu cannot read is dropped and counted (tolerant reader). The first such body per version raises one `notify`-style Activity notice: "Antigravity X sent a hook Harnu does not recognize; approvals for it are back in the client."
4. **Behaviour drift (signed in only).** A surface diff cannot see a changed payload or a changed decision meaning. The behaviour pins in the contract (fail-open matrix, `auto_approve` grants, `deny` blocks, `SessionStart` on the first prompt, `injectSteps` as a system message) are re-checked by hand with a signed-in CLI before `max` is raised past a minor version (D-8).
5. **The drift watcher** runs daily in CI (D-9) and files a `provider-break` or `provider-new-capability` issue per version, as for Claude and Copilot.

## Global Constraints

- **Branching (operator rule, spec §8):** every unit is its own PR with `--base integration/T545-track-d`, never against `main`. Each unit branch is cut from `origin/integration/T545-track-d` and kept level by rebasing, never by merging. The worker never merges.
- **The flag is off by default.** With it off, Harnu behaves byte for byte as on the integration branch: no Antigravity factory in the registry, no hook file written, `/agent/antigravity/…` answers 404, no `stat` of an `agy` binary after boot's single version check for Settings → Clients.
- Code outside `src/main/providers/` never imports a provider directory and never compares a provider id to a string literal (`tests/agent-adapter-seam.test.ts`).
- An adapter never spawns and never imports `child_process` (P11); probes go through `spawn-runner.ts`. No synchronous I/O after boot; no main-thread task over 50 ms (§5.12).
- **The hook fails closed by answer, not by exit code** (item 3 above). It must finish within `HOOK_CURL_MAX_TIME_S` (10 s), well inside `agy`'s hook timeout.
- **A session Harnu did not start is never gated or slowed.** Without Harnu's variables the script exits 0 at once with whatever E0 shows is "no decision" (P-5).
- **Nothing on the developer's or CI's machine touches `~/.gemini`.** Unit tests use fixture trees; live checks use an isolated Harnu instance. Whether a live `agy` run can avoid `~/.gemini` depends on P-2; if it cannot, the live check is the operator's (D-10).
- **The bridge token is a secret**: never in argv, never in `ProcessSpec.env`, never logged; the endpoint file stays `0600`.
- Provider id `antigravity` (D-12); qualified session ids `antigravity:<conversationId>`.
- Tested version: the one E0 records; until then 1.5.25 (A6).
- CLAUDE.md contracts per PR: `CHANGELOG.md`; `docs/user/` when a top-level `src/main/` file, a component or user-visible behaviour lands; `docs/harnu-features.md` + marker bump when a verb's accepted ids, an ACK or a refusal changes; `design.md` first for any UI; i18n keys in `en.json` and `pt-BR.json`; English only; no client identifiers.
- `/local-ci` against `origin/integration/T545-track-d` before every push.

## The capability table for Antigravity

Every row of ADR-0028 §8's feature-to-capability table, with what this track ships and the evidence. "Hidden" means the manifest flag is off and D2's reader hides the feature or refuses with its reason.

| Feature (ADR-0028 §8)                                  | Antigravity in this track                                                                                                         | Manifest                                               | Evidence                                                                                                     |
| ------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------ |
| Fork menu item, fork from a card                       | **Not possible**: fork only in the TUI (`/fork`) or over ACP                                                                      | `fork: false`                                          | Spec §4 table (vendor docs); no fork flag known                                                              |
| Hibernation (park and wake), resume after restart      | Resume **supported** (E3); parking **hidden** (never parked, as Copilot, D2 D-3)                                                  | `resume: true`                                         | TUI prints `agy --conversation=<id>` on exit (probed); resuming in the TUI is P-9                            |
| Task-state dot after a restart                         | **Hidden** (`unknown`) until P-11 shows `transcript.jsonl` carries usable per-step status                                         | `transcriptTruth: false`                               | ADR §9 "false until checked"                                                                                 |
| "No signal" deadline                                   | **Supported**, counted from the first prompt (E5, D-4)                                                                            | `liveness.firstEventMs` from E5's measurement          | ADR §5 (provisional 30 s); A6 check 12                                                                       |
| Approval Inbox                                         | **Supported** (E4)                                                                                                                | `answersApprovals: true`                               | A6 checks 5, 6 (print mode and TUI); payload fields P-6                                                      |
| `orchestrator_arm`, the orchestrator guard             | **Hidden**: `GUARD_ENFORCED_PROVIDERS` is Claude only, as for Copilot                                                             | `toolCallGate: 'per-call'`, guard gate off             | `capability-gates.ts`; stp-3's open follow-up (a bridge resolver reading `armed.json`)                       |
| Sentinel auto-deny                                     | **Gated on E4's fail-open check** (D-7)                                                                                           | `toolCallGate: 'per-call'` only after E4 passes        | A6 check 6; vendor "fails open on error"                                                                     |
| `observe` Scheduler worker                             | **Not possible**: no exact allowlist                                                                                              | `toolRestriction: 'none'`, `headless: false`           | A6; spec §5.9                                                                                                |
| `act` Scheduler worker                                 | **Hidden** (Claude only until RFC §10 item 12 is decided)                                                                         | n/a                                                    | `capability-gates.ts` `ACT_WORKER_PROVIDERS`                                                                 |
| Usage panels, footer cost and context                  | **Hidden** in this track                                                                                                          | `usage: 'none'`                                        | Per-step tokens in `transcript.jsonl` (probed) make `live` a later candidate; not wired                      |
| Per-model usage history, plan cockpit                  | **Hidden**                                                                                                                        | `usage: 'none'`                                        | C3: Claude only                                                                                              |
| "Active elsewhere" zone                                | **Supported if P-10 finds a folder per conversation outside the SQLite**, else Harnu's own sessions only                          | `externalSessions: 'all'` or `'none'` (D-11)           | Global `brain/<id>/` seen in A6; folder attribution unverified                                               |
| `message_session`, `deliverMessage`                    | **Hidden** unless E9 runs                                                                                                         | `receivesMessages: false`                              | Needs Harnu's MCP in the session (D-2); ADR §9                                                               |
| Harnu's environment doc in the session                 | **Supported** through `SessionStart` `injectSteps` (E8); lands after the first user turn                                          | `instructionInjection: 'append'` from E8               | A6 check 8                                                                                                   |
| Harnu's MCP verbs inside the session                   | **Hidden** unless E9 runs                                                                                                         | `mcpRegistration: 'none'`                              | No per-launch flag (A6 check 9); workspace file works (check 10); global file P-14                           |
| Subagent children under a row                          | **Hidden**                                                                                                                        | `subagents: 'none'`                                    | Unverified whether `agy` reports subagents                                                                   |
| Model and effort fields in the launch form             | Model **supported if** P-12 finds a flag; effort the same                                                                         | `launch.models: 'free-text'`, `launch.effort` per P-12 | A6 ran "Gemini 4 Hydrogen, high effort"; how it was chosen is unverified                                     |
| Permission posture field                               | **Supported**: `accept-edits`, `auto`, `plan`; `ask` only if P-12 shows `toolPermission: request-review` gives prompts in the TUI | `launch.postures` per P-12                             | A6 (modes valid in 1.5.25; check 5 used `accept-edits` + `request-review`)                                   |
| Companion mod, bundled skills, mods audit, status line | **Hidden**                                                                                                                        | `extensions: []`                                       | Claude only                                                                                                  |
| Config tab                                             | **Supported** for the user settings file P-12 names, read-only when outside the tested range                                      | descriptor (E7)                                        | `~/.gemini/antigravity-cli/settings.json` exists (A6 removed a `trustedWorkspaces` entry); schema unverified |

## Open decisions

Each has a recommendation, and the units are written to it. Answer only where you disagree. D-1 and D-10 block E4's start; the rest can be answered while E0 and E1 run.

**Answered:** D-1, by the operator on 2026-12-12: yes, as recommended. Harnu uses a Harnu-owned config directory if P-2 finds an override that keeps the sign-in; otherwise it writes its env-gated entries in the global `~/.gemini/config/hooks.json`, under the conditions in the D-1 row.

| #    | Decision                                                               | Options                                                                                                                                                                                                                                   | Recommendation                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| ---- | ---------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| D-1  | Where Harnu's hooks live                                               | (a) a Harnu-owned config directory, if `agy` has an override that keeps the sign-in (P-2); (b) the global `~/.gemini/config/hooks.json`, entries gated on Harnu's env var (A6's preferred option); (c) the workspace `.agents/hooks.json` | **(a) if P-2 finds a supported override; otherwise (b).** (b) breaks the rule D1 kept for Copilot ("nothing under the CLI's home"), so it needs your explicit yes: Harnu writes its entries only when you turn Antigravity on in Settings → Clients, with copy naming the file; edits only its own entries, byte for byte through `jsonc-parser` (D5 D-8); removes them when you turn it off. The entries do nothing without Harnu's variable (they exit at once), so your own `agy` runs are unaffected. Never (c): it writes into your repositories.                            |
| D-2  | Harnu's MCP server inside an Antigravity session                       | (a) none in this track: no mission-step dispatch, no messages, no Harnu verbs; (b) a stdio shim in the global `mcp_config.json` that exits unless Harnu's variable is set and then proxies to Harnu with a per-session credential (E9)    | **(a) for E1–E8, E9 as a separate, later go/no-go after P-14.** A shim is a new always-registered server in your global config, and A6 did not check how a global MCP entry behaves under folder trust. Consequences of (a), stated in the docs: a mission step cannot be dispatched to Antigravity (D2–D4 D-4 already refuses it), `message_session` to it is refused with its reason, and an agent cannot start a session that calls Harnu's verbs.                                                                                                                             |
| D-3  | What "materialized" means for `create_session` on a returned-id client | (a) the process is alive and `identity.bound` arrived; (b) the process is alive                                                                                                                                                           | **(a), and an agent launch on Antigravity must carry a first prompt.** With no prompt, `SessionStart` never fires and the session would never bind, so `create_session` without `prePrompt` on Antigravity is refused `FIRST_PROMPT_REQUIRED` (nothing started). How the prompt gets in is P-8: a launch argument if `agy` has one, else Harnu types it into the PTY after boot, through the existing paste-after-boot path. A session the operator opens from the picker has no such rule: its row reads "Nothing to resume yet" (the D2 state) until the first prompt binds it. |
| D-4  | Where the "no signal" deadline starts                                  | (a) a spawn-time file, if P-7 finds one (Copilot's lock pattern); (b) the first Enter Harnu writes into the PTY; (c) not at all                                                                                                           | **(a) as the boot signal if it exists, and (b) for the hook deadline.** Harnu sees every byte it writes to the PTY, so "a line was submitted and no hook came within M" is observable without reading the screen. A false positive (Enter on an empty composer) only shows "no signal" until the next hook clears it; it never fails or reaps the session (ADR §5).                                                                                                                                                                                                               |
| D-5  | The reply vocabulary                                                   | per P-5                                                                                                                                                                                                                                   | **Inbox Allow → `auto_approve`, Deny → `deny` with a reason, no decision → whatever P-5 shows returns the call to `agy`'s own prompt.** Never `allow` for an Inbox Allow unless P-5 shows it grants without a prompt in every mode. If no reply returns the call to `agy`'s prompt, "no decision" is `deny` and the docs say so.                                                                                                                                                                                                                                                  |
| D-6  | Harnu's answer when it cannot answer                                   | (a) explicit `deny`, exit 0; (b) exit non-zero                                                                                                                                                                                            | **(a).** (b) is an error, and errors fail open since 1.5.25 (vendor). E4 pins every Harnu-side failure (no endpoint file, closed port, frozen bridge, 403/404, malformed reply) to an explicit deny, the same list D1 pinned for Copilot.                                                                                                                                                                                                                                                                                                                                         |
| D-7  | Sentinel auto-deny on Antigravity                                      | (a) on with the manifest's `per-call`; (b) off until checked                                                                                                                                                                              | **(b) until E4's live fail-open matrix passes, then (a).** A hook that never runs (bash missing, the global file edited away, `disableAllHooks`-like settings if `agy` has one) is a silent open door, so the manifest declares `toolCallGate: 'none'` until E4 proves the gate holds, and E4's probe re-checks that the hook file is present before each launch. The orchestrator guard stays Claude-only either way.                                                                                                                                                            |
| D-8  | The tested-range policy for a near-daily CLI                           | (a) Copilot's rule: outside the range, stop config writes and remove nothing; (b) also refuse to launch an untested version; (c) "Release cadence" above: degrade by layer, never block                                                   | **(c).** Blocking would make the client unusable most days; removing the hook would make it ungated. `max` moves forward when the daily watcher's declared-usage diff is clean (a PR the watcher opens, merged by a maintainer), and past a **minor** version only after the behaviour pins are re-checked signed in. A setting to block untested versions can come later if you ask for one.                                                                                                                                                                                     |
| D-9  | How the drift watcher installs `agy` in CI                             | (a) run the vendor's installer script in a GitHub runner, scratch `HOME`, no secrets, `--help` and `--version` only; (b) a maintainer runs the snapshot by hand weekly                                                                    | **(a)**, if E0 shows help runs signed out and offline-tolerant (P-1). It runs closed code from Google in CI with no secret, the same exposure as `npm install @github/copilot@latest`. The job records the installer URL, the binary's SHA-256 and the version in its artifact. If help needs a sign-in, (b) and say so in `docs/dev/provider-drift.md`.                                                                                                                                                                                                                          |
| D-10 | Who runs the signed-in probes and live checks                          | (a) the operator, on their signed-in machine, from a checklist; (b) a session on a machine with `agy` installed and signed in                                                                                                             | **(a), as A6 was run.** Unless P-2 finds a config override, a live `agy` run writes under `~/.gemini/antigravity-cli/` (conversations, `trustedWorkspaces`), so the checklist takes a file listing before, removes what the run added, and diffs after, as A6 did. No agent session signs in or installs `agy`.                                                                                                                                                                                                                                                                   |
| D-11 | External sessions ("Active elsewhere")                                 | (a) `all`, folder from a file in `brain/<id>/`; (b) `none` (Harnu's own rows, from the binding)                                                                                                                                           | **(a) only if P-10 finds the folder in a plain file Harnu can read in a bounded read; otherwise (b).** Never read the SQLite: it would add a native module (CLAUDE.md "Non-obvious behaviors") and an undocumented schema.                                                                                                                                                                                                                                                                                                                                                        |
| D-12 | The provider id                                                        | `antigravity` or `agy`                                                                                                                                                                                                                    | **`antigravity`**, the product's name; `agy` is the binary. Ids read `antigravity:<conversationId>`. The display name is "Antigravity CLI" and the client glyph is D4's generic one (D2–D4 D-9).                                                                                                                                                                                                                                                                                                                                                                                  |
| D-13 | Windows                                                                | (a) E10 mirrors D8's Windows work; (b) macOS and Linux only                                                                                                                                                                               | **(a) if P-15 shows a Windows build and a known hook shell; otherwise (b)**, and the flag is lifted on macOS and Linux with Windows named unverified (D8 D-14's rule).                                                                                                                                                                                                                                                                                                                                                                                                            |

## Units

1 unit = 1 PR = 1 mission step of `mls-3`. Sizes are working days for one agent session; operator time is named separately.

| Unit | Title                                              | Size                          | Depends on            | Can run beside |
| ---- | -------------------------------------------------- | ----------------------------- | --------------------- | -------------- |
| E0   | Probe what A6 left open                            | 0.5 d operator + 1 d write-up | D-10                  | E1             |
| E1   | Bind a session from its first hook                 | 3 d                           | none                  | E0, E2         |
| E2   | Flag, contract, drift slot and probed manifest     | 2 d                           | E0 (P-1, P-13), D-9   | E1             |
| E3   | Launch and resume                                  | 1.5 d                         | E1, E2                | E5, E7         |
| E4   | Hooks, approvals and identity                      | 5 d + operator live check     | E0, E3, D-1, D-5, D-6 | E5, E7         |
| E5   | Listing, external sessions and liveness            | 2 d                           | E0 (P-7, P-10), E2    | E3, E4, E7     |
| E6   | Survive a new version                              | 2 d                           | E4                    | E7, E8         |
| E7   | Client choice and settings parity                  | 2 d                           | E3, E0 (P-12)         | E4, E5, E6     |
| E8   | Harnu's environment doc through `injectSteps`      | 1 d                           | E4                    | E6, E7         |
| E9   | Harnu's MCP, mission steps and messages (optional) | 4 d + operator live check     | E8, D-2 answered (b)  | E10            |
| E10  | Measure, Windows, lift the flag                    | 3 d + operator checklist      | E4–E8                 | E9             |

About 26 agent days with E9, 22 without. The critical path is E0 → E2 → E3 → E4 → E6 → E10; E1 runs from day one because it needs no `agy`.

---

### E0 — Probe what A6 left open

A checklist the operator runs on their signed-in machine (D-10), written up by a session. Output: `docs/studies/T545-E0-antigravity-probes.md` and scrubbed fixtures under `tests/fixtures/antigravity/<version>/` (stdin of every hook event, `--help` pages, `--version`, one `hooks.json`, one `transcript.jsonl` excerpt, a `brain/<id>/` file listing). Each probe names the version it ran on.

| #    | Probe                                                                                                                                                                                                                                                                                                         | Answers           |
| ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------- |
| P-1  | `agy --version` output; `agy --help` and each subcommand's help; whether help runs signed out, with a scratch `HOME`, and offline                                                                                                                                                                             | E2 contract, D-9  |
| P-2  | An env var or flag that relocates `~/.gemini/config/` and/or `~/.gemini/antigravity-cli/`, and whether the sign-in survives it                                                                                                                                                                                | D-1, D-10         |
| P-3  | The `hooks.json` schema (event keys, `command`, a timeout field, unknown keys rejected or kept); whether the global file loads in the TUI before and after folder trust and in print mode; how global and workspace hooks combine (order, which decision wins); the hook's cwd in a folder with no `.agents/` | E4, D-1           |
| P-4  | The fail-open matrix for `PreToolUse`: exit 0 + `deny`; exit 1; exit 2; empty stdout; malformed JSON; a hook that sleeps past the timeout; a per-hook timeout, if any                                                                                                                                         | D-6, D-7, E4      |
| P-5  | What `auto_approve`, `allow`, `ask`, `deny` and `{}` each do in the TUI and in print mode, under `accept-edits` and the interactive default; which one shows `agy`'s own prompt                                                                                                                               | D-5               |
| P-6  | The full stdin of `PreToolUse`, `Stop` and any other event the docs list (a prompt-submit, a post-tool, a notification); the tool name and input fields; an MCP tool's name; `conversationId`'s format                                                                                                        | E4 normalizer     |
| P-7  | What `agy` writes at spawn, before the first prompt (a lock, a `brain/<id>/` folder, nothing), and when it removes it                                                                                                                                                                                         | D-3, D-4, E5      |
| P-8  | Whether an interactive launch accepts a first prompt (positional or flag) and stays interactive                                                                                                                                                                                                               | D-3, E3           |
| P-9  | `agy --conversation=<id>` in the TUI: resumes; an unknown id errors or starts fresh; `SessionStart` fires again on resume with the same `conversationId`                                                                                                                                                      | E3, E4            |
| P-10 | `brain/<id>/` layout: where the folder, title and last activity of a conversation live outside the SQLite; file sizes on a long conversation                                                                                                                                                                  | D-11, E5          |
| P-11 | Whether `transcript.jsonl`'s steps say working or idle after a restart                                                                                                                                                                                                                                        | `transcriptTruth` |
| P-12 | Model and effort flags; `--mode` and `--settings` in interactive mode (inline JSON or a path); the interactive default mode; whether `toolPermission: request-review` prompts in the TUI; the user settings file and its keys                                                                                 | E3, E7, postures  |
| P-13 | Auto-update at launch, and a flag or env var that stops it; whether `agy update` replaces the binary at the same path                                                                                                                                                                                         | E2, E6            |
| P-14 | A global `mcp_config.json` entry: loads in the TUI and print mode, under folder trust; env expansion; a stdio server inherits `agy`'s env                                                                                                                                                                     | D-2, E9           |
| P-15 | A Windows build; which shell runs a `command` hook there                                                                                                                                                                                                                                                      | D-13, E10         |
| P-16 | A subagent or task tool, and whether hooks name it                                                                                                                                                                                                                                                            | `subagents`       |

Acceptance criteria:

- The E0 study answers every probe P-1 to P-16 with a result and the version it ran on, or says it could not be run and why.
- Every hook event's stdin is committed as a scrubbed fixture.
- A file listing of `~/.gemini` before and after the run shows nothing left changed.

### E1 — Bind a session from its first hook (provider-neutral)

The returned-id path of ADR-0028 §2, built against a fake adapter that declares `mintsSessionId: false`, so it needs no `agy`. It also serves Codex later.

Files: `src/main/agent-launch.ts` (mint only when `mintsSessionId`; otherwise return `nativeId: null` and put the row id in the spec's env through the adapter), `src/main/pty.ts` (the agent PTY record holds `{ provider, harnuSessionId, nativeId: string | null }` and fills it on `identity.bound`), `src/main/adapter-router.ts` (exercise the buffer from a hook route), `src/main/adapter-sessions.ts` and the renderer's session store (a row known only by its row id, migrated to `provider:nativeId` on binding, as the `synthetic-<uuid>` migration does for Claude), `src/main/mcp/tool-handlers.ts` (`create_session` materializes on binding for a returned-id client; `FIRST_PROMPT_REQUIRED`, D-3), `tests/fakes/returned-id-adapter.ts`.

Acceptance criteria:

- A launch of a returned-id client mints no native id and its row is bound to `provider:nativeId` when the first hook posts it.
- Events that name a native id before its binding are replayed in order on `identity.bound`, and an overflow shows "no signal".
- `create_session` on a returned-id client without a first prompt is refused `FIRST_PROMPT_REQUIRED` and starts nothing.
- Claude and Copilot launch argv and row identity are unchanged (the existing characterization tests stay green).

Docs: `docs/harnu-features.md` (the new refusal, and that `create_session`'s `ok:true` on such a client means bound) + marker bump; `CHANGELOG.md` only if a user can see it (not yet).

### E2 — Flag, contract, drift slot and probed manifest

Mirrors D1 PR 1. Files: `src/main/providers/antigravity/{provider-id.ts,adapter.ts,cli.ts,paths.ts,version.ts,probe.ts}`, `src/main/providers/antigravity/contract/{README.md,contract.ts,surface.ts,surface.json,drift-report.ts}`, `scripts/provider-drift/antigravity-drift.ts`, `.github/workflows/provider-drift.yml` (a `probe-antigravity` job per D-9), `docs/dev/provider-drift.md`, `src/main/adapter-registry.ts`.

- Declared usage, from E0 only: the resume flag (P-9), `--mode` (P-12), `--settings` and its three keys (A6), the model and effort flags if they exist (P-12), any update-off switch (P-13). Hook events `SessionStart`, `PreToolUse`, `Stop` and what P-6 adds, all `listed: false` (observation only, as Copilot's).
- Behaviour pins, each with its evidence: A6 checks 5, 6, 7, 8, 12 and the fail-open matrix (P-4).
- Manifest defaults: every gated capability off until its unit lands (the D1 rule: the manifest never claims what is not wired). `mintsSessionId: false`, `resume: false` (E3), `answersApprovals: false` (E4), `externalSessions: 'none'` (E5), `fork: false`, `transcriptTruth: false`, `usage: 'none'`, `toolRestriction: 'none'`, `toolRestrictionExact: false`, `toolCallGate: 'none'`, `headless: false`, `receivesMessages: false`, `mcpRegistration: 'none'`, `instructionInjection: 'none'`, `subagents: 'none'`, `liveness.firstEventMs: 30_000` (provisional), `extensions: []`.
- The version watch: probe keyed by path, size and mtime (one async `stat` per launch); a change re-probes once.

Acceptance criteria:

- With the flag off, the registry offers no Antigravity adapter and nothing under `providers/antigravity/` runs.
- The probe turns a capability off when its declared flag is missing from the installed help, and runs the help pages once per binary version.
- The drift watcher produces an Antigravity report on its scheduled run, or the README says why it is manual (D-9).

### E3 — Launch and resume

Mirrors D1 PR 2. Files: `src/main/providers/antigravity/launch-args.ts`, `adapter.ts`, `src/main/agent-launch.ts`.

- New: `agy` with the posture (`--mode` or `--settings`, per P-12), the model and effort if declared, and the first prompt per P-8. `ProcessSpec.env`: the row id variable, the update-off switch if P-13 found one. No hook variable yet.
- Resume: the resume flag with the conversation id; the native id is known at spawn, so the row binds at launch, like a minted id.
- A first prompt with no launch argument is typed after boot through the existing paste-after-boot path, and the row's `failureReason: "prompt_undelivered"` applies as for Claude.

Acceptance criteria:

- A flagged launch starts `agy` in a Harnu PTY with only declared flags (the contract test checks the argv).
- A resume names the conversation id and binds the row at spawn.
- Postures the manifest does not list are refused before anything starts.

### E4 — Hooks, approvals and identity

Mirrors D1 PR 3, with the differences named in "What is new". Files: `src/main/providers/antigravity/{hook-file.ts,hook-events.ts,hook-launch.ts}`, `resources` or generated `harnu-hook.sh` (the same packaging choice D1 made), `src/main/client-config-writer.ts` reuse for the hook file (D-1 (b)), `tests/antigravity-hook-script.test.ts` (runs the real script with `bash` against a local server, as D1's test does), `tests/antigravity-hook-events.test.ts` (E0 fixtures), `tests/hook-bridge-provider-route.test.ts` (extend).

- The hook file: written only while the flag is on (D-1), one Harnu entry per declared event, removed when the flag goes off. The writer refuses to touch a file it cannot parse and says so in Settings → Clients.
- The script: no Harnu variable → exit 0 with the "no decision" reply (P-5). Endpoint file missing, malformed, port closed, server silent past 10 s, non-2xx → on a gate, print the `deny` reply and exit 0; on any other event, exit 0 and print nothing. It wraps stdin with the row id. It never prints the token.
- `normalizeHook`: reads `harnuRow` and `conversationId`; emits `identity.bound` the first time; maps the tool fields to Claude's names (`tool_name`, `tool_input`, `session_id`, `cwd`) per E0's fixtures.
- Fold: `SessionStart` → `working` (it fires on the first prompt, which is in flight), `PreToolUse` → `working`, `Stop` → `idle`, more per P-6; unknown → a sign of life, no state move.
- `serializeDecision`: D-5.
- A launch checks the hook file still holds Harnu's entries before it starts; if not, it launches without Harnu's gate and the row's Inbox gate reads "approvals in the client".
- `toolCallGate: 'per-call'` and `answersApprovals: true` are turned on in this unit, the first only once the live check below passes (D-7).

Live check (the operator, D-10, on an isolated Harnu instance): an Inbox Allow runs a `touch`; a Deny blocks it; an MCP call shows its tool name; with the bridge killed, frozen (SIGSTOP) and replaced by a closed port, a gated call is denied within 11 s and the file does not appear; the row is bound to `antigravity:<conversationId>` after the first prompt; an `agy` the operator starts in their own terminal runs with no Harnu hook effect and no delay.

Acceptance criteria:

- An Antigravity session's tool calls reach the Approval Inbox, and Allow and Deny are obeyed.
- A gated call is denied when Harnu's hook side fails in each way the script test lists.
- The row binds to `antigravity:<conversationId>` from the first hook, with the row id Harnu set at spawn.
- An `agy` session Harnu did not start is neither gated nor slowed by Harnu's hook entries.

Docs: `docs/user/approval-inbox.md` (Antigravity approvals, deny-when-Harnu-is-down, that Harnu's answer overrides Antigravity's own `ask` rules, and the global file Harnu edits under D-1), `docs/user/settings.md`, `CHANGELOG.md`, `docs/harnu-features.md` (an agent can now see `antigravity:<id>` rows and their approvals) + marker bump.

### E5 — Listing, external sessions and liveness

Mirrors D1 PR 4 and D1 Task 10's liveness. Files: `src/main/providers/antigravity/session-store.ts`, `adapter.ts` (`listSessions`, `sessionExists`, `release`, the boot watch), `tests/fixtures/antigravity-home/`.

- Listing reads `brain/<id>/` per D-11 and P-10, newest first, paged, at most one bounded read per conversation, async only, never the SQLite, never deriving state. Incremental: the D8 batching rule for the first listing after start (operator decision on stp-9: spread over several ticks in bounded batches).
- Liveness per D-4, under owner `adapter:antigravity.boot-watch`; M set from ten cold launches measured in the operator's live run, by ADR-0028 §5's rule.

Acceptance criteria:

- Antigravity conversations Harnu did not start appear under their folder in "Active elsewhere", or the manifest says `externalSessions: 'none'` and the docs say why (D-11).
- A missing store reads as "none" and an unreadable one as "could not look", never the same.
- A launched session whose hooks never arrive after a submitted prompt shows "no signal", and an idle unprompted session does not.

### E6 — Survive a new version

The runtime half of "Release cadence". Files: `src/main/providers/antigravity/{probe.ts,hook-events.ts,adapter.ts}`, the Activity notice through the existing notification path, `ClientMatrix` / Settings → Clients copy (data only; `design.md` first if any copy component changes).

Acceptance criteria:

- A binary replaced in place is re-probed at the next launch, and the row and Settings → Clients name the new version and the tested one.
- A `PreToolUse` body that fails the pinned shape is never allowed and never reaches the resolver chain, and the session's Inbox gate reads "approvals in the client".
- The first unreadable hook body of a version raises exactly one Activity notice for that version.
- An out-of-range version keeps Harnu's hook entries and makes the config tab read-only.

### E7 — Client choice and settings parity

Mirrors D4 and D5b/D5c as data. Files: `src/main/providers/antigravity/{launch-catalog.ts,config-descriptor.ts}`, `ANTIGRAVITY_CLIENT_STATICS` (`displayName: 'Antigravity CLI'`, the install command from the vendor docs, `resumeCommand` from P-9), `surface.json` gains `configKeys` if P-12 finds a documented list. Scheduler: no code, a test that `create_worker` with `provider: 'antigravity'` is refused for `observe` (no exact allowlist) and `act`, with the reason in the ACK.

Acceptance criteria:

- The New session dialog, the "+" client menu and Settings → Clients offer Antigravity CLI while its flag is on, with the capability matrix row generated from its manifest.
- The Startup dialog shows only the launch fields Antigravity declares, and its config tab edits only Harnu-known keys, byte for byte.
- A Scheduler worker on Antigravity is refused at create and update with the reason.

Docs: `docs/user/settings.md`, `docs/user/scheduler.md` (the refusal), `CHANGELOG.md`, i18n keys in both locales.

### E8 — Harnu's environment doc through `injectSteps`

Files: `src/main/providers/antigravity/hook-events.ts` (the `SessionStart` reply carries `injectSteps` with the features doc, once per conversation, not again on resume unless P-9 shows a resumed session lost it), `adapter.ts` (`instructionInjection: 'append'`).

Acceptance criteria:

- The first `SessionStart` of a Harnu-launched session replies with Harnu's environment doc as an injected step.
- The session preview no longer says "no environment doc" for an Antigravity row.

Docs: `docs/harnu-features.md` gains no new verb; the user docs say the doc lands after the first prompt. `CHANGELOG.md`.

### E9 — Harnu's MCP, mission steps and messages (optional, D-2)

Only if D-2 is answered (b) after P-14. A stdio shim registered once in the global `mcp_config.json`, exiting at once without Harnu's variable, proxying to Harnu with the per-session credential D7 introduced; then `mcpRegistration: 'launch'`, mission-step dispatch to Antigravity, and D7's `deliverMessage` (a one-line notice at an idle prompt, the body through `message_read`), with Antigravity's composer screen model added to D7's worker.

Acceptance criteria:

- An `agy` session Harnu launched lists only the Harnu verbs its credential allows, and one the operator started lists none.
- A message to an idle Antigravity session arrives as D7's bounded notice and its body only through `message_read`.
- A mission step can be dispatched to Antigravity, and its worker reaches its scoped verbs.

### E10 — Measure, Windows, lift the flag

Mirrors D8. The perf harness gains `antigravitySessions` in `REFERENCE_SCALE` (D8 D-3's worst case), one case per job (`list`, `boot-watch`, `hook:<event>`), owners `adapter:antigravity.<job>`. Windows per D-13: CLI lookup, the hook's Windows twin (shell per P-15), folder matching through D8's `sameFolder`, the Windows CI job's test list, and an operator checklist. The flag lift is copy and defaults only, on the operator's decision, in its own PR.

Acceptance criteria:

- Every Antigravity job is measured on the reference fleet with real figures in a committed report, and none breaks the performance contract.
- An Antigravity session works end to end on Windows, or the docs and the client row name Windows as unverified (D-13).
- The operator decides to lift the Antigravity flag.

## Ordering

```
E0 (operator) ──┬─> E2 ──> E3 ──> E4 ──> E6 ──┐
                │           │      ├──> E8 ───┼──> E10 ──> flag lift
E1 ─────────────┼───────────┘      │          │
                ├─> E5 ────────────┴──────────┤
                └─> E7 (after E3) ────────────┘
                                   E8 ──> E9 (only if D-2 is (b))
```

E1 and E0 start together. E5 and E7 run beside E4. E6 and E8 run beside each other.

## Risks

| Risk                                                                    | Why it matters                                                        | What the plan does                                                                                              |
| ----------------------------------------------------------------------- | --------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| Hooks fail open on error                                                | A broken Harnu hook is an ungated session                             | D-6 (deny by answer), D-7 (no Sentinel until checked), the pre-launch hook-file check, E4's failure matrix      |
| Harnu edits a file in the operator's `~/.gemini`                        | It breaks the rule D1 kept and touches every `agy` run on the machine | D-1 asks for it explicitly; owned entries only, byte for byte, env-gated, removed when the client is turned off |
| `auto_approve` overrides the operator's own `ask` rules                 | An Inbox Allow is stronger than the operator may expect               | Said in the Inbox docs and Settings → Clients copy; the manifest never claims Antigravity's rules back Harnu up |
| A format change every few days                                          | Payloads and flags move under a shipped adapter                       | "Release cadence", E6, the daily watcher, behaviour pins re-checked before `max` passes a minor version         |
| The returned-id path is new to the shipped code                         | Rows, `create_session` and missions assumed a known id                | E1 lands first, provider-neutral, against a fake, with Claude and Copilot characterization unchanged            |
| A session never prompted never binds                                    | A row with no native id cannot resume or be messaged                  | D-3: agent launches carry a first prompt; an operator's unprompted row reads "Nothing to resume yet"            |
| Nobody on the team can run `agy` signed in without touching `~/.gemini` | Probes and live checks write the operator's real store                | D-10: operator-run checklists with a before/after listing, unless P-2 finds an override                         |
| No exact allowlist                                                      | Read-only workers cannot be trusted                                   | `observe` refused (spec §5.9); `plan` mode is not a substitute until shown read-only                            |
| The vendor's own app and Remote Control overlap with Harnu              | Demand may not follow                                                 | Same objection the spec records for vendor apps (§7(d)); the operator decided the demand on 2026-12-09          |

## Out of scope (named so nobody builds it here)

Fork; `usage: 'live'` from the status line or `transcript.jsonl` tokens; `act` workers on any non-Claude client (RFC §10 item 12); the orchestrator guard for a non-Claude client (stp-3's follow-up, shared with Copilot); ACP (`agy acp`) as a seam; Remote Control; reading Antigravity's SQLite; workspace `.agents/` files in the operator's repositories; parking and waking an Antigravity session; Codex (its own plan, `stp-11`).
