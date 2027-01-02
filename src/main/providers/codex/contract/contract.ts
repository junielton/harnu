/**
 * Codex CLI's contract (T545 F4, ADR-0028 §8 and §9, spec §5.11): the version it was tested against
 * and the **declared usage**, the part of Codex's surface Harnu depends on.
 *
 * Three readers, as for Antigravity (`../../antigravity/contract/contract.ts`):
 *  - the probe (`../probe.ts`) turns a capability off when the installed CLI no longer lists a flag
 *    or command that capability `gates` on;
 *  - `tests/codex-contract.test.ts` checks, on every PR, that the declared usage is in the snapshot
 *    (`surface.json`) and that the snapshot is what the committed 0.180.0 fixtures
 *    (`tests/fixtures/codex/0.180.0/`) parse to;
 *  - the drift watcher (`scripts/provider-drift/codex-drift.ts`, run daily by
 *    `.github/workflows/provider-drift.yml`) diffs the latest release against the snapshot.
 *
 * Besides its help pages, Codex ships the JSON Schema of its app-server protocol, so the methods
 * Harnu calls, answers and listens for are declared here too.
 *
 * Pure data: no Node or Electron import, so the drift script loads it as is.
 */
import type { DeclaredCommand, DeclaredFlag, DeclaredHookEvent } from '../../contract/surface-core'

/** A manifest capability a declared item gates. The probe switches it off when the item is gone. */
export type CodexGate =
  'resume' | 'fork' | 'answersApprovals' | 'headless' | 'launch.effort' | 'launch.postures'

/** The version `surface.json` and the fixtures were captured from. */
export const CODEX_TESTED_VERSION = '0.180.0'

/**
 * The versions the contract was verified against. A newer release is "outside the tested range"
 * until a maintainer reads its drift report and raises `max`; past a minor version only after the
 * pins below are re-checked with the F1 harness.
 */
export const CODEX_TESTED_RANGE = { min: '0.180.0', max: '0.180.0' } as const

/** The subcommands whose own help is part of the snapshot (the top level is always read). */
export const CODEX_SURFACE_SUBCOMMANDS = ['app-server', 'exec', 'resume'] as const

const SERVER = 'providers/codex/server-spec.ts'
const RPC = 'providers/codex/rpc-client.ts, from the adapter'

const headless = (flag: string, what: string): DeclaredFlag<CodexGate> => ({
  flag,
  usedBy: `providers/codex/headless-args.ts (T545 F9): ${what}`,
  gates: ['headless']
})

export const CODEX_DECLARED_FLAGS: readonly DeclaredFlag<CodexGate>[] = [
  // Harnu's settings go in the thread's parameters, never as `-c` on a command line.
  {
    flag: '--remote',
    usedBy: `${SERVER}: the TUI attaches to Harnu's server`,
    gates: ['resume', 'fork']
  },
  { flag: '--listen', usedBy: `${SERVER}: \`app-server --listen unix://…\`` },
  { flag: '--version', usedBy: 'providers/codex/probe.ts (version probe)' },
  {
    flag: '--no-alt-screen',
    usedBy:
      'providers/codex/launch-catalog.ts (T545 F8): left out of a launch when it is not listed'
  },
  headless('--json', 'one event per line'),
  headless('--ephemeral', 'the run leaves no session behind'),
  headless('--sandbox', 'read-only'),
  headless('--ignore-rules', 'an `allow` rule would run outside the sandbox'),
  headless('--approvals-reviewer', 'no automatic reviewer approves in the operator’s place'),
  headless('--skip-git-repo-check', 'a folder without git'),
  headless('--model', 'the model'),
  headless('--effort', 'the effort')
]

export const CODEX_DECLARED_COMMANDS: readonly DeclaredCommand<CodexGate>[] = [
  { command: 'app-server', usedBy: `${SERVER}: the server Harnu starts` },
  {
    command: 'resume',
    usedBy: `${SERVER}: the TUI opens a new or an old session`,
    gates: ['resume', 'fork']
  },
  {
    command: 'exec',
    usedBy: 'providers/codex/headless-args.ts (T545 F9): a headless run',
    gates: ['headless']
  },
  {
    command: 'app-server generate-json-schema',
    usedBy: 'scripts/provider-drift/codex-drift.ts: the protocol surface'
  }
]

/** Observation only: the help lists no hooks, so the surface's `hookEvents` is null. */
export const CODEX_DECLARED_HOOK_EVENTS: readonly DeclaredHookEvent<CodexGate>[] = [
  { event: 'PreToolUse', usedBy: 'the tool-call guard (T545 F6)' }
]

export interface DeclaredMethod {
  method: string
  /** Where Harnu uses it, for the person reading a drift issue. */
  usedBy: string
  gates?: CodexGate[]
}

const f5 = (what: string): string => `${RPC} (T545 F5): ${what}`

export const CODEX_DECLARED_CLIENT_REQUESTS: readonly DeclaredMethod[] = [
  { method: 'initialize', usedBy: f5('the handshake') },
  {
    method: 'config/read',
    usedBy: `${f5('the operator’s own instructions, which Harnu’s follow, and the folders they trust')}; and the Config tab (T545 F8)`
  },
  { method: 'thread/start', usedBy: f5('a new session, whose requests go to the operator') },
  {
    method: 'thread/name/set',
    usedBy: f5('a Harnu-started thread is resumable in the TUI only once it has a name')
  },
  { method: 'thread/resume', usedBy: f5('resume'), gates: ['resume'] },
  { method: 'thread/fork', usedBy: f5('a copy of a session'), gates: ['fork'] },
  { method: 'thread/delete', usedBy: f5('the copy a refused fork leaves') },
  { method: 'thread/read', usedBy: f5('one thread') },
  { method: 'thread/list', usedBy: f5('the session listing') },
  {
    method: 'thread/loaded/list',
    usedBy: f5('what the terminal opened while the connection was down')
  },
  { method: 'thread/unsubscribe', usedBy: f5('letting a thread go') },
  {
    method: 'thread/turns/list',
    usedBy: `${f5('the last turn, and when it began, after a lost connection and before a thread is opened again')}; T545 F10: whether a message arrived`
  },
  { method: 'turn/start', usedBy: `${RPC} (T545 F10): a message into a session` },
  { method: 'turn/interrupt', usedBy: f5('stopping a turn') },
  {
    method: 'hooks/list',
    usedBy: `${RPC} (T545 F6): whether the operator trusts the guard’s hook, for one thread`
  }
]

/** Not in the stable schema, so no drift check sees them go: a pin of their own says what to run. */
export const CODEX_DECLARED_EXPERIMENTAL_REQUESTS: readonly DeclaredMethod[] = [
  {
    method: 'thread/settings/update',
    usedBy:
      'src/main/providers/codex/thread-settings.ts: a conversation of /new, /clear or /resume, which goes on without it (T545 stp-10); and has Codex save what a new thread may do before its first turn, and gives a thread its sandbox back: without it a new thread opens again read-only, and one that would have full access is not opened (T545 F8)'
  }
]

const approvals = (method: string): DeclaredMethod => ({
  method,
  usedBy: f5('an approval row'),
  gates: ['answersApprovals']
})

export const CODEX_DECLARED_SERVER_REQUESTS: readonly DeclaredMethod[] = [
  approvals('item/commandExecution/requestApproval'),
  approvals('item/fileChange/requestApproval'),
  approvals('item/permissions/requestApproval')
]

export const CODEX_DECLARED_NOTIFICATIONS: readonly DeclaredMethod[] = [
  { method: 'thread/started', usedBy: f5('a thread appears') },
  { method: 'thread/status/changed', usedBy: f5('session state') },
  { method: 'thread/archived', usedBy: f5('the terminal took its `/fork` back') },
  { method: 'thread/name/updated', usedBy: f5('the row name') },
  { method: 'turn/started', usedBy: f5('session state') },
  { method: 'turn/completed', usedBy: f5('session state') },
  { method: 'item/started', usedBy: f5('activity') },
  { method: 'item/completed', usedBy: f5('activity') },
  { method: 'item/fileChange/patchUpdated', usedBy: f5('the changes an approval row shows') },
  { method: 'thread/goal/cleared', usedBy: f5('the terminal opened another thread') },
  { method: 'thread/goal/updated', usedBy: f5('the terminal opened another thread') },
  { method: 'thread/tokenUsage/updated', usedBy: f5('usage') },
  {
    method: 'serverRequest/resolved',
    usedBy: f5('an approval settled in the client'),
    gates: ['answersApprovals']
  },
  { method: 'hook/started', usedBy: f5('hook activity') },
  { method: 'hook/completed', usedBy: f5('hook activity') },
  { method: 'error', usedBy: f5('a failed turn') },
  {
    method: 'item/autoApprovalReview/completed',
    usedBy:
      'src/main/providers/codex/auto-mode.ts (T545 stp-11): the model could not answer, so the operator does'
  }
]

export interface BehaviourPin {
  id: string
  claim: string
  evidence: string
  recheck: string
}

const STUDY =
  'docs/studies/T545-F1-codex-app-server-spike.md (T545-F1, on 0.174.0), again in ' +
  'docs/studies/T545-F5-codex-0.180-recheck.md (T545-F5, on 0.180.0)'
const RECHECKED = 'docs/studies/T545-F5-codex-0.180-recheck.md (T545-F5, on 0.180.0)'
const GUARDED = 'docs/studies/T545-F6-codex-guard.md (T545-F6, on 0.180.0)'
const MESSAGES = 'evals/t545-codex/messages.mjs (T545-F10, on 0.180.0)'
const RECHECK = 'Run evals/t545-codex/run.sh against the new version.'
const RECHECK_MESSAGES =
  'Run evals/t545-codex/run.sh with SCENARIOS=messages.mjs against the new version.'
const RECHECK_R =
  'Run evals/t545-codex/run.sh with SCENARIOS=recheck.mjs, then adapter.mjs, against the new version.'

const RECHECK_N =
  'Run evals/t545-codex/run.sh with SCENARIOS=trust-new.mjs against the new version.'
const RECHECK_T = 'Run evals/t545-codex/run.sh with SCENARIOS=trust.mjs against the new version.'
const RECHECK_G = 'Run evals/t545-codex/run.sh with SCENARIOS=guard.mjs against the new version.'
const RECHECK_L = 'Run evals/t545-codex/run.sh with SCENARIOS=listing.mjs against the new version.'
const HEADLESS = 'evals/t545-codex/results/0.180.0/ (T545-F9, on 0.180.0): the headless run'
const SETTINGS = 'evals/t545-codex/results/0.180.0/2027-01-01-settings.json (T545-F8, on 0.180.0)'
const RECHECK_S = 'Run evals/t545-codex/run.sh with SCENARIOS=settings.mjs against the new version.'
const AUTO_MODE =
  'evals/t545-codex/results/0.180.0/2027-01-01-auto-mode.json (T545-stp-11, on 0.180.0)'
const READ_LIMIT =
  'evals/t545-codex/results/0.180.0/2027-01-01-read-limit.json (BUG-55, on 0.180.0)'
const RECHECK_RL =
  'Run evals/t545-codex/run.sh with SCENARIOS=read-limit.mjs and OUTSIDE_DIR against the new version.'
const RECHECK_A =
  'Run evals/t545-codex/run.sh with SCENARIOS=auto-mode.mjs against the new version.'
const RECHECK_H = 'Run evals/t545-codex/run.sh with SCENARIOS=headless.mjs against the new version.'

/** What Harnu relies on that neither the help nor the schema says. */
export const CODEX_BEHAVIOUR_PINS: readonly BehaviourPin[] = [
  {
    id: 'experimental-adds-only',
    claim:
      'With `experimentalApi: true` a command’s request also has the `additionalPermissions` it asks for, a few more notifications come, and nothing else Harnu reads changes.',
    evidence: 'docs/studies/T545-BUG37-codex-experimental-mode.md (BUG-37, on 0.180.0)',
    recheck:
      'Run evals/t545-codex/run.sh with SCENARIOS=modes.mjs, then approvals.mjs, against the new version.'
  },
  {
    id: 'left-out-access-shows',
    claim:
      'A command with a proposed rule and no `acceptWithExecpolicyAmendment` among its decisions asks for more access, whether or not the request says which.',
    evidence: 'docs/studies/T545-BUG37-codex-experimental-mode.md (BUG-37, on 0.180.0)',
    recheck: 'Run evals/t545-codex/run.sh with SCENARIOS=modes.mjs against the new version.'
  },
  {
    id: 'more-access-keeps-sandbox',
    claim:
      'An allowed command runs without the sandbox when it asked to, or after a second question once the sandbox stopped it. The request does not say which. One with `additionalPermissions` stays in it.',
    evidence: 'docs/studies/T545-BUG37-codex-experimental-mode.md (BUG-37, on 0.180.0)',
    recheck:
      'Run evals/t545-codex/run.sh with SCENARIOS=approvals.mjs ONLY=sandbox against the new version.'
  },
  {
    id: 'workspace-folder-in-every-root',
    claim:
      'A `project_roots` entry reaches the request as the model wrote it, `subpath` included. The answer to a request for more permissions names what it gives: that folder under every workspace root of the turn, an absolute `subpath` as that folder itself, `..` by the text, links not followed. The answer to `thread/resume` during the turn names its roots (`runtimeWorkspaceRoots`).',
    evidence: 'docs/studies/T545-BUG37-codex-experimental-mode.md (BUG-37, on 0.180.0)',
    recheck:
      'Run evals/t545-codex/run.sh with SCENARIOS=approvals.mjs ONLY=access against the new version.'
  },
  {
    id: 'thread-name-resume',
    claim:
      'A thread started over the app-server opens in `codex --remote … resume <id>` only after `thread/name/set`.',
    evidence: `${STUDY}, S1`,
    recheck: RECHECK
  },
  {
    id: 'first-answer-wins',
    claim: 'When two clients can answer a server request, the first answer settles it.',
    evidence: `${STUDY}, S3`,
    recheck: RECHECK
  },
  {
    id: 'late-answer-silent',
    claim:
      'A late answer gets no error frame; only `serverRequest/resolved` says the request was settled.',
    evidence: `${STUDY}, S3`,
    recheck: RECHECK
  },
  {
    id: 'ws-over-unix',
    claim: 'The app-server speaks WebSocket over its Unix socket.',
    evidence: `${STUDY}, the transport`,
    recheck: RECHECK
  },
  {
    id: 'effort-in-config',
    claim:
      '`config: { model_reasoning_effort }` on `thread/start` and `thread/resume` sets the effort.',
    evidence: `${RECHECKED}, R2`,
    recheck: RECHECK_R
  },
  {
    id: 'prompt-after-dashes',
    claim: '`codex --remote … resume <id> -- <prompt>` runs the prompt once, on that thread.',
    evidence: `${RECHECKED}, R3`,
    recheck: RECHECK_R
  },
  {
    id: 'posture-survives-attach',
    claim: 'The `approvalPolicy` and `sandbox` Harnu sets hold after the terminal attaches.',
    evidence: `${RECHECKED}, R4`,
    recheck: RECHECK_R
  },
  {
    id: 'operator-is-asked',
    claim:
      '`approvalsReviewer: "user"` on `thread/start`, `thread/resume` and `thread/fork` sends the thread’s requests to the clients, whatever `approvals_reviewer` the operator’s or a trusted project’s config has, and the answer says who reviews. Left out, Codex may have a model answer them, by its own default too.',
    evidence: `${RECHECKED}, R10`,
    recheck: 'Run evals/t545-codex/run.sh with SCENARIOS=reviewer.mjs against the new version.'
  },
  {
    id: 'reviewer-set-later',
    claim:
      '`thread/settings/update` (experimental) with `approvalsReviewer: "user"`, from a second connection, holds for the next turns of an open thread, `/new`, `/clear` and one that `thread/read` cannot describe included, and is saved with the conversation. The answer to a later `thread/resume` says who reviews then.',
    evidence: `${RECHECKED}, R10`,
    recheck:
      'Run evals/t545-codex/run.sh with SCENARIOS=reviewer.mjs, then moves.mjs, against the new version.'
  },
  {
    id: 'turn-keeps-reviewer',
    claim:
      'A turn keeps the reviewer it began with: an update during it counts from the next one, while the answer to `thread/resume` names the new one at once.',
    evidence: `${RECHECKED}, R10`,
    recheck: 'Run evals/t545-codex/run.sh with SCENARIOS=moves.mjs against the new version.'
  },
  {
    id: 'open-threads-listed',
    claim:
      '`thread/loaded/list` names every thread the server has open, those of `/new`, `/clear` and `/resume` included, also to a connection that heard of none. `thread/read` tells the operator’s from a subagent’s (`parentThreadId`) and from Codex’s own (`ephemeral`), and says from which one a copy was made (`forkedFromId`). Nothing says which one the terminal shows.',
    evidence: `${RECHECKED}, R10`,
    recheck: 'Run evals/t545-codex/run.sh with SCENARIOS=moves.mjs against the new version.'
  },
  {
    id: 'status-told-to-all',
    claim:
      '`thread/status/changed` reaches a connection that has not joined the thread, so a conversation it missed shows itself when it starts to work.',
    evidence: `${RECHECKED}, R10`,
    recheck: 'Run evals/t545-codex/run.sh with SCENARIOS=moves.mjs against the new version.'
  },
  {
    id: 'id-tells-when',
    claim:
      'A thread id is a UUIDv7: it begins with the moment the thread was made, in ms. A copy gets an id of its own.',
    evidence: `${RECHECKED}, R10`,
    recheck: 'Run evals/t545-codex/run.sh with SCENARIOS=moves.mjs against the new version.'
  },
  {
    id: 'read-only-set-later',
    claim:
      'The same update with `approvalPolicy: "on-request"` and `sandboxPolicy: { type: "readOnly" }` makes an open thread read-only for its next turns, and saves no folder as trusted when it names none. The answer to a later `thread/resume` has the sandbox of the moment in `sandbox.type`.',
    evidence: `${RECHECKED}, R10`,
    recheck: 'Run evals/t545-codex/run.sh with SCENARIOS=moves.mjs against the new version.'
  },
  {
    id: 'delete-one-thread',
    claim:
      '`thread/delete` of a fork removes that conversation and leaves its source and every other one.',
    evidence: `${RECHECKED}, R10`,
    recheck: 'Run evals/t545-codex/run.sh with SCENARIOS=moves.mjs against the new version.'
  },
  {
    id: 'quiet-until-resumed',
    claim:
      'A new connection hears of a thread, a pending request included, only after `thread/resume`; its status alone is told to all (`status-told-to-all`).',
    evidence: `${RECHECKED}, R6`,
    recheck: RECHECK_R
  },
  {
    id: 'total-after-resume',
    claim:
      'After `thread/resume` Codex sends `thread/tokenUsage/updated` with the count so far, before any turn.',
    evidence: `${RECHECKED}, S8`,
    recheck: RECHECK_R
  },
  {
    id: 'running-turn-listed',
    claim: '`thread/turns/list` with `limit: 1` returns the last turn, also while it runs.',
    evidence: `${RECHECKED}, adapter.mjs`,
    recheck: RECHECK_R
  },
  {
    id: 'subagent-thread-id',
    claim: 'What a subagent does is told under its own thread id, never the parent’s.',
    evidence: `${RECHECKED}, R8`,
    recheck: RECHECK_R
  },
  {
    id: 'new-thread-source',
    claim:
      '`/new`, `/clear` and `/fork` send `thread/started` with `threadSource: "user"`; the threads Codex starts for itself are ephemeral, and a subagent gets no `thread/started`.',
    evidence: `${RECHECKED}, R9`,
    recheck: RECHECK_R
  },
  {
    id: 'opened-thread-snapshot',
    claim:
      'A client that opens a thread, Harnu included, causes one `thread/goal/cleared`, or a `thread/goal/updated` with no turn. With the goals feature off nothing is sent.',
    evidence: `${RECHECKED}, R9`,
    recheck: RECHECK_R
  },
  {
    id: 'empty-thread-needs-name',
    claim:
      'A thread with neither a turn nor a name cannot be resumed; after `thread/name/set` it can.',
    evidence: `${RECHECKED}, R9`,
    recheck: RECHECK_R
  },
  {
    id: 'pending-request-sent-again',
    claim:
      '`thread/resume` sends a pending request again with its item, also to a client that was still subscribed.',
    evidence: `${RECHECKED}, R6 and R9`,
    recheck: RECHECK_R
  },
  {
    id: 'list-needs-a-turn',
    claim:
      'Any server of the same `CODEX_HOME` lists every thread that has a turn, and none without one.',
    evidence: `${RECHECKED}, L1`,
    recheck: RECHECK_L
  },
  {
    id: 'fork-leaves-source',
    claim:
      '`thread/fork` from another server copies the turns and the name to a new id, and leaves the source as it was, also while a terminal has it open.',
    evidence: `${RECHECKED}, L3`,
    recheck: RECHECK_L
  },
  {
    id: 'instructions-beside-codex',
    claim:
      '`developerInstructions` reaches a new thread beside Codex’s base instructions. A thread that already has turns takes it only after its next compaction, and a thread opened with `/new` never does.',
    evidence: `${RECHECKED}, L2`,
    recheck: RECHECK_L
  },
  {
    id: 'own-instructions-replaced',
    claim:
      '`developerInstructions` takes the place of `developer_instructions` of the config. `config/read` with the session’s `cwd` returns the text that counts there, a trusted project’s own before the home config’s, and with `includeLayers` the projects it left out.',
    evidence: `${RECHECKED}, L6`,
    recheck: RECHECK_L
  },
  {
    id: 'start-trusts-the-folder',
    claim:
      'A `thread/start` that may write in a folder Codex does not know marks the folder as trusted in `config.toml`, without a question, and uses the config of that project from then on. A read-only one does not.',
    evidence: `${RECHECKED}, L6`,
    recheck: RECHECK_L
  },
  {
    id: 'new-in-the-terminal-saves-no-trust',
    claim:
      'A `thread/start` that names no `cwd` saves no trust, also when it may write. `/new` in the terminal sends `cwd: null`, so a conversation the operator opens there never marks the folder as trusted.',
    evidence: `${RECHECKED}, T1`,
    recheck: RECHECK_N
  },
  {
    id: 'trust-shows-in-a-start',
    claim:
      'A `thread/start` with no sandbox of its own answers with `workspaceWrite` and `on-request` where the config trusts the project, `workspaceWrite` and `untrusted` where it marks it untrusted, and `readOnly` and `on-request` where it says neither. One with `ephemeral: true` that may write saves the same trust entry as any other, and none where there is nothing to trust.',
    evidence: `${RECHECKED}, T1`,
    recheck: RECHECK_T
  },
  {
    id: 'trust-shows-in-the-settings',
    claim:
      '`config/read` with `includeLayers` has a layer of type `project` for each `.codex` folder that counts for the `cwd`. Its `disabledReason` is null where the project is trusted, else a sentence with the folder to trust. Codex reads `config.toml` again for each request.',
    evidence: `${RECHECKED}, T1`,
    recheck: RECHECK_T
  },
  {
    id: 'one-writer',
    claim:
      '`thread/resume` of a thread that another server runs fails with "already has an active writer". The daemon of a plain `codex` keeps a thread for about a minute after its terminal quit.',
    evidence: `${RECHECKED}, L7`,
    recheck: RECHECK_L
  },
  {
    id: 'exec-event-stream',
    claim:
      '`codex exec --json` ends each turn with `turn.completed` and its usage, or with `turn.failed` and the reason. A run that was stopped has neither. An item of type `error` is a warning. The usage counts the whole thread.',
    evidence: `${HEADLESS}, H1 to H3`,
    recheck: RECHECK_H
  },
  {
    id: 'exec-rules-and-reviewer',
    claim:
      'In `codex exec --sandbox read-only` a command that an `allow` rule names runs outside the sandbox. With `--ignore-rules` and `--approvals-reviewer user` it does not, and a request to leave the sandbox fails.',
    evidence: `${HEADLESS}, H4`,
    recheck: RECHECK_H
  },
  {
    id: 'hook-trust-by-place-and-entry',
    claim:
      'A `hooks.PreToolUse` in the `config` of `thread/start`, `thread/resume` or `thread/fork` is a hook of source `sessionFlags`, trusted under its place in the list and a hash of the entry (matcher, command string, timeout), so across servers and restarts, and whatever the script it names has in it. `hooks/list` with a `threadId` gives its `trustStatus` and `enabled`. A thread of the terminal’s `/new` does not have it.',
    evidence: `${GUARDED}, "Trust"`,
    recheck: RECHECK_G
  },
  {
    id: 'hook-matcher-takes-patches',
    claim:
      'With the matcher `apply_patch`, a `PreToolUse` hook runs for the patch tool and for no shell command or MCP tool. A shell command that is a patch in a form Codex knows (`apply_patch` or `applypatch` with a here-document, also after `cd <folder> &&`) is an `apply_patch` call too, with that folder as its `cwd`. Another form runs as a shell command alone.',
    evidence: `${GUARDED}, "Each kind of call"`,
    recheck: RECHECK_G
  },
  {
    id: 'patch-headers',
    claim:
      'In a patch only a line feed ends a line. A header is `*** Add File: `, `*** Delete File: `, `*** Update File: ` or `*** Move to: ` with white space around the line trimmed, but only after it while a file is updated, where a line that starts with a space is context. The rest of the header is the path, a space before it included.',
    evidence: `${GUARDED}, "What a patch names"`,
    recheck: `${RECHECK_G} Read \`apply-patch/src/streaming_parser.rs\` of that version too.`
  },
  {
    id: 'hook-exit-2-denies',
    claim:
      'A trusted `PreToolUse` hook that exits 2 stops the call before it runs, with its stderr as the reason, whatever the shell printed before it, under `never` and `danger-full-access`, and beside a hook of the operator’s that allows. A subagent’s call comes with the parent’s `session_id` and an `agent_id`, written before `tool_input`; another call has no `agent_id`.',
    evidence: `${GUARDED}, "Each kind of call"`,
    recheck: RECHECK_G
  },
  {
    id: 'hook-failure-blocks',
    claim:
      'With `onFailure: "block"`, a hook that exits with another code, is killed, is missing or passes its `timeout` stops the call. One that exits 0 and prints nothing lets it through.',
    evidence: `${GUARDED}, "When the hook fails"`,
    recheck: RECHECK_G
  },
  {
    id: 'no-hook-for-typed-input',
    claim:
      '`write_stdin`, which types into a command that still runs, runs no `PreToolUse` hook, and neither does a command the operator runs with `!`.',
    evidence: `${GUARDED}, "What Codex does not ask about"`,
    recheck: RECHECK_G
  },
  {
    id: 'message-beside-draft',
    claim:
      'The terminal shows a turn another client started with `turn/start` as a user turn, and leaves the text in its composer as it is.',
    evidence: MESSAGES,
    recheck: RECHECK_MESSAGES
  },
  {
    id: 'client-id-listed',
    claim:
      'The `clientUserMessageId` of `turn/start` is the `clientId` of that user message in `thread/turns/list` with `itemsView: "full"`.',
    evidence: MESSAGES,
    recheck: RECHECK_MESSAGES
  },
  {
    id: 'marker-loads',
    claim:
      'In a user turn, also one another client starts, `$name` and `[$name](path)` add that skill to the conversation and `[@name](plugin://…)` that plugin’s text; `@name`, `/name` and a marker in a tool’s output add nothing.',
    evidence: 'evals/t545-codex/titles.mjs (T545-F10, on 0.180.0)',
    recheck: 'Run evals/t545-codex/run.sh with SCENARIOS=titles.mjs against the new version.'
  },
  {
    id: 'remote-terminal-options',
    claim:
      'In `codex --remote … resume <id>`, `--no-alt-screen` keeps the terminal on its normal screen. `--search`, `--profile`, `--model`, `--enable`, `--strict-config`, `--dangerously-bypass-hook-trust` and `-c` of a setting other than the permissions change nothing. `--add-dir`, `--sandbox`, `--ask-for-approval`, `--approve-for-me`, `--dangerously-bypass-approvals-and-sandbox`, `-c` of a permission, `--no-daemon`, `--worktree` and an option Codex does not know end it.',
    evidence: `${SETTINGS}, checks O`,
    recheck: RECHECK_S
  },
  {
    id: 'thread-keeps-its-choices',
    claim:
      'A `thread/resume` with no posture and no effort keeps those of the thread’s last turn, and a `thread/fork` keeps the posture but not the effort, except for `workspace-write` (`workspace-write-forgotten`). A posture that is sent replaces a read-only one.',
    evidence: `${SETTINGS}, checks K`,
    recheck: RECHECK_S
  },
  {
    id: 'blank-thread-forgets',
    claim:
      'Codex saves what `thread/start` was given only from the first turn on. Before it, a `thread/resume` or a `thread/fork` has what `config.toml` says now. `thread/settings/update` (experimental) with the approval policy the thread has already saves all of it: sandbox, approval policy, model and effort. So does a `/permissions` in the terminal, a `thread/resume` and a `thread/fork` that name a posture.',
    evidence: `${SETTINGS}, checks N`,
    recheck: RECHECK_S
  },
  {
    id: 'workspace-write-forgotten',
    claim:
      'A saved `workspace-write` is never used again: a `thread/resume` or a `thread/fork` has the sandbox of `config.toml` with the saved approval policy, also after a turn. `thread/settings/update` with the `sandboxPolicy` it had gives it back.',
    evidence: `${SETTINGS}, checks N`,
    recheck: RECHECK_S
  },
  {
    id: 'profile-wins-over-sandbox',
    claim:
      '`default_permissions` wins over `sandbox_mode` and `sandbox_workspace_write`; `approval_policy` counts beside it. A posture that is sent wins over all of them.',
    evidence: `${SETTINGS}, checks P`,
    recheck: RECHECK_S
  },
  {
    id: 'turns-of-a-closed-thread',
    claim:
      '`thread/turns/list` answers for a thread no server has open, with no turn before the first.',
    evidence: `${SETTINGS}, checks N`,
    recheck: RECHECK_S
  },
  {
    id: 'config-write-is-not-exact',
    claim:
      '`config/value/write` turns CRLF line endings into LF in the whole file, drops a byte order mark, drops the comments above a removed key and rewrites an inline table. So Harnu writes nothing (D-8). With an `expectedVersion` that is no longer on disk it refuses the edit.',
    evidence: `${SETTINGS}, checks W`,
    recheck: `${RECHECK_S} If an edit then changes the edited key alone, D-8 lets Harnu use it.`
  },
  {
    id: 'config-read-user-layer',
    claim:
      '`config/read` with `includeLayers` has one layer of type `user` with no `profile`: `config.toml` as it is on disk now, secrets included. A file Codex cannot parse is an error, which can quote a line of it.',
    evidence: `${SETTINGS}, checks C`,
    recheck: RECHECK_S
  },
  {
    id: 'auto-wins',
    claim:
      '`approvalPolicy: "on-request"`, `sandbox: "workspace-write"` and `approvalsReviewer: "auto_review"` on `thread/start` win over the config’s own, also over `default_permissions` and a trusted project’s config. `writable_roots` and `network_access` of the config count beside them, until the thread’s `config` names `sandbox_workspace_write`.',
    evidence: AUTO_MODE,
    recheck: RECHECK_A
  },
  {
    id: 'sandbox-table-forgets',
    claim:
      'A `sandbox_workspace_write` in the `config` of `thread/resume` or `thread/fork`, whole or one key of it, makes Codex forget the read-only the thread was saved with: the config’s sandbox counts. None of the other keys Harnu names does that.',
    evidence: AUTO_MODE,
    recheck: RECHECK_A
  },
  {
    id: 'folders-stay-with-a-thread',
    claim:
      'The `writable_roots` of the config a thread was started under stay its `runtimeWorkspaceRoots`, and Codex adds them to any `workspace-write`. `thread/settings/update` cannot change them.',
    evidence: AUTO_MODE,
    recheck: RECHECK_A
  },
  {
    id: 'reviewer-reads-a-project',
    claim:
      'A trusted project’s `auto_review.policy` reaches the reviewing model in place of the operator’s; `auto_review.policy` in the thread’s `config` replaces both. `config/read` lists its layers with the highest first, each with its `name.type`.',
    evidence: AUTO_MODE,
    recheck: RECHECK_A
  },
  {
    id: 'review-says-it-failed',
    claim:
      '`item/autoApprovalReview/completed` has `status: "timedOut"`, or `"denied"` with `riskLevel: null`, when the model gave no answer; a refusal of its own names a risk. Codex refuses the command in both, asks no client and goes on.',
    evidence: AUTO_MODE,
    recheck: RECHECK_A
  },
  {
    id: 'profile-narrowed-per-thread',
    claim:
      'A `permissions.<name>` table in the `config` of `thread/start`, `thread/resume` or `thread/fork`, with no `sandbox`, is laid over the operator’s profile of that name for this thread and its subagents, key by key. `permissions: "<name>"` on a resume puts a thread in it that had a sandbox.',
    evidence: `${READ_LIMIT}, checks A and B`,
    recheck: RECHECK_RL
  },
  {
    id: 'sandbox-drops-a-read-list',
    claim:
      'A `sandboxPolicy` on `thread/settings/update` keeps what a profile denies and drops a list of what may be read. With `environments: []` the thread runs no command and reads no file, until it is opened again.',
    evidence: `${READ_LIMIT}, checks D`,
    recheck: RECHECK_RL
  },
  {
    id: 'deny-holds-outside-the-sandbox',
    claim:
      'A command allowed to run outside the sandbox still cannot read a file the profile denies. It can read one that a list leaves out.',
    evidence: `${READ_LIMIT}, checks C`,
    recheck: RECHECK_RL
  },
  {
    id: 'fork-taken-back',
    claim:
      'Where the copy of a typed `/fork` may do something else than its source, the terminal archives it and stays: `thread/started`, then `thread/archived`, and nothing of the source.',
    evidence: `${READ_LIMIT}, checks D`,
    recheck: RECHECK_RL
  }
]
