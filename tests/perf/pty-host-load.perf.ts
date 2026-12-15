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
 */

import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { Worker } from 'node:worker_threads'
import { build } from 'esbuild'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createPtyHostClient } from '../../src/main/pty-host/client'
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

const FAKE_NODE_PTY = `
  export function spawn(_file, args) {
    let onData = () => {}
    if (args[0] === 'stream') {
      const chunk = 'x'.repeat(${CHUNK_BYTES - 2}) + '\\r\\n'
      setInterval(() => onData(chunk), ${CHUNK_EVERY_MS})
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

const WORKER = `
  import { parentPort } from 'node:worker_threads'
  import { runPtyHost } from './src/main/pty-host/entry'
  globalThis.report = (message) => parentPort.postMessage(message)
  runPtyHost({
    postMessage: (message) => {
      const probe = globalThis.probe
      if (probe && message.type === 'data' && message.data.includes(probe.key)) probe.left = true
      parentPort.postMessage(message)
    },
    onMessage: (listener) => void parentPort.on('message', listener)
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
})
