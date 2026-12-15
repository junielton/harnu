// @vitest-environment jsdom
/**
 * What the renderer sees of a PTY whose events cannot wait for it (spec 2026-12-09 typing path,
 * S-3b): output and exit that arrive before `pty:create` has answered, and the exits of a lost
 * PTY host, which every observer has to see once. The preload is the real one, over a faked
 * electron bridge.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Api } from '../src/preload'

const bridge = vi.hoisted(() => {
  const listeners = new Map<string, Set<(event: unknown, payload: unknown) => void>>()
  return {
    listeners,
    invoke: vi.fn(),
    send: vi.fn(),
    /** Main sends to the window. */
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

async function preload(): Promise<Api> {
  vi.resetModules()
  bridge.listeners.clear()
  bridge.invoke.mockReset()
  await import('../src/preload/index')
  return (window as unknown as { api: Api }).api
}

const microtasks = (): Promise<void> => new Promise((resolve) => queueMicrotask(resolve))
const task = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0))

const data = (id: string, text: string, seq = 1): void =>
  bridge.emit('pty:data', { id, data: text, seq })
const exit = (id: string, extra: Record<string, unknown> = {}): void =>
  bridge.emit('pty:exit', { id, exitCode: 0, reason: 'natural', ...extra })
const restartExit = (id: string): void => exit(id, { exitCode: -1, hostRestart: true })

/** A `pty:create` in flight, answered by hand. */
function creating(api: Api): { answer(id: string): Promise<string>; fail(): Promise<void> } {
  let resolve!: (id: string) => void
  let reject!: (error: Error) => void
  bridge.invoke.mockImplementationOnce(
    () =>
      new Promise<string>((res, rej) => {
        resolve = res
        reject = rej
      })
  )
  const created = api.ptyCreate({ kind: 'shell', cols: 80, rows: 24 })
  created.catch(() => {})
  return {
    answer: async (id) => {
      resolve(id)
      return created
    },
    fail: async () => {
      reject(new Error('spawn failed'))
      await created.catch(() => {})
    }
  }
}

/** What one observer of `id` sees: its data, then `exit:<code>`. */
function observe(api: Api, id: string): { seen: string[]; off(): void } {
  const seen: string[] = []
  const offData = api.onPtyData(id, (text) => seen.push(text))
  const offExit = api.onPtyExit(id, (evt) =>
    seen.push(evt.hostRestart ? 'restarted' : `exit:${evt.exitCode}`)
  )
  return {
    seen,
    off: () => {
      offData()
      offExit()
    }
  }
}

describe('a pty:create in flight', () => {
  it('output and exit that reach the preload before the create answers reach the pane', async () => {
    const api = await preload()
    const create = creating(api)
    data('p1', 'a')
    data('p1', 'b', 2)
    exit('p1', { exitCode: 3 })
    await create.answer('p1')

    const pane = observe(api, 'p1')
    expect(pane.seen).toEqual([])
    await microtasks()
    expect(pane.seen).toEqual(['a', 'b', 'exit:3'])
    // A second observer of the same new PTY gets them once too.
    const second = observe(api, 'p1')
    await microtasks()
    expect(second.seen).toEqual(['a', 'b', 'exit:3'])
    expect(pane.seen).toEqual(['a', 'b', 'exit:3'])
  })

  it('serves an observer that subscribed before the pane, and the pane after it', async () => {
    const api = await preload()
    const create = creating(api)
    data('p1', 'a')
    const observer = observe(api, 'p1')
    await microtasks()
    expect(observer.seen).toEqual(['a'])
    data('p1', 'b', 2)
    expect(observer.seen).toEqual(['a', 'b'])

    await create.answer('p1')
    const pane = observe(api, 'p1')
    await microtasks()
    expect(pane.seen).toEqual(['a', 'b'])
    data('p1', 'c', 3)
    expect([observer.seen, pane.seen]).toEqual([
      ['a', 'b', 'c'],
      ['a', 'b', 'c']
    ])
  })

  it('keeps an id that had a listener before its first event, for the pane after it', async () => {
    const api = await preload()
    const create = creating(api)
    const observer = observe(api, 'p1')
    data('p1', 'a')
    await create.answer('p1')
    const pane = observe(api, 'p1')
    await microtasks()
    expect([observer.seen, pane.seen]).toEqual([['a'], ['a']])
  })

  it('keeps nothing for a later subscriber once the create has answered and a task passed', async () => {
    const api = await preload()
    const create = creating(api)
    data('p1', 'a')
    await create.answer('p1')
    await task()
    const late = observe(api, 'p1')
    await microtasks()
    expect(late.seen).toEqual([])
    // Nor does a later create start keeping what an old PTY prints.
    const next = creating(api)
    data('p1', 'b', 2)
    const later = observe(api, 'p1')
    await microtasks()
    expect(later.seen).toEqual([])
    await next.answer('p2')
  })

  it('drops what belongs to no create once none is in flight', async () => {
    const api = await preload()
    const first = creating(api)
    const second = creating(api)
    data('other', 'x')
    await first.answer('p1')
    await task()
    // Another create is still out: `other` could be its PTY.
    const early = observe(api, 'other')
    await microtasks()
    expect(early.seen).toEqual(['x'])
    early.off()
    await second.fail()
    await task()
    const late = observe(api, 'other')
    await microtasks()
    expect(late.seen).toEqual([])
  })

  it('keeps at most 1 MiB of output per id, dropping the oldest', async () => {
    const api = await preload()
    const create = creating(api)
    const chunk = (letter: string): string => letter.repeat(400 * 1024)
    for (const [i, letter] of ['a', 'b', 'c'].entries()) data('p1', chunk(letter), i + 1)
    await create.answer('p1')
    const pane = observe(api, 'p1')
    await microtasks()
    expect(pane.seen.map((s) => s[0])).toEqual(['b', 'c'])
  })

  it('drops what it kept when the PTY is destroyed', async () => {
    const api = await preload()
    const create = creating(api)
    data('p1', 'a')
    exit('p1')
    await create.answer('p1')
    api.ptyDestroy('p1')
    const late = observe(api, 'p1')
    await microtasks()
    expect(late.seen).toEqual([])
  })
})

describe('the exits of a lost PTY host', () => {
  it('reach every observer once, whatever subscribed first, however many PTYs ended', async () => {
    const api = await preload()
    const ids = Array.from({ length: 200 }, (_, i) => `p${i}`)
    const observer = observe(api, 'p0')
    for (const id of ids) restartExit(id)
    expect(observer.seen).toEqual(['restarted'])

    const panes = ids.map((id) => observe(api, id))
    await microtasks()
    expect(observer.seen).toEqual(['restarted'])
    expect(panes.map((p) => p.seen.join())).toEqual(ids.map(() => 'restarted'))
  })

  it('is not delivered to a subscriber that left before its turn', async () => {
    const api = await preload()
    restartExit('p1')
    const gone = observe(api, 'p1')
    gone.off()
    await microtasks()
    expect(gone.seen).toEqual([])
    const late = observe(api, 'p1')
    api.ptyDestroy('p1')
    await microtasks()
    expect(late.seen).toEqual([])
    const after = observe(api, 'p1')
    await microtasks()
    expect(after.seen).toEqual([])
  })

  it('leaves an ordinary exit to the listeners that were there', async () => {
    const api = await preload()
    exit('p1')
    const late = observe(api, 'p1')
    await microtasks()
    expect(late.seen).toEqual([])
  })
})

afterEach(() => vi.useRealTimers())
beforeEach(() => {
  delete (window as unknown as { api?: unknown }).api
})
