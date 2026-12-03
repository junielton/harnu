/**
 * Tabs shell S-1 — `<userData>/tab-layouts.json`, the file main keeps the tab layout of every folder in (ADR 0027).
 * AC-3: two folders changed within the save delay are both saved, quitting right after a change saves it, and removing
 * a folder removes its layout. The store runs over an injected file, with no Electron.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  TAB_LAYOUTS_SAVE_DELAY_MS,
  createTabLayoutsStore,
  type TabLayoutsIo
} from '../src/main/tab-layouts-store'

const A = '/work/acme'
const B = '/work/portal'
const layout = (label: string): Record<string, unknown> => ({
  version: 1,
  root: { type: 'group', groupId: 'g-1' },
  groups: { 'g-1': { id: 'g-1', tabOrder: [], activeTabId: null, recentTabIds: [] } },
  tabs: {},
  activeGroupId: 'g-1',
  label
})

function disk(initial: string | null = null) {
  const writes: string[] = []
  let text = initial
  const io: TabLayoutsIo = {
    read: () => text,
    write: (next) => {
      writes.push(next)
      text = next
    }
  }
  const saved = (): { version: number; byFolder: Record<string, { label?: string }> } =>
    JSON.parse(text ?? 'null')
  return { io, writes, saved }
}

beforeEach(() => {
  vi.useFakeTimers()
})
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('saves every change and forgets removed folders', () => {
  it('two folders changed within the save delay are both written, in one write', () => {
    const d = disk()
    const store = createTabLayoutsStore({ io: d.io })
    expect(store.set(A, layout('a1'))).toBe(true)
    vi.advanceTimersByTime(TAB_LAYOUTS_SAVE_DELAY_MS / 2)
    expect(store.set(B, layout('b1'))).toBe(true)
    expect(d.writes).toHaveLength(0)
    vi.advanceTimersByTime(TAB_LAYOUTS_SAVE_DELAY_MS)
    expect(d.writes).toHaveLength(1)
    expect(d.saved().version).toBe(1)
    expect(d.saved().byFolder[A]!.label).toBe('a1')
    expect(d.saved().byFolder[B]!.label).toBe('b1')
  })

  it('the last change of a folder wins', () => {
    const d = disk()
    const store = createTabLayoutsStore({ io: d.io })
    store.set(A, layout('a1'))
    store.set(A, layout('a2'))
    vi.runAllTimers()
    expect(d.saved().byFolder[A]!.label).toBe('a2')
  })

  it('quitting right after a change saves it: flush writes at once, and nothing is left pending', () => {
    const d = disk()
    const store = createTabLayoutsStore({ io: d.io })
    store.set(A, layout('a1'))
    store.flush()
    expect(d.writes).toHaveLength(1)
    expect(d.saved().byFolder[A]!.label).toBe('a1')
    vi.runAllTimers()
    expect(d.writes).toHaveLength(1)
    store.flush()
    expect(d.writes).toHaveLength(1)
  })

  it('removing a folder removes its layout, also when its own write was still pending', () => {
    const d = disk()
    const store = createTabLayoutsStore({ io: d.io })
    store.set(A, layout('a1'))
    store.set(B, layout('b1'))
    store.flush()
    store.set(A, layout('a2'))
    store.remove([A])
    vi.runAllTimers()
    expect(d.saved().byFolder[A]).toBeUndefined()
    expect(d.saved().byFolder[B]!.label).toBe('b1')
    expect(store.get(A)).toBeNull()
  })

  it('removing a folder that has no layout writes nothing', () => {
    const d = disk()
    const store = createTabLayoutsStore({ io: d.io })
    store.remove([A])
    vi.runAllTimers()
    store.flush()
    expect(d.writes).toHaveLength(0)
  })

  it('a new store reads back what was written', () => {
    const d = disk()
    const first = createTabLayoutsStore({ io: d.io })
    first.set(A, layout('a1'))
    first.flush()
    const second = createTabLayoutsStore({ io: d.io })
    expect(second.get(A)).toMatchObject({ label: 'a1' })
    expect(second.get(B)).toBeNull()
  })

  it('refuses a folder that is not an absolute path and a layout that is not an object or too big', () => {
    const d = disk()
    const store = createTabLayoutsStore({ io: d.io })
    expect(store.set('relative/dir', layout('x'))).toBe(false)
    expect(store.set('', layout('x'))).toBe(false)
    expect(store.set(42 as unknown as string, layout('x'))).toBe(false)
    expect(store.set(`/${'a'.repeat(5000)}`, layout('x'))).toBe(false)
    expect(store.set(A, null)).toBe(false)
    expect(store.set(A, [1, 2])).toBe(false)
    expect(store.set(A, 'layout')).toBe(false)
    expect(store.set(A, { ...layout('x'), blob: 'x'.repeat(600 * 1024) })).toBe(false)
    vi.runAllTimers()
    store.flush()
    expect(d.writes).toHaveLength(0)
  })

  it('a file of a newer version is read but never written, so the newer build keeps its data', () => {
    const newer = JSON.stringify({ version: 2, byFolder: { [A]: layout('from-newer') } })
    const d = disk(newer)
    const store = createTabLayoutsStore({ io: d.io })
    expect(store.get(A)).toMatchObject({ label: 'from-newer' })
    store.set(B, layout('b1'))
    store.remove([A])
    vi.runAllTimers()
    store.flush()
    expect(d.writes).toHaveLength(0)
  })

  it('a corrupt file starts empty, keeps the entries it can read, and is written again', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const broken = disk('{ not json')
    const store = createTabLayoutsStore({ io: broken.io })
    expect(store.get(A)).toBeNull()
    store.set(A, layout('a1'))
    store.flush()
    expect(broken.saved().byFolder[A]!.label).toBe('a1')

    const partly = disk(
      JSON.stringify({
        version: 1,
        byFolder: { [A]: layout('kept'), relative: layout('x'), [B]: 7 }
      })
    )
    const salvaged = createTabLayoutsStore({ io: partly.io })
    expect(salvaged.get(A)).toMatchObject({ label: 'kept' })
    expect(salvaged.get(B)).toBeNull()
  })

  it('a write that fails is retried at the next change and does not throw', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const d = disk()
    let fail = true
    const store = createTabLayoutsStore({
      io: {
        read: d.io.read,
        write: (text) => {
          if (fail) throw new Error('disk full')
          d.io.write(text)
        }
      }
    })
    store.set(A, layout('a1'))
    expect(() => store.flush()).not.toThrow()
    fail = false
    store.set(B, layout('b1'))
    store.flush()
    expect(d.saved().byFolder[A]!.label).toBe('a1')
    expect(d.saved().byFolder[B]!.label).toBe('b1')
  })
})
