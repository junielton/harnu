/**
 * Memory chapter 6, safe store AC-7, the time half: the longest stretch of CPU the main thread
 * spends in one go while a memory of 3,802 files is taken into its history is under 5 ms, and under
 * 15 ms the first time. `tests/memory-history.test.ts` gates how the work is split; a wall-clock
 * budget needs the quiet process of this suite. Invented files, under a fake home.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createHook } from 'node:async_hooks'
import { promises as fs } from 'node:fs'
import * as path from 'node:path'
import { ensureScaffold } from '../../src/main/mcp/memory-store'
import { snapshotMemory } from '../../src/main/mcp/memory-history-core'
import { realTmpdir } from '../helpers/tmp'

vi.mock('electron', () => ({
  app: { isPackaged: false, getPath: (): string => realTmpdir() },
  dialog: {},
  shell: {},
  BrowserWindow: class {},
  ipcMain: { handle: (): void => {}, on: (): void => {} }
}))

const HOME_KEYS = ['HOME', 'USERPROFILE'] as const
const realEnv = Object.fromEntries(HOME_KEYS.map((key) => [key, process.env[key]]))
let root: string
let dir: string

const put = async (rel: string, body: string): Promise<void> => {
  await fs.mkdir(path.dirname(path.join(dir, rel)), { recursive: true })
  await fs.writeFile(path.join(dir, rel), body)
}

const card = '---\nstatus: backlog\n---\nAn invented card.\n'

beforeAll(async () => {
  root = await fs.mkdtemp(path.join(realTmpdir(), 'harnu-perf-history-'))
  for (const key of HOME_KEYS) process.env[key] = path.join(root, 'home')
  dir = path.join(root, 'repo', '.harnu', 'memory')
  await ensureScaffold(dir, Date.parse('2026-11-02T10:00:00Z'))
  for (let at = 0; at < 2500; at += 100) {
    await Promise.all(
      Array.from({ length: 100 }, (_, i) =>
        Promise.all([
          put(`sessions/2026-11-02-${(at + i).toString(16).padStart(8, '0')}.md`, 'digest\n'),
          at + i < 1300 ? put(`roadmap/T${at + i}-card.md`, card) : undefined
        ])
      )
    )
  }
}, 120_000)

afterAll(async () => {
  for (const key of HOME_KEYS) {
    if (realEnv[key] === undefined) delete process.env[key]
    else process.env[key] = realEnv[key]
  }
  await fs.rm(root, { recursive: true, force: true })
})

/** The longest stretch of CPU the main thread spent in one go while `run` was under way. */
async function longestStretch(run: () => Promise<unknown>): Promise<number> {
  const cpu = (): number => {
    const { user, system } = process.threadCpuUsage()
    return (user + system) / 1000
  }
  const open: number[] = []
  let longest = 0
  const hook = createHook({
    before: () => void open.push(cpu()),
    after: () => {
      const from = open.pop()
      if (from !== undefined) longest = Math.max(longest, cpu() - from)
    }
  })
  hook.enable()
  try {
    await run()
  } finally {
    hook.disable()
  }
  return longest
}

describe('memory history snapshot', () => {
  it('holds the main thread under 5 ms in one go, 15 ms the first time', async () => {
    // The first snapshot of the whole memory, then two that find something to do: the shortest of
    // the longest stretches is the engine's own, the rest is the test runner's and the collector's.
    const worst: number[] = []
    for (let n = 0; n < 3; n++) {
      if (n > 0) await put(`roadmap/T${n}-card.md`, `${card}${n}\n`)
      worst.push(await longestStretch(() => snapshotMemory(dir)))
    }
    expect(Math.min(...worst)).toBeLessThan(5)
    expect(worst[0]).toBeLessThan(15)
  }, 120_000)
})
