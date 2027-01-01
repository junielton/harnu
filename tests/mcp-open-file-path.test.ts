import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { promises as fs, writeFileSync } from 'node:fs'
import * as path from 'node:path'

vi.mock('electron', () => ({
  app: { getPath: (): string => realTmpdir(), isPackaged: false, getAppPath: () => process.cwd() },
  dialog: {},
  shell: {},
  BrowserWindow: class {},
  ipcMain: { handle: (): void => {}, on: (): void => {} }
}))

vi.mock('../src/main/markdown-read', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/main/markdown-read')>()
  return {
    ...actual,
    markdownKnownRoots: async () => [(globalThis as Record<string, unknown>).__TEST_ROOT__]
  }
})

import type { CommandBridge } from '../src/main/command-bridge'
import { WIRED_TOOLS } from '../src/main/mcp/tool-handlers'
import { realTmpdir } from './helpers/tmp'
import { recordingIdle } from '../src/main/artifacts/record'

/**
 * Tabs shell S-7 — one file, one tab. `open_file` hands the renderer the file's normalised path, so the same file
 * named two ways (`<folder>/./e.md`, `<folder>/sub/../e.md`) reaches the one tab the dedup finds, never a second one.
 */

const openFileHandler = WIRED_TOOLS.find((t) => t.op === 'open_file')!.handler!

let folder: string

beforeEach(async () => {
  folder = await fs.realpath(await fs.mkdtemp(path.join(realTmpdir(), 'harnu-open-file-')))
  ;(globalThis as Record<string, unknown>).__TEST_ROOT__ = folder
  writeFileSync(path.join(folder, 'e.md'), '# e\n')
})

afterEach(async () => {
  // A verb does not wait for its artifact record: let it end before the folder goes.
  await recordingIdle()
  await fs.rm(folder, { recursive: true, force: true })
  delete (globalThis as Record<string, unknown>).__TEST_ROOT__
})

describe('open_file names the file by its normalised path (tabs shell S-7)', () => {
  it.each([['./e.md'], ['sub/../e.md'], ['.//e.md']])(
    '%s reaches the renderer as <folder>/e.md',
    async (rel) => {
      const dispatch = vi.fn(async () => ({ ok: true }))
      const bridge = { dispatch } as unknown as CommandBridge
      const ctx = {
        folder,
        folders: [{ path: folder }],
        denyFolders: [],
        bridge
      } as unknown as Parameters<typeof openFileHandler>[1]

      const res = await openFileHandler({ folder, path: `${folder}/${rel}` }, ctx)

      expect(res.isError).toBeFalsy()
      expect(dispatch).toHaveBeenCalledWith('pane.openMarkdown', {
        worktreePath: folder,
        filePath: path.join(folder, 'e.md')
      })
    }
  )
})
