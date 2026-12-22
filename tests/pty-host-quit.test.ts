/**
 * Quitting leaves no process behind (spec 2026-12-09 typing path, S-3b-2; AC-8): the host sweeps the
 * terminal session of every PTY, the quit's fallback does the same from main when the host does not
 * answer, the shutdown settles within 3 s whatever is pending, and a host that outlives main exits.
 * The process table, the signals and the clock are fakes the test drives.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({
  /** What `kill()` of the next fake PTY does: the signal goes to this function. */
  signal: (_pid: number, _signal: string): void => {},
  spawned: [] as { pid: number; exit(evt: { exitCode: number; signal?: number }): void }[]
}))

vi.mock('node-pty', async () => {
  const { vi: v } = await import('vitest')
  return {
    spawn: (): unknown => {
      const fake = {
        pid: 4000 + h.spawned.length,
        exit: (_evt: { exitCode: number; signal?: number }): void => {},
        onData: (): void => {},
        onExit: (fn: (evt: { exitCode: number; signal?: number }) => void): void => {
          fake.exit = fn
        },
        write: (): void => {},
        resize: (): void => {},
        kill: v.fn((signal?: string) => h.signal(fake.pid, signal ?? 'SIGHUP')),
        pause: (): void => {},
        resume: (): void => {}
      }
      h.spawned.push(fake)
      return fake
    }
  }
})

import {
  createPtyHostCore,
  createSessionSweeper,
  HANGUP_TO_KILL_MS,
  type ProcEntry,
  type ProcessTable,
  type SessionSweeper
} from '../src/main/pty-host/core'
import {
  createPortPair,
  versioned,
  type HostToMain,
  type MainPort,
  type MainToHost
} from '../src/main/pty-host/protocol'
import {
  createPtyHostClient,
  PtyHostDownError,
  SPAWN_TIMEOUT_MS
} from '../src/main/pty-host/client'
import {
  createPtyHostSupervisor,
  type HostProcess,
  type HostFork
} from '../src/main/pty-host/supervisor'
import { PARENT_CHECK_MS, watchMain } from '../src/main/pty-host/entry'
import { createHostCleanup, createQuitFlow, createShutdown } from '../src/main/pty-host/quit'

interface FakeProc {
  pid: number
  session: number
  start: string
  tty?: string
  /** What SIGHUP does to it. SIGKILL always ends it. */
  hup: 'exit' | 'ignore'
}

/** A process table the test owns, and the signals that act on it. */
function fakeSystem(procs: FakeProc[], platform: NodeJS.Platform = 'linux') {
  const alive = new Map(procs.map((p) => [p.pid, p]))
  const signals: { pid: number; signal: string; at: number }[] = []
  let clock = 0
  const table: ProcessTable = {
    list: () =>
      [...alive.values()].map((p): ProcEntry => ({
        pid: p.pid,
        session: p.session,
        tty: p.tty ?? '??',
        start: p.start,
        zombie: false
      })),
    startTimes: (pids) =>
      new Map(
        pids.filter((pid) => alive.has(pid)).map((pid) => [pid, alive.get(pid)!.start] as const)
      )
  }
  const signal = (pid: number, name: string): void => {
    signals.push({ pid, signal: name, at: clock })
    const p = alive.get(pid)
    if (!p) return
    if (name === 'SIGKILL' || (name === 'SIGHUP' && p.hup === 'exit')) alive.delete(pid)
  }
  const wait = async (ms: number): Promise<void> => {
    clock += ms
    hooks.forEach((hook) => hook(clock))
  }
  const hooks: ((clock: number) => void)[] = []
  const sweeper = (extra: Partial<Parameters<typeof createSessionSweeper>[0]> = {}) =>
    createSessionSweeper({ platform, table, signal, wait, ...extra })
  return {
    alive,
    signals,
    table,
    signal,
    wait,
    sweeper,
    clock: () => clock,
    /** Runs `hook` whenever the virtual clock moves. */
    onTime: (hook: (clock: number) => void) => void hooks.push(hook),
    pidsAlive: () => [...alive.keys()].sort((a, b) => a - b)
  }
}

function coreOver(sweeper: SessionSweeper, platform: NodeJS.Platform = 'linux') {
  const { main, host } = createPortPair()
  const out: HostToMain[] = []
  main.onMessage((message) => void out.push(message))
  createPtyHostCore(host, { platform, sweeper })
  const post = (message: MainToHost): void => main.postMessage(versioned(message))
  const spawn = (id: string, incarnation: number): void =>
    post({ type: 'spawn', id, incarnation, file: 'sh', args: [], options: {} })
  const killedAll = (): boolean => out.some((m) => m.type === 'killedAll')
  return { post, spawn, out, killedAll }
}

beforeEach(() => {
  h.spawned.length = 0
  h.signal = () => {}
})
afterEach(() => {
  vi.useRealTimers()
})

describe('the host sweeps every pty session on quit', () => {
  it('the host kills every pty session on quit', async () => {
    const sys = fakeSystem([
      { pid: 4000, session: 4000, start: 's4000', hup: 'exit' },
      { pid: 4010, session: 4000, start: 's4010', hup: 'ignore' }, // a job-controlled child
      { pid: 4011, session: 4000, start: 's4011', hup: 'exit' },
      { pid: 4001, session: 4001, start: 's4001', hup: 'exit' },
      { pid: 4020, session: 4001, start: 's4020', hup: 'ignore' },
      { pid: 900, session: 900, start: 's900', hup: 'ignore' }, // not a PTY's session
      { pid: 901, session: 900, start: 's901', hup: 'ignore' }
    ])
    h.signal = sys.signal
    const core = coreOver(sys.sweeper())
    core.spawn('a', 1)
    core.spawn('b', 2)
    core.post({ type: 'killAll' })

    await vi.waitFor(() => expect(core.killedAll()).toBe(true))
    expect(sys.pidsAlive()).toEqual([900, 901])
    // The hang-up reached every process of both sessions first; the kill came 500 ms later and
    // only for what ignored the hang-up.
    const hups = sys.signals.filter((s) => s.signal === 'SIGHUP').map((s) => s.pid)
    for (const pid of [4000, 4010, 4011, 4001, 4020]) expect(hups).toContain(pid)
    const kills = sys.signals.filter((s) => s.signal === 'SIGKILL')
    expect(kills.map((s) => s.pid).sort()).toEqual([4010, 4020])
    for (const kill of kills) expect(kill.at).toBeGreaterThanOrEqual(HANGUP_TO_KILL_MS)
    expect(sys.signals.some((s) => s.pid === 900 || s.pid === 901)).toBe(false)
  })

  it('posts killedAll only after the kill pass, and not later than needed', async () => {
    const sys = fakeSystem([
      { pid: 4000, session: 4000, start: 's4000', hup: 'exit' },
      { pid: 4010, session: 4000, start: 's4010', hup: 'exit' }
    ])
    h.signal = sys.signal
    const core = coreOver(sys.sweeper())
    core.spawn('a', 1)
    core.post({ type: 'killAll' })
    await vi.waitFor(() => expect(core.killedAll()).toBe(true))
    // Everything ended on the hang-up: the sweep does not sit out the 500 ms.
    expect(sys.signals.some((s) => s.signal === 'SIGKILL')).toBe(false)
    expect(sys.clock()).toBeLessThan(HANGUP_TO_KILL_MS)
  })

  it('a shell that exits while the cleanup is in transit is still swept', async () => {
    const sys = fakeSystem([
      { pid: 4000, session: 4000, start: 's4000', hup: 'exit' },
      { pid: 4010, session: 4000, start: 's4010', hup: 'ignore' }
    ])
    h.signal = sys.signal
    const core = coreOver(sys.sweeper())
    core.spawn('a', 1)
    // The shell ends on its own, and `exited` is not yet read by main when the quit list is frozen.
    sys.alive.delete(4000)
    h.spawned[0]!.exit({ exitCode: 0 })
    core.post({ type: 'killAll', entries: [{ pid: 4000, start: 's4000' }] })

    await vi.waitFor(() => expect(core.killedAll()).toBe(true))
    expect(sys.pidsAlive()).toEqual([])
    expect(sys.signals.filter((s) => s.pid === 4010).map((s) => s.signal)).toEqual([
      'SIGHUP',
      'SIGKILL'
    ])
  })
})

describe('what a sweep may and may not touch', () => {
  const HOST_SESSION = 900

  it('a shell that has not called setsid never exposes the session of the host', async () => {
    const sys = fakeSystem([
      { pid: 900, session: HOST_SESSION, start: 's900', hup: 'ignore' }, // the host's session leader
      { pid: 901, session: HOST_SESSION, start: 's901', hup: 'ignore' }, // main
      { pid: 902, session: HOST_SESSION, start: 's902', hup: 'ignore' }, // the host
      // The shell forked but has not called setsid: it still shows the host's session.
      { pid: 4000, session: HOST_SESSION, start: 's4000', hup: 'ignore' }
    ])
    // By the SIGKILL pass it has become a leader and started a job.
    sys.onTime((clock) => {
      if (clock < 250 || !sys.alive.has(4000) || sys.alive.has(4010)) return
      sys.alive.get(4000)!.session = 4000
      sys.alive.set(4010, { pid: 4010, session: 4000, start: 's4010', hup: 'ignore' })
    })
    await sys.sweeper().sweep([{ pid: 4000, start: 's4000' }])

    expect(sys.signals.filter((s) => [900, 901, 902].includes(s.pid))).toEqual([])
    expect(sys.signals.filter((s) => s.pid === 4000).map((s) => s.signal)).toEqual([
      'SIGHUP',
      'SIGKILL'
    ])
    // Looked for again at the kill pass: the session it has become is swept too.
    expect(sys.signals.filter((s) => s.pid === 4010).map((s) => s.signal)).toEqual(['SIGKILL'])
    expect(sys.pidsAlive()).toEqual([900, 901, 902])
  })

  it('a pid that now names another process is skipped whole', async () => {
    const sys = fakeSystem([
      { pid: 4000, session: 4000, start: 'reused', hup: 'exit' },
      { pid: 4010, session: 4000, start: 's4010', hup: 'exit' }
    ])
    await sys.sweeper().sweep([{ pid: 4000, start: 'the-shell' }])
    expect(sys.signals).toEqual([])
  })

  it('never signals init, the sweeper itself, or a pid of no process', async () => {
    const sys = fakeSystem([{ pid: 1, session: 1, start: 's1', hup: 'ignore' }])
    await sys
      .sweeper()
      .sweep([{ pid: 1, start: 's1' }, { pid: process.pid }, { pid: 5555, start: 'gone' }])
    expect(sys.signals.filter((s) => s.pid === 1 || s.pid === process.pid)).toEqual([])
  })

  it('on macOS a PTY is its controlling tty, found before the first signal', async () => {
    const sys = fakeSystem(
      [
        { pid: 4000, session: 0, start: 's4000', tty: 'ttys005', hup: 'exit' },
        { pid: 4010, session: 0, start: 's4010', tty: 'ttys005', hup: 'ignore' }, // another group
        { pid: 4500, session: 0, start: 's4500', tty: 'ttys006', hup: 'ignore' }, // another PTY
        { pid: 4600, session: 0, start: 's4600', tty: '??', hup: 'ignore' } // gave up its tty
      ],
      'darwin'
    )
    await sys.sweeper().sweep([{ pid: 4000, start: 's4000' }])
    expect(sys.pidsAlive()).toEqual([4500, 4600])
  })

  it('on Windows the process tree is ended first, then the PTY, within 1 s', async () => {
    const order: string[] = []
    const sys = fakeSystem([], 'win32')
    h.signal = (pid) => void order.push(`pty-kill ${pid}`)
    const taskkill = vi.fn(async (pid: number) => {
      order.push(`taskkill ${pid}`)
      if (pid === 4001) await new Promise(() => {}) // never answers
    })
    const core = coreOver(sys.sweeper({ taskkill }), 'win32')
    core.spawn('a', 1)
    core.spawn('b', 2)
    core.post({ type: 'killAll' })
    await vi.waitFor(() => expect(core.killedAll()).toBe(true))
    expect(order).toEqual(['taskkill 4000', 'taskkill 4001', 'pty-kill 4000', 'pty-kill 4001'])
  })
})

describe("main's fallback when the host does not answer", () => {
  it('a shell that exits on the hangup is still swept by the quit fallback', async () => {
    vi.useFakeTimers()
    const sys = fakeSystem([
      { pid: 4000, session: 4000, start: 's4000', hup: 'exit' },
      { pid: 4010, session: 4000, start: 's4010', hup: 'ignore' }
    ])
    const killHost = vi.fn(async () => {})
    const cleanup = createHostCleanup({
      begin: () => ({
        entries: () => [{ pid: 4000, start: 's4000' }],
        killedAll: new Promise<void>(() => {}) // the host never answers
      }),
      killHost,
      sweep: (entries) => sys.sweeper().sweep(entries)
    })
    const done = cleanup()
    await vi.advanceTimersByTimeAsync(1_999)
    expect(killHost).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(killHost).toHaveBeenCalledTimes(1)
    await done
    // The shell went on the hang-up; the job in its session was found by the frozen list.
    expect(sys.pidsAlive()).toEqual([])
    expect(sys.signals.filter((s) => s.pid === 4010).map((s) => s.signal)).toEqual([
      'SIGHUP',
      'SIGKILL'
    ])
  })

  it('runs no fallback when the host answers in time', async () => {
    vi.useFakeTimers()
    const killHost = vi.fn(async () => {})
    const sweep = vi.fn(async () => {})
    const cleanup = createHostCleanup({
      begin: () => ({ entries: () => [], killedAll: Promise.resolve() }),
      killHost,
      sweep
    })
    await cleanup()
    await vi.advanceTimersByTimeAsync(5_000)
    expect(killHost).not.toHaveBeenCalled()
    expect(sweep).not.toHaveBeenCalled()
  })
})

describe('the quit list main freezes', () => {
  function clientOver() {
    const sent: MainToHost[] = []
    let toClient: (message: ReturnType<typeof versioned<HostToMain>>) => void = () => {}
    const port: MainPort = {
      postMessage: (message) => void sent.push(message),
      onMessage: (listener) => {
        toClient = listener
      }
    }
    const client = createPtyHostClient(port)
    const answer = (message: HostToMain): void => toClient(versioned(message))
    const startTimes = (pids: readonly number[]): Map<number, string> =>
      new Map(pids.map((pid) => [pid, `s${pid}`]))
    return { client, sent, answer, startTimes }
  }

  it('a timed-out spawn that answered is in the quit list', () => {
    vi.useFakeTimers()
    const { client, sent, answer, startTimes } = clientOver()
    client.spawn('sh', [], { ptyId: 'late' })
    client.spawn('sh', [], { ptyId: 'live' })
    answer({ type: 'spawned', id: 'live', incarnation: 2, pid: 4001 })
    vi.advanceTimersByTime(SPAWN_TIMEOUT_MS)
    // The host spawned it after all, past the timeout; its exit has not been confirmed.
    answer({ type: 'spawned', id: 'late', incarnation: 1, pid: 4000 })

    const quit = client.beginQuit(startTimes)
    expect(quit.entries()).toEqual(
      expect.arrayContaining([
        { pid: 4000, start: 's4000' },
        { pid: 4001, start: 's4001' }
      ])
    )
    expect(sent.at(-1)).toMatchObject({ type: 'killAll', entries: quit.entries() })
  })

  it('no exit removes an entry, and a later spawned adds one', () => {
    const { client, sent, answer, startTimes } = clientOver()
    client.spawn('sh', [], { ptyId: 'a' })
    client.spawn('sh', [], { ptyId: 'posted' })
    answer({ type: 'spawned', id: 'a', incarnation: 1, pid: 4000 })

    const quit = client.beginQuit(startTimes)
    expect(quit.entries()).toEqual([{ pid: 4000, start: 's4000' }])
    // The shell ends on the hang-up; its entry stays, so its session is still swept.
    answer({ type: 'exited', id: 'a', incarnation: 1, exitCode: 0, livedMs: 5 })
    // A spawn already posted answers after the list was frozen.
    answer({ type: 'spawned', id: 'posted', incarnation: 2, pid: 4001 })
    expect(quit.entries()).toEqual([
      { pid: 4000, start: 's4000' },
      { pid: 4001, start: 's4001' }
    ])
    expect(sent.filter((m) => m.type === 'killAll')).toHaveLength(1)
  })

  it('settles killedAll when the host says it, and closes spawn admission for good', async () => {
    const { client, sent, answer, startTimes } = clientOver()
    const quit = client.beginQuit(startTimes)
    let settled = false
    void quit.killedAll.then(() => (settled = true))
    await Promise.resolve()
    expect(settled).toBe(false)
    answer({ type: 'killedAll' })
    await quit.killedAll
    expect(settled).toBe(true)

    // Nothing new starts once the quit began: the open fails at once and posts nothing.
    const before = sent.length
    const pty = client.spawn('sh', [], { ptyId: 'too-late' })
    await expect(pty.whenSpawned).rejects.toBeInstanceOf(PtyHostDownError)
    expect(sent).toHaveLength(before)
    expect(client.admissionClosed()).toBe(true)
  })
})

describe('killing the host that did not answer', () => {
  function fakeHost() {
    const listeners: ((message: ReturnType<typeof versioned<HostToMain>>) => void)[] = []
    let exited: (code: number) => void = () => {}
    const host: HostProcess = {
      postMessage: vi.fn(),
      onMessage: (l) => void listeners.push(l),
      onExit: (l) => {
        exited = l
      },
      kill: vi.fn(),
      drain: vi.fn(async () => {})
    }
    return {
      host,
      say: (m: HostToMain) => listeners.forEach((l) => l(versioned(m))),
      exit: (code: number) => exited(code)
    }
  }

  it('kills the process, waits for what was queued, and starts no other', async () => {
    const f = fakeHost()
    const fork = vi.fn<HostFork>(() => f.host)
    const sup = createPtyHostSupervisor({ livePtys: () => 1, hostGone: () => 0 })
    const heard: HostToMain[] = []
    sup.port.onMessage((m) => void heard.push(m))
    sup.start(fork)
    f.say({ type: 'ready' })

    const killing = sup.killHost(100)
    expect(f.host.kill).toHaveBeenCalledTimes(1)
    // A `spawned` main had not read yet still reaches the client until the port is drained.
    f.say({ type: 'spawned', id: 'a', incarnation: 1, pid: 4000 })
    f.exit(0)
    await killing
    expect(f.host.drain).toHaveBeenCalledWith(100)
    expect(heard.map((m) => m.type)).toEqual(['spawned'])
    expect(fork).toHaveBeenCalledTimes(1)
  })
})

describe('a host that outlives main', () => {
  it('a host that outlives main exits within 2 s', () => {
    vi.useFakeTimers()
    let ppid = 500
    const exit = vi.fn()
    const killAll = vi.fn()
    watchMain({
      mainPid: 500,
      platform: 'linux',
      ppid: () => ppid,
      kill: () => true,
      host: () => ({ killAll }),
      exit
    })
    vi.advanceTimersByTime(5_000)
    expect(exit).not.toHaveBeenCalled()

    ppid = 1 // main is gone: the host is adopted by init
    vi.advanceTimersByTime(2_000)
    expect(exit).toHaveBeenCalledWith(0)
    expect(killAll).toHaveBeenCalledTimes(1)
    expect(PARENT_CHECK_MS).toBeLessThanOrEqual(1_000)
  })

  it('asks Windows whether main still exists, since ppid is not updated there', () => {
    vi.useFakeTimers()
    const exit = vi.fn()
    let alive = true
    watchMain({
      mainPid: 500,
      platform: 'win32',
      ppid: () => 500,
      kill: () => {
        if (!alive) throw Object.assign(new Error('no such process'), { code: 'ESRCH' })
        return true
      },
      host: () => undefined,
      exit
    })
    vi.advanceTimersByTime(2_000)
    expect(exit).not.toHaveBeenCalled()
    alive = false
    vi.advanceTimersByTime(PARENT_CHECK_MS)
    expect(exit).toHaveBeenCalledWith(0)
  })
})

describe('the shutdown settles within its deadline', () => {
  function deps(overrides: Partial<Parameters<typeof createShutdown>[0]> = {}) {
    const log: string[] = []
    const base: Parameters<typeof createShutdown>[0] = {
      closeAdmission: () => void log.push('admission'),
      workingSessions: () => (log.push('working'), ['s-1']),
      cleanupHost: async () => void log.push('cleanup'),
      steps: [
        async (working) => void log.push(`snapshot ${working.join(',')}`),
        async () => void log.push('layouts'),
        () => void log.push('services')
      ],
      ...overrides
    }
    return { log, base }
  }

  it('closes admission, reads the working sessions and posts the host cleanup before any other step', async () => {
    vi.useFakeTimers()
    const { log, base } = deps()
    const result = await createShutdown(base).shutdown()
    expect(log.slice(0, 3)).toEqual(['admission', 'working', 'cleanup'])
    expect(log.slice(3)).toEqual(['snapshot s-1', 'layouts', 'services'])
    expect(result).toEqual({ complete: true })
  })

  it('a write that never ends does not delay the quit past the deadline', async () => {
    vi.useFakeTimers()
    const { log, base } = deps({
      steps: [
        () => new Promise<void>(() => {}), // a write that never ends
        async () => void log.push('layouts'), // started with it, waits for nothing
        () => {
          throw new Error('a service that fails to close')
        }
      ]
    })
    const shutdown = createShutdown(base)
    let result: { complete: boolean } | undefined
    void shutdown.shutdown().then((r) => (result = r))
    await vi.advanceTimersByTimeAsync(2_999)
    expect(result).toBeUndefined()
    await vi.advanceTimersByTimeAsync(1)
    expect(result).toEqual({ complete: false })
    expect(log).toContain('layouts')
  })

  it('never rejects, and answers every caller with the one promise', async () => {
    vi.useFakeTimers()
    const { base } = deps({
      cleanupHost: async () => {
        throw new Error('the host went away')
      }
    })
    const shutdown = createShutdown(base)
    const first = shutdown.shutdown()
    expect(shutdown.shutdown()).toBe(first)
    await expect(first).resolves.toEqual({ complete: true })
    expect(shutdown.settled()).toBe(true)
  })
})

describe('the quit flow around the shutdown', () => {
  function flow(platform: NodeJS.Platform = 'linux', complete = true) {
    const calls: string[] = []
    const shutdown = vi.fn(async () => {
      calls.push('shutdown')
      return { complete }
    })
    const quit = vi.fn(() => void calls.push('quit'))
    const exit = vi.fn((code: number) => void calls.push(`exit ${code}`))
    const f = createQuitFlow({ shutdown, quit, exit, platform })
    const event = () => ({ preventDefault: vi.fn() })
    return { f, calls, shutdown, quit, exit, event }
  }

  it('cancels the quit at once, runs the shutdown once, then lets the next quit through', async () => {
    vi.useFakeTimers()
    const { f, calls, shutdown, quit, event } = flow()
    const first = event()
    f.beforeQuit(first)
    expect(first.preventDefault).toHaveBeenCalledTimes(1)
    const second = event()
    f.beforeQuit(second) // another quit event while it runs
    expect(second.preventDefault).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(0)
    expect(shutdown).toHaveBeenCalledTimes(1)
    expect(quit).toHaveBeenCalledTimes(1)
    expect(calls).toEqual(['shutdown', 'quit'])

    const through = event()
    f.beforeQuit(through)
    expect(through.preventDefault).not.toHaveBeenCalled()
  })

  it('exits at once when the deadline passed with work pending', async () => {
    vi.useFakeTimers()
    const { f, calls, quit, exit, event } = flow('linux', false)
    f.beforeQuit(event())
    await vi.advanceTimersByTimeAsync(0)
    expect(calls).toEqual(['shutdown', 'exit 0'])
    expect(quit).not.toHaveBeenCalled()
    expect(exit).toHaveBeenCalledTimes(1)
  })

  it('a quit that Electron does not finish by the deadline is forced', async () => {
    vi.useFakeTimers()
    const { f, quit, exit, event } = flow()
    f.beforeQuit(event())
    await vi.advanceTimersByTimeAsync(100)
    expect(quit).toHaveBeenCalledTimes(1)
    // The windows are still closing: Electron has not exited at the 3 s mark of the interception.
    await vi.advanceTimersByTimeAsync(2_899)
    expect(exit).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(exit).toHaveBeenCalledWith(0)
  })

  it('closing the last window runs the shutdown before the window unloads', async () => {
    vi.useFakeTimers()
    for (const platform of ['linux', 'win32'] as const) {
      const { f, calls, quit, event } = flow(platform)
      const close = event()
      f.windowClose(close)
      // The close is cancelled and becomes a quit, so every PTY is still live when it runs.
      expect(close.preventDefault).toHaveBeenCalledTimes(1)
      expect(quit).toHaveBeenCalledTimes(1)
      expect(calls).toEqual(['quit'])
      // That quit comes back through before-quit, and once the shutdown is over a close passes.
      f.beforeQuit(event())
      await vi.advanceTimersByTimeAsync(0)
      const after = event()
      f.windowClose(after)
      expect(after.preventDefault).not.toHaveBeenCalled()
    }
  })

  it('leaves the close of a window on macOS alone: it is not a quit there', () => {
    const { f, quit, event } = flow('darwin')
    const close = event()
    f.windowClose(close)
    expect(close.preventDefault).not.toHaveBeenCalled()
    expect(quit).not.toHaveBeenCalled()
  })

  it('an update that fails to install still quits', async () => {
    vi.useFakeTimers()
    const { f, calls, quit, exit } = flow()
    // `quitAndInstall` returns without quitting when the install fails.
    const quitAndInstall = vi.fn(() => void calls.push('quitAndInstall'))
    await f.installUpdate(quitAndInstall)
    expect(calls).toEqual(['shutdown', 'quitAndInstall', 'quit'])
    // The exit timer is armed after the install returned, so the install was not cut.
    await vi.advanceTimersByTimeAsync(3_000)
    expect(exit).toHaveBeenCalledWith(0)
    expect(quit).toHaveBeenCalledTimes(1)
  })

  it('quits when quitAndInstall throws', async () => {
    vi.useFakeTimers()
    const { f, quit } = flow()
    await f.installUpdate(() => {
      throw new Error('no update staged')
    })
    expect(quit).toHaveBeenCalledTimes(1)
  })
})
