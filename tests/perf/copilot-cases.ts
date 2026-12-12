/**
 * The Copilot client's periodic and per-event jobs on the reference fleet (T545 D8, plan Task 3).
 *
 * Each case runs the real code over the fixture's Copilot store (`fixture: { copilot: true }`):
 * 10,000 sessions at reference scale, 15 of them live. What each one stands for:
 *
 *  - `main/adapter-sessions-refresh`: the 30 s listing timer in `adapter-sessions.ts`. It reads the
 *    whole store, keeps the newest 1,000 rows, and swaps them into a fleet state that already holds
 *    every Claude session.
 *  - `main/copilot-boot-watch`: one boot watch per live session. Each session is resumed, Copilot's
 *    lock appears, and the run fails unless every watch reported its session idle.
 *  - `main/copilot-hook-burst`: 100 hook bodies per live session through the real route
 *    (`routeAgentHook`: parse, normalize) and the adapter's fold, the HTTP layer left out.
 *  - `main/copilot-headless-parse`: a 5 MB automation run output parsed once. Its size does not depend
 *    on the fleet; the case pins that one parse stays under the stall threshold.
 *
 * The first listing after start, which reads the whole store, is boot work and is measured on its own
 * in `copilot-first-listing.perf.ts`.
 */
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { refreshProviderSessions, MAX_SESSIONS } from '../../src/main/adapter-sessions'
import { EMPTY_FLEET_STATE, replaceProviderSessions } from '../../src/main/fleet-model-core'
import type { FleetState } from '../../src/main/fleet-model-core'
import { routeAgentHook } from '../../src/main/hook-bridge'
import { createCopilotAdapter } from '../../src/main/providers/copilot/adapter'
import { parseCopilotHeadlessOutput } from '../../src/main/providers/copilot/headless-output'
import { normalizeCopilotHook } from '../../src/main/providers/copilot/hook-events'
import { COPILOT_HOOK_EVENTS } from '../../src/main/providers/copilot/hook-plugin'
import { listCopilotSessions } from '../../src/main/providers/copilot/session-store'
import type { CapabilityManifest } from '../../src/shared/agent-adapter'
import { ALL_OFF_MANIFEST } from '../../src/shared/capability-gates'
import type { PerfCase } from './support/harness'
import type { ScaleFixture } from './support/scale-fixture'

const COPILOT_MANIFEST: CapabilityManifest = {
  ...ALL_OFF_MANIFEST,
  provider: 'copilot',
  externalSessions: 'all'
}

/** A fleet state holding one Claude row per known session, as the scan leaves it. */
function claudeFleet(f: ScaleFixture): FleetState {
  const sessions = f.knownSessionIds.map((id) => ({ id, provider: 'claude' }))
  return { ...EMPTY_FLEET_STATE, sessions: sessions as unknown as FleetState['sessions'] }
}

/**
 * Store roots whose index was built: the first listing after start reads the whole store once (an
 * index has nothing to compare against), and the 30 s tick this case measures is every listing after
 * it. The first listing is measured in `copilot-first-listing.perf.ts`.
 */
const warmed = new Set<string>()

const refreshCase: PerfCase = {
  id: 'main/adapter-sessions-refresh',
  thread: 'main',
  fixture: { copilot: true },
  describes: `Copilot listing refresh (every 30 s, after the first): lists the store, re-reads what changed, keeps ${MAX_SESSIONS} rows, swaps them into the fleet`,
  async prepare(ctx) {
    const root = ctx.fixture.copilotStateRoot
    if (!warmed.has(root)) {
      await listCopilotSessions(root, { limit: MAX_SESSIONS })
      warmed.add(root)
    }
    const live = new Set(ctx.fixture.copilotLiveIds)
    let state = claudeFleet(ctx.fixture)
    return async () => {
      await refreshProviderSessions('copilot', {
        providers: () => ['copilot'],
        manifest: async () => COPILOT_MANIFEST,
        list: (_p, req) => listCopilotSessions(root, req),
        liveNativeIds: () => live,
        apply: (provider, rows) => {
          state = replaceProviderSessions(state, provider, rows)
        }
      })
    }
  }
}

/** Lock names must be new on every run: a lock left by an earlier run is stale to a fresh watch. */
let lockRound = 0

const bootWatchCase: PerfCase = {
  id: 'main/copilot-boot-watch',
  thread: 'main',
  fixture: { copilot: true },
  describes: 'Copilot boot watch: every live session resumed, its lock seen, reported idle',
  prepare(ctx) {
    const root = ctx.fixture.copilotStateRoot
    const ids = ctx.fixture.copilotLiveIds
    return async () => {
      const round = ++lockRound
      const idle = new Set<string>()
      let done: () => void = () => {}
      const all = new Promise<void>((r) => (done = r))
      const adapter = createCopilotAdapter({
        resolveCommand: async () => '/usr/bin/true',
        resolveVersion: async () => '1.0.124',
        sessionStateRoot: () => root,
        sessionStateExists: async () => true,
        bootSignal: { pollMs: 5, timeoutMs: 10_000, promptPollMs: 60_000, promptHookMs: 60_000 },
        log: () => {}
      })
      await adapter.start({
        emit: (ev) => {
          if (ev.type !== 'state.changed' || ev.state !== 'idle') return
          idle.add(ev.ref.nativeId as string)
          if (idle.size === ids.length) done()
        }
      } as never)
      await Promise.all(
        ids.map((nativeId, n) =>
          adapter.resume!({
            harnuSessionId: `perf-${n}` as never,
            nativeId,
            cwd: ctx.fixture.repoRoot
          })
        )
      )
      // Copilot claims its session folder: a lock no watch saw at launch.
      await Promise.all(
        ids.map((id, n) =>
          writeFile(join(root, id, `inuse.${100_000 + round * 1_000 + n}.lock`), '')
        )
      )
      const timeout = new Promise<void>((r) => setTimeout(r, 10_000).unref())
      await Promise.race([all, timeout])
      await adapter.dispose()
      // Waiting out the timeout is not a measurement of the watch: say so instead of passing.
      if (idle.size !== ids.length) {
        throw new Error(`only ${idle.size} of ${ids.length} boot watches reported idle`)
      }
    }
  }
}

/** Hook bodies per live session in one burst (plan Task 3). */
const HOOKS_PER_SESSION = 100
/** The observation events Copilot posts in a turn; the gates' async half is the resolvers', not this. */
const BURST_EVENTS = COPILOT_HOOK_EVENTS.filter(
  (e) => e !== 'preToolUse' && e !== 'permissionRequest'
)

const hookBurstCase: PerfCase = {
  id: 'main/copilot-hook-burst',
  thread: 'main',
  fixture: { copilot: true },
  describes: `Copilot hook burst: ${HOOKS_PER_SESSION} hook bodies per live session through the route and the fold`,
  prepare(ctx) {
    const adapter = createCopilotAdapter({
      resolveCommand: async () => null,
      resolveVersion: async () => null
    })
    const bodies: Array<[string, string]> = []
    for (const sessionId of ctx.fixture.copilotLiveIds) {
      for (let n = 0; n < HOOKS_PER_SESSION; n++) {
        const event = BURST_EVENTS[n % BURST_EVENTS.length]
        const body = JSON.stringify({
          sessionId,
          cwd: ctx.fixture.repoRoot,
          timestamp: 1_760_000_000_000 + n,
          toolName: 'bash',
          toolArgs: { command: `echo ${n}` }
        })
        bodies.push([event, body])
      }
    }
    let routed = 0
    return () => {
      for (const [event, body] of bodies) {
        routeAgentHook('copilot', event, body, { normalizeHook: normalizeCopilotHook }, (ev) => {
          adapter.foldHook({ sessionId: ev.nativeId ?? ev.sessionId, event: ev.event, ts: ev.ts })
          routed++
        })
      }
      if (routed === 0) throw new Error('no hook body reached the fold')
    }
  }
}

/** A Copilot automation's stdout of about 5 MB: a long run's messages, then its result (plan Task 3). */
const HEADLESS_OUT = (() => {
  const message = (n: number): string =>
    JSON.stringify({ type: 'assistant.message', data: { content: `line ${n} `.repeat(40) } })
  const lines = ['{"type":"session.start","data":{}}']
  let bytes = 0
  for (let n = 0; bytes < 5 * 1024 * 1024; n++) {
    const line = message(n)
    lines.push(line)
    bytes += line.length + 1
  }
  lines.push('{"type":"result","exitCode":0}', '')
  return lines.join('\n')
})()

const headlessParseCase: PerfCase = {
  id: 'main/copilot-headless-parse',
  thread: 'main',
  describes: 'Copilot automation run: 5 MB of output parsed once (size independent of the fleet)',
  prepare() {
    return () => {
      parseCopilotHeadlessOutput(HEADLESS_OUT)
    }
  }
}

export const COPILOT_MAIN_CASES: PerfCase[] = [
  refreshCase,
  bootWatchCase,
  hookBurstCase,
  headlessParseCase
]
