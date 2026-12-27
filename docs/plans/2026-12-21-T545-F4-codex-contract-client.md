# T545 F4: Codex contract, probe and protocol client — Implementation Plan

**Builder: Sonnet.** This unit adds a provider directory, a new dependency and a drift job, all behind the
experimental flag. It changes no seam, holds no credential and answers no tool call. Every choice is made below;
where a step meets something this plan did not foresee, stop and report it, never decide it.

**Status:** approved by the operator, 2026-12-21.

> **For agentic workers:** REQUIRED SUB-SKILL: use superpowers:executing-plans to implement this plan task by
> task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Harnu knows Codex CLI as a hidden experimental client: it can find the binary, read its version without
touching the operator's `~/.codex`, say whether that version is inside the tested range, hold the vendor's own
protocol schema as its surface snapshot, watch the latest release for drift every day, and talk JSON-RPC over
WebSocket on a Unix socket to a Codex app-server. It launches nothing (F5 does).

**Architecture:** `src/main/providers/codex/` follows the Antigravity layout (E2): `provider-id.ts`, `version.ts`,
`paths.ts`, `cli.ts`, `probe.ts`, `contract/`, `adapter.ts`, plus the one new piece, `rpc-client.ts`. The surface
snapshot is the vendor's JSON Schema (`codex app-server generate-json-schema`) reduced to its three method lists,
plus the CLI's help pages. The registry lists Codex as `experimental`, `listedWhenOff: false`.

**Tech stack:** TypeScript (Electron main), the `ws` package (new), vitest, GitHub Actions.

**Sources:** main plan [`2026-12-12-T545-F-codex-adapter.md`](2026-12-12-T545-F-codex-adapter.md) §1.1 (P2, P5–P9),
§3, §4, §6.1, §7 F4; F1 study [`T545-F1-codex-app-server-spike.md`](../studies/T545-F1-codex-app-server-spike.md)
("What the protocol is, as observed"; the `~/.codex` incident); the F1 harness `evals/t545-codex/` (`rpc.mjs`,
`ws-unix.mjs`) and its transcripts `evals/t545-codex/results/transcripts/*.jsonl`; the Antigravity E2 files
`src/main/providers/antigravity/{provider-id,version,cli,probe}.ts` and `contract/`; `src/main/providers/contract/
surface-core.ts`; `src/main/adapter-registry.ts`; `.github/workflows/provider-drift.yml`.

**Base:** `integration/T545-track-f`. **Depends on:** F1 (done). **Parallel with:** F2, F3 (shared file:
`CHANGELOG.md` only).

## The operator's answers that shape this unit (2026-12-21)

- **WebSocket (F4 planning, question 3): add the `ws` package.** Pure JavaScript, connected over the Unix socket through `createConnection` (not `ws+unix:`, see the Socket
  connection row; changed in the PR #649 review), pinned to
  an exact version, main process only, with a test that the renderer and preload never import it. F1 showed the
  app-server speaks **WebSocket over the Unix socket**, not newline-delimited JSON; the spike's hand-rolled
  `ws-unix.mjs` stays a spike.

## Global constraints

- **Never touch the operator's `~/.codex`.** Every process this unit runs (the probe, the drift script, the help
  capture) runs with `CODEX_HOME` and `HOME` set to a folder Harnu or the job owns. Evidence: during F2–F4
  planning a bare `codex --version` created `~/.codex/tmp/arg0/codex-arg0…` on this machine (Codex writes its
  `arg0` helper links under its home even for `--version`).
- **Nothing spawns while the flag is off.** The registry builds no Codex adapter, the probe never runs, and the
  drift script runs only in CI.
- **Pure where the other providers are pure:** `provider-id.ts`, `version.ts`, `paths.ts`, `contract/contract.ts`,
  `contract/surface.ts` import no Node or Electron module except `node:path`'s `posix`/`win32` in `paths.ts`.
- **No `child_process` import** under `src/main/providers/` (`tests/spawn-runner-no-direct-spawn.test.ts`): every
  process goes through `runFile`.
- **`ws` lives in the main process only.** No import from `src/renderer/` or `src/preload/`.
- Async I/O only on the main thread. English only. No real client identifiers (fixtures carry `$SPIKE_DIR`
  placeholders, as F1 committed them).

## Exact values this unit fixes

The operator moved the tested version from 0.174.0 to 0.180.0 before the capture. The recorded F1 transcripts were
made on 0.174.0 and are unchanged.

| Item                                | Value                                                                                                                                                                                                                                                                                                                                                |
| ----------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Provider id                         | `'codex'` (`CODEX_PROVIDER_ID`)                                                                                                                                                                                                                                                                                                                      |
| Display name                        | `Codex CLI`                                                                                                                                                                                                                                                                                                                                          |
| Install command                     | `npm install -g @openai/codex`                                                                                                                                                                                                                                                                                                                       |
| Resume command                      | `codex resume {id}`                                                                                                                                                                                                                                                                                                                                  |
| Tested version and range            | `0.180.0`; `{ min: '0.180.0', max: '0.180.0' }`                                                                                                                                                                                                                                                                                                      |
| Version output                      | `codex --version` prints `codex-cli 0.180.0` (captured; F1 P1 saw the same shape on 0.174.0); parse the first `x.y.z[-pre]`                                                                                                                                                                                                                          |
| Binary lookup (POSIX)               | `which codex` with the login shell's PATH, then `/opt/homebrew/bin/codex`, `/usr/local/bin/codex`, `/usr/bin/codex`; Windows: the first `.exe` `where.exe codex` names                                                                                                                                                                               |
| Probe home                          | `<userData>/codex/probe-home` as `CODEX_HOME`, `<userData>/codex/probe-home/home` as `HOME`, both created (`mkdir -p`) before each probe run                                                                                                                                                                                                         |
| Probe commands                      | `codex --version`, `codex --help`, `codex app-server --help`, `codex resume --help`                                                                                                                                                                                                                                                                  |
| Probe cache                         | the binary's stamp (path, size, mtime) in memory and in `provider-manifests.json` under key `codex`: same stamp, no process                                                                                                                                                                                                                          |
| Socket connection                   | `new WebSocket('ws://localhost/', { createConnection: () => net.connect(socketPath) })`. Not `ws+unix:${socketPath}:/`: `ws` parses that with `new URL()`, which turns a space into `%20` (`connect ENOENT …/sp%20ace/s.sock`, checked 2026-12-21), and macOS `userData` sits under `Application Support`. Any path, `:` and spaces included, works. |
| JSON-RPC ids                        | integers from 1, per client                                                                                                                                                                                                                                                                                                                          |
| Request timeout                     | 30 000 ms default, per call override                                                                                                                                                                                                                                                                                                                 |
| Reconnect                           | after an unexpected close: 100, 200, 400, 800, 1600 ms, then give up                                                                                                                                                                                                                                                                                 |
| Delta methods dropped at the socket | `item/agentMessage/delta`, `item/plan/delta`, `item/reasoning/summaryTextDelta`, `item/reasoning/summaryPartAdded`, `item/reasoning/textDelta`, `item/commandExecution/outputDelta`, `item/fileChange/outputDelta`, `command/exec/outputDelta`, `process/outputDelta` (the F1 harness list, `evals/t545-codex/rpc.mjs`)                              |

## Manifest defaults (static, §6.1 with every gated capability off)

The D1 rule: the manifest claims nothing that is not wired. F5 turns on what it wires.

```ts
export const CODEX_MANIFEST_DEFAULTS: ManifestDefaults = {
  provider: CODEX_PROVIDER_ID,
  testedRange: { ...CODEX_TESTED_RANGE },
  withinTestedRange: true,
  mintsSessionId: false, // no id on thread/start's request; Harnu binds from its answer (F3, F5)
  resume: false, // F5
  fork: false, // F5 tests it
  transcriptTruth: false,
  usage: 'none', // 'live' after F5
  toolRestriction: 'none', // 'sandbox' after F5
  toolRestrictionExact: false,
  toolCallGate: 'none', // 'per-call' after F6
  instructionInjection: 'none', // 'append' after F5
  mcpRegistration: 'none', // 'launch' after F5
  headless: false, // F9
  answersApprovals: false, // F5, through F2's event rows
  externalSessions: 'none', // 'all' after F5 (D-7)
  receivesMessages: false, // F10
  subagents: 'none',
  liveness: { firstEventMs: 10_000, countsFrom: 'launch' }, // provisional; measured in F5
  launch: { models: 'free-text', effort: false, postures: [] }, // effort and postures after F5
  extensions: []
}
```

If `ManifestDefaults` has a field this block does not name, set it to the value `ANTIGRAVITY_MANIFEST_DEFAULTS`
gives it **only** if that value means "off" or "none"; otherwise stop and report.

## Errors and copy

No new UI copy: Codex is hidden while its flag is off, and the flag is not offered in Settings until F7. So
`en.json` and `pt-BR.json` and `design.md` do not change. Errors (logs and, later, F5's launch error):

| Where                                       | Code / class                                                | Message                                                       |
| ------------------------------------------- | ----------------------------------------------------------- | ------------------------------------------------------------- |
| `adapter.launch`                            | `Error`                                                     | `Codex CLI sessions are not available yet.`                   |
| `rpc-client` request timeout                | `CodexRpcError` code `TIMEOUT`                              | `Codex did not answer <method> within <n> ms.`                |
| `rpc-client` closed with requests in flight | `CodexRpcError` code `DISCONNECTED`                         | `The connection to Codex closed before it answered <method>.` |
| `rpc-client` a JSON-RPC error answer        | `CodexRpcError` code `RPC_ERROR`, with `rpcCode` and `data` | the server's `error.message`                                  |
| `rpc-client` after `close()` or giving up   | `CodexRpcError` code `CLOSED`                               | `The connection to Codex is closed.`                          |

## Interfaces this unit produces

`src/main/providers/codex/rpc-client.ts`:

```ts
export type CodexRpcErrorCode = 'TIMEOUT' | 'DISCONNECTED' | 'RPC_ERROR' | 'CLOSED'
export class CodexRpcError extends Error {
  constructor(readonly code: CodexRpcErrorCode, message: string, readonly rpcCode?: number, readonly data?: unknown)
}

export interface CodexNotification { method: string; params: unknown }
export interface CodexServerRequest { id: number | string; token: number; method: string; params: unknown }
export type CodexRequestRef = Pick<CodexServerRequest, 'id' | 'token'>

/** The socket the client talks over. The real one wraps `ws`; tests pass a fake. */
export interface CodexSocket {
  send(text: string): void
  close(): void
  on(event: 'open', cb: () => void): void
  on(event: 'message', cb: (text: string) => void): void
  on(event: 'close', cb: () => void): void
  on(event: 'error', cb: (err: Error) => void): void
}

export interface CodexRpcClientOptions {
  socketPath: string
  /** Default: a `ws` WebSocket to `ws://localhost/` whose connection is `net.connect(socketPath)`. */
  openSocket?: (socketPath: string) => CodexSocket
  /** Runs after every (re)connect, before requests queued meanwhile go out. Usually `initialize` + `initialized`. */
  handshake: (client: CodexRpcClient) => Promise<void>
  onNotification: (n: CodexNotification) => void
  onServerRequest: (r: CodexServerRequest) => void
  /** `reconnected` after a successful reconnect; `gave-up` after the last attempt failed; `closed` after close(). */
  onState?: (s: 'reconnected' | 'gave-up' | 'closed') => void
  log: AdapterLogger
  /** Defaults from the table above. */
  requestTimeoutMs?: number
  reconnectDelaysMs?: readonly number[]
}

export interface CodexRpcClient {
  /** Opens the socket and runs the handshake. Rejects with the socket's error or the handshake's. */
  connect(): Promise<void>
  request<T = unknown>(method: string, params?: unknown, opts?: { timeoutMs?: number }): Promise<T>
  notify(method: string, params?: unknown): void
  /** Answer a server request (an approval, later), once and on the connection that asked. */
  respond(request: CodexRequestRef, result: unknown): void
  respondError(request: CodexRequestRef, code: number, message: string): void
  close(): void
  stats(): { sent: number; received: number; droppedDeltas: number; badFrames: number }
}

export const CODEX_DELTA_METHODS: ReadonlySet<string>
export function createCodexRpcClient(opts: CodexRpcClientOptions): CodexRpcClient
```

Classification of an incoming frame (Codex omits `"jsonrpc"` on what it sends, F1 transcripts):

1. Not valid JSON, or not an object: `badFrames += 1`, one `log.warn('[codex-rpc] dropped a frame that is not JSON-RPC')` (never the frame's text), drop.
2. Has `id` and (`result` or `error`): an answer. Unknown id: `badFrames += 1`, drop.
3. Has `id` and `method`: a server request → `onServerRequest`.
4. Has `method` and no `id`: a notification. In `CODEX_DELTA_METHODS`: `droppedDeltas += 1`, drop. Else → `onNotification`.
5. Anything else: `badFrames += 1`, drop.

An answer names the request it answers by `id` and `token` (unique per asking, for the client's life). Ids belong to
one app-server process, so a new connection can reuse one: an answer to a request of a lost connection, or a second
answer to one request, is not sent. Discarding held requests on `reconnected` alone would not be enough, since a new
request can arrive before that event.

Outgoing frames always carry `"jsonrpc": "2.0"` (F1 sent it and Codex accepted it).

`src/main/providers/codex/contract/surface.ts` adds a protocol section beside the provider-neutral surface:

```ts
export interface CodexProtocolSurface {
  clientRequests: string[] // sorted method names from ClientRequest.json
  serverRequests: string[] // from ServerRequest.json
  notifications: string[] // from ServerNotification.json
}
export interface CodexSurface extends ProviderSurface {
  protocol: CodexProtocolSurface
}
/** Each file is `{ oneOf: [{ properties: { method: { enum: [name] } } }, …] }`; a branch with no such enum is an error naming its index. */
export function methodsFromSchema(schema: unknown, file: string): string[]
```

`src/main/providers/contract/surface-core.ts`: `MissingItem.kind` gains `'client-request' | 'server-request' |
'notification'`. Nothing else in the core changes; Codex's own `missingCodexDeclared` checks the protocol lists.

## Declared usage (`contract/contract.ts`)

`CodexGate = 'resume' | 'answersApprovals' | 'launch.effort' | 'launch.postures'`. Each entry's `usedBy` names the
unit that uses it.

- **Client requests:** `initialize` (F5), `thread/start` (F5), `thread/name/set` (F5: F1 S1's fix: a Harnu-started
  thread is resumable in the TUI only once it has a name), `thread/resume` (F5, gates `resume`), `thread/read` (F5),
  `thread/list` (F5), `thread/loaded/list` (F5), `thread/unsubscribe` (F5), `turn/start` (F10), `turn/interrupt` (F5).
- **Server requests:** `item/commandExecution/requestApproval`, `item/fileChange/requestApproval`,
  `item/permissions/requestApproval` (all F5, gate `answersApprovals`).
- **Notifications:** `thread/started`, `thread/status/changed`, `thread/name/updated`, `turn/started`,
  `turn/completed`, `item/started`, `item/completed`, `thread/tokenUsage/updated`, `serverRequest/resolved`
  (gates `answersApprovals`), `hook/started`, `hook/completed`, `error` (all F5).
- **Flags:** `--remote` (F5: the TUI attaches, gates `resume`), `--config` and `-c` (F5: Harnu's settings on its
  server), `--listen` on `app-server` (F5), `--version` (the probe; `listed: false` if the 0.180.0 help does not
  list it, which the capture in Task 3 decides by reading the file, not by judgement).
- **Commands:** `app-server` (F5), `resume` (F5, gates `resume`), `app-server generate-json-schema` (the drift
  script).
- **Hook events:** `PreToolUse` (F6), observation only: the help lists no hooks, so the surface's `hookEvents` is
  `null`, as Antigravity's is.
- **Behaviour pins** (`CODEX_BEHAVIOUR_PINS`, the Antigravity shape: `{ id, claim, evidence, recheck }`):
  `thread-name-resume` ("a thread started over the app-server opens in `codex --remote … resume <id>` only after
  `thread/name/set`", evidence F1 S1), `first-answer-wins` (F1 S3), `late-answer-silent` ("a late answer gets no
  error frame; only `serverRequest/resolved` says it was settled", F1 S3), `ws-over-unix` (F1, the transport).

## Files

| File                                                | Change                                                                                                                                                                           |
| --------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `package.json`, `package-lock.json`                 | `ws` (dependency) and `@types/ws` (devDependency), exact versions.                                                                                                               |
| `src/main/providers/codex/provider-id.ts`           | `CODEX_PROVIDER_ID`.                                                                                                                                                             |
| `src/main/providers/codex/version.ts`               | `parseCodexVersion`, `compareCodexVersions`, `withinCodexRange` (the Antigravity functions, renamed).                                                                            |
| `src/main/providers/codex/paths.ts`                 | `codexHome(env, home, platform)`: `env.CODEX_HOME` when set and non-empty, else `<home>/.codex` (path arithmetic only). `codexProbeHome(userData)`.                              |
| `src/main/providers/codex/cli.ts`                   | `findCodexPath`, `resolveCodexPath` (cached for the process), `codexBinaryStamp`, `runCodex(args, probeHome)`.                                                                   |
| `src/main/providers/codex/probe.ts`                 | The probe (Antigravity's shape, key `codex`, the probe-home env).                                                                                                                |
| `src/main/providers/codex/contract/contract.ts`     | Tested range, declared usage, pins.                                                                                                                                              |
| `src/main/providers/codex/contract/surface.ts`      | Help parser for clap output, `methodsFromSchema`, `buildCodexSurface`, `missingCodexDeclared`.                                                                                   |
| `src/main/providers/codex/contract/surface.json`    | The 0.180.0 snapshot.                                                                                                                                                            |
| `src/main/providers/codex/contract/drift-report.ts` | The Codex `DriftProvider` for `createDriftReporter`.                                                                                                                             |
| `src/main/providers/codex/contract/README.md`       | How the snapshot is made and when to raise `max`.                                                                                                                                |
| `src/main/providers/codex/rpc-client.ts`            | The client.                                                                                                                                                                      |
| `src/main/providers/codex/adapter.ts`               | `createCodexAdapter`, `CODEX_CLIENT_STATICS`, `CODEX_MANIFEST_DEFAULTS`.                                                                                                         |
| `src/main/providers/contract/surface-core.ts`       | The three new `MissingItem` kinds.                                                                                                                                               |
| `src/main/adapter-registry.ts`                      | The Codex factory.                                                                                                                                                               |
| `scripts/provider-drift/codex-drift.ts`             | The drift script.                                                                                                                                                                |
| `.github/workflows/provider-drift.yml`              | `probe-codex` job; `report.needs` gains it.                                                                                                                                      |
| `tests/fixtures/codex/0.180.0/`                     | `version.txt`, `help.txt`, `help-app-server.txt`, `help-resume.txt`, `schema/ClientRequest.json`, `schema/ServerRequest.json`, `schema/ServerNotification.json`, `deltas.jsonl`. |
| Tests                                               | Listed per task.                                                                                                                                                                 |
| `CHANGELOG.md`                                      | Task 9.                                                                                                                                                                          |

---

### Task 1: The `ws` dependency, main process only

- [ ] **Step 1: Write the failing test** `tests/ws-main-only.test.ts`:
      `it('no renderer or preload file imports ws')`: walk `src/renderer` and `src/preload` (`.ts`, `.vue`); no file
      matches `/from ['"]ws['"]|require\(['"]ws['"]\)/`. `it('ws is a pinned dependency')`: `package.json`'s
      `dependencies.ws` matches `/^\d+\.\d+\.\d+$/` and `devDependencies['@types/ws']` likewise.
- [ ] **Step 2: Run** `npx vitest run tests/ws-main-only.test.ts`. Expected: FAIL (no `ws`).
- [ ] **Step 3: Install.** `npm view ws version` and `npm view @types/ws version`, then
      `npm install --save-exact ws@<that> && npm install --save-exact --save-dev @types/ws@<that>`. Do not add
      `bufferutil` or `utf-8-validate`. Write both versions into the PR body.
- [ ] **Step 4: Run** the test and `npm run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit** `chore(T545 F4): add ws for the Codex app-server connection, main process only`.

### Task 2: Id, version and paths

**Files:** `provider-id.ts`, `version.ts`, `paths.ts`; test `tests/codex-version.test.ts` (new).

- [ ] **Step 1: Write the failing tests:** `parseCodexVersion('codex-cli 0.180.0\n') === '0.180.0'`;
      `parseCodexVersion('codex-cli 0.181.0-alpha.2') === '0.181.0-alpha.2'`; `parseCodexVersion('nothing') === null`;
      `withinCodexRange('0.180.0', CODEX_TESTED_RANGE) === true`; `'0.180.1'` and `'0.179.9'` → `false`;
      `'0.180.0-alpha.1'` → `false` (a prerelease sorts before its release); `codexHome({ CODEX_HOME: '/x' }, '/h',
'darwin') === '/x'`; `codexHome({ CODEX_HOME: '' }, '/h', 'darwin') === '/h/.codex'`; `codexHome({}, 'C:\\U',
'win32') === 'C:\\U\\.codex'`; `codexProbeHome('/ud')` → `{ codexHome: '/ud/codex/probe-home', home:
'/ud/codex/probe-home/home' }`.
- [ ] **Step 2: Run** `npx vitest run tests/codex-version.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(T545 F4): Codex CLI's provider id, version and home path`.

### Task 3: Capture the 0.180.0 fixtures (needs the operator's yes)

This step runs Codex. **Ask the operator first** (one line: "May I run your installed Codex 0.180.0 under a scratch
HOME and CODEX_HOME to capture its help pages and protocol schema? Nothing signs in and nothing touches
~/.codex."). Do nothing in this task until they say yes.

- [ ] **Step 1:** Make a scratch folder `S` outside the repo (the session scratchpad), then `touch $S/marker`.
      (A marker, not a `-mmin` window: a window slides between two runs, so a file could age out of it.)
- [ ] **Step 2:** Resolve the installed `codex` by absolute path (`C`) before `HOME` changes. With `HOME=$S/home
CODEX_HOME=$S/codex-home` (create both first) run, from `$S`, each of: `$C --version > version.txt`,
      `$C --help > help.txt`, `$C app-server --help > help-app-server.txt`, `$C resume --help > help-resume.txt`,
      `$C app-server generate-json-schema --out $S/schema`.
      Expected: `version.txt` is `codex-cli 0.180.0`, and `$S/schema` holds 39 entries including `ClientRequest.json`
      (about 234 KB), `ServerRequest.json` (about 51 KB) and `ServerNotification.json` (about 236 KB). If any of this
      differs, stop and report.
- [ ] **Step 3:** Run this, which skips the two files an operator's live Codex rewrites on its own:
      `find ~/.codex -newer $S/marker ! -name models_cache.json ! -name logs_2.sqlite-wal 2>/dev/null`.
      Expected: no output. If it prints anything, stop and tell the operator which files changed.
- [ ] **Step 4:** Copy the four text files and the three schema files into `tests/fixtures/codex/0.180.0/` (schema
      files under `schema/`). `grep -n "$HOME\|$USER" tests/fixtures/codex/0.180.0 -r` must print nothing; replace a
      hit with `$SPIKE_DIR` and note it in the PR.
- [ ] **Step 5:** Write `tests/fixtures/codex/0.180.0/deltas.jsonl` by hand, in the F1 transcript shape
      `{"t":…,"dir":"in","msg":{…}}`, one line per delta method in the table above, each with
      `params: { threadId: "01a26b6b-0000-7000-8000-000000000001", delta: "x" }`, then one `turn/completed` line
      copied from `evals/t545-codex/results/transcripts/s1-harnu.jsonl` line 21. (The F1 transcripts hold no delta:
      the spike's harness dropped them before it recorded.)
- [ ] **Step 6: Commit** `test(T545 F4): Codex CLI 0.180.0 help pages, protocol schema and a delta fixture`.

### Task 4: The surface and the contract

**Files:** `contract/contract.ts`, `contract/surface.ts`, `contract/surface.json`, `contract/README.md`,
`surface-core.ts`; test `tests/codex-contract.test.ts` (new).

**The help parser.** Codex's help is clap output: a `Commands:` block of `  name  description` lines and an
`Options:` block whose lines start with spaces then `-x, --long` or `--long`. Options: every `-x` and `--long`
token at the start of an `Options:` line, sorted, unique. Commands: every first word of a `Commands:` line, except
`help`. The top-level help gives `commands['']`; `help-app-server.txt` gives `commands['app-server']` and its
options are merged into `options`; `help-resume.txt` gives `resume`'s options, merged. `hookEvents: null`,
`hookEventsSource: null`, `configKeys: null`.

- [ ] **Step 1: Write the failing tests** (snapshot-free, explicit):
  - `surface.json is what the 0.180.0 fixtures build`: `buildCodexSurface(fixtures)` deep-equals the committed
    `surface.json`.
  - `the schema lists hold what F1 saw`: `clientRequests` has 111 entries, `serverRequests` 10, `notifications` 88
    (the counts read from the 0.180.0 schema); each list is sorted and unique.
  - `every declared item is in the snapshot`: `missingCodexDeclared(surface)` is `[]`.
  - `removing a declared method breaks the contract` (acceptance 1), three cases: drop `thread/start` from
    `clientRequests`, `item/commandExecution/requestApproval` from `serverRequests`, `serverRequest/resolved` from
    `notifications`; each time `missingCodexDeclared` returns exactly one item with the matching `kind`, the name,
    its `usedBy` and gates (`[]`, `['answersApprovals']`, `['answersApprovals']`).
  - `methodsFromSchema refuses a branch without a method enum`: `{ oneOf: [{ properties: {} }] }` throws
    `ClientRequest.json: oneOf[0] names no method`.
  - `the pins carry their evidence`: every `CODEX_BEHAVIOUR_PINS` entry has a non-empty `evidence` naming
    `T545-F1`.
- [ ] **Step 2: Run** `npx vitest run tests/codex-contract.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.** Generate `surface.json` once with a throwaway `vite-node` call of
      `buildCodexSurface` over the fixtures, written with two-space indentation and a trailing newline. `README.md`:
      how the snapshot is regenerated (Task 3's commands), that `max` is raised only after a maintainer reads that
      version's drift report, and past a minor version only after re-checking the pins with the F1 harness.
- [ ] **Step 4: Run** the test and `tests/copilot-contract.test.ts`, `tests/antigravity-contract.test.ts` (the core
      change must not move them). Expected: PASS.
- [ ] **Step 5: Commit** `feat(T545 F4): Codex CLI's contract, with its protocol schema as the surface`.

### Task 5: The CLI lookup and the probe

**Files:** `cli.ts`, `probe.ts`; tests `tests/codex-cli.test.ts`, `tests/codex-probe.test.ts` (new). Copy
`tests/antigravity-cli.test.ts` and `tests/antigravity-probe.test.ts` as the starting shape.

- [ ] **Step 1: Write the failing tests:**
  - `findCodexPath`: `which` hit first; no hit → `/opt/homebrew/bin/codex` when it exists; then `/usr/local/bin`,
    `/usr/bin`; nothing → `null`; win32 takes only an `.exe`.
  - `every probe process runs in the probe home` (the global constraint): the fake `runFile` records each call;
    every call's `env.CODEX_HOME === '/ud/codex/probe-home'` and `env.HOME === '/ud/codex/probe-home/home'`, and
    `mkdir` was called for both before the first process.
  - `the CLI runs once per installed version` (acceptance 2): two probes with the same stamp → the four probe
    commands ran once; a third with a new mtime → once more; a fresh probe object reading the store with the same
    stamp → zero processes.
  - `a version outside the range reads withinTestedRange: false` (acceptance 2): fake `--version` prints
    `codex-cli 0.181.0` → the manifest has `withinTestedRange: false` and `cliVersion: '0.181.0'`.
  - `a missing flag turns its gate off`: `help.txt` without `--remote` → `missing` names `--remote` and the
    manifest's `resume` is `false` (it already is; the test checks that the gate list is right:
    `offGates` contains `'resume'`).
  - `a failed probe falls back to the defaults, unchecked, and is not stored`.
- [ ] **Step 2: Run** both files. Expected: FAIL.
- [ ] **Step 3: Implement** as Antigravity's E2 `cli.ts` and `probe.ts`, with the probe home added to every
      `runFile` env (over `sanitizeSpawnEnv(...)`), `ProbeStore` key `codex`, and `runFile`'s timeout 10 000 ms per
      command.
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(T545 F4): find Codex CLI and probe it once per version, outside ~/.codex`.

### Task 6: The protocol client

**Files:** `rpc-client.ts`; test `tests/codex-rpc-client.test.ts` (new). Tests use a fake `CodexSocket` (an
`EventEmitter` with a `sent: string[]`), fake timers, and a transcript player that feeds every `"dir":"in"` line's
`msg` as a frame.

- [ ] **Step 1: Write the failing tests:**
  - `every committed F1 message parses` (acceptance 3, first half): for each of the seven
    `evals/t545-codex/results/transcripts/*.jsonl` files, a fresh client replays the file in order: an `out` line that is a request
    (it has `id` and `method`) is sent through `client.request(method, params)` (not awaited; a request whose
    answer never comes is left to the fake timers), so the client knows its id; an `in` line is fed as a frame.
    The player maps each transcript `out` id to the id the client gave it and rewrites the matching `in` answer's
    `id` before feeding it (the client numbers from 1 per client, as the spike did, so the map is usually the
    identity). The transcripts hold 45 answer frames in all (counted 2026-12-21): every one resolves its request.
    `stats().badFrames === 0`; every
    notification reached `onNotification` or was a delta; every frame with `id` and `method` reached
    `onServerRequest` (s3 has 3 `item/commandExecution/requestApproval` and 3 `item/fileChange/requestApproval`
    across the files: assert the total, 6).
  - `delta notifications never reach the callback` (acceptance 3): feed `deltas.jsonl`; `onNotification` got
    exactly one call (`turn/completed`); `stats().droppedDeltas === 9`.
  - `requests carry jsonrpc 2.0 and rising ids; answers resolve their request`: two requests in a row send
    `{"jsonrpc":"2.0","id":1,…}` and `id: 2`; an answer `{ id: 2, result: { ok: true } }` resolves the second only.
  - `a JSON-RPC error answer rejects with RPC_ERROR`: `{ id: 1, error: { code: -32600, message: 'bad' } }` →
    `CodexRpcError` `code: 'RPC_ERROR'`, `rpcCode: -32600`, `message: 'bad'`.
  - `a request times out`: no answer within 30 000 ms → `TIMEOUT` with the exact message; a late answer is then a
    `badFrame`, not a throw.
  - `respond and respondError send a server request's answer`: `respond(request, { decision: 'decline' })` sends
    `{"jsonrpc":"2.0","id":…,"result":{"decision":"decline"}}` with the request's id; a string id round-trips as a
    string.
  - `a request is answered once`, and `an old Allow never approves a new request that reuses its id`.
  - `a non-JSON frame is counted and never logged`: frame `"secret-token"` → `badFrames === 1`; no `log` call's
    text contains `secret-token`.
  - `a drop rejects in-flight requests, reconnects, runs the handshake again, and resumes`: close the socket with
    one request pending → it rejects `DISCONNECTED`; after 100 ms a new socket opens; `handshake` ran twice in all;
    `onState('reconnected')`; a request sent while disconnected goes out after the handshake.
  - `it gives up after the fifth failed attempt`: every reopen fails → after 100+200+400+800+1600 ms
    `onState('gave-up')`; later requests reject `CLOSED`.
  - `close() stops everything`: no reconnect after `close()`; `onState('closed')`; pending requests reject `CLOSED`.
  - `the default opener connects over the socket path`: with `openSocket` absent, a test that mocks the `ws`
    module records the URL `ws://localhost/` and a `createConnection` option; calling it opens
    `net.connect('/tmp/a b.sock')` (mock `net` too).
  - **One real-socket test** (`describe.skipIf(process.platform === 'win32')`): a `ws` `WebSocketServer` on a
    `net` server listening on a socket inside a `mkdtemp` folder **whose name has a space** (`.../codex rpc-XXXX/s.sock`) echoes `{ id, result: method }`; the real client connects,
    `request('ping')` resolves `'ping'`, `close()` closes it.
- [ ] **Step 2: Run** `npx vitest run tests/codex-rpc-client.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.** Queue requests made before the handshake finishes and send them after it, in order.
      The handshake itself uses `request` directly (it is the one caller allowed to send while the client is
      connecting).
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(T545 F4): a JSON-RPC client for the Codex app-server over a Unix-socket WebSocket`.

### Task 7: The adapter shell and the registry

**Files:** `adapter.ts`, `src/main/adapter-registry.ts`; test `tests/codex-registry.test.ts` (new).

`createCodexAdapter(deps?)` implements `AgentAdapter` with: `provider: CODEX_PROVIDER_ID`, `displayName`,
`probe()` (the Task 5 probe over `CODEX_MANIFEST_DEFAULTS`), `start(ctx)` (keeps `ctx`), `dispose()` (drops it),
`launch()` (rejects with the exact message in the table), `release()` (resolves, does nothing). No optional member.
`CODEX_CLIENT_STATICS = { displayName: 'Codex CLI', installCommand: 'npm install -g @openai/codex',
resumeCommand: 'codex resume {id}', settings: null }`.

Registry entry, after Antigravity's: `make: () => createCodexAdapter()`, `experimental: true`,
`listedWhenOff: false` with the comment `// Until F7 offers it in Settings → Clients: on only through the
environment or settings.json.`, `statics: CODEX_CLIENT_STATICS`, `defaults: CODEX_MANIFEST_DEFAULTS`. No
`onDisabled`, no `installedVersion`.

- [ ] **Step 1: Write the failing tests:**
  - `with the flag off, no Codex adapter is built and nothing spawns` (acceptance 4): spy `createCodexAdapter`
    (mock the module) and `runFile`; `knownProviders()` lacks `codex`; `clientInfos()` lacks it; starting the
    router builds no Codex adapter; `runFile` was never called with a `codex` path.
  - `with the flag on, it is listed, minted ids are off and launch refuses`: `isClientEnabled` mocked true;
    `knownProviders()` has `codex`; `mintsSessionIdFor('codex') === false`; `adapterFor('codex').launch(req)`
    rejects `Codex CLI sessions are not available yet.`
  - `the static defaults claim nothing F4 does not wire`: `CODEX_MANIFEST_DEFAULTS` deep-equals the block in this
    plan.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** it with `tests/adapter-registry*.test.ts`, `tests/agent-adapter-seam.test.ts` and
      `tests/clients-*.test.ts`. Expected: PASS, existing tests unedited.
- [ ] **Step 5: Commit** `feat(T545 F4): Codex CLI registered as a hidden experimental client`.

### Task 8: The drift watcher

**Files:** `scripts/provider-drift/codex-drift.ts`, `src/main/providers/codex/contract/drift-report.ts`,
`.github/workflows/provider-drift.yml`; test `tests/codex-drift.test.ts` (new). Copy `antigravity-drift.ts` and
its test as the shape.

`codex-drift.ts check --bin <path> --out-dir <dir> --run-url <url>`: makes `<out-dir>/home` and
`<out-dir>/codex-home`, runs the four help commands and `app-server generate-json-schema --out <out-dir>/schema`
with `HOME` and `CODEX_HOME` set to them, builds the surface, diffs it against `surface.json` with
`diffSurfaceAgainst` plus the protocol lists (added and removed methods per list, removed declared ones as
`removedDeclared`), and writes `summary.md` and the report files `createDriftReporter` writes for the others.

The job `probe-codex` (after `probe-antigravity`): checkout without credentials, Node from `.nvmrc`,
`npm ci --ignore-scripts`, then
`npm install --prefix "$RUNNER_TEMP/codex" --no-save @openai/codex@latest` and
`CODEX_BIN="$RUNNER_TEMP/codex/node_modules/.bin/codex"` (fail loudly with `::error::` when it is not executable),
then the compare step and an upload named `codex-drift`, as the Antigravity job does. `report.needs` gains
`probe-codex`. No secret, `permissions: contents: read`.

- [ ] **Step 1: Write the failing tests** (the script's pure part, against the fixtures):
      `the 0.180.0 fixtures show no drift`; `a schema without thread/start reports one provider-break naming it`;
      `a new notification is a provider-new-capability`; `every process the script runs has HOME and CODEX_HOME inside
the out-dir`; `the workflow has a probe-codex job, report needs it, and it has no secrets` (parse the YAML as the
      existing workflow test does: `grep -l provider-drift.yml tests/*.test.ts` names it).
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** it and the existing drift tests. Expected: PASS.
- [ ] **Step 5: Commit** `ci(T545 F4): watch the latest Codex CLI release for contract drift`.

### Task 9: Docs, local CI, PR

- [ ] `CHANGELOG.md`, under today's date → `### Added`: "Experimental: the first piece of Codex CLI support, off and
      hidden by default. Harnu can find Codex, read its version without touching your Codex settings, and check it
      against the version it was tested with. It does not start Codex sessions yet."
- [ ] `docs/harnu-features.md`: **no change** (harnu-awareness: no verb, ACK or offer; `create_session` with
      `provider: 'codex'` is refused `CLIENT_DISABLED` exactly as before, since the flag is not offered).
- [ ] `docs/user/`: **no change**: no new top-level component or main file (`src/main/providers/codex/` is nested),
      and nothing is visible.
- [ ] ADR-0028: no change (no seam type changes; `MissingItem.kind` is in the providers' contract core).
- [ ] Run the **local-ci** skill against `origin/integration/T545-track-f`, rebasing first if it moved (never merge
      it in). Fix every failure in one pass.
- [ ] Push and open the PR against `integration/T545-track-f`, titled
      `feat(T545 F4): Codex contract, probe and protocol client`, with the `ws` versions, Task 3's `~/.codex` before
      and after (empty diff), and "Builder: Sonnet" in the body. Never merge it.

**No live check in an isolated Harnu instance.** Nothing launches. Task 3 is the only step that runs Codex, under
a scratch home, with the operator's yes.

## Acceptance criteria

1. The contract test fails when a declared method, notification or server request is removed from the schema
   snapshot (Task 4).
2. The probe runs the CLI at most once per installed version, and a version outside the tested range reads
   `withinTestedRange: false` (Task 5).
3. The client parses every message of the committed F1 transcripts, and delta notifications never reach the event
   callback (Task 6).
4. With the flag off, the registry builds no Codex adapter and nothing is spawned (Task 7).
5. No process this unit runs uses the operator's `~/.codex` (Tasks 3, 5, 8).

## Not in F4 (named)

- Launch, `thread/start`, identity, state, approvals and listing: F5.
- The guard hook: F6. Settings → Clients and the picker: F7. Settings parity: F8. Headless: F9. Messages: F10.
- Windows transport: F11.
