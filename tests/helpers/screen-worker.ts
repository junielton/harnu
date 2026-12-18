/**
 * The model workers a PTY host core test gives the core (spec 2026-12-09 typing path, S-5a2).
 *
 * {@link buildScreenWorker} bundles the real worker entry with esbuild and starts real
 * `worker_threads` Workers, with faults a test can inject into the terminal library inside them.
 * {@link handWorkers} is a worker the test drives by hand, message by message, for the supervision
 * rules that depend on the clock.
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { Worker } from 'node:worker_threads'
import { build } from 'esbuild'
import { realTmpdir } from './tmp'

/** Slots of a worker's control words. */
const HOLD = 0
const HELD = 1
const CRASH = 2
const SERIALIZE_THROWS = 3

/** Written into a chunk, the worker throws once its flag is armed. */
export const CRASH_MARK = '<<crash>>'
/** Written into a chunk, the terminal refuses it by throwing. */
export const THROW_MARK = '<<throw>>'

const ENTRY = `
  import { workerData } from 'node:worker_threads'
  import { Terminal } from '@xterm/headless'
  import { SerializeAddon } from '@xterm/addon-serialize'
  import './src/main/pty-host/screen-worker'

  const control = new Int32Array(workerData.control)
  const write = Terminal.prototype.write
  Terminal.prototype.write = function (data, done) {
    if (Atomics.load(control, ${HOLD}) === 1) {
      Atomics.add(control, ${HELD}, 1)
      while (Atomics.load(control, ${HOLD}) === 1) Atomics.wait(control, ${HOLD}, 1, 20)
    }
    if (typeof data === 'string') {
      if (data.includes(${JSON.stringify(THROW_MARK)})) throw new Error('injected write failure')
      if (data.includes(${JSON.stringify(CRASH_MARK)}) && Atomics.compareExchange(control, ${CRASH}, 1, 0) === 1) {
        setImmediate(() => { throw new Error('injected crash') })
      }
    }
    return write.call(this, data, done)
  }
  const serialize = SerializeAddon.prototype.serialize
  SerializeAddon.prototype.serialize = function (...args) {
    if (Atomics.compareExchange(control, ${SERIALIZE_THROWS}, 1, 0) === 1) {
      throw new Error('injected serialize failure')
    }
    return serialize.apply(this, args)
  }
`

/** One real worker the core started, and what the test can do to it. */
export interface Started {
  worker: Worker
  /** What it has said, in order. */
  said: { type: string; [key: string]: unknown }[]
  /** While held it parses nothing and says nothing. */
  hold(): void
  release(): void
  /** How many writes have reached the hold: above zero, the worker is stuck in one. */
  held(): number
  /** The next chunk holding {@link CRASH_MARK} ends it. */
  armCrash(): void
  /** The next serialization throws. */
  armSerializeFailure(): void
}

export interface RealWorkers {
  path: string
  start(): Worker
  /** Every worker started, oldest first. */
  started: Started[]
  /** Called with each worker as it starts, before the core sends it anything. */
  onStart?: (started: Started) => void
}

export async function buildScreenWorker(): Promise<{
  workers(): RealWorkers
  cleanup(): Promise<void>
}> {
  const dir = mkdtempSync(join(realTmpdir(), 'harnu-screen-worker-'))
  const file = join(dir, 'screen-worker.cjs')
  await build({
    stdin: { contents: ENTRY, resolveDir: join(__dirname, '..', '..'), loader: 'ts' },
    outfile: file,
    bundle: true,
    platform: 'node',
    format: 'cjs',
    logLevel: 'silent'
  })
  const all: Worker[] = []
  return {
    workers() {
      const factory: RealWorkers = {
        path: file,
        started: [],
        start() {
          const control = new Int32Array(new SharedArrayBuffer(16))
          const worker = new Worker(file, { workerData: { control: control.buffer } })
          all.push(worker)
          const started: Started = {
            worker,
            said: [],
            hold: () => void Atomics.store(control, HOLD, 1),
            release() {
              Atomics.store(control, HOLD, 0)
              Atomics.notify(control, HOLD)
            },
            held: () => Atomics.load(control, HELD),
            armCrash: () => void Atomics.store(control, CRASH, 1),
            armSerializeFailure: () => void Atomics.store(control, SERIALIZE_THROWS, 1)
          }
          worker.on('message', (message) => started.said.push(message))
          factory.started.push(started)
          factory.onStart?.(started)
          return worker
        }
      }
      return factory
    },
    async cleanup() {
      await Promise.all(all.map((worker) => worker.terminate()))
      rmSync(dir, { recursive: true, force: true })
    }
  }
}

/** A worker the test is: it records what the core posts and says what the test makes it say. */
export interface HandWorker {
  posted: { type: string; [key: string]: unknown }[]
  terminated: boolean
  postMessage(message: unknown): void
  on(event: 'message' | 'error' | 'exit', listener: (value: never) => void): void
  terminate(): void
  say(message: object): void
  ready(): void
  /** Acknowledges the writes not yet acknowledged, oldest first: all of them, or `count`. */
  ack(count?: number): void
  /** The thread ends. */
  die(): void
  /** The thread throws: `error`, then `exit`. */
  fail(): void
}

function handWorker(): HandWorker {
  const listeners: Record<string, ((value: never) => void)[]> = {}
  const emit = (event: string, value: unknown): void => {
    for (const listener of listeners[event] ?? []) listener(value as never)
  }
  let acked = 0
  const hand: HandWorker = {
    posted: [],
    terminated: false,
    postMessage: (message) => void hand.posted.push(message as HandWorker['posted'][number]),
    on: (event, listener) => void (listeners[event] ??= []).push(listener),
    terminate: () => void (hand.terminated = true),
    say: (message) => emit('message', message),
    ready: () => emit('message', { type: 'ready' }),
    ack(count = Infinity) {
      const writes = hand.posted.filter((m) => m.type === 'write')
      for (; acked < writes.length && count > 0; acked++, count--) {
        const { model, n } = writes[acked]!
        emit('message', { type: 'parsed', model, n, replies: [] })
      }
    },
    die: () => emit('exit', 1),
    fail() {
      emit('error', new Error('injected'))
      emit('exit', 1)
    }
  }
  return hand
}

export interface HandWorkers {
  path: string
  start(): HandWorker
  started: HandWorker[]
  /** The newest one. */
  last(): HandWorker
  /** While set, `start` throws as a constructor can. */
  broken: boolean
}

export function handWorkers(): HandWorkers {
  const factory: HandWorkers = {
    path: '/app/out/main/screen-worker.js',
    started: [],
    broken: false,
    start() {
      if (factory.broken) throw new Error('injected constructor failure')
      const hand = handWorker()
      factory.started.push(hand)
      return hand
    },
    last: () => factory.started[factory.started.length - 1]!
  }
  return factory
}
