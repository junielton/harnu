/**
 * T545 F3: a `group` child leads its own process group, and stopping it stops everything it started.
 * POSIX only (Windows ignores `group` until F11). Runs in-process and against the real helper script.
 */
import { ChildProcess } from 'node:child_process'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  spawnChild,
  startSpawnRunner,
  stopSpawnRunner,
  type SpawnChildOptions,
  type SpawnedChild
} from '../src/main/spawn-runner'
import { createHelperCore } from '../src/main/spawn-helper'
import type { FromHelper } from '../src/main/spawn-protocol'
import { forkedHelperFactory } from './support/spawn-helper-fork'

/** Prints its background child's pid, then waits for it. */
const PARENT = 'sleep 30 & echo $! ; wait'
/** The same with the grandchild off the parent's pipes, so the parent's `close` does not wait for it. */
const QUIET_PARENT = 'sleep 30 </dev/null >/dev/null 2>&1 & echo $! ; wait'

/** Every pid a test saw, killed at the end whatever happened. */
const seen: number[] = []
afterEach(() => {
  stopSpawnRunner()
  vi.restoreAllMocks()
  for (const pid of seen.splice(0)) {
    try {
      process.kill(pid, 'SIGKILL')
    } catch {
      /* already gone */
    }
  }
})

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

const gone = (pid: number): Promise<void> =>
  vi.waitFor(() => expect(alive(pid)).toBe(false), { timeout: 2000, interval: 20 })

const exited = (child: SpawnedChild): Promise<string | null> =>
  new Promise((resolve) => child.once('exit', (_code, signal) => resolve(signal as string | null)))

/** Start `sh -c <script>` and read the pid its first line prints. */
async function family(
  script: string,
  opts: SpawnChildOptions
): Promise<{ child: SpawnedChild; pid: number; grandchild: number }> {
  const child = spawnChild('sh', ['-c', script], opts)
  const grandchild = await new Promise<number>((resolve, reject) => {
    let out = ''
    child.on('error', reject)
    child.stdout!.on('data', (d: Buffer) => {
      out += String(d)
      if (out.includes('\n')) resolve(Number(out.trim()))
    })
  })
  await vi.waitFor(() => expect(child.pid).toBeTypeOf('number'))
  seen.push(child.pid!, grandchild)
  expect(alive(grandchild)).toBe(true)
  return { child, pid: child.pid!, grandchild }
}

describe.skipIf(process.platform === 'win32')('process groups in the spawn runner', () => {
  describe.each(['in-process', 'helper'] as const)('%s', (mode) => {
    const start = (): void => {
      if (mode === 'helper') startSpawnRunner(forkedHelperFactory)
    }

    it("a group child's kill reaches its grandchildren", async () => {
      start()
      const { child, grandchild } = await family(PARENT, { group: true })
      expect(child.kill('SIGTERM')).toBe(true)
      await gone(grandchild)
    })

    it("a plain child's kill does not", async () => {
      start()
      const { child, pid, grandchild } = await family(PARENT, {})
      child.kill('SIGTERM')
      await gone(pid)
      expect(alive(grandchild)).toBe(true)
    })
  })

  it('killAll takes group children but leaves detached ones', async () => {
    startSpawnRunner(forkedHelperFactory)
    const group = await family(QUIET_PARENT, { group: true })
    const detached = await family(QUIET_PARENT, { detached: true })
    stopSpawnRunner()
    await gone(group.grandchild)
    await gone(group.pid)
    expect(alive(detached.pid)).toBe(true)
  })

  it('a kill sent before the pid is known reaches the group', async () => {
    startSpawnRunner(forkedHelperFactory)
    const child = spawnChild('sh', ['-c', "trap '' TERM; sleep 30 & wait"], { group: true })
    child.on('error', () => {})
    const signal = exited(child)
    expect(child.pid).toBeUndefined()
    expect(child.kill('SIGKILL')).toBe(true)
    const timeout = new Promise((r) => setTimeout(() => r('timed out'), 2000))
    expect(await Promise.race([signal, timeout])).toBe('SIGKILL')
  })

  it('group is not detached', async () => {
    const unref = vi.spyOn(ChildProcess.prototype, 'unref')
    const posted: FromHelper[] = []
    const core = createHelperCore((m) => posted.push(m))
    const spawnOne = async (
      id: number,
      o: { group?: boolean; detached?: boolean }
    ): Promise<void> => {
      const stdio: ['ignore', 'ignore', 'ignore'] = ['ignore', 'ignore', 'ignore']
      core.onMessage({ t: 'spawn', id, file: 'sleep', args: ['30'], o: { ...o, stdio } })
      await vi.waitFor(() => {
        const m = posted.find((p) => p.t === 'spawned' && p.id === id) as
          { pid?: number } | undefined
        expect(m?.pid).toBeTypeOf('number')
        seen.push(m!.pid!)
      })
    }
    await spawnOne(1, { group: true })
    expect(unref).not.toHaveBeenCalled()
    await spawnOne(2, { detached: true })
    expect(unref).toHaveBeenCalledTimes(1)
    core.killAll()
    await vi.waitFor(() => expect(posted.some((p) => p.t === 'close' && p.id === 1)).toBe(true))
    expect(posted.some((p) => p.t === 'close' && p.id === 2)).toBe(false)
  })
})
