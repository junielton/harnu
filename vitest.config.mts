import { defineConfig } from 'vitest/config'
import vue from '@vitejs/plugin-vue'
import path from 'node:path'

// Tests of the developer-only bake-off harness (`scripts/eval/bakeoff`). Minutes of subprocess
// work, so they are their own project: `npm run test:eval`, and `.github/workflows/eval.yml`.
// A new eval-bakeoff-* file is one of them; `corpus-v1` only reads committed files and stays in `unit`.
const EVAL_TESTS = ['tests/eval-bakeoff-!(corpus-v1).test.ts']

// What both projects share. No login shell, real home folder or git config in a test: see
// the setup file.
const shared = {
  environment: 'node',
  globals: false,
  setupFiles: ['tests/setup/isolate-machine.ts'],
  // Vitest 5 turned `clearMocks` on by default (a `vi.clearAllMocks()` before
  // every test). Keep the 2.x behavior the suite was written against.
  clearMocks: false
}

export default defineConfig({
  // Vue SFC compilation for component tests. Node-environment logic tests
  // never import `.vue`, so the plugin is inert for them; component tests opt
  // into jsdom via a `// @vitest-environment jsdom` docblock. This config is
  // `.mts` (ESM) because `@vitejs/plugin-vue` v6 is ESM-only.
  plugins: [vue()],
  test: {
    // One temp root per run, removed at the end: see the file.
    globalSetup: ['tests/setup/tmp-root.ts'],
    projects: [
      {
        extends: true,
        test: { ...shared, name: 'unit', include: ['tests/**/*.test.ts'], exclude: EVAL_TESTS }
      },
      { extends: true, test: { ...shared, name: 'eval', include: EVAL_TESTS } }
    ],
    reporters: ['default'],
    coverage: {
      provider: 'v8',
      reporter: ['text', 'html', 'json-summary'],
      reportsDirectory: 'coverage',
      // Pure-core / thin-shell convention (ADR-0001): only the testable logic
      // surface enters the metric. Env-bound Electron/IPC glue (lifecycle,
      // pty spawn, menus, watchers, updater, IPC registrars) is excluded with
      // justification: the logic lives in unit-tested pure cores (see the T05
      // table) + local smoke e2e; the `thresholds` below is the gate that trips
      // if coverage melts (lesson 004). Every exclusion carries its reason.
      include: ['src/main/**/*.ts', 'src/renderer/src/**/*.ts'],
      exclude: [
        '**/*.d.ts',
        'src/main/index.ts', // app/window lifecycle (e2e)
        'src/renderer/src/main.ts', // renderer bootstrap
        'src/renderer/src/i18n/**', // JSON + setup only
        // MCP control server — env-bound shells (HTTP transport / electron IPC /
        // execFile / userData fs). The ORDER of the security composition lives in
        // the pure cores (mcp/{permission-core,plan-tool-call,confirm-core,
        // agent-boot,…}, command-bridge, worktree-core — in coverage.include +
        // unit-tested); these shells only marshal the effect. Verified
        // by: unit-tested pure core + local smoke e2e (tests/e2e/*.spec.ts) +
        // headless e2e in CI where signature-free (server/prefs, T05 track 2).
        'src/main/browser/view-host.ts', // T564 U1: WebContentsView + webContents event glue (bounds, freeze, guest hardening, chords). Every decision — rounding, parking, overlay intersection, scheme/popup/permission/certificate policy, chord forwarding, navigation waiting, access — is pure in browser/{bounds,nav-policy,chord,nav-wait,access}.ts (tested); live-verified in a second isolated instance
        'src/main/browser/overlay-bridge.ts', // T573: ipcMain binding of the guest overlay channels and the composer's app channels, plus the crop capture (capturePage + fs); every decision — pick gate, submit gate, payload caps, crop geometry, pin store, the message, delivery and clipboard fallback — is pure in browser/comment-{plan,payload,pins,format,delivery}.ts (tested); live-verified in a second isolated instance
        'src/main/browser/browser-ipc.ts', // T564 U1: ipcMain binding of the browser pane channels; validates payloads and delegates to the view host and the pure access/registry cores (tested)
        'src/main/browser/browser-service.ts', // T564 U1: singletons + the real dependencies of the verb logic (Electron window, prefs, bridge); the verbs themselves are pure in browser/verbs-core.ts (tested over fakes)
        'src/main/keybindings.ts', // T1 P2: ipcMain + chokidar shell for keybindings.json; every fs/parse decision is pure in keybindings-file.ts + keybindings-core.ts (both tested)
        'src/main/mcp/server.ts', // MCP Streamable-HTTP loopback server + SDK transport
        'src/main/mcp/tool-handlers.ts', // T120: per-op handler shell (Electron/fs/bridge) — same reason as server.ts; the dispatch (`op` → handler) is pure in tool-catalog.ts (tested)
        'src/main/mcp/memory-store.ts', // .harnu/memory/ I/O + git-probe (T79; pure logic in memory-core, tested)
        'src/main/roadmap-watcher.ts', // board chokidar + fs (T80; parse/column pure in roadmap-core, tested)
        'src/main/roadmap-ipc.ts', // board ipcMain + fs + git-probe (T80; write/enum/boot-prompt pure in roadmap-core, tested)
        'src/main/mcp/confirm-resolver.ts', // confirm-core ↔ ipc (distinct mcp:confirm channels)
        'src/main/mcp/prefs.ts', // <userData>/mcp-prefs.json I/O
        'src/main/harnu-features.ts', // <userData>/harnu-features.json I/O + doc ?raw (pure logic in composeAppendSystemPrompt, tested)
        'src/main/bundled-skills.ts', // T217: resources/skills → <userData> staging + ~/.claude install + catalog ?raw (every decision is pure in bundled-skills-core, tested)
        'src/main/mcp/worktree-inherit-prefs.ts', // <userData>/worktree-inherit.json I/O (pure decision in worktree-core/policy-assemble, tested)
        'src/main/companion/staging.ts', // T389 P1W2: fs + Electron `app` glue for the immutable staging (every decision — allowlist, digest, stage key, GC, dev-mode lock — is pure in staging-core.ts, tested; the shell is also exercised against real temp dirs in staging-core.test.ts)
        'src/main/companion/spawn-inject.ts', // T389 P1W2: wires mode + version gate + staging + the host's token minting into the spawn path (the gate is pure in version-gate.ts, argv insertion in staging-core.ts, the retry decision in sideload-retry-core.ts, all tested)
        'src/main/command-bridge-ipc.ts', // CommandBridge ↔ webContents/ipcMain
        'src/main/terminal-ipc.ts', // T474 B2: ipcMain binding of terminal:status/close/xtermGone + the renderer:ready re-dispatch; every decision is pure in terminal-lifecycle.ts (tested)
        'src/main/manifest-drain-shell.ts', // T113: real drain deps (webContents + fs + git); the pure driver in manifest-drain.ts is tested
        'src/main/worktree-ipc.ts', // execFile git worktree add + adopt + IPC
        'src/main/pr-stack.ts', // T198: execFile gh/git + IPC shell (graph, roles, layout and zoom are pure in pr-stack-core, tested)
        'src/main/review-viewed-store.ts', // T243: `gh api graphql` mark/unmark/read + <userData>/review-viewed.json fs (every rule — precedence, blob-SHA invalidation, the pending-push plan, the GraphQL response shape — is pure in review-viewed.ts, tested)
        'src/main/review-ipc.ts', // T164 U2: execFile git/gh + <userData> blast-radius fs + IPC shell (every parse/flag/discrepancy decision is pure in review-core, tested)
        'src/main/worktree-md-ipc.ts', // git-probe + fs read/atomic-write of WORKTREE.md (T87; generator pure in worktree-md-generate, tested)
        'src/main/detect/screen-detect.ts', // ipcMain/chokidar/fs shell (cores: screen-detect-core, detect-orchestrate-core, shell-session-core, manifest-*)
        'src/main/extensions/extensions-loader.ts', // ipcMain/chokidar/fs shell (T137; cores: extension-manifest-core, extension-registry, both tested)
        'src/main/detect/foreground-process.ts', // Linux /proc fs read (the parse is parseTpgid, tested)
        'src/main/speech.ts', // T237: spawn of the operator's TTS command + ipcMain shell (every decision — tokenizing the command into argv, the PATH to look it up on — is pure in speech-command.ts, tested)
        'src/main/speech-kokoro.ts', // T241: HTTP download + <userData> fs + protocol.handle + ipcMain shell for the offline voice. Every decision — the asset manifest and its byte counts, the crawl bounds, the URL→file resolution and its traversal guard, the resume arithmetic, what a cancel deletes, the rewrite assertion, the install manifest — is pure in speech-kokoro-plan.ts (tested); the licence guarantee itself is asserted against the BUILT artifact by scripts/ci/voice-licence-gate.mjs (tests/voice-licence-gate.test.ts)
        'src/main/messaging.ts', // T215: AF_UNIX connect/write + fs stat against a peer's cc-socks socket (every decision — candidates, predicate, rung classifier, envelope, audit summary — is pure in messaging-socket.ts, tested)
        'src/main/scheduler-store.ts', // T294 (T291 U4): <userData>/schedulers.json + scheduler-runs/<id>.jsonl fs shell (every parse/serialize/trim decision is pure and tested directly)
        'src/main/scheduler-shell.ts', // T294 (T291 U4): the tick runner — spawn/timers/fs/ipc/notify shell (dueWorkers/tickArgv/nextFailureState are pure in scheduler-core.ts, tested; runFromResult is pure and tested in this file's own test)
        'src/main/companion/host.ts', // T389 P1W1: Electron glue (app.getPath, powerMonitor, ipcMain wiring) around host-core.ts; every decision — facade, bus, lease sweep, listener lifecycle, diagnostics — is in host-core / server / session-table / wire-core (all in coverage, tested with real sockets)
        'src/main/companion/companion-ipc.ts', // T389 P1W1: two ipcMain.handle registrations; the diagnostics they return is built in host-core (tested), and a static test pins the dev mint behind !app.isPackaged
        'src/main/companion/audit-log.ts', // T389 P1W1: the one append-only fs writer; the record shape, the forbidden keys and the rotation rule are pure in audit-core (tested; the writer itself also has its own test)
        'src/renderer/src/stores/command-dispatch.ts', // onRendererCommand ↔ router/store
        'src/renderer/src/lib/speech-kokoro-worker.ts' // BUG-117: `self`/`postMessage` Worker entry — no jsdom Worker in this project's `node`-environment tests; the request/response logic it wires up is pure in speech-kokoro-worker-core.ts (tested)
      ],
      // Ratchet floor (T05) — each pinned ~3pts below the measured total (rounded
      // down) as anti-flake slack. Vitest FAILS `--coverage` below these; CI runs
      // `test:coverage`, so a shell that melts to 0% trips the gate.
      // Raise it via manual ratchet (autoUpdate:false) in a PR, never lower it silently.
      //
      // Recalibrated 2026-12-06 for the vitest 2 → 5 upgrade. coverage-v8 4.0+
      // remaps with an AST instead of v8-to-istanbul, so the same 814 files count
      // differently (fewer lines, more functions). Measured on the same tree:
      //   vitest 2.1.9: lines 90.46, statements 90.46, functions 91.69, branches 90.99
      //   vitest 5.1.2: lines 89.20, statements 87.16, functions 85.18, branches 82.99
      // The old floors (63/63/73/87, from the 2026-07-02 measurement of 66.4/66.4/
      // 76.8/90.5) are replaced by the 5.1.2 measurement minus the same ~3pts.
      thresholds: {
        lines: 86,
        statements: 84,
        functions: 82,
        branches: 79,
        autoUpdate: false
      }
    }
  },
  resolve: {
    alias: {
      '@renderer': path.resolve(import.meta.dirname, 'src/renderer/src')
    }
  }
})
