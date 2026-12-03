// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { flushPromises } from '@vue/test-utils'
import { setActivePinia, createPinia } from 'pinia'
import { useSessionsStore } from '../src/renderer/src/stores/sessions'
import type { FolderEntry } from '../src/preload'

/**
 * S-2 streamed folders, renderer half (spec 2026-12-01-fast-cold-boot, AC-14..AC-18, AC-21's
 * overlay clause). `foldersLoad` is gated like a real cold boot: chunks arrive on `folders:chunk`
 * while it is pending, and `folders:done` precedes its resolution with the complete list.
 */

type Row = FolderEntry['sessions'][number]

function session(id: string, projectPath: string, modified = '2026-12-01T10:00:00.000Z'): Row {
  return {
    sessionId: id,
    fullPath: `${projectPath}/${id}.jsonl`,
    fileMtime: Date.parse(modified),
    firstPrompt: '',
    summary: id,
    messageCount: 1,
    created: modified,
    modified,
    gitBranch: '',
    projectPath,
    isSidechain: false,
    status: 'idle',
    agents: [],
    resumable: true,
    bridged: false
  } as Row
}

function folder(path: string, ...ids: string[]): FolderEntry {
  return {
    path,
    alias: path.split('/').pop() ?? path,
    gitBranch: '',
    sessions: ids.map((id) => session(id, path))
  } as FolderEntry
}

const A = '/w/alpha'
const B = '/w/beta'
const C = '/w/gamma'
const D = '/w/delta'

interface Boot {
  chunk: (seq: number, folders: FolderEntry[]) => Promise<void>
  done: (ok?: boolean) => void
  finish: (disk: FolderEntry[]) => void
  fleetChanged: (full?: boolean) => void
  projectAdded: () => void
  load: ReturnType<typeof vi.fn>
}

function installBoot(projects: Array<{ path: string }> = []): Boot {
  let chunkCb: ((p: { seq: number; folders: FolderEntry[] }) => void) | null = null
  let doneCb: ((p: { ok: boolean }) => void) | null = null
  let fleetCb: ((p: { version: number; slugs: string[]; full: boolean }) => void) | null = null
  let addedCb: ((p: unknown) => void) | null = null
  const first = Promise.withResolvers<FolderEntry[]>()
  const load = vi.fn(async () => (load.mock.calls.length === 1 ? first.promise : disk))
  let disk: FolderEntry[] = []
  const base: Record<string, unknown> = {
    foldersLoad: load,
    userProjectsList: vi.fn(async () => ({ projects, hiddenPaths: [] })),
    orchestratorListArmed: vi.fn(async () => []),
    getPathForFile: vi.fn(() => null),
    onFoldersChunk: (cb: typeof chunkCb) => ((chunkCb = cb), () => {}),
    onFoldersDone: (cb: typeof doneCb) => ((doneCb = cb), () => {}),
    onFleetChanged: (cb: typeof fleetCb) => ((fleetCb = cb), () => {}),
    onProjectAdded: (cb: typeof addedCb) => ((addedCb = cb), () => {})
  }
  ;(window as unknown as { api: unknown }).api = new Proxy(base, {
    get: (t, key: string) => {
      if (key in t) return t[key]
      return key.startsWith('on') ? () => () => {} : vi.fn(async () => null)
    }
  })
  return {
    chunk: async (seq, folders) => {
      chunkCb?.({ seq, folders })
      await flushPromises()
    },
    done: (ok = true) => doneCb?.({ ok }),
    finish: (d) => {
      disk = d
      first.resolve(d)
    },
    fleetChanged: (full = true) => fleetCb?.({ version: 1, slugs: [], full }),
    projectAdded: () => addedCb?.({}),
    load
  }
}

const paths = (s: ReturnType<typeof useSessionsStore>): string[] => s.folders.map((f) => f.path)
const ids = (s: ReturnType<typeof useSessionsStore>, p: string): string[] =>
  s.folders.find((f) => f.path === p)!.sessions.map((x) => x.sessionId)

beforeEach(() => {
  localStorage.clear()
  setActivePinia(createPinia())
})
afterEach(() => {
  delete (window as unknown as { api?: unknown }).api
  localStorage.clear()
  vi.useRealTimers()
})

describe('sessions store — streamed folders (S-2)', () => {
  it('chunk commits are additive', async () => {
    const boot = installBoot()
    const store = useSessionsStore()
    const init = store.init()
    await flushPromises()

    await boot.chunk(1, [folder(A, 's1', 's2'), folder(B, 's3')])
    expect(paths(store)).toEqual([A, B])
    expect(store.foldersLoading).toBe(true)
    const alpha = store.folders.find((f) => f.path === A)!
    const s1 = alpha.sessions[0]

    // A later chunk adds a folder and a session on a folder already shown...
    await boot.chunk(2, [folder(C, 's4'), folder(A, 's5')])
    expect(paths(store)).toEqual([A, B, C])
    expect(ids(store, A)).toEqual(['s1', 's2', 's5'])
    // ...and one that holds only some of a folder's sessions, or none of the earlier folders, removes nothing.
    await boot.chunk(3, [folder(A, 's5'), folder(D)])
    expect(ids(store, A)).toEqual(['s1', 's2', 's5'])
    expect(paths(store)).toEqual([A, B, C, D])
    expect(store.folders.find((f) => f.path === A)).toBe(alpha) // same object, same row
    expect(alpha.sessions[0]).toBe(s1)

    // Only `done` runs the strict reconcile: B and s2 are gone from the complete list, and the
    // disk order differs from what is on screen — no row already shown moves.
    boot.done(true)
    boot.finish([folder(D, 's6'), folder(C, 's4'), folder(A, 's5', 's1')])
    await init
    expect(paths(store)).toEqual([A, C, D])
    expect(ids(store, A)).toEqual(['s1', 's5'])
    expect(store.folders.find((f) => f.path === A)).toBe(alpha)
    expect(store.foldersLoading).toBe(false)
  })

  it('applying chunks costs the chunks, not the whole list each time', async () => {
    // 24 chunks of 50 folders (1,200): re-rendering the whole accumulated list on every chunk is quadratic
    // (15,000 folder-renders); applying only when the pending rows are a fair share of what is shown is linear.
    const boot = installBoot()
    const store = useSessionsStore()
    const init = store.init()
    await flushPromises()

    const all: FolderEntry[] = []
    for (let seq = 1; seq <= 24; seq++) {
      const batch = Array.from({ length: 50 }, (_, k) => folder(`/w/f${seq}-${k}`, `s${seq}-${k}`))
      all.push(...batch)
      await boot.chunk(seq, batch)
    }
    expect(store.streamStats.applies).toBeLessThanOrEqual(10)
    expect(store.streamStats.rowsApplied).toBeLessThanOrEqual(4 * 1200)
    // The first screenful is never held back, and nothing applied is ever lost or moved.
    expect(store.folders.length).toBeGreaterThanOrEqual(50)
    const shown = paths(store)
    expect(shown).toEqual(all.slice(0, shown.length).map((f) => f.path))

    // Chunks not applied yet are not lost: the complete list at `done` has every folder, in the order shown.
    boot.done(true)
    boot.finish(all)
    await init
    expect(paths(store)).toEqual(all.map((f) => f.path))
  })

  it('a pending chunk is applied after the staleness window even when it is small', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    const boot = installBoot()
    const store = useSessionsStore()
    const init = store.init()
    await flushPromises()

    const big = Array.from({ length: 400 }, (_, k) => folder(`/w/big${k}`, `b${k}`))
    await boot.chunk(1, big)
    expect(store.folders).toHaveLength(400) // a first chunk is always applied at once
    await boot.chunk(2, [folder('/w/late', 'l1')]) // 1 of 400: held back...
    expect(store.folders).toHaveLength(400)
    await vi.advanceTimersByTimeAsync(2000) // ...but never longer than the staleness window
    await flushPromises()
    expect(store.folders).toHaveLength(401)

    boot.done(true)
    boot.finish([...big, folder('/w/late', 'l1')])
    await init
    expect(store.folders).toHaveLength(401)
  })

  it('new session during streaming survives', async () => {
    const boot = installBoot()
    const store = useSessionsStore()
    const init = store.init()
    await flushPromises()
    await boot.chunk(1, [folder(A, 's1')])

    // The operator clicks "New session" and opens a folder terminal while the load is in flight.
    const synth = store.createNewSession(A)!
    const term = store.createFolderTerminal(A)!
    expect(synth).toMatch(/^synthetic-/)
    expect(ids(store, A)).toEqual(expect.arrayContaining([synth, term]))

    await boot.chunk(2, [folder(A, 's2'), folder(B, 's3')])
    expect(ids(store, A)).toEqual(expect.arrayContaining([synth, term, 's1', 's2']))

    boot.done(true)
    boot.finish([folder(A, 's1', 's2'), folder(B, 's3')])
    await init
    // Both rows survive the done commit, and no row for them appeared twice.
    const rows = ids(store, A)
    expect(rows.filter((i) => i === synth)).toHaveLength(1)
    expect(rows.filter((i) => i === term)).toHaveLength(1)
    expect(rows).toEqual(expect.arrayContaining(['s1', 's2']))
    // The synthetic is still the open placeholder (no second transcript could start on it).
    expect(
      store.folders.find((f) => f.path === A)!.sessions.find((x) => x.sessionId === synth)!
        .synthetic
    ).toBe(true)
  })

  it('events during streaming replay once', async () => {
    const boot = installBoot()
    const store = useSessionsStore()
    const init = store.init()
    await flushPromises()
    await boot.chunk(1, [folder(A, 's1')])
    expect(boot.load).toHaveBeenCalledTimes(1)

    // Wired before the stream started: these reach the store while the list is partial.
    boot.projectAdded()
    boot.projectAdded()
    boot.fleetChanged(true)
    boot.fleetChanged(false)
    await flushPromises()
    expect(boot.load).toHaveBeenCalledTimes(1) // none of them reloaded a partial list

    boot.done(true)
    boot.finish([folder(A, 's1')])
    await init
    // Coalesced into exactly one reload after done.
    await vi.waitFor(() => expect(boot.load).toHaveBeenCalledTimes(2), { timeout: 3000 })
    await new Promise((r) => setTimeout(r, 600))
    expect(boot.load).toHaveBeenCalledTimes(2)
  })

  // The redesigned sidebar has no drill stack: its restored focus plays the same part.
  it('a restored focus survives a late chunk', async () => {
    localStorage.setItem('om2tab.sidebarFocus', JSON.stringify(C))
    const boot = installBoot()
    const store = useSessionsStore()
    expect(store.sidebarFocus).toBe(C)
    const init = store.init()
    await flushPromises()

    // The folder has not arrived yet: the first chunk does not touch the focus.
    await boot.chunk(1, [folder(A, 's1')])
    expect(store.sidebarFocus).toBe(C)
    // It arrives in a later chunk, and is still focused when the load ends.
    await boot.chunk(2, [folder(C, 's4')])
    expect(store.sidebarFocus).toBe(C)

    boot.done(true)
    boot.finish([folder(A, 's1'), folder(C, 's4')])
    await init
    await flushPromises()
    expect(store.sidebarFocus).toBe(C)
  })

  it('a focus whose folder never arrives is dropped on done, not before', async () => {
    localStorage.setItem('om2tab.sidebarFocus', JSON.stringify(D))
    const boot = installBoot()
    const store = useSessionsStore()
    const init = store.init()
    await flushPromises()
    await boot.chunk(1, [folder(A, 's1')])
    await flushPromises()
    expect(store.sidebarFocus).toBe(D)
    boot.done(true)
    boot.finish([folder(A, 's1')])
    await init
    await flushPromises()
    expect(store.sidebarFocus).toBeNull()
  })

  it('a failed scan keeps a focus whose folder did not arrive', async () => {
    localStorage.setItem('om2tab.sidebarFocus', JSON.stringify(D))
    const boot = installBoot()
    const store = useSessionsStore()
    const init = store.init()
    await flushPromises()
    await boot.chunk(1, [folder(A, 's1')])
    boot.done(false)
    boot.finish([folder(A, 's1')])
    await init
    await flushPromises()
    expect(store.sidebarFocus).toBe(D)
  })

  it('overlays survive a chunk sequence and the done commit', async () => {
    const boot = installBoot()
    const store = useSessionsStore()
    const init = store.init()
    await flushPromises()
    await boot.chunk(1, [folder(A, 's1', 's2')])

    // Hook-driven runtime state lands on rows the first chunk brought in.
    store.applyTaskState('s1', 'working')
    store.applyTaskState('s2', 'failed', { failureReason: 'rate_limit', resetsAt: 1234 })
    const s1 = store.folders.find((f) => f.path === A)!.sessions.find((x) => x.sessionId === 's1')!
    s1.aiSummary = { title: 'auth refactor', summary: 'Refactors auth.' }

    // A later chunk re-sends the same folder and rows fresh from disk, without any overlay.
    await boot.chunk(2, [folder(A, 's1', 's2', 's3'), folder(B, 's4')])
    const rows = (): Record<string, Row> =>
      Object.fromEntries(
        store.folders.find((f) => f.path === A)!.sessions.map((x) => [x.sessionId, x as Row])
      )
    expect(rows().s1.taskState).toBe('working')
    expect(rows().s1.aiSummary).toEqual({ title: 'auth refactor', summary: 'Refactors auth.' })
    expect(rows().s2.failureReason).toBe('rate_limit')
    expect(rows().s2.resetsAt).toBe(1234)

    boot.done(true)
    boot.finish([folder(A, 's1', 's2', 's3'), folder(B, 's4')])
    await init
    expect(rows().s1.taskState).toBe('working')
    expect(rows().s1.aiSummary).toEqual({ title: 'auth refactor', summary: 'Refactors auth.' })
    expect(rows().s2.failureReason).toBe('rate_limit')
    expect(rows().s2.resetsAt).toBe(1234)
  })

  it('a failed scan keeps the streamed folders and skips the strict reconcile', async () => {
    const boot = installBoot()
    const store = useSessionsStore()
    const init = store.init()
    await flushPromises()
    await boot.chunk(1, [folder(A, 's1'), folder(B, 's2')])

    // Main's scan failed: done carries ok: false, and the list it resolves with is the empty fallback.
    boot.done(false)
    boot.finish([])
    await init
    expect(paths(store)).toEqual([A, B])
    expect(ids(store, A)).toEqual(['s1'])
    expect(store.foldersLoading).toBe(false)
    expect(store.foldersScanFailed).toBe(true)

    // Retry: a later full scan that succeeds clears the failure and reconciles strictly.
    ;(window.api as unknown as { rescan: unknown }).rescan = vi.fn(async () => [folder(A, 's1')])
    await store.retryFoldersScan()
    expect(store.foldersScanFailed).toBe(false)
    expect(paths(store)).toEqual([A])
  })
})
