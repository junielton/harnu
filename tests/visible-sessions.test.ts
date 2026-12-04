import { describe, it, expect } from 'vitest'
import { evaluateFleet, OnScreenSessions, type LiveSession } from '../src/main/fleet-policy'
import {
  sessionsOnScreen,
  visibleSessions,
  quietSessions,
  type HostView
} from '../src/renderer/src/lib/visible-sessions'

/**
 * Tabs shell S-2 — the set of sessions on screen. Every host (the main pane, each side pane)
 * reports what it shows and whether something covers it; the renderer sends main the sessions
 * on screen, and main's park policy never parks one of them.
 */

const NOW = 10_000_000
const POLICY = { maxLive: 1, lruIdleMs: 60_000, hardIdleMs: 120_000 }

/** A session that has been cold for an hour: a candidate under both triggers. */
function cold(sessionKey: string, onScreen: OnScreenSessions): LiveSession {
  return {
    sessionKey,
    kind: 'claude-resume',
    taskState: 'idle',
    lastFocusedAt: NOW - 3_600_000,
    lastActivityAt: NOW - 3_600_000,
    isSelected: onScreen.has(sessionKey),
    hasPendingApproval: false
  }
}

describe('sessions on screen (AC-7)', () => {
  it('sessions on screen are never parked', () => {
    // The main pane shows s1; a side pane shows s2, covered by a maximized neighbour.
    const views: HostView[] = [
      { hostId: 'main', sessionId: 's1', covered: false },
      { hostId: 'h-side', sessionId: 's2', covered: true },
      { hostId: 'h-empty', sessionId: null, covered: false }
    ]
    expect(sessionsOnScreen(views)).toEqual(['s1', 's2'])

    const onScreen = new OnScreenSessions()
    onScreen.set(sessionsOnScreen(views))
    const fleet = ['s1', 's2', 's3'].map((k) => cold(k, onScreen))

    // Over the cap and every one cold: only the session that is not on screen goes.
    expect(evaluateFleet(fleet, NOW, POLICY, 'cap')).toEqual(['s3'])
    expect(evaluateFleet(fleet, NOW, POLICY, 'sweep')).toEqual(['s3'])

    // Once the side pane moves on, its old session can be parked.
    onScreen.set(
      sessionsOnScreen([views[0], { hostId: 'h-side', sessionId: 's3', covered: false }])
    )
    const after = ['s1', 's2', 's3'].map((k) => cold(k, onScreen))
    expect(evaluateFleet(after, NOW, POLICY, 'sweep')).toEqual(['s2'])
  })

  it('a session on screen keeps its exemption across the synthetic-to-real rekey', () => {
    const onScreen = new OnScreenSessions()
    onScreen.set(['synthetic-1', 's1'])
    onScreen.rekey('synthetic-1', 'real-1')
    expect(onScreen.has('real-1')).toBe(true)
    expect(onScreen.has('synthetic-1')).toBe(false)
    expect(onScreen.has('s1')).toBe(true)
    expect(onScreen.has(undefined)).toBe(false)
  })

  it('visible means shown and not covered; quiet means visible while the window has focus', () => {
    const views: HostView[] = [
      { hostId: 'main', sessionId: 's1', covered: false },
      { hostId: 'h-side', sessionId: 's2', covered: true }
    ]
    expect([...visibleSessions(views)]).toEqual(['s1'])
    expect([...quietSessions(views, true)]).toEqual(['s1'])
    expect([...quietSessions(views, false)]).toEqual([])
  })
})

describe('visible sessions (AC-8)', () => {
  it('visible sessions are seen and quiet', async () => {
    const { vi } = await import('vitest')
    const { nextTick } = await import('vue')
    const { setActivePinia, createPinia } = await import('pinia')
    const { useSessionsStore } = await import('../src/renderer/src/stores/sessions')
    const { useUiStore } = await import('../src/renderer/src/stores/ui')
    const { hostViews } = await import('../src/renderer/src/lib/visible-sessions')
    const { speech } = await import('../src/renderer/src/lib/speech')

    const old = '2026-06-11T12:00:00.000Z'
    const disk = [
      {
        path: '/work/acme',
        alias: 'acme',
        sessions: ['s1', 's2', 's3'].map((id) => ({
          sessionId: id,
          summary: `Session ${id}`,
          status: 'idle',
          modified: old
        }))
      }
    ]
    const notify = vi.fn()
    ;(globalThis as unknown as { window: unknown }).window = {
      api: {
        foldersLoad: vi.fn(async () =>
          disk.map((f) => ({ ...f, sessions: f.sessions.map((s) => ({ ...s })) }))
        ),
        userProjectsList: vi.fn(async () => ({ projects: [], hiddenPaths: [] })),
        orchestratorListArmed: vi.fn(async () => []),
        notify,
        pushSend: vi.fn()
      }
    }
    const spoken = vi.spyOn(speech, 'speak').mockResolvedValue('spoken' as never)
    try {
      setActivePinia(createPinia())
      hostViews.clear()
      const store = useSessionsStore()
      const ui = useUiStore()
      await store.reloadModel()
      store.windowFocused = true

      // The main pane shows s1; a side pane shows s2 under a maximized neighbour; s3 is not shown.
      const before = Date.now()
      hostViews.set('main', { hostId: 'main', sessionId: 's1', covered: false })
      hostViews.set('h-side', { hostId: 'h-side', sessionId: 's2', covered: true })
      await nextTick()

      // Seen: the visible session is stamped as viewed; the covered and hidden ones are not.
      expect(store.lastViewedAt('s1')).toBeGreaterThanOrEqual(before)
      expect(store.lastViewedAt('s2')).toBeLessThan(before)
      expect(store.lastViewedAt('s3')).toBeLessThan(before)

      // Quiet: the visible session raises nothing; the covered and hidden ones still do.
      store.applyTaskState('s1', 'needs-input')
      expect(ui.toasts).toHaveLength(0)
      expect(spoken).not.toHaveBeenCalled()
      store.applyTaskState('s2', 'needs-input')
      store.applyTaskState('s3', 'needs-input')
      expect(ui.toasts.map((t) => t.description)).toEqual([
        'acme · Session s2',
        'acme · Session s3'
      ])
      expect(spoken.mock.calls.map((c) => (c[1] as { sessionId?: string }).sessionId)).toEqual([
        's2',
        's3'
      ])
      expect(notify).not.toHaveBeenCalled()

      // Not in Return here: long after the last look, only the covered and hidden ones are listed.
      store.nowTick = Date.now() + 60 * 60_000
      expect(store.forgottenSessions.map((s) => s.sessionId).sort()).toEqual(['s2', 's3'])

      // With the window in the background nothing is visible: s1 notifies through the OS again.
      store.windowFocused = false
      await nextTick()
      store.applyTaskState('s1', 'working')
      store.applyTaskState('s1', 'failed')
      expect(notify).toHaveBeenCalledTimes(1)
      expect(notify.mock.calls[0][0].sessionId).toBe('s1')
    } finally {
      spoken.mockRestore()
      delete (globalThis as unknown as { window?: unknown }).window
    }
  })
})
