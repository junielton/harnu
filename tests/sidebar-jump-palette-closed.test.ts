// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { i18n } from '@renderer/i18n'
import SidebarJumpPalette from '../src/renderer/src/components/SidebarJumpPalette.vue'
import { useSessionsStore } from '../src/renderer/src/stores/sessions'
import { useUiStore } from '../src/renderer/src/stores/ui'
import type { FolderEntry } from '../src/preload'

/**
 * BUG-391: the jump palette is always mounted, and a query left behind by a jump kept its search
 * subscribed to the fleet: every session update rebuilt the Fuse index and searched everything, with
 * nothing on screen. These tests count the REAL Fuse's index builds and searches.
 */

const fuse = vi.hoisted(() => ({ builds: 0, searches: 0 }))

vi.mock('fuse.js', async (importOriginal) => {
  const { default: Real } = await importOriginal<typeof import('fuse.js')>()
  class CountingFuse<T> extends Real<T> {
    constructor(...args: ConstructorParameters<typeof Real<T>>) {
      super(...args)
      fuse.builds++
    }
    override search(...args: Parameters<InstanceType<typeof Real<T>>['search']>) {
      fuse.searches++
      return super.search(...args)
    }
  }
  return { default: CountingFuse }
})

vi.mock('../src/renderer/src/lib/notification-sound', () => ({ playNotificationSound: vi.fn() }))

function session(id: string, summary: string): FolderEntry['sessions'][number] {
  return {
    sessionId: id,
    summary,
    firstPrompt: '',
    modified: '2026-09-04T10:00:00.000Z',
    status: 'idle',
    taskState: 'idle'
  } as unknown as FolderEntry['sessions'][number]
}

const DISK: FolderEntry[] = [
  {
    path: '/repos/www',
    alias: 'www',
    gitBranch: 'main',
    repoId: '/repos/www',
    isMainWorktree: true,
    sessions: [session('s-1', 'Migrate www checkout')]
  },
  {
    path: '/repos/api-gateway',
    alias: 'api-gateway',
    gitBranch: 'main',
    sessions: [session('s-2', 'Rate-limit middleware')]
  },
  { path: '/repos/www-org-b', alias: 'www-org-b', gitBranch: 'main', sessions: [] }
] as unknown as FolderEntry[]

const HIDDEN = ['/repos/www-org-b']

const none = (): (() => void) => () => {}
function stubApi(): void {
  const known: Record<string, unknown> = {
    foldersLoad: vi.fn(async () => structuredClone(DISK)),
    userProjectsList: vi.fn(async () => ({ projects: [], hiddenPaths: HIDDEN })),
    userProjectsUnhide: vi.fn(async () => ({ projects: [], hiddenPaths: [] })),
    orchestratorListArmed: vi.fn(async () => []),
    probeGit: vi.fn(async () => [])
  }
  ;(window as unknown as { api: unknown }).api = new Proxy(known, {
    get: (t, key: string) => t[key] ?? (key.startsWith('on') ? none : vi.fn(async () => null))
  })
}

let wrapper: VueWrapper | null = null

async function openPalette() {
  const sessions = useSessionsStore()
  await sessions.reloadModel()
  const ui = useUiStore()
  wrapper = mount(SidebarJumpPalette, { attachTo: document.body, global: { plugins: [i18n] } })
  ui.openSidebarJumpPalette()
  await flushPromises()
  return { w: wrapper, sessions, ui }
}

type Palette = Awaited<ReturnType<typeof openPalette>>

async function type(w: VueWrapper, q: string): Promise<void> {
  await w.get('[data-sidebar-jump-input]').setValue(q)
  await flushPromises()
}

async function press(key: string): Promise<void> {
  window.dispatchEvent(new KeyboardEvent('keydown', { key }))
  await flushPromises()
}

async function clickResult(w: VueWrapper, id: string): Promise<void> {
  await w.get(`[data-jump-id="${id}"]`).trigger('click')
  await flushPromises()
}

/** Five fleet updates, each flushed on its own, the way watcher events arrive. */
async function updateSessions(sessions: Palette['sessions']): Promise<void> {
  for (let i = 0; i < 5; i++) {
    const s = sessions.folders.find((f) => f.path === '/repos/www')!.sessions[0]
    s.summary = `Migrate www checkout ${i}`
    s.modified = `2026-09-04T11:00:0${i}.000Z`
    await flushPromises()
  }
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
  setActivePinia(createPinia())
  localStorage.clear()
  stubApi()
  // jsdom has neither; the store's reveal/flash path after a jump uses both.
  ;(globalThis as unknown as { CSS?: unknown }).CSS = { escape: (v: string) => v }
  Element.prototype.scrollIntoView = (): void => {}
})

afterEach(() => {
  wrapper?.unmount()
  wrapper = null
  delete (window as unknown as { api?: unknown }).api
  vi.useRealTimers()
})

describe('a closed jump palette costs nothing (BUG-391 AC-1)', () => {
  const exits: Array<[string, (p: Palette) => Promise<void>]> = [
    ['a folder jump', ({ w }) => clickResult(w, 'folder:/repos/www')],
    ['a session jump', ({ w }) => clickResult(w, 'session:s-1')],
    ['"Unhide & go"', ({ w }) => clickResult(w, 'hidden:/repos/www-org-b')],
    ['↵', () => press('Enter')],
    ['Esc', () => press('Escape')],
    ['⇥ as a tree filter', () => press('Tab')],
    [
      'an outside click',
      async () => {
        document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))
        await flushPromises()
      }
    ],
    [
      'the store closing it (search button, chord)',
      async ({ ui }) => {
        ui.closeSidebarJumpPalette()
        await flushPromises()
      }
    ],
    [
      'another surface opening over it',
      async ({ ui }) => {
        ui.openPalette()
        await flushPromises()
      }
    ]
  ]

  it.each(exits)('after %s, session updates search nothing', async (_name, exit) => {
    const p = await openPalette()
    await type(p.w, 'www')
    expect(fuse.searches).toBeGreaterThan(0)

    await exit(p)
    expect(p.ui.sidebarJumpPalette.open).toBe(false)

    fuse.builds = 0
    fuse.searches = 0
    await updateSessions(p.sessions)
    await vi.advanceTimersByTimeAsync(10_000)
    await flushPromises()

    expect(fuse).toEqual({ builds: 0, searches: 0 })
  })

  it('closed in the middle of a burst, it runs nothing afterwards', async () => {
    const p = await openPalette()
    await type(p.w, 'www')
    await updateSessions(p.sessions)
    await press('Escape')

    fuse.builds = 0
    fuse.searches = 0
    await vi.advanceTimersByTimeAsync(10_000)
    await updateSessions(p.sessions)
    await flushPromises()

    expect(fuse).toEqual({ builds: 0, searches: 0 })
  })
})

function resultIds(w: VueWrapper): string[] {
  return w.findAll('[data-sidebar-jump-result]').map((r) => r.attributes('data-jump-id')!)
}

describe('an open jump palette follows the fleet without searching per update (BUG-391 AC-2)', () => {
  it('coalesces a burst of session updates and still ends on the latest fleet', async () => {
    const p = await openPalette()
    await type(p.w, 'www')
    expect(resultIds(p.w)).not.toContain('session:s-2')

    fuse.builds = 0
    fuse.searches = 0
    await updateSessions(p.sessions)
    // Arrives inside the burst: it must show up without another keystroke.
    p.sessions.folders.find((f) => f.path === '/repos/api-gateway')!.sessions[0].summary =
      'www gateway notes'
    await updateSessions(p.sessions)
    await vi.advanceTimersByTimeAsync(10_000)
    await flushPromises()

    // Ten updates: at most one run at the start of the burst and one at its end,
    // each one search per collection (folders, hidden, sessions).
    expect(fuse.builds).toBeLessThanOrEqual(2)
    expect(fuse.searches).toBeLessThanOrEqual(6)
    expect(resultIds(p.w)).toContain('session:s-2')
    expect(p.w.get('[data-jump-id="session:s-1"]').text()).toContain('checkout 4')
  })

  it('searches the fleet of NOW when reopened, without waiting', async () => {
    const p = await openPalette()
    await type(p.w, 'www')
    await updateSessions(p.sessions)
    await press('Escape')

    p.sessions.folders.find((f) => f.path === '/repos/api-gateway')!.sessions[0].summary =
      'www gateway notes'
    await flushPromises()
    p.ui.openSidebarJumpPalette()
    await flushPromises()
    await type(p.w, 'www')

    expect(resultIds(p.w)).toContain('session:s-2')
  })
})

describe('recent searches keep what the jump saw (BUG-391 AC-3)', () => {
  const paths: Array<[string, (p: Palette) => Promise<void>]> = [
    ['a click', ({ w }) => clickResult(w, 'folder:/repos/www')],
    ['↵', () => press('Enter')],
    ['⇥', () => press('Tab')]
  ]

  it.each(paths)('records the query and hit counts on %s', async (_name, exit) => {
    const p = await openPalette()
    await type(p.w, 'www')
    expect(resultIds(p.w)).toEqual(['folder:/repos/www', 'hidden:/repos/www-org-b', 'session:s-1'])

    await exit(p)

    expect(p.sessions.recentJumpSearches).toEqual([
      { query: 'www', folders: 1, hidden: 1, sessions: 1 }
    ])
  })
})
