/**
 * T545 D1: `readExperimentalClientsSetting` reads the raw `experimentalClients` value from the app's
 * settings.json; validation is `experimental-clients.ts`'s. A missing or invalid file reads as absent.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { realTmpdir } from './helpers/tmp'

let userData = ''
vi.mock('electron', () => ({
  app: { getPath: () => userData },
  ipcMain: { handle: () => undefined },
  dialog: {},
  shell: {}
}))

import { readExperimentalClientsSetting } from '../src/main/settings'

describe('readExperimentalClientsSetting', () => {
  beforeEach(() => {
    userData = mkdtempSync(join(realTmpdir(), 'harnu-settings-'))
  })

  it('returns the raw value of the key', async () => {
    writeFileSync(
      join(userData, 'settings.json'),
      JSON.stringify({ experimentalClients: ['copilot'] })
    )
    expect(await readExperimentalClientsSetting()).toEqual(['copilot'])
  })

  it('is undefined when the key is absent', async () => {
    writeFileSync(join(userData, 'settings.json'), JSON.stringify({ uiZoom: 1 }))
    expect(await readExperimentalClientsSetting()).toBeUndefined()
  })

  it('is undefined for a missing or invalid file', async () => {
    expect(await readExperimentalClientsSetting()).toBeUndefined()
    writeFileSync(join(userData, 'settings.json'), '{ not json')
    expect(await readExperimentalClientsSetting()).toBeUndefined()
  })
})
