import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtemp, rm, mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { spans } from '../src/main/monitor/stall-owner'
import { mainCheckoutRoot } from '../src/main/data-dir'
import { hideRemovedFolders } from '../src/main/gc/gc-removed-folders'

// Names are checked by what the owner wrappers record, not by timing: the ring keeps only spans
// of at least MIN_SPAN_MS, and a quick walk is shorter than that.

vi.mock('electron', () => ({
  app: { getPath: () => join(tmpdir(), 'harnu-owner-names-userdata') }
}))

let recorded: string[] = []
const realRecord = spans.record
let dir: string

beforeEach(async () => {
  recorded = []
  spans.record = ((owner: string, kind, start, end, self) => {
    recorded.push(owner)
    realRecord(owner, kind, start, end, self)
  }) as typeof spans.record
  dir = await mkdtemp(join(tmpdir(), 'owner-names-'))
  await mkdir(join(dir, 'a', 'b'), { recursive: true })
})

afterEach(async () => {
  spans.record = realRecord
  await rm(dir, { recursive: true, force: true })
})

describe('named stall owners (T893 AC-1)', () => {
  it('names the synchronous main-checkout walk', () => {
    mainCheckoutRoot(join(dir, 'a', 'b'))
    expect(recorded).toContain('data-dir:mainCheckoutRoot')
  })

  it('names the removed-folder filter pass, async part included', async () => {
    const folders = [{ path: join(dir, 'a') }]
    await hideRemovedFolders(folders)
    expect(recorded).toContain('gc:hideRemovedFolders')
  })
})
