/**
 * T545 D8 (plan D-8, Review Focus 4): finding the Copilot CLI on Windows. ConPTY cannot start a
 * `.cmd` and the spawn runner uses no shell, so an npm `copilot.cmd` shim is mapped to the native
 * binary of `@github/copilot-win32-<arch>`, nested or hoisted, and a shim with neither is never
 * returned. macOS and Linux resolve exactly as before.
 */
import { describe, expect, it } from 'vitest'
import { posix, win32 } from 'node:path'
import {
  COPILOT_WINDOWS_BINARY,
  findCopilotPath,
  resolveCopilotWindowsExe,
  type CopilotPathDeps
} from '../src/main/providers/copilot/cli'

const PREFIX = 'C:\\Users\\José Silva\\AppData\\Roaming\\npm'
const SHIM = win32.join(PREFIX, 'copilot.cmd')
const NESTED = win32.join(
  PREFIX,
  'node_modules',
  '@github',
  'copilot',
  'node_modules',
  '@github',
  'copilot-win32-x64',
  COPILOT_WINDOWS_BINARY
)
const HOISTED = win32.join(
  PREFIX,
  'node_modules',
  '@github',
  'copilot-win32-x64',
  COPILOT_WINDOWS_BINARY
)

function deps(over: Partial<CopilotPathDeps> & { files?: string[] }): CopilotPathDeps {
  const files = new Set(over.files ?? [])
  return {
    platform: 'win32',
    arch: 'x64',
    home: 'C:\\Users\\José Silva',
    env: {
      APPDATA: 'C:\\Users\\José Silva\\AppData\\Roaming',
      LOCALAPPDATA: 'C:\\Users\\José Silva\\AppData\\Local'
    },
    which: async () => [],
    exists: (p) => files.has(p),
    ...over
  }
}

describe('resolveCopilotWindowsExe', () => {
  it('maps an npm shim to the nested native binary first', () => {
    const exists = (p: string): boolean => p === NESTED || p === HOISTED
    expect(resolveCopilotWindowsExe(SHIM, 'x64', exists)).toBe(NESTED)
  })

  it('falls back to the hoisted native binary', () => {
    expect(resolveCopilotWindowsExe(SHIM, 'x64', (p) => p === HOISTED)).toBe(HOISTED)
  })

  it('follows the machine architecture', () => {
    const arm = HOISTED.replace('win32-x64', 'win32-arm64')
    expect(resolveCopilotWindowsExe(SHIM, 'arm64', (p) => p === arm)).toBe(arm)
  })

  it('returns an .exe hit as it is', () => {
    const exe = 'C:\\Tools\\copilot.exe'
    expect(resolveCopilotWindowsExe(exe, 'x64', () => false)).toBe(exe)
  })

  it('never returns the shim itself', () => {
    expect(resolveCopilotWindowsExe(SHIM, 'x64', () => false)).toBeNull()
  })
})

describe('findCopilotPath on Windows', () => {
  it('prefers a direct .exe hit of where.exe', async () => {
    const exe = 'C:\\Users\\José Silva\\AppData\\Local\\Microsoft\\WinGet\\Links\\copilot.exe'
    const found = await findCopilotPath(
      deps({ which: async () => [SHIM, exe], files: [SHIM, exe, NESTED] })
    )
    expect(found).toBe(exe)
  })

  it('maps a shim hit, with a space and a non-ASCII letter in the path', async () => {
    const found = await findCopilotPath(deps({ which: async () => [SHIM], files: [SHIM, NESTED] }))
    expect(found).toBe(NESTED)
  })

  it('finds the npm install under %APPDATA% when where.exe finds nothing', async () => {
    const found = await findCopilotPath(deps({ files: [HOISTED] }))
    expect(found).toBe(HOISTED)
  })

  it('is not installed when only a shim with no native binary exists', async () => {
    const found = await findCopilotPath(deps({ which: async () => [SHIM], files: [SHIM] }))
    expect(found).toBeNull()
  })
})

describe('findCopilotPath on macOS and Linux (unchanged)', () => {
  it('returns the first existing which hit', async () => {
    const bin = '/opt/homebrew/bin/copilot'
    const found = await findCopilotPath(
      deps({ platform: 'darwin', home: '/Users/dev', which: async () => ['', bin], files: [bin] })
    )
    expect(found).toBe(bin)
  })

  it('tries the well-known locations when which finds nothing', async () => {
    const bin = posix.join('/home/dev', '.local', 'bin', 'copilot')
    const found = await findCopilotPath(
      deps({ platform: 'linux', home: '/home/dev', files: [bin] })
    )
    expect(found).toBe(bin)
  })
})
