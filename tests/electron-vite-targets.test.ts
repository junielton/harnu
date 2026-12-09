import { createRequire } from 'node:module'
import { describe, expect, it } from 'vitest'
import { ELECTRON_TARGETS_VERIFIED_MAJOR } from '../electron.vite.config'

const require = createRequire(import.meta.url)

describe('electron-vite build targets', () => {
  it('were verified for the installed Electron major', () => {
    const { version } = require('electron/package.json') as { version: string }
    const installedMajor = Number(version.split('.')[0])
    // On failure: read `process.versions.node` and `process.versions.chrome` from the new Electron, update
    // ELECTRON_NODE_TARGET / ELECTRON_CHROME_TARGET in electron.vite.config.ts, then bump the verified major.
    expect(installedMajor).toBe(ELECTRON_TARGETS_VERIFIED_MAJOR)
  })
})
