/**
 * The host's screen models on a worker thread (spec 2026-12-09 typing path, S-5a2; AC-24, AC-27,
 * AC-29 and AC-46 to AC-51).
 *
 * The real host core over a port pair with a fake node-pty. The models run in a real
 * `worker_threads` Worker, bundled from the app's own worker entry, wherever what is asked is what
 * the threads do; where it is what the clock does, the test is the worker and says each message.
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import v8 from 'node:v8'
import vm from 'node:vm'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

interface FakeProc {
  written: string[]
  paused: boolean
  /** A write is echoed, as a shell echoes a key. */
  echo: boolean
  onData(cb: (data: string) => void): void
  onExit(cb: (evt: { exitCode: number }) => void): void
  write(data: string): void
  resize(): void
  kill(): void
  pause(): void
  resume(): void
  emit(data: string): void
  exit(): void
}

const h = vi.hoisted(() => ({ spawned: [] as unknown[], terminals: 0, serializers: 0 }))

vi.mock('node-pty', () => ({
  spawn: () => {
    let data: (d: string) => void = () => {}
    let exit: (evt: { exitCode: number }) => void = () => {}
    const proc: FakeProc = {
      written: [],
      paused: false,
      echo: false,
      onData: (cb) => void (data = cb),
      onExit: (cb) => void (exit = cb),
      write: (d) => {
        proc.written.push(d)
        if (proc.echo) data(d)
      },
      resize: () => {},
      kill: () => {},
      pause: () => void (proc.paused = true),
      resume: () => void (proc.paused = false),
      emit: (d) => data(d),
      exit: () => exit({ exitCode: 0 })
    }
    h.spawned.push(proc)
    return proc
  }
}))

// Counted: the host thread must build none while a worker holds the models. The worker's own copy
// is bundled apart and is not this one.
vi.mock('@xterm/headless', async (original) => {
  const real = await original<typeof import('@xterm/headless')>()
  class Terminal extends real.Terminal {
    constructor(options?: ConstructorParameters<typeof real.Terminal>[0]) {
      super(options)
      h.terminals++
    }
  }
  return { ...real, default: { ...real, Terminal }, Terminal }
})
vi.mock('@xterm/addon-serialize', async (original) => {
  const real = await original<typeof import('@xterm/addon-serialize')>()
  class SerializeAddon extends real.SerializeAddon {
    constructor() {
      super()
      h.serializers++
    }
  }
  return { ...real, default: { ...real, SerializeAddon }, SerializeAddon }
})

import { createPtyHostCore, type PtyHostCoreOptions } from '../src/main/pty-host/core'
import {
  createPortPair,
  versioned,
  type HostDataPort,
  type HostToMain,
  type MainToHost,
  type TerminalLooks,
  type WindowToHost
} from '../src/main/pty-host/protocol'
import { consumer, history, shown, type Consumer } from './helpers/screen-consumer'
import {
  buildScreenWorker,
  CRASH_MARK,
  handWorkers,
  THROW_MARK,
  type HandWorker,
  type RealWorkers,
  type Started
} from './helpers/screen-worker'

const ESC = '\x1b'
const KIB = 1024
const MIB = 1024 * 1024
const COLS = 120
const ROWS = 40
const WINDOW_OVER = 130

interface Reply {
  end: number
  query: string
  reply: string
}
interface Case {
  name: string
  file?: string
  output?: string
  replies: Reply[]
}
const fixture: {
  grid: { cols: number; rows: number }
  theme: { colors: Record<string, string> }
  cell: { width: number; height: number }
  cases: Case[]
} = JSON.parse(readFileSync(resolve(__dirname, 'fixtures/terminal-query-replies.json'), 'utf8'))
const looks: TerminalLooks = { colors: fixture.theme.colors, cell: fixture.cell }
const lighter: TerminalLooks = {
  colors: { ...fixture.theme.colors, background: '#fafafa' },
  cell: fixture.cell
}
const LIGHT_BACKGROUND = `${ESC}]11;rgb:fafa/fafa/fafa${ESC}\\`
/** The one stated limit: a model has no renderer to ask for its canvas size. */
const UNANSWERED = `${ESC}[?2;1;0S`
const ASK_BACKGROUND = `${ESC}]11;?${ESC}\\`
const ASK_CURSOR = `${ESC}[6n`

type Revealed = Extract<HostToMain, { type: 'revealed' }>
type Screens = Extract<HostToMain, { type: 'screens' }>
type Data = Extract<HostToMain, { type: 'data' }>

let build: Awaited<ReturnType<typeof buildScreenWorker>>
beforeAll(async () => {
  build = await buildScreenWorker()
}, 60_000)
afterAll(async () => {
  await build.cleanup()
})

const closers: (() => void)[] = []
afterEach(() => {
  for (const close of closers.splice(0)) close()
  vi.useRealTimers()
  vi.restoreAllMocks()
  h.spawned.length = 0
  h.terminals = 0
  h.serializers = 0
})

const sleep = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms))
const until = (check: () => void): Promise<void> => vi.waitFor(check, { timeout: 15_000 })
const bytes = (text: string): number => Buffer.byteLength(text, 'utf8')

interface HostOptions {
  /** Kept: what was printed. A test that prints a great deal turns it off. */
  keepData?: boolean
}

/** A host with its core's options, and what main hears from it. */
function host(screenWorker: PtyHostCoreOptions['screenWorker'], options: HostOptions = {}) {
  const pair = createPortPair()
  createPtyHostCore(pair.host, { screenWorker })
  const heard: HostToMain[] = []
  let request = 0
  const answers = new Map<number, (revealed: Revealed) => void>()
  pair.main.onMessage((message) => {
    if (message.type === 'data' && options.keepData === false) return
    heard.push(message)
    if (message.type === 'revealed') answers.get(message.request)?.(message)
  })
  const post = (message: MainToHost): void => pair.main.postMessage(versioned(message))
  closers.push(() => post({ type: 'killAll' }))
  post({ type: 'theme', looks })

  const api = {
    heard,
    post,
    spawn(id = 'p', incarnation = 1, cols = COLS, rows = ROWS): FakeProc {
      post({
        type: 'spawn',
        id,
        incarnation,
        file: 'sh',
        args: [],
        options: { cols, rows }
      })
      return h.spawned[h.spawned.length - 1] as FakeProc
    },
    flush(id = 'p'): void {
      post({ type: 'flush', id, request: ++request })
    },
    /** Print `data` as a PTY hands it over: in pieces, each flushed. */
    emit(proc: FakeProc, data: string, id = 'p'): void {
      for (let i = 0; i < data.length;) {
        const end = Math.min(data.length, i + 64 * KIB)
        proc.emit(data.slice(i, end))
        api.flush(id)
        i = end
      }
    },
    theme(next: TerminalLooks): void {
      post({ type: 'theme', looks: next })
    },
    resize(cols: number, rows: number, id = 'p', incarnation = 1): void {
      post({ type: 'resize', id, incarnation, cols, rows })
    },
    key(data: string, id = 'p', incarnation = 1): void {
      post({ type: 'write', id, incarnation, data, operator: true })
    },
    /** Main has all of its copy: that hold is not what these tests are about. */
    ackCopy(id = 'p'): void {
      post({ type: 'copyAck', id, seq: Number.MAX_SAFE_INTEGER })
    },
    release(id = 'p'): void {
      post({ type: 'release', id })
    },
    reveal(fromSeq: number | 'none', id = 'p'): Promise<Revealed> {
      return new Promise((done) => {
        answers.set(++request, done)
        post({ type: 'reveal', id, request, fromSeq })
      })
    },
    screens: (): Screens[] => heard.filter((m): m is Screens => m.type === 'screens'),
    states: (): string[] => api.screens().map((m) => m.state),
    chunks: (id = 'p'): Data[] => heard.filter((m): m is Data => m.type === 'data' && m.id === id),
    revealed: (): Revealed[] => heard.filter((m): m is Revealed => m.type === 'revealed'),
    /** The window's data port, linked and routing. */
    link() {
      let toHost: (message: unknown) => void = () => {}
      const got: { type: string; data?: string }[] = []
      const port: HostDataPort = {
        postMessage: (message) => void got.push(message as (typeof got)[number]),
        onMessage: (listener) => void (toHost = listener),
        close: () => {}
      }
      const say = (message: WindowToHost): void => toHost(versioned(message))
      pair.main.postMessage(versioned({ type: 'connectWindow', link: 1 }), [port])
      say({ type: 'hello', link: 1 })
      post({ type: 'cutover', link: 1, paused: [] })
      return { got, say }
    }
  }
  return api
}

type Host = ReturnType<typeof host>

const replies = (proc: FakeProc): string => proc.written.join('')
const parsedBy = (w: Started): number => w.said.filter((m) => m.type === 'parsed').length

/** Wait until `w` has parsed every chunk the host has sent. */
async function parsed(w: Started, terminal: Host, ids: string[] = ['p']): Promise<void> {
  await until(() =>
    expect(parsedBy(w)).toBeGreaterThanOrEqual(
      ids.reduce((sum, id) => sum + terminal.chunks(id).length, 0)
    )
  )
}

/** Hold the worker inside the write of the next chunk, and wait until it is there. */
async function holdOn(w: Started, print: () => void): Promise<void> {
  w.hold()
  print()
  await until(() => expect(w.held()).toBeGreaterThan(0))
}

interface Step {
  data?: string
  resize?: [number, number]
}

/** A terminal that received every step. */
async function continuous(steps: Step[], cols = COLS, rows = ROWS): Promise<Consumer> {
  const c = consumer(cols, rows)
  for (const step of steps) {
    if (step.data !== undefined) await c.write(step.data)
    if (step.resize) c.term.resize(...step.resize)
  }
  return c
}

async function rebuilt(answer: Revealed): Promise<Consumer> {
  const c = consumer(answer.cols, answer.rows)
  await c.write(answer.data)
  return c
}

describe('a real worker answers every recorded query once and in order', () => {
  it.each(fixture.cases.map((c) => [c.name, c] as const))('%s', async (_name, recorded) => {
    const workers = build.workers()
    const terminal = host(workers)
    const proc = terminal.spawn('p', 1, fixture.grid.cols, fixture.grid.rows)
    const output =
      recorded.output ?? readFileSync(resolve(__dirname, 'fixtures', recorded.file!), 'utf8')
    // Every query is printed without waiting for the one before it.
    let from = 0
    for (const entry of recorded.replies) {
      terminal.emit(proc, output.slice(from, entry.end))
      from = entry.end
    }
    terminal.emit(proc, output.slice(from))
    const expected = recorded.replies.map((r) => (r.query === UNANSWERED ? '' : r.reply)).join('')
    await parsed(workers.started[0]!, terminal)
    await until(() => expect(replies(proc)).toBe(expected))
    await sleep(30)
    expect(replies(proc)).toBe(expected)
  })

  it('tells main the worker is up, and once per PTY that it answered', async () => {
    const workers = build.workers()
    const terminal = host(workers)
    const a = terminal.spawn('a', 1)
    const b = terminal.spawn('b', 2)
    for (let i = 0; i < 3; i++) {
      terminal.emit(a, ASK_CURSOR, 'a')
      terminal.emit(b, ASK_CURSOR, 'b')
    }
    await until(() => expect([a.written.length, b.written.length]).toEqual([3, 3]))
    expect(terminal.screens()).toMatchObject([
      { state: 'up', path: workers.path },
      { state: 'answered', id: 'a' },
      { state: 'answered', id: 'b' }
    ])
    expect(workers.started).toHaveLength(1)
  })
})

describe('a snapshot asked while the model lags covers the offset it names', () => {
  it('holds the state at its endSeq, and the output above it completes it', async () => {
    const workers = build.workers()
    const terminal = host(workers)
    const proc = terminal.spawn()
    const first = `${ESC}[2J${ESC}[5;30r${ESC}[?2004hbefore the hold\r\n`
    const second = `${ESC}[31mred line\r\n${'w'.repeat(COLS)}${ESC}[0m\r\nasked here`
    const third = `\r\nafter the request\r\n${ESC}[?1004h`
    const fourth = `after the resize\r\n${ESC}[10;3Hdone`
    await holdOn(workers.started[0]!, () => {
      terminal.resize(COLS, ROWS + 1)
      terminal.emit(proc, first + second)
    })
    const asked = terminal.reveal('none')
    terminal.emit(proc, third)
    terminal.resize(90, 30)
    terminal.theme(lighter)
    terminal.emit(proc, fourth)
    expect(terminal.revealed()).toEqual([])
    workers.started[0]!.release()

    const answer = await asked
    expect([answer.kind, answer.endSeq, answer.cols, answer.rows]).toEqual([
      'snapshot',
      bytes(first + second),
      COLS,
      ROWS + 1
    ])
    const to: Step[] = [{ resize: [COLS, ROWS + 1] }, { data: first + second }]
    const revealed = await rebuilt(answer)
    const stopped = await continuous(to)
    expect(shown(revealed)).toEqual(shown(stopped))
    expect(history(revealed)).toEqual(history(stopped))

    await revealed.write(third)
    revealed.term.resize(90, 30)
    await revealed.write(fourth)
    const all = await continuous([...to, { data: third }, { resize: [90, 30] }, { data: fourth }])
    expect(shown(revealed)).toEqual(shown(all))
    expect(history(revealed)).toEqual(history(all))
  })
})

describe('an echo does not wait for a busy model worker', () => {
  it('is posted to main and to the window before the worker says anything', async () => {
    const workers = build.workers()
    const terminal = host(workers)
    const proc = terminal.spawn()
    proc.echo = true
    const port = terminal.link()
    const worker = workers.started[0]!
    await holdOn(worker, () => terminal.emit(proc, 'something to parse'))
    const said = worker.said.length

    terminal.key('k')

    expect(terminal.chunks().map((c) => [c.data, c.fast])).toContainEqual(['k', true])
    expect(port.got.filter((m) => m.type === 'data').map((m) => m.data)).toContain('k')
    expect(worker.said).toHaveLength(said)
    expect(parsedBy(worker)).toBe(0)
    // And the host thread has no terminal of its own, nor a serializer for one.
    expect([h.terminals, h.serializers]).toEqual([0, 0])
    worker.release()
  })
})

describe('a lost model worker is replaced and every query is still answered once', () => {
  it('replaces a worker that is terminated, and one that throws', async () => {
    const workers = build.workers()
    const terminal = host(workers)
    const proc = terminal.spawn()
    terminal.emit(proc, ASK_CURSOR)
    await until(() => expect(replies(proc)).toBe(`${ESC}[1;1R`))
    await workers.started[0]!.worker.terminate()
    await until(() => expect(workers.started).toHaveLength(2))
    terminal.emit(proc, `x${ASK_CURSOR}`)
    await until(() => expect(replies(proc)).toBe(`${ESC}[1;1R${ESC}[1;2R`))

    const other = build.workers()
    const second = host(other)
    const q = second.spawn('q', 2)
    await until(() => expect(other.started[0]!.said.length).toBeGreaterThan(0))
    other.started[0]!.armCrash()
    second.emit(q, `${CRASH_MARK}${ASK_CURSOR}`, 'q')
    await until(() => expect(other.started).toHaveLength(2))
    await until(() => expect(replies(q)).toBe(`${ESC}[1;${CRASH_MARK.length + 1}R`))
  })

  it('answers each query of an unparsed chunk once, and none already answered again', async () => {
    const workers = build.workers()
    const terminal = host(workers)
    const proc = terminal.spawn()
    terminal.emit(proc, `one${ASK_CURSOR}`)
    await parsed(workers.started[0]!, terminal)
    await holdOn(workers.started[0]!, () => terminal.emit(proc, `two${ASK_CURSOR}`))
    terminal.emit(proc, `three${ASK_CURSOR}`)
    await workers.started[0]!.worker.terminate()
    const expected = `${ESC}[1;4R${ESC}[1;7R${ESC}[1;12R`
    await until(() => expect(replies(proc)).toBe(expected))
    await sleep(30)
    expect(replies(proc)).toBe(expected)
  })

  it('answers a query cut in two whose first half fell more than a megabyte behind', async () => {
    const workers = build.workers()
    const terminal = host(workers)
    const proc = terminal.spawn()
    // A position report cut in two, with more than the reveal buffer of bytes it ignores between.
    terminal.emit(proc, `${ESC}[3;7H${ESC}[`)
    terminal.emit(proc, '\x00'.repeat(MIB + 256 * KIB))
    await parsed(workers.started[0]!, terminal)
    await holdOn(workers.started[0]!, () => terminal.emit(proc, '6n'))
    await workers.started[0]!.worker.terminate()
    await until(() => expect(replies(proc)).toBe(`${ESC}[3;7R`))
  })

  it('gives the reply it would have had where the state was set within the journal', async () => {
    const workers = build.workers()
    const terminal = host(workers)
    const proc = terminal.spawn()
    terminal.emit(proc, `${ESC}[?2004h${ESC}]11;#102030${ESC}\\${ESC}[4;9H`)
    terminal.theme(lighter)
    await parsed(workers.started[0]!, terminal)
    await holdOn(workers.started[0]!, () =>
      terminal.emit(proc, `${ASK_BACKGROUND}${ESC}[?2004$p${ASK_CURSOR}`)
    )
    await workers.started[0]!.worker.terminate()
    await until(() => expect(replies(proc)).toBe(`${LIGHT_BACKGROUND}${ESC}[?2004;1$y${ESC}[4;9R`))
  })

  it('answers two snapshots asked before the death, each at its own endSeq', async () => {
    const workers = build.workers()
    const terminal = host(workers)
    const proc = terminal.spawn()
    const a = `${ESC}[2Jfirst screen\r\n${ESC}[31mred${ESC}[0m`
    const b = `\r\nbetween the two\r\n${ESC}[?1h`
    const c = `\r\nafter both`
    await holdOn(workers.started[0]!, () => {
      terminal.resize(100, 30)
      terminal.emit(proc, a)
    })
    const first = terminal.reveal('none')
    terminal.resize(90, 20)
    terminal.emit(proc, b)
    const second = terminal.reveal('none')
    terminal.emit(proc, c)
    await workers.started[0]!.worker.terminate()

    const [one, two] = await Promise.all([first, second])
    expect([one.kind, one.endSeq, one.cols, one.rows]).toEqual(['snapshot', bytes(a), 100, 30])
    expect([two.kind, two.endSeq, two.cols, two.rows]).toEqual(['snapshot', bytes(a + b), 90, 20])
    const atOne: Step[] = [{ resize: [100, 30] }, { data: a }]
    const atTwo: Step[] = [...atOne, { resize: [90, 20] }, { data: b }]
    for (const [answer, steps] of [
      [one, atOne],
      [two, atTwo]
    ] as const) {
      const revealed = await rebuilt(answer)
      const stopped = await continuous(steps)
      expect(shown(revealed)).toEqual(shown(stopped))
      expect(history(revealed)).toEqual(history(stopped))
    }
    expect(terminal.revealed()).toHaveLength(2)
  })

  it('answers a query printed, and a snapshot asked, while the replacement starts', async () => {
    const workers = build.workers()
    const terminal = host(workers)
    const proc = terminal.spawn()
    terminal.emit(proc, 'ab')
    await parsed(workers.started[0]!, terminal)
    let answer: Promise<Revealed> | undefined
    // The replacement exists and has said nothing yet.
    workers.onStart = (w) => {
      queueMicrotask(() => {
        expect(w.said).toEqual([])
        terminal.resize(100, 30)
        terminal.emit(proc, `cd${ASK_CURSOR}`)
        answer = terminal.reveal('none')
      })
    }
    await workers.started[0]!.worker.terminate()
    await until(() => expect(answer).toBeDefined())
    const got = await answer!
    expect([got.kind, got.endSeq]).toEqual(['snapshot', bytes(`abcd${ASK_CURSOR}`)])
    await until(() => expect(replies(proc)).toBe(`${ESC}[1;5R`))
  })

  it('leaves no PTY paused, and tells main', async () => {
    const workers = build.workers()
    const terminal = host(workers)
    const proc = terminal.spawn()
    await holdOn(workers.started[0]!, () => terminal.emit(proc, 'x'.repeat(5 * MIB)))
    expect(proc.paused).toBe(true)
    await workers.started[0]!.worker.terminate()
    await until(() => expect(proc.paused).toBe(false))
    expect(terminal.screens()).toContainEqual(
      expect.objectContaining({ state: 'restarted', ptys: 1, unanswered: 0 })
    )
  })

  it('lets a terminal revealed afterwards match a continuous one', async () => {
    const workers = build.workers()
    const terminal = host(workers)
    const proc = terminal.spawn()
    const stream =
      `${ESC}[2J${ESC}[1;20r${ESC}]4;3;#445566\x07` +
      Array.from({ length: 200 }, (_, i) => `${ESC}[3${i % 8}mline ${i}${ESC}[0m\r\n`).join('')
    terminal.emit(proc, stream)
    await parsed(workers.started[0]!, terminal)
    await workers.started[0]!.worker.terminate()
    await until(() => expect(workers.started).toHaveLength(2))
    terminal.resize(COLS, ROWS + 2)
    const later = 'and after the restart\r\n'
    terminal.emit(proc, later)
    const answer = await terminal.reveal(0)
    expect(answer.kind).toBe('snapshot')
    const revealed = await rebuilt(answer)
    const all = await continuous([{ data: stream }, { resize: [COLS, ROWS + 2] }, { data: later }])
    expect(shown(revealed)).toEqual(shown(all))
    expect(history(revealed)).toEqual(history(all))
  })

  it('keeps the grid and theme of a resize and theme change that left the journal', async () => {
    const workers = build.workers()
    const terminal = host(workers)
    const proc = terminal.spawn()
    terminal.resize(100, 30)
    terminal.theme(lighter)
    terminal.emit(proc, 'y\r\n'.repeat(MIB))
    await parsed(workers.started[0]!, terminal)
    terminal.emit(proc, 'z')
    await parsed(workers.started[0]!, terminal)
    await workers.started[0]!.worker.terminate()
    await until(() => expect(workers.started).toHaveLength(2))
    terminal.emit(proc, `${ESC}[18t${ASK_BACKGROUND}`)
    await until(() => expect(replies(proc)).toBe(`${ESC}[8;30;100t${LIGHT_BACKGROUND}`))
    const answer = await terminal.reveal('none')
    expect([answer.kind, answer.cols, answer.rows]).toEqual(['snapshot', 100, 30])
  })
})

describe('a released model reaches no process under its old id', () => {
  it('answers a snapshot it owes, while a new model holds the id', async () => {
    const workers = build.workers()
    const terminal = host(workers)
    const old = terminal.spawn('p', 1)
    await holdOn(workers.started[0]!, () => {
      terminal.resize(100, 30)
      terminal.emit(old, `the old screen${ASK_CURSOR}`)
    })
    const owed = terminal.reveal('none')
    terminal.release()
    const next = terminal.spawn('p', 2)
    terminal.emit(next, 'the new screen')
    await workers.started[0]!.worker.terminate()

    const answer = await owed
    expect(answer.kind).toBe('snapshot')
    const revealed = await rebuilt(answer)
    expect(history(revealed)[0]).toBe('the old screen')
    expect(history(revealed).join('\n')).not.toContain('new')
    await parsed(workers.started[1]!, terminal, ['p'])
    await sleep(30)
    expect([replies(old), replies(next)]).toEqual(['', ''])
  })

  it('gives the new process no reply and no pause from the old model', async () => {
    const workers = build.workers()
    const terminal = host(workers)
    const old = terminal.spawn('p', 1)
    await holdOn(workers.started[0]!, () =>
      terminal.emit(old, `${ASK_CURSOR}${'x'.repeat(5 * MIB)}`)
    )
    expect(old.paused).toBe(true)
    terminal.release()
    expect(old.paused).toBe(false)
    const next = terminal.spawn('p', 2)
    expect(next.paused).toBe(false)
    workers.started[0]!.release()
    terminal.emit(next, `ab${ASK_CURSOR}`)
    await until(() => expect(replies(next)).toBe(`${ESC}[1;3R`))
    await sleep(30)
    expect([replies(old), replies(next), next.paused]).toEqual(['', `${ESC}[1;3R`, false])
  })
})

/** Fake timers, and a monotonic clock the test moves, so a late check can be told from time passing. */
function clock(): { tick(ms: number): void; stall(ms: number): void } {
  let now = 1_000_000
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] })
  vi.spyOn(performance, 'now').mockImplementation(() => now)
  return {
    tick(ms) {
      for (let left = ms; left > 0; left -= 10) {
        now += Math.min(10, left)
        vi.advanceTimersByTime(Math.min(10, left))
      }
    },
    /** This thread did not run for `ms`: its timers fire late, once. */
    stall(ms) {
      now += ms
      vi.advanceTimersByTime(1_000)
    }
  }
}

const writes = (w: HandWorker): string =>
  w.posted
    .filter((m) => m.type === 'write')
    .map((m) => m.data as string)
    .join('')
const created = (w: HandWorker): Record<string, unknown>[] =>
  w.posted.filter((m) => m.type === 'create')

describe('a model worker that keeps dying never holds a terminal', () => {
  /** End the newest worker, after its `ready`. */
  const lose = (workers: ReturnType<typeof handWorkers>): void => {
    workers.last().ready()
    workers.last().die()
  }

  it('brings empty models at the grid and theme in force after a second death', () => {
    clock()
    const workers = handWorkers()
    const terminal = host(workers)
    const proc = terminal.spawn()
    terminal.emit(proc, 'first')
    lose(workers)
    expect(writes(workers.last())).toBe('first')
    terminal.resize(100, 30)
    terminal.theme(lighter)
    lose(workers)
    expect(workers.started).toHaveLength(3)
    expect(created(workers.last())).toMatchObject([{ cols: 100, rows: 30, looks: lighter }])
    expect(workers.last().posted.map((m) => m.type)).toEqual(['create'])
    expect(terminal.screens().pop()).toMatchObject({ state: 'restarted', unanswered: 1 })
  })

  it('replays nothing from before that start at a later death', () => {
    const time = clock()
    const workers = handWorkers()
    const terminal = host(workers)
    const proc = terminal.spawn()
    terminal.emit(proc, 'before')
    lose(workers)
    lose(workers)
    terminal.emit(proc, 'after')
    time.tick(61_000)
    lose(workers)
    expect(workers.started).toHaveLength(4)
    expect(writes(workers.last())).toBe('after')
  })

  it('answers a consumer behind by less than the reveal buffer with a suffix', async () => {
    clock()
    const workers = handWorkers()
    const terminal = host(workers)
    const proc = terminal.spawn()
    terminal.emit(proc, 'seen ')
    terminal.emit(proc, 'missed')
    lose(workers)
    lose(workers)
    const answer = await terminal.reveal(5)
    expect([answer.kind, answer.data, answer.endSeq]).toEqual(['suffix', 'missed', 11])
  })

  it('starts no worker after three restarts until the window has passed', () => {
    const time = clock()
    const workers = handWorkers()
    const terminal = host(workers)
    terminal.spawn()
    for (let i = 0; i < 4; i++) lose(workers)
    expect(workers.started).toHaveLength(4)
    time.tick(59_000)
    expect(workers.started).toHaveLength(4)
    // With no output at all.
    time.tick(2_000)
    expect(workers.started).toHaveLength(5)
    expect(workers.last().posted.map((m) => m.type)).toEqual(['create'])
  })

  it('lets output flow and holds no process for a model meanwhile', () => {
    clock()
    const workers = handWorkers()
    const terminal = host(workers)
    const proc = terminal.spawn()
    workers.last().ready()
    terminal.emit(proc, 'x'.repeat(5 * MIB))
    expect(proc.paused).toBe(true)
    workers.last().die()
    for (let i = 0; i < 3; i++) lose(workers)
    expect(proc.paused).toBe(false)
    terminal.heard.length = 0
    terminal.emit(proc, 'z'.repeat(20 * MIB))
    terminal.ackCopy()
    expect(proc.paused).toBe(false)
    expect(terminal.chunks().reduce((sum, c) => sum + c.data.length, 0)).toBe(20 * MIB)
  })

  it('keeps the journal within its limit under sustained output', () => {
    clock()
    v8.setFlagsFromString('--expose_gc')
    const gc = vm.runInNewContext('gc') as () => void
    const heap = (): number => {
      gc()
      return process.memoryUsage().heapUsed
    }
    const workers = handWorkers()
    const terminal = host(workers, { keepData: false })
    const proc = terminal.spawn()
    for (let i = 0; i < 4; i++) lose(workers)
    const before = heap()
    // 80 MiB, every chunk a string of its own.
    for (let i = 0; i < 1280; i++) {
      proc.emit(`${i}:`.padEnd(64 * KIB, 'x'))
      terminal.flush()
    }
    expect(heap() - before).toBeLessThan(24 * MIB)
  })

  it('still answers a suffix, and tells main', async () => {
    clock()
    const workers = handWorkers()
    const terminal = host(workers)
    const proc = terminal.spawn()
    for (let i = 0; i < 4; i++) lose(workers)
    expect(terminal.screens().pop()).toMatchObject({ state: 'stopped', ptys: 1 })
    terminal.emit(proc, 'abc')
    terminal.emit(proc, 'def')
    expect(await terminal.reveal(3)).toMatchObject({ kind: 'suffix', data: 'def', endSeq: 6 })
  })

  it('answers a snapshot owed, or asked meanwhile, gone under its request id', async () => {
    clock()
    const workers = handWorkers()
    const terminal = host(workers)
    const proc = terminal.spawn()
    workers.last().ready()
    terminal.emit(proc, 'text')
    terminal.resize(100, 30)
    const owed = terminal.reveal(0)
    workers.last().die()
    for (let i = 0; i < 3; i++) lose(workers)
    const asked = terminal.reveal(0)
    expect(await owed).toMatchObject({ kind: 'gone' })
    expect(await asked).toMatchObject({ kind: 'gone' })
    expect(terminal.revealed().map((r) => r.request)).toHaveLength(2)
  })
})

describe('a silent or unstartable model worker is given up', () => {
  it('spends one restart for an error and the exit after it', () => {
    clock()
    const workers = handWorkers()
    host(workers).spawn()
    for (let i = 0; i < 3; i++) {
      workers.last().ready()
      workers.last().fail()
    }
    expect(workers.started).toHaveLength(4)
    workers.last().ready()
    workers.last().fail()
    expect(workers.started).toHaveLength(4)
  })

  it('gives up a worker with no ready within ten seconds', () => {
    const time = clock()
    const workers = handWorkers()
    host(workers).spawn()
    time.tick(9_000)
    expect(workers.started).toHaveLength(1)
    time.tick(2_000)
    expect(workers.started[0]!.terminated).toBe(true)
    expect(workers.started).toHaveLength(2)
  })

  it('gives up a worker silent for ten seconds with work owed, and not an idle one', () => {
    const time = clock()
    const workers = handWorkers()
    const terminal = host(workers)
    const proc = terminal.spawn()
    workers.last().ready()
    time.tick(30_000)
    expect(workers.started).toHaveLength(1)
    terminal.emit(proc, 'work')
    time.tick(9_000)
    expect(workers.started).toHaveLength(1)
    // This thread stalls: the worker had no way to be heard, so its time starts again.
    time.stall(5_000)
    time.tick(8_000)
    expect(workers.started).toHaveLength(1)
    time.tick(3_000)
    expect(workers.started[0]!.terminated).toBe(true)
    expect(workers.started).toHaveLength(2)
  })

  it('empties no model on a death before ready', () => {
    clock()
    const workers = handWorkers()
    const terminal = host(workers)
    const proc = terminal.spawn()
    workers.last().ready()
    terminal.emit(proc, 'kept')
    workers.last().die()
    // The replacement dies before its ready.
    workers.last().die()
    expect(workers.started).toHaveLength(3)
    expect(writes(workers.last())).toBe('kept')
  })

  it('leaves the models in the host thread after two deaths before ready', async () => {
    const workers = handWorkers()
    const terminal = host(workers)
    const proc = terminal.spawn()
    terminal.emit(proc, `one${ASK_CURSOR}`)
    terminal.resize(100, 30)
    const owed = terminal.reveal(0)
    workers.last().die()
    workers.last().die()
    expect(workers.started).toHaveLength(2)
    expect(await owed).toMatchObject({ kind: 'snapshot', cols: 100, rows: 30 })
    expect(replies(proc)).toBe(`${ESC}[1;4R`)
    expect(terminal.screens().pop()).toMatchObject({ state: 'inThread', ptys: 1, unanswered: 0 })
    await sleep(30)
    expect(replies(proc)).toBe(`${ESC}[1;4R`)
  })

  it('counts a constructor that throws and a ready never said as deaths before ready', () => {
    const time = clock()
    const workers = handWorkers()
    const terminal = host(workers)
    terminal.spawn()
    workers.broken = true
    time.tick(11_000)
    expect(terminal.states()).toContain('inThread')
    expect(workers.started).toHaveLength(1)
  })

  it('gives a PTY spawned afterwards its model in the host thread, with no worker', async () => {
    const workers = handWorkers()
    const terminal = host(workers)
    terminal.spawn('p', 1)
    workers.last().die()
    workers.last().die()
    const q = terminal.spawn('q', 2)
    terminal.emit(q, ASK_CURSOR, 'q')
    await until(() => expect(replies(q)).toBe(`${ESC}[1;1R`))
    expect(workers.started).toHaveLength(2)
  })

  it('starts no worker after a quit during a restart, and still answers killedAll', async () => {
    const time = clock()
    const workers = handWorkers()
    const terminal = host(workers)
    terminal.spawn()
    workers.last().ready()
    workers.last().die()
    terminal.post({ type: 'killAll' })
    expect(workers.last().terminated).toBe(true)
    workers.last().die()
    time.tick(120_000)
    expect(workers.started).toHaveLength(2)
    vi.useRealTimers()
    await until(() => expect(terminal.heard.some((m) => m.type === 'killedAll')).toBe(true))
  })
})

describe('unparsed output past four megabytes pauses its process', () => {
  const CHUNK = 64 * KIB

  /** A PTY whose worker is ready and has parsed nothing. */
  function behind(): {
    workers: ReturnType<typeof handWorkers>
    terminal: Host
    proc: FakeProc
    print(total: number): void
    /** Acknowledge until `left` bytes are unparsed. */
    ackDownTo(left: number): void
    time: ReturnType<typeof clock>
  } {
    const time = clock()
    const workers = handWorkers()
    const terminal = host(workers, { keepData: false })
    const proc = terminal.spawn()
    workers.last().ready()
    let chunks = 0
    let acked = 0
    return {
      workers,
      terminal,
      proc,
      time,
      print(total) {
        for (let sent = 0; sent < total; sent += CHUNK) {
          proc.emit('x'.repeat(CHUNK))
          terminal.flush()
          terminal.ackCopy()
          chunks++
        }
      },
      ackDownTo(left) {
        const target = chunks - Math.ceil(left / CHUNK)
        workers.last().ack(target - acked)
        acked = target
      }
    }
  }

  it('pauses the process once more than four megabytes are unparsed', () => {
    const b = behind()
    b.print(4 * MIB)
    expect(b.proc.paused).toBe(false)
    b.print(CHUNK)
    expect(b.proc.paused).toBe(true)
  })

  it('is lifted by a keystroke window, and returns when the window closes', () => {
    const b = behind()
    b.print(5 * MIB)
    b.terminal.key('k')
    expect(b.proc.paused).toBe(false)
    b.time.tick(WINDOW_OVER)
    expect(b.proc.paused).toBe(true)
  })

  it('is lifted by no window past sixteen megabytes', () => {
    const b = behind()
    b.print(16 * MIB)
    b.terminal.key('k')
    expect(b.proc.paused).toBe(false)
    b.time.tick(WINDOW_OVER)
    b.print(CHUNK)
    b.terminal.key('k')
    expect(b.proc.paused).toBe(true)
  })

  it('resumes only below one megabyte, and another source still holds it', () => {
    const b = behind()
    b.print(5 * MIB)
    b.ackDownTo(MIB + 128 * KIB)
    expect(b.proc.paused).toBe(true)
    b.terminal.post({ type: 'pause', id: 'p', incarnation: 1, source: 'renderer' })
    b.ackDownTo(MIB - 128 * KIB)
    expect(b.proc.paused).toBe(true)
    b.terminal.post({ type: 'resume', id: 'p', incarnation: 1, source: 'renderer' })
    expect(b.proc.paused).toBe(false)
  })

  it('starts a process spawned under the id while the backlog is over the mark paused', () => {
    const b = behind()
    b.print(5 * MIB)
    b.proc.exit()
    expect(b.terminal.spawn('p', 2).paused).toBe(true)
  })

  it('lets that process run while a keystroke window of the id is open', () => {
    const b = behind()
    b.print(5 * MIB)
    b.terminal.key('k')
    b.proc.exit()
    const next = b.terminal.spawn('p', 2)
    expect(next.paused).toBe(false)
    b.time.tick(WINDOW_OVER)
    expect(next.paused).toBe(true)
  })

  it('keeps every unfinished chunk in the journal', () => {
    const b = behind()
    b.print(17 * MIB)
    b.workers.last().die()
    expect(writes(b.workers.last()).length).toBe(17 * MIB)
  })
})

describe('a parse job that throws releases the turn', () => {
  it('lets the other models parse, and the backlog they hold drain', async () => {
    const workers = build.workers()
    const terminal = host(workers)
    const a = terminal.spawn('a', 1)
    const b = terminal.spawn('b', 2)
    terminal.emit(a, `${THROW_MARK}${ASK_CURSOR}`, 'a')
    terminal.emit(b, ASK_CURSOR, 'b')
    await until(() => expect(replies(b)).toBe(`${ESC}[1;1R`))
    terminal.emit(a, `ok${ASK_CURSOR}`, 'a')
    await until(() => expect(replies(a)).toBe(`${ESC}[1;3R`))
    // A chunk the terminal refuses still leaves the backlog.
    terminal.emit(a, `${THROW_MARK}${'x'.repeat(63 * KIB)}`.repeat(80), 'a')
    await until(() => expect(a.paused).toBe(false))
    expect(workers.started).toHaveLength(1)
  })

  it('answers gone for a snapshot whose serialization throws, and parses on', async () => {
    const workers = build.workers()
    const terminal = host(workers)
    const proc = terminal.spawn()
    terminal.emit(proc, 'text')
    await parsed(workers.started[0]!, terminal)
    terminal.resize(100, 30)
    workers.started[0]!.armSerializeFailure()
    expect(await terminal.reveal(0)).toMatchObject({ kind: 'gone' })
    terminal.emit(proc, ASK_CURSOR)
    await until(() => expect(replies(proc)).toBe(`${ESC}[1;5R`))
    expect((await terminal.reveal(0)).kind).toBe('snapshot')
    expect(workers.started).toHaveLength(1)
  })
})
