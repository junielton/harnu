/**
 * Tabs shell S-1 (AC-3) and typing-path S-3b-2 (AC-8) — a layout changed right before quitting is written at quit, not
 * after the save delay. The quit transaction drains the windows first (a change the renderer sent just before the quit
 * can still be on its way), then freezes the store and writes it without blocking main.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  TAB_LAYOUTS_DRAIN_MS,
  createTabLayoutsStore,
  quitTabLayouts,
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

function disk() {
  const syncWrites: string[] = []
  const asyncWrites: string[] = []
  let text: string | null = null
  const io: TabLayoutsIo = {
    read: () => text,
    write: (next) => {
      syncWrites.push(next)
      text = next
    },
    writeAsync: async (next) => {
      asyncWrites.push(next)
      text = next
    }
  }
  const saved = (): { byFolder: Record<string, { label?: string }> } => JSON.parse(text ?? 'null')
  return { io, syncWrites, asyncWrites, saved }
}

beforeEach(() => {
  vi.useFakeTimers()
})
afterEach(() => {
  vi.useRealTimers()
})

describe('quitting writes the tab layouts', () => {
  it('a change sent before the drain answer is saved', async () => {
    const d = disk()
    const store = createTabLayoutsStore({ io: d.io })
    store.set(A, layout('before'))
    let answer!: () => void
    const answered = new Promise<void>((resolve) => (answer = resolve))
    const quit = quitTabLayouts(store, { answers: [answered] })

    // The renderer's change was already on its way when the quit began; it lands before the window answers.
    expect(store.set(B, layout('late'))).toBe(true)
    answer()
    await quit

    expect(d.saved().byFolder[A]!.label).toBe('before')
    expect(d.saved().byFolder[B]!.label).toBe('late')
    // Main's own thread is not held by the write.
    expect(d.syncWrites).toHaveLength(0)
    expect(d.asyncWrites).toHaveLength(1)
  })

  it('takes changes only until every window has answered, then freezes', async () => {
    const d = disk()
    const store = createTabLayoutsStore({ io: d.io })
    await quitTabLayouts(store, { answers: [Promise.resolve()] })
    expect(store.set(A, layout('after the freeze'))).toBe(false)
    store.remove([A])
    expect(d.asyncWrites.length + d.syncWrites.length).toBeLessThanOrEqual(1)
    expect(d.saved()?.byFolder?.[A]).toBeUndefined()
  })

  it('does not wait for a window that never answers past the drain limit', async () => {
    const d = disk()
    const store = createTabLayoutsStore({ io: d.io })
    store.set(A, layout('kept'))
    let done = false
    void quitTabLayouts(store, { answers: [new Promise<void>(() => {})] }).then(() => (done = true))
    await vi.advanceTimersByTimeAsync(TAB_LAYOUTS_DRAIN_MS - 1)
    expect(done).toBe(false)
    await vi.advanceTimersByTimeAsync(1)
    expect(done).toBe(true)
    expect(TAB_LAYOUTS_DRAIN_MS).toBe(300)
    expect(d.saved().byFolder[A]!.label).toBe('kept')
  })

  it('with no window it freezes at once', async () => {
    const d = disk()
    const store = createTabLayoutsStore({ io: d.io })
    store.set(A, layout('kept'))
    await quitTabLayouts(store, { answers: [] })
    expect(d.saved().byFolder[A]!.label).toBe('kept')
    expect(store.set(B, layout('after'))).toBe(false)
  })

  it('a write that fails leaves the store dirty and never throws', async () => {
    const d = disk()
    d.io.writeAsync = async () => {
      throw new Error('disk full')
    }
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const store = createTabLayoutsStore({ io: d.io })
    store.set(A, layout('kept'))
    await expect(quitTabLayouts(store, { answers: [] })).resolves.toBeUndefined()
    expect(warn).toHaveBeenCalled()
    warn.mockRestore()
  })

  it("index.ts hands the quit to the quit flow after the guard's early return, and writes the layouts in it", () => {
    const src = readFileSync(join(__dirname, '../src/main/index.ts'), 'utf8')
    const start = src.indexOf("app.on('before-quit'")
    expect(start).toBeGreaterThan(-1)
    const handler = src.slice(start, src.indexOf("app.on('window-all-closed'", start))
    const guard = handler.indexOf('if (event.defaultPrevented) return')
    const flow = handler.indexOf('quitFlow.beforeQuit(event)')
    expect(guard).toBeGreaterThan(-1)
    expect(flow).toBeGreaterThan(guard)
    expect(src).toContain('quitTabLayouts(')
  })
})
