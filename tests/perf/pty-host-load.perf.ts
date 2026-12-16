/**
 * The PTY host under load (spec 2026-12-09 typing path, S-3b-1; AC-15).
 *
 * The real host core and the real host side (`runPtyHost`) in a worker thread, over a fake node-pty:
 * 30 PTYs, 10 of them printing 200 KiB/s, one receiving operator keys. Main's side is the real
 * client, which acknowledges the output copy as the app does. Two things are reported and held:
 * every heartbeat within 3 s of the one before it, and no echo waiting for the coalesce timer.
 *
 * "Waited for the timer" is judged as in `echo-latency.perf.ts`: the echo did not leave inside the
 * call that brought its bytes. Only the worker can see that, so it says so beside the protocol.
 *
 * The screen models run in their own worker thread, started by the host as the app starts it
 * (S-5a2). Both cases fill 30 models with 10,000 lines and type only once that worker has
 * acknowledged every fill. The second (AC-41) types through a stand-in window on a data port, every
 * tenth key while the worker is serializing a full model: the order is by signal, from a probe
 * inside the model worker, on a clock the threads share. Memory, event-loop delay and serialize
 * time are reported only.
 *
 * `HARNU_PERF_MODELS_IN_HOST=1` keeps the models in the host thread: the planted fault the second
 * case must fail on, its keys behind a serialization.
 */

import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { MessageChannel, Worker, type MessagePort } from 'node:worker_threads'
import { Terminal } from '@xterm/headless'
import { build, type Plugin } from 'esbuild'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createPtyHostClient } from '../../src/main/pty-host/client'
import { versioned, type HostToMain } from '../../src/main/pty-host/protocol'
import { realTmpdir } from '../helpers/tmp'

// The client's module also imports the host core, and so node-pty. The perf job installs without
// the native build (`npm ci --ignore-scripts`); only the worker below spawns, on its own fake.
vi.mock('node-pty', () => ({ spawn: vi.fn() }))

const PTYS = 30
const STREAMING = 10
/** 200 KiB/s in one chunk every 10 ms. */
const CHUNK_BYTES = 2048
const CHUNK_EVERY_MS = 10
const RUN_MS = 6_000
const MODELS_IN_HOST = process.env.HARNU_PERF_MODELS_IN_HOST === '1'
/** The last thing a fill prints: once the chunk holding it is parsed, the model holds the fill. */
const FILL_END = 'harnu-fill-end'
const ECHO_LIMIT_MS = 100
/** Room for the end time of every serialize call of a run. */
const SERIALIZE_SLOTS = 2_000
const HEARTBEAT_LIMIT_MS = 3_000
/** Past the model's 10,000 lines and its 1 MiB reveal buffer, so a reveal has to serialize it. */
const FILL_LINES = 10_200
const FILL_LINE = `${'y'.repeat(110)}\r\n`
const MODELS_RUN_MS = 10_000

type Revealed = Extract<HostToMain, { type: 'revealed' }>

const FAKE_NODE_PTY = `
  export function spawn(_file, args) {
    let onData = () => {}
    if (args[0] === 'stream') {
      const chunk = 'x'.repeat(${CHUNK_BYTES - 2}) + '\\r\\n'
      setInterval(() => onData(chunk), ${CHUNK_EVERY_MS})
    }
    if (args[1] === 'fill') {
      const lines = ${JSON.stringify(FILL_LINE)}.repeat(200)
      let left = ${FILL_LINES}
      const fill = () => {
        onData(lines)
        left -= 200
        if (left > 0) setTimeout(fill, 1)
        else {
          onData(${JSON.stringify(FILL_END + '\r\n')})
          globalThis.report({ type: 'filled' })
        }
      }
      setTimeout(fill, 1)
    }
    return {
      pid: 1,
      onData: (listener) => void (onData = listener),
      onExit: () => {},
      write: (key) =>
        void setTimeout(() => {
          globalThis.probe = { key, left: false }
          onData(key)
          globalThis.report({ type: 'probe', key, waited: !globalThis.probe.left })
          globalThis.probe = null
        }, 1),
      resize: () => {},
      kill: () => {},
      pause: () => {},
      resume: () => {}
    }
  }
`

/**
 * In whichever thread serializes: say so before it starts, and note when it ends, in memory every
 * thread reads. `process.hrtime` is one clock for the whole process.
 */
const SERIALIZE_PROBE = `
  const starts = new Int32Array(workerData.control, 0, 1)
  const ends = new BigInt64Array(workerData.control, 8)
  const serialize = SerializeAddon.prototype.serialize
  SerializeAddon.prototype.serialize = function (...args) {
    const call = Atomics.add(starts, 0, 1)
    const at = performance.now()
    const text = serialize.apply(this, args)
    Atomics.store(ends, call, process.hrtime.bigint())
    tell({ type: 'serialize', ms: performance.now() - at, chars: text.length })
    return text
  }
`

/** The app's model worker, with the serialize probe, its memory and its event-loop delay. */
const MODELS_WORKER = `
  import { monitorEventLoopDelay } from 'node:perf_hooks'
  import v8 from 'node:v8'
  import vm from 'node:vm'
  import { parentPort, workerData } from 'node:worker_threads'
  import { SerializeAddon } from '@xterm/addon-serialize'
  import './src/main/pty-host/screen-worker'
  const tell = (report) => parentPort.postMessage({ type: 'perf', report })
  ${SERIALIZE_PROBE}
  v8.setFlagsFromString('--expose_gc')
  const gc = vm.runInNewContext('gc')
  const loop = monitorEventLoopDelay({ resolution: 10 })
  loop.enable()
  parentPort.on('message', (message) => {
    if (message.type !== 'perf-memory') return
    gc()
    const used = process.memoryUsage()
    tell({ type: 'models-memory', bytes: used.heapUsed + used.external, delayMs: loop.max / 1e6 })
  })
`

const WORKER = `
  import v8 from 'node:v8'
  import vm from 'node:vm'
  import { parentPort, Worker, workerData } from 'node:worker_threads'
  import { SerializeAddon } from '@xterm/addon-serialize'
  import { runPtyHost } from './src/main/pty-host/entry'
  globalThis.report = (message) => parentPort.postMessage(message)
  const tell = globalThis.report
  ${SERIALIZE_PROBE}
  v8.setFlagsFromString('--expose_gc')
  const gc = vm.runInNewContext('gc')
  const note = (message) => {
    const probe = globalThis.probe
    if (probe && message.type === 'data' && message.data.includes(probe.key)) probe.left = true
  }
  let models
  const screenWorker = workerData.models && {
    path: workerData.models,
    start() {
      const worker = new Worker(workerData.models, { workerData: { control: workerData.control } })
      // The chunk of each model that ends its fill, until the worker acknowledges it.
      const fills = new Map()
      const post = worker.postMessage.bind(worker)
      worker.postMessage = (message) => {
        if (message.type === 'write' && message.data.includes(${JSON.stringify(FILL_END)})) {
          fills.set(message.model, message.n)
        }
        post(message)
      }
      worker.on('message', (message) => {
        if (message.type === 'perf') return tell(message.report)
        if (message.type !== 'parsed' || !(message.n >= fills.get(message.model))) return
        fills.delete(message.model)
        tell({ type: 'acked' })
      })
      models = worker
      return worker
    }
  }
  runPtyHost(
    {
      postMessage: (message) => {
        note(message)
        parentPort.postMessage(message)
      },
      onMessage: (listener) =>
        void parentPort.on('message', (message) => {
          if (message.memory) {
            gc()
            const used = process.memoryUsage()
            tell({ type: 'memory', bytes: used.heapUsed + used.external, more: Boolean(models) })
            return models?.postMessage({ type: 'perf-memory' })
          }
          if (!message.withPorts) return listener(message)
          const [port] = message.ports
          listener(message.withPorts, [
            {
              postMessage: (out) => {
                note(out)
                port.postMessage(out)
              },
              onMessage: (receive) => void port.on('message', receive),
              close: () => port.close()
            }
          ])
        })
    },
    screenWorker ? { screenWorker } : {}
  )
`

let dir: string
let script: string
let models: string

const fakeNodePty: Plugin = {
  name: 'fake-node-pty',
  setup(builder) {
    builder.onResolve({ filter: /^node-pty$/ }, () => ({ path: 'node-pty', namespace: 'fake' }))
    builder.onLoad({ filter: /.*/, namespace: 'fake' }, () => ({ contents: FAKE_NODE_PTY }))
  }
}

async function bundle(contents: string, outfile: string): Promise<void> {
  await build({
    stdin: { contents, resolveDir: join(__dirname, '..', '..'), loader: 'ts' },
    outfile,
    bundle: true,
    platform: 'node',
    format: 'cjs',
    plugins: [fakeNodePty]
  })
}

beforeAll(async () => {
  dir = await mkdtemp(join(realTmpdir(), 'harnu-pty-host-load-'))
  script = join(dir, 'host.cjs')
  models = join(dir, 'models.cjs')
  await bundle(WORKER, script)
  if (!MODELS_IN_HOST) await bundle(MODELS_WORKER, models)
})

afterAll(async () => {
  await rm(dir, { recursive: true, force: true })
})

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

/** The host in a worker thread, with what it and its model worker report. */
function host() {
  const control = new SharedArrayBuffer(8 + 8 * SERIALIZE_SLOTS)
  const worker = new Worker(script, {
    workerData: { control, models: MODELS_IN_HOST ? undefined : models }
  })
  const seen = {
    beats: [] as number[],
    delays: [] as number[],
    probes: [] as { key: string; waited: boolean }[],
    serializations: [] as { ms: number; chars: number }[],
    filled: 0,
    acked: 0,
    modelsDelayMs: 0,
    hostBytes: 0,
    modelsBytes: 0
  }
  const answers = new Map<number, (answer: Revealed) => void>()
  let memory: () => void = () => {}
  let toClient: (message: never) => void = () => {}
  let request = 0
  worker.on('message', (message) => {
    if (message.type === 'probe') return void seen.probes.push(message)
    if (message.type === 'filled') return void seen.filled++
    if (message.type === 'acked') return void seen.acked++
    if (message.type === 'serialize') return void seen.serializations.push(message)
    if (message.type === 'memory') {
      seen.hostBytes = message.bytes
      // With no model worker (none started yet, or none at all) there is no second report.
      return message.more ? undefined : memory()
    }
    if (message.type === 'models-memory') {
      seen.modelsBytes = message.bytes
      seen.modelsDelayMs = message.delayMs
      return memory()
    }
    if (message.type === 'ready' || message.type === 'heartbeat') seen.beats.push(performance.now())
    if (message.type === 'heartbeat') seen.delays.push(message.delayMs)
    if (message.type === 'revealed') answers.get(message.request)?.(message)
    toClient(message as never)
  })
  const client = createPtyHostClient({
    postMessage: (message, transfer) =>
      transfer?.length
        ? worker.postMessage(
            { withPorts: message, ports: transfer },
            transfer as unknown as MessagePort[]
          )
        : worker.postMessage(message),
    onMessage: (listener) => void (toClient = listener as never)
  })
  const starts = new Int32Array(control, 0, 1)
  const ends = new BigInt64Array(control, 8)
  return {
    worker,
    client,
    seen,
    /** How many serialize calls have started. */
    serializing: (): number => Atomics.load(starts, 0),
    /** When call `n` ended, 0 while it has not. */
    ended: (n: number): bigint => Atomics.load(ends, n),
    reveal(id: string): Promise<Revealed> {
      return new Promise((resolve) => {
        answers.set(++request, resolve)
        worker.postMessage(versioned({ type: 'reveal', id, request, fromSeq: 'none' }))
      })
    },
    /** What the threads hold now, after a collection in each. */
    async memory(): Promise<number> {
      await new Promise<void>((resolve) => {
        memory = resolve
        worker.postMessage({ memory: true })
      })
      return seen.hostBytes + seen.modelsBytes
    }
  }
}

/** Until the model worker has acknowledged every byte of every fill. */
async function filled(seen: ReturnType<typeof host>['seen']): Promise<void> {
  while (seen.filled < PTYS || (!MODELS_IN_HOST && seen.acked < PTYS)) await sleep(20)
}

const longestGap = (beats: number[], endedAt: number): number => {
  const all = [...beats, endedAt]
  return Math.max(...all.slice(1).map((at, i) => at - all[i]!))
}

describe('the PTY host under load', () => {
  it('a loaded host keeps its heartbeat and its echo', { timeout: 60_000 }, async () => {
    const h = host()
    let copied = 0
    h.client.onOutput((_id, data) => void (copied += data.length))

    const ptys = Array.from({ length: PTYS }, (_, i) => {
      const pty = h.client.spawn('sh', [i > 0 && i <= STREAMING ? 'stream' : 'idle', 'fill'], {
        ptyId: `p${i}`,
        cols: 120,
        rows: 40
      })
      pty.start()
      return pty
    })
    const typed = ptys[0]!
    let echoed = ''
    const sent = new Map<string, number>()
    const took: number[] = []
    typed.onData((data) => {
      echoed += data
      for (const [key, at] of sent) {
        if (!data.includes(key)) continue
        took.push(performance.now() - at)
        sent.delete(key)
      }
    })
    await filled(h.seen)

    const keys: string[] = []
    copied = 0
    const startedAt = performance.now()
    while (performance.now() - startedAt < RUN_MS) {
      const key = `<${keys.length}>`
      keys.push(key)
      sent.set(key, performance.now())
      typed.write(key, true)
      await sleep(20 + ((keys.length * 37) % 130))
    }
    await sleep(200)
    const endedAt = performance.now()
    await h.worker.terminate()

    const { beats, probes } = h.seen
    console.log(
      `pty-host-load: ${keys.length} keys, ${probes.filter((p) => p.waited).length} waited, ` +
        `${took.filter((ms) => ms > 3).length} echoes over 3 ms, ` +
        `${(copied / 1024 / ((endedAt - startedAt) / 1000)).toFixed(0)} KiB/s copied, ` +
        `longest heartbeat gap ${longestGap(beats, endedAt).toFixed(0)} ms`
    )
    expect(longestGap(beats, endedAt)).toBeLessThan(HEARTBEAT_LIMIT_MS)
    expect(beats.length).toBeGreaterThan(RUN_MS / HEARTBEAT_LIMIT_MS)
    expect(probes.map((p) => p.key)).toEqual(keys)
    expect(probes.filter((p) => p.waited)).toEqual([])
    for (const key of keys) expect(echoed).toContain(key)
  })

  it('thirty models keep the heartbeat and the echo', { timeout: 60_000 }, async () => {
    const h = host()
    h.client.onOutput(() => {})

    const before = await h.memory()
    for (let i = 0; i < PTYS; i++) {
      const role = i > 0 && i <= STREAMING ? 'stream' : 'idle'
      h.client.spawn('sh', [role, 'fill'], { ptyId: `p${i}`, cols: 120, rows: 40 }).start()
    }

    // The stand-in window: the far end of a data port, as a renderer holds it.
    const { port1: window, port2: hostEnd } = new MessageChannel()
    const echoes = new Map<string, { ms: number; at: bigint }>()
    const sent = new Map<string, number>()
    const streamed = new Map<string, { bytes: number; last: number; widest: number }>()
    let typing = false
    window.on('message', (message: { type: string; id?: string; data?: string }) => {
      if (message.type !== 'data') return
      if (message.id !== 'p0') {
        const stream = streamed.get(message.id!)
        if (!typing || !stream) return
        const now = performance.now()
        stream.bytes += message.data!.length
        stream.widest = Math.max(stream.widest, now - stream.last)
        stream.last = now
        return
      }
      for (const [key, at] of sent) {
        if (!echoes.has(key) && message.data!.includes(key)) {
          echoes.set(key, { ms: performance.now() - at, at: process.hrtime.bigint() })
        }
      }
    })
    h.client.connectWindow(1, hostEnd)
    // Main learns of the link before it cuts over, as in the app.
    await new Promise<void>((resolve) => {
      const welcomed = (message: { type: string }): void => {
        if (message.type !== 'welcome') return
        window.off('message', welcomed)
        resolve()
      }
      window.on('message', welcomed)
      window.postMessage(versioned({ type: 'hello', link: 1 }))
    })
    h.client.cutover(1, [])

    await filled(h.seen)
    // A snapshot of each of the thirty holds the lines it was filled with.
    for (let i = 0; i < PTYS; i++) {
      const answer = await h.reveal(`p${i}`)
      expect(answer.kind).toBe('snapshot')
      const term = new Terminal({
        cols: answer.cols,
        rows: answer.rows,
        scrollback: 10_000,
        allowProposedApi: true
      })
      await new Promise<void>((done) => term.write(answer.data, done))
      expect(term.buffer.normal.length).toBeGreaterThanOrEqual(10_000)
      term.dispose()
    }
    const after = await h.memory()

    const loaded: { key: string; call: number }[] = []
    let typed = 0
    const startedAt = performance.now()
    for (let i = 1; i <= STREAMING; i++) {
      streamed.set(`p${i}`, { bytes: 0, last: startedAt, widest: 0 })
    }
    typing = true
    while (performance.now() - startedAt < MODELS_RUN_MS) {
      const behind = typed % 10 === 5
      const key = `<${typed++}>`
      let answered: Promise<Revealed> | undefined
      if (behind) {
        // The key goes only once the thread that serializes has said it is starting.
        const call = h.serializing()
        answered = h.reveal('p1')
        while (h.serializing() === call) await new Promise((next) => setImmediate(next))
        loaded.push({ key, call })
      }
      sent.set(key, performance.now())
      window.postMessage(
        versioned({ type: 'write', id: 'p0', data: key, operator: true as boolean })
      )
      await answered
      // `typed` counts the keys sent, so 5 is the pause before `<5>`. At the cadence's 95 ms that key
      // reached the host in the last 2 ms of the window `<4>` had extended, where its echo can wait for
      // the timer: an edge of the S-2 window rule, excluded by the spec's amendment row of 2026-12-16
      // (AC-41, AC-45). 70 ms keeps it late in that window and clear of its end.
      await sleep(typed === 5 ? 70 : 40 + ((typed * 37) % 130))
    }
    typing = false
    const endedAt = performance.now()
    await sleep(500)
    await h.memory()
    const rss = process.memoryUsage().rss
    window.close()
    await h.worker.terminate()

    const { beats, delays, probes, serializations, modelsDelayMs } = h.seen
    const seconds = (endedAt - startedAt) / 1000
    const rates = [...streamed.values()].map((s) => s.bytes / 1024 / seconds)
    const widest = Math.max(
      ...[...streamed.values()].map((s) => Math.max(s.widest, endedAt - s.last))
    )
    const behindKeys = new Set(loaded.map((l) => l.key))
    const msOf = (behind: boolean): number[] =>
      [...echoes].filter(([key]) => behindKeys.has(key) === behind).map(([, echo]) => echo.ms)
    const median = (values: number[]): number =>
      [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)]!
    const [plain, late] = [msOf(false), msOf(true)]
    const perPty = (after - before) / PTYS / 1024 / 1024
    console.log(
      `pty-host-load, ${PTYS} full models${MODELS_IN_HOST ? ' IN THE HOST THREAD' : ''}: ` +
        `${perPty.toFixed(1)} MB a PTY (D-7 revisited above 40), ` +
        `${(rss / 1024 / 1024).toFixed(0)} MB process RSS, ` +
        `longest heartbeat gap ${longestGap(beats, endedAt).toFixed(0)} ms, ` +
        `worst event-loop delay ${Math.max(...delays)} ms host ` +
        `and ${modelsDelayMs.toFixed(0)} ms models, ` +
        `serialize ${Math.max(...serializations.map((x) => x.ms)).toFixed(0)} ms at worst, ` +
        `${typed} keys, ${probes.filter((p) => p.waited).length} waited, ` +
        `echo ${median(plain).toFixed(1)} ms at the median and ${Math.max(...plain).toFixed(1)} ms ` +
        `at worst, behind a serialization (${late.length}) ${median(late).toFixed(1)} ms at the ` +
        `median and ${Math.max(...late).toFixed(1)} ms at worst, ` +
        `${[...plain, ...late].filter((ms) => ms > 3).length} echoes over 3 ms, ` +
        `streams ${Math.min(...rates).toFixed(0)} KiB/s at least, widest gap ${widest.toFixed(0)} ms`
    )
    expect(longestGap(beats, endedAt)).toBeLessThan(HEARTBEAT_LIMIT_MS)
    expect(Math.min(...rates)).toBeGreaterThanOrEqual(100)
    expect(widest).toBeLessThan(1_000)
    expect(probes.map((p) => p.key)).toEqual([...sent.keys()])
    expect([...echoes.keys()].sort()).toEqual([...sent.keys()].sort())
    expect(Math.max(...[...echoes.values()].map((echo) => echo.ms))).toBeLessThan(ECHO_LIMIT_MS)
    expect(loaded.length).toBeGreaterThan(0)
    // Every such serialization was still running when the echo of its key reached the window.
    for (const { key, call } of loaded) {
      expect(h.ended(call) > echoes.get(key)!.at, `${key} came after its serialization`).toBe(true)
    }
    // AC-1's property on this route: no key waits for the coalesce timer.
    expect(probes.filter((p) => p.waited)).toEqual([])
  })
})
