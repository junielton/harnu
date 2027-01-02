/**
 * T545 F3: the server port. It starts a client's long-lived server in its own process group, waits until
 * its socket accepts a connection, shares it by holder count, and stops the whole group with the last one.
 *
 * The unit tests script every dependency (`killGroup` is a spy, the timers are fake). The real-process
 * tests run a tiny server with a grandchild that ignores SIGTERM, in-process and through the real helper.
 */
import { EventEmitter } from 'node:events'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ app: { getPath: () => '', isPackaged: false } }))

import type { ServerExit, ServerLease, ServerPort, ServerSpec } from '../src/shared/agent-adapter'
import {
  createServerPort,
  realServerPortDeps,
  ServerPortError,
  type ServerPortControl,
  type ServerPortDeps
} from '../src/main/server-port'
import {
  spawnChild,
  startSpawnRunner,
  stopSpawnRunner,
  type SpawnedChild
} from '../src/main/spawn-runner'
import { grandchildPid, writeServerScript } from './fakes/server-shaped-adapter'
import { realTmpdir } from './helpers/tmp'
import { forkedHelperFactory } from './support/spawn-helper-fork'

type Port = ServerPort & ServerPortControl

class FakeChild extends EventEmitter {
  stdin = null
  stdout = new PassThrough()
  stderr = new PassThrough()
  kill = vi.fn(() => true)
  unref = vi.fn()
  constructor(public pid: number | undefined) {
    super()
  }
}

const SOCK = '/run/h/a.sock'

function spec(
  over: Partial<ServerSpec> = {},
  process: Partial<ServerSpec['process']> = {}
): ServerSpec {
  return {
    key: 'a',
    process: { command: 'srv', args: ['--x'], cwd: '/w', env: {}, secretEnv: [], ...process },
    socketPath: SOCK,
    ...over
  }
}

/** Settles into a value the test can look at without awaiting: undefined while pending. */
function watch<T>(p: Promise<T>): { value?: T; error?: ServerPortError; settled: boolean } {
  const out: { value?: T; error?: ServerPortError; settled: boolean } = { settled: false }
  p.then(
    (value) => Object.assign(out, { value, settled: true }),
    (error) => Object.assign(out, { error, settled: true })
  )
  return out
}

const flush = (): Promise<unknown> => vi.advanceTimersByTimeAsync(0)

describe('the server port', () => {
  let children: FakeChild[]
  let nextPid: number | undefined
  /** Paths that exist: a server's socket appears when the test says it listens. */
  let paths: Set<string>
  let accepting: boolean
  let logs: string[]
  let exits: ServerExit[]
  let port: Port
  let spawnSpy: ReturnType<typeof vi.fn>
  let killGroup: ReturnType<typeof vi.fn>
  let unlink: ReturnType<typeof vi.fn>
  let deps: ServerPortDeps

  beforeEach(() => {
    vi.useFakeTimers({ now: 1_000 })
    children = []
    nextPid = 100
    paths = new Set()
    accepting = true
    logs = []
    exits = []
    spawnSpy = vi.fn(() => {
      const child = new FakeChild(nextPid)
      if (nextPid !== undefined) nextPid++
      children.push(child)
      return child
    })
    killGroup = vi.fn()
    unlink = vi.fn(async (p: string) => {
      if (!paths.delete(p)) throw Object.assign(new Error('gone'), { code: 'ENOENT' })
    })
    const log = (m: string): void => void logs.push(m)
    deps = {
      spawn: spawnSpy as unknown as ServerPortDeps['spawn'],
      exists: async (p) => paths.has(p),
      probe: async () => {
        if (!accepting) throw new Error('refused')
      },
      unlink: unlink as unknown as ServerPortDeps['unlink'],
      baseEnv: async () => ({ PATH: '/bin', A: 'base' }),
      now: () => Date.now(),
      killGroup: killGroup as unknown as ServerPortDeps['killGroup'],
      log: { info: log, warn: log, error: log }
    }
    port = createServerPort(deps)
    port.onExit((e) => exits.push(e))
  })

  afterEach(() => {
    // Every signal went to the group: a child's own `kill` is for the one no-pid case, which resets it.
    for (const c of children) expect(c.kill).not.toHaveBeenCalled()
    vi.useRealTimers()
  })

  it('tells the pid as soon as the program runs, before it is ready, and only then', async () => {
    const onSpawned = vi.fn()
    const lease = port.acquire({ ...spec(), onSpawned }, 'h1')
    await flush()
    expect(onSpawned).not.toHaveBeenCalled()
    children[0].emit('spawn')
    expect(onSpawned.mock.calls).toEqual([[100]])
    expect(port.servers()).toMatchObject([{ pid: 100 }])
    paths.add(SOCK)
    await vi.advanceTimersByTimeAsync(50)
    await lease
    await port.acquire({ ...spec(), onSpawned }, 'h2')
    expect(onSpawned).toHaveBeenCalledTimes(1)
  })

  /** Let the newest child run and listen, and the port notice. */
  async function listening(sock = SOCK): Promise<FakeChild> {
    await flush()
    const child = children.at(-1)!
    child.emit('spawn')
    paths.add(sock)
    await vi.advanceTimersByTimeAsync(50)
    return child
  }

  async function running(
    s = spec(),
    holder = 'h1'
  ): Promise<{ child: FakeChild; lease: ServerLease }> {
    const p = port.acquire(s, holder)
    const child = await listening(s.socketPath)
    return { child, lease: await p }
  }

  it('a server with an environment of its own gets the way to its programs and nothing else', async () => {
    deps.baseEnv = async () => ({
      PATH: '/bin',
      TMPDIR: '/tmp/x',
      OPENAI_API_KEY: 'k',
      CODEX_HOME: '/h'
    })
    const spec: ServerSpec = {
      key: 'own',
      process: { command: '/b/x', args: [], cwd: '/w', env: { HOME: '/own' }, secretEnv: [] },
      socketPath: SOCK,
      ownEnv: true
    }
    const lease = port.acquire(spec, 'h')
    await listening()
    await lease
    expect(spawnSpy.mock.calls[0][2].env).toEqual({ PATH: '/bin', TMPDIR: '/tmp/x', HOME: '/own' })
  })

  it('starts the server, waits until its socket accepts a connection, and leases it', async () => {
    accepting = false
    const got = watch(port.acquire(spec(), 'h1'))
    const child = await listening()
    expect(got.settled).toBe(false) // the path exists, nothing accepts yet
    accepting = true
    await vi.advanceTimersByTimeAsync(50)
    expect(got.value).toEqual({ key: 'a', pid: child.pid, socketPath: SOCK })
    expect(spawnSpy).toHaveBeenCalledWith('srv', ['--x'], {
      cwd: '/w',
      env: { PATH: '/bin', A: 'base' },
      stdio: ['ignore', 'pipe', 'pipe'],
      group: true
    })
  })

  it('acquire with a key that is running adds the holder and resolves the same lease', async () => {
    const { lease } = await running()
    expect(await port.acquire(spec(), 'h2')).toEqual(lease)
    expect(await port.acquire(spec(), 'h2')).toEqual(lease)
    expect(port.servers()[0].holders).toBe(2)
    expect(spawnSpy).toHaveBeenCalledTimes(1)
  })

  it('acquire while the same key is still starting joins the start: both get the lease', async () => {
    const one = watch(port.acquire(spec(), 'h1'))
    const two = watch(port.acquire(spec(), 'h2'))
    const child = await listening()
    expect(spawnSpy).toHaveBeenCalledTimes(1)
    expect(one.value).toEqual({ key: 'a', pid: child.pid, socketPath: SOCK })
    expect(two.value).toEqual(one.value)
    expect(port.servers()[0].holders).toBe(2)
  })

  it('acquire while the same key is still starting joins the start: both get the error', async () => {
    const one = watch(port.acquire(spec(), 'h1'))
    const two = watch(port.acquire(spec(), 'h2'))
    await flush()
    children[0].pid = undefined
    children[0].emit('error', Object.assign(new Error('x'), { code: 'ENOENT' }))
    await flush()
    expect(one.error?.code).toBe('SERVER_START_FAILED')
    expect(two.error).toBe(one.error)
  })

  it.each([
    ['command', spec({}, { command: 'other' })],
    ['args', spec({}, { args: ['--y'] })],
    ['socketPath', spec({ socketPath: '/run/h/b.sock' })]
  ])('acquire with a running key but a different %s is refused', async (_what, other) => {
    await running()
    const err = await port.acquire(other, 'h2').catch((e) => e)
    expect(err).toBeInstanceOf(ServerPortError)
    expect(err.code).toBe('SERVER_SPEC_CONFLICT')
    expect(err.message).toBe('Server "a" is already running with a different command or socket.')
    expect(port.servers()).toHaveLength(1)
    expect(port.servers()[0].holders).toBe(1)
    expect(killGroup).not.toHaveBeenCalled()
  })

  it('a socketPath that exists before the port starts anything is refused and not touched', async () => {
    paths.add(SOCK)
    const err = await port.acquire(spec(), 'h1').catch((e) => e)
    expect(err.code).toBe('SERVER_PATH_IN_USE')
    expect(err.message).toBe(
      `The socket path for server "a" already exists, and Harnu did not create it: ${SOCK}`
    )
    expect(spawnSpy).not.toHaveBeenCalled()
    expect(unlink).not.toHaveBeenCalled()
    // Refused, not remembered: the path freed, the key starts.
    paths.clear()
    await running()
  })

  it('a spawn that fails rejects with its code and lists no server', async () => {
    nextPid = undefined
    const got = watch(port.acquire(spec(), 'h1'))
    await flush()
    paths.add(SOCK) // someone else's: this child never ran
    children[0].emit('error', Object.assign(new Error('spawn srv EACCES'), { code: 'EACCES' }))
    children[0].emit('close', null, null)
    await flush()
    expect(got.error?.code).toBe('SERVER_START_FAILED')
    expect(got.error?.message).toBe('Server "a" could not start: EACCES')
    expect(port.servers()).toEqual([])
    expect(killGroup).not.toHaveBeenCalled()
    expect(exits).toEqual([])
    expect(unlink).not.toHaveBeenCalled()
  })

  it.each([
    ['its exit code', [3, null], 'exited with code 3'],
    ['its signal', [null, 'SIGSEGV'], 'exited on SIGSEGV']
  ] as const)(
    'a child that exits before it is ready rejects with %s and has its group killed',
    async (_what, args, detail) => {
      const got = watch(port.acquire(spec(), 'h1'))
      await flush()
      children[0].emit('spawn')
      children[0].emit('exit', ...args)
      await flush()
      expect(got.error?.message).toBe(`Server "a" could not start: ${detail}`)
      expect(killGroup.mock.calls).toEqual([[100, 'SIGKILL']])
      expect(unlink).not.toHaveBeenCalled() // its socket never appeared
      expect(port.servers()).toEqual([])
    }
  )

  it('a child that exits before it is ready has its socket path unlinked when it appeared', async () => {
    accepting = false
    const got = watch(port.acquire(spec(), 'h1'))
    const child = await listening()
    child.emit('exit', 1, null)
    await flush()
    expect(got.error?.code).toBe('SERVER_START_FAILED')
    expect(unlink).toHaveBeenCalledWith(SOCK)
  })

  it('not ready within readyTimeoutMs: rejects, SIGTERM, then SIGKILL, and unlinks what appeared', async () => {
    accepting = false
    const got = watch(port.acquire(spec({ readyTimeoutMs: 400 }), 'h1'))
    await listening()
    await vi.advanceTimersByTimeAsync(400)
    expect(got.error?.code).toBe('SERVER_NOT_READY')
    expect(got.error?.message).toBe('Server "a" did not accept a connection within 400 ms.')
    expect(killGroup.mock.calls).toEqual([[100, 'SIGTERM']])
    await vi.advanceTimersByTimeAsync(3000)
    expect(killGroup.mock.calls).toEqual([
      [100, 'SIGTERM'],
      [100, 'SIGKILL']
    ])
    expect(unlink).toHaveBeenCalledWith(SOCK)
    expect(port.servers()).toEqual([])
  })

  it('not ready within the default 10 000 ms', async () => {
    accepting = false
    const got = watch(port.acquire(spec(), 'h1'))
    await listening()
    await vi.advanceTimersByTimeAsync(9_900)
    expect(got.settled).toBe(false)
    await vi.advanceTimersByTimeAsync(100)
    expect(got.error?.message).toBe('Server "a" did not accept a connection within 10000 ms.')
    expect(unlink).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(3000)
  })

  it('two holders, one release: kept; the second: stopped', async () => {
    const { child } = await running()
    await port.acquire(spec(), 'h2')
    expect(await port.release('a', 'h1')).toBe('kept')
    expect(killGroup).not.toHaveBeenCalled()
    expect(port.servers()[0].holders).toBe(1)
    const stopped = watch(port.release('a', 'h2'))
    await flush()
    expect(killGroup.mock.calls).toEqual([[child.pid, 'SIGTERM']])
    expect(stopped.settled).toBe(false)
    await vi.advanceTimersByTimeAsync(3000)
    expect(killGroup).toHaveBeenLastCalledWith(child.pid, 'SIGKILL')
    expect(unlink).toHaveBeenCalledWith(SOCK)
    expect(stopped.value).toBe('stopped')
    expect(exits).toEqual([expect.objectContaining({ key: 'a', expected: true })])
    expect(port.servers()).toEqual([])
  })

  it('servers() lists every live server, one being stopped included', async () => {
    const at = (key: string): ServerSpec => spec({ key, socketPath: `/run/h/${key}.sock` })
    const a = await running(at('a'))
    const b = await running(at('b'))
    await port.acquire(at('b'), 'h2')
    const c = await running(at('c'))
    const stopping = watch(port.release('a', 'h1'))
    await flush()
    expect(stopping.settled).toBe(false)
    expect(port.servers().map((s) => [s.key, s.pid, s.holders])).toEqual([
      ['a', a.child.pid, 0],
      ['b', b.child.pid, 2],
      ['c', c.child.pid, 1]
    ])
    await vi.advanceTimersByTimeAsync(3000)
  })

  it('the group still gets SIGKILL when the leader exits inside the grace period', async () => {
    const { child } = await running()
    const stopped = watch(port.release('a', 'h1'))
    await vi.advanceTimersByTimeAsync(100)
    child.emit('exit', 0, null)
    child.emit('close', 0, null)
    await vi.advanceTimersByTimeAsync(2899)
    expect(killGroup).not.toHaveBeenCalledWith(child.pid, 'SIGKILL')
    await vi.advanceTimersByTimeAsync(1)
    expect(killGroup).toHaveBeenLastCalledWith(child.pid, 'SIGKILL')
    expect(stopped.value).toBe('stopped')
    expect(exits).toEqual([{ key: 'a', code: 0, signal: null, expected: true }])
  })

  it('a server that exits on its own has its group signalled', async () => {
    const { child } = await running()
    child.emit('exit', 1, null)
    child.emit('close', 1, null)
    expect(killGroup.mock.calls).toEqual([[child.pid, 'SIGTERM']])
    expect(port.servers()).toEqual([])
    expect(exits).toEqual([{ key: 'a', code: 1, signal: null, expected: false }])
    expect(await port.release('a', 'h1')).toBe('unknown') // its holders were dropped
    await vi.advanceTimersByTimeAsync(3000)
    expect(killGroup.mock.calls).toEqual([
      [child.pid, 'SIGTERM'],
      [child.pid, 'SIGKILL']
    ])
    expect(unlink).toHaveBeenCalledWith(SOCK)
    expect(exits).toHaveLength(1)
  })

  it.each(['released', 'exited on its own'])(
    'acquire during a stop waits, then starts a new server (%s)',
    async (how) => {
      const { child, lease } = await running()
      if (how === 'released') void port.release('a', 'h1')
      else child.emit('exit', 0, null)
      await vi.advanceTimersByTimeAsync(100)
      const one = watch(port.acquire(spec(), 'h2'))
      const two = watch(port.acquire(spec(), 'h3'))
      await vi.advanceTimersByTimeAsync(2800)
      expect(spawnSpy).toHaveBeenCalledTimes(1)
      await vi.advanceTimersByTimeAsync(100)
      expect(spawnSpy).toHaveBeenCalledTimes(2)
      expect(unlink.mock.invocationCallOrder[0]).toBeLessThan(spawnSpy.mock.invocationCallOrder[1])
      const next = await listening()
      expect(next.pid).not.toBe(lease.pid)
      expect(one.value?.pid).toBe(next.pid)
      expect(two.value?.pid).toBe(next.pid)
      expect(spawnSpy).toHaveBeenCalledTimes(2)
      expect(port.servers()).toEqual([expect.objectContaining({ pid: next.pid, holders: 2 })])
    }
  )

  it.each([
    [
      'error then close',
      (c: FakeChild) => {
        c.emit('error', Object.assign(new Error('gone'), { code: 'SPAWN_HELPER_EXITED' }))
        c.emit('close', null, null)
      }
    ],
    ['close alone', (c: FakeChild) => void c.emit('close', null, null)],
    [
      'exit then close',
      (c: FakeChild) => {
        c.emit('exit', 0, null)
        c.emit('close', 0, null)
      }
    ]
  ])("a dead spawn helper counts as the server's exit (%s)", async (_how, die) => {
    const { child } = await running()
    die(child)
    expect(port.servers()).toEqual([])
    const next = watch(port.acquire(spec(), 'h1'))
    await vi.advanceTimersByTimeAsync(3000)
    expect(killGroup.mock.calls).toEqual([
      [child.pid, 'SIGTERM'],
      [child.pid, 'SIGKILL']
    ])
    expect(exits).toEqual([expect.objectContaining({ key: 'a', expected: false })])
    const fresh = await listening()
    expect(next.value?.pid).toBe(fresh.pid)
    expect(fresh.pid).not.toBe(child.pid)
  })

  it('a spawn helper that dies before the server is ready rejects the acquire', async () => {
    const got = watch(port.acquire(spec(), 'h1'))
    await flush()
    children[0].emit('spawn')
    children[0].emit('error', Object.assign(new Error('x'), { code: 'SPAWN_HELPER_EXITED' }))
    await flush()
    expect(got.error?.message).toBe('Server "a" could not start: SPAWN_HELPER_EXITED')
    expect(killGroup.mock.calls).toEqual([[100, 'SIGKILL']])
  })

  it('release of an unknown key, or a holder the key does not have, changes nothing', async () => {
    expect(await port.release('nope', 'h1')).toBe('unknown')
    await running()
    expect(await port.release('a', 'stranger')).toBe('unknown')
    expect(port.servers()[0].holders).toBe(1)
    expect(killGroup).not.toHaveBeenCalled()
  })

  it('a release while the server is still starting stops it and rejects the acquire', async () => {
    const got = watch(port.acquire(spec(), 'h1'))
    await flush()
    children[0].emit('spawn')
    const released = watch(port.release('a', 'h1'))
    await flush()
    expect(got.error?.code).toBe('SERVER_START_FAILED')
    expect(killGroup.mock.calls).toEqual([[100, 'SIGTERM']])
    await vi.advanceTimersByTimeAsync(3000)
    expect(killGroup).toHaveBeenLastCalledWith(100, 'SIGKILL')
    expect(released.value).toBe('stopped')
  })

  describe('closing the port rejects a pending acquire', () => {
    const closed = { code: 'SERVER_PORT_CLOSED' }

    it('waiting on a stop', async () => {
      await running()
      const released = watch(port.release('a', 'h1'))
      const got = watch(port.acquire(spec(), 'h2'))
      await flush()
      port.stopAllNow()
      await flush()
      expect(got.error).toMatchObject(closed)
      expect(got.error?.message).toBe('Server "a" was not started: Harnu is quitting.')
      expect(killGroup).toHaveBeenLastCalledWith(100, 'SIGKILL')
      await vi.advanceTimersByTimeAsync(3000)
      expect(spawnSpy).toHaveBeenCalledTimes(1)
      expect(killGroup).toHaveBeenCalledTimes(2) // the grace timer did not fire again
      expect(released.settled).toBe(true)
    })

    it('waiting on exists', async () => {
      let answer: (v: boolean) => void = () => {}
      deps.exists = () => new Promise((r) => (answer = r))
      const got = watch(port.acquire(spec(), 'h1'))
      await flush()
      port.stopAllNow()
      await flush()
      expect(got.error).toMatchObject(closed)
      answer(false)
      await vi.advanceTimersByTimeAsync(3000)
      expect(spawnSpy).not.toHaveBeenCalled()
    })

    it('started but not ready: its group is signalled', async () => {
      const got = watch(port.acquire(spec(), 'h1'))
      await flush()
      children[0].emit('spawn')
      port.stopAllNow()
      expect(killGroup.mock.calls).toEqual([[100, 'SIGKILL']])
      await flush()
      expect(got.error).toMatchObject(closed)
    })

    it('a pid known before its spawn event goes through the group', async () => {
      void port.acquire(spec(), 'h1').catch(() => {})
      await flush()
      port.stopAllNow()
      expect(killGroup.mock.calls).toEqual([[100, 'SIGKILL']])
    })
  })

  it('an acquire after the port closed is refused', async () => {
    port.stopAllNow()
    const err = await port.acquire(spec(), 'h1').catch((e) => e)
    expect(err.code).toBe('SERVER_PORT_CLOSED')
    expect(spawnSpy).not.toHaveBeenCalled()
  })

  it('a child with no pid at the close is killed through its own kill', async () => {
    nextPid = undefined
    const got = watch(port.acquire(spec(), 'h1'))
    await flush()
    const [child] = children
    port.stopAllNow()
    expect(child.kill.mock.calls).toEqual([['SIGKILL']])
    expect(killGroup).not.toHaveBeenCalled()
    child.pid = 321
    child.emit('spawn')
    expect(killGroup.mock.calls).toEqual([[321, 'SIGKILL']])
    await flush()
    expect(got.error?.code).toBe('SERVER_PORT_CLOSED')
    child.kill.mockClear()
  })

  it('stopAllNow sends SIGKILL synchronously', async () => {
    const a = await running()
    const b = await running(spec({ key: 'b', socketPath: '/run/h/b.sock' }))
    port.stopAllNow()
    expect(killGroup.mock.calls).toEqual([
      [a.child.pid, 'SIGKILL'],
      [b.child.pid, 'SIGKILL']
    ])
    expect(port.servers()).toEqual([])
    port.stopAllNow() // a second quit pass signals nothing again
    expect(killGroup).toHaveBeenCalledTimes(2)
  })

  it('a group that cannot be signalled does not stop the others', async () => {
    await running()
    await running(spec({ key: 'b', socketPath: '/run/h/b.sock' }))
    killGroup.mockImplementationOnce(() => {
      throw Object.assign(new Error('no'), { code: 'EPERM' })
    })
    port.stopAllNow()
    expect(killGroup).toHaveBeenCalledTimes(2)
  })

  it("the child's env is the base env with the spec's env over it, and no secret is logged", async () => {
    const s = spec({}, { env: { A: '1', TOKEN: 's3cret' }, secretEnv: ['TOKEN'] })
    const p = port.acquire(s, 'h1')
    await flush()
    children[0].stdout.write('my token is s3cret\n')
    children[0].stderr.write('s3cret\n')
    await listening()
    await p
    expect(spawnSpy.mock.calls[0][2].env).toEqual({ PATH: '/bin', A: '1', TOKEN: 's3cret' })
    children[0].emit('exit', 1, null)
    await vi.advanceTimersByTimeAsync(3000)
    expect(logs.length).toBeGreaterThan(0)
    expect(logs.join('\n')).not.toContain('s3cret')
  })

  it('what the server prints is drained and dropped', async () => {
    const { child } = await running()
    child.stdout.write('x'.repeat(200_000))
    await flush()
    expect(child.stdout.readableLength).toBe(0)
    expect(child.stdout.readableFlowing).toBe(true)
    expect(child.stderr.readableFlowing).toBe(true)
  })

  it('servers() lists key, pid, holders and startedAt, and is a copy', async () => {
    const { child } = await running()
    const list = port.servers()
    expect(list).toEqual([{ key: 'a', pid: child.pid, holders: 1, startedAt: 1_000 }])
    ;(list as unknown as unknown[]).length = 0
    ;(port.servers()[0] as { holders: number }).holders = 9
    expect(port.servers()).toEqual([{ key: 'a', pid: child.pid, holders: 1, startedAt: 1_000 }])
  })

  it('an onExit listener that throws is logged and the others still run', async () => {
    const seen: string[] = []
    port.onExit(() => {
      throw new Error('listener broke')
    })
    const off = port.onExit((e) => seen.push(e.key))
    const { child } = await running()
    child.emit('exit', 0, null)
    expect(seen).toEqual(['a'])
    expect(logs.some((l) => l.includes('listener broke'))).toBe(true)
    off()
    await vi.advanceTimersByTimeAsync(3000)
    const again = await running()
    again.child.emit('exit', 0, null)
    expect(seen).toEqual(['a'])
  })
})

describe.skipIf(process.platform === 'win32')('the server port with real processes', () => {
  let dir: string
  let sock: string
  let port: Port
  let groups: number[]

  const alive = (pid: number): boolean => {
    try {
      process.kill(pid, 0)
      return true
    } catch {
      return false
    }
  }
  const goneBy = (pid: number, deadline: number): Promise<void> =>
    vi.waitFor(() => expect(alive(pid)).toBe(false), {
      timeout: Math.max(1, deadline - Date.now()),
      interval: 25
    })

  beforeEach(() => {
    dir = mkdtempSync(join(realTmpdir(), 'srv-port-'))
    sock = join(dir, 's.sock')
    groups = []
    port = createServerPort(realServerPortDeps())
  })
  afterEach(() => {
    port.stopAllNow()
    for (const pid of groups) {
      try {
        process.kill(-pid, 'SIGKILL')
      } catch {
        /* already gone */
      }
    }
    stopSpawnRunner()
    rmSync(dir, { recursive: true, force: true })
  })

  const real = (): ServerSpec => ({
    key: 'real',
    process: {
      command: process.execPath,
      args: [writeServerScript(dir), sock],
      cwd: dir,
      env: {},
      secretEnv: []
    },
    socketPath: sock
  })

  async function start(): Promise<{ pid: number; grandchild: number }> {
    const { pid } = await port.acquire(real(), 'h1')
    groups.push(pid)
    const grandchild = grandchildPid(sock)
    expect(alive(grandchild)).toBe(true)
    expect(port.servers()).toEqual([expect.objectContaining({ key: 'real', pid, holders: 1 })])
    return { pid, grandchild }
  }

  describe.each(['in-process', 'helper'] as const)('%s', (mode) => {
    beforeEach(() => {
      if (mode === 'helper') startSpawnRunner(forkedHelperFactory)
    })

    it('release stops the server, its socket and its grandchild', async () => {
      const { pid, grandchild } = await start()
      const t0 = Date.now()
      const released = port.release('real', 'h1')
      await new Promise((r) => setTimeout(r, 1000))
      expect(alive(grandchild)).toBe(true) // it ignores SIGTERM: only the SIGKILL ends it
      expect(await released).toBe('stopped')
      expect(existsSync(sock)).toBe(false)
      await goneBy(grandchild, t0 + 4000)
      expect(alive(pid)).toBe(false)
    }, 15_000)

    it('a leader that exits on its own leaves no grandchild', async () => {
      const { pid, grandchild } = await start()
      const t0 = Date.now()
      process.kill(pid, 'SIGUSR2')
      await goneBy(grandchild, t0 + 4000)
      expect(port.servers()).toEqual([])
    }, 15_000)
  })

  it('a spawn helper killed outright leaves no server, and the next acquire starts a new one', async () => {
    let helperPid = 0
    startSpawnRunner(() => {
      const helper = forkedHelperFactory()
      helper.onMessage((m) => {
        if (m.t === 'ready') helperPid = m.pid
      })
      return helper
    })
    const { pid, grandchild } = await start()
    const t0 = Date.now()
    process.kill(helperPid, 'SIGKILL')
    await vi.waitFor(() => expect(port.servers()).toEqual([]), { timeout: 2000 })
    await goneBy(pid, t0 + 4000)
    await goneBy(grandchild, t0 + 4000)
    const next = await start()
    expect(next.pid).not.toBe(pid)
  }, 20_000)

  it('closing the port kills a server whose spawn is still in flight', async () => {
    startSpawnRunner(forkedHelperFactory)
    let child: SpawnedChild | undefined
    let pidAtClose: number | undefined = -1
    const exit = new Promise<unknown>((resolve) => {
      port = createServerPort({
        ...realServerPortDeps(),
        spawn: (file, args, opts) => {
          child = spawnChild(file, args, opts)
          child.on('spawn', () => groups.push(child!.pid!))
          child.on('exit', (_code, signal) => resolve(signal))
          queueMicrotask(() => {
            pidAtClose = child!.pid
            port.stopAllNow()
          })
          return child
        }
      })
    })
    const got = await port.acquire(real(), 'h1').catch((e) => e)
    expect(got.code).toBe('SERVER_PORT_CLOSED')
    expect(pidAtClose).toBeUndefined()
    const timeout = new Promise((r) => setTimeout(() => r('timed out'), 2000))
    expect(await Promise.race([exit, timeout])).toBe('SIGKILL')
  }, 15_000)
})
