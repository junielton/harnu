/**
 * T545 E10 (plan E10-2): finding `agy` on Windows. `where.exe` first; then the installer's default,
 * `%LOCALAPPDATA%\agy\bin\agy.exe` (the vendor's README). Only an `.exe`: a `.cmd` or `.ps1` shim
 * cannot be spawned as the CLI. Unverified on a Windows machine (checklist W-2). Fake deps only:
 * nothing here reads this machine's `%LOCALAPPDATA%`.
 */
import { describe, expect, it } from 'vitest'
import { findAgyPath, type AgyPathDeps } from '../src/main/providers/antigravity/cli'

const LOCAL = 'C:\\Users\\dev\\AppData\\Local'
const DEFAULT_EXE = `${LOCAL}\\agy\\bin\\agy.exe`
const ON_PATH = 'C:\\tools\\agy.exe'

function deps(over: Partial<AgyPathDeps> & { hits?: string[]; files?: string[] }): AgyPathDeps {
  const files = new Set(over.files ?? [])
  return {
    platform: 'win32',
    home: 'C:\\Users\\dev',
    localAppData: LOCAL,
    which: async () => over.hits ?? [],
    exists: (p) => files.has(p),
    ...over
  }
}

describe('finding agy on Windows', () => {
  it("falls back to the installer's default when where.exe names nothing", async () => {
    expect(await findAgyPath(deps({ files: [DEFAULT_EXE] }))).toBe(DEFAULT_EXE)
  })

  it('prefers the .exe where.exe names', async () => {
    expect(await findAgyPath(deps({ hits: [ON_PATH], files: [ON_PATH, DEFAULT_EXE] }))).toBe(
      ON_PATH
    )
  })

  it('passes over a .cmd or .ps1 shim for the default .exe', async () => {
    const shims = ['C:\\tools\\agy.cmd', 'C:\\tools\\agy.ps1']
    expect(await findAgyPath(deps({ hits: shims, files: [...shims, DEFAULT_EXE] }))).toBe(
      DEFAULT_EXE
    )
    expect(await findAgyPath(deps({ hits: shims, files: shims }))).toBeNull()
  })

  it('is null with no LOCALAPPDATA and nothing on PATH', async () => {
    const stray = '\\agy\\bin\\agy.exe'
    expect(
      await findAgyPath(deps({ localAppData: '', files: [stray, 'agy\\bin\\agy.exe'] }))
    ).toBeNull()
  })

  it('never looks there on macOS or Linux', async () => {
    expect(
      await findAgyPath(deps({ platform: 'linux', home: '/home/dev', files: [DEFAULT_EXE] }))
    ).toBeNull()
  })
})
