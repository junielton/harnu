import { afterEach, describe, expect, it } from 'vitest'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { createStallLog } from '../src/main/monitor/stall-log'
import type { StallRecord } from '../src/main/monitor/stall-core'
import { startStallMonitor } from '../src/main/monitor/stall-monitor'
import { realTmpdir } from './helpers/tmp'

const rec = (atMs: number, owner: string): StallRecord => ({
  atMs,
  thread: 'main',
  durationMs: 120,
  owner,
  ownerKind: 'job'
})

let dir = ''
afterEach(async () => {
  if (dir) await rm(dir, { recursive: true, force: true })
})

describe("the pty host's records", () => {
  const host = (atMs: number, owner = 'pty-host'): StallRecord => ({
    ...rec(atMs, owner),
    thread: 'pty-host'
  })

  it('go to a file pair of their own, and are read back with the others in order', async () => {
    dir = await mkdtemp(join(realTmpdir(), 'stall-log-'))
    const now = Date.now()
    const log = createStallLog(dir)
    log.append(rec(now - 20, 'job:main'))
    log.append(host(now - 30))
    log.append(host(now - 10))
    await log.flush()

    const own = await readFile(join(dir, 'stalls.pty-host.jsonl'), 'utf8')
    expect(own.trim().split('\n')).toHaveLength(2)
    expect(await readFile(join(dir, 'stalls.jsonl'), 'utf8')).not.toContain('pty-host')
    const loaded = await createStallLog(dir).load(now)
    expect(loaded.map((r) => r.atMs)).toEqual([now - 30, now - 20, now - 10])
  })

  it('never rotate a main or renderer record away', async () => {
    dir = await mkdtemp(join(realTmpdir(), 'stall-log-'))
    const now = Date.now()
    const log = createStallLog(dir)
    log.append(rec(now, 'job:main'))
    await log.flush()
    // Two rotations' worth of the host's records: the other pair is not touched.
    for (let round = 0; round < 2; round++) {
      for (let i = 0; i < 1200; i++) log.append(host(now, 'h'.repeat(1000)))
      await log.flush()
    }
    await expect(readFile(join(dir, 'stalls.pty-host.1.jsonl'), 'utf8')).resolves.toContain('hhh')
    expect(await readFile(join(dir, 'stalls.jsonl'), 'utf8')).toContain('job:main')
    await expect(readFile(join(dir, 'stalls.1.jsonl'), 'utf8')).rejects.toThrow()
  })

  it('leave no file behind where there never was a host', async () => {
    dir = await mkdtemp(join(realTmpdir(), 'stall-log-'))
    await createStallLog(dir).load(Date.now())
    await expect(readFile(join(dir, 'stalls.pty-host.jsonl'), 'utf8')).rejects.toThrow()
  })

  it('are recorded by the monitor under the pty host as owner', async () => {
    dir = await mkdtemp(join(realTmpdir(), 'stall-log-'))
    const monitor = startStallMonitor({ logDir: dir, patchTimers: false, watchdog: false })
    monitor.ptyHostStall(10_000)
    await monitor.stop()
    const [line] = (await readFile(join(dir, 'stalls.pty-host.jsonl'), 'utf8')).trim().split('\n')
    expect(JSON.parse(line!)).toMatchObject({
      thread: 'pty-host',
      durationMs: 10_000,
      owner: 'pty-host'
    })
    expect(monitor.summary().main.offenders.map((o) => o.owner)).not.toContain('pty-host')
  })
})

describe('stall log boot load', () => {
  it('keeps a record appended while the previous run is being loaded', async () => {
    dir = await mkdtemp(join(realTmpdir(), 'stall-log-'))
    const now = Date.now()
    const old = rec(now - 60_000, 'job:from-last-run')
    await writeFile(join(dir, 'stalls.jsonl'), JSON.stringify(old) + '\n')

    const log = createStallLog(dir)
    const loaded = log.load(now) // not awaited: boot never waits for it
    log.append(rec(now, 'job:during-boot'))
    const flushed = log.flush() // a flush landing mid-load must not be truncated away
    await Promise.all([loaded, flushed])

    const text = await readFile(join(dir, 'stalls.jsonl'), 'utf8')
    expect(text).toContain('job:from-last-run')
    expect(text).toContain('job:during-boot')
    await log.dispose()
  })
})
