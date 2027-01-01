/**
 * The Codex client's periodic and per-event jobs on the reference fleet (T545 F11).
 *
 * Each case runs the real adapter over the scripted app-server of its tests (`tests/fakes/codex-server.ts`),
 * which stands for one Codex server per live session: 15 at reference scale, with 10,000 threads in the
 * store they share. No `codex` runs. Answers and events are made once and handed over as text, so their
 * parsing is measured and their making is not. What each case stands for:
 *
 *  - `main/codex-sessions-refresh`: the 30 s listing timer in `adapter-sessions.ts`, for this client: the
 *    manifest probe, `thread/list` in pages of 100 up to 1,000 rows, and the swap into a fleet that already
 *    holds every Claude session.
 *  - `main/codex-event-burst`: one turn of every live session at once, {@link FRAMES_PER_TURN} frames each,
 *    nearly all of them deltas the client drops. Its cost over its frames is the events per second.
 *  - `main/codex-launch`: every live session started at once, as after a restart of Harnu, each with
 *    Harnu's environment doc. The fake server's own reading of a request is part of the cost.
 *  - `main/codex-boot-watch`: "no signal" armed at each launch and stopped by its first event.
 *  - `main/codex-guard-hook`: one 64 KB patch of every live session asked about by the guard hook, the HTTP
 *    layer left out. A patch can be up to 8 MB; the study of T545 F11 has what that one costs.
 *  - `main/codex-headless-parse`: a 5 MB `codex exec --json` output parsed once. No automation uses it yet.
 */
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { MAX_SESSIONS, refreshProviderSessions } from '../../src/main/adapter-sessions'
import { EMPTY_FLEET_STATE, replaceProviderSessions } from '../../src/main/fleet-model-core'
import type { FleetState } from '../../src/main/fleet-model-core'
import type { ToolGuardSource } from '../../src/main/hook-source'
import { parseCodexHeadlessOutput } from '../../src/main/providers/codex/headless-output'
import { createSignalMonitor } from '../../src/main/session-signal'
import type { FakeCall, FakeServer } from '../fakes/codex-server'
import { codexHarness, launchReq, type CodexHarness } from '../helpers/codex-harness'
import type { PerfCase } from './support/harness'
import type { ScaleFixture } from './support/scale-fixture'

/** As many text deltas as the turn F1 measured on real Codex (S10): 400 of its 412 notifications. */
const TEXT_DELTAS = 400
/** A command of the same turn that prints 400 KB. */
const OUTPUT_DELTAS = 100
const OUTPUT_DELTA_BYTES = 4096
/** What the fold reads, or passes over: see `turnFrames`. */
const OTHER_FRAMES = 11
export const FRAMES_PER_TURN = TEXT_DELTAS + OUTPUT_DELTAS + OTHER_FRAMES
const PATCH_LINES = 1_000
const HEADLESS_BYTES = 5 * 1024 * 1024

/** A fleet state holding one Claude row per known session, as the scan leaves it. */
function claudeFleet(f: ScaleFixture): FleetState {
  const sessions = f.knownSessionIds.map((id) => ({ id, provider: 'claude' }))
  return { ...EMPTY_FLEET_STATE, sessions: sessions as unknown as FleetState['sessions'] }
}

interface Rig extends CodexHarness {
  /** The live sessions: the thread Codex gave each, and the server it runs on. */
  live: Array<{ threadId: string; server: FakeServer }>
}

/** Hand a server's clients one frame, as text. */
function feed(server: FakeServer, frame: string): void {
  for (const socket of [...server.sockets]) socket.emit('message', frame)
}

/** Answer a request with text that was made before. */
function replyWith(call: FakeCall, result: string): void {
  const asked = call.server.frames.findLast((f) => f.params === call.params)
  feed(call.server, `{"id":${String(asked?.id)},"result":${result}}`)
}

const PAGE = 100

async function startRig(f: ScaleFixture): Promise<Rig> {
  // The harness gives up on an answer after 200 ms, which a cut-off run on a busy machine can take.
  const harness = await codexHarness({ requestTimeoutMs: 30_000 })
  const pages = new Map<string, string>()
  for (let at = 0; at < f.codexThreads.length; at += PAGE) {
    const next = at + PAGE < f.codexThreads.length ? String(at + PAGE) : null
    const data = f.codexThreads.slice(at, at + PAGE)
    pages.set(String(at), JSON.stringify({ data, nextCursor: next, backwardsCursor: null }))
  }
  harness.codex.on('thread/list', (call) =>
    replyWith(call, pages.get(String(call.params.cursor ?? 0))!)
  )
  return { ...harness, live: [] }
}

async function launchLive(rig: Rig, f: ScaleFixture, instructions?: string): Promise<void> {
  const rows = f.codexLiveIds.map((_, n) => `perf-${n}`)
  const launched = await Promise.all(
    rows.map((row) =>
      rig.adapter.launch(
        launchReq(row, f.repoRoot, instructions === undefined ? {} : { instructions })
      )
    )
  )
  rig.live = launched.map(({ nativeId, spec }) => {
    const remote = spec.args.find((a) => a.startsWith('unix://'))!.slice('unix://'.length)
    const server = rig.codex.live().find((s) => s.spec.socketPath === remote)
    if (!server || nativeId === undefined) throw new Error('a launch has no server or no thread')
    return { threadId: nativeId, server }
  })
}

/** One rig per fixture, with every live session running. */
const rigs = new Map<string, Promise<Rig>>()

function rigFor(f: ScaleFixture): Promise<Rig> {
  let rig = rigs.get(f.home)
  if (!rig) {
    rig = startRig(f).then(async (r) => {
      await launchLive(r, f)
      return r
    })
    rigs.set(f.home, rig)
  }
  return rig
}

const refreshCase: PerfCase = {
  id: 'main/codex-sessions-refresh',
  thread: 'main',
  fixture: { codex: true },
  describes: `Codex listing refresh (every 30 s): asks a running session's server for ${MAX_SESSIONS} threads, 100 a page, and swaps them into the fleet`,
  async prepare(ctx) {
    const { adapter } = await rigFor(ctx.fixture)
    let state = claudeFleet(ctx.fixture)
    const expected = Math.min(MAX_SESSIONS, ctx.fixture.codexThreads.length)
    return async () => {
      let applied = 0
      await refreshProviderSessions('codex', {
        providers: () => ['codex'],
        manifest: () => adapter.probe(),
        list: (_p, req) => adapter.listSessions!(req),
        liveNativeIds: () => new Set(ctx.fixture.codexLiveIds),
        apply: (provider, rows) => {
          applied = rows.length
          state = replaceProviderSessions(state, provider, rows)
        }
      })
      // A refresh that could not list applies nothing: say so instead of measuring nothing.
      if (applied !== expected) throw new Error(`applied ${applied} of ${expected} Codex rows`)
    }
  }
}

/** One turn as Codex 0.180.0 tells it (`evals/t545-codex/results/0.180.0/transcripts/`), as text. */
function turnFrames(threadId: string, turnId: string): string[] {
  const at = Date.UTC(2026, 11, 1, 9)
  const frame = (method: string, params: Record<string, unknown>): string =>
    JSON.stringify({ method, params: { threadId, ...params }, emittedAtMs: at })
  const item = (method: string, it: Record<string, unknown>): string =>
    frame(method, { turnId, item: { ...it, startedAtMs: at, completedAtMs: null } })
  const user = { type: 'userMessage', id: `${turnId}-u`, content: [{ type: 'text', text: 'Go' }] }
  const command = { type: 'commandExecution', id: `${turnId}-c`, command: 'npm test', cwd: '/work' }
  const answer = { type: 'agentMessage', id: `${turnId}-a`, text: 'word '.repeat(TEXT_DELTAS) }
  const count = { totalTokens: 1012, inputTokens: 1001, cachedInputTokens: 0, outputTokens: 11 }
  const output = 'x'.repeat(OUTPUT_DELTA_BYTES)
  return [
    frame('thread/status/changed', { status: { type: 'active', activeFlags: [] } }),
    frame('turn/started', { turn: { id: turnId, status: 'inProgress', items: [] } }),
    item('item/started', user),
    item('item/completed', user),
    item('item/started', command),
    ...Array.from({ length: OUTPUT_DELTAS }, () =>
      frame('item/commandExecution/outputDelta', { turnId, itemId: command.id, delta: output })
    ),
    item('item/completed', command),
    item('item/started', { ...answer, text: '' }),
    ...Array.from({ length: TEXT_DELTAS }, () =>
      frame('item/agentMessage/delta', { turnId, itemId: answer.id, delta: 'word ' })
    ),
    item('item/completed', answer),
    frame('thread/tokenUsage/updated', { turnId, tokenUsage: { total: count, last: count } }),
    frame('thread/status/changed', { status: { type: 'idle' } }),
    frame('turn/completed', { turn: { id: turnId, status: 'completed', items: [answer] } })
  ]
}

let turns = 0

const eventBurstCase: PerfCase = {
  id: 'main/codex-event-burst',
  thread: 'main',
  fixture: { codex: true },
  describes: `Codex event burst: one turn of every live session at once, ${FRAMES_PER_TURN} frames each, ${TEXT_DELTAS + OUTPUT_DELTAS} of them deltas dropped at the socket`,
  async prepare(ctx) {
    const rig = await rigFor(ctx.fixture)
    const run = ++turns
    const queues = rig.live.map(({ threadId }, n) => turnFrames(threadId, `turn-${run}-${n}`))
    if (queues.some((q) => q.length !== FRAMES_PER_TURN)) throw new Error('FRAMES_PER_TURN is off')
    rig.events.length = 0
    return () => {
      // Interleaved, as they arrive when every session works at once.
      for (let k = 0; k < FRAMES_PER_TURN; k++) {
        for (let n = 0; n < queues.length; n++) feed(rig.live[n].server, queues[n][k])
      }
      const ended = rig.of('turn.completed').length
      if (ended !== rig.live.length) {
        throw new Error(`${ended} of ${rig.live.length} turns reached the host`)
      }
      // What a delta would add: the host hears of a turn in a handful of events.
      if (rig.events.length > rig.live.length * OTHER_FRAMES) {
        throw new Error(`${rig.events.length} events for ${rig.live.length} turns`)
      }
    }
  }
}

const launchCase: PerfCase = {
  id: 'main/codex-launch',
  thread: 'main',
  fixture: { codex: true },
  describes:
    'Codex launch: every live session started at once with the environment doc, on a scripted server each',
  async prepare(ctx) {
    const doc = await readFile(join(__dirname, '../../docs/harnu-features.md'), 'utf8')
    const rig = await startRig(ctx.fixture)
    return async () => {
      await launchLive(rig, ctx.fixture, doc)
      const given = rig.live.filter(({ server }) =>
        server.frames.some(
          (f) =>
            f.method === 'thread/start' &&
            String(f.params?.developerInstructions ?? '').length >= doc.length
        )
      )
      if (given.length !== rig.live.length) {
        throw new Error(`${given.length} of ${rig.live.length} sessions got the doc`)
      }
    }
  }
}

const bootWatchCase: PerfCase = {
  id: 'main/codex-boot-watch',
  thread: 'main',
  fixture: { codex: true },
  describes: 'Codex first-event watch: every live launch armed at once and heard from',
  prepare(ctx) {
    const ids = ctx.fixture.codexLiveIds
    return async () => {
      let armed = 0
      let stopped = 0
      const monitor = createSignalMonitor({
        deadlineMs: () => 10_000,
        countsFrom: () => 'launch',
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
      const tell = (type: string, over: (n: number) => Record<string, unknown>): void =>
        ids.forEach((nativeId, n) => {
          const ref = { harnuSessionId: `perf-${n}`, nativeId }
          const event = { type, ref, at: Date.now(), ...over(n) }
          monitor.observe({ provider: 'codex', event } as never)
        })
      tell('session.started', () => ({ provider: 'codex', cwd: ctx.fixture.repoRoot }))
      await new Promise((r) => setImmediate(r))
      tell('state.changed', () => ({ state: 'idle' }))
      if (armed !== ids.length || stopped !== ids.length || monitor.snapshot().length > 0) {
        throw new Error(`${armed} clocks armed and ${stopped} stopped for ${ids.length} sessions`)
      }
    }
  }
}

/** The guard hook's request for a patch of `lines` lines of 64 characters, in an allowed place. */
export function guardCall(sessionId: string, cwd: string, lines: number): string {
  const body = ('+' + 'x'.repeat(62) + '\n').repeat(lines)
  return JSON.stringify({
    session_id: sessionId,
    cwd,
    hook_event_name: 'PreToolUse',
    tool_name: 'apply_patch',
    tool_input: {
      command: `*** Begin Patch\n*** Add File: .harnu/out/a.md\n${body}*** End Patch`
    }
  })
}

const guardHookCase: PerfCase = {
  id: 'main/codex-guard-hook',
  thread: 'main',
  fixture: { codex: true },
  describes: 'Codex guard hook: one 64 KB patch of every live session, armed, parsed and judged',
  async prepare(ctx) {
    const { adapter } = await rigFor(ctx.fixture)
    const guard = adapter as typeof adapter & ToolGuardSource
    const { repoRoot, codexLiveIds } = ctx.fixture
    const calls = codexLiveIds.map((id) => guardCall(id, repoRoot, PATCH_LINES))
    return async () => {
      for (const call of calls) {
        const body = JSON.parse(call) as Record<string, unknown>
        const reply = await guard.answerGuardHook('preToolUse', body, async () => repoRoot)
        if (reply !== '{}') throw new Error(`an allowed patch got ${String(reply)}`)
      }
    }
  }
}

/** Many tool calls with 4 KB of output each, then the answer: 5 MB in all. */
const headlessOut = ((): string => {
  const line = (e: unknown): string => JSON.stringify(e) + '\n'
  const item = {
    type: 'item.completed',
    item: { id: 'item_1', type: 'command_execution', aggregated_output: 'x'.repeat(4096) }
  }
  const one = line(item)
  return (
    line({ type: 'thread.started', thread_id: 't' }) +
    line({ type: 'turn.started' }) +
    one.repeat(Math.ceil(HEADLESS_BYTES / one.length)) +
    line({ type: 'item.completed', item: { id: 'i', type: 'agent_message', text: 'done' } }) +
    line({ type: 'turn.completed', usage: { input_tokens: 1001, output_tokens: 11 } })
  )
})()

const headlessParseCase: PerfCase = {
  id: 'main/codex-headless-parse',
  thread: 'main',
  describes: 'Codex automation run: 5 MB of output parsed once (size independent of the fleet)',
  prepare() {
    return () => {
      const read = parseCodexHeadlessOutput(headlessOut)
      if (!read.ok || read.text !== 'done') throw new Error('the output was not read')
    }
  }
}

export const CODEX_MAIN_CASES: PerfCase[] = [
  refreshCase,
  eventBurstCase,
  launchCase,
  bootWatchCase,
  guardHookCase,
  headlessParseCase
]
