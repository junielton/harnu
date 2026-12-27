/**
 * Who holds a PTY, and what a keystroke lifts (spec 2026-12-09 typing path, S-5a, AC-29).
 *
 * The real host core and client over a port pair, with a data port to a stand-in window and a fake
 * node-pty that, like a real one, delivers nothing while it is paused.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

interface FakeProc {
  paused: boolean
  onData(cb: (data: string) => void): void
  onExit(): void
  write(data: string): void
  resize(): void
  kill(): void
  pause(): void
  resume(): void
  emit(data: string): void
}

const h = vi.hoisted(() => ({ spawned: [] as unknown[] }))

vi.mock('node-pty', () => ({
  spawn: () => {
    let data: (d: string) => void = () => {}
    const waiting: string[] = []
    const proc: FakeProc = {
      paused: false,
      onData: (cb) => void (data = cb),
      onExit: () => {},
      // The echo of a key: at once when the process is read, held while it is paused.
      write: (d) => void (proc.paused ? waiting.push(d) : data(d)),
      resize: () => {},
      kill: () => {},
      pause: () => void (proc.paused = true),
      resume: () => {
        proc.paused = false
        for (const held of waiting.splice(0)) data(held)
      },
      emit: (d) => data(d)
    }
    h.spawned.push(proc)
    return proc
  }
}))

import { createPtyHostClient } from '../src/main/pty-host/client'
import { createPtyHostCore } from '../src/main/pty-host/core'
import {
  createPortPair,
  versioned,
  type HostDataPort,
  type HostToMain,
  type MainToHost,
  type WindowToHost
} from '../src/main/pty-host/protocol'
import { ptyOutput } from './helpers/pty-output'
import { handWorkers } from './helpers/screen-worker'

const KIB = 1024
const MIB = 1024 * 1024
const WINDOW_OVER = 130

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date', 'performance'] })
})

afterEach(() => {
  vi.useRealTimers()
  h.spawned.length = 0
})

/** A PTY with a window linked to it, as after the activation of the data port. */
function linked(screenWorker?: ReturnType<typeof handWorkers>): {
  proc: FakeProc
  pty: ReturnType<ReturnType<typeof createPtyHostClient>['spawn']>
  heard: { data: string; fast: boolean }[]
  /** The window's own route: the pause the preload sends on its port. */
  linkFlow(paused: boolean): void
  linkKey(data: string): void
  /** From here on main's acknowledgements of its copy never arrive. */
  loseCopyAcks(): void
} {
  const pair = createPortPair()
  createPtyHostCore(pair.host, { screenWorker })
  let acksLost = false
  const client = createPtyHostClient({
    ...pair.main,
    postMessage: (message, transfer) => {
      if (!(acksLost && message.type === 'copyAck')) pair.main.postMessage(message, transfer)
    }
  })
  const heard: { data: string; fast: boolean }[] = []
  client.onOutput((_id, data, _seq, fast) => heard.push({ data, fast }))
  const pty = client.spawn('sh', [], { ptyId: 'p', cols: 80, rows: 24 })
  pty.onData(() => {})
  pty.start()

  let toHost: (message: unknown) => void = () => {}
  const port: HostDataPort = {
    postMessage: () => {},
    onMessage: (listener) => void (toHost = listener),
    close: () => {}
  }
  const say = (message: WindowToHost): void => toHost(versioned(message))
  client.connectWindow(1, port)
  say({ type: 'hello', link: 1 })
  client.cutover(1, [])
  return {
    proc: h.spawned[0] as FakeProc,
    pty,
    heard,
    loseCopyAcks: () => void (acksLost = true),
    linkFlow: (paused) => say({ type: 'flow', id: 'p', paused }),
    linkKey: (data) => say({ type: 'write', id: 'p', data, operator: true })
  }
}

describe('the holds of a PTY', () => {
  it('a keystroke resumes a pty paused by its renderer and its model', () => {
    const { proc, pty, heard, linkFlow } = linked()
    // The model falls behind for real: more than its mark is printed before it parses any.
    for (let i = 0; i < 80 && !proc.paused; i++) proc.emit('x'.repeat(64 * KIB))
    expect(proc.paused).toBe(true)
    pty.pause('renderer')
    linkFlow(true)

    heard.length = 0
    pty.write('k', true)
    expect(proc.paused).toBe(false)
    // The echo left at once, inside the window, not on the coalesce timer.
    expect(heard).toEqual([{ data: 'k', fast: true }])

    vi.advanceTimersByTime(WINDOW_OVER)
    expect(proc.paused).toBe(true)
    pty.resume('renderer')
    expect(proc.paused).toBe(true)
    linkFlow(false)
    expect(proc.paused).toBe(false)
  })

  it('lifts the pause of a key typed on the window’s own port too', () => {
    const { proc, heard, linkFlow, linkKey } = linked()
    linkFlow(true)
    expect(proc.paused).toBe(true)
    linkKey('k')
    expect(proc.paused).toBe(false)
    expect(heard).toEqual([{ data: 'k', fast: true }])
    vi.advanceTimersByTime(WINDOW_OVER)
    expect(proc.paused).toBe(true)
  })

  it('the model hold returns when the keystroke window ends', () => {
    // A worker that parses only what the test says it has: the backlog is the model's own.
    const workers = handWorkers()
    const { proc, pty, loseCopyAcks } = linked(workers)
    workers.last().ready()
    for (let i = 0; i < 80; i++) proc.emit('x'.repeat(64 * KIB))
    vi.advanceTimersByTime(16)
    expect(proc.paused).toBe(true)
    // Main's acknowledgement of its copy also re-reads the holds. With none arriving, only the end
    // of the window can put the model's hold back.
    loseCopyAcks()
    pty.write('k', true)
    expect(proc.paused).toBe(false)
    vi.advanceTimersByTime(WINDOW_OVER)
    expect(proc.paused).toBe(true)
    workers.last().ack()
    expect(proc.paused).toBe(false)
  })

  it('leaves it running after the window when the source let go meanwhile', () => {
    const { proc, pty } = linked()
    pty.pause('renderer')
    pty.write('k', true)
    pty.resume('renderer')
    vi.advanceTimersByTime(WINDOW_OVER)
    expect(proc.paused).toBe(false)
  })

  it("never lifts the hold of main's own model", () => {
    const { proc, pty, heard } = linked()
    pty.pause('mainModel')
    pty.pause('renderer')
    heard.length = 0
    pty.write('k', true)
    expect(proc.paused).toBe(true)
    expect(heard).toEqual([])
    pty.resume('mainModel')
    // Only the renderer's is left, and the window is still open.
    expect(proc.paused).toBe(false)
    expect(heard).toEqual([{ data: 'k', fast: true }])
  })

  it('yields the unacknowledged copy only up to 9 MiB', () => {
    const pair = createPortPair()
    // A model that has parsed each chunk at once: only the copy holds the process. A real one parses
    // these 9 MiB for up to 5 s on a CI runner, and what it parses does not matter here.
    const workers = handWorkers()
    createPtyHostCore(pair.host, { screenWorker: workers })
    let copied = 0
    pair.main.onMessage((message) => {
      const m = message as HostToMain
      if (m.type === 'data') copied = m.seq
    })
    const post = (message: MainToHost): void => pair.main.postMessage(versioned(message))
    post({ type: 'spawn', id: 'p', incarnation: 1, file: 'sh', args: [], options: {} })
    const proc = h.spawned[0] as FakeProc
    workers.last().ready()
    const flood = (): void => {
      for (let i = 0; i < 400 && !proc.paused; i++) {
        proc.emit(ptyOutput(64 * KIB))
        workers.last().ack()
      }
    }
    const key = { type: 'write', id: 'p', incarnation: 1, data: 'k', operator: true } as const
    flood()
    post(key)
    expect(proc.paused).toBe(false)
    flood()
    expect(proc.paused).toBe(true)
    vi.advanceTimersByTime(16)
    expect(copied).toBeGreaterThan(9 * MIB)
    expect(copied).toBeLessThanOrEqual(9 * MIB + 256 * KIB + 64 * KIB)
  })
})
