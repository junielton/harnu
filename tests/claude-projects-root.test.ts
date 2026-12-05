import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { realTmpdir } from './helpers/tmp'

// T545 B1: the Claude projects root (`~/.claude/projects`) has one home. These cases pin what the
// main-process callers read when they are given no root of their own, with HOME pointed at a
// fixture, so moving the default into one helper cannot change where any of them looks.

const h = vi.hoisted(() => ({ home: '' }))
vi.mock('electron', () => ({ ipcMain: { handle: () => undefined } }))
vi.mock('node:os', async (orig) => ({
  ...(await orig<typeof import('node:os')>()),
  homedir: () => h.home
}))

const SID = '11111111-1111-4111-8111-111111111111'
const CWD = '/w/b1-root'
const SLUG = CWD.replace(/[^a-zA-Z0-9]/g, '-')
let root = ''

beforeAll(() => {
  h.home = mkdtempSync(join(realTmpdir(), 'harnu-b1-home-'))
  root = join(h.home, '.claude', 'projects')
  mkdirSync(join(root, SLUG), { recursive: true })
  writeFileSync(
    join(root, SLUG, `${SID}.jsonl`),
    JSON.stringify({
      type: 'user',
      sessionId: SID,
      cwd: CWD,
      message: { role: 'user', content: 'hi' },
      timestamp: '2026-12-01T00:00:00.000Z'
    }) + '\n'
  )
})

afterAll(() => {
  rmSync(h.home, { recursive: true, force: true })
})

describe('callers with no root of their own read ~/.claude/projects', () => {
  it('the statusline fallback reads only transcripts inside it', async () => {
    const { isReadableTranscriptPath } = await import('../src/main/statusline-fallback')
    expect(isReadableTranscriptPath(SID, join(root, SLUG, `${SID}.jsonl`))).toBe(true)
    expect(
      isReadableTranscriptPath(SID, join(h.home, '.claude', 'projects-other', `${SID}.jsonl`))
    ).toBe(false)
    expect(isReadableTranscriptPath(SID, join(h.home, '.claude', `${SID}.jsonl`))).toBe(false)
  })

  it('the cleanup transcript probe lists its project folders', async () => {
    const { fsTranscriptProbe } = await import('../src/main/gc/gc-transcripts')
    expect(await fsTranscriptProbe().listProjectDirs()).toEqual([SLUG])
  })

  it('the orphan-transcript probe lists its project folders', async () => {
    const { fsOrphanProbe } = await import('../src/main/gc/gc-orphan-transcripts')
    expect(await fsOrphanProbe().listSlugs()).toEqual([SLUG])
  })

  it('the folder scan finds the folder recorded there', async () => {
    const { scanFoldersStreamed } = await import('../src/main/claude-reader')
    const scan = await scanFoldersStreamed({})
    expect(scan.ok).toBe(true)
    expect(scan.folders.map((f) => f.path)).toContain(CWD)
  })
})
