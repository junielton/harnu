// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { setActivePinia, createPinia } from 'pinia'
import { nextTick } from 'vue'
import { useSessionsStore, type Session } from '../src/renderer/src/stores/sessions'
import { useLayoutStore } from '../src/renderer/src/stores/layout'
import { useUiStore } from '../src/renderer/src/stores/ui'
import { hostViews } from '../src/renderer/src/lib/visible-sessions'
import { BOOT_SETTLE_MS, startFleetArrival } from '../src/renderer/src/lib/fleet-arrival'
import type { TaskState } from '../src/preload'

/**
 * Tabs shell S-4 (spec "The Fleet" → "Opens by itself", AC-14, AC-15). Drives the real sessions, layout
 * and ui stores through the same wiring App.vue starts. Neutral vocabulary only.
 */

const MINUTE = 60_000
const FOLDER = '/w/org-a/api-gateway'

function stubApi(): void {
  const none = (): (() => void) => () => {}
  ;(window as unknown as { api: unknown }).api = new Proxy({} as Record<string, unknown>, {
    get: (target, key: string) => {
      if (key in target) return target[key]
      return key.startsWith('on') ? none : vi.fn(async () => null)
    }
  })
}

function session(sessionId: string, taskState?: TaskState, over: Partial<Session> = {}): Session {
  return {
    sessionId,
    projectPath: FOLDER,
    summary: `Session ${sessionId}`,
    firstPrompt: '',
    created: new Date(Date.now() - MINUTE).toISOString(),
    modified: new Date().toISOString(),
    status: 'idle',
    resumable: true,
    taskState,
    ...over
  } as Session
}

let stop: (() => void) | null = null

/** A loaded world: the folder with its sessions, the window focused, the boot baseline over. */
async function boot(list: Session[], opts: { settle?: boolean } = {}) {
  const sessions = useSessionsStore()
  sessions.folders.push({
    path: FOLDER,
    alias: 'api-gateway',
    expanded: true,
    sessions: list
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
  } as any)
  sessions.windowFocused = true
  const ui = useUiStore()
  stop = startFleetArrival(sessions, ui)
  sessions.foldersLoading = false
  if (opts.settle !== false) await vi.advanceTimersByTimeAsync(BOOT_SETTLE_MS + 100)
  return { sessions, ui, layout: useLayoutStore() }
}

function set(id: string, over: Partial<Session>): void {
  Object.assign(useSessionsStore().findSessionById(id)!, over)
}

beforeEach(() => {
  vi.useFakeTimers()
  localStorage.clear()
  hostViews.clear()
  setActivePinia(createPinia())
  stubApi()
})

afterEach(() => {
  stop?.()
  stop = null
  hostViews.clear()
  vi.useRealTimers()
})

describe('the Fleet opens by itself (AC-14)', () => {
  it('opens for a new urgent session', async () => {
    // Each case: a fresh world, one session the operator cannot see turns urgent.
    const cases: Array<{
      name: string
      to: Partial<Session>
      before?: (w: Awaited<ReturnType<typeof boot>>) => void
    }> = [
      { name: 'needs input', to: { taskState: 'needs-input' } },
      { name: 'failed', to: { taskState: 'failed' } },
      {
        name: 'stuck (no sign of life for 3 minutes)',
        to: { taskState: 'working', modified: new Date(Date.now() - 10 * MINUTE).toISOString() }
      },
      {
        name: 'the filter hides needs input',
        to: { taskState: 'needs-input' },
        before: (w) => w.layout.toggleFleetState('needs-input')
      },
      {
        name: 'a full-area view covers the tabs',
        to: { taskState: 'needs-input' },
        before: () => hostViews.set('main', { hostId: 'main', sessionId: 'b1', covered: true })
      },
      {
        name: 'on screen, but the window is not focused',
        to: { taskState: 'needs-input' },
        before: (w) => {
          hostViews.set('main', { hostId: 'main', sessionId: 'b1', covered: false })
          w.sessions.windowFocused = false
        }
      }
    ]
    for (const c of cases) {
      stop?.()
      hostViews.clear()
      setActivePinia(createPinia())
      const w = await boot([session('a1'), session('b1')])
      c.before?.(w)
      await nextTick()
      expect(w.ui.fleetPanelOpen, c.name).toBe(false)

      set('b1', c.to)
      await vi.advanceTimersByTimeAsync(2_000)
      expect(w.ui.fleetPanelOpen, c.name).toBe(true)
      expect(w.ui.fleetPanelOpenedByArrival, c.name).toBe(true)
    }
  })

  it('does not open for a session the operator is looking at', async () => {
    const w = await boot([session('a1'), session('b1')])
    // b1 is shown, nothing covers it, the window has the focus: it is seen, not an arrival.
    hostViews.set('main', { hostId: 'main', sessionId: 'b1', covered: false })
    await nextTick()
    set('b1', { taskState: 'needs-input' })
    await vi.advanceTimersByTimeAsync(5_000)
    expect(w.ui.fleetPanelOpen).toBe(false)

    // Seen while urgent: switching away later does not announce it.
    hostViews.set('main', { hostId: 'main', sessionId: 'a1', covered: false })
    await vi.advanceTimersByTimeAsync(5_000)
    expect(w.ui.fleetPanelOpen).toBe(false)
  })
})
