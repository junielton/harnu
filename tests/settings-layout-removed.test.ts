import { afterAll, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

/** Retired layout preferences are ignored by settings patches and preserved as unknown disk keys. */

const hoisted = vi.hoisted(() => ({
  userData: '',
  handlers: new Map<string, (e: unknown, arg: unknown) => unknown>()
}))
hoisted.userData = mkdtempSync(join(realTmpdir(), 'harnu-settings-layout-'))

vi.mock('electron', () => ({
  app: { getPath: (): string => hoisted.userData },
  dialog: {},
  shell: {},
  BrowserWindow: class {},
  ipcMain: {
    handle: (channel: string, fn: (e: unknown, arg: unknown) => unknown): void => {
      hoisted.handlers.set(channel, fn)
    }
  }
}))
vi.mock('chokidar', () => ({
  default: { watch: () => ({ on: () => undefined, close: async () => undefined }) }
}))

import { registerSettingsHandlers, sanitizePatch } from '../src/main/settings'
import { realTmpdir } from './helpers/tmp'

registerSettingsHandlers(() => null)
const call = async <T>(channel: string, arg: unknown): Promise<T> =>
  (await hoisted.handlers.get(channel)!({}, arg)) as T

const file = join(hoisted.userData, 'settings.json')
const old = {
  terminalFontSize: 15,
  uiZoom: 1.1,
  editor: { id: 'custom', customCommand: 'my-editor {path}', customTerminal: false },
  splitLayout: 'stacked',
  floatingPanels: false,
  expandHides: 'session-only',
  walkTextScale: 1.15
}

afterAll(() => rmSync(hoisted.userData, { recursive: true, force: true }))

describe('retired layout preferences', () => {
  it('ignores old layout keys in a patch while applying supported settings', () => {
    expect(sanitizePatch(old)).toEqual({
      terminalFontSize: 15,
      uiZoom: 1.1,
      editor: old.editor,
      walkTextScale: 1.15
    })
  })

  it('loads an old settings file with its supported fields intact', async () => {
    writeFileSync(file, JSON.stringify(old, null, 2) + '\n')
    const { data } = await call<{ data: Record<string, unknown> }>('settings:load', { path: file })
    expect(data).toMatchObject({
      terminalFontSize: 15,
      uiZoom: 1.1,
      editor: old.editor,
      walkTextScale: 1.15
    })
  })

  it('leaves retired preferences untouched when saving over an old file', async () => {
    writeFileSync(file, JSON.stringify(old, null, 2) + '\n')
    await call('settings:save', {
      path: file,
      data: {
        terminalFontSize: 16,
        splitLayout: 'auto',
        floatingPanels: true,
        expandHides: 'everything'
      }
    })
    const saved = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>
    // The new size lands, nothing else is lost, and the stale key is left as it was (never rewritten).
    expect(saved).toEqual({ ...old, terminalFontSize: 16 })
  })
})
