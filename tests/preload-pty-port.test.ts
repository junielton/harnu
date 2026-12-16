// @vitest-environment jsdom
/**
 * The preload's side of the PTY data port (spec 2026-12-09 typing path, S-4a): what it holds, what
 * it delivers and in which order, on the port and on the IPC route behind it. The state machine
 * (`src/preload/pty-link.ts`) is driven over a hand-made port; the exit cache and the park signal
 * are read from the real preload over a faked electron bridge.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Api } from '../src/preload'
import { createPreloadLink, type PreloadPort } from '../src/preload/pty-link'
import { PTY_HOST_PROTOCOL_VERSION } from '../src/main/pty-host/protocol'

const bridge = vi.hoisted(() => {
  const listeners = new Map<string, Set<(event: unknown, payload: unknown) => void>>()
  return {
    listeners,
    invoke: vi.fn(),
    send: vi.fn(),
    emit(channel: string, payload: unknown): void {
      for (const cb of listeners.get(channel) ?? []) cb({}, payload)
    }
  }
})

vi.mock('electron', () => ({
  contextBridge: { exposeInMainWorld: () => {} },
  ipcRenderer: {
    on: (channel: string, cb: (event: unknown, payload: unknown) => void): void => {
      if (!bridge.listeners.has(channel)) bridge.listeners.set(channel, new Set())
      bridge.listeners.get(channel)!.add(cb)
    },
    off: (channel: string, cb: (event: unknown, payload: unknown) => void): void => {
      bridge.listeners.get(channel)?.delete(cb)
    },
    invoke: bridge.invoke,
    send: bridge.send
  },
  webUtils: {},
  webFrame: { getZoomFactor: () => 1, setZoomFactor: () => {} }
}))
vi.mock('@electron-toolkit/preload', () => ({ electronAPI: {} }))

const V = PTY_HOST_PROTOCOL_VERSION

/** A port the test drives by hand: what the preload posts is kept, what the host says is `receive`d. */
function handPort(): PreloadPort & {
  sent: Record<string, unknown>[]
  receive(message: Record<string, unknown>): void
  closed: boolean
} {
  let listener: (message: unknown) => void = () => {}
  const port = {
    sent: [] as Record<string, unknown>[],
    closed: false,
    postMessage(message: unknown): void {
      port.sent.push(message as Record<string, unknown>)
    },
    onMessage(next: (message: unknown) => void): void {
      listener = next
    },
    close(): void {
      port.closed = true
    },
    receive(message: Record<string, unknown>): void {
      listener({ v: V, ...message })
    }
  }
  return port
}

function setup(doc?: string) {
  const ipc: unknown[][] = []
  const data: { id: string; data: string; seq: number }[] = []
  const exits: { id: string; seq?: number; reason?: string }[] = []
  const revealed: { id: string; request: number }[] = []
  const timers: { fn: () => void; ms: number; live: boolean }[] = []
  const logs: string[] = []
  const link = createPreloadLink({
    send: (channel, ...args) => void ipc.push([channel, ...args]),
    deliverData: (payload) => void data.push(payload),
    deliverExit: (payload) => void exits.push(payload),
    setTimer: (fn, ms) => {
      const timer = { fn, ms, live: true }
      timers.push(timer)
      return timer
    },
    clearTimer: (timer) => {
      ;(timer as { live: boolean }).live = false
    },
    log: (message) => void logs.push(message),
    deliverRevealed: (payload) => void revealed.push(payload),
    ...(doc === undefined ? {} : { doc })
  })
  const port = handPort()
  /** The preload has said hello, the host welcomed it and the cutover was sent. */
  const cutOver = (paused: string[] = []): void => {
    for (const id of paused) link.pause(id)
    link.onPort({ v: V, link: 1 }, port)
    port.receive({ type: 'welcome', link: 1 })
  }
  const fire = (ms: number): void => {
    for (const timer of timers) if (timer.live && timer.ms === ms) timer.fn()
  }
  return { link, port, ipc, data, exits, revealed, timers, logs, cutOver, fire }
}

describe('the cutover from the IPC route to the port', () => {
  it('the preload holds input until the host names the pty', () => {
    const t = setup()
    t.cutOver()
    // `hello` first, and `pty:cutover` after the last IPC write, on the IPC pipe.
    expect(t.port.sent[0]).toMatchObject({ type: 'hello', link: 1, v: V })
    expect(t.ipc.at(-1)).toEqual(['pty:cutover', { link: 1, paused: [] }])
    const ipcBefore = t.ipc.length

    // Held: not on the IPC route, not on the port.
    t.link.write('a', 'one', true)
    t.link.resize('a', 100, 30)
    t.link.write('a', 'two', false)
    t.link.write('b', 'for-b', true)
    expect(t.ipc.length).toBe(ipcBefore)
    expect(t.port.sent.filter((m) => m.type !== 'hello')).toEqual([])

    // The host names `a` only: its input goes in held order, `b`'s waits.
    t.link.onLinkActive({ link: 1, live: [{ id: 'a', incarnation: 1, seq: 0 }] })
    expect(t.port.sent.filter((m) => m.type !== 'hello')).toMatchObject([
      { type: 'write', id: 'a', data: 'one', operator: true },
      { type: 'resize', id: 'a', cols: 100, rows: 30 },
      { type: 'write', id: 'a', data: 'two', operator: false }
    ])
    // A PTY created after the activation is named by `open`; until then its first write is held.
    const sent = t.port.sent.length
    expect(t.port.sent.some((m) => m.id === 'b')).toBe(false)
    t.port.receive({ type: 'open', id: 'b', incarnation: 1 })
    expect(t.port.sent.slice(sent)).toMatchObject([
      { type: 'write', id: 'b', data: 'for-b', operator: true }
    ])
    // From now on a write to a named PTY goes straight on the port, never on IPC.
    t.link.write('b', 'later', true)
    expect(t.port.sent.at(-1)).toMatchObject({ type: 'write', id: 'b', data: 'later' })
    expect(t.ipc.length).toBe(ipcBefore)
  })

  it('a link dropped by the deadline releases held input on ipc', () => {
    const t = setup()
    t.cutOver(['a'])
    expect(t.ipc.at(-1)).toEqual(['pty:cutover', { link: 1, paused: ['a'] }])
    t.port.receive({ type: 'data', id: 'a', data: 'x', seq: 1, fast: false })
    t.link.write('a', 'one', true)
    t.link.resize('a', 90, 20)
    t.link.pause('c')
    t.link.write('a', 'two', true)
    const before = t.ipc.length

    t.link.onLinkDown({ link: 1, reason: 'deadline' })
    // What the port had buffered goes first, then the pauses it holds, then the held input.
    expect(t.data).toMatchObject([{ id: 'a', data: 'x', seq: 1 }])
    expect(t.ipc.slice(before)).toEqual([
      ['pty:flow:pause', 'a'],
      ['pty:flow:pause', 'c'],
      ['pty:write', 'a', 'one', true],
      ['pty:resize', 'a', 90, 20],
      ['pty:write', 'a', 'two', true]
    ])
    // It stays on IPC, and a chunk the port already gave is not given twice.
    t.link.write('a', 'three', true)
    expect(t.ipc.at(-1)).toEqual(['pty:write', 'a', 'three', true])
    t.link.onIpcData({ id: 'a', data: 'x', seq: 1 })
    t.link.onIpcData({ id: 'a', data: 'y', seq: 2 })
    expect(t.data.map((d) => d.data)).toEqual(['x', 'y'])
  })

  it('a deadline drop never shows a port chunk across a gap main still holds', () => {
    const t = setup()
    t.cutOver()
    // The port holds a chunk that starts at byte 200; main, stalled, has not yet relayed bytes 0..200.
    t.port.receive({
      type: 'data',
      id: 'a',
      data: 'z'.repeat(100),
      seq: 300,
      prev: 200,
      fast: false
    })

    t.link.onLinkDown({ link: 1, reason: 'deadline' })
    // It is not shown ahead of the bytes before it: main's copy, relayed over IPC, brings it in order.
    expect(t.data).toEqual([])
    t.link.onIpcData({ id: 'a', data: 'y'.repeat(200), seq: 200 })
    t.link.onIpcData({ id: 'a', data: 'z'.repeat(100), seq: 300 })
    expect(t.data.map((d) => d.seq)).toEqual([200, 300])
  })

  it('a resume held through the cutover reaches main when the deadline drops the link', () => {
    const t = setup()
    // `a` was paused on IPC before the cutover, so main holds its renderer pause.
    t.link.pause('a')
    t.cutOver(['a'])
    expect(t.ipc.at(-1)).toEqual(['pty:cutover', { link: 1, paused: ['a'] }])
    // xterm drains while the link is cutting over: the resume is held, and `a` is no longer paused here.
    t.link.resume('a')
    // `b` pauses and resumes, `c` resumes after pausing again: only the last word of each counts.
    t.link.pause('b')
    t.link.resume('b')
    t.link.resume('c')
    t.link.pause('c')
    const before = t.ipc.length

    t.link.onLinkDown({ link: 1, reason: 'deadline' })
    const sent = t.ipc.slice(before)
    // Main never heard `a`'s resume on the port route, so it must hear it now, or `a` stalls for good.
    expect(sent).toContainEqual(['pty:flow:resume', 'a'])
    expect(sent).toContainEqual(['pty:flow:resume', 'b'])
    expect(sent).toContainEqual(['pty:flow:pause', 'c'])
    expect(sent).not.toContainEqual(['pty:flow:resume', 'c'])
    expect(sent).not.toContainEqual(['pty:flow:pause', 'a'])
  })

  it('a new port delivers what the old one buffered before it closes the old one', () => {
    const t = setup()
    t.cutOver()
    // Contiguous with the page (starts at 0), then a chunk across a gap main's copy still owes.
    t.port.receive({ type: 'data', id: 'a', data: 'held-output', seq: 11, prev: 0, fast: false })
    t.port.receive({ type: 'data', id: 'b', data: 'z'.repeat(10), seq: 60, prev: 50, fast: false })

    const next = handPort()
    t.link.onPort({ v: V, link: 2 }, next)
    expect(t.port.closed).toBe(true)
    // What the old link held is shown first, once; the chunk behind a gap waits for the IPC copy.
    expect(t.data).toMatchObject([{ id: 'a', data: 'held-output', seq: 11 }])
    t.link.onIpcData({ id: 'a', data: 'held-output', seq: 11 })
    expect(t.data.length).toBe(1)
    t.link.onIpcData({ id: 'b', data: 'y'.repeat(50), seq: 50 })
    t.link.onIpcData({ id: 'b', data: 'z'.repeat(10), seq: 60 })
    expect(t.data.filter((d) => d.id === 'b').map((d) => d.seq)).toEqual([50, 60])
  })

  it('a new link replacing a live one loses no held input and keeps its order', () => {
    const t = setup()
    t.cutOver()
    // Held while the first link is cutting over, and for an id the host has not named yet.
    t.link.write('a', 'one', true)
    t.link.resize('a', 90, 20)
    t.link.onLinkActive({ link: 1, live: [{ id: 'a', incarnation: 1, seq: 0 }] })
    t.link.write('b', 'for-b', true)
    const before = t.ipc.length

    const next = handPort()
    t.link.onPort({ v: V, link: 2 }, next)
    // Neither port can take it now: it goes on IPC, in order, and nothing is dropped.
    expect(t.ipc.slice(before)).toEqual([['pty:write', 'b', 'for-b', true]])
    // Input typed after it follows on IPC too, so the order holds until the new link cuts over.
    t.link.write('b', 'later', true)
    expect(t.ipc.at(-1)).toEqual(['pty:write', 'b', 'later', true])
    expect(next.sent.filter((m) => m.type !== 'hello')).toEqual([])
  })

  it('a new link replacing one still cutting over releases what that one held', () => {
    const t = setup()
    t.cutOver()
    t.link.write('a', 'one', true)
    t.link.resize('a', 90, 20)
    const before = t.ipc.length
    t.link.onPort({ v: V, link: 2 }, handPort())
    expect(t.ipc.slice(before)).toEqual([
      ['pty:write', 'a', 'one', true],
      ['pty:resize', 'a', 90, 20]
    ])
  })

  it('a host lost during a cutover keeps the buffered output', () => {
    const t = setup()
    t.cutOver()
    t.port.receive({ type: 'data', id: 'a', data: '1', seq: 1, fast: false })
    t.port.receive({ type: 'data', id: 'a', data: '2', seq: 2, fast: false })
    t.link.write('a', 'held', true)
    expect(t.data).toEqual([])
    const before = t.ipc.length

    t.link.onLinkDown({ link: 1, reason: 'hostLost' })
    // Everything it buffered, in order; the held input belongs to PTYs that are gone.
    expect(t.data.map((d) => d.data)).toEqual(['1', '2'])
    expect(t.ipc.length).toBe(before)
    // The exits main sends for the lost host come after that output, and the port, still open,
    // can still deliver what was queued on it.
    t.link.onIpcExit({ id: 'a', exitCode: -1, hostRestart: true, seq: 2 })
    expect(t.exits).toMatchObject([{ id: 'a', hostRestart: true }])
    expect(t.port.closed).toBe(false)
    t.port.receive({ type: 'data', id: 'a', data: '3', seq: 3, fast: false })
    expect(t.data.map((d) => d.data)).toEqual(['1', '2', '3'])
  })
})

describe('an exit and the output before it', () => {
  it('an exit follows the last output and is delivered once', () => {
    const t = setup()
    t.cutOver()
    t.link.onLinkActive({ link: 1, live: [{ id: 'a', incarnation: 1, seq: 10 }] })

    // Main's last applied offset is 30: the exit waits for the chunk that ends there.
    t.link.onIpcExit({ id: 'a', exitCode: 0, reason: 'natural', seq: 30 })
    t.port.receive({ type: 'data', id: 'a', data: 'p', seq: 20, fast: false })
    expect(t.exits).toEqual([])
    t.port.receive({ type: 'data', id: 'a', data: 'q', seq: 30, fast: false })
    expect(t.data.map((d) => d.seq)).toEqual([20, 30])
    expect(t.exits).toHaveLength(1)
    // A second exit for the same PTY is not delivered again.
    t.link.onIpcExit({ id: 'a', exitCode: 0, reason: 'natural', seq: 30 })
    expect(t.exits).toHaveLength(1)

    // A park is delivered at once, and an exit whose output never comes is not held past 1 s.
    t.link.onLinkActive({
      link: 1,
      live: [
        { id: 'k', incarnation: 1, seq: 0 },
        { id: 's', incarnation: 1, seq: 0 }
      ]
    })
    t.link.onIpcExit({ id: 'k', exitCode: 0, reason: 'park', seq: 500 })
    expect(t.exits.map((e) => e.id)).toEqual(['a', 'k'])
    t.link.onIpcExit({ id: 's', exitCode: 0, reason: 'natural', seq: 900 })
    expect(t.exits.map((e) => e.id)).toEqual(['a', 'k'])
    t.fire(1_000)
    expect(t.exits.map((e) => e.id)).toEqual(['a', 'k', 's'])
  })

  it('delivers an exit at once while no link is active in the document', () => {
    const t = setup()
    t.link.onIpcExit({ id: 'a', exitCode: 0, reason: 'natural', seq: 500 })
    expect(t.exits).toHaveLength(1)
    // And after a link is dropped, IPC order is enough again.
    t.cutOver()
    t.link.onLinkDown({ link: 1, reason: 'deadline' })
    t.link.onIpcExit({ id: 'b', exitCode: 0, reason: 'natural', seq: 500 })
    expect(t.exits.map((e) => e.id)).toEqual(['a', 'b'])
  })
})

describe('refusing a host of another version', () => {
  it('closes only that port and tells main, and stays on the IPC route', () => {
    const t = setup()
    t.link.onPort({ v: V, link: 1 }, t.port)
    t.port.receive({ type: 'welcome', link: 1, v: V + 1 })
    expect(t.port.closed).toBe(true)
    expect(t.logs.join('\n')).toContain(`version ${V}`)
    expect(t.logs.join('\n')).toContain(`version ${V + 1}`)
    expect(t.ipc.at(-1)).toEqual(['pty:linkAbort', { link: 1 }])
    expect(t.ipc.some((m) => m[0] === 'pty:cutover')).toBe(false)
    t.link.write('a', 'x', true)
    expect(t.ipc.at(-1)).toEqual(['pty:write', 'a', 'x', true])
  })

  it('a mismatch after the handshake keeps held input and tells main, the host being alive', () => {
    const t = setup()
    t.cutOver()
    t.link.write('a', 'one', true)
    t.link.resize('a', 90, 20)
    t.port.receive({ type: 'data', id: 'a', data: 'x', seq: 1, fast: false })
    const before = t.ipc.length

    t.port.receive({ type: 'open', id: 'b', incarnation: 1, v: V + 1 })
    expect(t.port.closed).toBe(true)
    expect(t.logs.join('\n')).toContain(`version ${V + 1}`)
    // The host is alive: its held input goes on IPC in order, main is told to stop waiting for the
    // link (so it relays output again), and what the port buffered is not lost.
    expect(t.ipc.slice(before)).toEqual([
      ['pty:write', 'a', 'one', true],
      ['pty:resize', 'a', 90, 20],
      ['pty:linkAbort', { link: 1 }]
    ])
    expect(t.data).toMatchObject([{ id: 'a', data: 'x', seq: 1 }])
    t.link.write('a', 'two', true)
    expect(t.ipc.at(-1)).toEqual(['pty:write', 'a', 'two', true])
  })

  it('aborts a link whose host never welcomes it within 10 s', () => {
    const t = setup()
    t.link.onPort({ v: V, link: 7 }, t.port)
    t.fire(10_000)
    expect(t.port.closed).toBe(true)
    expect(t.ipc.at(-1)).toEqual(['pty:linkAbort', { link: 7 }])
  })
})

describe('the real preload', () => {
  async function preload(): Promise<Api> {
    vi.resetModules()
    bridge.listeners.clear()
    bridge.invoke.mockReset()
    await import('../src/preload/index')
    return (window as unknown as { api: Api }).api
  }
  beforeEach(() => bridge.send.mockClear())

  it('a late subscriber gets an ordinary exit', async () => {
    const api = await preload()
    // No create in flight and nobody listening: the exit is still kept for whoever asks later.
    bridge.emit('pty:exit', { id: 'p1', exitCode: 3, reason: 'natural', seq: 5 })
    const seen: number[] = []
    const off = api.onPtyExit('p1', (evt) => seen.push(evt.exitCode))
    await new Promise<void>((resolve) => queueMicrotask(resolve))
    expect(seen).toEqual([3])
    // Each subscription gets it once; a destroy forgets it.
    const second: number[] = []
    api.onPtyExit('p1', (evt) => second.push(evt.exitCode))
    await new Promise<void>((resolve) => queueMicrotask(resolve))
    expect(second).toEqual([3])
    off()
    api.ptyDestroy('p1')
    const third: number[] = []
    api.onPtyExit('p1', (evt) => third.push(evt.exitCode))
    await new Promise<void>((resolve) => queueMicrotask(resolve))
    expect(third).toEqual([])
  })

  it('a late park leaves the woken terminal', async () => {
    const api = await preload()
    const seen: unknown[] = []
    api.onPtyHibernated((payload) => seen.push(payload))
    bridge.emit('pty:hibernated', { sessionKey: 's1', ptyId: 'old' })
    // The payload names the PTY it parked, so the pane can tell an old park from a woken terminal.
    expect(seen).toEqual([{ sessionKey: 's1', ptyId: 'old' }])
    const { shouldDisposeOnPark } = await import('../src/renderer/src/lib/adopt-pty')
    expect(shouldDisposeOnPark('new', { sessionKey: 's1', ptyId: 'old' })).toBe(false)
    expect(shouldDisposeOnPark('old', { sessionKey: 's1', ptyId: 'old' })).toBe(true)
    // An older main that names no PTY keeps today's behaviour.
    expect(shouldDisposeOnPark('new', { sessionKey: 's1' })).toBe(true)
  })
})

describe('a hidden terminal and the port (S-5b)', () => {
  const answer = { type: 'revealed', kind: 'suffix', data: '', cols: 80, rows: 24 }

  it('a hidden gap is not read as loss', () => {
    const t = setup('doc-one')
    t.cutOver()
    t.link.onLinkActive({
      link: 1,
      live: [
        { id: 'a', incarnation: 1, seq: 0 },
        { id: 'b', incarnation: 2, seq: 0 }
      ]
    })
    t.port.receive({ type: 'data', id: 'a', data: 'abc', seq: 3, prev: 0, fast: false })
    t.port.receive({ type: 'data', id: 'b', data: 'abc', seq: 3, prev: 0, fast: false })
    // `a` was hidden up to byte 100, then revealed. The answer covers the gap and moves no floor.
    const request = t.link.reveal('a', 3)
    t.port.receive({ ...answer, doc: 'doc-one', id: 'a', request, endSeq: 100 })
    expect(t.revealed).toMatchObject([{ id: 'a', request, endSeq: 100 }])

    // A new link cuts over while chunks arrive, and is dropped at its deadline.
    const next = handPort()
    t.link.onPort({ v: V, link: 2 }, next)
    next.receive({ type: 'welcome', link: 2 })
    // `a`: the chunk before it ended at 3, which the page has: the hole was never sent.
    next.receive({ type: 'data', id: 'a', data: 'xy', seq: 102, prev: 3, fast: false })
    // `b`: the chunk before it ended at 200, which the page never got: main still holds it.
    next.receive({ type: 'data', id: 'b', data: 'zz', seq: 202, prev: 200, fast: false })
    t.link.onLinkDown({ link: 2, reason: 'deadline' })
    expect(t.data.map((d) => `${d.id}:${d.data}`)).toEqual(['a:abc', 'b:abc', 'a:xy'])
  })

  it('a reveal goes after its resize on the route in use and takes its pty off the set', () => {
    const t = setup('doc-one')
    expect(t.ipc).toEqual([['pty:doc', { doc: 'doc-one' }]])
    t.link.setDelivery(['a', 'b'])
    const first = t.link.reveal('a', 'none')
    expect(t.ipc.at(-1)).toEqual([
      'pty:reveal',
      { id: 'a', request: first, fromSeq: 'none', doc: 'doc-one', rev: 2 }
    ])

    // Held while the link cuts over, behind the resize, and ahead of the set sent again.
    t.cutOver()
    t.link.resize('a', 100, 30)
    const second = t.link.reveal('a', 7)
    expect(second).not.toBe(first)
    t.link.onLinkActive({ link: 1, live: [{ id: 'a', incarnation: 1, seq: 0 }] })
    expect(t.port.sent.slice(1)).toMatchObject([
      { type: 'resize', id: 'a' },
      { type: 'reveal', id: 'a', request: second, fromSeq: 7, doc: 'doc-one' },
      { type: 'setDelivery', hidden: ['b'] }
    ])
    const revs = t.port.sent.slice(2).map((m) => m.rev as number)
    expect(revs[1]).toBeGreaterThan(revs[0]!)

    // An answer for another document never reaches the page.
    t.port.receive({ ...answer, doc: 'doc-zero', id: 'a', request: second, endSeq: 9 })
    t.link.onIpcRevealed({ ...answer, id: 'a', request: second, endSeq: 9 } as never)
    expect(t.revealed).toEqual([])
    t.link.onIpcRevealed({
      ...answer,
      doc: 'doc-one',
      id: 'a',
      request: second,
      endSeq: 9
    } as never)
    expect(t.revealed).toHaveLength(1)
  })
})

describe('an exit of a hidden terminal (S-5b, AC-42)', () => {
  const final = { type: 'revealed', request: 0, kind: 'snapshot', data: 'screen', endSeq: 100 }
  const grid = { cols: 80, rows: 24, doc: 'doc-one' }

  it('an exit waits for the final answer on both routes', () => {
    // IPC: the exit is held until the answer has passed.
    const t = setup('doc-one')
    const gone = { exitCode: 0, seq: 0, catchUp: true }
    t.link.onIpcExit({ id: 'a', ...gone })
    expect(t.exits).toEqual([])
    t.link.onIpcRevealed({ ...final, ...grid, id: 'a' } as never)
    expect(t.revealed).toMatchObject([{ id: 'a', request: 0 }])
    expect(t.exits).toMatchObject([{ id: 'a' }])

    // The answer first: no wait left. A park has no consumer: no wait at all.
    t.link.onIpcRevealed({ ...final, ...grid, id: 'b' } as never)
    t.link.onIpcExit({ id: 'b', ...gone })
    t.link.onIpcExit({ id: 'p', ...gone, reason: 'park' })
    expect(t.exits.map((e) => e.id)).toEqual(['a', 'b', 'p'])

    // Never answered: one second.
    t.link.onIpcExit({ id: 'c', ...gone })
    expect(t.exits).toHaveLength(3)
    t.fire(1_000)
    expect(t.exits.map((e) => e.id)).toEqual(['a', 'b', 'p', 'c'])

    // The port: both the output before the exit and the answer are waited for.
    const p = setup('doc-one')
    p.cutOver()
    p.link.onLinkActive({
      link: 1,
      live: [
        { id: 'd', incarnation: 1, seq: 0 },
        { id: 'e', incarnation: 2, seq: 0 }
      ]
    })
    p.link.onIpcExit({ id: 'd', exitCode: 0, seq: 3, catchUp: true })
    p.port.receive({ type: 'data', id: 'd', data: 'abc', seq: 3, prev: 0, fast: false })
    expect(p.exits).toEqual([])
    p.port.receive({ ...final, ...grid, id: 'd' })
    expect(p.exits).toMatchObject([{ id: 'd' }])

    // A route lost while waiting releases no exit ahead of its screen.
    p.link.onIpcExit({ id: 'e', ...gone })
    p.link.onLinkDown({ link: 1, reason: 'deadline' })
    expect(p.exits).toHaveLength(1)
    p.link.onIpcRevealed({ ...final, ...grid, id: 'e' } as never)
    expect(p.exits.map((e) => e.id)).toEqual(['d', 'e'])
  })
})
