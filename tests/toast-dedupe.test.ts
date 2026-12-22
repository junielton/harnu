// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { useUiStore } from '../src/renderer/src/stores/ui'
import { useNotificationsStore } from '../src/renderer/src/stores/notifications'

/** design.md §6 Toast, "One notice, one card". */
describe('one notice, one toast', () => {
  beforeEach(() => {
    localStorage.clear()
    setActivePinia(createPinia())
    vi.useFakeTimers()
  })
  afterEach(() => vi.useRealTimers())

  const action = { label: 'Undo', handler: () => {} }

  it('keeps two un-keyed toasts that carry an action, even with identical text', () => {
    const ui = useUiStore()
    ui.pushToast({ kind: 'info', title: 'Archived', action })
    ui.pushToast({ kind: 'info', title: 'Archived', action })
    expect(ui.toasts).toHaveLength(2)
  })

  it('folds two identical passive toasts into one and restarts its timer', () => {
    const ui = useUiStore()
    const first = ui.pushToast({ kind: 'warning', title: 'Offline', description: 'No network' })
    vi.advanceTimersByTime(5000)
    const second = ui.pushToast({ kind: 'warning', title: 'Offline', description: 'No network' })
    expect(second).toBe(first)
    expect(ui.toasts).toHaveLength(1)
    vi.advanceTimersByTime(5000)
    expect(ui.toasts).toHaveLength(1)
    vi.advanceTimersByTime(1000)
    expect(ui.toasts).toHaveLength(0)
  })

  it('records a folded passive toast in the history as before', () => {
    const ui = useUiStore()
    ui.pushToast({ kind: 'info', title: 'Copied' })
    ui.pushToast({ kind: 'info', title: 'Copied' })
    expect(useNotificationsStore().list).toHaveLength(2)
  })

  it.each([
    ['kind', { kind: 'danger' as const }],
    ['title', { title: 'Other' }],
    ['description', { description: 'Other' }],
    ['session', { sessionId: 's2' }],
    ['target', { target: { view: 'cleanup' as const } }]
  ])('stacks passive toasts that differ in %s', (_what, change) => {
    const ui = useUiStore()
    const base = { kind: 'info' as const, title: 'Done', description: 'All', sessionId: 's1' }
    ui.pushToast(base)
    ui.pushToast({ ...base, ...change })
    expect(ui.toasts).toHaveLength(2)
  })

  it('never folds a passive toast into an art toast or a keyed one', () => {
    const ui = useUiStore()
    ui.pushToast({ kind: 'info', title: 'Moved', art: 'card-move' })
    ui.pushToast({ kind: 'info', title: 'Moved' })
    ui.pushToast({ kind: 'info', title: 'Moved', key: 'k' })
    expect(ui.toasts).toHaveLength(3)
  })

  it('replaces a keyed toast in place: same id and position, new content and timer', () => {
    const ui = useUiStore()
    const id = ui.pushToast({ kind: 'info', title: 'v1', key: 'k', timeoutMs: 0, action })
    ui.pushToast({ kind: 'info', title: 'Other', timeoutMs: 0 })
    const again = ui.pushToast({ kind: 'danger', title: 'v2', key: 'k' })
    expect(again).toBe(id)
    expect(ui.toasts.map((t) => t.title)).toEqual(['v2', 'Other'])
    expect(ui.toasts[0].kind).toBe('danger')
    expect(ui.toasts[0].action).toBeUndefined()
    vi.advanceTimersByTime(6000)
    expect(ui.toasts.map((t) => t.title)).toEqual(['Other'])
  })

  it('pushes a keyed toast again once the earlier one is gone', () => {
    const ui = useUiStore()
    const id = ui.pushToast({ kind: 'info', title: 'v1', key: 'k', timeoutMs: 0 })
    ui.dismissToast(id)
    expect(ui.pushToast({ kind: 'info', title: 'v1', key: 'k', timeoutMs: 0 })).not.toBe(id)
    expect(ui.toasts).toHaveLength(1)
  })
})
