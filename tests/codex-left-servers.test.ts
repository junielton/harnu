/**
 * T545 F5 (review of #759, note 5): Codex servers a crashed or killed Harnu left running are stopped at the
 * next start, and nothing else is. The processes in the last test are real ones that only wait; no Codex runs.
 */
import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { groupsListeningOn, stopLeftServers } from '../src/main/providers/codex/left-servers'
import { codexServerSpec } from '../src/main/providers/codex/server-spec'
import { realTmpdir } from './helpers/tmp'

let dataDir: string
const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn() }
const started: ChildProcess[] = []

const socket = (name: string): string => join(dataDir, 'codex', name)
function leave(name: string): string {
  writeFileSync(socket(name), '')
  return socket(name)
}
/** The command line of a server Harnu starts. */
const server = (socketPath: string, bin = '/opt/homebrew/bin/codex'): string => {
  const { command, args } = codexServerSpec({ bin, key: 'k', cwd: '/', socketPath }).process
  return [command, ...args].join(' ')
}

beforeEach(() => {
  vi.clearAllMocks()
  // A space, as in macOS's "Application Support".
  dataDir = mkdtempSync(join(realTmpdir(), 'left servers-'))
  mkdirSync(join(dataDir, 'codex'))
})
afterEach(() => {
  for (const child of started.splice(0)) child.kill('SIGKILL')
  rmSync(dataDir, { recursive: true, force: true })
})

describe('which processes', () => {
  it('only the servers on those sockets, by their group, each group once', () => {
    const ours = socket('0a1b2c3d.sock')
    const ps = [
      `  101   101 node ${server(ours)}`, // the npm launcher
      `  102   101 ${server(ours, '/opt/lib/codex')}`, // what it started
      `  201   201 ${server(socket('ffffffff.sock'))}`, // a socket that is not in the list
      `  301   301 ${server('/home/dev/.codex/daemon.sock')}`, // the operator's own
      `  401   401 /opt/homebrew/bin/codex app-server`,
      `  501   501 /opt/homebrew/bin/codex --remote unix://${ours} resume 019a`, // a terminal on it
      `    1     1 ${server(ours)}`,
      ''
    ].join('\n')
    expect(groupsListeningOn(ps, [ours])).toEqual([101])
  })
})

describe('the sweep', () => {
  it('looks at no process when no socket was left', async () => {
    const processes = vi.fn(async () => '')
    writeFileSync(join(dataDir, 'codex', 'notes.txt'), '')
    await stopLeftServers(dataDir, log, { processes })
    rmSync(join(dataDir, 'codex'), { recursive: true })
    await stopLeftServers(dataDir, log, { processes })
    expect(processes).not.toHaveBeenCalled()
  })

  it('kills only what is still there after the grace period, and removes the sockets', async () => {
    const [a, b] = [leave('0a1b2c3d.sock'), leave('1a1b2c3d.sock')]
    const both = `10 10 ${server(a)}\n20 20 ${server(b)}\n`
    const processes = vi
      .fn()
      .mockResolvedValueOnce(both)
      // 10 ended and its id went to something else.
      .mockResolvedValueOnce(`10 10 /bin/zsh\n20 20 ${server(b)}\n`)
    const kills: unknown[] = []
    await stopLeftServers(dataDir, log, {
      processes,
      killGroup: (...k) => void kills.push(k),
      graceMs: 1
    })
    expect(kills).toEqual([
      [10, 'SIGTERM'],
      [20, 'SIGTERM'],
      [20, 'SIGKILL']
    ])
    expect([a, b].map(existsSync)).toEqual([false, false])
  })

  it('leaves the sockets for the next start when it cannot tell', async () => {
    const left = leave('0a1b2c3d.sock')
    const processes = async (): Promise<string> => {
      throw Object.assign(new Error('no ps'), { code: 'ENOENT' })
    }
    await expect(stopLeftServers(dataDir, log, { processes })).resolves.toBeUndefined()
    expect(existsSync(left)).toBe(true)
    expect(log.warn).toHaveBeenCalledWith(expect.stringContaining('ENOENT'))
  })

  it.skipIf(process.platform === 'win32')(
    'stops a real process that listens there, with its children, and no other',
    async () => {
      const run = (socketPath: string): Promise<ChildProcess> => {
        const wait = `require('child_process').spawn('/bin/sleep', ['60']); setInterval(() => {}, 1e3); console.log('up')`
        const { args } = codexServerSpec({ bin: '', key: 'k', cwd: '/', socketPath }).process
        const child = spawn(process.execPath, ['-e', wait, ...args], {
          detached: true,
          stdio: ['ignore', 'pipe', 'ignore']
        })
        started.push(child)
        return new Promise((up) => child.stdout!.once('data', () => up(child)))
      }
      const left = await run(leave('0a1b2c3d.sock'))
      const other = await run('/home/dev/.codex/daemon.sock')
      const ended = new Promise((resolve) => left.once('exit', (_c, signal) => resolve(signal)))
      await stopLeftServers(dataDir, log, { graceMs: 300 })
      expect(await ended).toBe('SIGTERM')
      // The group is empty: its child is gone too.
      await vi.waitFor(() => expect(() => process.kill(-left.pid!, 0)).toThrow())
      expect(() => process.kill(-other.pid!, 0)).not.toThrow()
      process.kill(-other.pid!, 'SIGKILL')
    }
  )
})
