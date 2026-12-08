import { describe, it, expect } from 'vitest'
import { workerState } from '../src/renderer/src/components/scheduler-format'
import {
  stateFilterFor,
  upNext,
  type ListEntry
} from '../src/renderer/src/components/scheduler-list'
import { asAutomation } from './helpers/automation-api'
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

  it('is listed in Up next only when main gives it a time, as a transient back-off does', () => {
    const entry = (nextAt?: number): ListEntry => ({
      automation: asAutomation(W),
      folder: W.folder,
      state: 'paused',
      running: false,
      nextAt,
      queued: false,
      runs: []
    })
    expect(upNext([entry()], 0)).toEqual([])
    expect(upNext([entry(5000)], 0).map((u) => u.nextAt)).toEqual([5000])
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
