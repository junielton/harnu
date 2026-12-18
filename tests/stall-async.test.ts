import { afterEach, describe, expect, it } from 'vitest'
import { installAsyncOwners } from '../src/main/monitor/stall-async'
import { spans, withOwner } from '../src/main/monitor/stall-owner'

// The global `performance`, as in stall-monitor.test.ts (an imported builtin goes through the
// module runner's interop Proxy under vitest).
function hold(ms: number): void {
  const end = performance.now() + ms
  while (performance.now() < end) {
    /* a task that does not yield */
  }
}

const tick = (): Promise<void> => new Promise((r) => setImmediate(r))

let undo: (() => void) | null = null
afterEach(() => {
  undo?.()
  undo = null
})

describe('async owners (T893 AC-1)', () => {
  it('names a continuation after await with the owner that started it', async () => {
    undo = installAsyncOwners()
    const owner = 'ipc:test-continuation'
    const start = performance.now()
    await withOwner(owner, 'ipc', async () => {
      await tick()
      hold(30) // busy after the await: no sync owner is active here
    })
    const end = performance.now()
    expect(spans.best(start, end)?.owner).toBe(owner)
  })

  it('leaves an unowned continuation unnamed', async () => {
    undo = installAsyncOwners()
    const start = performance.now()
    await tick()
    hold(30)
    const end = performance.now()
    expect(spans.best(start, end)).toBeNull()
  })
})
