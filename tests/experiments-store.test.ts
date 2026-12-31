import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { mkRealTmp } from './helpers/tmp'

/** T1088 — the main-process value of each experiment switch, and its result numbers. */

vi.mock('../src/shared/experiments', () => ({
  EXPERIMENTS: ['fixture-a', 'fixture-b'].map((id) => ({
    id,
    nameKey: `experiments.${id}.name`,
    hintKey: `experiments.${id}.hint`,
    decideBy: '2099-01-01'
  }))
}))

/** Writes to reject before the real one runs again: a disk that fails once. */
const disk = vi.hoisted(() => ({ failNext: 0 }))
vi.mock('../src/main/mcp/atomic-write', async (original) => {
  const real = await original<typeof import('../src/main/mcp/atomic-write')>()
  return {
    atomicWriteFile: async (...args: Parameters<typeof real.atomicWriteFile>): Promise<void> => {
      if (disk.failNext > 0) {
        disk.failNext -= 1
        throw new Error('disk full')
      }
      return real.atomicWriteFile(...args)
    }
  }
})

type Store = typeof import('../src/main/experiments')

let dir = ''
let file = ''

/** A fresh module instance over the same file: what a restart does. */
async function boot(): Promise<Store> {
  vi.resetModules()
  const store = await import('../src/main/experiments')
  store.initExperiments(file)
  return store
}

beforeEach(() => {
  dir = mkRealTmp('harnu-experiments-')
  file = join(dir, 'experiments.json')
})
afterEach(() => {
  disk.failNext = 0
  rmSync(dir, { recursive: true, force: true })
})

/** What the file really becomes unwritable as: a directory with something in it. */
function blockFile(): void {
  rmSync(file, { force: true })
  mkdirSync(join(file, 'inside'), { recursive: true })
}

describe('a failed write', () => {
  async function watched(): Promise<{ store: Store; heard: Array<[string, boolean]> }> {
    const store = await boot()
    const heard: Array<[string, boolean]> = []
    store.onExperimentChange((id, on) => heard.push([id, on]))
    vi.spyOn(console, 'error').mockImplementation(() => {})
    return { store, heard }
  }
  afterEach(() => void vi.restoreAllMocks())

  it('puts the value back, tells the listeners and rejects', async () => {
    const { store, heard } = await watched()
    const pushed: unknown[] = []
    store.onExperimentsState((s) => pushed.push(s.enabled['fixture-a'] === true))
    blockFile()
    await expect(store.setExperimentOn('fixture-a', true)).rejects.toThrow()
    expect(store.isExperimentOn('fixture-a' as never)).toBe(false)
    expect(heard).toEqual([
      ['fixture-a', true],
      ['fixture-a', false]
    ])
    expect(pushed).toEqual([true, false])
  })

  it('ends on what the file holds after two quick clicks that both fail', async () => {
    const { store, heard } = await watched()
    blockFile()
    const done = await Promise.allSettled([
      store.setExperimentOn('fixture-a', true),
      store.setExperimentOn('fixture-a', false)
    ])
    expect(done.map((d) => d.status)).toEqual(['rejected', 'rejected'])
    expect(store.isExperimentOn('fixture-a' as never)).toBe(false)
    expect(heard).toEqual([
      ['fixture-a', true],
      ['fixture-a', false]
    ])
  })

  it('drops only its own change when the next write works', async () => {
    const { store, heard } = await watched()
    disk.failNext = 1
    const done = await Promise.allSettled([
      store.setExperimentOn('fixture-a', true),
      store.setExperimentOn('fixture-b', true)
    ])
    expect(done.map((d) => d.status)).toEqual(['rejected', 'fulfilled'])
    expect(store.experimentsState().enabled).toEqual({ 'fixture-b': true })
    expect(heard.at(-1)).toEqual(['fixture-a', false])
    expect((await boot()).experimentsState().enabled).toEqual({ 'fixture-b': true })
  })

  it('goes back to the last value written, not to off', async () => {
    const { store, heard } = await watched()
    await store.setExperimentOn('fixture-a', true)
    disk.failNext = 1
    await expect(store.setExperimentOn('fixture-a', false)).rejects.toThrow('disk full')
    expect(store.isExperimentOn('fixture-a' as never)).toBe(true)
    expect(heard.at(-1)).toEqual(['fixture-a', true])
  })
})

describe('a switch', () => {
  it('is off with no file, and before the store is initialised', async () => {
    vi.resetModules()
    const uninit = await import('../src/main/experiments')
    expect(uninit.isExperimentOn('fixture-a' as never)).toBe(false)
    const store = await boot()
    expect(store.isExperimentOn('fixture-a' as never)).toBe(false)
    expect(store.experimentsState()).toEqual({ enabled: {}, results: {} })
  })

  it('applies at once and tells the listeners', async () => {
    const store = await boot()
    const heard: Array<[string, boolean]> = []
    store.onExperimentChange((id, on) => heard.push([id, on]))
    const written = store.setExperimentOn('fixture-a', true)
    expect(store.isExperimentOn('fixture-a' as never)).toBe(true)
    expect(store.isExperimentOn('fixture-b' as never)).toBe(false)
    expect(heard).toEqual([['fixture-a', true]])
    await written
    await store.setExperimentOn('fixture-a', false)
    expect(heard).toEqual([
      ['fixture-a', true],
      ['fixture-a', false]
    ])
  })

  it('runs every listener on its own, and still writes, when one throws', async () => {
    const store = await boot()
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    const heard: string[] = []
    store.onExperimentChange(() => {
      throw new Error('change listener broke')
    })
    store.onExperimentChange((id) => heard.push(id))
    store.onExperimentsState(() => {
      throw new Error('state listener broke')
    })
    store.onExperimentsState(() => heard.push('state'))

    await store.setExperimentOn('fixture-a', true)
    expect(heard).toEqual(['state', 'fixture-a'])
    expect((await boot()).isExperimentOn('fixture-a' as never)).toBe(true)
    expect(log.mock.calls.map(([line]) => line)).toEqual([
      '[experiments] a listener failed: state listener broke',
      '[experiments] a listener failed: change listener broke'
    ])
    log.mockRestore()
  })

  it('tells nothing when the value does not change, or after unsubscribing', async () => {
    const store = await boot()
    const heard = vi.fn()
    const off = store.onExperimentChange(heard)
    await store.setExperimentOn('fixture-a', false)
    expect(heard).not.toHaveBeenCalled()
    off()
    await store.setExperimentOn('fixture-a', true)
    expect(heard).not.toHaveBeenCalled()
  })

  it('survives a restart, also when two are flipped together', async () => {
    const store = await boot()
    await Promise.all([
      store.setExperimentOn('fixture-a', true),
      store.setExperimentOn('fixture-b', true)
    ])
    const again = await boot()
    expect(again.isExperimentOn('fixture-a' as never)).toBe(true)
    expect(again.isExperimentOn('fixture-b' as never)).toBe(true)
  })

  it('refuses an id the registry does not have, and a value that is not a boolean', async () => {
    const store = await boot()
    await expect(store.setExperimentOn('nope', true)).rejects.toThrow('nope')
    await expect(store.setExperimentOn('__proto__', true)).rejects.toThrow()
    await expect(store.setExperimentOn('fixture-a', 'yes' as never)).rejects.toThrow()
    expect(store.experimentsState()).toEqual({ enabled: {}, results: {} })
  })

  it('reads off from a broken file, and only a literal true turns one on', async () => {
    writeFileSync(file, '{ not json')
    expect((await boot()).isExperimentOn('fixture-a' as never)).toBe(false)
    writeFileSync(file, JSON.stringify({ version: 1, enabled: { 'fixture-a': 'true' } }))
    expect((await boot()).isExperimentOn('fixture-a' as never)).toBe(false)
  })

  it('keeps the entry of an experiment this build does not have', async () => {
    writeFileSync(file, JSON.stringify({ version: 1, enabled: { 'from-a-newer-build': true } }))
    const store = await boot()
    await store.setExperimentOn('fixture-a', true)
    expect(JSON.parse(readFileSync(file, 'utf8')).enabled).toEqual({
      'from-a-newer-build': true,
      'fixture-a': true
    })
  })
})

describe('result numbers', () => {
  it('are stored on disk, survive a restart, and do not count as a switch change', async () => {
    const store = await boot()
    const heard = vi.fn()
    store.onExperimentChange(heard)
    await store.setExperimentResult('fixture-a' as never, { replied: 41, total: 50 })
    expect(heard).not.toHaveBeenCalled()
    expect((await boot()).experimentResult('fixture-a' as never)).toEqual({
      replied: 41,
      total: 50
    })
  })

  it('can be read back at once, so counting twice loses nothing', async () => {
    const store = await boot()
    const bump = (): Promise<void> =>
      store.setExperimentResult('fixture-a' as never, {
        total: (store.experimentResult('fixture-a' as never)?.total ?? 0) + 1
      })
    await Promise.all([bump(), bump(), bump()])
    expect((await boot()).experimentResult('fixture-a' as never)).toEqual({ total: 3 })
  })

  it('keep finite numbers only', async () => {
    const store = await boot()
    await store.setExperimentResult('fixture-a' as never, {
      replied: 2,
      total: Number.NaN,
      note: 'x' as unknown as number
    })
    expect(store.experimentResult('fixture-a' as never)).toEqual({ replied: 2 })
  })

  it('tell the state listeners, as a switch does', async () => {
    const store = await boot()
    const states: unknown[] = []
    store.onExperimentsState((s) => states.push(s))
    await store.setExperimentResult('fixture-a' as never, { replied: 1 })
    await store.setExperimentOn('fixture-a', true)
    expect(states).toEqual([
      { enabled: {}, results: { 'fixture-a': { replied: 1 } } },
      { enabled: { 'fixture-a': true }, results: { 'fixture-a': { replied: 1 } } }
    ])
  })
})
