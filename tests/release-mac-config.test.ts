/* eslint-disable @typescript-eslint/no-explicit-any -- electron-builder's resolved config is untyped */
import { describe, it, expect } from 'vitest'
import { createRequire } from 'node:module'
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'

/**
 * T88 — the CI release config. `electron-builder.yml` keeps ad-hoc signing as the default so a
 * contributor with no certificate can still run `npm run build:mac`; a separate committed config
 * extends it and turns on Developer ID signing + notarization. Both are resolved through
 * electron-builder's OWN loader and schema check, so a typo or an `extends` it cannot follow fails
 * here and not in a release run.
 */

const ROOT = resolve(__dirname, '..')
const require_ = createRequire(import.meta.url)
const { getConfig } = require_('app-builder-lib/out/util/config/config')
const { validateConfiguration } = require_('app-builder-lib/out/util/config/config')
const { DebugLogger } = require_('builder-util')

type Cfg = Record<string, any>
const load = (file: string): Promise<Cfg> => getConfig(ROOT, file)

const BASE = 'electron-builder.yml'
const RELEASE = 'electron-builder.mac-release.yml'

describe('electron-builder.yml (the default: a contributor with no certificate)', () => {
  it('still signs ad-hoc and does not notarize', async () => {
    const c = await load(BASE)
    expect(c.mac.identity).toBe('-')
    expect(c.mac.notarize).toBe(false)
    expect(c.forceCodeSigning).toBeFalsy()
    expect(c.afterSign).toBeUndefined()
  })
})

describe('electron-builder.mac-release.yml (CI: Developer ID + notarization)', () => {
  it('exists and extends the default config', () => {
    expect(existsSync(resolve(ROOT, RELEASE))).toBe(true)
    expect(readFileSync(resolve(ROOT, RELEASE), 'utf8')).toMatch(
      /^extends:\s*electron-builder\.yml\s*$/m
    )
  })

  it('passes electron-builder’s own schema validation once merged', async () => {
    const c = await load(RELEASE)
    await expect(validateConfiguration(c, new DebugLogger(false))).resolves.not.toThrow()
  })

  it('turns notarization and forced code signing on, as booleans', async () => {
    const c = await load(RELEASE)
    expect(c.mac.notarize).toBe(true)
    expect(c.forceCodeSigning).toBe(true)
  })

  it('takes the identity from the imported certificate: no ad-hoc "-" and no hard-coded name', async () => {
    const c = await load(RELEASE)
    expect(c.mac.identity === undefined || c.mac.identity === null || c.mac.identity === '').toBe(
      true
    )
    expect(c.mac.identity).not.toBe(null) // null means "skip signing" in electron-builder
    const raw = readFileSync(resolve(ROOT, RELEASE), 'utf8')
    expect(raw).not.toMatch(/Developer ID Application/i)
    expect(raw).not.toMatch(/\b[A-Z0-9]{10}\b/) // a team id
    expect(raw).not.toMatch(/@/) // an email
  })

  it('keeps the hardened runtime, the entitlements and the targets of the default config', async () => {
    const base = await load(BASE)
    const c = await load(RELEASE)
    expect(c.mac.hardenedRuntime).toBe(true)
    expect(c.mac.entitlements).toBe(base.mac.entitlements)
    expect(c.mac.entitlementsInherit).toBe(base.mac.entitlementsInherit)
    expect(c.mac.target).toEqual(base.mac.target)
    expect(c.mac.target[0].target).toBe('dmg')
    expect(c.mac.target[0].arch).toEqual(['x64', 'arm64'])
    expect(c.mac.target[1].target).toBe('zip')
    expect(c.publish).toEqual(base.publish)
    expect(c.appId).toBe(base.appId)
  })

  it('runs the release check after signing, from a file inside the workspace', async () => {
    const c = await load(RELEASE)
    expect(c.afterSign).toMatch(/^\.\/scripts\/release\//)
    expect(existsSync(resolve(ROOT, c.afterSign))).toBe(true)
  })

  it('names a hook that electron-builder’s own resolver loads as a function', async () => {
    const { resolveFunction } = require_('app-builder-lib/out/util/resolve')
    const c = await load(RELEASE)
    const fn = await resolveFunction('commonjs', c.afterSign, 'afterSign', ROOT)
    expect(typeof fn).toBe('function')
  })

  it('leaves the Linux and Windows settings exactly as in the default config', async () => {
    const base = await load(BASE)
    const c = await load(RELEASE)
    expect(c.linux).toEqual(base.linux)
    expect(c.win).toEqual(base.win)
    expect(c.nsis).toEqual(base.nsis)
  })
})

/**
 * T89 — the macOS updater installs from a zip (it fails with ERR_UPDATER_ZIP_FILE_NOT_FOUND
 * without one), and picks the Apple Silicon file by finding "arm64" in its name (AC-1).
 */
describe('the zip the macOS updater installs from', () => {
  it('builds a zip for x64 and arm64 after the dmg, in both configs', async () => {
    for (const file of [BASE, RELEASE]) {
      const c = await load(file)
      expect(c.mac.target.map((t: Cfg) => t.target)).toEqual(['dmg', 'zip'])
      expect(c.mac.target[1].arch).toEqual(['x64', 'arm64'])
    }
  })

  it('keeps electron-builder’s default names, so only the arm64 zip says "arm64"', async () => {
    // ArchiveTarget's default is ${productName}-${version}[-${arch} unless x64]-${os}.${ext}:
    // Harnu-<v>-mac.zip and Harnu-<v>-arm64-mac.zip. An artifactName anywhere would replace it.
    for (const file of [BASE, RELEASE]) {
      const c = await load(file)
      expect(c.artifactName).toBeUndefined()
      expect(c.mac.artifactName).toBeUndefined()
      expect(c.zip?.artifactName).toBeUndefined()
      for (const t of c.mac.target) expect(t.artifactName).toBeUndefined()
    }
    const src = readFileSync(
      require_.resolve('app-builder-lib/out/targets/ArchiveTarget.js'),
      'utf8'
    )
    expect(src).toContain(
      '"${productName}-${version}" + (arch === defaultArch ? "" : "-${arch}") + "-${os}.${ext}"'
    )
  })

  it('checks the app inside each zip, with a hook electron-builder loads as a function', async () => {
    const { resolveFunction } = require_('app-builder-lib/out/util/resolve')
    const c = await load(RELEASE)
    expect(c.artifactBuildCompleted).toBe('./scripts/release/verify-mac-zip-hook.cjs')
    const fn = await resolveFunction(
      'commonjs',
      c.artifactBuildCompleted,
      'artifactBuildCompleted',
      ROOT
    )
    expect(typeof fn).toBe('function')
    const base = await load(BASE)
    expect(base.artifactBuildCompleted).toBeUndefined()
  })
})
