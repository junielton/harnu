/**
 * The control channel between main and the PTY host (spec 2026-12-09 typing path, AC-9): every
 * message carries the protocol version, and a peer with another version is refused with an error
 * that names both versions. Nothing of a refused message is delivered, on either side.
 *
 * Every case runs over a synchronous port (S-3a, the core inline in main) and over an
 * asynchronous one, which is how messages arrive once the host is its own process.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({
  spawned: [] as {
    emitData(data: string): void
    emitExit(exitCode: number): void
    write: (data: string) => void
  }[]
}))

vi.mock('node-pty', () => ({
  spawn: () => {
    let data: (d: string) => void = () => {}
    let exit: (e: { exitCode: number }) => void = () => {}
    const proc = {
      pid: 4242,
      onData: (cb: (d: string) => void) => (data = cb),
      onExit: (cb: (e: { exitCode: number }) => void) => (exit = cb),
      write: vi.fn(),
      resize: vi.fn(),
      kill: vi.fn(),
      pause: vi.fn(),
      resume: vi.fn(),
      emitData: (d: string) => data(d),
      emitExit: (exitCode: number) => exit({ exitCode })
    }
    h.spawned.push(proc)
    return proc
  }
}))

import { createPtyHostClient } from '../src/main/pty-host/client'
import { createPtyHostCore } from '../src/main/pty-host/core'
import { createPortPair, PTY_HOST_PROTOCOL_VERSION } from '../src/main/pty-host/protocol'

const OURS = PTY_HOST_PROTOCOL_VERSION
const THEIRS = PTY_HOST_PROTOCOL_VERSION + 1
const BOTH = new RegExp(`version ${OURS}\\b.*version ${THEIRS}\\b`)
const SPAWN = { type: 'spawn', id: 'p', incarnation: 1, file: 'sh', args: [], options: {} }

type Message = Record<string, unknown> & { type: string }

const ports = [
  ['synchronous', (deliver: () => void) => deliver()],
  ['asynchronous', (deliver: () => void) => void setImmediate(deliver)]
] as const

/** Long enough for an asynchronous port to deliver a request and its answer. */
async function settle(): Promise<void> {
  for (let i = 0; i < 6; i++) await new Promise((resolve) => setImmediate(resolve))
}

afterEach(() => {
  h.spawned.length = 0
  vi.restoreAllMocks()
})

describe.each(ports)('over a %s port', (_name, schedule) => {
  it('a version mismatch on the control channel is refused', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})

    // The host refuses a main of another version: nothing is spawned or written.
    const toCore = createPortPair(schedule)
    createPtyHostCore(toCore.host)
    const answers: Message[] = []
    toCore.main.onMessage((msg) => answers.push(msg as Message))
    toCore.main.postMessage({ ...SPAWN, v: THEIRS } as never)
    await settle()
    expect(h.spawned).toHaveLength(0)
    expect(answers).toHaveLength(1)
    expect(answers[0].error).toMatch(BOTH)

    // Main refuses a host of another version: its spawn fails and no output reaches a handler.
    const toClient = createPortPair(schedule)
    const client = createPtyHostClient(toClient.main)
    const output = vi.fn()
    client.onOutput(output)
    const sent: Message[] = []
    toClient.host.onMessage((msg) => sent.push(msg as Message))
    const pty = client.spawn('sh', [], { ptyId: 'p' })
    const data = vi.fn()
    pty.onData(data)
    const failed = expect(pty.whenSpawned).rejects.toThrow(BOTH)
    await settle()
    const incarnation = sent[0].incarnation
    for (const msg of [
      { type: 'spawned', id: 'p', incarnation, pid: 1 },
      { type: 'data', id: 'p', incarnation, data: 'x', seq: 1, fast: false }
    ]) {
      toClient.host.postMessage({ ...msg, v: THEIRS } as never)
    }
    await settle()
    await failed
    expect(data).not.toHaveBeenCalled()
    expect(output).not.toHaveBeenCalled()
    expect(console.error).toHaveBeenCalledWith(expect.stringMatching(BOTH))
  })

  it('a message with no protocol version is refused', async () => {
    const pair = createPortPair(schedule)
    createPtyHostCore(pair.host)
    const answers: Message[] = []
    pair.main.onMessage((msg) => answers.push(msg as Message))
    pair.main.postMessage(SPAWN as never)
    await settle()
    expect(h.spawned).toHaveLength(0)
    expect(answers).toHaveLength(1)
    expect(answers[0].error).toMatch(new RegExp(`version ${OURS}\\b.*version none`))
  })

  it('every message in both directions carries the version', async () => {
    const pair = createPortPair(schedule)
    const seen: Message[] = []
    const record = (port: typeof pair.main): typeof pair.main => ({
      postMessage: (msg) => {
        seen.push(msg as unknown as Message)
        port.postMessage(msg)
      },
      onMessage: (fn) => port.onMessage(fn)
    })
    createPtyHostCore(record(pair.host as never) as never)
    const client = createPtyHostClient(record(pair.main))
    const pty = client.spawn('sh', [], { ptyId: 'p' })
    pty.onData(() => {})
    pty.onExit(() => {})
    await settle()
    pty.write('a', true)
    pty.resize(80, 24)
    pty.pause()
    pty.resume()
    client.inject('p', 'note')
    await new Promise<void>((resolve) => client.flush('p', resolve))
    h.spawned[0].emitData('hello')
    h.spawned[0].emitExit(0)
    await settle()
    client.release('p')
    client.killAll()
    await settle()
    expect(new Set(seen.map((m) => m.type))).toEqual(
      new Set([
        'spawn',
        'spawned',
        'write',
        'resize',
        'resized',
        'pause',
        'resume',
        'inject',
        'flush',
        'flushed',
        'data',
        'exited',
        'release',
        'killAll',
        'killedAll'
      ])
    )
    expect(seen.filter((m) => m.v !== OURS)).toEqual([])
  })
})
