// T90: the file source names a changed file the way the run ledger does (its realpath), so a run's
// own edit of a watched file that is a link still counts as its own.
import { mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import * as path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { mkRealTmp } from '../helpers/tmp'

vi.mock('../../src/main/companion/host', () => ({ companionHost: {} }))
vi.mock('../../src/main/hook-bridge', () => ({ addTaskEventObserver: () => () => undefined }))
vi.mock('../../src/main/mission-ipc', () => ({ addStepStatesObserver: () => () => undefined }))
vi.mock('../../src/main/missions/store', () => ({ missionRoot: () => '' }))
vi.mock('../../src/main/roadmap-ipc', () => ({ resolveRoadmap: async () => null }))
vi.mock('../../src/main/roadmap-watcher', () => ({
  readCardFile: async () => null,
  scanRoadmapDir: async () => []
}))
vi.mock('../../src/main/scheduler-shell', () => ({
  onAutomationsChange: () => () => undefined,
  readAutomations: async () => []
}))
vi.mock('../../src/main/automations/tick-sessions', () => ({
  heldByMessagedTurn: () => false,
  tickSessions: () => []
}))

const dirs: string[] = []
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})

describe('T90: absPath', () => {
  it('resolves a watched file that is a link to the real file, and keeps a missing one as joined', async () => {
    const { absPath } = await import('../../src/main/automations/event-sources-wiring')
    const folder = mkRealTmp('harnu-abspath-')
    dirs.push(folder)
    mkdirSync(path.join(folder, 'real'))
    writeFileSync(path.join(folder, 'real', 'notes.md'), 'x')
    symlinkSync(path.join('real', 'notes.md'), path.join(folder, 'notes.md'))

    expect(absPath(folder, 'notes.md')).toBe(path.join(folder, 'real', 'notes.md'))
    expect(absPath(folder, 'gone/missing.md')).toBe(path.join(folder, 'gone', 'missing.md'))
  })
})
