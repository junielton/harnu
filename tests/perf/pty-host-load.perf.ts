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
 * The second case (S-5a; AC-41) fills 30 screen models with 10,000 lines each, gives the host a
 * stand-in window on a data port, and types through it, some keys with a full model being
 * serialized in the same turn. Memory, event-loop delay and serialize time are reported only.
 */

import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { MessageChannel, Worker, type MessagePort } from 'node:worker_threads'
import { build } from 'esbuild'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createPtyHostClient } from '../../src/main/pty-host/client'
import { versioned } from '../../src/main/pty-host/protocol'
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
const HEARTBEAT_LIMIT_MS = 3_000
/** Past the model's 10,000 lines and its 1 MiB reveal buffer, so a reveal has to serialize it. */
const FILL_LINES = 10_200
const FILL_LINE = `${'y'.repeat(110)}\r\n`
const MODELS_RUN_MS = 10_000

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
        else globalThis.report({ type: 'filled' })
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
        }, key.startsWith('!') ? 5 : 1),
      resize: () => {},
      kill: () => {},
      pause: () => {},
      resume: () => {}
    }
  }
`

const WORKER = `
  import v8 from 'node:v8'
  import vm from 'node:vm'
  import { parentPort } from 'node:worker_threads'
  import { SerializeAddon } from '@xterm/addon-serialize'
  import { runPtyHost } from './src/main/pty-host/entry'
  import { versioned } from './src/main/pty-host/protocol'
  globalThis.report = (message) => parentPort.postMessage(message)
  const serialize = SerializeAddon.prototype.serialize
  SerializeAddon.prototype.serialize = function (...args) {
    const at = performance.now()
    const text = serialize.apply(this, args)
    parentPort.postMessage({ type: 'serialize', ms: performance.now() - at, chars: text.length })
    return text
  }
  v8.setFlagsFromString('--expose_gc')
  const gc = vm.runInNewContext('gc')
  const note = (message) => {
    const probe = globalThis.probe
    if (probe && message.type === 'data' && message.data.includes(probe.key)) probe.left = true
  }
  let request = 0
  runPtyHost({
    postMessage: (message) => {
      note(message)
      parentPort.postMessage(message)
    },
    onMessage: (listener) =>
      void parentPort.on('message', (message) => {
        if (message.memory) {
          gc()
          const used = process.memoryUsage()
          return parentPort.postMessage({ type: 'memory', bytes: used.heapUsed + used.external })
        }
        if (!message.withPorts) return listener(message)
        const [port] = message.ports
        listener(message.withPorts, [
          {
            postMessage: (out) => {
              note(out)
              port.postMessage(out)
            },
            onMessage: (receive) =>
              void port.on('message', (typed) => {
                receive(typed)
                // In the same turn as the key: one full model is serialized.
                if (typed.type === 'write' && typed.data.startsWith('!')) {
                  listener(
                    versioned({ type: 'reveal', id: 'p1', request: ++request, fromSeq: 'none' })
                  )
                }
              }),
            close: () => port.close()
          }
        ])
      })
  })
`

let dir: string
let script: string

beforeAll(async () => {
  dir = await mkdtemp(join(realTmpdir(), 'harnu-pty-host-load-'))
  script = join(dir, 'host.cjs')
  await build({
    stdin: { contents: WORKER, resolveDir: join(__dirname, '..', '..'), loader: 'ts' },
    outfile: script,
    bundle: true,
    platform: 'node',
    format: 'cjs',
    plugins: [
      {
        name: 'fake-node-pty',
        setup(builder) {
          builder.onResolve({ filter: /^node-pty$/ }, () => ({
            path: 'node-pty',
            namespace: 'fake'
          }))
          builder.onLoad({ filter: /.*/, namespace: 'fake' }, () => ({ contents: FAKE_NODE_PTY }))
        }
      }
    ]
  })
})

afterAll(async () => {
  await rm(dir, { recursive: true, force: true })
})

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

describe('the PTY host under load', () => {
  it('a loaded host keeps its heartbeat and its echo', async () => {
    const worker = new Worker(script)
    const beats: number[] = []
    const probes: { key: string; waited: boolean }[] = []
    let toClient: (message: never) => void = () => {}
    worker.on('message', (message) => {
      if (message.type === 'probe') return void probes.push(message)
      if (message.type === 'ready' || message.type === 'heartbeat') beats.push(performance.now())
      toClient(message as never)
    })
    const client = createPtyHostClient({
      postMessage: (message) => worker.postMessage(message),
      onMessage: (listener) => void (toClient = listener as never)
    })
    let copied = 0
    client.onOutput((_id, data) => void (copied += data.length))

    const ptys = Array.from({ length: PTYS }, (_, i) => {
      const pty = client.spawn('sh', [i > 0 && i <= STREAMING ? 'stream' : 'idle'], {
        ptyId: `p${i}`
      })
      pty.start()
      return pty
    })
    const typed = ptys[0]!
    let echoed = ''
    typed.onData((data) => void (echoed += data))

    const keys: string[] = []
    const startedAt = performance.now()
    while (performance.now() - startedAt < RUN_MS) {
      const key = `<${keys.length}>`
      keys.push(key)
      typed.write(key, true)
      await sleep(20 + ((keys.length * 37) % 130))
    }
    await sleep(200)
    const endedAt = performance.now()
    await worker.terminate()

    const gaps = [...beats, endedAt].slice(1).map((at, i) => at - [...beats, endedAt][i]!)
    console.log(
      `pty-host-load: ${keys.length} keys, ${probes.filter((p) => p.waited).length} waited, ` +
        `${(copied / 1024 / ((endedAt - startedAt) / 1000)).toFixed(0)} KiB/s copied, ` +
        `longest heartbeat gap ${Math.max(...gaps).toFixed(0)} ms`
    )
    expect(Math.max(...gaps)).toBeLessThan(HEARTBEAT_LIMIT_MS)
    expect(beats.length).toBeGreaterThan(RUN_MS / HEARTBEAT_LIMIT_MS)
    expect(probes.map((p) => p.key)).toEqual(keys)
    expect(probes.filter((p) => p.waited)).toEqual([])
    for (const key of keys) expect(echoed).toContain(key)
  })

  it('thirty models keep the heartbeat and the echo', { timeout: 60_000 }, async () => {
    const worker = new Worker(script)
    const beats: number[] = []
    const delays: number[] = []
    const probes: { key: string; waited: boolean }[] = []
    const serializations: { ms: number; chars: number }[] = []
    let filled = 0
    let memory: (bytes: number) => void = () => {}
    let toClient: (message: never) => void = () => {}
    worker.on('message', (message) => {
      if (message.type === 'probe') return void probes.push(message)
      if (message.type === 'filled') return void filled++
      if (message.type === 'serialize') return void serializations.push(message)
      if (message.type === 'memory') return memory(message.bytes)
      if (message.type === 'ready' || message.type === 'heartbeat') beats.push(performance.now())
      if (message.type === 'heartbeat') delays.push(message.delayMs)
      toClient(message as never)
    })
    const used = (): Promise<number> =>
      new Promise((resolve) => {
        memory = resolve
        worker.postMessage({ memory: true })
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
    client.onOutput(() => {})

    const before = await used()
    for (let i = 0; i < PTYS; i++) {
      const role = i > 0 && i <= STREAMING ? 'stream' : 'idle'
      client.spawn('sh', [role, 'fill'], { ptyId: `p${i}`, cols: 120, rows: 40 }).start()
    }

    // The stand-in window: the far end of a data port, as a renderer holds it.
    const { port1: window, port2: hostEnd } = new MessageChannel()
    const echoes = new Map<string, number>()
    const sent = new Map<string, number>()
    window.on('message', (message: { type: string; id?: string; data?: string }) => {
      if (message.type !== 'data' || message.id !== 'p0') return
      for (const [key, at] of sent) {
        if (!echoes.has(key) && message.data!.includes(key)) echoes.set(key, performance.now() - at)
      }
    })
    client.connectWindow(1, hostEnd)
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
    client.cutover(1, [])

    while (filled < PTYS) await sleep(50)
    await sleep(1_000)
    const after = await used()

    const startedAt = performance.now()
    let typed = 0
    while (performance.now() - startedAt < MODELS_RUN_MS) {
      // Every tenth key has a serialization behind it.
      const key = `${typed % 10 === 5 ? '!' : '<'}${typed++}>`
      sent.set(key, performance.now())
      window.postMessage(
        versioned({ type: 'write', id: 'p0', data: key, operator: true as boolean })
      )
      await sleep(40 + ((typed * 37) % 130))
    }
    await sleep(500)
    const endedAt = performance.now()
    window.close()
    await worker.terminate()

    const all = [...beats, endedAt]
    const gaps = all.slice(1).map((at, i) => at - all[i]!)
    const loaded = [...echoes].filter(([key]) => key.startsWith('!')).map(([, ms]) => ms)
    const plain = [...echoes].filter(([key]) => !key.startsWith('!')).map(([, ms]) => ms)
    const median = (values: number[]): number =>
      [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)]!
    console.log(
      `pty-host-load, ${PTYS} full models: ` +
        `${((after - before) / PTYS / 1024 / 1024).toFixed(1)} MB a PTY, ` +
        `longest heartbeat gap ${Math.max(...gaps).toFixed(0)} ms, ` +
        `worst event-loop delay ${Math.max(...delays)} ms, ` +
        `serialize ${Math.max(...serializations.map((x) => x.ms)).toFixed(0)} ms at worst ` +
        `(${serializations.length} of ${Math.max(...serializations.map((x) => x.chars))} chars), ` +
        `echo ${median(plain).toFixed(0)} ms at the median and ${Math.max(...plain).toFixed(0)} ms at worst, ` +
        `echo behind a serialization ${median(loaded).toFixed(0)} ms at the median ` +
        `and ${Math.max(...loaded).toFixed(0)} ms at worst`
    )
    expect(Math.max(...gaps)).toBeLessThan(HEARTBEAT_LIMIT_MS)
    expect([...echoes.keys()].sort()).toEqual([...sent.keys()].sort())
    expect(serializations.length).toBeGreaterThanOrEqual(loaded.length)
    expect(loaded.length).toBeGreaterThan(0)
    // AC-1's property on this route: a key with nothing in front of it never waits for the timer.
    expect(probes.filter((p) => !p.key.startsWith('!') && p.waited)).toEqual([])
  })
})
