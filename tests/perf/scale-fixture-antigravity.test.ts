/**
 * T545 E10: the reference fleet's Antigravity conversations (`brain/<id>/` folders, plus the list of
 * the ones Harnu bound) are read by the real Antigravity listing, and asking for them leaves the
 * Claude part of the fixture exactly as it was, so the Claude cases measure the same fixture before
 * and after E10.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { createHash } from 'node:crypto'
import { readFile, readdir, stat } from 'node:fs/promises'
import { join, relative } from 'node:path'
import {
  REFERENCE_SCALE,
  antigravityIdOf,
  buildScaleFixture,
  copilotIdOf,
  scaled,
  type ScaleFixture
} from './support/scale-fixture'
import { listAntigravitySessions } from '../../src/main/providers/antigravity/session-store'

const SMALL = scaled(REFERENCE_SCALE, 0.01)
/** Every 10th conversation was bound but `agy` never wrote its folder. */
const PRESENT = SMALL.antigravitySessions - Math.floor((SMALL.antigravitySessions + 9) / 10)
const built: ScaleFixture[] = []

async function build(antigravity: boolean): Promise<ScaleFixture> {
  const f = await buildScaleFixture(SMALL, { antigravity })
  built.push(f)
  return f
}

afterEach(async () => {
  for (const f of built.splice(0)) await f.cleanup()
})

/** Every file under `root`, relative path and bytes, hashed in path order. */
async function treeHash(root: string): Promise<string> {
  const files: string[] = []
  const walk = async (dir: string): Promise<void> => {
    for (const name of (await readdir(dir)).sort()) {
      const p = join(dir, name)
      if ((await stat(p)).isDirectory()) await walk(p)
      else files.push(p)
    }
  }
  await walk(root)
  const h = createHash('sha256')
  for (const f of files)
    h.update(relative(root, f))
      .update('\0')
      .update(await readFile(f))
  return h.digest('hex')
}

describe('the reference fleet with Antigravity conversations', () => {
  it('scales the Antigravity dimensions like every other one', () => {
    expect(REFERENCE_SCALE.antigravitySessions).toBe(10_000)
    expect(REFERENCE_SCALE.antigravityLive).toBe(15)
    expect(scaled(REFERENCE_SCALE, 0.25).antigravitySessions).toBe(2_500)
    expect(scaled(REFERENCE_SCALE, 0.01).antigravityLive).toBe(3)
  })

  it('builds no conversation unless a case asks for them', async () => {
    const f = await build(false)
    expect(f.antigravityOwned).toEqual([])
    expect(f.antigravityLiveIds).toEqual([])
    await expect(readdir(f.antigravityBrainRoot)).rejects.toThrow()
  })

  it('writes a brain folder for all but every 10th bound conversation', async () => {
    const f = await build(true)
    expect(f.antigravityOwned).toHaveLength(SMALL.antigravitySessions)
    const names = await readdir(f.antigravityBrainRoot)
    expect(names).toHaveLength(PRESENT)
    expect(names).not.toContain(antigravityIdOf(0))
    expect(names).toContain(antigravityIdOf(1))
    const overview = await readFile(join(f.antigravityBrainRoot, names[0], 'overview.txt'))
    expect(overview.length).toBe(64)
  })

  it('binds each conversation to a fixture folder, a second apart, the newest ones live', async () => {
    const f = await build(true)
    const worktrees = new Set(f.worktrees.map((w) => w.path))
    f.antigravityOwned.forEach((c, n) => {
      expect(c.nativeId).toBe(antigravityIdOf(n))
      expect(worktrees.has(c.cwd)).toBe(true)
      expect(c.boundAt).toBe(Date.UTC(2026, 11, 1, 9) + n * 1000)
    })
    expect(f.antigravityLiveIds).toEqual(
      f.antigravityOwned.slice(-SMALL.antigravityLive).map((c) => c.nativeId)
    )
  })

  it('is read by the real Antigravity listing', async () => {
    const f = await build(true)
    const page = await listAntigravitySessions(f.antigravityBrainRoot, f.antigravityOwned, {
      limit: 1_000
    })
    // A conversation with no folder still lists (a bound row is never lost), not resumable.
    expect(page.sessions).toHaveLength(Math.min(SMALL.antigravitySessions, 1_000))
    expect(page.sessions.filter((s) => s.resumable)).toHaveLength(Math.min(PRESENT, 1_000))
  })

  it('never gives a conversation the id of a Copilot session', () => {
    expect(antigravityIdOf(0)).not.toBe(copilotIdOf(0))
    expect(antigravityIdOf(0)).toMatch(/^[0-9a-f]{8}-a000-4000-8000-[0-9a-f]{12}$/)
    expect(new Set(Array.from({ length: 100 }, (_, n) => antigravityIdOf(n))).size).toBe(100)
  })

  it('leaves the Claude part of the fixture byte for byte as it was', async () => {
    const without = await build(false)
    const withAntigravity = await build(true)
    expect(await treeHash(withAntigravity.projectsRoot)).toBe(await treeHash(without.projectsRoot))
    expect(withAntigravity.knownSessionIds).toEqual(without.knownSessionIds)
    expect(withAntigravity.liveSessionIds).toEqual(without.liveSessionIds)
  })
})
