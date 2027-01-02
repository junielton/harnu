/**
 * T545 F5 (review of #759, note 5): Codex servers a crashed or killed Harnu left running are stopped at the
 * next start, and nothing else is. The processes here are real ones that only wait; no Codex runs.
 */
import { spawn, type ChildProcess } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { recordServers, stopLeftServers } from '../src/main/providers/codex/left-servers'
import { codexListenArgs } from '../src/main/providers/codex/server-spec'
import { createServerPort, realServerPortDeps } from '../src/main/server-port'
import type { ServerPort, ServerSpec } from '../src/shared/agent-adapter'
import { realTmpdir } from './helpers/tmp'

let dataDir: string
const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn() }
const started: ChildProcess[] = []

function useDataDir(prefix: string): void {
  dataDir = mkdtempSync(join(realTmpdir(), prefix))
  mkdirSync(join(dataDir, 'codex'))
}
const socket = (name: string): string => join(dataDir, 'codex', `${name}.sock`)
const files = (): string[] => readdirSync(join(dataDir, 'codex')).sort()
const alive = (child: ChildProcess): boolean => {
  try {
    process.kill(-child.pid!, 0)
    return true
  } catch {
    return false
  }
}
const sweep = (dir = dataDir): Promise<void> => stopLeftServers(dir, log, { graceMs: 300 })

/** Starts a program that leads its own group, as Harnu starts a server; resolves once it printed a line. */
function run(command: string, args: string[], detached = true): Promise<ChildProcess> {
  const child = spawn(command, args, { detached, stdio: ['ignore', 'pipe', 'inherit'] })
  started.push(child)
  return new Promise((up) => child.stdout!.once('data', () => up(child)))
}
const LISTENS = `require('net').createServer(()=>{}).listen(process.argv.at(-1).slice(7),()=>console.log('up'))`
/** What a server does here: it listens on its socket, and may have a command of its own running. */
function listen(socketPath: string, command = ''): Promise<ChildProcess> {
  return run(process.execPath, ['-e', `${command};${LISTENS}`, ...codexListenArgs(socketPath)])
}

/** A port that says `pid` was spawned for whatever is acquired. */
function portOf(pid: number, released: Awaited<ReturnType<ServerPort['release']>> = 'stopped') {
  return {
    acquire: vi.fn(async (spec: ServerSpec) => {
      spec.onSpawned?.(pid)
      return { key: spec.key, pid, socketPath: spec.socketPath }
    }),
    release: vi.fn(async () => released),
    onExit: () => () => {},
    servers: () => []
  } satisfies ServerPort
}
const specOf = (socketPath: string): ServerSpec => ({
  key: 'k',
  process: {
    command: 'codex',
    args: codexListenArgs(socketPath),
    cwd: '/',
    env: {},
    secretEnv: []
  },
  socketPath
})
/** Harnu starts it: what it writes down is its own doing. */
async function record(child: ChildProcess, socketPath: string): Promise<ServerPort> {
  const port = recordServers(portOf(child.pid!), log)
  await port.acquire(specOf(socketPath), 'row')
  await vi.waitFor(() => expect(existsSync(`${socketPath}.json`)).toBe(true), { timeout: 5000 })
  return port
}

beforeEach(() => {
  vi.clearAllMocks()
  // A space, as in macOS's "Application Support".
  useDataDir('l s-')
})
afterEach(() => {
  vi.unstubAllEnvs()
  for (const child of started.splice(0)) {
    try {
      process.kill(-child.pid!, 'SIGKILL')
    } catch {
      child.kill('SIGKILL')
    }
  }
  rmSync(dataDir, { recursive: true, force: true })
})

describe.skipIf(process.platform === 'win32')('a server Harnu wrote down', () => {
  it('is stopped with its commands, also one that ignores SIGTERM, and its files go', async () => {
    const stubborn = `require('child_process').spawn('/bin/sh',['-c',"trap '' TERM; while :; do sleep 1; done"])`
    const left = await listen(socket('0a1b2c3d'), stubborn)
    await record(left, socket('0a1b2c3d'))
    const ended = new Promise((resolve) => left.once('exit', (_c, signal) => resolve(signal)))
    await sweep()
    expect(await ended).toBe('SIGTERM')
    await vi.waitFor(() => expect(alive(left)).toBe(false))
    expect(files()).toEqual([])
  })

  it('is one the real server port started: a later start knows it', async () => {
    const deps = { ...realServerPortDeps(), log, baseEnv: async () => ({ PATH: '/usr/bin:/bin' }) }
    const port = createServerPort(deps)
    const socketPath = socket('0a1b2c3d')
    const args = ['-e', LISTENS, ...codexListenArgs(socketPath)]
    const spec = specOf(socketPath)
    const launch = { ...spec.process, command: process.execPath, args }
    try {
      const { pid } = await recordServers(port, log).acquire({ ...spec, process: launch }, 'row')
      await vi.waitFor(() => expect(files()).toEqual(['0a1b2c3d.sock', '0a1b2c3d.sock.json']), 5000)
      await sweep()
      expect(() => process.kill(-pid, 0)).toThrow('ESRCH')
      expect(files()).toEqual([])
    } finally {
      port.stopAllNow()
    }
  })

  it('is found without a UTF-8 locale, in another time zone and through a link to the data folder', async () => {
    rmSync(dataDir, { recursive: true })
    useDataDir('é ') // `ps` escapes the letter without such a locale
    const left = await listen(socket('0a1b2c3d'))
    await record(left, socket('0a1b2c3d'))
    const link = `${dataDir}-l`
    symlinkSync(dataDir, link)
    for (const name of ['LC_ALL', 'LC_CTYPE', 'LANG']) vi.stubEnv(name, '')
    vi.stubEnv('TZ', 'Asia/Tokyo')
    try {
      await sweep(link)
    } finally {
      rmSync(link)
    }
    expect(alive(left)).toBe(false)
    expect(files()).toEqual([])
  })

  it('is written down with ids and a time, for the operator alone, and no longer once it stopped', async () => {
    const left = await listen(socket('0a1b2c3d'))
    const port = await record(left, socket('0a1b2c3d'))
    const written = JSON.parse(readFileSync(`${socket('0a1b2c3d')}.json`, 'utf8'))
    expect(written).toEqual({ pid: left.pid, started: expect.any(Number) })
    expect(Math.abs(written.started - Date.now())).toBeLessThan(60_000)
    await port.release('k', 'row')
    expect(existsSync(`${socket('0a1b2c3d')}.json`)).toBe(false)
  })

  it('stays written down while another holder keeps it', async () => {
    const left = await listen(socket('0a1b2c3d'))
    const port = recordServers(portOf(left.pid!, 'kept'), log)
    await port.acquire(specOf(socket('0a1b2c3d')), 'row')
    await vi.waitFor(() => expect(files()).toContain('0a1b2c3d.sock.json'))
    await port.release('k', 'row')
    expect(files()).toContain('0a1b2c3d.sock.json')
  })
})

describe.skipIf(process.platform === 'win32')('what Harnu did not start is left running', () => {
  it.each([
    ['its last arguments', (s: string) => codexListenArgs(s)],
    ['arguments in the middle', (s: string) => [...codexListenArgs(s), 'x']]
  ])('a program with a left socket as %s', async (_name, args) => {
    writeFileSync(socket('0a1b2c3d'), '')
    const say = 'echo up; while :; do sleep 1; done'
    const other = await run('/bin/sh', ['-c', say, 'codex', ...args(socket('0a1b2c3d'))])
    await sweep()
    expect(alive(other)).toBe(true)
  })

  it('a program that has the id of a server that ended', async () => {
    const other = await run('/bin/sh', ['-c', 'echo up; sleep 60'])
    await record(other, socket('0a1b2c3d'))
    const file = `${socket('0a1b2c3d')}.json`
    const { pid, started: at } = JSON.parse(readFileSync(file, 'utf8'))
    writeFileSync(file, JSON.stringify({ pid, started: at - 5000 }))
    await sweep()
    expect(alive(other)).toBe(true)
    // Its server is gone, so nothing is left to look for.
    expect(files()).toEqual([])
  })

  it('a program that does not lead its group: the group is somebody else’s', async () => {
    const other = await run('/bin/sh', ['-c', 'echo up; sleep 60'], false)
    await record(other, socket('0a1b2c3d'))
    const kills: unknown[] = []
    await stopLeftServers(dataDir, log, { graceMs: 1, killGroup: (...k) => void kills.push(k) })
    expect(kills).toEqual([])
  })

  it('a server nobody wrote down goes on, keeps its socket, and the log says so', async () => {
    const unknown = await listen(socket('0a1b2c3d'))
    writeFileSync(socket('1a1b2c3d'), '') // nobody listens on this one
    await sweep()
    expect(alive(unknown)).toBe(true)
    expect(files()).toEqual(['0a1b2c3d.sock'])
    expect(log.warn).toHaveBeenCalledWith(expect.stringContaining('left 1 server(s) running'))
  })
})

describe('the sweep', () => {
  const at = 'Thu Dec 31 13:59:13 2026'
  const write = (name: string, pid: number): void => {
    writeFileSync(socket(name), '')
    writeFileSync(`${socket(name)}.json`, JSON.stringify({ pid, started: Date.parse(`${at} UTC`) }))
  }

  it('looks at no process when nothing was left', async () => {
    const processes = vi.fn(async () => '')
    writeFileSync(join(dataDir, 'codex', 'notes.txt'), '')
    await stopLeftServers(dataDir, log, { processes })
    rmSync(join(dataDir, 'codex'), { recursive: true })
    await stopLeftServers(dataDir, log, { processes })
    expect(processes).not.toHaveBeenCalled()
  })

  it('kills a group after the grace period only while something of the server is still in it', async () => {
    write('0a1b2c3d', 10)
    write('1a1b2c3d', 20)
    write('2a1b2c3d', 30)
    const later = 'Thu Dec 31 14:20:00 2026'
    const processes = vi
      .fn()
      .mockResolvedValueOnce(
        [` 10 10 ${at}`, ` 11 10 ${at}`, ` 20 20 ${at}`, ` 30 30 ${at}`].join('\n')
      )
      // 10 ended and its command goes on. 20 ended, and its id is another program's. 30 ignores it.
      .mockResolvedValueOnce([` 11 10 ${at}`, ` 20 20 ${later}`, ` 30 30 ${at}`].join('\n'))
    const kills: unknown[] = []
    await stopLeftServers(dataDir, log, {
      processes,
      killGroup: (...k) => void kills.push(k),
      graceMs: 1
    })
    expect(kills).toEqual([
      [10, 'SIGTERM'],
      [20, 'SIGTERM'],
      [30, 'SIGTERM'],
      [10, 'SIGKILL'],
      [30, 'SIGKILL']
    ])
    expect(files()).toEqual([])
  })

  it('a record it cannot read names nobody', async () => {
    write('0a1b2c3d', 10)
    for (const text of ['{"pid":1', '{"pid":1,"started":1}', '{"pid":"10"}', 'null']) {
      writeFileSync(`${socket('0a1b2c3d')}.json`, text)
      writeFileSync(socket('0a1b2c3d'), '')
      const kills: unknown[] = []
      await stopLeftServers(dataDir, log, {
        processes: async () => ` 1 1 Thu Jan  1 00:00:00 1970\n 10 10 ${at}\n`,
        killGroup: (...k) => void kills.push(k),
        graceMs: 1
      })
      expect(kills, text).toEqual([])
    }
  })

  it('leaves everything for the next start when it cannot tell', async () => {
    write('0a1b2c3d', 10)
    const processes = async (): Promise<string> => {
      throw Object.assign(new Error('no ps'), { code: 'ENOENT' })
    }
    await expect(stopLeftServers(dataDir, log, { processes })).resolves.toBeUndefined()
    expect(files()).toEqual(['0a1b2c3d.sock', '0a1b2c3d.sock.json'])
    expect(log.warn).toHaveBeenCalledWith(expect.stringContaining('ENOENT'))
  })
})
