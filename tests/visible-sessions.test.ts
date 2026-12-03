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
