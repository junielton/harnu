/**
 * The echo fast path (spec 2026-12-09 typing path, S-2, AC-4).
 *
 * The first block drives `createPtyFlusher` alone on a fake clock. The second drives the real
 * `registerPtyHandlers` with only electron's `ipcMain` and `node-pty` stubbed, so it pins what
 * `pty:write` with and without the `operator` flag does to the `pty:data` that follows.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { promises as fs } from 'node:fs'
import * as path from 'node:path'
import { realTmpdir } from './helpers/tmp'
import { createFakeClock, type FakeClock } from './perf/support/fake-clock'
import { createPtyFlusher, type PtyFlusher } from '../src/main/pty-flush'

const KIB = 1024

interface Send {
  id: string
  data: string
  seqEnd: number
  fast: boolean
  at: number
}

let clock: FakeClock
let sends: Send[]
let flusher: PtyFlusher

function newFlusher(): void {
  clock = createFakeClock()
  sends = []
  flusher = createPtyFlusher({
    now: clock.now,
    setTimer: clock.setTimer,
    clearTimer: clock.clearTimer,
    onFlush: (id, data, seqEnd, fast) =>
      void sends.push({ id, data, seqEnd, fast: fast === true, at: clock.now() })
  })
}

/** The operator types into `id` now. */
const key = (id = 'a'): void => flusher.noteInput(id, clock.now())

/** Whether a chunk pushed now leaves inside the push. */
function leavesAtOnce(id = 'a'): boolean {
  const before = sends.length
  flusher.push(id, '.')
  const sent = sends.length > before
  // Drain it, so the next probe starts with nothing pending.
  if (!sent) clock.advance(0)
  return sent
}

describe('the keystroke window', () => {
  beforeEach(newFlusher)

  it('output inside the keystroke window skips the coalesce', () => {
    key()
    flusher.push('a', 'é')
    expect(sends).toEqual([{ id: 'a', data: 'é', seqEnd: 2, fast: true, at: 0 }])
    expect(clock.pending()).toBe(0)
  })

  it('without a key, output waits for the coalesce', () => {
    flusher.push('a', 'held')
    expect(sends).toEqual([])
    clock.advance(16)
    expect(sends).toEqual([{ id: 'a', data: 'held', seqEnd: 4, fast: false, at: 16 }])
  })

  it('sends the pending bytes first, in order, with the chunk, and disarms their timer', () => {
    flusher.push('a', 'old ')
    clock.advance(5)
    key()
    flusher.push('a', 'new')
    expect(sends).toEqual([{ id: 'a', data: 'old new', seqEnd: 7, fast: true, at: 5 }])
    expect(clock.pending()).toBe(0)
    clock.advance(16)
    expect(sends).toHaveLength(1)
  })

  it('closes 100 ms after the key', () => {
    key()
    clock.advance(99)
    expect(leavesAtOnce()).toBe(true)
    clock.advance(1)
    expect(leavesAtOnce()).toBe(false)
  })

  it('a key in the second half of the window extends it, to 100 ms after that key', () => {
    key()
    clock.advance(50)
    key()
    clock.advance(99)
    expect(leavesAtOnce()).toBe(true)
    clock.advance(1)
    expect(leavesAtOnce()).toBe(false)
  })

  it('a key in the first half does not extend the window', () => {
    key()
    clock.advance(49)
    key()
    clock.advance(51)
    expect(leavesAtOnce()).toBe(false)
  })

  it('extends once only, so no window lasts past 200 ms', () => {
    key()
    clock.advance(99)
    key() // extends to 199
    clock.advance(60)
    key() // second half of the extended window: no second extension
    clock.advance(39)
    expect(leavesAtOnce()).toBe(true)
    clock.advance(1)
    expect(leavesAtOnce()).toBe(false)
  })

  it('a key after the window closed opens a new one', () => {
    key()
    clock.advance(100)
    key()
    expect(leavesAtOnce()).toBe(true)
  })

  it('opens the window of its own PTY only', () => {
    key('a')
    expect(leavesAtOnce('b')).toBe(false)
  })

  it('cuts at a code point boundary under 32 KiB and leaves the rest for the coalesce', () => {
    key()
    // 1 + 2n bytes: the last `é` under the limit ends at 32 767.
    const data = `a${'é'.repeat(20_000)}`
    flusher.push('a', data)
    expect(sends).toHaveLength(1)
    expect(Buffer.byteLength(sends[0].data)).toBe(32 * KIB - 1)
    expect(sends[0].seqEnd).toBe(32 * KIB - 1)
    clock.advance(16)
    expect(sends).toHaveLength(2)
    expect(sends[1].fast).toBe(false)
    expect(sends[0].data + sends[1].data).toBe(data)
    expect(sends[1].seqEnd).toBe(Buffer.byteLength(data))
  })

  it('never splits a surrogate pair at the cut', () => {
    key()
    // 2 + 4n bytes: the last emoji under the limit ends at 32 766.
    const data = `ab${'😀'.repeat(10_000)}`
    flusher.push('a', data)
    expect(Buffer.byteLength(sends[0].data)).toBe(32 * KIB - 2)
    expect(sends[0].data.isWellFormed()).toBe(true)
    clock.advance(16)
    expect(sends[1].data.isWellFormed()).toBe(true)
    expect(sends[0].data + sends[1].data).toBe(data)
  })

  it('still sends a 256 KB burst at once, after the fast head', () => {
    key()
    flusher.push('a', 'x'.repeat(320 * KIB))
    expect(sends.map((s) => [s.data.length, s.fast])).toEqual([
      [32 * KIB, true],
      [288 * KIB, false]
    ])
    expect(clock.pending()).toBe(0)
  })

  it('drop forgets the window with the PTY', () => {
    key()
    flusher.drop('a')
    expect(leavesAtOnce()).toBe(false)
  })
})

describe('the fast path limits', () => {
  beforeEach(newFlusher)

  const fastSends = (): Send[] => sends.filter((s) => s.fast)
  const fastBytes = (): number => fastSends().reduce((t, s) => t + Buffer.byteLength(s.data), 0)

  it('a flood or a held key stays within the window limits', () => {
    // A flood of large chunks meets the byte limit: 8 sends of 4 KiB, then the coalesce.
    key()
    for (let i = 0; i < 100; i++) flusher.push('a', 'x'.repeat(4 * KIB))
    expect(fastBytes()).toBe(32 * KIB)
    expect(fastSends()).toHaveLength(8)
    clock.advance(200)

    // A flood of small chunks meets the send limit: 16 sends, then one coalesced send.
    sends.length = 0
    key()
    for (let i = 0; i < 100; i++) flusher.push('a', 'y')
    expect(fastSends()).toHaveLength(16)
    expect(sends).toHaveLength(16)
    clock.advance(16)
    expect(sends).toHaveLength(17)
    expect(sends[16]).toMatchObject({ data: 'y'.repeat(84), fast: false })
  })

  it('the limits are of the window, so an extension does not renew them', () => {
    key()
    for (let i = 0; i < 10; i++) flusher.push('a', 'y')
    clock.advance(60)
    key() // extends the same window
    for (let i = 0; i < 10; i++) flusher.push('a', 'y')
    expect(fastSends()).toHaveLength(16)
  })

  it('a held key opens at most 10 windows a second', () => {
    // Whatever the key repeat rate, a program printing every millisecond gets at most 10 windows of
    // 16 sends in any second.
    for (const repeat of [1, 30, 50, 99, 100, 101]) {
      newFlusher()
      for (let t = 0; t < 3000; t++) {
        if (t % repeat === 0) key()
        flusher.push('a', 'z')
        clock.advance(1)
      }
      const at = fastSends().map((s) => s.at)
      expect(at.length, `repeat ${repeat} ms`).toBeGreaterThan(0)
      for (let from = 0; from <= 2000; from += 10) {
        const inSecond = at.filter((x) => x >= from && x < from + 1000).length
        expect(inSecond, `repeat ${repeat} ms, second from ${from}`).toBeLessThanOrEqual(10 * 16)
      }
    }
  })
})

const h = vi.hoisted(() => ({
  userDataDir: '',
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
  listeners: new Map<string, (...args: unknown[]) => void>(),
  procs: [] as unknown[],
  sent: [] as Array<{ channel: string; payload: Record<string, unknown> }>,
  /** Everything main posted to the PTY host, in order. */
  posted: [] as Array<{ type: string; data?: string; operator?: boolean }>
}))

vi.mock('../src/main/pty-host/protocol', async (importOriginal) => {
  const real = await importOriginal<typeof import('../src/main/pty-host/protocol')>()
  return {
    ...real,
    createPortPair: (schedule?: (deliver: () => void) => void) => {
      const pair = real.createPortPair(schedule)
      const post = pair.main.postMessage
      pair.main.postMessage = (message) => {
        h.posted.push(message as (typeof h.posted)[number])
        post(message)
      }
      return pair
    }
  }
})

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
    const proc = {
      pid: 4242,
      onData: (cb: (d: string) => void): void => void dataCbs.push(cb),
      onExit: (): void => {},
      write: (): void => {},
      resize: (): void => {},
      kill: (): void => {},
      pause: (): void => {},
      resume: (): void => {},
      emitData: (d: string): void => dataCbs.forEach((cb) => cb(d))
    }
    h.procs.push(proc)
    return proc
  }
}))

describe('pty:write, the operator flag', () => {
  let cwd: string
  let pty: typeof import('../src/main/pty')

  beforeAll(async () => {
    h.userDataDir = await fs.mkdtemp(path.join(realTmpdir(), 'harnu-pty-echo-ud-'))
    cwd = await fs.mkdtemp(path.join(realTmpdir(), 'harnu-pty-echo-cwd-'))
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

  beforeEach(() => {
    h.sent.length = 0
    h.posted.length = 0
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  async function open(): Promise<{ id: string; emit: (d: string) => void }> {
    const id = (await h.handlers.get('pty:create')!(
      {},
      { kind: 'shell', cmd: '/bin/sh', cwd, cols: 80, rows: 24 }
    )) as string
    const proc = h.procs[h.procs.length - 1] as { emitData: (d: string) => void }
    return { id, emit: (d) => proc.emitData(d) }
  }

  const dataFor = (id: string): Array<Record<string, unknown>> =>
    h.sent.filter((e) => e.channel === 'pty:data' && e.payload.id === id).map((e) => e.payload)

  it('an operator key sends the echo at once, marked fast', async () => {
    const { id, emit } = await open()
    h.listeners.get('pty:write')!({}, id, 'a', true)
    emit('a')
    expect(dataFor(id)).toEqual([{ id, data: 'a', seq: 1, prev: 0, fast: true }])
  })

  it('a write without the flag opens no window', async () => {
    const { id, emit } = await open()
    h.listeners.get('pty:write')!({}, id, 'a')
    emit('a')
    expect(dataFor(id)).toEqual([])
    vi.advanceTimersByTime(16)
    expect(dataFor(id)).toEqual([{ id, data: 'a', seq: 1, prev: 0 }])
    expect(dataFor(id)[0]).not.toHaveProperty('fast')
  })
  it('only a write the operator typed reaches the host marked as theirs', async () => {
    const { id } = await open()
    const write = h.listeners.get('pty:write')!
    write({}, id, 'typed', true)
    write({}, id, 'pasted by the app')
    write({}, id, 'a truthy value is not the flag', 'yes')
    await h.handlers.get('pty:create')!(
      {},
      {
        kind: 'shell',
        cmd: '/bin/sh',
        cwd,
        cols: 80,
        rows: 24,
        terminal: { terminalId: 'h-agent-write', folder: cwd }
      }
    )
    expect(pty.writeTerminalPty('h-agent-write', 'sent by an agent')).toBe(true)

    expect(h.posted.filter((m) => m.type === 'write').map((m) => [m.data, m.operator])).toEqual([
      ['typed', true],
      ['pasted by the app', false],
      ['a truthy value is not the flag', false],
      ['sent by an agent', false]
    ])
  })
})
