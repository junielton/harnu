/**
 * T545 D7 (perf follow-up to #563): message-tool sessions' screen models live in a worker thread. These
 * tests run the worker's side (`createScreenHost`) behind a fake worker that delivers messages on later
 * turns of the loop, as a real port does, and check main's side (`createSessionScreens`): a read covers
 * every byte written before it, the backlog pauses and resumes the PTY, and a worker that is gone makes
 * every read stale (so the notice guard pastes nothing) and releases any pause.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  createScreenHost,
  type FromScreenHost,
  type ToScreenHost
} from '../src/main/session-screen-host'
import {
  READ_TIMEOUT_MS,
  WORKER_STALL_MS,
  createSessionScreens,
  type ScreenWorker
} from '../src/main/session-screens'
import { BACKLOG_HIGH_BYTES } from '../src/main/terminal-screen'

/** A worker whose messages cross on later turns of the loop, both ways, in order. */
function fakeWorker() {
  const handlers: Record<string, ((arg: never) => void)[]> = { message: [], error: [], exit: [] }
  const emit = (ev: string, arg: unknown): void => handlers[ev]!.forEach((fn) => fn(arg as never))
  let hold = false
  const held: ToScreenHost[] = []
  const host = createScreenHost((msg: FromScreenHost) => setImmediate(() => emit('message', msg)))
  const w = {
    posted: [] as ToScreenHost[],
    /** Stop handing messages to the host (a worker busy elsewhere) until `release`. */
    hold: () => void (hold = true),
    release: () => {
      hold = false
      held.splice(0).forEach((m) => host.receive(m))
    },
    fail: () => emit('error', new Error('boom')),
    terminated: false,
    worker: {
      postMessage: (msg: ToScreenHost) => {
        w.posted.push(msg)
        setImmediate(() => (hold ? held.push(msg) : host.receive(msg)))
      },
      on: (ev: string, fn: (arg: never) => void) => void handlers[ev]!.push(fn),
      terminate: () => {
        w.terminated = true
      }
    } as unknown as ScreenWorker
  }
  return w
}

const ALT = '\x1b[?1049h\x1b[H'

describe('session screens in a worker', () => {
  it('a read shows every byte written before it', async () => {
    const f = fakeWorker()
    const screens = createSessionScreens(() => f.worker)
    const s = screens.open('pty-1', 40, 5, () => {})
    s.write(`${ALT}hello`)
    s.write(' world')
    const r = await s.read()
    expect(r.stale).toBe(false)
    expect(r.snapshot.altScreen).toBe(true)
    expect(r.snapshot.rows[0]).toBe('hello world')
    expect(r.snapshot.cursor).toEqual({ row: 0, col: 11 })
  })

  it('output written while a read is in flight makes it ask again, so the answer is current', async () => {
    const f = fakeWorker()
    const screens = createSessionScreens(() => f.worker)
    const s = screens.open('pty-1', 40, 5, () => {})
    s.write(`${ALT}first`)
    const pending = s.read()
    s.write(' second')
    const r = await pending
    expect(r.stale).toBe(false)
    expect(r.snapshot.rows[0]).toBe('first second')
    expect(f.posted.filter((m) => m.t === 'snap').length).toBe(2)
  })

  it('a resize reaches the model in order with the writes', async () => {
    const f = fakeWorker()
    const s = createSessionScreens(() => f.worker).open('pty-1', 40, 5, () => {})
    s.write(ALT)
    s.resize(20, 3)
    s.write('x')
    expect((await s.read()).snapshot.rows).toHaveLength(3)
  })

  it('pauses the PTY past 4 MB unparsed and resumes once the worker catches up', async () => {
    const f = fakeWorker()
    const events: boolean[] = []
    const s = createSessionScreens(() => f.worker).open('pty-1', 80, 24, (over) =>
      events.push(over)
    )
    f.hold()
    const chunk = 'a'.repeat(256 * 1024)
    for (let i = 0; i * chunk.length <= BACKLOG_HIGH_BYTES; i++) s.write(chunk)
    expect(events).toEqual([true])
    expect(s.backlogBytes).toBeGreaterThan(BACKLOG_HIGH_BYTES)
    f.release()
    // The worker parses the 4 MB first: wait on time, not on a count of loop turns (a slow runner
    // needs many more of them).
    const end = Date.now() + 20_000
    while (events.length < 2 && Date.now() < end) await new Promise((r) => setTimeout(r, 10))
    expect(events).toEqual([true, false])
  })

  it('a worker that fails makes every read stale and releases a pause it held', async () => {
    const f = fakeWorker()
    const events: boolean[] = []
    const s = createSessionScreens(() => f.worker).open('pty-1', 80, 24, (over) =>
      events.push(over)
    )
    f.hold()
    s.write('a'.repeat(BACKLOG_HIGH_BYTES + 1))
    const pending = s.read()
    f.fail()
    expect(events).toEqual([true, false])
    expect((await pending).stale).toBe(true)
    expect((await s.read()).stale).toBe(true)
  })

  it('a worker that cannot start leaves the screen stale, never throwing', async () => {
    const screens = createSessionScreens(() => {
      throw new Error('no worker file')
    })
    const s = screens.open('pty-1', 80, 24, () => {})
    s.write('x')
    expect((await s.read()).stale).toBe(true)
  })

  it('a new session after a failure gets a new worker; the broken one stays stale', async () => {
    const workers = [fakeWorker(), fakeWorker()]
    let n = 0
    const screens = createSessionScreens(() => workers[n++]!.worker)
    const a = screens.open('pty-a', 20, 3, () => {})
    workers[0]!.fail()
    const b = screens.open('pty-b', 20, 3, () => {})
    b.write(`${ALT}ok`)
    expect((await a.read()).stale).toBe(true)
    expect((await b.read()).snapshot.rows[0]).toBe('ok')
  })

  it('disposing closes the model in the worker and releases a pause', async () => {
    const f = fakeWorker()
    const events: boolean[] = []
    const s = createSessionScreens(() => f.worker).open('pty-1', 80, 24, (over) =>
      events.push(over)
    )
    f.hold()
    s.write('a'.repeat(BACKLOG_HIGH_BYTES + 1))
    s.dispose()
    expect(events).toEqual([true, false])
    expect(f.posted.at(-1)).toEqual({ t: 'close', id: 'pty-1' })
    expect((await s.read()).stale).toBe(true)
  })

  it('close stops the worker', () => {
    const f = fakeWorker()
    const screens = createSessionScreens(() => f.worker)
    screens.open('pty-1', 80, 24, () => {})
    screens.close()
    expect(f.terminated).toBe(true)
  })

  describe('a worker that is alive but never answers', () => {
    afterEach(() => void vi.useRealTimers())

    function silentWorker() {
      const w = {
        posted: [] as ToScreenHost[],
        terminated: false,
        worker: {
          postMessage: (msg: ToScreenHost) => void w.posted.push(msg),
          on: () => {},
          terminate: () => {
            w.terminated = true
          }
        } as unknown as ScreenWorker
      }
      return w
    }

    it('a read settles stale on its own after the read timeout', async () => {
      vi.useFakeTimers()
      const f = silentWorker()
      const s = createSessionScreens(() => f.worker).open('pty-1', 80, 24, () => {})
      let done: { stale: boolean } | null = null
      void s.read().then((r) => (done = r))
      await vi.advanceTimersByTimeAsync(READ_TIMEOUT_MS - 1)
      expect(done).toBeNull()
      await vi.advanceTimersByTimeAsync(1)
      expect(done).toEqual(expect.objectContaining({ stale: true }))
    })

    it('the watchdog stops it, releases the PTY pause, and the next session gets a new worker', async () => {
      vi.useFakeTimers()
      const silent = silentWorker()
      const healthy = fakeWorker()
      const spawned = [silent.worker, healthy.worker]
      const screens = createSessionScreens(() => spawned.shift()!)
      const events: boolean[] = []
      const s = screens.open('pty-1', 80, 24, (over) => events.push(over))
      s.write('a'.repeat(BACKLOG_HIGH_BYTES + 1))
      expect(events).toEqual([true])
      await vi.advanceTimersByTimeAsync(WORKER_STALL_MS - 1000)
      expect(silent.terminated).toBe(false)
      await vi.advanceTimersByTimeAsync(2000)
      expect(silent.terminated).toBe(true)
      expect(events).toEqual([true, false])
      expect(s.backlogBytes).toBe(0)
      const r = s.read()
      await vi.advanceTimersByTimeAsync(0)
      expect((await r).stale).toBe(true)
      vi.useRealTimers()
      const b = screens.open('pty-2', 20, 3, () => {})
      b.write(`${ALT}ok`)
      expect((await b.read()).snapshot.rows[0]).toBe('ok')
      screens.close()
    })

    it('an idle worker with nothing outstanding is left alone', async () => {
      vi.useFakeTimers()
      const f = silentWorker()
      createSessionScreens(() => f.worker).open('pty-1', 80, 24, () => {})
      await vi.advanceTimersByTimeAsync(WORKER_STALL_MS * 3)
      expect(f.terminated).toBe(false)
    })
  })
})
