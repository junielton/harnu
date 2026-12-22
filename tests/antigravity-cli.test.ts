/**
 * T545 E2: finding `agy`, reading its version, and the binary stamp the version watch keys on
 * (path, size, mtime: one async `stat`, no process). Pure apart from injected deps.
 */
import { describe, expect, it } from 'vitest'
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join, posix } from 'node:path'
import { realTmpdir } from './helpers/tmp'
import {
  agyBinaryStamp,
  findAgyPath,
  resolveAntigravityVersion,
  runAgy,
  type AgyPathDeps
} from '../src/main/providers/antigravity/cli'
import {
  compareAntigravityVersions,
  parseAntigravityVersion,
  withinAntigravityRange
} from '../src/main/providers/antigravity/version'
import {
  antigravityBrainDir,
  antigravityCliDir,
  antigravityConfigDir,
  antigravityHome,
  antigravityHooksFile
} from '../src/main/providers/antigravity/paths'
import { ANTIGRAVITY_PROVIDER_ID } from '../src/main/providers/antigravity/provider-id'

const HOME = '/home/dev'

function deps(over: Partial<AgyPathDeps> & { files?: string[] }): AgyPathDeps {
  const files = new Set(over.files ?? [])
  return {
    platform: 'linux',
    home: HOME,
    which: async () => [],
    exists: (p) => files.has(p),
    ...over
  }
}

describe('the provider id', () => {
  it('is antigravity (D-12)', () => {
    expect(ANTIGRAVITY_PROVIDER_ID).toBe('antigravity')
  })
})

describe('agy --version', () => {
  it('reads 1.5.30 from the committed output', () => {
    expect(parseAntigravityVersion('1.5.30\n')).toBe('1.5.30')
  })
  it('names none when there is no version', () => {
    expect(parseAntigravityVersion('')).toBeNull()
    expect(parseAntigravityVersion('Usage of agy:\n')).toBeNull()
  })
  it('compares versions numerically, a prerelease before its release', () => {
    expect(compareAntigravityVersions('1.5.30', '1.5.4')).toBeGreaterThan(0)
    expect(compareAntigravityVersions('1.5.30', '1.5.30')).toBe(0)
    expect(compareAntigravityVersions('1.5.31-rc.1', '1.5.31')).toBeLessThan(0)
  })
  it('places a version inside or outside the tested range', () => {
    const range = { min: '1.5.30', max: '1.5.30' }
    expect(withinAntigravityRange('1.5.30', range)).toBe(true)
    expect(withinAntigravityRange('1.5.29', range)).toBe(false)
    expect(withinAntigravityRange('1.5.31', range)).toBe(false)
  })
})

describe('where agy keeps its files (P-2: everything follows HOME)', () => {
  it('spells the paths under ~/.gemini', () => {
    expect(antigravityHome({}, HOME, 'linux')).toBe(posix.join(HOME, '.gemini'))
    expect(antigravityConfigDir({}, HOME, 'linux')).toBe(posix.join(HOME, '.gemini', 'config'))
    expect(antigravityHooksFile({}, HOME, 'linux')).toBe(
      posix.join(HOME, '.gemini', 'config', 'hooks.json')
    )
    expect(antigravityCliDir({}, HOME, 'linux')).toBe(
      posix.join(HOME, '.gemini', 'antigravity-cli')
    )
    expect(antigravityBrainDir({}, HOME, 'linux')).toBe(
      posix.join(HOME, '.gemini', 'antigravity-cli', 'brain')
    )
  })
  it('follows HOME from the environment when it is set', () => {
    expect(antigravityHome({ HOME: '/tmp/scratch' }, HOME, 'linux')).toBe('/tmp/scratch/.gemini')
  })
})

describe('finding agy', () => {
  it('takes the first `which` hit that exists', async () => {
    const hit = '/usr/local/bin/agy'
    expect(await findAgyPath(deps({ which: async () => [hit, ''], files: [hit] }))).toBe(hit)
  })
  it("falls back to the installer's default, ~/.local/bin/agy (not on a Dock PATH)", async () => {
    const local = posix.join(HOME, '.local', 'bin', 'agy')
    expect(await findAgyPath(deps({ files: [local] }))).toBe(local)
  })
  it('is null when nothing is installed, and when `which` throws', async () => {
    expect(await findAgyPath(deps({}))).toBeNull()
    expect(
      await findAgyPath(
        deps({
          which: async () => {
            throw new Error('which missing')
          }
        })
      )
    ).toBeNull()
  })
  it('on Windows takes only an .exe hit (E10 pins the rest)', async () => {
    const exe = 'C:\\Users\\dev\\.local\\bin\\agy.exe'
    const cmd = 'C:\\Users\\dev\\.local\\bin\\agy.cmd'
    expect(
      await findAgyPath(
        deps({ platform: 'win32', which: async () => [cmd, exe], files: [cmd, exe] })
      )
    ).toBe(exe)
    expect(
      await findAgyPath(deps({ platform: 'win32', which: async () => [cmd], files: [cmd] }))
    ).toBeNull()
  })
})

describe('the binary stamp', () => {
  it('keys on path, size and mtime', async () => {
    const stamp = await agyBinaryStamp('/x/agy', async () => ({ size: 10, mtimeMs: 1234.5 }))
    expect(stamp).toBe('/x/agy|10|1234.5')
  })
  it('changes when the binary is replaced in place (P-13)', async () => {
    const a = await agyBinaryStamp('/x/agy', async () => ({ size: 10, mtimeMs: 1 }))
    const b = await agyBinaryStamp('/x/agy', async () => ({ size: 10, mtimeMs: 2 }))
    expect(a).not.toBe(b)
  })
  it('is null when the binary is gone', async () => {
    expect(
      await agyBinaryStamp('/x/agy', async () => {
        throw new Error('ENOENT')
      })
    ).toBeNull()
  })
})

// Go's flag package prints `--help` on stderr: drift run 49031353824 read an empty stdout. The probe
// reads both streams so the help it parses is never empty for that reason alone.
const posixOnly = process.platform === 'win32' ? describe.skip : describe
posixOnly('running agy', () => {
  it('returns what agy printed on stderr as well as stdout', async () => {
    const dir = mkdtempSync(join(realTmpdir(), 'agy-cli-test-'))
    try {
      const bin = join(dir, 'agy')
      writeFileSync(bin, "#!/bin/sh\necho 'on stdout'\necho 'Usage of agy:' >&2\n")
      chmodSync(bin, 0o755)
      const out = await runAgy(bin, ['--help'])
      expect(out).toContain('on stdout')
      expect(out).toContain('Usage of agy:')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('the installed version (T545 E7, Settings → Clients)', () => {
  it.skipIf(process.platform === 'win32')('is what `agy --version` prints', async () => {
    const dir = mkdtempSync(join(realTmpdir(), 'harnu-agy-version-'))
    const bin = join(dir, 'agy')
    writeFileSync(bin, '#!/bin/sh\necho 1.6.1\n')
    chmodSync(bin, 0o755)
    expect(await resolveAntigravityVersion(async () => bin)).toBe('1.6.1')
    rmSync(dir, { recursive: true, force: true })
  })

  it('is null when there is no binary', async () => {
    expect(await resolveAntigravityVersion(async () => null)).toBeNull()
  })
})
