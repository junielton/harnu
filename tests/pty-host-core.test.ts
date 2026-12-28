/**
 * The PTY host core and main's client of it (spec 2026-12-09 typing path, AC-7): what
 * `src/main/pty.ts` got from node-pty, it gets from the pair.
 *
 * The client-and-core cases run over a synchronous port (S-3a) and over an asynchronous one (how
 * messages arrive once the host is its own process). The output-copy cap is asserted on the core
 * alone, with a raw port that acknowledges only when the test says so.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

interface FakeProc {
  pid: number
  file: string
  args: string[]
  options: unknown
  /** Writes, resizes, pauses, resumes and kills, in the order node-pty saw them. */
  ops: string[]
  paused: boolean
  onData(cb: (data: string) => void): void
  onExit(cb: (evt: { exitCode: number; signal?: number }) => void): void
  write(data: string): void
  resize(cols: number, rows: number): void
  kill(signal?: string): void
  pause(): void
  resume(): void
  emitData(data: string): void
  emitExit(exitCode: number, signal?: number): void
}

const h = vi.hoisted(() => ({ spawned: [] as unknown[], failNextSpawn: false }))

vi.mock('node-pty', () => ({
  spawn: (file: string, args: string[], options: unknown) => {
    if (h.failNextSpawn) {
      h.failNextSpawn = false
      throw new Error('posix_spawnp failed.')
    }
    let data: (d: string) => void = () => {}
    let exit: (e: { exitCode: number; signal?: number }) => void = () => {}
    const proc: FakeProc = {
      pid: 100 + h.spawned.length,
      file,
      args,
      options,
      ops: [],
      paused: false,
      onData: (cb) => {
        data = cb
      },
      onExit: (cb) => {
        exit = cb
      },
      write: (d) => void proc.ops.push(`write:${d}`),
      resize: (cols, rows) => void proc.ops.push(`resize:${cols}x${rows}`),
      kill: (signal) => void proc.ops.push(signal ? `kill:${signal}` : 'kill'),
      pause: () => {
        proc.paused = true
        proc.ops.push('pause')
      },
      resume: () => {
        proc.paused = false
        proc.ops.push('resume')
      },
      emitData: (d) => data(d),
      emitExit: (exitCode, signal) => exit({ exitCode, signal })
    }
    h.spawned.push(proc)
    return proc
  }
}))

import { createPtyHostClient } from '../src/main/pty-host/client'
import { createPtyHostCore } from '../src/main/pty-host/core'
import {
  createPortPair,
  versioned,
  type HostToMain,
  type MainToHost
} from '../src/main/pty-host/protocol'
import { ptyOutput } from './helpers/pty-output'

const KIB = 1024
const MIB = 1024 * 1024

const proc = (n: number): FakeProc => h.spawned[n] as FakeProc

const ports = [
  ['synchronous', (deliver: () => void) => deliver()],
  ['asynchronous', (deliver: () => void) => void setImmediate(deliver)]
] as const

/** Long enough for an asynchronous port to deliver a request and its answer. */
async function settle(): Promise<void> {
  for (let i = 0; i < 6; i++) await new Promise((resolve) => setImmediate(resolve))
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date', 'performance'] })
})

afterEach(() => {
  vi.useRealTimers()
  h.spawned.length = 0
  h.failNextSpawn = false
})

describe("the core keeps node-pty's contract for pty.ts", () => {
  describe.each(ports)('over a %s port', (_name, schedule) => {
    function host(): {
      client: ReturnType<typeof createPtyHostClient>
      sent: MainToHost[]
      stream: { id: string; data: string; seq: number }[]
    } {
      const pair = createPortPair(schedule)
      createPtyHostCore(pair.host)
      const sent: MainToHost[] = []
      const client = createPtyHostClient({
        postMessage: (msg) => {
          sent.push(msg)
          pair.main.postMessage(msg)
        },
        onMessage: (listener) => pair.main.onMessage(listener)
      })
      const stream: { id: string; data: string; seq: number }[] = []
      client.onOutput((id, data, seq) => stream.push({ id, data, seq }))
      return { client, sent, stream }
    }

    /** One process under `id`, its handlers attached and its events written to `log`. */
    async function started(
      client: ReturnType<typeof createPtyHostClient>,
      id = 'p'
    ): Promise<{ pty: ReturnType<typeof client.spawn>; log: string[]; fake: FakeProc }> {
      const pty = client.spawn('sh', ['-l'], { ptyId: id, cols: 80, rows: 24 })
      const log: string[] = []
      pty.onData((data) => log.push(`data:${data}`))
      pty.onResized((cols, rows) => log.push(`resized:${cols}x${rows}`))
      pty.onExit((evt) => log.push(`exit:${evt.exitCode}`))
      pty.start()
      await settle()
      return { pty, log, fake: proc(h.spawned.length - 1) }
    }

    it('answers a spawn with the pid', async () => {
      const { client } = host()
      const pty = client.spawn('sh', ['-l'], { ptyId: 'p', cols: 80, rows: 24 })
      await settle()
      await expect(pty.whenSpawned).resolves.toBe(100)
      expect(pty.pid).toBe(100)
      expect(proc(0).file).toBe('sh')
      expect(proc(0).args).toEqual(['-l'])
      // The id is main's and the host's: node-pty gets the options it always got.
      expect(proc(0).options).toEqual({ cols: 80, rows: 24 })
    })

    it('answers a spawn that failed with its error', async () => {
      const { client } = host()
      h.failNextSpawn = true
      const pty = client.spawn('nope', [], {})
      const failed = expect(pty.whenSpawned).rejects.toThrow('posix_spawnp failed.')
      await settle()
      await failed
    })

    it('applies writes and resizes in the order they were posted', async () => {
      const { client, sent } = host()
      const { pty, fake } = await started(client)
      pty.write('a', true)
      pty.resize(100, 30)
      pty.write('b')
      await settle()
      expect(fake.ops).toEqual(['write:a', 'resize:100x30', 'write:b'])
      expect(
        sent.filter((m) => m.type === 'write').map((m) => m.type === 'write' && m.operator)
      ).toEqual([true, false])
    })

    it('pauses and resumes the process', async () => {
      const { client } = host()
      const { pty, fake } = await started(client)
      pty.pause()
      await settle()
      expect(fake.paused).toBe(true)
      pty.resume()
      await settle()
      expect(fake.paused).toBe(false)
    })

    it('answers a flush after every byte it had received was sent', async () => {
      const { client, stream } = host()
      const { log, fake } = await started(client)
      fake.emitData('abc')
      expect(stream).toEqual([])
      client.flush('p', () => log.push('flushed'))
      await settle()
      expect(log).toEqual(['data:abc', 'flushed'])
      expect(stream).toEqual([{ id: 'p', data: 'abc', seq: 3 }])
    })

    it('puts an injected line into the stream with its own seq', async () => {
      const { client, stream } = host()
      const { log, fake } = await started(client)
      fake.emitData('abc')
      client.inject('p', 'note')
      await settle()
      expect(stream).toEqual([
        { id: 'p', data: 'abc', seq: 3 },
        { id: 'p', data: 'note', seq: 7 }
      ])
      // The process never printed it.
      expect(log).toEqual(['data:abc'])
    })

    it('reports the exit after the last output, with the lifetime it measured', async () => {
      const { client } = host()
      const pty = client.spawn('sh', [], { ptyId: 'p' })
      const log: string[] = []
      let lived = -1
      pty.onData((data) => log.push(`data:${data}`))
      pty.onExit((evt) => {
        lived = evt.livedMs
        log.push(`exit:${evt.exitCode}:${evt.signal}`)
      })
      pty.start()
      await settle()
      vi.setSystemTime(Date.now() + 1234)
      proc(0).emitData('bye')
      proc(0).emitExit(3, 15)
      await settle()
      expect(log).toEqual(['data:bye', 'exit:3:15'])
      expect(lived).toBe(1234)
    })

    it('holds output and exit until their handlers are attached', async () => {
      const { client } = host()
      const pty = client.spawn('sh', [], { ptyId: 'p' })
      await settle()
      proc(0).emitData('early')
      proc(0).emitExit(0)
      await settle()
      const log: string[] = []
      pty.onData((data) => log.push(`data:${data}`))
      pty.onExit((evt) => log.push(`exit:${evt.exitCode}`))
      expect(log).toEqual([])
      pty.start()
      expect(log).toEqual(['data:early', 'exit:0'])
    })

    it('continues the stream offsets across a respawn under the same id', async () => {
      const { client, stream } = host()
      const first = await started(client)
      first.fake.emitData('abc')
      first.fake.emitExit(1)
      await settle()
      const second = await started(client)
      second.fake.emitData('de')
      client.flush('p', () => {})
      await settle()
      expect(stream.map((s) => s.seq)).toEqual([3, 5])
    })

    it('starts the offsets again after a release', async () => {
      const { client, stream } = host()
      const first = await started(client)
      first.fake.emitData('abc')
      first.fake.emitExit(0)
      await settle()
      client.release('p')
      const second = await started(client)
      second.fake.emitData('de')
      client.flush('p', () => {})
      await settle()
      expect(stream.map((s) => s.seq)).toEqual([3, 2])
    })

    it('ignores the data of a superseded incarnation and still reports its exit', async () => {
      const { client, stream } = host()
      const first = await started(client)
      const second = await started(client)
      first.fake.emitData('stale')
      second.fake.emitData('new')
      first.fake.emitExit(9)
      client.flush('p', () => {})
      await settle()
      expect(first.log).toEqual(['exit:9'])
      expect(stream.map((s) => s.data)).toEqual(['new'])
    })

    it('reports the exit of a killed and released process to its handler', async () => {
      const { client } = host()
      const { pty, log, fake } = await started(client)
      pty.kill()
      client.release('p')
      await settle()
      expect(fake.ops).toEqual(['kill'])
      fake.emitExit(0)
      await settle()
      expect(log).toEqual(['exit:0'])
    })

    it('starts a new incarnation unpaused', async () => {
      const { client } = host()
      const first = await started(client)
      first.pty.pause()
      await settle()
      first.fake.emitExit(1)
      await settle()
      const second = await started(client)
      expect(second.fake.paused).toBe(false)
      expect(second.fake.ops).toEqual([])
      second.pty.pause()
      await settle()
      expect(second.fake.paused).toBe(true)
    })

    it('drops a write, a resize or a kill meant for an exited incarnation', async () => {
      const { client } = host()
      const first = await started(client)
      first.fake.emitExit(1)
      await settle()
      first.pty.write('late')
      await settle()
      expect(first.fake.ops).toEqual([])
      const second = await started(client)
      first.pty.write('late')
      first.pty.resize(10, 10)
      first.pty.kill()
      first.pty.pause()
      await settle()
      expect(second.fake.ops).toEqual([])
    })

    it('marks a resize after the output it had received before it', async () => {
      const { client } = host()
      const { pty, log, fake } = await started(client)
      fake.emitData('before')
      pty.resize(100, 30)
      await settle()
      fake.emitData('after')
      client.flush('p', () => {})
      await settle()
      expect(log).toEqual(['data:before', 'resized:100x30', 'data:after'])
    })

    it.runIf(_name === 'asynchronous')(
      'the exit of a superseded incarnation settles no newer flush',
      async () => {
        const { client, stream } = host()
        const first = await started(client)
        const second = await started(client)
        let atDone: string[] | undefined
        client.flush('p', () => {
          atDone = stream.map((s) => s.data)
        })
        // The old process exits while the flush is still on its way, and the new one prints.
        first.fake.emitExit(9)
        second.fake.emitData('late')
        await settle()
        expect(atDone).toEqual(['late'])
      }
    )

    it('a resize that throws leaves no mark', async () => {
      const { client } = host()
      const { pty, log, fake } = await started(client)
      fake.resize = () => {
        throw new Error('ioctl failed')
      }
      pty.resize(100, 30)
      await settle()
      expect(log).toEqual([])
    })

    it('kills every running process on killAll', async () => {
      const { client } = host()
      const a = await started(client, 'a')
      const b = await started(client, 'b')
      client.killAll()
      await settle()
      expect([a.fake.ops, b.fake.ops]).toEqual([['kill'], ['kill']])
    })

    it('acknowledges the output copy every 256 KiB, or after 100 ms', async () => {
      const { client, sent } = host()
      const { fake } = await started(client)
      const acks = (): number[] => sent.flatMap((m) => (m.type === 'copyAck' ? [m.seq] : []))
      fake.emitData('x'.repeat(256 * KIB))
      await settle()
      expect(acks()).toEqual([256 * KIB])
      fake.emitData('y')
      client.flush('p', () => {})
      await settle()
      expect(acks()).toEqual([256 * KIB])
      vi.advanceTimersByTime(100)
      await settle()
      expect(acks()).toEqual([256 * KIB, 256 * KIB + 1])
    })
  })

  describe('a resize on Windows, where node-pty holds it until the process has printed', () => {
    function host(): { post: (msg: MainToHost) => void; log: string[] } {
      const pair = createPortPair()
      createPtyHostCore(pair.host, { platform: 'win32' })
      const log: string[] = []
      pair.main.onMessage((msg) => {
        const m = msg as HostToMain
        if (m.type === 'data') log.push(`data:${m.data}`)
        if (m.type === 'resized') log.push(`resized:${m.cols}x${m.rows}`)
        if (m.type === 'exited') log.push('exited')
      })
      const post = (msg: MainToHost): void => pair.main.postMessage(versioned(msg))
      post({ type: 'spawn', id: 'p', incarnation: 1, file: 'sh', args: [], options: {} })
      return { post, log }
    }

    const resize = { type: 'resize', id: 'p', incarnation: 1, cols: 100, rows: 30 } as const

    it('a resize before the first output is marked after it', () => {
      const { post, log } = host()
      post(resize)
      expect(log).toEqual([])
      proc(0).emitData('hi')
      expect(log).toEqual(['data:hi', 'resized:100x30'])
      // Once it has printed, a mark follows its resize at once.
      post({ ...resize, cols: 90 })
      expect(log).toEqual(['data:hi', 'resized:100x30', 'resized:90x30'])
    })

    it('a resize of a process that exits without printing is never marked', () => {
      const { post, log } = host()
      post(resize)
      proc(0).emitExit(0)
      expect(log).toEqual(['exited'])
    })
  })

  describe('a kill that escalates, for a spawn main gave up on', () => {
    function killed(platform: NodeJS.Platform): FakeProc {
      const pair = createPortPair()
      createPtyHostCore(pair.host, { platform })
      const post = (msg: MainToHost): void => pair.main.postMessage(versioned(msg))
      post({ type: 'spawn', id: 'p', incarnation: 1, file: 'sh', args: [], options: {} })
      post({ type: 'kill', id: 'p', incarnation: 1, escalate: true })
      return proc(0)
    }

    it('hangs it up, and kills it hard if it is still running 500 ms later', () => {
      const fake = killed('linux')
      expect(fake.ops).toEqual(['kill'])
      vi.advanceTimersByTime(499)
      expect(fake.ops).toEqual(['kill'])
      vi.advanceTimersByTime(1)
      expect(fake.ops).toEqual(['kill', 'kill:SIGKILL'])
    })

    it('does not follow up on a process that has exited, or on Windows', () => {
      const exited = killed('linux')
      exited.emitExit(0)
      vi.advanceTimersByTime(1000)
      expect(exited.ops).toEqual(['kill'])
      h.spawned.length = 0
      // node-pty's kill takes no signal there, and ends the process on its own.
      const windows = killed('win32')
      vi.advanceTimersByTime(1000)
      expect(windows.ops).toEqual(['kill'])
    })
  })

  describe('the unacknowledged output copy', () => {
    const CHUNK = ptyOutput(64 * KIB)
    /** 9 MiB, one coalesced batch and one data chunk (spec, the copy cap). */
    const CEILING = 9 * MIB + 256 * KIB + 64 * KIB

    function host(): {
      post: (msg: MainToHost) => void
      fake: FakeProc
      /** The `seq` of the last data message: what the copy has carried, since nothing was acked. */
      copied: () => number
    } {
      const pair = createPortPair()
      createPtyHostCore(pair.host)
      let seq = 0
      pair.main.onMessage((msg) => {
        const m = msg as HostToMain
        if (m.type === 'data') seq = m.seq
      })
      const post = (msg: MainToHost): void => pair.main.postMessage(versioned(msg))
      post({
        type: 'spawn',
        id: 'p',
        incarnation: 1,
        file: 'sh',
        args: [],
        options: {}
      })
      return { post, fake: proc(0), copied: () => seq }
    }

    function floodUntilPaused(fake: FakeProc): void {
      for (let i = 0; i < 400 && !fake.paused; i++) {
        fake.emitData(CHUNK)
        // The host's screen model parses on a timer: let it keep up, or its own backlog holds
        // the process before the copy cap does.
        vi.advanceTimersByTime(0)
      }
      expect(fake.paused).toBe(true)
    }

    const key = { type: 'write', id: 'p', incarnation: 1, data: 'k', operator: true } as const
    const main = { type: 'pause', id: 'p', incarnation: 1, source: 'mainModel' } as const

    it('pauses the process past 8 MiB and resumes it on the acknowledgement', () => {
      const { post, fake, copied } = host()
      floodUntilPaused(fake)
      expect(copied()).toBeGreaterThan(8 * MIB)
      expect(copied()).toBeLessThanOrEqual(8 * MIB + 256 * KIB + 64 * KIB)
      post({ type: 'copyAck', id: 'p', seq: copied() })
      expect(fake.paused).toBe(false)
    })

    it('lets a keystroke window resume it, up to 9 MiB and no further', () => {
      const { post, fake, copied } = host()
      floodUntilPaused(fake)
      post(key)
      expect(fake.paused).toBe(false)
      floodUntilPaused(fake)
      vi.advanceTimersByTime(16)
      expect(copied()).toBeGreaterThan(9 * MIB)
      expect(copied()).toBeLessThanOrEqual(CEILING)
      vi.advanceTimersByTime(200)
      post(key)
      expect(fake.paused).toBe(true)
    })

    it('pauses it again on the next chunk once the window has closed', () => {
      const { post, fake } = host()
      floodUntilPaused(fake)
      post(key)
      vi.advanceTimersByTime(201)
      fake.emitData('z')
      expect(fake.paused).toBe(true)
    })

    it('never lets a keystroke window lift a pause main asked for', () => {
      const { post, fake, copied } = host()
      floodUntilPaused(fake)
      post(main)
      post(key)
      expect(fake.paused).toBe(true)
      post({ type: 'resume', id: 'p', incarnation: 1, source: 'mainModel' })
      // The window is still open, so only main's pause was holding it.
      expect(fake.paused).toBe(false)
      post(main)
      post({ type: 'copyAck', id: 'p', seq: copied() })
      expect(fake.paused).toBe(true)
      post({ type: 'resume', id: 'p', incarnation: 1, source: 'mainModel' })
      expect(fake.paused).toBe(false)
    })

    it('a resume from main keeps the copy pause', () => {
      const { post, fake } = host()
      floodUntilPaused(fake)
      post({ type: 'resume', id: 'p', incarnation: 1, source: 'mainModel' })
      expect(fake.paused).toBe(true)
    })

    it('resumes a paused process when its stream is released', () => {
      const { post, fake } = host()
      floodUntilPaused(fake)
      post({ type: 'release', id: 'p' })
      expect(fake.paused).toBe(false)
    })
  })
})

describe('the switch HARNU_PTY_HOST', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
  })

  /** The app's own client, loaded again with the switch set to `value`. */
  async function app(
    value: string | undefined
  ): Promise<typeof import('../src/main/pty-host/client')> {
    vi.stubEnv('HARNU_PTY_HOST', value)
    vi.resetModules()
    return await import('../src/main/pty-host/client')
  }

  const neverForked = (): never => {
    throw new Error('no host process may be started')
  }

  it.each(['0', undefined])(
    'the core runs in main when the host is switched off (HARNU_PTY_HOST=%s)',
    async (value) => {
      const client = await app(value)
      const fork = vi.fn(neverForked)
      client.startPtyHost({ fork })
      const pty = client.spawn('sh', [], { ptyId: 'p' })
      // The synchronous port: the process exists, in this process, before `spawn` returns.
      expect(h.spawned).toHaveLength(1)
      expect(pty.pid).toBe(100)
      expect(fork).not.toHaveBeenCalled()
      client.stopPtyHost()
    }
  )

  it('an unset switch starts the host process, and 0 keeps the core in main', async () => {
    // A test run keeps the core in main on its own (so the suites that mock node-pty run against
    // it); the real default is what an app without VITEST set gets.
    const { ptyHostEnabled } = await app('0')
    expect(ptyHostEnabled({})).toBe(true)
    expect(ptyHostEnabled({ HARNU_PTY_HOST: '1' })).toBe(true)
    expect(ptyHostEnabled({ HARNU_PTY_HOST: '0' })).toBe(false)
    expect(ptyHostEnabled({ VITEST: 'true' })).toBe(false)
    expect(ptyHostEnabled({ VITEST: 'true', HARNU_PTY_HOST: '1' })).toBe(true)

    vi.stubEnv('VITEST', '')
    const client = await app(undefined)
    const fork = vi.fn(() => ({
      postMessage: vi.fn(),
      onMessage: vi.fn(),
      onExit: vi.fn(),
      kill: vi.fn()
    }))
    client.startPtyHost({ fork })
    const pty = client.spawn('sh', [], { ptyId: 'p' })
    expect(fork).toHaveBeenCalledTimes(1)
    expect(h.spawned).toHaveLength(0)
    expect(pty.pid).toBe(0)
    client.stopPtyHost()
  })

  it('starts no process in main when the host is switched on', async () => {
    const client = await app('1')
    const fork = vi.fn(() => ({
      postMessage: vi.fn(),
      onMessage: vi.fn(),
      onExit: vi.fn(),
      kill: vi.fn()
    }))
    client.startPtyHost({ fork })
    const pty = client.spawn('sh', [], { ptyId: 'p' })
    expect(fork).toHaveBeenCalledTimes(1)
    expect(h.spawned).toHaveLength(0)
    expect(pty.pid).toBe(0)
    client.stopPtyHost()
  })
})
