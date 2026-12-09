/**
 * T545 C6: what the orchestrator guard's boot sweep decides for a Claude session, pinned before
 * the sweep moved behind the adapter. Every assertion here held against the transcript scan in
 * `orchestrator-guard.ts`; the move must keep all of them. `sweep(root)` is the only line that
 * knows how the sweep is driven: since C6, through a Claude adapter reading `root`.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { realTmpdir } from './helpers/tmp'
import { claudeAdapterAt } from './helpers/claude-adapter-at'

let userDataDir = ''
vi.mock('electron', () => ({
  app: {
    getPath: () => userDataDir,
    isPackaged: false,
    getAppPath: () => process.cwd()
  }
}))

import { sweepOnBoot, type ArmedMap } from '../src/main/orchestrator-guard'

const UUID_A = '0b9d2f64-6c1e-4a52-9d0e-3f6a8c1b7e21'
const UUID_B = '5e1c7a90-2b4d-4f13-8a6e-9c0d1b2e3f45'

function armedPath(): string {
  return join(userDataDir, 'orchestrator-guard', 'armed.json')
}

function writeArmedMap(map: ArmedMap): void {
  mkdirSync(join(userDataDir, 'orchestrator-guard'), { recursive: true })
  writeFileSync(armedPath(), JSON.stringify(map), 'utf8')
}

function readArmedMap(): ArmedMap {
  return JSON.parse(readFileSync(armedPath(), 'utf8')) as ArmedMap
}

function projectsRoot(files: string[]): string {
  const root = mkdtempSync(join(realTmpdir(), 'guard-sweep-projects-'))
  for (const rel of files) {
    const abs = join(root, rel)
    mkdirSync(join(abs, '..'), { recursive: true })
    writeFileSync(abs, '{}\n', 'utf8')
  }
  return root
}

async function sweep(root: string): Promise<void> {
  await sweepOnBoot(claudeAdapterAt(root))
}

beforeEach(() => {
  userDataDir = mkdtempSync(join(realTmpdir(), 'guard-sweep-userdata-'))
})

describe('the boot sweep for Claude sessions (characterization)', () => {
  it('keeps a session with a transcript and drops one without', async () => {
    writeArmedMap({
      [UUID_A]: { folder: '/work/example-web', armedAt: 1 },
      [UUID_B]: { folder: '/work/example-web', armedAt: 2 }
    })
    await sweep(projectsRoot([`-work-example-web/${UUID_A}.jsonl`]))
    expect(readArmedMap()).toEqual({ [UUID_A]: { folder: '/work/example-web', armedAt: 1 } })
  })

  it('counts a transcript nested at any depth under the root', async () => {
    writeArmedMap({ [UUID_A]: { folder: '/w', armedAt: 1 } })
    await sweep(projectsRoot([`a/b/c/${UUID_A}.jsonl`]))
    expect(Object.keys(readArmedMap())).toEqual([UUID_A])
  })

  it('counts only a .jsonl file named after the session', async () => {
    writeArmedMap({ [UUID_A]: { folder: '/w', armedAt: 1 } })
    await sweep(projectsRoot([`p/${UUID_A}.json`, `p/${UUID_A}.jsonl.bak`, `p/${UUID_A}/x.txt`]))
    expect(readArmedMap()).toEqual({})
  })

  it('keeps every field of a kept entry, a folder default included', async () => {
    const entry = { folder: '/w', armedAt: 7, source: 'default' as const }
    writeArmedMap({ [UUID_A]: entry })
    await sweep(projectsRoot([`p/${UUID_A}.jsonl`]))
    expect(readArmedMap()).toEqual({ [UUID_A]: entry })
  })

  it('drops every entry when the root is readable but holds no transcript', async () => {
    writeArmedMap({
      [UUID_A]: { folder: '/w', armedAt: 1 },
      [UUID_B]: { folder: '/w', armedAt: 2 }
    })
    await sweep(projectsRoot([]))
    expect(readArmedMap()).toEqual({})
  })

  it('drops a synthetic id that never got a transcript', async () => {
    const synthetic = `synthetic-${UUID_A}`
    writeArmedMap({ [synthetic]: { folder: '/w', armedAt: 1 } })
    await sweep(projectsRoot([`p/${UUID_B}.jsonl`]))
    expect(readArmedMap()).toEqual({})
  })

  it('leaves armed.json untouched when the root cannot be read', async () => {
    const map = { [UUID_A]: { folder: '/w', armedAt: 1 } }
    writeArmedMap(map)
    await sweep(join(realTmpdir(), 'guard-sweep-no-such-root', 'nested'))
    expect(readArmedMap()).toEqual(map)
  })

  it('writes nothing when nothing is armed', async () => {
    await sweep(projectsRoot([]))
    expect(existsSync(armedPath())).toBe(false)
  })
})
