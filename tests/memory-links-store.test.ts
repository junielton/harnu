/**
 * T624 S-1 — the shell of the memory link index (`memory-store.ts`): which files are pages, the
 * derived `.index/links.json`, refreshing and rebuilding it. Real fs under a tmp dir; no mocks.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { promises as fs } from 'node:fs'
import * as path from 'node:path'
import { queryMemory } from '../src/main/mcp/memory-store'
import { realTmpdir } from './helpers/tmp'

let root: string
let dir: string

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(realTmpdir(), 'harnu-links-'))
  dir = path.join(root, 'memory')
})
afterEach(async () => {
  await fs.rm(root, { recursive: true, force: true })
})

/** Write `files` (relative path → content) under `base`. */
async function write(files: Record<string, string>, base = dir): Promise<void> {
  for (const [rel, content] of Object.entries(files)) {
    const file = path.join(base, rel)
    await fs.mkdir(path.dirname(file), { recursive: true })
    await fs.writeFile(file, content)
  }
}

describe('the pages a query reads', () => {
  it('are read directory by directory, each in file-name order', async () => {
    // `a-2.md` sorts before `a.md`, while the id `a` sorts before `a-2`: the match cap makes the
    // difference visible to a caller.
    const files = [
      'a',
      'a-2',
      'index',
      'pages/gotcha-x',
      'pages/gotcha-x-2',
      'roadmap/T1',
      'roadmap/T1-2',
      'sessions/s',
      'archive/x',
      'archive/x-2',
      'learning/l'
    ]
    await write(Object.fromEntries(files.map((f) => [`${f}.md`, 'needle\n'])))

    const { matches } = await queryMemory(dir, 'needle')
    expect(matches.map((m) => m.page)).toEqual([
      'a-2',
      'a',
      'index',
      'pages/gotcha-x-2',
      'pages/gotcha-x',
      'roadmap/T1-2',
      'roadmap/T1',
      'sessions/s',
      'archive/x-2',
      'archive/x',
      'learning/l'
    ])
  })
})
