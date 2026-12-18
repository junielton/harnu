import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { rmSync, readFileSync, statSync, existsSync, writeFileSync, mkdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { mkRealTmp } from './helpers/tmp'

/**
 * T88 — the thin wrappers around mac-signing-core: the early secret check, the .p8 file
 * lifecycle and the electron-builder `afterSign` hook. Real processes, real files.
 */

const ROOT = resolve(__dirname, '..')
const CHECK = join(ROOT, 'scripts/release/check-mac-secrets.mjs')
const KEY = join(ROOT, 'scripts/release/write-apple-api-key.mjs')
const HOOK = join(ROOT, 'scripts/release/verify-mac-app-hook.cjs')

const P8 = '-----BEGIN PRIVATE KEY-----\nTOPSECRETBODY\n-----END PRIVATE KEY-----\n'
const FIVE = {
  MAC_CSC_LINK: 'YmFzZTY0LW9mLXRoZS1wMTI=',
  MAC_CSC_KEY_PASSWORD: 'p12-password-value',
  APPLE_API_KEY_P8: P8,
  APPLE_API_KEY_ID: 'ABC123DEFG',
  APPLE_API_ISSUER: '11111111-2222-3333-4444-555555555555'
}

/** A clean env: only what the test passes, so nothing from the developer's shell leaks in. */
function run(script: string, env: Record<string, string>, args: string[] = []) {
  const r = spawnSync(process.execPath, [script, ...args], {
    env: { PATH: process.env.PATH ?? '', ...env },
    encoding: 'utf8'
  })
  return { status: r.status, out: `${r.stdout}${r.stderr}` }
}

describe('check-mac-secrets.mjs', () => {
  it('exits 0 when all five are set, and says so without printing a value', () => {
    const r = run(CHECK, FIVE)
    expect(r.status).toBe(0)
    for (const v of Object.values(FIVE)) expect(r.out).not.toContain(v)
    expect(r.out).not.toContain('TOPSECRETBODY')
  })

  it('exits 1 and names every missing secret as a workflow error', () => {
    const r = run(CHECK, { MAC_CSC_LINK: FIVE.MAC_CSC_LINK, APPLE_API_KEY_P8: '' })
    expect(r.status).toBe(1)
    expect(r.out).toContain('::error::')
    expect(r.out).toContain('MAC_CSC_KEY_PASSWORD')
    expect(r.out).toContain('APPLE_API_KEY_P8')
    expect(r.out).toContain('APPLE_API_KEY_ID')
    expect(r.out).toContain('APPLE_API_ISSUER')
    expect(r.out).not.toContain('MAC_CSC_LINK,') // the one that IS set is not listed as missing
    expect(r.out).not.toContain(FIVE.MAC_CSC_LINK)
  })

  it('exits 1 on a malformed APPLE_API_KEY_P8 without echoing it', () => {
    const r = run(CHECK, { ...FIVE, APPLE_API_KEY_P8: '/Users/someone/AuthKey_SECRETNAME.p8' })
    expect(r.status).toBe(1)
    expect(r.out).toContain('APPLE_API_KEY_P8')
    expect(r.out).not.toContain('SECRETNAME')
  })
})

describe('write-apple-api-key.mjs', () => {
  let dir: string
  beforeEach(() => {
    dir = mkRealTmp('harnu-p8-')
  })
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true })
  })

  it('writes the key under RUNNER_TEMP with owner-only permissions and prints nothing secret', () => {
    const r = run(KEY, { RUNNER_TEMP: dir, APPLE_API_KEY_P8: P8 })
    expect(r.status).toBe(0)
    const file = join(dir, 'apple-api-key.p8')
    expect(readFileSync(file, 'utf8')).toBe(P8)
    expect(statSync(file).mode & 0o777).toBe(0o600)
    expect(r.out).not.toContain('TOPSECRETBODY')
  })

  it('refuses to run without RUNNER_TEMP (it never writes into the checkout)', () => {
    const r = run(KEY, { APPLE_API_KEY_P8: P8 })
    expect(r.status).toBe(1)
    expect(r.out).toContain('RUNNER_TEMP')
  })

  it('refuses to write an empty key', () => {
    const r = run(KEY, { RUNNER_TEMP: dir, APPLE_API_KEY_P8: '  ' })
    expect(r.status).toBe(1)
    expect(existsSync(join(dir, 'apple-api-key.p8'))).toBe(false)
  })

  it('--remove deletes the file, and is a no-op when there is none', () => {
    run(KEY, { RUNNER_TEMP: dir, APPLE_API_KEY_P8: P8 })
    const first = run(KEY, { RUNNER_TEMP: dir }, ['--remove'])
    expect(first.status).toBe(0)
    expect(existsSync(join(dir, 'apple-api-key.p8'))).toBe(false)
    expect(run(KEY, { RUNNER_TEMP: dir }, ['--remove']).status).toBe(0)
  })

  it('overwrites a stale file and keeps it owner-only', () => {
    const file = join(dir, 'apple-api-key.p8')
    writeFileSync(file, 'old', { mode: 0o644 })
    expect(run(KEY, { RUNNER_TEMP: dir, APPLE_API_KEY_P8: P8 }).status).toBe(0)
    expect(readFileSync(file, 'utf8')).toBe(P8)
    expect(statSync(file).mode & 0o777).toBe(0o600)
  })
})

describe('verify-mac-app-hook.cjs (electron-builder afterSign)', () => {
  const require_ = createRequire(import.meta.url)
  const mod = require_(HOOK)

  const okRun = (cmd: string, args: string[]) => {
    if (cmd === 'codesign' && args[0] === '-dv') {
      return {
        status: 0,
        stdout: '',
        stderr:
          'CodeDirectory v=1 flags=0x10000(runtime)\nAuthority=Developer ID Application: X (T)\n'
      }
    }
    if (cmd === 'spctl')
      return { status: 0, stdout: '', stderr: 'accepted\nsource=Notarized Developer ID\n' }
    return { status: 0, stdout: '', stderr: '' }
  }
  const ctx = (platform = 'darwin') => ({
    appOutDir: '/work/dist/mac-arm64',
    electronPlatformName: platform,
    packager: { appInfo: { productFilename: 'Harnu' } }
  })

  it('is a function electron-builder can call, resolved as the module itself or its default', () => {
    expect(typeof mod).toBe('function')
    expect(typeof mod.createHook).toBe('function')
  })

  it('passes, and checks the .app inside appOutDir', async () => {
    const seen: string[][] = []
    const hook = mod.createHook((cmd: string, args: string[]) => {
      seen.push([cmd, ...args])
      return okRun(cmd, args)
    })
    await expect(hook(ctx())).resolves.toBeUndefined()
    expect(seen.every((c) => c[c.length - 1] === '/work/dist/mac-arm64/Harnu.app')).toBe(true)
    expect(seen.length).toBe(4)
  })

  // context.arch is electron-builder's numeric Arch enum (1 = x64, 3 = arm64); the log names it.
  it('logs the architecture by name, not by its enum number', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    try {
      const hook = mod.createHook(okRun)
      await hook({ ...ctx(), arch: 3 })
      await hook({ ...ctx(), arch: 1 })
      const lines = log.mock.calls.map((c) => String(c[0]))
      expect(lines[0]).toMatch(/Harnu\.app \(arm64\)$/)
      expect(lines[1]).toMatch(/Harnu\.app \(x64\)$/)
    } finally {
      log.mockRestore()
    }
  })

  it('throws, naming what failed, so electron-builder stops before the installer and the upload', async () => {
    const hook = mod.createHook((cmd: string, args: string[]) =>
      cmd === 'xcrun' ? { status: 65, stdout: '', stderr: 'not stapled' } : okRun(cmd, args)
    )
    await expect(hook(ctx())).rejects.toThrow(/stapler/)
  })

  // The runner the hook really uses. codesign -dv and spctl write their details to STDERR even
  // when they succeed, so a runner that drops stderr on exit 0 makes every good app look bad.
  describe('realRun (the runner the hook uses for real)', () => {
    const node = process.execPath

    it('keeps stderr when the command exits 0', () => {
      const r = mod.realRun(node, [
        '-e',
        "console.error('details-on-stderr'); console.log('and-stdout')"
      ])
      expect(r.status).toBe(0)
      expect(r.stderr).toContain('details-on-stderr')
      expect(r.stdout).toContain('and-stdout')
    })

    it('keeps both streams and the exit code when the command fails', () => {
      const r = mod.realRun(node, [
        '-e',
        "console.error('bad'); console.log('out'); process.exit(3)"
      ])
      expect(r.status).toBe(3)
      expect(r.stderr).toContain('bad')
      expect(r.stdout).toContain('out')
    })

    it('reports a command that cannot be started as a failure, not as success', () => {
      const r = mod.realRun('/nonexistent/harnu-tool', ['x'])
      expect(r.status).not.toBe(0)
      expect(typeof r.status).toBe('number')
      expect(r.stderr).not.toBe('')
    })

    it('reports a command killed by a signal as a failure', () => {
      const r = mod.realRun(node, ['-e', "process.kill(process.pid, 'SIGKILL')"])
      expect(r.status).not.toBe(0)
      expect(typeof r.status).toBe('number')
    })
  })

  it('does nothing for another platform', async () => {
    const hook = mod.createHook(() => {
      throw new Error('must not run')
    })
    await expect(hook(ctx('linux'))).resolves.toBeUndefined()
  })
})

/**
 * T89 — the updater installs from the zip, so the app inside each zip gets the same release
 * checks, after extraction, before electron-builder schedules that zip's upload (AC-2).
 */
describe('verify-mac-zip-hook.cjs (electron-builder artifactBuildCompleted)', () => {
  const require_ = createRequire(import.meta.url)
  const mod = require_(join(ROOT, 'scripts/release/verify-mac-zip-hook.cjs'))

  /** A fake runner: `ditto -x -k <zip> <dir>` "extracts" by creating `<dir>/Harnu.app`. */
  const fakeRun =
    (fail?: (cmd: string, args: string[]) => boolean, apps = ['Harnu.app']) =>
    (seen: string[][]) =>
    (cmd: string, args: string[]) => {
      seen.push([cmd, ...args])
      if (fail?.(cmd, args)) return { status: 1, stdout: '', stderr: `${cmd} said no` }
      if (cmd === 'ditto') {
        for (const a of apps) mkdirSync(join(args[3], a), { recursive: true })
        return { status: 0, stdout: '', stderr: '' }
      }
      if (cmd === 'codesign' && args[0] === '-dv') {
        return {
          status: 0,
          stdout: '',
          stderr:
            'CodeDirectory v=1 flags=0x10000(runtime)\nAuthority=Developer ID Application: X (T)\n'
        }
      }
      if (cmd === 'spctl')
        return { status: 0, stdout: '', stderr: 'accepted\nsource=Notarized Developer ID\n' }
      return { status: 0, stdout: '', stderr: '' }
    }

  it('is a function electron-builder can call', () => {
    expect(typeof mod).toBe('function')
    expect(typeof mod.createZipHook).toBe('function')
  })

  it('extracts the zip with ditto, checks the app inside, and removes the folder', async () => {
    const seen: string[][] = []
    const hook = mod.createZipHook(fakeRun()(seen))
    await expect(hook({ file: '/work/dist/Harnu-0.3.91-arm64-mac.zip' })).resolves.toBeUndefined()
    expect(seen[0].slice(0, 4)).toEqual([
      'ditto',
      '-x',
      '-k',
      '/work/dist/Harnu-0.3.91-arm64-mac.zip'
    ])
    const dir = seen[0][4]
    const checked = seen.slice(1)
    expect(checked).toHaveLength(4)
    expect(checked.every((c) => c[c.length - 1] === join(dir, 'Harnu.app'))).toBe(true)
    expect(existsSync(dir)).toBe(false)
  })

  it.each([
    ['codesign --verify', (c: string, a: string[]) => c === 'codesign' && a[0] === '--verify'],
    ['spctl', (c: string) => c === 'spctl'],
    ['stapler', (c: string) => c === 'xcrun']
  ])('throws when the extracted app fails %s, and still cleans up', async (_n, fail) => {
    const seen: string[][] = []
    const hook = mod.createZipHook(fakeRun(fail)(seen))
    await expect(hook({ file: '/work/dist/Harnu-0.3.91-mac.zip' })).rejects.toThrow(
      /failed its release checks/
    )
    expect(existsSync(seen[0][4])).toBe(false)
  })

  it('throws when the zip cannot be extracted', async () => {
    const hook = mod.createZipHook(fakeRun((c) => c === 'ditto')([]))
    await expect(hook({ file: '/work/dist/Harnu-0.3.91-mac.zip' })).rejects.toThrow(/extract/)
  })

  it('throws when the zip does not hold exactly one app', async () => {
    const hook = mod.createZipHook(fakeRun(undefined, ['Harnu.app', 'Other.app'])([]))
    await expect(hook({ file: '/work/dist/Harnu-0.3.91-mac.zip' })).rejects.toThrow(/2 apps/)
  })

  it('ignores every other artifact', async () => {
    const hook = mod.createZipHook(() => {
      throw new Error('must not run')
    })
    for (const file of [
      '/work/dist/Harnu-0.3.91-arm64.dmg',
      '/work/dist/Harnu-0.3.91-mac.zip.blockmap',
      '/work/dist/latest-mac.yml'
    ]) {
      await expect(hook({ file })).resolves.toBeUndefined()
    }
    await expect(hook({})).resolves.toBeUndefined()
  })
})
