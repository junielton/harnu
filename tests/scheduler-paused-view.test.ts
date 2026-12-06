import { describe, it, expect } from 'vitest'
import { workerState } from '../src/renderer/src/components/scheduler-format'
import {
  isScheduled,
  nextDueAt,
  stateFilterFor
} from '../src/renderer/src/components/scheduler-list'
import { noticeI18nOf } from '../src/renderer/src/stores/command-router'
import type { Worker } from '../src/main/scheduler-core'

/** Automations P1 — how a paused worker reads in the Scheduler list. */
const W = {
  id: 'w1',
  name: 'w',
  enabled: true,
  prompt: 'p',
  folder: '/repo',
  everyMinutes: 5,
  runOnBoot: false,
  model: 'haiku',
  effort: 'low',
  mode: 'observe',
  timeoutSeconds: 300,
  carryLastResult: false,
  failureStreak: 0
} as Worker

describe('a paused worker in the list', () => {
  it('reads as paused, not off, and is still enabled', () => {
    const w = { ...W, failureStreak: 3, paused: { why: 'failures' as const, since: 1 } }
    expect(workerState(w, { running: false, lastStatus: 'error' })).toBe('paused')
  })

  it('running still wins over paused', () => {
    expect(workerState({ ...W, paused: { why: 'sign-in', since: 1 } }, { running: true })).toBe(
      'running'
    )
  })

  it('a paused worker the operator switched off reads as off, not disabled', () => {
    const w = {
      ...W,
      enabled: false,
      failureStreak: 3,
      paused: { why: 'failures' as const, since: 1 }
    }
    expect(workerState(w, { running: false })).toBe('off')
  })

  it('counts under the Failing chip', () => {
    expect(stateFilterFor('paused')).toBe('failing')
  })

  it('has no next run unless it is a transient back-off, which runs at retryAt', () => {
    expect(isScheduled({ ...W, paused: { why: 'sign-in', since: 1 } })).toBe(false)
    expect(isScheduled({ ...W, paused: { why: 'failures', since: 1 } })).toBe(false)
    const t = { ...W, paused: { why: 'transient' as const, since: 1, retryAt: 999 } }
    expect(isScheduled(t)).toBe(true)
    expect(nextDueAt(t, [])).toBe(999)
  })
})

describe('noticeI18nOf — translation keys on a main-built notice', () => {
  it('keeps scheduler.notice keys and string/number params', () => {
    expect(
      noticeI18nOf({
        titleKey: 'scheduler.notice.title',
        descriptionKey: 'scheduler.notice.pausedSignIn',
        params: { name: 'w', service: 'gh', n: 3, bad: { x: 1 } }
      })
    ).toEqual({
      titleKey: 'scheduler.notice.title',
      descriptionKey: 'scheduler.notice.pausedSignIn',
      params: { name: 'w', service: 'gh', n: 3 }
    })
  })

  it('ignores a key outside scheduler.notice, and a payload with none', () => {
    expect(noticeI18nOf({ titleKey: 'app.name' })).toBeUndefined()
    expect(noticeI18nOf({ title: 'x' })).toBeUndefined()
  })
})
