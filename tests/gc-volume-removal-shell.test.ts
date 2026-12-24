// U3.7: a Cleanup volume removal is journaled only when it fully worked, and a journal write that
// fails is reported instead of swallowed.

import { afterEach, describe, expect, it, vi } from 'vitest'
import { removeVolumesAndJournal } from '../src/main/gc/volume-removal-shell'
import type { HousekeepingResult } from '../src/main/gc/housekeeping-core'

const clean: HousekeepingResult = {
  buildCacheBytes: 0,
  imageBytes: 0,
  volumeBytes: 10,
  errors: []
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('removeVolumesAndJournal', () => {
  it('journals one line naming the volumes after a clean removal', async () => {
    const append = vi.fn(async () => undefined)
    const out = await removeVolumesAndJournal(['proj-34_pgdata'], {
      remove: async () => clean,
      append,
      now: () => 42
    })
    expect(out).toBe(clean)
    expect(append).toHaveBeenCalledTimes(1)
    expect(append).toHaveBeenCalledWith(
      expect.objectContaining({
        at: 42,
        stacks: [
          expect.objectContaining({
            freed: expect.objectContaining({ volumes: ['proj-34_pgdata'] })
          })
        ]
      })
    )
  })

  it('journals nothing when the removal reported an error', async () => {
    const append = vi.fn(async () => undefined)
    const failed = { ...clean, errors: ['docker volume rm proj-34_pgdata: in use'] }
    const out = await removeVolumesAndJournal(['proj-34_pgdata'], {
      remove: async () => failed,
      append,
      now: () => 42
    })
    expect(out).toBe(failed)
    expect(append).not.toHaveBeenCalled()
  })

  it('journals nothing for an empty list', async () => {
    const append = vi.fn(async () => undefined)
    await removeVolumesAndJournal([], { remove: async () => clean, append, now: () => 42 })
    expect(append).not.toHaveBeenCalled()
  })

  it('a failed journal write is logged and still returns the removal', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const boom = new Error('disk full')
    const out = await removeVolumesAndJournal(['proj-34_pgdata'], {
      remove: async () => clean,
      append: async () => {
        throw boom
      },
      now: () => 42
    })
    expect(out).toBe(clean)
    expect(error).toHaveBeenCalledWith('[gc] journaling the volume removal failed', boom)
  })
})
