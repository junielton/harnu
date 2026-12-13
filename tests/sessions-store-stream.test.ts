// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { flushPromises } from '@vue/test-utils'
import { setActivePinia, createPinia } from 'pinia'
import { useSessionsStore } from '../src/renderer/src/stores/sessions'
import type { FolderEntry } from '../src/preload'
import { encodePathToSlug } from '../src/renderer/src/lib/folder-slug'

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
  /** The first `foldersLoad` rejects outright (an IPC failure, not a scan that resolved with ok: false). */
  fail: (err: Error) => void
  fleetChanged: (full?: boolean) => void
  projectAdded: () => void
  /** Fire any other channel the store subscribed to (`onX`); a channel not subscribed yet drops it, as IPC does. */
  emit: (channel: string, payload: unknown) => void
  load: ReturnType<typeof vi.fn>
}

function installBoot(projects: Array<{ path: string }> = []): Boot {
  let chunkCb: ((p: { seq: number; folders: FolderEntry[] }) => void) | null = null
  let doneCb: ((p: { ok: boolean }) => void) | null = null
  let fleetCb: ((p: { version: number; slugs: string[]; full: boolean }) => void) | null = null
  let addedCb: ((p: unknown) => void) | null = null
  const listeners: Record<string, ((p: unknown) => void) | undefined> = {}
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
      if (!key.startsWith('on')) return vi.fn(async () => null)
      return (cb: (p: unknown) => void) => {
        listeners[key] = cb
        return () => {
          if (listeners[key] === cb) delete listeners[key]
        }
      }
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
    fail: (err) => first.reject(err),
    fleetChanged: (full = true) => fleetCb?.({ version: 1, slugs: [], full }),
    projectAdded: () => addedCb?.({}),
    emit: (channel, payload) => listeners[channel]?.(payload),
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
    localStorage.setItem('om2tab.sidebarFocusMode', 'true')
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

  it('a missing Focus target falls back to the first folder on done, not before', async () => {
    localStorage.setItem('om2tab.sidebarFocusMode', 'true')
    localStorage.setItem('om2tab.sidebarFocus', JSON.stringify(D))
    const boot = installBoot([{ path: B }, { path: A }])
    const store = useSessionsStore()
    store.folderSort = 'name'
    const init = store.init()
    await flushPromises()
    const folders = [folder(B, 's2'), folder(A, 's1')]
    await boot.chunk(1, folders)
    await flushPromises()
    expect(store.sidebarFocus).toBe(D)
    boot.done(true)
    boot.finish(folders)
    await init
    await flushPromises()
    expect(store.sidebarTree.map((node) => node.primary.path)).toEqual([A, B])
    expect(store.sidebarFocusMode).toBe(true)
    expect(store.sidebarFocus).toBe(A)
    expect(store.drawnTree.map((node) => node.primary.path)).toEqual([A])
  })

  it('a failed scan keeps a focus whose folder did not arrive', async () => {
    localStorage.setItem('om2tab.sidebarFocusMode', 'true')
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

/**
 * stp-6: events main sends while the first load is still streaming must reach the sidebar. The worktree
 * tracker emits a repo's listing only when it changes, and the PID registry seeds its states once at boot,
 * so a listener wired after the load loses them for good.
 */
describe('sessions store — events sent during the first load (stp-6)', () => {
  const NOW = new Date().toISOString()
  const R = '/w/repo'
  const RID = '/w/repo/.git'
  const repoFolder = (path: string, id: string, main: boolean): FolderEntry =>
    ({
      ...folder(path),
      sessions: [session(id, path, NOW)],
      repoId: RID,
      isMainWorktree: main,
      gitBranch: main ? 'main' : path.split('-').pop()
    }) as FolderEntry
  const root = (): FolderEntry => repoFolder(R, 'r1', true)
  const linked = (): FolderEntry => repoFolder(`${R}-b`, 'b1', false)
  const listing = {
    repoId: RID,
    entries: [
      { path: R, branch: 'main', isMainWorktree: true, locked: false },
      { path: `${R}-b`, branch: 'b', isMainWorktree: false, locked: false },
      { path: `${R}-c`, branch: 'c', isMainWorktree: false, locked: false },
      { path: `${R}-d`, branch: 'd', isMainWorktree: false, locked: false }
    ]
  }
  const complete = (): FolderEntry[] => [root(), folder(A, 's1'), linked()]
  const settle = (ms = 650): Promise<void> => new Promise((r) => setTimeout(r, ms))

  /** What the sidebar shows: top-level rows, each repo group with its members, and the git-listed rows. */
  function shape(store: ReturnType<typeof useSessionsStore>): string[] {
    const nodes = store.visibleFolders.map((n) =>
      'kind' in n && n.kind === 'folder-group'
        ? `group ${n.id}: ${n.folders
            .map((f) => f.path)
            .sort()
            .join(', ')}`
        : (n as { path: string }).path
    )
    const listed = store.folders
      .filter((f) => f.gitListed)
      .map((f) => `listed ${f.path}`)
      .sort()
    return [...nodes.sort(), ...listed]
  }

  type When = 'before the first chunk' | 'between chunks' | 'before done' | 'after done'

  /** One streamed boot of `complete()` in two chunks, with the listing sent at `when` (or after the load). */
  async function bootWithListing(when: When | 'after the load'): Promise<string[]> {
    const boot = installBoot()
    const store = useSessionsStore()
    const init = store.init()
    await flushPromises()
    const send = (): void => boot.emit('onWorktreesChanged', listing)

    if (when === 'before the first chunk') send()
    await boot.chunk(1, [root()])
    await settle() // the known-repo set is sent to main mid-stream (500 ms debounce)
    if (when === 'between chunks') send()
    await boot.chunk(2, [folder(A, 's1'), linked()])
    if (when === 'before done') send()
    boot.done(true)
    if (when === 'after done') send()
    boot.finish(complete())
    await init
    await settle()
    if (when === 'after the load') {
      send()
      await flushPromises()
    }
    return shape(store)
  }

  it('AC-1: a listing sent after the load shows the placeholders and the repo group (control)', async () => {
    const after = await bootWithListing('after the load')
    expect(after).toEqual(
      expect.arrayContaining([
        `group ${RID}: ${[R, `${R}-b`, `${R}-c`, `${R}-d`].join(', ')}`,
        `listed ${R}-c`,
        `listed ${R}-d`
      ])
    )
  })

  it.each<When>(['before the first chunk', 'between chunks', 'before done', 'after done'])(
    'AC-1: a listing sent %s ends with the same rows and groups as one sent after the load',
    async (when) => {
      const control = await bootWithListing('after the load')
      setActivePinia(createPinia())
      localStorage.clear()
      expect(await bootWithListing(when)).toEqual(control)
    }
  )

  it('AC-2: a registry status sent before its folder arrived shows once the row lands', async () => {
    const boot = installBoot()
    const store = useSessionsStore()
    const init = store.init()
    await flushPromises()

    boot.emit('onSessionRegistry', {
      sessionId: 'x1',
      taskState: 'needs-input',
      updatedAt: Date.now()
    })
    await boot.chunk(1, [folder(A, 's1')])
    await boot.chunk(2, [folder(B, 'x1')])
    boot.done(true)
    boot.finish([folder(A, 's1'), folder(B, 'x1')])
    await init
    expect(store.registryStates.get('x1')).toBe('needs-input')
    expect(store.fleetStateFor('x1')).toBe('needs-you')
  })

  it('AC-2: the newer registry status for a session wins over an older one sent during the load', async () => {
    const boot = installBoot()
    const store = useSessionsStore()
    const init = store.init()
    await flushPromises()

    const t = Date.now()
    boot.emit('onSessionRegistry', { sessionId: 'x1', taskState: 'working', updatedAt: t })
    await boot.chunk(1, [folder(B, 'x1')])
    boot.emit('onSessionRegistry', { sessionId: 'x1', taskState: 'needs-input', updatedAt: t + 1 })
    boot.emit('onSessionRegistry', { sessionId: 'x2', taskState: 'working', updatedAt: t })
    boot.emit('onSessionRegistry', { sessionId: 'x2', taskState: null })
    boot.done(true)
    boot.finish([folder(B, 'x1', 'x2')])
    await init
    expect(store.registryStates.get('x1')).toBe('needs-input')
    expect(store.registryStates.has('x2')).toBe(false)
  })

  it('AC-2: a hook status sent before its folder arrived shows once the row lands, newest first', async () => {
    const boot = installBoot()
    const store = useSessionsStore()
    const init = store.init()
    await flushPromises()
    const row = (id: string): Row =>
      store.folders.flatMap((f) => f.sessions).find((x) => x.sessionId === id) as Row

    const t = Date.now()
    // h1 has no row yet when both of its events arrive: the second one wins.
    boot.emit('onHook', { sessionId: 'h1', taskState: 'working', ts: t })
    boot.emit('onHook', { sessionId: 'h1', taskState: 'needs-input', ts: t + 1 })
    // h2: an event arrives before its row, a newer one after it landed; the held older one must not win.
    boot.emit('onHook', { sessionId: 'h2', taskState: 'working', ts: t })
    await boot.chunk(1, [folder(A, 'h2')])
    boot.emit('onHook', { sessionId: 'h2', taskState: 'completed', ts: t + 2 })
    await boot.chunk(2, [folder(B, 'h1')])
    boot.done(true)
    boot.finish([folder(A, 'h2'), folder(B, 'h1')])
    await init
    expect(row('h1').taskState).toBe('needs-input')
    expect(row('h2').taskState).toBe('completed')
  })

  it('AC-4: a session removed during the load, after the scan read it, is gone once the load ends', async () => {
    const boot = installBoot()
    const store = useSessionsStore()
    const init = store.init()
    await flushPromises()
    await boot.chunk(1, [folder(A, 's1', 's2')])

    boot.emit('onSessionRemoved', { slug: encodePathToSlug(A), sessionId: 's2' })
    await flushPromises()
    expect(ids(store, A)).toEqual(['s1', 's2']) // nothing acts on the partial list
    boot.done(true)
    boot.finish([folder(A, 's1', 's2')]) // the scan had read s2 before it went
    await init
    expect(ids(store, A)).toEqual(['s1'])
  })

  it('AC-4: a first load that rejects still applies what it held, then fails as before', async () => {
    const boot = installBoot()
    const store = useSessionsStore()
    const init = store.init()
    await flushPromises()
    await boot.chunk(1, [folder(A, 's1', 's2')])

    boot.emit('onSessionRemoved', { slug: encodePathToSlug(A), sessionId: 's2' })
    await flushPromises()
    boot.fail(new Error('folders:load rejected'))
    await expect(init).rejects.toThrow('folders:load rejected')
    await flushPromises()
    expect(ids(store, A)).toEqual(['s1'])
    expect(store.foldersLoading).toBe(false)
  })

  it('AC-4: an index update during the load reloads once after it, never a partial list', async () => {
    const boot = installBoot()
    const store = useSessionsStore()
    const init = store.init()
    await flushPromises()
    await boot.chunk(1, [folder(A, 's1')])
    boot.emit('onIndexUpdated', {})
    await flushPromises()
    expect(boot.load).toHaveBeenCalledTimes(1)
    boot.done(true)
    boot.finish([folder(A, 's1')])
    await init
    await vi.waitFor(() => expect(boot.load).toHaveBeenCalledTimes(2), { timeout: 3000 })
  })

  it('AC-4: a subagent and a degraded watcher reported during the load are shown after it', async () => {
    const boot = installBoot()
    const store = useSessionsStore()
    const init = store.init()
    await flushPromises()

    boot.emit('onSubagentUpdated', {
      slug: A,
      parentSessionId: 's1',
      agentId: 'ag1',
      meta: { agentType: 'explore' }
    })
    boot.emit('onWatcherDegraded', { code: 'ENOSPC', message: 'no watchers left' })
    await boot.chunk(1, [folder(A, 's1')])
    boot.done(true)
    boot.finish([folder(A, 's1')])
    await init
    const s1 = store.folders.find((f) => f.path === A)!.sessions[0]
    expect(s1.agents?.map((a) => a.agentId)).toEqual(['ag1'])
    expect(store.watcherStatus).toMatchObject({ degraded: true, code: 'ENOSPC' })
  })

  describe('AC-5: the registry seed main sent before the page existed (delta 1)', () => {
    const T = Date.now()
    /** Main's snapshot, as `claude:sessionRegistry:list` answers; its seed events were never received. */
    function withSnapshot(
      boot: Boot,
      snapshot: Promise<Array<{ sessionId: string; taskState: string; updatedAt?: number }>>
    ): ReturnType<typeof vi.fn> {
      const list = vi.fn(() => snapshot)
      ;(window.api as unknown as { sessionRegistryList: unknown }).sessionRegistryList = list
      return list
    }

    async function bootOnce(
      snapshot: Promise<Array<{ sessionId: string; taskState: string; updatedAt?: number }>>,
      during?: (boot: Boot) => Promise<void>
    ): Promise<{ store: ReturnType<typeof useSessionsStore>; list: ReturnType<typeof vi.fn> }> {
      const boot = installBoot()
      const list = withSnapshot(boot, snapshot)
      const store = useSessionsStore()
      const init = store.init()
      await flushPromises()
      await boot.chunk(1, [folder(A, 's1')])
      await during?.(boot)
      await boot.chunk(2, [folder(B, 'busy1')]) // the row lands late, the registry file never changes
      boot.done(true)
      boot.finish([folder(A, 's1'), folder(B, 'busy1')])
      await init
      await flushPromises()
      return { store, list }
    }

    it('a session working before Harnu started shows working once its row lands, and after a window reload', async () => {
      const snap = [{ sessionId: 'busy1', taskState: 'working', updatedAt: T }]
      const first = await bootOnce(Promise.resolve(snap))
      expect(first.list).toHaveBeenCalledTimes(1)
      expect(first.store.registryStates.get('busy1')).toBe('working')
      expect(first.store.fleetStateFor('busy1')).toBe('working')

      // Window reload: a fresh renderer, main still holds the same snapshot and sends nothing new.
      setActivePinia(createPinia())
      const reloaded = await bootOnce(Promise.resolve(snap))
      expect(reloaded.store.registryStates.get('busy1')).toBe('working')
      expect(reloaded.store.fleetStateFor('busy1')).toBe('working')
    })

    it('a pushed status newer than the pulled one wins; an older push does not', async () => {
      const pull =
        Promise.withResolvers<Array<{ sessionId: string; taskState: string; updatedAt?: number }>>()
      const { store } = await bootOnce(pull.promise, async (boot) => {
        // Pushes reach the store before the pull answers.
        boot.emit('onSessionRegistry', {
          sessionId: 'busy1',
          taskState: 'needs-input',
          updatedAt: T + 5
        })
        boot.emit('onSessionRegistry', { sessionId: 'old1', taskState: 'idle', updatedAt: T - 5 })
        boot.emit('onSessionRegistry', { sessionId: 'gone1', taskState: null })
        pull.resolve([
          { sessionId: 'busy1', taskState: 'working', updatedAt: T },
          { sessionId: 'old1', taskState: 'working', updatedAt: T },
          { sessionId: 'gone1', taskState: 'working', updatedAt: T }
        ])
        await flushPromises()
      })
      expect(store.registryStates.get('busy1')).toBe('needs-input')
      expect(store.registryStates.get('old1')).toBe('working')
      expect(store.registryStates.has('gone1')).toBe(false)
    })
  })
})

/**
 * S-3 (spec 2026-12-01-fast-cold-boot, AC-26 and the renderer half of AC-25): the first chunk carries head
 * rows (`derivation: 'head'`, provisional title, neutral derived fields) and a later chunk re-sends the same
 * folders fully scraped. The later chunk must upgrade those rows where they stand.
 */
describe('sessions store — a short first chunk upgraded by a later one (S-3)', () => {
  /** A head row: what a 64 KB read of a large transcript yields. */
  function headRow(id: string, projectPath: string): Row {
    return {
      ...session(id, projectPath),
      summary: '',
      firstPrompt: `first prompt of ${id}`,
      messageCount: 0,
      transcriptState: 'unknown',
      awaySummary: '',
      whatsHappening: '',
      ctxPct: null,
      derivation: 'head'
    } as Row
  }
  /** The same row once fully scraped. */
  function fullRow(id: string, projectPath: string): Row {
    return {
      ...session(id, projectPath),
      summary: `title of ${id}`,
      firstPrompt: `first prompt of ${id}`,
      messageCount: 7,
      transcriptState: 'working',
      awaySummary: 'away',
      whatsHappening: 'doing things',
      ctxPct: 42,
      agents: [
        {
          agentId: `${id}-agent`,
          parentSessionId: id,
          fullPath: `${projectPath}/${id}/subagents/agent-x.jsonl`,
          fileMtime: 1,
          agentType: 'Explore',
          description: '',
          skill: '',
          plugin: '',
          model: '',
          task: '',
          status: 'done',
          created: '2026-12-01T10:00:00.000Z',
          modified: '2026-12-01T10:00:00.000Z'
        }
      ]
    } as Row
  }
  const withRows = (path: string, rows: Row[]): FolderEntry =>
    ({ ...folder(path), sessions: rows }) as FolderEntry
  const row = (s: ReturnType<typeof useSessionsStore>, p: string, id: string): Row =>
    s.folders.find((f) => f.path === p)!.sessions.find((x) => x.sessionId === id) as Row

  it('a later chunk upgrades a head row in place', async () => {
    const boot = installBoot()
    const store = useSessionsStore()
    const init = store.init()
    await flushPromises()

    // Chunk 1: s1 and s3 head rows, s2 already full (a small file read whole, or a live session).
    await boot.chunk(1, [
      withRows(A, [headRow('s1', A), fullRow('s2', A)]),
      withRows(B, [headRow('s3', B)])
    ])
    const alpha = store.folders.find((f) => f.path === A)!
    const s1 = row(store, A, 's1')
    const s2 = row(store, A, 's2')
    expect(s1.derivation).toBe('head')

    // Runtime overlays land on the head rows before the full scrape arrives.
    store.applyTaskState('s1', 'working')
    store.applyTaskState('s3', 'failed', { failureReason: 'rate_limit', resetsAt: 99 })
    s1.aiSummary = { title: 'auth refactor', summary: 'Refactors auth.' }

    // Chunk 2: the same folders fully scraped; s2 comes back as a head row and must not win.
    await boot.chunk(2, [
      withRows(A, [fullRow('s1', A), headRow('s2', A)]),
      withRows(B, [fullRow('s3', B)])
    ])
    expect(paths(store)).toEqual([A, B])
    expect(ids(store, A)).toEqual(['s1', 's2'])
    expect(store.folders.find((f) => f.path === A)).toBe(alpha)
    expect(row(store, A, 's1')).toBe(s1) // the same row, upgraded where it stands
    expect(row(store, A, 's2')).toBe(s2)

    // s1 now carries the full scrape and no head marker...
    expect(s1).not.toHaveProperty('derivation')
    expect(s1.summary).toBe('title of s1')
    expect(s1.messageCount).toBe(7)
    expect(s1.transcriptState).toBe('working')
    expect(s1.ctxPct).toBe(42)
    expect(s1.agents.map((a) => a.agentId)).toEqual(['s1-agent'])
    // ...and keeps its runtime overlays.
    expect(s1.taskState).toBe('working')
    expect(s1.aiSummary).toEqual({ title: 'auth refactor', summary: 'Refactors auth.' })
    const s3 = row(store, B, 's3')
    expect(s3).not.toHaveProperty('derivation')
    expect(s3.summary).toBe('title of s3')
    expect(s3.failureReason).toBe('rate_limit')
    expect(s3.resetsAt).toBe(99)
    // A fully scraped row is never replaced by a head one.
    expect(s2).not.toHaveProperty('derivation')
    expect(s2.summary).toBe('title of s2')
    expect(s2.transcriptState).toBe('working')
    expect(s2.agents).toHaveLength(1)

    // AC-25, renderer half: at `done` every row equals the complete list, with no head marker left.
    const complete = [
      withRows(A, [fullRow('s1', A), fullRow('s2', A)]),
      withRows(B, [fullRow('s3', B)])
    ]
    boot.done(true)
    boot.finish(complete)
    await init
    expect(paths(store)).toEqual([A, B])
    expect(ids(store, A)).toEqual(['s1', 's2'])
    for (const f of complete)
      for (const want of f.sessions) {
        const got = row(store, f.path, want.sessionId) as unknown as Record<string, unknown>
        for (const [k, v] of Object.entries(want))
          expect(got[k], `${want.sessionId}.${k}`).toEqual(v)
        expect(got).not.toHaveProperty('derivation')
      }
    expect(s1.taskState).toBe('working')
  })

  it('a head chunk and its upgrade held back into one apply end as the upgrade', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    const boot = installBoot()
    const store = useSessionsStore()
    const init = store.init()
    await flushPromises()

    const big = Array.from({ length: 200 }, (_, k) => folder(`/w/big${k}`, `b${k}`))
    await boot.chunk(1, big)
    // Both small next to what is shown, so they are held back and applied together.
    await boot.chunk(2, [withRows(C, [headRow('c1', C)])])
    await boot.chunk(3, [withRows(C, [fullRow('c1', C)])])
    await vi.advanceTimersByTimeAsync(2000)
    await flushPromises()
    expect(store.folders.filter((f) => f.path === C)).toHaveLength(1)
    const c1 = row(store, C, 'c1')
    expect(c1).not.toHaveProperty('derivation')
    expect(c1.summary).toBe('title of c1')
    expect(ids(store, C)).toEqual(['c1'])

    boot.done(true)
    boot.finish([...big, withRows(C, [fullRow('c1', C)])])
    await init
    expect(row(store, C, 'c1')).toBe(c1)
  })
})
