/**
 * The one-time import of the old side panes (tabs shell S-6) asks main for a folder's entry in
 * `helpers.json`. "No entry" lets the renderer mark the folder imported for good, so a file main could
 * not read (an I/O error, broken JSON, a schema it does not know) must never answer "no entry": it
 * rejects, and the folder stays unmarked until its panes can be read (docs/lessons/code-patterns/005).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { promises as fs } from 'node:fs'
import * as path from 'node:path'

const hoisted = vi.hoisted(() => ({ userData: '' }))
vi.mock('electron', () => ({ app: { getPath: () => hoisted.userData } }))

import { getHelpersForWorktree, readHelpers } from '../src/main/helpers-store'
import { realTmpdir } from './helpers/tmp'

let folder = ''

beforeEach(async () => {
  hoisted.userData = await fs.mkdtemp(path.join(realTmpdir(), 'helpers-unreadable-'))
  folder = await fs.mkdtemp(path.join(realTmpdir(), 'helpers-folder-'))
  vi.spyOn(console, 'warn').mockImplementation(() => undefined)
})

afterEach(async () => {
  vi.restoreAllMocks()
  await fs.rm(hoisted.userData, { recursive: true, force: true })
  await fs.rm(folder, { recursive: true, force: true })
})

const file = (): string => path.join(hoisted.userData, 'helpers.json')

describe('a folder entry main could not read is not "no entry"', () => {
  it('no file at all is no entry', async () => {
    await expect(getHelpersForWorktree(folder)).resolves.toBeNull()
  })

  it('a readable file without the folder is no entry', async () => {
    await fs.writeFile(file(), JSON.stringify({ version: 1, byWorktree: {} }))
    await expect(getHelpersForWorktree(folder)).resolves.toBeNull()
  })

  it('a readable entry comes back', async () => {
    const entry = { panes: [{ id: 'h-1', type: 'shell', cwd: folder, ratio: 1 }] }
    await fs.writeFile(file(), JSON.stringify({ version: 1, byWorktree: { [folder]: entry } }))
    await expect(getHelpersForWorktree(folder)).resolves.toEqual(entry)
  })

  it('broken JSON rejects', async () => {
    await fs.writeFile(file(), '{"version": 1, "byWorktree": {')
    await expect(getHelpersForWorktree(folder)).rejects.toThrow()
  })

  it('a schema main does not know rejects', async () => {
    await fs.writeFile(file(), JSON.stringify({ version: 2, byWorktree: {} }))
    await expect(getHelpersForWorktree(folder)).rejects.toThrow()
  })

  it('a read error other than a missing file rejects', async () => {
    await fs.mkdir(file()) // reading a directory fails with EISDIR
    await expect(getHelpersForWorktree(folder)).rejects.toThrow()
  })

  it('the lenient read the browser restore uses still answers empty', async () => {
    await fs.writeFile(file(), 'not json')
    await expect(readHelpers()).resolves.toEqual({ version: 1, byWorktree: {} })
  })
})
