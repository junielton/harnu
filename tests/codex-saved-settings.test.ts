/** T545 F8: Harnu's notes of what its Codex conversations may do, on disk. */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  createSavedSettings,
  type SandboxToKeep,
  type SavedSettings
} from '../src/main/providers/codex/saved-settings'
import { realTmpdir } from './helpers/tmp'

const ASK: SandboxToKeep = { type: 'workspaceWrite', writableRoots: ['/work/shared'] }
let dir: string
let file: string
let warned: string[]
const notes = (): SavedSettings => createSavedSettings(dir, (line) => void warned.push(line))

beforeEach(() => {
  dir = mkdtempSync(join(realTmpdir(), 'codex-saved-'))
  mkdirSync(join(dir, 'codex'))
  file = join(dir, 'codex', 'saved-settings.json')
  warned = []
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

describe('the notes of Codex conversations', () => {
  it('are for the operator alone', async () => {
    await notes().add('thr-1', ASK)
    expect(statSync(file).mode & 0o777).toBe(0o600)
  })

  it('keep the 2,000 newest; one that is opened again is new', async () => {
    const all = Object.fromEntries(Array.from({ length: 2000 }, (_, i) => [`thr-${i}`, null]))
    writeFileSync(file, JSON.stringify(all))
    const known = notes()
    await known.add('thr-0', ASK)
    await known.add('thr-new', null)
    expect(await known.of('thr-0')).toEqual(ASK)
    expect(await known.of('thr-1')).toBeUndefined()
    expect(await known.of('thr-2')).toBeNull()
    expect(Object.keys(JSON.parse(readFileSync(file, 'utf8')))).toHaveLength(2000)
  })

  it('give back no sandbox but a workspace-write one', async () => {
    const odd = { full: { type: 'dangerFullAccess' }, text: 'workspaceWrite', none: null, ask: ASK }
    writeFileSync(file, JSON.stringify(odd))
    const known = notes()
    for (const id of ['full', 'text', 'none']) expect(await known.of(id)).toBeNull()
    expect(await known.of('ask')).toEqual(ASK)
  })

  it('keep the permission profile a session is held to, and only a whole note of one', async () => {
    const held = { type: 'profile', profile: 'mine', writes: 'none' } as const
    await notes().add('thr-1', held)
    expect(await notes().of('thr-1')).toEqual(held)
    const nameless = { type: 'profile', writes: 'folder' }
    const odd = { all: { ...held, writes: 'all' }, name: { ...held, profile: 7 }, nameless }
    writeFileSync(file, JSON.stringify(odd))
    const known = notes()
    for (const id of ['all', 'name']) expect(await known.of(id)).toBeNull()
    expect(await known.of('nameless')).toEqual(nameless)
  })

  it('that cannot be read are in the log, without what they hold; none yet is not a fault', async () => {
    expect(await notes().of('thr-1')).toBeUndefined()
    expect(warned).toEqual([])
    writeFileSync(file, '{"thr-secret')
    expect(await notes().of('thr-1')).toBeUndefined()
    expect(warned).toEqual([
      '[codex] could not read what earlier sessions may do; one without a message opens Read only'
    ])
  })
})
