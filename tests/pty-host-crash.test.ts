/**
 * The PTY host in its own process (spec 2026-12-09 typing path, S-3b-1; AC-11, AC-13, AC-15):
 * how main starts it, what it does when the host ends, is silent or falls behind, and how the host
 * notices that main is gone. The process itself is a fake: a fork the test answers by hand.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('node-pty', () => ({ spawn: vi.fn() }))

import { isMainGone, runPtyHost } from '../src/main/pty-host/entry'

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
import { versioned, type HostToMain, type MainToHost } from '../src/main/pty-host/protocol'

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
  let client: PtyHostClient | undefined
  const sup = createPtyHostSupervisor({
    livePtys: () => client!.livePtys(),
    hostGone: () => client!.hostGone()
  })
  client = createPtyHostClient(sup.port)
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
    await vi.advanceTimersByTimeAsync(10_000)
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
