import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { promises as fs } from 'node:fs'
import { join } from 'node:path'
import {
  scanFoldersStreamed,
  __resetHeaderCacheForTests,
  __scrapeMissesForTests,
  __scrapeYieldsForTests
} from '../src/main/claude-reader'
import { realTmpdir } from './helpers/tmp'

/**
 * S-2 (spec 2026-12-01-fast-cold-boot, G-3, PR #410 verification): a scan hands the event loop a turn
 * after every file it scrapes, so IPC and typing are served while thousands of transcripts are read.
 * The perf case cannot see this yield go (async file reads already give the loop turns on a quiet
 * machine), so it is counted: one turn per scraped file, never fewer.
 */

let root: string
beforeEach(async () => {
  __resetHeaderCacheForTests()
  root = await fs.mkdtemp(join(realTmpdir(), 'harnu-yield-'))
})
afterEach(async () => {
  await fs.rm(root, { recursive: true, force: true })
})

async function addSlugs(slugs: number, filesPer: number): Promise<void> {
  for (let i = 0; i < slugs; i++) {
    const cwd = `/w/y${i}`
    const dir = join(root, cwd.replace(/[^a-zA-Z0-9]/g, '-'))
    await fs.mkdir(dir, { recursive: true })
    for (let k = 0; k < filesPer; k++) {
      const sid = `s${i}-${k}`
      await fs.writeFile(
        join(dir, `${sid}.jsonl`),
        JSON.stringify({
          type: 'user',
          sessionId: sid,
          cwd,
          message: { role: 'user', content: 'hi' },
          timestamp: '2026-12-01T00:00:00.000Z'
        }) + '\n'
      )
    }
  }
}

describe('scan yields to the event loop (S-2 G-3)', () => {
  it('takes one event-loop turn per scraped file', async () => {
    await addSlugs(6, 8)
    const before = __scrapeYieldsForTests()
    const scan = await scanFoldersStreamed({ rootDir: root })
    expect(scan.folders).toHaveLength(6)
    const scraped = __scrapeMissesForTests()
    expect(scraped).toBeGreaterThanOrEqual(48)
    expect(__scrapeYieldsForTests() - before).toBeGreaterThanOrEqual(scraped)
  })
})
