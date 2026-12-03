/**
 * Tabs shell S-1 — a `tab-layouts.json` that cannot be read or parsed never loses its bytes
 * (docs/lessons/code-patterns/005): one that cannot be read is not written this run, and one that cannot be parsed is
 * copied aside before the first write replaces it.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createTabLayoutsStore, type TabLayoutsIo } from '../src/main/tab-layouts-store'

const A = '/work/acme'
const layout = { version: 1, root: { type: 'group', groupId: 'g-1' }, groups: {}, tabs: {} }

beforeEach(() => {
  vi.useFakeTimers()
  vi.spyOn(console, 'warn').mockImplementation(() => undefined)
})
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('an unreadable layouts file keeps its bytes', () => {
  it('a file that cannot be read is never written over', () => {
    const writes: string[] = []
    const io: TabLayoutsIo = {
      read: () => {
        throw Object.assign(new Error('denied'), { code: 'EACCES' })
      },
      write: (text) => writes.push(text)
    }
    const store = createTabLayoutsStore({ io })
    expect(store.set(A, layout)).toBe(true)
    expect(store.get(A)).toEqual(layout)
    vi.runAllTimers()
    store.flush()
    expect(writes).toHaveLength(0)
  })

  it('a file that cannot be parsed is copied aside once, before the first write', () => {
    const events: string[] = []
    const io: TabLayoutsIo = {
      read: () => '{ not json',
      write: () => events.push('write'),
      keepUnreadable: (text) => events.push(`keep:${text}`)
    }
    const store = createTabLayoutsStore({ io })
    store.set(A, layout)
    store.flush()
    store.set(A, { ...layout, version: 1 })
    store.flush()
    expect(events).toEqual(['keep:{ not json', 'write', 'write'])
  })
})
