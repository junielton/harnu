/**
 * The PTY host in its own process (spec 2026-12-09 typing path, S-3b-1; AC-11, AC-13, AC-15):
 * how main starts it, what it does when the host ends, is silent or falls behind, and how the host
 * notices that main is gone. The process itself is a fake: a fork the test answers by hand.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('node-pty', () => ({ spawn: vi.fn() }))

import { isMainGone, runPtyHost } from '../src/main/pty-host/entry'

import {
  createPtyHostSupervisor,
  utilityHost,
  type HostProcess
} from '../src/main/pty-host/supervisor'
import { versioned, type HostToMain, type MainToHost } from '../src/main/pty-host/protocol'

/** One forked host, as the supervisor sees it. */
interface FakeHost extends HostProcess {
  posted: MainToHost[]
  say(message: HostToMain): void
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
