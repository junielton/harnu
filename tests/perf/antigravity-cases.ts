/**
 * The Antigravity client's periodic and per-event jobs on the reference fleet (T545 E10).
 *
 * Each case runs the real code over the fixture's conversations (`fixture: { antigravity: true }`):
 * 10,000 bound conversations at reference scale, 15 of them held by a launched row. No `agy` runs:
 * the probe reads a stand-in binary and the committed 1.6.1 help. What each case stands for:
 *
 *  - `main/antigravity-sessions-refresh`: the 30 s listing timer in `adapter-sessions.ts`, for this
 *    client: the manifest probe (a stat of the binary and a read of `hooks.json`), the join of the
 *    bound conversations, one stat for each of the newest 1,000 and a tenth of the rest, and the swap
 *    into a fleet that already holds every Claude session. The first listing after start asks about
 *    every conversation and has its own file (`antigravity-first-listing.perf.ts`).
 *  - `main/antigravity-boot-watch`: "no signal" armed at a launch with its first prompt and stopped by
 *    the first hook, once per live session.
 *  - `main/antigravity-hook-burst`: for each live session, its `SessionStart` with the reply that
 *    carries Harnu's environment doc, then 100 hook bodies through the real route (`routeAgentHook`:
 *    parse, normalize) and the adapter's fold, the HTTP layer left out.
 *  - `main/antigravity-launch-prep`: what each launch does before a spec exists.
 *  - `main/antigravity-hook-check`: the Windows self-check's own work (the environment it builds, the
 *    answer it reads), once per run of the app. PowerShell itself is a stub.
 *
 * The own-session ledger (`own-session-ledger.ts`) keeps at most `OWN_LEDGER_CAP` conversations, so
 * its jobs run at that cap (a quarter of it at the small size), over the fixture's real folders:
 *
 *  - `main/antigravity-ledger-load`: the file read at start.
 *  - `main/antigravity-boot-prune`: at start, the real `prune` asking the adapter whether each kept
 *    conversation still has its folder, and the save when some are gone (every 10th here).
 *  - `main/antigravity-ledger-note`: a new conversation bound: the whole file rewritten, and the two
 *    copies the refresh it triggers takes (`ids`, `entries`).
 */
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { refreshProviderSessions, MAX_SESSIONS } from '../../src/main/adapter-sessions'
import { EMPTY_FLEET_STATE, replaceProviderSessions } from '../../src/main/fleet-model-core'
import type { FleetState } from '../../src/main/fleet-model-core'
import { routeAgentHook } from '../../src/main/hook-bridge'
import { agyBinaryStamp } from '../../src/main/providers/antigravity/cli'
import { createAntigravityAdapter } from '../../src/main/providers/antigravity/adapter'
import { createHookCheck } from '../../src/main/providers/antigravity/hook-check'
import { windowsHookArgv } from '../../src/main/providers/antigravity/hook-file'
import {
  createOwnSessionLedger,
  OWN_LEDGER_CAP,
  type OwnSessionLedger
} from '../../src/main/own-session-ledger'
import { createSignalMonitor } from '../../src/main/session-signal'
import type { PerfCase } from './support/harness'
import { REFERENCE_SCALE, type ScaleFixture } from './support/scale-fixture'

const AGY_VERSION = '1.6.1'
const FIXTURES = join(__dirname, '../fixtures/antigravity')
/** Hook bodies per live session in one burst (plan Task 2). */
const HOOKS_PER_SESSION = 100
/** The events a turn posts again and again; `SessionStart` fires once and is added on its own. */
const BURST_EVENTS = ['PreInvocation', 'PreToolUse', 'PostToolUse', 'PostInvocation', 'Stop']
/** How many groups of other tools share the operator's `hooks.json` (about 8 KB in all). */
const OTHER_HOOK_GROUPS = 20

/** A fleet state holding one Claude row per known session, as the scan leaves it. */
function claudeFleet(f: ScaleFixture): FleetState {
  const sessions = f.knownSessionIds.map((id) => ({ id, provider: 'claude' }))
  return { ...EMPTY_FLEET_STATE, sessions: sessions as unknown as FleetState['sessions'] }
}

interface Rig {
  adapter: ReturnType<typeof createAntigravityAdapter>
}

/** One started adapter per fixture: the hook group written once, the binary probed once. */
const rigs = new Map<string, Promise<Rig>>()

function rigFor(f: ScaleFixture): Promise<Rig> {
  let rig = rigs.get(f.home)
  if (!rig) rigs.set(f.home, (rig = buildRig(f)))
  return rig
}

async function buildRig(f: ScaleFixture): Promise<Rig> {
  const configDir = join(f.home, '.gemini', 'config')
  const scriptDir = join(f.home, 'harnu-data', 'antigravity')
  await mkdir(configDir, { recursive: true })
  await mkdir(scriptDir, { recursive: true })
  const hooksFile = join(configDir, 'hooks.json')
  const handler = { type: 'command', command: `bash '/opt/tool/hooks/check.sh'`, timeout: 10 }
  const others = Object.fromEntries(
    Array.from({ length: OTHER_HOOK_GROUPS }, (_, n) => [
      `tool-${n}`,
      { PreToolUse: [{ matcher: '*', hooks: [handler] }], Stop: [handler] }
    ])
  )
  await writeFile(hooksFile, JSON.stringify(others, null, 2) + '\n')
  const bin = join(f.home, 'agy')
  await writeFile(bin, 'stand-in')
  const help = await readFile(join(FIXTURES, AGY_VERSION, 'help.txt'), 'utf8')
  let stored: string | null = null
  const adapter = createAntigravityAdapter({
    resolveCommand: async () => bin,
    prober: {
      resolveCommand: async () => bin,
      stamp: (p) => agyBinaryStamp(p),
      readVersion: async () => AGY_VERSION,
      runHelp: async () => help,
      store: {
        read: async () => stored,
        write: async (text) => {
          stored = text
        }
      }
    },
    storeRoot: () => f.antigravityBrainRoot,
    hooks: {
      hooksFile,
      scriptDir,
      markerFile: join(scriptDir, 'hook-group.json'),
      endpoint: () => join(scriptDir, 'hook-endpoint')
    },
    homedir: () => f.home,
    log: () => {}
  })
  await adapter.start({
    emit: () => {},
    // What the router hands an adapter: a copy of the ledger's entries, each frozen.
    ownSessions: () => f.antigravityOwned.map((e) => Object.freeze({ ...e }))
  } as never)
  return { adapter }
}

/** Launch every live conversation's row, as the router does for a new session. */
async function launchLive(rig: Rig, f: ScaleFixture, instructions?: string): Promise<void> {
  for (let n = 0; n < f.antigravityLiveIds.length; n++) {
    const { spec } = await rig.adapter.launch({
      harnuSessionId: `perf-${n}` as never,
      cwd: f.repoRoot,
      ...(instructions !== undefined ? { instructions } : {})
    })
    if (!spec.env?.HARNU_ANTIGRAVITY_ENDPOINT) throw new Error('the launch got no Harnu gate')
  }
}

const refreshCase: PerfCase = {
  id: 'main/antigravity-sessions-refresh',
  thread: 'main',
  fixture: { antigravity: true },
  describes: `Antigravity listing refresh (every 30 s): probes the binary and hooks.json, one stat for each of the newest 1,000 conversations and a tenth of the rest, keeps ${MAX_SESSIONS} rows, swaps them into the fleet`,
  async prepare(ctx) {
    const { adapter } = await rigFor(ctx.fixture)
    // Held rows are the only ones a client with no outside sessions shows.
    const live = new Set(ctx.fixture.antigravityOwned.map((c) => c.nativeId))
    let state = claudeFleet(ctx.fixture)
    return async () => {
      let applied = 0
      await refreshProviderSessions('antigravity', {
        providers: () => ['antigravity'],
        manifest: () => adapter.probe(),
        list: (_p, req) => adapter.listSessions!(req),
        liveNativeIds: () => live,
        apply: (provider, rows) => {
          applied = rows.length
          state = replaceProviderSessions(state, provider, rows)
        }
      })
      // A refresh that could not list applies nothing: say so instead of measuring nothing.
      if (applied === 0) throw new Error('the refresh applied no Antigravity row')
    }
  }
}

const bootWatchCase: PerfCase = {
  id: 'main/antigravity-boot-watch',
  thread: 'main',
  fixture: { antigravity: true },
  describes:
    'Antigravity first-event watch: every live launch armed at its first prompt and heard from its first hook',
  prepare(ctx) {
    const ids = ctx.fixture.antigravityLiveIds
    return async () => {
      let armed = 0
      let stopped = 0
      const monitor = createSignalMonitor({
        deadlineMs: () => 10_000,
        countsFrom: () => 'first-prompt',
        setTimer: (fn, ms) => {
          armed++
          const t = setTimeout(fn, ms)
          t.unref?.()
          return t
        },
        clearTimer: (h) => {
          stopped++
          clearTimeout(h as ReturnType<typeof setTimeout>)
        },
        onChange: () => {}
      })
      const observe = (event: unknown): void =>
        monitor.observe({ provider: 'antigravity', event } as never)
      ids.forEach((_, n) =>
        observe({
          type: 'session.started',
          ref: { harnuSessionId: `perf-${n}` },
          at: Date.now(),
          cwd: ctx.fixture.repoRoot,
          promptSubmitted: true
        })
      )
      await new Promise((r) => setImmediate(r))
      ids.forEach((nativeId, n) =>
        observe({
          type: 'identity.bound',
          ref: { harnuSessionId: `perf-${n}`, nativeId },
          at: Date.now(),
          harnuSessionId: `perf-${n}`,
          nativeId
        })
      )
      await new Promise((r) => setImmediate(r))
      ids.forEach((nativeId, n) =>
        observe({
          type: 'state.changed',
          ref: { harnuSessionId: `perf-${n}`, nativeId },
          at: Date.now(),
          state: 'working'
        })
      )
      if (armed !== ids.length || stopped !== ids.length || monitor.snapshot().length > 0) {
        throw new Error(`${armed} clocks armed and ${stopped} stopped for ${ids.length} sessions`)
      }
    }
  }
}

const hookBurstCase: PerfCase = {
  id: 'main/antigravity-hook-burst',
  thread: 'main',
  fixture: { antigravity: true },
  describes: `Antigravity hook burst: per live session its SessionStart with the environment doc, then ${HOOKS_PER_SESSION} hook bodies through the route and the fold`,
  async prepare(ctx) {
    const rig = await rigFor(ctx.fixture)
    const { adapter } = rig
    const doc = await readFile(join(__dirname, '../../docs/harnu-features.md'), 'utf8')
    // Not measured: each run launches again, so each row holds its doc for one `SessionStart`.
    await launchLive(rig, ctx.fixture, doc)
    const payload = async (event: string): Promise<Record<string, unknown>> =>
      JSON.parse(
        await readFile(join(FIXTURES, '1.5.30/hooks', `baseline.${event}.json`), 'utf8')
      ) as Record<string, unknown>
    const events = new Map<string, Record<string, unknown>>()
    for (const e of ['SessionStart', ...BURST_EVENTS]) events.set(e, await payload(e))
    const body = (row: number, conversationId: string, event: string): [string, string] => [
      event,
      JSON.stringify({
        harnuRow: `perf-${row}`,
        event: { ...events.get(event), conversationId }
      })
    ]
    const bodies: Array<[string, string]> = []
    ctx.fixture.antigravityLiveIds.forEach((conversationId, row) => {
      bodies.push(body(row, conversationId, 'SessionStart'))
      for (let n = 0; n < HOOKS_PER_SESSION; n++) {
        bodies.push(body(row, conversationId, BURST_EVENTS[n % BURST_EVENTS.length]))
      }
    })
    return () => {
      let routed = 0
      let docs = 0
      for (const [event, raw] of bodies) {
        const handled = routeAgentHook(
          'antigravity',
          event,
          raw,
          { normalizeHook: adapter.normalizeHook! },
          (ev) => {
            adapter.foldHook({
              sessionId: ev.nativeId ?? ev.sessionId,
              event: ev.event,
              ts: ev.ts
            })
            routed++
          }
        )
        if (event === 'SessionStart' && handled) {
          const reply = adapter.replyTo!(handled.normalized)
          if (reply && reply.length > doc.length) docs++
        }
      }
      if (routed !== bodies.length) {
        throw new Error(`only ${routed} of ${bodies.length} hook bodies reached the fold`)
      }
      if (docs !== ctx.fixture.antigravityLiveIds.length) {
        throw new Error(`only ${docs} SessionStart replies carried the environment doc`)
      }
    }
  }
}

const launchPrepCase: PerfCase = {
  id: 'main/antigravity-launch-prep',
  thread: 'main',
  fixture: { antigravity: true },
  describes:
    'Antigravity launch preparation: stamp check, hooks.json group check, argv, once per live session',
  async prepare(ctx) {
    const rig = await rigFor(ctx.fixture)
    return () => launchLive(rig, ctx.fixture)
  }
}

const hookCheckCase: PerfCase = {
  id: 'main/antigravity-hook-check',
  thread: 'main',
  describes:
    'Antigravity hook self-check (Windows, once per app run): the command, the environment without a row, the answer; PowerShell is stubbed',
  prepare(ctx) {
    const dir = join(ctx.fixture.home, 'harnu-data', 'antigravity')
    const argv = windowsHookArgv(join(dir, 'harnu-hook.sh'), 'PreToolUse', 'C:\\Windows')!
    return async () => {
      const check = createHookCheck({
        run: async () => ({ stdout: '{}' }),
        settled: () => {},
        log: () => {}
      })
      check.request(argv, dir, false)
      await check.idle()
      if (check.state() !== 'passed') throw new Error(`the self-check ended ${check.state()}`)
    }
  }
}

/** A ledger file holding the cap's worth of conversations, scaled with the fixture, and its ledger. */
async function ledgerAtCap(
  f: ScaleFixture
): Promise<{ ledger: OwnSessionLedger; count: number; problems: string[] }> {
  const count = Math.round(
    (OWN_LEDGER_CAP * f.spec.antigravitySessions) / REFERENCE_SCALE.antigravitySessions
  )
  const dir = join(f.home, 'harnu-data', 'ledger')
  await mkdir(dir, { recursive: true })
  const file = join(dir, 'own-sessions.json')
  const providers = { antigravity: f.antigravityOwned.slice(0, count) }
  await writeFile(file, JSON.stringify({ version: 1, providers }, null, 2) + '\n')
  const problems: string[] = []
  const ledger = createOwnSessionLedger({
    file,
    ownOnly: () => true,
    log: (line) => problems.push(line)
  })
  return { ledger, count, problems }
}

const ledgerLoadCase: PerfCase = {
  id: 'main/antigravity-ledger-load',
  thread: 'main',
  fixture: { antigravity: true },
  describes: `Antigravity own-session ledger read (once at start): up to ${OWN_LEDGER_CAP} kept conversations`,
  async prepare(ctx) {
    const { ledger, count, problems } = await ledgerAtCap(ctx.fixture)
    return async () => {
      await ledger.load()
      const held = ledger.ids('antigravity').size
      if (held !== count) throw new Error(`loaded ${held} of ${count} ${problems.join()}`)
    }
  }
}

const bootPruneCase: PerfCase = {
  id: 'main/antigravity-boot-prune',
  thread: 'main',
  fixture: { antigravity: true },
  describes: `Antigravity boot check (once at start): one folder check per kept conversation, up to ${OWN_LEDGER_CAP}, then the save`,
  async prepare(ctx) {
    const { adapter } = await rigFor(ctx.fixture)
    const { ledger, count, problems } = await ledgerAtCap(ctx.fixture)
    await ledger.load()
    // The fixture gives every 10th conversation no folder.
    const gone = Math.ceil(count / 10)
    return async () => {
      // The check as `adapter-router-ipc.ts` wires it.
      const dropped = await ledger.prune('antigravity', (nativeId) =>
        adapter.sessionExists!({ harnuSessionId: nativeId as never, nativeId })
      )
      await ledger.flush()
      if (dropped !== gone || problems.length > 0) {
        throw new Error(`dropped ${dropped} of ${gone} ${problems.join()}`)
      }
    }
  }
}

const ledgerNoteCase: PerfCase = {
  id: 'main/antigravity-ledger-note',
  thread: 'main',
  fixture: { antigravity: true },
  describes: `Antigravity conversation bound (once per new one): the ledger of ${OWN_LEDGER_CAP} saved, then copied for the refresh`,
  async prepare(ctx) {
    const { ledger, count, problems } = await ledgerAtCap(ctx.fixture)
    await ledger.load()
    return async () => {
      ledger.note('antigravity', 'ffffffff-a000-4000-8000-000000000000', ctx.fixture.repoRoot)
      await ledger.flush()
      // What the refresh an `identity.bound` triggers takes from the ledger.
      const held = Math.min(ledger.ids('antigravity').size, ledger.entries('antigravity').length)
      if (held < count || problems.length > 0) {
        throw new Error(`held ${held} of ${count} ${problems.join()}`)
      }
    }
  }
}

export const ANTIGRAVITY_MAIN_CASES: PerfCase[] = [
  refreshCase,
  bootWatchCase,
  hookBurstCase,
  launchPrepCase,
  hookCheckCase,
  ledgerLoadCase,
  bootPruneCase,
  ledgerNoteCase
]
