/**
 * T545 D8 (plan D-3, Review Focus 1): the reference fleet's Copilot session store is read by the real
 * Copilot listing, and asking for it leaves the Claude part of the fixture exactly as it was, so the
 * Claude cases measure the same fixture before and after D8.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { createHash } from 'node:crypto'
import { readFile, readdir, stat } from 'node:fs/promises'
import { join, relative } from 'node:path'
import {
  REFERENCE_SCALE,
  buildScaleFixture,
  scaled,
  type ScaleFixture
} from './support/scale-fixture'
import {
  listCopilotSessions,
  readWorkspaceYaml
} from '../../src/main/providers/copilot/session-store'

const SMALL = scaled(REFERENCE_SCALE, 0.02)
const built: ScaleFixture[] = []

async function build(copilot: boolean): Promise<ScaleFixture> {
  const f = await buildScaleFixture(SMALL, { copilot })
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

describe('the reference fleet with a Copilot session store', () => {
  it('scales the Copilot dimensions like every other one', () => {
    expect(REFERENCE_SCALE.copilotSessions).toBe(10_000)
    expect(REFERENCE_SCALE.copilotLive).toBe(15)
    expect(scaled(REFERENCE_SCALE, 0.25).copilotSessions).toBe(2_500)
  })

  it('builds no Copilot store unless a case asks for one', async () => {
    const f = await build(false)
    expect(f.copilotSessionIds).toEqual([])
    await expect(readdir(f.copilotStateRoot)).rejects.toThrow()
  })

  it('writes one folder per session, read by the real Copilot listing', async () => {
    const f = await build(true)
    const names = await readdir(f.copilotStateRoot)
    expect(names.sort()).toEqual([...f.copilotSessionIds].sort())
    const page = await listCopilotSessions(f.copilotStateRoot, { limit: 1_000 })
    expect(page.sessions).toHaveLength(Math.min(SMALL.copilotSessions, 1_000))
    // Every session resolved a folder, from workspace.yaml or from the log's first line.
    const worktrees = new Set(f.worktrees.map((w) => w.path))
    for (const s of page.sessions) expect(worktrees.has(s.cwd)).toBe(true)
  })

  it('leaves every 10th session without workspace.yaml, so the log fallback is measured too', async () => {
    const f = await build(true)
    const first = f.copilotSessionIds[0]
    await expect(readFile(join(f.copilotStateRoot, first, 'workspace.yaml'))).rejects.toThrow()
    const second = f.copilotSessionIds[1]
    const yaml = readWorkspaceYaml(
      await readFile(join(f.copilotStateRoot, second, 'workspace.yaml'), 'utf8')
    )
    expect(yaml.id).toBe(second)
  })

  it('writes a valid ISO updated_at in every workspace.yaml', async () => {
    const f = await build(true)
    for (const id of f.copilotSessionIds.slice(1, 70)) {
      const text = await readFile(join(f.copilotStateRoot, id, 'workspace.yaml'), 'utf8').catch(
        () => null
      )
      if (text === null) continue
      const raw = /^updated_at: (.+)$/m.exec(text)?.[1] ?? ''
      expect(new Date(raw).toISOString()).toBe(raw)
      expect(readWorkspaceYaml(text).updatedAt).toBe(Date.parse(raw))
    }
  })

  it('gives each live session a lock of its own', async () => {
    const f = await build(true)
    expect(f.copilotLiveIds).toHaveLength(SMALL.copilotLive)
    for (const id of f.copilotLiveIds) {
      const locks = (await readdir(join(f.copilotStateRoot, id))).filter((n) =>
        /^inuse\.\d+\.lock$/.test(n)
      )
      expect(locks).toHaveLength(1)
    }
  })

  it('leaves the Claude part of the fixture byte for byte as it was', async () => {
    const without = await build(false)
    const withCopilot = await build(true)
    expect(await treeHash(withCopilot.projectsRoot)).toBe(await treeHash(without.projectsRoot))
    expect(withCopilot.knownSessionIds).toEqual(without.knownSessionIds)
    expect(withCopilot.liveSessionIds).toEqual(without.liveSessionIds)
  })
})
