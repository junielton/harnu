/**
 * T545 E4, plan D-1: turning Antigravity off removes Harnu's group from `hooks.json`, and only when
 * a marker in Harnu's user data says Harnu wrote it. Someone who never turned Antigravity on gets no
 * file access under `~/.gemini` at all: with no marker the hooks file is never even named.
 *
 * Two triggers: Settings saves a client list without the client (`clientDisabled`), and a boot with
 * the flag off (`cleanupDisabledClients`), for a flag removed by hand from settings.json.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs'
import { join } from 'node:path'
import { realTmpdir } from './helpers/tmp'

const removeSpy = vi.fn(async (_marker: string) => 'no-marker' as const)
vi.mock('electron', () => ({ app: { getPath: () => '/nonexistent-userdata' } }))
vi.mock('../src/main/providers/antigravity/hook-launch', async (importOriginal) => {
  const real =
    await importOriginal<typeof import('../src/main/providers/antigravity/hook-launch')>()
  return {
    ...real,
    removeAntigravityHooks: (marker: string) => removeSpy(marker)
  }
})

import { ensureHarnuGroup, harnuHookGroup } from '../src/main/providers/antigravity/hook-file'
import { loadExperimentalClients } from '../src/main/experimental-clients'
import { cleanupDisabledClients, clientDisabled } from '../src/main/adapter-registry'

describe('removeAntigravityHooks', () => {
  let dir: string
  let hooksFile: string
  let markerFile: string
  const SCRIPT = '/ud/antigravity/harnu-hook.sh'

  beforeEach(() => {
    dir = mkdtempSync(join(realTmpdir(), 'harnu-agy-removal-'))
    hooksFile = join(dir, 'home', '.gemini', 'config', 'hooks.json')
    markerFile = join(dir, 'userData', 'antigravity', 'hook-group.json')
  })
  afterEach(() => rmSync(dir, { recursive: true, force: true }))

  async function real(): Promise<
    (typeof import('../src/main/providers/antigravity/hook-launch'))['removeAntigravityHooks']
  > {
    const mod = await vi.importActual<
      typeof import('../src/main/providers/antigravity/hook-launch')
    >('../src/main/providers/antigravity/hook-launch')
    return mod.removeAntigravityHooks
  }

  function marker(content: string): void {
    mkdirSync(join(markerFile, '..'), { recursive: true })
    writeFileSync(markerFile, content)
  }

  it('no marker: nothing is read or written, even with a group in the file', async () => {
    const plain = '{\n  "other": {}\n}\n'
    mkdirSync(join(hooksFile, '..'), { recursive: true })
    writeFileSync(hooksFile, plain)
    await ensureHarnuGroup(hooksFile, SCRIPT)
    const before = readFileSync(hooksFile, 'utf8')
    const mtime = statSync(hooksFile).mtimeMs
    expect(await (await real())(markerFile)).toBe('no-marker')
    expect(readFileSync(hooksFile, 'utf8')).toBe(before)
    expect(statSync(hooksFile).mtimeMs).toBe(mtime)
  })

  it('a marker: the group is removed byte for byte and the marker goes', async () => {
    const plain = '{\n  "other": {\n    "Stop": [{ "command": "x" }]\n  }\n}\n'
    mkdirSync(join(hooksFile, '..'), { recursive: true })
    writeFileSync(hooksFile, plain)
    await ensureHarnuGroup(hooksFile, SCRIPT)
    marker(JSON.stringify({ hooksFile }))
    expect(await (await real())(markerFile)).toBe('removed')
    expect(readFileSync(hooksFile, 'utf8')).toBe(plain)
    expect(existsSync(markerFile)).toBe(false)
  })

  it('a marker but the group is already gone: absent, and the marker goes', async () => {
    marker(JSON.stringify({ hooksFile }))
    expect(await (await real())(markerFile)).toBe('absent')
    expect(existsSync(markerFile)).toBe(false)
    expect(existsSync(hooksFile)).toBe(false)
  })

  it('a corrupt hooks file: left alone, and the marker stays for a later try', async () => {
    mkdirSync(join(hooksFile, '..'), { recursive: true })
    writeFileSync(hooksFile, '{ "harnu": ')
    marker(JSON.stringify({ hooksFile }))
    expect(await (await real())(markerFile)).toBe('corrupt')
    expect(readFileSync(hooksFile, 'utf8')).toBe('{ "harnu": ')
    expect(existsSync(markerFile)).toBe(true)
  })

  it('an unreadable marker is dropped without touching any hooks file', async () => {
    marker('not json')
    expect(await (await real())(markerFile)).toBe('no-marker')
    expect(existsSync(markerFile)).toBe(false)
  })

  it('the group written for another script is still Harnu’s, and is removed', async () => {
    mkdirSync(join(hooksFile, '..'), { recursive: true })
    writeFileSync(hooksFile, JSON.stringify({ harnu: harnuHookGroup('/old/harnu-hook.sh') }))
    marker(JSON.stringify({ hooksFile }))
    expect(await (await real())(markerFile)).toBe('removed')
    expect(JSON.parse(readFileSync(hooksFile, 'utf8'))).toEqual({})
  })
})

describe('the registry triggers', () => {
  beforeEach(() => removeSpy.mockClear())

  it('clientDisabled("antigravity") asks for removal through the marker in user data', async () => {
    await clientDisabled('antigravity')
    expect(removeSpy).toHaveBeenCalledTimes(1)
    expect(removeSpy.mock.calls[0][0]).toBe(
      join('/nonexistent-userdata', 'antigravity', 'hook-group.json')
    )
  })

  it('clientDisabled for a client with nothing to remove does nothing', async () => {
    await clientDisabled('copilot')
    await clientDisabled('claude')
    await clientDisabled('nope')
    expect(removeSpy).not.toHaveBeenCalled()
  })

  it('a boot with the flag off asks once; with it on, never', async () => {
    await loadExperimentalClients(async () => [], {})
    await cleanupDisabledClients()
    expect(removeSpy).toHaveBeenCalledTimes(1)
    removeSpy.mockClear()
    await loadExperimentalClients(async () => ['antigravity'], {})
    await cleanupDisabledClients()
    expect(removeSpy).not.toHaveBeenCalled()
  })

  it('a removal that throws never reaches the caller', async () => {
    removeSpy.mockRejectedValueOnce(new Error('EACCES'))
    await expect(clientDisabled('antigravity')).resolves.toBeUndefined()
  })
})
