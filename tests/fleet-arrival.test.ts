// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { setActivePinia, createPinia } from 'pinia'
import { nextTick } from 'vue'
import { useSessionsStore, type Session } from '../src/renderer/src/stores/sessions'
import { useLayoutStore } from '../src/renderer/src/stores/layout'
import { useUiStore } from '../src/renderer/src/stores/ui'
import { hostViews } from '../src/renderer/src/lib/visible-sessions'
import { startFleetArrival } from '../src/renderer/src/lib/fleet-arrival'
import type { PendingApprovalWire, TaskState } from '../src/preload'

/**
 * Tabs shell S-4 (spec "The Fleet" → "Opens by itself", AC-14, AC-15), as revised by BUG-2 (spec
 * `2026-12-04-needs-you-owns-input` S-3, AC-9 to AC-11): only a failed or stuck session opens the panel;
 * a needs-input one belongs to Needs you. Drives the real sessions, layout and ui stores through the same
 * wiring App.vue starts. Neutral vocabulary only.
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

/** A loaded world: the folder with its sessions, the window focused, the first load over. */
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
  if (opts.settle !== false) await vi.advanceTimersByTimeAsync(100)
  return { sessions, ui, layout: useLayoutStore() }
}

function set(id: string, over: Partial<Session>): void {
  Object.assign(useSessionsStore().findSessionById(id)!, over)
}

/** A tool call Harnu holds for the operator, as main streams it (live, or rehydrated at startup). */
function approval(requestId: string, sessionId: string, createdAtMs: number): PendingApprovalWire {
  return {
    requestId,
    sessionId,
    kind: 'permission',
    toolName: 'Bash',
    toolInput: {},
    createdAtMs,
    deadlineMs: createdAtMs + 3_500
  } as unknown as PendingApprovalWire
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
      { name: 'failed', to: { taskState: 'failed' } },
      {
        name: 'stuck (no sign of life for 3 minutes)',
        to: { taskState: 'working', modified: new Date(Date.now() - 10 * MINUTE).toISOString() }
      },
      {
        name: 'the filter hides errored',
        to: { taskState: 'failed' },
        before: (w) => w.layout.toggleFleetState('errored')
      },
      {
        name: 'a full-area view covers the tabs',
        to: { taskState: 'failed' },
        before: () => hostViews.set('main', { hostId: 'main', sessionId: 'b1', covered: true })
      },
      {
        name: 'on screen, but the window is not focused',
        to: { taskState: 'failed' },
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

  it('does not open for needs input', async () => {
    // BUG-2: Needs you owns a session that waits on the operator, a question or a held approval alike.
    // The icon still colours and the panel still lists it as a card, but it never opens by itself.
    const w = await boot([session('a1'), session('b1'), session('c1')])
    w.sessions.applyTaskState('b1', 'needs-input')
    await vi.advanceTimersByTimeAsync(2_000)
    expect(w.sessions.fleetUrgentIds.has('b1')).toBe(true)
    expect(w.ui.fleetPanelOpen).toBe(false)
    // Its "Needs your input" toast is left alone: the Fleet did not open for it.
    expect(w.ui.toasts.some((t) => t.sessionId === 'b1')).toBe(true)

    w.sessions.addPendingApproval(approval('r-c1', 'c1', Date.now()))
    w.sessions.applyTaskState('c1', 'needs-input')
    await vi.advanceTimersByTimeAsync(5_000)
    expect(w.ui.fleetPanelOpen).toBe(false)
  })

  it('needs input does not hold an arrival open', async () => {
    const w = await boot([session('a1'), session('b1'), session('c1')])
    set('a1', { taskState: 'needs-input' })
    set('b1', { taskState: 'failed' })
    await vi.advanceTimersByTimeAsync(2_000)
    expect(w.ui.fleetPanelOpen).toBe(true)
    expect(w.ui.fleetPanelOpenedByArrival).toBe(true)

    // The failure is gone; a1 still needs input. The panel that opened by itself closes.
    set('b1', { taskState: 'completed' })
    await vi.advanceTimersByTimeAsync(100)
    expect(w.sessions.fleetUrgentIds.has('a1')).toBe(true)
    expect(w.ui.fleetPanelOpen).toBe(false)
  })

  it('does not open for a session the operator is looking at', async () => {
    const w = await boot([session('a1'), session('b1')])
    // b1 is shown, nothing covers it, the window has the focus: it is seen, not an arrival.
    hostViews.set('main', { hostId: 'main', sessionId: 'b1', covered: false })
    await nextTick()
    set('b1', { taskState: 'failed' })
    await vi.advanceTimersByTimeAsync(5_000)
    expect(w.ui.fleetPanelOpen).toBe(false)

    // Seen while urgent: switching away later does not announce it.
    hostViews.set('main', { hostId: 'main', sessionId: 'a1', covered: false })
    await vi.advanceTimersByTimeAsync(5_000)
    expect(w.ui.fleetPanelOpen).toBe(false)
  })

  it('opens for a session that first stops seconds after the load', async () => {
    // The first seconds after the load are not a quiet window: a session that fails then, through a live
    // hook, opens the panel like any other.
    const w = await boot([session('a1'), session('b1')], { settle: false })
    await vi.advanceTimersByTimeAsync(5_000)
    w.sessions.applyTaskState('b1', 'failed')
    await vi.advanceTimersByTimeAsync(2_000)
    expect(w.ui.fleetPanelOpen).toBe(true)
    expect(w.ui.fleetPanelOpenedByArrival).toBe(true)
  })

  it('withdraws the toast of the stop it opens for', async () => {
    // A real failure raises its toast and then opens the panel, which says the same. The
    // toast would keep a browser page under it frozen after the operator closed the panel: it leaves.
    const w = await boot([session('a1'), session('b1')])
    w.sessions.applyTaskState('b1', 'failed')
    expect(w.ui.toasts.some((t) => t.sessionId === 'b1')).toBe(true)
    await vi.advanceTimersByTimeAsync(2_000)
    expect(w.ui.fleetPanelOpen).toBe(true)
    expect(w.ui.toasts.some((t) => t.sessionId === 'b1')).toBe(false)
  })

  it('opens again for a session the operator answered that stops again', async () => {
    const w = await boot([session('a1'), session('b1')])
    // b1 fails while hidden: the panel opens, the operator closes it.
    set('b1', { taskState: 'failed' })
    await vi.advanceTimersByTimeAsync(2_000)
    expect(w.ui.fleetPanelOpen).toBe(true)
    w.ui.closeFleetPanel()

    // The operator opens b1, answers, watches it work: that urgency is over.
    hostViews.set('main', { hostId: 'main', sessionId: 'b1', covered: false })
    await nextTick()
    set('b1', { taskState: 'working' })
    await vi.advanceTimersByTimeAsync(30_000)

    // They go back to a1; two minutes later b1 fails again. That is a new stop, not a flicker.
    hostViews.set('main', { hostId: 'main', sessionId: 'a1', covered: false })
    await vi.advanceTimersByTimeAsync(2 * MINUTE)
    set('b1', { taskState: 'failed' })
    await vi.advanceTimersByTimeAsync(2_000)
    expect(w.ui.fleetPanelOpen).toBe(true)
  })
})

describe('the Fleet opens once per arrival (AC-15)', () => {
  it('opens once per arrival', async () => {
    // Already urgent when Harnu starts: the icon colours, the panel stays closed. A state that only
    // loads a moment after the first load (inside the settle) counts as already urgent too.
    const w = await boot(
      [
        session('a1', 'needs-input'),
        session('a2', 'failed'),
        session('a3'),
        // Ended before the restart: its transcript ends on a question, but no process is alive.
        session('a4', undefined, { transcriptState: 'needs-input' }),
        session('b1'),
        session('c1')
      ],
      { settle: false }
    )
    // Restored state that loads a moment after the first load is still old: a request held since before
    // the start, rehydrated 3 s in, only colours the icon. Its age, not a quiet window, says so.
    await vi.advanceTimersByTimeAsync(3_000)
    w.sessions.addPendingApproval(approval('r-a3', 'a3', Date.now() - MINUTE))
    await vi.advanceTimersByTimeAsync(10_000)
    expect([...w.sessions.fleetUrgentIds].sort()).toEqual(['a1', 'a2', 'a3'])
    expect(w.ui.fleetPanelOpen).toBe(false)
    w.sessions.removePendingApproval('r-a3') // it times out; a3 is calm again

    // A blip shorter than a second opens nothing.
    set('b1', { taskState: 'failed' })
    await vi.advanceTimersByTimeAsync(300)
    set('b1', { taskState: 'working' })
    await vi.advanceTimersByTimeAsync(3_000)
    expect(w.ui.fleetPanelOpen).toBe(false)

    // A real arrival opens it; the operator closes it.
    set('b1', { taskState: 'failed' })
    await vi.advanceTimersByTimeAsync(2_000)
    expect(w.ui.fleetPanelOpen).toBe(true)
    w.ui.closeFleetPanel()

    // The same state flickers with nothing new (no hook, no request): it stays closed.
    set('b1', { taskState: 'working' })
    await vi.advanceTimersByTimeAsync(5_000)
    set('b1', { taskState: 'failed' })
    await vi.advanceTimersByTimeAsync(5_000)
    expect(w.ui.fleetPanelOpen).toBe(false)

    // It works, then fails again through a live hook: a new arrival. The operator closes the panel; it
    // works, and 20 s later it fails again: a new failure is a new arrival, whatever the time since the
    // last one.
    w.sessions.applyTaskState('b1', 'working')
    await vi.advanceTimersByTimeAsync(5_000)
    w.sessions.applyTaskState('b1', 'failed')
    await vi.advanceTimersByTimeAsync(2_000)
    expect(w.ui.fleetPanelOpen).toBe(true)
    w.ui.closeFleetPanel()
    w.sessions.applyTaskState('b1', 'working')
    await vi.advanceTimersByTimeAsync(20_000)
    expect(w.ui.fleetPanelOpen).toBe(false)

    // A held request is not an arrival: Needs you owns it.
    w.sessions.addPendingApproval(approval('r-b1-1', 'b1', Date.now()))
    w.sessions.applyTaskState('b1', 'needs-input')
    await vi.advanceTimersByTimeAsync(2_000)
    expect(w.ui.fleetPanelOpen).toBe(false)
    void w.sessions.resolveApproval('r-b1-1', 'allow')
    await vi.advanceTimersByTimeAsync(3_000)
    expect(w.ui.fleetPanelOpen).toBe(false)

    // A new failure is a new arrival too.
    w.sessions.applyTaskState('b1', 'failed')
    await vi.advanceTimersByTimeAsync(2_000)
    expect(w.ui.fleetPanelOpen).toBe(true)
    w.ui.closeFleetPanel()

    // Another session becomes urgent: it opens again.
    set('c1', { taskState: 'failed' })
    await vi.advanceTimersByTimeAsync(2_000)
    expect(w.ui.fleetPanelOpen).toBe(true)
    expect(w.ui.fleetPanelOpenedByArrival).toBe(true)

    // Opened by itself, it closes when nothing urgent is left.
    for (const id of ['a1', 'a2', 'a3', 'b1', 'c1']) set(id, { taskState: 'completed' })
    await vi.advanceTimersByTimeAsync(100)
    expect(w.ui.fleetPanelOpen).toBe(false)

    // Opened by the operator, it never closes by itself.
    w.ui.toggleFleetPanel()
    expect(w.ui.fleetPanelOpenedByArrival).toBe(false)
    set('c1', { taskState: 'failed' })
    await vi.advanceTimersByTimeAsync(2_000)
    set('c1', { taskState: 'completed' })
    await vi.advanceTimersByTimeAsync(100)
    expect(w.ui.fleetPanelOpen).toBe(true)
    w.ui.closeFleetPanel()

    // Long after its last urgency (past the flap grace), the same session stopping again is a new arrival.
    await vi.advanceTimersByTimeAsync(6 * MINUTE)
    set('b1', { taskState: 'failed' })
    await vi.advanceTimersByTimeAsync(2_000)
    expect(w.ui.fleetPanelOpen).toBe(true)
  })
})
