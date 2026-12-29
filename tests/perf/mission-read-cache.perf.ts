/**
 * BUG-278 AC-4, the time half: with 300 mission files of ~100 KB and nothing changed, a second read
 * costs at most 10% of a cold one. The read and listing counts are gated in
 * `tests/mission-store-scale.test.ts`; this wall-clock ratio needs the quiet process of this suite.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { promises as fs } from 'node:fs'
import * as path from 'node:path'
import { v3MissionObject, writeV3Mission } from '../helpers/v3-mission-file'
import { realTmpdir } from '../helpers/tmp'

vi.mock('electron', () => ({
  app: { isPackaged: false, getPath: (): string => realTmpdir() },
  dialog: {},
  shell: {},
  BrowserWindow: class {},
  ipcMain: { handle: (): void => {}, on: (): void => {} }
}))

let root: string

beforeAll(async () => {
  root = await fs.mkdtemp(path.join(realTmpdir(), 'harnu-perf-missions-'))
  await fs.mkdir(path.join(root, '.git'), { recursive: true })
  const log = `# log\n${'x'.repeat(100_000)}\n`
  for (let i = 0; i < 300; i++) {
    const hex = (i + 1).toString(16).padStart(8, '0')
    const owner = { sessionId: `00000000-0000-4000-8000-${hex.padStart(12, '0')}`, folder: root }
    writeV3Mission(root, v3MissionObject(root, { id: `mnt-${hex}`, slug: `m-${i}`, owner }), log)
  }
})

afterAll(async () => {
  await fs.rm(root, { recursive: true, force: true })
})

const median = (xs: number[]): number => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)]

describe('mission file cache', () => {
  it('a warm read of 300 missions costs at most 10% of a cold one', async () => {
    const { readAllMissions } = await import('../../src/main/missions/store')
    const { clearMissionFileCache } = await import('../../src/main/missions/file-cache')
    const timed = async (): Promise<number> => {
      const t0 = performance.now()
      expect((await readAllMissions(root)).missions).toHaveLength(300)
      return performance.now() - t0
    }

    // Cold: the cache is emptied before each read, so every file is read and parsed.
    await readAllMissions(root)
    const cold: number[] = []
    for (let i = 0; i < 3; i++) {
      clearMissionFileCache()
      cold.push(await timed())
    }
    const warm: number[] = []
    for (let i = 0; i < 7; i++) warm.push(await timed())

    expect(median(warm)).toBeLessThanOrEqual(median(cold) * 0.1)
  })
})
