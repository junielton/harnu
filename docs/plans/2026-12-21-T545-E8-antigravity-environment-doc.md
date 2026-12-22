# T545 E8: Antigravity sessions get Harnu's environment doc — Implementation Plan

> **Status:** approved by the operator, 2026-12-21.

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A new Antigravity session Harnu launches receives Harnu's environment doc, the same text a Claude session gets, as one system message injected by the bridge's reply to its first `SessionStart` hook. The session's hover no longer says "no environment doc". Nothing is written to disk.

**Architecture:**

- The launch passes `instructions` to the adapter when the client's manifest says `instructionInjection: 'append'`.
- The adapter keeps that text in memory, per row, until the row's first `SessionStart`.
- The bridge gains one provider-neutral hook, `HookSource.replyTo`, for an event that is not a gate but whose reply carries data. Antigravity's reply to `SessionStart` is `{"injectSteps":[{"systemMessage":{"systemMessage":<doc>}}]}`, the shape pin `session-start-inject-steps` recorded in E0.
- The hook script gives `SessionStart` its own timeout. It also checks that the reply came from Harnu (the nonce proof) and has that shape, because the reply becomes a system message.

**Tech Stack:** TypeScript (Electron main), bash, vitest.

**Spec:** `docs/plans/2026-12-12-T545-E-antigravity-adapter.md` §E8, capability table row "Environment doc", behaviour pins `session-start-inject-steps`, `session-start-on-first-prompt` and `no-session-start-on-resume`. Also `src/main/harnu-features.ts` (`harnuPreamble`) and ADR-0028.

## Decisions recorded for this unit

Asked on 2026-12-21. The answer is the operator's.

| #    | Question                                                                          | Answer                                                                                                                                                                                                                                                                                                                                         |
| ---- | --------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| E8-1 | How does the doc reach the session: the bridge's reply, or a file the hook reads? | **The bridge replies at `SessionStart`.** The launch passes `instructions` (the same text Claude gets) when the manifest says `append`. The adapter keeps it per row, in memory only. The bridge's `SessionStart` reply carries it as one `systemMessage`. The script's timeout is raised for `SessionStart` only. Nothing is written to disk. |

**For the operator's review: one addition to E8-1.** The answer kept `SessionStart` on the script's observe branch, which prints the reply as it is. This plan also puts `SessionStart` through the same nonce proof as a gate, and checks the reply's shape. The reason: that reply becomes a system message, and without the proof a process that took Harnu's port after Harnu quit could write one. For the other observation events, which Harnu always answers with `{}`, the script now prints `{}` itself and ignores the reply. Both are in Task 3. If you would rather keep E8-1 exactly as answered, drop Task 3's proof and keep only its timeout.

## Amendment, 2026-12-22: Antigravity gets a short document of its own

The live check of 2026-12-22 (`docs/studies/T545-E8-antigravity-env-doc-live.md`, on branch `feat/T545-E-antigravity-live-check`) showed that `agy` 1.6.2 keeps only the first 48,692 characters (48,926 bytes) of the 152,346-character doc, and the model never sees the end. Much of that text also describes Harnu verbs, commands and missions an Antigravity session does not have.

The operator decided: "yes, write the short document".

This replaces the "same text Claude gets" part of E8-1, and the first item under "Not in E8". The delivery is unchanged: one system message at the first `SessionStart`, held in memory, with the keyed proof. Where this plan says `instructions` is the text Claude gets, or `n` equals `harnuPreamble().length`, read "Antigravity's own text" instead.

- The text is `docs/harnu-features-antigravity.md`, inlined into the build with `?raw`.
- An adapter may bring its own text (`AgentAdapter.environmentDoc`). `harnuPreamble(clientDoc)` applies the setting and the project-memory language line to it as to the default. No other client brings one.
- The whole message is at most 16,000 bytes (`tests/antigravity-environment-doc.test.ts`).
- Each statement must be true for an Antigravity session: it has no Harnu verbs, so the text names none.

## Global Constraints

- Branch `feat/T545-E8-antigravity-environment-doc`, cut from `origin/integration/T545-track-d` (after E6 if E6 merged first; it can also run beside E6), PR base `integration/T545-track-d`. Rebase, never merge. Never merge the PR.
- The doc is never written to disk, never put in argv, never put in `ProcessSpec.env`, and never logged. The logs give its length only.
- With "Harnu features in new sessions" off, `harnuPreamble()` is `''`, no `instructions` are passed, and `SessionStart` is answered `{}`.
- With Harnu's hook group not `installed`, the manifest says `instructionInjection: 'none'`, so nothing is stored and the hover says "no environment doc".
- A resume gets no doc: `agy` fires no `SessionStart` on resume (pin `no-session-start-on-resume`), so nothing is stored for a resume.
- No provider literal outside `src/main/providers/` (`tests/agent-adapter-seam.test.ts`).
- English only. `CHANGELOG.md`, `docs/user/sessions.md`, and `docs/harnu-features.md` with a marker bump, all in this PR.

## Review Focus

1. **A session launched and left at its prompt for hours.** The doc stays in memory until the first prompt, or until the row is released. At most 32 rows hold one; the oldest is dropped (logged as `[antigravity] environment doc dropped for <row>: 32 waiting`). That session then starts without the doc, and its hover says so (Task 2).
2. **A doc of about 150 KB, which is today's size.** Bash must check the reply's shape fast (under 1 s), and the reply must fit in the group's 15 s timeout (Task 3).
3. **A `SessionStart` with no `harnuRow`** (an `agy` Harnu did not start, or a workspace `.agents/hooks.json` copy, P-9). It gets `{}` and consumes nothing (Task 2).
4. **Two `SessionStart` bodies for one row** (the duplicate-fire case from E0). The first takes the doc and the second gets `{}` (Task 2).
5. **The operator turns the environment-doc toggle off between launch and first prompt.** The text was captured at launch and is delivered as captured; the next launch takes the toggle into account. This is the same as Claude, whose argv is fixed at launch (Task 2, named in the user docs).

---

### Task 1: The launch passes `instructions` to an adapter that injects them

**Files:**

- Modify: `src/main/agent-launch.ts`:
  - `AgentLaunchOptions` gains `instructions?: string`, documented as "Harnu's environment doc for a new session. Forwarded only when the client's manifest says `instructionInjection: 'append'`."
  - `AgentLaunchDeps` gains `injectsInstructions?: (provider: ProviderId) => boolean`, whose default deps read `clientInfos().find(c => c.provider === provider)?.manifest?.instructionInjection === 'append'`.
  - In `resolveAgentLaunch`, the `req` gets `instructions: opts.instructions` only when `opts.instructions` is non-empty, `deps.injectsInstructions?.(opts.provider)` is true, and the call is not a resume.
- Modify: `src/main/pty.ts` (the agent branch, around `resolveAgentLaunch({`, line 2164). Add `...(harnuPreambleProvider() ? { instructions: harnuPreambleProvider() } : {})`. Call `harnuPreambleProvider()` once into a local.
- Modify: `src/main/providers/antigravity/launch-args.ts`. Remove the `instructions` refusal ("Antigravity CLI sessions cannot take Harnu instructions yet"). The argv never carries them.
- Test: `tests/agent-launch.test.ts` (extend; it already fakes the deps), `tests/antigravity-launch-args.test.ts`.

**Interfaces:**

- Produces: `AgentLaunchOptions.instructions?: string`, `AgentLaunchDeps.injectsInstructions?: (provider) => boolean`.

- [ ] **Step 1: Write the failing tests.**
  - `agent-launch`, with a fake adapter that records its `LaunchRequest`:
    - `injectsInstructions: () => true` and `instructions: 'DOC'` → `req.instructions === 'DOC'`.
    - `injectsInstructions: () => false` → `req.instructions` is undefined.
    - `resumeNativeId` set → undefined.
    - `instructions: ''` → undefined.
  - `launch-args`: `antigravityLaunchArgs({kind:'new'}, {…, instructions: 'DOC'})` does not throw, and no argument contains `DOC`.
- [ ] **Step 2: Run** `npx vitest run tests/agent-launch.test.ts tests/antigravity-launch-args.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** as described under Files.
- [ ] **Step 4: Run** the same command, plus `tests/copilot-launch-args.test.ts`. Expected: PASS. Copilot's manifest says `none`, so it never receives `instructions`.
- [ ] **Step 5: Commit** `feat(T545 E8): launches pass Harnu's environment doc to clients that inject it`.

### Task 2: The adapter holds the doc and the bridge replies with it

**Files:**

- Modify: `src/main/hook-source.ts`. `HookSource` gains `replyTo?(n: NormalizedHook): string | null`, documented as "The reply to a hook that is not a gate, when it carries data (T545 E8). Null: answer `{}`."
- Modify: `src/main/hook-bridge.ts`:
  - The `hooks` parameter type of `handleAgentHook` and `routeAgentHook` widens to include `replyTo` as optional.
  - In `handleAgentHook`, just before `if (!normalized.gate || !opts.askOperator) return respond(200, '{}')`, add: `if (!normalized.gate) { const reply = hooks.replyTo?.(normalized) ?? null; if (reply) return respond(200, reply) }`.
  - `agentHooksFor` returns `Pick<HookSource, 'normalizeHook' | 'serializeDecision' | 'replyTo'>`.
- Modify: `src/main/providers/antigravity/hook-events.ts`. Add `export function antigravityInjectReply(doc: string): string`, which returns `JSON.stringify({ injectSteps: [{ systemMessage: { systemMessage: doc } }] })`.
- Modify: `src/main/providers/antigravity/adapter.ts`:
  - `ANTIGRAVITY_MANIFEST_DEFAULTS.instructionInjection` becomes `'append'`. Delete the comment "SessionStart injectSteps (E8)".
  - `manifest()`'s not-installed override adds `instructionInjection: 'none'`. If E6 has landed, add it to `overrides()` instead.
  - `const docs = new Map<string, string>()`, with `ANTIGRAVITY_DOCS_CAP = 32`.
  - In `launch()`, after `spec()` succeeds: when `req.instructions` is set and `groupState === 'installed'`, `docs.set(req.harnuSessionId, req.instructions)`. Over the cap, delete the oldest key (Map insertion order) and log `` `[antigravity] environment doc dropped for ${row}: ${ANTIGRAVITY_DOCS_CAP} waiting` ``. `resume()` stores nothing.
  - Add `replyTo(n)`: when `n.event === 'SessionStart'` and `n.harnuSessionId` is a key of `docs`, take the doc, delete the key, log `` `[antigravity] environment doc sent to ${row} (${doc.length} chars)` ``, and return `antigravityInjectReply(doc)`. Otherwise return null.
  - `release(ref)` deletes `docs` entry `ref.harnuSessionId` too, beside its `rows.delete`.
- Test: `tests/antigravity-adapter.test.ts`, `tests/antigravity-hook-events.test.ts`, `tests/hook-bridge-provider-route.test.ts`, `tests/session-limits.test.ts` (E6 creates it; create it here if E6 has not landed).

- [ ] **Step 1: Write the failing tests.**
  - `hook-events`: `JSON.parse(antigravityInjectReply('a "q" \\ b\nc'))` deep-equals `{injectSteps:[{systemMessage:{systemMessage:'a "q" \\ b\nc'}}]}`. Pin `antigravityInjectReply('X')` with an inline snapshot: `{"injectSteps":[{"systemMessage":{"systemMessage":"X"}}]}`.
  - `adapter`, group installed, fake ctx:
    - `launch({harnuSessionId:'r1', cwd:'/w', instructions:'DOC'})`, then `replyTo({event:'SessionStart', harnuSessionId:'r1', sessionId:U, body:{}})` returns the inject reply for `DOC`. A second call returns null.
    - `replyTo` for `PreInvocation` returns null.
    - `replyTo` with no `harnuSessionId` returns null.
    - `resume(...)` with instructions stores nothing.
    - With the group `disabled`: `manifest().instructionInjection === 'none'`, and a launch with instructions stores nothing.
    - 33 launches with instructions: the first row's `replyTo` returns null; the 33rd returns the doc.
    - `release({ harnuSessionId: 'r1' })` before the first prompt drops it.
    - The log lines contain the length and never the doc text (use a marker string).
  - `hook-bridge-provider-route`, fake provider:
    - `replyTo` returns `'{"injectSteps":[]}'` for a non-gate event. The POST answers that body and `askOperator` is never called.
    - `replyTo` returns null: the answer is `{}`.
    - No `replyTo` (Claude- or Copilot-shaped): the answer is `{}`.
  - `session-limits`: gates built from the Antigravity defaults with the group installed (`instructionInjection: 'append'`) do not list `sessionLimits.noEnvironmentDoc`. With `'none'` they do.
- [ ] **Step 2: Run** `npx vitest run tests/antigravity-adapter.test.ts tests/antigravity-hook-events.test.ts tests/hook-bridge-provider-route.test.ts tests/session-limits.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** as described under Files.
- [ ] **Step 4: Run** the same command, plus `tests/capability-gates*.test.ts tests/agent-adapter-seam.test.ts tests/scheduler-client.test.ts`. Expected: PASS. Automations still refuse Antigravity with `HEADLESS_NOT_SUPPORTED`, which is checked before the system-prompt rule.
- [ ] **Step 5: Commit** `feat(T545 E8): an Antigravity session gets Harnu's environment doc with its first prompt`.

### Task 3: The hook script delivers `SessionStart`'s reply only from Harnu

**Files:**

- Modify: `src/main/providers/antigravity/hook-script.ts`:
  - Add `export const HOOK_SESSION_START_MAX_TIME_S = 5`.
  - `SessionStart` gets its own `case` line before the observed events: `SessionStart) gate=0; proven=1; max=${HOOK_SESSION_START_MAX_TIME_S} ;;`. Every other line sets `proven=0`, except the gate line, which sets `proven=1`.
  - The observe branch (`if [ "$gate" = 0 ] && [ "$proven" = 0 ]`) still posts the body, but prints `{}` whatever the reply, and `{}` on failure too.
  - The proven branch is the current gate branch (nonce, proof header, trimming), with a shape check that depends on the event:
    - For a gate, the existing allow-list, plus `{"decision":"force_ask"}` if E6 has landed.
    - For `SessionStart`: `{}`, or a body that starts `{"injectSteps":[{"systemMessage":{"systemMessage":"` and ends `"}}]}`. Its middle is checked like the deny's reason: once `\\` and `\"` are removed, no `"` may be left.
  - `fail()` prints the deny for a gate and `{}` for everything else.
  - `HOOK_GROUP_TIMEOUT_S` stays 15.
- Test: `tests/antigravity-hook-script.test.ts` (it runs the real script with `bash` against a local server).

- [ ] **Step 1: Write the failing tests.**
  - The server answers a `SessionStart` with the inject reply for a 160 000-character doc made of `a "b" \ c` repeated, with the right proof header. The script prints exactly that reply, exits 0, and takes under 2 s in all.
  - The same reply without the proof header → `{}`.
  - A reply `{"injectSteps":[{"systemMessage":{"systemMessage":"x"}},{"userMessage":"y"}]}` (a second step) → `{}`.
  - A reply with an unescaped quote in the message → `{}`.
  - A server that hangs → `{}` in under 6 s.
  - A `PreInvocation` whose server answers `{"injectSteps":[…]}` → `{}` (observation events print `{}` whatever the reply). The request was still made (the server saw it).
  - Gate behaviour is unchanged: the existing E4 cases stay green.
- [ ] **Step 2: Run** `npx vitest run tests/antigravity-hook-script.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** as described under Files. The adapter rewrites `harnu-hook.sh` at every start (`writeAntigravityHookScript`), so installed machines pick up the new script at the next boot.
- [ ] **Step 4: Run** the same command. Expected: PASS.
- [ ] **Step 5: Commit** `feat(T545 E8): the Antigravity hook passes the environment doc on only when Harnu sent it`.

### Task 4: Live check (operator's yes required), docs, local CI, PR

**The live run needs the operator's explicit yes for that run (D-10).** It uses their signed-in `agy` and touches `~/.gemini`. It can run in the same sitting as E6's Task 7.

- [ ] Write `docs/dev/live-check-T545-E8-antigravity.md`. Follow `docs/dev/live-check-T545-E4-antigravity.md`: the same "What it writes, and how it is undone" table, the same "Processes" table, and the same steps 0 (baseline and byte copies), 2 (isolated Harnu on CDP `9333`, `HARNU_EXPERIMENTAL_CLIENTS=antigravity`) and 9 (stop by recorded PIDs, restore by sha256, remove the run's conversations by id). In the isolated `userData`, turn "Harnu features in new sessions" on. The checks:
  1. Launch a new session in `$S/ws-doc` with no prompt. In Harnu's log, `environment doc sent` does not appear yet.
  2. Send the prompt `Without using any tool, quote the first sentence of the section titled "You are running inside Harnu" in your instructions.` The answer quotes `This session runs inside **Harnu**` (or the same words without the bold). The log shows `environment doc sent to <row> (<n> chars)`, with `n` equal to `harnuPreamble().length`.
  3. Hover the row: no "no environment doc".
  4. Resume that conversation from Harnu and ask again. No new `environment doc sent` line. Whether the model still knows the text from the stored conversation is recorded, not asserted.
  5. Turn the toggle off, launch again, and ask the same question. The log shows nothing sent, and the answer does not quote it.
  - Results go to `docs/studies/T545-E8-antigravity-env-doc-live.md`.
- [ ] Commit `docs(T545 E8): live-check runbook for the environment doc`. Ask the operator for the yes, naming the files the run touches and how they are restored. With the yes, run it and commit the study.
- [ ] `CHANGELOG.md`, `### Added`: "Antigravity CLI sessions Harnu starts (experimental) now receive Harnu's environment doc with their first prompt, like Claude Code sessions. A resumed Antigravity session does not receive it again."
- [ ] `docs/user/sessions.md`, the Antigravity paragraph. The doc arrives with the first prompt, not at launch. A resume does not get it again. It needs Harnu's hook group in place (Settings → Clients). The toggle is read at launch. Remove "Harnu's environment doc" from the list of what Antigravity lacks, wherever that list names it.
- [ ] `docs/harnu-features.md`. Next to "A Copilot session gets no environment doc", add: "An Antigravity session Harnu starts gets this doc as a system message with its first prompt (not on a resume), and no `mcp__harnu__*` verbs." Bump the marker (next number after the base's, today's date). The harnu-awareness skill rated this agent-facing: it is what an Antigravity session can know about itself, and what an orchestrating session can expect of one it starts.
- [ ] Run the `local-ci` skill against `origin/integration/T545-track-d`. Fix every red gate. Rebase if behind.
- [ ] Push. `gh pr create --base integration/T545-track-d --title "T545 E8: Antigravity sessions get Harnu's environment doc"`. The body names E8-1 and the addition above it, and the live-check result (or "waiting for the operator's yes"). Do not merge.

## Not in E8 (named)

- A doc written for Antigravity rather than Claude. E8-1 sends the same text; tailoring it is a separate change to `harnu-features.ts`.
- Delivering the doc on resume: `agy` fires no `SessionStart` there. `PreInvocation` could carry steps, but its output is parsed strictly, and the operator did not ask for it.
- Automations on Antigravity: still `HEADLESS_NOT_SUPPORTED`.
