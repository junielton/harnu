/**
 * T545 F4: finding `codex`, stamping it, and running it only inside the probe home. Every process
 * and every folder here is a fake: nothing runs Codex.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  codexBinaryStamp,
  findCodexPath,
  resolveCodexPath,
  runCodex,
  type CodexPathDeps
} from '../src/main/providers/codex/cli'

const events: string[] = []
const calls: Array<{ bin: string; args: string[]; env: Record<string, string> }> = []

vi.mock('node:fs/promises', async (original) => ({
  ...(await original<typeof import('node:fs/promises')>()),
  mkdir: async (path: string) => {
    events.push(`mkdir ${path}`)
  }
}))

/** Where Codex is installed, for the lookup itself. */
const installed = vi.hoisted(() => ({ at: null as string | null }))
vi.mock('node:fs', async (original) => ({
  ...(await original<typeof import('node:fs')>()),
  existsSync: (path: string) => path === installed.at
}))

vi.mock('../src/main/spawn-runner', () => ({
  runFile: async (bin: string, args: string[], opts: { env: Record<string, string> }) => {
    if (args[0] === 'codex') {
      events.push('look')
      if (!installed.at) throw new Error('not found')
      return { stdout: `${installed.at}\n`, stderr: '' }
    }
    events.push(`run ${args.join(' ')}`)
    calls.push({ bin, args, env: opts.env })
    return { stdout: 'codex-cli 0.180.0\n', stderr: '' }
  }
}))

vi.mock('../src/main/appimage-env', () => ({
  spawnEnvOnce: async () => ({
    PATH: '/login/bin',
    HOME: '/home/dev',
    CODEX_HOME: '/home/dev/.codex',
    CODEX_SQLITE_HOME: '/home/dev/.codex'
  })
}))

const PROBE_HOME = { codexHome: '/ud/codex/probe-home', home: '/ud/codex/probe-home/home' }

beforeEach(() => {
  events.length = 0
  calls.length = 0
})

function deps(over: Partial<CodexPathDeps> & { files?: string[] }): CodexPathDeps {
  const files = new Set(over.files ?? [])
  return { platform: 'linux', which: async () => [], exists: (p) => files.has(p), ...over }
}

describe('finding codex', () => {
  it('takes the first `which` hit that exists', async () => {
    const hit = '/home/dev/.nvm/bin/codex'
    expect(await findCodexPath(deps({ which: async () => [hit, ''], files: [hit] }))).toBe(hit)
  })

  it('falls back to Homebrew, then /usr/local/bin, then /usr/bin', async () => {
    const all = ['/opt/homebrew/bin/codex', '/usr/local/bin/codex', '/usr/bin/codex']
    for (let i = 0; i < all.length; i++) {
      expect(await findCodexPath(deps({ files: all.slice(i) }))).toBe(all[i])
    }
    expect(await findCodexPath(deps({}))).toBeNull()
  })

  it('takes only an .exe on Windows', async () => {
    const which = async (): Promise<string[]> => ['C:\\n\\codex.cmd', 'C:\\n\\codex.exe']
    const files = ['C:\\n\\codex.cmd', 'C:\\n\\codex.exe']
    expect(await findCodexPath(deps({ platform: 'win32', which, files }))).toBe('C:\\n\\codex.exe')
    expect(
      await findCodexPath(
        deps({ platform: 'win32', which: async () => ['C:\\n\\codex.cmd'], files })
      )
    ).toBeNull()
  })

  it('looks again after a miss, so installing it is enough, and keeps what it found (review of #759)', async () => {
    expect(await resolveCodexPath()).toBeNull()
    installed.at = '/home/dev/.nvm/bin/codex'
    expect(await resolveCodexPath()).toBe(installed.at)
    expect(await resolveCodexPath()).toBe(installed.at)
    expect(events).toEqual(['look', 'look'])
  })

  it('stamps a binary by path, size and mtime', async () => {
    const stat = async (): Promise<{ size: number; mtimeMs: number }> => ({ size: 7, mtimeMs: 9 })
    expect(await codexBinaryStamp('/b/codex', stat)).toBe('/b/codex|7|9')
    expect(
      await codexBinaryStamp('/b/codex', async () => {
        throw new Error('gone')
      })
    ).toBeNull()
  })
})

describe('running codex', () => {
  it('every probe process runs in the probe home', async () => {
    for (const args of [
      ['--version'],
      ['--help'],
      ['app-server', '--help'],
      ['resume', '--help']
    ]) {
      await runCodex('/b/codex', args, PROBE_HOME)
    }
    expect(calls).toHaveLength(4)
    for (const call of calls) {
      expect(call.env.CODEX_HOME).toBe(PROBE_HOME.codexHome)
      expect(call.env.HOME).toBe(PROBE_HOME.home)
      // No other CODEX_* variable can point the CLI back at the operator's folder.
      expect(Object.keys(call.env).filter((k) => k.startsWith('CODEX_'))).toEqual(['CODEX_HOME'])
      // The npm launcher is `#!/usr/bin/env node`: it needs the login shell's PATH.
      expect(call.env.PATH).toBe('/login/bin')
    }
    expect(events.slice(0, 3)).toEqual([
      `mkdir ${PROBE_HOME.codexHome}`,
      `mkdir ${PROBE_HOME.home}`,
      'run --version'
    ])
  })
})
