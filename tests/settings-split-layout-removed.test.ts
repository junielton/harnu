import { afterAll, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

/**
 * Tabs shell S-5 removed the split orientation setting (T627): free splits between tab groups replace it. The key is
 * gone from the settings schema, but a settings.json written before still holds it. That file must load with every
 * other setting intact, and a later save must keep what the user had (the read-modify-write leaves a key it does not
 * know alone). A renderer that still sends the key cannot write it again.
 */

const hoisted = vi.hoisted(() => ({
  userData: '',
  handlers: new Map<string, (e: unknown, arg: unknown) => unknown>()
}))
hoisted.userData = mkdtempSync(join(realTmpdir(), 'harnu-settings-split-'))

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
  editor: { id: 'cursor' },
  splitLayout: 'stacked',
  floatingPanels: true,
  expandHides: 'session-only',
  walkTextScale: 1.15
}

afterAll(() => rmSync(hoisted.userData, { recursive: true, force: true }))

describe('the removed split orientation setting', () => {
  it('a patch that still names it writes nothing for it', () => {
    expect(sanitizePatch({ splitLayout: 'stacked' })).toEqual({})
    expect(sanitizePatch({ splitLayout: 'auto', floatingPanels: true })).toEqual({
      floatingPanels: true
    })
  })

  it('an old settings file that holds it loads every other setting', async () => {
    writeFileSync(file, JSON.stringify(old, null, 2) + '\n')
    const { data } = await call<{ data: Record<string, unknown> }>('settings:load', { path: file })
    expect(data).toMatchObject({
      terminalFontSize: 15,
      uiZoom: 1.1,
      editor: { id: 'cursor' },
      floatingPanels: true,
      expandHides: 'session-only',
      walkTextScale: 1.15
    })
  })

  it('a save over the old file keeps everything else the user had', async () => {
    writeFileSync(file, JSON.stringify(old, null, 2) + '\n')
    await call('settings:save', { path: file, data: { terminalFontSize: 16, splitLayout: 'auto' } })
    const saved = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>
    // The new size lands, nothing else is lost, and the stale key is left as it was (never rewritten).
    expect(saved).toEqual({ ...old, terminalFontSize: 16 })
  })
})
