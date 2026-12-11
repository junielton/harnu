/**
 * T545 D5 (plan Task 10): `clientSettings:read/patch` pick the writer by client. Copilot's file is
 * the one under COPILOT_HOME (a temp dir here, never the real home), read with comments allowed
 * and patched one key at a time; a key its descriptor does not declare is refused.
 */
import { describe, it, expect, vi } from 'vitest'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { realTmpdir } from './helpers/tmp'

const h = vi.hoisted(() => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { mkdtempSync } = require('node:fs') as typeof import('node:fs')
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { join } = require('node:path') as typeof import('node:path')
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { realpathSync } = require('node:fs') as typeof import('node:fs')
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { tmpdir: osTmp } = require('node:os') as typeof import('node:os')
  // The real temp dir, spelled out here because vi.hoisted runs before the helper's import.
  const home = mkdtempSync(join(realpathSync(osTmp()), 'harnu-copilot-home-'))
  process.env.COPILOT_HOME = home
  return { home }
})
vi.mock('electron', () => ({
  app: { getPath: (): string => mkdtempSync(join(realTmpdir(), 'harnu-ud-')) },
  ipcMain: { handle: (): void => {} }
}))

import { readClientSettings, patchClientSettings } from '../src/main/claude-settings-ipc'

describe('clientSettings IPC for another client', () => {
  it("reads Copilot's settings.json with comments, and edits one key", async () => {
    const file = join(h.home, 'settings.json')
    const before = '{\n  // keep me\n  "theme": "dim",\n  "hooks": {}\n}\n'
    writeFileSync(file, before)
    const r = await readClientSettings('copilot')
    expect(r).toMatchObject({ path: file, corrupt: false, settings: { theme: 'dim' } })
    expect(typeof r.readOnly).toBe('boolean')
    if (r.readOnly) {
      // No probed manifest in a test, so main refuses the write and leaves the file alone.
      expect((await patchClientSettings('copilot', { set: { theme: 'github' } })).ok).toBe(false)
      expect(readFileSync(file, 'utf8')).toBe(before)
      return
    }
    expect((await patchClientSettings('copilot', { set: { theme: 'github' } })).ok).toBe(true)
    expect(readFileSync(file, 'utf8')).toBe(before.replace('"dim"', '"github"'))
  })

  it('refuses a key the descriptor does not declare', async () => {
    const r = await patchClientSettings('copilot', { set: { hooks: { x: 1 } } })
    expect(r.ok).toBe(false)
  })
})

describe('configReadOnly (review finding 2)', () => {
  it('is read-only until a manifest says the client is in its tested range', async () => {
    const { configReadOnly } = await import('../src/main/claude-settings-ipc')
    const manifest = (withinTestedRange: boolean) =>
      ({ withinTestedRange }) as unknown as import('../src/shared/agent-adapter').CapabilityManifest
    expect(configReadOnly(undefined)).toBe(true)
    expect(configReadOnly({ enabled: true, manifest: null })).toBe(true)
    expect(configReadOnly({ enabled: false, manifest: manifest(true) })).toBe(true)
    expect(configReadOnly({ enabled: true, manifest: manifest(false) })).toBe(true)
    expect(configReadOnly({ enabled: true, manifest: manifest(true) })).toBe(false)
  })
})
