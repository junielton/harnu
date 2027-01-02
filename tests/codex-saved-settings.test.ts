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

  it('keep the 2,000 newest with no limit; one that is opened again is new', async () => {
    const all = Object.fromEntries(Array.from({ length: 2000 }, (_, i) => [`thr-${i}`, null]))
    writeFileSync(file, JSON.stringify(all))
    const known = notes()
    await known.add('thr-0', ASK)
    for (const id of ['thr-new', 'thr-newer']) await known.add(id, null)
    expect(await known.of('thr-0')).toEqual(ASK)
    expect(await known.of('thr-1')).toBeUndefined()
    expect(await known.of('thr-2')).toBeNull()
    expect(Object.keys(JSON.parse(readFileSync(file, 'utf8')))).toHaveLength(2001)
  })

  it('of one Codex did not save the settings of count once it has a turn', async () => {
    await notes().add('thr-1', ASK, { unsaved: true })
    const known = notes()
    expect(await known.of('thr-1', { blank: true })).toBeUndefined()
    expect(await known.of('thr-1', { blank: false })).toEqual(ASK)
    await known.add('thr-1', ASK)
    expect(await known.of('thr-1', { blank: true })).toEqual(ASK)
  })

  it('never drop a limit', async () => {
    const held = { type: 'profile', profile: 'mine', writes: 'none' }
    const all = Object.fromEntries(Array.from({ length: 2000 }, (_, i) => [`thr-${i}`, null]))
    writeFileSync(file, JSON.stringify({ old: held, older: ASK, ...all }))
    const known = notes()
    await known.add('thr-new', null)
    expect(await known.of('old')).toEqual(held)
    expect(await known.of('older')).toEqual(ASK)
    expect(await known.of('thr-0')).toBeUndefined()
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

  it('that cannot be read are in the log once, without what they hold; none yet is not a fault', async () => {
    expect(await notes().of('thr-1')).toBeUndefined()
    expect(warned).toEqual([])
    writeFileSync(file, '{"thr-secret')
    const known = notes()
    for (const id of ['thr-1', 'thr-2']) expect(await known.of(id)).toBe('unreadable')
    expect(warned).toEqual([
      `[codex] could not read what earlier sessions may do, so they open Read only until ${file} can be read`
    ])
  })

  it.each([
    ['is broken', '{"thr-1'],
    ['is no table', '[]']
  ])('a file that %s is left as it is, and what is noted meanwhile counts', async (_, text) => {
    writeFileSync(file, text)
    const known = notes()
    await known.add('thr-2', ASK)
    await known.add('thr-3', null)
    expect(readFileSync(file, 'utf8')).toBe(text)
    expect(await known.of('thr-2')).toEqual(ASK)
    expect(await known.of('thr-3')).toBeNull()
    expect(await known.of('thr-1')).toBe('unreadable')
  })

  it('a read that fails once loses nothing', async () => {
    const before = { 'thr-1': ASK, 'thr-2': ASK }
    rmSync(file, { force: true })
    mkdirSync(file) // EISDIR
    const known = notes()
    await known.add('thr-2', null)
    rmSync(file, { recursive: true })
    writeFileSync(file, JSON.stringify(before))
    const all = await Promise.all(['thr-1', 'thr-2'].map((id) => known.of(id)))
    expect(all).toEqual([ASK, null])
    await known.add('thr-3', null)
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({
      ...before,
      'thr-2': null,
      'thr-3': null
    })
  })

  it('one that cannot be written is in the log, and is written with the next', async () => {
    const known = notes()
    expect(await known.add('thr-1', ASK)).toBe(true)
    rmSync(join(dir, 'codex'), { recursive: true })
    expect(await known.add('thr-2', ASK)).toBe(false)
    expect(warned).toEqual([`[codex] could not write down what a session may do in ${file}`])
    expect(await known.of('thr-2')).toEqual(ASK)
    mkdirSync(join(dir, 'codex'))
    expect(await known.add('thr-3', null)).toBe(true)
    expect(Object.keys(JSON.parse(readFileSync(file, 'utf8')))).toEqual(['thr-1', 'thr-2', 'thr-3'])
  })

  it('one that is there already is not lost by a write that fails', async () => {
    const known = notes()
    await known.add('thr-1', ASK)
    rmSync(join(dir, 'codex'), { recursive: true })
    expect(await known.add('thr-1', ASK)).toBe(true)
    // By now nobody can say what is in the file.
    expect(await known.add('thr-1', ASK)).toBe(false)
  })
})
