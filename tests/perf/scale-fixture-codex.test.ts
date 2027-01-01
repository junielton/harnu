/**
 * T545 F11: the reference fleet's Codex threads are read by the real Codex listing, and asking for them
 * leaves the Claude part of the fixture exactly as it was, so the Claude cases measure the same fixture
 * before and after F11.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { createHash } from 'node:crypto'
import { readFile, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { createCodexListing } from '../../src/main/providers/codex/listing'
import {
  REFERENCE_SCALE,
  antigravityIdOf,
  buildScaleFixture,
  codexIdOf,
  copilotIdOf,
  scaled,
  type ScaleFixture
} from './support/scale-fixture'

const SMALL = scaled(REFERENCE_SCALE, 0.01)
const built: ScaleFixture[] = []

async function build(codex: boolean): Promise<ScaleFixture> {
  const f = await buildScaleFixture(SMALL, { codex })
  built.push(f)
  return f
}

afterEach(async () => {
  for (const f of built.splice(0)) await f.cleanup()
})

/** Every file under `root`, relative path and bytes, hashed in path order. */
async function treeHash(root: string): Promise<string> {
  const entries = await readdir(root, { recursive: true, withFileTypes: true })
  const files = entries
    .filter((e) => e.isFile())
    .map((e) => join(e.parentPath, e.name))
    .sort()
  const h = createHash('sha256')
  for (const f of files) {
    h.update(f.slice(root.length))
      .update('\0')
      .update(await readFile(f))
  }
  return h.digest('hex')
}

/** The fields of a thread in the recorded `thread/list` answer of Codex 0.180.0. */
async function recordedFields(): Promise<string[]> {
  const file = join(
    __dirname,
    '../../evals/t545-codex/results/0.180.0/transcripts/s8-harnu-after-restart.jsonl'
  )
  for (const line of (await readFile(file, 'utf8')).split('\n').filter(Boolean)) {
    const data = JSON.parse(line).msg?.result?.data
    if (Array.isArray(data) && data[0]?.preview !== undefined) return Object.keys(data[0]).sort()
  }
  throw new Error('no thread/list answer in the recording')
}

describe('the reference fleet with Codex threads', () => {
  it('scales the Codex dimensions like every other one', () => {
    expect(REFERENCE_SCALE.codexSessions).toBe(10_000)
    expect(REFERENCE_SCALE.codexLive).toBe(15)
    expect(scaled(REFERENCE_SCALE, 0.25).codexSessions).toBe(2_500)
    expect(SMALL.codexLive).toBe(3)
  })

  it('makes no thread unless a case asks for them', async () => {
    const f = await build(false)
    expect(f.codexThreads).toEqual([])
    expect(f.codexLiveIds).toEqual([])
  })

  it('makes threads with the fields Codex 0.180.0 was recorded with, newest first', async () => {
    const f = await build(true)
    expect(f.codexThreads).toHaveLength(SMALL.codexSessions)
    expect(Object.keys(f.codexThreads[0]).sort()).toEqual(await recordedFields())
    const times = f.codexThreads.map((t) => t.updatedAt)
    expect(times).toEqual([...times].sort((a, b) => b - a))
    expect(f.codexLiveIds).toEqual(f.codexThreads.slice(0, SMALL.codexLive).map((t) => t.id))
  })

  it('is read by the real Codex listing, every thread of it', async () => {
    const f = await build(true)
    const ask = async <T>(): Promise<T> => ({ data: f.codexThreads, nextCursor: null }) as T
    const listing = createCodexListing({ running: () => ask, borrow: (use) => use(ask) })
    const rows = await listing.list({ limit: 1_000 })
    expect(rows.map((r) => r.nativeId)).toEqual(f.codexThreads.map((t) => t.id))
    expect(rows.every((r) => r.title && r.branch && r.resumable)).toBe(true)
  })

  it('never gives a thread the id of another client\u2019s session', () => {
    expect(codexIdOf(0)).not.toBe(copilotIdOf(0))
    expect(codexIdOf(0)).not.toBe(antigravityIdOf(0))
    expect(new Set(Array.from({ length: 100 }, (_, n) => codexIdOf(n))).size).toBe(100)
  })

  it('leaves the Claude part of the fixture byte for byte as it was', async () => {
    const without = await build(false)
    const withCodex = await build(true)
    expect(await treeHash(withCodex.projectsRoot)).toBe(await treeHash(without.projectsRoot))
    expect(withCodex.knownSessionIds).toEqual(without.knownSessionIds)
    expect(withCodex.liveSessionIds).toEqual(without.liveSessionIds)
  })
})
