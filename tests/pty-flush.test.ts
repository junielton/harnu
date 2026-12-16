/**
 * PTY output coalescing (spec 2026-12-09 typing path, S-1).
 *
 * The first block drives the real `registerPtyHandlers` with only electron's `ipcMain` and
 * `node-pty` stubbed. It pins what a consumer of `pty.ts` sees, so it holds across the move of the
 * coalesce code into `src/main/pty-flush.ts`. The second block drives `createPtyFlusher` alone, on
 * a fake clock.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { promises as fs } from 'node:fs'
import * as path from 'node:path'
import { realTmpdir } from './helpers/tmp'
import { createFakeClock, type FakeClock } from './perf/support/fake-clock'
import { createPtyFlusher, type PtyFlusher } from '../src/main/pty-flush'

interface FakeProc {
  emitData: (d: string) => void
  emitExit: (code: number) => void
}

const h = vi.hoisted(() => ({
  userDataDir: '',
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
  listeners: new Map<string, (...args: unknown[]) => void>(),
  procs: [] as unknown[],
  sent: [] as Array<{ channel: string; payload: Record<string, unknown> }>
}))

vi.mock('electron', () => ({
  app: {
    isPackaged: false,
    getPath: (): string => h.userDataDir,
    getAppPath: (): string => h.userDataDir
  },
  dialog: {},
  shell: {},
  BrowserWindow: class {},
  ipcMain: {
    handle: (channel: string, fn: (...args: unknown[]) => unknown): void => {
      h.handlers.set(channel, fn)
    },
    on: (channel: string, fn: (...args: unknown[]) => void): void => {
      h.listeners.set(channel, fn)
    }
  }
}))

vi.mock('node-pty', () => ({
  spawn: (): unknown => {
    const dataCbs: Array<(d: string) => void> = []
    const exitCbs: Array<(e: { exitCode: number }) => void> = []
    const proc = {
      pid: 4242,
      onData: (cb: (d: string) => void): void => void dataCbs.push(cb),
      onExit: (cb: (e: { exitCode: number }) => void): void => void exitCbs.push(cb),
      write: (): void => {},
      resize: (): void => {},
      kill: (): void => {},
      pause: (): void => {},
      resume: (): void => {},
      emitData: (d: string): void => dataCbs.forEach((cb) => cb(d)),
      emitExit: (code: number): void => exitCbs.forEach((cb) => cb({ exitCode: code }))
    }
    h.procs.push(proc)
    return proc
  }
}))

let cwd: string
let pty: typeof import('../src/main/pty')

beforeAll(async () => {
  h.userDataDir = await fs.mkdtemp(path.join(realTmpdir(), 'harnu-pty-flush-ud-'))
  cwd = await fs.mkdtemp(path.join(realTmpdir(), 'harnu-pty-flush-cwd-'))
  pty = await import('../src/main/pty')
  pty.registerPtyHandlers(
    () =>
      ({
        webContents: {
          send: (channel: string, payload: Record<string, unknown>): void =>
            void h.sent.push({ channel, payload })
        }
      }) as never
  )
})

afterAll(() => {
  pty.stopHibernationSweep()
})

async function open(): Promise<{ id: string; proc: FakeProc }> {
  const create = h.handlers.get('pty:create')!
  const id = (await create(
    {},
    { kind: 'shell', cmd: '/bin/sh', cwd, cols: 80, rows: 24 }
  )) as string
  return { id, proc: h.procs[h.procs.length - 1] as FakeProc }
}

const dataFor = (id: string): Array<Record<string, unknown>> =>
  h.sent.filter((e) => e.channel === 'pty:data' && e.payload.id === id).map((e) => e.payload)

const channelsFor = (id: string): string[] =>
  h.sent.filter((e) => e.payload.id === id).map((e) => e.channel)

describe('pty.ts output coalescing, as the renderer sees it', () => {
  beforeEach(() => {
    h.sent.length = 0
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('holds output for 16 ms and sends it as one chunk, tagged with its end offset', async () => {
    const { id, proc } = await open()
    proc.emitData('a')
    proc.emitData('é')
    vi.advanceTimersByTime(15)
    expect(dataFor(id)).toEqual([])
    vi.advanceTimersByTime(1)
    expect(dataFor(id)).toEqual([{ id, data: 'aé', seq: 3, prev: 0 }])
  })

  it('sends at once when 256 KB is pending, without a second send from the timer', async () => {
    const { id, proc } = await open()
    proc.emitData('y')
    proc.emitData('x'.repeat(256 * 1024 - 1))
    expect(dataFor(id)).toHaveLength(1)
    expect(dataFor(id)[0].seq).toBe(256 * 1024)
    vi.advanceTimersByTime(16)
    expect(dataFor(id)).toHaveLength(1)
  })

  it('a replay taken with a pending timer sends the pending bytes first', async () => {
    const { id, proc } = await open()
    proc.emitData('hello')
    const snapshot = await h.handlers.get('pty:replay')!({}, id)
    expect(dataFor(id)).toEqual([{ id, data: 'hello', seq: 5, prev: 0 }])
    expect(snapshot).toEqual({ data: 'hello', seq: 5 })
    vi.advanceTimersByTime(16)
    expect(dataFor(id)).toHaveLength(1)
  })

  it('an exit taken with a pending timer sends the pending bytes before the exit', async () => {
    const { id, proc } = await open()
    proc.emitData('bye')
    proc.emitExit(0)
    expect(channelsFor(id)).toEqual(['pty:data', 'pty:exit'])
    vi.advanceTimersByTime(16)
    expect(channelsFor(id)).toEqual(['pty:data', 'pty:exit'])
  })

  // S-3a's deliberate deviation: a destroy no longer drains first, so what the host had not sent
  // yet (one coalesce window) is dropped with the stream.
  it('a destroy drops what is still pending and sends nothing later', async () => {
    const { id, proc } = await open()
    proc.emitData('sent')
    vi.advanceTimersByTime(16)
    proc.emitData('last')
    h.listeners.get('pty:destroy')!({}, id)
    proc.emitData('after the destroy')
    vi.advanceTimersByTime(32)
    expect(dataFor(id)).toEqual([{ id, data: 'sent', seq: 4, prev: 0 }])
  })
})

describe('createPtyFlusher', () => {
  let clock: FakeClock
  let flushed: Array<{ id: string; data: string; seqEnd: number }>
  let flusher: PtyFlusher

  beforeEach(() => {
    clock = createFakeClock()
    flushed = []
    flusher = createPtyFlusher({
      now: clock.now,
      setTimer: clock.setTimer,
      clearTimer: clock.clearTimer,
      onFlush: (id, data, seqEnd) => void flushed.push({ id, data, seqEnd })
    })
  })

  it('coalesces each PTY on its own 16 ms timer and counts its offsets in UTF-8 bytes', () => {
    flusher.push('a', 'one')
    clock.advance(10)
    flusher.push('a', 'é')
    flusher.push('b', 'two')
    clock.advance(6)
    expect(flushed).toEqual([{ id: 'a', data: 'oneé', seqEnd: 5 }])
    clock.advance(10)
    expect(flushed[1]).toEqual({ id: 'b', data: 'two', seqEnd: 3 })
    flusher.push('a', 'more')
    clock.advance(16)
    expect(flushed[2]).toEqual({ id: 'a', data: 'more', seqEnd: 9 })
  })

  it('sends a 256 KB burst at once and leaves no timer behind', () => {
    flusher.push('a', 'x'.repeat(256 * 1024 - 1))
    expect(flushed).toEqual([])
    flusher.push('a', 'y')
    expect(flushed.map((f) => f.seqEnd)).toEqual([256 * 1024])
    expect(clock.pending()).toBe(0)
  })

  it('flush sends the pending bytes now and does nothing when there are none', () => {
    flusher.push('a', 'pending')
    flusher.flush('a')
    flusher.flush('a')
    flusher.flush('unknown')
    expect(flushed).toEqual([{ id: 'a', data: 'pending', seqEnd: 7 }])
    expect(clock.pending()).toBe(0)
  })

  it('inject puts the bytes of main into the stream after what is pending', () => {
    flusher.push('a', 'out')
    flusher.inject('a', 'note')
    expect(flushed).toEqual([
      { id: 'a', data: 'out', seqEnd: 3 },
      { id: 'a', data: 'note', seqEnd: 7 }
    ])
    expect(clock.pending()).toBe(0)
  })

  it('drop forgets a PTY without sending what was pending', () => {
    flusher.push('a', 'gone')
    flusher.drop('a')
    clock.advance(16)
    expect(flushed).toEqual([])
    expect(clock.pending()).toBe(0)
  })

  it('noteInput opens a window and sends nothing by itself', () => {
    flusher.push('a', 'held')
    flusher.noteInput('a', clock.now())
    expect(flusher.windowOpen('a', clock.now())).toBe(true)
    expect(flushed).toEqual([])
    clock.advance(16)
    expect(flushed).toEqual([{ id: 'a', data: 'held', seqEnd: 4 }])
  })
})
