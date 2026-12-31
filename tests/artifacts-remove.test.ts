/**
 * Artifacts S-4: Remove, in main (docs/specs/2026-12-30-artifacts/spec.md, AC-72). The renderer's half (the confirm
 * with unsaved edits, the tab that closes, the focus) is in `artifacts-index.test.ts`.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { mkRealTmp } from './helpers/tmp'

const handlers = vi.hoisted(() => new Map<string, (e: unknown, args: unknown) => unknown>())
vi.mock('electron', () => ({
  ipcMain: {
    handle: (channel: string, run: (e: unknown, args: unknown) => unknown) =>
      void handlers.set(channel, run)
  }
}))

// Recording asks which folders Harnu knows: no sidebar and no transcripts here.
vi.mock('../src/main/user-projects', async (orig) => ({
  ...(await orig<typeof import('../src/main/user-projects')>()),
  readUserProjects: async () => ({ projects: [] })
}))
vi.mock('../src/main/claude-reader', async (orig) => ({
  ...(await orig<typeof import('../src/main/claude-reader')>()),
  scanFolders: async () => []
}))
import {
  createArtifactStore,
  onArtifactsChanged,
  resetArtifactStores,
  type RecordInput
} from '../src/main/artifacts/store'
import { listArtifacts } from '../src/main/artifacts/list'
import { removeArtifact } from '../src/main/artifacts/remove'
import { registerArtifactIpc, type ArtifactIpcDeps } from '../src/main/artifacts/ipc'
import { createWalkStore } from '../src/main/walk/walk-store'
import type { WalkScript } from '../src/shared/walk-schema'
import type { ArtifactChange, ArtifactRecord } from '../src/shared/artifacts'

let base: string
let repo: string
let trashDir: string
let off: () => void
let changes: ArtifactChange[]

function file(rel: string, body: string): string {
  const abs = join(repo, rel)
  mkdirSync(dirname(abs), { recursive: true })
  writeFileSync(abs, body)
  return abs
}

const record = async (target: RecordInput['target']): Promise<ArtifactRecord> =>
  (await createArtifactStore(repo).record({
    worktree: repo,
    via: 'open_file',
    sessionId: 'aaaaaaaa-1111-4111-8111-111111111111',
    sessionName: null,
    target
  }))!

const ids = async (): Promise<string[]> =>
  (await listArtifacts({ folder: repo, scope: 'project' })).artifacts.map((a) => a.id)

/** The system trash: the directory is moved away whole, and can be taken back. */
const trash = async (dir: string): Promise<void> => {
  renameSync(dir, join(trashDir, dir.split('/').pop()!))
}

beforeEach(() => {
  base = mkRealTmp('harnu-artifacts-remove-')
  repo = join(base, 'example-web')
  trashDir = join(base, 'trash')
  mkdirSync(trashDir)
  mkdirSync(repo, { recursive: true })
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: repo })
  resetArtifactStores()
  changes = []
  off = onArtifactsChanged((c) => changes.push(c))
})
afterEach(() => {
  off()
  rmSync(base, { recursive: true, force: true })
})

describe('remove is recoverable and never touches the source', () => {
  it('moves the record and the copy to the trash, together', async () => {
    const source = file('.harnu/out/notes.md', '# Notes\n')
    const rec = await record({ file: source })
    const dir = join(createArtifactStore(repo).dir, rec.id)
    changes = []

    expect(await removeArtifact({ id: rec.id, folder: repo }, { trash })).toEqual({ ok: true })

    expect(existsSync(dir)).toBe(false)
    expect(existsSync(join(trashDir, rec.id, 'meta.json'))).toBe(true)
    expect(existsSync(join(trashDir, rec.id, 'files', 'notes.md'))).toBe(true)
    expect(readFileSync(source, 'utf8')).toBe('# Notes\n')
    expect(await ids()).toEqual([])
    expect(changes.map((c) => [c.id, c.reason])).toEqual([[rec.id, 'removed']])
    // The index on disk lost the row too: a restart does not bring it back.
    resetArtifactStores()
    expect(await ids()).toEqual([])
  })

  it('leaves a walk itself where it is', async () => {
    const walks = createWalkStore(repo)
    const script = {
      title: 'Replay checks',
      purpose: 'check',
      source: { kind: 'branch', branch: 'main' },
      checks: [
        {
          id: 'one',
          title: 'Open the list',
          why: 'So the queue is visible.',
          where: { text: 'The dashboard' },
          do: [{ text: 'Open it', see: 'A list' }],
          passes: 'A list shows.',
          nothingFromHere: 'It needs eyes.'
        }
      ]
    } as unknown as WalkScript
    const made = await walks.createWalk(script)
    const rec = await record({ walkId: made.walkId, title: script.title })

    await removeArtifact({ id: rec.id, folder: repo }, { trash })

    expect(await walks.readWalk(made.walkId)).not.toBeNull()
  })

  it('removes nothing when the trash is not available', async () => {
    const rec = await record({ file: file('.harnu/out/notes.md', '# Notes\n') })
    changes = []

    const res = await removeArtifact(
      { id: rec.id, folder: repo },
      {
        trash: async () => {
          throw new Error('no trash on this system')
        }
      }
    )

    expect(res).toEqual({ ok: false, error: 'TRASH_UNAVAILABLE' })
    expect(existsSync(join(createArtifactStore(repo).dir, rec.id, 'meta.json'))).toBe(true)
    expect(await ids()).toEqual([rec.id])
    expect(changes).toEqual([])
  })

  it('records a new artifact when the same file is shown again', async () => {
    const source = file('.harnu/out/notes.md', '# Notes\n')
    const first = await record({ file: source })
    await removeArtifact({ id: first.id, folder: repo }, { trash })

    const second = await record({ file: source })

    expect(second.id).not.toBe(first.id)
    expect(second.rev).toBe(1)
    expect(await ids()).toEqual([second.id])
  })

  it('refuses an id the repo does not have, and trashes nothing', async () => {
    let asked = 0
    const res = await removeArtifact(
      { id: 'art-00000000', folder: repo },
      { trash: async () => void asked++ }
    )
    expect(res).toEqual({ ok: false, error: 'NOT_FOUND' })
    expect(asked).toBe(0)
  })
})

describe('main’s wiring', () => {
  it('removes through the trash it was given, and sends the change to the window', async () => {
    const rec = await record({ file: file('.harnu/out/notes.md', '# Notes\n') })
    const send = vi.fn()
    const moved = vi.fn(trash)
    const stop = registerArtifactIpc({
      send,
      trash: moved,
      isTrusted: () => true
    } as unknown as ArtifactIpcDeps)

    const res = await handlers.get('artifacts:remove')!(
      { senderFrame: { url: 'app://index' } },
      { id: rec.id, folder: repo }
    )
    stop()

    expect(res).toEqual({ ok: true })
    expect(moved).toHaveBeenCalledWith(join(createArtifactStore(repo).dir, rec.id))
    expect(send).toHaveBeenCalledWith('artifacts:changed', { id: rec.id, reason: 'removed' })
  })

  // `index.ts` cannot be imported here (it boots the app), so what it passes in is read from its text.
  it('index.ts passes in the system trash and the app window', () => {
    const main = readFileSync(resolve(__dirname, '../src/main/index.ts'), 'utf8')
    const from = main.slice(main.indexOf('registerArtifactIpc({'))
    const passed = from.slice(0, from.indexOf('\n  })'))
    expect(passed).toContain('trash: (dir) => shell.trashItem(dir),')
    expect(passed).toContain(
      'send: (channel, payload) => mainWindow?.webContents.send(channel, payload),'
    )
  })
})
