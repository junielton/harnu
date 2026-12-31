/**
 * The PTY host in its own process (spec 2026-12-09 typing path, S-3b-1; AC-11, AC-13, AC-15):
 * how main starts it, what it does when the host ends, is silent or falls behind, and how the host
 * notices that main is gone. The process itself is a fake: a fork the test answers by hand.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { promises as fs } from 'node:fs'
import * as path from 'node:path'
import { realTmpdir } from './helpers/tmp'

// The app tests load `pty.ts` and all it imports again: the 5 s default is too short on a loaded machine.
vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 })

const h = vi.hoisted(() => ({
  userDataDir: '',
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
  listeners: new Map<string, (...args: unknown[]) => void>(),
  /** One fake per process node-pty was asked for, in order, whichever host asked. */
  /** Native notifications shown, each with its click handler. */
  shown: [] as Array<{ title: string; click(): void }>,
  spawned: [] as Array<{
    kill: ReturnType<typeof import('vitest').vi.fn>
    print(data: string): void
    exit(evt: { exitCode: number; signal?: number }): void
  }>
}))

vi.mock('electron', () => ({
  app: {
    isPackaged: false,
    getPath: (): string => h.userDataDir,
    getAppPath: (): string => h.userDataDir
  },
  dialog: {},
  shell: {},
  BrowserWindow: class {},
  Notification: class {
    static isSupported = (): boolean => true
    title: string
    click: () => void = () => {}
    constructor(options: { title: string }) {
      this.title = options.title
    }
    on(_event: string, fn: () => void): void {
      this.click = fn
    }
    show(): void {
      h.shown.push(this)
    }
  },
  ipcMain: {
    handle: (channel: string, fn: (...args: unknown[]) => unknown): void => {
      h.handlers.set(channel, fn)
    },
    on: (channel: string, fn: (...args: unknown[]) => void): void => {
      h.listeners.set(channel, fn)
    }
  }
}))

vi.mock('node-pty', async () => {
  const { vi: v } = await import('vitest')
  return {
    spawn: (): unknown => {
      const fake = {
        pid: 4000 + h.spawned.length,
        print: (_data: string): void => {},
        exit: (_evt: { exitCode: number; signal?: number }): void => {},
        onData: (fn: (data: string) => void): void => {
          fake.print = fn
        },
        onExit: (fn: (evt: { exitCode: number; signal?: number }) => void): void => {
          fake.exit = fn
        },
        write: (): void => {},
        resize: (): void => {},
        kill: v.fn(),
        pause: (): void => {},
        resume: (): void => {}
      }
      h.spawned.push(fake)
      return fake
    }
  }
})

// The environment probes around a spawn, as in `pty-session-ended-routing.test.ts`.
vi.mock('../src/main/claude-cli', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  resolveClaudePath: async (): Promise<string> => '/usr/bin/claude'
}))
vi.mock('../src/main/claude-config', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  resolveClaudeBootArgs: async (
    _cwd: string | undefined,
    base: string[]
  ): Promise<{ args: string[]; env: Record<string, string> }> => ({ args: [...base], env: {} }),
  getResolvedConfig: async (): Promise<Record<string, unknown>> => ({})
}))
vi.mock('../src/main/user-projects', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getUserProjectAutoOrganize: async (): Promise<boolean> => false,
  getUserProjectOrchestratorDefault: async (): Promise<boolean> => false
}))
vi.mock('../src/main/orchestrator-guard', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  isArmed: async (): Promise<boolean> => false,
  arm: async (): Promise<void> => {},
  shouldArmAtSpawn: (): boolean => false
}))
vi.mock('../src/main/extensions/extensions-loader', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  resolveModeContract: async (): Promise<string> => ''
}))
vi.mock('../src/main/appimage-env', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  loginPathOnce: async (): Promise<null> => null
}))

import { isMainGone, runPtyHost } from '../src/main/pty-host/entry'
import {
  createPtyHostNotices,
  ptyHostNotices,
  registerNotifications,
  type PtyHostEvent
} from '../src/main/notifications'
import { createPortPair } from '../src/main/pty-host/protocol'
import type { RoutedEvent } from '../src/main/adapter-router'

import {
  createPtyHostClient,
  type PtyHostClient,
  type PtyHostDownError
} from '../src/main/pty-host/client'
import {
  createPtyHostSupervisor,
  utilityHost,
  type HostProcess,
  type PtyHostSupervisor
} from '../src/main/pty-host/supervisor'
import {
  PTY_HOST_PROTOCOL_VERSION,
  versioned,
  type HostToMain,
  type MainToHost
} from '../src/main/pty-host/protocol'

/** One forked host, as the supervisor sees it. */
interface FakeHost extends HostProcess {
  posted: MainToHost[]
  say(message: HostToMain): void
  /** A message as it is, its version included. */
  sayRaw(message: object): void
  exit(code: number): void
  killed: boolean
}

function fakeHost(): FakeHost {
  let listener: (message: never) => void = () => {}
  let exited: (code: number) => void = () => {}
  const host: FakeHost = {
    posted: [],
    killed: false,
    postMessage: (message) => void host.posted.push(message),
    onMessage: (next) => {
      listener = next as never
    },
    onExit: (next) => {
      exited = next
    },
    kill: () => {
      host.killed = true
    },
    say: (message) => listener(versioned(message) as never),
    sayRaw: (message) => listener(message as never),
    exit: (code) => exited(code)
  }
  return host
}

const types = (host: FakeHost): string[] => host.posted.map((m) => m.type)

const spawnMessage = (incarnation: number): MainToHost => ({
  type: 'spawn',
  id: `p${incarnation}`,
  incarnation,
  file: 'sh',
  args: [],
  options: {}
})

beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(() => {
  vi.useRealTimers()
})

describe('starting the host', () => {
  function supervisor(): {
    hosts: FakeHost[]
    post: (message: MainToHost) => void
    heard: HostToMain[]
  } {
    const hosts: FakeHost[] = []
    const sup = createPtyHostSupervisor({ livePtys: () => 0, hostGone: () => 0 })
    const heard: HostToMain[] = []
    sup.port.onMessage((message) => heard.push(message))
    sup.start(() => {
      const host = fakeHost()
      hosts.push(host)
      return host
    })
    return { hosts, post: (message) => sup.port.postMessage(versioned(message)), heard }
  }

  it('queues everything until the host says it is ready, and keeps the order', () => {
    const { hosts, post } = supervisor()
    post(spawnMessage(1))
    post({ type: 'resize', id: 'p1', incarnation: 1, cols: 100, rows: 30 })
    expect(hosts).toHaveLength(1)
    expect(hosts[0].posted).toEqual([])
    hosts[0].say({ type: 'ready' })
    expect(types(hosts[0])).toEqual(['spawn', 'resize'])
    post({ type: 'kill', id: 'p1', incarnation: 1 })
    expect(types(hosts[0])).toEqual(['spawn', 'resize', 'kill'])
  })

  it('passes on what the host says, and keeps the control messages to itself', () => {
    const { hosts, heard } = supervisor()
    hosts[0].say({ type: 'ready' })
    hosts[0].say({ type: 'heartbeat', delayMs: 0 })
    hosts[0].say({ type: 'pong' })
    hosts[0].say({ type: 'spawned', id: 'p1', incarnation: 1, pid: 7 })
    expect(heard.map((m) => m.type)).toEqual(['spawned'])
  })

  it('main posts to the process handle once, to hand over the port', () => {
    const toProcess: { message: unknown; transfer: unknown[] | undefined }[] = []
    let spawned: () => void = () => {}
    const portPosted: unknown[] = []
    const port2 = { name: 'host end' }
    const host = utilityHost(
      {
        postMessage: (message, transfer) => void toProcess.push({ message, transfer }),
        on: (event, listener) => {
          if (event === 'spawn') spawned = listener as () => void
        },
        kill: () => true
      },
      {
        port1: {
          postMessage: (message) => void portPosted.push(message),
          on: () => {},
          start: () => {}
        },
        port2
      }
    )
    host.postMessage(versioned(spawnMessage(1)))
    expect(toProcess).toEqual([])
    spawned()
    host.postMessage(versioned(spawnMessage(2)))
    host.postMessage(versioned({ type: 'ping' }))
    expect(toProcess).toEqual([{ message: versioned({ type: 'port' }), transfer: [port2] }])
    expect(portPosted).toHaveLength(3)
  })
})

describe('inside the host process', () => {
  function run(delays: number[] = []): { sent: HostToMain[]; post: (m: MainToHost) => void } {
    const sent: HostToMain[] = []
    let receive: (message: never) => void = () => {}
    runPtyHost(
      {
        postMessage: (message) => void sent.push(message),
        onMessage: (listener) => {
          receive = listener as never
        }
      },
      { loopDelayMs: () => delays.shift() ?? 0 }
    )
    return { sent, post: (message) => receive(versioned(message) as never) }
  }

  it('says it is ready first, then beats once a second with its loop delay', () => {
    const { sent, post } = run([0, 120])
    expect(sent.map((m) => m.type)).toEqual(['ready'])
    vi.advanceTimersByTime(2000)
    expect(sent.slice(1)).toEqual([
      versioned({ type: 'heartbeat', delayMs: 0 }),
      versioned({ type: 'heartbeat', delayMs: 120 })
    ])
    post({ type: 'ping' })
    expect(sent.at(-1)).toEqual(versioned({ type: 'pong' }))
  })

  it('knows main is gone by a changed parent id, and on Windows by a dead pid', () => {
    const alive = (): void => {}
    const dead = (): never => {
      throw Object.assign(new Error('kill ESRCH'), { code: 'ESRCH' })
    }
    // A dead parent reparents its child, so a pid reused by another process cannot fake it.
    for (const platform of ['linux', 'darwin'] as const) {
      expect(isMainGone(500, { platform, ppid: 500, kill: dead })).toBe(false)
      expect(isMainGone(500, { platform, ppid: 1, kill: alive })).toBe(true)
    }
    // Windows does not update `ppid`.
    expect(isMainGone(500, { platform: 'win32', ppid: 500, kill: dead })).toBe(true)
    expect(isMainGone(500, { platform: 'win32', ppid: 1, kill: alive })).toBe(false)
    // A process main may not signal is still there.
    const denied = (): never => {
      throw Object.assign(new Error('kill EPERM'), { code: 'EPERM' })
    }
    expect(isMainGone(500, { platform: 'win32', ppid: 500, kill: denied })).toBe(false)
  })
})

/** A supervisor and the client on it, over fake hosts the test answers by hand. */
function rig(): {
  client: PtyHostClient
  sup: PtyHostSupervisor
  hosts: FakeHost[]
  notices: [string, number][]
  resolved: string[]
  stalls: number[]
  /** Main's clock runs this far ahead of the timers: main itself was stalled. */
  clock: { skew: number }
  /** Set to make the next fork throw. */
  forks: { fail: boolean }
} {
  const hosts: FakeHost[] = []
  const notices: [string, number][] = []
  const resolved: string[] = []
  const stalls: number[] = []
  const clock = { skew: 0 }
  const forks = { fail: false }
  const sup: PtyHostSupervisor = createPtyHostSupervisor({
    livePtys: () => client.livePtys(),
    hostGone: () => client.hostGone()
  })
  const client: PtyHostClient = createPtyHostClient(sup.port)
  sup.start(
    () => {
      if (forks.fail) {
        forks.fail = false
        hosts.push(fakeHost())
        throw new Error('utility process could not be started')
      }
      const host = fakeHost()
      hosts.push(host)
      return host
    },
    {
      notice: (type, count) => void notices.push([type, count]),
      resolved: (type) => void resolved.push(type),
      stall: (ms) => void stalls.push(ms),
      now: () => Date.now() + clock.skew
    }
  )
  return { client, sup, hosts, notices, resolved, stalls, clock, forks }
}

const last = <T>(list: T[]): T => list[list.length - 1]

/** A spawn the newest host has answered, its handlers attached and writing to `log`. */
function running(
  r: ReturnType<typeof rig>,
  id: string
): { pty: ReturnType<PtyHostClient['spawn']>; log: unknown[]; incarnation: number } {
  const pty = r.client.spawn('sh', [], { ptyId: id })
  const log: unknown[] = []
  pty.onData((data) => log.push(data))
  pty.onExit((evt) => log.push(evt))
  const sent = last(r.hosts[r.hosts.length - 1].posted.filter((m) => m.type === 'spawn'))
  const incarnation = (sent as { incarnation: number }).incarnation
  last(r.hosts).say({ type: 'spawned', id, incarnation, pid: 900 + incarnation })
  pty.start()
  return { pty, log, incarnation }
}

/** Why `promise` rejected, or `'resolved'`, or `'waiting'`. */
async function outcome(promise: Promise<unknown>): Promise<string> {
  let state = 'waiting'
  promise.then(
    () => (state = 'resolved'),
    (err: Error) => (state = `${err.constructor.name}: ${err.message}`)
  )
  await vi.advanceTimersByTimeAsync(0)
  return state
}

const RESTART = { exitCode: -1, livedMs: 0, hostRestart: true }

describe('a host that ends or never comes up', () => {
  it('ends every PTY it held, rejects what it had not answered and starts another', async () => {
    const r = rig()
    r.hosts[0].say({ type: 'ready' })
    const a = running(r, 'a')
    const b = running(r, 'b')
    const pending = r.client.spawn('sh', [], { ptyId: 'c' })
    let flushed = 0
    r.client.flush('a', () => flushed++)

    r.hosts[0].exit(139)

    expect(a.log).toEqual([RESTART])
    expect(b.log).toEqual([RESTART])
    expect(await outcome(pending.whenSpawned)).toBe('PtyHostGoneError: pty.hostDown')
    expect(flushed).toBe(1)
    expect(r.notices).toEqual([['restarted', 2]])
    expect(r.hosts).toHaveLength(2)
    // The new host gets nothing meant for the old one, and what comes next waits for its ready.
    const next = r.client.spawn('sh', [], { ptyId: 'd' })
    expect(r.hosts[1].posted).toEqual([])
    r.hosts[1].say({ type: 'ready' })
    expect(types(r.hosts[1]).filter((t) => t === 'spawn')).toHaveLength(1)
    expect(await outcome(next.whenSpawned)).toBe('waiting')
    // The old process speaks too late to be heard.
    r.hosts[0].say({
      type: 'data',
      id: 'a',
      incarnation: a.incarnation,
      data: 'x',
      seq: 1,
      fast: false
    })
    expect(a.log).toEqual([RESTART])
  })

  it('stays down after a fourth failure in a minute, and says so', async () => {
    const r = rig()
    for (let i = 0; i < 3; i++) {
      last(r.hosts).say({ type: 'ready' })
      vi.advanceTimersByTime(1000)
      last(r.hosts).exit(1)
    }
    expect(r.hosts).toHaveLength(4)
    expect(r.sup.isDown()).toBe(false)
    last(r.hosts).exit(1)
    expect(r.hosts).toHaveLength(4)
    expect(r.sup.isDown()).toBe(true)
    expect(r.notices).toContainEqual(['down', 0])
    const refused = r.client.spawn('sh', [], { ptyId: 'x' })
    expect(await outcome(refused.whenSpawned)).toBe('PtyHostDownError: pty.hostDown')
    let flushed = 0
    r.client.flush('x', () => flushed++)
    expect(flushed).toBe(1)
  })

  /** Down, by four failures a second apart, the first at t = 0. */
  function down(): ReturnType<typeof rig> {
    const r = rig()
    for (let i = 0; i < 4; i++) {
      last(r.hosts).exit(1)
      if (i < 3) vi.advanceTimersByTime(1000)
    }
    expect(r.sup.isDown()).toBe(true)
    return r
  }

  it('tries one restart at the next open once a minute has passed, and recovers', async () => {
    const r = down()
    // An open while it is down changes nothing.
    r.client.spawn('sh', [], { ptyId: 'early' })
    expect(r.hosts).toHaveLength(4)
    expect(r.sup.isDown()).toBe(true)
    // Sixty seconds after the first failure, not the last.
    vi.advanceTimersByTime(57_000)
    expect(r.sup.isDown()).toBe(false)
    expect(r.hosts).toHaveLength(4)
    const first = r.client.spawn('sh', [], { ptyId: 'one' })
    const second = r.client.spawn('sh', [], { ptyId: 'two' })
    expect(r.hosts).toHaveLength(5)
    expect(await outcome(first.whenSpawned)).toBe('waiting')
    last(r.hosts).say({ type: 'ready' })
    expect(types(last(r.hosts)).filter((t) => t === 'spawn')).toHaveLength(2)
    expect(await outcome(second.whenSpawned)).toBe('waiting')
    expect(r.resolved).toEqual(['down'])
  })

  it('stays down a minute from a recovery that failed', async () => {
    const r = down()
    vi.advanceTimersByTime(57_000)
    const attempt = r.client.spawn('sh', [], { ptyId: 'one' })
    vi.advanceTimersByTime(5000)
    last(r.hosts).exit(1)
    expect(await outcome(attempt.whenSpawned)).toBe('PtyHostGoneError: pty.hostDown')
    expect(r.hosts).toHaveLength(5)
    expect(r.sup.isDown()).toBe(true)
    // A minute from the attempt, five seconds of which have passed.
    vi.advanceTimersByTime(54_000)
    expect(r.sup.isDown()).toBe(true)
    vi.advanceTimersByTime(1000)
    expect(r.sup.isDown()).toBe(false)
  })

  it('gives a host that is not ready in 10 s up, as one failure', async () => {
    const r = rig()
    const pending = r.client.spawn('sh', [], { ptyId: 'a' })
    let flushed = 0
    r.client.flush('a', () => flushed++)
    vi.advanceTimersByTime(9000)
    expect(r.hosts).toHaveLength(1)
    vi.advanceTimersByTime(2000)
    expect(r.hosts[0].killed).toBe(true)
    expect(r.hosts).toHaveLength(2)
    expect(await outcome(pending.whenSpawned)).toContain('pty.hostDown')
    expect(flushed).toBe(1)
  })

  it('counts a fork that throws and a host of another version as failures', () => {
    const r = rig()
    r.forks.fail = true
    r.hosts[0].exit(1)
    // The second start threw: it is failure number two, and a third host is started.
    expect(r.hosts).toHaveLength(3)
    last(r.hosts).sayRaw({ type: 'ready', v: 999 })
    expect(last(r.hosts.slice(0, -1)).killed).toBe(true)
    expect(r.hosts).toHaveLength(4)
    last(r.hosts).exit(1)
    expect(r.sup.isDown()).toBe(true)
  })

  it('starts nothing again once the app is shutting down', () => {
    const r = rig()
    r.hosts[0].say({ type: 'ready' })
    r.sup.stop()
    r.hosts[0].exit(0)
    expect(r.hosts).toHaveLength(1)
    expect(r.notices).toEqual([])
  })

  it('a flush on a silent host settles and a replay answers', () => {
    const r = rig()
    r.hosts[0].say({ type: 'ready' })
    running(r, 'a')
    let flushed = 0
    r.client.flush('a', () => flushed++)
    vi.advanceTimersByTime(1999)
    expect(flushed).toBe(0)
    vi.advanceTimersByTime(1)
    expect(flushed).toBe(1)
    const request = (last(r.hosts[0].posted) as { request: number }).request
    r.hosts[0].say({ type: 'flushed', id: 'a', request })
    expect(flushed).toBe(1)
  })

  it('a spawn that times out is killed hard and does not keep a silent host', async () => {
    const r = rig()
    r.hosts[0].say({ type: 'ready' })
    const pty = r.client.spawn('sh', [], { ptyId: 'a' })
    expect(r.client.livePtys()).toBe(1)
    // Beats keep the host from counting as silent while the spawn waits.
    for (let i = 0; i < 10; i++) {
      vi.advanceTimersByTime(1000)
      r.hosts[0].say({ type: 'heartbeat', delayMs: 0 })
    }
    expect(await outcome(pty.whenSpawned)).toBe('PtyHostDownError: pty.hostDown')
    expect(last(r.hosts[0].posted)).toEqual(
      versioned({ type: 'kill', id: 'a', incarnation: 1, escalate: true })
    )
    expect(r.client.livePtys()).toBe(0)
    vi.advanceTimersByTime(11_000)
    expect(r.hosts[0].killed).toBe(true)
  })
})

describe('a host that says nothing', () => {
  function ready(): ReturnType<typeof rig> {
    const r = rig()
    r.hosts[0].say({ type: 'ready' })
    return r
  }

  const pings = (host: FakeHost): number => types(host).filter((t) => t === 'ping').length

  it('silence keeps a host with live ptys and a main stall is not silence', () => {
    const live = ready()
    running(live, 'a')
    vi.advanceTimersByTime(4000)
    expect(pings(live.hosts[0])).toBe(0)
    vi.advanceTimersByTime(1000)
    expect(pings(live.hosts[0])).toBe(1)
    vi.advanceTimersByTime(4000)
    expect(live.notices).toEqual([])
    vi.advanceTimersByTime(1000)
    // Ten seconds with no message of any kind: kept, said once and recorded as the host's stall.
    expect(live.hosts[0].killed).toBe(false)
    expect(live.notices).toEqual([['silent', 0]])
    expect(live.stalls).toEqual([10_000])
    vi.advanceTimersByTime(60_000)
    expect(live.hosts).toHaveLength(1)
    expect(live.notices).toEqual([['silent', 0]])
    expect(pings(live.hosts[0])).toBe(1)

    // Main stalled for 6 s and then 15 s, with a host that answers: nothing comes of it.
    for (const stall of [6000, 15_000]) {
      const healthy = ready()
      running(healthy, 'a')
      healthy.clock.skew += stall
      vi.advanceTimersByTime(1000)
      expect(pings(healthy.hosts[0])).toBe(0)
      healthy.hosts[0].say({ type: 'heartbeat', delayMs: 0 })
      vi.advanceTimersByTime(1000)
      expect([healthy.notices, healthy.stalls, healthy.hosts[0].killed]).toEqual([[], [], false])
      healthy.sup.stop()
    }
  })

  it('is replaced when it owns no pty', () => {
    const r = ready()
    vi.advanceTimersByTime(9000)
    expect(r.hosts[0].killed).toBe(false)
    vi.advanceTimersByTime(1000)
    expect(r.hosts[0].killed).toBe(true)
    expect(r.hosts).toHaveLength(2)
    expect(r.notices).toEqual([])
  })

  it('counts a pty still being spawned as one it owns', () => {
    const r = ready()
    r.client.spawn('sh', [], { ptyId: 'a' })
    vi.advanceTimersByTime(9000)
    expect(r.hosts[0].killed).toBe(false)
  })

  it('is heard again: the silence is over, and a new one is said again', () => {
    const r = ready()
    running(r, 'a')
    vi.advanceTimersByTime(10_000)
    r.hosts[0].say({ type: 'pong' })
    expect(r.resolved).toEqual(['silent'])
    vi.advanceTimersByTime(10_000)
    expect(r.notices).toEqual([
      ['silent', 0],
      ['silent', 0]
    ])
  })

  it('a slow heartbeat is recorded as a pty host stall', () => {
    const r = ready()
    r.hosts[0].say({ type: 'heartbeat', delayMs: 49 })
    expect(r.stalls).toEqual([])
    r.hosts[0].say({ type: 'heartbeat', delayMs: 50 })
    r.hosts[0].say({ type: 'heartbeat', delayMs: 300 })
    expect(r.stalls).toEqual([50, 300])
  })
})

describe('a spawn given up on', () => {
  it.each([
    ['its exit', 'exited'],
    ['a late spawn error', 'spawned'],
    ['the loss of its host', 'lost']
  ])('is known to be gone at %s, and not before', async (_name, how) => {
    const r = rig()
    r.hosts[0].say({ type: 'ready' })
    const pty = r.client.spawn('sh', [], { ptyId: 'a' })
    let error: PtyHostDownError | undefined
    pty.whenSpawned.catch((err: PtyHostDownError) => (error = err))
    // The host is heard meanwhile: a mute one with no pty left would be replaced as silent.
    for (let i = 0; i < 10; i++) {
      await vi.advanceTimersByTimeAsync(1000)
      r.hosts[0].say({ type: 'heartbeat', delayMs: 0 })
    }
    expect(await outcome(error!.confirmed!)).toBe('waiting')
    // A late answer with a pid says it runs: the kill is what ends it.
    r.hosts[0].say({ type: 'spawned', id: 'a', incarnation: 1, pid: 5 })
    expect(await outcome(error!.confirmed!)).toBe('waiting')
    if (how === 'exited') {
      r.hosts[0].say({ type: 'exited', id: 'a', incarnation: 1, exitCode: 0, livedMs: 1 })
    } else if (how === 'spawned') {
      r.hosts[0].say({ type: 'spawned', id: 'a', incarnation: 1, error: 'no such file' })
    } else {
      r.hosts[0].exit(1)
    }
    expect(await outcome(error!.confirmed!)).toBe('resolved')
    expect(r.notices).toEqual([])
  })
})

describe('a new process and its listeners', () => {
  it('delivers nothing of it before start, then everything in order', () => {
    const r = rig()
    r.hosts[0].say({ type: 'ready' })
    const stream: string[] = []
    r.client.onOutput((_id, data) => stream.push(data))
    const pty = r.client.spawn('sh', [], { ptyId: 'a' })
    const log: unknown[] = []
    pty.onData((data) => log.push(data))
    pty.onExit((evt) => log.push(`exit:${evt.exitCode}`))
    r.hosts[0].say({ type: 'spawned', id: 'a', incarnation: 1, pid: 5 })
    r.hosts[0].say({ type: 'data', id: 'a', incarnation: 1, data: 'x', seq: 1, fast: false })
    r.hosts[0].say({ type: 'exited', id: 'a', incarnation: 1, exitCode: 2, livedMs: 1 })
    expect([log, stream]).toEqual([[], []])
    pty.start()
    expect([log, stream]).toEqual([['x', 'exit:2'], ['x']])
  })
})

describe('output across a respawn under one id', () => {
  it('drops late output of the old process and keeps what main injected for the new one', () => {
    const r = rig()
    r.hosts[0].say({ type: 'ready' })
    const stream: string[] = []
    r.client.onOutput((_id, data) => stream.push(data))
    r.client.spawn('sh', [], { ptyId: 'a' }).start()
    r.client.spawn('sh', [], { ptyId: 'a' }).start()
    r.hosts[0].say({ type: 'data', id: 'a', incarnation: 1, data: 'late', seq: 4, fast: false })
    r.hosts[0].say({
      type: 'data',
      id: 'a',
      incarnation: 1,
      data: 'notice',
      seq: 10,
      fast: false,
      injected: true
    })
    r.hosts[0].say({ type: 'data', id: 'a', incarnation: 2, data: 'new', seq: 13, fast: false })
    expect(stream).toEqual(['notice', 'new'])
  })
})

/** A host process made of the real core, in this thread, that the test can kill. */
function loopbackHost(
  /** Deliver each message in a later turn, as a utility process's channel does. */
  asynchronous = false
): HostProcess & {
  die(): void
  deaf: boolean
  lost: number
  /** Everything main posted to this host. */
  posted: Record<string, unknown>[]
  /** The host says `message` to main, as its core would. */
  say(message: Record<string, unknown>): void
} {
  const pair = createPortPair(asynchronous ? (deliver) => void setImmediate(deliver) : undefined)
  let alive = true
  let exited: (code: number) => void = () => {}
  const host = {
    /** While on, what main posts is lost on the way, so it stays unanswered. */
    deaf: false,
    lost: 0,
    posted: [] as Record<string, unknown>[],
    say: (message: Record<string, unknown>) => pair.host.postMessage(message as never),
    postMessage: (message: Parameters<HostProcess['postMessage']>[0], transfer?: unknown[]) => {
      host.posted.push(message as unknown as Record<string, unknown>)
      if (host.deaf) host.lost++
      else if (alive) pair.main.postMessage(message, transfer as never)
    },
    onMessage(listener: Parameters<HostProcess['onMessage']>[0]) {
      pair.main.onMessage((message) => {
        if (alive) listener(message)
      })
      runPtyHost(pair.host, { loopDelayMs: () => 0 })
    },
    onExit: (listener: (code: number) => void) => {
      exited = listener
    },
    kill: () => {
      alive = false
    },
    die() {
      alive = false
      exited(139)
    }
  }
  return host
}

describe('the app when its host is lost', () => {
  /** The app of the test that runs, stopped after it: one that timed out does not reach its own stop. */
  let started: ReturnType<typeof startApp> | undefined
  const app = (asynchronous = false): ReturnType<typeof startApp> =>
    (started = startApp(asynchronous))

  /** `pty.ts` with the switch on, over loopback hosts. */
  async function startApp(asynchronous = false): Promise<{
    pty: typeof import('../src/main/pty')
    hosts: ReturnType<typeof loopbackHost>[]
    sent: { channel: string; payload: Record<string, unknown> }[]
    routed: RoutedEvent[]
    notices: [string, number][]
    cwd: string
    stop(): void
  }> {
    vi.useRealTimers()
    vi.stubEnv('HARNU_PTY_HOST', '1')
    vi.resetModules()
    h.userDataDir = await fs.mkdtemp(path.join(realTmpdir(), 'harnu-host-lost-ud-'))
    const cwd = await fs.mkdtemp(path.join(realTmpdir(), 'harnu-host-lost-cwd-'))
    const pty = await import('../src/main/pty')
    const client = await import('../src/main/pty-host/client')
    const router = await import('../src/main/adapter-router')
    const routed: RoutedEvent[] = []
    router.addRouterSink((event) => routed.push(event))
    const hosts: ReturnType<typeof loopbackHost>[] = []
    const notices: [string, number][] = []
    client.startPtyHost({
      fork: () => {
        const host = loopbackHost(asynchronous)
        hosts.push(host)
        return host
      },
      notice: (type, count) => void notices.push([type, count])
    })
    const sent: { channel: string; payload: Record<string, unknown> }[] = []
    pty.registerPtyHandlers(
      () =>
        ({
          webContents: {
            send: (channel: string, payload: Record<string, unknown>): void => {
              sent.push({ channel, payload })
            }
          }
        }) as never
    )
    return {
      pty,
      hosts,
      sent,
      routed,
      notices,
      cwd,
      stop: () => {
        client.stopPtyHost()
        pty.stopHibernationSweep()
      }
    }
  }

  afterEach(async () => {
    const a = await started?.catch(() => undefined)
    started = undefined
    a?.stop()
    vi.unstubAllEnvs()
    h.spawned.length = 0
    h.handlers.clear()
    h.listeners.clear()
  })

  const CLAUDE = '33333333-3333-4333-8333-333333333333'

  type App = Awaited<ReturnType<typeof app>>

  const create = (a: App, opts: Record<string, unknown>): Promise<string> =>
    h.handlers.get('pty:create')!(
      {},
      { cwd: a.cwd, cols: 80, rows: 24, ...opts }
    ) as Promise<string>

  const claude = (a: App): Promise<string> =>
    create(a, { kind: 'claude-resume', claudeSessionId: CLAUDE, sessionKey: CLAUDE })

  const exits = (a: App): Record<string, unknown>[] =>
    a.sent.filter((s) => s.channel === 'pty:exit').map((s) => s.payload)

  const endings = (a: App): string[] =>
    a.routed.flatMap((r) =>
      r.event.type === 'session.ended' && r.event.ref.harnuSessionId === CLAUDE
        ? [(r.event as unknown as { reason: string }).reason]
        : []
    )

  const restartExit = (id: string): Record<string, unknown> => ({
    id,
    exitCode: -1,
    signal: undefined,
    reason: 'natural',
    // Nothing of a lost host's PTY was applied, or the offset that was.
    seq: 0,
    hostRestart: true
  })

  it('a restart ends every pty through the exit path', async () => {
    const a = await app()
    const session = await claude(a)
    const shell = await create(a, { kind: 'shell', cmd: '/bin/sh' })
    const agent = await a.pty.createTerminalPty({
      terminalId: 'h-agent',
      folder: a.cwd,
      ownerSessionId: null
    })
    const { terminalRegistry } = await import('../src/main/terminal-registry')

    a.hosts[0].die()

    expect(exits(a)).toEqual([restartExit(session), restartExit(shell), restartExit(agent)])
    expect(endings(a)).toEqual(['natural'])
    expect(a.notices).toEqual([['restarted', 3]])
    // The tombstone keeps the mark for a pane mounted later, with no exit code of its own.
    expect(terminalRegistry.get('h-agent')).toMatchObject({
      state: 'exited',
      exit: { code: null, reason: 'natural', hostRestart: true }
    })
    // Nothing was spawned again for them, and the new host takes the next open.
    expect(h.spawned).toHaveLength(3)
    expect(a.hosts).toHaveLength(2)
    await create(a, { kind: 'shell', cmd: '/bin/sh' })
    expect(h.spawned).toHaveLength(4)
    a.stop()
  })

  it('a note of the host reaches the registry and the pty record through pty.ts', async () => {
    const a = await app()
    const agent = await a.pty.createTerminalPty({
      terminalId: 'h-note',
      folder: a.cwd,
      ownerSessionId: null
    })
    const { terminalRegistry } = await import('../src/main/terminal-registry')
    const spawn = a.hosts[0].posted.find((m) => m.type === 'spawn' && m.id === agent)
    const incarnation = spawn?.incarnation as number
    expect(incarnation).toBeGreaterThan(0)

    // The window typed on the data port: the host says when it accepted the write. Main keeps THAT time,
    // not the time it heard about it.
    const at = Date.now() - 60_000
    a.hosts[0].say({
      v: PTY_HOST_PROTOCOL_VERSION,
      type: 'wrote',
      id: agent,
      incarnation,
      data: 'ls\r',
      operator: true,
      at,
      count: 1
    })
    await settled()
    expect(terminalRegistry.get('h-note')).toMatchObject({ lastOperatorWriteAt: at })

    // A resize asked on the port is recorded at once, clamped to one cell at least.
    a.hosts[0].say({
      v: PTY_HOST_PROTOCOL_VERSION,
      type: 'resizeRequested',
      id: agent,
      incarnation,
      cols: 0,
      rows: 31
    })
    await settled()
    expect(terminalRegistry.get('h-note')).toMatchObject({ size: { cols: 1, rows: 31 } })

    // A note of a process that is no longer the id's current one is of no use.
    a.hosts[0].say({
      v: 3,
      type: 'resizeRequested',
      id: agent,
      incarnation: incarnation + 100,
      cols: 90,
      rows: 20
    })
    await settled()
    expect(terminalRegistry.get('h-note')).toMatchObject({ size: { cols: 1, rows: 31 } })
    a.stop()
  })

  it('main relays pty:data over ipc until the link is active and not after', async () => {
    vi.stubEnv('HARNU_PTY_PORT', '1')
    const a = await app()
    const { registerPtyLink } = await import('../src/main/pty-link')
    const { onLink, hostLink, isPtyHostReady } = await import('../src/main/pty-host/client')
    const { createPortPair, PTY_HOST_PROTOCOL_VERSION } =
      await import('../src/main/pty-host/protocol')
    const windowEnds: ReturnType<typeof createPortPair>['main'][] = []
    const handlers = new Map<string, (event: unknown, payload: unknown) => void>()
    const toPage: { channel: string; payload: unknown }[] = []
    const link = registerPtyLink({
      ipcMain: { on: (channel, listener) => void handlers.set(channel, listener) },
      MessageChannelMain: class {
        port1: unknown
        port2: unknown
        constructor() {
          const pair = createPortPair()
          windowEnds.push(pair.main)
          this.port1 = pair.host
          this.port2 = {}
        }
      } as never,
      getWindow: () =>
        ({
          isDestroyed: () => false,
          webContents: {
            send: (channel: string, payload: unknown) => void toPage.push({ channel, payload }),
            postMessage: (channel: string, payload: unknown) =>
              void toPage.push({ channel, payload })
          }
        }) as never,
      host: { ...hostLink, onLink },
      isHostReady: isPtyHostReady,
      clearRendererPauses: () => {}
    })
    const id = await a.pty.createTerminalPty({
      terminalId: 'h-relay',
      folder: a.cwd,
      ownerSessionId: null
    })
    const proc = h.spawned[0]
    const dataOf = (): string[] =>
      a.sent.filter((s) => s.channel === 'pty:data').map((s) => s.payload.data as string)

    // No link yet: everything goes through main.
    proc.print('before ')
    await settled()
    expect(dataOf()).toEqual(['before '])

    // The page cuts over and the host activates the link: from now on the host sends output itself.
    link.documentLoaded()
    await settled()
    // The page says hello on its end of the port, the host welcomes it, and the page cuts over.
    windowEnds[0]!.postMessage({
      v: PTY_HOST_PROTOCOL_VERSION,
      type: 'hello',
      link: link.currentLink()
    } as never)
    await settled()
    handlers.get('pty:cutover')!({}, { link: link.currentLink(), paused: [] })
    await settled()
    expect(toPage.some((m) => m.channel === 'pty:linkActive')).toBe(true)
    expect(link.relaysData()).toBe(false)
    proc.print('after')
    await settled()
    expect(dataOf()).toEqual(['before '])
    expect(id).toBeTruthy()

    // Back on IPC when the host is lost: main relays again.
    link.hostLost()
    expect(link.relaysData()).toBe(true)
    a.stop()
  })

  it('the host is lost to the link before any exit is shown', async () => {
    const a = await app()
    const { onLink } = await import('../src/main/pty-host/client')
    onLink((event) => {
      if (event.type === 'hostLost') a.sent.push({ channel: 'link:hostLost', payload: {} })
    })
    await create(a, { kind: 'shell', cmd: '/bin/sh' })
    a.hosts[0].die()
    const order = a.sent
      .map((s) => s.channel)
      .filter((c) => c === 'link:hostLost' || c === 'pty:exit')
    expect(order[0]).toBe('link:hostLost')
    expect(order).toContain('pty:exit')
    a.stop()
  })

  /** Spawns carry the companion's plugin, so a process that dies at once is retried without it. */
  function sideloaded(a: App): void {
    a.pty.setCompanionSpawnProvider(async () => ({
      pluginDir: path.join(a.cwd, 'companion'),
      mintToken: () => 'token'
    }))
  }

  const settled = (): Promise<unknown> => new Promise((resolve) => setTimeout(resolve, 20))

  it('a sideload retry shows its notice through the process port', async () => {
    const a = await app(true)
    sideloaded(a)
    await claude(a)
    await vi.waitFor(() => expect(h.spawned).toHaveLength(1))
    // The first process dies at once without the mod saying hello: it is retried without the plugin.
    h.spawned[0].exit({ exitCode: 1 })
    await vi.waitFor(() => expect(h.spawned).toHaveLength(2))
    // Late output of the first process must still not reach the screen.
    h.spawned[0].print('late output of the first process')
    await settled()
    const shown = a.sent
      .filter((s) => s.channel === 'pty:data')
      .map((s) => String(s.payload.data))
      .join('')
    expect(shown).toContain('restarted without bundled plugins')
    expect(shown).not.toContain('late output of the first process')
    a.stop()
  })

  it('a restart during a sideload retry ends the pty once with the restart mark', async () => {
    const a = await app()
    sideloaded(a)
    const session = await claude(a)
    // The process dies at once without the mod saying hello: the retry is asked for, and the host
    // is lost before it answers.
    a.hosts[0].deaf = true
    h.spawned[0].exit({ exitCode: 1 })
    expect(exits(a)).toEqual([])
    a.hosts[0].die()
    await vi.waitFor(() => expect(exits(a)).not.toHaveLength(0))
    await settled()
    expect(exits(a)).toEqual([restartExit(session)])
    expect(endings(a)).toEqual(['natural'])
    expect(a.notices).toEqual([['restarted', 1]])
    expect(h.spawned).toHaveLength(1)
    a.stop()
  })

  it('a sideload retry is not asked of the host that replaced the first one', async () => {
    const a = await app()
    sideloaded(a)
    // The process exits and its host is lost before `createPty` has wired it: the mock queues
    // both as node-pty makes it, ahead of `createPty` resuming.
    const push = h.spawned.push.bind(h.spawned)
    h.spawned.push = (fake) => {
      queueMicrotask(() => {
        fake.exit({ exitCode: 1 })
        a.hosts[0].die()
      })
      return push(fake)
    }
    const session = await claude(a)
    h.spawned.push = push
    await settled()
    expect(h.spawned).toHaveLength(1)
    expect(exits(a)).toEqual([restartExit(session)])
    a.stop()
  })

  /** What `pty.ts` says about spawns that did not work. */
  function outcomes(a: App): string[] {
    const said: string[] = []
    a.pty.onSpawnFailures({
      unconfirmed: (key) => void said.push(`unconfirmed ${key}`),
      failed: (key, message) => void said.push(`failed ${key} ${message}`)
    })
    return said
  }

  it('says a timed out spawn is unconfirmed, and failed once its host is gone', async () => {
    const a = await app()
    const said = outcomes(a)
    a.hosts[0].deaf = true
    vi.useFakeTimers()
    const answer = expect(claude(a)).rejects.toThrow('pty.hostDown')
    await vi.waitFor(() => expect(a.hosts[0].lost).toBeGreaterThan(0))
    await vi.advanceTimersByTimeAsync(10_000)
    await answer
    expect(said).toEqual([`unconfirmed ${CLAUDE}`])
    // Until it is confirmed, the same key is refused: its late failure could race a second try.
    await expect(claude(a)).rejects.toThrow('pty.hostDown')
    expect(said).toEqual([`unconfirmed ${CLAUDE}`])

    a.hosts[0].die()
    await vi.advanceTimersByTimeAsync(0)
    expect(said).toEqual([`unconfirmed ${CLAUDE}`, `failed ${CLAUDE} pty.hostDown`])
    a.stop()
  })

  it('says a session lost with its host failed, and nothing of one that exits', async () => {
    const a = await app()
    const said = outcomes(a)
    await claude(a)
    h.spawned[0].exit({ exitCode: 1 })
    await settled()
    expect(said).toEqual([])

    await claude(a)
    a.hosts[0].die()
    expect(said).toEqual([`failed ${CLAUDE} pty.hostDown`])
    a.stop()
  })

  it('an open while the host is down fails at once and changes nothing', async () => {
    const a = await app()
    const said = outcomes(a)
    const { terminalRegistry } = await import('../src/main/terminal-registry')
    const open = (): Promise<string> =>
      create(a, { kind: 'shell', cmd: '/bin/sh', terminal: { terminalId: 'h-operator' } })
    await open()
    for (let i = 0; i < 4; i++) a.hosts.at(-1)!.die()
    const before = terminalRegistry.get('h-operator')
    expect(before).toMatchObject({ state: 'exited' })

    await expect(open()).rejects.toThrow('pty.hostDown')
    await expect(claude(a)).rejects.toThrow('pty.hostDown')

    expect(terminalRegistry.get('h-operator')).toBe(before)
    expect(h.spawned).toHaveLength(1)
    expect(said).toEqual([`failed ${CLAUDE} pty.hostDown`])
    a.stop()
  })
})

describe('the notices main holds until a window has shown them', () => {
  function notices(): { sent: PtyHostEvent[]; held: ReturnType<typeof createPtyHostNotices> } {
    const sent: PtyHostEvent[] = []
    return { sent, held: createPtyHostNotices((event) => sent.push(event)) }
  }

  it('sends each with a number, and keeps it until it is said to be shown', () => {
    const { sent, held } = notices()
    held.notice('restarted', 3)
    held.notice('down', 0)
    const both = [
      { seq: 1, type: 'restarted', count: 3 },
      { seq: 2, type: 'down', count: 0 }
    ]
    expect(sent).toEqual(both)
    expect(held.state()).toEqual({ notices: both, recovered: 0 })
    held.shown(1)
    expect(held.state().notices).toEqual([both[1]])
  })

  it('keeps the latest of each kind', () => {
    const { held } = notices()
    held.notice('restarted', 3)
    held.notice('restarted', 1)
    expect(held.state().notices).toEqual([{ seq: 2, type: 'restarted', count: 1 }])
  })

  it('drops a down or silent notice whose condition ended, shown or not, and says up to which', () => {
    const { sent, held } = notices()
    held.notice('restarted', 1)
    held.notice('silent', 0)
    held.resolved('silent')
    expect(sent.at(-1)).toEqual({ type: 'recovered', seq: 2 })
    // The restart still waits to be shown: nothing about it is over.
    expect(held.state()).toEqual({
      notices: [{ seq: 1, type: 'restarted', count: 1 }],
      recovered: 2
    })

    held.notice('down', 0)
    held.shown(3)
    held.resolved('down')
    expect(sent.at(-1)).toEqual({ type: 'recovered', seq: 3 })
    // Nothing of the kind was raised since, so there is nothing to say again.
    const count = sent.length
    held.resolved('down')
    held.resolved('silent')
    expect(sent).toHaveLength(count)
  })

  it('answers the window, sends it each event, and a click with no session only focuses it', () => {
    const sent: [string, unknown][] = []
    const win = {
      isDestroyed: () => false,
      isMinimized: () => false,
      restore: vi.fn(),
      show: vi.fn(),
      focus: vi.fn(),
      webContents: { send: (channel: string, payload: unknown) => sent.push([channel, payload]) }
    }
    registerNotifications(() => win as never, 'icon.png')
    ptyHostNotices.notice('restarted', 2)
    const event = sent.at(-1)!
    expect(event[0]).toBe('pty:hostEvent')
    expect(h.handlers.get('pty:hostState')!({})).toMatchObject({ notices: [event[1]] })
    h.listeners.get('pty:hostNoticeShown')!({}, (event[1] as { seq: number }).seq)
    expect(h.handlers.get('pty:hostState')!({})).toMatchObject({ notices: [] })

    h.listeners.get('notify:show')!({}, { title: 'The terminal process restarted.' })
    sent.length = 0
    h.shown.at(-1)!.click()
    expect(win.focus).toHaveBeenCalled()
    expect(sent).toEqual([])
  })
})

// AC-15: what `index.ts` calls. It hands over the process to fork and the operator's notices; the
// stall recorder is wired in here, where a test can run it.
describe("the app's own start of the pty host", () => {
  let stop: () => void = () => {}
  afterEach(() => {
    stop()
    vi.useRealTimers()
    vi.unstubAllEnvs()
  })

  async function start(fork: () => HostProcess) {
    vi.stubEnv('HARNU_PTY_HOST', '1')
    vi.resetModules()
    const client = await import('../src/main/pty-host/client')
    const registry = await import('../src/main/monitor/stall-registry')
    const recorded: number[] = []
    const notices: string[] = []
    const monitor = { ptyHostStall: (ms: number): void => void recorded.push(ms) }
    registry.setStallMonitor(monitor as never)
    vi.useFakeTimers()
    client.startAppPtyHost(fork, {
      notice: (type) => void notices.push(type),
      resolved: () => {}
    })
    stop = client.stopPtyHost
    return { recorded, notices, switchMonitorOff: () => registry.setStallMonitor(null) }
  }

  it('records a slow heartbeat in the stall monitor', async () => {
    const delays = [75, 0, 80]
    const app = await start(() => {
      const pair = createPortPair()
      return {
        postMessage: (message): void => pair.main.postMessage(message),
        onMessage: (listener): void => {
          pair.main.onMessage(listener)
          runPtyHost(pair.host, { loopDelayMs: () => delays.shift() ?? 0 })
        },
        onExit: (): void => {},
        kill: (): void => {}
      }
    })

    await vi.advanceTimersByTimeAsync(1_000)
    expect(app.recorded).toEqual([75])

    // Switched off, there is nothing to record and nothing to throw.
    app.switchMonitorOff()
    await vi.advanceTimersByTimeAsync(2_000)
    expect(delays).toEqual([])
    expect(app.recorded).toEqual([75])
  })

  it("tells the operator's notices when no host can be started", async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const app = await start(() => {
      throw new Error('no host')
    })

    expect(app.notices).toEqual(['down'])
  })
})
